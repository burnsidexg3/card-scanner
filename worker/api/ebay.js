// /api/ebay?q=<search>&num=<card number>&graded=1 → { configured, count, from, currency, items: [{ title, price, image, url }] }
// Answers are cached at Cloudflare's edge for an hour, so one search serves everyone looking at that card.
import { searchEbay } from '../_lib/ebay.mjs';
import { tooMany } from '../_lib/limit.js';

const json = (obj, maxAge = 3600) => new Response(JSON.stringify(obj), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${maxAge}` } });

export async function onRequestGet(ctx) {
  const { env, request } = ctx;
  if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return json({ configured: false }, 86400);
  const u = new URL(request.url), q = (u.searchParams.get('q') || '').slice(0, 120).trim();
  if (q.length < 2) return json({ configured: true, count: 0, items: [] });
  const key = new Request(`https://cache.cardside.app/ebay?q=${encodeURIComponent(q)}&num=${encodeURIComponent(u.searchParams.get('num') || '')}&g=${u.searchParams.get('graded') ? 1 : 0}`);
  const cache = caches.default, hit = await cache.match(key);
  if (hit) return hit;
  if (ctx.limit && !(await ctx.limit('EBAY_LIMIT'))) return tooMany();
  try {
    const out = await searchEbay(env, q, { num: u.searchParams.get('num') || '', graded: !!u.searchParams.get('graded') });
    const res = json({ configured: true, ...out });
    ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  } catch (e) {
    return json({ configured: true, error: 'eBay didn’t answer', count: 0, items: [] }, 60);
  }
}
