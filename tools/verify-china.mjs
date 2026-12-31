// Browser verification for 中国深空 · 山海问天 (Z01 羲和·追星, Z02 玄女·采石, Z03 女娲·归壤).
// Covers real clicks, real CDP touch (Input.dispatchTouchEvent), multi-touch & pointercancel safety,
// all three sampling modes, low-lift failure + hover fallback, manual two-station return planning,
// separation cinematic, reentry prep modes & live trim slider, mid-flight 85 km auto-pause rescue,
// miss_site failure + retry-only-reentry, guide refill from both plan and ready stages, true atmospheric
// skip + two trim windows, poster rendering & PNG download, and iPad portrait/landscape/split + phone layout.
//   node tools/verify-china.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from './lib/cdp.mjs';
import { touchTap, touchDrag } from './lib/touch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '..');
const PAGE = pathToFileURL(path.join(root, 'index.html')).href;
const OUT = path.join(root, 'evidence', 'china-review');
fs.mkdirSync(OUT, { recursive: true });
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
const report = { date: new Date().toISOString(), steps: [], errors: [] };
let failures = 0;

const ck = (c, m) => { if (!c) throw new Error(m); };
const state = cdp => cdp.eval('window.__GS.state()');
const cn = cdp => cdp.eval('window.__GS.chinaState()');
const shot = (cdp, name) => cdp.shot(path.join(OUT, name + '.png'));

async function step(name, fn) {
  const t0 = Date.now();
  try {
    const info = await fn();
    report.steps.push({ name, ok: true, ms: Date.now() - t0, info: info ?? null });
    console.log('ok   ', name, info ? JSON.stringify(info).slice(0, 210) : '');
  } catch (e) {
    failures++;
    report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(e && e.message || e) });
    console.log('FAIL ', name, '\n      ', e && e.stack || e);
  }
}

async function openFresh(cdp, query = '') {
  await cdp.goto(PAGE + '?muted=1&reset=1' + (query ? '&' + query : ''));
  for (let i = 0; i < 50; i++) { await sleep(80); if (await cdp.eval('!!window.__GS')) break; }
  await sleep(350);
}

async function assertHealthy(cdp, label) {
  const m = await cdp.eval(`({ booted: !!window.__GS, toast: document.querySelector('#toast') ? document.querySelector('#toast').textContent : '', brokenToast: document.querySelector('#toast') ? document.querySelector('#toast').textContent.indexOf('出了点问题') : -1 })`);
  ck(m.booted, label + ': window.__GS missing');
  ck(m.brokenToast === -1, label + ': game loop reported crash toast: ' + m.toast);
}

/** Generic skip-forward loop for classic levels (Z01). */
async function classicToResult(cdp, maxMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    const st = await state(cdp);
    if (st.screen === 'result') { await sleep(250); return st; }
    ck(Date.now() - t0 < maxMs, 'classic flight did not reach result: ' + JSON.stringify({ screen: st.screen, level: st.level, outcome: st.outcome, toast: await cdp.eval(`document.querySelector('#toast').textContent`) }));
    await cdp.eval('window.__GS.skip()');
    await sleep(140);
  }
}

async function sampleToResult(cdp, maxMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    const st = await state(cdp), cs = await cn(cdp);
    if (st.screen === 'result') { await sleep(250); return { st, cs }; }
    ck(Date.now() - t0 < maxMs, 'sample flight did not reach result: ' + JSON.stringify({ screen: st.screen, cs, toast: await cdp.eval(`document.querySelector('#toast').textContent`) }));
    await cdp.eval('window.__GS.skip()');
    await sleep(130);
  }
}

/** Drives Z03 transfer from 'plan' (already launched or calls launch) until reentry prep ('ready'). */
async function z03ToReady(cdp, opts = {}) {
  const t0 = Date.now(), picked = { s1: null, s2: null };
  let sepShot = false;
  for (;;) {
    const st = await state(cdp), cs = await cn(cdp);
    ck(Date.now() - t0 < (opts.maxMs || 60000), 'Z03 did not reach ready stage: ' + JSON.stringify({ screen: st.screen, cs, toast: await cdp.eval(`document.querySelector('#toast').textContent`) }));
    if (cs && cs.stage === 'ready' && st.screen === 'aim') { await sleep(300); return { st, cs, picked }; }
    if (cs && cs.panelKind === 'station1' && opts.viaFastSkipS1) {
      if (opts.shotPrefix) await shot(cdp, opts.shotPrefix + '-station1');
      // Flight buttons are hidden while the decision modal is up (clean modal design); player uses S / Esc keys.
      ck(await cdp.eval(`getComputedStyle(document.querySelector('#flightCtl')).display === 'none'`), 'flight controls hidden while station modal is open');
      await cdp.key('s', 'KeyS', 83); await sleep(350);
      const afterSkip = await cn(cdp);
      ck(afterSkip.panelKind === null && afterSkip.done1 === true && afterSkip.corrections === 0, 'fast-forward on open station1 marks done without burn/reopen loop: ' + JSON.stringify({ panel: afterSkip.panelKind, done1: afterSkip.done1, corr: afterSkip.corrections }));
      await sleep(250);
      ck((await cn(cdp)).panelKind === null, 'station1 does not reopen after being skipped by ⏩');
      picked.s1 = 'skip'; continue;
    }
    if (cs && cs.panelKind === 'station1') {
      if (opts.shotPrefix && !picked.s1) await shot(cdp, opts.shotPrefix + '-station1');
      const idx = opts.s1 != null ? opts.s1 : 0;
      await cdp.clickSelector(`#chinaPanel [data-cn-cmd="pickOpt"][data-cn-val="${idx}"]`);
      picked.s1 = idx; await sleep(250);
    } else if (cs && cs.panelKind === 'station2') {
      if (opts.shotPrefix && picked.s2 == null) await shot(cdp, opts.shotPrefix + '-station2');
      const idx = opts.s2 != null ? opts.s2 : 0;
      await cdp.clickSelector(`#chinaPanel [data-cn-cmd="pickOpt"][data-cn-val="${idx}"]`);
      picked.s2 = idx; await sleep(250);
    } else if (cs && cs.stage === 'sep') {
      if (opts.shotPrefix && !sepShot && cs.sepT > 1.0) { await shot(cdp, opts.shotPrefix + '-separation'); sepShot = true; }
      await sleep(120);
    } else if (cs && cs.stage === 'plan') {
      await cdp.eval('window.__GS.launch()'); await sleep(200);
    } else {
      if (opts.shotPrefix && cs && cs.stage === 'transfer' && !picked._trShot) { await shot(cdp, opts.shotPrefix + '-transfer-flight'); picked._trShot = true; }
      await cdp.eval('window.__GS.skip()'); await sleep(160);
    }
  }
}

/** Drives Z03 reentry playback to result; onTrim(cs) returns 'keep' | 'apply' | 'noop' (leave open). */
async function reentryToResult(cdp, opts = {}) {
  const t0 = Date.now(), seenTrims = [];
  for (;;) {
    const st = await state(cdp), cs = await cn(cdp);
    ck(Date.now() - t0 < (opts.maxMs || 60000), 'reentry did not reach result: ' + JSON.stringify({ screen: st.screen, cs, toast: await cdp.eval(`document.querySelector('#toast').textContent`) }));
    if (st.screen === 'result') { await sleep(250); return { st, cs, seenTrims }; }
    if (cs && cs.panelKind === 'trim') {
      const kind = cs.panelTrimKind;
      const action = opts.onTrim ? await opts.onTrim(cs, seenTrims.length) : 'keep';
      if (action !== 'noop') {
        seenTrims.push({ kind, action });
        await cdp.clickSelector(`#chinaPanel [data-cn-cmd="${action === 'apply' ? 'applyTrim' : 'keepTrim'}"]`);
        await sleep(200);
        continue;
      }
    }
    await cdp.eval('window.__GS.skip()');
    await sleep(130);
  }
}

async function setRange(cdp, sel, value) {
  await cdp.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}); r.value = ${JSON.stringify(String(value))}; r.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(150);
}

async function touchSlider(cdp, sel, frac) {
  const box = await cdp.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  const x0 = box.x + box.w * 0.5, x1 = box.x + box.w * Math.max(0.02, Math.min(0.98, frac));
  await touchDrag(cdp, x0, box.y, x1, box.y, 10);
  return cdp.eval(`document.querySelector(${JSON.stringify(sel)}).value`);
}

async function auditChinaHud(cdp, label, opts = {}) {
  return cdp.eval(`((label, opts) => {
    const isTouch = document.body.classList.contains('t-mode') || document.body.classList.contains('m-mode');
    const minH = document.body.classList.contains('t-mode') ? 43.5 : (document.body.classList.contains('m-mode') ? 39 : 0);
    const vis = e => { const cs = getComputedStyle(e), r = e.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 2 && r.height > 2; };
    const rect = e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
    const boxes = [];
    for (const s of ['#topbar', '#statusChip', '.mission', '#btnMenu', '#btnGuide', '#btnSound', '#chinaCtl .cn-route', '#chinaCtl .cn-mode', '#chinaCtl .cn-bar', '#chinaCtl .cn-fine', '#chinaCtl .cn-re-badges', '.aim-actions', '#flightCtl', '#flightCtl button']) {
      document.querySelectorAll(s).forEach(e => { if (vis(e) && !e.closest('#chinaPanel')) boxes.push({ name: e.id ? '#' + e.id : s, el: e, r: rect(e) }); });
    }
    const leaves = boxes.filter(a => !boxes.some(b => a !== b && a.el.contains(b.el)));
    const overlaps = [];
    for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i].r, b = leaves[j].r;
      const ox = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), oy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
      if (ox > 1.5 && oy > 1.5) overlaps.push(leaves[i].name + ' × ' + leaves[j].name + ' (' + Math.round(ox) + 'x' + Math.round(oy) + ')');
    }
    const tooSmall = [], outOfView = [];
    for (const e of document.querySelectorAll('#chinaCtl button, #chinaCtl input[type=range], .aim-actions button, #flightCtl button')) {
      if (!vis(e)) continue;
      const r = e.getBoundingClientRect(), name = e.id || e.textContent.slice(0, 10);
      if (isTouch && minH && r.height < minH && !e.matches('input[type=range]')) tooSmall.push(name + ' h=' + Math.round(r.height));
      if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) outOfView.push(name + ' ' + JSON.stringify(rect(e)));
    }
    let panelInfo = null;
    const p = document.querySelector('#chinaPanel');
    if (p && getComputedStyle(p).display !== 'none') {
      const r = rect(p), btns = [...p.querySelectorAll('button')].filter(vis);
      panelInfo = { r, buttons: btns.length, smallBtns: isTouch && minH ? btns.filter(b => b.getBoundingClientRect().height < minH).map(b => b.textContent.slice(0, 8)) : [], inX: r[0] >= -1 && r[2] <= innerWidth + 1, inY: r[1] >= -1 && r[3] <= innerHeight + 1 };
      if (!panelInfo.inX || !panelInfo.inY || panelInfo.smallBtns.length) overlaps.push('chinaPanel bounds/touch: ' + JSON.stringify(panelInfo));
    }
    const bd = document.querySelector('#bottomDock').getBoundingClientRect(), td = document.querySelector('#topDock').getBoundingClientRect();
    return { label, tMode: document.body.classList.contains('t-mode'), mMode: document.body.classList.contains('m-mode'), overlaps, tooSmall, outOfView, panelInfo, safeCanvasH: Math.round(bd.top - td.bottom) };
  })(${JSON.stringify(label)}, ${JSON.stringify(opts)})`);
}

// ============================================================================ PC desktop
await step('PC 标题页「中国深空」横幅 → Z01 简报（含 1.32 AU 尺度披露）→ 参考填入 → 通关 → 海报 → 下一关解锁进 Z02', async () => {
  const b = await launch({ width: 1280, height: 800 }), cdp = b.cdp;
  try {
    await openFresh(cdp);
    const banner = await cdp.eval(`document.querySelector('#btnTitleChina') ? { text: document.querySelector('#btnTitleChina').textContent, vis: getComputedStyle(document.querySelector('#btnTitleChina')).display !== 'none' } : null`);
    ck(banner && banner.vis && banner.text.includes('山海问天'), 'title China banner visible: ' + JSON.stringify(banner));
    await shot(cdp, '01-title-banner');
    await cdp.clickSelector('#btnTitleChina'); await sleep(350);
    let st = await state(cdp);
    ck(st.screen === 'brief' && st.level === 'Z01', 'banner opens Z01 brief: ' + JSON.stringify([st.screen, st.level]));
    const bt = await cdp.eval(`document.querySelector('#briefTitle').textContent + '|' + document.querySelector('#briefText').textContent`);
    ck(bt.includes('羲和') && bt.includes('1.32 AU') && bt.includes('天问二号'), 'Z01 brief myth + 1.32 AU disclosure: ' + bt.slice(0, 90));
    await shot(cdp, '02-z01-brief');
    await cdp.clickSelector('#btnBriefGo'); await sleep(400);
    st = await state(cdp);
    ck(st.screen === 'aim' && st.level === 'Z01' && st.previewKind !== 'ok', 'Z01 planning opens, default aim not auto-win: ' + st.previewKind);
    // real canvas drag on Earth changes aim
    const e0 = await cdp.eval('window.__GS.earthScreen()');
    await cdp.drag(e0[0], e0[1], e0[0] + 55, e0[1] - 40, 8); await sleep(250);
    const stDrag = await state(cdp);
    ck(stDrag.dv > 0.5, 'canvas mouse drag sets burn dv: ' + stDrag.dv);
    // guide refill restores solver reference
    await cdp.clickSelector('#btnGuide'); await sleep(250);
    ck((await state(cdp)).modal === 'scrGuide', 'guide opens via H button');
    await cdp.clickSelector('#btnGuideRefill'); await sleep(500);
    st = await state(cdp);
    ck(st.modal == null && st.previewKind === 'ok', 'Z01 reference fill yields green preview: ' + st.previewKind + ' ' + st.status);
    await shot(cdp, '03-z01-green-plan');
    await cdp.clickSelector('#btnLaunch'); await sleep(500);
    await classicToResult(cdp, 30000);
    const res = await cdp.eval(`({ verdict: document.querySelector('#resVerdict').textContent, stars: document.querySelector('#resStars').textContent, poster: getComputedStyle(document.querySelector('#resPostcard')).display, btnPoster: getComputedStyle(document.querySelector('#btnPoster')).display, next: getComputedStyle(document.querySelector('#btnNext')).display, pngLen: document.querySelector('#postcardCv').toDataURL('image/png').length })`);
    ck(res.verdict === '羲和追星 · 与天同速' && res.stars === '★★★', 'Z01 wins with myth title & 3 stars: ' + JSON.stringify(res));
    ck(res.poster !== 'none' && res.btnPoster !== 'none' && res.pngLen > 15000, 'Z01 China poster rendered non-blank: ' + res.pngLen);
    ck(res.next !== 'none', 'Z01 next button shown');
    await shot(cdp, '04-z01-result-poster');
    // poster download path
    await cdp.eval(`(() => { window.__dl = null; navigator.canShare = () => false; window.__origAClick = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function() { if (this.download) { window.__dl = { name: this.download, size: this.href.length }; return; } return window.__origAClick.apply(this, arguments); }; })()`);
    await cdp.clickSelector('#btnPoster');
    for (let i = 0; i < 30; i++) { if (await cdp.eval('!!window.__dl')) break; await sleep(100); }
    const dl = await cdp.eval('window.__dl');
    await cdp.eval('HTMLAnchorElement.prototype.click = window.__origAClick');
    ck(dl && dl.name.includes('山海问天') && dl.size > 15000, 'poster download produces PNG named 山海问天: ' + JSON.stringify(dl));
    await cdp.clickSelector('#btnNext'); await sleep(350);
    st = await state(cdp);
    ck(st.level === 'Z02' && st.screen === 'brief', 'Z01 next goes to Z02 (unlocked by track): ' + JSON.stringify([st.level, st.screen]));
    await assertHealthy(cdp, 'Z01');
    return { z01: res.verdict, stars: res.stars, posterBytesB64: res.pngLen, download: dl.name };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('PC Z02 玄女·采石：画布拖拽/取消回滚、复飞推力过低失败、备选悬停救援、三种方案各拿三星', async () => {
  const b = await launch({ width: 1280, height: 800 }), cdp = b.cdp;
  try {
    // unlock Z01 via reference first so Z02 is legitimately unlocked in save
    await openFresh(cdp, 'level=Z01&nobrief=1');
    await cdp.clickSelector('#btnGuide'); await sleep(200); await cdp.clickSelector('#btnGuideRefill'); await sleep(350);
    await cdp.clickSelector('#btnLaunch'); await sleep(300); await classicToResult(cdp);
    await cdp.eval('window.__GS.open("Z02")'); await sleep(350);
    let st = await state(cdp);
    if (st.screen === 'brief') { await cdp.clickSelector('#btnBriefGo'); await sleep(350); }
    st = await state(cdp);
    ck(st.screen === 'aim' && st.china && st.china.phase === 'plan', 'Z02 opens in sample plan: ' + JSON.stringify(st.china));
    await shot(cdp, '05-z02-plan-default');

    // canvas relative drag changes vx/vy; pointer cancel restores them (no fuel/state corruption)
    const before = await cn(cdp);
    const cv = await cdp.eval(`(() => { const r = document.querySelector('#scene').getBoundingClientRect(); return [r.left + r.width * 0.5, r.top + r.height * 0.42]; })()`);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cv[0], y: cv[1], id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cv[0] + 40, y: cv[1] - 30, id: 1 }] });
    await sleep(150);
    const mid = await cn(cdp);
    // second finger touches elsewhere while first is active: must NOT hijack the drag origin
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cv[0] + 40, y: cv[1] - 30, id: 1 }, { x: 80, y: 250, id: 2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cv[0] + 40, y: cv[1] - 30, id: 1 }, { x: 500, y: 600, id: 2 }] });
    await sleep(120);
    const duringTwo = await cn(cdp);
    ck(Math.abs(duringTwo.vx - mid.vx) < 0.01 && Math.abs(duringTwo.vy - mid.vy) < 0.01, 'second finger never steals sampling vector: ' + JSON.stringify([mid.vx, duringTwo.vx]));
    // cancel finger 2 (still keep 1? dispatch touchCancel cancels all) -> vector restored to pre-drag
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }); await sleep(150);
    const afterCancel = await cn(cdp);
    ck(Math.abs(afterCancel.vx - before.vx) < 0.01 && Math.abs(afterCancel.vy - before.vy) < 0.01, 'touchCancel rolls back vector to pre-drag: ' + JSON.stringify([before.vx, afterCancel.vx]));
    ck(before.vx !== mid.vx, 'drag before cancel actually changed vector: ' + before.vx + ' -> ' + mid.vx);

    // low lift-off: use reference for touch then drop lift to 20 cm/s -> lift_reentry failure on result card
    await cdp.clickSelector('#btnGuide'); await sleep(200);
    ck(await cdp.eval(`document.querySelector('#btnGuideRefill').textContent`).then(t => t.includes('三星参考')), 'Z02 guide refill button labelled for sample reference');
    await cdp.clickSelector('#btnGuideRefill'); await sleep(300);
    ck((await cn(cdp)).outcome.success === true, 'Z02 touch reference preview succeeds');
    await setRange(cdp, '#cnLiftRange', 20);
    const lowLiftPlan = await cn(cdp);
    ck(lowLiftPlan.outcome.success === false, 'lift=20 cm/s makes reference re-fail in preview: ' + lowLiftPlan.outcome.reason);
    await cdp.clickSelector('#btnLaunch'); await sleep(250);
    await sampleToResult(cdp);
    const lowVerdict = await cdp.eval(`document.querySelector('#resVerdict').textContent`);
    const altTxt = await cdp.eval(`document.querySelector('#btnResAlt').textContent`);
    ck(lowVerdict === '取样虽成 · 复飞未脱' && altTxt.includes('悬停'), 'low-lift failure names lift-off problem + offers hover fallback: ' + lowVerdict + ' | ' + altTxt);
    await shot(cdp, '06-z02-lowlift-fail');

    // alt button switches to hover reference and returns to plan
    await cdp.clickSelector('#btnResAlt'); await sleep(300);
    const altState = await cn(cdp);
    ck(altState.phase === 'plan' && altState.mode === 'hover' && altState.outcome.success, 'fallback button puts player in hover reference plan: ' + JSON.stringify(altState));

    const won = {};
    for (const m of ['touch', 'hover', 'anchor']) {
      await cdp.clickSelector(`#chinaCtl [data-cn-cmd="mode"][data-cn-val="${m}"]`); await sleep(180);
      await cdp.clickSelector('#btnGuide'); await sleep(200);
      await cdp.clickSelector('#btnGuideRefill'); await sleep(250);
      const planCs = await cn(cdp);
      ck(planCs.mode === m && planCs.outcome.success === true, `guide fills ${m} reference and preview wins`);
      await shot(cdp, `07-z02-${m}-plan`);
      await cdp.clickSelector('#btnLaunch'); await sleep(350);
      const { cs } = await sampleToResult(cdp);
      const card = await cdp.eval(`({ verdict: document.querySelector('#resVerdict').textContent, stars: document.querySelector('#resStars').textContent, cap: document.querySelector('#postcardCap').textContent, png: document.querySelector('#postcardCv').toDataURL('image/png').length, nextVis: getComputedStyle(document.querySelector('#btnNext')).display })`);
      ck(cs.outcome.success === true && card.stars === '★★★' && card.png > 15000, `${m} earns 3 stars + poster: ` + JSON.stringify(card));
      await shot(cdp, `08-z02-${m}-result`);
      won[m] = { quality: cs.quality, verdict: card.verdict, nextVis: card.nextVis };
      if (m !== 'anchor') {
        // proceed to Z02 plan again via retry (which toPlan(false) preserves mode) or reopen
        await cdp.clickSelector('#btnRetry'); await sleep(300);
      }
    }
    // finish with anchor on result; open Z03 next? Z03 unlocks because Z02 completed
    const saved = await cdp.eval(`JSON.parse(localStorage.getItem('gravity-sling.save'))`);
    ck(saved.progress.Z02.stars === 3 && saved.china && saved.china.feats.includes('gather'), 'save records Z02 3 stars + 五色入舱 feat: ' + JSON.stringify(saved.china.feats));
    await assertHealthy(cdp, 'Z02');
    return won;
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('PC Z03 女娲·归壤：手动两站修正（实时 v₀/γ 预览与选档）→ 分离演出 → 85 km 自动配平窗口中途救场', async () => {
  const b = await launch({ width: 1280, height: 800 }), cdp = b.cdp;
  try {
    // Unlock Z01 & Z02 via legitimate reference plays (also verifies cross-level unlock chain)
    await openFresh(cdp, 'level=Z01');
    if ((await state(cdp)).screen === 'brief') { await cdp.clickSelector('#btnBriefGo'); await sleep(250); }
    await cdp.clickSelector('#btnGuide'); await sleep(180); await cdp.clickSelector('#btnGuideRefill'); await sleep(300);
    await cdp.clickSelector('#btnLaunch'); await sleep(250); await classicToResult(cdp);
    await cdp.eval('window.__GS.open("Z02")'); await sleep(300);
    if ((await state(cdp)).screen === 'brief') { await cdp.clickSelector('#btnBriefGo'); await sleep(250); }
    await cdp.clickSelector('#btnGuide'); await sleep(180); await cdp.clickSelector('#btnGuideRefill'); await sleep(250);
    await cdp.clickSelector('#btnLaunch'); await sleep(250); await sampleToResult(cdp);
    await cdp.clickSelector('#btnNext'); await sleep(350);
    let st = await state(cdp);
    ck(st.level === 'Z03' && st.screen === 'brief', 'Z03 unlocked after Z02 and brief opens: ' + JSON.stringify([st.level, st.screen]));
    const btxt = await cdp.eval(`document.querySelector('#briefTitle').textContent + ' | ' + document.querySelector('#briefText').textContent`);
    ck(btxt.includes('女娲') && btxt.includes('311P') && btxt.includes('返回舱'), 'Z03 brief covers myth, capsule separation and 311P: ' + btxt.slice(0, 100));
    await shot(cdp, '09-z03-brief');
    await cdp.clickSelector('#btnBriefGo'); await sleep(350);

    // Default manual plan: interface reachable but default glide fails -> amber honest preview
    let cs = await cn(cdp);
    ck(cs.stage === 'plan' && cs.planKind === 'manual' && cs.previewSuccess === false, 'default plan preview honestly reports reentry failure: ' + JSON.stringify({ v0: cs.v0, g: cs.gamma, previewSuccess: cs.previewSuccess }));
    const planStatus = await cdp.eval(`document.querySelector('#statusChip').textContent`);
    ck(planStatus.includes('不过关') && planStatus.includes('过载'), 'plan status explains overload cause: ' + planStatus);
    await shot(cdp, '10-z03-plan-default-amber');

    // Route preset button "大气跳跃路线" turns line green (planReSim succeeds)
    await cdp.clickSelector('#chinaCtl [data-cn-cmd="route"][data-cn-val="skip"]'); await sleep(300);
    cs = await cn(cdp);
    ck(cs.previewSuccess === true && cs.reMode === 'skip', 'skip preset makes full-chain preview green: ' + cs.previewSuccess);
    await shot(cdp, '11-z03-plan-skip-green');
    await cdp.clickSelector('#chinaCtl [data-cn-cmd="route"][data-cn-val="manual"]'); await sleep(250);

    // Launch manual transfer; stations pop in real playback. Pick s1=0 (不点火), s2=6 (γ≈2.55° shallow glide).
    await cdp.clickSelector('#btnLaunch'); await sleep(300);
    const tReady = await z03ToReady(cdp, { s2: 6, viaFastSkipS1: true, shotPrefix: '12-z03-manual' });
    cs = tReady.cs;
    ck(tReady.picked.s1 === 'skip' && tReady.picked.s2 === 6 && Math.abs(cs.gamma - 2.5496) < 0.02, 'station1 fast-skip (no burn) + station2 option 6 landed at γ≈2.55°: ' + JSON.stringify({ g: cs.gamma, v0: cs.v0 }));
    ck(cs.reMode === 'glide' && cs.previewSuccess === false && cs.landX > 1280, 'shallow entry in default glide misses corridor in live preview: landX=' + Math.round(cs.landX));
    await shot(cdp, '13-z03-ready-miss-prediction');

    // Switch modes on ready page: ballistic disables slider; skip mode green for this entry at 0.65? then back to glide
    await cdp.clickSelector('#chinaCtl [data-cn-cmd="mode"][data-cn-val="ballistic"]'); await sleep(200);
    ck(await cdp.eval(`document.querySelector('#cnReTrimRange').disabled === true`) && (await cn(cdp)).reMode === 'ballistic', 'ballistic mode disables trim slider');
    await cdp.clickSelector('#chinaCtl [data-cn-cmd="mode"][data-cn-val="glide"]'); await sleep(200);
    cs = await cn(cdp);
    ck(cs.reMode === 'glide' && cs.reTrim === 0.45 && cs.previewSuccess === false, 'switching back to glide restores default trim 0.45 and red preview');

    // Launch reentry DESPITE red preview -> fly to 85 km auto-pause -> rescue live by slider!
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    ck((await cn(cdp)).stage === 'reentry', 'reentry starts even with warning preview (player freedom)');
    // wait for first auto trim pause at heat window
    const t0 = Date.now();
    for (;;) {
      cs = await cn(cdp);
      if (cs.panelKind === 'trim') break;
      ck(Date.now() - t0 < 15000, 'auto heat-window trim pause did not fire: ' + JSON.stringify(cs));
      await sleep(100);
    }
    const beforeSummary = await cdp.eval(`document.querySelector('#cnPanelSummary').textContent + '|' + document.querySelector('#cnPanelSummary').className`);
    ck(cs.panelTrimKind === 'heat' && beforeSummary.includes('✗'), 'heat auto-pause opens with failing prediction: ' + beforeSummary);
    // real mouse drag on panel slider toward ~0.1 (+10 on -100..100 scale -> fraction 0.55)
    const box = await cdp.eval(`(() => { const r = document.querySelector('#cnPanelTrimRange').getBoundingClientRect(); return [r.left, r.top + r.height / 2, r.width]; })()`);
    await cdp.drag(box[0] + box[2] * 0.725, box[1], box[0] + box[2] * 0.55, box[1], 10); await sleep(200);
    const afterSummary = await cdp.eval(`document.querySelector('#cnPanelSummary').textContent + '|' + document.querySelector('#cnPanelTrimOut').textContent + '|' + document.querySelector('#cnPanelSummary').className`);
    await shot(cdp, '14-z03-trim-rescue-panel');
    ck(afterSummary.includes('ok') && afterSummary.includes('✓ 落入回收区'), 'dragging trim slider flips mid-flight prediction to success: ' + afterSummary);
    await cdp.clickSelector('#chinaPanel [data-cn-cmd="applyTrim"]'); await sleep(250);
    cs = await cn(cdp);
    ck(cs.reTrims === 1 && cs.playing === true && cs.panelKind === null, 'applied mid-flight trim resumes flight with 1 trim used');
    // Test manual pause (⏸) mid-descent before chute: opens trim panel with kind 'manual'
    await sleep(600);
    await cdp.clickSelector('#btnPause'); await sleep(200);
    cs = await cn(cdp);
    ck(cs.panelKind === 'trim' && cs.panelTrimKind === 'manual' && cs.playing === false, 'manual ⏸ during unchuted descent opens trim adjustment panel: ' + cs.panelTrimKind);
    await cdp.clickSelector('#chinaPanel [data-cn-cmd="keepTrim"]'); await sleep(200);
    ck((await cn(cdp)).playing === true, 'keepTrim resumes flight');
    // finish via skip button (jumps remaining segments, no more unused auto-pauses block because onTrim auto-keeps)
    const done = await reentryToResult(cdp, { onTrim: () => 'keep' });
    const card = await cdp.eval(`({ verdict: document.querySelector('#resVerdict').textContent, stars: document.querySelector('#resStars').textContent, txt: document.querySelector('#resText').textContent, feats: JSON.parse(localStorage.getItem('gravity-sling.save')).china.feats })`);
    ck(done.cs.outcome && done.cs.outcome.success === true && card.verdict.includes('女娲归壤') && card.feats.includes('return'), 'mid-flight trim rescue lands in corridor and earns Z03 completion: ' + JSON.stringify(card));
    await shot(cdp, '15-z03-rescued-result');
    await assertHealthy(cdp, 'Z03 rescue');
    return { entry: { v0: +cs.v0.toFixed(3), gamma: +cs.gamma.toFixed(3) }, rescuedLandX: Math.round(done.cs.outcome.landX), verdict: card.verdict, stars: card.stars };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('PC Z03 失败与双路线恢复：落点偏走廊（保持原值不调配平）→「只重调再入配平」直达准备页 → 指南在准备页一键填入跳跃/滑翔参考并通关', async () => {
  const b = await launch({ width: 1280, height: 800 }), cdp = b.cdp;
  try {
    await openFresh(cdp, 'level=Z03&nobrief=1');
    // Default manual plan: uncorrected γ=7.06 with glide trim 0.45 -> overload failure, faster path to failure card.
    // Even cleaner deterministic miss_site: manual preset pick s1=0 s2=6 then keep trim.
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    await z03ToReady(cdp, { s1: 0, s2: 6 });
    const v0First = (await cn(cdp)).v0;
    // Launch and keep original trim through all auto windows -> miss_site at x≈1332
    await cdp.clickSelector('#btnLaunch'); await sleep(250);
    await reentryToResult(cdp, { onTrim: () => 'keep' });
    const failCard = await cdp.eval(`({ verdict: document.querySelector('#resVerdict').textContent, retry: document.querySelector('#btnRetry').textContent, alt: document.querySelector('#btnResAlt').textContent, txt: document.querySelector('#resText').textContent })`);
    ck(failCard.verdict.includes('偏离指定回收区') && failCard.retry === '只重调再入配平' && failCard.alt === '回到轨道修正', 'miss_site failure card labels retry as reentry-only: ' + JSON.stringify(failCard));
    ck(failCard.txt.includes('x=') && failCard.txt.includes('880') , 'failure text states actual x and target corridor: ' + failCard.txt.slice(0, 140));
    await shot(cdp, '16-z03-miss-site-fail');

    // Retry-only-reentry returns directly to ready with identical v0/γ (no deep-space refly)
    await cdp.clickSelector('#btnRetry'); await sleep(350);
    let cs = await cn(cdp);
    ck(cs.stage === 'ready' && Math.abs(cs.v0 - v0First) < 1e-6 && cs.previewSuccess === false, '只重调再入配平 returns to ready with same entry v0: ' + cs.v0 + ' vs ' + v0First);

    // From ready stage open guide -> click alt (跳跃三星示例) -> should apply directly into ready with previewSuccess=true
    await cdp.clickSelector('#btnGuide'); await sleep(250);
    ck(await cdp.eval(`getComputedStyle(document.querySelector('#btnGuideAlt')).display !== 'none'`), 'guide shows alt reference button on Z03');
    await shot(cdp, '17-z03-guide-buttons');
    await cdp.clickSelector('#btnGuideAlt'); await sleep(400);
    cs = await cn(cdp);
    ck((await state(cdp)).modal == null && cs.stage === 'ready' && cs.reMode === 'skip' && Math.abs(cs.reTrim - 0.8) < 1e-6 && cs.previewSuccess === true, 'alt guide reference works directly from ready stage: ' + JSON.stringify({ stage: cs.stage, reMode: cs.reMode, trim: cs.reTrim, ok: cs.previewSuccess }));

    // Launch skip reentry from this ready state: handle heat & skipOut pauses by keeping 0.8 -> real atmospheric skip -> 3 stars
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    const seenKinds = [];
    let plasmaShot = false;
    const t0 = Date.now();
    for (;;) {
      const st = await state(cdp); cs = await cn(cdp);
      if (st.screen === 'result') break;
      ck(Date.now() - t0 < 60000, 'skip route timed out: ' + JSON.stringify(cs));
      if (cs.panelKind === 'trim') {
        seenKinds.push(cs.panelTrimKind);
        await cdp.clickSelector('#chinaPanel [data-cn-cmd="keepTrim"]'); await sleep(200); continue;
      }
      // Capture an in-atmosphere plasma screenshot once
      if (cs.stage === 'reentry' && cs.skips === 0 && !plasmaShot && await cdp.eval(`document.querySelector('#statusChip').textContent.includes('高热区')`)) {
        plasmaShot = true; await shot(cdp, '18-z03-plasma-entry');
      }
      await cdp.eval('window.__GS.skip()'); await sleep(120);
    }
    const skipCard = await cdp.eval(`({ verdict: document.querySelector('#resVerdict').textContent, stars: document.querySelector('#resStars').textContent, badge: JSON.parse(localStorage.getItem('gravity-sling.save')).china.records.Z03.badge, bestSkips: JSON.parse(localStorage.getItem('gravity-sling.save')).china.best.Z03.skips })`);
    ck(skipCard.verdict.includes('一跃九霄') && skipCard.stars === '★★★' && skipCard.badge === '跳跃归壤' && cs.skips >= 1 && skipCard.bestSkips >= 1, 'skip route physically leaves atmosphere (skips>=1) and earns 3 stars: ' + JSON.stringify(Object.assign({}, skipCard, { stateSkips: cs.skips, seenKinds })));
    ck(seenKinds.includes('heat') && seenKinds.includes('skip'), 'skip flight triggered BOTH heat-window and skip-out auto pauses: ' + JSON.stringify(seenKinds));
    await shot(cdp, '19-z03-skip-result');

    // Also test 滑翔三星参考 from plan stage via guide, and N-key progression on result
    await cdp.clickSelector('#btnResAlt'); await sleep(300); // alt on success loads other route into plan
    st: {
      const s2 = await state(cdp);
      if (s2.screen !== 'aim') { await cdp.eval('window.__GS.open("Z03")'); await sleep(300); }
      break st;
    }
    if ((await state(cdp)).screen === 'brief') { await cdp.clickSelector('#btnBriefGo'); await sleep(250); }
    await cdp.clickSelector('#btnGuide'); await sleep(200);
    await cdp.clickSelector('#btnGuideRefill'); await sleep(300);
    cs = await cn(cdp);
    ck(cs.stage === 'plan' && cs.previewSuccess === true && cs.reMode === 'glide', 'glide guide reference works from plan stage: ' + cs.previewSuccess);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    const r = await z03ToReady(cdp, {});
    ck(r.cs.previewSuccess === true, 'glide reference reentry ready preview green');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    const gDone = await reentryToResult(cdp, { onTrim: () => 'keep' });
    ck(gDone.cs.outcome.success === true, 'glide reference lands cleanly via playback');
    // Z03 is last in China track -> nextInTrack null -> hasNext false -> btnNext hidden
    const nxVis = await cdp.eval(`getComputedStyle(document.querySelector('#btnNext')).display`);
    ck(nxVis === 'none', 'Z03 last in China track hides 下一关 button');
    await assertHealthy(cdp, 'Z03 fail/retry/skip');
    return { missSiteRetryLabel: failCard.retry, pauseKinds: seenKinds, skipResult: skipCard.verdict, glideLanded: true };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('跨线隔离与星图筛选：G05→1-1 不被中国线打断；中国线内 Z01→Z02→Z03；星图「中国深空 / 逃逸主线 / 星际特别」筛选正确', async () => {
  const b = await launch({ width: 1280, height: 800 }), cdp = b.cdp;
  try {
    await openFresh(cdp);
    await cdp.clickSelector('#btnTitleMap'); await sleep(300);
    const all = await cdp.eval(`({ chapters: [...document.querySelectorAll('#chapters .chapter')].map(c => c.dataset.group + ':' + c.querySelector('h3').textContent), n: document.querySelectorAll('#chapters .lvl').length, sub: document.querySelector('#mapSub').textContent, z1Locked: document.querySelector('.lvl[data-id="Z01"]').classList.contains('locked'), z2Locked: document.querySelector('.lvl[data-id="Z02"]').classList.contains('locked') })`);
    ck(all.n === 19 && all.sub.includes('山海 0 / 9') && !all.z1Locked && all.z2Locked, 'map shows 19 levels, independent 山海 x/9 meter, Z01 open Z02 locked: ' + JSON.stringify({ n: all.n, sub: all.sub, z1: all.z1Locked, z2: all.z2Locked }));
    await cdp.clickSelector('#mapFilters [data-mfilter="china"]'); await sleep(200);
    const chOnly = await cdp.eval(`[...document.querySelectorAll('#chapters .chapter')].filter(c => getComputedStyle(c).display !== 'none').map(c => c.dataset.group)`);
    ck(chOnly.length === 1 && chOnly[0] === 'china', 'China filter shows only china group: ' + JSON.stringify(chOnly));
    await shot(cdp, '20-map-china-filter');
    await cdp.clickSelector('#mapFilters [data-mfilter="main"]'); await sleep(200);
    const mainGroups = await cdp.eval(`[...document.querySelectorAll('#chapters .chapter')].filter(c => getComputedStyle(c).display !== 'none').map(c => c.dataset.group)`);
    ck(mainGroups.every(g => g === 'main' || g === 'relay') && !mainGroups.includes('interstellar'), '主线 filter excludes interstellar & china: ' + JSON.stringify(mainGroups));
    await cdp.clickSelector('#mapFilters [data-mfilter="interstellar"]'); await sleep(200);
    const isGroups = await cdp.eval(`[...document.querySelectorAll('#chapters .chapter')].filter(c => getComputedStyle(c).display !== 'none').map(c => c.dataset.group)`);
    ck(isGroups.length === 1 && isGroups[0] === 'interstellar', 'interstellar filter keeps 第四章 intact: ' + JSON.stringify(isGroups));
    // Clicking a locked China level shows guidance toast instead of opening
    await cdp.clickSelector('#mapFilters [data-mfilter="china"]'); await sleep(150);
    await cdp.clickSelector('.lvl[data-id="Z03"]'); await sleep(200);
    ck((await state(cdp)).screen === 'map', 'locked Z03 stays on map');
    // Classic Z01 brief prev/next labels follow China track (prev hidden on Z01, next Z02 locked label)
    await cdp.clickSelector('.lvl[data-id="Z01"]'); await sleep(300);
    const nav = await cdp.eval(`({ prev: getComputedStyle(document.querySelector('#btnBriefPrev')).display, next: document.querySelector('#btnBriefNext').textContent })`);
    ck(nav.prev === 'none' && nav.next.includes('未解锁') && nav.next.includes('Z02'), 'Z01 brief nav stays inside China track: ' + JSON.stringify(nav));
    await assertHealthy(cdp, 'map filters');
    return { groups: all.chapters.length, unlockedPolicy: 'independent' };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

// ============================================================================ iPad real touch & layout
async function launchIPad(w, h) {
  const b = await launch({ width: w, height: h, mobile: true, dpr: 2 });
  await b.cdp.send('Emulation.setUserAgentOverride', { userAgent: IPAD_UA, platform: 'iPad' });
  await b.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  return b;
}
async function resizeIPad(cdp, w, h) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true });
  await sleep(850);
}

await step('iPad 真触控：标题横幅触控 → 星图筛选触控 → Z02 触控拖拽/滑块/方案按钮/发射/海报结算与通关', async () => {
  const b = await launchIPad(820, 1180), cdp = b.cdp;
  try {
    await openFresh(cdp);
    await touchTap(cdp, '#btnTitleChina'); await sleep(350);
    ck((await state(cdp)).level === 'Z01', 'touch on title banner opens Z01');
    await touchTap(cdp, '#btnBriefBack'); await sleep(300); // back to map
    if ((await state(cdp)).screen !== 'map') { await cdp.eval('window.__GS.map()'); await sleep(300); }
    await touchTap(cdp, '#mapFilters [data-mfilter="china"]'); await sleep(200);
    await touchTap(cdp, '.lvl[data-id="Z01"]'); await sleep(300);
    await touchTap(cdp, '#btnBriefGo'); await sleep(400);
    let a = await auditChinaHud(cdp, 'ipad-portrait-Z01');
    ck(a.tMode && !a.mMode && a.overlaps.length === 0 && a.tooSmall.length === 0, 'Z01 portrait HUD clean: ' + JSON.stringify(a));
    // open Z02 directly after marking Z01 complete via legitimate reference run on this save? faster: play Z01 with touch
    await cdp.eval(`(() => { document.querySelector('#btnGuide').click(); })()`);
    await sleep(200);
    await touchTap(cdp, '#btnGuideRefill'); await sleep(300);
    await touchTap(cdp, '#btnLaunch'); await sleep(200);
    await classicToResult(cdp);
    a = await auditChinaHud(cdp, 'ipad-portrait-Z01-result'); // Z01 result card check below
    const rcFit = await cdp.eval(`(() => { const b = document.querySelector('#resultCard').getBoundingClientRect(), btn = document.querySelector('#btnNext').getBoundingClientRect(); return { cardIn: b.top >= -1 && b.bottom <= innerHeight + 1, nextVis: getComputedStyle(document.querySelector('#btnNext')).display !== 'none', nextInView: btn.top >= 0 && btn.bottom <= innerHeight, nextH: btn.height, png: document.querySelector('#postcardCv').toDataURL('image/png').length }; })()`);
    ck(rcFit.nextVis && rcFit.nextH >= 44 && rcFit.png > 15000, 'Z01 result on iPad portrait has >=44px next button & poster: ' + JSON.stringify(rcFit));
    await touchTap(cdp, '#btnNext'); await sleep(350); // opens Z02 brief (unlocked!)
    ck((await state(cdp)).level === 'Z02', 'Z02 unlocked on iPad via Z01 next');
    await touchTap(cdp, '#btnBriefGo'); await sleep(400);
    a = await auditChinaHud(cdp, 'ipad-portrait-Z02');
    ck(a.tMode && a.overlaps.length === 0 && a.tooSmall.length === 0 && a.outOfView.length === 0 && a.safeCanvasH > 160, 'Z02 iPad portrait HUD has zero overlap & >=44px controls: ' + JSON.stringify(a));
    await shot(cdp, '21-ipad-portrait-z02-plan');

    // real touch slider drag on lift range
    const liftBefore = (await cn(cdp)).lift;
    await touchSlider(cdp, '#cnLiftRange', 0.15);
    const liftAfter = (await cn(cdp)).lift;
    ck(liftAfter !== liftBefore, 'touch drag on lift slider changes lift: ' + liftBefore + ' -> ' + liftAfter);
    // real touch on mode button
    await touchTap(cdp, '#cnM_anchor'); await sleep(200);
    ck((await cn(cdp)).mode === 'anchor', 'touch tap selects 附着 mode');

    // real touch drag on canvas changes vector
    const v0 = await cn(cdp), c0 = await cdp.eval(`(() => { const td = document.querySelector('#topDock').getBoundingClientRect(), bd = document.querySelector('#bottomDock').getBoundingClientRect(); return [innerWidth * 0.5, (td.bottom + bd.top) * 0.5]; })()`);
    await touchDrag(cdp, c0[0], c0[1], c0[0] - 50, c0[1] - 40, 10);
    const v1 = await cn(cdp);
    ck(Math.abs(v1.vx - v0.vx) > 1 || Math.abs(v1.vy - v0.vy) > 1, 'real touch drag on Z02 canvas changes initial velocity: ' + JSON.stringify([[v0.vx, v0.vy], [v1.vx, v1.vy]]));

    // guide refill for anchor via touch -> fly to victory via real skip button touches
    await touchTap(cdp, '#btnGuide'); await sleep(250);
    await touchTap(cdp, '#btnGuideRefill'); await sleep(300);
    ck((await cn(cdp)).outcome.success === true, 'anchor reference via touch refill succeeds in preview');
    await touchTap(cdp, '#btnLaunch'); await sleep(300);
    for (let i = 0; i < 25 && (await state(cdp)).screen !== 'result'; i++) { await touchTap(cdp, '#btnSkip'); await sleep(150); }
    ck((await state(cdp)).screen === 'result', 'Z02 won via touch skip buttons on iPad');
    const fit = await cdp.eval(`(() => {
      const vis = e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return cs.display !== 'none' && r.width > 2; };
      const bad = [];
      for (const id of ['btnResMap', 'btnRetry', 'btnResAlt', 'btnPoster']) {
        const e = document.getElementById(id); if (!vis(e)) continue; e.scrollIntoView({ block: 'nearest' });
        const r = e.getBoundingClientRect();
        if (r.top < -1 || r.bottom > innerHeight + 1 || r.height < 43.5) bad.push(id + ':' + JSON.stringify([Math.round(r.top), Math.round(r.bottom), Math.round(r.height)]));
      }
      return bad;
    })()`);
    ck(fit.length === 0, 'Z02 result buttons on iPad portrait >=44px and reachable in view: ' + JSON.stringify(fit));
    await cdp.eval(`document.querySelector('#btnNext').scrollIntoView({ block: 'center' })`); await sleep(200);
    await shot(cdp, '22-ipad-portrait-z02-result');

    // Landscape & narrow split view checks on Z02 plan
    await touchTap(cdp, '#btnRetry'); await sleep(300); // back to plan in anchor
    await resizeIPad(cdp, 1180, 820);
    a = await auditChinaHud(cdp, 'ipad-landscape-Z02');
    ck(a.overlaps.length === 0 && a.outOfView.length === 0 && a.tooSmall.length === 0 && a.safeCanvasH > 150, 'Z02 iPad landscape clean: ' + JSON.stringify(a));
    await shot(cdp, '23-ipad-landscape-z02-plan');
    await resizeIPad(cdp, 640, 920); // narrow split view (t-mode via iPad UA)
    a = await auditChinaHud(cdp, 'ipad-split-Z02');
    ck(a.overlaps.length === 0 && a.outOfView.length === 0 && a.tooSmall.length === 0 && a.safeCanvasH > 120, 'Z02 iPad narrow split clean: ' + JSON.stringify(a));
    await shot(cdp, '24-ipad-split-z02-plan');
    await assertHealthy(cdp, 'iPad Z01/Z02');
    return { touchFlow: 'passed', layouts: ['820x1180', '1180x820', '640x920'], rcFit };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('iPad 真触控 · Z03 返回段：两站修正卡片、分离与再入准备滑块、配平弹窗触控滑块、重试按钮布局与触控通关', async () => {
  const b = await launchIPad(820, 1180), cdp = b.cdp;
  try {
    await openFresh(cdp, 'level=Z03&nobrief=1');
    await touchTap(cdp, '#chinaCtl [data-cn-cmd="route"][data-cn-val="manual"]'); await sleep(150);
    await touchTap(cdp, '#btnLaunch'); await sleep(300);
    // reach station 1 via touch fast-forward
    for (let i = 0; i < 30 && (await cn(cdp)).panelKind !== 'station1'; i++) { await touchTap(cdp, '#btnSkip'); await sleep(180); }
    ck((await cn(cdp)).panelKind === 'station1', 'station 1 panel reached via touch skip on iPad');
    let a = await auditChinaHud(cdp, 'ipad-portrait-station1');
    ck(a.overlaps.length === 0 && a.panelInfo && a.panelInfo.inX && a.panelInfo.inY && a.panelInfo.smallBtns.length === 0, 'station 1 panel fits iPad portrait with >=44px buttons: ' + JSON.stringify(a));
    await shot(cdp, '25-ipad-station1-panel');

    // rotate to landscape while panel is open -> still inside bounds and touch-pickable!
    await resizeIPad(cdp, 1180, 820);
    a = await auditChinaHud(cdp, 'ipad-landscape-station1');
    ck(a.overlaps.length === 0 && a.panelInfo && a.panelInfo.inX && a.panelInfo.inY && a.panelInfo.smallBtns.length === 0, 'station 1 panel survives rotation to landscape: ' + JSON.stringify(a));
    await shot(cdp, '26-ipad-landscape-station1');
    // touch pick option A1 (index 1) -> panel closes & v0 changes
    const vBefore = (await cn(cdp)).v0;
    await touchTap(cdp, '#chinaPanel [data-cn-cmd="pickOpt"][data-cn-val="1"]'); await sleep(300);
    const vAfterPick = (await cn(cdp)).v0;
    ck(Math.abs(vAfterPick - vBefore) > 1e-3 && (await cn(cdp)).panelKind === null, 'touch option A1 changes entry v0: ' + vBefore.toFixed(4) + ' -> ' + vAfterPick.toFixed(4));

    // rotate to narrow split (640x900) and hit station 2
    await resizeIPad(cdp, 640, 900);
    for (let i = 0; i < 30 && (await cn(cdp)).panelKind !== 'station2'; i++) { await touchTap(cdp, '#btnSkip'); await sleep(180); }
    ck((await cn(cdp)).panelKind === 'station2', 'station 2 panel reached in split view');
    a = await auditChinaHud(cdp, 'ipad-split-station2');
    ck(a.overlaps.length === 0 && a.panelInfo && a.panelInfo.inX && a.panelInfo.inY, 'station 2 panel clean in iPad split: ' + JSON.stringify(a));
    await shot(cdp, '27-ipad-split-station2');
    // pick option 1 (B1) so s1=A1, s2=B1 -> exact glide reference entry!
    await touchTap(cdp, '#chinaPanel [data-cn-cmd="pickOpt"][data-cn-val="1"]'); await sleep(300);

    // back to portrait, finish transfer to separation & ready
    await resizeIPad(cdp, 820, 1180);
    const tReadyIp = Date.now();
    while (Date.now() - tReadyIp < 30000) {
      const cs = await cn(cdp);
      if (cs.stage === 'ready' && (await state(cdp)).screen === 'aim') break;
      await touchTap(cdp, '#btnSkip'); await sleep(180);
    }
    let cs = await cn(cdp);
    ck(cs.stage === 'ready' && cs.previewSuccess === true && Math.abs(cs.v0 - 11.267107) < 0.01, 'manual touch picks A1+B1 produce reference glide entry and green ready preview: v0=' + cs.v0);
    a = await auditChinaHud(cdp, 'ipad-ready-glide');
    ck(a.overlaps.length === 0 && a.tooSmall.length === 0, 'ready page HUD clean on iPad portrait: ' + JSON.stringify(a));
    await shot(cdp, '28-ipad-ready-green');

    // Touch slider on ready page moves trim and updates preview
    const tr0 = cs.reTrim;
    await touchSlider(cdp, '#cnReTrimRange', 0.3); // -> ~ -0.4
    cs = await cn(cdp);
    ck(Math.abs(cs.reTrim - tr0) > 0.05, 'touch drag on ready trim slider updates reTrim: ' + tr0 + ' -> ' + cs.reTrim);
    // Restore green trim 0.55 via keyboard-free JS input? Use touch drag back to 0.775 (0.55 on -1..1 -> 0.775)
    await touchSlider(cdp, '#cnReTrimRange', 0.775);
    cs = await cn(cdp);
    ck(cs.previewSuccess === true, 'touch-restored trim gives green preview again (reTrim=' + cs.reTrim + ')');

    // Launch reentry via real touch on the launch button, then open manual trim panel via touch ⏸
    await touchTap(cdp, '#btnLaunch');
    for (let i = 0; i < 15 && (await cn(cdp)).stage !== 'reentry'; i++) {
      await sleep(200);
      if ((await cn(cdp)).stage !== 'reentry') await touchTap(cdp, '#btnLaunch').catch(() => {});
    }
    ck((await cn(cdp)).stage === 'reentry', 'touch on 开始再入 enters reentry stage');
    await sleep(350);
    let csMid = await cn(cdp);
    if (csMid.panelKind !== 'trim') { await touchTap(cdp, '#btnPause'); await sleep(250); }
    cs = await cn(cdp);
    ck(cs.panelKind === 'trim', 'trim panel opens on iPad (via ⏸ tap or auto window): panel=' + cs.panelKind + ' fc=' + await cdp.eval(`document.querySelector('#flightCtl').style.display`));
    const summaryBefore = await cdp.eval(`document.querySelector('#cnPanelSummary').textContent`);
    await touchSlider(cdp, '#cnPanelTrimRange', 0.85);
    const summaryAfter = await cdp.eval(`document.querySelector('#cnPanelSummary').textContent`);
    ck(summaryAfter !== summaryBefore || (await cdp.eval(`document.querySelector('#cnPanelTrimOut').textContent`)) !== '0.55', 'touch dragging modal trim slider live-updates summary: ' + summaryBefore + ' -> ' + summaryAfter);
    await shot(cdp, '29-ipad-manual-trim-panel');
    a = await auditChinaHud(cdp, 'ipad-trim-panel');
    ck(a.overlaps.length === 0 && a.panelInfo && a.panelInfo.inX && a.panelInfo.inY, 'trim panel fits iPad portrait: ' + JSON.stringify(a));
    // Touch 保持原值继续 -> closes panel, consumes 0 trim credits (so reference 0.55 stays green), resumes flight
    await touchTap(cdp, '#chinaPanel [data-cn-cmd="keepTrim"]'); await sleep(200);
    cs = await cn(cdp);
    ck(cs.panelKind === null && cs.playing === true && cs.reTrims === 0, 'touch keepTrim closes panel, keeps original trim without spending a trim credit, resumes');

    // Drive remaining reentry via __GS skip loop with auto keep (fast, avoids long tap sequences)
    const done = await reentryToResult(cdp, { onTrim: () => 'keep' });
    ck(done.cs.outcome.success === true, 'reentry completes successfully after manual trim interactions');
    // Check result action buttons fit & touch-tappable: tap 星图 via real touch
    await cdp.eval(`document.querySelector('#btnResMap').scrollIntoView({ block: 'center' })`); await sleep(200);
    await shot(cdp, '30-ipad-z03-result');
    await touchTap(cdp, '#btnResMap'); await sleep(350);
    ck((await state(cdp)).screen === 'map', 'touch 星图 on Z03 result returns to map');
    await assertHealthy(cdp, 'iPad Z03');
    return { manualEntryV0: cs.v0, landedAfterTouch: true };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('手机竖屏（390×844）回归：Z01/Z02/Z03 规划与配平弹窗不溢出、按钮可触达', async () => {
  const b = await launch({ width: 390, height: 844, mobile: true, dpr: 2 });
  const cdp = b.cdp;
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await openFresh(cdp, 'level=Z02&nobrief=1');
    await sleep(600);
    let a = await auditChinaHud(cdp, 'phone-Z02-plan');
    ck(a.mMode && !a.tMode && a.overlaps.length === 0 && a.tooSmall.length === 0 && a.outOfView.length === 0, 'phone Z02 plan HUD clean: ' + JSON.stringify(a));
    await touchTap(cdp, '#cnM_hover'); await sleep(200);
    await shot(cdp, '31-phone-z02-plan');
    await openFresh(cdp, 'level=Z03&nobrief=1');
    await touchTap(cdp, '#btnLaunch'); await sleep(200);
    for (let i = 0; i < 30 && (await cn(cdp)).panelKind !== 'station1'; i++) { await touchTap(cdp, '#btnSkip'); await sleep(150); }
    a = await auditChinaHud(cdp, 'phone-station1');
    ck(a.overlaps.length === 0 && a.panelInfo && a.panelInfo.inX && a.panelInfo.inY, 'phone station1 panel fits: ' + JSON.stringify(a));
    await shot(cdp, '32-phone-station1');
    await touchTap(cdp, '#chinaPanel [data-cn-cmd="pickOpt"][data-cn-val="0"]'); await sleep(250);
    await assertHealthy(cdp, 'phone');
    return { phoneLayouts: 2, ok: true };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

await step('返回段视觉关键帧实拍（自然播放，不快进跳过热区）：等离子体防热层、大气层外跳跃弧段、减速伞、主伞', async () => {
  const b = await launch({ width: 1280, height: 800 }), cdp = b.cdp;
  try {
    await openFresh(cdp, 'level=Z03&nobrief=1');
    await cdp.clickSelector('#chinaCtl [data-cn-cmd="route"][data-cn-val="glide"]'); await sleep(200);
    const tR = await z03ToReady(cdp, {});
    ck(tR.cs.previewSuccess === true, 'glide reference ready');
    await cdp.clickSelector('#btnLaunch'); await sleep(100);
    let gotPlasma = false, gotDrogue = false, gotMain = false;
    const t0 = Date.now();
    for (;;) {
      const st = await state(cdp), cs = await cn(cdp);
      if (st.screen === 'result') break;
      ck(Date.now() - t0 < 60000, 'glide natural capture timed out: ' + JSON.stringify(cs));
      if (cs.panelKind === 'trim') { await cdp.clickSelector('#chinaPanel [data-cn-cmd="keepTrim"]'); await sleep(120); continue; }
      if (!gotPlasma && cs.chute === 0 && cs.playIdx > 90) {
        const hot = await cdp.eval(`document.querySelector('#statusChip').textContent.includes('高热区')`);
        if (hot) { await sleep(220); await shot(cdp, '18-z03-plasma-entry'); gotPlasma = true; }
      }
      if (!gotDrogue && cs.chute === 1) { await sleep(300); await shot(cdp, '18b-z03-drogue'); gotDrogue = true; }
      if (!gotMain && cs.chute === 2) { await sleep(350); await shot(cdp, '18c-z03-mainchute'); gotMain = true; await cdp.eval('window.__GS.skip()'); }
      await sleep(50);
    }
    ck(gotPlasma && gotDrogue && gotMain, `all three glide phases captured: plasma=${gotPlasma} drogue=${gotDrogue} main=${gotMain}`);

    // Skip route: capture true vacuum arc above 120 km between skip-out and second entry
    await openFresh(cdp, 'level=Z03&nobrief=1');
    await cdp.clickSelector('#chinaCtl [data-cn-cmd="route"][data-cn-val="skip"]'); await sleep(200);
    await z03ToReady(cdp, {});
    await cdp.clickSelector('#btnLaunch'); await sleep(100);
    let gotArc = false;
    const t1 = Date.now();
    for (;;) {
      const st = await state(cdp), cs = await cn(cdp);
      if (st.screen === 'result') break;
      ck(Date.now() - t1 < 60000, 'skip natural capture timed out');
      if (cs.panelKind === 'trim') { await cdp.clickSelector('#chinaPanel [data-cn-cmd="keepTrim"]'); await sleep(120); continue; }
      const inVac = await cdp.eval(`document.querySelector('#statusChip').textContent.includes('大气层外弹道弧段')`);
      if (!gotArc && inVac && cs.skips >= 1) { await sleep(320); await shot(cdp, '18d-z03-vacuum-arc'); gotArc = true; break; }
      await sleep(40);
    }
    ck(gotArc, 'vacuum ballistic arc above atmosphere captured after skipOut');
    return { gotPlasma, gotDrogue, gotMain, gotArc };
  } finally { report.errors.push(...b.logs.errors, ...b.logs.console.filter(x => x.startsWith('error:'))); await b.close(); }
});

report.failures = failures;
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(`\n中国深空浏览器专项：${report.steps.filter(s => s.ok).length}/${report.steps.length} 通过；页面错误 ${report.errors.length} 条`);
if (report.errors.length) { console.log('页面错误样例：', report.errors.slice(0, 5)); }
process.exit(failures === 0 && report.errors.length === 0 ? 0 : 1);
