'use strict';
/* Versioned local save: progress (stars and best fuel per level), settings, unlocked knowledge cards,
 * and the relay chapter's records (achievements, personal best plans, the photo, the last flights).
 * localStorage on file:// is browser-specific, so every access is guarded and the game runs
 * fine without it. A save can be exported to / imported from a base64 code.
 * Everything that enters the game (disk, pasted code) goes through normalize(): the game then never
 * sees a missing field, a string where a number belongs, or the null that JSON makes of Infinity.
 * A save written before the relay chapter existed simply has no `relay` section: normalize() adds
 * an empty one and the classic progress is kept as it was. */
const KEY = 'gravity-sling.save';
const VERSION = 1;
/* Rules version of the relay chapter's records. A save from another rule set keeps its
 * achievements (they are about what happened) but not plans tuned to numbers that no longer apply. */
const RELAY_RULES = 1;
const ACHIEVEMENT_IDS = ['assist', 'letter', 'double', 'solo'];
const CHINA_RULES = 1;
const CHINA_FEAT_IDS = ['companion', 'gather', 'return', 'skip', 'anchor_best'];

function blank() {
  return { version: VERSION, progress: {}, settings: { sound: true, reducedMotion: false }, cards: [], seenBrief: [],
    relay: { rules: RELAY_RULES, achievements: [], best: {}, photo: {}, last: {} },
    china: { rules: CHINA_RULES, feats: [], best: {}, records: {} } };
}

function valid(d) {
  return !!(d && typeof d === 'object' && d.version === VERSION && d.progress && typeof d.progress === 'object');
}

const whole = v => { const n = Math.floor(+v); return n > 0 && isFinite(n) ? n : 0; };
const num = v => typeof v === 'number' && isFinite(v);

/** { level id: plan } where a plan is { theta, day, k, years[, dist] }: anything else is dropped. */
function plans(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const id of Object.keys(src)) {
    const p = src[id];
    if (!p || typeof p !== 'object' || !num(p.theta) || !num(p.day) || !num(p.k) || !num(p.years)) continue;
    out[id] = { theta: p.theta, day: p.day, k: p.k, years: p.years, dist: num(p.dist) ? p.dist : null };
  }
  return out;
}

/** The save in the shape the game expects. A level's best fuel is written only once it has one:
 *  it used to be seeded with Infinity, which JSON stores as null, and after a reload a failed
 *  mission plus a success read as a best of 0. */
function normalize(d) {
  const s = d.settings && typeof d.settings === 'object' ? d.settings : {};
  const ids = x => (Array.isArray(x) ? x.filter(v => typeof v === 'string') : []);
  const out = { version: VERSION, progress: {}, settings: { sound: s.sound !== false, reducedMotion: s.reducedMotion === true },
    cards: ids(d.cards), seenBrief: ids(d.seenBrief) };
  for (const id of Object.keys(d.progress)) {
    const p = d.progress[id];
    if (!p || typeof p !== 'object') continue;
    const rec = { stars: Math.min(3, whole(p.stars)), tries: whole(p.tries) }, best = +p.bestFuel;
    if (isFinite(best) && best > 0) rec.bestFuel = best;             // a success always costs some fuel
    out.progress[id] = rec;
  }
  const rv = d.relay && typeof d.relay === 'object' ? d.relay : {};
  const sameRules = rv.rules === RELAY_RULES;
  const hadPlans = !!(rv.best && Object.keys(rv.best).length || rv.photo && Object.keys(rv.photo).length);
  out.relay = {
    rules: RELAY_RULES,
    achievements: ids(rv.achievements).filter(a => ACHIEVEMENT_IDS.includes(a)),
    best: sameRules ? plans(rv.best) : {}, photo: sameRules ? plans(rv.photo) : {},
    last: plans(rv.last),
  };
  if (!sameRules && hadPlans) out.relay.reset = true;     // said once to the player: records made under other rules
  const cv = d.china && typeof d.china === 'object' ? d.china : {}, csame = cv.rules === CHINA_RULES;
  const cleanMap = src => { const o = {}; if (!src || typeof src !== 'object') return o; for (const k of Object.keys(src)) if (src[k] && typeof src[k] === 'object') o[k] = src[k]; return o; };
  out.china = { rules: CHINA_RULES, feats: ids(cv.feats).filter(f => CHINA_FEAT_IDS.includes(f)),
    best: csame ? cleanMap(cv.best) : {}, records: cleanMap(cv.records) };
  return out;
}

/** The save as stored. `info.broken` is set when something was stored but could not be read: the
 *  unreadable text is handed back in `info.raw` so the caller can keep a copy before anything
 *  overwrites it, and the game starts from a fresh save for this session. */
function load(storage, info) {
  try {
    const raw = storage && storage.getItem(KEY);
    if (!raw) return blank();
    let d = null;
    try { d = JSON.parse(raw); } catch (e) { d = null; }
    if (!valid(d)) { if (info) { info.broken = true; info.raw = raw; } return blank(); }
    return normalize(d);
  } catch (e) {
    return blank();
  }
}

function store(data, storage) {
  try {
    if (storage) storage.setItem(KEY, JSON.stringify(data));
    return true;
  } catch (e) {
    return false;
  }
}

function encode(data) {
  const json = JSON.stringify(data);
  if (typeof btoa === 'function') {
    const bytes = unescape(encodeURIComponent(json));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes.charCodeAt(i));
    return btoa(bin);
  }
  return Buffer.from(json, 'utf8').toString('base64');
}

function decode(code) {
  const b64 = String(code || '').replace(/\s+/g, '');
  let json;
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      json = new TextDecoder('utf-8').decode(bytes);
    } else {
      json = Buffer.from(b64, 'base64').toString('utf8');
    }
  } catch (e) {
    throw new Error('不是完整的存档码，请重新复制粘贴');
  }
  let d;
  try { d = JSON.parse(json); } catch (e) { throw new Error('不是完整的存档码，请重新复制粘贴'); }
  if (!valid(d)) throw new Error('存档码版本不符或已损坏');
  return normalize(d);
}

/** Records one finished mission. Keeps the best stars and the lowest fuel per level. */
function record(data, levelId, rec) {
  const p = data.progress[levelId] || { stars: 0, tries: 0 };
  p.tries++;
  if (rec.success) {
    p.stars = Math.max(whole(p.stars), whole(rec.stars));
    // the relay chapter reports no fuel here (its best plan is kept under `relay.best`): 0 must not become a record
    if (rec.fuelUsed > 0) {
      const best = Math.min(typeof p.bestFuel === 'number' && p.bestFuel > 0 ? p.bestFuel : Infinity, rec.fuelUsed);
      if (isFinite(best)) p.bestFuel = best;
    }
  }
  data.progress[levelId] = p;
  return p;
}

module.exports = { KEY, VERSION, CHINA_RULES, CHINA_FEAT_IDS, blank, normalize, load, store, encode, decode, record };
