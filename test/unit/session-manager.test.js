// electron/lib/session-manager.js — several sessions at once, one per repo. Real processes:
// `node -e` one-liners that print and exit, or stay up until stopped.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import {
  startSession,
  stopSession,
  closeSession,
  getSessionsReplay,
  getRunningSessionFor,
  onSessionEvent,
  killAllSessionProcesses,
} from '../../electron/lib/session-manager.js';

const skip = process.platform === 'win32' && 'POSIX process groups';
const NODE = JSON.stringify(process.execPath);
const say = (text) => ({ name: 'say', cwd: '/', command: `${NODE} -e "console.log('${text}')"` });
const forever = (text) => ({
  name: 'serve',
  cwd: '/',
  command: `${NODE} -e "console.log('${text}'); setInterval(() => {}, 1000)"`,
});
const repoA = tmpdir(); // any existing directory works as a repo path for spawning
const repoB = `${tmpdir()}/../${tmpdir().split('/').pop()}`; // same dir, different path string

async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(25);
  }
  return false;
}

after(() => killAllSessionProcesses());

// The sessions as the window sees them on (re)attach.
const getSessionsMeta = () => getSessionsReplay();

describe('sessions — one per repo, several at once', { skip }, () => {
  test('two repos can each run a long-lived session at the same time', async () => {
    const a = startSession({ repoPath: repoA, repoName: 'front', action: 'start', mode: 'parallel', steps: [forever('front up')] });
    const b = startSession({ repoPath: repoB, repoName: 'api', action: 'start', mode: 'parallel', steps: [forever('api up')] });
    assert.ok(a.session && b.session, JSON.stringify([a.error, b.error]));
    assert.notEqual(a.session.id, b.session.id);
    assert.equal(getSessionsMeta().filter((s) => s.status === 'running').length, 2);
    assert.ok(await until(() => getSessionsReplay().every((s) => s.steps[0].lines.length > 0)));
    const lines = Object.fromEntries(getSessionsReplay().map((s) => [s.repoName, s.steps[0].lines[0]]));
    assert.deepEqual(lines, { front: 'front up', api: 'api up' });
  });

  test('a second session for a repo that is already running is refused, with the running one', () => {
    const again = startSession({ repoPath: repoA, repoName: 'front', action: 'test', mode: 'serial', steps: [say('x')] });
    assert.equal(again.conflict, true);
    assert.match(again.error, /already has a start session running/);
    assert.equal(again.session.repoName, 'front');
    assert.equal(getRunningSessionFor(repoA).action, 'start');
  });

  test('stopping one session leaves the other running', async () => {
    const front = getSessionsMeta().find((s) => s.repoName === 'front');
    stopSession(front.id);
    assert.ok(await until(() => getSessionsMeta().find((s) => s.id === front.id).status === 'stopped'));
    assert.equal(getSessionsMeta().find((s) => s.repoName === 'api').status, 'running');
  });

  test('a running session cannot be closed; a stopped one can, and is announced as removed', async () => {
    const api = getSessionsMeta().find((s) => s.repoName === 'api');
    assert.match(closeSession(api.id).error, /still running/);
    const front = getSessionsMeta().find((s) => s.repoName === 'front');
    const removed = [];
    const off = onSessionEvent('removed', (e) => removed.push(e.id));
    assert.equal(closeSession(front.id).ok, true);
    off();
    assert.deepEqual(removed, [front.id]);
    assert.equal(getSessionsMeta().some((s) => s.id === front.id), false);
    stopSession(api.id);
    assert.ok(await until(() => getSessionsMeta().find((s) => s.id === api.id).status === 'stopped'));
  });

  test('starting an action replaces that repo’s finished session, not the others', async () => {
    const before = getSessionsMeta().find((s) => s.repoName === 'api');
    const next = startSession({ repoPath: repoB, repoName: 'api', action: 'test', mode: 'serial', steps: [say('tests ok')] });
    assert.ok(next.session);
    assert.ok(await until(() => getSessionsMeta().find((s) => s.id === next.session.id)?.status === 'finished'));
    assert.equal(getSessionsMeta().some((s) => s.id === before.id), false);
    assert.equal(getSessionsMeta().filter((s) => s.repoPath === repoB).length, 1);
  });

  test('line events say which session they belong to', async () => {
    const seen = [];
    const off = onSessionEvent('line', (e) => seen.push(e));
    const s = startSession({ repoPath: repoA, repoName: 'front', action: 'build', mode: 'serial', steps: [say('built')] });
    assert.ok(await until(() => seen.some((e) => e.line === 'built')));
    off();
    assert.equal(seen.find((e) => e.line === 'built').sessionId, s.session.id);
  });
});
