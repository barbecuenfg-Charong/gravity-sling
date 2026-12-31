'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const SAMP = require('../src/core/sample.js');
const RE = require('../src/core/reentry.js');
const T = require('../src/core/transfer.js');
const aim = require('../src/game/aim.js');
const save = require('../src/game/save.js');
const { LEVELS, byId, starsFor, nextInTrack, prevInTrack, levelUnlocked } = require('../src/game/levels.js');
const { guideFor } = require('../src/game/guides.js');
const CAL = require('../src/game/chinaCalibration.json');

test('中国深空 · 山海问天：三关神话名+真实天问任务、独立轨道内解锁、不打断 G05 -> 1-1 主线', () => {
  const ids = ['Z01', 'Z02', 'Z03'];
  assert.deepEqual(ids.map(id => byId(id) && byId(id).track), ['china', 'china', 'china']);
  assert.deepEqual(ids.map(id => byId(id).myth), ['羲和', '玄女', '女娲']);
  assert.ok(ids.every(id => byId(id).probe.includes('天问二号')), 'real mission remains Tianwen-2');
  assert.equal(byId('Z01').model, undefined, 'Z01 runs on proven classic solver-calibrated kernel');
  assert.equal(byId('Z02').chinaModel, 'sample'); assert.equal(byId('Z03').chinaModel, 'return');
  assert.match(byId('Z02').fact.text, /2026 年 12 月 5 日/); assert.match(byId('Z03').fact.text, /311P/);
  assert.ok(byId('Z01').brief.includes('1.32 AU'), 'playable orbit projection disclosed');
  const fresh = save.blank();
  assert.equal(levelUnlocked(byId('Z01'), fresh), true, 'Z01 directly playable from star map');
  assert.equal(levelUnlocked(byId('Z02'), fresh), false); assert.equal(levelUnlocked(byId('Z03'), fresh), false);
  assert.equal(levelUnlocked(byId('G01'), fresh), true); assert.equal(levelUnlocked(byId('1-1'), fresh), false);
  save.record(fresh, 'Z01', { success: true, stars: 3, fuelUsed: 1.5 });
  assert.equal(levelUnlocked(byId('Z02'), fresh), true); assert.equal(levelUnlocked(byId('Z03'), fresh), false);
  assert.equal(nextInTrack(byId('G05')).id, '1-1'); assert.equal(prevInTrack(byId('1-1')).id, 'G05');
  assert.equal(nextInTrack(byId('Z01')).id, 'Z02'); assert.equal(nextInTrack(byId('Z02')).id, 'Z03'); assert.ok(!nextInTrack(byId('Z03')));
});

test('存档：旧档无 china 段正常补齐且进度不变；中国章记录可导出/导入往返', () => {
  const old = { version: 1, progress: { '1-1': { stars: 3, tries: 2, bestFuel: 12.6 } }, settings: { sound: true, reducedMotion: false }, cards: ['1-1'], seenBrief: ['1-1'] };
  const n = save.normalize(old);
  assert.equal(n.progress['1-1'].bestFuel, 12.6); assert.deepEqual(n.china.feats, []); assert.equal(n.china.rules, save.CHINA_RULES);
  n.china.feats.push('return', 'skip', 'unknown_bad'); n.china.records.Z03 = { stars: 3, badge: '跳跃归壤' };
  const round = save.decode(save.encode(n));
  assert.deepEqual(round.china.feats, ['return', 'skip']); assert.equal(round.china.records.Z03.badge, '跳跃归壤');
  assert.equal(round.progress['1-1'].bestFuel, 12.6);
});

test('Z01 羲和·追星：solver 参考解可过、门槛合理且半数失败诊断可用', () => {
  const l = byId('Z01'), cal = starsFor(l), r = cal.reference, L = GS.compileLevel(l);
  assert.ok(cal && cal.reachable > 0.1, 'solver measured a healthy launch basin');
  const tr = GS.simulate(l, aim.planFromDv(L, r.t0, r.dv, r.phi, r.corrections || []));
  assert.equal(tr.outcome.success, true, 'Z01 reference succeeds: ' + JSON.stringify(tr.outcome));
  const half = GS.simulate(l, aim.planFromDv(L, r.t0, r.dv * 2.2, r.phi + 20, []));
  assert.equal(half.outcome.success, false, 'an off-target/fast trajectory does not auto-succeed');
});

test('Z02 玄女·采石：三种方案参考解均三星、内核逐位可复现，低复飞推力会掉回星面', () => {
  for (const mode of ['touch', 'hover', 'anchor']) {
    const p = CAL.z02[mode], a = SAMP.simulateSample(byId('Z02').sample, p), b = SAMP.simulateSample(byId('Z02').sample, p);
    assert.equal(a.outcome.success, true, `${mode} reference succeeds`);
    assert.equal(SAMP.sampleStars(a), 3, `${mode} reference earns 3 stars (quality ${a.quality})`);
    assert.deepEqual(a.X, b.X); assert.equal(a.quality, b.quality); assert.equal(a.outcome.t, b.outcome.t);
  }
  const lowLift = SAMP.simulateSample(byId('Z02').sample, Object.assign({}, CAL.z02.touch, { lift: 24 }));
  assert.equal(lowLift.outcome.success, false, 'weak lift-off cannot escape');
  assert.equal(lowLift.outcome.reason.startsWith('lift_reentry') || lowLift.outcome.reason.startsWith('no_safe_liftoff'), true, 'explained as falling back after lift-off');
  const nanPlan = SAMP.simulateSample({}, { vx: NaN, vy: 0, lift: 40, mode: 'touch' });
  assert.equal(nanPlan.ok, false);
  const heavy = SAMP.simulateSample({}, { vx: 90, vy: 40, lift: 60, mode: 'touch' });
  assert.equal(heavy.ok, false); assert.equal(heavy.invalid, 'overfuel');
});

test('Z03 女娲·归壤：滑翔与大气跳跃双路线内核验证，默认滑翔在同一条陡入口失败', () => {
  const ref = CAL.z03.reference, sk = CAL.z03.skipRef;
  assert.ok(ref && sk, 'both route references exist in calibration');
  const trGlide = T.simulateApproach({}, { day: ref.preset.day, dv: ref.preset.dv, phi: ref.preset.phi, corrections: ref.corrections });
  assert.ok(trGlide.entry && trGlide.entry.reached && trGlide.entry.index > CAL.z03.i2, 'glide correction plan crosses interface after second station');
  assert.ok(Math.abs(trGlide.entry.v0 - ref.entry.v0) < 1e-5 && Math.abs(trGlide.entry.gamma - ref.entry.gamma) < 1e-5);
  const reG = RE.simulateReentry({}, Object.assign({ v0: ref.entry.v0, gamma: ref.entry.gamma }, ref.reentry));
  assert.equal(reG.outcome.success, true, 'glide reference lands'); assert.equal(RE.reentryStars(reG), 3, 'glide reference earns 3 stars');

  const reS = RE.simulateReentry({}, Object.assign({ v0: sk.entry.v0, gamma: sk.entry.gamma }, sk.reentry));
  assert.equal(reS.outcome.success, true, 'skip reference lands'); assert.ok(reS.skips >= 1, 'skip reference really leaves and re-enters atmosphere'); assert.equal(RE.reentryStars(reS), 3);
  const sameEntryGlide = RE.simulateReentry({}, { v0: sk.entry.v0, gamma: sk.entry.gamma, mode: 'glide', trim: 0.45, trims: [] });
  assert.equal(sameEntryGlide.outcome.success, false, 'same uncorrected hot entry fails in glide mode — skip mode is the answer');
});

test('再入物理：确定性指数精度、配平前缀逐位不变、热峰中途调配平能把失败救成成功', () => {
  for (const x of [-50, -12.3, -7.2, -1, 0, 1.5, 9]) assert.ok(Math.abs(RE.dexp(x) / Math.exp(x) - 1) < 1e-13, `dexp(${x})`);
  const base = { v0: 11.5, gamma: 4, mode: 'glide', trim: -0.2 };
  const bad = RE.simulateReentry({}, Object.assign({}, base, { trims: [] }));
  assert.equal(bad.outcome.success, false); assert.equal(bad.outcome.type, 'overload');
  const saved = RE.simulateReentry({}, Object.assign({}, base, { trims: [{ i: 68, trim: 0.3 }] }));
  assert.equal(saved.outcome.success, true, 'in-flight trim before heat peak rescues overload');
  // bit-identical prefix for samples strictly before trim index
  for (let i = 0; i < 68; i++) { assert.equal(saved.X[i], bad.X[i]); assert.equal(saved.Y[i], bad.Y[i]); assert.equal(saved.VX[i], bad.VX[i]); }
  const badTrims = RE.simulateReentry({}, { v0: 11, gamma: 5, mode: 'ballistic', trims: [{ i: 10, trim: 0.2 }] });
  assert.equal(badTrims.ok, false, 'ballistic mode refuses lift trims');
});

test('中国深空说明：三关完整、参考填充方案全部在内核里能赢', () => {
  for (const id of ['Z01', 'Z02', 'Z03']) {
    const l = byId(id), g = guideFor(l, starsFor(l));
    assert.ok(g.goal && g.goal.length > 8 && g.steps.length >= 3 && g.example, `${id} complete guide`);
    assert.equal(g.canRefill, true, `${id} offers guide fill`);
    if (id === 'Z02') {
      for (const m of ['touch', 'hover', 'anchor']) assert.equal(SAMP.simulateSample(l.sample, CAL.z02[m]).outcome.success, true);
    } else if (id === 'Z03') {
      assert.ok(g.chinaAltExample && g.chinaAltExample.plan, 'skip route alt fill provided');
      assert.equal(g.chinaExample.s1, CAL.z03.reference.s1);
    }
  }
});
