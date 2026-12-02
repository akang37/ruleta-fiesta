// Pantallas, panel de administración y diálogos.
import * as E from './engine.js';
import * as S from './store.js';
import { Wheel } from './wheel.js';
import { Sound, confetti } from './fx.js';
import { APP_VERSION } from './version.js';

const CACHE_NAME = 'ruleta-app';
const BACKUP_EVERY = 10; // cambios entre recordatorios de respaldo
const LONG_PRESS_MS = 1200;
const ADMIN_IDLE_MS = 5 * 60 * 1000;

const PRIZE_COLORS = {
  samsung: ['#3d7bff', '#ffffff'],
  skf: ['#19b9a0', '#ffffff'],
  secador: ['#ff6b5a', '#ffffff'],
  planchita: ['#ff8fb8', '#1a1238'],
  depfacial: ['#a777ff', '#ffffff'],
  oneblade: ['#ffb547', '#1a1238'],
  afeitadora: ['#5ccf6a', '#1a1238'],
  multigroom: ['#e0457b', '#ffffff'],
  recortador: ['#c9e265', '#1a1238'],
};
const BLANK_COLORS = ['#2c2460', '#cfc6f0'];
const NAME_COLORS = [
  ['#3d7bff', '#ffffff'], ['#ff6b5a', '#ffffff'], ['#19b9a0', '#ffffff'], ['#ffb547', '#1a1238'],
  ['#a777ff', '#ffffff'], ['#e0457b', '#ffffff'], ['#5ccf6a', '#1a1238'], ['#ff8fb8', '#1a1238'],
];

const ERRORS = {
  NO_QUEUE: 'Todavía no se cargó la cantidad de personas de la fila. Se carga desde el panel.',
  CLOSED: 'La primera ruleta ya está cerrada.',
  DUPLICATE: 'Este DNI ya participó.',
  INVALID: 'Hay datos inválidos.',
  NO_ELIGIBLE: 'No quedan participantes para sortear.',
  NOTHING_LEFT: 'No quedan premios para sortear.',
  FINAL_DONE: 'Ya se sortearon los tres premios mayores.',
  NO_SPINS: 'Todavía no giró nadie en la primera ruleta.',
  PENDING: 'Primero hay que resolver el sorteo que está en pantalla.',
  ALREADY_DRAWN: 'Ya hubo sorteos de sobrantes o de la final: no se puede volver a la primera ruleta.',
  NO_LEFTOVER: 'No quedan premios sobrantes.',
  BAD_PHASE: 'Esa acción no corresponde a la etapa actual.',
  NOT_PENDING: 'Ese sorteo ya estaba resuelto.',
  HAS_PREVIOUS: 'Esta persona tiene un premio anterior: hay que elegir con cuál se queda.',
  NO_PREVIOUS: 'Esta persona no tiene premio anterior.',
  HAS_ELIGIBLE: 'Todavía quedan participantes para este premio.',
};
const errorText = (e) => (e && e.code === 'BAD_BACKUP' ? e.message : (e && ERRORS[e.code]) || (e && e.message) || 'Error desconocido.');

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const lastDigits = (dni) => dni.slice(-3);

const el = {
  title: $('#title'),
  backupDot: $('#backupDot'),
  hub: $('#hub'),
  side: $('#side'),
  overlay: $('#overlay'),
  overlayCard: $('#overlayCard'),
  admin: $('#admin'),
  dialog: $('#dialog'),
  dialogCard: $('#dialogCard'),
  confetti: $('#confetti'),
  restoreFile: $('#restoreFile'),
};

let state = null;
let pinSet = false;
let wheel = null;
const sound = new Sound();
const ui = {
  person: null, // quien está por girar en la primera ruleta
  prefill: null, // datos para volver a mostrar en el formulario
  registerError: '',
  busy: false,
  spinning: false,
  overlay: null, // { type: 'first', spin } | { type: 'celebrate', ... }
  notice: '',
  adminOpen: false,
  showAll: false,
};

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

async function boot() {
  wheel = new Wheel($('#wheel'));
  bindEvents();
  registerServiceWorker();
  navigator.storage?.persist?.().catch(() => {});
  keepAwake();
  try {
    pinSet = await S.hasPin();
    await refresh();
  } catch (e) {
    showScreen('error');
    $('#errorText').textContent = errorText(e);
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}

let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    }
  } catch {
    wakeLock = null;
  }
}

async function refresh() {
  state = await S.getState();
  sound.enabled = state.config.sound !== false;
  el.title.textContent = state.config.title;
  document.title = state.config.title;
  el.backupDot.hidden = !backupDue();
  render();
  if (ui.adminOpen) await renderAdmin();
}

const backupDue = () => state.spins.length > 0 && state.config.changes - state.config.lastBackupChanges >= BACKUP_EVERY;

function showScreen(name) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== `screen-${name}`;
}

// ---------------------------------------------------------------------------
// Pantalla principal
// ---------------------------------------------------------------------------

function render() {
  if (!pinSet) {
    hideOverlay();
    showScreen('setup');
    return;
  }
  const phase = state.config.phase;
  if (phase === 'final' && E.finalCurrent(state) == null && !ui.overlay) {
    hideOverlay();
    renderWinners();
    return;
  }
  showScreen('stage');
  if (phase === 'first') renderFirst();
  else if (phase === 'leftover') renderLeftover();
  else renderFinal();
  renderOverlay();
}

let lastSide = '';
function setSide(html) {
  if (html === lastSide) return;
  lastSide = html;
  el.side.innerHTML = html;
}

const wheelFrozen = () => ui.spinning || !!ui.overlay;

function firstItems(bowl) {
  return E.firstWheelItems(bowl).map((it) => {
    const [color, ink] = it.prizeId ? PRIZE_COLORS[it.prizeId] : BLANK_COLORS;
    return { ...it, label: it.prizeId ? E.firstPrizeName(it.prizeId) : E.NO_PRIZE_LABEL, color, ink };
  });
}

function nameItems(people) {
  if (!people.length) return [{ key: 'nadie', weight: 1, label: '', color: BLANK_COLORS[0], ink: BLANK_COLORS[1] }];
  const n = NAME_COLORS.length;
  return people.map((p, i) => {
    let c = NAME_COLORS[i % n];
    if (i === people.length - 1 && i > 0 && i % n === 0) c = NAME_COLORS[3]; // que el último no repita color con el primero
    return { key: p.dni, weight: 1, label: E.shortName(p), color: c[0], ink: c[1] };
  });
}

const spinHint = () =>
  ui.spinning ? '<p class="hint">Girando…</p>' : '<p class="hint">Tocá <b>GIRAR</b> en el centro de la ruleta.</p>';
const noticeHtml = () => (ui.notice ? `<p class="note">${ui.notice}</p>` : '');

// --- Primera ruleta --------------------------------------------------------

function renderFirst() {
  if (!wheelFrozen()) wheel.setItems(firstItems(E.firstBowl(state)));
  if (ui.person) {
    el.hub.disabled = ui.busy || ui.spinning || !!ui.overlay;
    setSide(`<div class="side-block">
      <p class="kicker">${ui.spinning ? '¡Suerte!' : 'Le toca a'}</p>
      <p class="turn-name">${esc(E.fullName(ui.person))}</p>
      ${spinHint()}
      ${ui.spinning || ui.overlay ? '' : '<div><button class="btn small" type="button" data-action="edit-person">Corregir los datos</button></div>'}
    </div>`);
    return;
  }
  el.hub.disabled = true;
  if (state.config.queueCount == null) {
    setSide(`<div class="side-block">
      <p class="kicker">En un ratito arrancamos</p>
      <h2>La ruleta se abre cuando se arme la fila</h2>
      <p class="muted">Esperá a que los organizadores la habiliten.</p>
    </div>`);
    return;
  }
  setSide(`<form id="registerForm" class="card" autocomplete="off" novalidate>
      <h2>Anotate y girá</h2>
      <label class="field"><span>Nombre</span><input name="nombre" maxlength="60" autocapitalize="words" autocomplete="off" enterkeyhint="next" spellcheck="false"></label>
      <label class="field"><span>Apellido</span><input name="apellido" maxlength="60" autocapitalize="words" autocomplete="off" enterkeyhint="next" spellcheck="false"></label>
      <label class="field"><span>DNI <em>solo números, sin puntos</em></span><input name="dni" inputmode="numeric" pattern="[0-9]*" autocomplete="off" enterkeyhint="go"></label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary wide" type="submit">Ir a la ruleta</button>
    </form>`);
  const form = $('#registerForm');
  if (ui.prefill) {
    form.nombre.value = ui.prefill.nombre;
    form.apellido.value = ui.prefill.apellido;
    form.dni.value = ui.prefill.dni;
    ui.prefill = null;
  }
  if (ui.registerError) {
    form.querySelector('.form-error').textContent = ui.registerError;
    form.dni.setAttribute('aria-invalid', 'true');
    ui.registerError = '';
  }
}

async function onRegister(form) {
  const err = form.querySelector('.form-error');
  for (const i of form.querySelectorAll('input')) i.removeAttribute('aria-invalid');
  const fail = (msg, input) => {
    err.textContent = msg;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  };
  const nombre = E.normalizeName(form.nombre.value);
  const apellido = E.normalizeName(form.apellido.value);
  const dni = E.normalizeDni(form.dni.value);
  if (!nombre) return fail('Falta el nombre.', form.nombre);
  if (!apellido) return fail('Falta el apellido.', form.apellido);
  if (!dni) return fail('El DNI va solo con números, sin puntos.', form.dni);
  if (await S.dniExists(dni)) return fail('Este DNI ya participó.', form.dni);
  document.activeElement?.blur();
  ui.person = { nombre, apellido, dni };
  render();
}

async function spinFirst() {
  if (!ui.person) return;
  ui.busy = true;
  el.hub.disabled = true;
  let res;
  try {
    res = await S.spinFirst(ui.person); // decide y guarda ANTES de la animación
  } catch (e) {
    ui.busy = false;
    if (e.code === 'DUPLICATE') {
      ui.prefill = ui.person;
      ui.registerError = 'Este DNI ya participó.';
      ui.person = null;
    } else {
      await alertDialog('No se pudo girar', errorText(e));
    }
    await refresh();
    return;
  }
  const segs = wheel.setItems(firstItems(res.bowl));
  const idx = E.segmentIndexForPrize(segs, res.spin.prizeId);
  ui.spinning = true;
  render();
  await wheel.spinTo(idx, { onTick: () => sound.tick() });
  ui.spinning = false;
  ui.busy = false;
  ui.overlay = { type: 'first', spin: res.spin };
  if (res.spin.prizeId) {
    sound.win();
    confetti(el.confetti);
  } else sound.miss();
  await refresh();
}

// --- Premios sobrantes ------------------------------------------------------

function renderLeftover() {
  const s = E.leftoverStatus(state);
  if (!wheelFrozen()) {
    wheel.setItems(nameItems(s.eligible));
    if (s.pending) wheel.showIndex(s.eligible.findIndex((p) => p.dni === s.pending.dni));
  }
  if (s.done) {
    el.hub.disabled = true;
    const left = s.units.length;
    setSide(`<div class="side-block">
      <p class="kicker">Premios sobrantes</p>
      <h2>${left ? 'No quedan personas sin premio para sortear' : 'Listo: ya se sortearon los premios sobrantes'}</h2>
      ${left ? `<p class="muted">${plural(left, 'premio quedó', 'premios quedaron')} sin asignar.</p>` : ''}
      ${noticeHtml()}
      <div><button class="btn primary" type="button" data-action="go-final">Pasar a la final</button></div>
    </div>`);
    return;
  }
  el.hub.disabled = ui.busy || ui.spinning || !!s.pending || !!ui.overlay;
  const total = s.awarded + s.units.length;
  setSide(`<div class="side-block">
    <p class="kicker">Premio sobrante · ${Math.min(total, s.awarded + 1)} de ${total}</p>
    <p class="display">${esc(E.firstPrizeName(s.nextPrizeId))}</p>
    <p class="lead">Se sortea entre quienes giraron y no ganaron. Participan ${plural(s.eligible.length, 'persona', 'personas')}.</p>
    ${noticeHtml()}
    ${spinHint()}
  </div>`);
}

// --- Ruleta final -------------------------------------------------------------

function renderFinal() {
  const idx = E.finalCurrent(state);
  const podium = finalPodium(idx);
  if (idx == null) {
    // Ya salieron los 3; se está mostrando el festejo del último.
    el.hub.disabled = true;
    setSide(`<div class="side-block"><p class="kicker">Ruleta final</p><ol class="podium">${podium}</ol></div>`);
    return;
  }
  const prize = E.FINAL_PRIZES[idx];
  const eligible = E.finalEligible(state, idx);
  const pending = E.finalPending(state);
  if (!wheelFrozen()) {
    wheel.setItems(nameItems(eligible));
    if (pending) wheel.showIndex(eligible.findIndex((p) => p.dni === pending.dni));
  }
  if (!eligible.length && !pending) {
    el.hub.disabled = true;
    setSide(`<div class="side-block">
      <p class="kicker">Premio mayor · ${idx + 1} de 3</p>
      <p class="display">${esc(prize.name)}</p>
      <p class="lead">No quedan participantes para este premio.</p>
      <div><button class="btn" type="button" data-action="final-unassigned">Dejarlo sin asignar y seguir</button></div>
      <ol class="podium">${podium}</ol>
    </div>`);
    return;
  }
  el.hub.disabled = ui.busy || ui.spinning || !!pending || !!ui.overlay;
  setSide(`<div class="side-block">
    <p class="kicker">Premio mayor · ${idx + 1} de 3</p>
    <p class="display">${esc(prize.name)}</p>
    <p class="lead">Participan ${plural(eligible.length, 'persona', 'personas')}.</p>
    ${noticeHtml()}
    ${spinHint()}
    <ol class="podium">${podium}</ol>
  </div>`);
}

function finalPodium(idx) {
  return E.finalWinners(state)
    .map((w) => {
      const status = w.person ? esc(E.fullName(w.person)) : w.status === 'unassigned' ? 'Sin asignar' : w.idx === idx ? 'Se sortea ahora' : 'Después';
      return `<li class="${w.idx === idx ? 'current' : ''}${w.person ? ' done' : ''}"><span class="n">${w.idx + 1}</span><div><b>${esc(w.prize.name)}</b><small>${status}</small></div></li>`;
    })
    .join('');
}

async function spinNames(kind) {
  ui.busy = true;
  el.hub.disabled = true;
  ui.notice = '';
  let res;
  try {
    res = kind === 'leftover' ? await S.drawLeftover() : await S.drawFinal(); // decide y guarda ANTES de animar
  } catch (e) {
    ui.busy = false;
    await alertDialog('No se pudo girar', errorText(e));
    await refresh();
    return;
  }
  wheel.setItems(nameItems(res.eligible));
  const idx = res.eligible.findIndex((p) => p.dni === res.entry.dni);
  if (res.fresh) {
    ui.spinning = true;
    render();
    await wheel.spinTo(idx, { onTick: () => sound.tick(), duration: 7600 });
    ui.spinning = false;
    sound.win();
  } else wheel.showIndex(idx);
  ui.busy = false;
  await refresh();
}

function renderWinners() {
  showScreen('winners');
  const cards = E.finalWinners(state)
    .map(
      (w) => `<div class="winner">
        <span class="place">Premio mayor ${w.idx + 1}</span>
        <span class="prize">${esc(w.prize.name)}</span>
        <span class="name">${w.person ? esc(E.fullName(w.person)) : 'Sin asignar'}</span>
      </div>`,
    )
    .join('');
  $('#screen-winners').innerHTML = `<div class="winners">
      <p class="kicker">Ruleta final</p>
      <h2 class="display">¡Felicitaciones a los ganadores!</h2>
      <div class="winner-grid">${cards}</div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Capa de resultados y decisiones
// ---------------------------------------------------------------------------

let lastOverlay = '';
function showOverlay(html) {
  if (html !== lastOverlay) {
    lastOverlay = html;
    el.overlayCard.innerHTML = html;
  }
  el.overlay.hidden = false;
}
function hideOverlay() {
  lastOverlay = '';
  el.overlay.hidden = true;
  el.overlayCard.innerHTML = '';
}

function renderOverlay() {
  if (ui.spinning) return hideOverlay();
  const o = ui.overlay;
  if (o && o.type === 'first') {
    const s = o.spin;
    const body = s.prizeId
      ? `<p class="kicker">¡Ganaste!</p><p class="prize-name">${esc(E.firstPrizeName(s.prizeId))}</p>`
      : `<p class="miss">${esc(E.NO_PRIZE_TEXT)}</p>`;
    return showOverlay(`${body}
      <p class="who"><b>${esc(E.fullName(s))}</b></p>
      <div class="btn-row"><button class="btn primary" type="button" data-action="next-person">Siguiente participante</button></div>`);
  }
  if (o && o.type === 'celebrate') {
    return showOverlay(`<p class="kicker">${esc(o.kicker)}</p>
      <p class="prize-name">${esc(o.name)}</p>
      <p class="who">se lleva <b>${esc(o.prize)}</b></p>
      <div class="btn-row"><button class="btn primary" type="button" data-action="close-celebrate">${esc(o.button)}</button></div>`);
  }
  const phase = state.config.phase;
  if (phase === 'leftover') {
    const p = E.leftoverStatus(state).pending;
    if (p) {
      const person = state.spins.find((s) => s.dni === p.dni);
      return showOverlay(`<p class="kicker">Premio sobrante · ${esc(E.firstPrizeName(p.prizeId))}</p>
        <p class="prize-name">${esc(E.fullName(person))}</p>
        <p class="who">DNI terminado en ${esc(lastDigits(p.dni))}</p>
        <div class="btn-col">
          <button class="btn primary" type="button" data-action="lo-won">Está: se lleva el premio</button>
          <button class="btn" type="button" data-action="lo-absent">No está</button>
        </div>`);
    }
  }
  if (phase === 'final') {
    const p = E.finalPending(state);
    if (p) {
      const person = state.spins.find((s) => s.dni === p.dni);
      const prev = E.previousPrizeId(state, p.dni);
      const prize = E.FINAL_PRIZES[p.prizeIdx].name;
      const buttons = prev
        ? `<button class="btn primary" type="button" data-action="fi-ceded">Se queda con ${esc(prize)}</button>
           <button class="btn" type="button" data-action="fi-declined">Prefiere su ${esc(E.firstPrizeName(prev))}</button>
           <button class="btn" type="button" data-action="fi-absent">No está</button>`
        : `<button class="btn primary" type="button" data-action="fi-won">Está: gana el premio</button>
           <button class="btn" type="button" data-action="fi-absent">No está</button>`;
      return showOverlay(`<p class="kicker">Premio mayor · ${esc(prize)}</p>
        <p class="prize-name">${esc(E.fullName(person))}</p>
        <p class="who">DNI terminado en ${esc(lastDigits(p.dni))}</p>
        ${prev ? `<p class="note">Ya ganó <b>${esc(E.firstPrizeName(prev))}</b>. Elige con qué premio se queda: si se queda con el mayor, el anterior lo regala a quien quiera.</p>` : ''}
        <div class="btn-col">${buttons}</div>`);
    }
  }
  hideOverlay();
}

async function onOverlayAction(action) {
  if (ui.busy) return;
  if (action === 'next-person') {
    ui.overlay = null;
    ui.person = null;
    return refresh();
  }
  if (action === 'close-celebrate') {
    ui.overlay = null;
    return refresh();
  }
  if (action === 'lo-won' || action === 'lo-absent') return decideLeftover(action === 'lo-won' ? 'won' : 'absent');
  if (action.startsWith('fi-')) return decideFinal({ 'fi-won': 'won', 'fi-ceded': 'won_ceded', 'fi-declined': 'declined', 'fi-absent': 'absent' }[action]);
}

async function decideLeftover(outcome) {
  const p = E.leftoverStatus(state).pending;
  if (!p) return;
  const name = esc(E.fullName(state.spins.find((s) => s.dni === p.dni)));
  const prize = esc(E.firstPrizeName(p.prizeId));
  const ok = await confirmDialog(
    outcome === 'won'
      ? { title: 'Confirmar ganador', html: `<b>${name}</b> está presente y se lleva <b>${prize}</b>.` }
      : { title: 'Confirmar que no está', html: `<b>${name}</b> queda afuera del sorteo de sobrantes y se vuelve a girar por <b>${prize}</b>.` },
  );
  if (!ok) return;
  ui.busy = true;
  try {
    await S.resolveLeftover(p.id, outcome);
    if (outcome === 'won') {
      ui.overlay = { type: 'celebrate', kicker: '¡Felicitaciones!', name: E.fullName(state.spins.find((s) => s.dni === p.dni)), prize: E.firstPrizeName(p.prizeId), button: 'Seguir' };
      sound.fanfare();
      confetti(el.confetti);
    } else ui.notice = `${name} no estaba. Se vuelve a girar por este premio.`;
  } catch (e) {
    await alertDialog('No se pudo guardar', errorText(e));
  } finally {
    ui.busy = false;
  }
  await refresh();
}

async function decideFinal(outcome) {
  const p = E.finalPending(state);
  if (!p) return;
  const person = state.spins.find((s) => s.dni === p.dni);
  const name = esc(E.fullName(person));
  const first = esc(person.nombre);
  const prize = esc(E.FINAL_PRIZES[p.prizeIdx].name);
  const prev = esc(E.firstPrizeName(E.previousPrizeId(state, p.dni)));
  const texts = {
    won: { title: 'Confirmar ganador', html: `<b>${name}</b> está presente y gana <b>${prize}</b>.` },
    won_ceded: { title: 'Se queda con el premio mayor', html: `<b>${name}</b> se queda con <b>${prize}</b> y regala su <b>${prev}</b> a quien quiera.` },
    declined: { title: 'Prefiere su premio anterior', html: `<b>${name}</b> se queda con su <b>${prev}</b>. <b>${prize}</b> se vuelve a sortear sin ${first}, que sigue participando por los premios mayores que faltan.` },
    absent: { title: 'Confirmar que no está', html: `<b>${name}</b> queda afuera del resto de la final y se vuelve a girar por <b>${prize}</b>.` },
  };
  if (!(await confirmDialog(texts[outcome]))) return;
  ui.busy = true;
  try {
    await S.resolveFinal(p.id, outcome);
    if (outcome === 'won' || outcome === 'won_ceded') {
      const last = p.prizeIdx === E.FINAL_PRIZES.length - 1;
      ui.overlay = { type: 'celebrate', kicker: `Premio mayor ${p.prizeIdx + 1} de 3`, name: E.fullName(person), prize: E.FINAL_PRIZES[p.prizeIdx].name, button: last ? 'Ver los ganadores' : 'Siguiente premio' };
      sound.fanfare();
      confetti(el.confetti, { count: 220, duration: 5200 });
    } else if (outcome === 'absent') ui.notice = `${name} no estaba y queda afuera de la final. Se vuelve a girar por este premio.`;
    else ui.notice = `${name} se queda con su ${prev}. Se vuelve a girar por este premio.`;
  } catch (e) {
    await alertDialog('No se pudo guardar', errorText(e));
  } finally {
    ui.busy = false;
  }
  await refresh();
}

// ---------------------------------------------------------------------------
// Diálogos
// ---------------------------------------------------------------------------

function openDialog(html) {
  el.dialogCard.onclick = null;
  el.dialogCard.innerHTML = html;
  el.dialog.hidden = false;
}
function closeDialog() {
  el.dialog.hidden = true;
  el.dialogCard.innerHTML = '';
  el.dialogCard.onclick = null;
}

function choiceDialog({ title, html, choices }) {
  return new Promise((resolve) => {
    const btns = choices.map((c, i) => `<button class="btn ${c.kind || ''}" type="button" data-i="${i}">${esc(c.label)}</button>`).join('');
    openDialog(`<h3>${esc(title)}</h3><p>${html}</p><div class="btn-row">${btns}</div>`);
    el.dialogCard.onclick = (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      closeDialog();
      resolve(choices[Number(b.dataset.i)].value);
    };
  });
}

const confirmDialog = ({ title, html, ok = 'Confirmar', danger = false }) =>
  choiceDialog({ title, html, choices: [{ label: 'Cancelar', value: false }, { label: ok, value: true, kind: danger ? 'danger' : 'primary' }] });

const alertDialog = (title, text) => choiceDialog({ title, html: esc(text), choices: [{ label: 'Entendido', value: true, kind: 'primary' }] });

/** Pide el PIN. Tras varios errores impone una espera creciente (nunca bloquea para siempre). */
function pinGate(title = 'Panel de organización') {
  return new Promise((resolve) => {
    openDialog(`<form id="pinForm" class="btn-col" autocomplete="off" novalidate>
        <h3>${esc(title)}</h3>
        <p>Ingresá el PIN de administración.</p>
        <input class="input" name="pin" type="password" inputmode="numeric" maxlength="8" autocomplete="off">
        <p class="form-error" role="alert"></p>
        <div class="btn-row"><button class="btn" type="button" data-cancel>Cancelar</button><button class="btn primary" type="submit">Entrar</button></div>
      </form>`);
    const form = $('#pinForm');
    const input = form.pin;
    const err = form.querySelector('.form-error');
    const submit = form.querySelector('[type=submit]');
    let timer = null;
    const lock = (ms) => {
      const until = Date.now() + ms;
      input.disabled = submit.disabled = true;
      const tickFn = () => {
        const left = Math.ceil((until - Date.now()) / 1000);
        if (left > 0) err.textContent = `PIN incorrecto. Esperá ${left} s para volver a intentar.`;
        else {
          clearInterval(timer);
          input.disabled = submit.disabled = false;
          err.textContent = 'Ya podés volver a intentar.';
          input.focus();
        }
      };
      tickFn();
      timer = setInterval(tickFn, 250);
    };
    const finish = (v) => {
      clearInterval(timer);
      closeDialog();
      resolve(v);
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!input.value) return;
      submit.disabled = true;
      const r = await S.checkPin(input.value);
      submit.disabled = false;
      input.value = '';
      if (r.ok) return finish(true);
      if (r.waitMs) lock(r.waitMs);
      else {
        err.textContent = 'PIN incorrecto.';
        input.focus();
      }
    };
    form.querySelector('[data-cancel]').onclick = () => finish(false);
    S.pinWaitMs().then((ms) => (ms > 0 ? lock(ms) : setTimeout(() => input.focus(), 60)));
  });
}

function newPinDialog(title) {
  return new Promise((resolve) => {
    openDialog(`<form id="newPinForm" class="btn-col" autocomplete="off" novalidate>
        <h3>${esc(title)}</h3>
        <p>Entre 4 y 8 números.</p>
        <input class="input" name="pin" type="password" inputmode="numeric" maxlength="8" placeholder="PIN nuevo" autocomplete="new-password">
        <input class="input" name="pin2" type="password" inputmode="numeric" maxlength="8" placeholder="Repetilo" autocomplete="new-password">
        <p class="form-error" role="alert"></p>
        <div class="btn-row"><button class="btn" type="button" data-cancel>Cancelar</button><button class="btn primary" type="submit">Guardar</button></div>
      </form>`);
    const form = $('#newPinForm');
    form.onsubmit = (e) => {
      e.preventDefault();
      const err = form.querySelector('.form-error');
      if (!S.validPin(form.pin.value)) return (err.textContent = 'El PIN tiene que tener entre 4 y 8 números.');
      if (form.pin.value !== form.pin2.value) return (err.textContent = 'Los dos PIN no coinciden.');
      const pin = form.pin.value;
      closeDialog();
      resolve(pin);
    };
    form.querySelector('[data-cancel]').onclick = () => {
      closeDialog();
      resolve(null);
    };
    setTimeout(() => form.pin.focus(), 60);
  });
}

function typedConfirmDialog({ title, html, word, ok }) {
  return new Promise((resolve) => {
    openDialog(`<form id="typedForm" class="btn-col" autocomplete="off" novalidate>
        <h3>${esc(title)}</h3>
        <p>${html}</p>
        <p>Para confirmar, escribí <b>${esc(word)}</b>.</p>
        <input class="input" name="word" autocomplete="off" autocapitalize="characters" spellcheck="false">
        <div class="btn-row"><button class="btn" type="button" data-cancel>Cancelar</button><button class="btn danger" type="submit">${esc(ok)}</button></div>
      </form>`);
    const form = $('#typedForm');
    form.onsubmit = (e) => {
      e.preventDefault();
      if (form.word.value.trim().toUpperCase() !== word) return form.word.setAttribute('aria-invalid', 'true');
      closeDialog();
      resolve(true);
    };
    form.querySelector('[data-cancel]').onclick = () => {
      closeDialog();
      resolve(false);
    };
  });
}

// ---------------------------------------------------------------------------
// Panel de administración
// ---------------------------------------------------------------------------

let adminIdleTimer = null;
function touchAdmin() {
  clearTimeout(adminIdleTimer);
  adminIdleTimer = setTimeout(() => {
    if (!ui.adminOpen) return;
    if (!el.dialog.hidden) return touchAdmin(); // hay un diálogo abierto: esperar
    closeAdmin();
  }, ADMIN_IDLE_MS);
}

async function openAdmin() {
  if (!pinSet || ui.adminOpen || ui.spinning || ui.busy || !el.dialog.hidden) return;
  if (!(await pinGate())) return;
  ui.adminOpen = true;
  el.admin.hidden = false;
  await renderAdmin();
  el.admin.scrollTop = 0;
  touchAdmin();
}

function closeAdmin() {
  ui.adminOpen = false;
  ui.showAll = false;
  clearTimeout(adminIdleTimer);
  el.admin.hidden = true;
  el.admin.innerHTML = '';
  refresh();
}

const PHASE_TEXT = { first: 'Primera ruleta', leftover: 'Sorteo de premios sobrantes', final: 'Ruleta final' };

function remainingList(rem) {
  return E.FIRST_PRIZES.filter((p) => rem[p.id] > 0)
    .map((p) => `${rem[p.id]} × ${esc(p.name)}`)
    .join(', ');
}

async function offlineReady() {
  try {
    const c = await caches.open(CACHE_NAME);
    return !!(await c.match('./index.html')) && !!navigator.serviceWorker?.controller;
  } catch {
    return false;
  }
}

async function renderAdmin() {
  const st = state;
  const phase = st.config.phase;
  const rem = E.firstPrizeRemaining(st);
  const remTotal = E.totalRemaining(rem);
  const pending = E.pendingPeople(st);
  const bowl = E.firstBowl(st);
  const winnersCount = st.spins.filter((s) => s.prizeId).length;
  const [log, persisted, offline] = await Promise.all([S.getLog(), navigator.storage?.persisted?.().catch(() => null) ?? null, offlineReady()]);
  const spinsByTime = [...st.spins].sort((a, b) => b.ts - a.ts);
  const canGoBack = phase !== 'first' && !st.leftover.length && !st.finals.length;
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.csv', { type: 'text/csv' })] }));

  // --- Primera ruleta
  let warnings = '';
  if (phase === 'first') {
    if (st.config.queueCount == null) warnings = '<p class="warn">Todavía no se cargó la cantidad de personas de la fila: nadie puede girar.</p>';
    else if (pending === 0 && remTotal > 0) warnings = `<p class="warn">Según el último número ya giraron todos, pero quedan ${plural(remTotal, 'premio', 'premios')}. Si sigue habiendo gente en la fila, contala y cargá cuántos quedan. Si no, al pasar a la final se pueden sortear entre quienes no ganaron.</p>`;
    else if (pending === 0) warnings = '<p class="ok">Ya salieron todos los premios de la primera ruleta. Si gira alguien más, va a salir "sin premio".</p>';
    else if (pending < remTotal) warnings = `<p class="warn">Hay más premios (${remTotal}) que personas por girar (${pending}): van a sobrar ${remTotal - pending}. Si la fila es más larga, cargá cuántos quedan. Si no, al pasar a la final se pueden sortear entre quienes no ganaron.</p>`;
    else warnings = `<p class="ok">Próxima tirada: el bowl tiene ${plural(bowl.prizeTickets, 'papelito con premio', 'papelitos con premio')} y ${plural(bowl.blanks, 'papelito sin premio', 'papelitos sin premio')}.</p>`;
  }
  const queueForm =
    phase === 'first'
      ? `<form class="row" data-form="queue">
          <label for="queueInput"><b>${st.config.queueCount == null ? 'Personas en la fila' : 'Quedan'}</b></label>
          <input id="queueInput" class="input" name="n" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="${pending ?? ''}">
          ${st.config.queueCount == null ? '' : '<b>en la fila</b>'}
          <button class="btn primary" type="submit">Cargar</button>
        </form>
        <p class="muted small">${
          st.config.queueCount == null
            ? 'Contá la gente cuando se arme la fila, justo antes de empezar a girar, y cargá el número.'
            : `Si alguien se va de la fila o se suma, contá cuántas personas quedan sin haber girado todavía y cargá ese número. Último número cargado: ${st.config.queueCount}, cuando habían girado ${st.config.queueSpinsAtSet}.`
        }</p>`
      : '';
  const prizeRows = E.FIRST_PRIZES.map(
    (p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.units}</td><td class="num">${p.units - rem[p.id]}</td><td class="num"><b>${rem[p.id]}</b></td></tr>`,
  ).join('');
  const recentRows = spinsByTime
    .slice(0, ui.showAll ? undefined : 8)
    .map((s) => `<tr><td>${E.fmtTime(s.ts)}</td><td>${esc(E.fullName(s))}</td><td>${esc(s.dni)}</td><td>${s.prizeId ? `<span class="tag win">${esc(E.firstPrizeName(s.prizeId))}</span>` : '<span class="tag">Sin premio</span>'}</td></tr>`)
    .join('');

  // --- Etapa
  let phaseActions = '';
  if (phase === 'first') phaseActions = '<button class="btn primary" type="button" data-action="to-final">Pasar a la final</button>';
  if (phase === 'leftover') phaseActions = '<button class="btn" type="button" data-action="skip-leftover">Ir a la final sin sortear los sobrantes que quedan</button>';
  if (canGoBack) phaseActions += '<button class="btn" type="button" data-action="back-first">Volver a la primera ruleta</button>';

  // --- Sobrantes y final
  const person = new Map(st.spins.map((s) => [s.dni, s]));
  const leftoverRows = [...st.leftover]
    .sort((a, b) => a.ts - b.ts)
    .map((l) => `<tr><td>${E.fmtTime(l.ts)}</td><td>${esc(E.firstPrizeName(l.prizeId))}</td><td>${esc(E.fullName(person.get(l.dni)))}</td><td>${E.LEFTOVER_OUTCOME_TEXT[l.outcome]}</td></tr>`)
    .join('');
  const finalRows = [...st.finals]
    .sort((a, b) => a.ts - b.ts)
    .map((f) => `<tr><td>${E.fmtTime(f.ts)}</td><td>${esc(E.FINAL_PRIZES[f.prizeIdx].name)}</td><td>${f.dni ? esc(E.fullName(person.get(f.dni))) : '—'}</td><td>${E.FINAL_OUTCOME_TEXT[f.outcome]}</td></tr>`)
    .join('');

  const logRows = log
    .slice(0, 80)
    .map((l) => `<tr><td>${E.fmtDateTime(l.ts)}</td><td>${esc(l.action)}</td><td>${esc(l.detail)}</td></tr>`)
    .join('');

  el.admin.innerHTML = `
    <div class="admin-head">
      <h2>Panel de organización</h2>
      <button class="btn primary" type="button" data-action="close">Volver a la ruleta</button>
    </div>
    <div class="admin-body">
      ${backupDue() ? `<p class="warn">Hubo ${st.config.changes - st.config.lastBackupChanges} cambios desde el último respaldo. <button class="link" type="button" data-action="backup">Descargar respaldo ahora</button></p>` : ''}

      <section>
        <h3>Etapa actual: ${PHASE_TEXT[phase]}</h3>
        <div class="stats">
          <div class="stat"><b>${st.spins.length}</b><span>giraron</span></div>
          <div class="stat"><b>${winnersCount}</b><span>ganaron en la ruleta</span></div>
          <div class="stat"><b>${pending ?? '—'}</b><span>faltan girar (según el último número)</span></div>
          <div class="stat"><b>${remTotal}</b><span>premios que quedan de 30</span></div>
        </div>
        ${queueForm}
        ${warnings}
        <div class="row">${phaseActions}</div>
        ${phase === 'first' ? '<p class="muted small">Al pasar a la final se cierra la primera ruleta. Si quedan premios sin salir, la app ofrece sortearlos antes entre quienes giraron y no ganaron.</p>' : ''}
      </section>

      <section>
        <h3>Premios de la primera ruleta</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Premio</th><th class="num">Total</th><th class="num">Salieron</th><th class="num">Quedan</th></tr></thead>
          <tbody>${prizeRows}</tbody>
        </table></div>
      </section>

      <section>
        <h3>${ui.showAll ? 'Todas las tiradas' : 'Últimas tiradas'}</h3>
        ${st.spins.length ? `<div class="table-wrap"><table><thead><tr><th>Hora</th><th>Nombre</th><th>DNI</th><th>Resultado</th></tr></thead><tbody>${recentRows}</tbody></table></div>` : '<p class="muted">Todavía no giró nadie.</p>'}
        ${st.spins.length > 8 ? `<div><button class="btn small" type="button" data-action="toggle-all">${ui.showAll ? 'Ver solo las últimas' : `Ver las ${st.spins.length}`}</button></div>` : ''}
      </section>

      ${st.leftover.length ? `<section><h3>Sorteo de premios sobrantes</h3><div class="table-wrap"><table><thead><tr><th>Hora</th><th>Premio</th><th>Persona</th><th>Resultado</th></tr></thead><tbody>${leftoverRows}</tbody></table></div></section>` : ''}
      ${st.finals.length ? `<section><h3>Ruleta final</h3><div class="table-wrap"><table><thead><tr><th>Hora</th><th>Premio</th><th>Persona</th><th>Resultado</th></tr></thead><tbody>${finalRows}</tbody></table></div></section>` : ''}

      <section>
        <h3>Resultados y respaldo</h3>
        <div class="row">
          <button class="btn primary" type="button" data-action="export-csv">Descargar resultados (Excel)</button>
          ${canShare ? '<button class="btn" type="button" data-action="share-csv">Compartir resultados</button>' : ''}
        </div>
        <p class="muted small">El archivo de resultados es un CSV que se abre con Excel: tiene todas las tiradas, los sobrantes y la final.</p>
        <div class="row">
          <button class="btn" type="button" data-action="backup">Descargar respaldo</button>
          ${canShare ? '<button class="btn" type="button" data-action="share-backup">Compartir respaldo</button>' : ''}
          <button class="btn" type="button" data-action="restore">Restaurar un respaldo</button>
        </div>
        <p class="muted small">El respaldo (JSON) guarda todo, incluido el PIN, y se puede restaurar en esta u otra tablet. Los archivos quedan en la carpeta Descargas.</p>
      </section>

      <section>
        <h3>Ajustes</h3>
        <form class="row" data-form="title">
          <label for="titleInput"><b>Título de la pantalla</b></label>
          <input id="titleInput" class="input text" name="title" maxlength="60" value="${esc(st.config.title)}">
          <button class="btn" type="submit">Guardar</button>
        </form>
        <label class="toggle"><input type="checkbox" data-action="sound" ${st.config.sound !== false ? 'checked' : ''}> Sonido de la ruleta</label>
        <div class="row"><button class="btn" type="button" data-action="change-pin">Cambiar el PIN</button></div>
        ${offline ? '<p class="ok">Lista para funcionar sin internet.</p>' : '<p class="warn">Todavía no está lista para funcionar sin internet. Instalala desde Chrome, cerrala y volvé a abrirla con internet una vez.</p>'}
        ${persisted ? '<p class="ok">Almacenamiento persistente activado: Android no borra los datos por falta de espacio.</p>' : `<p class="warn">El almacenamiento persistente no está activado. Usá la app instalada (desde el ícono) y descargá respaldos seguido. <button class="link" type="button" data-action="persist">Pedirlo de nuevo</button></p>`}
        <div class="row"><span class="muted">Versión ${APP_VERSION}</span><button class="btn small" type="button" data-action="update-app">Buscar actualización</button></div>
        <div class="row"><button class="btn danger" type="button" data-action="reset">Borrar todos los datos del sorteo</button></div>
      </section>

      <section>
        <h3>Registro de acciones</h3>
        ${log.length ? `<div class="table-wrap"><table><thead><tr><th>Fecha y hora</th><th>Acción</th><th>Detalle</th></tr></thead><tbody>${logRows}</tbody></table></div>` : '<p class="muted">Sin acciones registradas.</p>'}
      </section>
    </div>`;
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function share(name, blob, type) {
  try {
    await navigator.share({ files: [new File([blob], name, { type })], title: name });
    return true;
  } catch (e) {
    if (e.name !== 'AbortError') await alertDialog('No se pudo compartir', `${e.message}. Probá con "Descargar".`);
    return false;
  }
}

const csvBlob = () => new Blob([E.buildResultsCsv(state)], { type: 'text/csv;charset=utf-8' });
const csvName = () => `ruleta-resultados_${E.stampForFile(Date.now())}.csv`;

async function backupBlob() {
  const b = await S.exportBackup();
  return { blob: new Blob([JSON.stringify(b, null, 1)], { type: 'application/json' }), name: `ruleta-respaldo_${E.stampForFile(b.exportedAt)}.json` };
}

async function onAdminAction(action, target) {
  touchAdmin();
  try {
    switch (action) {
      case 'close':
        return closeAdmin();
      case 'toggle-all':
        ui.showAll = !ui.showAll;
        return renderAdmin();
      case 'to-final':
        return toFinal();
      case 'skip-leftover': {
        const ok = await confirmDialog({ title: 'Ir a la final', html: 'Los premios sobrantes que no se sortearon quedan sin asignar. Ya no se van a poder sortear.', ok: 'Ir a la final' });
        if (!ok) return;
        await S.setPhase('final');
        return closeAdmin();
      }
      case 'back-first': {
        const ok = await confirmDialog({ title: 'Volver a la primera ruleta', html: 'Se vuelve a abrir la primera ruleta para que gire más gente.', ok: 'Volver' });
        if (!ok) return;
        await S.setPhase('first');
        return refresh();
      }
      case 'export-csv':
        download(csvName(), csvBlob());
        await S.logAction('Resultados descargados', 'CSV');
        return refresh();
      case 'share-csv':
        if (await share(csvName(), csvBlob(), 'text/csv')) await S.logAction('Resultados compartidos', 'CSV');
        return refresh();
      case 'backup': {
        const { blob, name } = await backupBlob();
        download(name, blob);
        return refresh();
      }
      case 'share-backup': {
        const { blob, name } = await backupBlob();
        await share(name, blob, 'application/json');
        return refresh();
      }
      case 'restore':
        el.restoreFile.value = '';
        return el.restoreFile.click();
      case 'sound':
        await S.updateSettings({ sound: target.checked });
        return refresh();
      case 'change-pin': {
        const pin = await newPinDialog('Cambiar el PIN');
        if (!pin) return;
        await S.setPin(pin);
        await alertDialog('PIN cambiado', 'Desde ahora se entra al panel con el PIN nuevo.');
        return refresh();
      }
      case 'persist':
        await navigator.storage?.persist?.();
        return renderAdmin();
      case 'update-app':
        return updateApp();
      case 'reset': {
        const ok = await typedConfirmDialog({
          title: 'Borrar todos los datos del sorteo',
          html: 'Se borran todas las tiradas, los sorteos de sobrantes y de la final, la cantidad de la fila y el registro. <b>No se puede deshacer.</b> El PIN se mantiene. Si querés guardar algo, descargá antes un respaldo.',
          word: 'BORRAR',
          ok: 'Borrar todo',
        });
        if (!ok) return;
        await S.resetData();
        Object.assign(ui, { person: null, prefill: null, overlay: null, notice: '', registerError: '' });
        return refresh();
      }
    }
  } catch (e) {
    await alertDialog('No se pudo completar', errorText(e));
    return refresh();
  }
}

async function onAdminForm(name, form) {
  touchAdmin();
  try {
    if (name === 'queue') {
      const raw = form.n.value.trim();
      if (!/^\d+$/.test(raw)) {
        form.n.setAttribute('aria-invalid', 'true');
        return;
      }
      await S.setQueue(Number(raw));
      return refresh();
    }
    if (name === 'title') {
      await S.updateSettings({ title: form.title.value });
      return refresh();
    }
  } catch (e) {
    await alertDialog('No se pudo guardar', errorText(e));
  }
}

async function toFinal() {
  if (!state.spins.length) return alertDialog('Todavía no giró nadie', 'Para pasar a la final tiene que haber girado al menos una persona en la primera ruleta.');
  const rem = E.firstPrizeRemaining(state);
  const remTotal = E.totalRemaining(rem);
  if (remTotal > 0) {
    const n = E.leftoverEligible(state).length;
    const v = await choiceDialog({
      title: 'Quedaron premios sin salir',
      html: `Quedaron ${plural(remTotal, 'premio', 'premios')} de la primera ruleta: ${remainingList(rem)}.<br><br>Se pueden sortear ahora con la ruleta de nombres, entre quienes giraron y no ganaron nada (${plural(n, 'persona', 'personas')}). Después sigue la final.<br><br>Una vez cerrada la primera ruleta, ya no puede girar nadie más.`,
      choices: [
        { label: 'Cancelar', value: null },
        { label: 'Ir a la final sin sortearlos', value: 'final' },
        { label: 'Sortear los sobrantes', value: 'leftover', kind: 'primary' },
      ],
    });
    if (!v) return;
    await S.setPhase(v);
  } else {
    const ok = await confirmDialog({
      title: 'Pasar a la final',
      html: `Se cierra la primera ruleta: ya no puede girar nadie más. En la final participan las ${plural(state.spins.length, 'persona', 'personas')} que giraron.`,
      ok: 'Pasar a la final',
    });
    if (!ok) return;
    await S.setPhase('final');
  }
  Object.assign(ui, { person: null, overlay: null, notice: '' });
  closeAdmin();
}

async function updateApp() {
  if (!navigator.onLine) return alertDialog('Sin conexión', 'Para buscar una actualización la tablet tiene que tener internet.');
  const ok = await confirmDialog({
    title: 'Buscar actualización',
    html: 'Se descarga la última versión publicada y la app se vuelve a abrir. Los datos del sorteo no se tocan. Hacelo antes de la fiesta, no durante.',
    ok: 'Actualizar',
  });
  if (!ok) return;
  try {
    const bust = `__update=${Date.now()}`;
    const withBust = (u) => `${u}${u.includes('?') ? '&' : '?'}${bust}`;
    const list = await (await fetch(withBust('./precache.json'), { cache: 'no-store' })).json();
    const got = await Promise.all(
      list.map(async (u) => {
        const r = await fetch(withBust(u), { cache: 'no-store' });
        if (!r.ok) throw new Error(`${u}: error ${r.status}`);
        return [u, r];
      }),
    );
    const cache = await caches.open(CACHE_NAME);
    for (const [u, r] of got) await cache.put(new URL(u, location.href).href, r);
    await S.logAction('App actualizada', `Versión anterior: ${APP_VERSION}`);
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => {});
    location.reload();
  } catch (e) {
    await alertDialog('No se pudo actualizar', `${e.message}. La app sigue funcionando con la versión actual.`);
  }
}

async function onRestoreFile(file) {
  let backup, info;
  try {
    backup = JSON.parse(await file.text());
    info = S.validateBackup(backup);
  } catch (e) {
    return alertDialog('No se pudo leer el respaldo', e.code ? errorText(e) : 'El archivo no es un respaldo válido.');
  }
  const ok = await confirmDialog({
    title: 'Restaurar respaldo',
    html: `Respaldo del <b>${E.fmtDateTime(info.exportedAt)}</b>, con ${plural(info.spins, 'tirada', 'tiradas')} (etapa: ${PHASE_TEXT[info.phase]}).<br><br>Reemplaza <b>todos</b> los datos de esta tablet${info.hasPin ? ', y el PIN pasa a ser el que estaba en el respaldo' : ''}.`,
    ok: 'Restaurar',
    danger: true,
  });
  if (!ok) return;
  try {
    await S.restoreBackup(backup);
    pinSet = await S.hasPin();
    Object.assign(ui, { person: null, prefill: null, overlay: null, notice: '', registerError: '' });
    if (!pinSet && ui.adminOpen) closeAdmin();
    await refresh();
    await alertDialog('Respaldo restaurado', 'Los datos quedaron como estaban en el respaldo.');
  } catch (e) {
    await alertDialog('No se pudo restaurar', errorText(e));
  }
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

function bindEvents() {
  // Acceso oculto al panel: mantener apretado el título
  let pressTimer = null;
  const cancelPress = () => {
    clearTimeout(pressTimer);
    pressTimer = null;
    el.title.classList.remove('pressing');
  };
  el.title.addEventListener('pointerdown', () => {
    if (!pinSet || ui.adminOpen) return;
    el.title.classList.add('pressing');
    pressTimer = setTimeout(() => {
      cancelPress();
      openAdmin();
    }, LONG_PRESS_MS);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.title.addEventListener(ev, cancelPress);
  el.title.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'a') openAdmin();
  });

  el.hub.addEventListener('click', () => {
    if (ui.busy || ui.spinning || !state) return;
    sound.unlock();
    keepAwake();
    const phase = state.config.phase;
    if (phase === 'first') spinFirst();
    else spinNames(phase === 'leftover' ? 'leftover' : 'final');
  });

  el.side.addEventListener('submit', (e) => {
    if (e.target.id === 'registerForm') {
      e.preventDefault();
      onRegister(e.target);
    }
  });
  el.side.addEventListener('input', (e) => {
    if (e.target.name === 'dni') {
      const clean = e.target.value.replace(/\D+/g, '');
      if (clean !== e.target.value) e.target.value = clean;
    }
  });
  el.side.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-action]');
    if (!b || ui.busy) return;
    if (b.dataset.action === 'edit-person') {
      ui.prefill = ui.person;
      ui.person = null;
      return render();
    }
    if (b.dataset.action === 'go-final') {
      if (!(await pinGate('Pasar a la final'))) return;
      try {
        await S.setPhase('final');
      } catch (err) {
        await alertDialog('No se pudo pasar a la final', errorText(err));
      }
      ui.notice = '';
      return refresh();
    }
    if (b.dataset.action === 'final-unassigned') {
      if (!(await pinGate('Dejar el premio sin asignar'))) return;
      try {
        await S.leaveFinalUnassigned();
      } catch (err) {
        await alertDialog('No se pudo completar', errorText(err));
      }
      ui.notice = '';
      return refresh();
    }
  });

  el.overlayCard.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (b) onOverlayAction(b.dataset.action);
  });

  el.admin.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (b && b.type !== 'checkbox') onAdminAction(b.dataset.action, b);
  });
  el.admin.addEventListener('change', (e) => {
    if (e.target.dataset.action === 'sound') onAdminAction('sound', e.target);
  });
  el.admin.addEventListener('submit', (e) => {
    const f = e.target.closest('[data-form]');
    if (!f) return;
    e.preventDefault();
    onAdminForm(f.dataset.form, f);
  });
  el.admin.addEventListener('input', touchAdmin);

  $('#setupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const err = f.querySelector('.form-error');
    if (!S.validPin(f.pin.value)) return (err.textContent = 'El PIN tiene que tener entre 4 y 8 números.');
    if (f.pin.value !== f.pin2.value) return (err.textContent = 'Los dos PIN no coinciden.');
    await S.setPin(f.pin.value);
    f.reset();
    err.textContent = '';
    pinSet = true;
    await refresh();
    await alertDialog('PIN guardado', 'Para entrar al panel de organización, mantené apretado el título (arriba a la izquierda) durante un segundo. Ahí se carga la cantidad de personas de la fila.');
  });
  $('#screen-setup').addEventListener('click', (e) => {
    if (e.target.closest('[data-action="restore"]')) {
      el.restoreFile.value = '';
      el.restoreFile.click();
    }
  });
  el.restoreFile.addEventListener('change', () => {
    const f = el.restoreFile.files[0];
    if (f) onRestoreFile(f);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') keepAwake();
  });
  document.addEventListener('pointerdown', () => keepAwake(), { passive: true });
}

boot();
