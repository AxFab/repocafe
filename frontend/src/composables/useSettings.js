import { ref, computed } from 'vue';

// Settings (scan folders, open-with commands, git portals) and the "open in…" actions that use
// them. Module-scope state like useRepos.js: every caller shares the same refs.
const settings = ref(null);
const notice = ref(null); // { tone: 'error' | 'info', text } — shown as a toast by App.vue
let noticeTimer = null;

function showNotice(text, tone = 'error') {
  notice.value = { text, tone };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = null), tone === 'error' ? 6000 : 2500);
}

async function loadSettings() {
  settings.value = await window.repocafe.getSettings();
  return settings.value;
}

/** Saves a patch; returns { rescan } or throws with the validation message. */
async function saveSettings(patch) {
  const result = await window.repocafe.saveSettings(patch);
  if (result.error) throw new Error(result.error);
  settings.value = result.settings;
  return { rescan: result.rescan };
}

const portalsById = computed(() =>
  Object.fromEntries((settings.value?.portals ?? []).map((p) => [p.id, p]))
);

/** A repo's remotes that have a web page, `origin` first, then in git's order. */
function webRemotes(repo) {
  return (repo.remotes ?? [])
    .filter((r) => r.webUrl)
    .sort((a, b) => (b.name === 'origin') - (a.name === 'origin'));
}

async function openRepo(repoPath, target) {
  const result = await window.repocafe.openRepo(repoPath, target);
  if (result?.error) showNotice(result.error);
}

async function openRemote(repoPath, remoteName) {
  const result = await window.repocafe.openRemote(repoPath, remoteName);
  if (result?.error) showNotice(result.error);
}

export function useSettings() {
  return {
    settings,
    notice,
    portalsById,
    showNotice,
    webRemotes,
    loadSettings,
    saveSettings,
    openRepo,
    openRemote,
  };
}
