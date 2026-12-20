// electron/lib/settings-validation.js — the gate between the Settings screen and config.json.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { validateSettingsPatch, isValidWebUrlTemplate } from '../../electron/lib/settings-validation.js';

const portal = (over = {}) => ({
  id: 'gh',
  name: 'GitHub',
  host: 'github.com',
  webUrl: 'https://github.com/{path}',
  icon: null,
  ...over,
});

describe('validateSettingsPatch — general', () => {
  test('only the keys that were sent end up in the patch', () => {
    const { patch } = validateSettingsPatch({ ignoredFolders: ['node_modules'] });
    assert.deepEqual(Object.keys(patch), ['ignoredFolders']);
  });

  test('an empty body is refused', () => {
    assert.ok(validateSettingsPatch({}).error);
    assert.ok(validateSettingsPatch(null).error);
    assert.ok(validateSettingsPatch([]).error);
  });

  test('unknown keys are ignored rather than written to config.json', () => {
    const { patch } = validateSettingsPatch({ ignoredFolders: [], cacheTTL: 1 });
    assert.equal('cacheTTL' in patch, false);
  });
});

describe('scanRoots', () => {
  test('relative paths are refused', () => {
    assert.match(validateSettingsPatch({ scanRoots: ['code'] }).error, /absolute/);
  });

  test('~ expands, duplicates collapse, whitespace is trimmed', () => {
    const { patch } = validateSettingsPatch({ scanRoots: ['~/code', ' ~/code ', '/srv'] });
    assert.deepEqual(patch.scanRoots, [path.join(os.homedir(), 'code'), '/srv']);
  });

  test('an empty list is allowed (nothing to scan)', () => {
    assert.deepEqual(validateSettingsPatch({ scanRoots: [] }).patch.scanRoots, []);
  });

  test('a folder that does not exist is still accepted — the UI flags it', () => {
    assert.ok(validateSettingsPatch({ scanRoots: ['/definitely/not/here'] }).patch);
  });
});

describe('ignoredFolders', () => {
  test('a path is refused — these are folder names', () => {
    assert.ok(validateSettingsPatch({ ignoredFolders: ['a/b'] }).error);
  });
});

describe('openWith', () => {
  test('a command without {path} is refused', () => {
    assert.match(validateSettingsPatch({ openWith: { editor: 'code .' } }).error, /\{path\}/);
  });

  test('an empty command is allowed and stored as empty', () => {
    const { patch } = validateSettingsPatch({ openWith: { editor: '  ', terminal: 'wt -d {path}' } });
    assert.deepEqual(patch.openWith, { editor: '', terminal: 'wt -d {path}' });
  });
});

describe('portals', () => {
  test('a valid portal passes through, host lowercased', () => {
    const { patch } = validateSettingsPatch({ portals: [portal({ host: 'GitHub.com' })] });
    assert.equal(patch.portals[0].host, 'github.com');
  });

  test('wildcard hosts and SSH aliases are accepted', () => {
    assert.ok(validateSettingsPatch({ portals: [portal({ host: '*.example.com' })] }).patch);
    assert.ok(validateSettingsPatch({ portals: [portal({ host: 'github-work' })] }).patch);
  });

  test('a host with a scheme, a path or a user is refused', () => {
    for (const host of ['https://github.com', 'github.com/x', 'git@github.com', '']) {
      assert.ok(validateSettingsPatch({ portals: [portal({ host })] }).error, host);
    }
  });

  test('a web URL that is not http(s) is refused', () => {
    assert.ok(validateSettingsPatch({ portals: [portal({ webUrl: 'javascript:alert({path})' })] }).error);
    assert.ok(validateSettingsPatch({ portals: [portal({ webUrl: 'file:///{path}' })] }).error);
  });

  test('a missing id is derived from the name, and duplicate ids are made unique', () => {
    const { patch } = validateSettingsPatch({
      portals: [portal({ id: '', name: 'My Forge' }), portal({ id: '', name: 'My Forge' })],
    });
    assert.deepEqual(
      patch.portals.map((p) => p.id),
      ['my-forge', 'my-forge-2']
    );
  });

  test('an icon must be a base64 image data URL', () => {
    assert.ok(validateSettingsPatch({ portals: [portal({ icon: 'data:image/png;base64,iVBORw0KGgo=' })] }).patch);
    assert.ok(validateSettingsPatch({ portals: [portal({ icon: 'https://github.com/favicon.ico' })] }).error);
    assert.ok(validateSettingsPatch({ portals: [portal({ icon: 'data:text/html;base64,PGh0bWw+' })] }).error);
  });
});

describe('isValidWebUrlTemplate', () => {
  test('needs {path} or {repo}', () => {
    assert.equal(isValidWebUrlTemplate('https://github.com/'), false);
    assert.equal(isValidWebUrlTemplate('https://github.com/{owner}/{repo}'), true);
  });

  test('refuses unknown placeholders', () => {
    assert.equal(isValidWebUrlTemplate('https://x.com/{path}/{branch}'), false);
  });
});

describe('validateSettingsPatch — updates', () => {
  test('on and off are accepted', () => {
    assert.deepEqual(validateSettingsPatch({ updates: { checkAutomatically: true } }).patch, {
      updates: { checkAutomatically: true },
    });
    assert.deepEqual(validateSettingsPatch({ updates: { checkAutomatically: false } }).patch, {
      updates: { checkAutomatically: false },
    });
  });

  test('anything else is refused — including going back to "not asked"', () => {
    for (const updates of [null, [], 'on', {}, { checkAutomatically: null }, { checkAutomatically: 'true' }]) {
      assert.ok(validateSettingsPatch({ updates }).error, JSON.stringify(updates));
    }
  });

  test('extra keys are dropped', () => {
    const { patch } = validateSettingsPatch({ updates: { checkAutomatically: true, feedUrl: 'https://evil' } });
    assert.deepEqual(patch.updates, { checkAutomatically: true });
  });
});
