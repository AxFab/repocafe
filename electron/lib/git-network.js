// Network git (fetch, push, pull) without ever waiting for a human. RepoCafé has nowhere to type a
// password, so anything that would prompt must fail at once, with a reason the UI can explain:
//
//   GIT_TERMINAL_PROMPT=0     git doesn't ask for an HTTPS username/password on the terminal
//   GIT_ASKPASS / SSH_ASKPASS cleared, so a helper inherited from the launching shell (VS Code's,
//                             for one) can't pop up either; SSH_ASKPASS_REQUIRE=never for OpenSSH
//   GCM_INTERACTIVE=never     Git Credential Manager fails instead of opening a window
//   ssh -o BatchMode=yes      no passphrase, password or "unknown host key" prompt — keys already
//                             loaded in ssh-agent (or the macOS keychain) keep working. Appended to
//                             the repo's own core.sshCommand / GIT_SSH_COMMAND when there is one.
//   detached: true            its own session, so no controlling terminal to read from even when
//                             RepoCafé was started from one (`npm run dev`)
//
// Credential helpers that answer without asking (osxkeychain, libsecret, a cached token) are
// untouched. Stalled transfers are cut by GIT_HTTP_LOW_SPEED_* and ssh's ConnectTimeout, and the
// whole process group is killed after `timeoutMs`.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
export const NETWORK_TIMEOUT_MS = 3 * 60 * 1000;
const KILL_GRACE_MS = 3000;

/** The repo's configured ssh command (core.sshCommand), or null. */
async function configuredSshCommand(repoPath) {
  try {
    const { stdout } = await execFileAsync('git', ['config', '--get', 'core.sshCommand'], { cwd: repoPath });
    return stdout.trim() || null;
  } catch {
    return null; // not set
  }
}

/** Environment for a network git call: same as ours, minus every way to prompt. */
export function nonInteractiveEnv(baseEnv, sshCommand) {
  const env = {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    GIT_HTTP_LOW_SPEED_LIMIT: baseEnv.GIT_HTTP_LOW_SPEED_LIMIT ?? '1000',
    GIT_HTTP_LOW_SPEED_TIME: baseEnv.GIT_HTTP_LOW_SPEED_TIME ?? '30',
  };
  // GIT_SSH (a bare program path) can't take options; leave it alone if that's what's set.
  if (!baseEnv.GIT_SSH || baseEnv.GIT_SSH_COMMAND) {
    const ssh = baseEnv.GIT_SSH_COMMAND || sshCommand || 'ssh';
    env.GIT_SSH_COMMAND = `${ssh} -o BatchMode=yes -o ConnectTimeout=15`;
  }
  return env;
}

/**
 * Turns git's stderr into { reason, hint } the UI can show. reason ∈ auth | host-key | network |
 * timeout | not-found | other.
 */
export function classifyGitFailure(stderr, { timedOut = false } = {}) {
  const text = stderr ?? '';
  if (timedOut) {
    return { reason: 'timeout', hint: 'Took too long and was stopped. Check the network or the remote.' };
  }
  if (/Host key verification failed|host key for .* has changed|No .* host key is known/i.test(text)) {
    return {
      reason: 'host-key',
      hint: 'The remote host is not in ~/.ssh/known_hosts. Connect once from a terminal (ssh -T host) to accept its key.',
    };
  }
  if (
    /terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(publickey|Permission denied, please try again|Invalid username or password|HTTP Basic: Access denied|returned error: 40[13]|passphrase/i.test(
      text
    )
  ) {
    return {
      reason: 'auth',
      hint: 'Authentication needed — RepoCafé never asks for passwords. Load your SSH key in ssh-agent (macOS: ssh-add --apple-use-keychain) or store HTTPS credentials in a helper (git config --global credential.helper osxkeychain).',
    };
  }
  if (/Repository not found|does not appear to be a git repository|returned error: 404|repository '.*' not found/i.test(text)) {
    return { reason: 'not-found', hint: 'The remote repository was not found, or you have no access to it.' };
  }
  if (/Could not resolve host|Connection (refused|timed out|reset)|Network is unreachable|Operation timed out|unable to access|Failed to connect/i.test(text)) {
    return { reason: 'network', hint: 'The remote could not be reached.' };
  }
  return { reason: 'other', hint: null };
}

/**
 * Runs a network git command non-interactively. Resolves (never rejects) with
 * { ok, code, stdout, stderr, timedOut, reason, hint } — reason/hint null on success.
 */
export async function runNetworkGit(args, repoPath, { timeoutMs = NETWORK_TIMEOUT_MS, env = process.env } = {}) {
  const sshCommand = await configuredSshCommand(repoPath);
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child;
    try {
      child = spawn('git', args, {
        cwd: repoPath,
        env: nonInteractiveEnv(env, sshCommand),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
    } catch (err) {
      resolve({ ok: false, code: null, stdout: '', stderr: err.message, timedOut: false, ...classifyGitFailure(err.message) });
      return;
    }

    const killGroup = (signal) => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      setTimeout(() => killGroup('SIGKILL'), KILL_GRACE_MS).unref();
    }, timeoutMs);

    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const finish = (code, errMessage) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const err = errMessage ? `${stderr}${errMessage}` : stderr;
      const ok = code === 0 && !timedOut;
      resolve({
        ok,
        code,
        stdout,
        stderr: err,
        timedOut,
        ...(ok ? { reason: null, hint: null } : classifyGitFailure(err, { timedOut })),
      });
    };
    child.once('error', (err) => finish(null, err.message));
    child.once('close', (code) => finish(code));
  });
}
