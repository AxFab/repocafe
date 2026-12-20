// Same rule as fastForwardBlocker() in electron/lib/git-scanner.js — used to preview a bulk pull.
// The main process re-checks against a fresh status before moving anything, so this is advisory.
export function fastForwardBlocker({ branch, upstream, upstreamAhead, upstreamBehind, changedFiles }) {
  if (!branch) return 'detached';
  if (!upstream) return 'no-upstream';
  if (upstreamBehind === null || upstreamBehind === undefined) return 'upstream-gone';
  if (upstreamBehind === 0) return 'up-to-date';
  if (changedFiles > 0) return 'dirty';
  if (upstreamAhead > 0) return 'diverged';
  return null;
}

export const BLOCKER_LABELS = {
  detached: 'detached HEAD',
  'no-upstream': 'no upstream branch',
  'upstream-gone': 'upstream branch deleted',
  'up-to-date': 'already up to date',
  dirty: 'uncommitted changes',
  diverged: 'diverged — has local commits too',
};
