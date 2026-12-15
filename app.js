'use strict';
/* Card Scanner — live camera + on-device text reading + free price data.
   Price sources: pokemontcg.io and TCGdex (both free, no key). Everything runs in the browser. */

const PTCG = 'https://api.pokemontcg.io/v2';
const TCGDEX = 'https://api.tcgdex.net/v2/en';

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
const vRank = k => { const i = VARIANT_ORDER.indexOf(k); return i < 0 ? 50 : i; };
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
function fromTcgdex(c) {
  if (!c) return null;
  // TCGdex now puts prices in variants_detailed[].pricing; merge them (old top-level pricing still works).
  const pr = { tcgplayer: c.pricing && c.pricing.tcgplayer ? { ...c.pricing.tcgplayer } : null, cardmarket: c.pricing && c.pricing.cardmarket ? { ...c.pricing.cardmarket } : null };
  for (const d of Array.isArray(c.variants_detailed) ? c.variants_detailed : []) {
    const p = d && d.pricing; if (!p) continue;
    if (p.tcgplayer) { pr.tcgplayer = pr.tcgplayer || {}; for (const [k, v] of Object.entries(p.tcgplayer)) if (pr.tcgplayer[k] == null) pr.tcgplayer[k] = v; }
    if (p.cardmarket && !pr.cardmarket) pr.cardmarket = { ...p.cardmarket };
  }
  const tp = pr.tcgplayer, cm = pr.cardmarket;
  const cc = (c.set && c.set.cardCount) || {};
  return {
    name: c.name || '', number: c.localId || '', total: cc.official || cc.total || '',
    setName: (c.set && c.set.name) || '', rarity: c.rarity || '', artist: c.illustrator || '',
    image: c.image ? c.image + '/high.webp' : '', thumb: c.image ? c.image + '/low.webp' : '',
    refs: [{ src: 'tcgdex', id: c.id }],
    tcg: tp ? {
      updated: tp.updated || '', url: '',
      variants: cleanVariants(Object.entries(tp).filter(([, v]) => v && typeof v === 'object')
        .map(([k, v]) => ({ key: k, name: variantName(k), market: v.marketPrice, low: v.lowPrice, mid: v.midPrice, high: v.highPrice })))
    } : null,
    cm: cm ? {
      updated: cm.updated || '', url: '', trend: num(cm.trend), avg: num(cm.avg), avg7: num(cm.avg7), avg30: num(cm.avg30),
      low: num(cm.low), trendHolo: num(cm['trend-holo']), avg30Holo: num(cm['avg30-holo'])
    } : null
  };
}
function fromPtcg(c) {
  if (!c) return null;
  const tp = c.tcgplayer, cm = c.cardmarket, p = (cm && cm.prices) || {};
  return {
    name: c.name || '', number: c.number || '', total: (c.set && (c.set.printedTotal || c.set.total)) || '',
    setName: (c.set && c.set.name) || '', rarity: c.rarity || '', artist: c.artist || '',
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

const cardKey = c => `${String(c.name).toLowerCase().replace(/[^a-z0-9]/g, '')}|${bareNumber(c.number)}|${totalDigits(c.total)}`;
const hasTcg = c => !!(c && c.tcg && c.tcg.variants.length);
const hasCm = c => !!(c && c.cm && (c.cm.trend || c.cm.avg));

// Only show prices for the user's own region: Europe -> Cardmarket (EUR), everywhere else -> TCGplayer (USD).
const EU_REGIONS = new Set(('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE GB UK CH NO IS LI').split(' '));
function userRegion() {
  try {
    const langs = (typeof navigator !== 'undefined' && (navigator.languages || [navigator.language])) || [];
    for (const l of langs) { const m = /[-_]([A-Za-z]{2})/.exec(l || ''); if (m) return EU_REGIONS.has(m[1].toUpperCase()) ? 'eu' : 'us'; }
  } catch (e) { /* default below */ }
  return 'us';
}
const REGION = userRegion();

// Combine cards from both sources; the same printing keeps whichever source has prices.
function mergeCards(list) {
  const out = new Map();
  for (const c of list.filter(Boolean)) {
    const k = cardKey(c), a = out.get(k);
    if (!a) { out.set(k, { ...c, refs: [...c.refs] }); continue; }
    a.refs.push(...c.refs);
    if (!hasTcg(a) && hasTcg(c)) a.tcg = c.tcg;
    else if (a.tcg && c.tcg && !a.tcg.url && c.tcg.url) a.tcg = { ...a.tcg, url: c.tcg.url };
    if (!hasCm(a) && hasCm(c)) a.cm = c.cm;
    else if (a.cm && c.cm && !a.cm.url && c.cm.url) a.cm = { ...a.cm, url: c.cm.url };
    if (!a.image && c.image) { a.image = c.image; a.thumb = c.thumb; }
    for (const f of ['setName', 'rarity', 'artist']) if (!a[f] && c[f]) a[f] = c[f];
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

if (typeof module !== 'undefined') {
  module.exports = { cleanDigits, parseNumber, numberVariants, bareNumber, nameWords, variantName, fromTcgdex, fromPtcg,
    mergeCards, matchNumber, matchName, ptcgQuery, cardKey };
}

/* ================= App ================= */
if (typeof document !== 'undefined') {
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n, cur = 'USD') => num(n) != null ? n.toLocaleString(undefined, { style: 'currency', currency: cur }) : '—';
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  function toast(t, ms = 2600) {
    const el = $('#toast'); el.textContent = t; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
  }
  function show(view) {
    for (const v of ['home', 'camera', 'result']) $('#' + v).hidden = v !== view;
    window.scrollTo(0, 0);
  }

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

  // TCGdex set sizes, cached for a day.
  let setsP = null;
  function tcgdexSets() {
    if (!setsP) {
      setsP = (async () => {
        try { const c = JSON.parse(localStorage.getItem('tcgdex-sets') || 'null'); if (c && Date.now() - c.t < 864e5) return new Map(c.v); } catch (e) {}
        const list = await getJSON(`${TCGDEX}/sets`);
        const v = (list || []).map(s => [s.id, { name: s.name, official: (s.cardCount || {}).official, total: (s.cardCount || {}).total }]);
        try { localStorage.setItem('tcgdex-sets', JSON.stringify({ t: Date.now(), v })); } catch (e) {}
        return new Map(v);
      })().catch(e => { setsP = null; throw e; });
    }
    return setsP;
  }

  async function ptcgSearch(ni, words) {
    const q = ptcgQuery(ni, words);
    const url = `${PTCG}/cards?q=${encodeURIComponent(q)}&pageSize=30&orderBy=-set.releaseDate`;
    const r = await getJSON(url, 15000);
    sourceErrors.ptcg = null;
    return ((r && r.data) || []).map(fromPtcg);
  }

  async function tcgdexSearch(ni, words) {
    let brief = [];
    if (ni) {
      const lists = await Promise.all(numberVariants(ni.num).map(v =>
        getJSON(`${TCGDEX}/cards?localId=${encodeURIComponent('eq:' + v)}`).catch(() => [])));
      brief = lists.flat().filter(Boolean);
      const T = totalDigits(ni.total);
      if (T && !/^[A-Z]/i.test(String(ni.total))) {
        const sets = await tcgdexSets().catch(() => null);
        if (sets) brief = brief.filter(b => {
          const sid = b.id.slice(0, b.id.length - String(b.localId).length - 1), s = sets.get(sid);
          return s && (String(s.official) === T || String(s.total) === T);
        });
      }
      if (words && words.length) {
        const ws = words.map(w => w.toLowerCase());
        const named = brief.filter(b => ws.some(w => String(b.name).toLowerCase().includes(w)));
        if (named.length || !ni.total) brief = named;
      }
    } else if (words && words.length) {
      brief = (await getJSON(`${TCGDEX}/cards?name=${encodeURIComponent(words[0])}&pagination:page=1&pagination:itemsPerPage=40`)) || [];
    }
    const seen = new Set();
    brief = brief.filter(b => b && !seen.has(b.id) && seen.add(b.id)).slice(0, ni ? 8 : 40);
    sourceErrors.tcgdex = null;
    if (!ni) return brief.map(b => ({ ...fromTcgdex({ ...b, set: null }), partial: true }));
    const full = await Promise.all(brief.map(b => getJSON(`${TCGDEX}/cards/${encodeURIComponent(b.id)}`).catch(() => null)));
    return full.filter(Boolean).map(fromTcgdex);
  }

  // Look a card up in both sources at once and merge.
  async function lookup(ni, words) {
    const [a, b] = await Promise.allSettled([ptcgSearch(ni, words), tcgdexSearch(ni, words)]);
    if (a.status === 'rejected') noteErr('ptcg', a.reason);
    if (b.status === 'rejected') noteErr('tcgdex', b.reason);
    if (a.status === 'rejected' && b.status === 'rejected') throw new Error('offline');
    let cards = mergeCards([...(a.value || []), ...(b.value || [])].filter(c => !c.partial));
    const partial = (b.value || []).filter(c => c.partial);
    if (ni) cards = matchNumber(cards, ni);
    cards = matchName(cards, words);
    if (!ni && !cards.length && partial.length) return partial; // name-only search when pokemontcg.io is down
    return cards;
  }

  // Refresh one saved/picked card from whichever sources it came from.
  async function refreshCard(refs) {
    const got = await Promise.all(refs.map(r => r.src === 'ptcg'
      ? getJSON(`${PTCG}/cards/${encodeURIComponent(r.id)}`, 15000).then(x => fromPtcg(x && x.data)).catch(() => null)
      : getJSON(`${TCGDEX}/cards/${encodeURIComponent(r.id)}`).then(fromTcgdex).catch(() => null)));
    return mergeCards(got)[0] || null;
  }

  /* ---------- Text reader ---------- */
  let worker = null, workerP = null;
  function getWorker() {
    if (worker) return Promise.resolve(worker);
    if (!workerP) {
      if (!window.Tesseract) return Promise.reject(new Error('The text reader didn’t load. Check your connection and reload.'));
      workerP = Tesseract.createWorker('eng', 1).then(w => (worker = w)).catch(e => { workerP = null; throw e; });
    }
    return workerP;
  }

  /* ---------- Camera ---------- */
  let stream = null, scanning = false, loopTimer = null, torchOn = false, side = 0, startedAt = 0;
  let lastNum = '', hits = 0;
  const tried = new Map();

  function setGuide(state) { $('#guide').className = 'guide ' + state; }
  function camStatus(t, sub, spin = true) {
    $('#camStatus').textContent = t;
    if (sub !== undefined) $('#camRead').textContent = sub;
    $('#camSpin').hidden = !spin;
  }

  async function openCamera() {
    show('camera');
    $('#camPicker').innerHTML = ''; $('#freeze').hidden = true; setGuide('searching'); $('#camType').hidden = false;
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
      if (caps.focusMode && caps.focusMode.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      $('#torch').hidden = !caps.torch;
    } catch (e) {}

    camStatus('Loading the text reader…', 'First time only, takes a few seconds');
    try { await getWorker(); } catch (e) { camStatus('Couldn’t load the text reader.', e.message || '', false); return; }
    if (!stream) return;
    tcgdexSets().catch(() => {});
    camStatus('Fit the card inside the box', 'Checking for the card number…');
    scanning = true; lastNum = ''; hits = 0; startedAt = Date.now(); tried.clear();
    loop();
  }

  function closeCamera() {
    scanning = false; clearTimeout(loopTimer);
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; torchOn = false; $('#torch').classList.remove('on');
    $('#video').srcObject = null;
  }

  async function loop() {
    if (!scanning) return;
    try {
      const r = await readFrame();
      if (scanning) {
        if (r) await handleRead(r);
        else if (Date.now() - startedAt > 12000) camStatus('Can’t read the number yet', 'Move closer so the card fills the box, add light, avoid glare — or tap “Type it in”');
      }
    } catch (e) { console.warn(e); }
    if (scanning) loopTimer = setTimeout(loop, 120);
  }

  function guideInVideo() {
    const v = $('#video'), vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    const c = v.getBoundingClientRect(), g = $('#guide').getBoundingClientRect();
    const s = Math.max(c.width / vw, c.height / vh);
    const ox = (vw * s - c.width) / 2, oy = (vh * s - c.height) / 2;
    return { x: (g.left - c.left + ox) / s, y: (g.top - c.top + oy) / s, w: g.width / s, h: g.height / s };
  }

  // Crop part of the card (fractions of the guide box), enlarge, grayscale, stretch contrast.
  function grab(r, fx, fy, fw, fh, targetW) {
    const v = $('#video');
    const sx = Math.max(0, r.x + fx * r.w), sy = Math.max(0, r.y + fy * r.h);
    const sw = Math.min(v.videoWidth - sx, fw * r.w), sh = Math.min(v.videoHeight - sy, fh * r.h);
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
    ctx.putImageData(d, 0, 0);
    return c;
  }

  async function ocr(canvas, psm, whitelist) {
    const w = await getWorker();
    await w.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist });
    return (await w.recognize(canvas)).data.text || '';
  }

  // Each pass reads one half of the bottom strip (number is bottom-left on modern cards, bottom-right on older ones).
  async function readFrame() {
    const r = guideInVideo(); if (!r) return null;
    side = 1 - side;
    const strip = grab(r, side ? 0.0 : 0.45, 0.855, 0.55, 0.14, 1600);
    const text = await ocr(strip, '11', '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const ni = parseNumber(text);
    return ni ? { ni, r } : null;
  }

  async function readName(r) {
    const top = grab(r, 0.04, 0.015, 0.74, 0.11, 1400);
    return nameWords(await ocr(top, '6', ''));
  }

  async function handleRead({ ni, r }) {
    const label = ni.total ? `${ni.num}/${ni.total}` : ni.num;
    // Need the same number twice in a row so one misread can't pick the wrong card.
    hits = label === lastNum ? hits + 1 : 1; lastNum = label;
    setGuide('reading');
    if (hits < 2) { camStatus('Reading the card…', `#${label} — hold steady`); return; }
    const t = tried.get(label);
    if (t && Date.now() - t < 10000) return;
    tried.set(label, Date.now());

    camStatus('Checking prices…', `#${label}`);
    let cards, words = [];
    try {
      if (!ni.total) { words = await readName(r); if (!words.length) { camStatus('Reading the card…', `#${label} — reading the name`); tried.delete(label); return; } }
      cards = await lookup(ni, words);
      if (cards.length > 1 && !words.length) { words = await readName(r); cards = matchName(cards, words); }
    } catch (e) {
      camStatus('Can’t reach the price services', 'Check your internet connection', false);
      return;
    }
    if (!scanning) return;
    if (!cards.length) { setGuide('searching'); camStatus('No match yet', `Read #${label} — keep the card steady in the box`); return; }

    scanning = false; clearTimeout(loopTimer);
    freezeFrame();
    setGuide('found'); $('#camType').hidden = true;
    if (cards.length === 1) {
      camStatus('Found: ' + cards[0].name, `#${label} · ${cards[0].setName}`, false);
      await wait(900);
      closeCamera();
      showResult(cards[0]);
    } else {
      camStatus('Which one is yours?', `${cards.length} cards match #${label}`, false);
      renderPicker($('#camPicker'), cards, c => { closeCamera(); showResult(c); });
    }
  }

  function freezeFrame() {
    const v = $('#video'), f = $('#freeze');
    if (!v.videoWidth) return;
    f.width = v.videoWidth; f.height = v.videoHeight;
    f.getContext('2d').drawImage(v, 0, 0);
    f.hidden = false;
  }

  /* ---------- Picker ---------- */
  function renderPicker(el, cards, onPick) {
    el.innerHTML = cards.map((c, i) => `<button type="button" data-i="${i}">
      <img src="${esc(c.thumb)}" alt="" loading="lazy">
      <b>${esc(c.name)}</b>${esc(c.setName)}${c.number ? ' · #' + esc(c.number) + (c.total ? '/' + esc(c.total) : '') : ''}</button>`).join('');
    el.onclick = e => { const b = e.target.closest('button[data-i]'); if (b) onPick(cards[+b.dataset.i]); };
  }

  /* ---------- Result ---------- */
  let current = null, currentVariant = null;

  function resultLoading(on, msg) {
    $('#rSpin').hidden = !on;
    if (on) { $('#rVal').textContent = ''; $('#rValLabel').textContent = msg || 'Checking prices…'; $('#rRange').textContent = ''; }
  }

  async function showResult(card, preferVariant) {
    show('result');
    current = card; currentVariant = preferVariant || null;
    $('#saveMsg').textContent = ''; $('#rTable').innerHTML = ''; $('#rVariants').innerHTML = ''; $('#rLinks').innerHTML = ''; $('#rUpdated').textContent = '';
    $('#rName').textContent = card.name || ''; $('#rMeta').textContent = card.setName || '';
    $('#rImg').src = card.image || card.thumb || ''; $('#rImg').alt = card.name || '';
    resultLoading(true);
    // Always fetch fresh details (search results can be partial) from every source we know.
    try {
      let full = card.partial ? null : card;
      const fresh = await refreshCard(card.refs);
      if (fresh) full = mergeCards([fresh, ...(full ? [full] : [])])[0];
      // If neither source had prices for this printing, try the other source by number.
      if (full && !hasTcg(full) && !hasCm(full) && full.number) {
        const more = await lookup({ num: full.number, total: full.total ? String(full.total) : null }, [full.name.split(' ')[0]]).catch(() => []);
        const same = more.filter(m => cardKey(m) === cardKey(full));
        if (same.length) full = mergeCards([full, ...same])[0];
      }
      if (!full) throw new Error('not found');
      current = full;
    } catch (e) {
      resultLoading(false);
      $('#rValLabel').textContent = 'Couldn’t load prices';
      $('#rVal').textContent = '—';
      $('#rRange').textContent = 'Check your internet connection and try again.';
      renderLinks(card);
      return;
    }
    resultLoading(false);
    if (!currentVariant && hasTcg(current)) currentVariant = current.tcg.variants[0].key;
    renderResult();
  }

  function renderLinks(c) {
    const q = `${c.name} ${c.number || ''}${c.total ? '/' + c.total : ''} ${c.setName || ''}`.replace(/\s+/g, ' ').trim();
    const qs = encodeURIComponent(q);
    $('#rLinks').innerHTML = [
      ['TCGplayer', (c.tcg && c.tcg.url) || `https://www.tcgplayer.com/search/pokemon/product?productLineName=pokemon&q=${qs}`],
      ['eBay sold listings', `https://www.ebay.com/sch/i.html?_nkw=${qs}&LH_Sold=1&LH_Complete=1`],
      ['PriceCharting', `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(c.name + ' ' + (c.number || ''))}`],
      ['Cardmarket', (c.cm && c.cm.url) || `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`]
    ].filter(([n]) => !(REGION === 'us' && n === 'Cardmarket') && !(REGION === 'eu' && n === 'TCGplayer'))
      .map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${n} ↗</a>`).join('');
  }

  function renderResult() {
    const c = current, vars = REGION === 'us' && hasTcg(c) ? c.tcg.variants : [], cm = REGION === 'eu' ? c.cm : null;
    $('#rName').textContent = c.name;
    $('#rMeta').textContent = [c.setName, c.number && `#${c.number}${c.total ? '/' + c.total : ''}`, c.rarity, c.artist && 'Illus. ' + c.artist].filter(Boolean).join(' · ');
    if (c.image) $('#rImg').src = c.image;

    const v = vars.find(x => x.key === currentVariant) || vars[0];
    if (v) {
      $('#rValLabel').textContent = `TCGplayer ${v.market ? 'market price' : 'listing price'} · ${v.name}`;
      $('#rVal').textContent = money(v.best);
      $('#rRange').textContent = v.low && v.high ? `Listings from ${money(v.low)} to ${money(v.high)}` : '';
    } else if (cm && hasCm(c)) {
      $('#rValLabel').textContent = 'Cardmarket price trend (Europe)';
      $('#rVal').textContent = money(cm.trend || cm.avg, 'EUR');
      $('#rRange').textContent = '';
    } else {
      $('#rValLabel').textContent = `No ${REGION === 'eu' ? 'Cardmarket' : 'TCGplayer'} price listed for this card yet`;
      $('#rVal').textContent = '—';
      $('#rRange').textContent = 'Use the links below to check recent sales.';
    }

    $('#rVariants').innerHTML = vars.length > 1 ? vars.map(x =>
      `<button type="button" data-k="${esc(x.key)}" aria-pressed="${x.key === (v && v.key)}">${esc(x.name)}</button>`).join('') : '';

    const rows = [];
    for (const x of vars) {
      rows.push(`<tr><th colspan="2">TCGplayer · ${esc(x.name)} (USD)</th></tr>`);
      for (const [f, label] of [['market', 'Market price (recent sales)'], ['low', 'Lowest listing'], ['mid', 'Mid listing'], ['high', 'Highest listing']])
        if (x[f] != null) rows.push(`<tr><td>${label}</td><td>${esc(money(x[f]))}</td></tr>`);
    }
    if (cm) {
      const holo = cm.holoIsReverse ? 'Reverse holo' : 'Holo';
      const cmRows = [['trend', 'Price trend'], ['avg', 'Average sale'], ['avg7', '7-day average'], ['avg30', '30-day average'], ['low', 'Lowest listing'],
        ['trendHolo', holo + ' price trend'], ['avg30Holo', holo + ' 30-day average']].filter(([f]) => cm[f] != null);
      if (cmRows.length) {
        rows.push('<tr><th colspan="2">Cardmarket · Europe (EUR)</th></tr>');
        for (const [f, label] of cmRows) rows.push(`<tr><td>${label}</td><td>${esc(money(cm[f], 'EUR'))}</td></tr>`);
      }
    }
    $('#rTable').innerHTML = rows.join('') || '<tr><td class="muted">No prices listed for this card yet.</td><td></td></tr>';
    const upd = [REGION === 'us' && c.tcg && c.tcg.updated && 'TCGplayer ' + String(c.tcg.updated).slice(0, 10).replace(/\//g, '-'),
      REGION === 'eu' && c.cm && c.cm.updated && 'Cardmarket ' + String(c.cm.updated).slice(0, 10).replace(/\//g, '-')].filter(Boolean);
    $('#rUpdated').textContent = upd.length ? 'Last updated: ' + upd.join(' · ') : '';
    renderLinks(c);
  }

  $('#rVariants').addEventListener('click', e => {
    const b = e.target.closest('button[data-k]'); if (!b) return;
    currentVariant = b.dataset.k; renderResult();
  });

  /* ---------- Collection (stored in this browser) ---------- */
  const KEY = 'card-scanner-collection-v1';
  let col = [];
  try { col = JSON.parse(localStorage.getItem(KEY) || '[]'); if (!Array.isArray(col)) col = []; } catch (e) { col = []; }
  // upgrade items saved by the first version
  col.forEach(x => { if (!x.refs && x.cardId) x.refs = [{ src: 'tcgdex', id: x.cardId }]; });
  const saveCol = () => { try { localStorage.setItem(KEY, JSON.stringify(col)); } catch (e) { toast('Couldn’t save — storage is full or blocked.'); } };

  function priceFor(card, variantKey) {
    const vars = REGION === 'us' && hasTcg(card) ? card.tcg.variants : [];
    const v = vars.find(x => x.key === variantKey) || vars[0];
    if (v) return { price: v.best, currency: 'USD', variant: v.key, variantName: v.name };
    if (REGION === 'eu' && hasCm(card)) return { price: card.cm.trend || card.cm.avg, currency: 'EUR', variant: null, variantName: '' };
    return { price: null, currency: 'USD', variant: null, variantName: '' };
  }

  function renderCol() {
    const usd = col.reduce((s, x) => s + (x.currency === 'USD' && num(x.price) ? x.price : 0), 0);
    const eur = col.reduce((s, x) => s + (x.currency === 'EUR' && num(x.price) ? x.price : 0), 0);
    $('#cTotal').textContent = usd ? money(usd) : '$0.00';
    $('#cCount').textContent = col.length + (col.length === 1 ? ' card' : ' cards') + (eur ? ` · plus ${money(eur, 'EUR')}` : '');
    $('#cEmpty').hidden = col.length > 0;
    $('#items').innerHTML = col.map((x, i) => `<li>
      <img src="${esc(x.thumb || (x.image && !/\.(png|webp|jpg)$/.test(x.image) ? x.image + '/low.webp' : x.image) || '')}" alt="">
      <span class="n" data-open="${i}">${esc(x.name)}</span><span class="v">${esc(money(x.price, x.currency))}</span>
      <span class="m">${esc([x.set, x.number && '#' + x.number, x.variantName, x.checked && 'updated ' + x.checked].filter(Boolean).join(' · '))}</span>
      <button class="rm" data-rm="${i}" aria-label="Remove ${esc(x.name)}">Remove</button></li>`).join('');
  }

  $('#items').addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) {
      if (rm.dataset.sure) { col.splice(+rm.dataset.rm, 1); saveCol(); renderCol(); }
      else { rm.dataset.sure = '1'; rm.textContent = 'Tap again to remove'; setTimeout(() => { if (rm.isConnected) { rm.textContent = 'Remove'; delete rm.dataset.sure; } }, 3000); }
      return;
    }
    const op = e.target.closest('[data-open]');
    if (op) {
      const x = col[+op.dataset.open];
      const [n, t] = String(x.number || '').split('/');
      showResult({ name: x.name, number: n || '', total: t || '', setName: x.set, image: x.image, thumb: x.thumb, refs: x.refs || [], partial: true, tcg: null, cm: null }, x.variant);
    }
  });

  $('#saveCard').addEventListener('click', () => {
    if (!current || !$('#rSpin').hidden) return;
    const p = priceFor(current, currentVariant);
    col.unshift({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      refs: current.refs, name: current.name, set: current.setName,
      number: (current.number || '') + (current.total ? '/' + current.total : ''),
      image: current.image || '', thumb: current.thumb || '', ...p, checked: today()
    });
    saveCol(); renderCol();
    $('#saveMsg').textContent = 'Saved ✓';
  });

  $('#refreshAll').addEventListener('click', async e => {
    const b = e.currentTarget; if (!col.length) return;
    b.disabled = true; let done = 0, failed = 0;
    for (const x of col) {
      $('#colMsg').textContent = `Updating ${++done} of ${col.length}…`;
      for (const r of x.refs || []) { cache.delete(`${PTCG}/cards/${encodeURIComponent(r.id)}`); cache.delete(`${TCGDEX}/cards/${encodeURIComponent(r.id)}`); }
      try { const c = await refreshCard(x.refs || []); if (c) Object.assign(x, priceFor(c, x.variant), { checked: today() }); else failed++; }
      catch (err) { failed++; }
    }
    saveCol(); renderCol(); b.disabled = false;
    $('#colMsg').textContent = failed ? `Updated, but ${failed} couldn’t be reached.` : 'All prices updated.';
  });

  $('#exportCol').addEventListener('click', async () => {
    const text = JSON.stringify(col);
    try { await navigator.clipboard.writeText(text); toast('Backup copied. Paste it into a note to keep it safe.'); }
    catch (e) { window.prompt('Copy this backup text:', text); }
  });
  $('#importCol').addEventListener('click', () => {
    const t = window.prompt('Paste a backup you copied earlier:');
    if (!t) return;
    try {
      const arr = JSON.parse(t);
      if (!Array.isArray(arr)) throw 0;
      const ids = new Set(col.map(x => x.id));
      const add = arr.filter(x => x && x.name && (x.refs || x.cardId) && !ids.has(x.id)).map(x => ({
        id: String(x.id || Math.random()), name: String(x.name), set: String(x.set || ''), number: String(x.number || ''),
        refs: (Array.isArray(x.refs) ? x.refs : [{ src: 'tcgdex', id: x.cardId }]).filter(r => r && (r.src === 'ptcg' || r.src === 'tcgdex') && r.id).map(r => ({ src: r.src, id: String(r.id) })),
        image: httpsOnly(x.image), thumb: httpsOnly(x.thumb),
        price: num(+x.price), currency: x.currency === 'EUR' ? 'EUR' : 'USD', variant: x.variant ? String(x.variant) : null,
        variantName: String(x.variantName || ''), checked: String(x.checked || '')
      }));
      col = add.concat(col); saveCol(); renderCol(); toast(`Restored ${add.length} card${add.length === 1 ? '' : 's'}.`);
    } catch (e) { toast('That doesn’t look like a backup.'); }
  });

  /* ---------- Manual search ---------- */
  $('#searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#qName').value.trim(), numRaw = $('#qNum').value.trim();
    if (!name) return;
    const msg = $('#searchMsg'), out = $('#searchResults');
    msg.innerHTML = '<span class="spin" aria-hidden="true"></span> Searching…'; out.innerHTML = '';
    try {
      let ni = null;
      if (numRaw) ni = parseNumber(numRaw.includes('/') ? numRaw : numRaw + ' ') || parseNumber(numRaw + '/999') || { num: numRaw.toUpperCase().replace(/\s/g, ''), total: null };
      if (ni && ni.total === '999') ni.total = null;
      const cards = await lookup(ni, [name]);
      if (!cards.length) { msg.textContent = 'No cards found. Check the spelling, or leave the number empty.'; return; }
      if (cards.length === 1) { msg.textContent = ''; showResult(cards[0]); return; }
      msg.textContent = `${cards.length} matches — tap yours.${ni ? '' : ' Adding the number narrows it down.'}`;
      renderPicker(out, cards, c => showResult(c));
    } catch (err) { msg.textContent = 'Couldn’t reach the price services. Check your internet connection.'; }
  });

  /* ---------- Wiring ---------- */
  $('#startScan').addEventListener('click', openCamera);
  $('#scanAgain').addEventListener('click', openCamera);
  $('#closeCam').addEventListener('click', () => { closeCamera(); show('home'); renderCol(); });
  $('#camType').addEventListener('click', () => { closeCamera(); show('home'); renderCol(); $('#searchPanel').scrollIntoView(); $('#qName').focus(); });
  $('#backHome').addEventListener('click', () => { show('home'); renderCol(); });
  $('#wrongCard').addEventListener('click', () => {
    show('home');
    if (current) { $('#qName').value = current.name; $('#qNum').value = ''; }
    $('#searchPanel').scrollIntoView({ behavior: 'smooth' }); $('#qName').focus();
  });
  $('#torch').addEventListener('click', async () => {
    const t = stream && stream.getVideoTracks()[0]; if (!t) return;
    try { torchOn = !torchOn; await t.applyConstraints({ advanced: [{ torch: torchOn }] }); $('#torch').classList.toggle('on', torchOn); }
    catch (e) { torchOn = false; }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && stream) { closeCamera(); show('home'); renderCol(); }
  });
  window.addEventListener('load', () => setTimeout(() => { getWorker().catch(() => {}); tcgdexSets().catch(() => {}); }, 1500));

  renderCol();
})();
}
