'use strict';
/* Manager for custom-flow China levels (Z02 'sample', Z03 'return'). Z01 uses classic flow. */
const { createSample } = require('./chinaSampleFlow.js');
const { createReturn } = require('./chinaReturnFlow.js');

function createChina(g) {
  const sample = createSample(g), ret = createReturn(g);
  let cur = null;
  function active() { return !!(cur && g.S().level && g.S().level.chinaModel && g.S().screen !== 'title' && g.S().screen !== 'map'); }
  function call(m, ...args) { return active() && typeof cur[m] === 'function' ? cur[m](...args) : false; }
  return {
    active, leave() { sample.leave(); ret.leave(); cur = null; },
    open(level) {
      sample.leave(); ret.leave();
      cur = level.chinaModel === 'sample' ? sample : ret;
      cur.open(level);
    },
    briefDone: () => call('briefDone'), update: dt => (active() ? cur.update(dt) : false),
    key: e => call('key', e), down: e => call('down', e), move: e => call('move', e), up: (e, d) => call('up', e, d),
    retry: () => call('retry'), state: () => (cur ? cur.state() : null), applyExample: ex => call('applyExample', ex),
    launch: () => call('launch'), skip: () => call('skip'), pause: () => call('pause'), alt: () => call('alt'),
    cmd: (c, v, el) => (active() && cur.cmd ? cur.cmd(c, v, el) : false), input: (k, v) => (active() && cur.input ? cur.input(k, v) : false),
    hintClose: () => call('hintClose'), step: n => call('step', n), slide: v => call('slide', v),
    knob: () => (active() && cur.knob ? cur.knob() : null), probeScreen: () => (active() && cur.probeScreen ? cur.probeScreen() : null),
    targetScreen: () => null, goOn: () => false, choose: () => {}, launchRelay: () => false,
  };
}

module.exports = { createChina };
