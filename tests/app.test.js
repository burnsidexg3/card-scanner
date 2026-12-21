'use strict';
// Run with: node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../app.js');

test('parseNumber reads common collector numbers', () => {
  assert.deepEqual(A.parseNumber('4/102'), { num: '4', total: '102' });
  assert.deepEqual(A.parseNumber('199/165'), { num: '199', total: '165' });
  assert.deepEqual(A.parseNumber('TG12/TG30'), { num: 'TG12', total: 'TG30' });
  assert.deepEqual(A.parseNumber('SWSH123'), { num: 'SWSH123', total: null });
  assert.equal(A.parseNumber('hello world'), null);
});

test('parseNumber repairs OCR mix-ups', () => {
  assert.deepEqual(A.parseNumber('O45/I98'), { num: '045', total: '198' });
});

test('numberVariants and bareNumber', () => {
  assert.ok(A.numberVariants('4').includes('004'));
  assert.ok(A.numberVariants('004').includes('4'));
  assert.equal(A.bareNumber('004'), '4');
  assert.equal(A.bareNumber('TG012'), 'TG12');
});

test('nameWords drops card boilerplate', () => {
  const w = A.nameWords('BASIC Pikachu HP 60');
  assert.ok(w.includes('Pikachu'));
  assert.ok(!w.includes('Basic'));
});

test('regionFromLangs', () => {
  assert.equal(A.regionFromLangs(['en-US']), 'us');
  assert.equal(A.regionFromLangs(['en-GB']), 'eu');
  assert.equal(A.regionFromLangs(['de-DE', 'en-US']), 'eu');
  assert.equal(A.regionFromLangs(['en']), 'us');
  assert.equal(A.regionFromLangs(['zh-Hant']), 'us');
  assert.equal(A.regionFromLangs([]), 'us');
});

// A trimmed copy of what TCGdex returns today: prices sit in variants_detailed, not at the top level.
const charizard = {
  id: 'base1-4', localId: '4', name: 'Charizard', image: 'https://assets.tcgdex.net/en/base/base1/4',
  set: { name: 'Base Set', cardCount: { official: 102, total: 102 } },
  variants_detailed: [
    { type: 'holo', subtype: 'unlimited', pricing: {
      cardmarket: { updated: '2026-12-15', idProduct: 273699, avg: 394.16, low: 85, trend: 185.89, 'trend-holo': 123.63 },
      tcgplayer: { updated: '2026-12-15', holofoil: { productId: 42382, lowPrice: 497.06, midPrice: 650.11, highPrice: 3499.1, marketPrice: 991.32 } } } },
    { type: 'holo', subtype: 'shadowless', stamp: ['1st-edition'], pricing: { cardmarket: { updated: '2026-12-15', idProduct: 660224, avg: 1280, low: 979, trend: 3096.21 }, tcgplayer: null } },
    { type: 'holo', subtype: 'shadowless', pricing: { cardmarket: { updated: '2026-12-15', idProduct: 660224, avg: 1280, low: 979, trend: 3096.21 }, tcgplayer: null } },
    { type: 'holo', subtype: '1999-2000-copyright' }
  ]
};

test('fromTcgdex reads prices from variants_detailed', () => {
  const c = A.fromTcgdex(charizard);
  assert.equal(c.tcg.variants.length, 1);
  assert.equal(c.tcg.variants[0].key, 'holofoil');
  assert.equal(c.tcg.variants[0].best, 991.32);
});

test('fromTcgdex keeps different Cardmarket printings apart', () => {
  const list = A.cmList(A.fromTcgdex(charizard));
  assert.equal(list.length, 2);
  assert.deepEqual(list.map(x => x.name), ['Unlimited', 'Shadowless']);
  assert.equal(list[1].trend, 3096.21);
});

test('fromTcgdex still reads the old top-level pricing', () => {
  const c = A.fromTcgdex({ id: 'x-1', localId: '1', name: 'Old', pricing: { tcgplayer: { normal: { marketPrice: 1.5 } }, cardmarket: { trend: 2 } } });
  assert.equal(c.tcg.variants[0].best, 1.5);
  assert.equal(c.cm.trend, 2);
});

test('fromTcgdex separates TCGplayer printings with different products', () => {
  const c = A.fromTcgdex({ id: 'x-2', localId: '2', name: 'Two', variants_detailed: [
    { subtype: 'unlimited', pricing: { tcgplayer: { holofoil: { productId: 1, marketPrice: 10 } } } },
    { subtype: 'shadowless', pricing: { tcgplayer: { holofoil: { productId: 2, marketPrice: 50 } } } }
  ] });
  assert.equal(c.tcg.variants.length, 2);
  assert.deepEqual(c.tcg.variants.map(v => v.name), ['Holo · Unlimited', 'Holo · Shadowless']);
});

test('fromTcgdex tolerates cards with no prices', () => {
  const c = A.fromTcgdex({ id: 'x-3', localId: '3', name: 'None' });
  assert.equal(c.tcg, null);
  assert.equal(c.cm, null);
});

test('mergeCards fills in prices from the other source and keeps both refs', () => {
  const a = { name: 'Charizard', number: '4', total: '102', refs: [{ src: 'ptcg', id: 'a' }], tcg: null, cm: null };
  const b = A.fromTcgdex(charizard);
  const [m] = A.mergeCards([a, b]);
  assert.equal(m.refs.length, 2);
  assert.ok(m.tcg && m.tcg.variants.length === 1);
  assert.equal(A.cmList(m).length, 2);
});

test('matchNumber checks number and set size', () => {
  const cards = [{ number: '4', total: '102' }, { number: '4', total: '165' }, { number: '5', total: '102' }];
  assert.equal(A.matchNumber(cards, { num: '004', total: '102' }).length, 1);
});

test('set codes narrow a list of candidates', () => {
  assert.deepEqual(A.parseSetCodes('045/198 SVI EN').sort(), ['SVI']);
  const cards = [{ name: 'A', setCode: 'SVI' }, { name: 'B', setCode: 'PAL' }];
  assert.deepEqual(A.narrowBySet(cards, ['PAL']).map(c => c.name), ['B']);
  assert.equal(A.narrowBySet(cards, ['XYZ']).length, 2); // no match: leave the list alone
  assert.equal(A.narrowBySet([cards[0]], ['PAL']).length, 1);
});

test('collection value uses condition and quantity', () => {
  assert.equal(A.condValue({ price: 10 }), 10);
  assert.equal(A.condValue({ price: 10, cond: 'LP', qty: 2 }), 17);
  assert.equal(A.condValue({ price: null }), null);
  assert.equal(A.qtyOf({ qty: 0 }), 1);
  assert.equal(A.condOf({ cond: 'bogus' }), 'NM');
});

test('toCsv escapes quotes and blocks spreadsheet formulas', () => {
  const csv = A.toCsv([
    { name: '=HYPERLINK("x")', set: 'Base, Set', number: '4/102', variantName: 'Holo', price: 12.5, currency: 'USD', cond: 'LP', qty: 2, checked: '2026-12-15' }
  ]);
  const [head, row] = csv.split('\r\n');
  assert.ok(head.startsWith('Name,Set,Number'));
  assert.ok(row.startsWith('"\'=HYPERLINK(""x"")","Base, Set",4/102,Holo,LP,2,12.50,USD,21.25'));
});

test('mergeCards prefers the source that lists more Cardmarket printings but keeps its link', () => {
  const ptcg = { name: 'Charizard', number: '4', total: '102', refs: [{ src: 'ptcg', id: 'a' }], tcg: null, cm: { trend: 4000, url: 'https://example.com/cm' } };
  const [m] = A.mergeCards([ptcg, A.fromTcgdex(charizard)]);
  assert.equal(A.cmList(m).length, 2);
  assert.equal(m.cm.url, 'https://example.com/cm');
  assert.equal(m.cmv[1].url, 'https://example.com/cm');
});

// Build a small grayscale "strip": a lit background with text-like dark bars, optionally on a light gradient.
function fakeStrip(w, h, { gradient = 0, invert = false } = {}) {
  const g = new Uint8Array(w * h), ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const bg = 190 + (gradient ? (x / w) * gradient : 0);
    const bar = y > h * 0.35 && y < h * 0.65 && x > 20 && x < w - 20 && (x % 14) < 4; // thin vertical strokes
    ink[y * w + x] = bar ? 1 : 0;
    const v = bar ? 40 : bg;
    g[y * w + x] = invert ? 255 - v : v;
  }
  return { g, ink };
}

test('adaptiveBinarize keeps text black and background white despite uneven light', () => {
  const w = 200, h = 40, { g, ink } = fakeStrip(w, h, { gradient: 60 });
  const bw = A.adaptiveBinarize(g, w, h, 21, 0.85);
  let wrong = 0; for (let i = 0; i < bw.length; i++) if ((bw[i] === 0) !== (ink[i] === 1)) wrong++;
  assert.ok(wrong / bw.length < 0.02, 'too many wrong pixels: ' + wrong);
});

test('adaptiveBinarize flips light-on-dark text so the text is still black', () => {
  const w = 200, h = 40, { g, ink } = fakeStrip(w, h, { invert: true });
  const bw = A.adaptiveBinarize(g, w, h, 21, 0.85);
  let wrong = 0; for (let i = 0; i < bw.length; i++) if ((bw[i] === 0) !== (ink[i] === 1)) wrong++;
  assert.ok(wrong / bw.length < 0.02, 'too many wrong pixels: ' + wrong);
});

test('sharpness is higher for a crisp image than a blurred one', () => {
  const w = 120, h = 40, { g } = fakeStrip(w, h);
  const blur = new Uint8Array(g.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let dx = -3; dx <= 3; dx++) { const xx = Math.min(w - 1, Math.max(0, x + dx)); s += g[y * w + xx]; n++; }
    blur[y * w + x] = s / n;
  }
  assert.ok(A.sharpness(g, w, h) > A.sharpness(blur, w, h) * 3);
});

test('tallyVote counts repeats and forgets old reads', () => {
  const votes = [];
  assert.equal(A.tallyVote(votes, '4/102', 1000), 1);
  assert.equal(A.tallyVote(votes, '4/102', 2000), 2);
  assert.equal(A.tallyVote(votes, '5/102', 2500), 1);
  assert.equal(A.tallyVote(votes, '4/102', 9000), 1); // earlier reads expired
});

test('parseSlabLabel reads a PSA-style label', () => {
  const i = A.parseSlabLabel('1999 POKEMON GAME\nBASE SET 1ST EDITION\n#4 CHARIZARD-HOLO\nGEM MT 10\nPSA 70123456');
  assert.equal(i.slab, true);
  assert.equal(i.grader, 'PSA');
  assert.equal(i.grade, '10');
  assert.equal(i.num, '4');
  assert.deepEqual(i.words, ['Charizard']);
});

test('parseSlabLabel reads a label with number and set size, and ignores normal text', () => {
  const i = A.parseSlabLabel('Pokemon TCG SVI EN\n199/165 Charizard ex\nCGC Gem Mint 10');
  assert.equal(i.slab, true);
  assert.equal(i.grader, 'CGC');
  assert.equal(i.num, '199');
  assert.equal(i.total, '165');
  assert.equal(A.parseSlabLabel('BASIC Pikachu HP 60 Lightning').slab, false);
});

test('narrowBySetName uses the set named on the label', () => {
  const cards = [{ setName: 'Base Set' }, { setName: 'Base Set 2' }, { setName: 'Jungle' }];
  assert.deepEqual(A.narrowBySetName(cards, 'BASE SET 1ST EDITION').map(c => c.setName), ['Base Set']);
  assert.equal(A.narrowBySetName(cards, 'UNRELATED TEXT').length, 3);
});

test('fromTcgdex records the language on non-English cards', () => {
  const c = A.fromTcgdex({ id: 'SV2a-001', localId: '001', name: 'Test', set: { name: 'S', cardCount: { official: 165 } } }, 'ja');
  assert.equal(c.lang, 'ja');
  assert.deepEqual(c.refs, [{ src: 'tcgdex', id: 'SV2a-001', lang: 'ja' }]);
  assert.deepEqual(A.fromTcgdex({ id: 'a-1', localId: '1', name: 'T' }).refs, [{ src: 'tcgdex', id: 'a-1' }]);
});

test('topCards ranks a set by the region price and skips unpriced cards', () => {
  const c = (name, best, trend) => ({ name, tcg: best ? { variants: [{ key: 'n', name: 'Normal', best }, { key: 'h', name: 'Holofoil', best: best * 2 }] } : null, cm: trend ? { trend } : null });
  const cards = [c('A', 5, 9), c('B', 50, 1), c('C', 0, 0), c('D', 20, 30)];
  const us = A.topCards(cards, 'us', 2);
  assert.deepEqual(us.map(x => x.card.name), ['B', 'D']);
  assert.equal(us[0].top.price, 100);
  assert.equal(us[0].top.variantName, 'Holofoil');
  assert.deepEqual(A.topCards(cards, 'eu', 10).map(x => x.card.name), ['D', 'A', 'B']);
  assert.equal(A.topCards(cards, 'eu', 10)[0].top.currency, 'EUR');
});

test('splitQuery separates a card name from its number', () => {
  assert.deepEqual(A.splitQuery('Pikachu 58/102'), { name: 'Pikachu', ni: { num: '58', total: '102' } });
  assert.deepEqual(A.splitQuery('Charizard #4'), { name: 'Charizard', ni: { num: '4', total: null } });
  assert.deepEqual(A.splitQuery('SWSH123'), { name: '', ni: { num: 'SWSH123', total: null } });
  assert.deepEqual(A.splitQuery('TG12/TG30 Pikachu'), { name: 'Pikachu', ni: { num: 'TG12', total: 'TG30' } });
  assert.deepEqual(A.splitQuery('Pikachu V 43/185'), { name: 'Pikachu V', ni: { num: '43', total: '185' } });
  assert.deepEqual(A.splitQuery('Mr. Mime'), { name: 'Mr. Mime', ni: null });
});

test('topCards ranks EU by the normal price, not a stamped promo version', () => {
  const g = { name: 'Gengar', cm: { trend: 0.57 }, cmv: [{ key: 'a', name: 'Holo', trend: 0.57 }, { key: 'b', name: 'Store stamp', trend: 179 }] };
  const z = { name: 'Zygarde', cm: { trend: 88 } };
  assert.deepEqual(A.topCards([g, z], 'eu', 2).map(x => x.card.name), ['Zygarde', 'Gengar']);
});

test('imageAlternates gives other hosts for the same art', () => {
  assert.equal(A.preferredImage('https://images.pokemontcg.io/sv3pt5/6.png'), 'https://images.scrydex.com/pokemon/sv3pt5-6/small');
  assert.equal(A.preferredImage('https://images.pokemontcg.io/sv3pt5/6_hires.png'), 'https://images.scrydex.com/pokemon/sv3pt5-6/large');
  assert.deepEqual(A.imageAlternates('https://images.scrydex.com/pokemon/sv3pt5-6/small'), ['https://images.pokemontcg.io/sv3pt5/6.png']);
  assert.deepEqual(A.imageAlternates('https://images.scrydex.com/pokemon/base1-4/large'), ['https://images.pokemontcg.io/base1/4_hires.png']);
  assert.deepEqual(A.imageAlternates('https://assets.tcgdex.net/en/me/me03/001/low.webp'),
    ['https://assets.tcgdex.net/en/me/me03/001/high.webp', 'https://assets.tcgdex.net/en/me/me03/001/low.png']);
  assert.deepEqual(A.imageAlternates('https://example.com/x.png'), []);
});

test('rankByName finds the card even when a letter was misread', () => {
  const cards = [{ name: 'Pikachu' }, { name: 'Charizard ex' }, { name: 'Charmander' }, { name: 'Squirtle' }];
  assert.equal(A.editDistance('charizrd', 'charizard'), 1);
  const r = A.rankByName(cards, ['Charizrd']);
  assert.equal(r[0].name, 'Charizard ex');
  assert.ok(!r.some(c => c.name === 'Squirtle'));
  assert.deepEqual(A.rankByName(cards, ['Zzzzzz']), []);
  assert.equal(A.nameScore('Mega Charizard X ex', ['Charizard']), 1);
});

test('describeCard + matchArt find the same picture even when brighter, and not a different one', () => {
  const W = A.ART_W, H = A.ART_H;
  const make = f => { const p = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, [r, g, b] = f(x, y); p[i] = r; p[i + 1] = g; p[i + 2] = b; p[i + 3] = 255; } return p; };
  const cards = [
    make((x, y) => [x * 2, y * 2, 90]), make((x, y) => [200 - x, 40, y * 2]), make((x, y) => [(x * y) % 255, 120, 30]),
    make((x, y) => [Math.abs(x - 48) * 4, Math.abs(y - 64) * 3, 200]), make((x, y) => [y > 64 ? 220 : 20, x > 48 ? 220 : 20, 100])
  ];
  const vecs = new Int8Array(cards.length * A.ART_DIM);
  cards.forEach((c, i) => vecs.set(A.describeCard(c), i * A.ART_DIM));
  const idx = A.artIndex(vecs);
  const bright = make((x, y) => { const [r, g, b] = [200 - x, 40, y * 2]; return [Math.min(255, r * 0.7 + 60), Math.min(255, g * 0.7 + 60), Math.min(255, b * 0.7 + 60)]; });
  const r = A.matchArt(idx, A.describeCard(bright), 3);
  assert.equal(r[0].i, 1);
  assert.ok(r[0].score > r[1].score);
});

test('findQuad + warpQuad straighten a tilted card', () => {
  const W = 700, H = 980, p = new Uint8ClampedArray(W * H * 4), cx = 350, cy = 490, cw = 400, ch = 560, ang = 3.5 * Math.PI / 180;
  const corners = [[-cw / 2, -ch / 2], [cw / 2, -ch / 2], [cw / 2, ch / 2], [-cw / 2, ch / 2]].map(([x, y]) => [cx + x * Math.cos(ang) - y * Math.sin(ang), cy + x * Math.sin(ang) + y * Math.cos(ang)]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = x - cx, dy = y - cy, u = dx * Math.cos(ang) + dy * Math.sin(ang), v = -dx * Math.sin(ang) + dy * Math.cos(ang), o = (y * W + x) * 4;
    const inside = Math.abs(u) <= cw / 2 && Math.abs(v) <= ch / 2, art = Math.abs(u) < cw / 2 - 30 && Math.abs(v) < ch / 2 - 30;
    [p[o], p[o + 1], p[o + 2]] = inside ? (art ? [40, 90, 200] : [230, 200, 60]) : [35, 35, 38]; p[o + 3] = 255;
  }
  const q = A.findQuad(p, W, H, { x: 150, y: 210, w: 400, h: 560 });
  assert.ok(q, 'found a quad');
  q.forEach((pt, i) => { assert.ok(Math.abs(pt[0] - corners[i][0]) < 3 && Math.abs(pt[1] - corners[i][1]) < 3, `corner ${i}: ${pt} vs ${corners[i]}`); });
  const dw = 300, dh = 420, f = A.warpQuad(p, W, H, q, dw, dh), at = (x, y) => (y * dw + x) * 4;
  assert.deepEqual([...f.slice(at(3, 3), at(3, 3) + 3)], [230, 200, 60]);          // border colour right at the corner: nothing of the background
  assert.deepEqual([...f.slice(at(dw >> 1, dh >> 1), at(dw >> 1, dh >> 1) + 3)], [40, 90, 200]);
  assert.equal(A.findQuad(new Uint8ClampedArray(W * H * 4).fill(120), W, H, { x: 150, y: 210, w: 400, h: 560 }), null);   // nothing there
});

test('affiliateUrl leaves links alone until IDs are set', () => {
  const e = 'https://www.ebay.com/sch/i.html?_nkw=pikachu&LH_Sold=1';
  assert.equal(A.affiliateUrl(e, 'result', { ebayCampid: '', tcgplayerImpact: '' }), e);
  assert.equal(A.affiliateUrl(e, 'result', { ebayCampid: 'abc', tcgplayerImpact: '' }), e); // malformed ID ignored
  assert.equal(A.affiliateOn({ ebayCampid: '', tcgplayerImpact: '' }), false);
  assert.equal(A.affiliateUrl('not a url', 'result', { ebayCampid: '5338000000' }), 'not a url');
});

test('affiliateUrl tags eBay links with campid and screen', () => {
  const u = new URL(A.affiliateUrl('https://www.ebay.com/sch/i.html?_nkw=pikachu%204&LH_Sold=1', 'result', { ebayCampid: '5338000000' }));
  assert.equal(u.searchParams.get('campid'), '5338000000');
  assert.equal(u.searchParams.get('customid'), 'result');
  assert.equal(u.searchParams.get('mkevt'), '1');
  assert.equal(u.searchParams.get('_nkw'), 'pikachu 4');
  assert.equal(u.searchParams.get('LH_Sold'), '1');
});

test('affiliateUrl wraps TCGplayer links in the Impact link', () => {
  const aff = { tcgplayerImpact: 'https://tcgplayer.pxf.io/c/1234567/1830156/21018' };
  const u = new URL(A.affiliateUrl('https://www.tcgplayer.com/product/42382', 'result', aff));
  assert.equal(u.origin + u.pathname, 'https://tcgplayer.pxf.io/c/1234567/1830156/21018');
  assert.equal(u.searchParams.get('u'), 'https://www.tcgplayer.com/product/42382');
  assert.equal(u.searchParams.get('subId1'), 'result');
  // Other stores are never touched.
  assert.equal(A.affiliateUrl('https://www.pricecharting.com/x', 'result', aff), 'https://www.pricecharting.com/x');
});

test('tcgplayerUrl links straight to the printing on TCGplayer', () => {
  const c = A.fromTcgdex({ id: 'base1-4', name: 'Charizard', localId: '4', set: { name: 'Base Set' }, variants_detailed: [
    { subtype: 'unlimited', pricing: { tcgplayer: { holofoil: { productId: 42382, marketPrice: 300 } } } },
    { subtype: 'shadowless', pricing: { tcgplayer: { holofoil: { productId: 106999, marketPrice: 900 } } } }] });
  const keys = c.tcg.variants.map(v => v.key);
  assert.equal(A.tcgplayerUrl(c, keys.find(k => k.endsWith('106999'))), 'https://www.tcgplayer.com/product/106999');
  assert.equal(A.tcgplayerUrl(c, null), 'https://www.tcgplayer.com/product/42382');
  const p = { name: 'Pikachu', number: '58', setName: 'Base Set', tcg: { url: 'https://prices.pokemontcg.io/tcgplayer/base1-58', variants: [] } };
  assert.equal(A.tcgplayerUrl(p, null, p.tcg.url), p.tcg.url);
  assert.match(A.tcgplayerUrl(p, null), /^https:\/\/www\.tcgplayer\.com\/search\/.*q=Pikachu%2058%20Base%20Set$/);
});

test('mergeCards keeps the TCGplayer product ID from TCGdex', () => {
  const p = A.fromPtcg({ id: 'base1-4', name: 'Charizard', number: '4', set: { name: 'Base Set', printedTotal: 102 },
    tcgplayer: { url: 'https://prices.pokemontcg.io/tcgplayer/base1-4', prices: { holofoil: { market: 300 } } } });
  const d = A.fromTcgdex({ id: 'base1-4', name: 'Charizard', localId: '4', set: { name: 'Base Set', cardCount: { official: 102 } },
    variants_detailed: [{ subtype: 'unlimited', pricing: { tcgplayer: { holofoil: { productId: 42382, marketPrice: 300 } } } }] });
  const [m] = A.mergeCards([p, d]);
  assert.equal(m.tcg.pid, '42382');
  assert.equal(A.tcgplayerUrl(m, m.tcg.variants[0].key), 'https://www.tcgplayer.com/product/42382');
});

test('affiliate IDs in the repo are empty or well-formed', () => {
  assert.ok(A.AFFILIATE.ebayCampid === '' || /^\d{10}$/.test(A.AFFILIATE.ebayCampid));
  assert.ok(A.AFFILIATE.tcgplayerImpact === '' || /^https:\/\/[a-z0-9.-]+\/c\/\d+\/\d+\/\d+\/?$/i.test(A.AFFILIATE.tcgplayerImpact));
});

test('artConfirm: a number read is trusted only when the artwork agrees', () => {
  const byId = new Map([['base1-4', 10], ['base2-4', 11], ['xy1-4', 12]]);
  const card = (id, src = 'ptcg') => ({ name: id, refs: [{ src, id }] });
  const top = [{ i: 99 }, { i: 12 }, { i: 10 }];
  // both indexed cards are among the look-alikes: best-looking first
  assert.deepEqual(A.artConfirm([card('base1-4'), card('xy1-4')], top, byId).map(c => c.name), ['xy1-4', 'base1-4']);
  // indexed but not among the look-alikes: the picture disagrees
  assert.deepEqual(A.artConfirm([card('base2-4')], top, byId), []);
  // nothing indexed (e.g. a TCGdex-only card): can't tell
  assert.equal(A.artConfirm([card('sv1-4', 'tcgdex')], top, byId), null);
  assert.equal(A.artConfirm([], top, byId), null);
  // a merged card with both sources is checked through its pokemontcg.io id
  assert.equal(A.artConfirm([{ name: 'm', refs: [{ src: 'tcgdex', id: 'x' }, { src: 'ptcg', id: 'base1-4' }] }], top, byId).length, 1);
  assert.equal(A.ART_CONFIRM_N, 40);
});

test('artConfirm finds TCGdex-only cards by name and number', () => {
  const byId = new Map([['sv1-198', 5]]), byKey = new Map([[A.artKey('Youngster', '198'), [5]], [A.artKey('Wiglett', '196'), [6]]]);
  const td = (name, number, lang = 'en') => ({ name, number, lang, refs: [{ src: 'tcgdex', id: 'sv01-' + number }] });
  assert.equal(A.artKey('Mr. Mime', '006'), 'mrmime|6');
  assert.deepEqual(A.artConfirm([td('Youngster', '198')], [{ i: 5 }], byId, byKey).map(c => c.name), ['Youngster']);
  assert.deepEqual(A.artConfirm([td('Wiglett', '196')], [{ i: 5 }], byId, byKey), []);   // misread 198 -> 196: the picture disagrees
  assert.equal(A.artConfirm([td('Youngster', '198', 'ja')], [{ i: 5 }], byId, byKey), null); // other languages aren't indexed
});

test('mergeCards keeps the fresher TCGplayer and Cardmarket prices', () => {
  assert.equal(A.priceDate('2026/10/15'), Date.UTC(2026, 9, 15));
  assert.equal(A.priceDate('2026-12-17T14:34:06.283Z'), Date.UTC(2026, 11, 17));
  assert.equal(A.priceDate(''), 0);
  const base = { name: 'Gardevoir ex', number: '245', total: 198, setName: 'Scarlet & Violet' };
  const stale = { ...base, refs: [{ src: 'ptcg', id: 'sv1-245' }], setCode: 'SVI',
    tcg: { updated: '2026/10/15', url: 'https://prices.pokemontcg.io/tcgplayer/sv1-245', variants: [{ key: 'holofoil', name: 'Holo', market: 67.89 }] },
    cm: { updated: '2025/11/18', url: 'https://cm.example/x', trend: 60 } };
  const fresh = { ...base, refs: [{ src: 'tcgdex', id: 'sv01-245' }],
    tcg: { updated: '2026-12-17T14:34:06.283Z', url: '', pid: '486623', variants: [{ key: 'holofoil', name: 'Holo', market: 58.89, pid: '486623' }] },
    cm: { updated: '2026-12-17T14:33:53.519Z', url: '', trend: 48.56 }, cmv: [{ key: 'cm', name: '', updated: '2026-12-17T14:33:53.519Z', url: '', trend: 48.56 }] };
  for (const order of [[stale, fresh], [fresh, stale]]) {
    const m = A.mergeCards(order)[0];
    assert.equal(m.tcg.variants[0].market, 58.89);
    assert.equal(m.tcg.pid, '486623');
    assert.equal(m.tcg.url, 'https://prices.pokemontcg.io/tcgplayer/sv1-245');
    assert.equal(m.cm.trend, 48.56);
    assert.equal(m.setCode, 'SVI');
    assert.equal(m.refs.length, 2);
  }
});

test('artPlaces finds a TCGdex card by its id before falling back to name + number', () => {
  const byId = new Map([['base1-58', 1], ['tcgdex:base1-58', 1], ['tcgdex:cel25c-58', 2]]);
  const byKey = new Map([[A.artKey('Pikachu', '58'), [1, 2, 3]]]);
  assert.deepEqual(A.artPlaces({ name: 'Pikachu', number: '58', refs: [{ src: 'tcgdex', id: 'base1-58' }] }, byId, byKey), [1]);
  assert.deepEqual(A.artPlaces({ name: 'Pikachu', number: '58', refs: [{ src: 'ptcg', id: 'base1-58' }, { src: 'tcgdex', id: 'base1-58' }] }, byId, byKey), [1]);
  assert.deepEqual(A.artPlaces({ name: 'Pikachu', number: '58', refs: [{ src: 'tcgdex', id: 'xx-58' }] }, byId, byKey), [1, 2, 3]);
  assert.deepEqual(A.artPlaces({ name: 'Pikachu', number: '58', lang: 'fr', refs: [{ src: 'tcgdex', id: 'base1-58', lang: 'fr' }] }, byId, byKey), []);
});

test('set-ids maps TCGdex set ids to pokemontcg.io ids', () => {
  const { ptcgIdsFor } = require('../scripts/set-ids.js');
  assert.ok(ptcgIdsFor({ id: 'sv01', name: 'Scarlet & Violet' }).includes('sv1'));
  assert.ok(ptcgIdsFor({ id: 'me02.5', name: 'x' }).includes('me2pt5'));
  assert.ok(ptcgIdsFor({ id: 'sm7.5', name: 'x' }).includes('sm75'));
  assert.ok(ptcgIdsFor({ id: '30th-c', name: 'x' }).includes('me55c'));
  assert.ok(ptcgIdsFor({ id: 'cel25cc', name: 'Celebrations Classic Collection' }).includes('cel25c'));
});

test('APP_VERSION (shown in Settings) matches the service worker VERSION', () => {
  const sw = require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8');
  assert.equal(A.APP_VERSION, /const VERSION = '(v\d+)'/.exec(sw)[1]);
});

test('priceCheck flags prices worth checking against real sales', () => {
  const now = Date.UTC(2026, 11, 17);
  assert.match(A.priceCheck(null, false, '', now), /no market price/);
  assert.equal(A.priceCheck({ market: 10, low: 8, best: 10 }, false, '2026-12-16', now), '');
  assert.match(A.priceCheck({ market: 10, low: 8 }, false, '2026/11/01', now), /46 days/);
  assert.match(A.priceCheck({ market: null, low: 5, best: 5 }, false, '2026-12-17', now), /listing price/);
  assert.equal(A.priceCheck({ market: null, low: 0.5, best: 0.5 }, false, '2026-12-17', now), '');
  assert.equal(A.priceCheck({ market: 0.12, low: 0.03 }, false, '2026-12-17', now), '');
  assert.match(A.priceCheck({ market: 10, low: 4 }, false, '2026-12-17', now), /below the market/);
  assert.match(A.priceCheck({ market: 10, low: 20 }, false, '2026-12-17', now), /above the market/);
  assert.equal(A.priceCheck({ trend: 10, avg30: 11 }, true, '2026-12-17', now), '');
  assert.match(A.priceCheck({ trend: 20, avg30: 10 }, true, '2026-12-17', now), /moved a lot/);
});

test('ebayUrl and printingHelp', () => {
  const c = { name: 'Pikachu', number: '58', total: 102, setName: 'Base Set' };
  assert.equal(A.ebayUrl(c), 'https://www.ebay.com/sch/i.html?_nkw=Pikachu%2058%2F102%20Base%20Set');
  assert.match(A.ebayUrl(c, true), /LH_Sold=1&LH_Complete=1$/);
  assert.match(A.printingHelp(['Holo', 'Reverse holo']), /Reverse holo: .*\. Holo: only the picture/);
  assert.match(A.printingHelp(['Normal', '1st Edition']), /1st Edition/);
  assert.equal(A.printingHelp(['Normal']), '');
});

test('set progress: which saved cards belong to which set', () => {
  assert.equal(A.tcgdexSetId('sv01-245'), 'sv01');
  assert.equal(A.tcgdexSetId('tk-xy-p-5'), 'tk-xy-p');
  assert.equal(A.tcgdexSetId('me02.5-010'), 'me02.5');
  const names = new Map([['sv01', 'Scarlet & Violet'], ['base1', 'Base Set']]);
  const col = [
    { refs: [{ src: 'tcgdex', id: 'sv01-245' }], name: 'Gardevoir ex', number: '245/198', set: 'Scarlet & Violet' },
    { refs: [{ src: 'ptcg', id: 'base1-58' }], name: 'Pikachu', number: '58/102', set: 'Base Set' },   // old save: placed by set name
    { refs: [{ src: 'tcgdex', id: 'sv01-001', lang: 'ja' }], name: 'X', number: '1', set: 'Scarlet & Violet' },   // Japanese: skipped
    { refs: [{ src: 'ptcg', id: 'zz-1' }], name: 'Y', number: '1', set: 'Unknown set' }
  ];
  const o = A.ownedBySet(col, names);
  assert.deepEqual([...o.keys()].sort(), ['base1', 'sv01']);
  assert.ok(A.ownsCard(o.get('sv01'), { id: 'sv01-245', localId: '245', name: 'Gardevoir ex' }));
  assert.ok(A.ownsCard(o.get('base1'), { id: 'base1-58', localId: '58', name: 'Pikachu' }));
  assert.ok(!A.ownsCard(o.get('base1'), { id: 'base1-4', localId: '4', name: 'Charizard' }));
  assert.ok(!A.ownsCard(o.get('sv01'), { id: 'sv01-001', localId: '001', name: 'Pineco' }));
});

test('Amazon links carry the store ID', () => {
  assert.equal(A.AFFILIATE.amazonTag, 'cardsideamazo-20');
  const u = A.affiliateUrl(A.amazonUrl('penny sleeves and toploaders'), 'care');
  assert.equal(u, 'https://www.amazon.com/s?k=penny+sleeves+and+toploaders&tag=cardsideamazo-20');
  assert.equal(A.affiliateUrl(A.amazonUrl('x'), 'care', { amazonTag: '' }), 'https://www.amazon.com/s?k=x');
  assert.equal(A.careQuery(120), 'magnetic card holder 35pt');
  assert.equal(A.careQuery(3), 'penny sleeves and toploaders');
  assert.equal(A.careQuery(null), 'penny sleeves and toploaders');
});

test('byCardNumber orders cards by their number', () => {
  const ids = ['TG02', '010', '2', 'SV001', '001', 'H1', '100', 'TG10', 'TG01', '09a', '9', 'H10', 'H2'];
  assert.deepEqual(ids.slice().sort(A.byCardNumber), ['001', '2', '9', '09a', '010', '100', 'H1', 'H2', 'H10', 'SV001', 'TG01', 'TG02', 'TG10']);
});

test('service worker leaves /api/ alone and fetches the web pages fresh', () => {
  const sw = require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8');
  // the regex literal on the rule's line: between "&& " and ".test(url.pathname)"
  const rule = mark => { const line = sw.split('\n').find(l => l.includes(mark) && l.includes('.test(url.pathname)')); return eval(line.slice(line.indexOf('&& ') + 3, line.indexOf('.test(url.pathname)'))); };
  const re = rule('api');
  assert.ok(re.test('/api/ebay'));
  assert.ok(!re.test('/apis.html'));
  const pages = rule('(cards|sets)');
  for (const p of ['/cards/sv01-245', '/sets', '/sets/sv01', '/sitemap.xml']) assert.ok(pages.test(p), p);
  for (const p of ['/', '/index.html', '/setsx', '/data/sets.json']) assert.ok(!pages.test(p), p);
});

test('eBay listings: keep this card, ungraded, cheapest first, through the affiliate link', async () => {
  const E = await import('../worker/_lib/ebay.mjs');
  const it = (title, price, extra = {}) => ({ title, price: { value: String(price), currency: 'USD' }, itemWebUrl: 'https://www.ebay.com/itm/1', itemAffiliateWebUrl: 'https://www.ebay.com/itm/1?campid=5339285323', image: { imageUrl: 'https://i.ebayimg.com/x.jpg' }, ...extra });
  const json = { itemSummaries: [
    it('Gardevoir ex 245/198 Scarlet Violet SIR NM', 61),
    it('Gardevoir ex 245/198 PSA 10 Gem Mint', 300),
    it('Gardevoir ex 086/198 Scarlet Violet', 2),                // another card with the same name
    it('Pokemon lot 50 cards incl Gardevoir ex 245', 20),          // a lot
    it('Gardevoir ex SIR 245 Scarlet & Violet base', 55, { shippingOptions: [{ shippingCost: { value: '4.00' } }] }),
    it('Gardevoir ex 2450 fake', 1)
  ] };
  const raw = E.shapeListings(json, { num: '245' });
  assert.equal(raw.count, 2);
  assert.deepEqual(raw.items.map(x => x.price), [55, 61]);
  assert.equal(raw.from, 55);
  assert.match(raw.items[1].url, /campid=5339285323/);
  const graded = E.shapeListings(json, { num: '245', graded: true });
  assert.deepEqual(graded.items.map(x => x.price), [300]);
  assert.equal(E.shapeListings({}, { num: '1' }).count, 0);
  // the search sends the app token and the campaign header
  const calls = [];
  const fake = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => (/oauth2/.test(url) ? { access_token: 'T', expires_in: 7200 } : json) }; };
  const out = await E.searchEbay({ EBAY_CLIENT_ID: 'id', EBAY_CLIENT_SECRET: 'sec' }, 'Gardevoir ex 245/198', { num: '245' }, fake);
  assert.equal(out.count, 2);
  assert.match(calls[0].init.headers.Authorization, /^Basic /);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer T');
  assert.match(calls[1].init.headers['X-EBAY-C-ENDUSERCTX'], /affiliateCampaignId=5339285323/);
  assert.match(calls[1].url, /category_ids=183454/);
});

test('price-drop alerts: drop rule, message and a valid VAPID signature', async () => {
  const P = await import('../worker/_lib/push.mjs');
  const items = [
    { id: 'a', name: 'Charizard', base: 100, cur: 'USD' },
    { id: 'b', name: 'Pikachu', base: 5, cur: 'USD' },
    { id: 'c', name: 'Mew', base: 10, last: 8, cur: 'USD' },      // alerted at 8 already
    { id: 'd', name: 'Eevee', base: 3, cur: 'EUR' }
  ];
  const prices = new Map([['a', { price: 85, cur: 'USD' }], ['b', { price: 4.7, cur: 'USD' }], ['c', { price: 7.9, cur: 'USD' }], ['d', { price: 1, cur: 'USD' }]]);
  const drops = P.priceDrops(items, prices);
  assert.deepEqual(drops.map(d => d.item.id), ['a']);   // b: under 50 cents, c: under 10% since the last alert, d: other currency
  assert.match(P.dropMessage(drops).title, /Price drop: Charizard/);
  assert.match(P.dropMessage(drops).body, /Now \$85\.00 \(was \$100\.00\)/);
  assert.match(P.dropMessage([...drops, { item: items[1], price: 1 }]).title, /2 cards on your wish list got cheaper/);

  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const env = { VAPID_PUBLIC_KEY: P.b64url(await crypto.subtle.exportKey('raw', kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', kp.privateKey)).d };
  const auth = await P.vapidAuth('https://fcm.googleapis.com/fcm/send/abc', env, Date.UTC(2026, 11, 17));
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(auth);
  assert.equal(k, env.VAPID_PUBLIC_KEY);
  const [h, p, s] = jwt.split('.');
  const claims = JSON.parse(new TextDecoder().decode(P.unb64url(p)));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://cardside.app');
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, P.unb64url(s), new TextEncoder().encode(h + '.' + p)));
  const sent = [];
  assert.equal(await P.sendPush('https://push.example/x', env, async (u, init) => { sent.push(init); return { status: 201, ok: true }; }), 'ok');
  assert.equal(sent[0].headers.TTL, '86400');
  assert.equal(await P.sendPush('https://push.example/x', env, async () => ({ status: 410, ok: false })), 'gone');
});

test('Worker routes only its own paths and leaves the rest to the static site', async () => {
  const W = await import('../worker/index.js');
  const m = p => { const r = W.match(p); return r ? Object.keys(r.params).length ? r.params.id : 'hit' : null; };
  assert.equal(m('/cards/sv01-245'), 'sv01-245');
  assert.equal(m('/sets/swsh12tg'), 'swsh12tg');
  assert.equal(m('/sets'), 'hit');
  assert.equal(m('/sets/'), 'hit');
  assert.equal(m('/sitemap.xml'), 'hit');
  assert.equal(m('/api/alerts/run'), 'hit');
  for (const p of ['/', '/index.html', '/app.js', '/cards/', '/cards/a/b', '/data/sets.json', '/api/other']) assert.equal(m(p), null, p);
  const cfg = require('fs').readFileSync(require('path').join(__dirname, '..', 'wrangler.jsonc'), 'utf8');
  assert.match(cfg, /"name": "cardside-app"/);
  for (const p of ['/sets', '/sets/*', '/cards/*', '/sitemap.xml', '/api/*']) assert.ok(cfg.includes(`"${p}"`), p);
});

test('price history: add days, replace the same day, thin out old days, read a series', () => {
  let h = A.histAdd(null, '2026-12-18', new Map([['sv01-245', { us: 58.89, eu: 48.56 }], ['sv01-001', { us: 0.09, eu: null }]]));
  h = A.histAdd(h, '2026-12-19', new Map([['sv01-245', { us: 60, eu: 49 }], ['sv01-002', { us: 1, eu: 1 }]]));
  h = A.histAdd(h, '2026-12-19', new Map([['sv01-245', { us: 61, eu: 49 }]]));   // same day again: replaced
  assert.deepEqual(h.d, ['2026-12-18', '2026-12-19']);
  assert.deepEqual(h.us['sv01-245'], [58.89, 61]);
  assert.deepEqual(h.us['sv01-001'], [0.09, null]);
  assert.deepEqual(h.us['sv01-002'], [null, 1]);
  assert.equal(h.eu['sv01-001'], undefined);
  const s = A.histSeries(h, 'sv01-245', 'us');
  assert.deepEqual(s, [{ date: '2026-12-18', price: 58.89 }, { date: '2026-12-19', price: 61 }]);
  assert.deepEqual(A.histChange(s), { from: 58.89, to: 61, diff: 2.11, pct: 3.6, since: '2026-12-18' });
  assert.equal(A.histChange(s.slice(0, 1)), null);
  assert.match(A.histSvg(s), /^<svg class="hchart up"/);
  assert.equal(A.histSvg(s.slice(0, 1)), '');
  // a year of days: the old part keeps Mondays only
  let y = null;
  for (let k = 0; k < 365; k++) y = A.histAdd(y, new Date(Date.UTC(2027, 0, 1) + k * 864e5).toISOString().slice(0, 10), new Map([['x', { us: k + 1, eu: null }]]));
  assert.ok(y.d.length < 365 && y.d.length > A.HIST_DAILY);
  assert.equal(y.d.length, y.us.x.length);
  assert.ok(y.d.slice(0, y.d.length - A.HIST_DAILY).every(d => new Date(d + 'T00:00:00Z').getUTCDay() === 1));
  assert.equal(A.histSeries(y, 'x', 'us', 30).length, 31);
});

test('graded eBay listings are grouped by grade, cheapest each, best grades first', async () => {
  const E = await import('../worker/_lib/ebay.mjs');
  const it = (title, price) => ({ title, price: { value: String(price), currency: 'USD' }, itemAffiliateWebUrl: 'https://www.ebay.com/itm/' + price + '?campid=5339285323' });
  const g = E.gradedGroups({ itemSummaries: [
    it('Charizard 4/102 Base Set PSA 10 GEM MINT', 9000), it('Charizard 4/102 Base Set PSA 10', 8500),
    it('Charizard 4/102 Base Set PSA 9 Mint', 1500), it('Charizard 4/102 CGC 9.5', 1800),
    it('1999 Pokemon Charizard Holo #4 BGS 8.5', 900), it('Beckett 9 Charizard 4/102', 1300),
    it('Charizard 4/102 raw ungraded', 400), it('Charizard 4/102 PSA 10 lot of 3', 20000), it('Blastoise 2/102 PSA 10', 3000)
  ] }, { num: '4' });
  assert.deepEqual(g.map(x => `${x.label} ${x.from} ×${x.count}`), ['PSA 10 8500 ×2', 'CGC 9.5 1800 ×1', 'PSA 9 1500 ×1', 'BGS 9 1300 ×1']);
  assert.match(g[0].url, /8500\?campid=5339285323$/);
});
test('Worker routes /api/graded', async () => {
  const W = await import('../worker/index.js');
  assert.ok(W.match('/api/graded'));
  assert.ok(W.match('/api/alerts/test'));
});

test('backup codes: made from words, typed loosely, checked strictly', async () => {
  const B = await import('../worker/api/backup.js');
  let k = 0; const code = B.newCode(n => (k++ * 37) % n);
  assert.match(code, /^([A-Z]+-){4}\d{4}$/);
  assert.equal(B.normCode(code.toLowerCase().replace(/-/g, ' ')), code);
  assert.equal(B.normCode(' maple orbit  river 42 '), 'MAPLE-ORBIT-RIVER-42');
  assert.equal(B.normCode('Maple-Orbit-River-07'), 'MAPLE-ORBIT-RIVER-07');
  assert.equal(B.normCode('maple orbit 42'), null);
  assert.equal(B.normCode('<script>'), null);
  const W = await import('../worker/index.js');
  assert.ok(W.match('/api/backup'));
});

test('backups: only the phone with the write key can change one; older codes get a key on their next backup', async () => {
  const B = await import('../worker/api/backup.js');
  const store = new Map(), env = { ALERTS: { get: async (k, t) => store.has(k) ? (t === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null, put: async (k, v) => store.set(k, v) } };
  const post = async body => { const r = await B.onRequestPost({ env, request: new Request('https://x/api/backup', { method: 'POST', body: JSON.stringify(body) }) }); return { status: r.status, ...(await r.json()) }; };
  const get = async code => B.onRequestGet({ env, request: new Request('https://x/api/backup?code=' + encodeURIComponent(code)) });
  const age = code => { const k = 'bk:' + code, v = JSON.parse(store.get(k)); v.updated = '2020-01-01T00:00:00Z'; store.set(k, JSON.stringify(v)); };
  const a = await post({ data: { col: [{ name: 'Pikachu' }] } });
  assert.match(a.key, /^[0-9a-f]{32}$/); assert.ok(B.normCode(a.code));
  assert.ok(!store.get('bk:' + a.code).includes(a.key), 'the key itself is never stored');
  age(a.code);
  const same = await post({ code: a.code, key: a.key, data: { col: [{ name: 'Pikachu' }, { name: 'Eevee' }] } });
  assert.equal(same.code, a.code); assert.equal(same.key, undefined);
  age(a.code);
  const thief = await post({ code: a.code, data: { col: [] } });   // code but no key: saved elsewhere, the original is untouched
  assert.notEqual(thief.code, a.code);
  const kept = await (await get(a.code)).json(); assert.equal(kept.data.col.length, 2);
  const wrong = await post({ code: a.code, key: 'f'.repeat(32), data: { col: [] } }); assert.notEqual(wrong.code, a.code);
  assert.equal((await post({ code: a.code, key: a.key, data: { col: [{ name: 'Pikachu' }] } })).code, a.code);
  assert.equal((await post({ code: a.code, key: a.key, data: { col: [] } })).status, 429, 'one backup at a time per code');
  // an older backup (three words, two digits, no key) is claimed by the next phone that backs it up
  store.set('bk:MAPLE-ORBIT-RIVER-42', JSON.stringify({ data: { col: [] }, updated: '2026-01-01T00:00:00Z' }));
  const claim = await post({ code: 'maple orbit river 42', data: { col: [{ name: 'Mew' }] } });
  assert.equal(claim.code, 'MAPLE-ORBIT-RIVER-42'); assert.match(claim.key, /^[0-9a-f]{32}$/);
  age('MAPLE-ORBIT-RIVER-42');
  assert.notEqual((await post({ code: 'MAPLE-ORBIT-RIVER-42', data: { col: [] } })).code, 'MAPLE-ORBIT-RIVER-42');
});

test('worker: speed limits and security headers', async () => {
  const W = await import('../worker/index.js');
  const { limiter } = await import('../worker/_lib/limit.js');
  let n = 0; const env = { WRITE_LIMIT: { limit: async ({ key }) => ({ success: key.endsWith('1.2.3.4') && ++n <= 2 }) } };
  const lim = limiter(env, new Request('https://x/', { headers: { 'CF-Connecting-IP': '1.2.3.4' } }));
  assert.equal(await lim('WRITE_LIMIT'), true); assert.equal(await lim('WRITE_LIMIT'), true); assert.equal(await lim('WRITE_LIMIT'), false);
  assert.equal(await lim('EBAY_LIMIT'), true, 'no binding: allowed');
  const res = await W.default.fetch(new Request('https://cardside.app/api/backup'), { ALERTS: null }, { waitUntil() {} });
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
});

test('cards without a TCGdex picture borrow the artwork index one, else get a stand-in', () => {
  const meta = { cards: [['cel25c-4_A', 'Charizard', '4', 'cel25c', 'cel25cc-CC002'], ['tcgdex:mep-023', 'Mega Charizard X ex', '023', 'mep', 'mep-023']] };
  assert.deepEqual(A.borrowedArt(meta, 'cel25cc-CC002'), { image: 'https://images.scrydex.com/pokemon/cel25c-4_A/large', thumb: 'https://images.scrydex.com/pokemon/cel25c-4_A/small' });
  assert.equal(A.borrowedArt(meta, 'mep-023'), null);   // added from TCGdex: no Scrydex picture
  assert.equal(A.borrowedArt(meta, 'nope-1'), null);
  assert.equal(A.borrowedArt(null, 'x'), null);
  const ph = A.cardPlaceholder('Charizard <ex>', 'Base Set · #4');
  assert.match(ph, /^data:image\/svg\+xml/);
  assert.match(decodeURIComponent(ph), /Charizard &lt;ex&gt;/);
});

test('pictures: a TCGdex picture URL gives its card id (for borrowing art when TCGdex has none)', () => {
  const A = require('../app.js');
  assert.equal(A.tcgdexIdFromImage('https://assets.tcgdex.net/en/me/30th/R/high.webp'), '30th-R');
  assert.equal(A.tcgdexIdFromImage('https://assets.tcgdex.net/en/me/30th-c/026/low.png'), '30th-c-026');
  assert.equal(A.tcgdexIdFromImage('https://images.scrydex.com/pokemon/me55-R/small'), null);
});

test('Top 10: a Classic Collection is ranked inside its main set', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { mergeSubsets, subsetParent } = require('../scripts/top-merge.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top-')); fs.mkdirSync(path.join(dir, 'top'));
  const card = id => ({ name: id, refs: [{ src: 'tcgdex', id }] });
  fs.writeFileSync(path.join(dir, 'top', 'x.json'), JSON.stringify({ id: 'x', count: 100, cards: [card('x-1'), card('x-2')] }));
  fs.writeFileSync(path.join(dir, 'top', 'x-c.json'), JSON.stringify({ id: 'x-c', count: 30, cards: [card('x-c-1')] }));
  const sets = [{ id: 'x', name: 'X', releaseDate: '2026-09-16' }, { id: 'x-c', name: 'X Classic Collection', releaseDate: '2026-09-16' }, { id: 'yc', name: 'Y', releaseDate: '2020-01-01' }];
  assert.equal(subsetParent(sets[2], new Map(sets.map(s => [s.id, s]))), null);
  assert.deepEqual(mergeSubsets(sets, dir), ['x-c → x']);
  mergeSubsets(sets, dir);   // running twice changes nothing
  const main = JSON.parse(fs.readFileSync(path.join(dir, 'top', 'x.json'), 'utf8'));
  assert.deepEqual(main.cards.map(c => c.refs[0].id), ['x-1', 'x-2', 'x-c-1']);
  assert.equal(main.count, 130);
  assert.equal(sets[1].topIn, 'x'); assert.deepEqual(sets[0].topWith, ['X Classic Collection']);
});
