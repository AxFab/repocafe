// Walks each configured scan root, finds every git repository under it, and gathers git
// status + basic tech detection for each. See docs/architecture.md.
//
// Cost model. A repo costs three git processes, four if it has tags:
//   git status --porcelain=v2 --branch -z   branch, HEAD, upstream, ahead/behind, every changed file
//   git for-each-ref heads/remotes/tags     every local branch (+ its upstream tracking, last
//                                            commit date and subject), every remote branch's sha,
//                                            and whether the repo has tags (annotated or not)
//   git remote -v                           remote names and URLs
//   git describe --long [--tags]            last tag — skipped entirely when there are no tags
// A remote branch is compared with HEAD by sha first: equal means 0/0 without a process, and the
// upstream's counts come from status. Only a remote branch that differs and isn't the upstream
// costs one more `git rev-list --left-right --count`. A detached HEAD costs one `git log -1`.
// "At risk" (work that exists only on this machine) costs one more call only when a local branch
// might not be on any remote (no upstream, upstream gone, or ahead), and one more when there are
// stashes — see computeAtRisk().
//
// Every one of these goes through one shared limiter (GIT_CONCURRENCY processes at a time), so a
// scan of hundreds of repos forks a bounded number of processes instead of all of them at once.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getAllRepoMeta, getRepoRow, touchRepo } from './db.js';
import { resolveRepoActions } from './actions.js';
import { readRepoConfig, repoConfigSummary } from './repo-config.js';
import { createLimiter } from './limit.js';
import { runNetworkGit } from './git-network.js';

const execFileAsync = promisify(execFile);

const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
export const GIT_CONCURRENCY = Math.min(16, Math.max(4, cores * 2));
export const gitLimiter = createLimiter(GIT_CONCURRENCY);

const MAX_BUFFER = 64 * 1024 * 1024; // a huge untracked tree can produce a lot of status output

// GIT_OPTIONAL_LOCKS=0: `git status` normally rewrites .git/index to refresh its stat cache. The
// live watcher (watcher.js) reacts to index changes, so a read that writes it would loop forever —
// and a read-only tool has no business taking the index lock anyway.
const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

/** Raw stdout of a read-only git command through the limiter, or null on a non-zero exit. */
async function git(args, cwd) {
  try {
    const { stdout } = await gitLimiter(() => execFileAsync('git', args, { cwd, maxBuffer: MAX_BUFFER, env: READ_ENV }));
    return stdout;
  } catch {
    return null; // e.g. no tags, no commits yet — callers treat it as "unavailable"
  }
}

/** Recursively finds directories that contain a .git entry, skipping ignoredFolders. */
async function findGitRepos(root, ignoredFolders, found = []) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return found; // unreadable directory (permissions, doesn't exist, etc.)
  }

  const hasGit = entries.some((e) => e.name === '.git');
  if (hasGit) {
    found.push(root);
    return found; // don't descend into a repo looking for nested repos
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (ignoredFolders.includes(entry.name)) continue;
    if (entry.name.startsWith('.')) continue;
    await findGitRepos(path.join(root, entry.name), ignoredFolders, found);
  }

  return found;
}

/** Detects the tech stack of a single directory by the marker files it contains. */
async function detectType(dirPath) {
  const fileChecks = [
    ['package.json', 'node'],
    ['requirements.txt', 'python'],
    ['pyproject.toml', 'python'],
    ['go.mod', 'go'],
    ['Cargo.toml', 'rust'],
    ['Makefile', 'C'],
    ['pom.xml', 'Java'],
  ];
  for (const [file, type] of fileChecks) {
    try {
      await fs.access(path.join(dirPath, file));
      return type;
    } catch {
      // keep looking
    }
  }
  // *.sln is a glob, not a fixed filename — needs a directory listing rather than fs.access.
  try {
    const entries = await fs.readdir(dirPath);
    if (entries.some((f) => f.toLowerCase().endsWith('.sln'))) return 'C#';
  } catch {
    // directory doesn't exist / unreadable (e.g. a stale tracked path) — fall through
  }
  return 'unknown';
}

/** Splits off the first `n` space-separated fields; the rest (which may contain spaces) is last. */
function fields(record, n) {
  const out = [];
  let rest = record;
  for (let i = 0; i < n; i++) {
    const sp = rest.indexOf(' ');
    out.push(rest.slice(0, sp));
    rest = rest.slice(sp + 1);
  }
  out.push(rest);
  return out;
}

/**
 * Parses `git status --porcelain=v2 --branch -z`. Entries come back with a v1-style two-character
 * code (' M', 'A ', '??', 'UU'…) so the bucketing below reads the same either way.
 * With -z paths are never quoted, and a rename's original path is a separate NUL-terminated record.
 */
export function parseStatusV2(raw) {
  const result = { oid: null, head: null, upstream: null, ahead: null, behind: null, entries: [] };
  if (!raw) return result;
  const records = raw.split('\0');
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (rec.startsWith('# ')) {
      const [key, ...valueParts] = rec.slice(2).split(' ');
      const value = valueParts.join(' ');
      if (key === 'branch.oid') result.oid = value === '(initial)' ? null : value;
      else if (key === 'branch.head') result.head = value === '(detached)' ? null : value;
      else if (key === 'branch.upstream') result.upstream = value;
      else if (key === 'branch.ab') {
        const m = value.match(/^\+(\d+) -(\d+)$/);
        if (m) {
          result.ahead = Number(m[1]);
          result.behind = Number(m[2]);
        }
      }
      continue;
    }
    const kind = rec[0];
    if (kind === '?') {
      result.entries.push({ code: '??', filePath: rec.slice(2) });
    } else if (kind === '1') {
      const f = fields(rec, 8);
      result.entries.push({ code: f[1].replace(/\./g, ' '), filePath: f[8] });
    } else if (kind === '2') {
      const f = fields(rec, 9);
      result.entries.push({ code: f[1].replace(/\./g, ' '), filePath: f[9] });
      i++; // the original path of the rename/copy — bucketed by the new path, like v1
    } else if (kind === 'u') {
      const f = fields(rec, 10);
      result.entries.push({ code: f[1], filePath: f[10] });
    }
    // '!' (ignored) only appears with --ignored, which isn't passed
  }
  return result;
}

const REF_FORMAT = [
  '%(refname)',
  '%(objectname)',
  '%(upstream:short)',
  '%(upstream:track,nobracket)',
  '%(committerdate:unix)',
  '%(objecttype)',
  '%(subject)',
].join('%00');

/** Parses the for-each-ref output above into local branches, remote-branch shas, tag kinds and
 *  whether there's a stash. */
export function parseRefs(raw) {
  const branches = new Map(); // short name -> { sha, upstream, ahead, behind, gone, date, subject }
  const remoteRefs = new Map(); // 'origin/main' -> sha
  const tags = { annotated: 0, lightweight: 0 };
  let hasStash = false;
  for (const line of (raw ?? '').split('\n')) {
    if (!line) continue;
    const [ref, sha, upstream, track, date, type, ...subject] = line.split('\0');
    if (ref === 'refs/stash') {
      hasStash = true;
    } else if (ref.startsWith('refs/tags/')) {
      if (type === 'tag') tags.annotated++;
      else tags.lightweight++;
    } else if (ref.startsWith('refs/remotes/')) {
      remoteRefs.set(ref.slice('refs/remotes/'.length), sha);
    } else if (ref.startsWith('refs/heads/')) {
      const ahead = Number(track.match(/ahead (\d+)/)?.[1] ?? 0);
      const behind = Number(track.match(/behind (\d+)/)?.[1] ?? 0);
      branches.set(ref.slice('refs/heads/'.length), {
        sha,
        upstream: upstream || null,
        ahead,
        behind,
        gone: track === 'gone',
        date: date ? Number(date) : null,
        subject: subject.join('\0'),
      });
    }
  }
  return { branches, remoteRefs, tags, hasStash };
}

/** `git remote -v` → [{ name, url }] in git's order, one per remote (its fetch URL). */
export function parseRemotes(raw) {
  const out = [];
  const seen = new Set();
  for (const line of (raw ?? '').split('\n')) {
    const m = line.match(/^(\S+)\t(.*) \((fetch|push)\)$/);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ name: m[1], url: m[2] });
  }
  return out;
}

/**
 * Buckets the changed files by the repo's user-defined tracked paths (e.g. '/', '/frontend',
 * '/backend' — see the repos:patch IPC handler) and assigns each bucket a status dot:
 *   red    — tracked files with modifications (staged or unstaged)
 *   orange — untracked files only, no modifications
 *   yellow — otherwise clean, but the branch needs a push (ahead, or no remote/upstream at all)
 *   green  — clean and in sync with the remote
 * Every tracked path is always included (even with zero changes) so a clean subproject still
 * shows a dot. A file that doesn't fall under any tracked path is bucketed into '/' if '/' is
 * tracked, and simply omitted from the breakdown otherwise — tracking here is opt-in, not
 * automatic. Each bucket's stack is auto-detected from that specific directory, then overridden
 * by `pathStacks[bucketPath]` if one is set.
 */
async function computePathStatuses(repoPath, entries, needsPush, trackedPaths, pathStacks) {
  const buckets = new Map();
  for (const trackedPath of trackedPaths) {
    buckets.set(trackedPath, { changedFiles: 0, hasModified: false, hasUntracked: false });
  }

  // Match the most specific tracked path first (e.g. '/frontend/app' before '/frontend').
  const specificPaths = trackedPaths
    .filter((p) => p !== '/')
    .sort((a, b) => b.length - a.length);

  for (const { code, filePath } of entries) {
    let bucketKey = null;
    for (const trackedPath of specificPaths) {
      const dirPrefix = trackedPath.slice(1) + '/';
      if (filePath === trackedPath.slice(1) || filePath.startsWith(dirPrefix)) {
        bucketKey = trackedPath;
        break;
      }
    }
    if (!bucketKey && trackedPaths.includes('/')) bucketKey = '/';
    if (!bucketKey) continue; // no tracked path claims this file

    const bucket = buckets.get(bucketKey);
    bucket.changedFiles += 1;
    if (code === '??') bucket.hasUntracked = true;
    else bucket.hasModified = true;
  }

  const results = await Promise.all(
    [...buckets.entries()].map(async ([bucketPath, b]) => {
      const dir = bucketPath === '/' ? repoPath : path.join(repoPath, bucketPath.slice(1));
      const detectedStack = await detectType(dir);
      const override = pathStacks?.[bucketPath];
      return {
        path: bucketPath,
        changedFiles: b.changedFiles,
        dot: b.hasModified ? 'red' : b.hasUntracked ? 'orange' : needsPush ? 'yellow' : 'green',
        stack: override || detectedStack,
        detectedStack,
      };
    })
  );

  return results.sort((a, b) => (a.path === '/' ? -1 : b.path === '/' ? 1 : a.path.localeCompare(b.path)));
}

/**
 * Repo-level "how far past the last release is this" indicator: the nearest reachable tag from
 * HEAD, plus how many commits since. Prefers an annotated tag (`git describe`'s default) over a
 * lightweight one even when the lightweight tag is more recent — an annotated tag is almost
 * always the deliberate release marker — and only falls back to `--tags` when there's no
 * annotated tag reachable at all. `--long` forces the `<tag>-<count>-g<hash>` form even when HEAD
 * sits exactly on the tag. Returns null when the repo has no tags at all.
 */
async function computeLastTag(repoPath, tags) {
  if (tags.annotated === 0 && tags.lightweight === 0) return null; // nothing to describe
  let raw = tags.annotated > 0 ? (await git(['describe', '--long'], repoPath))?.trim() : null;
  if (!raw && tags.lightweight > 0) raw = (await git(['describe', '--tags', '--long'], repoPath))?.trim();
  if (!raw) return null;

  // Tag names can themselves contain hyphens, so anchor on the trailing "-<count>-g<hash>".
  const match = raw.match(/^(.+)-(\d+)-g[0-9a-fA-F]+$/);
  if (!match) return null;

  return { name: match[1], commitsSince: Number(match[2]) };
}

/**
 * For each remote: whether the current branch exists there and how far ahead/behind HEAD is.
 * `uncheckedNames` is the user's opt-out list — remotes not in it count toward the up-to-date
 * status by default.
 */
async function computeRemotes(repoPath, state, uncheckedNames) {
  const { remotes, remoteRefs, branch, headSha, upstream, ahead: upAhead, behind: upBehind } = state;
  return Promise.all(
    remotes.map(async ({ name, url }) => {
      const ref = branch ? `${name}/${branch}` : null;
      const sha = ref ? remoteRefs.get(ref) : undefined;
      let ahead = 0;
      let behind = 0;
      if (sha && sha !== headSha) {
        if (ref === upstream && upAhead !== null) {
          ahead = upAhead;
          behind = upBehind;
        } else {
          const counts = await git(['rev-list', '--left-right', '--count', `HEAD...refs/remotes/${ref}`], repoPath);
          const m = counts?.trim().match(/^(\d+)\s+(\d+)$/);
          if (m) {
            ahead = Number(m[1]);
            behind = Number(m[2]);
          }
        }
      }
      return {
        name,
        url,
        checked: !uncheckedNames.includes(name),
        hasBranch: !!sha,
        ahead,
        behind,
      };
    })
  );
}

/**
 * A branch "needs a push" if there's nowhere safe to push it (no remote at all), or if any
 * *checked* remote either has no matching branch ref yet or is behind HEAD. A repo with remotes
 * but where the user has unchecked all of them is considered up to date.
 */
function computeNeedsPush(remotes) {
  if (remotes.length === 0) return true;
  const checked = remotes.filter((r) => r.checked);
  if (checked.length === 0) return false;
  return checked.some((r) => !r.hasBranch || r.ahead > 0);
}

/** The git reads every status needs: three started together, then describe only if there are tags. */
async function readGitState(repoPath) {
  const [statusRaw, refsRaw, remotesRaw] = await Promise.all([
    git(['status', '--porcelain=v2', '--branch', '-z'], repoPath),
    git(['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash'], repoPath),
    git(['remote', '-v'], repoPath),
  ]);
  const status = parseStatusV2(statusRaw);
  const { branches, remoteRefs, tags, hasStash } = parseRefs(refsRaw);
  const lastTag = await computeLastTag(repoPath, tags);
  return {
    status,
    branch: status.head,
    headSha: status.oid,
    upstream: status.upstream,
    ahead: status.ahead,
    behind: status.behind,
    branches,
    remoteRefs,
    remotes: parseRemotes(remotesRaw),
    hasStash,
    lastTag,
  };
}

/** `git log --format=%D` decorations → local branch names (HEAD -> x counts as x). */
function decoratedBranches(raw) {
  const names = new Set();
  for (const line of (raw ?? '').split('\n')) {
    for (const part of line.split(', ')) {
      const name = part.replace(/^HEAD -> /, '').trim();
      if (name && name !== 'HEAD') names.add(name);
    }
  }
  return names;
}

/** `git stash list --format=%gd%x00%ct%x00%gs` → [{ ref, date, message }]. */
export function parseStashes(raw) {
  return (raw ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, ct, ...message] = line.split('\0');
      return { ref, date: ct ? new Date(Number(ct) * 1000).toISOString() : null, message: message.join('\0') };
    });
}

/**
 * Work that exists only on this machine — what you'd lose with the disk:
 *   uncommitted  changed or untracked files in the working tree
 *   branches     local branches whose tip isn't on any remote (any branch, not just the current one)
 *   stashes      every stash entry (stashes are never pushed)
 *   noRemote     the repo has no remote at all, so every commit is only here
 * A branch is checked against every remote-tracking ref (`--not --remotes`), so a branch pushed to
 * a mirror but not to its upstream is not reported. Candidates are picked from for-each-ref for
 * free (no upstream, upstream gone, or ahead); only when there is one does it cost a `git log`,
 * which prints just the decorations of unpushed branch tips. `ahead` is the count against the
 * upstream when there is one, null for a branch that was never pushed.
 */
async function computeAtRisk(repoPath, state, remotes, entries) {
  const list = [...state.branches.entries()];
  let unpushed = [];

  if (remotes.length === 0) {
    unpushed = list.map(([name]) => name);
  } else if (list.some(([, b]) => !b.upstream || b.gone || b.ahead > 0)) {
    const raw = await git(
      [
        'log',
        '--branches',
        '--not',
        '--remotes',
        '--simplify-by-decoration',
        '--decorate-refs=refs/heads/',
        '--format=%D',
      ],
      repoPath
    );
    const tips = decoratedBranches(raw);
    unpushed = list.map(([name]) => name).filter((name) => tips.has(name));
  }

  const stashes = state.hasStash
    ? parseStashes(await git(['stash', 'list', '--format=%gd%x00%ct%x00%gs'], repoPath))
    : [];

  const branches = unpushed.map((name) => {
    const b = state.branches.get(name);
    return {
      name,
      current: name === state.branch,
      upstream: b.upstream,
      gone: b.gone,
      ahead: b.upstream && !b.gone ? b.ahead : null,
    };
  });

  return {
    uncommitted: entries.length,
    branches,
    stashes,
    noRemote: remotes.length === 0,
    any: entries.length > 0 || branches.length > 0 || stashes.length > 0 || remotes.length === 0,
  };
}

/** Last commit of HEAD: from for-each-ref when on a branch, one `git log` when detached. */
async function lastCommitOf(repoPath, state) {
  const current = state.branch ? state.branches.get(state.branch) : null;
  if (current?.date) {
    return { date: new Date(current.date * 1000).toISOString(), message: current.subject || null };
  }
  if (!state.headSha) return { date: null, message: null };
  const raw = await git(['log', '-1', '--format=%ct%x00%s'], repoPath);
  if (!raw) return { date: null, message: null };
  const [ct, ...msg] = raw.trim().split('\0');
  return { date: ct ? new Date(Number(ct) * 1000).toISOString() : null, message: msg.join('\0') || null };
}

/**
 * Everything about one repo's current state, given its settings from the database. The repo's
 * .repocafe.json, when it defines paths and/or actions, takes precedence over the database for
 * those (see electron/lib/repo-config.js). `stackDefaults` is config.stackDefaults.
 */
async function computeStatus(repoPath, { trackedPaths, uncheckedRemotes, pathStacks }, stackDefaults) {
  const repoConfig = readRepoConfig(repoPath);
  const fileOk = repoConfig.present && !repoConfig.error;
  const effectiveTracked = fileOk && repoConfig.trackedPaths ? repoConfig.trackedPaths : trackedPaths ?? ['/'];
  const effectiveStacks = fileOk && repoConfig.trackedPaths ? repoConfig.pathStacks ?? {} : pathStacks ?? {};

  const state = await readGitState(repoPath);
  const entries = state.status.entries;
  const [remotes, lastCommit] = await Promise.all([
    computeRemotes(repoPath, state, uncheckedRemotes ?? []),
    lastCommitOf(repoPath, state),
  ]);
  const needsPush = computeNeedsPush(remotes);
  const atRisk = await computeAtRisk(repoPath, state, remotes, entries);
  const pathStatuses = await computePathStatuses(repoPath, entries, needsPush, effectiveTracked, effectiveStacks);
  const { actions, sources, overrides } = resolveRepoActions(repoPath, pathStatuses, {
    stackDefaults,
    fileActions: fileOk ? repoConfig.actions : undefined,
  });

  // aheadCount/behindCount in the status line refer to a checked remote that has the branch
  // (preferring the configured upstream), falling back to 0 when there's none.
  const upstreamRemote =
    remotes.find((r) => state.upstream === `${r.name}/${state.branch}` && r.hasBranch) ??
    remotes.find((r) => r.checked && r.hasBranch) ??
    remotes.find((r) => r.hasBranch);

  return {
    branch: state.branch,
    hasUncommitted: entries.length > 0,
    hasUntracked: entries.some((e) => e.code === '??'),
    hasStaged: entries.some((e) => e.code[0] !== ' ' && e.code[0] !== '?'),
    changedFiles: entries.length,
    aheadCount: upstreamRemote?.ahead ?? 0,
    behindCount: upstreamRemote?.behind ?? 0,
    hasRemote: remotes.length > 0,
    hasUpstream: !!upstreamRemote,
    // The branch's configured upstream, straight from git status — what `pull --ff-only` uses.
    // upstreamAhead/Behind are null when there's no upstream or it's gone from the remote.
    upstream: state.upstream,
    upstreamAhead: state.ahead,
    upstreamBehind: state.behind,
    atRisk,
    needsPush,
    remotes,
    // Every local branch with what's at risk on it — the groundwork for a "not pushed anywhere"
    // view: ahead of its upstream, upstream gone, or no upstream at all.
    branches: [...state.branches.entries()].map(([name, b]) => ({
      name,
      current: name === state.branch,
      upstream: b.upstream,
      ahead: b.ahead,
      behind: b.behind,
      gone: b.gone,
    })),
    pathStatuses,
    trackedPaths: effectiveTracked,
    pathStacks: effectiveStacks,
    actions,
    actionSources: sources,
    actionOverrides: overrides,
    repoConfig: repoConfigSummary(repoConfig, getRepoRow(repoPath)?.trustedConfigHash ?? null),
    lastTag: state.lastTag,
    lastCommitDate: lastCommit.date,
    lastCommitMessage: lastCommit.message,
  };
}

/**
 * Recomputes one repo's status against its (possibly just-edited) settings, without rescanning
 * every root. Used right after a PATCH or an action run so the UI updates immediately.
 */
export async function recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults) {
  return computeStatus(repoPath, { trackedPaths, uncheckedRemotes, pathStacks }, stackDefaults);
}

/** The remotes the user hasn't unchecked, by name. */
async function checkedRemoteNames(repoPath, uncheckedRemotes) {
  const all = parseRemotes(await git(['remote', '-v'], repoPath)).map((r) => r.name);
  return all.filter((name) => !(uncheckedRemotes ?? []).includes(name));
}

/**
 * Runs a network git command (fetch/push) for every checked remote, in parallel with failures
 * isolated per remote, then recomputes the repo's status. Non-interactive (see git-network.js):
 * a remote that wants a password fails at once with reason 'auth' instead of waiting. These are
 * user-triggered and can take minutes, so they don't go through the scan limiter.
 */
async function perRemote(repoPath, uncheckedRemotes, argsFor) {
  const names = await checkedRemoteNames(repoPath, uncheckedRemotes);
  return Promise.all(
    names.map(async (name) => {
      const args = await argsFor(name);
      if (typeof args === 'string') return { name, ok: false, stdout: '', stderr: args, reason: 'other', hint: null };
      const { ok, stdout, stderr, reason, hint } = await runNetworkGit(args, repoPath);
      return { name, ok, stdout, stderr, reason, hint };
    })
  );
}

export async function fetchRemotesAndRefresh(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults) {
  const fetchResults = await perRemote(repoPath, uncheckedRemotes, (name) => ['fetch', name]);
  const status = await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);
  return { fetchResults, ...status };
}

export async function pushRemotesAndRefresh(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults) {
  const branch = (await git(['branch', '--show-current'], repoPath))?.trim();
  const pushResults = await perRemote(repoPath, uncheckedRemotes, (name) =>
    branch ? ['push', name, branch] : 'no branch checked out (detached HEAD) — nothing to push'
  );
  const status = await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);
  return { pushResults, ...status };
}

/**
 * Why a repo can't be fast-forwarded to its upstream right now, or null if it can. Pure — the
 * renderer has the same rule (frontend/src/lib/pull.js) to preview a bulk pull, and the main
 * process re-checks against a fresh status before touching anything.
 */
export function fastForwardBlocker({ branch, upstream, upstreamAhead, upstreamBehind, changedFiles }) {
  if (!branch) return 'detached';
  if (!upstream) return 'no-upstream';
  if (upstreamBehind === null || upstreamBehind === undefined) return 'upstream-gone';
  if (upstreamBehind === 0) return 'up-to-date';
  if (changedFiles > 0) return 'dirty';
  if (upstreamAhead > 0) return 'diverged';
  return null;
}

/** A git command that changes the repo — run like the network ones: no prompt, bounded time. */
async function runGitWrite(args, repoPath) {
  const { ok, stdout, stderr, reason, hint } = await runNetworkGit(args, repoPath);
  return { ok, stdout, stderr, reason, hint };
}

/**
 * `git pull --ff-only` on the current branch's upstream — the per-repo Pull action. Git itself
 * refuses anything that isn't a fast-forward, or that would overwrite local changes.
 */
export async function pullAndRefresh(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults) {
  const before = parseStatusV2(await git(['status', '--porcelain=v2', '--branch', '-z'], repoPath));
  let pullResult;
  if (!before.head) {
    pullResult = { ok: false, stdout: '', stderr: 'no branch checked out (detached HEAD) — nothing to pull', reason: 'other', hint: null };
  } else if (!before.upstream) {
    pullResult = { ok: false, stdout: '', stderr: `branch ${before.head} has no upstream — set one with git branch -u`, reason: 'other', hint: null };
  }
  else pullResult = await runGitWrite(['pull', '--ff-only'], repoPath);
  const status = await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);
  return { pullResult, ...status };
}

/**
 * Fast-forwards the current branch to its already-fetched upstream (`git merge --ff-only @{u}`),
 * with no network — the second half of "Fetch all, then pull everything that's behind". Re-reads
 * the status first and does nothing unless fastForwardBlocker() says it's safe: on a branch, with
 * an upstream, behind it, not ahead of it, and a clean working tree.
 */
export async function fastForwardAndRefresh(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults) {
  const before = await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);
  const blocker = fastForwardBlocker(before);
  if (blocker) return { pullResult: { ok: false, skipped: blocker, stdout: '', stderr: '' }, ...before };
  const pullResult = await runGitWrite(['merge', '--ff-only', '@{upstream}'], repoPath);
  const status = await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);
  return { pullResult, ...status };
}

async function scanOneRepo(repoPath, root, settings, stackDefaults) {
  const [status, detectedType] = await Promise.all([
    computeStatus(repoPath, settings, stackDefaults),
    detectType(repoPath),
  ]);
  return {
    path: repoPath,
    relativePath: path.relative(root, repoPath) || '.',
    name: path.basename(repoPath),
    ...status,
    detectedType,
  };
}

/**
 * Scans every root in `scanRoots` for git repos and returns the full per-repo payload
 * (git status merged with DB metadata: priority, archived, notes, namespace, uncheckedRemotes, and the
 * effective trackedPaths/pathStacks/actions). Each repo carries the `root` it was found under, and
 * its `relativePath` is relative to that root. Roots may overlap (one nested in another): a repo
 * is reported once, under the first root listed that contains it. A missing or unreadable root
 * contributes nothing. `scanRoot` (a single string) is still accepted.
 */
export async function scanRepos({ scanRoots, scanRoot, ignoredFolders, stackDefaults }) {
  const roots = scanRoots ?? (scanRoot ? [scanRoot] : []);

  const rootOf = new Map(); // repoPath -> root
  for (const root of roots) {
    for (const repoPath of await findGitRepos(root, ignoredFolders)) {
      if (!rootOf.has(repoPath)) rootOf.set(repoPath, root);
    }
  }
  const repoPaths = [...rootOf.keys()];

  // Make sure every discovered repo has a row in the DB *before* reading settings back.
  for (const repoPath of repoPaths) {
    touchRepo({
      path: repoPath,
      relativePath: path.relative(rootOf.get(repoPath), repoPath) || '.',
      name: path.basename(repoPath),
    });
  }

  const meta = getAllRepoMeta();

  const results = await Promise.all(
    repoPaths.map((repoPath) =>
      scanOneRepo(
        repoPath,
        rootOf.get(repoPath),
        {
          trackedPaths: meta.get(repoPath)?.trackedPaths ?? ['/'],
          uncheckedRemotes: meta.get(repoPath)?.uncheckedRemotes ?? [],
          pathStacks: meta.get(repoPath)?.pathStacks ?? {},
        },
        stackDefaults
      )
    )
  );

  return results
    .map((repo) => ({
      ...repo,
      root: rootOf.get(repo.path),
      priority: meta.get(repo.path)?.priority ?? 'normal',
      archived: meta.get(repo.path)?.archived ?? false,
      notes: meta.get(repo.path)?.notes ?? null,
      namespace: meta.get(repo.path)?.namespace ?? 'default',
      uncheckedRemotes: meta.get(repo.path)?.uncheckedRemotes ?? [],
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}
