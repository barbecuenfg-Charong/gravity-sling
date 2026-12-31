'use strict';
/* Flow of the relay chapter (G01-G05): plan -> flight -> verdict, with the pause at Jupiter's rim.
 *
 * The main program hands a relay level over here entirely (openLevel, the frame loop, pointer and
 * keyboard input); the classic flow is not touched. Physics is never done in this file: the plan is
 * always simulated by the kernel (prediction with stopAt = the closest point, flight in full), and
 * the same trajectory is then played back. What lives here is the chapter's etiquette:
 *   - one knob (the direction handle): it snaps to detents, dragging further buys nothing, and
 *     tapping the empty map does nothing;
 *   - the plan is drawn only as far as the closest point of the next planet (or the first crash),
 *     with no verdict, no best angle, no stars;
 *   - the last real flight is one thin dashed line (never before the first flight);
 *   - a flyby is settled only when the probe is back outside the encounter sphere: no success is
 *     announced inside it;
 *   - G04/G05 pause once there, settle the Jupiter assist, then offer the one burn (减速 / 不点火 /
 *     加速, in 格), a preview of the Saturn leg, and 继续. No countdown;
 *   - fast-forward never steps over a crash, a closest approach, a zone exit or that decision.
 * Words and record rules come from relayText.js, so the tests read what the player is told. */
const GS = require('../core/index.js');
const { relayRules } = require('../core/relay');
const { sampleAt } = require('../core/simulate');
const saveMod = require('./save.js');
const T = require('./relayText');

const DAY = GS.DAYS, DEG = GS.DEG;
const clamp = (v, a, b) => (v > b ? b : v < a ? a : v);
const SC = { s: 0, c: 1 }, TMP = {};
const PLAN_COLOR = [170, 236, 255], LAST_COLOR = [150, 176, 210], BURN_COLOR = [255, 214, 130];

function createRelay(g) {
  let rl = null;                                   // the chapter's state (also on S.rl)
  const S = () => g.S(), ui = () => g.ui(), R = () => g.R(), sfx = () => g.sfx();

  // ---------------------------------------------------------------- state
  function fresh(level) {
    const rules = relayRules(level);
    return {
      level, L: GS.compileLevel(level), R: rules, decor: [],
      phase: 'plan',                               // plan | flight | result
      theta: rules.theta.start, day: rules.days[0], cells: 0,
      drag: null, pvDirty: true, preview: null, last: null,
      traj: null, realAt: null, evs: [], mins: [], evPtr: 0, playIdx: 0, real: 0, playing: false, rate: 1, endAt: 0,
      decisionIdx: -1, decided: true, choice: 0, satPrev: null, launched: null,
      fail: { type: null, n: 0, shown: false },    // consecutive failures of one kind (this session)
      establishAt: 0,                                // > 0 while the opening wide view is held before the glide in
    };
  }
  const active = () => !!(rl && S().screen !== 'title' && S().screen !== 'map');
  const plan = () => ({ t0: rl.day * DAY, theta: rl.theta, k: T.kOfCells(rl.cells, rl.R) });
  const planOf = p => ({ t0: (p.day || 0) * DAY, theta: p.theta, k: p.k || 0 });
  const pending = () => rl.phase === 'flight' && !rl.decided && !rl.playing && rl.decisionIdx >= 0 && rl.playIdx >= rl.decisionIdx;

  function decorOf(level) {
    // the rest of the solar system as a quiet backdrop; the level's own planets are drawn by the flow
    return Object.keys(GS.CATALOG).filter(id => id !== 'sun' && !(level.bodies || []).includes(id))
      .map(id => GS.makeBody(id, GS.CATALOG[id], (GS.DEFAULT_PHASE_DEG[id] || 0) * GS.DEG));
  }
  function resetResultExtras() {
    const u = ui();
    u.el.resPostcard.style.display = 'none'; u.el.resAch.style.display = 'none'; u.el.resSci.style.display = 'none';
    u.el.btnResAlt.style.display = 'none'; u.el.btnRetry.innerHTML = '再试一次 <kbd>R</kbd>';
  }
  /** The footer of the planning screen is the chapter's own: no time slider; the reset button stays
 *  (a touch player has no R key) and puts the suggested plan back. */
  function relayHud(on) {
    const u = ui();
    u.el.timeRow.style.display = 'none';
    u.el.btnAimReset.style.display = '';
    u.el.btnAimReset.textContent = on ? '↺ 重置方向' : '↺ 重置瞄准';
    u.el.btnAimReset.title = on ? '回到建议的方向和出发日（R）' : '重置瞄准';
    u.el.relayCtl.style.display = on ? 'flex' : 'none';
    document.body.classList.toggle('has-time', false);
    if (!on) { hidePanel(); hideHint(); }
  }

  // ---------------------------------------------------------------- entering / leaving
  function open(level) {
    const s = S();
    s.level = level; s.L = GS.compileLevel(level);
    rl = s.rl = fresh(level);
    rl.decor = decorOf(level);
    s.corr = []; s.dv = 0; s.phi = 0; s.t0Day = rl.day; s.preview = null; s.traj = null; s.playIdx = 0; s.real = 0; s.modal = null; s.drag = null;
    ui().inLevel(true); ui().mission(level);
    ui().timeRange(0, 0);
    resetResultExtras();
    if (!s.save.seenBrief.includes(level.id) && !g.qs.has('nobrief')) {
      ui().brief(level, true); g.setScreen('brief'); relayHud(false);
      ui().el.btnBriefGo.textContent = '开始规划';
    } else toPlan();
    sfx().play('click');
  }
  function briefDone() {
    const s = S();
    if (!s.save.seenBrief.includes(rl.level.id)) { s.save.seenBrief.push(rl.level.id); g.persist(); }
    toPlan(false, true);
  }
  /** Called whenever the game leaves the chapter: the footer goes back to the classic one. */
  function leave() { if (rl) rl = null; relayHud(false); }
  function toPlan(keepFail, establish) {
    const s = S();
    rl.phase = 'plan'; rl.traj = null; s.traj = null; rl.preview = null; rl.pvDirty = true; rl.satPrev = null;
    s.corr = []; s.playIdx = 0; s.real = 0; s.playing = false;
    if (!keepFail) rl.fail = { type: rl.fail ? rl.fail.type : null, n: rl.fail ? rl.fail.n : 0, shown: false };
    hidePanel();
    g.setScreen('aim'); relayHud(true);
    const last = s.save.relay.last[rl.level.id];
    rl.last = last ? GS.simulate(rl.level, planOf(last)) : null;   // the dashed line: the last real flight
    if (rl.fail.n >= 2 && T.hintFor(rl.fail.type)) { if (!rl.fail.shown) showHint(T.hintFor(rl.fail.type)); }
    else hideHint();
    planCamera(s.camT);
    rl.establishAt = 0;
    if (establish) {                                         // first the whole scene (the line to be crossed, or the planet ahead), then the glide in
      wideCamera(s.cam); s.cam.zoom = Math.max(40, s.cam.zoom * 0.5);
      rl.establishAt = performance.now() + 700;
    } else { s.cam.x = s.camT.x; s.cam.y = s.camT.y; s.cam.zoom = s.camT.zoom; s.cam.tilt = s.camT.tilt; s.cam.rot = s.camT.rot; }
    updatePlanHud();
  }

  // ---------------------------------------------------------------- planning
  function setTheta(t) { rl.theta = t; rl.pvDirty = true; }
  /** Continuous slider from the footer (locked levels ignore it): still lands on the level's detents. */
  function slide(v) {
    if (!rl || rl.phase !== 'plan' || rl.R.theta.min === rl.R.theta.max || !Number.isFinite(v)) return;
    setTheta(T.snapTheta(clamp(v, rl.R.theta.min, rl.R.theta.max), rl.R));
  }
  function step(n) {
    if (rl.phase !== 'plan') return;
    const th = rl.R.theta;
    setTheta(clamp(Math.round((rl.theta + n * th.step) * 1000) / 1000, th.min, th.max));
    sfx().play('tick');
  }
  function dayStep(n) {
    const days = rl.R.days;
    if (days.length < 2 || rl.phase !== 'plan') return;
    rl.day = days[clamp(days.indexOf(rl.day) + n, 0, days.length - 1)];
    S().t0Day = rl.day; rl.pvDirty = true; sfx().play('tick');
  }
  function resetPlan() { setTheta(rl.R.theta.start); rl.day = rl.R.days[0]; rl.cells = 0; rl.pvDirty = true; }
  /** Fills reference theta / launch day from the guide modal while planning (never mid-flight). */
  function applyExample(theta, day) {
    if (theta && typeof theta === 'object') { day = theta.day; theta = theta.theta; }
    if (!rl || rl.phase !== 'plan') return false;
    if (theta != null) setTheta(T.snapTheta(theta, rl.R));
    if (day != null && rl.R.days && rl.R.days.includes(day)) { rl.day = day; S().t0Day = day; }
    rl.cells = 0; rl.pvDirty = true;
    return true;
  }

  function refreshPreview() {
    rl.pvDirty = false;
    // the plan is known only as far as the closest point of the assist planet (or the first crash)
    rl.preview = GS.simulate(rl.level, plan(), { stopAt: rl.R.assist });
    updatePlanHud();
  }
  const fmtTheta = t => (t >= 0 ? '+' : '−') + Math.abs(t).toFixed(Number.isInteger(t) ? 0 : 1) + '°';
  function updatePlanHud() {
    const u = ui(), s = S(), Rl = rl.R, pv = rl.preview;
    u.el.rcAngle.textContent = fmtTheta(rl.theta);
    u.el.rcMinus.disabled = rl.theta <= Rl.theta.min + 1e-9;
    u.el.rcPlus.disabled = rl.theta >= Rl.theta.max - 1e-9;
    if (Rl.days.length > 1) {
      u.el.rcDays.innerHTML = '<span class="lbl">出发日</span>' + Rl.days.map(d => `<button class="small rc-day${d === rl.day ? ' on' : ''}" data-day="${d}" aria-pressed="${d === rl.day}">第 ${d} 天</button>`).join('');
      u.el.rcDays.querySelectorAll('.rc-day').forEach(b => b.addEventListener('click', () => { rl.day = parseFloat(b.dataset.day); s.t0Day = rl.day; rl.pvDirty = true; sfx().play('tick'); }));
    } else u.el.rcDays.innerHTML = '';
    const best = s.save.relay.best[rl.level.id];
    const locked = Rl.theta.min === Rl.theta.max;
    const rg = u.el.relayThetaRange, lbl = u.el.relayCtl ? u.el.relayCtl.querySelector('.lbl') : null;
    if (rg) {
      rg.style.display = locked ? 'none' : 'inline-block';
      if (!locked) { rg.min = Rl.theta.min; rg.max = Rl.theta.max; rg.step = Rl.theta.step; rg.value = rl.theta; }
    }
    if (lbl) lbl.textContent = locked ? '方向（锁定）' : '方向';
    u.readout(`<div class="big">${fmtTheta(rl.theta)}<small>方向</small></div>
      <div class="row"><span>首推（定值）</span><b>${(Rl.burn * GS.KMS).toFixed(2)} km/s</b></div>
      <div class="row"><span>出发</span><b>第 ${rl.day} 天</b></div>
      ${Rl.kMax ? `<div class="row"><span>修正燃料</span><b>${T.cellsOf(Rl.kMax, Rl)} 格 · 飞掠木星后用</b></div>` : ''}
      ${best ? `<div class="row opt"><span>个人最佳</span><b>${fmtTheta(best.theta)} · ${T.burnWord(best.k, Rl)}</b></div>` : ''}`);
    let status = '调整方向 · 松手会落到档位', kind = '', pulse = false;
    if (pv && !pv.ok) { status = '这个方向发射不了'; kind = 'bad'; }
    else if (pv && pv.preview) {
      const p = pv.preview, jb = rl.L.byId[Rl.assist];
      status = p.entered ? `路线进入${jb.name}相遇区 · 只画到近点` : `没有进入${jb.name}相遇区 · 还差 ${T.au(p.miss)} AU`;
      kind = p.entered ? '' : 'warn';
    } else if (pv && pv.outcome && /^impact/.test(pv.outcome.type)) { status = `路线一头扎进${rl.L.byId[pv.outcome.body] ? rl.L.byId[pv.outcome.body].name : '行星'} · 画到撞点`; kind = 'warn'; }
    u.status(status, kind, pulse);
    if (S().mMode || S().tMode) u.hint(`${locked ? '<b>方向已定</b>' : '<b>拖下方滑块</b>或点 −＋ 调方向'}${Rl.days.length > 1 ? ' · 点下方出发日按钮' : ''} · 点<b>发射</b>出发<br>${rl.level.hint || ''}`);
    else u.hint(`${locked ? '<b>方向已定</b>（任务团队给的）' : '<b>拖底部滑块或方向柄</b>调方向'} · <kbd>←</kbd><kbd>→</kbd> 一档一档${Rl.days.length > 1 ? ' · <kbd>[</kbd><kbd>]</kbd> 换出发日' : ''} · <kbd>回车</kbd> 发射<br>${rl.level.hint || ''}`);
  }
  function showHint(text) {
    ui().el.relayHintText.textContent = '提示：' + text;
    ui().el.relayHintBox.style.display = 'flex';
    rl.fail.shown = true;
  }
  function hideHint() { if (ui()) ui().el.relayHintBox.style.display = 'none'; }
  function hintClose() { rl.fail.shown = true; hideHint(); }

  // ---------------------------------------------------------------- camera
  /** Where a body is at an absolute time (years). */
  function at(b, t) { GS.dmath.sincos(b.phase0 + b.omega * t, SC); return [b.a * SC.c, b.a * SC.s]; }
  /** Sample i of a flight, moved into the company of a body drawn at `home`: the relay chapter's
   *  close-ups are the planet's own view (where things are relative to it at that very moment). */
  /** When sample i was lived: the grid, except the last sample, which is the exact end state. */
  function timeOf(tr, i) { return tr.launchDay * DAY + (tr.outcome && i === tr.n - 1 ? tr.outcome.t : i * tr.dt); }
  function shift(tr, i, b, home) { const p = at(b, timeOf(tr, i)); return [tr.X[i] + home[0] - p[0], tr.Y[i] + home[1] - p[1]]; }
  /** Ahead of the planet (+1) or behind it (-1) at the closest point of a prediction: where the probe
   *  is, projected on the planet's way (the kernel's rule for a flown flyby). */
  function previewSide(pv, b) {
    if (!pv || !pv.ok || !pv.preview) return 0;
    const i = pv.n - 1, t = b.phase0 + b.omega * (pv.launchDay * DAY + i * pv.dt), p = at(b, pv.launchDay * DAY + i * pv.dt);
    const d = (pv.X[i] - p[0]) * -Math.sin(t) + (pv.Y[i] - p[1]) * Math.cos(t);
    return Math.abs(d) < 1e-9 ? 0 : d > 0 ? 1 : -1;
  }
  /** The planning frame, the same for every attempt of a level: the assist planet's own company (it
   *  stands still; the route is where it is relative to the planet at each moment), close enough that
   *  the planet's edge is its true hit radius. The probe sits under the top bar with the handle on
   *  it; the goal is named at the foot of the view (see render()). */
  function planCamera(out) {
    const r = R(), L = rl.L, lp = L.launch.pos0, W = r.width, H = r.height, small = H < 560;
    const jb = L.byId[rl.R.assist], J = at(jb, rl.day * DAY);
    if ((S().mMode || S().tMode) && g.safeFrame) {   // tablet / portrait phone: place probe + handle + Jupiter between measured docks
      const sf = g.safeFrame();
      const probeY = sf.y + Math.min(64, Math.max(44, sf.h * 0.13));
      const jupBotY = sf.y + sf.h - 6;
      const span = Math.max(0.35, lp[1] - (J[1] - jb.soi));
      const maxZByW = (sf.w * 0.9) / (2 * jb.soi * 1.1);
      const zoom = clamp(Math.min((jupBotY - probeY) / span, maxZByW), 25, 900);
      out.x = lp[0] - (sf.cx - W / 2) / zoom;
      out.y = lp[1] + (probeY - H / 2) / zoom;
      out.zoom = zoom; out.tilt = 1; out.rot = 0;
      return;
    }
    const topPad = (small ? 54 : 60) + handleLen() + (small ? 18 : 26), botPad = small ? 40 : 150;
    const dy = Math.max(0.3, lp[1] - J[1]);
    let x0 = Math.min(J[0] - jb.soi, lp[0]), x1 = Math.max(J[0] + jb.soi, lp[0]);
    if (rl.last && rl.last.ok) { const s = shift(rl.last, 0, jb, J); x0 = Math.min(x0, s[0]); x1 = Math.max(x1, s[0]); }
    const zoom = clamp(Math.min((H - topPad - botPad) / (dy + jb.soi), (W * 0.8) / Math.max(0.5, x1 - x0)), small ? 120 : 180, 900);
    const yJ = topPad + dy * zoom;
    out.x = (x0 + x1) / 2; out.y = J[1] - (H / 2 - yJ) / zoom; out.zoom = zoom; out.tilt = 1; out.rot = 0;
  }
  /** The place on screen of the planet ahead while the burn is being chosen: under the panel on a
   *  wide window, beside it on a narrow one. */
  function decisionBox() {
    const r = R(), box = ui().el.relayPanel.getBoundingClientRect(), narrow = r.width < 1000;
    if (narrow) return { cx: (box.right + r.width) / 2, cy: r.height * 0.56, rad: Math.max(44, Math.min((r.width - box.right) / 2 - 14, r.height * 0.3)), narrow };
    // PC wide screen: dock the decision panel on the left and give Saturn a large, unobstructed close-up
    // on the right (previously the panel floated centered over the small view beneath it).
    const leftW = Math.min(540, r.width * 0.46), leftEdge = 24 + leftW;
    return { cx: leftEdge + (r.width - leftEdge) / 2, cy: r.height * 0.48,
      rad: Math.max(90, Math.min(210, (r.width - leftEdge) / 2 - 44, r.height * 0.30)), narrow: false };
  }
  /** The whole scene: the probe's start, the goal, and (for Saturn) the planet ahead. Verdicts are
   *  shown on this frame, so two attempts can be compared at a glance. */
  function wideCamera(out) {
    const r = R(), L = rl.L, Rl = rl.R, lp = L.launch.pos0, W = r.width, H = r.height, availH = Math.max(200, H - 150);
    const pts = [[lp[0], lp[1] + 0.22], [lp[0] - 0.35, lp[1] - 0.1], [lp[0] + 0.35, lp[1] - 0.1]];
    if (Rl.goal === 'line') {
      for (const x of [-1.6, 0, 1.6]) pts.push([lp[0] + x, -Math.sqrt(Rl.line * Rl.line - x * x) - 0.30]);
    } else {
      const sb = L.byId[Rl.target];
      for (const t of [rl.day * DAY, 2.6 + rl.day * DAY]) {
        GS.dmath.sincos(sb.phase0 + sb.omega * t, SC);
        pts.push([sb.a * SC.c - sb.soi - 0.25, sb.a * SC.s - sb.soi - 0.25], [sb.a * SC.c + sb.soi + 0.25, sb.a * SC.s + sb.soi + 0.25]);
      }
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const zoom = clamp(Math.min(availH / Math.max(0.5, y1 - y0), (W * 0.9) / Math.max(0.5, x1 - x0)), 8, 320);
    out.x = (x0 + x1) / 2; out.y = y1 - (H / 2 - 74) / zoom; out.zoom = zoom; out.tilt = 1; out.rot = 0;
  }
  function flightZoom(x, y, zoneIdx) {
    const r = R(), m = Math.min(r.width, r.height);
    if (zoneIdx >= 0) {
      const b = rl.L.bodies[zoneIdx];
      const s = sampleAt(rl.traj, rl.playIdx, TMP);
      GS.dmath.sincos(b.phase0 + b.omega * (rl.traj.launchDay * DAY + s.t), SC);
      const d = Math.hypot(x - b.a * SC.c, y - b.a * SC.s);
      return Math.min((m * 0.94) / (2 * clamp(d * 2.4, 0.10, 0.42)), 3800);
    }
    const rr = Math.hypot(x, y);
    return Math.min((m * 0.9) / 6.8, (m * 0.9) / (2.3 * rr), 110);
  }
  function flightCamera(out) {
    const tr = rl.traj, s = sampleAt(tr, rl.playIdx, TMP), L = rl.L, r = R(), m = Math.min(r.width, r.height);
    let tx = s.x, ty = s.y, zoom = flightZoom(s.x, s.y, s.zone ? s.zone - 1 : -1), tilt = 0.8;
    if (s.zone) {
      const b = L.bodies[s.zone - 1];
      GS.dmath.sincos(b.phase0 + b.omega * (tr.launchDay * DAY + s.t), SC);
      const k = clamp(0.6 * Math.hypot(s.x - b.a * SC.c, s.y - b.a * SC.s) / b.soi, 0, 0.5);
      tx = s.x + (b.a * SC.c - s.x) * k; ty = s.y + (b.a * SC.s - s.y) * k; tilt = 0.88;
    }
    if (pending() && rl.satPrev) {                  // the choice at Jupiter's rim is made in Saturn's company
      const sb = L.byId[rl.R.target], mt = rl.satPrev.preview ? rl.satPrev.preview.t : s.t;
      const sm = at(sb, tr.launchDay * DAY + mt), b = decisionBox(), zoom = b.rad / sb.soi;
      out.x = sm[0] + (r.width / 2 - b.cx) / zoom; out.y = sm[1] - (r.height / 2 - b.cy) / zoom; out.zoom = zoom; out.tilt = 1; out.rot = 0;
      return;
    }
    out.x = tx; out.y = ty; out.zoom = zoom; out.tilt = tilt; out.rot = 0;
  }

  // ---------------------------------------------------------------- flight
  const idxOf = (tr, t) => clamp(Math.round(t / tr.dt), 0, tr.n - 1);
  /** Real time spent on each sample: slow near every closest approach, and otherwise as fast as it
   *  takes to tell the whole flight in about seventeen seconds. */
  function buildPlayback(tr) {
    const n = tr.n, mins = tr.flybys.map(f => ({ t: f.minT, w: 0.05 + 0.1 * Math.min(0.3, f.tOut - f.tIn) }));
    const warp = new Float64Array(n), near = new Uint8Array(n);
    let nearT = 0, cruiseT = 0;
    for (let i = 0; i < n; i++) {
      const t = i * tr.dt;
      let slow = 1;
      for (const m of mins) { const u = (t - m.t) / m.w; slow = Math.min(slow, 1 - 0.9 * Math.exp(-u * u)); }
      let w = (58 / flightZoom(tr.X[i], tr.Y[i], tr.Z[i] - 1)) * slow * clamp(t / 0.04 + 0.12, 0.12, 1);
      w = clamp(w, 0.004, 6);
      warp[i] = w; near[i] = slow < 0.5 ? 1 : 0;
      if (near[i]) nearT += tr.dt / w; else cruiseT += tr.dt / w;
    }
    const nearBudget = Math.min(nearT, 6.5), kn = nearT / Math.max(1e-9, nearBudget), kc = cruiseT / Math.max(2.5, 17 - nearBudget);
    const realAt = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) { realAt[i] = acc; acc += tr.dt / (warp[i] * (near[i] ? kn : kc)); }
    rl.realAt = realAt;
    rl.evs = tr.events.filter(e => e.t != null && e.type !== 'outcome').map(e => ({ e, i: idxOf(tr, e.t) })).sort((a, b) => a.i - b.i);
    rl.mins = tr.flybys.map(f => Math.max(0, idxOf(tr, f.minT) - 36));
    const d = tr.events.find(e => e.type === 'ringOut' && e.body === rl.R.assist);
    rl.decisionIdx = rl.R.kMax > 0 && d ? idxOf(tr, d.t) : -1;
  }
  function idxAtReal(r) {
    const a = rl.realAt, n = a.length;
    let lo = 0, hi = n - 1;
    if (r >= a[n - 1]) return n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (a[mid] <= r) lo = mid; else hi = mid; }
    const span = a[hi] - a[lo];
    return span > 0 ? lo + (r - a[lo]) / span : lo;
  }
  function launch() {
    if (!rl || rl.phase !== 'plan') return;
    const tr = GS.simulate(rl.level, plan());
    if (!tr.ok) { ui().toast(tr.invalid === 'overfuel' ? '修正燃料不够' : tr.invalid === 'burn' ? '点火只能一格一格地来' : '这个方向发射不了', 'warn'); return; }
    rl.drag = null; hideHint();
    rl.launched = { theta: rl.theta, day: rl.day, k: 0 };
    startFlight(tr, 0);
    sfx().play('launch'); R().flash([210, 235, 255], 0.16); R().shake(5);
  }
  function startFlight(tr, at) {
    const s = S();
    rl.phase = 'flight'; rl.traj = tr; s.traj = tr;
    buildPlayback(tr);
    rl.decided = rl.decisionIdx < 0; rl.choice = 0; rl.satPrev = null;
    rl.real = rl.realAt[at]; rl.playIdx = at; rl.evPtr = 0; rl.endAt = 0; rl.playing = true; rl.rate = 1;
    rl.evs.forEach(rec => { if (rec.i <= at) rl.evPtr++; });
    s.playIdx = at; s.real = rl.real; s.realAt = rl.realAt; s.playing = true; s.preview = null;
    hidePanel();
    g.setScreen('flight'); ui().mode('flight'); relayHud(false);
  }
  function fireEvent(rec) {
    const e = rec.e, tr = rl.traj, s = sampleAt(tr, rec.i, TMP);
    if (e.type === 'ringIn') { sfx().play('ringIn'); R().flash([140, 200, 255], 0.06); }
    else if (e.type === 'ringOut') {
      const f = tr.flybys.find(x => x.body === e.body && Math.abs(x.tOut - e.t) < 1e-9);
      if (f) {
        // settled here, and not before: whether a burn was made, and what the planet did to the speed
        const burnt = tr.corrections.some(c => c.t >= f.tIn - 1e-9 && c.t <= f.tOut + 1e-9);
        const nm = rl.L.byId[f.body].name;
        R().popup(s.x, s.y, `${nm}飞掠 · ${burnt ? '点火 ' + T.burnWord(tr.plan.k, rl.R) : '未点火（纯引力）'}`, [200, 228, 255]);
        R().popup(s.x, s.y - 30, `日心速率 ${f.dv >= 0 ? '+' : '−'}${Math.abs(f.dv).toFixed(2)} km/s`, f.dv >= 0 ? [170, 255, 210] : [255, 190, 140]);
        sfx().play('tick'); R().flash([170, 210, 255], 0.1);
      }
    } else if (e.type === 'crash') {
      sfx().play('crash'); R().flash([255, 120, 90], 0.5); R().shake(18);
      R().burst(s.x, s.y, [255, 170, 90], 70, 0.9); R().burst(s.x, s.y, [255, 240, 200], 30, 1.4);
    } else if (e.type === 'cross') {
      R().popup(s.x, s.y, e.line >= 50 ? `越过 ${e.line} AU` : `越过中继线 · ${e.line.toFixed(2)} AU`, [170, 255, 210]);
      sfx().play('sling', 0.5); R().flash([190, 255, 220], 0.2);
    } else if (e.type === 'correction') { sfx().play('burn'); R().burst(s.x, s.y, [255, 210, 140], 26, 0.5); }
  }
  function triggerUpTo(idx) {
    while (rl.evPtr < rl.evs.length && rl.evs[rl.evPtr].i <= idx) fireEvent(rl.evs[rl.evPtr++]);
  }
  function stepFlight(dt) {
    const s = S(), tr = rl.traj;
    if (rl.playing) {
      rl.real += dt * rl.rate;
      if (!rl.decided && rl.real >= rl.realAt[rl.decisionIdx]) { rl.real = rl.realAt[rl.decisionIdx]; rl.playing = false; }
      const end = rl.realAt[tr.n - 1];
      if (rl.real >= end) { rl.real = end; if (rl.endAt <= 0) { rl.endAt = 1e-3; onOutcome(); } }
      rl.playIdx = idxAtReal(rl.real);
      triggerUpTo(Math.floor(rl.playIdx));
      if (rl.endAt > 0) { rl.endAt += dt; if (rl.endAt > 1.1) return finish(); }
      if (pending()) openDecision();
    }
    s.playIdx = rl.playIdx; s.real = rl.real; s.playing = rl.playing;
    flightHud();
  }
  function flightHud() {
    const u = ui(), tr = rl.traj, s = sampleAt(tr, rl.playIdx, TMP), o = tr.outcome, end = rl.endAt > 0;
    const speed = Math.hypot(s.vx, s.vy) * GS.KMS;
    const E = tr.ES[Math.floor(rl.playIdx)];
    const f = tr.flybys.find(x => x.tIn <= s.t && s.t <= x.tOut) || null;
    const done = tr.flybys.filter(x => x.tOut <= s.t);
    const tShow = end ? o.t : s.t;
    u.readout(`<div class="big">${speed.toFixed(1)}<small>km/s 日心</small></div>
      <div class="row"><span>任务时间</span><b>${g.fmtTime(tShow)}</b></div>
      <div class="row"><span>离太阳</span><b>${Math.hypot(s.x, s.y).toFixed(2)} AU</b></div>
      <div class="row opt"><span>轨道能量</span><b style="color:${E > 0 ? 'var(--ok)' : 'var(--ink)'}">${E > 0 ? '逃逸轨道 ✓' : '被太阳束缚'}</b></div>
      ${rl.R.kMax ? `<div class="pips">${Array.from({ length: T.cellsOf(rl.R.kMax, rl.R) }, (_, k) => `<i class="${k < T.cellsOf(tr.plan.k || 0, rl.R) ? 'on' : ''}"></i>`).join('')}<span style="font-size:11px;color:var(--dim);margin-left:6px">修正</span></div>` : ''}`);
    let status, kind = '', pulse = false;
    const zb = s.zone ? rl.L.bodies[s.zone - 1] : null;
    if (pending()) { status = '木星借力已结算 · 选择离开时的点火'; kind = 'warn'; pulse = true; }
    else if (end) { status = o.success ? '任务完成' : '任务结束'; kind = o.success ? 'ok' : 'bad'; }
    else if (!rl.playing) status = '已暂停';
    else if (zb) { status = `已进入${zb.name}相遇区${f && f.tIn < s.t ? ' · 飞掠中' : ''}`; kind = 'warn'; pulse = true; }
    else { status = done.length ? `飞掠${done.map(x => rl.L.byId[x.body].name).join('、')}之后 · 巡航中` : '巡航中'; kind = E > 0 ? 'ok' : ''; }
    u.status(status, kind, pulse);
  }
  function onOutcome() {
    const o = rl.traj.outcome, r = R(), sf = sfx();
    if (o.success) { sf.play('win'); r.flash(o.type === 'escape' ? [150, 255, 200] : [255, 230, 160], 0.22); }
    else if (o.type.indexOf('impact') !== 0) sf.play('lose');
  }
  function pauseToggle() {
    if (rl.phase !== 'flight' || pending() || rl.endAt > 0) return;
    rl.playing = !rl.playing; sfx().play('tick');
  }
  /** Jumps to the next thing that matters: never past a crash, a closest approach, a zone exit or
   *  the decision at Jupiter's rim. */
  function skip() {
    if (rl.phase !== 'flight' || pending() || rl.endAt > 0) return;
    const cur = Math.ceil(rl.playIdx);
    let target = rl.traj.n - 1;
    for (const i of rl.evs.map(rec => rec.i).concat(rl.mins)) if (i > cur + 1 && i < target) target = i;
    if (!rl.decided && rl.decisionIdx > cur && rl.decisionIdx < target) target = rl.decisionIdx;
    rl.real = rl.realAt[target]; rl.playIdx = target; rl.playing = true;
    sfx().play('tick');
  }

  // ---------------------------------------------------------------- the burn at Jupiter's rim
  function satPreview(cells) {
    const p = rl.launched;
    rl.satPrev = GS.simulate(rl.level, { t0: p.day * DAY, theta: p.theta, k: T.kOfCells(cells, rl.R) }, { stopAt: rl.R.target });
  }
  function satPreviewText() {
    const pv = rl.satPrev, Rl = rl.R, sb = rl.L.byId[Rl.target];
    if (!pv.ok) return '这样点不了火';
    const p = pv.preview;
    if (pv.outcome && /^impact/.test(pv.outcome.type)) return `会撞上${rl.L.byId[pv.outcome.body] ? rl.L.byId[pv.outcome.body].name : '行星'}`;
    if (p && !p.entered) return `没有进入${sb.name}相遇区 · 还差 ${T.au(p.miss)} AU`;
    if (p && Rl.goal === 'saturn') {
      const inBand = p.d >= Rl.photo[0] && p.d <= Rl.photo[1], w = previewSide(pv, sb) > 0 ? '前' : '后';
      return inBand ? `从${sb.name}${w}方进入取景区 · 最近 ${p.d.toFixed(3)} AU` : p.d <= Rl.passDist ? `从${sb.name}${w}方掠过 · 最近 ${p.d.toFixed(3)} AU · 取景区外` : `离${sb.name}太远 · 最近 ${p.d.toFixed(3)} AU`;
    }
    return p ? `从${sb.name}${previewSide(pv, sb) > 0 ? '前' : '后'}方掠过 · 最近 ${p.d.toFixed(3)} AU` : '前方是' + sb.name;
  }
  /** Full-flight outcome for one burn choice (cached per decision panel). Corridor `satPrev` above is
   *  still used for the canvas line and side label; this is what tells the player whether the burn
   *  actually earns Saturn's assist and escape (previously the panel stopped at Saturn's near point
   *  and never saw whether the second assist succeeded — choices that failed looked alike). */
  function fullFor(cells) {
    if (!rl._choiceFull) rl._choiceFull = Object.create(null);
    if (!rl._choiceFull[cells]) {
      const p = rl.launched;
      rl._choiceFull[cells] = GS.simulate(rl.level, { t0: p.day * DAY, theta: p.theta, k: T.kOfCells(cells, rl.R) });
    }
    return rl._choiceFull[cells];
  }
  function choiceInfo() {
    return T.decisionPreview(rl.R, satPreviewText(), fullFor(rl.choice),
      id => (rl.L.byId[id] ? rl.L.byId[id].name : '目标天体'));
  }
  function renderChoiceText() {
    const el = ui().el.relayPanel.querySelector('#rpPrev');
    if (!el) return;
    const info = choiceInfo();
    el.textContent = info.text;
    el.className = 'rp-prev ' + info.kind;
    drawDecisionPreview();
  }
  /** Touch modes put the Saturn-relative corridor preview inside the card itself: the decision
   *  card is too tall on portrait iPad / phone for a background-only preview to stay visible. */
  function drawDecisionPreview() {
    if (!rl || !rl.satPrev || !ui()) return;
    const cv = ui().el.relayPanel.querySelector('#rpPreviewCanvas'), cap = ui().el.relayPanel.querySelector('#rpVisCap');
    if (!cv || !cv.getContext) return;
    const r = cv.getBoundingClientRect(), W = Math.max(280, Math.round((r.width || 600) * 1.5)), H = Math.max(100, Math.round((r.height || 170) * 1.5));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const c = cv.getContext('2d'), L = rl.L, Rl = rl.R, sb = L.byId[Rl.target], pv = rl.satPrev, zi = L.bodies.indexOf(sb) + 1;
    const cx = W / 2, cy = H / 2, zoom = Math.min(W * 0.42, H * 0.88) / Math.max(0.05, sb.soi);
    c.clearRect(0, 0, W, H); c.fillStyle = '#040d1e'; c.fillRect(0, 0, W, H);
    // orbit band and encounter boundary (drawn to scale in this local frame)
    c.save(); c.strokeStyle = 'rgba(150,180,220,.26)'; c.lineWidth = 1; c.setLineDash([5, 6]);
    c.beginPath(); c.arc(cx, cy, sb.soi * zoom, 0, Math.PI * 2); c.stroke(); c.restore();
    if (Rl.photo) {
      c.beginPath(); c.arc(cx, cy, Rl.photo[1] * zoom, 0, Math.PI * 2); c.arc(cx, cy, Rl.photo[0] * zoom, 0, Math.PI * 2, true);
      c.fillStyle = 'rgba(232,207,150,.22)'; c.fill('evenodd');
    }
    let start = 0, entered = false;
    for (let i = 0; i < pv.n; i++) if (pv.Z[i] === zi) { start = Math.max(0, i - 6); entered = true; break; }
    if (!entered) start = Math.max(0, pv.n - 260);
    const pts = [];
    for (let i = start; i < pv.n; i++) {
      const t = pv.launchDay * DAY + i * pv.dt, ang = sb.phase0 + sb.omega * t;
      const s = Math.sin(ang), co = Math.cos(ang);
      pts.push([cx + (pv.X[i] - sb.a * co) * zoom, cy - (pv.Y[i] - sb.a * s) * zoom, i]);
    }
    if (pts.length > 1) {
      c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
      for (const q of pts) c.lineTo(q[0], q[1]);
      c.lineWidth = 6; c.strokeStyle = 'rgba(255,214,130,.18)'; c.stroke();
      c.lineWidth = 2.6; c.strokeStyle = '#ffd682'; c.stroke();
      const p0 = pts[0];
      c.fillStyle = '#74ebff'; c.beginPath(); c.arc(p0[0], p0[1], 4.5, 0, Math.PI * 2); c.fill();
      c.font = '500 12px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'; c.fillStyle = '#a8e8f6'; c.textAlign = 'center';
      c.fillText('起点', clamp(p0[0], 24, W - 24), clamp(p0[1] - 10, 14, H - 8));
    }
    // Saturn body + ring + prograde arrow
    const R0 = Math.max(12, Math.min(28, sb.r * zoom * 1.4));
    c.save(); c.translate(cx, cy); c.rotate(-0.32); c.scale(1, 0.32);
    c.strokeStyle = 'rgba(230,207,154,.72)'; c.lineWidth = 5; c.beginPath(); c.arc(0, 0, R0 * 1.75, 0, Math.PI * 2); c.stroke();
    c.restore();
    c.fillStyle = '#e8d5a5'; c.beginPath(); c.arc(cx, cy, R0, 0, Math.PI * 2); c.fill();
    const angle = sb.phase0 + sb.omega * (pv.launchDay * DAY + (pv.preview ? pv.preview.t : 0));
    const ax = -Math.sin(angle), ay = -Math.cos(angle), bx = cx + ax * (R0 + 46), by = cy + ay * (R0 + 46);
    c.strokeStyle = '#f5c86e'; c.fillStyle = '#f5c86e'; c.lineWidth = 2.4;
    c.beginPath(); c.moveTo(cx + ax * (R0 + 8), cy + ay * (R0 + 8)); c.lineTo(bx, by); c.stroke();
    c.beginPath(); c.moveTo(bx, by); c.lineTo(bx - ax * 10 - ay * 6, by - ay * 10 + ax * 6); c.lineTo(bx - ax * 10 + ay * 6, by - ay * 10 - ax * 6); c.closePath(); c.fill();
    c.font = '600 12px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'; c.textAlign = 'center';
    c.fillText('公转', clamp(bx + ax * 12, 24, W - 24), clamp(by + ay * 12, 14, H - 8));
    const crash = pv.outcome && /^impact/.test(pv.outcome.type);
    if (pv.preview || crash) {
      const last = pts[pts.length - 1], lx = last ? last[0] : cx, ly = last ? last[1] : cy, sideLeft = lx >= cx;
      c.strokeStyle = c.fillStyle = crash ? '#fb7185' : '#fff0be'; c.lineWidth = 3;
      if (crash) {
        c.beginPath(); c.moveTo(lx - 6, ly - 6); c.lineTo(lx + 6, ly + 6); c.moveTo(lx + 6, ly - 6); c.lineTo(lx - 6, ly + 6); c.stroke();
      } else { c.beginPath(); c.arc(lx, ly, 5, 0, Math.PI * 2); c.fill(); }
      c.font = '600 14px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'; c.fillStyle = crash ? '#ffb4c0' : '#ffe8a8';
      c.textAlign = sideLeft ? 'right' : 'left';
      const text = crash ? '撞点' : `近点 ${pv.preview.d.toFixed(3)} AU`;
      c.fillText(text, sideLeft ? Math.max(58, lx - 10) : Math.min(W - 58, lx + 10), clamp(ly + 24, 20, H - 10));
    }
    c.textAlign = 'left'; c.font = '500 12px "PingFang SC","Microsoft YaHei",system-ui,sans-serif'; c.fillStyle = 'rgba(175,200,230,.85)';
    c.fillText(sb.name + '随动预览', 10, 18);
    if (cap) {
      const side = previewSide(pv, sb) > 0 ? '前' : '后', dist = pv.preview ? `近点 ${pv.preview.d.toFixed(3)} AU` : '会直接撞上';
      cap.textContent = `${sb.name}随动预览 · 从${sb.name}${side}方经过 · ${dist}（当前：${rl.choice === 0 ? '不点火' : (rl.choice < 0 ? '减速 ' : '加速 ') + Math.abs(rl.choice) + ' 格'}）`;
    }
  }
  function styleChoiceButtons() {
    const box = ui() && ui().el.relayPanel.querySelector('.rp-choice');
    if (!box || !rl._choiceFull) return;
    box.querySelectorAll('[data-n]').forEach(b => {
      const c = parseInt(b.dataset.n, 10), full = rl._choiceFull[c];
      b.classList.remove('cb-ok', 'cb-warn', 'cb-bad');
      if (!full) return;
      const k = T.decisionPreview(rl.R, '', full, id => (rl.L.byId[id] ? rl.L.byId[id].name : '目标天体')).kind;
      b.classList.add('cb-' + k);
    });
  }
  /** Previews all nine choices in the background (one per tick so the page never freezes): border
   *  colors show 绿 = 直接达成目标, 黄 = 部分达成/差一口气, 红 = 失败. Clicking a button always
   *  computes its own result immediately, never waits on the queue. */
  function precomputeChoices() {
    clearTimeout(rl._pvTimer);
    const cache = rl._choiceFull || (rl._choiceFull = Object.create(null));
    const n = T.cellsOf(rl.R.kMax, rl.R), list = [];
    for (let c = -n; c <= n; c++) list.push(c);
    const tick = () => {
      if (rl._choiceFull !== cache || !pending()) return;
      const next = list.find(c => !(c in cache));
      if (next === undefined) return;
      fullFor(next); styleChoiceButtons();
      rl._pvTimer = setTimeout(tick, 60);
    };
    rl._pvTimer = setTimeout(tick, 120);
  }
  function openDecision() {
    if (ui().el.relayPanel.style.display !== 'none') return;
    if (ui().hideToast) ui().hideToast();            // never let a previous guide/refill toast cover the decision card
    clearTimeout(rl._pvTimer);
    rl._choiceFull = Object.create(null);
    rl.choice = 0; satPreview(0); fullFor(0);
    const tr = rl.traj, f = tr.flybys.find(x => x.body === rl.R.assist) || tr.flybys[tr.flybys.length - 1];
    const n = T.cellsOf(rl.R.kMax, rl.R), names = [];
    for (let c = -n; c <= n; c++) names.push(c === 0 ? '不点火' : c < 0 ? `减速 ${-c} 格` : `加速 ${c} 格`);
    ui().el.relayPanel.innerHTML = `<div class="rp-head">飞掠${rl.L.byId[rl.R.assist].name}完成</div>
      <div class="rp-row"><span>日心速率变化</span><b>${f && f.dv >= 0 ? '+' : '−'}${f ? Math.abs(f.dv).toFixed(2) : '—'} km/s</b></div>
      <div class="rp-row"><span>本段中途修正</span><b>未点火（纯引力）</b></div>
      <p class="rp-text">它决定你从${rl.L.byId[rl.R.target].name}的哪一侧经过。每档已按完整轨迹预演，看下方文字与按钮边框；点「继续」才点火扣燃料。</p>
      <div class="rp-choice">${names.map((nm, i) => `<button class="small${i === n ? ' on' : ''}" data-n="${i - n}">${nm}</button>`).join('')}</div>
      <div class="rp-visual"><canvas id="rpPreviewCanvas" width="640" height="300"></canvas><div class="rp-vis-cap" id="rpVisCap"></div></div>
      <div class="rp-legend">边框颜色（后台逐格预演约 1 秒）：<b class="lg-ok">绿 = 达成目标</b> · <b class="lg-warn">黄 = 部分达成/差口气</b> · <b class="lg-bad">红 = 失败</b></div>
      <div class="rp-prev" id="rpPrev"></div>
      <div class="btns" style="margin-top:10px"><button class="small" id="rpBack" title="放弃这次飞行，回到方向柄">回到发射前</button><button class="primary" id="rpGo">继续</button></div>`;
    renderChoiceText(); styleChoiceButtons();
    ui().el.relayPanel.style.display = 'block';
    drawDecisionPreview();
    ui().el.relayPanel.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => choose(parseInt(b.dataset.n, 10))));
    ui().el.relayPanel.querySelector('#rpGo').addEventListener('click', () => goOn());
    ui().el.relayPanel.querySelector('#rpBack').addEventListener('click', () => toPlan(true));
    const wide = R().width >= 1000;
    ui().el.relayPanel.classList.toggle('side', true);                  // panel docked left on PC too; Saturn close-up on the right
    ui().el.relayPanel.classList.toggle('sideWide', wide);
    document.body.classList.add('deciding');                           // the read-out steps back: the panel has the numbers that matter
    // Cut straight to Saturn's close-up when the decision opens: gliding several AU and changing zoom
    // exponentially used to take ~5 seconds, leaving the panel sitting over empty space while reading it.
    const s0 = S();
    if (!s0.mMode && !s0.tMode) {
      const tcam = {};
      flightCamera(tcam);
      s0.cam.x = tcam.x; s0.cam.y = tcam.y; s0.cam.zoom = tcam.zoom; s0.cam.tilt = tcam.tilt; s0.cam.rot = tcam.rot;
      s0.camT.x = tcam.x; s0.camT.y = tcam.y; s0.camT.zoom = tcam.zoom; s0.camT.tilt = tcam.tilt; s0.camT.rot = tcam.rot;
    }
    if (R().clearEffects) R().clearEffects();        // stale Jupiter flyby popups would project into random screen corners here
    precomputeChoices();
    sfx().play('slowmo'); R().flash([140, 200, 255], 0.1);
  }
  function choose(n) {
    rl.choice = n; satPreview(n); fullFor(n);
    ui().el.relayPanel.querySelectorAll('[data-n]').forEach(b => b.classList.toggle('on', parseInt(b.dataset.n, 10) === n));
    renderChoiceText(); styleChoiceButtons();
    sfx().play('tick');
  }
  function goOn() {
    if (!pending()) return;
    const p = rl.launched, s = S();
    p.k = T.kOfCells(rl.choice, rl.R);
    const tr = GS.simulate(rl.level, { t0: p.day * DAY, theta: p.theta, k: p.k });
    if (!tr.ok) { ui().toast('修正燃料不够', 'warn'); return; }
    const at = rl.decisionIdx;                            // everything before the burn is the same flight, sample for sample
    rl.traj = tr; s.traj = tr; s.realAt = null;
    buildPlayback(tr); s.realAt = rl.realAt;
    rl.decided = true; rl.playing = true; rl.endAt = 0;
    rl.playIdx = at;
    rl.real = rl.realAt[at];
    rl.evPtr = 0;
    rl.evs.forEach(rec => { if (rec.i <= at) rl.evPtr++; });
    rl.satPrev = null;
    hidePanel();
    const sp = sampleAt(tr, rl.playIdx, TMP);
    sfx().play('burn'); R().flash([255, 225, 170], 0.14); R().shake(4); R().burst(sp.x, sp.y, [255, 210, 140], 30, 0.5);
  }
  function hidePanel() { clearTimeout(rl && rl._pvTimer); if (rl) { rl._pvTimer = null; rl._choiceFull = null; } if (ui()) ui().el.relayPanel.style.display = 'none'; document.body.classList.remove('deciding'); }

  // ---------------------------------------------------------------- verdict
  function finish() {
    const s = S(), level = rl.level, tr = rl.traj, u = ui();
    const rep = T.report(level, tr, { short: R().height <= 560 });
    const rv = s.save.relay, id = level.id, p = rl.launched;
    saveMod.record(s.save, id, { success: rep.success, stars: rep.success ? 1 : 0, fuelUsed: 0 });
    const planRec = { theta: p.theta, day: p.day, k: p.k || 0, years: tr.outcome.t };
    rv.last[id] = planRec;                                        // the dashed line of the next attempt
    const freshAch = rep.achievements.filter(a => !rv.achievements.includes(a));
    rv.achievements.push(...freshAch);
    const score = { k: p.k || 0, years: tr.outcome.t };
    if (rep.success && T.betterPlan(score, rv.best[id])) rv.best[id] = planRec;
    if (rep.photo && T.betterPlan(score, rv.photo[id])) rv.photo[id] = Object.assign({}, planRec, { dist: tr.minDist[rl.R.target] });
    g.persist();
    if (rep.success && level.fact && !s.save.cards.includes(id)) { s.save.cards.push(id); g.persist(); }
    if (!rep.success) {                                           // the hint after two of a kind
      if (rl.fail.type === rep.fail) rl.fail.n++; else rl.fail = { type: rep.fail, n: 1, shown: false };
    } else rl.fail = { type: null, n: 0, shown: false };
    const list = g.levels().filter(l => !l.track), i = list.indexOf(level), nx = list[i + 1];
    const lines = [rep.line];
    if (rep.success && !nx) lines.push('到这里，五章就走完了。沙盒还在星图上，随时去飞。');
    rl.phase = 'result';
    wideCamera(s.camT);                                             // the verdict on the wide frame, the same for every attempt
    u.result({
      title: rep.title, success: rep.success, stars: 0, sandbox: false, relay: true, text: lines.join('\n'), stats: rep.stats,
      fact: rep.success && level.fact ? level.fact : null,
      hasNext: rep.success && !!nx && !nx.sandbox,
      retryLabel: rep.success ? '沿这条线再试 <kbd>R</kbd>' : '再试一次 <kbd>R</kbd>',
      alt: rep.success && rl.R.goal === 'saturn' ? '回去拍一张' : '',
      achievements: rv.achievements.filter(a => rep.achievements.includes(a)), achievementsNew: freshAch,
      science: true,
      postcard: rep.photo ? { caption: `土星来信 · ${level.probe} · 拍摄距离 ${tr.minDist[rl.R.target].toFixed(3)} AU`, draw: cv => drawPostcard(cv, tr) } : null,
    });
    u.hideToast();
    g.setScreen('result'); u.mode(null);
  }
  /** The postcard: the probe's path past Saturn, in Saturn's own company, with the photo band. */
  function drawPostcard(cv, tr) {
    const c = cv.getContext('2d'), W = cv.width, H = cv.height, L = rl.L, sb = L.byId[rl.R.target], Rl = rl.R, s = W / 440;
    const zi = L.bodies.indexOf(sb) + 1, cx = W / 2, cy = (H - 24 * s) / 2, zoom = Math.min(W, H - 26 * s) * 0.46 / sb.soi;
    c.fillStyle = '#060b1a'; c.fillRect(0, 0, W, H);
    const band = (r, col) => { c.beginPath(); c.arc(cx, cy, r * zoom, 0, Math.PI * 2); c.strokeStyle = col; c.lineWidth = 1; c.stroke(); };
    c.beginPath(); c.arc(cx, cy, Rl.photo[1] * zoom, 0, Math.PI * 2); c.arc(cx, cy, Rl.photo[0] * zoom, 0, Math.PI * 2, true);
    c.fillStyle = 'rgba(232,207,150,.30)'; c.fill('evenodd');
    band(Rl.photo[0], 'rgba(246,228,180,.95)'); band(Rl.photo[1], 'rgba(246,228,180,.95)'); band(sb.soi, 'rgba(150,176,210,.9)');
    // the path, relative to Saturn
    const rel = [];
    for (let i = 0; i < tr.n; i++) {
      if (tr.Z[i] !== zi && !(i > 0 && tr.Z[i - 1] === zi) && !(i + 1 < tr.n && tr.Z[i + 1] === zi)) continue;
      GS.dmath.sincos(sb.phase0 + sb.omega * (tr.launchDay * DAY + i * tr.dt), SC);
      rel.push([cx + (tr.X[i] - sb.a * SC.c) * zoom, cy - (tr.Y[i] - sb.a * SC.s) * zoom, i]);
    }
    if (rel.length > 1) {
      c.beginPath(); c.moveTo(rel[0][0], rel[0][1]);
      for (const q of rel) c.lineTo(q[0], q[1]);
      c.lineWidth = 4; c.strokeStyle = 'rgba(170,236,255,.2)'; c.stroke();
      c.lineWidth = 1.8; c.strokeStyle = 'rgba(200,244,255,.95)'; c.stroke();
      const f = tr.flybys.find(x => x.body === sb.id);
      if (f) {
        const k = idxOf(tr, f.minT);
        GS.dmath.sincos(sb.phase0 + sb.omega * (tr.launchDay * DAY + f.minT), SC);
        const px = cx + (tr.X[k] - sb.a * SC.c) * zoom, py = cy - (tr.Y[k] - sb.a * SC.s) * zoom;
        c.fillStyle = 'rgba(255,240,190,.95)'; c.beginPath(); c.arc(px, py, 3.4 * Math.sqrt(s), 0, Math.PI * 2); c.fill();
        c.font = `600 ${Math.round(12 * s)}px "PingFang SC","Microsoft YaHei",system-ui,sans-serif`; c.fillStyle = 'rgba(255,236,190,.95)'; c.textAlign = 'left';
        c.fillText(`拍摄点 · ${f.minDist.toFixed(3)} AU`, clamp(px + 10 * s, 8, W - 170 * s), clamp(py - 10 * s, 18 * s, H - 34 * s));
      }
    }
    // Saturn at its true scale on this picture is ~3 px: drawn 1.8x, the rings just inside the photo band
    const R0 = Math.max(sb.r * zoom * 1.8, 5);
    c.save(); c.translate(cx, cy); c.rotate(-0.36); c.scale(1, 0.34);
    c.lineWidth = R0 * 0.36; c.strokeStyle = 'rgba(230,207,154,.75)'; c.beginPath(); c.arc(0, 0, R0 * 1.7, 0, Math.PI * 2); c.stroke();
    c.restore();
    const g2 = c.createRadialGradient(cx - R0 * 0.3, cy - R0 * 0.3, R0 * 0.1, cx, cy, R0);
    g2.addColorStop(0, '#f6e6bc'); g2.addColorStop(0.6, '#e6cf9a'); g2.addColorStop(1, '#5a4a2c');
    c.fillStyle = g2; c.beginPath(); c.arc(cx, cy, R0, 0, Math.PI * 2); c.fill();
    c.font = `400 ${Math.round(11 * s)}px "PingFang SC","Microsoft YaHei",system-ui,sans-serif`; c.fillStyle = 'rgba(200,220,245,.9)'; c.textAlign = 'left';
    c.fillText('金色环 = 取景区 0.035–0.060 AU · 虚线圆 = 相遇区', 10, H - 10);
    void L;
  }
  function retry() {
    if (!rl) return false;
    if (rl.phase === 'plan') { resetPlan(); return true; }
    if (rl.phase === 'result') {
      const rep = T.report(rl.level, rl.traj), p = rl.launched;
      if (!rep.success && rep.retryTo === 'burn') { startBurnAgain(); return true; }
      if (rep.success) {                             // "沿这条线再试": the same line, flown again
        rl.launched = { theta: p.theta, day: p.day, k: p.k || 0 };
        const tr = GS.simulate(rl.level, { t0: p.day * DAY, theta: p.theta, k: p.k || 0 });
        if (tr.ok) { startFlight(tr, 0); sfx().play('launch'); return true; }
      }
      rl.theta = p.theta; rl.day = p.day; toPlan(true);
      return true;
    }
    if (rl.phase === 'flight') { toPlan(true); return true; }        // give up: back to the handle
    return false;
  }
  /** Back to the choice at Jupiter's rim with the earlier leg kept (no replay of the flyby). */
  function startBurnAgain() {
    const p = rl.launched;
    const tr = GS.simulate(rl.level, { t0: p.day * DAY, theta: p.theta, k: 0 });
    if (!tr.ok || rl.R.kMax <= 0) { toPlan(true); return; }
    startFlight(tr, 0);
    rl.playIdx = rl.decisionIdx; rl.real = rl.realAt[rl.decisionIdx]; rl.playing = false;
    rl.evPtr = 0; rl.evs.forEach(rec => { if (rec.i <= rl.decisionIdx) rl.evPtr++ });
    S().playIdx = rl.playIdx; S().real = rl.real; S().playing = false;
    openDecision();
  }

  // ---------------------------------------------------------------- input
  function knobScreen() {
    const lp = rl.L.launch.pos0, a = rl.theta * DEG, len = handleLen();
    return R().proj(lp[0] + Math.sin(a) * len / S().cam.zoom, lp[1] - Math.cos(a) * len / S().cam.zoom);
  }
  function handleLen() { return clamp(Math.min(R().width, R().height) * 0.09, 44, 70); }
  function dragTo(cx, cy) {
    const lp = rl.L.launch.pos0, p = R().proj(lp[0], lp[1]);
    const dx = cx - p[0], dy = cy - p[1];
    if (Math.hypot(dx, dy) < 6) return;
    const th = rl.R.theta;
    setTheta(clamp(Math.atan2(dx, dy) / DEG, th.min, th.max));      // 0 = away from the Sun, positive = to the right
  }
  function down(e) {
    if (!active() || rl.phase !== 'plan' || rl.drag) return false; // one active touch owns the handle
    if (e.button != null && e.button > 0) return false;
    const k = knobScreen(), lp = rl.L.launch.pos0, p = R().proj(lp[0], lp[1]);
    if (Math.min(Math.hypot(e.clientX - k[0], e.clientY - k[1]), Math.hypot(e.clientX - p[0], e.clientY - p[1])) > 44) return false;   // the empty map does nothing
    rl.drag = { id: e.pointerId }; dragTo(e.clientX, e.clientY);
    return true;
  }
  function move(e) {
    if (!rl || !rl.drag || rl.drag.id !== e.pointerId) return false;
    if (rl.phase !== 'plan') { rl.drag = null; return true; }
    if (e.buttons === 0 && e.pointerType !== 'touch') { rl.drag = null; setTheta(T.snapTheta(rl.theta, rl.R)); return true; }
    dragTo(e.clientX, e.clientY);
    return true;
  }
  function up(e, drop) {
    if (!rl || !rl.drag || (e && rl.drag.id !== e.pointerId)) return false;
    rl.drag = null;
    if (!drop) setTheta(T.snapTheta(rl.theta, rl.R));              // released: it falls onto the nearest detent
    return true;
  }
  function key(e) {
    if (!rl) return false;
    const k = e.key;
    if (rl.phase === 'plan') {
      if (k === 'ArrowLeft' || k === 'ArrowDown') { step(-1); e.preventDefault(); }
      else if (k === 'ArrowRight' || k === 'ArrowUp') { step(1); e.preventDefault(); }
      else if (k === '[') dayStep(-1);
      else if (k === ']') dayStep(1);
      else if (k === 'Enter' || k === ' ') { e.preventDefault(); launch(); }
      else if (k === 'r' || k === 'R') resetPlan();
      else return false;
      return true;
    }
    if (rl.phase === 'flight') {
      if (pending()) { if (k === 'Enter') goOn(); return true; }     // the decision is answered with the mouse or 继续
      if (k === ' ') { e.preventDefault(); pauseToggle(); }
      else if (k === 's' || k === 'S') skip();
      else if (k === 'r' || k === 'R') retry();
      else return false;
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- frame
  function render(dt) {
    const s = S(), r = R(), L = rl.L, Rl = rl.R, plan_ = rl.phase === 'plan';
    const tr = rl.traj;
    const inPause = pending();
    const tAbs = plan_ ? rl.day * DAY : (tr.launchDay * DAY + sampleAt(tr, rl.playIdx, TMP).t);
    const bodies = [{ b: L.sun, x: 0, y: 0, vx: 0, vy: 0, ghost: false }];
    // a planet's edge is its hit radius: drawn true to scale once that is a few pixels, and no larger
    const minPx = plan_ ? 5 : 9, zoomNow = s.cam.zoom;
    const mag = b => { const t = b.r * zoomNow; return t < minPx ? minPx / t : 1; };
    // while the burn is being chosen, the planet ahead is drawn where the preview meets it (as the
    // classic levels slide a target to its meeting point), with a mark where it is now
    const meetT = inPause && rl.satPrev && rl.satPrev.preview ? tr.launchDay * DAY + rl.satPrev.preview.t : null;
    for (const b of L.bodies) {
      GS.dmath.sincos(b.phase0 + b.omega * tAbs, SC);
      const here = { b, x: b.a * SC.c, y: b.a * SC.s, vx: -b.a * b.omega * SC.s, vy: b.a * b.omega * SC.c, ghost: false, mag: mag(b), glow: true };
      if (meetT != null && b.id === Rl.target) {
        GS.dmath.sincos(b.phase0 + b.omega * meetT, SC);
        bodies.push({ b, x: b.a * SC.c, y: b.a * SC.s, vx: -b.a * b.omega * SC.s, vy: b.a * b.omega * SC.c, ghost: false, mag: mag(b), glow: true, arrived: 1, nameless: true });
        bodies.push(Object.assign(here, { mark: true, markA: 1 }));
      } else bodies.push(here);
    }
    for (const b of rl.decor) {
      GS.dmath.sincos(b.phase0 + b.omega * tAbs, SC);
      bodies.push({ b, x: b.a * SC.c, y: b.a * SC.s, vx: -b.a * b.omega * SC.s, vy: b.a * b.omega * SC.c, ghost: true });
    }
    const goalLabel = Rl.goal === 'line' ? '中继线 · 7.20 AU' : `中继线 · ${Rl.line.toFixed(2)} AU`;
    const view = {
      cam: s.cam, reduced: s.save.settings.reducedMotion, dim: 0, labels: true, slowmo: 0, exact: true,
      bodies, nowCaption: null,
      traj: null, upto: 0, preview: null, probe: null, aim: null, zoneBody: null, hintZone: null, focusBody: null, corr: null, retro: false, await: false,
      goalRings: [{ r: Rl.line, color: 'rgba(120,255,200,.55)', dash: [9, 7], width: 1.5, label: plan_ && Rl.goal === 'line' ? goalLabel + ' · 借木星的力，越过它' : goalLabel, labelColor: 'rgba(150,255,205,.9)', labelDy: 18 }],
      marks: [],
    };
    if (Rl.target && L.byId[Rl.target]) view.bands = [{ id: Rl.target, r0: Rl.photo[0], r1: Rl.photo[1], color: [232, 207, 150], label: '取景区' }];
    const lp = L.launch.pos0;
    const small = r.height < 560;
    if (plan_) {
      const a = rl.theta * DEG;
      const jb = L.byId[Rl.assist], J = at(jb, rl.day * DAY);
      view.probe = { x: lp[0], y: lp[1], vx: Math.sin(a), vy: -Math.cos(a), zone: false };
      view.prograde = Rl.assist; view.progradeLabel = '公转';
      view.marks.push({ x: J[0] - jb.soi * 0.94, y: J[1] + jb.soi * 0.52, text: '相遇区', dx: -4, dy: 0, color: 'rgba(200,220,245,.75)', align: 'right' });
      if (rl.preview && rl.preview.ok) {
        const pv = rl.preview, n1 = pv.n - 1;
        // the planet's own view: this plan and the last real flight, each where it is relative to the
        // planet at that moment (two launch days would otherwise show two different Jupiters)
        view.relLines = { body: Rl.assist, lines: [{ tr: pv, glow: true, color: PLAN_COLOR, width: 2.2 }] };
        if (rl.last && rl.last.ok) view.relLines.lines.push({ tr: rl.last, color: LAST_COLOR, width: 1.3, dash: [7, 6], alpha: 0.8 });
        const end = shift(pv, n1, jb, J), crash = pv.outcome && /^impact/.test(pv.outcome.type) && !pv.preview;
        const left = end[0] < J[0];                           // the label goes away from the planet
        view.marks.push({ x: end[0], y: end[1], text: crash ? '撞点' : '近点', dx: left ? -13 : 13, dy: 19, color: crash ? 'rgba(255,170,150,.95)' : 'rgba(190,236,255,.95)', dot: crash ? 0 : 3, align: left ? 'right' : 'left', font: '600 13px "PingFang SC","Microsoft YaHei",system-ui,sans-serif' });
        if (pv.preview && !pv.preview.entered) view.marks.push({ x: end[0], y: end[1], text: `差 ${T.au(pv.preview.miss)} AU`, dx: 0, dy: 18, color: 'rgba(255,200,120,.95)', align: 'center' });
        if (rl.last && rl.last.ok) {
          // the dashed line is captioned where it passed the planet: that is the difference between two attempts
          const lt = rl.last, f = lt.flybys.find(x => x.body === Rl.assist), o = lt.outcome, crashed = o.type.indexOf('impact') === 0;
          const le = shift(lt, f ? clamp(Math.round(f.minT / lt.dt), 0, lt.n - 1) : lt.n - 1, jb, J), side = f ? (f.side === 'ahead' ? '前方' : f.side === 'behind' ? '后方' : '') : '';
          view.marks.push({ x: le[0], y: le[1], text: crashed ? '上次撞点' : side ? `上次从${side}经过${o.success ? ' ✓' : ''}` : '上次', dx: le[0] < J[0] ? -10 : 10, dy: 37, color: 'rgba(170,186,210,.9)', align: le[0] < J[0] ? 'right' : 'left', font: '400 12px "PingFang SC","Microsoft YaHei",system-ui,sans-serif' });
        }
      }
      view.handle = { x: lp[0], y: lp[1], theta: rl.theta, len: handleLen(), min: Rl.theta.min, max: Rl.theta.max, step: Rl.theta.step, start: Rl.theta.start,
        label: fmtTheta(rl.theta), hint: rl.drag ? null : (Rl.theta.min === Rl.theta.max ? null : '按住拖动'), drag: !!rl.drag };
      // the goal is off this frame: it is named at the foot of the view (on a short window, at the top
      // left), with how far it still is; and the view says what it is
      view.notes = [
        { sx: small ? 16 : r.width / 2, sy: small ? 78 : r.height - 134, align: small ? 'left' : 'center',
          text: Rl.goal === 'line' ? `中继线 ${Rl.line.toFixed(2)} AU · 借木星的力，越过它` : `下一站：${L.byId[Rl.target].name} · 飞掠木星后点一次火`,
          sub: Rl.goal === 'line' ? `在木星那一边，还有 ${(Rl.line - jb.a).toFixed(2)} AU` : '', arrow: small || Rl.goal !== 'line' ? null : [r.width / 2, r.height - 162, r.width / 2, r.height - 148] },
        { sx: 16, sy: small ? 112 : 78, align: 'left', text: '相对木星 · 箭头指向公转前方', color: 'rgba(170,196,230,.85)', font: '600 12px "PingFang SC","Microsoft YaHei",system-ui,sans-serif' },
      ];
      // the photo band is in view from the start: a small picture of what waits ahead
      if (Rl.target && !S().mMode && !S().tMode) view.inset = { sx: r.width - 118, sy: r.height - 178, R: 48, band: [Rl.photo[0] / L.byId[Rl.target].soi, Rl.photo[1] / L.byId[Rl.target].soi], label: `${L.byId[Rl.target].name} · 取景区`, cap: `${Rl.photo[0].toFixed(3)}–${Rl.photo[1].toFixed(3)} AU` };
      if (S().mMode || S().tMode) view.notes = [];   // touch dock modes: keep the canvas strip free of extra floating labels
      // while the opening wide view is held (the goal in sight, named on the ring itself) the labels of
      // the close-up would only crowd round the probe: they come with the glide in
      if (rl.establishAt > 0) {
        view.marks.length = 0; view.notes = view.notes.slice(1);
        view.progradeLabel = null; view.handle.quiet = true;    // …and the names that would pile up on the tiny cluster
        for (const q of bodies) q.nameless = true;
      }
    } else if (tr) {
      const sp = sampleAt(tr, rl.playIdx, TMP);
      view.traj = tr; view.upto = Math.floor(rl.playIdx);
      view.probe = { x: sp.x, y: sp.y, vx: sp.vx, vy: sp.vy, zone: !!sp.zone, burn: tr.CF[Math.floor(rl.playIdx)] === 1 && rl.playIdx - Math.floor(rl.playIdx) < 0.25 };
      if (sp.zone) view.zoneBody = L.bodies[sp.zone - 1].id;
      if (Rl.goal !== 'line') view.goalRings.push({ r: Rl.escapeR, color: 'rgba(150,200,255,.35)', dash: [3, 9], width: 1, label: `验证距离 · ${Rl.escapeR} AU` });
      view.slowmo = sp.zone ? 0.5 + 0.5 * Math.sin(Math.min(1, (performance.now() % 900) / 900) * Math.PI) : 0;
      if (inPause && (S().mMode || S().tMode)) { view.bands = []; view.goalRings = []; view.dim = 0.35; }
      if (inPause && rl.satPrev && rl.satPrev.ok && !S().mMode && !S().tMode) {
        // Saturn's own view, the near stretch of the route only: it comes in from one side and ends at
        // the closest point (or the crash), so the side it passes on is seen before it is flown
        const sb = L.byId[Rl.target], pv = rl.satPrev, zi = L.bodies.indexOf(sb) + 1, recS = bodies.find(q => q.b.id === Rl.target && !q.mark);
        const home = recS ? [recS.x, recS.y] : at(sb, tr.launchDay * DAY + sp.t);
        let from = Math.max(0, pv.n - 320);
        for (let i = 0; i < pv.n; i++) if (pv.Z[i] === zi) { from = Math.max(0, i - 12); break; }
        view.hideOrbits = true; view.goalRings = [];    // clean local diagram: no heliocentric arcs slicing through
        view.relLines = { body: Rl.target, lines: [{ tr: pv, from, glow: true, color: BURN_COLOR, width: 2.6 }] };
        view.prograde = Rl.target; view.progradeLabel = '公转';
        view.marks.push({ x: home[0], y: home[1], ring: 24, ringColor: 'rgba(116,235,255,.65)' });   // locator reticle (not planet radius)
        const e = shift(pv, pv.n - 1, sb, home), crash = pv.outcome && /^impact/.test(pv.outcome.type) && !pv.preview, left = e[0] < home[0];
        view.marks.push({ x: e[0], y: e[1], text: crash ? '撞点' : `近点 ${pv.preview.d.toFixed(3)} AU`, dx: left ? -13 : 13, dy: 20, color: crash ? 'rgba(255,170,150,.95)' : 'rgba(255,224,160,.95)', dot: crash ? 0 : 3, align: left ? 'right' : 'left' });
        view.nowCaption = '现在在这里';
        const b = decisionBox();
        view.notes = [{ sx: b.cx, sy: b.cy - b.rad - 20, text: '土星随动视角 · 箭头指向公转前方', color: 'rgba(170,196,230,.85)', font: '600 12px "PingFang SC","Microsoft YaHei",system-ui,sans-serif' }];
      }
    }
    if (s.screen === 'result' || s.modal) view.dim = 0.5;
    if (s.screen === 'brief') view.dim = 0.42;
    r.frame(view, dt);
  }
  function updateCamera(dt) {
    const s = S(), c = s.cam, t = s.camT;
    if (rl.phase === 'plan') planCamera(t);
    else if (rl.phase === 'result') wideCamera(t);
    else if (rl.phase === 'flight') flightCamera(t);
    else return;
    const edt = (s.camSnap && !rl.drag) ? 10 : dt;
    if (s.camSnap && !rl.drag) s.camSnap = false;
    if ((s.mMode || s.tMode) && rl.establishAt > 0) rl.establishAt = 0;
    const kp = 1 - Math.exp(-edt * 2.6), kz = 1 - Math.exp(-edt * (rl.phase === 'plan' ? 2.8 : 1.9)), kt = 1 - Math.exp(-edt * 1.6);
    if (rl.establishAt > 0) {                                 // the opening view is held a moment, then glides in slowly
      if (performance.now() < rl.establishAt) return;
      c.x += (t.x - c.x) * (1 - Math.exp(-dt * 1.4)); c.y += (t.y - c.y) * (1 - Math.exp(-dt * 1.4));
      c.zoom = c.zoom * Math.pow(t.zoom / c.zoom, 1 - Math.exp(-dt * 1.2));
      c.tilt = 1; c.rot = 0;
      if (Math.abs(t.zoom / c.zoom - 1) < 0.02 && Math.hypot(t.x - c.x, t.y - c.y) * c.zoom < 1) rl.establishAt = 0;
      return;
    }
    c.x += (t.x - c.x) * kp; c.y += (t.y - c.y) * kp;
    c.zoom = c.zoom * Math.pow(t.zoom / c.zoom, kz);
    c.tilt += (t.tilt - c.tilt) * kt; c.rot += (t.rot - c.rot) * kp;
  }
  /** One frame of the chapter. Returns true when it drew (the classic loop then stays out). */
  function update(dt) {
    if (!rl) return false;
    const s = S();
    if (s.screen === 'title' || s.screen === 'map') return false;
    if (rl.phase === 'flight' && s.screen === 'flight') stepFlight(dt);
    else if (rl.phase === 'plan' && (s.screen === 'aim' || s.screen === 'brief') && rl.pvDirty) refreshPreview();
    updateCamera(dt);
    render(dt);
    if (pending() && (s.mMode || s.tMode) && performance.now() - (rl._visAt || 0) > 250) { rl._visAt = performance.now(); drawDecisionPreview(); }
    return true;
  }

  // ---------------------------------------------------------------- read-only window for checks
  function state() {
    if (!rl) return null;
    const pv = rl.preview, sp = rl.satPrev;
    return {
      phase: rl.phase, theta: rl.theta, day: rl.day, cells: rl.cells, k: rl.launched ? rl.launched.k : 0,
      preview: pv ? { ok: pv.ok, n: pv.n, entered: !!(pv.preview && pv.preview.entered), miss: pv.preview ? +pv.preview.miss.toFixed(4) : null, d: pv.preview ? +pv.preview.d.toFixed(4) : null,
        outcome: pv.outcome ? pv.outcome.type : null } : null,
      last: !!(rl.last && rl.last.ok), decision: pending(), choice: rl.choice,
      satPrev: sp ? { ok: sp.ok, entered: !!(sp.preview && sp.preview.entered), d: sp.preview ? +sp.preview.d.toFixed(4) : null, outcome: sp.outcome ? sp.outcome.type : null } : null,
      panel: ui().el.relayPanel.style.display !== 'none', hint: ui().el.relayHintBox.style.display !== 'none', fail: rl.fail.type, failN: rl.fail.n,
      playing: rl.playing, real: rl.real, total: rl.realAt ? rl.realAt[rl.realAt.length - 1] : null, launched: rl.launched,
      cam: { x: +S().cam.x.toFixed(4), y: +S().cam.y.toFixed(4), zoom: Math.round(S().cam.zoom), w: R().width, h: R().height }, establishing: rl.establishAt > 0,
    };
  }
  return { open, leave, active, briefDone, update, key, down, move, up, retry, step, slide, hintClose, state, applyExample,
    goOn, choose, launch, skip, pause: pauseToggle,
    alt: () => { if (rl && rl.phase === 'result') startBurnAgain(); },
    knob: () => (rl && rl.phase === 'plan' ? knobScreen() : null), probeScreen: () => (rl ? R().proj(rl.L.launch.pos0[0], rl.L.launch.pos0[1]) : null),
    // where the planet ahead is drawn right now: at the moment the shown route meets it (the pause at Jupiter's rim), else where it is
    targetScreen: () => {
      if (!rl || !rl.traj || !rl.R.target) return null;
      const sb = rl.L.byId[rl.R.target], pv = pending() && rl.satPrev && rl.satPrev.preview;
      const p = at(sb, rl.traj.launchDay * DAY + (pv ? pv.t : sampleAt(rl.traj, rl.playIdx, TMP).t));
      return R().proj(p[0], p[1]);
    },
    planCamera, current: () => rl };
}

module.exports = { createRelay };
