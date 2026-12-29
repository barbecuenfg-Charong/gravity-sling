'use strict';
// Golden tests of the trajectory kernel. Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const aim = require('../src/game/aim.js');
const { KMS, GM_SUN, DEG } = GS;
const NONE = [];
const DAY = 1 / 365.25;

// A bare launch marker at radius a: no rings anywhere, so this is an exact Sun-only two-body lab.
const pad = a => ({
  id: 'pad' + a, bodies: [], launch: 'earth', fuel: 1e9, timeLimit: 60, objective: { type: 'escape' },
  custom: { earth: Object.assign({}, GS.CATALOG.earth, { a, soi: 0, mu: 0 }) },
});
function tangential(level, t0, vkms, offDeg = 0) {
  const b = GS.compileLevel(level).launch, th = b.phase0 + b.omega * t0;
  const ang = Math.atan2(Math.cos(th), -Math.sin(th)) + offDeg * DEG;
  return GS.simulate(level, { t0, speed: vkms / KMS, angle: ang, corrections: NONE });
}

test('deterministic sin/cos/atan2 agree with the platform libm to < 1e-15 / 1e-12', () => {
  let worst = 0, worstAt = 0;
  const out = { s: 0, c: 0 };
  for (let x = -40; x < 1400; x += 0.0137) {
    GS.dmath.sincos(x, out);
    const e = Math.max(Math.abs(out.s - Math.sin(x)), Math.abs(out.c - Math.cos(x)));
    if (e > worst) { worst = e; worstAt = x; }
  }
  assert.ok(worst < 1e-15, `sincos max error ${worst} at ${worstAt}`);
  let wa = 0;
  for (let i = -200; i <= 200; i += 3) for (let j = -200; j <= 200; j += 7) {
    wa = Math.max(wa, Math.abs(GS.dmath.datan2(i * 0.37, j * 0.53) - Math.atan2(i * 0.37, j * 0.53)));
  }
  assert.ok(wa < 1e-12, `atan2 max error ${wa}`);
  let wc = 0;
  for (let i = 0; i < 4000; i++) { const x = Math.pow(10, (i % 617) / 61.7 - 10) * (1 + (i % 97) / 97); wc = Math.max(wc, Math.abs(GS.dmath.dcbrt(x) / Math.cbrt(x) - 1)); }
  assert.ok(wc < 1e-15, `cbrt max relative error ${wc}`);
});

test('a plan reaches the integrator as a velocity vector: nothing libm-dependent sits between the drag and the launch', () => {
  // Math.sin/cos/atan2/cbrt differ in the last bit between V8 builds; one such bit in a launch
  // direction is amplified by a slingshot into different trajectories in Chrome and in Node
  for (const [id, day, dv, phi] of [['1-1', 0, 5, 0], ['1-2', 40, 9.5, -2.5], ['2-2', 0, 9.2, 7.5], ['3-2', 200, 2.5, 0]]) {
    const level = require('../src/game/levels.js').byId(id), L = GS.compileLevel(level);
    const plan = aim.planFromDv(L, day * DAY, dv, phi, NONE), tr = GS.simulate(level, plan);
    assert.equal(tr.ok, true, id + ' invalid: ' + tr.invalid);
    assert.ok(tr.VX[0] === plan.vx && tr.VY[0] === plan.vy, id + ': the first sample must be the planned velocity, bit for bit');
    const out = { s: 0, c: 0 };
    GS.dmath.sincos(plan.angle, out);
    assert.ok(Math.abs(plan.speed * out.c - plan.vx) < 1e-12 && Math.abs(plan.speed * out.s - plan.vy) < 1e-12, id + ': speed and angle describe the same launch');
  }
});

test('Kepler III: a closed orbit returns to its start after one analytic period', () => {
  const p = {};
  for (const f of [1.0, 0.9, 1.3]) {
    const lvl = pad(1), v = f * Math.sqrt(GM_SUN) * KMS;      // circular speed at 1 AU is 2*pi AU/yr
    const tr = tangential(lvl, 0, v);
    const a = 1 / (2 - f * f), T = Math.pow(a, 1.5);
    GS.sampleAt(tr, T / tr.dt, p);
    const err = Math.hypot(p.x - tr.X[0], p.y - tr.Y[0]);
    // f = 1 lands on a grid point (1 yr = 1410 steps): a pure integrator check. The others are read
    // through linear interpolation, which limits the reading to a few 1e-6 AU.
    assert.ok(err < (f === 1.0 ? 1e-9 : 5e-6), `v=${f} v0: closure error ${err} AU`);
    assert.ok(Math.abs(p.vx - tr.VX[0]) < (f === 1.0 ? 1e-9 : 3e-5) && Math.abs(p.vy - tr.VY[0]) < (f === 1.0 ? 1e-9 : 3e-5), 'velocity closes too');
    assert.equal(tr.outcome.type, 'bound');
  }
});

test('energy drift of a pure two-body orbit stays below 1e-6 per revolution (inner and outer orbits)', () => {
  for (const [a, f] of [[1, 1.0], [1, 0.7], [1, 1.3], [0.15, 1.0], [0.25, 0.8], [4, 1.0]]) {
    const lvl = pad(a), v0 = Math.sqrt(GM_SUN / a) * KMS;
    const tr = tangential(lvl, 0, f * v0);
    const T = Math.pow(a / (2 - f * f), 1.5);
    const kMax = Math.min(tr.n - 1, Math.round(T / tr.dt));
    const drift = Math.abs((tr.ES[kMax] - tr.ES[0]) / tr.ES[0]);
    assert.ok(drift < 1e-6, `a=${a} f=${f}: drift ${drift} (${kMax} samples)`);
  }
});

test('samples sit on the uniform fixed time grid and the kernel is bit-deterministic', () => {
  const lvl = { id: 'det', bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel: 12, timeLimit: 12, objective: { type: 'escape' }, corrections: 1 };
  const L = GS.compileLevel(lvl);
  const plan = aim.planFromDv(L, 0.37, 9.2, 14, [{ i: 1500, dvx: 0.05, dvy: -0.03 }]);
  const a = GS.simulate(lvl, plan), b = GS.simulate(lvl, plan);
  assert.ok(a.ok);
  assert.equal(a.hash, b.hash);
  assert.deepEqual(Array.from(a.X), Array.from(b.X));
  assert.deepEqual(Array.from(a.VY), Array.from(b.VY));
  for (let k = 0; k < a.n; k++) assert.ok(Math.abs(a.t0 + k * a.dt - (plan.t0 + k * GS.DT_BASE)) < 1e-12);
  assert.equal(a.corrections.length, 1);
  assert.ok(Math.abs(a.corrections[0].dv - Math.hypot(0.05, 0.03) * KMS) < 1e-9);
});

test('swept contact tests never tunnel, at any speed', () => {
  assert.ok(Math.abs(GS.contactFrac(-1, 0, 1, 0, 0.1) - 0.45) < 1e-12, 'straight through the centre');
  assert.equal(GS.contactFrac(-1, 0.3, 1, 0.3, 0.1), -1, 'clean miss');
  assert.equal(GS.contactFrac(0.05, 0, 1, 0, 0.1), 0, 'already inside');
  assert.equal(GS.contactFrac(1, 0, 2, 0, 0.1), -1, 'moving away');
  // seen from a body that is about to be hit: relative motion from -0.3 to +0.05 AU, R = 0.05
  assert.ok(Math.abs(GS.contactFrac(-0.3, 0, 0.05, 0, 0.05) - 5 / 7) < 1e-12, 'contact at first touch');
  // Earth sits at (1 AU, 0); put the target on the +x axis and fire at where it will be. The tiny
  // radii make one sub-step far longer than the target: only the swept test can see the contact.
  for (const [target, vkms, r] of [['jupiter', 200, 0.32], ['jupiter', 2000, 0.0005], ['mars', 2000, 0.0005]]) {
    const level = {
      id: 'tun', bodies: [target], launch: 'earth', fuel: 1e9, timeLimit: 5, objective: { type: 'escape' },
      phases: { jupiter: 0, mars: 0 }, custom: { [target]: Object.assign({}, GS.CATALOG[target], { r }) },
    };
    const b = GS.compileLevel(level).byId[target];
    const spd = vkms / KMS;
    const T = (b.a - 1) / spd;                               // flight time to the target's orbit
    const th = b.omega * T;                                  // how far the target travels meanwhile
    const tr = GS.simulate(level, { t0: 0, speed: spd, angle: Math.atan2(b.a * Math.sin(th), b.a * Math.cos(th) - 1), corrections: NONE });
    assert.equal(tr.outcome.type, 'crash', `${target} r=${r} at ${vkms} km/s (closest ${tr.minDist[target]})`);
    assert.equal(tr.outcome.body, target);
    const k = tr.n - 1, ph = b.phase0 + b.omega * tr.outcome.t;
    assert.ok(Math.abs(Math.hypot(tr.X[k] - b.a * Math.cos(ph), tr.Y[k] - b.a * Math.sin(ph)) - r) < 1e-6, 'last sample lies on the surface');
  }
  const corona = pad(1);
  corona.sunR = 0.002;
  const sun = GS.simulate(corona, { t0: 0, speed: 400 / KMS, angle: Math.PI, corrections: NONE });
  assert.equal(sun.outcome.type, 'crash');
  assert.equal(sun.outcome.reason, 'corona');
  assert.ok(Math.hypot(sun.X[sun.n - 1], sun.Y[sun.n - 1]) < 0.0021, 'stopped at the corona boundary');
});

test('gravity assist is real momentum transfer: trailing pass gains, leading pass loses, planet-frame speed is kept', () => {
  // One flight at t0 = 0 tells when (t*) and where (P*) the path crosses the target's orbit. The
  // path only rotates with the launch time, so the launch time that puts the target exactly there
  // is closed-form; a small extra shift slides it along its track and picks the side we pass on.
  function flyby(targetId, over, dv, phi, outward, offset) {
    const level = {
      id: 'ledger', bodies: [targetId], launch: 'earth', fuel: 11, timeLimit: 14, objective: { type: 'escape' },
      phases: { [targetId]: 0 }, custom: { [targetId]: Object.assign({}, GS.CATALOG[targetId], over) },
    };
    const L = GS.compileLevel(level), T = L.byId[targetId], E = L.launch;
    const p0 = GS.simulate(level, aim.planFromDv(L, 0, dv, phi));
    let kStar = 0, bestD = Infinity;
    for (let k = 0; k < p0.n; k++) {
      const dr = Math.abs(Math.hypot(p0.X[k], p0.Y[k]) - T.a);
      const going = p0.X[k] * p0.VX[k] + p0.Y[k] * p0.VY[k];
      if (dr < bestD && (outward ? going > 0 : going < 0)) { bestD = dr; kStar = k; }
    }
    assert.ok(bestD < 1e-3, 'path crosses the orbit');
    const ang = Math.atan2(p0.Y[kStar], p0.X[kStar]);
    const SYN = 2 * Math.PI / Math.abs(T.omega - E.omega);      // geometry repeats every synodic period
    let t0 = (ang - T.omega * (p0.t0 + kStar * p0.dt)) / (T.omega - E.omega);
    t0 = ((t0 % SYN) + SYN) % SYN;
    const tr = GS.simulate(level, aim.planFromDv(L, t0 + offset / (T.a * (E.omega - T.omega)), dv, phi));
    assert.equal(tr.flybys.length, 1, 'exactly one flyby');
    return tr.flybys[0];
  }
  // Outbound from Earth the probe is slower than Jupiter: Jupiter overtakes it, so it is always
  // passed on the trailing side. Ring at half the Hill sphere keeps solar tides out of the ledger.
  const jup = flyby('jupiter', { soi: 0.6, mu: 1.2, r: 0.05 }, 9.8, 25, true, -0.65);
  assert.equal(jup.side, 'behind');
  assert.ok(jup.dv > 2, 'trailing pass gains ' + jup.dv + ' km/s');
  assert.ok(jup.turn > 60 && jup.turn < 150, 'turn ' + jup.turn);
  const keep = Math.abs(jup.vinfOut - jup.vinfIn) / jup.vinfIn;
  assert.ok(keep < 0.015, 'planet-frame speed kept through the flyby (change ' + (keep * 100).toFixed(3) + '%)');
  assert.equal(Math.sign(jup.dE), Math.sign(jup.dv), 'energy ledger and speed change agree');
  // Inbound the probe is faster than Venus, overtakes it, and a pass in front is a brake.
  const ven = flyby('venus', { soi: 0.04, mu: 0.02, r: 0.004 }, 3.2, 170, false, 0.021);
  assert.equal(ven.side, 'ahead');
  assert.ok(ven.dv < -0.5, 'leading pass loses ' + ven.dv + ' km/s');
  assert.equal(Math.sign(ven.dE), Math.sign(ven.dv), 'energy ledger and speed change agree');
});

test('the prediction is the flight: preview (no coda) is a bit-exact prefix of the full trajectory', () => {
  const lvl = { id: 'pv', bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel: 10.2, timeLimit: 14, objective: { type: 'escape' } };
  const plan = aim.planFromDv(GS.compileLevel(lvl), 120 * DAY, 9.2, 20);
  const full = GS.simulate(lvl, plan), prev = GS.simulate(lvl, plan, { coda: 0 });
  assert.ok(full.ok && prev.ok);
  assert.ok(full.n >= prev.n);
  for (let k = 0; k < prev.n; k++) {
    assert.equal(full.X[k], prev.X[k]); assert.equal(full.VY[k], prev.VY[k]);
  }
  assert.equal(full.outcome.type, prev.outcome.type);
  assert.ok(Math.abs(full.outcome.t - prev.outcome.t) < 1e-9);
});

test('a correction only changes the leg after the burn, is charged to fuel and is clamped to what is left', () => {
  const mk = () => ({ id: 'c', bodies: ['mars', 'jupiter'], launch: 'earth', fuel: 9.0, timeLimit: 14, objective: { type: 'escape' }, corrections: 1 });
  const L = GS.compileLevel(mk());
  const plan0 = aim.planFromDv(L, 0, 8.0, 20);
  const base = GS.simulate(mk(), plan0);
  assert.ok(base.ok && base.n > 2000, `baseline lasts ${base.n} samples`);
  const i = 900, big = 0.6;                                   // 2.84 km/s: more than the 1.0 km/s left
  const c = GS.simulate(mk(), aim.planFromDv(L, 0, 8.0, 20, [{ i, dvx: big, dvy: 0 }]));
  assert.equal(c.corrections.length, 1);
  assert.ok(Math.abs(c.corrections[0].dv - (9.0 - 8.0)) < 1e-9, 'burn clipped to the remaining fuel');
  assert.ok(Math.abs(c.fuelLeft) < 1e-9, 'fuel exhausted by the clamped burn');
  for (let k = 0; k <= i; k++) assert.equal(c.X[k], base.X[k]);
  assert.notEqual(c.X[Math.min(i + 50, c.n - 1)], base.X[Math.min(i + 50, base.n - 1)]);
  const two = GS.simulate(mk(), aim.planFromDv(L, 0, 8.0, 20, [{ i, dvx: 0, dvy: 0 }, { i: i + 1, dvx: 0, dvy: 0 }]));
  assert.equal(two.ok, false);
  assert.equal(two.invalid, 'corrections');
});

test('closed-form benchmarks: Hohmann transfers and the elastic-collision sling of the design docs', () => {
  const hj = GS.hohmann(1, 5.2026);
  assert.ok(Math.abs(hj.dv1 * KMS - 8.79) < 0.03, `Earth->Jupiter dv1 ${(hj.dv1 * KMS).toFixed(2)}`);
  assert.ok(Math.abs(hj.time - 2.73) < 0.01);
  assert.ok(Math.abs(GS.hohmann(1, 1.52368).dv1 * KMS - 2.94) < 0.02, 'Earth->Mars dv1');
  const cb = GS.collisionBenchmark();
  assert.ok(Math.abs(cb.burn - 6 / Math.sqrt(21)) < 1e-12);
  assert.ok(Math.abs(cb.vOut - 0.598) < 5e-4, `v' = ${cb.vOut}`);
  assert.ok(cb.escapes && cb.vOut > cb.vEscape);
  assert.ok(Math.abs(cb.energyRatio - 5 / 7) < 1e-12);
  assert.ok(Math.abs(cb.saved - 2 / 7) < 1e-12);
});
