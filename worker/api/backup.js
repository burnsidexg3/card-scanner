// /api/backup: a copy of someone's collection and wish list, saved under a code they can type on another phone.
//   GET              → { configured }
//   GET  ?code=XXXX  → { data, updated } (404 if there's no backup under that code)
//   POST { code?, data } → saves (under the given code if it exists, else under a new one) → { code, updated }
// Stored in the KV namespace bound as ALERTS (shared with the price alerts) under "bk:<code>", kept for a year after the
// last backup. The code is the only key: whoever has it can read and update the backup, so it's long enough not to guess.
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const MAX_BYTES = 1500000, YEAR = 365 * 86400;
const WORDS = ('amber anchor apple arrow aspen atlas autumn badge bamboo banner basil beacon berry birch blaze bloom bolt breeze brick brook ' +
  'cactus candle canyon carbon cedar chalk cherry cider cinder citrus clover cobalt comet copper coral cosmo cotton crane crystal dawn delta ' +
  'desert dune echo ember falcon fern fiesta flame flint forest fossil frost galaxy garnet geyser ginger glacier glow granite harbor hazel ' +
  'honey horizon indigo iris island ivory jade jasper jungle juniper kelp kettle kite lagoon lantern lava lemon lilac lime lotus lunar maple ' +
  'marble meadow mesa meteor mint mist moss nectar nimbus north oasis ocean olive onyx opal orbit orchid otter palm pebble pepper pine ' +
  'pixel planet plum polar poppy prairie prism quartz quill radar rain raven reef ridge river robin rocket ruby saffron sage salt sapphire ' +
  'shadow shell sierra silver sky slate snow solar spark spruce storm summit sunset swift tango thunder tide timber topaz torch tulip ' +
  'tundra valley velvet violet volcano walnut willow winter wren zephyr').split(' ');

// "maple orbit river 42" → "MAPLE-ORBIT-RIVER-42"; null if it doesn't look like a code.
export function normCode(s) {
  const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return /^[A-Z]{2,10}-[A-Z]{2,10}-[A-Z]{2,10}-\d{2}$/.test(c) ? c : null;
}
export function newCode(rand = n => crypto.getRandomValues(new Uint32Array(1))[0] % n) {
  const w = () => WORDS[rand(WORDS.length)].toUpperCase();
  return `${w()}-${w()}-${w()}-${String(rand(100)).padStart(2, '0')}`;
}

export async function onRequestGet({ env, request }) {
  if (!env.ALERTS) return json({ configured: false });
  const raw = new URL(request.url).searchParams.get('code');
  if (raw == null) return json({ configured: true });
  const code = normCode(raw);
  if (!code) return json({ error: 'That doesn’t look like a backup code.' }, 400);
  const rec = await env.ALERTS.get('bk:' + code, 'json');
  return rec ? json({ code, data: rec.data, updated: rec.updated }) : json({ error: 'No backup was found under that code.' }, 404);
}

export async function onRequestPost({ env, request }) {
  if (!env.ALERTS) return json({ configured: false }, 503);
  const text = await request.text();
  if (text.length > MAX_BYTES) return json({ error: 'This backup is too big.' }, 413);
  let b; try { b = JSON.parse(text); } catch (e) { return json({ error: 'bad request' }, 400); }
  const data = b && b.data;
  if (!data || !Array.isArray(data.col)) return json({ error: 'bad request' }, 400);
  let code = normCode(b.code);
  if (!code || !(await env.ALERTS.get('bk:' + code))) {   // a new backup, or an old code that has expired
    for (let i = 0; i < 5; i++) { code = newCode(); if (!(await env.ALERTS.get('bk:' + code))) break; }
  }
  const updated = new Date().toISOString();
  await env.ALERTS.put('bk:' + code, JSON.stringify({ data: { col: data.col, wants: Array.isArray(data.wants) ? data.wants : [] }, updated }), { expirationTtl: YEAR });
  return json({ code, updated });
}
