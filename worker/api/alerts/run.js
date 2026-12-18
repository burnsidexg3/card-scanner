// POST /api/alerts/run?cursor=… (Authorization: Bearer <ALERTS_RUN_TOKEN>): check a batch of phones' wish lists against today's
// prices and send an alert where a card got cheaper. Called once a day by the "Price alerts" GitHub Action, which keeps
// calling with the returned cursor until it is null. Batches stay small: a Pages Function may only make 50 outside requests.
import { A, tcgdex } from '../../_lib/site.js';
import { sendPush, priceDrops, dropMessage } from '../../_lib/push.mjs';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const SUBS_PER_CALL = 6, CARD_FETCHES_PER_CALL = 30;

// Today's price for a wish-list card, in the currency it was added in (USD: TCGplayer, EUR: Cardmarket).
function priceOf(card, it) {
  if (it.cur === 'EUR') { const v = A.cmList(card).filter(x => x.trend || x.avg)[0]; return v ? { price: v.trend || v.avg, cur: 'EUR' } : null; }
  const vars = (card.tcg && card.tcg.variants) || [], v = vars.find(x => x.key === it.variant) || vars[0];
  return v ? { price: v.best, cur: 'USD' } : null;
}

export async function onRequestPost({ env, request }) {
  if (!env.ALERTS || !env.ALERTS_RUN_TOKEN || !env.VAPID_PRIVATE_KEY) return json({ configured: false }, 503);
  if ((request.headers.get('Authorization') || '') !== 'Bearer ' + env.ALERTS_RUN_TOKEN) return json({ error: 'not allowed' }, 401);
  const cursor = new URL(request.url).searchParams.get('cursor') || undefined;
  const page = await env.ALERTS.list({ prefix: 'sub:', limit: SUBS_PER_CALL, cursor });
  const cards = new Map();   // TCGdex id -> card, shared by everyone in this batch
  let fetches = 0, sent = 0, gone = 0;
  for (const { name: key } of page.keys) {
    const rec = await env.ALERTS.get(key, 'json');
    if (!rec || !rec.items || !rec.items.length) continue;
    const prices = new Map();
    for (const it of rec.items) {
      if (!cards.has(it.id)) {
        if (fetches >= CARD_FETCHES_PER_CALL) break;
        fetches++;
        try { const raw = await tcgdex(`/cards/${encodeURIComponent(it.id)}`); cards.set(it.id, raw ? A.fromTcgdex(raw, 'en') : null); } catch (e) { cards.set(it.id, null); }
      }
      const c = cards.get(it.id), p = c && priceOf(c, it);
      if (p) prices.set(it.id, p);
    }
    const drops = priceDrops(rec.items, prices);
    if (!drops.length) continue;
    const h = key.slice(4);
    await env.ALERTS.put('msg:' + h, JSON.stringify(dropMessage(drops)), { expirationTtl: 3 * 86400 });
    const res = await sendPush(rec.endpoint, env).catch(() => 'error');
    if (res === 'gone') { gone++; await Promise.all([env.ALERTS.delete(key), env.ALERTS.delete('msg:' + h)]); continue; }
    if (res === 'ok') {
      sent++;
      for (const d of drops) d.item.last = d.price;   // don't announce the same drop again tomorrow
      await env.ALERTS.put(key, JSON.stringify(rec));
    }
  }
  return json({ next: page.list_complete ? null : page.cursor, checked: page.keys.length, sent, gone });
}

