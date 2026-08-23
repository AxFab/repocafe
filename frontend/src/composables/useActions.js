import { reactive } from 'vue';

// push/fetch only — the two "transient" actions (see docs/actions.md). test/build/deploy/start
// go through useSession.js instead. Talks to the main process over IPC (window.repocafe, see
// electron/preload.cjs) rather than fetch() — no repoPath encoding needed, it's a plain argument.

// Keyed by `${repoPath}:${actionKey}` -> boolean
const pending = reactive({});

export function useActions() {
  function isPending(repoPath, actionKey) {
    return !!pending[`${repoPath}:${actionKey}`];
  }

  /** Runs push or fetch for a repo and returns { exitCode, stdout, stderr, ... } so the caller
   *  can show a toast/modal. */
  async function runAction(repoPath, actionKey) {
    const key = `${repoPath}:${actionKey}`;
    pending[key] = true;
    try {
      const data = await window.repocafe.runAction(repoPath, actionKey);
      if (data.error) throw new Error(data.error);
      return data;
    } finally {
      pending[key] = false;
    }
  }

  return { isPending, runAction };
}
