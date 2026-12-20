# Actions & sessions — design

Status: implemented. push/fetch's remote fan-out, the resolution chain, the rail-nav step-list
editor in the repo edit modal, and the full session engine (spawn, ring buffers, live streaming,
stop/restart, the global one-session rule, and the terminal panel UI) are all in place. This doc
stays as the reference for why it's shaped the way it is.

## Why this exists

Today every repo shows the same four buttons because the UI just lists whatever keys exist in
the global `config.json` actions object, regardless of whether a given repo actually has that
script. `fetch` fans out over every checked remote; `push` doesn't, even though it's the natural
mirror of fetch. There's no way to express "this build has three steps that must run in order"
or "start this repo" without stretching the existing run-once-and-capture-the-output model past
what it was built for.

This doc defines a model that covers all six actions with one execution engine, and adds the new
"session" concept `start` needs without turning it into a second, unrelated feature.

## The six actions

| Action | Kind | Command source | Order | Lifetime |
|---|---|---|---|---|
| `push` | built-in | none — RepoCafé runs `git push` per checked remote | — | finite (seconds) |
| `fetch` | built-in | none — RepoCafé runs `git fetch` per checked remote | — | finite (seconds) |
| `test` | configurable | step list, stack-defaulted | serial | finite |
| `build` | configurable | step list, stack-defaulted | serial | finite |
| `deploy` | configurable | step list, repo-only | serial | finite |
| `start` | configurable | step list, repo-only | parallel | long-running, until stopped |

`push` and `fetch` are unchanged in spirit from what exists now, except `push` gains the same
per-checked-remote fan-out `fetch` already has — that inconsistency was the first thing worth
fixing regardless of anything else here.

`test`, `build`, `deploy`, and `start` all become **step lists** instead of single command
strings: `[{ name, cwd, command }]`. A simple repo's build is just a one-element list, so nothing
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

This also opens a natural follow-up for later (not v1): when a repo has multiple tracked paths,
the edit modal could pre-populate a build/test step per path from that path's stack default,
the same way `pathStacks` placeholders work today — giving the user something to prune/edit
rather than a blank list. Worth doing once the core engine exists, not before.

## Execution model

**Transient actions** (`push`, `fetch`) keep a simple request/response shape — invoke the IPC
handler, wait, get exit code + stdout/stderr back, show it in the existing `ActionsMenu` dropdown.
No streaming needed for something that finishes in a few seconds.

**Session actions** (`test`, `build`, `deploy`, `start`) run through a session: the main process
spawns each step's process and pushes its output live to every open window as IPC events
(`session:status`, `session:line` — see `electron/ipc/sessions.js`); the renderer just listens.

Concurrency rule: **one active session, full stop** — across the entire app, regardless of
repo. Not per-repo, not per-action. This is a single-user local tool, not a CI matrix — one
machine's CPU, RAM, and often the same ports are shared by everything RepoCafé spawns, no matter
which repo it belongs to, so a per-repo limit wouldn't actually protect against contention, it'd
just allow several unrelated dev-server stacks to slow each other down at once. Global also keeps
the "is something running" question binary instead of a count you have to interpret, and means
there's exactly one place to look, one thing to stop. If two independent dev environments
genuinely need to run at once, that's what a plain terminal outside RepoCafé is for — the tool
doesn't have to be the only way to run something.

Starting a second session action while one is already running (any repo, any action) is refused
with a warning and a one-click way to reveal the panel — there's no ambiguity about which session
it means, since there's only ever one. This rule only gates session actions; `push`/`fetch` stay
outside it entirely and can run for any repo at any time, since they're quick, transient, and
don't hold a session slot.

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
kill by default. If that turns out to be annoying in practice (e.g. the shared lib's watcher
dying should probably take frontend/backend down with it) that's a per-session opt-in for later,
not a v1 default.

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
ordinary `ipcRenderer.invoke()` calls the other direction. No need for a real pseudo-terminal
(`node-pty`). If that scope ever changes, it's a bigger change than it sounds like (native module,
platform-specific quirks), so worth keeping tail-only as a deliberate boundary rather than
something that creeps in later.

Going over IPC rather than a network transport also removes a whole class of problem: there's no
reconnect-detection anywhere, because IPC listeners don't drop and reconnect the way a network
connection does — the renderer either exists or it doesn't. The only case left is a full renderer
reload, which just re-runs `connect()` from scratch, already handled by a fresh
`session:getReplay` call before it subscribes.

ANSI color rendering on the client side is a good candidate for `xterm.js` — it's the de facto
standard for this (VS Code uses it), handles ANSI/VT100 sequences correctly, and works fine in a
read-only/no-input mode by simply not wiring up its input handler.

## Terminal panel UI

Right-docked, full viewport height. Resizable width via a drag handle on its left edge, from a
sane minimum up to ~80% of the screen — "slide-out" doesn't have to mean narrow.

With only one session possible at a time, the panel has no outer tab strip for repos — it holds
exactly one session's content: a header (repo name, action, status — running / finished / crashed
— plus Stop and, for `start`, per-step Restart), and that session's steps underneath. A finished
session's output just sits there until either explicitly closed or overwritten by the next
session starting; a finished (non-running) session doesn't count against the concurrency rule
above, only a live process tree does.

Two view modes for a session's steps, user-togglable (not a fixed decision): **tabs** (one step
visible at a time) or **split** (all of the session's steps visible at once, stacked or tiled).
Split is the more useful default for `start` groups you specifically want to watch together
(shared + backend + frontend); tabs suit a session with many steps or a narrower panel. Offer
both, remember the user's last choice.

Some always-visible indicator belongs outside the panel too — in the sidebar, near "Scan now" —
so collapsing the panel doesn't make it easy to forget something is running. With a single global
session this is just a light/status pill (idle vs. "RepoName — build running"), not a count.

## Non-goals (v1)

Explicitly out of scope for the first pass, so they don't creep in by accident:

- stdin / typing into a running process
- dependency ordering between `start` steps (e.g. "wait for shared's first build before starting
  backend") — steps launch together, full stop
- health checks / port detection / readiness probes
- persisted history of past sessions once closed

## Open questions

None outstanding for v1. The step-list editor lives in the repo edit modal, on its own rail item
per action (About / Tracked Paths & Stack / Remotes / Test / Build / Deploy / Start) — resolved in
favor of that over a flat two-column form once the modal had enough sections to need one. ANSI
color rendering (`xterm.js`) is still just the "nice to have" it always was — the terminal panel
renders plain monospace text today, not colored escape sequences.
