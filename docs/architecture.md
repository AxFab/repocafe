# Architecture — repo scanning, the path/stack model, and persistence

Status: implemented. This is the companion to `docs/actions.md` (which covers the six-action
taxonomy and the session engine in depth) — this doc covers everything else: how a repo's status
gets computed, how tracked paths and stacks work, what's in the database, and the request/response
shape the frontend depends on.

## Request flow, end to end

RepoCafé is a single Electron process — no HTTP server, no fetch, no CORS surface at all. The
renderer (the Vue app) talks to the main process exclusively over IPC, through the fixed set of
methods `electron/preload.cjs` exposes on `window.repocafe` via `contextBridge`. This replaced an
earlier Fastify HTTP server design; see `CLAUDE.md`'s status line and this doc's git history if you
need the old shape for context, but everything below describes the current, IPC-only flow.

1. `electron/main.js` boots the app, creates the `BrowserWindow` (`contextIsolation: true`,
   `nodeIntegration: false`, `sandbox: true`), and calls `registerIpcHandlers()`
   (`electron/ipc/index.js`), which wires up `electron/ipc/repos.js` and `electron/ipc/sessions.js`.
   `electron/config.js` loads `~/.repocafe/config.json` once at startup.
2. `window.repocafe.listRepos()` → `ipcMain.handle('repos:list', ...)` returns the in-memory cache
   (`electron/lib/cache.js`, TTL from `config.cacheTTL`) if fresh, otherwise calls `scanRepos()`
   (`electron/lib/git-scanner.js`), caches the result, and returns it. `scanRepos()` (the
   `repos:scan` handler) forces a fresh scan regardless of TTL.
3. `scanRepos()` walks `scanRoot` for directories containing a `.git` entry (skipping
   `ignoredFolders` and dotfolders, not descending into a repo once found), then runs
   `scanOneRepo()` per repo in parallel. Each repo's DB row is upserted (`touchRepo`) before its
   metadata is read back, so `trackedPaths`/`pathStacks`/`uncheckedRemotes` are always available by
   the time git-status parsing needs them.
4. `scanOneRepo()` shells out to `git` (via `execFile`, never a git library) for status, last
   commit, current branch, tech detection, remotes, and `computeLastTag()` — see below — then
   merges in the DB-persisted fields (priority, notes, namespace, trackedPaths, ...) and the
   resolved `actions` step lists (`electron/lib/actions.js`).
5. A `repos:patch` call or a finished session doesn't wait for the next full scan:
   `recomputeRepoStatus()` re-derives just the git-dependent fields (remotes, needsPush,
   pathStatuses, actions, lastTag) for one repo, and the IPC handler patches that single repo into
   the cache (`patchCachedRepo`) and into its return value, so the UI is current immediately.

Session output (`test`/`build`/`deploy`/`start`) is pushed to the renderer as IPC events
(`session:status`, `session:line`), not pulled — see `docs/actions.md`'s Transport section for why
this is a genuine simplification over the SSE stream it replaced, not just a transport swap.

## Tracked paths, per-path status, and the stack model

A repo can track more than one path inside it (`trackedPaths`, default `['/']`) — the monorepo
case, where `/frontend` and `/backend` are meaningfully different projects worth separate status.
`computePathStatuses()` (`git-scanner.js`) buckets `git status --porcelain` lines by the most
specific tracked path that claims each file, and assigns each bucket a status dot:

| Dot | Meaning |
|---|---|
| red | tracked files with modifications (staged or unstaged) |
| orange | untracked files only, no modifications |
| yellow | otherwise clean, but the branch needs a push (ahead, or no remote/upstream) |
| green | clean and in sync |

Every tracked path always appears in `pathStatuses`, even with zero changes, so a clean subproject
still shows a dot. Each bucket's stack is auto-detected from that specific directory
(`detectType()` — checks for `package.json`, `requirements.txt`/`pyproject.toml`, `go.mod`,
`Cargo.toml`, `Makefile`, `pom.xml`, `*.sln`), then overridden by `pathStacks[bucketPath]` if the
user set one manually in the edit modal. `pathStatuses[].stack` is the *resolved* value (what
actually shows in the UI and what `test`/`build` stack-defaulting reads); `repo.pathStacks` is the
*raw* override map — the same raw-vs-resolved split used for action overrides
(`repo.actionOverrides` vs `repo.actions`, see `docs/actions.md`).

## Remotes and push/fetch fan-out

`computeRemotes()` lists every `git remote`, and for each one checks whether `<remote>/<branch>`
exists and how far ahead/behind it is (`git rev-list --count`). `uncheckedRemotes` (DB, opt-out —
default is every remote checked) lets a repo with a `fork` or `upstream` remote exclude it from
the "needs push" calculation. `computeNeedsPush()`: no remotes at all is always "needs push"; with
remotes, it's the OR of every *checked* remote either missing the branch or being ahead. Both
`fetchRemotesAndRefresh()` and `pushRemotesAndRefresh()` run their git command in parallel across
every checked remote (failures isolated per remote, not per repo) and then call
`recomputeRepoStatus()` to refresh everything else.

## The last-tag indicator

`computeLastTag()` runs `git describe --long`, and only if that fails (no annotated tag reachable)
falls back to `git describe --tags --long` (lightweight tags included). `--long` forces the
`<tag>-<count>-g<hash>` form even when HEAD sits exactly on a tag, so there's one parsing path, not
two. Returns `null` (not an error) when the repo has no tags at all — genuinely common, rendered
in the UI as a quieter "no tags" rather than hidden. This is repo-level only, not per tracked path
— `git describe` is a whole-repo concept, and a monorepo would need a tag-prefix convention to mean
anything path-scoped, which is a bigger assumption than v1 makes.

## Persistence (`electron/lib/db.js`)

SQLite (Node's built-in `node:sqlite` — `DatabaseSync`, WAL mode) at `~/.repocafe/db.sqlite`, two
tables. `node:sqlite` was chosen deliberately over a native-addon driver like `better-sqlite3`:
Electron bundles its own bundled Node/V8, and a native addon needs rebuilding against that exact
ABI, which is at best an extra packaging step and at worst blocked entirely in a given build
environment. `node:sqlite` ships inside whatever Node runtime is running (including Electron's),
so there's nothing to rebuild, ever. Its API is close enough to `better-sqlite3` that nothing else
in this file's design changed: `.prepare(sql).all/get/run(params)`, bare-key named parameters
matching SQL's `@param` syntax, `PRAGMA table_info(...)` via `.prepare().all()`, and
`ON CONFLICT ... DO UPDATE SET x = excluded.x` all behave identically.

- **`repos`** — one row per repo path (the primary key is the absolute path itself). Holds
  `priority`, `notes`, `namespace`, and three JSON-in-TEXT columns: `trackedPaths` (array of
  strings), `uncheckedRemotes` (array of strings), `pathStacks` (object, path -> stack label).
  `parseStringArray`/`parseStringMap` parse these defensively, falling back to a safe default
  (`['/']`, `[]`, `{}`) on anything that doesn't parse as the expected shape — a corrupt or
  hand-edited column never crashes a scan.
- **`repo_actions_override`** — `(repoPath, actionKey)` primary key, `customCommand` TEXT holding a
  JSON array of `{ name, cwd, command }` steps. `getActionOverride()` treats a value that doesn't
  parse as a JSON array as a legacy plain shell-string (from before the step-list model existed)
  and wraps it into a single step, rather than requiring a migration for a shape nothing is known
  to have actually written.

Schema changes so far have all been additive: `getDb()` checks `PRAGMA table_info(repos)` and runs
an `ALTER TABLE ADD COLUMN` for anything missing, in order (`namespace` → `stack` → `trackedPaths`
→ `uncheckedRemotes` → `pathStacks`). The `pathStacks` migration also folds any legacy top-level
`stack` value into `pathStacks['/']` so it isn't silently dropped. Follow this same pattern for any
future column: additive `ALTER TABLE`, guarded by a column-existence check, with an explicit
one-time migration step for any data that needs to move.

## No path encoding

A repo's identity is just its absolute filesystem path, passed as a plain IPC argument (e.g.
`ipcRenderer.invoke('repos:patch', repoPath, body)`). There's no URL to fit it into, so there's
nothing to encode — this codebase used to base64url-encode paths for the old HTTP API's URL
segments (`server/lib/path-codec.js` / `frontend/src/lib/pathCodec.js`, two hand-synced copies);
both were deleted in the Electron migration and the concept no longer exists anywhere here.

## Config file (`~/.repocafe/config.json`)

Created on first run with defaults (`electron/config.js`). Reloaded once when the app starts, not
watched — restart the app after editing it.

| Key | Meaning |
|---|---|
| `scanRoot` | Directory scanned for git repos (default `~/code`) |
| `cacheTTL` | Seconds the scanned repo list is cached in memory |
| `stackDefaults.test` / `.build` | Stack -> default command, used when a repo has no override (see `docs/actions.md`'s resolution chain) |
| `ignoredFolders` | Directory names never descended into while scanning (default includes `node_modules`, `.git`, `dist`) |
| `terminal.ringBufferLines` | Per-step output line cap for sessions (default 10000) |

A partially-filled `config.json` is fine — `loadConfig()` merges it over the defaults,
`stackDefaults` one level deeper so overriding just `stackDefaults.build.node` doesn't drop every
other stack's default.

## Known dead code

None currently known. The two previously-dead frontend files (`useConfig.js`, `ActionButton.vue`)
were removed as part of the Electron migration, along with the entire old Fastify `server/`
directory they were adjacent to.
