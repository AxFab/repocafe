// The last scan result, in memory: one list of repos, not a general-purpose cache. It doesn't
// expire — the git-directory watchers (lib/watcher.js) and the actions patch it repo by repo, and
// "Scan now" or a change of scan folders replaces it.
let repos = null;

export function getCached() {
  return repos;
}

export function setCached(data) {
  repos = data;
}

export function invalidateCache() {
  repos = null;
}

/** Merges `patch` into one cached repo. A no-op for an unknown repo or an empty cache. */
export function patchCachedRepo(repoPath, patch) {
  if (!repos) return;
  const idx = repos.findIndex((r) => r.path === repoPath);
  if (idx === -1) return;
  repos[idx] = { ...repos[idx], ...patch };
}

/** Replaces every cached repo with fn(repo). A no-op when nothing is cached. */
export function mapCached(fn) {
  if (!repos) return;
  repos = repos.map(fn);
}
