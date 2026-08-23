// Shared validate-and-normalize logic for a repos:patch body, called from electron/ipc/repos.js.
// Originally pulled out of the old Fastify route's inline validation so the (now-removed) HTTP
// route and the Electron IPC handler couldn't drift from each other while both existed during the
// migration; kept as its own module now because ~150 lines of validation logic doesn't belong
// inline in the IPC handler either.
export const VALID_PRIORITIES = ['critical', 'high', 'medium', 'low', 'archived'];
// Every action a repo can have its own step-list override for. 'start' is included even though
// running it long predates this comment being accurate — kept for historical parity with the
// original route's naming.
export const OVERRIDABLE_ACTIONS = ['test', 'build', 'deploy', 'start'];

const MAX_NAMESPACE_LENGTH = 60;
const MAX_STACK_LENGTH = 100;
const MAX_TRACKED_PATHS = 20;
const MAX_PATH_LENGTH = 200;
const MAX_UNCHECKED_REMOTES = 50;
const MAX_REMOTE_NAME_LENGTH = 100;
const MAX_PATH_STACKS = 20;
const MAX_STEPS_PER_ACTION = 20;
const MAX_STEP_NAME_LENGTH = 80;
const MAX_STEP_COMMAND_LENGTH = 500;

/** Fills in a step's name/cwd from sane defaults so the caller never has to. cwd has already
 *  been validated as a normalizeSubpath() result by the time this runs. */
function normalizeStep(raw, cwd, index) {
  const command = raw.command.trim();
  const nameRaw = typeof raw.name === 'string' ? raw.name.trim() : '';
  const name = nameRaw || (cwd === '/' ? `step ${index + 1}` : cwd);
  return { name, cwd, command };
}

/** '' | '/' | 'frontend' | '/frontend/' -> '/frontend'. Rejects traversal ('..') by returning null. */
function normalizeSubpath(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (trimmed === '') return '/';
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '..' || seg === '.')) return null;
  return '/' + segments.join('/');
}

/**
 * Validates and normalizes a PATCH body. Returns `{ error: string }` on the first problem found
 * (same fail-fast order the original inline route logic used), or `{ patch }` where `patch` only
 * has the keys that were actually present in `body` (undefined means "don't touch this field") —
 * callers pass `patch` straight to `updateRepoMeta`/`setActionOverride`.
 */
export function validateRepoPatch(body) {
  let { priority, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides } =
    body ?? {};

  if (priority !== undefined && !VALID_PRIORITIES.includes(priority)) {
    return { error: `priority must be one of: ${VALID_PRIORITIES.join(', ')}` };
  }

  if (namespace !== undefined) {
    namespace = namespace.trim() || 'default';
    if (namespace.length > MAX_NAMESPACE_LENGTH) {
      return { error: `namespace must be ${MAX_NAMESPACE_LENGTH} characters or fewer` };
    }
  }

  if (trackedPaths !== undefined) {
    if (!Array.isArray(trackedPaths)) {
      return { error: 'trackedPaths must be an array of strings' };
    }
    if (trackedPaths.length > MAX_TRACKED_PATHS) {
      return { error: `trackedPaths can have at most ${MAX_TRACKED_PATHS} entries` };
    }
    const normalized = [];
    const seen = new Set();
    for (const raw of trackedPaths) {
      if (typeof raw !== 'string' || raw.length > MAX_PATH_LENGTH) {
        return {
          error: `each tracked path must be a string of ${MAX_PATH_LENGTH} characters or fewer`,
        };
      }
      const norm = normalizeSubpath(raw);
      if (norm === null) {
        return { error: `invalid tracked path: "${raw}"` };
      }
      if (!seen.has(norm)) {
        seen.add(norm);
        normalized.push(norm);
      }
    }
    trackedPaths = normalized;
  }

  if (uncheckedRemotes !== undefined) {
    if (!Array.isArray(uncheckedRemotes)) {
      return { error: 'uncheckedRemotes must be an array of strings' };
    }
    if (uncheckedRemotes.length > MAX_UNCHECKED_REMOTES) {
      return { error: `uncheckedRemotes can have at most ${MAX_UNCHECKED_REMOTES} entries` };
    }
    const normalized = [];
    const seen = new Set();
    for (const raw of uncheckedRemotes) {
      if (typeof raw !== 'string' || raw.length > MAX_REMOTE_NAME_LENGTH) {
        return {
          error: `each remote name must be a string of ${MAX_REMOTE_NAME_LENGTH} characters or fewer`,
        };
      }
      const trimmed = raw.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        normalized.push(trimmed);
      }
    }
    uncheckedRemotes = normalized;
  }

  if (pathStacks !== undefined) {
    if (typeof pathStacks !== 'object' || pathStacks === null || Array.isArray(pathStacks)) {
      return { error: 'pathStacks must be an object of path -> stack label' };
    }
    const entries = Object.entries(pathStacks);
    if (entries.length > MAX_PATH_STACKS) {
      return { error: `pathStacks can have at most ${MAX_PATH_STACKS} entries` };
    }
    const normalized = {};
    for (const [rawPath, rawValue] of entries) {
      const norm = normalizeSubpath(rawPath);
      if (norm === null) {
        return { error: `invalid tracked path: "${rawPath}"` };
      }
      if (typeof rawValue !== 'string') {
        return { error: `stack for "${rawPath}" must be a string` };
      }
      const trimmed = rawValue.trim();
      if (trimmed.length > MAX_STACK_LENGTH) {
        return { error: `stack must be ${MAX_STACK_LENGTH} characters or fewer` };
      }
      if (trimmed) normalized[norm] = trimmed; // empty string clears the override for that path
    }
    pathStacks = normalized;
  }

  if (actionOverrides !== undefined) {
    if (
      typeof actionOverrides !== 'object' ||
      actionOverrides === null ||
      Array.isArray(actionOverrides)
    ) {
      return { error: 'actionOverrides must be an object keyed by action name' };
    }
    const normalized = {};
    for (const [key, steps] of Object.entries(actionOverrides)) {
      if (!OVERRIDABLE_ACTIONS.includes(key)) {
        return { error: `unknown action "${key}" in actionOverrides` };
      }
      if (!Array.isArray(steps)) {
        return { error: `actionOverrides.${key} must be an array of steps` };
      }
      if (steps.length > MAX_STEPS_PER_ACTION) {
        return { error: `actionOverrides.${key} can have at most ${MAX_STEPS_PER_ACTION} steps` };
      }
      const normalizedSteps = [];
      for (let index = 0; index < steps.length; index++) {
        const step = steps[index];
        if (typeof step !== 'object' || step === null) {
          return { error: `each step in actionOverrides.${key} must be an object` };
        }
        if (typeof step.command !== 'string' || !step.command.trim()) {
          return { error: `each step in actionOverrides.${key} needs a non-empty command` };
        }
        if (step.command.trim().length > MAX_STEP_COMMAND_LENGTH) {
          return { error: `step command must be ${MAX_STEP_COMMAND_LENGTH} characters or fewer` };
        }
        if (
          step.name !== undefined &&
          (typeof step.name !== 'string' || step.name.length > MAX_STEP_NAME_LENGTH)
        ) {
          return {
            error: `step name must be a string of ${MAX_STEP_NAME_LENGTH} characters or fewer`,
          };
        }
        const cwd = normalizeSubpath(step.cwd ?? '/');
        if (cwd === null) {
          return { error: `invalid step cwd: "${step.cwd}"` };
        }
        normalizedSteps.push(normalizeStep(step, cwd, index));
      }
      normalized[key] = normalizedSteps;
    }
    actionOverrides = normalized;
  }

  return {
    patch: { priority, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides },
  };
}
