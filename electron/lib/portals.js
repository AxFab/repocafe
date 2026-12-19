// Remote URL → web page. A "portal" (GitHub, GitLab, a self-hosted forge…) is configured in
// Settings as { host, webUrl template }; this module parses whatever `git remote get-url` says,
// finds the portal whose host matches, and fills in the template. Pure functions, no I/O.

/**
 * Splits a git remote URL into { host, path } — host lowercased, path without leading/trailing
 * slashes or a trailing `.git`. Understands the three shapes git itself accepts:
 *   https://[user[:token]@]host[:port]/owner/repo(.git)   (also http://, git://)
 *   ssh://[user@]host[:port]/owner/repo(.git)
 *   [user@]host:owner/repo(.git)                           (scp-like)
 * Returns null for local paths, file:// URLs and anything unparseable — those have no web page.
 */
export function parseRemoteUrl(url) {
  if (typeof url !== 'string') return null;
  const raw = url.trim();
  if (!raw) return null;

  let host;
  let repoPath;

  const scheme = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (scheme) {
    const protocol = scheme[1].toLowerCase();
    if (!['https', 'http', 'ssh', 'git', 'git+ssh', 'ssh+git'].includes(protocol)) return null;
    let parsed;
    try {
      // URL() refuses the non-special schemes' authorities in some edge cases; normalising to
      // https:// keeps one parser for all of them — only host and path are read back.
      parsed = new URL(`https://${raw.slice(scheme[0].length)}`);
    } catch {
      return null;
    }
    host = parsed.hostname;
    repoPath = decodeURIComponent(parsed.pathname);
  } else {
    // scp-like: [user@]host:path — but not a Windows drive (C:\x) or a local path.
    const scp = raw.match(/^(?:[^@/\\\s]+@)?([^:/\\\s]+):(?!\/\/)(.+)$/);
    if (!scp || scp[1].length < 2) return null;
    host = scp[1];
    repoPath = scp[2];
  }

  repoPath = repoPath
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/^~[^/]*\//, ''); // ssh://host/~user/repo — the ~user part isn't on the web page
  host = host.toLowerCase().replace(/^\[|\]$/g, '');

  if (!host || !repoPath) return null;
  return { host, path: repoPath };
}

/** Does `host` match a portal's host pattern? Exact, or `*.example.com` for any subdomain. */
export function hostMatches(pattern, host) {
  if (!pattern || !host) return false;
  const p = pattern.toLowerCase();
  const h = host.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // ".example.com"
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return p === h;
}

/** First portal (in configured order) whose host matches, or null. */
export function findPortal(host, portals) {
  return (portals ?? []).find((p) => hostMatches(p.host, host)) ?? null;
}

/**
 * Fills a webUrl template. Each path segment is percent-encoded on its own so a slash inside
 * {path} stays a slash. Returns null if the result isn't an http(s) URL — the caller hands the
 * result to the system browser, so nothing else is allowed through.
 */
export function fillWebUrl(template, { host, path: repoPath }) {
  const segments = repoPath.split('/').filter(Boolean);
  const enc = (s) => s.split('/').map(encodeURIComponent).join('/');
  const values = {
    host,
    path: enc(segments.join('/')),
    owner: enc(segments[0] ?? ''),
    repo: enc(segments[segments.length - 1] ?? ''),
  };
  const filled = template.replace(/\{(host|path|owner|repo)\}/g, (_, k) => values[k]);
  try {
    const url = new URL(filled);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** remote URL + portals → { host, webUrl, portalId } (webUrl/portalId null when unmatched). */
export function resolveRemoteWeb(remoteUrl, portals) {
  const parsed = parseRemoteUrl(remoteUrl);
  if (!parsed) return { host: null, webUrl: null, portalId: null };
  const portal = findPortal(parsed.host, portals);
  if (!portal) return { host: parsed.host, webUrl: null, portalId: null };
  return { host: parsed.host, webUrl: fillWebUrl(portal.webUrl, parsed), portalId: portal.id };
}

/** Adds host/webUrl/portalId to each remote from the scanner. Returns new objects. */
export function decorateRemotes(remotes, portals) {
  return (remotes ?? []).map((r) => ({ ...r, ...resolveRemoteWeb(r.url, portals) }));
}

/** The site a portal's template points at — where its favicon is fetched from. */
export function portalOrigin(template) {
  try {
    const url = new URL(template.replace(/\{[^}]*\}/g, 'x'));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}
