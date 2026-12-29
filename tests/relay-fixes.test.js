'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const { byId, LEVELS, starsFor } = require('../src/game/levels.js');
const { guideFor } = require('../src/game/guides.js');
const T = require('../src/game/relayText.js');

function fly(id, theta, cells) {
  return GS.simulate(byId(id), { t0: 0, theta, k: cells * 0.02 });
}

test('序章 G02：默认起手不再是现成通关解（修掉按一下发射就白过）', () => {
  const l = byId('G02'), start = l.theta.start;
  assert.equal(start, -10);
  const tr = fly('G02', start, 0);
  assert.equal(tr.outcome.success, false, 'G02 must not succeed on its untouched default launch');
  // and the guide's reference fill for G02 (+20°) still wins
  const g = guideFor(l, starsFor(l));
  assert.equal(fly('G02', g.relayExample.theta, 0).outcome.success, true);
});

test('序章 G01/G02：说明里写的成功区间与物理内核边界逐点吻合', () => {
  const g1 = guideFor(byId('G01')), g2 = guideFor(byId('G02'));
  assert.ok(g1.success.includes('−29°…−10°') && g1.success.includes('20 档'), 'G01 guide range');
  assert.ok(g2.success.includes('+4°…+43°') && g2.success.includes('40 档'), 'G02 guide range');
  for (const th of [-29, -20, -10]) assert.equal(fly('G01', th, 0).outcome.success, true, `G01 ${th} wins`);
  for (const th of [-30, -9, 20]) assert.equal(fly('G01', th, 0).outcome.success, false, `G01 ${th} loses`);
  for (const th of [4, 20, 43]) assert.equal(fly('G02', th, 0).outcome.success, true, `G02 ${th} wins`);
  for (const th of [3, 44, -10]) assert.equal(fly('G02', th, 0).outcome.success, false, `G02 ${th} loses`);
});

test('序章 G05 出区预览：9×9=81 个组合的预览结论与完整飞行结局 100% 一致，不再用近点距离误导', () => {
  const l = byId('G05');
  let wins = 0;
  const nameOf = id => (id === 'saturn' ? '土星' : id === 'jupiter' ? '木星' : id);
  for (let th = l.theta.min; th <= l.theta.max + 1e-9; th += l.theta.step) {
    for (let c = -4; c <= 4; c++) {
      const full = fly('G05', +th.toFixed(2), c);
      const d = T.decisionPreview({ goal: 'escape', target: 'saturn' }, '从土星后方掠过 · 最近 0.010 AU', full, nameOf);
      if (full.outcome.success) wins++;
      const wantKind = full.outcome.success ? 'ok' : full.outcome.type === 'no_escape' ? 'warn' : 'bad';
      assert.equal(d.kind, wantKind, `theta ${th} cells ${c}: kind for ${full.outcome.type}`);
      if (full.outcome.type === 'impact_S') assert.equal(d.text, '会撞上土星', 'crash text exact');
      if (!full.outcome.success) assert.ok(!d.text.includes('✓ 能逃出'), 'never promise escape on a failing flight');
      assert.ok(!/saturn|jupiter/.test(d.text), 'no internal ids in player text');
    }
  }
  assert.equal(wins, 7, 'G05 has exactly the 7 solvable combinations reported in the guide');
  const g5 = guideFor(l);
  assert.ok(g5.success.includes('只有 7 组') && g5.success.includes('−16.5'), 'G05 guide states exact 7 wins and all dead detents');
});

test('序章 G04 出区预览：9 档的拍照/保底/失败结论与完整飞行一致', () => {
  const nameOf = id => (id === 'saturn' ? '土星' : '木星');
  for (let c = -4; c <= 4; c++) {
    const full = fly('G04', -20, c);
    const d = T.decisionPreview({ goal: 'saturn', target: 'saturn' }, '轨道距离', full, nameOf);
    const want = full.outcome.type === 'photo' ? 'ok' : full.outcome.type === 'flyby' ? 'warn' : 'bad';
    assert.equal(d.kind, want, `G04 cells ${c} -> ${full.outcome.type}`);
  }
});
