'use strict';
/* Cross-engine deterministic sin/cos.
 *
 * Math.sin / Math.cos are allowed to differ in the last bit between JavaScript engines, and a
 * slingshot flyby amplifies such differences. Replays, solver output and Par values are only
 * trustworthy if the kernel is bit-identical everywhere, so everything that feeds the integration
 * (planet positions, launch direction, Hill radii, plan angles) uses only + - * / and sqrt
 * (IEEE-754 double, exact rounding, no libm): Cody-Waite reduction by pi/2 (exact for the
 * arguments that occur here, |x| < 2^19 * pi/2) followed by Taylor series on [-pi/4, pi/4].
 * Measured 2026-12-07 on this machine: Math.sin/cos/atan2/atan/asin/acos/exp/log/cbrt all differ
 * between the V8 of Chrome 158 and that of Node 22; sqrt, round, trunc, fround, hypot agree. */

const PIO2_1 = 1.57079632673412561417e+00;   // pi/2 rounded to its first 33 bits
const PIO2_1T = 6.07710050650619224932e-11;  // pi/2 - PIO2_1, to double precision
const INV_PIO2 = 6.36619772367581382433e-01; // 2/pi

function sinPoly(x) {
  const z = x * x;
  return x + x * z * (-1 / 6 + z * (1 / 120 + z * (-1 / 5040 + z * (1 / 362880 + z * (-1 / 39916800 +
    z * (1 / 6227020800 + z * (-1 / 1307674368000 + z * (1 / 355687428096000))))))));
}

function cosPoly(x) {
  const z = x * x;
  return 1 - z / 2 + z * z * (1 / 24 + z * (-1 / 720 + z * (1 / 40320 + z * (-1 / 3628800 +
    z * (1 / 479001600 + z * (-1 / 87178291200 + z * (1 / 20922789888000 - z / 6402373705728000)))))));
}

/** Writes sin(x) to out.s and cos(x) to out.c. */
function sincos(x, out) {
  const n = Math.round(x * INV_PIO2);
  const y = (x - n * PIO2_1) - n * PIO2_1T;
  const s = sinPoly(y), c = cosPoly(y);
  switch (n & 3) {
    case 0: out.s = s; out.c = c; break;
    case 1: out.s = c; out.c = -s; break;
    case 2: out.s = -s; out.c = -c; break;
    default: out.s = -c; out.c = s; break;
  }
  return out;
}

const dsin = x => sincos(x, { s: 0, c: 0 }).s;
const dcos = x => sincos(x, { s: 0, c: 0 }).c;

/** Cube root from arithmetic only: libm's cbrt may differ in the last bit between engines, and the
 *  Hill radius it produces decides whether an orbit counts as captured. */
function dcbrt(x) {
  if (!isFinite(x)) return x;                          // +-Infinity, NaN: never scaled, never looped on
  if (!(x > 0)) return x < 0 ? -dcbrt(-x) : x;        // 0, -0 and NaN pass through
  let k = 0;
  while (x >= 4) { x /= 8; k++; }                     // scale by exact powers of 8: into [0.5, 4)
  while (x < 0.5) { x *= 8; k--; }
  let y = 1 + (x - 1) / 3;                            // first-order guess, at most a quarter off
  for (let i = 0; i < 6; i++) y -= (y - x / (y * y)) / 3;   // Newton: error squares every pass
  while (k > 0) { y *= 2; k--; }
  while (k < 0) { y /= 2; k++; }
  return y;
}

const HALF_PI = Math.PI / 2, QUARTER_PI = Math.PI / 4;

/** atan2 for plan angles and orbit read-outs: libm's version is not engine-independent. */
function datan2(y, x) {
  if (y === 0) return x >= 0 ? 0 : Math.PI;
  if (x === 0) return y > 0 ? HALF_PI : -HALF_PI;
  const ax = Math.abs(x), ay = Math.abs(y);
  let u = Math.min(ax, ay) / Math.max(ax, ay);      // tan of the angle to the nearer axis, [0, 1]
  const reflect = u > 0.41421356237309503;          // tan(pi/8)
  if (reflect) u = (1 - u) / (1 + u);               // pi/4 - atan(u)
  // halve the argument twice: atan(t) = 2 atan(t / (1 + sqrt(1 + t^2)))
  u /= 1 + Math.sqrt(1 + u * u);
  u /= 1 + Math.sqrt(1 + u * u);
  const z = u * u;
  const p = 1 - z / 3 + z * z / 5 - z * z * z / 7 + z * z * z * z / 9 - z * z * z * z * z / 11 +
    z * z * z * z * z * z / 13 - z * z * z * z * z * z * z / 15 + z * z * z * z * z * z * z * z / 17;
  let a = 4 * u * p;
  if (reflect) a = QUARTER_PI - a;
  let base = ay <= ax ? a : HALF_PI - a;
  if (x < 0) base = Math.PI - base;
  return y < 0 ? -base : base;
}

module.exports = { sincos, dsin, dcos, datan2, dcbrt };
