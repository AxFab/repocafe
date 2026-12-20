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
desktop app: no accounts, no server, no network calls beyond `git` itself (and update checks, if
you opt in), no data leaves your machine.

## Requirements

- Node.js 22.12 or newer (Vite and the test runner need it)
- macOS 13 or later, or 64-bit Windows/Linux (Electron 45's own minimums)
- `git` on your `PATH`

No native module rebuild step, no C/C++ toolchain, nothing to compile. Local persistence uses
[`@axfab/pocket-db`](https://www.npmjs.com/package/@axfab/pocket-db), an embedded single-file
document store written in plain JavaScript, rather than a native database addon that would have to
be rebuilt against Electron's bundled runtime on every platform.

## Quickstart

RepoCafé is an Electron app: one process, no separate server to run.

**1. Install dependencies:**

```bash
npm install
```

**2. Run it in development** (Vite dev server + Electron, with hot reload):

```bash
npm run dev
```

On first run this creates `~/.repocafe/config.json` and `~/.repocafe/db.pdb`. Open **Settings**
(bottom of the sidebar) to choose the folders to scan (`~/code` by default), your editor and
terminal, and the git portals used to open a remote's web page. Changes apply as soon as you save —
no restart. Click **Scan now** once the
window opens.

**Running without the dev server** (built frontend, single process):

```bash
npm run build   # builds frontend/dist
npm start
```

The package isn't published to npm — it's installed straight from this repo.

## Tests

```bash
npm test               # unit + integration tests
npm run test:watch     # re-run on change
npm run test:coverage  # adds a coverage table and coverage/lcov.info
```

No test framework to install: the suite runs on Node's built-in test runner (`node:test`) — the
same taste for using what's already there that picked a dependency-free database. The integration
tests build throwaway git
repositories in a temp directory and skip themselves if `git` isn't on `PATH`; nothing ever reads
or writes your real `~/.repocafe`. See `test/README.md` for the layout, the conventions, and
what's deliberately not covered yet.

CI runs the same commands plus a frontend build on every push and pull request
(`.github/workflows/ci.yml`).

## Packaging (build a real app you can double-click)

```bash
npm run dist:mac     # -> dist-electron/repocafe-<version>-arm64.dmg (+ a .zip)
npm run dist:win     # -> dist-electron/repocafe-<version>-x64.exe
npm run dist:linux   # -> dist-electron/repocafe-<version>-x64.AppImage
npm run dist         # builds for whatever platform you're running this on
```

Each of these builds the frontend first, then runs [electron-builder](https://www.electron.build/)
to produce a distributable, self-contained app — no Node, no `npm install`, nothing else needed on
the machine that runs it. Build on the platform you're targeting: `dist:mac` needs to run on macOS
(it shells out to `sips`, a macOS-only tool, for the `.dmg` — the `.zip` target works cross-platform,
but the installer doesn't).

Tagging a release (`git tag v0.1.0 && git push origin v0.1.0`) runs the same three builds on
GitHub-hosted runners and attaches the results to a draft GitHub Release — see
`.github/workflows/release.yml`.

The macOS build is ad-hoc signed (`"identity": "-"`), not signed with an Apple Developer ID, so
the first time you open it macOS says it can't verify the app. Click **Done**, then open
**System Settings › Privacy & Security** and click **Open Anyway** next to RepoCafe. After that it
opens normally. Without any signature at all, macOS would call the app "damaged" and offer no way
to open it.

The packaged app is named `RepoCafe` (no accent) on purpose: with `RepoCafé` as the bundle and
executable name, the macOS build crashed at launch before running any code. The window title still
reads "RepoCafé".

App icon and per-platform build settings live in `build/` and the `"build"` key of `package.json`.

### Updates

Packaged apps can update themselves from this repo's GitHub Releases. On first launch RepoCafé
asks whether to check automatically; downloading and restarting always wait for a click. Windows
and the Linux AppImage install the update in place; macOS (unsigned, see below) only tells you a new
version is out and links to it. Publishing the draft release created by a `v*` tag is what makes an
update visible. Details: [`docs/updates.md`](docs/updates.md).

The macOS build is unsigned (no Apple Developer account involved) — the first time you open it,
right-click the app and choose **Open** rather than double-clicking, or Gatekeeper will refuse it
outright with no "Open anyway" option. After that first launch it opens normally. App icon and
per-platform build settings live in `build/` and the `"build"` key of `package.json`.

## Using it

- **Open a repo** in your editor, terminal, file manager or on its forge with the buttons on each
  row. The web buttons show the portal's favicon once you've fetched it in Settings.
- **⌘K / Ctrl+K** opens a palette: type a few letters of a repo's name or path, then ↵ for the
  editor, ⌘↵ / Ctrl+↵ for the terminal, ⇧↵ for the file manager, ⌥↵ / Alt+↵ for the web page.
- **/** jumps to the filter box above the list (Esc clears it).
- **Priority** is pinned (always on top), normal or low (sorted last). **Archiving** a repo is a
  separate switch in its edit modal: it leaves every list, the counts and Fetch all / Pull, and
  lives in the **Archived** view — except that **At risk** still shows it if it holds work that
  exists only on this machine.
- **Needs attention** lists every repo with a dot that isn't green: changed or untracked files,
  or commits not on every checked remote (a repo with no remote included).
- **At risk** lists what exists only on this machine: uncommitted changes, local branches that
  are on no remote (not just the current one), stashes, and repos with no remote at all.
- **Fetch all** fetches every repo in the current list; **Pull** then shows which clean repos are
  behind their upstream and fast-forwards them — repos with local changes or local commits are
  listed as skipped, never merged. Each repo's menu also has **Pull (fast-forward)**, and rows
  show **↓N** when there are commits to pull.
- Every row flags what exists only on this machine (**⚑ 2 unpushed branches · 1 stash**, **no
  remote**); click it for the details.
- Rows update **live**: a commit, checkout, stage, fetch or stash anywhere shows up within a
  second, no Scan now needed (Scan now finds new repos). Coming back to the window refreshes them
  all, for edits git hasn't seen yet.
- **Several sessions at once**, one per repo — the front of one project and the API of another.
  The terminal panel gets a tab per session, and rows show **▶ start** while theirs runs.
- **Disk space** measures each repo's dependencies and build output (node_modules, target,
  bin/obj, dist… by stack) and frees them, starting with repos gone cold or archived. Only folders
  git ignores and that hold no tracked file are ever deleted — permanently, after a confirmation.
- **Activity** lists what you committed this week (or any period) across every repo and branch,
  per day, repo and namespace — and copies it as text or Markdown for a timesheet.
- RepoCafé never asks for a password: a fetch, push or pull that needs one fails at once and says
  why (**fetch failed** on the row, the reason and a fix in the report). Keep SSH keys in
  ssh-agent (macOS: `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`) or HTTPS credentials in a
  credential helper (`git config --global credential.helper osxkeychain`), and accept a new host's
  key once from a terminal.
- With more than one scan folder, the sidebar lists them under **Folders**.
- Besides test/build/deploy/start, a repo can have its own actions (`pack`, `bench`…): **+ New
  action** in its edit modal.

## Sharing a repo's settings: `.repocafe.json`

Tracked paths, stacks and action steps can live in the repo instead of on your machine — tick
**Save paths & actions in the repo** in the edit modal, or write the file yourself, then commit it:

```json
{
  "paths":   { "/": null, "/web": "node" },
  "actions": { "test": "npm test", "pack": "npm pack" }
}
```

The file wins over what's stored locally. Because its commands come from the repository, the
first run asks you to approve them, and asks again whenever they change (see `SECURITY.md`).
Format details in `docs/actions.md`.

## Configuration

Everything lives in `~/.repocafe/config.json`, created with defaults on first run (set
`REPOCAFE_HOME` to keep that state somewhere else — the test suite uses it to point at a temp
directory). The first four keys below are edited from the Settings screen; the rest are
file-only, and take effect at the next launch:

| Key | Meaning | Default |
|---|---|---|
| `scanRoots` | Folders scanned for git repos (a legacy single `scanRoot` is still read) | `["~/code"]` |
| `ignoredFolders` | Directory names never descended into | `["node_modules", ".git", "dist"]` |
| `openWith.editor` / `.terminal` / `.files` | Command lines for the "open in…" buttons; `{path}` is the repo folder. Empty `files` means the system file manager; empty `editor`/`terminal` hides the button | per platform, see `electron/config.js` |
| `activityAuthors` | Extra author identities (emails) the Activity journal counts as you, besides each repo's `user.email` | `[]` |
| `portals` | `[{ name, host, webUrl, icon }]` — a remote whose host matches `host` (`*.example.com` for subdomains, or an SSH alias) opens at `webUrl`, a template using `{path}`, `{owner}`, `{repo}`, `{host}` | GitHub, GitLab, Bitbucket, Codeberg |
| `stackDefaults.test` / `.build` | Default command per detected stack (node/python/go/rust/Java/C/C#), used when a repo has no override | see `electron/config.js` |
| `terminal.ringBufferLines` | Output lines kept per session step before older ones drop | `10000` |

Per-repo overrides (priority — pinned, normal or low —, archived, notes, namespace, which paths to track, which remotes count toward
"needs push", and custom test/build/deploy/start commands) are set from the app itself, via each
repo's edit modal — they persist to the local database (`~/.repocafe/db.pdb`), not to
`config.json`.

## Project structure

```
repocafe/
├── electron/   Main process — window lifecycle, IPC handlers, git/session/persistence logic
│               (scans the scan folders, runs git, persists metadata locally, runs test/build/deploy/
│               start as live-streamed sessions). No HTTP server — the renderer talks to this
│               over Electron IPC only.
├── frontend/   Vue 3 + Vite UI (the renderer process). src/assets/fonts/ holds the two bundled
│               webfonts — the app loads nothing from the network, including its own typography
├── test/       Unit + integration tests (node:test, no framework) — see test/README.md
├── build/      Packaging assets (app icon in .icns/.ico/.png) — see "Packaging" above
└── docs/       Design docs — read before touching actions/sessions or the scanning/data model
```

## License

[Apache License 2.0](LICENSE) — Copyright 2026 Fabien Bavent (AxFab).

You can use, modify and redistribute this, including commercially. If you ship a modified version,
Apache-2.0 asks three things of you: keep the license and the copyright notice, say which files you
changed, and pass on the contents of [`NOTICE`](NOTICE). The name "RepoCafé" isn't part of the
grant — fork it freely, just don't use the name to promote your fork.

The two bundled webfonts are under the SIL Open Font License 1.1, not Apache-2.0 — see
[`NOTICE`](NOTICE) and `frontend/src/assets/fonts/`.

## Learn more

- [`SECURITY.md`](SECURITY.md) — what the app runs and where those commands come from (short
  version: never from a scanned repo), what it deliberately can't do, and how to report a
  vulnerability
- [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — how to
  contribute, and how this space is run
- `CLAUDE.md` — orientation for working in this codebase (structure, conventions, gotchas)
- `docs/actions.md` — the six-action model and the session engine (spawn, live streaming, stop/
  restart, the terminal panel)
- `docs/architecture.md` — repo scanning, the tracked-path/stack model, the database schema, and
  the config file
