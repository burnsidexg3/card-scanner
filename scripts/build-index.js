'use strict';
/* Builds the artwork index the camera uses to recognise a card by its picture:
     data/art/meta.json   { v, dim, updated, cards: [[id, name, number, setId], ...] }
     data/art/index.bin   one ART_DIM-byte "look" vector per card, in the same order
   It downloads every card's small picture (about 1 GB in all), so it is meant for GitHub Actions, not a laptop.
   Cards already in the previous index are kept, so later runs only download new cards.
   Needs:  npm i sharp
   Run:    node scripts/build-index.js [--limit N]   (limit: only index N cards, for trying it out) */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sharp = require('sharp');
const A = require('../app.js');
const PTCG = 'https://api.pokemontcg.io/v2';
const OUT = path.join(__dirname, '..', 'data', 'art');
const limitArg = process.argv.indexOf('--limit'), LIMIT = limitArg > 0 ? +process.argv[limitArg + 1] : 0;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 6, bin = false) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
      const r = await fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(t));
      if (r.ok) return bin ? Buffer.from(await r.arrayBuffer()) : r.json();
      err = new Error('HTTP ' + r.status);
      if (r.status === 404) break;
    } catch (e) { err = e; }
    await sleep(Math.min(20000, 1500 * (i + 1)));
  }
  throw err;
}

async function describeUrl(urls) {
  for (const u of urls) {
    try {
      const buf = await get(u, 3, true);
      const raw = await sharp(buf).resize(A.ART_W, A.ART_H, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
      return A.describeCard(raw);
    } catch (e) { /* try the next host */ }
  }
  return null;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  // everything we already have
  const old = new Map();
  try {
    const m = JSON.parse(fs.readFileSync(path.join(OUT, 'meta.json'), 'utf8')), bin = fs.readFileSync(path.join(OUT, 'index.bin'));
    if (m.dim === A.ART_DIM && bin.length === m.cards.length * A.ART_DIM) m.cards.forEach((c, i) => old.set(c[0], { c, v: new Int8Array(bin.buffer, bin.byteOffset + i * A.ART_DIM, A.ART_DIM).slice() }));
  } catch (e) {}
  console.log('previous index:', old.size, 'cards');

  // every card id (pokemontcg.io): small pages, it fails at random
  const cards = [];
  let bad = 0;
  for (let page = 1; bad < 4; page++) {
    let d;
    try { d = ((await get(`${PTCG}/cards?page=${page}&pageSize=100&select=id,name,number,set`, 12)) || {}).data || []; bad = 0; }
    catch (e) { console.log('page', page, 'failed, skipping:', e.message); bad++; continue; }   // a later run fills any gap
    for (const c of d) cards.push([c.id, c.name, c.number, c.set && c.set.id]);
    if (!d.length || (LIMIT && cards.length >= LIMIT)) break;
    if (page % 20 === 0) console.log('listed', cards.length);
  }
  if (LIMIT) cards.length = Math.min(cards.length, LIMIT);
  console.log('cards listed:', cards.length);

  const result = new Array(cards.length), todo = [];
  cards.forEach((c, i) => { const o = old.get(c[0]); if (o) result[i] = o.v; else todo.push(i); });
  console.log('to download:', todo.length);
  let next = 0, done = 0;
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (next < todo.length) {
      const i = todo[next++], id = cards[i][0];
      result[i] = await describeUrl([`https://images.scrydex.com/pokemon/${id}/small`, `https://images.pokemontcg.io/${cards[i][3]}/${cards[i][2]}.png`]);
      if (++done % 500 === 0) console.log(`${done}/${todo.length}`);
    }
  }));

  const keep = cards.map((c, i) => i).filter(i => result[i]);
  const bin = Buffer.alloc(keep.length * A.ART_DIM);
  keep.forEach((i, k) => bin.set(result[i], k * A.ART_DIM));
  const v = crypto.createHash('sha1').update(bin).digest('hex').slice(0, 10);
  const meta = { v, dim: A.ART_DIM, updated: new Date().toISOString(), cards: keep.map(i => cards[i]) };
  if (keep.length < Math.max(old.size * 0.9, 5000) && !LIMIT) { console.error(`Only ${keep.length}/${cards.length} cards could be indexed; keeping the previous index.`); process.exit(1); }
  fs.writeFileSync(path.join(OUT, 'index.bin'), bin);
  fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta));
  console.log(`Done. ${keep.length} cards indexed (${(bin.length / 1e6).toFixed(1)} MB), skipped ${cards.length - keep.length}.`);
})().catch(e => { console.error(e); process.exit(1); });
