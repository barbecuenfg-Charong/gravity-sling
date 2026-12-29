// Shared solver pieces: launch-plan geometry, outcome classification, grid builders.
// Used from the main thread and from worker threads alike.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const GS = require('../../src/core/index.js');
const aim = require('../../src/game/aim.js');

/** Builds a launch plan from a burn measured the way the player drags it (see src/game/aim.js). */
export function planFromDv(L, t0, dvKms, phiDeg, corrections = []) {
  return aim.planFromDv(L, t0, dvKms, phiDeg, corrections);
}
export const dvOfPlan = aim.dvOfPlan;

/** Coarse outcome class of one simulated flight. */
export function classify(tr, target) {
  const o = tr.outcome;
  if (!tr.ok) return 'invalid';
  const helps = f => f.dv > 0.25 && (!target || f.body === target);
  if (o.success) return tr.flybys.some(helps) ? 'sling' : 'direct';
  if (o.type === 'crash') return 'crash';
  if (o.type === 'captured') return 'captured';
  const touched = target ? tr.flybys.some(f => f.body === target) : tr.flybys.length > 0;
  if (touched) return o.type === 'miss' ? 'missnear' : 'touched';
  return 'far';
}

export const CLASS_LABEL = {
  sling: 'ESCAPE VIA SLING', direct: 'ESCAPE WITHOUT SLING', touched: 'ENTERED RING, NO ESCAPE',
  missnear: 'PASSED TARGET, CRITERIA NOT MET', crash: 'CRASH', captured: 'CAPTURED BY PLANET',
  far: 'NEVER REACHED A RING', timeout: 'TIMEOUT', invalid: 'INVALID',
};

/** Cartesian product of a grid: { t0s:[], phi:{min,max,step}, dv:{min,max,step} } -> cell list. */
export function buildCells(grid) {
  const cells = [];
  const t0s = grid.t0s || [0];
  const nPhi = Math.round((grid.phi.max - grid.phi.min) / grid.phi.step) + 1;
  const nDv = Math.round((grid.dv.max - grid.dv.min) / grid.dv.step) + 1;
  for (const t0 of t0s) {
    for (let j = 0; j < nDv; j++) {
      const dv = grid.dv.min + j * grid.dv.step;
      for (let i = 0; i < nPhi; i++) {
        cells.push({ t0, phi: grid.phi.min + i * grid.phi.step, dv });
      }
    }
  }
  return { cells, nPhi, nDv, t0s };
}

export function runCell(level, cell) {
  const L = GS.compileLevel(level);
  const plan = planFromDv(L, cell.t0, cell.dv, cell.phi);
  const t0 = performance.now();
  const tr = GS.simulate(level, plan, { coda: 0 });
  const ms = performance.now() - t0;
  const target = cell.target || null;
  return {
    key: cell.key, t0: cell.t0, phi: cell.phi, dv: cell.dv, cls: classify(tr, target), ms,
    success: !!(tr.ok && tr.outcome.success), fuel: tr.launchDv, years: tr.flightYears,
    outcome: tr.outcome.type, n: tr.n, hash: tr.hash, speed: plan.speed * GS.KMS, angle: plan.angle,
    flybys: tr.flybys.map(f => ({ body: f.body, side: f.side, minDist: f.minDist, turn: f.turn, dv: f.dv, tIn: f.tIn, tOut: f.tOut })),
    minDist: tr.minDist,
  };
}

/** Basin statistics of one time slice laid out as nDv rows x nPhi columns (row-major from dv.min). */
export function analyseSlice(rows, nPhi, nDv, opts = {}) {
  const ok = r => r && (r.success || (opts.good && opts.good(r)));
  let total = 0, good = 0, robust = 0, byClass = {};
  for (let j = 0; j < nDv; j++) for (let i = 0; i < nPhi; i++) {
    const r = rows[j * nPhi + i];
    if (!r || r.cls === 'invalid') continue;
    total++;
    byClass[r.cls] = (byClass[r.cls] || 0) + 1;
    if (!ok(r)) continue;
    good++;
    let nb = 0;
    if (i > 0 && ok(rows[j * nPhi + i - 1])) nb++;
    if (i < nPhi - 1 && ok(rows[j * nPhi + i + 1])) nb++;
    if (j > 0 && ok(rows[(j - 1) * nPhi + i])) nb++;
    if (j < nDv - 1 && ok(rows[(j + 1) * nPhi + i])) nb++;
    if (nb >= 3) { robust++; r.robust = true; } else r.robust = false;    // re-derived on every call (rows are shared between analyses)
  }
  // largest 4-connected success component
  const seen = new Uint8Array(nPhi * nDv);
  let largest = 0, largestId = 0, comps = 0;
  for (let start = 0; start < rows.length; start++) {
    if (seen[start] || !ok(rows[start])) continue;
    comps++;
    let size = 0; const stack = [start], members = []; seen[start] = 1;
    while (stack.length) {
      const k = stack.pop(); size++; members.push(k);
      const i = k % nPhi, j = (k - i) / nPhi;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || ii >= nPhi || jj < 0 || jj >= nDv) continue;
        const kk = jj * nPhi + ii;
        if (!seen[kk] && ok(rows[kk])) { seen[kk] = 1; stack.push(kk); }
      }
    }
    for (const k of members) rows[k].comp = comps;        // this component's cells only
    if (size > largest) { largest = size; largestId = comps; }
  }
  // reference solution: cheapest robust success inside the largest component
  let par = null, best = null;
  for (const r of rows) {
    if (!ok(r)) continue;
    if (!best || r.fuel < best.fuel) best = r;
    if (r.robust && r.comp === largestId && (!par || r.fuel < par.fuel)) par = r;
  }
  return { total, good, robust, byClass, comps, largest, largestId, par, best,
    basin: total ? good / total : 0, robustBasin: total ? robust / total : 0 };
}
