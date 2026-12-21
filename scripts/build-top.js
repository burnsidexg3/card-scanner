'use strict';
/* Builds the "top cards in a set" snapshot that the app loads instantly:
     data/sets.json          list of sets (only those with prices)
     data/top/<setId>.json   the most valuable cards in that set, for US (TCGplayer) and EU (Cardmarket)
     data/hist/<setId>.json  price history: today's price for every card is added to it (see histAdd in app.js)
   Source: TCGdex (free, prices updated daily). pokemontcg.io used to be the source, but its prices went stale
   and it shuts down on 1 March 2027.
   Run:  node scripts/build-top.js              (all sets)
         node scripts/build-top.js sv01 base1    (only these sets) */
const fs = require('fs'), path = require('path');
const A = require('../app.js');
const { ptcgIdsFor, normName } = require('./set-ids.js');
const { mergeSubsets } = require('./top-merge.js');
const TCGDEX = 'https://api.tcgdex.net/v2/en';
const OUT = path.join(__dirname, '..', 'data');
const KEEP = 12;   // cards kept per region
const TODAY = new Date().toISOString().slice(0, 10);   // the price-history day (UTC)

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 5) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
      const r = await fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(t));
      if (r.ok) return r.json();
      err = new Error('HTTP ' + r.status);
      if (r.status === 404) break;
    } catch (e) { err = e; }
    await sleep(1500 * (i + 1));
  }
  throw err;
}
// Run jobs a few at a time.
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

// A card with no TCGdex picture borrows one from the artwork index (pictures hosted by Scrydex, ids from pokemontcg.io):
// among the index cards with the same name and number, the one from the same set (see set-ids.js), or the only one there is.
// Some sets are numbered differently by the two sources (Classic Collection: CC002 vs 4), so within the same set a card whose
// name is unique there is matched by name alone.
let artByKey = null, bySetName = null;
function borrowImage(c, set) {
  if (!artByKey) {
    artByKey = new Map(); bySetName = new Map();
    try {
      for (const [id, name, number, setId] of JSON.parse(fs.readFileSync(path.join(OUT, 'art', 'meta.json'), 'utf8')).cards) {
        if (id.startsWith('tcgdex:')) continue;   // added from TCGdex: no Scrydex picture
        const k = A.artKey(name, number), x = { id, setId };
        if (!artByKey.has(k)) artByKey.set(k, []);
        artByKey.get(k).push(x);
        const n = setId + '|' + normName(name);
        bySetName.set(n, bySetName.has(n) ? null : x);
      }
    } catch (e) {}
  }
  const ids = ptcgIdsFor(set);
  const list = artByKey.get(A.artKey(c.name, c.number)) || [];
  const hit = list.find(x => ids.includes(x.setId)) || ids.map(s => bySetName.get(s + '|' + normName(c.name))).find(Boolean) || (list.length === 1 ? list[0] : null);
  if (hit) { c.image = `https://images.scrydex.com/pokemon/${hit.id}/large`; c.thumb = `https://images.scrydex.com/pokemon/${hit.id}/small`; }
}

(async () => {
  fs.mkdirSync(path.join(OUT, 'top'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'hist'), { recursive: true });
  const only = process.argv.slice(2);
  const list = (await get(`${TCGDEX}/sets`)).filter(s => !only.length || only.includes(s.id));
  let old = []; try { old = JSON.parse(fs.readFileSync(path.join(OUT, 'sets.json'), 'utf8')).sets; } catch (e) {}
  const sets = [], failed = [];
  let done = 0;
  await pool(list, 3, async s => {
    try {
      const d = await get(`${TCGDEX}/sets/${encodeURIComponent(s.id)}`);
      const ids = (d.cards || []).map(c => c.id), cards = [];
      await pool(ids, 6, async id => { try { const c = await get(`${TCGDEX}/cards/${encodeURIComponent(id)}`, 4); if (c) cards.push(A.fromTcgdex(c, 'en')); } catch (e) {} });
      if (ids.length && cards.length < ids.length * 0.9) throw new Error(`only ${cards.length}/${ids.length} cards loaded`);
      const order = new Map(ids.map((id, k) => [id, k]));
      cards.sort((a, b) => order.get(a.refs[0].id) - order.get(b.refs[0].id));   // ties in price keep set order, so runs are repeatable
      const us = A.topCards(cards, 'us', KEEP), eu = A.topCards(cards, 'eu', KEEP);
      const keep = [], idx = new Map();
      const add = x => { if (!idx.has(x.card.refs[0].id)) { idx.set(x.card.refs[0].id, keep.length); keep.push(x.card); } return idx.get(x.card.refs[0].id); };
      const file = { id: s.id, name: d.name, updated: new Date().toISOString(), count: cards.length, us: us.map(add), eu: eu.map(add), cards: keep };
      for (const c of keep) if (!c.image) borrowImage(c, d);
      fs.writeFileSync(path.join(OUT, 'top', s.id + '.json'), JSON.stringify(file));
      // Price history: today's price for every card in the set, added to data/hist/<set>.json (one point a day).
      const hf = path.join(OUT, 'hist', s.id + '.json');
      let hist = null; try { hist = JSON.parse(fs.readFileSync(hf, 'utf8')); } catch (e) {}
      hist = A.histAdd(hist, TODAY, new Map(cards.map(c => [c.refs[0].id, A.histPrices(c)])));
      if (Object.keys(hist.us).length || Object.keys(hist.eu).length) fs.writeFileSync(hf, JSON.stringify(hist));
      if (keep.length) sets.push({ id: s.id, name: d.name, series: (d.serie && d.serie.name) || 'Other', releaseDate: d.releaseDate || '',
        total: (d.cardCount && (d.cardCount.official || d.cardCount.total)) || 0, symbol: d.symbol ? d.symbol + '.png' : '' });
    } catch (e) { failed.push(s.id); console.log('FAILED', s.id, e.message); }
    if (++done % 20 === 0) console.log(`${done}/${list.length} sets`);
  });

  if (only.length) {   // a partial run only updates those sets' entries in the existing list
    sets.push(...old.filter(s => !only.includes(s.id) || failed.includes(s.id)));
  } else {
    if (failed.length > list.length / 4) { console.error(`Too many sets failed (${failed.length}); keeping the previous data.`); process.exit(1); }
    sets.push(...old.filter(s => failed.includes(s.id)));   // a set that failed today keeps yesterday's entry and file
    // Files for sets no longer listed (including the old pokemontcg.io ids) are removed.
    const listed = new Set(sets.map(s => s.id));
    for (const f of fs.readdirSync(path.join(OUT, 'top'))) if (f.endsWith('.json') && !listed.has(f.slice(0, -5))) fs.unlinkSync(path.join(OUT, 'top', f));
  }
  // The euro-to-dollar rate (European Central Bank, via Frankfurter, free, no key), for showing a card that has only a
  // Cardmarket price as an estimate in dollars (and the other way round). Kept as it was when the lookup fails.
  for (const u of ['https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD', 'https://api.frankfurter.app/latest?from=EUR&to=USD']) {
    try {
      const d = await get(u, 2), r = d && d.rates && +d.rates.USD;
      if (r > 0.5 && r < 2) { fs.writeFileSync(path.join(OUT, 'fx.json'), JSON.stringify({ usdPerEur: r, date: d.date || TODAY, source: 'European Central Bank (via Frankfurter)' })); console.log('EUR→USD', r); break; }
    } catch (e) { console.warn('Exchange rate lookup failed:', u, e.message); }
  }
  sets.sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || '') || a.name.localeCompare(b.name));
  console.log('Top 10 merged:', mergeSubsets(sets).join(', ') || 'none');   // Classic Collections join their main set's Top 10
  fs.writeFileSync(path.join(OUT, 'sets.json'), JSON.stringify({ updated: new Date().toISOString(), sets }));
  console.log(`Done. ${sets.length} sets listed.${failed.length ? ' Failed: ' + failed.join(', ') : ''}`);
})().catch(e => { console.error(e); process.exit(1); });
