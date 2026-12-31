'use strict';
/* Game flow: title (live demo) -> star map -> briefing -> planning -> flight -> verdict.
 * The trajectory is always computed first and then played back, so playback speed never touches
 * physics; a mid-flight burn simply recomputes the plan from launch (bit-identical prefix). */
const GS = require('./core/index.js');
const aimMod = require('./game/aim.js');
const { LEVELS, byId, starsFor, starsForFuel, threeStarBar, prevInTrack, nextInTrack, trackKey, levelUnlocked: levelUnlockedForSave } = require('./game/levels.js');
const saveMod = require('./game/save.js');
const { diagnose, targetOf } = require('./game/diagnose.js');
const { createRenderer } = require('./render/draw.js');
const { createUI } = require('./ui/hud.js');
const { Sfx } = require('./audio/audio.js');
const relayMod = require('./game/relayFlow.js');
const chinaMod = require('./game/chinaFlow.js');
const { drawChinaPoster } = require('./game/chinaPoster.js');
const { guideFor } = require('./game/guides.js');

const DAY = GS.DAYS, KMS = GS.KMS, TAU = GS.TAU;
const qs = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const SC = { s: 0, c: 1 }, TMP = {};
const NAME = id => (GS.CATALOG[id] && GS.CATALOG[id].name) || (id === 'sun' ? '太阳' : id);
/* What a body is called in the open level: the level's own names first (a custom asteroid, and the
 * thing everything orbits when it is not the Sun — "卡冈图雅" in chapter 4). */
const bodyName = (L, id) => (L && id === 'sun') ? L.sun.name : (L && L.byId[id] ? L.byId[id].name : NAME(id));
const DAY_YR = 1 / 365.25;
/* Mission clock. Under six weeks a month is too coarse to read ("0 个月" used to sit on screen
 * for the first fortnight of every flight), so days are shown until then. */
const fmtTime = yr => {
  if (yr < 45 * DAY_YR) return `${Math.max(0, Math.round(yr / DAY_YR))} 天`;
  const mo = Math.round(yr * 12);
  if (yr < 1) return mo >= 12 ? '1 年' : `${Math.max(1, mo)} 个月`;
  const y = Math.floor(yr), m = Math.round((yr - y) * 12);
  return m === 12 ? `${y + 1} 年` : m ? `${y} 年 ${m} 个月` : `${y} 年`;
};
function storage() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } }

const root = document.getElementById('app');
let S;                       // game state (created in boot)
let ui, R, sfx, relay, china, flow;   // relay: G01-G05; china: Z02/Z03 custom flows; flow: unified custom-flow facade

// ---------------------------------------------------------------- state helpers
function isIPadUA() {
  if (typeof navigator === 'undefined') return false;
  return /iPad/.test(navigator.userAgent || '') || (/Macintosh/.test(navigator.userAgent || '') && (navigator.maxTouchPoints || 0) > 1);
}
function inTabletMode(w, h) {
  if (isIPadUA()) return true;
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer:coarse)').matches;
  if (!coarse) return false;
  return (w >= 700 && w <= 1440 && h >= 500) || (Math.min(w, h) >= 600 && Math.max(w, h) <= 1400);
}
function inMobileMode(w, h) {
  if (inTabletMode(w, h)) return false;             // iPad portrait stays in t-mode, never phone-compact m-mode
  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer:coarse)').matches;
  return w <= 700 || (coarse && h > w && w <= 960);
}
/** Free canvas rectangle between the measured flow-docked top bar and bottom control dock (tablet / phone mode). */
function safeFrame() {
  const W = R ? R.width : 768, H = R ? R.height : 1024;
  if (!S || !(S.mMode || S.tMode)) return { x: 0, y: 0, w: W, h: H, cx: W / 2, cy: H / 2 };
  const td = root.querySelector('#topDock'), bd = root.querySelector('#bottomDock');
  const y0 = td ? Math.min(H * 0.38, Math.max(0, td.getBoundingClientRect().bottom)) : 0;
  const y1 = bd ? Math.max(y0 + 100, Math.min(H, bd.getBoundingClientRect().top)) : H;
  return { x: 8, y: y0 + 4, w: W - 16, h: Math.max(90, y1 - y0 - 8), cx: W / 2, cy: (y0 + y1) / 2 };
}
function setScreen(name) {
  S.screen = name;
  if (S.mMode || S.tMode) S.camSnap = true;
  S.exitArm = 0;                                    // any screen change disarms the flight-exit confirmation
  const map = { title: 'scrTitle', map: 'scrMap', brief: 'scrBrief', result: 'scrResult' };
  const card = !!(S.modal || map[name]);            // a dialog is up: the in-flight HUD steps aside
  ui.show(S.modal || map[name] || null);
  ui.inLevel(!!S.level && !card);
  ui.mode(S.level && !card ? (name === 'aim' ? 'aim' : 'flight') : null);
  focusPrimary(name);
}
/** Keyboard/screen-reader landing spot after a screen change: the screen's main action, so Enter
 *  and Space do the obvious thing there instead of hitting whatever button happened to have focus
 *  (possibly one that is now hidden). The map is focused after it is re-rendered, in map(). */
function focusPrimary(name) {
  if (S.modal) {
    try {
      const msel = S.modal === 'scrGuide' ? '#btnGuideClose' : S.modal === 'scrSettings' ? '#btnSetClose' : S.modal === 'scrCards' ? '#btnCardsClose' : null;
      const mt = msel && root.querySelector(msel);
      if (mt) mt.focus({ preventScroll: true });
    } catch (e) { /* courtesy */ }
    return;
  }
  try {
    const sel = name === 'title' ? '#btnStart' : name === 'brief' ? '#btnBriefGo'
      : name === 'result' ? (ui.el.btnNext.style.display !== 'none' ? '#btnNext' : '#btnRetry') : null;
    const t = sel && root.querySelector(sel);
    if (t && t.focus) { t.focus({ preventScroll: true }); return; }
    const ae = document.activeElement;
    if (ae && ae.blur && /BUTTON|INPUT|TEXTAREA|SELECT/.test(ae.tagName || '')) ae.blur();
  } catch (e) { /* focus is a courtesy, never a reason to break the flow */ }
}
function setModal(name) { S.modal = name || null; setScreen(S.screen); }
function persist() {
  const ok = saveMod.store(S.save, storage());
  // the player is told once: a browser that refuses to keep the save must not silently lose it
  if (!ok && !S.storageWarned) { S.storageWarned = true; ui.toast('进度存不进这个浏览器（隐私模式或禁用了本地存储）：可用「设置 → 生成存档码」带走进度', 'warn', 9000); }
  return ok;
}
function decorOf(level) {
  // around another star there is no solar system to draw behind the level's own bodies
  if (level.star) return [];
  const ids = Object.keys(GS.CATALOG).filter(id => id !== 'sun' && !(level.bodies || []).includes(id) && !level.sandbox);
  return ids.map(id => GS.makeBody(id, GS.CATALOG[id], (GS.DEFAULT_PHASE_DEG[id] || 0) * GS.DEG));
}
/* Wording that follows the level: what the probe is launched from, what it orbits, what a crash into
 * the middle is called, and the word for a body's ring (a gravity ring, an arrival zone, a mouth). */
const isHole = L => !!(L && L.blackHole);
const launchName = () => (S.L.launch.name);
const crashText = o => (o.body === 'sun'
  ? (o.reason === 'disk' ? '✗ 会冲进吸积盘' : o.reason === 'horizon' ? '✗ 会越过事件视界' : '✗ 会被太阳烤化')
  : `✗ 会撞上${bodyName(S.L, o.body)}`);
const zoneWord = () => S.level.zoneWord || '引力圈';

function plan(extra) { return aimMod.planFromDv(S.L, S.t0Day * DAY, S.dv, S.phi, extra || S.corr); }
function setAim(dv, phi) {
  S.dv = clamp(dv, 0, S.level.fuel);
  S.phi = ((phi + 540) % 360) - 180;
  S.pvDirty = true;
}
function fuelPx() { return Math.min(118, Math.max(60, Math.min(R.width, R.height) * 0.165)); }
/* Stars are fuel measured against the family of successful plans, which the solver maps over the
 * whole plan space: two stars = no thriftier than the median success, three = inside its cheapest
 * quarter. ("The optimum plus a little" left three stars a third of a pixel wide in the first level.)
 * The rule itself is starsForFuel() in levels.js, shared with the tests. */

/** Throws away whatever drag is under way. Called whenever the screen is about to change: a drag
 *  that outlived its screen used to commit its burn there (and on the aim screen, to leave a burn
 *  in the plan that no control any longer showed). */
function cancelDrag() {
  const d = S.drag;
  if (!d) return;
  S.drag = null;
  if (d.kind === 'aim') { S.pvDirty = true; S.pvAt = 0; } else dropCorr(d);
}
/** A drafted burn that is not committed costs nothing, and the flight is left paused or playing
 *  exactly as it was before the probe was grabbed. */
function dropCorr(d) {
  S.preview = null; S.pvDirty = false;
  if (S.screen === 'flight' && S.traj) { S.playing = d.wasPlaying; if (!d.wasPlaying) showCurrentPreview(); }
}
/* Keyboard burn: the same draft as a pointer drag on the probe, driven from the keyboard so a
 * flight never needs a mouse. B starts it (paused, at the probe's current grid point, aimed along
 * the brake arrow at a capture checkpoint or along the velocity otherwise); ←/→ turn it, ↑/↓ set
 * its size, Enter commits through the very same applyCorrection() a released drag uses, Esc drops
 * it free. The drafted vector is re-derived from its drawn arrow with the drag's own mapping, so
 * what is drawn is exactly what burns. */
function startKbBurn() {
  if (S.screen !== 'flight' || !S.traj || !S.level.corrections || S.corr.length >= S.level.corrections || S.endAt > 0) return;
  const i = clamp(Math.round(S.playIdx), 1, S.traj.n - 2);
  const left = S.traj.FU[i];
  if (left < 0.02) { ui.toast('燃料已用完，无法再修正', 'warn'); return; }
  const bd = brakeDir();
  let ang, kms;
  if (bd) { ang = Math.atan2(bd[1], bd[0]); kms = 1.2; }
  else { const s = GS.sampleAt(S.traj, i, TMP); ang = Math.atan2(s.vy, s.vx); kms = 0.3; }
  S.drag = { kind: 'corr', scr: 'flight', kb: true, id: null, i, scale: 90,
    maxK: clamp(Math.min(left, 4), 0, 4), rot: S.cam.rot, tilt: S.cam.tilt, wasPlaying: S.playing, ang, kms, c: null, px: 0, py: 0 };
  S.playing = false;
  S.playIdx = i;
  updateKbBurn();
  ui.toast('键盘点火：←→ 转方向（Shift 大步）· ↑↓ 力度 · 回车执行 · Esc 取消', '', 7000);
}
function updateKbBurn() {
  const d = S.drag;
  if (!d || !d.kb) return;
  d.kms = clamp(d.kms, 0, d.maxK);
  const wx = Math.cos(d.ang) * d.kms * d.scale, wy = Math.sin(d.ang) * d.kms * d.scale;   // world-frame px, as onMove measures
  const cr = Math.cos(d.rot), sr = Math.sin(d.rot);
  const ux = wx * cr - wy * sr, uy = wx * sr + wy * cr;                                    // back to screen px (inverse of onMove)
  let px = ux, py = -uy * (d.tilt || 1);
  const cap = Math.min(1, (d.maxK * d.scale) / (Math.hypot(px, py) || 1));                 // the handle stops at the budget ring
  px *= cap; py *= cap;
  d.px = px; d.py = py;
  if (d.kms < 0.03) { d.c = null; S.preview = null; S.pvDirty = false; return; }
  const u2x = px, u2y = -py / (d.tilt || 1);
  const w2x = u2x * cr + u2y * sr, w2y = -u2x * sr + u2y * cr;
  const len = Math.hypot(w2x, w2y), k = (Math.min(len / d.scale, d.maxK) / KMS) / (len || 1);
  d.c = { i: d.i, dvx: w2x * k, dvy: w2y * k };
  S.pvDirty = true;
}
/** Handles a key while a keyboard burn is being drafted. Returns true when the key was consumed. */
function kbKey(e) {
  const d = S.drag;
  if (!d || !d.kb) return false;
  const big = e.shiftKey ? 5 : 1, DEG = Math.PI / 180;
  if (e.key === 'ArrowLeft') { d.ang += 2 * DEG * big; }
  else if (e.key === 'ArrowRight') { d.ang -= 2 * DEG * big; }
  else if (e.key === 'ArrowUp') { d.kms += 0.1 * big; }
  else if (e.key === 'ArrowDown') { d.kms -= 0.1 * big; }
  else if (e.key === 'Enter') {
    e.preventDefault();
    if (!d.c) { ui.toast('力度是 0：先按 ↑ 加大一点，或按 Esc 取消', 'warn', 3000); return true; }
    return endDrag(null, false), true;
  }
  else if (e.key === 'Escape' || e.key === 'b' || e.key === 'B') {
    e.preventDefault();
    const dd = S.drag; S.drag = null; dropCorr(dd);
    return true;
  }
  else return true;    // everything else is ignored while drafting: Esc out first, then act
  e.preventDefault();
  updateKbBurn();
  return true;
}

// ---------------------------------------------------------------- level flow
function activeCustom() { return relay.active() ? relay : (china && china.active() ? china : null); }
function makeFlowFacade() {
  const cur = () => activeCustom();
  const call = (m, ...args) => { const c = cur(); return c && typeof c[m] === 'function' ? c[m](...args) : false; };
  return {
    active: () => !!activeCustom(), cur,
    open(level) {
      ui.chinaShow(false); ui.chinaPanelShow(false); ui.el.btnPoster.style.display = 'none';
      ui.el.btnLaunch.textContent = '发射 ▶'; ui.el.btnAimReset.textContent = '↺ 重置瞄准';
      if (level.model === 'relay') { china.leave(); relay.open(level); }
      else { relay.leave(); china.open(level); }
    },
    leave() {
      relay.leave(); if (china) china.leave();
      if (ui) { ui.chinaShow(false); ui.chinaPanelShow(false); ui.el.btnLaunch.textContent = '发射 ▶'; ui.el.btnAimReset.textContent = '↺ 重置瞄准'; }
    },
    briefDone: () => call('briefDone'), retry: () => call('retry'), launch: () => call('launch'), skip: () => call('skip'), pause: () => call('pause'),
    down: e => call('down', e), move: e => call('move', e), up: (e, d) => call('up', e, d), key: e => call('key', e),
    state: () => (cur() ? cur().state() : null), applyExample: ex => call('applyExample', ex), alt: () => call('alt'),
    hintClose: () => call('hintClose'), step: n => call('step', n), slide: v => call('slide', v),
    cmd: (c, v, el) => (china.active() ? china.cmd(c, v, el) : false), input: (k, v) => (china.active() ? china.input(k, v) : false),
    update(dt) { if (relay.active()) return relay.update(dt); if (china.active()) return china.update(dt); return false; },
  };
}

function openLevel(id) {
  const level = byId(id);
  if (!level) return map();
  cancelDrag();
  if (level.model === 'relay' || level.chinaModel) { flow.open(level); if (S.screen === 'brief') updateBriefNav(); return; }
  flow.leave();
  S.level = level;
  S.L = GS.compileLevel(level);
  S.decor = decorOf(level);
  S.target = targetOf(level);
  S.focus = S.target && S.L.byId[S.target] ? S.target : null;
  S.corr = []; S.dv = 0; S.phi = level.aimDir != null ? level.aimDir : 0; S.t0Day = level.window ? level.window[0] : 0;
  if (level.preset) { S.dv = level.preset.dv; S.phi = level.preset.phi; }     // the mission team's plan
  S.preview = null; S.pvDirty = true; S.traj = null; S.playIdx = 0; S.real = 0; S.retro = false; S.await = false; S.revealed = false;
  S.meets = {};
  S.modal = null;
  ui.inLevel(true); ui.mission(level);
  ui.timeRange(level.window ? level.window[0] : 0, level.window ? level.window[1] : 0);
  ui.timeValue(S.t0Day); ui.mode('aim');
  if (!S.save.seenBrief.includes(id) && !qs.has('nobrief') && !level.sandbox) {
    ui.brief(level, true); setScreen('brief'); updateBriefNav();
  } else setScreen('aim');
  sfx.play('click');
}
function briefDone() {
  if (flow.active()) return flow.briefDone();
  if (!S.save.seenBrief.includes(S.level.id)) { S.save.seenBrief.push(S.level.id); persist(); }
  setScreen('aim');
}
function toAim() {
  cancelDrag();
  S.corr = []; S.preview = null; S.pvDirty = true; S.traj = null; S.playIdx = 0; S.retro = false; S.await = false; S.revealed = false;
  S.meets = {};
  setScreen('aim'); ui.mode('aim');
}
function retry() { if (S.level) { if (flow.active()) return flow.retry(); toAim(); } }
function next() {
  const nx = nextInTrack(S.level);
  if (nx && !nx.sandbox) openLevel(nx.id); else map();
}
/** The star map for the save as it is now (also re-drawn in place after a wipe or an import). */
function renderMap() {
  const nextId = (LEVELS.find(l => !l.sandbox && !l.track && !((S.save.progress[l.id] || {}).stars > 0)) || {}).id;
  ui.map(LEVELS, S.save, nextId);
}
function map() {
  cancelDrag();
  flow.leave();
  if (S.level) ui.inLevel(false);
  S.modal = null;
  setScreen('map');
  renderMap();
  try { const t = root.querySelector('#chapters .lvl.next:not([style*="display: none"])') || [...root.querySelectorAll('#chapters .lvl:not(.locked)')].find(b => b.offsetParent) || root.querySelector('#chapters .lvl:not(.locked)'); if (t) t.focus({ preventScroll: true }); } catch (e) { /* courtesy only */ }
  sfx.play('click');
}
/** Leaving for the star map: free in the aim/planning screens, but a flight in progress is a
 *  run the player may be mid-burn in — the first press only arms (☰ or Esc again within 3 s
 *  exits), so one stray tap cannot throw a flight away. */
function requestExitToMap() {
  if (S.screen !== 'flight') return map();
  const now = performance.now();
  if (S.exitArm && now - S.exitArm < 3000) { S.exitArm = 0; return map(); }
  S.exitArm = now;
  ui.toast('再按一次退出：放弃本次飞行，返回星图', 'warn', 3000);
}
function levelUnlocked(l) { return levelUnlockedForSave(l, S.save); }
function updateBriefNav() {
  const prev = prevInTrack(S.level), nx = nextInTrack(S.level);
  ui.el.btnBriefPrev.style.display = prev ? 'inline-block' : 'none';
  if (prev) ui.el.btnBriefPrev.textContent = `← ${prev.id} ${prev.name}`;
  ui.el.btnBriefNext.style.display = nx ? 'inline-block' : 'none';
  if (nx) ui.el.btnBriefNext.textContent = levelUnlocked(nx) ? `${nx.id} ${nx.name} →` : `未解锁 · ${nx.id} ${nx.name}`;
}
function briefPrev() {
  const prev = prevInTrack(S.level);
  if (prev) openLevel(prev.id);
}
function briefNext() {
  const nx = nextInTrack(S.level);
  if (!nx) return;
  if (levelUnlocked(nx)) return openLevel(nx.id);
  const gate = nx.sandbox ? LEVELS.find(l => l.id === '1-2') : (prevInTrack(nx) || S.level);
  ui.toast(gate ? `先完成「${gate.name}」即可解锁「${nx.name}」` : '完成前面的任务即可解锁', 'warn', 3200);
}
function title() { cancelDrag(); flow.leave(); S.modal = null; setScreen('title'); sfx.play('click'); }
function start() {
  sfx.play('click');
  const done = l => (S.save.progress[l.id] || {}).stars > 0;
  const mainList = LEVELS.filter(l => !l.sandbox && !l.track), classic = mainList.filter(l => l.model !== 'relay'), chapter = mainList.filter(l => l.model === 'relay');
  const returning = classic.some(done) && !chapter.some(done);
  const nextId = ((returning ? classic : mainList).find(l => !done(l)) || {}).id || mainList[0].id;
  openLevel(nextId);
}

// ---------------------------------------------------------------- planning
function previewKind(tr) {
  if (!tr || !tr.ok) return 'bad';
  if (tr.outcome.success) return 'ok';
  if (tr.outcome.type === 'crash') return 'bad';
  return 'warn';
}
/** First body on the level's watch list that this flight has not passed yet (the last one if all done). */
function watchTarget(level, tr) {
  const list = (level.watch && level.watch.length ? level.watch : [targetOf(level)]).filter(Boolean);
  if (!list.length) return null;
  for (const id of list) if (!(tr && tr.flybys.some(f => f.body === id))) return id;
  return list[list.length - 1];
}
const rangeOf = level => (level.preview && typeof level.preview === 'object' ? level.preview.rangeAU || 0 : 0);
/** Sample where a prediction stops being known (null = the whole path is known).
 *  Deep space: the slingshot cannot be computed until the probe is close, so the line stops where
 *  the target's gravity ring begins. The answer unlocks at the level's checkpoint (S.revealed). */
function fogIndex(level, tr, from) {
  const pv = level.preview;
  if (!pv || typeof pv !== 'object' || !tr.ok) return null;
  if (pv.ringOf) {
    if (S.revealed) return null;
    const ev = tr.events.find(e => e.type === 'ringIn' && e.body === pv.ringOf && e.t > tr.t0 + from * tr.dt);
    return ev ? Math.round((ev.t - tr.t0) / tr.dt) : null;
  }
  if (!pv.rangeAU) return null;
  let acc = 0;
  for (let k = from + 1; k < tr.n; k++) {
    acc += Math.sqrt((tr.X[k] - tr.X[k - 1]) ** 2 + (tr.Y[k] - tr.Y[k - 1]) ** 2);
    if (acc >= pv.rangeAU) return k;
  }
  return null;
}
/** Status-chip text while a mid-course burn is being dragged: the burn size plus how close it gets. */
function burnStatus(tr, kind, c) {
  const burn = c ? `点火 ${(Math.hypot(c.dvx, c.dvy) * KMS).toFixed(1)} km/s · ` : '';
  const o = tr.outcome;
  if (!tr.ok) return ['燃料不够，这样点不了火', 'bad', false];
  if (kind === 'info') return [burn + (S.level.preview && S.level.preview.ringOf ? '穿圈后的结果要飞近了才能算准' : '终点仍在测控距离之外'), '', false];
  if (o.success) return [burn + '✓ 这样可以完成任务', 'ok', true];
  if (o.type === 'crash') return [burn + crashText(o), 'bad', false];
  const w = watchTarget(S.level, tr), wb = w ? S.L.byId[w] : null, md = wb ? tr.minDist[w] : null;
  return [burn + (wb && md != null ? (md < wb.soi ? `穿过${wb.name}${zoneWord()} · 最近 ${md.toFixed(2)} AU` : `离${wb.name}${zoneWord()}还差 ${(md - wb.soi).toFixed(2)} AU`) : '仍未达标，再调一调'), 'warn', false];
}
function refreshPreview() {
  const now = performance.now();
  if (!S.pvDirty || now - S.pvAt < 38) return;
  S.pvAt = now; S.pvDirty = false;
  const drafting = S.drag && S.drag.kind === 'corr' && S.drag.c;
  const from = S.drag && S.drag.kind === 'corr' ? S.drag.i : 0;
  const tr = GS.simulate(S.level, plan(drafting ? S.corr.concat([S.drag.c]) : S.corr), { coda: 0 });
  const limit = fogIndex(S.level, tr, from);
  // Beyond what is known the line stays neutral and no verdict is shown.
  const fogged = tr.ok && limit != null && tr.outcome.t - tr.t0 > limit * tr.dt + 1e-9;
  S.preview = { tr, kind: fogged ? 'info' : previewKind(tr), from, limit, endMark: !fogged && tr.ok && tr.outcome.success,
    label: S.level.preview && S.level.preview.ringOf ? '进入引力圈后才能算准' : '超出测控距离' };
  if (S.screen === 'aim') updateAimHud();
  else if (S.screen === 'flight') ui.status(...burnStatus(tr, S.preview.kind, drafting ? S.drag.c : null));
}

function updateAimHud() {
  const p = plan(), f = aimMod.launchFrame(S.L, S.t0Day * DAY);
  const vHelio = p.speed * KMS, hole = isHole(S.L), zw = zoneWord();
  const fuelFrac = S.dv / S.level.fuel;
  ui.readout(`<div class="big">${S.dv.toFixed(1)}<small>km/s Δv</small></div>
    <div class="bar"><i style="width:${(fuelFrac * 100).toFixed(1)}%"></i></div>
    <div class="row"><span>燃料预算</span><b>${S.level.fuel.toFixed(1)} km/s</b></div>
    <div class="row opt"><span>${hole ? '出发速度' : '日心速度'}</span><b>${vHelio.toFixed(1)} km/s</b></div>
    <div class="row opt"><span>${S.level.aimDir != null ? '方向（虫洞口定的）' : '方向（0° = 顺行）'}</span><b>${S.phi >= 0 ? '+' : ''}${S.phi.toFixed(1)}°</b></div>
    <div class="row opt"><span>出发</span><b>第 ${Math.round(S.t0Day * 4) / 4} 天</b></div>`);
  const pv = S.preview, tr = pv && pv.tr;
  const obj = S.level.objective;
  let status = `拖动${launchName()}，甩出探测器`, kind = '', pulse = false;
  if (S.dv <= 0.01) { status = `拖动${launchName()}，甩出探测器`; }
  else if (tr && !tr.ok) { status = '燃料不够：往回收一点'; kind = 'bad'; }
  else if (tr) {
    const o = tr.outcome, tgt = watchTarget(S.level, tr), tb = tgt ? S.L.byId[tgt] : null;
    if (pv.kind === 'info') { status = (S.level.preview && S.level.preview.ringOf) ? '借力结果要飞近了才能算准' : '前方超出测控距离 · 飞近了再修正'; }
    else if (o.success) { status = S.level.okStatus || ('✓ ' + (o.type === 'escape' ? '逃逸路线' : o.type === 'capture' ? '捕获成功' : '采样成功')); kind = 'ok'; pulse = true; }
    else if (o.type === 'crash') { status = crashText(o); kind = 'bad'; }
    else if (tb && tr.minDist[tgt] != null) {
      const md = tr.minDist[tgt];
      // the relative speed is a condition only where the level makes it one (a capture, a sampling)
      const showRel = obj.type === 'capture' || (obj.type === 'flyby' && obj.maxRel != null);
      if (obj.type === 'capture' || obj.type === 'flyby') {
        // a capture also needs a close pass: say how close, or the player cannot tell a catchable
        // route from one that merely grazes the ring
        const rel = o.type === 'miss' && o.relKms != null ? o.relKms : (o.type === 'flyby' ? (tr.steps[0] || {}).relKms : NaN);
        status = md < tb.soi
          ? `进入${tb.name}${zw}${obj.type === 'capture' ? ` · 最近 ${md.toFixed(2)} AU` : showRel ? ` · 相对速度 ${rel != null && isFinite(rel) ? rel.toFixed(1) : '—'} km/s` : ` · 最近 ${md.toFixed(2)} AU`}`
          : `还没到${tb.name}${zw}（差 ${(md - tb.soi).toFixed(2)} AU）`;
      } else {
        status = md < tb.soi ? `穿过${tb.name}${zw} · 最近 ${md.toFixed(2)} AU` : `离${tb.name}${zw}还差 ${(md - tb.soi).toFixed(2)} AU`;
      }
      kind = 'warn';
    } else { status = hole ? `预测：会被${S.L.sun.name}拉回来` : '预测：会被太阳拉回来'; kind = 'warn'; }
  }
  ui.status(status, kind, pulse);
  ui.el.btnAimReset.style.display = S.level.lockAim ? 'none' : '';     // nothing to reset on an issued plan
  if (S.mMode || S.tMode) {
    ui.hint(S.level.lockAim
      ? `<b>出发方案已定</b> · 点下方「发射」出发<br>${S.level.hint || ''}`
      : `<b>拖动画面瞄准</b>${S.level.aimDir != null ? '速度（方向已定）' : '方向与力度'}${S.level.window ? ' · 底部滑块/按钮选<b>出发日期</b>' : ''}<br>${S.level.hint || ''}`);
  } else ui.hint(S.level.lockAim
    ? `<b>出发方案已定</b> · <kbd>回车</kbd> 发射<br>${S.level.hint || ''}`
    : `<b>拖动${launchName()}</b>甩出探测器${S.level.aimDir != null ? '（方向已定，拖的是速度）' : ''} · ${S.level.aimDir != null ? '' : '<kbd>←</kbd><kbd>→</kbd> 方向 · '}<kbd>↑</kbd><kbd>↓</kbd> 速度 · <kbd>回车</kbd> 发射${S.level.window ? ' · 底部选<b>出发日期</b>（滑块/±天/<kbd>[</kbd><kbd>]</kbd>）' : ''}<br>${S.level.hint || ''}`);
}

// ---------------------------------------------------------------- flight
function zoomTargetAt(x, y, zone, t, L0) {
  const L = L0 || S.L;
  const bodies = L.bodies;
  if (zone >= 0) {
    const b = bodies[zone], th = b.phase0 + b.omega * t;
    const d = Math.hypot(x - b.a * Math.cos(th), y - b.a * Math.sin(th));
    const half = clamp(d * 1.6, b.r * 4, b.soi * 1.25);
    return Math.min((Math.min(R.width, R.height) * 0.94) / (2 * half), 520);
  }
  if (L.blackHole) {                 // near the hole the hole is the show: keep the disk and its edge in frame
    const r = Math.hypot(x, y);
    if (r < 1.6) return Math.min((Math.min(R.width, R.height) * 0.94) / (2 * clamp(r * 1.9, 0.34, 1.6)), 520);
  }
  return Math.min((Math.min(R.width, R.height) * 0.9) / 6.8, 110);
}

/** Playback timeline: real time spent on each sample. Warp follows the camera zoom (close = slow)
 *  and dips further at each closest approach, so a flyby plays as a slow-motion highlight. */
function buildPlayback(tr) {
  const n = tr.n, mins = tr.flybys.map(f => ({ t: f.minT, w: 0.05 + 0.1 * Math.min(0.3, f.tOut - f.tIn) }));
  if (tr.peri) mins.push({ t: tr.peri.t, w: 0.06 });            // the pass round the hole: the chapter's own highlight
  let warp = new Float32Array(n), total = 0;
  const fill = k => {
    total = 0;
    for (let i = 0; i < n; i++) {
      const t = tr.t0 + i * tr.dt;
      let w = (58 * k) / zoomTargetAt(tr.X[i], tr.Y[i], tr.Z[i] - 1, t, S.L);
      for (const m of mins) { const u = (t - m.t) / m.w; w *= 1 - 0.5 * Math.exp(-u * u); }
      w *= clamp((t - tr.t0) / 0.04 + 0.12, 0.12, 1);          // gentle lift-off
      warp[i] = clamp(w, 0.01, 6);
      total += tr.dt / warp[i];
    }
  };
  fill(1);
  if (total > 15) { fill(1 * total / 15); }
  const realAt = new Float64Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) { realAt[i] = acc; acc += tr.dt / warp[i]; }
  S.realAt = realAt;
  // events sorted by sample index, auto-pause point
  S.evs = tr.events.filter(e => e.t != null && e.type !== 'outcome').map(e => ({ e, i: clamp(Math.round((e.t - tr.t0) / tr.dt), 0, n - 1) })).sort((a, b) => a.i - b.i);
  S.autoIdx = -1;
  const ap = S.level.autoPause;
  if (ap && S.level.corrections > 0) {              // the one moment in the flight where a burn matters
    let ai = -1;
    if (ap.mode === 'periapsis') {
      const b = S.L.byId[ap.body], ev = tr.events.find(e => e.type === 'ringIn' && e.body === ap.body);
      if (ev) {
        let bi = clamp(Math.round((ev.t - tr.t0) / tr.dt), 0, n - 1), bd = Infinity;
        for (let i = bi; i < n; i++) {
          const th = b.phase0 + b.omega * (tr.t0 + i * tr.dt);
          const d = Math.hypot(tr.X[i] - b.a * Math.cos(th), tr.Y[i] - b.a * Math.sin(th));
          if (d < bd) { bd = d; bi = i; } else if (d > bd * 1.02) break;
        }
        ai = bi;
      }
    } else if (ap.mode === 'ringOut') {
      const ev = tr.events.find(e => e.type === 'ringOut' && e.body === ap.body);
      if (ev) ai = clamp(Math.round((ev.t - tr.t0) / tr.dt), 0, n - 1);
    } else if (ap.mode === 'range') {
      let acc = 0;
      for (let k = 1; k < n; k++) { acc += Math.hypot(tr.X[k] - tr.X[k - 1], tr.Y[k] - tr.Y[k - 1]); if (acc >= ap.au) { ai = k; break; } }
    }
    S.autoIdx = ai;
  }
}
function idxAtReal(r) {
  const a = S.realAt, n = a.length;
  let lo = 0, hi = n - 1;
  if (r >= a[n - 1]) return n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (a[mid] <= r) lo = mid; else hi = mid; }
  const span = a[hi] - a[lo];
  return span > 0 ? lo + (r - a[lo]) / span : lo;
}
function launch() {
  if (flow.active()) return flow.launch();
  if (S.screen !== 'aim') return;
  const tr = GS.simulate(S.level, plan());
  if (!tr.ok) { ui.toast('燃料不够：把箭头往回收一点', 'warn'); return; }
  cancelDrag();                                         // a held aim drag must not keep re-drawing over the flight
  S.simT = tr.t0;
  S.traj = tr; buildPlayback(tr);
  S.real = 0; S.playIdx = 0; S.evPtr = 0; S.autoDone = false; S.endAt = 0; S.playing = true; S.retro = false; S.await = false;
  S.preview = null; S.meets = {};                      // playback shows every planet where it really is
  setScreen('flight'); ui.mode('flight');
  sfx.play('launch'); R.flash([210, 235, 255], 0.16); R.shake(5);
}
/** A burn is possible right now: budget corrections left and fuel in the tank. */
function canFix() {
  const tr = S.traj;
  return !!(S.level && tr && S.level.corrections > 0 && S.corr.length < S.level.corrections && S.endAt <= 0
    && tr.FU[clamp(Math.round(S.playIdx), 0, tr.n - 1)] > 0.02);
}
/** Where the probe is heading right now, drawn neutral: the verdict is never given away by the line. */
function showCurrentPreview() {
  const tr = S.traj, from = Math.round(S.playIdx);
  S.preview = { tr, kind: 'info', from, limit: fogIndex(S.level, tr, from), endMark: false,
    label: S.level.preview && S.level.preview.ringOf ? '进入引力圈后才能算准' : '超出测控距离' };
}
/** What the call-out says when an objective step is done: the level's own words, else by the kind
 *  of step (a sampling flyby, a capture, a homecoming, the first leg of a sequence). */
function stepPopup(e) {
  const obj = S.level.objective, steps = obj.steps || [obj], st = steps[e.step || 0] || {};
  const name = st.target ? bodyName(S.L, st.target) : '';
  if (steps.length > 1 && (e.step || 0) < steps.length - 1) return `掠过${name}`;
  if (S.level.doneText) return S.level.doneText;
  if (st.type === 'capture') return '被它抓住了';
  if (st.type === 'return') return '安全返回';
  return obj.type === 'flyby' ? '采样完成' : '完成';
}
function fireEvent(rec) {
  const e = rec.e, tr = S.traj, s = GS.sampleAt(tr, rec.i, TMP);
  if (e.type === 'ringIn') { sfx.play('ringIn'); R.flash([140, 200, 255], 0.06); }
  else if (e.type === 'ringOut') {
    const f = tr.flybys.find(x => Math.abs(x.tOut - e.t) < 1e-9);
    if (f && f.dv > 0.25 && f.body !== S.level.launch) {     // only a real assist gets the celebration
      R.popup(s.x, s.y, `+${f.dv.toFixed(1)} km/s`, [120, 255, 180]);
      sfx.play('sling', clamp(f.dv / 12, 0.2, 1)); R.flash([190, 255, 220], 0.24); R.shake(7);
      const b = S.L.byId[f.body]; R.burst(s.x, s.y, [ Number.parseInt(b.tint.slice(1, 3), 16), Number.parseInt(b.tint.slice(3, 5), 16), Number.parseInt(b.tint.slice(5, 7), 16)], 40, 0.5);
    } else if (f && f.dv < -0.25 && f.body !== S.level.launch) { R.popup(s.x, s.y, `${f.dv.toFixed(1)} km/s 被拖慢`, [255, 170, 110]); sfx.play('lose'); }
  } else if (e.type === 'peri') {     // swung round the hole: it turned the probe, it gave it nothing
    R.popup(s.x, s.y, `${S.L.sun.name} · 转向 ${Math.round(e.turn)}°`, [255, 214, 160]);
    sfx.play('sling', 1); R.flash([255, 200, 140], 0.26); R.shake(9);
    R.burst(s.x, s.y, [255, 190, 120], 46, 0.6);
  } else if (e.type === 'crash') {
    sfx.play('crash'); R.flash([255, 120, 90], 0.5); R.shake(18);
    R.burst(s.x, s.y, [255, 170, 90], 70, 0.9); R.burst(s.x, s.y, [255, 240, 200], 30, 1.4);
  } else if (e.type === 'event') { sfx.play('capture'); R.popup(s.x, s.y, stepPopup(e), [120, 255, 180]); }
  else if (e.type === 'correction') { sfx.play('burn'); R.burst(s.x, s.y, [255, 210, 140], 26, 0.5); }
}
function triggerUpTo(idx) {
  while (S.evPtr < S.evs.length && S.evs[S.evPtr].i <= idx) fireEvent(S.evs[S.evPtr++]);
}
function updateFlight(dt) {
  const tr = S.traj;
  if (!tr || S.screen !== 'flight') return;
  if (S.playing && !(S.drag && S.drag.kind === 'corr')) {
    S.real += dt * S.rate;
    if (S.autoIdx >= 0 && !S.autoDone && S.real >= S.realAt[S.autoIdx]) {
      S.real = S.realAt[S.autoIdx]; S.playing = false; S.autoDone = true;
      triggerUpTo(S.autoIdx);
      const ap = S.level.autoPause;
      if (ap.mode === 'periapsis') {
        S.retro = true; sfx.play('slowmo'); R.flash([255, 150, 110], 0.1);
        ui.toast(`${S.L.byId[ap.body].name}近火点 · 点火窗口：按住探测器，朝红色箭头拖动`, 'warn', 6000);
      } else {                                     // deep-space levels: the target just came into view
        S.await = true; S.revealed = true; showCurrentPreview(); sfx.play('slowmo'); R.flash([140, 200, 255], 0.1);
        ui.toast(ap.tip || '到达修正点 · 按住探测器拖动 = 点火修正', '', 7000);
      }
    }
    const end = S.realAt[tr.n - 1];
    if (S.real >= end) { S.real = end; if (S.endAt <= 0) { S.endAt = 1e-3; onOutcome(); } }
    S.playIdx = idxAtReal(S.real);
    triggerUpTo(Math.floor(S.playIdx));
    if (S.endAt > 0) { S.endAt += dt; if (S.endAt > 0.95) return finish(); }
  }
  const s = GS.sampleAt(tr, S.playIdx, TMP);
  S.simT = s.t;
  if (S.retro && (S.endAt > 0 || !s.zone)) S.retro = false;   // verdict decided or past the target: the brake window is over
  const o = tr.outcome;
  // the mission clock stops where the verdict is decided: the departure footage that follows an
  // escape is a coda, and the result card reports the same moment
  const decidedAt = o ? S.realAt[clamp(Math.round((o.t - tr.t0) / tr.dt), 0, tr.n - 1)] : Infinity;
  const decided = S.real >= decidedAt;
  const clockEnd = (decided ? o.t : s.t) - tr.t0;
  // two clocks near a black hole: the one on the probe and the one far from the hole
  const clocks = tr.PT
    ? `<div class="row"><span>船上时间</span><b>${fmtTime(decided ? tr.shipYears : s.tau)}</b></div>
       <div class="row"><span>地球时间</span><b style="color:${tr.flightYears > tr.shipYears * 1.2 ? 'var(--warn)' : 'var(--ink)'}">${fmtTime(clockEnd)}</b></div>`
    : `<div class="row"><span>任务时间</span><b>${fmtTime(clockEnd)}</b></div>`;
  ui.readout(`<div class="big">${(Math.hypot(s.vx, s.vy) * KMS).toFixed(1)}<small>km/s${isHole(S.L) ? '' : ' 日心'}</small></div>
    <div class="bar"><i style="width:${(clamp(s.fuel / S.level.fuel, 0, 1) * 100).toFixed(1)}%"></i></div>
    <div class="row"><span>剩余燃料</span><b>${s.fuel.toFixed(1)} km/s</b></div>
    ${clocks}
    <div class="row opt"><span>轨道能量</span><b style="color:${s.E > 0 ? 'var(--ok)' : 'var(--ink)'}">${s.E > 0 ? '逃逸速度 ✓' : `被${S.L.sun.name}束缚`}</b></div>
    ${S.level.corrections >= 90 ? `<div class="row opt"><span>中途修正</span><b>不限 · 已用 ${S.corr.length} 次</b></div>`
      : S.level.corrections > 0 ? `<div class="pips">${Array.from({ length: S.level.corrections }, (_, k) => `<i class="${k < S.corr.length ? 'on' : ''}"></i>`).join('')}<span style="font-size:11px;color:var(--dim);margin-left:6px">修正</span></div>` : ''}`);
  if (S.drag && S.drag.kind === 'corr') return;    // the burn being drafted owns the status chip
  let status, kind = '', pulse = false;
  const fix = canFix(), k0 = Math.round(S.playIdx);
  if (S.retro) { status = '点火窗口 · 拖动探测器或按 B 制动'; kind = 'warn'; pulse = true; }
  else if (fix && (S.await || !S.playing)) {       // paused with a burn available: say how far off we are
    const w = watchTarget(S.level, tr), wb = w ? S.L.byId[w] : null, md = wb ? tr.minDist[w] : null;
    const lim = fogIndex(S.level, tr, k0), evIn = wb ? tr.events.find(e => e.type === 'ringIn' && e.body === w) : null;
    // without fog the whole prediction is known; with fog, the target's ring entry must lie inside it
    const seen = lim == null || (!!evIn && evIn.t - tr.t0 <= lim * tr.dt + 1e-9);
    status = seen && wb && md != null
      ? (S.await ? '修正点 · ' : '可修正 · ') + (md < wb.soi ? `穿过${wb.name}${zoneWord()} · 最近 ${md.toFixed(2)} AU` : `离${wb.name}${zoneWord()}还差 ${(md - wb.soi).toFixed(2)} AU`)
      : (S.await ? '修正点 · 按住拖动或按 B = 点火' : '已暂停 · 按住拖动或按 B 可修正');
    pulse = !!S.await;
  } else if (!S.playing) status = '已暂停';
  else {
    const rr = Math.hypot(s.x, s.y), near = isHole(S.L) && rr < 1.0;
    // how slow the probe's own clock is running where it is (the game's dramatised law; see bodies.js)
    const slow = tr.PT && rr > 0 ? 1 / Math.max(1e-6, (1 - S.L.dilate.R / rr) ** 2) : 1;
    const zb = s.zone ? S.L.bodies[s.zone - 1] : null;
    status = zb && !zb.wormhole ? `已进入${zb.name}${zoneWord()}`
      : near ? `贴近${S.L.sun.name} · ${(Math.hypot(s.vx, s.vy) * KMS).toFixed(0)} km/s · 钟慢 ×${slow >= 10 ? Math.round(slow) : slow.toFixed(1)}`
      : '巡航中';
    kind = s.E > 0 ? 'ok' : zb || near ? 'warn' : ''; pulse = !!zb || near;
  }
  ui.status(status, kind, pulse);
}
/** Where the brake arrow points at a capture checkpoint (world axes), or null when there is none.
 *  It is against the velocity RELATIVE to the planet: slowing down against the Sun's frame is
 *  107 degrees off at the Mars periapsis, because the planet carries the probe along. */
function brakeDir() {
  const tr = S.traj;
  if (!tr || !S.retro) return null;
  const s = GS.sampleAt(tr, S.playIdx, TMP);
  if (!s.zone) return null;
  const b = S.L.bodies[s.zone - 1], th = b.phase0 + b.omega * s.t;
  const rvx = s.vx + b.a * b.omega * Math.sin(th), rvy = s.vy - b.a * b.omega * Math.cos(th);
  const m = Math.sqrt(rvx * rvx + rvy * rvy) || 1;
  return [-rvx / m, -rvy / m];
}
function onOutcome() {
  const o = S.traj.outcome;
  if (o.success) { sfx.play(o.type === 'capture' ? 'capture' : 'win'); R.flash(o.type === 'escape' ? [150, 255, 200] : [255, 230, 160], 0.22); }
  else if (o.type !== 'crash') sfx.play('lose');
}
function finish() {
  const tr = S.traj, level = S.level, o = tr.outcome;
  const success = !!(tr.ok && o.success);
  const diag = diagnose(level, tr);
  // corrections cost fuel, so fuel alone is the measure
  const stars = success ? starsForFuel(level, tr.fuelUsed) : 0;
  const cal = starsFor(level);
  if (!level.sandbox) { saveMod.record(S.save, level.id, { success, stars, fuelUsed: tr.fuelUsed }); persist(); }
  let fact = null;
  if (success && level.fact) { fact = level.fact; if (!S.save.cards.includes(level.id)) { S.save.cards.push(level.id); persist(); } }
  const nx = nextInTrack(level);
  if (level.track === 'china' && success) {
    const cv = S.save.china;
    if (!cv.feats.includes('companion')) cv.feats.push('companion');
    cv.records[level.id] = { badge: '低速伴飞', stars };
    persist();
  }
  const home = level.launch || 'earth';
  // every planet swung by that mattered: one that added speed, or one that only turned the probe
  // (2-1 is won by Jupiter bending the path, which used to be reported as "no assist")
  const assists = tr.flybys.filter(f => f.body !== home && (f.dv > 0.25 || f.turn >= 20))
    .map(f => f.dv > 0.25 ? `${bodyName(S.L, f.body)} +${f.dv.toFixed(1)}` : `${bodyName(S.L, f.body)} 转向 ${Math.round(f.turn)}°`);
  const slings = assists.join(' · ') || (success && level.objective.type === 'escape' && !level.objective.require ? '无（直接逃逸）' : '无');
  const hole = isHole(S.L), shipTxt = fmtTime(tr.shipYears), earthTxt = fmtTime(tr.flightYears);
  // the hole is credited with what it did: it turned the probe (it cannot add speed: it never moves)
  const turn = tr.peri ? [[S.L.sun.name, `转向 ${Math.round(tr.peri.turn)}° · 最近 ${tr.peri.r.toFixed(2)} AU`]] : [];
  const timeRows = tr.PT ? [['船上时间', shipTxt], ['地球时间', earthTxt]] : [['飞行时间', earthTxt]];
  const slingRows = turn.length ? turn : (level.objective.type === 'escape' || assists.length) ? [['借力', slings]] : [];
  // "借力 无" says nothing on a mission that is not about an assist
  const stats = [
    ['Δv 用量', `${tr.fuelUsed.toFixed(1)} / ${level.fuel.toFixed(1)} km/s`], ...timeRows, ...slingRows,
    [hole ? '最高速度' : '最高日心速度', `${tr.maxSpeedKms.toFixed(1)} km/s`],
    ['修正次数', level.corrections < 90 ? `${tr.corrections.length} / ${level.corrections}` : `${tr.corrections.length}`], ['出发', `第 ${Math.round(S.t0Day)} 天`],
  ].filter(row => !(row[0] === '修正次数' && level.corrections === 0));   // "0 / 0" is not a stat
  const title = success ? (level.track === 'china' ? '羲和追星 · 与天同速' : level.sandbox ? '自由飞行结束' : '任务成功') : (diag ? diag.title : '任务失败');
  const lines = [];
  if (success) {
    if (level.winText) lines.push(level.winText.replace('{ship}', shipTxt).replace('{earth}', earthTxt));
    // the cost of going deep, said in one breath: the probe's clock against the clock at home
    // (measured: 4.3 months over the 4-2 dive, so the line shows from 4 percent — it used to hide
    // behind an 8 percent bar, one part in a thousand above what the dive actually loses)
    if (tr.PT && tr.flightYears > tr.shipYears * 1.04) lines.push(`船上的钟走了 ${shipTxt}，地球上的钟已经走了 ${earthTxt}。`);
    // the last level of the campaign: say so (every other level has a 下一关 button)
    if (!level.sandbox && (!nx || nx.sandbox)) {
      // the chapters of the campaign this level belongs to (the classic one has four; the first chapter never ends here)
      const n = new Set(LEVELS.filter(l => !l.sandbox && l.track === level.track && (l.model === 'relay') === (level.model === 'relay')).map(l => l.chapter)).size;
      lines.push(`到这里，${['', '一', '两', '三', '四', '五', '六', '七', '八', '九'][n] || n}章就走完了。沙盒还在星图上，随时去飞。`);
    }
  } else if (diag) lines.push(diag.lines.join('\n'));
  if (success && !level.sandbox && stars < 3 && cal) {
    lines.push(stars === 1 ? `★★：Δv ≤ ${cal.two.toFixed(2)} · ★★★：Δv ≤ ${threeStarBar(cal).toFixed(2)} km/s` : `★★★：Δv ≤ ${threeStarBar(cal).toFixed(2)} km/s`);
  }
  // (only where the mission runs on to its limit; a capture verdict is final when it is given)
  if (!success && !level.sandbox && level.objective.type === 'escape' && tr.corrections.length < level.corrections) lines.push(`（还有 ${level.corrections - tr.corrections.length} 次修正没用）`);
  let zPoster = null;
  if (level.track === 'china' && success) {
    const Lc = S.L, hb = Lc.byId[level.objective.target];
    const pts = []; for (let i = 0; i < tr.n; i += Math.max(1, Math.floor(tr.n / 140))) pts.push([tr.X[i], tr.Y[i]]);
    zPoster = {
      title: level.name, subtitle: `天问二号 · ${level.year} · 羲和追星`, seal: '追星',
      lines: [`燃料消耗  Δv ${tr.fuelUsed.toFixed(2)} km/s`, `轨道时间  ${(tr.flightYears * 365.25).toFixed(0)} 天`, `相对速度窗口已满足`],
      caption: '羲和驾车逐日 · 与天同速方能伴飞（轨道投影为游戏尺度）',
      drawScene(c, x, y, w, h) {
        let maxR = 1.6; for (const b of Lc.bodies) maxR = Math.max(maxR, b.a * 1.2); maxR = Math.min(maxR, 1.9);
        const cx = x + w / 2, cy = y + h / 2, sc = Math.min(w, h) * 0.46 / maxR;
        c.strokeStyle = 'rgba(140,180,230,.28)'; c.lineWidth = 1; if (hb) { c.beginPath(); c.arc(cx, cy, hb.a * sc, 0, Math.PI * 2); c.stroke(); }
        c.fillStyle = '#ffd98a'; c.beginPath(); c.arc(cx, cy, 7, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#8ff0d2'; c.lineWidth = 2.2; c.beginPath(); pts.forEach(([px, py], i) => { const X = cx + px * sc, Y = cy - py * sc; if (!i) c.moveTo(X, Y); else c.lineTo(X, Y); }); c.stroke();
        const last = pts[pts.length - 1]; c.fillStyle = '#ffe39c'; c.beginPath(); c.arc(cx + last[0] * sc, cy - last[1] * sc, 5, 0, Math.PI * 2); c.fill();
      },
    };
  }
  ui.result({ title, success, stars, sandbox: level.sandbox, text: lines.join('\n'), stats, fact, hasNext: success && !!nx && !nx.sandbox,
    chinaCard: level.track === 'china', chinaPoster: !!zPoster, posterSave: !!zPoster, posterName: `山海问天-羲和-追星.png`,
    postcard: zPoster ? { caption: `羲和追星 · 低速伴飞达成 · Δv ${tr.fuelUsed.toFixed(2)} km/s`, draw: cv => drawChinaPoster(cv, zPoster) } : null });
  ui.hideToast();                      // an instruction for the flight ("how to drag a burn") has no place over the verdict
  setScreen('result'); ui.mode(null); S.retro = false; S.await = false;
}
function applyCorrection(c) {
  const i = c.i;
  S.corr.push(c);
  S.simT = S.traj.t0 + i * S.traj.dt;
  const tr = GS.simulate(S.level, plan(S.corr));
  if (!tr.ok) { S.corr.pop(); ui.toast('这次点火超出预算，已取消', 'warn'); return; }
  S.traj = tr; buildPlayback(tr);
  S.real = S.realAt[i]; S.playIdx = i; S.evPtr = 0;
  while (S.evPtr < S.evs.length && S.evs[S.evPtr].i <= i) S.evPtr++;     // skip what already happened
  S.playing = true; S.endAt = 0; S.preview = null; S.retro = false; S.await = false;
  if (S.level.preview && S.level.preview.ringOf) S.revealed = true;     // a burn means we are close enough to compute the rest
  const s = GS.sampleAt(tr, i, TMP);
  sfx.play('burn'); R.flash([255, 225, 170], 0.14); R.shake(4); R.burst(s.x, s.y, [255, 210, 140], 30, 0.5);
}
function skip() {
  if (flow.active()) return flow.skip();
  if (!S.traj || S.screen !== 'flight') return;
  const cur = Math.ceil(S.playIdx);
  let target = S.traj.n - 1;
  for (const rec of S.evs) if (rec.i > cur + 1 && (rec.e.type === 'ringIn' || rec.e.type === 'ringOut' || rec.e.type === 'crash' || rec.e.type === 'event' || rec.e.type === 'peri')) { target = rec.i; break; }
  if (S.autoIdx > cur && S.autoIdx < target) target = S.autoIdx;
  S.real = S.realAt[target]; S.playIdx = target;
  cancelDrag();
  S.preview = null;                 // the neutral line drawn while paused does not follow the probe once it moves on
  S.await = false;
  S.playing = true;
}
function pauseToggle() {
  if (flow.active()) return flow.pause();
  if (S.screen !== 'flight') return;
  cancelDrag();                     // Space while a burn is being drafted drops the draft, nothing is spent
  S.playing = !S.playing;
  S.await = false;
  if (!S.playing && S.level.corrections > 0) showCurrentPreview();     // see where we are heading before deciding on a burn
  else S.preview = null;            // resumed: the line shown while paused used to stay for the rest of the flight
  sfx.play('tick');
}

// ---------------------------------------------------------------- input
function onDown(e) {
  gesture();
  if (flow.active()) {
    if (flow.down(e)) { try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* not fatal */ } }
    return;                                              // custom-flow canvas never falls through into classic aim state
  }
  if (S.drag) return;                                    // a second finger or palm never steals an active drag
  if (e.button != null && e.button > 0) return;
  if (S.screen === 'aim') {
    if (S.level.lockAim) { ui.toast('出发方案已定 · 按「发射」出发，到近火点再点火', '', 2200); return; }   // the issued plan is the plan
    const f = aimMod.launchFrame(S.L, S.t0Day * DAY), [ex, ey] = R.proj(f.pos[0], f.pos[1]);
    S.drag = { kind: 'aim', id: e.pointerId, scr: 'aim', ex, ey, ox: e.clientX, oy: e.clientY, scale: fuelPx() / S.level.fuel, fuelR: fuelPx() };
    moveAim(e.clientX, e.clientY);
  } else if (S.screen === 'flight' && S.traj && S.level.corrections > 0 && S.corr.length < S.level.corrections && S.endAt <= 0) {
    const i = clamp(Math.round(S.playIdx), 1, S.traj.n - 2);
    const left = S.traj.FU[i];
    if (left < 0.02) { ui.toast('燃料已用完，无法再修正', 'warn'); return; }     // nothing left to burn
    // the burn is the drag vector from where the pointer actually went down: the camera may still be
    // gliding right after a pause, so the probe's own screen position would offset the vector
    S.drag = { kind: 'corr', id: e.pointerId, scr: 'flight', sx: e.clientX, sy: e.clientY, i, scale: 90, maxK: clamp(Math.min(left, 4), 0, 4),
      c: null, rot: S.cam.rot, tilt: S.cam.tilt, wasPlaying: S.playing };
    S.playing = false;
    S.playIdx = i;
    ui.toast('修正：拖动探测器给出点火方向和力度，松手执行（拖回原点取消）', '', 3600);
  }
  if (S.drag) { try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* not fatal */ } }
}
function moveAim(px, py) {
  const d = S.drag;
  // Real pointer drags are measured from where the pointer went down (and the camera is held still
  // during the drag): measuring from a still-gliding planet origin eats the drag when frames are slow
  // (E2E saw dv=0 on a phone-size window). Script hooks without ox/oy keep the planet origin.
  const f = aimMod.launchFrame(S.L, S.t0Day * DAY), o = R.proj(f.pos[0], f.pos[1]);
  const ox = d.ox != null ? d.ox : o[0], oy = d.oy != null ? d.oy : o[1];
  const dx = px - ox, dy = py - oy, len = Math.hypot(dx, dy);
  if (len < 1) return setAim(0, 0);
  const dv = Math.min(len / d.scale, S.level.fuel);
  // aimDir: the level fixes the direction (the wormhole spits the probe out one way); the drag is then the speed alone
  setAim(dv, S.level.aimDir != null ? S.level.aimDir : Math.atan2(dx, -dy) / GS.DEG);
}
function onMove(e) {
  if (flow.active() && flow.move(e)) return;
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  if (d.scr !== S.screen) return cancelDrag();          // the screen changed under the pointer (R, Esc, ✕ 重试)
  if (e.buttons === 0 && e.pointerType !== 'touch') return endDrag(e, true); // mouse release lost outside window; touch ends on pointerup/cancel
  if (d.kind === 'aim') return moveAim(e.clientX, e.clientY);
  const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
  // the mapping uses the camera as it was when the probe was grabbed (and the view is held still
  // during the drag), so the burn never drifts under the player's hand
  const cr = Math.cos(d.rot), sr = Math.sin(d.rot);
  let ux = dx, uy = -dy / (d.tilt || 1);                     // screen -> rotated frame
  const wx = ux * cr + uy * sr, wy = -ux * sr + uy * cr;     // rotated -> world
  const len = Math.hypot(wx, wy), kms = Math.min(len / d.scale, d.maxK);
  const cap = Math.min(1, (d.maxK * d.scale) / (Math.hypot(dx, dy) || 1));   // the handle stops at the budget ring
  d.px = dx * cap; d.py = dy * cap;                          // the drawn arrow: exactly what the hand is doing
  if (kms < 0.03) { d.c = null; S.preview = null; S.pvDirty = false; return; }
  const k = kms / KMS / (len || 1);
  d.c = { i: d.i, dvx: wx * k, dvy: wy * k };
  S.pvDirty = true;
}
/** Ends the drag of pointer e. `drop`: the draft is thrown away (a cancelled or lost pointer) instead
 *  of being committed. A dropped burn costs nothing and leaves the flight paused or playing as it was. */
function endDrag(e, drop) {
  const d = S.drag;
  if (!d || (e && d.id !== e.pointerId)) return;
  S.drag = null;
  if (d.kind === 'aim') { S.pvDirty = true; S.pvAt = 0; return; }
  if (!drop && d.scr === S.screen && S.traj && d.c) return applyCorrection(d.c);
  dropCorr(d);
}
function onKeyDown(e) {
  if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) {
    if (e.key === 'Escape') e.target.blur();
    else if (e.target.type === 'range' && (e.key === 'Enter' || e.key === ' ') && S.screen === 'aim') { e.preventDefault(); e.target.blur(); launch(); }   // the slider has the focus, the player wants to go
    return;
  }
  gesture();
  const k = e.key;
  // a held key repeats: without this guard a held Enter ran 开始 → 简报 → 发射 → 暂停 in one breath
  if (e.repeat && !/^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|\[|\])$/.test(k)) return;
  if (S.modal) { if (k === 'Escape' || (S.modal === 'scrGuide' && (k === 'h' || k === 'H'))) closeModal(); return; }
  if (e.target && e.target.tagName === 'BUTTON' && (k === ' ' || k === 'Enter')) return;   // the button handles its own key
  if ((k === 'h' || k === 'H') && (S.screen === 'aim' || S.screen === 'flight')) { e.preventDefault(); openGuide(); return; }
  if (flow.active() && flow.key(e)) return;              // custom-flow levels: their own keys on their own screens
  if (S.screen === 'brief' && (k === 'Enter' || k === ' ')) { e.preventDefault(); return briefDone(); }
  if (S.screen === 'brief' && k === 'ArrowLeft') { e.preventDefault(); return briefPrev(); }
  if (S.screen === 'brief' && k === 'ArrowRight') { e.preventDefault(); return briefNext(); }
  if (S.screen === 'title' && (k === 'Enter' || k === ' ')) { e.preventDefault(); return start(); }
  if (S.screen === 'map' && k === 'Escape') return title();
  if (S.screen === 'flight' && S.drag && S.drag.kb && kbKey(e)) return;   // a drafted keyboard burn owns the keys
  if (S.screen === 'result') {
    if (k === 'r' || k === 'R') return retry();
    if ((k === 'n' || k === 'N') && ((S.traj && S.traj.outcome.success) || (flow.active() && flow.state() && flow.state().outcome && flow.state().outcome.success))) return next();
    if (k === 'Escape') return map();
    return;
  }
  if (k === 'Escape' && S.screen === 'title') return;              // already at the top of the stack
  if (k === 'Escape' && S.screen === 'flight') { e.preventDefault(); return requestExitToMap(); }
  if (k === 'Escape') return map();
  if (S.screen === 'aim') {
    const big = e.shiftKey ? 5 : 1;
    if (S.level.lockAim) {                            // the issued plan is the plan: launching is all that is left
      if (k === 'Enter' || k === ' ') { e.preventDefault(); launch(); }
      return;
    }
    if (S.level.aimDir != null) { /* the direction is the wormhole's: only the speed is the player's */ }
    else if (k === 'ArrowLeft') { setAim(S.dv, S.phi - 0.5 * big); e.preventDefault(); }
    else if (k === 'ArrowRight') { setAim(S.dv, S.phi + 0.5 * big); e.preventDefault(); }
    else if (k === 'ArrowUp') { setAim(S.dv + 0.1 * big, S.phi); e.preventDefault(); }
    else if (k === 'ArrowDown') { setAim(S.dv - 0.1 * big, S.phi); e.preventDefault(); }
    else if (k === '[') return shiftTime(-1 * big);
    else if (k === ']') return shiftTime(1 * big);
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); launch(); }
    else if (k === 'r' || k === 'R') return resetAim();
  } else if (S.screen === 'flight') {
    if (k === ' ') { e.preventDefault(); pauseToggle(); }
    else if (k === 'b' || k === 'B') startKbBurn();       // keyboard burn: draft with arrows, Enter commits
    else if (k === 's' || k === 'S') skip();
    else if (k === 'r' || k === 'R') retry();
  }
}
function resetAim() {
  if (flow.active() && flow.state() && flow.state().phase === 'plan') { flow.retry(); return; }
  const p = S.level && S.level.lockAim && S.level.preset;      // a locked plan only ever resets to itself
  setAim(p ? p.dv : 0, p ? p.phi : (S.level.aimDir != null ? S.level.aimDir : 0)); S.pvAt = 0;
}
function shiftTime(days) {
  const w = S.level.window;
  if (!w) return;
  S.t0Day = clamp(Math.round((S.t0Day + days) * 4) / 4, w[0], w[1]);
  ui.timeValue(S.t0Day); S.pvDirty = true; S.pvAt = 0; sfx.play('tick');
}
function setTime(day) {
  if (S.screen !== 'aim' && S.screen !== 'brief') return;
  S.t0Day = day; ui.timeValue(day); S.pvDirty = true; S.pvAt = 0;
}

// ---------------------------------------------------------------- camera + render
function aimCamera(out) {
  const f = aimMod.launchFrame(S.L, S.t0Day * DAY);
  const W = R.width, H = R.height;
  if (S.mMode || S.tMode) {                        // fit launch + route (+ target ring) + screen label margins inside safe frame
    const sf = safeFrame();
    let x0 = f.pos[0] - 0.4, x1 = f.pos[0] + 0.4, y0 = f.pos[1] - 0.4, y1 = f.pos[1] + 0.4;
    if (S.preview && S.preview.tr && S.preview.tr.ok) {
      const tr = S.preview.tr, n = tr.n, step = Math.max(1, Math.floor(n / 180));
      for (let k = 0; k < n; k += step) { if (tr.X[k] < x0) x0 = tr.X[k]; if (tr.X[k] > x1) x1 = tr.X[k]; if (tr.Y[k] < y0) y0 = tr.Y[k]; if (tr.Y[k] > y1) y1 = tr.Y[k]; }
    }
    if (S.focus && S.L.byId[S.focus]) {
      const b = S.L.byId[S.focus], th = b.phase0 + b.omega * (S.t0Day * DAY), bx = b.a * Math.cos(th), by = b.a * Math.sin(th), pad = b.soi * 0.8;
      x0 = Math.min(x0, bx - pad); x1 = Math.max(x1, bx + pad); y0 = Math.min(y0, by - pad); y1 = Math.max(y1, by + pad);
    }
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    // screen offsets from world-mid at zoom 1 (y is inverted on screen): ox = x - mx, oy = -(y - my)
    const ox0 = x0 - mx, ox1 = x1 - mx, oy0 = -(y1 - my), oy1 = -(y0 - my);
    // reserve screen label space: right +145px for "按住拖动", top +74px for guide arrow, bottom +34px, left +28px
    const availW = Math.max(60, sf.w - 175), availH = Math.max(40, sf.h - 110);
    const zoom = clamp(Math.min(availW / Math.max(0.8, ox1 - ox0), availH / Math.max(0.8, oy1 - oy0)), 4, 180);
    const Lx = (sf.x + 14) - ox0 * zoom, Rx = (sf.x + sf.w - 145) - ox1 * zoom;
    const Ly = (sf.y + 44) - oy0 * zoom, Ry = (sf.y + sf.h - 28) - oy1 * zoom;
    const Cx = (Lx + Rx) / 2, Cy = (Ly + Ry) / 2;
    out.zoom = zoom; out.tilt = 1; out.rot = 0;
    out.x = mx - (Cx - W / 2) / zoom;
    out.y = my + (Cy - H / 2) / zoom;
    // Screen-space safety pass: keep every curve point inside the frame AND reserve launch's own label box
    // (prograde guide label above Earth ~70px, "按住拖动" to the right ~140px) so topDock never covers labels.
    const sxOf = (wx, wy) => [W / 2 + (wx - out.x) * zoom, H / 2 - (wy - out.y) * zoom];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const addBox = (wx, wy, l, t, r, b) => { const [sx, sy] = sxOf(wx, wy); minX = Math.min(minX, sx - l); maxX = Math.max(maxX, sx + r); minY = Math.min(minY, sy - t); maxY = Math.max(maxY, sy + b); };
    if (S.preview && S.preview.tr && S.preview.tr.ok) {
      const tr = S.preview.tr, n = tr.n, step = Math.max(1, Math.floor(n / 120));
      for (let k = 0; k < n; k += step) addBox(tr.X[k], tr.Y[k], 16, 16, 16, 16);
    }
    addBox(f.pos[0], f.pos[1], 28, 74, 145, 34);
    if (S.focus && S.L.byId[S.focus]) {
      const b = S.L.byId[S.focus], th = b.phase0 + b.omega * (S.t0Day * DAY);
      addBox(b.a * Math.cos(th), b.a * Math.sin(th), 30, 30, 30, 30);
    }
    const leftLim = sf.x + 6, rightLim = sf.x + sf.w - 6, topLim = sf.y + 6, botLim = sf.y + sf.h - 6;
    const dx = ((leftLim - minX) + (rightLim - maxX)) / 2, dy = ((topLim - minY) + (botLim - maxY)) / 2;
    out.x -= dx / zoom; out.y += dy / zoom;
    return;
  }
  const availH = H - 150;
  const rl = S.L.launch.a || 1;                    // the launch pad's distance from what everything orbits
  const rot = -f.theta;
  let zoom, px = 0.72;
  if (!S.focus) { zoom = Math.min(availH / (3.8 * Math.max(1, rl)), (W * 0.5) / (1.5 * Math.max(1, rl))); px = 0.78; }
  else {
    const b = S.L.byId[S.focus], Rf = b.a + b.soi + 0.3;
    zoom = Math.min((availH * 0.5 - 6) / Rf, (W * px - 16) / (rl + Rf), (W * (1 - px) - 16) / Math.max(0.6, Rf - rl));
  }
  zoom = clamp(zoom, 8, 240);
  out.x = f.pos[0] - (Math.cos(f.theta) * (W * (px - 0.5))) / zoom;
  out.y = f.pos[1] - (Math.sin(f.theta) * (W * (px - 0.5))) / zoom;
  out.zoom = zoom; out.tilt = 1; out.rot = rot;
}
function flightCamera(out) {
  const tr = S.traj, s = GS.sampleAt(tr, S.playIdx, TMP);
  const o = tr.outcome, decided = S.real >= S.realAt[clamp(Math.round((o.t - tr.t0) / tr.dt), 0, tr.n - 1)];
  let tx = s.x, ty = s.y, tz;
  const zi = s.zone - 1;
  if (zi >= 0 && !(decided && o.type === 'escape')) {
    const b = S.L.bodies[zi], th = b.phase0 + b.omega * s.t, bx = b.a * Math.cos(th), by = b.a * Math.sin(th);
    const d = Math.hypot(s.x - bx, s.y - by);
    const k = clamp(0.65 * d / b.soi, 0, 0.5);
    tx = s.x + (bx - s.x) * k; ty = s.y + (by - s.y) * k;
    tz = zoomTargetAt(s.x, s.y, zi, s.t);
  } else tz = zoomTargetAt(s.x, s.y, -1, s.t);
  if (decided && o.type === 'escape' && o.success) tz = Math.min(tz, 13);     // pull back: the solar system shrinks
  if (decided && o.type !== 'escape') tz = Math.min(tz, 150);
  out.x = tx; out.y = ty; out.zoom = tz; out.tilt = 0.74;
  out.rot = 0;
}
function updateCamera(dt) {
  if (S.drag) return;   // hold the view still while aiming or lining up a burn: the hand and the vector must not drift
  const c = S.cam, t = S.camT;
  if (S.screen === 'aim' || S.screen === 'brief') aimCamera(t);
  else if ((S.screen === 'flight' || S.screen === 'result') && S.traj) {
    if (S.screen === 'result' && S.traj.outcome.type === 'escape' && S.traj.outcome.success) t.zoom = Math.min(t.zoom, 11);
    flightCamera(t);
  } else {                                             // title / map: the live demo
    const d = S.demo, s = GS.sampleAt(d.traj, d.idx, TMP);
    const zi = s.zone - 1;
    // the flyby is the show, but a planet filling the title card would bury the menu under it
    const tz = zi >= 0 ? Math.min(zoomTargetAt(s.x, s.y, zi, s.t, d.L), 150) : Math.min(zoomTargetAt(s.x, s.y, -1, s.t, d.L), 54);
    const k = zi >= 0 ? 0.3 : 0;
    const b = zi >= 0 ? d.L.bodies[zi] : null, th = b ? b.phase0 + b.omega * s.t : 0;
    t.x = s.x + (b ? (b.a * Math.cos(th) - s.x) * k : 0); t.y = s.y + (b ? (b.a * Math.sin(th) - s.y) * k : 0);
    t.zoom = tz; t.tilt = 0.76; t.rot = 0.25;
  }
  if ((S.mMode || S.tMode) && (S.screen === 'flight' || S.screen === 'result')) {
    const sf = safeFrame();                        // center on the free middle rectangle, not full screen midpoint
    t.x -= (sf.cx - R.width / 2) / t.zoom; t.y += (sf.cy - R.height / 2) / (t.zoom * t.tilt);
  }
  const edt = (S.camSnap && !S.drag) ? 10 : dt;
  if (S.camSnap && !S.drag) S.camSnap = false;
  const kp = 1 - Math.exp(-edt * 2.6), kz = 1 - Math.exp(-edt * 1.9), kr = 1 - Math.exp(-edt * 2.2), kt = 1 - Math.exp(-edt * 1.6);
  c.x += (t.x - c.x) * kp; c.y += (t.y - c.y) * kp;
  c.zoom = c.zoom * Math.pow(t.zoom / c.zoom, kz);
  let dr = t.rot - c.rot; dr = Math.atan2(Math.sin(dr), Math.cos(dr));       // shortest way round
  c.rot += dr * kr;
  c.tilt += (t.tilt - c.tilt) * kt;
}
function updateDemo(dt) {
  const d = S.demo;
  if (!d.traj) return;
  if (d.wait > 0) { d.wait -= dt; if (d.wait <= 0) d.idx = 0; return; }
  const s = GS.sampleAt(d.traj, d.idx, TMP);
  const w = clamp(58 / zoomTargetAt(s.x, s.y, s.zone - 1, s.t, d.L), 0.05, 2.2);
  d.idx += w * dt / d.traj.dt;
  if (d.idx >= d.traj.n - 1) { d.idx = d.traj.n - 1; d.wait = 2.6; }
}
/** Scene records for one frame. `slide` = { body id: { t, blend } }: each such planet is drawn
 *  part-way along its orbit from where it is at time t toward where it will be at time slide.t, and
 *  a marker keeps its place. A route is a path in space; the meeting happens months after launch,
 *  and the planet will have moved on by then (Jupiter about 30 degrees on a trip to it). */
function bodyRecs(L, decor, t, slide) {
  const out = [{ b: L.sun, x: 0, y: 0, vx: 0, vy: 0, ghost: false }];
  for (const b of L.bodies) {
    let ph = b.phase0 + b.omega * t, arrived = 0;
    const sl = slide && slide[b.id];
    if (sl) {
      ph += ((b.omega * (sl.t - t)) % TAU) * sl.blend;     // forward along the orbit, under one turn
      arrived = sl.blend;
      if (sl.blend > 0.02 && !b.isStatic) {                    // where it is at the shown moment (a door is always where it is)
        GS.dmath.sincos(b.phase0 + b.omega * t, SC);
        out.push({ b, x: b.a * SC.c, y: b.a * SC.s, vx: 0, vy: 0, ghost: true, mark: true, markA: sl.blend });
      }
    }
    GS.dmath.sincos(ph, SC);
    out.push({ b, x: b.a * SC.c, y: b.a * SC.s, vx: -b.a * b.omega * SC.s, vy: b.a * b.omega * SC.c, ghost: false, arrived });
  }
  for (const b of decor) {
    GS.dmath.sincos(b.phase0 + b.omega * t, SC);
    out.push({ b, x: b.a * SC.c, y: b.a * SC.s, vx: -b.a * b.omega * SC.s, vy: b.a * b.omega * SC.c, ghost: true });
  }
  return out;
}
/** The moment the level's planets are drawn at. While planning it is the chosen launch day, so the
 *  time slider really moves the planets along their orbits (they used to stay frozen at the time of
 *  the last flight: the camera turns with the launch day and made that look like motion). */
function sceneTime() { return S.screen === 'aim' || S.screen === 'brief' ? S.t0Day * DAY : S.simT; }
/** Every level planet the prediction on screen meets later than the shown moment: { body id: t }.
 *  Every one of them, not only the target: on the grand tour Saturn is met two years after Jupiter.
 *  The home planet is never moved: it is the launch pad. Only while planning or paused — in real
 *  playback every planet is where it really is — and never for a prediction hidden behind the fog
 *  (deep-space levels), which would give the meeting away. */
function meetSpecs(tShown) {
  const pv = S.preview, tr = pv && pv.tr, out = {};
  if ((S.screen === 'flight' && S.playing) || !tr || !tr.ok || pv.limit != null) return out;
  for (const b of S.L.bodies) {
    if (b.home || b === S.L.launch) continue;             // the launch pad stays put (a mouth is not met, it is come home to)
    const f = tr.flybys.find(x => x.body === b.id);
    const ev = f ? null : tr.events.find(e => e.type === 'ringIn' && e.body === b.id);
    const t = f ? f.minT : ev ? ev.t : null;
    if (t != null && t > tShown) out[b.id] = t;
  }
  return out;
}
function render(dt) {
  const inLevel = S.level && S.screen !== 'title' && S.screen !== 'map';
  const demo = !inLevel || !S.traj && (S.screen === 'title' || S.screen === 'map');
  const L = inLevel ? S.L : S.demo.L;
  const t = inLevel ? sceneTime() : S.demo.traj.t0 + S.demo.idx * S.demo.traj.dt;
  // the planets glide to where the route meets them, and glide back when the route stops meeting them
  const meets = inLevel ? meetSpecs(t) : {}, k = 1 - Math.exp(-dt * 7);
  for (const id in S.meets) {
    const m = S.meets[id], on = meets[id] != null;
    if (on) m.t = meets[id];
    m.blend += ((on ? 1 : 0) - m.blend) * k;
    if (!on && m.blend < 0.01) delete S.meets[id];
  }
  for (const id in meets) if (!S.meets[id]) S.meets[id] = { t: meets[id], blend: 0 };
  const slide = {};
  for (const id in S.meets) if (S.meets[id].blend > 0.005) slide[id] = S.meets[id];
  const bodies = demo ? bodyRecs(S.demo.L, S.demo.decor, t) : bodyRecs(L, S.decor, t, slide);
  S.drawn = {};                                   // where each level planet is drawn this frame (world axes)
  for (const rec of bodies) if (!rec.ghost) S.drawn[rec.b.id] = [rec.x, rec.y, rec.arrived || 0];
  const view = {
    cam: S.cam, reduced: S.save.settings.reducedMotion, dim: 0, labels: true, slowmo: 0,
    exact: S.screen === 'aim' || S.screen === 'brief',      // while aiming, nothing is drawn larger than it is
    bodies,
    nowCaption: S.screen === 'flight' ? '现在在这里' : '出发时在这里',
    traj: null, upto: 0, preview: null, probe: null, aim: null, zoneBody: null, hintZone: null, focusBody: null, corr: null, retro: false, await: false,
  };
  if (demo) {
    view.traj = S.demo.traj; view.upto = S.demo.idx;
    const s = GS.sampleAt(S.demo.traj, S.demo.idx, TMP);
    view.probe = { x: s.x, y: s.y, vx: s.vx, vy: s.vy, zone: s.zone - 1 >= 0 };
  } else if (S.screen === 'aim' || S.screen === 'brief') {
    view.hintZone = S.level.hintZone || null;
    view.focusBody = S.focus;
    view.preview = S.preview ? { tr: S.preview.tr, kind: S.preview.kind, limitIndex: S.preview.limit, endMark: S.preview.endMark, label: S.preview.label } : null;
    const f = aimMod.launchFrame(S.L, S.t0Day * DAY), [ex, ey] = R.proj(f.pos[0], f.pos[1]);
    const len = S.dv * (fuelPx() / S.level.fuel);
    const a = S.phi * GS.DEG;
    view.aim = { x: f.pos[0], y: f.pos[1], dx: Math.sin(a) * len, dy: -Math.cos(a) * len, dv: S.dv, fuelKms: S.level.fuel, fuelR: fuelPx(), locked: !!S.level.lockAim, guide: S.L.launch.guide || null, fixedDir: S.level.aimDir != null ? S.level.aimDir : null };
    void ex; void ey;
  } else if (S.traj) {
    view.traj = S.traj; view.upto = Math.floor(S.playIdx);
    view.focusBody = S.focus;
    const s = GS.sampleAt(S.traj, S.playIdx, TMP);
    view.probe = { x: s.x, y: s.y, vx: s.vx, vy: s.vy, zone: s.zone - 1 >= 0, burn: !!(S.drag && S.drag.kind === 'corr' && S.drag.c) || S.traj.CF[Math.floor(S.playIdx)] === 1 && S.playIdx - Math.floor(S.playIdx) < 0.2 };
    if (s.zone) view.zoneBody = S.L.bodies[s.zone - 1].id;
    if (S.preview) view.preview = { tr: S.preview.tr, kind: S.preview.kind, limitIndex: S.preview.limit, endMark: S.preview.endMark, from: S.preview.from, label: S.preview.label };
    // the handle: what the hand is doing, drawn from the probe (it used to be a zero-length arrow:
    // the only feedback was the chip and the re-drawn route)
    if (S.drag && S.drag.kind === 'corr') view.corr = { dx: S.drag.px || 0, dy: S.drag.py || 0, maxPx: S.drag.maxK * S.drag.scale };
    view.retro = brakeDir();
    view.await = S.await && canFix();
    const near = isHole(S.L) && Math.hypot(s.x, s.y) < 1.0;      // deep in the hole's well: the highlight moment
    view.warm = near && !s.zone;
    view.slowmo = (s.zone || near) ? 0.5 + 0.5 * Math.sin(Math.min(1, (performance.now() % 900) / 900) * Math.PI) : 0;
  }
  if (S.screen === 'result' || S.screen === 'map' || S.modal) view.dim = 0.5;
  if (S.screen === 'brief') view.dim = 0.42;
  if (S.screen === 'title') view.dim = 0.34;
  R.frame(view, dt);
}

// ---------------------------------------------------------------- modals
function closeModal() {
  const wasGuide = S.modal === 'scrGuide', pausedByGuide = !!S.guidePaused;
  S.wipeArmed = 0; S.guidePaused = false; setModal(null); sfx.play('click');
  if (wasGuide && pausedByGuide && S.screen === 'flight') ui.toast('飞行仍在暂停中：按空格或右下「⏸」继续', '', 3600);
}
/** Reopenable per-level guide. Never tied to seenBrief: a player can read it ten times, from
 *  planning or mid-flight, and it pauses flight while open. */
function openGuide() {
  if (!S.level || (S.screen !== 'aim' && S.screen !== 'flight')) return;
  cancelDrag();
  S.guidePaused = false;
  if (S.screen === 'flight') {
    if (flow.active()) {
      const rs = flow.state();
      if (rs && rs.phase === 'flight' && rs.playing && !rs.decision) { flow.pause(); S.guidePaused = true; }
    } else if (S.playing) { S.playing = false; S.guidePaused = true; }
  }
  const g = guideFor(S.level, starsFor(S.level)), canRefill = S.screen === 'aim' && g.canRefill;
  ui.guide(S.level, g, canRefill);
  setModal('scrGuide');
}
/** Fills verified reference parameters into the planning controls so a stuck player can watch a
 *  working trajectory first, then tweak it. Physics and fuel accounting stay untouched. */
function applyGuideReference() {
  if (!S.level || S.screen !== 'aim') return;
  if (flow.active()) {
    const g = guideFor(S.level, null), ex = g.chinaExample || g.relayExample;
    if (!ex || !flow.applyExample(ex)) return;
    closeModal();
    ui.toast(ex.next ? `已填入参考方案。${ex.next}` : `已填好：方向 ${ex.theta}°${ex.day ? ` · 第 ${ex.day} 天` : ''}。下一步：${ex.next || '发射'}`, 'ok', 9000);
    return;
  }
  const st = starsFor(S.level), ref = st && st.reference;
  if (!ref || S.level.preset) return;
  S.t0Day = ref.t0 / GS.DAYS; ui.timeValue(S.t0Day);
  setAim(ref.dv, ref.phi);
  S.pvAt = 0; S.pvDirty = true;
  closeModal();
  refreshPreview();
  const dayTxt = S.level.window ? `第 ${Math.round(S.t0Day)} 天 · ` : '';
  ui.toast(`已填入参考参数：${dayTxt}${ref.dv.toFixed(2)} km/s · 方向 ${ref.phi}°。可直接点「发射」，也可先微调`, 'ok', 6500);
}
function applyGuideAltReference() {
  if (!S.level || S.screen !== 'aim' || !flow.active()) return;
  const g = guideFor(S.level, null), alt = g.chinaAltExample;
  if (!alt || !flow.applyExample(alt.plan)) return;
  closeModal();
  ui.toast(alt.plan.next || '已填入跳跃路线参考方案。', 'ok', 9000);
}
function savePoster() {
  const cv = ui.el.postcardCv; if (!cv) return;
  const name = ui._posterName || '山海问天-纪念图.png';
  const fallback = () => { try { const a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = name; document.body.appendChild(a); a.click(); a.remove(); ui.toast('纪念图已导出（如浏览器未下载，可长按上方图片保存）', 'ok', 3600); } catch (e) { ui.toast('请长按上方图片保存到相册', 'ok', 3600); } };
  if (!cv.toBlob) return fallback();
  try {
    cv.toBlob(blob => {
      if (!blob) return fallback();
      try {
        const file = new File([blob], name, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
          navigator.share({ files: [file], title: '山海问天 · 任务纪念帖' }).catch(err => { if (!err || err.name !== 'AbortError') fallback(); });
        } else fallback();
      } catch (e) { fallback(); }
    }, 'image/png');
  } catch (e) { fallback(); }
}
/** The running game follows the save's settings: after a toggle, a wipe or an import. */
function applySettings() {
  sfx.setMuted(!S.save.settings.sound || qs.get('muted') === '1');
  ui.sound(S.save.settings.sound); ui.switches(S.save.settings);
  document.body.classList.toggle('reduced-motion', !!S.save.settings.reducedMotion);
}
function toggleSound() {
  S.save.settings.sound = !S.save.settings.sound;
  sfx.setMuted(!S.save.settings.sound || qs.get('muted') === '1');
  if (S.save.settings.sound) sfx.startAmbient();
  ui.sound(S.save.settings.sound); ui.switches(S.save.settings); persist();
}
function toggleMotion() { S.save.settings.reducedMotion = !S.save.settings.reducedMotion; applySettings(); persist(); }
/** Any user gesture: a browser only lets audio start from one. */
function gesture() { sfx.ensure(); sfx.startAmbient(); }

// ---------------------------------------------------------------- boot
function boot() {
  S = {
    screen: 'title', modal: null, level: null, L: null, decor: [], target: null, focus: null,
    t0Day: 0, dv: 0, phi: 0, corr: [], preview: null, pvDirty: true, pvAt: 0,
    traj: null, realAt: null, evs: [], evPtr: 0, autoIdx: -1, autoDone: false, endAt: 0, real: 0, playIdx: 0, playing: false, rate: 1, retro: false, await: false, revealed: false,
    drag: null, simT: 0, meets: {}, drawn: {},
    cam: { x: 1, y: 0, zoom: 40, tilt: 0.76, rot: 0 }, camT: { x: 0, y: 0, zoom: 40, tilt: 0.76, rot: 0 },
    demo: { traj: null, idx: 0, wait: 0, L: null },
  };
  const st = storage();
  let hadSave = false;
  try { hadSave = !!(st && st.getItem(saveMod.KEY) && qs.get('reset') !== '1'); } catch (e) { hadSave = false; }
  if (qs.get('reset') === '1' && st) { try { st.removeItem(saveMod.KEY); } catch (e) { /* ignore */ } }
  const loadInfo = {};
  S.save = saveMod.load(st, loadInfo);
  // text that cannot be read is kept before anything overwrites it, and the player is told
  const unreadable = loadInfo.broken ? loadInfo.raw : null;
  if (unreadable != null) { try { if (st) st.setItem(saveMod.KEY + '.broken', unreadable); } catch (e) { /* nowhere to keep it: the message still says what happened */ } }
  // the OS "reduce motion" preference seeds a NEW save. It used to be applied on every start, which
  // silently switched the effect back on for any player who had turned it off in the game
  if (!hadSave && typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) {
    S.save.settings.reducedMotion = true;
  }
  sfx = new Sfx();
  sfx.setMuted(!S.save.settings.sound || qs.get('muted') === '1');

  // the title backdrop is a real mission: level 1-2's typical solution (a direct transfer), replayed
  const demoLevel = byId('1-2'), dL = GS.compileLevel(demoLevel);
  S.demo.decor = decorOf(demoLevel);
  const cal12 = starsFor(byId('1-2')) || {};
  const ref = cal12.typical || cal12.reference;
  S.demo.L = dL;
  S.demo.traj = GS.simulate(demoLevel, ref ? aimMod.planFromDv(dL, ref.t0, ref.dv, ref.phi, ref.corrections) : aimMod.planFromDv(dL, 0, 9, 20));
  S.demo.dv = ref ? ref.dv : null;

  ui = createUI(root, {
    start, map, title, menu: requestExitToMap, briefPrev, briefNext, openGuide, applyGuideReference, applyGuideAltReference, savePoster, openChina: () => openLevel('Z01'), selectLevel: openLevel, briefDone, launch, retry, next, settings: () => { ui.switches(S.save.settings); setModal('scrSettings'); },
    cards: () => { ui.cards(LEVELS, S.save); setModal('scrCards'); }, closeModal, resetAim, pause: pauseToggle, skip, abort: retry,
    alt: () => flow.alt(), hintClose: () => flow.hintClose(), relayStep: n => flow.step(n), relaySlide: v => flow.slide(v),
    chinaCmd: (c, v, el) => flow.cmd(c, v, el), chinaInput: (k, v) => flow.input(k, v),
    time: setTime, timeShift: shiftTime, toggleSound, toggleMotion,
    export() { ui.el.saveIO.value = saveMod.encode(S.save); ui.toast('存档码已生成，复制保存即可', 'ok'); },
    import(code) {
      let next;
      try { next = saveMod.decode(code); }               // parsed and checked before it replaces anything
      catch (err) { return ui.toast('存档码无效：' + err.message, 'warn'); }
      S.save = next; applySettings(); persist();
      if (S.screen === 'map') renderMap();
      ui.toast('存档已导入', 'ok');
    },
    wipe() {
      const now = performance.now();
      // two clicks, and the first one expires: an armed button must not wipe progress much later
      if (!S.wipeArmed || now - S.wipeArmed > 8000) {
        S.wipeArmed = now; ui.toast('再点一次「清除进度」确认：所有星级与科普卡将被清空', 'warn', 4000); return;
      }
      S.wipeArmed = 0;
      S.save = saveMod.blank(); persist(); applySettings();     // the switches and the mute state follow
      if (S.screen === 'map') renderMap();                      // the map behind the dialog still showed the old stars
      ui.toast('进度已清除', 'ok');
    },
  });
  if (unreadable != null) ui.toast('存档读不出来：原文已另存备份（gravity-sling.save.broken），本次从新存档开始', 'warn', 8000);
  relay = relayMod.createRelay({ S: () => S, ui: () => ui, R: () => R, sfx: () => sfx, persist, setScreen, qs, fmtTime, levels: () => LEVELS, safeFrame });
  china = chinaMod.createChina({ S: () => S, ui: () => ui, R: () => R, sfx: () => sfx, persist, setScreen, qs, fmtTime, levels: () => LEVELS, safeFrame });
  flow = makeFlowFacade();
  applySettings();
  if (!st) ui.toast('这个浏览器不让游戏保存进度：可用「设置 → 生成存档码」带走进度', 'warn', 10000);
  R = createRenderer(root.querySelector('#scene'));
  /** Below 900 px wide the footer spans the full width, under the read-out, and its height depends on
   *  how the time row, the buttons and the two-line hint wrap at that size. So it is measured, and the
   *  read-out is lifted above it (a fixed offset used to cover its 「出发」 row on tablets). */
  let lastSafeSig = '';
  function fitFooter() {
    const c = ui.el.controls, r = ui.el.readout, body = document.body;
    const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer:coarse)').matches;
    const tm = inTabletMode(R.width, R.height);
    const m = inMobileMode(R.width, R.height);
    const modeChanged = S.mMode !== m || S.tMode !== tm;
    S.mMode = m; S.tMode = tm;
    body.classList.toggle('m-mode', m);
    body.classList.toggle('t-mode', tm);
    body.classList.toggle('touch-ui', m || tm || coarse);
    ui.touchLabels(m || tm || coarse);
    if (m || tm) {
      const td = root.querySelector('#topDock'), bd = root.querySelector('#bottomDock');
      const topH = td ? Math.round(td.getBoundingClientRect().height) : 0, botH = bd ? Math.round(bd.getBoundingClientRect().height) : 0;
      body.style.setProperty('--safeTop', topH + 'px');
      body.style.setProperty('--safeBot', botH + 'px');
      body.classList.remove('stacked');
      const sig = `${topH}:${botH}:${R.width}x${R.height}`;
      if (modeChanged || sig !== lastSafeSig) { S.camSnap = true; lastSafeSig = sig; }
      return;
    }
    const stacked = !!S.level && R.width <= 900 && c.style.display !== 'none' && r.style.display !== 'none';
    body.classList.toggle('stacked', stacked);
    if (modeChanged) S.camSnap = true;
    if (r.style.display === 'none') return;
    const foot = stacked ? c.offsetHeight + 10 : 0;
    body.style.setProperty('--foot', foot + 'px');
    body.style.setProperty('--stack', foot + r.offsetHeight + 12 + 'px');
  }
  const resize = () => {
    const vv = window.visualViewport;
    const w = Math.max(200, Math.round(vv ? vv.width : window.innerWidth)), h = Math.max(200, Math.round(vv ? vv.height : window.innerHeight));
    const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer:coarse)').matches;
    R.resize(w, h, Math.min(window.devicePixelRatio || 1, 2));
    fitFooter();
  };
  window.addEventListener('resize', resize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => fitFooter());
    ro.observe(root.querySelector('#topDock')); ro.observe(root.querySelector('#bottomDock'));
  }
  resize();
  const cv = root.querySelector('#scene');
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', e => { if (flow.active() && flow.up(e, false)) return; endDrag(e, false); });
  // a touch the system took away (an incoming call, a palm, a gesture) commits nothing
  cv.addEventListener('pointercancel', e => { if (flow.active() && flow.up(e, true)) return; endDrag(e, true); });
  cv.addEventListener('lostpointercapture', e => { if (flow.active() && flow.up(e, true)) return; if (S.drag && S.drag.id === e.pointerId) endDrag(e, true); });
  cv.addEventListener('contextmenu', e => e.preventDefault());
  window.addEventListener('blur', () => cancelDrag());     // another window took the focus mid-drag
  window.addEventListener('keydown', onKeyDown);

  let last = performance.now(), fitAt = 0;
  let broken = false;                                   // never let one bad frame kill the game loop
  const loop = now => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    if (broken) return;
    try {
      if (!flow.update(dt)) {                        // custom-flow chapters draw their own frames
        if (S.screen === 'title' || S.screen === 'map') updateDemo(dt);
        updateFlight(dt);
        if (S.screen === 'aim' || S.drag) refreshPreview();
        updateCamera(dt);
        render(dt);
      }
      if (now - fitAt > 400) { fitAt = now; fitFooter(); }
    } catch (err) {
      broken = true;
      console.error(err);
      ui.toast('出了点问题：' + (err && err.message), 'warn', 60000);
    }
  };
  setScreen('title');
  if (qs.get('level')) openLevel(qs.get('level'));
  else if (qs.get('skipTitle') === '1') start();
  requestAnimationFrame(loop);

  // read-only window for automated verification and curious players
  window.__GS = {
    state: () => ({ screen: S.screen, modal: S.modal, level: S.level && S.level.id, t0Day: S.t0Day, dv: S.dv, phi: S.phi, corr: S.corr.length,
      playIdx: S.playIdx, playing: S.playing, n: S.traj ? S.traj.n : 0, hash: S.traj ? S.traj.hash : null,
      outcome: S.traj ? S.traj.outcome : null, previewKind: S.preview ? S.preview.kind : null, status: ui.el.statusChip.textContent,
      settings: { sound: !!S.save.settings.sound, reducedMotion: !!S.save.settings.reducedMotion }, storageOk: !!storage(),
      fuelUsed: S.traj ? S.traj.fuelUsed : null, progress: S.save.progress, retro: S.retro, retroDir: brakeDir(), dragging: !!(S.drag && S.drag.c), await: !!S.await,
      /* chapter 4: the two clocks of the open flight (years), the pass round the hole, what it orbits */
      shipYears: S.traj ? S.traj.shipYears : null, earthYears: S.traj ? S.traj.flightYears : null,
      peri: S.traj && S.traj.peri ? { t: S.traj.peri.t, r: S.traj.peri.r, turn: S.traj.peri.turn } : null,
      center: S.L ? S.L.sun.name : null, blackHole: !!(S.L && S.L.blackHole), launchBody: S.L ? S.L.launch.name : null,
      clock: (() => { const m = ui.el.readout.textContent.match(/(船上时间|任务时间)([^地]+?)(地球时间([^\n]*?)\s*轨道能量|轨道能量)/); return m ? { ship: m[2].trim(), earth: m[4] ? m[4].trim() : null } : null; })(),
      /* planets drawn at their meeting points: { id, t (yr), blend 0..1 } while a glide is under way */
      meets: Object.keys(S.meets).filter(id => S.meets[id].blend > 0.005).map(id => ({ id, t: S.meets[id].t, blend: +S.meets[id].blend.toFixed(4) })),
      popups: R.popups,                               // call-outs alive on the canvas right now ("卡冈图雅 · 转向 107°")
      fixedDir: S.level && S.level.aimDir != null ? S.level.aimDir : null,
      relay: relay.state(),                              // the first chapter (G01-G05): direction, launch day, the burn at Jupiter's rim
      china: china && china.active() ? china.state() : null,
      drag: S.drag ? { kind: S.drag.kind, px: S.drag.px || 0, py: S.drag.py || 0, wasPlaying: !!S.drag.wasPlaying } : null,
      /* the burn under the pointer, exactly (world axes): not part of the plan until it is released */
      draft: S.drag && S.drag.kind === 'corr' && S.drag.c ? { i: S.drag.c.i, dvx: S.drag.c.dvx, dvy: S.drag.c.dvy } : null,
      dragBurn: S.drag && S.drag.c ? [+(Math.hypot(S.drag.c.dvx, S.drag.c.dvy) * KMS).toFixed(4), +(Math.atan2(S.drag.c.dvy, S.drag.c.dvx) / GS.DEG).toFixed(2), S.drag.i] : null,
      verdict: ui.el.resVerdict.textContent, stars: ui.el.resStars.textContent, travel: S.traj && S.realAt ? S.real / S.realAt[S.realAt.length - 1] : 0,
      corrList: S.corr.map(c => ({ i: c.i, dvx: c.dvx, dvy: c.dvy })),
      previewLimit: S.preview ? S.preview.limit : null, previewN: S.preview ? S.preview.tr.n : 0,
      zone: (() => { if (!S.traj) return null; const z = GS.sampleAt(S.traj, S.playIdx, TMP).zone; return z ? S.L.bodies[z - 1].id : null; })() }),
    aimScale: () => fuelPx() / S.level.fuel,
    /* the relay chapter: where the direction handle's knob and the probe are on screen (a real drag starts there) */
    relayKnob: () => relay.knob(), relayProbe: () => relay.probeScreen(), relayTarget: () => relay.targetScreen(), relayState: () => relay.state(), relayChoose: n => relay.choose(n), relayGo: () => relay.goOn(), relayLaunch: () => relay.launch(),
    earthScreen: () => { const f = aimMod.launchFrame(S.L, S.t0Day * DAY); return R.proj(f.pos[0], f.pos[1]); },
    /* screen-space drag delta that produces a given world-frame burn (inverse of the correction input mapping) */
    corrScreenDelta: (dvx, dvy) => {
      const cr = Math.cos(S.cam.rot), sr = Math.sin(S.cam.rot), k = KMS * 90;
      return [k * (dvx * cr - dvy * sr), -k * (dvx * sr + dvy * cr) * S.cam.tilt];
    },
    camera: () => ({ x: S.cam.x, y: S.cam.y, zoom: S.cam.zoom, tilt: S.cam.tilt, rot: S.cam.rot }),
    screenOf: id => { const b = S.L && S.L.byId[id]; if (!b) return null; GS.dmath.sincos(b.phase0 + b.omega * sceneTime(), SC); return R.proj(b.a * SC.c, b.a * SC.s); },
    probeScreen: () => { if (!S.traj) return null; const s = GS.sampleAt(S.traj, S.playIdx, TMP); return R.proj(s.x, s.y); },
    canvasSize: () => [R.width, R.height],
    open: id => openLevel(id), map, retry, briefDone, launch, pause: pauseToggle, skip,
    chinaState: () => (china ? china.state() : null), chinaCmd: (c, v, el) => china.cmd(c, v, el), chinaInput: (k, v) => china.input(k, v),
    setTime: d => setTime(d),
    setAimPx: (dx, dy) => {
      if (S.screen !== 'aim') return;
      const f = aimMod.launchFrame(S.L, S.t0Day * DAY), p = R.proj(f.pos[0], f.pos[1]);
      S.drag = { kind: 'aim', id: 1, ex: p[0], ey: p[1], scale: fuelPx() / S.level.fuel };
      moveAim(p[0] + dx, p[1] + dy); S.drag = null; S.pvDirty = true; S.pvAt = 0; refreshPreview();
    },
    correct: (kms, deg) => {
      if (S.screen !== 'flight' || !S.traj) return false;
      const i = clamp(Math.round(S.playIdx), 1, S.traj.n - 2), a = deg * GS.DEG, d = kms / KMS;
      applyCorrection({ i, dvx: d * Math.cos(a), dvy: d * Math.sin(a) });
      return true;
    },
    playback: () => (S.realAt ? { total: S.realAt[S.realAt.length - 1], real: S.real } : null),
    demo: () => ({ issued: S.demo.dv != null, dv: S.demo.dv, outcome: S.demo.traj.outcome, flightYears: S.demo.traj.flightYears }),
    /* where a level planet is drawn (world x, y, and how far it has slid toward the meeting point) */
    drawn: id => (S.drawn && S.drawn[id]) || null,
    fmtTime,                                             // the mission clock, for its own table test
    version: '1.0.0',
    aim(dx, dy) { if (S.screen !== 'aim' || !S.drag) return; moveAim(S.drag.ex + dx, S.drag.ey + dy); S.pvAt = 0; refreshPreview(); },
    beginAim() { if (S.screen === 'aim') { const f = aimMod.launchFrame(S.L, S.t0Day * DAY), p = R.proj(f.pos[0], f.pos[1]); S.drag = { kind: 'aim', id: 1, ex: p[0], ey: p[1], scale: fuelPx() / S.level.fuel }; } },
    endAim() { S.drag = null; S.pvDirty = true; S.pvAt = 0; refreshPreview(); },
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
