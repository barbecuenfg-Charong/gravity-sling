'use strict';
/* Units and fixed constants of the trajectory kernel.
 * Everything inside src/core is expressed in AU / year / solar masses and never touches the DOM,
 * the clock or a random source. km/s only exists at the edges (fuel, HUD). */
const TAU = Math.PI * 2;
const GM_SUN = TAU * TAU;        // 39.4784176 AU^3/yr^2  (Kepler's third law with a=1 AU, T=1 yr)
const KMS = 4.740570;            // 1 AU/yr in km/s (Julian year of 365.25 d)
const DT_BASE = 1 / 1410;        // fixed base step, about 6.21 h; every sample of a trajectory sits on this grid
const DAYS = 1 / 365.25;
const DEG = Math.PI / 180;

module.exports = { TAU, GM_SUN, KMS, DT_BASE, DAYS, DEG };
