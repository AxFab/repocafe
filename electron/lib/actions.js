// Resolves the per-repo "session" actions (test, build, deploy, start) described in
// docs/actions.md. push/fetch are built-in and handled directly in git-scanner.js — they never
// go through here since they have no user-provided command at all. Actually *running* a resolved
// step list is session-manager.js's job, not this file's — this file only resolves what should
// run.
import path from 'node:path';
import { getActionOverride } from './db.js';

// Only these two actions have a stack-keyed default table — deploy and start are always purely
// repo-defined (there's no universal "deploy" or "start" per stack).
const STACK_DEFAULTED_ACTIONS = ['test', 'build'];
export const ACTION_KEYS = ['test', 'build', 'deploy', 'start'];

/**
 * Resolves one action's step list for a repo:
 *   1. a repo override, if set, wins outright (no partial merging with the default)
 *   2. otherwise, for test/build: one step per tracked path, using that path's *effective*
 *      stack (pathStatuses[].stack — already override-aware, see computePathStatuses) to look
 *      up a default command. A path whose stack has no configured default contributes no step.
 *   3. otherwise: absent — an empty array, which the UI treats as "hidden for this repo", not
 *      "runs nothing and reports success".
 */
export function resolveSteps(actionKey, { repoPath, pathStatuses, stackDefaults }) {
  const override = getActionOverride(repoPath, actionKey);
  if (override && override.length > 0) return override;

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

/** Resolves every session action's step list for a repo in one pass. */
export function resolveAllActions(repoPath, pathStatuses, config) {
  const stackDefaults = config?.stackDefaults;
  return Object.fromEntries(
    ACTION_KEYS.map((key) => [key, resolveSteps(key, { repoPath, pathStatuses, stackDefaults })])
  );
}

/**
 * Every session action's *raw* override for a repo — always an array per key ([] means "no
 * override, falls through to stack-default-or-absent"). Mirrors resolveAllActions but skips the
 * stack-default/absent resolution, the same way `repo.pathStacks` (raw) sits alongside
 * `pathStatuses[].stack` (resolved) for the stack-label override. The edit modal needs this to
 * tell "an override is explicitly set" apart from "nothing set, currently following the stack
 * default" — resolveAllActions alone can't distinguish those two cases.
 */
export function getActionOverrides(repoPath) {
  return Object.fromEntries(
    ACTION_KEYS.map((key) => [key, getActionOverride(repoPath, key) ?? []])
  );
}

/** cwd for a step is repo-relative like '/' or '/frontend' (same convention as trackedPaths) —
 *  this turns it into the absolute path to actually spawn the process in. Exported for
 *  session-manager.js to use when it actually spawns a step. */
export function absoluteCwd(repoPath, stepCwd) {
  if (!stepCwd || stepCwd === '/') return repoPath;
  return path.join(repoPath, stepCwd.replace(/^\/+/, ''));
}
