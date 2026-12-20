import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { createReader, publicTarget, publicUrl, userAgent } from '../lib/public-web.js';
import { detectProxy, parseMac, parseWindows } from '../lib/proxy.js';
import { createService } from '../lib/service.js';

async function listen(t, server) {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}
/** A proxy that answers every tunnelled plain HTTP request itself, so no test leaves this computer. */
async function fakeProxy(t, reply) {
  const targets = [];
  const site = http.createServer(reply);
  const server = http.createServer();
  server.on('connect', (req, socket) => {
    targets.push(req.url);
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    site.emit('connection', socket);
  });
  return { targets, url: 'http://127.0.0.1:' + (await listen(t, server)) };
}
const answer =
  (...addresses) =>
  async () =>
    addresses.map((address) => ({ address }));

test('pages and images go through the proxy in use', async (t) => {
  const proxy = await fakeProxy(t, (req, res) =>
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Article</h1>'),
  );
  const read = createReader({ resolve: answer('93.184.215.14'), proxy: async () => proxy.url });
  const page = await read('http://example.org/article');
  assert.equal(page.bytes.toString(), '<h1>Article</h1>');
  assert.deepEqual(proxy.targets, ['example.org:80']);
});
test('a redirect cannot lead to a private address', async (t) => {
  let hits = 0;
  const port = await listen(
    t,
    http.createServer((req, res) => {
      hits++;
      res.end();
    }),
  );
  const proxy = await fakeProxy(t, (req, res) =>
    res.writeHead(302, { location: 'http://127.0.0.1:' + port + '/' }).end(),
  );
  const read = createReader({ resolve: answer('93.184.215.14'), proxy: async () => proxy.url });
  for (const kind of ['image', 'page'])
    await assert.rejects(read('http://example.org/' + kind, { kind }), /Only public/);
  assert.equal(proxy.targets.length, 2);
  assert.equal(hits, 0);
});
test('names pointing to a private address are refused, with and without a proxy', async (t) => {
  const proxy = await fakeProxy(t, (req, res) => res.end());
  for (const url of [null, proxy.url])
    for (const address of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1'])
      for (const strict of [true, false]) {
        const read = createReader({ resolve: answer('93.184.215.14', address), proxy: async () => url });
        await assert.rejects(read('http://example.org/a.png', { kind: 'image', strict }), /public address/);
      }
  assert.deepEqual(proxy.targets, []);
});
test('synthetic proxy addresses need a public DNS check unless a search engine gave the link', async (t) => {
  const before = process.env.IMAGE_TOOLS_DOH;
  process.env.IMAGE_TOOLS_DOH = 'off';
  t.after(() => {
    if (before === undefined) delete process.env.IMAGE_TOOLS_DOH;
    else process.env.IMAGE_TOOLS_DOH = before;
  });
  const proxy = await fakeProxy(t, (req, res) => res.end('picture'));
  const read = createReader({ resolve: answer('198.18.0.9'), proxy: async () => proxy.url });
  await assert.rejects(read('http://example.org/a.png', { kind: 'image' }), /public address/);
  const r = await read('http://example.org/a.png', { kind: 'image', strict: false });
  assert.equal(r.bytes.toString(), 'picture');
});
test('direct downloads never reach this computer or the local network', async (t) => {
  let hits = 0;
  const port = await listen(
    t,
    http.createServer((req, res) => {
      hits++;
      res.end();
    }),
  );
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-net-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = createService({ searchAll: async () => ({ results: [], total: 0 }) });
  const { payload } = await run('image_download', {
    dir,
    urls: ['127.0.0.1:' + port, 'localhost:' + port, '[::1]:' + port, '192.168.1.1', '2130706433:' + port].map(
      (host) => 'http://' + host + '/a.png',
    ),
  });
  assert.equal(payload.ok, false);
  assert.equal(payload.errors.length, 5);
  assert.ok(payload.errors.every((e) => /Only public/.test(e.error)));
  assert.equal(hits, 0);
});
test('the proxy connection limit does not cut off a slow download', async (t) => {
  const proxy = await fakeProxy(t, (req, res) => {
    res.write('first ');
    setTimeout(() => res.end('second'), 400);
  });
  const read = createReader({
    resolve: answer('93.184.215.14'),
    proxy: async () => proxy.url,
    connectTimeout: 150,
  });
  const r = await read('http://example.org/large.png', { kind: 'image' });
  assert.equal(r.bytes.toString(), 'first second');
});
test('a site that asks to wait is left alone until then', async (t) => {
  const proxy = await fakeProxy(t, (req, res) => res.writeHead(429, { 'retry-after': '600' }).end());
  const read = createReader({ resolve: answer('93.184.215.14'), proxy: async () => proxy.url });
  for (let i = 0; i < 3; i++)
    await assert.rejects(
      read('http://example.org/' + i + '.png', { kind: 'image' }),
      (e) => /HTTP 429.*Wait 10 min/.test(e.message) && e.retryAfter > 590,
    );
  assert.equal(proxy.targets.length, 1);
});
test('downloads come back once a busy site is ready again', async (t) => {
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const times = [];
  const proxy = await fakeProxy(t, (req, res) => {
    times.push(Date.now());
    if (times.length === 1) return res.writeHead(429, { 'retry-after': '1' }).end();
    res.writeHead(200, { 'content-type': 'image/png' }).end(picture);
  });
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-busy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = createService({
    searchAll: async () => ({ results: [], total: 0 }),
    readPage: createReader({ resolve: answer('93.184.215.14'), proxy: async () => proxy.url }),
  });
  const { payload } = await run('image_download', { dir, urls: ['http://example.org/a.png'] });
  assert.equal(payload.downloaded, 1);
  assert.equal(times.length, 2);
  assert.ok(times[1] - times[0] >= 1000);
});
test('Wikimedia gets at most two requests at a time, from a client that names itself', async (t) => {
  let active = 0,
    most = 0;
  const agents = new Set();
  const proxy = await fakeProxy(t, (req, res) => {
    agents.add(req.headers['user-agent']);
    most = Math.max(most, ++active);
    setTimeout(() => {
      active--;
      res.end('x');
    }, 40);
  });
  const read = createReader({ resolve: answer('93.184.215.14'), proxy: async () => proxy.url });
  const links = Array.from({ length: 7 }, (_, i) => 'http://upload.wikimedia.org/' + i + '.png');
  await Promise.all(links.map((link) => read(link, { kind: 'image' })));
  assert.equal(proxy.targets.length, 7);
  assert.equal(most, 2);
  assert.ok([...agents].every((name) => !/Mozilla/.test(name)));
  assert.doesNotMatch(userAgent('api.openverse.org', 'image'), /Mozilla/);
  assert.match(userAgent('example.org', 'image'), /Mozilla/);
});
test('signed CDN links work for images but not for pages', () => {
  const link = 'https://cdn.example.org/a.png?token=abc';
  assert.equal(publicTarget(link), link);
  assert.equal(publicUrl(link), undefined);
  assert.equal(publicTarget('https://example.org:8443/a.png'), 'https://example.org:8443/a.png');
  assert.equal(publicTarget('https://user@example.org/a.png'), undefined);
});
// CI sets a proxy in the Windows settings and passes the expected result.
test('reads the proxy set on this computer', { skip: !process.env.EXPECT_PROXY }, async () => {
  const env = { SystemRoot: process.env.SystemRoot };
  assert.equal(await detectProxy({ env }), process.env.EXPECT_PROXY);
});
test('proxy settings: environment first, then macOS or Windows', async () => {
  const mac =
    '<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7897\n  HTTPSProxy : 127.0.0.1\n}';
  assert.equal(parseMac(mac), 'http://127.0.0.1:7897');
  assert.equal(parseMac(mac.replace('HTTPSEnable : 1', 'HTTPSEnable : 0')), 'http://127.0.0.1:7890');
  assert.equal(parseMac('<dictionary> {\n  HTTPEnable : 0\n}'), undefined);
  const win = (enable, server) =>
    '\r\nHKEY_CURRENT_USER\\Internet Settings\r\n    ProxyEnable    REG_DWORD    ' +
    enable +
    '\r\n    ProxyServer    REG_SZ    ' +
    server +
    '\r\n';
  assert.equal(parseWindows(win('0x1', '127.0.0.1:7897')), 'http://127.0.0.1:7897');
  assert.equal(parseWindows(win('0x1', 'http=127.0.0.1:1;https=127.0.0.1:2')), 'http://127.0.0.1:2');
  assert.equal(parseWindows(win('0x1', 'socks=127.0.0.1:3')), undefined);
  assert.equal(parseWindows(win('0x0', '127.0.0.1:7897')), undefined);
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, args]);
    return win('0x1', '127.0.0.1:7897');
  };
  const env = { SystemRoot: 'C:\\Windows' };
  assert.equal(await detectProxy({ platform: 'win32', env, run }), 'http://127.0.0.1:7897');
  assert.equal(calls[0][0], 'C:\\Windows\\System32\\reg.exe');
  const set = { HTTPS_PROXY: 'http://10.0.0.2:8080' };
  assert.equal(await detectProxy({ platform: 'win32', env: set, run }), 'http://10.0.0.2:8080');
  assert.equal(await detectProxy({ platform: 'win32', env: { ...set, IMAGE_HUNT_PROXY: 'off' }, run }), null);
  assert.equal(calls.length, 1);
});
