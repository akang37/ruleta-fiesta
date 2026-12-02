// Genera los íconos PNG de la app (una ruleta) sin dependencias externas.
// Uso: node tools/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const COLORS = ['#3d7bff', '#ff6b5a', '#19b9a0', '#ffb547', '#a777ff', '#e0457b', '#5ccf6a', '#ff8fb8'];
const BG = '#120c2c';
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Color de un punto (coordenadas normalizadas: centro 0,0; radio de la rueda = 1)
function sample(x, y, rounded) {
  const r = Math.hypot(x, y);
  const bg = hex(BG);
  if (rounded) {
    // fondo con esquinas redondeadas (para el ícono "any")
    const m = 1.12, k = 0.32;
    const dx = Math.max(Math.abs(x) - (m - k), 0), dy = Math.max(Math.abs(y) - (m - k), 0);
    if (Math.hypot(dx, dy) > k) return [0, 0, 0, 0];
  }
  if (r > 1) return [...bg, 255];
  if (r > 0.86) {
    // aro dorado con lamparitas
    const a = Math.atan2(y, x);
    const bulb = Math.abs(((a / (Math.PI * 2)) * 16 + 16) % 1 - 0.5) < 0.16 && Math.abs(r - 0.93) < 0.035;
    if (bulb) return [255, 248, 220, 255];
    const t = (x + y + 2) / 4;
    return [Math.round(246 - 40 * t), Math.round(196 - 50 * t), Math.round(83 - 40 * t), 255];
  }
  if (r < 0.22) {
    if (r > 0.185) return [...hex('#120c2c'), 255];
    const t = Math.min(1, Math.hypot(x + 0.06, y + 0.06) / 0.22);
    return [Math.round(255 - 30 * t), Math.round(232 - 60 * t), Math.round(160 - 110 * t), 255];
  }
  let a = Math.atan2(y, x) + Math.PI / 2;
  if (a < 0) a += Math.PI * 2;
  const seg = Math.floor((a / (Math.PI * 2)) * 8) % 8;
  const c = hex(COLORS[seg]);
  const shade = 1 - 0.18 * (r - 0.22);
  return [c[0] * shade, c[1] * shade, c[2] * shade, 255].map(Math.round);
}

function pointer(x, y) {
  // flecha dorada arriba, apuntando hacia abajo
  const top = -1.07, tip = -0.74, half = 0.15;
  if (y < top || y > tip) return false;
  const w = half * (1 - (y - top) / (tip - top));
  return Math.abs(x) <= w;
}

function render(size, { scale, rounded }) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let acc = [0, 0, 0, 0];
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = ((px + (sx + 0.5) / ss) / size - 0.5) * 2 / scale;
          const y = ((py + (sy + 0.5) / ss) / size - 0.5) * 2 / scale;
          let c = sample(x, y, rounded);
          if (c[3] && pointer(x, y)) c = [255, 214, 110, 255];
          acc = acc.map((v, i) => v + (i < 3 ? c[i] * c[3] : c[3]));
        }
      }
      const n = ss * ss;
      const alpha = acc[3] / n;
      const o = (py * size + px) * 4;
      buf[o] = alpha ? Math.round(acc[0] / acc[3]) : 0;
      buf[o + 1] = alpha ? Math.round(acc[1] / acc[3]) : 0;
      buf[o + 2] = alpha ? Math.round(acc[2] / acc[3]) : 0;
      buf[o + 3] = Math.round(alpha);
    }
  }
  return png(size, buf);
}

const out = new URL('../icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), render(192, { scale: 0.84, rounded: true }));
writeFileSync(new URL('icon-512.png', out), render(512, { scale: 0.84, rounded: true }));
writeFileSync(new URL('maskable-512.png', out), render(512, { scale: 0.66, rounded: false }));
console.log('Íconos generados en icons/');
