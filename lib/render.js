// The browser never sees the user's profile. Network access is via the same
// validated, size-limited reader as static HTML. No images or form submissions.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { readPublic } from './public-web.js';
/** Usual install locations. MCP clients may drop ProgramFiles from the environment. */
export function browserPaths(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const drive = env.SystemDrive || env.SYSTEMDRIVE || 'C:';
    const roots = [
      env.ProgramFiles || drive + '\\Program Files',
      env['ProgramFiles(x86)'] || drive + '\\Program Files (x86)',
      env.LOCALAPPDATA,
    ].filter(Boolean);
    return [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'Chromium\\Application\\chrome.exe',
    ].flatMap((file) => roots.map((root) => path.win32.join(root, file)));
  }
  if (platform === 'darwin')
    return ['Google Chrome', 'Microsoft Edge', 'Chromium'].flatMap((name) =>
      ['/Applications', path.join(homedir(), 'Applications')].map(
        (root) => root + '/' + name + '.app/Contents/MacOS/' + name,
      ),
    );
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map(
    (name) => '/usr/bin/' + name,
  );
}
export const findBrowser = () =>
  [process.env.IMAGE_TOOLS_CHROME, chromium.executablePath(), ...browserPaths()].find(
    (p) => p && existsSync(p),
  );
export async function renderPage(start, read = readPublic) {
  const executablePath = findBrowser();
  if (!executablePath)
    throw Error('No Chrome, Edge or Chromium found. Install one or set IMAGE_TOOLS_CHROME to its path');
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: true,
    timeout: 15000,
    args: [
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-quic',
      '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
    proxy: { server: 'http://127.0.0.1:1', bypass: '<-loopback>' },
  });
  const timer = setTimeout(() => browser.close().catch(() => {}), 10000);
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
    });
    const page = await context.newPage();
    context.on('page', (p) => {
      if (p !== page) p.close().catch(() => {});
    });
    await context.routeWebSocket('**/*', (ws) => ws.close());
    let pending = 0,
      served = false,
      total = 0;
    await context.route('**/*', async (route) => {
      try {
        const req = route.request();
        if (!served && req.url() === start.url && req.isNavigationRequest()) {
          served = true;
          return await route.fulfill({
            contentType: start.type || 'text/html; charset=utf-8',
            body: start.bytes,
          });
        }
        if (
          req.method() !== 'GET' ||
          !['script', 'fetch', 'xhr', 'stylesheet'].includes(req.resourceType()) ||
          ++pending > 25 ||
          total > 6000000
        )
          return await route.abort();
        const res = await read(req.url(), { kind: 'script', maxBytes: 1500000, timeout: 3500 });
        if (!/json|javascript|ecmascript|text\/css/i.test(res.type)) return await route.abort();
        total += res.bytes.length;
        await route.fulfill({ contentType: res.type, body: res.bytes });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto(start.url, { waitUntil: 'domcontentloaded', timeout: 7000 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(850);
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('article div, main div,figure span')) {
        const bg = getComputedStyle(el).backgroundImage;
        if (bg.startsWith('url(')) el.style.backgroundImage = bg;
      }
    });
    const html = await page.content();
    if (html.length > 5000000) throw Error('Rendered document too large');
    return html;
  } finally {
    clearTimeout(timer);
    await browser.close();
  }
}
