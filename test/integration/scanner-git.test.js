// The git reads behind a scan (git-scanner.js): porcelain v2 parsing on awkward working trees,
// remote ahead/behind without one process per remote, the process budget per repo, the
// concurrency cap, and .repocafe.json taking precedence over the database. Real repos only.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createTempHome, removeTempHome } from '../helpers/tmp-home.js';
import { git, gitAvailable, createRepo, createScanRoot, removeScanRoot } from '../helpers/git-fixture.js';

const home = createTempHome();
const scanner = await import('../../electron/lib/git-scanner.js');
const db = await import('../../electron/lib/db.js');
const { scanRepos, recomputeRepoStatus, gitLimiter, GIT_CONCURRENCY, parseStatusV2 } = scanner;

const skip = gitAvailable() ? false : 'git is not available on PATH';
const stackDefaults = { test: { node: 'npm test' }, build: { node: 'npm run build' } };
const root = createScanRoot();
after(() => {
  removeScanRoot(root);
  removeTempHome(home);
});

const scanOne = async (repoPath) =>
  (await scanRepos({ scanRoots: [root], ignoredFolders: [], stackDefaults })).find((r) => r.path === repoPath);

/** Registers a repo in the database, as a first scan would, so settings can be written to it. */
const known = (repoPath) => db.touchRepo({ path: repoPath, relativePath: path.basename(repoPath), name: path.basename(repoPath) });

/** A bare repo to push to, so remote-tracking refs are real. */
function withOrigin(repoPath, name = 'origin') {
  const bare = path.join(root, `${path.basename(repoPath)}-${name}.git`);
  git(root, 'init', '-q', '--bare', bare);
  git(repoPath, 'remote', 'add', name, bare);
  git(repoPath, 'push', '-q', name, 'HEAD:main');
  git(repoPath, 'fetch', '-q', name);
  return bare;
}

describe('parseStatusV2', () => {
  test('reads the branch headers and every entry kind', () => {
    const raw = [
      '# branch.oid abc123',
      '# branch.head feature/x',
      '# branch.upstream origin/feature/x',
      '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaa aaa src/with space.js',
      '1 A. N... 000000 100644 100644 000 bbb new.txt',
      '2 R. N... 100644 100644 100644 ccc ccc R100 renamed.txt',
      'old name.txt',
      'u UU N... 100644 100644 100644 100644 d1 d2 d3 conflict.txt',
      '? untracked dir/',
      '',
    ].join('\0');
    const s = parseStatusV2(raw);
    assert.equal(s.head, 'feature/x');
    assert.equal(s.upstream, 'origin/feature/x');
    assert.deepEqual([s.ahead, s.behind], [2, 1]);
    assert.deepEqual(s.entries, [
      { code: ' M', filePath: 'src/with space.js' },
      { code: 'A ', filePath: 'new.txt' },
      { code: 'R ', filePath: 'renamed.txt' },
      { code: 'UU', filePath: 'conflict.txt' },
      { code: '??', filePath: 'untracked dir/' },
    ]);
  });

  test('an initial commit and a detached HEAD read as null', () => {
    const s = parseStatusV2('# branch.oid (initial)\0# branch.head (detached)\0');
    assert.equal(s.oid, null);
    assert.equal(s.head, null);
  });
});

describe('scan — working tree details', { skip }, () => {
  test('a rename, a path with spaces and accents, staged and untracked files are all counted', async () => {
    const repo = createRepo(root, 'tree', { files: { 'a.txt': 'a\n', 'dir/é t é.txt': 'x\n' } });
    git(repo, 'mv', 'a.txt', 'b.txt');
    writeFileSync(path.join(repo, 'dir', 'é t é.txt'), 'changed\n');
    mkdirSync(path.join(repo, 'fresh'));
    writeFileSync(path.join(repo, 'fresh', 'n.txt'), 'n\n');
    const r = await scanOne(repo);
    assert.equal(r.changedFiles, 3);
    assert.equal(r.hasStaged, true);
    assert.equal(r.hasUntracked, true);
    assert.equal(r.pathStatuses[0].dot, 'red');
  });

  test('tracked-path bucketing sees unquoted paths with spaces', async () => {
    const repo = createRepo(root, 'spaces', { files: { 'my app/index.js': '1\n' } });
    known(repo);
    db.updateRepoMeta(repo, { trackedPaths: ['/', '/my app'] });
    writeFileSync(path.join(repo, 'my app', 'index.js'), '2\n');
    const r = await scanOne(repo);
    const sub = r.pathStatuses.find((p) => p.path === '/my app');
    assert.equal(sub.changedFiles, 1);
    assert.equal(r.pathStatuses.find((p) => p.path === '/').changedFiles, 0);
  });

  test('a detached HEAD has no branch, but still a last commit', async () => {
    const repo = createRepo(root, 'detached');
    git(repo, 'checkout', '-q', '--detach');
    const r = await scanOne(repo);
    assert.equal(r.branch, null);
    assert.ok(r.lastCommitDate);
    assert.ok(r.lastCommitMessage);
  });
});

describe('scan — remotes and branches', { skip }, () => {
  test('ahead/behind per remote, from status for the upstream and rev-list for the others', async () => {
    const repo = createRepo(root, 'remotes');
    withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    withOrigin(repo, 'mirror');
    writeFileSync(path.join(repo, 'more.txt'), 'x\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'ahead of both');
    git(repo, 'push', '-q', 'mirror', 'HEAD:main');
    git(repo, 'fetch', '-q', 'mirror');
    writeFileSync(path.join(repo, 'even-more.txt'), 'y\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'one more');

    const r = await scanOne(repo);
    const byName = Object.fromEntries(r.remotes.map((x) => [x.name, x]));
    assert.deepEqual([byName.origin.ahead, byName.origin.behind], [2, 0]);
    assert.deepEqual([byName.mirror.ahead, byName.mirror.behind], [1, 0]);
    assert.equal(r.aheadCount, 2, 'the status line follows the upstream');
    assert.equal(r.needsPush, true);
  });

  test('local branches report what is not pushed: ahead, gone, or no upstream', async () => {
    const repo = createRepo(root, 'branches');
    withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    git(repo, 'checkout', '-q', '-b', 'wip');
    writeFileSync(path.join(repo, 'w.txt'), 'w\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'wip');
    git(repo, 'push', '-q', '-u', 'origin', 'wip');
    git(repo, 'push', '-q', 'origin', '--delete', 'wip');
    git(repo, 'fetch', '-q', '--prune', 'origin');
    git(repo, 'checkout', '-q', '-b', 'local-only');

    const r = await scanOne(repo);
    const b = Object.fromEntries(r.branches.map((x) => [x.name, x]));
    assert.equal(b.wip.gone, true);
    assert.equal(b['local-only'].upstream, null);
    assert.equal(b['local-only'].current, true);
    assert.equal(b.main.upstream, 'origin/main');
  });

  test('a lightweight tag is found when there is no annotated one', async () => {
    const repo = createRepo(root, 'light-tag');
    git(repo, 'tag', 'v0.1');
    writeFileSync(path.join(repo, 'n.txt'), 'n\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'after tag');
    const r = await scanOne(repo);
    assert.deepEqual(r.lastTag, { name: 'v0.1', commitsSince: 1 });
  });
});

describe('scan — process budget', { skip }, () => {
  test('a clean repo in sync with its remote costs at most 4 git processes', async () => {
    const repo = createRepo(root, 'budget', { tag: 'v1.0.0' });
    withOrigin(repo);
    withOrigin(repo, 'mirror');
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    const before = gitLimiter.stats.started;
    await recomputeRepoStatus(repo, ['/'], [], {}, stackDefaults);
    const calls = gitLimiter.stats.started - before;
    assert.ok(calls <= 4, `expected ≤ 4 git processes, got ${calls}`);
  });

  test('a repo without tags skips describe entirely', async () => {
    const repo = createRepo(root, 'budget-notag');
    const before = gitLimiter.stats.started;
    await recomputeRepoStatus(repo, ['/'], [], {}, stackDefaults);
    assert.equal(gitLimiter.stats.started - before, 3);
  });

  test('a scan never runs more git processes at once than the limit', async () => {
    const many = createScanRoot();
    try {
      for (let i = 0; i < 25; i++) createRepo(many, `r${i}`);
      gitLimiter.stats.peak = 0;
      await scanRepos({ scanRoots: [many], ignoredFolders: [], stackDefaults });
      assert.ok(gitLimiter.stats.peak <= GIT_CONCURRENCY, `peak ${gitLimiter.stats.peak} > ${GIT_CONCURRENCY}`);
      assert.ok(gitLimiter.stats.peak > 1, 'and it does run in parallel');
    } finally {
      removeScanRoot(many);
    }
  });
});

describe('scan — .repocafe.json', { skip }, () => {
  test('paths and actions from the file win over the database', async () => {
    const repo = createRepo(root, 'with-config', { files: { 'web/package.json': '{}' } });
    known(repo);
    db.updateRepoMeta(repo, { trackedPaths: ['/'], pathStacks: { '/': 'rust' } });
    db.setActionOverride(repo, 'test', [{ name: 'local', cwd: '/', command: 'local test' }]);
    writeFileSync(
      path.join(repo, '.repocafe.json'),
      JSON.stringify({ paths: { '/': null, '/web': 'node' }, actions: { test: 'npm run test:ci', pack: 'npm pack' } })
    );
    const r = await scanOne(repo);
    assert.deepEqual(r.trackedPaths, ['/', '/web']);
    assert.deepEqual(r.pathStacks, { '/web': 'node' });
    assert.equal(r.actions.test[0].command, 'npm run test:ci');
    assert.equal(r.actionSources.test, 'repo');
    assert.deepEqual(r.actions.pack, [{ name: 'pack', cwd: '/', command: 'npm pack' }]);
    assert.equal(r.repoConfig.present, true);
    assert.equal(r.repoConfig.trusted, false, 'commands from the repo start unapproved');
  });

  test('an invalid file is reported and ignored — the database settings apply', async () => {
    const repo = createRepo(root, 'bad-config');
    known(repo);
    db.setActionOverride(repo, 'test', [{ name: 'local', cwd: '/', command: 'local test' }]);
    writeFileSync(path.join(repo, '.repocafe.json'), '{ "actions": ');
    const r = await scanOne(repo);
    assert.match(r.repoConfig.error, /not valid JSON/);
    assert.equal(r.actions.test[0].command, 'local test');
    assert.equal(r.actionSources.test, 'local');
  });
});

const { fastForwardBlocker, fastForwardAndRefresh, pullAndRefresh } = scanner;

/** A second clone of `bare`, to make commits "elsewhere" and push them. */
function otherClone(bare, name) {
  const dir = path.join(root, name);
  git(root, 'clone', '-q', bare, dir);
  return dir;
}

function commit(repo, file, msg = file) {
  writeFileSync(path.join(repo, file), `${msg}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', msg);
}

describe('at risk — work that exists only on this machine', { skip }, () => {
  test('a clean repo whose branches are all pushed is not at risk, and costs nothing extra', async () => {
    const repo = createRepo(root, 'safe');
    withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    const before = gitLimiter.stats.started;
    const r = await recomputeRepoStatus(repo, ['/'], [], {}, stackDefaults);
    assert.equal(gitLimiter.stats.started - before, 3);
    assert.equal(r.atRisk.any, false);
    assert.deepEqual(r.atRisk.branches, []);
  });

  test('an unpushed branch other than the current one is reported, a pushed one without upstream is not', async () => {
    const repo = createRepo(root, 'side-branches');
    withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    git(repo, 'checkout', '-q', '-b', 'experiment');
    commit(repo, 'exp.txt');
    git(repo, 'checkout', '-q', '-b', 'published', 'main');
    commit(repo, 'pub.txt');
    git(repo, 'push', '-q', 'origin', 'published'); // pushed, but no upstream configured
    git(repo, 'fetch', '-q', 'origin');
    git(repo, 'checkout', '-q', 'main');
    const r = await scanOne(repo);
    assert.deepEqual(r.atRisk.branches.map((b) => b.name), ['experiment']);
    assert.equal(r.atRisk.branches[0].ahead, null, 'never pushed');
    assert.equal(r.atRisk.branches[0].current, false);
    assert.equal(r.needsPush, false, 'the current branch itself is fine — that is exactly what was missed before');
    assert.equal(r.atRisk.any, true);
  });

  test('a branch ahead of its upstream counts its commits; one pushed to a mirror is safe', async () => {
    const repo = createRepo(root, 'ahead-or-mirrored');
    withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    withOrigin(repo, 'mirror');
    commit(repo, 'one.txt');
    commit(repo, 'two.txt');
    git(repo, 'checkout', '-q', '-b', 'mirrored', 'origin/main'); // not containing main's 2 commits
    commit(repo, 'three.txt');
    git(repo, 'push', '-q', 'mirror', 'mirrored');
    git(repo, 'fetch', '-q', 'mirror');
    git(repo, 'checkout', '-q', 'main');
    const r = await scanOne(repo);
    const byName = Object.fromEntries(r.atRisk.branches.map((b) => [b.name, b]));
    assert.equal(byName.main.ahead, 2);
    assert.equal(byName.main.current, true);
    assert.equal(byName.mirrored, undefined, 'on the mirror, so not only here');
  });

  test('stashes are listed with their message', async () => {
    const repo = createRepo(root, 'stashed');
    withOrigin(repo);
    writeFileSync(path.join(repo, 'README.md'), 'wip\n');
    git(repo, 'stash', 'push', '-q', '-m', 'half-done refactor');
    const r = await scanOne(repo);
    assert.equal(r.atRisk.stashes.length, 1);
    assert.equal(r.atRisk.stashes[0].ref, 'stash@{0}');
    assert.match(r.atRisk.stashes[0].message, /half-done refactor/);
    assert.equal(r.atRisk.uncommitted, 0);
    assert.equal(r.atRisk.any, true);
  });

  test('a repo with no remote is at risk as a whole, every branch included', async () => {
    const repo = createRepo(root, 'lonely');
    git(repo, 'branch', 'other');
    const r = await scanOne(repo);
    assert.equal(r.atRisk.noRemote, true);
    assert.deepEqual(r.atRisk.branches.map((b) => b.name).sort(), ['main', 'other']);
  });
});

describe('pull — fast-forward only', { skip }, () => {
  function behindRepo(name) {
    const repo = createRepo(root, name);
    const bare = withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    const other = otherClone(bare, `${name}-elsewhere`);
    commit(other, 'remote-change.txt');
    git(other, 'push', '-q', 'origin', 'HEAD:main');
    git(repo, 'fetch', '-q', 'origin');
    return repo;
  }

  test('fastForwardBlocker explains every case', () => {
    const base = { branch: 'main', upstream: 'origin/main', upstreamAhead: 0, upstreamBehind: 2, changedFiles: 0 };
    assert.equal(fastForwardBlocker(base), null);
    assert.equal(fastForwardBlocker({ ...base, branch: null }), 'detached');
    assert.equal(fastForwardBlocker({ ...base, upstream: null }), 'no-upstream');
    assert.equal(fastForwardBlocker({ ...base, upstreamBehind: null }), 'upstream-gone');
    assert.equal(fastForwardBlocker({ ...base, upstreamBehind: 0 }), 'up-to-date');
    assert.equal(fastForwardBlocker({ ...base, changedFiles: 1 }), 'dirty');
    assert.equal(fastForwardBlocker({ ...base, upstreamAhead: 1 }), 'diverged');
  });

  test('the scan reports how far behind the upstream is', async () => {
    const repo = behindRepo('behind');
    const r = await scanOne(repo);
    assert.equal(r.upstream, 'origin/main');
    assert.equal(r.upstreamBehind, 1);
    assert.equal(r.behindCount, 1);
  });

  test('a clean repo behind its upstream is fast-forwarded, without network', async () => {
    const repo = behindRepo('ff-ok');
    const { pullResult, upstreamBehind, lastCommitMessage } = await fastForwardAndRefresh(repo, ['/'], [], {}, stackDefaults);
    assert.equal(pullResult.ok, true);
    assert.equal(upstreamBehind, 0);
    assert.equal(lastCommitMessage, 'remote-change.txt');
  });

  test('a dirty or diverged repo is left untouched', async () => {
    const dirty = behindRepo('ff-dirty');
    writeFileSync(path.join(dirty, 'README.md'), 'local edit\n');
    const headBefore = git(dirty, 'rev-parse', 'HEAD');
    const d = await fastForwardAndRefresh(dirty, ['/'], [], {}, stackDefaults);
    assert.equal(d.pullResult.skipped, 'dirty');
    assert.equal(git(dirty, 'rev-parse', 'HEAD'), headBefore);

    const diverged = behindRepo('ff-diverged');
    commit(diverged, 'local-only.txt');
    const v = await fastForwardAndRefresh(diverged, ['/'], [], {}, stackDefaults);
    assert.equal(v.pullResult.skipped, 'diverged');
  });

  test('the per-repo pull fetches and fast-forwards; with no upstream it explains why', async () => {
    const repo = createRepo(root, 'pull-net');
    const bare = withOrigin(repo);
    git(repo, 'branch', '-q', '--set-upstream-to=origin/main');
    const other = otherClone(bare, 'pull-net-elsewhere');
    commit(other, 'fresh.txt');
    git(other, 'push', '-q', 'origin', 'HEAD:main');
    const r = await pullAndRefresh(repo, ['/'], [], {}, stackDefaults);
    assert.equal(r.pullResult.ok, true, r.pullResult.stderr);
    assert.equal(r.lastCommitMessage, 'fresh.txt');

    const lone = createRepo(root, 'pull-no-upstream');
    const n = await pullAndRefresh(lone, ['/'], [], {}, stackDefaults);
    assert.equal(n.pullResult.ok, false);
    assert.match(n.pullResult.stderr, /no upstream/);
  });
});
