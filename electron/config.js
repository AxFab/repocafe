// Loads ~/.repocafe/config.json, creating it with sane defaults on first run, and writes it back
// when the Settings screen saves. The rest of the app reads the live value through getConfig(),
// so a save takes effect immediately — no restart.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeUpdateSettings } from './lib/update-policy.js';

// Everything the app persists lives in one directory. REPOCAFE_HOME overrides it — that's what
// the test suite uses to point config + database at a throwaway temp dir instead of the real
// ~/.repocafe (see test/helpers/tmp-home.js), and it doubles as an escape hatch for anyone who
// wants their config somewhere else.
export const REPOCAFE_DIR = process.env.REPOCAFE_HOME || path.join(os.homedir(), '.repocafe');
export const CONFIG_PATH = path.join(REPOCAFE_DIR, 'config.json');
export const DB_PATH = path.join(REPOCAFE_DIR, 'db.pdb');

/**
 * Commands used by the "open in…" buttons, per platform. Each is a command line where `{path}`
 * stands for the repo's directory; it's split into arguments and spawned without a shell (see
 * electron/lib/openers.js). An empty string means "use the system default" for `files`, and
 * "hide the button" for `editor` and `terminal`.
 *
 * macOS goes through `open -a`, which lives in /usr/bin and so works even though an app started
 * from the Finder doesn't inherit the PATH of your shell (where `code` usually lives).
 */
export function defaultOpenWith(platform = process.platform) {
  if (platform === 'darwin') {
    return {
      editor: 'open -a "Visual Studio Code" {path}',
      terminal: 'open -a Terminal {path}',
      files: '',
    };
  }
  if (platform === 'win32') {
    return { editor: 'code {path}', terminal: 'wt -d {path}', files: '' };
  }
  return {
    editor: 'code {path}',
    terminal: 'x-terminal-emulator --working-directory={path}',
    files: '',
  };
}

/**
 * Git portals turn a remote URL into a web page. `host` is matched against the host of the
 * remote (`*.example.com` matches any subdomain; an SSH alias from ~/.ssh/config works too), and
 * `webUrl` is a template: {host}, {path} (owner/repo, without .git), {owner}, {repo}.
 * `icon` is a data: URL fetched on demand from the Settings screen — never automatically.
 */
export const DEFAULT_PORTALS = [
  { id: 'github', name: 'GitHub', host: 'github.com', webUrl: 'https://github.com/{path}', icon: null },
  { id: 'gitlab', name: 'GitLab', host: 'gitlab.com', webUrl: 'https://gitlab.com/{path}', icon: null },
  {
    id: 'bitbucket',
    name: 'Bitbucket',
    host: 'bitbucket.org',
    webUrl: 'https://bitbucket.org/{path}',
    icon: null,
  },
  {
    id: 'codeberg',
    name: 'Codeberg',
    host: 'codeberg.org',
    webUrl: 'https://codeberg.org/{path}',
    icon: null,
  },
];

function defaultConfig() {
  return {
    scanRoots: [path.join(os.homedir(), 'code')],
    // Default command per stack for the two actions that vary by stack (see docs/actions.md).
    // A repo-level override always wins; a stack with no entry here simply contributes no step —
    // there's no universal "build" for every stack (python, notably, has none by default).
    // push/fetch are built-in (no command); deploy/start are always repo-only, never defaulted here.
    stackDefaults: {
      test: {
        node: 'npm test',
        python: 'pytest',
        go: 'go test ./...',
        rust: 'cargo test',
        Java: 'mvn test',
      },
      build: {
        node: 'npm run build',
        go: 'go build ./...',
        rust: 'cargo build',
        Java: 'mvn package',
        C: 'make',
        'C#': 'dotnet build',
      },
    },
    ignoredFolders: ['node_modules', '.git', 'dist'],
    // Session engine knobs (see docs/actions.md "Log capture"). ringBufferLines caps how many
    // lines of output each step's session keeps — oldest lines drop once a step exceeds it.
    terminal: {
      ringBufferLines: 10000,
    },
    openWith: defaultOpenWith(),
    portals: DEFAULT_PORTALS.map((p) => ({ ...p })),
    // Extra author identities (emails or names) counted as "me" by the activity journal, on top
    // of each repo's own user.email.
    activityAuthors: [],
    // Update checks against GitHub Releases. null = not asked yet: no request is made until the
    // user answers (see electron/updater.js).
    updates: { checkAutomatically: null },
  };
}

/** `~` and `~/x` → the home directory. Anything else is returned resolved but otherwise as-is. */
export function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

/**
 * Merges a parsed config.json over the defaults so a partially-filled file still works.
 * stackDefaults and openWith merge one level deeper, so overriding one entry doesn't drop the
 * others. A single `scanRoot` (the key older config files use) becomes a one-item
 * `scanRoots`; if both are present, `scanRoots` wins.
 */
export function mergeWithDefaults(parsed) {
  const defaults = defaultConfig();
  const { scanRoot, ...rest } = parsed ?? {};

  let scanRoots = defaults.scanRoots;
  if (Array.isArray(rest.scanRoots)) scanRoots = rest.scanRoots;
  else if (typeof scanRoot === 'string' && scanRoot) scanRoots = [scanRoot];

  return {
    ...defaults,
    ...rest,
    scanRoots: scanRoots.filter((r) => typeof r === 'string' && r).map(expandHome),
    stackDefaults: {
      test: { ...defaults.stackDefaults.test, ...(rest.stackDefaults?.test || {}) },
      build: { ...defaults.stackDefaults.build, ...(rest.stackDefaults?.build || {}) },
    },
    ignoredFolders: rest.ignoredFolders ?? defaults.ignoredFolders,
    terminal: {
      ringBufferLines: rest.terminal?.ringBufferLines ?? defaults.terminal.ringBufferLines,
    },
    openWith: { ...defaults.openWith, ...(rest.openWith || {}) },
    portals: Array.isArray(rest.portals) ? rest.portals : defaults.portals,
    activityAuthors: Array.isArray(rest.activityAuthors) ? rest.activityAuthors.filter((a) => typeof a === 'string') : [],
    updates: normalizeUpdateSettings(rest.updates),
  };
}

function ensureRepocafeDir() {
  if (!fs.existsSync(REPOCAFE_DIR)) {
    fs.mkdirSync(REPOCAFE_DIR, { recursive: true });
  }
}

/** Reads config.json from disk (creating it on first run). Prefer getConfig() in app code. */
export function loadConfig() {
  ensureRepocafeDir();

  if (!fs.existsSync(CONFIG_PATH)) {
    const fresh = defaultConfig();
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(fresh, null, 2) + '\n');
    return fresh;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse ${CONFIG_PATH}: ${err.message}`);
  }
  return mergeWithDefaults(parsed);
}

let current = null;

/** The live config: read from disk once, then kept up to date by saveConfig(). */
export function getConfig() {
  if (!current) current = loadConfig();
  return current;
}

/**
 * Applies an already-validated patch (see electron/lib/settings-validation.js), writes the file
 * and updates the live config. Keys in config.json that the patch doesn't touch — including any
 * the app doesn't know about — are kept as they are. The write goes to a temp file first and is
 * renamed over the original, so a crash mid-write can't leave a half-written config behind.
 */
export function saveConfig(patch) {
  ensureRepocafeDir();

  let onDisk = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      onDisk = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch {
      onDisk = {}; // unparseable: the save replaces it with a valid file
    }
  }

  const next = { ...onDisk, ...patch };
  if (patch.scanRoots !== undefined) delete next.scanRoot; // legacy key, superseded

  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  fs.renameSync(tmp, CONFIG_PATH);

  current = mergeWithDefaults(next);
  return current;
}
