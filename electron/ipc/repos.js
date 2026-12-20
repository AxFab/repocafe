// Repo listing/scanning/editing + the two transient actions (push, fetch) + starting a session
// action (test/build/deploy/start) — everything reachable through repos:runAction. Actually
// *watching* a session once started (live output, stop/restart/close) is sessions.js's job — repo
// concerns and session concerns stay in separate files.
import { ipcMain, BrowserWindow } from 'electron';
import { createRepoWatcher } from '../lib/watcher.js';
import {
  scanRepos,
  recomputeRepoStatus,
  fetchRemotesAndRefresh,
  pushRemotesAndRefresh,
  pullAndRefresh,
  fastForwardAndRefresh,
} from '../lib/git-scanner.js';
import { getCached, setCached, patchCachedRepo, invalidateCache, mapCached } from '../lib/cache.js';
import {
  getRepoRow,
  updateRepoMeta,
  setActionOverride,
  getActionOverrideMap,
  clearActionOverrides,
  setTrustedConfigHash,
  getNamespaces,
  getStacks,
} from '../lib/db.js';
import { validateRepoPatch, isValidActionName } from '../lib/patch-validation.js';
import { readRepoConfig, writeRepoConfig, repoConfigSummary, REPO_CONFIG_FILE } from '../lib/repo-config.js';
import { actionMode } from '../lib/actions.js';
import { startSession } from '../lib/session-manager.js';
import { getConfig } from '../config.js';
import { decorateRemotes } from '../lib/portals.js';

/**
 * Paths and actions go to the repo's .repocafe.json when the user ticked "store in the repo", or
 * when that file already exists (and parses). What's written is the full picture — the patch laid
 * over what the file (or, the first time, the database) holds — so saving one section never drops
 * the other. The local copies of the actions are then cleared: they'd only be shadowed. Writing
 * the file through the app counts as approving its commands.
 */
function savePathsAndActionsToFile(repoPath, repoRow, repoConfig, patch) {
  const fromFile = repoConfig.present && !repoConfig.error;
  const base = {
    trackedPaths: fromFile && repoConfig.trackedPaths ? repoConfig.trackedPaths : repoRow.trackedPaths,
    pathStacks: fromFile && repoConfig.trackedPaths ? repoConfig.pathStacks : repoRow.pathStacks,
    actionOverrides: { ...getActionOverrideMap(repoPath), ...(fromFile ? repoConfig.actions ?? {} : {}) },
  };
  const written = writeRepoConfig(repoPath, {
    trackedPaths: patch.trackedPaths ?? base.trackedPaths,
    pathStacks: patch.pathStacks ?? base.pathStacks,
    actionOverrides: { ...base.actionOverrides, ...(patch.actionOverrides ?? {}) },
  });
  setTrustedConfigHash(repoPath, written.actionsHash);
  clearActionOverrides(repoPath);
}

const settingsOf = (row) => [row.trackedPaths, row.uncheckedRemotes, row.pathStacks];
const remoteList = (results) => results.map((r) => r.name).join(', ') || 'no checked remotes';

// Built-in actions with no user-provided command. Each returns per-remote (or single) results and
// the repo's refreshed status. `fast-forward` is the no-network pull used by the bulk "Pull" — it
// only moves a clean branch that is strictly behind its already-fetched upstream.
const TRANSIENT = {
  fetch: {
    label: (results) => `git fetch (${remoteList(results)})`,
    run: async (repoPath, row, stackDefaults) => {
      const { fetchResults, ...status } = await fetchRemotesAndRefresh(repoPath, ...settingsOf(row), stackDefaults);
      return { results: fetchResults, status };
    },
  },
  push: {
    label: (results) => `git push (${remoteList(results)})`,
    run: async (repoPath, row, stackDefaults) => {
      const { pushResults, ...status } = await pushRemotesAndRefresh(repoPath, ...settingsOf(row), stackDefaults);
      return { results: pushResults, status };
    },
  },
  pull: {
    label: () => 'git pull --ff-only',
    run: async (repoPath, row, stackDefaults) => {
      const { pullResult, ...status } = await pullAndRefresh(repoPath, ...settingsOf(row), stackDefaults);
      return { results: [pullResult], status };
    },
  },
  'fast-forward': {
    label: () => 'git merge --ff-only @{upstream}',
    run: async (repoPath, row, stackDefaults) => {
      const { pullResult, ...status } = await fastForwardAndRefresh(repoPath, ...settingsOf(row), stackDefaults);
      return { results: [pullResult], status };
    },
  },
};

// Every remote that leaves this file carries host/webUrl/portalId from the current portals
// config (see electron/lib/portals.js) — the scanner itself only knows about git.
function withLinks(remotes) {
  return decorateRemotes(remotes, getConfig().portals);
}

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

// ---- Live updates -------------------------------------------------------------------------
// Each non-archived repo's git directory is watched (lib/watcher.js). A change recomputes that one
// repo, patches the cache and pushes the new status to the window as `repos:updated`. The cached
// list therefore never expires: "Scan now" is only needed to discover new repos (or after editing
// files with a tool that never touches the index — the window also refreshes on focus).
const refreshing = new Map(); // repoPath -> Promise, so a burst of events runs one refresh at a time
const pendingAgain = new Set();

async function refreshRepo(repoPath) {
  if (refreshing.has(repoPath)) {
    pendingAgain.add(repoPath); // something changed while we were reading — read once more after
    return refreshing.get(repoPath);
  }
  const run = (async () => {
    const row = getRepoRow(repoPath);
    if (!row) return;
    const status = await recomputeRepoStatus(
      repoPath,
      row.trackedPaths,
      row.uncheckedRemotes,
      row.pathStacks,
      getConfig().stackDefaults
    );
    const patch = { ...status, remotes: withLinks(status.remotes) };
    patchCachedRepo(repoPath, patch);
    broadcast('repos:updated', { path: repoPath, status: patch });
  })().finally(() => {
    refreshing.delete(repoPath);
    if (pendingAgain.delete(repoPath)) refreshRepo(repoPath);
  });
  refreshing.set(repoPath, run);
  return run;
}

const watcher = createRepoWatcher((repoPath) => refreshRepo(repoPath).catch(() => {}), {
  onError: (repoPath, err) => console.warn(`[repocafe] not watching ${repoPath}: ${err.message}`),
});

/** Watches exactly the cached, non-archived repos. */
function syncWatchers() {
  const repos = getCached() ?? [];
  watcher.sync(repos.filter((r) => !r.archived).map((r) => r.path));
}

export function stopWatching() {
  watcher.close();
}

async function scanAll() {
  const config = getConfig();
  const repos = await scanRepos({
    scanRoots: config.scanRoots,
    ignoredFolders: config.ignoredFolders,
    stackDefaults: config.stackDefaults,
  });
  const decorated = repos.map((r) => ({ ...r, remotes: withLinks(r.remotes) }));
  setCached(decorated, Infinity); // kept fresh by the watchers, not by expiry
  syncWatchers();
  return decorated;
}

/** Re-applies the portals config to the cached scan — used after Settings changes the portals. */
export function refreshCachedLinks() {
  mapCached((repo) => ({ ...repo, remotes: withLinks(repo.remotes) }));
}

export function registerRepoHandlers() {
  ipcMain.handle('repos:list', async () => {
    const cached = getCached();
    if (cached) return { repos: cached, cached: true };
    return { repos: await scanAll(), cached: false };
  });

  // Re-reads the status of every listed (non-archived) repo without walking the scan folders —
  // what the window asks for when it regains focus, to catch edits the watchers can't see.
  ipcMain.handle('repos:refreshAll', async () => {
    const repos = (getCached() ?? []).filter((r) => !r.archived);
    await Promise.all(repos.map((r) => refreshRepo(r.path).catch(() => {})));
    return { refreshed: repos.length };
  });

  ipcMain.handle('repos:scan', async () => {
    invalidateCache();
    const repos = await scanAll();
    return { repos, scannedAt: new Date().toISOString() };
  });

  ipcMain.handle('namespaces:list', () => ({ namespaces: getNamespaces() }));
  ipcMain.handle('stacks:list', () => ({ stacks: getStacks() }));

  ipcMain.handle('config:get', () => {
    const config = getConfig();
    return {
      scanRoots: config.scanRoots,
      stackDefaults: config.stackDefaults,
      ignoredFolders: config.ignoredFolders,
      terminal: config.terminal,
    };
  });

  // repoPath arrives as a plain IPC argument, not a URL segment — no base64url encode/decode
  // needed anywhere in this file, see docs/architecture.md's path-encoding note.
  ipcMain.handle('repos:patch', async (event, repoPath, body) => {
    const config = getConfig();
    const validated = validateRepoPatch(body);
    if (validated.error) return { error: validated.error };
    const { priority, archived, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides, storeInRepo } =
      validated.patch;

    const existing = getRepoRow(repoPath);
    if (!existing) return { error: 'Unknown repo. Run repos:scan first.' };

    const repoConfig = readRepoConfig(repoPath);
    const touchesFileSections = trackedPaths !== undefined || pathStacks !== undefined || actionOverrides !== undefined;
    const toFile = storeInRepo === true || (repoConfig.present && !repoConfig.error);

    if (toFile && touchesFileSections) {
      if (repoConfig.error) return { error: `${repoConfig.error} — fix it before saving to it.` };
      try {
        savePathsAndActionsToFile(repoPath, existing, repoConfig, { trackedPaths, pathStacks, actionOverrides });
      } catch (err) {
        return { error: `Couldn't write ${REPO_CONFIG_FILE}: ${err.message}` };
      }
    }

    const updated = updateRepoMeta(repoPath, {
      priority,
      archived,
      notes,
      namespace,
      uncheckedRemotes,
      ...(toFile ? {} : { trackedPaths, pathStacks }),
    });

    if (actionOverrides !== undefined && !toFile) {
      for (const [key, steps] of Object.entries(actionOverrides)) {
        setActionOverride(repoPath, key, steps);
      }
    }

    const cachePatch = {
      priority: updated.priority,
      archived: updated.archived,
      notes: updated.notes,
      namespace: updated.namespace,
      uncheckedRemotes: updated.uncheckedRemotes,
    };

    if (touchesFileSections || uncheckedRemotes !== undefined) {
      const status = await recomputeRepoStatus(
        repoPath,
        updated.trackedPaths,
        updated.uncheckedRemotes,
        updated.pathStacks,
        config.stackDefaults
      );
      Object.assign(cachePatch, status, { remotes: withLinks(status.remotes) });
    }

    patchCachedRepo(repoPath, cachePatch);
    if (archived !== undefined) syncWatchers(); // archiving stops watching, unarchiving resumes
    return { repo: { ...updated, ...cachePatch } };
  });

  // repos:runAction — every action, three response shapes (see docs/actions.md):
  //   push/fetch/pull     — built-in (plus fast-forward, the bulk pull), returns a finished result
  //   test/build/deploy/start/custom — starts a session; the terminal panel/session:* channels (see
  //                          sessions.js) carry the actual output and completion from here on
  //   { error }           — anything rejected before either of those happens (unknown repo or
  //                          action, no steps configured, a session already running)
  ipcMain.handle('repos:runAction', async (event, repoPath, actionKey) => {
    const config = getConfig();
    const repoRow = getRepoRow(repoPath);
    if (!repoRow) return { error: 'Unknown repo. Run repos:scan first.' };

    // The three built-ins — push, fetch, pull — finish within the call and return a result:
    // exit code, output, and the repo's whole refreshed status (`status`, also patched into the
    // cache) so the row updates at once. Everything else is a session action, below.
    if (TRANSIENT[actionKey]) {
      const { run, label } = TRANSIENT[actionKey];
      const { results, status } = await run(repoPath, repoRow, config.stackDefaults);
      // Why each remote failed (auth, host-key, network, timeout…) with a hint for the user.
      const failures = results
        .filter((r) => !r.ok && !r.skipped)
        .map((r) => ({ remote: r.name ?? null, reason: r.reason ?? 'other', hint: r.hint ?? null }));
      const refreshed = { ...status, remotes: withLinks(status.remotes) };
      // The outcome of the last fetch stays on the row (memory only) until the next one, so a repo
      // whose remote refused the connection is visible in the list, not just in a toast.
      if (actionKey === 'fetch') refreshed.lastFetch = { at: new Date().toISOString(), ok: failures.length === 0, failures };
      patchCachedRepo(repoPath, refreshed);
      const named = results.length > 1 || results[0]?.name;
      return {
        action: actionKey,
        command: label(results),
        exitCode: results.some((r) => !r.ok) ? 1 : 0,
        skipped: results[0]?.skipped ?? null,
        failures,
        stdout: results.map((r) => (named ? `[${r.name}]\n${r.stdout}` : r.stdout)).join('\n'),
        stderr: results.map((r) => (named && r.stderr ? `[${r.name}]\n${r.stderr}` : r.stderr)).filter(Boolean).join('\n'),
        status: refreshed,
        // kept for older callers that read these at the top level
        remotes: refreshed.remotes,
        needsPush: refreshed.needsPush,
        pathStatuses: refreshed.pathStatuses,
        actions: refreshed.actions,
      };
    }

    if (!isValidActionName(actionKey)) {
      return { error: `Unknown action "${actionKey}"` };
    }

    // Resolve against current status, not the DB row alone — pathStatuses (and therefore
    // stack-defaulted test/build steps) can only be known by actually looking at the working
    // tree right now, and an override may have changed since the last scan.
    const before = await recomputeRepoStatus(
      repoPath,
      repoRow.trackedPaths,
      repoRow.uncheckedRemotes,
      repoRow.pathStacks,
      config.stackDefaults
    );
    const steps = before.actions[actionKey];
    if (!steps || steps.length === 0) {
      return { error: `No steps configured for action "${actionKey}" on this repo` };
    }

    // Commands that come from the repo's own .repocafe.json run only once the user has approved
    // that exact version of the file's actions — a clone, a pull or a branch switch can change
    // them. The renderer shows every command and calls repos:trustConfig with the hash it showed.
    if (before.actionSources[actionKey] === 'repo' && !before.repoConfig.trusted) {
      const config = readRepoConfig(repoPath);
      const commands = Object.entries(config.actions ?? {}).flatMap(([action, list]) =>
        list.map((s) => ({ action, name: s.name, cwd: s.cwd, command: s.command }))
      );
      return {
        error: `${REPO_CONFIG_FILE} defines commands that haven't been approved yet.`,
        needsTrust: true,
        trust: { repoPath, repoName: repoRow.name, action: actionKey, file: REPO_CONFIG_FILE, hash: config.actionsHash, commands },
      };
    }

    const mode = actionMode(actionKey);
    const result = startSession({
      repoPath,
      repoName: repoRow.name,
      action: actionKey,
      mode,
      steps,
      ringBufferLines: config.terminal?.ringBufferLines,
    });

    if (result.error) {
      // conflict: true means this repo already has a session running (one per repo, see docs/actions.md) —
      // the renderer can offer "reveal the panel" using the conflicting session included here.
      return { error: result.error, session: result.session ?? null, conflict: !!result.conflict };
    }

    return { action: actionKey, session: result.session };
  });

  // Approves the actions of a repo's .repocafe.json — only the version the user was shown: if the
  // file changed in between, the hash no longer matches and nothing is approved.
  ipcMain.handle('repos:trustConfig', (event, repoPath, hash) => {
    const row = getRepoRow(repoPath);
    if (!row) return { error: 'Unknown repo.' };
    const config = readRepoConfig(repoPath);
    if (config.error) return { error: config.error };
    if (!config.actionsHash || config.actionsHash !== hash) {
      return { error: `${REPO_CONFIG_FILE} changed since it was shown — review it again.` };
    }
    setTrustedConfigHash(repoPath, hash);
    const summary = repoConfigSummary(config, hash);
    patchCachedRepo(repoPath, { repoConfig: summary });
    return { ok: true, repoConfig: summary };
  });
}
