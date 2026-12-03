// Motor del sorteo: lógica pura, sin pantalla ni almacenamiento.
// Todo lo que decide quién gana qué está acá, y se prueba en Node (tests/engine.test.mjs).

export const FIRST_PRIZES = Object.freeze([
  { id: 'samsung', name: 'Premio Samsung', units: 12 },
  { id: 'skf', name: 'Auriculares SKF', units: 10 },
  { id: 'secador', name: 'Secador Philips', units: 1 },
  { id: 'planchita', name: 'Planchita de pelo Philips', units: 1 },
  { id: 'depfacial', name: 'Depiladora facial Philips', units: 1 },
  { id: 'oneblade', name: 'OneBlade Philips', units: 1 },
  { id: 'afeitadora', name: 'Afeitadora Philips', units: 1 },
  { id: 'multigroom', name: 'Multigroom Philips', units: 2 },
  { id: 'recortador', name: 'Recortador de precisión Philips', units: 1 },
  { id: 'termo', name: 'Termo', units: 1 },
  { id: 'tablapicada', name: 'Tabla de picada', units: 2 },
  { id: 'tablita', name: 'Tablita chiquita', units: 3 },
  { id: 'matelisto', name: 'Matelisto', units: 5 },
].map(Object.freeze));

/** Cantidad total de premios de la ruleta (suma de unidades). */
export const TOTAL_PRIZE_UNITS = FIRST_PRIZES.reduce((a, p) => a + p.units, 0);

export const NO_PRIZE_TEXT = 'Uy, eso estuvo cerquita...';
export const NO_PRIZE_LABEL = 'Sin premio';

// Etapas: la ruleta, el sorteo de premios sobrantes y la ruleta cerrada.
export const PHASES = Object.freeze(['first', 'leftover', 'done']);
export const LEFTOVER_OUTCOMES = Object.freeze(['pending', 'won', 'absent']);

const FIRST_BY_ID = new Map(FIRST_PRIZES.map((p) => [p.id, p]));
export function firstPrize(id) {
  return FIRST_BY_ID.get(id) || null;
}
export function firstPrizeName(id) {
  return id ? (FIRST_BY_ID.get(id)?.name ?? id) : NO_PRIZE_LABEL;
}

// ---------------------------------------------------------------------------
// Azar
// ---------------------------------------------------------------------------

const TWO32 = 4294967296;

/** Entero de 32 bits del generador criptográfico del dispositivo. */
export function cryptoUint32() {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0];
}

/**
 * Entero uniforme en [0, n). Usa rejection sampling: descarta los valores
 * de la "cola" que harían que algunos resultados salgan más que otros.
 */
export function randomInt(n, rng = cryptoUint32) {
  if (!Number.isSafeInteger(n) || n < 1 || n > TWO32) throw new RangeError(`randomInt: n inválido (${n})`);
  const limit = TWO32 - (TWO32 % n); // el mayor múltiplo de n que entra en 32 bits
  for (;;) {
    const x = rng();
    if (x < limit) return x % n;
  }
}

// ---------------------------------------------------------------------------
// Datos de entrada
// ---------------------------------------------------------------------------

/** DNI: solo dígitos. Se quitan ceros a la izquierda para que "01234" y "1234" sean el mismo. */
export function normalizeDni(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  if (/^0+$/.test(s)) return null;
  return s.replace(/^0+/, '');
}

const byTs = (a, b) => a.ts - b.ts || (a.dni < b.dni ? -1 : a.dni > b.dni ? 1 : 0);

// ---------------------------------------------------------------------------
// La ruleta: el bowl de papelitos
// ---------------------------------------------------------------------------
// state = {
//   config:   { phase, queueCount, queueSpinsAtSet, ... },
//   spins:    [{ dni, prizeId|null, ts }],
//   leftover: [{ id, prizeId, dni, outcome, ts }],
// }

/** Unidades que quedan de cada premio. */
export function firstPrizeRemaining(state) {
  const rem = {};
  for (const p of FIRST_PRIZES) rem[p.id] = p.units;
  for (const s of state.spins) if (s.prizeId) rem[s.prizeId] -= 1;
  for (const l of state.leftover) if (l.outcome === 'won') rem[l.prizeId] -= 1;
  return rem;
}

export function totalRemaining(rem) {
  return Object.values(rem).reduce((a, b) => a + Math.max(0, b), 0);
}

/**
 * Personas que faltan girar según el último número cargado.
 * Al cargar "Quedan X en la fila" se guarda X y cuántos habían girado en ese momento.
 */
export function pendingPeople(state) {
  const c = state.config;
  if (c.queueCount == null) return null;
  return Math.max(0, c.queueCount - (state.spins.length - (c.queueSpinsAtSet || 0)));
}

/**
 * El bowl de la próxima tirada: un papelito por unidad de premio que queda,
 * más papelitos "sin premio" hasta igualar las personas que faltan girar.
 */
export function firstBowl(state) {
  const rem = firstPrizeRemaining(state);
  const entries = FIRST_PRIZES.filter((p) => rem[p.id] > 0).map((p) => ({ prizeId: p.id, count: rem[p.id] }));
  const prizeTickets = entries.reduce((a, e) => a + e.count, 0);
  const pending = pendingPeople(state);
  const blanks = pending == null ? 0 : Math.max(0, pending - prizeTickets);
  return { entries, blanks, prizeTickets, total: prizeTickets + blanks, pending };
}

/** Saca un papelito del bowl. Devuelve el id del premio, o null si salió "sin premio". */
export function drawFromBowl(bowl, rng = cryptoUint32) {
  if (bowl.total <= 0) return null;
  let r = randomInt(bowl.total, rng);
  for (const e of bowl.entries) {
    if (r < e.count) return e.prizeId;
    r -= e.count;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Premios sobrantes: sorteo por DNI entre quienes giraron y no ganaron
// ---------------------------------------------------------------------------

/** Quiénes entran: giraron y no ganaron, sin quienes ya ganaron un sobrante ni quienes no estaban. */
export function leftoverEligible(state) {
  const out = new Set(state.leftover.filter((l) => l.outcome === 'won' || l.outcome === 'absent').map((l) => l.dni));
  return state.spins.filter((s) => !s.prizeId && !out.has(s.dni)).sort(byTs);
}

export function leftoverStatus(state) {
  const pending = state.leftover.find((l) => l.outcome === 'pending') || null;
  const rem = firstPrizeRemaining(state);
  const units = [];
  for (const p of FIRST_PRIZES) for (let i = 0; i < rem[p.id]; i++) units.push(p.id);
  const eligible = leftoverEligible(state);
  const nextPrizeId = pending ? pending.prizeId : units[0] ?? null;
  const awarded = state.leftover.filter((l) => l.outcome === 'won').length;
  const done = !pending && (units.length === 0 || eligible.length === 0);
  return { pending, units, eligible, nextPrizeId, awarded, done };
}

/** Elige uno de la lista con la misma probabilidad para todos. */
export function pickUniform(list, rng = cryptoUint32) {
  if (!list.length) return null;
  return list[randomInt(list.length, rng)];
}

// ---------------------------------------------------------------------------
// Geometría de la ruleta (ángulos en grados, sentido horario, 0 = arriba)
// ---------------------------------------------------------------------------

export function mod(a, n) {
  return ((a % n) + n) % n;
}

/** Asigna a cada ítem un arco proporcional a su peso. */
export function layoutSegments(items) {
  const total = items.reduce((a, it) => a + it.weight, 0);
  let acc = 0;
  return items.map((it, i) => {
    const start = (acc / total) * 360;
    acc += it.weight;
    const end = i === items.length - 1 ? 360 : (acc / total) * 360;
    return { ...it, start, end };
  });
}

/**
 * Sectores de la ruleta. Cada premio ocupa un arco proporcional a sus papelitos.
 * Los papelitos "sin premio" se reparten en porciones iguales entre los premios,
 * para que la rueda alterne colores; el área total sigue siendo la proporción real.
 */
export function firstWheelItems(bowl) {
  const items = [];
  const n = bowl.entries.length;
  if (bowl.total <= 0) return [{ key: 'blank-0', prizeId: null, weight: 1 }];
  if (n === 0) return [{ key: 'blank-0', prizeId: null, weight: bowl.blanks }];
  bowl.entries.forEach((e, i) => {
    items.push({ key: e.prizeId, prizeId: e.prizeId, weight: e.count });
    if (bowl.blanks > 0) items.push({ key: `blank-${i}`, prizeId: null, weight: bowl.blanks / n });
  });
  return items;
}

/** Sector donde tiene que frenar la rueda para mostrar un resultado ya decidido. */
export function segmentIndexForPrize(segments, prizeId, rng = cryptoUint32) {
  if (prizeId) return segments.findIndex((s) => s.prizeId === prizeId);
  const blanks = segments.map((s, i) => (s.prizeId ? -1 : i)).filter((i) => i >= 0);
  return blanks.length ? blanks[randomInt(blanks.length, rng)] : -1;
}

/** Ángulo de la rueda (en su propio sistema) que queda bajo la flecha de arriba. */
export function pointerLocalAngle(rotation) {
  return mod(-rotation, 360);
}

export function segmentAt(segments, localAngle) {
  const a = mod(localAngle, 360);
  for (let i = 0; i < segments.length; i++) if (a >= segments[i].start && a < segments[i].end) return i;
  return segments.length - 1;
}

/**
 * Rotación final para que la flecha quede dentro del sector `seg`,
 * en la fracción `frac` de su arco, después de `turns` vueltas completas.
 */
export function targetRotation(current, seg, frac, turns) {
  const theta = seg.start + frac * (seg.end - seg.start);
  const delta = mod(mod(-theta, 360) - mod(current, 360), 360);
  return current + turns * 360 + delta;
}

// ---------------------------------------------------------------------------
// Exportación
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
export function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
export function fmtTime(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function stampForFile(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // evita que Excel lo interprete como fórmula
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const LEFTOVER_OUTCOME_TEXT = { pending: 'Sorteado, sin confirmar', won: 'Ganó', absent: 'No estaba' };

/**
 * Un solo CSV con todo, separado por punto y coma (Excel en español lo abre en columnas).
 * Empieza con BOM para que Excel respete los acentos.
 */
export function buildResultsCsv(state) {
  const rows = [['Etapa', 'Premio', 'DNI', 'Resultado', 'Fecha y hora']];
  for (const s of [...state.spins].sort(byTs)) {
    rows.push(['Ruleta', s.prizeId ? firstPrizeName(s.prizeId) : '', s.dni, s.prizeId ? 'Ganó' : 'Sin premio', fmtDateTime(s.ts)]);
  }
  for (const l of [...state.leftover].sort((a, b) => a.ts - b.ts)) {
    rows.push(['Premios sobrantes', firstPrizeName(l.prizeId), l.dni, LEFTOVER_OUTCOME_TEXT[l.outcome] || l.outcome, fmtDateTime(l.ts)]);
  }
  return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
