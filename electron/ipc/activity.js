// Activity journal (lib/activity.js) and a plain-text clipboard write for its "Copy" buttons — the
// renderer's own clipboard API would need a browser permission, and every permission is denied
// (see main.js).
import { ipcMain, clipboard } from 'electron';
import { collectActivity } from '../lib/activity.js';
import { getCached } from '../lib/cache.js';
import { getConfig } from '../config.js';

const MAX_COPY = 2 * 1024 * 1024;

function isIsoDate(v) {
  return typeof v === 'string' && !Number.isNaN(Date.parse(v));
}

export function registerActivityHandlers() {
  // Every scanned repo, archived ones included — history doesn't stop mattering when you shelve
  // a project.
  ipcMain.handle('activity:get', async (event, range) => {
    if (!range || !isIsoDate(range.since) || (range.until != null && !isIsoDate(range.until))) {
      return { error: 'Invalid date range.' };
    }
    const repos = getCached() ?? [];
    const { commits, identities } = await collectActivity(repos, {
      since: range.since,
      until: range.until ?? null,
      extraIdentities: getConfig().activityAuthors ?? [],
    });
    return { commits, identities };
  });

  ipcMain.handle('clipboard:writeText', async (event, text) => {
    if (typeof text !== 'string' || text.length > MAX_COPY) return { error: 'Nothing to copy.' };
    try {
      await clipboard.writeText(text);
      return { ok: true };
    } catch (err) {
      return { error: `Couldn't copy: ${err.message}` };
    }
  });
}
