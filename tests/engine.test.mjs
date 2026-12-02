// Pruebas del motor de sorteo. Correr con: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/engine.js';

const TOTAL_UNITS = E.FIRST_PRIZES.reduce((a, p) => a + p.units, 0);

function emptyState(queueCount = null) {
  return {
    config: { phase: 'first', queueCount, queueSpinsAtSet: 0 },
    spins: [],
    leftover: [],
    finals: [],
  };
}

let tsCounter = 1;
function spin(state, dni, rng) {
  const prizeId = E.drawFromBowl(E.firstBowl(state), rng);
  state.spins.push({ dni: String(dni), nombre: `N${dni}`, apellido: `A${dni}`, prizeId, ts: tsCounter++ });
  return prizeId;
}
function setQueue(state, n) {
  state.config.queueCount = n;
  state.config.queueSpinsAtSet = state.spins.length;
}

// Desvío máximo tolerado para una proporción estimada con `runs` muestras (5 sigmas).
const tol = (p, runs) => 5 * Math.sqrt((p * (1 - p)) / runs);

test('hay 30 premios en la primera ruleta y 3 en la final', () => {
  assert.equal(TOTAL_UNITS, 30);
  assert.equal(E.FINAL_PRIZES.length, 3);
  assert.deepEqual(E.FINAL_PRIZES.map((p) => p.name), ['Depiladora IPL Philips', 'Depiladora Eléctrica Philips', 'Nivel Láser Bosch']);
});

test('el mensaje sin premio lleva tres puntos', () => {
  assert.equal(E.NO_PRIZE_TEXT, 'Uy, eso estuvo cerquita...');
});

test('randomInt descarta la cola sesgada (rejection sampling)', () => {
  // Con n = 3, el límite es 2^32 - (2^32 mod 3) = 4294967295. El valor 4294967295 se descarta.
  const seq = [4294967295, 4294967295, 7];
  let i = 0;
  assert.equal(E.randomInt(3, () => seq[i++]), 7 % 3);
  assert.equal(i, 3);
  assert.throws(() => E.randomInt(0));
  assert.throws(() => E.randomInt(1.5));
});

test('randomInt es uniforme (chi cuadrado)', () => {
  const n = 7, runs = 140000, counts = new Array(n).fill(0);
  for (let i = 0; i < runs; i++) counts[E.randomInt(n)]++;
  const exp = runs / n;
  const chi = counts.reduce((a, c) => a + (c - exp) ** 2 / exp, 0);
  assert.ok(chi < 30, `chi2=${chi}`); // gl=6; p ≈ 0.00004
});

test('DNI: solo números, sin puntos; ceros a la izquierda no cuentan', () => {
  assert.equal(E.normalizeDni('30123456'), '30123456');
  assert.equal(E.normalizeDni(' 030123456 '), '30123456');
  assert.equal(E.normalizeDni('30.123.456'), null);
  assert.equal(E.normalizeDni('30 123'), null);
  assert.equal(E.normalizeDni('A123'), null);
  assert.equal(E.normalizeDni(''), null);
  assert.equal(E.normalizeDni('000'), null);
  assert.equal(E.normalizeDni('123456789012345'), '123456789012345');
});

test('sin cantidad de fila cargada no hay papelitos sin premio', () => {
  const b = E.firstBowl(emptyState(null));
  assert.equal(b.pending, null);
  assert.equal(b.blanks, 0);
});

test('bowl inicial con 60 personas: 30 premios y 30 sin premio', () => {
  const b = E.firstBowl(emptyState(60));
  assert.equal(b.prizeTickets, 30);
  assert.equal(b.blanks, 30);
  assert.equal(b.total, 60);
});

test('si giran exactamente los contados, salen los 30 premios y ninguno sobra', () => {
  for (let run = 0; run < 300; run++) {
    const st = emptyState(60);
    for (let i = 0; i < 60; i++) spin(st, i + 1);
    const rem = E.firstPrizeRemaining(st);
    assert.equal(E.totalRemaining(rem), 0);
    for (const p of E.FIRST_PRIZES) assert.equal(st.spins.filter((s) => s.prizeId === p.id).length, p.units);
  }
});

test('es justo: la chance de cada premio no depende del lugar en la fila (simulación)', () => {
  const N = 60, runs = 20000;
  const positions = [0, 29, 59];
  const counts = positions.map(() => ({}));
  for (let r = 0; r < runs; r++) {
    const st = emptyState(N);
    for (let i = 0; i < N; i++) {
      const prize = spin(st, i + 1);
      const k = positions.indexOf(i);
      if (k >= 0) counts[k][prize ?? 'none'] = (counts[k][prize ?? 'none'] || 0) + 1;
    }
  }
  const expected = Object.fromEntries(E.FIRST_PRIZES.map((p) => [p.id, p.units / N]));
  expected.none = (N - 30) / N;
  positions.forEach((pos, k) => {
    for (const [id, p] of Object.entries(expected)) {
      const got = (counts[k][id] || 0) / runs;
      assert.ok(Math.abs(got - p) < tol(p, runs), `posición ${pos + 1}, ${id}: esperado ${p.toFixed(4)}, salió ${got.toFixed(4)}`);
    }
  });
});

test('es aleatorio: cada reparto tiene la misma probabilidad (caso chico exhaustivo)', () => {
  // 3 personas, premios A(1) y B(1) => repartos posibles: 3!/(1!1!1!) = 6, cada uno 1/6.
  // Se usa un bowl equivalente construido a mano sobre la misma función drawFromBowl.
  const runs = 60000, seen = {};
  for (let r = 0; r < runs; r++) {
    const rem = { A: 1, B: 1 };
    let pending = 3, out = '';
    for (let i = 0; i < 3; i++) {
      const entries = Object.entries(rem).filter(([, c]) => c > 0).map(([prizeId, count]) => ({ prizeId, count }));
      const prizeTickets = entries.reduce((a, e) => a + e.count, 0);
      const blanks = Math.max(0, pending - prizeTickets);
      const got = E.drawFromBowl({ entries, blanks, total: prizeTickets + blanks });
      if (got) rem[got]--;
      pending--;
      out += got ?? '-';
    }
    seen[out] = (seen[out] || 0) + 1;
  }
  assert.equal(Object.keys(seen).length, 6);
  for (const [k, c] of Object.entries(seen)) assert.ok(Math.abs(c / runs - 1 / 6) < tol(1 / 6, runs), `${k}: ${c / runs}`);
});

test('si giran menos de los contados, sobran premios (en promedio los esperados)', () => {
  // Se cargaron 60, giraron 54: sobran en promedio 30 * 6/60 = 3 premios.
  const runs = 4000;
  let left = 0;
  for (let r = 0; r < runs; r++) {
    const st = emptyState(60);
    for (let i = 0; i < 54; i++) spin(st, i + 1);
    left += E.totalRemaining(E.firstPrizeRemaining(st));
  }
  assert.ok(Math.abs(left / runs - 3) < 0.15, `promedio ${left / runs}`);
});

test('si giran más de los contados, los premios se agotan y los últimos sacan sin premio', () => {
  const st = emptyState(60);
  for (let i = 0; i < 60; i++) spin(st, i + 1);
  for (let i = 60; i < 70; i++) assert.equal(spin(st, i + 1), null);
  assert.equal(E.firstBowl(st).total, 0);
});

test('"Quedan X en la fila" reparte los premios que quedan entre esas X personas', () => {
  for (let r = 0; r < 500; r++) {
    const st = emptyState(60);
    for (let i = 0; i < 20; i++) spin(st, i + 1);
    setQueue(st, 10); // la fila se achicó: quedan 10
    assert.equal(E.pendingPeople(st), 10);
    const before = E.totalRemaining(E.firstPrizeRemaining(st));
    for (let i = 20; i < 30; i++) spin(st, i + 1);
    const after = E.totalRemaining(E.firstPrizeRemaining(st));
    // Si quedaban 10 o menos premios, salen todos. Si quedaban más, los 10 ganan algo.
    if (before <= 10) assert.equal(after, 0);
    else assert.equal(before - after, 10);
  }
});

test('"Quedan X en la fila" también sirve para sumar gente', () => {
  const st = emptyState(10);
  for (let i = 0; i < 5; i++) spin(st, i + 1);
  setQueue(st, 40);
  assert.equal(E.pendingPeople(st), 40);
  const b = E.firstBowl(st);
  assert.equal(b.blanks, 40 - b.prizeTickets);
  for (let i = 5; i < 45; i++) spin(st, i + 1);
  assert.equal(E.totalRemaining(E.firstPrizeRemaining(st)), 0);
});

test('un premio agotado desaparece del bowl', () => {
  const st = emptyState(60);
  st.spins.push({ dni: '1', nombre: 'a', apellido: 'b', prizeId: 'secador', ts: 1 });
  const b = E.firstBowl(st);
  assert.ok(!b.entries.some((e) => e.prizeId === 'secador'));
  for (let i = 0; i < 2000; i++) assert.notEqual(E.drawFromBowl(b), 'secador');
});

test('los sectores de la ruleta son proporcionales a los papelitos', () => {
  const st = emptyState(60);
  const bowl = E.firstBowl(st);
  const segs = E.layoutSegments(E.firstWheelItems(bowl));
  const angle = (pred) => segs.filter(pred).reduce((a, s) => a + (s.end - s.start), 0);
  assert.ok(Math.abs(angle((s) => s.prizeId === 'samsung') - 360 * 12 / 60) < 1e-9);
  assert.ok(Math.abs(angle((s) => s.prizeId === 'secador') - 360 * 1 / 60) < 1e-9);
  assert.ok(Math.abs(angle((s) => !s.prizeId) - 360 * 30 / 60) < 1e-9);
  assert.equal(segs[segs.length - 1].end, 360);
});

test('la rueda frena siempre en el sector del resultado ya decidido', () => {
  const st = emptyState(60);
  const segs = E.layoutSegments(E.firstWheelItems(E.firstBowl(st)));
  let rotation = 0;
  for (let i = 0; i < 5000; i++) {
    const prize = E.drawFromBowl(E.firstBowl(st));
    const idx = E.segmentIndexForPrize(segs, prize);
    assert.ok(idx >= 0);
    rotation = E.targetRotation(rotation, segs[idx], 0.12 + Math.random() * 0.76, 6);
    const landed = segs[E.segmentAt(segs, E.pointerLocalAngle(rotation))];
    assert.equal(landed.prizeId, prize);
  }
  // Nombres con sectores iguales
  const names = E.layoutSegments(Array.from({ length: 137 }, (_, i) => ({ key: i, weight: 1 })));
  for (let i = 0; i < 3000; i++) {
    const idx = E.randomInt(names.length);
    rotation = E.targetRotation(rotation, names[idx], 0.12 + Math.random() * 0.76, 7);
    assert.equal(E.segmentAt(names, E.pointerLocalAngle(rotation)), idx);
  }
});

// ---------------------------------------------------------------------------
// Sobrantes y final
// ---------------------------------------------------------------------------

function stateWithSpins(list) {
  const st = emptyState(list.length);
  list.forEach(([dni, prizeId], i) => st.spins.push({ dni, nombre: `N${dni}`, apellido: `A${dni}`, prizeId, ts: i + 1 }));
  return st;
}

test('sobrantes: participan solo quienes giraron y no ganaron', () => {
  const st = stateWithSpins([['1', 'samsung'], ['2', null], ['3', null], ['4', 'skf'], ['5', null]]);
  assert.deepEqual(E.leftoverEligible(st).map((s) => s.dni), ['2', '3', '5']);
  st.leftover.push({ id: 1, prizeId: 'secador', dni: '3', outcome: 'won', ts: 10 });
  st.leftover.push({ id: 2, prizeId: 'planchita', dni: '5', outcome: 'absent', ts: 11 });
  assert.deepEqual(E.leftoverEligible(st).map((s) => s.dni), ['2']);
  const rem = E.firstPrizeRemaining(st);
  assert.equal(rem.secador, 0); // el sobrante ganado se descuenta
  assert.equal(rem.planchita, 1); // el ausente no se lleva nada
});

test('sobrantes: estado y orden de los premios que quedan', () => {
  const st = stateWithSpins([['1', null], ['2', null]]);
  const s = E.leftoverStatus(st);
  assert.equal(s.units.length, 30);
  assert.equal(s.nextPrizeId, 'samsung');
  assert.equal(s.done, false);
  st.leftover.push({ id: 1, prizeId: 'samsung', dni: '1', outcome: 'won', ts: 3 });
  st.leftover.push({ id: 2, prizeId: 'samsung', dni: '2', outcome: 'won', ts: 4 });
  assert.equal(E.leftoverStatus(st).done, true); // no queda gente sin premio
});

test('final: participan todos los que giraron, hayan ganado o no', () => {
  const st = stateWithSpins([['1', 'samsung'], ['2', null], ['3', 'skf']]);
  assert.deepEqual(E.finalEligible(st, 0).map((s) => s.dni), ['1', '2', '3']);
  assert.equal(E.finalCurrent(st), 0);
});

test('final: quien gana un premio mayor sale del sorteo', () => {
  const st = stateWithSpins([['1', null], ['2', null], ['3', null]]);
  st.finals.push({ id: 1, prizeIdx: 0, dni: '2', outcome: 'won', ts: 10 });
  assert.equal(E.finalCurrent(st), 1);
  assert.deepEqual(E.finalEligible(st, 1).map((s) => s.dni), ['1', '3']);
});

test('final: quien no está queda afuera del resto de la final', () => {
  const st = stateWithSpins([['1', null], ['2', null], ['3', null]]);
  st.finals.push({ id: 1, prizeIdx: 0, dni: '1', outcome: 'absent', ts: 10 });
  assert.equal(E.finalCurrent(st), 0); // se vuelve a girar el mismo premio
  assert.deepEqual(E.finalEligible(st, 0).map((s) => s.dni), ['2', '3']);
  st.finals.push({ id: 2, prizeIdx: 0, dni: '2', outcome: 'won', ts: 11 });
  assert.deepEqual(E.finalEligible(st, 1).map((s) => s.dni), ['3']);
});

test('final: quien no estaba en el sorteo de sobrantes tampoco participa de la final', () => {
  const st = stateWithSpins([['1', null], ['2', null], ['3', 'samsung']]);
  st.leftover.push({ id: 1, prizeId: 'secador', dni: '1', outcome: 'absent', ts: 10 });
  st.leftover.push({ id: 2, prizeId: 'secador', dni: '2', outcome: 'won', ts: 11 });
  assert.deepEqual(E.finalEligible(st, 0).map((s) => s.dni), ['2', '3']);
});

test('final: quien prefiere su premio anterior sigue para los premios siguientes', () => {
  const st = stateWithSpins([['1', 'samsung'], ['2', null], ['3', null]]);
  st.finals.push({ id: 1, prizeIdx: 0, dni: '1', outcome: 'declined', ts: 10 });
  assert.deepEqual(E.finalEligible(st, 0).map((s) => s.dni), ['2', '3']);
  st.finals.push({ id: 2, prizeIdx: 0, dni: '3', outcome: 'won', ts: 11 });
  assert.deepEqual(E.finalEligible(st, 1).map((s) => s.dni), ['1', '2']);
});

test('final: quien se queda con el grande y cede el anterior, sale del sorteo', () => {
  const st = stateWithSpins([['1', 'samsung'], ['2', null]]);
  st.finals.push({ id: 1, prizeIdx: 0, dni: '1', outcome: 'won_ceded', ts: 10 });
  assert.equal(E.finalCurrent(st), 1);
  assert.deepEqual(E.finalEligible(st, 1).map((s) => s.dni), ['2']);
  const csv = E.buildResultsCsv(st);
  assert.match(csv, /Primera ruleta;Premio Samsung;N1;A1;1;Ganó \(lo cedió en la final\)/);
  assert.match(csv, /Final;Depiladora IPL Philips;N1;A1;1;Ganó \(cedió su premio anterior\)/);
});

test('final: el premio de los sobrantes cuenta como premio anterior', () => {
  const st = stateWithSpins([['1', null], ['2', null]]);
  st.leftover.push({ id: 1, prizeId: 'secador', dni: '2', outcome: 'won', ts: 5 });
  assert.equal(E.previousPrizeId(st, '2'), 'secador');
  assert.equal(E.previousPrizeId(st, '1'), null);
});

test('final: hay 3 ganadores distintos y el sorteo es uniforme (simulación)', () => {
  const people = Array.from({ length: 8 }, (_, i) => [String(i + 1), i % 2 ? 'samsung' : null]);
  const runs = 16000, firstCounts = {};
  for (let r = 0; r < runs; r++) {
    const st = stateWithSpins(people);
    let id = 1;
    while (E.finalCurrent(st) != null) {
      const idx = E.finalCurrent(st);
      const p = E.pickUniform(E.finalEligible(st, idx));
      if (idx === 0) firstCounts[p.dni] = (firstCounts[p.dni] || 0) + 1;
      st.finals.push({ id: id++, prizeIdx: idx, dni: p.dni, outcome: 'won', ts: id });
    }
    const winners = E.finalWinners(st).map((w) => w.person.dni);
    assert.equal(new Set(winners).size, 3);
  }
  for (let i = 1; i <= 8; i++) {
    const got = (firstCounts[String(i)] || 0) / runs;
    assert.ok(Math.abs(got - 1 / 8) < tol(1 / 8, runs), `persona ${i}: ${got}`);
  }
});

test('final: premio sin participantes queda sin asignar y se pasa al siguiente', () => {
  const st = stateWithSpins([['1', null]]);
  st.finals.push({ id: 1, prizeIdx: 0, dni: '1', outcome: 'won', ts: 2 });
  assert.equal(E.finalEligible(st, 1).length, 0);
  st.finals.push({ id: 2, prizeIdx: 1, dni: null, outcome: 'unassigned', ts: 3 });
  assert.equal(E.finalCurrent(st), 2);
});

test('CSV: separador punto y coma, comillas y protección contra fórmulas', () => {
  assert.equal(E.csvCell('Ana; María'), '"Ana; María"');
  assert.equal(E.csvCell('dice "hola"'), '"dice ""hola"""');
  assert.equal(E.csvCell('=1+1'), "'=1+1");
  const st = stateWithSpins([['1', null]]);
  const csv = E.buildResultsCsv(st);
  assert.ok(csv.startsWith('﻿Etapa;Premio;Nombre;Apellido;DNI;Resultado;Fecha y hora'));
  assert.match(csv, /Primera ruleta;;N1;A1;1;Sin premio;/);
});
