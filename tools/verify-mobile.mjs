// Mobile portrait mode verification: iPhone / WeChat portrait viewports, overlap-free flow docks,
// safe-frame camera placement, touch-only labels and real-tap playthroughs.
//   node tools/verify-mobile.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from './lib/cdp.mjs';
import { touchTap, touchDrag } from './lib/touch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '..');
const PAGE = pathToFileURL(path.join(root, 'index.html')).href;
const OUT = path.join(root, 'evidence', 'mobile-review');
fs.mkdirSync(OUT, { recursive: true });
const report = { date: new Date().toISOString(), steps: [], errors: [] };
let failures = 0;
const state = cdp => cdp.eval('window.__GS.state()');
const ck = (c, m) => { if (!c) throw new Error(m); };
async function step(name, fn) {
  const t0 = Date.now();
  try { const info = await fn(); report.steps.push({ name, ok: true, ms: Date.now() - t0, info: info ?? null }); console.log('ok   ', name, info ? JSON.stringify(info).slice(0, 200) : ''); }
  catch (e) { failures++; report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(e.message || e) }); console.log('FAIL ', name, '\n      ', e.message || e); }
}

/** Pairwise overlap check on non-ancestor visible HUD boxes + viewport containment + safe-frame checks. */
async function auditLayout(cdp, label) {
  return cdp.eval(`((label) => {
    const sels = ['#topbar', '#readout', '#controls', '#flightCtl', '#hint', '.rotate', '#btnMenu', '#btnGuide', '#btnSound', '#statusChip',
      '#mTitle', '.mission', '#timeRow', '#relayCtl', '.aim-actions', '#btnLaunch', '#relayPanel', '#flightCtl button', '#controls .small', '#timeRow button'];
    const items = [];
    for (const s of sels) document.querySelectorAll(s).forEach(e => {
      const cs = getComputedStyle(e), r = e.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 2 || r.height < 2) return;
      items.push({ name: e.id ? '#' + e.id : s, el: e, r: [r.left, r.top, r.right, r.bottom] });
    });
    // drop elements that contain another audited element (compare leaf HUD blocks)
    const leaves = items.filter(a => !items.some(b => a !== b && a.el.contains(b.el)));
    const overlaps = [];
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i].r, b = leaves[j].r;
      const ox = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), oy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
      if (ox > 1.5 && oy > 1.5) overlaps.push(leaves[i].name + ' × ' + leaves[j].name + ' (' + Math.round(ox) + 'x' + Math.round(oy) + ')');
    }
    // interactive buttons & sliders must be inside the viewport and not covered
    const clickable = [];
    for (const e of document.querySelectorAll('button, input[type=range]')) {
      const cs = getComputedStyle(e), r = e.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 2 || r.height < 2) continue;
      if (e.closest('#relayPanel') && e.id !== 'rpGo' && e.id !== 'rpBack') {
        // grid buttons also must be inside panel width
      }
      const inView = r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
      if (!inView) clickable.push((e.id || e.textContent.slice(0, 8)) + ' out-of-view ' + JSON.stringify([Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]));
    }
    const bdoc = document.body.classList.contains('m-mode');
    const td = document.querySelector('#topDock').getBoundingClientRect(), bd = document.querySelector('#bottomDock').getBoundingClientRect();
    const probe = window.__GS.state().level && window.__GS.relayProbe ? window.__GS.relayProbe() : null;
    let probeInSafe = true;
    if (bdoc && probe && window.__GS.state().screen === 'aim' && window.__GS.state().relay && window.__GS.state().relay.phase === 'plan') {
      probeInSafe = probe[1] > td.bottom + 12 && probe[1] < bd.top - 30 && probe[0] > 15 && probe[0] < innerWidth - 15;
    }
    return { label, mMode: bdoc, overlaps, outOfView: clickable, probeInSafe, topBottom: Math.round(td.bottom), dockTop: Math.round(bd.top), probe: probe && probe.map(Math.round) };
  })(${JSON.stringify(label)})`);
}

async function tapToResult(cdp, maxMs = 45000, decide) {
  const t0 = Date.now();
  for (;;) {
    const st = await state(cdp);
    if (st.screen === 'result') { await sleep(200); return state(cdp); }
    if (decide && st.relay && st.relay.decision) { await decide(cdp); await sleep(300); continue; }
    ck(Date.now() - t0 < maxMs, 'timed out reaching result');
    await cdp.eval('window.__GS.skip()');
    await sleep(150);
  }
}

// ------------------------------------------------------------------ viewports: G01 portrait layout + no overlap
for (const [w, h, name] of [[390, 695, 'wechat-portrait'], [390, 844, 'iphone-portrait'], [393, 852, 'iphone15-portrait'], [430, 932, 'max-portrait'], [390, 620, 'short-wechat']]) {
  await step(`竖屏布局无重叠：${name} ${w}×${h} G01`, async () => {
    const b = await launch({ width: w, height: h, mobile: true, dpr: 2 });
    await b.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    try {
      await b.cdp.goto(PAGE + '?level=G01&nobrief&reset=1&muted=1'); await sleep(1500);
      const a = await auditLayout(b.cdp, name);
      ck(a.mMode, 'm-mode class must be active');
      ck(a.overlaps.length === 0, 'HUD overlaps found: ' + a.overlaps.join('; '));
      ck(a.outOfView.length === 0, 'buttons out of view: ' + a.outOfView.join('; '));
      ck(a.probeInSafe, 'probe outside safe middle area: ' + JSON.stringify(a));
      const st = await b.cdp.eval(`({ guide: document.querySelector('#btnGuide').textContent, kbds: document.querySelectorAll('#hint kbd').length })`);
      ck(st.guide === '说明' && st.kbds === 0, 'touch labels have no keyboard keys: ' + JSON.stringify(st));
      if (name === 'wechat-portrait') await b.cdp.shot(path.join(OUT, '01-G01-wechat-portrait.png'));
      if (name === 'iphone-portrait') await b.cdp.shot(path.join(OUT, '02-G01-iphone-portrait.png'));
      report.errors.push(...b.logs.errors);
      return { top: a.topBottom, dockTop: a.dockTop, probe: a.probe };
    } finally { await b.close(); }
  });
}

// ------------------------------------------------------------------ WeChat-size touch-only playthroughs
{
  const b = await launch({ width: 390, height: 695, mobile: true, dpr: 2 });
  await b.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const cdp = b.cdp;
  try {
    await step('手机纯触屏 G01：拖滑块到成功带 → 点发射 → 通关 → 点「再试一次」回瞄准', async () => {
      await cdp.goto(PAGE + '?level=G01&nobrief&reset=1&muted=1'); await sleep(1500);
      // touch slider on the track at theta = -20 (range -60..60): account thumb 24px inset
      const box = await cdp.eval(`(() => { const r = document.querySelector('#relayThetaRange').getBoundingClientRect(); return [r.left, r.top + r.height/2, r.width]; })()`);
      const x = box[0] + 12 + ((-20 + 60) / 120) * (box[2] - 24);
      await cdp.mouse('mouseMoved', box[0] + box[2] / 2, box[1], { button: 'none', buttons: 0 });
      await cdp.mouse('mousePressed', box[0] + box[2] / 2, box[1]);
      await cdp.mouse('mouseMoved', x, box[1], { buttons: 1 });
      await cdp.mouse('mouseReleased', x, box[1]);
      await sleep(500);
      let st = await state(cdp);
      ck(st.relay.theta >= -29 && st.relay.theta <= -10, 'slider drag landed in G01 success band: ' + st.relay.theta);
      await cdp.clickSelector('#btnLaunch');
      const res = await tapToResult(cdp);
      ck(res.outcome.success === true, 'touch playthrough should win G01: ' + JSON.stringify(res.outcome));
      await cdp.shot(path.join(OUT, '03-G01-mobile-result.png'));
      const retryLabel = await cdp.eval(`document.querySelector('#btnRetry').textContent`);
      await cdp.clickSelector('#btnRetry'); await sleep(600);
      st = await state(cdp);
      ck(st.screen === 'flight' || st.screen === 'aim', 'tapping result retry button starts a valid retry flow (' + retryLabel + '), got ' + st.screen);
      return { theta: st.relay.theta, outcome: res.outcome.type };
    });

    await step('手机纯触屏 G03：点「第 12 天」按钮 → 点发射 → 通关', async () => {
      await cdp.goto(PAGE + '?level=G03&nobrief&reset=1&muted=1'); await sleep(1500);
      await cdp.clickSelector('#relayCtl .rc-day[data-day="12"]'); await sleep(400);
      await cdp.clickSelector('#btnLaunch');
      const res = await tapToResult(cdp);
      ck(res.outcome.success === true, 'G03 day-12 tap playthrough should win: ' + res.outcome.type);
      return { outcome: res.outcome.type };
    });

    await step('手机纯触屏 1-3（含出发日期窗口）：布局不重叠 → 点 +1天 → 说明一键填入 → 发射通关', async () => {
      await cdp.goto(PAGE + '?level=1-3&nobrief&reset=1&muted=1'); await sleep(1500);
      const a = await auditLayout(cdp, '1-3-portrait');
      ck(a.mMode && a.overlaps.length === 0 && a.outOfView.length === 0, `1-3 layout issues: ${JSON.stringify(a)}`);
      await cdp.shot(path.join(OUT, '04-1-3-wechat-portrait.png'));
      await cdp.clickSelector('#timeRow [data-day="1"]'); await sleep(300);
      ck(Math.abs((await state(cdp)).t0Day - 1) < 1e-6, '+1天 tap works on touch');
      await cdp.clickSelector('#btnGuide'); await sleep(300);
      // guide footer buttons must be inside viewport
      const gb = await cdp.eval(`(() => { const r = document.querySelector('#btnGuideClose').getBoundingClientRect(); const rf = document.querySelector('#btnGuideRefill').getBoundingClientRect(); return { closeB: Math.round(r.bottom), refB: Math.round(rf.bottom), h: innerHeight }; })()`);
      ck(gb.closeB <= gb.h && gb.refB <= gb.h, 'guide buttons visible inside phone viewport: ' + JSON.stringify(gb));
      await cdp.clickSelector('#btnGuideRefill'); await sleep(400);
      await cdp.clickSelector('#btnLaunch');
      const res = await tapToResult(cdp);
      ck(res.outcome.success === true, '1-3 touch playthrough wins: ' + res.outcome.type);
      return { stars: res.stars };
    });

    await step('手机触屏 G05：3×3 出区面板在安全区内不溢出 → 点绿框档 → 继续 → 逃逸', async () => {
      await cdp.goto(PAGE + '?level=G05&nobrief&reset=1&muted=1'); await sleep(1500);
      await cdp.clickSelector('#btnGuide'); await sleep(200);
      await cdp.clickSelector('#btnGuideRefill'); await sleep(300);
      await cdp.clickSelector('#btnLaunch');
      let st;
      for (let i = 0; i < 200; i++) { st = await state(cdp); if (st.relay && st.relay.decision) break; await cdp.eval('window.__GS.skip()'); await sleep(120); }
      ck(!!(st.relay && st.relay.decision), 'G05 reaches decision on phone');
      await sleep(1500);
      const m = await cdp.eval(`(() => {
        const p = document.querySelector('#relayPanel').getBoundingClientRect(), bd = document.querySelector('#bottomDock').getBoundingClientRect(), td = document.querySelector('#topDock').getBoundingClientRect();
        const grid = getComputedStyle(document.querySelector('#relayPanel .rp-choice')).gridTemplateColumns.split(' ').length;
        const go = document.querySelector('#rpGo').getBoundingClientRect();
        return { pt: Math.round(p.top), pb: Math.round(p.bottom), safeTop: Math.round(td.bottom), dockTop: Math.round(bd.top), grid, goB: Math.round(go.bottom), sw: document.querySelector('#relayPanel').scrollWidth, cw: document.querySelector('#relayPanel').clientWidth, okCount: document.querySelectorAll('#relayPanel .cb-ok').length };
      })()`);
      ck(m.pt >= m.safeTop - 1 && m.pb <= m.dockTop + 1 && m.goB <= m.dockTop + 1, 'decision card and its buttons sit inside safe docks: ' + JSON.stringify(m));
      ck(m.grid === 3 && m.sw <= m.cw + 2 && m.okCount === 2, '3×3 grid, no horizontal overflow, 2 green choices: ' + JSON.stringify(m));
      await cdp.shot(path.join(OUT, '05-G05-mobile-decision.png'));
      await cdp.clickSelector('#relayPanel [data-n="-2"]'); await sleep(250);
      await cdp.clickSelector('#rpGo');
      const res = await tapToResult(cdp, 60000);
      ck(res.outcome.success === true, 'G05 phone choice escapes: ' + res.outcome.type);
      return { panel: [m.pt, m.pb], grid: m.grid };
    });

    // Simulated larger WeChat/system font: still zero overlaps because docks are normal flow
    await step('模拟微信字体放大（正文 +20%）：底部流式坞仍然零重叠、按钮仍在屏内', async () => {
      await cdp.goto(PAGE + '?level=G01&nobrief&reset=1&muted=1'); await sleep(1200);
      await cdp.eval(`(() => { const st = document.createElement('style'); st.id = 'bigFontSim'; st.textContent = '#bottomDock button,#topDock button,#topDock .chip,#bottomDock #readout .row,#hint{font-size:14px !important;line-height:1.6 !important}'; document.head.appendChild(st); })()`);
      await sleep(800);
      const a = await auditLayout(cdp, 'big-font');
      await cdp.eval(`document.querySelector('#bigFontSim').remove()`);
      ck(a.overlaps.length === 0, 'overlaps under enlarged text: ' + a.overlaps.join('; '));
      return { probeInSafe: a.probeInSafe };
    });
    report.errors.push(...b.logs.errors);
  } finally { await b.close(); }
}

// ------------------------------------------------------------------ real CDP touch events (not mouse clicks)
await step('手机真 touch 事件：1-1 任意位置起拖瞄准 → 点发射 → 结算按钮触控重试', async () => {
  const b = await launch({ width: 390, height: 844, mobile: true, dpr: 2 });
  await b.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  try {
    await b.cdp.goto(PAGE + '?level=1-1&nobrief&reset=1&muted=1'); await sleep(1300);
    const info = await b.cdp.eval(`(() => { const p = window.__GS.earthScreen(), sc = window.__GS.aimScale(), a = -4 * Math.PI / 180;
      return [p[0] + 24, p[1] + 52, Math.sin(a) * 12.6 * sc, -Math.cos(a) * 12.6 * sc]; })()`);
    await touchDrag(b.cdp, info[0], info[1], info[0] + info[2], info[1] + info[3], 8);
    const st = await state(b.cdp);
    ck(st.previewKind === 'ok', 'real touch aim yields green preview: ' + st.previewKind);
    await touchTap(b.cdp, '#btnLaunch');
    const res = await tapToResult(b.cdp);
    ck(res.outcome.success === true, 'real touch playthrough succeeds');
    await touchTap(b.cdp, '#btnRetry'); await sleep(500);
    ck((await state(b.cdp)).screen !== 'result', 'touch retry button leaves result');
    return { stars: res.stars };
  } finally { await b.close(); }
});

await step('手机真 touch 事件：滑块拖出发日期、标签单行、竖屏转横屏再转回不丢参数', async () => {
  const b = await launch({ width: 390, height: 844, mobile: true, dpr: 2 });
  await b.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  try {
    await b.cdp.goto(PAGE + '?level=1-3&nobrief&reset=1&muted=1'); await sleep(1300);
    const r = await b.cdp.eval(`(() => { const q = document.querySelector('#timeRange').getBoundingClientRect(); return [q.left, q.top + q.height / 2, q.width]; })()`);
    await touchDrag(b.cdp, r[0] + 14, r[1], r[0] + r[2] * 0.55, r[1], 8);
    const day = (await state(b.cdp)).t0Day;
    const lbl = await b.cdp.eval(`(() => { const e = document.querySelector('#timeRow .lbl'), q = e.getBoundingClientRect(); return { txt: e.textContent, w: q.width, h: q.height, disp: getComputedStyle(e).display }; })()`);
    ck(day > 15 && lbl.txt === '出发日期' && lbl.disp !== 'none' && lbl.h < 26, 'touch slider changes day and label stays one line: ' + JSON.stringify({ day, lbl }));
    await b.cdp.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true }); await sleep(900);
    const land = await auditLayout(b.cdp, 'landscape');
    ck(land.overlaps.length === 0 && land.outOfView.length === 0, 'phone landscape after rotation has no HUD overlap: ' + JSON.stringify(land));
    await b.cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(900);
    const back = await state(b.cdp), a = await auditLayout(b.cdp, 'portrait-again');
    ck(Math.abs(back.t0Day - day) < 1e-6 && a.mMode && a.overlaps.length === 0, 'rotation back to portrait restores m-mode and preserves day');
    return { day, labelH: lbl.h };
  } finally { await b.close(); }
});

report.failures = failures;
fs.writeFileSync(path.join(root, 'evidence', 'verify-mobile-report.json'), JSON.stringify(report, null, 2));
console.log(`\nMOBILE VERIFICATION: ${report.steps.filter(s => s.ok).length}/${report.steps.length} passed, errors=${report.errors.length}`);
process.exit(failures || report.errors.length ? 1 : 0);
