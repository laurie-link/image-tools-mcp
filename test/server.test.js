import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function connect(t) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../server.js', import.meta.url))],
      cwd: tmpdir(),
    }),
  );
  t.after(() => client.close());
  return client;
}
test('a real MCP client gets two tools with accurate hints and portable schemas', async (t) => {
  const client = await connect(t);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(client.getServerVersion().version, version);
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((x) => [x.name, x.annotations.readOnlyHint, x.annotations.destructiveHint]),
    [
      ['image_search', true, undefined],
      ['image_download', false, false],
    ],
  );
  const patterns = [...JSON.stringify(tools).matchAll(/"pattern":("(?:[^"\\]|\\.)*")/g)];
  assert.ok(patterns.length);
  for (const [, pattern] of patterns) assert.match(JSON.parse(pattern), /^\^.*\$$/);
});
test('the running server refuses to fetch from this computer', async (t) => {
  const client = await connect(t);
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-e2e-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const r = await client.callTool({
    name: 'image_download',
    arguments: { dir, urls: ['http://127.0.0.1:9/a.png'] },
  });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Only public/);
});
