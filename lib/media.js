import { readPublic } from './public-web.js';
import sharp from 'sharp';
import { urlKey, fits } from './rank.js';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const hash = (b) => createHash('sha256').update(b).digest('hex');
export async function pool(rows, n, task) {
  let cursor = 0;
  const out = [];
  await Promise.all(
    Array.from({ length: Math.min(n, rows.length) }, async () => {
      while (cursor < rows.length) {
        const i = cursor++;
        try {
          out[i] = await task(rows[i], i);
        } catch (e) {
          out[i] = {
            error: String(e.message)
              .replace(/https?:\/\/\S+/g, '[url]')
              .slice(0, 180),
            id: rows[i].id,
          };
        }
      }
    }),
  );
  return out;
}
/** `until`: no retry starts after this time. */
async function fetchBytes(hunt, row, small, until) {
  const separate = small && !row.previewOriginal;
  const link = separate ? row.thumb : row.full;
  if (!urlKey(link) || (separate && urlKey(link) === urlKey(row.full)))
    throw Error('No separate thumbnail');
  const limit = small ? 1024 * 1024 : 40 * 1024 * 1024;
  const read = hunt.readPage || readPublic;
  for (let first = true; ; first = false) {
    try {
      const { bytes } = await read(link, {
        kind: 'image',
        referer: row.referer,
        forbidden: separate ? (u) => urlKey(u) === urlKey(row.full) : undefined,
        // Thumbnails of domestic engines load faster without a proxy.
        proxy: small && !row.context ? !!row.proxy : row.proxy,
        strict: !!row.context || row.engine === 'direct',
        timeout: small ? 6000 : 16000,
        maxBytes: limit,
      });
      if (!bytes.length || bytes.length > limit) throw Error('Size outside allowed range');
      return bytes;
    } catch (e) {
      const flaky = /HTTP 5\d\d|ECONNRESET|EAI_AGAIN|socket hang up/.test(e.message);
      // Wait as long as a busy site asks. Coming back earlier, or again and again, makes it stricter.
      const wait = 1000 * (e.retryAfter || (flaky ? 0.2 : Infinity));
      if (!first || Date.now() + wait > until) throw e;
      await sleep(wait + 100);
    }
  }
}
const open = (data, thumb = false) =>
  sharp(data, { failOn: 'warning', limitInputPixels: thumb ? 12000000 : 80000000 });
const formats = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif', heif: 'avif', svg: 'svg' };
export async function original(hunt, r, opts) {
  let row = { ...r, proxy: opts.proxy ?? r.proxy, referer: opts.referer || r.referer };
  if (row.engine === 'pixiv' && row.sourceId && hunt.pixivOriginal) {
    const orig = await hunt.pixivOriginal(row.sourceId);
    if (!orig.url) throw Error('Pixiv original unavailable');
    row.full = orig.url;
    row.author = orig.author;
  }
  const data = await fetchBytes(hunt, row, false, opts.until);
  const m = await open(data).metadata();
  const ext = formats[m.format];
  if (!ext || (m.format === 'heif' && m.compression !== 'av1')) throw Error('Unsupported image format');
  const swap = m.orientation >= 5;
  const width = swap ? m.height : m.width,
    height = swap ? m.width : m.height;
  if (!fits({ width, height }, opts)) throw Error('Resolution/aspect rejected: ' + width + 'x' + height);
  if ((m.pages || 1) * width * height > 120000000) throw Error('Decoded image too large');
  if (opts.transparent && (!m.hasAlpha || (await open(data).stats()).isOpaque))
    throw Error('No transparency');
  // Decode all frames before committing any original bytes to disk.
  await sharp(data, {
    animated: ['webp', 'gif'].includes(m.format),
    limitInputPixels: 120000000,
    failOn: 'warning',
  })
    .resize({ width: 128, withoutEnlargement: true })
    .png()
    .toBuffer();
  return { row, data, ext, width, height, sha256: hash(data) };
}

// Low-frequency DCT fingerprint. Use color and aspect guards for lookalike artwork.
const cos = Array.from({ length: 8 }, (_, u) =>
  Array.from({ length: 32 }, (_, x) => Math.cos((Math.PI * (2 * x + 1) * u) / 64)),
);
async function fingerprint(data) {
  const raw = await open(data, true)
    .resize(32, 32, { fit: 'fill' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer();
  const color = [0, 0, 0],
    tmp = new Float64Array(256),
    dct = [];
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const k = (32 * y + x) * 3;
      for (let c = 0; c < 3; c++) color[c] += raw[k + c] / 1024;
      const gray = raw[k] * 0.299 + raw[k + 1] * 0.587 + raw[k + 2] * 0.114;
      for (let u = 0; u < 8; u++) tmp[y * 8 + u] += gray * cos[u][x];
    }
  for (let v = 0; v < 8; v++)
    for (let u = 0; u < 8; u++) {
      let s = 0;
      for (let y = 0; y < 32; y++) s += cos[v][y] * tmp[y * 8 + u];
      if (u || v) dct.push(s);
    }
  const median = [...dct].sort((a, b) => a - b)[31];
  return { bits: dct.map((x) => x > median), color };
}
function similar(a, b) {
  return (
    Math.abs(a.aspect / b.aspect - 1) < 0.04 &&
    a.color.every((v, i) => Math.abs(v - b.color[i]) < 10) &&
    a.bits.reduce((n, v, i) => n + (v !== b.bits[i]), 0) <= 4
  );
}
const W = 336,
  H = 218,
  PAGE_H = 300;
export async function thumbnail(hunt, row) {
  const bytes = await fetchBytes(hunt, row, true, Date.now() + 4000);
  const { data, info } = await open(bytes, true)
    .rotate()
    .resize(W - 10, (row.context ? PAGE_H : H) - 38, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#eef2f6' })
    .jpeg({ quality: 86 })
    .toBuffer({ resolveWithObject: true });
  return {
    data,
    w: info.width,
    h: info.height,
    aspect: info.width / info.height,
    ...(await fingerprint(data)),
  };
}
function label(id, context) {
  const text = String(id).padStart(2, '0');
  return Buffer.from(
    '<svg width="326" height="29" xmlns="http://www.w3.org/2000/svg"><text x="6" y="22" fill="#8de5ff" font-size="21" font-weight="bold" font-family="sans-serif">#' +
      text +
      '</text>' +
      (context
        ? '<text x="74" y="20" fill="#e4ebf6" font-size="13" font-family="sans-serif">' +
          context
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replace(/[\u0000-\u001f]/g, '') +
          '</text>'
        : '') +
      '</svg>',
  );
}
export async function preview(hunt, rows, cache, dedupe, expires) {
  const images = await pool(rows, 6, async (row) => {
    const cacheKey = row.previewOriginal ? 'original:' + row.full : row.thumb;
    let thumb = cache.get(cacheKey);
    if (!thumb) {
      thumb = await thumbnail(hunt, row);
      cache.set(cacheKey, { ...thumb, expires });
      if (cache.size > 240) cache.delete(cache.keys().next().value);
    }
    const section =
      row.context?.sectionTitle.split(' › ').at(-1) || row.context?.caption || row.context?.alt || '';
    const labelText = row.context
      ? 'P' +
        row.pageIndex +
        ' · ' +
        Array.from(section.replace(/[\u{1f000}-\u{1ffff}]/gu, '').trim())
          .slice(0, 16)
          .join('')
      : undefined;
    return { ...thumb, id: row.id, labelText };
  });
  const kept = [],
    skips = [];
  for (const img of images) {
    if (img.error) {
      skips.push(img);
      continue;
    }
    const dup = dedupe && kept.find((x) => similar(x, img));
    if (dup) skips.push({ id: img.id, similarTo: dup.id });
    else kept.push(img);
  }
  if (!kept.length) return { skips, ids: [] };
  const cols = kept.length === 4 ? 2 : Math.min(kept.length, kept.length > 9 ? 4 : 3);
  const cellH = kept.some((x) => x.labelText) ? PAGE_H : H;
  const layers = kept.flatMap((img, i) => {
    const left = (i % cols) * W,
      top = Math.floor(i / cols) * cellH;
    return [
      {
        input: img.data,
        left: left + Math.floor((W - img.w) / 2),
        top: top + Math.floor((cellH - 30 - img.h) / 2),
      },
      { input: label(img.id, img.labelText), left: left + 4, top: top + cellH - 31 },
    ];
  });
  const jpeg = await sharp({
    create: {
      width: cols * W,
      height: Math.ceil(kept.length / cols) * cellH,
      channels: 3,
      background: '#142030',
    },
  })
    .composite(layers)
    .jpeg({ quality: 86 })
    .toBuffer();
  return {
    ids: kept.map((i) => i.id),
    skips,
    image: { type: 'image', mimeType: 'image/jpeg', data: jpeg.toString('base64') },
  };
}
