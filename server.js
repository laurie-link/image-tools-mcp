#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { tools } from './lib/tools.js';
import { createService } from './lib/service.js';
import { proxyUrl } from './lib/proxy.js';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

async function loadKernel() {
  const override = process.env.IMAGE_HUNT_MODULE?.trim();
  if (override) {
    try {
      const mod = await import(
        pathToFileURL(/\.m?js$/i.test(override) ? override : path.join(override, 'index.js'))
      );
      if (typeof mod.searchAll === 'function') return mod;
    } catch {
      /* use bundled fallback */
    }
    console.error('IMAGE_HUNT_MODULE unavailable or incompatible, using bundled kernel');
  }
  return import('./vendor/dsh-image-hunt/index.js');
}
const kernel = await loadKernel();
const service = createService(kernel);
async function run(name, args) {
  // Search engines use the same proxy as page and image downloads.
  const proxy = await proxyUrl();
  if (proxy && kernel.getProxy?.() !== proxy) kernel.setProxy?.(proxy);
  return service(name, args);
}
const [flag, query, subject] = process.argv.slice(2);
if (['--test', '--test-pick'].includes(flag)) {
  const { payload } = await run('image_search', {
    query,
    mode: flag === '--test' ? 'list' : 'best',
    subject: subject || undefined,
    count: 5,
  });
  console.log(JSON.stringify(payload, null, 2));
  process.exit(payload.ok ? 0 : 1);
} else {
  const server = new Server({ name: 'image-tools-mcp', version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const { payload, image } = await run(params.name, params.arguments);
      const content = [{ type: 'text', text: JSON.stringify(payload) }];
      if (image) content.push(image);
      return { content, ...(!payload.ok && params.name === 'image_download' ? { isError: true } : {}) };
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ok: false, error: e.message.replace(/https?:\/\/\S+/g, '[url]') }),
          },
        ],
      };
    }
  });
  await server.connect(new StdioServerTransport());
}
