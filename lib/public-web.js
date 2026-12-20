// The only way pages and images are fetched. Every hop must be a public address,
// so a link hidden in a web page cannot reach this computer or the local network.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import ipaddr from 'ipaddr.js';
import { createGunzip, createInflate, createBrotliDecompress } from 'node:zlib';
import { proxyUrl } from './proxy.js';
const PAGE_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
// Image hosts get the same identity as the search kernel, which found the links.
const IMAGE_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
// Wikimedia and Openverse ask programs to name themselves instead of posing as a browser.
const PROGRAM = 'mcp-image-client/1.0';
export const userAgent = (host, kind) =>
  /(^|\.)(wikimedia|wikipedia|openverse)\.org$/.test(host)
    ? PROGRAM
    : kind === 'image'
      ? IMAGE_AGENT
      : PAGE_AGENT;
const hostname = (u) => u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
export function isPublic(address) {
  if (!isIP(address)) return false;
  const p = ipaddr.process(address);
  return p.range() === 'unicast' && (p.kind() === 'ipv4' || p.match(ipaddr.parse('2000::'), 3));
}
/** A site that answers 429 also says how long to wait. The caller decides if that is worth it. */
function tooBusy(seconds) {
  const wait = seconds < 90 ? Math.ceil(seconds) + ' s' : Math.round(seconds / 60) + ' min';
  return Object.assign(Error('HTTP 429, site is limiting requests. Wait ' + wait + ' or use another image'), {
    retryAfter: seconds,
  });
}
/** Images: any public HTTP(S) address. Signed CDN links and custom ports are allowed. */
export function publicTarget(input, base) {
  if (!input || typeof input !== 'string' || input.length > 16384) return;
  try {
    const u = new URL(input, base);
    const host = hostname(u);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return;
    if (
      isIP(host)
        ? !isPublic(host)
        : !host.includes('.') ||
          /(^|\.)(localhost|local|internal|lan|home|arpa|corp|onion|invalid|test)$/i.test(host)
    )
      return;
    u.hash = '';
    return u.href;
  } catch {
    return;
  }
}
/** Pages and scripts: also refuse custom ports and links that look like private sessions. */
export function publicUrl(input, base) {
  const href = input?.length <= 8192 ? publicTarget(input, base) : undefined;
  if (!href) return;
  const u = new URL(href);
  const secret = [...u.searchParams.keys()].some((k) =>
    /token|signature|credential|authorization|^sig$|^key$|^auth$|^x-amz-|^x-goog-/i.test(k),
  );
  return u.port || secret ? undefined : href;
}

async function getOnce(u, { address, socket, signal, referer, maxBytes, kind }) {
  const mod = u.protocol === 'https:' ? https : http;
  const headers = {
    'User-Agent': userAgent(hostname(u), kind),
    Accept:
      kind === 'page' ? 'text/html,application/xhtml+xml' : kind === 'image' ? 'image/*,*/*;q=0.5' : '*/*',
    'Accept-Encoding': 'gzip, deflate, br',
  };
  if (publicTarget(referer)) headers.Referer = new URL(referer).origin + '/';
  const route = socket
    ? { createConnection: () => socket }
    : {
        agent: false,
        autoSelectFamily: false,
        ...(address ? { lookup: (_host, _opts, cb) => cb(null, address, isIP(address)) } : {}),
      };
  const res = await new Promise((resolve, reject) => {
    const req = mod.get(u, { headers, signal, ...route }, resolve);
    req.on('error', reject);
  });
  try {
    const status = res.statusCode;
    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location)
      return { redirect: res.headers.location };
    if (status === 429) {
      const after = res.headers['retry-after'];
      throw tooBusy(Math.max(1, Number(after) || (Date.parse(after) - Date.now()) / 1000 || 2));
    }
    if (status < 200 || status >= 300) throw Error('HTTP ' + status);
    const type = String(res.headers['content-type'] || '').toLowerCase();
    if (kind === 'page' && type && !/^(text\/html|application\/xhtml\+xml)/.test(type))
      throw Error('Expected an HTML page');
    if (kind === 'image' && /^text\/html/.test(type)) throw Error('Expected an image');
    if (Number(res.headers['content-length']) > maxBytes) throw Error('Size limit exceeded');
    const decoder = {
      __proto__: null,
      br: createBrotliDecompress,
      gzip: createGunzip,
      deflate: createInflate,
    }[res.headers['content-encoding']];
    const stream = decoder ? res.pipe(decoder()) : res;
    if (stream !== res) res.on('error', (e) => stream.destroy(e));
    const buffers = [];
    let bytes = 0;
    for await (const b of stream) {
      bytes += b.length;
      if (bytes > maxBytes) throw Error('Size limit exceeded');
      buffers.push(b);
    }
    return { url: u.href, ok: true, status, type, bytes: Buffer.concat(buffers) };
  } finally {
    res.destroy();
  }
}

/** Opens a CONNECT tunnel through an HTTP proxy, with TLS on top for HTTPS targets. */
function connectVia(proxy, u, signal) {
  const via = new URL(proxy.includes('://') ? proxy : 'http://' + proxy);
  const host = hostname(u);
  const target =
    (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + (u.port || (u.protocol === 'https:' ? 443 : 80));
  const headers = { host: target };
  if (via.username)
    headers['proxy-authorization'] =
      'Basic ' +
      Buffer.from(decodeURIComponent(via.username) + ':' + decodeURIComponent(via.password)).toString('base64');
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: via.hostname.replace(/^\[|\]$/g, ''),
      port: via.port || 80,
      method: 'CONNECT',
      path: target,
      headers,
      signal,
      agent: false,
    });
    req.on('error', reject);
    req.on('connect', (res, socket, head) => {
      const fail = (e) => {
        socket.destroy();
        reject(e);
      };
      const abort = () => fail(Error('Proxy timeout'));
      const ready = (stream) => {
        // The time limit covers connecting only, not the download that follows.
        signal.removeEventListener('abort', abort);
        resolve(stream);
      };
      socket.on('error', fail);
      signal.addEventListener('abort', abort, { once: true });
      if (res.statusCode !== 200) return fail(Error('Proxy answered HTTP ' + res.statusCode));
      if (head.length) socket.unshift(head);
      if (u.protocol === 'http:') return ready(socket);
      const secure = tls.connect({ socket, ...(isIP(host) ? {} : { servername: host }) });
      secure.once('secureConnect', () => ready(secure));
      secure.on('error', fail);
      secure.once('close', () => reject(Error('Proxy closed the connection')));
    });
    req.end();
  });
}

/** Runs at most n tasks at a time. */
function limiter(n) {
  const waiting = [];
  let free = n;
  return async (task) => {
    if (free) free--;
    else await new Promise((go) => waiting.push(go));
    try {
      return await task();
    } finally {
      if (waiting.length) waiting.shift()();
      else free++;
    }
  };
}
// TUN-mode proxy clients answer every DNS query with an address from this range.
const synthetic = (address) => /^198\.(18|19)\./.test(address);

export function createReader({
  resolve = (host) => lookup(host, { all: true }),
  proxy = proxyUrl,
  connectTimeout = 5000,
} = {}) {
  const dnsCache = new Map();
  const busy = new Map();
  // https://wikitech.wikimedia.org/wiki/Robot_policy allows two media requests at a time.
  const wikimedia = limiter(2);
  let dead = { until: 0 };

  /** A socket through the user's proxy, or undefined to connect directly. */
  async function tunnel(u, signal) {
    const url = await proxy();
    if (!url || (url === dead.url && Date.now() < dead.until)) return;
    const limit = AbortSignal.timeout(connectTimeout);
    try {
      return await connectVia(url, u, AbortSignal.any([signal, limit]));
    } catch (e) {
      if (signal.aborted) throw Error('Timeout');
      // Nothing usable is listening there, so skip it for a minute.
      if (limit.aborted || /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENOTFOUND/.test(e.code))
        dead = { url, until: Date.now() + 60000 };
    }
  }
  async function publicDns(host) {
    const signal = AbortSignal.timeout(4000);
    const u = new URL('https://dns.google/resolve?type=A&name=' + encodeURIComponent(host));
    const r = await getOnce(u, { socket: await tunnel(u, signal), signal, maxBytes: 65536, kind: 'json' });
    return (JSON.parse(r.bytes).Answer || []).filter((a) => a.type === 1).map((a) => a.data);
  }
  async function resolveHost(host, strict) {
    if (isIP(host)) return host;
    let all = await resolve(host).then(
      (rows) => rows.map((x) => x.address),
      () => [],
    );
    // A synthetic answer hides the real address, so ask public DNS what is behind it.
    const local = all.length && all.every(synthetic) ? all[0] : undefined;
    if (local || !all.length) {
      const enabled = process.env.IMAGE_TOOLS_DOH !== 'off';
      const found = enabled ? await publicDns(host).catch(() => undefined) : undefined;
      if (!found && local && !strict) return local;
      all = found || [];
    }
    if (!all.length || !all.every(isPublic)) throw Error('Host does not resolve to a public address');
    // Search results keep the proxy client's own routing. Other links are pinned to the checked address.
    return local && !strict ? local : all.find((a) => isIP(a) === 4) || all[0];
  }
  async function pinned(host, strict, signal) {
    const key = strict + host;
    let entry = dnsCache.get(key);
    if (!entry || entry.exp < Date.now()) {
      entry = { job: resolveHost(host, strict), exp: Date.now() + 300000 };
      dnsCache.set(key, entry);
      entry.job.catch(() => dnsCache.delete(key));
      if (dnsCache.size > 256) dnsCache.delete(dnsCache.keys().next().value);
    }
    let abort;
    try {
      signal.throwIfAborted();
      return await Promise.race([
        entry.job,
        new Promise((_, reject) => {
          abort = () => reject(Error('Lookup timeout'));
          signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
    }
  }
  async function read(input, opts) {
    const { timeout = 10000, maxBytes = 4 * 1024 * 1024, kind = 'page', referer, strict = true } = opts;
    const signal = AbortSignal.timeout(timeout);
    const check = kind === 'image' ? publicTarget : publicUrl;
    let link = check(input);
    for (let n = 0; n <= 4; n++) {
      if (!link)
        throw Error('Only public HTTP(S) addresses are allowed, not this computer or the local network');
      const u = new URL(link);
      const host = hostname(u);
      const left = (busy.get(host) || 0) - Date.now();
      if (left > 0) throw tooBusy(left / 1000);
      busy.delete(host);
      const address = await pinned(host, strict, signal);
      const socket = opts.proxy === false ? undefined : await tunnel(u, signal);
      const r = await getOnce(u, { address, socket, signal, referer, maxBytes, kind }).catch((e) => {
        if (e.retryAfter) busy.set(host, Date.now() + e.retryAfter * 1000);
        throw e;
      });
      if (!r.redirect) return r;
      link = check(r.redirect, link);
      if (kind === 'image' && opts.forbidden && link && opts.forbidden(link))
        throw Error('Thumbnail redirects to original');
    }
    throw Error('Redirect limit');
  }
  /**
   * opts.proxy=false connects directly. opts.strict=false is for links returned by a
   * search engine: they still must be public, but a failed public DNS check is tolerated.
   */
  return (input, opts = {}) =>
    /^https?:\/\/([\w-]+\.)*wiki(media|pedia)\.org\//.test(input)
      ? wikimedia(() => read(input, opts))
      : read(input, opts);
}
export const readPublic = createReader();
