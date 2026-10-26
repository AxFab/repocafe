// Loads ~/.repocafe/config.json, creating it with sane defaults on first run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Everything the app persists lives in one directory. REPOCAFE_HOME overrides it — that's what
// the test suite uses to point config + database at a throwaway temp dir instead of the real
// ~/.repocafe (see test/helpers/tmp-home.js), and it doubles as an escape hatch for anyone who
// wants their config somewhere else.
export const REPOCAFE_DIR = process.env.REPOCAFE_HOME || path.join(os.homedir(), '.repocafe');
export const CONFIG_PATH = path.join(REPOCAFE_DIR, 'config.json');
export const DB_PATH = path.join(REPOCAFE_DIR, 'db.pdb');

const DEFAULT_CONFIG = {
  scanRoot: path.join(os.homedir(), 'code'),
  cacheTTL: 300,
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
};

function ensureRepocafeDir() {
  if (!fs.existsSync(REPOCAFE_DIR)) {
    fs.mkdirSync(REPOCAFE_DIR, { recursive: true });
  }
}

export function loadConfig() {
  ensureRepocafeDir();

  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n');
    return { ...DEFAULT_CONFIG };
  }

  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    // Merge with defaults so a partially-filled config.json still works. stackDefaults merges
    // one level deeper so e.g. overriding just `stackDefaults.build.node` doesn't drop every
    // other stack's default. A leftover `actions` key from before this shape existed is simply
    // not read — harmless, but not migrated (a flat "npm test" string can't be un-guessed into
    // "the node stack's test command" reliably, so we don't try).
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      stackDefaults: {
        test: { ...DEFAULT_CONFIG.stackDefaults.test, ...(parsed.stackDefaults?.test || {}) },
        build: { ...DEFAULT_CONFIG.stackDefaults.build, ...(parsed.stackDefaults?.build || {}) },
      },
      ignoredFolders: parsed.ignoredFolders ?? DEFAULT_CONFIG.ignoredFolders,
      terminal: {
        ringBufferLines:
          parsed.terminal?.ringBufferLines ?? DEFAULT_CONFIG.terminal.ringBufferLines,
      },
    };
  } catch (err) {
    throw new Error(`Failed to parse ${CONFIG_PATH}: ${err.message}`);
  }
}
