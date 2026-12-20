import { ref, computed } from 'vue';
import { useSettings } from './useSettings.js';

// Update status mirrored from electron/updater.js. Module-scope state like useRepos.js: the
// sidebar card and the Settings section share the same refs.
const status = ref(null); // { phase, mode, currentVersion, version, percent, error, checkedAt }
const dismissedVersion = ref(null); // "Later" hides the card for that version until next launch
const askDismissed = ref(false); // "Not now" on the opt-in question, for this launch only
let unsubscribe = null;

async function connectUpdates() {
  if (unsubscribe) return;
  unsubscribe = window.repocafe.onUpdateStatus((s) => (status.value = s));
  status.value = await window.repocafe.getUpdateStatus();
}

const supported = computed(() => status.value && status.value.phase !== 'unsupported');
const canInstall = computed(() => status.value?.mode === 'install');

async function checkNow() {
  status.value = await window.repocafe.checkForUpdate();
}

async function download() {
  const result = await window.repocafe.downloadUpdate();
  if (result?.error) useSettings().showNotice(result.error);
}

async function install() {
  const result = await window.repocafe.installUpdate();
  if (result?.error) useSettings().showNotice(result.error);
}

function openReleasePage() {
  return window.repocafe.openReleasePage();
}

/** Saves the answer to "check automatically?" — immediately, not through the Settings draft. */
async function setAutoCheck(enabled) {
  await useSettings().saveSettings({ updates: { checkAutomatically: enabled } });
}

export function useUpdates() {
  return {
    status,
    dismissedVersion,
    askDismissed,
    supported,
    canInstall,
    connectUpdates,
    checkNow,
    download,
    install,
    openReleasePage,
    setAutoCheck,
  };
}
