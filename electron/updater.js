// Checks GitHub Releases for a newer RepoCafé and, where the platform allows it, downloads and
// installs it — every step on an explicit user action. See docs/updates.md.
//
// Nothing here runs unless the app is packaged, and nothing reaches the network unless the user
// either clicked "Check now" or opted in to automatic checks (config.json → updates). Downloading
// and restarting are always separate clicks.
import { app, BrowserWindow, shell } from 'electron';
import { getConfig } from './config.js';
import {
  updateMode,
  releasePageUrl,
  normalizeUpdateSettings,
  describeUpdateError,
  FIRST_CHECK_DELAY_MS,
  CHECK_INTERVAL_MS,
} from './lib/update-policy.js';

const mode = updateMode({ platform: process.platform, isPackaged: app.isPackaged, env: process.env });

// phase: idle | checking | up-to-date | available | downloading | ready | error | unsupported
let state = {
  phase: mode === 'unsupported' ? 'unsupported' : 'idle',
  mode,
  currentVersion: app.getVersion(),
  version: null, // the version on offer
  percent: 0,
  error: null,
  checkedAt: null,
};

let updater = null; // electron-updater's autoUpdater, loaded on first use
let timer = null;
let manualCheck = false;

function setState(patch) {
  state = { ...state, ...patch };
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:status', state);
  }
}

async function getUpdater() {
  if (updater) return updater;
  // Imported lazily: a dev build never loads it, and a packaged one only once it's needed.
  const { default: pkg } = await import('electron-updater');
  updater = pkg.autoUpdater;

  updater.autoDownload = false; // the user clicks Download
  updater.autoInstallOnAppQuit = false; // and Restart — nothing installs behind their back
  updater.allowPrerelease = false;
  updater.logger = { info() {}, debug() {}, warn: console.warn, error: console.error };

  updater.on('update-available', (info) => {
    setState({ phase: 'available', version: info.version, error: null, checkedAt: Date.now() });
  });
  updater.on('update-not-available', () => {
    setState({ phase: 'up-to-date', version: null, error: null, checkedAt: Date.now() });
  });
  updater.on('download-progress', (p) => {
    setState({ phase: 'downloading', percent: Math.round(p.percent ?? 0) });
  });
  updater.on('update-downloaded', (info) => {
    setState({ phase: 'ready', version: info.version, percent: 100, error: null });
  });
  updater.on('error', (err) => onError(err));
  return updater;
}

function onError(err) {
  // A background check that fails (offline, GitHub down) isn't worth interrupting anyone for:
  // log it and go back to whatever was showing. A failure the user caused by clicking is shown.
  const wasDownloading = state.phase === 'downloading';
  if (!manualCheck && !wasDownloading) {
    console.warn(`[repocafe] update check failed: ${err?.message ?? err}`);
    if (state.phase === 'checking') setState({ phase: 'idle' });
    return;
  }
  setState({ phase: wasDownloading ? 'available' : 'error', error: describeUpdateError(err), percent: 0 });
}

export function getUpdateStatus() {
  return state;
}

export async function checkForUpdate({ manual = false } = {}) {
  if (mode === 'unsupported') return state;
  if (['checking', 'downloading', 'ready'].includes(state.phase)) return state;
  manualCheck = manual;
  setState({ phase: 'checking', error: null });
  try {
    await (await getUpdater()).checkForUpdates();
  } catch (err) {
    onError(err);
  }
  return state;
}

export async function downloadUpdate() {
  if (mode !== 'install') return { error: 'This copy of RepoCafé can\'t update itself.' };
  if (state.phase !== 'available') return { error: 'No update to download.' };
  setState({ phase: 'downloading', percent: 0, error: null });
  try {
    await (await getUpdater()).downloadUpdate();
    return { ok: true };
  } catch (err) {
    onError(err);
    return { error: state.error };
  }
}

/** Quits (which stops running sessions, see main.js's before-quit) and relaunches the new version. */
export function installUpdate() {
  if (state.phase !== 'ready' || !updater) return { error: 'No update is ready to install.' };
  // isSilent: no installer UI on Windows; isForceRunAfter: start the new version once it's in.
  setImmediate(() => updater.quitAndInstall(true, true));
  return { ok: true };
}

export async function openReleasePage() {
  await shell.openExternal(releasePageUrl(state.version));
  return { ok: true };
}

/** (Re)arms automatic checks from the current config. Called at startup and after a settings save. */
export function scheduleUpdateChecks() {
  clearTimeout(timer);
  clearInterval(timer);
  timer = null;
  if (mode === 'unsupported') return;
  if (normalizeUpdateSettings(getConfig().updates).checkAutomatically !== true) return;

  timer = setTimeout(() => {
    checkForUpdate();
    timer = setInterval(() => checkForUpdate(), CHECK_INTERVAL_MS);
  }, FIRST_CHECK_DELAY_MS);
}

export function stopUpdateChecks() {
  clearTimeout(timer);
  clearInterval(timer);
  timer = null;
}
