import { load, loadBuffer } from 'cheerio';
import parseSrcset from 'parse-srcset';
import { publicUrl } from './public-web.js';
import { urlKey } from './url.js';
const shorten = (text, n = 180) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
const positive = (v) => (Number.parseInt(v, 10) > 0 ? Number.parseInt(v, 10) : undefined);
const placeholder = /(?:^|\/)(?:transparent|placeholder|loading|blank|spacer|pixel|1x1)(?:[-_.?]|$)/i;
const imageFile = /\.(?:avif|webp|png|gif|jpe?g|svg)(?:[?#]|$)/i;
const boiler =
  /(?:^|[\s_-])(?:ad|ads|advertisement|banner-ad|sharing|share-buttons|social-links|related|recommended|promotion|byline|author-box|comments?|post-footer|sidebar|newsletter|breadcrumb|widget|toc)(?:$|[\s_-])/i;
const branded =
  /(?:^|[\/\s._-])(?:logos?|avatars?|gravatar|favicon|emoji|icons?|badges?|author-photo|qrcode)(?:$|[\/\s._-])/i;
export const branding = (q) => /logo|avatar|icon|头像|头图|图标|標誌|标志|ロゴ/i.test(q || '');
const autoTerms =
  /screenshot|walkthrough|tutorial|how to|review|step.by.step|gameplay|截图|截圖|教程|操作步骤|实测|使用方法|功能界面|设置页面|游戏实机|捕捉过程|进化界面|使い方|やり方|手順|スクショ/i;
export function scopeFor(a) {
  if (a.scope && a.scope !== 'auto') return a.scope;
  if (a.urls) return 'pages';
  return a.imageType === 'screenshot' || autoTerms.test(a.query) ? 'hybrid' : 'images';
}
function smallVariant(full) {
  const u = new URL(full);
  if (u.hostname === 'assets.st-note.com' && Number(u.searchParams.get('width')) > 360) {
    u.searchParams.set('width', '320');
    return u.href;
  }
  if (/(^|\.)i\d\.wp\.com$/.test(u.hostname) && Number(u.searchParams.get('w')) > 360) {
    u.searchParams.set('w', '320');
    return u.href;
  }
}
function pickLinks($, el, resolve, background) {
  const img = $(el),
    parent = img.closest('a'),
    picture = img.closest('picture');
  const variants = [];
  for (const e of [el, ...picture.find('source').toArray()]) {
    for (const attr of ['data-srcset', 'srcset']) {
      const set = $(e).attr(attr);
      if (!set || set.length > 16384) continue;
      try {
        for (const item of parseSrcset(set)) {
          const url = resolve(item.url);
          if (url) variants.push({ url, w: item.w || 0, order: item.w || 320 * (item.d || 1) });
        }
      } catch {}
    }
  }
  variants.sort((a, b) => a.order - b.order);
  const link = resolve(parent.attr('href'));
  const original = [
    'data-full-url',
    'data-large-file',
    'data-original',
    'data-zoom-image',
    'data-full',
    'data-orig-file',
  ]
    .map((k) => resolve(img.attr(k)))
    .find(Boolean);
  const lazy = ['data-src', 'data-lazy-src', 'data-lazy', 'data-url', 'data-actualsrc']
    .map((k) => resolve(img.attr(k)))
    .find(Boolean);
  const src = resolve(img.attr('src')) || resolve(background);
  const largest = variants.at(-1);
  const full =
    (link && (imageFile.test(link) || parent.is('[data-lightbox],[data-fancybox]')) ? link : undefined) ||
    original ||
    largest?.url ||
    lazy ||
    src;
  if (!full) return;
  const distinct = (u) => u && urlKey(u) !== urlKey(full);
  const thumb =
    variants
      .filter((v) => distinct(v.url) && v.order <= 640)
      .sort((a, b) => Math.abs(a.order - 320) - Math.abs(b.order - 320))[0]?.url ||
    smallVariant(full) ||
    [resolve(img.attr('data-thumb')), src, lazy].find(distinct);
  const displayW = positive(img.attr('width')),
    displayH = positive(img.attr('height'));
  const w = positive(img.attr('data-orig-width')) || (largest?.url === full ? largest.w : undefined);
  const h = positive(img.attr('data-orig-height'));
  return { full, thumb, width: w || undefined, height: h || undefined, displayW, displayH };
}
function structured($, resolve) {
  const out = [];
  function walk(v, depth = 0, isImage = false) {
    if (!v || depth > 10 || out.length >= 100) return;
    if (Array.isArray(v)) {
      for (const item of v.slice(0, 100)) walk(item, depth + 1, isImage);
      return;
    }
    if (typeof v === 'string') {
      if (isImage) out.push({ full: resolve(v) });
      return;
    }
    if (typeof v !== 'object') return;
    if (isImage || [v['@type']].flat().includes('ImageObject')) {
      out.push({
        full: resolve(v.contentUrl || v.url),
        thumb: resolve(v.thumbnailUrl),
        alt: shorten(v.caption || v.name),
        width: positive(v.width),
        height: positive(v.height),
      });
    }
    for (const key of ['@graph', 'mainEntity', 'hasPart', 'image', 'associatedMedia'])
      walk(v[key], depth + 1, key === 'image');
  }
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text();
    if (raw.length > 512000) return;
    try {
      walk(JSON.parse(raw));
    } catch {}
  });
  return out;
}
export function extract(html, page, opts = {}) {
  const $ = Buffer.isBuffer(html)
    ? loadBuffer(html, { encoding: { defaultEncoding: 'utf-8' } })
    : load(html);
  const base = publicUrl($('base[href]').first().attr('href'), page) || page;
  const resolve = (v) => {
    const url = publicUrl(v, base);
    return url && !placeholder.test(new URL(url).pathname) ? url : undefined;
  };
  const pageTitle = shorten(
    $('article h1,main h1').first().text() ||
      $('meta[property="og:title"]').attr('content') ||
      $('title,h1').first().text(),
  );
  const author = shorten($('meta[name=author]').attr('content') || $('[rel=author]').first().text(), 80);
  const ld = structured($, resolve);
  const keepBrand = branding(opts.query) || opts.imageType === 'icon';
  $(
    'nav,aside,footer,form,dialog,iframe,template,script,style,button,[hidden],[aria-hidden=true],[role=navigation],[role=banner],[role=contentinfo]',
  ).remove();
  if (!keepBrand) $('header:not(article header)').remove();
  $('[style]').each((_, el) => {
    if (/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(el.attribs.style)) $(el).remove();
  });
  $('[class],[id]').each((_, el) => {
    if (
      !['body', 'html', 'main', 'article'].includes(el.name) &&
      boiler.test([el.attribs.class, el.attribs.id].join(' '))
    )
      $(el).remove();
  });
  let root;
  for (const sel of [
    '[itemprop="articleBody"],.entry-content,.post-content,.article-content,.note-common-styles__textnote-body',
    'article',
    'main,[role=main]',
    'body',
  ]) {
    const roots = $(sel).toArray();
    if (!roots.length) continue;
    root = $(roots.sort((a, b) => $(b).text().length - $(a).text().length)[0]);
    break;
  }
  root = root || $.root();
  const rows = [],
    headings = [],
    blocks = [];
  let sub = '';
  const add = (links, fields) => {
    if (!links?.full || rows.length >= 500) return;
    const { full, thumb, displayW, displayH, width, height } = links;
    const tiny = [displayW, displayH, width, height].some((x) => x <= 2);
    if (
      tiny ||
      (!keepBrand &&
        ([displayW, displayH].every((n) => n <= 64) ||
          branded.test(new URL(full).pathname + ' ' + fields.alt + ' ' + fields.mark)))
    )
      return;
    const sectionTitle = shorten(
      [...headings.filter(Boolean).slice(-2), sub].filter(Boolean).join(' › '),
      200,
    );
    const context = {
      pageTitle,
      sectionTitle,
      alt: fields.alt || '',
      caption: fields.caption || '',
      beforeText: blocks.at(-1) || '',
      afterText: '',
      format: /\.gif(?:$|\?)/i.test(full) ? 'gif' : 'image',
      origin: fields.origin,
    };
    rows.push({
      engine: 'page',
      full,
      thumb: thumb || smallVariant(full),
      page,
      title: pageTitle,
      author: author || undefined,
      referer: page,
      width,
      height,
      context,
    });
  };
  let nextIndex = 0;
  root
    .find(
      'h1,h2,h3,h4,h5,h6,p,li,blockquote,dt,dd,img,picture:not(:has(img)),[style*="background"],[data-bg]',
    )
    .each((_, el) => {
      const node = $(el);
      if (el.name === 'img' || el.name === 'picture' || node.is('[style*="background"],[data-bg]')) {
        const bg =
          node.attr('data-bg') ||
          /background(?:-image)?\s*:[^;]*?url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(
            node.attr('style') || '',
          )?.[1];
        if (el.name === 'img' || el.name === 'picture' || bg)
          add(pickLinks($, el, resolve, bg), {
            alt: shorten(node.attr('alt') || node.attr('title') || node.attr('aria-label')),
            caption: shorten(
              node.closest('figure').find('figcaption').first().text() ||
                node.closest('.wp-caption').find('.wp-caption-text').text(),
            ),
            mark: [node.attr('class'), node.attr('id'), node.parent().attr('class')].join(' '),
            origin: bg ? 'background' : 'body',
          });
        if (el.name === 'img') return;
      }
      if (!node.is('h1,h2,h3,h4,h5,h6,p,li,blockquote,dt,dd') || node.find('p,li').length) return;
      const text = shorten(node.text());
      if (!text) return;
      if (/^h[1-6]$/.test(el.name)) {
        headings.length = Number(el.name[1]) - 1;
        headings.push(text);
        sub = '';
        blocks.length = 0;
        nextIndex = rows.length;
        return;
      }
      if (
        text.length < 70 &&
        node.children('strong,b').length &&
        shorten(node.children('strong,b').text()).length >= text.length - 4
      ) {
        sub = text;
        nextIndex = rows.length;
      }
      for (; nextIndex < rows.length; nextIndex++) rows[nextIndex].context.afterText = text;
      blocks.push(text);
    });
  for (const obj of ld) {
    if (!obj.full) continue;
    const key = (x) => {
      const u = new URL(x);
      if (u.hostname === 'assets.st-note.com') u.searchParams.delete('width');
      return urlKey(u.href);
    };
    if (rows.some((r) => key(r.full) === key(obj.full))) continue;
    headings.length = 0;
    sub = '';
    blocks.length = 0;
    add(obj, { alt: obj.alt || '', origin: 'json-ld' });
  }
  return rows;
}
const themes = [
  [/视频|影片|動画|video/i, /视频|影片|動画|video/i],
  [/图生视频|画像から動画|image.to.video/i, /图生视频|画像から動画|image.to.video/i],
  [/文生视频|テキストから動画|text.to.video/i, /文生视频|テキストから動画|text.to.video/i],
  [/生成|generate|creation/i, /生成|作って|作成|generat|create/i],
  [/设置|settings|設定/i, /设置|settings|設定/i],
  [/进化|進化|evol/i, /进化|進化|evol/i],
];
export function relevance(context, opts) {
  const query = opts.query || '';
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].slice(0, 24);
  function score(str) {
    const t = str.toLowerCase();
    return (
      words.filter((w) => w.length > 1 && t.includes(w)).length * 4 +
      themes.filter(([a, b]) => a.test(query) && b.test(t)).length * 6
    );
  }
  return (
    5 +
    score(context.sectionTitle) * 2 +
    score(context.alt + ' ' + context.caption) +
    score(context.beforeText + ' ' + context.afterText) * 0.65 +
    (context.origin === 'body' ? 4 : 0) -
    (context.format === 'gif' && !/gif/i.test(query) ? 15 : 0)
  );
}
