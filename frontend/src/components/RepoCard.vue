<script setup>
import { computed, ref } from 'vue';
import ActionsMenu from './ActionsMenu.vue';
import Icon from './Icon.vue';
import RepoEditModal from './RepoEditModal.vue';
import RiskDetails from './RiskDetails.vue';
import { useRepos } from '../composables/useRepos.js';
import { useSettings } from '../composables/useSettings.js';
import { relativeTime, daysSince } from '../lib/relativeTime.js';

const props = defineProps({
  repo: { type: Object, required: true },
  showRisk: { type: Boolean, default: false }, // the "At risk" view lists what's only on this machine
});

const { updateRepo, namespaces, stacks, error } = useRepos();
const { settings, portalsById, openRepo, openRemote, webRemotes } = useSettings();
const editOpen = ref(false);

// One web button per distinct page — two remotes pointing at the same repo (origin + a push
// URL alias, say) would otherwise show the same icon twice.
const webLinks = computed(() => {
  const seen = new Set();
  const links = [];
  for (const remote of webRemotes(props.repo)) {
    if (seen.has(remote.webUrl)) continue;
    seen.add(remote.webUrl);
    const portal = portalsById.value[remote.portalId];
    links.push({
      remote: remote.name,
      icon: portal?.icon ?? null,
      title: `Open ${remote.name} on ${portal?.name ?? 'the web'} — ${remote.webUrl}`,
    });
  }
  return links;
});

const isStale = computed(() => daysSince(props.repo.lastCommitDate) > 60);

// One stack per tracked path — the card header shows the distinct set (manual overrides win
// over auto-detection per path, see electron/lib/git-scanner.js#computePathStatuses).
const stackSummary = computed(() => {
  const distinct = [
    ...new Set(
      (props.repo.pathStatuses ?? [])
        .map((p) => p.stack)
        .filter((s) => s && s !== 'unknown')
    ),
  ];
  if (distinct.length) return distinct.join(', ');
  return props.repo.detectedType && props.repo.detectedType !== 'unknown'
    ? props.repo.detectedType
    : 'unknown';
});

// Repo-level "how far past the last release" hint (electron/lib/git-scanner.js#computeLastTag) —
// nearest reachable tag from HEAD plus commits since. A repo with no tags at all is common, so
// that's not an error state, just rendered in an even quieter tone (see .no-tag below) rather
// than hidden outright — hiding it would make it look like the feature only sometimes works.
const tagText = computed(() => {
  const t = props.repo.lastTag;
  if (!t) return 'no tags';
  return t.commitsSince > 0 ? `${t.name} +${t.commitsSince}` : t.name;
});

const statusLine = computed(() => {
  const r = props.repo;
  const commitBit = r.lastCommitMessage
    ? `"${r.lastCommitMessage}", ${relativeTime(r.lastCommitDate)}`
    : 'no commits yet';
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  const lead = r.hasUncommitted
    ? `${plural(r.changedFiles, 'uncommitted file')}`
    : isStale.value
      ? 'Stale'
      : 'Clean';
  const sync = [];
  if (r.aheadCount > 0) sync.push(`${plural(r.aheadCount, 'commit')} ahead`);
  // behind is shown as the ↓N chip next to this line
  return [lead + (sync.length ? `, ${sync.join(', ')}` : ''), commitBit].join(' · ');
});

// Rubber-stamp status badge (design direction 1b) — a bordered, colored label instead of
// dimming the whole row for stale repos, which made their controls hard to read/click.
const statusBadge = computed(() => {
  const r = props.repo;
  if (r.hasUncommitted) return { label: 'Dirty', tone: 'dirty' };
  if (isStale.value) return { label: 'Stale', tone: 'stale' };
  return { label: 'Clean', tone: 'clean' };
});

function pathTooltip(p) {
  const label = p.path === '/' ? 'root' : p.path;
  const stackBit = p.stack && p.stack !== 'unknown' ? ` (${p.stack})` : '';
  if (p.changedFiles === 0) return `${label}${stackBit}: ${dotDescription(p.dot)}`;
  return `${label}${stackBit}: ${p.changedFiles} changed file${p.changedFiles === 1 ? '' : 's'} — ${dotDescription(p.dot)}`;
}

function dotDescription(dot) {
  return {
    red: 'uncommitted changes',
    orange: 'untracked files',
    yellow: 'needs a push (ahead, or no remote)',
    green: 'up to date',
  }[dot];
}

async function onSaveEdit(patch) {
  // updateRepo() throws on any failure (validation error, IPC error, a clone failure like the
  // one trackedPaths used to hit — see RepoEditModal.vue's save()). The modal itself already
  // closed by the time this runs (it doesn't wait for the save to finish), so on failure the only
  // way the user finds out anything went wrong is this banner — silently swallowing it here would
  // make a real save failure look exactly like success, which is exactly what made the
  // trackedPaths bug hard to notice in the first place.
  try {
    await updateRepo(props.repo.path, patch);
  } catch (err) {
    error.value = `Couldn't save changes to ${props.repo.name}: ${err.message}`;
  }
}
</script>

<template>
  <div class="repo-row">
    <span class="repo-main">
      <span class="repo-title">
        <span class="repo-name">{{ repo.name }}</span>
        <span class="repo-meta">
          <span class="meta-item">
            <Icon name="branch" class="meta-icon" />{{ repo.branch || 'no branch' }}
          </span>
          <span class="meta-sep">·</span>
          <span class="meta-item">
            <Icon name="stack" class="meta-icon" />{{ stackSummary }}
          </span>
          <span class="meta-sep">·</span>
          <span class="meta-item tag-bit" :class="{ 'no-tag': !repo.lastTag }">
            <Icon name="tag" class="meta-icon" />{{ tagText }}
          </span>
        </span>
        <span class="status-badge" :class="statusBadge.tone">{{ statusBadge.label }}</span>
        <button class="repo-namespace" @click="editOpen = true" title="Edit project">
          {{ repo.namespace || 'default' }}
        </button>
        <span
          class="repo-priority"
          :class="repo.priority"
        >{{ repo.priority.toUpperCase() }}</span>
        <span
          v-if="repo.repoConfig?.error"
          class="config-warning"
          :title="`${repo.repoConfig.error} — ignored until fixed; this machine's settings are used meanwhile.`"
        >.repocafe.json invalid</span>
      </span>
      <span class="repo-status">
        {{ statusLine }}
        <span v-if="repo.behindCount > 0" class="behind-chip" :title="`${repo.behindCount} commit(s) to pull`">↓{{ repo.behindCount }}</span>
      </span>
      <RiskDetails v-if="showRisk && repo.atRisk?.any" :risk="repo.atRisk" />

      <span v-if="repo.pathStatuses?.length" class="path-statuses">
        <span
          v-for="p in repo.pathStatuses"
          :key="p.path"
          class="path-chip"
          :title="pathTooltip(p)"
        >
          <span class="path-dot" :class="p.dot"></span>
          <span class="path-label">{{ p.path }}</span>
        </span>
      </span>
    </span>

    <span class="repo-controls">
      <span class="open-group">
        <button
          v-if="settings?.openWith.editor"
          class="open-btn"
          title="Open in editor"
          @click="openRepo(repo.path, 'editor')"
        ><Icon name="code" /></button>
        <button
          v-if="settings?.openWith.terminal"
          class="open-btn"
          title="Open in terminal"
          @click="openRepo(repo.path, 'terminal')"
        ><Icon name="terminal" /></button>
        <button class="open-btn" title="Show in file manager" @click="openRepo(repo.path, 'files')">
          <Icon name="folder" />
        </button>
        <button
          v-for="link in webLinks"
          :key="link.remote"
          class="open-btn"
          :title="link.title"
          @click="openRemote(repo.path, link.remote)"
        >
          <img v-if="link.icon" :src="link.icon" alt="" class="portal-icon" />
          <Icon v-else name="globe" />
        </button>
      </span>
      <button class="edit-btn" @click="editOpen = true" title="Edit project"><Icon name="edit" /></button>
    </span>

    <span class="repo-actions">
      <ActionsMenu :repo="repo" />
    </span>

    <RepoEditModal
      v-model="editOpen"
      :repo="repo"
      :namespaces="namespaces"
      :stacks="stacks"
      @save="onSaveEdit"
    />
  </div>
</template>

<style scoped>
.repo-row {
  padding: 18px 0;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  gap: 18px;
}

.repo-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.repo-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.repo-name {
  font: 400 18px var(--font-serif);
  color: var(--ink);
}

.repo-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font: 400 12px var(--font-sans);
  color: var(--muted);
}

.meta-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.meta-icon {
  font-size: 11px;
  color: var(--accent);
  opacity: 0.85;
}

.meta-sep {
  color: var(--border);
}

.tag-bit.no-tag {
  opacity: 0.55;
}

.repo-namespace {
  font: 500 11px var(--font-sans);
  color: var(--accent);
  background: rgba(179, 146, 104, 0.14);
  border: none;
  border-radius: 999px;
  padding: 3px 10px;
  cursor: pointer;
  line-height: 1.4;
}

.repo-namespace:hover {
  background: rgba(179, 146, 104, 0.24);
}

.repo-priority {
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.6px;
  color: var(--muted);
}

.repo-priority.critical {
  color: var(--critical);
}
.repo-priority.high {
  color: var(--high);
}

/* Rubber-stamp badge, borrowed from design direction 1b (The Receipt) — bordered box in the
   status color, uppercase with wide letter-spacing, but square corners and no rotation to sit
   naturally in the Roastery layout. */
.status-badge {
  font: 700 10px var(--font-sans);
  letter-spacing: 1.5px;
  text-transform: uppercase;
  line-height: 1.6;
  border: 1.5px solid currentColor;
  border-radius: 4px;
  padding: 1px 8px;
}

.status-badge.dirty {
  color: var(--critical);
}
.status-badge.clean {
  color: var(--success);
}
.status-badge.stale {
  color: var(--muted);
}

.config-warning {
  font: 600 10.5px var(--font-sans);
  color: var(--critical);
  border-bottom: 1px dotted currentColor;
  cursor: help;
}

.behind-chip {
  margin-left: 6px;
  font: 600 11px var(--font-sans);
  color: var(--accent);
  background: rgba(179, 146, 104, 0.14);
  border-radius: 999px;
  padding: 1px 7px;
}

.repo-status {
  font: 400 13px var(--font-sans);
  color: var(--body-text);
}

.path-statuses {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 3px;
}

.path-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  cursor: default;
}

.path-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.path-dot.red {
  background: var(--status-red);
}
.path-dot.orange {
  background: var(--status-orange);
}
.path-dot.yellow {
  background: var(--status-yellow);
}
.path-dot.green {
  background: var(--status-green);
}

.path-label {
  font: 400 11.5px ui-monospace, 'IBM Plex Mono', monospace;
  color: var(--muted);
}

.repo-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.open-group {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}

.open-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 28px;
  border: none;
  border-left: 1px solid var(--border);
  background: transparent;
  font-size: 14px;
  color: var(--muted);
  cursor: pointer;
}

.open-btn:first-child {
  border-left: none;
}

.open-btn:hover {
  color: var(--ink);
  background: rgba(179, 146, 104, 0.12);
}

.portal-icon {
  width: 14px;
  height: 14px;
  object-fit: contain;
}

.edit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  background: transparent;
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 15px;
  color: var(--muted);
  cursor: pointer;
}

.edit-btn:hover {
  color: var(--ink);
}

.repo-actions {
  display: flex;
  gap: 8px;
  flex: none;
}
</style>
