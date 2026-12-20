// electron/lib/git-scanner.js — end to end against real git repositories.
//
// Slower than the unit tests (it shells out to git a few dozen times) but it's the only way to
// check the thing that actually breaks: how git's output is parsed. Skips itself when git isn't
// on PATH instead of failing.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTempHome, removeTempHome } from '../helpers/tmp-home.js';
import {
  git,
  gitAvailable,
  createRepo,
  createScanRoot,
  removeScanRoot,
} from '../helpers/git-fixture.js';

const home = createTempHome();
const { scanRepos, recomputeRepoStatus } = await import('../../electron/lib/git-scanner.js');
const db = await import('../../electron/lib/db.js');

const skip = gitAvailable() ? false : 'git is not available on PATH';

const scanRoot = createScanRoot();
after(() => {
  removeScanRoot(scanRoot);
  removeTempHome(home);
});

const stackDefaults = { test: { node: 'npm test' }, build: { node: 'npm run build' } };

describe('scanRepos', { skip }, () => {
  test('finds every repo under scanRoot, sorted by relative path', async () => {
    createRepo(scanRoot, 'clean-repo', { files: { 'package.json': '{"name":"clean"}\n' } });
    createRepo(scanRoot, 'nested/dirty-repo', { dirty: true, untracked: true });

    // A repo inside an ignored folder must not be picked up, and neither must a plain directory.
    createRepo(scanRoot, 'node_modules/vendored-repo');
    mkdirSync(path.join(scanRoot, 'not-a-repo'), { recursive: true });
    writeFileSync(path.join(scanRoot, 'not-a-repo', 'file.txt'), 'hello\n');

    const repos = await scanRepos({
      scanRoot,
      ignoredFolders: ['node_modules', '.git', 'dist'],
      stackDefaults,
    });

    assert.deepEqual(
      repos.map((r) => r.relativePath),
      ['clean-repo', path.join('nested', 'dirty-repo')]
    );
  });

  test('reports a clean repo as clean, with its stack-derived actions filled in', async () => {
    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    const clean = repos.find((r) => r.name === 'clean-repo');

    assert.equal(clean.hasUncommitted, false);
    assert.equal(clean.changedFiles, 0);
    assert.equal(clean.hasRemote, false, 'the fixture has no remote configured');
    assert.equal(clean.branch, 'main');
    assert.equal(clean.detectedType, 'node', 'a package.json at the root means the node stack');
    assert.deepEqual(
      clean.actions.test.map((s) => s.command),
      ['npm test']
    );
    assert.deepEqual(clean.actions.deploy, [], 'no default deploy for any stack');
  });

  test('reports modified and untracked files on a dirty repo', async () => {
    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    const dirty = repos.find((r) => r.name === 'dirty-repo');

    assert.equal(dirty.hasUncommitted, true);
    assert.ok(dirty.changedFiles >= 2);
    assert.equal(dirty.pathStatuses[0].dot, 'red', 'a modified file outranks the untracked one');
  });

  test('carries the per-repo metadata from the database onto the scan result', async () => {
    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    for (const repo of repos) {
      assert.equal(repo.priority, 'normal');
      assert.equal(repo.archived, false);
      assert.equal(repo.namespace, 'default');
      assert.deepEqual(repo.trackedPaths, ['/']);
    }
  });

  test('surfaces the last tag and how far past it the repo is', async () => {
    const tagged = createRepo(scanRoot, 'tagged-repo', { tag: 'v1.2.3' });
    writeFileSync(path.join(tagged, 'CHANGELOG.md'), '# 1.2.4\n');
    git(tagged, 'add', '.');
    git(tagged, 'commit', '--quiet', '-m', 'After the tag');

    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    const repo = repos.find((r) => r.name === 'tagged-repo');

    assert.equal(repo.lastTag?.name, 'v1.2.3');
    assert.equal(repo.lastTag?.commitsSince, 1);
    assert.match(repo.lastCommitMessage, /After the tag/);
  });
});

describe('recomputeRepoStatus', { skip }, () => {
  test('re-reads one repo, and its per-path status dot follows the working tree', async () => {
    const repoPath = path.join(scanRoot, 'clean-repo');

    const before = await recomputeRepoStatus(repoPath, ['/'], [], {}, stackDefaults);
    const rootBefore = before.pathStatuses.find((p) => p.path === '/');
    assert.equal(rootBefore.changedFiles, 0);
    assert.equal(rootBefore.dot, 'yellow', 'clean, but with no remote there is nothing to push to');

    writeFileSync(path.join(repoPath, 'package.json'), '{"name":"clean","private":true}\n');

    const after = await recomputeRepoStatus(repoPath, ['/'], [], {}, stackDefaults);
    const rootAfter = after.pathStatuses.find((p) => p.path === '/');
    assert.equal(rootAfter.changedFiles, 1);
    assert.equal(rootAfter.dot, 'red', 'a modified tracked file turns the dot red');
  });

  test('a manual stack override wins over what the directory looks like', async () => {
    const repoPath = path.join(scanRoot, 'clean-repo');
    const result = await recomputeRepoStatus(repoPath, ['/'], [], { '/': 'rust' }, stackDefaults);
    const root = result.pathStatuses.find((p) => p.path === '/');

    assert.equal(root.stack, 'rust');
    assert.equal(root.detectedStack, 'node', 'detection still reports what it found');
  });
});

describe('scanRepos — metadata a scan must not lose', { skip }, () => {
  // The scanner is the only thing that writes a repo row on its own (touchRepo), so this is where
  // "my priorities and notes are still there after a rescan" is actually decided.
  test('everything set on a repo survives a rescan and lands on the scan result', async () => {
    createRepo(scanRoot, 'edited-repo', {
      files: { 'package.json': '{"name":"edited"}\n', 'api/pyproject.toml': '[project]\n' },
    });
    await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });

    const repoPath = path.join(scanRoot, 'edited-repo');
    const meta = {
      priority: 'pinned',
      archived: true,
      notes: 'flaky integration tests — accents: éàü',
      namespace: 'client-x',
      trackedPaths: ['/', '/api'],
      uncheckedRemotes: ['backup'],
      pathStacks: { '/api': 'python' },
    };
    db.updateRepoMeta(repoPath, meta);
    db.setActionOverride(repoPath, 'deploy', [
      { name: 'ship', cwd: '/', command: './deploy.sh --prod' },
    ]);

    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    const repo = repos.find((r) => r.name === 'edited-repo');

    for (const [key, value] of Object.entries(meta)) {
      assert.deepEqual(repo[key], value, `a rescan lost or changed ${key}`);
    }
    assert.deepEqual(repo.actionOverrides.deploy, [
      { name: 'ship', cwd: '/', command: './deploy.sh --prod' },
    ]);
    assert.deepEqual(repo.actions.deploy, repo.actionOverrides.deploy, 'the override resolves');
  });

  test('tracked paths and their stacks drive the per-path statuses', async () => {
    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    const repo = repos.find((r) => r.name === 'edited-repo');

    assert.deepEqual(
      repo.pathStatuses.map((p) => p.path),
      ['/', '/api']
    );
    const api = repo.pathStatuses.find((p) => p.path === '/api');
    assert.equal(api.stack, 'python', 'the manual override wins');
    // '/' is node (package.json at the root) so it gets the node default; '/api' resolves to
    // python, which this fixture's stackDefaults has no test command for, so it contributes
    // nothing rather than silently running the root's command in the wrong directory.
    assert.deepEqual(
      repo.actions.test.map((step) => step.cwd),
      ['/'],
      'only the paths whose stack has a default contribute a step'
    );
  });

  test('a repo with no metadata set still gets the documented defaults', async () => {
    const repos = await scanRepos({ scanRoot, ignoredFolders: ['node_modules'], stackDefaults });
    const fresh = repos.find((r) => r.name === 'clean-repo');

    assert.equal(fresh.priority, 'normal');
    assert.equal(fresh.archived, false);
    assert.equal(fresh.namespace, 'default');
    assert.equal(fresh.notes, null);
    assert.deepEqual(fresh.trackedPaths, ['/']);
    assert.deepEqual(fresh.uncheckedRemotes, []);
    assert.deepEqual(fresh.pathStacks, {});
  });
});

describe('scanRepos — several scan roots', { skip }, () => {
  test('repos from every root are listed, each with its root and a path relative to it', async () => {
    const rootA = createScanRoot();
    const rootB = createScanRoot();
    try {
      createRepo(rootA, 'alpha');
      createRepo(rootB, 'tools/beta');
      const repos = await scanRepos({ scanRoots: [rootA, rootB], ignoredFolders: [], stackDefaults });
      const byName = Object.fromEntries(repos.map((r) => [r.name, r]));
      assert.equal(byName.alpha.root, rootA);
      assert.equal(byName.alpha.relativePath, 'alpha');
      assert.equal(byName.beta.root, rootB);
      assert.equal(byName.beta.relativePath, path.join('tools', 'beta'));
    } finally {
      removeScanRoot(rootA);
      removeScanRoot(rootB);
    }
  });

  test('overlapping roots list a repo once, under the first root that contains it', async () => {
    const outer = createScanRoot();
    try {
      createRepo(outer, 'inner/gamma');
      const inner = path.join(outer, 'inner');
      const repos = await scanRepos({ scanRoots: [inner, outer], ignoredFolders: [], stackDefaults });
      const gammas = repos.filter((r) => r.name === 'gamma');
      assert.equal(gammas.length, 1);
      assert.equal(gammas[0].root, inner);
    } finally {
      removeScanRoot(outer);
    }
  });

  test('a root that does not exist contributes nothing instead of failing the scan', async () => {
    const root = createScanRoot();
    try {
      createRepo(root, 'delta');
      const repos = await scanRepos({
        scanRoots: [path.join(root, 'missing'), root],
        ignoredFolders: [],
        stackDefaults,
      });
      assert.deepEqual(repos.map((r) => r.name), ['delta']);
    } finally {
      removeScanRoot(root);
    }
  });
});
