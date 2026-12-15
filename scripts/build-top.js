'use strict';
/* Builds the "top cards in a set" snapshot that the app loads instantly:
     data/sets.json          list of sets
     data/top/<setId>.json   the most valuable cards in that set, for US (TCGplayer) and EU (Cardmarket)
   Source: pokemontcg.io (free). It is slow and fails at random, so every call retries.
   Run:  node scripts/build-top.js            (all sets)
         node scripts/build-top.js sv3pt5 base1   (only these sets) */
const fs = require('fs'), path = require('path');
const A = require('../app.js');
const PTCG = 'https://api.pokemontcg.io/v2';
const OUT = path.join(__dirname, '..', 'data');
const KEEP = 12;   // cards kept per region

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 6) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 60000);
      const r = await fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(t));
      if (r.ok) return r.json();
      err = new Error('HTTP ' + r.status);
    } catch (e) { err = e; }
    await sleep(2000 * (i + 1));
  }
  throw err;
}

async function setCards(id) {
  const out = [];
  for (let page = 1; page <= 4; page++) {
    const q = encodeURIComponent('set.id:' + id);
    const r = await get(`${PTCG}/cards?q=${q}&page=${page}&pageSize=250&select=id,name,number,rarity,artist,set,images,tcgplayer,cardmarket`);
    const d = (r && r.data) || [];
    out.push(...d.map(A.fromPtcg));
    if (d.length < 250) break;
  }
  return out;
}

// pokemontcg.io is slow to publish prices for brand-new sets; TCGdex usually has them. For a set with no prices there,
// find the matching TCGdex set and read each card (a few hundred small requests, fine for a daily build).
const TCGDEX = 'https://api.tcgdex.net/v2/en';
const ALIAS = { me55: '30th', me55c: '30th-c' };
const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
let tsetsP = null;
async function tcgdexSetFor(st) {
  tsetsP = tsetsP || get(`${TCGDEX}/sets`);
  const list = await tsetsP;
  const idGuess = (/^me(\d)(pt5)?$/.exec(st.id) || []).slice(1);
  const guess = idGuess[0] ? `me0${idGuess[0]}${idGuess[1] ? '.5' : ''}` : '';
  return list.find(t => t.id === ALIAS[st.id]) || list.find(t => t.id === guess) || list.find(t => norm(t.name) === norm(st.name)) || null;
}
async function tcgdexCards(st) {
  const t = await tcgdexSetFor(st);
  if (!t) return [];
  const set = await get(`${TCGDEX}/sets/${encodeURIComponent(t.id)}`);
  const ids = (set.cards || []).map(c => c.id), out = [];
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try { const c = await get(`${TCGDEX}/cards/${encodeURIComponent(id)}`, 4); if (c) out.push(A.fromTcgdex(c, 'en')); } catch (e) {}
    }
  }));
  return out;
}

(async () => {
  fs.mkdirSync(path.join(OUT, 'top'), { recursive: true });
  const r = await get(`${PTCG}/sets?orderBy=-releaseDate&pageSize=250&select=id,name,series,releaseDate,printedTotal,total,images`);
  let sets = r.data.map(s => ({ id: s.id, name: s.name, series: s.series || 'Other', releaseDate: s.releaseDate || '', total: s.printedTotal || s.total || 0, symbol: (s.images && s.images.symbol) || '' }));
  const only = process.argv.slice(2);
  const todo = only.length ? sets.filter(s => only.includes(s.id)) : sets;
  const failed = [];
  let next = 0, done = 0;
  async function worker() {
    while (next < todo.length) {
      const st = todo[next++];
      try {
        let cards = await setCards(st.id);
        if (!A.topCards(cards, 'us', 1).length && !A.topCards(cards, 'eu', 1).length) {
          const alt = await tcgdexCards(st).catch(() => []);
          if (A.topCards(alt, 'us', 1).length || A.topCards(alt, 'eu', 1).length) { cards = alt; console.log('  prices for', st.id, 'came from TCGdex'); }
        }
        const us = A.topCards(cards, 'us', KEEP), eu = A.topCards(cards, 'eu', KEEP);
        for (const x of [...us, ...eu]) {
          const c = x.card;
          if (c.image || c.thumb) continue;
          const num = String(c.number || '').replace(/^0+(?=\d)/, '');
          if (!num) continue;
          // Scrydex (what pokemontcg.io's own API points to) first, then pokemontcg.io's image host.
          const tries = [[`https://images.scrydex.com/pokemon/${st.id}-${num}/small`, `https://images.scrydex.com/pokemon/${st.id}-${num}/large`],
                         [`https://images.pokemontcg.io/${st.id}/${num}.png`, `https://images.pokemontcg.io/${st.id}/${num}_hires.png`]];
          for (const [thumb, image] of tries) {
            try { const r = await fetch(thumb, { method: 'HEAD' }); if (r.ok) { c.thumb = thumb; c.image = image; break; } } catch (e) {}
          }
        }
        const keep = [], idx = new Map();
        const add = x => { if (!idx.has(x.card.refs[0].id)) { idx.set(x.card.refs[0].id, keep.length); keep.push(x.card); } return idx.get(x.card.refs[0].id); };
        const file = { id: st.id, name: st.name, updated: new Date().toISOString(), count: cards.length, us: us.map(add), eu: eu.map(add), cards: keep };
        fs.writeFileSync(path.join(OUT, 'top', st.id + '.json'), JSON.stringify(file));
      } catch (e) { failed.push(st.id); console.log('FAILED', st.id, e.message); }
      console.log(`${++done}/${todo.length} ${st.id}`);
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  // Only list sets that have priced cards, so the drop-down never offers an empty one (brand-new sets have no prices yet).
  sets = sets.filter(s => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'top', s.id + '.json'), 'utf8')).cards.length > 0; } catch (e) { return false; } });
  fs.writeFileSync(path.join(OUT, 'sets.json'), JSON.stringify({ updated: new Date().toISOString(), sets }));
  console.log(`Done. ${sets.length} sets listed.${failed.length ? ' Failed: ' + failed.join(', ') : ''}`);
  if (failed.length && !only.length && failed.length > todo.length / 4) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
