'use strict';
/* Measures how well picture matching recognises cards: takes a random sample of indexed cards, makes "phone photo"
   versions (dimmer/brighter, blurred, slightly shifted and rotated, noisy, on a dark background) and checks the right
   card comes back. Prints top-1 / top-5 hit rates. Run in GitHub Actions after build-index.js.
   Needs:  npm i sharp      Run:  node scripts/art-selftest.js [sampleSize] */
const fs = require('fs'), path = require('path');
const sharp = require('sharp');
const A = require('../app.js');
const DIR = path.join(__dirname, '..', 'data', 'art');
const N = +process.argv[2] || 300;

(async () => {
  const meta = JSON.parse(fs.readFileSync(path.join(DIR, 'meta.json'), 'utf8')), bin = fs.readFileSync(path.join(DIR, 'index.bin'));
  const idx = A.artIndex(new Int8Array(bin.buffer, bin.byteOffset, bin.length));
  let top1 = 0, top5 = 0, top5name = 0, tested = 0;
  for (let t = 0; t < N; t++) {
    const i = Math.floor(Math.random() * meta.cards.length), c = meta.cards[i];
    try {
      const r = await fetch(`https://images.scrydex.com/pokemon/${c[0]}/small`);
      if (!r.ok) continue;
      const src = Buffer.from(await r.arrayBuffer());
      const bright = 0.55 + Math.random() * 0.9, angle = (Math.random() - 0.5) * 8, blur = Math.random() * 2.2;
      const sc = 0.9 + Math.random() * 0.12, w = Math.round(245 * sc), h = Math.round(342 * sc);
      let img = sharp(src).resize(w, h, { fit: 'fill' }).modulate({ brightness: bright }).blur(Math.max(0.3, blur)).rotate(angle, { background: '#1b1b1b' });
      const shifted = await img.extend({ top: 20, bottom: 20, left: 14, right: 14, background: '#1b1b1b' }).toBuffer();
      const m = await sharp(shifted).metadata();
      const cropW = Math.round(m.width * 0.93), cropH = Math.round(m.height * 0.93);
      const left = Math.max(0, Math.round((m.width - cropW) / 2 + (Math.random() - 0.5) * 12)), topPx = Math.max(0, Math.round((m.height - cropH) / 2 + (Math.random() - 0.5) * 12));
      const raw = await sharp(shifted).extract({ left, top: topPx, width: Math.min(cropW, m.width - left), height: Math.min(cropH, m.height - topPx) })
        .resize(A.ART_W, A.ART_H, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
      for (let k = 0; k < raw.length; k += 4) { const n = (Math.random() - 0.5) * 18; for (let c = 0; c < 3; c++) raw[k + c] = Math.max(0, Math.min(255, raw[k + c] + n)); }   // clamp: a plain += on a byte buffer wraps 255 round to 0
      const res = A.matchArt(idx, A.describeCard(raw), 5);
      tested++;
      if (res[0].i === i) top1++;
      if (res.some(x => x.i === i)) top5++;
      if (res.some(x => x.i === i || meta.cards[x.i][1] === c[1])) top5name++;
    } catch (e) { /* skip */ }
  }
  console.log(`Self-test on ${tested} simulated phone photos of ${meta.cards.length} indexed cards:`);
  console.log(`  exact card is #1:             ${(100 * top1 / tested).toFixed(1)}%`);
  console.log(`  exact card is in the top 5:   ${(100 * top5 / tested).toFixed(1)}%`);
  console.log(`  right Pokémon in the top 5:   ${(100 * top5name / tested).toFixed(1)}%  (reprints share art, so this is what the picker needs)`);
})().catch(e => { console.error(e); process.exit(1); });
