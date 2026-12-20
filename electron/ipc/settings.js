// The Settings screen (scan folders, open-with commands, git portals) and the "open in…" buttons
// that use those settings. Opening never takes a command or a URL from the renderer: it sends a
// repo path (checked against the database) and which button was clicked, and everything that
// gets run or opened is derived here from config.json and git.
import { ipcMain, dialog, shell, net, BrowserWindow } from 'electron';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getConfig, saveConfig, defaultOpenWith, DEFAULT_PORTALS } from '../config.js';
import { validateSettingsPatch, isValidWebUrlTemplate } from '../lib/settings-validation.js';
import { resolveRemoteWeb } from '../lib/portals.js';
import { launch } from '../lib/openers.js';
import { fetchPortalIcon } from '../lib/favicon.js';
import { getRepoRow } from '../lib/db.js';
import { invalidateCache } from '../lib/cache.js';
import { refreshCachedLinks } from './repos.js';
import { scheduleUpdateChecks } from '../updater.js';

const execFileAsync = promisify(execFile);
const OPEN_TARGETS = ['editor', 'terminal', 'files'];

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

let globalEmail = null; // git config --global user.email, read once — shown in Settings

async function readGlobalEmail() {
  try {
    const { stdout } = await execFileAsync('git', ['config', '--global', 'user.email']);
    globalEmail = stdout.trim() || null;
  } catch {
    globalEmail = null;
  }
}

function settingsPayload() {
  const config = getConfig();
  return {
    scanRoots: config.scanRoots.map((p) => ({ path: p, exists: isDirectory(p) })),
    ignoredFolders: config.ignoredFolders,
    openWith: config.openWith,
    portals: config.portals,
    activityAuthors: config.activityAuthors ?? [],
    updates: config.updates,
    globalEmail,
    defaults: { openWith: defaultOpenWith(), portals: DEFAULT_PORTALS },
    platform: process.platform,
  };
}

export function registerSettingsHandlers() {
  ipcMain.handle('settings:get', async () => {
    await readGlobalEmail();
    return settingsPayload();
  });

  // Returns { settings, rescan } — rescan tells the renderer the repo list has to be rebuilt
  // (folders or ignored names changed); a portals-only change is applied to the cache in place.
  ipcMain.handle('settings:save', (event, body) => {
    const validated = validateSettingsPatch(body);
    if (validated.error) return { error: validated.error };

    const before = getConfig();
    const rescan =
      (validated.patch.scanRoots !== undefined &&
        JSON.stringify(validated.patch.scanRoots) !== JSON.stringify(before.scanRoots)) ||
      (validated.patch.ignoredFolders !== undefined &&
        JSON.stringify(validated.patch.ignoredFolders) !== JSON.stringify(before.ignoredFolders));

    try {
      saveConfig(validated.patch);
    } catch (err) {
      return { error: `Couldn't write the config file: ${err.message}` };
    }

    if (validated.patch.updates !== undefined) scheduleUpdateChecks();

    if (rescan) invalidateCache();
    else if (validated.patch.portals !== undefined) refreshCachedLinks();

    return { settings: settingsPayload(), rescan };
  });

  ipcMain.handle('settings:pickFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: 'Add a folder to scan',
      buttonLabel: 'Add folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  // The only network request RepoCafé makes outside git, and only on an explicit click.
  ipcMain.handle('portals:fetchIcon', async (event, webUrlTemplate) => {
    if (!isValidWebUrlTemplate(webUrlTemplate)) return { error: 'Enter a valid web URL first.' };
    return fetchPortalIcon(webUrlTemplate, (url, init) => net.fetch(url, init));
  });

  ipcMain.handle('open:repo', async (event, repoPath, target) => {
    if (!OPEN_TARGETS.includes(target)) return { error: `Unknown target "${target}"` };
    if (typeof repoPath !== 'string' || !getRepoRow(repoPath)) return { error: 'Unknown repo.' };
    if (!isDirectory(repoPath)) return { error: `${repoPath} no longer exists. Rescan to update the list.` };

    const command = getConfig().openWith?.[target] ?? '';
    if (!command) {
      if (target !== 'files') return { error: `No ${target} command set. Add one in Settings.` };
      const failure = await shell.openPath(repoPath); // the system file manager
      return failure ? { error: failure } : { ok: true };
    }
    try {
      await launch(command, repoPath);
      return { ok: true };
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('open:remote', async (event, repoPath, remoteName) => {
    if (typeof repoPath !== 'string' || !getRepoRow(repoPath)) return { error: 'Unknown repo.' };
    if (typeof remoteName !== 'string' || !/^[^\s-][^\s]*$/.test(remoteName)) {
      return { error: 'Invalid remote name.' };
    }
    let url;
    try {
      ({ stdout: url } = await execFileAsync('git', ['remote', 'get-url', remoteName], { cwd: repoPath }));
    } catch {
      return { error: `Remote "${remoteName}" not found.` };
    }
    const { webUrl } = resolveRemoteWeb(url.trim(), getConfig().portals);
    if (!webUrl) return { error: 'No portal matches this remote. Add one in Settings.' };
    await shell.openExternal(webUrl);
    return { ok: true, url: webUrl };
  });
}
