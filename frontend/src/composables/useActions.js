import { reactive } from 'vue';

// The built-in, transient actions — push, fetch, pull — which return a finished result (see
// docs/actions.md). Session actions go through useSession.js instead.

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
