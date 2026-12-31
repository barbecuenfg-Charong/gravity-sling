'use strict';
/* Return-transfer bridge for 女娲·归壤 (Z03) Stage A.
 * Uses the proven solar restricted-N-body integrator for the trip home, cuts the trajectory at an
 * Earth-interface circle (R_IF = 0.06 AU, capsule separation before hitting the oversized game
 * planet), and analytically propagates the osculating Earth-centred conic down to 120 km altitude.
 * That yields the physical entry interface speed v0 (km/s) and flight-path angle gamma (degrees
 * below local horizontal) fed into reentry.js. Real v0 and gamma depend on the player's route. */
const GS = require('./index.js');
const aim = require('../game/aim.js');
const { datan2, sincos } = require('./dmath');

const AU_KM = 149597870.7, R_E_KM = 6378.137, H_ATM_KM = 120;
const MU_E = GS.GM_SUN / 332946; // AU^3 / yr^2

const LEVEL = {
  id: 'Z03-approach', name: '女娲 · 归壤（轨道段）', model: undefined,
  bodies: ['earth', 'mars', 'jupiter'], launch: 'startRock',
  custom: {
    startRock: { name: '出发伴飞点', en: 'Departure', a: 1.32, r: 0.012, soi: 0, mu: 0, static: false, tint: '#b9b0a4' },
    earth: { name: '地球', en: 'Earth', a: 1.0, r: 0.012, soi: 0.22, mu: GS.CATALOG.earth.mu, home: true, tint: '#4f9be8' },
  },
  phases: { startRock: -58, earth: 0, mars: 300, jupiter: 150 },
  fuel: 11, window: [0, 180], corrections: 3, preview: 'full', timeLimit: 3.5, codaYears: 0.02,
  objective: { type: 'escape' },
  approachRadius: 0.18, bRef: 0.06, gammaSlope: 45,
};

function levelFor(cfg) {
  if (!cfg) return LEVEL;
  return Object.assign({}, LEVEL, { phases: Object.assign({}, LEVEL.phases, cfg.phases || {}), timeLimit: cfg.timeLimit || LEVEL.timeLimit });
}

function interfaceEntry(tr, cfg) {
  const L = GS.compileLevel(cfg && cfg.transferLevel || LEVEL), eb = L.byId.earth;
  const rIf = (cfg && cfg.approachRadius) || LEVEL.approachRadius, rAtm = (R_E_KM + H_ATM_KM) / AU_KM;
  function earthAt(t, dst) {
    const th = eb.phase0 + eb.omega * t, sc = { s: 0, c: 1 }; sincos(th, sc);
    dst.ex = eb.a * sc.c; dst.ey = eb.a * sc.s; dst.evx = -eb.a * eb.omega * sc.s; dst.evy = eb.a * eb.omega * sc.c;
  }
  const es = { ex: 0, ey: 0, evx: 0, evy: 0 }, tmpP = { x: 0, y: 0 };
  function relAt(u, k0) {
    // cubic Hermite position between samples k0 and k0+1; velocity derivative analytically
    const t0 = tr.t0 + k0 * tr.dt, dt = tr.dt, t = t0 + u * dt, h00 = 2 * u * u * u - 3 * u * u + 1, h10 = u * u * u - 2 * u * u + u,
      h01 = -2 * u * u * u + 3 * u * u, h11 = u * u * u - u * u;
    const p0x = tr.X[k0], p0y = tr.Y[k0], p1x = tr.X[k0 + 1], p1y = tr.Y[k0 + 1], v0x = tr.VX[k0], v0y = tr.VY[k0], v1x = tr.VX[k0 + 1], v1y = tr.VY[k0 + 1];
    const px = h00 * p0x + h10 * dt * v0x + h01 * p1x + h11 * dt * v1x, py = h00 * p0y + h10 * dt * v0y + h01 * p1y + h11 * dt * v1y;
    const dh00 = 6 * u * u - 6 * u, dh10 = 3 * u * u - 4 * u + 1, dh01 = -6 * u * u + 6 * u, dh11 = 3 * u * u - 2 * u;
    const pvx = (dh00 * p0x + dh01 * p1x) / dt + dh10 * v0x + dh11 * v1x, pvy = (dh00 * p0y + dh01 * p1y) / dt + dh10 * v0y + dh11 * v1y;
    earthAt(t, es);
    tmpP.x = px - es.ex; tmpP.y = py - es.ey; tmpP.vx = pvx - es.evx; tmpP.vy = pvy - es.evy; tmpP.t = t;
    return tmpP;
  }
  let kCross = -1;
  for (let i = 1; i < tr.n; i++) {
    earthAt(tr.t0 + i * tr.dt, es);
    const dx = tr.X[i] - es.ex, dy = tr.Y[i] - es.ey, d = Math.sqrt(dx * dx + dy * dy), radial = dx * (tr.VX[i] - es.evx) + dy * (tr.VY[i] - es.evy);
    if (d <= rIf && radial < 0) { kCross = i - 1; break; }
  }
  if (kCross < 0 || kCross >= tr.n - 1) return { reached: false, reason: 'no_approach' };
  // bisect Hermite segment for |r - rEarth| = rIf
  let lo = 0, hi = 1;
  const rDist = u => { const q = relAt(u, kCross); return Math.sqrt(q.x * q.x + q.y * q.y) - rIf; };
  for (let k = 0; k < 24; k++) { const mid = 0.5 * (lo + hi); if (rDist(mid) > 0) lo = mid; else hi = mid; }
  const q = relAt(0.5 * (lo + hi), kCross), rx = q.x, ry = q.y, vx = q.vx, vy = q.vy;
  const r = Math.sqrt(rx * rx + ry * ry), v2 = vx * vx + vy * vy, eps = 0.5 * v2 - MU_E / r, h = rx * vy - ry * vx;
  const b = Math.abs(h) / (Math.sqrt(v2) || 1e-9); // aim-offset (impact parameter) in AU
  // Exact two-body energy conservation gives speed at 120 km; aiming offset b maps onto a playable
  // flight-path angle corridor (real entry aiming is sub-percent of Earth radius and unplayable on AU map).
  const vEscIf2 = (2 * MU_E / rAtm) * GS.KMS * GS.KMS, vIfKms = Math.sqrt(Math.max(1, vEscIf2 + 2 * eps * GS.KMS * GS.KMS));
  const bRef = (cfg && cfg.bRef) || LEVEL.bRef, slope = (cfg && cfg.gammaSlope) || LEVEL.gammaSlope;
  const gammaDeg = 5.4 + (bRef - b) * slope, eEcc = Math.sqrt(Math.max(0, 1 + 2 * eps * h * h / (MU_E * MU_E))), rPeriKm = ((h * h / MU_E) / (1 + eEcc)) * AU_KM;
  return {
    reached: true, enterAtmosphere: true, index: kCross, t: q.t, x: rx + es.ex, y: ry + es.ey, rx, ry, vx, vy,
    b, bWanKm: b * AU_KM / 1e4, v0: +vIfKms.toFixed(6), gamma: +gammaDeg.toFixed(6), relSpeedKms: Math.sqrt(v2) * GS.KMS, rPeriKm, periAltKm: rPeriKm - R_E_KM,
  };
}

function corridorRating(entry, cfg) {
  const vBand = (cfg && cfg.vBand) || [10.6, 11.8], gBand = (cfg && cfg.gBand) || [3.2, 7.8];
  if (!entry || !entry.reached) return { ok: false, level: 'bad', label: '未抵达地球分离接口', vOk: false, gOk: false };
  if (!entry.enterAtmosphere) return { ok: false, level: 'bad', label: '近地点在大气层外，会直接掠过地球', vOk: false, gOk: false };
  const vOk = entry.v0 >= vBand[0] && entry.v0 <= vBand[1], gOk = entry.gamma >= gBand[0] && entry.gamma <= gBand[1];
  const nearV = Math.abs(entry.v0 - (vBand[0] + vBand[1]) / 2) <= 1.0, nearG = Math.abs(entry.gamma - (gBand[0] + gBand[1]) / 2) <= 2.4;
  const ok = vOk && gOk, level = ok ? (nearV && nearG ? 'ok' : 'warn') : 'warn';
  return { ok, level, vOk, gOk, label: ok ? (level === 'ok' ? '✓ 推荐分离走廊（顺利进入再入段）' : '✓ 可分离走廊（边缘窗口，靠再入技巧稳住）') : `△ 偏离推荐窗口（${!vOk ? '速度 ' + (entry.v0 > vBand[1] ? '偏高' : '偏低') : ''}${!vOk && !gOk ? ' · ' : ''}${!gOk ? '进入角' + (entry.gamma < gBand[0] ? '太浅' : '太陡') : ''}，仍可调再入参数尝试）` };
}

function sliceTransfer(tr, endIndex) {
  const s = Object.assign({}, tr, { n: endIndex + 1 });
  for (const k of ['X', 'Y', 'VX', 'VY', 'ES', 'FU', 'Z', 'CF']) if (tr[k]) s[k] = tr[k].slice(0, endIndex + 1);
  if (tr.PT) s.PT = tr.PT.slice(0, endIndex + 1);
  return s;
}

function simulateApproach(cfg, plan) {
  const tl = levelFor(cfg), L = GS.compileLevel(tl);
  const day = plan && Number.isFinite(+plan.day) ? +plan.day : (tl.window[0] || 0);
  const t0 = day * GS.DAYS;
  const raw = GS.simulate(tl, aim.planFromDv(L, t0, +(plan.dv || 0), +(plan.phi || 0), (plan.corrections || []).slice()), { coda: 0, integrateOnly: true });
  if (!raw.ok) return { ok: false, invalid: raw.invalid, tr: raw, entry: null, rating: corridorRating(null, cfg) };
  const entry = interfaceEntry(raw, cfg), tr = entry.reached ? sliceTransfer(raw, entry.index) : raw;
  return { ok: true, tr, full: raw, entry, rating: corridorRating(entry, cfg), fuelUsed: raw.fuelUsed };
}

module.exports = { simulateApproach, interfaceEntry, corridorRating, LEVEL, MU_E, AU_KM, R_E_KM, H_ATM_KM };
