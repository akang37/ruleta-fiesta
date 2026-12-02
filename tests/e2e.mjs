// Prueba de punta a punta en Chrome real (sin ventana), manejado por el protocolo de DevTools.
// Uso: node tests/e2e.mjs [carpeta-para-capturas]
// Prueba: almacenamiento (tests/store-test.html), flujo completo de pantallas, recarga a mitad
// de un giro, respaldo y restauración, y que la app abra SIN servidor (modo sin internet).
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const shots = process.argv[2] || join(tmpdir(), 'ruleta-shots');
mkdirSync(shots, { recursive: true });
const downloads = mkdtempSync(join(tmpdir(), 'ruleta-dl-'));
const PORT = 8765;
const DEBUG_PORT = 9333;
const BASE = `http://localhost:${PORT}/`;
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '  ok ' : '  MAL'} ${msg}`);
  if (!cond) failures++;
};

function startServer() {
  const p = spawn(process.execPath, [join(root, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
  return p;
}

// --- Cliente mínimo del protocolo de DevTools ---
class Page {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${expr.slice(0, 80)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  }
  async waitFor(expr, timeout = 15000) {
    const t0 = Date.now();
    for (;;) {
      try {
        if (await this.eval(expr)) return true;
      } catch {}
      if (Date.now() - t0 > timeout) throw new Error(`Tiempo agotado esperando: ${expr}`);
      await sleep(120);
    }
  }
  async goto(url) {
    await this.send('Page.navigate', { url });
    await sleep(300);
    await this.waitFor('document.readyState === "complete"');
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, `${name}.png`), Buffer.from(r.data, 'base64'));
  }
  click(sel) {
    return this.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no existe ${sel.replace(/'/g, '')}'); e.click(); return true; })()`);
  }
  clickText(text, scope = 'body') {
    return this.eval(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)} + ' button')].find(b => !b.closest('[hidden]') && b.textContent.trim().startsWith(${JSON.stringify(text)})); if (!b) throw new Error('no hay botón ' + ${JSON.stringify(text)}); b.click(); return true; })()`);
  }
  fill(sel, value) {
    return this.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  }
  submit(sel) {
    return this.eval(`document.querySelector(${JSON.stringify(sel)}).requestSubmit()`);
  }
  visible(sel) {
    return this.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`);
  }
  text(sel) {
    return this.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim() ?? ''`);
  }
}

async function launchChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'ruleta-profile-'));
  const proc = spawn(CHROME, [`--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--window-size=1340,800', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let list;
  for (let i = 0; i < 50; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      if (list.some((t) => t.type === 'page')) break;
    } catch {}
    await sleep(200);
  }
  const target = list.find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  const page = new Page(ws);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }).catch(() => {});
  return { proc, page };
}

// --- Pasos de la app ---
async function openAdmin(page, pin) {
  await page.eval(`document.querySelector('#title').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  await page.waitFor(`!!document.querySelector('#pinForm')`, 3000);
  await page.fill('#pinForm input[name=pin]', pin);
  await page.submit('#pinForm');
  await page.waitFor(`!document.querySelector('#admin').hidden && !!document.querySelector('.admin-head')`);
}

async function register(page, nombre, apellido, dni) {
  await page.waitFor(`!!document.querySelector('#registerForm')`);
  await page.fill('#registerForm input[name=nombre]', nombre);
  await page.fill('#registerForm input[name=apellido]', apellido);
  await page.fill('#registerForm input[name=dni]', dni);
  await page.submit('#registerForm');
}

async function confirmDialog(page, label = 'Confirmar') {
  await page.waitFor(`!document.querySelector('#dialog').hidden`);
  await page.clickText(label, '#dialog');
  await page.waitFor(`document.querySelector('#dialog').hidden`);
}

async function main() {
  const server = startServer();
  await sleep(500);
  const { proc, page } = await launchChrome();
  try {
    // 1) Almacenamiento
    console.log('Almacenamiento (IndexedDB en Chrome):');
    await page.goto(`${BASE}tests/store-test.html`);
    await page.waitFor('Array.isArray(window.__result)', 60000);
    for (const r of await page.eval('window.__result')) ok(r.ok, r.name + (r.err ? ` — ${r.err}` : ''));

    // 2) Flujo de pantallas
    console.log('Flujo completo de pantallas:');
    await page.goto(BASE);
    await page.waitFor(`!document.querySelector('#screen-setup').hidden`);
    await page.shot('01-configuracion-inicial');
    await page.fill('#setupForm input[name=pin]', '1357');
    await page.fill('#setupForm input[name=pin2]', '1357');
    await page.submit('#setupForm');
    await confirmDialog(page, 'Entendido');
    ok(await page.visible('#screen-stage'), 'después de definir el PIN se ve la ruleta');
    ok((await page.text('#side')).includes('La ruleta se abre cuando se arme la fila'), 'sin fila cargada, la ruleta está cerrada');
    await page.shot('02-esperando-fila');

    // PIN incorrecto
    await page.eval(`document.querySelector('#title').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
    await page.waitFor(`!!document.querySelector('#pinForm')`, 3000);
    await page.fill('#pinForm input[name=pin]', '0000');
    await page.submit('#pinForm');
    await page.waitFor(`document.querySelector('#pinForm .form-error').textContent.includes('incorrecto')`);
    ok(true, 'PIN incorrecto no entra');
    await page.clickText('Cancelar', '#dialog');

    await openAdmin(page, '1357');
    await page.shot('03-panel-sin-fila');
    await page.fill('#queueInput', '100');
    await page.submit('[data-form=queue]');
    await page.waitFor(`document.querySelector('#admin').textContent.includes('Último número cargado: 100')`);
    ok(true, 'se carga la cantidad de la fila');
    await page.clickText('Volver a la ruleta', '#admin');
    await page.waitFor(`!!document.querySelector('#registerForm')`);
    await page.shot('03b-formulario');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 1280, deviceScaleFactor: 1, mobile: true });
    await sleep(400);
    await page.shot('03c-formulario-vertical');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(400);

    await register(page, 'Ana', 'Pérez', '30.123.456');
    await page.waitFor(`document.querySelector('#side').textContent.includes('Le toca a')`);
    ok((await page.eval(`!document.querySelector('#hub').disabled`)), 'con los datos cargados se habilita GIRAR (los puntos del DNI se quitan solos)');
    await page.shot('04-le-toca');
    await page.click('#hub');
    await sleep(1800);
    await page.shot('05-girando');
    await page.waitFor(`!document.querySelector('#overlay').hidden`, 15000);
    await sleep(500);
    await page.shot('06-resultado');
    const first = await page.text('#overlayCard');
    ok(first.includes('¡Ganaste!') || first.includes('Uy, eso estuvo cerquita...'), `muestra el resultado: "${first.slice(0, 60)}"`);
    await page.clickText('Siguiente participante');

    await register(page, 'Ana', 'Pérez', '30123456');
    await page.waitFor(`document.querySelector('#registerForm .form-error').textContent === 'Este DNI ya participó.'`);
    ok(true, 'DNI repetido: "Este DNI ya participó."');
    await page.shot('07-dni-repetido');

    // Recarga a mitad del giro
    await register(page, 'Bruno', 'Gómez', '28999111');
    await page.waitFor(`!document.querySelector('#hub').disabled`);
    await page.click('#hub');
    await sleep(1200);
    await page.goto(BASE);
    await page.waitFor(`!!document.querySelector('#registerForm')`);
    await register(page, 'Bruno', 'Gómez', '28999111');
    await page.waitFor(`document.querySelector('#registerForm .form-error').textContent === 'Este DNI ya participó.'`);
    ok(true, 'recargar a mitad del giro: el resultado quedó guardado y no puede volver a girar');

    for (const [n, a, d] of [['Carla', 'Ruiz', '31222333'], ['Diego', 'Sosa', '27444555'], ['Elena', 'Vidal', '33666777'], ['Fede', 'Luna', '35888999']]) {
      await register(page, n, a, d);
      await page.waitFor(`!document.querySelector('#hub').disabled`);
      await page.click('#hub');
      await page.waitFor(`!document.querySelector('#overlay').hidden`, 15000);
      await page.clickText('Siguiente participante');
    }

    await openAdmin(page, '1357');
    await page.shot('08-panel-primera-ruleta');
    const stats = await page.eval(`[...document.querySelectorAll('.stat b')].map(b => b.textContent)`);
    ok(stats[0] === '6', `el panel cuenta 6 tiradas (${stats[0]})`);
    ok(stats[2] === '94', `faltan 94 según el número cargado (${stats[2]})`);
    await page.clickText('Pasar a la final', '#admin');
    await page.waitFor(`!document.querySelector('#dialog').hidden`);
    const dlg = await page.text('#dialogCard');
    ok(dlg.includes('Quedaron') && dlg.includes('premios'), 'avisa que quedaron premios sin salir');
    await sleep(600);
    await page.shot('09-aviso-sobrantes');
    await page.clickText('Sortear los sobrantes', '#dialog');
    await page.waitFor(`document.querySelector('#admin').hidden`);

    // Sobrantes
    const leftoverEligible = await page.eval(`document.querySelector('#side').textContent.match(/Participan (\\d+)/)?.[1]`);
    if (leftoverEligible && Number(leftoverEligible) > 0) {
      await page.shot('10-sobrantes');
      await page.click('#hub');
      await page.waitFor(`!document.querySelector('#overlay').hidden && document.querySelector('#overlayCard').textContent.includes('No está')`, 15000);
      await sleep(600);
      await page.shot('11-sobrante-decision');
      await page.clickText('No está', '#overlay');
      await confirmDialog(page);
      await page.waitFor(`document.querySelector('#side').textContent.includes('no estaba')`);
      ok(true, 'sobrante: "No está" vuelve a girar');
      // Girar y entregar hasta terminar
      for (let i = 0; i < 40; i++) {
        if (await page.eval(`!!document.querySelector('[data-action=go-final]')`)) break;
        await page.waitFor(`!document.querySelector('#hub').disabled`);
        await page.click('#hub');
        await page.waitFor(`!document.querySelector('#overlay').hidden && document.querySelector('#overlayCard').textContent.includes('No está')`, 15000);
        await page.clickText('Está: se lleva el premio', '#overlay');
        await confirmDialog(page);
        await page.waitFor(`document.querySelector('#overlayCard').textContent.includes('Felicitaciones')`);
        await page.clickText('Seguir', '#overlay');
      }
    }
    await page.shot('12-sobrantes-listos');
    await page.click('[data-action=go-final]');
    await page.waitFor(`!!document.querySelector('#pinForm')`);
    await page.fill('#pinForm input[name=pin]', '1357');
    await page.submit('#pinForm');
    await page.waitFor(`document.querySelector('#side').textContent.includes('Premio mayor · 1 de 3')`);
    ok(true, 'pasa a la final');
    await page.shot('13-final');

    // Final: cubrir los casos
    let sawPrev = false, sawNoPrev = false, sawAbsent = false, sawDeclined = false;
    for (let i = 0; i < 30; i++) {
      if (await page.visible('#screen-winners')) break;
      await page.waitFor(`!document.querySelector('#hub').disabled`);
      await page.click('#hub');
      await page.waitFor(`!document.querySelector('#overlay').hidden && document.querySelector('#overlayCard').textContent.includes('No está')`, 15000);
      const card = await page.text('#overlayCard');
      const prev = card.includes('Ya ganó');
      if (!sawAbsent) {
        await sleep(600);
        await page.shot('14-final-decision');
        await page.clickText('No está', '#overlay');
        await confirmDialog(page);
        sawAbsent = true;
        continue;
      }
      if (prev && !sawDeclined) {
        await sleep(600);
        await page.shot('15-final-con-premio-anterior');
        await page.clickText('Prefiere su', '#overlay');
        await confirmDialog(page);
        sawDeclined = true;
        continue;
      }
      if (prev) {
        await page.clickText('Se queda con', '#overlay');
        sawPrev = true;
      } else {
        await page.clickText('Está: gana el premio', '#overlay');
        sawNoPrev = true;
      }
      await confirmDialog(page);
      await page.waitFor(`document.querySelector('#overlayCard').textContent.includes('se lleva')`);
      await page.shot(`16-final-ganador-${i}`);
      const btn = (await page.text('#overlayCard button'));
      await page.clickText(btn, '#overlay');
    }
    ok(sawAbsent, 'final: "No está" probado');
    console.log(`  (casos de la final vistos: sin premio previo=${sawNoPrev}, se queda con el mayor=${sawPrev}, prefiere el anterior=${sawDeclined})`);
    await page.waitFor(`!document.querySelector('#screen-winners').hidden`);
    await page.shot('17-ganadores');
    const winners = await page.eval(`[...document.querySelectorAll('.winner .name')].map(n => n.textContent)`);
    ok(winners.length === 3 && new Set(winners).size === 3, `3 ganadores distintos: ${winners.join(', ')}`);

    // Exportar, respaldo, borrar, restaurar
    await openAdmin(page, '1357');
    await page.shot('18-panel-final');
    await page.clickText('Descargar resultados', '#admin');
    await page.clickText('Descargar respaldo', '#admin');
    await sleep(1500);
    const files = readdirSync(downloads);
    const csvFile = files.find((f) => f.endsWith('.csv'));
    const jsonFile = files.find((f) => f.endsWith('.json'));
    ok(!!csvFile && !!jsonFile, `se descargan CSV y respaldo (${files.join(', ')})`);
    if (csvFile) {
      const csv = readFileSync(join(downloads, csvFile), 'utf8');
      ok(csv.startsWith('\uFEFFEtapa;Premio;Nombre;Apellido;DNI;Resultado;Fecha y hora'), 'el CSV tiene encabezado y BOM');
      ok(csv.includes('Ana;Pérez;30123456'), 'el CSV tiene los datos con acentos');
      ok((csv.match(/^Primera ruleta;/gm) || []).length === 6, 'el CSV tiene las 6 tiradas');
    }
    await page.clickText('Borrar todos los datos', '#admin');
    await page.waitFor(`!!document.querySelector('#typedForm')`);
    await page.fill('#typedForm input[name=word]', 'borrar');
    await page.submit('#typedForm');
    await page.waitFor(`document.querySelector('#admin').textContent.includes('Etapa actual: Primera ruleta')`);
    ok((await page.eval(`document.querySelector('.stat b').textContent`)) === '0', 'borrar deja todo en cero');
    if (jsonFile) {
      const doc = await page.send('DOM.getDocument');
      const { nodeId } = await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#restoreFile' });
      await page.send('DOM.setFileInputFiles', { nodeId, files: [join(downloads, jsonFile)] });
      await page.eval(`document.querySelector('#restoreFile').dispatchEvent(new Event('change'))`);
      await confirmDialog(page, 'Restaurar');
      await confirmDialog(page, 'Entendido');
      await page.waitFor(`document.querySelector('#admin').textContent.includes('Etapa actual: Ruleta final')`);
      ok((await page.eval(`document.querySelector('.stat b').textContent`)) === '6', 'restaurar el respaldo recupera las 6 tiradas y la final');
    }
    await page.shot('19-panel-restaurado');
    const offlineOk = await page.eval(`document.querySelector('#admin').textContent.includes('Lista para funcionar sin internet')`);
    ok(offlineOk, 'el panel indica "Lista para funcionar sin internet"');
    await page.clickText('Volver a la ruleta', '#admin');

    // Vertical (tablet girada)
    await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 1280, deviceScaleFactor: 1, mobile: true });
    await page.shot('20-vertical-ganadores');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 800, deviceScaleFactor: 1, mobile: false });

    // 3) Sin servidor: la app tiene que abrir desde la caché
    console.log('Sin internet:');
    server.kill();
    await sleep(500);
    let serverDown = false;
    try { await fetch(BASE); } catch { serverDown = true; }
    ok(serverDown, 'el servidor está apagado');
    await page.goto(BASE);
    await page.waitFor(`!document.querySelector('#screen-winners').hidden || !document.querySelector('#screen-stage').hidden`, 10000);
    ok(true, 'con el servidor apagado, la app abre igual y mantiene los datos');
    await page.shot('21-sin-internet');
  } finally {
    server.kill();
    proc.kill();
  }
  console.log(failures ? `\n${failures} pruebas fallaron.` : '\nTodo OK.');
  console.log(`Capturas en: ${shots}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
