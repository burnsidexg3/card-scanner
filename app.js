'use strict';
/* Cardside (Value Finding Card Scanner) — live camera + on-device text reading + free price data.
   Price source: TCGdex (free, no key), with pokemontcg.io as an extra until it shuts down. Everything runs in the browser. */

// The app's version, shown at the bottom of Settings. Keep it equal to VERSION in sw.js (a test checks).
const APP_VERSION = 'v66';
const PTCG = 'https://api.pokemontcg.io/v2';
const TCGDEX = 'https://api.tcgdex.net/v2/en';
const PTCG_END = Date.UTC(2027, 2, 1);   // pokemontcg.io stops answering then (it moved to the paid Scrydex)
// Other card languages TCGdex has (used when an English card isn't found, or when you pick a language).
const LANGS = ['ja', 'fr', 'de', 'es', 'it', 'pt-br', 'ko', 'zh-tw'];
const LANG_NAMES = { en: 'English', ja: 'Japanese', fr: 'French', de: 'German', es: 'Spanish', it: 'Italian', 'pt-br': 'Portuguese', ko: 'Korean', 'zh-tw': 'Chinese' };
const tcgBase = lang => (!lang || lang === 'en') ? TCGDEX : `https://api.tcgdex.net/v2/${lang}`;

/* ================= Pure helpers (also unit-tested in Node) ================= */

// Fix the usual OCR mix-ups next to digits and slashes: O/Q/D -> 0, I/L/| -> 1.
function cleanDigits(t) {
  let s = String(t || '').toUpperCase().replace(/[\\|]/g, '/').replace(/\s*\/\s*/g, '/');
  for (let i = 0; i < 2; i++) {
    s = s.replace(/(\d)[OQD]/g, '$10').replace(/[OQD](\d)/g, '0$1')
         .replace(/(\d)[IL]/g, '$11').replace(/[IL](\d)/g, '1$1');
  }
  s = s.replace(/[OQD](?=\/)/g, '0').replace(/\/[OQD]/g, '/0');
  return s;
}

// Read the collector number, e.g. "4/102", "199/165", "TG12/TG30", "GG35/GG70", "SWSH123", "SVP 044".
function parseNumber(text) {
  const s = cleanDigits(text);
  let m = s.match(/(?:^|[^A-Z0-9])([A-Z]{0,3}\d{1,3}[A-Z]?)\/([A-Z]{0,3}\d{2,3})(?![0-9])/);
  if (m) {
    const total = m[2].replace(/^[A-Z]+/, '');
    if (+total >= 10 && +total <= 400) return { num: m[1], total: m[2] };
  }
  m = s.match(/(?:^|[^A-Z])(SWSH|SVP|SV|SM|XY|BW|DP|HGSS)\s?(\d{2,3})(?![0-9])/);
  if (m) return { num: m[1] + m[2], total: null };
  return null;
}

// Split one search box into a card name and a collector number: "Pikachu 58/102", "charizard 4", "SWSH123", "TG12/TG30 Pikachu".
function splitQuery(text) {
  const raw = String(text || '').trim();
  let ni = null, name = raw;
  const slash = raw.match(/(?:^|\s)((?:[A-Za-z]{1,3})?\d{1,3}[A-Za-z]?\s*\/\s*[A-Za-z]{0,3}\d{2,3})(?![0-9])/);
  const promo = raw.match(/(?:^|\s)((SWSH|SVP|SV|SM|XY|BW|DP|HGSS)\s?(\d{2,3}))(?![0-9])/i);
  if (slash) { ni = parseNumber(slash[1]); if (ni) name = raw.replace(slash[1], ' '); }
  if (!ni && promo) { ni = { num: promo[2].toUpperCase() + promo[3], total: null }; name = raw.replace(promo[1], ' '); }
  if (!ni) {
    const m = raw.match(/(?:^|\s)#?(\d{1,3})\s*$/);
    if (m && raw.slice(0, m.index).trim()) { ni = { num: m[1], total: null }; name = raw.slice(0, m.index); }
  }
  return { name: name.replace(/#/g, ' ').replace(/\s+/g, ' ').trim(), ni };
}

// Possible ways a printed number is stored ("004" vs "4", "TG12" vs "TG012").
function numberVariants(num) {
  const n = String(num).toUpperCase();
  const m = n.match(/^([A-Z]*)(\d+)([A-Z]?)$/);
  if (!m) return [n];
  const [, pre, digits, suf] = m;
  const bare = String(+digits);
  return [...new Set([n, pre + bare + suf, pre + bare.padStart(2, '0') + suf, pre + bare.padStart(3, '0') + suf])];
}
const bareNumber = n => { const m = String(n || '').toUpperCase().match(/^([A-Z]*)0*(\d+)([A-Z]?)$/); return m ? m[1] + m[2] + m[3] : String(n || '').toUpperCase(); };
const totalDigits = t => (t == null || t === '') ? '' : String(t).replace(/^[A-Z]+/i, '').replace(/^0+/, '');

const STOP = new Set(('BASIC STAGE STAGEL STAGE1 STAGE2 HP EVOLVES FROM PUT THIS ON THE TRAINER ITEM SUPPORTER STADIUM ' +
  'TOOL ENERGY POKEMON POKÉMON EX GX VMAX VSTAR TAG TEAM BREAK MEGA RADIANT PRISM STAR ACE SPEC ' +
  'ABILITY ATTACK DAMAGE WEAKNESS RESISTANCE RETREAT AND NOT').split(' '));

// Likely name words from the top strip, longest first.
function nameWords(text) {
  const words = (String(text || '').match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.\-]{2,}/g) || [])
    .map(w => w.replace(/[^A-Za-zÀ-ÿ]+$/, ''))
    .filter(w => w.length >= 3 && !STOP.has(w.toUpperCase()) && /[aeiouyé]/i.test(w))
    .filter(w => !/(.)\1\1/.test(w));
  return [...new Set(words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()))]
    .sort((a, b) => b.length - a.length).slice(0, 3);
}

const VARIANT_NAMES = {
  normal: 'Normal', holofoil: 'Holo', holo: 'Holo', reverse: 'Reverse holo', 'reverse-holofoil': 'Reverse holo',
  reverseHolofoil: 'Reverse holo', '1st-edition': '1st Edition', '1st-edition-holofoil': '1st Edition holo',
  '1stEditionHolofoil': '1st Edition holo', '1stEditionNormal': '1st Edition', '1stEdition': '1st Edition',
  unlimited: 'Unlimited', 'unlimited-holofoil': 'Unlimited holo', unlimitedHolofoil: 'Unlimited holo'
};
function variantName(k) {
  return VARIANT_NAMES[k] || String(k).replace(/[-_]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
}
const VARIANT_ORDER = ['holofoil', 'holo', '1stEditionHolofoil', '1st-edition-holofoil', 'unlimitedHolofoil', 'normal', '1stEditionNormal', 'reverseHolofoil', 'reverse-holofoil', 'reverse'];
const vRank = k => { const i = VARIANT_ORDER.indexOf(String(k).split(':')[0]); return i < 0 ? 50 : i; };
function num(n) { return typeof n === 'number' && isFinite(n) && n > 0 ? n : null; }
const httpsOnly = u => (typeof u === 'string' && /^https:\/\//.test(u)) ? u : '';

function cleanVariants(list) {
  return list
    .map(v => ({ ...v, market: num(v.market), low: num(v.low), mid: num(v.mid), high: num(v.high) }))
    .map(v => ({ ...v, best: v.market ?? v.mid ?? v.low }))
    .filter(v => v.best != null)
    .sort((a, b) => vRank(a.key) - vRank(b.key));
}

// One card shape for both sources.
const titleCase = x => String(x || '').replace(/[-_]/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
const cmFields = cm => ({
  updated: cm.updated || '', url: '', trend: num(cm.trend), avg: num(cm.avg), avg7: num(cm.avg7), avg30: num(cm.avg30),
  low: num(cm.low), trendHolo: num(cm['trend-holo']), avg30Holo: num(cm['avg30-holo'])
});

// TCGdex keeps prices per printing in variants_detailed[].pricing (older responses had one top-level `pricing`).
// Printings that share a TCGplayer/Cardmarket product collapse into one; different products (for example
// Unlimited vs Shadowless) stay separate so the right edition's price is shown.
function printingLabel(e, allStamped) {
  const parts = [e.subtype, e.size && e.size !== 'standard' ? e.size : '', allStamped ? (e.stamps || []).join(' ') : ''].filter(Boolean);
  return titleCase(parts.join(' ')) || titleCase(e.type) || 'Other';
}
function fromTcgdex(c, lang = 'en') {
  if (!c) return null;
  const entries = [];
  for (const d of Array.isArray(c.variants_detailed) ? c.variants_detailed : [])
    if (d && d.pricing) entries.push({ subtype: d.subtype || '', size: d.size || '', type: d.type || '', stamps: Array.isArray(d.stamp) ? d.stamp : [], pricing: d.pricing });
  if (c.pricing) entries.push({ subtype: '', stamps: [], pricing: c.pricing }); // card-level prices: used when no printing has any

  // A product is "stamped" only if every printing sharing it carries a stamp (so shared 1st Edition/unstamped products stay plain).
  const stampedT = new Map(), stampedC = new Map();
  const mark = (m, pid, e) => m.set(pid, (m.has(pid) ? m.get(pid) : true) && e.stamps.length > 0);

  const tRows = [], seenT = new Set();
  let tUpdated = '';
  for (const e of entries) {
    const tp = e.pricing.tcgplayer; if (!tp) continue;
    tUpdated = tUpdated || tp.updated || '';
    for (const [k, v] of Object.entries(tp)) {
      if (!v || typeof v !== 'object') continue;
      const pid = v.productId == null ? '' : String(v.productId);
      mark(stampedT, pid, e);
      if (seenT.has(k + '|' + pid)) continue;
      seenT.add(k + '|' + pid);
      tRows.push({ k, pid, e, v });
    }
  }
  const multiT = new Set(tRows.map(r => r.pid)).size > 1;

  const cRows = [], seenC = new Set();
  for (const e of entries) {
    const cm = e.pricing.cardmarket; if (!cm) continue;
    const pid = cm.idProduct == null ? '' : String(cm.idProduct);
    mark(stampedC, pid, e);
    if (seenC.has(pid)) continue;
    seenC.add(pid);
    cRows.push({ pid, e, cm });
  }
  const multiC = cRows.length > 1;
  const cmv = cRows.map(r => ({ key: multiC ? 'cm:' + r.pid : 'cm', name: multiC ? printingLabel(r.e, stampedC.get(r.pid)) : '', ...cmFields(r.cm) }));

  const cc = (c.set && c.set.cardCount) || {};
  return {
    name: c.name || '', number: c.localId || '', total: cc.official || cc.total || '',
    setName: (c.set && c.set.name) || '', rarity: c.rarity || '', artist: c.illustrator || '',
    image: c.image ? c.image + '/high.webp' : '', thumb: c.image ? c.image + '/low.webp' : '',
    refs: [{ src: 'tcgdex', id: c.id, ...(lang !== 'en' ? { lang } : {}) }], lang,
    tcg: tRows.length ? {
      updated: tUpdated, url: '', pid: (tRows.find(r => r.pid) || {}).pid || '',
      variants: cleanVariants(tRows.map(r => ({
        key: multiT ? `${r.k}:${r.pid}` : r.k,
        name: variantName(r.k) + (multiT ? ' · ' + printingLabel(r.e, stampedT.get(r.pid)) : ''),
        market: r.v.marketPrice, low: r.v.lowPrice, mid: r.v.midPrice, high: r.v.highPrice, pid: r.pid
      })))
    } : null,
    cm: cmv[0] || null, cmv
  };
}
function fromPtcg(c) {
  if (!c) return null;
  const tp = c.tcgplayer, cm = c.cardmarket, p = (cm && cm.prices) || {};
  return {
    name: c.name || '', number: c.number || '', total: (c.set && (c.set.printedTotal || c.set.total)) || '',
    setName: (c.set && c.set.name) || '', rarity: c.rarity || '', artist: c.artist || '', setCode: (c.set && c.set.ptcgoCode) || '',
    image: httpsOnly(c.images && (c.images.large || c.images.small)), thumb: httpsOnly(c.images && (c.images.small || c.images.large)),
    refs: [{ src: 'ptcg', id: c.id }],
    tcg: tp && tp.prices ? {
      updated: tp.updatedAt || '', url: httpsOnly(tp.url),
      variants: cleanVariants(Object.entries(tp.prices).filter(([, v]) => v && typeof v === 'object')
        .map(([k, v]) => ({ key: k, name: variantName(k), market: v.market, low: v.low, mid: v.mid, high: v.high })))
    } : null,
    cm: cm && cm.prices ? {
      updated: cm.updatedAt || '', url: httpsOnly(cm.url), trend: num(p.trendPrice), avg: num(p.averageSellPrice), avg7: num(p.avg7),
      avg30: num(p.avg30), low: num(p.lowPrice), trendHolo: num(p.reverseHoloTrend), avg30Holo: num(p.reverseHoloAvg30), holoIsReverse: true
    } : null
  };
}

/* Affiliate links. Fill these in once the accounts are approved; while they're blank, links stay plain and no
   affiliate note is shown. Both IDs are public (they appear in every link), so they're fine to keep here.
   - ebayCampid: eBay Partner Network campaign ID (10 digits, from EPN > Campaigns).
   - tcgplayerImpact: the TCGplayer tracking link from Impact, e.g. https://tcgplayer.pxf.io/c/1234567/1234567/12345
   - amazonTag: Amazon Associates (US) store ID, e.g. cardsideamazo-20. Used for card-care links (sleeves, toploaders, binder pages). */
const AFFILIATE = {
  ebayCampid: '5339285323',
  tcgplayerImpact: '',
  amazonTag: 'cardsideamazo-20'
};
const affiliateOn = (aff = AFFILIATE) => !!(aff.ebayCampid || aff.tcgplayerImpact || aff.amazonTag);

// Amazon (US) search for card supplies. Amazon's tracking is the store ID in `tag`; it has no per-screen field.
const amazonUrl = q => `https://www.amazon.com/s?k=${encodeURIComponent(q)}`;
// What to keep a card in: a magnetic holder for a valuable one, sleeve + toploader otherwise.
const careQuery = price => num(price) && price >= 50 ? 'magnetic card holder 35pt' : 'penny sleeves and toploaders';

// Add tracking to an eBay, Amazon or TCGplayer link. `from` names the screen it was tapped on (shows up in the reports).
function affiliateUrl(url, from = '', aff = AFFILIATE) {
  let u; try { u = new URL(url); } catch { return url; }
  const tag = String(from).replace(/[^a-z0-9_-]/gi, '').slice(0, 40);
  if (/(^|\.)ebay\.com$/.test(u.hostname) && /^\d{10}$/.test(aff.ebayCampid)) {
    const p = { mkcid: '1', mkrid: '711-53200-19255-0', siteid: '0', campid: aff.ebayCampid, toolid: '10001', mkevt: '1' };
    if (tag) p.customid = tag;
    for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v);
    return u.toString();
  }
  if (/(^|\.)amazon\.com$/.test(u.hostname) && /^[a-z0-9-]+-2\d$/.test(aff.amazonTag)) {
    u.searchParams.set('tag', aff.amazonTag);
    return u.toString();
  }
  if (/(^|\.)tcgplayer\.com$/.test(u.hostname) && /^https:\/\/[a-z0-9.-]+\/c\/\d+\/\d+\/\d+\/?$/i.test(aff.tcgplayerImpact)) {
    const t = new URL(aff.tcgplayerImpact);
    t.searchParams.set('u', u.toString());
    if (tag) t.searchParams.set('subId1', tag);
    return t.toString();
  }
  return url;
}

// Direct TCGplayer link for the chosen printing (not the pokemontcg.io redirect, which would drop our tracking).
// `fallback` (the pokemontcg.io link) is used only when there's no product ID and tracking is off.
function tcgplayerUrl(c, variantKey, fallback = '') {
  const v = c && c.tcg && variantKey ? (c.tcg.variants || []).find(x => x.key === variantKey) : null;
  const pid = String((v && v.pid) || (c && c.tcg && c.tcg.pid) || '');
  if (/^\d+$/.test(pid)) return `https://www.tcgplayer.com/product/${pid}`;
  if (fallback) return fallback;
  const q = c ? `${c.name} ${c.number || ''} ${c.setName || ''}`.replace(/\s+/g, ' ').trim() : '';
  return `https://www.tcgplayer.com/search/pokemon/product?productLineName=pokemon&q=${encodeURIComponent(q)}`;
}

// ---- Set progress ----
// A TCGdex card id is "<set id>-<number>" (set ids can contain dashes: "tk-xy-p-5" is card 5 of set "tk-xy-p").
const tcgdexSetId = id => { const s = String(id || ''), k = s.lastIndexOf('-'); return k > 0 ? s.slice(0, k) : ''; };
const normSetName = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Which (English) TCGdex set each saved card is in, and which of the set's cards are owned. A saved card is placed by its
// TCGdex id, or failing that by its set name. `setNames`: Map of TCGdex set id -> name. Returns Map set id -> { ids, keys }.
function ownedBySet(col, setNames) {
  const byName = new Map();
  for (const [id, n] of setNames) if (!byName.has(normSetName(n))) byName.set(normSetName(n), id);
  const out = new Map();
  for (const x of col || []) {
    if ((x.refs || []).some(r => r.lang && r.lang !== 'en')) continue;
    const ref = (x.refs || []).find(r => r.src === 'tcgdex');
    const sid = ref ? tcgdexSetId(ref.id) : byName.get(normSetName(x.set));
    if (!sid) continue;
    if (!out.has(sid)) out.set(sid, { ids: new Set(), keys: new Set() });
    const o = out.get(sid);
    if (ref) o.ids.add(ref.id);
    o.keys.add(artKey(x.name, String(x.number || '').split('/')[0]));
  }
  return out;
}
// Is this card of the set (TCGdex brief: { id, localId, name }) in the collection?
// Order cards by their number: plain numbers first (1, 2 … 10, 11), then each lettered group (H1 … H32, SV001 …, TG01 …) in order.
function byCardNumber(a, b) {
  const p = x => { const m = /^([A-Za-z]*)\s*-?\s*(\d*)(.*)$/.exec(String(x || '').trim()) || ['', '', '', String(x)]; return [m[1].toUpperCase(), m[2] === '' ? Infinity : +m[2], m[3]]; };
  const [pa, na, ra] = p(a), [pb, nb, rb] = p(b);
  if (pa !== pb) return pa === '' ? -1 : pb === '' ? 1 : pa.localeCompare(pb);
  return na - nb || String(ra).localeCompare(String(rb));
}
const ownsCard = (o, card) => !!o && (o.ids.has(card.id) || o.keys.has(artKey(card.name, card.localId)));

// ---- Price history ----
// data/hist/<TCGdex set id>.json, appended once a day by scripts/build-top.js:
//   { d: ['2026-12-18', …], us: { <card id>: [price or null, …] }, eu: { … } }
// us = the main printing's TCGplayer price (USD), eu = its Cardmarket trend (EUR). Daily for the last HIST_DAILY days,
// one point a week (Mondays) before that, so the files stay small.
const HIST_DAILY = 120;
const r2 = n => typeof n === 'number' && isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
// Today's history prices for a card (the same printing the app shows first).
function histPrices(c) {
  const v = c && c.tcg && c.tcg.variants && c.tcg.variants[0], cm = cmList(c).filter(x => x.trend || x.avg)[0];
  return { us: r2(v && v.best), eu: r2(cm && (cm.trend || cm.avg)) };
}
// Add one day's prices (Map id -> { us, eu }) to a history; running twice on the same day replaces that day.
function histAdd(h, date, prices) {
  h = h && Array.isArray(h.d) ? { d: h.d.slice(), us: { ...h.us }, eu: { ...h.eu } } : { d: [], us: {}, eu: {} };
  let i = h.d.indexOf(date);
  if (i < 0) { h.d.push(date); h.d.sort(); i = h.d.indexOf(date); for (const r of ['us', 'eu']) for (const id in h[r]) h[r][id] = [...h[r][id].slice(0, i), null, ...h[r][id].slice(i)]; }
  for (const [id, p] of prices) for (const r of ['us', 'eu']) {
    if (p[r] == null && !h[r][id]) continue;
    if (!h[r][id]) h[r][id] = h.d.map(() => null);
    h[r][id][i] = p[r] == null ? null : p[r];
  }
  // thin out: before the last HIST_DAILY days keep Mondays only
  const cut = h.d.length - HIST_DAILY;
  if (cut > 0) {
    const keep = h.d.map((day, k) => k >= cut || new Date(day + 'T00:00:00Z').getUTCDay() === 1);
    h.d = h.d.filter((_, k) => keep[k]);
    for (const r of ['us', 'eu']) for (const id in h[r]) h[r][id] = h[r][id].filter((_, k) => keep[k]);
  }
  for (const r of ['us', 'eu']) for (const id in h[r]) if (h[r][id].every(x => x == null)) delete h[r][id];
  return h;
}
// One card's points [{ date, price }] (no gaps), optionally only the last `days` days before the newest point.
function histSeries(h, id, region, days = 0) {
  const arr = h && h[region] && h[region][id];
  if (!arr) return [];
  let pts = h.d.map((date, k) => ({ date, price: arr[k] })).filter(p => p.price != null);
  if (days && pts.length) { const from = new Date(Date.parse(pts[pts.length - 1].date) - days * 864e5).toISOString().slice(0, 10); pts = pts.filter(p => p.date >= from); }
  return pts;
}
// Change from the first to the last point of a series.
function histChange(pts) {
  if (!pts || pts.length < 2) return null;
  const a = pts[0].price, b = pts[pts.length - 1].price;
  return { from: a, to: b, diff: Math.round((b - a) * 100) / 100, pct: a ? Math.round((b - a) / a * 1000) / 10 : 0, since: pts[0].date };
}
// A small line chart as an SVG string (used by the app and the card web pages). Colours come from CSS (.hchart …).
function histSvg(pts, { w = 320, h = 120, cur = 'USD' } = {}) {
  if (!pts || pts.length < 2) return '';
  const ps = pts.map(p => p.price), lo = Math.min(...ps), hi = Math.max(...ps), pad = (hi - lo) * 0.12 || hi * 0.05 || 1;
  const t0 = Date.parse(pts[0].date), t1 = Date.parse(pts[pts.length - 1].date) || t0 + 1;
  const x = d => ((Date.parse(d) - t0) / ((t1 - t0) || 1)) * (w - 2) + 1, y = p => h - 18 - ((p - (lo - pad)) / ((hi + pad) - (lo - pad))) * (h - 30);
  const line = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(p.price).toFixed(1)}`).join('');
  const fmt = n => n.toLocaleString('en-US', { style: 'currency', currency: cur });
  const up = pts[pts.length - 1].price >= pts[0].price;
  return `<svg class="hchart ${up ? 'up' : 'down'}" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Price from ${fmt(pts[0].price)} on ${pts[0].date} to ${fmt(pts[pts.length - 1].price)} on ${pts[pts.length - 1].date}">`
    + `<path class="ha" d="${line}L${x(pts[pts.length - 1].date).toFixed(1)},${h - 18}L${x(pts[0].date).toFixed(1)},${h - 18}Z"/><path class="hl" d="${line}"/>`
    + `<text x="1" y="${h - 4}" class="ht">${pts[0].date}</text><text x="${w - 1}" y="${h - 4}" class="ht" text-anchor="end">${pts[pts.length - 1].date}</text>`
    + `<text x="${w - 1}" y="10" class="ht" text-anchor="end">High ${fmt(hi)}</text><text x="${w - 1}" y="${h - 22}" class="ht" text-anchor="end">Low ${fmt(lo)}</text></svg>`;
}

// A picture for a card TCGdex has none for: the artwork index (meta rows [ptcgId, name, number, setId, tcgdexId]) knows the
// card's pokemontcg.io id, and Scrydex hosts that picture. Returns { image, thumb } or null.
function borrowedArt(meta, tcgdexId) {
  const e = meta && Array.isArray(meta.cards) && meta.cards.find(x => x[4] === tcgdexId && !String(x[0]).startsWith('tcgdex:'));
  return e ? { image: `https://images.scrydex.com/pokemon/${encodeURIComponent(e[0])}/large`, thumb: `https://images.scrydex.com/pokemon/${encodeURIComponent(e[0])}/small` } : null;
}
// The TCGdex card id behind a TCGdex picture URL: https://assets.tcgdex.net/en/me/30th/R/high.webp → "30th-R".
function tcgdexIdFromImage(src) {
  const m = /^https:\/\/assets\.tcgdex\.net\/en\/[^/]+\/([^/]+)\/([^/]+)\/(?:low|high)\.(?:webp|png|jpg)$/.exec(String(src || ''));
  return m ? decodeURIComponent(m[1]) + '-' + decodeURIComponent(m[2]) : null;
}
// Card-shaped stand-in (an SVG data URL) with the card's name, for when no picture exists anywhere.
function cardPlaceholder(name, sub = '') {
  const esc1 = s => String(s || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 630 880"><rect width="630" height="880" rx="34" fill="#1C1C1F"/><rect x="24" y="24" width="582" height="832" rx="22" fill="none" stroke="#3A3A40" stroke-width="4"/>`
    + `<text x="315" y="420" text-anchor="middle" font-family="system-ui,sans-serif" font-size="44" font-weight="700" fill="#F5F5F7">${esc1(name).slice(0, 40)}</text>`
    + `<text x="315" y="480" text-anchor="middle" font-family="system-ui,sans-serif" font-size="28" fill="#8B8B94">${esc1(sub).slice(0, 50)}</text>`
    + `<text x="315" y="800" text-anchor="middle" font-family="system-ui,sans-serif" font-size="24" fill="#63636B">No picture available yet</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// eBay search for this card: active listings, or (sold = true) what it actually sold for.
function ebayUrl(c, sold = false) {
  const q = `${c.name} ${c.number || ''}${c.total ? '/' + c.total : ''} ${c.setName || ''} ${c.graded || ''}`.replace(/\s+/g, ' ').trim();
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q)}${sold ? '&LH_Sold=1&LH_Complete=1' : ''}`;
}

// Reasons to double-check a listed price against real sales ('' when it looks fine). `v` is the chosen printing's
// TCGplayer variant (US) or Cardmarket entry (EU); `updated` is the source's price date.
function priceCheck(v, eu, updated, now = Date.now()) {
  if (!v) return 'There’s no market price for this card yet.';
  const days = updated && priceDate(updated) ? Math.floor((now - priceDate(updated)) / 864e5) : 0;
  if (days > 10) return `This price hasn’t been updated for ${days} days.`;
  if (eu) {
    const t = v.trend || v.avg;
    if (t >= 5 && v.avg30 && Math.abs(t / v.avg30 - 1) > 0.4) return 'The price has moved a lot this month.';
    return '';
  }
  // Cheap cards (bulk) always have odd listings, so the spread only matters from a few dollars up.
  if (v.market == null) return (v.best || 0) >= 2 ? 'No recent TCGplayer sales: this is a listing price, not a sale price.' : '';
  if (v.market < 5) return '';
  if (v.low && v.low < v.market * 0.6) return 'Listings start well below the market price.';
  if (v.low && v.low > v.market * 1.6) return 'Even the cheapest listing is well above the market price.';
  return '';
}

// How to tell the printings apart, for the ones on offer (names come from variantName and printingLabel).
function printingHelp(names) {
  const all = names.join(' ').toLowerCase(), tips = [];
  if (/reverse/.test(all)) tips.push('Reverse holo: the card shines everywhere except the picture');
  if (/holo/.test(all.replace(/reverse holo/g, ''))) tips.push('Holo: only the picture shines');
  if (/1st/.test(all)) tips.push('1st Edition: a small black “Edition 1” stamp just below the picture on the left');
  if (/shadowless/.test(all)) tips.push('Shadowless: no shadow along the right edge of the picture box');
  return tips.length ? tips.join('. ') + '.' : '';
}

const cardKey = c => `${String(c.name).toLowerCase().replace(/[^a-z0-9]/g, '')}|${bareNumber(c.number)}|${totalDigits(c.total)}`;
const hasTcg = c => !!(c && c.tcg && c.tcg.variants.length);
const hasCm = c => !!(c && c.cm && (c.cm.trend || c.cm.avg));
// Cardmarket prices, one per printing when TCGdex lists several.
const cmList = c => c && c.cmv && c.cmv.length ? c.cmv : (c && c.cm ? [{ key: 'cm', name: '', ...c.cm }] : []);

// Only show prices for the user's own region: Europe -> Cardmarket (EUR), everywhere else -> TCGplayer (USD).
const EU_REGIONS = new Set(('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE GB UK CH NO IS LI').split(' '));
function regionFromLangs(langs) {
  for (const l of langs || []) { const m = /[-_]([A-Za-z]{2})(?![A-Za-z])/.exec(l || ''); if (m) return EU_REGIONS.has(m[1].toUpperCase()) ? 'eu' : 'us'; }
  return 'us';
}
function userRegion() {
  try { return regionFromLangs(typeof navigator !== 'undefined' ? (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]) : []); }
  catch (e) { return 'us'; }
}
let REGION = userRegion();

// Condition multipliers on the Near Mint price (rough estimates) and collection helpers.
const COND = { NM: 1, LP: 0.85, MP: 0.65, HP: 0.45, DMG: 0.25 };
const COND_NAMES = { NM: 'Near Mint', LP: 'Lightly Played', MP: 'Moderately Played', HP: 'Heavily Played', DMG: 'Damaged' };
const qtyOf = x => { const q = Math.floor(+(x && x.qty)); return q >= 1 && q <= 999 ? q : 1; };
const condOf = x => (x && COND[x.cond] != null ? x.cond : 'NM');
const unitValue = x => num(x && x.price) ? x.price * COND[condOf(x)] : null;
const condValue = x => unitValue(x) == null ? null : unitValue(x) * qtyOf(x);

function csvCell(v) {
  let t = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // stop spreadsheets running names as formulas
  return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
function toCsv(items) {
  const head = ['Name', 'Set', 'Number', 'Printing', 'Condition', 'Quantity', 'Near Mint price', 'Currency', 'Value (condition x quantity)', 'Last updated'];
  const rows = items.map(x => {
    const v = condValue(x);
    return [x.name, x.set, x.number, x.variantName, condOf(x), qtyOf(x), num(x.price) != null ? x.price.toFixed(2) : '', x.currency || '',
      v != null ? v.toFixed(2) : '', x.checked];
  });
  return [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}

// Small set codes printed next to the number (for example "SVI", "PAL") help pick the right set.
const NOT_SET = new Set('ENG FRA GER DEU ITA SPA POR JPN JAP HOL REV RARE HOLO TCG'.split(' '));
function parseSetCodes(text) {
  const out = new Set();
  for (const m of String(text || '').toUpperCase().matchAll(/(?:^|[^A-Z0-9])([A-Z]{3,4})(?![A-Z0-9])/g)) if (!NOT_SET.has(m[1])) out.add(m[1]);
  return [...out];
}
function narrowBySet(cards, codes) {
  if (!codes || !codes.length || cards.length < 2) return cards;
  const hit = cards.filter(c => c.setCode && codes.includes(String(c.setCode).toUpperCase()));
  return hit.length ? hit : cards;
}

const cmCount = c => (c.cmv && c.cmv.length) || (c.cm ? 1 : 0);
// A price's "updated" stamp as a number for comparing ('2026/10/15' or an ISO time; 0 when missing).
function priceDate(s) {
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2})/.exec(String(s || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0;
}
// Combine cards from both sources; the same printing keeps whichever source has prices (the fresher ones when both do:
// pokemontcg.io's have gone weeks without updating).
function mergeCards(list) {
  const out = new Map();
  for (const c of list.filter(Boolean)) {
    const k = cardKey(c), a = out.get(k);
    if (!a) { out.set(k, { ...c, refs: [...c.refs] }); continue; }
    a.refs.push(...c.refs);
    if (hasTcg(c) && (!hasTcg(a) || priceDate(c.tcg.updated) > priceDate(a.tcg.updated)))
      a.tcg = { ...c.tcg, url: c.tcg.url || (a.tcg && a.tcg.url) || '', pid: c.tcg.pid || (a.tcg && a.tcg.pid) || '' };
    else if (a.tcg && c.tcg && !a.tcg.url && c.tcg.url) a.tcg = { ...a.tcg, url: c.tcg.url };
    if (a.tcg && c.tcg && !a.tcg.pid && c.tcg.pid) a.tcg = { ...a.tcg, pid: c.tcg.pid };
    // Prefer the source that lists more Cardmarket printings (TCGdex), then the fresher one, but keep a link if the other source had one.
    if (hasCm(c) && (!hasCm(a) || cmCount(c) > cmCount(a) || cmCount(c) === cmCount(a) && priceDate(c.cm.updated) > priceDate(a.cm.updated))) {
      const url = (hasCm(a) && a.cm.url) || c.cm.url || '';
      a.cm = { ...c.cm, url }; a.cmv = (c.cmv || []).map(x => ({ ...x, url: x.url || url }));
    }
    else if (a.cm && c.cm && !a.cm.url && c.cm.url) a.cm = { ...a.cm, url: c.cm.url };
    if (!a.image && c.image) { a.image = c.image; a.thumb = c.thumb; }
    for (const f of ['setName', 'rarity', 'artist', 'setCode']) if (!a[f] && c[f]) a[f] = c[f];
  }
  return [...out.values()];
}

// Keep cards whose number and set size match what was read.
function matchNumber(cards, ni) {
  const n = bareNumber(ni.num), T = totalDigits(ni.total);
  return cards.filter(c => bareNumber(c.number) === n && (!T || /^[A-Z]/i.test(String(ni.total)) || totalDigits(c.total) === T));
}
function matchName(cards, words) {
  if (!words || !words.length) return cards;
  const ws = words.map(w => w.toLowerCase());
  const hit = cards.filter(c => ws.some(w => String(c.name).toLowerCase().includes(w)));
  return hit.length ? hit : cards;
}

// pokemontcg.io search query
function ptcgQuery(ni, words) {
  const parts = [];
  if (ni) {
    parts.push('(' + numberVariants(ni.num).map(v => `number:"${v}"`).join(' OR ') + ')');
    const T = totalDigits(ni.total);
    if (T && !/^[A-Z]/i.test(String(ni.total))) parts.push(`set.printedTotal:${T}`);
  }
  if (words && words.length) {
    const w = words.map(x => x.replace(/["\\*]/g, '').trim()).filter(Boolean);
    if (w.length === 1) parts.push(`name:"*${w[0]}*"`);
    else if (w.length) parts.push('(' + w.map(x => `name:"*${x}*"`).join(' OR ') + ')');
  }
  return parts.join(' ');
}

// ----- Camera image helpers (pure, so they can be tested without a camera) -----

// Local-contrast black/white conversion: text turns black on white even with uneven light or glare.
// `gray` is w*h values 0-255. Light-on-dark strips are flipped first so the text is always the dark part.
function adaptiveBinarize(gray, w, h, win = 31, ratio = 0.85) {
  const n = w * h;
  let mean = 0; for (let i = 0; i < n; i++) mean += gray[i];
  const flip = mean / n < 105;
  const g = new Uint8Array(n); for (let i = 0; i < n; i++) g[i] = flip ? 255 - gray[i] : gray[i];
  const W = w + 1, ii = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += g[y * w + x]; ii[(y + 1) * W + x + 1] = ii[y * W + x + 1] + row; }
  }
  const half = win >> 1, out = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(h, y + half + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(w, x + half + 1);
      const m = (ii[y1 * W + x1] - ii[y0 * W + x1] - ii[y1 * W + x0] + ii[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
      out[y * w + x] = g[y * w + x] < m * ratio ? 0 : 255;
    }
  }
  return out;
}

// Variance of the Laplacian: higher means a sharper (better focused) image.
function sharpness(gray, w, h) {
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, l = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - w] - gray[i + w];
    sum += l; sum2 += l * l; n++;
  }
  return n ? sum2 / n - (sum / n) ** 2 : 0;
}

// Count how often a number has been read recently (older reads expire), so one bad frame can't decide.
function tallyVote(votes, label, now, ttl = 4000) {
  for (let i = votes.length - 1; i >= 0; i--) if (now - votes[i].t > ttl) votes.splice(i, 1);
  votes.push({ label, t: now });
  return votes.filter(v => v.label === label).length;
}

// ----- Graded slabs: read the label (PSA, BGS, CGC, ...) for the grade, card number and name -----
const LABEL_NOISE = /\b(POKEMON|POKÉMON|GAME|CARDS?|TCG|GEM|MT|MINT|PSA|BGS|BECKETT|CGC|SGC|TAG|ACE|AGS|GRADING|SERVICES|HOLO|FOIL|REVERSE|1ST|EDITION|SHADOWLESS|UNLIMITED|JAPANESE|ENGLISH|PROMO|CERT|LABEL|PRISTINE|NEAR|EXCELLENT|GOOD|FAIR|POOR)\b/g;
function parseSlabLabel(text) {
  const up = String(text || '').toUpperCase().replace(/[|_]/g, ' ');
  const gm = up.match(/\b(PSA|BGS|BECKETT|CGC|SGC|TAG|AGS|ACE)\b/);
  const gr = up.match(/\b(GEM\s*(?:MT|MINT)|PRISTINE|MINT|NM[\s-]*MT|NEAR\s*MINT|EX[\s-]*MT|EXCELLENT|VG[\s-]*EX|VERY\s*GOOD|GOOD|FAIR|POOR|NM|EX|VG)\s*\+?\s*(10|[1-9](?:\.5)?)\b/);
  if (!gm && !(gr && /POKEMON|POKÉMON/.test(up))) return { slab: false };
  let num = '', total = null;
  const pn = /\//.test(up) ? parseNumber(up) : null;
  if (pn) { num = pn.num; total = pn.total; }
  else { const h = up.match(/#\s*([A-Z]{0,3}\d{1,3}[A-Z]?)(?![A-Z0-9])/); if (h) num = h[1]; }
  // The card name usually follows "#number" on the label; otherwise use whatever words are left.
  const after = up.match(/#\s*[A-Z]{0,3}\d{1,3}[A-Z]?\s*[-:]?\s*([A-Z][A-Z0-9 .'’\-]{2,})/);
  const source = (after ? after[1] : up).replace(LABEL_NOISE, ' ').replace(/-/g, ' ');
  return {
    slab: true, grader: gm ? (gm[1] === 'BECKETT' ? 'BGS' : gm[1]) : '', grade: gr ? gr[2] : '',
    num, total, words: nameWords(source), text: up
  };
}

// If the label names the set ("BASE SET"), keep only cards from sets whose name words all appear on it.
function narrowBySetName(cards, text) {
  if (!text || cards.length < 2) return cards;
  const have = new Set(String(text).toUpperCase().match(/[A-Z0-9]+/g) || []);
  const hit = cards.filter(c => {
    const ws = (String(c.setName || '').toUpperCase().match(/[A-Z0-9]+/g) || []);
    return ws.length && ws.every(w => have.has(w));
  });
  if (!hit.length) return cards;
  const longest = Math.max(...hit.map(c => String(c.setName).length));
  return hit.filter(c => String(c.setName).length === longest);
}

// The price a card is ranked by for a region: best TCGplayer printing (US) or Cardmarket trend (EU).
function topPrice(c, region) {
  if (!c) return null;
  if (region === 'eu') {
    // The card's normal Cardmarket price. (TCGdex also lists stamped promo versions, e.g. a store stamp at 300x the price, which would swamp the ranking.)
    const base = c.cm && (c.cm.trend || c.cm.avg);
    if (base) return { price: base, currency: 'EUR', variantName: '' };
    const v = cmList(c).map(x => ({ price: x.trend || x.avg || 0, name: x.name })).sort((a, b) => b.price - a.price)[0];
    return v && v.price ? { price: v.price, currency: 'EUR', variantName: v.name || '' } : null;
  }
  const v = hasTcg(c) ? c.tcg.variants.filter(x => x.best).sort((a, b) => b.best - a.best)[0] : null;
  return v ? { price: v.best, currency: 'USD', variantName: v.name || '' } : null;
}
// The n most valuable cards in a list, most valuable first. Cards with no price are left out.
function topCards(cards, region, n = 10) {
  return (cards || []).map(c => ({ card: c, top: topPrice(c, region) })).filter(x => x.top)
    .sort((a, b) => b.top.price - a.top.price).slice(0, n);
}

// Card art comes from a few hosts and any of them can fail, so every image URL has alternates.
//   pokemontcg.io  .../{set}/{num}.png | {num}_hires.png   <->   scrydex  .../pokemon/{set}-{num}/small | large
//   TCGdex         .../low.webp -> .../high.webp -> .../low.png
function imageAlternates(src) {
  const u = String(src || ''), out = [];
  let m = /^https:\/\/images\.pokemontcg\.io\/([^/]+)\/([^/]+?)(_hires)?\.png$/.exec(u);
  if (m) out.push(`https://images.scrydex.com/pokemon/${m[1]}-${m[2]}/${m[3] ? 'large' : 'small'}`);
  m = /^https:\/\/images\.scrydex\.com\/pokemon\/(.+)-([^/-]+)\/(small|large)$/.exec(u);
  if (m) out.push(`https://images.pokemontcg.io/${m[1]}/${m[2]}${m[3] === 'large' ? '_hires' : ''}.png`);
  m = /^(https:\/\/assets\.tcgdex\.net\/.+)\/(low|high)\.webp$/.exec(u);
  if (m) out.push(`${m[1]}/${m[2] === 'low' ? 'high' : 'low'}.webp`, `${m[1]}/low.png`);
  return out;
}
// Which URL to try first: Scrydex serves the same art about 3x smaller than pokemontcg.io's PNGs.
function preferredImage(src) {
  const m = /^https:\/\/images\.pokemontcg\.io\/([^/]+)\/([^/]+?)(_hires)?\.png$/.exec(String(src || ''));
  return m ? `https://images.scrydex.com/pokemon/${m[1]}-${m[2]}/${m[3] ? 'large' : 'small'}` : src;
}

// Fuzzy name matching, for when only the card's name could be read (and maybe misread: "Charizrd").
function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
// 0..1: how closely any word read from the card matches any word in the card's name.
function nameScore(cardName, words) {
  const toks = String(cardName || '').toLowerCase().split(/[^a-zà-ÿ]+/).filter(t => t.length > 1);
  let best = 0;
  for (const w0 of words || []) {
    const w = String(w0).toLowerCase();
    for (const t of toks) best = Math.max(best, 1 - editDistance(w, t) / Math.max(w.length, t.length));
  }
  return best;
}
// Most likely cards first; cards whose name is too different from what was read are dropped.
function rankByName(cards, words, min = 0.6) {
  return (cards || []).map(c => ({ c, s: nameScore(c.name, words) })).filter(x => x.s >= min).sort((a, b) => b.s - a.s).map(x => x.c);
}

// ---- Picture matching -------------------------------------------------------------------------------------------
// A card image (96x128 RGBA) is boiled down to a small "look" vector: a 12x16 grid of brightness plus a 3x4 grid of colour,
// each normalised so lighting and exposure matter little. The same function indexes the ~20k cards (scripts/build-index.js)
// and describes the phone's camera frame, so the two can be compared with a simple correlation.
const ART_W = 96, ART_H = 128, ART_GX = 12, ART_GY = 16, ART_CX = 3, ART_CY = 4, ART_DIM = ART_GX * ART_GY + 2 * ART_CX * ART_CY;
function zscore(a) {
  let m = 0; for (const v of a) m += v; m /= a.length;
  let s = 0; for (const v of a) s += (v - m) * (v - m);
  s = Math.sqrt(s / a.length) || 1;
  return a.map(v => (v - m) / s);
}
function describeCard(rgba, w = ART_W, h = ART_H) {
  const mx = Math.round(w * 0.05), my = Math.round(h * 0.04);   // skip the outermost edge, where the background creeps in
  const x0 = mx, x1 = w - mx, y0 = my, y1 = h - my;
  const grid = (gx, gy, f) => {
    const out = new Array(gx * gy).fill(0), cnt = new Array(gx * gy).fill(0);
    for (let y = y0; y < y1; y++) {
      const cy = Math.min(gy - 1, Math.floor((y - y0) * gy / (y1 - y0)));
      for (let x = x0; x < x1; x++) {
        const cx = Math.min(gx - 1, Math.floor((x - x0) * gx / (x1 - x0))), i = (y * w + x) * 4, k = cy * gx + cx;
        out[k] += f(rgba[i], rgba[i + 1], rgba[i + 2]); cnt[k]++;
      }
    }
    return out.map((v, k) => v / (cnt[k] || 1));
  };
  const g = zscore(grid(ART_GX, ART_GY, (r, gg, b) => 0.299 * r + 0.587 * gg + 0.114 * b));
  const c1 = zscore(grid(ART_CX, ART_CY, (r, gg, b) => r - gg)), c2 = zscore(grid(ART_CX, ART_CY, (r, gg, b) => b - (r + gg) / 2));
  const v = new Int8Array(ART_DIM);
  const put = (arr, off, k) => arr.forEach((z, i) => { v[off + i] = Math.max(-127, Math.min(127, Math.round(z * k))); });
  put(g, 0, 32); put(c1, g.length, 20); put(c2, g.length + c1.length, 20);
  return v;
}
// idx: { vecs: Int8Array(n*ART_DIM), norms: Float32Array(n) }. Returns the best n as [{ i, score }] (score is -1..1).
function artIndex(vecs) {
  const n = Math.floor(vecs.length / ART_DIM), norms = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < ART_DIM; j++) { const x = vecs[i * ART_DIM + j]; s += x * x; } norms[i] = Math.sqrt(s) || 1; }
  return { vecs, norms, n };
}
function matchArt(idx, descs, top = 5) {
  const list = Array.isArray(descs) ? descs : [descs], best = new Float32Array(idx.n).fill(-2);
  for (const q of list) {
    let qn = 0; for (let j = 0; j < ART_DIM; j++) qn += q[j] * q[j]; qn = Math.sqrt(qn) || 1;
    for (let i = 0, o = 0; i < idx.n; i++, o += ART_DIM) {
      let d = 0; for (let j = 0; j < ART_DIM; j++) d += q[j] * idx.vecs[o + j];
      const sc = d / (qn * idx.norms[i]); if (sc > best[i]) best[i] = sc;
    }
  }
  const res = [];
  for (let i = 0; i < idx.n; i++) {
    if (res.length < top || best[i] > res[res.length - 1].score) {
      res.push({ i, score: best[i] }); res.sort((a, b) => b.score - a.score); if (res.length > top) res.pop();
    }
  }
  return res;
}

// Score of one indexed card against the camera picture (-1..1), for ranking cards that are already known candidates.
function scoreArt(idx, descs, i) {
  const list = Array.isArray(descs) ? descs : [descs]; let best = -2;
  for (const q of list) {
    let qn = 0, d = 0; const o = i * ART_DIM;
    for (let j = 0; j < ART_DIM; j++) { qn += q[j] * q[j]; d += q[j] * idx.vecs[o + j]; }
    best = Math.max(best, d / ((Math.sqrt(qn) || 1) * idx.norms[i]));
  }
  return best;
}

// Where a card sits in the artwork index: by its pokemontcg.io id or its English TCGdex id (byId keys "tcgdex:<id>"), or failing
// both by name + number, which finds the same card and any reprints of it. `byKey` maps artKey(name, number) to index places.
const artKey = (name, number) => `${String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${bareNumber(String(number || '').toUpperCase())}`;
function artPlaces(c, byId, byKey) {
  const out = [];
  for (const ref of (c && c.refs) || []) {
    const k = ref.src === 'ptcg' ? ref.id : ref.src === 'tcgdex' && (!ref.lang || ref.lang === 'en') ? 'tcgdex:' + ref.id : null;
    if (k && byId.has(k) && !out.includes(byId.get(k))) out.push(byId.get(k));
  }
  if (!out.length && byKey && c && (!c.lang || c.lang === 'en')) out.push(...(byKey.get(artKey(c.name, c.number)) || []));
  return out;
}
// Does the artwork back up a card found by its number? `top` is the artwork's closest look-alikes (from matchArt).
// Returns the cards that are among the look-alikes, best first ([] = the picture disagrees), or null when none of the cards
// is in the index, so the picture can't tell. A misread number almost never lands on
// a card that is also among the 40 closest pictures out of ~20k, while the right card nearly always is.
const ART_CONFIRM_N = 40;
function artConfirm(cards, top, byId, byKey) {
  const rank = new Map((top || []).map((x, k) => [x.i, k]));
  let checkable = false; const hits = [];
  for (const c of cards || []) {
    let k = Infinity;
    for (const i of artPlaces(c, byId, byKey)) { checkable = true; if (rank.has(i)) k = Math.min(k, rank.get(i)); }
    if (k < Infinity) hits.push({ c, k });
  }
  return checkable ? hits.sort((a, b) => a.k - b.k).map(x => x.c) : null;
}

// ---- Straightening a card ----------------------------------------------------------------------------------------
// findQuad: given a picture (RGBA) and a rough box where the card should be, find the card's four real corners by locating
// its outer edge on each side. warpQuad: stretch those four corners out to a flat upright rectangle.
function fitLine(pts) {   // pts: [along, across]; fits across = m*along + b, ignoring outliers
  let use = pts, fit = null;
  for (let pass = 0; pass < 3; pass++) {
    const n = use.length; if (n < 4) return null;
    let su = 0, sv = 0, suu = 0, suv = 0;
    for (const [u, v] of use) { su += u; sv += v; suu += u * u; suv += u * v; }
    const den = n * suu - su * su; if (Math.abs(den) < 1e-9) return null;
    const m = (n * suv - su * sv) / den, b = (sv - m * su) / n;
    const res = pts.map(([u, v]) => Math.abs(v - (m * u + b))), sorted = [...res].sort((x, y) => x - y);
    const tol = Math.max(1.5, sorted[sorted.length >> 1] * 2.5);
    use = pts.filter((p, i) => res[i] <= tol); fit = { m, b, n: use.length };
  }
  return fit.n >= 5 ? fit : null;
}
function findQuad(p, w, h, rect) {
  const at = (x, y) => (Math.max(0, Math.min(h - 1, Math.round(y))) * w + Math.max(0, Math.min(w - 1, Math.round(x)))) * 4;
  const jump = (x0, y0, x1, y1) => { const a = at(x0, y0), b = at(x1, y1); return Math.abs(p[a] - p[b]) + Math.abs(p[a + 1] - p[b + 1]) + Math.abs(p[a + 2] - p[b + 2]); };
  const gap = 2, band = 0.1;
  // from outside going in, the first strong colour change is the card's outer edge
  const edge = (cx, cy, dx, dy, L) => {
    let mx = 0; const js = [];
    for (let k = -L; k <= L; k++) { const x = cx + k * dx, y = cy + k * dy, j = jump(x - gap * dx, y - gap * dy, x + gap * dx, y + gap * dy); js.push(j); if (j > mx) mx = j; }
    if (mx < 40) return null;
    for (let i = 0; i < js.length; i++) if (js[i] >= mx * 0.6) return i - L;
    return null;
  };
  const side = (n, mk) => { const pts = []; for (let i = 0; i < n; i++) { const t = 0.12 + 0.76 * i / (n - 1), q = mk(t); const k = edge(q[0], q[1], q[2], q[3], q[4]); if (k !== null) pts.push([q[5], q[6] + k * (q[2] ? q[2] : q[3]) * 1]); } return fitLine(pts); };
  const { x, y, w: rw, h: rh } = rect, Lh = Math.round(band * rh), Lw = Math.round(band * rw), N = 14;
  // [centre x, centre y, inward dx, inward dy, half-length, along, across-centre]
  const top = side(N, t => [x + t * rw, y, 0, 1, Lh, x + t * rw, y]);
  const bot = side(N, t => [x + t * rw, y + rh, 0, -1, Lh, x + t * rw, y + rh]);
  const lef = side(N, t => [x, y + t * rh, 1, 0, Lw, y + t * rh, x]);
  const rig = side(N, t => [x + rw, y + t * rh, -1, 0, Lw, y + t * rh, x + rw]);
  if (!top || !bot || !lef || !rig) return null;
  const corner = (H, V) => { const X = (V.m * H.b + V.b) / (1 - V.m * H.m); return [X, H.m * X + H.b]; };
  const q = [corner(top, lef), corner(top, rig), corner(bot, rig), corner(bot, lef)];
  const want = [[x, y], [x + rw, y], [x + rw, y + rh], [x, y + rh]];
  for (let i = 0; i < 4; i++) if (!isFinite(q[i][0]) || Math.abs(q[i][0] - want[i][0]) > rw * 0.2 || Math.abs(q[i][1] - want[i][1]) > rh * 0.2) return null;
  return q;
}
function warpQuad(p, w, h, q, dw, dh) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1 || 1e-9, g = (dx3 * dy2 - dx2 * dy3) / den, hh = (dx1 * dy3 - dx3 * dy1) / den;
  const a = x1 - x0 + g * x1, b = x3 - x0 + hh * x3, d = y1 - y0 + g * y1, e = y3 - y0 + hh * y3;
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let j = 0; j < dh; j++) {
    const t = j / (dh - 1);
    for (let i = 0; i < dw; i++) {
      const s = i / (dw - 1), k = g * s + hh * t + 1, X = (a * s + b * t + x0) / k, Y = (d * s + e * t + y0) / k;
      const fx = Math.max(0, Math.min(w - 1.001, X)), fy = Math.max(0, Math.min(h - 1.001, Y)), ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy;
      const o = (j * dw + i) * 4, p00 = (iy * w + ix) * 4, p10 = p00 + 4, p01 = p00 + w * 4, p11 = p01 + 4;
      for (let c = 0; c < 4; c++) out[o + c] = (p[p00 + c] * (1 - ax) + p[p10 + c] * ax) * (1 - ay) + (p[p01 + c] * (1 - ax) + p[p11 + c] * ax) * ay;
    }
  }
  return out;
}

if (typeof module !== 'undefined') {
  module.exports = { APP_VERSION, borrowedArt, tcgdexIdFromImage, cardPlaceholder, HIST_DAILY, histPrices, histAdd, histSeries, histChange, histSvg, byCardNumber, amazonUrl, careQuery, tcgdexSetId, ownedBySet, ownsCard, ebayUrl, priceCheck, printingHelp, scoreArt, artConfirm, artKey, artPlaces, ART_CONFIRM_N, findQuad, warpQuad, fitLine, ART_W, ART_H, ART_DIM, describeCard, artIndex, matchArt, editDistance, nameScore, rankByName, imageAlternates, preferredImage, splitQuery,  topPrice, topCards, cleanDigits, parseNumber, numberVariants, bareNumber, nameWords, variantName, fromTcgdex, fromPtcg,
    mergeCards, priceDate, matchNumber, matchName, ptcgQuery, cardKey, regionFromLangs, cmList, AFFILIATE, affiliateOn, affiliateUrl, tcgplayerUrl, condValue, unitValue, qtyOf, condOf, toCsv,
    parseSetCodes, narrowBySet, adaptiveBinarize, sharpness, tallyVote, parseSlabLabel, narrowBySetName };
}

/* ================= App ================= */
if (typeof document !== 'undefined') {
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n, cur = 'USD') => num(n) != null ? n.toLocaleString(undefined, { style: 'currency', currency: cur }) : '—';
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const moneyZ = (n, cur = 'USD') => (num(n) || 0).toLocaleString(undefined, { style: 'currency', currency: cur });
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  function toast(t, ms = 2600) {
    const el = $('#toast'); el.textContent = t; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
  }
  const TABS = ['home', 'explore', 'collection', 'settings'];
  const SUBPAGES = { recents: 'home', top10: 'explore', sets: 'collection', setview: 'collection', wants: 'collection', binder: 'collection', allsets: 'explore' };   // pages opened from a tab; the tab bar stays and highlights their parent
  let lastTab = 'home', curView = 'home', scrollMem = null;
  function show(view) {
    // Opening a card from a list remembers where you were, so Back lands on the same spot instead of the top.
    const from = curView, fromEl = $('#' + from);
    if ((view === 'result' || view === 'camera') && from !== 'result' && from !== 'camera' && fromEl)
      scrollMem = { view: from, y: window.scrollY, inner: fromEl.scrollTop };
    curView = view;
    if (view !== 'result' && typeof nudgeHide === 'function') try { nudgeHide(); } catch (e) {}
    for (const v of [...TABS, ...Object.keys(SUBPAGES), 'camera', 'result']) $('#' + v).hidden = v !== view;
    const isTab = TABS.includes(view) || view in SUBPAGES;
    $('#tabs').hidden = !isTab;
    if (isTab) {
      lastTab = view;
      document.querySelectorAll('#tabs [data-tab]').forEach(b => {
        if (b.dataset.tab === (SUBPAGES[view] || view)) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      });
      if (view === 'home') renderHome();
      if (view === 'collection') { renderCol(); paintHomeSet().then(setsNote).catch(() => {}); }
      if (view === 'recents') renderRecents();
      if (view === 'settings') { renderLog(); paintBackup(); }
      if (view === 'sets') renderSets();
      if (view === 'binder') renderBinder();
      if (view === 'setview') renderSetView();
      if (view === 'allsets') renderAllSets();
      if (view === 'wants') { renderWants(); refreshWants(); paintAlerts(); }
    }
    window.scrollTo(0, 0);
    document.querySelectorAll('.tabview').forEach(v => { v.scrollTop = 0; });
    $('#result').scrollTop = 0;
    if (scrollMem && scrollMem.view === view && (from === 'result' || from === 'camera')) {
      const m = scrollMem, el = $('#' + view), put = () => { if (curView !== view) return; window.scrollTo(0, m.y); if (el) el.scrollTop = m.inner; };
      put(); requestAnimationFrame(put); setTimeout(put, 250);   // again once the list and its pictures have laid out
    }
    if (view !== 'result' && view !== 'camera') scrollMem = null;
  }
  const shortDate = d => { const t = d ? new Date(String(d).slice(0, 10) + 'T12:00:00') : null; return t && !isNaN(t) ? t.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''; };

  /* ---------- Network ---------- */
  const cache = new Map();
  async function getJSON(url, ms = 12000) {
    if (cache.has(url)) return cache.get(url);
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    const p = fetch(url, { signal: ctl.signal }).then(r => {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).finally(() => clearTimeout(t));
    cache.set(url, p);
    p.catch(() => cache.delete(url));
    return p;
  }
  const sourceErrors = { ptcg: null, tcgdex: null };
  function noteErr(src, e) { sourceErrors[src] = (e && e.name === 'AbortError') ? 'timed out' : ((e && e.message) || 'failed'); console.warn(src, e); }

  // pokemontcg.io is being retired (keys stop working on 1 March 2027) and fails often until then. TCGdex is the main source;
  // pokemontcg.io only adds to it. After two failures in a row it's left alone for ten minutes, and after the cut-off for good.
  let ptcgFails = 0, ptcgRestAt = 0;
  const ptcgOn = () => Date.now() < PTCG_END && Date.now() >= ptcgRestAt;
  function ptcgGet(url, ms) {
    if (!ptcgOn()) return Promise.reject(new Error('pokemontcg.io is off'));
    return getJSON(url, ms).then(r => { ptcgFails = 0; return r; },
      e => { if (++ptcgFails >= 2) { ptcgFails = 0; ptcgRestAt = Date.now() + 10 * 60e3; } throw e; });
  }

  // TCGdex set sizes per language, cached for a day.
  const setsPs = {};
  function tcgdexSets(lang = 'en') {
    if (!setsPs[lang]) {
      setsPs[lang] = (async () => {
        const key = lang === 'en' ? 'tcgdex-sets' : 'tcgdex-sets-' + lang;
        try { const c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && Date.now() - c.t < 864e5) return new Map(c.v); } catch (e) {}
        const list = await getJSON(`${tcgBase(lang)}/sets`);
        const v = (list || []).map(st => [st.id, { name: st.name, official: (st.cardCount || {}).official, total: (st.cardCount || {}).total }]);
        try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), v })); } catch (e) {}
        return new Map(v);
      })().catch(e => { delete setsPs[lang]; throw e; });
    }
    return setsPs[lang];
  }

  async function ptcgSearch(ni, words) {
    const q = ptcgQuery(ni, words);
    const url = `${PTCG}/cards?q=${encodeURIComponent(q)}&pageSize=30&orderBy=-set.releaseDate`;
    const r = await ptcgGet(url, 15000);
    sourceErrors.ptcg = null;
    return ((r && r.data) || []).map(fromPtcg);
  }

  // The set list for the "top cards" drop-down: our daily snapshot, or TCGdex's own list if the snapshot can't be read.
  let allSetsP = null;
  function allSets() {
    if (!allSetsP) {
      allSetsP = (async () => {
        try { const snap = await getJSON('data/sets.json', 8000); if (snap && snap.sets && snap.sets.length) return snap.sets; } catch (e) {}
        return [...await tcgdexSets()].map(([id, st]) => ({ id, name: st.name }));
      })().catch(e => { allSetsP = null; throw e; });
    }
    return allSetsP;
  }
  // Every card in a TCGdex set, with prices (one request per card, a few at a time).
  async function setCards(setId) {
    const set = await getJSON(`${TCGDEX}/sets/${encodeURIComponent(setId)}`, 15000);
    const ids = ((set && set.cards) || []).map(c => c.id), out = [];
    let i = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (i < ids.length) { const c = await getJSON(`${TCGDEX}/cards/${encodeURIComponent(ids[i++])}`, 15000).catch(() => null); if (c) out.push(fromTcgdex(c)); }
    }));
    return out;
  }

  // The most valuable cards of a set: our prebuilt snapshot (a few KB, instant), or the live API if the snapshot is missing.
  async function setTop(st, onLive) {
    try {
      const snap = await getJSON(`data/top/${encodeURIComponent(st.id)}.json`, 10000);
      if (snap && snap.cards) return { cards: snap.cards, updated: snap.updated, live: false };   // an empty list means no prices are published for the set yet
    } catch (e) {}
    if (onLive) onLive();
    return { cards: await setCards(st.id), updated: '', live: true };
  }

  async function tcgdexSearch(ni, words, lang = 'en') {
    const base = tcgBase(lang);
    let brief = [];
    if (ni) {
      // TCGdex's `localId=eq:N` search now returns nothing, so look cards up by id (set id + number) when the set size is known,
      // and otherwise search by name + number and keep exact number matches.
      const T = totalDigits(ni.total), numeric = T && !/^[A-Z]/i.test(String(ni.total)), bare = bareNumber(ni.num);
      const sets = numeric ? await tcgdexSets(lang).catch(() => null) : null;
      if (sets) {
        const sids = [...sets].filter(([, st]) => String(st.official) === T || String(st.total) === T).map(([id]) => id);
        const got = await Promise.all(sids.flatMap(sid => numberVariants(ni.num).map(v =>
          getJSON(`${base}/cards/${encodeURIComponent(sid + '-' + v)}`).catch(() => null))));
        brief = got.filter(Boolean).map(c => ({ id: c.id, localId: c.localId, name: c.name }));
      }
      if (!brief.length && words && words.length) {
        const lists = await Promise.all(words.map(w =>
          getJSON(`${base}/cards?name=${encodeURIComponent(w)}&localId=${encodeURIComponent(bare)}`).catch(() => [])));
        brief = lists.flat().filter(b => b && bareNumber(b.localId) === bare);
        if (sets) brief = brief.filter(b => {
          const sid = b.id.slice(0, b.id.length - String(b.localId).length - 1), st = sets.get(sid);
          return st && (String(st.official) === T || String(st.total) === T);
        });
      }
      if (words && words.length) {
        const ws = words.map(w => w.toLowerCase());
        const named = brief.filter(b => ws.some(w => String(b.name).toLowerCase().includes(w)));
        if (named.length || !ni.total) brief = named;
      }
    } else if (words && words.length) {
      brief = (await getJSON(`${base}/cards?name=${encodeURIComponent(words[0])}&pagination:page=1&pagination:itemsPerPage=40`)) || [];
    }
    const seen = new Set();
    brief = brief.filter(b => b && !seen.has(b.id) && seen.add(b.id)).slice(0, ni ? 8 : 40);
    sourceErrors.tcgdex = null;
    if (!ni) return brief.map(b => ({ ...fromTcgdex({ ...b, set: null }, lang), partial: true }));
    const full = await Promise.all(brief.map(b => getJSON(`${base}/cards/${encodeURIComponent(b.id)}`).catch(() => null)));
    return full.filter(Boolean).map(x => fromTcgdex(x, lang));
  }

  // Search one non-English language on TCGdex.
  async function langSearch(ni, words, lang) {
    const found = await tcgdexSearch(ni, words, lang);
    if (!ni) return found; // name-only results are partial and can't be number-checked yet
    let cards = matchNumber(found.filter(c => !c.partial), ni);
    if (words && words.length) cards = matchName(cards, words);
    return cards;
  }
  // Try every other language at once; used when no English card matches.
  async function lookupOtherLanguages(ni, words) {
    if (ni && (!ni.total || /^[A-Z]/i.test(String(ni.total)))) return [];
    const lists = await Promise.allSettled(LANGS.map(l => langSearch(ni, words, l)));
    return lists.flatMap(x => x.status === 'fulfilled' ? x.value : []);
  }

  // Look a card up in both sources at once and merge. `lang`: leave empty for English first, then other languages if nothing matches.
  // When TCGdex already has the card, pokemontcg.io gets only a moment longer, so a slow or dying pokemontcg.io never holds up a scan.
  const settle = p => p.then(value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }));
  const PTCG_GRACE = 0;   // once TCGdex has the card, don't wait for pokemontcg.io (slow, weeks-old prices, ends March 2027): use it only if it has already answered
  async function lookup(ni, words, lang) {
    if (lang && lang !== 'en') return langSearch(ni, words, lang);
    const pP = settle(ptcgSearch(ni, words)), b = await settle(tcgdexSearch(ni, words));
    const have = b.status === 'fulfilled' && ni && matchNumber(b.value.filter(c => !c.partial), ni).length > 0;
    const a = have ? await Promise.race([pP, new Promise(r => setTimeout(() => r({ status: 'skipped' }), PTCG_GRACE))]) : await pP;
    if (a.status === 'rejected' && ptcgOn()) noteErr('ptcg', a.reason);
    if (b.status === 'rejected') noteErr('tcgdex', b.reason);
    if (a.status === 'rejected' && b.status === 'rejected') throw new Error('offline');
    let cards = mergeCards([...(a.value || []), ...(b.value || [])].filter(c => !c.partial));
    const partial = (b.value || []).filter(c => c.partial);
    if (ni) cards = matchNumber(cards, ni);
    cards = matchName(cards, words);
    if (!ni && !cards.length && partial.length) return partial; // name-only search when pokemontcg.io is down
    if (!cards.length && !lang && (ni || (words && words.length))) {
      const other = await lookupOtherLanguages(ni, words).catch(() => []);
      if (other.length) return other;
    }
    return cards;
  }

  // Refresh one saved/picked card from whichever sources it came from. `onUpdate` fires as soon as each source answers,
  // so one slow source (pokemontcg.io is often slow) doesn't hold up the prices from the other.
  // A card known only by its pokemontcg.io id (saved before TCGdex was the main source) is also looked up on TCGdex by
  // name and number (`card` gives them), so it keeps getting fresh prices after pokemontcg.io is gone.
  async function refreshCard(refs, onUpdate, card) {
    const got = [], jobs = refs.map(async r => {
      const c = await (r.src === 'ptcg'
        ? ptcgGet(`${PTCG}/cards/${encodeURIComponent(r.id)}`, 8000).then(x => fromPtcg(x && x.data))
        : getJSON(`${tcgBase(r.lang)}/cards/${encodeURIComponent(r.id)}`, 8000).then(x => fromTcgdex(x, r.lang || 'en'))).catch(() => null);
      if (c) { got.push(c); if (onUpdate) onUpdate(mergeCards(got)[0]); }
    });
    if (card && card.name && card.number && (!card.lang || card.lang === 'en') && !refs.some(r => r.src === 'tcgdex')) jobs.push((async () => {
      const found = await tcgdexSearch({ num: String(card.number), total: card.total ? String(card.total) : null }, [String(card.name).split(' ')[0]]).catch(() => []);
      const same = found.filter(c => !c.partial && cardKey(c) === cardKey(card));
      if (same.length === 1) { got.push(same[0]); if (onUpdate) onUpdate(mergeCards(got)[0]); }
    })());
    await Promise.all(jobs);
    return mergeCards(got)[0] || null;
  }

  /* ---------- Text reader ---------- */
  let worker = null, workerP = null;
  function getWorker() {
    if (worker) return Promise.resolve(worker);
    if (!workerP) {
      if (!window.Tesseract) return Promise.reject(new Error('The text reader didn’t load. Check your connection and reload.'));
      // The text reader's files are served from this site (vendor/tesseract, copied from npm by the "Vendor Tesseract"
      // job), not a CDN; only the English language data (a data file, not code) still comes from jsDelivr.
      const T = p => new URL('vendor/tesseract/' + p, location.href).href;
      workerP = Tesseract.createWorker('eng', 1, { workerPath: T('dist/worker.min.js'), corePath: T('core'), workerBlobURL: false }).then(w => (worker = w)).catch(e => { workerP = null; throw e; });
    }
    return workerP;
  }

  /* ---------- Camera ---------- */
  let stream = null, scanning = false, loopTimer = null, torchOn = false, startedAt = 0;
  let votes = [], forceRead = false, bestSharp = 0, blurSkips = 0, cycle = 0, attempt = 0, good = null, goodMiss = 0, curParams = '', slabSeen = false;
  const tried = new Map();
  const DEBUG = /[?&]debug\b/.test((typeof location !== 'undefined' && location.search) || '');
  // The number is bottom-left on modern cards and bottom-right on older ones. Image treatments: plain contrast stretch, local-contrast
  // black/white (glare, uneven light), inverted (light text on dark cards) and a finer local-contrast pass (thin text).
  const COMBOS = [
    { x: 0, mode: 'stretch' }, { x: 0.42, mode: 'stretch' }, { x: 0, mode: 'adaptive' }, { x: 0.42, mode: 'adaptive' },
    { x: 0, mode: 'invert' }, { x: 0.42, mode: 'invert' }, { x: 0, mode: 'adaptive2' }, { x: 0.42, mode: 'adaptive2' }
  ];
  const NUM_CHARS = '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ';

  function setGuide(state) { $('#guide').className = 'guide ' + state; }
  // Scan progress: 0 = looking for the number, 1 = number read, 2 = matching/pricing, 3 = done.
  function setSteps(n) {
    document.querySelectorAll('#camSteps li').forEach(li => {
      const s = +li.dataset.s;
      li.className = s <= n ? 'done' : (s === n + 1 ? 'on' : '');
    });
  }
  function camMode(found) {
    $('#camPill').hidden = !!found; $('#matchPill').hidden = !found;
  }
  const scanLang = () => $('#scanLang').value || undefined;
  function camStatus(t, sub, spin = true) {
    $('#camStatus').textContent = t;
    if (sub !== undefined) $('#camRead').textContent = sub;
    $('#camSpin').hidden = !spin;
  }

  async function openCamera() {
    show('camera');
    binder.on = binder.next; binder.next = false; binder.needEmpty = false; keptCard = null;
    $('#camera').classList.toggle('binder', binder.on); $('#binderDone').hidden = !binder.on; paintBinderCount();
    loadArt();   // the artwork index (for picture matching and checking number reads) loads while the camera warms up
    $('#camPicker').innerHTML = ''; $('#camera').classList.remove('picking'); $('#freeze').hidden = true; setGuide('searching'); $('#camType').hidden = false; $('#camShot').hidden = false;
    camMode(false); setSteps(0);
    const last = recent[0];
    $('#camLast').hidden = !last; if (last) $('#camLastImg').src = last.thumb || last.image || '';
    camStatus('Starting camera…', '');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camStatus('This browser can’t use the camera here.', 'Open the site over https in Safari or Chrome.', false);
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }
      });
    } catch (e) {
      camStatus('Camera access was blocked.', 'Allow camera access for this site in your browser settings, then try again.', false);
      return;
    }
    const v = $('#video');
    v.srcObject = stream;
    try { await v.play(); } catch (e) {}
    const track = stream.getVideoTracks()[0];
    try {
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      // Changing camera settings makes some phones restart the picture (a visible flash), so only do it when the camera isn't already on continuous focus.
      const cur = track.getSettings ? track.getSettings().focusMode : null;
      if (caps.focusMode && caps.focusMode.includes('continuous') && cur !== 'continuous') await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      $('#torch').hidden = !caps.torch;
    } catch (e) {}

    // The camera needs about a second to switch to full size and finish focusing, and those warm-up frames look like flashes.
    // Keep the screen black ("Starting camera…") until it has settled, then fade the sharp picture in.
    await new Promise(res => {
      let done = false; const fin = () => { if (!done) { done = true; res(); } };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => setTimeout(fin, 900));
      setTimeout(fin, 2200);   // never wait longer than this
    });
    if (!stream) return;
    v.classList.add('live');
    camStatus('Loading the text reader…', 'First time only, takes a few seconds');
    try { await getWorker(); } catch (e) { camStatus('Couldn’t load the text reader.', e.message || '', false); return; }
    if (!stream) return;
    tcgdexSets().catch(() => {});
    camStatus('Fit the card inside the box', 'Checking for the card number…');
    scanning = true; votes = []; forceRead = false; bestSharp = 0; blurSkips = 0; good = null; goodMiss = 0; slabSeen = false; startedAt = Date.now(); liveBest = null; tried.clear(); steadyN = 0; nearlyN = 0; prevLook = null;
    loop();
  }

  function closeCamera() {
    scanning = false; clearTimeout(loopTimer);
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; torchOn = false; $('#torch').classList.remove('on');
    $('#video').srcObject = null; $('#video').classList.remove('live');
  }

  // Scanning works from a still picture: watch for the card lining up and holding steady, take a snapshot, freeze it,
  // and do all the reading on that picture, so nobody has to hold the card while the camera focuses.
  let snapEl = null, steadyN = 0, nearlyN = 0, prevLook = null, coolUntil = 0, busyAvg = 0, cardSeenAt = 0;
  const BUSY_T = 6;   // busyness above which the background tip shows (fake camera: plain table 0, noisy wood grain 11)
  const SRC = () => snapEl || $('#video');
  const srcW = v => v.videoWidth || v.width, srcH = v => v.videoHeight || v.height;
  function takeSnap() {
    const v = $('#video'); if (!v.videoWidth) return null;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return c;
  }
  // Fine detail where it matters: the number strip along the bottom and the name along the top, at a size where a little
  // hand-shake blur shows (a whole-card thumbnail hides it).
  function detailSharp(v, r) {
    const t = detailSharp.c || (detailSharp.c = document.createElement('canvas')), w = 360;
    let sum = 0;
    for (const [fy, fh] of [[0.85, 0.145], [0.015, 0.11]]) {
      const h = Math.max(8, Math.round(w * fh * r.h / r.w)); t.width = w; t.height = h;
      const ctx = t.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(v, r.x, r.y + fy * r.h, r.w, fh * r.h, 0, 0, w, h);
      const p = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
      for (let i = 0; i < g.length; i++) g[i] = 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
      sum += sharpness(g, w, h);
    }
    return sum;
  }
  const nextFrame = v => new Promise(res => {
    let done = false; const fin = () => { if (!done) { done = true; res(); } };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(fin);
    setTimeout(fin, 80);
  });
  // Up to five frames (about half a second), keep the sharpest: shaky hands blur some frames much more than others.
  async function takeBestSnap() {
    const r = guideInVideo(), v = $('#video'); let best = null, bs = -1;
    for (let i = 0; i < 3; i++) {
      if (i) await nextFrame(v);
      if (!v.videoWidth) return best;
      const s = r ? detailSharp(v, r) : 0;
      if (s > bs) { const c = takeSnap(); if (!c) return best; bs = s; best = c; }
      if (!r) break;
    }
    return best;
  }
  // Cheap look at the live video around the guide box: do all four edges of a card sit on the box, is it holding still, is it sharp?
  // The picture is the box plus a margin (80x110, the box is the middle 64x88). A card edge shows up as a colour jump between
  // a thin band just inside the box edge and one just outside it.
  const LK_W = 80, LK_H = 110, LK_X = 8, LK_Y = 11, LK_GW = 64, LK_GH = 88, LK_OFF = 4;
  function lookAtGuide() {
    const r = guideInVideo(); if (!r) return null;
    const v = $('#video'), c = lookAtGuide.c || (lookAtGuide.c = document.createElement('canvas'));
    c.width = LK_W; c.height = LK_H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, r.x - r.w * 0.125, r.y - r.h * 0.125, r.w * 1.25, r.h * 1.25, 0, 0, LK_W, LK_H);
    const p = ctx.getImageData(0, 0, LK_W, LK_H).data, g = new Uint8Array(LK_W * LK_H);
    for (let i = 0; i < g.length; i++) g[i] = 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
    const px = (x, y) => (y * LK_W + x) * 4;
    const jump = (xa, ya, xb, yb) => { const a = px(xa, ya), b = px(xb, yb); return Math.abs(p[a] - p[b]) + Math.abs(p[a + 1] - p[b + 1]) + Math.abs(p[a + 2] - p[b + 2]); };
    const side = (n, f) => { let hit = 0; for (let i = 0; i < n; i++) if (f(i) > 45) hit++; return hit / n; };
    const x0 = LK_X, x1 = LK_X + LK_GW - 1, y0 = LK_Y, y1 = LK_Y + LK_GH - 1, o = LK_OFF, m = 6;
    const edges = {
      top: side(LK_GW - 2 * m, i => jump(x0 + m + i, y0 + o, x0 + m + i, y0 - o)),
      bottom: side(LK_GW - 2 * m, i => jump(x0 + m + i, y1 - o, x0 + m + i, y1 + o)),
      left: side(LK_GH - 2 * m, i => jump(x0 + o, y0 + m + i, x0 - o, y0 + m + i)),
      right: side(LK_GH - 2 * m, i => jump(x1 - o, y0 + m + i, x1 + o, y0 + m + i))
    };
    // Lighting inside the box (away from the edges): blown-out glare, or too dark to read.
    let glare = 0, lum = 0, cnt = 0;
    for (let y = y0 + 8; y <= y1 - 8; y++) for (let x = x0 + 6; x <= x1 - 6; x++) {
      const i = (y * LK_W + x) * 4; cnt++; lum += g[y * LK_W + x];
      if (p[i] >= 250 && p[i + 1] >= 250 && p[i + 2] >= 250) glare++;
    }
    // How busy the surface around the box is (mean brightness change between neighbouring pixels, outside the card's edges):
    // wood grain, patterned cloth or clutter hide the card's edges.
    let busy = 0, bn = 0;
    for (let y = 1; y < LK_H - 1; y++) for (let x = 1; x < LK_W - 1; x++) {
      if (x > x0 - o - 3 && x < x1 + o + 3 && y > y0 - o - 3 && y < y1 + o + 3) continue;
      const i = y * LK_W + x; busy += Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + LK_W] - g[i - LK_W]); bn++;
    }
    let diff = 99;
    if (prevLook) { diff = 0; for (let i = 0; i < g.length; i++) diff += Math.abs(g[i] - prevLook[i]); diff /= g.length; }
    prevLook = g;
    return { edges, diff, sharp: sharpness(g, LK_W, LK_H), glare: glare / cnt, lum: lum / cnt, busy: bn ? busy / bn : 0 };
  }
  let probeAt = 0, probeMs = 0, liveBest = null;   // liveBest: best live artwork match while waiting (scan log)
  async function loop() {
    if (!scanning) return;
    try {
      if (forceRead) { forceRead = false; await analyseSnap(true); }
      else if (Date.now() < coolUntil) await liveStep();
      else {
        const lk = lookAtGuide();
        if (lk) {
          bestSharp = Math.max(lk.sharp, bestSharp * 0.98);
          busyAvg = busyAvg * 0.8 + lk.busy * 0.2;
          if (DEBUG) window._lk = { ...lk, busyAvg };
          const e = lk.edges, weak = Object.keys(e).filter(k => e[k] < 0.6);
          const still = lk.diff < 4, sharp = lk.sharp >= bestSharp * 0.8;
          // Glare tip only once a card has sat in the box unread for 3 s: white trainer cards and bright borders read as
          // "blown out" too, and those read fine, so an early tip would be wrong.
          if (weak.length === 4) cardSeenAt = 0; else if (!cardSeenAt) cardSeenAt = Date.now();
          const light = binder.on && binder.needEmpty ? 'Added — take it away and put the next card in the box'
            : keptCard ? (binder.on ? 'Skipped — put the next card in the box' : 'Saved to recent scans — put the next card in the box')
            : lk.glare > 0.12 && cardSeenAt && Date.now() - Math.max(cardSeenAt, startedAt) > 3000 ? 'Glare on the card — tilt it a little'
            : lk.lum < 45 ? ($('#torch').hidden ? 'Too dark — find more light' : 'Too dark — tap the light button') : '';
          // No need to line the card up exactly: a few times a second, while something sits in the box fairly still and sharp,
          // check its artwork; when it clearly matches one card, take the picture now (the instant guess shows it at once).
          const calm = lk.diff < 7 && lk.sharp >= bestSharp * 0.7;
          if (art && weak.length < 4 && calm && !(binder.on && binder.needEmpty) && !keptCard && Date.now() - probeAt > 450) {
            probeAt = Date.now();
            let hit = null; try { hit = instantPick(LIVE_CROPS); } catch (x) {}
            probeMs = Date.now() - probeAt;
            if (probeMs > 250) probeAt += probeMs * 2;   // a slow phone: check less often so the camera stays smooth
            if (hit && scanning) { nearlyN = 0; steadyN = 0; await analyseSnap(false); if (scanning) loopTimer = setTimeout(loop, 90); return; }
          }
          // A busy or card-coloured background can hide an edge or two: if the card is held still and sharp anyway, take the picture.
          nearlyN = weak.length && weak.length <= 2 && still && sharp ? nearlyN + 1 : 0;
          if (weak.length && nearlyN >= 2) { nearlyN = 0; steadyN = 0; await analyseSnap(false); }
          else if (weak.length) {
            steadyN = 0; setGuide('searching');
            if (weak.length === 4) { binder.needEmpty = false; keptCard = null; }   // the last card was taken away
            const none = weak.length === 4, tip = none ? 'Put a card in the box' : art ? 'Hold it still — it doesn’t have to fit the box exactly' : `Line up the ${weak.join(' and ')} edge${weak.length > 1 ? 's' : ''} of the card with the box`;
            // A busy surface is the usual reason an edge won't show: after a few seconds, suggest a plain one.
            const busyTip = !none && busyAvg > BUSY_T && Date.now() - startedAt > 4000 ? 'Busy background — a plain, dark surface works best' : '';
            camStatus(none ? 'Line up the card' : 'Almost — fit the card to the box', !none && (light || busyTip) || tip);
            await liveStep();
          } else if (!still || !sharp) { steadyN = 0; setGuide('reading'); camStatus(still ? 'Focusing…' : 'Lined up — hold it a moment', light || 'Taking a picture when it’s steady and sharp'); await liveStep(); }
          else if (++steadyN >= 2) { steadyN = 0; await analyseSnap(false); }
          else { setGuide('reading'); camStatus('Lined up — hold it…', 'Taking a picture'); }
        }
      }
    } catch (e) { console.warn(e); }
    if (scanning) loopTimer = setTimeout(loop, 90);
  }
  // ---- Scan log: what each snapshot read and how it went, kept on this phone so failures can be diagnosed ----
  const LOGKEY = 'cs_scanlog';
  let scanLog = [], rec = null, lastRec = null;
  try { scanLog = JSON.parse(localStorage.getItem(LOGKEY) || '[]'); } catch (e) {}
  function saveLog() {
    scanLog = scanLog.slice(0, 10);
    try { localStorage.setItem(LOGKEY, JSON.stringify(scanLog)); } catch (e) { try { scanLog.forEach(x => { x.th = ''; x.fl = ''; }); localStorage.setItem(LOGKEY, JSON.stringify(scanLog)); } catch (x) {} }
  }
  function mark(out) { if (lastRec) { lastRec.out = out; saveLog(); } }
  function thumb(c, sx, sy, sw, sh, w) {
    try {
      const t = document.createElement('canvas'); t.width = w; t.height = Math.max(1, Math.round(w * sh / sw));
      t.getContext('2d').drawImage(c, sx, sy, sw, sh, 0, 0, t.width, t.height);
      return t.toDataURL('image/jpeg', 0.55);
    } catch (e) { return ''; }
  }
  function renderLog() {
    const box = $('#scanLog'); if (!box) return;
    $('#scanLogEmpty').hidden = scanLog.length > 0;
    box.innerHTML = scanLog.map(x => `<div class="logrow">
      <div class="logimgs">${x.th ? `<img src="${esc(x.th)}" alt="">` : ''}${x.fl ? `<img src="${esc(x.fl)}" alt="">` : ''}</div>
      <div class="logtxt"><b>${esc(x.method || 'nothing')}</b> · ${esc(x.out || 'no answer yet')} · ${((x.ms || 0) / 1000).toFixed(1)}s${x.tInstant != null ? ` (shown at ${(x.tInstant / 1000).toFixed(1)}s)` : ''}${x.tRead != null ? ` (read ${(x.tRead / 1000).toFixed(1)}s${x.tLook != null ? `, lookup ${(x.tLook / 1000).toFixed(1)}s` : ''})` : ''}<br>
      <span class="dim">${x.deskew ? 'straightened' : 'not straightened'} · number: ${esc(x.num || '—')} · name: ${esc((x.words || []).join(' ') || '—')}</span><br>
      <span class="dim">artwork: ${esc((x.art || []).join(' | ') || '—')}${x.chk ? ' · ' + esc(x.chk) : ''}</span><br>
      <span class="dim">offered: ${esc((x.shown || []).join(' | ') || '—')}</span>${x.tWait != null ? `<br><span class="dim">waited ${(x.tWait / 1000).toFixed(1)}s before the picture · best live artwork: ${esc(x.live || '—')}${x.probeMs ? ' · art check ' + x.probeMs + 'ms' : ''}</span>` : ''}</div></div>`).join('');
  }
  // Plain-text copy of the log (no pictures), to paste into a message when something is slow or wrong.
  const logText = () => [`Cardside ${APP_VERSION} · ${navigator.userAgent}`, ...scanLog.map(x => [
    new Date(x.t).toLocaleString(), x.method || 'nothing', x.out || '', `total ${((x.ms || 0) / 1000).toFixed(1)}s`,
    x.tWait != null ? `waited ${(x.tWait / 1000).toFixed(1)}s` : '', x.tInstant != null ? `shown ${(x.tInstant / 1000).toFixed(1)}s` : '',
    x.tRead != null ? `read ${(x.tRead / 1000).toFixed(1)}s` : '', x.tLook != null ? `lookup ${(x.tLook / 1000).toFixed(1)}s` : '',
    x.live ? `live art ${x.live}` : '', x.probeMs ? `art check ${x.probeMs}ms` : '',
    `number ${x.num || '—'}`, `art ${(x.art || []).join(' | ') || '—'}`, x.chk || '', x.deskew ? 'straightened' : ''].filter(Boolean).join(' · '))].join('\n');
  $('#copyLog') && $('#copyLog').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(logText()); toast('Scan log copied — paste it into a message'); }
    catch (e) { toast('Couldn’t copy on this phone'); }
  });
  $('#clearLog') && $('#clearLog').addEventListener('click', () => { scanLog = []; saveLog(); renderLog(); });

  // Pull the card flat: find its four corners in the snapshot and stretch them to an upright rectangle (null if the edges can't be found).
  function deskewSnap(snap, r) {
    const s = 700 / (1.25 * r.w), ww = 700, wh = Math.round(1.25 * r.h * s), ox = r.x - 0.125 * r.w, oy = r.y - 0.125 * r.h;
    const work = document.createElement('canvas'); work.width = ww; work.height = wh;
    const wctx = work.getContext('2d', { willReadFrequently: true });
    wctx.drawImage(snap, ox, oy, 1.25 * r.w, 1.25 * r.h, 0, 0, ww, wh);
    const q = findQuad(wctx.getImageData(0, 0, ww, wh).data, ww, wh, { x: ww * 0.1, y: wh * 0.1, w: ww * 0.8, h: wh * 0.8 });
    if (!q) return null;
    const src = q.map(([u, v]) => [ox + u / s, oy + v / s]);
    const bx = Math.max(0, Math.floor(Math.min(...src.map(p => p[0]))) - 2), by = Math.max(0, Math.floor(Math.min(...src.map(p => p[1]))) - 2);
    const bx2 = Math.min(snap.width, Math.ceil(Math.max(...src.map(p => p[0]))) + 2), by2 = Math.min(snap.height, Math.ceil(Math.max(...src.map(p => p[1]))) + 2);
    const bw = bx2 - bx, bh = by2 - by; if (bw < 200 || bh < 280) return null;
    const img = snap.getContext('2d').getImageData(bx, by, bw, bh);
    const local = src.map(([x, y]) => [x - bx, y - by]), len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const dh = Math.min(1400, Math.round(Math.max(len(src[0], src[3]), len(src[1], src[2])))), dw = Math.round(dh * 63 / 88);
    if (dh < 400) return null;
    const flat = document.createElement('canvas'); flat.width = dw; flat.height = dh;
    flat.getContext('2d').putImageData(new ImageData(warpQuad(img.data, bw, bh, local, dw, dh), dw, dh), 0, 0);
    return { canvas: flat, rect: { x: 0, y: 0, w: dw, h: dh } };
  }

  // Freeze a picture of the card, then read it every way we can: number, artwork, name.
  // One pass over a picture: number (or slab label), then artwork + name together, then the name alone.
  async function readPicture(full, manual) {
    let res = null;
    try { res = await readFrame(true); } catch (e) { console.warn(e); }
    if (rec && rec.tRead == null) rec.tRead = Date.now() - rec.t;
    if (!scanning) return true;
    if (res && !rec.num) rec.num = res.slab ? 'slab ' + [res.slab.grader, res.slab.grade].filter(Boolean).join(' ') : (res.ni.total ? `${res.ni.num}/${res.ni.total}` : res.ni.num);
    if (res && (await (res.slab ? handleSlab(res, true) : handleRead(res, manual ? true : 'snap')))) return true;
    if (!scanning || !full) return !scanning;
    camStatus('Matching the artwork…', 'Comparing with every card');
    if (await fuseGuess(res)) return true;
    if (!scanning) return true;
    camStatus('Reading the name…', '');
    return await nameGuess();
  }
  async function analyseSnap(manual) {
    setGuide('snapped');
    const t0 = Date.now(), orig = await takeBestSnap(); if (!orig) return;
    const r0 = guideInVideo();
    let flat = null;
    try { flat = r0 ? deskewSnap(orig, r0) : null; } catch (e) { console.warn(e); }
    snapShow = orig;
    if (!art) await waitArt(manual ? 2500 : 4000);   // the picture check makes number reads safe and rescues cards whose text can't be read
    rec = { t: t0, tWait: startedAt ? t0 - startedAt : null, live: liveBest ? `${liveBest.name} ${liveBest.score.toFixed(2)} (gap ${liveBest.gap.toFixed(2)})` : '', probeMs, deskew: !!flat, th: r0 ? thumb(orig, Math.max(0, r0.x), Math.max(0, r0.y), r0.w, r0.h, 110) : '', fl: flat ? thumb(flat.canvas, 0, 0, flat.canvas.width, flat.canvas.height, 110) : '' };
    scanLog.unshift(rec); lastRec = rec;
    let ok = false;
    try {
      freezeFrame(); setGuide('snapped'); setSteps(1);
      camStatus('Got it — reading…', flat ? 'Card straightened' : 'Snapshot taken');
      // Instant guess: when the artwork clearly matches one card, show it straight away and check the number behind it.
      if (!manual) { if (flat) { snapEl = flat.canvas; flatR = flat.rect; } else snapEl = orig; ok = await instantGuess(); }
      // straightened card first; if that finds nothing, the plain snapshot (straightening re-samples the picture, which can soften it)
      if (!ok && flat && scanning) { snapEl = flat.canvas; flatR = flat.rect; ok = await readPicture(true, manual); }
      if (!ok && scanning) { snapEl = orig; flatR = null; if (flat) camStatus('Trying the original picture…', ''); ok = await readPicture(!flat, manual); }
    } finally {
      snapEl = null; flatR = null; snapShow = null;
      if (rec) { rec.ms = Date.now() - t0; if (!rec.method) { rec.method = 'nothing found'; rec.out = 'failed'; } saveLog(); rec = null; }
    }
    if (ok || !scanning) return;
    $('#freeze').hidden = true; setGuide('searching'); setSteps(0); prevLook = null; steadyN = 0; nearlyN = 0; coolUntil = Date.now() + 1500;
    camStatus('Couldn’t read that one', 'Keep going — it also reads the live picture');
  }
  // ---- Instant guess from the picture ----
  // The artwork match takes milliseconds, the number takes a reading plus an internet lookup. When the snapshot's artwork
  // clearly matches one card (a strong score, and well ahead of every other card: reprints share artwork, so they never
  // qualify), fetch just that card and show it; meanwhile read the number. If the number agrees the match is confirmed;
  // if it points to another card, the result switches to that card. On its own the picture is right ~92% of the time.
  const INSTANT_MIN = 0.72, INSTANT_GAP = 0.06;
  function artTop(crops) {
    if (!art) return null;
    const r = guideInVideo(); if (!r) return null;
    const top = matchArt(art.idx, describeFrame(r, crops), 6);
    if (!top.length) return null;
    const e = art.meta.cards[top[0].i];
    const rival = top.slice(1).find(x => { const o = art.meta.cards[x.i]; return o && o[4] !== (e && e[4]); });
    return { e, score: top[0].score, gap: rival ? top[0].score - rival.score : 1 };
  }
  function instantPick(crops = LOOSE_CROPS) {
    const lang = scanLang(); if (lang && lang !== 'en') return null;
    const t = artTop(crops);
    if (t && (!liveBest || t.score > liveBest.score)) liveBest = { name: t.e ? t.e[1] : '?', score: t.score, gap: t.gap };   // for the scan log
    if (!t || !t.e || !t.e[4] || t.score < INSTANT_MIN || t.gap < INSTANT_GAP) return null;
    return { e: t.e, score: t.score };
  }
  async function instantGuess() {
    let pick = null;
    try { pick = instantPick(); } catch (e) { console.warn(e); }
    if (!pick) return false;
    const t = Date.now();
    camStatus('Matching the artwork…', pick.e[1]);
    const cardP = getJSON(`${TCGDEX}/cards/${encodeURIComponent(pick.e[4])}`, 6000).then(x => x && fromTcgdex(x)).catch(() => null);
    const numP = readFrame(true).catch(() => null);   // the number, read at the same time (the reader works in the background)
    const card = await cardP;
    if (!card || !scanning) return false;
    if (rec) { rec.art = [`${pick.e[1]} ${pick.score.toFixed(2)}`]; rec.tInstant = Date.now() - rec.t; }
    await present([card], 'the artwork', 'Instant match from the picture — checking the number…');
    const shown = foundCard;
    const res = await numP;
    if (rec) rec.tRead = Date.now() - rec.t;
    const still = () => stream && !scanning && foundCard === shown;   // nobody has moved on yet
    const ni = res && res.ni && res.ni.num ? res.ni : null;
    if (rec && ni) rec.num = ni.total ? `${ni.num}/${ni.total}` : ni.num;
    if (!ni || bareNumber(ni.num) === bareNumber(card.number)) {
      if (rec) { rec.chk = ni ? 'number agrees' : 'number not read'; rec.method = 'Instant picture match'; }
      if (still()) $('#fHow').textContent = ni ? 'Matched by picture and number' : 'Matched by picture';
      return true;
    }
    // The number points elsewhere: look it up, and switch to that card if it's a real one.
    let cards = [];
    try { cards = narrowBySet(await lookup(ni, [], scanLang()), ni.setCodes); } catch (e) {}
    if (rec) { rec.chk = cards.length ? 'number disagrees — corrected' : 'number disagrees — not found, kept picture'; }
    if (cards.length && still()) {
      const same = c => String(c.name).toLowerCase() === String(card.name).toLowerCase();   // same Pokémon, other printing: prefer those
      const best = cards.some(same) ? cards.filter(same) : cards;
      await present(best.slice(0, 6), `number ${ni.num}`, 'Corrected by the card number');
    }
    return true;
  }

  // Reading the live picture frame by frame (with voting), as before the snapshots: it works whether or not the card edges are found.
  async function liveStep() {
    const r = await readFrame(false);
    if (!scanning) return;
    if (r) { await (r.slab ? handleSlab(r, false) : handleRead(r, false)); return; }
    if (Date.now() - startedAt > 6000 && Date.now() - nameTryAt > 4000 && (nameTryAt = Date.now())) await nameGuess();
  }

  let flatR = null, snapShow = null;
  function guideInVideo() {
    if (snapEl && flatR) return flatR;   // reading a straightened card: the whole picture is the card
    const v = $('#video'), vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    const c = v.getBoundingClientRect(), g = $('#guide').getBoundingClientRect();
    const s = Math.max(c.width / vw, c.height / vh);
    const ox = (vw * s - c.width) / 2, oy = (vh * s - c.height) / 2;
    return { x: (g.left - c.left + ox) / s, y: (g.top - c.top + oy) / s, w: g.width / s, h: g.height / s };
  }

  // Crop part of the card (fractions of the guide box), enlarge, grayscale and clean up.
  // mode 'stretch' = stretch the contrast; 'adaptive' = local-contrast black/white (copes with glare and uneven light).
  function grab(r, fx, fy, fw, fh, targetW, mode = 'stretch') {
    const v = SRC();
    const sx = Math.max(0, r.x + fx * r.w), sy = Math.max(0, r.y + fy * r.h);
    const sw = Math.min(srcW(v) - sx, fw * r.w), sh = Math.min(srcH(v) - sy, fh * r.h);
    const k = Math.max(1, Math.min(4, targetW / sw));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < p.length; i += 4) { const g = (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) | 0; p[i] = g; hist[g]++; }
    // stretch between the 2nd and 98th percentile
    const n = p.length / 4; let acc = 0, lo = 0, hi = 255;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.02) { lo = i; break; } }
    acc = 0; for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.02) { hi = i; break; } }
    const span = Math.max(40, hi - lo);
    for (let i = 0; i < p.length; i += 4) { const g = Math.max(0, Math.min(255, (p[i] - lo) * 255 / span)); p[i] = p[i + 1] = p[i + 2] = g; }
    if (mode === 'invert') {
      for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = 255 - p[i];
      ctx.putImageData(d, 0, 0);
      return c;
    }
    if (mode === 'adaptive' || mode === 'adaptive2') {
      const fine = mode === 'adaptive2';
      const gray = new Uint8Array(n); for (let i = 0; i < n; i++) gray[i] = p[i * 4];
      const bw = adaptiveBinarize(gray, c.width, c.height, fine ? Math.max(11, (c.height / 6) | 1) : Math.max(15, (c.height / 3) | 1), fine ? 0.92 : 0.85);
      for (let i = 0; i < n; i++) p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = bw[i];
      ctx.putImageData(d, 0, 0);
      // white margin around the text helps the reader
      const pad = 16, c2 = document.createElement('canvas');
      c2.width = c.width + pad * 2; c2.height = c.height + pad * 2;
      const x2 = c2.getContext('2d'); x2.fillStyle = '#fff'; x2.fillRect(0, 0, c2.width, c2.height); x2.drawImage(c, pad, pad);
      return c2;
    }
    ctx.putImageData(d, 0, 0);
    return c;
  }

  async function ocrData(canvas, psm, whitelist) {
    const w = await getWorker(), key = psm + '|' + whitelist;
    if (key !== curParams) { await w.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist }); curParams = key; }
    return (await w.recognize(canvas)).data;
  }
  async function ocr(canvas, psm, whitelist) { return (await ocrData(canvas, psm, whitelist)).text || ''; }

  // How sharp the number strip is right now (cheap, on a small copy), so blurry frames aren't wasted on the text reader.
  function stripSharpness(r) {
    const v = $('#video'), w = 320, h = Math.max(8, Math.round(w * 0.145 * r.h / r.w));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, r.x, r.y + 0.85 * r.h, r.w, 0.145 * r.h, 0, 0, w, h);
    const p = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
    for (let i = 0; i < g.length; i++) g[i] = 0.299 * p[i * 4] + 0.587 * p[i * 4 + 1] + 0.114 * p[i * 4 + 2];
    return sharpness(g, w, h);
  }

  // Mostly re-use the treatment that last worked; now and then try the others, look for the number anywhere in the box, or read a slab label.
  function pickStep() {
    attempt++;
    if (slabSeen && attempt % 2 === 0) return { label: true };
    if (good && attempt % 3 !== 0) return { cb: good };
    if (!good && attempt % 7 === 0) return { locate: true };
    if (!good && attempt % 7 === 4) return { label: true };
    cycle = (cycle + 1) % COMBOS.length;
    return { cb: COMBOS[cycle] };
  }

  function dbg(canvas, text) {
    if (!DEBUG) return;
    let box = $('#dbg');
    if (!box) { box = document.createElement('div'); box.id = 'dbg'; box.style.cssText = 'margin-top:8px;font:12px monospace;text-align:left'; $('.camfloat').appendChild(box); }
    canvas.style.cssText = 'width:100%;background:#fff';
    box.innerHTML = ''; box.appendChild(canvas); box.appendChild(document.createTextNode(text.replace(/\s+/g, ' ').trim()));
  }

  // Find the number wherever it is in the box (a card inside a graded slab, a card held off-centre), then zoom in on it.
  async function locateNumber(r) {
    const whole = grab(r, 0, 0, 1, 1, 1200, 'stretch');
    const data = await ocrData(whole, '11', NUM_CHARS);
    dbg(whole, 'locate: ' + (data.text || ''));
    const ws = (data.words || []).filter(x => x && x.text && x.bbox);
    for (let i = 0; i < ws.length; i++) {
      let text = '', box = null;
      for (let j = i; j < Math.min(ws.length, i + 3); j++) {
        const b = ws[j].bbox, h = b.y1 - b.y0;
        if (box && Math.abs((b.y0 + b.y1) / 2 - (box.y0 + box.y1) / 2) > h * 0.6) break; // next word is on another line
        text += ws[j].text;
        box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : { ...b };
        const ni = parseNumber(text);
        if (ni) return refineNumber(r, whole, box, ni, data.text || '');
      }
    }
    return null;
  }
  // Re-read the spot where the number was found, close up, for a cleaner result.
  async function refineNumber(r, whole, box, ni, coarseText) {
    const h = box.y1 - box.y0, W = whole.width, H = whole.height;
    const x0 = Math.max(0, box.x0 - h * 1.5), x1 = Math.min(W, box.x1 + h * 1.5), y0 = Math.max(0, box.y0 - h * 0.8), y1 = Math.min(H, box.y1 + h * 0.8);
    for (const mode of ['adaptive', 'stretch']) {
      const tight = grab(r, x0 / W, y0 / H, (x1 - x0) / W, (y1 - y0) / H, 900, mode);
      const text = await ocr(tight, '7', NUM_CHARS);
      dbg(tight, `zoom ${mode}: ${text}`);
      const better = parseNumber(text);
      if (better) { better.setCodes = parseSetCodes(text + ' ' + coarseText); return better; }
    }
    ni.setCodes = parseSetCodes(coarseText);
    return ni;
  }

  // Graded slab: the label across the top has the grade, number and name in large clean print.
  async function readLabel(r) {
    const top = grab(r, 0.03, 0, 0.94, 0.27, 1400, 'stretch');
    const text = await ocr(top, '6', '');
    dbg(top, 'label: ' + text);
    const info = parseSlabLabel(text);
    if (info.slab) slabSeen = true;
    return info.slab && (info.num || info.words.length) ? info : null;
  }

  // Read the collector number from the bottom strip. `force` (the Read now button) tries every method on this frame.
  async function readFrame(force) {
    const r = guideInVideo(); if (!r) return null;
    if (!force) {
      const sh = stripSharpness(r);
      bestSharp = Math.max(sh, bestSharp * 0.97);
      if (sh < bestSharp * 0.4 && blurSkips < 3) { blurSkips++; camStatus('Focusing…', 'Hold steady'); return null; }
      blurSkips = 0;
    }
    const steps = force ? [...(good ? [good] : []), ...COMBOS.filter(cb => cb !== good)].map(cb => ({ cb })).concat({ locate: true }, { label: true }) : [pickStep()];
    for (const st of steps) {
      if (force) camStatus('Reading…', 'Trying another way');
      if (st.cb) {
        const cb = st.cb;
        const strip = grab(r, cb.x, 0.85, 0.58, 0.145, 1600, cb.mode);
        const text = await ocr(strip, '11', NUM_CHARS);
        dbg(strip, `${cb.mode} ${cb.x ? 'right' : 'left'}: ${text}`);
        const ni = parseNumber(text);
        if (ni) { ni.setCodes = parseSetCodes(text); good = cb; goodMiss = 0; return { ni, r }; }
        if (good === cb && ++goodMiss >= 4) { good = null; goodMiss = 0; }
      } else if (st.locate) {
        const ni = await locateNumber(r);
        if (ni) return { ni, r };
      } else if (st.label) {
        const slab = await readLabel(r);
        if (slab) return { ni: null, slab, r };
      }
    }
    return null;
  }

  async function readName(r) {
    const top = grab(r, 0.04, 0.015, 0.74, 0.11, 1400);
    return nameWords(await ocr(top, '6', ''));
  }

  // When the number can't be read, try the name along the top of the card and offer the likely matches as pictures to tap.
  let nameTryAt = 0;
  async function nameGuess() {
    const r = guideInVideo(); if (!r) return false;
    if (art && (await fuseGuess(null))) return true;   // the artwork and name together beat the name alone
    if (!scanning) return true;
    const words = await readName(r);
    if (!words.length || !scanning) return false;
    camStatus('Reading the name…', words.join(' '));
    let cards = [];
    try {
      cards = await lookup(null, words, scanLang());
      if (!cards.length && words[0].length >= 5) cards = await lookup(null, [words[0].slice(0, 4)], scanLang());   // a misread letter: search the start of the name
    } catch (e) { return false; }
    if (rec) rec.words = words;
    cards = rankByName(cards, words).slice(0, 6);
    // A name-only search only knows each card's name and number: fetch the full cards so the choices show their set,
    // picture and price (and look-alike entries from different sets can be told apart).
    if (cards.some(c => c.partial)) {
      const lang = scanLang(), full = await Promise.all(cards.map(c => c.partial && c.refs[0] && c.refs[0].src === 'tcgdex'
        ? getJSON(`${tcgBase(lang)}/cards/${encodeURIComponent(c.refs[0].id)}`, 8000).then(x => x ? fromTcgdex(x, lang || 'en') : c).catch(() => c) : c));
      cards = full.filter(Boolean).filter((c, i, all) => all.findIndex(d => d.refs[0].id === c.refs[0].id) === i);
    }
    if (!scanning || !cards.length) return false;
    // A misread name (shaky hands) can match some other card: when the artwork can judge, keep only cards it agrees with,
    // and don't offer cards it can't check (other languages) when it clearly recognises the card as something else.
    if (art) {
      const top = matchArt(art.idx, describeFrame(r), ART_CONFIRM_N), ok = artConfirm(cards, top, art.byId, art.byKey);
      if (ok) { if (!ok.length) return false; cards = ok; }
      else if (top.length && top[0].score >= 0.6) return false;
    }
    await present(cards, `“${words.join(' ')}”`, 'Best guess from the name');
    return true;
  }
  // ---- Picture matching: compare the camera picture with the index of every card's artwork ----
  let art = null, artLoading = false, artVotes = [], artTryAt = 0;
  let artPromise = null;
  // Wait (at most `ms`) for the artwork index, so a quick first snapshot isn't judged without the picture check.
  async function waitArt(ms) {
    if (art) return true;
    loadArt();
    if (!artPromise) return false;
    await Promise.race([artPromise, new Promise(r => setTimeout(r, ms))]);
    return !!art;
  }
  function loadArt() {
    if (art) return Promise.resolve();
    if (artLoading && artPromise) return artPromise;
    artLoading = true;
    return (artPromise = loadArtNow());
  }
  async function loadArtNow() {
    try {
      const meta = await (await fetch('data/art/meta.json', { cache: 'no-cache' })).json();
      const bin = await (await fetch('data/art/index.bin?v=' + meta.v)).arrayBuffer();
      if (meta.dim === ART_DIM && bin.byteLength === meta.cards.length * ART_DIM) { art = { meta, idx: artIndex(new Int8Array(bin)), byId: new Map(), byKey: new Map() };
        meta.cards.forEach((c, i) => { art.byId.set(c[0], i); if (c[4]) art.byId.set('tcgdex:' + c[4], i); const k = artKey(c[1], c[2]); if (!art.byKey.has(k)) art.byKey.set(k, []); art.byKey.get(k).push(i); });
      }
    } catch (e) { /* offline or not built yet: text reading still works */ }
    artLoading = false;
  }
  // The card is described a few times with slightly different crops, because the card never sits exactly in the box.
  const FRAME_CROPS = [[1, 0, 0], [0.94, 0, 0], [0.88, 0, 0], [0.94, -0.03, 0], [0.94, 0.03, 0], [0.94, 0, -0.03], [0.94, 0, 0.03]];
  // For a card held a bit too far away or off-centre (smaller than the box): used by the live check and the instant guess.
  const LOOSE_CROPS = [[1, 0, 0], [0.92, 0, 0], [0.84, 0, 0], [0.76, 0, 0], [0.68, 0, 0], [0.84, -0.06, 0], [0.84, 0.06, 0], [0.84, 0, -0.06], [0.84, 0, 0.06]];
  const LIVE_CROPS = [[0.96, 0, 0], [0.84, 0, 0], [0.72, 0, 0]];   // the quick live check: 3 sizes (each crop costs a pass over the index)
  function describeFrame(r, crops = FRAME_CROPS) {
    const v = SRC(), c = document.createElement('canvas'); c.width = ART_W; c.height = ART_H;
    const ctx = c.getContext('2d', { willReadFrequently: true }), out = [];
    for (const [z, dx, dy] of crops) {
      const w = r.w * z, h = r.h * z, sx = r.x + (r.w - w) / 2 + dx * r.w, sy = r.y + (r.h - h) / 2 + dy * r.h;
      ctx.drawImage(v, Math.max(0, sx), Math.max(0, sy), Math.min(srcW(v) - Math.max(0, sx), w), Math.min(srcH(v) - Math.max(0, sy), h), 0, 0, ART_W, ART_H);
      out.push(describeCard(ctx.getImageData(0, 0, ART_W, ART_H).data));
    }
    return out;
  }
  // Combine every clue from the snapshot: the artwork (top 40 look-alikes), the name read along the top, and the number if it
  // was read but matched nothing. A card that fits several clues beats one that only looks similar, so the list stays short and right.
  // Several cards share this number (different sets): put the one whose artwork looks most like the snapshot first, and drop the rest when it is clearly the one.
  // How much the snapshot looks like this card's artwork (the best of its places in the index; null = not in the index).
  function artScore(c, descs) {
    let best = null;
    for (const i of artPlaces(c, art.byId, art.byKey)) { const s = scoreArt(art.idx, descs, i); if (best === null || s > best) best = s; }
    return best;
  }
  function artSort(cards) {
    if (!art || !cards || cards.length < 2) return cards;
    const r = guideInVideo(); if (!r) return cards;
    const descs = describeFrame(r);
    const sc = cards.map(c => ({ c, s: artScore(c, descs) }));
    if (sc.filter(x => x.s !== null).length < 2) return cards;
    sc.sort((a, b) => (b.s === null ? -0.1 : b.s) - (a.s === null ? -0.1 : a.s));
    if (rec) rec.art = sc.slice(0, 3).map(x => `${x.c.name} ${x.c.setName || ''} ${x.s === null ? '?' : x.s.toFixed(2)}`);
    if (sc[0].s !== null && sc[0].s >= 0.7 && sc[1].s !== null && sc[0].s - sc[1].s >= 0.12) return [sc[0].c];
    return sc.map(x => x.c);
  }
  async function fuseGuess(res) {
    if (!art) return false;
    const r = guideInVideo(); if (!r) return false;
    const top = matchArt(art.idx, describeFrame(r), 40);
    if (!top.length) return false;
    let words = [];
    try { words = await readName(r); } catch (e) {}
    if (rec) rec.words = words;
    // A name that fits none of the look-alikes was misread (glare, foil, a busy card): ignore it rather than let it block a clear picture match.
    if (words.length && !top.some(x => nameScore(art.meta.cards[x.i][1], words) >= 0.6)) { if (rec) rec.words = words.concat('(ignored)'); words = []; }
    const ni = res && res.ni && res.ni.num ? res.ni : null;
    const ranked = top.map(x => {
      const e = art.meta.cards[x.i], ns = words.length ? nameScore(e[1], words) : 0;
      const numHit = ni && bareNumber(e[2]) === bareNumber(ni.num) ? 1 : 0;
      return { e, art: x.score, ns, total: x.score + 0.6 * ns + 0.4 * numHit };
    }).sort((a, b) => b.total - a.total);
    const best = ranked[0], evidence = words.length || ni;
    if (rec) rec.art = ranked.slice(0, 3).map(x => `${x.e[1]} ${x.art.toFixed(2)}`);
    if (evidence ? (best.ns < 0.6 && !(ni && bareNumber(best.e[2]) === bareNumber(ni.num)) && best.art < 0.7) : best.art < 0.5) return false;
    const pool = ranked.filter(x => x.total >= best.total - (evidence ? 0.12 : 0.04) && (!words.length || x.ns >= 0.6 || x.art >= 0.8)).slice(0, 4);
    if (!pool.length) return false;
    camStatus('Matching…', pool[0].e[1]);
    let cards = [];
    for (const { e } of pool) {
      try {
        // The index knows the card's TCGdex id: fetch exactly that card (one quick request, and no reprint mix-ups).
        const lang = scanLang();
        if (e[4] && (!lang || lang === 'en')) {
          const c = await getJSON(`${TCGDEX}/cards/${encodeURIComponent(e[4])}`, 8000).then(x => x && fromTcgdex(x)).catch(() => null);
          if (c) { cards.push(c); continue; }
        }
        const found = await lookup(null, nameWords(e[1]), lang);
        const exact = found.filter(c => c.refs.some(x => x.id === e[0]));
        cards.push(...(exact.length ? exact : rankByName(found, nameWords(e[1])).filter(c => bareNumber(c.number) === bareNumber(e[2])).slice(0, 1)));
      } catch (x) { return false; }
    }
    cards = mergeCards(cards).filter((c, i, all) => all.findIndex(d => d.refs[0].id === c.refs[0].id) === i);
    if (!scanning || !cards.length) return false;
    await present(cards, words.length ? `“${words.join(' ')}” and the artwork` : 'the artwork', 'Matched by picture');
    return true;
  }
  // mode: true = the Read now button (trust one read), 'snap' = an automatic snapshot, false = a live frame.
  async function handleRead({ ni, r }, mode) {
    const force = !!mode, label = ni.total ? `${ni.num}/${ni.total}` : ni.num;
    // One read is trusted only when the artwork agrees (checked below); otherwise the same number has to be read twice
    // within a few seconds, so one misread (a shaky, blurry frame) can't pick the wrong card. Read now skips this.
    const seen = tallyVote(votes, label, Date.now()), single = mode !== true && seen < 2;
    setGuide('reading');
    setSteps(1);
    if (!force && single && !art) { camStatus('Reading the card…', `#${label} — hold steady`); return; }
    const t = tried.get(label);
    if (!force && t && Date.now() - t < 10000) return;
    tried.set(label, Date.now());

    camStatus('Checking prices…', `#${label}`); setSteps(2);
    let cards, words = [];
    try {
      if (!ni.total) { words = await readName(r); if (!words.length) { camStatus('Reading the card…', `#${label} — reading the name`); tried.delete(label); return; } }
      const tl = Date.now();
      cards = narrowBySet(await lookup(ni, words, scanLang()), ni.setCodes);
      if (rec) rec.tLook = Date.now() - tl;
      if (cards.length > 1 && !words.length) { words = await readName(r); cards = matchName(cards, words); }
    } catch (e) {
      camStatus('Can’t reach the price services', 'Check your internet connection', false);
      return;
    }
    if (!scanning) return;
    if (!cards.length) { setGuide('searching'); setSteps(0); camStatus('No match yet', `Read #${label} — keep the card steady in the box`); return; }

    cards = artSort(cards);
    let how = force ? 'Matched' : 'Matched by number';
    const gr = art && guideInVideo(), ok = gr ? artConfirm(cards, matchArt(art.idx, describeFrame(gr), ART_CONFIRM_N), art.byId, art.byKey) : null;
    if (rec) rec.chk = ok === null ? 'not in picture index' : ok.length ? 'picture agrees' : 'picture disagrees';
    if (ok === null && art && gr && cards.length) {
      // The picture index can't check these cards (energy cards, some promos). Don't take the number on trust: if the name
      // disagrees, or the picture clearly looks like some other card and the name doesn't back the number up, look again.
      const top = matchArt(art.idx, describeFrame(gr), 3);
      let w = words; if (!w.length) { try { w = await readName(r); } catch (e) {} }
      const nameOn = w.length && cards.some(c => nameScore(c.name, w) >= 0.6), nameOff = w.length && !nameOn;
      const artOff = top.length && top[0].score >= 0.65;
      if (rec) { rec.art = top.map(x => `${art.meta.cards[x.i][1]} ${x.score.toFixed(2)}`); if (w.length) rec.words = w; }
      if (nameOff || (artOff && !nameOn)) {
        if (rec) rec.chk = 'not in picture index — ' + (nameOff ? 'name disagrees' : 'looks like another card');
        camStatus('That number matched a card that looks different', 'Checking the picture instead…'); tried.delete(label); return false;
      }
      if (nameOn) cards = matchName(cards, w);
    }
    if (ok && ok.length) { cards = ok; how = 'Matched by number and picture'; }
    else if (ok ? (single || mode === true) && seen < 2 : single && !force) {
      // One read that the picture doesn't back up: wait for the same number again (or let the artwork and name decide).
      tried.delete(label); setSteps(1);
      camStatus('Reading the card…', `#${label} — hold steady`);
      return false;
    }
    else if (art && cards.length === 1) {
      const gr = guideInVideo(), sc = gr ? artScore(cards[0], describeFrame(gr)) : null;
      if (sc !== null) {
        if (rec) rec.art = [`${cards[0].name} ${sc.toFixed(2)}`];
        if (sc < (force ? 0.25 : 0.2)) { camStatus('That number matched a card that looks different', 'Checking the picture instead…'); tried.delete(label); return false; }
      }
    }
    await present(cards, `#${label}`, how);
    return true;
  }

  async function handleSlab({ slab, r }, force) {
    const what = `${slab.grader || 'Graded'}${slab.grade ? ' ' + slab.grade : ''}`;
    const key = `slab|${slab.num}|${slab.words.join(',')}`;
    const seen = tallyVote(votes, key, Date.now());
    setGuide('reading');
    if (!force && seen < 2) { camStatus('Graded card spotted', `${what} — hold steady`); return; }
    const t = tried.get(key);
    if (!force && t && Date.now() - t < 10000) return;
    tried.set(key, Date.now());
    camStatus('Checking prices…', what);
    let cards;
    try {
      cards = narrowBySetName(await lookup(slab.num ? { num: slab.num, total: slab.total || null } : null, slab.words, scanLang()), slab.text);
    } catch (e) {
      camStatus('Can’t reach the price services', 'Check your internet connection', false);
      return;
    }
    if (!scanning) return;
    if (!cards.length) { setGuide('searching'); camStatus('No match yet', `Read ${what} — try “Read now” or “Type it in”`); return; }
    const graded = [slab.grader, slab.grade].filter(Boolean).join(' ');
    await present(cards.map(c => ({ ...c, graded })), what, 'Matched from the slab label');
    return true;
  }

  async function present(cards, what, how = 'Matched by number') {
    scanning = false; clearTimeout(loopTimer);
    freezeFrame();
    const shown = cards.map(c => `${c.name} ${c.setName || ''} #${c.number || ''}`.trim()).slice(0, 6);
    if (rec) { rec.method = how; rec.shown = shown; }
    else { lastRec = { t: Date.now(), live: true, th: thumb($('#freeze'), 0, 0, $('#freeze').width || 1, $('#freeze').height || 1, 110), fl: '', method: 'live · ' + how, shown, ms: Date.now() - startedAt }; scanLog.unshift(lastRec); saveLog(); }
    const lastIn = binder.items[0];
    if (binder.on && binder.needEmpty && cards.length === 1 && lastIn && sameRecent(lastIn.card, cards[0])) {   // stack: the card just added is still in the box
      camStatus('Already added: ' + cards[0].name, 'Take it away and put the next card in the box', false);
      setTimeout(resumeScan, 800); return;
    }
    if (keptCard && cards.length === 1 && sameRecent(keptCard, cards[0])) {   // the card just kept or skipped is still in the box
      camStatus((binder.on ? 'Skipped: ' : 'Already scanned: ') + cards[0].name, 'Take it away and put the next card in the box', false);
      setTimeout(resumeScan, 800); return;
    }
    setGuide('found'); $('#camType').hidden = true; $('#camShot').hidden = true;
    $('#camera').classList.add('picking');   // the bottom button bar would sit on top of the choices and swallow taps
    setSteps(3);
    if (cards.length === 1) {
      camStatus('Found: ' + cards[0].name, `${what} · ${cards[0].setName}`, false);
      showFound(cards[0], how);
    } else {
      camStatus('Which one is yours?', `${cards.length} cards match ${what}`, false);
      renderPicker($('#camPicker'), cards, c => {
        mark('picked ' + c.name);
        if (binder.on) { if (inStack(c)) { $('#camPicker').innerHTML = ''; showFound(c, how); } else binderAdd(c, how); return; }   // a duplicate asks first
        closeCamera(); showResult(c, undefined, true);
      });
      const no = document.createElement('button');   // appended (not re-rendered) so the pictures above don't reload and flicker
      no.type = 'button'; no.id = 'camPickNo'; no.className = 'pickno'; no.textContent = 'None of these — keep scanning';
      $('#camPicker').appendChild(no);
    }
  }

  // "Card found" sheet: what was matched and its headline price, before opening the full result.
  let foundCard = null, foundHow = '', keptCard = null;   // keptCard: kept ("Scan another") or skipped (stack duplicate) and maybe still in the box
  const inStack = c => binder.items.some(x => sameRecent(x.card, c));
  function showFound(card, how) {
    foundCard = card; foundHow = how;
    const p = priceFor(card, null), total = card.total ? '/' + card.total : '';
    $('#fImg').src = card.thumb || card.image || cardPlaceholder(card.name); $('#fImg').alt = card.name || '';
    if (!card.thumb && !card.image) fillArt(card).then(ok => { if (ok && foundCard === card) $('#fImg').src = card.thumb; });
    $('#fName').textContent = card.name || '';
    $('#fMeta').textContent = [card.setName, card.number && '#' + card.number + total, card.rarity].filter(Boolean).join(' · ');
    $('#fHow').textContent = how;
    $('#fLabel').textContent = p.est ? 'Estimated from Cardmarket' : useCm(card) ? 'Cardmarket trend' : 'TCGplayer market';
    $('#fVal').textContent = p.price != null ? money(p.price, p.currency) : 'See prices';
    // Stack mode: "Keep scanning" adds it to the stack; a card already in the stack asks before adding it again.
    const dup = binder.on && inStack(card);
    $('#matchPill').classList.toggle('stackmode', binder.on); $('#matchPill').classList.toggle('dup', dup);
    if (dup) $('#fHow').textContent = 'Duplicate — already in your stack. Add it again?';
    $('#fNot').textContent = dup ? 'No, skip it' : 'Not this card? Scan again';
    $('#fNextText').textContent = dup ? 'Yes, add it' : binder.on ? 'Keep scanning' : 'Scan another';
    camMode(true);
    const mp = $('#matchPill'); mp.classList.remove('landed'); void mp.offsetWidth; mp.classList.add('landed');
    try { if (navigator.vibrate) navigator.vibrate(dup ? [30, 60, 30] : 35); } catch (e) {}
    setTimeout(() => $('#fSee').focus({ preventScroll: true }), 50);
  }
  function resumeScan() {
    foundCard = null; camMode(false); $('#freeze').hidden = true; $('#camPicker').innerHTML = ''; $('#camera').classList.remove('picking');
    $('#camType').hidden = false; $('#camShot').hidden = false;
    setGuide('searching'); setSteps(0); camStatus('Fit the card inside the box', 'Looking for the card number…');
    liveBest = null;
    if (stream) { scanning = true; votes = []; artVotes = []; forceRead = false; startedAt = Date.now(); nameTryAt = Date.now(); steadyN = 0; nearlyN = 0; prevLook = null; coolUntil = Date.now() + 600; loadArt(); loop(); }
  }

  function freezeFrame() {
    const v = snapShow || SRC(), f = $('#freeze');
    if (!srcW(v)) return;
    f.width = srcW(v); f.height = srcH(v);
    f.getContext('2d').drawImage(v, 0, 0);
    f.hidden = false;
  }

  /* ---------- Picker ---------- */
  function renderPicker(el, cards, onPick) {
    el.innerHTML = cards.map((c, i) => `<button type="button" data-i="${i}">
      ${img(c.thumb, '')}
      <b>${esc(c.name)}</b>${c.lang && c.lang !== 'en' ? `<i class="lang">${esc(LANG_NAMES[c.lang] || c.lang)}</i> ` : ''}${esc(c.setName)}${c.number ? ' · #' + esc(c.number) + (c.total ? '/' + esc(c.total) : '') : ''}</button>`).join('');
    el.onclick = e => { const b = e.target.closest('button[data-i]'); if (b) onPick(cards[+b.dataset.i]); };
  }

  /* ---------- Result ---------- */
  let current = null, currentVariant = null, rCond = 'NM', rQty = 1, rBest = null, rCur = 'USD';
  function paintYours() {
    document.querySelectorAll('#rCond button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.c === rCond)));
    $('#rQty').textContent = String(rQty);
    $('#rYoursCond').textContent = COND_NAMES[rCond];
    $('#rYoursQty').textContent = String(rQty);
    $('#rYoursRow').hidden = rBest == null;
    if (rBest != null) $('#rYours').textContent = '≈ ' + money(rBest * COND[rCond] * rQty, rCur);
    $('#rCondHelp').textContent = COND_NAMES[rCond] + (COND[rCond] < 1 ? ` — about ${Math.round(COND[rCond] * 100)}% of the near-mint price` : ' — full market price');
  }

  function resultLoading(on, msg) {
    $('#rSpin').hidden = !on;
    if (on) { $('#rVal').textContent = ''; $('#rValLabel').textContent = msg || 'Checking prices…'; $('#rRange').textContent = ''; $('#rBarWrap').hidden = true; }
  }

  // Euro → dollar rate (data/fx.json, the European Central Bank rate refreshed daily by the data job; last one kept on the phone).
  let USD_PER_EUR = null;
  try { const f = JSON.parse(localStorage.getItem('card-scanner-fx') || 'null'); if (f && f.usdPerEur > 0.5 && f.usdPerEur < 2) USD_PER_EUR = f.usdPerEur; } catch (e) {}
  const toUsd = eur => Math.round(eur * USD_PER_EUR * 100) / 100;
  getJSON('data/fx.json', 8000).then(f => {
    if (!f || !(f.usdPerEur > 0.5 && f.usdPerEur < 2)) return;
    USD_PER_EUR = f.usdPerEur;
    try { localStorage.setItem('card-scanner-fx', JSON.stringify({ usdPerEur: f.usdPerEur, date: f.date })); } catch (e) {}
    fxMigrate();
  }).catch(() => {});
  // Saved cards and wish-list cards priced in euros (Cardmarket only) switch to the dollar estimate, in the US region.
  function fxMigrate() {
    if (REGION !== 'us' || !USD_PER_EUR) return;
    let c = 0, w = 0;
    for (const x of col) if (x.currency === 'EUR') {
      if (num(x.price)) x.price = toUsd(x.price);
      if (num(x.prevPrice)) x.prevPrice = toUsd(x.prevPrice);
      x.currency = 'USD'; x.est = true; c++;
    }
    for (const x of wants) {
      if (x.currency === 'EUR') { if (num(x.price)) x.price = toUsd(x.price); x.currency = 'USD'; w++; }
      if (x.addCurrency === 'EUR') { if (num(x.addPrice)) x.addPrice = toUsd(x.addPrice); x.addCurrency = 'USD'; w++; }
    }
    if (c) { saveCol(); try { renderCol(); renderHome(); } catch (e) {} }
    if (w) saveWants();
  }

  let showTok = 0;
  // Cardmarket (EUR) prices are used in Europe, and in the US for cards TCGplayer doesn't list (most Japanese and other
  // non-English cards), so those still get a price instead of none.
  const useCm = c => REGION === 'eu' || (!hasTcg(c) && cmList(c).some(x => x.trend || x.avg));
  const hasRegionPrice = c => useCm(c) ? cmList(c).some(x => x.trend || x.avg) : hasTcg(c);

  async function showResult(card, preferVariant, scan = false) {
    show('result');
    const tok = ++showTok;
    current = card; currentVariant = preferVariant || null;
    rCond = 'NM'; rQty = 1; rBest = null; paintYours();
    $('#saveMsg').textContent = ''; $('#saveLabel').textContent = 'Add to collection'; $('#rTable').innerHTML = ''; $('#rVariants').innerHTML = ''; $('#rVariantsWrap').hidden = true; $('#rCheck').hidden = true; $('#rEbay').hidden = true; ebayFor = ''; $('#rHist').hidden = true; histFor = ''; $('#rGraded').hidden = true; gradedFor = ''; $('#rLinks').innerHTML = ''; $('#rUpdated').textContent = '';
    $('#rName').textContent = card.name || ''; paintChips(card); paintWantBtn();
    $('#rImg').alt = card.name || ''; if (card.image || card.thumb) $('#rImg').src = card.image || card.thumb; else $('#rImg').removeAttribute('src');
    resultLoading(true);
    const base = card.partial ? null : card;
    const keep = c => (card.graded ? { ...c, graded: card.graded } : c);
    // Show prices as soon as any source has them for this region, then keep merging in the rest.
    const early = m => {
      if (tok !== showTok || !m) return;
      const merged = base ? mergeCards([m, base])[0] : m;
      if (!hasRegionPrice(merged)) return;
      current = keep(merged); resultLoading(false);
      if (!currentVariant) currentVariant = defaultVariant(current);
      renderResult(); if (scan) recordRecent(current);
    };
    try {
      let full = base;
      const fresh = await refreshCard(card.refs, early, card);
      if (tok !== showTok) return;
      if (fresh) full = mergeCards([fresh, ...(full ? [full] : [])])[0];
      // If neither source had prices for this printing, try the other source by number.
      if (full && !hasTcg(full) && !hasCm(full) && full.number) {
        const more = await lookup({ num: full.number, total: full.total ? String(full.total) : null }, [full.name.split(' ')[0]], full.lang || 'en').catch(() => []);
        if (tok !== showTok) return;
        const same = more.filter(m => cardKey(m) === cardKey(full));
        if (same.length) full = mergeCards([full, ...same])[0];
      }
      if (!full) throw new Error('not found');
      current = keep(full);
    } catch (e) {
      if (tok !== showTok) return;
      resultLoading(false);
      $('#rValLabel').textContent = 'Couldn’t load prices';
      $('#rVal').textContent = '—';
      $('#rRange').textContent = 'Check your internet connection and try again.';
      renderLinks(card);
      return;
    }
    resultLoading(false);
    if (!currentVariant) currentVariant = defaultVariant(current);
    renderResult(); if (scan) recordRecent(current);
  }

  function paintChips(c) {
    const parts = [c.graded && { t: c.graded, g: 1 }, c.setName, c.number && `${c.number}${c.total ? '/' + c.total : ''}`, c.rarity,
      c.lang && c.lang !== 'en' ? (LANG_NAMES[c.lang] || c.lang) : (c.setName ? 'English' : '')].filter(Boolean);
    $('#rChips').innerHTML = parts.map(x => typeof x === 'object' ? `<span class="graded">${esc(x.t)}</span>` : `<span>${esc(x)}</span>`).join('');
  }

  function defaultVariant(c) {
    const first = useCm(c) ? cmList(c)[0] : (hasTcg(c) ? c.tcg.variants[0] : null);
    return first ? first.key : null;
  }

  function renderLinks(c) {
    $('#rLinks').innerHTML = [
      ['TCGplayer', affiliateUrl(tcgplayerUrl(c, currentVariant, AFFILIATE.tcgplayerImpact ? '' : c.tcg && c.tcg.url), 'result')],
      ['eBay', affiliateUrl(ebayUrl(c), 'result')],
      ['Cardmarket', (c.cm && c.cm.url) || `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`]
    ].filter(([n]) => !(!useCm(c) && n === 'Cardmarket') && !(REGION === 'eu' && n === 'TCGplayer'))
      .map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener sponsored">${n} ↗</a>`).join('');
    $('#affNote').hidden = !affiliateOn();
    // Same shops for the "Want to buy this card?" pop-up (tagged 'nudge' so its taps can be told apart)
    $('#bnLinks').innerHTML = (REGION === 'eu'
      ? [['eBay', affiliateUrl(ebayUrl(c), 'nudge')], ['Cardmarket', (c.cm && c.cm.url) || `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`]]
      : [['TCGplayer', affiliateUrl(tcgplayerUrl(c, currentVariant, AFFILIATE.tcgplayerImpact ? '' : c.tcg && c.tcg.url), 'nudge')], ['eBay', affiliateUrl(ebayUrl(c), 'nudge')]])
      .map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener sponsored">${n} ↗</a>`).join('');
    $('#bnAff').hidden = !affiliateOn();
    nudgeArm(c);
    // Card care on Amazon (US store only): a magnetic holder for a valuable card, sleeves and toploaders otherwise.
    const care = REGION === 'us' && !!AFFILIATE.amazonTag && !c.graded;
    $('#rCare').hidden = !care;
    if (care) {
      const q = careQuery(priceFor(c, currentVariant).price);
      $('#rCareLink').href = affiliateUrl(amazonUrl(q), 'care');
      $('#rCareLink').textContent = (/magnetic/.test(q) ? 'Magnetic card holders' : 'Penny sleeves & toploaders') + ' on Amazon ↗';
    }
  }

  /* "Want to buy this card?": after 10 s with no taps or scrolling on a price page, offer the shop links once per card. */
  const NUDGE_MS = 10000;
  let nudgeTimer = 0, nudgeFor = '', nudgeDone = '';
  function nudgeHide() { clearTimeout(nudgeTimer); $('#buyNudge').hidden = true; }
  function nudgeArm(c) {
    const key = cardKey(c);
    if (key !== nudgeFor) { nudgeFor = key; nudgeDone = ''; }
    nudgeReset();
  }
  function nudgeReset() {
    clearTimeout(nudgeTimer);
    if (!nudgeFor || nudgeDone === nudgeFor || !$('#buyNudge').hidden) return;
    nudgeTimer = setTimeout(nudgeShow, NUDGE_MS);
  }
  function nudgeShow() {
    if ($('#result').hidden || !current || cardKey(current) !== nudgeFor || nudgeDone === nudgeFor) return;
    if (!$('#bnLinks').children.length || document.querySelector('.sheetwrap:not([hidden]), dialog[open]')) { nudgeReset(); return; }
    const p = priceFor(current, currentVariant);
    $('#bnSub').textContent = [current.name, current.set && current.set.name || current.setName, current.number ? '#' + current.number + (current.total ? '/' + current.total : '') : ''].filter(Boolean).join(' · ');
    $('#bnPrice').textContent = p.price != null ? 'About ' + money(p.price, p.currency) : '';
    const img = current.image || current.thumb; if (img) $('#bnImg').src = img; else $('#bnImg').removeAttribute('src');
    nudgeDone = nudgeFor; $('#buyNudge').hidden = false;
  }
  // Any touch, scroll or key on the price page counts as "not idle" and restarts the 10 s.
  ['pointerdown', 'keydown', 'wheel', 'touchmove'].forEach(t => document.addEventListener(t, e => { if (!$('#result').hidden && !e.target.closest('#buyNudge')) nudgeReset(); }, { passive: true }));
  document.addEventListener('scroll', () => { if (!$('#result').hidden) nudgeReset(); }, { passive: true, capture: true });
  $('#bnClose').addEventListener('click', nudgeHide);
  $('#bnLater').addEventListener('click', nudgeHide);
  $('#buyNudge').addEventListener('click', e => { if (e.target.id === 'buyNudge') nudgeHide(); });   // tap outside the window closes it
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#buyNudge').hidden) nudgeHide(); });
  $('#bnLinks').addEventListener('click', e => { if (e.target.closest('a')) setTimeout(nudgeHide, 300); });
  // A tap on a shop link on the page itself means they've seen the links: no pop-up for this card.
  $('#rLinks').addEventListener('click', e => { if (e.target.closest('a')) { nudgeDone = nudgeFor; nudgeHide(); } });

  function renderResult() {
    const c = current, eu = useCm(c);
    const vars = !eu && hasTcg(c) ? c.tcg.variants : [];
    const cms = eu ? cmList(c).filter(x => x.trend || x.avg) : [];
    const opts = eu ? cms : vars; // printings the user can switch between
    $('#rName').textContent = c.name;
    paintChips(c);
    paintResultArt(c);

    const v = opts.find(x => x.key === currentVariant) || opts[0];
    rBest = v ? (eu ? (v.trend || v.avg) : v.best) : null; rCur = eu ? 'EUR' : 'USD';
    if (v && !eu) {
      $('#rValLabel').textContent = `TCGplayer ${v.market ? 'market price' : 'listing price'} · ${v.name}`;
      $('#rVal').textContent = money(v.best);
      paintRange(v.low, v.mid, v.high, v.best, 'USD');
    } else if (v) {
      $('#rBarWrap').hidden = true;
      if (REGION === 'us' && USD_PER_EUR) {   // TCGplayer doesn't list it: Cardmarket's price, shown in dollars
        $('#rValLabel').textContent = `Estimated from Cardmarket (Europe): ${money(v.trend || v.avg, 'EUR')}` + (v.name ? ' · ' + v.name : '') + ' · TCGplayer doesn’t list this card yet';
        $('#rVal').textContent = '≈ ' + money(toUsd(v.trend || v.avg));
        $('#rRange').textContent = v.low ? `Lowest listing ${money(v.low, 'EUR')} (≈ ${money(toUsd(v.low))})` : '';
      } else {
        $('#rValLabel').textContent = 'Cardmarket price trend (Europe)' + (v.name ? ' · ' + v.name : '') + (REGION === 'us' ? ' · TCGplayer doesn’t list this card' : '');
        $('#rVal').textContent = money(v.trend || v.avg, 'EUR');
        $('#rRange').textContent = v.low ? `Lowest listing ${money(v.low, 'EUR')}` : '';
      }
    } else {
      $('#rBarWrap').hidden = true;
      $('#rValLabel').textContent = `No ${eu ? 'Cardmarket' : 'TCGplayer'} price listed for this card yet`;
      $('#rVal').textContent = '—';
      $('#rRange').textContent = (eu ? hasTcg(c) : hasCm(c))
        ? `This card has ${eu ? 'TCGplayer (US)' : 'Cardmarket (Europe)'} prices. Switch the region in Settings to see them.`
        : 'Use the links below to find this card for sale.';
    }

    const rv = $('#rVal'); if (rv.textContent && rv.textContent !== '—' && rv.dataset.shown !== rv.textContent) { rv.dataset.shown = rv.textContent; rv.classList.remove('pop'); void rv.offsetWidth; rv.classList.add('pop'); }

    // Several printings: ask which one they have, with each one's price, since the price can differ a lot between them.
    $('#rVariants').innerHTML = opts.length > 1 ? opts.map(x => {
      const pr = eu ? (x.trend || x.avg) : x.best;
      return `<button type="button" data-k="${esc(x.key)}" aria-pressed="${x.key === (v && v.key)}">${esc(x.name || 'Standard')}${pr ? `<span class="vp">${esc(money(pr, eu ? 'EUR' : 'USD'))}</span>` : ''}</button>`;
    }).join('') : '';
    $('#rVariantsWrap').hidden = opts.length < 2;
    $('#rVarHelp').textContent = opts.length > 1 ? printingHelp(opts.map(x => x.name || '')) : '';
    // Nudge to check real sales when the listed price may be off (the button is an eBay sold-listings search).
    const why = c.graded ? '' : priceCheck(v, eu, eu ? c.cm && c.cm.updated : c.tcg && c.tcg.updated);
    $('#rCheck').hidden = !why;
    if (why) { $('#rCheckWhy').textContent = why; $('#rCheckBtn').href = affiliateUrl(ebayUrl(c, true), 'soldcheck'); }
    paintYours();

    const rows = [];
    for (const x of vars) {
      rows.push(`<tr><th colspan="2">TCGplayer · ${esc(x.name)} (USD)</th></tr>`);
      for (const [f, label] of [['market', 'Market price (recent sales)'], ['low', 'Lowest listing'], ['mid', 'Mid listing'], ['high', 'Highest listing']])
        if (x[f] != null) rows.push(`<tr><td>${label}</td><td>${esc(money(x[f]))}</td></tr>`);
    }
    for (const cm of cms) {
      const holo = cm.holoIsReverse ? 'Reverse holo' : 'Holo';
      const cmRows = [['trend', 'Price trend'], ['avg', 'Average sale'], ['avg7', '7-day average'], ['avg30', '30-day average'], ['low', 'Lowest listing'],
        ['trendHolo', holo + ' price trend'], ['avg30Holo', holo + ' 30-day average']].filter(([f]) => cm[f] != null);
      if (cmRows.length) {
        rows.push(`<tr><th colspan="2">Cardmarket · Europe (EUR)${cm.name ? ' · ' + esc(cm.name) : ''}</th></tr>`);
        for (const [f, label] of cmRows) rows.push(`<tr><td>${label}</td><td>${esc(money(cm[f], 'EUR'))}</td></tr>`);
      }
    }
    $('#rTable').innerHTML = rows.join('') || '<tr><td class="muted">No prices listed for this card yet.</td><td></td></tr>';
    const upd = [!eu && c.tcg && c.tcg.updated && 'TCGplayer ' + String(c.tcg.updated).slice(0, 10).replace(/\//g, '-'),
      eu && c.cm && c.cm.updated && 'Cardmarket ' + String(c.cm.updated).slice(0, 10).replace(/\//g, '-')].filter(Boolean);
    $('#rUpdated').textContent = (upd.length ? 'Last updated: ' + upd.join(' · ') : '') +
      (c.graded ? `${upd.length ? ' · ' : ''}Graded ${c.graded}: the prices above are for ungraded cards, so check the listings below.` : '');
    renderLinks(c);
    paintWantBtn();
    loadEbay(c);
    loadHist(c);
    loadGraded(c);
  }

  // Graded copies on eBay (US): "PSA 10 from $8,500" per grade, each linking to the cheapest listing. From /api/graded; hidden
  // until eBay is set up or when nothing graded is listed.
  const gradedCache = new Map();
  let gradedFor = '';
  async function loadGraded(c) {
    const el = $('#rGraded');
    if (REGION !== 'us' || !c.name || !c.number || (c.lang && c.lang !== 'en')) { el.hidden = true; gradedFor = ''; return; }
    const q = `${c.name} ${c.number}${c.total ? '/' + c.total : ''}`.replace(/\s+/g, ' ').trim();
    if (q === gradedFor) return;
    gradedFor = q; el.hidden = true;
    if (!gradedCache.has(q)) gradedCache.set(q, fetch(`/api/graded?q=${encodeURIComponent(q)}&num=${encodeURIComponent(bareNumber(String(c.number)))}`).then(x => x.ok ? x.json() : null).catch(() => null));
    const d = await gradedCache.get(q);
    if (gradedFor !== q || !d || !d.configured || !d.grades || !d.grades.length) { if (!d) gradedCache.delete(q); return; }
    el.innerHTML = '<div class="eh">Graded copies on eBay</div><div class="gchips">' + d.grades.map(g =>
      `<a href="${esc(g.url)}" target="_blank" rel="noopener sponsored"><b>${esc(g.label)}</b> from ${esc(money(g.from, g.currency))}<span>${g.count} listed</span></a>`).join('') + '</div>';
    el.hidden = false;
  }

  // Price history chart (from data/hist/<set>.json, one point a day since 18 Dec 2026). Uses the region's price for the card's
  // main printing, so it can differ from a different printing chosen above.
  const histCache = new Map();
  let histFor = '', histDays = 90;
  const histFile = setId => { if (!histCache.has(setId)) histCache.set(setId, getJSON(`data/hist/${encodeURIComponent(setId)}.json`, 10000).catch(() => { histCache.delete(setId); return null; })); return histCache.get(setId); };
  async function loadHist(c) {
    const ref = (c.refs || []).find(r => r.src === 'tcgdex' && (!r.lang || r.lang === 'en'));
    const el = $('#rHist');
    $('#rTrend').hidden = true;
    if (!ref) { el.hidden = true; histFor = ''; return; }
    const region = useCm(c) ? 'eu' : 'us', key = ref.id + '|' + region;
    histFor = key;
    const h = await histFile(tcgdexSetId(ref.id));
    if (histFor !== key) return;
    const all = histSeries(h, ref.id, region);
    if (!all.length) { el.hidden = true; return; }
    el.hidden = false;
    paintTrend(histChange(histSeries(h, ref.id, region, 7)) || histChange(all));
    const cur = region === 'eu' ? 'EUR' : 'USD';
    document.querySelectorAll('#rHistRange button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.d === histDays)));
    const pts = histSeries(h, ref.id, region, histDays), ch = histChange(pts);
    $('#rHistChart').innerHTML = histSvg(pts, { cur });
    const since = d => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    $('#rHistNote').innerHTML = ch
      ? `<span class="${ch.diff >= 0 ? 'up' : 'down'}">${ch.diff >= 0 ? '▲' : '▼'} ${esc(money(Math.abs(ch.diff), cur))} (${Math.abs(ch.pct)}%)</span> since ${esc(since(ch.since))}`
      : `Cardside started tracking this card’s price on ${esc(since(all[0].date))}: ${esc(money(all[all.length - 1].price, cur))}. The chart fills in day by day.`;
  }
  // The price's direction, right under the big number: "▲ 3.1% this week".
  function paintTrend(ch) {
    const t = $('#rTrend');
    if (!ch) { t.hidden = true; return; }
    const flat = Math.abs(ch.pct) < 0.5, up = ch.diff >= 0;
    t.className = 'trend' + (flat ? ' flat' : up ? '' : ' down');
    const when = new Date(ch.since + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    // Percent only: the history follows the card's main printing, which may not be the one picked above.
    const span = Math.round((Date.now() - Date.parse(ch.since + 'T12:00:00Z')) / 864e5), label = span >= 6 && span <= 8 ? 'this week' : 'since ' + when;
    t.textContent = flat ? `Steady ${label}` : `${up ? '▲' : '▼'} ${Math.abs(ch.pct)}% ${label}`;
    t.hidden = false;
  }
  $('#rHistRange').addEventListener('click', e => {
    const b = e.target.closest('button[data-d]'); if (!b || !current) return;
    histDays = +b.dataset.d; histFor = ''; loadHist(current);
  });

  // Cards with no TCGdex picture borrow one from the artwork index (its meta.json is fetched on its own when the scanner
  // hasn't loaded it), else show a card-shaped stand-in with the name.
  let artMetaP = null;
  const artMeta = () => art ? Promise.resolve(art.meta) : (artMetaP = artMetaP || getJSON('data/art/meta.json', 20000).catch(() => { artMetaP = null; return null; }));
  async function fillArt(c) {
    if (!c || c.image || c.thumb) return false;
    const ref = (c.refs || []).find(r => r.src === 'tcgdex' && (!r.lang || r.lang === 'en'));
    const pic = ref ? borrowedArt(await artMeta(), ref.id) : null;
    if (pic) { c.image = pic.image; c.thumb = pic.thumb; return true; }
    return false;
  }
  function paintResultArt(c) {
    if (c.image || c.thumb) { $('#rImg').src = preferredImage(c.image || c.thumb); return; }
    $('#rImg').src = cardPlaceholder(c.name, [c.setName, c.number && '#' + c.number].filter(Boolean).join(' · '));
    fillArt(c).then(ok => { if (ok && current === c) $('#rImg').src = c.image; });
  }

  // Live eBay listings for this card (US): "On eBay now: 12 from $4.25" and the three cheapest, through your eBay Partner
  // Network links. Comes from /api/ebay (eBay's own API, needs keys in Cloudflare); hidden when that isn't set up or finds nothing.
  const ebayCache = new Map();
  let ebayFor = '';
  async function loadEbay(c) {
    const el = $('#rEbay');
    const q = `${c.name} ${c.number || ''}${c.total ? '/' + c.total : ''}`.replace(/\s+/g, ' ').trim();
    const key = q + '|' + (c.graded ? 1 : 0);
    if (REGION !== 'us' || !c.name || !c.number) { el.hidden = true; ebayFor = ''; return; }
    if (key === ebayFor) return;   // already showing (or loading) this card
    ebayFor = key; el.hidden = true;
    let r = ebayCache.get(key);
    if (!r) {
      r = fetch(`/api/ebay?q=${encodeURIComponent(q)}&num=${encodeURIComponent(bareNumber(String(c.number)))}${c.graded ? '&graded=1' : ''}`)
        .then(x => x.ok ? x.json() : null).catch(() => null);
      ebayCache.set(key, r);
    }
    const d = await r;
    if (ebayFor !== key || !d || !d.configured || !d.items || !d.items.length) { if (d === null) ebayCache.delete(key); return; }
    el.innerHTML = `<div class="eh">On eBay now: <b>${d.count} ${d.count === 1 ? 'listing' : 'listings'}</b> from <b>${esc(money(d.from, d.currency))}</b></div>
      <div class="ei">${d.items.map(it => `<a href="${esc(it.url)}" target="_blank" rel="noopener sponsored">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy">` : ''}<div class="ep">${esc(money(it.price, it.currency))}</div>${it.shipping != null ? `<div class="es">${it.shipping ? '+' + esc(money(it.shipping, it.currency)) + ' shipping' : 'Free shipping'}</div>` : ''}<div class="et">${esc(it.title)}</div></a>`).join('')}</div>`;
    el.hidden = false;
  }

  // Low–high listing range with the market price marked.
  function paintRange(low, mid, high, mark, cur) {
    const ok = num(low) && num(high) && high > low;
    $('#rBarWrap').hidden = !ok; $('#rRange').textContent = '';
    if (!ok) return;
    const pct = x => Math.max(0, Math.min(100, (x - low) / (high - low) * 100)).toFixed(1) + '%';
    $('#rBarFill').style.width = num(mid) ? pct(mid) : '0';
    $('#rBarDot').style.left = pct(mark);
    $('#rLow').textContent = 'Low ' + money(low, cur);
    $('#rMid').textContent = num(mid) ? 'Mid ' + money(mid, cur) : '';
    $('#rHigh').textContent = 'High ' + money(high, cur);
  }

  $('#rVariants').addEventListener('click', e => {
    const b = e.target.closest('button[data-k]'); if (!b) return;
    currentVariant = b.dataset.k; renderResult();
  });

  /* ---------- Recently scanned (stored in this browser) ---------- */
  const RECENT_KEY = 'card-scanner-recent';
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); if (!Array.isArray(recent)) recent = []; } catch (e) { recent = []; }
  const refKey = r => r && r[0] ? `${r[0].src}|${r[0].id}|${r[0].lang || 'en'}` : '';
  // The same printing can come back from either price service, so match on any shared id or on name + number + language.
  const recentKey = x => `${String(x.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')}|${bareNumber(x.number)}|${totalDigits(x.total)}|${x.lang || 'en'}`;
  const sameRecent = (a, b) => recentKey(a) === recentKey(b) ||
    (a.refs || []).some(r => (b.refs || []).some(q => r.src === q.src && r.id === q.id && (r.lang || 'en') === (q.lang || 'en')));
  recent = recent.filter((x, i) => recent.findIndex(y => sameRecent(x, y)) === i);
  function recordRecent(c, variant = currentVariant) {
    if (!c || !c.refs || !c.refs.length) return;
    const p = priceFor(c, variant);
    const entry = { refs: c.refs, name: c.name, setName: c.setName || '', number: c.number || '', total: c.total || '', thumb: c.thumb || '', image: c.image || '',
      lang: c.lang || 'en', graded: c.graded || '', price: p.price, currency: p.currency, variant: p.variant, est: !!p.est, at: Date.now() };
    recent = [entry, ...recent.filter(x => !sameRecent(x, entry))].slice(0, 60);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch (e) {}
  }
  const openRecent = x => showResult({ name: x.name, number: x.number, total: x.total, setName: x.setName, image: x.image, thumb: x.thumb, refs: x.refs || [], lang: x.lang, graded: x.graded || undefined, partial: true, tcg: null, cm: null }, x.variant, true);

  /* ---------- Collection (stored in this browser) ---------- */
  const KEY = 'card-scanner-collection-v1';
  let col = [];
  try { col = JSON.parse(localStorage.getItem(KEY) || '[]'); if (!Array.isArray(col)) col = []; } catch (e) { col = []; }
  // upgrade items saved by the first version
  col.forEach(x => { if (!x.refs && x.cardId) x.refs = [{ src: 'tcgdex', id: x.cardId }]; });
  const saveCol = () => { try { localStorage.setItem(KEY, JSON.stringify(col)); } catch (e) { toast('Couldn’t save — storage is full or blocked.'); } markBackupDirty(); };

  function priceFor(card, variantKey) {
    if (useCm(card)) {
      const list = cmList(card).filter(x => x.trend || x.avg);
      const v = list.find(x => x.key === variantKey) || list[0];
      // In the US, a card TCGplayer doesn't list shows its Cardmarket price as an estimate in dollars (daily rate).
      if (v && REGION === 'us' && USD_PER_EUR) return { price: toUsd(v.trend || v.avg), currency: 'USD', variant: v.key, variantName: v.name, est: true, eur: v.trend || v.avg };
      if (v) return { price: v.trend || v.avg, currency: 'EUR', variant: v.key, variantName: v.name };
      return { price: null, currency: 'EUR', variant: null, variantName: '' };
    }
    const vars = hasTcg(card) ? card.tcg.variants : [];
    const v = vars.find(x => x.key === variantKey) || vars[0];
    if (v) return { price: v.best, currency: 'USD', variant: v.key, variantName: v.name };
    return { price: null, currency: 'USD', variant: null, variantName: '' };
  }

  col.forEach(x => { if (!x.id) x.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6); });
  const mainCur = () => { const usd = col.some(x => x.currency === 'USD'), eur = col.some(x => x.currency === 'EUR'); return usd || !eur ? 'USD' : 'EUR'; };
  const sumCur = cur => col.reduce((t, x) => t + (x.currency === cur ? (condValue(x) || 0) : 0), 0);
  const cardCount = () => col.reduce((t, x) => t + qtyOf(x), 0);
  const thumbOf = x => x.thumb || (x.image && !/\.(png|webp|jpg)$/.test(x.image) ? x.image + '/low.webp' : x.image) || '';
  const img = (src, alt = '', lazy = false) => src ? `<img src="${esc(preferredImage(src))}" data-orig="${esc(src)}" alt="${esc(alt)}" decoding="async"${lazy ? ' loading="lazy"' : ''}>` : '<span class="ph" aria-hidden="true"></span>';
  // If a picture fails, try the same art from another host; if every try fails, show a blank card instead of a broken image.
  document.addEventListener('error', e => {
    const el = e.target;
    if (!el || el.tagName !== 'IMG') return;
    const tried = (el.dataset.tried || '').split('|').filter(Boolean);
    tried.push(el.getAttribute('src'));
    const next = [el.dataset.orig, ...imageAlternates(el.getAttribute('src')), ...imageAlternates(el.dataset.orig)].filter(u => u && !tried.includes(u))[0];
    el.dataset.tried = tried.join('|');
    if (next) { el.src = next; return; }
    const giveUp = () => { if (el.dataset.orig !== undefined) { const ph = document.createElement('span'); ph.className = 'ph'; ph.setAttribute('aria-hidden', 'true'); el.replaceWith(ph); } };
    // TCGdex lists a picture it doesn't have yet (common for new sets): use the same card's picture from the artwork index.
    const id = !el.dataset.borrowed && [el.dataset.orig, ...tried].map(tcgdexIdFromImage).find(Boolean);
    if (id) {
      el.dataset.borrowed = '1';
      artMeta().then(meta => { const pic = borrowedArt(meta, id); if (pic && el.isConnected) el.src = /\/low\./.test(tried[0] || '') ? pic.thumb : pic.image; else giveUp(); }).catch(giveUp);
      return;
    }
    giveUp();
  }, true);
  let cFilter = 'all', cSort = 'value';
  const SORTS = { value: 'Value ↓', recent: 'Recent', name: 'A–Z' };

  // "▲ 4%" on a saved card: its price change since the last price update.
  function tileChange(x) {
    if (!num(x.prevPrice) || !num(x.price)) return '';
    const pct = (x.price - x.prevPrice) / x.prevPrice * 100;
    if (Math.abs(pct) < 0.5) return '';
    return `<span class="tch${pct < 0 ? ' down' : ''}">${pct < 0 ? '▼' : '▲'} ${Math.abs(pct) >= 10 ? Math.round(Math.abs(pct)) : Math.abs(pct).toFixed(1)}%</span>`;
  }
  function renderCol() {
    const cur = mainCur(), other = cur === 'USD' ? 'EUR' : 'USD', n = cardCount();
    $('#cTotal').textContent = moneyZ(sumCur(cur), cur);
    const latest = col.map(x => x.checked).filter(Boolean).sort().pop();
    $('#cCount').textContent = `${n} ${n === 1 ? 'card' : 'cards'}` + (sumCur(other) ? ` · plus ${money(sumCur(other), other)}` : '') + (latest ? ` · updated ${shortDate(latest)}` : '');
    const withPrev = col.filter(x => x.currency === cur && num(x.prevPrice) && num(x.price));
    const delta = withPrev.reduce((t, x) => t + (x.price - x.prevPrice) * COND[condOf(x)] * qtyOf(x), 0), cd = $('#cDelta');
    cd.hidden = !withPrev.length || Math.abs(delta) < 0.005;
    if (!cd.hidden) { cd.className = 'delta' + (delta < 0 ? ' down' : ''); cd.textContent = `${delta < 0 ? '▼' : '▲'} ${money(Math.abs(delta), cur)}`; }
    document.querySelectorAll('#cFilter button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === cFilter)));
    $('#cSort').textContent = SORTS[cSort];
    const keep = {
      all: () => true, holo: x => /holo/i.test(x.variantName || ''), graded: x => !!x.graded, played: x => condOf(x) !== 'NM'
    }[cFilter];
    let list = col.filter(keep);
    if (cSort === 'value') list = list.slice().sort((a, b) => (condValue(b) || 0) - (condValue(a) || 0));
    else if (cSort === 'name') list = list.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    setsNote();
    $('#cEmpty').hidden = col.length > 0;
    $('#cNone').hidden = !col.length || list.length > 0;
    $('#items').innerHTML = list.map(x => {
      const q = qtyOf(x);
      return `<button type="button" class="tilecard" data-id="${esc(x.id)}" aria-label="${esc(x.name)}, ${esc(COND_NAMES[condOf(x)])}, ${q} ${q === 1 ? 'copy' : 'copies'}">
        <span class="art">${img(thumbOf(x))}<span class="badge cond">${esc(condOf(x))}</span>${q > 1 ? `<span class="badge qty">×${q}</span>` : ''}${x.graded ? `<span class="badge grade">${esc(x.graded)}</span>` : ''}</span>
        <span class="tn">${esc(x.name)}</span>
        <span class="tm">${esc([x.set, x.number].filter(Boolean).join(' · '))}</span>
        <span class="tv">${esc(money(condValue(x), x.currency))}${tileChange(x)}</span></button>`;
    }).join('');
  }

  /* ---------- Home ---------- */
  function renderHome() {
    const cur = mainCur(), n = cardCount();
    $('#hTotal').textContent = moneyZ(sumCur(cur), cur);
    // Change since the last "Update prices": each card remembers its previous price.
    const withPrev = col.filter(x => x.currency === cur && num(x.prevPrice) && num(x.price));
    const delta = withPrev.reduce((t, x) => t + (x.price - x.prevPrice) * COND[condOf(x)] * qtyOf(x), 0);
    const dEl = $('#hDelta');
    if (withPrev.length) {
      const up = delta >= 0;
      dEl.hidden = false; dEl.className = 'delta' + (up ? '' : ' down');
      dEl.textContent = Math.abs(delta) < 0.005 ? 'No change' : `${up ? '▲' : '▼'} ${money(Math.abs(delta), cur)}`;
      const since = withPrev.map(x => x.prevChecked).filter(Boolean).sort().pop();
      $('#hDeltaNote').textContent = 'since your last price update' + (since ? ' · ' + shortDate(since) : '');
    } else { dEl.hidden = true; $('#hDeltaNote').textContent = n ? 'Update prices in Collection to track changes' : ''; }

    const top = col.filter(x => x.currency === cur).sort((a, b) => (condValue(b) || 0) - (condValue(a) || 0))[0];
    $('#hTop').hidden = !top; $('#hTop10').classList.toggle('solo', !top);
    $('#hValueLabel').textContent = n ? `Collection value · ${n} ${n === 1 ? 'card' : 'cards'}` : 'Collection value';
    if (top) {
      $('#hTopImg').src = thumbOf(top); $('#hTopImg').hidden = !thumbOf(top);
      $('#hTopName').textContent = top.name;
      $('#hTopVal').textContent = money(condValue(top), top.currency);
      $('#hTop').dataset.id = top.id;
    }

    // Wish-list cards that got cheaper since they were added (prices are checked once a day, and when the list is opened).
    const drops = wants.filter(w => (wantChange(w) || 0) < -0.005);
    $('#hWants').hidden = !drops.length;
    if (drops.length) {
      $('#hWantsName').textContent = drops.length === 1 ? `${drops[0].name} got cheaper` : `${drops.length} wish-list cards got cheaper`;
      const byCur = drops.reduce((m, w) => m.set(w.currency, (m.get(w.currency) || 0) - wantChange(w)), new Map());
      $('#hWantsNote').textContent = [...byCur].map(([c, v]) => money(v, c)).join(' + ') + ' cheaper than when you added ' + (drops.length === 1 ? 'it' : 'them') + ' · tap to see';
    }

    // Scanning is the main thing, so the scan hero always comes first; once there are cards it speaks to a returning collector.
    const has = n > 0, val = $('#hValue');
    $('#home').classList.toggle('hascards', has); $('#hero').classList.toggle('returning', has);
    $('#heroTitle').textContent = has ? 'Scan your next card' : 'What’s your card worth?';
    $('#heroSub').textContent = has ? 'Hold it up to the camera and see today’s price in seconds.'
      : 'Point your camera at any card, in English, Japanese or 7 other languages. We read it and pull today’s prices.';
    val.hidden = !has && !wants.length;   // a $0.00 tile says nothing on day one
    paintHomeSet(); paintHomeBackup();

    const bn = binder.items.length;
    $('#hStack .mlabel').textContent = bn ? `${bn} ${bn === 1 ? 'card' : 'cards'} waiting in your stack · tap to see` : 'Binder mode: scan card after card, see the total';

    $('#hRecentWrap').hidden = !recent.length;
    $('#hRecent').innerHTML = recent.slice(0, 10).map((x, i) => `<button type="button" class="rcard" data-r="${i}">${img(x.thumb || x.image, '')}<b>${esc(x.name)}</b><span>${esc(x.price != null ? money(x.price, x.currency) : x.setName)}</span></button>`).join('');
  }
  // Home: the set you're closest to finishing (needs the set list, so it fills in a moment later).
  let homeSetTok = 0;
  async function paintHomeSet() {
    const tok = ++homeSetTok, el = $('#hSet');
    if (!col.length) { el.hidden = true; return; }
    let names, sizes;
    try { sizes = await tcgdexSets(); names = await setNames(); } catch (e) { return; }
    if (tok !== homeSetTok) return;
    const rows = [...ownedBySet(col, names)].map(([id, o]) => { const st = sizes.get(id) || {}, total = st.total || st.official || 0; return { id, name: names.get(id) || id, have: Math.min(o.keys.size, total), total }; })
      .filter(r => r.total).sort((a, b) => b.have / b.total - a.have / a.total || b.have - a.have);
    const r = rows[0]; el.hidden = !r; if (!r) return;
    const pct = Math.round(r.have / r.total * 100);
    el.dataset.set = r.id;
    $('#hSetName').textContent = r.name;
    $('#hSetNote').textContent = `${r.have} of ${r.total} · ${r.total - r.have} to go` + (rows.length > 1 ? ` · ${rows.length} sets started` : '');
    $('#hSetPct').textContent = pct + '%';
    $('#hSetRing .rfill').setAttribute('stroke-dasharray', `${Math.max(2, pct)} 100`);
  }
  // Home: until there's a backup, a nudge once the collection is worth keeping safe.
  const NUDGE_KEY = 'card-scanner-backup-nudge';
  function paintHomeBackup() {
    let done = false; try { done = !!localStorage.getItem(NUDGE_KEY); } catch (e) {}
    let code = null; try { code = bk.code; } catch (e) { return; }   // bk is set up further down; Home can paint before that
    const n = cardCount(), el = $('#hBackup');
    el.hidden = !(n >= 5 && !code && !done);
    if (!el.hidden) $('#hBackupNote').textContent = `Your ${n} cards live only on this phone. Back them up in 1 tap`;
  }
  const backupDone = () => { try { localStorage.setItem(NUDGE_KEY, String(Date.now())); } catch (e) {} };
  $('#hSet').addEventListener('click', e => { const id = e.currentTarget.dataset.set; if (id) openSetView(id, 'sets'); else show('sets'); });
  $('#hBackup').addEventListener('click', () => {
    show('settings');
    const g = ($('#codeBackup') && !$('#codeBackup').hidden ? $('#codeBackup') : $('#exportCol')) || null;
    const box = g && g.closest('.list, .group'); if (!box) return;
    setTimeout(() => { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash'); }, 120);
  });

  function renderRecents() {
    $('#recEmpty').hidden = recent.length > 0;
    $('#recGrid').innerHTML = recent.map((x, i) => `<button type="button" class="tilecard" data-r="${i}" aria-label="${esc(x.name)}">
      <span class="art">${img(x.thumb || x.image)}${x.graded ? `<span class="badge grade">${esc(x.graded)}</span>` : ''}</span>
      <span class="tn">${esc(x.name)}</span>
      <span class="tm">${esc([x.setName, x.number].filter(Boolean).join(' · '))}</span>
      <span class="tv">${x.price != null ? esc(money(x.price, x.currency)) : '&nbsp;'}</span></button>`).join('');
  }
  $('#recGrid').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b && recent[+b.dataset.r]) openRecent(recent[+b.dataset.r]); });
  $('#recBack').addEventListener('click', () => show('home'));
  $('#top10Back').addEventListener('click', () => show('explore'));
  $('#hRecent').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b && recent[+b.dataset.r]) openRecent(recent[+b.dataset.r]); });
  $('#hTop').addEventListener('click', () => { const x = col.find(y => y.id === $('#hTop').dataset.id); if (x) openSaved(x); });
  $('#hValue').addEventListener('click', () => show('collection'));
  $('#heroScan').addEventListener('click', () => openCamera());
  $('#heroSearch').addEventListener('click', () => { show('explore'); $('#qName').focus(); });
  $('#hSeeAll').addEventListener('click', () => show('recents'));
  const openTop10 = () => { show('top10'); fillSets(); };
  $('#hTop10').addEventListener('click', openTop10);
  $('#exTop10').addEventListener('click', openTop10);

  const openSaved = x => {
    const [n, t] = String(x.number || '').split('/');
    showResult({ name: x.name, number: n || '', total: t || '', setName: x.set, image: x.image, thumb: x.thumb, refs: x.refs || [], graded: x.graded || undefined, partial: true, tcg: null, cm: null }, x.variant);
  };

  $('#cFilter').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; cFilter = b.dataset.f; renderCol(); });
  $('#cSort').addEventListener('click', () => { const k = Object.keys(SORTS); cSort = k[(k.indexOf(cSort) + 1) % k.length]; renderCol(); });

  /* ---------- Saved-card sheet: condition, quantity, remove ---------- */
  let sheetId = null;
  function paintSheet() {
    const x = col.find(y => y.id === sheetId); if (!x) { closeSheet(); return; }
    $('#iImg').src = thumbOf(x); $('#iImg').alt = x.name;
    $('#iName').textContent = x.name;
    $('#iMeta').textContent = [x.graded, x.set, x.number, x.variantName].filter(Boolean).join(' · ');
    const q = qtyOf(x), u = unitValue(x);
    $('#iVal').textContent = money(condValue(x), x.currency) + (q > 1 && u != null ? ` · ${money(u, x.currency)} each` : '') + (x.est && x.currency === 'USD' ? ' · estimated from Cardmarket' : '');
    document.querySelectorAll('#iCond button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.c === condOf(x))));
    $('#iQty').textContent = String(q);
  }
  function openSheet(id) {
    sheetId = id; $('#iRemove').textContent = 'Remove from collection'; delete $('#iRemove').dataset.sure;
    paintSheet(); $('#itemSheet').hidden = false; setTimeout(() => $('#iClose').focus(), 30);
  }
  function closeSheet() { $('#itemSheet').hidden = true; sheetId = null; }
  const sheetItem = () => col.find(y => y.id === sheetId);
  $('#items').addEventListener('click', e => { const b = e.target.closest('[data-id]'); if (b) openSheet(b.dataset.id); });
  $('#iCond').addEventListener('click', e => { const b = e.target.closest('[data-c]'), x = sheetItem(); if (!b || !x) return; x.cond = b.dataset.c; saveCol(); paintSheet(); renderCol(); });
  $('#iLess').addEventListener('click', () => { const x = sheetItem(); if (!x) return; x.qty = Math.max(1, qtyOf(x) - 1); saveCol(); paintSheet(); renderCol(); });
  $('#iMore').addEventListener('click', () => { const x = sheetItem(); if (!x) return; x.qty = Math.min(999, qtyOf(x) + 1); saveCol(); paintSheet(); renderCol(); });
  $('#iView').addEventListener('click', () => { const x = sheetItem(); closeSheet(); if (x) openSaved(x); });
  $('#iRemove').addEventListener('click', e => {
    const b = e.currentTarget;
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to remove'; return; }
    col = col.filter(y => y.id !== sheetId); saveCol(); closeSheet(); renderCol(); toast('Removed from your collection');
  });
  $('#iClose').addEventListener('click', closeSheet);
  $('#iBackdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#itemSheet').hidden) closeSheet(); });

  /* ---------- Wish list (stored in this browser): cards you're after, with the price when you added them ---------- */
  const WANT_KEY = 'card-scanner-wants';
  let wants = [];
  try { wants = JSON.parse(localStorage.getItem(WANT_KEY) || '[]'); if (!Array.isArray(wants)) wants = []; } catch (e) { wants = []; }
  const saveWants = () => { try { localStorage.setItem(WANT_KEY, JSON.stringify(wants)); } catch (e) { toast('Couldn’t save — storage is full or blocked.'); } syncAlertsSoon(); markBackupDirty(); };
  const isWanted = c => !!c && wants.some(w => sameRecent(w, c));
  // Change since the card was added (negative = cheaper); null when it can't be compared.
  const wantChange = w => num(w.addPrice) && num(w.price) && w.currency === w.addCurrency ? w.price - w.addPrice : null;
  function toggleWant(c, p) {
    if (isWanted(c)) { wants = wants.filter(w => !sameRecent(w, c)); saveWants(); return false; }
    const pr = p && num(p.price) ? p : null;
    wants.unshift({ refs: c.refs || [], name: c.name, number: c.number || '', total: c.total || '', setName: c.setName || '', thumb: c.thumb || '', image: c.image || '',
      lang: c.lang || 'en', variant: pr ? pr.variant : null, addPrice: pr ? pr.price : null, addCurrency: pr ? pr.currency : null,
      price: pr ? pr.price : null, currency: pr ? pr.currency : null, pid: (c.tcg && c.tcg.pid) || '', at: Date.now(), checked: today() });
    saveWants(); return true;
  }
  function paintWantBtn() {
    const on = isWanted(current);
    $('#wantBtn').setAttribute('aria-pressed', String(on));
    $('#wantLabel').textContent = on ? 'On wish list ✓' : 'Add to wish list';
  }
  $('#wantBtn').addEventListener('click', () => {
    if (!current) return;
    const on = toggleWant(current, $('#rSpin').hidden ? priceFor(current, currentVariant) : null);
    paintWantBtn(); toast(on ? 'Added to your wish list' : 'Removed from your wish list');
  });

  function wantLinks(w) {
    const c = { ...w, tcg: w.pid ? { pid: w.pid, variants: [] } : null };
    return [
      REGION === 'eu' ? ['Cardmarket', `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(w.name)}`] : ['TCGplayer', affiliateUrl(tcgplayerUrl(c, null), 'wants')],
      ['eBay', affiliateUrl(ebayUrl(w), 'wants')]
    ].map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener sponsored">${n} ↗</a>`).join('');
  }
  function renderWants() {
    $('#wantsEmpty').hidden = wants.length > 0;
    $('#wantAff').hidden = !wants.length || !affiliateOn();
    $('#wantList').innerHTML = wants.map((w, i) => {
      const d = wantChange(w);
      const ch = d == null || Math.abs(d) < 0.005 ? '' : d < 0
        ? ` <span class="drop">▼ ${esc(money(-d, w.currency))} cheaper</span>` : ` <span class="rise">▲ ${esc(money(d, w.currency))}</span>`;
      return `<div class="wantrow" data-w="${i}">
        <button type="button" class="wimg" data-open="${i}" aria-label="See prices for ${esc(w.name)}">${img(w.thumb || w.image)}</button>
        <div><div class="wn">${esc(w.name)}</div><div class="wm">${esc([w.setName, w.number && '#' + w.number + (w.total ? '/' + w.total : '')].filter(Boolean).join(' · '))}</div>
          <div class="wp">${num(w.price) ? esc(money(w.price, w.currency)) : 'No price yet'}${ch}</div>
          <div class="wb">${wantLinks(w)}</div></div>
        <button type="button" class="wx" data-x="${i}" aria-label="Remove ${esc(w.name)} from wish list">×</button></div>`;
    }).join('');
  }
  // Check every wanted card's price (one at a time; each is a single quick request).
  let wantsTok = 0;
  async function refreshWants() {
    const tok = ++wantsTok; let n = 0;
    for (const w of wants.slice()) {
      if (tok !== wantsTok) return;
      $('#wantsMsg').textContent = `Checking prices ${++n} of ${wants.length}…`;
      try {
        const c = await refreshCard(w.refs || [], null, w);
        w.checked = today();
        if (!c) { saveWants(); continue; }
        for (const r of c.refs) if (!w.refs.some(q => q.src === r.src && q.id === r.id)) w.refs.push({ ...r });
        const p = priceFor(c, w.variant);
        if (num(p.price)) {
          w.price = p.price; w.currency = p.currency; w.checked = today();
          if (!num(w.addPrice) || w.addCurrency !== p.currency) { w.addPrice = p.price; w.addCurrency = p.currency; w.variant = p.variant; }
        }
        if (c.tcg && c.tcg.pid) w.pid = c.tcg.pid;
        if (!w.thumb && c.thumb) w.thumb = c.thumb;
        saveWants(); if (tok === wantsTok && !$('#wants').hidden) renderWants();
      } catch (e) {}
    }
    if (tok === wantsTok) $('#wantsMsg').textContent = '';
  }
  $('#wantList').addEventListener('click', e => {
    const x = e.target.closest('[data-x]'), o = e.target.closest('[data-open]');
    if (x) { wants.splice(+x.dataset.x, 1); saveWants(); renderWants(); return; }
    if (o) { const w = wants[+o.dataset.open]; if (w) showResult({ ...w, partial: true, tcg: null, cm: null }, w.variant); }
  });
  /* ---------- Price-drop alerts (needs the alerts service set up in Cloudflare; hidden otherwise) ---------- */
  const ALERT_KEY = 'card-scanner-alerts';
  const alertsOn = () => { try { return localStorage.getItem(ALERT_KEY) === '1'; } catch (e) { return false; } };
  let alertCfgP = null;
  const alertConfig = () => (alertCfgP = alertCfgP || fetch('/api/alerts', { cache: 'no-store' }).then(r => r.ok ? r.json() : { configured: false }).catch(() => { alertCfgP = null; return { configured: false }; }));
  const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const homeScreenApp = () => !!(window.navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));
  const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  async function paintAlerts() {
    const cfg = await alertConfig(), row = $('#alertRow');
    row.hidden = !cfg.configured || !wants.length;
    if (row.hidden) return;
    const ok = canPush(), on = ok && alertsOn() && Notification.permission === 'granted';
    $('#alertBtn').textContent = on ? 'Turn off' : 'Turn on';
    $('#alertBtn').className = 'btn ' + (on ? 'outline' : 'ruby');
    $('#alertBtn').disabled = !ok;
    $('#alertNote').textContent = !ok
      ? (/iPhone|iPad|iPod/.test(navigator.userAgent) && !homeScreenApp() ? 'On iPhone, add Cardside to your Home Screen first (Share → Add to Home Screen), then turn alerts on from there.' : 'This browser can’t show notifications.')
      : on ? 'On: you’ll get a notification when a card here gets cheaper.'
      : Notification.permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser settings, then try again.'
      : 'Get a notification when a card on your wish list gets cheaper.';
  }
  // What the alerts service needs: each wanted card's TCGdex id, name and the price when it was added.
  const alertItems = () => wants.map(w => {
    const r = (w.refs || []).find(x => x.src === 'tcgdex' && (!x.lang || x.lang === 'en'));
    return r ? { id: r.id, name: w.name, base: num(w.addPrice), cur: w.addCurrency || w.currency || 'USD', variant: w.variant || null } : null;
  }).filter(Boolean);
  async function syncAlerts() {
    if (!alertsOn() || !canPush()) return;
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (!sub) { localStorage.removeItem(ALERT_KEY); return; }
      await fetch('/api/alerts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sub: sub.toJSON(), items: alertItems(), region: REGION }) });
    } catch (e) {}
  }
  let alertSyncT = 0;
  const syncAlertsSoon = () => { if (alertsOn()) { clearTimeout(alertSyncT); alertSyncT = setTimeout(syncAlerts, 1500); } };
  $('#alertBtn').addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const reg = await navigator.serviceWorker.ready;
      if (alertsOn() && Notification.permission === 'granted') {
        const sub = await reg.pushManager.getSubscription();
        if (sub) { await fetch('/api/alerts', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
        localStorage.removeItem(ALERT_KEY); toast('Price-drop alerts are off');
      } else {
        if (await Notification.requestPermission() !== 'granted') { toast('Notifications weren’t allowed'); return; }
        const cfg = await alertConfig();
        const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(cfg.key) });
        localStorage.setItem(ALERT_KEY, '1');
        await syncAlerts();
        toast('Price-drop alerts are on');
      }
    } catch (err) { toast('Couldn’t change alerts. Try again.'); }
    finally { b.disabled = false; paintAlerts(); }
  });

  $('#openWants').addEventListener('click', () => show('wants'));
  $('#wantsBack').addEventListener('click', () => show('collection'));
  $('#hWants').addEventListener('click', () => show('wants'));

  /* ---------- Set progress: how much of each set you own ---------- */
  let setNamesP = null;
  const setNames = () => (setNamesP = setNamesP || tcgdexSets().then(m => new Map([...m].map(([id, st]) => [id, st.name]))).catch(e => { setNamesP = null; throw e; }));
  async function renderSets() {
    let names, sizes;
    try { sizes = await tcgdexSets(); names = await setNames(); } catch (e) { $('#setList').innerHTML = '<p class="msg">Couldn’t load the set list. Check your connection.</p>'; return; }
    const owned = ownedBySet(col, names);
    const rows = [...owned].map(([id, o]) => { const st = sizes.get(id) || {}, total = st.total || st.official || 0; return { id, name: names.get(id) || id, have: o.keys.size, total }; })
      .filter(r => r.total).sort((a, b) => b.have / b.total - a.have / a.total || b.have - a.have);
    $('#setsEmpty').hidden = rows.length > 0;
    $('#setList').innerHTML = rows.map(r => `<button type="button" class="setrow" data-set="${esc(r.id)}">
      <span class="sn">${esc(r.name)}<small>${Math.min(r.have, r.total)} of ${r.total}</small></span>
      <span class="bar"><i style="width:${Math.min(100, r.have / r.total * 100).toFixed(1)}%"></i></span></button>`).join('');
    const sel = $('#anySet');
    if (sel.options.length < 2) {
      try {
        const all = await allSets();
        sel.innerHTML = '<option value="">Open any set…</option>' + all.map(st => `<option value="${esc(st.id)}">${esc(st.name)}${st.releaseDate ? ' (' + esc(String(st.releaseDate).slice(0, 4)) + ')' : ''}</option>`).join('');
      } catch (e) {}
    }
  }
  function setsNote() {
    const n = wants.length;
    const cheaper = wants.filter(w => (wantChange(w) || 0) < -0.005).length;
    $('#wantsNote').textContent = n ? `${n} ${n === 1 ? 'card' : 'cards'}` + (cheaper ? ` · ${cheaper} cheaper` : '') : 'Cards you’re after';
    const hs = $('#hSet');
    $('#setsNote').textContent = hs && !hs.hidden && $('#hSetName').textContent ? `${$('#hSetName').textContent}: ${$('#hSetPct').textContent}` : 'See what you’re missing';
  }

  // One set: every card in it, owned ones marked, missing ones with a heart to add them to the wish list.
  let sv = null, svFilter = 'all';
  // from: the page it was opened from ('sets' in Collection, 'allsets' in Explore); Back returns there.
  let svFrom = 'sets';
  async function openSetView(id, from = 'sets') {
    svFrom = from; SUBPAGES.setview = from === 'allsets' ? 'explore' : 'collection';
    $('#svGrid').classList.toggle('browse', from === 'allsets');   // browsing from Explore: every card in full colour, owned ones still ticked
    sv = { id, cards: null, name: '' }; svFilter = 'all';
    show('setview');
    $('#svName').textContent = 'Loading…'; $('#svGrid').innerHTML = ''; $('#svOwned').textContent = ''; $('#svBar').style.width = '0';
    $('#svMsg').innerHTML = spinner('Loading the set…');
    try {
      const d = await getJSON(`${TCGDEX}/sets/${encodeURIComponent(id)}`, 15000);
      if (!sv || sv.id !== id) return;
      if (!d || !d.cards) throw new Error('empty');
      const cc = d.cardCount || {};
      sv = { id, name: d.name, official: cc.official || '', cards: d.cards, art: new Map() };
      $('#svMsg').textContent = '';
      renderSetView();
      // Cards TCGdex has no picture for (common in new sets) borrow one from the artwork index, then the grid redraws.
      if (d.cards.some(c => !c.image)) artMeta().then(meta => {
        if (!meta || !sv || sv.id !== id) return;
        for (const c of sv.cards) if (!c.image) { const pic = borrowedArt(meta, c.id); if (pic) sv.art.set(c.id, pic); }
        if (sv.art.size) renderSetView();
      });
    } catch (e) { if (sv && sv.id === id) { $('#svName').textContent = 'Set'; $('#svMsg').textContent = 'Couldn’t load this set. Check your connection and try again.'; } }
  }
  function renderSetView() {
    if (!sv || !sv.cards) return;
    const names = new Map([[sv.id, sv.name]]);
    const o = ownedBySet(col, names).get(sv.id);
    const cards = sv.cards.map(c => ({ ...c, own: ownsCard(o, c) })).sort((a, b) => byCardNumber(a.localId, b.localId));
    const have = cards.filter(c => c.own).length;
    $('#svName').textContent = sv.name;
    $('#svOwned').textContent = `You own ${have} of ${cards.length}`;
    $('#svBar').style.width = (cards.length ? have / cards.length * 100 : 0).toFixed(1) + '%';
    document.querySelectorAll('#svFilter button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === svFilter)));
    const heart = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>';
    const list = cards.filter(c => svFilter === 'all' || (svFilter === 'owned') === c.own);
    $('#svGrid').innerHTML = list.map(c => {
      const card = svCard(c), w = isWanted(card);
      return `<div class="tilecard${c.own ? '' : ' missing'}"><button type="button" class="art" data-c="${esc(c.id)}" aria-label="${esc(c.name)} #${esc(c.localId)}${c.own ? ', owned' : ''}" style="border:0;padding:0;width:100%">${img(card.thumb || cardPlaceholder(c.name, '#' + c.localId), '', true)}${c.own ? '<span class="badge own">✓</span>' : ''}</button>
        ${c.own ? '' : `<button type="button" class="wantt" data-w="${esc(c.id)}" aria-pressed="${w}" aria-label="${w ? 'Remove from' : 'Add to'} wish list">${heart}</button>`}
        <span class="tn">${esc(c.name)}</span><span class="tm">#${esc(c.localId)}</span></div>`;
    }).join('') || `<p class="msg">${svFilter === 'missing' ? 'You have every card in this set!' : 'None yet.'}</p>`;
  }
  // A set-page card's picture: TCGdex's, else one borrowed from the artwork index (sv.art), else none.
  const svPic = c => c.image ? { image: c.image + '/high.webp', thumb: c.image + '/low.webp' } : (sv && sv.art && sv.art.get(c.id)) || null;
  const svCard = c => { const p = svPic(c); return { name: c.name, number: c.localId, total: sv.official || '', setName: sv.name, image: p ? p.image : '', thumb: p ? p.thumb : '', refs: [{ src: 'tcgdex', id: c.id }], lang: 'en' }; };
  $('#svGrid').addEventListener('click', e => {
    const w = e.target.closest('[data-w]'), o = e.target.closest('[data-c]');
    const find = id => sv && sv.cards && sv.cards.find(c => c.id === id);
    if (w) { const c = find(w.dataset.w); if (c) { const on = toggleWant(svCard(c), null); toast(on ? `${c.name} added to your wish list` : 'Removed from your wish list'); renderSetView(); } return; }
    if (o) { const c = find(o.dataset.c); if (c) showResult({ ...svCard(c), partial: true, tcg: null, cm: null }); }
  });
  $('#svFilter').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; svFilter = b.dataset.f; renderSetView(); });
  $('#setList').addEventListener('click', e => { const b = e.target.closest('[data-set]'); if (b) openSetView(b.dataset.set); });
  $('#anySet').addEventListener('change', () => { const v = $('#anySet').value; $('#anySet').value = ''; if (v) openSetView(v); });
  $('#openSets').addEventListener('click', () => show('sets'));
  $('#setsBack').addEventListener('click', () => show('collection'));
  $('#setviewBack').addEventListener('click', () => show(svFrom));
  /* ---------- All Sets (Explore): every set, newest first, grouped by series; tap one to see its cards in number order ---------- */
  let asSets = null;
  async function renderAllSets() {
    if (!asSets) {
      $('#asMsg').innerHTML = spinner('Loading sets…');
      try { asSets = (await allSets()).slice().sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || ''))); $('#asMsg').textContent = ''; }
      catch (e) { $('#asMsg').textContent = 'Couldn’t load the sets. Check your connection and try again.'; return; }
    }
    const q = normSetName($('#asFilter').value);
    const list = asSets.filter(st => !q || normSetName(st.name).includes(q) || normSetName(st.series).includes(q));
    const groups = new Map();
    for (const st of list) { const k = st.series || 'Other'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(st); }
    const chev = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    $('#asList').innerHTML = [...groups].map(([g, sts]) => `<h2 class="asgroup">${esc(g)}</h2>` + sts.map(st => `<button type="button" class="asrow" data-set="${esc(st.id)}">
      <span class="sym">${st.symbol ? `<img src="${esc(st.symbol)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>
      <span class="an">${esc(st.name)}<small>${esc([st.releaseDate && String(st.releaseDate).slice(0, 4), st.total && st.total + ' cards'].filter(Boolean).join(' · '))}</small></span>${chev}</button>`).join('')).join('')
      || '<p class="msg">No set matches that.</p>';
  }
  $('#exAllSets').addEventListener('click', () => show('allsets'));
  $('#allsetsBack').addEventListener('click', () => show('explore'));
  $('#asFilter').addEventListener('input', renderAllSets);
  $('#asList').addEventListener('click', e => { const b = e.target.closest('[data-set]'); if (b) openSetView(b.dataset.set, 'allsets'); });



  /* ---------- Binder mode: keep the camera open, add each card read to a stack, add the stack to the collection at the end ---------- */
  const BINDER_KEY = 'card-scanner-binder';
  const binder = { on: false, next: false, items: [], needEmpty: false };
  try { const b = JSON.parse(localStorage.getItem(BINDER_KEY) || '[]'); if (Array.isArray(b)) binder.items = b; } catch (e) {}
  const saveBinder = () => { try { localStorage.setItem(BINDER_KEY, JSON.stringify(binder.items)); } catch (e) { toast('Couldn’t save — storage is full or blocked.'); } };
  const binderTotal = () => { const cur = REGION === 'eu' ? 'EUR' : 'USD'; return { cur, sum: binder.items.reduce((t, x) => t + (x.p && x.p.currency === cur && num(x.p.price) ? x.p.price : 0), 0) }; };
  function paintBinderCount() { $('#binderCount').textContent = String(binder.items.length); }
  function openBinder() { binder.next = true; openCamera(); }
  // Called by present() in binder mode: add the card and go straight back to scanning.
  function binderAdd(card, how) {
    scanning = false; clearTimeout(loopTimer);
    const last = binder.items[0];
    if (binder.needEmpty && last && sameRecent(last.card, card)) {   // the card just added is still in the box
      camStatus('Already added: ' + card.name, 'Take it away and put the next card in the box', false);
      setTimeout(resumeScan, 800); return;
    }
    const p = priceFor(card, null);
    binder.items.unshift({ card, p, how, at: Date.now() }); saveBinder(); binder.needEmpty = true;
    paintBinderCount(); setGuide('found'); setSteps(3);
    const t = binderTotal();
    camStatus(`Added: ${card.name}${num(p.price) ? ' · ' + money(p.price, p.currency) : ''}`,
      `${binder.items.length} ${binder.items.length === 1 ? 'card' : 'cards'} · ${money(t.sum, t.cur)} so far — next card`, false);
    try { if (navigator.vibrate) navigator.vibrate(30); } catch (e) {}
    setTimeout(resumeScan, 900);
  }
  // Printing picker for a stacked card (holo, reverse holo …), each with its price; plain text when there's only one.
  function printingPick(c, p, i) {
    const cm = useCm(c), opts = cm ? cmList(c).filter(x => x.trend || x.avg) : (hasTcg(c) ? c.tcg.variants : []);
    if (opts.length < 2) return p && p.variantName ? ' · ' + esc(p.variantName) : '';
    return ` <select class="bvar" data-v="${i}" aria-label="Printing of ${esc(c.name)}">` + opts.map(o => `<option value="${esc(o.key)}"${p && p.variant === o.key ? ' selected' : ''}>${esc(o.name || 'Standard')} · ${esc(money(cm ? (o.trend || o.avg) : o.best, cm ? 'EUR' : 'USD'))}</option>`).join('') + '</select>';
  }
  function renderBinder() {
    const t = binderTotal(), n = binder.items.length;
    $('#bTotal').textContent = moneyZ(t.sum, t.cur);
    $('#bCount').textContent = `${n} ${n === 1 ? 'card' : 'cards'}`;
    $('#bEmpty').hidden = n > 0; $('#bAdd').disabled = !n; $('#bClear').hidden = !n;
    $('#bAdd').textContent = n ? `Add all ${n} to collection` : 'Add all to collection';
    delete $('#bClear').dataset.sure; $('#bClear').textContent = 'Clear this stack';
    $('#bCare').hidden = !(n && REGION === 'us' && AFFILIATE.amazonTag);
    $('#bCareLink').href = affiliateUrl(amazonUrl('9 pocket trading card binder pages'), 'binder');
    $('#bList').innerHTML = binder.items.map((x, i) => {
      const c = x.card;
      return `<div class="wantrow"><button type="button" class="wimg" data-open="${i}" aria-label="See prices for ${esc(c.name)}">${img(c.thumb || c.image)}</button>
        <div><div class="wn">${esc(c.name)}</div><div class="wm">${esc([c.setName, c.number && '#' + c.number + (c.total ? '/' + c.total : '')].filter(Boolean).join(' · '))}</div>
          <div class="wp">${x.p && num(x.p.price) ? esc(money(x.p.price, x.p.currency)) : 'No price yet'}${printingPick(c, x.p, i)}</div></div>
        <button type="button" class="wx" data-x="${i}" aria-label="Remove ${esc(c.name)}">×</button></div>`;
    }).join('');
  }
  $('#bList').addEventListener('change', e => {
    const sel = e.target.closest('select[data-v]'), it = sel && binder.items[+sel.dataset.v];
    if (it) { it.p = priceFor(it.card, sel.value); saveBinder(); renderBinder(); }
  });
  $('#bList').addEventListener('click', e => {
    const x = e.target.closest('[data-x]'), o = e.target.closest('[data-open]');
    if (x) { binder.items.splice(+x.dataset.x, 1); saveBinder(); renderBinder(); return; }
    if (o) { const it = binder.items[+o.dataset.open]; if (it) showResult(it.card, it.p && it.p.variant); }
  });
  $('#bAdd').addEventListener('click', () => {
    const n = binder.items.length; if (!n) return;
    for (const x of binder.items.slice().reverse()) colAdd(x.card, x.p || priceFor(x.card, null), null, 1);
    saveCol(); binder.items = []; saveBinder(); renderCol();
    toast(`Added ${n} ${n === 1 ? 'card' : 'cards'} to your collection`); show('collection');
  });
  $('#bClear').addEventListener('click', e => {
    const b = e.currentTarget;
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to clear'; return; }
    binder.items = []; saveBinder(); renderBinder();
  });
  $('#bMore').addEventListener('click', openBinder);
  $('#binderBack').addEventListener('click', () => show('home'));
  $('#binderDone').addEventListener('click', () => { closeCamera(); show('binder'); });
  $('#hStack').addEventListener('click', () => binder.items.length ? show('binder') : openBinder());
  $('#cStack').addEventListener('click', () => binder.items.length ? show('binder') : openBinder());

  // Add a card to the collection, or add to the quantity if the same printing is already there. cond: null keeps the saved one.
  function colAdd(card, p, cond, qty) {
    const same = col.find(x => x.refs && card.refs && x.refs[0] && card.refs[0] && x.refs[0].id === card.refs[0].id && (x.refs[0].lang || 'en') === (card.refs[0].lang || 'en') && (x.variant || null) === (p.variant || null));
    if (same) {
      same.qty = Math.min(999, qtyOf(same) + qty); if (cond) same.cond = cond; if (card.graded) same.graded = card.graded; Object.assign(same, p, { checked: today() });
      return same;
    }
    col.unshift({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      refs: card.refs, name: card.name, set: card.setName,
      number: (card.number || '') + (card.total ? '/' + card.total : ''),
      image: card.image || '', thumb: card.thumb || '', ...p, cond: cond || 'NM', qty, checked: today(), graded: card.graded || ''
    });
    return null;
  }
  $('#saveCard').addEventListener('click', () => {
    if (!current || !$('#rSpin').hidden) return;
    const p = priceFor(current, currentVariant);
    const same = colAdd(current, p, rCond, rQty);
    if (same) {
      saveCol(); renderCol();
      $('#saveMsg').textContent = `Already saved — now ×${qtyOf(same)}`; $('#saveLabel').textContent = `In collection ×${qtyOf(same)} ✓`;
      toast(`Already in your collection — now ×${qtyOf(same)}`);
      return;
    }
    saveCol(); renderCol();
    $('#saveMsg').textContent = 'Added to your collection'; $('#saveLabel').textContent = 'Added ✓';
    toast('Added to your collection');
  });

  /* ---------- Sharing: a card (its web page, which shows a picture preview), or the collection as a picture ---------- */
  const SITE = 'https://cardside.app';
  // Share through the phone's share sheet; without one, save the picture or copy the link.
  async function shareOut({ title, text, url, file }) {
    try {
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ title, text: `${text} ${url}`, files: [file] }); return; }
      if (!file && navigator.share) { await navigator.share({ title, text, url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    if (file) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Picture saved: share it from your photos or downloads'); return;
    }
    try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Link copied'); } catch (e) { toast('Couldn’t share from this browser'); }
  }
  $('#shareBtn').addEventListener('click', () => {
    const c = current; if (!c) return;
    const ref = (c.refs || []).find(r => r.src === 'tcgdex' && (!r.lang || r.lang === 'en'));
    const p = $('#rSpin').hidden ? priceFor(c, currentVariant) : { price: null };
    const name = `${c.name}${c.setName ? ' (' + c.setName + (c.number ? ' #' + c.number : '') + ')' : ''}`;
    shareOut({ title: c.name, url: ref ? `${SITE}/cards/${encodeURIComponent(ref.id)}` : SITE + '/',
      text: num(p.price) ? `${name} is worth about ${money(p.price, p.currency)}. Checked with Cardside, the free card scanner:` : `${name} on Cardside, the free card scanner:` });
  });

  // The collection as a picture: total value and the six most valuable cards.
  const loadImg = src => new Promise(res => {
    if (!src) return res(null);
    const im = new Image(); im.crossOrigin = 'anonymous'; im.decoding = 'async';
    const t = setTimeout(() => res(null), 5000);
    im.onload = () => { clearTimeout(t); res(im); }; im.onerror = () => { clearTimeout(t); res(null); };
    im.src = preferredImage(src);
  });
  function rrect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  async function collectionPicture() {
    const cur = mainCur(), n = cardCount();
    const top = col.filter(x => x.currency === cur).sort((a, b) => (condValue(b) || 0) - (condValue(a) || 0)).slice(0, 6);
    const W = 1080, H = 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), font = (w, s) => `${w} ${s}px Geist, Inter, system-ui, -apple-system, sans-serif`;
    const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#B3132A'); g.addColorStop(1, '#4A0710');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; ctx.font = font(700, 44); ctx.fillText('Cardside', 72, 96);
    ctx.globalAlpha = .8; ctx.font = font(500, 40); ctx.fillText('My Pokémon card collection', 72, 180); ctx.globalAlpha = 1;
    ctx.font = font(700, 112); ctx.fillText(moneyZ(sumCur(cur), cur), 72, 298);
    ctx.globalAlpha = .8; ctx.font = font(500, 38); ctx.fillText(`${n} ${n === 1 ? 'card' : 'cards'}`, 72, 352); ctx.globalAlpha = 1;
    const imgs = await Promise.all(top.map(x => loadImg(x.image || thumbOf(x))));
    const cw = 240, ch = Math.round(cw * 88 / 63), gx = 48, x0 = (W - (3 * cw + 2 * gx)) / 2, y0 = 410;
    top.forEach((x, i) => {
      const cx = x0 + (i % 3) * (cw + gx), cy = y0 + Math.floor(i / 3) * (ch + 84);
      ctx.save(); rrect(ctx, cx, cy, cw, ch, 16); ctx.clip();
      if (imgs[i]) ctx.drawImage(imgs[i], cx, cy, cw, ch); else { ctx.fillStyle = 'rgba(255,255,255,.15)'; ctx.fillRect(cx, cy, cw, ch); }
      ctx.restore();
      ctx.fillStyle = '#fff'; ctx.font = font(700, 32); ctx.textAlign = 'center';
      ctx.fillText(money(condValue(x), x.currency), cx + cw / 2, cy + ch + 46); ctx.textAlign = 'left';
    });
    ctx.globalAlpha = .85; ctx.font = font(600, 36); ctx.fillText('Scan yours free at cardside.app', 72, H - 44); ctx.globalAlpha = 1;
    return new Promise(res => cv.toBlob(b => res(b ? new File([b], 'my-cardside-collection.png', { type: 'image/png' }) : null), 'image/png'));
  }
  $('#shareCol').addEventListener('click', async e => {
    if (!col.length) { toast('Add cards to your collection first'); return; }
    const b = e.currentTarget; b.disabled = true;
    try {
      const file = await collectionPicture(), cur = mainCur(), n = cardCount();
      await shareOut({ title: 'My Pokémon card collection', file, url: SITE + '/', text: `My Pokémon card collection is worth ${moneyZ(sumCur(cur), cur)} (${n} ${n === 1 ? 'card' : 'cards'}). Tracked free with Cardside:` });
    } catch (err) { toast('Couldn’t make the picture'); }
    finally { b.disabled = false; }
  });

  $('#refreshAll').addEventListener('click', async e => {
    const b = e.currentTarget; if (!col.length) return;
    b.disabled = true; let done = 0, failed = 0, noPrice = 0;
    for (const x of col) {
      $('#colMsg').textContent = `Updating ${++done} of ${col.length}…`;
      for (const r of x.refs || []) { cache.delete(`${PTCG}/cards/${encodeURIComponent(r.id)}`); cache.delete(`${tcgBase(r.lang)}/cards/${encodeURIComponent(r.id)}`); }
      try {
        const [n, t] = String(x.number || '').split('/');   // saved as "245/198"
        const c = await refreshCard(x.refs || [], null, { name: x.name, number: n, total: t || '', lang: (x.refs && x.refs[0] && x.refs[0].lang) || 'en' });
        if (c) for (const r of c.refs) if (!(x.refs || []).some(q => q.src === r.src && q.id === r.id)) x.refs = [...(x.refs || []), { ...r }];   // remember the TCGdex id for next time
        if (!c) failed++;
        else {
          const p = priceFor(c, x.variant);
          if (p.price != null) {
            if (num(x.price) && x.currency === p.currency) { x.prevPrice = x.price; x.prevChecked = x.checked; }
            Object.assign(x, p, { est: !!p.est, checked: today() });
          } else noPrice++;
        }
      }
      catch (err) { failed++; }
    }
    saveCol(); renderCol(); b.disabled = false;
    $('#colMsg').textContent = (failed ? `Updated, but ${failed} couldn’t be reached.` : 'Prices updated.') +
      (noPrice ? ` ${noPrice} ${noPrice === 1 ? 'has' : 'have'} no ${REGION === 'eu' ? 'Cardmarket' : 'TCGplayer'} price, so the old value was kept.` : '');
  });

  $('#exportCol').addEventListener('click', async () => {
    backupDone();
    const text = JSON.stringify(col);
    try { await navigator.clipboard.writeText(text); toast('Backup copied. Paste it into a note to keep it safe.'); }
    catch (e) { window.prompt('Copy this backup text:', text); }
  });
  function exportCsv() {
    if (!col.length) { toast('Nothing to export yet.'); return; }
    const url = URL.createObjectURL(new Blob(['\uFEFF' + toCsv(col)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `card-collection-${today()}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  $('#csvCol').addEventListener('click', exportCsv);
  $('#csvCol2').addEventListener('click', exportCsv);
  $('#importCol').addEventListener('click', () => {
    const t = window.prompt('Paste a backup you copied earlier:');
    if (!t) return;
    try { const n = addBackupCards(JSON.parse(t)); toast(`Restored ${n} card${n === 1 ? '' : 's'}.`); }
    catch (e) { toast('That doesn’t look like a backup.'); }
  });

  // Add cards from a backup (pasted text or a backup code) that aren't already in the collection. Returns how many.
  function addBackupCards(arr) {
    if (!Array.isArray(arr)) throw new Error('not a backup');
    const ids = new Set(col.map(x => x.id));
    const add = arr.filter(x => x && x.name && (x.refs || x.cardId) && !ids.has(x.id)).map(x => ({
      id: String(x.id || Math.random()), name: String(x.name), set: String(x.set || ''), number: String(x.number || ''),
      refs: (Array.isArray(x.refs) ? x.refs : [{ src: 'tcgdex', id: x.cardId }]).filter(r => r && (r.src === 'ptcg' || r.src === 'tcgdex') && r.id).map(r => ({ src: r.src, id: String(r.id), ...(LANGS.includes(r.lang) ? { lang: r.lang } : {}) })),
      image: httpsOnly(x.image), thumb: httpsOnly(x.thumb),
      price: num(+x.price), currency: x.currency === 'EUR' ? 'EUR' : 'USD', variant: x.variant ? String(x.variant) : null,
      variantName: String(x.variantName || ''), checked: String(x.checked || ''),
      qty: qtyOf(x), cond: condOf(x), graded: typeof x.graded === 'string' ? x.graded.slice(0, 20) : ''
    }));
    col = add.concat(col); saveCol(); renderCol();
    return add.length;
  }
  // Same for wish-list cards.
  function addBackupWants(arr) {
    let n = 0;
    for (const w of Array.isArray(arr) ? arr : []) {
      if (!w || !w.name || !Array.isArray(w.refs) || isWanted(w)) continue;
      wants.push({ refs: w.refs.filter(r => r && (r.src === 'ptcg' || r.src === 'tcgdex') && r.id).map(r => ({ src: r.src, id: String(r.id), ...(LANGS.includes(r.lang) ? { lang: r.lang } : {}) })),
        name: String(w.name), number: String(w.number || ''), total: String(w.total || ''), setName: String(w.setName || ''), thumb: httpsOnly(w.thumb), image: httpsOnly(w.image),
        lang: LANGS.includes(w.lang) ? w.lang : 'en', variant: w.variant ? String(w.variant) : null, addPrice: num(+w.addPrice), addCurrency: w.addCurrency === 'EUR' ? 'EUR' : (w.addCurrency ? 'USD' : null),
        price: num(+w.price), currency: w.currency === 'EUR' ? 'EUR' : 'USD', pid: String(w.pid || ''), at: +w.at || Date.now(), checked: String(w.checked || '') });
      n++;
    }
    if (n) saveWants();
    return n;
  }

  /* ---------- Backup code: the collection and wish list saved on Cardside's server under a code, restorable on any phone ---------- */
  const BK_KEY = 'card-scanner-backup';
  let bk = {};
  try { bk = JSON.parse(localStorage.getItem(BK_KEY) || '{}') || {}; } catch (e) { bk = {}; }
  const saveBk = () => { try { localStorage.setItem(BK_KEY, JSON.stringify(bk)); } catch (e) {} };
  const BK_EVERY = 864e5;   // automatic backups at most once a day (the free storage allows ~1,000 saves a day in all)
  let bkCfgP = null;
  const bkConfig = () => (bkCfgP = bkCfgP || fetch('/api/backup', { cache: 'no-store' }).then(r => r.ok ? r.json() : { configured: false }).catch(() => { bkCfgP = null; return { configured: false }; }));
  async function paintBackup() {
    const on = !!(await bkConfig()).configured;
    $('#codeBackup').hidden = $('#codeRestore').hidden = !on;
    $('#codeBackupNote').textContent = bk.code ? `${bk.code} · backed up ${bk.at ? shortDate(new Date(bk.at).toISOString()) : 'never'}${bk.dirty ? ', changes not backed up yet' : ''}. Tap to back up now`
      : 'Save your collection and wish list online under a code, to restore on any phone';
  }
  async function backupNow(silent) {
    const r = await fetch('/api/backup', { method: 'POST', keepalive: !!silent, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: bk.code || null, key: bk.key || null, data: { col, wants } }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.code) throw new Error(d.error || 'backup failed');
    const isNew = d.code !== bk.code;
    // The write key (only this phone has it) lets this phone change the backup; a new code always comes with a new key.
    bk = { code: d.code, key: d.key || (isNew ? null : bk.key) || null, at: Date.now(), dirty: false }; saveBk();
    if (!silent) {
      try { await navigator.clipboard.writeText(d.code); } catch (e) {}
      toast(isNew ? `Backed up. Your code is ${d.code} (copied). Keep it somewhere safe.` : 'Backed up', isNew ? 9000 : 2600);
    }
    paintBackup();
  }
  function markBackupDirty() { if (bk.code && !bk.dirty) { bk.dirty = true; saveBk(); } }
  async function autoBackup() {
    const claim = bk.code && !bk.key;   // a code from before write keys: back up once now so this phone gets its key
    if (!claim && (!bk.code || !bk.dirty || Date.now() - (bk.at || 0) < BK_EVERY)) return;
    if (!(await bkConfig()).configured) return;
    backupNow(true).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) autoBackup(); });
  window.addEventListener('load', () => setTimeout(autoBackup, 8000));
  $('#codeBackup').addEventListener('click', async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await backupNow(false); backupDone(); } catch (err) { toast('Couldn’t back up. Check your connection and try again.'); }
    finally { b.disabled = false; }
  });
  $('#codeRestore').addEventListener('click', async () => {
    const t = window.prompt('Type your backup code, for example MAPLE-ORBIT-RIVER-COMET-4271:');
    if (!t) return;
    try {
      const r = await fetch('/api/backup?code=' + encodeURIComponent(t.trim()), { cache: 'no-store' }), d = await r.json().catch(() => ({}));
      if (!r.ok || !d.data) { toast(d.error || 'Couldn’t restore. Check the code and your connection.'); return; }
      const n = addBackupCards(d.data.col), m = addBackupWants(d.data.wants);
      // Only the phone that made a backup can change it, so this phone gets its own code the next time it backs up.
      // If this phone already has its own backup, the restored cards go into it at the next backup.
      const own = bk.code && bk.key && bk.code !== d.code;
      if (own) { if (n || m) { bk.dirty = true; saveBk(); } } else if (bk.code !== d.code) { bk = {}; saveBk(); }
      paintBackup();
      toast(`Restored ${n} ${n === 1 ? 'card' : 'cards'}${m ? ` and ${m} wish-list ${m === 1 ? 'card' : 'cards'}` : ''}.${own ? '' : ' Tap “Back up” to save this phone under its own code.'}`, own ? 3500 : 7000);
    } catch (err) { toast('Couldn’t restore. Check the code and your connection.'); }
  });

  /* ---------- Manual search ---------- */
  $('#searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    const { name, ni } = splitQuery($('#qName').value);
    if (!name && !ni) return;
    $('#qName').blur();
    const msg = $('#searchMsg'), out = $('#searchResults');
    msg.innerHTML = '<span class="spin" aria-hidden="true"></span> Searching…'; out.innerHTML = '';
    try {
      const cards = await lookup(ni, name ? [name] : [], $('#qLang').value || undefined);
      if (msg.scrollIntoView) msg.scrollIntoView({ block: 'nearest' });
      if (!cards.length) { msg.textContent = 'No cards found. Check the spelling, or leave the number empty.'; return; }
      if (cards.length === 1) { msg.textContent = ''; showResult(cards[0]); return; }
      msg.textContent = `${cards.length} matches — tap yours.${ni ? '' : ' Adding the number narrows it down.'}`;
      renderPicker(out, cards, c => showResult(c));
    } catch (err) { msg.textContent = 'Couldn’t reach the price services. Check your internet connection.'; }
  });

  /* ---------- Top cards in a set ---------- */
  let topSet = null;   // { name, cards } of the set last opened, so the region toggle can re-rank it
  function renderTop() {
    const out = $('#setResults'); if (!topSet) return;
    const top = topCards(topSet.cards, REGION, 10);
    if (!top.length) { out.innerHTML = ''; $('#setMsg').textContent = `No ${REGION === 'eu' ? 'Cardmarket' : 'TCGplayer'} prices listed for ${topSet.name}.`; return; }
    $('#setMsg').textContent = `${topSet.name}${topSet.updated ? ' · prices from ' + new Date(topSet.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''} · tap a card for details`;
    out.className = '';
    const pod = [1, 0, 2].filter(i => top[i]).map(i => {
      const x = top[i];
      return `<button type="button" data-i="${i}" class="p${i + 1}">${img(x.card.thumb, '')}<span class="pbadge">#${i + 1}</span><span class="pn">${esc(x.card.name)}</span><span class="pp">${esc(money(x.top.price, x.top.currency))}</span></button>`;
    }).join('');
    const rest = top.slice(3).map((x, k) => `<li><button type="button" data-i="${k + 3}"><span class="rk">${k + 4}</span>${img(x.card.thumb, '')}
      <span class="rn">${esc(x.card.name)}<small>#${esc(x.card.number)}${x.card.rarity ? ' · ' + esc(x.card.rarity) : ''}${x.top.variantName ? ' · ' + esc(x.top.variantName) : ''}</small></span>
      <span class="rv">${esc(money(x.top.price, x.top.currency))}</span></button></li>`).join('');
    out.innerHTML = `<div class="podium">${pod}</div>${rest ? `<ol class="ranks">${rest}</ol>` : ''}`;
    out.onclick = e => { const b = e.target.closest('button[data-i]'); if (b) showResult(top[+b.dataset.i].card); };
  }
  const setOptions = [];   // sets shown in the drop-down, in the same order
  async function fillSets() {
    const sel = $('#qSet'), msg = $('#setMsg');
    if (setOptions.length) return;
    sel.disabled = true; sel.innerHTML = '<option value="">Loading sets…</option>';
    try {
      // A Classic Collection (topIn) is ranked inside its main set's Top 10, so it isn't listed on its own here.
      const sets = (await allSets()).filter(st => !st.topIn).sort((x, y) => (y.releaseDate || '').localeCompare(x.releaseDate || ''));
      if (!sets.length) throw new Error('empty');
      setOptions.push(...sets);
      const bySeries = new Map();
      sets.forEach((st, i) => { const k = st.series || 'Other'; if (!bySeries.has(k)) bySeries.set(k, []); bySeries.get(k).push([st, i]); });
      sel.innerHTML = '<option value="">Choose a set…</option>' + [...bySeries].map(([k, list]) =>
        `<optgroup label="${esc(k)}">${list.map(([st, i]) => `<option value="${i}">${esc(st.name)}${st.topWith ? ' + Classic Collection' : ''}${st.releaseDate ? ' (' + esc(st.releaseDate.slice(0, 4)) + ')' : ''}</option>`).join('')}</optgroup>`).join('');
      sel.disabled = false;
      if (/loading|couldn/i.test(msg.textContent)) msg.textContent = '';
    } catch (err) {
      sel.innerHTML = '<option value="">Couldn’t load sets — tap to retry</option>'; sel.disabled = false;
      sel.dataset.retry = '1';
    }
  }
  let setToken = 0;
  const spinner = text => `<div class="loading" role="status"><span class="spin big" aria-hidden="true"></span><p>${text}</p></div>`;
  async function openSet(st) {
    const msg = $('#setMsg'), out = $('#setResults'), mine = ++setToken;
    topSet = null; msg.textContent = '';
    out.className = ''; out.innerHTML = spinner(`Loading ${esc(st.name)}…`);
    try {
      const r = await setTop(st, () => { if (mine === setToken) out.innerHTML = spinner(`Loading ${esc(st.name)} live — this can take a few seconds…`); });
      if (mine !== setToken) return;
      if (!r.cards.length) { out.innerHTML = ''; msg.textContent = `No prices have been published for ${st.name} yet — try again in a few days.`; return; }
      topSet = { name: st.name + (st.topWith ? ' + Classic Collection' : ''), cards: r.cards, updated: r.updated }; renderTop();
    } catch (err) { if (mine === setToken) { out.innerHTML = ''; msg.textContent = 'Couldn’t load that set (the price service may be busy). Pick it again in a moment.'; } }
  }
  $('#qSet').addEventListener('change', () => {
    const v = $('#qSet').value;
    if (v === '') { setToken++; topSet = null; $('#setResults').innerHTML = ''; $('#setMsg').textContent = ''; return; }
    if (setOptions[+v]) openSet(setOptions[+v]);
  });
  // Load the list when the page has settled, and again on tap if that failed.
  $('#qSet').addEventListener('pointerdown', () => { if (!setOptions.length) { $('#qSet').dataset.retry = ''; fillSets(); } });
  window.addEventListener('load', () => setTimeout(fillSets, 2000));
  // Check wish-list prices once a day in the background, so the home screen can say when one got cheaper.
  window.addEventListener('load', () => setTimeout(async () => {
    if (!wants.some(w => w.checked !== today())) return;
    await refreshWants().catch(() => {});
    if (!$('#home').hidden) renderHome();
  }, 5000));

  /* ---------- Region ---------- */
  const RKEY = 'card-scanner-region';
  try { const r = localStorage.getItem(RKEY); if (r === 'us' || r === 'eu') REGION = r; } catch (e) {}
  function paintRegion() {
    document.querySelectorAll('#regionPick button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.r === REGION)));
    $('#regionChipText').textContent = REGION === 'eu' ? 'EU · €' : 'US · $';
    $('#regionChip').setAttribute('aria-label', `Prices: ${REGION === 'eu' ? 'Europe, Cardmarket, euros' : 'United States, TCGplayer, dollars'}. Tap to switch`);
    $('#topRegion').textContent = REGION === 'eu' ? 'Cardmarket · EU €' : 'TCGplayer · US $';
  }
  function setRegion(r) {
    if (r === REGION) return;
    REGION = r;
    try { localStorage.setItem(RKEY, REGION); } catch (err) {}
    fxMigrate();
    paintRegion(); renderCol(); renderHome(); renderTop();
    if (!$('#result').hidden && current && $('#rSpin').hidden) { currentVariant = defaultVariant(current); renderResult(); }
    if (col.some(x => (x.currency === 'EUR') !== (REGION === 'eu')))
      $('#colMsg').textContent = 'Tap the refresh button to re-price your saved cards for this region.';
  }
  $('#regionPick').addEventListener('click', e => { const b = e.target.closest('button[data-r]'); if (b) setRegion(b.dataset.r); });
  $('#regionChip').addEventListener('click', () => { setRegion(REGION === 'eu' ? 'us' : 'eu'); toast(REGION === 'eu' ? 'Showing Europe prices (Cardmarket, €)' : 'Showing US prices (TCGplayer, $)'); });
  paintRegion();

  /* ---------- Appearance ---------- */
  // Dark by default; Light, or Auto to follow the phone. Saved in this browser.
  const TKEY = 'card-scanner-theme';
  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const themeOf = () => document.documentElement.dataset.theme || 'dark';
  function paintTheme() {
    const t = themeOf();
    document.querySelectorAll('#themePick button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.t === t)));
    const light = t === 'light' || (t === 'auto' && darkQuery && !darkQuery.matches);
    const meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.content = light ? '#F6F6F7' : '#0A0A0B';
  }
  $('#themePick').addEventListener('click', e => {
    const b = e.target.closest('button[data-t]'); if (!b) return;
    document.documentElement.dataset.theme = b.dataset.t;
    try { localStorage.setItem(TKEY, b.dataset.t); } catch (err) {}
    paintTheme();
  });
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', paintTheme);
  paintTheme();

  // No zooming in the app: iPhone ignores the viewport setting, so block pinch gestures here (double-tap zoom is off via touch-action in style.css).
  ['gesturestart', 'gesturechange'].forEach(t => document.addEventListener(t, e => e.preventDefault(), { passive: false }));
  /* ---------- Wiring ---------- */
  function stackAccept() {
    const c = foundCard, how = foundHow; if (!c) return;
    mark('accepted · stack'); foundCard = null; camMode(false); $('#freeze').hidden = true; $('#camera').classList.remove('picking');
    binderAdd(c, how);
  }
  $('#fSee').addEventListener('click', () => { const c = foundCard; if (!c) return; if (binder.on) { stackAccept(); return; } mark('accepted'); closeCamera(); showResult(c, undefined, true); });
  $('#fNot').addEventListener('click', () => {
    const c = foundCard;
    if (binder.on && c && inStack(c)) { mark('duplicate skipped'); keptCard = c; } else mark('wrong');   // a skipped duplicate isn't asked about again while it's in the box
    resumeScan();
  });
  // Keep the match (it goes to Recent scans) and go straight back to scanning; in stack mode, add it to the stack.
  $('#fNext').addEventListener('click', () => {
    if (binder.on) { stackAccept(); return; }
    const c = foundCard; if (!c) return;
    mark('accepted · scan another'); recordRecent(c, null); keptCard = c;
    try { renderHome(); } catch (e) {}
    toast('Saved to recent scans'); resumeScan();
  });
  $('#camPicker').addEventListener('click', e => { if (e.target.closest && e.target.closest('#camPickNo')) { mark('wrong'); resumeScan(); } });
  $('#rCond').addEventListener('click', e => { const b = e.target.closest('button[data-c]'); if (!b) return; rCond = b.dataset.c; paintYours(); });
  $('#rLess').addEventListener('click', () => { rQty = Math.max(1, rQty - 1); paintYours(); });
  $('#rMore').addEventListener('click', () => { rQty = Math.min(999, rQty + 1); paintYours(); });
  document.querySelectorAll('#tabs [data-tab]').forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));
  $('#startScan').addEventListener('click', openCamera);
  $('#scanAgain').addEventListener('click', openCamera);
  $('#closeCam').addEventListener('click', () => { closeCamera(); show(lastTab); });
  $('#camLast').addEventListener('click', () => { const x = recent[0]; if (!x) return; closeCamera(); openRecent(x); });
  $('#camShot').addEventListener('click', () => { if (scanning) { forceRead = true; camStatus('Reading…', 'Hold the card still'); } });
  $('#camType').addEventListener('click', () => { closeCamera(); show('explore'); $('#qName').focus(); });
  $('#backHome').addEventListener('click', () => show(lastTab));
  $('#wrongCard').addEventListener('click', () => {
    show('explore');
    if (current) $('#qName').value = current.name;
    $('#qName').focus();
  });
  $('#torch').addEventListener('click', async () => {
    const t = stream && stream.getVideoTracks()[0]; if (!t) return;
    try { torchOn = !torchOn; await t.applyConstraints({ advanced: [{ torch: torchOn }] }); $('#torch').classList.toggle('on', torchOn); }
    catch (e) { torchOn = false; }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && stream) { closeCamera(); show(lastTab); }
  });
  // Warm up the text reader when the phone is idle, well after the first screen has settled (it's heavy and can make the page stutter).
  window.addEventListener('load', () => {
    // The artwork index too (about 1 MB plus the index, saved on the phone after the first time), so the first scan has it.
    const slow = navigator.connection && (navigator.connection.saveData || /2g/.test(navigator.connection.effectiveType || ''));
    const warm = () => { getWorker().catch(() => {}); tcgdexSets().catch(() => {}); if (!slow) loadArt(); };
    setTimeout(() => (window.requestIdleCallback ? window.requestIdleCallback(warm, { timeout: 5000 }) : warm()), 2500);
  });

  // Version line in Settings. If a newer version has already downloaded (its saved copy has a newer name), say so.
  async function showVersion() {
    let next = 0;
    try { for (const k of await caches.keys()) { const m = /^card-scanner-shell-v(\d+)$/.exec(k); if (m) next = Math.max(next, +m[1]); } } catch (e) {}
    $('#appVersion').textContent = `Version ${APP_VERSION.slice(1)}` + (next > +APP_VERSION.slice(1) ? ` · version ${next} is ready: close and reopen the app to use it` : '');
  }
  showVersion();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) showVersion(); });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost'))
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));

  // Display info (Settings > About): sizes the phone gives the app, handy when something doesn't reach the screen edge.
  function dispInfo() {
    try {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
      document.body.appendChild(probe);
      const cs = getComputedStyle(probe), vv = window.visualViewport;
      const inset = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join('/');
      probe.remove();
      const standalone = (window.navigator && window.navigator.standalone) || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      $('#dispInfo').textContent = `Display: window ${window.innerWidth}×${window.innerHeight}, screen ${screen.width}×${screen.height}` +
        (vv ? `, visual ${Math.round(vv.width)}×${Math.round(vv.height)}` : '') + `, safe-area ${inset}, ${standalone ? 'Home Screen app' : 'in browser'}`;
    } catch (e) {}
  }
  dispInfo(); window.addEventListener('resize', dispInfo);
  show('home');
  // Links from the card and set web pages: /?card=<TCGdex id> opens that card's prices, /?set=<id> opens the set's card list.
  try {
    const q = new URLSearchParams(location.search), cid = q.get('card'), sid = q.get('set'), ok = v => v && /^[A-Za-z0-9.-]{1,60}$/.test(v);
    if (ok(cid)) showResult({ name: '', number: '', total: '', setName: '', image: '', thumb: '', refs: [{ src: 'tcgdex', id: cid }], partial: true, tcg: null, cm: null });
    else if (ok(sid)) openSetView(sid, 'allsets');
    else if (q.get('view') === 'wishlist') show('wants');
    else if (q.get('view') === 'allsets') show('allsets');
    else if (q.get('view') === 'scan') openCamera();
    if (cid || sid || q.get('view')) history.replaceState(null, '', location.pathname);
  } catch (e) {}
})();
}
