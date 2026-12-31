// Level solver: proves every level is solvable, measures how forgiving it is, and writes the
// reference solutions + star thresholds the game ships with.
//   node tools/solver.mjs [levelId ...]      (default: classic non-sandbox levels + Z01; relay/custom-model levels excluded)
//   China Z02 (sample) and Z03 (return) use their own kernels and are calibrated by tools/calibrate-china.mjs -> chinaCalibration.json.
// Outputs: evidence/solvability/<id>.json + <id>.png, and src/game/calibration.json
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { runPool } from './lib/pool.mjs';
import { buildCells, analyseSlice, GS } from './lib/scan.mjs';
import { encodePng, drawText } from './lib/png.js';
const require = createRequire(import.meta.url);
const { LEVELS } = require('../src/game/levels.js');
const aim = require('../src/game/aim.js');

const URLW = new URL('./lib/solve-worker.mjs', import.meta.url).href;
const DAY = 1 / 365.25;
const dirs = n => Array.from({ length: n }, (_, k) => (360 / n) * k);
const gridOf = (n, mags) => dirs(n).flatMap(deg => mags.map(mag => [deg, mag]));

const BURN_GRID = [0.1, 0.15, 0.2, 0.26, 0.33, 0.42, 0.53, 0.67, 0.85, 1.1, 1.4, 1.8, 2.3];
const CFG = {
  'Z01': { phi: [-36, 36, 2], nDv: 32, t0: 19, target: 'hao' },   // 中国深空 · 羲和·追星：伴飞窗口与低速相遇
  '1-1': { phi: [-40, 60, 2], nDv: 30, t0: 1, target: null },
  '1-2': { phi: [-30, 90, 2.5], nDv: 16, t0: 21, target: 'jupiter' },
  '1-3': { phi: [-30, 110, 2.5], nDv: 18, t0: 10, target: 'jupiter' },
  // pre-set levels: the launch map is still measured (for evidence), but the shipped solution and
  // par come from the mission team's plan plus the cheapest burn at the level's own checkpoint
  '2-1': { phi: [-30, 90, 2.5], nDv: 24, t0: 1, target: 'jupiter', preset: true,
    cps: [{ mode: 'range', au: 2.4 }], grids: [gridOf(36, BURN_GRID)] },
  '2-2': { phi: [-30, 90, 2.5], nDv: 24, t0: 1, target: 'jupiter', preset: true,
    cps: [{ mode: 'range', au: 2.4 }], grids: [gridOf(36, BURN_GRID)] },
  // pre-set and locked: the plan is issued, the level is the brake at periapsis (a hand-made launch
  // that passes close enough to be catchable is a needle: see classes.crash in the evidence)
  '3-1': { phi: [-30, 60, 2.5], nDv: 14, t0: 1, target: 'mars', preset: true,
    cps: [{ mode: 'periapsis', body: 'mars' }], grids: [gridOf(36, BURN_GRID)] },
  '3-2': { phi: [-30, 60, 2], nDv: 32, t0: 21, target: 'itokawa' },     // fine dv steps: the star bars resolve on them
  // chapter 4: a door that does not move (so the launch day is fixed), then two dives round a black
  // hole. 4-2: Miller's planet circles in 84 days and a launch day moves it 4 degrees, so the day
  // grid is one day and the speed grid a quarter km/s — coarser grids step over the whole band.
  // 4-3: the wormhole fixes the launch direction (level.aimDir), so the map is that one line.
  '4-1': { phi: [-30, 90, 1.5], nDv: 48, t0: 1, target: 'wormhole' },        // fine steps: near-parabolic
  '4-2': { phi: [-36, 36, 3], nDv: 48, t0: 49, target: 'miller' },
  '4-3': { phi: [-60, 60, 4], nDv: 140, t0: 1, target: 'edmunds' },           // phi is overridden by aimDir
};

const COLOR = {
  sling: [57, 217, 138], direct: [46, 196, 182], success: [57, 217, 138], capture: [57, 217, 138], flyby: [57, 217, 138], return: [57, 217, 138],
  touched: [255, 176, 32], missnear: [255, 128, 40], crash: [255, 77, 77], captured: [199, 125, 255],
  far: [30, 46, 74], bound: [30, 46, 74], escaped: [30, 46, 74], miss: [52, 78, 112], timeout: [30, 46, 74], invalid: [12, 16, 28],
};

function mapPng(rows, nPhi, nDv, cfg, title, marks) {
  const S = 7, ML = 46, MT = 30, W = Math.max(ML + nPhi * S + 8, 460), H = MT + nDv * S + 34;   // the legend needs its width
  const px = new Uint8Array(W * H * 3);
  for (let i = 0; i < px.length; i += 3) { px[i] = 10; px[i + 1] = 13; px[i + 2] = 24; }
  drawText(px, W, H, title, 6, 6, [200, 225, 255]);
  drawText(px, W, H, 'BURN ANGLE FROM PROGRADE (DEG)', ML, 17, [120, 150, 185]);
  for (let j = 0; j < nDv; j++) for (let i = 0; i < nPhi; i++) {
    const r = rows[j * nPhi + i];
    const c = r ? (COLOR[r.cls] || [200, 200, 200]) : [0, 0, 0];
    const x0 = ML + i * S, y0 = MT + (nDv - 1 - j) * S;
    for (let y = 0; y < S - 1; y++) for (let x = 0; x < S - 1; x++) {
      const o = ((y0 + y) * W + (x0 + x)) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2];
    }
  }
  for (let i = 0; i < nPhi; i += Math.round(20 / cfg.phi[2])) {
    drawText(px, W, H, String(Math.round(cfg.phi[0] + i * cfg.phi[2])), ML + i * S - 6, MT + nDv * S + 2, [120, 150, 185]);
  }
  for (let j = 0; j < nDv; j += 4) {
    const t = (cfg.dvMin + j * cfg.dvStep).toFixed(1);
    drawText(px, W, H, t, ML - 7 - t.length * 6, MT + (nDv - 1 - j) * S, [120, 150, 185]);
  }
  drawText(px, W, H, 'DV', 6, MT - 11, [120, 150, 185]);
  for (const m of marks || []) {
    const x0 = ML + Math.round((m.phi - cfg.phi[0]) / cfg.phi[2]) * S, y0 = MT + (nDv - 1 - Math.round((m.dv - cfg.dvMin) / cfg.dvStep)) * S;
    for (let k = -5; k <= 5; k++) {
      for (const [x, y] of [[x0 + k, y0], [x0, y0 + k]]) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const o = (y * W + x) * 3; px[o] = 255; px[o + 1] = 255; px[o + 2] = 255;
      }
    }
  }
  let x = 6;
  const leg = ['ESCAPE/MISSION VIA SLING', 'NO SLING NEEDED', 'ENTERED RING, FAILED', 'CRASH', 'CAPTURED', 'NO ENCOUNTER'];
  const legC = ['sling', 'direct', 'touched', 'crash', 'captured', 'far'];
  for (let k = 0; k < leg.length; k++) {
    const c = COLOR[legC[k]], y = H - 10;
    for (let yy = 0; yy < 5; yy++) for (let xx = 0; xx < 5; xx++) { const o = ((y + yy) * W + x + xx) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; }
    x = drawText(px, W, H, leg[k], x + 8, y - 1, [170, 195, 225]) + 12;
  }
  return encodePng(W, H, px);
}

async function solve(level) {
  const cfg = CFG[level.id];
  if (!cfg) return null;
  const phiGrid = level.aimDir != null ? [level.aimDir, level.aimDir, 25] : cfg.phi;   // a fixed launch direction: one line the player can walk
  const win = level.window || [0, 0];
  const t0s = Array.from({ length: cfg.t0 }, (_, k) => (win[0] + (cfg.t0 === 1 ? 0 : (win[1] - win[0]) * k / (cfg.t0 - 1))) * DAY);
  const dvMin = level.fuel / cfg.nDv;
  const grid = { t0s, phi: { min: phiGrid[0], max: phiGrid[1], step: phiGrid[2] }, dv: { min: dvMin, max: level.fuel - 1e-6, step: dvMin } };
  const { cells, nPhi, nDv } = buildCells(grid);
  const target = cfg.target;
  const items = cells.map(cell => ({ kind: 'launch', level, cell: Object.assign({ target, key: 'L' }, cell) }));
  const t = Date.now();
  const res = (await runPool(URLW, items)).sort((a, b) => a.dv - b.dv || a.phi - b.phi || a.t0 - b.t0);
  const launchMs = Date.now() - t;

  // per time slice + "any launch time in the window"
  const slices = new Map();
  for (const r of res) { if (!slices.has(r.t0)) slices.set(r.t0, []); slices.get(r.t0).push(r); }
  let bestSlice = null;
  for (const [t0, rows] of slices) {
    rows.sort((a, b) => a.dv - b.dv || a.phi - b.phi);
    const a = analyseSlice(rows, nPhi, nDv);
    if (!bestSlice || a.robust > bestSlice.a.robust || (a.robust === bestSlice.a.robust && a.good > bestSlice.a.good)) bestSlice = { t0, rows, a };
  }
  const anyRows = [];
  for (let j = 0; j < nDv; j++) for (let i = 0; i < nPhi; i++) {
    const dv = dvMin + j * dvMin, phi = phiGrid[0] + i * phiGrid[2];
    const rs = res.filter(r => Math.abs(r.dv - dv) < 1e-9 && Math.abs(r.phi - phi) < 1e-9);
    const win2 = rs.find(r => r.success) || rs.find(r => r.cls === 'touched' || r.cls === 'missnear') || rs[0];
    anyRows.push(Object.assign(win2, { cls: win2.success ? (win2.cls === 'direct' ? 'direct' : 'sling') : win2.cls }));
  }
  const anyCopy = anyRows.map(r => Object.assign({}, r));
  const anyA = analyseSlice(anyCopy, nPhi, nDv);

  const out = {
    id: level.id, name: level.name, objective: level.objective, fuel: level.fuel, windowDays: win,
    grid: { phi: phiGrid, dvStep: dvMin, nDv, nPhi, t0Days: t0s.map(x => +(x / DAY).toFixed(1)) },
    sims: res.length, launchMs,
    reachable: anyA.basin, reachableRobust: anyA.robustBasin,
    fixedTimeBasin: bestSlice.a.basin, fixedTimeRobust: bestSlice.robustBasin, fixedTimeAtDay: +(bestSlice.t0 / DAY).toFixed(1),
    classes: anyA.byClass,
  };
  const marks = [];
  let ref = null;

  if (!cfg.cps) {
    // cheapest robust success inside the largest component of the best single-time slice
    let par = bestSlice.a.par || bestSlice.a.best;        // precision levels may have no plateau: take the cheapest hit
    if (level.window) {          // with a launch-time scrub the player may use any time: cheapest robust cell over all slices
      for (const [t0, rows] of slices) {
        const a = analyseSlice(rows, nPhi, nDv);
        if ((a.par || a.best) && (!par || ((a.par || a.best).fuel < par.fuel))) par = Object.assign(a.par || a.best, { t0 });
      }
    }
    if (par) {
      ref = { t0: par.t0, dv: par.dv, phi: par.phi, corrections: [] };
      out.parFuel = par.fuel; out.parAtDay = +(par.t0 / DAY).toFixed(1); out.parPhi = par.phi; out.parDv = par.dv;
      out.flightYears = par.years; out.flybys = par.flybys;
      // the ★★ bar is the median fuel of the main family of successes: "better than half of the
      // solutions", so a lone cheap outlier cannot push the ordinary solution down to one star
      const famRows = anyCopy.filter(r => r.success && r.comp === anyA.largestId).sort((a, b) => a.fuel - b.fuel);
      out.medianFuel = famRows.length ? famRows[Math.floor(famRows.length / 2)].fuel : null;
      // the typical solution: the cheapest one that is still ordinary (at or above the median).
      // The title demo and the guided tour use it; `reference` stays the optimum that defines par.
      const ty = famRows.find(r => r.fuel >= out.medianFuel) || famRows[famRows.length - 1];
      out.typical = ty ? { t0: ty.t0, dv: ty.dv, phi: ty.phi, fuel: ty.fuel, years: ty.years } : null;
      // the cheapest quarter of the family is what three stars ask for
      out.q25Fuel = famRows.length ? famRows[Math.floor(famRows.length * 0.25)].fuel : null;
      marks.push({ phi: par.phi, dv: par.dv });
    }
  } else {
    // staged correction search
    const live = res.filter(r => r.cls !== 'crash' && r.cls !== 'captured' && r.outcome !== 'timeout');
    const primary = target;
    const direct = res.filter(r => r.success).sort((a, b) => a.fuel - b.fuel)[0] || null;
    let frontier;
    if (cfg.preset) frontier = [{ launch: { t0: 0, dv: level.preset.dv, phi: level.preset.phi }, corrections: [], rec: null }];
    else {
      live.sort((a, b) => (a.minDist[primary] ?? 9) - (b.minDist[primary] ?? 9));
      frontier = live.slice(0, cfg.K).map(r => ({ launch: { t0: r.t0, dv: r.dv, phi: r.phi }, corrections: [], rec: r }));
    }
    // A pre-set level is judged on its designed route (plan + burn); launch-only solutions exist
    // too, but the player cannot see them past the tracking range, so they are reported, not shipped.
    const successes = (!cfg.preset && direct) ? [{ launch: { t0: direct.t0, dv: direct.dv, phi: direct.phi }, corrections: [], fuel: direct.fuel, years: direct.years, flybys: direct.flybys, rec: direct }] : [];
    let sims = res.length;
    for (let c = 0; c < cfg.cps.length; c++) {
      const cp = cfg.cps[c], g = cfg.grids[c];
      const tasks = frontier.map((f, k) => ({ kind: 'correct', level, key: k, launch: f.launch, corrections: f.corrections, cp, grid: g }));
      const rr = (await runPool(URLW, tasks)).filter(Boolean);
      sims += rr.length;
      for (const r of rr) if (r.success) successes.push(r);
      if (cfg.preset) break;                        // one designed checkpoint, one burn
      const nxtBody = cfg.cps[c + 1] ? cfg.cps[c + 1].body : null;
      rr.sort((a, b) => (nxtBody ? (a.minDist[nxtBody] ?? 9) - (b.minDist[nxtBody] ?? 9) : 0));
      const seen = new Set(), next = [];
      for (const r of rr) {
        const kkey = r.launch.t0.toFixed(4) + '|' + r.launch.dv.toFixed(3) + '|' + r.launch.phi + '|' + r.deg;
        if (seen.has(kkey)) continue;
        seen.add(kkey);
        next.push({ launch: r.launch, corrections: r.corrs, rec: r });
        if (next.length >= cfg.K) break;
      }
      frontier = next;
    }
    successes.sort((a, b) => a.fuel - b.fuel);
    out.correctionSims = sims;
    out.directPar = direct ? +direct.fuel.toFixed(3) : null;
    const famAll = successes.map(s => s.fuel).sort((a, b) => a - b);
    out.medianFuel = famAll.length ? famAll[Math.floor(famAll.length / 2)] : null;
    out.q25Fuel = famAll.length ? famAll[Math.floor(famAll.length * 0.25)] : null;
    const pick = successes[0] || (cfg.preset && direct ? { launch: { t0: direct.t0, dv: direct.dv, phi: direct.phi }, corrections: [], fuel: direct.fuel, years: direct.years, flybys: direct.flybys } : null);
    if (pick) {
      const s = pick;
      ref = { t0: s.launch.t0, dv: s.launch.dv, phi: s.launch.phi, corrections: (s.corrs || s.corrections || []).map(c => ({ i: c.i, dvx: c.dvx, dvy: c.dvy })) };
      out.parFuel = s.fuel; out.flightYears = s.years; out.flybys = s.flybys; out.successCount = successes.length;
      out.correctionsUsed = (s.corrs || s.corrections || []).length;
      out.designed = !!cfg.preset;
      marks.push({ phi: s.launch.phi, dv: s.launch.dv });
    }
  }
  out.solvable = !!ref;
  out.reference = ref;
  if (ref) {
    const L = GS.compileLevel(level);
    const tr = GS.simulate(level, aim.planFromDv(L, ref.t0, ref.dv, ref.phi, ref.corrections));
    out.verify = { success: tr.outcome.success, outcome: tr.outcome.type, fuelUsed: tr.fuelUsed, years: tr.flightYears, hash: tr.hash, gainKms: tr.gainKms };
  }
  out.mapFixed = mapPng(bestSlice.rows, nPhi, nDv, { phi: phiGrid, dvMin, dvStep: dvMin },
    `L${level.id} FIXED T0=+${out.fixedTimeAtDay}D`, marks);
  out.mapAny = mapPng(anyRows, nPhi, nDv, { phi: phiGrid, dvMin, dvStep: dvMin },
    level.window ? `L${level.id} ANY T0 IN +${win[0]}..+${win[1]}D` : `L${level.id}`, marks);
  return out;
}

async function main() {
  const ids = process.argv.slice(2);
  const levels = LEVELS.filter(l => !l.sandbox && !l.model && (!ids.length || ids.includes(l.id)));   // only classic-model levels use this launch-grid solver
  fs.mkdirSync('evidence/solvability', { recursive: true });
  const calibPath = 'src/game/calibration.json';
  const calib = fs.existsSync(calibPath) ? JSON.parse(fs.readFileSync(calibPath, 'utf8')) : {};
  for (const level of levels) {
    const o = await solve(level);
    if (!o) { console.log('skip (no solver config)', level.id); continue; }
    const { mapFixed, mapAny, ...json } = o;
    fs.writeFileSync(`evidence/solvability/${level.id}.json`, JSON.stringify(json, null, 1));
    fs.writeFileSync(`evidence/solvability/${level.id}_fixed_t0.png`, mapFixed);
    fs.writeFileSync(`evidence/solvability/${level.id}_any_t0.png`, mapAny);
    const r = o.reference;
    const ty = o.typical || r;                    // flown-by-burn levels: the designed route is the typical one
    if (r) {
      const par = Math.ceil(o.parFuel * 10 - 1e-9) / 10;      // float dust (3.5 + 0.85) must not cost a tenth
      // ★★ = the median of the solution family; ★★★ = inside its cheapest quarter (never above ★★,
      // never below par). "Par plus a little" made three stars unreachable in most levels.
      const two = Math.max(Math.ceil(par * 1.12 * 10 - 1e-9) / 10, o.medianFuel != null ? Math.ceil(o.medianFuel * 10 - 1e-9) / 10 : 0);   // (12.5 * 1.12 is 14, not 14.1)
      const three = Math.max(par, Math.min(two, o.q25Fuel != null ? Math.ceil(o.q25Fuel * 10 - 1e-9) / 10 : par));
      calib[level.id] = {
        par, two, three, q25Fuel: o.q25Fuel != null ? +o.q25Fuel.toFixed(3) : null, medianFuel: o.medianFuel != null ? +o.medianFuel.toFixed(3) : null, corrections: r.corrections.length, reference: r,
        typical: ty ? { t0: ty.t0, dv: ty.dv, phi: ty.phi, corrections: (ty.corrections || []).map(c => ({ i: c.i, dvx: c.dvx, dvy: c.dvy })) } : null,
        flightYears: +o.flightYears.toFixed(3), reachable: +o.reachable.toFixed(4), fixedTimeBasin: +o.fixedTimeBasin.toFixed(4),
      };
    }
    console.log(`${level.id} ${level.name.padEnd(6, '　')} solvable=${o.solvable} par=${r ? o.parFuel.toFixed(2) : '-'} fuel two=${r ? calib[level.id].two : '-'} three=${r ? calib[level.id].three : '-'} q25=${o.q25Fuel != null ? o.q25Fuel.toFixed(3) : '-'} median=${o.medianFuel != null ? o.medianFuel.toFixed(2) : '-'} typical=${ty ? `${ty.dv.toFixed(3)}km/s@+${(ty.t0 / DAY).toFixed(0)}d` : '-'} directPar=${o.directPar != null ? o.directPar : '-'} | reachable(any t0)=${(o.reachable * 100).toFixed(1)}% fixed-t0=${(o.fixedTimeBasin * 100).toFixed(1)}% | ref=${r ? `t0=+${(r.t0 / DAY).toFixed(0)}d dv=${r.dv.toFixed(3)} phi=${r.phi} corr=${r.corrections.length}` : '-'} | years=${o.flightYears ? o.flightYears.toFixed(2) : '-'} | sims=${o.sims + (o.correctionSims - o.sims || 0)} ${o.launchMs}ms | verify=${JSON.stringify(o.verify)}`);
  }
  fs.writeFileSync(calibPath, JSON.stringify(calib, null, 1) + '\n');
  console.log('wrote', calibPath);
}
main();
