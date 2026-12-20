// Disk view: measure the build folders of repos, and free them. Measurements are stored in the
// database (they take a while on node_modules-heavy machines) and streamed to the window as they
// land (`disk:measured`). Freeing re-checks everything in lib/disk.js and refuses while the repo
// has a session running — a dev server reading node_modules would break mid-flight.
import { ipcMain, BrowserWindow } from 'electron';
import { measureRepo, freeDirs, REBUILD_HINT } from '../lib/disk.js';
import { getRepoRow, setDiskUsage, getAllDiskUsage } from '../lib/db.js';
import { getCached } from '../lib/cache.js';
import { getRunningSessionFor } from '../lib/session-manager.js';
import { createLimiter } from '../lib/limit.js';

const repoLimiter = createLimiter(2);

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function pathStatusesOf(repoPath) {
  return (getCached() ?? []).find((r) => r.path === repoPath)?.pathStatuses ?? null;
}

async function measureAndStore(repoPath) {
  const usage = await measureRepo(repoPath, pathStatusesOf(repoPath));
  setDiskUsage(repoPath, usage);
  broadcast('disk:measured', { path: repoPath, usage });
  return usage;
}

export function registerDiskHandlers() {
  ipcMain.handle('disk:list', () => ({
    usage: Object.fromEntries(getAllDiskUsage()),
    rebuildHints: REBUILD_HINT,
  }));

  ipcMain.handle('disk:measure', async (event, repoPaths) => {
    if (!Array.isArray(repoPaths)) return { error: 'Expected a list of repos.' };
    const known = repoPaths.filter((p) => typeof p === 'string' && getRepoRow(p));
    await Promise.all(known.map((p) => repoLimiter(() => measureAndStore(p).catch(() => null))));
    return { measured: known.length };
  });

  ipcMain.handle('disk:free', async (event, repoPath, rels) => {
    if (typeof repoPath !== 'string' || !getRepoRow(repoPath)) return { error: 'Unknown repo.' };
    if (!Array.isArray(rels) || rels.some((r) => typeof r !== 'string')) return { error: 'Expected a list of folders.' };
    const running = getRunningSessionFor(repoPath);
    if (running) return { error: `A ${running.action} session is running in this repo — stop it first.` };
    const result = await freeDirs(repoPath, rels, pathStatusesOf(repoPath));
    const usage = await measureAndStore(repoPath);
    return { ...result, usage };
  });
}
