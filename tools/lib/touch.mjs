// CDP real-touch helpers (Input.dispatchTouchEvent, not mouse click).
import { sleep } from './cdp.mjs';

export async function touchTap(cdp, selector) {
  const p = await cdp.eval(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (!e) return null;
    const cs = getComputedStyle(e), r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, w: r.width, h: r.height, display: cs.display, vis: cs.visibility,
      ok: hit === e || (!!hit && e.contains(hit)),
      inView: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      hit: hit ? hit.tagName + '#' + (hit.id || '') : 'none' };
  })()`);
  if (!p || p.display === 'none' || p.vis === 'hidden' || !p.ok || !p.inView) {
    throw new Error(`touch target ${selector} not tappable: ${JSON.stringify(p)}`);
  }
  await touchPoint(cdp, 'touchStart', [{ x: p.x, y: p.y, id: 1 }]);
  await sleep(35);
  await touchPoint(cdp, 'touchEnd', []);
  await sleep(80);
  return p;
}

async function touchPoint(cdp, type, touchPoints) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: touchPoints.map(p => Object.assign({ radiusX: 5, radiusY: 5, force: 1 }, p)),
  });
}

export async function touchDrag(cdp, x0, y0, x1, y1, steps = 8, cancel = false) {
  await touchPoint(cdp, 'touchStart', [{ x: x0, y: y0, id: 1 }]);
  for (let i = 1; i <= steps; i++) {
    await touchPoint(cdp, 'touchMove', [{ x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps, id: 1 }]);
    await sleep(22);
  }
  if (cancel) await touchPoint(cdp, 'touchCancel', []);
  else await touchPoint(cdp, 'touchEnd', []);
  await sleep(120);
}
