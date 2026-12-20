// electron/lib/cache.js — the single-entry TTL cache holding the last scan result.
// Module-level state, so each test starts by invalidating it.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  getCached,
  setCached,
  invalidateCache,
  patchCachedRepo,
  getCacheMeta,
} from '../../electron/lib/cache.js';

const repos = () => [
  { path: '/tmp/alpha', name: 'alpha', priority: 'normal' },
  { path: '/tmp/beta', name: 'beta', priority: 'low' },
];

describe('cache', () => {
  beforeEach(() => invalidateCache());

  test('starts empty', () => {
    assert.equal(getCached(), null);
    assert.deepEqual(getCacheMeta(), { cached: false, expiresAt: null });
  });

  test('returns what was cached, and reports when it expires', () => {
    setCached(repos(), 300);
    assert.equal(getCached().length, 2);
    const meta = getCacheMeta();
    assert.equal(meta.cached, true);
    assert.ok(meta.expiresAt > Date.now());
  });

  test('an expired entry reads as a miss', () => {
    setCached(repos(), -1); // already expired
    assert.equal(getCached(), null);
  });

  test('invalidateCache drops the entry', () => {
    setCached(repos(), 300);
    invalidateCache();
    assert.equal(getCached(), null);
  });

  test('patchCachedRepo updates one repo in place and leaves the others alone', () => {
    setCached(repos(), 300);
    patchCachedRepo('/tmp/beta', { priority: 'pinned', notes: 'ship it' });

    const [alpha, beta] = getCached();
    assert.equal(alpha.priority, 'normal');
    assert.equal(beta.priority, 'pinned');
    assert.equal(beta.notes, 'ship it');
    assert.equal(beta.name, 'beta', 'unpatched fields survive');
  });

  test('patchCachedRepo is a no-op for an unknown repo, and with nothing cached', () => {
    setCached(repos(), 300);
    patchCachedRepo('/tmp/nope', { priority: 'pinned' });
    assert.deepEqual(
      getCached().map((r) => r.priority),
      ['normal', 'low']
    );

    invalidateCache();
    assert.doesNotThrow(() => patchCachedRepo('/tmp/alpha', { priority: 'pinned' }));
  });
});
