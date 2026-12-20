// Finds the HTTP proxy this computer already uses. MCP clients started from the
// desktop rarely pass HTTPS_PROXY on, so the macOS or Windows setting is read too.
import { execFile } from 'node:child_process';
import path from 'node:path';

const VARIABLES = ['IMAGE_HUNT_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
const FALLBACK = 'http://127.0.0.1:7890'; // Same default as the search kernel.
const REGISTRY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

const output = (file, args) =>
  new Promise((resolve) =>
    execFile(file, args, { timeout: 3000, windowsHide: true }, (error, stdout) =>
      resolve(error ? '' : stdout),
    ),
  );

export function parseMac(text) {
  const read = (key) => new RegExp('^\\s*' + key + ' : (\\S+)', 'm').exec(text)?.[1];
  for (const kind of ['HTTPS', 'HTTP'])
    if (read(kind + 'Enable') === '1' && read(kind + 'Proxy') && read(kind + 'Port'))
      return 'http://' + read(kind + 'Proxy') + ':' + read(kind + 'Port');
}

export function parseWindows(text) {
  if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(text)) return;
  // Either one host:port for everything, or a list such as http=host:port;https=host:port.
  const value = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(text)?.[1] || '';
  const pick = (kind) => new RegExp('(?:^|;)' + kind + '=([^;]+)', 'i').exec(value)?.[1];
  const server = value.includes('=') ? pick('https') || pick('http') : value;
  return server ? 'http://' + server.replace(/^https?:\/\//i, '') : undefined;
}

/** Proxy URL, null when switched off, undefined when nothing is configured. */
export async function detectProxy({ platform = process.platform, env = process.env, run = output } = {}) {
  const value = VARIABLES.map((key) => env[key]?.trim()).find(Boolean);
  if (value) return /^(off|none|no|0|false)$/i.test(value) ? null : value;
  if (platform === 'darwin') return parseMac(await run('/usr/sbin/scutil', ['--proxy']));
  if (platform === 'win32') {
    const reg = path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'reg.exe');
    return parseWindows(await run(reg, ['query', REGISTRY]));
  }
}

let cache = { until: 0 };
/** Cached for a minute, so switching the system proxy does not need a restart. */
export function proxyUrl() {
  if (Date.now() >= cache.until)
    cache = {
      until: Date.now() + 60000,
      job: detectProxy().then((found) => (found === undefined ? FALLBACK : found)),
    };
  return cache.job;
}
