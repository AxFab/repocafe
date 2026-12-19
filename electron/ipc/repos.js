// Repo listing/scanning/editing + the two transient actions (push, fetch) + starting a session
// action (test/build/deploy/start) — everything reachable through repos:runAction. Actually
// *watching* a session once started (live output, stop/restart/close) is sessions.js's job — repo
// concerns and session concerns stay in separate files.
import { ipcMain } from 'electron';
import {
  scanRepos,
  recomputeRepoStatus,
  fetchRemotesAndRefresh,
  pushRemotesAndRefresh,
} from '../lib/git-scanner.js';
import { getCached, setCached, patchCachedRepo, invalidateCache, mapCached } from '../lib/cache.js';
import { getRepoRow, updateRepoMeta, setActionOverride, getNamespaces, getStacks } from '../lib/db.js';
import { validateRepoPatch } from '../lib/patch-validation.js';
import { startSession } from '../lib/session-manager.js';
import { getConfig } from '../config.js';
import { decorateRemotes } from '../lib/portals.js';

// All four run through the session engine — test/build/deploy serially fail-fast, start in
// parallel. See docs/actions.md.
const SESSION_ACTIONS = ['test', 'build', 'deploy', 'start'];

// Every remote that leaves this file carries host/webUrl/portalId from the current portals
// config (see electron/lib/portals.js) — the scanner itself only knows about git.
function withLinks(remotes) {
  return decorateRemotes(remotes, getConfig().portals);
}

async function scanAll() {
  const config = getConfig();
  const repos = await scanRepos({
    scanRoots: config.scanRoots,
    ignoredFolders: config.ignoredFolders,
    stackDefaults: config.stackDefaults,
  });
  const decorated = repos.map((r) => ({ ...r, remotes: withLinks(r.remotes) }));
  setCached(decorated, config.cacheTTL);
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
      cacheTTL: config.cacheTTL,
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
    const { priority, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides } =
      validated.patch;

    const existing = getRepoRow(repoPath);
    if (!existing) return { error: 'Unknown repo. Run repos:scan first.' };

    const updated = updateRepoMeta(repoPath, {
      priority,
      notes,
      namespace,
      trackedPaths,
      uncheckedRemotes,
      pathStacks,
    });

    if (actionOverrides !== undefined) {
      for (const [key, steps] of Object.entries(actionOverrides)) {
        setActionOverride(repoPath, key, steps);
      }
    }

    const cachePatch = {
      priority: updated.priority,
      notes: updated.notes,
      namespace: updated.namespace,
      trackedPaths: updated.trackedPaths,
      uncheckedRemotes: updated.uncheckedRemotes,
      pathStacks: updated.pathStacks,
    };

    if (
      trackedPaths !== undefined ||
      uncheckedRemotes !== undefined ||
      pathStacks !== undefined ||
      actionOverrides !== undefined
    ) {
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
    return { repo: { ...updated, ...cachePatch } };
  });

  // repos:runAction — all six actions, three response shapes (see docs/actions.md):
  //   push/fetch          — built-in, fan out over every checked remote, returns a finished result
  //   test/build/deploy/start — starts a session; the terminal panel/session:* channels (see
  //                          sessions.js) carry the actual output and completion from here on
  //   { error }           — anything rejected before either of those happens (unknown repo or
  //                          action, no steps configured, a session already running)
  ipcMain.handle('repos:runAction', async (event, repoPath, actionKey) => {
    const config = getConfig();
    const repoRow = getRepoRow(repoPath);
    if (!repoRow) return { error: 'Unknown repo. Run repos:scan first.' };

    if (actionKey === 'fetch') {
      const { fetchResults, remotes: rawRemotes, needsPush, pathStatuses, actions } =
        await fetchRemotesAndRefresh(
          repoPath,
          repoRow.trackedPaths,
          repoRow.uncheckedRemotes,
          repoRow.pathStacks,
          config.stackDefaults
        );
      const remotes = withLinks(rawRemotes);
      patchCachedRepo(repoPath, { remotes, needsPush, pathStatuses, actions });

      const anyFailed = fetchResults.some((r) => !r.ok);
      const stdout = fetchResults.map((r) => `[${r.name}]\n${r.stdout}`).join('\n');
      const stderr = fetchResults.map((r) => `[${r.name}]\n${r.stderr}`).filter(Boolean).join('\n');
      return {
        action: actionKey,
        command: `git fetch (${fetchResults.map((r) => r.name).join(', ') || 'no checked remotes'})`,
        exitCode: anyFailed ? 1 : 0,
        stdout,
        stderr,
        remotes,
        needsPush,
        pathStatuses,
        actions,
      };
    }

    if (actionKey === 'push') {
      const { pushResults, remotes: rawRemotes, needsPush, pathStatuses, actions } =
        await pushRemotesAndRefresh(
          repoPath,
          repoRow.trackedPaths,
          repoRow.uncheckedRemotes,
          repoRow.pathStacks,
          config.stackDefaults
        );
      const remotes = withLinks(rawRemotes);
      patchCachedRepo(repoPath, { remotes, needsPush, pathStatuses, actions });

      const anyFailed = pushResults.some((r) => !r.ok);
      const stdout = pushResults.map((r) => `[${r.name}]\n${r.stdout}`).join('\n');
      const stderr = pushResults.map((r) => `[${r.name}]\n${r.stderr}`).filter(Boolean).join('\n');
      return {
        action: actionKey,
        command: `git push (${pushResults.map((r) => r.name).join(', ') || 'no checked remotes'})`,
        exitCode: anyFailed ? 1 : 0,
        stdout,
        stderr,
        remotes,
        needsPush,
        pathStatuses,
        actions,
      };
    }

    if (!SESSION_ACTIONS.includes(actionKey)) {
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

    const mode = actionKey === 'start' ? 'parallel' : 'serial';
    const result = startSession({
      repoPath,
      repoName: repoRow.name,
      action: actionKey,
      mode,
      steps,
      ringBufferLines: config.terminal?.ringBufferLines,
    });

    if (result.error) {
      // conflict: true means the global one-session rule refused this (see docs/actions.md) —
      // the renderer can offer "reveal the panel" using the conflicting session included here.
      return { error: result.error, session: result.session ?? null, conflict: !!result.conflict };
    }

    return { action: actionKey, session: result.session };
  });
}
