// electron/lib/openers.js — turning a Settings command line into a process, without a shell.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { splitCommand, buildArgv, launchEnv, launch } from '../../electron/lib/openers.js';

describe('splitCommand', () => {
  test('splits on whitespace and honours both kinds of quotes', () => {
    assert.deepEqual(splitCommand('open -a "Visual Studio Code" {path}'), [
      'open', '-a', 'Visual Studio Code', '{path}',
    ]);
    assert.deepEqual(splitCommand(`say 'it''s'  "a \\"b\\""`), ['say', 'its', 'a "b"']);
  });

  test('a backslash escapes outside quotes, and is literal inside single quotes', () => {
    assert.deepEqual(splitCommand('a\\ b \'c\\d\''), ['a b', 'c\\d']);
  });

  test('an empty quoted argument is kept', () => {
    assert.deepEqual(splitCommand('x "" y'), ['x', '', 'y']);
  });

  test('an unterminated quote throws', () => {
    assert.throws(() => splitCommand('open "oops {path}'), /Unterminated/);
  });
});

describe('buildArgv', () => {
  test('the folder is substituted as one argument, whatever it contains', () => {
    const folder = '/Users/me/my repo; rm -rf ~ "x"';
    assert.deepEqual(buildArgv('code {path}', folder), ['code', folder]);
  });

  test('{path} inside a larger argument is substituted in place', () => {
    assert.deepEqual(buildArgv('term --working-directory={path}', '/a b'), [
      'term', '--working-directory=/a b',
    ]);
  });

  test('an empty command throws', () => {
    assert.throws(() => buildArgv('   ', '/x'), /Empty/);
  });
});

describe('launchEnv', () => {
  test('macOS gets the Homebrew directories appended once', () => {
    const env = launchEnv({ PATH: '/usr/bin:/bin' }, 'darwin');
    assert.equal(env.PATH, '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin');
    assert.equal(launchEnv(env, 'darwin').PATH, env.PATH);
  });

  test('Windows is left alone', () => {
    const env = { PATH: 'C:\\x' };
    assert.equal(launchEnv(env, 'win32'), env);
  });
});

describe('launch', { skip: process.platform === 'win32' && 'POSIX shell paths' }, () => {
  test('runs the command with the folder as an argument', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'repocafe-open-'));
    try {
      const marker = path.join(dir, 'opened.txt');
      const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, process.argv[1])`;
      await launch(`"${process.execPath}" -e ${JSON.stringify(script)} {path}`, dir);
      for (let i = 0; i < 50 && !existsSync(marker); i++) await sleep(50);
      assert.equal(readFileSync(marker, 'utf8'), dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a missing program rejects with a readable message', async () => {
    await assert.rejects(launch('definitely-not-a-real-editor-xyz {path}', tmpdir()), /was not found/);
  });
});
