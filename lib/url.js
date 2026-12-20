export function urlKey(link) {
  try {
    const u = new URL(link);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return '';
    u.hash = '';
    for (const key of [...u.searchParams.keys()])
      if (/^(utm_.+|fbclid|gclid)$/i.test(key)) u.searchParams.delete(key);
    return u.href.replace(/^https?:/, '');
  } catch {
    return '';
  }
}
