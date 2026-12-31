// CDP real-touch helpers (Input.dispatchTouchEvent, not mouse click).
// Every gesture gets a fresh touch-point id, and we wait two rendered frames after touchEnd /
// touchCancel so the renderer main thread has drained the previous gesture before the next one
// starts. Reusing id=1 back-to-back after a heavy slider drag let a new touchStart queue behind an
// unprocessed touchEnd of the same id, which Chrome drops as a duplicate active contact.
import { sleep } from './cdp.mjs';

let nextTouchId = 1;

async function drainTouch(cdp) {
  try {
    await cdp.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  } catch (e) { await sleep(80); }
}

export async function touchTap(cdp, selector) {
  const p = await cdp.eval(`(() => {
    const e = document.querySelector(${JSON.stringify(selector)});
    if (!e) return null;
    const cs = getComputedStyle(e), r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, w: r.width, h: r.height, display: cs.display, vis: cs.visibility,
      ok: hit === e || (!!hit && e.contains(hit)),
      inView: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.width > 0 && r.height > 0,
      hit: hit ? hit.tagName + '#' + (hit.id || '') : 'none' };
  })()`);
  if (!p || p.display === 'none' || p.vis === 'hidden' || !p.ok || !p.inView) {
    throw new Error(`touch target ${selector} not tappable: ${JSON.stringify(p)}`);
  }
  const id = (nextTouchId++ % 30) + 1; // CDP TouchPoint.id valid range is 0..31; fresh per gesture, drained below
  await touchPoint(cdp, 'touchStart', [{ x: p.x, y: p.y, id }]);
  await sleep(35);
  await touchPoint(cdp, 'touchEnd', []);
  await sleep(60);
  await drainTouch(cdp);
  return p;
}

async function touchPoint(cdp, type, touchPoints) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: touchPoints.map(p => Object.assign({ radiusX: 5, radiusY: 5, force: 1 }, p)),
  });
}

export async function touchDrag(cdp, x0, y0, x1, y1, steps = 8, cancel = false) {
  const id = (nextTouchId++ % 30) + 1;
  await touchPoint(cdp, 'touchStart', [{ x: x0, y: y0, id }]);
  for (let i = 1; i <= steps; i++) {
    await touchPoint(cdp, 'touchMove', [{ x: x0 + (x1 - x0) * i / steps, y: y0 + (y1 - y0) * i / steps, id }]);
    await sleep(22);
  }
  if (cancel) await touchPoint(cdp, 'touchCancel', []);
  else await touchPoint(cdp, 'touchEnd', []);
  await sleep(90);
  await drainTouch(cdp);
}
