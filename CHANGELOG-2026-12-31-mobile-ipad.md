# 2026-12-31 移动端与 iPad 专项适配

触发：项目方明确「继续，更多的是做移动端的适配，特别是 pad 版本」，取代 12-29 的「PC 优先、移动端暂缓」。本轮在 12-29 晚未提交的移动/平板流式坞改动上继续收口，原地构建，不打包副本、不自动 push。

当前构建产物：`index.html` **451,197 字节**，SHA-256 **`35F357388C6B11DFE9A9B216021AB689C53A6B02F285D14C699D649363E2594A`**（SHA-256 为构建后实测）。

## 一、本轮核查出的问题

1. **「纯触控测试」名不副实**：原 `verify-ipad.mjs` / `verify-mobile.mjs` 虽然开了触屏仿真，但实际操作全部调用 `cdp.mouse(...)`（鼠标事件），没有覆盖浏览器真实 touch → pointer 事件链。
2. **多指与画布串线**：
   - 经典瞄准中第二根手指按下会覆盖 `S.drag`，导致第一根手指的拖拽基准点突然跳到另一处；
   - 序章画布上若 `relay.down` 返回 false（例如第二根手指或特殊位置），事件会继续落到经典瞄准分支；
   - 触控 `pointermove` 用 `e.buttons===0` 判松手，部分触屏实现下会误取消拖拽。
3. **iPad 触控目标不足 44pt**：菜单/声音 40px，出发日期 ±天 36px，方向 ± 按钮和出发日按钮 38px。
4. **iPad 出发日期标签消失**：原 `@media (max-width:900px)` 的 `#timeRow .lbl{display:none}` 在 t-mode 没有显式恢复 `display`；手机竖屏标签还会折成「出发日 / 期」两行。
5. **触控端仍显示键盘快捷键**：iPad 结算按钮显示「再试一次 R」「下一关 N」，按钮与说明里的 `<kbd>` 徽标未清理。
6. **出区决策看不见土星预览**：为避免被大面板遮挡，m-mode/t-mode 直接关掉了土星随动背景预览，结果玩家在选档位时只能看文字和边框颜色，面板后面大片空地。
7. **G04 明信片缩略图拥挤**：竖屏默认 98px 高的画布内文字重叠、底注压在轨迹上。
8. **安全区与文档过时**：顶部/底部坞未加左右刘海安全区；README 仍写旧的 G01/G02 成功区间、89 项单测和「移动端暂缓」。

## 二、改动清单

### 触控输入与手势（`src/main.js`、`src/game/relayFlow.js`）

- 主画布 `onDown`：若已存在活动拖拽（`S.drag`），直接忽略后续手指；序章画布若处于 `relay.active()`，事件不再回落到经典瞄准逻辑。
- 序章方向柄：`rl.drag` 活动时不再被其他 pointerId 改写。
- 触控 `pointermove` 只在非 touch 指针且 `buttons===0` 时判丢失松手；正常 touch 由 `pointerup`/`pointercancel` 收尾。
- 原有「重置/取消不耗燃料」「镜头拖拽期间冻结」规则保持。

### iPad 布局与触控文案（`src/ui/style.css`、`src/ui/hud.js`）

- iPad `t-mode` 触控按钮统一提升到 ≥44px（菜单、声音、说明、±天、方向 ±、出发日、继续/返回、结算按钮和弹窗主按钮）。
- 左右安全区：m-mode / t-mode 的上下坞加入 `env(safe-area-inset-left/right)` 和上下安全区。
- 出发日期：保持原 DOM 顺序（PC 的 Tab 焦点顺序完全不变），只用触控端 CSS `order` 加一条折行伪元素实现：上行标签 + 当前日期 + 可选范围，下行滑块与按钮（手机再拆为滑块行 + 四等宽按钮行）。
- 触控端 `body.touch-ui kbd{display:none}`；结算时也对按钮 HTML 做一次清理，确保渲染后立刻不带快捷键徽标。说明页脚提示在触屏下改为「点左上角『说明』」。
- iPad 结算卡加宽至 680px 上限、按钮更大并自动换行；不显示隐藏按钮。
- 按钮 `-webkit-tap-highlight-color: transparent`、`touch-action: manipulation`，range 为 `pan-y`。

### 决策卡内嵌土星随动预览与明信片（`src/game/relayFlow.js`、`src/ui/style.css`）

- 触屏模式在决策卡内部增加 `#rpPreviewCanvas` 和说明行，按当前档位画出土星随动系下的轨迹、起点、近点（或撞点 X）、公转方向、近点距离和当前档位；桌面保持原有分栏大图。
- 每次切换档位立即重画；面板可见时按节流周期刷新尺寸，横竖屏切换后自动清晰重绘；后台预演按钮颜色逻辑不变。
- 修正撞点情形原先显示「近点 — AU」的问题，改显示「撞点 / 会直接撞上」并画叉。
- G04 明信片在触屏非短屏下使用 720×360 画布并按比例绘制字体、标签和底注，标签自动避开中心土星；手机超短屏仍走紧凑折行。

## 三、验证工具与测试

- 新增共享工具 `tools/lib/touch.mjs`：通过 CDP `Input.dispatchTouchEvent` 发送 `touchStart / touchMove / touchEnd / touchCancel`，在触发前检查目标未被遮挡且在视口内。
- 扩展 `npm run verify:ipad`（18 项）：
  - 9 档视口：1024×1366、834×1194、820×1180、768×1024、640×960、507×768、1024×768、1024×650、1366×1024；
  - 全部检查零重叠、按钮不出坞、iPad 触控按钮 ≥43px 实测容差、日期标签单行、无可见键盘徽标；
  - 六类非关卡页面（标题/设置/星图/科普卡/简报/说明）在竖屏和短横屏可用；
  - 真 touch 画方向柄、任意位置起拖瞄准、多指干扰、飞行中 touchCancel 与正常提交、旋转横竖屏参数保持、决策卡内嵌预览像素变化、G04 明信片与「回去拍一张」；
  - 附带 PC 桌面不进入 t/m 模式和日期栏顺序守卫。
- 扩展 `npm run verify:mobile`（12 项）：加入手机 1-1 真 touch 画布瞄准与结算重试、滑块拖出发日期与单行标签、手机竖→横→竖参数保持。
- `package.json` 新增 `npm run verify:touch`。

## 四、实测结果

- `npm test`：**98/98 通过**（`evidence/mobile-touch-unit.txt`）。
- `npm run verify:guides`：**13/13 通过**（errors=0）。
- `npm run verify:ipad`：**18/18 通过**（`evidence/verify-ipad-report.json`，errors=0）。
- `npm run verify:mobile`：**12/12 通过**（`evidence/verify-mobile-report.json`，errors=0）。
- 截图目检：`evidence/ipad-review/01–11*.png`（含 iPad 竖屏 G01/1-3、决策卡预览、G04 明信片、旋转到横屏、星图与全页面）与 `evidence/mobile-review/`。
- 全量 `npm run e2e`：**40/40 通过，失败 0**，页面异常 0、控制台错误 0，用时 633.2 秒；E2E 现场读取构建 `index.html` 为 **451,197 字节**（与本记录哈希一致）。日志 `evidence/mobile-full-e2e.txt`。

## 五、尚未验证与发布说明

- **未在实体 iPad / iPhone 上验证**：以上触控均为无头 Chrome 移动仿真 + CDP 真 touch 事件；Safari 真机的长按、多指、橡皮筋、系统手势、键盘附件与刘海安全区仍需真机验收。
- **未自动提交或推送线上**：本轮只更新本地源码、`index.html`、文档与证据。此前线上 GitHub Pages 版本仍含第四章电影名称（审阅时已知），上线前须按项目方决定处理，不要因本轮适配直接 `git push`。
