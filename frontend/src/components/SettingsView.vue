<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import Icon from './Icon.vue';
import { useSettings } from '../composables/useSettings.js';
import { useRepos } from '../composables/useRepos.js';
import { useUpdates } from '../composables/useUpdates.js';

const { settings, loadSettings, saveSettings, showNotice } = useSettings();
const { repos, scanNow } = useRepos();
const updates = useUpdates();
const autoCheckSaving = ref(false);

async function toggleAutoCheck(event) {
  autoCheckSaving.value = true;
  try {
    await updates.setAutoCheck(event.target.checked);
  } catch (err) {
    showNotice(err.message);
  } finally {
    autoCheckSaving.value = false;
  }
}

const updateLine = computed(() => {
  const s = updates.status.value;
  if (!s) return '';
  switch (s.phase) {
    case 'checking': return 'Checking…';
    case 'up-to-date': return 'You have the latest version.';
    case 'available': return `Version ${s.version} is available.`;
    case 'downloading': return `Downloading ${s.version}… ${s.percent}%`;
    case 'ready': return `Version ${s.version} is downloaded — restart to install it.`;
    case 'error': return s.error;
    default: return '';
  }
});

// Edits happen on a draft; nothing reaches config.json until Save.
const draft = reactive({
  scanRoots: [], // [{ path, exists }]
  ignoredFolders: [],
  openWith: { editor: '', terminal: '', files: '' },
  portals: [], // [{ id, name, host, webUrl, icon }]
  activityAuthors: [],
});
const newAuthor = ref('');
const newRoot = ref('');
const newIgnored = ref('');
const saving = ref(false);
const formError = ref(null);
const fetchingIcon = ref({}); // portal index -> true

const OPEN_WITH_FIELDS = [
  { key: 'editor', label: 'Editor', emptyHint: 'Empty hides the editor button.' },
  { key: 'terminal', label: 'Terminal', emptyHint: 'Empty hides the terminal button.' },
  { key: 'files', label: 'File manager', emptyHint: 'Empty uses the system default (Finder, Explorer…).' },
];

function resetDraft() {
  const s = settings.value;
  if (!s) return;
  draft.scanRoots = s.scanRoots.map((r) => ({ ...r }));
  draft.ignoredFolders = [...s.ignoredFolders];
  draft.openWith = { ...s.openWith };
  draft.portals = s.portals.map((p) => ({ ...p }));
  draft.activityAuthors = [...(s.activityAuthors ?? [])];
  formError.value = null;
}

onMounted(async () => {
  if (!settings.value) await loadSettings();
  resetDraft();
});

// Plain data only: Vue's reactive proxies can't cross IPC (structured clone refuses them).
function toPatch() {
  return JSON.parse(
    JSON.stringify({
      scanRoots: draft.scanRoots.map((r) => r.path),
      ignoredFolders: draft.ignoredFolders,
      openWith: draft.openWith,
      portals: draft.portals.map(({ id, name, host, webUrl, icon }) => ({ id, name, host, webUrl, icon })),
      activityAuthors: draft.activityAuthors,
    })
  );
}

function addAuthor() {
  const v = newAuthor.value.trim();
  if (v && !draft.activityAuthors.includes(v)) draft.activityAuthors.push(v);
  newAuthor.value = '';
}

const dirty = computed(() => {
  const s = settings.value;
  if (!s) return false;
  const saved = {
    scanRoots: s.scanRoots.map((r) => r.path),
    ignoredFolders: s.ignoredFolders,
    openWith: s.openWith,
    portals: s.portals.map(({ id, name, host, webUrl, icon }) => ({ id, name, host, webUrl, icon })),
    activityAuthors: s.activityAuthors ?? [],
  };
  return JSON.stringify(saved) !== JSON.stringify(toPatch());
});

async function save() {
  saving.value = true;
  formError.value = null;
  try {
    const { rescan } = await saveSettings(toPatch());
    resetDraft();
    showNotice('Settings saved.', 'info');
    if (rescan) scanNow();
  } catch (err) {
    formError.value = err.message;
  } finally {
    saving.value = false;
  }
}

// --- Folders -------------------------------------------------------------------------------

function addRoot(p) {
  const value = (p ?? '').trim();
  if (!value) return;
  if (!draft.scanRoots.some((r) => r.path === value)) {
    draft.scanRoots.push({ path: value, exists: null }); // checked by the main process on save
  }
  newRoot.value = '';
}

async function pickRoot() {
  const picked = await window.repocafe.pickFolder();
  if (picked) addRoot(picked);
}

function removeRoot(i) {
  draft.scanRoots.splice(i, 1);
}

function repoCountUnder(root) {
  return repos.value.filter((r) => r.root === root).length;
}

function addIgnored() {
  const name = newIgnored.value.trim();
  if (name && !draft.ignoredFolders.includes(name)) draft.ignoredFolders.push(name);
  newIgnored.value = '';
}

// --- Open with -----------------------------------------------------------------------------

function resetOpenWith(key) {
  draft.openWith[key] = settings.value?.defaults.openWith[key] ?? '';
}

// --- Portals -------------------------------------------------------------------------------

// A real host name guesses its own web URL; an SSH alias (`github-work`, no dot) can't, so the
// URL is left for the user to complete.
function addPortal(host = '') {
  draft.portals.push({
    id: '',
    name: host || 'New portal',
    host,
    webUrl: host.includes('.') ? `https://${host}/{path}` : 'https://',
    icon: null,
  });
}

function removePortal(i) {
  draft.portals.splice(i, 1);
}

function movePortal(i, delta) {
  const j = i + delta;
  if (j < 0 || j >= draft.portals.length) return;
  const [p] = draft.portals.splice(i, 1);
  draft.portals.splice(j, 0, p);
}

async function fetchIcon(i) {
  const portal = draft.portals[i];
  fetchingIcon.value = { ...fetchingIcon.value, [i]: true };
  try {
    const result = await window.repocafe.fetchPortalIcon(portal.webUrl);
    if (result.error) showNotice(result.error);
    else portal.icon = result.icon;
  } finally {
    fetchingIcon.value = { ...fetchingIcon.value, [i]: false };
  }
}

function hostMatches(pattern, host) {
  const p = (pattern ?? '').trim().toLowerCase();
  if (!p || !host) return false;
  if (p.startsWith('*.')) return host.endsWith(p.slice(1)) && host.length > p.length - 1;
  return p === host;
}

// Remote hosts seen in the scanned repos that no portal (in the draft) covers yet — one click
// to add a portal for each. SSH aliases from ~/.ssh/config show up here too.
const unmatchedHosts = computed(() => {
  const counts = new Map();
  for (const repo of repos.value) {
    for (const remote of repo.remotes ?? []) {
      if (!remote.host) continue;
      if (draft.portals.some((p) => hostMatches(p.host, remote.host))) continue;
      counts.set(remote.host, (counts.get(remote.host) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([host, count]) => ({ host, count }));
});

// One real remote per portal, to preview what its template produces.
function examplePath(portal) {
  for (const repo of repos.value) {
    for (const remote of repo.remotes ?? []) {
      if (remote.host && hostMatches(portal.host, remote.host)) {
        const m = remote.url.match(/[:/]([^:/]+\/[^/]+?)(\.git)?\/?$/);
        if (m) return { host: remote.host, path: m[1] };
      }
    }
  }
  return null;
}

function previewUrl(portal) {
  const ex = examplePath(portal);
  if (!ex) return null;
  const [owner, ...rest] = ex.path.split('/');
  return portal.webUrl
    .replaceAll('{host}', ex.host)
    .replaceAll('{path}', ex.path)
    .replaceAll('{owner}', owner)
    .replaceAll('{repo}', rest[rest.length - 1] ?? owner);
}
</script>

<template>
  <div class="settings">
    <section class="block">
      <h2>Folders to scan</h2>
      <p class="block-desc">
        Every git repository under these folders shows up in RepoCafé. Folders can overlap — a repo
        is listed once.
      </p>

      <ul class="root-list">
        <li v-for="(root, i) in draft.scanRoots" :key="root.path" class="root-row">
          <Icon name="folder" class="root-icon" />
          <span class="root-path">{{ root.path }}</span>
          <span v-if="root.exists === false" class="root-warn">not found</span>
          <span v-else-if="root.exists" class="root-count">{{ repoCountUnder(root.path) }} repos</span>
          <button class="icon-btn" title="Remove this folder" @click="removeRoot(i)">
            <Icon name="close" />
          </button>
        </li>
        <li v-if="draft.scanRoots.length === 0" class="root-empty">
          No folder yet — add one to start.
        </li>
      </ul>

      <div class="inline-form">
        <button class="btn primary" @click="pickRoot"><Icon name="plus" /> Add folder…</button>
        <input
          v-model="newRoot"
          class="text-input mono"
          placeholder="or type a path: ~/work"
          @keydown.enter="addRoot(newRoot)"
        />
        <button class="btn" :disabled="!newRoot.trim()" @click="addRoot(newRoot)">Add</button>
      </div>

      <h3>Ignored folder names</h3>
      <p class="block-desc">Folders with these names are never searched for repositories.</p>
      <div class="chips">
        <span v-for="(name, i) in draft.ignoredFolders" :key="name" class="chip mono">
          {{ name }}
          <button title="Remove" @click="draft.ignoredFolders.splice(i, 1)"><Icon name="close" /></button>
        </span>
        <input
          v-model="newIgnored"
          class="chip-input mono"
          placeholder="add…"
          @keydown.enter="addIgnored"
          @blur="addIgnored"
        />
      </div>
    </section>

    <section class="block">
      <h2>Open with</h2>
      <p class="block-desc">
        The commands behind the buttons on each repo. <code>{path}</code> is replaced by the repo's
        folder. Commands run directly, without a shell — quote arguments that contain spaces.
      </p>

      <div v-for="f in OPEN_WITH_FIELDS" :key="f.key" class="field">
        <label :for="`ow-${f.key}`">{{ f.label }}</label>
        <div class="field-row">
          <input
            :id="`ow-${f.key}`"
            v-model="draft.openWith[f.key]"
            class="text-input mono"
            :placeholder="f.key === 'files' ? 'system default' : 'e.g. code {path}'"
          />
          <button
            v-if="draft.openWith[f.key] !== settings?.defaults.openWith[f.key]"
            class="btn link"
            @click="resetOpenWith(f.key)"
          >
            Reset
          </button>
        </div>
        <p class="field-hint">{{ f.emptyHint }}</p>
      </div>
    </section>

    <section class="block">
      <h2>Git portals</h2>
      <p class="block-desc">
        Turn a remote into a link to its web page. <strong>Host</strong> is matched against the
        remote's host (<code>*.example.com</code> for subdomains, or an SSH alias from
        <code>~/.ssh/config</code>). <strong>Web URL</strong> can use <code>{path}</code>
        (owner/repo), <code>{owner}</code>, <code>{repo}</code> and <code>{host}</code>. The first
        matching portal wins.
      </p>

      <div class="portal-list">
        <div v-for="(portal, i) in draft.portals" :key="i" class="portal-row">
          <div class="portal-icon">
            <img v-if="portal.icon" :src="portal.icon" alt="" />
            <Icon v-else name="globe" />
          </div>
          <div class="portal-fields">
            <div class="portal-line">
              <input v-model="portal.name" class="text-input portal-name" placeholder="Name" />
              <input v-model="portal.host" class="text-input mono portal-host" placeholder="host, e.g. github.com" />
            </div>
            <input
              v-model="portal.webUrl"
              class="text-input mono"
              placeholder="https://github.com/{path}"
            />
            <p v-if="previewUrl(portal)" class="field-hint mono">→ {{ previewUrl(portal) }}</p>
          </div>
          <div class="portal-actions">
            <button class="btn small" :disabled="fetchingIcon[i]" @click="fetchIcon(i)">
              {{ fetchingIcon[i] ? 'Fetching…' : portal.icon ? 'Refetch icon' : 'Fetch icon' }}
            </button>
            <button v-if="portal.icon" class="btn small link" @click="portal.icon = null">Clear icon</button>
            <span class="order">
              <button class="icon-btn" :disabled="i === 0" title="Move up" @click="movePortal(i, -1)">↑</button>
              <button
                class="icon-btn"
                :disabled="i === draft.portals.length - 1"
                title="Move down"
                @click="movePortal(i, 1)"
              >↓</button>
              <button class="icon-btn" title="Delete portal" @click="removePortal(i)"><Icon name="close" /></button>
            </span>
          </div>
        </div>
      </div>

      <button class="btn" @click="addPortal()"><Icon name="plus" /> Add portal</button>
      <p class="field-hint">
        “Fetch icon” downloads the site's favicon once and stores it in your config — it's the only
        request RepoCafé makes outside git, and only when you click.
      </p>

      <div v-if="unmatchedHosts.length" class="unmatched">
        <h3>Remote hosts without a portal</h3>
        <div class="chips">
          <button v-for="h in unmatchedHosts" :key="h.host" class="chip add mono" @click="addPortal(h.host)">
            <Icon name="plus" /> {{ h.host }} <span class="chip-count">{{ h.count }}</span>
          </button>
        </div>
      </div>
    </section>

    <section class="block">
      <h2>Activity</h2>
      <p class="block-desc">
        The activity journal counts commits whose author is the repo's own <code>user.email</code>
        <template v-if="settings?.globalEmail">(globally: <code>{{ settings.globalEmail }}</code>)</template>.
        Add the other identities you commit under — an old address, a client account, a GitHub
        noreply email.
      </p>
      <div class="chips">
        <span v-for="(a, i) in draft.activityAuthors" :key="a" class="chip mono">
          {{ a }}
          <button title="Remove" @click="draft.activityAuthors.splice(i, 1)"><Icon name="close" /></button>
        </span>
        <input
          v-model="newAuthor"
          class="chip-input mono wide"
          placeholder="add an email…"
          @keydown.enter="addAuthor"
          @blur="addAuthor"
        />
      </div>
    </section>


    <section class="block">
      <h2>Updates</h2>
      <p class="block-desc">
        RepoCafé {{ updates.status.value?.currentVersion }}.
        <template v-if="!updates.supported.value">
          This is a development build: updates come from git, not from releases.
        </template>
        <template v-else>
          New versions come from the project's GitHub releases. Checking sends one request to GitHub;
          downloading and restarting always wait for you.
          <template v-if="!updates.canInstall.value">
            This copy can't replace itself, so an update opens the download page instead.
          </template>
        </template>
      </p>
      <template v-if="updates.supported.value">
        <label class="check-row">
          <input
            type="checkbox"
            :checked="settings?.updates?.checkAutomatically === true"
            :disabled="autoCheckSaving"
            @change="toggleAutoCheck"
          />
          Check for updates automatically
        </label>
        <div class="update-row">
          <button
            class="btn small"
            :disabled="['checking', 'downloading', 'ready'].includes(updates.status.value?.phase)"
            @click="updates.checkNow()"
          >
            Check now
          </button>
          <template v-if="updates.status.value?.phase === 'available'">
            <button v-if="updates.canInstall.value" class="btn small primary" @click="updates.download()">Download</button>
            <button v-else class="btn small primary" @click="updates.openReleasePage()">Get it on GitHub</button>
            <button class="btn small link" @click="updates.openReleasePage()">What's new</button>
          </template>
          <button
            v-if="updates.status.value?.phase === 'ready'"
            class="btn small primary"
            @click="updates.install()"
          >
            Restart now
          </button>
          <span class="update-status" :class="{ error: updates.status.value?.phase === 'error' }">{{ updateLine }}</span>
        </div>
      </template>
    </section>

    <div class="save-bar" :class="{ visible: dirty || formError }">
      <span v-if="formError" class="save-error">{{ formError }}</span>
      <span v-else class="save-hint">Unsaved changes</span>
      <button class="btn" :disabled="saving" @click="resetDraft">Discard</button>
      <button class="btn primary" :disabled="saving || !dirty" @click="save">
        {{ saving ? 'Saving…' : 'Save' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font: 500 13px var(--font-sans);
  color: var(--ink);
  margin-bottom: 12px;
}

.update-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.update-status {
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
}

.update-status.error {
  color: var(--danger, #a4412b);
}

.settings {
  max-width: 760px;
  padding-bottom: 80px;
}

.block {
  padding: 22px 0 26px;
  border-top: 1px solid var(--border);
}

h2 {
  margin: 0 0 4px;
  font: 400 20px var(--font-serif);
  color: var(--ink);
}

h3 {
  margin: 22px 0 4px;
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.8px;
  text-transform: uppercase;
  color: var(--muted);
}

.block-desc {
  margin: 0 0 14px;
  font: 400 13px var(--font-sans);
  color: var(--muted);
  line-height: 1.5;
}

code,
.mono {
  font-family: ui-monospace, 'IBM Plex Mono', monospace;
}

code {
  font-size: 12px;
  background: rgba(179, 146, 104, 0.14);
  border-radius: 4px;
  padding: 1px 5px;
  color: var(--ink);
}

.root-list {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card-bg);
}

.root-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-top: 1px solid var(--border);
}

.root-row:first-child {
  border-top: none;
}

.root-icon {
  color: var(--accent);
}

.root-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 400 12.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--ink);
}

.root-count {
  font: 400 12px var(--font-sans);
  color: var(--muted);
}

.root-warn {
  font: 700 10px var(--font-sans);
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--critical);
  border: 1.5px solid currentColor;
  border-radius: 4px;
  padding: 1px 6px;
}

.root-empty {
  padding: 14px 12px;
  font: 400 13px var(--font-sans);
  color: var(--muted);
}

.inline-form,
.field-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.text-input {
  flex: 1;
  min-width: 0;
  font: 400 13px var(--font-sans);
  color: var(--body-text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 11px;
  background: #fff;
}

.text-input.mono {
  font: 400 12.5px ui-monospace, 'IBM Plex Mono', monospace;
}

.text-input:focus {
  outline: 2px solid rgba(179, 146, 104, 0.45);
  outline-offset: -1px;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font: 600 12.5px var(--font-sans);
  color: var(--ink);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 8px 12px;
  cursor: pointer;
}

.btn:hover:not(:disabled) {
  border-color: var(--accent);
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn.primary {
  background: var(--sidebar-bg);
  border-color: var(--sidebar-bg);
  color: var(--sidebar-text);
}

.btn.small {
  padding: 5px 9px;
  font-size: 11.5px;
}

.btn.link {
  border: none;
  color: var(--accent);
  padding-left: 4px;
  padding-right: 4px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  color: var(--muted);
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
}

.icon-btn:hover:not(:disabled) {
  color: var(--ink);
  background: rgba(45, 32, 22, 0.06);
}

.icon-btn:disabled {
  opacity: 0.3;
  cursor: default;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--ink);
  background: rgba(179, 146, 104, 0.14);
  border: none;
  border-radius: 999px;
  padding: 4px 6px 4px 10px;
}

.chip button {
  display: inline-flex;
  border: none;
  background: none;
  color: var(--muted);
  cursor: pointer;
  padding: 0;
  font-size: 11px;
}

.chip.add {
  cursor: pointer;
  padding: 5px 10px;
}

.chip.add:hover {
  background: rgba(179, 146, 104, 0.26);
}

.chip-count {
  color: var(--muted);
  font-family: var(--font-sans);
}

.chip-input.wide {
  width: 220px;
}

.chip-input {
  width: 110px;
  font-size: 12px;
  border: 1px dashed var(--border);
  border-radius: 999px;
  padding: 4px 10px;
  background: transparent;
  color: var(--ink);
}

.field {
  margin-bottom: 14px;
}

.field label {
  display: block;
  margin-bottom: 5px;
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--muted);
}

.field-hint {
  margin: 5px 0 0;
  font: 400 11.5px var(--font-sans);
  color: var(--muted);
  line-height: 1.4;
}

.field-hint.mono {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.portal-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
}

.portal-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card-bg);
}

.portal-icon {
  flex: none;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  background: #fff;
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 16px;
}

.portal-icon img {
  width: 18px;
  height: 18px;
  object-fit: contain;
}

.portal-fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.portal-line {
  display: flex;
  gap: 6px;
}

.portal-name {
  flex: 0 0 34%;
}

.portal-actions {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.order {
  display: flex;
  gap: 2px;
}

.unmatched {
  margin-top: 6px;
}

.save-bar {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
  padding: 12px 0;
  background: var(--ivory);
  border-top: 1px solid var(--border);
  transform: translateY(100%);
  opacity: 0;
  pointer-events: none;
  transition: transform 0.15s ease, opacity 0.15s ease;
}

.save-bar.visible {
  transform: none;
  opacity: 1;
  pointer-events: auto;
}

.save-hint {
  margin-right: auto;
  font: 400 12.5px var(--font-sans);
  color: var(--muted);
}

.save-error {
  margin-right: auto;
  font: 500 12.5px var(--font-sans);
  color: var(--critical);
}
</style>
