'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const { LEVELS, byId, starsFor } = require('../src/game/levels.js');
const { guideFor } = require('../src/game/guides.js');
const aim = require('../src/game/aim.js');

test('出发日期教学：所有带时间条（window）的任务关必须在简报/教学/提示里明确教「出发日期」和具体操作方法', () => {
  const withWindow = LEVELS.filter(l => l.window && !l.model && !l.track);
  assert.ok(withWindow.length >= 4, 'expected window levels 1-2, 1-3, 3-2, 4-2');
  for (const l of withWindow) {
    const all = [l.brief, ...(l.teach || []), l.hint || ''].join('\n');
    assert.ok(all.includes('出发日期'), `${l.id}: briefing/teach/hint never mentions 「出发日期」`);
    assert.ok(/滑块/.test(all) && /按钮|±天|\+1天/.test(all), `${l.id}: must say HOW to operate it (滑块 and buttons)`);
    const g = guideFor(l, starsFor(l));
    assert.ok(g.steps.some(s => s.includes('出发日期') && s.includes('滑块')), `${l.id}: H guide step must name the 出发日期 slider`);
  }
});

test('1-3「窗口」的简报不再只教减速，明确写出 90 天出发窗口和底部出发日期控件', () => {
  const l = byId('1-3');
  const all = l.brief + '\n' + l.teach.join('\n') + '\n' + l.hint;
  assert.ok(/90 天/.test(all) && all.includes('出发日期'), '1-3 must explain the 90-day window and the departure-date control');
  assert.ok(/时间条|滑块/.test(all), '1-3 names the slider');
  const r = starsFor(l).reference, L = GS.compileLevel(l);
  const tr = GS.simulate(l, aim.planFromDv(L, r.t0, r.dv, r.phi, r.corrections));
  assert.equal(tr.outcome.success, true, '1-3 reference plan still wins');
});
