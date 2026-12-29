// Correction forgiveness: at the level's own checkpoint (the place the game pauses), sweep the
// WHOLE burn drag space a player could try — direction x magnitude — and measure how much of it
// completes the mission. This is the evidence behind "中途修正好不好找".
//   node tools/corrections.mjs [levelId ...]        (default: 2-1 2-2 3-1)
// Outputs: evidence/solvability/<id>_corrections.json + <id>_corrections.png, corrections-summary.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { runPool } from './lib/pool.mjs';
import { GS, planFromDv } from './lib/scan.mjs';
import { encodePng, drawText } from './lib/png.js';

const require = createRequire(import.meta.url);
const { byId } = require('../src/game/levels.js');
const calibration = require('../src/game/calibration.json');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'evidence', 'solvability');
const URLW = new URL('./lib/solve-worker.mjs', import.meta.url).href;

const IDS = process.argv[2] ? process.argv.slice(2) : ['2-1', '2-2', '3-1'];
const N_DIR = 72, N_MAG = 30;
const dirs = Array.from({ length: N_DIR }, (_, k) => k * 360 / N_DIR);
const TARGET = { '2-1': 'jupiter', '2-2': 'saturn', '3-1': 'mars' };     // what the burn must reach

function heat(rows, mags, target, soi, title) {
  const S = 8, ML = 44, MT = 30, W = ML + N_DIR * S + 8, H = MT + N_MAG * S + 34;
  const px = new Uint8Array(W * H * 3);
  for (let i = 0; i < px.length; i += 3) { px[i] = 10; px[i + 1] = 13; px[i + 2] = 24; }
  drawText(px, W, H, title, 6, 6, [200, 225, 255]);
  drawText(px, W, H, 'BURN DIRECTION IN WORLD FRAME (DEG)', ML, 17, [120, 150, 185]);
  for (let j = 0; j < N_MAG; j++) for (let i = 0; i < N_DIR; i++) {
    const r = rows[j * N_DIR + i];
    let c = [14, 22, 40];
    if (r) {
      if (r.success) c = [57, 255, 154];
      else if (r.outcome === 'crash') c = [255, 77, 77];
      else {
        const d = r.minDist[target];
        if (d < soi) c = [255, 214, 70];                       // enters the target's ring
        else if (d < soi * 2.5) c = [190, 120, 40];
        else if (d < soi * 5) c = [70, 70, 110];
      }
    }
    const x0 = ML + i * S, y0 = MT + (N_MAG - 1 - j) * S;
    for (let y = 0; y < S - 1; y++) for (let x = 0; x < S - 1; x++) { const o = ((y0 + y) * W + (x0 + x)) * 3; px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; }
  }
  for (let i = 0; i < N_DIR; i += 6) drawText(px, W, H, String(dirs[i]), ML + i * S - 6, MT + N_MAG * S + 2, [120, 150, 185]);
  for (let j = 0; j < N_MAG; j += 6) {
    const t = mags[j].toFixed(2);
    drawText(px, W, H, t, ML - 6 - t.length * 6, MT + (N_MAG - 1 - j) * S, [120, 150, 185]);
  }
  drawText(px, W, H, 'GREEN = MISSION DONE   YELLOW = ENTERS RING   RED = CRASH   KM/S', ML, H - 12, [120, 150, 185]);
  return encodePng(W, H, px);
}

const summary = {};
for (const id of IDS) {
  const level = byId(id), L = GS.compileLevel(level), target = TARGET[id];
  const tb = L.byId[target];
  const launch = level.preset ? { t0: 0, dv: level.preset.dv, phi: level.preset.phi } : { t0: calibration[id].reference.t0, dv: calibration[id].reference.dv, phi: calibration[id].reference.phi };
  const base = GS.simulate(level, planFromDv(L, launch.t0, launch.dv, launch.phi, []), { coda: 0 });
  if (!base.ok) { console.log(id, 'launch is invalid'); continue; }
  // the checkpoint is exactly the one the game pauses at; a level without auto-pause (2-2) is measured at
  // the 2.4 AU approach point 2-1 teaches, which is where its reference burn and its player's pause belong
  let i = -1, name = '';
  const ap = level.autoPause, mode = ap ? ap.mode : 'range', rangeAU = ap && ap.mode === 'range' ? ap.au : 2.4;
  if (mode === 'range') {
    let acc = 0;
    for (let k = 1; k < base.n; k++) { acc += Math.hypot(base.X[k] - base.X[k - 1], base.Y[k] - base.Y[k - 1]); if (acc >= rangeAU) { i = k; break; } }
    name = rangeAU + 'AU';
  } else if (mode === 'ringOut') {
    const e = base.events.find(ev => ev.type === 'ringOut' && ev.body === ap.body);
    if (e) i = Math.round((e.t - base.t0) / base.dt);
    name = ap.body + 'Out';
  } else {
    const b = L.byId[ap.body]; let best = Infinity;
    for (let k = 1; k < base.n; k++) {
      const th = b.phase0 + b.omega * (base.t0 + k * base.dt), d = Math.hypot(base.X[k] - b.a * Math.cos(th), base.Y[k] - b.a * Math.sin(th));
      if (d < best) { best = d; i = k; } else if (d > best * 1.02) break;
    }
    name = 'periapsis';
  }
  const maxK = level.fuel - base.fuelUsed;
  const mags = Array.from({ length: N_MAG }, (_, k) => 0.1 * Math.pow(maxK / 0.1, k / (N_MAG - 1)));
  const grid = dirs.flatMap(deg => mags.map(mag => [deg, mag]));
  const res = await runPool(URLW, [{ kind: 'correct', key: 'cp', level, launch, cp: { mode: 'sample', i }, grid }], 7);
  const rows = new Array(N_DIR * N_MAG).fill(null);
  for (const r of res) rows[mags.findIndex(m => Math.abs(m - r.mag) < 1e-9) * N_DIR + Math.round(r.deg / (360 / N_DIR))] = r;
  const ok = rows.filter(r => r && r.success), crash = rows.filter(r => r && r.outcome === 'crash'), inRing = rows.filter(r => r && r.minDist[target] < tb.soi);
  let dirWith = 0, bestRun = 0;
  for (let d = 0; d < N_DIR; d++) {
    let run = 0, any = false;
    for (let j = 0; j < N_MAG; j++) {
      if (rows[j * N_DIR + d] && rows[j * N_DIR + d].success) { run++; any = true; bestRun = Math.max(bestRun, run); } else run = 0;
    }
    if (any) dirWith++;
  }
  fs.writeFileSync(path.join(OUT, `${id}_corrections.png`), heat(rows, mags, target, tb.soi,
    `${id} ${level.name}  BURN AT THE GAME'S CHECKPOINT (SAMPLE ${i}, T+${(i * base.dt * 365.25).toFixed(0)} D)  TANK ${maxK.toFixed(2)} KM/S`));
  const stat = {
    target, launch: { dv: launch.dv, phi: launch.phi, day: +(launch.t0 * 365.25).toFixed(1) }, launchAlone: { outcome: base.outcome.type, success: !!base.outcome.success, closestToTarget: +base.minDist[target].toFixed(3) },
    checkpoint: { mode, autoPause: !!ap, name, sample: i, days: +(i * base.dt * 365.25).toFixed(0) }, tankKms: +maxK.toFixed(3), ringAU: tb.soi,
    cells: rows.length, success: ok.length, successFrac: +(ok.length / rows.length).toFixed(4), crashes: crash.length, entersRing: inRing.length,
    directionsWithSolution: dirWith, ofDirections: N_DIR, largestRunCells: bestRun,
    cheapestGreenBurnKms: ok.length ? +Math.min(...ok.map(r => r.mag)).toFixed(3) : null,
  };
  fs.writeFileSync(path.join(OUT, `${id}_corrections.json`), JSON.stringify(stat, null, 1));
  summary[id] = stat;
  console.log(`${id} ${level.name}: launch ${launch.dv} km/s ${launch.phi} deg alone -> ${stat.launchAlone.outcome} (closest to ${target} ${stat.launchAlone.closestToTarget} AU); checkpoint ${name} sample ${i} (+${stat.checkpoint.days} d), tank ${maxK.toFixed(2)} km/s`);
  console.log(`   burn space ${rows.length} cells: GREEN ${ok.length} = ${(stat.successFrac * 100).toFixed(1)}%   directions with a solution ${dirWith}/${N_DIR}   largest run ${bestRun} cells   enters ring ${inRing.length}   crashes ${crash.length}   cheapest green burn ${stat.cheapestGreenBurnKms} km/s`);
}
const file = path.join(OUT, 'corrections-summary.json');
fs.writeFileSync(file, JSON.stringify({ updatedAt: new Date().toISOString(), note: 'Share of the whole direction x magnitude burn space that completes the mission at the level\'s checkpoint. Grid 72 directions x 30 magnitudes (0.1 km/s to the whole tank, geometric).', levels: summary }, null, 1));
console.log('wrote', path.relative(root, file));
