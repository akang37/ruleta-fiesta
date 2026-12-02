// Datos guardados en la tablet (IndexedDB). Cada sorteo se decide y se guarda
// en una sola transacción, antes de que empiece la animación.
import * as E from './engine.js';
import { APP_VERSION } from './version.js';

let DB_NAME = 'ruleta-fiesta';
const DB_VERSION = 1;
const ALL = ['kv', 'spins', 'leftover', 'finals', 'log'];

export class AppError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/** Solo para pruebas: usar otra base de datos. */
export function useDatabase(name) {
  DB_NAME = name;
  dbPromise = null;
}

let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('kv', { keyPath: 'key' });
        db.createObjectStore('spins', { keyPath: 'dni' });
        db.createObjectStore('leftover', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('finals', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('log', { keyPath: 'id', autoIncrement: true });
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('La base de datos está bloqueada por otra pestaña.'));
    });
    dbPromise.catch(() => (dbPromise = null));
  }
  return dbPromise;
}

const req = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

async function run(stores, mode, fn) {
  const db = await openDb();
  const tx = db.transaction(stores, mode, { durability: 'strict' });
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new AppError('ABORTED'));
  });
  let result;
  try {
    result = await fn(tx);
  } catch (e) {
    try {
      tx.abort();
    } catch {}
    await finished.catch(() => {});
    throw e;
  }
  await finished;
  return result;
}

export const DEFAULT_CONFIG = Object.freeze({
  key: 'config',
  phase: 'first',
  queueCount: null,
  queueSpinsAtSet: 0,
  changes: 0,
  lastBackupChanges: 0,
  title: 'Ruleta de premios',
  sound: true,
});

async function loadTx(tx) {
  const [config, spins, leftover, finals] = await Promise.all([
    req(tx.objectStore('kv').get('config')),
    req(tx.objectStore('spins').getAll()),
    req(tx.objectStore('leftover').getAll()),
    req(tx.objectStore('finals').getAll()),
  ]);
  return { config: { ...DEFAULT_CONFIG, ...(config || {}) }, spins, leftover, finals };
}

function saveConfig(tx, config, patch = {}, countsAsChange = true) {
  const next = { ...config, ...patch, key: 'config' };
  if (countsAsChange) next.changes = (config.changes || 0) + 1;
  tx.objectStore('kv').put(next);
  return next;
}

function addLog(tx, action, detail = '') {
  tx.objectStore('log').add({ ts: Date.now(), action, detail });
}

export async function getState() {
  return run(['kv', 'spins', 'leftover', 'finals'], 'readonly', loadTx);
}

export async function getLog() {
  const all = await run(['log'], 'readonly', (tx) => req(tx.objectStore('log').getAll()));
  return all.sort((a, b) => b.id - a.id);
}

export async function dniExists(dni) {
  const r = await run(['spins'], 'readonly', (tx) => req(tx.objectStore('spins').get(dni)));
  return !!r;
}

// ---------------------------------------------------------------------------
// Primera ruleta
// ---------------------------------------------------------------------------

/** Decide y guarda la tirada. Devuelve la tirada y el bowl tal como estaba antes de sacar. */
export async function spinFirst(person, rng) {
  const dni = E.normalizeDni(person.dni);
  const nombre = E.normalizeName(person.nombre);
  const apellido = E.normalizeName(person.apellido);
  if (!dni || !nombre || !apellido) throw new AppError('INVALID');
  return run(['kv', 'spins', 'leftover', 'finals'], 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    if (st.config.phase !== 'first') throw new AppError('CLOSED');
    if (st.config.queueCount == null) throw new AppError('NO_QUEUE');
    if (await req(tx.objectStore('spins').get(dni))) throw new AppError('DUPLICATE');
    const bowl = E.firstBowl(st);
    const prizeId = E.drawFromBowl(bowl, rng);
    const spin = { dni, nombre, apellido, prizeId, ts: Date.now() };
    tx.objectStore('spins').add(spin);
    saveConfig(tx, st.config);
    return { spin, bowl };
  });
}

/** Carga cuántas personas hay (o quedan) en la fila. */
export async function setQueue(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 100000) throw new AppError('INVALID');
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    if (st.config.phase !== 'first') throw new AppError('CLOSED');
    const first = st.config.queueCount == null;
    const before = E.pendingPeople(st);
    saveConfig(tx, st.config, { queueCount: n, queueSpinsAtSet: st.spins.length });
    addLog(tx, first ? 'Fila cargada' : 'Quedan X en la fila', first ? `${n} personas` : `Quedan ${n} (antes: ${before})`);
  });
}

// ---------------------------------------------------------------------------
// Etapas
// ---------------------------------------------------------------------------

export async function setPhase(target) {
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    const from = st.config.phase;
    const remaining = E.totalRemaining(E.firstPrizeRemaining(st));
    if (target === from) return;
    if (target === 'leftover') {
      if (from !== 'first') throw new AppError('BAD_PHASE');
      if (!st.spins.length) throw new AppError('NO_SPINS');
      if (!remaining) throw new AppError('NO_LEFTOVER');
      addLog(tx, 'Paso a premios sobrantes', `${remaining} premios sin salir`);
    } else if (target === 'final') {
      if (from !== 'first' && from !== 'leftover') throw new AppError('BAD_PHASE');
      if (!st.spins.length) throw new AppError('NO_SPINS');
      if (st.leftover.some((l) => l.outcome === 'pending')) throw new AppError('PENDING');
      addLog(tx, 'Paso a la final', remaining ? `Quedaron ${remaining} premios de la primera ruleta sin asignar` : '');
    } else if (target === 'first') {
      if (st.leftover.length || st.finals.length) throw new AppError('ALREADY_DRAWN');
      addLog(tx, 'Vuelta a la primera ruleta');
    } else {
      throw new AppError('BAD_PHASE');
    }
    saveConfig(tx, st.config, { phase: target });
  });
}

// ---------------------------------------------------------------------------
// Premios sobrantes
// ---------------------------------------------------------------------------

/** Sortea el próximo premio sobrante (o devuelve el sorteo pendiente). */
export async function drawLeftover(rng) {
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    if (st.config.phase !== 'leftover') throw new AppError('BAD_PHASE');
    const s = E.leftoverStatus(st);
    if (s.pending) return { entry: s.pending, eligible: s.eligible, fresh: false };
    if (!s.nextPrizeId) throw new AppError('NOTHING_LEFT');
    if (!s.eligible.length) throw new AppError('NO_ELIGIBLE');
    const person = E.pickUniform(s.eligible, rng);
    const entry = { prizeId: s.nextPrizeId, dni: person.dni, outcome: 'pending', ts: Date.now() };
    entry.id = await req(tx.objectStore('leftover').add(entry));
    const redraw = st.leftover.some((l) => l.prizeId === s.nextPrizeId && l.outcome === 'absent');
    addLog(tx, redraw ? 'Re-sorteo de sobrante' : 'Sorteo de sobrante', `${E.firstPrizeName(entry.prizeId)}: salió ${E.fullName(person)} (DNI ${person.dni}) entre ${s.eligible.length}`);
    saveConfig(tx, st.config);
    return { entry, eligible: s.eligible, fresh: true };
  });
}

export async function resolveLeftover(id, outcome) {
  if (outcome !== 'won' && outcome !== 'absent') throw new AppError('INVALID');
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    const entry = st.leftover.find((l) => l.id === id);
    if (!entry || entry.outcome !== 'pending') throw new AppError('NOT_PENDING');
    const person = st.spins.find((s) => s.dni === entry.dni);
    tx.objectStore('leftover').put({ ...entry, outcome, resolvedAt: Date.now() });
    addLog(tx, outcome === 'won' ? 'Sobrante entregado' : 'Sobrante: no está', `${E.firstPrizeName(entry.prizeId)}: ${E.fullName(person)} (DNI ${entry.dni})`);
    saveConfig(tx, st.config);
  });
}

// ---------------------------------------------------------------------------
// Ruleta final
// ---------------------------------------------------------------------------

export async function drawFinal(rng) {
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    if (st.config.phase !== 'final') throw new AppError('BAD_PHASE');
    const idx = E.finalCurrent(st);
    if (idx == null) throw new AppError('FINAL_DONE');
    const eligible = E.finalEligible(st, idx);
    const pending = E.finalPending(st);
    if (pending) return { entry: pending, eligible, fresh: false };
    if (!eligible.length) throw new AppError('NO_ELIGIBLE');
    const person = E.pickUniform(eligible, rng);
    const entry = { prizeIdx: idx, dni: person.dni, outcome: 'pending', ts: Date.now() };
    entry.id = await req(tx.objectStore('finals').add(entry));
    const redraw = st.finals.some((f) => f.prizeIdx === idx);
    addLog(tx, redraw ? 'Re-sorteo de la final' : 'Giro de la final', `${E.FINAL_PRIZES[idx].name}: salió ${E.fullName(person)} (DNI ${person.dni}) entre ${eligible.length}`);
    saveConfig(tx, st.config);
    return { entry, eligible, fresh: true };
  });
}

const FINAL_LOG = {
  won: 'Final: gana',
  won_ceded: 'Final: gana y cede su premio anterior',
  absent: 'Final: no está',
  declined: 'Final: prefiere su premio anterior',
};

export async function resolveFinal(id, outcome) {
  if (!FINAL_LOG[outcome]) throw new AppError('INVALID');
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    const entry = st.finals.find((f) => f.id === id);
    if (!entry || entry.outcome !== 'pending') throw new AppError('NOT_PENDING');
    const prev = E.previousPrizeId(st, entry.dni);
    if (outcome === 'won' && prev) throw new AppError('HAS_PREVIOUS');
    if ((outcome === 'won_ceded' || outcome === 'declined') && !prev) throw new AppError('NO_PREVIOUS');
    const person = st.spins.find((s) => s.dni === entry.dni);
    tx.objectStore('finals').put({ ...entry, outcome, resolvedAt: Date.now() });
    const extra = prev ? ` · premio anterior: ${E.firstPrizeName(prev)}` : '';
    addLog(tx, FINAL_LOG[outcome], `${E.FINAL_PRIZES[entry.prizeIdx].name}: ${E.fullName(person)} (DNI ${entry.dni})${extra}`);
    saveConfig(tx, st.config);
  });
}

/** Cuando no queda nadie para un premio mayor, se deja sin asignar y se sigue. */
export async function leaveFinalUnassigned() {
  return run(ALL, 'readwrite', async (tx) => {
    const st = await loadTx(tx);
    if (st.config.phase !== 'final') throw new AppError('BAD_PHASE');
    const idx = E.finalCurrent(st);
    if (idx == null) throw new AppError('FINAL_DONE');
    if (E.finalPending(st)) throw new AppError('PENDING');
    if (E.finalEligible(st, idx).length) throw new AppError('HAS_ELIGIBLE');
    tx.objectStore('finals').add({ prizeIdx: idx, dni: null, outcome: 'unassigned', ts: Date.now() });
    addLog(tx, 'Final: premio sin asignar', `${E.FINAL_PRIZES[idx].name}: no quedaban participantes`);
    saveConfig(tx, st.config);
  });
}

// ---------------------------------------------------------------------------
// Ajustes, registro y respaldo
// ---------------------------------------------------------------------------

export async function updateSettings(patch) {
  const allowed = {};
  if (typeof patch.title === 'string') allowed.title = patch.title.trim().slice(0, 60) || DEFAULT_CONFIG.title;
  if (typeof patch.sound === 'boolean') allowed.sound = patch.sound;
  return run(['kv'], 'readwrite', async (tx) => {
    const cfg = { ...DEFAULT_CONFIG, ...((await req(tx.objectStore('kv').get('config'))) || {}) };
    saveConfig(tx, cfg, allowed, false);
  });
}

export async function logAction(action, detail) {
  return run(['log'], 'readwrite', async (tx) => addLog(tx, action, detail));
}

export async function exportBackup() {
  return run(ALL, 'readwrite', async (tx) => {
    const [kv, spins, leftover, finals, log] = await Promise.all(ALL.map((s) => req(tx.objectStore(s).getAll())));
    const config = { ...DEFAULT_CONFIG, ...(kv.find((k) => k.key === 'config') || {}) };
    const exportedAt = Date.now();
    const backup = { format: 'ruleta-fiesta-respaldo', formatVersion: 1, appVersion: APP_VERSION, exportedAt, kv, spins, leftover, finals, log };
    saveConfig(tx, config, { lastBackupChanges: config.changes }, false);
    addLog(tx, 'Respaldo descargado', `${spins.length} tiradas`);
    return backup;
  });
}

export function validateBackup(b) {
  const bad = (m) => {
    throw new AppError('BAD_BACKUP', m);
  };
  if (!b || b.format !== 'ruleta-fiesta-respaldo') bad('El archivo no es un respaldo de esta app.');
  if (b.formatVersion !== 1) bad('El respaldo es de una versión que esta app no reconoce.');
  for (const k of ALL) if (!Array.isArray(b[k])) bad(`Falta la sección "${k}".`);
  const dnis = new Set();
  for (const s of b.spins) {
    if (!s || typeof s.dni !== 'string' || !E.normalizeDni(s.dni) || typeof s.nombre !== 'string' || typeof s.ts !== 'number') bad('Hay una tirada con datos inválidos.');
    if (s.prizeId !== null && !E.firstPrize(s.prizeId)) bad('Hay una tirada con un premio desconocido.');
    if (dnis.has(s.dni)) bad('Hay un DNI repetido.');
    dnis.add(s.dni);
  }
  for (const l of b.leftover) if (!E.LEFTOVER_OUTCOMES.includes(l.outcome) || !E.firstPrize(l.prizeId) || typeof l.id !== 'number') bad('Hay un sorteo de sobrantes inválido.');
  for (const f of b.finals) if (!E.FINAL_OUTCOMES.includes(f.outcome) || !(f.prizeIdx in E.FINAL_PRIZES) || typeof f.id !== 'number') bad('Hay un giro de la final inválido.');
  const cfg = b.kv.find((k) => k.key === 'config');
  if (!cfg || !['first', 'leftover', 'final'].includes(cfg.phase)) bad('Falta la configuración.');
  return { spins: b.spins.length, exportedAt: b.exportedAt, phase: cfg.phase, hasPin: b.kv.some((k) => k.key === 'auth') };
}

export async function restoreBackup(b) {
  validateBackup(b);
  return run(ALL, 'readwrite', async (tx) => {
    for (const s of ALL) tx.objectStore(s).clear();
    for (const s of ALL) for (const row of b[s]) tx.objectStore(s).put(row);
    // Tras restaurar, el respaldo está al día.
    const cfg = { ...DEFAULT_CONFIG, ...b.kv.find((k) => k.key === 'config') };
    tx.objectStore('kv').put({ ...cfg, lastBackupChanges: cfg.changes });
    addLog(tx, 'Respaldo restaurado', `Respaldo del ${E.fmtDateTime(b.exportedAt)} · ${b.spins.length} tiradas`);
  });
}

/** Borra todos los datos del sorteo. Mantiene el PIN, el título y el sonido. */
export async function resetData() {
  return run(ALL, 'readwrite', async (tx) => {
    const cfg = { ...DEFAULT_CONFIG, ...((await req(tx.objectStore('kv').get('config'))) || {}) };
    for (const s of ['spins', 'leftover', 'finals', 'log']) tx.objectStore(s).clear();
    tx.objectStore('kv').put({ ...DEFAULT_CONFIG, title: cfg.title, sound: cfg.sound });
    addLog(tx, 'Datos borrados', 'Se borraron tiradas, sorteos y registro. Se mantuvo el PIN.');
  });
}

// ---------------------------------------------------------------------------
// PIN de administración
// ---------------------------------------------------------------------------

const PIN_ITERATIONS = 150000;
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function hashPin(pin, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return b64(bits);
}

export function validPin(pin) {
  return /^\d{4,8}$/.test(pin);
}

async function getAuth() {
  return run(['kv'], 'readonly', (tx) => req(tx.objectStore('kv').get('auth')));
}

export async function hasPin() {
  return !!(await getAuth());
}

export async function setPin(pin) {
  if (!validPin(pin)) throw new AppError('INVALID_PIN');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await hashPin(pin, salt, PIN_ITERATIONS);
  const existed = await hasPin();
  return run(['kv', 'log'], 'readwrite', async (tx) => {
    tx.objectStore('kv').put({ key: 'auth', salt: b64(salt), hash, iterations: PIN_ITERATIONS, fails: 0, lockUntil: 0 });
    addLog(tx, existed ? 'PIN cambiado' : 'PIN definido');
  });
}

/** Espera tras intentos fallidos: a partir del 3.º, 5 s, 10 s, 20 s... hasta 2 minutos. Nunca bloquea para siempre. */
export function waitAfterFails(fails) {
  if (fails < 3) return 0;
  return Math.min(120000, 5000 * 2 ** (fails - 3));
}

/** Milisegundos que faltan para poder volver a intentar el PIN (0 si se puede ya). */
export async function pinWaitMs() {
  const auth = await getAuth();
  return auth ? Math.max(0, (auth.lockUntil || 0) - Date.now()) : 0;
}

export async function checkPin(pin) {
  const auth = await getAuth();
  if (!auth) return { ok: false, noPin: true };
  const now = Date.now();
  if (auth.lockUntil > now) return { ok: false, waitMs: auth.lockUntil - now };
  const ok = (await hashPin(String(pin), unb64(auth.salt), auth.iterations)) === auth.hash;
  const fails = ok ? 0 : (auth.fails || 0) + 1;
  const waitMs = ok ? 0 : waitAfterFails(fails);
  await run(['kv', 'log'], 'readwrite', async (tx) => {
    const cur = await req(tx.objectStore('kv').get('auth'));
    tx.objectStore('kv').put({ ...cur, fails, lockUntil: waitMs ? Date.now() + waitMs : 0 });
    if (!ok && fails >= 3) addLog(tx, 'PIN incorrecto', `${fails} intentos seguidos`);
  });
  return ok ? { ok: true } : { ok: false, waitMs };
}
