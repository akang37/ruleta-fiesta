// Sonidos (generados, sin archivos) y confeti. Todo funciona sin internet.

export class Sound {
  constructor() {
    this.enabled = true;
    this.ctx = null;
    this.lastTick = 0;
  }
  unlock() {
    if (!this.enabled) return;
    try {
      if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }
  tone(freq, start, dur, { type = 'triangle', gain = 0.18 } = {}) {
    const c = this.ctx;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = freq;
    const t = c.currentTime + start;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  ok() {
    return this.enabled && this.ctx && this.ctx.state === 'running';
  }
  tick() {
    if (!this.ok()) return;
    const now = performance.now();
    if (now - this.lastTick < 35) return;
    this.lastTick = now;
    this.tone(2100, 0, 0.03, { type: 'square', gain: 0.05 });
  }
  win() {
    if (!this.ok()) return;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, i * 0.11, 0.35, { gain: 0.2 }));
    this.tone(1318.5, 0.48, 0.7, { gain: 0.16 });
  }
  fanfare() {
    if (!this.ok()) return;
    const n = [392, 523.25, 659.25, 783.99, 659.25, 783.99, 1046.5];
    n.forEach((f, i) => this.tone(f, i * 0.13, i === n.length - 1 ? 1.1 : 0.3, { gain: 0.2 }));
  }
  miss() {
    if (!this.ok()) return;
    this.tone(392, 0, 0.28, { gain: 0.14 });
    this.tone(311.13, 0.24, 0.5, { gain: 0.12 });
  }
}

const COLORS = ['#f6c453', '#ff6b5a', '#3d7bff', '#19b9a0', '#ff8fb8', '#b07cff', '#fff3d6'];

export function confetti(canvas, { count = 160, duration = 4200 } = {}) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const parts = Array.from({ length: count }, (_, i) => {
    const fromLeft = i % 2 === 0;
    return {
      x: fromLeft ? -10 : W + 10,
      y: H * (0.35 + Math.random() * 0.4),
      vx: (fromLeft ? 1 : -1) * (4 + Math.random() * 9),
      vy: -(7 + Math.random() * 9),
      w: 6 + Math.random() * 7,
      h: 9 + Math.random() * 10,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.35,
      color: COLORS[i % COLORS.length],
    };
  });
  canvas.hidden = false;
  const t0 = performance.now();
  return new Promise((resolve) => {
    const frame = (now) => {
      const t = now - t0;
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.vy += 0.28;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, 1 - Math.max(0, t - duration + 900) / 900);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 1.7)));
        ctx.restore();
      }
      if (t < duration) requestAnimationFrame(frame);
      else {
        ctx.clearRect(0, 0, W, H);
        canvas.hidden = true;
        resolve();
      }
    };
    requestAnimationFrame(frame);
  });
}
