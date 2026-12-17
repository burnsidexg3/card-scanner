'use strict';
/* EXPERIMENT: would a small neural network recognise cards better than the brightness-grid matcher?
   Embeds every indexed card with DINOv2-small (uint8 ONNX, the size a phone would download), then runs the same
   simulated-phone-photo test as art-selftest.js and compares three ways of reading the model's output.
   Heavy (downloads ~1.2 GB of card pictures): run it in GitHub Actions only.
   Needs:  npm i sharp onnxruntime-node       Run:  node scripts/embed-experiment.js [queries] */
const fs = require('fs'), path = require('path');
const sharp = require('sharp'), ort = require('onnxruntime-node');
const DIR = path.join(__dirname, '..', 'data', 'art'), OUT = path.join(__dirname, '..', 'emb-out');
const MODEL_URL = 'https://huggingface.co/Xenova/dinov2-small/resolve/main/onnx/model_uint8.onnx';
const S = 224, TOK = 257, D = 384, Q = +process.argv[2] || 500;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

async function get(url, bin = true) {
  let err;
  for (let i = 0; i < 4; i++) {
    try { const r = await fetch(url); if (r.ok) return Buffer.from(await r.arrayBuffer()); err = new Error('HTTP ' + r.status); if (r.status === 404) break; } catch (e) { err = e; }
    await new Promise(r => setTimeout(r, 1500 * (i + 1)));
  }
  throw err;
}
// whole card squashed to 224x224 (nothing cropped away), ImageNet-normalised, channels first
async function toTensor(buf) {
  const raw = await sharp(buf).resize(S, S, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  const f = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) f[c * S * S + i] = (raw[i * 3 + c] / 255 - MEAN[c]) / STD[c];
  return f;
}
const unit = v => { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return v.map(x => x / n); };

(async () => {
  const meta = JSON.parse(fs.readFileSync(path.join(DIR, 'meta.json'), 'utf8')), N = meta.cards.length;
  fs.mkdirSync(OUT, { recursive: true });
  console.log('downloading model…');
  const modelPath = path.join(OUT, 'model.onnx'); fs.writeFileSync(modelPath, await get(MODEL_URL));
  console.log('model MB:', (fs.statSync(modelPath).size / 1e6).toFixed(1));
  const sess = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
  const inName = sess.inputNames[0], outName = sess.outputNames[0];
  async function embed(tensors) {
    const B = tensors.length, x = new Float32Array(B * 3 * S * S);
    tensors.forEach((t, b) => x.set(t, b * 3 * S * S));
    const out = (await sess.run({ [inName]: new ort.Tensor('float32', x, [B, 3, S, S]) }))[outName].data;
    return tensors.map((_, b) => {
      const base = b * TOK * D, cls = Float32Array.from(out.subarray(base, base + D)), mean = new Float32Array(D);
      for (let t = 1; t < TOK; t++) for (let d = 0; d < D; d++) mean[d] += out[base + t * D + d] / (TOK - 1);
      return { cls: unit(cls), mean: unit(mean) };
    });
  }

  // gallery: every card's own picture
  const gal = { cls: new Float32Array(N * D), mean: new Float32Array(N * D) }, ok = new Uint8Array(N);
  let next = 0, done = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (next < N) {
      const idxs = []; while (idxs.length < 16 && next < N) idxs.push(next++);
      const ts = [], keep = [];
      await Promise.all(idxs.map(async i => { try { ts[idxs.indexOf(i)] = await toTensor(await get(`https://images.scrydex.com/pokemon/${meta.cards[i][0]}/small`)); } catch (e) {} }));
      const good = idxs.filter((i, k) => ts[k]), gt = ts.filter(Boolean);
      if (!gt.length) continue;
      const embs = await embed(gt);
      good.forEach((i, k) => { gal.cls.set(embs[k].cls, i * D); gal.mean.set(embs[k].mean, i * D); ok[i] = 1; });
      done += idxs.length; if (done % 1000 < 16) console.log(`embedded ${done}/${N}  ${((Date.now() - t0) / 60000).toFixed(1)} min`);
    }
  }));
  console.log('gallery done, usable:', ok.reduce((a, b) => a + b, 0));

  const top = (g, q, n = 5) => {   // cosine = dot (all unit vectors)
    const best = [];
    for (let i = 0; i < N; i++) {
      if (!ok[i]) continue; let d = 0; const o = i * D; for (let k = 0; k < D; k++) d += g[o + k] * q[k];
      if (best.length < n || d > best[best.length - 1].d) { best.push({ i, d }); best.sort((a, b) => b.d - a.d); if (best.length > n) best.pop(); }
    }
    return best;
  };
  // simulated phone photos: same recipe as art-selftest.js
  const stat = { cls: [0, 0, 0], mean: [0, 0, 0], both: [0, 0, 0] };
  let tested = 0;
  for (let t = 0; t < Q; t++) {
    const i = Math.floor(Math.random() * N); if (!ok[i]) continue;
    try {
      const src = await get(`https://images.scrydex.com/pokemon/${meta.cards[i][0]}/small`);
      const bright = 0.55 + Math.random() * 0.9, angle = (Math.random() - 0.5) * 8, blur = Math.random() * 2.2, sc = 0.9 + Math.random() * 0.12;
      const img = sharp(src).resize(Math.round(245 * sc), Math.round(342 * sc), { fit: 'fill' }).modulate({ brightness: bright }).blur(Math.max(0.3, blur)).rotate(angle, { background: '#1b1b1b' });
      const shifted = await img.extend({ top: 20, bottom: 20, left: 14, right: 14, background: '#1b1b1b' }).toBuffer();
      const m = await sharp(shifted).metadata(), cw = Math.round(m.width * 0.93), ch = Math.round(m.height * 0.93);
      const left = Math.max(0, Math.round((m.width - cw) / 2 + (Math.random() - 0.5) * 12)), tp = Math.max(0, Math.round((m.height - ch) / 2 + (Math.random() - 0.5) * 12));
      let crop = await sharp(shifted).extract({ left, top: tp, width: Math.min(cw, m.width - left), height: Math.min(ch, m.height - tp) }).resize(S, S, { fit: 'fill' }).removeAlpha().raw().toBuffer();
      for (let k = 0; k < crop.length; k++) crop[k] = Math.max(0, Math.min(255, crop[k] + (Math.random() - 0.5) * 18));
      const f = new Float32Array(3 * S * S);
      for (let p = 0; p < S * S; p++) for (let c = 0; c < 3; c++) f[c * S * S + p] = (crop[p * 3 + c] / 255 - MEAN[c]) / STD[c];
      const [e] = await embed([f]);
      const both = unit(Float32Array.from([...e.cls, ...e.mean])), galBoth = null;
      tested++;
      for (const k of ['cls', 'mean']) {
        const r = top(gal[k], e[k]); if (r[0].i === i) stat[k][0]++; if (r.some(x => x.i === i)) stat[k][1]++;
        if (r.some(x => x.i === i || meta.cards[x.i][1] === meta.cards[i][1])) stat[k][2]++;
      }
      // "both": add the two similarities
      const best = []; for (let j = 0; j < N; j++) { if (!ok[j]) continue; let d = 0; const o = j * D; for (let k = 0; k < D; k++) d += gal.cls[o + k] * e.cls[k] + gal.mean[o + k] * e.mean[k]; if (best.length < 5 || d > best[best.length - 1].d) { best.push({ i: j, d }); best.sort((a, b) => b.d - a.d); if (best.length > 5) best.pop(); } }
      if (best[0].i === i) stat.both[0]++; if (best.some(x => x.i === i)) stat.both[1]++; if (best.some(x => x.i === i || meta.cards[x.i][1] === meta.cards[i][1])) stat.both[2]++;
    } catch (e) { /* skip */ }
  }
  console.log(`\nDINOv2-small (uint8, ${(fs.statSync(modelPath).size / 1e6).toFixed(0)} MB) on ${tested} simulated phone photos of ${N} cards:`);
  for (const k of Object.keys(stat)) console.log(`  ${k.padEnd(5)} exact #1: ${(100 * stat[k][0] / tested).toFixed(1)}%   exact in top 5: ${(100 * stat[k][1] / tested).toFixed(1)}%   right Pokémon in top 5: ${(100 * stat[k][2] / tested).toFixed(1)}%`);
  console.log('(for comparison, the brightness-grid matcher with the same clamped noise: #1 ~93%, top 5 ~98%, right Pokémon ~98%. The 66.5% once printed here came from a self-test bug that wrapped bright pixels to black)');

  // keep the embeddings (int8) so a later run doesn't need to redo them
  const q8 = a => { const o = new Int8Array(a.length); for (let i = 0; i < a.length; i++) o[i] = Math.max(-127, Math.min(127, Math.round(a[i] * 127 * 4))); return o; };
  fs.writeFileSync(path.join(OUT, 'gallery-cls.i8'), q8(gal.cls)); fs.writeFileSync(path.join(OUT, 'gallery-mean.i8'), q8(gal.mean)); fs.writeFileSync(path.join(OUT, 'ok.u8'), ok);
})().catch(e => { console.error(e); process.exit(1); });
