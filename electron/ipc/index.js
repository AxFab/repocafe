// Registers every ipcMain handler the renderer reaches through preload.cjs's contextBridge.
// Split from main.js so main.js stays just window/lifecycle plumbing, and split further into
// repos.js/sessions.js/settings.js so repo, session-watching and settings concerns stay in
// separate files — see docs/architecture.md.
import { ipcMain } from 'electron';
import { registerRepoHandlers } from './repos.js';
import { registerSessionHandlers } from './sessions.js';
import { registerSettingsHandlers } from './settings.js';
import { registerDiskHandlers } from './disk.js';
import { registerActivityHandlers } from './activity.js';
import { registerUpdateHandlers } from './updates.js';

export function registerIpcHandlers() {
  registerRepoHandlers();
  registerSessionHandlers();
  registerSettingsHandlers();
  registerDiskHandlers();
  registerActivityHandlers();
  registerUpdateHandlers();
}
