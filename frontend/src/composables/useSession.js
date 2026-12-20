import { computed, ref } from 'vue';

// Module-scoped: every open session (one per repo at most, several across repos — see
// docs/actions.md's concurrency rule), plus which one the terminal panel shows. `session` is that
// shown session, full replay-shaped (steps carry `.lines`), or null when there are none.
//
// Talks to the main process over IPC (window.repocafe, exposed by electron/preload.cjs). There's
// no reconnect path on purpose: IPC listeners don't drop the way a network connection does; a full
// renderer reload just re-runs connect() from scratch.
const sessions = ref({}); // id -> replay-shaped session
const activeId = ref(null);
const panelOpen = ref(false);
const lastError = ref(''); // e.g. a conflict message, shown briefly near the trigger button
// { repoPath, repoName, action, file, hash, commands } while .repocafe.json commands await approval.
const trustRequest = ref(null);
// Shared with App.vue so the main content area can reserve space for the panel (it's fixed-
// position, so App.vue has to push its own layout out of the way using this value).
const panelWidth = ref(440);

const sessionList = computed(() => Object.values(sessions.value).sort((a, b) => a.id - b.id));
const current = computed(() => sessions.value[activeId.value] ?? sessionList.value.at(-1) ?? null);
const runningCount = computed(() => sessionList.value.filter((x) => x.status === 'running').length);

let connected = false;
// Mirrors config.terminal.ringBufferLines — the renderer only ever receives individual 'line'
// events, so it caps its own copy too, or a long-lived `start` session would grow without bound.
let ringBufferLines = 10000;

/** Merges a lightweight status event (no lines) into the local state — known steps keep their
 *  accumulated `.lines`; a session that's new to us starts empty. */
function applyStatus(meta) {
  if (!meta) return;
  const known = sessions.value[meta.id];
  const prevLines = Object.fromEntries((known?.steps ?? []).map((st) => [st.id, st.lines]));
  sessions.value = {
    ...sessions.value,
    [meta.id]: { ...meta, steps: meta.steps.map((st) => ({ ...st, lines: prevLines[st.id] ?? [] })) },
  };
}

function applyRemoved({ id }) {
  const next = { ...sessions.value };
  delete next[id];
  sessions.value = next;
  if (activeId.value === id) activeId.value = sessionList.value.at(-1)?.id ?? null;
  if (sessionList.value.length === 0) panelOpen.value = false;
}

function applyLine({ sessionId, stepId, line }) {
  const step = sessions.value[sessionId]?.steps.find((st) => st.id === stepId);
  if (!step) return;
  step.lines.push(line);
  if (step.lines.length > ringBufferLines) {
    step.lines.splice(0, step.lines.length - ringBufferLines);
  }
}

/** Connects once per page load: replays every session that already exists (sessions are
 *  main-process-owned, they survive a reload), then subscribes to live events. */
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
    const replay = (await window.repocafe.getSessionReplay()) ?? [];
    sessions.value = Object.fromEntries(replay.map((x) => [x.id, x]));
    const running = replay.filter((x) => x.status === 'running');
    if (running.length) {
      activeId.value = running.at(-1).id;
      panelOpen.value = true;
    }
  } catch {
    // Non-fatal — the next status/line event will catch things up.
  }

  window.repocafe.onSessionStatus(applyStatus);
  window.repocafe.onSessionLine(applyLine);
  window.repocafe.onSessionRemoved?.(applyRemoved);
}

/** Shows one session in the panel. */
function showSession(id) {
  activeId.value = id;
  panelOpen.value = true;
}

/** The session of a repo, if it has one on screen. */
function sessionOf(repoPath) {
  return sessionList.value.find((x) => x.repoPath === repoPath) ?? null;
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
    showSession(data.session.id);
    lastError.value = '';
  } else if (data.conflict) {
    lastError.value = data.error || 'This repo already has a session running.';
  } else if (data.error) {
    lastError.value = data.error;
  }

  return { ok: !data.error, data };
}

// `id` defaults to the shown session; anything that isn't an id (a click event, when used as a
// bare @click handler) is ignored rather than sent over IPC.
const sessionIdOr = (id) => (typeof id === 'number' ? id : current.value?.id);

async function stopSession(id) {
  await window.repocafe.stopSession(sessionIdOr(id));
}

async function restartStep(stepId) {
  await window.repocafe.restartSessionStep(stepId);
}

async function closeSession(id) {
  const target = sessionIdOr(id);
  const result = await window.repocafe.closeSession(target);
  if (!result.error) applyRemoved({ id: target });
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
    sessions: sessionList,
    runningCount,
    showSession,
    sessionOf,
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
