// iPad-first verification: real iPad UA + CDP touch events, portrait/landscape/rotation/split-view,
// flow docks, >=44pt touch targets, screen-to-screen navigation, decision preview inside card, and PC guard.
//   npm run verify:ipad
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from './lib/cdp.mjs';
import { touchTap, touchDrag } from './lib/touch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '..');
const PAGE = pathToFileURL(path.join(root, 'index.html')).href;
const OUT = path.join(root, 'evidence', 'ipad-review');
fs.mkdirSync(OUT, { recursive: true });
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
const report = { date: new Date().toISOString(), steps: [], errors: [] };
let failures = 0;
const state = cdp => cdp.eval('window.__GS.state()');
const ck = (c, m) => { if (!c) throw new Error(m); };
async function step(name, fn) {
  const t0 = Date.now();
  try { const info = await fn(); report.steps.push({ name, ok: true, ms: Date.now() - t0, info: info ?? null }); console.log('ok   ', name, info ? JSON.stringify(info).slice(0, 220) : ''); }
  catch (e) { failures++; report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(e.message || e) }); console.log('FAIL ', name, '\n      ', e.message || e); }
}

async function launchIpad(w, h) {
  const b = await launch({ width: w, height: h, mobile: true, dpr: 2 });
  await b.cdp.send('Emulation.setUserAgentOverride', { userAgent: IPAD_UA, platform: 'iPad' });
  await b.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  return b;
}
async function resizeIpad(cdp, w, h) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
  await sleep(900);
}

async function audit(cdp, label, classicLaunchId) {
  return cdp.eval(`((label, classicLaunchId) => {
    const sels = ['#topbar', '#readout', '#controls', '#flightCtl', '#hint', '.rotate', '#btnMenu', '#btnGuide', '#btnSound', '#statusChip',
      '#timeRow', '#timeRow .lbl', '#timeOut', '#timeWin', '#relayCtl', '.aim-actions', '#btnLaunch', '#relayPanel', '#flightCtl button', '#controls .small', '#timeRow button'];
    const items = [];
    for (const s of sels) document.querySelectorAll(s).forEach(e => {
      const cs = getComputedStyle(e), r = e.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 2 || r.height < 2) return;
      items.push({ name: e.id ? '#' + e.id : s, el: e, r: [r.left, r.top, r.right, r.bottom] });
    });
    const leaves = items.filter(a => !items.some(b => a !== b && a.el.contains(b.el)));
    const overlaps = [];
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i].r, b = leaves[j].r;
      const ox = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), oy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
      if (ox > 1.5 && oy > 1.5) overlaps.push(leaves[i].name + ' × ' + leaves[j].name + ' (' + Math.round(ox) + 'x' + Math.round(oy) + ')');
    }
    const outOfView = [], smallTouch = [];
    const tMode = document.body.classList.contains('t-mode'), mMode = document.body.classList.contains('m-mode');
    for (const e of document.querySelectorAll('button, input[type=range]')) {
      const cs = getComputedStyle(e), r = e.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width < 2 || r.height < 2) continue;
      const strictHud = !!(e.closest('#topDock') || e.closest('#bottomDock') || e.closest('#relayPanel'));
      if (strictHud && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)) outOfView.push((e.id || e.textContent.slice(0, 8)));
      if (tMode && strictHud && e.tagName === 'BUTTON' && (r.width < 43 || r.height < 43)) smallTouch.push((e.id || e.textContent.trim()) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    }
    const lbl = document.querySelector('#timeRow .lbl'), lr = lbl.getBoundingClientRect(), lcs = getComputedStyle(lbl);
    const timeLabelOk = document.querySelector('#timeRow').style.display === 'none' || (lcs.display !== 'none' && lr.width > 30 && lr.height < 26);
    const kbdVisible = [...document.querySelectorAll('button kbd')].filter(k => getComputedStyle(k).display !== 'none').length;
    let launchOk = true, targetOk = true, info = null;
    if (classicLaunchId) {
      const lp = window.__GS.screenOf(classicLaunchId), td = document.querySelector('#topDock').getBoundingClientRect(), bd = document.querySelector('#bottomDock').getBoundingClientRect();
      launchOk = lp && lp[1] > td.bottom + 50 && lp[1] < bd.top - 20 && lp[0] > 12 && lp[0] + 125 < innerWidth;
      info = { launch: lp && lp.map(Math.round), top: Math.round(td.bottom), dockTop: Math.round(bd.top), vw: innerWidth };
      const st = window.__GS.state(), wList = { '1-3': 'jupiter', '3-2': 'itokawa', '4-2': 'miller' }, tid = wList[st.level];
      if (tid) { const tp = window.__GS.screenOf(tid); targetOk = tp && tp[0] > 0 && tp[0] < innerWidth && tp[1] > td.bottom && tp[1] < bd.top; }
    }
    return { label, tMode, mMode, overlaps, outOfView, smallTouch, timeLabelOk, kbdVisible, launchOk, targetOk, info, guideText: document.querySelector('#btnGuide').textContent };
  })(${JSON.stringify(label)}, ${JSON.stringify(classicLaunchId || null)})`);
}

async function screenAudit(cdp, label) {
  return cdp.eval(`(label => {
    const card = document.querySelector('.screen.show .card'), r = card && card.getBoundingClientRect();
    const btns = [...document.querySelectorAll('.screen.show button, #topbar button')].filter(e => { const c = getComputedStyle(e), b = e.getBoundingClientRect(); return c.display !== 'none' && b.width > 2 && b.height > 2 && !e.closest('.levels'); });
    const badBtns = [];
    for (const b of btns) { const q = b.getBoundingClientRect(); if (q.bottom > innerHeight + 2 || q.top < -2 || q.right > innerWidth + 2 || q.left < -2) badBtns.push((b.id || b.textContent.trim()) + ' outside ' + Math.round(q.bottom)); }
    for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) {
      const a = btns[i].getBoundingClientRect(), b = btns[j].getBoundingClientRect();
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) badBtns.push(btns[i].id + '×' + btns[j].id);
    }
    const lv = document.querySelector('.screen.show #chapters'), lvr = lv && lv.getBoundingClientRect();
    const levelsOk = !lv || (lvr.top >= -2 && lvr.bottom <= innerHeight + 2 && lvr.width > 100);
    return { label, cardInView: !!r && r.top >= -2 && r.bottom <= innerHeight + 2 && r.left >= -2 && r.right <= innerWidth + 2, levelsOk, badBtns,
      kbdVisible: [...document.querySelectorAll('kbd')].filter(k => getComputedStyle(k).display !== 'none' && k.getClientRects().length > 0).length };
  })(${JSON.stringify(label)})`);
}
const ckScreen = a => { ck(a.cardInView && a.levelsOk && a.badBtns.length === 0, `screen layout ${JSON.stringify(a)}`); ck(a.kbdVisible === 0, `touch screen shows keyboard hints: ${a.kbdVisible}`); };

async function toResult(cdp, decide, maxMs = 90000) {
  const t0 = Date.now();
  for (;;) {
    const st = await state(cdp);
    if (st.screen === 'result') { await sleep(200); return state(cdp); }
    if (decide && st.relay && st.relay.decision) { await decide(cdp); await sleep(300); continue; }
    ck(Date.now() - t0 < maxMs, 'timed out reaching result');
    await cdp.eval('window.__GS.skip()'); await sleep(150);
  }
}

// ------------------------------------------------------------------ layout matrix
const VIEWPORTS = [
  [1024, 1366, 'ipad-pro129-portrait'],
  [834, 1194, 'ipad-pro11-portrait-safari'],
  [820, 1180, 'ipad-air-portrait-safari'],
  [768, 1024, 'ipad-base-portrait-safari'],
  [640, 960, 'ipad-splitview-narrow'],
  [507, 768, 'ipad-splitview-compact'],
  [1024, 768, 'ipad-landscape-safari'],
  [1024, 650, 'ipad-landscape-wechat'],
  [1366, 1024, 'ipad-pro129-landscape'],
];
for (const [w, h, name] of VIEWPORTS) {
  await step(`iPad 布局无重叠（G01 + 1-3）：${name} ${w}×${h}`, async () => {
    const b = await launchIpad(w, h);
    try {
      await b.cdp.goto(PAGE + '?level=G01&nobrief&reset=1&muted=1'); await sleep(1500);
      const a1 = await audit(b.cdp, name + ':G01');
      ck(a1.tMode && !a1.mMode, `iPad must use t-mode: t=${a1.tMode} m=${a1.mMode}`);
      ck(a1.overlaps.length === 0 && a1.outOfView.length === 0 && a1.smallTouch.length === 0, `G01 layout issues: ${JSON.stringify(a1)}`);
      ck(a1.timeLabelOk && a1.kbdVisible === 0 && a1.guideText === '说明', 'date label visible on one line, no keyboard hints on touch: ' + JSON.stringify({ lbl: a1.timeLabelOk, kbd: a1.kbdVisible }));
      if (name === 'ipad-air-portrait-safari') await b.cdp.shot(path.join(OUT, '01-ipad-air-portrait-G01.png'));
      if (name === 'ipad-landscape-safari') await b.cdp.shot(path.join(OUT, '02-ipad-landscape-G01.png'));
      if (name === 'ipad-splitview-narrow') await b.cdp.shot(path.join(OUT, '03-ipad-splitview-G01.png'));

      await b.cdp.goto(PAGE + '?level=1-3&nobrief&reset=1&muted=1'); await sleep(1600);
      const a2 = await audit(b.cdp, name + ':1-3', 'earth');
      ck(a2.tMode && !a2.mMode, '1-3 uses t-mode');
      ck(a2.overlaps.length === 0 && a2.outOfView.length === 0 && a2.smallTouch.length === 0, `1-3 layout issues: ${JSON.stringify(a2)}`);
      ck(a2.launchOk && a2.targetOk && a2.timeLabelOk && a2.kbdVisible === 0, '1-3 launch, target and date control inside safe area: ' + JSON.stringify({ l: a2.launchOk, t: a2.targetOk, lbl: a2.timeLabelOk }));
      if (name === 'ipad-air-portrait-safari') await b.cdp.shot(path.join(OUT, '04-ipad-air-portrait-1-3.png'));
      if (name === 'ipad-landscape-wechat') await b.cdp.shot(path.join(OUT, '05-ipad-landscape-wechat-1-3.png'));
      report.errors.push(...b.logs.errors);
      return { earth: a2.info.launch, dockTop: a2.info.dockTop };
    } finally { await b.close(); }
  });
}

// ------------------------------------------------------------------ all non-gameplay screens (iPad portrait + landscape)
for (const [w, h, tag] of [[820, 1180, 'portrait'], [1024, 650, 'landscape-wechat']]) {
  await step(`iPad 全页面可用性与无键盘提示（${tag}）：标题/设置/星图/科普卡/简报/说明`, async () => {
    const b = await launchIpad(w, h), cdp = b.cdp;
    try {
      await cdp.goto(PAGE + '?reset=1&muted=1'); await sleep(1000);
      ckScreen(await screenAudit(cdp, 'title'));
      if (tag === 'portrait') await cdp.shot(path.join(OUT, `08-title-${tag}.png`));
      await touchTap(cdp, '#btnTitleSet'); await sleep(300); ckScreen(await screenAudit(cdp, 'settings'));
      await touchTap(cdp, '#btnSetClose'); await sleep(250);
      await touchTap(cdp, '#btnTitleMap'); await sleep(400); ckScreen(await screenAudit(cdp, 'map'));
      if (tag === 'portrait') await cdp.shot(path.join(OUT, `09-map-${tag}.png`));
      await touchTap(cdp, '#btnCards'); await sleep(250); ckScreen(await screenAudit(cdp, 'cards'));
      await touchTap(cdp, '#btnCardsClose'); await sleep(250);
      await cdp.goto(PAGE + '?level=G01&reset=1&muted=1'); await sleep(1000);
      ck((await state(cdp)).screen === 'brief', 'opening G01 fresh shows briefing');
      ckScreen(await screenAudit(cdp, 'brief'));
      await touchTap(cdp, '#btnBriefGo'); await sleep(600);
      ck((await state(cdp)).screen === 'aim', 'brief -> aim via real touch');
      await touchTap(cdp, '#btnGuide'); await sleep(250); ckScreen(await screenAudit(cdp, 'guide'));
      await touchTap(cdp, '#btnGuideClose'); await sleep(200);
      report.errors.push(...b.logs.errors);
      return { screens: 6 };
    } finally { await b.close(); }
  });
}

// ------------------------------------------------------------------ touch-only playthroughs and gestures on iPad
{
  const b = await launchIpad(820, 1180), cdp = b.cdp;
  try {
    await step('iPad 真 touch 手势 G01：画布方向柄拖动 → 点发射通关 → 回星图', async () => {
      await cdp.goto(PAGE + '?level=G01&nobrief&reset=1&muted=1'); await sleep(1400);
      const p = await cdp.eval('window.__GS.relayProbe()');
      const a = -20 * Math.PI / 180, tx = p[0] + Math.sin(a) * 52, ty = p[1] + Math.cos(a) * 52, k = await cdp.eval('window.__GS.relayKnob()');
      await touchDrag(cdp, k[0], k[1], tx, ty, 10);
      const st = await state(cdp);
      ck(st.relay.theta >= -29 && st.relay.theta <= -10, 'real touch drag on direction handle reaches success band: ' + st.relay.theta);
      await touchTap(cdp, '#btnLaunch');
      const res = await toResult(cdp);
      ck(res.outcome.success === true, 'G01 touch playthrough wins');
      ck((await cdp.eval(`[...document.querySelectorAll('#scrResult kbd')].filter(k=>getComputedStyle(k).display!=='none').length`)) === 0, 'result has no visible keyboard badges');
      await touchTap(cdp, '#btnResMap'); await sleep(500);
      ck((await state(cdp)).screen === 'map', 'result -> map via touch');
      await touchTap(cdp, '#btnMapTitle'); await sleep(300);
      ck((await state(cdp)).screen === 'title', 'map -> title via touch');
      return { theta: st.relay.theta, outcome: res.outcome.type };
    });

    await step('iPad 真 touch 画布瞄准 + 多指抗干扰：第二根手指不抢走拖拽', async () => {
      await cdp.goto(PAGE + '?level=1-1&nobrief&reset=1&muted=1'); await sleep(1500);
      const info = await cdp.eval(`(() => { const p = window.__GS.earthScreen(), sc = window.__GS.aimScale(), a = -4 * Math.PI / 180;
        return { ox: p[0] + 35, oy: p[1] + 70, dx: Math.sin(a) * 12.6 * sc, dy: -Math.cos(a) * 12.6 * sc }; })()`);
      // Start real touch away from the planet (touch anywhere on open canvas is a relative pull).
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: info.ox, y: info.oy, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
      for (let k = 1; k <= 6; k++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: info.ox + info.dx * k / 6, y: info.oy + info.dy * k / 6, id: 1, radiusX: 5, radiusY: 5, force: 1 }] });
        await sleep(25);
      }
      // Synthetic second pointer (palm / second finger) must not overwrite S.drag.
      const mid = await cdp.eval(`(() => {
        const cv = document.querySelector('#scene'), before = window.__GS.state().dv;
        cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 99, pointerType: 'touch', clientX: 80, clientY: 260, buttons: 1 }));
        cv.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 99, pointerType: 'touch', clientX: 140, clientY: 330, buttons: 1 }));
        const after = window.__GS.state().dv;
        cv.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 99, pointerType: 'touch', clientX: 140, clientY: 330, buttons: 0 }));
        return { before, after };
      })()`);
      ck(Math.abs(mid.before - mid.after) < 1e-6, 'second finger does not overwrite active aim drag: ' + JSON.stringify(mid));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(600);
      const st = await state(cdp);
      ck(st.previewKind === 'ok' && Math.abs(st.dv - 12.6) < 0.05, 'real touch drag produces reference green preview: ' + JSON.stringify({ dv: st.dv, pv: st.previewKind }));
      await touchTap(cdp, '#btnLaunch');
      const res = await toResult(cdp);
      ck(res.outcome.success === true, 'touch aim flight succeeds');
      await cdp.shot(path.join(OUT, '06-ipad-1-1-result.png'));
      return { dv: +st.dv.toFixed(3), stars: res.stars };
    });

    await step('iPad 飞行中纯触控点火：touchCancel 不耗燃料，正常松手执行一次修正', async () => {
      await cdp.goto(PAGE + '?level=2-1&nobrief&reset=1&muted=1'); await sleep(1300);
      await touchTap(cdp, '#btnLaunch'); await sleep(700);
      await touchTap(cdp, '#btnPause'); await sleep(300);
      const p = await cdp.eval('window.__GS.probeScreen()');
      ck(!!p, 'probe screen position available in flight');
      await touchDrag(cdp, p[0], p[1], p[0] + 34, p[1] - 18, 6, true);
      ck((await state(cdp)).corr === 0, 'touchCancel discards draft without spending fuel');
      const p2 = await cdp.eval('window.__GS.probeScreen()');
      await touchDrag(cdp, p2[0], p2[1], p2[0] + 34, p2[1] - 18, 8, false);
      const st = await state(cdp);
      ck(st.corr === 1, 'real touch release commits exactly one correction: ' + st.corr);
      return { corr: st.corr };
    });

    await step('iPad 出发日期滑块真触控拖动 + 竖屏转横屏后参数保留且无重叠', async () => {
      await cdp.goto(PAGE + '?level=1-3&nobrief&reset=1&muted=1'); await sleep(1400);
      const r = await cdp.eval(`(() => { const q = document.querySelector('#timeRange').getBoundingClientRect(); return [q.left, q.top + q.height / 2, q.width]; })()`);
      await touchDrag(cdp, r[0] + 14, r[1], r[0] + r[2] * 0.5, r[1], 8);
      const d = (await state(cdp)).t0Day;
      ck(d > 15, 'touch slider changes departure day: ' + d);
      await resizeIpad(cdp, 1180, 820);
      let st = await state(cdp), a = await audit(cdp, 'landscape-after-rotate', 'earth');
      ck(Math.abs(st.t0Day - d) < 1e-6, 'rotation preserves selected departure day');
      ck(a.tMode && a.overlaps.length === 0 && a.outOfView.length === 0 && a.smallTouch.length === 0 && a.timeLabelOk, 'landscape after rotation has clean layout: ' + JSON.stringify(a));
      await cdp.shot(path.join(OUT, '10-rotate-to-landscape-1-3.png'));
      await resizeIpad(cdp, 820, 1180);
      st = await state(cdp); a = await audit(cdp, 'portrait-after-rotate', 'earth');
      ck(Math.abs(st.t0Day - d) < 1e-6 && a.tMode && a.overlaps.length === 0 && a.outOfView.length === 0, 'rotate back to portrait keeps day and layout');
      return { day: d };
    });

    await step('iPad 出区决策卡内嵌预览可看图：切换档位预览变化且无键盘提示', async () => {
      await cdp.goto(PAGE + '?level=G05&nobrief&reset=1&muted=1'); await sleep(1400);
      await touchTap(cdp, '#btnGuide'); await sleep(200);
      await touchTap(cdp, '#btnGuideRefill'); await sleep(250);
      await touchTap(cdp, '#btnLaunch');
      let st;
      for (let i = 0; i < 200; i++) { st = await state(cdp); if (st.relay && st.relay.decision) break; await cdp.eval('window.__GS.skip()'); await sleep(120); }
      await sleep(900);
      const before = await cdp.eval(`(() => { const cv = document.querySelector('#rpPreviewCanvas'), c = cv.getContext('2d');
        const d = c.getImageData(0, 0, cv.width, cv.height).data; let nz = 0, h = 0;
        for (let i = 0; i < d.length; i += 64) { if (d[i] + d[i + 1] + d[i + 2] > 110) nz++; h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) >>> 0; }
        const p = cv.getBoundingClientRect(); return { w: p.width, h: p.height, nz, hsum: h, cap: document.querySelector('#rpVisCap').textContent }; })()`);
      ck(before.w > 200 && before.h > 90 && before.nz > 40, 'embedded Saturn preview is visible and non-empty: ' + JSON.stringify(before));
      await touchTap(cdp, '#relayPanel [data-n="-2"]'); await sleep(400);
      const after = await cdp.eval(`(() => { const cv = document.querySelector('#rpPreviewCanvas'), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let h = 0;
        for (let i = 0; i < d.length; i += 64) h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) >>> 0; return { hsum: h, cap: document.querySelector('#rpVisCap').textContent }; })()`);
      ck(after.hsum !== before.hsum && after.cap.includes('近点 0.'), 'choosing another burn updates embedded preview and caption: ' + JSON.stringify(after));
      await cdp.shot(path.join(OUT, '07-ipad-G05-decision.png'));
      await touchTap(cdp, '#rpGo');
      const res = await toResult(cdp, null, 90000);
      ck(res.outcome.success === true, 'G05 touch choice escapes');
      return { before: before.hsum, after: after.hsum };
    });

    await step('iPad 序章 G04 明信片结算：照片、壮举与触控按钮完整且可点', async () => {
      await cdp.goto(PAGE + '?level=G04&nobrief&reset=1&muted=1'); await sleep(1400);
      await touchTap(cdp, '#btnGuide'); await sleep(200);
      await touchTap(cdp, '#btnGuideRefill'); await sleep(250);
      await touchTap(cdp, '#btnLaunch');
      const res = await toResult(cdp, async c => { await touchTap(c, '#relayPanel [data-n="2"]'); await touchTap(c, '#rpGo'); });
      ck(res.outcome.success === true, 'G04 photo mission succeeds');
      const m = await cdp.eval(`(() => { const pc = document.querySelector('#resPostcard'), r = pc.getBoundingClientRect(); return { shown: getComputedStyle(pc).display !== 'none', w: r.width, h: r.height, kbd: [...document.querySelectorAll('#scrResult kbd')].filter(k => getComputedStyle(k).display !== 'none').length }; })()`);
      ck(m.shown && m.h > 30 && m.kbd === 0, 'postcard shown cleanly without keyboard hints: ' + JSON.stringify(m));
      await cdp.shot(path.join(OUT, '11-g04-postcard-result.png'));
      await touchTap(cdp, '#btnResAlt'); await sleep(600);
      ck((await state(cdp)).relay.decision === true, '「回去拍一张」returns directly to burn choice on touch');
      return { result: res.outcome.type };
    });
    report.errors.push(...b.logs.errors);
  } finally { await b.close(); }
}

// PC guard: desktop mouse window still untouched
await step('PC 桌面（鼠标）回归：不进入手机/平板模式，UI 布局照旧', async () => {
  const b = await launch({ width: 1280, height: 720 });
  try {
    await b.cdp.goto(PAGE + '?level=1-3&nobrief&reset=1&muted=1'); await sleep(1200);
    const m = await b.cdp.eval(`(() => {
      const tr = document.querySelector('#timeRow'), kids = [...tr.children].filter(e => getComputedStyle(e).display !== 'none');
      return { t: document.body.classList.contains('t-mode'), m: document.body.classList.contains('m-mode'), touch: document.body.classList.contains('touch-ui'),
        guide: document.querySelector('#btnGuide').textContent, lbl: document.querySelector('#timeRow .lbl').textContent,
        xs: kids.map(e => Math.round(e.getBoundingClientRect().left)) };
    })()`);
    ck(!m.t && !m.m && !m.touch && m.guide === '说明 H' && m.lbl === '出发日期', 'PC keeps desktop layout and labels: ' + JSON.stringify(m));
    const sorted = [...m.xs].sort((a, b) => a - b);
    ck(JSON.stringify(m.xs) === JSON.stringify(sorted), 'PC time row visual order matches DOM order: ' + JSON.stringify(m.xs));
  } finally { await b.close(); }
});

report.failures = failures;
fs.writeFileSync(path.join(root, 'evidence', 'verify-ipad-report.json'), JSON.stringify(report, null, 2));
console.log(`\nIPAD VERIFICATION: ${report.steps.filter(s => s.ok).length}/${report.steps.length} passed, errors=${report.errors.length}`);
process.exit(failures || report.errors.length ? 1 : 0);
