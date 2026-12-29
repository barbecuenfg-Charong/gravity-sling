'use strict';
/* Closed-form reference cases. They are not gameplay: they are the rulers the integrator and the
 * flyby ledger are checked against, and the source of two of the in-game knowledge cards. */
const { GM_SUN } = require('./units');

/** Speed that keeps a circular orbit of radius a (AU/yr). */
const vCirc = a => Math.sqrt(GM_SUN / a);
/** Speed needed at radius a to escape the Sun (AU/yr). */
const vEsc = a => Math.sqrt(2 * GM_SUN / a);

/** Hohmann transfer between two circular radii: tangent burns, half an ellipse.
 *  dv1 is taken at r1 (heliocentric change), dv2 at r2; time is half the transfer period. */
function hohmann(r1, r2) {
  const at = 0.5 * (r1 + r2);
  const v1 = Math.sqrt(GM_SUN * (2 / r1 - 1 / at));
  const v2 = Math.sqrt(GM_SUN * (2 / r2 - 1 / at));
  return { dv1: v1 - vCirc(r1), dv2: vCirc(r2) - v2, time: 0.5 * Math.pow(at, 1.5), a: at };
}

/** Physics-competition benchmark kept from the design docs (elastic collision as a sling).
 *  A craft on a circular orbit of radius r0 fires tangentially, coasts to the apoapsis of the
 *  transfer ellipse at 6 r0 and is rear-ended by a much heavier body orbiting there at circular
 *  speed. One-dimensional elastic collision, asteroid mass -> infinity: v' = 2 va - v.
 *  Analytic (in units of v0): burn 6/√21 ≈ 1.309, apoapsis 1/√21 ≈ 0.218, v' ≈ 0.598 > v_esc ≈ 0.577.
 *  E1 = kinetic energy the burn adds, E2 = kinetic energy a direct escape burn would add: E1/E2 = 5/7. */
function collisionBenchmark() {
  const v0 = 1, k = 6;
  const va = v0 / Math.sqrt(k);
  const at = 0.5 * (1 + k);
  const v1 = Math.sqrt(2 - 1 / at) * v0;       // tangential burn speed at r0
  const v = Math.sqrt(2 / k - 1 / at) * v0;    // apoapsis speed of the transfer ellipse
  const vOut = 2 * va - v;                     // heavy-body elastic collision
  const vEscape = Math.sqrt(2 / k) * v0;       // escape speed at 6 r0
  const E1 = 0.5 * (v1 * v1 - v0 * v0);
  const E2 = 0.5 * (2 * v0 * v0 - v0 * v0);
  return {
    burn: v1, apoSpeed: v, asteroidSpeed: va, vOut, vEscape, escapes: vOut > vEscape,
    E1, E2, energyRatio: E1 / E2, saved: 1 - E1 / E2,
  };
}

/** Ideal gravity assist: deflection and heliocentric speed change for a flyby with asymptote
 *  speed vinf (km/s) past a planet moving at V (km/s), closest approach rp inside the ring.
 *  Planet-frame speed is conserved; only its direction turns. */
function idealFlyby(vinf, V, muAu, rp) {
  const vi = vinf / 4.740570;                   // AU/yr
  const sinHalf = 1 / (1 + rp * vi * vi / muAu);
  const turn = 2 * Math.asin(Math.max(0, Math.min(1, sinHalf)));
  return { turn, maxGain: 2 * V * Math.sin(turn / 2) };
}

module.exports = { vCirc, vEsc, hohmann, collisionBenchmark, idealFlyby };
