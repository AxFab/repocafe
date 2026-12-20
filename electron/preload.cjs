// Runs in an isolated world with access to a trimmed Node/Electron API (contextIsolation: true,
// sandbox: true — see main.js) — this is the ONLY bridge the renderer gets to the main process.
// Nothing here should ever hand the renderer raw ipcRenderer, fs, or child_process; every method
// is a specific, named call so the renderer's attack surface is exactly this list, not "anything
// IPC can reach."
//
// CommonJS on purpose (.cjs, while the package is "type": "module"): a sandboxed preload script
// is loaded as CommonJS, so this works on every Electron version without depending on ESM preload
// support.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('repocafe', {
  listRepos: () => ipcRenderer.invoke('repos:list'),
  scanRepos: () => ipcRenderer.invoke('repos:scan'),
  // Re-reads every listed repo's status (no folder walk) — on window focus.
  refreshAllRepos: () => ipcRenderer.invoke('repos:refreshAll'),
  // Live updates pushed by the git-directory watchers: { path, status }.
  onRepoUpdated: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('repos:updated', listener);
    return () => ipcRenderer.removeListener('repos:updated', listener);
  },
  listNamespaces: () => ipcRenderer.invoke('namespaces:list'),
  listStacks: () => ipcRenderer.invoke('stacks:list'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  patchRepo: (repoPath, body) => ipcRenderer.invoke('repos:patch', repoPath, body),
  // All six actions — push/fetch return a finished result; test/build/deploy/start return
  // { action, session } and hand off to the session:* channels below for live output.
  runAction: (repoPath, actionKey) => ipcRenderer.invoke('repos:runAction', repoPath, actionKey),
  // Approves the commands in a repo's .repocafe.json — `hash` is the one shown to the user.
  trustRepoConfig: (repoPath, hash) => ipcRenderer.invoke('repos:trustConfig', repoPath, hash),

  // Disk view: build-folder sizes, measured on demand and stored; freeing is re-checked in main.
  listDiskUsage: () => ipcRenderer.invoke('disk:list'),
  measureDisk: (repoPaths) => ipcRenderer.invoke('disk:measure', repoPaths),
  freeDisk: (repoPath, rels) => ipcRenderer.invoke('disk:free', repoPath, rels),
  onDiskMeasured: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('disk:measured', listener);
    return () => ipcRenderer.removeListener('disk:measured', listener);
  },
  // Activity journal: { since, until } ISO dates -> { commits, identities }.
  getActivity: (range) => ipcRenderer.invoke('activity:get', range),
  copyText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (body) => ipcRenderer.invoke('settings:save', body),
  pickFolder: () => ipcRenderer.invoke('settings:pickFolder'),
  fetchPortalIcon: (webUrlTemplate) => ipcRenderer.invoke('portals:fetchIcon', webUrlTemplate),
  // target: 'editor' | 'terminal' | 'files'. The command comes from config.json, never from here.
  openRepo: (repoPath, target) => ipcRenderer.invoke('open:repo', repoPath, target),
  openRemote: (repoPath, remoteName) => ipcRenderer.invoke('open:remote', repoPath, remoteName),

  // Updates (electron/updater.js): status is { phase, mode, currentVersion, version, percent, error }.
  getUpdateStatus: () => ipcRenderer.invoke('update:getStatus'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  openReleasePage: () => ipcRenderer.invoke('update:openReleasePage'),
  onUpdateStatus: (callback) => {
    const listener = (event, status) => callback(status);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },

  // Sessions: one per repo at most, several at once across repos.
  getSessionReplay: () => ipcRenderer.invoke('session:getReplay'),
  stopSession: (sessionId) => ipcRenderer.invoke('session:stop', sessionId),
  restartSessionStep: (stepId) => ipcRenderer.invoke('session:restartStep', stepId),
  closeSession: (sessionId) => ipcRenderer.invoke('session:close', sessionId),

  // Subscribes to live session events; returns an unsubscribe function. Renderer-side code never
  // gets a raw ipcRenderer — this is the one shape it's allowed to listen through, matching the
  // "every method is a specific, named call" rule at the top of this file.
  onSessionStatus: (callback) => {
    const listener = (event, meta) => callback(meta);
    ipcRenderer.on('session:status', listener);
    return () => ipcRenderer.removeListener('session:status', listener);
  },
  onSessionRemoved: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('session:removed', listener);
    return () => ipcRenderer.removeListener('session:removed', listener);
  },
  onSessionLine: (callback) => {
    const listener = (event, payload) => callback(payload);
    ipcRenderer.on('session:line', listener);
    return () => ipcRenderer.removeListener('session:line', listener);
  },
});
