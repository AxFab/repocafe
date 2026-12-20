// Session watching/control — replay, live output, stop/restart/close. Starting a session lives in
// repos.js (repos:runAction), since starting one is inherently repo+action-scoped.
//
// Live output is a plain IPC event pushed to every open window, and there is deliberately no
// reconnect handling anywhere: IPC listeners don't drop and reconnect the way a network
// connection does — the renderer either exists or it doesn't. The only case left is a full
// renderer reload (a dev HMR full-reload, or the window navigating), which re-runs
// useSession.js's connect() from scratch, and that already does a fresh session:getReplay before
// subscribing.
import { ipcMain, BrowserWindow } from 'electron';
import {
  stopSession,
  restartStep,
  closeSession,
  getSessionsReplay,
  onSessionEvent,
} from '../lib/session-manager.js';

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

export function registerSessionHandlers() {
  // Registered once, for the process lifetime — session-manager is itself a singleton (see its
  // own header comment), so there's exactly one of these subscriptions ever needed.
  onSessionEvent('status', (meta) => broadcast('session:status', meta));
  onSessionEvent('line', (payload) => broadcast('session:line', payload));
  onSessionEvent('removed', (payload) => broadcast('session:removed', payload));

  // Every session (one per repo at most), each with its buffered lines.
  ipcMain.handle('session:getReplay', () => getSessionsReplay());
  ipcMain.handle('session:stop', (event, sessionId) => stopSession(sessionId));
  ipcMain.handle('session:restartStep', (event, stepId) => restartStep(stepId));
  ipcMain.handle('session:close', (event, sessionId) => closeSession(sessionId));
}
