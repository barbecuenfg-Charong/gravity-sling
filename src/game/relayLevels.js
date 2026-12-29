'use strict';
/* The relay chapter: G01-G05, the first chapter of the 借力远航 hand-off design (v1.0).
 *
 * Every number here is the design's own, so the engine can be checked against the 337 reference
 * runs that came with it (inputs/Gravity-Sling-Design-1.0/reference-vectors.json):
 *   - AU, year, mu(sun) = 4 pi^2. Jupiter a 5.203, mu 0.0376936 (= mu/1047.35), encounter sphere
 *     0.322, hit radius 0.012, starting at -90 deg. Saturn (G04/G05 only) a 9.537, mu 0.0112860
 *     (= mu/3498), sphere 0.364, hit radius 0.010. Gravity acts everywhere at these real ratios.
 *   - the probe starts at (x0, -4.663) moving at (2.75456, -1.42) AU/yr; the first burn is a fixed
 *     0.42 AU/yr along the chosen direction (0 deg = away from the Sun, positive = to the right);
 *   - G04/G05: one burn of up to 4 格 (0.02 AU/yr each) along the heliocentric velocity, fired
 *     exactly on the rim of Jupiter's sphere on the way out.
 * What is a game convention and labelled as such: planet sizes, the start state, the photo band
 * and time compression. The 7.20 AU line is a level goal, not an escape; 60 AU is only the
 * distance at which an escape is verified. */
const { GM_SUN, KMS } = require('../core/units');

const A_J = 5.203, A_S = 9.537;
const MU_J = 0.03769362448499301, MU_S = 0.01128599702811819;
const START_Y = -4.663, V0 = [Math.sqrt(GM_SUN / A_J), -1.42];

const RELAY_BODIES = {
  jupiter: { name: '木星', en: 'Jupiter', a: A_J, r: 0.012, soi: 0.322, mu: MU_J, tint: '#d9b38c', bands: true },
  saturn: { name: '土星', en: 'Saturn', a: A_S, r: 0.010, soi: 0.364, mu: MU_S, tint: '#e6cf9a', ring: true },
};
/* The launch pad of the relay chapter is no world: a probe already in flight, with its own velocity. */
const probe = x0 => ({ name: '探测器', en: 'Probe', a: 0, r: 0.012, static: true, pos0: [x0, START_Y], vel0: V0, tint: '#9fd8ff' });

const G01_FACT = { title: '引力弹弓', text: '探测器从行星后方掠过，会分走行星的一点轨道动量，自己因此变快；行星的质量大得根本察觉不到这点损失。1979 年旅行者 1 号和 2 号先后借木星加速，旅行者 2 号接着又借土星、天王星、海王星，完成了“四行星巡游”。' };

const RELAY_LEVELS = [
  {
    id: 'G01', chapter: 0, order: 0, model: 'relay', name: '借一把力', probe: '远航者 1 号', year: '深空',
    brief: '木星就在前方，探测器已经在飞。\n借它的力，越过远处那道线。',
    teach: ['拖方向柄只能转方向，推力是定好的；松手会落到档位上，也可以用「− / ＋」一档一档调', '亮线是这次的路线，画到离木星最近的地方为止——成不成，飞了才知道', '虚线是上一次实飞；没飞过就没有', '点空白处不会发射，按「发射」才走'],
    objectiveText: '借木星的力，越过 7.20 AU 的中继线',
    bodies: ['jupiter'], launch: 'probe', custom: { jupiter: RELAY_BODIES.jupiter, probe: probe(0) }, phases: { jupiter: -90 },
    days: [0], theta: { min: -60, max: 60, step: 1, start: 20 },
    fuel: 0.42 * KMS, corrections: 0, preview: 'peri', timeLimit: 1.45,
    objective: { type: 'relay', goal: 'line' }, relay: { goal: 'line', line: 7.2, horizon: 1.45 },
    hint: '从木星后方掠过能借到力，从它前方掠过反而会慢下来',
    fact: G01_FACT,
  },
  {
    id: 'G02', chapter: 0, order: 1, model: 'relay', name: '换个起点', probe: '远航者 1 号', year: '深空',
    brief: '出发点偏了一点，同一个方向不再好使。\n换个角度，照样借木星的力，越过那道线。',
    teach: ['起点变了，能借到力的方向区间也跟着移动', '上次的虚线还在：和这次的亮线比一比'],
    objectiveText: '借木星的力，越过 7.20 AU 的中继线',
    bodies: ['jupiter'], launch: 'probe', custom: { jupiter: RELAY_BODIES.jupiter, probe: probe(-0.12) }, phases: { jupiter: -90 },
    // start at −10° (a failing detent for G02, whose solution band is +4°…+43°): with the old start
    // of +20° the player cleared G02 on the first press of 发射 without reading the shifted geometry
    days: [0], theta: { min: -60, max: 60, step: 1, start: -10 },
    fuel: 0.42 * KMS, corrections: 0, preview: 'peri', timeLimit: 1.45,
    objective: { type: 'relay', goal: 'line' }, relay: { goal: 'line', line: 7.2, horizon: 1.45 },
    hint: '先看亮线落在木星的哪一侧，再用底部滑块或 − / ＋ 找新区间',
    fact: { title: '差之毫厘', text: '深空探测器离地球几亿公里，靠无线电的多普勒频移和往返时间测速测距来定轨，地面用直径 70 米的深空网天线跟踪。木星附近差一点点方向，几年后就会差出几千万公里，所以航线要在飞行途中不断修正。' },
  },
  {
    id: 'G03', chapter: 0, order: 2, model: 'relay', name: '等它过来', probe: '远航者 1 号', year: '深空',
    brief: '方向定好了。木星在动：选一个出发日，让它走到合适的位置。\n同一条线，早几天晚几天，结果不一样。',
    teach: ['出发日只有几天可选，点一下切一天', '亮线和上次的虚线，都对齐到各自飞掠时木星的位置（相对木星）', '太早会撞上，太晚借不到力'],
    objectiveText: '借木星的力，越过 7.20 AU 的中继线',
    bodies: ['jupiter'], launch: 'probe', custom: { jupiter: RELAY_BODIES.jupiter, probe: probe(0) }, phases: { jupiter: -90 },
    days: [0, 4, 12, 20, 48], theta: { min: 20, max: 20, step: 1, start: 20 },
    fuel: 0.42 * KMS, corrections: 0, preview: 'peri', timeLimit: 1.45,
    objective: { type: 'relay', goal: 'line' }, relay: { goal: 'line', line: 7.2, horizon: 1.45 },
    hint: '把几天都试一遍，看木星相对亮线的位置怎么变',
    fact: { title: '时机与航线', text: '去外行星不靠一口气飞到：卡西尼号 1997 年发射，两次借金星、一次借地球、一次借木星，飞了七年才在 2004 年抵达土星。每一次借力都要行星恰好走到那个位置，错过后往往要等几年。' },
  },
  {
    id: 'G04', chapter: 0, order: 3, model: 'relay', name: '土星来信', probe: '远航者 1 号', year: '深空',
    brief: '木星帮完忙，前面是土星。\n离开木星时可以点一次火：减速、不点火，或者加速——\n让路线从土星旁边经过，近到能拍清它。',
    teach: ['离开木星的相遇区时会停一下：先看木星帮了多少，再决定那一次点火', '点火最多 4 格，顺着自己飞的方向是加速，逆着是减速', '土星旁边的亮环是取景区：在环里拍到的最近，又不会撞上它'],
    objectiveText: '安全飞掠土星，离它不超过 0.100 AU',
    bodies: ['jupiter', 'saturn'], launch: 'probe',
    custom: { jupiter: RELAY_BODIES.jupiter, saturn: RELAY_BODIES.saturn, probe: probe(0) }, phases: { jupiter: -90 }, phasesRad: { saturn: -1.164 },
    days: [0], theta: { min: -20, max: -20, step: 1, start: -20 }, correction: { step: 0.02, max: 4 },
    fuel: 0.42 * KMS, corrections: { step: 0.02, max: 4 }, preview: 'peri', timeLimit: 3.6,
    objective: { type: 'relay', goal: 'saturn' },
    relay: { goal: 'saturn', horizon: 3.6, passDist: 0.1, photo: [0.035, 0.06] },
    hint: '点火加得越多，路线越往土星前面靠；减得越多，越往它后面靠',
    fact: { title: '给土星拍照', text: '卡西尼号 2004 年进入土星轨道，绕着它飞了 13 年，拍下土星环的细结构和冰卫星上的喷泉；2017 年 9 月 15 日，它在燃料将尽时受控坠入土星大气，以免污染可能存在生命的冰卫星。' },
  },
  {
    id: 'G05', chapter: 0, order: 4, model: 'relay', name: '最后一推', probe: '远航者 1 号', year: '深空',
    brief: '最后一关：先借木星，再借土星，把探测器送出太阳系。\n选好方向；离开木星时，决定那一次点火。',
    teach: ['两次借力都要是真的：出区比进区快才算', '土星借完力之后，要飞到 60 AU 以外、还在往外飞、能量为正，并保持 30 天', '不点火就出发，也是一种方案：它有自己的壮举'],
    objectiveText: '连续借木星、土星的力，飞出 60 AU',
    bodies: ['jupiter', 'saturn'], launch: 'probe',
    custom: { jupiter: RELAY_BODIES.jupiter, saturn: RELAY_BODIES.saturn, probe: probe(0) }, phases: { jupiter: -90 }, phasesRad: { saturn: -1.140 },
    days: [0], theta: { min: -19.5, max: -15.5, step: 0.5, start: -17 }, correction: { step: 0.02, max: 4 },
    fuel: 0.42 * KMS, corrections: { step: 0.02, max: 4 }, preview: 'peri', timeLimit: 45,
    objective: { type: 'relay', goal: 'escape' },
    relay: { goal: 'escape', horizon: 45, escapeR: 60, holdDays: 30 },
    hint: '从土星后方掠过才能再借一把力；点火会改变你从它的哪一侧经过',
    fact: { title: '飞出太阳系', text: '太阳风吹出的气泡叫日球层，它的边界是日球层顶。旅行者 1 号 2012 年 8 月在约 121 AU 处越过它，成为第一个进入星际空间的人造物体；旅行者 2 号 2018 年 11 月在约 119 AU 处跟进。它们都已不再能借任何行星的力。' },
  },
];

module.exports = { RELAY_LEVELS, RELAY_BODIES, A_J, A_S, MU_J, MU_S, START_Y, V0 };
