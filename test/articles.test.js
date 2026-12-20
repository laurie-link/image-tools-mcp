import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { extract, scopeFor } from '../lib/articles.js';
import { isPublic, publicUrl } from '../lib/public-web.js';
import { createService } from '../lib/service.js';

const url = 'https://example.org/tutorial/muse';
const html =
  '<title>Muse tutorial</title><nav><img src="nav.jpg"></nav><article><h2>Setup</h2><img src="/login.jpg"><h2>Video generation</h2><p>🔸 <b>Image to video</b></p><p>Choose an image</p><figure><a href="/full.png"><img src="/small.png" alt="Screenshot"></a><figcaption>Result</figcaption></figure><p>Play the video</p><aside><img src="ads.jpg"></aside><div class="related-posts"><img src="blog.png"></div><img src="/avatar.jpg"><img width="1" src="tracker.jpg"></article>';
const png = await sharp({ create: { width: 160, height: 92, channels: 3, background: 'blue' } })
  .png()
  .toBuffer();
function setup(markup = html, results = []) {
  const reads = [],
    searches = [];
  const run = createService({
    async searchAll(q) {
      searches.push(q);
      return { results, total: results.length, sources: ['bing'] };
    },
    async readPage(link, opts) {
      reads.push([link, opts.kind]);
      if (link.endsWith('/fail')) throw Error('Unavailable');
      return { url: link, ok: true, bytes: opts.kind === 'page' ? Buffer.from(markup) : png };
    },
  });
  return {
    reads,
    searches,
    search: async (args) => (await run('image_search', args)).payload,
    save: async (args) => (await run('image_download', args)).payload,
  };
}
test('auto route and explicit scope', () => {
  assert.equal(scopeFor({ query: 'Mew wallpaper' }), 'images');
  assert.equal(scopeFor({ query: 'Muse app 截图' }), 'hybrid');
  assert.equal(scopeFor({ urls: [url] }), 'pages');
  assert.equal(scopeFor({ scope: 'images', query: 'app screenshot' }), 'images');
});
test('body boundaries, heading, caption, context, default filtering and branding opt-in', () => {
  const rows = extract(html, url);
  assert.equal(rows.length, 2);
  const r = rows[1];
  assert.equal(r.full, 'https://example.org/full.png');
  assert.equal(r.thumb, 'https://example.org/small.png');
  assert.match(r.context.sectionTitle, /Video generation.*Image to video/);
  assert.equal(r.context.beforeText, 'Choose an image');
  assert.equal(r.context.afterText, 'Play the video');
  assert.equal(r.context.caption, 'Result');
  assert.equal(extract(html, url, { query: 'avatar' }).length, 3);
});
test('lazy, responsive, CSS, JSON-LD and gif extraction', () => {
  const rows = extract(
    '<base href="/fig/"><script type="application/ld+json">{"@type":"Article","image":{"@type":"ImageObject","contentUrl":"linked.jpg","thumbnailUrl":"linked-small.jpg"}}</script><main><img src="placeholder.gif" data-original="full.png"><picture><source srcset="low.jpg 320w, high.jpg 1900w"><img src="medium.jpg"></picture><div style="background-image:url(banner.gif)"></div><div style="display:none"><img src="/gone"></div><img src="http://localhost/path"></main>',
    url,
  );
  assert.equal(rows.length, 4);
  assert.equal(rows[0].full, 'https://example.org/fig/full.png');
  assert.equal(rows[0].thumb, undefined);
  assert.ok(rows[1].full.endsWith('/high.jpg') && rows[1].thumb.endsWith('/low.jpg'));
  assert.equal(rows[2].context.format, 'gif');
  assert.equal(rows[3].context.origin, 'json-ld');
});
test('pages only: thumbnails then selected original with exact provenance, no search engine', async (t) => {
  const f = setup();
  const r = await f.search({ urls: [url], query: 'Muse video screenshot' });
  assert.equal(r.scope, 'pages');
  assert.equal(r.results[0].id, 1);
  assert.equal(r.results[0].sectionTitle, 'Video generation › 🔸 Image to video');
  assert.equal(r.withoutPreview, 1);
  assert.deepEqual(f.reads, [
    [url, 'page'],
    ['https://example.org/small.png', 'image'],
  ]);
  assert.equal(f.searches.length, 0);
  const dir = await mkdtemp(path.join(tmpdir(), 'page-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = await f.save({ searchId: r.searchId, ids: [1], dir });
  assert.equal(saved.downloaded, 1);
  assert.equal(f.reads.at(-1)[0], 'https://example.org/full.png');
  const m = JSON.parse(await readFile(saved.manifest));
  assert.equal(m.files[0].page, url);
  assert.equal(m.files[0].context.beforeText, 'Choose an image');
});
test('page cache can rerank, mixed results dedupe, stable page context', async () => {
  const f = setup(html, [
    { engine: 'bing', title: 'Muse', page: url, full: 'https://example.org/full.png' },
  ]);
  const a = await f.search({ urls: [url], query: 'video', mode: 'list' });
  assert.ok(a.results[0].full.endsWith('full.png'));
  const b = await f.search({ urls: [url], query: 'Setup', mode: 'list' });
  assert.ok(b.cached && b.results[0].full.endsWith('login.jpg'));
  const c = await f.search({ scope: 'hybrid', query: 'Muse', mode: 'list' });
  assert.equal(c.matched, 2);
  assert.equal(c.results[0].site, 'page');
  assert.equal(f.reads.length, 1);
});
test('page failures are isolated, no unnecessary image requests, refresh and url caps', async () => {
  const f = setup();
  const p = await f.search({ urls: [url, url, url + '/fail'], mode: 'list' });
  assert.equal(p.errors.length, 1);
  assert.equal(f.reads.length, 2);
  await f.search({ urls: [url, url + '/b'], refresh: true, maxPages: 1, mode: 'list' });
  assert.equal(f.reads.length, 3);
  await assert.rejects(f.search({ urls: Array(11).fill(url) }));
  await assert.rejects(f.search({ query: 'xx', render: 'browser' }));
});
test('original previews are strictly opt-in and capped', async () => {
  const f = setup('<article><img src="a.gif"><img src="b.jpg"></article>');
  const p = await f.search({ urls: [url] });
  assert.equal(p.withoutPreview, 2);
  assert.equal(f.reads.length, 1);
  const b = await f.search({ urls: [url], originalPreviewBudget: 1 });
  assert.equal(b.results[0].previewSource, 'original');
  assert.equal(f.reads.length, 2);
  await assert.rejects(f.search({ urls: [url], originalPreviewBudget: 5 }));
});
test('only public pages and images can be selected', async () => {
  for (const input of [
    'http://localhost/',
    'file:///tmp/a',
    'http://10.0.0.1',
    'http://[::1]/',
    'http://127.1',
    'http://[::ffff:127.0.0.1]',
    'https://example.org:5000',
    'https://example.org/?token=example',
    'https://name@example.org/',
  ])
    assert.equal(publicUrl(input), undefined);
  for (const ip of ['::1', '::ffff:10.1.1.1', '169.254.169.254', '198.18.0.1', 'fc00::1', '0.0.0.0'])
    assert.equal(isPublic(ip), false);
  assert.ok(isPublic('1.1.1.1'));
  const f = setup();
  await assert.rejects(f.search({ urls: ['http://127.0.0.1/'] }));
  assert.equal(f.reads.length, 0);
});
test('known scaled previews, no duplicate JSON-LD images and multilingual ranking', async () => {
  const body =
    '<script type="application/ld+json">{"image":"https://assets.st-note.com/img/photo.png"}</script><article><h2>設定</h2><img src="/a.png"><h2>動画を作ってみた</h2><img src="https://assets.st-note.com/img/photo.png?width=1200"></article>';
  const p = await setup(body).search({ urls: [url], query: 'Muse 视频生成操作截图', mode: 'list' });
  assert.equal(p.matched, 2);
  assert.match(p.results[0].thumb, /width=320/);
});
test('hybrid preserves article metadata even when a tutorial title contains AI Image', async () => {
  const s = setup(
    '<title>AI Image tutorial</title><article><h2>Create</h2><img src="a.png" alt="prompt"></article>',
  );
  const p = await s.search({ urls: [url], mode: 'list', mustInclude: ['prompt'] });
  assert.equal(p.matched, 1);
  const blocked = await s.search({ urls: [url], mode: 'list', excludedDomains: ['example.org'] });
  assert.equal(blocked.articlePages, undefined);
});
test('auto-discovery limits, source failure isolation and hybrid fallback', async () => {
  const results = Array.from({ length: 8 }, (_, i) => ({
    title: 'Mew screenshot',
    engine: 'bing',
    full: 'https://example.org/' + i + '.jpg',
    page: 'https://' + i + '.example.org/fail',
  }));
  const s = setup(html, results);
  const p = await s.search({ query: 'Mew screenshot', mode: 'list' });
  assert.equal(p.matched, 8);
  assert.equal(p.articlePages.length, 4);
  assert.equal(p.errors.length, 4);
});
test('bad thumbnail preserves context with no original retry', async () => {
  const s = setup('<article><h2>Step 1</h2><a href="/large.png"><img src="/fail"></a></article>');
  const p = await s.search({ urls: [url] });
  assert.equal(p.skipped[0].context.sectionTitle, 'Step 1');
  assert.equal(s.reads.length, 2);
});
