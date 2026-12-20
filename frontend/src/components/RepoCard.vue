<script setup>
import { computed, ref } from 'vue';
import ActionsMenu from './ActionsMenu.vue';
import Icon from './Icon.vue';
import RepoEditModal from './RepoEditModal.vue';
import RiskDetails from './RiskDetails.vue';
import { useRepos } from '../composables/useRepos.js';
import { useSettings } from '../composables/useSettings.js';
import { useSession } from '../composables/useSession.js';
import { relativeTime, daysSince } from '../lib/relativeTime.js';
import { describeFailures, failureHints } from '../lib/gitFailure.js';

const props = defineProps({
  repo: { type: Object, required: true },
  showRisk: { type: Boolean, default: false }, // the "At risk" view lists what's only on this machine
});

const { updateRepo, namespaces, stacks, error } = useRepos();
const { settings, portalsById, openRepo, openRemote, webRemotes } = useSettings();
const editOpen = ref(false);
const { sessionOf, showSession } = useSession();
// This repo's session, if it's running — a click brings it up in the terminal panel.
const runningSession = computed(() => {
  const s = sessionOf(props.repo.path);
  return s?.status === 'running' ? s : null;
});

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

// Work that exists only on this machine, summed up on every list (the At risk view shows the
// details open). Uncommitted files aren't repeated here — the status line and the dots say it
// already — and neither is the current branch when "N commits ahead" covers it.
const riskOpen = ref(false);
const riskItems = computed(() => {
  const r = props.repo.atRisk;
  if (!r) return [];
  const items = [];
  if (r.noRemote) items.push('no remote');
  const branches = r.branches.filter((b) => !(b.current && b.ahead > 0));
  if (!r.noRemote && branches.length) {
    items.push(`${branches.length} unpushed branch${branches.length === 1 ? '' : 'es'}`);
  }
  if (r.stashes.length) items.push(`${r.stashes.length} stash${r.stashes.length === 1 ? '' : 'es'}`);
  return items;
});
const riskVisible = computed(() => props.repo.atRisk?.any && (props.showRisk || riskOpen.value));

// The last fetch's failure stays visible on the row until a fetch succeeds.
const fetchFailure = computed(() => {
  const f = props.repo.lastFetch;
  if (!f || f.ok) return null;
  const when = new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return [`Fetch failed at ${when} — ${describeFailures(f.failures)}`, ...failureHints(f.failures)].join('\n\n');
});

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

  const sync = [];
  if (r.aheadCount > 0) sync.push(`${plural(r.aheadCount, 'commit')} ahead`);
  // behind is shown as the ↓N chip next to this line
  return {
    // The one word that used to be a badge: tinted, but part of the sentence.
    lead: r.hasUncommitted ? plural(r.changedFiles, 'uncommitted file') : isStale.value ? 'Stale' : 'Clean',
    tone: r.hasUncommitted ? 'dirty' : isStale.value ? 'stale' : 'clean',
    rest: (sync.length ? `, ${sync.join(', ')}` : '') + ` · ${commitBit}`,
  };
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
        <span v-if="repo.priority === 'pinned'" class="repo-pin" title="Pinned — always at the top of the list">
          <Icon name="pin" />
        </span>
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
        <button class="repo-namespace" @click="editOpen = true" title="Edit project">
          {{ repo.namespace || 'default' }}
        </button>
        <span v-if="repo.priority === 'low'" class="repo-tag" title="Low priority — sorted last">low</span>
        <span v-if="repo.archived" class="repo-tag" title="Archived — only listed here, in Archived and in At risk">archived</span>
        <button
          v-if="runningSession"
          class="session-chip"
          title="Show its output"
          @click="showSession(runningSession.id)"
        >▶ {{ runningSession.action }}</button>
        <span v-if="fetchFailure" class="config-warning" :title="fetchFailure">fetch failed</span>
        <span
          v-if="repo.repoConfig?.error"
          class="config-warning"
          :title="`${repo.repoConfig.error} — ignored until fixed; this machine's settings are used meanwhile.`"
        >.repocafe.json invalid</span>
      </span>
      <span class="repo-status">
        <span class="status-lead" :class="statusLine.tone">{{ statusLine.lead }}</span>{{ statusLine.rest }}
        <span v-if="repo.behindCount > 0" class="behind-chip" :title="`${repo.behindCount} commit(s) to pull`">↓{{ repo.behindCount }}</span>
        <button
          v-if="riskItems.length && !showRisk"
          class="risk-chip"
          :class="{ open: riskOpen }"
          title="Only on this machine — click for details"
          @click="riskOpen = !riskOpen"
        >⚑ {{ riskItems.join(' · ') }}</button>
      </span>
      <RiskDetails v-if="riskVisible" :risk="repo.atRisk" />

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

.status-lead.dirty {
  color: var(--critical);
  font-weight: 500;
}

.status-lead.stale {
  color: var(--muted);
}

.session-chip {
  font: 600 11px var(--font-sans);
  color: var(--status-green);
  background: rgba(79, 122, 63, 0.12);
  border: none;
  border-radius: 999px;
  padding: 1px 8px;
  cursor: pointer;
}

.repo-pin {
  display: inline-flex;
  align-items: center;
  margin-left: -4px;
  font-size: 14px;
  color: var(--accent);
}

.repo-tag {
  font: 600 10.5px var(--font-sans);
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--low);
}

.config-warning {
  font: 600 10.5px var(--font-sans);
  color: var(--critical);
  border-bottom: 1px dotted currentColor;
  cursor: help;
}

.risk-chip {
  margin-left: 6px;
  font: 600 11px var(--font-sans);
  color: var(--status-orange);
  background: rgba(194, 121, 58, 0.1);
  border: none;
  border-radius: 999px;
  padding: 1px 8px;
  cursor: pointer;
}

.risk-chip:hover,
.risk-chip.open {
  background: rgba(194, 121, 58, 0.2);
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
