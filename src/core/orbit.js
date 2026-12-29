'use strict';
/* Conic (two-body) elements and the progress metric shared by diagnostics and the solver. */
const { TAU } = require('./units');

/** Osculating conic of a massless body around a point mass `mu`. Works for any frame (heliocentric
 *  or planet-centric) as long as position and velocity are expressed relative to the same centre. */
function conic(mu, x, y, vx, vy) {
  const r2 = x * x + y * y, r = Math.sqrt(r2), v2 = vx * vx + vy * vy;
  const E = 0.5 * v2 - mu / r;
  const h = x * vy - y * vx;
  const rv = x * vx + y * vy;
  const ex = ((v2 - mu / r) * x - rv * vx) / mu;
  const ey = ((v2 - mu / r) * y - rv * vy) / mu;
  const e = Math.sqrt(ex * ex + ey * ey);
  const p = h * h / mu;
  const bound = E < 0;
  const a = bound ? -mu / (2 * E) : Infinity;
  return {
    E, e, h, a, p,
    q: e < 1 ? p / (1 + e) : p,                     // periapsis
    Q: bound ? p / (1 - e) : Infinity,              // apoapsis
    period: bound ? TAU * Math.sqrt(a * a * a / mu) : Infinity,
    bound,
  };
}

module.exports = { conic };
