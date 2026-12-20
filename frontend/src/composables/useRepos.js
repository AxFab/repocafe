import { ref, computed } from 'vue';
import { VIEWS } from '../lib/repoFilters.js';

// Renderer-side state, talking to the main process over IPC (window.repocafe, exposed by
// electron/preload.cjs) — see docs/architecture.md. A repo path travels as a plain IPC argument,
// not a URL segment, so nothing here has to encode one.
const repos = ref([]);
const loading = ref(false);
const scanning = ref(false);
const error = ref(null);
const lastScannedAt = ref(null);
const namespaces = ref(['default']);
const stacks = ref([]);

async function fetchRepos() {
  loading.value = true;
  error.value = null;
  try {
    const data = await window.repocafe.listRepos();
    repos.value = data.repos;
    if (!lastScannedAt.value) lastScannedAt.value = new Date();
  } catch (err) {
    error.value = err.message;
  } finally {
    loading.value = false;
  }
}

async function scanNow() {
  scanning.value = true;
  error.value = null;
  try {
    const data = await window.repocafe.scanRepos();
    repos.value = data.repos;
    lastScannedAt.value = new Date(data.scannedAt);
  } catch (err) {
    error.value = err.message;
  } finally {
    scanning.value = false;
  }
}

async function fetchNamespaces() {
  try {
    const data = await window.repocafe.listNamespaces();
    namespaces.value = data.namespaces;
  } catch {
    // Non-fatal — the namespace editor falls back to whatever's already known.
  }
}

async function fetchStacks() {
  try {
    const data = await window.repocafe.listStacks();
    stacks.value = data.stacks;
  } catch {
    // Non-fatal — the edit modal falls back to whatever's already known.
  }
}

// Live updates: the main process watches each repo's git directory and pushes a fresh status
// when it changes (see electron/lib/watcher.js). Merged in place, like an action's result.
let liveSubscribed = false;
let lastRefreshAll = Date.now();
const REFRESH_ON_FOCUS_AFTER_MS = 30_000;

function subscribeLive() {
  if (liveSubscribed || !window.repocafe.onRepoUpdated) return;
  liveSubscribed = true;
  window.repocafe.onRepoUpdated(({ path, status }) => {
    const idx = repos.value.findIndex((r) => r.path === path);
    if (idx !== -1) repos.value[idx] = { ...repos.value[idx], ...status };
  });
}

/** On window focus: re-read every repo's status (no folder walk) if the last time was a while
 *  ago — catches files edited by tools that never touch the git index. */
async function refreshOnFocus() {
  if (Date.now() - lastRefreshAll < REFRESH_ON_FOCUS_AFTER_MS || scanning.value) return;
  lastRefreshAll = Date.now();
  try {
    await window.repocafe.refreshAllRepos();
  } catch {
    // Non-fatal — the watchers and Scan now still work.
  }
}

async function updateRepo(repoPath, patch) {
  const result = await window.repocafe.patchRepo(repoPath, patch);
  if (result.error) {
    throw new Error(result.error);
  }
  const { repo } = result;

  // The server always returns the current DB fields, plus (when trackedPaths or
  // uncheckedRemotes just changed) freshly recomputed remotes/needsPush/pathStatuses — a plain
  // merge is enough since it never sends back less than what's already known.
  const idx = repos.value.findIndex((r) => r.path === repoPath);
  if (idx !== -1) {
    repos.value[idx] = { ...repos.value[idx], ...repo };
  }

  if (repo.namespace && !namespaces.value.includes(repo.namespace)) {
    namespaces.value = [...namespaces.value, repo.namespace].sort((a, b) => a.localeCompare(b));
  }
  const newStackLabels = Object.values(repo.pathStacks ?? {}).filter(
    (label) => label && !stacks.value.includes(label)
  );
  if (newStackLabels.length) {
    stacks.value = [...stacks.value, ...newStackLabels].sort((a, b) => a.localeCompare(b));
  }

  return repo;
}

/** Merges the remotes/needsPush/pathStatuses/actions an action run (push/test/build/deploy/fetch)
 *  returned back into the cached repo list, so status updates without waiting for a rescan. */
function applyActionResult(repoPath, result) {
  const idx = repos.value.findIndex((r) => r.path === repoPath);
  if (idx === -1) return;
  // push/fetch/pull return the repo's whole refreshed status — branch, last commit, ahead/behind,
  // at-risk work — so everything on the row follows, not just the remotes.
  if (result.status) {
    repos.value[idx] = { ...repos.value[idx], ...result.status };
    return;
  }
  const { remotes, needsPush, pathStatuses, actions } = result;
  const patch = {};
  if (remotes !== undefined) patch.remotes = remotes;
  if (needsPush !== undefined) patch.needsPush = needsPush;
  if (pathStatuses !== undefined) patch.pathStatuses = pathStatuses;
  if (actions !== undefined) patch.actions = actions;
  if (Object.keys(patch).length === 0) return;
  repos.value[idx] = { ...repos.value[idx], ...patch };
}

// One count per built-in view, from the same predicate the view filters with (lib/repoFilters.js).
const viewCounts = computed(() =>
  Object.fromEntries(Object.entries(VIEWS).map(([key, test]) => [key, repos.value.filter(test).length]))
);
const needsAttentionCount = computed(() => viewCounts.value.attention);
const atRiskCount = computed(() => viewCounts.value.risk);
const goneColdCount = computed(() => viewCounts.value.cold);

/** Shared composable — repo list state lives at module scope, so every
 *  caller sees the same reactive data. */
export function useRepos() {
  return {
    repos,
    loading,
    scanning,
    error,
    lastScannedAt,
    namespaces,
    stacks,
    viewCounts,
    needsAttentionCount,
    goneColdCount,
    atRiskCount,
    fetchRepos,
    scanNow,
    subscribeLive,
    refreshOnFocus,
    updateRepo,
    applyActionResult,
    fetchNamespaces,
    fetchStacks,
  };
}
