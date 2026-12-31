'use strict';
/* Levels: every level must be completable, and what the game ships next to them (star thresholds,
 * reference solution, pre-set plans, auto-pause checkpoints) must agree with the kernel.
 * Run after `node tools/solver.mjs` has written calibration.json:   npm test   (node --test) */
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const aim = require('../src/game/aim.js');
const { LEVELS, byId, starsFor, starsForFuel, threeStarBar, calibration } = require('../src/game/levels.js');
const { diagnose } = require('../src/game/diagnose.js');
const save = require('../src/game/save.js');

const fly = (level, ref) => GS.simulate(level, aim.planFromDv(GS.compileLevel(level), ref.t0, ref.dv, ref.phi, ref.corrections || []));
const travelled = (tr, k) => { let acc = 0; for (let j = 1; j <= k; j++) acc += Math.hypot(tr.X[j] - tr.X[j - 1], tr.Y[j] - tr.Y[j - 1]); return acc; };

const CLASSIC = LEVELS.filter(l => !l.sandbox && !l.model && !l.track);          // original 10 classic levels; relay & China tracks have their own tests

test('campaign order: relay (5), China track (3), ten classic levels and a sandbox; ids unique', () => {
  assert.equal(LEVELS.length, 19);
  assert.equal(new Set(LEVELS.map(l => l.id)).size, 19);
  assert.deepEqual(LEVELS.map(l => l.id), ['G01', 'G02', 'G03', 'G04', 'G05', 'Z01', 'Z02', 'Z03', '1-1', '1-2', '1-3', '2-1', '2-2', '3-1', '3-2', '4-1', '4-2', '4-3', 'S-1']);
  assert.deepEqual(LEVELS.filter(l => !l.sandbox).map(l => l.chapter), [0, 0, 0, 0, 0, 'C', 'C', 'C', 1, 1, 1, 2, 2, 3, 3, 4, 4, 4], 'relay, China track, then four classic chapters');
  assert.ok(LEVELS.filter(l => !l.sandbox).every(l => l.brief && l.teach.length >= 2 && l.hint && l.objectiveText && (l.model === 'relay' || l.winText) && l.fact), 'every level carries its briefing and knowledge card');
  // chapter 4 is a homage: the names are the film's, the numbers are the game's own (and say so)
  for (const l of LEVELS.filter(l => l.chapter === 4)) assert.ok(l.probe === '永恒号' && /星际穿越/.test(l.fact.text), l.id + ': the card names the film the chapter borrows from');
});

for (const level of CLASSIC) {
  test(`${level.id} ${level.name}: the shipped reference solution succeeds and is not diagnosed as a failure`, () => {
    const cal = starsFor(level);
    assert.ok(cal, 'no calibration for ' + level.id);
    assert.deepEqual(Object.keys(cal).sort(), ['corrections', 'fixedTimeBasin', 'flightYears', 'medianFuel', 'par', 'q25Fuel', 'reachable', 'reference', 'three', 'two', 'typical']);
    assert.ok(cal.typical, 'a typical solution exists');
    const tt = fly(level, cal.typical);
    assert.equal(tt.outcome.success, true, 'the typical solution succeeds');
    assert.ok(tt.fuelUsed >= cal.par - 0.1 - 1e-9, `typical uses ${tt.fuelUsed}, never below par ${cal.par}`);   // par is rounded up to 0.1
    const tr = fly(level, cal.reference);
    assert.equal(tr.ok, true, 'reference plan is invalid: ' + tr.invalid);
    assert.equal(tr.outcome.success, true, 'reference does not succeed: ' + JSON.stringify(tr.outcome));
    assert.equal(diagnose(level, tr), null, 'a success must not be diagnosed as a failure');
    assert.ok(tr.flightYears <= level.timeLimit, 'inside the time limit');
    // the event list carries exactly one verdict, under its own tag, and raises the step the game
    // calls out (the "采样完成" call-out never fired: the record's own type overwrote the tag)
    assert.equal(tr.events.filter(e => e.type === 'outcome').length, 1, 'exactly one verdict event');
    if (level.objective.type === 'flyby') assert.ok(tr.events.some(e => e.type === 'event' && e.target === level.objective.target), 'the sampling event is raised for the interface');
  });

  test(`${level.id}: star thresholds are sane and the reference earns three stars`, () => {
    const cal = starsFor(level), tr = fly(level, cal.reference);
    assert.ok(cal.par > 0 && cal.par <= level.fuel, `par ${cal.par} within the ${level.fuel} km/s budget`);
    assert.ok(cal.two >= cal.par && cal.two <= level.fuel, `two-star bar ${cal.two} between par and the budget`);
    // ★★★ = inside the cheapest quarter of the success family, so the bar sits between par and the
    // median bar ("par plus a little" was a third of a pixel wide in the first level)
    assert.ok(cal.three >= cal.par && cal.three <= cal.two, `three-star bar ${cal.three} between par ${cal.par} and the two-star bar ${cal.two}`);
    assert.ok(tr.fuelUsed <= cal.three, `reference uses ${tr.fuelUsed}, three stars ask for ${cal.three}`);
    assert.ok(cal.reachable > 0 || level.autoPause, 'launch-only basin measured (or the level is flown by burn)');
  });

  test(`${level.id}: a half-strength prograde burn from the same day does not succeed`, () => {
    const cal = starsFor(level), tr = fly(level, { t0: cal.reference.t0, dv: +(cal.par * 0.5).toFixed(3), phi: 0 });
    assert.equal(tr.ok, true);
    assert.equal(tr.outcome.success, false, 'an obviously weaker plan must not complete the mission');
  });

  test(`${level.id}: a failure always gets a one-sentence diagnosis with a next step`, () => {
    const cal = starsFor(level), tr = fly(level, { t0: cal.reference.t0, dv: +(cal.par * 0.5).toFixed(3), phi: 180 });
    if (tr.outcome.success) return;                         // (not expected anywhere)
    const d = diagnose(level, tr);
    assert.ok(d && d.title.length > 3 && d.lines.length >= 1 && d.lines.length <= 2, 'diagnosis present: ' + JSON.stringify(d));
  });
}

test('pre-set levels (2-1, 2-2): the plan as issued needs the burn, and one burn completes it', () => {
  for (const id of ['2-1', '2-2']) {
    const level = byId(id), cal = starsFor(level), ref = cal.reference;
    assert.ok(level.preset && level.window === null, id + ': shaped as a pre-set level with a fixed launch day');
    assert.equal(level.preview === 'full', id === '2-2', id + ': only 2-1 hides the end of the prediction');
    const issued = fly(level, { t0: 0, dv: level.preset.dv, phi: level.preset.phi });
    assert.equal(issued.ok, true);
    assert.equal(issued.outcome.success, false, id + ': the issued plan must not already succeed');
    assert.equal(ref.dv, level.preset.dv);
    assert.equal(ref.phi, level.preset.phi);
    assert.equal(ref.t0, 0);
    assert.equal(ref.corrections.length, 1, id + ': one burn completes it');
    const burn = ref.corrections[0];
    assert.ok(burn.i > 50 && burn.i < issued.n - 100, 'the burn happens mid-flight');
    assert.ok(issued.fuelLeft >= 0.5, id + ': tank left for the burn');
    if (level.autoPause) {                              // 2-1 pauses the game exactly where the burn belongs
      assert.equal(level.autoPause.mode, 'range');
      let k = 1;
      while (k < issued.n - 1 && travelled(issued, k) < level.autoPause.au) k++;
      assert.equal(burn.i, k, id + ': the burn is at the sample the game pauses at');
    }
    const fixed = fly(level, ref);
    assert.equal(fixed.outcome.success, true);
  }
});

test('2-2 is a real grand tour: both giants are passed within four years of launch', () => {
  const level = byId('2-2'), tr = fly(level, starsFor(level).reference);
  const passed = tr.flybys.filter(f => ['jupiter', 'saturn'].includes(f.body)).map(f => f.body);
  assert.ok(passed.includes('jupiter') && passed.includes('saturn'), 'passed: ' + passed);
  for (const f of tr.flybys) assert.ok(f.tIn - tr.t0 < 4, 'no 20-year random walks: ' + f.body + ' at ' + f.tIn);
  assert.equal(tr.outcome.type, 'escape');
});

test('3-1 is a capture that does not crash and holds a closed orbit', () => {
  const level = byId('3-1'), tr = fly(level, starsFor(level).reference);
  assert.equal(tr.outcome.type, 'capture');
  assert.equal(tr.outcome.body, 'mars');
  assert.equal(byId('3-1').autoPause.mode, 'periapsis');
});

test('3-1 is about the brake alone: the plan is issued and locked, and the brake band along the brake arrow is wide', () => {
  const level = byId('3-1');
  assert.ok(level.preset && level.lockAim && level.window === null, 'an issued, locked plan on a fixed day');
  const cal = starsFor(level), ref = cal.reference;
  const base = fly(level, { t0: ref.t0, dv: ref.dv, phi: ref.phi }), mars = GS.compileLevel(level).byId.mars;
  assert.equal(base.outcome.success, false, 'the plan as issued only flies past');
  assert.ok(base.minDist.mars < 2.5 * mars.r, 'issued plan passes close enough to be catchable: ' + base.minDist.mars.toFixed(4));
  const k = ref.corrections[0].i, th = mars.phase0 + mars.omega * (base.t0 + k * base.dt);
  const rvx = base.VX[k] + mars.a * mars.omega * Math.sin(th), rvy = base.VY[k] - mars.a * mars.omega * Math.cos(th);
  // a brake of `kms` at `off` degrees from exactly retrograde, as the player drags it
  const brake = (kms, off = 0) => {
    const c = Math.cos(off * GS.DEG), s = Math.sin(off * GS.DEG), f = kms / GS.KMS / Math.hypot(rvx, rvy);
    return fly(level, { t0: ref.t0, dv: ref.dv, phi: ref.phi, corrections: [{ i: k, dvx: -rvx * c * f + rvy * s * f, dvy: -rvx * s * f - rvy * c * f }] });
  };
  // The verdicts used to be evaluated with the planets one sample behind, which bent the osculating
  // periapsis of a close moon orbit below the surface: a real capture read "timeout" instead.
  // Measured band along the brake arrow: 0.80-1.75 km/s green, a crash zone on either side.
  for (const kms of [0.8, 0.9, 1.1, 1.3, 1.5, 1.7]) {
    const tr = brake(kms);
    assert.equal(tr.outcome.type, 'capture', `${kms} km/s retrograde at the periapsis must capture, got ${tr.outcome.type}`);
    assert.ok(tr.flightYears < 1.5, `${kms}: declared after about one revolution (${tr.flightYears.toFixed(2)} yr)`);
  }
  // 1.80 and 1.85 used to be scored "capture, no crash" while the departure footage showed the probe
  // settling on the surface: the moon orbit dips into Mars a few days after the verdict
  for (const kms of [1.8, 1.85]) {
    const tr = brake(kms);
    assert.equal(tr.outcome.type, 'crash', `${kms} km/s: a moon orbit that meets the surface is a crash`);
    assert.equal(tr.outcome.success, false);
    assert.equal(tr.events.filter(e => e.type === 'outcome').length, 1, 'one verdict, not a capture and then a crash');
  }
  for (const off of [-30, -20, -10, 10, 20, 30]) assert.equal(brake(1.2, off).outcome.type, 'capture', `1.2 km/s at ${off} degrees off the arrow must still capture`);
  // The arrow must point against the velocity RELATIVE to Mars. Against the Sun-frame velocity it is
  // 107 degrees off at this periapsis (the planet carries the probe along) and nothing captures:
  // the arrow was first drawn that way, and following it could never win the level.
  const hv = Math.hypot(base.VX[k], base.VY[k]), g = 1.2 / GS.KMS / hv;
  assert.notEqual(fly(level, { t0: ref.t0, dv: ref.dv, phi: ref.phi, corrections: [{ i: k, dvx: -base.VX[k] * g, dvy: -base.VY[k] * g }] }).outcome.type, 'capture', 'a brake is not "slower around the Sun"');
  assert.equal(brake(0.4).outcome.success, false, 'a tap of the engine is not a capture');
  assert.equal(brake(2.1).outcome.type, 'crash', 'over-braking drops the orbit into the planet');
});

test('failure diagnosis: a level-local body gets its on-screen name, a bent-but-bound flight still gets a next step, and an issued launch is advised about the burn', () => {
  // 3-2: the asteroid is defined by the level; its failures used to print the id "itokawa"
  const l32 = byId('3-2'), miss = fly(l32, { t0: 0, dv: 2, phi: 0 });
  assert.equal(miss.outcome.success, false);
  const d32 = diagnose(l32, miss);
  assert.ok(!/itokawa/.test(JSON.stringify(d32)) && /小行星/.test(d32.lines.join('')), JSON.stringify(d32));
  assert.equal(diagnose(l32, fly(l32, { t0: 0, dv: 2.2, phi: 0 })).lines.join('').includes('itokawa'), false);
  // 1-2: a full-budget launch meets Jupiter, is bound on an ellipse longer than the time limit
  // ("timeout"): the card used to stop at "mission timed out" with nothing to do about it
  const l12 = byId('1-2'), slow = fly(l12, { t0: 20 * GS.DAYS, dv: l12.fuel, phi: -21.2 });
  assert.equal(slow.outcome.type, 'timeout');
  const d12 = diagnose(l12, slow);
  assert.ok(/木星/.test(d12.title) && d12.lines.length === 2, JSON.stringify(d12));
  // 2-1: the launch is issued, so after a wrong burn the advice must be about the burn
  const l21 = byId('2-1'), k = 1 / GS.KMS;
  const bad = fly(l21, { t0: 0, dv: l21.preset.dv, phi: l21.preset.phi, corrections: [{ i: 497, dvx: k, dvy: 0 }] });
  assert.equal(bad.outcome.success, false);
  const d21 = diagnose(l21, bad), text = d21.lines.join(' / ');
  assert.ok(/修正/.test(text) && !/出发速度/.test(text), JSON.stringify(d21));
  // 1-2: passed in front of Jupiter, dragged back and dropped into the Sun. The launch was fine:
  // the card used to say "the launch was too slow, drag further"
  const l12b = byId('1-2'), burnt = fly(l12b, { t0: 140 * GS.DAYS, dv: 9.4, phi: 0 });
  assert.equal(burnt.outcome.type, 'crash');
  const db = diagnose(l12b, burnt), tb = db.lines.join(' / ');
  assert.ok(/拖慢/.test(db.title) && /前方穿过/.test(tb) && !/出发速度太慢/.test(tb), JSON.stringify(db));
});

test('save code round-trips (export / import) and rejects garbage', () => {
  const d = save.blank();
  save.record(d, '1-1', { success: true, stars: 3, fuelUsed: 12.6, probe: '先驱者 10 号' });
  d.cards.push('1-1'); d.seenBrief.push('1-1', '1-2'); d.settings.sound = false;
  const back = save.decode(save.encode(d));
  assert.deepEqual(JSON.parse(JSON.stringify(back)), JSON.parse(JSON.stringify(d)));
  assert.throws(() => save.decode('这不是存档码'));
  assert.throws(() => save.decode(save.encode({ version: 99, progress: {} })), /版本/);
  const p = save.record(d, '1-1', { success: true, stars: 1, fuelUsed: 15, probe: 'x' });
  assert.equal(p.stars, 3, 'stars never go down');
  assert.equal(p.bestFuel, 12.6, 'best fuel is kept');
  assert.equal(p.tries, 2);
});

test('a save that went through a reload never turns a failed mission into a best fuel of 0', () => {
  let d = save.blank();
  save.record(d, '1-1', { success: false, stars: 0, fuelUsed: 20 });
  d = save.normalize(JSON.parse(JSON.stringify(d)));             // what the next start makes of the file
  assert.equal(d.progress['1-1'].bestFuel, undefined, 'nothing is "best" before a success');
  assert.equal(save.record(d, '1-1', { success: true, stars: 2, fuelUsed: 15 }).bestFuel, 15);
  // a file written by the old version (Infinity, which JSON keeps as null) heals the same way
  const old = save.normalize({ version: save.VERSION, progress: { '1-1': { stars: 0, bestFuel: null, tries: 3 }, '1-2': { stars: 2, bestFuel: 0, tries: 4 } } });
  assert.equal(save.record(old, '1-1', { success: true, stars: 1, fuelUsed: 16 }).bestFuel, 16);
  assert.equal(save.record(old, '1-2', { success: true, stars: 1, fuelUsed: 9.5 }).bestFuel, 9.5);
});

test('a broken save code is put into shape or rejected: never installed half-made', () => {
  const code = o => save.encode(o);
  const d = save.decode(code({ version: save.VERSION, progress: { '1-1': {}, '1-2': null, 'x': { stars: 9, tries: 'a', bestFuel: -3, probe: 7 } } }));
  assert.deepEqual(d.settings, { sound: true, reducedMotion: false }, 'settings are always whole');
  assert.deepEqual(d.cards, []); assert.deepEqual(d.seenBrief, []);
  assert.deepEqual(d.progress['1-1'], { stars: 0, tries: 0 });
  assert.equal(d.progress['1-2'], undefined);
  assert.deepEqual(d.progress.x, { stars: 3, tries: 0 });
  assert.throws(() => save.decode(code({ version: save.VERSION, progress: 'nope', settings: [], cards: 'x' })), /版本|损坏/, 'no progress table at all is not a save');
  assert.throws(() => save.decode('not a code'), /存档码/);
  assert.throws(() => save.decode(code({ version: 99, progress: {} })), /版本/);
});

test('stars are judged exactly as the result card prints the fuel (one decimal)', () => {
  for (const level of CLASSIC) {
    const cal = starsFor(level);
    assert.equal(starsForFuel(level, cal.two), 2, level.id + ': on the bar');
    assert.equal(starsForFuel(level, threeStarBar(cal)), 3, level.id + ': on the three-star bar');
    assert.equal(starsForFuel(level, cal.two + 0.06), 1, `${level.id}: ${cal.two + 0.06} visibly over the bar ${cal.two}`);
    assert.ok(starsForFuel(level, Math.floor(cal.two * 10) / 10 + 0.04) >= 2, `${level.id}: prints as the bar's own decimal`);
    // whatever the card prints as "used" at or below the printed bar is worth that bar's stars
    for (let f = cal.par; f < level.fuel; f += 0.0137) {
      const shown = Number(f.toFixed(1)), s = starsForFuel(level, f);
      assert.ok(!(shown <= cal.two && s < 2), `${level.id}: the card would show ${shown.toFixed(1)} ≤ ${cal.two.toFixed(2)} with ${s} star(s)`);
    }
  }
  assert.equal(starsForFuel(byId('S-1'), 1), 3, 'the sandbox has no bars');
});

test('in the braking level a failed burn is diagnosed as a burn, never as the locked aim', () => {
  const level = byId('3-1'), k = starsFor(level).reference.corrections[0].i, K = GS.KMS;
  const issued = { t0: 0, dv: level.preset.dv, phi: level.preset.phi };
  const base = fly(level, issued), mars = GS.compileLevel(level).byId.mars, th = mars.phase0 + mars.omega * (base.t0 + k * base.dt);
  const rvx = base.VX[k] + mars.a * mars.omega * Math.sin(th), rvy = base.VY[k] - mars.a * mars.omega * Math.cos(th), v = Math.hypot(rvx, rvy);
  const burn = (i, kms, off = 0) => { const c = Math.cos(off * GS.DEG), s = Math.sin(off * GS.DEG), f = kms / K / v;
    return { i, dvx: -rvx * c * f + rvy * s * f, dvy: -rvx * s * f - rvy * c * f }; };
  const text = corrections => { const tr = fly(level, Object.assign({ corrections }, issued)), d = diagnose(level, tr);
    return d ? d.title + ' / ' + d.lines.join(' / ') : ''; };
  const over = text([burn(k, 2.6)]);
  assert.ok(/刹过头/.test(over) && !/瞄准点/.test(over), over);                       // the orbit was dragged into the planet
  const wrong = text([burn(k, 1.2, 150)]);
  assert.ok(/方向/.test(wrong) && /箭头/.test(wrong) && !/更远/.test(wrong), wrong);   // it did not slow anything down
  const weak = text([burn(k, 0.4)]);
  assert.ok(/还不够/.test(weak) && /箭头/.test(weak), weak);
  const spent = text([burn(k, 0.2), burn(k + 5, 0.2)]);                              // 0.4 in all: still only a fly-by
  assert.ok(/按 R/.test(spent), spent);                                                // no burns left: say how to start over
});

test('an assist is the energy a planet gave, read as speed at the ring entry (not vOut - vIn: 2-2 used to fail real Saturn assists)', () => {
  const K = GS.KMS, ledger = (id, ref) => fly(byId(id), ref).flybys;
  const speedGain = f => { const vin = f.vIn / K; return (Math.sqrt(vin * vin + 2 * f.dE) - vin) * K; };
  // passed from behind: energy up, and the ledger says so on every reference solution
  for (const [id, body] of [['1-2', 'jupiter'], ['1-3', 'jupiter'], ['2-1', 'jupiter'], ['2-2', 'jupiter'], ['2-2', 'saturn']]) {
    const f = ledger(id, starsFor(byId(id)).reference).find(x => x.body === body);
    assert.ok(f && f.side === 'behind' && f.dE > 0, `${id} ${body}: passed behind and gained energy: ${JSON.stringify(f)}`);
    assert.ok(Math.abs(f.dv - speedGain(f)) < 1e-9 && f.dv > 0.25, `${id} ${body}: the assist must read ${speedGain(f).toFixed(2)} km/s, got ${f.dv}`);
  }
  // 2-1 is won by Jupiter, yet the raw speed difference there is negative: the game used to pop
  // "-0.3 km/s 被拖慢" and play the failure sound on the winning pass
  const win = ledger('2-1', starsFor(byId('2-1')).reference).find(x => x.body === 'jupiter');
  assert.ok(win.vOut - win.vIn < 0 && win.dv > 0.25, `raw ${win.vOut - win.vIn}, assist ${win.dv}`);
  // passed in front: energy down. On this route the raw difference is +2.3 km/s (the probe falls
  // back toward the Sun after Jupiter drags it) and the flight ends in the corona
  const L12 = byId('1-2'), C12 = GS.compileLevel(L12);
  const tr = GS.simulate(L12, aim.planFromDv(C12, 140 * GS.DAYS, 9.4, 0, []));
  const f = tr.flybys.find(x => x.body === 'jupiter');
  assert.ok(f && f.side === 'ahead' && f.dE < 0 && f.dv < -0.25, JSON.stringify(f));
  assert.ok(f.vOut - f.vIn > 0 && tr.outcome.type === 'crash', 'the raw difference would have celebrated this pass: ' + JSON.stringify(f));
  // 2-2 counts an assist from 0.25 km/s of energy gain: a Saturn pass that used to be "missing"
  const l22 = byId('2-2'), c22 = GS.compileLevel(l22), issued = aim.planFromDv(c22, 0, l22.preset.dv, l22.preset.phi, []);
  let flipped = 0;
  for (let deg = 0; deg < 360; deg += 10) for (const m of [0.3, 0.6, 1.0]) {
    const r = deg * GS.DEG, tr2 = GS.simulate(l22, aim.planFromDv(c22, 0, l22.preset.dv, l22.preset.phi, [{ i: 496, dvx: Math.cos(r) * m / K, dvy: Math.sin(r) * m / K }]));
    const s = tr2.flybys.find(x => x.body === 'saturn');
    if (s && s.side === 'behind' && s.dE > 0 && s.dv > 0.25 && tr2.outcome.type === 'escape') flipped++;
  }
  assert.ok(flipped > 0, 'some burn turns the issued plan into a real double assist');
});

test('the mission clock is judged at the limit: no verdict comes later than timeLimit', () => {
  for (const level of CLASSIC) {
    const cal = starsFor(level);
    for (const phi of [0, 180]) {
      const tr = fly(level, { t0: cal.reference.t0, dv: +(cal.par * 0.5).toFixed(3), phi });
      assert.ok(tr.outcome.t - tr.t0 <= level.timeLimit + 1e-9, `${level.id} phi ${phi}: decided at year ${(tr.outcome.t - tr.t0).toFixed(2)}, the limit is ${level.timeLimit}`);
    }
  }
  // a 13.4-year ellipse in the 12-year level: it used to be called "bound" at year 15; the clock ran out at 12
  const long = fly(byId('1-1'), { t0: 0, dv: 10.4, phi: 0 });
  assert.equal(long.outcome.type, 'timeout');
  assert.ok(Math.abs(long.flightYears - 12) < 0.01, 'timed out at ' + long.flightYears.toFixed(3));
});

test('a broken plan is refused whole: never a NaN trajectory, never a dropped burn, never an exception', () => {
  const level = byId('2-1'), C = GS.compileLevel(level), base = aim.planFromDv(C, 0, level.preset.dv, level.preset.phi, []);
  const refused = p => { const tr = GS.simulate(level, p); assert.equal(tr.ok, false, 'accepted: ' + String(JSON.stringify(p)).slice(0, 90)); assert.ok(tr.invalid, 'no reason given'); };
  refused(null); refused(undefined); refused({}); refused({ t0: 0, speed: null, angle: 0 });
  refused({ t0: 0, speed: NaN, angle: 0 }); refused({ t0: 0, speed: 1, angle: 'x' }); refused({ t0: Infinity, speed: 1, angle: 0 });
  const withCorr = c => Object.assign({}, base, { corrections: c }), small = { dvx: 1e-3, dvy: 0 };
  refused(withCorr([null])); refused(withCorr('x')); refused(withCorr([{ dvx: 1, dvy: 0 }]));           // no index at all
  refused(withCorr([{ i: 100, dvx: NaN, dvy: 0 }])); refused(withCorr([{ i: 100, dvx: undefined, dvy: 0 }]));
  refused(withCorr([{ i: 100, dvx: '1', dvy: 0 }])); refused(withCorr([{ i: 100, dvx: null, dvy: 0 }]));
  refused(withCorr([Object.assign({ i: 500 }, small), Object.assign({ i: 300 }, small)]));              // out of order: one used to be dropped in silence
  refused(withCorr([Object.assign({ i: '500' }, small)])); refused(withCorr([Object.assign({ i: 500.5 }, small)]));
  refused(withCorr([Object.assign({ i: -5 }, small)])); refused(withCorr([Object.assign({ i: 1e9 }, small), Object.assign({ i: 1e9 + 1 }, small), Object.assign({ i: 1e9 + 2 }, small)]));   // three burns, two allowed
  // and sound ones still fly: two burns on one sample both happen
  const twice = GS.simulate(level, withCorr([Object.assign({ i: 500 }, small), Object.assign({ i: 500 }, small)]));
  assert.equal(twice.ok, true); assert.equal(twice.corrections.length, 2);
  assert.equal(GS.simulate(level, withCorr(undefined)).ok, true);
  assert.equal(GS.simulate(level, withCorr(null)).ok, true);
});

test('an empty tank is zero up to float dust and never negative (2-2 used to die on a full-budget launch)', () => {
  const level = byId('2-2'), L = GS.compileLevel(level);
  const tr = GS.simulate(level, aim.planFromDv(L, 0, level.fuel, 0, []));
  assert.equal(tr.ok, true);
  assert.ok(Math.abs(tr.fuelLeft) < 1e-9, 'full-budget launch leaves nothing: ' + tr.fuelLeft);
  assert.ok(tr.FU.every(f => f >= 0), 'fuel never negative along the flight');
  const burnAll = GS.simulate(level, aim.planFromDv(L, 0, 9, 0, [{ i: 600, dvx: 3 / GS.KMS, dvy: 0 }]));
  assert.equal(burnAll.ok, true);
  assert.ok(Math.abs(burnAll.fuelLeft) < 1e-9, 'a burn bigger than the tank uses exactly the tank: ' + burnAll.fuelLeft);
  assert.ok(burnAll.FU.every(f => f >= 0));
});
