// electron/lib/cache.js — the in-memory list holding the last scan result.
// Module-level state, so each test starts by invalidating it.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getCached,
  setCached,
  invalidateCache,
  patchCachedRepo,
  mapCached,
} from '../../electron/lib/cache.js';

const repos = () => [
  { path: '/tmp/alpha', name: 'alpha', priority: 'normal' },
  { path: '/tmp/beta', name: 'beta', priority: 'low' },
];

describe('cache', () => {
  beforeEach(() => invalidateCache());

  test('starts empty', () => {
    assert.equal(getCached(), null);
  });

  test('returns what was cached', () => {
    setCached(repos());
    assert.equal(getCached().length, 2);
  });

  test('mapCached rewrites every repo, and is a no-op with nothing cached', () => {
    mapCached((r) => ({ ...r, seen: true }));
    assert.equal(getCached(), null);
    setCached(repos());
    mapCached((r) => ({ ...r, seen: true }));
    assert.ok(getCached().every((r) => r.seen));
  });

  test('invalidateCache drops the entry', () => {
    setCached(repos());
    invalidateCache();
    assert.equal(getCached(), null);
  });

  test('patchCachedRepo updates one repo in place and leaves the others alone', () => {
    setCached(repos());
    patchCachedRepo('/tmp/beta', { priority: 'pinned', notes: 'ship it' });

    const [alpha, beta] = getCached();
    assert.equal(alpha.priority, 'normal');
    assert.equal(beta.priority, 'pinned');
    assert.equal(beta.notes, 'ship it');
    assert.equal(beta.name, 'beta', 'unpatched fields survive');
  });

  test('patchCachedRepo is a no-op for an unknown repo, and with nothing cached', () => {
    setCached(repos());
    patchCachedRepo('/tmp/nope', { priority: 'pinned' });
    assert.deepEqual(
      getCached().map((r) => r.priority),
      ['normal', 'low']
    );

    invalidateCache();
    assert.doesNotThrow(() => patchCachedRepo('/tmp/alpha', { priority: 'pinned' }));
  });
});
