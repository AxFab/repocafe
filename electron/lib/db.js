// Local persistence for per-repo metadata: priority, notes, namespace, tracked paths, per-path
// stack overrides, unchecked remotes, and the per-action step lists you define in the edit modal.
//
// Backed by @axfab/pocket-db — an embedded, single-file document store, pure JavaScript, no
// native addon. That last part is the requirement everything else follows from: a native database
// binding has to be rebuilt against Electron's own Node ABI on every platform and every Electron
// bump, which is exactly the packaging friction this app is built to avoid. pocket-db needs no
// build step at all, and its API is synchronous, so nothing above this file has to become async
// to use it.
//
// The store is a log: every write is an append, and reopening replays the log to rebuild state.
// Dead records from updates pile up until something reclaims them — `compactDb()` does that, and
// the app calls it once at startup (see electron/main.js).
//
// Everything here stays local to this machine. Nothing in this file is written into a scanned
// repository — see SECURITY.md for why that boundary matters.
import { pocketDb } from '@axfab/pocket-db';
import { DB_PATH } from '../config.js';

// One document per repository, keyed by its absolute path. The action overrides live inside the
// repo's own document (`actionOverrides: { test: [...], build: [...] }`) rather than in a second
// collection: they're one-to-one with a repo, always read together with it, and nesting them
// means a repo's whole state changes in a single append instead of two.
const REPOS = 'repos';

let db;

export function getDb() {
  if (db) return db;

  // Default durability ('relaxed', no fsync per write) is the right trade here: a scan touches
  // every repo's row to refresh `lastSeen`, so hundreds of writes happen in a burst, and the
  // worst case of an OS crash at the wrong moment is re-scanning to rebuild what was lost.
  db = pocketDb(DB_PATH);

  const repos = db.collection(REPOS);
  // Every read but the full listing looks a repo up by path, and a path is unique by definition.
  if (!repos.getIndexes().some((index) => index.name === 'path')) {
    repos.createIndex('path', { type: 'string', unique: true });
  }

  return db;
}

function reposCollection() {
  return getDb().collection(REPOS);
}

/** Reclaims the space left behind by updated and deleted records. Cheap at this scale — the
 *  store holds one small document per repository — and called once at startup rather than on a
 *  timer, so it never runs while the UI is waiting on something. */
export function compactDb() {
  getDb().compact();
}

/** Closes the underlying file. Called on quit; safe to call when nothing was ever opened. */
export function closeDb() {
  if (!db) return;
  db.close();
  db = undefined;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Reads a stored array-of-strings field, falling back for anything that isn't one. Documents on
 *  disk can predate a field, or have been hand-edited — a surprising shape should degrade to the
 *  default, never throw in the middle of a scan. */
function readStringArray(value, fallback) {
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) return value;
  return fallback;
}

/** Same, for an object-of-strings field (tracked path -> stack label). */
function readStringMap(value, fallback) {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  ) {
    return value;
  }
  return fallback;
}

// Priority is pinned / normal / low; "archived" is a separate flag. Documents written before that
// split hold one of five priorities — read them through these two instead of migrating:
// critical and high → pinned, medium → normal, low → low, and the old 'archived' priority → normal
// with the archived flag set. The next write of a priority replaces the old value.
export const PRIORITIES = ['pinned', 'normal', 'low'];
const LEGACY_PRIORITY = { critical: 'pinned', high: 'pinned', medium: 'normal', low: 'low', archived: 'normal' };
export function readPriority(value) {
  if (PRIORITIES.includes(value)) return value;
  return LEGACY_PRIORITY[value] ?? 'normal';
}
export function readArchived(doc) {
  return doc?.archived === true || (doc?.archived === undefined && doc?.priority === 'archived');
}

const readTrackedPaths = (value) => readStringArray(value, ['/']);
const readUncheckedRemotes = (value) => readStringArray(value, []);
const readPathStacks = (value) => readStringMap(value, {});

/** The shape the rest of the app sees. Deliberately explicit rather than spreading the stored
 *  document: the store's own `_id` is an implementation detail that has no business travelling
 *  over IPC into the renderer, and listing the fields here means a typo in a write can't
 *  silently invent a new one. */
function toRepoRow(doc) {
  if (!doc) return undefined;
  return {
    path: doc.path,
    relativePath: doc.relativePath,
    name: doc.name,
    priority: readPriority(doc.priority),
    archived: readArchived(doc),
    notes: doc.notes ?? null,
    namespace: doc.namespace ?? 'default',
    trackedPaths: readTrackedPaths(doc.trackedPaths),
    uncheckedRemotes: readUncheckedRemotes(doc.uncheckedRemotes),
    pathStacks: readPathStacks(doc.pathStacks),
    trustedConfigHash: typeof doc.trustedConfigHash === 'string' ? doc.trustedConfigHash : null,
    lastSeen: doc.lastSeen ?? null,
    createdAt: doc.createdAt ?? null,
  };
}

/** Returns a Map of path -> { priority, notes, namespace, trackedPaths, uncheckedRemotes,
 *  pathStacks } for every known repo. `pathStacks` maps a tracked path (e.g. '/', '/frontend')
 *  to the user's manual stack override for that path — an empty/missing entry means "keep
 *  auto-detecting". */
export function getAllRepoMeta() {
  const rows = reposCollection().find().toArray();
  return new Map(
    rows.map((doc) => [
      doc.path,
      {
        priority: readPriority(doc.priority),
        archived: readArchived(doc),
        notes: doc.notes ?? null,
        namespace: doc.namespace ?? 'default',
        trackedPaths: readTrackedPaths(doc.trackedPaths),
        uncheckedRemotes: readUncheckedRemotes(doc.uncheckedRemotes),
        pathStacks: readPathStacks(doc.pathStacks),
        trustedConfigHash: typeof doc.trustedConfigHash === 'string' ? doc.trustedConfigHash : null,
      },
    ])
  );
}

/** Every distinct namespace currently in use, always including 'default'. */
export function getNamespaces() {
  const used = reposCollection()
    .distinct('namespace')
    .filter((namespace) => typeof namespace === 'string' && namespace !== '');
  return [...new Set(['default', ...used])].sort((a, b) => a.localeCompare(b));
}

/** Every distinct manually-set stack label currently in use, across every repo and every
 *  tracked path (for autocomplete). */
export function getStacks() {
  const labels = new Set();
  for (const doc of reposCollection().find().toArray()) {
    for (const label of Object.values(readPathStacks(doc.pathStacks))) {
      if (label) labels.add(label);
    }
  }
  return [...labels].sort((a, b) => a.localeCompare(b));
}

/** Inserts a repo the first time it's seen, or refreshes lastSeen if it already exists.
 *  Namespace is only set on first insert — a rescan never resets a repo's namespace, and never
 *  touches priority, notes or any of the path settings either. */
export function touchRepo({ path: repoPath, relativePath, name }) {
  const repos = reposCollection();
  const existing = repos.findOne({ path: repoPath });

  if (existing) {
    repos.updateOne(existing._id, {
      $set: { relativePath, name, lastSeen: nowSeconds() },
    });
    return;
  }

  repos.insertOne({
    path: repoPath,
    relativePath,
    name,
    priority: 'normal',
    archived: false,
    notes: null,
    namespace: 'default',
    trackedPaths: ['/'],
    uncheckedRemotes: [],
    pathStacks: {},
    actionOverrides: {},
    lastSeen: nowSeconds(),
    createdAt: nowSeconds(),
  });
}

/** Updates priority, archived, notes, namespace, trackedPaths, uncheckedRemotes, and/or pathStacks for a
 *  repo. Only the fields actually passed are written — `undefined` means "leave this alone", which
 *  is the shape validateRepoPatch() produces. Repo must already exist (via touchRepo); updating
 *  an unknown repo is a no-op rather than an insert, so a stale path from the UI can't create a
 *  ghost row. */
export function updateRepoMeta(
  repoPath,
  { priority, archived, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks } = {}
) {
  const repos = reposCollection();
  const existing = repos.findOne({ path: repoPath });
  if (!existing) return undefined;

  const fields = {};
  if (priority !== undefined) fields.priority = priority;
  // Writing a new priority over the legacy 'archived' one must not lose the archived state.
  if (archived !== undefined) fields.archived = archived;
  else if (priority !== undefined && readArchived(existing)) fields.archived = true;
  if (notes !== undefined) fields.notes = notes;
  if (namespace !== undefined) fields.namespace = namespace;
  if (trackedPaths !== undefined) fields.trackedPaths = trackedPaths;
  if (uncheckedRemotes !== undefined) fields.uncheckedRemotes = uncheckedRemotes;
  if (pathStacks !== undefined) fields.pathStacks = pathStacks;

  if (Object.keys(fields).length > 0) {
    repos.updateOne(existing._id, { $set: fields });
  }

  return getRepoRow(repoPath);
}

export function getRepoRow(repoPath) {
  return toRepoRow(reposCollection().findOne({ path: repoPath }));
}

/** Returns a repo's manually-defined step list for one action — [{name, cwd, command}] — or
 *  undefined if none is set. An empty array is a real answer ("the user cleared this override"),
 *  distinct from undefined ("never set"), and the two resolve differently — see
 *  electron/lib/actions.js. Anything stored that isn't an array reads as "not set" rather than
 *  being handed to the session engine. */
export function getActionOverride(repoPath, actionKey) {
  const doc = reposCollection().findOne({ path: repoPath });
  const steps = doc?.actionOverrides?.[actionKey];
  return Array.isArray(steps) ? steps : undefined;
}

/** Sets (or clears, with an empty array) a repo's manually-defined step list for one action.
 *  The overrides live inside the repo's document, so this reads it, merges the one action's
 *  entry, and writes the object back — an override for a repo that was never scanned has nowhere
 *  to live and is ignored. */
export function setActionOverride(repoPath, actionKey, steps) {
  const repos = reposCollection();
  const existing = repos.findOne({ path: repoPath });
  if (!existing) return;

  const overrides = { ...(existing.actionOverrides ?? {}), [actionKey]: steps };
  repos.updateOne(existing._id, { $set: { actionOverrides: overrides } });
}

/** Every action override a repo has, custom actions included — { key: steps } for each key whose
 *  stored value is a step list (an empty list included: "cleared"). */
export function getActionOverrideMap(repoPath) {
  const doc = reposCollection().findOne({ path: repoPath });
  const out = {};
  for (const [key, steps] of Object.entries(doc?.actionOverrides ?? {})) {
    if (Array.isArray(steps)) out[key] = steps;
  }
  return out;
}

/** Drops every action override for a repo — used once they've moved into its .repocafe.json. */
export function clearActionOverrides(repoPath) {
  const repos = reposCollection();
  const existing = repos.findOne({ path: repoPath });
  if (!existing) return;
  repos.updateOne(existing._id, { $set: { actionOverrides: {} } });
}

/** Records which version of a repo's .repocafe.json actions the user approved (see
 *  repo-config.js's hashActions). null forgets the approval. */
export function setTrustedConfigHash(repoPath, hash) {
  const repos = reposCollection();
  const existing = repos.findOne({ path: repoPath });
  if (!existing) return;
  repos.updateOne(existing._id, { $set: { trustedConfigHash: hash ?? null } });
}

/** Stores a repo's last disk measurement (see lib/disk.js) so the Disk view opens instantly. */
export function setDiskUsage(repoPath, usage) {
  const repos = reposCollection();
  const existing = repos.findOne({ path: repoPath });
  if (!existing) return;
  repos.updateOne(existing._id, { $set: { diskUsage: usage } });
}

/** Every stored disk measurement: Map path -> usage. */
export function getAllDiskUsage() {
  const out = new Map();
  for (const doc of reposCollection().find().toArray()) {
    if (doc.diskUsage && Array.isArray(doc.diskUsage.dirs)) out.set(doc.path, doc.diskUsage);
  }
  return out;
}
