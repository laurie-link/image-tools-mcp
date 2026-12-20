import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPaths, findBrowser, renderPage } from '../lib/render.js';

test('Windows finds Chrome and Edge even when the client passes a minimal environment', () => {
  const list = browserPaths('win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' });
  for (const file of [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ])
    assert.ok(list.includes(file), file);
  assert.ok(browserPaths('win32', { ProgramFiles: 'D:\\Apps' })[0].startsWith('D:\\Apps\\Google'));
});
test('pages built by scripts are rendered in the installed browser', async (t) => {
  const browser = findBrowser();
  if (!browser) {
    assert.ok(!process.env.REQUIRE_BROWSER, 'A browser should be found on this machine');
    return t.skip('No Chrome, Edge or Chromium on this computer');
  }
  t.diagnostic('browser: ' + browser);
  const requested = [];
  const html = await renderPage(
    {
      url: 'https://example.org/app',
      type: 'text/html; charset=utf-8',
      bytes: Buffer.from(
        '<main></main><script>document.querySelector("main").innerHTML = "<img src=/shot.png>"</script><script src="/extra.js"></script>',
      ),
    },
    async (url) => {
      requested.push(url);
      throw Error('offline');
    },
  );
  assert.match(html, /<img src="\/shot\.png">/);
  assert.deepEqual(requested, ['https://example.org/extra.js']);
});
