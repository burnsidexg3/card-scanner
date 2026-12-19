// /api/alerts: price-drop alerts for the wish list.
//   GET    → { configured, key }  (the VAPID public key the phone subscribes with)
//   POST   { sub, items, region } → saves this phone's push address and its wish list (replaces what was there)
//   DELETE { endpoint }           → forgets this phone
// Stored in the KV namespace bound as ALERTS, under "sub:<sha256 of the push endpoint>". Nothing else about the person is kept.
import { sha256hex } from '../../_lib/push.mjs';
import { tooMany } from '../../_lib/limit.js';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const configured = env => !!(env.ALERTS && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
// Push services use https; DEV_PUSH (local testing only) also allows a local fake one.
const okEndpoint = (e, env) => typeof e === 'string' && e.length < 1000 && (/^https:\/\//.test(e) || (env.DEV_PUSH && /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(e)));
const num = n => typeof n === 'number' && isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;

export async function onRequestGet({ env }) {
  return json(configured(env) ? { configured: true, key: env.VAPID_PUBLIC_KEY } : { configured: false });
}

export async function onRequestPost({ env, request, limit }) {
  if (!configured(env)) return json({ configured: false }, 503);
  if (limit && !(await limit('WRITE_LIMIT'))) return tooMany();
  let b; try { b = await request.json(); } catch (e) { return json({ error: 'bad request' }, 400); }
  const sub = b && b.sub;
  if (!sub || !okEndpoint(sub.endpoint, env) || !sub.keys) return json({ error: 'bad subscription' }, 400);
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200)
    .filter(x => x && typeof x.id === 'string' && /^[A-Za-z0-9.\-]{1,60}$/.test(x.id))
    .map(x => ({ id: x.id, name: String(x.name || '').slice(0, 80), base: num(x.base), last: num(x.last), cur: x.cur === 'EUR' ? 'EUR' : 'USD', variant: typeof x.variant === 'string' ? x.variant.slice(0, 60) : null }));
  const key = 'sub:' + await sha256hex(sub.endpoint);
  const old = await env.ALERTS.get(key, 'json');
  // keep the price each card was last alerted at, so the same drop isn't announced twice
  for (const it of items) { const o = old && (old.items || []).find(x => x.id === it.id); if (o && o.last != null && it.last == null) it.last = o.last; }
  await env.ALERTS.put(key, JSON.stringify({ endpoint: sub.endpoint, region: b.region === 'eu' ? 'eu' : 'us', items, updated: Date.now() }));
  return json({ ok: true, count: items.length });
}

export async function onRequestDelete({ env, request, limit }) {
  if (!configured(env)) return json({ configured: false }, 503);
  if (limit && !(await limit('WRITE_LIMIT'))) return tooMany();
  let b; try { b = await request.json(); } catch (e) { return json({ error: 'bad request' }, 400); }
  if (!b || typeof b.endpoint !== 'string') return json({ error: 'bad request' }, 400);
  const h = await sha256hex(b.endpoint);
  await Promise.all([env.ALERTS.delete('sub:' + h), env.ALERTS.delete('msg:' + h)]);
  return json({ ok: true });
}
