// Short labels for the failure reasons electron/lib/git-network.js classifies.
export const FAILURE_LABELS = {
  auth: 'authentication needed',
  'host-key': 'unknown host key',
  network: 'remote unreachable',
  timeout: 'timed out',
  'not-found': 'repository not found',
  other: 'failed',
};

/** "origin: authentication needed, mirror: timed out" */
export function describeFailures(failures = []) {
  return failures
    .map((f) => `${f.remote ? `${f.remote}: ` : ''}${FAILURE_LABELS[f.reason] ?? f.reason}`)
    .join(', ');
}

/** Distinct hints, in order. */
export function failureHints(failures = []) {
  return [...new Set(failures.map((f) => f.hint).filter(Boolean))];
}
