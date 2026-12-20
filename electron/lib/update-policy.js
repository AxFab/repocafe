// Pure decisions behind the updater (electron/updater.js), kept free of Electron so they can be
// unit-tested. The updater itself is a thin layer over electron-updater; everything that decides
// *whether* and *how* an update may be applied lives here.

export const RELEASES_URL = 'https://github.com/AxFab/repocafe/releases';

// Automatic checks, once the user has opted in: shortly after launch (not during it — the first
// scan matters more), then a few times a day for an app that stays open.
export const FIRST_CHECK_DELAY_MS = 15 * 1000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Whether this copy of the app can replace itself, or can only point the user at the download.
 *
 * - Not packaged (`npm run dev`, `npm start`): nothing to update — the source tree is the app.
 * - macOS: never, for now. Squirrel.Mac refuses to install an update into an unsigned app, and
 *   RepoCafé isn't signed (no Apple Developer account). It still *checks*, and sends the user to
 *   the release page.
 * - Linux: only the AppImage updates itself (electron-updater rewrites the file $APPIMAGE points
 *   to). Anything else — an unpacked build, a distro package — is managed elsewhere.
 * - Windows: the NSIS installer handles it.
 */
export function updateMode({ platform, isPackaged, env = {} }) {
  if (!isPackaged) return 'unsupported';
  if (platform === 'darwin') return 'notify';
  if (platform === 'linux') return env.APPIMAGE ? 'install' : 'notify';
  if (platform === 'win32') return 'install';
  return 'notify';
}

/** The page for one release, or the list when the version is unknown. */
export function releasePageUrl(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) {
    return RELEASES_URL;
  }
  return `${RELEASES_URL}/tag/v${version}`;
}

/**
 * The `updates` key of config.json. `checkAutomatically` is a tri-state: `null` means the user
 * hasn't been asked yet, and the app makes no request until they answer.
 */
export function normalizeUpdateSettings(raw) {
  const value = raw?.checkAutomatically;
  return { checkAutomatically: typeof value === 'boolean' ? value : null };
}

/** Turns electron-updater's errors into something worth showing in the UI. */
export function describeUpdateError(err) {
  const message = String(err?.message ?? err ?? 'Unknown error');
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|net::ERR_/i.test(message)) {
    return "Couldn't reach GitHub. Check your connection and try again.";
  }
  if (/\b404\b|latest[-\w]*\.yml/i.test(message)) {
    return 'The latest release has no update information for this platform yet.';
  }
  if (/sha512|checksum/i.test(message)) {
    return "The download didn't match its checksum and was discarded.";
  }
  return message.split('\n')[0].slice(0, 200);
}
