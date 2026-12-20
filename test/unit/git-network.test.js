// electron/lib/git-network.js — network git that fails instead of waiting for a password.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { nonInteractiveEnv, classifyGitFailure, runNetworkGit } from '../../electron/lib/git-network.js';
import { gitAvailable } from '../helpers/git-fixture.js';

describe('nonInteractiveEnv', () => {
  test('turns off every prompt and clears inherited askpass helpers', () => {
    const env = nonInteractiveEnv({ PATH: '/bin', GIT_ASKPASS: '/vscode/askpass.sh', SSH_ASKPASS: '/x' }, null);
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(env.GIT_ASKPASS, '');
    assert.equal(env.SSH_ASKPASS, '');
    assert.equal(env.SSH_ASKPASS_REQUIRE, 'never');
    assert.equal(env.GCM_INTERACTIVE, 'never');
    assert.equal(env.GIT_SSH_COMMAND, 'ssh -o BatchMode=yes -o ConnectTimeout=15');
    assert.equal(env.PATH, '/bin');
  });

  test('keeps the ssh command the repo or the environment configured, adding BatchMode', () => {
    assert.equal(
      nonInteractiveEnv({}, 'ssh -i ~/.ssh/work').GIT_SSH_COMMAND,
      'ssh -i ~/.ssh/work -o BatchMode=yes -o ConnectTimeout=15'
    );
    assert.match(nonInteractiveEnv({ GIT_SSH_COMMAND: 'ssh -p 2222' }, 'ignored').GIT_SSH_COMMAND, /^ssh -p 2222 -o BatchMode=yes/);
  });

  test('a bare GIT_SSH program is left alone (it takes no options)', () => {
    assert.equal(nonInteractiveEnv({ GIT_SSH: '/usr/bin/plink' }, null).GIT_SSH_COMMAND, undefined);
  });
});

describe('classifyGitFailure', () => {
  const cases = [
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'auth'],
    ['git@github.com: Permission denied (publickey).', 'auth'],
    ["remote: HTTP Basic: Access denied\nfatal: Authentication failed for 'https://gitlab.com/x.git/'", 'auth'],
    ['Host key verification failed.\nfatal: Could not read from remote repository.', 'host-key'],
    ["ssh: Could not resolve hostname devlab: nodename nor servname provided", 'network'],
    ["fatal: unable to access 'https://x/': Failed to connect to x port 443", 'network'],
    ['ERROR: Repository not found.', 'not-found'],
    ['ssh: not found', 'other'],
  ];
  for (const [stderr, reason] of cases) {
    test(`${reason}: ${stderr.split('\n')[0].slice(0, 50)}`, () => assert.equal(classifyGitFailure(stderr).reason, reason));
  }

  test('every failure the user can act on comes with a hint', () => {
    for (const r of ['auth', 'host-key', 'network', 'not-found']) {
      const stderr = cases.find(([, reason]) => reason === r)[0];
      assert.ok(classifyGitFailure(stderr).hint, r);
    }
    assert.equal(classifyGitFailure('', { timedOut: true }).reason, 'timeout');
  });
});

describe('runNetworkGit', { skip: !gitAvailable() && 'git is not available on PATH' }, () => {
  let dir;
  let authServer;
  let silentServer;
  let authPort;
  let silentPort;

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'repocafe-net-'));
    execFileSync('git', ['init', '-q', dir]);
    // An HTTP remote that always wants credentials, and one that accepts and never answers.
    authServer = http.createServer((req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="repo"' });
      res.end();
    });
    silentServer = net.createServer(() => {});
    await new Promise((r) => authServer.listen(0, '127.0.0.1', r));
    await new Promise((r) => silentServer.listen(0, '127.0.0.1', r));
    authPort = authServer.address().port;
    silentPort = silentServer.address().port;
  });

  after(() => {
    authServer.close();
    silentServer.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('a remote asking for a password fails at once with reason auth — no helper is ever run', async () => {
    const askpass = path.join(dir, 'askpass.sh');
    const marker = path.join(dir, 'askpass-was-called');
    writeFileSync(askpass, `#!/bin/sh\ntouch "${marker}"\necho secret\n`);
    chmodSync(askpass, 0o755);
    const started = Date.now();
    const r = await runNetworkGit(['ls-remote', `http://127.0.0.1:${authPort}/repo.git`], dir, {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '1', GIT_ASKPASS: askpass, SSH_ASKPASS: askpass },
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'auth');
    assert.ok(r.hint);
    assert.ok(Date.now() - started < 10000);
    assert.equal(existsSync(marker), false, 'an askpass helper inherited from the environment must not run');
  });

  test('a remote that never answers is stopped at the timeout', async () => {
    const r = await runNetworkGit(['ls-remote', `http://127.0.0.1:${silentPort}/repo.git`], dir, { timeoutMs: 700 });
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, true);
    assert.equal(r.reason, 'timeout');
  });

  test('a successful command reports no reason', async () => {
    const r = await runNetworkGit(['--version'], dir);
    assert.equal(r.ok, true);
    assert.equal(r.reason, null);
  });
});
