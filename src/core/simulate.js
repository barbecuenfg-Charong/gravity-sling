'use strict';
/* The single deterministic trajectory kernel.
 *
 * Prediction line, real flight, solver, diagnostics and replay all call simulate(); nothing else
 * integrates motion. It is a pure function of (level, plan): no DOM, no clock, no randomness,
 * fixed step, so the same plan always yields bit-identical samples on every engine.
 *
 * Model (playable simplification, labelled in the UI):
 *   - planets move on fixed circular orbits (Kepler III), never perturbed by the probe;
 *   - the probe feels the Sun everywhere and a planet only inside that planet's gravity ring,
 *     with the pull fading smoothly over the outer 28% of the ring;
 *   - fixed-step RK4 on a uniform 6.21 h grid; the step is subdivided near rings, planets and the
 *     Sun, and every sample of the returned trajectory sits on the same grid regardless.
 *   - swept segment/circle contact tests every sub-step: no tunnelling at any speed.
 *   - what everything orbits can be heavier than the Sun (a black hole: see level.star). It never
 *     moves, so a pass by it only turns the probe; energy comes from moving planets alone.
 *   - near a black hole the probe's own clock runs slow; the trajectory carries both clocks.
 * The relay chapter (level.model === 'relay': G01-G05) is integrated by relay.js, with gravity
 * everywhere; simulate() only hands it over, so nothing below changes for the classic levels. */
const { TAU, GM_SUN, KMS, DT_BASE, DAYS } = require('./units');
const { sincos } = require('./dmath');
const { compileLevel } = require('./bodies');
const { conic } = require('./orbit');
const { simulateRelay, relayRules } = require('./relay');

const M_RING = 4, M_NEAR = 16, M_SUN_MID = 8, M_SUN_NEAR = 32;
const SUN_MID_R2 = 0.30 * 0.30, SUN_NEAR_R2 = 0.16 * 0.16;
// "captured" = a closed orbit with a semi-major axis inside half the Hill sphere (the Sun strips a
// prograde moon of a larger orbit within a few revolutions), held for one full revolution about the
// planet. Whether it hits the surface is left to the contact test: the osculating periapsis wobbles
// by a fifth of the radius under the solar tide and used to veto real captures. A probe that does hit
// the surface during the departure footage that follows the verdict is a crash, whatever was decided.
const STABLE = 0.5;
const ASSIST = 0.25;             // km/s gained from a planet for the pass to count as an assist
const SC = { s: 0, c: 1 };
const AC = { ax: 0, ay: 0 };

/** `gm`: gravitational parameter of the central body (default: the Sun's). */
function accel(x, y, bx, by, B, nb, out, skip, gm) {
  const r2 = x * x + y * y;
  const k = (gm || GM_SUN) / (r2 * Math.sqrt(r2));
  let ax = -k * x, ay = -k * y;
  for (let j = 0; j < nb; j++) {
    if (j === skip) continue;
    const b = B[j];
    const dx = x - bx[j], dy = y - by[j];
    const d2 = dx * dx + dy * dy;
    if (d2 >= b.soi2 || d2 === 0) continue;
    const d = Math.sqrt(d2);
    let w = 1;
    if (d > b.taper0) {                      // quintic smoothstep: force and its slope vanish at the rim
      const u = (d - b.taper0) * b.taperInv, u2 = u * u;
      w = 1 - u * u2 * (10 - 15 * u + 6 * u2);
    }
    const g = b.mu * w / (d2 * d);
    ax -= g * dx;
    ay -= g * dy;
  }
  out.ax = ax;
  out.ay = ay;
  return out;
}

/** Fraction where the segment (x0,y0)->(x1,y1), expressed relative to a body that moves
 *  linearly over the same interval, first reaches distance R from it. Returns -1 if it never does. */
function contactFrac(x0, y0, x1, y1, R) {
  const dx = x1 - x0, dy = y1 - y0;
  const c = x0 * x0 + y0 * y0 - R * R;
  if (c <= 0) return 0;                                   // already touching
  if (x0 * dx + y0 * dy >= 0) return -1;                  // separating
  const a = dx * dx + dy * dy;
  if (a === 0) return -1;
  const disc = (x0 * dx + y0 * dy) * (x0 * dx + y0 * dy) - a * c;
  if (disc < 0) return -1;
  const f = (-(x0 * dx + y0 * dy) - Math.sqrt(disc)) / a;
  return f <= 1 ? f : -1;
}

/** Fraction where the relative segment crosses the ring of radius R around the origin (both signs). */
function crossFrac(x0, y0, x1, y1, R, entering) {
  const dx = x1 - x0, dy = y1 - y0;
  const a = dx * dx + dy * dy;
  const b = x0 * dx + y0 * dy;
  const c = x0 * x0 + y0 * y0 - R * R;
  if (a === 0) return 0;
  const disc = Math.sqrt(Math.max(0, b * b - a * c));
  const f = entering ? (-b - disc) / a : (-b + disc) / a;
  return f < 0 ? 0 : f > 1 ? 1 : f;
}

function simulate(level, plan, opts) {
  if (level.model === 'relay') return simulateRelay(level, plan, opts);
  const L = compileLevel(level);
  const B = L.bodies, nb = B.length, sunR = L.killR;
  const GM = GM_SUN * L.mu;                             // × 1 is exact: unchanged trajectories around the Sun
  const dil = L.dilate;                                 // { R }: the probe's clock runs slow near the centre
  const coda = !(opts && opts.coda === 0);

  const traj = {
    ok: true, invalid: null, levelId: L.id, t0: 0, dt: DT_BASE, plan: plan || null,
    launchDv: 0, fuelUsed: 0, fuelLeft: L.fuel, corrections: [], flybys: [], events: [], steps: [],
    outcome: null, minDist: {}, maxSpeedKms: 0, gainKms: 0, flightYears: 0, shipYears: 0, peri: null, n: 0, hash: 0,
  };
  // A plan can arrive from anywhere (a pasted replay, a tool, a test): it is checked whole before
  // anything reads it. A burn with no usable index used to be dropped without a word, and a NaN
  // velocity produced a NaN trajectory reported as a plain timeout.
  if (!plan || typeof plan !== 'object') { traj.ok = false; traj.invalid = 'plan'; return traj; }
  const t0 = plan.t0, spd = plan.speed, ang = plan.angle;
  const lb = L.launch;
  const corrs = plan.corrections || [];
  const steps = L.objective.steps;
  const num = v => typeof v === 'number' && isFinite(v);
  if (!num(t0) || !num(spd) || spd < 0 || !num(ang)) { traj.ok = false; traj.invalid = 'plan'; traj.t0 = num(t0) ? t0 : 0; return traj; }
  traj.t0 = t0;
  if (!Array.isArray(corrs) || corrs.length > L.maxCorr) { traj.ok = false; traj.invalid = 'corrections'; return traj; }
  for (let j = 0, prev = -1; j < corrs.length; j++) {       // each burn: a whole sample index, never earlier than the last
    const c = corrs[j];
    if (!c || typeof c !== 'object' || !Number.isInteger(c.i) || c.i < prev || !num(c.dvx) || !num(c.dvy)) {
      traj.ok = false; traj.invalid = 'corrections'; return traj;
    }
    prev = c.i;
  }
  const tIdx = steps.map(s => s.target ? B.indexOf(L.byId[s.target]) : -1);
  if (steps.some((s, j) => s.target && tIdx[j] < 0)) throw new Error('objective target missing from level bodies: ' + L.id);

  // ---- launch: from the home planet's orbit. While the probe is still inside the home ring its
    // pull is ignored (the rocket already paid for climbing out), so a burn means what it means in
    // every textbook: 12.3 km/s to escape outright, 8.8 km/s to reach Jupiter. ----
  sincos(lb.phase0 + lb.omega * t0, SC);
  const lbx = lb.a * SC.c, lby = lb.a * SC.s;
  const lbvx = -lb.a * lb.omega * SC.s, lbvy = lb.a * lb.omega * SC.c;
  // a plan built by planFromDv carries its launch velocity as a vector. speed + angle stays as the
  // fallback for hand-written plans and for display.
  let x = lbx, y = lby, vx, vy;
  if (plan.vx != null && plan.vy != null && isFinite(plan.vx) && isFinite(plan.vy)) { vx = plan.vx; vy = plan.vy; }
  else { sincos(ang, SC); vx = SC.c * spd; vy = SC.s * spd; }
  const homeIdx = B.indexOf(lb);
  let shield = homeIdx >= 0 ? 1 : 0;                // 1 until the probe first leaves the home ring
  const launchDv = Math.sqrt((vx - lbvx) * (vx - lbvx) + (vy - lbvy) * (vy - lbvy)) * KMS;
  traj.launchDv = launchDv;
  if (launchDv > L.fuel + 1e-9) { traj.ok = false; traj.invalid = 'overfuel'; traj.fuelLeft = L.fuel - launchDv; return traj; }
  let fuel = L.fuel - launchDv;
  if (fuel < 0) fuel = 0;                           // an empty tank is exactly 0, never float dust

  // ---- buffers (uniform grid; grown on demand) ----
  const maxN = Math.ceil((L.tMax + 3) / DT_BASE) + 4;
  let cap = 2048;
  let X = new Float64Array(cap), Y = new Float64Array(cap), VX = new Float64Array(cap), VY = new Float64Array(cap);
  let ES = new Float64Array(cap), FU = new Float64Array(cap), Z = new Uint8Array(cap), CF = new Uint8Array(cap);
  let PT = dil ? new Float64Array(cap) : null;          // ship clock: time worn by the probe since launch
  let tau = 0;
  function grow() {
    const f64 = src => { const a = new Float64Array(cap * 2); a.set(src); return a; };
    const u8 = src => { const a = new Uint8Array(cap * 2); a.set(src); return a; };
    X = f64(X); Y = f64(Y); VX = f64(VX); VY = f64(VY); ES = f64(ES); FU = f64(FU);
    if (PT) PT = f64(PT);
    Z = u8(Z); CF = u8(CF);
    cap *= 2;
  }
  const b0x = new Float64Array(nb), b0y = new Float64Array(nb);
  const bmx = new Float64Array(nb), bmy = new Float64Array(nb);
  const b1x = new Float64Array(nb), b1y = new Float64Array(nb);
  const inRing = new Uint8Array(nb);
  if (homeIdx >= 0) inRing[homeIdx] = 1;
  const minD2 = new Float64Array(nb).fill(Infinity);
  const ringMinD2 = new Float64Array(nb), ringMinT = new Float64Array(nb);
  const ringMinRx = new Float64Array(nb), ringMinRy = new Float64Array(nb);
  const enterT = new Float64Array(nb), enterE = new Float64Array(nb);
  const enterVx = new Float64Array(nb), enterVy = new Float64Array(nb);

  let i = 0, t = t0, zone = -1, sweep = 0, outcome = null, ci = 0, seq = 0;
  let hold = 0, holdBody = -1, maxV2 = 0, relSweep = 0, prx = NaN, pry = 0;
  let ob = { minD: Infinity, minRel: NaN, touched: false };
  let px = x, py = y, pr2 = x * x + y * y;

  // The verdict and the step records go into the event list under their own tags. (The tag used to
  // be overwritten by the record's own `type`: "capture"/"flyby" instead of "outcome"/"event", so the
  // game never fired its "采样完成" call-out, and a replaced verdict could not be found and removed.)
  function decide(type, success, reason, extra) {
    outcome = Object.assign({ type, success: !!success, reason: reason || type, t, x, y }, extra || null);
    traj.events.push(Object.assign({}, outcome, { type: 'outcome' }));
  }
  function stepDone(kind, info) {
    const rec = Object.assign({ type: kind, step: seq, target: steps[seq].target, t }, info || null);
    traj.steps.push(rec);
    traj.events.push(Object.assign({}, rec, { type: 'event' }));
    if (seq === steps.length - 1) {
      // through a door (a wormhole mouth) there is nothing left to film: the probe is on the far side
      const st = steps[seq];
      const door = st.target && L.byId[st.target].wormhole;
      decide(kind, true, kind, Object.assign({ step: seq }, door || st.stop ? { stop: true } : null));
    } else { seq++; ob = { minD: Infinity, minRel: NaN, touched: false }; }
  }
  function ringRecord(k, tx, ex, ey, vx2, vy2) {
    const b = B[k];
    sincos(b.phase0 + b.omega * enterT[k], SC);
    const evx = enterVx[k] + b.a * b.omega * SC.s, evy = enterVy[k] - b.a * b.omega * SC.c;
    sincos(b.phase0 + b.omega * tx, SC);
    const xvx = vx2 + b.a * b.omega * SC.s, xvy = vy2 - b.a * b.omega * SC.c;
    const vIn = Math.sqrt(enterVx[k] * enterVx[k] + enterVy[k] * enterVy[k]) * KMS;
    const vOut = Math.sqrt(vx2 * vx2 + vy2 * vy2) * KMS;
    const vi = Math.sqrt(evx * evx + evy * evy) * KMS, vo = Math.sqrt(xvx * xvx + xvy * xvy) * KMS;
    const EOut = 0.5 * (vx2 * vx2 + vy2 * vy2) - GM / Math.sqrt(ex * ex + ey * ey);
    const dE = EOut - enterE[k];
    // The assist is what the planet did to the orbit's energy, written as a speed difference at the
    // place the probe entered the ring: the speed it has with its new energy at the entry speed's
    // own distance from the Sun, minus the entry speed. (The raw vOut - vIn compares speeds at two
    // different distances from the Sun: the Kepler slowing on the way out of a ring 2 AU wide hid
    // real Saturn assists in 2-2, and reported 2-1's winning Jupiter assist as a drag.)
    const vin = vIn / KMS, dv = (Math.sqrt(Math.max(0, vin * vin + 2 * dE)) - vin) * KMS;
    sincos(b.phase0 + b.omega * ringMinT[k], SC);
    const side = (ringMinRx[k] * -SC.s + ringMinRy[k] * SC.c) < 0 ? 'behind' : 'ahead';
    const dot = evx * xvx + evy * xvy;
    const cosT = (vi > 0 && vo > 0) ? Math.max(-1, Math.min(1, dot / (vi / KMS * vo / KMS))) : 1;
    traj.flybys.push({
      body: b.id, tIn: enterT[k], tOut: tx, EIn: enterE[k], EOut, dE,
      vIn, vOut, dv, vinfIn: vi, vinfOut: vo,
      minDist: Math.sqrt(ringMinD2[k]), minT: ringMinT[k], side, turn: Math.acos(cosT) * 180 / Math.PI,
    });
  }

  for (;;) {
    if (i >= cap) grow();
    const r2 = x * x + y * y, r = Math.sqrt(r2);
    const v2 = vx * vx + vy * vy, Es = 0.5 * v2 - GM / r;
    X[i] = x; Y[i] = y; VX[i] = vx; VY[i] = vy; ES[i] = Es; Z[i] = zone + 1; FU[i] = fuel;
    if (PT) PT[i] = tau;
    if (v2 > maxV2) maxV2 = v2;

    if (outcome) {
      if (!coda || outcome.stop || i + 1 >= maxN) break;
      if (outcome.type === 'escape' && outcome.success) { if (r >= L.codaR) break; }
      else if (t - outcome.t >= L.codaYears) break;
    } else if (t - t0 >= L.tMax || i + 1 >= maxN) {       // the mission clock has run out: judged at the limit itself
      decide('timeout', false, 'timeout');
      outcome.stop = true;
      break;
    }

    // ---- deep-space correction (impulsive burn at this grid point; two on one sample both happen) ----
    while (!outcome && ci < corrs.length && corrs[ci].i === i) {
      const c = corrs[ci++];
      let kx = c.dvx, ky = c.dvy, mag = Math.sqrt(kx * kx + ky * ky) * KMS;
      if (mag > fuel) { const s = fuel > 0 ? fuel / mag : 0; kx *= s; ky *= s; mag = fuel; }
      vx += kx; vy += ky; fuel -= mag;
      if (fuel < 0) fuel = 0;
      CF[i] = 1;
      traj.corrections.push({ i, t, dv: mag, dx: kx, dy: ky });
      traj.events.push({ type: 'correction', i, t, dv: mag });
    }

    // ---- one base step, subdivided where the motion is fast or the gravity strong ----
    let m = 1;
    if (r2 < SUN_MID_R2) m = r2 < SUN_NEAR_R2 ? M_SUN_NEAR : M_SUN_MID;
    if (zone >= 0) {
      const b = B[zone];
      sincos(b.phase0 + b.omega * t, SC);
      const rx = x - b.a * SC.c, ry = y - b.a * SC.s;
      m = m < M_RING ? M_RING : m;
      if (rx * rx + ry * ry < b.near2 && m < M_NEAR) m = M_NEAR;
    }
    const h = DT_BASE / m, h2 = h * 0.5, h6 = h / 6;
    let cb = null;                             // body id of a contact found in the sub-steps
    for (let s = 0; s < m; s++) {
      const ts = t + s * h;
      cb = null;
      for (let k = 0; k < nb; k++) {
        const b = B[k];
        sincos(b.phase0 + b.omega * ts, SC); b0x[k] = b.a * SC.c; b0y[k] = b.a * SC.s;
        sincos(b.phase0 + b.omega * (ts + h2), SC); bmx[k] = b.a * SC.c; bmy[k] = b.a * SC.s;
        sincos(b.phase0 + b.omega * (ts + h), SC); b1x[k] = b.a * SC.c; b1y[k] = b.a * SC.s;
      }
      const ox = x, oy = y, ovx = vx, ovy = vy;
      const skip = shield ? homeIdx : -1;
      accel(ox, oy, b0x, b0y, B, nb, AC, skip, GM);
      const k1vx = AC.ax, k1vy = AC.ay;
      accel(ox + ovx * h2, oy + ovy * h2, bmx, bmy, B, nb, AC, skip, GM);
      const k2vx = AC.ax, k2vy = AC.ay, k2x = ovx + k1vx * h2, k2y = ovy + k1vy * h2;
      accel(ox + k2x * h2, oy + k2y * h2, bmx, bmy, B, nb, AC, skip, GM);
      const k3vx = AC.ax, k3vy = AC.ay, k3x = ovx + k2vx * h2, k3y = ovy + k2vy * h2;
      accel(ox + k3x * h, oy + k3y * h, b1x, b1y, B, nb, AC, skip, GM);
      const k4x = ovx + k3vx * h, k4y = ovy + k3vy * h;    // stage-4 slope of position uses a3
      x = ox + h6 * (ovx + 2 * k2x + 2 * k3x + k4x);
      y = oy + h6 * (ovy + 2 * k2y + 2 * k3y + k4y);
      vx = ovx + h6 * (k1vx + 2 * k2vx + 2 * k3vx + AC.ax);
      vy = ovy + h6 * (k1vy + 2 * k2vy + 2 * k3vy + AC.ay);

      // swept contact tests: the probe segment and the body's own displacement over the sub-step
      // are solved exactly, so no speed can jump across a surface
      const nr2 = x * x + y * y;
      let f = contactFrac(ox, oy, x, y, sunR);
      cb = f >= 0 ? 'sun' : null;
      for (let k = 0; k < nb && !cb; k++) {
        if (shield && k === homeIdx) continue;          // sitting on the launch pad
        if (B[k].wormhole) continue;                    // a door has no surface to hit
        f = contactFrac(ox - b0x[k], oy - b0y[k], x - b1x[k], y - b1y[k], B[k].r);
        if (f >= 0) cb = B[k].id;
      }
      if (cb) {
        const te = ts + f * h, cx = ox + f * (x - ox), cy = oy + f * (y - oy);
        // into the centre: the Sun's corona; a black hole's accretion disk, or its horizon when the
        // hole is drawn bare
        const centreWhy = L.blackHole ? (sunR > L.sunR ? 'disk' : 'horizon') : 'corona';
        if (!outcome) {
          decide('crash', false, cb === 'sun' ? centreWhy : 'impact', { body: cb, t: te, x: cx, y: cy, stop: true });
          traj.events.push({ type: 'crash', body: cb, t: te, x: cx, y: cy });
        } else if (outcome.type !== 'crash') {
          // The departure footage caught the probe hitting something: that is what happened to the
          // mission. (A "capture" whose moon orbit dips into the planet a few days later used to be
          // scored as a capture that does not crash, with the probe parked on the surface.)
          const k0 = traj.events.findIndex(e => e.type === 'outcome');
          if (k0 >= 0) traj.events.splice(k0, 1);
          decide('crash', false, cb === 'sun' ? centreWhy : 'impact', { body: cb, t: te, x: cx, y: cy, stop: true, after: outcome.type });
          traj.events.push({ type: 'crash', body: cb, t: te, x: cx, y: cy });
        }
        x = cx; y = cy; t = te;
        break;
      }

      // gravity-ring crossings and closest-approach bookkeeping
      for (let k = 0; k < nb; k++) {
        const b = B[k];
        const rx = x - b1x[k], ry = y - b1y[k];
        const d2 = rx * rx + ry * ry;
        if (d2 < minD2[k]) minD2[k] = d2;
        if (!inRing[k]) {
          if (d2 < b.soi2) {
            inRing[k] = 1; zone = k;
            if (outcome) continue;
            const e = crossFrac(ox - b0x[k], oy - b0y[k], rx, ry, b.soi, true);
            const te = ts + e * h, ex = ox + e * (x - ox), ey = oy + e * (y - oy);
            enterVx[k] = ovx + e * (vx - ovx); enterVy[k] = ovy + e * (vy - ovy);
            enterT[k] = te;
            enterE[k] = 0.5 * (enterVx[k] * enterVx[k] + enterVy[k] * enterVy[k]) - GM / Math.sqrt(ex * ex + ey * ey);
            ringMinD2[k] = d2; ringMinT[k] = ts + h; ringMinRx[k] = rx; ringMinRy[k] = ry;
            traj.events.push({ type: 'ringIn', body: b.id, t: te });
          }
        } else {
          if (d2 < ringMinD2[k]) { ringMinD2[k] = d2; ringMinT[k] = ts + h; ringMinRx[k] = rx; ringMinRy[k] = ry; }
          if (d2 >= b.soi2) {
            inRing[k] = 0; if (zone === k) zone = -1;
            if (shield && k === homeIdx) { shield = 0; continue; }   // departure: no flyby to book
            if (outcome) continue;
            const e = crossFrac(ox - b0x[k], oy - b0y[k], rx, ry, b.soi, false);
            const te = ts + e * h;
            const xvx = ovx + e * (vx - ovx), xvy = ovy + e * (vy - ovy);
            ringRecord(k, te, ox + e * (x - ox), oy + e * (y - oy), xvx, xvy);
            traj.events.push({ type: 'ringOut', body: b.id, t: te });
            sweep = 0;
          }
        }
      }
    }
    if (cb) {                                  // contact: park the last sample exactly on the surface
      i++;
      if (i >= cap) grow();
      X[i] = x; Y[i] = y; VX[i] = vx; VY[i] = vy;
      ES[i] = 0.5 * (vx * vx + vy * vy) - GM / Math.sqrt(x * x + y * y);
      if (PT) PT[i] = tau;
      Z[i] = zone + 1; FU[i] = fuel;
      outcome.stop = true;                     // a contact ends the footage (verdict already in)
      break;
    }

    // everything below describes the state at the END of the step: advance the clock with the probe,
    // so the planets are read where they are now (one sample of Mars's motion is 0.0036 AU, enough
    // to bend the osculating periapsis of a close moon orbit and hide a real capture)
    t += DT_BASE;
    if (PT) {                                  // the ship clock, worn where the probe now is
      const u = 1 - dil.R / Math.sqrt(x * x + y * y);
      tau += DT_BASE * (u > 0 ? u * u : 0);
    }

    if (!outcome && !(opts && opts.integrateOnly)) { // integrateOnly (opt-in): skip mission verdicts, fly to interface/tMax
      sweep += Math.abs(px * y - py * x) / pr2;
      px = x; py = y; pr2 = x * x + y * y;
      const nr2 = x * x + y * y, nr = Math.sqrt(nr2), nv2 = vx * vx + vy * vy;
      const nEs = 0.5 * nv2 - GM / nr;
      const nrdot = (x * vx + y * vy) / nr;
      const st = steps[seq];

      if (st.type !== 'escape' && !(shield && B[tIdx[seq]] === lb)) {   // distance / relative speed to the target
        const tb = B[tIdx[seq]];
        sincos(tb.phase0 + tb.omega * t, SC);
        const rx = x - tb.a * SC.c, ry = y - tb.a * SC.s;
        const rvx = vx + tb.a * tb.omega * SC.s, rvy = vy - tb.a * tb.omega * SC.c;
        const d = Math.sqrt(rx * rx + ry * ry), rel = Math.sqrt(rvx * rvx + rvy * rvy);
        if (d < ob.minD) { ob.minD = d; ob.minRel = rel; }
        if (d < tb.soi * 1.5) ob.touched = true;
        const passed = ob.touched && (rx * rvx + ry * rvy) > 0 && d > ob.minD * 1.04 + 1e-7;
        const missExtra = { step: seq, kind: st.type, target: tb.id, minD: ob.minD, relKms: ob.minRel * KMS, stop: true };
        if (st.type === 'flyby') {
          if (d <= st.maxDist && (st.maxRel == null || rel <= st.maxRel)) stepDone('flyby', { minD: d, relKms: rel * KMS });
          else if (passed) decide('miss', false, 'flyby', missExtra);
        } else if (st.type === 'return') {
          if (d <= tb.soi * 0.9 && rel <= st.maxRel) stepDone('return', { minD: d, relKms: rel * KMS });
          else if (passed) decide('miss', false, 'return', missExtra);
        } else if (st.type === 'capture' && ob.touched && d > tb.soi * 0.98 && (rx * rvx + ry * rvy) > 0) {
          decide('miss', false, 'capture', missExtra);        // left the ring without being held
        }
      }

      if (!outcome && zone >= 0) {             // bound to a planet for a full revolution = captured
        const b = B[zone];
        sincos(b.phase0 + b.omega * t, SC);
        const rx = x - b.a * SC.c, ry = y - b.a * SC.s;
        const rvx = vx + b.a * b.omega * SC.s, rvy = vy - b.a * b.omega * SC.c;
        const rr2 = rx * rx + ry * ry;
        const Erel = 0.5 * (rvx * rvx + rvy * rvy) - b.mu / Math.sqrt(rr2);
        let bound = false, aRel = 0;
        if (Erel < 0) {
          const c = conic(b.mu, rx, ry, rvx, rvy);
          bound = c.a < STABLE * b.hill;             // closed, and small enough to stay a moon
          aRel = c.a;
        }
        if (bound) {
          if (holdBody !== zone) { holdBody = zone; hold = 0; relSweep = 0; }
          else if (prx === prx) relSweep += Math.abs(prx * ry - pry * rx) / rr2;   // angle swept about the planet
          hold += DT_BASE;
          if (relSweep >= TAU) {
            const want = st.type === 'capture' && tIdx[seq] === zone;
            decide(want ? 'capture' : 'captured', want, want ? 'capture' : 'captured', { body: b.id, step: seq, aRel, stop: !want });
          }
        } else holdBody = -1;
        prx = rx; pry = ry;
      } else if (zone < 0) { holdBody = -1; prx = NaN; }

      if (!outcome && zone < 0) {              // heliocentric verdicts, only outside every ring
        if (nEs > 0 && nrdot > 0 && nr >= L.escapeR) {
          const used = id => traj.flybys.some(f => f.body === id && f.dv > ASSIST);
          if (st.type === 'escape' && (!st.require || st.require.every(used))) decide('escape', true, 'escape', { E: nEs });
          else if (st.type === 'escape') decide('escaped', false, 'require', { step: seq, missing: st.require.filter(id => !used(id)), stop: true });
          else decide('escaped', false, 'escaped', { step: seq, stop: true });
        } else if (nEs < 0 && sweep >= TAU) {
          decide('bound', false, 'bound', { step: seq, stop: true });
        }
      }
    }
    i++;
  }

  // ---- finalise ----
  const n = i + 1;
  if (!outcome) { outcome = { type: 'timeout', success: false, reason: 'timeout', t, stop: true }; }
  traj.n = n;
  traj.X = X.slice(0, n); traj.Y = Y.slice(0, n); traj.VX = VX.slice(0, n); traj.VY = VY.slice(0, n);
  traj.ES = ES.slice(0, n); traj.FU = FU.slice(0, n); traj.Z = Z.slice(0, n); traj.CF = CF.slice(0, n);
  traj.PT = PT ? PT.slice(0, n) : null;
  traj.outcome = outcome;
  traj.flightYears = outcome.t - t0;
  const kEnd = Math.min(n - 1, Math.max(0, Math.round((outcome.t - t0) / DT_BASE)));
  traj.shipYears = PT ? PT[kEnd] : traj.flightYears;      // what the probe's own clock reads at the verdict
  if (L.blackHole) {
    // The deepest pass by the hole and what it did: the velocity direction on the way down and on
    // the way up, both read at the rim of the hole's own well. (The hole never moves, so a pass
    // turns the probe and adds no energy: this is the only thing it can be credited with.)
    let p = -1, best = Infinity;
    for (let k = 0; k < n; k++) { const rr = Math.sqrt(X[k] * X[k] + Y[k] * Y[k]); if (rr < best) { best = rr; p = k; } }
    if (p > 0 && p < n - 1 && best < 1.2) {
      const rim = Math.min(1.2, best * 2 + 0.1);
      let a = p, b = p;
      while (a > 0 && X[a] * X[a] + Y[a] * Y[a] < rim * rim) a--;
      while (b < n - 1 && X[b] * X[b] + Y[b] * Y[b] < rim * rim) b++;
      if (b <= a) b = Math.min(n - 1, a + 1);
      const m = Math.sqrt(VX[a] * VX[a] + VY[a] * VY[a]) * Math.sqrt(VX[b] * VX[b] + VY[b] * VY[b]);
      const turn = m > 0 ? Math.acos(Math.max(-1, Math.min(1, (VX[a] * VX[b] + VY[a] * VY[b]) / m))) * 180 / Math.PI : 0;
      traj.peri = { i: p, t: t0 + p * DT_BASE, r: best, turn, speedKms: Math.sqrt(VX[p] * VX[p] + VY[p] * VY[p]) * KMS };
      traj.events.push({ type: 'peri', t: traj.peri.t, r: best, turn });
    }
  }
  traj.fuelUsed = L.fuel - fuel;
  traj.fuelLeft = fuel;
  traj.maxSpeedKms = Math.sqrt(maxV2) * KMS;
  for (let k = 0; k < nb; k++) traj.minDist[B[k].id] = Math.sqrt(minD2[k]);
  for (const f of traj.flybys) if (f.dv > 0) traj.gainKms += f.dv;
  let hsh = 2166136261 >>> 0;
  for (let k = 0; k < n; k++) {
    hsh = Math.imul(hsh ^ (Math.round(X[k] * 1e7) | 0), 16777619) >>> 0;
    hsh = Math.imul(hsh ^ (Math.round(VX[k] * 1e7) | 0), 16777619) >>> 0;
    hsh = Math.imul(hsh ^ (Math.round(Y[k] * 1e7) | 0), 16777619) >>> 0;
    hsh = Math.imul(hsh ^ (Math.round(VY[k] * 1e7) | 0), 16777619) >>> 0;
  }
  traj.hash = hsh;
  return traj;
}

/** State of sample k, optionally at a fractional index (linear interpolation, rendering only). */
function sampleAt(traj, k, out) {
  const n = traj.n;
  let a = k < 0 ? 0 : k > n - 1 ? n - 1 : k;
  const i0 = Math.floor(a), i1 = Math.min(n - 1, i0 + 1), f = a - i0;
  out = out || {};
  out.x = traj.X[i0] + (traj.X[i1] - traj.X[i0]) * f;
  out.y = traj.Y[i0] + (traj.Y[i1] - traj.Y[i0]) * f;
  out.vx = traj.VX[i0] + (traj.VX[i1] - traj.VX[i0]) * f;
  out.vy = traj.VY[i0] + (traj.VY[i1] - traj.VY[i0]) * f;
  out.E = traj.ES[i0] + (traj.ES[i1] - traj.ES[i0]) * f;
  out.zone = f < 0.5 ? traj.Z[i0] : traj.Z[i1];
  out.fuel = traj.FU[i0];
  out.i = a;
  out.t = traj.t0 + a * traj.dt;
  // the probe's own clock: slower than the mission clock near a black hole, the same elsewhere
  out.tau = traj.PT ? traj.PT[i0] + (traj.PT[i1] - traj.PT[i0]) * f : out.t - traj.t0;
  return out;
}

module.exports = { simulate, sampleAt, contactFrac, accel, relayRules };
