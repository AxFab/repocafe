// Validate-and-normalize logic for a repos:patch body, called from electron/ipc/repos.js.
//
// Its own module rather than inline in the IPC handler: it's the one place where anything the
// renderer sends gets checked before it reaches the database, which makes it worth reading — and
// testing — on its own (see test/unit/patch-validation.test.js).
// pinned sorts first, low last; archiving is the separate `archived` flag (see db.js).
export const VALID_PRIORITIES = ['pinned', 'normal', 'low'];
// The four actions every repo knows about. Any other name matching ACTION_NAME_PATTERN is a
// custom action (pack, bench, lint…) and is just as overridable. push/fetch are built-in and have
// no user-provided command at all, so they can never be used as a name — nor can pull.
export const OVERRIDABLE_ACTIONS = ['test', 'build', 'deploy', 'start'];
export const RESERVED_ACTIONS = ['push', 'fetch', 'pull', 'fast-forward'];
export const ACTION_NAME_PATTERN = /^[a-z][a-z0-9-]{0,23}$/;
const MAX_ACTIONS = 20;

export function isValidActionName(key) {
  return typeof key === 'string' && ACTION_NAME_PATTERN.test(key) && !RESERVED_ACTIONS.includes(key);
}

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
 * (fail-fast — the earliest problem in the order below wins), or `{ patch }` where `patch` only
 * has the keys that were actually present in `body` (undefined means "don't touch this field") —
 * callers pass `patch` straight to `updateRepoMeta`/`setActionOverride`.
 */
export function validateRepoPatch(body) {
  let { priority, archived, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides, storeInRepo } =
    body ?? {};

  if (priority !== undefined && !VALID_PRIORITIES.includes(priority)) {
    return { error: `priority must be one of: ${VALID_PRIORITIES.join(', ')}` };
  }

  if (archived !== undefined && typeof archived !== 'boolean') {
    return { error: 'archived must be true or false' };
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
    if (Object.keys(actionOverrides).length > MAX_ACTIONS) {
      return { error: `at most ${MAX_ACTIONS} actions per repo` };
    }
    for (const [key, steps] of Object.entries(actionOverrides)) {
      if (!isValidActionName(key)) {
        return {
          error: `invalid action name "${key}" — lowercase letters, digits and dashes, starting with a letter (push, fetch and pull are built in)`,
        };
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

  // true: write paths & actions to the repo's .repocafe.json instead of the local database (see
  // electron/lib/repo-config.js). Once that file exists it's used without asking again.
  if (storeInRepo !== undefined && typeof storeInRepo !== 'boolean') {
    return { error: 'storeInRepo must be true or false' };
  }

  return {
    patch: { priority, archived, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides, storeInRepo },
  };
}
