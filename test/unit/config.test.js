// electron/config.js — defaults, merging, the legacy single scanRoot, and saving from Settings.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTempHome, removeTempHome } from '../helpers/tmp-home.js';

const home = createTempHome();
const config = await import('../../electron/config.js');

after(() => removeTempHome(home));

describe('mergeWithDefaults', () => {
  test('a legacy scanRoot becomes a one-item scanRoots', () => {
    const merged = config.mergeWithDefaults({ scanRoot: '/srv/code' });
    assert.deepEqual(merged.scanRoots, ['/srv/code']);
    assert.equal('scanRoot' in merged, false);
  });

  test('scanRoots wins over a leftover scanRoot', () => {
    const merged = config.mergeWithDefaults({ scanRoot: '/old', scanRoots: ['/a', '/b'] });
    assert.deepEqual(merged.scanRoots, ['/a', '/b']);
  });

  test('~ in a scan root expands to the home directory', () => {
    const merged = config.mergeWithDefaults({ scanRoots: ['~/work'] });
    assert.deepEqual(merged.scanRoots, [path.join(os.homedir(), 'work')]);
  });

  test('overriding one open-with command keeps the defaults for the others', () => {
    const merged = config.mergeWithDefaults({ openWith: { editor: 'zed {path}' } });
    assert.equal(merged.openWith.editor, 'zed {path}');
    assert.equal(merged.openWith.terminal, config.defaultOpenWith().terminal);
  });

  test('an empty command is kept as empty, not replaced by the default', () => {
    const merged = config.mergeWithDefaults({ openWith: { terminal: '' } });
    assert.equal(merged.openWith.terminal, '');
  });

  test('portals default to the built-in list, and a configured list replaces it outright', () => {
    assert.deepEqual(
      config.mergeWithDefaults({}).portals.map((p) => p.id),
      config.DEFAULT_PORTALS.map((p) => p.id)
    );
    const mine = [{ id: 'devlab', name: 'Devlab', host: 'devlab.example', webUrl: 'https://devlab.example/{path}' }];
    assert.deepEqual(config.mergeWithDefaults({ portals: mine }).portals, mine);
  });
});

describe('mergeWithDefaults — updates', () => {
  test('update checks are not asked yet by default, and a stored answer survives', () => {
    assert.deepEqual(config.mergeWithDefaults({}).updates, { checkAutomatically: null });
    assert.deepEqual(config.mergeWithDefaults({ updates: { checkAutomatically: true } }).updates, {
      checkAutomatically: true,
    });
    assert.deepEqual(config.mergeWithDefaults({ updates: 'garbage' }).updates, { checkAutomatically: null });
  });
});

describe('defaultOpenWith', () => {
  test('macOS defaults go through `open -a`, which needs no PATH setup', () => {
    const d = config.defaultOpenWith('darwin');
    assert.match(d.editor, /^open -a /);
    assert.match(d.terminal, /^open -a /);
    assert.equal(d.files, '');
  });

  test('every non-empty default contains {path}', () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      for (const cmd of Object.values(config.defaultOpenWith(platform))) {
        if (cmd) assert.ok(cmd.includes('{path}'), `${platform}: ${cmd}`);
      }
    }
  });
});

describe('loadConfig / saveConfig / getConfig', () => {
  test('first load writes a config file with scanRoots', () => {
    const loaded = config.loadConfig();
    const onDisk = JSON.parse(readFileSync(config.CONFIG_PATH, 'utf8'));
    assert.ok(Array.isArray(onDisk.scanRoots));
    assert.deepEqual(loaded.scanRoots, onDisk.scanRoots);
  });

  test('saving keeps keys the patch does not touch, including unknown ones', () => {
    writeFileSync(
      config.CONFIG_PATH,
      JSON.stringify({ scanRoot: '/legacy', cacheTTL: 42, myOwnKey: 'kept' }, null, 2)
    );
    const saved = config.saveConfig({ scanRoots: ['/a', '/b'] });
    const onDisk = JSON.parse(readFileSync(config.CONFIG_PATH, 'utf8'));
    assert.deepEqual(onDisk.scanRoots, ['/a', '/b']);
    assert.equal(onDisk.scanRoot, undefined, 'legacy key removed once scanRoots is saved');
    assert.equal(onDisk.cacheTTL, 42);
    assert.equal(onDisk.myOwnKey, 'kept');
    assert.deepEqual(saved.scanRoots, ['/a', '/b']);
  });

  test('getConfig reflects a save immediately, without re-reading the file', () => {
    config.saveConfig({ openWith: { editor: 'subl {path}', terminal: '', files: '' } });
    assert.equal(config.getConfig().openWith.editor, 'subl {path}');
    assert.equal(config.getConfig().openWith.terminal, '');
  });
});
