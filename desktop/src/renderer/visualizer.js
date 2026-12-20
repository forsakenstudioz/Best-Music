// Visualizers: moving pictures of the music, shown in place of (or over) the album art.
// They read the sound through a Web Audio AnalyserNode and take their colours from the cover.

export const VIZ_STYLES = {
  bars: 'Bars',
  mirror: 'Mirror',
  wave: 'Wave',
  circle: 'Circle',
  glow: 'Glow',
};

const TAU = Math.PI * 2;

export class Visualizer {
  constructor(canvas, getAnalyser) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.getAnalyser = getAnalyser;
    this.style = 'bars';
    this.sensitivity = 1;
    this.colors = ['#8b5cf6', '#22d3ee'];
    this.image = null;
    this.running = false;
    this.levels = new Float32Array(96);
    this.peaks = new Float32Array(96);
    this.peakVel = new Float32Array(96);
    this.freq = null;
    this.wave = null;
    this.gainNorm = 1;
    this.angle = 0;
    this.bass = 0;
    this.particles = [];
    this.dpr = 1;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.frame = (t) => this.draw(t);
  }

  setStyle(style) {
    this.style = VIZ_STYLES[style] ? style : 'bars';
    this.levels.fill(0);
    this.peaks.fill(0);
    this.particles = [];
  }

  setColors(a, b) {
    this.colors = [a, b];
  }

  setImage(img) {
    this.image = img;
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.resize();
    requestAnimationFrame(this.frame);
  }

  stop() {
    this.running = false;
  }

  destroy() {
    this.stop();
    this.ro.disconnect();
  }

  // ---- reading the sound ----

  sample() {
    const an = this.getAnalyser();
    if (!an) return false;
    if (!this.freq || this.freq.length !== an.frequencyBinCount) {
      this.freq = new Uint8Array(an.frequencyBinCount);
      this.wave = new Float32Array(an.fftSize);
    }
    an.getByteFrequencyData(this.freq);
    an.getFloatTimeDomainData(this.wave);
    this.rate = an.context.sampleRate;
    return true;
  }

  /** [n] bands spread evenly on a log scale from 35 Hz to 16 kHz, each 0..1. */
  bands(n) {
    const out = new Float32Array(n);
    if (!this.freq) return out;
    const bins = this.freq.length;
    const hzPerBin = this.rate / 2 / bins;
    const lo = Math.log(35);
    const hi = Math.log(16000);
    let max = 0;
    for (let i = 0; i < n; i++) {
      const f0 = Math.exp(lo + ((hi - lo) * i) / n);
      const f1 = Math.exp(lo + ((hi - lo) * (i + 1)) / n);
      let b0 = Math.floor(f0 / hzPerBin);
      let b1 = Math.max(b0 + 1, Math.ceil(f1 / hzPerBin));
      b1 = Math.min(b1, bins);
      let sum = 0;
      let peak = 0;
      for (let b = b0; b < b1; b++) {
        sum += this.freq[b];
        if (this.freq[b] > peak) peak = this.freq[b];
      }
      // Mix of average and peak, and a gentle tilt so treble isn't always tiny.
      let v = ((sum / Math.max(1, b1 - b0)) * 0.5 + peak * 0.5) / 255;
      v *= 0.85 + 0.45 * (i / n);
      out[i] = v;
      if (v > max) max = v;
    }
    // Slow automatic gain: quiet songs still move, loud ones don't stick to the top.
    this.gainNorm += ((max > 0.05 ? 0.92 / max : this.gainNorm) - this.gainNorm) * 0.02;
    this.gainNorm = Math.min(2.2, Math.max(0.9, this.gainNorm));
    const k = this.gainNorm * this.sensitivity;
    for (let i = 0; i < n; i++) out[i] = Math.min(1, Math.pow(out[i] * k, 1.35));
    return out;
  }

  /** Smooth movement: rise fast, fall slowly. */
  smooth(target) {
    const n = target.length;
    if (this.levels.length !== n) {
      this.levels = new Float32Array(n);
      this.peaks = new Float32Array(n);
      this.peakVel = new Float32Array(n);
    }
    for (let i = 0; i < n; i++) {
      const cur = this.levels[i];
      const t = target[i];
      this.levels[i] = t > cur ? cur + (t - cur) * 0.6 : cur + (t - cur) * 0.16;
      if (this.levels[i] >= this.peaks[i]) {
        this.peaks[i] = this.levels[i];
        this.peakVel[i] = 0;
      } else {
        this.peakVel[i] += 0.0009;
        this.peaks[i] = Math.max(this.levels[i], this.peaks[i] - this.peakVel[i]);
      }
    }
    return this.levels;
  }

  bassLevel() {
    if (!this.freq) return 0;
    const hzPerBin = this.rate / 2 / this.freq.length;
    const end = Math.max(2, Math.round(140 / hzPerBin));
    let sum = 0;
    for (let b = 1; b < end; b++) sum += this.freq[b];
    const v = Math.min(1, ((sum / (end - 1)) / 255) * 1.15 * this.sensitivity);
    this.bass += (v - this.bass) * (v > this.bass ? 0.5 : 0.12);
    return this.bass;
  }

  // ---- drawing ----

  draw(t) {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    const { canvas: c, g } = this;
    if (!c.width || !c.height) return;
    const has = this.sample();
    g.clearRect(0, 0, c.width, c.height);
    if (!has) return;
    switch (this.style) {
      case 'mirror':
        return this.drawMirror(g, c.width, c.height);
      case 'wave':
        return this.drawWave(g, c.width, c.height, t);
      case 'circle':
        return this.drawCircle(g, c.width, c.height, t);
      case 'glow':
        return this.drawGlow(g, c.width, c.height, t);
      default:
        return this.drawBars(g, c.width, c.height);
    }
  }

  gradient(g, x0, y0, x1, y1) {
    const gr = g.createLinearGradient(x0, y0, x1, y1);
    gr.addColorStop(0, this.colors[0]);
    gr.addColorStop(1, this.colors[1]);
    return gr;
  }

  drawBars(g, w, h) {
    const n = Math.max(24, Math.min(72, Math.round(w / (14 * this.dpr))));
    const lv = this.smooth(this.bands(n));
    const gap = Math.max(2, (w / n) * 0.28);
    const bw = w / n - gap;
    const base = h * 0.92;
    const maxH = h * 0.8;
    g.fillStyle = this.gradient(g, 0, base, 0, base - maxH);
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap) + gap / 2;
      const bh = Math.max(bw * 0.5, lv[i] * maxH);
      roundRect(g, x, base - bh, bw, bh, Math.min(bw / 2, 6 * this.dpr));
      g.fill();
    }
    // Falling peak caps.
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap) + gap / 2;
      const y = base - this.peaks[i] * maxH - 6 * this.dpr;
      roundRect(g, x, y, bw, 3 * this.dpr, 1.5 * this.dpr);
      g.fill();
    }
    // A soft reflection below.
    g.globalAlpha = 0.18;
    g.fillStyle = this.gradient(g, 0, base, 0, h);
    for (let i = 0; i < n; i++) {
      const x = i * (bw + gap) + gap / 2;
      const bh = Math.min(h - base, lv[i] * maxH * 0.25);
      g.fillRect(x, base + 2 * this.dpr, bw, bh);
    }
    g.globalAlpha = 1;
  }

  drawMirror(g, w, h) {
    const n = Math.max(32, Math.min(96, Math.round(w / (9 * this.dpr))));
    const half = Math.ceil(n / 2);
    const lv = this.smooth(this.bands(half));
    const step = w / (half * 2);
    const bw = step * 0.62;
    const mid = h / 2;
    const maxH = h * 0.44;
    g.fillStyle = this.gradient(g, 0, mid - maxH, 0, mid + maxH);
    g.shadowColor = this.colors[0];
    g.shadowBlur = 14 * this.dpr;
    for (let i = 0; i < half; i++) {
      const bh = Math.max(2 * this.dpr, lv[i] * maxH);
      for (const side of [-1, 1]) {
        const x = w / 2 + side * (i * step + step / 2) - bw / 2;
        roundRect(g, x, mid - bh, bw, bh * 2, bw / 2);
        g.fill();
      }
    }
    g.shadowBlur = 0;
  }

  drawWave(g, w, h, t) {
    const data = this.wave;
    const n = data.length;
    const bass = this.bassLevel();
    // Find a rising zero crossing so the wave stands still instead of jittering.
    let start = 0;
    for (let i = 1; i < n / 2; i++) {
      if (data[i - 1] < 0 && data[i] >= 0) {
        start = i;
        break;
      }
    }
    const len = Math.floor(n / 2);
    const amp = h * 0.38 * Math.min(2.4, this.sensitivity * 1.6);
    const layers = [
      { color: this.colors[1], width: 7, alpha: 0.18, shift: 0.004 },
      { color: this.colors[0], width: 3.2, alpha: 1, shift: 0 },
    ];
    for (const L of layers) {
      g.beginPath();
      for (let i = 0; i < len; i += 2) {
        const x = (i / len) * w;
        const env = Math.sin((Math.PI * i) / len);
        const v = data[(start + i + Math.round(L.shift * n)) % n];
        const y = h / 2 + v * amp * env;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.strokeStyle = L.color;
      g.globalAlpha = L.alpha;
      g.lineWidth = L.width * this.dpr;
      g.lineJoin = 'round';
      g.shadowColor = this.colors[0];
      g.shadowBlur = (8 + bass * 22) * this.dpr;
      g.stroke();
    }
    g.globalAlpha = 1;
    g.shadowBlur = 0;
    // A faint second echo of the beat.
    g.globalAlpha = 0.12 + bass * 0.25;
    g.fillStyle = this.colors[0];
    g.beginPath();
    g.ellipse(w / 2, h / 2, w * (0.2 + bass * 0.25), h * 0.04 * (1 + bass * 3), 0, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
  }

  drawCircle(g, w, h, t) {
    const n = 120;
    const lv = this.smooth(this.bands(n / 2));
    const bass = this.bassLevel();
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * (0.24 + bass * 0.03);
    const maxL = Math.min(w, h) * 0.2;
    this.angle += 0.0025 + bass * 0.01;

    // Bars all the way round (each band mirrored left and right).
    g.save();
    g.translate(cx, cy);
    g.lineCap = 'round';
    g.lineWidth = Math.max(2, (TAU * r) / n * 0.55);
    for (let i = 0; i < n; i++) {
      const band = i < n / 2 ? i : n - 1 - i;
      const a = (i / n) * TAU - Math.PI / 2;
      const len = 3 * this.dpr + lv[band] * maxL;
      g.strokeStyle = i % 2 ? this.colors[0] : this.colors[1];
      g.beginPath();
      g.moveTo(Math.cos(a) * (r + 6 * this.dpr), Math.sin(a) * (r + 6 * this.dpr));
      g.lineTo(Math.cos(a) * (r + 6 * this.dpr + len), Math.sin(a) * (r + 6 * this.dpr + len));
      g.stroke();
    }
    // The cover as a spinning record in the middle.
    g.rotate(this.angle);
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.closePath();
    g.save();
    g.clip();
    if (this.image && this.image.complete && this.image.naturalWidth) {
      g.drawImage(this.image, -r, -r, r * 2, r * 2);
    } else {
      g.fillStyle = this.gradient(g, -r, -r, r, r);
      g.fillRect(-r, -r, r * 2, r * 2);
    }
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.25)';
    g.lineWidth = 2 * this.dpr;
    g.stroke();
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.beginPath();
    g.arc(0, 0, r * 0.09, 0, TAU);
    g.fill();
    g.restore();
  }

  drawGlow(g, w, h, t) {
    const n = 64;
    const lv = this.smooth(this.bands(n));
    const bass = this.bassLevel();
    // Rising sparks on strong beats.
    if (bass > 0.55 && Math.random() < bass * 0.9) {
      for (let k = 0; k < 2; k++) {
        this.particles.push({
          x: Math.random() * w,
          y: h,
          vy: -(1.5 + Math.random() * 3.5) * this.dpr * (0.6 + bass),
          r: (1 + Math.random() * 2.5) * this.dpr,
          life: 1,
        });
      }
    }
    this.particles = this.particles.filter((p) => p.life > 0).slice(-160);
    for (const p of this.particles) {
      p.y += p.vy;
      p.life -= 0.012;
      g.globalAlpha = Math.max(0, p.life) * 0.9;
      g.fillStyle = this.colors[1];
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;

    // Two smooth filled curves of the spectrum, one behind the other.
    const curve = (scale, alpha, color) => {
      g.beginPath();
      g.moveTo(0, h);
      const pts = [];
      for (let i = 0; i < n; i++) pts.push([(i / (n - 1)) * w, h - lv[i] * h * 0.75 * scale - h * 0.04]);
      g.lineTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < n; i++) {
        const [x0, y0] = pts[i - 1];
        const [x1, y1] = pts[i];
        g.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      }
      g.lineTo(w, pts[n - 1][1]);
      g.lineTo(w, h);
      g.closePath();
      const gr = g.createLinearGradient(0, h * 0.2, 0, h);
      gr.addColorStop(0, color);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalAlpha = alpha;
      g.fillStyle = gr;
      g.shadowColor = color;
      g.shadowBlur = 30 * this.dpr;
      g.fill();
    };
    curve(1.05, 0.45, this.colors[1]);
    curve(0.8, 0.9, this.colors[0]);
    g.shadowBlur = 0;
    g.globalAlpha = 1;
    // A glowing orb that breathes with the bass.
    const cx = w / 2;
    const cy = h * 0.38;
    const rr = Math.min(w, h) * (0.08 + bass * 0.12);
    const og = g.createRadialGradient(cx, cy, 0, cx, cy, rr * 2.6);
    og.addColorStop(0, 'rgba(255,255,255,0.9)');
    og.addColorStop(0.25, this.colors[0]);
    og.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.35 + bass * 0.5;
    g.fillStyle = og;
    g.beginPath();
    g.arc(cx, cy, rr * 2.6, 0, TAU);
    g.fill();
    g.globalAlpha = 1;
  }
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

/** Two pleasing colours from a cover image: a vivid one and a lighter partner. */
export function coverColors(img, fallback) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data;
    let best = null;
    let bestScore = -1;
    const buckets = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const [h, s, l] = rgbToHsl(d[i], d[i + 1], d[i + 2]);
      if (l < 0.12 || l > 0.92) continue;
      const key = Math.round(h * 18);
      const b = buckets.get(key) || { n: 0, h: 0, s: 0, l: 0 };
      b.n++;
      b.h += h;
      b.s += s;
      b.l += l;
      buckets.set(key, b);
    }
    for (const b of buckets.values()) {
      const s = b.s / b.n;
      const score = b.n * (0.3 + s * s * 2);
      if (score > bestScore) {
        bestScore = score;
        best = { h: b.h / b.n, s, l: b.l / b.n };
      }
    }
    if (!best || best.s < 0.12) return fallback;
    const sat = Math.min(0.95, Math.max(0.55, best.s * 1.3));
    const a = `hsl(${Math.round(best.h * 360)} ${Math.round(sat * 100)}% 60%)`;
    const b2 = `hsl(${Math.round((best.h * 360 + 40) % 360)} ${Math.round(sat * 100)}% 72%)`;
    return [a, b2];
  } catch {
    return fallback;
  }
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}
