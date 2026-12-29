// Worker: launch-grid cells and correction searches for the solver.
import { parentPort, workerData } from 'node:worker_threads';
import { runCell, GS, planFromDv } from './scan.mjs';

const { items } = workerData;
const out = [];
for (const it of items) {
  if (it.kind === 'launch') { out.push(runCell(it.level, it.cell)); continue; }
  // kind === 'correct': take a launch, pause it at a checkpoint, try a grid of burns there
  const L = GS.compileLevel(it.level);
  const plan = planFromDv(L, it.launch.t0, it.launch.dv, it.launch.phi, it.corrections || []);
  const base = GS.simulate(it.level, plan, { coda: 0 });
  if (!base.ok) continue;
  const i = checkpointIndex(base, it.cp, L);
  if (!(i > 0 && i < base.n - 2)) continue;
  for (const [deg, mag] of it.grid) {
    if (mag > base.fuelLeft + 1e-9) continue;           // the tank cannot pay for it: not a real solution
    const a = deg * Math.PI / 180, d = mag / GS.KMS;
    const corrs = (it.corrections || []).concat([{ i, dvx: d * Math.cos(a), dvy: d * Math.sin(a) }]);
    const tr = GS.simulate(it.level, planFromDv(L, it.launch.t0, it.launch.dv, it.launch.phi, corrs), { coda: 0 });
    if (!tr.ok || !tr.outcome) continue;
    out.push({
      key: it.key, kind: 'correct', launch: it.launch, cp: it.cp, i, deg, mag, corrs,
      success: !!(tr.ok && tr.outcome.success), outcome: tr.outcome.type,
      fuel: tr.fuelUsed, years: tr.flightYears, cls: tr.outcome.success ? 'success' : tr.outcome.type,
      minDist: tr.minDist, flybys: tr.flybys.map(f => ({ body: f.body, side: f.side, minDist: f.minDist, turn: f.turn, dv: f.dv })),
    });
  }
}
parentPort.postMessage(out);

/** Grid index at which a burn is applied. */
function checkpointIndex(tr, cp, L) {
  if (cp.mode === 'sample') return cp.i;               // an explicit pause point
  if (cp.mode === 'ringIn') {
    const e = tr.events.find(ev => ev.type === 'ringIn' && ev.body === cp.body);
    if (!e) return -1;
    return Math.round((e.t - tr.t0) / tr.dt);
  }
  if (cp.mode === 'periapsis') {                      // closest approach of the first passage
    let best = Infinity, iBest = -1;
    for (let k = 1; k < tr.n; k++) {
      const b = L.byId[cp.body], th = b.phase0 + b.omega * (tr.t0 + k * tr.dt);
      const d = Math.hypot(tr.X[k] - b.a * Math.cos(th), tr.Y[k] - b.a * Math.sin(th));
      if (d < best) { best = d; iBest = k; } else if (iBest > 0 && d > best * 1.02) break;   // receding again
    }
    return iBest;
  }
  if (cp.mode === 'ringOut') {
    const e = tr.events.find(ev => ev.type === 'ringOut' && ev.body === cp.body);
    if (!e) return -1;
    return Math.min(tr.n - 2, Math.round((e.t - tr.t0) / tr.dt) + Math.round((cp.delayDays || 0) / 365.25 / tr.dt));
  }
  // travelled path length since launch (or since the last correction) reaches cp.au
  const start = tr.corrections.length ? tr.corrections[tr.corrections.length - 1].i : 0;
  let acc = 0;
  for (let k = start + 1; k < tr.n; k++) {
    acc += Math.hypot(tr.X[k] - tr.X[k - 1], tr.Y[k] - tr.Y[k - 1]);
    if (acc >= cp.au) return k;
  }
  return -1;
}
