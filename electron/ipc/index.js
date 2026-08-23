// Registers every ipcMain handler the renderer reaches through preload.cjs's contextBridge.
// Split from main.js so main.js stays just window/lifecycle plumbing, and split further into
// repos.js/sessions.js so repo concerns and session-watching concerns stay in separate files —
// see docs/architecture.md.
import { ipcMain } from 'electron';
import { registerRepoHandlers } from './repos.js';
import { registerSessionHandlers } from './sessions.js';

export function registerIpcHandlers() {
  ipcMain.handle('ping', () => 'pong');
  registerRepoHandlers();
  registerSessionHandlers();
}
