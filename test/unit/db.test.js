// electron/lib/db.js — schema creation, per-repo metadata, and action overrides.
//
// Runs against a real store file in a temp REPOCAFE_HOME (see test/helpers/tmp-home.js), not a
// mock: the database is the thing being relied on, and it's cheap enough to use for real.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createTempHome, removeTempHome } from '../helpers/tmp-home.js';

const home = createTempHome(); // must happen before electron/config.js is imported
const db = await import('../../electron/lib/db.js');

const REPO = '/tmp/fixture/alpha';

before(() => {
  db.touchRepo({ path: REPO, relativePath: 'alpha', name: 'alpha' });
});

after(() => removeTempHome(home));

describe('db — bootstrap', () => {
  test('the database file is created inside REPOCAFE_HOME', () => {
    db.getDb();
    assert.ok(existsSync(path.join(home, 'db.pdb')));
  });

  test('getDb returns the same connection every time', () => {
    assert.equal(db.getDb(), db.getDb());
  });
});

describe('db — repo rows', () => {
  test('a new repo gets the documented defaults', () => {
    const row = db.getRepoRow(REPO);
    assert.equal(row.name, 'alpha');
    assert.equal(row.priority, 'normal');
    assert.equal(row.archived, false);
    assert.equal(row.namespace, 'default');
    assert.deepEqual(row.trackedPaths, ['/']);
    assert.deepEqual(row.uncheckedRemotes, []);
    assert.deepEqual(row.pathStacks, {});
  });

  test('an unknown repo reads as absent', () => {
    assert.ok(!db.getRepoRow('/tmp/fixture/nope'));
  });

  test('touchRepo is idempotent — a rescan refreshes, never duplicates', () => {
    db.touchRepo({ path: REPO, relativePath: 'alpha', name: 'alpha-renamed' });
    assert.equal(db.getRepoRow(REPO).name, 'alpha-renamed');
    assert.equal(db.getAllRepoMeta().size, 1);
    db.touchRepo({ path: REPO, relativePath: 'alpha', name: 'alpha' });
  });

  test('updateRepoMeta writes the fields it is given and leaves the rest alone', () => {
    db.updateRepoMeta(REPO, { priority: 'pinned', notes: 'flaky tests' });
    db.updateRepoMeta(REPO, { trackedPaths: ['/', '/frontend'] });

    const row = db.getRepoRow(REPO);
    assert.equal(row.priority, 'pinned');
    assert.equal(row.notes, 'flaky tests');
    assert.deepEqual(row.trackedPaths, ['/', '/frontend']);
  });

  test('updateRepoMeta with nothing to change still returns the current row', () => {
    assert.equal(db.updateRepoMeta(REPO, {}).path, REPO);
    assert.equal(db.updateRepoMeta(REPO).path, REPO);
  });

  test('getAllRepoMeta keys by absolute path and parses the JSON columns', () => {
    db.updateRepoMeta(REPO, { pathStacks: { '/frontend': 'node' } });
    const meta = db.getAllRepoMeta().get(REPO);
    assert.equal(meta.priority, 'pinned');
    assert.deepEqual(meta.pathStacks, { '/frontend': 'node' });
  });

  test('namespaces and stacks are listed from what repos actually use', () => {
    db.updateRepoMeta(REPO, { namespace: 'work' });
    assert.ok(db.getNamespaces().includes('work'));
    assert.ok(Array.isArray(db.getStacks()));
  });
});

describe('db — priority', () => {
  test('every priority the UI offers round-trips', () => {
    for (const priority of db.PRIORITIES) {
      db.updateRepoMeta(REPO, { priority });
      assert.equal(db.getRepoRow(REPO).priority, priority);
    }
  });

  test('a priority change shows up in getAllRepoMeta, which is what the list reads', () => {
    db.updateRepoMeta(REPO, { priority: 'pinned' });
    assert.equal(db.getAllRepoMeta().get(REPO).priority, 'pinned');
    db.updateRepoMeta(REPO, { priority: 'low' });
    assert.equal(db.getAllRepoMeta().get(REPO).priority, 'low');
  });

  test('archived is its own flag, independent of priority', () => {
    db.updateRepoMeta(REPO, { priority: 'pinned', archived: true });
    assert.equal(db.getRepoRow(REPO).archived, true);
    assert.equal(db.getRepoRow(REPO).priority, 'pinned');
    assert.equal(db.getAllRepoMeta().get(REPO).archived, true);
    db.updateRepoMeta(REPO, { archived: false });
    assert.equal(db.getRepoRow(REPO).archived, false);
    assert.equal(db.getRepoRow(REPO).priority, 'pinned');
  });

  test('changing priority leaves every other field untouched', () => {
    db.updateRepoMeta(REPO, {
      notes: 'keep me',
      namespace: 'work',
      trackedPaths: ['/', '/api'],
      uncheckedRemotes: ['backup'],
      pathStacks: { '/api': 'python' },
    });
    db.updateRepoMeta(REPO, { priority: 'low' });

    const row = db.getRepoRow(REPO);
    assert.equal(row.priority, 'low');
    assert.equal(row.notes, 'keep me');
    assert.equal(row.namespace, 'work');
    assert.deepEqual(row.trackedPaths, ['/', '/api']);
    assert.deepEqual(row.uncheckedRemotes, ['backup']);
    assert.deepEqual(row.pathStacks, { '/api': 'python' });
  });

  test('a rescan never resets priority or archived', () => {
    db.updateRepoMeta(REPO, { priority: 'pinned', archived: true });
    db.touchRepo({ path: REPO, relativePath: 'alpha', name: 'alpha' });
    assert.equal(db.getRepoRow(REPO).priority, 'pinned');
    assert.equal(db.getRepoRow(REPO).archived, true);
    db.updateRepoMeta(REPO, { archived: false });
  });
});

describe('db — priorities stored before the pinned/normal/low model', () => {
  test('the five old priorities read as the new model', () => {
    const cases = {
      critical: ['pinned', false],
      high: ['pinned', false],
      medium: ['normal', false],
      low: ['low', false],
      archived: ['normal', true],
      nonsense: ['normal', false],
    };
    for (const [stored, [priority, archived]] of Object.entries(cases)) {
      assert.equal(db.readPriority(stored), priority, stored);
      assert.equal(db.readArchived({ priority: stored }), archived, stored);
    }
  });

  test('an explicit archived flag wins over the old archived priority', () => {
    assert.equal(db.readArchived({ priority: 'archived', archived: false }), false);
  });

  test('setting a new priority on an old "archived" repo keeps it archived', () => {
    const LEGACY = '/tmp/fixture/legacy';
    db.touchRepo({ path: LEGACY, relativePath: 'legacy', name: 'legacy' });
    // what a document written by an older version looks like
    const repos = db.getDb().collection('repos');
    const doc = repos.findOne({ path: LEGACY });
    repos.updateOne(doc._id, { $set: { priority: 'archived' }, $unset: { archived: '' } });
    assert.equal(db.getRepoRow(LEGACY).archived, true);
    db.updateRepoMeta(LEGACY, { priority: 'low' });
    assert.equal(db.getRepoRow(LEGACY).priority, 'low');
    assert.equal(db.getRepoRow(LEGACY).archived, true);
  });
});

describe('db — notes', () => {
  test('notes round-trip, including multiline and non-ASCII text', () => {
    const notes = 'Ligne une\nLigne deux — accents: éàü, emoji: ☕\n\tindented';
    db.updateRepoMeta(REPO, { notes });
    assert.equal(db.getRepoRow(REPO).notes, notes);
  });

  test('notes survive quotes and characters that would break naive escaping', () => {
    const notes = `he said "don't", then ran: SELECT * FROM repos; -- \\ end`;
    db.updateRepoMeta(REPO, { notes });
    assert.equal(db.getRepoRow(REPO).notes, notes);
  });

  test('a long note is stored whole', () => {
    const notes = 'x'.repeat(20_000);
    db.updateRepoMeta(REPO, { notes });
    assert.equal(db.getRepoRow(REPO).notes.length, 20_000);
  });

  test('notes can be cleared', () => {
    db.updateRepoMeta(REPO, { notes: 'temporary' });
    db.updateRepoMeta(REPO, { notes: '' });
    assert.equal(db.getRepoRow(REPO).notes, '');
  });

  test('a rescan never resets notes', () => {
    db.updateRepoMeta(REPO, { notes: 'survives a rescan' });
    db.touchRepo({ path: REPO, relativePath: 'alpha', name: 'alpha' });
    assert.equal(db.getRepoRow(REPO).notes, 'survives a rescan');
  });
});

describe('db — a repo\u2019s full metadata', () => {
  const OTHER = '/tmp/fixture/beta';

  before(() => {
    db.touchRepo({ path: OTHER, relativePath: 'nested/beta', name: 'beta' });
  });

  test('every field set at once reads back identically, row and map agreeing', () => {
    const meta = {
      priority: 'pinned',
      archived: true,
      notes: 'monorepo — backend is the slow one',
      namespace: 'client-x',
      trackedPaths: ['/', '/frontend', '/api'],
      uncheckedRemotes: ['backup', 'mirror'],
      pathStacks: { '/frontend': 'node', '/api': 'python' },
    };
    db.updateRepoMeta(OTHER, meta);

    const row = db.getRepoRow(OTHER);
    for (const [key, value] of Object.entries(meta)) {
      assert.deepEqual(row[key], value, `getRepoRow lost or changed ${key}`);
    }

    const mapped = db.getAllRepoMeta().get(OTHER);
    for (const [key, value] of Object.entries(meta)) {
      assert.deepEqual(mapped[key], value, `getAllRepoMeta lost or changed ${key}`);
    }
  });

  test('identity fields come back as they were written', () => {
    const row = db.getRepoRow(OTHER);
    assert.equal(row.path, OTHER);
    assert.equal(row.relativePath, 'nested/beta');
    assert.equal(row.name, 'beta');
  });

  test('lastSeen and createdAt are epoch seconds, and a rescan refreshes lastSeen only', () => {
    const before = db.getRepoRow(OTHER);
    const now = Math.floor(Date.now() / 1000);
    for (const field of ['lastSeen', 'createdAt']) {
      assert.equal(typeof before[field], 'number', `${field} should be a number`);
      assert.ok(Math.abs(before[field] - now) < 60, `${field} should be about now`);
    }

    db.touchRepo({ path: OTHER, relativePath: 'nested/beta', name: 'beta' });
    const after = db.getRepoRow(OTHER);
    assert.ok(after.lastSeen >= before.lastSeen);
    assert.equal(after.createdAt, before.createdAt, 'createdAt never moves');
  });

  test('editing one repo leaves the others alone', () => {
    const untouched = db.getRepoRow(REPO);
    db.updateRepoMeta(OTHER, { priority: 'low', archived: true, notes: 'only beta' });

    const after = db.getRepoRow(REPO);
    assert.deepEqual(after, untouched);
    assert.equal(db.getRepoRow(OTHER).priority, 'low');
    assert.equal(db.getRepoRow(OTHER).archived, true);
  });

  test('an empty list and an empty map are stored as such, not as a missing value', () => {
    db.updateRepoMeta(OTHER, { trackedPaths: [], uncheckedRemotes: [], pathStacks: {} });
    const row = db.getRepoRow(OTHER);
    assert.deepEqual(row.trackedPaths, []);
    assert.deepEqual(row.uncheckedRemotes, []);
    assert.deepEqual(row.pathStacks, {});
  });

  test('updating an unknown repo changes nothing and creates nothing', () => {
    const countBefore = db.getAllRepoMeta().size;
    db.updateRepoMeta('/tmp/fixture/never-scanned', { priority: 'pinned' });
    assert.equal(db.getAllRepoMeta().size, countBefore);
    assert.ok(!db.getRepoRow('/tmp/fixture/never-scanned'));
  });

  test('namespaces and stacks are collected across every repo, sorted, deduplicated', () => {
    db.updateRepoMeta(REPO, { namespace: 'work', pathStacks: { '/': 'node' } });
    db.updateRepoMeta(OTHER, {
      namespace: 'client-x',
      pathStacks: { '/api': 'python', '/frontend': 'node' },
    });

    const namespaces = db.getNamespaces();
    assert.deepEqual(namespaces, ['client-x', 'default', 'work']);
    assert.deepEqual(db.getStacks(), ['node', 'python']);
  });
});

describe('db — action overrides', () => {
  test('an action with no override reads as undefined', () => {
    assert.equal(db.getActionOverride(REPO, 'deploy'), undefined);
  });

  test('a step list round-trips', () => {
    const steps = [{ name: 'api', cwd: '/api', command: 'npm test' }];
    db.setActionOverride(REPO, 'test', steps);
    assert.deepEqual(db.getActionOverride(REPO, 'test'), steps);
  });

  test('setting it again replaces the previous list', () => {
    db.setActionOverride(REPO, 'test', [{ name: 'unit', cwd: '/', command: 'npm run unit' }]);
    assert.equal(db.getActionOverride(REPO, 'test').length, 1);
    assert.equal(db.getActionOverride(REPO, 'test')[0].command, 'npm run unit');
  });

  test('an empty list clears the override', () => {
    db.setActionOverride(REPO, 'test', []);
    assert.deepEqual(db.getActionOverride(REPO, 'test'), []);
  });

  test('overrides are scoped to one repo and one action', () => {
    const OTHER = '/tmp/fixture/beta';
    db.setActionOverride(REPO, 'start', [{ name: 'api', cwd: '/', command: 'npm start' }]);
    db.setActionOverride(OTHER, 'start', [{ name: 'web', cwd: '/', command: 'vite' }]);

    assert.equal(db.getActionOverride(REPO, 'start')[0].command, 'npm start');
    assert.equal(db.getActionOverride(OTHER, 'start')[0].command, 'vite');
    assert.equal(db.getActionOverride(OTHER, 'deploy'), undefined);
  });

  test('a multi-step override keeps its order and its per-step cwd', () => {
    const steps = [
      { name: 'shared', cwd: '/shared', command: 'npm run build' },
      { name: 'api', cwd: '/api', command: 'npm run build' },
      { name: 'web', cwd: '/frontend', command: 'npm run build' },
    ];
    db.setActionOverride(REPO, 'build', steps);
    assert.deepEqual(db.getActionOverride(REPO, 'build'), steps);
  });

  test('a stored value that is not a step list reads as "not set"', () => {
    // Reaching past db.js into the store on purpose: this is the one case the public API can't
    // produce, and the point is that a document mangled by hand (or by some future version) is
    // ignored rather than handed to the session engine as if it were a command.
    const repos = db.getDb().collection('repos');
    const doc = repos.findOne({ path: REPO });
    repos.updateOne(doc._id, {
      $set: { actionOverrides: { ...doc.actionOverrides, build: 'make all' } },
    });

    assert.equal(db.getActionOverride(REPO, 'build'), undefined);
  });
});
