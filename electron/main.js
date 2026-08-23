// Electron main process — the sole backend for this app now (see docs/architecture.md's Electron
// migration notes). ESM (package.json's "type": "module") so this can `import` straight from
// electron/lib/*.js. preload.cjs stays CommonJS regardless (see its own comment for why).
import { app, BrowserWindow } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerIpcHandlers } from './ipc/index.js';
import { killAllSessionProcesses } from './lib/session-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Set by `npm run dev` — points the window at the Vite dev server (HMR) instead of the built
// frontend/dist bundle. Unset (production) loads the built file straight off disk, no server
// involved at all, which is the whole point of this migration (see docs/actions.md's "why").
const DEV_SERVER_URL = process.env.ELECTRON_DEV_SERVER_URL;

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'RepoCafé',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (DEV_SERVER_URL) {
    win.loadURL(DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '..', 'frontend', 'dist', 'index.html'));
  }

  return win;
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // On macOS, closing every window doesn't quit the app (standard platform behavior) — and since
  // a session is process-owned, not window-owned (see docs/actions.md), a running `start` session
  // should keep going while the window's closed, exactly like it would if you navigated away from
  // the repo. Only an actual app quit should kill session processes, handled below.
  if (process.platform !== 'darwin') app.quit();
});

// Kill whatever session processes are still running on quit — sessions are process-owned, not
// window-owned (see docs/actions.md's execution model), so nothing else would stop them and a
// quit would otherwise leave orphaned dev servers holding ports open.
app.on('before-quit', () => {
  killAllSessionProcesses();
});
