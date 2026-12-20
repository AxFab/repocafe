// `.repocafe.json` — a repo's tracked paths, stacks and action step lists, versioned inside the
// repo itself so they follow it to every machine instead of living only in ~/.repocafe/db.pdb.
//
//   {
//     "paths":   { "/": null, "/frontend": "node", "/api": "python" },
//     "actions": {
//       "test":  "npm test",
//       "build": [{ "name": "api", "cwd": "/api", "command": "dotnet build" }, "npm run build"],
//       "pack":  "npm pack"
//     }
//   }
//
// `paths` maps each tracked path to a stack label, or null to keep auto-detecting (an array of
// paths is accepted too). `actions` maps any action name — test/build/deploy/start or your own,
// like pack or bench — to a command string, or a list of steps (strings or {name, cwd, command}).
// Every other top-level key is left alone. Validation reuses validateRepoPatch(), so the file
// obeys exactly the limits the edit modal does.
//
// Commands in this file come from the repository, not from you — see the trust check in
// ipc/repos.js (repos:runAction) and SECURITY.md. actionsHash fingerprints the `actions` section
// so a change to it (a pull, a branch switch) can be detected and re-approved.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { validateRepoPatch } from './patch-validation.js';

export const REPO_CONFIG_FILE = '.repocafe.json';
const MAX_FILE_BYTES = 256 * 1024;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function configPath(repoPath) {
  return path.join(repoPath, REPO_CONFIG_FILE);
}

/** File shape → the { trackedPaths, pathStacks, actionOverrides } shape validateRepoPatch takes. */
function toPatchShape(parsed) {
  const body = {};

  if (parsed.paths !== undefined) {
    if (Array.isArray(parsed.paths)) {
      body.trackedPaths = parsed.paths;
      body.pathStacks = {};
    } else if (isPlainObject(parsed.paths)) {
      body.trackedPaths = Object.keys(parsed.paths);
      body.pathStacks = {};
      for (const [p, stack] of Object.entries(parsed.paths)) {
        if (stack === null || stack === '') continue;
        if (typeof stack !== 'string') return { error: `paths["${p}"] must be a stack name or null` };
        body.pathStacks[p] = stack;
      }
    } else {
      return { error: '"paths" must be an object (path → stack or null) or a list of paths' };
    }
  }

  if (parsed.actions !== undefined) {
    if (!isPlainObject(parsed.actions)) return { error: '"actions" must be an object keyed by action name' };
    body.actionOverrides = {};
    for (const [key, value] of Object.entries(parsed.actions)) {
      let steps;
      if (typeof value === 'string') steps = [{ name: key, cwd: '/', command: value }];
      else if (Array.isArray(value)) steps = value.map((s) => (typeof s === 'string' ? { command: s } : s));
      else if (isPlainObject(value) && Array.isArray(value.steps)) {
        steps = value.steps.map((s) => (typeof s === 'string' ? { command: s } : s));
      } else {
        return { error: `actions.${key} must be a command, a list of steps, or { "steps": [...] }` };
      }
      body.actionOverrides[key] = steps;
    }
  }

  return { body };
}

/** Stable fingerprint of a normalized actions map ({} or undefined → null: nothing to approve). */
export function hashActions(actions) {
  const keys = Object.keys(actions ?? {})
    .filter((k) => actions[k]?.length)
    .sort();
  if (keys.length === 0) return null;
  const canonical = keys.map((k) => [k, actions[k].map((s) => [s.name, s.cwd, s.command])]);
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Reads and validates a repo's .repocafe.json.
 *   { present: false }                                    no file
 *   { present: true, error }                              unreadable or invalid — ignored entirely
 *   { present: true, trackedPaths?, pathStacks?, actions?, actionsHash }
 * A section that isn't in the file stays undefined, so the caller falls back to the database for
 * it. Never throws: a broken file in one repo mustn't break a scan.
 */
export function readRepoConfig(repoPath) {
  const file = configPath(repoPath);
  let text;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { present: false };
    if (stat.size > MAX_FILE_BYTES) return { present: true, error: `${REPO_CONFIG_FILE} is larger than 256 KB` };
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { present: false };
    return { present: true, error: `Couldn't read ${REPO_CONFIG_FILE}: ${err.message}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { present: true, error: `${REPO_CONFIG_FILE} is not valid JSON: ${err.message}` };
  }
  if (!isPlainObject(parsed)) return { present: true, error: `${REPO_CONFIG_FILE} must contain a JSON object` };

  const shaped = toPatchShape(parsed);
  if (shaped.error) return { present: true, error: `${REPO_CONFIG_FILE}: ${shaped.error}` };
  if (Object.keys(shaped.body).length === 0) return { present: true, actionsHash: null };

  const validated = validateRepoPatch(shaped.body);
  if (validated.error) return { present: true, error: `${REPO_CONFIG_FILE}: ${validated.error}` };

  const { trackedPaths, pathStacks, actionOverrides } = validated.patch;
  return {
    present: true,
    trackedPaths,
    pathStacks,
    actions: actionOverrides,
    actionsHash: hashActions(actionOverrides),
  };
}

/** Compact JSON for one action: a bare string for the common single-command case. */
function serializeSteps(key, steps) {
  const defaultName = (s, i) => (s.cwd === '/' ? `step ${i + 1}` : s.cwd);
  if (steps.length === 1 && steps[0].cwd === '/' && [key, 'step 1', ''].includes(steps[0].name ?? '')) {
    return steps[0].command;
  }
  return steps.map((s, i) => {
    const out = {};
    if (s.name && s.name !== defaultName(s, i)) out.name = s.name;
    if (s.cwd && s.cwd !== '/') out.cwd = s.cwd;
    out.command = s.command;
    return Object.keys(out).length === 1 ? s.command : out;
  });
}

/**
 * Writes paths and actions (already validated by validateRepoPatch) into the repo's
 * .repocafe.json, keeping any other top-level key the file has. Refuses to overwrite a file it
 * can't parse — that's the user's file, half-edited perhaps, not something to clobber. Writes a
 * temp file and renames it into place. Returns the freshly re-read config.
 */
export function writeRepoConfig(repoPath, { trackedPaths, pathStacks, actionOverrides }) {
  const file = configPath(repoPath);
  let existing = {};
  if (fs.existsSync(file)) {
    try {
      existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new Error(`${REPO_CONFIG_FILE} is not valid JSON — fix or delete it first (${err.message})`);
    }
    if (!isPlainObject(existing)) throw new Error(`${REPO_CONFIG_FILE} must contain a JSON object`);
  }

  const next = { ...existing };
  if (trackedPaths !== undefined) {
    next.paths = Object.fromEntries(trackedPaths.map((p) => [p, pathStacks?.[p] || null]));
  }
  if (actionOverrides !== undefined) {
    const actions = {};
    for (const [key, steps] of Object.entries(actionOverrides)) {
      if (steps.length) actions[key] = serializeSteps(key, steps);
    }
    if (Object.keys(actions).length) next.actions = actions;
    else delete next.actions;
  }

  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return readRepoConfig(repoPath);
}

/** What the renderer is told about the file (no commands — those are in `actions`). */
export function repoConfigSummary(config, trustedHash) {
  if (!config.present) return { present: false, file: REPO_CONFIG_FILE };
  return {
    present: true,
    file: REPO_CONFIG_FILE,
    error: config.error ?? null,
    hasPaths: config.trackedPaths !== undefined,
    hasActions: !!config.actionsHash,
    trusted: !config.actionsHash || config.actionsHash === trustedHash,
  };
}
