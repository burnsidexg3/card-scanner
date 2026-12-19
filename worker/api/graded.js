// /api/graded?q=<card name and number>&num=<number> → { configured, grades: [{ label: 'PSA 10', from, count, url, currency }] }
// Graded copies of a card for sale on eBay, cheapest per grade. Cached at Cloudflare's edge for 6 hours.
import { searchGraded } from '../_lib/ebay.mjs';
import { tooMany } from '../_lib/limit.js';

const json = (obj, maxAge = 21600) => new Response(JSON.stringify(obj), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${maxAge}` } });

export async function onRequestGet(ctx) {
  const { env, request } = ctx;
  if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return json({ configured: false }, 86400);
  const u = new URL(request.url), q = (u.searchParams.get('q') || '').slice(0, 120).trim(), num = u.searchParams.get('num') || '';
  if (q.length < 2) return json({ configured: true, grades: [] });
  const key = new Request(`https://cache.cardside.app/graded?q=${encodeURIComponent(q)}&num=${encodeURIComponent(num)}`);
  const hit = await caches.default.match(key);
  if (hit) return hit;
  if (ctx.limit && !(await ctx.limit('EBAY_LIMIT'))) return tooMany();
  try {
    const res = json({ configured: true, grades: await searchGraded(env, q, { num }) });
    ctx.waitUntil(caches.default.put(key, res.clone()));
    return res;
  } catch (e) { return json({ configured: true, error: 'eBay didn’t answer', grades: [] }, 60); }
}
