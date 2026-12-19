// Fetches a portal's favicon and returns it as a data: URL, so the renderer (whose CSP allows no
// remote images) can show it. Only ever runs when the user clicks "Fetch icon" in Settings —
// the one network request RepoCafé makes that isn't git's own. `fetchImpl` is injected (Electron's
// net.fetch in the app, a stub in tests).
import { portalOrigin } from './portals.js';

const MAX_ICON = 200 * 1024;
const MAX_HTML = 1024 * 1024;
const TIMEOUT_MS = 8000;

/** Image type from the first bytes — the server's Content-Type is not trusted. */
export function sniffImageType(buf) {
  const b = buf;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && (b[2] === 1 || b[2] === 2) && b[3] === 0) return 'image/x-icon';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.toString('ascii', 0, 6).startsWith('GIF8')) return 'image/gif';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  const head = b.toString('utf8', 0, Math.min(b.length, 512)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}

/** <link rel="…icon…" href="…"> candidates from a page, best first, resolved against `base`. */
export function findIconLinks(html, base) {
  const links = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = tag.match(/\brel\s*=\s*["']?([^"'>]+)/i)?.[1]?.toLowerCase() ?? '';
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1] ?? tag.match(/\bhref\s*=\s*([^\s>]+)/i)?.[1];
    if (!href || !rel.split(/\s+/).some((r) => r === 'icon' || r === 'apple-touch-icon')) continue;
    try {
      const url = new URL(href, base);
      if (url.protocol === 'https:') links.push({ url: url.toString(), touch: rel.includes('apple-touch') });
    } catch {
      // ignore malformed hrefs
    }
  }
  // Prefer a plain icon over an apple-touch-icon (smaller), keep page order otherwise.
  return links.sort((a, b) => Number(a.touch) - Number(b.touch)).map((l) => l.url);
}

async function getBytes(fetchImpl, url, limit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > limit ? null : buf;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function tryIcon(fetchImpl, url) {
  const buf = await getBytes(fetchImpl, url, MAX_ICON);
  if (!buf || buf.length === 0) return null;
  const type = sniffImageType(buf);
  return type ? `data:${type};base64,${buf.toString('base64')}` : null;
}

/** webUrl template → { icon } or { error }. Tries /favicon.ico, then the icons the homepage declares. */
export async function fetchPortalIcon(webUrlTemplate, fetchImpl) {
  const origin = portalOrigin(webUrlTemplate ?? '');
  if (!origin || !origin.startsWith('https:')) {
    return { error: 'Icons are only fetched over https.' };
  }

  const direct = await tryIcon(fetchImpl, `${origin}/favicon.ico`);
  if (direct) return { icon: direct };

  const page = await getBytes(fetchImpl, `${origin}/`, MAX_HTML);
  if (page) {
    for (const link of findIconLinks(page.toString('utf8'), `${origin}/`).slice(0, 4)) {
      const icon = await tryIcon(fetchImpl, link);
      if (icon) return { icon };
    }
  }
  return { error: `No icon found on ${origin}.` };
}
