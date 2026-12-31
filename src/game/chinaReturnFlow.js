'use strict';
/* Flagship return experience for Z03 女娲 · 归壤 (model 'return').
 *
 * Four linked stages, all computed by pure kernels before playback:
 *   plan      choose a route preset (glide / skip / manual) or tweak the preset;
 *   transfer  solar flight to Earth interface with two optional mid-course correction stations;
 *             every option shows its simulated v0 (km/s) and gamma (deg) before committing;
 *   sep       capsule separation cinematic (main probe goes on toward comet 311P);
 *   ready     choose reentry mode (ballistic / glide / skip) and trim on a big ground-corridor map;
 *   reentry   atmospheric descent with plasma heating, g-load, optional atmospheric skip, and
 *             mid-entry trim pauses (auto at ~85 km and at skip-out, plus manual pause).
 * Reentry failures can retry ONLY reentry prep without reflying months of transfer. */
const GS = require('../core/index.js');
const T = require('../core/transfer.js');
const R = require('../core/reentry.js');
const saveMod = require('./save.js');
const { drawChinaPoster } = require('./chinaPoster.js');
const { playFrame, haloText, pillText } = require('./chinaFrame.js');
const { nextInTrack } = require('./levels.js');
const CAL = require('./chinaCalibration.json');

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const FONT = '"PingFang SC","Microsoft YaHei",system-ui,sans-serif';
const MODES = R.MODES;
const L_TRANS = GS.compileLevel(T.LEVEL);

const RE_FAIL = {
  overload: ['峰值过载超出样品保护上限', '返回舱钻进大气太深、减速太猛。把再入配平往正方向调（抬头升力）可以提早减速；也可回轨道段把入口再入角调缓。'],
  burnup: ['峰值热流超出防热层上限', '速度过高或在高温区停留过久。正配平让返回舱在更稀薄高空减速；或者选「跳跃再入」跳出高温区。'],
  ground: ['着陆结果偏离回收条件', ''],
  skip_lost: ['返回舱跃出大气层后未能及时回到着陆走廊', '升力配平偏高，跳得过多或过远。跳跃后在下一次窗口把配平调低（接近 0 或负值）收住高度。'],
  timeout: ['再入下降超时，未能落进着陆走廊', '配平偏高使返回舱长时间滑翔。降低配平让它更早下落并开伞。'],
};

function createReturn(g) {
  let st = null;
  const S = () => g.S(), ui = () => g.ui(), Rr = () => g.R(), sfx = () => g.sfx();
  const active = () => !!(st && S().level && S().level.model === 'return' && S().screen !== 'title' && S().screen !== 'map');

  function fresh(level) {
    const p = CAL.z03.preset;
    return {
      level, stage: 'plan', planKind: 'manual', day: p.day, dv: p.dv, phi: p.phi, corrections: [],
      done1: false, done2: false, app: null, tr: null, playIdx: 0, playing: false, panelKind: null, _panelTrim: 0.45,
      sepT: 0, entry: null, reMode: 'glide', reTrim: 0.45, reTrims: [], reSim: null, autoDone: {}, _panelKind: '', lastFailStage: null,
    };
  }

  function leave() {
    st = null;
    if (ui()) {
      ui().chinaShow(false); ui().chinaPanelShow(false); ui().hideToast();
      ui().el.btnLaunch.textContent = '发射 ▶'; ui().el.btnAimReset.textContent = '↺ 重置瞄准';
      document.body.classList.remove('china-return');
    }
  }

  function open(level) {
    leave(); st = fresh(level);
    const s = S();
    s.level = level; s.corr = []; s.preview = null; s.traj = null; s.playIdx = 0; s.modal = null; s.drag = null;
    document.body.classList.add('china-return');
    ui().inLevel(true); ui().mission(level); ui().el.btnAimReset.style.display = '';
    resetResultUI();
    recomputeTransfer();
    if (!s.save.seenBrief.includes(level.id) && !g.qs.has('nobrief')) {
      ui().brief(level, true); g.setScreen('brief'); ui().mode(null); ui().chinaShow(false);
      ui().el.btnBriefGo.textContent = '开始返程';
    } else toPlan(false);
    sfx().play('click');
  }
  function resetResultUI() {
    ui().el.resPostcard.style.display = 'none'; ui().el.btnPoster.style.display = 'none';
    ui().el.resAch.style.display = 'none'; ui().el.resSci.style.display = 'none'; ui().el.btnResAlt.style.display = 'none';
  }
  function briefDone() {
    if (!st) return;
    if (!S().save.seenBrief.includes(st.level.id)) { S().save.seenBrief.push(st.level.id); g.persist(); }
    toPlan(false, true);
  }

  function curPlanSpec() { return { day: st.day, dv: st.dv, phi: st.phi, corrections: st.corrections.map(c => Object.assign({}, c)) }; }
  function recomputeTransfer() {
    st.app = T.simulateApproach({}, curPlanSpec());
    st.tr = st.app.tr;
    st.planReSim = st.app.entry && st.app.entry.reached
      ? R.simulateReentry({}, { v0: st.app.entry.v0, gamma: st.app.entry.gamma, mode: st.reMode, trim: st.reTrim, trims: [] })
      : null;
  }

  function loadRoutePreset(kind) {
    st.planKind = kind;
    st.reTrims = []; st.autoDone = {};
    if (kind === 'glide') {
      const r = CAL.z03.reference;
      st.corrections = r.corrections.map(c => Object.assign({}, c));
      st.done1 = st.done2 = true;
      st.reMode = r.reentry.mode; st.reTrim = r.reentry.trim;
    } else if (kind === 'skip') {
      const sk = CAL.z03.skipRef;
      st.corrections = (sk ? sk.corrections : []).map(c => Object.assign({}, c));
      st.done1 = st.done2 = true;
      st.reMode = 'skip'; st.reTrim = sk ? sk.reentry.trim : 0.8;
    } else {
      st.corrections = []; st.done1 = st.done2 = false;
      st.reMode = 'glide'; st.reTrim = 0.45;
    }
    recomputeTransfer(); toPlan(false);
  }

  function toPlan(silent) {
    st.stage = 'plan'; st.playing = false; st.playIdx = 0; st.panelKind = null; st.sepT = 0; st.reTrims = []; st.autoDone = {}; st._finishedKey = '';
    recomputeTransfer();
    ui().chinaPanelShow(false); ui().mode('aim');
    g.setScreen('aim'); updatePlanHud();
    solarCamera(true);
    if (!silent) sfx().play('click');
  }

  function solarCamera(snap) {
    const r = Rr(), s = S(), f = playFrame(ui(), r), tr = st.tr;
    s.camT.tilt = 1; s.camT.rot = 0;
    let x0 = -1.2, x1 = 1.2, y0 = -1.2, y1 = 1.2;
    if (tr && tr.n > 1) {
      for (let i = 0; i < tr.n; i += 8) {
        const x = tr.X[i], y = tr.Y[i]; if (Math.abs(x) > 2.6 || Math.abs(y) > 2.6) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    if (st.app && st.app.entry && st.app.entry.reached) {
      const e = st.app.entry, pad = T.LEVEL.approachRadius * 1.5;
      x0 = Math.min(x0, e.x - pad); x1 = Math.max(x1, e.x + pad); y0 = Math.min(y0, e.y - pad); y1 = Math.max(y1, e.y + pad);
    }
    const spanX = Math.max(2.2, x1 - x0 + 0.55), spanY = Math.max(2.0, y1 - y0 + 0.55), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const z = clamp(Math.min(f.w / spanX, f.h / spanY), 45, 320);
    s.camT.zoom = z; s.camT.x = cx - (f.cx - r.width / 2) / z; s.camT.y = cy + (f.cy - r.height / 2) / z;
    if (snap) Object.assign(s.cam, s.camT);
  }

  function reFailText(rs) {
    if (!rs || !rs.outcome) return '';
    const o = rs.outcome;
    if (o.success) return `✓ 当前预选（${MODES[st.reMode].short}·配平 ${st.reTrim.toFixed(2)}）可着陆 x=${Math.round(rs.landX)} km`;
    if (o.reason === 'miss_site') return `落点偏离（x=${Math.round(rs.landX)} km）`;
    if (o.type === 'overload') return `过载超限（${rs.gPeak.toFixed(1)}g > 42g）`;
    if (o.type === 'burnup') return `热流超限（${Math.round(rs.heatPeakNorm * 100)}%）`;
    return '未能安全开伞着陆';
  }

  function updatePlanHud() {
    if (!st) return;
    ui().chinaShow(true);
    ui().el.btnLaunch.textContent = '发射返程轨道 ▶';
    ui().el.btnAimReset.textContent = '↺ 恢复预置轨道';
    const e = st.app.entry, rt = st.app.rating, rs = st.planReSim, fullOk = !!(e && e.reached && rs && rs.outcome.success);
    const entTxt = e && e.reached ? `预计接口 v₀ ${e.v0.toFixed(2)} km/s · γ ${e.gamma.toFixed(2)}°` : '当前轨道无法抵达地球分离接口';
    const routeLabel = st.planKind === 'glide' ? '已载入：温和滑翔三星路线' : st.planKind === 'skip' ? '已载入：大气跳跃三星路线' : '手动逐站规划模式';
    ui().chinaHtml(`<div class="cn-route-btns">
      <button class="cn-route${st.planKind === 'glide' ? ' on' : ''}" data-cn-cmd="route" data-cn-val="glide"><b>温和滑翔路线</b><small>两站修正 · 升力稳降</small></button>
      <button class="cn-route${st.planKind === 'skip' ? ' on' : ''}" data-cn-cmd="route" data-cn-val="skip"><b>大气跳跃路线</b><small>跳出大气 · 二次再入</small></button>
      <button class="cn-route${st.planKind === 'manual' ? ' on' : ''}" data-cn-cmd="route" data-cn-val="manual"><b>手动逐站修正</b><small>两站自己选脉冲</small></button>
    </div>`, 'ret:plan');
    ui().status(fullOk ? `${entTxt} · ✓ 预选再入可着陆` : (e && e.reached ? `${entTxt} · 当前预选再入不过关：${reFailText(rs)}` : entTxt), fullOk ? 'ok' : 'warn');
    ui().hint(`<b>${routeLabel}</b> · 当前预选再入：<b>${MODES[st.reMode].name}</b> 配平 ${st.reTrim.toFixed(2)}（决定亮线是否变绿）<br>点「发射返程轨道 ▶」开始；手动模式下途中经两站修正，也可在分离后的再入准备页换模式、调配平`);
    ui().readout(`<div class="big">${e && e.reached ? e.v0.toFixed(2) : '—'}<small>km/s 预计再入</small></div><div class="row"><span>进入角 γ</span><b>${e && e.reached ? e.gamma.toFixed(1) + '°' : '—'}</b></div><div class="row"><span>预选再入预估</span><b>${fullOk ? '✓ 可着陆' : '未过关'}</b></div><div class="row"><span>轨道燃料</span><b>${st.app.fuelUsed ? st.app.fuelUsed.toFixed(2) : '—'} km/s</b></div>`);
    void rt;
  }

  // ---------------------------------------------------------------- launch & playback control
  function launch() {
    if (!st) return false;
    st._finishedKey = '';
    if (st.stage === 'plan') {
      recomputeTransfer();
      st.stage = 'transfer'; st.playIdx = 0; st.playing = true; st.panelKind = null; st.autoDone = {};
      st.evFired = 0;
      ui().chinaShow(false); ui().chinaPanelShow(false); ui().hideToast();
      g.setScreen('flight'); ui().mode('flight'); sfx().play('launch');
      solarCamera();
      return true;
    }
    if (st.stage === 'ready') {
      st.reSim = R.simulateReentry({}, { v0: st.entry.v0, gamma: st.entry.gamma, mode: st.reMode, trim: st.reTrim, trims: st.reTrims });
      if (!st.reSim.ok) { ui().toast('再入方案参数无效，请调整配平', 'warn'); return false; }
      st.stage = 'reentry'; st.playIdx = 0; st.playing = true; st.panelKind = null; st.evFired = 0;
      reSimCues();
      ui().chinaShow(false); ui().chinaPanelShow(false); ui().hideToast();
      g.setScreen('flight'); ui().mode('flight'); sfx().play('slowmo'); Rr().flash([255, 150, 90], 0.2);
      reentryCamera(false);
      return true;
    }
    return false;
  }

  function closeStationPanelDone() {
    if (st.panelKind === 'station1') st.done1 = true;
    else if (st.panelKind === 'station2') st.done2 = true;
    closePanelResume();
  }

  function pauseToggle() {
    if (!st) return false;
    if (st.panelKind === 'station1' || st.panelKind === 'station2') { closeStationPanelDone(); return true; }
    if (st.panelKind === 'trim') { applyPanelTrimAndGo(true); return true; }
    if (st.stage === 'sep') { st.sepPaused = !st.sepPaused; return true; }
    if (st.stage !== 'transfer' && st.stage !== 'reentry') return false;
    st.playing = !st.playing;
    if (!st.playing && st.stage === 'reentry' && canAdjustNow()) openTrimPanel('manual');
    else ui().status(st.playing ? '飞行继续' : '已暂停（点 ⏸ 或空格继续）', '', false);
    sfx().play('tick');
    return true;
  }

  function skip() {
    if (!st) return false;
    // Fast-forward never burns a limited trim credit, and never re-opens the same station next frame.
    if (st.panelKind === 'station1' || st.panelKind === 'station2') { closeStationPanelDone(); return true; }
    if (st.panelKind === 'trim') { applyPanelTrimAndGo(true); return true; }
    if (st.stage === 'sep') { st.sepT = 99; stepSep(0); return true; }
    if (st.stage === 'transfer') {
      const nextStation = (!st.done1 && st.tr.n > CAL.z03.i1 && st.app.entry && st.app.entry.index > CAL.z03.i1 && st.playIdx < CAL.z03.i1) ? CAL.z03.i1
        : (!st.done2 && st.tr.n > CAL.z03.i2 && st.app.entry && st.app.entry.index > CAL.z03.i2 && st.playIdx < CAL.z03.i2) ? CAL.z03.i2 : -1;
      if (nextStation > 0) { st.playIdx = nextStation - 0.01; st.playing = true; }
      else { st.playIdx = st.tr.n - 1; st.playing = false; endTransfer(); }
      return true;
    }
    if (st.stage === 'reentry') {
      if (st._heatIdx > st.playIdx && !st.autoDone.heat && canAdjustNow()) { st.playIdx = st._heatIdx - 0.01; st.playing = true; stepReentry(0); }
      else if (st._skipIdx > st.playIdx && !st.autoDone.skip && canAdjustNow()) { st.playIdx = st._skipIdx - 0.01; st.playing = true; stepReentry(0); }
      else { st.playIdx = st.reSim.n - 1; st.playing = false; finishReturn(); }
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- transfer stage & correction stations
  function transferRate() {
    // traverse an average transfer (~2000 samples) in ~11 s of playback
    const n = st.tr ? st.tr.n : 2000;
    return clamp(n / 11, 80, 520);
  }

  function stepTransfer(dt) {
    if (!st || st.stage !== 'transfer') return;
    if (st.playing) {
      st.playIdx += dt * transferRate();
      const s = S(), p = sampleTransfer(st.playIdx);
      s.camT.x = p.x * 0.55; s.camT.y = p.y * 0.55;
      updateTransferFlightHud();
      if (!st.done1 && st.playIdx >= CAL.z03.i1 && st.tr.n > CAL.z03.i1 + 2 && (!st.app.entry || st.app.entry.index > CAL.z03.i1)) {
        st.playIdx = CAL.z03.i1; st.playing = false; openStationPanel(1); return;
      }
      if (!st.done2 && st.playIdx >= CAL.z03.i2 && st.tr.n > CAL.z03.i2 + 2 && (!st.app.entry || st.app.entry.index > CAL.z03.i2)) {
        st.playIdx = CAL.z03.i2; st.playing = false; openStationPanel(2); return;
      }
      if (st.playIdx >= st.tr.n - 1) { st.playIdx = st.tr.n - 1; st.playing = false; endTransfer(); }
    } else updateTransferFlightHud();
  }

  function sampleTransfer(idx) {
    const tr = st.tr, k = clamp(idx, 0, tr.n - 1), i0 = Math.floor(k), i1 = Math.min(tr.n - 1, i0 + 1), f = k - i0;
    return { x: tr.X[i0] + (tr.X[i1] - tr.X[i0]) * f, y: tr.Y[i0] + (tr.Y[i1] - tr.Y[i0]) * f, vx: tr.VX[i0] + (tr.VX[i1] - tr.VX[i0]) * f, vy: tr.VY[i0] + (tr.VY[i1] - tr.VY[i0]) * f };
  }

  function updateTransferFlightHud() {
    const e = st.app.entry, days = Math.round(st.playIdx * st.tr.dt * 365.25);
    ui().status(e && e.reached ? `返程途中 · 预计再入 v₀ ${e.v0.toFixed(2)} km/s · γ ${e.gamma.toFixed(2)}°` : '返程途中 · 当前轨道未锁定地球接口（可在暂停后继续修正）', e && e.reached ? (st.app.rating.ok ? 'ok' : 'warn') : 'warn', false);
    ui().readout(`<div class="big">${days}<small>天 航程</small></div><div class="row"><span>修正次数</span><b>${st.corrections.length} / 2</b></div>`);
  }

  function optionClass(app, reGlide) {
    if (!app || !app.entry || !app.entry.reached) return 'bad';
    if (app.rating.ok) return 'ok';
    return 'warn';
  }
  function optionOutcomeText(app) {
    const e = app && app.entry;
    if (!e || !e.reached) return '→ 偏离分离接口';
    let rec = '';
    if (e.v0 >= 10.5 && e.v0 <= 11.45 && e.gamma >= 3.2 && e.gamma <= 6.5) rec = ' · 适合滑翔';
    else if (e.v0 >= 10.8 && e.v0 <= 12.4 && e.gamma >= 3.2 && e.gamma <= 9.5) rec = ' · 适合跳跃';
    return `→ v₀ ${e.v0.toFixed(2)} · γ ${e.gamma.toFixed(2)}°${rec}`;
  }

  function openStationPanel(which) {
    st.panelKind = which === 1 ? 'station1' : 'station2';
    st._station = which;
    const iBurn = which === 1 ? CAL.z03.i1 : CAL.z03.i2;
    const base = st.corrections.filter(x => x.i !== iBurn);
    const choices = which === 1 ? CAL.z03.s1Choices : CAL.z03.s2Choices;
    st._opts = choices.map(c => {
      const corrs = base.concat(c.burn ? [Object.assign({}, c.burn)] : []).sort((a, b) => a.i - b.i);
      const app = T.simulateApproach({}, { day: st.day, dv: st.dv, phi: st.phi, corrections: corrs });
      return { c, corrs, app, cls: optionClass(app), txt: optionOutcomeText(app) };
    });
    renderPanel();
  }

  function renderPanel() {
    const k = st.panelKind; if (!k) return;
    ui().chinaShow(false); ui().el.flightCtl.style.display = 'none';
    let html = '', key = k;
    if (k === 'station1' || k === 'station2') {
      const first = k === 'station1', choices = st._opts || [];
      html = `<div class="cn-p-kicker">返回轨道修正 · ${first ? '第一站' : '第二站'}</div>
        <h3 id="cnPanelTitle">${first ? '深空航向修正窗口' : '抵近前最后一次修速'}</h3>
        <p class="cn-p-sub">按钮下方是「执行这档后的预计接口速度 v₀ 和进入角 γ」。选「适合滑翔」为温和路线，或留一点速度/角度给跳跃路线。</p>
        <div class="cn-opt-grid">${choices.map((o, i) => `<button class="cn-opt ${o.cls}" data-cn-cmd="pickOpt" data-cn-val="${i}"><b>${o.c.label}</b><small>${o.txt}</small></button>`).join('')}</div>
        <div class="cn-p-btns"><button class="cn-btn-ghost" data-cn-cmd="toPlanFromPanel">回到轨道规划</button></div>`;
      key += ':' + choices.length + ':' + Math.round(st.playIdx);
      ui().chinaPanelShow(true, html, key); st._lastKey = key; return;
    }
    if (k === 'trim') {
      html = trimPanelHtml(); key = trimPanelKey();
      ui().chinaPanelShow(true, html, key); st._lastKey = key; return;
    }
  }

  function currentTrimAt(k) {
    let tr = st.reTrim;
    for (const c of st.reTrims) if (c.i <= k) tr = c.trim;
    return tr;
  }
  function trimsWithCandidate(k, trim) {
    const list = st.reTrims.filter(c => c.i !== k).map(c => Object.assign({}, c)).concat([{ i: k, trim: clamp(trim, -1, 1) }]).sort((a, b) => a.i - b.i);
    return list.slice(-MODES[st.reMode].maxTrims);
  }
  function candidateSim(k, trim) {
    return R.simulateReentry({}, { v0: st.entry.v0, gamma: st.entry.gamma, mode: st.reMode, trim: st.reTrim, trims: trimsWithCandidate(k, trim) });
  }
  function trimPanelSummary(sim) {
    const range = (MODES[st.reMode].landRange || [880, 1280]);
    if (!sim || !sim.outcome) return { txt: '预览中…', cls: 'warn' };
    if (sim.outcome.success) return { txt: `调整后预计：✓ 落入回收区（x=${Math.round(sim.landX)} km）· 热流 ${(sim.heatPeakNorm * 100).toFixed(0)}% · 峰值过载 ${sim.gPeak.toFixed(1)}g`, cls: 'ok' };
    const why = sim.outcome.type === 'overload' ? `过载超限（峰值 ${sim.gPeak.toFixed(1)}g）` : sim.outcome.type === 'burnup' ? `热流超限（${(sim.heatPeakNorm * 100).toFixed(0)}%）` : sim.outcome.reason === 'miss_site' ? `落点偏出走廊（x=${Math.round(sim.landX)} km，目标 ${range[0]}–${range[1]} km）` : '未能安全着陆';
    return { txt: `调整后预计：✗ ${why}`, cls: 'bad' };
  }
  function trimPanelHtml() {
    const k = Math.floor(st.playIdx), cur = st._panelTrim, sim = candidateSim(k, cur), sum = trimPanelSummary(sim), M = MODES[st.reMode];
    const isSkip = st._panelKind === 'skip', used = st.reTrims.length, maxT = M.maxTrims;
    const sub = isSkip ? '返回舱已跃出 120 km 大气层。此刻处于近真空，配平不会立刻改变轨迹，但会在再次落回大气时决定第二段升力。' : '拖动配平滑块即可看到右侧/上方轨迹和落点的变化。正配平让返回舱抬头滑翔（更平、减速更高）；负配平压低进入更陡的高度。';
    return `<div class="cn-p-kicker">${isSkip ? '大气跳跃窗口 · 二次进入准备' : st._panelKind === 'manual' ? '手动暂停 · 中途配平' : '热峰前窗口 · 配平调整'}</div>
      <h3 id="cnPanelTitle">${isSkip ? '跳出大气层了！调好二次再入倾角' : '调整返回舱升力配平'}</h3>
      <p class="cn-p-sub">${sub}（本段剩余可调整次数：${Math.max(0, maxT - used)} / ${maxT}）</p>
      <div class="cn-p-trim"><span>配平（负 = 压低 · 正 = 抬头）</span><input type="range" min="-100" max="100" step="5" value="${Math.round(cur * 100)}" data-cn-input="panelTrim" id="cnPanelTrimRange"><output id="cnPanelTrimOut">${cur >= 0 ? '+' : ''}${cur.toFixed(2)}</output></div>
      <div class="cn-p-summary ${sum.cls}" id="cnPanelSummary">${sum.txt}</div>
      <div class="cn-p-btns"><button class="cn-btn-ghost" data-cn-cmd="keepTrim">保持原值继续</button><button class="cn-btn-main" data-cn-cmd="applyTrim">应用配平并继续 ▶</button></div>`;
  }
  function trimPanelKey() { return `trim:${st._panelKind}:${Math.round(st._panelTrim * 100)}:${st.reTrims.length}`; }
  function refreshPanelLive() {
    if (st.panelKind === 'trim') {
      const sum = candidateSim(Math.floor(st.playIdx), st._panelTrim), elS = document.getElementById('cnPanelSummary'), out = document.getElementById('cnPanelTrimOut');
      if (out) out.textContent = (st._panelTrim >= 0 ? '+' : '') + st._panelTrim.toFixed(2);
      if (elS) { const s = trimPanelSummary(sum); elS.className = 'cn-p-summary ' + s.cls; elS.textContent = s.txt; }
    }
  }

  function canAdjustNow() {
    if (!st || st.stage !== 'reentry' || !st.reSim) return false;
    return st.reTrims.length < MODES[st.reMode].maxTrims && st.reSim.CHUTE[Math.min(st.reSim.n - 1, Math.floor(st.playIdx))] === 0;
  }
  function openTrimPanel(kind) {
    st._panelKind = kind || 'heat'; st._panelTrim = currentTrimAt(Math.floor(st.playIdx));
    st.panelKind = 'trim'; st.playing = false; renderPanel();
  }
  function applyPanelTrimAndGo(keepOnly) {
    if (st.panelKind !== 'trim') { closePanelResume(); return; }
    if (!keepOnly && (st.reTrims.length < MODES[st.reMode].maxTrims || st.reTrims.some(c => c.i === Math.floor(st.playIdx)))) {
      const k = Math.floor(st.playIdx);
      st.reTrims = trimsWithCandidate(k, st._panelTrim);
      st.reSim = R.simulateReentry({}, { v0: st.entry.v0, gamma: st.entry.gamma, mode: st.reMode, trim: st.reTrim, trims: st.reTrims });
      reSimCues();
      st.playIdx = Math.min(st.playIdx, st.reSim.n - 1);
    }
    closePanelResume();
    sfx().play(keepOnly ? 'tick' : 'burn');
  }
  function closePanelResume() {
    st.panelKind = null; ui().chinaPanelShow(false); ui().el.flightCtl.style.display = 'flex'; st.playing = true;
  }

  function cmd(c, val) {
    if (!st) return;
    if (c === 'route' && st.stage === 'plan') { loadRoutePreset(val); return; }
    if (c === 'pickOpt' && (st.panelKind === 'station1' || st.panelKind === 'station2')) {
      const o = (st._opts || [])[+val]; if (!o) return;
      st.corrections = o.corrs.map(x => Object.assign({}, x));
      if (st._station === 1) st.done1 = true; else st.done2 = true;
      recomputeTransfer();
      st.panelKind = null; ui().chinaPanelShow(false); ui().el.flightCtl.style.display = 'flex';
      st.playing = true; sfx().play(o.c.burn ? 'burn' : 'tick');
      return;
    }
    if (c === 'toPlanFromPanel') { st.panelKind = null; toPlan(true); return; }
    if (c === 'mode' && st.stage === 'ready' && MODES[val]) {
      st.reMode = val; st.reTrim = MODES[val].trimStart; st.reTrims = []; st.autoDone = {}; updateReadyHud(); reSimLivePreview(); sfx().play('click'); return;
    }
    if (c === 'applyTrim') { applyPanelTrimAndGo(false); return; }
    if (c === 'keepTrim') { applyPanelTrimAndGo(true); return; }
  }
  function input(k, v) {
    if (!st || !Number.isFinite(v)) return;
    if (k === 'reTrim' && st.stage === 'ready') { st.reTrim = clamp(Math.round(v) / 100, -1, 1); st.reTrims = []; st.autoDone = {}; updateReadyHud(); reSimLivePreview(); }
    if (k === 'panelTrim' && st.panelKind === 'trim') { st._panelTrim = clamp(Math.round(v) / 100, -1, 1); refreshPanelLive(); }
  }

  // ---------------------------------------------------------------- separation & reentry stages
  function endTransfer() {
    const e = st.app.entry;
    if (!e || !e.reached) {
      finishTransferFailure();
      return;
    }
    st.entry = e; st.stage = 'sep'; st.sepT = 0; st.sepPaused = false; st.playing = true;
    // pick a sensible default reentry suggestion based on entry speed/angle
    const steep = e.gamma > 6.2 || e.v0 > 11.45;
    if (st.planKind === 'manual') { st.reMode = steep ? 'skip' : 'glide'; st.reTrim = MODES[st.reMode].trimStart; }
    ui().hideToast();
  }

  function stepSep(dt) {
    if (!st || st.stage !== 'sep') return;
    if (st.playing && !st.sepPaused) st.sepT += dt;
    if (st.sepT >= 2.6) toReady();
    else {
      const pct = Math.min(1, st.sepT / 2.6);
      ui().status('返回舱分离中 · 主探测器将借地球引力继续前往彗星 311P', 'ok', pct > 0.3);
      ui().readout(`<div class="big">${st.entry.v0.toFixed(2)}<small>km/s 再入速度</small></div><div class="row"><span>再入角 γ</span><b>${st.entry.gamma.toFixed(2)}°</b></div>`);
    }
  }

  function toReady() {
    st.stage = 'ready'; st.playing = false; st.reTrims = []; st.autoDone = {}; st.playIdx = 0; st._finishedKey = '';
    ui().chinaPanelShow(false); ui().mode('aim'); g.setScreen('aim');
    reSimLivePreview(); reentryCamera(true); updateReadyHud();
  }

  function reSimLivePreview() {
    st.reSim = R.simulateReentry({}, { v0: st.entry.v0, gamma: st.entry.gamma, mode: st.reMode, trim: st.reTrim, trims: st.reTrims });
    reSimCues();
  }
  function reSimCues() {
    if (!st || !st.reSim) return;
    st._heatIdx = st.reSim.Y.findIndex((h, i) => h < 85 && st.reSim.CHUTE[i] === 0);
    const sk = st.reSim.events.find(e => e.type === 'skipOut');
    st._skipIdx = sk ? Math.ceil(sk.i) : -1;
  }

  function updateReadyHud() {
    if (!st || !st.entry) return;
    ui().chinaShow(true);
    ui().el.btnLaunch.textContent = '开始再入 ▶';
    ui().el.btnAimReset.textContent = '↺ 重选轨道修正';
    const M = MODES[st.reMode], sim = st.reSim, range = M.landRange;
    const out = sim.outcome, landOk = out && out.success, heatOk = sim.heatPeakNorm <= 1, gOk = sim.gPeak <= R.DEFAULTS.gLimit;
    const heatPct = Math.round(sim.heatPeakNorm * 100), gTxt = sim.gPeak.toFixed(1) + 'g';
    ui().chinaHtml(`<div class="cn-modes cn-re-modes">${['ballistic', 'glide', 'skip'].map(m => `<button class="cn-mode${st.reMode === m ? ' on' : ''}" data-cn-cmd="mode" data-cn-val="${m}" title="${MODES[m].desc}"><b>${MODES[m].short}</b><small>${m === 'ballistic' ? '近区窄窗' : m === 'glide' ? '中区可调' : '远区跳跃'}</small></button>`).join('')}</div>
      <div class="cn-bar"><span class="lbl">升力配平</span><input type="range" id="cnReTrimRange" data-cn-input="reTrim" min="-100" max="100" step="5" value="${Math.round(st.reTrim * 100)}" ${st.reMode === 'ballistic' ? 'disabled' : ''}><output id="cnReTrimOut">${st.reTrim >= 0 ? '+' : ''}${st.reTrim.toFixed(2)}</output></div>
      <div class="cn-re-badges"><span class="${landOk ? 'ok' : 'bad'}">落点 ${landOk ? '进走廊 ✓' : Math.round(sim.landX) + ' km ✗'}</span><span class="${heatOk ? 'ok' : 'bad'}">热流 ${heatPct}%</span><span class="${gOk ? 'ok' : 'bad'}">过载 ${gTxt}</span></div>`,
      'ret:ready');
    for (const m of ['ballistic', 'glide', 'skip']) { const b = document.getElementById('cnM_' + m); if (b && m === st.reMode) { /* handled below by text match */ } }
    const btns = document.querySelectorAll('#chinaCtl .cn-mode'); btns.forEach(b => b.classList.toggle('on', b.dataset.cnVal === st.reMode));
    const to = document.getElementById('cnReTrimOut'), trEl = document.getElementById('cnReTrimRange');
    if (to) to.textContent = (st.reTrim >= 0 ? '+' : '') + st.reTrim.toFixed(2);
    if (trEl) { trEl.disabled = st.reMode === 'ballistic'; if (document.activeElement !== trEl) trEl.value = Math.round(st.reTrim * 100); }
    const status = landOk ? `✓ 预测可安全着陆（回收走廊 ${range[0]}–${range[1]} km）· 点「开始再入」` : `当前再入方案预测不过关：${out ? (out.reason === 'miss_site' ? `落点偏离走廊（${Math.round(sim.landX)} km，目标 ${range[0]}–${range[1]} km）` : out.type === 'overload' ? `峰值过载 ${gTxt} 超样品保护线` : out.type === 'burnup' ? `峰值热流 ${heatPct}% 超限` : '未能正常开伞减速') : '轨迹异常'} · 调配平或换方案`;
    ui().status(status, landOk ? 'ok' : 'bad');
    ui().hint(`<b>${M.name}</b> · 目标回收走廊 <b>${range[0]}–${range[1]} km</b>（地面金色带）<br>白色/橙色亮线是预估再入轨迹；正配平抬头滑翔，负配平压低。`);
    ui().readout(`<div class="big">${st.entry.v0.toFixed(2)}<small>km/s 入口</small></div><div class="row"><span>再入角 γ</span><b>${st.entry.gamma.toFixed(2)}°</b></div><div class="row"><span>峰值热/过载</span><b>${heatPct}% / ${gTxt}</b></div>`);
  }

  function stepReentry(dt) {
    if (!st || st.stage !== 'reentry' || !st.reSim) return;
    if (st.playing) {
      const s = st.reSim, iNow = Math.min(s.n - 1, Math.floor(st.playIdx)), chute = s.CHUTE[iNow];
      const vNow = Math.hypot(s.VX[iNow], s.VY[iNow]), hNow = s.Y[iNow];
      const passedSkip = s.events.some(e => e.type === 'skipOut' && e.i <= iNow);
      const inVacuumCoast = passedSkip && hNow > 119.6 && chute === 0;
      // Pacing (samples/s at dt=0.5 s):
      //   entry to first decision (~2.5 s) -> hot deceleration (~60/s) -> chutes briskly; vacuum arc coasts visibly.
      let rate;
      if (chute === 2) rate = 150;
      else if (chute === 1) rate = 48;
      else if (inVacuumCoast) rate = 75;
      else if (vNow > 4.2) rate = (st._heatIdx > 0 && iNow < st._heatIdx) ? 24 : 62;
      else rate = 125;
      const old = st.playIdx, next = Math.min(s.n - 1, old + dt * rate);
      // auto-pauses for player decisions (never skipped by fast-forward)
      const maxT = MODES[st.reMode].maxTrims;
      if (!st.autoDone.heat && st._heatIdx > 0 && maxT > 0 && st.reTrims.length < maxT && old < st._heatIdx && next >= st._heatIdx) {
        st.playIdx = st._heatIdx; st.playing = false; st.autoDone.heat = true; openTrimPanel('heat'); return;
      }
      if (!st.autoDone.skip && st._skipIdx > 0 && maxT > 0 && st.reTrims.length < maxT && old < st._skipIdx && next >= st._skipIdx) {
        st.playIdx = st._skipIdx; st.playing = false; st.autoDone.skip = true; openTrimPanel('skip'); return;
      }
      st.playIdx = next;
      updateReentryFlightHud();
      if (st.playIdx >= st.reSim.n - 1 - 1e-6) { st.playIdx = st.reSim.n - 1; st.playing = false; finishReturn(); }
    } else if (!st.panelKind) updateReentryFlightHud();
  }

  function updateReentryFlightHud() {
    const k = Math.min(st.reSim.n - 1, Math.max(0, Math.floor(st.playIdx))), s = st.reSim, h = s.Y[k], v = Math.hypot(s.VX[k], s.VY[k]), ch = s.CHUTE[k];
    const txt = ch === 2 ? '● 主伞已开 · 返回舱平稳下降' : ch === 1 ? '减速伞工作 · 速度快速下降' : v > 7 && h < 75 ? `高热区 · 当前热流 ${Math.round(s.HEAT[k] * 100)}% · 过载 ${s.G[k].toFixed(1)}g` : h > 119.4 && s.events.some(e => e.type === 'skipOut' && e.i < k) ? '大气层外弹道弧段 · 正飞向二次再入' : '再入飞行中';
    ui().status(txt, ch ? 'ok' : v > 7 && h < 70 ? 'warn' : '', ch === 2);
    ui().readout(`<div class="big">${h.toFixed(1)}<small>km 高度</small></div><div class="row"><span>速度</span><b>${v.toFixed(2)} km/s</b></div><div class="row"><span>过载 / 热流</span><b>${s.G[k].toFixed(1)}g / ${Math.round(s.HEAT[k] * 100)}%</b></div><div class="row"><span>已调配平</span><b>${st.reTrims.length} / ${MODES[st.reMode].maxTrims}</b></div>`);
  }

  function reentryCamera(reset) {
    const r = Rr(), s = S(), f = playFrame(ui(), r), sim = st.reSim;
    if (!sim || !st.entry) return;
    const range = MODES[st.reMode].landRange;
    let xPeak = range[1], maxAlt = 125;
    for (let i = 0; i < sim.n; i += 3) {
      if (sim.X[i] < range[1] * 2.3) xPeak = Math.max(xPeak, sim.X[i]);
      if (sim.X[i] < Math.max(range[1] * 1.2, xPeak)) maxAlt = Math.max(maxAlt, sim.Y[i]);
    }
    maxAlt = clamp(maxAlt * 1.06, 125, 320);
    const xMin = -40, xMax = Math.max(range[1] * 1.14, xPeak * 1.05, xMin + 900), cx = (xMin + xMax) / 2;
    const z = f.w / (xMax - xMin), zy = (f.h - 46) / maxAlt, tilt = zy / z;
    const groundPx = f.b - 20; // solid ground sits 20px above the bottom control dock
    const camY = (groundPx - r.height / 2) / zy;
    s.camT.zoom = z; s.camT.tilt = tilt; s.camT.rot = 0;
    s.camT.x = cx - (f.cx - r.width / 2) / z; s.camT.y = camY;
    st._rf = { xMin, xMax, maxAlt, groundPx, f };
    if (reset) Object.assign(s.cam, s.camT);
  }

  // ---------------------------------------------------------------- outcomes & records
  function finishTransferFailure() {
    const s = S(), level = st.level;
    saveMod.record(s.save, level.id, { success: false, stars: 0, fuelUsed: 0 }); g.persist();
    st.stage = 'result'; st.lastFailStage = 'transfer'; st.playing = false;
    ui().result({
      title: '未能切入返回分离接口', success: false, stars: 0, chinaCard: true, text: '这条返程轨道没有进入地球外围的分离接口圈。\n点「回到轨道规划」重新走修正站，或直接点右侧「载入温和滑翔三星路线」先体验完整回家过程。',
      stats: [['轨道燃料', `${st.app.fuelUsed.toFixed(2)} km/s`], ['修正次数', `${st.corrections.length} 次`], ['分离接口', '未抵达']],
      fact: null, hasNext: false, retryLabel: '回到轨道规划', alt: '载入温和滑翔三星路线',
    });
    ui().hideToast(); ui().chinaShow(false); ui().chinaPanelShow(false);
    g.setScreen('result'); ui().mode(null); ui().chinaShow(false);
  }

  function finishReturn() {
    if (st._finishedKey === st.stage + ':' + st.reSim.t) return;
    st._finishedKey = st.stage + ':' + st.reSim.t;
    st.stage = 'result'; st.playing = false; st.lastFailStage = 'reentry';
    const tr = st.reSim, level = st.level, ok = !!(tr.outcome && tr.outcome.success), stars = ok ? R.reentryStars(tr) : 0, s = S();
    saveMod.record(s.save, level.id, { success: ok, stars, fuelUsed: st.corrections.reduce((a, c) => a + Math.hypot(c.dvx, c.dvy) * GS.KMS, 0) });
    const cv = s.save.china, feats = [], freshF = [];
    if (ok) {
      feats.push('return');
      if (tr.skips >= 1) feats.push('skip');
      for (const f of feats) { if (!cv.feats.includes(f)) { cv.feats.push(f); freshF.push(f); } }
      if (!s.save.cards.includes(level.id)) s.save.cards.push(level.id);
      cv.records[level.id] = { quality: stars, mode: st.reMode, stars, badge: tr.skips >= 1 ? '跳跃归壤' : '滑翔归壤' };
      cv.best[level.id] = { mode: st.reMode, stars, skips: tr.skips, landX: tr.landX, v0: st.entry.v0, gamma: st.entry.gamma };
    }
    const allChina = ['Z01', 'Z02', 'Z03'].every(id => (s.save.progress[id] || {}).stars > 0);
    g.persist();

    const range = MODES[st.reMode].landRange, landSpd = (tr.outcome.landSpeed != null ? tr.outcome.landSpeed : tr.landSpeed) * 1000;
    const title = ok ? (tr.skips >= 1 ? '一跃九霄 · 样品平安归来' : '女娲归壤 · 五色石归故土') : failureTitle(tr);
    const lines = [];
    if (ok) {
      lines.push(level.winText);
      lines.push(tr.skips >= 1 ? `返回舱借助一次大气跳跃甩掉高热峰值后落入远走廊；船上样品完好，主探测器已继续飞向 311P。` : '防热大底朝上穿过高温区，减速伞与主伞依次张开，样品完好无损。');
      if (allChina) lines.push('「中国深空 · 山海问天」三章全部完成：羲和追上了星，玄女取到了石，女娲把它带回了家。');
      if (stars < 3) lines.push('想拿更高评价：让落点更靠近回收走廊中心，并降低峰值热流与过载。');
    } else {
      const o = tr.outcome, reason = o.reason || o.type, pair = RE_FAIL[o.type] || ['再入未完成', ''];
      if (reason === 'miss_site') {
        lines.push(`返回舱成功开伞并安全落地，但落点 x=${Math.round(tr.landX)} km 不在${MODES[st.reMode].name}的指定走廊 ${range[0]}–${range[1]} km 内。`);
        lines.push('调法：换用对应走廊的其他配平；正配平增大通常会把滑翔落点推远。点「只重调再入配平」可以直接重调，不用重飞深空段。');
      } else {
        lines.push(pair[1] || '返回舱未能在安全窗口内完成减速开伞。');
        lines.push('你可以直接「只重调再入配平」，也可以点右侧「回到轨道修正」改变再入速度和角度。');
      }
      // landing-zone miss details above
    }
    const nx = nextInTrack(level);
    const poster = ok ? buildPoster(tr) : null;
    ui().result({
      title, success: ok, stars, chinaCard: true, chinaPoster: ok, posterSave: ok,
      posterName: `山海问天-女娲-${tr.skips >= 1 ? '一跃九霄' : '五色归壤'}.png`,
      text: lines.join('\n'),
      stats: [
        ['进入速度 v₀', `${st.entry.v0.toFixed(2)} km/s`], ['进入角 γ', `${st.entry.gamma.toFixed(2)}°`],
        ['再入模式', MODES[st.reMode].name], ['峰值热流', `${Math.round(tr.heatPeakNorm * 100)}%（上限 100%）`],
        ['峰值过载', `${tr.gPeak.toFixed(1)}g（上限 42g）`], ['大气跳跃', `${tr.skips} 次`],
        ['着陆点 x', `${Math.round(tr.landX)} km（走廊 ${range[0]}–${range[1]}）`], ['着陆冲击速度', `${landSpd.toFixed(1)} m/s`],
      ],
      fact: ok ? level.fact : null, hasNext: ok && !!nx, retryLabel: ok ? '重飞一次' : st.lastFailStage === 'reentry' ? '只重调再入配平' : '回到轨道规划',
      alt: ok ? '换一条路线再归一次' : (st.lastFailStage === 'reentry' ? '回到轨道修正' : '载入温和滑翔路线'),
      achievements: [], achievementsNew: [],
      postcard: poster ? { caption: `女娲归壤 · ${st.reMode === 'skip' ? '跳跃再入' : st.reMode === 'glide' ? '半弹道升力' : '弹道式'} · 着陆 x=${Math.round(tr.landX)} km`, draw: cv => drawChinaPoster(cv, poster) } : null,
    });
    void landSpd;
    showChinaFeats(ok ? ['return'].concat(tr.skips >= 1 ? ['skip'] : []) : [], freshF);
    ui().hideToast(); ui().chinaShow(false); ui().chinaPanelShow(false);
    g.setScreen('result'); ui().mode(null); ui().chinaShow(false);
  }

  function failureTitle(tr) {
    const o = tr.outcome;
    if (o.type === 'overload') return '样品保护超限 · 过载过高';
    if (o.type === 'burnup') return '防热层过载 · 热流超限';
    if (o.reason === 'miss_site') return '落地成功 · 偏离指定回收区';
    if (o.type === 'skip_lost') return '大气跳跃过远 · 错过返回';
    return '再入未能安全回收';
  }
  function showChinaFeats(keys, fresh) {
    if (!keys.length) return;
    const M = { return: ['归壤着陆', '把天问二号样品送入指定回收走廊'], skip: ['一跃九霄', '借大气跳跃减速后成功回收样品'] };
    const box = ui().el.resAch; box.style.display = 'block';
    box.innerHTML = keys.map(k => `<div><b>山海印记 · ${M[k][0]}${fresh.includes(k) ? ' · 新获得' : ''}</b><br>${M[k][1]}</div>`).join('');
  }

  function buildPoster(tr) {
    const M = MODES[st.reMode], range = M.landRange, pts = [];
    for (let i = 0; i < tr.n; i += Math.max(1, Math.floor(tr.n / 120))) pts.push([tr.X[i], tr.Y[i]]);
    return {
      title: st.level.name, subtitle: `天问二号 · ${MODES[st.reMode].name}${tr.skips ? ` · 跳跃${tr.skips}次` : ''}`, seal: tr.skips ? '一跃' : '归壤',
      lines: [`再入速度  ${st.entry.v0.toFixed(2)} km/s`, `再入角 γ  ${st.entry.gamma.toFixed(2)}°`, `峰值过载 / 热流  ${tr.gPeak.toFixed(1)}g · ${Math.round(tr.heatPeakNorm * 100)}%`],
      caption: `落点 x=${Math.round(tr.landX)} km（指定走廊 ${range[0]}–${range[1]} km） · 公开任务背景 · 可玩尺度推演`,
      drawScene(c, x, y, w, h) {
        const maxX = Math.max(range[1] * 1.2, tr.landX * 1.1), cx = px => x + (px / maxX) * (w - 24) + 12, cy = py => y + h - 26 - (py / 135) * (h - 40);
        // atmosphere bands + ground
        const gr = c.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, 'rgba(20,50,100,.05)'); gr.addColorStop(1, 'rgba(80,160,230,.25)');
        c.fillStyle = gr; c.fillRect(x + 1, y + 1, w - 2, h - 26);
        c.fillStyle = 'rgba(245,200,110,.35)'; c.fillRect(cx(range[0]), y + h - 26, cx(range[1]) - cx(range[0]), 14);
        c.fillStyle = '#c9ab72'; c.fillRect(x + 1, y + h - 12, w - 2, 11);
        c.strokeStyle = '#8ff0d2'; c.lineWidth = 2.4; c.beginPath(); pts.forEach(([px, py], i) => i ? c.lineTo(cx(px), cy(py)) : c.moveTo(cx(px), cy(py))); c.stroke();
        c.fillStyle = '#fff0b8'; c.beginPath(); c.arc(cx(tr.landX), cy(0) - 6, 5, 0, Math.PI * 2); c.fill();
      },
    };
  }

  // ---------------------------------------------------------------- flow interface
  function retry() {
    if (!st) return false;
    if (st.stage === 'result') {
      if (st.lastFailStage === 'reentry') { st._finishedKey = ''; toReady(); return true; }
      st._finishedKey = ''; toPlan(true); return true;
    }
    if (st.stage === 'ready') { toPlan(true); return true; }
    if (st.stage === 'reentry') { st._finishedKey = ''; toReady(); return true; }
    toPlan(true); return true;
  }
  function alt() {
    if (!st) return;
    if (st.stage === 'result' && st.lastFailStage === 'transfer') { loadRoutePreset('glide'); return; }
    if (st.stage === 'result' && st.lastFailStage === 'reentry' && st.reSim && !st.reSim.outcome.success) {
      st._finishedKey = ''; st.planKind = 'manual'; st.done1 = st.done2 = false; toPlan(true); return;
    }
    if (st.stage === 'result') loadRoutePreset(st.reMode === 'skip' ? 'glide' : 'skip');
    else loadRoutePreset('glide');
  }
  function applyExample(ex) {
    if (!st || (st.stage !== 'plan' && st.stage !== 'ready')) return false;
    const fromReady = st.stage === 'ready';
    let corrections, planKind, mode, trim;
    if (!ex || ex.skipPreset) {
      const sk = CAL.z03.skipRef;
      corrections = (sk.corrections || []).map(c => Object.assign({}, c));
      planKind = 'skip'; mode = 'skip'; trim = sk.reentry.trim;
    } else {
      const ref = CAL.z03.reference;
      const s1 = CAL.z03.s1Choices.find(c => c.id === (ex.s1 || ref.s1)), s2 = CAL.z03.s2Choices.find(c => c.id === (ex.s2 || ref.s2));
      corrections = [s1 && s1.burn, s2 && s2.burn].filter(Boolean).map(c => Object.assign({}, c));
      planKind = ex.s1 === ref.s1 && ex.s2 === ref.s2 ? 'glide' : 'custom';
      mode = ex.mode || ref.reentry.mode || 'glide';
      trim = ex.trim != null ? ex.trim : ref.reentry.trim;
    }
    st.corrections = corrections; st.done1 = st.done2 = true; st.planKind = planKind;
    st.reMode = MODES[mode] ? mode : 'glide'; st.reTrim = trim; st.reTrims = []; st._finishedKey = '';
    recomputeTransfer();
    if (fromReady && st.app.entry && st.app.entry.reached) { st.entry = st.app.entry; toReady(); return true; }
    toPlan(true);
    return true;
  }
  function key(e) {
    if (!st) return false;
    if (st.panelKind === 'trim') {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); applyPanelTrimAndGo(false); return true; }
      if (e.key === 'Escape') { e.preventDefault(); applyPanelTrimAndGo(true); return true; }
    } else if (st.panelKind) {
      if (/^[1-9]$/.test(e.key)) { cmd('pickOpt', String(+e.key - 1)); return true; }
      if (e.key === 'Escape') { e.preventDefault(); closeStationPanelDone(); return true; }
    }
    if (st.stage === 'plan') {
      if (e.key === 'Enter') { launch(); return true; } if (e.key === 'r' || e.key === 'R') { retry(); return true; }
    } else if (st.stage === 'ready') {
      if (e.key === 'Enter') { launch(); return true; } if (e.key === 'r' || e.key === 'R') { retry(); return true; }
      if (e.key === 'ArrowLeft') { input('reTrim', Math.round(st.reTrim * 100) - 5); return true; } if (e.key === 'ArrowRight') { input('reTrim', Math.round(st.reTrim * 100) + 5); return true; }
    } else if (st.stage === 'transfer' || st.stage === 'reentry' || st.stage === 'sep') {
      if (e.key === ' ') { e.preventDefault(); pauseToggle(); return true; }
      if (e.key === 's' || e.key === 'S') { skip(); return true; }
      if (e.key === 'r' || e.key === 'R') { retry(); return true; }
    }
    return false;
  }
  function state() {
    if (!st) return null;
    return {
      phase: st.stage === 'plan' || st.stage === 'ready' ? 'plan' : 'flight', stage: st.stage, playing: st.playing && !st.panelKind, decision: !!st.panelKind, panelKind: st.panelKind,
      planKind: st.planKind, corrections: st.corrections.length, done1: st.done1, done2: st.done2, playIdx: st.playIdx,
      entry: st.entry || (st.app && st.app.entry), v0: st.entry ? st.entry.v0 : (st.app && st.app.entry ? st.app.entry.v0 : null), gamma: st.entry ? st.entry.gamma : (st.app && st.app.entry ? st.app.entry.gamma : null),
      reMode: st.reMode, reTrim: st.reTrim, reTrims: st.reTrims.length, skips: st.reSim ? st.reSim.skips : 0, heat: st.reSim ? st.reSim.heatPeakNorm : null, gPeak: st.reSim ? st.reSim.gPeak : null,
      previewSuccess: (st.stage === 'plan' ? st.planReSim : st.reSim) ? !!(st.stage === 'plan' ? st.planReSim : st.reSim).outcome.success : false,
      landX: (st.stage === 'plan' ? st.planReSim : st.reSim) ? (st.stage === 'plan' ? st.planReSim : st.reSim).landX : null, sepT: st.sepT, panelTrimKind: st._panelKind,
      chute: st.reSim && (st.stage === 'reentry' || st.stage === 'result') ? st.reSim.CHUTE[Math.min(st.reSim.n - 1, Math.floor(st.playIdx))] : 0,
      outcome: st.reSim && (st.stage === 'reentry' || st.stage === 'result') ? st.reSim.outcome : (st.app && st.app.outcome), previewOutcome: st.reSim ? st.reSim.outcome.type : null,
    };
  }

  // ---------------------------------------------------------------- drawing
  function solarBodies(tAbs) {
    const out = [], L = L_TRANS;
    for (const b of L.bodies) {
      const th = b.phase0 + b.omega * tAbs, sc = { s: Math.sin(th), c: Math.cos(th) };
      out.push({ b, x: b.a * sc.c, y: b.a * sc.s, vx: -b.a * b.omega * sc.s, vy: b.a * b.omega * sc.c, ghost: false, nameless: b.id === 'mars' });
    }
    return out;
  }

  function render(dt) {
    const r = Rr(), s = S();
    if (st.stage === 'sep') { renderSeparation(r, s, dt); return; }
    if (st.stage === 'ready' || st.stage === 'reentry' || (st.stage === 'result' && st.reSim)) { renderReentryView(r, s, dt); return; }
    // solar transfer view
    const tr = st.tr, inFlight = st.stage === 'transfer';
    const dispIdx = inFlight ? st.playIdx : 0, tAbs = tr.t0 + dispIdx * tr.dt, bodies = solarBodies(tAbs);
    const probe = inFlight ? Object.assign(sampleTransfer(dispIdx), { zone: false }) : { x: tr.X[0], y: tr.Y[0], vx: tr.VX[0], vy: tr.VY[0], zone: false };
    const view = {
      cam: s.cam, reduced: s.save.settings.reducedMotion, dim: 0, labels: true, slowmo: 0, exact: true,
      bodies, traj: inFlight ? st.tr : null, upto: inFlight ? Math.floor(dispIdx) : 0,
      preview: st.stage === 'plan' && st.tr ? { tr: st.tr, kind: st.app.entry && st.app.entry.reached ? (st.planReSim && st.planReSim.outcome.success ? 'ok' : 'warn') : 'bad' } : null,
      probe, aim: null, zoneBody: null, goalRings: [], marks: [], notes: [],
      customBg: info => {
        const c = info.ctx, eb = L_TRANS.byId.earth, tIf = st.app.entry && st.app.entry.reached ? st.app.entry.t : tAbs, f = playFrame(ui(), r);
        const th = eb.phase0 + eb.omega * tIf, ex = eb.a * Math.cos(th), ey = eb.a * Math.sin(th), pc = info.proj(ex, ey), rad = T.LEVEL.approachRadius * s.cam.zoom;
        c.save();
        if (tIf > tAbs + 1e-4) {
          c.strokeStyle = 'rgba(120,195,255,.8)'; c.lineWidth = 1.6; c.setLineDash([3, 4]); c.beginPath(); c.arc(pc[0], pc[1], 7, 0, Math.PI * 2); c.stroke();
          c.fillStyle = 'rgba(90,170,255,.25)'; c.fill(); c.setLineDash([]);
        }
        const okRing = st.app.entry && st.app.entry.reached && st.planReSim && st.planReSim.outcome.success;
        c.strokeStyle = okRing ? 'rgba(110,240,190,.75)' : 'rgba(245,200,110,.7)'; c.lineWidth = 2; c.setLineDash([8, 7]);
        c.beginPath(); c.arc(pc[0], pc[1], Math.max(8, rad), 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
        c.restore();
        const lx = clamp(pc[0], f.x + 10, f.r - 195);
        haloText(c, '返回舱分离接口（0.18 AU）', lx + Math.min(Math.max(12, rad), 60), clamp(pc[1] - Math.max(12, rad) - 8, f.y + 18, f.b - 40), 'left', '600 12px ' + FONT, '#ffe09c');
        if (tIf > tAbs + 1e-4) haloText(c, '抵近时的地球', clamp(pc[0], f.x + 42, f.r - 42), clamp(pc[1] + 22, f.y + 20, f.b - 16), 'center', '12px ' + FONT, '#a8dcff');
        // departure marker at launch position (label placed below-left of ring, clamped above dock)
        const lb = L_TRANS.launch, th0 = lb.phase0 + lb.omega * tr.t0, dp = info.proj(lb.a * Math.cos(th0), lb.a * Math.sin(th0));
        c.save(); c.strokeStyle = 'rgba(245,200,110,.85)'; c.lineWidth = 1.5; c.setLineDash([3, 4]); c.beginPath(); c.arc(dp[0], dp[1], 11, 0, Math.PI * 2); c.stroke(); c.setLineDash([]); c.restore();
        const alignL = dp[0] > f.r - 110 ? 'right' : 'left';
        haloText(c, '样品离星点', dp[0] + (alignL === 'right' ? -15 : 15), clamp(dp[1] + 4, f.y + 20, f.b - 10), alignL, '600 12px ' + FONT, '#ffe09c');
      },
    };
    r.frame(view, dt);
  }

  // ---- cinematic capsule separation close-up (screen-space composition inside safe frame) ----
  function drawMainProbe(c, x, y, ang) {
    c.save(); c.translate(x, y); c.rotate(ang);
    // solar wings
    c.fillStyle = '#2461c8'; c.strokeStyle = '#8fd0ff'; c.lineWidth = 1;
    c.fillRect(-5, -22, 10, 14); c.strokeRect(-5, -22, 10, 14);
    c.fillRect(-5, 8, 10, 14); c.strokeRect(-5, 8, 10, 14);
    c.strokeStyle = 'rgba(180,225,255,.5)'; c.beginPath();
    for (const sgn of [-1, 1]) { c.moveTo(-5, sgn * 15); c.lineTo(5, sgn * 15); }
    c.stroke();
    // body
    c.fillStyle = '#dce8f6'; c.strokeStyle = '#6c8cad'; c.lineWidth = 1.2; c.fillRect(-8, -7, 16, 14); c.strokeRect(-8, -7, 16, 14);
    c.fillStyle = '#f5c86e'; c.beginPath(); c.arc(9, 0, 5, -1.1, 1.1); c.fill();
    c.restore();
  }
  function drawCapsule(c, x, y, ang, heat) {
    c.save(); c.translate(x, y); c.rotate(ang);
    // +x is the blunt heatshield (front, facing the flow); -x is the narrow aft nose
    if (heat > 0) { const g = c.createRadialGradient(9, 0, 3, 10, 0, 32); g.addColorStop(0, `rgba(255,210,120,${0.6 * heat})`); g.addColorStop(1, 'rgba(255,80,30,0)'); c.fillStyle = g; c.beginPath(); c.arc(10, 0, 32, 0, Math.PI * 2); c.fill(); }
    c.beginPath(); c.moveTo(-11, -2.4); c.lineTo(7, -8.5); c.lineTo(9, -8.5); c.lineTo(9, 8.5); c.lineTo(7, 8.5); c.lineTo(-11, 2.4); c.closePath();
    const g = c.createLinearGradient(0, -9, 0, 9); g.addColorStop(0, '#f5f7fb'); g.addColorStop(0.5, '#d4dae4'); g.addColorStop(1, '#8b96a8');
    c.fillStyle = g; c.fill(); c.strokeStyle = '#ffffff'; c.lineWidth = 0.8; c.stroke();
    c.fillStyle = heat > 0.2 ? '#ff9d4a' : '#c98646'; c.beginPath(); c.ellipse(8.5, 0, 3.2, 8.6, 0, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  function renderSeparation(r, s, dt) {
    const u = clamp(st.sepT / 2.6, 0, 1), f = playFrame(ui(), r);
    Object.assign(s.cam, { x: 0, y: 0, zoom: 100, tilt: 1, rot: 0 });
    const view = {
      cam: s.cam, reduced: s.save.settings.reducedMotion, dim: 0, labels: false, slowmo: 0, exact: true, hideOrbits: true,
      bodies: [], traj: null, upto: 0, preview: null, probe: null, aim: null, zoneBody: null, goalRings: [], marks: [], notes: [],
      customBg: info => {
        const c = info.ctx, W = info.W, H = info.H;
        // sunlight wash from upper-left
        const sg = c.createRadialGradient(0, 0, 20, 0, 0, Math.max(W, H) * 0.8);
        sg.addColorStop(0, 'rgba(255,230,175,.10)'); sg.addColorStop(1, 'rgba(255,230,175,0)'); c.fillStyle = sg; c.fillRect(0, 0, W, H);
        // Earth horizon arc across the lower part of safe frame
        const R = Math.max(f.w * 0.92, 520), ex = f.cx + f.w * 0.06, ey = f.b + R - Math.min(f.h * 0.24, 155);
        const ag = c.createRadialGradient(ex, ey, R - 8, ex, ey, R + 90);
        ag.addColorStop(0, 'rgba(95,200,255,.55)'); ag.addColorStop(0.25, 'rgba(60,140,255,.22)'); ag.addColorStop(1, 'rgba(40,100,220,0)');
        c.fillStyle = ag; c.beginPath(); c.arc(ex, ey, R + 90, 0, Math.PI * 2); c.fill();
        const eg = c.createLinearGradient(0, ey - R, 0, ey - R + 260); eg.addColorStop(0, '#2a72c8'); eg.addColorStop(0.35, '#164a8f'); eg.addColorStop(1, '#071833');
        c.fillStyle = eg; c.beginPath(); c.arc(ex, ey, R, 0, Math.PI * 2); c.fill();
        c.strokeStyle = 'rgba(150,225,255,.85)'; c.lineWidth = 2.2; c.beginPath(); c.arc(ex, ey, R, 0, Math.PI * 2); c.stroke();
        // dashed 120 km atmosphere entry interface arc above Earth limb
        c.strokeStyle = 'rgba(255,210,120,.45)'; c.setLineDash([7, 8]); c.lineWidth = 1.4; c.beginPath(); c.arc(ex, ey, R + 26, -Math.PI * 0.78, -Math.PI * 0.22); c.stroke(); c.setLineDash([]);
        const lx = clamp(f.cx - f.w * 0.26, f.x + 90, f.r - 90), yh = ey - Math.sqrt(Math.max(0, R * R - (lx - ex) * (lx - ex)));
        haloText(c, '地球 · 120 km 大气界面', lx, clamp(yh - 36, f.y + 120, f.b - 30), 'center', '12px ' + FONT, 'rgba(180,225,255,.88)');
      },
      customFg: info => {
        const c = info.ctx, ox = f.cx - f.w * 0.03, oy = f.cy - f.h * 0.03, drift = 18 + u * Math.min(f.w, f.h) * 0.24;
        // main probe heads away from Earth (up-left toward 311P), capsule heads down-right toward interface
        const px = ox - drift * 1.15, py = oy - drift * 0.62, cxp = ox + drift * 0.58, cyp = oy + drift * 1.25;
        // divergence dashed tracks
        c.save();
        c.strokeStyle = 'rgba(120,215,255,.55)'; c.setLineDash([5, 6]); c.lineWidth = 1.6; c.beginPath(); c.moveTo(ox, oy); c.lineTo(px - 26, py - 14); c.stroke();
        c.strokeStyle = 'rgba(255,205,110,.6)'; c.beginPath(); c.moveTo(ox, oy); c.lineTo(cxp + 22, cyp + 48); c.stroke(); c.setLineDash([]); c.restore();
        // separation flash & expanding ring at beginning
        const flash = Math.max(0, 1 - u * 3.2);
        if (flash > 0) { const g = c.createRadialGradient(ox, oy, 2, ox, oy, 80); g.addColorStop(0, `rgba(255,242,195,${0.9 * flash})`); g.addColorStop(1, 'rgba(255,190,90,0)'); c.fillStyle = g; c.beginPath(); c.arc(ox, oy, 80, 0, Math.PI * 2); c.fill(); }
        if (u < 0.6) { c.save(); c.strokeStyle = `rgba(255,225,150,${(1 - u / 0.6) * 0.65})`; c.lineWidth = 2; c.beginPath(); c.arc(ox, oy, 14 + u * 180, 0, Math.PI * 2); c.stroke(); c.restore(); }
        drawMainProbe(c, px, py, Math.atan2(-0.62, -1.15));
        drawCapsule(c, cxp, cyp, Math.atan2(1.25, 0.58), u * 0.9);
        // callout pills positioned clear of each other and inside safe frame
        const lxP = clamp(px - 18, f.x + 110, f.cx - 30), lyP = clamp(py - 38, f.y + 112, oy - 48);
        pillText(c, '主探测器 → 彗星 311P', lxP, lyP, 'center', '600 13px ' + FONT, '#bfe8ff', 'rgba(116,200,255,.5)');
        const lxC = clamp(cxp + 16, f.cx + 40, f.r - 110), lyC = clamp(cyp - 28, oy + 40, f.b - 78);
        pillText(c, '返回舱（携五色样品）', lxC, lyC, 'center', '600 13px ' + FONT, '#ffd98a', 'rgba(245,200,110,.55)');
        // cinematic header inside safe frame
        haloText(c, '返回舱与主探测器分离', f.cx, f.y + 44, 'center', '700 24px "Songti SC","STSong","SimSun",serif', '#fff0d0');
        haloText(c, '主探测器借地球引力继续奔赴彗星 311P · 返回舱独自进入大气走廊', f.cx, f.y + 74, 'center', '13px ' + FONT, '#c8dcf5');
        // slim progress bar of the separation sequence
        const bw = Math.min(280, f.w * 0.5);
        c.fillStyle = 'rgba(245,200,110,.18)'; c.fillRect(f.cx - bw / 2, f.b - 34, bw, 3);
        c.fillStyle = '#f5c86e'; c.fillRect(f.cx - bw / 2, f.b - 34, bw * u, 3);
      },
    };
    r.frame(view, dt || 0.016);
  }

  function renderReentryView(r, s, dt) {
    const sim = st.reSim; if (!sim || !st.entry) return;
    if (!st._rf) reentryCamera(true);
    const rf = st._rf, f = rf.f;
    const inFlight = st.stage === 'reentry' || st.stage === 'result', k = inFlight ? Math.min(sim.n - 1, Math.floor(st.playIdx)) : sim.n - 1;
    const pvN = st.stage === 'ready' ? sim.n : Math.max(2, k + 1), stride = Math.max(1, Math.floor(sim.n / 600)), xs = [], ys = [];
    for (let i = 0; i < pvN; i += stride) { xs.push(sim.X[i]); ys.push(sim.Y[i]); }
    if (xs.length > 1) { xs.push(sim.X[pvN - 1]); ys.push(sim.Y[pvN - 1]); }
    const pvTr = { n: xs.length, X: xs, Y: ys }, mode = st.reMode, range = MODES[mode].landRange;
    let probe = { x: sim.X[k], y: sim.Y[k], vx: sim.VX[k], vy: sim.VY[k], zone: false, burn: false };
    if (!inFlight) probe = { x: sim.X[0], y: sim.Y[0], vx: sim.VX[0], vy: sim.VY[0], zone: false };
    const view = {
      cam: s.cam, reduced: s.save.settings.reducedMotion, dim: st.stage === 'result' ? 0.35 : 0, labels: true, slowmo: 0, exact: true, hideOrbits: true,
      bodies: [], traj: inFlight ? { n: sim.n, X: sim.X, Y: sim.Y } : null, upto: inFlight ? k : 0,
      preview: st.stage === 'ready' ? { tr: pvTr, kind: sim.outcome.success ? 'ok' : 'warn' } : null,
      probe, aim: null, zoneBody: null, goalRings: [], marks: [], notes: [],
      customBg: info => {
        const c = info.ctx, yGround = info.proj(0, 0)[1], xL = info.proj(rf.xMin, 0)[0], xR = info.proj(rf.xMax, 0)[0];
        const yTop = info.proj(0, rf.maxAlt)[1];
        const gr = c.createLinearGradient(0, yTop, 0, yGround);
        gr.addColorStop(0, 'rgba(10,25,60,.05)'); gr.addColorStop(0.6, 'rgba(35,90,165,.16)'); gr.addColorStop(1, 'rgba(95,185,255,.34)');
        c.fillStyle = gr; c.fillRect(xL, yTop, xR - xL, Math.max(4, yGround - yTop));
        // altitude rulers clipped horizontally to safe canvas
        for (const h of [120, 85, 50, 18, 6, 0]) {
          const yy = info.proj(0, h)[1]; if (yy < f.y - 4 || yy > yGround + 2) continue;
          c.strokeStyle = h === 0 ? 'rgba(245,210,140,.85)' : 'rgba(140,190,240,.2)'; c.lineWidth = h === 0 ? 1.8 : 1; c.setLineDash(h === 0 ? [] : [4, 7]);
          c.beginPath(); c.moveTo(Math.max(xL, f.x), yy); c.lineTo(Math.min(xR, f.r), yy); c.stroke(); c.setLineDash([]);
          haloText(c, h === 120 ? '120 km 再入界面' : h + ' km', f.x + 8, yy - 5, 'left', '11.5px ' + FONT, h === 0 ? '#ffe09c' : 'rgba(180,215,248,.85)');
        }
        // solid ground band (below yGround) so horizon is unmistakable
        c.fillStyle = '#2c241d'; c.fillRect(f.x - 30, yGround + 2, (f.r - f.x) + 60, info.H - yGround + 60);
        c.strokeStyle = '#8e7a5b'; c.lineWidth = 2; c.beginPath(); c.moveTo(f.x - 20, yGround); c.lineTo(f.r + 20, yGround); c.stroke();
        // target landing corridor on the ground + goal posts
        const a = info.proj(range[0], 0)[0], b = info.proj(range[1], 0)[0];
        c.fillStyle = 'rgba(245,200,110,.55)'; c.fillRect(a, yGround - 4, Math.max(4, b - a), 6);
        c.strokeStyle = '#f5c86e'; c.lineWidth = 2; c.strokeRect(a, yGround - 7, Math.max(4, b - a), 11);
        for (const gx of [a, b]) { c.beginPath(); c.moveTo(gx, yGround - 7); c.lineTo(gx, yGround - 34); c.stroke(); c.fillStyle = '#f5c86e'; c.beginPath(); c.moveTo(gx, yGround - 34); c.lineTo(gx + 10, yGround - 29); c.lineTo(gx, yGround - 24); c.fill(); }
        pillText(c, `指定回收走廊 ${range[0]}–${range[1]} km`, (a + b) / 2, yGround + 19, 'center', '600 12px ' + FONT, '#ffe39c', 'rgba(245,200,110,.6)');
      },
      customFg: info => {
        const c = info.ctx;
        // predicted landing marker on ready map (shows exactly where predicted touchdown is vs corridor)
        if (st.stage === 'ready') {
          const [lx, ly] = info.proj(sim.landX, 0), okL = sim.landX >= range[0] && sim.landX <= range[1];
          c.save(); c.strokeStyle = okL ? '#7ef0b2' : '#ff8fa0'; c.lineWidth = 2; c.beginPath(); c.arc(lx, ly - 6, 9, 0, Math.PI * 2); c.stroke();
          c.beginPath(); c.moveTo(lx, ly - 26); c.lineTo(lx, ly - 1); c.stroke(); c.setLineDash([3, 3]); c.beginPath(); c.moveTo(lx, ly); c.lineTo(lx, ly - 34); c.stroke(); c.setLineDash([]); c.restore();
          const px = clamp(lx, f.x + 72, f.r - 72);
          pillText(c, `预计落点 ${Math.round(sim.landX)} km ${okL ? '✓' : '✗'}`, px, ly - 42, 'center', '600 12px ' + FONT, okL ? '#8ff5c0' : '#ffb3c0', okL ? 'rgba(80,230,150,.6)' : 'rgba(255,110,130,.6)');
        }
        // plasma glow around capsule during entry
        if (inFlight && probe.y < 100 && probe.y > 4) {
          const spd = Math.hypot(probe.vx, probe.vy), heat = Math.min(1, Math.max(0, (spd - 2.5) / 9));
          if (heat > 0.08) {
            const [sx, sy] = info.proj(probe.x, probe.y), rr = 22 + heat * 40, g = c.createRadialGradient(sx, sy, 3, sx, sy, rr);
            g.addColorStop(0, `rgba(255,245,200,${0.62 * heat})`); g.addColorStop(0.38, `rgba(255,115,45,${0.5 * heat})`); g.addColorStop(1, 'rgba(255,50,20,0)');
            c.fillStyle = g; c.beginPath(); c.arc(sx, sy, rr, 0, Math.PI * 2); c.fill();
            // capsule silhouette inside fireball
            drawCapsule(c, sx, sy, Math.atan2(-probe.vy * s.cam.tilt, probe.vx), heat);
          }
        }
        // parachutes (clean canopy ribs & shrouds)
        const ch = inFlight ? sim.CHUTE[k] : 0;
        if (ch > 0 && probe.y > 0.3) {
          const [sx, sy] = info.proj(probe.x, probe.y), R0 = ch === 2 ? 26 : 14, cord = ch === 2 ? 28 : 16;
          c.save(); c.strokeStyle = 'rgba(245,235,215,.85)'; c.lineWidth = 1;
          for (const dx of [-R0, -R0 * 0.5, 0, R0 * 0.5, R0]) { c.beginPath(); c.moveTo(sx, sy - 4); c.lineTo(sx + dx, sy - cord - 5); c.stroke(); }
          const grad = c.createLinearGradient(sx - R0, sy - cord, sx + R0, sy - cord);
          grad.addColorStop(0, ch === 2 ? '#d8452e' : '#e0a840'); grad.addColorStop(0.5, ch === 2 ? '#ff7b5c' : '#ffe08a'); grad.addColorStop(1, ch === 2 ? '#d8452e' : '#e0a840');
          c.fillStyle = grad; c.beginPath(); c.arc(sx, sy - cord - 5, R0, Math.PI, 0); c.closePath(); c.fill();
          c.strokeStyle = 'rgba(255,245,225,.7)'; c.lineWidth = 1.2; c.stroke();
          c.restore();
        }
      },
    };
    r.frame(view, dt || 0.016);
  }

  function update(dt) {
    if (!active()) return false;
    const s = S();
    if (st.stage === 'plan') planCameraKeep();
    else if (st.stage === 'ready') reentryCamera(false);
    else if (st.stage === 'transfer') stepTransfer(dt);
    else if (st.stage === 'sep') stepSep(dt);
    else if (st.stage === 'reentry') { stepReentry(dt); reentryCamera(false); }
    const c = s.cam, t = s.camT, k = Math.min(1, dt * 4);
    if (!st.panelKind && st.stage !== 'sep') { c.x += (t.x - c.x) * k; c.y += (t.y - c.y) * k; c.zoom *= Math.pow(t.zoom / c.zoom, k); c.tilt += (t.tilt - c.tilt) * k; c.rot = 0; }
    render(dt);
    return true;
  }
  function planCameraKeep() { solarCamera(); }

  return {
    open, leave, active, briefDone, update, key, down: () => false, move: () => false, up: () => false, retry, state, applyExample, launch, skip, pause: pauseToggle, alt,
    cmd, input, hintClose: () => {}, step: () => {}, slide: () => {}, knob: () => null, probeScreen: () => null,
  };
}

module.exports = { createReturn };
