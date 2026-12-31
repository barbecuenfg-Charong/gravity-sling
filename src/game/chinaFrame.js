'use strict';
/* Safe screen-space frame for 中国深空 custom scenes, measured from the actual visible HUD docks.
 * On PC #readout floats bottom-left above the full-width footer, so we inset from its right edge
 * as well; on touch modes #readout lives inside #bottomDock so its top bounds the canvas. */
function playFrame(ui, r) {
  const W = r.width, H = r.height;
  const vis = e => { if (!e) return false; const cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden'; };
  const el = ui.el, doc = el.topbar ? el.topbar.ownerDocument : document;
  let top = 0, bottom = H, left = 0, right = W;
  const td = doc.querySelector('#topDock'), bd = doc.querySelector('#bottomDock');
  if (td) { const tr = td.getBoundingClientRect(); if (tr.height > 4 && getComputedStyle(td).display !== 'contents') top = Math.max(top, tr.bottom); }
  if (vis(el.topbar)) top = Math.max(top, el.topbar.getBoundingClientRect().bottom);
  for (const cand of [el.controls, el.flightCtl, bd]) {
    if (!vis(cand)) continue;
    const cr = cand.getBoundingClientRect();
    if (cr.height > 4) bottom = Math.min(bottom, cr.top);
  }
  const isTouch = doc.body.classList.contains('m-mode') || doc.body.classList.contains('t-mode');
  if (!isTouch && vis(el.readout)) {
    const rr = el.readout.getBoundingClientRect();
    if (rr.height > 20) left = Math.max(left, rr.right + 14);
  }
  top += 10; bottom -= 12; left += 12; right -= 12;
  if (bottom - top < 120) { top = Math.min(top, 86); bottom = Math.max(bottom, H - 120); }
  if (right - left < 180) { left = 10; right = W - 10; }
  return { x: left, y: top, w: right - left, h: bottom - top, r: right, b: bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}

/** Canvas text with a dark outline halo so it stays readable over bright trajectory lines. */
function haloText(c, txt, x, y, align, font, color, halo) {
  c.save(); c.font = font; c.textAlign = align || 'left'; c.lineJoin = 'round';
  c.lineWidth = 4; c.strokeStyle = halo || 'rgba(4,11,24,.92)'; c.strokeText(txt, x, y);
  c.fillStyle = color || '#e8f2ff'; c.fillText(txt, x, y); c.restore();
}

/** Small dark pill label used for callouts so long text never crowds neighbouring lines. */
function pillText(c, txt, x, y, align, font, color, borderColor) {
  c.save(); c.font = font;
  const tw = c.measureText(txt).width, padX = 8, h = 24;
  const bx = align === 'center' ? x - tw / 2 - padX : align === 'right' ? x - tw - padX * 2 : x;
  const by = y - 16;
  c.fillStyle = 'rgba(5,13,28,.88)'; c.strokeStyle = borderColor || 'rgba(245,200,110,.45)'; c.lineWidth = 1;
  c.beginPath(); if (c.roundRect) c.roundRect(bx, by, tw + padX * 2, h, 3); else c.rect(bx, by, tw + padX * 2, h); c.fill(); c.stroke();
  c.fillStyle = color || '#f7ead0'; c.textAlign = 'left'; c.fillText(txt, bx + padX, by + 16.5);
  c.restore();
  return { x: bx, y: by, w: tw + padX * 2, h };
}

module.exports = { playFrame, haloText, pillText };
