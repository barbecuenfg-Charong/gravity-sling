'use strict';
/* 中国深空 · 山海问天 — three-level Tianwen-2 inspired track with Chinese mythological names.
 * Myth names carry the imagery (羲和逐日、玄女授算、女娲炼石补天); the probe remains the real
 * mission (天问二号). Game orbits/windows are playable simplifications and are labelled as such.
 *
 * Z01 runs on the proven classic solar kernel (solver-calibrated).
 * Z02 runs on core/sample.js (local microgravity contact & lift-off, model 'sample').
 * Z03 runs on core/transfer.js + core/reentry.js (solar approach -> capsule separation ->
 * atmospheric entry, model 'return').
 */
const { KMS, DAYS, TAU } = require('../core/units');

// Hohmann window from Earth (1 AU) to the level's projected asteroid orbit (1.32 AU).
const A_HAO = 1.32, A_TR = (1 + A_HAO) / 2, T_HALF = 0.5 * Math.pow(A_TR, 1.5);
const W_AST = TAU / Math.pow(A_HAO, 1.5), W_E = TAU, DAY_REF = 30, T0_REF = DAY_REF * DAYS;
const HAO_PHASE = ((W_E * T0_REF + Math.PI - W_AST * (T0_REF + T_HALF)) * 180 / Math.PI) % 360;

const Z01 = {
  id: 'Z01', track: 'china', chapter: 'C', order: 0, myth: '羲和', name: '羲和 · 追星', fullName: '羲和 · 追星',
  probe: '天问二号', year: '伴飞段 · 可玩推演',
  brief: '羲和驾车逐日，而你追的不是太阳，是一颗只有几十米宽的小行星 2016HO3（真实轨道接近地球，本关把相遇轨道投影在 1.32 AU 以便看清几何）。\n天问二号要接近并伴飞它：不能直冲过去——飞得太快只会擦肩而过。选对「出发日期」，让轨道周期慢慢把你们并到一起。',
  teach: ['追上 ≠ 伴飞：过关要同时满足“靠近到相遇圈内”和“相对速度够慢”', '底部「出发日期」（第 0–180 天）改变出发时机；拖拽地球改变初始速度与方向，绿线代表两条条件都能满足', '真实 2016HO3 轨道与地球很接近；为了看清窗口几何，本关把小行星相遇轨道投影在 1.32 AU（游戏已标注）'],
  objectiveText: '进入相遇圈（≤0.10 AU）且相对速度 ≤2.8 km/s',
  winText: '速度相近的那一刻，追赶变成了并肩。下一站：30 米外的星面。',
  bodies: ['earth', 'mars', 'hao'], launch: 'earth',
  custom: { hao: { name: '小行星2016HO3', en: '2016 HO3', a: A_HAO, r: 0.018, soi: 0.12, mu: 0.0005, tint: '#c7b49a', small: true } },
  phases: { earth: 0, mars: 300, hao: HAO_PHASE }, hintZone: 'hao', watch: ['hao'],
  fuel: 4.5, window: [0, 180], corrections: 1, preview: 'full', timeLimit: 4.0,
  objective: { type: 'flyby', target: 'hao', maxDist: 0.10, maxRel: 2.8 / KMS, stop: true },
  hint: '先调底部「出发日期」让目标落在轨道前端，再把速度调小一点——追上不难，慢下来才是伴飞',
  okStatus: '✓ 将低速相遇',
  fact: { title: '天问二号与 2016HO3', text: '天问二号于 2025 年 5 月 29 日发射，2026 年 7 月与近地小行星 2016HO3 交会。这颗小行星直径约 40–100 米、自转快、引力极微弱，无法像绕火星那样轻易被引力稳稳俘获，因此任务采用“边飞边探边设计边决策”的方式开展伴飞探测。（本关为看清轨道几何把相遇轨道投影在 1.32 AU。）' },
};

const Z02 = {
  id: 'Z02', track: 'china', chinaModel: 'sample', model: 'sample', chapter: 'C', order: 1, myth: '玄女', name: '玄女 · 采石',
  fullName: '玄女 · 采石', probe: '天问二号', year: '2026-12-05 · 玩法化推演',
  brief: '九天玄女善观天时机变。现在你就在这颗石头上方约 40 米。\n它在慢慢自转，它的引力却小得可怜——不推一把，你会被微弱重力慢慢拽下去摔疼；推得太猛，又会弹进深空。采到样品之后，还得有力气“复飞”真正离开它的引力。',
  teach: ['先选采样方案：激励触碰 / 悬停机械臂 / 锚固附着——真实任务准备的三套方案', '在画布任意位置按住拖动，设定初始速度矢量（朝向 + 速度大小）；金色扇弧是随自转移动的采样斑', '底部滑块设定「复飞推力」：取到样品后自动点火复飞，推力太小会在爬升后重新掉回星面', '亮线来自与实飞完全相同的模拟：触碰后的虚线是预估复飞段'],
  objectiveText: '在金色采样斑完成采样（或悬停作业）并安全复飞脱离',
  winText: '五色石已封入样品舱。接下来，送它回家。',
  bodies: [], launch: 'none', fuel: 0, window: null, corrections: 0, preview: 'sample', timeLimit: 1,
  sample: { fuelCms: 105, liftMin: 20, liftMax: 70, liftStart: 38, start: [0, 86], R0: 46, mu: 2.7, rotPeriod: 1680, patchAngle: 1.05 },
  objective: { type: 'escape' },
  hint: '石头在自转：接触时不仅要“落得轻”，还要顺着它的表面速度一起动',
  fact: { title: '2026-12-05 天问二号首次采样', text: '据国家航天局发布，天问二号于 2026 年 12 月 5 日对小行星 2016HO3 实施首次采样：在距小行星 30 米高度通过自主导航与控制完成转动速度、姿态匹配和采样区位置对准，随后竖直下降、高精度接触采样区，用激励采样装置获取样品并顺利复飞。任务另准备了悬停机械臂与锚固附着等方案以应对不同表面条件。' },
};

const Z03 = {
  id: 'Z03', track: 'china', chinaModel: 'return', model: 'return', chapter: 'C', order: 2, myth: '女娲', name: '女娲 · 归壤',
  fullName: '女娲 · 归壤', probe: '天问二号 · 返回舱', year: '计划窗口 · 玩法化推演',
  brief: '女娲炼五色石补天，这一次炼石的是四十六亿年前的太阳星云。\n样品已经装舱。你要陪它走完最后也最险的一段：先在深空调好返回轨道（默认轨道太快，直接再入会让防热层超载），再在地球外围分离返回舱，亲自配平再入倾角、闯过峰值热流、分级开伞，把样品送进指定回收走廊。主探测器则会继续奔赴彗星 311P。',
  teach: ['第一站/第二站修正：看每档按钮实时给出的「预计进入速度 v₀ / 进入角 γ」，让轨道适合你的再入策略', '分离前选对模式：半弹道升力（稳、可调）或跳跃再入（陡/快入口可跳出大气层二次减速，走廊更远）', '再入飞行中可在自动暂停窗口或手动 ⏸ 调整升力配平：正配平抬头滑翔（降过载），负配平压低（防止跳出太远）', '跳跃后没有空气、调倾角不起作用，等再次进入大气前的窗口再调整'],
  objectiveText: '样品完好落入所选模式的指定回收走廊',
  winText: '主伞收拢，五色石回到人间。主探测器遥望着地球，继续向彗星 311P 飞去。',
  bodies: [], launch: 'none', fuel: 5, window: null, corrections: 0, preview: 'return', timeLimit: 1,
  returnGame: {},
  objective: { type: 'escape' }, hint: '先想清楚你要走“温和滑翔”还是“偏陡跳跃”路线，再去轨道段把入口参数调给它',
  fact: { title: '返回舱回家之后', text: '按国家航天局与航天科技集团公开计划，天问二号完成小行星探测与采样后，预计在 2027 年 4 月前后启程返回地球；接近地球时返回舱与主探测器分离，返回舱预计于 2027 年底把样品送回地面。完成样品投递后，主探测器还将借助地球引力加速，继续前往主带彗星 311P 开展伴飞探测。（本关轨道、速度与热/过载模型为教学化可玩尺度。）' },
};

const CHINA_LEVELS = [Z01, Z02, Z03];
module.exports = { CHINA_LEVELS, Z01, Z02, Z03, HAO_PHASE };
