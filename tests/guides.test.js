'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const GS = require('../src/core/index.js');
const { relayRules } = require('../src/core/relay.js');
const { LEVELS, byId, starsFor } = require('../src/game/levels.js');
const { guideFor, RELAY_EXAMPLE } = require('../src/game/guides.js');
const aim = require('../src/game/aim.js');

test('guides: every level in the game has a complete guide with goal, steps and readable reference', () => {
  for (const l of LEVELS) {
    const g = guideFor(l, starsFor(l));
    assert.ok(g.goal && g.goal.length > 8, `${l.id}: goal missing`);
    assert.ok(Array.isArray(g.steps) && g.steps.length >= 3, `${l.id}: needs at least 3 step-by-step lines`);
    assert.ok(g.steps.every(s => typeof s === 'string' && s.length > 4), `${l.id}: empty step text`);
    assert.ok(Array.isArray(g.tips), `${l.id}: tips must be an array`);
    if (l.model === 'relay') {
      assert.equal(g.canRefill, true, `${l.id}: relay levels offer reference fill while planning`);
      const ex = RELAY_EXAMPLE[l.id], R = relayRules(l);
      assert.ok(ex, `${l.id}: relay example exists`);
      assert.ok(ex.theta >= R.thetaMin && ex.theta <= R.thetaMax || (ex.theta >= l.theta.min && ex.theta <= l.theta.max), `${l.id}: example theta within knob range`);
      assert.ok(l.days.includes(ex.day), `${l.id}: example day in the level's day list`);
    }
  }
});

test('guides: every relay example really wins under the physics kernel', () => {
  for (const id of ['G01', 'G02', 'G03', 'G04', 'G05']) {
    const l = byId(id), R = relayRules(l), ex = RELAY_EXAMPLE[id];
    const plan = { t0: (ex.day || 0) * (1 / 365.25), theta: ex.theta, k: (ex.k || 0) * (R.kStep || 0.02) };
    const tr = GS.simulate(l, plan);
    assert.equal(tr.outcome.success, true, `${id} example ${JSON.stringify(ex)} must succeed, got ${tr.outcome.type}`);
  }
});

test('guides: every classic reference offered for one-click fill really wins', () => {
  for (const l of LEVELS.filter(x => !x.model && !x.track && !x.sandbox)) {
    const g = guideFor(l, starsFor(l));
    assert.equal(typeof g.example, 'string');
    if (!g.canRefill) continue;
    const r = starsFor(l).reference, L = GS.compileLevel(l);
    const tr = GS.simulate(l, aim.planFromDv(L, r.t0, r.dv, r.phi, r.corrections));
    assert.equal(tr.outcome.success, true, `${l.id} reference refill must succeed`);
  }
});
