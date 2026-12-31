'use strict';
/* Microgravity contact-sampling kernel for 中国深空 · 玄女·采石 (Z02).
 * Units: metres, seconds. Plan velocities are in cm/s; lift is lift-off speed in cm/s.
 *
 * A 40–100 m asteroid has tiny gravity (escape speed ~34 cm/s here) and spins once per rotPeriod.
 * Free fall alone hurts: falling from 30–40 m under ~1.2 mm/s² arrives faster than a gentle touch.
 * The player sets the approach velocity vector, picks one of three real mission sampling modes
 * (激励触碰 / 悬停机械臂 / 锚固附着), and sets the lift-off speed. After a valid contact/hover and
 * dwell, an automatic lift-off burn fires; too little and the probe falls back onto the surface.
 *
 * Pure & deterministic: 1 s sample grid, dmath trig, RK4 chunks <=0.25 s, bisection on crossings. */
const { sincos, datan2 } = require('./dmath');
const TAU = 2 * Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const DEG = 180 / Math.PI;

const MODES = {
  touch: { id: 'touch', name: '激励触碰', short: '触碰', minApproach: 2.5, maxApproach: 24, crashApproach: 38, maxSlip: 6.5, patchHalf: 0.22, dwellS: 10, liftSurcharge: 0, idealApproach: 15.5, bonus: 8, desc: '轻触即离：作业最快、最省燃料，接触窗口较窄' },
  hover: { id: 'hover', name: '悬停机械臂', short: '悬停', minApproach: -4, maxApproach: 16, crashApproach: 40, maxSlip: 8.0, patchHalf: 0.22, hoverSpread: 1.8, hoverAlt: 10, dwellS: 32, liftSurcharge: 16, idealApproach: 12, bonus: 4, desc: '10 米悬停环作业：容错更大，多耗悬停燃料' },
  anchor: { id: 'anchor', name: '锚固附着', short: '附着', minApproach: 3.0, maxApproach: 20, crashApproach: 30, maxSlip: 4.5, patchHalf: 0.15, dwellS: 22, liftSurcharge: 5, idealApproach: 15.5, bonus: 20, desc: '对准金色采样斑低速锚定：样本品质最高，对准要求精细' },
};

const DEFAULTS = {
  R0: 46, mu: 2.7, rotPeriod: 1680, patchAngle: 1.05,
  start: [0, 86], safeAlt: 52, safeOutV: 0.06, hoverAlt: 10, maxTime: 2100,
  fuelCms: 105, liftMin: 20, liftMax: 70, liftStart: 44,
};

function specOf(cfg) {
  const o = Object.assign({}, DEFAULTS, cfg || {});
  o.omega = TAU / o.rotPeriod;
  o.modes = Object.assign({}, MODES, (cfg && cfg.modes) || {});
  return o;
}
function wrapPi(a) { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; }
function surfR(phi, S) { return S.R0 + 1.5 * Math.sin(3 * phi) + 1.0 * Math.cos(5 * phi + 0.4); }
function surfRPoly(phi, S) { return S.R0 + 1.5 * Math.sin(3 * phi) + 1.0 * Math.cos(5 * phi + 0.4); }

function bodyPoint(phi, extraR, t, S) {
  const r = surfR(phi, S) + (extraR || 0), w = phi + S.omega * t, sc = { s: 0, c: 1 };
  sincos(w, sc);
  const x = r * sc.c, y = r * sc.s;
  return { x, y, vx: -S.omega * y, vy: S.omega * x, r, w, nx: sc.c, ny: sc.s };
}

function rk4(x, y, vx, vy, h, S, out) {
  const a = (px, py) => { const r2 = px * px + py * py, r = Math.sqrt(r2), f = -S.mu / (r2 * r); return [px * f, py * f]; };
  const a1 = a(x, y);
  const v2x = vx + 0.5 * h * a1[0], v2y = vy + 0.5 * h * a1[1], a2 = a(x + 0.5 * h * vx, y + 0.5 * h * vy);
  const v3x = vx + 0.5 * h * a2[0], v3y = vy + 0.5 * h * a2[1], a3 = a(x + 0.5 * h * v2x, y + 0.5 * h * v2y);
  const v4x = vx + h * v3x, v4y = vy + h * v3y, a4 = a(x + h * v3x, y + h * v3y);
  out.x = x + h / 6 * (vx + 2 * v2x + 2 * v3x + v4x);
  out.y = y + h / 6 * (vy + 2 * v2y + 2 * v3y + v4y);
  out.vx = vx + h / 6 * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]);
  out.vy = vy + h / 6 * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]);
  return out;
}

function planFuel(plan, M, S) {
  const vx = +plan.vx, vy = +plan.vy, lift = plan.lift == null ? S.liftStart : +plan.lift;
  const base = Math.sqrt(vx * vx + vy * vy), liftPart = lift;
  return { approach: base, lift: liftPart, modeCost: M.liftSurcharge, total: base + liftPart + M.liftSurcharge, budget: S.fuelCms };
}

function simulateSample(cfg, plan) {
  const S = specOf(cfg), mode = (plan && MODES[plan.mode]) ? plan.mode : 'touch', M = S.modes[mode];
  const out = {
    ok: true, invalid: null, model: 'sample', dt: 1, t0: 0, X: [], Y: [], VX: [], VY: [], PH: [], n: 0,
    outcome: null, events: [], fuelUsed: 0, fuelCms: 0, fuelBudget: S.fuelCms, bounces: 0,
    contact: null, release: null, quality: 0, mode, S, patchPoints: [],
  };
  const p = plan || {};
  const px0 = +p.vx, py0 = +p.vy, liftCms = p.lift == null ? S.liftStart : +p.lift;
  if (![px0, py0, liftCms].every(v => typeof v === 'number' && Number.isFinite(v)) || liftCms < S.liftMin - 1e-6 || liftCms > S.liftMax + 1e-6) {
    out.ok = false; out.invalid = 'plan'; out.outcome = { type: 'invalid', success: false, reason: 'plan', t: 0 }; return out;
  }
  out.fuelCms = planFuel({ vx: px0, vy: py0, lift: liftCms }, M, S);
  out.fuelUsed = out.fuelCms.total;
  if (out.fuelCms.total > S.fuelCms + 1e-9) { out.ok = false; out.invalid = 'overfuel'; out.outcome = { type: 'overfuel', success: false, reason: 'overfuel', t: 0 }; return out; }

  let x = S.start[0], y = S.start[1], vx = px0 / 100, vy = py0 / 100, t = 0;
  let phase = 'free', attachPhi = 0, attachExtra = 0, releaseT = -1, cooldown = -1, lifted = false, dwellDone = false;
  let outcome = null, bounces = 0, contact = null, release = null;
  const sc = { s: 0, c: 1 }, tmp = { x: 0, y: 0, vx: 0, vy: 0 }, ev = { x: 0, y: 0, vx: 0, vy: 0 };

  function attachedAt(tt) {
    const bp = bodyPoint(attachPhi, attachExtra, tt, S);
    x = bp.x; y = bp.y; vx = bp.vx; vy = bp.vy;
  }
  function pushSample() {
    out.X.push(x); out.Y.push(y); out.VX.push(vx); out.VY.push(vy);
    out.PH.push(phase !== 'free' ? 1 : (lifted ? 2 : 0));
    out.n++;
  }
  function finish(type, success, reason, tt, extra) {
    outcome = Object.assign({ type, success, reason, t: tt, x, y }, extra || {});
    out.events.push(Object.assign({}, outcome, { type: 'outcome', outcomeType: type }));
    out.events.push(Object.assign({}, outcome));
  }

  pushSample();
  while (!outcome && t < S.maxTime - 1e-9) {
    // one 1-second sample interval, with exact 1 s grid recording
    const tIntervalEnd = Math.min(S.maxTime, t + 1);
    let guard = 0;
    while (t < tIntervalEnd - 1e-9 && !outcome && guard++ < 40) {
      if (phase !== 'free') {
        const end = Math.min(tIntervalEnd, releaseT);
        t = end; attachedAt(t);
        if (t >= releaseT - 1e-9 && !dwellDone) {
          dwellDone = true; lifted = true;
          const liftMs = liftCms / 100, bp = bodyPoint(attachPhi, attachExtra, t, S);
          vx = bp.vx + bp.nx * liftMs; vy = bp.vy + bp.ny * liftMs; phase = 'free';
          release = { t, x, y, lift: liftCms, vx, vy };
          out.events.push({ type: 'release', t, x, y, lift: liftCms });
        }
        continue;
      }
      const h = Math.min(0.25, tIntervalEnd - t);
      rk4(x, y, vx, vy, h, S, tmp);
      const endT = t + h;
      const phi0 = datan2(y, x) - S.omega * t, phi1 = datan2(tmp.y, tmp.x) - S.omega * endT;
      const d0 = Math.sqrt(x * x + y * y), d1 = Math.sqrt(tmp.x * tmp.x + tmp.y * tmp.y);
      const rS0 = surfR(phi0, S), rS1 = surfR(phi1, S);
      const surfCross = (t >= cooldown || lifted) && d0 > rS0 && d1 <= rS1 + 1e-7;
      let hoverCross = false;
      if (!lifted && mode === 'hover' && d0 >= rS0 + S.hoverAlt && d1 < rS1 + S.hoverAlt) hoverCross = true;

      if (hoverCross && !surfCross) {
        // find the hover-ring crossing; an invalid hover just flies through it toward the surface
        let lo = 0, hi = 1;
        const hoverDist = u => { const uu = u; const lx = x + (tmp.x - x) * uu, ly = y + (tmp.y - y) * uu, ph = datan2(ly, lx) - S.omega * (t + uu * h); return Math.sqrt(lx * lx + ly * ly) - (surfR(ph, S) + S.hoverAlt); };
        for (let k = 0; k < 18; k++) { const mid = 0.5 * (lo + hi); if (hoverDist(mid) > 0) lo = mid; else hi = mid; }
        const u = 0.5 * (lo + hi);
        rk4(x, y, vx, vy, u * h, S, ev);
        const er = Math.sqrt(ev.x * ev.x + ev.y * ev.y) || 1, phiE = datan2(ev.y, ev.x) - S.omega * (t + u * h);
        const bp = bodyPoint(phiE, 0, t + u * h, S);
        const rTarget = surfR(phiE, S) + S.hoverAlt;
        const nx = ev.x / er, ny = ev.y / er, tx = -ny, ty = nx;
        const rvx = ev.vx - bp.vx, rvy = ev.vy - bp.vy, vn = (rvx * nx + rvy * ny) * 100, vt = (rvx * tx + rvy * ty) * 100;
        const dphiDeg = Math.abs(wrapPi(phiE - S.patchAngle)) * DEG;
        const okPatch = dphiDeg <= M.patchHalf * (M.hoverSpread || 1) * DEG, okSpd = -vn >= M.minApproach && -vn <= M.maxApproach, okSlip = Math.abs(vt) <= M.maxSlip;
        if (okPatch && okSpd && okSlip) {
          x = nx * rTarget; y = ny * rTarget; vx = ev.vx; vy = ev.vy; t = t + u * h;
          attachPhi = phiE; attachExtra = S.hoverAlt; releaseT = t + M.dwellS; phase = 'hovering';
          contact = { t, x, y, approach: -vn, slip: vt, patchErrDeg: dphiDeg, bouncesBefore: bounces, mode, surface: false };
          out.events.push(Object.assign({ type: 'hover' }, contact));
          continue;
        }
        out.events.push({ type: 'hoverMiss', t: t + u * h, x: ev.x, y: ev.y, reason: !okPatch ? 'patch' : !okSpd ? 'speed' : 'slip', approach: -vn, slip: vt, patchErrDeg: dphiDeg });
      }

      if (surfCross) {
        let lo = 0, hi = 1;
        const surfDist = u => { const lx = x + (tmp.x - x) * u, ly = y + (tmp.y - y) * u, ph = datan2(ly, lx) - S.omega * (t + u * h); return Math.sqrt(lx * lx + ly * ly) - surfR(ph, S); };
        for (let k = 0; k < 18; k++) { const mid = 0.5 * (lo + hi); if (surfDist(mid) > 0) lo = mid; else hi = mid; }
        const u = 0.5 * (lo + hi), te = t + u * h;
        rk4(x, y, vx, vy, u * h, S, ev);
        const er = Math.sqrt(ev.x * ev.x + ev.y * ev.y) || 1, phiE = datan2(ev.y, ev.x) - S.omega * te;
        const rSurf = surfR(phiE, S), nx = ev.x / er, ny = ev.y / er, tx = -ny, ty = nx;
        const bp = bodyPoint(phiE, 0, te, S);
        const rvx = ev.vx - bp.vx, rvy = ev.vy - bp.vy, vn = (rvx * nx + rvy * ny) * 100, vt = (rvx * tx + rvy * ty) * 100;
        const ap = -vn, absSlip = Math.abs(vt), patchErrDeg = Math.abs(wrapPi(phiE - S.patchAngle)) * DEG;
        if (lifted) {
          x = nx * rSurf; y = ny * rSurf; t = te;
          finish('relapse', false, 'lift_reentry', t, { approach: ap, slip: vt });
          break;
        }
        const okPatch = patchErrDeg <= M.patchHalf * DEG, okSpd = ap >= M.minApproach && ap <= M.maxApproach, okSlip = absSlip <= M.maxSlip;
        if (okPatch && okSpd && okSlip) {
          x = nx * rSurf; y = ny * rSurf; vx = ev.vx; vy = ev.vy; t = te;
          attachPhi = phiE; attachExtra = 0; releaseT = t + M.dwellS; phase = 'attached';
          contact = { t, x, y, approach: ap, slip: vt, patchErrDeg, bouncesBefore: bounces, mode, surface: true };
          out.events.push(Object.assign({ type: 'contact' }, contact));
          continue;
        }
        const reason = !okPatch ? 'boulder' : !okSpd ? 'approach' : 'slip';
        if (ap > M.crashApproach || bounces >= 2) {
          x = nx * rSurf; y = ny * rSurf; t = te;
          finish('crash', false, reason === 'boulder' ? 'boulder_impact' : 'hard_impact', t, { approach: ap, slip: vt });
          break;
        }
        // Non-destructive bounce: the rock and probe exchange momentum; friction damps slip.
        x = nx * rSurf * 1.001; y = ny * rSurf * 1.001;
        const restitution = okPatch ? 0.42 : 0.32, friction = 0.3;
        const outN = Math.max(6, ap * restitution), tang = vt * friction;
        vx = bp.vx + (nx * outN + tx * tang) / 100;
        vy = bp.vy + (ny * outN + ty * tang) / 100;
        t = te; bounces++; cooldown = t + 14;
        out.events.push({ type: 'bounce', t, x, y, reason, approach: ap, slip: vt, patchErrDeg });
        continue;
      }

      x = tmp.x; y = tmp.y; vx = tmp.vx; vy = tmp.vy; t = endT;
      const rrNow = Math.sqrt(x * x + y * y) || 1, vrNow = (x * vx + y * vy) / rrNow, eLocal = 0.5 * (vx * vx + vy * vy) - S.mu / rrNow;
      if (!lifted && rrNow > 260 && vrNow > 0.1) { finish('lost', false, 'lost_far', t, {}); break; }
      if (lifted && t > releaseT + 4) {
        const phiL = datan2(y, x) - S.omega * t, alt = rrNow - surfR(phiL, S);
        if (alt >= S.safeAlt && vrNow >= S.safeOutV && eLocal > 0) {
          finish('sample', true, 'sample', t, { quality: qualityOf(contact, bounces, M) });
          break;
        }
      }
    }
    pushSample();
    if (outcome) break;
  }
  if (!outcome) finish(contact ? 'relapse' : 'timeout', false, contact ? 'no_safe_liftoff' : 'timeout', t, {});

  function qualityOf(c, bn, MM) {
    if (!c) return 0;
    const eApproach = Math.abs(c.approach - MM.idealApproach), eSlip = Math.abs(c.slip), ePatch = c.patchErrDeg / (MM.patchHalf * DEG);
    const q = 80 + MM.bonus * 0.6 - eApproach * 0.9 - eSlip * 1.5 - ePatch * 6 - bn * 14 - (mode === 'hover' ? 3 : 0);
    return Math.round(clamp(q, 30, 100) * 10) / 10;
  }
  out.outcome = outcome;
  out.bounces = bounces; out.contact = contact; out.release = release;
  out.quality = contact ? qualityOf(contact, bounces, M) : 0;
  out.t = outcome.t; out.flightSeconds = outcome.t;
  out.patchTrack = []; // current world positions for drawing (computed by callers)
  void surfRPoly; void sc;
  return out;
}

const STAR_BARS = { touch: [75, 80, 74], hover: [66, 72, 88], anchor: [74, 82, 78] };
function sampleStars(tr) {
  if (!tr || !tr.ok || !tr.outcome || !tr.outcome.success) return 0;
  const b = STAR_BARS[tr.mode] || STAR_BARS.touch;
  if (tr.quality >= b[1] && tr.fuelCms.total <= b[2]) return 3;
  if (tr.quality >= b[0]) return 2;
  return 1;
}

function samplePreview(cfg, plan) {
  const tr = simulateSample(cfg, plan), appX = [], appY = [];
  // approach line up to contact/hover (or end of path on failure)
  if (tr.ok) {
    const stopT = tr.contact ? tr.contact.t : tr.outcome.t;
    for (let i = 0; i < tr.n; i++) { appX.push(tr.X[i]); appY.push(tr.Y[i]); if (i * tr.dt > stopT) break; }
  }
  return { tr, ok: tr.ok, kind: !tr.ok ? 'bad' : tr.outcome.success ? 'ok' : tr.contact ? 'warn' : tr.outcome.type === 'crash' ? 'bad' : 'warn', appX, appY, contact: tr.contact, outcome: tr.outcome };
}

module.exports = { simulateSample, samplePreview, sampleStars, STAR_BARS, specOf, surfR, bodyPoint, MODES, DEFAULTS, wrapPi, DEG };
