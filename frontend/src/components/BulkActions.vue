<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { useBulk, pullPlan } from '../composables/useBulk.js';
import { useSettings } from '../composables/useSettings.js';
import { BLOCKER_LABELS } from '../lib/pull.js';
import { describeFailures, failureHints } from '../lib/gitFailure.js';

// "Fetch" then "Pull" for every repo in the current list. Fetch is read-only and starts at once;
// Pull first shows exactly which repos would be fast-forwarded and which are skipped and why.
const props = defineProps({
  repos: { type: Array, required: true }, // the repos currently listed
  scopeAll: { type: Boolean, default: true }, // true when the list is every repo
});

const { bulk, fetchAll, pullAll, clearReport } = useBulk();
const { showNotice } = useSettings();
const panelOpen = ref(false);
const root = ref(null);

const fetchable = computed(() => props.repos.filter((r) => r.hasRemote));
const plan = computed(() => pullPlan(props.repos));

const fetchLabel = computed(() => {
  if (bulk.running === 'fetch') return `Fetching ${bulk.done}/${bulk.total}…`;
  return props.scopeAll ? 'Fetch all' : `Fetch ${fetchable.value.length}`;
});

const pullLabel = computed(() => {
  if (bulk.running === 'pull') return `Pulling ${bulk.done}/${bulk.total}…`;
  return plan.value.ready.length ? `Pull ${plan.value.ready.length}` : 'Pull';
});

async function onFetch() {
  panelOpen.value = false;
  const report = await fetchAll(fetchable.value);
  if (!report) return;
  const behind = pullPlan(props.repos).ready.length;
  const bits = [`Fetched ${report.ok.length} repo${report.ok.length === 1 ? '' : 's'}`];
  if (behind) bits.push(`${behind} can be fast-forwarded`);
  if (report.failed.length) bits.push(`${report.failed.length} failed`);
  showNotice(bits.join(' · '), report.failed.length ? 'error' : 'info');
  if (report.failed.length) panelOpen.value = true; // the panel lists what failed
}

function onPullClick() {
  clearReport();
  panelOpen.value = !panelOpen.value;
}

async function onConfirmPull() {
  await pullAll(plan.value.ready);
}

const report = computed(() => bulk.report);
// One explanation per kind of failure (e.g. how to set up credentials), not one per repo.
const reportHints = computed(() => failureHints((report.value?.failed ?? []).flatMap((f) => f.failures ?? [])));

function onClickAway(e) {
  if (panelOpen.value && !root.value?.contains(e.target)) panelOpen.value = false;
}
onMounted(() => document.addEventListener('mousedown', onClickAway));
onBeforeUnmount(() => document.removeEventListener('mousedown', onClickAway));

function behindText(repo) {
  return `↓${repo.upstreamBehind} from ${repo.upstream}`;
}
</script>

<template>
  <div ref="root" class="bulk">
    <button
      class="bulk-btn"
      :disabled="!!bulk.running || fetchable.length === 0"
      :title="`git fetch every checked remote of ${fetchable.length} repo(s)`"
      @click="onFetch"
    >
      <span v-if="bulk.running === 'fetch'" class="spinner" aria-hidden="true"></span>
      {{ fetchLabel }}
    </button>
    <button
      class="bulk-btn"
      :class="{ ready: plan.ready.length > 0 }"
      :disabled="!!bulk.running"
      title="Fast-forward every clean repo that is behind its upstream"
      @click="onPullClick"
    >
      <span v-if="bulk.running === 'pull'" class="spinner" aria-hidden="true"></span>
      {{ pullLabel }}
    </button>

    <div v-if="panelOpen" class="bulk-panel">
      <!-- After a run: what happened -->
      <template v-if="report && !bulk.running">
        <h4>{{ report.kind === 'pull' ? 'Pull' : 'Fetch' }} finished</h4>
        <p class="summary">
          {{ report.ok.length }} {{ report.kind === 'pull' ? 'fast-forwarded' : 'fetched' }}<template
            v-if="report.skipped.length"
          > · {{ report.skipped.length }} skipped</template><template v-if="report.failed.length">
            · {{ report.failed.length }} failed</template>
        </p>
        <ul v-if="report.failed.length || report.skipped.length" class="rows">
          <li v-for="f in report.failed" :key="f.repo.path" class="row fail">
            <span class="name">{{ f.repo.name }}</span>
            <span class="why" :title="f.error">{{
              f.failures?.length ? describeFailures(f.failures) : f.error.split('\n').filter(Boolean).pop() || 'failed'
            }}</span>
          </li>
          <li v-for="s in report.skipped" :key="s.repo.path" class="row">
            <span class="name">{{ s.repo.name }}</span>
            <span class="why">{{ BLOCKER_LABELS[s.reason] ?? s.reason }}</span>
          </li>
        </ul>
        <ul v-if="reportHints.length" class="hints">
          <li v-for="h in reportHints" :key="h">{{ h }}</li>
        </ul>
        <div class="panel-actions">
          <button class="btn" @click="panelOpen = false">Close</button>
        </div>
      </template>

      <!-- Before a pull: the plan -->
      <template v-else-if="!bulk.running">
        <h4>Pull — fast-forward only</h4>
        <p class="summary">
          Moves each clean branch to its upstream as last fetched. Nothing is merged or rebased, and
          a repo with local changes or local commits is left alone. Fetch first for fresh results.
        </p>
        <template v-if="plan.ready.length">
          <span class="group">Will fast-forward</span>
          <ul class="rows">
            <li v-for="r in plan.ready" :key="r.path" class="row">
              <span class="name">{{ r.name }}</span>
              <span class="why mono">{{ r.branch }} {{ behindText(r) }}</span>
            </li>
          </ul>
        </template>
        <p v-else class="summary empty">No repo in this list is behind its upstream with a clean tree.</p>
        <template v-if="plan.blocked.length">
          <span class="group">Behind, but skipped</span>
          <ul class="rows">
            <li v-for="b in plan.blocked" :key="b.repo.path" class="row">
              <span class="name">{{ b.repo.name }}</span>
              <span class="why">{{ BLOCKER_LABELS[b.reason] ?? b.reason }}</span>
            </li>
          </ul>
        </template>
        <div class="panel-actions">
          <button class="btn" @click="panelOpen = false">Cancel</button>
          <button class="btn primary" :disabled="plan.ready.length === 0" @click="onConfirmPull">
            Fast-forward {{ plan.ready.length }} repo{{ plan.ready.length === 1 ? '' : 's' }}
          </button>
        </div>
      </template>

      <p v-else class="summary">Working… {{ bulk.done }}/{{ bulk.total }}</p>
    </div>
  </div>
</template>

<style scoped>
.bulk {
  position: relative;
  display: flex;
  gap: 6px;
  margin-left: auto;
  margin-right: 12px;
}

.bulk-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 600 12px var(--font-sans);
  color: var(--ink);
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 6px 11px;
  cursor: pointer;
  white-space: nowrap;
}

.bulk-btn:hover:not(:disabled) {
  border-color: var(--accent);
}

.bulk-btn.ready {
  border-color: var(--accent);
  background: rgba(179, 146, 104, 0.14);
}

.bulk-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.spinner {
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--border);
  border-top-color: var(--ink);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.bulk-panel {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  width: 440px;
  max-height: 60vh;
  overflow-y: auto;
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(45, 32, 22, 0.2);
  padding: 14px 16px;
}

h4 {
  margin: 0 0 4px;
  font: 400 17px var(--font-serif);
  color: var(--ink);
}

.summary {
  margin: 0 0 10px;
  font: 400 12.5px var(--font-sans);
  color: var(--body-text);
  line-height: 1.45;
}

.summary.empty {
  color: var(--muted);
}

.group {
  display: block;
  margin: 8px 0 4px;
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.8px;
  text-transform: uppercase;
  color: var(--muted);
}

.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 5px 0;
  border-top: 1px solid var(--border);
  font: 400 12.5px var(--font-sans);
}

.row:first-child {
  border-top: none;
}

.name {
  font-family: var(--font-serif);
  font-size: 14px;
  color: var(--ink);
}

.why {
  color: var(--muted);
  text-align: right;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.why.mono {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
}

.row.fail .why {
  color: var(--critical);
}

.hints {
  margin: 10px 0 0;
  padding: 8px 10px 8px 24px;
  background: rgba(155, 60, 30, 0.07);
  border-radius: 7px;
  font: 400 12px var(--font-sans);
  color: var(--body-text);
  line-height: 1.45;
}

.panel-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.btn {
  font: 600 12px var(--font-sans);
  color: var(--ink);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 7px 12px;
  cursor: pointer;
}

.btn.primary {
  background: var(--sidebar-bg);
  border-color: var(--sidebar-bg);
  color: var(--sidebar-text);
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
