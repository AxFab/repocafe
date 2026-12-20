import { ref } from 'vue';

// Module-scoped, singleton — there is at most one session app-wide (see docs/actions.md's
// concurrency rule), so this mirrors that directly instead of pretending each component has its
// own. `current` is the full replay-shaped session (steps carry `.lines`), or null when idle.
//
// Talks to the main process over IPC (window.repocafe, exposed by electron/preload.cjs) — see
// docs/architecture.md. There's no reconnect path on purpose: IPC listeners don't drop and
// reconnect the way a network connection does; the only case is a full renderer reload, which
// just re-runs connect() from scratch — already handled below.
const current = ref(null);
const panelOpen = ref(false);
const lastError = ref(''); // e.g. a conflict message, shown briefly near the trigger button
// { repoPath, repoName, action, file, hash, commands } while .repocafe.json commands await approval.
const trustRequest = ref(null);
// Shared with App.vue so the main content area can reserve space for the panel (it's fixed-
// position so it can stay full-height and float above scrolling content, but that means nothing
// pushes the page's own layout out of the way for it automatically — App.vue has to do that
// itself using this value, or the panel just overlaps whatever was underneath it).
const panelWidth = ref(440);

let connected = false;
// Mirrors config.terminal.ringBufferLines (see electron/lib/session-manager.js) — the main process
// caps its own buffer at this, but a renderer that's been streaming the whole time never gets a
// fresh capped array from the main process, only individual 'line' events, so it has to enforce
// the same cap itself or a long-lived `start` session (the exact case this exists for — it never
// stops on its own) would grow the window's memory without bound. Refreshed from
// window.repocafe.getConfig() once on connect().
let ringBufferLines = 10000;

function findStep(stepId) {
  return current.value?.steps.find((s) => s.id === stepId);
}

/** Merges a lightweight status event (session/step metadata, no lines) into the local replay-
 *  shaped state — a step already known keeps its accumulated `.lines`; a step that's new to us
 *  (shouldn't normally happen, since replay() runs before the stream opens) starts empty. */
function applyStatus(meta) {
  if (!meta) {
    current.value = null;
    return;
  }
  if (!current.value || current.value.id !== meta.id) {
    current.value = { ...meta, steps: meta.steps.map((s) => ({ ...s, lines: [] })) };
    return;
  }
  const prevLines = Object.fromEntries(current.value.steps.map((s) => [s.id, s.lines]));
  current.value = {
    ...current.value,
    status: meta.status,
    finishedAt: meta.finishedAt,
    steps: meta.steps.map((s) => ({ ...s, lines: prevLines[s.id] ?? [] })),
  };
}

function applyLine({ stepId, line }) {
  const step = findStep(stepId);
  if (!step) return;
  step.lines.push(line);
  if (step.lines.length > ringBufferLines) {
    step.lines.splice(0, step.lines.length - ringBufferLines);
  }
}

/** Connects once per page load: replays whatever session already exists (e.g. a `start` session
 *  left running from before a reload — sessions are main-process-owned, see docs/actions.md),
 *  then subscribes to live events. Safe to call more than once; only the first call does anything. */
async function connect() {
  if (connected) return;
  connected = true;

  try {
    const config = await window.repocafe.getConfig();
    if (config.terminal?.ringBufferLines) ringBufferLines = config.terminal.ringBufferLines;
  } catch {
    // Non-fatal — falls back to the same 10,000-line default the main process ships with.
  }

  try {
    const replay = await window.repocafe.getSessionReplay();
    current.value = replay;
    if (current.value?.status === 'running') panelOpen.value = true;
  } catch {
    // Non-fatal — whatever we already had stays on screen; the next status/line event will
    // catch things up.
  }

  window.repocafe.onSessionStatus(applyStatus);
  window.repocafe.onSessionLine(applyLine);
}

/** Starts an action for a repo. Returns the raw IPC result so callers (ActionsMenu, for
 *  push/fetch which aren't sessions at all) can still branch on it themselves. */
async function startAction(repoPath, actionKey) {
  const data = await window.repocafe.runAction(repoPath, actionKey);

  if (data.needsTrust) {
    // The commands come from the repo's .repocafe.json and haven't been approved — App.vue shows
    // them (TrustDialog.vue) and calls startAction again once they are.
    trustRequest.value = data.trust;
    lastError.value = '';
    return { ok: false, needsTrust: true, data };
  }

  if (data.session && !data.error) {
    applyStatus(data.session);
    // A brand-new session has no history to replay (we were already subscribed) — safe to trust
    // applyStatus's "unknown session id" branch, which starts every step's lines at [].
    panelOpen.value = true;
    lastError.value = '';
  } else if (data.conflict) {
    lastError.value = data.error || 'A session is already running.';
  } else if (data.error) {
    lastError.value = data.error;
  }

  return { ok: !data.error, data };
}

async function stopSession() {
  await window.repocafe.stopSession();
}

async function restartStep(stepId) {
  await window.repocafe.restartSessionStep(stepId);
}

async function closeSession() {
  const result = await window.repocafe.closeSession();
  if (!result.error) {
    current.value = null;
    panelOpen.value = false;
  }
}

/** Approves the pending .repocafe.json commands and runs the action that asked for them. */
async function approveTrustRequest() {
  const req = trustRequest.value;
  if (!req) return { ok: false };
  const result = await window.repocafe.trustRepoConfig(req.repoPath, req.hash);
  trustRequest.value = null;
  if (result.error) {
    lastError.value = result.error;
    return { ok: false, error: result.error };
  }
  return { ...(await startAction(req.repoPath, req.action)), repoConfig: result.repoConfig, repoPath: req.repoPath };
}

export function useSession() {
  return {
    trustRequest,
    approveTrustRequest,
    session: current,
    panelOpen,
    panelWidth,
    lastError,
    connect,
    startAction,
    stopSession,
    restartStep,
    closeSession,
  };
}
