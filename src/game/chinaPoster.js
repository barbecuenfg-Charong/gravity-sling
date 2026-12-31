'use strict';
/* Traditional-palette mission poster for 中国深空 · 山海问天 result cards.
 * Pure canvas drawing (no external assets, no random state). Left column and scene frame never overlap. */
function wrapLines(c, text, maxW, maxLines) {
  const out = [], s = String(text || '');
  let cur = '';
  for (const ch of s) {
    if (ch === '\n') { if (cur) out.push(cur); cur = ''; continue; }
    if (cur && c.measureText(cur + ch).width > maxW) { out.push(cur); cur = ch; if (out.length >= maxLines) break; }
    else cur += ch;
  }
  if (out.length < maxLines && cur) out.push(cur);
  return out.slice(0, maxLines);
}

function drawChinaPoster(cv, info) {
  cv.width = 720; cv.height = 405;
  const c = cv.getContext('2d'), W = cv.width, H = cv.height;
  const serif = '"Songti SC","STSong","SimSun","Noto Serif CJK SC",serif';
  const sans = '"PingFang SC","Microsoft YaHei",system-ui,sans-serif';

  // deep indigo paper
  const g = c.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#0b1c36'); g.addColorStop(0.55, '#09162c'); g.addColorStop(1, '#160f24');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  // deterministic star dust
  let seed = 20261205;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 90; i++) { const x = 20 + rnd() * (W - 40), y = 20 + rnd() * (H - 40); c.fillStyle = `rgba(240,220,170,${0.12 + rnd() * 0.4})`; c.fillRect(x, y, rnd() > 0.8 ? 2 : 1.2, rnd() > 0.8 ? 2 : 1.2); }

  // gold frame
  c.strokeStyle = 'rgba(226,192,116,.75)'; c.lineWidth = 2; c.strokeRect(14, 14, W - 28, H - 28);
  c.strokeStyle = 'rgba(226,192,116,.28)'; c.lineWidth = 1; c.strokeRect(20, 20, W - 40, H - 40);
  c.fillStyle = '#e8c979'; c.font = `600 16px ${serif}`; c.textAlign = 'left'; c.fillText('中国深空 · 山海问天', 38, 48);
  c.textAlign = 'right'; c.font = `500 12px ${sans}`; c.fillStyle = 'rgba(235,210,150,.85)'; c.fillText('TIANWEN · GRAVITY SLING', W - 38, 47);

  // opaque scene panel FIRST so no background text can bleed through it
  const sx = 250, sy = 62, sw = 424, sh = 236;
  c.fillStyle = '#050e20'; c.fillRect(sx, sy, sw, sh);
  c.strokeStyle = 'rgba(226,192,116,.42)'; c.lineWidth = 1.2; c.strokeRect(sx, sy, sw, sh);
  c.save(); c.beginPath(); c.rect(sx + 1, sy + 1, sw - 2, sh - 2); c.clip();
  if (typeof info.drawScene === 'function') info.drawScene(c, sx, sy, sw, sh);
  c.restore();

  // left title block (strictly within x=38..238)
  const leftW = 198;
  c.textAlign = 'left';
  let tsz = 35; c.font = `700 ${tsz}px ${serif}`;
  while (c.measureText(info.title || '山海问天').width > leftW + 4 && tsz > 22) { tsz--; c.font = `700 ${tsz}px ${serif}`; }
  c.fillStyle = '#f7ead0'; c.fillText(info.title || '山海问天', 38, 100);

  c.font = `500 13.5px ${sans}`;
  const subLines = wrapLines(c, info.subtitle || '天问二号', leftW, 2);
  c.fillStyle = '#e3b969';
  subLines.forEach((ln, i) => c.fillText(ln, 38, 126 + i * 20));

  // five-colour stone motif
  const yDots = subLines.length > 1 ? 166 : 153;
  const cols = ['#65d6c4', '#e8b85d', '#d96855', '#7f9be8', '#d8c8a8'];
  cols.forEach((col, i) => { c.fillStyle = col; c.beginPath(); c.arc(45 + i * 20, yDots, 5, 0, Math.PI * 2); c.fill(); });

  // left metric lines
  const lines = info.lines || [];
  const yBase = subLines.length > 1 ? 198 : 193;
  lines.slice(0, 4).forEach((ln, i) => {
    let fs = 14.5; c.font = `500 ${fs}px ${sans}`;
    while (c.measureText(ln).width > leftW && fs > 11) { fs -= 0.5; c.font = `500 ${fs}px ${sans}`; }
    c.fillStyle = i === 0 ? '#8ff0c2' : 'rgba(220,232,248,.92)'; c.fillText(ln, 38, yBase + i * 26);
  });

  // bottom bar + vermilion seal (never overlaps text)
  c.strokeStyle = 'rgba(226,192,116,.25)'; c.beginPath(); c.moveTo(38, 312); c.lineTo(W - 38, 312); c.stroke();
  const bx = W - 108, by = H - 102, bw = 64, bh = 64;
  const capMaxW = (bx - 20) - 38;
  let cFs = 13; c.font = `400 ${cFs}px ${sans}`;
  while (c.measureText(info.caption || '').width > capMaxW && cFs > 10.5) { cFs -= 0.5; c.font = `400 ${cFs}px ${sans}`; }
  c.fillStyle = 'rgba(226,212,180,.9)'; c.fillText(info.caption || '公开任务背景 · 轨道与尺度为游戏化推演', 38, 344);
  c.fillStyle = 'rgba(150,190,225,.78)'; c.font = `400 12px ${sans}`;
  c.fillText('GRAVITY SLING · 山海问天纪念帖', 38, 368);

  // seal (朱砂印)
  c.save(); c.translate(bx + bw / 2, by + bh / 2); c.rotate(-0.06);
  c.fillStyle = '#c93b2e'; c.fillRect(-bw / 2, -bh / 2, bw, bh);
  c.strokeStyle = 'rgba(255,226,205,.85)'; c.lineWidth = 2; c.strokeRect(-bw / 2 + 4, -bh / 2 + 4, bw - 8, bh - 8);
  c.fillStyle = '#fff2e6'; c.font = `700 21px ${serif}`; c.textAlign = 'center';
  const seal = (info.seal || '归壤').slice(0, 4);
  if (seal.length <= 2) { c.fillText(seal, 0, seal.length === 2 ? 7 : 8); }
  else { c.font = `700 17px ${serif}`; c.fillText(seal.slice(0, 2), 0, -5); c.fillText(seal.slice(2), 0, 18); }
  c.restore();
}

module.exports = { drawChinaPoster };
