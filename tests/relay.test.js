'use strict';
/* The relay chapter (G01-G05): the kernel with full gravity, the words of the verdict, and the
 * records it keeps. The numbers of the hand-off's reference run are checked for all 337 vectors by
 * tools/verify-vectors.mjs (evidence/relay-vectors.txt); what is asserted here is the behaviour
 * around them: where a prediction stops, when the clock starts, what makes a plan invalid, which
 * failure says what, and that old saves and old levels are left as they were.   npm test */
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const { relayRules, simulateRelay, ASSIST } = require('../src/core/relay.js');
const { RELAY_LEVELS, RELAY_BODIES } = require('../src/game/relayLevels.js');
const T = require('../src/game/relayText.js');
const save = require('../src/game/save.js');

const DAY = 1 / 365.25;
const byId = Object.fromEntries(RELAY_LEVELS.map(l => [l.id, l]));
const fly = (id, day, theta, cells, opts) => GS.simulate(byId[id], { t0: day * DAY, theta, k: (cells || 0) * 0.02 }, opts);
const compiled = Object.fromEntries(RELAY_LEVELS.map(l => [l.id, GS.compileLevel(l)]));
const where = (L, id, t) => { const b = L.byId[id]; return [b.a * Math.cos(b.phase0 + b.omega * t), b.a * Math.sin(b.phase0 + b.omega * t)]; };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= (tol == null ? 1e-9 : tol), `${msg || ''}: ${a} vs ${b}`);

// ------------------------------------------------------------------ the levels
test('relay levels: five of them, each a complete brief with dials that agree with each other', () => {
  assert.deepEqual(RELAY_LEVELS.map(l => l.id), ['G01', 'G02', 'G03', 'G04', 'G05']);
  for (const l of RELAY_LEVELS) {
    const R = relayRules(l);
    assert.equal(l.model, 'relay');
    assert.ok(l.brief && l.teach.length >= 2 && l.hint && l.objectiveText && l.fact && l.fact.title && l.fact.text, l.id + ': brief, teaching, hint, objective, fact card');
    assert.ok(Array.isArray(l.days) && l.days.length >= 1 && l.days[0] === 0 && l.days.every((d, i) => d >= 0 && (i === 0 || d > l.days[i - 1])), l.id + ': launch days start at 0 and are sorted');
    const th = l.theta;
    assert.ok(th.min <= th.start && th.start <= th.max, l.id + ': the suggested direction is inside the range');
    near((th.start - th.min) / th.step, Math.round((th.start - th.min) / th.step), 1e-9, l.id + ': the suggested direction is on a detent');
    if (R.kMax) { near(R.kMax / R.kStep, Math.round(R.kMax / R.kStep), 1e-9, l.id + ': the tank is a whole number of 格'); assert.equal(l.correction.max, 4, l.id + ': at most 4 格 (the hand-off)'); }
    near(R.burn, 0.42, 1e-12, l.id + ': the first burn is fixed at 0.42 AU/yr');
    assert.ok(R.horizon === l.timeLimit, l.id + ': horizon and time limit are one number');
    assert.equal(compiled[l.id].launch.pos0[1], -4.663, l.id + ': the probe starts at y = -4.663 AU');
    near(compiled[l.id].launch.vel0[0], Math.sqrt(4 * Math.PI * Math.PI / 5.203), 1e-12, l.id + ': moving with the circular speed at 5.203 AU');
    near(compiled[l.id].launch.vel0[1], -1.42, 1e-12, l.id + ': and 1.42 AU/yr sunward');
  }
  assert.deepEqual(RELAY_LEVELS.map(l => l.relay.goal), ['line', 'line', 'line', 'saturn', 'escape']);
  assert.deepEqual(byId.G03.days, [0, 4, 12, 20, 48], 'G03 offers five launch days');
  assert.deepEqual(relayRules(byId.G04).photo, [0.035, 0.06], 'the photo band');
  assert.equal(RELAY_BODIES.jupiter.r, 0.012, 'the hit radius of Jupiter is its drawn edge');
});

// ------------------------------------------------------------------ kernel
test('kernel: the same plan flown twice is the same flight, sample for sample', () => {
  const a = fly('G04', 0, -20, 2), b = fly('G04', 0, -20, 2);
  assert.equal(a.ok, true); assert.equal(a.relay, true);
  assert.equal(a.hash, b.hash); assert.equal(a.n, b.n);
  for (const k of ['X', 'Y', 'VX', 'VY', 'ES', 'Z', 'CF']) assert.equal(Buffer.from(a[k].buffer).compare(Buffer.from(b[k].buffer)), 0, k);
});

test('kernel: a plan is checked before anything moves', () => {
  const bad = (id, plan, why) => { const tr = GS.simulate(byId[id], plan); assert.equal(tr.ok, false); assert.equal(tr.invalid, why); };
  bad('G01', null, 'plan'); bad('G01', { t0: 0, theta: 'x', k: 0 }, 'plan'); bad('G01', { t0: NaN, theta: 0, k: 0 }, 'plan');
  bad('G01', { t0: 1 * DAY, theta: 0, k: 0 }, 'day');                      // day 1 is not on offer
  bad('G01', { t0: 0, theta: 61, k: 0 }, 'theta'); bad('G01', { t0: 0, theta: -60.5, k: 0 }, 'theta');
  bad('G04', { t0: 0, theta: -20, k: 0.0801 }, 'overfuel'); bad('G04', { t0: 0, theta: -20, k: -0.081 }, 'overfuel');
  bad('G04', { t0: 0, theta: -20, k: 0.05 }, 'burn'); bad('G04', { t0: 0, theta: -20, k: 0.03 }, 'burn');   // the tank is spent in whole 格
  assert.equal(fly('G04', 0, -20, 4).ok, true); assert.equal(fly('G04', 0, -20, -4).ok, true);
  assert.equal(fly('G01', 0, 60, 0).ok, true, 'no correction tank: k must be 0, and it is');
  bad('G01', { t0: 0, theta: 20, k: 0.02 }, 'overfuel'); bad('G01', { t0: 0, theta: 20, k: 0.03 }, 'overfuel');
  const launchless = Object.assign({}, byId.G01, { custom: Object.assign({}, byId.G01.custom, { probe: { name: '探测器', a: 0, r: 0.012, static: true } }) });
  assert.equal(GS.simulate(launchless, { t0: 0, theta: 20, k: 0 }).invalid, 'launch', 'a level without a launch state cannot launch');
});

test('kernel: a prediction stops at the closest point to the next planet, or at the first crash, and its last point is that closest point', () => {
  const cases = [['G01', 0, -60], ['G01', 0, -20], ['G01', 0, -5], ['G01', 0, 0], ['G01', 0, 20], ['G01', 0, 60],
    ['G02', 0, -60], ['G02', 0, 0], ['G02', 0, 5], ['G02', 0, 40], ['G02', 0, 60],
    ['G03', 0, 20], ['G03', 4, 20], ['G03', 12, 20], ['G03', 48, 20], ['G04', 0, -20], ['G05', 0, -15.5], ['G05', 0, -19.5]];
  for (const [id, day, theta] of cases) {
    const pv = fly(id, day, theta, 0, { stopAt: 'jupiter' }), L = compiled[id], jup = L.byId.jupiter;
    assert.equal(pv.ok, true, id + ' ' + theta);
    assert.ok(pv.outcome.type === 'preview' || pv.outcome.type === 'impact_J', `${id} day ${day} theta ${theta}: stopped with ${pv.outcome.type}`);
    const t0 = day * DAY;
    if (pv.outcome.type === 'impact_J') { assert.equal(pv.preview, null); continue; }
    const last = pv.n - 1, p = pv.preview, tl = t0 + p.t;           // the grid (0 .. n-2), then the exact closest point as the last sample
    assert.ok(t0 + (last - 1) * pv.dt - 1e-12 <= tl && tl < t0 + last * pv.dt, id + ': the closest point lies in the last step of the grid: time never runs backwards');
    const d = Math.hypot(pv.X[last] - where(L, 'jupiter', tl)[0], pv.Y[last] - where(L, 'jupiter', tl)[1]);
    near(d, p.d, 1e-12, id + ': the recorded distance is the distance of the last point');
    for (let i = 0; i < last; i++) {                        // nothing on the way was closer
      const q = where(L, 'jupiter', t0 + i * pv.dt), di = Math.hypot(pv.X[i] - q[0], pv.Y[i] - q[1]);
      assert.ok(di >= p.d - 1e-12, `${id} ${theta}: sample ${i} is closer (${di}) than the closest point (${p.d})`);
    }
    assert.equal(p.entered, p.d < jup.soi);
    near(p.miss, Math.max(0, p.d - jup.soi), 1e-12);
    // the full flight of the same plan meets the planet at the very same distance: one calculation for preview, flight and replay
    const full = fly(id, day, theta, 0), f = full.flybys.find(x => x.body === 'jupiter');
    if (f) near(f.minDist, p.d, 1e-12, id + ': the flown flyby is the predicted one');
    assert.equal(full.outcome.type !== 'preview', true);
  }
});

test('kernel: the crash is on the surface, to the last digit', () => {
  const tr = fly('G01', 0, 0, 0), ev = tr.events.find(e => e.type === 'crash');
  assert.equal(tr.outcome.type, 'impact_J'); assert.equal(tr.outcome.success, false);
  assert.equal(ev.body, 'jupiter'); near(ev.t, tr.outcome.t, 0, 'the flight ends at the crash');
  const p = where(compiled.G01, 'jupiter', ev.t);
  near(Math.hypot(ev.x - p[0], ev.y - p[1]), RELAY_BODIES.jupiter.r, 1e-9, 'crash point on the hit radius');
  const s = fly('G05', 0, -17, 0), ev2 = s.events.find(e => e.type === 'crash');
  assert.equal(s.outcome.type, 'impact_S');
  const q = where(compiled.G05, 'saturn', ev2.t);
  near(Math.hypot(ev2.x - q[0], ev2.y - q[1]), RELAY_BODIES.saturn.r, 1e-9);
});

test('kernel: the mission clock starts at the burn; the planets keep absolute time', () => {
  const tr = fly('G03', 12, 20, 0);
  assert.equal(tr.launchDay, 12); near(tr.t0, 0, 0, 'the stored t0 is the mission start');
  assert.equal(tr.outcome.type, 'relay'); assert.equal(tr.outcome.success, true);
  const cross = tr.events.find(e => e.type === 'cross');
  near(cross.t, tr.outcome.crossT, 0); near(cross.t, tr.outcome.t, 0, 'the verdict is given at the crossing');
  assert.ok(tr.outcome.t < 1.45, 'counted from the burn, the line is crossed inside the limit');
  assert.equal(fly('G03', 0, 20, 0).outcome.type, 'lost_energy', 'the same direction on day 0 passes in front of Jupiter');
  assert.equal(fly('G03', 4, 20, 0).outcome.type, 'impact_J', 'too early: a crash');
  assert.equal(fly('G03', 48, 20, 0).outcome.type, 'short', 'too late: not enough help');
});

test('kernel: a flyby is one encounter with a beginning, a closest point and an end, settled only on the way out', () => {
  const tr = fly('G01', 0, -20, 0), f = tr.flybys[0];
  assert.equal(tr.flybys.length, 1); assert.equal(f.body, 'jupiter');
  assert.ok(f.tIn < f.minT && f.minT < f.tOut && f.minT < f.tOut, 'closest point inside the encounter');
  assert.ok(f.minDist < RELAY_BODIES.jupiter.soi);
  assert.ok(f.dE > ASSIST && f.dv > 0, 'behind the planet: energy and speed both up');
  assert.equal(f.side, 'behind');
  const evIn = tr.events.find(e => e.type === 'ringIn' && e.body === 'jupiter'), evOut = tr.events.find(e => e.type === 'ringOut' && e.body === 'jupiter');
  near(evIn.t, f.tIn, 0); near(evOut.t, f.tOut, 0);
  assert.ok(tr.outcome.t > f.tOut, 'the line is crossed after the flyby is over');
  const front = fly('G01', 0, 20, 0), g = front.flybys[0];
  assert.equal(g.side, 'ahead'); assert.ok(g.dv < 0 && g.dE < 0, 'in front of the planet: slowed down');
  assert.equal(front.outcome.type, 'lost_energy');
});

test('kernel: G04 is judged as the probe leaves Saturn\'s sphere; the photo band is inclusive', () => {
  const verdict = cells => { const tr = fly('G04', 0, -20, cells), S = tr.flybys[1]; near(tr.outcome.t, S.tOut, 0, 'judged at the exit'); return tr; };
  const a = verdict(2), b = verdict(3);
  assert.equal(a.outcome.type, 'photo'); assert.equal(b.outcome.type, 'photo');
  assert.ok(a.outcome.closest >= 0.035 && a.outcome.closest <= 0.06 && b.outcome.closest >= 0.035 && b.outcome.closest <= 0.06);
  assert.equal(verdict(1).outcome.type, 'flyby', 'closer than 0.100 AU, but outside the band: a pass');
  assert.equal(verdict(4).outcome.type, 'flyby', '0.021 AU: inside the band\'s inner edge, a pass');
  assert.equal(verdict(-2).outcome.type, 'wide', 'further than 0.100 AU: too wide');
  assert.equal(verdict(-2).outcome.success, false);
  for (const c of [-4, -2, 2, 4]) assert.equal(verdict(c).corrections.length, 1, 'exactly one correction, at Jupiter' + "'" + 's exit');
  assert.equal(verdict(0).corrections.length, 0, 'no burn: no correction at all');
  const k = verdict(2).corrections[0];
  near(k.t, verdict(2).flybys[0].tOut, 0, 'the burn happens on the rim of Jupiter\'s sphere');
  near(k.k, 0.04, 1e-12);
});

test('kernel: an escape needs the work of both planets, and must hold for 30 days beyond 60 AU', () => {
  const ok = fly('G05', 0, -17, -2);
  assert.equal(ok.outcome.type, 'escape'); assert.equal(ok.outcome.success, true);
  assert.ok(ok.flybys[0].dE > ASSIST && ok.flybys[1].dE > ASSIST, 'both assists positive');
  assert.ok(ok.outcome.E > 0 && Math.hypot(ok.outcome.x, ok.outcome.y) >= 60);
  assert.ok(ok.outcome.t - ok.cross60.t >= 30 * DAY - 1e-9, 'held for 30 days past 60 AU');
  const ahead = fly('G05', 0, -17, 2);
  assert.equal(ahead.outcome.type, 'no_double_assist'); assert.equal(ahead.outcome.success, false);
  assert.ok(ahead.flybys[0].dE > ASSIST && ahead.flybys[1].side === 'ahead' && ahead.flybys[1].dv < 0, 'Jupiter helped, Saturn took it back');
  assert.equal(fly('G05', 0, -17, 0).outcome.type, 'impact_S');
  assert.equal(fly('G05', 0, -17, -4).outcome.type, 'no_escape', 'helped twice, still bound');
});

test('kernel: a relay level is routed to the relay kernel, a classic one is not', () => {
  assert.equal(GS.simulate(byId.G01, { t0: 0, theta: -20, k: 0 }).relay, true);
  assert.equal(simulateRelay(byId.G01, { t0: 0, theta: -20, k: 0 }).outcome.type, 'relay');
  const classic = require('../src/game/levels.js').LEVELS.find(l => l.id === '1-1');
  const plan = require('../src/game/aim.js').planFromDv(GS.compileLevel(classic), 0, 2.0, 0, []);
  assert.equal(GS.simulate(classic, plan).relay, undefined, 'a classic level keeps its own kernel');
});

// ------------------------------------------------------------------ words
test('words: the handle falls onto detents; burns are counted in 格', () => {
  const R = relayRules(byId.G01);
  assert.equal(T.snapTheta(19.4, R), 19); assert.equal(T.snapTheta(19.6, R), 20); assert.equal(T.snapTheta(75, R), 60); assert.equal(T.snapTheta(-75, R), -60);
  const half = relayRules(byId.G05);
  assert.equal(T.snapTheta(-16.74, half), -16.5); assert.equal(T.snapTheta(-16.26, half), -16.5); assert.equal(T.snapTheta(-16.24, half), -16);
  assert.equal(T.kOfCells(2, half), 0.04); assert.equal(T.cellsOf(-0.06, half), -3); assert.equal(T.cellsOf(0, half), 0);
  assert.equal(T.burnWord(0, half), '不点火'); assert.equal(T.burnWord(0.02, half), '加速 1 格'); assert.equal(T.burnWord(-0.04, half), '减速 2 格');
  assert.equal(T.planKey({ theta: -17, day: 12, k: 0.04 }, half), '-17|1200|2');
});

test('words: the better plan is the one with less correction fuel, then the shorter mission', () => {
  assert.equal(T.betterPlan({ k: 0.04, years: 31 }, undefined), true);
  assert.equal(T.betterPlan(undefined, { k: 0.04, years: 31 }), false);
  assert.equal(T.betterPlan({ k: 0.04, years: 40 }, { k: -0.02, years: 20 }), false, 'less fuel wins even when it takes longer');
  assert.equal(T.betterPlan({ k: -0.04, years: 20 }, { k: 0.04, years: 40 }), true, 'the same amount of fuel either way: the shorter mission');
  assert.equal(T.betterPlan({ k: -0.04, years: 40 }, { k: 0.04, years: 20 }), false);
  assert.equal(T.betterPlan({ k: 0.04, years: 30 }, { k: 0.04, years: 31 }), true, 'a tie in fuel: the shorter mission');
  assert.equal(T.betterPlan({ k: 0, years: 31 }, { k: 0, years: 31 }), false, 'the same plan again is not better');
});

test('words: every failure names one reason, and says where to try again', () => {
  const says = (id, day, theta, cells) => T.report(byId[id], fly(id, day, theta, cells));
  let r = says('G01', 0, -20, 0);
  assert.equal(r.success, true); assert.equal(r.title, '飞掠完成 · 已越过中继线'); assert.equal(r.fail, null); assert.equal(r.retryTo, 'plan');
  assert.equal(r.line, '你从木星后方掠过，借它的力飞得更远。'); assert.deepEqual(r.achievements, ['assist']); assert.equal(r.photo, false);
  assert.ok(/日心速率变化/.test(r.stats.map(s => s[0]).join()) && r.stats.some(s => s[0] === '本段中途修正' && s[1] === '未点火（纯引力）'));
  r = says('G01', 0, 20, 0);
  assert.equal(r.title, '没有借到力'); assert.equal(r.fail, 'front'); assert.equal(r.retryTo, 'plan');
  assert.equal(r.line, '木星从身后追上来，你反而慢了。试试从另一侧经过。', 'only said when the geometry and the speed change agree');
  assert.deepEqual(r.achievements, []);
  r = says('G01', 0, 0, 0);
  assert.equal(r.title, '撞上了木星'); assert.equal(r.line, '这次贴得太近，探测器撞上了木星。'); assert.equal(r.fail, 'impact');
  r = says('G01', 0, -60, 0);
  assert.equal(r.title, '还差一点'); assert.equal(r.fail, 'short'); assert.match(r.line, /^借到了力，期限到时还差 0\.\d+ AU。$/);
  r = says('G04', 0, -20, 2);
  assert.equal(r.title, '土星来信'); assert.equal(r.photo, true); assert.deepEqual(r.achievements, ['assist', 'letter']);
  assert.ok(r.stats.some(s => s[0] === '离土星最近' && /取景区内/.test(s[1])) && r.stats.some(s => s[0] === '本段中途修正' && s[1] === '点火 加速 2 格'));
  r = says('G04', 0, -20, 0);
  assert.equal(r.success, true); assert.equal(r.title, '飞掠完成 · 已离开土星相遇区'); assert.equal(r.photo, false); assert.deepEqual(r.achievements, ['assist']);
  r = says('G04', 0, -20, -2);
  assert.equal(r.success, false); assert.equal(r.title, '飞掠偏远'); assert.equal(r.fail, 'saturn'); assert.equal(r.retryTo, 'burn', 'a failure about Saturn is answered at the burn');
  r = says('G05', 0, -17, -2);
  assert.equal(r.title, '逃出太阳系'); assert.equal(r.line, '木星和土星各推了一把，探测器越过了 60 AU，还在往外飞。'); assert.deepEqual(r.achievements, ['assist', 'double']);
  r = says('G05', 0, -17, 1);
  assert.equal(r.title, '土星没有帮上忙'); assert.equal(r.fail, 'saturn'); assert.equal(r.retryTo, 'burn');
  assert.match(r.line, /^从土星前方掠过，反而被它拖慢了。试试在离开木星时减一点速，从它后面过去。$/);
  r = says('G05', 0, -17, -4);
  assert.equal(r.title, '还不够远'); assert.equal(r.fail, 'saturn');
  // what is shown as a gap never reads "0.00"
  assert.equal(T.au(0.004), '0.004'); assert.equal(T.au(0.1), '0.10'); assert.equal(T.au(1.2345), '1.23');
});

test('words: the hint comes after two of a kind, and only for kinds that have one', () => {
  for (const k of ['impact', 'front', 'lost', 'short', 'miss', 'saturn']) assert.equal(typeof T.hintFor(k), 'string', k);
  assert.equal(T.hintFor(null), null); assert.equal(T.hintFor('nope'), null);
  assert.ok(!/最优|最佳角度|星级/.test(Object.values(T.ACHIEVEMENTS).map(a => a.text).join() + T.hintFor('front')), 'no best angle, no stars');
});

test('records: achievements, personal best and photo are kept per level; a save from before the chapter still loads', () => {
  const s = save.blank();
  assert.deepEqual(s.relay, { rules: 1, achievements: [], best: {}, photo: {}, last: {} });
  const old = { version: 1, progress: { '1-1': { stars: 3, tries: 2, bestFuel: 2.1 }, '4-3': { stars: 2, tries: 5, bestFuel: 4.4 } }, settings: { sound: false }, cards: ['1-1', '3-1'], seenBrief: ['1-1'] };
  const n = save.normalize(old);
  assert.deepEqual(n.relay, { rules: 1, achievements: [], best: {}, photo: {}, last: {} }, 'an empty relay section, nothing marked as reset');
  assert.deepEqual(n.progress, old.progress, 'classic progress untouched');
  assert.deepEqual(n.cards, ['1-1', '3-1']); assert.equal(n.settings.sound, false);
  // record(): the chapter passes no fuel, and 0 must not become a record
  save.record(n, 'G01', { success: true, stars: 1, fuelUsed: 0 });
  assert.deepEqual(n.progress.G01, { stars: 1, tries: 1 });
  save.record(n, 'G01', { success: true, stars: 1, fuelUsed: 0 });
  assert.equal(n.progress.G01.bestFuel, undefined);
  save.record(n, '2-1', { success: true, stars: 2, fuelUsed: 3.5 }); save.record(n, '2-1', { success: true, stars: 3, fuelUsed: 4.1 });
  assert.deepEqual(n.progress['2-1'], { stars: 3, tries: 2, bestFuel: 3.5 }, 'classic: best stars, least fuel');
  // plans survive a store/load round trip; malformed ones are dropped
  n.relay.best = { G04: { theta: -20, day: 0, k: 0.04, years: 2.72 }, G05: { theta: 'x' }, G01: null, G02: { theta: 1, day: 0, k: 0, years: 'a' } };
  n.relay.photo = { G04: { theta: -20, day: 0, k: 0.04, years: 2.72, dist: 0.0507 } };
  n.relay.last = { G03: { theta: 20, day: 12, k: 0, years: 1.32 } };
  n.relay.achievements = ['assist', 'letter', 'bogus', 7];
  const store = new Map(); const storage = { getItem: k => store.get(k) || null, setItem: (k, v) => store.set(k, v) };
  assert.equal(save.store(n, storage), true);
  const back = save.load(storage, {});
  assert.deepEqual(back.relay.best, { G04: { theta: -20, day: 0, k: 0.04, years: 2.72, dist: null } });
  assert.deepEqual(back.relay.photo.G04.dist, 0.0507); assert.deepEqual(back.relay.last, { G03: { theta: 20, day: 12, k: 0, years: 1.32, dist: null } });
  assert.deepEqual(back.relay.achievements, ['assist', 'letter']);
  assert.deepEqual(back.progress['2-1'], { stars: 3, tries: 2, bestFuel: 3.5 });
  const code = save.decode(save.encode(back));
  assert.deepEqual(code.relay, back.relay, 'a save code carries the chapter\'s records');
  assert.deepEqual(code.progress, back.progress);
});

test('records: a save from other chapter rules keeps its achievements but not its plans, and says so once; unreadable text is handed back', () => {
  const n = save.normalize({ version: 1, progress: {}, relay: { rules: 99, achievements: ['double'], best: { G01: { theta: -20, day: 0, k: 0, years: 1.36 } }, photo: {}, last: { G01: { theta: -20, day: 0, k: 0, years: 1.36 } } } });
  assert.deepEqual(n.relay.achievements, ['double']); assert.deepEqual(n.relay.best, {}); assert.deepEqual(n.relay.photo, {});
  assert.deepEqual(n.relay.last, { G01: { theta: -20, day: 0, k: 0, years: 1.36, dist: null } }, 'the last flight is a fact of this session, it stays');
  assert.equal(n.relay.reset, true);
  assert.equal(save.normalize({ version: 1, progress: {}, relay: { rules: 99, achievements: [], best: {}, photo: {} } }).relay.reset, undefined, 'nothing to reset: nothing said');
  assert.equal(save.normalize(save.blank()).relay.reset, undefined, 'a save under the current rules round-trips without the flag');
  const broken = { getItem: () => '{"version":1,"progress":{"1-1":{"stars":', setItem: () => {} };
  const info = {};
  const s = save.load(broken, info);
  assert.equal(info.broken, true); assert.match(info.raw, /"stars"/); assert.deepEqual(s, save.blank());
  const wrong = { getItem: () => JSON.stringify({ hello: 1 }), setItem: () => {} }, info2 = {};
  save.load(wrong, info2); assert.equal(info2.broken, true);
  const info3 = {}; save.load({ getItem: () => JSON.stringify(oldShape()), setItem: () => {} }, info3);
  assert.equal(info3.broken, undefined, 'a valid old save is not broken');
  assert.deepEqual(save.load(null, {}), save.blank(), 'no storage at all: a fresh save'); assert.equal(save.store(save.blank(), null), true);
  function oldShape() { return { version: 1, progress: { '1-1': { stars: 1, tries: 1 } }, settings: { sound: true, reducedMotion: false }, cards: [], seenBrief: [] }; }
});
