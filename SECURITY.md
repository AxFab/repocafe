# Security

RepoCafé runs shell commands on your machine, on purpose. That's the whole feature. This document
is about where those commands come from, what the app deliberately can't do, and how to tell me if
you find a hole in that.

## Supported versions

Only the latest release. RepoCafé is pre-1.0 and maintained by one person — there are no
maintenance branches, and a fix ships in the next release rather than as a backport.

## What the app can do

- **Read** every git repository under your configured scan folders, and run read-only git commands in
  them (`status`, `branch`, `remote`, `describe`, `rev-list`, `log`).
- **Write**, over the network, only when you click: `git fetch`, `git push` and `git pull
  --ff-only` against the remotes that repo already has configured. These never prompt: no
  password, passphrase or host-key question is ever shown or answered by the app, and an
  unknown SSH host key fails instead of being accepted (`BatchMode=yes`). Your existing
  credential helper and ssh-agent are used as they are.
- **Spawn arbitrary shell commands** for the `test`, `build`, `deploy` and `start` actions, in a
  repo's own directory, with your user's privileges.
- **Launch the editor, terminal and file manager you configured** on a repo's folder (Settings →
  Open with). These commands come from `config.json` only and run without a shell: the repo path is
  passed as a single argument, never interpolated into a command line. The renderer can only ask
  to open a repo the database already knows, with one of three fixed targets.
- **Open a remote's web page** in your default browser, built from the portal templates in
  Settings. Only `http(s)` URLs are opened, and the URL is computed in the main process from
  `git remote get-url`, not taken from the UI.
- **Store** per-repo metadata in `~/.repocafe/db.pdb` and its settings in
  `~/.repocafe/config.json`.
- **Delete build folders**, only when you click Free in the Disk view and confirm: folders whose
  name matches the repo's stack (node_modules, target, bin/obj, dist…), that git ignores, that hold
  no tracked file and aren't symlinks — all re-checked right before deleting, and refused while a
  session runs in that repo. They're deleted permanently, not moved to the Trash.
- **Watch** each repo's `.git` directory for changes (read-only), to refresh its row.

## What it can't do

- **No network of its own.** The app makes no HTTP requests in the background, has no telemetry,
  no crash reporting, no auto-update, and no account. The only things that touch the network are
  `git fetch`/`git push`, whatever command you configured, and one explicit exception: the
  **Fetch icon** button in Settings downloads a git portal's favicon (https only, size-capped,
  checked to actually be an image) and stores it in `config.json`. It never runs unless you click
  it. Fonts and every other asset are bundled — enforced by a
  Content Security Policy with `default-src 'none'`, not just by intent (see
  `frontend/index.html`).
- **No HTTP server, no open port.** The UI talks to the backend over Electron IPC. There is nothing
  listening for another process — or another machine — to connect to.
- **No unrestricted bridge to Node.** The renderer runs with `contextIsolation: true`,
  `nodeIntegration: false` and `sandbox: true`. Its entire access to the system is the fixed list
  of named methods in `electron/preload.cjs` — no raw `ipcRenderer`, no `fs`, no `child_process`.
  It also can't navigate anywhere, open a window, or attach a `<webview>` (see `hardenContents()`
  in `electron/main.js`), and every browser permission request is denied.

## Where the commands come from

This is the part worth being precise about, because it's what a malicious repository would try to
exploit.

**A scanned repository cannot run a command you haven't approved.** Action commands come from
three places:

- the `stackDefaults` table in your `~/.repocafe/config.json`;
- the per-repo steps you typed into the app's edit modal, stored in `~/.repocafe/db.pdb`;
- the repository's own **`.repocafe.json`**, if it has one — that's the point of the file: steps
  versioned with the repo and shared between machines.

The third one *is* repository content, so it's gated. A command that comes from `.repocafe.json`
never runs until you've approved it: the first click shows every command the file defines, and
nothing runs unless you confirm. The approval is pinned to a SHA-256 of the file's `actions`
section — a pull, a branch switch or an edit that changes any command, name or directory makes
the file unapproved again, and the next run asks again. The approval call itself carries the hash
you were shown, and is refused if the file changed in between. A `.repocafe.json` that RepoCafé
wrote for you (the "save in the repo" option of the edit modal) is approved as it's written, since
the commands in it are the ones you just typed. An invalid file is ignored entirely.

Apart from that file, nothing in a repo's contents — no `package.json` field, no makefile, no
branch or file name — is ever read as a command to execute, and repository paths are passed to git
as arguments (`execFile`, no shell), never interpolated into a command string. Scanning a hostile
repository doesn't run any of its code: scanning reads `.repocafe.json`, it never executes it.

Three consequences follow, and all three are by design:

1. **Detection picks the command, but you wrote the command.** A `package.json` in a directory
   makes RepoCafé label it the `node` stack, which selects your `stackDefaults.test.node` — by
   default `npm test`. So a repo's contents can influence *which* of your commands runs.
2. **Your command then runs that repo's code.** `npm test` executes the test script from that
   repo's `package.json`; `make` runs its makefile. Clicking **test** on a repository you don't
   trust is exactly as dangerous as running `npm test` in it yourself in a terminal — no more, no
   less. RepoCafé adds a button, not a sandbox. Don't point a scan folder at a directory where you
   drop other people's code unreviewed.
3. **git runs its own hooks and config, as it always does.** A repository's `.git` directory can
   make git itself execute programs — a `pre-push` hook on push, or settings like `core.fsmonitor`
   on a status read. That's git's behavior in any terminal, and RepoCafé neither adds to it nor
   can take it away: the app just calls git. It's the reason a repo you didn't clone yourself
   deserves a look at its `.git/config` and `.git/hooks/` before you use it — with or without
   this app.

Everything the app runs is spawned with your own privileges: no elevation, no `sudo` prompt, and
nothing is ever run automatically on startup or on scan — only when you click an action.

For the mechanics (how a step list is resolved, how processes are spawned and killed) see
`docs/actions.md`; for the scanner and the data model, `docs/architecture.md`.

## Reporting a vulnerability

**Please don't open a public issue for a security problem.** Use either:

- GitHub's private reporting: the **Security** tab of the repository → *Report a vulnerability*.
- Email: **fabien.bavent@gmail.com**, with `RepoCafé security` in the subject.

Include what you need to make the problem reproducible: the version, your platform, what you did,
what happened, and what you expected. A proof of concept helps; a patch is welcome but never
required.

What to expect: I'm one person doing this alongside client work. I'll acknowledge a report within
a week, tell you whether I consider it in scope and what I intend to do, and keep you posted while
it's open. If it's a real issue I'll credit you in the release notes unless you'd rather I didn't.
No bug bounty — there's no money in this project.

### In scope

- Anything that lets a **repository's contents** cause code to run: the scanner, stack detection,
  tracked-path handling, tag/status parsing.
- Anything that escapes the renderer's sandbox or widens the `preload.cjs` bridge beyond its
  named methods.
- Path traversal or injection through the `repos:patch` validation (`electron/lib/patch-validation.js`).
- Anything that makes the app reach the network on its own, or leak local data off the machine.
- A supply-chain problem in what's actually shipped: the runtime dependency tree is deliberately
  tiny — Vue in the renderer, `@axfab/pocket-db` in the main process, and Electron itself — so a
  real finding there matters.

### Out of scope

- "The app runs shell commands you configured" — that's the feature, see above.
- Anything requiring an attacker who already has your user account, your shell, or write access to
  `~/.repocafe`. At that point they don't need RepoCafé.
- Unsigned macOS and Windows builds, and the Gatekeeper/SmartScreen warnings that come with them.
  It's a known limitation of shipping without paid certificates, documented in the README.
- Vulnerabilities in the commands you point the app at, or in the repositories you scan.
