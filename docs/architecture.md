# Architecture — repo scanning, the path/stack model, and persistence

Status: implemented. This is the companion to `docs/actions.md` (which covers the six-action
taxonomy and the session engine in depth) — this doc covers everything else: how a repo's status
gets computed, how tracked paths and stacks work, what's in the database, and the request/response
shape the frontend depends on.

## Request flow, end to end

RepoCafé is a single Electron process — no HTTP server, no fetch, no CORS surface at all. The
renderer (the Vue app) talks to the main process exclusively over IPC, through the fixed set of
methods `electron/preload.cjs` exposes on `window.repocafe` via `contextBridge`. That preload
surface is the complete list of what the UI can ask for; anything not on it is unreachable from
the renderer.

1. `electron/main.js` boots the app, creates the `BrowserWindow` (`contextIsolation: true`,
   `nodeIntegration: false`, `sandbox: true`), and calls `registerIpcHandlers()`
   (`electron/ipc/index.js`), which wires up `electron/ipc/repos.js`, `electron/ipc/sessions.js`,
   `electron/ipc/settings.js`, `electron/ipc/disk.js` and `electron/ipc/activity.js`.
   `electron/config.js` loads `~/.repocafe/config.json` once at startup.
2. `window.repocafe.listRepos()` → `ipcMain.handle('repos:list', ...)` returns the in-memory cache
   (`electron/lib/cache.js`) if there is one, otherwise calls `scanRepos()`
   (`electron/lib/git-scanner.js`), caches the result, and returns it. The cache doesn't expire:
   the live watchers keep it current (see "Live updates" below). `repos:scan` forces a full scan —
   needed to discover new repos.
3. `scanRepos()` walks each of `scanRoots` for directories containing a `.git` entry (skipping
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
(`session:status`, `session:line`), not pulled — see `docs/actions.md`'s Transport section for the
consequences (no reconnect logic, no polling, replay handled in one place).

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

## What a scan costs (`electron/lib/git-scanner.js`)

Per repo, three git processes started together, plus one if it has tags:

| Command | Gives |
|---|---|
| `git status --porcelain=v2 --branch -z` | branch, HEAD sha, upstream and its ahead/behind, every changed file (unquoted thanks to `-z`) |
| `git for-each-ref` on `refs/heads`, `refs/remotes`, `refs/tags`, `refs/stash` | each local branch with its upstream tracking (`ahead`, `behind`, `gone`), last commit date and subject; each remote branch's sha; whether tags exist, annotated or not; whether there's a stash |
| `git remote -v` | remote names and URLs |
| `git describe --long` (or `--tags`) | last tag — skipped when there are no tags, and `--tags` only when there are lightweight ones |

A remote's ahead/behind costs nothing when its branch sha equals HEAD or when it's the upstream
(status already has the counts); only a differing, non-upstream remote branch costs one
`git rev-list --left-right --count`. A detached HEAD costs one `git log -1`. Before this, a repo
cost about ten processes plus four per remote: on a 200-repo fixture the scan went from 2,067 git
processes to 733, and from ~28 s to ~11 s on a two-core machine, with identical results.

Every one of these goes through a shared limiter (`electron/lib/limit.js`, `GIT_CONCURRENCY` =
2× cores, clamped to 4–16), so a scan never has more than that many git processes alive. The
network commands (`fetch`/`push`) don't use it: they're user-triggered and can take minutes,
and would otherwise stall scans behind them. `gitLimiter.stats` (`started`, `peak`) is what the
integration tests assert the budget and the cap against.

Local branches are also returned (`repo.branches`: name, upstream, ahead, behind, gone, current),
and so is the branch's configured upstream straight from status (`upstream`, `upstreamAhead`,
`upstreamBehind` — null when there's none or it's gone), which is what Pull uses.

## Work at risk (`repo.atRisk`, the "At risk" view)

What exists only on this machine: `uncommitted` (changed + untracked files), `branches` (local
branches whose tip is on no remote — any branch, not just the current one), `stashes`, and
`noRemote`; `any` is their OR. A branch is checked against every remote-tracking ref, so a branch
pushed to a mirror but not to its upstream is safe. The candidates come free from for-each-ref (no
upstream, upstream gone, or ahead); only when there's one does it cost a
`git log --branches --not --remotes --simplify-by-decoration --decorate-refs=refs/heads/ --format=%D`,
which prints just the names of unpushed branch tips. A stash costs one `git stash list`. On the
200-repo fixture (50 with unpushed commits) that's 783 processes instead of 733 — the common clean
case stays at three. `ahead` is counted against the upstream when there is one, null for a branch
that was never pushed. Remote-tracking refs are as of the last fetch: fetch first for the truth.

## Live updates (`electron/lib/watcher.js`)

Every non-archived repo's git directory is watched with `fs.watch`: the git dir itself (HEAD,
index, FETCH_HEAD, ORIG_HEAD, MERGE_HEAD, packed-refs), `refs/` recursively (branches,
remote-tracking refs, tags, stash), and the worktree root non-recursively (only for
`.repocafe.json`). Linked worktrees and submodules are followed through their `.git` file. Lock
files are ignored — the rename of `index.lock` over `index` is the event that counts. Events are
debounced per repo (400 ms); `ipc/repos.js` then recomputes that one repo (one refresh at a time
per repo, re-run once if more events arrived meanwhile), patches the cache and pushes
`repos:updated` to the window.

Every read-only git call RepoCafé makes runs with `GIT_OPTIONAL_LOCKS=0`. Without it, `git status`
rewrites the index to refresh its stat cache, the watcher sees the index change, recomputes, runs
`git status`… — verified: a plain status fires the watcher, an optional-locks-off one doesn't. The
integration test "RepoCafé's own status read does not trigger a refresh" pins it.

The watchers can't see a file edited without the index being touched (editors with git
integration touch it all the time; plain ones don't). So the window, when it regains focus and
the last refresh is older than 30 s, asks for `repos:refreshAll` — every listed repo's status,
without walking the folders. Archiving a repo stops watching it.

## Disk space (`electron/lib/disk.js`, `electron/ipc/disk.js`)

Build folders are looked for per tracked path, from the folder names of that path's stack
(`BUILD_DIRS`: node → node_modules, dist, build, .next, .nuxt, .svelte-kit, .turbo,
.parcel-cache, coverage; rust → target; C# → bin, obj, for every *.csproj folder a few levels
down; Java → target, build, .gradle; python → .venv, venv, .tox, .pytest_cache, .mypy_cache,
build, dist; C → build; go → none). Sizes come from `du -sk` (blocks actually used; a JS walk on
Windows), three at a time, and are stored in the repo's document (`diskUsage`) so the Disk view
opens instantly; a folder nested in another candidate isn't counted twice.

Freeing deletes for good — the Trash would keep the space. A folder is freeable only if it's a
candidate for its stack, is a real directory (not a symlink) inside the repo, holds no tracked
file (`git ls-files`), and is ignored by git (`git check-ignore`); otherwise it's shown struck
through with the reason. `freeDirs()` re-checks all of that right before `fs.rm`, and
`disk:free` refuses while the repo has a session running.

## Activity journal (`electron/lib/activity.js`, `electron/ipc/activity.js`)

Per repo (archived ones too), one `git log --all --source --no-merges --author=… --author=…`.
"You" is the repo's effective `user.email` plus `activityAuthors` from Settings, matched
literally. Commits are filed by *author* date — when the work was done, which a rebase keeps —
while git's `--since` filters on the committer date and stops walking at the first old commit; so
git is asked for a 30-day wider window and the author date is filtered in JS (pinned by a test
with a rebased commit). `--source` gives the branch a commit was found on, so unmerged work counts.
The view groups by day then repo, sums days and commits per namespace and per repo, and copies the
whole period as text or Markdown through `clipboard:writeText` (the renderer's clipboard API would
need a permission, and every permission is denied).

## Network git never prompts (`electron/lib/git-network.js`)

`fetch`, `push`, `pull` and the bulk fast-forward run through `runNetworkGit()`, never a bare
`execFile`. RepoCafé has nowhere to type a password, and a git started from a terminal
(`npm run dev`) would otherwise ask on *that* terminal and wait until the timeout. So:
`GIT_TERMINAL_PROMPT=0`; `GIT_ASKPASS`/`SSH_ASKPASS` cleared (a helper inherited from the launching
shell — VS Code sets one — can't pop up) and `SSH_ASKPASS_REQUIRE=never`; `GCM_INTERACTIVE=never`;
`ssh -o BatchMode=yes -o ConnectTimeout=15`, appended to the repo's own `core.sshCommand` or the
environment's `GIT_SSH_COMMAND` when one is set (a bare `GIT_SSH` program is left alone); the
process starts detached (its own session, no controlling terminal); `GIT_HTTP_LOW_SPEED_*` cuts a
stalled HTTP transfer; and the process group is killed after 3 minutes. Credential helpers that
answer without asking (osxkeychain, libsecret, a cached token) and keys already in ssh-agent keep
working.

A failure is classified from stderr — `auth`, `host-key`, `network`, `not-found`, `timeout` or
`other` — with a hint (e.g. how to load a key in the agent). `repos:runAction` returns them as
`failures: [{ remote, reason, hint }]`; a fetch also leaves `lastFetch: { at, ok, failures }` on
the cached repo (memory only) so the row shows **fetch failed** until a fetch succeeds. Verified
against a real sshd: an unknown host key, a passphrase-protected key not in the agent and an
HTTPS remote asking for a login used to wait for input; they now fail in under 200 ms, and the
same key loaded in ssh-agent still works.

## Pull (`pullAndRefresh`, `fastForwardAndRefresh`)

Two flavours, both fast-forward only. The per-repo **Pull** action is `git pull --ff-only` on the
branch's upstream; git itself refuses a non-fast-forward or a pull that would overwrite local
changes. The bulk pull (`fast-forward` action, used after **Fetch all**) never touches the network:
it re-reads the status and runs `git merge --ff-only @{upstream}` only if `fastForwardBlocker()` is
null — on a branch, with an upstream that still exists, behind it, not ahead of it, and a clean
working tree. Otherwise it returns `skipped: <reason>` and leaves the repo alone. The renderer has
the same rule (`frontend/src/lib/pull.js`) to show the plan before anything runs.

## Remotes and push/fetch fan-out

`computeRemotes()` lists every remote, and for each one checks whether `<remote>/<branch>`
exists and how far ahead/behind it is (see the cost model above). `uncheckedRemotes` (DB, opt-out —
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

[`@axfab/pocket-db`](https://www.npmjs.com/package/@axfab/pocket-db) — an embedded document store,
one file, at `~/.repocafe/db.pdb`. It was chosen over a native-addon database (`better-sqlite3` and
friends) for the reason that shapes most of this project: Electron bundles its own Node/V8, a
native addon has to be rebuilt against that exact ABI, and that's at best an extra packaging step
and at worst blocked outright in a given build environment. pocket-db is plain JavaScript with no
build step, and its API is synchronous, so nothing above `db.js` has to be async to use it.

- **`repos`** — one document per repository, with a unique index on `path` (the absolute path is
  the identity; the store's own `_id` never leaves this file). Holds `relativePath`, `name`,
  `priority` (`pinned` | `normal` | `low`), `archived` (boolean), `notes`, `namespace`,
  `trackedPaths` (array), `uncheckedRemotes` (array),
  `pathStacks` (object, path -> stack label), `lastSeen`/`createdAt` (epoch seconds),
  `actionOverrides` (any action name, custom ones included) and `trustedConfigHash` (the approved
  version of the repo's `.repocafe.json` actions — see docs/actions.md). When a repo has a valid
  `.repocafe.json`, its `paths`/`actions` take precedence over `trackedPaths`/`pathStacks`/
  `actionOverrides` here, section by section.
- **Priorities from before the pinned/normal/low split** (critical, high, medium, low, and an
  `archived` *priority*) are translated on read by `readPriority()`/`readArchived()`: critical and
  high → pinned, medium → normal, the old archived priority → normal + `archived: true`. Nothing is
  rewritten in bulk; the next save of that repo stores the new values (and keeps it archived).
- **`actionOverrides`** is nested inside the repo's own document — `{ test: [...], build: [...] }`,
  each an array of `{ name, cwd, command }` steps. It's one-to-one with a repo and always read
  with it, so nesting keeps a repo's whole state in one atomic write. An action whose key is
  absent has no override; an empty array means the user explicitly cleared one, and the two
  resolve differently (see `docs/actions.md`). Anything stored that isn't an array reads as
  "not set" rather than reaching the session engine.

Reads go through `toRepoRow()`, which lists every field explicitly and repairs surprises:
`readStringArray`/`readStringMap` fall back to `['/']`, `[]` and `{}` for a field whose shape is
wrong, so a hand-edited or half-written document degrades instead of crashing a scan.

**The store is an append-only log.** Every write appends, and opening replays the log to rebuild
state — so the file grows with use, and so does the time to open it. Each scan refreshes
`lastSeen` on every repo, which makes that growth steady rather than occasional: measured on 200
repos, 30 scans grow the file to 2.1 MB and the open to ~28 ms. `compactDb()` reclaims the dead
records in one pass (~28 ms, back down to 68 KB, open back to ~1 ms) and the app calls it once at
startup — see the comment in `electron/main.js` for why that helps the *next* launch rather than
the current one.

There are no schema migrations. Documents gain fields as the app does, `toRepoRow()` supplies a
default for anything a stored document doesn't have yet, and nothing is rewritten on upgrade.

## No path encoding

A repo's identity is just its absolute filesystem path, passed as a plain IPC argument (e.g.
`ipcRenderer.invoke('repos:patch', repoPath, body)`). There's no URL to fit it into, so there's
nothing to encode: no path codec exists on either side, and a path with spaces, accents or a `#`
in it needs no special handling anywhere.

## Config file (`~/.repocafe/config.json`)

Created on first run with defaults (`electron/config.js`). Read once at startup, then kept in
memory: app code reads it through `getConfig()`, never by re-reading the file. The Settings screen
writes it through `settings:save` → `validateSettingsPatch()` (`electron/lib/settings-validation.js`)
→ `saveConfig()`, which merges the patch into what's on disk (unknown keys are kept), writes a temp
file and renames it over the original, and updates the in-memory value — so a save applies
immediately. Editing the file by hand still needs a restart.

The directory holding it (config + `db.pdb`) is `~/.repocafe` unless `REPOCAFE_HOME` says
otherwise. That override is what lets the test suite run against a throwaway database instead of
the developer's own (`test/helpers/tmp-home.js`); `electron/config.js` reads it once at import
time, which is why tests have to set it before importing anything that pulls in `config.js`.

| Key | Meaning |
|---|---|
| `scanRoots` | Directories scanned for git repos (default `["~/code"]`). A legacy single `scanRoot` is read as a one-item list and dropped from the file at the next save |
| `openWith` | `{ editor, terminal, files }` command lines for the "open in…" buttons (see below) |
| `portals` | Remote host → web URL templates, with an optional favicon (see below) |
| `activityAuthors` | Extra author identities the activity journal counts as you (Settings) |
| `stackDefaults.test` / `.build` | Stack -> default command, used when a repo has no override (see `docs/actions.md`'s resolution chain) |
| `ignoredFolders` | Directory names never descended into while scanning (default includes `node_modules`, `.git`, `dist`) |
| `terminal.ringBufferLines` | Per-step output line cap for sessions (default 10000) |

A partially-filled `config.json` is fine — `mergeWithDefaults()` lays it over the defaults,
`stackDefaults` and `openWith` one level deeper so overriding just `stackDefaults.build.node`
doesn't drop every other stack's default. `portals`, when present, replaces the built-in list
outright (so deleting GitHub from it sticks).

## Several scan roots

Each root is walked in order; a repo found under two overlapping roots is reported once, under the
first. Every repo carries the `root` it came from and a `relativePath` relative to that root — the
sidebar's **Folders** section filters on `root`. A missing root just contributes nothing.

## Opening a repo elsewhere (`electron/lib/openers.js`, `electron/ipc/settings.js`)

`open:repo(repoPath, target)` with `target` ∈ `editor | terminal | files`. The handler checks the
path is a repo the database knows, takes the command line from `config.openWith[target]`, splits it
shell-style (`splitCommand`, quotes but no expansion), substitutes `{path}` inside each argument and
spawns it detached, **without a shell** (except on Windows, where `.cmd` shims need one and each
argument is quoted). An empty `files` command falls back to `shell.openPath()`. On macOS/Linux the
spawned process gets the Homebrew / `~/.local/bin` directories appended to `PATH`, since an app
started from the Finder doesn't inherit the shell's.

## Git portals (`electron/lib/portals.js`)

`parseRemoteUrl()` understands `https://`, `ssh://`, `git://` and scp-like `host:owner/repo`
remotes, and returns `{ host, path }` (local paths and `file://` return null). `findPortal()`
picks the first portal whose `host` matches exactly or by `*.domain` wildcard; `fillWebUrl()` fills
`{host}`, `{path}`, `{owner}`, `{repo}` (each path segment percent-encoded) and rejects anything
that isn't http(s). The scanner itself knows nothing about portals: `ipc/repos.js` decorates every
remote it sends to the renderer with `host`, `webUrl` and `portalId`, and re-decorates the cache in
place when only the portals change. `open:remote(repoPath, remoteName)` recomputes the URL from
`git remote get-url` in the main process before calling `shell.openExternal()`, so the renderer
never supplies a URL to open.

Favicons (`electron/lib/favicon.js`) are fetched only from the Settings screen's **Fetch icon**
button: `/favicon.ico` first, then the `<link rel="icon">` tags of the homepage, https only,
200 KB cap, and the bytes are sniffed — not the Content-Type — before being stored as a `data:`
URL in the portal entry. The renderer's CSP (`img-src 'self' data:`) needs no change for that.

## Known dead code

None currently known.
