// Elevator music, composed in the browser: a slow bossa nova for electric piano, bass,
// shaker, rim click and vibraphone. Nothing is sampled or downloaded, so nothing is licensed.
import { rng } from './schedule.js';

const BPM = 112;
const EIGHTH = 60 / BPM / 2;
const hz = (n) => 440 * 2 ** ((n - 69) / 12);

// [bass note, chord voicing] per bar. Two eight-bar strains, played A A B A.
const A = [[41, [57, 60, 64, 67]], [41, [57, 60, 64, 67]], [43, [58, 62, 65, 69]], [36, [58, 62, 64, 69]],
  [45, [55, 60, 64, 67]], [38, [54, 60, 64, 69]], [43, [58, 62, 65, 69]], [36, [58, 61, 64, 69]]];
const B = [[46, [57, 62, 65, 69]], [51, [55, 61, 65, 70]], [45, [55, 60, 64, 67]], [38, [54, 60, 63, 69]],
  [43, [58, 62, 65, 69]], [48, [58, 62, 64, 69]], [41, [57, 60, 64, 67]], [36, [58, 61, 64, 67]]];
const FORM = [...A, ...A, ...B, ...A];
const COMP = [0, 3, 6, 10, 13];           // bossa comping, in eighths over two bars
const RIM = [0, 3, 6, 10, 12];
const RHYTHMS = [[0, 3, 4, 6], [1, 3, 5], [0, 2, 3, 6, 7], [2, 3, 6], [0, 5]];
const SCALE = [65, 67, 69, 70, 72, 74, 76, 77, 79, 81, 82, 84];   // F major

export class Muzak {
  constructor(ctx, out) {
    this.ctx = ctx;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    // The ceiling speaker: no real lows, no real highs.
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
    this.bus = ctx.createGain();
    this.bus.connect(hp).connect(lp).connect(this.gain).connect(out);
    const verb = ctx.createConvolver();
    const ir = ctx.createBuffer(2, ctx.sampleRate * 1.6, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3.2;
    }
    verb.buffer = ir;
    this.send = ctx.createGain(); this.send.gain.value = 0.22;
    this.send.connect(verb).connect(hp);
    this.noise = ctx.createBuffer(1, ctx.sampleRate / 4, ctx.sampleRate);
    this.noise.getChannelData(0).forEach((_, i, a) => { a[i] = Math.random() * 2 - 1; });
    this.rand = rng(Date.now());
    this.step = 0;
    this.motif = null;
    this.timer = 0;
  }

  setLevel(v, seconds = 0.6) {
    const t = this.ctx.currentTime;
    this.gain.gain.cancelScheduledValues(t);
    this.gain.gain.setTargetAtTime(v, t, seconds / 3);
    if (v > 0 && !this.timer) {
      this.next = Math.max(this.next || 0, t + 0.1);
      this.timer = setInterval(() => this.pump(), 60);
    } else if (v === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = 0;
    }
  }

  pump() {
    if (this.next < this.ctx.currentTime - 0.5) this.next = this.ctx.currentTime + 0.1;   // tab was asleep
    while (this.next < this.ctx.currentTime + 0.3) {
      this.tick(this.step, this.next);
      this.step += 1;
      this.next += EIGHTH;
    }
  }

  env(t, peak, decay, attack = 0.006) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    g.connect(this.bus);
    return g;
  }

  osc(type, f, t, len, to) {
    const o = this.ctx.createOscillator();
    o.type = type; o.frequency.value = f;
    o.connect(to); o.start(t); o.stop(t + len);
    return o;
  }

  piano(n, t, len, vol) {
    const g = this.env(t, vol, len); g.connect(this.send);
    const o = this.osc('sine', hz(n), t, len + 0.1, g);
    const m = this.ctx.createGain();
    m.gain.setValueAtTime(hz(n) * 1.1, t); m.gain.exponentialRampToValueAtTime(1, t + 0.35);
    this.osc('sine', hz(n) * 2, t, len + 0.1, m);
    m.connect(o.frequency);
  }

  vibes(n, t, len, vol) {
    const g = this.env(t, vol, len + 0.7); g.connect(this.send);
    const trem = this.ctx.createGain(); trem.gain.value = 0.8;
    const lfo = this.ctx.createGain(); lfo.gain.value = 0.2;
    this.osc('sine', 5.2, t, len + 0.8, lfo); lfo.connect(trem.gain); trem.connect(g);
    this.osc('sine', hz(n), t, len + 0.8, trem);
    const top = this.env(t, vol * 0.3, 0.14); top.connect(this.send);
    this.osc('sine', hz(n) * 4, t, 0.2, top);
  }

  bass(n, t, len) {
    const g = this.env(t, 0.34, len, 0.012);
    this.osc('triangle', hz(n), t, len + 0.05, g);
  }

  hit(t, freq, q, vol, len) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    s.connect(f).connect(this.env(t, vol, len, 0.003));
    s.start(t); s.stop(t + len + 0.02);
  }

  phrase(bar) {
    // Four-bar question, then the same rhythm answered: enough repetition to hum along to.
    if (bar % 4 === 0 || !this.motif) {
      this.motif = [0, 1].map(() => RHYTHMS[Math.floor(this.rand() * RHYTHMS.length)]);
      this.line = this.line ?? 5;
    }
    return bar % 4 === 3 ? [0] : this.motif[bar % 2];
  }

  tick(step, t) {
    const e = step % 8;
    const bar = Math.floor(step / 8) % FORM.length;
    const [root, chord] = FORM[bar];
    if (e === 0) this.rhythm = this.phrase(bar);
    if (e === 0) this.bass(root, t, EIGHTH * 2.7);
    if (e === 3) this.bass(root + 7, t, EIGHTH * 0.9);
    if (e === 4) this.bass(root + 7, t, EIGHTH * 2.7);
    if (e === 7) this.bass(root, t, EIGHTH * 0.8);
    if (COMP.includes(step % 16)) chord.forEach((n, i) => this.piano(n, t + i * 0.006, 0.75, 0.05));
    if (RIM.includes(step % 16)) this.hit(t, 1900, 6, 0.16, 0.035);
    this.hit(t, 7200, 0.8, e % 2 ? 0.035 : 0.018, 0.05);

    const pass = Math.floor(step / 8 / 8) % 8;             // rest the soloist now and then
    if (pass !== 3 && this.rhythm.includes(e)) {
      const strong = e === 0 || e === 4 || bar % 4 === 3;
      let i = this.line + Math.floor(this.rand() * 5) - 2;
      i = Math.max(1, Math.min(SCALE.length - 2, i));
      if (strong) {
        const tones = SCALE.map((n, k) => [k, n]).filter(([, n]) => chord.some((c) => (c - n) % 12 === 0));
        i = tones.reduce((a, b) => (Math.abs(b[0] - i) < Math.abs(a[0] - i) ? b : a), tones[0])[0];
      }
      this.line = i;
      this.vibes(SCALE[i], t, bar % 4 === 3 ? 1.6 : 0.5, 0.1);
    }
  }
}
