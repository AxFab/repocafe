<p align="center">
  <img src="frontend/public/icone.svg" alt="RepoCafé" width="96" height="96" />
</p>

<h1 align="center">RepoCafé</h1>

<p align="center">
  A local dashboard for every git repo on your machine.
</p>

RepoCafé scans a folder for git repositories and shows, per repo: dirty/clean status broken down
per tracked path, ahead/behind counts per remote, how far behind the last tag you are, and
one-click push, fetch, test, build, deploy, and start — the last four streaming live output into a
terminal panel, the same way you'd watch them in a real terminal. It's a single-user, local-only
desktop app: no accounts, no server, no network calls beyond `git` itself, no data leaves your
machine.

## Requirements

- Node.js 22.5 or newer (needed for `node:sqlite`, used for local persistence)
- `git` on your `PATH`

No native module rebuild step, no C/C++ toolchain — persistence uses Node's built-in `node:sqlite`
rather than a native addon, specifically so it works out of the box inside Electron's bundled
runtime with nothing to compile.

## Quickstart

RepoCafé is an Electron app: one process, no separate server to run.

**1. Install dependencies:**

```bash
npm install
cd frontend && npm install && cd ..
```

**2. Run it in development** (Vite dev server + Electron, with hot reload):

```bash
cd frontend && npm run dev    # terminal 1 — http://localhost:5173
npm run dev                   # terminal 2 — launches the Electron window
```

On first run this creates `~/.repocafe/config.json` and `~/.repocafe/db.sqlite`. Open
`~/.repocafe/config.json` and set `scanRoot` to the folder you want scanned (defaults to
`~/code`), then restart the app — config is only read at startup. Click **Scan now** once the
window opens.

**Running without the dev server** (built frontend, single process):

```bash
npm run build   # builds frontend/dist
npm start
```

Neither package is published to npm — everything here is a local-only workspace, installed
straight from this repo.

## Packaging (build a real app you can double-click)

```bash
npm run dist:mac     # -> dist-electron/RepoCafé-<version>-arm64.dmg (+ a .zip)
npm run dist:win     # -> dist-electron/RepoCafé Setup <version>.exe
npm run dist:linux   # -> dist-electron/RepoCafé-<version>.AppImage
npm run dist         # builds for whatever platform you're running this on
```

Each of these builds the frontend first, then runs [electron-builder](https://www.electron.build/)
to produce a distributable, self-contained app — no Node, no `npm install`, nothing else needed on
the machine that runs it. Build on the platform you're targeting: `dist:mac` needs to run on macOS
(it shells out to `sips`, a macOS-only tool, for the `.dmg` — the `.zip` target works cross-platform,
but the installer doesn't).

The macOS build is unsigned (no Apple Developer account involved) — the first time you open it,
right-click the app and choose **Open** rather than double-clicking, or Gatekeeper will refuse it
outright with no "Open anyway" option. After that first launch it opens normally. App icon and
per-platform build settings live in `build/` and the `"build"` key of `package.json`.

## Configuration

Everything lives in `~/.repocafe/config.json`, created with defaults on first run:

| Key | Meaning | Default |
|---|---|---|
| `scanRoot` | Folder scanned for git repos | `~/code` |
| `cacheTTL` | Seconds the repo list is cached in memory | `300` |
| `ignoredFolders` | Directory names never descended into | `["node_modules", ".git", "dist"]` |
| `stackDefaults.test` / `.build` | Default command per detected stack (node/python/go/rust/Java/C/C#), used when a repo has no override | see `electron/config.js` |
| `terminal.ringBufferLines` | Output lines kept per session step before older ones drop | `10000` |

Per-repo overrides (priority, notes, namespace, which paths to track, which remotes count toward
"needs push", and custom test/build/deploy/start commands) are set from the app itself, via each
repo's edit modal — they persist to the local SQLite database, not to `config.json`.

## Project structure

```
repocafe/
├── electron/   Main process — window lifecycle, IPC handlers, git/session/persistence logic
│               (scans scanRoot, runs git, persists metadata in SQLite, runs test/build/deploy/
│               start as live-streamed sessions). No HTTP server — the renderer talks to this
│               over Electron IPC only.
├── frontend/   Vue 3 + Vite UI (the renderer process)
├── build/      Packaging assets (app icon in .icns/.ico/.png) — see "Packaging" above
└── docs/       Design docs — read before touching actions/sessions or the scanning/data model
```

## Learn more

- `CLAUDE.md` — orientation for working in this codebase (structure, conventions, gotchas)
- `docs/actions.md` — the six-action model and the session engine (spawn, live streaming, stop/
  restart, the terminal panel)
- `docs/architecture.md` — repo scanning, the tracked-path/stack model, the database schema, and
  the config file
