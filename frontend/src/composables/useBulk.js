import { reactive } from 'vue';
import { useRepos } from './useRepos.js';
import { fastForwardBlocker } from '../lib/pull.js';

// "Fetch all" and "Pull everything that's behind", over whichever repos the list shows. Runs a few
// repos at a time (network-bound work — more in parallel mostly means more remotes rate-limiting
// you), each through the same IPC call as the per-repo menu, and merges every refreshed status
// back into the list as it lands.
const BULK_CONCURRENCY = 4;

const state = reactive({
  running: null, // 'fetch' | 'pull' | null
  done: 0,
  total: 0,
  report: null, // { kind, ok: [...], skipped: [{ repo, reason }], failed: [{ repo, error }] }
});

async function pool(items, worker) {
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
      state.done++;
    }
  }
  await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, items.length) }, lane));
}

/** Repos that would be fast-forwarded, and those that are behind but can't be (with why). */
export function pullPlan(repos) {
  const ready = [];
  const blocked = [];
  for (const repo of repos) {
    const blocker = fastForwardBlocker(repo);
    if (!blocker) ready.push(repo);
    else if (repo.upstreamBehind > 0 || (repo.behindCount > 0 && blocker !== 'up-to-date')) {
      blocked.push({ repo, reason: blocker });
    }
  }
  return { ready, blocked };
}

export function useBulk() {
  const { applyActionResult } = useRepos();

  async function runBulk(kind, repos, actionKey) {
    if (state.running || repos.length === 0) return;
    state.running = kind;
    state.done = 0;
    state.total = repos.length;
    const report = { kind, ok: [], skipped: [], failed: [] };
    try {
      await pool(repos, async (repo) => {
        try {
          const result = await window.repocafe.runAction(repo.path, actionKey);
          if (result.error) throw new Error(result.error);
          applyActionResult(repo.path, result);
          if (result.skipped) report.skipped.push({ repo, reason: result.skipped });
          else if (result.exitCode !== 0) {
            report.failed.push({ repo, error: (result.stderr || result.stdout || '').trim(), failures: result.failures ?? [] });
          }
          else report.ok.push(repo);
        } catch (err) {
          report.failed.push({ repo, error: err.message });
        }
      });
    } finally {
      state.running = null;
      state.report = report;
    }
    return report;
  }

  /** git fetch on every checked remote of every repo that has one. */
  function fetchAll(repos) {
    return runBulk('fetch', repos.filter((r) => r.hasRemote), 'fetch');
  }

  /** Fast-forwards each repo (no network) — call after fetchAll. Re-checked repo by repo. */
  function pullAll(repos) {
    return runBulk('pull', repos, 'fast-forward');
  }

  function clearReport() {
    state.report = null;
  }

  return { bulk: state, fetchAll, pullAll, clearReport };
}
