// Walks each configured scan root, finds every git repository under it, and gathers git
// status + basic tech detection for each. See docs/architecture.md.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getAllRepoMeta, touchRepo } from './db.js';
import { resolveAllActions, getActionOverrides } from './actions.js';

const execFileAsync = promisify(execFile);

async function runGit(args, cwd) {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd });
    return stdout.trim();
  } catch {
    // Non-zero exit (e.g. no upstream configured) — treat as "unavailable".
    return '';
  }
}

// `git status --porcelain` lines can legitimately start with a space (e.g. " M path" for an
// unstaged-only modification) — a plain .trim() would eat that leading space on the first line
// and shift every column. Only trailing newlines are stripped here.
async function runGitStatus(cwd) {
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd });
    return stdout.replace(/\r?\n+$/, '');
  } catch {
    return '';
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

/** Parses one `git status --porcelain` line into its 2-char status code and file path. */
function parseStatusLine(line) {
  const code = line.slice(0, 2);
  let filePath = line.slice(3);
  const arrowIdx = filePath.indexOf(' -> '); // renames: "old -> new" — bucket by the new path
  if (arrowIdx !== -1) filePath = filePath.slice(arrowIdx + 4);
  if (filePath.startsWith('"') && filePath.endsWith('"')) {
    filePath = filePath.slice(1, -1);
  }
  return { code, filePath };
}

/**
 * Buckets `git status --porcelain` output by the repo's user-defined tracked paths (e.g. '/',
 * '/frontend', '/backend' — see the repos:patch IPC handler) and assigns each bucket a status dot:
 *   red    — tracked files with modifications (staged or unstaged)
 *   orange — untracked files only, no modifications
 *   yellow — otherwise clean, but the branch needs a push (ahead, or no remote/upstream at all)
 *   green  — clean and in sync with the remote
 * Every tracked path is always included (even with zero changes) so a clean subproject still
 * shows a dot. A file that doesn't fall under any tracked path is bucketed into '/' if '/' is
 * tracked, and simply omitted from the breakdown otherwise — tracking here is opt-in, not
 * automatic. Each bucket's stack is auto-detected from that specific directory, then overridden
 * by `pathStacks[bucketPath]` if the user has set one manually (see the repos:patch IPC handler).
 */
async function computePathStatuses(repoPath, statusLines, needsPush, trackedPaths, pathStacks) {
  const buckets = new Map();
  for (const trackedPath of trackedPaths) {
    buckets.set(trackedPath, { changedFiles: 0, hasModified: false, hasUntracked: false });
  }

  // Match the most specific tracked path first (e.g. '/frontend/app' before '/frontend').
  const specificPaths = trackedPaths
    .filter((p) => p !== '/')
    .sort((a, b) => b.length - a.length);

  for (const line of statusLines) {
    if (!line) continue;
    const { code, filePath } = parseStatusLine(line);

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
 * Discovers every remote configured on a repo and, for each, whether the branch has a
 * corresponding ref on that remote and how far ahead/behind it is. `uncheckedNames` is the
 * user's opt-out list (see the repos:patch IPC handler) — remotes not in that list are "checked"
 * (count toward the up-to-date status) by default.
 */
async function computeRemotes(repoPath, branch, uncheckedNames) {
  const namesRaw = await runGit(['remote'], repoPath);
  const names = namesRaw ? namesRaw.split('\n').filter(Boolean) : [];

  return Promise.all(
    names.map(async (name) => {
      const url = await runGit(['remote', 'get-url', name], repoPath);
      const ref = `${name}/${branch}`;
      let hasBranch = false;
      let ahead = 0;
      let behind = 0;

      if (branch) {
        const verified = await runGit(['rev-parse', '--verify', '--quiet', ref], repoPath);
        hasBranch = verified.length > 0;
        if (hasBranch) {
          const [aheadRaw, behindRaw] = await Promise.all([
            runGit(['rev-list', '--count', `${ref}..HEAD`], repoPath),
            runGit(['rev-list', '--count', `HEAD..${ref}`], repoPath),
          ]);
          ahead = aheadRaw ? Number(aheadRaw) : 0;
          behind = behindRaw ? Number(behindRaw) : 0;
        }
      }

      return {
        name,
        url,
        checked: !uncheckedNames.includes(name),
        hasBranch,
        ahead,
        behind,
      };
    })
  );
}

/**
 * Repo-level (not per-tracked-path — see docs/actions.md) "how far past the last release is
 * this" indicator: the nearest reachable tag from HEAD, plus how many commits since. Prefers an
 * annotated tag (`git describe`'s default) over a lightweight one even when the lightweight tag
 * is more recent — an annotated tag is almost always the deliberate "this is a release" marker,
 * a lightweight one is more often just a stray pointer someone dropped — and only falls back to
 * `--tags` (which considers both kinds) when there's no annotated tag reachable at all. `--long`
 * forces the `<tag>-<count>-g<hash>` form even when HEAD sits exactly on the tag, so parsing
 * doesn't need a second code path for that case. Returns null when the repo has no tags at all
 * (the common case for a lot of repos here) — that's not an error, just nothing to show.
 */
async function computeLastTag(repoPath) {
  let raw = await runGit(['describe', '--long'], repoPath);
  if (!raw) raw = await runGit(['describe', '--tags', '--long'], repoPath);
  if (!raw) return null;

  // Tag names can themselves contain hyphens, so anchor on the trailing "-<count>-g<hash>"
  // that --long always appends rather than splitting on the first hyphen.
  const match = raw.match(/^(.+)-(\d+)-g[0-9a-fA-F]+$/);
  if (!match) return null;

  return { name: match[1], commitsSince: Number(match[2]) };
}

/**
 * A branch "needs a push" if there's nowhere safe to push it (no remote at all — same as
 * legacy behavior), or if any *checked* remote either has no matching branch ref yet or is
 * ahead of that remote. A repo with remotes but where the user has unchecked all of them is
 * considered up to date (they've explicitly said none of these need to stay in sync).
 */
function computeNeedsPush(remotes) {
  if (remotes.length === 0) return true;
  const checked = remotes.filter((r) => r.checked);
  if (checked.length === 0) return false;
  return checked.some((r) => !r.hasBranch || r.ahead > 0);
}

/**
 * Recomputes one repo's remotes, needsPush, pathStatuses, and resolved actions against the
 * (possibly just-edited) trackedPaths / uncheckedRemotes / pathStacks / action overrides, without
 * rescanning every scan root. Used right after a PATCH or an action run so the UI updates
 * immediately instead of waiting for the next full scan. `stackDefaults` is config.stackDefaults
 * (see electron/config.js) — needed to resolve test/build steps for whatever stack each tracked
 * path currently reports.
 */
export async function recomputeRepoStatus(
  repoPath,
  trackedPaths,
  uncheckedRemotes,
  pathStacks,
  stackDefaults
) {
  const [status, branch, lastTag] = await Promise.all([
    runGitStatus(repoPath),
    runGit(['branch', '--show-current'], repoPath),
    computeLastTag(repoPath),
  ]);
  const statusLines = status ? status.split('\n') : [];

  const remotes = await computeRemotes(repoPath, branch || null, uncheckedRemotes ?? []);
  const needsPush = computeNeedsPush(remotes);
  const pathStatuses = await computePathStatuses(
    repoPath,
    statusLines,
    needsPush,
    trackedPaths,
    pathStacks
  );
  const actions = resolveAllActions(repoPath, pathStatuses, { stackDefaults });
  const actionOverrides = getActionOverrides(repoPath);

  return { remotes, needsPush, pathStatuses, actions, actionOverrides, lastTag };
}

/**
 * Runs `git fetch` for every currently-checked remote (in parallel, failures isolated per
 * remote), then recomputes the repo's status against the fresh refs.
 */
export async function fetchRemotesAndRefresh(
  repoPath,
  trackedPaths,
  uncheckedRemotes,
  pathStacks,
  stackDefaults
) {
  const namesRaw = await runGit(['remote'], repoPath);
  const allNames = namesRaw ? namesRaw.split('\n').filter(Boolean) : [];
  const checkedNames = allNames.filter((name) => !(uncheckedRemotes ?? []).includes(name));

  const fetchResults = await Promise.all(
    checkedNames.map(async (name) => {
      try {
        const { stdout, stderr } = await execFileAsync('git', ['fetch', name], {
          cwd: repoPath,
          timeout: 5 * 60 * 1000,
        });
        return { name, ok: true, stdout, stderr };
      } catch (err) {
        return { name, ok: false, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message };
      }
    })
  );

  const { remotes, needsPush, pathStatuses, actions, actionOverrides, lastTag } =
    await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);

  return { fetchResults, remotes, needsPush, pathStatuses, actions, actionOverrides, lastTag };
}

/**
 * Runs `git push <remote> <current-branch>` for every currently-checked remote (in parallel,
 * failures isolated per remote), then recomputes the repo's status. Mirrors fetchRemotesAndRefresh
 * exactly — push was previously not remote-aware at all, which was the first inconsistency
 * docs/actions.md called out.
 */
export async function pushRemotesAndRefresh(
  repoPath,
  trackedPaths,
  uncheckedRemotes,
  pathStacks,
  stackDefaults
) {
  const [namesRaw, branch] = await Promise.all([
    runGit(['remote'], repoPath),
    runGit(['branch', '--show-current'], repoPath),
  ]);
  const allNames = namesRaw ? namesRaw.split('\n').filter(Boolean) : [];
  const checkedNames = allNames.filter((name) => !(uncheckedRemotes ?? []).includes(name));

  const pushResults = await Promise.all(
    checkedNames.map(async (name) => {
      if (!branch) {
        return {
          name,
          ok: false,
          stdout: '',
          stderr: 'no branch checked out (detached HEAD) — nothing to push',
        };
      }
      try {
        const { stdout, stderr } = await execFileAsync('git', ['push', name, branch], {
          cwd: repoPath,
          timeout: 5 * 60 * 1000,
        });
        return { name, ok: true, stdout, stderr };
      } catch (err) {
        return { name, ok: false, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message };
      }
    })
  );

  const { remotes, needsPush, pathStatuses, actions, actionOverrides, lastTag } =
    await recomputeRepoStatus(repoPath, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults);

  return { pushResults, remotes, needsPush, pathStatuses, actions, actionOverrides, lastTag };
}

async function scanOneRepo(repoPath, scanRoot, trackedPaths, uncheckedRemotes, pathStacks, stackDefaults) {
  const [status, logLine, branch, detectedType, lastTag] = await Promise.all([
    runGitStatus(repoPath),
    runGit(['log', '-1', '--format=%ct|%s'], repoPath),
    runGit(['branch', '--show-current'], repoPath),
    detectType(repoPath),
    computeLastTag(repoPath),
  ]);

  const statusLines = status ? status.split('\n') : [];
  const hasStaged = statusLines.some((l) => l[0] !== ' ' && l[0] !== '?');
  const hasUntracked = statusLines.some((l) => l.startsWith('??'));
  const hasUncommitted = statusLines.length > 0;

  const [ctRaw, ...msgParts] = logLine ? logLine.split('|') : [];
  const lastCommitDate = ctRaw ? new Date(Number(ctRaw) * 1000).toISOString() : null;
  const lastCommitMessage = msgParts.length ? msgParts.join('|') : null;

  const relativePath = path.relative(scanRoot, repoPath) || '.';
  const name = path.basename(repoPath);

  const remotes = await computeRemotes(repoPath, branch || null, uncheckedRemotes);
  const needsPush = computeNeedsPush(remotes);
  const hasRemote = remotes.length > 0;

  // aheadCount/behindCount surfaced in the status line refer to the checked-out branch's
  // default upstream (still meaningful for the commit-count blurb), falling back to 0 when
  // there's no upstream configured at all.
  const upstreamRemote = remotes.find((r) => r.checked && r.hasBranch) ?? remotes.find((r) => r.hasBranch);
  const aheadCount = upstreamRemote?.ahead ?? 0;
  const behindCount = upstreamRemote?.behind ?? 0;

  const pathStatuses = await computePathStatuses(
    repoPath,
    statusLines,
    needsPush,
    trackedPaths,
    pathStacks
  );
  const actions = resolveAllActions(repoPath, pathStatuses, { stackDefaults });
  const actionOverrides = getActionOverrides(repoPath);

  return {
    path: repoPath,
    relativePath,
    name,
    branch: branch || null,
    hasUncommitted,
    hasUntracked,
    hasStaged,
    changedFiles: statusLines.length,
    aheadCount,
    behindCount,
    hasRemote,
    hasUpstream: !!upstreamRemote,
    needsPush,
    remotes,
    pathStatuses,
    actions,
    actionOverrides,
    lastTag,
    lastCommitDate,
    lastCommitMessage,
    detectedType,
  };
}

/**
 * Scans every root in `scanRoots` for git repos and returns the full per-repo payload
 * (git status merged with DB metadata: priority, notes, namespace, stack, trackedPaths,
 * uncheckedRemotes). Each repo carries the `root` it was found under, and its `relativePath` is
 * relative to that root. Roots may overlap (one nested in another): a repo is reported once,
 * under the first root listed that contains it. A missing or unreadable root contributes nothing.
 * `scanRoot` (a single string) is still accepted for callers that predate multiple roots.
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
  const relativeTo = (repoPath) => path.relative(rootOf.get(repoPath), repoPath) || '.';

  // Make sure every discovered repo has a row in the DB *before* reading trackedPaths back —
  // computePathStatuses needs each repo's tracked paths as it scans.
  for (const repoPath of repoPaths) {
    touchRepo({
      path: repoPath,
      relativePath: relativeTo(repoPath),
      name: path.basename(repoPath),
    });
  }

  const meta = getAllRepoMeta();

  const results = await Promise.all(
    repoPaths.map((repoPath) =>
      scanOneRepo(
        repoPath,
        rootOf.get(repoPath),
        meta.get(repoPath)?.trackedPaths ?? ['/'],
        meta.get(repoPath)?.uncheckedRemotes ?? [],
        meta.get(repoPath)?.pathStacks ?? {},
        stackDefaults
      )
    )
  );

  return results
    .map((repo) => ({
      ...repo,
      root: rootOf.get(repo.path),
      priority: meta.get(repo.path)?.priority ?? 'medium',
      notes: meta.get(repo.path)?.notes ?? null,
      namespace: meta.get(repo.path)?.namespace ?? 'default',
      trackedPaths: meta.get(repo.path)?.trackedPaths ?? ['/'],
      uncheckedRemotes: meta.get(repo.path)?.uncheckedRemotes ?? [],
      pathStacks: meta.get(repo.path)?.pathStacks ?? {},
    }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}
