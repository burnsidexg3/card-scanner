'use strict';
/* Card Scanner — live camera + on-device text reading + TCGdex prices.
   Everything runs in the browser; no server or API key needed. */

const API = 'https://api.tcgdex.net/v2/en';

/* ================= Pure helpers (also unit-tested in Node) ================= */

// Fix the usual OCR mix-ups next to digits and slashes: O/Q/D -> 0, I/l/| -> 1, S -> 5, B -> 8.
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

// Possible TCGdex localIds for a printed number ("004" vs "4", "TG12" vs "TG012").
function localIdVariants(num) {
  const n = String(num).toUpperCase();
  const m = n.match(/^([A-Z]*)(\d+)([A-Z]?)$/);
  if (!m) return [n];
  const [, pre, digits, suf] = m;
  const bare = String(+digits);
  const set = new Set([n, pre + bare + suf, pre + bare.padStart(2, '0') + suf, pre + bare.padStart(3, '0') + suf]);
  if (pre === 'SVP') set.add('SVP' + bare.padStart(3, '0'));
  return [...set];
}

const STOP = new Set(('BASIC STAGE STAGEL STAGE1 STAGE2 HP EVOLVES FROM PUT THIS ON THE TRAINER ITEM SUPPORTER STADIUM ' +
  'TOOL ENERGY POKEMON POKÉMON EX GX VMAX VSTAR TAG TEAM BREAK MEGA RADIANT PRISM STAR ACE SPEC ' +
  'ABILITY ATTACK DAMAGE WEAKNESS RESISTANCE RETREAT AND NOT').split(' '));

// Likely name words from the top strip, longest first (to search TCGdex with).
function nameWords(text) {
  const words = (String(text || '').match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.\-]{2,}/g) || [])
    .map(w => w.replace(/[^A-Za-zÀ-ÿ]+$/, ''))
    .filter(w => w.length >= 3 && !STOP.has(w.toUpperCase()) && /[aeiouyé]/i.test(w))
    // real names are mostly letters in one case pattern; drop OCR junk like "IlIl"
    .filter(w => !/(.)\1\1/.test(w));
  return [...new Set(words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()))]
    .sort((a, b) => b.length - a.length).slice(0, 3);
}

// Pick cards whose set size matches the number after the slash.
function filterByTotal(cards, total) {
  if (!total) return cards;
  const T = String(total).replace(/^[A-Z]+/, '').replace(/^0+/, '');
  const hit = cards.filter(c => {
    const cc = (c.set && c.set.cardCount) || {};
    return String(cc.official) === T || String(cc.total) === T;
  });
  if (hit.length) return hit;
  // Plain numbers (4/102) must match the set size; subset numbers (TG12/TG30) can't be checked this way.
  return /^[A-Z]/.test(String(total)) ? cards : [];
}

const VARIANT_NAMES = {
  normal: 'Normal', holofoil: 'Holo', holo: 'Holo', reverse: 'Reverse holo', 'reverse-holofoil': 'Reverse holo',
  reverseHolofoil: 'Reverse holo', '1st-edition': '1st Edition', '1st-edition-holofoil': '1st Edition holo',
  '1stEditionHolofoil': '1st Edition holo', '1stEditionNormal': '1st Edition', unlimited: 'Unlimited',
  'unlimited-holofoil': 'Unlimited holo', unlimitedHolofoil: 'Unlimited holo'
};
function variantName(k) {
  return VARIANT_NAMES[k] || k.replace(/[-_]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
}

// TCGplayer variants that actually have a price.
function tcgVariants(card) {
  const tp = card && card.pricing && card.pricing.tcgplayer;
  if (!tp) return [];
  const order = ['holofoil', 'holo', '1st-edition-holofoil', 'normal', 'reverse-holofoil', 'reverse'];
  return Object.entries(tp)
    .filter(([, v]) => v && typeof v === 'object' && ['marketPrice', 'midPrice', 'lowPrice'].some(f => typeof v[f] === 'number'))
    .map(([k, v]) => ({ key: k, name: variantName(k), ...v, best: num(v.marketPrice) ?? num(v.midPrice) ?? num(v.lowPrice) }))
    .sort((a, b) => (order.indexOf(a.key) + 99) % 99 - (order.indexOf(b.key) + 99) % 99);
}
function num(n) { return typeof n === 'number' && isFinite(n) && n > 0 ? n : null; }

if (typeof module !== 'undefined') {
  module.exports = { cleanDigits, parseNumber, localIdVariants, nameWords, filterByTotal, tcgVariants, variantName };
}

/* ================= App ================= */
if (typeof document !== 'undefined') {
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n, cur = 'USD') => num(n) != null ? n.toLocaleString(undefined, { style: 'currency', currency: cur }) : '—';
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const imgUrl = (card, q = 'high') => card && card.image ? `${card.image}/${q}.webp` : '';

  function toast(t, ms = 2600) {
    const el = $('#toast'); el.textContent = t; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
  }
  function show(view) {
    for (const v of ['home', 'camera', 'result']) $('#' + v).hidden = v !== view;
    window.scrollTo(0, 0);
  }

  /* ---------- TCGdex ---------- */
  const cache = new Map();
  async function api(path) {
    if (cache.has(path)) return cache.get(path);
    const p = fetch(API + path).then(r => {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('Price service error ' + r.status);
      return r.json();
    });
    cache.set(path, p);
    p.catch(() => cache.delete(path));
    return p;
  }
  const getCard = id => api('/cards/' + encodeURIComponent(id));

  async function findCards(numInfo, words) {
    const q = 'eq:' + localIdVariants(numInfo.num).join('|');
    const lists = await Promise.all(words.map(w =>
      api(`/cards?name=${encodeURIComponent(w)}&localId=${encodeURIComponent(q)}`).catch(() => [])));
    const seen = new Set();
    const brief = lists.flat().filter(c => c && !seen.has(c.id) && seen.add(c.id)).slice(0, 12);
    if (!brief.length) return [];
    const full = (await Promise.all(brief.map(b => getCard(b.id).catch(() => null)))).filter(Boolean);
    return filterByTotal(full, numInfo.total);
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
  let stream = null, scanning = false, loopTimer = null, torchOn = false;
  let lastKey = '', hits = 0;
  const tried = new Map(); // key -> time, so we don't hammer the API with the same failed read

  function setGuide(state) { $('#guide').className = 'guide ' + state; }
  function camStatus(t, sub) { $('#camStatus').textContent = t; if (sub !== undefined) $('#camRead').textContent = sub; }

  async function openCamera() {
    show('camera');
    $('#camPicker').innerHTML = ''; $('#freeze').hidden = true; setGuide('searching');
    camStatus('Starting camera…', '');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      camStatus('This browser can’t use the camera here.', 'Open the site over https in Safari or Chrome.');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      });
    } catch (e) {
      camStatus('Camera access was blocked.', 'Allow camera access for this site in your browser settings, then try again.');
      return;
    }
    const v = $('#video');
    v.srcObject = stream;
    try { await v.play(); } catch (e) { /* iOS sometimes needs a tap; autoplay+muted usually works */ }
    const track = stream.getVideoTracks()[0];
    try {
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      if (caps.focusMode && caps.focusMode.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      $('#torch').hidden = !caps.torch;
    } catch (e) { /* optional */ }

    camStatus('Loading the text reader…', 'First time only, takes a few seconds');
    try { await getWorker(); } catch (e) { camStatus('Couldn’t load the text reader.', e.message || ''); return; }
    if (!stream) return; // closed while loading
    camStatus('Fit the card inside the box', 'Good light, hold steady, avoid glare');
    scanning = true; lastKey = ''; hits = 0;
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
      if (r && scanning) await handleRead(r);
    } catch (e) { console.warn(e); }
    if (scanning) loopTimer = setTimeout(loop, 200);
  }

  // Where the guide box sits inside the raw video frame (video uses object-fit: cover).
  function guideInVideo() {
    const v = $('#video'), vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    const c = v.getBoundingClientRect(), g = $('#guide').getBoundingClientRect();
    const s = Math.max(c.width / vw, c.height / vh);
    const ox = (vw * s - c.width) / 2, oy = (vh * s - c.height) / 2;
    return { x: (g.left - c.left + ox) / s, y: (g.top - c.top + oy) / s, w: g.width / s, h: g.height / s };
  }

  // Crop part of the card (fractions of the guide box), upscale, grayscale and stretch contrast.
  function grab(r, fx, fy, fw, fh) {
    const v = $('#video');
    const sx = r.x + fx * r.w, sy = r.y + fy * r.h, sw = fw * r.w, sh = fh * r.h;
    const k = Math.max(1, Math.min(3, 1000 / sw));
    const c = document.createElement('canvas');
    c.width = Math.round(sw * k); c.height = Math.round(sh * k);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
    let lo = 255, hi = 0;
    for (let i = 0; i < p.length; i += 4) {
      const g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
      p[i] = g; if (g < lo) lo = g; if (g > hi) hi = g;
    }
    const span = Math.max(30, hi - lo);
    for (let i = 0; i < p.length; i += 4) { const g = (p[i] - lo) * 255 / span; p[i] = p[i + 1] = p[i + 2] = g; }
    ctx.putImageData(d, 0, 0);
    return c;
  }

  async function readFrame() {
    const r = guideInVideo(); if (!r) return null;
    const w = await getWorker();
    // Collector number: bottom strip, full width (left on modern cards, right on older ones).
    const bottom = grab(r, 0.02, 0.86, 0.96, 0.13);
    await w.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ' });
    const numText = (await w.recognize(bottom)).data.text;
    const numInfo = parseNumber(numText);
    if (!scanning) return null;
    if (!numInfo) { camStatus('Fit the card inside the box', 'Looking for the card number…'); return null; }
    // Name: top strip, left three quarters (skips the HP number).
    const top = grab(r, 0.04, 0.015, 0.74, 0.11);
    await w.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '' });
    const nameText = (await w.recognize(top)).data.text;
    return { numInfo, words: nameWords(nameText) };
  }

  async function handleRead({ numInfo, words }) {
    const numLabel = numInfo.total ? `${numInfo.num}/${numInfo.total}` : numInfo.num;
    camStatus('Reading the card…', `#${numLabel}${words.length ? ' · ' + words.join(' / ') : ''}`);
    setGuide('reading');
    if (!words.length) return;
    const key = numLabel + '|' + words.join(',');
    hits = key === lastKey ? hits + 1 : 1; lastKey = key;
    const t = tried.get(key);
    if (t && Date.now() - t < 15000) return;
    tried.set(key, Date.now());

    let cards;
    try { cards = await findCards(numInfo, words); }
    catch (e) { camStatus('Can’t reach the price service.', 'Check your connection'); return; }
    if (!scanning) return;
    if (!cards.length) { camStatus('Still reading…', `#${numLabel} · no match yet, hold steady`); setGuide('searching'); return; }

    // Found: freeze the frame, go green, then close.
    scanning = false; clearTimeout(loopTimer);
    freezeFrame();
    setGuide('found');
    if (cards.length === 1) {
      camStatus('Found: ' + cards[0].name, `#${numLabel} · ${cards[0].set ? cards[0].set.name : ''}`);
      await wait(900);
      closeCamera();
      showResult(cards[0]);
    } else {
      camStatus('Which one is yours?', `${cards.length} cards match #${numLabel}`);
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
      <img src="${esc(imgUrl(c, 'low'))}" alt="" loading="lazy">
      <b>${esc(c.name)}</b>${esc(c.set ? c.set.name : '')}${c.localId ? ' · #' + esc(c.localId) : ''}</button>`).join('');
    el.onclick = e => { const b = e.target.closest('button[data-i]'); if (b) onPick(cards[+b.dataset.i]); };
  }

  /* ---------- Result ---------- */
  let current = null, currentVariant = null;

  async function showResult(cardOrBrief) {
    show('result');
    $('#rName').textContent = cardOrBrief.name || 'Loading…';
    $('#rMeta').textContent = ''; $('#rVal').textContent = ''; $('#rRange').textContent = '';
    $('#rTable').innerHTML = ''; $('#rVariants').innerHTML = ''; $('#saveMsg').textContent = '';
    $('#rImg').src = imgUrl(cardOrBrief) || ''; $('#rImg').alt = cardOrBrief.name || '';
    let card = cardOrBrief;
    if (!card.set) {
      try { card = await getCard(card.id); } catch (e) { $('#rMeta').textContent = 'Couldn’t load this card. Check your connection.'; return; }
    }
    current = card;
    const vars = tcgVariants(card);
    currentVariant = vars.length ? vars[0].key : null;
    renderResult();
  }

  function renderResult() {
    const c = current, vars = tcgVariants(c), cm = c.pricing && c.pricing.cardmarket, tp = c.pricing && c.pricing.tcgplayer;
    const total = c.set && c.set.cardCount ? c.set.cardCount.official : '';
    $('#rName').textContent = c.name;
    $('#rMeta').textContent = [c.set && c.set.name, c.localId && `#${c.localId}${total ? '/' + total : ''}`, c.rarity, c.illustrator && 'Illus. ' + c.illustrator].filter(Boolean).join(' · ');
    $('#rImg').src = imgUrl(c);

    const v = vars.find(x => x.key === currentVariant) || vars[0];
    if (v) {
      $('#rValLabel').textContent = `TCGplayer market price · ${v.name}`;
      $('#rVal').textContent = money(v.best);
      $('#rRange').textContent = num(v.lowPrice) && num(v.highPrice) ? `Listings from ${money(v.lowPrice)} to ${money(v.highPrice)}` : '';
    } else if (cm && num(cm.trend || cm.avg)) {
      $('#rValLabel').textContent = 'Cardmarket price trend (Europe)';
      $('#rVal').textContent = money(cm.trend || cm.avg, 'EUR');
      $('#rRange').textContent = '';
    } else {
      $('#rValLabel').textContent = 'No price data yet';
      $('#rVal').textContent = '—';
      $('#rRange').textContent = 'Use the links below to check recent sales.';
    }

    $('#rVariants').innerHTML = vars.length > 1 ? vars.map(x =>
      `<button type="button" data-k="${esc(x.key)}" aria-pressed="${x.key === (v && v.key)}">${esc(x.name)}</button>`).join('') : '';

    const rows = [];
    for (const x of vars) {
      rows.push(`<tr><th colspan="2">TCGplayer · ${esc(x.name)} (USD)</th></tr>`);
      for (const [f, label] of [['marketPrice', 'Market price (recent sales)'], ['lowPrice', 'Lowest listing'], ['midPrice', 'Mid listing'], ['highPrice', 'Highest listing']])
        if (num(x[f]) != null) rows.push(`<tr><td>${label}</td><td>${esc(money(x[f]))}</td></tr>`);
    }
    if (cm) {
      const cmRows = [['trend', 'Price trend'], ['avg', 'Average sale'], ['avg7', '7-day average'], ['avg30', '30-day average'], ['low', 'Lowest listing'],
        ['trend-holo', 'Holo price trend'], ['avg30-holo', 'Holo 30-day average']].filter(([f]) => num(cm[f]) != null);
      if (cmRows.length) {
        rows.push('<tr><th colspan="2">Cardmarket · Europe (EUR)</th></tr>');
        for (const [f, label] of cmRows) rows.push(`<tr><td>${label}</td><td>${esc(money(cm[f], 'EUR'))}</td></tr>`);
      }
    }
    $('#rTable').innerHTML = rows.join('') || '<tr><td class="muted">No prices listed for this card yet.</td><td></td></tr>';
    const upd = [tp && tp.updated && 'TCGplayer ' + String(tp.updated).slice(0, 10), cm && cm.updated && 'Cardmarket ' + String(cm.updated).slice(0, 10)].filter(Boolean);
    $('#rUpdated').textContent = upd.length ? 'Last updated: ' + upd.join(' · ') : '';

    const q = `${c.name} ${c.localId || ''}${total ? '/' + total : ''} ${c.set ? c.set.name : ''}`.replace(/\s+/g, ' ').trim();
    const qs = encodeURIComponent(q);
    $('#rLinks').innerHTML = [
      ['TCGplayer', `https://www.tcgplayer.com/search/pokemon/product?productLineName=pokemon&q=${qs}`],
      ['eBay sold listings', `https://www.ebay.com/sch/i.html?_nkw=${qs}&LH_Sold=1&LH_Complete=1`],
      ['PriceCharting', `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(c.name + ' ' + (c.localId || ''))}`],
      ['Cardmarket', `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}`]
    ].map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${n} ↗</a>`).join('');
  }

  $('#rVariants').addEventListener('click', e => {
    const b = e.target.closest('button[data-k]'); if (!b) return;
    currentVariant = b.dataset.k; renderResult();
  });

  /* ---------- Collection (stored in this browser) ---------- */
  const KEY = 'card-scanner-collection-v1';
  let col = [];
  try { col = JSON.parse(localStorage.getItem(KEY) || '[]'); if (!Array.isArray(col)) col = []; } catch (e) { col = []; }
  const saveCol = () => { try { localStorage.setItem(KEY, JSON.stringify(col)); } catch (e) { toast('Couldn’t save — storage is full or blocked.'); } };

  function priceFor(card, variantKey) {
    const vars = tcgVariants(card);
    const v = vars.find(x => x.key === variantKey) || vars[0];
    if (v) return { price: v.best, currency: 'USD', variant: v.key, variantName: v.name };
    const cm = card.pricing && card.pricing.cardmarket;
    if (cm && num(cm.trend || cm.avg)) return { price: cm.trend || cm.avg, currency: 'EUR', variant: null, variantName: '' };
    return { price: null, currency: 'USD', variant: null, variantName: '' };
  }

  function renderCol() {
    const usd = col.reduce((s, x) => s + (x.currency === 'USD' && num(x.price) ? x.price : 0), 0);
    $('#cTotal').textContent = money(usd) === '—' ? '$0.00' : money(usd);
    $('#cCount').textContent = col.length + (col.length === 1 ? ' card' : ' cards');
    $('#cEmpty').hidden = col.length > 0;
    $('#items').innerHTML = col.map((x, i) => `<li>
      <img src="${esc(x.image ? x.image + '/low.webp' : '')}" alt="">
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
    if (op) { const x = col[+op.dataset.open]; currentVariant = x.variant; showResult({ id: x.cardId, name: x.name, image: x.image }).then(() => { if (x.variant) { currentVariant = x.variant; renderResult(); } }); }
  });

  $('#saveCard').addEventListener('click', () => {
    if (!current) return;
    const p = priceFor(current, currentVariant);
    const total = current.set && current.set.cardCount ? current.set.cardCount.official : '';
    col.unshift({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      cardId: current.id, name: current.name, set: current.set ? current.set.name : '',
      number: (current.localId || '') + (total ? '/' + total : ''), image: current.image || '',
      ...p, checked: today()
    });
    saveCol(); renderCol();
    $('#saveMsg').textContent = 'Saved ✓';
  });

  $('#refreshAll').addEventListener('click', async e => {
    const b = e.currentTarget; if (!col.length) return;
    b.disabled = true; let done = 0, failed = 0;
    for (const x of col) {
      $('#colMsg').textContent = `Updating ${++done} of ${col.length}…`;
      cache.delete('/cards/' + encodeURIComponent(x.cardId));
      try { const c = await getCard(x.cardId); if (c) Object.assign(x, priceFor(c, x.variant), { checked: today() }); }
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
      const add = arr.filter(x => x && x.cardId && x.name && !ids.has(x.id)).map(x => ({
        id: String(x.id || Math.random()), cardId: String(x.cardId), name: String(x.name), set: String(x.set || ''),
        number: String(x.number || ''), image: /^https:\/\//.test(x.image || '') ? x.image : '',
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
    msg.textContent = 'Searching…'; out.innerHTML = '';
    try {
      let cards;
      const ni = numRaw ? (parseNumber(numRaw.includes('/') ? numRaw : numRaw + '/999') || { num: numRaw.toUpperCase(), total: null }) : null;
      if (ni && ni.total === '999') ni.total = null;
      if (ni) cards = await findCards(ni, [name]);
      else cards = ((await api(`/cards?name=${encodeURIComponent(name)}&pagination:page=1&pagination:itemsPerPage=40`)) || []);
      if (!cards.length) { msg.textContent = 'No cards found. Check the spelling, or leave the number empty.'; return; }
      if (cards.length === 1 && cards[0].set) { msg.textContent = ''; showResult(cards[0]); return; }
      msg.textContent = `${cards.length}${cards.length === 40 ? '+' : ''} matches — tap yours. Adding the number narrows it down.`;
      renderPicker(out, cards, c => showResult(c));
    } catch (err) { msg.textContent = 'Couldn’t reach the price service. Check your connection.'; }
  });

  /* ---------- Wiring ---------- */
  $('#startScan').addEventListener('click', openCamera);
  $('#scanAgain').addEventListener('click', openCamera);
  $('#closeCam').addEventListener('click', () => { closeCamera(); show('home'); renderCol(); });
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
  // Warm up the text reader in the background so the first scan starts faster.
  window.addEventListener('load', () => setTimeout(() => getWorker().catch(() => {}), 1500));

  renderCol();
})();
}
