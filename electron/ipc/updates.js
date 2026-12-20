// Update checks and installs (see electron/updater.js). The renderer can only ask for these five
// things; the release URL and the download source are fixed in the main process.
import { ipcMain } from 'electron';
import {
  getUpdateStatus,
  checkForUpdate,
  downloadUpdate,
  installUpdate,
  openReleasePage,
} from '../updater.js';

export function registerUpdateHandlers() {
  ipcMain.handle('update:getStatus', () => getUpdateStatus());
  ipcMain.handle('update:check', () => checkForUpdate({ manual: true }));
  ipcMain.handle('update:download', () => downloadUpdate());
  ipcMain.handle('update:install', () => installUpdate());
  ipcMain.handle('update:openReleasePage', () => openReleasePage());
}
