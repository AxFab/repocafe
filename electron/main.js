// Electron main process — the app's only backend (see docs/architecture.md). ESM (package.json's
// "type": "module") so this can `import` straight from electron/lib/*.js. preload.cjs stays
// CommonJS regardless (see its own comment for why).
import { app, BrowserWindow, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerIpcHandlers } from './ipc/index.js';
import { killAllSessionProcesses } from './lib/session-manager.js';
import { compactDb, closeDb } from './lib/db.js';
import { stopWatching } from './ipc/repos.js';
import { scheduleUpdateChecks, stopUpdateChecks } from './updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Set by `npm run dev` — points the window at the Vite dev server (HMR) instead of the built
// frontend/dist bundle. Unset (production) loads the built file straight off disk — no server
// involved at any point, in either mode.
const DEV_SERVER_URL = process.env.ELECTRON_DEV_SERVER_URL;

/**
 * Locks a renderer down to being exactly what this app needs it to be: one window, showing one
 * page, that never navigates anywhere.
 *
 * No feature relies on this — the UI has no `window.open`, no `<webview>`, its only external
 * links (a remote's web page) are opened from this process by `open:remote` (see
 * ipc/settings.js), and it renders nothing but data this process handed it. It's here because the
 * renderer is the one part of the app that would execute somebody else's code if a dependency
 * ever turned hostile, and these three handlers are the difference between "a compromised
 * dependency can open a window with the preload bridge attached" and "it can't".
 *
 * The CSP that pairs with this lives in `frontend/index.html` — see the comment there.
 */
function hardenContents(contents) {
  // window.open / target="_blank" / a renderer asking for a second BrowserWindow: refused. A new
  // Electron window would come with the preload bridge attached, which is the last thing to hand
  // to a page that wanted to open itself. If a genuine external link is ever added to the UI
  // (a repo's remote URL, say), don't relax this — open it in the user's own browser from here
  // with shell.openExternal(url) after checking the scheme is https:.
  contents.setWindowOpenHandler(({ url }) => {
    console.warn(`[repocafe] blocked an attempt to open a window: ${url}`);
    return { action: 'deny' };
  });

  // Navigating away from the app's own page: refused. A reload lands here with the same URL in
  // dev (Vite's HMR falls back to a full reload when a module can't be hot-swapped), so that one
  // case is let through.
  contents.on('will-navigate', (event, url) => {
    if (url === contents.getURL()) return;
    event.preventDefault();
    console.warn(`[repocafe] blocked navigation to: ${url}`);
  });

  // <webview> would be a whole second renderer with its own (attacker-chosen) webPreferences.
  // The UI has no use for one.
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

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

  hardenContents(win.webContents);

  if (DEV_SERVER_URL) {
    win.loadURL(DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '..', 'frontend', 'dist', 'index.html'));
  }

  return win;
}

app.whenReady().then(() => {
  // The UI asks for no browser permissions at all — no camera, microphone, notifications,
  // geolocation, clipboard reads. Denying the whole set outright means a prompt showing up is a
  // bug worth investigating, not something to click through. (localStorage, which
  // TerminalPanel.vue uses for its view mode, isn't a permission and is unaffected.)
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    console.warn(`[repocafe] denied permission request: ${permission}`);
    callback(false);
  });

  // The metadata store is an append-only log: every scan appends a `lastSeen` refresh per repo,
  // so the file grows with use and the replay at open() gets slower with it. Compacting once at
  // startup keeps that bounded — measured on 200 repos and 30 scans: a 2.1 MB file compacts to
  // 68 KB in ~28 ms, and the next launch's open goes from ~28 ms to ~1 ms.
  //
  // Note the ordering: this runs *after* the store has already been opened and replayed, so it
  // speeds up the next launch, not this one. That's the point — it's maintenance, not a
  // fast path, which is also why it's fine for it to fail. A store too broken to compact will
  // say so loudly on the first scan; it shouldn't stop the window from appearing.
  try {
    compactDb();
  } catch (err) {
    console.warn(`[repocafe] skipping database compaction: ${err.message}`);
  }

  registerIpcHandlers();
  createWindow();

  // Only arms anything if the user opted in to automatic update checks (see electron/updater.js).
  scheduleUpdateChecks();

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
  stopWatching();
  stopUpdateChecks();
  closeDb();
});
