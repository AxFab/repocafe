# Tests

No test framework, no dependency to install: everything here runs on Node's built-in test runner
(`node:test`) and `node:assert` — the same taste for using what's already there that picked a
database with no native addon behind it.

```bash
npm test              # run everything
npm run test:watch    # re-run on change
npm run test:coverage # same, plus a coverage table and coverage/lcov.info
```

Requires Node 22 or newer (the runner's glob patterns and its coverage reporters). The app
itself runs on Node 18+.

## Layout

```
test/
├── helpers/       Shared fixtures — not test files themselves
│   ├── tmp-home.js    a throwaway REPOCAFE_HOME (config + database) per test file
│   └── git-fixture.js builds real git repos in a temp dir
├── unit/          Pure-ish logic: one file per module under electron/lib
└── integration/   Exercises git and the real store, end to end
```

Anything matching `test/**/*.test.js` is picked up. `node --test` runs each *file* in its own
process, so module-level state (the cache entry, the database connection) can't leak between
files — but it does leak between tests inside one file, which is why the cache tests reset it in
`beforeEach`.

## Conventions

- **A test name is a sentence about behavior**, not a restatement of the function name:
  "path traversal is rejected", not "normalizeSubpath works".
- **Test through the exported API.** Private helpers (`normalizeSubpath`, `computePathStatuses`)
  are covered via the exports that use them, so refactoring internals doesn't break the suite.
- **Don't mock git or the database.** Both are the thing being trusted; a mock would only assert
  that the mock behaves like the mock. `helpers/git-fixture.js` creates real repositories, and the
  database tests run against a real store file in a temp directory.
- **Nothing touches the real `~/.repocafe`.** A test that needs config or the database calls
  `createTempHome()` *before* importing the module under test — `electron/config.js` reads
  `REPOCAFE_HOME` once, at import time, so those imports have to be dynamic:

  ```js
  const home = createTempHome();
  const db = await import('../../electron/lib/db.js');
  after(() => removeTempHome(home));
  ```

- **Skip, don't fail, on a missing external tool.** The integration tests pass
  `{ skip }` when `git` isn't on PATH.

## What isn't covered yet

Deliberate gaps, in rough priority order — good first contributions:

- `electron/lib/session-manager.js` — spawning, live line streaming, the output ring buffer,
  stop/restart. Needs a fixture that spawns something harmless and chatty (`node -e` printing
  lines) rather than a real build.
- `electron/lib/git-scanner.js`'s remote fan-out (`fetchRemotesAndRefresh`,
  `pushRemotesAndRefresh`) — doable offline against a bare repo used as a local remote, which is
  also the only way to cover the ahead/behind counts.
- `electron/ipc/*` — the handlers are thin, but nothing pins their response shapes down today.
  Requires stubbing `ipcMain`.
- The Vue components. There's no renderer test setup at all; adding one means adding real
  dependencies (a DOM environment), so it's a conscious "not yet" rather than an oversight.
