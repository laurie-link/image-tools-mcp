import { extract, scopeFor, relevance, branding } from './articles.js';
import { publicUrl, readPublic } from './public-web.js';
import { rank, urlKey } from './rank.js';
import { pool } from './media.js';

export function collectFactory(hunt, cache, now, ttl, read = readPublic) {
  return async (a) => {
    const scope = scopeFor(a);
    const q = a.query?.trim() || '';
    if (!q && !(scope === 'pages' && a.urls)) throw Error('Provide query, article urls or searchId');
    if (scope === 'images' && a.urls) throw Error('Use pages or hybrid with urls');
    const render = a.render || 'static';
    if (render !== 'static' && !a.urls) throw Error('Browser rendering requires explicit article urls');
    let cached = true;
    function memo(key, build) {
      const found = cache.get(key);
      if (found && !a.refresh) return found.job;
      cached = false;
      const job = Promise.resolve().then(build);
      const entry = { job, expires: now() + ttl };
      cache.set(key, entry);
      if (cache.size > 48) cache.delete(cache.keys().next().value);
      function drop() {
        if (cache.get(key) === entry) cache.delete(key);
      }
      job.then((r) => {
        if (!r.results.length) drop();
      }, drop);
      return job;
    }
    const engine = a.engine || 'auto',
      selected = a.sources?.length ? a.sources : undefined;
    const needEngine = scope !== 'pages' || !a.urls;
    const search = needEngine
      ? memo(JSON.stringify(['images', q, engine, selected, a.noAI !== false]), () =>
          hunt.searchAll(q, {
            engine,
            sources: selected,
            limit: 72,
            allResults: true,
            noAI: a.noAI !== false,
            sourceTimeout: 12000,
          }),
        ).catch((e) => ({ results: [], total: 0, errors: [{ stage: 'images', error: e.message }] }))
      : Promise.resolve({ results: [], total: 0 });
    const articles = async (urls) => {
      const unique = new Map();
      for (const href of urls) {
        const url = publicUrl(href);
        if (!url) {
          if (a.urls) throw Error('Article urls must be public HTTP(S) pages without credentials');
          continue;
        }
        const host = new URL(url).hostname;
        if (
          a.excludedDomains?.some((d) => host === d.toLowerCase() || host.endsWith('.' + d.toLowerCase()))
        )
          continue;
        unique.set(urlKey(url), url);
        if (unique.size >= (a.maxPages || (a.urls ? 10 : 4))) break;
      }
      const input = [...unique.values()].map((url, i) => ({ url, id: i + 1 }));
      const pages = await pool(input, render === 'static' ? 4 : 2, async ({ url, id }) => {
        const key = JSON.stringify(['page', url, render, branding(q), a.imageType === 'icon']);
        const record = await memo(key, async () => {
          const res = await read(url, { kind: 'page', timeout: 10000 });
          let results = extract(res.bytes, res.url, a),
            rendered = false;
          if (
            render === 'browser' ||
            (render === 'auto' && !results.some((r) => r.context.origin !== 'json-ld'))
          ) {
            const { renderPage } = await import('./render.js');
            const html = await renderPage(res, read);
            const dynamic = extract(html, res.url, a);
            results = [...dynamic, ...results];
            rendered = true;
          }
          return { results, rendered, url: res.url };
        });
        const seen = new Set();
        const results = record.results
          .slice()
          .sort((x, y) => relevance(y.context, a) - relevance(x.context, a))
          .filter((x) => {
            const key = urlKey(x.full);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .slice(0, 50)
          .map((r) => ({ ...r, pageIndex: id }));
        return { results, id, page: record.url, rendered: record.rendered };
      });
      return pages;
    };
    const explicit = a.urls ? articles(a.urls) : null;
    const discover = async () => {
      const found = await search;
      const ranked = rank(found.results, {
        query: q,
        preferredDomains: a.preferredDomains,
        excludedDomains: a.excludedDomains,
        noWatermark: a.noWatermark,
        noAI: false,
      });
      const domains = new Set();
      return articles(
        ranked
          .map((r) => publicUrl(r.page))
          .filter((url) => {
            if (!url || /\.(png|jpe?g|gif|webp|pdf|mp4)($|\?)/i.test(url)) return false;
            const domain = new URL(url).hostname;
            if (domains.has(domain)) return false;
            domains.add(domain);
            return true;
          }),
      );
    };
    const [found, pages] = await Promise.all([search, scope === 'images' ? [] : explicit || discover()]);
    const results = [...pages.flatMap((p) => p.results || []), ...(scope === 'pages' ? [] : found.results)];
    const errors = [
      ...(found.errors || []),
      ...pages.filter((p) => p.error).map((p) => ({ stage: 'page ' + p.id, error: p.error })),
    ];
    const sources = [...(found.sources || []), ...(pages.length ? ['pages'] : [])];
    const summary = pages.map((p) => ({
      id: p.id,
      page: p.page,
      images: p.results?.length || 0,
      rendered: p.rendered,
    }));
    return {
      cached,
      scope,
      results,
      summary,
      sources,
      errors,
      total:
        (scope === 'pages' ? 0 : (found.total ?? found.results.length)) +
        pages.reduce((n, p) => n + (p.results?.length || 0), 0),
    };
  };
}
