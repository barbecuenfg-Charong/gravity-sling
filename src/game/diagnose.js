'use strict';
/* Failure diagnosis: says what happened in one sentence and gives at most two next steps.
 * Rules are derived from the simulated flight itself (closest approaches, what the planet did to
 * the path, the energy ledger), never from canned text alone. */
const GS = require('../core/index.js');
const TMP = {};                                 // scratch for GS.sampleAt

const f1 = x => (Math.round(x * 10) / 10).toFixed(1);
const f2 = x => x.toFixed(2);
/** What a body is called on screen: the level's own name (a custom asteroid) before the catalogue's. */
const nameOf = (level, id) => (level.custom && level.custom[id] && level.custom[id].name)
  || (GS.CATALOG[id] && GS.CATALOG[id].name) || (id === 'sun' ? '太阳' : id);
const soiOf = (level, id) => (level.custom && level.custom[id] && level.custom[id].soi)
  || (GS.CATALOG[id] && GS.CATALOG[id].soi) || 1;

function targetOf(level) {
  const o = level.objective;
  return (o.type === 'sequence' ? (o.steps[0].target || null) : o.target) || level.hintZone || null;
}
/** The checkpoint burn of a capture level, when the flight has one: { kms, off, body } — its size
 *  and how many degrees it points away from the brake arrow (against the velocity relative to the planet). */
function brakeOf(level, traj) {
  const ap = level.autoPause;
  if (!ap || ap.mode !== 'periapsis' || !traj.corrections.length) return null;
  const c = traj.corrections[traj.corrections.length - 1], s = GS.sampleAt(traj, c.i, TMP), b = GS.compileLevel(level).byId[ap.body];
  if (!s || !s.zone || !b) return null;
  const th = b.phase0 + b.omega * s.t, rvx = s.vx + b.a * b.omega * Math.sin(th), rvy = s.vy - b.a * b.omega * Math.cos(th);
  const m = c.dv / GS.KMS, r = Math.hypot(rvx, rvy);
  const cos = r > 0 && m > 0 ? -(c.dx * rvx + c.dy * rvy) / (m * r) : 1;
  return { kms: c.dv, off: Math.acos(Math.max(-1, Math.min(1, cos))) / GS.DEG, body: ap.body };
}
const BRAKE = '沿红色制动箭头拖 1–1.5 km/s';

/** Degrees by which the probe was AHEAD of an orbiting body (along its orbit) where it came closest:
 *  positive = the hole turned the probe past the planet, negative = short of it. 0 when it cannot be read. */
function bearingAtClosest(level, traj, id) {
  const b = GS.compileLevel(level).byId[id];
  if (!b || !b.a || !traj.ok) return 0;
  const kEnd = Math.max(0, Math.min(traj.n - 1, Math.round((traj.outcome.t - traj.t0) / traj.dt)));
  let best = Infinity, kBest = kEnd;
  for (let k = kEnd; k >= 0; k--) {                // back from the verdict to the closest approach
    const th = b.phase0 + b.omega * (traj.t0 + k * traj.dt);
    const d = Math.hypot(traj.X[k] - b.a * Math.cos(th), traj.Y[k] - b.a * Math.sin(th));
    if (d < best) { best = d; kBest = k; } else if (kEnd - k > 1 && d > best + 1e-4) break;
  }
  const th = b.phase0 + b.omega * (traj.t0 + kBest * traj.dt);
  const pa = Math.atan2(traj.Y[kBest], traj.X[kBest]) - th;
  return Math.atan2(Math.sin(pa), Math.cos(pa)) / GS.DEG;
}

const readable = (level, id) => { const b = GS.compileLevel(level).byId[id]; return !!b && b.a > 0; };

/* Around a black hole (chapter 4). The launch pad is a door that does not move: the player changes
 * how deep the dive is (the launch speed), and on some levels its direction and the day as well — so
 * the advice names the knobs that level actually has, and on the one-knob level says from the flight
 * itself whether the hole turned the probe too far or not far enough. */
function diagnoseHole(level, traj, o, NAME) {
  const out = { title: '', lines: [], kind: o.reason || o.type };
  const hole = level.star.name, hasTime = !!level.window, oneKnob = level.aimDir != null;
  const steps = level.objective.steps || [level.objective];
  const cur = steps[Math.min(o.step != null ? o.step : 0, steps.length - 1)] || {};
  const curName = cur.target ? NAME(cur.target) : '';
  const md = cur.target ? traj.minDist[cur.target] : NaN;
  const steer = oneKnob ? '出发速度是唯一的旋钮：慢一点俯冲更深、拐得更多，快一点拐得更少'
    : hasTime ? '出发速度决定俯冲多深，底部「出发日期」时间条决定星球走到哪儿' : '出发速度决定俯冲多深，方向决定甩向哪一头';
  if (o.type === 'crash' && (o.reason === 'disk' || o.reason === 'horizon')) {
    out.title = o.reason === 'disk' ? `冲进了${hole}的吸积盘` : `越过了${hole}的事件视界`;
    out.lines.push('出发太慢，俯冲得太深：发亮的盘子是上百万度的等离子体，视界里面连光都出不来');
    out.lines.push('把速度拖大一点，让预测线从盘子的外面绕过去');
  } else if (o.type === 'crash') {
    out.title = `撞上了${NAME(o.body)}`;
    out.lines.push('路线正对着它：要从它旁边擦过才算到达');
    out.lines.push(hasTime ? '把底部「出发日期」时间条挪开一两天，或者把方向微调一点' : oneKnob ? '把速度微调一点，让预测线从它旁边绕过去' : '把方向微调一点，让预测线从它的到达圈里斜着穿过');
  } else if (o.type === 'miss' && cur.type === 'flyby' && oneKnob && Math.abs(bearingAtClosest(level, traj, cur.target)) > 2) {
    // swung past the planet, or stopped short of it: the one knob is which way to turn
    const over = bearingAtClosest(level, traj, cur.target) > 0;
    out.title = `拐${over ? '过头' : '得不够'}，从${curName}旁边甩了过去`;
    out.lines.push(`最近只到 ${f2(md)} AU：${hole}把路线拐${over ? '远了' : '得还不够远'}`);
    out.lines.push(over ? '把速度拖大一点：俯冲浅一些，拐得就少一些' : '把速度拖小一点：俯冲更深，拐得就更多');
  } else if (o.type === 'miss' && md != null && isFinite(md)) {
    out.title = cur.type === 'return' ? `没能回到${curName}` : `从${curName}旁边擦了过去`;
    out.lines.push(`最近只到 ${f2(md)} AU，${cur.type === 'return' ? '速度差也太大' : '没有进入它的到达圈'}`);
    out.lines.push(hasTime ? `拖底部「出发日期」时间条（一次一两天），让${curName}正好走到你擦过的地方` : `${steer}，让预测线穿过${curName}的到达圈`);
  } else if (cur.type === 'flyby' && hasTime && traj.peri && readable(level, cur.target)) {
    // round and round, never there, with a time bar to scrub: the dive is judged by how deep it went.
    // Measured: only a dive that turns within 0.1 AU of the height of Miller's orbit (0.15-wide
    // ring) meets it on some day; nearer the ring's rim the day cannot help (4-2 at 7.2 km/s)
    const tb = GS.compileLevel(level).byId[cur.target], rp = traj.peri.r;
    if (Math.abs(rp - tb.a) <= tb.soi * 0.7) {        // at the height of its orbit: only the day is wrong
      out.title = `俯冲的深度正好，但${curName}没走到那儿`;
      out.lines.push(`路线在离黑洞 ${f2(rp)} AU 处拐弯，正是它轨道的高度（这一趟离它最近 ${f2(md)} AU）`);
      out.lines.push(`拖底部「出发日期」时间条（一次一两天），让${curName}在你擦过时正好走到拐弯处`);
    } else {                                          // too shallow or too deep for its orbit: the speed is wrong
      out.title = `俯冲得${rp > tb.a ? '太浅' : '太深'}，擦不到${curName}`;
      out.lines.push(`路线在离黑洞 ${f2(rp)} AU 处拐弯，它的轨道在 ${f2(tb.a)} AU`);
      out.lines.push(rp > tb.a ? '把速度拖小一点：俯冲更深一些，拐弯处才会落到它的轨道上' : '把速度拖大一点：俯冲浅一些，拐弯处才会抬到它的轨道上');
    }
  } else if (curName && md != null && isFinite(md)) {      // bound / timeout: round and round, never there
    out.title = `绕着${hole}转了一圈，没能${cur.type === 'return' ? '回到' : '到达'}${curName}`;
    out.lines.push(`路线离${curName}最近还有 ${f2(md)} AU`);
    out.lines.push(hasTime ? `${steer}，再对底部「出发日期」时间条` : `${steer}，让预测线穿过${curName}的到达圈`);
  } else {
    out.title = `被${hole}抓住了`;
    out.lines.push('探测器绕着黑洞打转，没能完成目标');
    out.lines.push(steer);
  }
  return out;
}

/** @returns null on success, else { title, lines: string[<=2], kind } */
function diagnose(level, traj) {
  const o = traj.outcome;
  if (!o || o.success) return null;
  const NAME = id => nameOf(level, id);
  const hasTime = !!level.window;
  const tgt = targetOf(level);
  const fly = tgt ? traj.flybys.filter(f => f.body === tgt) : [];
  const last = fly[fly.length - 1] || null;
  const tName = tgt ? NAME(tgt) : '';
  const fixedLaunch = !!level.preset;                  // an issued launch: the only thing left to change is the burn
  const out = { title: '', lines: [], kind: o.reason || o.type };
  if (level.star && level.star.blackHole) return diagnoseHole(level, traj, o, NAME);
  const doorT = tgt && level.custom && level.custom[tgt] && level.custom[tgt].wormhole;   // a mouth, not a world

  if (o.type === 'crash' && o.body === 'sun') {
    // a planet that took the speed away (passed in front of it) and dropped the probe into the Sun:
    // "launch faster" is then advice about a launch that was fine
    const dragged = !!last && last.dv < -0.25;
    out.title = dragged ? `被${tName}拖慢后，探测器跌进了太阳` : '探测器被太阳的高温烤化了';
    if (dragged) {
      out.lines.push(`你从它的前方穿过，它反过来拽了你一把（${f1(last.dv)} km/s）`);
      out.lines.push(fixedLaunch ? '修正时让线从它的背后穿过' : `把瞄准点往${tName}背后挪一点`);
    } else {
      out.lines.push('出发速度太慢，挣不脱太阳的引力');
      out.lines.push('沿地球公转方向（蓝色箭头）拖得更远一些');
    }
  } else if (o.type === 'crash') {
    // a checkpoint burn can send the probe into the planet. The aim is locked on such a level, so
    // "move the aim" would be advice about the one thing the player cannot change
    const burn = brakeOf(level, traj);
    const again = traj.corrections.length >= level.corrections;      // no burns left: only a retry helps
    out.title = `撞上了${NAME(o.body)}`;
    if (burn && burn.body === o.body) {
      out.lines.push(burn.off > 60 ? `点火方向偏了 ${Math.round(burn.off)}°：没刹住车，反而扎进了${NAME(o.body)}`
        : burn.kms < 1 ? `刹车不够：只刹了一半，近火点被压进了${NAME(o.body)}` : `刹过头了：探测器被拖进了${NAME(o.body)}`);
      out.lines.push(again ? `按 R 重来：${BRAKE}` : `${BRAKE} 最稳`);
    } else {
      const isHome = o.body === level.launch;
      out.lines.push(isHome ? '出发方向不对，探测器绕了回来撞上地球' : `路线扎进了${NAME(o.body)}，要从它旁边擦过才算借力`);
      out.lines.push('把瞄准点稍微挪开一点，让预测线从它的引力圈里斜着穿过');
    }
  } else if (o.type === 'captured') {
    out.title = `被${NAME(o.body)}的引力抓住了`;
    if (level.objective.type === 'capture' && o.body === level.objective.target) {
      out.lines.push('但这条轨道又大又扁，太阳一拽就会散：不算稳定捕获');
      out.lines.push('再多刹一点，让轨道收拢到它身边');
    } else {
      out.lines.push('贴得太近，探测器被它俘获成了一颗卫星');
      out.lines.push(`离${NAME(o.body)}远一点擦过，才能把速度带走`);
    }
  } else if (o.type === 'escaped') {
    const miss = (o.missing || []).map(NAME).join('、');
    out.title = '逃是逃出去了，但没有完成借力任务';
    out.lines.push(miss ? `你跳过了${miss}，没有借到它的力` : '没有按要求借力');
    out.lines.push('让路线依次穿过每颗行星的引力圈');
  } else if (o.type === 'miss' && o.kind === 'capture') {
    // flew past the capture target: no burn, a burn the wrong way, or not enough of the right one
    const burn = brakeOf(level, traj), again = traj.corrections.length >= level.corrections;
    out.title = `从${tName}身边飞了过去`;
    if (burn && burn.off > 60) {
      out.lines.push(`点火方向偏了 ${Math.round(burn.off)}°，相对速度几乎没变`);
      out.lines.push(again ? `按 R 重来：${BRAKE}` : `要顺着红色制动箭头的方向拖：${BRAKE}`);
    } else {
      out.lines.push(o.relKms != null ? `离开时相对速度仍有 ${f1(o.relKms)} km/s，抓不住` : '没有被抓住');
      out.lines.push(!burn ? `在${tName}近处暂停时，${BRAKE}`
        : again ? `按 R 重来：${BRAKE}` : `已经刹掉 ${f1(burn.kms)} km/s，还不够：${BRAKE}`);
    }
  } else if (o.type === 'miss' && o.kind === 'flyby') {
    const tooFast = o.relKms != null && level.objective.maxRel != null && o.relKms > level.objective.maxRel;
    const door = tgt && level.custom && level.custom[tgt] && level.custom[tgt].wormhole;   // a mouth, not a world
    if (door) {
      out.title = `从${tName}旁边擦了过去`;
      out.lines.push(`最近只到 ${f2(o.minD)} AU，没有穿进去`);
      out.lines.push('把瞄准点微调一点，让预测线穿过虫洞口');
    } else {
      out.title = `掠过了${tName}，但没能采样`;
      out.lines.push(tooFast ? `相对速度 ${f1(o.relKms)} km/s，太快了` : `最近只到 ${f2(o.minD)} AU，没进入采样距离`);
      out.lines.push(tooFast ? '出发速度小一点，到达时的速度差才会小' : '细调底部「出发日期」时间条，让目标正好走到路线上');
    }
  } else if (o.type === 'timeout' && level.objective.type !== 'escape') {
    out.title = '任务超时';
    out.lines.push('探测器一直在太阳系里打转，没能完成目标');
    out.lines.push(tgt ? `让预测线${doorT ? '穿过虫洞口' : '进入' + tName + '的引力圈'}` : '调整出发的方向和时机');
  } else if (o.type === 'bound' || o.type === 'miss' || o.type === 'timeout') {
    // a timeout on an escape mission is a bound orbit whose period outruns the time limit: same advice
    const fixed = fixedLaunch;                        // an issued launch: the only thing left to change is the burn
    if (last && last.dv > 0.25) {                  // passed behind it and gained speed, just not enough
      out.title = `从${tName}背后借到了 ${f1(last.dv)} km/s，但还是不够`;
      if (last.minDist > 0.45 * soiOf(level, tgt)) {
        out.lines.push(`擦得太远了（最近 ${f2(last.minDist)} AU）：越近借得越多`);
        out.lines.push(fixed ? '修正时让线更贴近它的背侧' : '把瞄准点往它背后挪一点');
      } else {
        out.lines.push(fixed ? '修正时再多借它一点力' : hasTime ? '出发速度再大一点点，或改底部「出发日期」试试' : '出发速度再大一点点');
        if (hasTime) out.lines.push('用底部「出发日期」时间条左右微调几天，让借力角度更顺');
      }
    } else if (last && last.dv < -0.25) {          // passed in front of it and lost speed
      out.title = `路过了${tName}，却被它拖慢了`;
      out.lines.push(`你从它的前方穿过，它反过来拽了你一把（${f1(last.dv)} km/s）`);
      out.lines.push(fixed ? '修正时让线从它的背后穿过' : '把瞄准点往它背后挪一点');
    } else if (last && last.turn >= 20) {          // it bent the path without adding speed (the deep-space line)
      out.title = `${tName}把路线拐了 ${Math.round(last.turn)}°，但还是不够`;
      if (last.minDist > 0.45 * soiOf(level, tgt)) {
        out.lines.push(`擦得太远了（最近 ${f2(last.minDist)} AU）：越近拐得越狠`);
        out.lines.push(fixed ? '修正时让线更贴近它的背侧' : '把瞄准点往它背后挪一点');
      } else {
        out.lines.push(fixed ? '修正时再多借它一点力' : hasTime ? '出发速度再大一点点，或改底部「出发日期」试试' : '出发速度再大一点点');
        if (hasTime) out.lines.push('用底部「出发日期」时间条左右微调几天，让借力角度更顺');
      }
    } else if (last) {
      out.title = `路过了${tName}，却几乎没借到力`;
      out.lines.push('只是擦着边过去，它没帮上忙');
      out.lines.push(fixed ? '修正时让线从它的背后穿过' : '从行星的背后掠过，它才会推你');
    } else {
      const md = traj.minDist[tgt];
      out.title = '速度不够，探测器会被太阳拉回来';
      out.lines.push(tgt && md != null && isFinite(md)
        ? (doorT ? `路线没有穿过虫洞口（最近 ${f1(md)} AU）` : `路线没有进入${tName}的引力圈（最近 ${f1(md)} AU）`)
        : '这个速度飞不出太阳系');
      out.lines.push(fixed && tgt ? `修正时让路线${doorT ? '穿过虫洞口' : '穿过' + tName + '的引力圈'}`
        : hasTime && tgt ? `拖动底部「出发日期」时间条，让${tName}走进你的路线` : (tgt ? `让预测线${doorT ? '穿过虫洞口' : '穿过' + tName + '的引力圈'}` : '沿蓝色箭头拖到更远'));
    }
  } else {
    out.title = '任务失败';
    out.lines.push('再试一次：失败不扣任何东西');
  }
  out.lines = out.lines.slice(0, 2);
  return out;
}

module.exports = { diagnose, targetOf, nameOf };
