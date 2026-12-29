'use strict';
/* Relay-chapter kernel: the levels with `model: 'relay'` (G01-G05 of the 借力远航 hand-off design).
 *
 * Same contract as simulate(): a pure function of (level, plan), no DOM, no clock, no randomness,
 * samples on the same uniform grid (DT_BASE), bit-identical for the same plan on every engine.
 * What differs from the classic model:
 *   - every body pulls everywhere: the Sun, Jupiter (and Saturn in G04/G05) with their real mass
 *     ratios. An "encounter sphere" (soi in the catalogue) is where events are booked, nothing more;
 *   - the start is an explicit state: a probe already in deep space with a velocity of its own. The
 *     one adjustable launch parameter is the direction of a fixed first burn; G03 also picks the
 *     launch day from a short list;
 *   - event times are exact to the integrator's accuracy (found inside the step, which is then
 *     re-started from the event state): the rim of an encounter sphere, a surface, a crossing;
 *   - one optional burn, anchored to an event: at the first exit from the assist body's encounter
 *     sphere, after the assist has been measured, along the heliocentric velocity (k AU/yr);
 *   - the verdicts are the mission's own words: relay / short / lost_energy / impact_J, flyby /
 *     photo / wide, escape / lost_energy / no_double_assist / no_escape / impact_S.
 * The reference run (SciPy DOP853, rtol 5e-10) that came with the design is reproduced to well
 * inside its printed digits: tools/verify-vectors.mjs, evidence/relay-vectors.txt. */
const { GM_SUN, KMS, DT_BASE, DAYS, DEG } = require('./units');
const { sincos } = require('./dmath');
const { compileLevel } = require('./bodies');

const ASSIST = 0.05;             // exit − entry specific energy must EXCEED this for a positive assist
const SUB = 0.03, SUB_MAX = 64;  // a sub-step is at most 3% of the shortest local time scale
const BISECT = 46, GOLD_IT = 64; // halvings for an event time / steps of the search for a closest approach
const GOLD = 0.6180339887498949;
const SC = { s: 0, c: 1 };

/** The mission rules of a relay level, with the defaults of the hand-off document. */
function relayRules(level) {
  const r = level.relay || {}, c = level.correction || 0, th = level.theta || {};
  const cor = typeof c === 'object' ? c : null;
  const goal = r.goal || 'line';
  return {
    goal,                                                     // line | saturn | escape
    burn: r.burn != null ? r.burn : 0.42,                     // first burn, AU/yr (fixed)
    line: r.line != null ? r.line : 7.2,                      // the relay line, AU
    horizon: r.horizon != null ? r.horizon : 1.45,            // years, counted from the burn
    assist: r.assist || 'jupiter', target: r.target || (goal === 'line' ? null : 'saturn'),
    passDist: r.passDist != null ? r.passDist : 0.1,          // Saturn: closest approach that still counts
    photo: r.photo || [0.035, 0.06],                          // Saturn: the photo band, inclusive
    escapeR: r.escapeR != null ? r.escapeR : 60, holdDays: r.holdDays != null ? r.holdDays : 30,
    kStep: cor ? cor.step : 0,                                // one 格 of correction, AU/yr
    kMax: cor && cor.max != null ? cor.max * cor.step : 0,    // the whole correction tank, AU/yr
    days: level.days || [0],                                  // launch days on offer
    theta: { min: th.min != null ? th.min : -60, max: th.max != null ? th.max : 60, step: th.step || 1,
      start: th.start != null ? th.start : 0 },
  };
}

function simulateRelay(level, plan, opts) {
  const L = compileLevel(level);
  const R = relayRules(level);
  const B = L.bodies, nb = B.length;
  const gm = GM_SUN * L.mu, killR = L.killR;
  const idx = id => (id && L.byId[id] ? B.indexOf(L.byId[id]) : -1);
  const assistIdx = idx(R.assist), targetIdx = idx(R.target);
  const opt = opts || {};
  const stopIdx = idx(opt.stopAt);                // planning preview: stop after the closest approach to this body
  const traj = {
    ok: true, invalid: null, levelId: L.id, relay: true, t0: 0, dt: DT_BASE, plan: plan || null, rules: R,
    launchDv: R.burn * KMS, fuelUsed: R.burn * KMS, fuelLeft: R.kMax * KMS, corrections: [], flybys: [], events: [], steps: [],
    outcome: null, minDist: {}, minT: {}, maxSpeedKms: 0, gainKms: 0, flightYears: 0, shipYears: 0, peri: null, n: 0, hash: 0,
    end: null, preview: null, line: null, cross60: null, PT: null,
  };
  if (!plan || typeof plan !== 'object') { traj.ok = false; traj.invalid = 'plan'; return traj; }
  const t0 = plan.t0, theta = plan.theta, k = plan.k || 0;
  const num = v => typeof v === 'number' && isFinite(v);
  if (!num(t0) || !num(theta) || !num(k)) { traj.ok = false; traj.invalid = 'plan'; traj.t0 = num(t0) ? t0 : 0; return traj; }
  traj.t0 = t0;
  // a plan can arrive from anywhere (a pasted replay, a tool): every dial is checked before anything moves
  if (!R.days.some(d => Math.abs(d * DAYS - t0) < 1e-9)) { traj.ok = false; traj.invalid = 'day'; return traj; }
  if (theta < R.theta.min - 1e-9 || theta > R.theta.max + 1e-9) { traj.ok = false; traj.invalid = 'theta'; return traj; }
  if (Math.abs(k) > R.kMax + 1e-9) { traj.ok = false; traj.invalid = 'overfuel'; return traj; }
  if (R.kStep > 0 && Math.abs(k / R.kStep - Math.round(k / R.kStep)) > 1e-9) { traj.ok = false; traj.invalid = 'burn'; return traj; }   // only whole 格
  const lb = L.launch;
  if (!lb.pos0 || !lb.vel0) { traj.ok = false; traj.invalid = 'launch'; return traj; }

  // ---- launch: a probe already in flight adds a fixed burn. 0 deg points away from the Sun (down
  // the screen), positive leans to the right, negative to the left ----
  sincos(theta * DEG, SC);
  // The probe waits at its start point until the launch day (the reference run does the same: only
  // the planets move on). The mission clock, and every recorded time, starts at the burn; the
  // planets keep absolute time, so a later launch day meets Jupiter further along its orbit.
  let x = lb.pos0[0], y = lb.pos0[1];
  let vx = lb.vel0[0] + R.burn * SC.s, vy = lb.vel0[1] - R.burn * SC.c;
  const tb = t0;                                 // absolute time of the burn
  let t = 0, tNow = 0;
  traj.t0 = 0;
  traj.launchDay = t0 / DAYS;
  traj.plan = Object.assign({}, plan, { vx, vy, speed: Math.sqrt(vx * vx + vy * vy) });

  // ---- integrator: RK4, every body everywhere. The base step is cut into sub-steps so that no
  // sub-step is longer than 3% of the shortest local time scale (the fall time towards a body, or
  // the time needed to cross the distance to it). An event state is re-integrated from the start of
  // the sub-step it lies in, and the base step is then resumed from that exact state ----
  const b0x = new Float64Array(nb), b0y = new Float64Array(nb), bmx = new Float64Array(nb), bmy = new Float64Array(nb);
  const b1x = new Float64Array(nb), b1y = new Float64Array(nb);
  let AX = 0, AY = 0;
  const P = { x: 0, y: 0, s: 0, c: 1 };
  const mk = () => ({ x: 0, y: 0, vx: 0, vy: 0 });
  const ST = mk(), SB = mk(), SA = mk(), H0 = mk(), Q = mk();
  function bodyPos(j, tt) { const b = B[j]; sincos(b.phase0 + b.omega * (tb + tt), SC); P.x = b.a * SC.c; P.y = b.a * SC.s; P.s = SC.s; P.c = SC.c; }
  function acc(x0, y0, bx, by) {
    const r2 = x0 * x0 + y0 * y0, g0 = gm / (r2 * Math.sqrt(r2));
    let ax = -g0 * x0, ay = -g0 * y0;
    for (let j = 0; j < nb; j++) {
      const dx = x0 - bx[j], dy = y0 - by[j], d2 = dx * dx + dy * dy;
      if (d2 === 0) continue;
      const g = B[j].mu / (d2 * Math.sqrt(d2));
      ax -= g * dx; ay -= g * dy;
    }
    AX = ax; AY = ay;
  }
  function rk4(s, ta, h) {
    const h2 = h * 0.5, h6 = h / 6;
    for (let j = 0; j < nb; j++) {
      const b = B[j], ph = b.phase0 + b.omega * (tb + ta);
      sincos(ph, SC); b0x[j] = b.a * SC.c; b0y[j] = b.a * SC.s;
      sincos(ph + b.omega * h2, SC); bmx[j] = b.a * SC.c; bmy[j] = b.a * SC.s;
      sincos(ph + b.omega * h, SC); b1x[j] = b.a * SC.c; b1y[j] = b.a * SC.s;
    }
    const ox = s.x, oy = s.y, ovx = s.vx, ovy = s.vy;
    acc(ox, oy, b0x, b0y);
    const k1vx = AX, k1vy = AY;
    acc(ox + ovx * h2, oy + ovy * h2, bmx, bmy);
    const k2vx = AX, k2vy = AY, k2x = ovx + k1vx * h2, k2y = ovy + k1vy * h2;
    acc(ox + k2x * h2, oy + k2y * h2, bmx, bmy);
    const k3vx = AX, k3vy = AY, k3x = ovx + k2vx * h2, k3y = ovy + k2vy * h2;
    acc(ox + k3x * h, oy + k3y * h, b1x, b1y);
    const k4x = ovx + k3vx * h, k4y = ovy + k3vy * h;          // stage-4 slope of position uses a3
    s.x = ox + h6 * (ovx + 2 * k2x + 2 * k3x + k4x);
    s.y = oy + h6 * (ovy + 2 * k2y + 2 * k3y + k4y);
    s.vx = ovx + h6 * (k1vx + 2 * k2vx + 2 * k3vx + AX);
    s.vy = ovy + h6 * (k1vy + 2 * k2vy + 2 * k3vy + AY);
  }
  function hMax(s, ta) {
    const r = Math.sqrt(s.x * s.x + s.y * s.y);
    let tau = Math.sqrt(r * r * r / gm);
    for (let j = 0; j < nb; j++) {
      const b = B[j];
      if (!b.mu) continue;
      bodyPos(j, ta);
      const dx = s.x - P.x, dy = s.y - P.y, d = Math.sqrt(dx * dx + dy * dy);
      if (d <= 0) continue;
      let tj = Math.sqrt(d * d * d / b.mu);
      const rvx = s.vx + b.a * b.omega * P.s, rvy = s.vy - b.a * b.omega * P.c;     // probe minus body
      const vr = Math.sqrt(rvx * rvx + rvy * rvy);
      if (vr > 0 && d / vr < tj) tj = d / vr;
      if (tj < tau) tau = tj;
    }
    return DT_BASE / Math.min(SUB_MAX, Math.max(1, Math.ceil(DT_BASE / (SUB * tau))));
  }
  /** Integrates `src` at time ta for `dur` into `out` (sub-steps no longer than the local allowance). */
  function adv(src, ta, dur, out) {
    out.x = src.x; out.y = src.y; out.vx = src.vx; out.vy = src.vy;
    const n = Math.max(1, Math.ceil(dur / hMax(src, ta) - 1e-9)), h = dur / n;
    for (let j = 0; j < n; j++) rk4(out, ta + j * h, h);
    return out;
  }
  const radius = s => Math.sqrt(s.x * s.x + s.y * s.y);
  const energy = s => 0.5 * (s.vx * s.vx + s.vy * s.vy) - gm / radius(s);
  function dist(j, s, ta) { bodyPos(j, ta); const dx = s.x - P.x, dy = s.y - P.y; return Math.sqrt(dx * dx + dy * dy); }

  // ---- buffers (uniform grid; grown on demand) ----
  let cap = 2048, maxV2 = 0;
  let X = new Float64Array(cap), Y = new Float64Array(cap), VX = new Float64Array(cap), VY = new Float64Array(cap);
  let ES = new Float64Array(cap), FU = new Float64Array(cap), Z = new Uint8Array(cap), CF = new Uint8Array(cap);
  function grow() {
    const f64 = src => { const a = new Float64Array(cap * 2); a.set(src); return a; };
    const u8 = src => { const a = new Uint8Array(cap * 2); a.set(src); return a; };
    X = f64(X); Y = f64(Y); VX = f64(VX); VY = f64(VY); ES = f64(ES); FU = f64(FU); Z = u8(Z); CF = u8(CF);
    cap *= 2;
  }

  // ---- bookkeeping ----
  const inZone = new Uint8Array(nb);
  const minD = new Float64Array(nb).fill(Infinity), minT = new Float64Array(nb);
  const minRx = new Float64Array(nb), minRy = new Float64Array(nb);
  const minX = new Float64Array(nb), minY = new Float64Array(nb), minVX = new Float64Array(nb), minVY = new Float64Array(nb);
  const dA = new Float64Array(nb).fill(NaN), dB = new Float64Array(nb).fill(NaN);   // distance to each body at ts−h and ts
  const enc = new Array(nb).fill(null);                                             // the first encounter of each body
  const horizon = R.horizon;
  const goalLine = R.goal === 'line' ? R.line : null, escLine = R.goal === 'escape' ? R.escapeR : null;
  let i = 0, zone = -1, outcome = null, hold = 0, hold0 = 0, crossLineT = null, cross60T = null, cf = 0;
  let tank = R.kMax * KMS, burnLeft = k;
  const helped = j => { const e = enc[j]; return !!(e && e.dE != null && e.dE > ASSIST); };
  const assistOK = () => helped(assistIdx);

  function store(ii) {
    if (ii >= cap) grow();
    X[ii] = x; Y[ii] = y; VX[ii] = vx; VY[ii] = vy;
    ES[ii] = 0.5 * (vx * vx + vy * vy) - gm / Math.sqrt(x * x + y * y);
    Z[ii] = zone + 1; FU[ii] = tank;
    if (cf) { CF[ii] = 1; cf = 0; }
    const v2 = vx * vx + vy * vy;
    if (v2 > maxV2) maxV2 = v2;
  }
  function decide(type, success, extra) {
    outcome = Object.assign({ type, success: !!success, reason: type, t: tNow, x: ST.x, y: ST.y, stop: true }, extra || null);
    if (!outcome.preview) traj.events.push(Object.assign({}, outcome, { type: 'outcome' }));
  }
  function sideOf(j) {
    bodyPos(j, minT[j]);
    return (minRx[j] * -P.s + minRy[j] * P.c) < 0 ? 'behind' : 'ahead';      // projected on the body's motion
  }
  function setMin(j, d, ta, s) {
    minD[j] = d; minT[j] = ta; minX[j] = s.x; minY[j] = s.y; minVX[j] = s.vx; minVY[j] = s.vy;
    bodyPos(j, ta); minRx[j] = s.x - P.x; minRy[j] = s.y - P.y;
  }
  /** Closest approach to body j inside [ta, ta+dur]: golden-section search on the continuous distance. */
  function refineMin(src, ta, dur, j) {
    let lo = 0, hi = 1, c = hi - GOLD * (hi - lo), d = lo + GOLD * (hi - lo);
    let fc = dist(j, adv(src, ta, c * dur, Q), ta + c * dur), fd = dist(j, adv(src, ta, d * dur, Q), ta + d * dur);
    for (let it = 0; it < GOLD_IT; it++) {
      if (fc < fd) { hi = d; d = c; fd = fc; c = hi - GOLD * (hi - lo); fc = dist(j, adv(src, ta, c * dur, Q), ta + c * dur); }
      else { lo = c; c = d; fc = fd; d = lo + GOLD * (hi - lo); fd = dist(j, adv(src, ta, d * dur, Q), ta + d * dur); }
    }
    const f = fc < fd ? c : d, ta2 = ta + f * dur;
    adv(src, ta, f * dur, Q);
    const dd = dist(j, Q, ta2);
    if (dd < minD[j]) setMin(j, dd, ta2, Q);
  }
  /** Fraction of [ta, ta+h] where the distance to body j (−1: the Sun) reaches rad; the sign must change. */
  function zeroFrac(src, ta, h, j, rad) {
    const g = f => (j < 0 ? radius(adv(src, ta, f * h, Q)) : dist(j, adv(src, ta, f * h, Q), ta + f * h)) - rad;
    const positive = g(0) > 0;
    let lo = 0, hi = 1;
    for (let it = 0; it < BISECT; it++) { const m = (lo + hi) * 0.5; if ((g(m) > 0) === positive) lo = m; else hi = m; }
    return (lo + hi) * 0.5;
  }
  function sooner(hit, kind, j, rad, src, ta, h) {
    const f = zeroFrac(src, ta, h, j, rad);
    return !hit || f < hit.f ? { f, kind, j, rad } : hit;
  }
  function openEncounter(j, ta) {
    bodyPos(j, ta);
    const rvx = ST.vx + B[j].a * B[j].omega * P.s, rvy = ST.vy - B[j].a * B[j].omega * P.c;
    enc[j] = { tIn: ta, EIn: energy(ST), vIn: Math.sqrt(ST.vx * ST.vx + ST.vy * ST.vy) * KMS,
      relIn: Math.sqrt(rvx * rvx + rvy * rvy) * KMS };
    inZone[j] = 1; zone = j;
    traj.events.push({ type: 'ringIn', body: B[j].id, t: ta });
  }
  function closeEncounter(j, ta) {
    const e = enc[j], b = B[j];
    bodyPos(j, ta);
    const rvx = ST.vx + b.a * b.omega * P.s, rvy = ST.vy - b.a * b.omega * P.c;
    e.tOut = ta; e.EOut = energy(ST); e.vOut = Math.sqrt(ST.vx * ST.vx + ST.vy * ST.vy) * KMS;
    e.relOut = Math.sqrt(rvx * rvx + rvy * rvy) * KMS;
    e.dE = e.EOut - e.EIn; e.dv = e.vOut - e.vIn;
    e.minD = minD[j]; e.minT = minT[j]; e.side = sideOf(j);
    traj.flybys.push({ body: b.id, tIn: e.tIn, tOut: ta, EIn: e.EIn, EOut: e.EOut, dE: e.dE, vIn: e.vIn, vOut: e.vOut, dv: e.dv,
      vinfIn: e.relIn, vinfOut: e.relOut, minDist: e.minD, minT: e.minT, side: e.side });
    traj.events.push({ type: 'ringOut', body: b.id, t: ta, dE: e.dE, dv: e.dv, side: e.side, minDist: e.minD, minT: e.minT });
    inZone[j] = 0; if (zone === j) zone = -1;
    // the one mid-course burn: on the rim of the assist body's sphere, once its work is measured
    if (j === assistIdx && burnLeft !== 0) {
      const sp = Math.sqrt(ST.vx * ST.vx + ST.vy * ST.vy), used = Math.abs(burnLeft) * KMS;
      ST.vx += burnLeft * ST.vx / sp; ST.vy += burnLeft * ST.vy / sp;
      tank -= used; traj.fuelUsed += used; burnLeft = 0; cf = 1;
      traj.corrections.push({ t: ta, k, dv: used });
      traj.events.push({ type: 'correction', t: ta, k, dv: used, body: b.id });
    }
    // G04: a complete Saturn flyby is judged the moment the probe is back outside its sphere
    if (j === targetIdx && R.goal === 'saturn') {
      const photo = minD[j] >= R.photo[0] && minD[j] <= R.photo[1];
      const extra = { closest: minD[j], closestT: minT[j], dE: e.dE, side: e.side };
      if (assistOK() && minD[j] <= R.passDist) decide(photo ? 'photo' : 'flyby', true, extra);
      else decide(assistOK() ? 'wide' : 'lost_energy', false, extra);
    }
  }
  function judgeHorizon() {
    const extra = { r: radius(ST), E: energy(ST), cross60: cross60T };
    const a = enc[assistIdx], s = targetIdx >= 0 ? enc[targetIdx] : null;
    const aOK = !!(a && a.dE != null && a.dE > ASSIST), sOK = !!(s && s.dE != null && s.dE > ASSIST);
    if (R.goal === 'line') decide(aOK ? 'short' : 'lost_energy', false, extra);
    else if (R.goal === 'saturn') {
      if (!aOK) decide('lost_energy', false, extra);
      else decide('wide', false, Object.assign(extra, { closest: minD[targetIdx] }));
    } else decide(!aOK ? 'lost_energy' : sOK ? 'no_escape' : 'no_double_assist', false, extra);
  }

  // ---- main loop ----
  for (;;) {
    store(i);
    if (outcome) break;
    if (t >= horizon - 1e-12) { judgeHorizon(); break; }         // only reachable on a degenerate horizon
    const stepEnd = t + DT_BASE, last = stepEnd >= horizon - 1e-12;
    ST.x = x; ST.y = y; ST.vx = vx; ST.vy = vy;
    H0.x = x; H0.y = y; H0.vx = vx; H0.vy = vy;
    let segT = t;                                                // the step is resumed from here after an event
    while (segT < stepEnd && !outcome) {
      const rem = stepEnd - segT;
      const n = Math.max(1, Math.ceil(rem / hMax(ST, segT) - 1e-9)), h = rem / n;
      let resume = null;                                         // an event that changed the state
      for (let s = 0; s < n && !outcome; s++) {
        const ts = segT + s * h, te = ts + h;
        SA.x = SB.x; SA.y = SB.y; SA.vx = SB.vx; SA.vy = SB.vy;      // state at ts − h
        SB.x = ST.x; SB.y = ST.y; SB.vx = ST.vx; SB.vy = ST.vy;      // state at ts
        rk4(ST, ts, h);
        tNow = te;
        let hit = null;
        for (let j = 0; j < nb; j++) {
          const b = B[j];
          bodyPos(j, te);
          const rx = ST.x - P.x, ry = ST.y - P.y, d = Math.sqrt(rx * rx + ry * ry);
          const dP = dB[j], dQ = dA[j];
          if (dP === dP && dQ === dQ && dP <= dQ && dP < d && d > b.r) {   // a closest approach lies within ±h
            refineMin(SA, ts - h, 2 * h, j);
            if (stopIdx === j && !outcome) {                              // planning preview: this is where it ends
              tNow = minT[j]; ST.x = minX[j]; ST.y = minY[j]; ST.vx = minVX[j]; ST.vy = minVY[j];
              traj.preview = { body: b.id, t: minT[j], d: minD[j], entered: inZone[j] === 1, miss: Math.max(0, minD[j] - b.soi) };
              decide('preview', false, { preview: true, reason: 'preview' });
              break;
            }
          }
          dA[j] = dP; dB[j] = d;
          if (d < minD[j]) setMin(j, d, te, ST);
          if (!inZone[j] && d < b.soi) hit = sooner(hit, 'in', j, b.soi, SB, ts, h);
          else if (inZone[j] && d >= b.soi) hit = sooner(hit, 'out', j, b.soi, SB, ts, h);
          if (d <= b.r) hit = sooner(hit, 'hit', j, b.r, SB, ts, h);  // a surface ends everything, and wins ties
        }
        if (outcome) break;
        const rB = radius(SB), rE = radius(ST);
        if (rE <= killR) hit = sooner(hit, 'hit', -1, killR, SB, ts, h);
        // outward crossings of the mission's radii: the relay line, then the escape distance
        let crossF = Infinity, crossKind = -1;
        for (let li = 0; li < 2; li++) {
          const line = li === 0 ? goalLine : escLine;
          if (line == null || (li === 0 ? crossLineT != null : cross60T != null)) continue;
          if (rB >= line || rE < line || ST.x * ST.vx + ST.y * ST.vy <= 0) continue;
          const f = zeroFrac(SB, ts, h, -1, line);
          if (f < crossF) { crossF = f; crossKind = li; }
        }
        // whichever comes first in this sub-step; a crossing that is not the verdict changes nothing
        if (crossKind >= 0 && (!hit || crossF <= hit.f)) {
          tNow = ts + crossF * h;
          adv(SB, ts, crossF * h, Q);
          if (crossKind === 0) {
            crossLineT = tNow;
            traj.line = { r: R.line, t: tNow, E: energy(Q) };
            traj.events.push({ type: 'cross', line: R.line, t: tNow, E: traj.line.E });
            if (assistOK()) { ST.x = Q.x; ST.y = Q.y; ST.vx = Q.vx; ST.vy = Q.vy; decide('relay', true, { E: traj.line.E, crossT: tNow }); }
          } else {
            cross60T = tNow;
        hold0 = stepEnd - tNow;                           // the hold is counted from the crossing itself
            traj.cross60 = { r: R.escapeR, t: tNow, E: energy(Q) };
            traj.events.push({ type: 'cross', line: R.escapeR, t: tNow, E: traj.cross60.E });
          }
          if (outcome) break;
        }
        if (hit) {
          const te2 = ts + hit.f * h;
          tNow = te2;
          adv(SB, ts, hit.f * h, ST);                               // the exact state on the rim / the surface
          if (hit.kind === 'in') openEncounter(hit.j, te2);
          else if (hit.kind === 'out') closeEncounter(hit.j, te2);
          else {
            const who = hit.j < 0 ? 'sun' : B[hit.j].id;
            traj.events.push({ type: 'crash', body: who, t: te2, x: ST.x, y: ST.y });
            decide(hit.j < 0 ? 'impact_sun' : 'impact_' + B[hit.j].en.slice(0, 1), false, { body: who });
          }
          if (!outcome) { resume = { t: te2, j: hit.j, rad: hit.rad }; }
          break;
        }
      }
      if (outcome) break;
      if (!resume) break;
      segT = resume.t;                                             // resume the base step at the event state
      dA.fill(NaN); dB.fill(NaN);                                  // (only here: the chain of distances runs on
      dB[resume.j] = resume.rad;                                   //  across base steps, or a closest approach that
    }                                                               //  falls between two of them is never seen)
    if (outcome) {
      // the end state is the last sample. A closest point found a sub-step before this step began
      // lies before the sample just stored: it replaces it, so time never runs backwards in the buffers
      x = ST.x; y = ST.y; vx = ST.vx; vy = ST.vy; t = outcome.t;
      if (outcome.t >= i * DT_BASE - 1e-15) i++;
      store(i); break;
    }
    x = ST.x; y = ST.y; vx = ST.vx; vy = ST.vy; t = stepEnd; tNow = t;
    if (last) {
      // judged at the limit itself: the state at the exact horizon, re-integrated from the step start
      adv(H0, stepEnd - DT_BASE, horizon - (stepEnd - DT_BASE), ST);
      x = ST.x; y = ST.y; vx = ST.vx; vy = ST.vy; t = horizon; tNow = horizon;
      traj.end = { t: horizon, x, y, vx, vy, r: radius(ST), E: energy(ST) };
      judgeHorizon();
      i++; store(i); break;
    }
    // An escape needs the work of both planets (a burn alone can buy the speed) and must hold:
    // beyond the escape distance, still moving out, energy positive, N days on end
    if (escLine != null && cross60T != null && !outcome && assistOK() && helped(targetIdx)) {
      const rr = Math.sqrt(x * x + y * y);
      if (rr >= escLine && x * vx + y * vy > 0 && 0.5 * (vx * vx + vy * vy) - gm / rr > 0) hold += hold0 > 0 ? hold0 : DT_BASE; else hold = 0;
      hold0 = 0;
      if (hold + 1e-12 >= R.holdDays * DAYS) {
        decide('escape', true, { E: energy(ST), crossT: cross60T, holdDays: R.holdDays });
        i++; store(i); break;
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
  traj.outcome = outcome;
  traj.flightYears = outcome.t;                          // the verdict, on the mission clock
  traj.missionYears = outcome.t;
  traj.shipYears = traj.flightYears;
  traj.fuelLeft = tank;
  traj.maxSpeedKms = Math.sqrt(maxV2) * KMS;
  for (let j = 0; j < nb; j++) { traj.minDist[B[j].id] = minD[j]; traj.minT[B[j].id] = minT[j]; }
  for (const f of traj.flybys) if (f.dv > 0) traj.gainKms += f.dv;
  let hsh = 2166136261 >>> 0;
  for (let k2 = 0; k2 < n; k2++) {
    hsh = Math.imul(hsh ^ (Math.round(X[k2] * 1e7) | 0), 16777619) >>> 0;
    hsh = Math.imul(hsh ^ (Math.round(VX[k2] * 1e7) | 0), 16777619) >>> 0;
    hsh = Math.imul(hsh ^ (Math.round(Y[k2] * 1e7) | 0), 16777619) >>> 0;
    hsh = Math.imul(hsh ^ (Math.round(VY[k2] * 1e7) | 0), 16777619) >>> 0;
  }
  traj.hash = hsh;
  return traj;
}

module.exports = { simulateRelay, relayRules, ASSIST };
