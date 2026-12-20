<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRepos } from '../composables/useRepos.js';
import { useSettings } from '../composables/useSettings.js';

// "What did I touch this week" across every repo (electron/lib/activity.js): grouped by day, then
// repo, with a per-namespace summary — a namespace is often a client — and a copy as text or
// Markdown for a timesheet.
const { repos } = useRepos();
const { showNotice } = useSettings();
const emit = defineEmits(['open-settings']);

const RANGES = [
  { key: 'this-week', label: 'This week' },
  { key: 'last-week', label: 'Last week' },
  { key: 'last-7', label: 'Last 7 days' },
  { key: 'this-month', label: 'This month' },
  { key: 'last-month', label: 'Last month' },
  { key: 'custom', label: 'Custom…' },
];

const rangeKey = ref('this-week');
const customFrom = ref('');
const customTo = ref('');
const loading = ref(false);
const error = ref(null);
const commits = ref([]);
const identities = ref([]);

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const toInput = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The selected range as local-midnight [since, until). Weeks start on Monday. */
const range = computed(() => {
  const today = startOfDay(new Date());
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  switch (rangeKey.value) {
    case 'last-week':
      return { since: addDays(monday, -7), until: monday };
    case 'last-7':
      return { since: addDays(today, -6), until: addDays(today, 1) };
    case 'this-month':
      return { since: new Date(today.getFullYear(), today.getMonth(), 1), until: addDays(today, 1) };
    case 'last-month':
      return {
        since: new Date(today.getFullYear(), today.getMonth() - 1, 1),
        until: new Date(today.getFullYear(), today.getMonth(), 1),
      };
    case 'custom': {
      const from = customFrom.value ? new Date(`${customFrom.value}T00:00`) : monday;
      const to = customTo.value ? addDays(new Date(`${customTo.value}T00:00`), 1) : addDays(today, 1);
      return { since: from, until: to };
    }
    default:
      return { since: monday, until: addDays(today, 1) };
  }
});

async function load() {
  loading.value = true;
  error.value = null;
  try {
    const result = await window.repocafe.getActivity({
      since: range.value.since.toISOString(),
      until: range.value.until.toISOString(),
    });
    if (result.error) throw new Error(result.error);
    commits.value = result.commits;
    identities.value = result.identities;
  } catch (err) {
    error.value = err.message;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  const today = new Date();
  customTo.value = toInput(today);
  customFrom.value = toInput(addDays(today, -13));
  load();
});
watch([rangeKey, customFrom, customTo], load);

const repoByPath = computed(() => Object.fromEntries(repos.value.map((r) => [r.path, r])));
const repoName = (path) => repoByPath.value[path]?.name ?? path.split('/').pop();
const namespaceOf = (path) => repoByPath.value[path]?.namespace || 'default';
const dayKey = (iso) => toInput(new Date(iso));

/** [{ day, label, repos: [{ path, name, namespace, commits: [...] }] }], oldest day first. */
const days = computed(() => {
  const byDay = new Map();
  for (const c of [...commits.value].reverse()) {
    const key = dayKey(c.date);
    if (!byDay.has(key)) byDay.set(key, new Map());
    const repoMap = byDay.get(key);
    if (!repoMap.has(c.repoPath)) repoMap.set(c.repoPath, []);
    repoMap.get(c.repoPath).push(c);
  }
  return [...byDay.entries()].map(([day, repoMap]) => ({
    day,
    label: new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
    repos: [...repoMap.entries()].map(([path, list]) => ({
      path,
      name: repoName(path),
      namespace: namespaceOf(path),
      commits: list,
    })),
  }));
});

/** Per namespace (or repo): days with at least one commit, and commits. */
function summarize(keyOf) {
  const map = new Map();
  for (const c of commits.value) {
    const key = keyOf(c);
    if (!map.has(key)) map.set(key, { key, days: new Set(), commits: 0 });
    const e = map.get(key);
    e.days.add(dayKey(c.date));
    e.commits++;
  }
  return [...map.values()]
    .map((e) => ({ key: e.key, days: e.days.size, commits: e.commits }))
    .sort((a, b) => b.days - a.days || b.commits - a.commits);
}
const byNamespace = computed(() => summarize((c) => namespaceOf(c.repoPath)));
const byRepo = computed(() => summarize((c) => repoName(c.repoPath)));
const activeDays = computed(() => new Set(commits.value.map((c) => dayKey(c.date))).size);

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const isMainline = (b) => !b || ['main', 'master', 'HEAD', 'develop', 'trunk'].includes(b) || /\/(main|master|develop)$/.test(b);

const rangeLabel = computed(() => {
  const opts = { day: 'numeric', month: 'short', year: 'numeric' };
  return `${range.value.since.toLocaleDateString(undefined, opts)} – ${addDays(range.value.until, -1).toLocaleDateString(undefined, opts)}`;
});

function asText(markdown) {
  const lines = [];
  lines.push(markdown ? `# Activity — ${rangeLabel.value}` : `Activity — ${rangeLabel.value}`);
  lines.push('');
  lines.push(markdown ? '## Summary' : 'Summary');
  for (const n of byNamespace.value) {
    lines.push(`${markdown ? '- ' : '  '}${n.key}: ${n.days} day${n.days === 1 ? '' : 's'}, ${n.commits} commit${n.commits === 1 ? '' : 's'}`);
  }
  for (const d of days.value) {
    lines.push('');
    lines.push(markdown ? `## ${d.label}` : d.label);
    for (const r of d.repos) {
      lines.push(markdown ? `- **${r.name}** (${r.namespace})` : `  ${r.name} (${r.namespace})`);
      for (const c of r.commits) {
        const branch = isMainline(c.branch) ? '' : ` [${c.branch}]`;
        lines.push(`${markdown ? '  - ' : '    - '}${c.subject}${branch}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

async function copy(markdown) {
  const result = await window.repocafe.copyText(asText(markdown));
  showNotice(result.error ? result.error : `Copied as ${markdown ? 'Markdown' : 'text'}`, result.error ? 'error' : 'info');
}
</script>

<template>
  <div class="activity">
    <div class="toolbar">
      <div class="ranges">
        <button
          v-for="r in RANGES"
          :key="r.key"
          class="range"
          :class="{ active: rangeKey === r.key }"
          @click="rangeKey = r.key"
        >{{ r.label }}</button>
      </div>
      <div v-if="rangeKey === 'custom'" class="custom">
        <input v-model="customFrom" type="date" />
        <span>→</span>
        <input v-model="customTo" type="date" />
      </div>
      <div class="copy">
        <button class="btn" :disabled="!commits.length" @click="copy(false)">Copy as text</button>
        <button class="btn" :disabled="!commits.length" @click="copy(true)">Copy as Markdown</button>
      </div>
    </div>

    <p class="who">
      {{ rangeLabel }} · commits by
      <template v-if="identities.length">
        <code v-for="(id, i) in identities" :key="id">{{ id }}<template v-if="i < identities.length - 1">, </template></code>
      </template>
      <em v-else>nobody — no user.email is configured</em>
      on every branch, merges left out.
      <button class="link" @click="emit('open-settings')">Add an identity</button>
    </p>

    <p v-if="error" class="empty error">{{ error }}</p>
    <p v-else-if="loading && !commits.length" class="empty">Reading history…</p>
    <p v-else-if="!commits.length" class="empty">No commit in this period.</p>

    <template v-else>
      <div class="stats">
        <div class="stat"><span class="big">{{ commits.length }}</span> commits</div>
        <div class="stat"><span class="big">{{ byRepo.length }}</span> repos</div>
        <div class="stat"><span class="big">{{ activeDays }}</span> active days</div>
      </div>

      <div class="summaries">
        <table>
          <thead><tr><th>Namespace</th><th>Days</th><th>Commits</th></tr></thead>
          <tbody>
            <tr v-for="n in byNamespace" :key="n.key"><td>{{ n.key }}</td><td>{{ n.days }}</td><td>{{ n.commits }}</td></tr>
          </tbody>
        </table>
        <table>
          <thead><tr><th>Repo</th><th>Days</th><th>Commits</th></tr></thead>
          <tbody>
            <tr v-for="r in byRepo" :key="r.key"><td>{{ r.key }}</td><td>{{ r.days }}</td><td>{{ r.commits }}</td></tr>
          </tbody>
        </table>
      </div>

      <section v-for="d in days" :key="d.day" class="day">
        <h3>{{ d.label }}</h3>
        <div v-for="r in d.repos" :key="r.path" class="repo">
          <div class="repo-head">
            <span class="repo-name">{{ r.name }}</span>
            <span class="repo-ns">{{ r.namespace }}</span>
            <span class="repo-count">{{ r.commits.length }}</span>
          </div>
          <ul>
            <li v-for="c in r.commits" :key="c.hash">
              <span class="time">{{ time(c.date) }}</span>
              <span class="subject">{{ c.subject }}</span>
              <span v-if="!isMainline(c.branch)" class="branch">{{ c.branch }}</span>
            </li>
          </ul>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.activity {
  max-width: 900px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 16px 0 10px;
  border-top: 1px solid var(--border);
}

.ranges {
  display: flex;
  gap: 2px;
  background: rgba(179, 146, 104, 0.12);
  border-radius: 8px;
  padding: 3px;
}

.range {
  font: 500 12.5px var(--font-sans);
  color: var(--body-text);
  background: none;
  border: none;
  border-radius: 6px;
  padding: 6px 10px;
  cursor: pointer;
}

.range.active {
  background: var(--card-bg);
  color: var(--ink);
  box-shadow: 0 1px 3px rgba(45, 32, 22, 0.12);
}

.custom {
  display: flex;
  align-items: center;
  gap: 6px;
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
}

.custom input {
  font: 400 12.5px var(--font-sans);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 4px 6px;
  background: #fff;
  color: var(--ink);
}

.copy {
  margin-left: auto;
  display: flex;
  gap: 6px;
}

.btn {
  font: 600 12px var(--font-sans);
  color: var(--ink);
  background: var(--card-bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 6px 11px;
  cursor: pointer;
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.who {
  margin: 0 0 16px;
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
  line-height: 1.5;
}

code {
  font: 400 12px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
}

.link {
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--accent);
  cursor: pointer;
}

.empty {
  font: 400 13px var(--font-sans);
  color: var(--muted);
}

.empty.error {
  color: var(--critical);
}

.stats {
  display: flex;
  gap: 28px;
  margin-bottom: 14px;
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
}

.big {
  font: 400 26px var(--font-serif);
  color: var(--ink);
  margin-right: 4px;
}

.summaries {
  display: flex;
  gap: 24px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

table {
  border-collapse: collapse;
  font: 400 12.5px var(--font-sans);
  color: var(--body-text);
  min-width: 260px;
}

th {
  text-align: left;
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--muted);
  padding: 4px 14px 4px 0;
  border-bottom: 1px solid var(--border);
}

td {
  padding: 4px 14px 4px 0;
  border-bottom: 1px solid rgba(221, 211, 194, 0.5);
}

td:not(:first-child),
th:not(:first-child) {
  text-align: right;
}

.day {
  padding: 14px 0 4px;
  border-top: 1px solid var(--border);
  margin-top: 14px;
}

h3 {
  margin: 0 0 8px;
  font: 400 18px var(--font-serif);
  color: var(--ink);
  text-transform: capitalize;
}

.repo {
  margin: 0 0 10px;
}

.repo-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.repo-name {
  font: 600 13px var(--font-sans);
  color: var(--ink);
}

.repo-ns {
  font: 500 11px var(--font-sans);
  color: var(--accent);
}

.repo-count {
  font: 400 11.5px var(--font-sans);
  color: var(--low);
}

ul {
  list-style: none;
  margin: 3px 0 0;
  padding: 0 0 0 2px;
}

li {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 2px 0;
  font: 400 13px var(--font-sans);
  color: var(--body-text);
}

.time {
  flex: none;
  min-width: 42px;
  white-space: nowrap;
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--low);
}

.subject {
  min-width: 0;
}

.branch {
  flex: none;
  font: 400 11px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--accent);
  background: rgba(179, 146, 104, 0.12);
  border-radius: 4px;
  padding: 0 5px;
}
</style>
