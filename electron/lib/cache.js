// Simple in-memory TTL cache for the scan result. A single scan result is
// cached at a time — this is not a general-purpose cache.
let entry = null; // { data, expiresAt }

export function getCached() {
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    entry = null;
    return null;
  }
  return entry.data;
}

export function setCached(data, ttlSeconds) {
  entry = {
    data,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
}

export function invalidateCache() {
  entry = null;
}

/** Patches a single repo's fields in the cached array in place, if it's cached,
 *  so a priority/notes edit shows up immediately without waiting for the next scan. */
export function patchCachedRepo(repoPath, patch) {
  if (!entry) return;
  const idx = entry.data.findIndex((r) => r.path === repoPath);
  if (idx === -1) return;
  entry.data[idx] = { ...entry.data[idx], ...patch };
}

/** Replaces every cached repo with fn(repo), keeping the expiry. No-op when nothing is cached. */
export function mapCached(fn) {
  if (!entry) return;
  entry.data = entry.data.map(fn);
}

export function getCacheMeta() {
  if (!entry) return { cached: false, expiresAt: null };
  return { cached: true, expiresAt: entry.expiresAt };
}
