'use strict';
/* DOM interface: screens (title, star map, briefing, result, settings, knowledge cards) and the
 * in-flight HUD. All text lives here and in the level data; nothing in this file knows physics.
 * Every control is a real <button> / <input> so keyboard and screen-reader users are served. */
const STARS = n => '★★★'.slice(0, n) + '☆☆☆'.slice(0, 3 - n);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/* The relay chapter has no stars: what the star map shows for it is the pass and the best plan. */
const { burnWord, ACHIEVEMENTS, ACH_ORDER } = require('../game/relayText');
const { relayRules } = require('../core/relay');
const { levelUnlocked, nextInTrack, prevInTrack } = require('../game/levels');
const CHINA_FEAT = { companion: '羲和追星', gather: '五色入舱', return: '归壤着陆', skip: '一跃九霄' };
function chinaFoot(l, save) {
  const p = save.progress[l.id] || { stars: 0 }, rec = (save.china && save.china.records && save.china.records[l.id]) || null;
  if (!p.stars) return l.chinaModel === 'sample' ? '三方案采样 · 微重力复飞' : l.chinaModel === 'return' ? '轨道修正 · 大气再入回家' : '出发窗口 · 同速伴飞';
  const stars = STARS(p.stars), extra = rec && rec.badge ? ' · ' + rec.badge : '';
  return stars + ' 已完成' + extra;
}

/** What the star map says about a relay-chapter level: what it is about, or the pass and the best plan. */
function relayFoot(l, save) {
  const p = ((save && save.progress) || {})[l.id], R = relayRules(l);
  const b = save && save.relay && save.relay.best && save.relay.best[l.id];
  if (!p || !p.stars) return R.kMax ? '方向柄 · 飞掠木星后点一次火' : '方向柄 · 借木星的力';
  const th = b ? `${b.theta >= 0 ? '+' : '−'}${Math.abs(b.theta).toFixed(Number.isInteger(b.theta) ? 0 : 1)}°` : null;
  return `✓ 已完成${th ? ` · 最佳 ${th} · ${burnWord(b.k, R)}` : ''}`;
}

function createUI(root, h) {
  root.innerHTML = `
<canvas id="scene" aria-label="太空视图"></canvas>
<div class="space-hud" aria-hidden="true"><i class="corner tl"></i><i class="corner tr"></i><i class="corner bl"></i><i class="corner br"></i><div class="orbit-reticle"></div></div>
<div id="topDock">
<header id="topbar" class="hud" style="display:none">
  <button class="icon" id="btnMenu" aria-label="返回星图" title="返回星图">☰</button>
  <button class="small" id="btnGuide" aria-label="查看本关玩法说明（H）" title="本关玩法说明（快捷键 H）">说明 H</button>
  <div class="mission"><b id="mTitle"></b><span id="mProbe"></span></div>
  <div class="chip" id="objChip"><span aria-hidden="true">◎</span><span id="objText"></span></div>
  <div class="spacer"></div>
  <div class="chip" id="statusChip" aria-live="polite"></div>
  <button class="icon" id="btnSound" aria-label="声音开关" title="声音开关">♪</button>
</header>
<div class="rotate">横屏体验更佳 ↻</div>
</div>
<div id="bottomDock">
<aside id="readout" class="panel" style="display:none" aria-live="off"></aside>
<footer id="controls" class="hud" style="display:none">
  <div id="timeRow" style="display:none">
    <span class="lbl" title="选哪一天出发：行星会随日期沿轨道移动到新位置">出发日期</span>
    <button class="small" data-day="-10" aria-label="出发日期提前 10 天" title="出发日期提前 10 天">−10天</button>
    <button class="small" data-day="-1" aria-label="出发日期提前 1 天" title="出发日期提前 1 天">−1天</button>
    <input id="timeRange" type="range" min="0" max="400" step="0.25" value="0" aria-label="出发日期（天）" title="拖动选择哪一天出发，行星位置随之改变；也可点两侧按钮或按 [ / ]">
    <button class="small" data-day="1" aria-label="出发日期推迟 1 天" title="出发日期推迟 1 天">+1天</button>
    <button class="small" data-day="10" aria-label="出发日期推迟 10 天" title="出发日期推迟 10 天">+10天</button>
    <output id="timeOut" for="timeRange">第 0 天</output>
    <span class="time-win" id="timeWin"></span>
  </div>
  <div id="chinaCtl" class="china-ctl" style="display:none" aria-label="中国深空专属控制台"></div>
  <div id="relayCtl" style="display:none" aria-label="首航方向与出发日">
    <span class="lbl">方向</span>
    <button class="small" id="rcMinus" aria-label="方向减一档">−</button>
    <output id="rcAngle" for="rcMinus rcPlus">0°</output>
    <button class="small" id="rcPlus" aria-label="方向加一档">＋</button>
    <input type="range" id="relayThetaRange" min="-60" max="60" step="1" value="0" aria-label="方向档位滑块">
    <span id="rcDays"></span>
  </div>
  <div class="aim-actions"><button class="small" id="btnAimReset" title="重置瞄准">↺ 重置瞄准</button>
  <button class="primary" id="btnLaunch">发射 ▶</button></div>
  <div id="hint" aria-live="polite"></div>
</footer>
<div id="flightCtl" style="display:none">
  <button class="icon" id="btnPause" aria-label="暂停/继续" title="暂停/继续（空格）">⏸</button>
  <button id="btnSkip" title="快进到下一个事件">⏩ 快进</button>
  <button id="btnAbort" title="放弃并重试（R）">✕ 重试</button>
</div>
</div>
<div id="relayPanel" class="panel" style="display:none" role="dialog" aria-labelledby="rpTitle"></div>
<div id="chinaPanel" class="panel china-panel" style="display:none" role="dialog" aria-labelledby="cnPanelTitle"></div>
<div id="relayHintBox" class="panel" style="display:none" role="status"><span id="relayHintText"></span><button class="icon small" id="btnRelayHintX" aria-label="关闭提示">✕</button></div>
<div id="toast" role="status"></div>
<section class="screen" id="scrTitle"><div class="card" id="titleCard">
  <div class="hero-rail">DEEP SPACE TELEMETRY <span>·</span> SOL / MISSION CONSOLE</div>
  <span class="tag">单机 · 离线 · 物理弹弓</span>
  <h1>逃逸太阳系</h1><div class="sub">GRAVITY SLING</div>
  <div class="hero-rule"><i></i><i></i><i></i></div>
  <p>借一颗行星的力，把探测器甩出太阳系。<br>你拖出的每一条线，都由真实的引力算出来。</p>
  <div class="hero-specs"><div><b>19</b><span>任务关卡</span></div><div><b>RK4</b><span>轨道积分</span></div><div><b>LOCAL</b><span>零外部依赖</span></div></div>
  <button class="china-banner" id="btnTitleChina"><span class="cb-seal">山海</span><span class="cb-text"><b>中国深空 · 山海问天</b><small>天问二号三部曲：羲和追星 · 玄女采石 · 女娲归壤</small></span><span class="cb-arrow">→</span></button>
  <div class="btns"><button class="primary" id="btnStart">开始</button><button id="btnTitleMap">星图</button><button id="btnTitleSet">设置</button></div>
  <p class="muted">拖拽瞄准 · 滑动时间等待发射窗口 · 失败随时重来，不扣任何东西</p>
</div></section>
<section class="screen" id="scrMap"><div class="card" id="mapCard">
  <div class="card-kicker">MISSION MANIFEST · 任务清单</div><h2>星图</h2><div class="sub" id="mapSub"></div>
  <div class="map-meter" aria-hidden="true"><i id="mapMeter"></i></div>
  <div class="map-filters" id="mapFilters" role="group" aria-label="星图任务线筛选">
    <button class="mf on" data-mfilter="all">全部</button><button class="mf" data-mfilter="china">中国深空</button><button class="mf" data-mfilter="main">逃逸主线</button><button class="mf" data-mfilter="interstellar">星际特别</button>
  </div>
  <div class="chapters" id="chapters"></div>
  <div class="btns"><button id="btnMapTitle">返回标题</button><button id="btnCards">科普卡</button><button id="btnSettings">设置</button></div>
</div></section>
<section class="screen" id="scrBrief"><div class="card">
  <div class="card-kicker">FLIGHT BRIEFING · 任务简报</div><span class="tag" id="briefTag"></span><h2 id="briefTitle"></h2><div class="sub" id="briefSub"></div>
  <div class="brief-meta" id="briefMeta"></div>
  <p id="briefText"></p>
  <ul id="briefTeach"></ul>
  <div class="brief-objective">任务目标 <b id="briefObj"></b></div>
  <p class="guide-tip-line">看说明随时重来：按 <kbd>H</kbd> 或点左上角「说明 H」，看完不会重置瞄准。</p>
  <div class="btns"><button id="btnBriefBack" class="back">← 返回星图</button><button id="btnBriefPrev">← 上一关</button><button id="btnBriefNext">下一关 →</button><button class="primary" id="btnBriefGo">开始规划</button></div>
</div></section>
<section class="screen" id="scrResult"><div class="card" id="resultCard">
  <div class="card-kicker" id="resKicker">TELEMETRY REPORT · 飞行结算</div><div class="verdict" id="resVerdict"></div><div class="stars" id="resStars"></div>
  <p id="resText"></p>
  <div class="cr-mid"><div class="cr-left">
  <div class="stats" id="resStats"></div>
  <div class="fact" id="resFact" style="display:none"></div>
  <div class="ach" id="resAch" style="display:none"></div>
  <details class="scinote" id="resSci" style="display:none"><summary>科学说明</summary><p class="scifact" style="display:none"></p><p>轨道与任务经过简化：全程按太阳、木星（和土星）的真实质量比计算引力，但行星大小、出发条件、取景区和时间压缩是为游戏设的。是否借到力看的是飞掠前后轨道能量的变化（出相遇区时减进入时，大于 0.05 才算）；速率读数只是帮助理解，两者偶尔不同号。7.20 AU 只是这一关的目标线，不是逃逸；60 AU 是验证逃逸的距离，真实的星际空间边界（日球层顶）在约 120 AU。</p></details>
  </div><div class="cr-right">
  <div class="postcard" id="resPostcard" style="display:none"><canvas id="postcardCv" width="440" height="220" aria-label="任务纪念图"></canvas><div class="cap" id="postcardCap"></div><button class="small poster-save" id="btnPoster" style="display:none">保存纪念图</button></div>
  </div></div>
  <div class="btns"><button id="btnResMap">星图</button><button id="btnRetry">再试一次 <kbd>R</kbd></button><button id="btnResAlt" class="primary" style="display:none">回去拍一张</button><button class="primary" id="btnNext">下一关 <kbd>N</kbd></button></div>
</div></section>
<section class="screen" id="scrSettings"><div class="card">
  <button class="icon small cardx" id="btnSetX" aria-label="关闭设置">✕</button>
  <div class="card-kicker">SYSTEM CONFIGURATION · 系统设置</div><h2>设置</h2>
  <div class="setrow"><label>声音</label><div class="switch" id="swSound" role="switch" tabindex="0" aria-label="声音"><i></i></div></div>
  <div class="setrow"><label>减少动态效果（关闭震屏与闪光）</label><div class="switch" id="swMotion" role="switch" tabindex="0" aria-label="减少动态效果"><i></i></div></div>
  <p class="muted">存档只保存在本机浏览器里。换设备请用下面的存档码。</p>
  <div class="btns" style="justify-content:flex-start;margin-top:10px"><button id="btnExport">生成存档码</button><button id="btnImport">导入存档码</button><button id="btnWipe">清除进度</button></div>
  <textarea id="saveIO" placeholder="存档码会出现在这里；导入时把存档码粘贴到这里" aria-label="存档码"></textarea>
  <div class="btns"><button class="primary" id="btnSetClose">完成</button></div>
</div></section>
<section class="screen" id="scrCards"><div class="card">
  <button class="icon small cardx" id="btnCardsX" aria-label="关闭科普卡">✕</button>
  <div class="card-kicker">MISSION ARCHIVE · 任务档案</div><h2>科普卡</h2><div class="sub">完成任务即可解锁 · 游戏内轨道与天体尺寸为可玩简化</div>
  <div class="cards" id="cardList"></div>
  <div class="btns"><button class="primary" id="btnCardsClose">完成</button></div>
</div></section>
<section class="screen" id="scrGuide"><div class="card" id="guideCard">
  <button class="icon small cardx" id="btnGuideX" aria-label="关闭说明">✕</button>
  <div class="card-kicker">MISSION GUIDE · 任务操作说明</div>
  <h2 id="guideTitle"></h2><div class="sub" id="guideSub"></div>
  <div class="guide-body" id="guideBody">
  <div class="guide-sec"><h3>目标与过关条件</h3><p id="guideGoal"></p></div>
  <div class="guide-sec"><h3>一步一步怎么玩</h3><ol id="guideSteps" class="guide-steps"></ol></div>
  <div class="guide-sec" id="guideTipsWrap"><h3>诀窍与注意</h3><ul id="guideTips" class="guide-tips"></ul></div>
  <details class="guide-ref" id="guideRefWrap"><summary>卡关了？查看成功范围与参考参数（点开展开）</summary><div id="guideRef"></div></details>
  </div>
  <p class="guide-foot">快捷键：H 打开 / 关闭本说明 · Esc 关闭 · 看完飞行仍是暂停，不会替你偷跑。</p>
  <div class="btns guide-btns"><button id="btnGuideRefill" style="display:none">按参考参数填入瞄准</button><button id="btnGuideAlt" style="display:none">跳跃路线示例</button><button class="primary" id="btnGuideClose">知道了，继续</button></div>
</div></section>`;

  const $ = id => root.querySelector('#' + id);
  const el = {};
  ['topbar', 'readout', 'controls', 'flightCtl', 'timeRow', 'timeRange', 'timeOut', 'btnLaunch', 'btnAimReset', 'hint', 'mTitle', 'mProbe',
    'objChip', 'objText', 'statusChip', 'btnSound', 'btnPause', 'btnSkip', 'btnAbort', 'btnMenu', 'toast', 'chapters', 'mapSub', 'resVerdict',
    'resStars', 'resText', 'resStats', 'resFact', 'btnNext', 'btnRetry', 'briefTag', 'briefTitle', 'briefSub', 'briefText', 'briefTeach',
    'briefObj', 'btnBriefGo', 'btnBriefBack', 'btnBriefPrev', 'btnBriefNext', 'btnMapTitle', 'timeWin', 'swSound', 'swMotion', 'saveIO', 'cardList', 'relayCtl', 'rcAngle', 'rcMinus', 'rcPlus', 'relayThetaRange', 'rcDays', 'relayPanel',
    'relayHintBox', 'relayHintText', 'btnRelayHintX', 'btnResAlt', 'resPostcard', 'postcardCv', 'postcardCap', 'resAch', 'resSci', 'mapMeter', 'briefMeta', 'resKicker', 'btnGuide', 'guideTitle', 'guideSub', 'guideGoal', 'guideSteps', 'guideTips', 'guideTipsWrap',
    'guideRefWrap', 'guideRef', 'btnGuideRefill', 'guideBody', 'btnTitleChina', 'chinaCtl', 'chinaPanel', 'btnPoster', 'btnGuideAlt', 'mapFilters'].forEach(k => { el[k] = $(k); });
  const screens = ['scrTitle', 'scrMap', 'scrBrief', 'scrResult', 'scrSettings', 'scrCards', 'scrGuide'];

  const ui = {
    el,
    show(id) { screens.forEach(s => root.querySelector('#' + s).classList.toggle('show', s === id)); },
    anyScreen() { return screens.some(s => root.querySelector('#' + s).classList.contains('show')); },
    inLevel(on, hud) {                             // on: a level is open; hud(false): a dialog covers the screen
      const h = on && hud !== false;
      el.topbar.style.display = h ? 'flex' : 'none';
      el.readout.style.display = h ? 'block' : 'none';
      if (!on) { el.controls.style.display = 'none'; el.flightCtl.style.display = 'none'; }
    },
    mode(m) {                                   // 'aim' | 'flight' | null
      el.controls.style.display = m === 'aim' ? 'flex' : 'none';
      el.flightCtl.style.display = m === 'flight' ? 'flex' : 'none';
    },
    toast(text, kind, ms) {
      el.toast.textContent = text;
      el.toast.className = 'show ' + (kind || '');
      clearTimeout(ui._tt);
      ui._tt = setTimeout(() => { el.toast.className = ''; }, ms || 2600);
    },
    hideToast() { clearTimeout(ui._tt); el.toast.className = ''; },
    mission(level) {
      el.mTitle.textContent = `${level.id} ${level.name}`;
      el.mProbe.textContent = `${level.probe} · ${level.year}`;
      el.objText.textContent = `目标：${level.objectiveText}`;
    },
    // the status chip and the hint are aria-live regions and are re-written on every prediction:
    // write only on a change, or assistive technology is flooded (and the DOM churns for nothing)
    status(text, kind, pulse) {
      const cls = 'chip' + (kind ? ' ' + kind : '') + (pulse ? ' pulse' : '');
      if (ui._statusTxt !== text) { el.statusChip.innerHTML = '<span class="st-txt">' + esc(text) + '</span>'; ui._statusTxt = text; }
      if (el.statusChip.className !== cls) el.statusChip.className = cls;
    },
    sound(on) { el.btnSound.textContent = on ? '♪' : '♪̸'; el.btnSound.setAttribute('aria-pressed', String(on)); el.btnSound.style.opacity = on ? 1 : 0.5; },
    touchLabels(on) {
      const doc = root.ownerDocument || document, body = doc.body;
      if (body) body.classList.toggle('touch-ui', !!on);
      el.btnGuide.textContent = on ? '说明' : '说明 H';
      el.btnGuide.title = on ? '本关玩法说明' : '本关玩法说明（快捷键 H）';
      el.btnGuide.setAttribute('aria-label', on ? '查看本关玩法说明' : '查看本关玩法说明（H）');
      const tip = root.querySelector('.guide-tip-line');
      if (tip) {
        const text = on ? '提示：点左上角「说明」可随时重看，看完后不会重置瞄准。' : '看说明随时重来：按 H 或点左上角「说明 H」，看完不会重置瞄准。';
        if (tip.textContent !== text) tip.textContent = text;
      }
    },
    timeRange(min, max) {
      el.timeRow.style.display = max > min ? 'flex' : 'none';
      document.body.classList.toggle('has-time', max > min);     // narrow screens lift the read-out above the slider
      el.timeRange.min = min; el.timeRange.max = max;
      el.timeWin.textContent = max > min ? `可选 ${min}–${max} 天` : '';
    },
    timeValue(day) {
      el.timeRange.value = day;
      el.timeOut.textContent = `第 ${Math.round(day * 4) / 4} 天`;
    },
    hint(html) { if (ui._hint !== html) { ui._hint = html; el.hint.innerHTML = html; } },
    readout(html) { if (ui._readout !== html) { ui._readout = html; el.readout.innerHTML = html; } },
    map(levels, save, nextId) {
      // top meter counts the classic campaign stars (30); China and relay tracks have their own records
      const classic = levels.filter(l => !l.sandbox && !l.model && !l.track);
      const total = classic.reduce((s, l) => s + ((save.progress[l.id] || {}).stars || 0), 0);
      const chinaList = levels.filter(l => l.track === 'china');
      const chinaStars = chinaList.reduce((s, l) => s + ((save.progress[l.id] || {}).stars || 0), 0);
      const ach = (save.relay && save.relay.achievements) || [];
      el.mapSub.textContent = `已获 ★ ${total} / ${classic.length * 3}` + ` · 山海 ${chinaStars} / ${chinaList.length * 3}` + (ach.length ? ` · 壮举 ${ach.length} / ${ACH_ORDER.length}` : '');
      el.mapMeter.style.width = Math.round(total / Math.max(1, classic.length * 3) * 100) + '%';
      const chapters = [];
      levels.forEach(l => {
        const unlocked = levelUnlocked(l, save);
        const p = save.progress[l.id] || { stars: 0 };
        const relay = l.model === 'relay', china = l.track === 'china';
        const best = !l.sandbox && !relay && !china && p.stars > 0 && p.bestFuel > 0 ? `<i>最佳 Δv ${p.bestFuel.toFixed(1)}</i>` : '';
        const title = l.sandbox ? '自由飞行' : china ? '中国深空 · 山海问天' : relay ? '序章 · 借力远航' : '经典 · ' + (l.chapter === 1 ? '第一章 逃逸线' : l.chapter === 2 ? '第二章 深空线' : l.chapter === 3 ? '第三章 任务线' : l.chapter === 4 ? '第四章 星际穿越' : '更多');
        const group = l.sandbox ? 'sandbox' : china ? 'china' : relay ? 'relay' : (l.chapter === 4 ? 'interstellar' : 'main');
        let ch = chapters.find(c => c.title === title);
        if (!ch) { ch = { title, group, items: [] }; chapters.push(ch); }
        const prev = l.sandbox ? levels.find(x => x.id === '1-2') : prevInTrack(l);
        const cls = l.sandbox ? ' sandbox' : china ? ' china-lvl' : '';
        ch.items.push(`<button class="lvl${cls}${unlocked ? '' : ' locked'}${l.id === nextId ? ' next' : ''}" data-id="${l.id}"${unlocked ? '' : ' aria-disabled="true"'} data-prev="${prev ? esc(prev.name) : ''}" aria-label="${esc(l.name)}${unlocked ? '' : '（未解锁）'}">
          <b>${unlocked ? esc(l.name) : `<i class="lock-mark">LOCK</i>${esc(l.name)}`}</b><span>${esc(l.probe)} · ${esc(l.objectiveText)}</span>
          <span class="stars">${l.sandbox ? '∞ 次修正 · 全部行星' : relay ? relayFoot(l, save) : china ? chinaFoot(l, save) : STARS(p.stars) + best}</span></button>`);
      });
      el.chapters.innerHTML = chapters.map(c => `<div class="chapter" data-group="${c.group}"><h3>${c.title}</h3><div class="levels">${c.items.join('')}</div></div>`).join('');
      el.chapters.querySelectorAll('.lvl').forEach(b => b.addEventListener('click', () => {
        if (b.classList.contains('locked')) { ui.toast(b.dataset.prev ? `先完成「${b.dataset.prev}」即可解锁` : '完成前面的任务即可解锁', 'warn', 3200); return; }
        h.selectLevel(b.dataset.id);
      }));
      ui.applyMapFilter(ui._mapFilter || 'all');
    },
    applyMapFilter(f) {
      ui._mapFilter = f;
      root.querySelectorAll('#mapFilters .mf').forEach(b => b.classList.toggle('on', b.dataset.mfilter === f));
      root.querySelectorAll('#chapters .chapter').forEach(c => {
        const g = c.dataset.group, show = f === 'all' || (f === 'main' ? (g === 'main' || g === 'relay') : g === f);
        c.style.display = show ? '' : 'none';
      });
      el.chapters.scrollTop = 0;
    },
    chinaShow(on) {
      el.chinaCtl.style.display = on ? (document.body.classList.contains('m-mode') ? 'flex' : 'flex') : 'none';
      if (!on) ui._chinaKey = null;
      if (!on) el.relayCtl.style.display = 'none';
      if (on) { el.relayCtl.style.display = 'none'; el.timeRow.style.display = 'none'; document.body.classList.remove('has-time'); }
    },
    chinaHtml(html, key) { if (ui._chinaKey !== key) { el.chinaCtl.innerHTML = html; ui._chinaKey = key; } },
    chinaPanelShow(on, html, key) {
      if (on && html != null && ui._chinaPHtml !== key) { el.chinaPanel.innerHTML = html; ui._chinaPHtml = key; }
      el.chinaPanel.style.display = on ? 'block' : 'none';
      document.body.classList.toggle('deciding', !!on);
      if (!on) { ui._chinaPKey = null; ui._chinaPHtml = null; }
    },
    chinaPanelRefresh(html, key) {
      if (ui._chinaPHtml !== key) { el.chinaPanel.innerHTML = html; ui._chinaPHtml = key; }
    },
    brief(level, first) {
      el.briefTag.textContent = first ? '新任务' : '任务简报';
      el.briefTitle.textContent = `${level.id} ${level.name}`;
      el.briefSub.textContent = `${level.probe} · ${level.year}`;
      el.briefText.textContent = level.brief;
      el.briefTeach.innerHTML = level.teach.map(t => `<li>${esc(t)}</li>`).join('');
      el.briefObj.textContent = level.objectiveText;
      const fuelTxt = level.model === 'relay' ? '定值 1.99 km/s' : level.chinaModel === 'sample' ? '等效 105 cm/s' : level.chinaModel === 'return' ? '修正预算 5 km/s' : `${(level.fuel || 0).toFixed(1)} km/s Δv`;
      const winTxt = level.chinaModel === 'sample' ? '自转相位对齐（可玩）' : level.chinaModel === 'return' ? '预置返程轨道' : level.window ? `第 ${level.window[0]}–${level.window[1]} 天` : '不受发射日限制';
      const corTxt = level.model === 'relay' ? (level.id === 'G04' || level.id === 'G05' ? '出区点火 ≤ 4 格' : '规划期转向')
        : level.chinaModel === 'sample' ? '3 种方案 + 复飞推力' : level.chinaModel === 'return' ? '2 站修正 + 2 次配平' : `${level.corrections || 0} 次中途点火`;
      el.briefMeta.innerHTML = [['任务编号', level.id], ['燃料预算', fuelTxt], ['发射窗口', winTxt], ['修正权限', corTxt]]
        .map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('');
    },
    result(o) {
      // the relay chapter's card carries more (a postcard, achievements): it is laid out tighter
      root.querySelector('#resultCard').classList.toggle('relay', !!o.relay);
      root.querySelector('#resultCard').classList.toggle('china-card', !!o.chinaCard);
      el.resVerdict.textContent = o.title;
      el.resVerdict.className = 'verdict ' + (o.success ? 'ok' : 'bad');
      if (el.resKicker) el.resKicker.textContent = (o.sandbox ? 'FREE FLIGHT' : o.success ? 'MISSION ACCOMPLISHED' : 'FLIGHT ANOMALY') + ' · 飞行结算';
      root.querySelector('#resultCard').classList.toggle('failed', !o.success && !o.sandbox);
      el.resStars.textContent = o.sandbox ? '自由飞行' : STARS(o.stars);
      el.resStars.style.display = o.stars || o.sandbox ? 'block' : 'none';
      el.resText.textContent = o.text;
      el.resStats.innerHTML = o.stats.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('');
      // on a short window the relay chapter's card folds the fact card into the science note, so the
      // buttons stay in view
      const short = (window.innerHeight <= 560 && !!o.relay) || (window.innerHeight <= 800 && !!o.chinaCard), factHtml = o.fact
        ? `<b>科普卡 · ${esc(o.fact.title)}</b><br>${esc(o.fact.text)}<br><span style="color:var(--dim);font-size:11.5px">公开资料概述；本关轨道、天体尺寸与引力为可玩简化</span>` : '';
      el.resFact.style.display = o.fact && !short ? 'block' : 'none';
      const scifact = el.resSci.querySelector('.scifact');
      el.resFact.innerHTML = short ? '' : factHtml;
      scifact.style.display = o.fact && short ? 'block' : 'none';
      scifact.innerHTML = short ? factHtml : '';
      el.btnNext.style.display = o.hasNext ? 'inline-block' : 'none';
      el.btnRetry.style.display = o.sandbox && o.success ? 'none' : 'inline-block';
      const touch = (root.ownerDocument || document).body.classList.contains('touch-ui');
      const retryHtml = o.retryLabel || '再试一次 <kbd>R</kbd>';
      el.btnRetry.innerHTML = touch ? retryHtml.replace(/<kbd>.*?<\/kbd>/g, '').replace(/\s+/g, ' ').trim() : retryHtml;
      // the relay chapter: a second way forward of equal weight ("回去拍一张"), achievements earned,
      // the postcard, and the science note
      el.btnResAlt.style.display = o.alt ? 'inline-block' : 'none';
      if (o.alt) el.btnResAlt.textContent = o.alt;
      el.resAch.style.display = o.achievements && o.achievements.length ? 'block' : 'none';
      if (o.achievements && o.achievements.length) el.resAch.innerHTML = o.achievements.map(id => ACHIEVEMENTS[id] && `<div><b>壮举 · ${esc(ACHIEVEMENTS[id].name)}</b>${o.achievementsNew && o.achievementsNew.includes(id) ? ' · 新获得' : ''}<br><i class="sep"> · </i>${esc(ACHIEVEMENTS[id].text)}</div>`).join('');
      el.resSci.style.display = (o.science || (o.fact && short)) ? 'block' : 'none';
      if (o.science || (o.fact && short)) el.resSci.open = false;
      el.resPostcard.style.display = o.postcard ? '' : 'none';      // '' so the style sheet may lay it out as a row on short windows
      el.resPostcard.classList.toggle('china-poster', !!o.chinaPoster);
      root.querySelector('#resultCard').classList.toggle('has-poster', !!o.postcard);
      el.btnPoster.style.display = o.posterSave && o.postcard ? '' : 'none';
      ui._posterName = o.posterName || '山海问天-纪念图.png';
      if (o.postcard) {
        el.postcardCap.textContent = o.postcard.caption;
        const touchBig = document.body.classList.contains('touch-ui') && window.innerHeight > 560;
        el.postcardCv.width = touchBig ? 720 : 440; el.postcardCv.height = touchBig ? 360 : 220;
        o.postcard.draw(el.postcardCv);
      }
    },
    cards(levels, save) {
      el.cardList.innerHTML = levels.filter(l => l.fact).map(l => {
        const got = save.cards.includes(l.id);
        return `<div class="fact${got ? '' : ' locked'}"><b>${esc(l.name)} · ${got ? esc(l.fact.title) : '尚未解锁'}</b><br>${got ? esc(l.fact.text) : '完成这个任务即可解锁。'}</div>`;
      }).join('');
    },
    switches(settings) {
      el.swSound.setAttribute('aria-checked', String(!!settings.sound));
      el.swMotion.setAttribute('aria-checked', String(!!settings.reducedMotion));
    },
    guide(level, g, canRefill) {
      el.guideTitle.textContent = `${level.id} ${level.name} · 玩法说明`;
      el.guideSub.textContent = `${level.probe} · ${level.year}`;
      el.guideGoal.textContent = g.goal;
      el.guideSteps.innerHTML = g.steps.map(s => `<li>${esc(s)}</li>`).join('');
      el.guideTipsWrap.style.display = g.tips.length ? '' : 'none';
      el.guideTips.innerHTML = g.tips.map(s => `<li>${esc(s)}</li>`).join('');
      el.guideRefWrap.open = false;   // collapsed by default: players who want to discover get to; stuck players open one click
      if (el.guideBody) el.guideBody.scrollTop = 0;
      el.guideRef.innerHTML = (g.success ? `<p><b>实测成功区间：</b>${esc(g.success)}</p>` : '') + (g.example ? `<p><b>参考参数：</b>${esc(g.example)}</p>` : '');
      el.btnGuideRefill.style.display = canRefill ? 'inline-block' : 'none';
      el.btnGuideRefill.textContent = g.refillLabel || '按参考参数填入瞄准';
      el.btnGuideAlt.style.display = (canRefill && g.chinaAltExample) ? 'inline-block' : 'none';
      if (g.chinaAltExample) el.btnGuideAlt.textContent = g.chinaAltExample.label || '跳跃路线示例';
    },
  };

  // ---- wiring -------------------------------------------------------------
  const click = (id, fn) => $(id).addEventListener('click', ev => { fn(ev); if (ev.currentTarget && ev.currentTarget.blur) ev.currentTarget.blur(); });
  click('btnStart', () => h.start()); click('btnTitleMap', () => h.map()); click('btnTitleSet', () => h.settings());
  click('btnTitleChina', () => h.openChina && h.openChina()); click('btnGuideAlt', () => h.applyGuideAltReference && h.applyGuideAltReference());
  click('btnPoster', () => h.savePoster && h.savePoster());
  root.querySelector('#mapFilters').addEventListener('click', e => { const b = e.target.closest('[data-mfilter]'); if (b) ui.applyMapFilter(b.dataset.mfilter); });
  for (const host of [el.chinaCtl, el.chinaPanel]) {
    host.addEventListener('click', e => { const b = e.target.closest('[data-cn-cmd]'); if (!b || b.disabled) return; h.chinaCmd && h.chinaCmd(b.dataset.cnCmd, b.dataset.cnVal != null ? b.dataset.cnVal : '', b); b.blur(); });
    host.addEventListener('input', e => { const inp = e.target.closest('[data-cn-input]'); if (inp) h.chinaInput && h.chinaInput(inp.dataset.cnInput, parseFloat(inp.value)); });
  }
  click('btnMenu', () => h.menu()); click('btnMapTitle', () => h.title()); click('btnSettings', () => h.settings()); click('btnCards', () => h.cards());
  click('btnSetClose', () => h.closeModal()); click('btnCardsClose', () => h.closeModal());
  click('btnSetX', () => h.closeModal()); click('btnCardsX', () => h.closeModal());
  click('btnGuide', () => h.openGuide()); click('btnGuideX', () => h.closeModal()); click('btnGuideClose', () => h.closeModal());
  click('btnGuideRefill', () => h.applyGuideReference());
  click('btnBriefGo', () => h.briefDone()); click('btnBriefBack', () => h.map());
  click('btnBriefPrev', () => h.briefPrev()); click('btnBriefNext', () => h.briefNext());
  click('btnResMap', () => h.map());
  click('btnRetry', () => h.retry()); click('btnNext', () => h.next());
  click('btnLaunch', () => h.launch()); click('btnAimReset', () => h.resetAim());
  click('btnPause', () => h.pause()); click('btnSkip', () => h.skip()); click('btnAbort', () => h.abort());
  click('btnResAlt', () => h.alt && h.alt()); click('btnRelayHintX', () => h.hintClose && h.hintClose());
  click('rcMinus', () => h.relayStep && h.relayStep(-1)); click('rcPlus', () => h.relayStep(1));
  click('btnSound', () => h.toggleSound());
  click('btnExport', () => h.export()); click('btnImport', () => h.import(el.saveIO.value)); click('btnWipe', () => h.wipe());
  for (const id of ['swSound', 'swMotion']) {
    const node = $(id);
    const toggle = () => (id === 'swSound' ? h.toggleSound() : h.toggleMotion());
    node.addEventListener('click', toggle);
    node.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } });
  }
  el.timeRange.addEventListener('input', () => h.time(parseFloat(el.timeRange.value)));
  el.relayThetaRange.addEventListener('input', () => h.relaySlide(parseFloat(el.relayThetaRange.value)));
  // a pointer drag on the slider must not leave it holding the arrow keys: the hint promises ← → = direction.
  // (Keyboard users reach the slider with Tab and keep it focused.)
  el.timeRange.addEventListener('pointerup', () => el.timeRange.blur());
  root.querySelectorAll('#timeRow [data-day]').forEach(b => b.addEventListener('click', () => h.timeShift(parseFloat(b.dataset.day))));
  return ui;
}

module.exports = { createUI, STARS };
