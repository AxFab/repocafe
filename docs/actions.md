# Actions & sessions — design

How actions are modelled and run: the built-in git actions, step lists and where they come from,
the session engine, and the terminal panel. One execution engine covers every configurable action;
`start` differs only by a mode flag.

## The six actions

| Action | Kind | Command source | Order | Lifetime |
|---|---|---|---|---|
| `push` | built-in | none — RepoCafé runs `git push` per checked remote | — | finite (seconds) |
| `fetch` | built-in | none — RepoCafé runs `git fetch` per checked remote | — | finite (seconds) |
| `test` | configurable | step list, stack-defaulted | serial | finite |
| `build` | configurable | step list, stack-defaulted | serial | finite |
| `deploy` | configurable | step list, repo-only | serial | finite |
| `start` | configurable | step list, repo-only | parallel | long-running, until stopped |

`push` and `fetch` both fan out over every checked remote.

`test`, `build`, `deploy`, and `start` are **step lists** rather than single command strings: `[{ name, cwd, command }]`. A simple repo's build is just a one-element list, so nothing
gets more complicated for the common case — but a monorepo can express "build shared, then
backend, then frontend" or "run frontend dev and backend dev together" with the same shape. The
only thing that differs between them is how the engine runs that list:

- `test` / `build` / `deploy` run their steps **serially, fail-fast** — stop at the first
  non-zero exit — and the run is finite: it's done when the last step finishes or a step fails.
- `start` runs its steps **in parallel** and never stops on its own — dev servers don't exit,
  they get told to stop.

This is one execution engine with a mode flag, one terminal-panel UI, one log/ring-buffer
mechanism — not two separate systems.

## Custom actions

(Built-ins: `push`, `fetch` and `pull` — fast-forward only, see docs/architecture.md — plus
`fast-forward`, the no-network pull the bulk **Pull** uses. All four names are reserved.)

Besides test/build/deploy/start, a repo can define any action it needs — `pack`, `bench`, `lint`,
`e2e`… — from the edit modal (**+ New action**) or its `.repocafe.json`. A name is lowercase
letters, digits and dashes, starting with a letter, 24 characters max (`isValidActionName()` in
`electron/lib/patch-validation.js`); `push`, `fetch`, `pull` and `fast-forward` are reserved; 20 actions per repo at most.
Custom actions run serially, fail-fast, like test/build/deploy — only `start` is parallel
(`actionMode()` in `electron/lib/actions.js`). They never have a stack default. The menu lists the
built-ins first, then custom actions in the order the file, then the database, defines them.

## Resolving a step list

Same override chain the app already uses for stack labels, applied here to command lists, first
match wins:

1. **The repo's `.repocafe.json`**, if it defines this action (see below).
2. **Local override** (the database), if set — replaces the resolved list outright, no partial
   merging.
3. **Stack default**, otherwise — one step per tracked path, using that path's stack's default
   command for the action (from a `test`/`build` default table, keyed by stack). A path whose
   stack has no configured default simply contributes no step; it isn't an error.
4. **Nothing** — if no override and no path resolves a default step, the action is absent for
   that repo. Absent means hidden, not "run nothing and report success."

Every repo payload carries `actions` (resolved), `actionOverrides` (raw: the file's list over the
database's — what the modal edits) and `actionSources` (`repo` | `local` | `default` | null per
action — the menu tags `repo` ones).

## `.repocafe.json` — steps versioned in the repo

```json
{
  "paths":   { "/": null, "/web": "node" },
  "actions": {
    "test":  "npm test",
    "build": ["make", { "name": "front", "cwd": "/web", "command": "npm run build" }],
    "pack":  "npm pack"
  }
}
```

`paths` maps each tracked path to a stack label (null = auto-detect; a plain list of paths works
too). `actions` maps an action name to a command, a list of steps (strings or `{ name, cwd,
command }`), or `{ "steps": [...] }`. Both sections are optional and independent: a section the
file doesn't have falls back to the database. Any other top-level key is left untouched. The file
goes through the same `validateRepoPatch()` as the modal, so it has the same limits; an invalid
file is reported on the repo's row and ignored as a whole (`electron/lib/repo-config.js`).

Writing: the edit modal's footer checkbox **Save paths & actions in the repo** writes the file the
first time; once it exists, the modal always saves paths and actions there (the full picture —
saving one section never drops the other) and clears the database copies of the actions, which
would only be shadowed. Priority, notes, namespace and unchecked remotes stay in the database:
they're personal, not project settings. A file that doesn't parse is never overwritten.

Running a step that comes from the file requires approval — see SECURITY.md. `repos:runAction`
answers `{ needsTrust, trust: { hash, commands } }` instead of starting a session;
`TrustDialog.vue` lists the commands and calls `repos:trustConfig(repoPath, hash)`, which records
the hash in the repo's document (`trustedConfigHash`) only if the file still hashes the same.

`deploy` has no stack-default table — there's no universal "deploy" per stack — so it's always
purely the repo's own override, or absent. `start` is the same: repo-only, no stack default,
because a start sequence is inherently project-specific.

## Execution model

**Transient actions** (`push`, `fetch`, `pull`) have a simple request/response shape — invoke the
IPC handler, wait, get exit code + stdout/stderr back, show it in the `ActionsMenu` dropdown.
No streaming needed for something that finishes in a few seconds.

**Session actions** (`test`, `build`, `deploy`, `start`) run through a session: the main process
spawns each step's process and pushes its output live to every open window as IPC events
(`session:status`, `session:line` — see `electron/ipc/sessions.js`); the renderer just listens.

Concurrency rule: **one running session per repo**, any number across repos. The common case
it serves: the front of one project and the API of another, running side by side. Within a repo
one is the limit — two actions sharing a working tree, a port and a node_modules would step
on each other, and "which test run is this" would stop being obvious.

Starting an action in a repo that already has a session running is refused with a message naming
it, and the refusal carries that session so the UI can reveal it. Starting one in a repo whose
session has finished replaces that session (`session:removed` goes out for the old one). This rule
only gates session actions; `push`/`fetch`/`pull` stay outside it, and can run anytime. Step ids
are unique across sessions, so restarting a step needs no session id; stop and close take one.

Sessions are main-process-owned, not window-owned. Reloading the window or navigating to another
repo does not stop anything — that's the whole point, it's how you leave a dev environment
running while you go look at something else. A session only stops when: a serial run
finishes/fails on its own, a `start` sub-process exits on its own, or someone clicks Stop. Only an
actual app quit kills session processes (`electron/main.js`'s `before-quit` handler calls
`killAllSessionProcesses()`) — matching "no history" below — so restarting RepoCafé doesn't leave
orphaned dev servers holding ports open.

**Killing a step means killing its whole process tree**, not just the immediate child. `npm run
dev` usually spawns a further child (vite, nodemon, ...); killing only the wrapper leaves the
real server running with the port still held. Needs an explicit process-group kill, not a plain
`child.kill()`.

**Restart** applies to an individual sub-process within a `start` session (stop that one step's
tree, respawn the same command/cwd) — not to serial build/test steps, where you'd just re-run
the whole action instead of resuming from one step out of order. Restarting a step appends a
divider line to its ring buffer rather than clearing it, so there's a little continuity for why
the log jumped.

A sub-process that crashes on its own (non-zero exit while siblings are still running) is flagged
in its tab as crashed, distinctly from a deliberate stop. Siblings keep running — no cascading
kill.

## Log capture

Each step gets its own ring buffer, capped at a configurable number of lines — default 10,000,
overridable in `config.json` (something like `terminal.ringBufferLines`). Lines are stored raw,
ANSI escape sequences included, so color survives. A client attaching or reattaching to a session
gets the current buffer replayed once, then live output after that. No persistence beyond the
buffer — once a session is stopped and closed, that's it, matching "no history for closed
sessions."

## Transport

No stdin, by agreement — tail-only, no fancy interaction with the running process. That keeps
the main process to plain piped `stdout`/`stderr`, pushed one-directionally to the renderer as IPC
events (`session:status`, `session:line` — `electron/ipc/sessions.js`); stop/restart/close are
ordinary `ipcRenderer.invoke()` calls the other direction. No pseudo-terminal (`node-pty`): adding
stdin would mean a native module and platform quirks, so tail-only is a deliberate boundary.

IPC listeners don't drop the way a network connection does, so there is no reconnect logic. A
reloaded renderer re-runs `connect()`, which calls `session:getReplay` before it subscribes.

The panel renders plain monospace text; ANSI escape sequences are not interpreted.

## Terminal panel UI

Right-docked, full viewport height. Resizable width via a drag handle on its left edge, from a
sane minimum up to ~80% of the screen — "slide-out" doesn't have to mean narrow.

With several sessions open, the panel shows a tab per session (repo + action, with a status dot)
above the shown session; each repo row also gets a **▶ action** chip that brings its running
session up, and the sidebar pill counts them ("1 of 2 sessions running"). The shown session has a header (repo name, action, status — running / finished / crashed
— plus Stop and, for `start`, per-step Restart), and that session's steps underneath. A finished
session's output just sits there until either explicitly closed or overwritten by the next
session starting; a finished (non-running) session doesn't count against the concurrency rule
above, only a live process tree does.

Two view modes for a session's steps, user-togglable (not a fixed decision): **tabs** (one step
visible at a time) or **split** (all of the session's steps visible at once, stacked or tiled).
Split is the more useful default for `start` groups you specifically want to watch together
(shared + backend + frontend); tabs suit a session with many steps or a narrower panel. Offer
both, remember the user's last choice.

The sidebar pill near "Scan now" stays visible when the panel is collapsed, so a running session
is never out of sight.

## Non-goals

Deliberately out of scope:

- stdin / typing into a running process
- dependency ordering between `start` steps (e.g. "wait for shared's first build before starting
  backend") — steps launch together, full stop
- health checks / port detection / readiness probes
- persisted history of past sessions once closed
