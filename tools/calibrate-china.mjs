// Reproducible calibration for 中国深空 · 山海问天 (Z02 sampling + Z03 return).
// Writes src/game/chinaCalibration.json; unit tests verify every reference against the kernels.
//   node tools/calibrate-china.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../src/core/sample.js');
const R = require('../src/core/reentry.js');
const T = require('../src/core/transfer.js');
const GS = require('../src/core/index.js');

// ---------------- Z02 sampling references
const z02 = {};
for (const mode of ['touch', 'hover', 'anchor']) {
  const wins = [];
  const vGrid = mode === 'hover' ? [-15, -14, -13, -12, -11, -10] : [-11, -10.5, -10, -9.5, -9, -8.5, -8];
  const uGrid = mode === 'touch' ? [-12, -10, -8, -6, -4] : mode === 'hover' ? [-10, -8, -6, -4, -2, 0] : [-12, -10, -8, -6, -4];
  for (const vx of vGrid) for (const vy of uGrid) for (const lift of [38, 40, 42, 44, 46]) {
    const tr = S.simulateSample({}, { vx, vy, lift, mode });
    if (tr.outcome.success) wins.push({ vx, vy, lift, mode, stars: S.sampleStars(tr), quality: tr.quality, fuel: +tr.fuelCms.total.toFixed(2) });
  }
  wins.sort((a, b) => b.stars - a.stars || b.quality - a.quality || a.fuel - b.fuel);
  if (!wins.length) throw new Error('no Z02 reference for ' + mode);
  z02[mode] = wins[0];
  let tried = 0, ok = 0;
  for (let vx = z02[mode].vx - 6; vx <= z02[mode].vx + 6; vx += 1.5) for (let vy = z02[mode].vy - 8; vy <= z02[mode].vy + 8; vy += 2) {
    tried++; if (S.simulateSample({}, { vx: +vx.toFixed(2), vy: +vy.toFixed(2), lift: z02[mode].lift, mode }).outcome.success) ok++;
  }
  z02[mode].basinPct = +(100 * ok / tried).toFixed(1);
}

// ---------------- Z03 return reference: preset dv=2.5 phi=100 (uncorrected glide overloads)
const preset = { day: 0, dv: 2.5, phi: 100 };
const baseRun = T.simulateApproach({}, preset);
const en0 = baseRun.entry.index, i1 = Math.round(en0 * 0.28), i2 = Math.round(en0 * 0.62);
function burnRel(vx, vy, kms, ar, i) {
  const m = Math.hypot(vx, vy) || 1, a = ar * Math.PI / 180, ux = vx / m, uy = vy / m, c = Math.cos(a), s = Math.sin(a);
  return { i, dvx: +((kms * (ux * c - uy * s)) / GS.KMS).toFixed(10), dvy: +((kms * (ux * s + uy * c)) / GS.KMS).toFixed(10) };
}
const trBase = T.simulateApproach({}, preset).full;

let best = null;
for (const k1 of [0, 0.04, 0.08, 0.14]) for (const a1 of [-90, -45, 45, 90]) for (const k2 of [0, 0.06, 0.1, 0.15, 0.22, 0.3]) for (const a2 of [-45, -20, 0, 20, 45]) {
  const b1 = k1 ? burnRel(trBase.VX[i1], trBase.VY[i1], k1, a1, i1) : null, b2 = k2 ? burnRel(trBase.VX[i2], trBase.VY[i2], k2, a2, i2) : null;
  const corrs = [b1, b2].filter(Boolean), r = T.simulateApproach({}, Object.assign({}, preset, { corrections: corrs }));
  if (!r.entry || !r.entry.reached || r.entry.index <= i2) continue;
  for (const trim of [0.15, 0.25, 0.35, 0.45, 0.55, 0.65]) {
    const re = R.simulateReentry({}, { v0: r.entry.v0, gamma: r.entry.gamma, mode: 'glide', trim, trims: [] });
    if (!re.outcome.success) continue;
    const stars = R.reentryStars(re), score = stars * 100 - Math.abs(re.landX - 1080) * 0.2 - r.fuelUsed * 2;
    if (!best || score > best.score) best = { k1, a1, k2, a2, b1, b2, corrs, trim, stars, score, v0: r.entry.v0, gamma: r.entry.gamma };
  }
}
if (!best) throw new Error('no Z03 glide reference');

// Build compact static menus around the reference: S1 vectors from base frame, S2 vectors relative to velocity after ref S1.
const trAfterBestS1 = T.simulateApproach({}, { day: preset.day, dv: preset.dv, phi: preset.phi, corrections: best.b1 ? [best.b1] : [] }).full;
const s1Specs = [[0, 0], [best.k1, best.a1], [0.05, 90], [0.05, -90], [0.1, 45], [0.06, -30]];
const s2Specs = [[0, 0], [best.k2, best.a2], [0.08, 0], [0.14, 0], [0.06, 60], [0.06, -60], [0.12, 30]];
const seenS1 = new Set(), s1Choices = [];
s1Specs.forEach(([kms, ar]) => { const key = kms + '/' + ar; if (seenS1.has(key)) return; seenS1.add(key); s1Choices.push({ id: 'A' + s1Choices.length, kms, ar, label: kms ? `初段脉冲 ${kms.toFixed(2)} km/s · 角偏 ${ar}°` : '第一站不点火', burn: kms ? burnRel(trBase.VX[i1], trBase.VY[i1], kms, ar, i1) : null }); });
const seenS2 = new Set(), s2Choices = [];
s2Specs.forEach(([kms, ar]) => { const key = kms + '/' + ar; if (seenS2.has(key)) return; seenS2.add(key); s2Choices.push({ id: 'B' + s2Choices.length, kms, ar, label: kms ? `末段脉冲 ${kms.toFixed(2)} km/s · 角偏 ${ar}°` : '第二站不点火', burn: kms ? burnRel(trAfterBestS1.VX[i2], trAfterBestS1.VY[i2], kms, ar, i2) : null }); });

const refS1Idx = s1Choices.findIndex(c => Math.abs(c.kms - best.k1) < 1e-9 && Math.abs(c.ar - best.a1) < 1e-9);
const refS2Idx = s2Choices.findIndex(c => Math.abs(c.kms - best.k2) < 1e-9 && Math.abs(c.ar - best.a2) < 1e-9);
const refBurns = [s1Choices[refS1Idx].burn, s2Choices[refS2Idx].burn].filter(Boolean);
const refTransfer = T.simulateApproach({}, { day: preset.day, dv: preset.dv, phi: preset.phi, corrections: refBurns });
const refRe = R.simulateReentry({}, { v0: refTransfer.entry.v0, gamma: refTransfer.entry.gamma, mode: 'glide', trim: best.trim, trims: [] });

// Optional real-skip alternative: scan chosen menu combinations (plus small trims) for a successful atmospheric skip.
let skipRef = null;
for (const a of s1Choices) for (const b of s2Choices) {
  const corrs = [a.burn, b.burn].filter(Boolean), r = T.simulateApproach({}, { day: preset.day, dv: preset.dv, phi: preset.phi, corrections: corrs });
  if (!r.entry || !r.entry.reached || r.entry.index <= i2) continue;
  for (const trim of [0.6, 0.7, 0.8, 0.9, 1.0]) {
    const re = R.simulateReentry({}, { v0: r.entry.v0, gamma: r.entry.gamma, mode: 'skip', trim, trims: [] });
    if (re.outcome.success && re.skips >= 1 && (!skipRef || R.reentryStars(re) > skipRef.stars)) skipRef = { s1: a.id, s2: b.id, corrections: corrs, entry: { v0: r.entry.v0, gamma: r.entry.gamma }, reentry: { mode: 'skip', trim, trims: [] }, skips: re.skips, stars: R.reentryStars(re) };
  }
}

const out = {
  generatedBy: 'tools/calibrate-china.mjs',
  z02,
  z03: {
    preset, i1, i2, s1Choices, s2Choices,
    reference: { preset, s1: s1Choices[refS1Idx].id, s2: s2Choices[refS2Idx].id, corrections: refTransfer.ok ? refBurns : [], entry: { v0: refTransfer.entry.v0, gamma: refTransfer.entry.gamma }, reentry: { mode: 'glide', trim: best.trim, trims: [] }, stars: R.reentryStars(refRe) },
    skipRef,
  },
};
const outPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/game/chinaCalibration.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
console.log('Z02 refs OK:', Object.fromEntries(Object.entries(z02).map(([k, v]) => [k, [v.vx, v.vy, v.lift, v.stars, v.basinPct + '%']])));
console.log('Z03 i1/i2', i1, i2, 'glide ref', out.z03.reference.s1, out.z03.reference.s2, out.z03.reference.entry, 'stars', out.z03.reference.stars, 'skipRef', skipRef && [skipRef.s1, skipRef.s2, skipRef.entry, skipRef.skips, skipRef.stars]);
