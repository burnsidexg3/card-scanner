'use strict';
/* Builds the artwork index the camera uses to recognise a card by its picture:
     data/art/meta.json   { v, dim, updated, cards: [[id, name, number, setId, tcgdexId], ...] }
                          id: the pokemontcg.io id, or "tcgdex:<id>" for a card added from TCGdex (sets pokemontcg.io lacks,
                          and every new set once pokemontcg.io shuts down on 1 March 2027). tcgdexId: the same card on TCGdex
                          ('' if it couldn't be matched), so the app can fetch a picture match directly.
     data/art/index.bin   one ART_DIM-byte "look" vector per card, in the same order
   It downloads every card's small picture (about 1 GB in all), so it is meant for GitHub Actions, not a laptop.
   Cards already in the previous index are kept, so later runs only download new cards.
   Needs:  npm i sharp
   Run:    node scripts/build-index.js [--limit N]   (limit: only index N cards, for trying it out) */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sharp = require('sharp');
const A = require('../app.js');
const PTCG = 'https://api.pokemontcg.io/v2', PTCG_END = Date.UTC(2027, 2, 1);
const TCGDEX = 'https://api.tcgdex.net/v2/en';
const { ptcgIdsFor, normName } = require('./set-ids.js');
const DRY = !!process.env.DRY;   // DRY=1: list and match only, download and write nothing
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
  for (let page = 1; bad < 4 && Date.now() < PTCG_END && !process.env.NO_PTCG; page++) {
    let d;
    try { d = ((await get(`${PTCG}/cards?page=${page}&pageSize=100&select=id,name,number,set`, 12)) || {}).data || []; bad = 0; }
    catch (e) { console.log('page', page, 'failed, skipping:', e.message); bad++; continue; }   // a later run fills any gap
    for (const c of d) cards.push([c.id, c.name, c.number, c.set && c.set.id]);
    if (!d.length || (LIMIT && cards.length >= LIMIT)) break;
    if (page % 20 === 0) console.log('listed', cards.length);
  }
  console.log('listed on pokemontcg.io:', cards.length);
  // Cards already indexed stay, even when pokemontcg.io didn't list them (it fails at random, and is gone after March 2027).
  const listed = new Set(cards.map(c => c[0]));
  for (const { c } of old.values()) if (!listed.has(c[0])) cards.push(c.slice(0, 4));

  // TCGdex: match every indexed card to its TCGdex id, and add the cards of any set the index doesn't have yet.
  const tsets = await get(`${TCGDEX}/sets`);
  const bySet = new Map();
  cards.forEach(c => { if (!bySet.has(c[3])) bySet.set(c[3], []); bySet.get(c[3]).push(c); });
  const tdImg = new Map(), added = [];
  let ti = 0, matched = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (ti < tsets.length) {
      const t = tsets[ti++];
      let d; try { d = await get(`${TCGDEX}/sets/${encodeURIComponent(t.id)}`); } catch (e) { console.log('TCGdex set', t.id, 'failed:', e.message); continue; }
      if (d.serie && d.serie.id === 'tcgp') continue;   // TCG Pocket (the phone game) has no physical cards
      const tcards = d.cards || [];
      const mine = ptcgIdsFor(d).filter(id => bySet.has(id));
      if (mine.length) {
        // same set: match by number, then by a name that is unique in the set (numbering differs in a few sets)
        const byNum = new Map(), byName = new Map();
        for (const x of tcards) { byNum.set(A.bareNumber(String(x.localId).toUpperCase()), x); const n = normName(x.name); byName.set(n, byName.has(n) ? null : x); }
        for (const id of mine) for (const c of bySet.get(id)) {
          if (c[0].startsWith('tcgdex:')) { c[4] = c[0].slice(7); continue; }
          const x = byNum.get(A.bareNumber(String(c[2]).toUpperCase()));
          const hit = x && normName(x.name) === normName(c[1]) ? x : byName.get(normName(c[1]));
          if (hit) { c[4] = hit.id; matched++; }
        }
      } else {
        for (const x of tcards) if (x.image) { const c = ['tcgdex:' + x.id, x.name, x.localId, t.id, x.id]; added.push(c); tdImg.set(c[0], x.image); }
        if (tcards.some(x => x.image)) console.log('adding from TCGdex:', t.id, d.name, tcards.filter(x => x.image).length, 'cards');
      }
    }
  }));
  for (const c of added) tdImg.has(c[0]) && cards.push(c);
  for (const c of cards) if (c.length < 5) c[4] = '';
  console.log(`matched to TCGdex: ${matched}/${cards.length - added.length}; added from TCGdex: ${added.length}`);
  if (DRY) {
    const un = new Map(); for (const c of cards) if (!c[4]) un.set(c[3], (un.get(c[3]) || 0) + 1);
    console.log('unmatched by set:', JSON.stringify([...un].sort((a, b) => b[1] - a[1]).slice(0, 40)));
    return;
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
      result[i] = await describeUrl(tdImg.has(id) ? [`${tdImg.get(id)}/low.png`, `${tdImg.get(id)}/low.webp`]
        : [`https://images.scrydex.com/pokemon/${id}/small`, `https://images.pokemontcg.io/${cards[i][3]}/${cards[i][2]}.png`]);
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
