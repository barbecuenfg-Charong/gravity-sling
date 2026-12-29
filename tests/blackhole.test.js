'use strict';
/* Chapter 4: a hole where the Sun was, a door for a launch pad, and a clock of the probe's own.
 * Run after `node tools/solver.mjs` has written calibration.json:   npm test   (node --test) */
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const aim = require('../src/game/aim.js');
const { byId, starsFor } = require('../src/game/levels.js');
const { diagnose } = require('../src/game/diagnose.js');
const NONE = [];
const DAY = 1 / 365.25;
const fly = (level, dv, phi, day = 0) => GS.simulate(level, aim.planFromDv(GS.compileLevel(level), day * DAY, dv, phi, NONE));
const ref = id => starsFor(byId(id)).reference;
const text = d => (d ? d.title + ' / ' + d.lines.join(' / ') : '');

// A bare launch marker at radius a: no rings anywhere, an exact two-body lab round any star.
const lab = (a, star) => ({
  id: 'lab', bodies: [], launch: 'earth', fuel: 1e9, timeLimit: 60, objective: { type: 'escape' },
  custom: { earth: Object.assign({}, GS.CATALOG.earth, { a, soi: 0, mu: 0 }) }, star,
});
const circular = (level, a, mu) => GS.simulate(level, { t0: 0, speed: Math.sqrt(GS.GM_SUN * mu / a), angle: Math.PI / 2, corrections: NONE });

test('a star of another mass: Kepler III scales by the square root of it, and one solar mass changes nothing bit for bit', () => {
  const p = {};
  for (const [mu, years] of [[1, 8], [4, 4], [9, 8 / 3]]) {          // at 4 AU: T = 8 yr / sqrt(mu)
    const tr = circular(lab(4, { name: '洞', mu, r: 0.01 }), 4, mu), T = years * 1410;
    assert.equal(Number.isInteger(T), true, 'a whole number of steps, so the reading is exact');
    GS.sampleAt(tr, T, p);
    assert.ok(Math.hypot(p.x - tr.X[0], p.y - tr.Y[0]) < 1e-9, `mu=${mu}: closure error ${Math.hypot(p.x - tr.X[0], p.y - tr.Y[0])} AU after ${years} yr`);
    assert.ok(Math.abs(p.vx - tr.VX[0]) < 1e-9 && Math.abs(p.vy - tr.VY[0]) < 1e-9, 'velocity closes too');
    assert.equal(tr.outcome.type, 'bound');
  }
  const same = circular(lab(4, { name: '洞', mu: 1, r: 0.01 }), 4, 1), plain = circular(lab(4, undefined), 4, 1);
  assert.equal(same.hash, plain.hash, 'mu = 1 is the Sun: every old trajectory is untouched');
  assert.deepEqual(Array.from(same.X), Array.from(plain.X));
});

test('a wormhole mouth stands still and has no surface: a probe flies straight through it — unless the mouth is the goal', () => {
  const door = objective => ({
    id: 'door', bodies: ['earth', 'gate'], launch: 'earth', fuel: 1e9, timeLimit: 10, objective,
    custom: { gate: { name: '门', a: 2.0, r: 0.3, soi: 0.5, mu: 0, static: true, wormhole: true } },
  });
  const g = GS.compileLevel(door({ type: 'escape' })).byId.gate;
  assert.ok(g.omega === 0 && g.isStatic && g.wormhole, 'a door does not orbit');
  const later = {};
  GS.dmath.sincos(g.phase0 + g.omega * 3.7, later);
  assert.ok(Math.abs(g.a * later.c - 2) < 1e-12 && Math.abs(g.a * later.s) < 1e-12, 'and is where it was, years later');
  const shot = objective => GS.simulate(door(objective), { t0: 0, speed: 100 / GS.KMS, angle: 0, corrections: NONE });   // straight out from Earth, through the middle
  const through = shot({ type: 'escape' });
  assert.ok(through.minDist.gate < 0.01, `went through the disc (closest ${through.minDist.gate})`);
  assert.equal(through.outcome.type, 'escape');
  assert.equal(through.events.some(e => e.type === 'crash'), false, 'nothing to hit');
  const arrive = shot({ type: 'flyby', target: 'gate', maxDist: 0.5 });
  assert.equal(arrive.outcome.type, 'flyby');
  assert.equal(arrive.outcome.success, true);
  assert.equal(arrive.outcome.stop, true, 'through a door there is nothing left to film');
  assert.equal(arrive.events.filter(e => e.type === 'outcome').length, 1);
  assert.ok(arrive.minDist.gate > 0.3 && arrive.minDist.gate <= 0.5 + 1e-9, `stops at the mouth's ring: ${arrive.minDist.gate}`);
});

test('a hole that does not move only turns the probe: a dive keeps its orbital energy to the last bit and is the same on the way out', () => {
  const level = byId('4-3'), r = ref('4-3'), tr = fly(level, r.dv, r.phi), p = {};
  assert.equal(tr.outcome.success, true);
  const kEnd = Math.round((tr.outcome.t - tr.t0) / tr.dt);
  let worst = 0;                                      // relative drift: the orbit's own energy is about -13 AU²/yr²
  for (let k = 0; k <= kEnd; k++) worst = Math.max(worst, Math.abs(tr.ES[k] - tr.ES[0]) / Math.abs(tr.ES[0]));
  assert.ok(worst < 3e-7, `relative energy drift ${worst} along the dive (measured 9e-8): the hole gave nothing and took nothing`);
  assert.ok(Math.abs(tr.gainKms) < 0.01, `no speed was borrowed: ${tr.gainKms} km/s`);
  assert.ok(tr.peri && tr.peri.t < tr.outcome.t, 'the periapsis pass happened before the verdict');
  assert.ok(tr.peri.r > level.star.disk && tr.peri.r < 0.7, `deepest point ${tr.peri.r} AU`);
  assert.ok(tr.peri.turn > 90 && tr.peri.turn < 125, `the hole turned the probe ${tr.peri.turn} degrees`);
  const ev = tr.events.find(e => e.type === 'peri');
  assert.ok(ev && Math.abs(ev.t - tr.peri.t) < 1e-12 && Math.abs(ev.r - tr.peri.r) < 1e-12, 'the pass is an event the game can slow down for');
  // A pure two-body dive is mirror-symmetric about its periapsis: read it where the path crosses
  // 1.5 AU. The grid sample nearest the periapsis is up to half a step off it — a whole degree of
  // bearing down there — so the periapsis itself is fitted (r² is a parabola in time around it).
  const kp = tr.peri.i, rad = k => Math.hypot(tr.X[k], tr.Y[k]);
  const q0 = rad(kp - 1) ** 2, q1 = rad(kp) ** 2, q2 = rad(kp + 1) ** 2;
  const kpTrue = kp - 0.5 * (q2 - q0) / (q2 - 2 * q1 + q0);
  const h = tr.X[kp] * tr.VY[kp] - tr.Y[kp] * tr.VX[kp];       // angular momentum: how fast the bearing turns there
  const thetaP = Math.atan2(tr.Y[kp], tr.X[kp]) + (kpTrue - kp) * tr.dt * h / q1;
  let ka = -1, kb = -1;
  for (let k = kp; k > 0; k--) if (rad(k - 1) >= 1.5 && rad(k) < 1.5) { ka = k - 1 + (rad(k - 1) - 1.5) / (rad(k - 1) - rad(k)); break; }
  for (let k = kp; k < kEnd; k++) if (rad(k) < 1.5 && rad(k + 1) >= 1.5) { kb = k + (1.5 - rad(k)) / (rad(k + 1) - rad(k)); break; }
  assert.ok(ka > 0 && kb > ka, 'the dive crosses 1.5 AU going in and coming out');
  const bearing = k => { GS.sampleAt(tr, k, p); return Math.atan2(p.y, p.x); };
  const off = k => { const d = bearing(k) - thetaP; return Math.atan2(Math.sin(d), Math.cos(d)); };
  assert.ok(Math.abs(Math.abs(off(ka)) - Math.abs(off(kb))) < 1e-3, `the way out is the way in, mirrored (${(off(ka) * GS.DEG).toFixed(2)} against ${(off(kb) * GS.DEG).toFixed(2)} degrees from the periapsis)`);
  assert.ok(Math.abs((kpTrue - ka) - (kb - kpTrue)) * tr.dt < 5e-4, `and takes the same time each way (${((kpTrue - ka) * tr.dt).toFixed(4)} against ${((kb - kpTrue) * tr.dt).toFixed(4)} yr)`);
});

test('the clock on the probe runs slow near the hole — by the stated law, never ahead, and by little over a whole dive', () => {
  const level = byId('4-3'), L = GS.compileLevel(level), R = L.dilate.R, tr = fly(level, ref('4-3').dv, ref('4-3').phi);
  assert.equal(tr.PT.length, tr.n);
  assert.equal(tr.PT[0], 0);
  const law = r => (1 - R / r) ** 2;                  // the game's dramatised form of sqrt(1 - R/r)
  let slowest = Infinity;
  for (let k = 1; k < tr.n; k++) {
    const rate = (tr.PT[k] - tr.PT[k - 1]) / tr.dt;
    assert.ok(rate > 0 && rate <= 1 + 1e-12, `clock rate ${rate} at sample ${k}`);
    slowest = Math.min(slowest, rate);
  }
  assert.ok(Math.abs((tr.PT[1] - tr.PT[0]) / tr.dt - law(Math.hypot(tr.X[1], tr.Y[1]))) < 1e-9, 'at the mouth, 8 AU out, the law holds');   // the clock is worn where the step ends
  const kp = Math.round((tr.peri.t - tr.t0) / tr.dt), rp = Math.hypot(tr.X[kp], tr.Y[kp]);
  const lawHere = law(Math.hypot(tr.X[kp + 1], tr.Y[kp + 1]));
  assert.ok(Math.abs((tr.PT[kp + 1] - tr.PT[kp]) / tr.dt - lawHere) < 1e-9, `at the periapsis the clock ran at ${((tr.PT[kp + 1] - tr.PT[kp]) / tr.dt).toFixed(3)}, the law says ${lawHere.toFixed(3)}`);
  assert.ok(slowest < 0.6, `the clock ran at ${slowest.toFixed(3)} of its rate at the deepest point`);
  assert.equal(GS.sampleAt(tr, kp, {}).tau, tr.PT[kp], 'the readout is the clock itself');
  assert.ok(tr.shipYears < tr.flightYears && tr.flightYears - tr.shipYears > 0.1, `${tr.shipYears.toFixed(3)} ship years against ${tr.flightYears.toFixed(3)} mission years`);
  assert.ok(tr.shipYears > 0.8 * tr.flightYears, 'a fly-by is not the film: the whole dive loses months, not decades');
  const sun = fly(byId('1-1'), ref('1-1').dv, ref('1-1').phi);
  assert.equal(sun.PT, null);
  assert.equal(sun.shipYears, sun.flightYears, 'around the Sun there is one clock');
});

test('the disk is where a probe dies: a dive that is too slow is a crash into the accretion disk, a bare hole swallows at its horizon', () => {
  const level = byId('4-2'), L = GS.compileLevel(level);
  assert.equal(L.mu, 3);
  assert.equal(L.blackHole, true);
  assert.equal(L.dilate.R, 0.16);
  assert.equal(L.killR, 0.42);
  assert.equal(L.sun.name, '卡冈图雅');
  assert.ok(Math.abs(L.byId.miller.omega * Math.pow(0.54, 1.5) / Math.sqrt(3) - 2 * Math.PI) < 1e-12, 'Kepler III round a three-solar-mass hole');
  const burnt = fly(level, 4, 0);
  assert.equal(burnt.outcome.type, 'crash');
  assert.equal(burnt.outcome.success, false);
  assert.equal(burnt.outcome.body, 'sun');
  assert.equal(burnt.outcome.reason, 'disk');
  const k = burnt.n - 1;
  assert.ok(Math.abs(Math.hypot(burnt.X[k], burnt.Y[k]) - 0.42) < 1e-3, 'stopped at the disk\'s outer edge');
  const bare = {                                     // the same hole without its disk, and nothing else in the sky
    id: 'bare', bodies: [], launch: 'earth', fuel: 12, timeLimit: 6, objective: { type: 'escape' },
    custom: { earth: Object.assign({}, GS.CATALOG.earth, { a: 8, soi: 0, mu: 0, static: true }) },   // a mouth that stands still: the speed is all the probe has
    star: { name: '洞', en: 'Hole', mu: 3, r: 0.16, blackHole: true },
  };
  assert.equal(GS.compileLevel(bare).killR, 0.16, 'no disk: the shadow itself is the boundary');
  assert.equal(fly(bare, 4, 0).outcome.type, 'bound', '4 km/s only grazes a bare horizon: the disk is what kills that dive');
  const swallowed = fly(bare, 2, 0), j = swallowed.n - 1;
  assert.equal(swallowed.outcome.reason, 'horizon');
  assert.ok(Math.abs(Math.hypot(swallowed.X[j], swallowed.Y[j]) - 0.16) < 1e-3);
  const S = GS.compileLevel(byId('1-1'));
  assert.ok(S.mu === 1 && S.blackHole === false && S.dilate === null && S.killR === S.sunR, 'a Sun level has one mass, one clock and its corona');
});

test('4-3 is a one-knob level: along the line the wormhole fixes, only a dive that has swung round the hole reaches Edmunds', () => {
  const level = byId('4-3');
  assert.equal(level.aimDir, -25);
  assert.equal(level.window, null);
  const wins = [];
  for (let dv = 0.5; dv <= 14.0001; dv += 0.1) {
    const v = +dv.toFixed(2), tr = fly(level, v, level.aimDir);
    if (!tr.outcome.success) continue;
    assert.ok(tr.peri && tr.peri.t < tr.outcome.t, `${v} km/s reached Edmunds without swinging round the hole`);
    assert.equal(tr.outcome.stop, true, 'the arrival is the end of the footage');
    wins.push(v);
  }
  assert.ok(wins.length >= 12 && wins[0] <= 6.5 && wins[wins.length - 1] >= 7.7, 'measured window: 6.4 to 7.9 km/s, got ' + wins.join(','));
  for (let i = 1; i < wins.length; i++) assert.ok(Math.abs(wins[i] - wins[i - 1] - 0.1) < 1e-9, 'one contiguous window: ' + wins.join(','));
  // and it has to be that one line: pointed anywhere else, a probe could meet Edmunds on the way down
  let direct = 0;
  for (const phi of [20, 45, 80]) for (let dv = 6; dv <= 13.5; dv += 0.5) {
    const tr = fly(level, dv, phi);
    if (tr.outcome.success && !(tr.peri && tr.peri.t < tr.outcome.t)) direct++;
  }
  assert.ok(direct > 0, 'with a free direction some launches reach Edmunds without the swing — which is why the wormhole fixes it');
  // the cheapest winning dive clears the disk by a hair: three stars are earned at the edge of the disk
  const edge = fly(level, wins[0], level.aimDir);
  assert.ok(edge.peri.r - level.star.disk < 0.05, `deepest winning dive ${edge.peri.r} AU against the disk at ${level.star.disk}`);
  assert.equal(fly(level, +(wins[0] - 0.1).toFixed(2), level.aimDir).outcome.reason, 'disk');
});

test('4-2: along the exit line every speed from 5.8 to 7.0 km/s meets Miller on some day of the window; nothing slower survives, nothing faster gets near', () => {
  const level = byId('4-2'), [d0, d1] = level.window;
  const someDay = dv => { for (let day = d0; day <= d1; day++) if (fly(level, dv, 0, day).outcome.success) return day; return null; };
  for (const dv of [5.8, 6.2, 6.6, 7.0]) assert.ok(someDay(dv) != null, `${dv} km/s meets Miller on some day`);
  assert.equal(fly(level, 5.6, 0).outcome.reason, 'disk');
  assert.equal(someDay(7.4), null);
  const r = ref('4-2'), tr = fly(level, r.dv, r.phi, r.t0 / DAY), mouth = GS.compileLevel(level).launch, k = tr.n - 1;
  assert.deepEqual(tr.steps.map(s => s.type), ['flyby', 'return']);
  assert.ok(tr.steps[0].minD <= 0.15 && tr.steps[1].relKms <= 12, `skimmed it (${tr.steps[0].minD.toFixed(3)} AU) and came back slowly (${tr.steps[1].relKms.toFixed(1)} km/s)`);
  assert.ok(tr.peri && tr.peri.r > level.star.disk, 'clears the disk');
  assert.equal(tr.outcome.stop, true, 'back through the door: nothing left to film');
  assert.ok(Math.hypot(tr.X[k] - mouth.a, tr.Y[k]) <= 0.30 + 1e-9, `the same ellipse brought the probe home (${Math.hypot(tr.X[k] - mouth.a, tr.Y[k]).toFixed(3)} AU from the mouth)`);
});

test('around the hole the failure card says what went wrong and which knob to turn', () => {
  const l42 = byId('4-2'), l43 = byId('4-3'), l41 = byId('4-1');
  const disk = diagnose(l42, fly(l42, 4, 0));
  assert.ok(/冲进了卡冈图雅的吸积盘/.test(disk.title) && /拖大一点/.test(disk.lines[1]) && disk.lines.length === 2, text(disk));
  assert.ok(/吸积盘/.test(text(diagnose(l43, fly(l43, 5.5, l43.aimDir)))), 'the same card in 4-3');
  // 4-3 has one knob: the card says which way the hole got it wrong
  const short = diagnose(l43, fly(l43, 8.2, l43.aimDir));
  assert.ok(/拐得不够/.test(short.title) && /拖小一点/.test(short.lines[1]) && !/时间条|方向/.test(text(short)), text(short));
  assert.ok(/唯一的旋钮/.test(text(diagnose(l43, fly(l43, 9.0, l43.aimDir)))), 'a wide miss still names the one knob');
  // the other way round needs another place for the planet: with Edmunds 25 degrees round, 8.2 km/s is too deep
  const moved = Object.assign({}, l43, { phases: Object.assign({}, l43.phases, { edmunds: 25 }) });
  const over = diagnose(moved, fly(moved, 8.2, l43.aimDir));
  assert.ok(/拐过头/.test(over.title) && /拖大一点/.test(over.lines[1]), text(over));
  assert.equal(diagnose(moved, fly(moved, 8.6, l43.aimDir)), null, 'and there 8.6 km/s arrives');
  // 4-2 has the time bar: the dive is read by how deep it went
  const day = diagnose(l42, fly(l42, 6.4, 0));
  assert.ok(/深度正好/.test(day.title) && /时间条/.test(day.lines[1]), text(day));
  const shallow = diagnose(l42, fly(l42, 7.2, 0));
  assert.ok(/太浅/.test(shallow.title) && /拖小一点/.test(shallow.lines[1]), text(shallow));
  assert.ok(/撞上了米勒的星球/.test(diagnose(l42, fly(l42, 6.5, 0, 30)).title), 'the planet itself is in the way of its own ring');
  assert.ok(/旁边擦了过去/.test(diagnose(l42, fly(l42, 6.5, 0, 26)).title), 'a day off is a pass, not an arrival');
  // 4-1: the mouth is called a mouth, never a gravity ring
  const far = diagnose(l41, fly(l41, 10.5, 40)), late = diagnose(l41, fly(l41, 11.5, 10));
  assert.ok(/没有穿过虫洞口/.test(text(far)) && !/引力圈/.test(text(far)), text(far));
  assert.ok(/穿过虫洞口/.test(text(late)) && !/引力圈/.test(text(late)), text(late));
});
