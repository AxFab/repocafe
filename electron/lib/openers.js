// "Open in editor / terminal / file manager": turns a command line from Settings (e.g.
// `open -a "Visual Studio Code" {path}`) into an argv and launches it, detached, without a
// shell. Commands only ever come from config.json, never from a repo, and the repo path is
// substituted as a single argument — a folder name with spaces, quotes or `;` stays one argument.
import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * Splits a command line into arguments, shell-style but without any expansion: whitespace
 * separates, "double" and 'single' quotes group, a backslash escapes the next character outside
 * single quotes. Throws on an unterminated quote.
 */
export function splitCommand(line) {
  const args = [];
  let current = '';
  let inArg = false;
  let quote = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) current += line[++i];
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inArg = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      current += line[++i];
      inArg = true;
    } else if (/\s/.test(ch)) {
      if (inArg) args.push(current);
      current = '';
      inArg = false;
    } else {
      current += ch;
      inArg = true;
    }
  }
  if (quote) throw new Error('Unterminated quote in command');
  if (inArg) args.push(current);
  return args;
}

/** Command template + folder → argv, with every `{path}` replaced by the folder. */
export function buildArgv(template, folder) {
  const argv = splitCommand(template).map((arg) => arg.split('{path}').join(folder));
  if (argv.length === 0) throw new Error('Empty command');
  return argv;
}

/**
 * An app launched from the macOS Finder (or a Linux desktop menu) gets a minimal PATH, without
 * the Homebrew or user bin directories your shell adds. Appending the usual ones means a command
 * like `code {path}` or `zed {path}` works the same as it does in a terminal.
 */
export function launchEnv(env = process.env, platform = process.platform, home = env.HOME) {
  if (platform === 'win32') return env;
  const extra =
    platform === 'darwin'
      ? ['/opt/homebrew/bin', '/usr/local/bin']
      : ['/usr/local/bin', home && path.join(home, '.local', 'bin')];
  const parts = (env.PATH ?? '').split(':').filter(Boolean);
  for (const dir of extra.filter(Boolean)) if (!parts.includes(dir)) parts.push(dir);
  return { ...env, PATH: parts.join(':') };
}

/**
 * Starts the command and resolves once the OS has actually spawned it, or rejects with a
 * readable message (typically "not found"). The child is detached and not waited on — an editor
 * outlives the click that opened it.
 */
export function launch(template, folder) {
  const argv = buildArgv(template, folder);
  return new Promise((resolve, reject) => {
    let child;
    // With shell: true Node joins the arguments with spaces, so each one is quoted on Windows
    // (a double quote can't appear in a Windows file name, so no escaping is needed).
    const args = process.platform === 'win32' ? argv.slice(1).map((a) => `"${a}"`) : argv.slice(1);
    try {
      child = spawn(argv[0], args, {
        cwd: folder,
        detached: true,
        stdio: 'ignore',
        env: launchEnv(),
        // Windows: `code`, `wt` and friends are .cmd shims that only a shell can resolve.
        shell: process.platform === 'win32',
        windowsHide: true,
      });
    } catch (err) {
      reject(new Error(`Couldn't run "${argv[0]}": ${err.message}`));
      return;
    }
    child.once('error', (err) => {
      reject(
        new Error(
          err.code === 'ENOENT'
            ? `"${argv[0]}" was not found. Check the command in Settings.`
            : `Couldn't run "${argv[0]}": ${err.message}`
        )
      );
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
