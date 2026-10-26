// A throwaway ~/.repocafe for tests that touch config or the database.
//
// electron/config.js reads REPOCAFE_HOME once, at import time, and electron/lib/db.js keeps a
// module-level connection — so a test that needs its own state has to set the env var *before*
// importing either module, with a dynamic `await import(...)`:
//
//   const home = createTempHome();                     // sets process.env.REPOCAFE_HOME
//   const db = await import('../../electron/lib/db.js');
//
// `node --test` runs every test file in its own process, so one temp home per file is enough and
// files can't leak state into each other.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Creates an empty temp directory and points REPOCAFE_HOME at it. Returns the path. */
export function createTempHome() {
  const dir = mkdtempSync(path.join(tmpdir(), 'repocafe-test-'));
  process.env.REPOCAFE_HOME = dir;
  return dir;
}

/** Deletes a temp home. Safe to call twice, and on a directory that's already gone. */
export function removeTempHome(dir) {
  if (dir) rmSync(dir, { recursive: true, force: true });
}
