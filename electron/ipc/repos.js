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
    const { priority, notes, namespace, trackedPaths, uncheckedRemotes, pathStacks, actionOverrides, storeInRepo } =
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
      // conflict: true means the global one-session rule refused this (see docs/actions.md) —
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
