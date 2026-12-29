'use strict';
/* Public surface of the trajectory kernel (DOM-free, Node- and browser-safe). */
const units = require('./units');
const dmath = require('./dmath');
const bodies = require('./bodies');
const sim = require('./simulate');
const orbit = require('./orbit');
const benchmark = require('./benchmark');

module.exports = {
  ...units, dmath, bodies, orbit, ...sim, ...benchmark,
  compileLevel: bodies.compileLevel, makeBody: bodies.makeBody, CATALOG: bodies.CATALOG, DEFAULT_PHASE_DEG: bodies.DEFAULT_PHASE_DEG,
};
