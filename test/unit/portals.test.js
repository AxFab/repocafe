// electron/lib/portals.js — remote URL parsing and turning a remote into a web page.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRemoteUrl,
  hostMatches,
  findPortal,
  fillWebUrl,
  resolveRemoteWeb,
  decorateRemotes,
  portalOrigin,
} from '../../electron/lib/portals.js';

describe('parseRemoteUrl', () => {
  const cases = [
    ['git@github.com:AxFab/repocafe.git', { host: 'github.com', path: 'AxFab/repocafe' }],
    ['git@github.com:AxFab/repocafe', { host: 'github.com', path: 'AxFab/repocafe' }],
    ['https://github.com/AxFab/repocafe.git', { host: 'github.com', path: 'AxFab/repocafe' }],
    ['https://user:token@gitlab.com/group/sub/proj.git', { host: 'gitlab.com', path: 'group/sub/proj' }],
    ['ssh://git@devlab.example:2222/fab/pocket-db.git', { host: 'devlab.example', path: 'fab/pocket-db' }],
    ['git://example.org/x/y.git/', { host: 'example.org', path: 'x/y' }],
    ['GitHub.COM:Owner/Repo.GIT', { host: 'github.com', path: 'Owner/Repo' }],
    ['github-work:AxFab/private', { host: 'github-work', path: 'AxFab/private' }],
  ];
  for (const [url, expected] of cases) {
    test(`parses ${url}`, () => assert.deepEqual(parseRemoteUrl(url), expected));
  }

  test('local paths, file:// URLs and Windows drives have no web page', () => {
    for (const url of ['/srv/git/repo.git', '../other', 'file:///srv/repo.git', 'C:\\repos\\x', 'C:/repos/x', '', null]) {
      assert.equal(parseRemoteUrl(url), null, String(url));
    }
  });
});

describe('hostMatches / findPortal', () => {
  test('exact match is case-insensitive', () => {
    assert.ok(hostMatches('github.com', 'GITHUB.com'));
    assert.ok(!hostMatches('github.com', 'gist.github.com'));
  });

  test('*.example.com matches subdomains but not the bare domain', () => {
    assert.ok(hostMatches('*.example.com', 'git.example.com'));
    assert.ok(!hostMatches('*.example.com', 'example.com'));
    assert.ok(!hostMatches('*.example.com', 'badexample.com'));
  });

  test('the first matching portal wins', () => {
    const portals = [
      { id: 'specific', host: 'git.example.com' },
      { id: 'wild', host: '*.example.com' },
    ];
    assert.equal(findPortal('git.example.com', portals).id, 'specific');
    assert.equal(findPortal('other.example.com', portals).id, 'wild');
    assert.equal(findPortal('nope.org', portals), null);
  });
});

describe('fillWebUrl', () => {
  test('fills every placeholder', () => {
    assert.equal(
      fillWebUrl('https://{host}/{owner}/{repo}/tree/main?p={path}', { host: 'x.org', path: 'a/b/c' }),
      'https://x.org/a/c/tree/main?p=a/b/c'
    );
  });

  test('path segments are percent-encoded but slashes survive', () => {
    assert.equal(
      fillWebUrl('https://x.org/{path}', { host: 'x.org', path: 'my org/ré po' }),
      'https://x.org/my%20org/r%C3%A9%20po'
    );
  });

  test('a template that produces a non-http URL yields null', () => {
    assert.equal(fillWebUrl('{host}:{path}', { host: 'javascript', path: 'alert(1)' }), null);
  });
});

describe('resolveRemoteWeb / decorateRemotes', () => {
  const portals = [{ id: 'gh', name: 'GitHub', host: 'github.com', webUrl: 'https://github.com/{path}' }];

  test('a matched remote gets a web URL and the portal id', () => {
    assert.deepEqual(resolveRemoteWeb('git@github.com:a/b.git', portals), {
      host: 'github.com',
      webUrl: 'https://github.com/a/b',
      portalId: 'gh',
    });
  });

  test('an unmatched remote still reports its host, so Settings can offer to add a portal', () => {
    assert.deepEqual(resolveRemoteWeb('git@devlab.example:a/b.git', portals), {
      host: 'devlab.example',
      webUrl: null,
      portalId: null,
    });
  });

  test('decorateRemotes keeps every scanner field', () => {
    const [r] = decorateRemotes([{ name: 'origin', url: 'git@github.com:a/b.git', ahead: 2 }], portals);
    assert.equal(r.ahead, 2);
    assert.equal(r.webUrl, 'https://github.com/a/b');
  });
});

describe('portalOrigin', () => {
  test('is the site the template points at', () => {
    assert.equal(portalOrigin('https://github.com/{path}'), 'https://github.com');
    assert.equal(portalOrigin('https://{host}/{path}'), 'https://x');
    assert.equal(portalOrigin('not a url'), null);
  });
});
