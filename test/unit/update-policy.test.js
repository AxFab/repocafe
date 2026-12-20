// electron/lib/update-policy.js — the decisions behind the updater, without Electron.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  updateMode,
  releasePageUrl,
  normalizeUpdateSettings,
  describeUpdateError,
  RELEASES_URL,
} from '../../electron/lib/update-policy.js';

describe('updateMode', () => {
  test('an unpackaged app (npm run dev / npm start) never updates', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      assert.equal(updateMode({ platform, isPackaged: false, env: { APPIMAGE: '/x' } }), 'unsupported');
    }
  });

  test('macOS only notifies — an unsigned app cannot install its own update', () => {
    assert.equal(updateMode({ platform: 'darwin', isPackaged: true }), 'notify');
  });

  test('Windows installs in place', () => {
    assert.equal(updateMode({ platform: 'win32', isPackaged: true }), 'install');
  });

  test('Linux installs in place only when running as an AppImage', () => {
    assert.equal(updateMode({ platform: 'linux', isPackaged: true, env: { APPIMAGE: '/opt/r.AppImage' } }), 'install');
    assert.equal(updateMode({ platform: 'linux', isPackaged: true, env: {} }), 'notify');
  });
});

describe('releasePageUrl', () => {
  test('a version links to its tag', () => {
    assert.equal(releasePageUrl('0.2.0'), `${RELEASES_URL}/tag/v0.2.0`);
    assert.equal(releasePageUrl('1.0.0-beta.2'), `${RELEASES_URL}/tag/v1.0.0-beta.2`);
  });

  test('anything that is not a version falls back to the release list', () => {
    for (const v of [null, undefined, '', '../../evil', '1.2', 'v1.2.3', '1.2.3/../x']) {
      assert.equal(releasePageUrl(v), RELEASES_URL);
    }
  });
});

describe('normalizeUpdateSettings', () => {
  test('missing or malformed means "not asked yet"', () => {
    for (const raw of [undefined, null, {}, { checkAutomatically: 'yes' }, { checkAutomatically: 1 }]) {
      assert.deepEqual(normalizeUpdateSettings(raw), { checkAutomatically: null });
    }
  });

  test('an answer is kept as is', () => {
    assert.deepEqual(normalizeUpdateSettings({ checkAutomatically: true }), { checkAutomatically: true });
    assert.deepEqual(normalizeUpdateSettings({ checkAutomatically: false }), { checkAutomatically: false });
  });
});

describe('describeUpdateError', () => {
  test('network failures get a plain explanation', () => {
    assert.match(describeUpdateError(new Error('getaddrinfo ENOTFOUND github.com')), /reach GitHub/);
    assert.match(describeUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED')), /reach GitHub/);
  });

  test('a release without update metadata is named as such', () => {
    assert.match(describeUpdateError(new Error('Cannot find latest-linux.yml in the latest release')), /no update information/);
  });

  test('other errors keep their first line, capped', () => {
    const msg = describeUpdateError(new Error(`${'x'.repeat(300)}\nstack`));
    assert.equal(msg.length, 200);
    assert.equal(describeUpdateError(undefined), 'Unknown error');
  });
});
