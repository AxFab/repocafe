// Builds real git repositories in a temp directory, for the tests that exercise the scanner.
//
// These are actual `git init` + `git commit` repos rather than fixtures checked into the source
// tree: the scanner's whole job is reading git's output, so faking git would only test the fake.
// Every command runs with `-c` identity flags and an empty global config so a contributor's own
// ~/.gitconfig (or the lack of one, on CI) can't change the outcome.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};

const IDENTITY = [
  '-c',
  'user.name=RepoCafe Test',
  '-c',
  'user.email=test@example.invalid',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'init.defaultBranch=main',
];

/** Runs a git command in `cwd`, throwing on a non-zero exit. */
export function git(cwd, ...args) {
  return execFileSync('git', [...IDENTITY, ...args], {
    cwd,
    env: GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** True when a usable `git` is on PATH — tests skip themselves rather than fail without it. */
export function gitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Creates an empty temp directory to be used as a scanRoot. */
export function createScanRoot() {
  return mkdtempSync(path.join(tmpdir(), 'repocafe-scanroot-'));
}

export function removeScanRoot(dir) {
  if (dir) rmSync(dir, { recursive: true, force: true });
}

/**
 * Creates a git repo at `<root>/<relativePath>` with one commit.
 *
 * @param {object} [options]
 * @param {Record<string, string>} [options.files] extra files to write, relative path -> contents
 * @param {boolean} [options.dirty] leave an uncommitted modification behind
 * @param {boolean} [options.untracked] leave an untracked file behind
 * @param {string} [options.tag] tag the first commit
 * @returns {string} the repo's absolute path
 */
export function createRepo(root, relativePath, options = {}) {
  const repoPath = path.join(root, relativePath);
  mkdirSync(repoPath, { recursive: true });
  git(repoPath, 'init', '--quiet');

  writeFileSync(path.join(repoPath, 'README.md'), `# ${path.basename(repoPath)}\n`);
  for (const [file, contents] of Object.entries(options.files ?? {})) {
    const target = path.join(repoPath, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  git(repoPath, 'add', '.');
  git(repoPath, 'commit', '--quiet', '-m', 'Initial commit');

  if (options.tag) git(repoPath, 'tag', options.tag);
  if (options.dirty) writeFileSync(path.join(repoPath, 'README.md'), '# changed\n');
  if (options.untracked) writeFileSync(path.join(repoPath, 'scratch.txt'), 'not added\n');

  return repoPath;
}
