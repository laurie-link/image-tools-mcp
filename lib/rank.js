import { relevance } from './articles.js';
/** 这些词不承载主体，参与匹配只会放进垃圾结果。 */
const STOPWORDS = new Set([
  'pokemon',
  'pokémon',
  'image',
  'images',
  'photo',
  'photos',
  'picture',
  'pictures',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'wallpaper',
  'wallpapers',
  'hd',
  '4k',
  '8k',
  'art',
  'artwork',
  'fanart',
  'official',
  'render',
  'transparent',
  'screenshot',
  'screenshots',
  'gameplay',
  'cover',
  'poster',
  'trailer',
  'the',
  'and',
  'with',
  'for',
  'from',
  'of',
  'a',
  'an',
  'in',
  'on',
  'to',
  '图片',
  '高清',
  '壁纸',
  '素材',
  '头像',
  '图鉴',
  '原图',
]);

/** 即使标题点名了主体，这些站点的图也不是想要的那张（水印图库/AI 生成/周边商品/同人）。 */
const BLOCKED_HOSTS =
  /(^|\.)(shutterstock\.com|alamy\.com|dreamstime\.com|123rf\.com|istockphoto\.com|gettyimages\.[a-z.]+|depositphotos\.com|vectorstock\.com|stock\.adobe\.com|ftcdn\.net|canstockphoto\.com|bigstockphoto\.com|pond5\.com|freepik\.com|vecteezy\.com|699pic\.com|58pic\.com|lovepik\.com|veer\.com|tooopen\.com|16pic\.com|lexica\.art|openart\.ai|nightcafe\.studio|civitai\.com|playgroundai\.com|prompthero\.com|starryai\.com|craiyon\.com|tensor\.art|seaart\.ai|pixai\.art|deviantart\.com|deviantart\.net|wixmp\.com|artstation\.com|redbubble\.com|teepublic\.com|etsy\.com|etsystatic\.com|aliexpress\.[a-z.]+|alicdn\.com|amazon\.[a-z.]+|media-amazon\.com|ssl-images-amazon\.com|ebay\.[a-z.]+|ebayimg\.com|temu\.com|kwcdn\.com|zazzle\.com|taobao\.com|tmall\.com|jd\.com|360buyimg\.com|yangkeduo\.com)$/i;

/** 点名这个主体、而且出的是“正经官方图”的站点，优先给它们。 */
const TRUSTED_HOSTS =
  /(^|\.)(wikipedia\.org|wikimedia\.org|fandom\.com|wikia\.com|bulbapedia\.biz|bulbagarden\.net|pokemondb\.net|pokemon\.com|pokemongo\.com|pokemongolive\.com|serebii\.net|veekun\.com|rotomlabs\.net|marriland\.com|leekduck\.com|pokemongohub\.net|gamepress\.gg|smogon\.com|dexerto\.com|eurogamer\.net|ign\.com|gamesradar\.com|polygon\.com|rockstargames\.com|nianticlabs\.com|nintendo\.com|playstation\.com|xbox\.com|photophoto\.cn|588ku\.com|redocn\.com|gematsu\.com|gtabase\.com)$/i;

/** 转载站和视频缩略图：主体通常对，但画质/构图不是最好的，留作备选而不是首选。 */
const LOW_TRUST_HOSTS =
  /(^|\.)(pinterest\.[a-z.]+|pinimg\.com|youtube\.com|ytimg\.com|reddit\.com|redd\.it|redditmedia\.com|tiktok\.com|tiktokcdn\.com|facebook\.com|fbcdn\.net|instagram\.com|cdninstagram\.com|twitter\.com|twimg\.com|x\.com|quora\.com)$/i;

/** 标题里自报 AI 出图的，直接不要：这类图“像”但不“是”，当资料图会误导。 */
const AI_ART_TITLE =
  /(文生图|图生图|aigc|midjourney|stable\s*diffusion|ai\s*生成|ai-generated|ai\s*generated|ai\s*art|ai\s*image|ai\s*绘图|ai\s*绘画|ai\s*出图|ai\s*插画|生成式图像)/i;

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const decodeSafe = (value) => {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return String(value || '');
  }
};

const hasCJK = (s) => /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s);

/** 主体词：拉丁按词拆（去停用词），中日韩按整串（分词不可靠，整串匹配更准）。 */
function subjectTokens(subject) {
  const s = String(subject || '')
    .trim()
    .toLowerCase();
  if (!s) return [];
  if (hasCJK(s)) return [s];
  return s.split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOPWORDS.has(w));
}

const norm = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const match = (hay, s) =>
  hasCJK(s) ? hay.includes(norm(s)) : (' ' + hay + ' ').includes(' ' + norm(s) + ' ');
const inDomains = (hosts, domains = []) =>
  domains.some((d) => hosts.some((h) => h === d.toLowerCase() || h.endsWith('.' + d.toLowerCase())));
import { urlKey } from './url.js';
export { urlKey };
export function fits({ width: w, height: h }, a) {
  if (!w || !h) return true; // Unknown until decoded.
  if (w < a.minWidth || h < a.minHeight || Math.max(w, h) < a.minPixels) return false;
  if (a.orientation && a.orientation !== (w > h ? 'landscape' : w < h ? 'portrait' : 'square'))
    return false;
  if (a.aspectRatio) {
    const [x, y] = a.aspectRatio.split(':').map(Number);
    if (Math.abs((w * y) / (h * x) - 1) > 0.04) return false;
  }
  return true;
}
const types = {
  photo: /\b(photo|photograph|photography|hands on|in car)\b|实拍|攝影|摄影/,
  screenshot: /\b(screenshots?|interface|gameplay|screen capture)\b|截图|截圖|画面/,
  artwork: /\b(artwork|render|illustration|official art)\b|立绘|插画|原画/,
  poster: /\b(poster|key visual|banner)\b|海报|海報/,
  icon: /\b(icons?|svg|symbol|logo)\b|图标|圖標/,
};
export function rank(rows, a) {
  const tokens = subjectTokens(a.query);
  const subjects = [a.subject, ...(a.aliases || [])].filter(Boolean);
  const unique = new Map();
  for (const [index, r] of rows.entries()) {
    const key = urlKey(r.full);
    if (!key || !fits(r, a)) continue;
    const hosts = [hostOf(r.page), hostOf(r.full)];
    const strict = a.noWatermark !== false;
    if (inDomains(hosts, a.excludedDomains) || (strict && hosts.some((h) => BLOCKED_HOSTS.test(h))))
      continue;
    if (
      a.noAI !== false &&
      (r.aiType === 2 ||
        AI_ART_TITLE.test(
          r.context ? r.context.alt + ' ' + r.context.caption : r.title + ' ' + decodeSafe(r.page),
        ))
    )
      continue;
    const ctx = r.context;
    const hay = norm(
      [
        r.title,
        decodeSafe(r.page),
        ctx?.sectionTitle,
        ctx?.alt,
        ctx?.caption,
        ctx?.beforeText,
        ctx?.afterText,
      ].join(' '),
    );
    if (
      subjects.length &&
      !subjects.some((s) => {
        const t = subjectTokens(s);
        return (t.length ? t : [s]).every((v) => match(hay, v));
      })
    )
      continue;
    if (a.mustInclude?.some((v) => !match(hay, v)) || a.exclude?.some((v) => match(hay, v))) continue;
    const canPreview = !!urlKey(r.thumb) && urlKey(r.thumb) !== key;
    const long = Math.max(r.width || 0, r.height || 0);
    const score =
      (ctx ? relevance(ctx, a) : 0) +
      tokens.reduce((n, t, i) => n + (match(hay, t) ? (i < 3 ? 15 : 5) : 0), 0) +
      (canPreview ? 2 : 0) +
      (types[a.imageType]?.test(hay) ? 12 : 0) +
      (a.transparent && /transparent|透明|\.png/i.test(hay + ' ' + r.full) ? 6 : 0) +
      (inDomains(hosts, a.preferredDomains) ? 100 : 0) +
      (hosts.some((h) => TRUSTED_HOSTS.test(h)) ? 5 : 0) -
      (hosts.some((h) => LOW_TRUST_HOSTS.test(h)) ? 4 : 0) -
      (hosts.some((h) => BLOCKED_HOSTS.test(h)) ? 8 : 0) +
      (long >= (a.width || 900) ? 6 : 0) +
      Math.min(long / 1200, 4) -
      index / rows.length;
    const old = unique.get(key);
    if (!old || score > old.score || (ctx && !old.context)) {
      const thumb = canPreview ? r.thumb : old?.thumb;
      unique.set(key, { ...r, thumb, sourceId: r.id, score, canPreview: canPreview || !!old?.canPreview });
    } else if (!old.canPreview && canPreview) {
      old.canPreview = true;
      old.thumb = r.thumb;
    }
  }
  return [...unique.values()].sort((x, y) => y.score - x.score).map((r, i) => ({ ...r, id: i + 1 }));
}
