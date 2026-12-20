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
no HTTP, no fetch, no SSE/WebSocket anywhere in the app. Persistence is `@axfab/pocket-db`, an
embedded single-file document store (pure JavaScript, synchronous API), chosen specifically so
there's no native module to rebuild against Electron's bundled Node. Plain JavaScript, no TypeScript, no build step for the
main process. Design direction is "Roastery" (2b) — see `frontend/src/style.css` for the CSS
custom properties (`--ink`, `--sidebar-bg`, `--accent`, etc.) and fonts (DM Serif Display + Public
Sans). A repo's state is said once: the per-path dots, plus one status line whose first words
("3 uncommitted files", "Stale", "Clean") are tinted — there is no separate status badge.

## Running it

```bash
npm install && (cd frontend && npm install)

cd frontend && npm run dev   # terminal 1 — Vite dev server, http://localhost:5173
npm run dev                  # terminal 2 — Electron, loads the dev server URL with HMR
```

`npm start` (after `npm run build`) runs the built frontend with no dev server at all — one
process, nothing listening on any port.

First run creates `~/.repocafe/config.json` and `~/.repocafe/db.pdb`. The Settings screen edits
`scanRoots` (default `["~/code"]`), `ignoredFolders`, `openWith` and `portals` and applies them
immediately; the other keys are file-only and need a restart. App code reads config through
`getConfig()` (live), never `loadConfig()` (disk).

Unit and integration tests run with `npm test` (see below). On top of that, verification for
anything git/session/UI-related has consistently meant: real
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
  config.js                 ~/.repocafe/config.json load/defaults/merge, getConfig()/saveConfig()
  ipc/index.js               Registers every ipcMain handler
  ipc/repos.js                repos:list/scan/patch/runAction + namespaces/stacks/config reads
  ipc/sessions.js             session:getReplay/stop/restartStep/close + broadcasts session:status/line
  ipc/settings.js             settings:get/save/pickFolder, portals:fetchIcon, open:repo/remote
  lib/db.js                   pocket-db store — repo metadata + per-action step overrides
  lib/git-scanner.js          Repo discovery, git status/remotes/tags, per-path bucketing (3–4 git
                              calls per repo, all through gitLimiter — see docs/architecture.md)
  lib/actions.js              Resolves a repo's actions (built-in + custom), file > DB > stack default
  lib/repo-config.js          Reads/validates/writes a repo's .repocafe.json, hashes its actions
  lib/limit.js                Counting semaphore — caps concurrent git processes during a scan
  lib/git-network.js          Non-interactive fetch/push/pull: no prompts, timeout, failure reasons
  lib/session-manager.js      Spawns/streams/kills session processes — one running session per repo
  lib/watcher.js              fs.watch on each repo's git dir → live row updates (no TTL cache)
  lib/disk.js                 Build-folder sizes by stack, and safe deletion (ignored + untracked only)
  lib/activity.js             Commits by you across repos for a date range (author-date based)
  ipc/disk.js                 disk:list/measure/free
  ipc/activity.js             activity:get, clipboard:writeText
  lib/cache.js                 In-memory TTL cache for the scan result
  lib/patch-validation.js      Shared PATCH-body validation used by ipc/repos.js
  lib/settings-validation.js   Validation for settings:save (roots, commands, portal templates)
  lib/openers.js               Command-line splitting + shell-less launch for "open in…"
  lib/portals.js               Remote URL parsing, host → portal matching, web URL templates
  lib/favicon.js               On-demand favicon fetch → data: URL (the one non-git request)

test/
  helpers/                    Temp REPOCAFE_HOME + real-git-repo fixtures
  unit/                       One file per electron/lib module (node:test, no framework)
  integration/                Scanner tests against real git repos — see test/README.md

frontend/src/
  App.vue                     Sidebar nav, repo list + filter, Settings/Activity/Disk hosts, ⌘K, toasts
  components/DiskView.vue      Build-folder sizes per repo, select cold/archived, free with confirm
  components/ActivityView.vue  Commits per day/repo/namespace for a range, copy as text/Markdown
  composables/useDisk.js       Stored disk measurements + measure/free
  lib/bytes.js                 formatBytes()
  components/SettingsView.vue  Folders to scan, open-with commands, git portals
  components/CommandPalette.vue ⌘K repo switcher (↵ editor, ⌘↵ terminal, ⇧↵ files, ⌥↵ web)
  components/RepoCard.vue      One repo row — status, path chips, tag, actions
  components/RepoEditModal.vue Rail-nav edit modal (About/Paths/Remotes/Test/Build/Deploy/Start)
  components/StepListEditor.vue  Editor for one action's step list, used inside the modal
  components/ActionsMenu.vue   Per-repo dropdown — push/fetch inline, sessions via useSession
  components/TrustDialog.vue   Approval of .repocafe.json commands before they first run
  components/RiskDetails.vue   Per-repo "only on this machine" list for the At risk view
  components/BulkActions.vue   Fetch all / Pull (fast-forward) over the listed repos, with a plan
  composables/useBulk.js       Runs a bulk action 4 repos at a time, collects the report
  lib/pull.js                  fastForwardBlocker() — renderer copy of the scanner's rule
  lib/gitFailure.js            Labels and hints for network failure reasons
  lib/repoFilters.js           Sidebar views + counts (Needs attention = non-green dot, archived rules)
  components/TerminalPanel.vue Right-docked session output panel (tabs/split, resizable)
  composables/useRepos.js      Repo list state, patch, scan — calls window.repocafe.*
  composables/useSession.js    Session state, IPC event subscriptions, start/stop/restart/close
  composables/useActions.js    Transient push/fetch action runner (not sessions)
  composables/useSettings.js   Settings state, open-in actions, toast notices
  lib/fuzzy.js                 Subsequence matcher used by the palette
```

`docs/actions.md` — the six-action taxonomy, step-list resolution chain, and the full session
engine design (concurrency rule, process-tree kill, ring buffers, terminal panel). Read this before
touching anything action- or session-related.

`docs/architecture.md` — repo scanning, the tracked-path/stack model, remotes, the last-tag
indicator, the DB schema and its migration pattern, the Electron/IPC request flow, and the config
file. Read this before touching scanning, persistence, or anything path/stack-related.

## Conventions worth knowing before editing

- **No path encoding**: a repo's identity over IPC is just a plain string argument
  (`ipcRenderer.invoke('repos:patch', repoPath, body)`) — there's no URL to encode it into, so no
  path codec exists anywhere in this codebase. Nothing needs encoding or decoding on either side.
- **Priority is `pinned | normal | low`, and `archived` is a separate flag.** Older documents hold
  one of five priorities (critical/high/medium/low/archived); `readPriority()`/`readArchived()` in
  `db.js` translate them on read — no migration. Views and their sidebar counts share one set of
  predicates (`frontend/src/lib/repoFilters.js`): archived repos only appear in Archived and At
  risk, and never in Fetch all / Pull. "Needs attention" is exactly "a dot that isn't green".
- **Raw vs. resolved, twice over**: `repo.pathStacks` (raw override) vs. `repo.pathStatuses[].stack`
  (resolved); `repo.actionOverrides` (raw) vs. `repo.actions` (resolved step lists). Same pattern
  both times — the edit modal needs the raw form to show "not set, following the default" instead
  of just the default's value.
- **Documents, read defensively**: `trackedPaths`, `uncheckedRemotes` and `pathStacks` are stored
  as real arrays/objects, and read back through `readStringArray`/`readStringMap` in `db.js`,
  which fall back to a safe default on an unexpected shape instead of throwing mid-scan. The
  store's `_id` stops at `db.js` — `toRepoRow()` lists every field the rest of the app sees.
- **No schema, no migrations**: a new field is just a field. Give it a default in `toRepoRow()`
  and older documents keep working; don't add a migration framework for this.
- **The store is an append-only log**: writes append, opening replays. That's why `main.js`
  compacts at startup, and why a per-scan write per repo is fine but a per-second one wouldn't be.
- **Recompute, don't wait for rescan**: any mutation (patch, a finished session, push/fetch) calls
  `recomputeRepoStatus()` and patches the single affected repo into the cache
  (`patchCachedRepo`), so the UI updates immediately. The cache never expires: the git-dir
  watchers (lib/watcher.js) push `repos:updated`, and the window refreshes all repos on focus.
- **Read-only git runs with `GIT_OPTIONAL_LOCKS=0`** (scanner, disk, activity). Without it `git
  status` rewrites the index, the watcher fires, and the scanner loops on itself.
- **Sessions are main-process-owned**: closing/reloading the window doesn't stop anything running —
  only quitting the app does (see `electron/main.js`'s `before-quit` handler). One running session
  per repo, any number across repos; stop/close take a session id (never pass a click event in its
  place — `@click="stopSession"` did exactly that once). See `docs/actions.md`.
- **Freeing disk deletes permanently** — only folders that are candidates for the stack, ignored by
  git, free of tracked files and not symlinks, re-checked in `freeDirs()`; refused while a session
  runs in the repo. Don't widen those rules without updating SECURITY.md.
- **A repo's `.repocafe.json` is repository content**: its commands only run once approved
  (hash-pinned, `trustedConfigHash`), and it's never overwritten when it doesn't parse. Any new
  way of reading commands from a repo must go through the same gate — see SECURITY.md.
- **Bulk pull is fast-forward only and re-checked in the main process**: the renderer's plan is a
  preview; `fastForwardAndRefresh()` re-reads the status and skips anything not strictly behind
  with a clean tree. Never add a bulk operation that merges, rebases or discards.
- **Network git never prompts**: anything that may talk to a remote goes through
  `runNetworkGit()` (git-network.js). A plain `execFile('git', ['fetch'…])` would ask for a
  password on the terminal RepoCafé was started from and hang there.
- **Every read-only git call in the scanner goes through `git()`** (and so through the limiter).
  Don't add an `execFile('git', …)` beside it, and don't call `gitLimiter` from inside a task that
  already holds a slot.
- **Nothing the renderer sends is run or opened as-is**: `open:repo` takes a known repo path and
  one of three fixed targets; `open:remote` takes a remote *name* and recomputes the URL from git.
  Commands and URL templates only come from `config.json`, through `settings-validation.js`. Keep
  it that way when adding a button.
- **Reactive objects can't cross IPC**: Vue's proxies fail structured clone ("An object could not
  be cloned"). Send plain data (`SettingsView.vue` JSON-round-trips its draft before saving).
- **The renderer is locked down deliberately**: `hardenContents()` in `electron/main.js` denies
  `window.open`, off-page navigation and `<webview>`, every browser permission request is denied,
  and `frontend/index.html` carries a `default-src 'none'` CSP. None of it is load-bearing for a
  feature, so it looks removable — it isn't. Both spots have comments explaining what they buy;
  if you add a real external link to the UI, route it through `shell.openExternal` from the main
  process rather than loosening the handler. `SECURITY.md` is the user-facing version of this.
- **Tests are framework-free**: `npm test` runs Node's built-in runner over `test/**/*.test.js`;
  there is no Jest/Vitest/mocha here and adding one needs a good reason. Nothing mocks git or
  the database — the fixtures build real repos and a real temp store. Anything that imports
  `electron/config.js` or `electron/lib/db.js` must call `createTempHome()` *first* and then
  `await import(...)` those modules, or it will read the developer's actual `~/.repocafe`. Full
  conventions in `test/README.md`.
- **ESM throughout, except preload**: the top-level `package.json` is `"type": "module"`, so
  everything under `electron/` uses `import`/`export`. `electron/preload.cjs` is the one deliberate
  exception (`.cjs`, `require()`) — see its header comment for why.

## Known stale/dead code

None currently known.

## Status

Actions/sessions (push, fetch, test, build, deploy, start) and the terminal panel are fully
implemented — see `docs/actions.md`'s status line. Packaging is done: `electron-builder` is
configured (the `"build"` key in `package.json`, icon assets in `build/`) and produces a real,
verified `.app`/`.zip` for macOS arm64 (`npm run dist:mac`), plus configured-but-less-tested `.exe`
(`dist:win`) and AppImage (`dist:linux`) targets — see the README's "Packaging" section. The `.dmg`
target specifically needs to build on an actual macOS host (it shells out to `sips`); everything
else is cross-platform.

Tests cover `patch-validation`, `settings-validation`, `cache`, `actions`, `db`, `config`,
`portals`, `openers`, `favicon`, `limit`, `repo-config` and the scanner (multi-root, porcelain v2
parsing, git-process budget and concurrency cap, `.repocafe.json` precedence, at-risk detection,
fast-forward pull) (`npm run test:coverage`
for the current numbers), plus `session-manager` (several sessions, one per repo), the git-dir
watcher (incl. no self-triggering), disk (candidates by stack, freeing rules) and the activity
journal; the IPC handlers are the notable gap, listed in
`test/README.md`. CI (`.github/workflows/ci.yml`) runs tests + a frontend build on every push;
`.github/workflows/release.yml` builds and attaches the three platform installers on a `v*` tag.

Not implemented / explicitly out of scope for v1: stdin into a running session process, dependency
ordering between `start` steps, health checks/readiness probes, persisted history of closed
sessions, ANSI color rendering in the terminal panel (plain monospace today).
