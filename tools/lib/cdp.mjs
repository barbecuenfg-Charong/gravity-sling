// Minimal Chrome DevTools Protocol client (Node 22 built-in WebSocket, no dependencies).
// Launches headless Chrome, opens a page, evaluates script, dispatches real input, saves screenshots.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => fs.existsSync(p));

export class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.onmessage = ev => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message + ' ' + (m.error.data || ''))); else p.resolve(m.result);
      } else if (m.method) this.handlers.forEach(h => h(m));
    };
  }
  send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); } }, 30000);
    });
  }
  on(fn) { this.handlers.push(fn); }
  /** Evaluates an expression (may be async) and returns its JSON value. */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('page exception: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async goto(url) {
    const loaded = new Promise(res => { const h = m => { if (m.method === 'Page.loadEventFired') { this.handlers.splice(this.handlers.indexOf(h), 1); res(); } }; this.handlers.push(h); });
    await this.send('Page.navigate', { url });
    await loaded;
  }
  async shot(file) {
    // Headless Chrome's first capture after DOM/canvas changes often returns the pre-change surface;
    // discard one warm-up frame and let a frame boundary pass so evidence screenshots show current pixels.
    await this.send('Page.captureScreenshot', { format: 'png' });
    await new Promise(res => setTimeout(res, 40));
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  async mouse(type, x, y, extra) {
    await this.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'mouse' }, extra || {}));
  }
  async drag(x0, y0, x1, y1, steps) {
    await this.mouse('mouseMoved', x0, y0, { button: 'none', buttons: 0 });
    await this.mouse('mousePressed', x0, y0);
    for (let i = 1; i <= (steps || 6); i++) {
      await this.mouse('mouseMoved', x0 + (x1 - x0) * i / (steps || 6), y0 + (y1 - y0) * i / (steps || 6));
      await sleep(16);
    }
    await this.mouse('mouseReleased', x1, y1);
  }
  async click(x, y) { await this.mouse('mouseMoved', x, y, { button: 'none', buttons: 0 }); await this.mouse('mousePressed', x, y); await this.mouse('mouseReleased', x, y); }
  /** Real click on the centre of an element; fails loudly if something else is on top or it is clipped. */
  async clickSelector(sel) {
    const p = await this.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
      return { x, y, ok: hit === e || !!hit && e.contains(hit), inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        hit: hit ? hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + '.' + String(hit.className).split(' ')[0] : 'nothing' }; })()`);
    if (!p) throw new Error('no element ' + sel);
    if (!p.ok) throw new Error(`${sel} cannot be clicked: covered by ${p.hit}, rect ${p.inView ? 'inside' : 'OUTSIDE'} the viewport`);
    await this.click(p.x, p.y);
    return p;
  }
  async key(key, code, vk, modifiers) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: modifiers || 0 };
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text: key.length === 1 ? key : undefined }, base));
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

// One fixed profile folder per browser of a run, reused by every later run. Nothing here is ever
// deleted: the tool only creates, so repeated runs neither pile temp folders up nor remove a file.
// Site data survives from one run to the next, which is why scenarios open with ?reset=1.
const PROFILES = path.join(os.tmpdir(), 'escape-sun-e2e-profiles');
let slot = 0;

/** Launches headless Chrome and returns { cdp, browser, close(), logs } with a blank page attached. */
export async function launch(opts) {
  if (!CHROME) throw new Error('Chrome/Edge not found');
  const o = opts || {};
  const profile = path.join(PROFILES, 'profile-' + (++slot));
  fs.mkdirSync(profile, { recursive: true });
  const args = ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--mute-audio', '--hide-scrollbars', '--allow-file-access-from-files',
    '--autoplay-policy=no-user-gesture-required', '--force-device-scale-factor=1', `--window-size=${o.width || 1280},${o.height || 720}`, 'about:blank'];
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('Chrome did not start: ' + buf.slice(-400))), 20000);
    proc.stderr.on('data', d => { buf += d.toString(); const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
    proc.on('exit', c => { clearTimeout(t); reject(new Error('Chrome exited ' + c + ' ' + buf.slice(-400))); });
  });
  const port = new URL(wsUrl).port;
  let targets = [];
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.some(t => t.type === 'page')) break; } catch (e) { /* retry */ }
    await sleep(100);
  }
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  const cdp = new CDP(ws);
  const logs = { console: [], errors: [] };
  cdp.on(m => {
    if (m.method === 'Runtime.consoleAPICalled') logs.console.push(m.params.type + ': ' + m.params.args.map(a => a.value != null ? a.value : a.description).join(' '));
    if (m.method === 'Runtime.exceptionThrown') logs.errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width || 1280, height: o.height || 720, deviceScaleFactor: o.dpr || 1, mobile: !!o.mobile });
  return {
    cdp, logs,
    async close() { cdp.close(); proc.kill(); },
  };
}
