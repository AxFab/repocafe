# CLAUDE.md

Orientation for working in this repo. Deep design rationale lives in `docs/` — this file is meant
to stay short; extend the relevant `docs/*.md` instead of growing this file long.

## What this is

RepoCafé is a local dashboard for every git repo under a configured root: priority, dirty/clean
status per tracked path, ahead/behind per remote, last-tag-and-commits-since, and one-click
push/fetch/test/build/deploy/start — the last four running as live-streamed sessions in a
terminal panel. Single-user, local-only Electron desktop app: no server, no auth, no network
calls beyond `git` itself.

Stack: Electron main process (Node) + Vue 3/Vite renderer, talking to each other over IPC only —
no HTTP, no fetch, no SSE/WebSocket anywhere in the app. Persistence is `node:sqlite`
(`DatabaseSync`), Node's built-in SQLite module, chosen specifically so there's no native module
to rebuild against Electron's bundled Node. Plain JavaScript, no TypeScript, no build step for the
main process. Design direction is "Roastery" (2b) — see `frontend/src/style.css` for the CSS
custom properties (`--ink`, `--sidebar-bg`, `--accent`, etc.) and fonts (DM Serif Display + Public
Sans). Status badges use a rubber-stamp motif (bordered box, uppercase, wide letter-spacing,
square corners) borrowed from a design direction called "The Receipt".

## Running it

```bash
npm install && (cd frontend && npm install)

cd frontend && npm run dev   # terminal 1 — Vite dev server, http://localhost:5173
npm run dev                  # terminal 2 — Electron, loads the dev server URL with HMR
```

`npm start` (after `npm run build`) runs the built frontend with no dev server at all — one
process, nothing listening on any port.

First run creates `~/.repocafe/config.json` and `~/.repocafe/db.sqlite`. Config is loaded once
when the app starts — restart after editing `config.json`. `scanRoot` (default `~/code`) is the
directory scanned for repos.

There's no test suite. Verification for anything git/session-related has consistently meant: real
local git fixture repos under `/tmp/`, driving a real Electron window via Playwright's
`_electron.launch()` (under `xvfb-run -a` in a headless sandbox) and calling `window.repocafe.*`
directly through `page.evaluate()` to exercise IPC handlers, `pgrep -af` to confirm an actual OS
process tree got killed (not just that `child.kill()` returned — watch out for `pgrep` patterns
matching your own test harness's argv, anchor tightly), and Playwright screenshots for UI
correctness. Do the same for new work in this area rather than reasoning about it from the code
alone — this codebase has a history of bugs that only showed up under that kind of concrete check
(see `docs/actions.md`'s and this repo's session-engine history).

## Where things live

```
electron/
  main.js                 App/window lifecycle, registers IPC handlers, kills sessions on quit
  preload.cjs              contextBridge surface — the only API the renderer can reach (CommonJS
                            deliberately, unlike everything else here — see its own header comment)
  config.js                 ~/.repocafe/config.json load/defaults/merge
  ipc/index.js               Registers every ipcMain handler
  ipc/repos.js                repos:list/scan/patch/runAction — mirrors the old repos+scan+config routes
  ipc/sessions.js             session:getReplay/stop/restartStep/close + broadcasts session:status/line
  lib/db.js                   SQLite (node:sqlite) schema, migrations, repo metadata + action overrides
  lib/git-scanner.js          Repo discovery, git status/remotes/tags, per-path bucketing
  lib/actions.js              Resolves a repo's step list for test/build/deploy/start
  lib/session-manager.js      Spawns/streams/kills session processes (test/build/deploy/start)
  lib/cache.js                 In-memory TTL cache for the scan result
  lib/patch-validation.js      Shared PATCH-body validation used by ipc/repos.js

frontend/src/
  App.vue                     Sidebar nav, repo list, terminal panel host, session pill
  components/RepoCard.vue      One repo row — status, path chips, tag, actions
  components/RepoEditModal.vue Rail-nav edit modal (About/Paths/Remotes/Test/Build/Deploy/Start)
  components/StepListEditor.vue  Editor for one action's step list, used inside the modal
  components/ActionsMenu.vue   Per-repo dropdown — push/fetch inline, sessions via useSession
  components/TerminalPanel.vue Right-docked session output panel (tabs/split, resizable)
  composables/useRepos.js      Repo list state, patch, scan — calls window.repocafe.*
  composables/useSession.js    Session state, IPC event subscriptions, start/stop/restart/close
  composables/useActions.js    Transient push/fetch action runner (not sessions)
```

`docs/actions.md` — the six-action taxonomy, step-list resolution chain, and the full session
engine design (concurrency rule, process-tree kill, ring buffers, terminal panel). Read this before
touching anything action- or session-related.

`docs/architecture.md` — repo scanning, the tracked-path/stack model, remotes, the last-tag
indicator, the DB schema and its migration pattern, the Electron/IPC request flow, and the config
file. Read this before touching scanning, persistence, or anything path/stack-related.

## Conventions worth knowing before editing

- **No path encoding**: a repo's identity over IPC is just a plain string argument
  (`ipcRenderer.invoke('repos:patch', repoPath, body)`) — no URL to encode it into, so there's no
  base64url codec anywhere in this codebase anymore. If you see a reference to one in an older doc
  or comment, it's stale — this concept was removed in the Electron migration.
- **Raw vs. resolved, twice over**: `repo.pathStacks` (raw override) vs. `repo.pathStatuses[].stack`
  (resolved); `repo.actionOverrides` (raw) vs. `repo.actions` (resolved step lists). Same pattern
  both times — the edit modal needs the raw form to show "not set, following the default" instead
  of just the default's value.
- **JSON-in-TEXT columns**: `trackedPaths`, `uncheckedRemotes`, `pathStacks` are JSON arrays/objects
  stored as SQLite TEXT, parsed defensively (`parseStringArray`/`parseStringMap` in `db.js`) with a
  safe fallback rather than throwing on unexpected shapes.
- **Additive-only migrations**: every schema change so far is `ALTER TABLE ADD COLUMN`, guarded by
  a `PRAGMA table_info` check in `getDb()`. Follow that pattern; don't introduce a migration
  framework for this.
- **Recompute, don't wait for rescan**: any mutation (patch, a finished session, push/fetch) calls
  `recomputeRepoStatus()` and patches the single affected repo into the cache
  (`patchCachedRepo`), so the UI updates immediately rather than waiting for the next full scan or
  `cacheTTL` expiry.
- **Sessions are main-process-owned**: closing/reloading the window doesn't stop anything running —
  only quitting the app does (see `electron/main.js`'s `before-quit` handler). Only one session can
  run at a time, globally, across every repo — not per-repo. See `docs/actions.md` for why.
- **ESM throughout, except preload**: the top-level `package.json` is `"type": "module"`, so
  everything under `electron/` uses `import`/`export`. `electron/preload.cjs` is the one deliberate
  exception (`.cjs`, `require()`) — see its header comment for why.

## Known stale/dead code

None currently known. The pre-Electron dead files (`useConfig.js`, `ActionButton.vue`) and the
entire old Fastify `server/` directory were removed as part of the Electron migration.

## Status

Actions/sessions (push, fetch, test, build, deploy, start) and the terminal panel are fully
implemented — see `docs/actions.md`'s status line. The app has been fully migrated from a
Fastify HTTP server + separate frontend dev process to a single Electron app communicating over
IPC only (no server, no CORS/network attack surface). Packaging is done: `electron-builder` is
configured (the `"build"` key in `package.json`, icon assets in `build/`) and produces a real,
verified `.app`/`.zip` for macOS arm64 (`npm run dist:mac`), plus configured-but-less-tested `.exe`
(`dist:win`) and AppImage (`dist:linux`) targets — see the README's "Packaging" section. The `.dmg`
target specifically needs to build on an actual macOS host (it shells out to `sips`); everything
else is cross-platform.

Not implemented / explicitly out of scope for v1: stdin into a running session process, dependency
ordering between `start` steps, health checks/readiness probes, persisted history of closed
sessions, ANSI color rendering in the terminal panel (plain monospace today).
