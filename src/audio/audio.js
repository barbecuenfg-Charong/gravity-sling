'use strict';
/* Procedural Web Audio: every sound is synthesised, nothing is loaded. The context is created on
 * the first user gesture (browser policy) and everything degrades to silence if audio is missing. */
class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.last = {};
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    }
    try {
      const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return false;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.55;
      this.master.connect(this.ctx.destination);
      return true;
    } catch (e) {
      this.ctx = null;
      return false;
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.setTargetAtTime(muted ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }

  tone(freq, dur, opts) {
    const c = this.ctx, o = opts || {};
    const t = c.currentTime + (o.delay || 0);
    const osc = c.createOscillator(), g = c.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain || 0.2, t + (o.attack || 0.01));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (o.filter) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(o.filter, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(60, o.filter * 0.25), t + dur);
      node.connect(f);
      node = f;
    }
    node.connect(g);
    g.connect(o.dest || this.master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  noise(dur, opts) {
    const c = this.ctx, o = opts || {};
    const t = c.currentTime + (o.delay || 0);
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = o.hp ? 'highpass' : 'bandpass';
    f.Q.value = o.q || 0.9;
    f.frequency.setValueAtTime(o.from || 300, t);
    f.frequency.exponentialRampToValueAtTime(o.to || 1800, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain || 0.25, t + (o.attack || 0.02));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(o.dest || this.master);
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  /** Fire-and-forget sound by name. `a` is an optional intensity 0..1 or numeric argument. */
  play(name, a) {
    if (this.muted || !this.ensure()) return;
    const now = performance.now();
    if (this.last[name] && now - this.last[name] < 60) return;      // debounce repeated triggers
    this.last[name] = now;
    // sounds are called from inside the game loop: a WebAudio failure there must never stop the game
    try { this.emit(name, a); } catch (e) { /* silence */ }
  }

  emit(name, a) {
    switch (name) {
      case 'click': this.tone(660, 0.07, { type: 'triangle', gain: 0.12 }); break;
      case 'tick': this.tone(880, 0.04, { type: 'square', gain: 0.04 }); break;
      case 'launch':
        this.noise(1.1, { from: 220, to: 2600, gain: 0.32, attack: 0.05 });
        this.tone(70, 0.9, { to: 38, gain: 0.4 });
        break;
      case 'burn':
        this.noise(0.5, { from: 900, to: 2400, gain: 0.2 });
        this.tone(140, 0.4, { to: 90, gain: 0.18, type: 'triangle' });
        break;
      case 'ringIn':
        this.tone(330, 0.9, { to: 660, gain: 0.1, type: 'sine' });
        this.tone(496, 0.9, { to: 990, gain: 0.07, delay: 0.05 });
        break;
      case 'sling': {
        const k = Math.max(0, Math.min(1, a || 0.5));
        this.noise(0.7, { from: 500, to: 5200, gain: 0.28, attack: 0.01 });
        this.tone(520 + 380 * k, 0.5, { gain: 0.2, type: 'triangle' });
        this.tone(780 + 560 * k, 1.1, { gain: 0.16, delay: 0.08 });
        this.tone(1170 + 840 * k, 1.4, { gain: 0.1, delay: 0.16 });
        break;
      }
      case 'slowmo': this.tone(110, 1.6, { to: 55, gain: 0.12, type: 'sine' }); break;
      case 'win': {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, 1.5, { gain: 0.16, delay: i * 0.13 }));
        this.tone(130.81, 2.6, { gain: 0.14, type: 'triangle' });
        break;
      }
      case 'lose': this.tone(220, 0.9, { to: 98, gain: 0.2, type: 'triangle' }); this.tone(165, 1.1, { to: 73, gain: 0.14, delay: 0.1 }); break;
      case 'crash':
        this.noise(0.6, { from: 2400, to: 120, gain: 0.4, q: 0.5 });
        this.tone(60, 0.7, { to: 30, gain: 0.45 });
        break;
      case 'capture': [392, 523.25, 659.25].forEach((f, i) => this.tone(f, 1.2, { gain: 0.14, delay: i * 0.1 })); break;
      default: break;
    }
  }

  /** Very quiet, slowly beating drone; started after the first gesture, stopped on demand. */
  startAmbient() {
    if (this.amb || this.muted || !this.ensure()) return;
    try { this.ambient(); } catch (e) { this.amb = null; }
  }
  ambient() {
    const c = this.ctx, g = c.createGain();
    g.gain.value = 0.0001;
    g.gain.setTargetAtTime(0.045, c.currentTime, 2.5);
    g.connect(this.master);
    const oscs = [];
    [55, 55.35, 82.41, 110.2].forEach((f, i) => {
      const o = c.createOscillator(), og = c.createGain();
      o.type = i % 2 ? 'sine' : 'triangle';
      o.frequency.value = f;
      og.gain.value = i < 2 ? 0.6 : 0.22;
      o.connect(og); og.connect(g); o.start();
      oscs.push(o);
    });
    this.amb = { g, oscs };
  }

  stopAmbient() {
    if (!this.amb) return;
    const { g, oscs } = this.amb, t = this.ctx.currentTime;
    g.gain.setTargetAtTime(0.0001, t, 0.4);
    oscs.forEach(o => o.stop(t + 2));
    this.amb = null;
  }
}

module.exports = { Sfx };
