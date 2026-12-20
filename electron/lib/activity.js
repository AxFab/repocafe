// Activity journal: "what did I commit, where, this week" across every repo — for timesheets.
//
// Per repo, one `git log --all --no-merges --since --until --author…`. "I" is the repo's own
// user.email (local config, else global) plus any extra identity listed in Settings (an old work
// address, a GitHub noreply…). --all with --source reports each commit once, with the branch it was
// found on, so work on a feature branch that was never merged still counts. Grouped by author date:
// that's when the work was done, and a rebase keeps it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLimiter } from './limit.js';

const execFileAsync = promisify(execFile);
const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
const limiter = createLimiter(8);

async function git(args, cwd) {
  try {
    const { stdout } = await limiter(() => execFileAsync('git', args, { cwd, env: READ_ENV, maxBuffer: 32 * 1024 * 1024 }));
    return stdout;
  } catch {
    return null;
  }
}

/** git --author takes a regex: match the identity literally. */
export function authorPattern(identity) {
  return identity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The identities that count as "me" in a repo: its effective user.email + the extra ones. */
export async function identitiesFor(repoPath, extra = []) {
  const email = (await git(['config', 'user.email'], repoPath))?.trim();
  return [...new Set([email, ...extra].filter(Boolean))];
}

const FORMAT = ['%H', '%at', '%an', '%ae', '%S', '%s'].join('%x00');

/** `git log` output (FORMAT, one commit per line) → commits. */
export function parseLog(raw) {
  const commits = [];
  for (const line of (raw ?? '').split('\n')) {
    if (!line) continue;
    const [hash, at, authorName, authorEmail, source, ...subject] = line.split('\0');
    commits.push({
      hash,
      date: new Date(Number(at) * 1000).toISOString(),
      authorName,
      authorEmail,
      branch: (source || '').replace(/^refs\/(heads|remotes)\//, '') || null,
      subject: subject.join('\0'),
    });
  }
  return commits;
}

// git's --since/--until look at the *committer* date, but the journal is about when the work was
// done — the *author* date, which a rebase or cherry-pick keeps while moving the committer date.
// So git is asked for a wider window and the author date is filtered here.
const MARGIN_MS = 30 * 24 * 3600 * 1000;

/** One repo's commits by `identities` whose author date is in [since, until) (ISO strings). */
export async function repoActivity(repoPath, { since, until, identities }) {
  if (!identities.length) return [];
  const from = Date.parse(since);
  const to = until ? Date.parse(until) : Infinity;
  const args = [
    'log',
    '--all',
    '--source',
    '--no-merges',
    `--format=${FORMAT}`,
    `--since=${new Date(from - MARGIN_MS).toISOString()}`,
  ];
  for (const id of identities) args.push(`--author=${authorPattern(id)}`);
  return parseLog(await git(args, repoPath)).filter((c) => {
    const t = Date.parse(c.date);
    return t >= from && t < to;
  });
}

/**
 * Every repo's commits in the range, newest first: [{ repoPath, hash, date, subject, branch, … }],
 * plus the identities used per repo (so the UI can say whose commits these are).
 */
export async function collectActivity(repos, { since, until, extraIdentities = [] }) {
  const identities = new Set(extraIdentities);
  const results = await Promise.all(
    repos.map(async (repo) => {
      const ids = await identitiesFor(repo.path, extraIdentities);
      ids.forEach((id) => identities.add(id));
      const commits = await repoActivity(repo.path, { since, until, identities: ids });
      return commits.map((c) => ({ ...c, repoPath: repo.path }));
    })
  );
  const commits = results.flat().sort((a, b) => b.date.localeCompare(a.date));
  return { commits, identities: [...identities] };
}
