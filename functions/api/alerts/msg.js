// /api/alerts/msg?k=<sha256 of the push endpoint>: the latest alert for that phone, fetched by the service worker when a push arrives.
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function onRequestGet({ env, request }) {
  const k = new URL(request.url).searchParams.get('k') || '';
  if (!env.ALERTS || !/^[0-9a-f]{64}$/.test(k)) return json({}, 404);
  const m = await env.ALERTS.get('msg:' + k, 'json');
  return m ? json(m) : json({}, 404);
}
