'use strict';
/* Body catalogue and level compilation.
 *
 * What is REAL here: orbital radii (a) and, through Kepler's third law, the periods.
 * What is PLAYABLE SIMPLIFICATION (and labelled as such in the UI):
 *   - r   : radius. The real Jupiter is 0.00047 AU across, invisible next to its 5.2 AU orbit.
 *           The game draws planets ~600x larger and what you see is exactly what you crash into.
 *   - soi : "gravity ring". A planet's pull only acts inside its visible ring (patched-conic style).
 *   - mu  : gravitational strength, boosted so a flyby at visible distance produces a dramatic bend.
 * The planet itself is never simulated back-reacting (restricted model): it keeps its circular orbit.
 *
 * Relay-chapter levels (model: 'relay') use the same catalogue with their own numbers: real mass
 * ratios, `soi` read as an encounter sphere (events only, gravity everywhere), `r` the hit radius,
 * and a launch marker that stands at an explicit point with an explicit velocity (pos0 / vel0). */
const { TAU, GM_SUN, KMS, DEG } = require('./units');
const { dcbrt } = require('./dmath');

const CATALOG = {
  sun:     { name: '太阳',   en: 'Sun',     a: 0,        r: 0.10, tint: '#ffd98a' },
  mercury: { name: '水星',   en: 'Mercury', a: 0.38710, r: 0.024, soi: 0.080, mu: 0.020, tint: '#b9a99c' },
  venus:   { name: '金星',   en: 'Venus',   a: 0.72333, r: 0.035, soi: 0.120, mu: 0.040, tint: '#f2cf8c' },
  earth:   { name: '地球',   en: 'Earth',   a: 1.00000, r: 0.040, soi: 0.200, mu: 0.060, tint: '#4f9be8', home: true },
  // Mars is drawn smaller than Venus: its radius sets how forgiving the capture brake in 3-1 is
  // (measured band along the brake arrow: 0.8-1.75 km/s at 0.026 AU; about 1.0-1.4 at 0.034)
  mars:    { name: '火星',   en: 'Mars',    a: 1.52368, r: 0.026, soi: 0.200, mu: 0.055, tint: '#e8794f' },
  jupiter: { name: '木星',   en: 'Jupiter', a: 5.20260, r: 0.320, soi: 2.000, mu: 3.5,   tint: '#d9b38c', bands: true },
  saturn:  { name: '土星',   en: 'Saturn',  a: 9.55491, r: 0.270, soi: 1.800, mu: 1.8,   tint: '#e6cf9a', ring: true },
  uranus:  { name: '天王星', en: 'Uranus',  a: 19.2184, r: 0.150, soi: 2.300, mu: 1.0,   tint: '#9be0e6' },
  neptune: { name: '海王星', en: 'Neptune', a: 30.1104, r: 0.145, soi: 2.400, mu: 1.0,   tint: '#5f86e6' },
};

/* Default heliocentric longitude (degrees) at t = 0. Earth always starts at 0 deg = right of the
 * Sun on screen, moving up: "drag along Earth's motion" therefore means "drag up". */
const DEFAULT_PHASE_DEG = {
  mercury: 215, venus: 130, earth: 0, mars: 300, jupiter: 150, saturn: 40, uranus: 250, neptune: 320,
};

const TAPER = 0.28;   // fraction of the ring over which gravity fades to zero (smooth force)

/* `mu` is the mass of what everything orbits (1 = the Sun). With mu = 1 the factors below are exact
 * multiplications by one, so every existing trajectory stays bit-identical. */
function makeBody(id, def, phase0, mu) {
  const a = def.a, root = Math.sqrt(mu || 1);
  // Kepler III, circular orbit. A `static` body (a wormhole mouth: a door, not a world) stands still.
  const omega = a > 0 && !def.static ? (TAU * root) / (a * Math.sqrt(a)) : 0;
  const soi = def.soi || 0;
  return {
    id, name: def.name || id, en: def.en || id, a, omega, phase0,
    mu: def.mu || 0, soi, soi2: soi * soi,
    taper0: soi * (1 - TAPER), taperInv: soi > 0 ? 1 / (soi * TAPER) : 0,
    r: def.r, r2: def.r * def.r, hit2: (def.r + 0.006) * (def.r + 0.006), near2: (3 * def.r) * (3 * def.r),
    hill: a > 0 && def.mu ? a * dcbrt(def.mu / (3 * GM_SUN * (mu || 1))) : 0,
    kms: a * omega * KMS,                                     // orbital speed in km/s (display)
    tint: def.tint, bands: !!def.bands, ring: !!def.ring, home: !!def.home,
    small: !!def.small, isStatic: !!def.static, wormhole: !!def.wormhole, door: !!def.door, guide: def.guide || null,
    blackHole: !!def.blackHole, disk: def.disk || 0,
    // relay chapter: a launch marker with a state of its own (no orbit), unused elsewhere
    pos0: def.pos0 || null, vel0: def.vel0 || null,
  };
}

function normObjective(obj) {
  if (!obj) return { steps: [{ type: 'escape' }], label: obj };
  // `stop`: the footage ends the moment this step is done (an arrival is a landing: nothing is left
  // to film, and the probe must not be seen ploughing into the planet it has just reached)
  const steps = (obj.type === 'sequence' ? obj.steps : [obj]).map(s => ({
    type: s.type, target: s.target || null, maxDist: s.maxDist != null ? s.maxDist : null,
    maxRel: s.maxRel != null ? s.maxRel : null,
    require: s.require ? s.require.slice() : null, stop: !!s.stop,
  }));
  return { steps, raw: obj };
}

const cache = new WeakMap();

/** Resolves a plain level definition into the arrays the integrator loops over. Cached per level object. */
function compileLevel(level) {
  const hit = cache.get(level);
  if (hit) return hit;
  // What everything orbits. By default the Sun; a black hole has a mass of its own, a horizon the
  // size of the disc that is drawn, and (optionally) an accretion disk out to `disk`: the glowing
  // ring is hot plasma, so it is where a probe dies, not the dark shadow in the middle of it.
  const star = level.star || {};
  const mu = star.mu != null ? star.mu : 1;
  const phaseOf = id => {
    if (level.phasesRad && level.phasesRad[id] != null) return level.phasesRad[id];
    return ((level.phases && level.phases[id] != null ? level.phases[id] : (DEFAULT_PHASE_DEG[id] || 0))) * DEG;
  };
  const bodies = [];
  const byId = {};
  for (const id of level.bodies || []) {
    const def = (level.custom && level.custom[id]) || CATALOG[id];
    if (!def) throw new Error('unknown body: ' + id);
    const b = makeBody(id, def, phaseOf(id), mu);
    bodies.push(b);
    byId[id] = b;
  }
  // The launch pad may also be a bare marker without a gravity ring (test levels, analytic benchmarks).
  const idL = level.launch || 'earth';
  let launch = byId[idL];
  if (!launch && ((level.custom && level.custom[idL]) || CATALOG[idL])) {
    const def = Object.assign({}, (level.custom && level.custom[idL]) || CATALOG[idL], { soi: 0, mu: 0 });
    launch = makeBody(idL, def, phaseOf(idL), mu);
  }
  if (!launch) launch = byId.earth;
  if (!launch) throw new Error('level has no launch body: ' + level.id);
  let escapeR = 0;
  for (const b of bodies) escapeR = Math.max(escapeR, b.a + b.soi);
  const sunR = level.sunR != null ? level.sunR : star.r != null ? star.r : CATALOG.sun.r;   // drawn radius
  const killR = star.disk != null ? star.disk : sunR;                                      // where a probe dies
  const sunDef = Object.assign({}, CATALOG.sun, { r: sunR, blackHole: !!star.blackHole, disk: killR });
  if (star.name) sunDef.name = star.name;
  if (star.en) sunDef.en = star.en;
  if (star.tint) sunDef.tint = star.tint;
  const compiled = {
    id: level.id,
    bodies, byId, launch, mu,
    sun: makeBody('sun', sunDef, 0, mu),                                                  // display record for the renderer
    blackHole: !!star.blackHole,
    // Time runs slow deep in a gravity well. Measured on the probe (its own, "ship" clock) against
    // the clock far from the hole ("Earth time" = the mission clock). The amount is dramatised and
    // labelled as such: the true factor is sqrt(1 - R/r), here it is (1 - R/r)^2.
    dilate: star.blackHole ? { R: sunR } : null,
    fuel: level.fuel,
    maxCorr: level.corrections || 0,
    tMax: level.timeLimit || 20,
    objective: normObjective(level.objective),
    escapeR: escapeR + 0.02,                       // beyond every ring: nothing can deflect us any more
    codaR: level.codaR || escapeR * 2.2,           // how far the escape cinematic keeps flying
    codaYears: level.codaYears != null ? level.codaYears : 0.12,
    sunR, killR,
    relay: level.model === 'relay',
  };
  cache.set(level, compiled);
  return compiled;
}

module.exports = { CATALOG, DEFAULT_PHASE_DEG, makeBody, compileLevel, TAPER };
