// Disk space taken by build output and dependencies — node_modules, target, bin/obj, dist… — per
// repo, and freeing it. Which folders are looked for depends on each tracked path's stack.
//
// Freeing deletes for good (a Trash would keep the space taken), so a folder is only freeable when
// every one of these holds, re-checked right before deleting:
//   - its name is in the list for the stack of the tracked path it sits in (BUILD_DIRS)
//   - git ignores it (`git check-ignore`) — git itself considers it disposable
//   - it contains no tracked file (`git ls-files`) — a committed dist/ is never touched
//   - it's a real directory, not a symlink, inside the repo
// Anything else is listed with the reason it isn't freeable.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLimiter } from './limit.js';

const execFileAsync = promisify(execFile);
const READ_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

/** Folders that hold regenerable output, by stack — what `npm install`, `cargo build`,
 *  `dotnet build`… recreate. Go has none: its caches live outside the repo. */
export const BUILD_DIRS = {
  node: ['node_modules', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', 'coverage'],
  rust: ['target'],
  'C#': ['bin', 'obj'],
  Java: ['target', 'build', '.gradle'],
  python: ['.venv', 'venv', '.tox', '.pytest_cache', '.mypy_cache', 'build', 'dist'],
  C: ['build'],
  go: [],
};

/** How to get each folder back, for the confirmation dialog. */
export const REBUILD_HINT = {
  node: 'npm install / npm run build',
  rust: 'cargo build',
  'C#': 'dotnet build',
  Java: 'mvn package / gradle build',
  python: 'recreate the virtualenv, reinstall',
  C: 'make',
};

// du is much faster than walking millions of node_modules files in JS; measured a few at a time.
const diskLimiter = createLimiter(3);
const DU_TIMEOUT_MS = 2 * 60 * 1000;

async function isRealDir(p) {
  try {
    const st = await fs.lstat(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** C# projects nest: every *.csproj folder has its own bin/obj. Finds them a few levels down. */
async function csprojDirs(dir, depth = 3) {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  if (entries.some((e) => e.isFile() && /\.(cs|fs|vb)proj$/i.test(e.name))) out.push(dir);
  if (depth === 0) return out;
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || ['bin', 'obj', 'node_modules'].includes(e.name)) continue;
    out.push(...(await csprojDirs(path.join(dir, e.name), depth - 1)));
  }
  return out;
}

/** Candidate folders of a repo: [{ rel, stack }], rel being repo-relative with forward slashes. */
export async function findCandidates(repoPath, pathStatuses) {
  const found = new Map();
  for (const ps of pathStatuses ?? [{ path: '/', stack: 'unknown' }]) {
    const names = BUILD_DIRS[ps.stack];
    if (!names?.length) continue;
    const base = ps.path === '/' ? repoPath : path.join(repoPath, ps.path.slice(1));
    const bases = ps.stack === 'C#' ? [base, ...(await csprojDirs(base))] : [base];
    for (const b of new Set(bases)) {
      for (const name of names) {
        const abs = path.join(b, name);
        const rel = path.relative(repoPath, abs).split(path.sep).join('/');
        if (!found.has(rel) && (await isRealDir(abs))) found.set(rel, { rel, stack: ps.stack });
      }
    }
  }
  return [...found.values()];
}

async function gitOut(args, cwd) {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, env: READ_ENV, maxBuffer: 8 * 1024 * 1024 });
    return { ok: true, stdout };
  } catch (err) {
    return { ok: false, code: err.code, stdout: err.stdout ?? '' };
  }
}

/** Why a folder can't be freed, or null if it can. */
export async function freeBlocker(repoPath, rel) {
  const abs = path.resolve(repoPath, rel);
  if (!abs.startsWith(repoPath + path.sep)) return 'outside the repo';
  if (!(await isRealDir(abs))) return 'not a folder';
  const tracked = await gitOut(['ls-files', '-z', '--', rel], repoPath);
  if (!tracked.ok || tracked.stdout.length > 0) return 'contains tracked files';
  const ignored = await gitOut(['check-ignore', '-q', '--', rel], repoPath);
  if (!ignored.ok) return 'not ignored by git';
  return null;
}

/** Disk usage of a folder, in bytes (blocks actually used — what deleting gives back). */
export async function measureDir(abs) {
  return diskLimiter(async () => {
    if (process.platform !== 'win32') {
      try {
        const { stdout } = await execFileAsync('du', ['-sk', abs], { timeout: DU_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
        const kb = Number(stdout.trim().split(/\s+/)[0]);
        if (Number.isFinite(kb)) return kb * 1024;
      } catch {
        // fall back to walking it
      }
    }
    return walkSize(abs);
  });
}

async function walkSize(dir) {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await walkSize(p);
    else if (e.isFile()) {
      try {
        total += (await fs.lstat(p)).size;
      } catch {
        // vanished
      }
    }
  }
  return total;
}

/** Measures one repo: { dirs: [{ rel, stack, bytes, freeable, reason }], bytes, freeableBytes, measuredAt }. */
export async function measureRepo(repoPath, pathStatuses) {
  const candidates = await findCandidates(repoPath, pathStatuses);
  const dirs = await Promise.all(
    candidates.map(async ({ rel, stack }) => {
      const [bytes, reason] = await Promise.all([measureDir(path.join(repoPath, rel)), freeBlocker(repoPath, rel)]);
      return { rel, stack, bytes, freeable: !reason, reason };
    })
  );
  // Nested candidates (node_modules inside dist, say) would be counted twice: keep the outer one.
  const kept = dirs.filter((d) => !dirs.some((o) => o !== d && d.rel.startsWith(o.rel + '/')));
  kept.sort((a, b) => b.bytes - a.bytes);
  return {
    dirs: kept,
    bytes: kept.reduce((n, d) => n + d.bytes, 0),
    freeableBytes: kept.filter((d) => d.freeable).reduce((n, d) => n + d.bytes, 0),
    measuredAt: new Date().toISOString(),
  };
}

/**
 * Deletes the given folders of a repo, each only if it's still a candidate and still freeable
 * (see the rules at the top). Returns { freed: [{ rel, bytes }], skipped: [{ rel, reason }] }.
 */
export async function freeDirs(repoPath, rels, pathStatuses) {
  const candidates = new Set((await findCandidates(repoPath, pathStatuses)).map((c) => c.rel));
  const freed = [];
  const skipped = [];
  for (const rel of rels) {
    if (!candidates.has(rel)) {
      skipped.push({ rel, reason: 'not a build folder for this repo’s stack' });
      continue;
    }
    const reason = await freeBlocker(repoPath, rel);
    if (reason) {
      skipped.push({ rel, reason });
      continue;
    }
    const abs = path.join(repoPath, rel);
    const bytes = await measureDir(abs);
    try {
      await fs.rm(abs, { recursive: true, force: true, maxRetries: 2 });
      freed.push({ rel, bytes });
    } catch (err) {
      skipped.push({ rel, reason: err.message });
    }
  }
  return { freed, skipped };
}

