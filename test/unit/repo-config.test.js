// electron/lib/repo-config.js — reading, validating and writing a repo's .repocafe.json.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  readRepoConfig,
  writeRepoConfig,
  hashActions,
  repoConfigSummary,
  REPO_CONFIG_FILE,
} from '../../electron/lib/repo-config.js';

const dirs = [];
function repoWith(content) {
  const dir = mkdtempSync(path.join(tmpdir(), 'repocafe-cfg-'));
  dirs.push(dir);
  if (content !== undefined) {
    writeFileSync(path.join(dir, REPO_CONFIG_FILE), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('readRepoConfig', () => {
  test('no file reads as absent', () => {
    assert.deepEqual(readRepoConfig(repoWith()), { present: false });
  });

  test('paths as an object: keys are tracked, null keeps auto-detection', () => {
    const cfg = readRepoConfig(repoWith({ paths: { '/': null, 'frontend/': 'node', '/api': '' } }));
    assert.deepEqual(cfg.trackedPaths, ['/', '/frontend', '/api']);
    assert.deepEqual(cfg.pathStacks, { '/frontend': 'node' });
    assert.equal(cfg.actions, undefined, 'a section not in the file stays undefined');
  });

  test('paths as a list is accepted', () => {
    assert.deepEqual(readRepoConfig(repoWith({ paths: ['/', 'docs'] })).trackedPaths, ['/', '/docs']);
  });

  test('every action shape normalizes to steps, custom names included', () => {
    const cfg = readRepoConfig(
      repoWith({
        actions: {
          test: 'npm test',
          pack: ['npm run build', { name: 'tarball', command: 'npm pack' }],
          bench: { steps: [{ cwd: 'bench', command: 'node run.js' }] },
        },
      })
    );
    assert.deepEqual(cfg.actions.test, [{ name: 'test', cwd: '/', command: 'npm test' }]);
    assert.deepEqual(cfg.actions.pack, [
      { name: 'step 1', cwd: '/', command: 'npm run build' },
      { name: 'tarball', cwd: '/', command: 'npm pack' },
    ]);
    assert.deepEqual(cfg.actions.bench, [{ name: '/bench', cwd: '/bench', command: 'node run.js' }]);
    assert.match(cfg.actionsHash, /^[0-9a-f]{64}$/);
  });

  test('invalid JSON, a wrong shape or an invalid value is reported, never thrown', () => {
    assert.match(readRepoConfig(repoWith('{ nope')).error, /not valid JSON/);
    assert.match(readRepoConfig(repoWith('[]')).error, /JSON object/);
    assert.match(readRepoConfig(repoWith({ actions: { push: 'rm -rf /' } })).error, /invalid action name/);
    assert.match(readRepoConfig(repoWith({ paths: { '../etc': null } })).error, /\.repocafe\.json/);
    assert.match(readRepoConfig(repoWith({ actions: { test: 42 } })).error, /actions\.test/);
  });

  test('a directory named .repocafe.json is ignored', () => {
    const dir = repoWith();
    mkdirSync(path.join(dir, REPO_CONFIG_FILE));
    assert.deepEqual(readRepoConfig(dir), { present: false });
  });

  test('unknown top-level keys are fine', () => {
    const cfg = readRepoConfig(repoWith({ $schema: 'x', paths: ['/'] }));
    assert.equal(cfg.error, undefined);
  });
});

describe('hashActions', () => {
  const a = { test: [{ name: 't', cwd: '/', command: 'npm test' }] };
  test('is stable across key order and changes with any command', () => {
    const b = { pack: [{ name: 'p', cwd: '/', command: 'npm pack' }], ...a };
    const c = { ...a, pack: [{ name: 'p', cwd: '/', command: 'npm pack' }] };
    assert.equal(hashActions(b), hashActions(c));
    assert.notEqual(hashActions(a), hashActions({ test: [{ name: 't', cwd: '/', command: 'npm test --all' }] }));
  });

  test('no actions means nothing to approve', () => {
    assert.equal(hashActions({}), null);
    assert.equal(hashActions({ test: [] }), null);
  });
});

describe('writeRepoConfig', () => {
  test('writes compact JSON, keeps unknown keys, and reads back the same', () => {
    const dir = repoWith({ $schema: 'keep-me', actions: { lint: 'eslint .' } });
    const written = writeRepoConfig(dir, {
      trackedPaths: ['/', '/web'],
      pathStacks: { '/web': 'node' },
      actionOverrides: {
        test: [{ name: 'test', cwd: '/', command: 'npm test' }],
        build: [
          { name: 'step 1', cwd: '/', command: 'make' },
          { name: 'front', cwd: '/web', command: 'npm run build' },
        ],
        deploy: [],
      },
    });
    const onDisk = JSON.parse(readFileSync(path.join(dir, REPO_CONFIG_FILE), 'utf8'));
    assert.equal(onDisk.$schema, 'keep-me');
    assert.deepEqual(onDisk.paths, { '/': null, '/web': 'node' });
    assert.deepEqual(onDisk.actions, {
      test: 'npm test',
      build: ['make', { name: 'front', cwd: '/web', command: 'npm run build' }],
    });
    assert.equal('deploy' in onDisk.actions, false, 'an empty action is not written');
    assert.equal('lint' in onDisk.actions, false, 'actions are replaced as a whole');
    assert.deepEqual(written.actions.build[1], { name: 'front', cwd: '/web', command: 'npm run build' });
  });

  test('refuses to overwrite a file it cannot parse', () => {
    const dir = repoWith('{ half-edited');
    assert.throws(() => writeRepoConfig(dir, { trackedPaths: ['/'] }), /fix or delete it first/);
    assert.equal(readFileSync(path.join(dir, REPO_CONFIG_FILE), 'utf8'), '{ half-edited');
  });
});

describe('repoConfigSummary', () => {
  test('a file with actions is trusted only for the approved hash', () => {
    const cfg = { present: true, trackedPaths: undefined, actionsHash: 'abc' };
    assert.equal(repoConfigSummary(cfg, null).trusted, false);
    assert.equal(repoConfigSummary(cfg, 'abc').trusted, true);
    assert.equal(repoConfigSummary({ present: true, actionsHash: null }, null).trusted, true);
  });
});
