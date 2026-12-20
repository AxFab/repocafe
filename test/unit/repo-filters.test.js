// frontend/src/lib/repoFilters.js — what each sidebar view lists (plain ESM, no Vue involved),
// plus the renderer's copy of the fast-forward rule, which must match the main process's.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VIEWS, needsAttention, PRIORITY_RANK } from '../../frontend/src/lib/repoFilters.js';
import { fastForwardBlocker as rendererRule } from '../../frontend/src/lib/pull.js';
import { createTempHome } from '../helpers/tmp-home.js';

createTempHome();
const { fastForwardBlocker: mainRule } = await import('../../electron/lib/git-scanner.js');

const dot = (...dots) => dots.map((d, i) => ({ path: i ? `/p${i}` : '/', dot: d }));
const repo = (over = {}) => ({ archived: false, pathStatuses: dot('green'), lastCommitDate: new Date().toISOString(), ...over });

describe('Needs attention follows the dots', () => {
  test('any dot that is not green puts the repo in it', () => {
    for (const d of ['red', 'orange', 'yellow']) assert.equal(needsAttention(repo({ pathStatuses: dot('green', d) })), true, d);
    assert.equal(needsAttention(repo()), false);
  });

  test('a repo with no remote (yellow dot) is in it — it was missing before', () => {
    assert.equal(needsAttention(repo({ pathStatuses: dot('yellow'), needsPush: true, hasRemote: false, aheadCount: 0 })), true);
  });

  test('ahead of a remote the user unchecked does not count, like the dot', () => {
    assert.equal(needsAttention(repo({ pathStatuses: dot('green'), needsPush: false, aheadCount: 3 })), false);
  });

  test('without tracked paths it falls back to the repo-wide facts', () => {
    assert.equal(needsAttention({ pathStatuses: [], hasUncommitted: false, needsPush: true }), true);
    assert.equal(needsAttention({ pathStatuses: [], hasUncommitted: false, needsPush: false }), false);
  });
});

describe('archived repos', () => {
  const shelved = repo({ archived: true, pathStatuses: dot('red'), notes: 'x', atRisk: { any: true } });

  test('are left out of every view except Archived and At risk', () => {
    for (const key of ['all', 'attention', 'cold', 'notes']) assert.equal(VIEWS[key](shelved), false, key);
    assert.equal(VIEWS.archived(shelved), true);
    assert.equal(VIEWS.risk(shelved), true, 'work only on this machine is still flagged');
  });

  test('Archived lists nothing else', () => {
    assert.equal(VIEWS.archived(repo()), false);
  });
});

test('pinned sorts before normal, normal before low', () => {
  assert.ok(PRIORITY_RANK.pinned < PRIORITY_RANK.normal && PRIORITY_RANK.normal < PRIORITY_RANK.low);
});

test("the renderer's fast-forward rule matches the main process's on every case", () => {
  for (const branch of ['main', null])
    for (const upstream of ['origin/main', null])
      for (const upstreamBehind of [0, 2, null])
        for (const upstreamAhead of [0, 1, null])
          for (const changedFiles of [0, 3]) {
            const s = { branch, upstream, upstreamAhead, upstreamBehind, changedFiles };
            assert.equal(rendererRule(s), mainRule(s), JSON.stringify(s));
          }
});
