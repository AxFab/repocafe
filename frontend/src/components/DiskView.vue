<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRepos } from '../composables/useRepos.js';
import { useDisk } from '../composables/useDisk.js';
import { useSession } from '../composables/useSession.js';
import { useSettings } from '../composables/useSettings.js';
import { formatBytes } from '../lib/bytes.js';
import { relativeTime } from '../lib/relativeTime.js';
import { isCold } from '../lib/repoFilters.js';

// Build folders (node_modules, target, bin/obj, dist…) per repo, by the stack of each tracked
// path, and freeing them. Archived and gone-cold repos are the usual suspects, so they can be
// selected in one click. Everything is re-checked in the main process before deleting.
const { repos } = useRepos();
const { usage, rebuildHints, measuring, totalFreeable, loadDisk, measure, free } = useDisk();
const { sessionOf } = useSession();
const { showNotice } = useSettings();

const selected = ref(new Set());
const confirmOpen = ref(false);
const freeing = ref(false);

onMounted(loadDisk);

const isIdle = (r) => r.archived || isCold(r);
const running = (r) => sessionOf(r.path)?.status === 'running';

const rows = computed(() =>
  repos.value
    .map((repo) => ({ repo, u: usage.value[repo.path] ?? null }))
    .sort((a, b) => (b.u?.freeableBytes ?? -1) - (a.u?.freeableBytes ?? -1) || a.repo.name.localeCompare(b.repo.name))
);
const measured = computed(() => rows.value.filter((r) => r.u));
const unmeasured = computed(() => rows.value.filter((r) => !r.u));
const idleFreeable = computed(() =>
  measured.value.filter((r) => isIdle(r.repo)).reduce((n, r) => n + r.u.freeableBytes, 0)
);
const withSpace = computed(() => measured.value.filter((r) => r.u.freeableBytes > 0));

const selectedRows = computed(() => withSpace.value.filter((r) => selected.value.has(r.repo.path)));
const selectedBytes = computed(() => selectedRows.value.reduce((n, r) => n + r.u.freeableBytes, 0));

function toggle(path) {
  const next = new Set(selected.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  selected.value = next;
}

function selectIdle() {
  selected.value = new Set(withSpace.value.filter((r) => isIdle(r.repo) && !running(r.repo)).map((r) => r.repo.path));
}

function measureAll() {
  measure(repos.value.map((r) => r.path));
}

function freeOne(path) {
  selected.value = new Set([path]);
  confirmOpen.value = true;
}

// The stacks of the folders about to go, for "how to get them back" in the dialog.
const stacksInSelection = computed(() => [
  ...new Set(selectedRows.value.flatMap((r) => r.u.dirs.filter((d) => d.freeable).map((d) => d.stack))),
]);

async function confirmFree() {
  freeing.value = true;
  let bytes = 0;
  const problems = [];
  for (const { repo, u } of selectedRows.value) {
    try {
      const result = await free(repo.path, u.dirs.filter((d) => d.freeable).map((d) => d.rel));
      bytes += result.freed.reduce((n, f) => n + f.bytes, 0);
      for (const s of result.skipped) problems.push(`${repo.name}/${s.rel}: ${s.reason}`);
    } catch (err) {
      problems.push(`${repo.name}: ${err.message}`);
    }
  }
  freeing.value = false;
  confirmOpen.value = false;
  selected.value = new Set();
  showNotice(
    problems.length ? `Freed ${formatBytes(bytes)} — skipped: ${problems.join('; ')}` : `Freed ${formatBytes(bytes)}`,
    problems.length ? 'error' : 'info'
  );
}

function coldLabel(repo) {
  if (repo.archived) return 'archived';
  if (isCold(repo)) return `cold · ${relativeTime(repo.lastCommitDate)}`;
  return null;
}
</script>

<template>
  <div class="disk">
    <div class="summary">
      <div class="figures">
        <div class="figure">
          <span class="big">{{ formatBytes(totalFreeable) }}</span>
          <span class="label">freeable in {{ withSpace.length }} repo{{ withSpace.length === 1 ? '' : 's' }}</span>
        </div>
        <div class="figure">
          <span class="big">{{ formatBytes(idleFreeable) }}</span>
          <span class="label">of it in repos gone cold or archived</span>
        </div>
      </div>
      <div class="actions">
        <button class="btn" :disabled="!!measuring" @click="measureAll">
          <span v-if="measuring" class="spinner" aria-hidden="true"></span>
          {{ measuring ? `Measuring ${measuring.done}/${measuring.total}…` : measured.length ? 'Measure again' : 'Measure all repos' }}
        </button>
        <button class="btn" :disabled="!idleFreeable" @click="selectIdle">Select cold &amp; archived</button>
        <button class="btn danger" :disabled="!selectedRows.length" @click="confirmOpen = true">
          Free {{ selectedRows.length ? formatBytes(selectedBytes) : '' }}
        </button>
      </div>
    </div>

    <p v-if="!measured.length && !measuring" class="empty">
      Nothing measured yet. Measuring walks each repo's build folders (node_modules, target, bin/obj,
      dist… depending on its stack) — it can take a minute on a big machine, and the result is kept.
    </p>

    <ul class="rows">
      <li v-for="{ repo, u } in withSpace" :key="repo.path" class="row" :class="{ selected: selected.has(repo.path) }">
        <input
          type="checkbox"
          :checked="selected.has(repo.path)"
          :disabled="running(repo)"
          :title="running(repo) ? 'A session is running in this repo' : ''"
          @change="toggle(repo.path)"
        />
        <div class="main">
          <div class="title">
            <span class="name">{{ repo.name }}</span>
            <span v-if="coldLabel(repo)" class="idle">{{ coldLabel(repo) }}</span>
            <span class="when">measured {{ relativeTime(u.measuredAt) }}</span>
          </div>
          <div class="dirs">
            <span
              v-for="d in u.dirs"
              :key="d.rel"
              class="dir"
              :class="{ locked: !d.freeable }"
              :title="d.freeable ? `${d.stack} build output` : `Kept: ${d.reason}`"
            >
              <code>{{ d.rel }}</code> {{ formatBytes(d.bytes) }}
            </span>
          </div>
        </div>
        <span class="size">{{ formatBytes(u.freeableBytes) }}</span>
        <button class="btn small" :disabled="running(repo)" @click="freeOne(repo.path)">Free</button>
      </li>
    </ul>

    <p v-if="measured.length && unmeasured.length" class="footnote">
      {{ unmeasured.length }} repo{{ unmeasured.length === 1 ? '' : 's' }} not measured yet.
      <button class="link" :disabled="!!measuring" @click="measure(unmeasured.map((r) => r.repo.path))">Measure them</button>
    </p>
    <p v-if="measured.length && !withSpace.length" class="empty">No build folder to free.</p>

    <div v-if="confirmOpen" class="backdrop" @mousedown.self="!freeing && (confirmOpen = false)">
      <div class="dialog" role="alertdialog">
        <h3>Free {{ formatBytes(selectedBytes) }}?</h3>
        <p class="desc">
          These folders are deleted for good — not moved to the Trash, which would keep the space
          taken. They only hold what your tools rebuild:
          <template v-for="(stack, i) in stacksInSelection" :key="stack">
            <strong>{{ rebuildHints[stack] ?? stack }}</strong><template v-if="i < stacksInSelection.length - 1">, </template>
          </template>.
          Folders git doesn't ignore, or that hold tracked files, are never touched.
        </p>
        <ul class="confirm-list">
          <li v-for="{ repo, u } in selectedRows" :key="repo.path">
            <span class="name">{{ repo.name }}</span>
            <span class="confirm-dirs">{{ u.dirs.filter((d) => d.freeable).map((d) => d.rel).join(', ') }}</span>
            <span class="size">{{ formatBytes(u.freeableBytes) }}</span>
          </li>
        </ul>
        <div class="dialog-actions">
          <button class="btn" :disabled="freeing" @click="confirmOpen = false">Cancel</button>
          <button class="btn danger solid" :disabled="freeing" @click="confirmFree">
            {{ freeing ? 'Freeing…' : `Delete ${formatBytes(selectedBytes)}` }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.disk {
  max-width: 960px;
}

.summary {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding: 18px 0;
  border-top: 1px solid var(--border);
  flex-wrap: wrap;
}

.figures {
  display: flex;
  gap: 34px;
}

.figure {
  display: flex;
  flex-direction: column;
}

.big {
  font: 400 30px var(--font-serif);
  color: var(--ink);
}

.label {
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
}

.actions {
  display: flex;
  gap: 8px;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 600 12.5px var(--font-sans);
  color: var(--ink);
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 7px 12px;
  cursor: pointer;
  white-space: nowrap;
}

.btn:hover:not(:disabled) {
  border-color: var(--accent);
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn.danger {
  color: var(--critical);
}

.btn.danger.solid {
  background: var(--critical);
  border-color: var(--critical);
  color: #fff;
}

.btn.small {
  padding: 5px 10px;
  font-size: 12px;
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

.empty,
.footnote {
  font: 400 13px var(--font-sans);
  color: var(--muted);
  line-height: 1.5;
}

.link {
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--accent);
  cursor: pointer;
}

.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 0;
  border-top: 1px solid var(--border);
}

.row.selected {
  background: rgba(155, 60, 30, 0.04);
}

.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.title {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.name {
  font: 400 17px var(--font-serif);
  color: var(--ink);
}

.idle {
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--status-orange);
}

.when {
  font: 400 11.5px var(--font-sans);
  color: var(--low);
}

.dirs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dir {
  font: 400 12px var(--font-sans);
  color: var(--body-text);
  background: rgba(179, 146, 104, 0.12);
  border-radius: 999px;
  padding: 2px 9px;
}

.dir.locked {
  opacity: 0.5;
  text-decoration: line-through;
}

code {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
}

.size {
  font: 600 14px var(--font-sans);
  color: var(--ink);
  min-width: 70px;
  text-align: right;
}

.backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(45, 32, 22, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
}

.dialog {
  width: 560px;
  max-width: 92vw;
  max-height: 82vh;
  display: flex;
  flex-direction: column;
  background: var(--card-bg);
  border-radius: 12px;
  padding: 22px 24px 18px;
  box-shadow: 0 16px 40px rgba(45, 32, 22, 0.28);
}

h3 {
  margin: 0 0 8px;
  font: 400 21px var(--font-serif);
  color: var(--ink);
}

.desc {
  margin: 0 0 12px;
  font: 400 13px var(--font-sans);
  color: var(--body-text);
  line-height: 1.5;
}

.confirm-list {
  list-style: none;
  margin: 0;
  padding: 6px 12px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
}

.confirm-list li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 5px 0;
  border-top: 1px solid var(--border);
}

.confirm-list li:first-child {
  border-top: none;
}

.confirm-dirs {
  flex: 1;
  min-width: 0;
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
