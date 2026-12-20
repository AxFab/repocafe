// electron/lib/activity.js — "what did I commit this week", against a real repo with commits by
// me and by someone else, on several branches, at controlled dates.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitAvailable, createRepo, createScanRoot, removeScanRoot } from '../helpers/git-fixture.js';
import { collectActivity, repoActivity, authorPattern } from '../../electron/lib/activity.js';

const skip = gitAvailable() ? false : 'git is not available on PATH';
const root = createScanRoot();
after(() => removeScanRoot(root));

function commitAs(repo, { name, email, date, file, msg }) {
  writeFileSync(path.join(repo, file), `${msg}\n`);
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  const run = (...a) => execFileSync('git', ['-c', `user.name=${name}`, '-c', `user.email=${email}`, ...a], { cwd: repo, env, stdio: 'pipe' });
  run('add', '.');
  run('commit', '-qm', msg);
}

const ME = { name: 'Fabien', email: 'fabien@axfab.net' };
const OLD_ME = { name: 'Fabien', email: 'fabien@old-client.example' };
const COLLEAGUE = { name: 'Alex', email: 'alex@example.com' };

describe('activity journal', { skip }, () => {
  let repo;
  test('setup', () => {
    repo = createRepo(root, 'client-api');
    execFileSync('git', ['config', 'user.email', ME.email], { cwd: repo });
    commitAs(repo, { ...ME, date: '2026-12-02T10:00:00', file: 'old.txt', msg: 'Two weeks ago' });
    commitAs(repo, { ...ME, date: '2026-12-14T09:30:00', file: 'a.txt', msg: 'Add invoices endpoint' });
    commitAs(repo, { ...COLLEAGUE, date: '2026-12-14T11:00:00', file: 'b.txt', msg: 'Colleague work' });
    execFileSync('git', ['checkout', '-q', '-b', 'feature/export'], { cwd: repo });
    commitAs(repo, { ...ME, date: '2026-12-15T16:45:00', file: 'c.txt', msg: 'CSV export (not merged)' });
    commitAs(repo, { ...OLD_ME, date: '2026-12-16T08:00:00', file: 'd.txt', msg: 'From the old address' });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo });
  });

  const WEEK = { since: '2026-12-14T00:00:00', until: '2026-12-21T00:00:00' };

  test('only my commits in the range, from every branch, newest first', async () => {
    const { commits, identities } = await collectActivity([{ path: repo }], WEEK);
    assert.deepEqual(identities, [ME.email]);
    assert.deepEqual(commits.map((c) => c.subject), ['CSV export (not merged)', 'Add invoices endpoint']);
    assert.equal(commits[0].branch, 'feature/export');
    assert.equal(commits[0].repoPath, repo);
  });

  test('an extra identity from Settings counts too', async () => {
    const { commits } = await collectActivity([{ path: repo }], { ...WEEK, extraIdentities: [OLD_ME.email] });
    assert.ok(commits.some((c) => c.subject === 'From the old address'));
    assert.ok(!commits.some((c) => c.subject === 'Colleague work'));
  });

  test('the date range is respected', async () => {
    const early = await repoActivity(repo, { since: '2026-12-01T00:00:00', until: '2026-12-07T00:00:00', identities: [ME.email] });
    assert.deepEqual(early.map((c) => c.subject), ['Two weeks ago']);
  });

  test('a merge commit is not counted as work', async () => {
    execFileSync('git', ['-c', `user.email=${ME.email}`, '-c', 'user.name=Fabien', 'merge', '-q', '--no-ff', '-m', 'Merge export', 'feature/export'], {
      cwd: repo,
      env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-17T10:00:00', GIT_COMMITTER_DATE: '2026-12-17T10:00:00' },
    });
    const { commits } = await collectActivity([{ path: repo }], WEEK);
    assert.ok(!commits.some((c) => c.subject === 'Merge export'));
    assert.equal(commits.filter((c) => c.subject === 'CSV export (not merged)').length, 1, 'each commit once');
  });

  test('a commit is filed under its author date, even if a rebase moved its commit date', async () => {
    const env = { ...process.env, GIT_AUTHOR_DATE: '2026-12-11T15:00:00', GIT_COMMITTER_DATE: '2026-12-18T09:00:00' };
    writeFileSync(path.join(repo, 'rebased.txt'), 'x\n');
    const run = (...a) => execFileSync('git', ['-c', 'user.name=Fabien', '-c', `user.email=${ME.email}`, ...a], { cwd: repo, env, stdio: 'pipe' });
    run('add', '.');
    run('commit', '-qm', 'Written last Friday, rebased this week');
    const thisWeek = await repoActivity(repo, { ...WEEK, identities: [ME.email] });
    const lastWeek = await repoActivity(repo, { since: '2026-12-07T00:00:00', until: '2026-12-14T00:00:00', identities: [ME.email] });
    assert.ok(!thisWeek.some((c) => c.subject.startsWith('Written last Friday')));
    assert.ok(lastWeek.some((c) => c.subject.startsWith('Written last Friday')));
  });

  test('identities are matched literally, not as regexes', () => {
    assert.equal(authorPattern('a.b+c@x.io'), 'a\\.b\\+c@x\\.io');
  });
});
