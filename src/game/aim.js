'use strict';
/* The player's drag, expressed as a burn. A drag never sets a raw heliocentric vector: it sets a
 * delta-v relative to the home planet's motion, `dvKms` km/s leaning `phiDeg` degrees away from
 * prograde (positive = outward / clockwise on screen). One implementation is shared by the UI,
 * the solver and the tests, so a replay always rebuilds the exact same plan. */
const { KMS, DEG } = require('../core/units');
const { sincos, datan2 } = require('../core/dmath');
const SC = { s: 0, c: 1 };

/** Prograde / outward unit vectors and the state of the home planet at launch time t0. */
function launchFrame(L, t0) {
  const b = L.launch;
  sincos(b.phase0 + b.omega * t0, SC);
  const s = SC.s, c = SC.c;
  return {
    theta: b.phase0 + b.omega * t0,
    et: [-s, c], er: [c, s],                      // along the motion, away from the Sun
    pos: [b.a * c, b.a * s],
    vel: [-b.a * b.omega * s, b.a * b.omega * c],
    vkms: b.kms,
  };
}

function planFromDv(L, t0, dvKms, phiDeg, corrections) {
  const f = launchFrame(L, t0);
  const phi = phiDeg * DEG, d = dvKms / KMS;
  sincos(phi, SC);
  const cp = SC.c, sp = SC.s;
  const vx = f.vel[0] + d * (cp * f.et[0] + sp * f.er[0]);
  const vy = f.vel[1] + d * (cp * f.et[1] + sp * f.er[1]);
  // the launch velocity travels as a vector: a detour through speed + libm atan2 would feed an
  // engine-dependent last bit into the initial state, and a slingshot amplifies exactly that
  return { t0, speed: Math.sqrt(vx * vx + vy * vy), angle: datan2(vy, vx), vx, vy, corrections: corrections || [] };
}

/** Inverse of planFromDv for display: burn magnitude and lean of a launch plan. */
function dvOfPlan(L, plan) {
  const f = launchFrame(L, plan.t0);
  let vx = plan.vx, vy = plan.vy;
  if (vx == null || vy == null) { sincos(plan.angle, SC); vx = plan.speed * SC.c; vy = plan.speed * SC.s; }
  const dvx = vx - f.vel[0], dvy = vy - f.vel[1];
  const along = dvx * f.et[0] + dvy * f.et[1], out = dvx * f.er[0] + dvy * f.er[1];
  return { dv: Math.sqrt(dvx * dvx + dvy * dvy) * KMS, phi: datan2(out, along) / DEG };
}

module.exports = { launchFrame, planFromDv, dvOfPlan };
