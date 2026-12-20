// The session engine described in docs/actions.md — spawns a resolved step list (test/build/
// deploy and custom actions run "serial", fail-fast; start runs "parallel", long-running), streams
// each step's output into a capped ring buffer, and enforces the concurrency rule: at most one
// running session per repo, any number across repos (the front of one project and the API of
// another, side by side).
//
// State is entirely in-memory: `sessions` holds every session still on screen, one per repo at
// most — starting an action replaces that repo's finished session. Nothing persists across an app
// restart — see docs/actions.md's "Execution model" for why that's an accepted tradeoff.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { absoluteCwd } from './actions.js';

const events = new EventEmitter();

const sessions = new Map(); // id -> session
let nextSessionId = 1;
let nextStepId = 1;

const STOP_GRACE_MS = 3000; // SIGTERM, then SIGKILL if a step is still alive after this long

/** Per-step ring buffer push — caps at the configured line count, oldest lines drop first. */
function pushLine(session, step, line) {
  step.lines.push(line);
  if (step.lines.length > session.ringBufferLines) {
    step.lines.splice(0, step.lines.length - session.ringBufferLines);
  }
  events.emit('line', { sessionId: session.id, stepId: step.id, line });
}

/** Wires one stdout/stderr stream into a step's ring buffer, carrying a partial trailing line
 *  across chunks so lines aren't split mid-word just because they crossed a read boundary. */
function attachStream(session, step, stream) {
  let carry = '';
  stream.on('data', (chunk) => {
    carry += chunk.toString('utf8');
    const parts = carry.split('\n');
    carry = parts.pop();
    for (const line of parts) pushLine(session, step, line);
  });
  stream.on('end', () => {
    if (carry) {
      pushLine(session, step, carry);
      carry = '';
    }
  });
}

/** Public shape of a step, without the live ChildProcess handle — safe to JSON-serialize. */
function stepMeta(step) {
  return {
    id: step.id,
    name: step.name,
    cwd: step.cwd,
    command: step.command,
    status: step.status, // 'running' | 'ok' | 'crashed' | 'stopped'
    exitCode: step.exitCode,
    startedAt: step.startedAt,
    finishedAt: step.finishedAt,
  };
}

/** Public shape of the session, without buffers or process handles. */
function sessionMeta(session) {
  if (!session) return null;
  return {
    id: session.id,
    repoPath: session.repoPath,
    repoName: session.repoName,
    action: session.action,
    mode: session.mode, // 'serial' | 'parallel'
    status: session.status, // 'running' | 'finished' | 'failed' | 'crashed' | 'stopped'
    startedAt: session.startedAt,
    finishedAt: session.finishedAt,
    steps: session.steps.map(stepMeta),
  };
}

/** Full snapshot including each step's buffered lines — used only for the initial "replay" a
 *  client does on attach/reattach (see docs/actions.md's "Log capture"). Live updates after that
 *  come via the 'line'/'status' events, not repeated full snapshots. */
function sessionReplay(session) {
  if (!session) return null;
  return {
    ...sessionMeta(session),
    steps: session.steps.map((s) => ({ ...stepMeta(s), lines: [...s.lines] })),
  };
}

function emitStatus(session) {
  events.emit('status', sessionMeta(session));
}

function spawnStep(session, step) {
  step.status = 'running';
  step.exitCode = null;
  step.startedAt = Date.now();
  step.finishedAt = null;
  step.stopRequested = false;

  // detached:true makes the shell its own process group leader (pgid === pid) — killing with
  // process.kill(-pid, signal) then reaches the shell *and* whatever it spawned (npm, vite,
  // nodemon, ...), not just the immediate child. Plain child.kill() would leave those orphaned
  // and still holding whatever port they bound — see docs/actions.md's process-tree-kill note.
  const proc = spawn(step.command, {
    cwd: absoluteCwd(session.repoPath, step.cwd),
    shell: true,
    detached: true,
    env: process.env,
  });
  step.proc = proc;

  attachStream(session, step, proc.stdout);
  attachStream(session, step, proc.stderr);

  proc.on('error', (err) => {
    pushLine(session, step, `[repocafe] failed to start: ${err.message}`);
  });

  proc.on('close', (code) => {
    step.proc = null;
    if (step.killTimer) {
      clearTimeout(step.killTimer);
      step.killTimer = null;
    }

    if (step.restarting) {
      step.restarting = false;
      pushLine(session, step, '--- restarted ---');
      spawnStep(session, step);
      return;
    }

    step.status = step.stopRequested ? 'stopped' : code === 0 ? 'ok' : 'crashed';
    step.exitCode = code;
    step.finishedAt = Date.now();
    emitStatus(session);

    if (session.mode === 'serial') {
      if (step.status === 'ok' && !session.stopRequested) {
        const idx = session.steps.indexOf(step);
        const next = session.steps[idx + 1];
        if (next) {
          spawnStep(session, next);
          emitStatus(session);
          return;
        }
      }
      finalizeSession(session);
    } else {
      // parallel (start): siblings keep running independently — no cascading kill on a crash,
      // per docs/actions.md. Only finalize once every step has stopped running.
      if (session.steps.every((s) => s.status !== 'running')) {
        finalizeSession(session);
      }
    }
  });
}

function finalizeSession(session) {
  session.status = session.stopRequested
    ? 'stopped'
    : session.steps.some((s) => s.status === 'crashed')
    ? session.mode === 'serial'
      ? 'failed'
      : 'crashed'
    : 'finished';
  session.finishedAt = Date.now();
  emitStatus(session);
}

function killStepProcess(step, signal) {
  if (!step.proc) return;
  try {
    // Negative pid == "the whole process group" on POSIX.
    process.kill(-step.proc.pid, signal);
  } catch {
    // Already dead — fine, the 'close' handler will still fire.
  }
}

function requestStop(step) {
  step.stopRequested = true;
  killStepProcess(step, 'SIGTERM');
  step.killTimer = setTimeout(() => {
    if (step.proc) killStepProcess(step, 'SIGKILL');
  }, STOP_GRACE_MS);
}

function sessionForRepo(repoPath) {
  return [...sessions.values()].find((x) => x.repoPath === repoPath) ?? null;
}

function findStepAnywhere(stepId) {
  for (const session of sessions.values()) {
    const step = session.steps.find((x) => x.id === Number(stepId));
    if (step) return { session, step };
  }
  return null;
}

function pickSession(sessionId) {
  if (sessionId !== undefined && sessionId !== null) return sessions.get(Number(sessionId)) ?? null;
  // Older callers pass nothing: the only session, if there's exactly one.
  return sessions.size === 1 ? [...sessions.values()][0] : null;
}

/**
 * Starts a new session, refusing if this repo already has one running (one per repo — any number
 * across repos). A finished/failed/crashed/stopped session of the same repo is replaced, matching
 * "sits there until closed or overwritten."
 */
export function startSession({ repoPath, repoName, action, mode, steps, ringBufferLines }) {
  const existing = sessionForRepo(repoPath);
  if (existing && existing.status === 'running') {
    return {
      error: `${repoName} already has a ${existing.action} session running — stop it first.`,
      conflict: true,
      session: sessionMeta(existing),
    };
  }
  if (!steps || steps.length === 0) {
    return { error: 'No steps to run.' };
  }
  if (existing) {
    sessions.delete(existing.id);
    events.emit('removed', { id: existing.id });
  }

  const session = {
    id: nextSessionId++,
    repoPath,
    repoName,
    action,
    mode,
    status: 'running',
    startedAt: Date.now(),
    finishedAt: null,
    stopRequested: false,
    ringBufferLines: ringBufferLines || 10000,
    steps: steps.map((st) => ({
      id: nextStepId++,
      name: st.name,
      cwd: st.cwd,
      command: st.command,
      // 'pending' for a serial step not yet reached (fail-fast may mean it never runs at all) —
      // spawnStep() flips it to 'running' the moment it's actually spawned.
      status: 'pending',
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      stopRequested: false,
      restarting: false,
      killTimer: null,
      lines: [],
      proc: null,
    })),
  };
  sessions.set(session.id, session);

  if (mode === 'parallel') {
    for (const step of session.steps) spawnStep(session, step);
  } else {
    spawnStep(session, session.steps[0]);
  }
  emitStatus(session);

  return { session: sessionMeta(session) };
}

/** Stops every still-running step of one session. */
export function stopSession(sessionId) {
  const session = pickSession(sessionId);
  if (!session) return { error: 'No such session.' };
  session.stopRequested = true;
  const running = session.steps.filter((x) => x.status === 'running');
  if (running.length === 0) {
    finalizeSession(session);
  } else {
    for (const step of running) requestStop(step);
  }
  return { session: sessionMeta(session) };
}

/** Restarts one step of a running `start` session — stop-and-respawn, never for serial actions
 *  (see docs/actions.md: restart is scoped to start's own sub-processes). Step ids are unique
 *  across sessions, so the step alone says which session. */
export function restartStep(stepId) {
  const found = findStepAnywhere(stepId);
  if (!found) return { error: 'Unknown step.' };
  const { session, step } = found;
  if (session.action !== 'start') {
    return { error: 'Only a start session supports restarting an individual step.' };
  }
  if (step.status === 'running') {
    step.restarting = true;
    requestStop(step);
  } else {
    pushLine(session, step, '--- restarted ---');
    spawnStep(session, step);
    emitStatus(session);
  }
  return { session: sessionMeta(session) };
}

/** Removes a finished/stopped/crashed/failed session. Refuses while it's still running. */
export function closeSession(sessionId) {
  const session = pickSession(sessionId);
  if (!session) return { ok: true };
  if (session.status === 'running') {
    return { error: 'Session is still running — stop it first.' };
  }
  sessions.delete(session.id);
  events.emit('removed', { id: session.id });
  return { ok: true };
}

/** Every session's metadata, oldest first. */
export function getSessionsMeta() {
  return [...sessions.values()].map(sessionMeta);
}

/** Every session with its buffered lines — what a (re)attaching window replays. */
export function getSessionsReplay() {
  return [...sessions.values()].map(sessionReplay);
}

/** The running session of a repo, if any. */
export function getRunningSessionFor(repoPath) {
  const session = sessionForRepo(repoPath);
  return session?.status === 'running' ? sessionMeta(session) : null;
}

export function onSessionEvent(eventName, handler) {
  events.on(eventName, handler);
  return () => events.off(eventName, handler);
}

/** Called on app quit so a RepoCafé restart doesn't leave orphaned dev servers holding ports
 *  open — see docs/actions.md's execution model. */
export function killAllSessionProcesses() {
  for (const session of sessions.values()) {
    for (const step of session.steps) {
      if (step.status === 'running') killStepProcess(step, 'SIGTERM');
    }
  }
}
