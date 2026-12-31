'use strict';
/* Flow & presentation for Z02 玄女 · 采石 (model 'sample').
 * Deterministic plan -> playback, identical to relayFlow's philosophy. Three real sampling
 * modes + lift-off control, touch drag vector on canvas (relative to press point so a finger
 * never jumps the vector), multi-touch safe, and a custom-drawn rotating asteroid. */
const SAMP = require('../core/sample.js');
const saveMod = require('./save.js');
const { drawChinaPoster } = require('./chinaPoster.js');
const { playFrame, haloText, pillText } = require('./chinaFrame.js');
const { nextInTrack } = require('./levels.js');
const CAL = require('./chinaCalibration.json');
const { MODES } = SAMP;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const FONT = '"PingFang SC","Microsoft YaHei",system-ui,sans-serif';
const REASON_TEXT = {
  lift_reentry: '复飞推力不足以逃脱微重力，又被拉回星面',
  no_safe_liftoff: '取样后未能在时限内安全脱离',
  hard_impact: '下降太快，采样头/结构受损',
  boulder_impact: '连续撞上星面石块，舱体受损',
  timeout: '未能在时限内找到接触与复飞窗口',
  lost_far: '推力方向偏离，探测器飘出了伴飞空域',
};

function createSample(g) {
  let st = null;
  const S = () => g.S(), ui = () => g.ui(), R = () => g.R(), sfx = () => g.sfx();
  const active = () => !!(st && S().level && S().level.model === 'sample' && S().screen !== 'title' && S().screen !== 'map');

  function fresh(level) {
    const cfg = level.sample || {}, rf = CAL.z02.touch;
    return {
      level, cfg, mode: 'touch', vx: rf.vx + 3, vy: rf.vy - 3, lift: cfg.liftStart || rf.lift,
      phase: 'plan', playing: false, sim: null, previewTr: null, exitPts: [], drag: null,
      playT: 0, evFired: 0, slowmo: 0, dispT: 0, panel: false,
      lastRep: null,
    };
  }

  function leave() {
    st = null;
    if (ui()) {
      ui().chinaShow(false); ui().chinaPanelShow(false); ui().hideToast();
      ui().el.btnLaunch.textContent = '发射 ▶';
      ui().el.btnAimReset.textContent = '↺ 重置瞄准';
      document.body.classList.remove('china-sample');
    }
  }

  function open(level) {
    leave();
    st = fresh(level);
    const s = S();
    s.level = level; s.corr = []; s.preview = null; s.traj = null; s.playIdx = 0; s.modal = null; s.drag = null;
    document.body.classList.add('china-sample');
    ui().inLevel(true); ui().mission(level);
    ui().el.btnAimReset.style.display = '';
    ui().el.btnAimReset.textContent = '↺ 重置方案';
    resetResultUI();
    refreshSim();
    if (!s.save.seenBrief.includes(level.id) && !g.qs.has('nobrief')) {
      ui().brief(level, true); g.setScreen('brief'); ui().mode(null); ui().chinaShow(false);
      ui().el.btnBriefGo.textContent = '开始规划';
    } else toPlan(true);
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

  function refreshSim() {
    if (!st) return;
    const tr = SAMP.simulateSample(st.level.sample, { vx: st.vx, vy: st.vy, lift: st.lift, mode: st.mode });
    st.sim = tr;
    // approach segment for generic preview line (up to contact or end)
    const cut = tr.contact ? tr.contact.t : tr.outcome ? tr.outcome.t : 0;
    let n = 0; for (let i = 0; i < tr.n; i++) { n++; if (i * tr.dt > cut) break; }
    n = Math.max(2, Math.min(tr.n, n));
    st.previewTr = { n, X: tr.X.slice(0, n), Y: tr.Y.slice(0, n) };
    // Short, legible lift-off preview arc starting exactly at release (not a stray line to infinity)
    st.exitPts = [];
    if (tr.release) {
      const ri = Math.max(0, Math.min(tr.n - 1, Math.round(tr.release.t / tr.dt)));
      for (let i = ri, k = 0; i < tr.n && k < 80; i += 2, k++) {
        const px = tr.X[i], py = tr.Y[i], rr = Math.hypot(px, py);
        st.exitPts.push([px, py]);
        if (rr > 146) break;
      }
      if (st.exitPts.length) {
        const last = st.exitPts[st.exitPts.length - 1], prev = st.exitPts[Math.max(0, st.exitPts.length - 3)];
        st.exitAng = Math.atan2(last[1] - prev[1], last[0] - prev[0]);
      }
    }
    updateHud();
  }

  function planText() {
    const tr = st.sim, M = MODES[st.mode];
    if (!tr || !tr.ok) return { text: `等效燃料超出预算（${(tr.fuelCms.total || 0).toFixed(0)} / ${tr.fuelBudget} cm/s）· 减小初速或复飞推力`, kind: 'bad' };
    const o = tr.outcome;
    if (tr.contact) {
      const c = tr.contact, head = `接触 ${c.approach.toFixed(1)} cm/s · 横向差 ${Math.abs(c.slip).toFixed(1)} cm/s`;
      if (o.success) return { text: `${head} · ✓ 可完成${M.short}并复飞（品质 ${tr.quality}）`, kind: 'ok' };
      const why = REASON_TEXT[o.reason] || (o.type === 'crash' ? '触地过重受损' : '未完成安全脱离');
      return { text: `${head} · ✗ ${why}`, kind: o.type === 'crash' ? 'bad' : 'warn' };
    }
    if (tr.bounces > 0) return { text: `已在星面弹离 ${tr.bounces} 次仍未入采样窗 · 减小撞击力或对准金色采样斑`, kind: 'warn' };
    return { text: `${o && o.type === 'lost' ? '偏离伴飞区' : '未与采样窗匹配'} · 调整拖拽方向让亮线落到金色扇弧`, kind: 'warn' };
  }

  function updateHud() {
    if (!st || !ui()) return;
    ui().chinaShow(true);
    const M = MODES[st.mode], tr = st.sim;
    const fuelTxt = tr.fuelCms ? `${tr.fuelCms.total.toFixed(1)} / ${tr.fuelBudget} cm/s` : '—';
    ui().chinaHtml(`<div class="cn-modes">${['touch', 'hover', 'anchor'].map(m => `<button class="cn-mode${st.mode === m ? ' on' : ''}" data-cn-cmd="mode" data-cn-val="${m}" id="cnM_${m}" title="${MODES[m].desc}"><b>${MODES[m].short}</b><small>${m === 'touch' ? '省燃料' : m === 'hover' ? '容错大' : '高品质'}</small></button>`).join('')}</div>
      <div class="cn-bar"><span class="lbl">复飞推力</span><input type="range" id="cnLiftRange" data-cn-input="lift" min="${st.cfg.liftMin || 20}" max="${st.cfg.liftMax || 70}" step="1" value="${st.lift}"><output id="cnLiftOut">${st.lift} cm/s</output></div>
      <div class="cn-fine"><span id="cnVecLabel">初速 ${Math.hypot(st.vx, st.vy).toFixed(1)} cm/s</span><span class="cn-steps"><button data-cn-cmd="rot" data-cn-val="-3" aria-label="逆时针转初速">↶</button><button data-cn-cmd="rot" data-cn-val="3" aria-label="顺时针转初速">↷</button><button data-cn-cmd="mag" data-cn-val="-1" aria-label="减小初速">−</button><button data-cn-cmd="mag" data-cn-val="1" aria-label="增大初速">＋</button></span></div>`,
      'sample:plan');
    // classes & dynamic labels (without replacing DOM)
    for (const m of ['touch', 'hover', 'anchor']) { const b = document.getElementById('cnM_' + m); if (b) b.classList.toggle('on', m === st.mode); }
    const lo = document.getElementById('cnLiftOut'), lr = document.getElementById('cnLiftRange'), vl = document.getElementById('cnVecLabel');
    if (lo) lo.textContent = st.lift + ' cm/s'; if (lr && Math.abs(+lr.value - st.lift) > 0.01) lr.value = st.lift;
    if (vl) vl.textContent = `初速 ${Math.hypot(st.vx, st.vy).toFixed(1)} cm/s · 预算 ${fuelTxt}`;
    if (st.phase === 'plan') {
      const pt = planText(); ui().status(pt.text, pt.kind, pt.kind === 'ok');
      ui().hint(`<b>画布拖动</b>设定初速方向与大小（青色箭头） · 当前方案：<b>${M.name}</b><br>${M.desc}`);
      ui().readout(`<div class="big">${st.lift}<small>cm/s 复飞</small></div><div class="row"><span>采样方案</span><b>${M.short}</b></div><div class="row"><span>等效燃料</span><b>${fuelTxt}</b></div>`);
    }
  }

  function toPlan(reset) {
    const s = S();
    st.phase = 'plan'; st.playing = false; st.playT = 0; st.drag = null; st.tr = null;
    if (reset) { const rf = CAL.z02[st.mode]; st.vx = rf.vx + 3; st.vy = rf.vy - 3; st.lift = st.cfg.liftStart || rf.lift; }
    s.traj = null; s.preview = null;
    refreshSim();
    planCamera(s.camT); Object.assign(s.cam, s.camT); s.camSnap = true;
    ui().chinaPanelShow(false); ui().mode('aim');
    g.setScreen('aim'); updateHud();
  }

  function planCamera(cam) {
    const r = R(), f = playFrame(ui(), r), W = r.width, H = r.height;
    const zoom = clamp(Math.min(f.w / 208, f.h / 184), 1.1, 4.8);
    const cx = 0, cy = 23;
    cam.x = cx - (f.cx - W / 2) / zoom; cam.y = cy + (f.cy - H / 2) / zoom; cam.zoom = zoom; cam.tilt = 1; cam.rot = 0;
  }

  function launch() {
    if (!st) return false;
    if (st.phase !== 'plan') return false;
    const tr = SAMP.simulateSample(st.level.sample, { vx: st.vx, vy: st.vy, lift: st.lift, mode: st.mode });
    if (!tr.ok) { ui().toast('等效燃料超出预算：减小初速矢量长度或复飞推力（上限 105 cm/s）', 'warn', 3600); sfx().play('lose'); return false; }
    st.tr = tr; st.phase = 'flight'; st.playing = true; st.playT = 0; st.evFired = 0; st.slowmo = 0;
    st.rep = null;
    const s = S(); s.traj = null; s.preview = null; s.camSnap = false;
    ui().chinaShow(false); ui().chinaPanelShow(false); ui().hideToast();
    g.setScreen('flight'); ui().mode('flight');
    sfx().play('launch');
    return true;
  }

  function pauseToggle() {
    if (!st || st.phase !== 'flight') return false;
    st.playing = !st.playing; sfx().play('tick'); return true;
  }
  function skip() {
    if (!st || st.phase !== 'flight') return false;
    // jump to the next event, never past verdict
    const evs = st.tr.events.filter(e => e.t > st.playT + 2 && e.type !== 'outcome');
    if (evs.length) { st.playT = evs[0].t - 0.5; }
    else st.playT = st.tr.outcome.t;
    while (st.evFired < st.tr.events.length && st.tr.events[st.evFired].t <= st.playT) st.evFired++;
    if (st.playT >= st.tr.outcome.t - 1e-6) finishFlight();
    return true;
  }

  function fireEvents(upToT) {
    const tr = st.tr;
    while (st.evFired < tr.events.length && tr.events[st.evFired].t <= upToT) {
      const e = tr.events[st.evFired++];
      if (e.type === 'contact' || e.type === 'hover') {
        sfx().play('capture'); R().flash([255, 224, 140], 0.18); R().burst(e.x, e.y, [255, 220, 130], 36, 1.1);
        R().popup(e.x, e.y, e.type === 'hover' ? '机械臂展开 · 开始取样' : '轻触取样 · 毛刷与气吹', [255, 224, 150]);
      } else if (e.type === 'release') {
        sfx().play('burn'); R().shake(4); R().burst(e.x, e.y, [255, 200, 120], 30, 0.7); R().popup(e.x, e.y, `复飞点火 ${e.lift} cm/s`, [255, 214, 140]);
      } else if (e.type === 'bounce') {
        sfx().play('lose'); R().burst(e.x, e.y, [255, 150, 120], 20, 0.7);
        R().popup(e.x, e.y, `弹离！${e.reason === 'boulder' ? '落在采样斑外' : e.reason === 'slip' ? '横向擦滑' : '冲击偏猛'}`, [255, 160, 130]);
      } else if (e.type === 'hoverMiss') {
        R().popup(e.x, e.y, '错过悬停窗口', [255, 190, 110]);
      } else if (e.type === 'outcome') {
        if (e.success) { sfx().play('win'); R().flash([120, 255, 180], 0.25); } else sfx().play('lose');
      }
    }
  }

  function sampleAtT(t) {
    const tr = st.tr, k = clamp(t / tr.dt, 0, tr.n - 1), i0 = Math.floor(k), i1 = Math.min(tr.n - 1, i0 + 1), f = k - i0;
    return { x: tr.X[i0] + (tr.X[i1] - tr.X[i0]) * f, y: tr.Y[i0] + (tr.Y[i1] - tr.Y[i0]) * f, vx: tr.VX[i0] + (tr.VX[i1] - tr.VX[i0]) * f, vy: tr.VY[i0] + (tr.VY[i1] - tr.VY[i0]) * f, ph: tr.PH[f < 0.5 ? i0 : i1] };
  }

  function stepPlayback(dt) {
    if (!st || st.phase !== 'flight') return;
    const tr = st.tr, dur = tr.outcome.t;
    if (st.playing) {
      const nearDwell = st.sim.contact && st.playT > st.sim.contact.t - 10 && st.playT < st.sim.contact.t + (tr.release ? tr.release.t - tr.contact.t : 30) + 8;
      st.slowmo += ((nearDwell ? 1 : 0) - st.slowmo) * Math.min(1, dt * 5);
      const baseRate = dur / 12.5, rate = baseRate * (1 - 0.68 * st.slowmo);
      st.playT = Math.min(dur, st.playT + dt * rate);
      fireEvents(st.playT);
      if (st.playT >= dur - 1e-6) { finishFlight(); return; }
    }
    const p = sampleAtT(st.playT), s = S();
    s.camT.x += ((p.x * 0.18) - s.camT.x) * 0.06; s.camT.y += ((28 + p.y * 0.12) - s.camT.y) * 0.06;
    const minutes = Math.floor(st.playT / 60), sec = Math.floor(st.playT % 60);
    const inDwell = p.ph === 1, tInfo = st.sim.contact && st.playT < st.sim.contact.t ? `距预计接触 ${Math.max(0, Math.round(st.sim.contact.t - st.playT))} 秒` : inDwell ? '正在采集样品 · 与星面同步转动' : st.playT < st.sim.contact?.t ? '接近中' : st.playT < (tr.release ? tr.release.t : 1e9) ? '作业完成 · 准备复飞' : '复飞离表中';
    ui().status(inDwell ? '● 采样作业中 · 毛刷/气吹与自转同步' : tInfo, inDwell ? 'ok' : st.playing ? '' : 'warn', inDwell);
    ui().readout(`<div class="big">${(Math.hypot(p.vx, p.vy) * 100).toFixed(1)}<small>cm/s 速度</small></div><div class="row"><span>任务时间</span><b>${minutes} 分 ${sec} 秒</b></div><div class="row"><span>阶段</span><b>${inDwell ? '采样作业' : st.playT < (st.sim.contact ? st.sim.contact.t : 0) ? '接近' : st.playT < (tr.release ? tr.release.t : 0) ? '封样' : '复飞'}</b></div>`);
  }

  function finishFlight() {
    if (!st || st.phase === 'result') return;
    st.phase = 'result'; st.playing = false;
    const tr = st.tr, level = st.level, s = S(), ok = !!(tr && tr.outcome && tr.outcome.success), stars = ok ? SAMP.sampleStars(tr) : 0;
    saveMod.record(s.save, level.id, { success: ok, stars, fuelUsed: 0 });
    const cv = s.save.china, feats = [];
    if (ok) {
      feats.push('gather');
      if (!s.save.cards.includes(level.id)) s.save.cards.push(level.id);
      if (st.mode === 'anchor' && tr.quality >= 88) feats.push('anchor_best');
      const prev = cv.records[level.id];
      if (!prev || tr.quality > prev.quality) cv.records[level.id] = { quality: tr.quality, mode: st.mode, stars, badge: MODES[st.mode].short + '入舱' };
      cv.best[level.id] = { vx: st.vx, vy: st.vy, lift: st.lift, mode: st.mode, quality: tr.quality };
    }
    for (const f of feats) if (!cv.feats.includes(f)) cv.feats.push(f);
    g.persist();

    const nx = nextInTrack(level);
    const c = tr.contact, stats = [
      ['采样方案', MODES[st.mode].name], ['样本品质', ok ? `${tr.quality} / 100` : '未入舱'],
      ['接触速度', c ? `${c.approach.toFixed(1)} cm/s` : '未接触'], ['横向速度差', c ? `${Math.abs(c.slip).toFixed(1)} cm/s` : '—'],
      ['复飞推力', `${st.lift} cm/s`], ['等效燃料', `${tr.fuelCms.total.toFixed(1)} / ${tr.fuelBudget} cm/s`],
      ['星面弹离', `${tr.bounces} 次`], ['任务耗时', `${Math.floor(tr.outcome.t / 60)} 分 ${Math.round(tr.outcome.t % 60)} 秒`],
    ];
    const title = ok ? (st.mode === 'anchor' ? '五色封藏 · 锚定采石成功' : '玄女采石 · 样品入舱') : failureTitle(tr);
    const lines = [];
    if (ok) {
      lines.push(st.level.winText);
      lines.push(st.mode === 'touch' ? '激励触碰方案干净利落；想把样本品质推满，可以挑战锚固附着。' : st.mode === 'hover' ? '悬停方案避开了直接接触的风险；锚固附着能拿到更高样本品质。' : '贴星采样品质极高，主探测器已带着五色石脱离星面。');
    } else {
      lines.push(REASON_TEXT[tr.outcome.reason] || (tr.outcome.type === 'crash' ? '触地冲击过大' : '未完成本次采样'));
      if (tr.contact && tr.outcome.type !== 'crash') lines.push('取样过程本身已经完成，问题出在最后的复飞推力——试着把底部「复飞推力」滑块调大一点。');
      else lines.push('调法：拖动画面改变初速箭头，让落点更靠近金色扇弧、并让横向差更接近 0；也可换容错更大的「悬停」方案。');
    }
    const poster = ok ? buildPoster(tr, level) : null;
    const self = this;
    ui().result({
      title, success: ok, stars, sandbox: false, relay: false, chinaCard: true, chinaPoster: ok, posterSave: ok,
      posterName: `山海问天-${level.myth}-${ok ? '采石入舱' : '试航'}.png`,
      text: lines.join('\n'), stats, fact: ok ? level.fact : null, hasNext: ok && !!nx,
      retryLabel: ok ? '再采一次' : '回到参数微调', alt: ok ? `换方案：挑战${MODES[nextMode(st.mode)].short}` : '一键换稳妥「悬停」方案',
      achievements: [], achievementsNew: [],
      postcard: poster ? { caption: `天问二号 · 玄女采石 · 样本品质 ${tr.quality}（${MODES[st.mode].name}）`, draw: cv => drawChinaPoster(cv, poster) } : null,
    });
    // achievements display expects HTML-ish objects with name/text in hud: override cleanly below if needed
    if (feats.length) { elAchievements(feats); }
    ui().hideToast(); ui().chinaShow(false); ui().chinaPanelShow(false);
    g.setScreen('result'); ui().mode(null); ui().chinaShow(false);
  }
  function elAchievements(feats) {
    const map = { gather: ['五色入舱', '在微重力星面完成一次有效采样并安全复飞'], anchor_best: ['玄女妙手', '使用锚固附着方案取得 88 以上样本品质'] };
    const box = ui().el.resAch; box.style.display = 'block';
    box.innerHTML = feats.map(f => `<div><b>山海印记 · ${map[f][0]}</b><br>${map[f][1]}</div>`).join('');
  }
  function failureTitle(tr) {
    const o = tr.outcome;
    if (o.type === 'crash') return o.reason === 'boulder_impact' ? '误落碎石坡 · 舱体受损' : '冲击过猛 · 取样失败';
    if (o.reason === 'lift_reentry' || o.reason === 'no_safe_liftoff') return '取样虽成 · 复飞未脱';
    return o.type === 'lost' ? '偏离伴飞空域' : '与自转相位擦肩而过';
  }
  function nextMode(m) { return m === 'touch' ? 'hover' : m === 'hover' ? 'anchor' : 'touch'; }

  function buildPoster(tr, level) {
    const bx = tr.X.map((x, i) => [x, tr.Y[i]]), S = SAMP.specOf(level.sample);
    return {
      title: level.name, subtitle: `天问二号 · ${MODES[st.mode].name}采样`, seal: st.mode === 'anchor' ? '五色' : '采石',
      lines: [`样本品质  ${tr.quality} / 100`, `接触速度  ${tr.contact ? tr.contact.approach.toFixed(1) : '—'} cm/s`, `复飞推力  ${st.lift} cm/s`],
      caption: '原型：2026-12-05 天问二号触地采样并复飞 · 图为游戏轨迹',
      drawScene(c, x, y, w, h) {
        const cx = x + w * 0.5, cy = y + h * 0.54, sc = Math.min(w, h) / 210;
        c.fillStyle = 'rgba(120,220,255,.5)'; c.setLineDash([4, 6]); c.beginPath(); c.arc(cx, cy, (S.R0 + 30) * sc, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
        // asteroid body
        c.beginPath(); for (let i = 0; i <= 60; i++) { const a = i / 60 * Math.PI * 2, r = SAMP.surfR(a, S) * sc, px = cx + Math.cos(a) * r, py = cy - Math.sin(a) * r; if (!i) c.moveTo(px, py); else c.lineTo(px, py); }
        c.closePath(); const g = c.createRadialGradient(cx - 14, cy - 16, 5, cx, cy, S.R0 * sc * 1.2); g.addColorStop(0, '#9b8d7a'); g.addColorStop(1, '#3d342d'); c.fillStyle = g; c.fill();
        // patch ring arc
        // Patch arc at contact instant: body-local angle phi plus rotation omega*t, mapped via y-flip
        const M = MODES[st.mode], half = M.patchHalf * (M.hoverSpread || 1), tc = tr.contact ? tr.contact.t : 0;
        const rr = (S.R0 + (st.mode === 'hover' ? S.hoverAlt : 0)) * sc;
        c.strokeStyle = '#f5c86e'; c.lineWidth = 5; c.lineCap = 'round'; c.beginPath();
        for (let k = 0; k <= 24; k++) {
          const wb = S.patchAngle - half + (2 * half * k / 24) + S.omega * tc;
          const px = cx + rr * Math.cos(wb), py = cy - rr * Math.sin(wb);
          if (!k) c.moveTo(px, py); else c.lineTo(px, py);
        }
        c.stroke();
        if (bx.length > 1) { c.strokeStyle = '#8ff0d2'; c.lineWidth = 2.4; c.beginPath(); bx.forEach(([px, py], i) => { const X = cx + px * sc, Y = cy - py * sc; if (!i) c.moveTo(X, Y); else c.lineTo(X, Y); }); c.stroke(); }
        if (tr.contact) { c.fillStyle = '#fff0b8'; c.beginPath(); c.arc(cx + tr.contact.x * sc, cy - tr.contact.y * sc, 5, 0, Math.PI * 2); c.fill(); }
      },
    };
  }

  // ---------------------------------------------------------------- input
  function down(e) {
    if (!active() || st.phase !== 'plan' || st.drag) return false;
    st.drag = { id: e.pointerId, ox: e.clientX, oy: e.clientY, vx0: st.vx, vy0: st.vy };
    st.dragBackup = [st.vx, st.vy];
    return true;
  }
  function move(e) {
    if (!st || !st.drag || st.drag.id !== e.pointerId || st.phase !== 'plan') return false;
    const dx = (e.clientX - st.drag.ox) / 2.2, dy = -(e.clientY - st.drag.oy) / 2.2;
    let vx = st.drag.vx0 + dx, vy = st.drag.vy0 + dy; const m = Math.hypot(vx, vy), cap = 46;
    if (m > cap) { vx = vx / m * cap; vy = vy / m * cap; }
    st.vx = Math.round(vx * 10) / 10; st.vy = Math.round(vy * 10) / 10; refreshSim();
    return true;
  }
  function up(e, drop) {
    if (!st || !st.drag || (e && st.drag.id !== e.pointerId)) return false;
    st.drag = null;
    if (drop && st.dragBackup) { st.vx = st.dragBackup[0]; st.vy = st.dragBackup[1]; refreshSim(); }
    st.dragBackup = null;
    return true;
  }
  function cmd(c, val) {
    if (!st || st.phase !== 'plan') return;
    if (c === 'mode' && MODES[val]) { st.mode = val; const rf = CAL.z02[st.mode]; st.vx = rf.vx + 3; st.vy = rf.vy - 3; sfx().play('click'); refreshSim(); }
    else if (c === 'rot') { const d = +val * Math.PI / 180, m = Math.hypot(st.vx, st.vy); const a = Math.atan2(st.vy, st.vx) + d; st.vx = +(m * Math.cos(a)).toFixed(1); st.vy = +(m * Math.sin(a)).toFixed(1); refreshSim(); }
    else if (c === 'mag') { const m = Math.max(0, Math.min(46, Math.hypot(st.vx, st.vy) + +val)), a = Math.atan2(st.vy, st.vx); st.vx = +(m * Math.cos(a)).toFixed(1); st.vy = +(m * Math.sin(a)).toFixed(1); refreshSim(); }
  }
  function input(k, v) {
    if (!st || st.phase !== 'plan') return;
    if (k === 'lift' && Number.isFinite(v)) { st.lift = Math.round(clamp(v, st.cfg.liftMin || 20, st.cfg.liftMax || 70)); refreshSim(); }
  }
  function retry() {
    if (!st) return false;
    if (st.phase === 'flight') { toPlan(false); return true; }
    if (st.phase === 'result') { toPlan(false); return true; }
    toPlan(true); return true;
  }
  function alt() {
    if (!st) return;
    if (st.phase === 'result' && st.tr && st.tr.outcome.success) { st.mode = nextMode(st.mode); const rf = CAL.z02[st.mode]; st.vx = rf.vx; st.vy = rf.vy; st.lift = rf.lift; }
    else if (st.phase === 'result') { st.mode = 'hover'; const rf = CAL.z02.hover; st.vx = rf.vx; st.vy = rf.vy; st.lift = rf.lift; }
    toPlan(false);
  }
  function applyExample(ex) {
    if (!st || st.phase !== 'plan') return false;
    let p = ex;
    if (!ex || ex.useCurrentMode) p = CAL.z02[st.mode];
    if (!p || !Number.isFinite(+p.vx)) return false;
    if (p.mode && MODES[p.mode]) st.mode = p.mode;
    st.vx = +p.vx; st.vy = +p.vy; st.lift = +p.lift; refreshSim(); return true;
  }
  function key(e) {
    if (!st) return false;
    if (st.phase === 'plan') {
      if (e.key === '1') { cmd('mode', 'touch'); return true; } if (e.key === '2') { cmd('mode', 'hover'); return true; } if (e.key === '3') { cmd('mode', 'anchor'); return true; }
      if (e.key === 'ArrowLeft') { cmd('rot', -3); e.preventDefault(); return true; } if (e.key === 'ArrowRight') { cmd('rot', 3); e.preventDefault(); return true; }
      if (e.key === 'ArrowUp') { cmd('mag', 1); e.preventDefault(); return true; } if (e.key === 'ArrowDown') { cmd('mag', -1); e.preventDefault(); return true; }
      if (e.key === 'Enter') { launch(); return true; }
      if (e.key === 'r' || e.key === 'R') { retry(); return true; }
    } else if (st.phase === 'flight') {
      if (e.key === ' ') { e.preventDefault(); pauseToggle(); return true; }
      if (e.key === 's' || e.key === 'S') { skip(); return true; }
      if (e.key === 'r' || e.key === 'R') { retry(); return true; }
    }
    return false;
  }
  function state() {
    if (!st) return null;
    const src = st.phase === 'plan' ? st.sim : (st.tr || st.sim);
    return { phase: st.phase, mode: st.mode, vx: st.vx, vy: st.vy, lift: st.lift, playing: st.playing, decision: false,
      playT: st.playT, outcome: src ? src.outcome : null, quality: src ? src.quality : 0,
      fuelTotal: src && src.fuelCms ? src.fuelCms.total : null, contact: src ? src.contact : null, panel: false };
  }

  // ---------------------------------------------------------------- visuals
  function drawBodyArt(ctx, W, H, proj, dispT, showGhost) {
    const spec = SAMP.specOf(st.level.sample), rot = spec.omega * dispT, camZ = S().cam.zoom, f = playFrame(ui(), R());
    const N = 96, pts = [];
    for (let k = 0; k <= N; k++) { const a = k / N * Math.PI * 2, phi = a - rot, r = SAMP.surfR(phi, spec), p = proj(r * Math.cos(a), r * Math.sin(a)); pts.push(p); }
    ctx.save();
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath();
    const c0 = proj(0, 0), gr = ctx.createRadialGradient(c0[0] - spec.R0 * camZ * 0.45, c0[1] - spec.R0 * camZ * 0.5, 8, c0[0], c0[1], spec.R0 * camZ * 1.25);
    gr.addColorStop(0, '#b8a992'); gr.addColorStop(0.55, '#7e6f5e'); gr.addColorStop(0.88, '#4a3f35'); gr.addColorStop(1, '#2c251f');
    ctx.fillStyle = gr; ctx.fill();
    ctx.strokeStyle = 'rgba(240,222,192,.65)'; ctx.lineWidth = 1.8; ctx.stroke();
    // clip inside body to draw rock facets and craters
    ctx.clip();
    // subtle boulder facets (fixed in body frame)
    const facets = [[0.6, 0.62, 16], [1.9, 0.72, 13], [2.8, 0.48, 18], [4.3, 0.68, 15], [5.4, 0.52, 12], [0.9, 0.25, 14], [3.4, 0.78, 11]];
    for (const [ph, rr, rad] of facets) {
      const a = ph + rot, r = spec.R0 * rr, p = proj(r * Math.cos(a), r * Math.sin(a));
      ctx.beginPath();
      for (let j = 0; j < 5; j++) { const ja = j * 1.256 + ph, jr = rad * camZ * (0.75 + 0.25 * Math.sin(j * 3.1 + ph)), px = p[0] + Math.cos(ja) * jr, py = p[1] + Math.sin(ja) * jr; if (!j) ctx.moveTo(px, py); else ctx.lineTo(px, py); }
      ctx.closePath(); ctx.fillStyle = 'rgba(52,42,33,.13)'; ctx.fill();
    }
    // craters with lit rim + shadow floor (light from upper-left)
    const craters = [[0.35, 0.55, 8], [1.45, 0.72, 6], [2.65, 0.42, 9.5], [3.55, 0.66, 5.5], [4.6, 0.6, 7.5], [5.55, 0.74, 6.5], [2.0, 0.2, 5]];
    for (const [ph, rr, sz] of craters) {
      const a = ph + rot, r = spec.R0 * rr, p = proj(r * Math.cos(a), r * Math.sin(a)), cr = sz * camZ * 0.72;
      ctx.beginPath(); ctx.ellipse(p[0], p[1], cr, cr * 0.78, 0.2, 0, Math.PI * 2); ctx.fillStyle = 'rgba(42,33,26,.42)'; ctx.fill();
      ctx.beginPath(); ctx.ellipse(p[0] - cr * 0.18, p[1] - cr * 0.18, cr * 0.92, cr * 0.72, 0.2, Math.PI * 0.85, Math.PI * 1.95); ctx.strokeStyle = 'rgba(232,214,185,.35)'; ctx.lineWidth = 2; ctx.stroke();
    }
    ctx.restore();
    // 30 m reference ring
    const pc = proj(0, 0), R30 = (spec.R0 + 30) * camZ;
    ctx.save(); ctx.strokeStyle = 'rgba(116,235,255,.24)'; ctx.lineWidth = 1; ctx.setLineDash([4, 7]); ctx.beginPath(); ctx.arc(pc[0], pc[1], R30, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    const r30x = pc[0] + R30 * 0.66, r30y = pc[1] - R30 * 0.74;
    haloText(ctx, '30 m 参考高度', clamp(r30x, f.x + 4, f.r - 92), clamp(r30y, f.y + 14, f.b - 8), 'left', '11px ' + FONT, 'rgba(155,222,248,.88)');
    ctx.restore();
    // hover ring for hover mode
    if (st.mode === 'hover') {
      ctx.save(); ctx.strokeStyle = 'rgba(255,214,130,.6)'; ctx.lineWidth = 2; ctx.setLineDash([7, 6]); ctx.beginPath();
      for (let k = 0; k <= 64; k++) { const a = k / 64 * Math.PI * 2, r = SAMP.surfR(a - rot, spec) + spec.hoverAlt, p = proj(r * Math.cos(a), r * Math.sin(a)); if (!k) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }
      ctx.stroke(); ctx.setLineDash([]); ctx.restore();
    }
    // golden rotating sample patch (thick arc along true local surface radius)
    const M = MODES[st.mode], half = M.patchHalf * (M.hoverSpread || 1), pAng = spec.patchAngle + rot;
    ctx.save(); ctx.lineCap = 'round';
    for (const pass of [[13, 'rgba(245,200,110,.22)'], [6, '#f5c86e'], [2, '#fff3c8']]) {
      ctx.lineWidth = pass[0]; ctx.strokeStyle = pass[1]; ctx.beginPath();
      for (let k = 0; k <= 24; k++) { const phi = spec.patchAngle - half + (2 * half * k / 24), a = phi + rot, r = SAMP.surfR(phi, spec) + (st.mode === 'hover' ? spec.hoverAlt : 0.4), p = proj(r * Math.cos(a), r * Math.sin(a)); if (!k) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }
      ctx.stroke();
    }
    const lp = proj((spec.R0 + 25) * Math.cos(pAng), (spec.R0 + 25) * Math.sin(pAng));
    ctx.restore();
    haloText(ctx, '采样斑（随自转）', clamp(lp[0], f.x + 60, f.r - 60), clamp(lp[1], f.y + 20, f.b - 10), 'center', '600 13px ' + FONT, '#ffe39c');
    void showGhost;
  }

  function render(dt) {
    const r = R(), s = S(), small = r.height < 560;
    const inFlight = st.phase === 'flight' || st.phase === 'result', tr = st.tr, dispT = inFlight ? st.playT : 0;
    let probe = null, upto = 0;
    if (inFlight && tr) {
      const p = sampleAtT(st.playT); probe = { x: p.x, y: p.y, vx: p.vx, vy: p.vy, zone: p.ph === 1, burn: p.ph === 2 && st.sim.release && st.playT - st.sim.release.t < 25 };
      upto = Math.floor(st.playT / tr.dt);
    } else probe = { x: st.cfg.start[0], y: st.cfg.start[1], vx: st.vx / 100, vy: st.vy / 100, zone: false };
    const view = {
      cam: s.cam, reduced: s.save.settings.reducedMotion, dim: 0, labels: true, slowmo: st.slowmo * 0.35, exact: true, hideOrbits: true,
      bodies: [], traj: inFlight ? tr : null, upto, preview: st.phase === 'plan' && st.previewTr ? { tr: st.previewTr, kind: st.sim && st.sim.outcome.success ? 'ok' : st.sim && st.sim.contact ? 'warn' : 'info' } : null,
      probe, aim: null, zoneBody: null, goalRings: [], marks: [], notes: [], slowMoText: '',
      customBg: info => drawBodyArt(info.ctx, info.W, info.H, info.proj, dispT, st.phase === 'plan'),
      customFg: info => {
        const c = info.ctx;
        // predicted exit path dashed (only in plan mode: shows lift-off direction cleanly)
        if (st.phase === 'plan' && st.exitPts.length > 1) {
          c.save(); c.strokeStyle = st.sim.outcome.success ? 'rgba(255,220,130,.85)' : 'rgba(255,170,120,.55)'; c.lineWidth = 2.2; c.setLineDash([6, 5]); c.beginPath();
          st.exitPts.forEach(([x, y], i) => { const p = info.proj(x, y); if (!i) c.moveTo(p[0], p[1]); else c.lineTo(p[0], p[1]); }); c.stroke(); c.setLineDash([]);
          const lp = info.proj(st.exitPts[st.exitPts.length - 1][0], st.exitPts[st.exitPts.length - 1][1]);
          const f = playFrame(ui(), r);
          if (lp[0] > f.x + 12 && lp[0] < f.r - 12 && lp[1] > f.y + 12 && lp[1] < f.b - 12) {
            const a = st.exitAng || 0, ux = Math.cos(a), uy = -Math.sin(a);
            c.fillStyle = st.sim.outcome.success ? '#ffdc82' : 'rgba(255,170,120,.7)'; c.beginPath(); c.moveTo(lp[0] + ux * 6, lp[1] + uy * 6); c.lineTo(lp[0] - ux * 6 - uy * 5, lp[1] - uy * 6 + ux * 5); c.lineTo(lp[0] - ux * 6 + uy * 5, lp[1] - uy * 6 - ux * 5); c.closePath(); c.fill();
            pillText(c, '预估复飞方向', Math.min(Math.max(lp[0], f.x + 60), f.r - 60), Math.min(Math.max(lp[1] - 14, f.y + 28), f.b - 16), 'center', '11.5px ' + FONT, '#ffe39c', 'rgba(245,200,110,.45)');
          }
          c.restore();
        }
        // initial velocity vector arrow in plan mode
        if (st.phase === 'plan') {
          const p0 = info.proj(st.cfg.start[0], st.cfg.start[1]), ex = p0[0] + st.vx * 3.0, ey = p0[1] - st.vy * 3.0;
          const len = Math.hypot(ex - p0[0], ey - p0[1]) || 1, nx = -(ey - p0[1]) / len, ny = (ex - p0[0]) / len;
          c.save(); c.strokeStyle = '#74ebff'; c.fillStyle = '#74ebff'; c.lineWidth = 3; c.beginPath(); c.moveTo(p0[0], p0[1]); c.lineTo(ex, ey); c.stroke();
          const a = Math.atan2(ey - p0[1], ex - p0[0]); c.beginPath(); c.moveTo(ex, ey); c.lineTo(ex - 12 * Math.cos(a - 0.45), ey - 12 * Math.sin(a - 0.45)); c.lineTo(ex - 12 * Math.cos(a + 0.45), ey - 12 * Math.sin(a + 0.45)); c.closePath(); c.fill();
          // label offset perpendicular to the arrow (never sits on the shaft)
          haloText(c, `${Math.hypot(st.vx, st.vy).toFixed(1)} cm/s`, ex + nx * 14 + (nx >= 0 ? 4 : -4), ey + ny * 14, nx >= 0 ? 'left' : 'right', '600 13px ' + FONT, '#8ff2ff');
          c.restore();
        }
        // brush / gas particles while in contact dwell
        if (inFlight && probe && probe.zone) {
          c.save(); c.fillStyle = 'rgba(255,226,150,.85)';
          for (let k = 0; k < 18; k++) { const ph = info.time * 7 + k * 1.7, rr = 10 + ((info.time * 40 + k * 11) % 28); c.beginPath(); c.arc(probe && info.proj(probe.x, probe.y)[0] + Math.cos(ph) * rr, info.proj(probe.x, probe.y)[1] + Math.sin(ph) * rr, 1.8, 0, Math.PI * 2); c.fill(); }
          c.restore();
        }
      },
    };
    r.frame(view, dt);
  }

  function update(dt) {
    if (!active()) return false;
    const s = S();
    if (st.phase === 'plan' && (s.screen === 'brief' || s.screen === 'aim')) {
      // keep target camera on plan
      planCamera(s.camT);
    } else if (st.phase === 'flight') {
      stepPlayback(dt);
    }
    // smooth camera toward target
    const c = s.cam, t = s.camT, k = st.drag ? 0 : Math.min(1, dt * 5);
    c.x += (t.x - c.x) * k; c.y += (t.y - c.y) * k; c.zoom *= Math.pow(t.zoom / c.zoom, k); c.tilt = 1; c.rot = 0;
    render(dt);
    return true;
  }

  return { open, leave, active, briefDone, update, key, down, move, up, retry, state, applyExample, launch, skip, pause: pauseToggle, alt,
    cmd, input, hintClose: () => {}, step: n => { if (st && st.phase === 'plan') cmd('rot', n * 3); }, slide: () => {}, knob: () => null,
    probeScreen: () => (st && st.tr ? (() => { const p = sampleAtT(st.playT); return R().proj(p.x, p.y); })() : null) };
}

module.exports = { createSample };
