<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { useSession } from '../composables/useSession.js';

const { session, sessions, showSession, panelOpen, panelWidth, stopSession, restartStep, closeSession } =
  useSession();

// Persisted across reloads on this machine — this is the user's own app running on their own
// disk, not an in-conversation preview, so localStorage is the right tool (see docs/actions.md:
// "Offer both, remember the user's last choice").
const viewMode = ref(localStorage.getItem('repocafe.terminalView') || 'split'); // 'split' | 'tabs'
watch(viewMode, (v) => {
  try {
    localStorage.setItem('repocafe.terminalView', v);
  } catch {
    // Private-browsing or storage disabled — the toggle still works for this page load.
  }
});

const activeStepId = ref(null);
watch(
  () => session.value?.id,
  () => {
    activeStepId.value = session.value?.steps[0]?.id ?? null;
  }
);

const activeStep = computed(
  () => session.value?.steps.find((s) => s.id === activeStepId.value) ?? session.value?.steps[0]
);

let dragging = false;
function startDrag(e) {
  dragging = true;
  document.addEventListener('mousemove', onDrag);
  document.addEventListener('mouseup', stopDrag);
  e.preventDefault();
}
function onDrag(e) {
  if (!dragging) return;
  const next = window.innerWidth - e.clientX;
  panelWidth.value = Math.min(Math.max(next, 320), Math.round(window.innerWidth * 0.8));
}
function stopDrag() {
  dragging = false;
  document.removeEventListener('mousemove', onDrag);
  document.removeEventListener('mouseup', stopDrag);
}

const STATUS_LABELS = {
  pending: 'Pending',
  running: 'Running',
  finished: 'Finished',
  failed: 'Failed',
  crashed: 'Crashed',
  stopped: 'Stopped',
  ok: 'OK',
};
function statusLabel(status) {
  return STATUS_LABELS[status] ?? status;
}

function hide() {
  panelOpen.value = false;
}

// Auto-scroll every visible step output to its latest line. Simple and always-on rather than
// tracking whether the user scrolled up to read history — a reasonable v1 tradeoff for a local
// dev tool where output is usually watched live, not scrolled back through mid-run.
const stepEls = {};
function setStepEl(id, el) {
  if (el) stepEls[id] = el;
}
const totalLines = computed(
  () => session.value?.steps.reduce((n, s) => n + s.lines.length, 0) ?? 0
);
watch(totalLines, async () => {
  await nextTick();
  for (const el of Object.values(stepEls)) {
    if (el) el.scrollTop = el.scrollHeight;
  }
});
</script>

<template>
  <div v-if="panelOpen && session" class="terminal-panel" :style="{ width: panelWidth + 'px' }">
    <div class="drag-handle" @mousedown="startDrag"></div>

    <!-- One tab per repo with a session — several can run at once, one per repo. -->
    <div v-if="sessions.length > 1" class="session-tabs">
      <button
        v-for="s in sessions"
        :key="s.id"
        type="button"
        class="session-tab"
        :class="{ active: s.id === session.id }"
        :title="`${s.repoName} — ${s.action} (${statusLabel(s.status)})`"
        @click="showSession(s.id)"
      >
        <span class="step-tab-dot" :class="s.status === 'finished' ? 'ok' : s.status"></span>
        {{ s.repoName }} <span class="session-tab-action">{{ s.action }}</span>
      </button>
    </div>

    <div class="panel-header">
      <div class="panel-title">
        <span class="panel-repo">{{ session.repoName }}</span>
        <span class="panel-action">{{ session.action }}</span>
        <span class="panel-status" :class="session.status">{{ statusLabel(session.status) }}</span>
      </div>
      <div class="panel-controls">
        <div v-if="session.steps.length > 1" class="view-toggle">
          <button type="button" :class="{ active: viewMode === 'split' }" @click="viewMode = 'split'">Split</button>
          <button type="button" :class="{ active: viewMode === 'tabs' }" @click="viewMode = 'tabs'">Tabs</button>
        </div>
        <button v-if="session.status === 'running'" type="button" class="ctrl-btn" @click="stopSession(session.id)">Stop</button>
        <button v-else type="button" class="ctrl-btn" @click="closeSession(session.id)">Close</button>
        <button type="button" class="hide-btn" title="Hide panel" @click="hide">×</button>
      </div>
    </div>

    <div v-if="session.steps.length > 1 && viewMode === 'tabs'" class="step-tabs">
      <button
        v-for="s in session.steps"
        :key="s.id"
        type="button"
        class="step-tab"
        :class="{ active: activeStepId === s.id }"
        @click="activeStepId = s.id"
      >
        <span class="step-tab-dot" :class="s.status"></span>
        {{ s.name }}
      </button>
    </div>

    <div class="panel-body" :class="{ split: viewMode === 'split' && session.steps.length > 1 }">
      <div
        v-for="s in viewMode === 'split' || session.steps.length === 1 ? session.steps : [activeStep].filter(Boolean)"
        :key="s.id"
        class="step-pane"
      >
        <div class="step-pane-header">
          <span class="step-pane-dot" :class="s.status"></span>
          <span class="step-pane-name">{{ s.name }}</span>
          <span class="step-pane-cwd">{{ s.cwd }}</span>
          <span class="step-pane-status">{{ statusLabel(s.status) }}</span>
          <button
            v-if="session.action === 'start'"
            type="button"
            class="restart-btn"
            title="Restart this step"
            @click="restartStep(s.id)"
          >⟳</button>
        </div>
        <pre class="step-output" :ref="(el) => setStepEl(s.id, el)">{{ s.lines.join('\n') }}</pre>
      </div>
    </div>
  </div>
</template>

<style scoped>
.terminal-panel {
  position: fixed;
  top: 0;
  right: 0;
  height: 100vh;
  min-width: 320px;
  max-width: 80vw;
  background: var(--ink);
  color: var(--ivory);
  display: flex;
  flex-direction: column;
  z-index: 40;
  box-shadow: -8px 0 24px rgba(45, 32, 22, 0.25);
}

.drag-handle {
  position: absolute;
  top: 0;
  left: -4px;
  width: 8px;
  height: 100%;
  cursor: ew-resize;
  z-index: 1;
}

.session-tabs {
  flex: none;
  display: flex;
  gap: 2px;
  overflow-x: auto;
  padding: 8px 10px 0;
  border-bottom: 1px solid rgba(244, 240, 232, 0.14);
}

.session-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 500 12px var(--font-sans);
  color: rgba(244, 240, 232, 0.6);
  background: transparent;
  border: none;
  border-radius: 6px 6px 0 0;
  padding: 7px 10px;
  cursor: pointer;
}

.session-tab.active {
  color: var(--ivory);
  background: rgba(244, 240, 232, 0.1);
}

.session-tab-action {
  color: rgba(244, 240, 232, 0.45);
}

.panel-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid rgba(244, 240, 232, 0.14);
}

.panel-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.panel-repo {
  font: 400 15px var(--font-serif);
  color: var(--ivory);
}

.panel-action {
  font: 500 11.5px var(--font-sans);
  color: var(--sidebar-muted);
  text-transform: capitalize;
}

.panel-status {
  font: 700 10px var(--font-sans);
  letter-spacing: 1px;
  text-transform: uppercase;
  border: 1.5px solid currentColor;
  border-radius: 4px;
  padding: 1px 7px;
  flex: none;
}

.panel-status.running {
  color: var(--accent);
}
.panel-status.finished,
.panel-status.ok {
  color: var(--status-green);
}
.panel-status.failed,
.panel-status.crashed {
  color: var(--status-red);
}
.panel-status.stopped {
  color: var(--sidebar-muted);
}

.panel-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.view-toggle {
  display: flex;
  border: 1px solid rgba(244, 240, 232, 0.2);
  border-radius: 6px;
  overflow: hidden;
}

.view-toggle button {
  font: 500 11px var(--font-sans);
  color: var(--sidebar-muted);
  background: none;
  border: none;
  padding: 5px 9px;
  cursor: pointer;
}

.view-toggle button.active {
  color: var(--ink);
  background: var(--ivory);
}

.ctrl-btn {
  font: 600 11.5px var(--font-sans);
  color: var(--ivory);
  background: rgba(244, 240, 232, 0.1);
  border: 1px solid rgba(244, 240, 232, 0.2);
  border-radius: 6px;
  padding: 6px 12px;
  cursor: pointer;
}

.ctrl-btn:hover {
  background: rgba(244, 240, 232, 0.18);
}

.hide-btn {
  font-size: 16px;
  line-height: 1;
  color: var(--sidebar-muted);
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 4px;
}

.hide-btn:hover {
  color: var(--ivory);
}

.step-tabs {
  flex: none;
  display: flex;
  gap: 2px;
  padding: 8px 12px 0;
  border-bottom: 1px solid rgba(244, 240, 232, 0.14);
  overflow-x: auto;
}

.step-tab {
  display: flex;
  align-items: center;
  gap: 6px;
  font: 500 12px var(--font-sans);
  color: var(--sidebar-muted);
  background: none;
  border: none;
  border-radius: 6px 6px 0 0;
  padding: 7px 12px;
  cursor: pointer;
  white-space: nowrap;
}

.step-tab.active {
  color: var(--ivory);
  background: rgba(244, 240, 232, 0.08);
}

.step-tab-dot,
.step-pane-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--sidebar-muted);
}

.step-tab-dot.running,
.step-pane-dot.running {
  background: var(--accent);
}
.step-tab-dot.ok,
.step-pane-dot.ok {
  background: var(--status-green);
}
.step-tab-dot.crashed,
.step-pane-dot.crashed {
  background: var(--status-red);
}
.step-tab-dot.stopped,
.step-pane-dot.stopped {
  background: var(--sidebar-muted);
}

.panel-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.panel-body.split {
  display: grid;
  grid-auto-rows: 1fr;
  gap: 1px;
  background: rgba(244, 240, 232, 0.14);
}

.step-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
  background: var(--ink);
}

.step-pane-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  background: rgba(244, 240, 232, 0.05);
}

.step-pane-name {
  font: 600 12px var(--font-sans);
  color: var(--ivory);
}

.step-pane-cwd {
  font: 400 11px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--sidebar-muted);
}

.step-pane-status {
  margin-left: auto;
  font: 500 10.5px var(--font-sans);
  color: var(--sidebar-muted);
}

.restart-btn {
  flex: none;
  font-size: 13px;
  line-height: 1;
  color: var(--sidebar-muted);
  background: none;
  border: none;
  cursor: pointer;
  padding: 2px 4px;
}

.restart-btn:hover {
  color: var(--ivory);
}

.step-output {
  flex: 1;
  min-height: 0;
  overflow: auto;
  margin: 0;
  padding: 10px 14px 16px;
  font: 400 12px ui-monospace, 'IBM Plex Mono', monospace;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  color: #e4dcc9;
}

/* Dark-context scrollbars — same formula as the sidebar's in App.vue, reused here since the
   terminal panel shares the same dark ink background. */
.step-output::-webkit-scrollbar {
  width: 8px;
}
.step-output::-webkit-scrollbar-track {
  background: transparent;
}
.step-output::-webkit-scrollbar-thumb {
  background: rgba(244, 240, 232, 0.16);
  border-radius: 6px;
}
.step-output::-webkit-scrollbar-thumb:hover {
  background: rgba(244, 240, 232, 0.32);
}

.step-tabs::-webkit-scrollbar {
  height: 6px;
}
.step-tabs::-webkit-scrollbar-track {
  background: transparent;
}
.step-tabs::-webkit-scrollbar-thumb {
  background: rgba(244, 240, 232, 0.16);
  border-radius: 6px;
}
.step-tabs::-webkit-scrollbar-thumb:hover {
  background: rgba(244, 240, 232, 0.32);
}
</style>
