// POST /api/alerts/test (Authorization: Bearer <ALERTS_RUN_TOKEN>): send a test alert to every phone that has alerts on,
// to check notifications reach them. Phones whose subscription is gone are forgotten. → { checked, sent, gone, next }
import { sendPush } from '../../_lib/push.mjs';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function onRequestPost({ env, request }) {
  if (!env.ALERTS || !env.ALERTS_RUN_TOKEN || !env.VAPID_PRIVATE_KEY) return json({ configured: false }, 503);
  if ((request.headers.get('Authorization') || '') !== 'Bearer ' + env.ALERTS_RUN_TOKEN) return json({ error: 'not allowed' }, 401);
  const cursor = new URL(request.url).searchParams.get('cursor') || undefined;
  const page = await env.ALERTS.list({ prefix: 'sub:', limit: 20, cursor });
  let sent = 0, gone = 0;
  for (const { name: key } of page.keys) {
    const rec = await env.ALERTS.get(key, 'json');
    if (!rec || !rec.endpoint) continue;
    const h = key.slice(4);
    await env.ALERTS.put('msg:' + h, JSON.stringify({ title: 'Test alert from Cardside', body: `Price-drop alerts work on this phone. You're watching ${rec.items ? rec.items.length : 0} ${rec.items && rec.items.length === 1 ? 'card' : 'cards'}.`, url: '/?view=wishlist' }), { expirationTtl: 86400 });
    const res = await sendPush(rec.endpoint, env).catch(() => 'error');
    if (res === 'ok') sent++;
    else if (res === 'gone') { gone++; await Promise.all([env.ALERTS.delete(key), env.ALERTS.delete('msg:' + h)]); }
  }
  return json({ checked: page.keys.length, sent, gone, next: page.list_complete ? null : page.cursor });
}
