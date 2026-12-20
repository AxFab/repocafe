// Live updates: watches each repo's git directory and tells the caller when something that
// changes its status happened — a commit, a checkout, a stage, a fetch, a stash, a tag — so the
// row refreshes on its own instead of waiting for "Scan now".
//
// Per repo, three non-busy watchers (fs.watch — FSEvents on macOS, inotify on Linux):
//   <gitdir>          HEAD, index, FETCH_HEAD, ORIG_HEAD, MERGE_HEAD, packed-refs
//   <gitdir>/refs     recursive: branches, remote-tracking refs, tags, stash
//   <worktree>        non-recursive, only for .repocafe.json
// Events are debounced per repo. Lock files (index.lock…) are ignored: git writes the lock and
// renames it over the real file, and that rename is the event that counts.
//
// What it can't see: editing a file without touching the index. Editors with git integration
// refresh the index constantly, which shows up here; for the rest, App.vue asks for a refresh when
// the window regains focus. RepoCafé's own reads never write the index (GIT_OPTIONAL_LOCKS=0 in
// git-scanner.js), so watching it can't loop on itself.
import fs from 'node:fs';
import path from 'node:path';

const GIT_FILES = new Set(['HEAD', 'index', 'FETCH_HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'packed-refs']);
export const DEBOUNCE_MS = 400;

/** The real git directory of a worktree: `.git` itself, or where a `.git` file points to
 *  (linked worktrees, submodules). Null if there's none. */
export function resolveGitDir(repoPath) {
  const dotGit = path.join(repoPath, '.git');
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return dotGit;
  try {
    const m = fs.readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)\s*$/m);
    return m ? path.resolve(repoPath, m[1].trim()) : null;
  } catch {
    return null;
  }
}

/** Is this fs.watch event one that can change a repo's status? */
export function isRelevant(kind, filename) {
  if (!filename) return true; // some platforms omit it — assume it matters
  const name = String(filename).replace(/\\/g, '/');
  if (name.endsWith('.lock')) return false;
  if (kind === 'gitdir') return GIT_FILES.has(name);
  if (kind === 'refs') return true;
  if (kind === 'worktree') return name === '.repocafe.json';
  return false;
}

/**
 * createRepoWatcher(onChange) → { sync(repoPaths), close(), watched() }.
 * sync() adds watchers for new paths and drops the ones no longer listed (archived repos aren't
 * passed in). onChange(repoPath) fires at most once per DEBOUNCE_MS burst. A watcher that can't
 * be created (too many watches, no permission) is skipped and reported via onError — the repo
 * still updates with Scan now and on window focus.
 */
export function createRepoWatcher(onChange, { onError = () => {}, debounceMs = DEBOUNCE_MS } = {}) {
  const entries = new Map(); // repoPath -> { watchers: [], timer }

  function trigger(repoPath) {
    const entry = entries.get(repoPath);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (entries.has(repoPath)) onChange(repoPath);
    }, debounceMs);
  }

  function watch(repoPath, target, kind, options = {}) {
    try {
      const w = fs.watch(target, { persistent: false, ...options }, (event, filename) => {
        if (isRelevant(kind, filename)) trigger(repoPath);
      });
      w.on('error', (err) => onError(repoPath, err));
      return w;
    } catch (err) {
      onError(repoPath, err);
      return null;
    }
  }

  function add(repoPath) {
    const gitDir = resolveGitDir(repoPath);
    if (!gitDir) return;
    const watchers = [
      watch(repoPath, gitDir, 'gitdir'),
      watch(repoPath, path.join(gitDir, 'refs'), 'refs', { recursive: true }),
      watch(repoPath, repoPath, 'worktree'),
    ].filter(Boolean);
    entries.set(repoPath, { watchers, timer: null });
  }

  function remove(repoPath) {
    const entry = entries.get(repoPath);
    if (!entry) return;
    clearTimeout(entry.timer);
    for (const w of entry.watchers) w.close();
    entries.delete(repoPath);
  }

  return {
    sync(repoPaths) {
      const wanted = new Set(repoPaths);
      for (const p of [...entries.keys()]) if (!wanted.has(p)) remove(p);
      for (const p of wanted) if (!entries.has(p)) add(p);
    },
    close() {
      for (const p of [...entries.keys()]) remove(p);
    },
    watched() {
      return [...entries.keys()];
    },
  };
}
