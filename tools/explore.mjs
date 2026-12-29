// Scratch exploration of the kernel (not part of the test suite): drift, Kepler, speed, slingshots.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const GS = require('../src/core/index.js');
const { KMS, GM_SUN, TAU } = GS;

const twoBody = { id: 'tb', bodies: [], launch: 'earth', fuel: 1e9, timeLimit: 40, objective: { type: 'escape' } };
const pad = GS.compileLevel(twoBody).launch;
console.log('pad', pad.a, pad.omega, pad.kms.toFixed(3), 'phase', pad.phase0);

// tangential launch helper: angle measured from Earth's velocity direction
function tangential(level, t0, vkms, offDeg = 0) {
  const L = GS.compileLevel(level), b = L.launch;
  const th = b.phase0 + b.omega * t0;
  const vx = -Math.sin(th), vy = Math.cos(th);           // prograde unit vector
  const a = Math.atan2(vy, vx) + offDeg * Math.PI / 180;
  return GS.simulate(level, { t0, speed: vkms / KMS, angle: a, corrections: [] });
}

// 1) Kepler: closed orbit after one analytic period
for (const f of [1.0, 0.9, 0.7, 1.3]) {
  const v = f * pad.kms;
  const tr = tangential(twoBody, 0, v);
  const a = 1 / (2 - f * f), T = Math.pow(a, 1.5);
  const k = Math.round(T / tr.dt);
  const c = GS.orbit.conic(GM_SUN, tr.X[0], tr.Y[0], tr.VX[0], tr.VY[0]);
  const drift = (tr.ES[Math.min(k, tr.n - 1)] - tr.ES[0]) / Math.abs(tr.ES[0]);
  console.log(`v=${f}v0 a=${a.toFixed(4)} T=${T.toFixed(4)} conic period=${c.period.toFixed(6)} n=${tr.n} outcome=${tr.outcome.type} E-drift(first orbit)=${drift.toExponential(2)}`);
}

// 2) timing
let t = performance.now();
for (let i = 0; i < 20; i++) tangential(twoBody, 0, 30);
console.log('ms per 40yr-bound orbit', ((performance.now() - t) / 20).toFixed(2));

// 3) slingshot sandbox: Jupiter only
const sling = { id: 'sl', bodies: ['jupiter'], launch: 'earth', fuel: 1e9, timeLimit: 30, objective: { type: 'escape' }, phases: { jupiter: 150 } };
t = performance.now();
for (let i = 0; i < 20; i++) tangential(sling, 0, 38.5);
console.log('ms per jupiter flight', ((performance.now() - t) / 20).toFixed(2));

const J = GS.compileLevel(sling).byId.jupiter;
console.log('jupiter V=', J.kms.toFixed(2), 'km/s  mu=', J.mu, ' hill=', J.hill.toFixed(3), ' soi=', J.soi);
// scan launch angle offset x speed, report outcome + flyby info
function fmt(tr) {
  const o = tr.outcome, f = tr.flybys[0];
  return `${o.type}${o.success ? '*' : ''}`.padEnd(9) + (f ? ` ring t=${f.tIn.toFixed(2)} side=${f.side} minD=${f.minDist.toFixed(3)} turn=${f.turn.toFixed(0)} vIn=${f.vIn.toFixed(1)} vOut=${f.vOut.toFixed(1)} vinfIn=${f.vinfIn.toFixed(1)} vinfOut=${f.vinfOut.toFixed(1)}` : ' (no flyby)');
}
for (const v of [36, 38, 39, 40]) {
  for (const off of [-30, -20, -14, -10, -7, -4, 0, 4, 7, 10, 14, 20, 30]) {
    const tr = tangential(sling, 0, v, off);
    console.log(`v=${v} off=${String(off).padStart(4)}  ${fmt(tr)}  minJ=${tr.minDist.jupiter.toFixed(2)} n=${tr.n}`);
  }
}
