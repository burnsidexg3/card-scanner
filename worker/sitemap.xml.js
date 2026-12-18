// /sitemap.xml: the pages search engines should know about: home, every set, and every English card in the artwork index
// (data/art/meta.json keeps each card's TCGdex id in column 5), plus the cards in the daily top-cards snapshot.
import { SITE, asset } from './_lib/site.js';

export async function onRequestGet(ctx) {
  const [sets, meta] = await Promise.all([asset(ctx, '/data/sets.json'), asset(ctx, '/data/art/meta.json')]);
  const urls = new Set([SITE + '/', SITE + '/sets']);
  for (const st of (sets && sets.sets) || []) urls.add(`${SITE}/sets/${encodeURIComponent(st.id)}`);
  for (const c of (meta && meta.cards) || []) if (c[4]) urls.add(`${SITE}/cards/${encodeURIComponent(c[4])}`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...urls].slice(0, 49000).map(u => `<url><loc>${u.replace(/&/g, '&amp;')}</loc></url>`).join('\n')}\n</urlset>\n`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600, s-maxage=86400' } });
}
