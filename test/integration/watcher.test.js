// electron/lib/watcher.js — live updates from the git directory, against real repos.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTempHome, removeTempHome } from '../helpers/tmp-home.js';
import { git, gitAvailable, createRepo, createScanRoot, removeScanRoot } from '../helpers/git-fixture.js';

const home = createTempHome();
const { createRepoWatcher, resolveGitDir, isRelevant } = await import('../../electron/lib/watcher.js');
const { recomputeRepoStatus } = await import('../../electron/lib/git-scanner.js');

const skip = gitAvailable() ? false : 'git is not available on PATH';
const root = createScanRoot();
after(() => {
  removeScanRoot(root);
  removeTempHome(home);
});

const DEBOUNCE = 120;
const SETTLE = 600;

function recorder() {
  const calls = [];
  const watcher = createRepoWatcher((p) => calls.push(p), { debounceMs: DEBOUNCE });
  return { calls, watcher };
}

describe('isRelevant', () => {
  test('lock files and unrelated git files are ignored', () => {
    assert.equal(isRelevant('gitdir', 'index.lock'), false);
    assert.equal(isRelevant('gitdir', 'description'), false);
    assert.equal(isRelevant('gitdir', 'index'), true);
    assert.equal(isRelevant('gitdir', 'HEAD'), true);
    assert.equal(isRelevant('refs', 'heads/main.lock'), false);
    assert.equal(isRelevant('refs', 'heads/feature/x'), true);
    assert.equal(isRelevant('worktree', 'src'), false);
    assert.equal(isRelevant('worktree', '.repocafe.json'), true);
  });
});

describe('createRepoWatcher', { skip }, () => {
  test('a commit, a stage and a checkout each trigger one debounced refresh', async () => {
    const repo = createRepo(root, 'watched');
    const { calls, watcher } = recorder();
    watcher.sync([repo]);
    try {
      await sleep(150);
      writeFileSync(path.join(repo, 'a.txt'), 'a\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'a');
      await sleep(SETTLE);
      assert.equal(calls.length >= 1, true, 'commit noticed');
      assert.ok(calls.length <= 2, `debounced, got ${calls.length}`);

      calls.length = 0;
      git(repo, 'checkout', '-q', '-b', 'feature');
      await sleep(SETTLE);
      assert.ok(calls.length >= 1, 'checkout noticed');
    } finally {
      watcher.close();
    }
  });

  test("RepoCafé's own status read does not trigger a refresh (no feedback loop)", async () => {
    const repo = createRepo(root, 'no-loop');
    writeFileSync(path.join(repo, 'README.md'), 'touched\n'); // stale stat info: a plain status would rewrite the index
    const { calls, watcher } = recorder();
    watcher.sync([repo]);
    try {
      await sleep(150);
      await recomputeRepoStatus(repo, ['/'], [], {}, {});
      await recomputeRepoStatus(repo, ['/'], [], {}, {});
      await sleep(SETTLE);
      assert.deepEqual(calls, []);
    } finally {
      watcher.close();
    }
  });

  test('sync() drops repos no longer listed (e.g. archived)', async () => {
    const repo = createRepo(root, 'dropped');
    const { calls, watcher } = recorder();
    watcher.sync([repo]);
    watcher.sync([]);
    assert.deepEqual(watcher.watched(), []);
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'unseen');
    await sleep(SETTLE);
    assert.deepEqual(calls, []);
    watcher.close();
  });

  test('a linked worktree is watched through the git dir its .git file points to', () => {
    const main = createRepo(root, 'main-wt');
    const linked = path.join(root, 'linked-wt');
    git(main, 'worktree', 'add', '-q', '-b', 'side', linked);
    const gitDir = resolveGitDir(linked);
    assert.ok(gitDir.includes(path.join('main-wt', '.git', 'worktrees')), gitDir);
  });
});
