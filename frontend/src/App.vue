<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import RepoCard from './components/RepoCard.vue';
import TerminalPanel from './components/TerminalPanel.vue';
import SettingsView from './components/SettingsView.vue';
import CommandPalette from './components/CommandPalette.vue';
import TrustDialog from './components/TrustDialog.vue';
import BulkActions from './components/BulkActions.vue';
import DiskView from './components/DiskView.vue';
import ActivityView from './components/ActivityView.vue';
import { useDisk } from './composables/useDisk.js';
import { formatBytes } from './lib/bytes.js';
import Icon from './components/Icon.vue';
import { useRepos } from './composables/useRepos.js';
import { useSession } from './composables/useSession.js';
import { useSettings } from './composables/useSettings.js';
import { VIEWS, PRIORITY_RANK } from './lib/repoFilters.js';

const {
  repos,
  loading,
  scanning,
  error,
  lastScannedAt,
  namespaces,
  viewCounts,
  fetchRepos,
  scanNow,
  fetchNamespaces,
  fetchStacks,
  subscribeLive,
  refreshOnFocus,
} = useRepos();
const { session, sessions, runningCount, panelOpen, panelWidth, connect: connectSession } = useSession();
const { settings, notice, loadSettings } = useSettings();

const paletteOpen = ref(false);
const searchText = ref('');
const searchInput = ref(null);

// The panel is fixed-position (so it can stay full-height and float above scrolling content —
// see TerminalPanel.vue) which means nothing reserves space for it automatically; without this,
// it simply overlaps whatever repo cards were underneath it, hiding their Edit/Actions buttons.
const contentStyle = computed(() =>
  panelOpen.value && session.value ? { marginRight: `${panelWidth.value}px` } : {}
);

const SESSION_STATUS_WORD = {
  running: 'running',
  finished: 'finished',
  failed: 'failed',
  crashed: 'crashed',
  stopped: 'stopped',
};

const sessionPillText = computed(() => {
  if (!session.value) return 'No session running';
  if (sessions.value.length > 1) {
    return runningCount.value
      ? `${runningCount.value} of ${sessions.value.length} sessions running`
      : `${sessions.value.length} sessions`;
  }
  const word = SESSION_STATUS_WORD[session.value.status] ?? session.value.status;
  return `${session.value.repoName} — ${session.value.action} ${word}`;
});

function openSessionPanel() {
  if (session.value) panelOpen.value = true;
}

// A filter is one of the built-in views, a namespace, or one scan folder — or the Settings screen.
const activeFilter = ref({ type: 'view', key: 'all' }); // { type: 'view'|'namespace'|'root'|'settings', key }
const showingSettings = computed(() => activeFilter.value.type === 'settings');
// Settings, Activity and Disk are screens of their own, not filtered repo lists.
const showingScreen = computed(() => ['settings', 'screen'].includes(activeFilter.value.type));
const { totalFreeable, loadDisk } = useDisk();

function openScreen(key) {
  activeFilter.value = { type: 'screen', key };
}
const sortBy = ref('priority'); // 'priority' | 'recent'

const NAV_ITEMS = [
  { key: 'all', label: 'All repos' },
  { key: 'attention', label: 'Needs attention' },
  { key: 'risk', label: 'At risk' },
  { key: 'cold', label: 'Gone cold' },
  { key: 'notes', label: 'Notes' },
  { key: 'archived', label: 'Archived' },
];

// Archived only appears once something is archived (or while it's the open view).
const navItems = computed(() =>
  NAV_ITEMS.filter(
    (item) =>
      item.key !== 'archived' ||
      viewCounts.value.archived > 0 ||
      (activeFilter.value.type === 'view' && activeFilter.value.key === 'archived')
  )
);

function selectView(key) {
  activeFilter.value = { type: 'view', key };
}

function selectNamespace(ns) {
  activeFilter.value = { type: 'namespace', key: ns };
}

function selectRoot(root) {
  activeFilter.value = { type: 'root', key: root };
}

function openSettings() {
  activeFilter.value = { type: 'settings', key: 'settings' };
}

// Scan folders, shown in the sidebar only once there's more than one to tell apart.
const scanRoots = computed(() => (settings.value?.scanRoots ?? []).map((r) => r.path));

function rootLabel(root) {
  return root.split(/[\\/]/).filter(Boolean).pop() || root;
}

const rootCounts = computed(() => {
  const counts = {};
  for (const r of repos.value) if (!r.archived) counts[r.root] = (counts[r.root] ?? 0) + 1;
  return counts;
});

function repoNamespace(r) {
  return r.namespace || 'default';
}

// Repo counts per namespace, for the sidebar list (archived repos aside, like the lists).
const namespaceCounts = computed(() => {
  const counts = {};
  for (const r of repos.value) {
    if (r.archived) continue;
    const ns = repoNamespace(r);
    counts[ns] = (counts[ns] ?? 0) + 1;
  }
  return counts;
});

const sectionCopy = computed(() => {
  if (activeFilter.value.type === 'settings') {
    return { title: 'Settings', desc: 'Where RepoCafé looks for repositories, and how it opens them.' };
  }
  if (activeFilter.value.type === 'screen') {
    return {
      activity: {
        title: 'Activity',
        desc: 'What you committed, where and when — across every repo, every branch.',
      },
      disk: {
        title: 'Disk space',
        desc: 'Dependencies and build output kept in each repo, by stack — and freeing them.',
      },
    }[activeFilter.value.key];
  }
  if (activeFilter.value.type === 'root') {
    return { title: rootLabel(activeFilter.value.key), desc: activeFilter.value.key };
  }
  if (activeFilter.value.type === 'namespace') {
    const ns = activeFilter.value.key;
    return { title: ns, desc: `Repos in the "${ns}" namespace.` };
  }
  return {
    all: { title: 'All repos', desc: 'Every repository under your scan folders.' },
    attention: {
      title: 'Needs attention',
      desc: 'Every repo with a dot that isn’t green: changed or untracked files, or commits not on every checked remote (or no remote at all).',
    },
    cold: { title: 'Gone cold', desc: 'Repos with no commits in over two months.' },
    risk: {
      title: 'At risk',
      desc: 'Work that exists only on this machine: uncommitted changes, branches on no remote, stashes, repos with no remote at all.',
    },
    notes: { title: 'Notes', desc: 'Repos you left yourself a reminder on.' },
    archived: {
      title: 'Archived',
      desc: 'Shelved repos, kept out of every other list and of Fetch all / Pull — except At risk, which still flags work that exists only here.',
    },
  }[activeFilter.value.key];
});

const filteredRepos = computed(() => {
  let list = repos.value;
  if (activeFilter.value.type === 'namespace') {
    list = list.filter((r) => !r.archived && repoNamespace(r) === activeFilter.value.key);
  } else if (activeFilter.value.type === 'root') {
    list = list.filter((r) => !r.archived && r.root === activeFilter.value.key);
  } else if (activeFilter.value.type === 'view') {
    list = list.filter(VIEWS[activeFilter.value.key] ?? VIEWS.all);
  }

  const needle = searchText.value.trim().toLowerCase();
  if (needle) {
    list = list.filter((r) =>
      [r.name, r.relativePath, r.namespace, r.branch, r.notes].some((f) =>
        f?.toLowerCase().includes(needle)
      )
    );
  }

  const rank = (r) => PRIORITY_RANK[r.priority] ?? PRIORITY_RANK.normal;
  return [...list].sort((a, b) => {
    if (sortBy.value === 'priority') {
      const rankDiff = rank(a) - rank(b);
      if (rankDiff !== 0) return rankDiff;
      return (b.lastCommitDate ?? '').localeCompare(a.lastCommitDate ?? '');
    }
    // 'recent' — pinned repos stay on top; then oldest last commit first (surfaces things that
    // need a look)
    const pinDiff = (b.priority === 'pinned') - (a.priority === 'pinned');
    if (pinDiff !== 0) return pinDiff;
    return (a.lastCommitDate ?? '').localeCompare(b.lastCommitDate ?? '');
  });
});

// Fetch all / Pull work on the listed repos, archived ones never included (At risk lists them).
const bulkRepos = computed(() => filteredRepos.value.filter((r) => !r.archived));

const lastScanLabel = computed(() => {
  if (!lastScannedAt.value) return 'never';
  return lastScannedAt.value.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
});

function onPaletteCommand(key) {
  if (key === 'scan') scanNow();
  else if (key === 'settings') openSettings();
}

function isTyping(target) {
  return target?.closest?.('input, textarea, select, [contenteditable="true"]');
}

// ⌘K / Ctrl+K opens the palette from anywhere; "/" jumps to the list filter.
function onGlobalKeydown(e) {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    paletteOpen.value = !paletteOpen.value;
  } else if (e.key === '/' && !isTyping(e.target) && !paletteOpen.value && !showingScreen.value) {
    e.preventDefault();
    searchInput.value?.focus();
  }
}

function onSearchKeydown(e) {
  if (e.key === 'Escape') {
    searchText.value = '';
    e.target.blur();
  }
}

onMounted(() => {
  fetchRepos();
  fetchNamespaces();
  fetchStacks();
  loadSettings();
  connectSession();
  subscribeLive();
  loadDisk().catch(() => {});
  window.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('focus', refreshOnFocus);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('focus', refreshOnFocus);
});
</script>

<template>
  <div class="layout">
    <aside class="sidebar">
      <span class="logo">
        <img class="logo-icon" src="/icone.svg" alt="" />
        RepoCafé
      </span>

      <nav class="nav">
        <button
          v-for="item in navItems"
          :key="item.key"
          class="nav-item"
          :class="{ active: activeFilter.type === 'view' && activeFilter.key === item.key }"
          @click="selectView(item.key)"
        >
          {{ item.label }}
          <span class="nav-count">{{ viewCounts[item.key] }}</span>
        </button>
      </nav>

      <div class="nav-section">
        <span class="nav-section-label">Namespaces</span>
        <nav class="nav">
          <button
            v-for="ns in namespaces"
            :key="ns"
            class="nav-item"
            :class="{ active: activeFilter.type === 'namespace' && activeFilter.key === ns }"
            @click="selectNamespace(ns)"
          >
            {{ ns }}
            <span class="nav-count">{{ namespaceCounts[ns] ?? 0 }}</span>
          </button>
        </nav>
      </div>

      <div v-if="scanRoots.length > 1" class="nav-section">
        <span class="nav-section-label">Folders</span>
        <nav class="nav">
          <button
            v-for="root in scanRoots"
            :key="root"
            class="nav-item"
            :class="{ active: activeFilter.type === 'root' && activeFilter.key === root }"
            :title="root"
            @click="selectRoot(root)"
          >
            {{ rootLabel(root) }}
            <span class="nav-count">{{ rootCounts[root] ?? 0 }}</span>
          </button>
        </nav>
      </div>

      <div class="nav-section">
        <span class="nav-section-label">Insights</span>
        <nav class="nav">
          <button
            class="nav-item"
            :class="{ active: activeFilter.type === 'screen' && activeFilter.key === 'activity' }"
            @click="openScreen('activity')"
          >
            Activity
          </button>
          <button
            class="nav-item"
            :class="{ active: activeFilter.type === 'screen' && activeFilter.key === 'disk' }"
            @click="openScreen('disk')"
          >
            Disk space
            <span v-if="totalFreeable" class="nav-count">{{ formatBytes(totalFreeable) }}</span>
          </button>
        </nav>
      </div>

      <div class="sidebar-footer">
        <button class="palette-btn" title="Open a repo (⌘K)" @click="paletteOpen = true">
          <Icon name="search" />
          <span>Open a repo…</span>
          <kbd>{{ settings?.platform === 'darwin' ? '⌘K' : 'Ctrl K' }}</kbd>
        </button>
        <button
          class="settings-btn"
          :class="{ active: showingSettings }"
          @click="openSettings"
        >
          <Icon name="gear" />
          <span>Settings</span>
        </button>
        <button
          class="session-pill"
          :class="runningCount ? 'running' : session ? session.status : 'idle'"
          :disabled="!session"
          @click="openSessionPanel"
        >
          <span class="session-pill-dot"></span>
          <span class="session-pill-text">{{ sessionPillText }}</span>
        </button>
        <span class="last-scan">Last scan {{ lastScanLabel }}</span>
        <button class="scan-btn" :disabled="scanning" @click="scanNow">
          {{ scanning ? 'Scanning…' : 'Scan now' }}
        </button>
      </div>
    </aside>

    <TerminalPanel />

    <main class="content" :style="contentStyle">
      <div class="content-header">
        <span class="content-title">{{ sectionCopy.title }}</span>
        <template v-if="!showingScreen">
          <BulkActions
            v-if="!(activeFilter.type === 'view' && activeFilter.key === 'archived')"
            :repos="bulkRepos"
            :scope-all="activeFilter.type === 'view' && activeFilter.key === 'all' && !searchText.trim()"
          />
          <label class="search-box">
            <Icon name="search" class="search-icon" />
            <input
              ref="searchInput"
              v-model="searchText"
              placeholder="Filter…"
              spellcheck="false"
              @keydown="onSearchKeydown"
            />
            <kbd v-if="!searchText">/</kbd>
            <button v-else class="search-clear" title="Clear" @click="searchText = ''">
              <Icon name="close" />
            </button>
          </label>
          <label class="sort-select">
            Sorted by
            <select v-model="sortBy">
              <option value="priority">priority</option>
              <option value="recent">last commit</option>
            </select>
          </label>
        </template>
      </div>
      <p class="content-desc">{{ sectionCopy.desc }}</p>

      <SettingsView v-if="showingSettings" />
      <ActivityView
        v-else-if="activeFilter.type === 'screen' && activeFilter.key === 'activity'"
        @open-settings="openSettings"
      />
      <DiskView v-else-if="activeFilter.type === 'screen' && activeFilter.key === 'disk'" />

      <template v-else>
        <p v-if="error" class="error-banner">{{ error }}</p>
        <p v-else-if="loading" class="empty-state">Loading repos…</p>
        <div v-else-if="repos.length === 0 && !scanning" class="first-run">
          <p>No git repositories found in your scan folders.</p>
          <button class="first-run-btn" @click="openSettings">Choose folders to scan</button>
        </div>
        <p v-else-if="filteredRepos.length === 0" class="empty-state">
          {{ searchText ? `No repo matches “${searchText}”.` : 'Nothing here.' }}
        </p>

        <div v-else class="repo-list">
          <RepoCard
            v-for="repo in filteredRepos"
            :key="repo.path"
            :repo="repo"
            :show-risk="activeFilter.type === 'view' && activeFilter.key === 'risk'"
          />
        </div>
      </template>
    </main>

    <CommandPalette v-model="paletteOpen" @command="onPaletteCommand" />
    <TrustDialog />

    <Transition name="toast">
      <div v-if="notice" class="toast" :class="notice.tone">{{ notice.text }}</div>
    </Transition>
  </div>
</template>

<style scoped>
.layout {
  display: flex;
  height: 100vh;
}

.sidebar {
  position: fixed;
  top: 0;
  left: 0;
  width: 220px;
  height: 100vh;
  overflow-y: auto;
  flex: none;
  background: var(--sidebar-bg);
  padding: 28px 22px;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

/* Dark-context counterpart to the main window's scrollbar in style.css — an ivory-tinted thumb
   reads against the dark sidebar background where the light-context mocha one wouldn't. */
.sidebar::-webkit-scrollbar {
  width: 8px;
}
.sidebar::-webkit-scrollbar-track {
  background: transparent;
}
.sidebar::-webkit-scrollbar-thumb {
  background: rgba(244, 240, 232, 0.16);
  border-radius: 6px;
}
.sidebar::-webkit-scrollbar-thumb:hover {
  background: rgba(244, 240, 232, 0.32);
}

.logo {
  display: flex;
  align-items: center;
  gap: 9px;
  font: 400 22px var(--font-serif);
  color: var(--sidebar-text);
}

.logo-icon {
  width: 26px;
  height: 26px;
  flex: none;
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.nav-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font: 500 13px var(--font-sans);
  color: var(--sidebar-muted);
  background: none;
  border: none;
  border-radius: 7px;
  padding: 8px 12px;
  cursor: pointer;
  text-align: left;
}

.nav-item.active {
  color: var(--sidebar-text);
  background: rgba(244, 240, 232, 0.1);
}

.nav-count {
  color: var(--accent);
}

.nav-item.active .nav-count {
  color: var(--accent);
}

.nav-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.nav-section-label {
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.8px;
  text-transform: uppercase;
  color: #8a7a63;
  padding: 0 12px;
}

.sidebar-footer {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.session-pill {
  display: flex;
  align-items: center;
  gap: 7px;
  font: 500 11.5px var(--font-sans);
  color: var(--sidebar-muted);
  background: rgba(244, 240, 232, 0.06);
  border: 1px solid rgba(244, 240, 232, 0.12);
  border-radius: 7px;
  padding: 7px 10px;
  cursor: pointer;
  text-align: left;
}

.session-pill:disabled {
  cursor: default;
}

.session-pill-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-pill-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #6b5d48;
}

.session-pill.running .session-pill-dot {
  background: var(--accent);
}
.session-pill.finished .session-pill-dot {
  background: var(--status-green);
}
.session-pill.failed .session-pill-dot,
.session-pill.crashed .session-pill-dot {
  background: var(--status-red);
}
.session-pill.stopped .session-pill-dot {
  background: var(--sidebar-muted);
}

.palette-btn,
.settings-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  font: 500 12.5px var(--font-sans);
  color: var(--sidebar-muted);
  background: none;
  border: none;
  border-radius: 7px;
  padding: 7px 10px;
  cursor: pointer;
  text-align: left;
}

.palette-btn span,
.settings-btn span {
  flex: 1;
}

.palette-btn:hover,
.settings-btn:hover,
.settings-btn.active {
  color: var(--sidebar-text);
  background: rgba(244, 240, 232, 0.1);
}

.palette-btn kbd {
  font: 500 10.5px var(--font-sans);
  color: var(--sidebar-muted);
  border: 1px solid rgba(244, 240, 232, 0.18);
  border-radius: 4px;
  padding: 0 5px;
}

.last-scan {
  font: 400 11.5px var(--font-sans);
  color: #8a7a63;
}

.scan-btn {
  font: 600 12.5px var(--font-sans);
  background: var(--accent);
  color: var(--sidebar-bg);
  border: none;
  border-radius: 7px;
  padding: 9px 0;
  cursor: pointer;
  width: 100%;
}

.scan-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.content {
  flex: 1;
  height: 100vh;
  overflow-y: auto;
  margin-left: 220px;
  padding: 30px 34px;
  min-width: 0;
  transition: margin-right 0.15s ease;
}

/* Light-context scrollbar for the main window's own scroll — moved here from style.css's old
   `html` selector now that .content is its own scroll container instead of the page. Living on
   .content (rather than html) means it renders at .content's inner-right edge, which naturally
   sits just left of the terminal panel once contentStyle's margin-right pushes .content over,
   instead of staying pinned to the outer viewport edge underneath the panel. */
.content::-webkit-scrollbar {
  width: 10px;
}
.content::-webkit-scrollbar-track {
  background: transparent;
}
.content::-webkit-scrollbar-thumb {
  background: rgba(45, 32, 22, 0.16);
  border-radius: 6px;
  border: 2px solid var(--ivory);
}
.content::-webkit-scrollbar-thumb:hover {
  background: rgba(45, 32, 22, 0.3);
}

.content-header {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  row-gap: 10px;
  justify-content: space-between;
  margin-bottom: 6px;
}

.content-title {
  white-space: nowrap;
  font: 400 26px var(--font-serif);
  color: var(--ink);
}

.search-box {
  margin-right: 18px;
  display: flex;
  align-items: center;
  gap: 7px;
  width: 240px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 5px 9px;
  background: var(--card-bg);
  cursor: text;
}

.search-box:focus-within {
  border-color: var(--accent);
}

.search-icon {
  color: var(--muted);
  font-size: 13px;
}

.search-box input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font: 400 13px var(--font-sans);
  color: var(--ink);
}

.search-box kbd {
  font: 500 10.5px var(--font-sans);
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 5px;
}

.search-clear {
  display: inline-flex;
  border: none;
  background: none;
  color: var(--muted);
  cursor: pointer;
  padding: 0;
  font-size: 11px;
}

.first-run {
  padding: 30px 0;
  font: 400 14px var(--font-sans);
  color: var(--body-text);
}

.first-run p {
  margin: 0 0 12px;
}

.first-run-btn {
  font: 600 12.5px var(--font-sans);
  background: var(--sidebar-bg);
  color: var(--sidebar-text);
  border: none;
  border-radius: 7px;
  padding: 9px 14px;
  cursor: pointer;
}

.toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 70;
  max-width: 560px;
  font: 500 13px var(--font-sans);
  color: var(--sidebar-text);
  background: var(--sidebar-bg);
  border-radius: 8px;
  padding: 10px 16px;
  box-shadow: 0 10px 30px rgba(45, 32, 22, 0.3);
}

.toast.error {
  background: var(--critical);
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}

.sort-select {
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 6px;
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
}

.sort-select select {
  font: inherit;
  color: var(--ink);
  border: none;
  background: transparent;
  cursor: pointer;
}

.content-desc {
  font: 400 13px var(--font-sans);
  color: var(--muted);
  margin: 0 0 22px;
  line-height: 1.5;
}

.repo-list {
  display: flex;
  flex-direction: column;
}

.empty-state,
.error-banner {
  font: 400 13px var(--font-sans);
  color: var(--muted);
  padding: 24px 0;
}

.error-banner {
  color: var(--critical);
}
</style>
