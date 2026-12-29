// Exploration: ASCII maps of the launch space. For each (burn, angle) cell shows the best outcome
// over a launch-time window, so we can see how much of the reach a player can use at all.
//   node tools/map3.mjs [mu] [soi] [fuel] [days]
import { runPool } from './lib/pool.mjs';
import { planFromDv, GS } from './lib/scan.mjs';
import { withJupiter } from './calibrate.mjs';

const [mu, soi, fuel, days] = [Number(process.argv[2] || 3), Number(process.argv[3] || 1.55), Number(process.argv[4] || 10.2), Number(process.argv[5] || 400)];
const url = new URL('./lib/scan-worker.mjs', import.meta.url).href;
const level = withJupiter({ id: 'map', bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel, timeLimit: 16, objective: { type: 'escape' }, phases: { jupiter: 90 } }, { mu, soi });

const dphi = 5, ddv = fuel / 16;
const t0s = [];
for (let d = 0; d <= days; d += 10) t0s.push(d / 365.25);
const items = [];
const nPhi = Math.round(150 / dphi) + 1;
const nDv = 16;
for (let j = 0; j < nDv; j++) for (let i = 0; i < nPhi; i++) for (const t0 of t0s) {
  items.push({ level, cell: { t0, phi: -60 + i * dphi, dv: 0.4 + j * ddv, target: 'jupiter' } });
}
console.log(`sims=${items.length}`);
const t = Date.now();
const res = await runPool(url, items);
console.log(`done ${((Date.now() - t) / 1000).toFixed(1)}s`);
const rank = { sling: 6, direct: 5, touched: 3, missnear: 2, captured: 1, crash: 1, far: 0, timeout: 0 };
const ch = { sling: 'S', direct: 'D', touched: 't', captured: 'c', crash: 'x', far: '.', missnear: 'm' };
const best = new Map();
const perT = new Map();
for (const r of res) {
  const k = `${r.dv.toFixed(3)}|${r.phi}`;
  const b = best.get(k);
  if (!b || rank[r.cls] > rank[b.cls]) best.set(k, r);
  if (!perT.has(r.t0)) perT.set(r.t0, new Map());
  const m = perT.get(r.t0); const q = m.get(k);
  if (!q || rank[r.cls] > rank[q.cls]) m.set(k, r);
}
let nS = 0, nT = 0, nV = 0;
console.log(`\nBEST OVER t0 in [0,${days}d], fuel ${fuel}, mu ${mu}, soi ${soi}   (x-axis: burn angle from prograde, -60..+90 deg)`);
for (let j = nDv - 1; j >= 0; j--) {
  let line = '';
  for (let i = 0; i < nPhi; i++) {
    const r = best.get(`${(0.4 + j * ddv).toFixed(3)}|${-60 + i * dphi}`);
    line += r ? ch[r.cls] : '?';
    if (r) { nV++; if (r.cls === 'sling') nS++; if (r.cls === 'sling' || r.cls === 'touched') nT++; }
  }
  console.log(`dv ${(0.4 + j * ddv).toFixed(2).padStart(5)} |${line}|`);
}
console.log(`sling reachable: ${(100 * nS / nV).toFixed(1)}% of reach; touched ring: ${(100 * nT / nV).toFixed(1)}%`);
const ts = [...perT.keys()].sort((a, b) => a - b);
for (const t0 of [ts[0], ts[Math.floor(ts.length / 4)], ts[Math.floor(ts.length / 2)]]) {
  let s = 0, v = 0;
  for (const r of perT.get(t0).values()) { v++; if (r.cls === 'sling') s++; }
  console.log(`fixed t0=${(t0 * 365.25).toFixed(0)}d: sling ${(100 * s / v).toFixed(1)}%`);
}
