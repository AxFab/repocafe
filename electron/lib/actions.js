// Resolves a repo's session actions — test, build, deploy, start, and any custom action (pack,
// bench…) — described in docs/actions.md. push/fetch are built-in and handled directly in
// git-scanner.js — they never go through here since they have no user-provided command at all.
// Actually *running* a resolved step list is session-manager.js's job, not this file's.
import path from 'node:path';
import { getActionOverride, getActionOverrideMap } from './db.js';

// Only these two actions have a stack-keyed default table — deploy, start and custom actions are
// always purely repo-defined (there's no universal "deploy" or "pack" per stack).
const STACK_DEFAULTED_ACTIONS = ['test', 'build'];
// The built-in names, always listed first and in this order; custom actions follow.
export const ACTION_KEYS = ['test', 'build', 'deploy', 'start'];

/** `start` runs its steps together and keeps them up; everything else is serial, fail-fast. */
export function actionMode(actionKey) {
  return actionKey === 'start' ? 'parallel' : 'serial';
}

function stackDefaultSteps(actionKey, pathStatuses, stackDefaults) {
  if (!STACK_DEFAULTED_ACTIONS.includes(actionKey)) return [];
  const table = stackDefaults?.[actionKey] ?? {};
  const steps = [];
  for (const p of pathStatuses ?? []) {
    const command = table[p.stack];
    if (!command) continue;
    steps.push({ name: p.path, cwd: p.path, command });
  }
  return steps;
}

/**
 * Resolves one action's step list for a repo, first match wins (no merging between levels):
 *   1. the repo's .repocafe.json (`fileActions`), if it defines this action
 *   2. the override saved in the local database
 *   3. for test/build: one step per tracked path, from that path's *effective* stack
 *      (pathStatuses[].stack) and the stackDefaults table
 *   4. otherwise absent — [] — which the UI treats as "hidden for this repo"
 * Returns { steps, source } with source 'repo' | 'local' | 'default' | null.
 */
export function resolveAction(actionKey, { repoPath, pathStatuses, stackDefaults, fileActions }) {
  const fromFile = fileActions?.[actionKey];
  if (fromFile?.length) return { steps: fromFile, source: 'repo' };

  const override = getActionOverride(repoPath, actionKey);
  if (override?.length) return { steps: override, source: 'local' };

  const defaults = stackDefaultSteps(actionKey, pathStatuses, stackDefaults);
  if (defaults.length) return { steps: defaults, source: 'default' };
  return { steps: [], source: null };
}

/** Backwards-compatible: just the steps. */
export function resolveSteps(actionKey, context) {
  return resolveAction(actionKey, context).steps;
}

/** Every action name a repo has: the built-ins, then custom ones from the file, then from the DB. */
export function actionKeysFor(repoPath, fileActions) {
  const keys = [...ACTION_KEYS];
  for (const key of [...Object.keys(fileActions ?? {}), ...Object.keys(getActionOverrideMap(repoPath))]) {
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * Resolves every action of a repo in one pass:
 *   actions   — key → resolved steps ([] = hidden)
 *   sources   — key → 'repo' | 'local' | 'default' | null
 *   overrides — key → the *raw* configured list ([] = not set), file over database: what the edit
 *               modal edits, as opposed to the resolved list (same raw/resolved split as
 *               pathStacks vs pathStatuses[].stack)
 */
export function resolveRepoActions(repoPath, pathStatuses, { stackDefaults, fileActions } = {}) {
  const actions = {};
  const sources = {};
  const overrides = {};
  const local = getActionOverrideMap(repoPath);
  for (const key of actionKeysFor(repoPath, fileActions)) {
    const { steps, source } = resolveAction(key, { repoPath, pathStatuses, stackDefaults, fileActions });
    actions[key] = steps;
    sources[key] = source;
    overrides[key] = fileActions?.[key]?.length ? fileActions[key] : local[key] ?? [];
  }
  return { actions, sources, overrides };
}

/** Every action's resolved step list (see resolveRepoActions). */
export function resolveAllActions(repoPath, pathStatuses, config, fileActions) {
  return resolveRepoActions(repoPath, pathStatuses, { stackDefaults: config?.stackDefaults, fileActions }).actions;
}

/**
 * Every action's *raw* database override — always an array per key ([] means "no override,
 * falls through"). The edit modal needs this to tell "an override is explicitly set" apart from
 * "nothing set, currently following the stack default".
 */
export function getActionOverrides(repoPath) {
  const local = getActionOverrideMap(repoPath);
  return Object.fromEntries(actionKeysFor(repoPath).map((key) => [key, local[key] ?? []]));
}

/** cwd for a step is repo-relative like '/' or '/frontend' (same convention as trackedPaths) —
 *  this turns it into the absolute path to actually spawn the process in. Exported for
 *  session-manager.js to use when it actually spawns a step. */
export function absoluteCwd(repoPath, stepCwd) {
  if (!stepCwd || stepCwd === '/') return repoPath;
  return path.join(repoPath, stepCwd.replace(/^\/+/, ''));
}
