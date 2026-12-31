// End-to-end verification of the BUILT game (index.html) in a real headless Chrome over file://.
// Every step drives the page like a player does — real mouse drags, real clicks on real buttons,
// real key presses — and asserts on what the player is shown. Screenshots go to evidence/e2e/.
//   node tools/e2e.mjs              all scenarios
//   node tools/e2e.mjs --only=2-1   only steps whose name contains the text
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { launch, sleep } from './lib/cdp.mjs';

const require = createRequire(import.meta.url);
const GS = require('../src/core/index.js');
const aim = require('../src/game/aim.js');
const { byId } = require('../src/game/levels.js');
const calibration = require('../src/game/calibration.json');
const saveMod = require('../src/game/save.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const SHOTS = path.join(root, 'evidence', 'e2e');
const PAGE = pathToFileURL(path.join(root, 'index.html')).href;
const DAY = GS.DAYS, DEG = GS.DEG;
const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);

const report = { date: new Date().toISOString(), page: PAGE, node: process.version, steps: [], errors: [], console: [] };
let failures = 0, B, cdp;

function check(cond, msg) { if (!cond) throw new Error(msg); }
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const info = await fn();
    report.steps.push({ name, ok: true, ms: Date.now() - t0, info: info === undefined ? null : info });
    console.log(`ok    ${name}  (${Date.now() - t0} ms)${info !== undefined ? '  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : ''}`);
  } catch (err) {
    failures++;
    const msg = String(err && err.message || err);
    report.steps.push({ name, ok: false, ms: Date.now() - t0, error: msg });
    console.log(`FAIL  ${name}\n      ${msg}`);
    try { await shot('FAIL-' + name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40)); } catch (e) { /* screenshot is best effort */ }
  }
}

// ------------------------------------------------------------------ page helpers
async function open(q, reset) {
  await cdp.goto(PAGE + '?' + (reset === false ? 'muted=1' : 'reset=1&muted=1') + (q ? '&' + q : ''));
  await waitFor('!!window.__GS', 8000, 'game boot');
  await sleep(350);
}
async function waitFor(expr, ms, label) {
  const t0 = Date.now();
  for (;;) {
    const v = await cdp.eval(expr);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timeout: ' + (label || expr) + ' | ' + JSON.stringify(await state()));
    await sleep(30);
  }
}
const state = () => cdp.eval('window.__GS.state()');
const produced = new Set();                         // screenshot names written by THIS run
async function shot(name) { produced.add(name); await cdp.shot(path.join(SHOTS, name + '.png')); return name; }

/** Waits until the camera glide has stopped (a player waits for the same thing before grabbing).
 *  700 ms of stillness, not 210 ms: on a slow machine the glide crawls under the old threshold and
 *  the drag lands while the camera is still moving (T1–T3 failed exactly that way on 2026-12-28,
 *  while the same drag with a full second of settle hits 9.5621 km/s / −22.49° bit-accurately). */
async function settle() {
  let prev = null, stable = 0;
  for (let k = 0; k < 200 && stable < 10; k++) {
    const p = await cdp.eval('window.__GS.earthScreen()');
    if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.08) stable++; else stable = 0;
    prev = p;
    await sleep(70);
  }
}
/** Real pointer drag on the home planet that must produce (dv km/s, phi deg). */
async function dragAim(dv, phi, tol) {
  await settle();
  const p = await cdp.eval('window.__GS.earthScreen()'), sc = await cdp.eval('window.__GS.aimScale()');
  check(p[0] > 0 && p[0] < 5000 && p[1] > 0, 'home planet is off-screen: ' + p);
  const len = dv * sc, a = phi * DEG;
  await cdp.drag(p[0], p[1], p[0] + Math.sin(a) * len, p[1] - Math.cos(a) * len, 10);
  await sleep(160);
  const st = await state(), e = tol || 0.08, dPhi = Math.abs(Math.atan2(Math.sin((st.phi - phi) * DEG), Math.cos((st.phi - phi) * DEG)) / DEG);
  check(Math.abs(st.dv - dv) <= e && dPhi <= 1.2, `aim mismatch: got dv ${st.dv.toFixed(3)} phi ${st.phi.toFixed(2)}, wanted ${dv} / ${phi}`);
  return st;
}
/** Real click on the time slider at the given day (thumb geometry accounted for). */
async function clickTime(day) {
  const g = await cdp.eval(`(() => { const r = document.querySelector('#timeRange'), b = r.getBoundingClientRect(); return [b.left, b.top + b.height / 2, b.width, +r.min, +r.max]; })()`);
  check(g[2] > 50, 'time slider is not laid out: ' + g);
  await cdp.click(g[0] + 10 + (day - g[3]) / (g[4] - g[3]) * (g[2] - 20), g[1]);
  await sleep(260);
  const st = await state();
  if (Math.abs(st.t0Day - day) > 0.26) {                       // snap exactly for the reference plan
    await cdp.eval(`window.__GS.setTime(${day})`); await sleep(220);
    return { byClick: false, clicked: st.t0Day, exact: (await state()).t0Day };
  }
  return { byClick: true, t0Day: st.t0Day };
}
/** The same plan computed by the engine under Node — must be bit-identical to what the browser flew.
 *  `draft` ({ i, dvx, dvy }): a burn still under the pointer, to be judged as if released. */
function nodeFlight(st, draft) {
  const level = byId(st.level), L = GS.compileLevel(level);
  return GS.simulate(level, aim.planFromDv(L, st.t0Day * DAY, st.dv, st.phi, st.corrList.map(c => ({ i: c.i, dvx: c.dvx, dvy: c.dvy })).concat(draft ? [draft] : [])));
}
/** The solution a player is expected to find (typical), falling back to the optimum. */
const refOf = id => calibration[id].typical || calibration[id].reference;
const refDay = id => Math.round(refOf(id).t0 / DAY * 4) / 4;
/** Screen positions while planning: the launch pad, the drawn home planet and a target body. */
const planets = (id = 'jupiter') => cdp.eval(`({ l: window.__GS.earthScreen(), e: window.__GS.screenOf('earth'), j: window.__GS.screenOf(${JSON.stringify(id)}) })`);
/** The target planet is drawn where the route meets it: at the closest approach of its flyby, or,
 *  for a capture that is decided inside the ring, where the route enters the ring. The drawn position
 *  must agree with what the engine reports for that moment. Returns drawn distance to the route minus
 *  the engine's distance: about 0 when they agree. */
async function meetsWhereDrawn(id) {
  // the planet glides to the meeting point (about 1.3 s to settle); read it only once the glide is over
  await waitFor(`window.__GS.state().meets.some(m => m.id === ${JSON.stringify(id)} && m.blend > 0.9999)`, 6000, id + ' drawn at the meeting point');
  const st = await state(), d = await cdp.eval(`window.__GS.drawn(${JSON.stringify(id)})`), tr = nodeFlight(st, st.draft);
  const f = tr.flybys.find(x => x.body === id);
  const t = f ? f.minT : tr.events.find(e => e.type === 'ringIn' && e.body === id).t;
  const want = f ? f.minDist : GS.compileLevel(byId(st.level)).byId[id].soi;
  const a = (t - tr.t0) / tr.dt, k = clampInt(a), u = a - k;          // the route at that moment (between samples)
  const px = tr.X[k] * (1 - u) + tr.X[k + 1] * u, py = tr.Y[k] * (1 - u) + tr.Y[k + 1] * u;
  return Math.hypot(d[0] - px, d[1] - py) - want;
}
/** A planet the route does not meet is drawn exactly where it is at the launch day. Waits first: a planet
 *  whose meeting the route has just lost glides back over about a second. Returns the error in AU. */
async function drawnWhereItIs(id) {
  await waitFor(`window.__GS.state().meets.length === 0`, 6000, 'no planet drawn at a meeting point');
  const st = await state(), d = await cdp.eval(`window.__GS.drawn(${JSON.stringify(id)})`), sc = { s: 0, c: 1 };
  const b = GS.compileLevel(byId(st.level)).byId[id];
  GS.dmath.sincos(b.phase0 + b.omega * st.t0Day * DAY, sc);
  return Math.hypot(d[0] - b.a * sc.c, d[1] - b.a * sc.s);
}
const clampInt = a => Math.max(0, Math.min(a, Number.MAX_SAFE_INTEGER)) | 0;

/** Waits for the verdict screen; takes screenshots at playback fractions or when a predicate flips. */
async function flyToResult(marks, maxMs) {
  const rest = (marks || []).slice(), taken = [], t0 = Date.now();
  for (;;) {
    const st = await state();
    if (st.screen === 'result') { await sleep(250); return await state(); }
    if (Date.now() - t0 > (maxMs || 45000)) throw new Error('flight did not finish | ' + JSON.stringify(st));
    const k = rest.findIndex(m => m.when ? m.when(st, taken.length) : st.travel >= m.f);
    if (k >= 0) { const m = rest.splice(k, 1)[0]; if (m.hold) await sleep(m.hold); await shot(m.name); taken.push(m.name); }
    await sleep(40);
  }
}
/** Press Space (real key) once the probe has flown past sample `from`, and report where it paused. */
async function pauseAfter(from) {
  await waitFor(`window.__GS.state().playIdx >= ${from}`, 30000, 'playIdx >= ' + from);
  await cdp.key(' ', 'Space', 32);
  return waitFor(`(() => { const s = window.__GS.state(); return s.screen === 'flight' && s.playing === false && { i: Math.round(s.playIdx), n: s.n }; })()`, 2000, 'paused');
}

// ------------------------------------------------------------------ correction search (Node side)
/** Finds one burn at sample i that completes the mission — exactly what a player looks for by
 *  dragging: start next to the known burn, then sweep directions x magnitudes. */
function findCorrection(st, i, seed) {
  const level = byId(st.level), L = GS.compileLevel(level), t0 = st.t0Day * DAY, base = st.corrList, maxK = level.fuel - st.fuelUsed;
  const test = (dvx, dvy) => {
    const tr = GS.simulate(level, aim.planFromDv(L, t0, st.dv, st.phi, base.concat([{ i, dvx, dvy }])));
    return tr.ok && tr.outcome && tr.outcome.success ? tr : null;
  };
  const sd = seed ? Math.hypot(seed.dvx, seed.dvy) * GS.KMS : 0, sa = seed ? Math.atan2(seed.dvy, seed.dvx) : 0;
  const grid = (step, mags) => {
    const out = [];
    for (let deg = 0; deg < 360; deg += step) for (const m of mags) if (m <= maxK) out.push([Math.cos(deg * DEG) * m / GS.KMS, Math.sin(deg * DEG) * m / GS.KMS, m, deg * DEG]);
    if (seed) {                                    // nearest to the known burn first
      const rank = c => Math.abs(Math.atan2(Math.sin(c[3] - sa), Math.cos(c[3] - sa))) + Math.abs(Math.log(c[2] / Math.max(sd, 0.05)));
      out.sort((a, b) => rank(a) - rank(b));
    }
    return out;
  };
  const ladder = (ratio, cap) => { const o = []; for (let m = 0.1; m <= Math.min(maxK, cap) + 1e-9; m *= ratio) o.push(+m.toFixed(4)); return o; };
  let tries = 0, found = null;
  if (seed) { tries++; found = test(seed.dvx, seed.dvy); if (found) return { dvx: seed.dvx, dvy: seed.dvy, tries }; }
  for (const [dvx, dvy] of grid(10, ladder(1.2, maxK))) { tries++; found = test(dvx, dvy); if (found) return { dvx, dvy, tries }; }
  for (const [dvx, dvy] of grid(5, ladder(1.09, 1.6))) { tries++; found = test(dvx, dvy); if (found) return { dvx, dvy, tries }; }
  return { tries };
}
/** Real pointer drag of the probe (mouse down, move, NOT released) toward a burn given in world axes. */
async function dragCorrection(dvx, dvy) {
  const p = await cdp.eval('window.__GS.probeScreen()'), d = await cdp.eval(`window.__GS.corrScreenDelta(${dvx}, ${dvy})`);
  const x0 = p[0], y0 = p[1], x1 = p[0] + d[0], y1 = p[1] + d[1];
  await cdp.mouse('mouseMoved', x0, y0, { button: 'none', buttons: 0 });
  await cdp.mouse('mousePressed', x0, y0);
  for (let k = 1; k <= 8; k++) { await cdp.mouse('mouseMoved', x0 + (x1 - x0) * k / 8, y0 + (y1 - y0) * k / 8); await sleep(22); }
  await sleep(150);
  return { st: await state(), x1, y1 };
}

async function desktop() {
  B = await launch({ width: 1280, height: 720 });
  cdp = B.cdp;
  report.viewport = '1280x720 @1x';
  (report.viewports = report.viewports || []).push('1280x720');
  const want = n => !only || n.includes(only);
  const run = (n, f) => (want(n) ? f() : Promise.resolve());
  // The star map now has 7 chapters (relay + China + classic 4 + sandbox); later chapters sit inside
  // the scrollable #chapters list, so bring a card into the scrollport like a player scrolling the list,
  // then run the strict clickSelector hit-target check unchanged.
  const clickMapLevel = async id => {
    await cdp.eval(`(() => { const e = document.querySelector('.lvl[data-id="${id}"]'); if (e) e.scrollIntoView({ block: 'nearest' }); })()`);
    await sleep(180);
    return cdp.clickSelector(`.lvl[data-id="${id}"]`);
  };

  await run('tutorial', () => step('① 双击打开：单文件离线启动，标题页 + 实况演示，零异常', async () => {
    await open('');
    const v = await cdp.eval(`({ title: document.querySelector('#scrTitle').classList.contains('show'), canvas: !!document.querySelector('#scene'), size: window.__GS.canvasSize(), ver: window.__GS.version })`);
    check(v.title && v.canvas, 'title screen missing');
    const demo = await cdp.eval('window.__GS.demo()'), typ = calibration['1-2'].typical;
    check(demo.issued && demo.outcome.success === true && Math.abs(demo.dv - typ.dv) < 1e-9, 'the title backdrop must replay the typical solution of 1-2: ' + JSON.stringify(demo));
    check(report.errors.length === 0 && B.logs.errors.length === 0, 'page exceptions: ' + B.logs.errors.join(' | '));
    await sleep(2600); await shot('01-title');
    return { size: v.size, version: v.ver, bytes: fs.statSync(path.join(root, 'index.html')).size, demo: { dv: demo.dv, outcome: demo.outcome.type, years: +demo.flightYears.toFixed(2) } };
  }));

  await run('tutorial', () => step('①b 按住回车不会连跳：重复按键不触发「开始 → 简报 → 发射」', async () => {
    const press = repeat => cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: ${repeat} }))`);
    await press(true); await press(true);
    check((await state()).screen === 'title', 'a held key must not start the game');
    await press(false); await sleep(300);
    check((await state()).screen === 'brief', 'a single press starts it');
    await press(true); await press(true); await press(true); await sleep(200);
    check((await state()).screen === 'brief', 'a held key must not skip the briefing or launch');
    await cdp.key('Escape', 'Escape', 27); await sleep(250);        // the briefing backs out to the star map
    await cdp.key('Escape', 'Escape', 27); await sleep(350);
    check((await state()).screen === 'title', 'back on the title for the next step');
  }));

  await run('tutorial', () => step('② 标题「开始」→ 第一章 G01 简报（借一把力）→「开始规划」进入规划：相对木星的近景，方向柄在探测器上，推力是定值', async () => {
    await cdp.clickSelector('#btnStart'); await sleep(300);
    let st = await state();
    check(st.screen === 'brief' && st.level === 'G01', 'a new player starts with the first chapter: ' + JSON.stringify([st.screen, st.level]));
    const brief = await cdp.eval(`document.querySelector('#briefTitle').textContent + ' | ' + document.querySelector('#briefTeach').textContent + ' | ' + document.querySelector('#briefObj').textContent`);
    check(/借一把力/.test(brief) && /方向柄/.test(brief) && /7\.20 AU/.test(brief), 'the briefing names the handle and the line: ' + brief.slice(0, 120));
    await shot('02-brief-G01');
    const hud = await cdp.eval(`['topbar', 'readout', 'controls', 'flightCtl'].map(id => getComputedStyle(document.querySelector('#' + id)).display)`);
    check(hud.every(d => d === 'none'), 'the in-flight HUD must step aside while a dialog is up: ' + hud);
    await cdp.clickSelector('#btnBriefGo'); await sleep(120);
    st = await state();
    check(st.screen === 'aim' && st.relay && st.relay.phase === 'plan', 'expected the planning of G01: ' + JSON.stringify([st.screen, st.relay && st.relay.phase]));
    const zoom0 = (await cdp.eval('window.__GS.camera()')).zoom;               // the hand-off: first the whole scene with the line, then the glide in
    check(zoom0 < 150, 'planning opens on the wide view (the relay line in sight): zoom ' + zoom0);
    await shot('02d-plan-G01-wide');
    await waitFor('window.__GS.camera().zoom > 440', 8000, 'the glide in to Jupiter'); await sleep(200);
    const dom = await cdp.eval(`({ time: getComputedStyle(document.querySelector('#timeRow')).display, ctl: getComputedStyle(document.querySelector('#relayCtl')).display, reset: getComputedStyle(document.querySelector('#btnAimReset')).display, resetText: document.querySelector('#btnAimReset').textContent,
      readout: document.querySelector('#readout').textContent.replace(/\\s+/g, ' '), status: document.querySelector('#statusChip').textContent, knob: window.__GS.relayKnob(), probe: window.__GS.relayProbe(), jup: window.__GS.screenOf('jupiter'), size: window.__GS.canvasSize(), zoom: window.__GS.camera().zoom })`);
    check(dom.time === 'none' && dom.reset !== 'none' && dom.ctl === 'flex' && dom.resetText === '↺ 重置方向', 'the planning screen has the chapter\'s own footer (no time slider; adjust, launch, reset): ' + JSON.stringify([dom.time, dom.reset, dom.resetText, dom.ctl]));
    check(/\+20°\s*方向/.test(dom.readout) && /1\.99 km\/s/.test(dom.readout) && /第 0 天/.test(dom.readout), 'the read-out: direction, the fixed first burn, the launch day: ' + dom.readout);
    check(st.relay.theta === 20 && st.relay.day === 0 && st.relay.preview && st.relay.preview.outcome === 'preview' && st.relay.preview.entered === true, 'the suggested plan, and its prediction as far as the closest point: ' + JSON.stringify(st.relay));
    check(/只画到近点/.test(dom.status), 'the chip says where the line ends: ' + dom.status);
    for (const [k, p] of [['knob', dom.knob], ['probe', dom.probe], ['Jupiter', dom.jup]]) check(p && p[0] > 0 && p[0] < dom.size[0] && p[1] > 50 && p[1] < dom.size[1], k + ' must be on screen: ' + JSON.stringify(p));
    check(dom.probe[1] < dom.jup[1] - 150, 'a close-up with the probe well above Jupiter (the hand-off\'s picture): ' + JSON.stringify([dom.probe, dom.jup]));
    const disc = dom.zoom * 0.012;                           // Jupiter's hit radius in pixels: its drawn edge is the same number
    check(disc >= 4 && disc <= 10, 'Jupiter is drawn at its true hit radius on this frame (' + disc.toFixed(1) + ' px): ' + dom.zoom);
    // nothing on the planning screen tells the verdict, a best angle, energy or stars
    const shown = dom.readout + dom.status + await cdp.eval(`document.querySelector('#hint').textContent`);
    check(!/★|最优|最佳角度|km\/s\s*[+\-−]|逃逸|成功|失败/.test(shown), 'the planning screen gives away no verdict: ' + shown.slice(0, 160));
    await sleep(300); await shot('03-plan-G01');
    return { level: st.level, theta: st.relay.theta, preview: st.relay.preview, jupiterPx: +disc.toFixed(1), zoom: [Math.round(zoom0), Math.round(dom.zoom)], status: dom.status };
  }));

  // ---------------------------------------------------------------- first chapter: 借力远航 (G01-G05)
  const relayFlight = (id, day, theta, k) => GS.simulate(byId(id), { t0: day * DAY, theta, k: k || 0 });
  const relaySave = () => cdp.eval(`JSON.parse(localStorage.getItem('gravity-sling.save') || '{}').relay || {}`);
  const inView = (w, h) => cdp.eval(`(() => { const o = {}; for (const id of ['btnResMap', 'btnRetry', 'btnNext', 'btnResAlt']) { const e = document.querySelector('#' + id); const r = e.getBoundingClientRect(); o[id] = getComputedStyle(e).display === 'none' ? null : [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; } return o; })()`)
    .then(o => { for (const [k, r] of Object.entries(o)) if (r) check(r[0] >= 0 && r[1] >= 0 && r[2] <= w && r[3] <= h, k + ' is outside the window: ' + r); return o; });
  const toDecision = async () => { await cdp.clickSelector('#btnLaunch'); await waitFor('window.__GS.state().relay.decision', 60000, 'the pause at Jupiter\'s rim'); await sleep(1200); };
  const prevText = () => cdp.eval(`document.querySelector('#rpPrev').textContent`);
  /** Real pointer drag of the direction handle's knob to an angle (in degrees). */
  async function dragHandle(theta) {
    const p = await cdp.eval('[window.__GS.relayProbe(), window.__GS.relayKnob()]');
    const len = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), a = theta * DEG;
    await cdp.drag(p[1][0], p[1][1], p[0][0] + Math.sin(a) * len, p[0][1] + Math.cos(a) * len, 10);
    await sleep(450);
  }

  await run('relay', () => step('㉑ G01 规划：真实拖动方向柄 → 松手落到档位；近点跟着手走；点空白处不发射；←/→ 一档一档 → −20° 发射 → 飞掠木星 → 越过中继线 →「飞掠完成」入档', async () => {
    await open('level=G01&nobrief');
    let st = await state();
    check(st.screen === 'aim' && st.relay.phase === 'plan' && st.relay.theta === 20, 'planning opens with the suggested direction: ' + JSON.stringify(st.relay).slice(0, 120));
    await waitFor('window.__GS.state().relay.preview', 8000, 'the first preview');   // the preview is computed on the first frames; reading it cold races a slow machine
    const d20 = (await state()).relay.preview.d;
    await dragHandle(-19.3);                               // released between two detents
    st = await state();
    check(st.relay.theta === -19, 'the handle falls onto the nearest detent: ' + st.relay.theta);
    const node = GS.simulate(byId('G01'), { t0: 0, theta: -19, k: 0 }, { stopAt: 'jupiter' });
    check(Math.abs(st.relay.preview.d - node.preview.d) < 1e-4 && st.relay.preview.outcome === 'preview', 'the line ends where the engine puts the closest point: ' + JSON.stringify([st.relay.preview, node.preview.d]));
    // the closest point moved with the handle: from ahead of Jupiter to behind it (where it is, relative to the planet at that moment)
    const sideOf = theta => { const L = GS.compileLevel(byId('G01')), tr = GS.simulate(byId('G01'), { t0: 0, theta, k: 0 }, { stopAt: 'jupiter' }), b = L.byId.jupiter, ph = b.phase0 + b.omega * tr.preview.t, k = tr.n - 1;
      return Math.sign((tr.X[k] - b.a * Math.cos(ph)) * -Math.sin(ph) + (tr.Y[k] - b.a * Math.sin(ph)) * Math.cos(ph)); };
    check(sideOf(20) === 1 && sideOf(-19) === -1 && Math.abs(st.relay.preview.d - d20) > 1e-4, 'the closest point moved with the handle: ahead of Jupiter at +20°, behind it at -19° (' + JSON.stringify([d20, st.relay.preview.d]) + ')');
    // a tap on the empty map does nothing (the launch button is the only way out)
    await cdp.click(200, 300); await sleep(300);
    st = await state();
    check(st.screen === 'aim' && st.relay.phase === 'plan', 'a tap on empty space must not launch: ' + st.screen);
    await cdp.key('ArrowLeft', 'ArrowLeft', 37); await sleep(200);
    st = await state();
    check(st.relay.theta === -20, 'an arrow key moves one detent: ' + st.relay.theta);
    await cdp.key('r', 'KeyR', 82); await sleep(200);
    check((await state()).relay.theta === 20, 'R puts the suggested direction back');
    await cdp.key('ArrowLeft', 'ArrowLeft', 37); await sleep(40);
    for (let k = 0; k < 39; k++) await cdp.key('ArrowLeft', 'ArrowLeft', 37);
    await sleep(400);
    st = await state();
    check(st.relay.theta === -20, 'arrow keys step detent by detent down to -20: ' + st.relay.theta);
    await sleep(300); await shot('R1-plan-G01-m20');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const flown = relayFlight('G01', 0, -20, 0);
    check(st.screen === 'flight' && flown.hash === st.hash && st.n === flown.n, 'the browser flies what Node computes: ' + JSON.stringify([st.hash, flown.hash]));
    await waitFor('window.__GS.state().playIdx > 40', 20000, 'the flight under way');
    await cdp.key(' ', 'Space', 32); await sleep(300);
    st = await state();
    check(st.screen === 'flight' && st.playing === false, 'Space pauses a relay flight: ' + JSON.stringify([st.screen, st.playing]));
    await cdp.key(' ', 'Space', 32); await sleep(300);
    check((await state()).playing === true, 'Space resumes it');
    const res = await flyToResult([{ f: 0.12, name: 'R1-flight-G01-a' }, { when: s => s.zone === 'jupiter', name: 'R1-flight-G01-flyby', hold: 450 }, { f: 0.8, name: 'R1-flight-G01-b' }]);
    check(res.outcome.success === true && res.outcome.type === 'relay' && res.verdict === '飞掠完成 · 已越过中继线', 'the pass behind Jupiter crosses the line: ' + JSON.stringify([res.outcome.type, res.verdict]));
    const card = await cdp.eval(`({ text: document.querySelector('#resText').textContent, stats: [...document.querySelectorAll('#resStats div')].map(e => e.textContent.replace(/\\s+/g, ' ')).join(' / '), retry: document.querySelector('#btnRetry').textContent, ach: document.querySelector('#resAch').textContent.replace(/\\s+/g, ' '), fact: document.querySelector('#resFact').textContent.slice(0, 30) })`);
    check(/木星后方掠过/.test(card.text) && /\+2\.51 km\/s/.test(card.stats) && /未点火（纯引力）/.test(card.stats) && /0\.034 AU/.test(card.stats), 'the card says what was measured: ' + card.stats);
    check(/沿这条线再试/.test(card.retry) && /借到一把力/.test(card.ach) && /新获得/.test(card.ach) && /引力弹弓/.test(card.fact), 'retry label, the feat, the knowledge card: ' + JSON.stringify(card));
    await inView(1280, 720);
    await sleep(300); await shot('R1-result-G01');
    st = await state();
    check(st.progress.G01 && st.progress.G01.stars === 1 && st.progress.G01.bestFuel === undefined, 'recorded as a pass (no fuel record): ' + JSON.stringify(st.progress));
    const rv = await relaySave();
    check(rv.achievements && rv.achievements.includes('assist') && rv.best && rv.best.G01 && rv.best.G01.theta === -20 && rv.last.G01.theta === -20, 'the chapter\'s records are written: ' + JSON.stringify(rv));
    return { theta: -20, outcome: res.outcome.type, years: +res.outcome.t.toFixed(2), stats: card.stats, records: rv };
  }));

  await run('relay', () => step('㉒ G01 失败与重试：从前方经过 →「没有借到力」（依据实际几何与速率的文案）→ 再试一次回到方向柄，出现上次实飞的虚线；同类第二次 → 提示条可关；调到 −10° 通关，个人最佳更新', async () => {
    await open('level=G01&nobrief');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    let res = await flyToResult([{ f: 0.6, name: 'R2-flight-G01-front' }]);
    check(res.outcome.success === false && res.outcome.type === 'lost_energy' && res.verdict === '没有借到力', 'passing in front of Jupiter: ' + JSON.stringify([res.outcome.type, res.verdict]));
    let card = await cdp.eval(`({ text: document.querySelector('#resText').textContent, retry: document.querySelector('#btnRetry').textContent, alt: getComputedStyle(document.querySelector('#btnResAlt')).display, ach: getComputedStyle(document.querySelector('#resAch')).display })`);
    check(/木星从身后追上来，你反而慢了。试试从另一侧经过。/.test(card.text) && /再试一次/.test(card.retry) && card.alt === 'none' && card.ach === 'none', 'the evidence-based retry text, and no feat: ' + JSON.stringify(card));
    await sleep(200); await shot('R2-result-G01-front');
    await cdp.clickSelector('#btnRetry'); await sleep(900);
    let st = await state();
    const hintBox = () => cdp.eval(`getComputedStyle(document.querySelector('#relayHintBox')).display`);
    check(st.screen === 'aim' && st.relay.phase === 'plan' && st.relay.theta === 20 && st.relay.last === true && await hintBox() === 'none', 'back at the handle, the last flight remembered as the dashed line, no hint yet: ' + JSON.stringify(st.relay).slice(0, 160));
    await sleep(400); await shot('R2-plan-G01-last');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    res = await flyToResult([]);
    check(res.verdict === '没有借到力', 'the same line fails the same way');
    await cdp.clickSelector('#btnRetry'); await sleep(900);
    st = await state();
    const hint = await cdp.eval(`({ shown: getComputedStyle(document.querySelector('#relayHintBox')).display, text: document.querySelector('#relayHintText').textContent })`);
    check(st.relay.fail === 'front' && st.relay.failN === 2 && hint.shown === 'flex' && /公转/.test(hint.text), 'two of a kind in a row: a hint that changes no dial: ' + JSON.stringify(hint));
    await sleep(300); await shot('R2-plan-G01-hint');
    await cdp.clickSelector('#btnRelayHintX'); await sleep(250);
    check(await hintBox() === 'none' && (await state()).relay.theta === 20, 'the hint closes and leaves the plan alone');
    for (let k = 0; k < 30; k++) await cdp.clickSelector('#rcMinus');
    await sleep(400);
    st = await state();
    check(st.relay.theta === -10, 'the − button steps one detent per click: ' + st.relay.theta);
    check(await cdp.eval(`document.querySelector('#rcMinus').disabled`) === false && (await cdp.eval(`document.querySelector('#rcAngle').textContent`)) === '−10°', 'the angle read-out follows');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    res = await flyToResult([{ when: s => s.zone === 'jupiter', name: 'R2-flight-G01-flyby', hold: 400 }]);
    check(res.outcome.success === true && res.verdict === '飞掠完成 · 已越过中继线', 'closer behind Jupiter: enough help: ' + res.verdict);
    const rv = await relaySave();
    check(rv.best && rv.best.G01 && rv.best.G01.theta === -10 && rv.last.G01.theta === -10, 'the last flight and the personal best: ' + JSON.stringify(rv));
    await cdp.clickSelector('#btnRetry'); await sleep(900);        // "沿这条线再试"
    st = await state();
    check(st.screen === 'flight' && st.relay.phase === 'flight' && st.relay.theta === -10, 'after a pass, 再试 flies the same line again');
    return { failText: card.text, hint: hint.text.slice(0, 40), best: rv.best.G01, verdict: res.verdict };
  }));

  await run('relay', () => step('㉓ G03 时机：方向已定、五个出发日；换一天木星相对亮线的位置就变；亮线与上次虚线对齐到各自飞掠时的木星（相对木星）；第 0 天从前方经过，第 12 天通关', async () => {
    await open('level=G03&nobrief');
    let st = await state();
    const ctl = await cdp.eval(`({ days: [...document.querySelectorAll('#rcDays .rc-day')].map(e => e.textContent), on: document.querySelector('#rcDays .rc-day.on').textContent, minus: document.querySelector('#rcMinus').disabled, plus: document.querySelector('#rcPlus').disabled, status: document.querySelector('#statusChip').textContent })`);
    check(st.relay.theta === 20 && ctl.days.length === 5 && ctl.days.join() === '第 0 天,第 4 天,第 12 天,第 20 天,第 48 天' && ctl.on === '第 0 天', 'five launch days, day 0 to begin with: ' + JSON.stringify(ctl));
    check(ctl.minus && ctl.plus && /方向已定/.test(await cdp.eval(`document.querySelector('#hint').textContent`)), 'the direction is fixed: the −/＋ buttons are disabled and the hint says so');
    const d0 = st.relay.preview.d;
    await cdp.clickSelector('#rcDays [data-day="12"]'); await sleep(900);
    st = await state();
    check(st.relay.day === 12 && st.t0Day === 12 && Math.abs(st.relay.preview.d - d0) > 0.001, 'another day, another geometry: ' + JSON.stringify([d0, st.relay.preview.d]));
    await sleep(300); await shot('R3-plan-G03-d12');
    await cdp.key(']', 'BracketRight', 221); await sleep(250);
    check((await state()).relay.day === 20, '] moves a launch day on');
    await cdp.key('[', 'BracketLeft', 219); await cdp.key('[', 'BracketLeft', 219); await sleep(250);
    check((await state()).relay.day === 4, '[ moves it back');
    await cdp.clickSelector('#btnAimReset'); await sleep(500);
    st = await state();
    check(st.screen === 'aim' && st.relay.day === 0 && st.relay.theta === 20, 'the reset button puts the suggested plan back: ' + JSON.stringify([st.relay.day, st.relay.theta]));
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    let res = await flyToResult([]);
    check(res.outcome.type === 'lost_energy' && res.verdict === '没有借到力', 'on day 0 the fixed direction passes in front: ' + res.verdict);
    await cdp.clickSelector('#btnRetry'); await sleep(900);
    st = await state();
    check(st.relay.phase === 'plan' && st.relay.last === true && st.relay.day === 0, 'the handle again (a failure about Jupiter), the dashed line of day 0 kept');
    await cdp.clickSelector('#rcDays [data-day="12"]'); await sleep(1000);
    st = await state();
    check(st.relay.day === 12 && st.relay.last === true, 'the last flight stays while the day changes');
    await sleep(300); await shot('R3-plan-G03-d12-last');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const flown = relayFlight('G03', 12, 20, 0);
    check(flown.hash === st.hash, 'the browser and Node agree on the day-12 flight');
    res = await flyToResult([{ when: s => s.zone === 'jupiter', name: 'R3-flight-G03-flyby', hold: 400 }]);
    check(res.outcome.success === true && res.outcome.type === 'relay', 'day 12: Jupiter has come round: ' + JSON.stringify(res.outcome.type));
    const rv = await relaySave();
    check(rv.best.G03 && rv.best.G03.day === 12 && rv.best.G03.theta === 20, 'the best plan remembers the day: ' + JSON.stringify(rv.best));
    return { days: ctl.days, d0: +d0.toFixed(4), d12: +st.relay.preview.d.toFixed(4), outcome: res.outcome.type, years: +res.outcome.t.toFixed(2) };
  }));

  await run('relay', () => step('㉔ G04 土星来信：飞掠木星 → 出相遇区停一下（面板：速率变化、九档点火、土星随动视角）→ 逐档看预览 →「加速 2 格」→ 继续 → 取景区里掠过土星 → 结算（明信片、两项壮举、按钮都在屏内）→「回去拍一张」直接回到点火选择', async () => {
    await open('level=G04&nobrief');
    let st = await state();
    const plan = await cdp.eval(`({ inset: !!document.querySelector('#scene'), status: document.querySelector('#statusChip').textContent, readout: document.querySelector('#readout').textContent.replace(/\\s+/g, ' ') })`);
    check(st.relay.theta === -20 && /4 格/.test(plan.readout), 'G04 opens with the direction set and the correction tank named: ' + plan.readout);
    await sleep(300); await shot('R4-plan-G04');
    await cdp.clickSelector('#btnLaunch'); await sleep(250);
    for (let k = 0; k < 3; k++) { await cdp.key('s', 'KeyS', 83); await sleep(350); }     // fast-forward: the rim is a stop, not something to fly past
    await waitFor('window.__GS.state().relay.decision', 60000, 'the pause at Jupiter\'s rim'); await sleep(1200);
    st = await state();
    const panel = await cdp.eval(`({ shown: getComputedStyle(document.querySelector('#relayPanel')).display, head: document.querySelector('#relayPanel .rp-head').textContent, rows: [...document.querySelectorAll('#relayPanel .rp-row')].map(e => e.textContent.replace(/\\s+/g, ' ')).join(' | '), n: document.querySelectorAll('#relayPanel [data-n]').length, on: document.querySelector('#relayPanel .on').textContent, prev: document.querySelector('#rpPrev').textContent, status: document.querySelector('#statusChip').textContent, readout: getComputedStyle(document.querySelector('#readout')).display, caption: document.querySelector('#relayPanel .rp-text').textContent })`);
    check(st.relay.decision === true && panel.shown === 'block' && /飞掠木星完成/.test(panel.head) && /\+2\.51 km\/s/.test(panel.rows) && /未点火（纯引力）/.test(panel.rows), 'the flyby is settled at the rim, not before: ' + JSON.stringify(panel));
    check(panel.n === 9 && panel.on === '不点火' && panel.readout === 'none' && /从土星/.test(panel.prev), 'nine settings from 减速 4 格 to 加速 4 格, 不点火 to begin with; the panel has the numbers: ' + JSON.stringify([panel.n, panel.on, panel.readout, panel.prev]));
    check(/它决定你从土星的哪一侧经过/.test(panel.caption), 'the panel says what the burn decides');
    await sleep(300); await shot('R4-decision-G04');
    check((await cdp.eval(`document.querySelector('#rpBack').textContent`)) === '回到发射前', 'the choice also offers the way back to the launch');
    await cdp.clickSelector('#rpBack'); await sleep(900);
    st = await state();
    check(st.screen === 'aim' && st.relay.phase === 'plan' && st.relay.theta === -20 && (await cdp.eval(`getComputedStyle(document.querySelector('#relayPanel')).display`)) === 'none', '回到发射前 abandons the flight and returns to the handle: ' + JSON.stringify([st.screen, st.relay.phase]));
    await shot('R4-back-to-launch');
    await cdp.clickSelector('#btnLaunch');
    await waitFor('window.__GS.state().relay.decision', 60000, 'the pause at Jupiter\'s rim, again'); await sleep(1200);
    for (const [n, want] of [['-4', /离土星太远 · 最近 0\.147 AU/], ['-2', /离土星太远 · 最近 0\.114 AU/], ['4', /从土星后方掠过 · 最近 0\.021 AU · 取景区外/], ['1', /最近 0\.066 AU · 取景区外/]]) {
      await cdp.clickSelector(`#relayPanel [data-n="${n}"]`); await sleep(450);
      const t = await prevText();
      check(want.test(t), `choice ${n}: ${t}`);
    }
    await cdp.clickSelector('#relayPanel [data-n="2"]'); await sleep(500);
    check(/从土星后方进入取景区 · 最近 0\.051 AU/.test(await prevText()), 'the photo band: ' + await prevText());
    await sleep(300); await shot('R4-decision-G04-pick');
    await cdp.clickSelector('#rpGo'); await sleep(250);
    st = await state();
    check(st.screen === 'flight' && st.relay.decision === false && Math.abs(st.relay.k - 0.04) < 1e-9, '继续 resumes the flight with the burn taken: ' + JSON.stringify([st.screen, st.relay.k]));
    const flown = relayFlight('G04', 0, -20, 0.04);
    check(flown.hash === st.hash, 'the browser and Node agree on the whole flight, burn included');
    const res = await flyToResult([{ f: 0.45, name: 'R4-flight-G04-a' }, { when: s => s.zone === 'saturn', name: 'R4-flight-G04-saturn', hold: 450 }, { f: 0.93, name: 'R4-flight-G04-b' }], 90000);
    check(res.outcome.success === true && res.outcome.type === 'photo' && res.verdict === '土星来信', 'a photo in the band: ' + JSON.stringify([res.outcome.type, res.verdict]));
    const card = await cdp.eval(`({ post: getComputedStyle(document.querySelector('#resPostcard')).display, cap: document.querySelector('#postcardCap').textContent, cv: [document.querySelector('#postcardCv').width, document.querySelector('#postcardCv').height], ach: [...document.querySelectorAll('#resAch div')].map(e => e.textContent.replace(/\\s+/g, ' ')), alt: document.querySelector('#btnResAlt').textContent, relay: document.querySelector('#resultCard').classList.contains('relay'), fact: document.querySelector('#resFact').textContent.slice(0, 24) })`);
    check(card.post === 'block' && /拍摄距离 0\.051 AU/.test(card.cap) && card.cv.join() === '440,220' && card.relay, 'the postcard: ' + JSON.stringify(card));
    check(card.ach.length === 2 && /借到一把力/.test(card.ach[0]) && /土星来信/.test(card.ach[1]) && card.alt === '回去拍一张' && /给土星拍照/.test(card.fact), 'two feats, the way back to the burn, the knowledge card: ' + JSON.stringify(card));
    const boxes = await inView(1280, 720);
    check(boxes.btnResAlt && boxes.btnNext && boxes.btnRetry, '下一关 / 沿这条线再试 / 回去拍一张 all offered');
    await sleep(300); await shot('R4-result-G04');
    const rv = await relaySave();
    check(rv.achievements.includes('letter') && rv.photo.G04 && Math.abs(rv.photo.G04.dist - 0.0507) < 1e-3 && rv.best.G04.k === 0.04, 'photo and best plan are kept apart: ' + JSON.stringify([rv.photo, rv.best]));
    await cdp.clickSelector('#btnResAlt');
    await waitFor('window.__GS.state().relay.decision', 8000, 'back at the choice');
    await sleep(1200);
    st = await state();
    check(st.screen === 'flight' && st.relay.decision === true && (await cdp.eval(`document.querySelector('#relayPanel .on').textContent`)) === '不点火' && (await prevText()).includes('0.082'), '回去拍一张 returns to the choice (不点火 to begin with) without replaying the flyby');
    await cdp.clickSelector('#relayPanel [data-n="3"]'); await sleep(400);
    await cdp.clickSelector('#rpGo'); await sleep(250);
    const res2 = await flyToResult([], 90000);
    check(res2.outcome.type === 'photo', 'closer still: a photo too');
    const rv2 = await relaySave();
    // both records rank plans the same way (least correction fuel, then the shortest mission): the +2 格 photo stays
    check(rv2.best.G04.k === 0.04 && rv2.photo.G04.k === 0.04 && rv2.photo.G04.years === rv.photo.G04.years, 'a costlier photo replaces neither record: ' + JSON.stringify([rv2.best.G04, rv2.photo.G04]));
    return { panel: panel.rows, picks: '+2 格', outcome: res.outcome.type, closest: +res.outcome.closest.toFixed(4), achievements: card.ach.map(t => t.slice(0, 12)), records: { best: rv2.best.G04.k, photo: rv2.photo.G04.k } };
  }));

  await run('relay', () => step('㉕ G05 最后一推：−17° 出发 → 木星出区选「减速 2 格」→ 从土星后方再借一把 → 约 31.7 年越过 60 AU、再保持 30 天 →「逃出太阳系」；壮举「双星接力」；「下一关」接经典 1-1', async () => {
    await open('level=G05&nobrief');
    let st = await state();
    check(st.relay.theta === -17, 'the suggested direction of G05: ' + st.relay.theta);
    await cdp.key('ArrowLeft', 'ArrowLeft', 37); await sleep(250);
    check((await state()).relay.theta === -17.5, 'half-degree detents in G05');
    await cdp.key('ArrowRight', 'ArrowRight', 39); await sleep(250);
    await toDecision();
    await cdp.clickSelector('#relayPanel [data-n="-4"]'); await sleep(400);
    check(/从土星后方掠过/.test(await prevText()), 'the preview names the side: ' + await prevText());
    await cdp.clickSelector('#relayPanel [data-n="-1"]'); await sleep(400);
    check(await prevText() === '会撞上土星', 'the preview warns of a crash before it is flown: ' + await prevText());
    await cdp.clickSelector('#relayPanel [data-n="2"]'); await sleep(400);
    check(/从土星前方掠过/.test(await prevText()), 'burning the other way moves the route to the front: ' + await prevText());
    await cdp.clickSelector('#relayPanel [data-n="-2"]'); await sleep(400);
    check(/从土星后方掠过 · 最近 0\.020 AU/.test(await prevText()), '减速 2 格: ' + await prevText());
    await sleep(300); await shot('R5-decision-G05');
    await cdp.clickSelector('#rpGo'); await sleep(250);
    st = await state();
    const flown = relayFlight('G05', 0, -17, -0.04);
    check(flown.hash === st.hash && st.relay.k === -0.04, 'the browser and Node agree');
    for (let k = 0; k < 8; k++) { await cdp.key('s', 'KeyS', 83); await sleep(600); }     // fast-forward all the way: each press stops at the next event
    const res = await flyToResult([{ f: 0.08, name: 'R5-flight-G05-a' }, { when: s => s.zone === 'saturn', name: 'R5-flight-G05-saturn', hold: 450 }, { f: 0.5, name: 'R5-flight-G05-b' }, { f: 0.96, name: 'R5-flight-G05-c' }], 150000);
    check(res.outcome.success === true && res.outcome.type === 'escape' && res.verdict === '逃出太阳系', 'out of the Solar System: ' + JSON.stringify([res.outcome.type, res.verdict]));
    check(Math.hypot(res.outcome.x, res.outcome.y) >= 60 && res.outcome.E > 0 && res.outcome.t < 45, 'beyond 60 AU, unbound, inside the horizon: ' + JSON.stringify([Math.hypot(res.outcome.x, res.outcome.y).toFixed(1), res.outcome.E, res.outcome.t]));
    const card = await cdp.eval(`({ text: document.querySelector('#resText').textContent, ach: [...document.querySelectorAll('#resAch div')].map(e => e.textContent.replace(/\\s+/g, ' ')), alt: getComputedStyle(document.querySelector('#btnResAlt')).display })`);
    check(/木星和土星各推了一把/.test(card.text) && card.ach.length === 2 && /双星接力/.test(card.ach[1]) && card.alt === 'none', 'the words and the feat: ' + JSON.stringify(card));
    await inView(1280, 720);
    await sleep(300); await shot('R5-result-G05');
    const rv = await relaySave();
    check(rv.achievements.includes('double') && rv.best.G05 && rv.best.G05.k === -0.04, 'records: ' + JSON.stringify(rv));
    await cdp.clickSelector('#btnNext'); await sleep(500);
    st = await state();
    check(st.level === '1-1' && ['brief', 'aim'].includes(st.screen), 'after the last level of the chapter, 下一关 leads on to the classic campaign: ' + JSON.stringify([st.level, st.screen]));
    return { outcome: res.outcome.type, years: +res.outcome.t.toFixed(2), cross60: +(res.outcome.crossT || 0).toFixed(2), achievements: card.ach.map(t => t.slice(0, 12)), next: st.level };
  }));

  await run('relay', () => step('㉖ 存档与星图：旧存档（没有第一章的段落）照常读入，「开始」让老玩家接着玩经典关；星图上序章、中国深空在前、经典章节在后、共 19 关；带壮举的存档刷新后仍在；读不出来的存档另存备份并提示', async () => {
    const OLD = JSON.stringify(JSON.stringify({ version: 1, progress: { '1-1': { stars: 3, tries: 2, bestFuel: 12.6 }, '1-2': { stars: 2, tries: 3, bestFuel: 15.1 } }, settings: { sound: false, reducedMotion: true }, cards: ['1-1'], seenBrief: ['1-1', '1-2'] }));
    await open('', false);
    await cdp.eval(`localStorage.setItem('gravity-sling.save', ${OLD})`);
    await open('', false);
    let st = await state();
    check(st.progress['1-1'] && st.progress['1-1'].stars === 3 && st.progress['1-1'].bestFuel === 12.6 && st.progress['1-2'].stars === 2 && !st.progress.G01, 'an old save loads as it was: ' + JSON.stringify(st.progress));
    await cdp.clickSelector('#btnStart'); await sleep(400);
    st = await state();
    check(st.level === '1-3' && st.screen === 'brief', 'a player from before the chapter existed carries on with 1-3: ' + JSON.stringify([st.level, st.screen]));
    await cdp.eval('window.__GS.map()'); await sleep(600);
    const map = await cdp.eval(`({ titles: [...document.querySelectorAll('#chapters .chapter h3')].map(e => e.textContent), n: document.querySelectorAll('#chapters .lvl').length, sub: document.querySelector('#mapSub').textContent,
      open: ['G01', 'G02', '1-1', '1-2', '1-3', '4-1'].filter(id => document.querySelector('.lvl[data-id="' + id + '"]').getAttribute('aria-disabled') !== 'true'), first: document.querySelector('.lvl[data-id="G01"] .stars') ? document.querySelector('.lvl[data-id="G01"] .stars').textContent : document.querySelector('.lvl[data-id="G01"]').textContent.replace(/\\s+/g, ' ').slice(0, 60) })`);
    check(map.titles.length === 7 && map.titles[0] === '序章 · 借力远航' && map.titles[1] === '中国深空 · 山海问天' && map.titles[2] === '经典 · 第一章 逃逸线' && map.titles[6] === '自由飞行' && map.n === 19, 'the star map: ' + JSON.stringify(map.titles) + ' n=' + map.n);
    check(map.open.join() === 'G01,1-1,1-2,1-3' && /★ 5 \/ 30/.test(map.sub), 'unlocked: the first level of the chapter and the classic run so far; stars are still counted over the classic levels: ' + JSON.stringify(map));
    await shot('R6-map-old-save');
    const NEW = JSON.stringify(JSON.stringify({ version: 1, progress: { G01: { stars: 1, tries: 2 }, '1-1': { stars: 3, tries: 1, bestFuel: 12.6 } }, settings: { sound: false, reducedMotion: true }, cards: ['G01', '1-1'], seenBrief: ['G01', '1-1'],
      relay: { rules: 1, achievements: ['assist', 'letter'], best: { G01: { theta: -20, day: 0, k: 0, years: 1.36 } }, photo: { G04: { theta: -20, day: 0, k: 0.04, years: 2.72, dist: 0.0507 } }, last: {} } }));
    await cdp.eval(`localStorage.setItem('gravity-sling.save', ${NEW})`);
    await cdp.goto(PAGE + '?muted=1'); await waitFor('!!window.__GS', 8000, 'game boot'); await sleep(500);
    await cdp.clickSelector('#btnTitleMap'); await sleep(600);
    st = await state();
    const feats = await cdp.eval(`({ sub: document.querySelector('#mapSub').textContent, g01: document.querySelector('.lvl[data-id="G01"]').textContent.replace(/\\s+/g, ' '), g04: document.querySelector('.lvl[data-id="G04"]').getAttribute('aria-disabled') === 'true' })`);
    check(st.progress.G01 && st.progress.G01.stars === 1 && /壮举 2 \/ 4/.test(feats.sub) && /已完成 · 最佳 −20° · 不点火/.test(feats.g01) && feats.g04 === true, 'the chapter\'s records survive a reload; the map counts the feats and shows the best plan: ' + JSON.stringify(feats));
    await sleep(300); await shot('R6-map-feats');
    await clickMapLevel('G01'); await sleep(500);
    st = await state();
    check(st.level === 'G01' && st.screen === 'aim' && st.relay.phase === 'plan', 'a level whose briefing was seen opens straight into planning: ' + JSON.stringify([st.level, st.screen]));
    const readout = await cdp.eval(`document.querySelector('#readout').textContent.replace(/\\s+/g, ' ')`);
    check(/个人最佳\s*−20° · 不点火/.test(readout), 'the best plan is named on the planning screen: ' + readout);
    // a save that cannot be read: the text is kept before anything overwrites it, the player is told, the game runs on a fresh save
    const junk = '{"version":1,"progress":{"1-1":{"stars":';
    await cdp.eval(`localStorage.setItem('gravity-sling.save', ${JSON.stringify(junk)})`);
    await cdp.goto(PAGE + '?muted=1'); await waitFor('!!window.__GS', 8000, 'game boot'); await sleep(600);
    const bad = await cdp.eval(`({ toast: document.querySelector('#toast').className.includes('show') ? document.querySelector('#toast').textContent : '', kept: localStorage.getItem('gravity-sling.save.broken'), screen: window.__GS.state().screen, progress: Object.keys(window.__GS.state().progress).length })`);
    check(/读不出来/.test(bad.toast) && /另存备份/.test(bad.toast) && bad.kept === junk && bad.screen === 'title' && bad.progress === 0, 'an unreadable save: kept, said, a fresh start: ' + JSON.stringify(bad));
    await shot('R6-broken-save');
    return { oldSave: '1-1 ★3 kept', startForOldPlayer: '1-3', map: map.titles, unlocked: map.open, feats: feats.sub, unreadable: 'kept + said, fresh start' };
  }));

  await run('tutorial', () => step('②c 经典 1-1：从星图/地址进入（老玩家的入口不变）→ 简报 →「开始规划」进入瞄准', async () => {
    await open('level=1-1');                                     // a fresh save again: the briefing comes first
    let st = await state();
    check(st.screen === 'brief' && st.level === '1-1', 'expected the 1-1 briefing, got ' + JSON.stringify([st.screen, st.level]));
    await cdp.clickSelector('#btnBriefGo'); await sleep(900);
    st = await state();
    check(st.screen === 'aim' && st.level === '1-1' && !st.relay, 'expected 1-1 planning, the classic way: ' + JSON.stringify([st.screen, st.level, st.relay]));
    return st.status;
  }));

  await run('tutorial', () => step('③ 瞄准即反馈：轻推 → 黄线「会被太阳拉回来」；满速逆行 → 红线「会被太阳烤化」', async () => {
    await dragAim(4, 0);
    await waitFor(`window.__GS.state().previewKind === 'warn'`, 2500, 'amber preview');
    const weak = await state(); await shot('04-aim-1-1-weak');
    await dragAim(18, 180);                         // cancel almost all of Earth's orbital speed: the only way to fall into the Sun
    await waitFor(`window.__GS.state().previewKind === 'bad'`, 2500, 'red preview');
    const sun = await state(); await shot('05-aim-1-1-sun');
    check(/太阳/.test(weak.status) && /太阳/.test(sun.status), 'status chip should explain both: ' + weak.status + ' / ' + sun.status);
    return { weak: weak.status, sun: sun.status };
  }));

  await run('tutorial', () => step('④ 重置瞄准 → 弱推发射 → 结算页给出失败诊断', async () => {
    await cdp.clickSelector('#btnAimReset'); await sleep(220);
    check((await state()).dv === 0, '重置瞄准 did not clear the aim');
    await dragAim(5, 0);
    await cdp.clickSelector('#btnLaunch'); await sleep(220);
    const st = await state();
    check(st.screen === 'flight', '发射 did not start the flight');
    // the mission clock. (Days 0-15 flash by in a fraction of a second here, so the first fortnight is
    // checked on the formatter itself: every value from 2 to 15 days used to read "0 个月".)
    const table = await cdp.eval('[0, 2, 15, 16, 44, 46, 90, 354, 358, 365.25, 365.25 + 183, 730.5].map(d => window.__GS.fmtTime(d / 365.25))');
    check(table[0] === '0 天' && table[1] === '2 天' && table[2] === '15 天' && table[3] === '16 天' && table[4] === '44 天' && table[5] === '2 个月'
      && table[6] === '3 个月' && table[7] === '1 年' && table[8] === '1 年' && table[9] === '1 年' && table[10] === '1 年 6 个月' && table[11] === '2 年',
      'mission clock table: ' + table.join(' | '));
    const clock = [];
    for (let k = 0; k < 6; k++) { await sleep(160); clock.push(await cdp.eval(`[...document.querySelectorAll('#readout .row')].map(e => e.textContent).find(t => t.includes('任务时间')) || ''`)); }
    check(clock.every(t => /^任务时间\s*\d+ (天|个月|年)/.test(t)), 'mission clock on screen: ' + clock.join(' | '));
    const node = nodeFlight(st);
    check(node.hash === st.hash, `browser hash ${st.hash} !== node hash ${node.hash} | plan dv ${st.dv} phi ${st.phi} day ${st.t0Day} | n ${st.n} vs ${node.n} | outcome ${JSON.stringify(st.outcome && st.outcome.type)} vs ${node.outcome.type}`);
    check(node.outcome.success === false, 'the amber line must not succeed');
    const res = await flyToResult([{ f: 0.35, name: '06-flight-1-1-fail-a' }, { f: 0.85, name: '06-flight-1-1-fail-b' }]);
    check(res.outcome.success === false && res.verdict !== '任务成功', 'weak burn must fail');
    check(res.verdict.length > 0, 'failure verdict needs a diagnosis title');
    await shot('07-result-1-1-fail');
    return { verdict: res.verdict, outcome: res.outcome.type + '/' + res.outcome.reason, hash: res.hash, clock: table.join(' | ') };
  }));

  await run('tutorial', () => step('⑤ R 重试 → 真实鼠标拖出参考解（绿线）→ 发射 → 3 星通关 1-1', async () => {
    await cdp.key('r', 'KeyR', 82); await sleep(600);
    let st = await state();
    check(st.screen === 'aim', 'R should return to planning');
    const ref = calibration['1-1'].reference;
    await dragAim(ref.dv, ref.phi, 0.12);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview');
    st = await state(); await shot('08-aim-1-1-ok');
    await cdp.clickSelector('#btnLaunch'); await sleep(180);
    st = await state();
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.success === true, 'the green line must be a real solution (node hash ' + node.hash + ' vs ' + st.hash + ')');
    const res = await flyToResult([{ f: 0.18, name: '09-flight-1-1-a' }, { f: 0.5, name: '09-flight-1-1-b' }, { f: 0.88, name: '09-flight-1-1-c' }]);
    check(res.outcome.success === true && res.verdict === '任务成功', 'reference plan should succeed in the browser: ' + JSON.stringify(res.outcome));
    check(res.stars === '★★★', 'expected ★★★ at the par burn, got ' + res.stars);
    await shot('10-result-1-1-ok');
    return { stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3), outcome: res.outcome.type, hash: res.hash };
  }));

  await run('tutorial', () => step('⑥ 结算 → 星图：1-1 三星入档、1-2 解锁、1-3 仍锁；科普卡解锁', async () => {
    await cdp.clickSelector('#btnResMap'); await sleep(350);
    const st = await state();
    check(st.screen === 'map', 'expected the star map');
    const v = await cdp.eval(`({ l12: document.querySelector('.lvl[data-id="1-2"]').getAttribute('aria-disabled') !== 'true', l13: document.querySelector('.lvl[data-id="1-3"]').getAttribute('aria-disabled') === 'true', sub: document.querySelector('#mapSub').textContent, saved: localStorage.getItem('gravity-sling.save') || '' })`);
    check(v.l12 && v.l13, 'unlock chain broken: ' + JSON.stringify(v));
    check(st.progress['1-1'] && st.progress['1-1'].stars === 3, 'progress not recorded');
    check(v.saved.includes('1-1'), 'progress not written to localStorage');
    const best = await cdp.eval(`(document.querySelector('.lvl[data-id="1-1"] .stars') || { textContent: '' }).textContent`);
    check(/★★★/.test(best) && /最佳 Δv 12\.6/.test(best), 'the map shows the best run next to its stars: ' + best);
    await sleep(700); await shot('11-map');
    // the star map's way back to the title: Escape, and (asserted at the end of this step) the 返回标题 button
    await cdp.key('Escape', 'Escape', 27); await sleep(350);
    check((await state()).screen === 'title', 'Escape on the star map should return to the title');
    await cdp.clickSelector('#btnTitleMap'); await sleep(450);
    check((await state()).screen === 'map', '「星图」should reopen the map');
    await cdp.clickSelector('#btnCards'); await sleep(300); await shot('12-cards');
    const closeBox = await cdp.eval(`(() => { const r = document.querySelector('#btnCardsClose').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; })()`);
    check(closeBox[1] >= 0 && closeBox[3] <= 720 && closeBox[0] >= 0 && closeBox[2] <= 1280, 'the cards dialog must keep its 完成 button in view without scrolling (the tenth card used to push it below the fold): ' + closeBox);
    const cards = await cdp.eval(`[...document.querySelectorAll('#cardList .fact')].map(e => [e.classList.contains('locked'), e.textContent.slice(0, 40)])`);
    check(cards.length === 18 && cards[8][0] === false && /先驱者 10 号/.test(cards[8][1]) && cards.slice(0, 8).every(c => c[0]) && cards.slice(9).every(c => c[0]), 'only the 1-1 knowledge card should be revealed (relay then China cards come before classic): ' + JSON.stringify(cards.map(c => c[0])));
    await cdp.clickSelector('#btnCardsClose'); await sleep(250);
    // navigation: a locked card answers with what unlocks it (it is not a dead disabled button),
    // and the map has a visible way back to the title for pointer players (it used to be Esc-only)
    await clickMapLevel('1-3'); await sleep(300);
    const lockToast = await cdp.eval(`document.querySelector('#toast').textContent`);
    check((await state()).screen === 'map' && /先完成「偷速度」/.test(lockToast), 'a locked card must say what unlocks it: ' + lockToast);
    await cdp.clickSelector('#btnMapTitle'); await sleep(350);
    check((await state()).screen === 'title', '「返回标题」must leave the map for the title');
    await cdp.clickSelector('#btnTitleMap'); await sleep(450);
    check((await state()).screen === 'map', 'back on the map for the next step');
    return { mapSub: v.sub, unlocked: '1-2', locked: '1-3', best };
  }));

  await run('1-2', () => step('⑦ 星图点选 1-2 → 简报 → 规划：同样的推力第 0 天不成立，真实点击时间条到参考出发日路线变绿', async () => {
    await clickMapLevel('1-2'); await sleep(300);
    let st = await state();
    check(st.screen === 'brief' && st.level === '1-2', 'expected the 1-2 briefing');
    await shot('13-brief-1-2');
    await cdp.clickSelector('#btnBriefGo'); await sleep(1000);
    const ref = refOf('1-2'), day = refDay('1-2');
    check(await cdp.eval(`getComputedStyle(document.querySelector('#timeRow')).display`) === 'flex', '1-2 has a launch window: the time slider must be visible');
    await dragAim(ref.dv, ref.phi, 0.12);
    await sleep(600);
    const s0 = await state();
    // a route that misses shows Jupiter where it is at launch. (On its way to the reference thrust the
    // pointer passed positions whose route did meet Jupiter: that planet is still gliding back, so wait.)
    const restGap = await drawnWhereItIs('jupiter');
    check(Math.abs(restGap) < 2e-3, 'a route that misses must show Jupiter where it is at launch: off by ' + restGap);
    await shot('14-aim-1-2-day0');
    const g0 = await planets();
    const t = await clickTime(day);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'route turns green at day ' + day);
    const s1 = await state();
    // after a real click on the slider the arrow keys belong to the aim again (the hint says ← → = direction)
    const held = await cdp.eval(`document.activeElement === document.querySelector('#timeRange')`);
    check(!held, 'the time slider must not keep the focus after a pointer click');
    await cdp.key('ArrowRight', 'ArrowRight', 39); await sleep(220);
    const s2 = await state();
    check(s2.phi !== s1.phi && s2.t0Day === s1.t0Day, `after using the slider, → must turn the aim and not the day: phi ${s1.phi} -> ${s2.phi}, day ${s1.t0Day} -> ${s2.t0Day}`);
    await cdp.key('ArrowLeft', 'ArrowLeft', 37); await sleep(220);
    check((await state()).t0Day === s1.t0Day, '← must turn the aim back');
    // the planets are drawn at the chosen launch day: the drawn Earth is the launch pad, and the
    // slider really moves Jupiter along its orbit (both used to be frozen at a stale flight clock)
    const g = await planets(), gap = x => Math.hypot(x.l[0] - x.e[0], x.l[1] - x.e[1]);
    check(gap(g0) < 1 && gap(g) < 1, `drawn Earth must sit on the launch pad: ${gap(g0).toFixed(2)} / ${gap(g).toFixed(2)} px`);
    check(Math.hypot(g.j[0] - g0.j[0], g.j[1] - g0.j[1]) > 20, `the time slider must move Jupiter along its orbit: ${JSON.stringify([g0.j, g.j])}`);
    // a route that meets it shows it where the meeting is
    const meetGap = await meetsWhereDrawn('jupiter');
    check(Math.abs(meetGap) < 2e-3, 'Jupiter must be drawn exactly where the route passes it: off by ' + meetGap);
    await sleep(400); await shot('15-aim-1-2-later');
    return { day0: s0.previewKind, day0status: s0.status, [`day${day}`]: s1.previewKind, sliderByRealClick: t.byClick, t0Day: s1.t0Day, earthGapPx: +gap(g).toFixed(2), jupiterMovedPx: Math.round(Math.hypot(g.j[0] - g0.j[0], g.j[1] - g0.j[1])), restGap, meetGap };
  }));

  await run('1-2', () => step('⑧ 1-2 发射 → S 快进到引力圈 → 空格暂停/继续 → 木星背后掠过 → 逃逸成功 → 「下一关」', async () => {
    await cdp.clickSelector('#btnLaunch'); await sleep(260);
    let st = await state();
    const node = nodeFlight(st);
    check(node.hash === st.hash, 'hash mismatch browser ' + st.hash + ' vs node ' + node.hash);
    const gains = node.flybys.map(f => f.body + ' ' + f.dv.toFixed(2));
    await cdp.key('s', 'KeyS', 83);                                   // 快进: jump to the next event
    await waitFor(`(() => { const s = window.__GS.state(); return s.zone === 'jupiter' && s; })()`, 4000, 'skip to the Jupiter ring');
    await cdp.key(' ', 'Space', 32); await sleep(120);
    const a = await state(); await sleep(450); const b = await state();
    check(a.playing === false && Math.abs(a.travel - b.travel) < 1e-6, 'Space must freeze the playback');
    await shot('16-flight-1-2-paused');
    await cdp.key(' ', 'Space', 32); await sleep(150);
    check((await state()).playing === true, 'Space must resume');
    const res = await flyToResult([{ f: 0.55, name: '17-flight-1-2-jupiter' }, { f: 0.97, name: '18-flight-1-2-escape' }]);
    check(res.outcome.success === true && res.verdict === '任务成功', '1-2 must succeed: ' + JSON.stringify(res.outcome));
    check(node.flybys.some(f => f.body === 'jupiter' && f.dv > 1), 'the Jupiter pass should add speed: ' + gains);
    await shot('19-result-1-2-ok');
    await cdp.clickSelector('#btnNext'); await sleep(350);
    st = await state();
    check(st.screen === 'brief' && st.level === '1-3', '「下一关」 should open 1-3, got ' + JSON.stringify([st.screen, st.level]));
    await cdp.key('Escape', 'Escape', 27); await sleep(300);
    check((await state()).screen === 'map', 'Escape from the briefing should return to the star map');
    return { flybys: gains, stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3), skipTo: 'jupiter', hash: res.hash };
  }));


  for (const id of ['1-3', '3-2']) await run(id, () => step(`${id === '1-3' ? '⑨' : '⑫'} ${id} ${byId(id).name}：时间条 + 拖拽 → 绿线 → 发射 → 结算`, async () => {
    await open('level=' + id + '&nobrief');
    const ref = refOf(id), day = refDay(id);
    const t = await clickTime(day);
    await dragAim(ref.dv, ref.phi, 0.12);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview');
    const st = await state();
    const g = await planets('itokawa'), gap = Math.hypot(g.l[0] - g.e[0], g.l[1] - g.e[1]);
    check(gap < 1, id + ': drawn Earth must sit on the launch pad at day ' + day + ': ' + gap.toFixed(2) + ' px');
    const target = id === '1-3' ? 'jupiter' : 'itokawa', mg = await meetsWhereDrawn(target);
    check(Math.abs(mg) < 2e-3, id + ': the target must be drawn exactly where the route meets it: off by ' + mg);
    await sleep(350); await shot(`${id === '1-3' ? '20' : '28'}-aim-${id}`);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    const f0 = await state(), node = nodeFlight(f0);
    check(node.hash === f0.hash, 'hash mismatch browser ' + f0.hash + ' vs node ' + node.hash);
    const tag = id === '1-3' ? '21' : '29';
    const res = await flyToResult([{ hold: 450, name: `${tag}-flight-${id}-a`, when: s => s.zone }, { f: 0.95, name: `${tag}-flight-${id}-b` }]);
    check(res.outcome.success === true && res.verdict === '任务成功', id + ' reference must succeed: ' + JSON.stringify(res.outcome));
    await shot(`${id === '1-3' ? '22' : '30'}-result-${id}`);
    return { day: f0.t0Day, byClick: t.byClick, stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3), outcome: res.outcome.type, flybys: node.flybys.map(f => f.body + ' ' + f.dv.toFixed(2)), years: +node.flightYears.toFixed(2) };
  }));

  await run('2-1', () => step('⑩ 2-1 远航：预置方案出发（预测线只画到测控距离，不透露成败）→ 飞近木星自动暂停 → 真实拖拽点火修正 → 绿线 → 借木星逃逸', async () => {
    await open('level=2-1&nobrief');
    const preset = byId('2-1').preset;
    let st = await state();
    check(st.screen === 'aim' && Math.abs(st.dv - preset.dv) < 1e-6 && Math.abs(st.phi - preset.phi) < 1e-6, "the mission team's plan should be loaded");
    check(await cdp.eval(`getComputedStyle(document.querySelector('#timeRow')).display`) === 'none', 'the launch day is fixed: no time slider');
    await sleep(700);
    st = await state();
    check(st.previewLimit != null && st.previewLimit < st.previewN - 2, 'the prediction must stop at the tracking range');
    check(st.previewKind === 'info', 'beyond the tracking range the line must not give the verdict away: ' + st.previewKind);
    check(st.meets.length === 0, 'behind the fog the target stays where it is at launch: nothing about the meeting is given away');
    check(/飞近了才能算准/.test(st.status), 'status should say the slingshot is not computable yet: ' + st.status);
    await shot('23-aim-2-1');
    await dragAim(preset.dv, preset.phi, 0.12);                 // a real drag still replaces the plan
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const base = nodeFlight(st);
    check(base.hash === st.hash, 'hash mismatch');
    check(base.outcome.success === false, 'the plan as issued must not succeed: the burn is the point');
    const ap = await waitFor(`(() => { const s = window.__GS.state(); return s.screen === 'flight' && s.playing === false && s.await === true && { i: Math.round(s.playIdx), status: s.status }; })()`, 30000, 'auto-pause at the correction point');
    await sleep(900);
    st = await state();
    await meetsWhereDrawn('jupiter').then(g => check(Math.abs(g) < 2e-3, 'once revealed, Jupiter must be drawn exactly where the route passes it: off by ' + g));
    await shot('24-flight-2-1-reveal');
    const i = Math.round(st.playIdx), found = findCorrection(st, i, calibration['2-1'].reference.corrections[0]);
    check(found.dvx != null, `no completing burn found at the reveal point ${i}`);
    const d = await dragCorrection(found.dvx, found.dvy);
    await sleep(300);
    const mid = await state();
    await shot('25-flight-2-1-burn-drag');
    check(mid.previewKind === 'ok', 'the burn preview should be green: ' + mid.previewKind + ' / ' + mid.status);
    check(/点火 .*km\/s/.test(mid.status), 'the status should show the burn size: ' + mid.status);
    await cdp.mouse('mouseReleased', d.x1, d.y1);
    await sleep(350);
    st = await state();
    check(st.corr === 1 && st.playing === true && st.await === false, 'releasing must commit one burn and resume');
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.success, 'hash mismatch after the burn');
    const res = await flyToResult([{ hold: 500, name: '26-flight-2-1-jupiter', when: s => s.zone === 'jupiter' }, { f: 0.97, name: '27-flight-2-1-escape' }]);
    check(res.outcome.success === true && res.verdict === '任务成功', '2-1 must succeed after the burn: ' + JSON.stringify(res.outcome));
    await shot('28-result-2-1');
    return { pausedAt: i, pauseStatus: ap.status, burnKms: +(Math.hypot(found.dvx, found.dvy) * GS.KMS).toFixed(3), searchTries: found.tries, dragStatus: mid.status, stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3), flybys: node.flybys.map(f => f.body + ' ' + f.dv.toFixed(2)) };
  }));

  await run('2-2', () => step('⑪ 2-2 巡游：预置方案差一点进土星圈（状态条报出差值）→ 出发 → 空格暂停 → 真实拖拽修正 → 木星、土星连掠逃逸', async () => {
    await open('level=2-2&nobrief');
    const preset = byId('2-2').preset, ref = calibration['2-2'].reference;
    let st = await state();
    check(Math.abs(st.dv - preset.dv) < 1e-6 && Math.abs(st.phi - preset.phi) < 1e-6, "the mission team's plan should be loaded");
    await sleep(700);
    st = await state();
    check(st.previewLimit == null, '2-2 shows the whole prediction');
    check(st.previewKind !== 'ok' && /土星/.test(st.status), 'the plan as issued must miss, and the chip should say by how much: ' + st.previewKind + ' / ' + st.status);
    await shot('31-aim-2-2');
    await dragAim(preset.dv, preset.phi, 0.12);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const base = nodeFlight(st);
    check(base.hash === st.hash && base.outcome.success === false, 'hash mismatch / the plan as issued must not succeed');
    const p = await pauseAfter(Math.max(2, ref.corrections[0].i - 30));
    await sleep(600);
    st = await state();
    check(/可修正/.test(st.status) && /土星/.test(st.status), 'paused chip should report the Saturn gap: ' + st.status);
    const chip = st.status;
    const i = Math.round(st.playIdx), found = findCorrection(st, i, ref.corrections[0]);
    check(found.dvx != null, `no completing burn found from sample ${i}`);
    const d = await dragCorrection(found.dvx, found.dvy);
    await sleep(300);
    const mid = await state();
    await shot('32-flight-2-2-corr-drag');
    check(mid.previewKind === 'ok', 'the burn preview should be green: ' + mid.previewKind + ' / ' + mid.status);
    // the handle shows the drag (it used to be a zero-length arrow), and the new route meets both giants:
    // both must be drawn where it passes them (Saturn used to stay at its launch-day place, 42 degrees off)
    check(mid.drag && (mid.drag.px !== 0 || mid.drag.py !== 0), 'the burn handle must show the drag under way: ' + JSON.stringify(mid.drag));
    const jupGap = await meetsWhereDrawn('jupiter'), satGap = await meetsWhereDrawn('saturn');
    check(Math.abs(jupGap) < 2e-3 && Math.abs(satGap) < 2e-3, `both giants must be drawn where the new route passes them: off by ${jupGap} / ${satGap}`);
    await cdp.mouse('mouseReleased', d.x1, d.y1);
    await sleep(350);
    st = await state();
    check(st.corr === 1 && st.playing === true, 'one burn committed');
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.success, 'hash mismatch after the burn');
    const passed = node.flybys.filter(f => ['jupiter', 'saturn'].includes(f.body)).map(f => f.body);
    const res = await flyToResult([{ hold: 450, name: '33-flight-2-2-jupiter', when: s => s.zone === 'jupiter' }, { hold: 450, name: '34-flight-2-2-saturn', when: s => s.zone === 'saturn' }]);
    check(res.outcome.success === true && res.verdict === '任务成功', '2-2 must succeed: ' + JSON.stringify(res.outcome));
    await shot('35-result-2-2');
    return { pausedAt: i, pausedChip: chip, burnKms: +(Math.hypot(found.dvx, found.dvy) * GS.KMS).toFixed(3), searchTries: found.tries, passed, flybys: node.flybys.map(f => f.body + ' ' + f.dv.toFixed(2)), stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3), drawnAtMeeting: [+jupGap.toFixed(4), +satGap.toFixed(4)], handlePx: [Math.round(mid.drag.px), Math.round(mid.drag.py)] };
  }));


  await run('3-1', () => step('⑬ 3-1 天问·刹车：出发方案已锁定（真实拖拽、方向键、重置按钮都动不了）→ 飞到近火点自动暂停 → 照着红色制动箭头拖 1.2 km/s → 捕获成功', async () => {
    await open('level=3-1&nobrief');
    const ref = calibration['3-1'].reference, level = byId('3-1'), L = GS.compileLevel(level);
    let st = await state();
    const dv0 = st.dv, phi0 = st.phi;
    check(Math.abs(dv0 - ref.dv) < 1e-6 && Math.abs(phi0 - ref.phi) < 1e-6 && st.t0Day === 0, `the issued plan must be loaded: ${JSON.stringify([st.dv, st.phi, st.t0Day])}`);
    // locked: a real drag on the planet, the aim keys and the reset button all leave the plan alone
    await settle();
    const p = await cdp.eval('window.__GS.earthScreen()'), sc = await cdp.eval('window.__GS.aimScale()');
    await cdp.drag(p[0], p[1], p[0] + 2.5 * sc, p[1] - 1.5 * sc, 10);
    await cdp.key('ArrowUp', 'ArrowUp', 38); await cdp.key('ArrowRight', 'ArrowRight', 39); await cdp.key('r', 'KeyR', 82);
    await sleep(250);
    st = await state();
    check(st.dv === dv0 && st.phi === phi0, `the plan is locked, but the aim moved to ${st.dv} / ${st.phi}`);
    const resetVisible = await cdp.eval(`(() => { const b = document.querySelector('#btnAimReset'); return !!b && b.offsetParent !== null; })()`);
    check(!resetVisible, 'an issued plan has nothing to reset: the reset button should be hidden');
    check(st.dv === dv0 && st.phi === phi0, 'the plan is still the issued one: ' + st.dv + ' / ' + st.phi);
    const hint = await cdp.eval(`document.querySelector('#hint').textContent`);
    check(/出发方案已定/.test(hint), 'the hint must say the plan is fixed: ' + hint);
    await shot('36-aim-3-1-locked');
    await sleep(2600);                                                 // let the lock toast fade
    st = await state();
    check(st.previewKind !== 'ok' && st.previewLimit == null, 'launch alone must not capture');
    check(/最近 0\.0\d AU/.test(st.status), 'the status must say how close the pass is: ' + st.status);
    await meetsWhereDrawn('mars').then(g => check(Math.abs(g) < 2e-3, 'Mars must be drawn exactly where the issued route passes it: off by ' + g));
    const aimStatus = st.status;
    await shot('36-aim-3-1');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const node0 = nodeFlight(st);
    check(node0.hash === st.hash, 'hash mismatch');
    const ap = await waitFor(`(() => { const s = window.__GS.state(); return s.screen === 'flight' && s.playing === false && s.retro === true && { i: Math.round(s.playIdx), status: s.status, n: s.n }; })()`, 40000, 'auto-pause at Mars periapsis');
    await sleep(900);
    st = await state();
    check(st.zone === 'mars', 'auto-pause must happen inside the Mars ring');
    await shot('37-flight-3-1-periapsis');
    const i = Math.round(st.playIdx), dir = await cdp.eval('window.__GS.state().retroDir');
    check(Array.isArray(dir) && Math.abs(Math.hypot(dir[0], dir[1]) - 1) < 1e-9, 'the brake arrow must be a unit vector in world axes: ' + JSON.stringify(dir));
    // exactly what the briefing tells the player: drag about 1.2 km/s along the red brake arrow
    // (the arrow used to point against the SUN-frame velocity, 107 degrees off, and never captured)
    const found = { dvx: dir[0] * 1.2 / GS.KMS, dvy: dir[1] * 1.2 / GS.KMS };
    const alongArrow = GS.simulate(level, aim.planFromDv(L, st.t0Day * DAY, st.dv, st.phi, [{ i, dvx: found.dvx, dvy: found.dvy }]));
    check(alongArrow.outcome.type === 'capture', 'a drag along the arrow must capture: ' + JSON.stringify(alongArrow.outcome));
    const d = await dragCorrection(found.dvx, found.dvy);
    await sleep(350);
    const mid = await state();
    await shot('38-flight-3-1-brake-drag');
    check(mid.previewKind === 'ok', 'capture preview should be green: ' + mid.previewKind + ' / ' + mid.status);
    await cdp.mouse('mouseReleased', d.x1, d.y1);
    await sleep(350);
    st = await state();
    check(st.corr === 1 && st.playing === true && st.retro === false, 'release commits the burn and resumes');
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.type === 'capture', 'hash mismatch / not a capture in node: ' + JSON.stringify(node.outcome));
    const res = await flyToResult([{ hold: 600, name: '39-flight-3-1-orbiting', when: (s, k) => s.zone === 'mars' && k > 0 }, { f: 0.93, name: '40-flight-3-1-orbiting-b' }]);
    check(res.outcome.success === true && res.outcome.type === 'capture' && res.verdict === '任务成功', '3-1 must end captured: ' + JSON.stringify(res.outcome));
    await shot('41-result-3-1');
    return { autoPauseAt: i, pauseStatus: ap.status, locked: true, plan: [dv0, phi0], aimStatus: aimStatus, brakeKms: +(Math.hypot(found.dvx, found.dvy) * GS.KMS).toFixed(3), alongArrow: true, dragStatus: mid.status, stars: res.stars, years: +node.flightYears.toFixed(3) };
  }));

  await run('3-1', () => step('⑬b 3-1 没刹住车：轻点取消点火（不耗燃料，仍停在点火窗口）→ 快进结算给出诊断；只点 0.4 km/s 仍飞掠；R 重试回到锁定的出发方案', async () => {
    const ref = calibration['3-1'].reference, level = byId('3-1'), L = GS.compileLevel(level);
    const paused = () => waitFor(`(() => { const s = window.__GS.state(); return s.screen === 'flight' && s.playing === false && s.retro === true && s.zone === 'mars'; })()`, 40000, 'auto-pause at Mars periapsis');
    // a tap on the probe is a cancelled burn: nothing is spent, and the game stays paused where it was
    // (at the brake window: the tap used to restart playback and let the window slip by)
    // both flights keep the browser profile: the save step further down needs the progress made so far
    await open('level=3-1&nobrief', false);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    await paused();
    const before = await state();
    const p = await cdp.eval('window.__GS.probeScreen()');
    await cdp.mouse('mouseMoved', p[0], p[1], { button: 'none', buttons: 0 });
    await cdp.mouse('mousePressed', p[0], p[1]); await cdp.mouse('mouseReleased', p[0], p[1]);
    await sleep(250);
    let st = await state();
    check(st.corr === 0 && st.playing === false && Math.abs(st.fuelUsed - before.fuelUsed) < 1e-9, 'a tap must cancel the burn, spend nothing and leave the game paused: ' + JSON.stringify([st.corr, st.playing, st.fuelUsed, before.fuelUsed]));
    check(st.retro === true && st.zone === 'mars', 'inside the ring the brake window stays open: ' + JSON.stringify([st.retro, st.zone]));
    await shot('37-flight-3-1-tap-cancel');
    await cdp.key('s', 'KeyS', 83);
    let res = await flyToResult([], 15000);
    check(res.outcome.success === false && res.verdict === '从火星身边飞了过去', 'an unbraked flyby must end with its diagnosis: ' + res.verdict);
    await cdp.key('r', 'KeyR', 82); await sleep(500);
    st = await state();
    check(st.screen === 'aim' && Math.abs(st.dv - ref.dv) < 1e-9 && Math.abs(st.phi - ref.phi) < 1e-9, 'R must bring back the issued plan: ' + JSON.stringify([st.screen, st.dv, st.phi]));
    // a tap of the engine along the brake arrow (0.4 km/s) is not a capture: measured band is 0.8-1.75
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    await paused();
    st = await state();
    const base = nodeFlight(st), i = Math.round(st.playIdx), mars = L.byId.mars, th = mars.phase0 + mars.omega * (base.t0 + i * base.dt);
    const rvx = base.VX[i] + mars.a * mars.omega * Math.sin(th), rvy = base.VY[i] - mars.a * mars.omega * Math.cos(th), f = 0.4 / GS.KMS / Math.hypot(rvx, rvy);
    const d = await dragCorrection(-rvx * f, -rvy * f);
    await sleep(350);
    const mid = await state();
    await shot('38-flight-3-1-weak-drag');
    check(mid.dragging === true && mid.previewKind !== 'ok', 'the weak brake is drawn and is not a capture: ' + mid.previewKind + ' / ' + mid.status);
    await cdp.mouse('mouseReleased', d.x1, d.y1);
    await sleep(350);
    st = await state();
    check(st.corr === 1 && st.playing === true && st.retro === false, 'the weak brake is committed and the flight resumes');
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.type === 'miss', 'hash mismatch / not a miss in node: ' + JSON.stringify(node.outcome));
    res = await flyToResult([{ f: 0.8, name: '40-flight-3-1-weak-a' }], 40000);
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(res.outcome.success === false && res.verdict === '从火星身边飞了过去' && /相对速度/.test(text) && !/还有/.test(text), 'weak brake verdict: ' + res.verdict + ' | ' + text);
    await shot('41-result-3-1-weak');
    return { tap: 'cancelled, nothing spent, still paused at the brake window', weakKms: 0.4, verdict: res.verdict, text: text.replace(/\n/g, ' / ') };
  }));

  await run('3-1', () => step('⑬c 3-1 点火拖拽的收尾：拖到一半按 R 不残留；拖回原点取消后仍是暂停；松开事件丢失、系统打断都不点火；空格继续后暂停线消失', async () => {
    const ref = calibration['3-1'].reference;
    const paused = () => waitFor(`(() => { const s = window.__GS.state(); return s.screen === 'flight' && s.playing === false && s.retro === true && s.zone === 'mars'; })()`, 40000, 'auto-pause at Mars periapsis');
    await open('level=3-1&nobrief', false);
    const errs0 = B.logs.errors.length;
    // (a) R while the probe is held: the drag must die with the screen it began on
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    await paused();
    const dir = await cdp.eval('window.__GS.state().retroDir'), d0 = await dragCorrection(dir[0] * 1.2 / GS.KMS, dir[1] * 1.2 / GS.KMS);
    check((await state()).dragging === true, 'a burn is being drafted');
    await cdp.key('r', 'KeyR', 82); await sleep(400);
    await cdp.mouse('mouseReleased', d0.x1, d0.y1); await sleep(300);
    let st = await state();
    check(st.screen === 'aim' && st.corr === 0 && st.drag === null && Math.abs(st.dv - ref.dv) < 1e-9, 'the aborted drag must leave nothing behind: ' + JSON.stringify([st.screen, st.corr, st.drag, st.dv]));
    check(st.previewKind !== 'ok', 'no phantom burn in the plan: ' + st.status);
    // (b) one flight for the rest: a cancelled burn, a lost release, a system cancel, then resume
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    await paused();
    const p = await cdp.eval('window.__GS.probeScreen()');
    const hold = async kms => {
      const dd = await cdp.eval(`window.__GS.corrScreenDelta(${dir[0] * kms / GS.KMS}, ${dir[1] * kms / GS.KMS})`);
      await cdp.mouse('mouseMoved', p[0], p[1], { button: 'none', buttons: 0 }); await cdp.mouse('mousePressed', p[0], p[1]);
      for (let k = 1; k <= 6; k++) { await cdp.mouse('mouseMoved', p[0] + dd[0] * k / 6, p[1] + dd[1] * k / 6); await sleep(20); }
      await sleep(150);
      return { x1: p[0] + dd[0], y1: p[1] + dd[1] };
    };
    const d1 = await hold(1.2);
    check((await state()).dragging === true, 'drafting');
    for (let k = 1; k <= 4; k++) { await cdp.mouse('mouseMoved', d1.x1 + (p[0] - d1.x1) * k / 4, d1.y1 + (p[1] - d1.y1) * k / 4); await sleep(20); }   // dragged back to where it began
    await cdp.mouse('mouseReleased', p[0], p[1]); await sleep(300);
    st = await state();
    check(st.corr === 0 && st.playing === false && st.previewKind === 'info', `dragging back cancels the burn and the flight stays paused: ${JSON.stringify([st.corr, st.playing, st.previewKind, st.status])}`);
    await hold(1.2);                                                   // the release is lost (another window took the focus)
    check((await state()).dragging === true, 'drafting again');
    await cdp.mouse('mouseMoved', d1.x1 + 6, d1.y1 + 6, { button: 'none', buttons: 0 }); await sleep(250);
    st = await state();
    check(st.corr === 0 && st.drag === null && st.playing === false, 'a drag whose release was lost commits nothing: ' + JSON.stringify([st.corr, st.drag, st.playing]));
    await hold(1.2);                                                   // the system takes the pointer away
    check((await state()).dragging === true, 'drafting a third time');
    await cdp.eval(`document.querySelector('#scene').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true }))`); await sleep(250);
    st = await state();
    check(st.corr === 0 && st.drag === null && st.playing === false, 'a cancelled pointer must not fire the burn: ' + JSON.stringify([st.corr, st.drag, st.playing]));
    await cdp.mouse('mouseReleased', d1.x1, d1.y1); await sleep(200);
    st = await state();
    check(st.corr === 0 && st.playing === false, 'the late release of a dropped drag changes nothing');
    // Space resumes: the line shown while paused used to follow the probe for the rest of the flight
    await cdp.key(' ', 'Space', 32); await sleep(300);
    st = await state();
    check(st.playing === true && st.previewKind === null, 'resumed without the paused line: ' + JSON.stringify([st.playing, st.previewKind]));
    await cdp.key('r', 'KeyR', 82); await sleep(300);
    check((await state()).screen === 'aim', 'back to planning');
    check(B.logs.errors.length === errs0, 'page exceptions: ' + B.logs.errors.slice(errs0).join(' | '));
    return { abortedWithR: 'aim screen, no burn left behind', cancel: 'still paused', lostRelease: 'nothing committed', pointercancel: 'nothing committed', resume: 'no stale line' };
  }));

  await run('3-1', () => step('⑬d 3-1 刹车过头：照箭头拖 2.4 km/s → 还没松手预测线就变红 → 结算诊断说的是刹车，而不是锁定的出发方案', async () => {
    await open('level=3-1&nobrief', false);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    await waitFor(`(() => { const s = window.__GS.state(); return s.screen === 'flight' && s.playing === false && s.retro === true && s.zone === 'mars'; })()`, 40000, 'auto-pause at Mars periapsis');
    const dir = await cdp.eval('window.__GS.state().retroDir');
    const d = await dragCorrection(dir[0] * 2.4 / GS.KMS, dir[1] * 2.4 / GS.KMS);
    await sleep(350);
    const mid = await state();
    check(mid.previewKind === 'bad' && /撞上火星/.test(mid.status), 'the over-brake must show as a crash while it is still only a draft: ' + mid.previewKind + ' / ' + mid.status);
    await shot('38-flight-3-1-over-drag');
    await cdp.mouse('mouseReleased', d.x1, d.y1); await sleep(350);
    let st = await state();
    check(st.corr === 1 && st.playing === true, 'the over-brake is committed and the flight resumes');
    const res = await flyToResult([], 40000);
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(res.verdict === '撞上了火星' && /刹过头/.test(text) && !/瞄准点/.test(text), 'over-brake verdict: ' + res.verdict + ' | ' + text.replace(/\n/g, ' / '));
    await shot('41-result-3-1-over');
    return { brakeKms: 2.4, draftStatus: mid.status, verdict: res.verdict, text: text.replace(/\n/g, ' / ') };
  }));

  await run('cards', () => step('⑭e 科普卡十八张全开（按通关后的存档预置）：列表在卡片内滚动，「完成」按钮不出视口', async () => {
    // every other scenario opens its level with a wiped save, so "the campaign is over" is put into
    // localStorage the way the game itself leaves it: a card for each level that has one
    const ALL = ['G01', 'G02', 'G03', 'G04', 'G05', 'Z01', 'Z02', 'Z03', '1-1', '1-2', '1-3', '2-1', '2-2', '3-1', '3-2', '4-1', '4-2', '4-3'];
    const seeded = JSON.stringify(JSON.stringify({ version: 1, progress: {}, settings: { sound: false, reducedMotion: true }, cards: ALL, seenBrief: ALL }));
    await open('', false);                            // localStorage only exists once the game page is up
    await cdp.eval(`localStorage.setItem('gravity-sling.save', ${seeded})`);
    await open('', false);                            // no reset: the page boots on the seeded save
    await cdp.clickSelector('#btnTitleMap'); await sleep(350);
    check((await state()).screen === 'map', 'expected the star map from the title page');
    await cdp.clickSelector('#btnCards'); await sleep(350);
    const v = await cdp.eval(`(() => { const list = document.querySelector('#cardList'), r = document.querySelector('#btnCardsClose').getBoundingClientRect(), d = document.querySelector('#scrCards .card').getBoundingClientRect();
      return { n: document.querySelectorAll('#cardList .fact').length, locked: document.querySelectorAll('#cardList .fact.locked').length, scrolls: list.scrollHeight > list.clientHeight + 2, listH: Math.round(list.clientHeight), card: [Math.round(d.top), Math.round(d.bottom)], close: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] }; })()`);
    check(v.n === ALL.length && v.locked === 0, 'with a finished-campaign save every card is unlocked: ' + JSON.stringify([v.n, v.locked]));
    check(v.close[1] >= 0 && v.close[3] <= 720 && v.close[0] >= 0 && v.close[2] <= 1280, 'the 完成 button must stay in view with all fifteen cards open: ' + JSON.stringify(v.close));
    check(v.card[0] >= 0 && v.card[1] <= 720, 'the dialog itself fits the window: ' + v.card);
    await shot('66-cards-all');
    await cdp.clickSelector('#btnCardsClose'); await sleep(250);
    check((await state()).modal === null, 'the dialog closes');
    return v;
  }));

  await run('sandbox', () => step('⑭ 沙盒 S-1：全部行星、无简报、无限修正 → 发射 → 自由飞行结算', async () => {
    await open('level=S-1', false);
    let st = await state();
    check(st.screen === 'aim' && st.level === 'S-1', 'sandbox opens straight into planning');
    await dragAim(13.5, 8);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 3000, 'green preview');
    st = await state();
    const label = await cdp.eval(`document.querySelector('#hint').textContent`);
    await sleep(300); await shot('42-aim-sandbox');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    check(nodeFlight(st).hash === st.hash, 'hash mismatch');
    const res = await flyToResult([{ f: 0.3, name: '43-flight-sandbox-a' }, { f: 0.8, name: '44-flight-sandbox-b' }]);
    check(res.verdict === '自由飞行结束', 'sandbox verdict: ' + res.verdict);
    // the result used to print the raw objective token "escape" under the verdict
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(/它出发了/.test(text) && !/\bescape\b/.test(text), 'sandbox result text: ' + text);
    const retryHidden = await cdp.eval(`getComputedStyle(document.querySelector('#btnRetry')).display`);
    await shot('45-result-sandbox');
    return { hint: label.slice(0, 60), verdict: res.verdict, text, retryButton: retryHidden, outcome: res.outcome.type };
  }));

  // ---------------------------------------------------------------- chapter 4: Interstellar
  await run('4-1', () => step('⑭a 4-1 虫洞：星图上排在第三章之后（未通关时锁着）→ 简报 → 规划（仍是太阳系，从地球出发）→ 拖到参考解：绿线穿过虫洞口 → 发射 → 穿过虫洞口即收镜 → 结算', async () => {
    await open('');
    await cdp.eval('window.__GS.map()'); await sleep(500);
    const map = await cdp.eval(`({ titles: [...document.querySelectorAll('#chapters .chapter h3')].map(e => e.textContent), locked: document.querySelector('.lvl[data-id="4-1"]').getAttribute('aria-disabled') === 'true', n: document.querySelectorAll('#chapters .lvl').length })`);
    check(map.titles.length === 7 && map.titles[0] === '序章 · 借力远航' && map.titles[1] === '中国深空 · 山海问天' && map.titles[5] === '经典 · 第四章 星际穿越' && map.titles[6] === '自由飞行' && map.n === 19 && map.locked === true, 'the star map carries relay, China, classic chapters and sandbox: ' + JSON.stringify(map));
    await open('level=4-1');                                     // a fresh save again: the briefing comes first
    let st = await state();
    check(st.screen === 'brief' && st.level === '4-1', 'expected the 4-1 briefing, got ' + JSON.stringify([st.screen, st.level]));
    await shot('48-brief-4-1');
    await cdp.clickSelector('#btnBriefGo'); await sleep(900);
    st = await state();
    check(st.screen === 'aim', 'expected planning');
    check(st.blackHole === false && st.center === '太阳' && st.launchBody === '地球', '4-1 is still the Sun\'s system, launched from Earth: ' + JSON.stringify([st.blackHole, st.center, st.launchBody]));
    check(await cdp.eval(`getComputedStyle(document.querySelector('#timeRow')).display`) === 'none', 'the mouth does not move: the launch day is fixed, no time slider');
    check(/拖动地球/.test(await cdp.eval(`document.querySelector('#hint').textContent`)), 'the hint names the launch pad');
    await settle();
    const door = await cdp.eval(`window.__GS.screenOf('wormhole')`), size = await cdp.eval('window.__GS.canvasSize()');
    check(door && door[0] > 0 && door[0] < size[0] && door[1] > 0 && door[1] < size[1], 'the wormhole mouth must be on screen while planning: ' + JSON.stringify(door));
    const ref = calibration['4-1'].reference;
    await dragAim(ref.dv, ref.phi, 0.12);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview through the mouth');
    st = await state();
    check(/虫洞口/.test(st.status), 'the chip should name the mouth: ' + st.status);
    await sleep(350); await shot('49-aim-4-1');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.success === true && node.outcome.stop === true, 'through a door the footage ends at the door: ' + JSON.stringify([st.hash, node.hash, node.outcome]));
    const res = await flyToResult([{ f: 0.5, name: '50-flight-4-1-a' }, { f: 0.93, name: '50-flight-4-1-b' }]);
    check(res.outcome.success === true && res.outcome.type === 'flyby' && res.verdict === '任务成功', '4-1 must end in a pass through the mouth: ' + JSON.stringify(res.outcome));
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(/门开了/.test(text), 'the result should carry the level\'s own closing line: ' + text.slice(0, 60));
    await shot('51-result-4-1');
    return { chapters: map.titles.length, levelsOnMap: map.n, ref: [ref.dv, ref.phi], status: st.status, outcome: res.outcome.type, footageEnds: 'at the mouth', stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3) };
  }));

  await run('4-2', () => step('⑭b 4-2 米勒的星球：太慢 → 红线「会冲进吸积盘」；6.5 km/s 第 0 天 → 黄线「还没到米勒的星球附近」；真实点击时间条到第 34 天 → 绿线 → 发射 → 双时钟（船上的慢）→ 擦过米勒的星球 → 沿同一条轨道回到虫洞口 → 结算', async () => {
    await open('level=4-2&nobrief', false);
    let st = await state();
    check(st.screen === 'aim' && st.blackHole === true && st.center === '卡冈图雅' && st.launchBody === '虫洞口', 'the hole is what everything orbits and the mouth is the launch pad: ' + JSON.stringify([st.screen, st.blackHole, st.center, st.launchBody]));
    check(await cdp.eval(`getComputedStyle(document.querySelector('#timeRow')).display`) === 'flex', '4-2 has a launch window: the time slider must be visible');
    await settle();
    await dragAim(4, 0);
    await waitFor(`window.__GS.state().previewKind === 'bad'`, 2500, 'red preview into the disk');
    st = await state();
    check(/吸积盘/.test(st.status) && !/太阳/.test(st.status), 'a dive that is too slow is a crash into the disk: ' + st.status);
    await shot('52-aim-4-2-disk');
    await dragAim(6.5, 0, 0.1);
    await sleep(700);
    st = await state();
    check(st.previewKind === 'warn' && /米勒的星球/.test(st.status), 'the right depth still has to wait for the planet: ' + st.previewKind + ' / ' + st.status);
    await shot('53-aim-4-2-day0');
    const clicked = await clickTime(34);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green at day 34');
    st = await state();
    check(/会擦过米勒的星球并回到虫洞口/.test(st.status), st.status);
    const mg = await meetsWhereDrawn('miller');
    check(Math.abs(mg) < 2e-3, 'Miller must be drawn exactly where the route brushes it: off by ' + mg);
    await sleep(350); await shot('54-aim-4-2-ok');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.success === true, 'hash mismatch / the plan must succeed');
    // two clocks on the read-out, and the probe's own is the slower one
    const clocks = [];
    for (let k = 0; k < 5; k++) { await sleep(260); const c = await state(); clocks.push(c.clock); }
    check(clocks.every(c => c && c.ship && c.earth), 'both clocks must be on the read-out: ' + JSON.stringify(clocks));
    const res = await flyToResult([
      { when: s => s.zone === 'miller', hold: 500, name: '55-flight-4-2-miller' },
      { when: s => (s.popups || []).some(t => /转向/.test(t)), hold: 420, name: '56-flight-4-2-hole' },
      { f: 0.97, name: '57-flight-4-2-return' }], 90000);
    check(res.outcome.success === true && res.outcome.type === 'return' && res.verdict === '任务成功', '4-2 must end back at the mouth: ' + JSON.stringify(res.outcome));
    check(res.peri && res.peri.turn > 90 && res.peri.turn < 125, 'the pass round the hole must be measured: ' + JSON.stringify(res.peri));
    check(res.shipYears < res.earthYears - 0.1, `the ship's clock must lag: ${res.shipYears} against ${res.earthYears}`);
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(/你回来了/.test(text) && /船上的钟走了/.test(text), 'the result should say what the clocks did: ' + text.slice(0, 90));
    await shot('58-result-4-2');
    return { day0: 'amber', byClick: clicked.byClick, day: 34, clock: clocks[clocks.length - 1], shipYears: +res.shipYears.toFixed(3), earthYears: +res.earthYears.toFixed(3), peri: res.peri, outcome: res.outcome.type, stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3) };
  }));

  await run('4-2', () => step('⑭c 4-2 俯冲太深：4 km/s 出发 → 飞进吸积盘 → 结算诊断「冲进了卡冈图雅的吸积盘」，下一步是「把速度拖大一点」', async () => {
    await open('level=4-2&nobrief', false);
    await dragAim(4, 0);
    await waitFor(`window.__GS.state().previewKind === 'bad'`, 2500, 'red preview');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    const f0 = await state();
    check(nodeFlight(f0).hash === f0.hash, 'hash mismatch');
    const res = await flyToResult([{ f: 0.8, name: '59-flight-4-2-disk' }], 60000);
    check(res.outcome.type === 'crash' && res.outcome.reason === 'disk', 'the disk must be what kills: ' + JSON.stringify(res.outcome));
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(res.verdict === '冲进了卡冈图雅的吸积盘' && /拖大一点/.test(text) && !/太阳/.test(text), 'disk verdict: ' + res.verdict + ' | ' + text.replace(/\n/g, ' / '));
    await shot('60-result-4-2-disk');
    return { verdict: res.verdict, text: text.replace(/\n/g, ' / '), outcome: 'crash/disk' };
  }));

  await run('4-3', () => step('⑭d 4-3 埃德蒙兹的星球：方向被虫洞口定死（←/→ 改不了方向、没有时间条、提示写「方向已定，拖的是速度」）→ 太慢冲进吸积盘 → 拖到 7.2 km/s 绿线 → 最省的 6.4 km/s 也成立、再慢 0.1 就死 → 发射 → S 快进到擦过卡冈图雅：呼叫「卡冈图雅 · 转向 N°」→ 抵达即收镜 → 结算收尾', async () => {
    await open('level=4-3&nobrief', false);
    let st = await state();
    const dir = byId('4-3').aimDir, typ = refOf('4-3'), par = calibration['4-3'].reference;
    check(st.screen === 'aim' && st.level === '4-3' && st.fixedDir === dir && Math.abs(st.phi - dir) < 1e-9, 'the wormhole fixes the direction: ' + JSON.stringify([st.screen, st.phi]));
    check(await cdp.eval(`getComputedStyle(document.querySelector('#timeRow')).display`) === 'none', 'the launch day is fixed too: no time slider');
    const hint = await cdp.eval(`document.querySelector('#hint').textContent`);
    check(/方向已定，拖的是速度/.test(hint) && !/←|→/.test(hint) && /速度/.test(hint), 'the hint must say the drag is the speed alone: ' + hint.slice(0, 70));
    await cdp.key('ArrowRight', 'ArrowRight', 39); await sleep(220);
    check(Math.abs((await state()).phi - dir) < 1e-9, '→ must not turn an aim the wormhole fixed');
    await settle();
    await dragAim(5.5, dir, 0.1);
    st = await state();
    check(Math.abs(st.phi - dir) < 1e-9 && Math.abs(st.dv - 5.5) <= 0.1, 'a real drag is read along the fixed line: ' + JSON.stringify([st.dv, st.phi]));
    await waitFor(`window.__GS.state().previewKind === 'bad'`, 2500, 'red preview');
    check(/吸积盘/.test((await state()).status), 'too slow is still the disk');
    await shot('61-aim-4-3-disk');
    await dragAim(typ.dv, dir, 0.1);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview');
    st = await state();
    check(/会抵达埃德蒙兹的星球/.test(st.status), st.status);
    const mg = await meetsWhereDrawn('edmunds');
    check(Math.abs(mg) < 2e-3, 'Edmunds must be drawn where the swung route reaches it: off by ' + mg);
    await sleep(400); await shot('62-aim-4-3');
    const exact = dv => cdp.eval(`(() => { const s = window.__GS.aimScale(); window.__GS.setAimPx(0, -${dv} * s); return 1; })()`);
    await exact(par.dv); await sleep(400);
    st = await state();
    const cheapest = nodeFlight(st);
    check(st.previewKind === 'ok' && Math.abs(st.dv - par.dv) < 0.02, `the cheapest dive clears the disk by a hair: dv ${st.dv} / ${st.status}`);
    check(cheapest.outcome.success === true && cheapest.peri.r - byId('4-3').star.disk < 0.05, 'and it really is a hair');
    await exact(par.dv - 0.1); await sleep(400);
    check((await state()).previewKind === 'bad', 'a tenth slower dies in the disk');
    await exact(typ.dv); await sleep(350);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    st = await state();
    const node = nodeFlight(st);
    check(node.hash === st.hash && node.outcome.success === true && node.outcome.stop === true, 'the arrival ends the footage: ' + JSON.stringify([st.hash, node.hash, node.outcome]));
    let turn = null;
    for (let k = 0; k < 4 && !turn; k++) {                      // 快进 stops at the next call-out, the periapsis pass among them
      await cdp.key('s', 'KeyS', 83);
      for (let w = 0; w < 12 && !turn; w++) { await sleep(70); const s = await state(); if (s.screen !== 'flight') break; turn = (s.popups || []).find(t => /转向/.test(t)) || null; }
    }
    check(turn && /卡冈图雅 · 转向 \d+°/.test(turn), 'the pass must be called out with its turn: ' + turn);
    await shot('63-flight-4-3-hole');
    const res = await flyToResult([{ f: 0.97, name: '64-flight-4-3-arrive' }], 60000);
    check(res.outcome.success === true && res.outcome.type === 'flyby' && res.verdict === '任务成功', '4-3 must succeed: ' + JSON.stringify(res.outcome));
    check(res.peri && res.peri.turn > 100 && res.peri.r < 0.6, 'the hole did the turning: ' + JSON.stringify(res.peri));
    const text = await cdp.eval(`document.querySelector('#resText').textContent`);
    check(/甩过了卡冈图雅/.test(text) && /四章/.test(text), 'the last level closes the campaign: ' + text.slice(0, 90));
    check(await cdp.eval(`getComputedStyle(document.querySelector('#btnNext')).display`) === 'none', 'nothing comes after 4-3 but the sandbox: no 下一关');
    await shot('65-result-4-3');
    return { fixedDir: dir, hint: hint.slice(0, 44), par: +par.dv.toFixed(2), typical: +typ.dv.toFixed(2), callout: turn, peri: res.peri, outcome: res.outcome.type, stars: res.stars, fuelUsed: +res.fuelUsed.toFixed(3), campaign: 'closed' };
  }));

  await run('save', () => step('⑮ 存档：刷新后进度仍在；设置开关写入存档；导出存档码 → 清除进度（需二次确认）→ 导入恢复 → 再刷新仍在', async () => {
    let st = await state();
    const before = JSON.stringify(st.progress);
    check(Object.keys(st.progress).length > 0, 'no progress to persist (run the level steps first)');
    await cdp.goto(PAGE + '?muted=1&level=3-2&nobrief'); await waitFor('!!window.__GS', 8000, 'game boot'); await sleep(500);
    st = await state();
    check(JSON.stringify(st.progress) === before, 'progress changed across a reload: ' + JSON.stringify(st.progress));
    await cdp.clickSelector('#btnMenu'); await sleep(300);
    await cdp.clickSelector('#btnSettings'); await sleep(350);
    await shot('46-settings');
    const sw = () => cdp.eval(`document.querySelector('#swSound').getAttribute('aria-checked')`);
    const sw0 = await sw();
    await cdp.clickSelector('#swSound'); await sleep(200);
    const sw1 = await sw();
    check(sw0 !== sw1, 'the sound switch must toggle');
    await cdp.clickSelector('#swSound'); await sleep(150);
    await cdp.clickSelector('#btnExport'); await sleep(250);
    const code = await cdp.eval(`document.querySelector('#saveIO').value`);
    check(code.length > 40, 'save code not generated');
    await cdp.clickSelector('#btnWipe'); await sleep(250);
    check(JSON.stringify((await state()).progress) === before, 'first click must only arm the confirmation');
    await cdp.clickSelector('#btnWipe'); await sleep(300);
    check(Object.keys((await state()).progress).length === 0, 'second click should wipe');
    await cdp.eval(`(() => { const t = document.querySelector('#saveIO'); t.value = ${JSON.stringify(code)}; })()`);
    await cdp.clickSelector('#btnImport'); await sleep(300);
    st = await state();
    check(JSON.stringify(st.progress) === before, 'import did not restore the progress');
    if (st.modal) { await cdp.clickSelector('#btnSetClose'); await sleep(250); }   // importing from the map screen closes the dialog by itself
    check((await state()).modal === null, 'settings dialog should be closed');
    await cdp.goto(PAGE + '?muted=1'); await waitFor('!!window.__GS', 8000, 'game boot'); await sleep(400);
    check(JSON.stringify((await state()).progress) === before, 'the imported save must survive a reload');
    return { progressKeys: Object.keys(st.progress).length, codeChars: code.length, soundSwitch: [sw0, sw1], restored: true, survivesReload: true };
  }));

  await run('save', () => step('⑮b 存档边界：失败一次 → 刷新 → 再成功，最佳 Δv 不是 0；清除进度需二次确认且会过期；坏存档码不弄坏游戏；系统「减少动态效果」只给新存档做默认', async () => {
    const errs0 = B.logs.errors.length;
    const toastText = () => cdp.eval(`document.querySelector('#toast').className.includes('show') ? document.querySelector('#toast').textContent : ''`);
    // 1. a failed mission, a reload, then a success: the best fuel must be that success (it used to read 0)
    await open('level=1-1&nobrief');                                   // reset: a fresh save
    await dragAim(5, 0);
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    let res = await flyToResult([], 45000);
    check(res.outcome.success === false, 'the weak launch should fail');
    await cdp.goto(PAGE + '?muted=1&level=1-1&nobrief'); await waitFor('!!window.__GS', 8000, 'game boot'); await sleep(500);
    let st = await state();
    check(st.progress['1-1'] && st.progress['1-1'].stars === 0 && st.progress['1-1'].tries === 1, 'the failed try survives the reload: ' + JSON.stringify(st.progress));
    const ref = calibration['1-1'].reference;
    await dragAim(ref.dv, ref.phi, 0.12);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    res = await flyToResult([], 45000);
    check(res.outcome.success === true, 'the reference plan succeeds after the reload');
    await cdp.clickSelector('#btnResMap'); await sleep(350);
    const best = await cdp.eval(`document.querySelector('.lvl[data-id="1-1"] .stars').textContent`);
    check(/最佳 Δv 12\.6/.test(best) && !/0\.0/.test(best), 'after a failed mission and a reload the best fuel used to read 0.0: ' + best);
    // 2. wiping: two clicks, the first one expires when the dialog is closed; the map and the switches follow
    await cdp.clickSelector('#btnSettings'); await sleep(300);
    await cdp.clickSelector('#swSound'); await sleep(150);
    check((await state()).settings.sound === false, 'sound switched off');
    await cdp.clickSelector('#btnWipe'); await sleep(200);
    check(/再点一次/.test(await toastText()), 'the first click only arms: ' + await toastText());
    await cdp.clickSelector('#btnSetClose'); await sleep(250);
    await cdp.clickSelector('#btnSettings'); await sleep(300);
    await cdp.clickSelector('#btnWipe'); await sleep(250);
    st = await state();
    check(Object.keys(st.progress).length === 1 && /再点一次/.test(await toastText()), 'a confirmation armed on an earlier visit must have expired: ' + JSON.stringify(st.progress));
    await cdp.clickSelector('#btnWipe'); await sleep(300);
    st = await state();
    const starred = await cdp.eval(`[...document.querySelectorAll('.lvl .stars')].filter(e => e.textContent.includes('★')).length`);
    check(Object.keys(st.progress).length === 0 && starred === 0 && st.modal === 'scrSettings', 'the wipe refreshes the map behind the dialog: ' + JSON.stringify([Object.keys(st.progress).length, starred, st.modal]));
    check(st.settings.sound === true && (await cdp.eval(`document.querySelector('#swSound').getAttribute('aria-checked')`)) === 'true', 'the switches follow the fresh save');
    await shot('47-settings-wiped');
    // 3. broken codes
    const paste = code => cdp.eval(`(() => { document.querySelector('#saveIO').value = ${JSON.stringify(code)}; })()`);
    await paste('not-a-save-code'); await cdp.clickSelector('#btnImport'); await sleep(250);
    check(/存档码无效/.test(await toastText()), 'garbage is refused with a message: ' + await toastText());
    check(Object.keys((await state()).progress).length === 0, 'and changes nothing');
    await paste(saveMod.encode({ version: saveMod.VERSION, progress: { '1-1': {} } }));     // no settings, no cards
    await cdp.clickSelector('#btnImport'); await sleep(250);
    st = await state();
    check(/已导入/.test(await toastText()) && st.progress['1-1'] && st.progress['1-1'].stars === 0 && st.settings.sound === true, 'a half-made code is put into shape: ' + JSON.stringify([st.progress, st.settings]));
    await cdp.clickSelector('#btnSetClose'); await sleep(250);
    await cdp.eval(`window.__GS.open('1-2')`); await sleep(400);
    check(['aim', 'brief'].includes((await state()).screen), 'the game still runs after the import');
    // 4. the OS "reduce motion" preference seeds a new save only
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open('level=1-1&nobrief');
    check((await state()).settings.reducedMotion === true, 'a new save follows the OS preference');
    await cdp.eval('window.__GS.map()'); await sleep(300);
    await cdp.clickSelector('#btnSettings'); await sleep(300);
    await cdp.clickSelector('#swMotion'); await sleep(150);
    check((await state()).settings.reducedMotion === false, 'the player switches the effect off');
    await cdp.clickSelector('#btnSetClose'); await sleep(200);
    await cdp.goto(PAGE + '?muted=1'); await waitFor('!!window.__GS', 8000, 'game boot'); await sleep(400);
    check((await state()).settings.reducedMotion === false, 'and it stays off across a start (the OS preference used to switch it back on every time)');
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    check(B.logs.errors.length === errs0, 'page exceptions: ' + B.logs.errors.slice(errs0).join(' | '));
    return { bestAfterReload: best, wipe: 'two clicks, the first expires', brokenCode: 'refused / put into shape', reducedMotion: 'seeds a new save only' };
  }));


  await run('perf', () => step('⑯ 手感：拖拽时每次预测重算的耗时（各关最坏情况，毫秒）', async () => {
    const out = {};
    for (const id of ['1-1', '1-2', '2-2', '3-1', '4-2', 'S-1']) {
      await open('level=' + id + '&nobrief');
      if (byId(id).window) await clickTime(calibration[id] ? refDay(id) : 100);
      out[id] = await cdp.eval(`(() => { const G = window.__GS; G.beginAim(); const ts = [];
        for (let k = 1; k <= 40; k++) { const a = performance.now(); G.aim(k * 3.1, -k * 11); ts.push(performance.now() - a); }
        G.endAim(); ts.sort((a, b) => a - b);
        return { median: +ts[20].toFixed(2), p95: +ts[38].toFixed(2), max: +ts[39].toFixed(2) }; })()`);
    }
    return out;
  }));

  report.errors.push(...B.logs.errors);
  report.console.push(...B.logs.console.slice(0, 40));
  await B.close();
}

async function mobile() {
  B = await launch({ width: 844, height: 390, mobile: true });
  cdp = B.cdp;
  report.viewport = '844x390 @1x mobile';
  (report.viewports = report.viewports || []).push('844x390');
  await step('⑰ 手机横屏 844×390：1-1 瞄准（地球在屏内、按钮可达）→ 发射 → 结算', async () => {
    await open('level=1-1');
    await cdp.clickSelector('#btnBriefGo'); await sleep(900);
    const ref = calibration['1-1'].reference;
    const st = await dragAim(ref.dv, ref.phi, 0.12);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview');
    const box = await cdp.eval(`(() => { const o = {}; for (const id of ['btnLaunch', 'readout', 'statusChip']) { const r = document.querySelector('#' + id).getBoundingClientRect(); o[id] = [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; } return o; })()`);
    for (const [k, r] of Object.entries(box)) check(r[0] >= 0 && r[1] >= 0 && r[2] <= 844 && r[3] <= 390, k + ' is clipped: ' + r);
    await sleep(350); await shot('M1-aim-mobile');
    await cdp.clickSelector('#btnLaunch'); await sleep(200);
    const res = await flyToResult([{ f: 0.45, name: 'M2-flight-mobile' }]);
    check(res.outcome.success === true && res.verdict === '任务成功', 'mobile run should succeed: ' + JSON.stringify(res.outcome));
    await shot('M3-result-mobile');
    return { earthAim: { dv: +st.dv.toFixed(2), phi: +st.phi.toFixed(2) }, boxes: box, stars: res.stars };
  });
  await step('⑰b 手机横屏 844×390：4-3 瞄准（方向已定，拖的是速度；虫洞口在屏内、按钮可达）', async () => {
    await open('level=4-3&nobrief', false);
    await settle();
    const dir = byId('4-3').aimDir, typ = refOf('4-3');
    await dragAim(typ.dv, dir, 0.12);
    await waitFor(`window.__GS.state().previewKind === 'ok'`, 2500, 'green preview');
    const box = await cdp.eval(`(() => { const o = {}; for (const id of ['btnLaunch', 'readout', 'statusChip', 'hint']) { const r = document.querySelector('#' + id).getBoundingClientRect(); o[id] = [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; } return o; })()`);
    for (const [k, r] of Object.entries(box)) check(r[0] >= 0 && r[1] >= 0 && r[2] <= 844 && r[3] <= 390, k + ' is clipped: ' + r);
    await sleep(350); await shot('M5-aim-4-3-mobile');
    return { dv: +((await state()).dv).toFixed(2), boxes: box };
  });
  await step('⑰c 手机横屏 844×390：G04 规划（方向柄在屏内、发射键可达）→ 点火面板在左、「继续」不用滚动，土星随动视角在右 → 结算的按钮都在屏内', async () => {
    const inside = (o, w, h) => { for (const [k, r] of Object.entries(o)) check(r[0] >= 0 && r[1] >= 0 && r[2] <= w && r[3] <= h, k + ' is clipped: ' + r); };
    await open('level=G04&nobrief');
    await sleep(800);
    const st = await state();
    check(st.screen === 'aim' && st.relay.phase === 'plan', 'planning on a phone held sideways');
    const g = await cdp.eval(`(() => { const o = {}; for (const id of ['btnLaunch', 'relayCtl', 'statusChip']) { const r = document.querySelector('#' + id).getBoundingClientRect(); o[id] = [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; } o.knob = window.__GS.relayKnob(); o.jup = window.__GS.screenOf('jupiter'); o.probe = window.__GS.relayProbe(); return o; })()`);
    inside({ btnLaunch: g.btnLaunch, relayCtl: g.relayCtl, statusChip: g.statusChip }, 844, 390);
    check(g.knob[0] > 0 && g.knob[0] < 844 && g.knob[1] > 52 && g.probe[1] > 52, 'the handle sits below the top bar, inside the screen: ' + JSON.stringify([g.probe, g.knob]));
    check(g.jup[1] > g.probe[1] + 80 && g.jup[0] > 0 && g.jup[0] < 844, 'the close-up: Jupiter below the probe, on screen: ' + JSON.stringify(g.jup));
    await sleep(300); await shot('M6-plan-G04-mobile');
    await cdp.clickSelector('#btnLaunch');
    await waitFor(`window.__GS.state().relay.decision`, 60000, 'the choice at Jupiter\'s rim'); await sleep(1600);
    const p = await cdp.eval(`(() => { const b = e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; }; return { panel: b(document.querySelector('#relayPanel')), go: b(document.querySelector('#rpGo')), readout: getComputedStyle(document.querySelector('#readout')).display, side: document.querySelector('#relayPanel').classList.contains('side'), saturn: window.__GS.relayTarget() }; })()`);
    check(p.side && p.readout === 'none', 'on a narrow window the panel steps aside and the read-out steps back: ' + JSON.stringify([p.side, p.readout]));
    inside({ panel: p.panel, go: p.go }, 844, 390);
    check(p.go[3] <= p.panel[3], '继续 must be inside the panel without scrolling: ' + JSON.stringify(p));
    check(p.panel[2] < 844 - 220 && p.saturn && p.saturn[0] > p.panel[2] && p.saturn[0] < 844 && p.saturn[1] > 0 && p.saturn[1] < 390, 'room beside the panel, and Saturn drawn in it: ' + JSON.stringify([p.panel, p.saturn]));
    await cdp.clickSelector('#relayPanel [data-n="2"]'); await sleep(600);
    const prev = await cdp.eval(`document.querySelector('#rpPrev').textContent`);
    check(/从土星后方进入取景区 · 最近 0\.051 AU/.test(prev), 'the preview under the choices: ' + prev);
    await sleep(300); await shot('M7-decision-G04-mobile');
    await cdp.clickSelector('#rpGo'); await sleep(250);
    const res = await flyToResult([{ when: s => s.zone === 'saturn', name: 'M8-flight-G04-mobile', hold: 400 }], 90000);
    check(res.outcome.success === true && res.outcome.type === 'photo', 'the photo: ' + JSON.stringify([res.outcome.type, res.verdict]));
    const box = await cdp.eval(`(() => { const o = {}; for (const id of ['btnResMap', 'btnRetry', 'btnNext', 'btnResAlt']) { const e = document.querySelector('#' + id); const r = e.getBoundingClientRect(); o[id] = getComputedStyle(e).display === 'none' ? null : [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; } return o; })()`);
    for (const [k, r] of Object.entries(box)) if (r) check(r[0] >= 0 && r[1] >= 0 && r[2] <= 844 && r[3] <= 390, k + ' is outside the window: ' + r);
    check(box.btnResAlt && box.btnNext, '下一关 and 回去拍一张 are both offered');
    await sleep(300); await shot('M9-result-G04-mobile');
    return { launch: g.btnLaunch, knob: g.knob, jupiter: g.jup, panel: p.panel, go: p.go, saturn: p.saturn, buttons: box };
  });
  await step('⑱ 手机横屏 844×390：设置卡片挡不住提示条（「清除进度」的二次确认看得见）', async () => {
    await cdp.eval('window.__GS.map()'); await sleep(400);
    // the map card is taller than a phone held sideways: the buttons sit below the fold, as for a player who scrolls
    await cdp.eval(`document.querySelector('#btnSettings').scrollIntoView({ block: 'center' })`); await sleep(150);
    await cdp.clickSelector('#btnSettings'); await sleep(350);
    // the toast layer used to sit under the cards: on a phone in landscape every settings message was invisible.
    // (The toast ignores pointers, so hit-testing is switched on for the check and off again.)
    const seen = () => cdp.eval(`(() => { const t = document.querySelector('#toast'); if (!t.className.includes('show')) return 'no toast';
      const r = t.getBoundingClientRect(); t.style.pointerEvents = 'auto';
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); t.style.pointerEvents = '';
      return { onTop: hit === t, covered: hit ? hit.id || hit.className : null, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], text: t.textContent.slice(0, 24) }; })()`);
    check((await seen()) === 'no toast', 'nothing to see before the click');
    await cdp.clickSelector('#btnWipe'); await sleep(350);
    const v = await seen();
    check(v && v.onTop, 'the confirmation must be on top of the settings card: ' + JSON.stringify(v));
    check(v.rect[0] >= 0 && v.rect[1] >= 0 && v.rect[2] <= 844 && v.rect[3] <= 390, 'toast inside the viewport: ' + v.rect);
    await shot('M4-settings-toast-mobile');
    await cdp.clickSelector('#btnSetClose'); await sleep(200);
    return v;
  });
  report.errors.push(...B.logs.errors);
  report.console.push(...B.logs.console.slice(0, 40));
  await B.close();
}

/** Other viewports a player really holds: a tablet upright, a small laptop window, a phone upright.
 *  The read-out must sit above the footer (which wraps to a different height at each size), and the
 *  time slider and the launch button must be inside the screen. */
async function sizes() {
  for (const [w, h, tag, touch] of [[820, 1180, 'T1', false], [800, 600, 'T2', false], [390, 844, 'T3', true]]) {
    B = await launch({ width: w, height: h, mobile: touch });
    cdp = B.cdp;
    (report.viewports = report.viewports || []).push(`${w}x${h}`);
    await step(`${tag} 视口 ${w}×${h}：1-2 瞄准——读数卡在页脚之上、不压顶部状态条，时间条与发射按钮都在屏内`, async () => {
      await open('level=1-2&nobrief');
      const ref = refOf('1-2');
      await dragAim(ref.dv, ref.phi, 0.12);
      await sleep(800);
      const r = await cdp.eval(`(() => { const o = {}; for (const id of ['readout', 'controls', 'timeRange', 'btnLaunch', 'topbar']) { const b = document.querySelector('#' + id).getBoundingClientRect(); o[id] = [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; }
        const rot = document.querySelector('.rotate'), rb = rot.getBoundingClientRect();
        o.rotate = getComputedStyle(rot).display === 'none' ? null : [Math.round(rb.left), Math.round(rb.top), Math.round(rb.right), Math.round(rb.bottom)]; return o; })()`);
      for (const k of ['readout', 'timeRange', 'btnLaunch']) check(r[k][0] >= 0 && r[k][1] >= 0 && r[k][2] <= w && r[k][3] <= h, `${k} is clipped: ${r[k]}`);
      check(r.readout[3] <= r.controls[1], `the read-out must sit above the footer: read-out bottom ${r.readout[3]} vs footer top ${r.controls[1]}`);
      check(r.topbar[3] <= r.readout[1], `the read-out must stay clear of the top bar: ${r.topbar[3]} vs ${r.readout[1]}`);
      if (r.rotate) check(r.rotate[3] <= r.readout[1], 'the portrait hint must sit above the read-out: ' + r.rotate + ' vs ' + r.readout);
      await shot(`${tag}-aim-1-2-${w}x${h}`);
      return { rects: r };
    });
    report.errors.push(...B.logs.errors);
    report.console.push(...B.logs.console.slice(0, 40));
    await B.close();
  }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const t0 = Date.now();
  try {
    if (!only || only === 'mobile') await mobile();
    if (!only || only === 'sizes') await sizes();
    if (!only || only !== 'mobile') await desktop();
  } catch (err) {
    failures++;
    report.fatal = String(err && err.stack || err);
    console.error('FATAL', err && err.stack || err);
    try { await shot('FATAL'); } catch (e) { /* ignore */ }
    try { report.errors.push(...B.logs.errors); } catch (e) { /* ignore */ }
    try { B && (await B.close()); } catch (e) { /* ignore */ }
  }
  report.failures = failures;
  report.durationMs = Date.now() - t0;
  const passed = report.steps.filter(s => s.ok).length;
  const lines = [`逃逸太阳系 · E2E 报告  ${report.date}`, `页面: ${PAGE}`, `视口: ${(report.viewports || [report.viewport]).join(' · ')}   Node ${report.node}`, ''];
  for (const s of report.steps) lines.push(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}  (${s.ms} ms)${s.info ? '\n        ' + JSON.stringify(s.info) : ''}${s.ok ? '' : '\n        ERROR: ' + s.error}`);
  if (report.fatal) lines.push('', 'FATAL: ' + report.fatal);
  lines.push('', `页面异常: ${report.errors.length}`, ...report.errors.slice(0, 20).map(e => '  - ' + e));
  lines.push(`控制台: ${report.console.length}`, ...report.console.slice(0, 20).map(e => '  - ' + e));
  lines.push('', `合计 ${passed}/${report.steps.length} 通过 · 失败 ${failures} · 用时 ${(report.durationMs / 1000).toFixed(1)} s`);
  fs.writeFileSync(path.join(root, 'evidence', 'e2e-report.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(root, 'evidence', 'e2e-report.txt'), lines.join('\n') + '\n');
  console.log('\n' + lines.slice(-3).join('\n'));
  // A clean FULL run means every screenshot in evidence/e2e was produced by it. Images left by
  // earlier runs (this tool's own FAIL-*/FATAL, or scenarios since renamed) are not deleted: they
  // are moved, listed with their size, into evidence/e2e/_stale/, which anyone may delete by hand.
  if (!only && !failures && !report.errors.length) {
    const stale = [];
    for (const f of fs.readdirSync(SHOTS)) {
      if (!f.endsWith('.png') || produced.has(f.slice(0, -4))) continue;
      stale.push(f);
    }
    if (stale.length) {
      const dest = path.join(SHOTS, '_stale'), stamp = report.date.replace(/[-:.TZ]/g, '').slice(0, 14);
      fs.mkdirSync(dest, { recursive: true });
      for (const f of stale) {
        const from = path.join(SHOTS, f), to = path.join(dest, stamp + '-' + f);
        console.log(`moved stale screenshot ${f} (${fs.statSync(from).size} bytes) -> _stale/${stamp}-${f}`);
        fs.renameSync(from, to);
        if (fs.existsSync(from) || !fs.existsSync(to)) throw new Error('moving a stale screenshot did not complete: ' + f);
      }
    }
  }
  process.exit(failures || report.errors.length ? 1 : 0);
})();
