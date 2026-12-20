// Live check against real websites, through a real MCP client: npm run smoke
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = await mkdtemp(path.join(tmpdir(), 'image-tools-smoke-'));
const client = new Client({ name: 'smoke-test', version: '1' });
const article = 'https://en.wikipedia.org/wiki/Mount_Fuji';
let failed = 0;
async function check(label, name, args, good) {
  const start = Date.now();
  let payload, note;
  try {
    const r = await client.callTool({ name, arguments: args });
    payload = JSON.parse(r.content[0].text);
    note = await good(payload, r.content[1]);
  } catch (e) {
    note = undefined;
    payload = { error: e.message };
  }
  if (!note) failed++;
  const detail = note || JSON.stringify(payload.error || payload.errors || payload.note);
  console.log(
    (note ? 'ok    ' : 'FAIL  ') +
      label.padEnd(26) +
      ((Date.now() - start) / 1000).toFixed(1) +
      's  ' +
      detail,
  );
  return payload;
}
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../server.js', import.meta.url))],
      cwd: tmpdir(),
      stderr: 'inherit',
    }),
  );
  const found = await check(
    'search and preview',
    'image_search',
    // Wikimedia refuses many downloads of originals, so this check uses other sites.
    { query: 'Mount Fuji', engine: 'intl', count: 6, excludedDomains: ['wikimedia.org', 'wikipedia.org'] },
    async (p, image) => {
      if (image && process.env.SMOKE_SHEET)
        await writeFile(process.env.SMOKE_SHEET, Buffer.from(image.data, 'base64'));
      return p.ok && image && p.results.length + ' previews from ' + p.candidates + ' candidates';
    },
  );
  await check(
    'download originals',
    'image_download',
    { searchId: found.searchId, ids: found.results?.slice(0, 3).map((x) => x.id), dir },
    async (p) =>
      p.downloaded &&
      p.downloaded + ' of 3, first ' + path.extname(p.files[0]) + ' ' + (await stat(p.files[0])).size + ' bytes',
  );
  await check(
    'openly licensed images',
    'image_search',
    { query: 'lighthouse', engine: 'cc', count: 4 },
    (p, image) => p.ok && image && p.results.length + ' previews, ' + p.results[0].license,
  );
  await check(
    'images in an article',
    'image_search',
    { urls: [article], mode: 'list', count: 5 },
    (p) => p.ok && p.candidates + ' images',
  );
  await check(
    'article in a browser',
    'image_search',
    { urls: [article], mode: 'list', count: 5, render: 'browser' },
    (p) => p.ok && p.articlePages[0].rendered && p.candidates + ' images',
  );
  await check(
    'icons',
    'image_search',
    { query: 'camera', engine: 'icons', count: 4 },
    (p, image) => p.ok && image && p.results.length + ' previews',
  );
} finally {
  await client.close();
  await rm(dir, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
