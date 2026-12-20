import test from 'node:test';
import assert from 'node:assert/strict';
import fsp, { mkdtemp, rm, readFile, writeFile, readdir, link } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { rank } from '../lib/rank.js';
import { createService } from '../lib/service.js';
import { tools } from '../lib/tools.js';
const row = (id, title = 'Mew Pokémon') => ({
  engine: 'bing',
  title,
  full: 'https://example.org/full/' + id,
  thumb: 'https://example.org/thumb/' + id,
  width: 1920,
  height: 1080,
  page: 'https://example.org/info',
});
const picture = await sharp({ create: { width: 160, height: 90, channels: 3, background: '#118833' } })
  .png()
  .toBuffer();
function setup(rows, bytes = () => picture) {
  let clock = 0,
    count = 0;
  const calls = [];
  const run = createService(
    {
      async searchAll() {
        count++;
        return { results: rows, total: rows.length };
      },
      async readPage(link) {
        calls.push(link);
        return { ok: true, bytes: bytes(link) };
      },
    },
    () => clock,
  );
  return {
    calls,
    searches: () => count,
    expire() {
      clock += 1800001;
    },
    search: async (args) => (await run('image_search', args)).payload,
    save: async (args) => (await run('image_download', args)).payload,
    run,
  };
}
async function folder(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('two MCP tools', () =>
  assert.deepEqual(
    tools.map((t) => t.name),
    ['image_search', 'image_download'],
  ));
test('exact terms, aliases, single-letter forms', () => {
  for (const [subject, bad] of [
    ['Mew', 'Mewtwo'],
    ['Mega Charizard X', 'Mega Charizard Y'],
    ['Android Auto Spotify', 'Spotify for Android automatic downloads'],
  ]) {
    assert.equal(rank([row(1, bad)], { subject }).length, 0);
    assert.equal(rank([row(1, subject)], { subject }).length, 1);
  }
  assert.equal(rank([row(1, '梦幻')], { subject: 'Mew', aliases: ['梦幻'] }).length, 1);
});
test('metadata controls, exact URL dedup and meaningful parameters', () => {
  const r = row(1);
  assert.equal(
    rank([r, { ...r, full: r.full + '?utm_source=a' }, { ...r, full: r.full + '?id=2' }], {}).length,
    2,
  );
  for (const a of [
    { minWidth: 2000 },
    { orientation: 'portrait' },
    { aspectRatio: '4:3' },
    { exclude: ['Mew'] },
    { mustInclude: ['cat'] },
    { excludedDomains: ['example.org'] },
  ])
    assert.equal(rank([r], a).length, 0);
  assert.equal(
    rank([{ ...r, page: 'https://images.alamy.com/test' }, row(3, 'AI-generated Mew')], {}).length,
    0,
  );
});
test('preview only reads separate thumbs, inlines JPEG, skips broken/duplicate previews', async () => {
  const s = setup(
    [row(1), row(2), { ...row(3), thumb: '' }, { ...row(4), thumb: row(4).full }, row(5)],
    (link) => (link.endsWith('5') ? Buffer.from('not a picture') : picture),
  );
  const { image, payload } = await s.run('image_search', { query: 'Mew' });
  assert.equal(image.mimeType, 'image/jpeg');
  assert.equal((await sharp(Buffer.from(image.data, 'base64')).metadata()).format, 'jpeg');
  assert.equal(payload.results.length, 1);
  assert.equal(payload.skipped.length, 2);
  assert.ok(s.calls.every((u) => u.includes('/thumb/')));
  assert.equal(s.calls.length, 3);
  assert.equal((await s.search({ searchId: payload.searchId, mode: 'list' })).results.length, 5);
});
test('cache shares raw results, stable IDs, selection across pages, expiry', async (t) => {
  const s = setup(Array.from({ length: 50 }, (_, i) => row(i)));
  const { searchId } = await s.search({ query: 'Mew', mode: 'list', count: 24 });
  const page = await s.search({ searchId, page: 2 });
  assert.equal(page.results[0].id, 25);
  assert.equal((await s.search({ query: 'Mew', mode: 'best' })).cached, true);
  assert.equal(s.searches(), 1);
  assert.equal(s.calls.length, 0);
  const dir = await folder(t);
  const a = await s.save({ dir, searchId, ids: [25] });
  assert.equal(s.calls[0], page.results[0].full);
  assert.equal(a.details[0].width, 160);
  assert.equal(JSON.parse(await readFile(a.manifest)).files[0].page, row(1).page);
  assert.equal((await s.save({ dir, searchId, ids: [25] })).reused, 1);
  assert.equal(s.calls.length, 1);
  await assert.rejects(s.save({ dir, searchId, ids: [99] }));
  s.expire();
  await assert.rejects(s.search({ searchId }), /expired/);
});
test('best maintains original numbering when switching mode', async () => {
  const s = setup([row(1, 'Mewtwo'), row(2)]);
  const { searchId, results } = await s.search({
    query: 'Mew',
    mode: 'list',
    preferredDomains: ['example.org'],
  });
  const best = await s.search({ searchId, mode: 'best' });
  assert.equal(best.results[0].id, results.find((x) => x.title.includes('Mew ')).id);
  assert.equal(best.url, row(2).full);
});
test('real dimension, transparency and corrupt original checks, no preview fallback', async (t) => {
  const dir = await folder(t),
    s = setup([row(1)]);
  const { searchId } = await s.search({ query: 'Mew', mode: 'list', minWidth: 1920 });
  assert.equal((await s.save({ searchId, ids: [1], dir })).ok, false);
  assert.equal((await s.save({ urls: [row(1).full], transparent: true, dir })).ok, false);
  assert.ok(s.calls.every((u) => u.includes('/full/')));
  assert.equal((await setup([], () => Buffer.from('bad')).save({ urls: [row(2).full], dir })).ok, false);
  assert.deepEqual(await readdir(dir), []);
});
test('identical contents stored once, existing paths preserved', async (t) => {
  const dir = await folder(t),
    s = setup([]);
  await writeFile(path.join(dir, 'img-01.png'), 'existing');
  const r = await s.save({ dir, urls: [row(1).full, row(2).full] });
  assert.equal(r.downloaded, 1);
  assert.equal(r.reused, 1);
  assert.equal(r.files[0], r.files[1]);
  assert.equal(await readFile(path.join(dir, 'img-01.png'), 'utf8'), 'existing');
});
test('bad arguments fail early', async () => {
  const s = setup([]);
  for (const a of [{}, { query: ' ' }, { query: 'a', count: 25 }, { query: 'a', page: 0 }, { query: 'a', unknown: true }])
    await assert.rejects(s.search(a));
  for (const a of [
    {},
    { urls: ['file:///tmp/test'] },
    { urls: [row(1).full], prefix: '../' },
    { urls: [row(1).full], prefix: 'a:b' },
    { urls: [row(1).full], prefix: 'what?' },
    { urls: [row(1).full], ids: [1] },
  ])
    await assert.rejects(s.save(a));
});
test('query reuse, refresh, no-preview case and thumbnails are not full images', async () => {
  const s = setup([{ ...row(1), thumb: row(1).full }]);
  const p = await s.search({ query: 'Mew' });
  assert.equal(p.previewable, 0);
  assert.equal(p.ok, false);
  assert.equal((await s.search({ searchId: p.searchId, mode: 'list' })).results.length, 1);
  await s.search({ query: 'Mew', mode: 'list', refresh: true });
  assert.equal(s.searches(), 2);
  assert.equal(s.calls.length, 0);
});
test('icons and actual alpha channel validation', async (t) => {
  const dir = await folder(t);
  const s = setup([], () =>
    Buffer.from(
      '<svg width="32" height="32" xmlns="http://www.w3.org/2000/svg"><circle cx="16" cy="16" r="8" fill="blue"/></svg>',
    ),
  );
  const p = await s.save({ dir, urls: [row(1).full], transparent: true });
  assert.equal(p.downloaded, 1);
  assert.equal(p.details[0].width, 32);
});
test('a busy site is asked once more at most, and not at all when the wait is long', async (t) => {
  for (const [retryAfter, calls] of [
    [1, 2],
    [600, 1],
  ]) {
    let n = 0;
    const run = createService({
      searchAll: async () => ({ results: [], total: 0 }),
      async readPage() {
        n++;
        throw Object.assign(Error('HTTP 429'), { retryAfter });
      },
    });
    const { payload } = await run('image_download', { dir: await folder(t), urls: [row(1).full] });
    assert.equal(payload.downloaded, 0);
    assert.equal(n, calls);
  }
});
test('saves where hard links are not available, whatever error the system reports', async (t) => {
  const real = fsp.link;
  t.after(() => {
    fsp.link = real;
    syncBuiltinESMExports();
  });
  for (const code of ['EISDIR', 'ENOTSUP', 'EPERM', 'UNKNOWN']) {
    fsp.link = async () => {
      throw Object.assign(Error(code), { code });
    };
    syncBuiltinESMExports();
    const dir = await folder(t);
    await writeFile(path.join(dir, 'img-01.png'), 'existing');
    const r = await setup([]).save({ dir, urls: [row(1).full] });
    assert.equal(r.downloaded, 1, code);
    assert.equal(path.basename(r.files[0]), 'img-01-1.png');
    assert.equal(await readFile(path.join(dir, 'img-01.png'), 'utf8'), 'existing');
  }
});
// CI points NO_LINK_DIR at the root of a real exFAT volume on Windows.
test('saves to the root of a real volume without hard links', { skip: !process.env.NO_LINK_DIR }, async (t) => {
  const dir = process.env.NO_LINK_DIR;
  const r = await setup([]).save({ dir, urls: [row(1).full] });
  t.after(() => Promise.all([...r.files, r.manifest].map((file) => rm(file, { force: true }))));
  assert.equal(r.downloaded, 1);
  assert.equal(path.dirname(r.files[0]), path.resolve(dir));
  await assert.rejects(link(r.files[0], r.files[0] + '.link'), (e) => {
    t.diagnostic('hard link error here: ' + e.code);
    return true;
  });
});
test('the numbers on the sheet are readable with the fonts of this computer', async () => {
  const run = createService({
    searchAll: async () => ({ results: [row(1), row(2)], total: 2 }),
    readPage: async () => ({ bytes: picture }),
  });
  const { image } = await run('image_search', { query: 'Mew', dedupe: false });
  const label = (i) =>
    sharp(Buffer.from(image.data, 'base64'))
      .extract({ left: 336 * i + 4, top: 187, width: 60, height: 29 })
      .greyscale()
      .raw()
      .toBuffer();
  const [one, two] = [await label(0), await label(1)];
  assert.ok(one.filter((v) => v > 120).length > 60, 'No digits were drawn');
  // Without fonts every digit becomes the same empty box.
  assert.ok(one.filter((v, i) => Math.abs(v - two[i]) > 60).length > 15, 'All digits look the same');
});
