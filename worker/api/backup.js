// /api/backup: a copy of someone's collection and wish list, saved under a code they can type on another phone.
//   GET              → { configured }
//   GET  ?code=XXXX  → { data, updated } (404 if there's no backup under that code)
//   POST { code?, key?, data } → saves → { code, key?, updated } (see onRequestPost)
// Stored in the KV namespace bound as ALERTS (shared with the price alerts) under "bk:<code>", kept for a year after the
// last backup. Whoever has the code can read the backup; only the phone holding its write key can change it.
import { tooMany } from '../_lib/limit.js';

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

// "maple orbit river 42" → "MAPLE-ORBIT-RIVER-42"; null if it doesn't look like a code. New codes are four words and
// four digits (about 7 trillion possibilities); older three-word, two-digit codes still work.
export function normCode(s) {
  const c = String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return /^([A-Z]{2,10}-){3}\d{2}$/.test(c) || /^([A-Z]{2,10}-){4}\d{4}$/.test(c) ? c : null;
}
export function newCode(rand = n => crypto.getRandomValues(new Uint32Array(1))[0] % n) {
  const w = () => WORDS[rand(WORDS.length)].toUpperCase();
  return `${w()}-${w()}-${w()}-${w()}-${String(rand(10000)).padStart(4, '0')}`;
}
// The write key: a long random secret kept only on the phone that made the backup. Reading needs the code; changing a
// backup needs the code and its key, so someone who learns or guesses a code can't wipe it. Stored only as a hash.
export const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
async function hashKey(k) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('cardside-backup:' + k));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const COOLDOWN_MS = 15000;   // one backup at a time per code

export async function onRequestGet({ env, request, limit }) {
  if (!env.ALERTS) return json({ configured: false });
  const raw = new URL(request.url).searchParams.get('code');
  if (raw == null) return json({ configured: true });
  if (limit && !(await limit('WRITE_LIMIT'))) return tooMany();   // also slows down anyone trying codes
  const code = normCode(raw);
  if (!code) return json({ error: 'That doesn’t look like a backup code.' }, 400);
  const rec = await env.ALERTS.get('bk:' + code, 'json');
  return rec ? json({ code, data: rec.data, updated: rec.updated }) : json({ error: 'No backup was found under that code.' }, 404);
}

//   POST { code?, key?, data } → { code, key?, updated }. Updates the backup under `code` when `key` is its write key (or
//   it's an older backup made before keys, which gets one now); otherwise saves a new backup under a new code and key.
//   `key` is in the answer only when a new one was made: the phone keeps it.
export async function onRequestPost({ env, request, limit }) {
  if (!env.ALERTS) return json({ configured: false }, 503);
  if (limit && !(await limit('WRITE_LIMIT'))) return tooMany();
  const text = await request.text();
  if (text.length > MAX_BYTES) return json({ error: 'This backup is too big.' }, 413);
  let b; try { b = JSON.parse(text); } catch (e) { return json({ error: 'bad request' }, 400); }
  const data = b && b.data;
  if (!data || !Array.isArray(data.col)) return json({ error: 'bad request' }, 400);
  let code = normCode(b.code), key = typeof b.key === 'string' && /^[0-9a-f]{32}$/.test(b.key) ? b.key : null, fresh = null;
  const old = code ? await env.ALERTS.get('bk:' + code, 'json') : null;
  const mine = old && (old.keyHash ? key && old.keyHash === await hashKey(key) : true);
  if (mine) {
    if (Date.now() - Date.parse(old.updated || 0) < COOLDOWN_MS) return json({ error: 'Backed up a moment ago. Try again in a few seconds.' }, 429);
    if (!old.keyHash || !key) key = fresh = newKey();   // an older backup without a key: this phone gets one now
  } else {   // a new backup, an expired code, or not this phone's backup: save under a new code
    for (let i = 0; i < 5; i++) { code = newCode(); if (!(await env.ALERTS.get('bk:' + code))) break; }
    key = fresh = newKey();
  }
  const updated = new Date().toISOString();
  await env.ALERTS.put('bk:' + code, JSON.stringify({ data: { col: data.col, wants: Array.isArray(data.wants) ? data.wants : [] }, updated, keyHash: await hashKey(key) }), { expirationTtl: YEAR });
  return json(fresh ? { code, key: fresh, updated } : { code, updated });
}
