// Web Push for price-drop alerts, without a payload: the push only wakes the phone, and the service worker then fetches the
// message from /api/alerts/msg. That needs just a VAPID signature (RFC 8292), no message encryption.
// Keys (Cloudflare Pages settings): VAPID_PUBLIC_KEY (base64url, 65-byte uncompressed P-256 point), VAPID_PRIVATE_KEY (base64url, 32 bytes).

export const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
export async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// "vapid t=<signed JWT>, k=<public key>" for one push service (the JWT's audience is the endpoint's origin).
export async function vapidAuth(endpoint, env, now = Date.now()) {
  const pub = unb64url(env.VAPID_PUBLIC_KEY);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC_KEY must be an uncompressed P-256 key');
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: env.VAPID_PRIVATE_KEY, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = o => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://cardside.app' })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));   // r||s, as JWS wants
  return `vapid t=${unsigned}.${b64url(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

// Send an empty push. Returns 'ok', 'gone' (the subscription no longer exists: forget it) or 'error'.
export async function sendPush(endpoint, env, f = fetch) {
  const r = await f(endpoint, { method: 'POST', headers: { Authorization: await vapidAuth(endpoint, env), TTL: '86400', Urgency: 'normal', 'Content-Length': '0' } });
  if (r.status === 404 || r.status === 410) return 'gone';
  return r.ok ? 'ok' : 'error';
}

// Which wish-list cards dropped enough to tell someone: at least 10% and 50 cents below the price at the last alert (or when added).
// items: [{ id, name, base, last, cur }]; prices: Map id -> { price, cur }. Returns [{ item, price }].
export function priceDrops(items, prices) {
  const out = [];
  for (const it of items || []) {
    const p = prices.get(it.id), ref = it.last ?? it.base;
    if (!p || typeof p.price !== 'number' || typeof ref !== 'number' || p.cur !== it.cur) continue;
    if (p.price <= ref * 0.9 && ref - p.price >= 0.5) out.push({ item: it, price: p.price });
  }
  return out;
}

export function dropMessage(drops) {
  const fmt = (n, cur) => n.toLocaleString('en-US', { style: 'currency', currency: cur || 'USD' });
  if (drops.length === 1) {
    const { item, price } = drops[0];
    return { title: `Price drop: ${item.name}`, body: `Now ${fmt(price, item.cur)} (was ${fmt(item.last ?? item.base, item.cur)}). Tap to see your wish list.`, url: '/?view=wishlist' };
  }
  return { title: `${drops.length} cards on your wish list got cheaper`, body: drops.slice(0, 4).map(d => `${d.item.name} ${fmt(d.price, d.item.cur)}`).join(' · '), url: '/?view=wishlist' };
}
