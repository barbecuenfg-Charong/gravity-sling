'use strict';
/* Level data. Pure data: adding a level never touches the engine.
 *
 * CommonJS in every module because the build wraps each file in a 10-line CommonJS shim, so the
 * same files run unmodified under `node --test` and inside the single-file browser build.
 *
 * window      : [fromDay, toDay] launch-time scrub range; null = launch time is fixed at day 0
 * preset      : { dv, phi } the mission team's pre-set launch the player starts from
 * lockAim     : with a preset, the launch cannot be changed (the level is about what comes after)
 * watch       : body ids, in order, that the status chip reports distances to
 * autoPause   : { mode: 'periapsis' | 'range' ( travelled au ) | 'ringOut', body | au, tip }
 *               the flight pauses here once, at the moment a burn matters
 * preview     : 'full' = whole predicted path | { ringOf } = stops where that planet's ring begins,
 *               until the level's checkpoint unlocks it | { rangeAU } = fixed distance ahead of the probe
 * corrections : mid-flight burns allowed per attempt
 * objective   : escape | flyby{target,maxDist,maxRel} | capture{target} | return{target,maxRel}
 *               | sequence[...]  (steps must be completed in order). A step may carry stop: true —
 *               the footage ends the moment it is done (an arrival is a landing)
 * aimDir      : degrees from prograde: the launch direction is fixed (a wormhole spits the probe one
 *               way), so the player drags the speed alone
 * zoneWord    : what a body's dashed ring is called in the status chip (default 引力圈)
 * star        : what everything orbits when it is not the Sun: { name, mu (in solar masses),
 *               r (drawn radius = the horizon), disk (outer radius of the accretion disk = where a
 *               probe dies), blackHole }. A black hole never moves: a pass only turns the probe,
 *               and near it the probe's own clock runs slow (the HUD shows both clocks).
 * custom[..]  : static (stands still: a wormhole mouth) | wormhole (drawn as a door) | door (a bare
 *               marker, the launch pad of chapter 4) | guide (label for the planning arrow's reference) */
/* Chapter 4's system (Interstellar, by homage). Every number is invented for play and labelled as
 * such in the game: a hole of three solar masses drawn 0.16 AU across (a real horizon of that mass
 * is kilometres), a disk of glowing plasma out to 0.42 AU — that is where a probe dies — and three
 * planets on circular orbits that carry no gravity of their own, so a dive comes back out to the
 * very mouth it left. The wormhole mouth is the launch pad: a door, not a world; it stands still. */
const GARGANTUA = { name: '卡冈图雅', en: 'Gargantua', mu: 3, r: 0.16, disk: 0.42, blackHole: true, tint: '#ffb46a' };
const GARGANTUA_BODIES = {
  wormhole: { name: '虫洞口', en: 'Wormhole', a: 8.00, r: 0.030, soi: 0.30, mu: 0, static: true, wormhole: true, tint: '#9fd8ff', guide: '绕行方向' },
  miller: { name: '米勒的星球', en: "Miller's planet", a: 0.54, r: 0.030, soi: 0.15, mu: 0, tint: '#3d9be6', small: true },
  mann: { name: '曼的星球', en: "Mann's planet", a: 1.70, r: 0.045, soi: 0.28, mu: 0, tint: '#d7e9f2' },
  edmunds: { name: '埃德蒙兹的星球', en: "Edmunds' planet", a: 3.30, r: 0.060, soi: 0.50, mu: 0, tint: '#d9a97a' },
};
const GARGANTUA_PHASES = { wormhole: 0, miller: 0, mann: 135, edmunds: 50 };

/* The classic levels (chapters 1-4 and the sandbox). The first chapter of the game is now the relay
 * chapter G01-G05 (relayLevels.js); these follow it unchanged, with their ids and their saves. */
const CLASSIC_LEVELS = [
  {
    id: '1-1', chapter: 1, name: '蛮力', probe: '先驱者 10 号', year: 1972,
    brief: '你是深空任务设计师。把探测器甩出太阳系。\n沿地球公转方向（蓝色箭头）拖，让预测线变绿。',
    teach: ['拖拽瞄准：方向 = 飞行方向，长度 = 速度', '绿线 = 能逃逸 · 黄线 = 会被太阳拉回来', '绿了就松手：燃料用得越少，星星越多'],
    objectiveText: '逃出太阳系', winText: '它再也不会回来了。',
    bodies: ['venus', 'earth', 'mars'], launch: 'earth', fuel: 18, window: null, corrections: 0,
    preview: 'full', timeLimit: 12, objective: { type: 'escape' },
    hint: '沿蓝色箭头拖，线一变绿就松手',
    fact: { title: '先驱者 10 号', text: '1972 年发射，第一艘飞掠木星、并达到太阳系逃逸速度的探测器。它带着一块写给外星文明的镀金铝板，朝金牛座方向飞去。' },
  },
  {
    id: '1-2', chapter: 1, name: '偷速度', probe: '旅行者 1 号', year: 1977,
    brief: '燃料不够硬推了。但前面有一颗正在奔跑的巨行星。\n底部「出发日期」可以选第 0–400 天中的哪一天发射：日期一变，木星沿轨道的位置跟着变。\n选个好日子让路线从木星背后掠过——它会推你一把。',
    teach: ['底部「出发日期」：拖滑块或点两侧 ±天 按钮选哪天出发，行星会随日期沿轨道移动', '从行星背后掠过 = 借到速度；贴得越近，借得越多'],
    objectiveText: '借木星逃出太阳系', winText: '你没有多花一滴燃料，却快了这么多。',
    bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel: 10.2, window: [0, 400], corrections: 0,
    preview: 'full', timeLimit: 14, objective: { type: 'escape' }, hintZone: 'jupiter',
    hint: '先让路线穿进木星引力圈，再调底部「出发日期」让木星落到路线的背侧',
    fact: { title: '旅行者 1 号', text: '1979 年掠过木星，借它的引力大幅提速，此后一路飞出行星带。它是迄今飞得最远的人造物体，仍在向星际空间发送微弱信号。' },
  },
  {
    id: '1-3', chapter: 1, name: '窗口', probe: '旅行者 2 号', year: 1977,
    brief: '发射窗口只有 90 天（第 0–90 天）：底部「出发日期」可以直接选这 90 天里哪一天出发，木星会随日期沿轨道移动。\n这次默认方向顺手一甩，木星还没走到位置。你可以换出发日期，也可以把速度调小让探测器晚点到——两条路都为了让木星在到达时落到路线后方。',
    teach: ['底部「出发日期」：拖滑块或点 −1天 / +1天（也可按 [ / ]）选哪一天出发，行星位置随日期实时改变', '调速度 = 改路上飞多久；调出发日期 = 改哪天发射：两个都在调“到达时木星在哪里”', '顶部状态条实时报离木星引力圈差多远；预测线变绿就代表能借木星逃逸'],
    objectiveText: '在窗口内借木星逃逸', winText: '等对了日子，省下了几千吨燃料。',
    bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel: 10.2, window: [0, 90], corrections: 0,
    // the teaching promises "the status chip tells you how far you are from Jupiter's ring": the
    // hint zone is what gives the chip its target, keeps Jupiter in frame and marks its back side
    preview: 'full', timeLimit: 18, objective: { type: 'escape' }, phases: { jupiter: 210 }, hintZone: 'jupiter',
    hint: '调底部「出发日期」（可选第 0–90 天）让木星挪进路线，或把速度调小让它晚点到——预测线变绿再发射',
    fact: { title: '发射窗口', text: '行星时刻在动，去外行星的合适出发时机每隔一阵才出现一次。地球与木星的会合周期约 399 天：错过一次，就要再等一年多。' },
  },
  {
    // Deep-space line. The prediction only reaches a fixed distance ahead of the probe, so the
    // slingshot itself is unknown at launch; the game pauses when the target comes into view and
    // the mid-course burn is the tool. The mission team's pre-set launch is where the player starts.
    id: '2-1', chapter: 2, name: '远航', probe: '新视野号', year: 2006,
    brief: '飞向木星。它太远了：探测器飞近之前，测控算不出它引力圈里的路线，\n借力会不会成功还不知道。\n出发方案任务团队已经拟好——飞近木星时会自动暂停，到时候再修正。',
    teach: ['预测线只画到木星引力圈的边缘，颜色不代表成败', '飞近木星会自动暂停，此时才能算出穿圈后的路线', '按住探测器拖动 = 点火修正（消耗燃料）：让线贴着木星的背侧穿过'],
    objectiveText: '借木星逃出太阳系', winText: '在看不见的地方，你依然找对了路。',
    bodies: ['earth', 'mars', 'jupiter'], launch: 'earth', fuel: 12.0, window: null, corrections: 2,
    preset: { dv: 9.6, phi: 12.5 }, phases: { jupiter: 113.9 },
    preview: { ringOf: 'jupiter' }, timeLimit: 20, objective: { type: 'escape' }, hintZone: 'jupiter', watch: ['jupiter'],
    autoPause: { mode: 'range', au: 2.4, tip: '已能算出木星引力圈内的路线 · 按住探测器拖动 = 点火修正' },
    hint: '先出发。借力结果还看不清，飞近木星时会自动暂停，到时候再修正',
    fact: { title: '新视野号', text: '2007 年借木星引力加速，2015 年飞掠冥王星，2019 年又探访了柯伊伯带天体。它在发射时是速度最快的探测器。' },
  },
  {
    // Grand tour. The day is fixed and Saturn is placed where the Jupiter slingshot can deliver
    // the probe, so the double assist is a real (if narrow) band. The pre-set plan misses Saturn's
    // ring by a hair; a small burn before Jupiter closes the gap.
    id: '2-2', chapter: 2, name: '巡游', probe: '旅行者 2 号', year: '1979–1981',
    brief: '一次发射，连掠木星与土星。\n出发方案差了一点点：路线擦着土星引力圈的边缘过去。\n在到达木星之前点火修正，让土星也推你一把。',
    teach: ['一次借力可以把你送到下一颗行星', '木星身后那一段对发射极其敏感：鼠标挪一格，到土星就差出好几 AU', '飞行中按住探测器拖动 = 点火修正，预测线从新位置重新画起'],
    objectiveText: '连续借木星与土星逃逸', winText: '一次发射，两颗巨行星，一条告别之旅。',
    bodies: ['earth', 'mars', 'jupiter', 'saturn'], launch: 'earth', fuel: 12.0, window: null, corrections: 2,
    preset: { dv: 9.2, phi: 7.5 }, phases: { jupiter: 113.9, saturn: 175 },
    preview: 'full', timeLimit: 14, objective: { type: 'escape', require: ['jupiter', 'saturn'] },
    hintZone: 'jupiter', watch: ['jupiter', 'saturn'],
    hint: '看右上角：离土星引力圈只差一点点。微调出发，或飞行途中按住探测器修正',
    fact: { title: '旅行者 2 号', text: '唯一依次造访木星、土星、天王星和海王星的探测器。这种连掠路线约每 175 年才出现一次合适的机会。' },
  },
  {
    // Capture. A hand-made launch that passes close enough to Mars to be catchable is a needle (6 of
    // 10,878 launch cells clear the surface), so the plan is issued and locked: the level teaches the
    // one new skill, braking at periapsis. Phases are the +220 d solution rotated to a day-0 launch.
    id: '3-1', chapter: 3, name: '天问 · 刹车', probe: '天问一号', year: 2020,
    brief: '奔向火星。出发方案任务团队已经拟好：路线会贴着火星掠过。\n但这点速度差仍会让你飞掠而过——飞到近火点时反向点火，被它抓住。',
    teach: ['相对速度 = 你和火星的速度差；够小才能被捕获', '飞到近火点会自动暂停：朝红色制动箭头拖动 = 点火减速', '拖到预测线变成绕火星的一圈闭合轨道、变绿就够了'],
    objectiveText: '被火星捕获（不坠毁）', winText: '从今天起，它有了自己的行星。',
    bodies: ['venus', 'earth', 'mars'], launch: 'earth', fuel: 7.0, window: null, corrections: 2,
    preset: { dv: 3.5, phi: 50 }, lockAim: true,
    preview: 'full', timeLimit: 8, objective: { type: 'capture', target: 'mars' }, phases: { mars: 34.45, venus: 265.76 }, autoPause: { mode: 'periapsis', body: 'mars' },
    hint: '按方案出发。近火点暂停时，朝红色箭头拖到线变绿再松手',
    fact: { title: '天问一号', text: '2020 年 7 月发射，2021 年 2 月被火星捕获，同年 5 月释放祝融号火星车。一次任务完成环绕、着陆与巡视。' },
  },
  {
    id: '3-2', chapter: 3, name: '隼鸟 · 采样', probe: '隼鸟二号', year: 2014,
    brief: '一颗小行星在 1.4 AU 处等你（真实的龙宫在 1.0 AU，这里为了好玩挪远了）。\n底部「出发日期」可选第 0–400 天发射；要采到样品，你必须以低于 3 km/s 的相对速度温柔地掠过它。',
    // the chip shows the distance gap until the route reaches the ring, then the speed at arrival
    teach: ['慢一点的路线到达时相对速度更小', '底部「出发日期」：拖滑块或点 ±天 按钮选哪天发射，让小行星走到路线上；进入引力圈后顶部状态条报相对速度'],
    objectiveText: '以 ≤ 3 km/s 相对速度掠过小行星', winText: '样品到手。它来自四十六亿年前的碎片。',
    // the asteroid is level-local: on screen it is only ever 小行星 (the card is about Ryugu, really
    // at 1.0 AU; 1.4 here widens the window where a slow route meets it)
    bodies: ['earth', 'mars', 'itokawa'], launch: 'earth', fuel: 8.0, window: [0, 400], corrections: 0,
    custom: { itokawa: { name: '小行星', en: 'Asteroid', a: 1.40, r: 0.020, soi: 0.120, mu: 0.008, tint: '#b9b0a4', small: true } },
    phases: { itokawa: 115 },
    preview: 'full', timeLimit: 8, objective: { type: 'flyby', target: 'itokawa', maxDist: 0.12, maxRel: 3.0 / 4.740570 },
    hint: '速度别拖太大：路线远点刚好过小行星轨道，相对速度才够小',
    fact: { title: '隼鸟二号', text: '2014 年发射，2018 年抵达小行星龙宫，2020 年把采集的样品送回地球。龙宫被认为保留着太阳系早期物质。' },
  },
  // ---- chapter 4: Interstellar (a homage; the story beats are the film's, every number here is ours)
  {
    // A door beside Saturn. It does not move, so the launch day does not matter: what matters is
    // where the far end of the route crosses its orbit. Jupiter is where it is so that a flyby
    // behind it is the thrifty way out (measured: see evidence/solvability/4-1.json).
    id: '4-1', chapter: 4, name: '虫洞', probe: '永恒号', year: '近未来',
    brief: '土星旁边出现了一个虫洞。\n没有谁知道是谁放在那儿的——任务记录里只有两个字：他们。\n把永恒号送到虫洞口，穿过去。',
    teach: ['虫洞是一扇门：让预测线穿过虫洞口', '这一程要飞好几年，按 S 可以快进', '木星顺路：从它背后经过，既省一点燃料，又快上一倍'],
    objectiveText: '抵达虫洞口', winText: '门开了。另一头，是一个陌生的星系。',
    bodies: ['earth', 'jupiter', 'saturn', 'wormhole'], launch: 'earth', fuel: 12, window: null, corrections: 0,
    custom: { wormhole: { name: '虫洞', en: 'Wormhole', a: 9.30, r: 0.12, soi: 0.60, mu: 0, static: true, wormhole: true, tint: '#9fd8ff' } },
    phases: { wormhole: 180, jupiter: 114 },
    preview: 'full', timeLimit: 9, objective: { type: 'flyby', target: 'wormhole', maxDist: 0.60 }, watch: ['wormhole'],
    okStatus: '✓ 会抵达虫洞口', doneText: '穿过虫洞', zoneWord: '口',
    hint: '拖得足够远，让预测线穿过虫洞口；再微调方向',
    fact: { title: '虫洞', text: '虫洞是广义相对论方程的一个解：连接时空中两点的捷径。1935 年爱因斯坦和罗森就写出了它的数学形式，但要让它保持打开、让人穿过去，需要“负能量”这样的东西，至今没人找到。放在土星旁的那个虫洞，是电影《星际穿越》的想象。' },
  },
  {
    // Gargantua. The probe leaves the wormhole mouth 8 AU from the hole with only the speed it is
    // given, and everything it can afford is a dive: a probe that starts nearly at rest falls in for
    // free, so no route needs energy — what a route needs is to come back out. Miller's planet
    // skims the accretion disk, so the dive has to pass between the glowing disk and the planet;
    // the same ellipse then brings the probe back to the mouth it left. Slower launch = deeper
    // dive: too slow and it dies in the disk. The launch day only turns Miller's starting point.
    id: '4-2', chapter: 4, name: '米勒的星球', probe: '永恒号', year: '近未来',
    brief: '虫洞的另一头：一个巨大的黑洞——卡冈图雅，和三颗也许能住人的行星。\n米勒的星球贴着黑洞转，那里传回的数据最有希望。\n底部「出发日期」（第 0–48 天可选）决定你出发那天米勒的星球在哪里；永恒号从虫洞口飘出，俯冲擦过它再爬回来。',
    teach: ['黑洞是最强的“方向盘”，但它不会动：只能让你的路线拐弯', '发亮的吸积盘是上百万度的等离子体，碰到就没了；中间的黑影是事件视界', '出发速度越慢，俯冲得越深；轨道会自己把你带回虫洞口', '底部「出发日期」：拖滑块或点 −1天 / +1天 按钮微调（窗口窄别猛拉），让米勒的星球在到达时走到你擦过的地方'],
    objectiveText: '掠过米勒的星球，再回到虫洞口', winText: '你回来了。船上的钟走得慢了一些——在黑洞旁边，这是真的。',
    star: GARGANTUA, bodies: ['wormhole', 'miller', 'mann', 'edmunds'], launch: 'wormhole', fuel: 12, window: [0, 48], corrections: 0,
    custom: GARGANTUA_BODIES, phases: GARGANTUA_PHASES,
    preview: 'full', timeLimit: 5, zoneWord: '附近',
    objective: { type: 'sequence', steps: [{ type: 'flyby', target: 'miller', maxDist: 0.15 }, { type: 'return', target: 'wormhole', maxRel: 12 }] },
    watch: ['miller'], okStatus: '✓ 会擦过米勒的星球并回到虫洞口',
    hint: '先让预测线贴着吸积盘的外缘拐弯（别碰到发亮的部分），再拖时间条，直到米勒的星球落到拐弯处',
    fact: { title: '黑洞与时间', text: '黑洞是引力强到连光都逃不出的地方，它的边界叫事件视界。离大质量天体越近，钟走得越慢——这是广义相对论的结论，GPS 卫星每天都在为此校正；2019 年，事件视界望远镜拍到了第一张黑洞照片。电影《星际穿越》里的“卡冈图雅”由物理学家基普·索恩参与、按广义相对论计算形象，特效团队还为此发表了一篇科学论文。电影里“一小时等于七年”需要一个转得极快的黑洞；游戏里的这一个温和得多，钟慢的幅度也是放大演绎的。' },
  },
  {
    // Same system, the far planet. A dive that falls in for free can meet Edmunds' orbit on the way
    // down, which would make "the hole throws you there" false — so the wormhole spits the probe
    // one way (aimDir) and the day is fixed: the only knob is how deep to dive, and the planet is
    // placed where only a probe that has swung round the hole reaches it (measured: for every
    // speed 6.4–7.6 km/s along that line a swung route arrives, no direct one does).
    id: '4-3', chapter: 4, name: '埃德蒙兹的星球', probe: '永恒号', year: '近未来',
    brief: '米勒的星球离黑洞太近，不是家。最后一站：埃德蒙兹的星球。\n它就在前方不远处——可探测器的出发方向被虫洞口定死了，这样飞只会绕开它。\n你能选的只有速度：越慢，俯冲得越深，卡冈图雅把你拐得越狠。',
    teach: ['虫洞口把方向定死了，只能拖速度：越慢 = 俯冲越深 = 被拐得越狠', '拐得太狠，会扎进吸积盘、或者甩过头；拐得不够，就够不到埃德蒙兹的星球', '擦过卡冈图雅时会慢镜头，并报出拐了多少度'],
    objectiveText: '借卡冈图雅转向，抵达埃德蒙兹的星球', winText: '甩过了卡冈图雅。前面，是一颗新的家园。',
    star: GARGANTUA, bodies: ['wormhole', 'miller', 'mann', 'edmunds'], launch: 'wormhole', fuel: 14, window: null, corrections: 0,
    custom: Object.assign({}, GARGANTUA_BODIES, { wormhole: Object.assign({}, GARGANTUA_BODIES.wormhole, { guide: '出洞方向' }) }),
    phases: GARGANTUA_PHASES, aimDir: -25,
    preview: 'full', timeLimit: 4, zoneWord: '附近',
    // stop: the arrival is the end of the footage. Declared half an AU out, the probe used to fly on
    // into the planet it had just reached, and the verdict turned into a crash
    objective: { type: 'flyby', target: 'edmunds', maxDist: 0.50, stop: true }, watch: ['edmunds'],
    okStatus: '✓ 会抵达埃德蒙兹的星球', doneText: '抵达埃德蒙兹的星球',
    hint: '沿定好的方向拖：慢一点拐得多，快一点拐得少——让擦过卡冈图雅之后甩出去的那一段，穿过埃德蒙兹的星球的虚线圈',
    fact: { title: '弹弓与牛顿第三定律', text: '不动的天体只能让探测器转弯，不能让它变快；想白捡速度，得借一颗正在运动的行星。电影《星际穿越》的结尾，库珀和 TARS 与飞船分离，让剩下的部分获得反冲、逃出黑洞的引力——那是牛顿第三定律：你想带走什么，就得留下点什么。' },
  },
  {
    id: 'S-1', chapter: 0, name: '沙盒', probe: '自由号', year: 2026, sandbox: true,
    brief: '没有目标，只有整个太阳系。所有行星都有引力，燃料充足，随时可以修正。',
    teach: ['所有行星都可借力', '无限次修正', '底部「出发日期」拖滑块或点 ±天 按钮选第 0–400 天发射，行星初始位置随之改变'],
    objectiveText: '自由探索', winText: '它出发了。下一站去哪儿，由你决定。',
    bodies: ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'],
    launch: 'earth', fuel: 40, window: [0, 400], corrections: 99, preview: 'full', timeLimit: 40,
    objective: { type: 'escape' }, hint: '随便玩：用底部「出发日期」换行星位置，试试从每颗行星背后掠过。',
    fact: null,
  },
];

/* Star thresholds and reference solutions live in calibration.json; the solver writes that file. */
let calibration = {};
try { calibration = require('./calibration.json'); } catch (e) { calibration = {}; }

const { RELAY_LEVELS } = require('./relayLevels');
const { CHINA_LEVELS } = require('./chinaLevels');
const LEVELS = RELAY_LEVELS.concat(CHINA_LEVELS, CLASSIC_LEVELS);

function byId(id) { return LEVELS.find(l => l.id === id); }
/* Progression tracks: main campaign (relay G01-G05 -> classic 1-1..4-3) stays linear as before;
 * the China track (Z01-Z03) unlocks and advances inside itself. Z01 is open from the first launch. */
function trackKey(l) { return l.track === 'china' ? 'china' : l.sandbox ? 'sandbox' : 'main'; }
function trackLevels(l) { return LEVELS.filter(x => !x.sandbox && trackKey(x) === trackKey(l)); }
function prevInTrack(l) { const a = trackLevels(l); return a[a.indexOf(l) - 1] || null; }
function nextInTrack(l) { const a = trackLevels(l); return a[a.indexOf(l) + 1] || null; }
function levelUnlocked(l, save) {
  const p = (save && save.progress) || {};
  if (!l) return false;
  if (l.sandbox) return !!(p['1-2'] && p['1-2'].stars > 0);
  if (trackKey(l) === 'china') { const prev = prevInTrack(l); return !prev || !!(p[prev.id] && p[prev.id].stars > 0); }
  const prev = prevInTrack(l);
  if (!prev) return true;
  if (p[prev.id] && p[prev.id].stars > 0) return true;
  return l.id === '1-1' && Object.keys(p).some(id => /^[1-4]-\d/.test(id));
}
function starsFor(level) { return calibration[level.id] || null; }
function threeStarBar(cal) { return cal ? (cal.three != null ? cal.three : cal.par + 0.05) : Infinity; }
/* Stars for a successful flight: one for succeeding, two for no more fuel than the median success,
 * three for inside its cheapest quarter. Fuel is judged exactly as the result card prints it (one
 * decimal): a drag cannot aim at the second decimal, and "used 15.6, bar 15.60" must be two stars. */
function starsForFuel(level, fuelUsed) {
  const cal = starsFor(level);
  if (!cal) return 3;
  const shown = Number(fuelUsed.toFixed(1));
  return shown <= threeStarBar(cal) ? 3 : shown <= cal.two ? 2 : 1;
}

module.exports = { LEVELS, byId, starsFor, starsForFuel, threeStarBar, calibration, trackKey, trackLevels, prevInTrack, nextInTrack, levelUnlocked };
