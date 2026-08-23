// Session watching/control — replay, live output, stop/restart/close. Starting a session lives in
// repos.js (repos:runAction) since starting one is inherently repo+action-scoped, same split the
// old routes/session.js vs routes/repos.js had.
//
// This is a plain IPC event push to every open window, replacing what used to be an SSE stream
// before the Electron migration. That's a genuine simplification, not just a transport swap:
// SSE needed an explicit "replay on reconnect" path (see docs/actions.md's history — a dropped
// connection needed to notice it reconnected and re-fetch to catch up on anything missed). IPC
// listeners don't drop and reconnect the way a network connection does — the renderer either
// exists or it doesn't — so the only remaining case to handle is a full renderer reload (a dev
// HMR full-reload, or the window navigating), which just re-runs useSession.js's connect() from
// scratch, and that already does a fresh session:getReplay before subscribing. No reconnect-
// detection logic needed at all.
import { ipcMain, BrowserWindow } from 'electron';
import {
  stopSession,
  restartStep,
  closeSession,
  getSessionReplay,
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

  ipcMain.handle('session:getReplay', () => getSessionReplay());
  ipcMain.handle('session:stop', () => stopSession());
  ipcMain.handle('session:restartStep', (event, stepId) => restartStep(stepId));
  ipcMain.handle('session:close', () => closeSession());
}
