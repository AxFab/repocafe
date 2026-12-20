// electron/lib/patch-validation.js — the validation gate every repos:patch goes through.
// Pure logic, no config or database, so it imports statically.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRepoPatch,
  VALID_PRIORITIES,
  OVERRIDABLE_ACTIONS,
} from '../../electron/lib/patch-validation.js';

/** Asserts the patch was accepted, and hands the normalized patch back for further assertions. */
function accepted(body) {
  const result = validateRepoPatch(body);
  assert.equal(result.error, undefined, `expected patch to be accepted, got: ${result.error}`);
  return result.patch;
}

/** Asserts the patch was rejected, and hands the message back. */
function rejected(body) {
  const result = validateRepoPatch(body);
  assert.ok(result.error, 'expected patch to be rejected');
  assert.equal(result.patch, undefined);
  return result.error;
}

describe('validateRepoPatch — shape', () => {
  test('an empty body is valid and touches nothing', () => {
    const patch = accepted({});
    for (const value of Object.values(patch)) {
      assert.equal(value, undefined);
    }
  });

  test('a missing body is treated as an empty one', () => {
    assert.equal(validateRepoPatch(undefined).error, undefined);
    assert.equal(validateRepoPatch(null).error, undefined);
  });

  test('only the keys actually present come back', () => {
    const patch = accepted({ priority: 'pinned' });
    assert.equal(patch.priority, 'pinned');
    assert.equal(patch.notes, undefined);
    assert.equal(patch.trackedPaths, undefined);
  });
});

describe('validateRepoPatch — priority', () => {
  test('every documented priority is accepted', () => {
    for (const priority of VALID_PRIORITIES) {
      assert.equal(accepted({ priority }).priority, priority);
    }
  });

  test('an unknown priority is rejected, and the message lists the valid ones', () => {
    const error = rejected({ priority: 'urgent' });
    assert.match(error, /priority must be one of/);
    assert.match(error, /pinned, normal, low/);
  });

  test('the old priorities are no longer accepted from the UI', () => {
    for (const old of ['critical', 'high', 'medium', 'archived']) {
      assert.match(rejected({ priority: old }), /priority must be one of/, old);
    }
  });

  test('archived is a boolean flag', () => {
    assert.equal(accepted({ archived: true }).archived, true);
    assert.equal(accepted({ archived: false }).archived, false);
    assert.match(rejected({ archived: 'yes' }), /archived must be true or false/);
  });
});

describe('validateRepoPatch — namespace', () => {
  test('surrounding whitespace is trimmed', () => {
    assert.equal(accepted({ namespace: '  work  ' }).namespace, 'work');
  });

  test('an empty namespace falls back to "default" rather than being rejected', () => {
    assert.equal(accepted({ namespace: '   ' }).namespace, 'default');
  });

  test('an over-long namespace is rejected', () => {
    assert.match(rejected({ namespace: 'n'.repeat(61) }), /60 characters or fewer/);
  });
});

describe('validateRepoPatch — trackedPaths', () => {
  test('paths are normalized to a single leading slash, no trailing slash', () => {
    const patch = accepted({ trackedPaths: ['frontend', '/backend/', 'shared//lib'] });
    assert.deepEqual(patch.trackedPaths, ['/frontend', '/backend', '/shared/lib']);
  });

  test('the repo root is spelled "/" however it arrives', () => {
    assert.deepEqual(accepted({ trackedPaths: ['', '/', '  '] }).trackedPaths, ['/']);
  });

  test('backslashes are normalized, so a Windows-style path still lands on one entry', () => {
    assert.deepEqual(accepted({ trackedPaths: ['frontend\\src'] }).trackedPaths, [
      '/frontend/src',
    ]);
  });

  test('duplicates collapse, keeping first-seen order', () => {
    const patch = accepted({ trackedPaths: ['/b', 'a', 'b/', '/a'] });
    assert.deepEqual(patch.trackedPaths, ['/b', '/a']);
  });

  test('path traversal is rejected', () => {
    assert.match(rejected({ trackedPaths: ['../../etc'] }), /invalid tracked path/);
    assert.match(rejected({ trackedPaths: ['frontend/../..'] }), /invalid tracked path/);
    assert.match(rejected({ trackedPaths: ['./frontend'] }), /invalid tracked path/);
  });

  test('a non-array, a non-string entry, and too many entries are all rejected', () => {
    assert.match(rejected({ trackedPaths: 'frontend' }), /must be an array/);
    assert.match(rejected({ trackedPaths: [42] }), /must be a string/);
    assert.match(rejected({ trackedPaths: Array(21).fill('/a') }), /at most 20 entries/);
  });
});

describe('validateRepoPatch — uncheckedRemotes', () => {
  test('names are trimmed, empties dropped, duplicates collapsed', () => {
    const patch = accepted({ uncheckedRemotes: [' origin ', '', 'origin', 'backup'] });
    assert.deepEqual(patch.uncheckedRemotes, ['origin', 'backup']);
  });

  test('a non-array and an over-long name are rejected', () => {
    assert.match(rejected({ uncheckedRemotes: 'origin' }), /must be an array/);
    assert.match(rejected({ uncheckedRemotes: ['r'.repeat(101)] }), /100 characters or fewer/);
  });
});

describe('validateRepoPatch — pathStacks', () => {
  test('keys are normalized like trackedPaths and values trimmed', () => {
    const patch = accepted({ pathStacks: { frontend: ' node ', '/api/': 'python' } });
    assert.deepEqual(patch.pathStacks, { '/frontend': 'node', '/api': 'python' });
  });

  test('an empty value clears that path’s override instead of storing a blank stack', () => {
    assert.deepEqual(accepted({ pathStacks: { '/frontend': '  ' } }).pathStacks, {});
  });

  test('an array, a non-string value, and a traversal key are rejected', () => {
    assert.match(rejected({ pathStacks: [] }), /must be an object/);
    assert.match(rejected({ pathStacks: { '/a': 7 } }), /must be a string/);
    assert.match(rejected({ pathStacks: { '../a': 'node' } }), /invalid tracked path/);
  });
});

describe('validateRepoPatch — actionOverrides', () => {
  test('a step gets a default name and cwd', () => {
    const patch = accepted({ actionOverrides: { test: [{ command: ' npm test ' }] } });
    assert.deepEqual(patch.actionOverrides.test, [
      { name: 'step 1', cwd: '/', command: 'npm test' },
    ]);
  });

  test('a step in a subdirectory is named after that subdirectory by default', () => {
    const patch = accepted({
      actionOverrides: { build: [{ command: 'npm run build', cwd: 'frontend' }] },
    });
    assert.deepEqual(patch.actionOverrides.build, [
      { name: '/frontend', cwd: '/frontend', command: 'npm run build' },
    ]);
  });

  test('an explicit name wins over the default', () => {
    const patch = accepted({
      actionOverrides: { start: [{ name: ' api ', command: 'npm start' }] },
    });
    assert.equal(patch.actionOverrides.start[0].name, 'api');
  });

  test('an empty array is kept — that’s how an override is cleared', () => {
    assert.deepEqual(accepted({ actionOverrides: { deploy: [] } }).actionOverrides.deploy, []);
  });

  test('the built-in actions and custom names are accepted', () => {
    for (const action of [...OVERRIDABLE_ACTIONS, 'pack', 'bench', 'lint-fix', 'e2e']) {
      accepted({ actionOverrides: { [action]: [{ command: 'true' }] } });
    }
  });

  test('push and fetch are reserved, and a malformed name is rejected', () => {
    for (const action of ['push', 'fetch', 'pull', 'fast-forward', 'Pack', '1st', 'has space', '-x', 'a'.repeat(25)]) {
      assert.match(
        rejected({ actionOverrides: { [action]: [{ command: 'true' }] } }),
        /invalid action name/,
        action
      );
    }
  });

  test('a repo can have at most 20 actions', () => {
    const many = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`a${i}`, [{ command: 'true' }]])
    );
    assert.match(rejected({ actionOverrides: many }), /at most 20/);
  });

  test('a step needs a non-empty command', () => {
    assert.match(rejected({ actionOverrides: { test: [{ command: '   ' }] } }), /non-empty command/);
    assert.match(rejected({ actionOverrides: { test: [{}] } }), /non-empty command/);
    assert.match(rejected({ actionOverrides: { test: [null] } }), /must be an object/);
  });

  test('length limits are enforced on the list, the command, and the name', () => {
    assert.match(
      rejected({ actionOverrides: { test: Array(21).fill({ command: 'true' }) } }),
      /at most 20 steps/
    );
    assert.match(
      rejected({ actionOverrides: { test: [{ command: 'x'.repeat(501) }] } }),
      /500 characters or fewer/
    );
    assert.match(
      rejected({ actionOverrides: { test: [{ command: 'true', name: 'n'.repeat(81) }] } }),
      /80 characters or fewer/
    );
  });

  test('a step cwd cannot escape the repo', () => {
    assert.match(
      rejected({ actionOverrides: { test: [{ command: 'true', cwd: '../..' }] } }),
      /invalid step cwd/
    );
  });

  test('a non-object and a non-array action value are rejected', () => {
    assert.match(rejected({ actionOverrides: [] }), /keyed by action name/);
    assert.match(rejected({ actionOverrides: { test: 'npm test' } }), /must be an array of steps/);
  });
});
