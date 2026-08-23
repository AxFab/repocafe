// SQLite persistence for per-repo metadata (priority, notes) and per-repo action command
// overrides.
//
// Uses Node's built-in `node:sqlite` (DatabaseSync) rather than better-sqlite3 — deliberately:
// better-sqlite3 is a native addon that needs rebuilding against whatever runtime embeds it
// (Electron's bundled Node has a different ABI than plain Node), which is exactly the kind of
// packaging friction the Electron migration is trying to get rid of (see docs/architecture.md).
// node:sqlite ships as part of the Node/Electron runtime itself — nothing to rebuild, ever, on
// any platform. It's still an experimental Node API (hence the warning it prints on first use),
// but its synchronous API is close enough to better-sqlite3's that this file barely changed:
// same `.prepare(sql).all(params)/.get(params)/.run(params)` shape, same bare-key named-parameter
// binding (`@path` in SQL matches a plain `{ path: ... }` object, no `@` needed in the key). The
// one real difference is no `.pragma()` convenience method — `db.exec('PRAGMA ...')` instead.
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from '../config.js';

let db;

export function getDb() {
  if (db) return db;

  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS repos (
      path TEXT PRIMARY KEY,
      relativePath TEXT NOT NULL,
      name TEXT NOT NULL,
      priority TEXT DEFAULT 'medium',
      notes TEXT,
      namespace TEXT DEFAULT 'default',
      stack TEXT,
      trackedPaths TEXT DEFAULT '["/"]',
      uncheckedRemotes TEXT DEFAULT '[]',
      pathStacks TEXT DEFAULT '{}',
      lastSeen INTEGER,
      createdAt INTEGER DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS repo_actions_override (
      repoPath TEXT,
      actionKey TEXT,
      customCommand TEXT,
      PRIMARY KEY (repoPath, actionKey)
    );
  `);

  // Migrations for DBs created before these columns existed.
  const repoCols = db.prepare('PRAGMA table_info(repos)').all().map((c) => c.name);
  if (!repoCols.includes('namespace')) {
    db.exec("ALTER TABLE repos ADD COLUMN namespace TEXT DEFAULT 'default'");
  }
  if (!repoCols.includes('stack')) {
    db.exec('ALTER TABLE repos ADD COLUMN stack TEXT');
  }
  if (!repoCols.includes('trackedPaths')) {
    db.exec(`ALTER TABLE repos ADD COLUMN trackedPaths TEXT DEFAULT '["/"]'`);
  }
  if (!repoCols.includes('uncheckedRemotes')) {
    db.exec(`ALTER TABLE repos ADD COLUMN uncheckedRemotes TEXT DEFAULT '[]'`);
  }
  if (!repoCols.includes('pathStacks')) {
    db.exec(`ALTER TABLE repos ADD COLUMN pathStacks TEXT DEFAULT '{}'`);
    // Stack used to be a single repo-level override — fold any previously-set value into the
    // '/' path entry so it isn't silently lost by this migration.
    const legacyStacks = db
      .prepare(`SELECT path, stack FROM repos WHERE stack IS NOT NULL AND stack != ''`)
      .all();
    const migrate = db.prepare('UPDATE repos SET pathStacks = @pathStacks WHERE path = @path');
    for (const row of legacyStacks) {
      migrate.run({ path: row.path, pathStacks: JSON.stringify({ '/': row.stack }) });
    }
  }

  return db;
}

/** Parses a JSON-array-of-strings column, falling back to `fallback` for anything unreadable. */
function parseStringArray(raw, fallback) {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((p) => typeof p === 'string')) return parsed;
  } catch {
    // fall through
  }
  return fallback;
}

/** Parses a JSON object-of-strings column (path -> stack label), falling back to `fallback`. */
function parseStringMap(raw, fallback) {
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.values(parsed).every((v) => typeof v === 'string')
    ) {
      return parsed;
    }
  } catch {
    // fall through
  }
  return fallback;
}

const parseTrackedPaths = (raw) => parseStringArray(raw, ['/']);
const parseUncheckedRemotes = (raw) => parseStringArray(raw, []);
const parsePathStacks = (raw) => parseStringMap(raw, {});

/** Returns a Map of path -> { priority, notes, namespace, trackedPaths, uncheckedRemotes,
 *  pathStacks } for every known repo. `pathStacks` maps a tracked path (e.g. '/', '/frontend')
 *  to the user's manual stack override for that path — an empty/missing entry means "keep
 *  auto-detecting". */
export function getAllRepoMeta() {
  const rows = getDb()
    .prepare(
      'SELECT path, priority, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks FROM repos'
    )
    .all();
  return new Map(
    rows.map((r) => [
      r.path,
      {
        priority: r.priority,
        notes: r.notes,
        namespace: r.namespace,
        trackedPaths: parseTrackedPaths(r.trackedPaths),
        uncheckedRemotes: parseUncheckedRemotes(r.uncheckedRemotes),
        pathStacks: parsePathStacks(r.pathStacks),
      },
    ])
  );
}

/** Every distinct namespace currently in use, always including 'default'. */
export function getNamespaces() {
  const rows = getDb()
    .prepare(
      "SELECT DISTINCT namespace FROM repos WHERE namespace IS NOT NULL AND namespace != ''"
    )
    .all();
  const set = new Set(['default', ...rows.map((r) => r.namespace)]);
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** Every distinct manually-set stack label currently in use, across every repo and every
 *  tracked path (for autocomplete). */
export function getStacks() {
  const rows = getDb().prepare('SELECT pathStacks FROM repos').all();
  const set = new Set();
  for (const row of rows) {
    for (const label of Object.values(parsePathStacks(row.pathStacks))) {
      if (label) set.add(label);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** Inserts a repo the first time it's seen, or refreshes lastSeen if it already exists.
 *  Namespace is only set on first insert — a rescan never resets a repo's namespace. */
export function touchRepo({ path: repoPath, relativePath, name }) {
  getDb()
    .prepare(
      `INSERT INTO repos (path, relativePath, name, namespace, lastSeen)
       VALUES (@path, @relativePath, @name, 'default', unixepoch())
       ON CONFLICT(path) DO UPDATE SET
         relativePath = excluded.relativePath,
         name = excluded.name,
         lastSeen = excluded.lastSeen`
    )
    .run({ path: repoPath, relativePath, name });
}

/** Updates priority, notes, namespace, trackedPaths, uncheckedRemotes, and/or pathStacks for a
 *  repo. Repo must already exist (via touchRepo). */
export function updateRepoMeta(
  repoPath,
  { priority, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks } = {}
) {
  const fields = [];
  const params = { path: repoPath };

  if (priority !== undefined) {
    fields.push('priority = @priority');
    params.priority = priority;
  }
  if (notes !== undefined) {
    fields.push('notes = @notes');
    params.notes = notes;
  }
  if (namespace !== undefined) {
    fields.push('namespace = @namespace');
    params.namespace = namespace;
  }
  if (trackedPaths !== undefined) {
    fields.push('trackedPaths = @trackedPaths');
    params.trackedPaths = JSON.stringify(trackedPaths);
  }
  if (uncheckedRemotes !== undefined) {
    fields.push('uncheckedRemotes = @uncheckedRemotes');
    params.uncheckedRemotes = JSON.stringify(uncheckedRemotes);
  }
  if (pathStacks !== undefined) {
    fields.push('pathStacks = @pathStacks');
    params.pathStacks = JSON.stringify(pathStacks);
  }
  if (fields.length === 0) return getRepoRow(repoPath);

  getDb()
    .prepare(`UPDATE repos SET ${fields.join(', ')} WHERE path = @path`)
    .run(params);

  return getRepoRow(repoPath);
}

export function getRepoRow(repoPath) {
  const row = getDb().prepare('SELECT * FROM repos WHERE path = ?').get(repoPath);
  if (!row) return row;
  return {
    ...row,
    trackedPaths: parseTrackedPaths(row.trackedPaths),
    uncheckedRemotes: parseUncheckedRemotes(row.uncheckedRemotes),
    pathStacks: parsePathStacks(row.pathStacks),
  };
}

/** Returns a repo's manually-defined step list for one action — [{name, cwd, command}] — or
 *  undefined if none is set. `customCommand` predates the step-list model and held a single raw
 *  shell string; a value that doesn't parse as a JSON array is treated as one of those legacy
 *  strings and wrapped into a single step, rather than requiring a schema migration for a column
 *  that (as far as we know) nothing has ever actually written to yet. */
export function getActionOverride(repoPath, actionKey) {
  const row = getDb()
    .prepare(
      'SELECT customCommand FROM repo_actions_override WHERE repoPath = ? AND actionKey = ?'
    )
    .get(repoPath, actionKey);
  if (!row?.customCommand) return undefined;

  try {
    const parsed = JSON.parse(row.customCommand);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // fall through — legacy plain-string command
  }
  return [{ name: actionKey, cwd: '/', command: row.customCommand }];
}

/** Sets (or clears, with an empty array) a repo's manually-defined step list for one action. */
export function setActionOverride(repoPath, actionKey, steps) {
  getDb()
    .prepare(
      `INSERT INTO repo_actions_override (repoPath, actionKey, customCommand)
       VALUES (?, ?, ?)
       ON CONFLICT(repoPath, actionKey) DO UPDATE SET customCommand = excluded.customCommand`
    )
    .run(repoPath, actionKey, JSON.stringify(steps));
}
