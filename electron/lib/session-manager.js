// The session engine described in docs/actions.md — spawns a resolved step list (test/build/
// deploy run "serial", fail-fast; start runs "parallel", long-running), streams each step's
// output into a capped ring buffer, and enforces the single-global-session concurrency rule.
//
// State is entirely in-memory and singleton: this is a local, single-user tool, not a job queue,
// so one process-wide `currentSession` is the whole model. Nothing here persists across a server
// restart — see docs/actions.md's "Execution model" for why that's an accepted tradeoff.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { absoluteCwd } from './actions.js';

const events = new EventEmitter();

let currentSession = null;
let nextSessionId = 1;
let nextStepId = 1;

const STOP_GRACE_MS = 3000; // SIGTERM, then SIGKILL if a step is still alive after this long

/** Per-step ring buffer push — caps at the configured line count, oldest lines drop first. */
function pushLine(session, step, line) {
  step.lines.push(line);
  if (step.lines.length > session.ringBufferLines) {
    step.lines.splice(0, step.lines.length - session.ringBufferLines);
  }
  events.emit('line', { stepId: step.id, line });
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

/**
 * Starts a new session, refusing if one is already running (the global one-session rule from
 * docs/actions.md — this gate is the entire enforcement of it). A finished/failed/crashed/
 * stopped session is simply replaced, matching "sits there until closed or overwritten."
 */
export function startSession({ repoPath, repoName, action, mode, steps, ringBufferLines }) {
  if (currentSession && currentSession.status === 'running') {
    return {
      error: 'A session is already running — stop it before starting another.',
      conflict: true,
      session: sessionMeta(currentSession),
    };
  }
  if (!steps || steps.length === 0) {
    return { error: 'No steps to run.' };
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
    steps: steps.map((s) => ({
      id: nextStepId++,
      name: s.name,
      cwd: s.cwd,
      command: s.command,
      // 'pending' for a serial step not yet reached (fail-fast may mean it never runs at all) —
      // spawnStep() flips it to 'running' the moment it's actually spawned. Parallel (start)
      // mode spawns every step immediately below, so this is momentary there.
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
  currentSession = session;

  if (mode === 'parallel') {
    for (const step of session.steps) spawnStep(session, step);
  } else {
    spawnStep(session, session.steps[0]);
  }
  emitStatus(session);

  return { session: sessionMeta(session) };
}

/** Stops every still-running step of the current session. A no-op if nothing is running. */
export function stopSession() {
  if (!currentSession) return { error: 'No active session.' };
  currentSession.stopRequested = true;
  const running = currentSession.steps.filter((s) => s.status === 'running');
  if (running.length === 0) {
    finalizeSession(currentSession);
  } else {
    for (const step of running) requestStop(step);
  }
  return { session: sessionMeta(currentSession) };
}

/** Restarts one step of a running `start` session — stop-and-respawn, never for serial actions
 *  (see docs/actions.md: restart is scoped to start's own sub-processes). */
export function restartStep(stepId) {
  if (!currentSession) return { error: 'No active session.' };
  if (currentSession.action !== 'start') {
    return { error: 'Only a start session supports restarting an individual step.' };
  }
  const step = currentSession.steps.find((s) => s.id === Number(stepId));
  if (!step) return { error: 'Unknown step.' };

  if (step.status === 'running') {
    step.restarting = true;
    requestStop(step);
  } else {
    pushLine(currentSession, step, '--- restarted ---');
    spawnStep(currentSession, step);
    emitStatus(currentSession);
  }
  return { session: sessionMeta(currentSession) };
}

/** Clears a finished/stopped/crashed/failed session so the panel can go idle. Refuses while a
 *  session is still running — Stop it first. */
export function closeSession() {
  if (currentSession && currentSession.status === 'running') {
    return { error: 'Session is still running — stop it first.' };
  }
  currentSession = null;
  events.emit('status', null);
  return { ok: true };
}

export function getSessionMeta() {
  return sessionMeta(currentSession);
}

export function getSessionReplay() {
  return sessionReplay(currentSession);
}

export function onSessionEvent(eventName, handler) {
  events.on(eventName, handler);
  return () => events.off(eventName, handler);
}

/** Called on server shutdown so a RepoCafé restart doesn't leave orphaned dev servers holding
 *  ports open — see docs/actions.md's execution model. */
export function killAllSessionProcesses() {
  if (!currentSession) return;
  for (const step of currentSession.steps) {
    if (step.status === 'running') killStepProcess(step, 'SIGTERM');
  }
}
