'use strict';
/* Words and record rules of the relay chapter (G01-G05). Pure functions of (level, trajectory,
 * save): no DOM, no clock. The game flow, the tests and the end-to-end checks all read the same
 * verdict, so what the player is told is exactly what the engine measured.
 *
 * The retry table of the hand-off design, one main reason per failure:
 *   hit Jupiter            "这次贴得太近，探测器撞上了木星。"        keep the angle and the impact point
 *   passed in front, lost  "木星从身后追上来，你反而慢了…"          only when geometry AND speed change agree
 *   helped, still short    "借到了力，期限到时还差 0.21 AU。"       the measured gap
 *   Saturn flyby too wide  "离土星最近时还在拍摄区外。"             back to the burn at Jupiter's exit */
const { relayRules } = require('../core/relay');
const { KMS } = require('../core/units');

const ACHIEVEMENTS = {
  assist: { name: '借到一把力', text: '第一次借到木星的力，越过了中继线。' },
  letter: { name: '土星来信', text: '在取景区里拍到了土星。' },
  double: { name: '双星接力', text: '木星和土星各推了一把，把探测器送出了太阳系。' },
  solo: { name: '一发远航', text: '整个任务只点了第一把火，没有中途点火。' },
};
const ACH_ORDER = ['assist', 'letter', 'double', 'solo'];

/* The chapter's rules as stored with a record: a save written under another rule set keeps its
 * achievements but not plans that were tuned to numbers that no longer apply. */
const RULES = 1;

const num = v => typeof v === 'number' && isFinite(v);
const sign = (v, d) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d == null ? 2 : d);
/** A distance in AU: two decimals, three when it is small (a gap of 0.004 AU is not "0.00"). */
const au = x => (x >= 0.1 ? x.toFixed(2) : x.toFixed(3));
const signedDeg = t => (t >= 0 ? '+' : '−') + Math.abs(t).toFixed(Number.isInteger(t) ? 0 : 1) + '°';

/** Nearest detent of a dragged direction, inside the level's range (no float dust). */
function snapTheta(theta, R) {
  const s = R.theta.step || 1;
  const t = Math.max(R.theta.min, Math.min(R.theta.max, Math.round(theta / s) * s));
  return Math.round(t * 1000) / 1000;
}
const cellsOf = (k, R) => (R.kStep ? Math.round(k / R.kStep) : 0);       // 格
const kOfCells = (n, R) => n * R.kStep;
/** "−2 格" / "不点火" / "+3 格": a burn in the chapter's own unit. */
function burnWord(k, R) {
  const n = cellsOf(k || 0, R);
  return n === 0 ? '不点火' : n < 0 ? `减速 ${-n} 格` : `加速 ${n} 格`;
}
/** One plan as a short string: direction | launch day | burn in 格. */
const planKey = (p, R) => `${p.theta}|${Math.round((p.day || 0) * 100)}|${cellsOf(p.k || 0, R)}`;

/** True when run a is the better plan: less correction fuel; on a tie, the shorter mission. */
function betterPlan(a, b) {
  if (!a) return false;
  if (!b) return true;
  const fa = Math.abs(a.k || 0), fb = Math.abs(b.k || 0);
  if (Math.abs(fa - fb) > 1e-9) return fa < fb;
  return (a.years || 0) < (b.years || 0) - 1e-9;
}

/** Achievements a finished flight earns (ids in ACHIEVEMENTS). */
function achievementsFor(level, tr) {
  if (!tr || !tr.ok || !tr.outcome || !tr.outcome.success) return [];
  const goal = relayRules(level).goal, out = ['assist'];
  if (tr.outcome.type === 'photo') out.push('letter');
  if (goal === 'escape') { out.push('double'); if (!tr.corrections.length) out.push('solo'); }
  return out;
}

/** Where "再试一次" goes: 'plan' (the direction handle) or 'burn' (the choice at Jupiter's exit,
 *  the earlier leg kept). A failure about Saturn is answered by that burn; a failure about Jupiter
 *  or about the launch itself by the handle. */
function retryTarget(level, tr) {
  const o = tr && tr.outcome;
  if (!o || o.success) return 'plan';
  const goal = relayRules(level).goal;
  if (goal === 'line') return 'plan';
  return /^(impact_J|lost_energy|impact_sun|short)$/.test(o.type) ? 'plan' : 'burn';
}

/** Everything the result card says, and which kind of failure it is (for the hint after two).
 *  `opts.short`: a short window, where the card folds a row away to keep its buttons in view. */
function report(level, tr, opts) {
  const R = relayRules(level), o = tr.outcome, J = tr.flybys.find(f => f.body === R.assist), S = tr.flybys.find(f => f.body === R.target);
  const jup = (level.custom && level.custom[R.assist]) || {}, sat = (level.custom && level.custom[R.target]) || {};
  const dJ = tr.minDist[R.assist], dS = tr.minDist[R.target];
  const helped = !!(J && J.dE > 0.05), satOK = !!(S && S.dE > 0.05);
  const burnt = tr.corrections.length > 0;
  const stats = [];
  if (J) {
    stats.push(['日心速率变化', `${sign(J.dv)} km/s`]);
    // whether the planet helped is judged by orbital energy, not by speed: the two can disagree
    if (!(opts && opts.short)) stats.push(['轨道能量变化', `${sign(J.dE)}（借力的依据）`]);
    stats.push(['本段中途修正', burnt ? `点火 ${burnWord(tr.plan.k, R)}` : '未点火（纯引力）']);
  }
  else stats.push(['本段中途修正', '未点火（纯引力）']);
  stats.push([`离${jup.name || '木星'}最近`, `${dJ.toFixed(3)} AU`]);
  if (R.target && num(dS) && dS < (sat.soi || 0.364) * 1.5) {
    stats.push([`离${sat.name || '土星'}最近`, `${dS.toFixed(3)} AU${R.goal === 'saturn' ? dS >= R.photo[0] && dS <= R.photo[1] ? ' · 取景区内' : '' : ''}`]);
    if (S) stats.push([`${sat.name || '土星'}速率变化`, `${sign(S.dv)} km/s`]);
  }
  stats.push(['任务时间', o.t >= 1 ? `${o.t.toFixed(2)} 年` : `${Math.round(o.t * 365.25)} 天`],
    ['耗费', `首推 ${(R.burn * KMS).toFixed(2)} km/s${burnt ? ` + 修正 ${(Math.abs(tr.plan.k) * KMS).toFixed(2)} km/s` : ''}`]);

  let title = '任务失败', line = '', fail = null;
  const name = jup.name || '木星', sname = sat.name || '土星';
  if (o.type === 'relay') { title = '飞掠完成 · 已越过中继线'; line = `你从${name}后方掠过，借它的力飞得更远。`; }
  else if (o.type === 'photo') { title = '土星来信'; line = `在取景区里掠过${sname}，最近 ${dS.toFixed(3)} AU，拍下了清楚的照片。`; }
  else if (o.type === 'flyby') { title = `飞掠完成 · 已离开${sname}相遇区`; line = `安全掠过了${sname}，最近 ${dS.toFixed(3)} AU，还在取景区外。`; }
  else if (o.type === 'escape') { title = '逃出太阳系'; line = burnt ? `${name}和${sname}各推了一把，探测器越过了 60 AU，还在往外飞。` : `没有多点一次火，探测器就越过了 60 AU，还在往外飞。`; }
  else if (o.type === 'impact_J') { title = `撞上了${name}`; line = `这次贴得太近，探测器撞上了${name}。`; fail = 'impact'; }
  else if (o.type === 'impact_S') { title = `撞上了${sname}`; line = `这次离${sname}太近，探测器撞了上去。`; fail = 'saturn'; }
  else if (o.type === 'impact_sun') { title = '坠入了太阳'; line = '探测器被拉回了内太阳系，坠入了太阳。'; fail = 'lost'; }
  else if (o.type === 'lost_energy') {
    if (J && J.side === 'ahead' && J.dv < 0 && J.dE < 0) { title = '没有借到力'; line = `${name}从身后追上来，你反而慢了。试试从另一侧经过。`; fail = 'front'; }
    else { title = '没有借到力'; line = `这次没有借到${name}的力。`; fail = 'lost'; }
  }
  else if (o.type === 'short') {
    const gap = tr.end ? R.line - tr.end.r : NaN;
    if (helped && num(gap) && gap > 0) { title = '还差一点'; line = `借到了力，期限到时还差 ${au(gap)} AU。`; fail = 'short'; }
    else if (num(dJ) && dJ > (jup.soi || 0.322)) { title = `没有遇上${name}`; line = `路线没有进入${name}的相遇区，离它还差 ${au(dJ - (jup.soi || 0.322))} AU。`; fail = 'miss'; }
    else { title = '还差一点'; line = '时间到了，探测器还没越过中继线。'; fail = 'short'; }
  }
  else if (o.type === 'wide') {
    if (!helped) { title = '没有借到力'; line = `离开${name}时没有借到足够的力，到不了${sname}旁边。`; fail = 'lost'; }
    else if (num(dS) && dS > (sat.soi || 0.364)) { title = `没有遇上${sname}`; line = `路线没有进入${sname}的相遇区，离它还差 ${au(dS - (sat.soi || 0.364))} AU。`; fail = 'saturn'; }
    else { title = '飞掠偏远'; line = `离${sname}最近时还在取景区外（最近 ${dS.toFixed(3)} AU，任务要求 0.100 AU 以内）。`; fail = 'saturn'; }
  }
  else if (o.type === 'no_double_assist') {
    if (S && S.side === 'ahead' && S.dv < 0) { title = `${sname}没有帮上忙`; line = `从${sname}前方掠过，反而被它拖慢了。试试在离开${name}时减一点速，从它后面过去。`; }
    else if (num(dS) && dS > (sat.soi || 0.364)) { title = `没有遇上${sname}`; line = `路线没有进入${sname}的相遇区，离它还差 ${au(dS - (sat.soi || 0.364))} AU。`; }
    else { title = `${sname}没有帮上忙`; line = `掠过${sname}时没有借到力（最近 ${dS.toFixed(3)} AU）。`; }
    fail = 'saturn';
  }
  else if (o.type === 'no_escape') {
    const e60 = tr.cross60 ? tr.cross60.E : NaN;
    title = '还不够远';
    line = num(e60) ? `借到了两次力，但还不够快：到 60 AU 时轨道能量仍是负的（${sign(e60)}），还会被太阳拉回来。`
      : `${R.horizon} 年过去，探测器还没有飞到 60 AU。`;
    fail = 'saturn';
  }
  return { success: !!o.success, title, line, stats, fail, retryTo: retryTarget(level, tr), achievements: achievementsFor(level, tr), photo: o.type === 'photo' };
}

/** The hint after two failures of the same kind in a row (null = none). It never changes a dial. */
const HINTS = {
  impact: '木星的碰撞边界是实打实的：亮线的线头落在它身上就会撞。往 − 或 ＋ 调一档，让线头从它旁边过去。',
  front: '木星在绕太阳跑。从它前方掠过会被它拖慢，从它后方掠过才能借到力：让亮线的近点落在「公转」箭头的尾侧。',
  lost: '要借到力，得先真的进入木星的相遇区（虚线圈），并从它后方掠过。',
  short: '方向对了，差的是距离：借到的力和贴得多紧有关。再贴近木星一点，线会更长。',
  miss: '亮线没有碰到木星的相遇区（虚线圈）：先把线头调进圈里。',
  saturn: '离开木星时的那一次点火，决定你从土星的哪一侧经过：加速会把你送到它前面，减速会把你送到它后面。',
};
function hintFor(failType) { return failType ? (HINTS[failType] || null) : null; }

/** Consequence line for the Jupiter-rim decision panel. `baseText` is the corridor preview (where
 *  the route passes Saturn and how close); `full` is the COMPLETE simulation of that burn, so the
 *  player is never shown a plausible corridor that then fails on Saturn's work or escape energy.
 *  Crash text stays exactly "会撞上<名称>" (tests assert equality). Returns { text, kind } with
 *  kind ok = meets the level's full goal, warn = partial / energy short, bad = fails. */
function decisionPreview(R, baseText, full, nameOf) {
  const o = full && full.outcome || {};
  const dMin = full && full.minDist && full.minDist[R.target || 'saturn'];
  if (o.type && /^impact/.test(o.type)) return { text: `会撞上${nameOf(o.body)}`, kind: 'bad' };
  if (R.goal === 'saturn') {
    if (o.type === 'photo') return { text: `${baseText} · ✓ 拍照成功`, kind: 'ok' };
    if (o.type === 'flyby') return { text: `${baseText} · ✓ 保底过关`, kind: 'warn' };
    return { text: `${baseText} · ✗ 不过关`, kind: 'bad' };
  }
  if (o.type === 'escape') return { text: `${baseText} · ✓ 能逃出太阳系`, kind: 'ok' };
  if (o.type === 'no_double_assist') return { text: `${baseText} · ✗ 没借到土星的力（会拖慢，逃不掉）`, kind: 'bad' };
  if (o.type === 'no_escape') return { text: `${baseText} · △ 借到了力，但能量还不够飞出太阳系`, kind: 'warn' };
  return { text: `${baseText} · ✗ 未能逃逸`, kind: 'bad' };
}

module.exports = { ACHIEVEMENTS, ACH_ORDER, RULES, au, snapTheta, cellsOf, kOfCells, burnWord, planKey, betterPlan, achievementsFor, retryTarget, report, hintFor, decisionPreview };
