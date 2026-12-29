// End-to-end check of the mission guide ("说明 H"): layout on PC viewports, pause behaviour,
// one-click reference fill, and actually flying the relay and reference classic levels to victory.
//   node tools/verify-guides.mjs
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep } from './lib/cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '..');
const PAGE = pathToFileURL(path.join(root, 'index.html')).href;
const OUT = path.join(root, 'evidence', 'guide-review');
fs.mkdirSync(OUT, { recursive: true });
const report = { date: new Date().toISOString(), steps: [], errors: [] };
let failures = 0;
const check = (c, m) => { if (!c) throw new Error(m); };
async function step(name, fn) {
  const t0 = Date.now();
  try { const info = await fn(); report.steps.push({ name, ok: true, ms: Date.now() - t0, info }); console.log('ok   ', name, info ? JSON.stringify(info).slice(0, 220) : ''); }
  catch (e) { failures++; report.steps.push({ name, ok: false, ms: Date.now() - t0, error: String(e.message || e) }); console.log('FAIL ', name, '\n     ', e.message || e); }
}
const state = cdp => cdp.eval('window.__GS.state()');

async function openAim(cdp, id) {
  await cdp.goto(PAGE + `?level=${id}&nobrief&reset=1&muted=1`);
  for (let i = 0; i < 40; i++) { await sleep(100); const st = await state(cdp); if (st.level === id && st.screen === 'aim') break; }
  await sleep(900);
  const st = await state(cdp);
  check(st.level === id && st.screen === 'aim', `expected aim of ${id}, got ${st.level} ${st.screen}`);
}

async function toResult(cdp, maxMs = 40000) {
  const t0 = Date.now();
  for (;;) {
    const st = await state(cdp);
    if (st.screen === 'result') { await sleep(250); return state(cdp); }
    check(Date.now() - t0 < maxMs, 'flight did not reach result: ' + JSON.stringify(st.outcome));
    await cdp.eval('window.__GS.skip()');
    await sleep(180);
  }
}

// ------------------------------------------------------------------ PC layout checks (3 resolutions)
for (const [w, h] of [[1280, 720], [1440, 900], [1920, 1080]]) {
  await step(`说明弹窗布局：${w}×${h} 底部按钮固定可见、正文可滚`, async () => {
    const b = await launch({ width: w, height: h }), cdp = b.cdp;
    try {
      await openAim(cdp, 'G04');
      // real click on the always-visible 说明 H button, then expand the reference details
      await cdp.clickSelector('#btnGuide'); await sleep(350);
      let st = await state(cdp);
      check(st.modal === 'scrGuide' && st.screen === 'aim', 'guide modal opens over aim');
      await cdp.eval(`document.querySelector('#guideRefWrap').open = true`);
      await sleep(150);
      const m = await cdp.eval(`(() => {
        const card = document.querySelector('#guideCard').getBoundingClientRect(), body = document.querySelector('#guideBody');
        const close = document.querySelector('#btnGuideClose').getBoundingClientRect(), refill = document.querySelector('#btnGuideRefill').getBoundingClientRect();
        return { card: [Math.round(card.top), Math.round(card.bottom)], bodyScroll: body.scrollHeight, bodyClient: body.clientHeight,
          close: [Math.round(close.left), Math.round(close.top), Math.round(close.right), Math.round(close.bottom)],
          refill: [Math.round(refill.left), Math.round(refill.top), Math.round(refill.right), Math.round(refill.bottom)],
          focus: document.activeElement && document.activeElement.id, text: document.querySelector('#guideCard').textContent }; })()`);
      check(m.close[1] >= 0 && m.close[3] <= h && m.refill[3] <= h, `buttons must stay inside viewport: ${JSON.stringify(m)}`);
      check(m.close[3] <= m.card[1] + 1, 'close button stays inside the guide card: ' + JSON.stringify(m));
      check(m.text.includes('0.035–0.060 AU') && m.text.includes('加速 2 格'), 'G04 guide states both the photo band and the +2 cells reference');
      check(m.focus === 'btnGuideClose', 'keyboard focus lands on guide close button, got ' + m.focus);
      if (w === 1280) await cdp.shot(path.join(OUT, 'G04-guide-1280x720.png'));
      return { card: m.card, close: m.close, scrollable: m.bodyScroll > m.bodyClient };
    } finally {
      report.errors.push(...b.logs.errors);
      await b.close();
    }
  });
}
// ------------------------------------------------------------------ G04 full loop with new wording & guide
{
  const b = await launch({ width: 1280, height: 720 }), cdp = b.cdp;
  try {
    await step('G04 完整流程：重开说明 → 一键填参 → 新文案「未点火（纯引力）」→ 拍照过关', async () => {
      await openAim(cdp, 'G04');
      await cdp.key('h', 'KeyH', 72); await sleep(250);
      check((await state(cdp)).modal === 'scrGuide', 'H opens guide');
      // click refill
      await cdp.clickSelector('#btnGuideRefill'); await sleep(350);
      let st = await state(cdp);
      check(st.modal === null && st.screen === 'aim' && st.relay.theta === -20, 'refill sets G04 theta -20 and closes guide');
      await cdp.clickSelector('#btnLaunch');
      await toDecision(cdp);
      await sleep(400);
      const panelText = await cdp.eval(`document.querySelector('#relayPanel').textContent`);
      check(/未点火（纯引力）/.test(panelText) && !/没有点火/.test(panelText), 'panel uses clear wording instead of bare 没有点火: ' + panelText);
      // mid-decision pause guide check not on decision (decision already pauses); choose +2 cells
      await cdp.clickSelector('#relayPanel [data-n="2"]'); await sleep(400);
      await cdp.clickSelector('#rpGo');
      const res = await toResult(cdp, 60000);
      check(res.outcome.success && res.outcome.type === 'photo' && res.verdict === '土星来信', 'G04 photo success, got ' + JSON.stringify([res.outcome.type, res.verdict]));
      const statsTxt = await cdp.eval(`document.querySelector('#resStats').textContent`);
      check(statsTxt.includes('本段中途修正') && statsTxt.includes('点火 加速 2 格'), 'result stats show 本段中途修正 and the actual burn: ' + statsTxt);
      await cdp.shot(path.join(OUT, 'G04-guide-playthrough-result.png'));
      return { verdict: res.verdict, type: res.outcome.type };
    });

    await step('G05 完整流程：H 开说明（含为什么减速）→ 一键填 −17° → 减速 2 格 → 木土双借逃逸', async () => {
      await openAim(cdp, 'G05');
      await cdp.key('h', 'KeyH', 72); await sleep(250);
      const txt = await cdp.eval(`document.querySelector('#guideCard').textContent`);
      check(txt.includes('−19.5°') && txt.includes('「减速」') && txt.includes('减速 2 格') && txt.includes('能逃出太阳系'), 'G05 guide explains narrow band, deceleration rationale, reference and preview outcome');
      await cdp.clickSelector('#btnGuideRefill'); await sleep(350);
      let st = await state(cdp);
      check(st.screen === 'aim' && st.relay.theta === -17, 'G05 refill sets theta -17');
      await cdp.clickSelector('#btnLaunch');
      // also verify opening guide mid-flight pauses it and it stays paused after closing
      await sleep(800);
      await cdp.key('h', 'KeyH', 72); await sleep(250);
      st = await state(cdp);
      check(st.modal === 'scrGuide' && st.relay.playing === false, 'opening guide mid-flight pauses relay flight');
      await cdp.key('Escape', 'Escape', 27); await sleep(250);
      st = await state(cdp);
      check(st.modal === null && st.screen === 'flight' && st.relay.playing === false, 'closing guide leaves flight paused (never sneaks ahead)');
      await cdp.key(' ', 'Space', 32); await sleep(200);
      check((await state(cdp)).relay.playing === true, 'Space resumes after guide');
      await toDecision(cdp);
      await cdp.clickSelector('#relayPanel [data-n="-2"]'); await sleep(350);
      await cdp.clickSelector('#rpGo');
      const res = await toResult(cdp, 80000);
      check(res.outcome.success && res.outcome.type === 'escape', 'G05 escapes after Jupiter+Saturn assists: ' + JSON.stringify(res.outcome));
      return { outcome: res.outcome.type, years: +res.outcome.t.toFixed(2) };
    });

    for (const [id, wantTheta, wantDay] of [['G01', -20, 0], ['G02', 20, 0], ['G03', 20, 12]]) {
      await step(`${id} 只靠说明里的「按参考参数填入瞄准」通关`, async () => {
        await openAim(cdp, id);
        await cdp.clickSelector('#btnGuide'); await sleep(200);
        await cdp.clickSelector('#btnGuideRefill'); await sleep(250);
        const st = await state(cdp);
        check(st.relay.theta === wantTheta && (st.relay.launched ? true : true), `${id} theta filled`);
        if (wantDay) check(Math.abs(st.t0Day - wantDay) < 1e-6, `${id} launch day set to ${wantDay}, got ${st.t0Day}`);
        await cdp.clickSelector('#btnLaunch');
        const res = await toResult(cdp, 50000);
        check(res.outcome.success === true, `${id} succeeded from guide refill, got ${res.outcome.type}`);
        return { outcome: res.outcome.type, years: +res.outcome.t.toFixed(2) };
      });
    }

    for (const id of ['1-2', '3-2', '4-2']) {
      await step(`经典 ${id}：说明里填参考参数 → 真通关`, async () => {
        await openAim(cdp, id);
        await cdp.clickSelector('#btnGuide'); await sleep(200);
        const refillVisible = await cdp.eval(`document.querySelector('#btnGuideRefill').style.display !== 'none'`);
        check(refillVisible, `${id} offers reference fill`);
        await cdp.clickSelector('#btnGuideRefill'); await sleep(250);
        await cdp.clickSelector('#btnLaunch');
        const res = await toResult(cdp, 60000);
        check(res.outcome.success === true, `${id} reference refill succeeds, got ${res.outcome.type}: ${res.verdict}`);
        return { outcome: res.outcome.type, stars: res.stars };
      });
    }

    await step('1-3 界面上直接写明「出发日期」与可选 0–90 天，点 +1天 按钮行星随之移动', async () => {
      await openAim(cdp, '1-3');
      const m0 = await cdp.eval(`({ rowShown: getComputedStyle(document.querySelector('#timeRow')).display !== 'none', lbl: document.querySelector('#timeRow .lbl').textContent, win: document.querySelector('#timeWin').textContent, hint: document.querySelector('#hint').textContent, day: window.__GS.state().t0Day, jup: window.__GS.screenOf('jupiter') })`);
      check(m0.rowShown && m0.lbl === '出发日期' && m0.win.includes('0–90') && m0.hint.includes('出发日期'), 'on-screen date control is self-describing: ' + JSON.stringify(m0));
      await cdp.clickSelector('#timeRow [data-day="1"]'); await sleep(600);
      const m1 = await cdp.eval(`({ day: window.__GS.state().t0Day, out: document.querySelector('#timeOut').textContent, jup: window.__GS.screenOf('jupiter') })`);
      check(Math.abs(m1.day - (m0.day + 1)) < 1e-9 && m1.out.includes('第 1 天'), '+1天 button advances departure date by 1 day: ' + JSON.stringify(m1));
      check(Math.hypot(m1.jup[0] - m0.jup[0], m1.jup[1] - m0.jup[1]) > 1, 'changing departure date visibly moves Jupiter on screen');
      await cdp.shot(path.join(OUT, '1-3-onscreen-date-control.png'));
      return { label: m0.lbl, range: m0.win, afterDay: m1.out };
    });

    await step('3-1（锁定方案关）说明不提一键填参，但写清 B 键刹车和 0.8–1.75 km/s 区间', async () => {
      await openAim(cdp, '3-1');
      await cdp.clickSelector('#btnGuide'); await sleep(200);
      const m = await cdp.eval(`({ refill: document.querySelector('#btnGuideRefill').style.display, text: document.querySelector('#guideCard').textContent })`);
      check(m.refill === 'none' && m.text.includes('按 B') && m.text.includes('0.80–1.75 km/s'), '3-1 guide gives keyboard brake method and brake band');
      await cdp.key('h', 'KeyH', 72); await sleep(150);
      check((await state(cdp)).modal === null, 'H toggles guide closed');
    });
    report.errors.push(...b.logs.errors);
  } finally { await b.close(); }
}

async function toDecision(cdp) {
  const t0 = Date.now();
  for (;;) {
    const st = await state(cdp);
    if (st.relay && st.relay.decision) return st;
    check(Date.now() - t0 < 60000, 'never reached Jupiter-rim decision');
    await cdp.eval('window.__GS.skip()');
    await sleep(180);
  }
}
report.failures = failures;
fs.writeFileSync(path.join(root, 'evidence', 'verify-guides-report.json'), JSON.stringify(report, null, 2));
console.log(`\nGUIDES VERIFICATION: ${report.steps.filter(s => s.ok).length}/${report.steps.length} passed, errors=${report.errors.length}`);
process.exit(failures || report.errors.length ? 1 : 0);
