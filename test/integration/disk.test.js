// electron/lib/disk.js — finding build folders by stack, measuring them, and freeing only what's
// safe to delete. Real repos, real files.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, existsSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { git, gitAvailable, createRepo, createScanRoot, removeScanRoot } from '../helpers/git-fixture.js';
import { findCandidates, measureRepo, freeDirs, freeBlocker } from '../../electron/lib/disk.js';

const skip = gitAvailable() ? false : 'git is not available on PATH';
const root = createScanRoot();
after(() => removeScanRoot(root));

function put(repo, rel, bytes = 50_000) {
  const abs = path.join(repo, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, Buffer.alloc(bytes, 1));
}

function nodeRepo(name) {
  const repo = createRepo(root, name, {
    files: { 'package.json': '{}', '.gitignore': 'node_modules/\n.next\n', 'src/index.js': 'x\n' },
  });
  put(repo, 'node_modules/left-pad/index.js', 200_000);
  put(repo, 'node_modules/react/index.js', 300_000);
  put(repo, '.next/cache/a', 80_000);
  // a committed dist/ (some projects ship it) and an untracked, not-ignored build/
  put(repo, 'dist/bundle.js', 10_000);
  git(repo, 'add', 'dist');
  git(repo, 'commit', '-qm', 'ship dist');
  put(repo, 'build/out.js', 10_000);
  return repo;
}

const node = [{ path: '/', stack: 'node' }];

describe('disk — what counts as a build folder', { skip }, () => {
  test('the folders are the ones for the detected stack, and nothing else', async () => {
    const repo = nodeRepo('web');
    put(repo, 'target/debug/x', 1000); // a rust folder name in a node repo: not looked at
    const rels = (await findCandidates(repo, node)).map((c) => c.rel).sort();
    assert.deepEqual(rels, ['.next', 'build', 'dist', 'node_modules']);
  });

  test('a rust repo has target; a C# solution has every project’s bin and obj', async () => {
    const rust = createRepo(root, 'rusty', { files: { 'Cargo.toml': '', '.gitignore': '/target\n' } });
    put(rust, 'target/debug/app', 1000);
    assert.deepEqual((await findCandidates(rust, [{ path: '/', stack: 'rust' }])).map((c) => c.rel), ['target']);

    const cs = createRepo(root, 'dotnet', {
      files: { 'App.sln': '', 'src/Api/Api.csproj': '', 'src/Core/Core.csproj': '', '.gitignore': 'bin/\nobj/\n' },
    });
    for (const p of ['src/Api/bin/x', 'src/Api/obj/x', 'src/Core/bin/x']) put(cs, p, 1000);
    const rels = (await findCandidates(cs, [{ path: '/', stack: 'C#' }])).map((c) => c.rel).sort();
    assert.deepEqual(rels, ['src/Api/bin', 'src/Api/obj', 'src/Core/bin']);
  });

  test('a symlinked node_modules is not a candidate', async () => {
    const repo = createRepo(root, 'linked', { files: { '.gitignore': 'node_modules\n' } });
    mkdirSync(path.join(root, 'shared-modules'), { recursive: true });
    symlinkSync(path.join(root, 'shared-modules'), path.join(repo, 'node_modules'));
    assert.deepEqual(await findCandidates(repo, node), []);
  });
});

describe('disk — measuring', { skip }, () => {
  test('sizes are measured, and only ignored + untracked folders are freeable', async () => {
    const repo = nodeRepo('measured');
    const usage = await measureRepo(repo, node);
    const byRel = Object.fromEntries(usage.dirs.map((d) => [d.rel, d]));
    assert.ok(byRel.node_modules.bytes >= 500_000, `node_modules ${byRel.node_modules.bytes}`);
    assert.equal(byRel.node_modules.freeable, true);
    assert.equal(byRel['.next'].freeable, true);
    assert.equal(byRel.dist.freeable, false);
    assert.equal(byRel.dist.reason, 'contains tracked files');
    assert.equal(byRel.build.reason, 'not ignored by git');
    assert.equal(usage.dirs[0].rel, 'node_modules', 'largest first');
    assert.equal(usage.freeableBytes, byRel.node_modules.bytes + byRel['.next'].bytes);
  });

  test('an ignored folder that still holds a tracked file is not freeable', async () => {
    const repo = createRepo(root, 'forced', { files: { '.gitignore': 'dist/\n' } });
    put(repo, 'dist/keep.js', 100);
    git(repo, 'add', '-f', 'dist/keep.js');
    git(repo, 'commit', '-qm', 'force-add');
    assert.equal(await freeBlocker(repo, 'dist'), 'contains tracked files');
  });
});

describe('disk — freeing', { skip }, () => {
  test('frees the safe folders, leaves the others, refuses anything not a build folder', async () => {
    const repo = nodeRepo('freed');
    const result = await freeDirs(repo, ['node_modules', 'dist', 'build', 'src', '../web', '.next'], node);
    assert.deepEqual(result.freed.map((f) => f.rel).sort(), ['.next', 'node_modules']);
    assert.ok(result.freed.find((f) => f.rel === 'node_modules').bytes > 0);
    const why = Object.fromEntries(result.skipped.map((s) => [s.rel, s.reason]));
    assert.equal(why.dist, 'contains tracked files');
    assert.match(why.src, /not a build folder/);
    assert.match(why['../web'], /not a build folder/);
    assert.equal(existsSync(path.join(repo, 'node_modules')), false);
    assert.equal(existsSync(path.join(repo, 'dist/bundle.js')), true);
    assert.equal(existsSync(path.join(repo, 'src/index.js')), true);
    assert.equal(git(repo, 'status', '--porcelain').includes('dist'), false, 'tracked files untouched');
  });
});
