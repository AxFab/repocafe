// electron/lib/favicon.js — finding and fetching a portal's icon. The network is stubbed: these
// tests are about which URLs get tried and what is accepted, not about any real site.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { sniffImageType, findIconLinks, fetchPortalIcon } from '../../electron/lib/favicon.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ICO = Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]);

function stubFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const body = routes[url];
    if (body === undefined) return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) };
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
  };
  return { impl, calls };
}

describe('sniffImageType', () => {
  test('recognises the usual favicon formats by their bytes', () => {
    assert.equal(sniffImageType(PNG), 'image/png');
    assert.equal(sniffImageType(ICO), 'image/x-icon');
    assert.equal(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), 'image/svg+xml');
  });

  test('an HTML error page served as favicon.ico is not an image', () => {
    assert.equal(sniffImageType(Buffer.from('<!doctype html><title>404</title>')), null);
  });
});

describe('findIconLinks', () => {
  test('resolves relative hrefs and prefers a plain icon over apple-touch-icon', () => {
    const html = `
      <link rel="apple-touch-icon" href="/touch.png">
      <link rel="stylesheet" href="/x.css">
      <link href="static/fav.svg" rel="icon" type="image/svg+xml">`;
    assert.deepEqual(findIconLinks(html, 'https://forge.example/'), [
      'https://forge.example/static/fav.svg',
      'https://forge.example/touch.png',
    ]);
  });

  test('non-https icon URLs are dropped', () => {
    assert.deepEqual(findIconLinks('<link rel="icon" href="http://cdn.example/f.ico">', 'https://x/'), []);
  });
});

describe('fetchPortalIcon', () => {
  test('uses /favicon.ico when it is an image', async () => {
    const { impl, calls } = stubFetch({ 'https://forge.example/favicon.ico': ICO });
    const result = await fetchPortalIcon('https://forge.example/{path}', impl);
    assert.equal(result.icon, `data:image/x-icon;base64,${ICO.toString('base64')}`);
    assert.deepEqual(calls, ['https://forge.example/favicon.ico']);
  });

  test('falls back to the icon the homepage declares', async () => {
    const { impl } = stubFetch({
      'https://forge.example/favicon.ico': '<html>not found</html>',
      'https://forge.example/': '<link rel="icon" href="/assets/logo.png">',
      'https://forge.example/assets/logo.png': PNG,
    });
    const result = await fetchPortalIcon('https://forge.example/{owner}/{repo}', impl);
    assert.match(result.icon, /^data:image\/png;base64,/);
  });

  test('reports an error when nothing usable is found', async () => {
    const { impl } = stubFetch({});
    assert.match((await fetchPortalIcon('https://forge.example/{path}', impl)).error, /No icon/);
  });

  test('never fetches over plain http', async () => {
    const { impl, calls } = stubFetch({});
    assert.ok((await fetchPortalIcon('http://forge.example/{path}', impl)).error);
    assert.deepEqual(calls, []);
  });
});
