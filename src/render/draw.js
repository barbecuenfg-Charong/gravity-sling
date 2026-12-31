'use strict';
/* Canvas renderer with a 2.5D camera. Planning is a pure top-down view (angles and distances
 * read exactly); in flight the ecliptic is tilted a little for depth. Everything is procedural:
 * stars, planet textures, glow, rings. No image is ever loaded.
 *
 * World units are AU. The camera keeps a rotation (the planning view is locked to the home
 * planet's motion so "up" is always prograde), a zoom in px/AU and a vertical squash `tilt`. */
const { TAU, DEG } = require('../core/units');
const { sincos } = require('../core/dmath');

const hexRgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a == null ? 1 : a})`;
const WHITE = [255, 255, 255], BLACK = [0, 0, 0];

function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 42949676; };
}

const OUTCOME_STYLE = {
  ok: { c: [92, 255, 170], dash: [], label: '逃逸路线' },
  warn: { c: [255, 190, 70], dash: [10, 8], label: '' },
  bad: { c: [255, 96, 96], dash: [4, 7], label: '' },
  info: { c: [120, 200, 255], dash: [3, 7], label: '' },
  plan: { c: [170, 236, 255], dash: [], label: '' },      // relay chapter: this flight's route, no verdict
};

function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 1, H = 1, dpr = 1;
  const cam = { x: 0, y: 0, zoom: 60, tilt: 1, rot: 0 };
  const particles = [], popups = [];
  let flashA = 0, flashC = WHITE, shakeA = 0, reduced = false, time = 0;
  const cache = {};

  function asset(name, make) { if (!cache[name]) cache[name] = make(); return cache[name]; }

  function starTile(seed, count, size, alpha) {
    return asset('stars' + seed, () => {
      const c = document.createElement('canvas');
      c.width = c.height = 1024;
      const g = c.getContext('2d'), rnd = seeded(seed);
      for (let i = 0; i < count; i++) {
        const x = rnd() * 1024, y = rnd() * 1024, w = rnd();
        const col = w < 0.14 ? [255, 214, 170] : w > 0.86 ? [176, 200, 255] : [232, 238, 255];
        g.fillStyle = css(col, (0.25 + rnd() * 0.75) * alpha);
        const s = size * (0.4 + rnd() * 0.9);
        g.beginPath(); g.arc(x, y, s, 0, TAU); g.fill();
        if (rnd() < 0.035 * size) { g.fillStyle = css(col, alpha * 0.22); g.beginPath(); g.arc(x, y, s * 3.4, 0, TAU); g.fill(); }
      }
      return c;
    });
  }

  function glowSprite(inner, outer) {
    return asset('glow' + inner + outer, () => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d');
      const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, inner); gr.addColorStop(0.28, outer); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      return c;
    });
  }

  function jupiterTexture() {
    return asset('jup', () => {
      const c = document.createElement('canvas');
      c.width = 256; c.height = 128;
      const g = c.getContext('2d'), rnd = seeded(11);
      const bands = ['#e8cfa8', '#c99a72', '#f0dcbc', '#b8845e', '#e2c29a', '#c08c66', '#efd9b6', '#a87858', '#e6ccA4'.toLowerCase(), '#c99870'];
      const bh = 128 / bands.length;
      bands.forEach((col, i) => { g.fillStyle = col; g.fillRect(0, i * bh, 256, bh + 1); });
      for (let i = 0; i < 520; i++) {
        g.fillStyle = bands[(rnd() * bands.length) | 0];
        g.globalAlpha = 0.1 + rnd() * 0.22;
        g.fillRect(rnd() * 256, rnd() * 128, 14 + rnd() * 60, 1 + rnd() * 3);
      }
      g.globalAlpha = 1; g.fillStyle = '#c86a4e';
      g.beginPath(); g.ellipse(178, 86, 21, 10, 0, 0, TAU); g.fill();
      g.fillStyle = '#e09070'; g.beginPath(); g.ellipse(178, 86, 13, 6, 0, 0, TAU); g.fill();
      return c;
    });
  }

  function resize(w, h, ratio) {
    W = w; H = h; dpr = ratio;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
  }

  const proj = (x, y) => {
    const dx = x - cam.x, dy = y - cam.y;
    const c = Math.cos(cam.rot), s = Math.sin(cam.rot);
    const X = dx * c - dy * s, Y = dx * s + dy * c;
    return [W / 2 + X * cam.zoom, H / 2 - Y * cam.zoom * cam.tilt];
  };

  function ellipsePath(x, y, r, from, to) {       // a circle lying in the ecliptic plane
    const [sx, sy] = proj(x, y);
    ctx.beginPath();
    ctx.ellipse(sx, sy, Math.max(0.5, r * cam.zoom), Math.max(0.5, r * cam.zoom * cam.tilt), 0, from || 0, to == null ? TAU : to);
    return [sx, sy];
  }

  function line(points, width, color, dash, offset) {
    if (points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.lineWidth = width; ctx.strokeStyle = color; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.setLineDash(dash || []);
    if (offset) ctx.lineDashOffset = offset;
    ctx.stroke();
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
  }

  function glowPath(points, color, width, dash, offset) {
    line(points, width * 3.6, css(color, 0.13), dash, offset);
    line(points, width * 1.9, css(color, 0.22), dash, offset);
    line(points, width, css(mix(color, WHITE, 0.55), 0.95), dash, offset);
  }

  function label(text, sx, sy, color, align, font) {
    ctx.font = font || '600 12px ' + FONT;
    ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.2; ctx.strokeStyle = 'rgba(4,7,16,.82)'; ctx.lineJoin = 'round';
    ctx.strokeText(text, sx, sy);
    ctx.fillStyle = color; ctx.fillText(text, sx, sy);
  }

  const FONT = '"PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';

  // ------------------------------------------------------------------ background
  function background() {
    const g = ctx.createRadialGradient(W * 0.42, H * 0.5, 0, W * 0.42, H * 0.5, Math.max(W, H) * 0.8);
    g.addColorStop(0, '#0b1226'); g.addColorStop(0.55, '#060a17'); g.addColorStop(1, '#02040b');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // milky way: a soft tilted band
    ctx.save();
    ctx.translate(W * 0.5, H * 0.5); ctx.rotate(-0.5);
    const mg = ctx.createLinearGradient(0, -H * 0.22, 0, H * 0.22);
    mg.addColorStop(0, 'rgba(120,140,200,0)'); mg.addColorStop(0.5, 'rgba(150,165,225,.075)'); mg.addColorStop(1, 'rgba(120,140,200,0)');
    ctx.fillStyle = mg; ctx.fillRect(-W, -H * 0.22, W * 2, H * 0.44);
    ctx.restore();
    const layer = (tile, par) => {
      const pat = ctx.createPattern(tile, 'repeat');
      ctx.save();
      const ox = (-cam.x * cam.zoom * par) % 1024, oy = (cam.y * cam.zoom * cam.tilt * par) % 1024;
      ctx.translate(ox, oy);
      ctx.fillStyle = pat; ctx.fillRect(-1024, -1024, W + 2048, H + 2048);
      ctx.restore();
    };
    layer(starTile(7, 620, 1.15, 0.9), 0.012);
    layer(starTile(23, 300, 1.7, 1), 0.03);
  }

  // ------------------------------------------------------------------ world
  function drawOrbits(view) {
    if (view.hideOrbits) return;                 // local close-up diagram: heliocentric arcs are huge off-screen noise
    for (const rec of view.bodies) {
      if (!rec.b.a || rec.mark || rec.b.isStatic) continue;   // the mark is the same planet, already drawn; a door does not orbit
      const hot = view.focusBody === rec.b.id;
      ellipsePath(0, 0, rec.b.a);
      ctx.lineWidth = 1;
      ctx.strokeStyle = hot ? 'rgba(150,205,255,.5)' : rec.ghost ? 'rgba(120,160,210,.09)' : 'rgba(120,160,210,.22)';
      ctx.stroke();
    }
  }

  function drawRings(view) {
    for (const rec of view.bodies) {
      const b = rec.b;
      if (!b.soi || rec.ghost) continue;            // background planets have no pull in this level
      const tint = hexRgb(b.tint);
      const [sx, sy] = proj(rec.x, rec.y);
      const rx = b.soi * cam.zoom;
      if (sx < -rx * 1.2 || sx > W + rx * 1.2 || sy < -rx * 1.2 || sy > H + rx * 1.2) continue;
      // soft interior that brightens toward the planet
      ctx.save();
      ctx.translate(sx, sy); ctx.scale(1, cam.tilt);
      const gr = ctx.createRadialGradient(0, 0, Math.max(1, b.r * cam.zoom), 0, 0, rx);
      const active = view.zoneBody === b.id;
      gr.addColorStop(0, css(tint, active ? 0.34 : 0.2));
      gr.addColorStop(0.55, css(tint, active ? 0.13 : 0.07));
      gr.addColorStop(1, css(tint, 0));
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(0, 0, rx, 0, TAU); ctx.fill();
      ctx.restore();
      ellipsePath(rec.x, rec.y, b.soi);
      ctx.setLineDash([5, 7]); ctx.lineWidth = 1;
      ctx.strokeStyle = css(mix(tint, WHITE, 0.35), active ? 0.95 : 0.6);
      ctx.stroke(); ctx.setLineDash([]);
      // the "sweet spot": the half of the ring behind the planet's motion (tutorial levels)
      if (view.hintZone === b.id) {
        const a = Math.atan2(rec.vy, rec.vx) + cam.rot;
        const pts = [];
        for (let k = 0; k <= 40; k++) {
          const th = a + Math.PI / 2 + (Math.PI * k) / 40;
          pts.push(proj(rec.x + b.soi * 0.97 * Math.cos(th), rec.y + b.soi * 0.97 * Math.sin(th)));
        }
        const pulse = 0.14 + 0.07 * Math.sin(time * 2.4);
        ctx.beginPath(); ctx.moveTo(sx, sy);
        pts.forEach(p => ctx.lineTo(p[0], p[1]));
        ctx.closePath();
        ctx.fillStyle = css([120, 255, 190], pulse); ctx.fill();
        line(pts, 2, css([150, 255, 205], 0.85), [2, 9]);
        const [hx, hy] = proj(rec.x + Math.cos(a) * -b.soi * 0.5, rec.y + Math.sin(a) * -b.soi * 0.5);
        label('从这背后绕过去', hx, hy, css([170, 255, 215], 0.8 + 0.2 * Math.sin(time * 2.4)), 'center', '700 13px ' + FONT);
      }
    }
  }

  /** A centred body label, skipped when it would sit on one already placed this frame: zoomed far
   *  out, the inner planets crowd around the Sun and their names used to print over each other. */
  const placedLabels = [];
  function bodyLabel(text, x, y, color, font) {
    const w = text.length * 12 + 14, r = [x - w / 2, y - 8, x + w / 2, y + 8];
    for (const p of placedLabels) if (r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1]) return false;
    placedLabels.push(r);
    label(text, x, y, color, 'center', font);
    return true;
  }

  /** A black hole as the picture everyone knows: a black shadow with a thin bright rim, a flat
   *  accretion disk seen a little from above, and the far side of that disk lensed into an arc over
   *  the top. `R` is the drawn horizon (what you see is the shadow), `disk` the outer edge of the
   *  glowing plasma — which is where a probe dies, so it is drawn as the boundary it is.
   *  While the player is aiming, everything is true to scale: the line must be seen to clear the
   *  disk or not. Elsewhere a tiny hole grows into an icon, so it never shrinks to a dot. */
  function drawBlackHole(sx, sy, b, exact) {
    const R0 = b.r * cam.zoom, D0 = b.disk * cam.zoom;
    const k = exact ? 1 : Math.max(R0 < 8 ? 8 / R0 : 1, D0 < 20 ? 20 / D0 : 1);
    const R = R0 * k, D = Math.max(D0 * k, R * 2.3), tilt = cam.tilt, inR = R * 1.14;
    // warmth that reaches well past the disk
    const g = Math.max(D * 1.7, 70);
    ctx.drawImage(glowSprite('rgba(255,196,130,.55)', 'rgba(255,110,40,.17)'), sx - g, sy - g, g * 2, g * 2);
    const diskPath = () => {                          // in the plane: the band between the shadow and the disk's edge
      ctx.beginPath(); ctx.arc(0, 0, D * 1.04, 0, TAU); ctx.moveTo(inR, 0); ctx.arc(0, 0, inR, 0, TAU, true);
    };
    const diskHalf = front => {
      ctx.save();
      ctx.beginPath(); ctx.rect(sx - D * 1.4, front ? sy : sy - D * 1.4, D * 2.8, D * 1.4); ctx.clip();
      ctx.translate(sx, sy); ctx.scale(1, tilt);
      const rg = ctx.createRadialGradient(0, 0, inR, 0, 0, D * 1.04);   // white-hot at the rim of the shadow, dark red at the edge
      rg.addColorStop(0, 'rgba(255,252,240,1)'); rg.addColorStop(0.1, 'rgba(255,232,170,.97)');
      rg.addColorStop(0.32, 'rgba(255,176,88,.82)'); rg.addColorStop(0.62, 'rgba(224,104,46,.5)');
      rg.addColorStop(1, 'rgba(120,40,30,0)');
      diskPath(); ctx.fillStyle = rg; ctx.fill('evenodd');
      if (D > 30) {                                   // matter going round: brighter arcs sliding along
        for (let i = 0; i < 10; i++) {
          const a0 = time * (0.9 - 0.06 * i) + i * 0.7, f = (i + 0.5) / 10;
          ctx.beginPath(); ctx.arc(0, 0, inR + (D - inR) * f, a0, a0 + 0.35 + 0.1 * (i % 4));
          ctx.lineWidth = (D - inR) * 0.055;
          ctx.strokeStyle = css([255, 252, 240], (front ? 0.42 : 0.18) * (0.55 + 0.45 * Math.sin(i * 1.9 + time * 1.3)));
          ctx.stroke();
        }
      }
      // one side of the disk is coming at us and shines brighter (Doppler beaming)
      const dg = ctx.createLinearGradient(-D, 0, D, 0);
      dg.addColorStop(0, 'rgba(255,248,230,.34)'); dg.addColorStop(0.5, 'rgba(0,0,0,0)'); dg.addColorStop(1, 'rgba(0,0,0,.42)');
      diskPath(); ctx.fillStyle = dg; ctx.fill('evenodd');
      ctx.restore();
    };
    diskHalf(false);                                  // the far side of the disk, behind the hole
    // light from the disk's far side, bent over the top of the shadow (gravitational lensing)
    const hr = R * 1.2, seg = 48;
    for (let i = 0; i < seg; i++) {
      const a0 = Math.PI + (Math.PI * i) / seg, up = Math.max(0, -Math.sin(a0 + Math.PI / seg));   // 1 at the top, 0 at the bottom
      ctx.beginPath(); ctx.arc(sx, sy, hr + R * 0.08 * up, a0, a0 + (Math.PI * 2) / seg + 0.012);
      ctx.lineWidth = R * (0.06 + 0.2 * up);
      ctx.strokeStyle = css(mix([255, 150, 80], [255, 248, 228], up), 0.3 + 0.7 * up);
      ctx.stroke();
    }
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.fill();          // the shadow
    ctx.lineWidth = Math.max(0.8, R * 0.03); ctx.strokeStyle = 'rgba(255,244,224,.95)';        // the photon ring
    ctx.beginPath(); ctx.arc(sx, sy, R * 1.01, 0, TAU); ctx.stroke();
    diskHalf(true);                                   // the near side of the disk, in front
    // the edge of the disk is the edge of the mission: a boundary, like the Sun's corona
    ctx.save(); ctx.translate(sx, sy); ctx.scale(1, tilt);
    ctx.beginPath(); ctx.arc(0, 0, D, 0, TAU);
    ctx.setLineDash([3, 5]); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,170,110,.5)'; ctx.stroke(); ctx.setLineDash([]);
    ctx.restore();
    return { R, D };
  }

  /** A wormhole mouth: a dark lens with light sliding into it. */
  function drawWormhole(sx, sy, b) {
    const R = Math.max(b.r * cam.zoom, 8);
    const gr = Math.max(R * 3.2, 30);
    ctx.drawImage(glowSprite('rgba(190,230,255,.85)', 'rgba(110,170,255,.28)'), sx - gr, sy - gr, gr * 2, gr * 2);
    const cg = ctx.createRadialGradient(sx - R * 0.3, sy - R * 0.3, R * 0.05, sx, sy, R);
    cg.addColorStop(0, '#02040c'); cg.addColorStop(0.6, '#06122a'); cg.addColorStop(0.9, '#2a5fb8'); cg.addColorStop(1, '#bfe4ff');
    ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.fill();
    for (let i = 0; i < 3; i++) {                     // rings of light falling into the mouth
      const f = (time * 0.3 + i / 3) % 1, rr = R * (2.5 - 1.5 * f);
      ctx.beginPath(); ctx.arc(sx, sy, rr, 0, TAU);
      ctx.lineWidth = 1.2; ctx.strokeStyle = css([170, 220, 255], 0.1 + 0.7 * (1 - f)); ctx.stroke();
    }
    if (R > 7) {
      ctx.save(); ctx.translate(sx, sy); ctx.rotate(time * 0.5);
      for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.arc(0, 0, R * (0.3 + 0.14 * i), i * 1.26, i * 1.26 + 2.2); ctx.lineWidth = 1; ctx.strokeStyle = css([200, 235, 255], 0.4 - 0.06 * i); ctx.stroke(); }
      ctx.restore();
    }
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(200,236,255,.85)';
    ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.stroke();
    return R;
  }

  function drawBody(rec, view) {
    const b = rec.b;
    const [sx, sy] = proj(rec.x, rec.y);
    let R = b.r * cam.zoom * (rec.mag || 1);          // relay chapter: drawn larger than its hit radius (rec.mag)
    if (sx < -R - 160 || sx > W + R + 160 || sy < -R - 160 || sy > H + R + 160) return;
    const tint = hexRgb(b.tint);
    // background planets fade out under the top bar: a sliver behind the mission chip reads as a glitch
    let ghostA = 1;
    if (rec.ghost) { ghostA = Math.max(0, Math.min(1, (sy - R - 44) / 40)); if (ghostA <= 0) return; }
    ctx.globalAlpha = rec.ghost ? 0.42 * ghostA : 1;
    const onScreen = sx > 56 && sx < W - 56;         // labels are centred: a cut-off label at the rim is noise
    if (rec.mark) {                                // the target's place at the shown moment (it has slid on to the meeting point)
      const R0 = Math.max(b.r * cam.zoom, 5), al = 0.85 * (rec.markA || 1) * ghostA;
      ctx.globalAlpha = 1;
      ctx.setLineDash([4, 4]); ctx.lineWidth = 1.2; ctx.strokeStyle = css(tint, al);
      ctx.beginPath(); ctx.arc(sx, sy, R0, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      if (view.labels && view.nowCaption && onScreen) bodyLabel(view.nowCaption, sx, sy + R0 + 13, css(mix(tint, WHITE, 0.4), 0.9 * al), '400 11px ' + FONT);
      return;
    }
    if (!b.a) {                                    // the Sun, or what everything orbits instead
      if (b.blackHole) {
        const { R, D } = drawBlackHole(sx, sy, b, view.exact);
        ctx.globalAlpha = 1;
        if (view.labels && onScreen) {
          if (bodyLabel(b.name, sx, sy - Math.max(R, D * cam.tilt) - 13, 'rgba(255,214,170,.95)')) {
            if (D > 50) bodyLabel('吸积盘 · 碰到即毁', sx, sy + D * cam.tilt + 13, 'rgba(255,190,150,.85)', '400 11px ' + ' ' + FONT);
          }
        }
        return [sx, sy, R];
      }
      const glow = glowSprite('rgba(255,236,190,.95)', 'rgba(255,170,70,.32)');
      const gr = Math.max(R * 3.8, 84);
      ctx.drawImage(glow, sx - gr, sy - gr, gr * 2, gr * 2);
      const cg = ctx.createRadialGradient(sx, sy, 0, sx, sy, R);
      cg.addColorStop(0, '#fffdf2'); cg.addColorStop(0.6, '#ffe9a8'); cg.addColorStop(1, '#ffb648');
      ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.fill();
      ellipsePath(0, 0, b.r);
      ctx.setLineDash([3, 5]); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,140,90,.7)'; ctx.stroke(); ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      if (view.labels && R > 3.5 && onScreen) bodyLabel(b.name, sx, sy - R * cam.tilt - 13, 'rgba(255,225,170,.95)');
      if (view.labels && R > 9 && onScreen) bodyLabel('日冕高温区', sx, sy + R * cam.tilt + 13, 'rgba(255,190,150,.85)');
      return;
    }
    if (b.wormhole) {                              // a door: no surface, no day side
      const wr = drawWormhole(sx, sy, b);
      ctx.globalAlpha = 1;
      if (view.labels && onScreen) bodyLabel(b.name, sx, sy + wr + 13, css(mix(hexRgb(b.tint), WHITE, 0.5), 0.95));
      if (view.zoneBody === b.id) { ellipsePath(rec.x, rec.y, b.r); ctx.setLineDash([4, 4]); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(150,220,255,.9)'; ctx.stroke(); ctx.setLineDash([]); }
      return [sx, sy, wr];
    }
    const tiny = R < 3;
    R = Math.max(R, 2.4);
    // a planet drawn at its true hit radius (the relay chapter) is small on purpose: a soft halo makes
    // it findable without moving its edge
    if (rec.glow && R < 30) {
      const gl = glowSprite(css(mix(tint, WHITE, 0.4), 0.5), css(tint, 0.14)), gr = R * 3.4;
      ctx.drawImage(gl, sx - gr, sy - gr, gr * 2, gr * 2);
    }
    // light comes from the Sun
    const dx = -rec.x, dy = -rec.y, dl = Math.hypot(dx, dy) || 1;
    const lx = (dx / dl), ly = -(dy / dl) * cam.tilt;
    if (b.ring) {                                  // Saturn: back half of the rings first
      drawRing(sx, sy, R, tint, Math.PI, TAU);
    }
    const g = ctx.createRadialGradient(sx + lx * R * 0.55, sy + ly * R * 0.55, R * 0.08, sx, sy, R);
    g.addColorStop(0, css(mix(tint, WHITE, 0.55)));
    g.addColorStop(0.55, css(tint));
    g.addColorStop(1, css(mix(tint, BLACK, 0.82)));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.fill();
    if (b.bands && R > 5) {                        // Jupiter: bands and the great red spot
      ctx.save();
      ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.clip();
      const tex = jupiterTexture();
      ctx.globalAlpha = 0.62;
      ctx.drawImage(tex, sx - R, sy - R, R * 2, R * 2);
      const sh = ctx.createLinearGradient(sx + lx * R, sy + ly * R, sx - lx * R, sy - ly * R);
      sh.addColorStop(0, 'rgba(255,255,255,.22)'); sh.addColorStop(0.5, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,.72)');
      ctx.globalAlpha = 1; ctx.fillStyle = sh; ctx.fillRect(sx - R, sy - R, R * 2, R * 2);
      ctx.restore();
    } else if (b.home && R > 5) {                  // Earth: a few continents and cloud streaks
      ctx.save();
      ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.clip();
      const rnd = seeded(5);
      ctx.fillStyle = 'rgba(92,170,96,.85)';
      for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.ellipse(sx + (rnd() - 0.5) * R * 1.5, sy + (rnd() - 0.5) * R * 1.5, R * (0.14 + rnd() * 0.2), R * (0.09 + rnd() * 0.13), rnd() * 3, 0, TAU); ctx.fill(); }
      ctx.fillStyle = 'rgba(255,255,255,.28)';
      for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.ellipse(sx + (rnd() - 0.5) * R * 1.7, sy + (rnd() - 0.5) * R * 1.7, R * (0.2 + rnd() * 0.25), R * 0.045, rnd() * 0.6 - 0.3, 0, TAU); ctx.fill(); }
      const sh = ctx.createLinearGradient(sx + lx * R, sy + ly * R, sx - lx * R, sy - ly * R);
      sh.addColorStop(0, 'rgba(255,255,255,.16)'); sh.addColorStop(0.5, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,.7)');
      ctx.fillStyle = sh; ctx.fillRect(sx - R, sy - R, R * 2, R * 2);
      ctx.restore();
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = css(mix(tint, WHITE, 0.6), 0.5);
    ctx.beginPath(); ctx.arc(sx, sy, R, 0, TAU); ctx.stroke();
    if (b.ring) drawRing(sx, sy, R, tint, 0, Math.PI);
    if (tiny) {                                    // locator ring: the body itself is only a few px
      ctx.setLineDash([2, 4]); ctx.lineWidth = 1; ctx.strokeStyle = css(tint, 0.8);
      ctx.beginPath(); ctx.arc(sx, sy, 8, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
    }
    if (view.zoneBody === b.id) {                  // true collision boundary while we are inside the ring
      ellipsePath(rec.x, rec.y, b.r);
      ctx.setLineDash([4, 4]); ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255,120,120,.9)'; ctx.stroke(); ctx.setLineDash([]);
    }
    if (view.labels && R > 2.3 && !rec.ghost && !rec.nameless && onScreen) {   // background planets stay nameless: nothing to aim at
      const ly2 = sy + R + 12;
      if (bodyLabel(b.name, sx, ly2, css(mix(tint, WHITE, 0.7), 0.95))) {
        if (rec.arrived > 0.5) bodyLabel('到达时在这里', sx, ly2 + 17, 'rgba(150,180,215,.9)', '400 11px ' + FONT);   // drawn where the route meets it
        else if (view.showSpeed) label(b.kms.toFixed(1) + ' km/s', sx, ly2 + 14, 'rgba(150,180,215,.8)', 'center', '400 11px ' + FONT);
      }
    }
    ctx.globalAlpha = 1;
    return [sx, sy, R];
  }

  function drawRing(sx, sy, R, tint, a0, a1) {
    ctx.save();
    ctx.translate(sx, sy); ctx.rotate(-0.36); ctx.scale(1, 0.34);
    for (const [k, w, al] of [[2.15, 0.16, 0.5], [1.86, 0.2, 0.8], [1.62, 0.16, 0.42], [1.4, 0.08, 0.6]]) {
      ctx.beginPath(); ctx.arc(0, 0, R * k, a0 - Math.PI / 2, a1 - Math.PI / 2);
      ctx.lineWidth = R * w; ctx.strokeStyle = css(mix(tint, WHITE, 0.25), al);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ------------------------------------------------------------------ paths
  function pathPoints(tr, i0, i1, maxPts) {
    const n = Math.max(1, Math.floor(i1 - i0)), stride = Math.max(1, Math.floor(n / (maxPts || 420)));
    const pts = [];
    for (let i = 0; i <= n; i += stride) pts.push(proj(tr.X[i0 + i], tr.Y[i0 + i]));
    if ((n % stride) !== 0) pts.push(proj(tr.X[i0 + n], tr.Y[i0 + n]));
    return pts;
  }

  function drawTrail(tr, upto) {
    if (!tr || upto < 2) return;
    const n = Math.floor(upto);
    const cuts = [0, Math.floor(n * 0.55), Math.floor(n * 0.82), n];
    const style = [[1.4, 0.3], [2, 0.58], [2.8, 0.95]];
    for (let k = 0; k < 3; k++) {
      const pts = pathPoints(tr, cuts[k], cuts[k + 1], 180);
      const col = [150, 232, 255];
      line(pts, style[k][0] * 3.2, css(col, style[k][1] * 0.14));
      line(pts, style[k][0], css(mix(col, WHITE, 0.4), style[k][1]));
    }
  }

  function drawPreview(view) {
    const pv = view.preview;
    if (!pv || !pv.tr || pv.tr.n < 2) return;
    const tr = pv.tr, st = OUTCOME_STYLE[pv.kind] || OUTCOME_STYLE.info;
    // Beyond what is known nothing is drawn: what happens inside the target's ring is the puzzle.
    // (The line used to run on to the end of the flight and give the answer away.)
    const from = pv.from || 0, fadeFrom = pv.limitIndex != null ? pv.limitIndex : null;
    const i1 = fadeFrom != null ? Math.max(from + 1, Math.min(tr.n - 1, fadeFrom)) : tr.n - 1;
    const pts = pathPoints(tr, from, i1, 520);      // a mid-course preview starts where the burn happens
    const t = time * 46;
    glowPath(pts, st.c, 2, st.dash.length ? [11, 8] : [], -t);
    const head = pts[pts.length - 1];
    const hx = tr.X[i1], hy = tr.Y[i1];
    if (pv.kind === 'bad') {                       // crash cross at the end of the line
      const [cx, cy] = proj(hx, hy);
      ctx.lineWidth = 3; ctx.strokeStyle = css([255, 110, 110], 1);
      ctx.beginPath(); ctx.moveTo(cx - 7, cy - 7); ctx.lineTo(cx + 7, cy + 7); ctx.moveTo(cx + 7, cy - 7); ctx.lineTo(cx - 7, cy + 7); ctx.stroke();
    } else if (pv.endMark) {
      const [cx, cy] = proj(hx, hy);
      ctx.lineWidth = 2; ctx.strokeStyle = css(st.c, 0.95);
      ctx.beginPath(); ctx.arc(cx, cy, 6, 0, TAU); ctx.stroke();
      ctx.fillStyle = css(st.c, 0.9); ctx.beginPath(); ctx.arc(cx, cy, 2.2, 0, TAU); ctx.fill();
    }
    if (fadeFrom != null) {                        // range-limited prediction: a fading fan beyond
      const k = Math.max(1, Math.min(tr.n - 2, fadeFrom));
      const i0 = Math.max(0, k - 40);
      const pts2 = pathPoints(tr, i0, k, 60);
      for (let j = 0; j < 5; j++) line(pts2, 2.6 - j * 0.35, css(mix(st.c, WHITE, 0.3), 0.5 - j * 0.09));
      const [ex, ey] = proj(tr.X[k], tr.Y[k]);
      const vx0 = tr.X[k] - tr.X[k - 1], vy0 = tr.Y[k] - tr.Y[k - 1];
      const cr = Math.cos(cam.rot), sr = Math.sin(cam.rot);
      const ang = Math.atan2(-(vx0 * sr + vy0 * cr) * cam.tilt, vx0 * cr - vy0 * sr);
      ctx.save(); ctx.translate(ex, ey); ctx.rotate(ang);
      const fg = ctx.createLinearGradient(0, 0, 120, 0);
      fg.addColorStop(0, css(st.c, 0.3)); fg.addColorStop(1, css(st.c, 0));
      ctx.fillStyle = fg;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(120, -26); ctx.lineTo(120, 26); ctx.closePath(); ctx.fill();
      ctx.restore();
      label(pv.label || '超出测控距离', ex + 8, ey - 16, 'rgba(150,180,215,.85)');
    }
    void head;
  }

  function drawProbe(view) {
    const p = view.probe;
    if (!p) return;
    const [sx, sy] = proj(p.x, p.y);
    const glow = glowSprite('rgba(220,252,255,.95)', 'rgba(120,220,255,.3)');
    const gr = p.zone ? 26 : 18;
    ctx.drawImage(glow, sx - gr, sy - gr, gr * 2, gr * 2);
    const ang = Math.atan2(-p.vy * cam.tilt, p.vx) + cam.rot;
    ctx.save(); ctx.translate(sx, sy); ctx.rotate(ang);
    if (p.burn) {
      const f = 12 + Math.random() * 10;
      const fg = ctx.createLinearGradient(-6, 0, -6 - f, 0);
      fg.addColorStop(0, 'rgba(255,240,200,.95)'); fg.addColorStop(1, 'rgba(255,120,40,0)');
      ctx.fillStyle = fg;
      ctx.beginPath(); ctx.moveTo(-6, -3.2); ctx.lineTo(-6 - f, 0); ctx.lineTo(-6, 3.2); ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = '#eafcff'; ctx.strokeStyle = 'rgba(90,200,255,.9)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-6, -5); ctx.lineTo(-3, 0); ctx.lineTo(-6, 5); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
    if (view.corr) {                               // correction handle
      ctx.setLineDash([3, 4]); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,220,140,.9)';
      ctx.beginPath(); ctx.arc(sx, sy, Math.max(0.5, view.corr.maxPx), 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255,225,150,.95)';
      ctx.beginPath(); ctx.arc(sx + view.corr.dx, sy + view.corr.dy, 5, 0, TAU); ctx.fill();
      line([[sx, sy], [sx + view.corr.dx, sy + view.corr.dy]], 2.2, 'rgba(255,225,150,.95)');
    }
    if (view.retro) {                              // brake indicator at a capture checkpoint
      // view.retro is the brake direction in world axes, against the velocity relative to the planet
      const ra = Math.atan2(view.retro[1], view.retro[0]) + cam.rot;
      const ux = Math.cos(ra), uy = -Math.sin(ra) * cam.tilt;        // on screen (y points down)
      const len = 74, ex = sx + ux * len, ey = sy + uy * len;
      const pulse = 0.7 + 0.3 * Math.sin(time * 5);
      line([[sx + ux * 16, sy + uy * 16], [ex, ey]], 3, `rgba(255,120,90,${pulse})`);
      ctx.save(); ctx.translate(ex, ey); ctx.rotate(Math.atan2(uy, ux));
      ctx.fillStyle = `rgba(255,130,100,${pulse})`;
      ctx.beginPath(); ctx.moveTo(-12, -8); ctx.lineTo(2, 0); ctx.lineTo(-12, 8); ctx.closePath(); ctx.fill();
      ctx.restore();
      label('点火制动', (sx + ex) / 2, (sy + ey) / 2 - 12, 'rgba(255,170,140,.95)', 'center');
    }
    if (view.await && !view.corr) {                 // mid-course window: the probe is the thing to grab
      const pr = 20 + 5 * Math.sin(time * 3.2), pulse = 0.6 + 0.3 * Math.sin(time * 3.2);
      ctx.lineWidth = 1.8; ctx.strokeStyle = `rgba(255,225,150,${pulse})`;
      ctx.beginPath(); ctx.arc(sx, sy, pr, 0, TAU); ctx.stroke();
      label('拖动或按 B · 修正', sx + 32, sy + 4, 'rgba(255,232,180,.95)', 'left', '600 13px ' + FONT);
    }
    return [sx, sy];
  }

  function drawAim(view) {
    const a = view.aim;
    if (!a) return;
    const [ex, ey] = proj(a.x, a.y);
    const blen = Math.hypot(a.dx, a.dy);
    // fuel reach: every burn the rocket can afford (solid line — gravity rings are dashed)
    const rg = ctx.createRadialGradient(ex, ey, a.fuelR * 0.5, ex, ey, a.fuelR);
    rg.addColorStop(0, 'rgba(120,180,255,0)'); rg.addColorStop(1, 'rgba(120,180,255,.085)');
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(ex, ey, a.fuelR, 0, TAU); ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(150,200,255,.4)';
    ctx.beginPath(); ctx.arc(ex, ey, a.fuelR, 0, TAU); ctx.stroke();
    if (a.dv <= 0.01) {                            // "grab me": the only interactive thing on screen
      const pr = 17 + 4 * Math.sin(time * 3.2);
      ctx.lineWidth = 1.6; ctx.strokeStyle = `rgba(234,252,255,${0.55 + 0.3 * Math.sin(time * 3.2)})`;
      ctx.beginPath(); ctx.arc(ex, ey, pr, 0, TAU); ctx.stroke();
      label('按住拖动', ex + 30, ey + 4, 'rgba(220,245,255,.92)', 'left', '600 13px ' + FONT);
    }
    // prograde guide: which way the home planet is moving (it always reaches past the burn arrow).
    // An issued, locked plan has nothing to aim, so the guide (and its label) stays out of the way.
    // Where the level fixes the direction, the guide is that direction: the drag only sets the speed.
    if (!a.locked) {
      const up = Math.max(46, blen + 24);
      if (a.fixedDir != null) {
        const fa = a.fixedDir * Math.PI / 180, ux = Math.sin(fa), uy = -Math.cos(fa);
        const tx = ex + ux * up, ty = ey + uy * up;
        line([[ex + ux * 13, ey + uy * 13], [tx, ty]], 1.6, 'rgba(130,200,255,.8)', [5, 5]);
        ctx.fillStyle = 'rgba(150,210,255,.95)';
        ctx.save(); ctx.translate(tx, ty); ctx.rotate(Math.atan2(uy, ux));
        ctx.beginPath(); ctx.moveTo(9, 0); ctx.lineTo(-2, -6); ctx.lineTo(-2, 6); ctx.closePath(); ctx.fill();
        ctx.restore();
        label(a.guide || '出洞方向', tx + 12, ty - 12, 'rgba(160,215,255,.92)');
      } else {
        line([[ex, ey - 13], [ex, ey - up]], 1.6, 'rgba(130,200,255,.8)', [5, 5]);
        ctx.fillStyle = 'rgba(150,210,255,.95)';
        ctx.beginPath(); ctx.moveTo(ex, ey - up - 9); ctx.lineTo(ex - 6, ey - up + 2); ctx.lineTo(ex + 6, ey - up + 2); ctx.closePath(); ctx.fill();
        label(a.guide || '地球公转方向', ex + 10, ey - up - 12, 'rgba(160,215,255,.92)');
      }
    }
    if (blen > 1) {                                // the burn
      const fuel = a.fuelKms > 0 ? a.dv / a.fuelKms : 0;
      const col = a.valid === false ? [255, 110, 110] : mix([255, 214, 120], [255, 120, 70], Math.min(1, fuel * 0.9));
      const tx = ex + a.dx, ty = ey + a.dy, ang = Math.atan2(a.dy, a.dx);
      line([[ex, ey], [tx, ty]], 9, css(col, 0.16));
      line([[ex, ey], [tx, ty]], 3.4, css(col, 0.95));
      ctx.save(); ctx.translate(tx, ty); ctx.rotate(ang);
      ctx.fillStyle = css(mix(col, WHITE, 0.4), 1);
      ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-5, -7.5); ctx.lineTo(-1, 0); ctx.lineTo(-5, 7.5); ctx.closePath(); ctx.fill();
      ctx.restore();
      // the number sits beside the finger tip: length = speed
      const px = -Math.sin(ang), py = Math.cos(ang);
      label(a.dv.toFixed(1) + ' km/s', tx + Math.cos(ang) * 16 + px * 22, ty + Math.sin(ang) * 16 + py * 22, css(mix(col, WHITE, 0.6), 1), 'center', '700 14px ' + FONT);
    }
    // launch pad marker
    ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(220,245,255,.9)';
    ctx.beginPath(); ctx.arc(ex, ey, 6.5, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#eafcff'; ctx.beginPath(); ctx.arc(ex, ey, 3, 0, TAU); ctx.fill();
  }

  // ------------------------------------------------------------------ relay chapter
  const SC2 = { s: 0, c: 1 };
  /** A flight (any trajectory) as screen points. `rel` = { b, x, y }: in the company of that body —
   *  every point is moved by where the body was at that sample's own time, so two flights made on
   *  different launch days can be compared where they passed it. */
  function flightPoints(f, rel) {
    const tr = f.tr, i0 = f.from || 0, i1 = Math.min(tr.n - 1, f.to != null ? f.to : tr.n - 1);
    if (i1 - i0 < 1) return [];
    const n = i1 - i0, stride = Math.max(1, Math.floor(n / (f.maxPts || 520))), pts = [];
    for (let i = 0; i <= n; i += stride) {
      const k = i0 + i;
      if (!rel) { pts.push(proj(tr.X[k], tr.Y[k])); continue; }
      sincos(rel.b.phase0 + rel.b.omega * (tr.launchDay / 365.25 + (tr.outcome && k === tr.n - 1 ? tr.outcome.t : k * tr.dt)), SC2);
      pts.push(proj(rel.x + tr.X[k] - rel.b.a * SC2.c, rel.y + tr.Y[k] - rel.b.a * SC2.s));
    }
    return pts;
  }
  function drawFlight(f, rel) {
    const pts = flightPoints(f, rel);
    if (pts.length < 2) return null;
    if (f.glow) glowPath(pts, f.color, f.width || 2.2, f.dash || []);
    else {
      line(pts, (f.width || 1.4) * 2.6, css(f.color, 0.10), f.dash || []);
      line(pts, f.width || 1.4, css(f.color, f.alpha == null ? 0.9 : f.alpha), f.dash || []);
    }
    return pts[pts.length - 1];
  }
  /** Where the label of a circle round the Sun fits on screen: nearest to the bottom of the view. */
  function ringLabelSpot(r) {
    for (const deg of [-90, 90, 0, 180, -45, -135, 45, 135]) {
      const p = proj(r * Math.cos(deg * DEG), r * Math.sin(deg * DEG));
      if (p[0] > 90 && p[0] < W - 90 && p[1] > 70 && p[1] < H - 40) return p;
    }
    return null;
  }
  /** Goals that are not orbits (the relay line, the escape distance), the photo band round a
   *  planet, and earlier flights. */
  function drawRelay(view) {
    for (const g of view.goalRings || []) {
      ellipsePath(0, 0, g.r);
      ctx.setLineDash(g.dash || []); ctx.lineWidth = g.width || 1.6; ctx.strokeStyle = g.color; ctx.stroke(); ctx.setLineDash([]);
      const at = g.label && ringLabelSpot(g.r);
      if (at) label(g.label, at[0], at[1] + (g.labelDy || 16), g.labelColor || g.color, 'center', g.labelFont || '600 12px ' + FONT);
    }
    for (const bd of view.bands || []) {
      const rec = view.bodies.find(r => r.b.id === bd.id);
      if (!rec) continue;
      const tint = bd.color || [232, 207, 150];
      const sp = proj(rec.x, rec.y), sx = sp[0], sy = sp[1];
      // true to scale once the view is close enough to see it; further out it is an icon saying "there is a band here"
      let r0 = bd.r0 * cam.zoom, r1 = bd.r1 * cam.zoom;
      if (r1 < 13) { const k = 15 / r1; r0 *= k; r1 *= k; }
      ctx.save(); ctx.translate(sx, sy); ctx.scale(1, cam.tilt);
      ctx.beginPath(); ctx.arc(0, 0, r1, 0, TAU); ctx.arc(0, 0, r0, 0, TAU, true);
      ctx.fillStyle = css(tint, 0.26); ctx.fill('evenodd');
      ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.strokeStyle = css(mix(tint, WHITE, 0.45), 0.95);
      ctx.beginPath(); ctx.arc(0, 0, r1, 0, TAU); ctx.stroke(); ctx.beginPath(); ctx.arc(0, 0, r0, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      ctx.restore();
      if (bd.label) label(bd.label, sx + r1 * 0.75 + 9, sy + r1 * cam.tilt + 11, css(mix(tint, WHITE, 0.5), 0.95));   // below the band: the prograde arrow owns the space above
    }
    if (view.last) drawFlight(view.last, null);
    if (view.relLines) {
      const rl = view.relLines, rec = view.bodies.find(r => r.b.id === rl.body);
      if (rec) {
        const ends = [];
        for (const f of rl.lines) { const e = drawFlight(f, { b: rec.b, x: rec.x, y: rec.y }); if (e) ends.push(e); }
        if (rl.label && ends.length) label(rl.label, ends[0][0], ends[0][1] - (rl.labelDy || 22), rl.labelColor || 'rgba(170,210,255,.9)', 'center', '600 12px ' + FONT);
      }
    }
  }
  /** The direction handle of the relay chapter: a fixed-length arrow on the probe, a row of detents
   *  along the arc it may turn through, the suggested start, and a knob to drag. */
  function drawHandle(h) {
    const p0 = proj(h.x, h.y), px = p0[0], py = p0[1], len = h.len, col = h.color || [170, 226, 255];
    const s = h.step, major = h.major || 10, many = Math.round((h.max - h.min) / s) > 24;
    const arc = [], a0 = h.min * DEG, a1 = h.max * DEG;
    for (let k = 0; k <= 48; k++) { const a = a0 + (a1 - a0) * k / 48; arc.push([px + Math.sin(a) * len, py + Math.cos(a) * len]); }
    line(arc, 1, css(col, 0.30));
    for (let k = 0; ; k++) {
      const t = h.min + k * s;
      if (t > h.max + 1e-9) break;
      const a = t * DEG, ux = Math.sin(a), uy = Math.cos(a);
      const isStart = Math.abs(t - h.start) < 1e-9;
      const isMajor = isStart || (many ? Math.abs(Math.round(t / major) * major - t) < 1e-9 : true);
      const l = isMajor ? 10 : 5;
      line([[px + ux * (len - l), py + uy * (len - l)], [px + ux * len, py + uy * len]], isMajor ? 2 : 1.2, css(col, isMajor ? 0.95 : 0.45));
      // the two ends of the arc say how far the handle may turn; the detents in between speak for themselves
      if (!h.quiet && (Math.abs(t - h.min) < 1e-9 || Math.abs(t - h.max) < 1e-9)) label((t > 0 ? '+' : '') + Math.round(t) + '°', px + ux * (len + 15), py + uy * (len + 15), css(col, 0.7), 'center', '400 11px ' + FONT);
    }
    if (h.start != null && !(Math.abs(h.start - h.theta) < 1e-9)) {   // where the mission team would start
      const a = h.start * DEG, ux = Math.sin(a), uy = Math.cos(a);
      ctx.fillStyle = 'rgba(255,214,120,.85)'; ctx.beginPath(); ctx.arc(px + ux * (len + 7), py + uy * (len + 7), 2.6, 0, TAU); ctx.fill();
    }
    const a = h.theta * DEG, ux = Math.sin(a), uy = Math.cos(a), tx = px + ux * len, ty = py + uy * len;
    line([[px, py], [tx, ty]], 9, css(col, 0.14));
    line([[px, py], [tx, ty]], 3.2, css(mix(col, WHITE, 0.35), 1));
    ctx.save(); ctx.translate(tx, ty); ctx.rotate(Math.atan2(uy, ux));
    ctx.fillStyle = css(mix(col, WHITE, 0.5), 1);
    ctx.beginPath(); ctx.moveTo(15, 0); ctx.lineTo(-2, -8); ctx.lineTo(2, 0); ctx.lineTo(-2, 8); ctx.closePath(); ctx.fill();
    ctx.restore();
    const kr = h.drag ? 9 : 7;
    ctx.fillStyle = css(mix(col, WHITE, 0.55), 1); ctx.beginPath(); ctx.arc(tx, ty, kr, 0, TAU); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(4,10,22,.9)'; ctx.stroke();
    if (h.hint && !h.quiet) {
      const pr = 26 + (h.drag ? 0 : 3 * Math.sin(time * 3.2)), al = 0.45 + 0.3 * Math.sin(time * 3.2);
      ctx.lineWidth = 1.4; ctx.strokeStyle = 'rgba(234,252,255,' + al + ')';
      ctx.beginPath(); ctx.arc(tx, ty, pr, 0, TAU); ctx.stroke();
      // beside the knob, away from the planet the handle points at (below the probe on the planning screen)
      const left = ux < -0.2, lx = left ? -1 : ux > 0.2 ? 1 : 0, ly = lx ? 0 : -1;
      label(h.hint, tx + lx * (pr + 10) + uy * 0, ty + ly * (pr + 10), 'rgba(220,245,255,.92)', lx < 0 ? 'right' : lx > 0 ? 'left' : 'center', '600 13px ' + FONT);
    }
    label(h.label || '', px, py - 28, css(mix(col, WHITE, 0.55), 1), 'center', '700 16px ' + FONT);   // the chosen direction, over the probe
    return [tx, ty];
  }
  /** On top of the bodies: a body's direction of travel, the handle, and free labels. */
  function drawRelayTop(view) {
    if (view.prograde) {
      const rec = view.bodies.find(r => r.b.id === view.prograde);
      if (rec && (rec.vx || rec.vy)) {
        const sp = proj(rec.x, rec.y), sx = sp[0], sy = sp[1], R0 = Math.max(rec.b.r * cam.zoom * (rec.mag || 1), 9);
        const ang = Math.atan2(rec.vy, rec.vx) + cam.rot, ux = Math.cos(ang), uy = -Math.sin(ang) * cam.tilt;
        const x0 = sx + ux * (R0 + 14), y0 = sy + uy * (R0 + 14), x1 = sx + ux * (R0 + 58), y1 = sy + uy * (R0 + 58);
        line([[x0, y0], [x1, y1]], 2.2, 'rgba(255,214,130,.95)', [7, 5]);
        ctx.save(); ctx.translate(x1, y1); ctx.rotate(Math.atan2(uy, ux));
        ctx.fillStyle = 'rgba(255,214,130,.95)';
        ctx.beginPath(); ctx.moveTo(11, 0); ctx.lineTo(-2, -6.5); ctx.lineTo(-2, 6.5); ctx.closePath(); ctx.fill();
        ctx.restore();
        if (view.progradeLabel !== null) label(view.progradeLabel || '公转', (x0 + x1) / 2 + uy * 12, (y0 + y1) / 2 - ux * 12, 'rgba(255,222,150,.95)', 'center', '600 12px ' + FONT);
      }
    }
    if (view.handle) drawHandle(view.handle);
    // fixed to the screen, not to the sky: where the goal lies, and a small picture of the planet ahead
    for (const n of view.notes || []) {
      if (n.arrow) {
        line([[n.arrow[0], n.arrow[1]], [n.arrow[2], n.arrow[3]]], 2, 'rgba(150,255,205,.8)', [5, 4]);
        ctx.save(); ctx.translate(n.arrow[2], n.arrow[3]); ctx.rotate(Math.atan2(n.arrow[3] - n.arrow[1], n.arrow[2] - n.arrow[0]));
        ctx.fillStyle = 'rgba(150,255,205,.9)'; ctx.beginPath(); ctx.moveTo(9, 0); ctx.lineTo(-3, -5.5); ctx.lineTo(-3, 5.5); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
      if (n.text) label(n.text, n.sx, n.sy, n.color || 'rgba(150,255,205,.95)', n.align || 'center', n.font || '600 13.5px ' + FONT);
      if (n.sub) label(n.sub, n.sx, n.sy + 18, 'rgba(150,196,230,.9)', n.align || 'center', '400 11.5px ' + FONT);
    }
    if (view.inset) {
      const c = view.inset;
      ctx.fillStyle = 'rgba(9,16,32,.72)'; ctx.beginPath(); ctx.arc(c.sx, c.sy, c.R + 14, 0, TAU); ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(126,240,255,.22)'; ctx.stroke();
      ctx.setLineDash([5, 7]); ctx.strokeStyle = 'rgba(150,176,210,.6)'; ctx.beginPath(); ctx.arc(c.sx, c.sy, c.R, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(c.sx, c.sy, Math.max(6, c.band[1] * c.R), 0, TAU); ctx.arc(c.sx, c.sy, Math.max(3, c.band[0] * c.R), 0, TAU, true);
      ctx.fillStyle = 'rgba(232,207,150,.34)'; ctx.fill('evenodd');
      ctx.lineWidth = 1; ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(246,228,180,.95)';
      ctx.beginPath(); ctx.arc(c.sx, c.sy, Math.max(6, c.band[1] * c.R), 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      const g3 = ctx.createRadialGradient(c.sx - 2, c.sy - 2, 1, c.sx, c.sy, 6);
      g3.addColorStop(0, '#f6e6bc'); g3.addColorStop(1, '#8a7448');
      ctx.fillStyle = g3; ctx.beginPath(); ctx.arc(c.sx, c.sy, 6, 0, TAU); ctx.fill();
      label(c.label, c.sx, c.sy - c.R - 28, 'rgba(246,228,180,.95)', 'center', '600 12px ' + FONT);
      label(c.cap, c.sx, c.sy + c.R + 27, 'rgba(200,220,245,.85)', 'center', '400 11px ' + FONT);
    }
    for (const m of view.marks || []) {
      const sp = proj(m.x, m.y), sx = sp[0], sy = sp[1];
      if (m.ring) { ctx.lineWidth = 1.2; ctx.strokeStyle = m.ringColor || 'rgba(116,235,255,.55)'; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.arc(sx, sy, m.ring, 0, TAU); ctx.stroke(); ctx.setLineDash([]); }
      if (m.dot) { ctx.fillStyle = m.color || 'rgba(190,235,255,.95)'; ctx.beginPath(); ctx.arc(sx, sy, m.dot, 0, TAU); ctx.fill(); }
      if (m.text) label(m.text, sx + (m.dx || 0), sy + (m.dy || 0), m.color || 'rgba(200,236,255,.95)', m.align || 'left', m.font || '600 12px ' + FONT);
    }
  }

  // ------------------------------------------------------------------ effects
  function burst(x, y, color, n, speed) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, v = (0.3 + Math.random() * 0.7) * (speed || 0.5);
      particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: 0.5 + Math.random() * 0.7, c: color, s: 1 + Math.random() * 2 });
    }
    if (particles.length > 700) particles.splice(0, particles.length - 700);
  }
  function popup(x, y, text, color) { popups.push({ x, y, text, c: color || [180, 255, 210], life: 0, max: 2.4 }); }
  function flash(color, a) { if (reduced) return; flashC = color; flashA = Math.max(flashA, a); }
  function shake(a) { if (reduced) return; shakeA = Math.max(shakeA, a); }

  function effects(dt, view) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life += dt;
      if (p.life > p.max) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      const [sx, sy] = proj(p.x, p.y), k = 1 - p.life / p.max;
      ctx.fillStyle = css(p.c, k * 0.9);
      ctx.beginPath(); ctx.arc(sx, sy, p.s * (0.4 + k), 0, TAU); ctx.fill();
    }
    for (let i = popups.length - 1; i >= 0; i--) {
      const p = popups[i];
      p.life += dt;
      if (p.life > p.max) { popups.splice(i, 1); continue; }
      const k = p.life / p.max, [sx, sy] = proj(p.x, p.y);
      label(p.text, sx, sy - 22 - k * 34, css(p.c, k < 0.15 ? k / 0.15 : 1 - Math.max(0, (k - 0.6) / 0.4)), 'center', '700 15px ' + FONT);
    }
  }

  // ------------------------------------------------------------------ frame
  function frame(view, dt) {
    time += dt;
    reduced = !!view.reduced;
    Object.assign(cam, view.cam);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    background();
    ctx.save();
    if (shakeA > 0.05) {
      ctx.translate((Math.random() - 0.5) * shakeA, (Math.random() - 0.5) * shakeA);
      shakeA *= Math.exp(-dt * 7);
    }
    drawOrbits(view);
    drawRings(view);
    if (typeof view.customBg === 'function') view.customBg({ ctx, W, H, proj, time, reduced });
    drawRelay(view);
    drawTrail(view.traj, view.upto || 0);
    drawPreview(view);
    placedLabels.length = 0;
    for (const rec of view.bodies) drawBody(rec, view);
    const probeAt = drawProbe(view);
    drawAim(view);
    drawRelayTop(view);
    if (typeof view.customFg === 'function') view.customFg({ ctx, W, H, proj, time, reduced });
    effects(dt, view);
    ctx.restore();
    void probeAt;
    if (view.slowmo > 0.01) {                      // slow-motion vignette (warm by the hole's disk, blue in a ring)
      const c0 = view.warm ? [255, 140, 70] : [70, 150, 255], c1 = view.warm ? [255, 110, 60] : [60, 140, 255];
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.max(W, H) * 0.75);
      g.addColorStop(0, css(c0, 0)); g.addColorStop(1, css(c1, 0.34 * view.slowmo));
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    if (flashA > 0.01) { ctx.fillStyle = css(flashC, flashA * 0.6); ctx.fillRect(0, 0, W, H); flashA *= Math.exp(-dt * 5.5); }
    if (view.dim) { ctx.fillStyle = `rgba(3,6,14,${view.dim})`; ctx.fillRect(0, 0, W, H); }
  }

  return { resize, frame, proj, burst, popup, flash, shake, cam, clearEffects() { popups.length = 0; particles.length = 0; }, get width() { return W; }, get height() { return H; },
    get popups() { return popups.map(p => p.text); } };       // for the end-to-end checks: what the canvas is calling out
}

module.exports = { createRenderer, OUTCOME_STYLE };
