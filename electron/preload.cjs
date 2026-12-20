// Runs in an isolated world with access to a trimmed Node/Electron API (contextIsolation: true,
// sandbox: true — see main.js) — this is the ONLY bridge the renderer gets to the main process.
// Nothing here should ever hand the renderer raw ipcRenderer, fs, or child_process; every method
// is a specific, named call so the renderer's attack surface is exactly this list, not "anything
// IPC can reach."
//
// Deliberately kept CommonJS (.cjs extension, regardless of the package's own "type": "module")
// even though main.js is ESM — Electron's preload scripts have historically had rough edges with
// ESM (especially under sandbox: true on older versions), so this sidesteps that entirely rather
// than betting on it working on whatever Electron version ends up installed.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('repocafe', {
  ping: () => ipcRenderer.invoke('ping'),

  listRepos: () => ipcRenderer.invoke('repos:list'),
  scanRepos: () => ipcRenderer.invoke('repos:scan'),
  listNamespaces: () => ipcRenderer.invoke('namespaces:list'),
  listStacks: () => ipcRenderer.invoke('stacks:list'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  patchRepo: (repoPath, body) => ipcRenderer.invoke('repos:patch', repoPath, body),
  // All six actions — push/fetch return a finished result; test/build/deploy/start return
  // { action, session } and hand off to the session:* channels below for live output.
  runAction: (repoPath, actionKey) => ipcRenderer.invoke('repos:runAction', repoPath, actionKey),
  // Approves the commands in a repo's .repocafe.json — `hash` is the one shown to the user.
  trustRepoConfig: (repoPath, hash) => ipcRenderer.invoke('repos:trustConfig', repoPath, hash),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (body) => ipcRenderer.invoke('settings:save', body),
  pickFolder: () => ipcRenderer.invoke('settings:pickFolder'),
  fetchPortalIcon: (webUrlTemplate) => ipcRenderer.invoke('portals:fetchIcon', webUrlTemplate),
  // target: 'editor' | 'terminal' | 'files'. The command comes from config.json, never from here.
  openRepo: (repoPath, target) => ipcRenderer.invoke('open:repo', repoPath, target),
  openRemote: (repoPath, remoteName) => ipcRenderer.invoke('open:remote', repoPath, remoteName),

  getSessionReplay: () => ipcRenderer.invoke('session:getReplay'),
  stopSession: () => ipcRenderer.invoke('session:stop'),
  restartSessionStep: (stepId) => ipcRenderer.invoke('session:restartStep', stepId),
  closeSession: () => ipcRenderer.invoke('session:close'),

  // Subscribes to live session events; returns an unsubscribe function. Renderer-side code never
  // gets a raw ipcRenderer — this is the one shape it's allowed to listen through, matching the
  // "every method is a specific, named call" rule at the top of this file.
  onSessionStatus: (callback) => {
    const listener = (event, meta) => callback(meta);
    ipcRenderer.on('session:status', listener);
    return () => ipcRenderer.removeListener('session:status', listener);
  },
  onSessionLine: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('session:line', listener);
    return () => ipcRenderer.removeListener('session:line', listener);
  },
});
