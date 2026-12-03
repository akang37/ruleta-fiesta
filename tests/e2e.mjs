// Prueba de punta a punta en Chrome real (sin ventana), manejado por el protocolo de DevTools.
// Uso: node tests/e2e.mjs [carpeta-para-capturas] [--solo-actualizacion]
// Parte 1: almacenamiento (tests/store-test.html), flujo completo de pantallas, recarga a mitad
//          de un giro, sobrantes, exportación, respaldo y restauración, y apertura SIN servidor.
// Parte 2: actualización desde la versión 1.0.1 (la instalada en la tablet) con
//          "Buscar actualización", como se va a hacer en la tablet.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const ONLY_UPDATE = args.includes('--solo-actualizacion');
const shots = args.find((a) => !a.startsWith('--')) || join(tmpdir(), 'ruleta-shots');
mkdirSync(shots, { recursive: true });
const PORT = 8765;
const BASE = `http://localhost:${PORT}/`;
const OLD_REV = '1ccc6e8'; // versión 1.0.1, la que quedó instalada en la tablet
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '  ok ' : '  MAL'} ${msg}`);
  if (!cond) failures++;
};

function startServer(dir = root) {
  return spawn(process.execPath, [join(dir, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
}
async function waitServer(up = true) {
  for (let i = 0; i < 50; i++) {
    let alive = false;
    try {
      alive = (await fetch(BASE + 'precache.json')).ok;
    } catch {}
    if (alive === up) return;
    await sleep(100);
  }
  throw new Error(`el servidor no quedó ${up ? 'arriba' : 'apagado'}`);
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

async function launchChrome(debugPort, downloads) {
  const profile = mkdtempSync(join(tmpdir(), 'ruleta-profile-'));
  const proc = spawn(CHROME, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--window-size=1340,800', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let list = null;
  for (let i = 0; i < 150 && !list; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    } catch {
      await sleep(200);
    }
  }
  if (!list) throw new Error('Chrome no respondió');
  let target = list.find((t) => t.type === 'page');
  if (!target) target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  const page = new Page(ws);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 800, deviceScaleFactor: 1, mobile: false });
  if (downloads) await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads }).catch(() => {});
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

async function register(page, dni) {
  await page.waitFor(`!!document.querySelector('#registerForm')`);
  await page.fill('#registerForm input[name=dni]', dni);
  await page.submit('#registerForm');
}

async function spinOnce(page, dni) {
  await register(page, dni);
  await page.waitFor(`!document.querySelector('#hub').disabled`);
  await page.click('#hub');
  await page.waitFor(`!document.querySelector('#overlay').hidden`, 15000);
  const text = await page.text('#overlayCard');
  await page.clickText('Siguiente participante');
  return text;
}

async function confirmDialog(page, label = 'Confirmar') {
  await page.waitFor(`!document.querySelector('#dialog').hidden`);
  await page.clickText(label, '#dialog');
  await page.waitFor(`document.querySelector('#dialog').hidden`);
}

async function setupPin(page, pin) {
  await page.waitFor(`!document.querySelector('#screen-setup').hidden`);
  await page.fill('#setupForm input[name=pin]', pin);
  await page.fill('#setupForm input[name=pin2]', pin);
  await page.submit('#setupForm');
  await confirmDialog(page, 'Entendido');
}

// ---------------------------------------------------------------------------
// Parte 1
// ---------------------------------------------------------------------------
async function part1() {
  const downloads = mkdtempSync(join(tmpdir(), 'ruleta-dl-'));
  const server = startServer();
  await waitServer(true);
  const { proc, page } = await launchChrome(9333, downloads);
  try {
    console.log('Almacenamiento (IndexedDB en Chrome):');
    await page.goto(`${BASE}tests/store-test.html`);
    await page.waitFor('Array.isArray(window.__result)', 60000);
    for (const r of await page.eval('window.__result')) ok(r.ok, r.name + (r.err ? ` — ${r.err}` : ''));

    console.log('Flujo completo de pantallas:');
    await page.goto(BASE);
    await page.shot('01-configuracion-inicial');
    await setupPin(page, '1357');
    ok(await page.visible('#screen-stage'), 'después de definir el PIN se ve la ruleta');
    ok((await page.text('#side')).includes('La ruleta se abre cuando se arme la fila'), 'sin fila cargada, la ruleta está cerrada');
    await page.shot('02-esperando-fila');

    await page.eval(`document.querySelector('#title').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
    await page.waitFor(`!!document.querySelector('#pinForm')`, 3000);
    await page.fill('#pinForm input[name=pin]', '0000');
    await page.submit('#pinForm');
    await page.waitFor(`document.querySelector('#pinForm .form-error').textContent.includes('incorrecto')`);
    ok(true, 'PIN incorrecto no entra');
    await page.clickText('Cancelar', '#dialog');

    await openAdmin(page, '1357');
    ok(!(await page.text('#admin')).includes('final'), 'el panel ya no menciona la final');
    await page.fill('#queueInput', '100');
    await page.submit('[data-form=queue]');
    await page.waitFor(`document.querySelector('#admin').textContent.includes('Último número cargado: 100')`);
    ok((await page.text('#admin')).includes('41 papelitos con premio y 59 papelitos sin premio'), 'bowl con 100 personas: 41 con premio y 59 sin premio');
    await page.clickText('Volver a la ruleta', '#admin');

    await page.waitFor(`!!document.querySelector('#registerForm')`);
    const inputs = await page.eval(`[...document.querySelectorAll('#registerForm input')].map(i => i.name)`);
    ok(inputs.length === 1 && inputs[0] === 'dni', `el formulario pide solo el DNI (${inputs.join(', ')})`);
    await page.shot('03-formulario');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 1280, deviceScaleFactor: 1, mobile: true });
    await sleep(400);
    await page.shot('03b-formulario-vertical');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(400);

    await register(page, '30.123.456');
    await page.waitFor(`document.querySelector('#side').textContent.includes('Le toca al DNI')`);
    ok((await page.text('#side')).includes('30123456'), 'muestra el DNI que va a girar (los puntos se quitan solos)');
    await page.shot('04-le-toca');
    await page.click('#hub');
    await sleep(1800);
    await page.shot('05-girando');
    await page.waitFor(`!document.querySelector('#overlay').hidden`, 15000);
    await sleep(600);
    await page.shot('06-resultado');
    const first = await page.text('#overlayCard');
    ok((first.includes('¡Ganaste!') || first.includes('Uy, eso estuvo cerquita...')) && first.includes('DNI 30123456'), `muestra el resultado con el DNI: "${first.replace(/\s+/g, ' ').slice(0, 70)}"`);
    await page.clickText('Siguiente participante');

    await register(page, '030123456');
    await page.waitFor(`document.querySelector('#registerForm .form-error').textContent === 'Este DNI ya participó.'`);
    ok(true, 'DNI repetido (con un cero adelante): "Este DNI ya participó."');
    await page.shot('07-dni-repetido');
    await page.fill('#registerForm input[name=dni]', '');

    await register(page, '28999111');
    await page.waitFor(`!document.querySelector('#hub').disabled`);
    await page.click('#hub');
    await sleep(1200);
    await page.goto(BASE);
    await register(page, '28999111');
    await page.waitFor(`document.querySelector('#registerForm .form-error').textContent === 'Este DNI ya participó.'`);
    ok(true, 'recargar a mitad del giro: el resultado quedó guardado y no puede volver a girar');
    await page.fill('#registerForm input[name=dni]', '');

    for (const d of ['31222333', '27444555', '33666777', '35888999']) await spinOnce(page, d);

    await openAdmin(page, '1357');
    await page.shot('08-panel');
    const stats = await page.eval(`[...document.querySelectorAll('.stat b')].map(b => b.textContent)`);
    ok(stats[0] === '6', `el panel cuenta 6 tiradas (${stats[0]})`);
    ok(stats[2] === '94', `faltan 94 según el número cargado (${stats[2]})`);
    ok((await page.eval(`document.querySelector('#admin table:nth-of-type(1)') !== null`)) && (await page.text('#admin')).includes('28999111'), 'la tirada interrumpida figura en el panel');
    await page.clickText('Cerrar la ruleta', '#admin');
    await page.waitFor(`!document.querySelector('#dialog').hidden`);
    ok((await page.text('#dialogCard')).includes('Quedaron'), 'avisa que quedaron premios sin salir');
    await sleep(600);
    await page.shot('09-aviso-sobrantes');
    await page.clickText('Sortear los sobrantes', '#dialog');
    await page.waitFor(`document.querySelector('#admin').hidden`);

    const eligible = Number(await page.eval(`document.querySelector('#side').textContent.match(/Participan (\\d+)/)?.[1] ?? 0`));
    if (eligible > 0) {
      await page.shot('10-sobrantes');
      await page.click('#hub');
      await page.waitFor(`!document.querySelector('#overlay').hidden && document.querySelector('#overlayCard').textContent.includes('No está')`, 15000);
      await sleep(600);
      await page.shot('11-sobrante-decision');
      ok(/DNI \d+/.test(await page.text('#overlayCard')), 'en el sorteo de sobrantes sale un DNI');
      await page.clickText('No está', '#overlay');
      await confirmDialog(page);
      await page.waitFor(`document.querySelector('#side').textContent.includes('no estaba')`);
      ok(true, 'sobrante: "No está" vuelve a girar');
      for (let i = 0; i < 40; i++) {
        if (await page.eval(`!!document.querySelector('[data-action=close-roulette]')`)) break;
        await page.waitFor(`!document.querySelector('#hub').disabled`);
        await page.click('#hub');
        await page.waitFor(`!document.querySelector('#overlay').hidden && document.querySelector('#overlayCard').textContent.includes('No está')`, 15000);
        await page.clickText('Está: se lleva el premio', '#overlay');
        await confirmDialog(page);
        await page.waitFor(`document.querySelector('#overlayCard').textContent.includes('Felicitaciones')`);
        await page.clickText('Seguir', '#overlay');
      }
    } else console.log('  (no hubo personas sin premio para sortear sobrantes)');
    await page.shot('12-sobrantes-listos');
    await page.click('[data-action=close-roulette]');
    await page.waitFor(`!!document.querySelector('#pinForm')`);
    await page.fill('#pinForm input[name=pin]', '1357');
    await page.submit('#pinForm');
    await page.waitFor(`!document.querySelector('#screen-done').hidden`);
    ok((await page.text('#screen-done')).includes('¡Terminó la ruleta!'), 'al cerrar se ve "¡Terminó la ruleta!"');
    await page.shot('13-ruleta-cerrada');

    await openAdmin(page, '1357');
    await page.clickText('Descargar resultados', '#admin');
    await page.clickText('Descargar respaldo', '#admin');
    await sleep(1500);
    const files = readdirSync(downloads);
    const csvFile = files.find((f) => f.endsWith('.csv'));
    const jsonFile = files.find((f) => f.endsWith('.json'));
    ok(!!csvFile && !!jsonFile, `se descargan CSV y respaldo (${files.join(', ')})`);
    if (csvFile) {
      const csv = readFileSync(join(downloads, csvFile), 'utf8');
      ok(csv.startsWith('\uFEFFEtapa;Premio;DNI;Resultado;Fecha y hora\r\n'), 'el CSV tiene solo DNI (sin nombre ni apellido)');
      ok((csv.match(/^Ruleta;/gm) || []).length === 6, 'el CSV tiene las 6 tiradas');
      ok(/^Ruleta;[^;]*;30123456;/m.test(csv), 'el CSV tiene el DNI 30123456');
      if (eligible > 0) ok(/^Premios sobrantes;/m.test(csv), 'el CSV tiene los sorteos de sobrantes');
    }
    await page.clickText('Borrar todos los datos', '#admin');
    await page.waitFor(`!!document.querySelector('#typedForm')`);
    await page.fill('#typedForm input[name=word]', 'borrar');
    await page.submit('#typedForm');
    await page.waitFor(`document.querySelector('#admin').textContent.includes('Etapa actual: Ruleta abierta')`);
    ok((await page.eval(`document.querySelector('.stat b').textContent`)) === '0', 'borrar deja todo en cero');
    if (jsonFile) {
      const doc = await page.send('DOM.getDocument');
      const { nodeId } = await page.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#restoreFile' });
      await page.send('DOM.setFileInputFiles', { nodeId, files: [join(downloads, jsonFile)] });
      await page.eval(`document.querySelector('#restoreFile').dispatchEvent(new Event('change'))`);
      await confirmDialog(page, 'Restaurar');
      await confirmDialog(page, 'Entendido');
      await page.waitFor(`document.querySelector('#admin').textContent.includes('Etapa actual: Ruleta cerrada')`);
      ok((await page.eval(`document.querySelector('.stat b').textContent`)) === '6', 'restaurar el respaldo recupera las 6 tiradas');
    }
    ok((await page.text('#admin')).includes('Lista para funcionar sin internet'), 'el panel indica "Lista para funcionar sin internet"');
    ok((await page.text('#admin')).includes('Versión 1.2.0'), 'el panel muestra la versión 1.2.0');
    await page.shot('14-panel');
    await page.clickText('Volver a la ruleta', '#admin');

    console.log('Sin internet:');
    server.kill();
    await waitServer(false);
    await page.goto(BASE);
    await page.waitFor(`!document.querySelector('#screen-done').hidden`, 10000);
    ok(true, 'con el servidor apagado, la app abre igual y mantiene los datos');
  } finally {
    server.kill();
    proc.kill();
  }
}

// ---------------------------------------------------------------------------
// Parte 2: actualizar desde la versión 1.0.1
// ---------------------------------------------------------------------------
async function part2() {
  console.log('Actualización desde la versión 1.0.1 (como en la tablet):');
  const oldDir = mkdtempSync(join(tmpdir(), 'ruleta-old-'));
  const tarFile = join(oldDir, 'old.tar');
  execFileSync('git', ['-C', root, 'archive', '--format=tar', '-o', tarFile, OLD_REV]);
  execFileSync(process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar', ['-xf', tarFile, '-C', oldDir]);
  let server = startServer(oldDir);
  await waitServer(true);
  const { proc, page } = await launchChrome(9334);
  try {
    await page.goto(BASE);
    await setupPin(page, '2468');
    await page.goto(BASE); // segunda apertura: ya controlada por el service worker
    await page.waitFor(`!document.querySelector('#screen-stage').hidden`);
    await openAdmin(page, '2468');
    ok((await page.text('#admin')).includes('Versión 1.0.1'), 'instalada la versión 1.0.1');
    await page.fill('#queueInput', '50');
    await page.submit('[data-form=queue]');
    await page.waitFor(`document.querySelector('#admin').textContent.includes('Último número cargado: 50')`);
    await page.clickText('Volver a la ruleta', '#admin');
    // Una tirada con nombre en la versión vieja
    await page.waitFor(`!!document.querySelector('#registerForm')`);
    await page.fill('#registerForm input[name=nombre]', 'Ana');
    await page.fill('#registerForm input[name=apellido]', 'Pérez');
    await page.fill('#registerForm input[name=dni]', '30123456');
    await page.submit('#registerForm');
    await page.waitFor(`!document.querySelector('#hub').disabled`);
    await page.click('#hub');
    await page.waitFor(`!document.querySelector('#overlay').hidden`, 15000);
    await page.clickText('Siguiente participante');

    // Se publica la versión nueva (mismo sitio)
    server.kill();
    await waitServer(false);
    server = startServer(root);
    await waitServer(true);
    await page.goto(BASE);
    await page.waitFor(`!!document.querySelector('#registerForm input[name=nombre]')`);
    ok(true, 'sin tocar "Buscar actualización", sigue la versión 1.0.1 (no se actualiza sola)');

    await openAdmin(page, '2468');
    await page.clickText('Buscar actualización', '#admin');
    await confirmDialog(page, 'Actualizar');
    await sleep(1500);
    await page.waitFor(`document.readyState === 'complete' && !!document.querySelector('#screen-stage') && !document.querySelector('#screen-stage').hidden`, 15000);
    await page.waitFor(`!!document.querySelector('#registerForm')`);
    const inputs = await page.eval(`[...document.querySelectorAll('#registerForm input')].map(i => i.name)`);
    ok(inputs.length === 1 && inputs[0] === 'dni', 'después de actualizar, el formulario pide solo el DNI');
    await openAdmin(page, '2468');
    ok(true, 'el PIN sigue siendo el mismo después de actualizar');
    const adminText = await page.text('#admin');
    ok(adminText.includes('Versión 1.2.0'), 'el panel muestra la versión 1.2.0');
    ok(adminText.includes('30123456') && !adminText.includes('Ana'), 'la tirada anterior se mantiene, sin el nombre');
    ok(adminText.includes('Último número cargado: 50'), 'se mantiene la cantidad de la fila');
    await page.clickText('Volver a la ruleta', '#admin');
    await spinOnce(page, '40111222');
    ok(true, 'se puede seguir girando después de actualizar');

    server.kill();
    await waitServer(false);
    await page.goto(BASE);
    await page.waitFor(`!!document.querySelector('#registerForm input[name=dni]') && !document.querySelector('#registerForm input[name=nombre]')`, 10000);
    ok(true, 'sin internet abre la versión nueva');
  } finally {
    server.kill();
    proc.kill();
  }
}

try {
  if (!ONLY_UPDATE) await part1();
  await part2();
} catch (e) {
  console.error(e);
  failures++;
}
console.log(failures ? `\n${failures} pruebas fallaron.` : '\nTodo OK.');
console.log(`Capturas en: ${shots}`);
process.exit(failures ? 1 : 0);
