'use strict';
/* Atmospheric entry & parachute kernel for 女娲·归壤 (Z03) — local vertical plane, units km and s.
 *
 * Inputs come from the return-transfer trajectory (relative speed v0 km/s and flight-path angle
 * gammaDeg below local horizontal at the 120 km entry interface). The player picks a capsule mode
 * (弹道 / 半弹道升力 / 跳跃再入) and trim (-1…+1, upward lift bias), then can adjust trim at most
 * `maxTrims` times during flight at sample indices `trims:[{i, trim}]`. Prefixes stay bit-identical
 * because adjustments only switch on at integer sample indices.
 *
 * Physics (playable scale, explicitly labelled in UI): spherical-gravity approximation g0, exponential
 * atmosphere rho = exp(-h/H), drag ∝ rho·v², lift perpendicular to velocity rotated by trim, heating
 * index ∝ sqrt(rho)·v³ and aerodynamic g-load. Drogue then main parachute open automatically by
 * altitude and speed windows; escaping above 120 km produces a ballistic skip back toward Earth
 * (up to two atmospheric passes) rather than an instant cartoon bounce.
 *
 * Cross-engine deterministic: dmath trig and a range-reduced polynomial dexp (powers of two exact).
 */
const { sincos } = require('./dmath');
const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function dexp(x) {
  if (x < -55) return 0;
  if (x > 30) x = 30;
  const z = x * 1.4426950408889634, n = Math.round(z), r = (z - n) * 0.6931471805599453;
  let p = 1;
  for (let k = 14; k >= 1; k--) p = 1 + r * p / k;
  return p * Math.pow(2, n);
}

const MODES = {
  ballistic: { id: 'ballistic', name: '稳守弹道', short: '弹道', LD0: 0.02, maxTrims: 0, trimStart: 0.1, landRange: [960, 1200], desc: '近程回收走廊，不可调升力：入口角与速度必须准，过载最高' },
  glide: { id: 'glide', name: '半弹道升力', short: '升力', LD0: 0.35, maxTrims: 2, trimStart: 0.45, landRange: [880, 1280], desc: '中程主回收走廊（推荐）：升力托平航迹，飞行中可调 2 次配平' },
  skip: { id: 'skip', name: '跳跃再入', short: '跳跃', LD0: 1.15, maxTrims: 2, trimStart: 0.65, landRange: [3200, 6800], desc: '远程跳跃回收走廊：强升力跃出大气层二次减速，需压低二次配平对准远区' },
};

const DEFAULTS = {
  H: 7.2, g0: 0.00981, KD: 0.65, hStart: 120, heatK: 18, heatLimit: 1.0, gLimit: 42,
  drogueAlt: 12, drogueMaxV: 2.6, mainAlt: 6, mainMaxV: 0.5, landSpeedMax: 0.04,
  landRange: [900, 1260], landCenter: 1080,
  maxTime: 3200, maxSkipAlt: 380, dt: 0.5,
};

function specOf(cfg) {
  const o = Object.assign({}, DEFAULTS, cfg || {});
  o.modes = Object.assign({}, MODES, (cfg && cfg.modes) || {});
  return o;
}

function simulateReentry(cfg, plan) {
  const S = specOf(cfg), mode = (plan && MODES[plan.mode]) ? plan.mode : 'glide', M = S.modes[mode], landRange = M.landRange || S.landRange;
  const p = plan || {};
  const v0 = +p.v0 != null && Number.isFinite(+p.v0) ? +p.v0 : +cfg.v0, gammaDeg = Number.isFinite(+p.gamma) ? +p.gamma : +cfg.gamma;
  const trim0 = p.trim != null ? +p.trim : (p.trim === undefined ? M.trimStart : NaN);
  const trims = Array.isArray(p.trims) ? p.trims : [];
  const out = {
    ok: true, invalid: null, model: 'reentry', dt: S.dt, t0: 0,
    X: [], Y: [], VX: [], VY: [], HEAT: [], G: [], CHUTE: [], n: 0,
    outcome: null, events: [], mode, v0, gammaDeg, heatPeak: 0, gPeak: 0, heatDose: 0, skips: 0, passes: 1,
    drogueT: null, chuteT: null, entryIndex: 0, skipIndex: null, landX: 0, landSpeed: 0,
  };
  const cleanTrims = [];
  if (!Number.isFinite(v0) || !Number.isFinite(gammaDeg) || gammaDeg <= 0 || gammaDeg >= 45 || !Number.isFinite(trim0)) {
    out.ok = false; out.invalid = 'plan'; return out;
  }
  let prevI = -1;
  for (const c of trims) {
    if (!c || !Number.isInteger(c.i) || c.i <= prevI || !Number.isFinite(+c.trim)) { out.ok = false; out.invalid = 'trims'; return out; }
    prevI = c.i; cleanTrims.push({ i: c.i, trim: clamp(+c.trim, -1, 1) });
  }
  if (cleanTrims.length > M.maxTrims) { out.ok = false; out.invalid = 'trim_limit'; return out; }
  out.trims = cleanTrims;

  const sc = { s: 0, c: 1 };
  sincos(gammaDeg * DEG, sc);
  let x = 0, h = S.hStart, vx = v0 * sc.c, vh = -v0 * sc.s, t = 0;
  let curTrim = clamp(trim0, -1, 1), ci = 0, drogueOpen = false, mainOpen = false, tDrogue = -1, tMain = -1, drogueMulEnd = 1;
  let entered = false, aboveAgain = false, skips = 0, passes = 1, heatPeak = 0, gPeak = 0, heatDose = 0, outcome = null, chuteStage = 0;
  const maxSamples = Math.ceil(S.maxTime / S.dt) + 2;
  const DT = S.dt, SUB = 2, hs = DT / SUB;

  function accelAt(px, ph, pvx, pvh, tt, trim) {
    const v2 = pvx * pvx + pvh * pvh, v = Math.sqrt(v2) || 1e-9;
    const rho = ph > 0 ? dexp(-ph / S.H) : 1;
    let cm = 1;
    if (drogueOpen) {
      const infl = Math.min(1, Math.max(0, (tt - tDrogue) / 5));
      const dEnd = 17;
      cm = 1 + (dEnd - 1) * infl;
      if (mainOpen) { cm = drogueMulEnd + (197 - drogueMulEnd) * Math.min(1, Math.max(0, (tt - tMain) / 5)); }
    }
    const D = S.KD * rho * v2 * cm;
    const ld = mainOpen || drogueOpen ? 0 : M.LD0 * trim;
    const L = D * ld;
    const ux = pvx / v, uy = pvh / v;
    const nx = -uy, ny = ux; // upward perpendicular (reduces sink when positive)
    const ax = -(D / v) * pvx + L * nx;
    const ah = -(D / v) * pvh + L * ny - S.g0;
    return [ax, ah, D, L];
  }

  function rk4(px, ph, pvx, pvh, hstep, tt, trim, dst) {
    const a1 = accelAt(px, ph, pvx, pvh, tt, trim);
    const x2 = px + 0.5 * hstep * pvx, h2 = ph + 0.5 * hstep * pvh, vx2 = pvx + 0.5 * hstep * a1[0], vh2 = pvh + 0.5 * hstep * a1[1], a2 = accelAt(x2, h2, vx2, vh2, tt + 0.5 * hstep, trim);
    const x3 = px + 0.5 * hstep * vx2, h3 = ph + 0.5 * hstep * vh2, vx3 = pvx + 0.5 * hstep * a2[0], vh3 = pvh + 0.5 * hstep * a2[1], a3 = accelAt(x3, h3, vx3, vh3, tt + 0.5 * hstep, trim);
    const x4 = px + hstep * vx3, h4 = ph + hstep * vh3, vx4 = pvx + hstep * a3[0], vh4 = pvh + hstep * a3[1], a4 = accelAt(x4, h4, vx4, vh4, tt + hstep, trim);
    dst.x = px + hstep / 6 * (pvx + 2 * vx2 + 2 * vx3 + vx4);
    dst.h = ph + hstep / 6 * (pvh + 2 * vh2 + 2 * vh3 + vh4);
    dst.vx = pvx + hstep / 6 * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]);
    dst.hv = pvh + hstep / 6 * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]);
    return dst;
  }

  function diagAt(px, ph, pvx, pvh) {
    const v2 = pvx * pvx + pvh * pvh, v = Math.sqrt(v2) || 1e-9, rho = ph > 0 ? dexp(-ph / S.H) : 1;
    let cm = 1;
    if (drogueOpen) {
      cm = 1 + 16 * Math.min(1, Math.max(0, (t - tDrogue) / 5));
      if (mainOpen) cm = drogueMulEnd + (197 - drogueMulEnd) * Math.min(1, Math.max(0, (t - tMain) / 5));
    }
    const D = S.KD * rho * v2 * cm, L = (mainOpen || drogueOpen) ? 0 : D * M.LD0 * curTrim, g = Math.sqrt(D * D + L * L) / S.g0;
    const u = v / 11, heat = S.heatK * Math.sqrt(rho) * u * u * u;
    return { v, heat, g };
  }

  function pushSample(chStage) {
    out.X.push(x); out.Y.push(Math.max(0, h)); out.VX.push(vx); out.VY.push(vh); out.CHUTE.push(chStage);
    const d = diagAt(x, h, vx, vh); out.HEAT.push(d.heat); out.G.push(d.g); out.n++;
  }
  function finish(type, success, reason, extra) {
    if (outcome) return;
    outcome = Object.assign({ type, success, reason, t, x, h: Math.max(0, h) }, extra || {});
    out.events.push(Object.assign({}, outcome, { type: 'outcome', outcomeType: type }));
    out.events.push(Object.assign({}, outcome));
  }
  function checkLimits() {
    const d = diagAt(x, h, vx, vh);
    if (d.heat > heatPeak) heatPeak = d.heat;
    if (chuteStage === 0 && d.g > gPeak) gPeak = d.g;
    if (chuteStage === 0 && d.g > S.gLimit) { finish('overload', false, 'g_load', { gPeak: gPeak, heat: d.heat }); return true; }
    if (chuteStage === 0 && d.heat > S.heatLimit) { finish('burnup', false, 'heat_flux', { gPeak: gPeak, heat: d.heat }); return true; }
    return false;
  }

  pushSample(0);
  for (let i = 0; i < maxSamples - 1 && !outcome; i++) {
    while (ci < cleanTrims.length && cleanTrims[ci].i <= i && chuteStage === 0) {
      curTrim = cleanTrims[ci].trim; ci++;
      out.events.push({ type: 'trim', i, t, trim: curTrim });
    }
    for (let s = 0; s < SUB && !outcome; s++) {
      const dst = { x: 0, h: 0, vx: 0, hv: 0 };
      rk4(x, h, vx, vh, hs, t, curTrim, dst);
      x = dst.x; h = dst.h; vx = dst.vx; vh = dst.hv; t += hs;
      const d = diagAt(x, h, vx, vh), v = d.v;
      if (!drogueOpen && h <= S.drogueAlt && v <= S.drogueMaxV && v >= 0.18) {
        drogueOpen = true; chuteStage = 1; tDrogue = t; drogueMulEnd = 17; out.drogueT = t;
        out.events.push({ type: 'drogue', t, i: i + (s + 1) / SUB, h, v, x });
      }
      if (drogueOpen && !mainOpen && h <= S.mainAlt && v <= S.mainMaxV) {
        mainOpen = true; chuteStage = 2; tMain = t; out.chuteT = t;
        out.events.push({ type: 'chute', t, i: i + (s + 1) / SUB, h, v, x });
      }
      if (chuteStage === 0) {
        if (!entered && h < S.hStart - 2) { entered = true; out.entryIndex = i; out.events.push({ type: 'entry', t, i: i + (s + 1) / SUB, h, v }); }
        if (entered && h > S.hStart && vh > 0 && !aboveAgain) {
          aboveAgain = true; skips++; out.skips = skips; out.skipIndex = i;
          out.events.push({ type: 'skipOut', t, i: i + (s + 1) / SUB, h, v });
          if (skips >= 2) { finish('skip_lost', false, 'too_many_skips', { skips }); break; }
        }
        if (aboveAgain && h < S.hStart - 2 && vh < 0) {
          aboveAgain = false; passes++; out.passes = passes;
          out.events.push({ type: 'reenter', t, i: i + (s + 1) / SUB, h, v });
        }
        if (h > S.maxSkipAlt) { finish('skip_lost', false, 'skip_high', { h }); break; }
      }
      // integrate accumulated thermal dose gently (only above tiny density)
      heatDose += d.heat * hs;
      if (checkLimits()) break;
      if (h <= 0) {
        h = 0;
        const landSpeed = Math.max(0, -vh), okChute = mainOpen && landSpeed <= S.landSpeedMax, inRange = x >= landRange[0] && x <= landRange[1];
        if (okChute && inRange) finish('landed', true, 'landed', { landSpeed, landX: x, drogueT: out.drogueT, chuteT: out.chuteT });
        else finish('ground', false, !okChute ? (mainOpen ? 'land_hard' : 'no_chute') : 'miss_site', { landSpeed, landX: x, inRange });
        break;
      }
    }
    pushSample(chuteStage);
  }
  if (!outcome) finish('timeout', false, 'timeout', {});

  out.outcome = outcome; out.heatPeak = heatPeak; out.gPeak = gPeak; out.heatDose = heatDose;
  out.skips = skips; out.passes = passes; out.t = outcome.t;
  out.landX = outcome.landX != null ? outcome.landX : x; out.landSpeed = outcome.landSpeed != null ? outcome.landSpeed : Math.max(0, -vh);
  out.heatPeakNorm = heatPeak / S.heatLimit;
  return out;
}

function reentryStars(tr, cfg) {
  if (!tr || !tr.ok || !tr.outcome || !tr.outcome.success) return 0;
  const S = specOf(cfg), M = S.modes[tr.mode] || S.modes.glide, lr = M.landRange || S.landRange, center = (lr[0] + lr[1]) / 2, half = (lr[1] - lr[0]) / 2 || 1, dev = Math.abs(tr.landX - center) / half;
  const h = tr.heatPeakNorm, g = tr.gPeak;
  if (dev <= 0.45 && h <= 0.82 && g <= 36) return 3;
  if (dev <= 0.8 && h <= 0.95 && g <= 40) return 2;
  return 1;
}

module.exports = { simulateReentry, reentryStars, dexp, MODES, DEFAULTS, specOf };
