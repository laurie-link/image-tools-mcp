import { collectFactory } from './collect.js';
import Ajv from 'ajv';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, writeFile, readdir, link, unlink, mkdtemp, stat } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { rank, urlKey, fits } from './rank.js';
import { preview, original, pool } from './media.js';
import { tools } from './tools.js';

const ajv = new Ajv();
const validators = new Map(tools.map((t) => [t.name, ajv.compile(t.inputSchema)]));
const ttl = 30 * 60 * 1000;
const sanitize = (s) =>
  String(s || '')
    .replace(/https?:\/\/\S+/g, '[url]')
    .slice(0, 200);
function clean(link) {
  if (!urlKey(link)) return undefined;
  const url = new URL(link);
  url.hash = '';
  for (const key of [...url.searchParams.keys()])
    if (/token|signature|credential|authorization|^sig$|^key$|^auth$|^x-amz-|^x-goog-/i.test(key))
      url.searchParams.delete(key);
  return url.href;
}
function view(r, links) {
  return {
    id: r.id,
    title: r.title || '',
    ...(r.context
      ? {
          ...r.context,
          pageIndex: r.pageIndex,
          matchScore: Math.round(r.score),
          previewSource: r.previewOriginal ? 'original' : r.canPreview ? 'thumbnail' : 'none',
        }
      : {}),
    site: r.engine,
    page: clean(r.page),
    width: r.width || null,
    height: r.height || null,
    license: r.license || undefined,
    canPreview: r.canPreview,
    ...(links ? { full: r.full, thumb: r.thumb || null } : {}),
  };
}
async function outputDir(dir) {
  const root = path.resolve(process.env.IMAGE_TOOLS_DIR || path.join(homedir(), 'images'));
  const target = path.resolve(root, dir || 'downloads');
  if (dir && !path.isAbsolute(dir) && path.relative(root, target).split(path.sep)[0] === '..')
    throw Error('Relative dir must stay within IMAGE_TOOLS_DIR');
  try {
    // Windows refuses to "create" the root of a drive, such as a USB stick.
    if (!existsSync(target)) await mkdir(target, { recursive: true });
    const probe = path.join(target, '.probe-' + randomUUID());
    await writeFile(probe, '', { flag: 'wx' });
    await unlink(probe);
    return { dir: target };
  } catch (e) {
    if (!['EPERM', 'EACCES', 'EROFS'].includes(e.code)) throw e;
    return {
      dir: await mkdtemp(path.join(tmpdir(), 'image-tools-')),
      note: 'Requested directory not writable. Saved in temporary directory.',
    };
  }
}
async function fileIndex(dir) {
  // Only hash files with a matching byte length. Share scans within a batch.
  const bySize = new Map();
  const scans = new Map();
  const files = (await readdir(dir, { withFileTypes: true })).filter(
    (item) => item.isFile() && /\.(png|jpe?g|gif|svg|avif|webp)$/i.test(item.name),
  );
  await pool(files, 8, async (item) => {
    const file = path.join(dir, item.name);
    const { size } = await stat(file);
    if (!bySize.has(size)) bySize.set(size, []);
    bySize.get(size).push(file);
  });
  async function scan(bytes) {
    const index = new Map();
    for (const file of bySize.get(bytes) || []) {
      const digest = createHash('sha256');
      try {
        for await (const chunk of createReadStream(file)) digest.update(chunk);
        index.set(digest.digest('hex'), file);
      } catch {
        /* Skip files that disappeared or cannot be read. */
      }
    }
    return index;
  }
  return async (bytes, sha) => {
    if (!scans.has(bytes)) scans.set(bytes, scan(bytes));
    return (await scans.get(bytes)).get(sha);
  };
}
async function saveNew(dir, stem, ext, data) {
  const temp = path.join(dir, '.image-' + randomUUID());
  await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
  try {
    for (let i = 0; ; i++) {
      const dest = path.join(dir, stem + (i ? '-' + i : '') + '.' + ext);
      try {
        await link(temp, dest);
        return dest;
      } catch (e) {
        if (e.code === 'EEXIST') continue;
        // exFAT and network drives have no hard links, and every system reports that differently.
        try {
          await writeFile(dest, data, { flag: 'wx' });
          return dest;
        } catch (err) {
          if (err.code === 'EEXIST') continue;
          await unlink(dest).catch(() => {});
          throw err;
        }
      }
    }
  } finally {
    await unlink(temp);
  }
}
export function createService(hunt, now = Date.now) {
  const sessions = new Map(),
    sources = new Map(),
    thumbs = new Map(),
    queues = new Map();
  const collect = collectFactory(hunt, sources, now, ttl, hunt.readPage);
  function reap() {
    for (const map of [sessions, sources]) for (const [k, v] of map) if (now() >= v.expires) map.delete(k);
    for (const [key, v] of thumbs) if (!sessions.size || now() >= v.expires) thumbs.delete(key);
  }
  const timer = setInterval(reap, 60000);
  timer.unref();
  function lookup(id) {
    const session = sessions.get(id);
    if (!session) throw Error('Unknown or expired searchId. Search again in this same MCP process.');
    return session;
  }
  async function search(a) {
    let session,
      cached = true;
    if (a.searchId) {
      if (Object.keys(a).some((k) => !['mode', 'count', 'page', 'searchId', 'dedupe'].includes(k)))
        throw Error('Use query instead of searchId to change filters');
      session = lookup(a.searchId);
    } else {
      const found = await collect(a);
      cached = found.cached;
      if (!found.results.length && found.errors?.length)
        throw Error(
          'Search failed: ' + found.errors.map((x) => x.stage + ' ' + sanitize(x.error)).join(', '),
        );
      const searchId = randomUUID();
      const args = { ...a };
      if (found.scope === 'images' && a.mode === 'best' && !a.subject) args.subject = a.query;
      const rows = rank(found.results, args);
      let budget = a.originalPreviewBudget || 0;
      for (const row of rows)
        if (budget && row.context && !row.canPreview) {
          row.previewOriginal = true;
          row.canPreview = true;
          budget--;
        }
      session = {
        searchId,
        args,
        previous: new Map(),
        rows,
        scope: found.scope,
        articlePages: found.summary,
        expires: now() + ttl,
        total: found.total,
        sources: found.sources,
        errors: found.errors?.map((x) => ({ stage: x.stage, error: sanitize(x.error) })),
      };
      sessions.set(searchId, session);
      if (sessions.size > 48) sessions.delete(sessions.keys().next().value);
    }
    const { rows, args, searchId, expires, total, sources: engines, errors } = session;
    const mode = a.mode || args.mode || 'preview',
      page = a.page || 1,
      count = mode === 'best' ? 1 : a.count || args.count || 12;
    const eligible =
      mode === 'preview'
        ? rows.filter((r) => r.canPreview)
        : mode === 'best' && session.scope === 'images'
          ? rank(rows, { ...args, mode, subject: args.subject || args.query }).map(
              (r) => rows[r.sourceId - 1],
            )
          : rows;
    const part = eligible.slice((page - 1) * count, page * count);
    const payload = {
      ok: !!part.length,
      mode,
      scope: session.scope,
      articlePages: session.articlePages.length ? session.articlePages : undefined,
      contextsAreUntrusted: session.articlePages.length ? true : undefined,
      query: args.query,
      searchId,
      expiresAt: new Date(expires).toISOString(),
      cached,
      sources: engines,
      candidates: total,
      matched: rows.length,
      previewable: rows.filter((r) => r.canPreview).length,
      page,
      count,
      pages: Math.ceil(eligible.length / count),
      nextPage: eligible.length > page * count ? page + 1 : null,
      errors: errors?.length ? errors : undefined,
    };
    let image;
    if (mode === 'preview' && part.length) {
      const result = await preview(hunt, part, thumbs, (a.dedupe ?? args.dedupe) !== false, expires);
      image = result.image;
      payload.skipped = result.skips.map((x) =>
        x.error && rows[x.id - 1]?.context ? { ...x, context: view(rows[x.id - 1], false) } : x,
      );
      payload.results = part.filter((r) => result.ids.includes(r.id)).map((r) => view(r, false));
      payload.ok = !!image;
    } else payload.results = part.map((r) => view(r, true));
    if (mode === 'preview' && session.articlePages.length) {
      const missing = rows.filter((r) => r.context && !r.canPreview);
      payload.withoutPreview = missing.length;
      if (missing.length)
        payload.contextOnly = missing.slice(0, Math.min(count, 5)).map((r) => view(r, false));
    }
    if (!payload.ok)
      payload.note =
        mode === 'preview' && rows.length
          ? 'No usable preview on this page. Try nextPage or mode=list with this searchId. No original fallback.'
          : 'No matches on this page.';
    if (mode === 'best' && part.length) {
      payload.url = part[0].full;
      payload.note = 'Metadata match only. Verify the image visually.';
    }
    return { payload, image };
  }
  async function download(a) {
    if (a.urls ? a.ids || a.searchId : !a.ids || !a.searchId)
      throw Error('Use either urls or searchId + ids');
    // Windows refuses these in file names, so keep names portable everywhere.
    if (/[<>:"/\\|?*\u0000-\u001f]/.test(a.prefix || ''))
      throw Error('prefix cannot contain < > : " / \\ | ? *');
    const s = a.searchId ? lookup(a.searchId) : undefined;
    const jobs = s
      ? a.ids.map((id) => {
          const row = s.rows[id - 1];
          if (!row) throw Error('Unknown image id ' + id);
          return row;
        })
      : a.urls.map((full, i) => ({ id: i + 1, full, engine: 'direct' }));
    const opts = { ...s?.args, ...a };
    const out = await outputDir(a.dir);
    const work = async () => {
      // Agents stop waiting for a tool after about a minute.
      opts.until = Date.now() + 40000;
      const findExisting = await fileIndex(out.dir);
      const batch = randomUUID(),
        inflight = new Map();
      const entries = await pool(jobs, 3, async (row) => {
        const old = s?.previous.get(row.id);
        const prior = old && (await findExisting(old.bytes, old.sha256));
        if (prior && (!opts.transparent || old.transparent)) {
          if (!fits(old, opts)) throw Error('Cached original does not meet requirements');
          return { ...old, path: prior, duplicate: true };
        }
        const { data, width, height, ext, sha256, row: source } = await original(hunt, row, opts);
        const known = await findExisting(data.length, sha256);
        const exists = !!known || inflight.has(sha256);
        if (!exists) {
          const stem = (a.prefix || 'img-') + String(row.id).padStart(2, '0');
          inflight.set(sha256, saveNew(out.dir, stem, ext, data));
        }
        const file = known || (await inflight.get(sha256));
        const entry = {
          id: row.id,
          path: file,
          duplicate: exists,
          width,
          height,
          bytes: data.length,
          sha256,
          transparent: opts.transparent || undefined,
          url: clean(source.full),
          page: clean(row.page),
          title: row.title,
          context: row.context,
          source: row.engine,
          license: row.license || null,
          author: source.author || undefined,
        };
        s?.previous.set(row.id, entry);
        return entry;
      });
      const saved = entries.filter((e) => e.path),
        errors = entries.filter((e) => e.error);
      const manifest = saved.length
        ? await saveNew(
            out.dir,
            'meta-' + batch,
            'json',
            JSON.stringify(
              {
                query: s?.args.query,
                searchId: a.searchId,
                fetchedAt: new Date(now()).toISOString(),
                files: saved,
                errors,
              },
              null,
              2,
            ),
          )
        : undefined;
      return {
        payload: {
          ok: !!saved.length,
          ...out,
          downloaded: saved.filter((x) => !x.duplicate).length,
          reused: saved.filter((x) => x.duplicate).length,
          files: saved.map((x) => x.path),
          manifest,
          details: saved,
          errors,
        },
      };
    };
    const job = (queues.get(out.dir) || Promise.resolve()).then(work, work);
    queues.set(out.dir, job);
    try {
      return await job;
    } finally {
      if (queues.get(out.dir) === job) queues.delete(out.dir);
    }
  }
  return async (name, args = {}) => {
    reap();
    const validate = validators.get(name);
    if (!validate) throw Error('Unknown tool: ' + name);
    if (!validate(args)) throw Error(ajv.errorsText(validate.errors));
    const blank = Object.keys(args).find((key) =>
      [args[key]].flat().some((v) => typeof v === 'string' && !v.trim()),
    );
    if (blank) throw Error(blank + ' cannot be blank');
    return name === 'image_search' ? search(args) : download(args);
  };
}
