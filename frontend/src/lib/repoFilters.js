// The rules behind the sidebar views and their counts, in one place so a view and its count can
// never disagree. Archived repos only show in the Archived view and in At risk (work that exists
// only on this machine matters even in a repo you've shelved).
import { daysSince } from './relativeTime.js';

export const isArchived = (r) => !!r.archived;

/**
 * Exactly what the path dots show: anything not green — modified or untracked files in a tracked
 * path, or a branch that needs a push (behind some checked remote's tip, missing on it, or no
 * remote at all). A repo with no tracked path has no dots, so it falls back to the same facts
 * repo-wide.
 */
export function needsAttention(r) {
  if (r.pathStatuses?.length) return r.pathStatuses.some((p) => p.dot !== 'green');
  return !!(r.hasUncommitted || r.needsPush);
}

export const isCold = (r) => !!r.lastCommitDate && daysSince(r.lastCommitDate) > 60;
export const hasNotes = (r) => !!r.notes?.trim();
export const isAtRisk = (r) => !!r.atRisk?.any;

/** Built-in views: which repos each one lists. */
export const VIEWS = {
  all: (r) => !isArchived(r),
  attention: (r) => !isArchived(r) && needsAttention(r),
  risk: isAtRisk,
  cold: (r) => !isArchived(r) && isCold(r),
  notes: (r) => !isArchived(r) && hasNotes(r),
  archived: isArchived,
};

export const PRIORITY_RANK = { pinned: 0, normal: 1, low: 2 };
