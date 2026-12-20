<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import Icon from './Icon.vue';
import { useActions } from '../composables/useActions.js';
import { useRepos } from '../composables/useRepos.js';
import { useSession } from '../composables/useSession.js';
import { describeFailures, failureHints } from '../lib/gitFailure.js';

const props = defineProps({
  repo: { type: Object, required: true },
});

const { isPending, runAction } = useActions();
const { applyActionResult } = useRepos();
const { startAction, lastError } = useSession();

// Everything except the two built-ins is a session action: test/build/deploy/start and any custom
// action (pack, bench…) the repo defines.
const BUILTIN_KEYS = ['push', 'fetch', 'pull'];
const isSessionAction = (key) => !BUILTIN_KEYS.includes(key);

const open = ref(false);
const root = ref(null);
// Keyed by action key -> { exitCode, stdout, stderr, expanded } | undefined — push/fetch only;
// session actions stream to the terminal panel instead, see docs/actions.md.
const results = reactive({});
// Keyed by action key -> boolean, true only for the brief POST round-trip that starts a session
// (not for the session's whole lifetime — the one-session-per-repo rule is what actually prevents
// a second run, not a disabled button; see session-manager.js's concurrency gate).
const starting = reactive({});

// Push/fetch are always offered — they're built-in, remote-fan-out actions with no per-repo
// configuration. Every other action only shows up once it resolves to a non-empty step list for
// this repo (repo.actions, resolved server-side, built-ins first — see docs/actions.md); an
// empty/absent array means "hidden", not "would run nothing successfully".
const items = computed(() => {
  const configured = Object.entries(props.repo.actions ?? {})
    .filter(([, steps]) => steps?.length > 0)
    .map(([key]) => ({
      key,
      label: key.charAt(0).toUpperCase() + key.slice(1),
      fromRepo: props.repo.actionSources?.[key] === 'repo',
    }));
  // Pull (fast-forward only) is offered once the branch has an upstream to pull from.
  const behind = props.repo.upstreamBehind;
  const pull = props.repo.upstream
    ? [{ key: 'pull', label: behind > 0 ? `Pull ↓${behind} (fast-forward)` : 'Pull (fast-forward)', builtin: true }]
    : [];
  return [
    { key: 'push', label: 'Push', builtin: true },
    { key: 'fetch', label: 'Fetch remotes', builtin: true },
    ...pull,
    ...configured,
  ];
});

function toggle() {
  open.value = !open.value;
}

function onClickAway(e) {
  if (!root.value?.contains(e.target)) open.value = false;
}

onMounted(() => document.addEventListener('mousedown', onClickAway));
onBeforeUnmount(() => document.removeEventListener('mousedown', onClickAway));

async function runItem(item) {
  if (isSessionAction(item.key)) {
    starting[item.key] = true;
    try {
      const { ok, needsTrust } = await startAction(props.repo.path, item.key);
      // On success the terminal panel takes over — close the dropdown so it's out of the way, and
      // likewise when the approval dialog for .repocafe.json commands takes over. On a
      // conflict/error, lastError renders inline below and the dropdown stays open.
      if (ok || needsTrust) open.value = false;
    } finally {
      starting[item.key] = false;
    }
    return;
  }

  results[item.key] = { ...(results[item.key] ?? {}), expanded: false };
  try {
    const result = await runAction(props.repo.path, item.key);
    // A failure opens its details straight away — the reason is the useful part.
    results[item.key] = { ...result, expanded: result.exitCode !== 0 && !!result.failures?.length };
    applyActionResult(props.repo.path, result);
  } catch (err) {
    results[item.key] = { exitCode: 1, stdout: '', stderr: err.message, expanded: false };
  }
}

function toggleExpanded(item) {
  const r = results[item.key];
  if (!r) return;
  r.expanded = !r.expanded;
}
</script>

<template>
  <span ref="root" class="actions-menu">
    <button class="trigger" @click="toggle" title="Actions" aria-label="Actions"><Icon name="zap" /></button>

    <div v-if="open" class="menu">
      <p v-if="lastError" class="session-warning">{{ lastError }}</p>

      <div v-for="item in items" :key="item.key" class="menu-item-wrap">
        <button
          class="menu-item"
          :class="{ builtin: item.builtin }"
          :disabled="isSessionAction(item.key) ? starting[item.key] : isPending(repo.path, item.key)"
          @click="runItem(item)"
        >
          <span
            v-if="isSessionAction(item.key) ? starting[item.key] : isPending(repo.path, item.key)"
            class="spinner"
            aria-hidden="true"
          ></span>
          <span class="menu-label">{{ item.label }}</span>
          <span v-if="item.fromRepo" class="repo-tag" title="Defined in the repo's .repocafe.json">repo</span>
          <span
            v-if="!isSessionAction(item.key) && results[item.key] && results[item.key].exitCode !== undefined"
            class="result-badge"
            :class="results[item.key].exitCode === 0 ? 'ok' : 'fail'"
            @click.stop="toggleExpanded(item)"
          >
            {{ results[item.key].exitCode === 0 ? '✓' : '✕' }}
          </span>
        </button>

        <div
          v-if="!isSessionAction(item.key) && results[item.key]?.expanded && (results[item.key].stdout || results[item.key].stderr)"
          class="result-detail"
        >
          <div v-if="results[item.key].failures?.length" class="failure">
            <strong>{{ describeFailures(results[item.key].failures) }}</strong>
            <p v-for="h in failureHints(results[item.key].failures)" :key="h">{{ h }}</p>
          </div>
          <pre v-if="results[item.key].stdout">{{ results[item.key].stdout }}</pre>
          <pre v-if="results[item.key].stderr" class="stderr">{{ results[item.key].stderr }}</pre>
        </div>
      </div>
    </div>
  </span>
</template>

<style scoped>
.actions-menu {
  position: relative;
  display: inline-flex;
}

.trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid #c4b69e;
  background: transparent;
  color: var(--ink);
  border-radius: 7px;
  padding: 7px 11px;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.trigger:hover {
  background: rgba(179, 146, 104, 0.14);
}

.menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 20;
  min-width: 190px;
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(45, 32, 22, 0.18);
  padding: 6px;
}

.session-warning {
  margin: 0 0 6px;
  padding: 7px 9px;
  font: 500 11.5px var(--font-sans);
  color: var(--critical);
  background: #f8ece5;
  border-radius: 6px;
  line-height: 1.4;
}

.menu-item-wrap + .menu-item-wrap {
  border-top: 1px solid var(--border);
  margin-top: 2px;
  padding-top: 2px;
}

.menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  font: 500 12.5px var(--font-sans);
  color: var(--ink);
  background: none;
  border: none;
  border-radius: 6px;
  padding: 8px 9px;
  cursor: pointer;
  text-align: left;
}

.menu-item:hover {
  background: rgba(179, 146, 104, 0.14);
}

.menu-item:disabled {
  opacity: 0.6;
  cursor: default;
}

.menu-item.builtin {
  color: var(--accent);
}

.repo-tag {
  font: 600 9.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--accent);
  border: 1px solid currentColor;
  border-radius: 3px;
  padding: 0 4px;
}

.failure {
  margin-bottom: 6px;
  font: 400 11.5px var(--font-sans);
  color: var(--critical);
  white-space: normal;
}

.failure p {
  margin: 3px 0 0;
  color: var(--body-text);
  line-height: 1.4;
}

.menu-label {
  flex: 1;
}

.result-badge {
  font-size: 11px;
  line-height: 1;
  border-radius: 999px;
  padding: 2px 6px;
  cursor: pointer;
}

.result-badge.ok {
  color: var(--success);
  background: #edf2e8;
}

.result-badge.fail {
  color: var(--critical);
  background: #f8ece5;
}

.spinner {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid currentColor;
  border-top-color: transparent;
  animation: spin 0.7s linear infinite;
  flex: none;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.result-detail {
  padding: 2px 9px 8px;
}

.result-detail pre {
  max-height: 140px;
  overflow: auto;
  background: rgba(45, 32, 22, 0.04);
  border-radius: 6px;
  padding: 8px 10px;
  margin: 4px 0 0;
  font-size: 11.5px;
  white-space: pre-wrap;
  word-break: break-word;
}

.result-detail pre.stderr {
  color: var(--critical);
}
</style>
