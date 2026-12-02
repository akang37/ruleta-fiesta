// Dibujo y animación de la rueda. No decide nada: recibe el sector donde tiene que frenar.
import { layoutSegments, targetRotation, segmentAt, pointerLocalAngle } from './engine.js';

const RAD = Math.PI / 180;

export class Wheel {
  constructor(canvas) {
    this.canvas = canvas;
    this.segments = [];
    this.rotation = 0;
    this.spinning = false;
    this.signature = '';
    new ResizeObserver(() => this.render()).observe(canvas);
  }

  /** items: [{ key, weight, label, color, ink }] */
  setItems(items) {
    const sig = items.map((i) => `${i.key}:${i.weight}:${i.label}`).join('|');
    if (sig === this.signature && this.segments.length) return this.segments;
    this.signature = sig;
    this.segments = layoutSegments(items);
    this.render();
    return this.segments;
  }

  render() {
    const c = this.canvas;
    const css = c.clientWidth;
    if (!css) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const px = Math.round(css * dpr);
    if (c.width !== px) {
      c.width = px;
      c.height = px;
    }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, css, css);
    const R = css / 2;
    ctx.translate(R, R);

    const rim = R * 0.075;
    const r = R - rim; // radio de los sectores

    // Sectores
    for (const s of this.segments) {
      const a0 = (s.start - 90) * RAD;
      const a1 = (s.end - 90) * RAD;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, a0, a1);
      ctx.closePath();
      ctx.fillStyle = s.color;
      ctx.fill();
    }
    // Brillo suave hacia el centro
    const shade = ctx.createRadialGradient(0, 0, r * 0.15, 0, 0, r);
    shade.addColorStop(0, 'rgba(255,255,255,0.18)');
    shade.addColorStop(0.55, 'rgba(255,255,255,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = shade;
    ctx.fill();

    // Separadores
    if (this.segments.length > 1) {
      ctx.strokeStyle = 'rgba(20, 12, 46, 0.55)';
      ctx.lineWidth = Math.max(1, R * 0.006);
      for (const s of this.segments) {
        const a = (s.start - 90) * RAD;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        ctx.stroke();
      }
    }

    // Textos, radiales, desde el borde hacia el centro
    const outer = r * 0.93;
    const inner = r * 0.27;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const s of this.segments) {
      if (!s.label) continue;
      const arc = s.end - s.start;
      const width = 2 * Math.PI * (r * 0.7) * (arc / 360); // ancho disponible en la zona del texto
      let size = Math.min(R * 0.068, width * 0.62);
      if (size < 7) continue;
      ctx.save();
      ctx.rotate(((s.start + s.end) / 2 - 90) * RAD);
      ctx.font = `700 ${size}px system-ui, "Segoe UI", Roboto, sans-serif`;
      let text = s.label;
      const maxLen = outer - inner;
      if (ctx.measureText(text).width > maxLen) {
        // Primero achica la letra un poco, después recorta
        const shrink = Math.max(0.62, maxLen / ctx.measureText(text).width);
        size *= shrink;
        ctx.font = `700 ${size}px system-ui, "Segoe UI", Roboto, sans-serif`;
        while (text.length > 2 && ctx.measureText(text + '…').width > maxLen) text = text.slice(0, -1);
        if (text !== s.label) text = text.trimEnd() + '…';
      }
      ctx.fillStyle = s.ink || '#fff';
      ctx.shadowColor = s.ink === '#1a1238' ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = size * 0.25;
      ctx.fillText(text, outer, 0);
      ctx.restore();
    }

    // Aro dorado con lamparitas
    const ring = ctx.createLinearGradient(-R, -R, R, R);
    ring.addColorStop(0, '#ffe29a');
    ring.addColorStop(0.45, '#d99a2b');
    ring.addColorStop(0.7, '#ffd774');
    ring.addColorStop(1, '#b7781a');
    ctx.beginPath();
    ctx.arc(0, 0, R - rim / 2, 0, Math.PI * 2);
    ctx.lineWidth = rim;
    ctx.strokeStyle = ring;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, R * 0.008);
    ctx.strokeStyle = 'rgba(80, 45, 0, 0.55)';
    ctx.stroke();
    const bulbs = 28;
    for (let i = 0; i < bulbs; i++) {
      const a = (i / bulbs) * Math.PI * 2;
      const x = Math.cos(a) * (R - rim / 2);
      const y = Math.sin(a) * (R - rim / 2);
      const g = ctx.createRadialGradient(x, y, 0, x, y, rim * 0.34);
      g.addColorStop(0, '#fffdf2');
      g.addColorStop(0.6, i % 2 ? '#fff1b8' : '#ffd36b');
      g.addColorStop(1, 'rgba(255, 200, 80, 0)');
      ctx.beginPath();
      ctx.arc(x, y, rim * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
    }
  }

  setRotation(deg) {
    this.rotation = deg;
    this.canvas.style.transform = `rotate(${deg}deg)`;
  }

  indexUnderPointer() {
    return segmentAt(this.segments, pointerLocalAngle(this.rotation));
  }

  /** Deja la flecha sobre el sector `index` sin animar (por ejemplo, al reabrir la app). */
  showIndex(index) {
    if (index < 0 || !this.segments[index]) return;
    if (this.indexUnderPointer() === index) return;
    this.setRotation(targetRotation(this.rotation, this.segments[index], 0.5, 0));
  }

  /** Gira hasta que la flecha quede dentro del sector `index`. */
  spinTo(index, { onTick, duration = 6800 } = {}) {
    const seg = this.segments[index];
    if (!seg) return Promise.reject(new Error('Sector inexistente'));
    const frac = 0.15 + Math.random() * 0.7; // dónde dentro del sector: solo estética
    const turns = 6 + Math.floor(Math.random() * 3);
    const from = this.rotation;
    const to = targetRotation(from, seg, frac, turns);
    this.spinning = true;
    let last = this.indexUnderPointer();
    return new Promise((resolve) => {
      const t0 = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / duration);
        const e = 1 - Math.pow(1 - t, 4); // frena despacio al final
        this.setRotation(from + (to - from) * e);
        const cur = this.indexUnderPointer();
        if (cur !== last) {
          last = cur;
          onTick && onTick(1 - e);
        }
        if (t < 1) requestAnimationFrame(step);
        else {
          this.setRotation(to);
          this.spinning = false;
          resolve(index);
        }
      };
      requestAnimationFrame(step);
    });
  }
}
