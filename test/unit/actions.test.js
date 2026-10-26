// electron/lib/actions.js — resolving which steps an action actually runs.
//
// Needs the database (a repo override wins over the stack default), so it runs against a temp
// REPOCAFE_HOME like db.test.js does.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createTempHome, removeTempHome } from '../helpers/tmp-home.js';

const home = createTempHome();
const db = await import('../../electron/lib/db.js');
const { resolveSteps, resolveAllActions, getActionOverrides, ACTION_KEYS, absoluteCwd } =
  await import('../../electron/lib/actions.js');

after(() => removeTempHome(home));

const REPO = '/tmp/fixture/mono';
db.touchRepo({ path: REPO, relativePath: 'mono', name: 'mono' });

const stackDefaults = {
  test: { node: 'npm test', python: 'pytest' },
  build: { node: 'npm run build' },
};

const pathStatuses = [
  { path: '/', stack: 'node' },
  { path: '/api', stack: 'python' },
  { path: '/docs', stack: null },
];

describe('resolveSteps — stack defaults', () => {
  test('one step per tracked path that has a default for its stack', () => {
    const steps = resolveSteps('test', { repoPath: REPO, pathStatuses, stackDefaults });
    assert.deepEqual(steps, [
      { name: '/', cwd: '/', command: 'npm test' },
      { name: '/api', cwd: '/api', command: 'pytest' },
    ]);
  });

  test('a path whose stack has no default contributes no step', () => {
    const steps = resolveSteps('build', { repoPath: REPO, pathStatuses, stackDefaults });
    assert.deepEqual(
      steps.map((s) => s.cwd),
      ['/']
    );
  });

  test('deploy and start are never stack-defaulted', () => {
    for (const action of ['deploy', 'start']) {
      assert.deepEqual(resolveSteps(action, { repoPath: REPO, pathStatuses, stackDefaults }), []);
    }
  });

  test('missing pathStatuses or stackDefaults resolve to nothing rather than throwing', () => {
    assert.deepEqual(resolveSteps('test', { repoPath: REPO }), []);
    assert.deepEqual(resolveSteps('test', { repoPath: REPO, pathStatuses }), []);
  });
});

describe('resolveSteps — repo override', () => {
  test('an override replaces the stack defaults outright, with no merging', () => {
    const override = [{ name: 'everything', cwd: '/', command: 'make check' }];
    db.setActionOverride(REPO, 'test', override);

    assert.deepEqual(
      resolveSteps('test', { repoPath: REPO, pathStatuses, stackDefaults }),
      override
    );
  });

  test('an empty override falls back to the stack defaults', () => {
    db.setActionOverride(REPO, 'test', []);
    assert.equal(resolveSteps('test', { repoPath: REPO, pathStatuses, stackDefaults }).length, 2);
  });

  test('an override is what makes deploy/start runnable at all', () => {
    db.setActionOverride(REPO, 'deploy', [{ name: 'ship', cwd: '/', command: './deploy.sh' }]);
    assert.equal(resolveSteps('deploy', { repoPath: REPO, pathStatuses, stackDefaults }).length, 1);
  });
});

describe('resolveAllActions / getActionOverrides', () => {
  test('resolveAllActions covers every action key', () => {
    const actions = resolveAllActions(REPO, pathStatuses, { stackDefaults });
    assert.deepEqual(Object.keys(actions).sort(), [...ACTION_KEYS].sort());
  });

  test('getActionOverrides reports [] for "nothing set", distinct from a resolved default', () => {
    const overrides = getActionOverrides(REPO);
    assert.deepEqual(overrides.test, [], 'cleared override reads as empty');
    assert.equal(overrides.deploy.length, 1, 'explicit override reads as set');
    assert.deepEqual(overrides.start, []);

    const resolved = resolveAllActions(REPO, pathStatuses, { stackDefaults });
    assert.equal(resolved.test.length, 2, 'while resolution still fills in the stack defaults');
  });
});

describe('absoluteCwd', () => {
  test('the repo root maps to the repo itself', () => {
    assert.equal(absoluteCwd('/repos/mono', '/'), '/repos/mono');
    assert.equal(absoluteCwd('/repos/mono', ''), '/repos/mono');
    assert.equal(absoluteCwd('/repos/mono', undefined), '/repos/mono');
  });

  test('a subdirectory is joined onto the repo path', () => {
    // Built with path.join so the expectation matches the separator of whatever platform this
    // runs on — absoluteCwd hands its result straight to spawn().
    assert.equal(absoluteCwd('/repos/mono', '/api'), path.join('/repos/mono', 'api'));
    assert.equal(absoluteCwd('/repos/mono', '/api/worker'), path.join('/repos/mono', 'api/worker'));
  });
});
