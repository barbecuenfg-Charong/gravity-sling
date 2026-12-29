// Checks the relay-chapter kernel against the reference runs that came with the 借力远航 design
// hand-off (v1.0): 337 planned flights computed by the designer with SciPy DOP853. For every one of
// them the game's own engine must reach the same verdict (pass / fail), the same outcome word, and
// the same numbers to well inside the digits the reference prints.
//   node tools/verify-vectors.mjs                 all levels -> evidence/relay-vectors.{txt,json}
//   node tools/verify-vectors.mjs --only=G04      one level, printed vector by vector
// Exit code 1 on any mismatch. The reference file is data only (never shipped in the game).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { simulate } = require('../src/core/simulate.js');
const { RELAY_LEVELS } = require('../src/game/relayLevels.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const argv = process.argv.slice(2);
const refFile = argv.find(a => !a.startsWith('--')) || path.join(root, 'inputs', 'Gravity-Sling-Design-1.0', 'reference-vectors.json');
const only = (argv.find(a => a.startsWith('--only=')) || '').slice(7) || null;
const DAYS = 1 / 365.25;
// Speeds. The reference converts AU/yr to km/s exactly (IAU 2012 astronomical unit, Julian year of
// 365.25 d: 4.740470 km/s). The game's constant is 4.740570: 2.1e-5 larger, a rounding slip that the
// classic levels' fuel numbers have always been printed in, so it stays (one decimal place does not
// show it). Measured on every reference vector: the ratio of the two speed changes is constant.
// The comparison brings the game's speeds to the exact unit first.
const KMS_REF = 1.495978707e8 / (365.25 * 86400), KMS_GAME = 4.740570;
const TOL = { E: 2e-5, dist: 2e-5, time: 2e-5, speed: 2e-5 };          // absolute
const SCALE = { speed: KMS_REF / KMS_GAME };                           // game -> the reference's unit
const FIELDS = [
  ['deltaEnergy_J', 'E'], ['speedChange_J_kmps', 'speed'], ['closest_J', 'dist'], ['r_at_1p45', 'dist'],
  ['cross7p2_yr', 'time'], ['impact_yr', 'time'], ['closest_S', 'dist'], ['deltaEnergy_S', 'E'],
  ['cross60_yr', 'time'], ['energy_at60', 'E'],
];

/** What the game's engine says about one flight, in the reference's own field names. */
function measured(level, v) {
  const tr = simulate(level, { t0: v.D_days * DAYS, theta: v.theta_deg, k: v.k });
  if (!tr.ok) throw new Error(`${level.id} engine refused the plan: ${tr.invalid}`);
  const by = Object.fromEntries(tr.flybys.map(f => [f.body, f]));
  const J = by.jupiter, S = by.saturn, o = tr.outcome;
  const m = {
    _pass: o.success, _outcome: o.type,
    deltaEnergy_J: J ? J.dE : undefined, speedChange_J_kmps: J ? J.dv : undefined,
    closest_J: o.type !== 'impact_J' && Number.isFinite(tr.minDist.jupiter) ? tr.minDist.jupiter : undefined,
    closest_S: o.type !== 'impact_S' && Number.isFinite(tr.minDist.saturn) ? tr.minDist.saturn : undefined, deltaEnergy_S: S ? S.dE : undefined,
    cross7p2_yr: tr.line ? tr.line.t : undefined, impact_yr: /^impact/.test(o.type) ? o.t : undefined,
    cross60_yr: tr.cross60 ? tr.cross60.t : undefined, energy_at60: tr.cross60 ? tr.cross60.E : undefined,
  };
  // the distance from the Sun at the 1.45-year limit is only known to a flight that ran out of time
  m.r_at_1p45 = !o.success && tr.end && Math.abs(tr.end.t - 1.45) < 1e-9 ? tr.end.r : undefined;
  return { m, tr };
}

const ref = JSON.parse(fs.readFileSync(refFile, 'utf8'));
const rows = [];
const worst = {};
for (const L of ref.levels) {
  if (only && L.id !== only) continue;
  const level = RELAY_LEVELS.find(l => l.id === L.id);
  if (!level) { rows.push({ id: L.id, error: 'level missing from the game' }); continue; }
  for (const v of L.vectors) {
    const row = { id: L.id, theta: v.theta_deg, D: v.D_days, k: v.k, ref: v.outcome, refPass: v.pass, diffs: {}, bad: [] };
    try {
      const { m, tr } = measured(level, v);
      row.got = m._outcome; row.gotPass = m._pass; row.n = tr.n;
      if (m._pass !== v.pass) row.bad.push('pass');
      if (m._outcome !== v.outcome) row.bad.push('outcome');
      for (const [name, kind] of FIELDS) {
        const r = v[name], g = m[name];
        if (r == null && g == null) continue;
        if (r == null || g == null) {
          // a flight that passed stopped at its goal: it never reached the limit the reference reports
          if (r != null && g == null && m._pass) { row.skipped = (row.skipped || 0) + 1; continue; }
          row.bad.push(name + '(presence)'); continue;
        }
        const d = Math.abs(r - g * (SCALE[kind] || 1));
        row.diffs[name] = { ref: r, got: g, diff: d };
        if (d > TOL[kind]) row.bad.push(name);
        if (!(worst[name] != null) || d > worst[name]) worst[name] = d;
      }
    } catch (err) { row.error = String(err && err.message || err); }
    rows.push(row);
  }
}

// ---- report ----
const bad = rows.filter(r => r.error || r.bad.length);
const count = all => all.reduce((a, r) => { a[r.ref] = (a[r.ref] || 0) + 1; return a; }, {});
const lines = [];
lines.push(`逃逸太阳系 · 借力远航首章：引擎对照设计方参考数据  ${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z`);
lines.push(`参考：inputs/Gravity-Sling-Design-1.0/reference-vectors.json（SciPy DOP853，rtol 5e-10；设计方计算，随交接稿提供）`);
lines.push(`引擎：src/core/relay.js（RK4，基础步长 1/1410 年，近体细分；Node ${process.version}）`);
lines.push(`容差：能量 ${TOL.E} AU²/yr² · 距离 ${TOL.dist} AU · 时间 ${TOL.time} 年 · 速率 ${TOL.speed} km/s`);
lines.push(`速率单位：参考按 1 AU/yr = ${KMS_REF.toFixed(6)} km/s 精确换算；游戏常数是 ${KMS_GAME}，大 ${(Math.abs(KMS_GAME / KMS_REF - 1) * 1e6).toFixed(1)}×10⁻⁶（经典关卡的燃料数一直用它，显示到小数点后一位看不出）。比较前已把游戏速率对齐到精确单位`);
lines.push('');
for (const L of ref.levels) {
  const rs = rows.filter(r => r.id === L.id);
  if (!rs.length) continue;
  const ok = rs.filter(r => !r.error && !r.bad.length).length;
  const gotPass = rs.filter(r => r.gotPass).length;
  lines.push(`${L.id}  ${rs.length} 组：判定与结果类别一致 ${ok}/${rs.length}；通过 ${gotPass}/${rs.length}（参考 ${L.passed}/${L.tested}）`);
  const oc = {};
  for (const r of rs) { const key = r.ref + (r.got === r.ref ? '' : ' → ' + r.got); oc[key] = (oc[key] || 0) + 1; }
  lines.push('    结果类别：' + Object.entries(oc).map(([k, n]) => `${k} ${n}`).join(' · '));
}
lines.push('');
lines.push('数值最大偏差（全部向量）：');
for (const [name] of FIELDS) if (worst[name] != null) lines.push(`    ${name.padEnd(20)} ${worst[name].toExponential(2)}`);
lines.push('');
if (only || bad.length) {
  for (const r of rows) {
    if (only || r.error || r.bad.length) {
      const head = `${r.id} θ ${r.theta}° D ${r.D} k ${r.k}`;
      if (r.error) { lines.push(`  ✗ ${head}  ERROR ${r.error}`); continue; }
      const flag = r.bad.length ? '✗' : '✓';
      const d = Object.entries(r.diffs).map(([k, x]) => `${k} ${x.ref} / ${x.got}`).join(', ');
      lines.push(`  ${flag} ${head}  ${r.ref}${r.ref === r.got ? '' : ' → ' + r.got}${r.bad.length ? '  不符: ' + r.bad.join(', ') : ''}  ${only ? '[' + d + ']' : ''}`);
    }
  }
  if (bad.length && !only) lines.push('');
}
lines.push(bad.length ? `合计：${rows.length - bad.length}/${rows.length} 组一致，${bad.length} 组不符` : `合计：${rows.length}/${rows.length} 组逐组一致（成败判定、结果类别、数值均在容差内）`);
const text = lines.join('\n') + '\n';
console.log(text);
if (!only) {
  fs.writeFileSync(path.join(root, 'evidence', 'relay-vectors.txt'), text);
  fs.writeFileSync(path.join(root, 'evidence', 'relay-vectors.json'), JSON.stringify({
    date: new Date().toISOString(), reference: path.relative(root, refFile).split(path.sep).join('/'), tolerance: TOL,
    worst, total: rows.length, consistent: rows.length - bad.length, rows,
  }, null, 1) + '\n');
}
process.exit(bad.length ? 1 : 0);
