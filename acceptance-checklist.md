# Acceptance Checklist: 逃逸太阳系 · Gravity Sling（网页游戏本体）

> 产出路径: deliverables/2026-12-07__逃逸太阳系__网页游戏/index.html（单文件，约 347 KB；同目录含源码、工具、证据） ｜ 验收人: ZCode（GLM）— 无头 Chrome 真实鼠标键盘实测 + node:test + 求解器度量 + 截图逐张目检 + 两个独立评审代理（本体） ｜ 日期: 2026-12-18（本体）；2026-12-21 第四章，2026-12-27 收尾复核；2026-12-27 第一章「借力远航」
> 来源: inbox/idea-261207-01__逃逸太阳系游戏本体.md（设计文档 design.md 即 proposal）；第一章：inbox/idea-261227-01__借力远航首章五关.md（设计 = 《借力远航》开发交接版 1.0，快照在 inputs/Gravity-Sling-Design-1.0/） ｜ 执行: ZCode (GLM)
> 复现命令（项目目录内，Node ≥ 22）: `npm test` → `npm run build` → `npm run e2e`。证据: `evidence/unit-tests.txt`（89 项单元测试）；`evidence/e2e-report-run1.txt` 与 `evidence/e2e-report-run2.txt`（同一构建连跑两遍，40 个场景、5 种视口）；截图 `evidence/e2e/`（119 张；旧运行留下的截图移在同目录 `_stale/`，未删除）；第一章：`evidence/relay-vectors.txt`（337 组参考数据）、`evidence/relay-classic-hashes.txt`（经典关轨迹哈希不变）；内核探针 `evidence/probes/`；求解器与容错度 `evidence/solvability/`。

| # | 验收标准 (EARS) | 结果 | 证据（路径 / 命令输出 / 截图路径） |
|---|---|---|---|
| 1 | WHEN 用户在断网状态双击 `index.html`，THE SYSTEM SHALL 渲染标题页与实况演示（回放 1-2 的典型解，结局为成功逃逸），且无页面异常、无控制台错误 | ✅ | E2E ①；`e2e/01-title.png`；两遍报告「页面异常: 0 / 控制台: 0」 |
| 2 | WHEN 新存档的用户在标题页点「开始」，THE SYSTEM SHALL 进入首个未通关任务（现在是第一章 G01）的简报；点「开始规划」先看到中继线的广角，再聚焦木星进入规划；规划页不显示时间条，有调方向、发射、重置 | ✅ | E2E ②；`02-brief-G01.png`、`02d-plan-G01-wide.png`、`03-plan-G01.png`。经典 1-1 从星图或地址进入的入口不变：E2E ②c（只断言、不截图；经典简报与瞄准画面见 `13-brief-1-2.png`、`04-aim-1-1-weak.png`） |
| 2b | WHEN 用户按住回车/空格不放，THE SYSTEM SHALL 只响应第一次按键，不连跳「开始 → 简报 → 发射」 | ✅ | E2E ①b（重复按键事件断言） |
| 3 | WHEN 用户拖动地球，THE SYSTEM SHALL 实时重算预测线，并用颜色、线型和顶部文字给出结论（轻推 = 黄虚线「会被太阳拉回来」；满速逆行 = 红虚线 + 叉「会被太阳烤化」；足够 = 绿实线「逃逸路线」） | ✅ | E2E ③⑤；`04-aim-1-1-weak.png`、`05-aim-1-1-sun.png`、`08-aim-1-1-ok.png` |
| 4 | WHEN 用户发射，THE SYSTEM SHALL 回放与预测线相同的一条轨迹；浏览器内的轨迹哈希与 Node 用同一方案复算的结果逐位相同 | ✅ | E2E ④⑤⑧⑨⑩⑪⑫⑬⑬b⑭⑮b 的哈希断言（浏览器 === Node） |
| 5 | WHEN 任务失败，THE SYSTEM SHALL 在结算页给出一句诊断标题和至多两条可执行的下一步（由本次飞行的实测数据生成） | ✅ | E2E ④（`07-result-1-1-fail.png`）、⑬b（`41-result-3-1-weak.png`）、⑬d（`41-result-3-1-over.png`）；`npm test` 中 3 条诊断用例；`probes/diag.txt` |
| 5b | WHEN 3-1 的刹车过头、刹一半或方向不对，THE SYSTEM SHALL 把原因说在点火上，而不是让玩家去动被锁定的出发方案；WHEN 飞掠时被行星拖慢后跌进太阳，THE SYSTEM SHALL 说是被行星拖的，而不是「出发太慢」 | ✅ | E2E ⑬d；`npm test`「in the braking level a failed burn is diagnosed as a burn…」「failure diagnosis…」；`probes/diag.txt` |
| 6 | WHEN 任务成功，THE SYSTEM SHALL 按用油评定星级，记录进度与每关最佳 Δv，解锁下一关与科普卡 | ✅ | E2E ⑤⑥；`10-result-1-1-ok.png`、`11-map.png`、`12-cards.png` |
| 6b | WHEN 用户失败一关后刷新页面再通关，THE SYSTEM SHALL 显示真实的最佳 Δv（不得是 0.0） | ✅ | E2E ⑮b（失败 → 刷新 → 成功，星图显示「最佳 Δv 12.6」）；`npm test`「a save that went through a reload never turns a failed mission into a best fuel of 0」 |
| 7 | 对每个任务关，WHEN 用油不超过 ★★★ / ★★ 门槛，THE SYSTEM SHALL 给出对应星级；用油按结算卡显示的一位小数判定；门槛满足 Par ≤ ★★★ ≤ ★★ ≤ 燃料预算，参考解得三星 | ✅ | `npm test`「star thresholds are sane…」×7、「stars are judged exactly as the result card prints the fuel」；`src/game/calibration.json` |
| 8 | WHEN 关卡有出发窗口且用户拖动时间条，THE SYSTEM SHALL 让行星沿轨道移动（画面上的地球与发射位重合；拖动时间条木星随之移动），路线随之重算 | ✅ | E2E ⑦⑨⑫；`14-aim-1-2-day0.png`、`20-aim-1-3.png`、`28-aim-3-2.png`；`probes/aimtime.txt` |
| 8b | WHEN 预测线会进入某颗行星的引力圈（且不在雾界内），THE SYSTEM SHALL 把这颗行星画在探测器到达时它所在的位置，并在原位留下标记；画出的位置到路线的距离等于引擎报告的最近距离；不相交的行星画在出发时刻的位置；雾界内不滑动 | ✅ | E2E ⑦（1-2：第 0 天不相遇则画在出发位，到参考日相遇则对齐）、⑨（1-3）、⑫（3-2）、⑩（2-1 出发前不滑动，检查点展开后对齐）、⑪（2-2 木星与土星都对齐）、⑬（3-1 火星）；`15-aim-1-2-later.png`、`24-flight-2-1-reveal.png`、`36-aim-3-1.png` |
| 9 | WHEN 用户用鼠标点击时间条后按方向键，THE SYSTEM SHALL 调整瞄准方向而不是改动日期；用键盘把焦点移到时间条时，方向键调日期、回车发射 | ✅ | E2E ⑦（焦点与方向键断言）；`probes/slider.txt` |
| 10 | WHEN 用户在 2-1 规划或出发，THE SYSTEM SHALL 只把预测线画到木星引力圈边缘且不透露成败；飞近木星时自动暂停并展开完整预测 | ✅ | E2E ⑩；`23-aim-2-1.png`、`24-flight-2-1-reveal.png` |
| 11 | WHEN 用户在飞行中按住探测器拖动，THE SYSTEM SHALL 画出从探测器指向手指的点火箭头，实时显示「点火 x km/s · ✓ / ✗」，松手执行；拖回原点、松开事件丢失或被系统打断即取消，不耗燃料，并保持拖之前的暂停状态 | ✅ | E2E ⑩⑪⑬⑬c；`25-flight-2-1-burn-drag.png`、`32-flight-2-2-corr-drag.png`、`38-flight-3-1-brake-drag.png` |
| 11b | WHEN 拖拽进行中画面切换（按 R、Esc、✕ 重试），THE SYSTEM SHALL 丢弃这次拖拽：不残留点火、不抛异常；WHEN 用户按空格从暂停继续，THE SYSTEM SHALL 收起暂停时的预测线 | ✅ | E2E ⑬c（四类打断 + 页面异常 0） |
| 12 | WHEN 关卡带有任务团队拟定的出发方案（2-1 / 2-2 / 3-1），THE SYSTEM SHALL 载入该方案；3-1 的方案锁定，真实拖拽、方向键都改不动，且不显示「重置瞄准」 | ✅ | E2E ⑬；`36-aim-3-1.png`、`36-aim-3-1-locked.png`；`npm test`「pre-set levels (2-1, 2-2)…」「3-1 is about the brake alone…」 |
| 13 | WHEN 3-1 的探测器到达近火点，THE SYSTEM SHALL 自动暂停并画出制动箭头；用户沿箭头拖约 1.2 km/s 即被火星捕获，且不坠毁、保持闭合轨道 | ✅ | E2E ⑬（照箭头拖 1.2 km/s → 任务成功）；`37-flight-3-1-periapsis.png`、`39-flight-3-1-orbiting.png`、`41-result-3-1.png`；`probes/brakeband.txt`（沿箭头 0.80–1.75 km/s 捕获，偏 45° 仍可；0.5–0.75 与 1.8 起坠毁） |
| 13b | WHEN 刹车后的卫星轨道在离场画面里触到行星表面，THE SYSTEM SHALL 判为坠毁而不是「捕获成功（不坠毁）」；预测线在松手前就显示这一点 | ✅ | E2E ⑬d；`npm test`「3-1 is about the brake alone…」（1.80 / 1.85 → crash，且只有一个判定事件） |
| 14 | WHEN 用户在 2-2 修正后飞行，THE SYSTEM SHALL 依次飞掠木星与土星并逃逸，结算列出两颗行星的贡献 | ✅ | E2E ⑪（借力「木星 +10.3 · 土星 +0.3」）；`33-flight-2-2-jupiter.png`、`34-flight-2-2-saturn.png`、`35-result-2-2.png` |
| 14b | WHEN 飞掠从行星背后经过并获得轨道能量，THE SYSTEM SHALL 把它记为一次借力；2-2 不得把真实的土星借力判成「没借到」 | ✅ | `probes/assist.txt`（2-2 检查点 468 个点火：真实双星借力 96 个，旧账本只认 53 个）；`npm test`「an assist is the energy a planet gave…」；修正容错度由 9.8% 升到 19.3% |
| 15 | WHEN 用户在 3-2 以 ≤ 3 km/s 的相对速度进入采样距离，THE SYSTEM SHALL 判定采样成功，并发出采样完成事件供界面提示 | ✅ | E2E ⑫；`28-aim-3-2.png`、`29-flight-3-2-a.png`、`30-result-3-2.png`；`npm test`（采样完成事件带 `event` 标签） |
| 16 | WHEN 用户进入沙盒，THE SYSTEM SHALL 载入全部行星、不限次修正、不弹简报，可自由飞行并结算；结算文字不得是内部代号 | ✅ | E2E ⑭；`42-aim-sandbox.png`、`45-result-sandbox.png` |
| 17 | WHEN 页面刷新，THE SYSTEM SHALL 保留进度；设置开关写入存档；存档码可导出，清除进度需二次确认（且确认会过期），导入后恢复且刷新仍在；无效或残缺的存档码被拒绝或补齐，不弄坏游戏；系统「减少动态效果」只给新存档做默认，不覆盖玩家自己的开关 | ✅ | E2E ⑮、⑮b；`46-settings.png`、`47-settings-wiped.png`；`npm test`「save code round-trips…」「a broken save code is put into shape or rejected…」 |
| 18 | WHEN 用户在星图按 Esc，THE SYSTEM SHALL 回到标题页；星图显示每关星级与最佳 Δv | ✅ | E2E ⑥；`11-map.png` |
| 19 | WHEN 视口为手机横屏 844×390，THE SYSTEM SHALL 让地球在屏内、发射按钮可达、读数卡与按钮不重叠，并能完成瞄准 → 发射 → 结算，结算卡不用滚动即可看到按钮；设置里的提示条在卡片之上 | ✅ | E2E ⑰⑱；`M1-aim-mobile.png`、`M2-flight-mobile.png`、`M3-result-mobile.png`、`M4-settings-toast-mobile.png` |
| 19b | WHEN 视口为平板竖屏 820×1180、小窗口 800×600、手机竖屏 390×844，THE SYSTEM SHALL 让读数卡在页脚之上、不压顶部状态条，时间条与发射按钮都在屏内 | ✅ | E2E T1、T2、T3；`T1-aim-1-2-820x1180.png`、`T2-aim-1-2-800x600.png`、`T3-aim-1-2-390x844.png` |
| 20 | 【度量】WHEN 用户拖拽瞄准，THE SYSTEM SHALL 及时重算预测线：空闲机器上各关中位 1–24 ms（1-1 约 1、3-1 约 4、1-2 约 9、沙盒 12–14、2-2 17–24），最坏一关 2-2 的 p95 56–58 ms，沙盒 p95 65–69 ms、单次最坏约 106 ms。**2-2 最重：拖动时约 5% 的重算超过 3 帧，会有可感知的卡顿**；更慢的机器上会更明显 | ✅ 记录 | E2E ⑯（两遍报告的手感行；跑测试时机器空闲） |
| 20b | WHEN 飞行进行中，THE SYSTEM SHALL 让任务时钟可读：第 2–44 天显示「N 天」，此后「N 个月」「N 年」，不出现「0 个月」 | ✅ | E2E ④（时钟表断言） |
| 21 | 对每个任务关，THE SYSTEM SHALL 有求解器给出的参考解与典型解，参考解在测试中复现成功、不被诊断成失败、在时限内 | ✅ | `npm test`「the shipped reference solution succeeds…」×7；`evidence/solvability/<关>.json`、`<关>_fixed_t0.png`、`<关>_any_t0.png` |
| 22 | 【度量】在检查点处 72 个方向 × 30 档力度的全部点火组合中，能完成任务的比例：2-1 30.3%（50/72 个方向有解）、2-2 19.3%（40/72）、3-1 7.7%（26/72） | ✅ 记录 | `node tools/corrections.mjs`；`evidence/solvability/corrections-summary.json`、`2-1_corrections.png`、`2-2_corrections.png`、`3-1_corrections.png` |
| 23 | 【度量】发射空间可解率（求解器网格扫描，发射角窗口内）：1-1 25.1%、1-2 7.7%、1-3 2.8%、2-1 4.7%、2-2 0.43%、3-1 0%、3-2 12.3%（任选出发日） | ✅ 记录 | `evidence/solvability/<关>.json` 的 `reachable`；`design.md` 第 5 节 |
| 24 | 物理内核 THE SYSTEM SHALL 通过黄金测试（霍曼转移、弹性碰撞弹弓、开普勒周期）、确定性与燃料测试；内核路径不使用跨引擎结果不同的数学函数；时限在时限值生效；坏方案在入口被判无效（不产生 NaN 轨迹、不静默丢弃点火、不抛异常） | ✅ | `npm test`（`evidence/unit-tests.txt`）；`tests/physics.test.js`、`tests/levels.test.js`；`probes/robust.txt` |
| 25 | 真人试玩：首次成功中位数 ≤ 5 分钟、无说明书通过 ≥ 4/5、失败后「想再来一次」≥ 4/5（v5.1 的产品目标） | ❌ 未验证 | 没有真人试玩。以求解器可解率、修正容错度、端到端实测逼近，但不能替代 |
| 26 | Safari / Firefox、真机触屏、声音听感 | ❌ 未验证 | 只在无头 Chrome（桌面 1280×720、手机横屏 844×390、平板竖屏 820×1180、小窗口 800×600、手机竖屏 390×844）实测；触屏「系统打断」只用合成事件验证；声音无法在无头环境试听 |
| 27 | WHEN 4-1 的预测线穿过虫洞口，THE SYSTEM SHALL 把虫洞当作一扇门（没有碰撞表面），到达即判定成功并结束回放 | ✅ | E2E ⑭a；`48-brief-4-1.png`、`49-aim-4-1.png`、`50-flight-4-1-a.png`、`50-flight-4-1-b.png`、`51-result-4-1.png`；`npm test`「a wormhole mouth stands still and has no surface…」 |
| 28 | WHEN 探测器进入卡冈图雅的吸积盘，THE SYSTEM SHALL 判为坠毁，并在结算里说明是吸积盘（不是事件视界、不是行星），下一步建议可执行 | ✅ | E2E ⑭c；`59-flight-4-2-disk.png`、`60-result-4-2-disk.png`；`npm test`「the disk is where a probe dies…」 |
| 29 | WHEN 探测器擦过卡冈图雅，THE SYSTEM SHALL 在 HUD 上并排显示船上时间与地球时间（船上时间不快于地球时间），并在结算里报出转向角与最近距离 | ✅ | E2E ⑭b（双时钟、转向角）；`55-flight-4-2-miller.png`、`56-flight-4-2-hole.png`、`57-flight-4-2-return.png`、`58-result-4-2.png`；`npm test`「the clock on the probe runs slow near the hole…」 |
| 30 | WHEN 4-3 的出发方向被虫洞口定死，THE SYSTEM SHALL 只让速度成为旋钮：左右方向键不改方向、不显示出发时间条，提示明说「方向已定，拖的是速度」 | ✅ | E2E ⑭d、⑰b；`61-aim-4-3-disk.png`、`62-aim-4-3.png`、`63-flight-4-3-hole.png`、`64-flight-4-3-arrive.png`、`65-result-4-3.png`、`M5-aim-4-3-mobile.png` |
| 31 | WHEN 星图有六个章节（第一章 + 经典四章 + 自由飞行）且视口为 1280×720，THE SYSTEM SHALL 让关卡列表在卡片内滚动，「科普卡」与「设置」按钮保持可见可点 | ✅ | E2E ⑥、⑮、⑮b、⑭a；`11-map.png`、`R6-map-feats.png` |
| 31b | WHEN 十五张科普卡（经典十张 + 第一章五张）全部解锁且视口为 1280×720，THE SYSTEM SHALL 让卡片列表在对话框内滚动，「完成」按钮与关闭按钮不出视口，对话框可正常关闭 | ✅ | E2E ⑭e（按通关后的存档预置：15 张、0 张未解锁、列表可滚、按钮在视口内）；`66-cards-all.png` |

| 32 | 对交接版的 337 组 (θ, D, k)，WHEN 用同一组参数调用引擎，THE SYSTEM SHALL 给出相同的成败、结果类别，数值在容差内 | ✅ | `node tools/verify-vectors.mjs`：337/337（最大偏差：日心速率 1.0×10⁻⁶ km/s、近点距离 6×10⁻⁸ AU、越中继线与撞面时刻 5×10⁻⁸ 年、越 60 AU 时刻 2.6×10⁻⁶ 年；方案的速度换算常数 4.740470 与游戏常数 4.740570 相差 2×10⁻⁵，工具按比例折算）；`evidence/relay-vectors.txt`、`evidence/relay-vectors.json` |
| 32b | 对每个旧关卡与沙盒，WHEN 用参考解复算，THE SYSTEM SHALL 给出与新章加入前逐位相同的轨迹哈希 | ✅ | `evidence/relay-classic-hashes.txt`（git 提交里的旧 src 与现在的 src 各算一遍：21/21 哈希、样本数、结局逐位相同）；`npm test`「a relay level is routed to the relay kernel, a classic one is not」 |
| 33 | WHEN 用户拖动方向柄并松手，THE SYSTEM SHALL 落到最近的档位；「− / ＋」或方向键一次一档；拖得更远不改变推力 | ✅ | E2E ㉑（拖到 −19.3° → −19°；← 一次一档到 −20°；读数卡只写「首推（定值）1.99 km/s」）、㉒（点 − 三十次 → −10°）；`npm test`「the handle falls onto detents」；`R1-plan-G01-m20.png` |
| 34 | WHEN 用户点「↺ 重置方向」或按 R，THE SYSTEM SHALL 回到建议的方向和出发日（触屏没有 R 键，所以按钮留在首屏） | ✅ | E2E ㉑（R）、㉓（按钮：第 4 天 → 第 0 天、+20°）；`03-plan-G01.png`（首屏有「↺ 重置方向」） |
| 35 | WHEN 预测线不进入木星相遇区，THE SYSTEM SHALL 画到离木星最近的点并标出差了多少 AU；线尾不显示成败、最优角度或星级 | ✅ | E2E ②（规划页文字无 ★ / 最优 / 成败；`relay.preview` 只带近点距离与是否进区）；`npm test`「a prediction stops at the closest point…」（18 组：末样本就是最近点，且与实飞的近点逐位相同；进区与否与「差 x AU」的算法）。说明：本章所有档位都会进相遇区，「差 x AU」的标注只在单元测试里覆盖，没有截图 |
| 36 | WHEN 本次关卡已有一次实飞，THE SYSTEM SHALL 用一条细虚线配文字画出上次航迹（标出它从行星哪一侧经过）；首次飞行前不画；换出发日时两条线对齐到各自飞掠时刻的木星 | ✅ | E2E ㉒（首次 `last === false`，失败后 `last === true`）、㉓（换到第 12 天虚线仍在）；`R2-plan-G01-last.png`、`R3-plan-G03-d12-last.png`（「上次从前方经过」） |
| 37 | WHEN 用户点画面空白处，THE SYSTEM SHALL 不发射 | ✅ | E2E ㉑（点空白后仍在规划） |
| 38 | WHEN 探测器离开木星相遇区，THE SYSTEM SHALL 先报「没有点火」与日心速率变化（结算里另有「轨道能量变化」，写明它才是借力的依据）；在此之前不宣布借力成败，也不弹提示 | ✅ | E2E ㉔（出区面板 +2.51 km/s / 没有点火）、㉕；`R4-decision-G04.png`；`npm test`「every failure names one reason…」（结算里「轨道能量变化」一行） |
| 39 | WHEN 失败，THE SYSTEM SHALL 按对照表给一句主因（撞上 / 从前方经过且失能 / 借到了力还差 x AU / 土星取景区外），其中「从前方经过且失能」只在几何与速率变化都吻合时用 | ✅ | E2E ㉒（+20°：「木星从身后追上来，你反而慢了。试试从另一侧经过。」）；`npm test`「every failure names one reason, and says where to try again」（九种结局逐条，含差值不显示成 0.00）；`R2-result-G01-front.png` |
| 40 | WHEN 连续两次同类失败，THE SYSTEM SHALL 显示一条可关闭的提示，且不改动任何参数 | ✅ | E2E ㉒（`failN === 2` 才出现；关闭后方向仍是 20°）；`R2-plan-G01-hint.png`；`npm test`「the hint comes after two of a kind…」 |
| 41 | WHEN G04 / G05 的探测器离开木星相遇区，THE SYSTEM SHALL 暂停一次，先结清木星借力，再提供「减速 / 不点火 / 加速」与格数、土星预览和「继续」（点「继续」才耗燃料），另给「回到发射前」；没有倒计时 | ✅ | E2E ㉔㉕、⑰c（九个档位；逐档预览含「会撞上土星」；「继续」后飞行与 Node 逐位一致；「回到发射前」回到方向柄）、㉔（连按快进三次仍停在出区）；`R4-decision-G04.png`、`R4-decision-G04-pick.png`、`R4-back-to-launch.png`、`R5-decision-G05.png` |
| 42 | WHEN 用户快进、暂停或放弃，THE SYSTEM SHALL 不跳过碰撞、最近点、出区与待决策的选择；空格暂停 / 继续；结果、燃料与壮举和不快进时一致；连续点击不重复结算 | ✅ | E2E ㉑（空格暂停 / 继续）、㉔（快进三次停在出区）、㉕（快进八次到结局，结局与 Node 一致）；`npm test`（撞击点落在命中半径上、事件时刻精确） |
| 43 | WHEN G04 的最近点落在取景区（含边界）并安全飞离，THE SYSTEM SHALL 给出「土星来信」：任务名、拍摄距离、航迹缩略图（明信片），壮举「土星来信」；没拍到时平等提供「下一关」和「回去拍一张」（不重放木星段） | ✅ | E2E ㉔（加速 2 格 → 0.051 AU → 明信片 440×220、两项壮举、四个按钮都在 1280×720 视口内；「回去拍一张」直接回到选择）；`R4-result-G04.png`；`npm test`「the photo band is inclusive」 |
| 44 | WHEN G05 依次从木星、土星获得能量，且越过 60 AU 后仍在往外飞、能量为正并保持 30 天，THE SYSTEM SHALL 判「逃出太阳系」并记「双星接力」；没有中途点火再记「一发远航」；终关能靠修正过关，也能不修正过关 | ✅ | E2E ㉕（−17°、减速 2 格：31.66 年判逃逸，越过 60 AU 在 31.57 年）；`R5-result-G05.png`；`npm test`「an escape needs the work of both planets, and must hold for 30 days…」（前方经过的土星不算；−17.5° 不点火 → escape + solo） |
| 45 | WHEN 通关，THE SYSTEM SHALL 记录个人最佳方案（修正燃料最少，并列取任务时间短者）；新照片花费多于历史最佳时，照片与最省方案分别保存；规划页与星图能看到最佳 | ✅ | E2E ㉒（−10° 成为最佳）、㉔（+3 格的照片不替换 +2 格的记录）、㉖（规划页「个人最佳 −20° · 不点火」，星图「已完成 · 最佳 −20° · 不点火」）；`npm test`「the better plan is the one with less correction fuel…」 |
| 46 | WHEN 存档是旧版（没有第一章的段落），THE SYSTEM SHALL 原样读入并保留原有进度；规则版本不同时保留壮举、丢掉方案并提示一次；WHEN 存档读不出来，THE SYSTEM SHALL 另存备份并提示，本次照常游玩；存档码往返带上第一章记录 | ✅ | E2E ㉖（旧存档 1-1 ★3 / 1-2 ★2 原样；坏存档：提示「存档读不出来：原文已另存备份」，`gravity-sling.save.broken` 留有原文，从新存档开始）、⑮（存档码导出 / 导入 / 刷新）；`npm test`「records: achievements, personal best and photo…」「records: a save from other chapter rules…」；`R6-map-old-save.png`、`R6-broken-save.png` |
| 47 | WHEN 用户打开星图，THE SYSTEM SHALL 把新章排在第一、经典关与沙盒都在、旧存档的解锁进度不变；星星只在经典十里计，另计壮举 | ✅ | E2E ㉖（六个章节标题、16 关；老存档解锁 G01、1-1、1-2、1-3；「已获 ★ 5 / 30 · 壮举」）、⑭a（新存档 4-1 仍锁）、⑥、⑭e（15 张卡）；`R6-map-feats.png`、`11-map.png`、`66-cards-all.png` |
| 48 | WHEN 视口为手机横屏 844×390，THE SYSTEM SHALL 让方向柄在屏内、发射键可达；点火面板在左、「继续」不用滚动，土星随动视角在右；G04 结算的四个按钮都在屏内 | ✅ | E2E ⑰c；`M6-plan-G04-mobile.png`、`M7-decision-G04-mobile.png`、`M8-flight-G04-mobile.png`、`M9-result-G04-mobile.png` |
| 49 | 真人试玩（交接版：五人五分钟，盯「能上手 / 会迁移 / 想再试」） | ❌ 未试玩 | 没有真人试玩数据。第一章各关能成功的档位来自逐档扫描（`design.md` 14.2），自动通关与截图目检不能替代 |
| 50 | 真机触屏拖动方向柄、Safari / Firefox、第一章的声音听感 | ❌ 未验证 | 触屏只用无头 Chrome 的鼠标事件验证（⑰c 是 844×390 视口，不是真机）；其余同第 26 行 |

## 质量门记录

- [x] visual-judge 质检：不适用——网页游戏，非文档 / PPT / 表格类。替代做法：对端到端测试产出的 67 张截图逐张目检（含手机、平板、竖屏各视口），并对标签密集区域放大检查。
- [x] 执行者自查（评审前）发现并修复，均有回归用例：3-1 制动箭头方向错 107°；瞄准视图行星停在过期时刻；3-2 失败卡片显示内部 id；「任务超时」没有下一步建议；星图按 Esc 闯进下一关；标题页演示用错方案；沙盒读数圆点溢出；拉远时行星名称互相重叠；手机横屏结算卡需滚动；目标行星没画在相遇位置（绿线看着没碰到木星）。
- [x] 同行复核（执行者不自评）：两个不参与开发的评审代理分别审「界面与流程」「数值内核与求解器」。第一次并发启动随客户端崩溃中断，重跑后各交回一份报告。处置见下。
- [x] 第四章自查与复核（2026-12-21 至 12-27，执行者自查，无独立评审）：全量回归抓出十张科普卡装不进窗口（「完成」掉出视口）→ 卡片内滚动、按钮常驻，新增最坏情况场景 ⑭e；4-3 的典型解在判定后的离场画面里扎进埃德蒙兹的星球 → 到达即收镜；结算里「船上的钟走了…」被 1.08 的显示门槛藏住 → 门槛 1.04；曼的星球挡在 4-3 解的路上 → 换相位。单元测试 73/73，同一构建端到端 32/32 连跑两遍（页面异常 0、控制台 0）。
- [x] 第一章自查（2026-12-27，执行者自查，无独立评审）：照交接版逐条核对后补做并各有回归用例——读不出来的存档没有备份与提示 → 启动时另存 `gravity-sling.save.broken` 并提示（E2E ㉖）；规划画面按惯性系画时近点落在离木星 0.8 AU 的空处 → 改成「相对木星」随动近景，行星按真实命中半径画（E2E ②）；行星图标放大 14 倍把近点藏进行星里 → 真实比例 + 光晕；结果卡在 720 高窗口下按钮掉出视口 → 紧凑排版（E2E ㉔）；第一章进度里出现「最佳 Δv 0」→ 0 不记成最佳（E2E ㉑）；点火只能是整格，k = 0.05 曾被判有效 → 入口校验；逃逸「保持 30 天」少算一个步长（29.84 天）→ 从越线时刻起算；预览的末样本时间倒退 → 末样本就是终点（单元测试）；手机横屏下点火面板的「继续」掉出面板、土星图跑到面板底下 → 面板在左图在右（E2E ⑰c）；一次改动把结算卡的科普卡清空 → E2E ㉑ 抓到并修复。开场广角、「↺ 重置方向」、「回到发射前」、结算里的「轨道能量变化」也是这一轮按交接版补的。
- [x] 输入核对（2026-12-18）：原始需求点名的三份输入（v5.1 规划、v5 设计方案、Trae CN 的 M1/M2 成品）都已直接读过并留只读快照（`inputs/README.md`）。Trae CN 的会话记录是加密数据库，没有读，只读了它产出的文件。设计没有因此改动；v5 里有、本实现没照做的三条补记在 `design.md` 第 9 节。

## 同行复核

**界面与流程（评审代理 A，只读评审 + 5 张截图）：无 P0；14 条编号发现（6 条 P1、7 条 P2、1 条 P3）加 12 条小项。**

- 已修 14 条编号发现全部：失败后刷新「最佳 Δv 0.0」；提示条被卡片盖住（手机横屏下设置的所有提示不可见）；任务时钟前两周显示「0 个月」；星级门槛两位小数、用油一位小数导致「15.6 ≤ 15.60」拿不到两星；3-1 刹车过头被诊断成「挪开瞄准点」；沙盒结算显示内部代号 `escape`；拖拽跨屏残留（按 R 后半截点火留在方案里、释放时抛异常）；取消点火反而继续播放、系统打断却提交点火、松开事件丢失后拖拽不结束；清除进度的确认不过期、星图不刷新、开关不跟随；坏存档码把游戏卡死；系统「减少动态效果」每次启动覆盖玩家开关；相遇位置只滑动目标行星（2-2 的土星不动）；平板尺寸读数卡被页脚压住；暂停线在继续飞行后不消失、点火拖拽没有箭头。
- 小项已修 9 条：按住回车连跳；开关无障碍名称与焦点样式；aria-live 区域每帧重写；背景低音从未启动；音效异常会卡死游戏循环；2-2 年份与 1-3 矛盾；3-2 教学承诺与状态条不符；手机竖屏时间条被裁切；本地存储不可用没有任何提示。
- 未修 3 条及理由：中途点火只能用鼠标或触屏（键盘操作是独立功能，列入下一步）；星图没有回标题页的屏幕按钮（Esc 可回；触屏用户需要的设置与科普卡都能从星图进入）；`?level=` / `?skipTitle=1` 测试参数会在用户手势前创建音频上下文（仅测试用，正常流程不受影响）。3-2 简报的 1.4 AU 与真实的龙宫（约 1.0 AU）不一致属可玩简化，已在简报里注明。
- 修复过程中自查又发现并修了 4 处：结算卡上残留飞行中的操作提示条；事件标签被记录自身的类型覆盖，导致「采样完成」提示从未弹出、被替换的判定无法移除；同一样本上的两次点火第二次被静默丢弃；被行星拖进太阳却提示「出发太慢」。

**数值内核与求解器（评审代理 B，只读评审 + 5 个小探针）：2 条 P0、1 条 P1、2 条 P2、若干 P3。**

- P0 已修：借力账本用「出圈速度 − 入圈速度」，混进了开普勒减速——2-2 里真实的土星借力被判成「没借到」（我复核：检查点 468 个点火里 96 个是真实双星借力，旧账本只认 53 个）；改为按行星给的轨道能量换算（`probes/assist.txt`）。3-1 刹车 1.80 / 1.85 km/s 判「捕获成功」但探测器贴在火星表面——判定后的离场画面里撞上天体即改判坠毁；刹车带实测 0.80–1.75 km/s。
- P1 已修（同一根因）：2-1 制胜的木星借力弹出「−0.3 km/s 被拖慢」并放失败音效——现为「+5.9 km/s」。
- P2 已修：时限一律多算 3 年、且到时限后仍可成功——改在时限值本身判超时；坏方案不被拒绝（NaN 分量飞出 NaN 轨迹、无序或无序号的点火被静默丢弃、空方案抛异常）——入口整体校验。
- P3 已修：立方根函数对无穷大死循环；求解器 ★★ 门槛取整没减浮点尘埃；`design.md` 的 Par 与刹车带数字和证据不符。未修并记录在 `design.md` 第 12 节：单位常数 4.740570 与精确值差 2×10⁻⁵（自洽，不影响玩法）；坠毁末样本离网半个步长（仅显示）；单元测试的确定性是同进程自比、两项黄金测试不经过积分器（跨引擎一致由端到端的哈希断言覆盖）；可解率是发射角窗口内的占比、Par 受网格量化。
- 内核修改后重跑求解器与容错度统计：只有 2-2 的标定变化（Par / ★★★ / ★★ 由 9.5 / 9.6 / 10.7 变为 9.4 / 9.5 / 10.6，参考点火更省），其余六关逐字段相同。

## 结论

**有条件通过。** 交付物可玩、可复现：本体（2026-12-18）、第四章（2026-12-21，2026-12-27 收尾）与第一章「借力远航」（2026-12-27）都在同一构建上过了单元测试与端到端——最近一次是 `index.html` 355,711 字节，单元测试 89/89，端到端 40/40 连跑两遍（587.7 秒与 591.9 秒；页面异常 0、控制台 0）；337 组参考数据 337/337；经典关轨迹哈希 21/21 不变。两份独立评审的 P0–P2 发现已全部修复并有回归用例。上表 61 项：57 项 ✅，4 项 ❌ 未验证。第四章与第一章没有做独立评审，只有执行者自查。

条件（未验证项，需真人或真机）：

1. 没有真人试玩——本体与第一章（「未试玩」）的「首次成功 ≤ 5 分钟」「失败后想再来一次」「会迁移」都只有度量与自动化测试逼近。
2. 只在无头 Chrome 实测；Safari / Firefox、真机触屏未测。
3. 声音（含背景低音）没有经过听觉验证。

## 2026-12-31 移动端与 iPad 适配补充验收

> 项目方最新优先级为移动端（重点 iPad）适配。本节为 12-27/29 之后的新增验收，不覆盖历史版本记录。当前构建：`index.html` **451,197 字节**，SHA-256 `35F357388C6B11DFE9A9B216021AB689C53A6B02F285D14C699D649363E2594A`。

| 项 | 结果 | 证据 |
|---|---|---|
| 单元测试 | ✅ 98/98 | `evidence/mobile-touch-unit.txt` |
| PC 说明弹窗与指南填入 | ✅ 13/13 | `tools/verify-guides.mjs`（console: 13/13, errors=0） |
| iPad 真触控与布局专项 | ✅ 18/18（9 档视口 + 6 类页面 + 真触控/多指/点火/旋转/内嵌预览/明信片 + PC 守卫） | `evidence/verify-ipad-report.json`（failures=0, errors=0） |
| 手机真触控与旋转专项 | ✅ 12/12（含 CDP `touchStart/touchMove/touchEnd` 画布瞄准、滑块、横竖旋转） | `evidence/verify-mobile-report.json`（failures=0, errors=0） |
| 同一构建全量 E2E | ✅ 40/40，失败 0，页面异常 0，控制台错误 0（633.2s） | `evidence/mobile-full-e2e.txt` |
| 触控端快捷键徽标隔离 | ✅ 触控模式 `<kbd>` 与结算 R/N 后缀均隐藏；PC 保持「说明 H」及快捷键 | `verify:ipad`、`verify:mobile` 断言 + `evidence/ipad-review/06-ipad-1-1-result.png` |
| iPad 触控目标与日期标签 | ✅ iPad 游戏内按钮实测均 ≥43px（CSS ≥44px，容差 1px），日期标签单行可见 | `verify:ipad` 九档视口断言 |
| 出区决策卡内嵌土星预览 | ✅ 卡片内可见非空轨迹图；切档图像哈希与说明更新；撞点显示「撞点」而非 `— AU` | `evidence/ipad-review/07-ipad-G05-decision.png` |
| 实体 iPad / iPhone Safari 真机 | ❌ 未验证 | 目前为无头 Chrome 移动仿真 + CDP touch 事件；真机 Safari 手势/安全区/系统中断/流畅度待测 |
| 真人试玩 | ❌ 未验证 | 仍无真人试玩数据 |

详细变更见 `CHANGELOG-2026-12-31-mobile-ipad.md`、`design.md` 第 15 节与交接卡 `交接/2026-12-31__逃逸太阳系移动端与iPad适配__交接卡.md`。本轮未做 git push。

## 2026-12-31 中国深空 · 山海问天（Z01–Z03）补充验收

> 当前构建：`index.html` **638,731 字节**，SHA-256 `5acbb368f4ae4de5de3f082a9b760c38a7935f2cb5e47f9122c2540ff11d9c33`（本节前段测试对应此构建；全量回归结果见 `CHANGELOG-2026-12-31-china-deep-space.md` 与本节末行回填）。中国线基于公开天问二号任务尺度化推演，神话名 + 型号名并列，第四章《星际穿越》内容未改名未删除。

| 项 | 结果 | 证据 |
|---|---|---|
| 三关神话命名与原型披露、独立解锁不打断 G05→1-1 | ✅ 羲和/玄女/女娲 + 天问二号型号并列；Z01 简报含 1.32 AU 投影披露；Z01 直接可玩，Z02 需 Z01，Z03 需 Z02；G05→1-1 与「开始」入口不变 | `tests/china.test.js` 第 1 项；`npm run verify:china` 第 1、5 项 |
| 旧存档兼容与中国章存档码往返 | ✅ 无 `china` 段旧档自动补齐且经典最佳 Δv 不变；`china.feats` 白名单过滤，导出/导入往返一致；版本号仍为 1 | `tests/china.test.js` 第 2 项 |
| Z01 羲和 · 追星 solver 参考三星通关与海报下载 | ✅ 标题横幅 → 简报 → 画布真实拖拽瞄准 → 指南填参变绿 → 通关三星「羲和追星 · 与天同速」→ 海报 PNG 导出（山海命名文件）→「下一关」进入解锁的 Z02 | `verify:china` 第 1 项；`evidence/china-review/01..04` |
| Z02 三方案内核三星参考与低复飞失败机制 | ✅ 触碰/悬停/附着参考均三星（品质 81.4 / 77.3 / 88.5）且逐位可复现；低复飞推力导致 `lift_reentry`；单元测试与实机预览一致 | `tests/china.test.js` 第 4 项 |
| Z02 触控手势安全与低复飞失败恢复 UI | ✅ 画布相对拖动改变初速、`touchCancel` 回滚至拖前初速、第二根手指不抢向量；低复飞失败结算写「取样虽成 · 复飞未脱」并给「一键换稳妥悬停」按钮（切后预览确实转绿） | `verify:china` 第 2 项；`evidence/china-review/05..08` |
| Z03 两站手动修正实时 v₀/γ 与单键选档 | ✅ 飞行中依次弹第一站/第二站面板，每档显示预计 `v₀` 与 `γ`；点选立即生效改变后续轨迹与入口参数；快进跳过站点不重弹、不耗脉冲；重选不叠加同站脉冲 | `verify:china` 第 3、4 项；`tests` / 专项报告 |
| Z03 绿线诚实性（轨道+预选再入联合模拟） | ✅ 默认预置轨道可达接口但默认滑翔过载 42.3g，规划页画琥珀线并说明过载原因；载入滑翔/跳跃路线后亮线变绿 | `verify:china` 第 3 项；`10-z03-plan-default-amber.png`、`11-z03-plan-skip-green.png` |
| Z03 分离近景演出与返回舱/311P 分野 | ✅ 专属安全画布运镜，地球弧线、大气辉光与 120 km 界面清晰，主探测器（311P 方向）与返回舱分离标签不重叠、不越界 | `12-z03-manual-separation.png`；截图目检通过 |
| Z03 飞行中 85 km 自动配平窗口中途救场 | ✅ 偏浅入口 `γ≈2.55°` 初始配平 0.45 预测落点 x=1332 km 出界；飞行中自动暂停后在面板拖滑块到 +0.10 实时翻绿（预计 1161 km），应用后继续飞行成功着陆，前缀逐位不变 | `verify:china` 第 3 项与 `tests/china.test.js` 第 6 项；`14-z03-trim-rescue-panel.png`、`15-z03-rescued-result.png` |
| Z03 失败「只重调再入配平」直达准备页 | ✅ 保持原值飞出走廊（x≈1332 km）触发 `miss_site` 结算，主按钮文案为「只重调再入配平」，点击直接回到同一 `v₀`/`γ` 的准备页，不重飞轨道；重新调配平后通关 | `verify:china` 第 4 项；`16-z03-miss-site-fail.png` |
| Z03 真实大气跳跃与双自动窗口 | ✅ 跳跃路线在跳跃参考配平 0.8 下真实跳出 120 km（`skips≥1`），途中触发 `heat` 与 `skip` 两个配平窗口，保持原值后落入远走廊（3200–6800 km）得三星「一跃九霄」与「跳跃归壤」徽章 | `verify:china` 第 4 项；`18d-z03-vacuum-arc.png`、`19-z03-skip-result.png` |
| Z03 指南双参考按钮（规划页与再入准备页均可用） | ✅ 滑翔三星参考与跳跃三星示例均能在规划页填入（停留规划画绿线）和在再入准备页填入（直达准备页画绿线）；跳跃一键示例按钮正常显示与命名 | `verify:china` 第 4 项 |
| iPad 真触控与多形态（竖屏/横屏/窄分屏/旋转） | ✅ 820×1180、1180×820、640×920 下 Z01/Z02/Z03 HUD 零重叠、按钮 ≥44px（测试阈值 ≥43.5px）、海报与按钮首屏可见；站点面板打开中旋转至横屏仍完整；真 touch 拖滑块、选档、⏸ 配平、通关闭环 | `verify:china` 第 6、7 项；`evidence/china-review/21..30` |
| 手机竖屏（390×844）中国关布局 | ✅ Z02 规划与 Z03 站点面板不溢出视口、触控按钮正常 | `verify:china` 第 8 项；`31..32` 截图 |
| 自然播放视觉关键帧（等离子体/减速伞/主伞/跳跃弧段） | ✅ 四个阶段在自然播放中实际经过并截图目检（非快进跳过） | `verify:china` 第 9 项；`18-z03-plasma-entry.png`、`18b`、`18c`、`18d` |
| 经典物理零回归 | ✅ 337 组交接版参考数据 337/337 一致；经典关轨迹哈希不变（e2e） | `node tools/verify-vectors.mjs` |
| 真人试玩与实体 iPad / Safari 真机 | ❌ 未验证 | 所有触屏证据来自无头 Chrome + CDP touch 事件；未做实体设备与真人试玩 |

### 同一最终构建的全量与既有专项回归结果

| 项 | 结果 | 证据 |
|---|---|---|
| 同一最终构建单元测试 | ✅ 105/105 | `npm test` |
| PC 指南弹窗与一键参考 | ✅ 13/13，errors=0 | `evidence/verify-guides-report.json` |
| 手机真触控专项 | ✅ 12/12，errors=0 | `evidence/verify-mobile-report.json` |
| iPad 真触控专项 | ✅ 18/18，errors=0 | `evidence/verify-ipad-report.json` |
| 同一最终构建全量 E2E | ✅ **40/40**，失败 0，控制台错误 0（581.5 s；SHA-256 `5acbb368…` 全程未变） | `evidence/china-full-e2e.txt`（`E2E_EXIT=0`）、`evidence/e2e-report.json` |
