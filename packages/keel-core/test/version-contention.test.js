// La contención de versión del arnés (G136 de extremo a extremo): el guion se EJECUTA contra PostgreSQL y MySQL en
// `npm run timer-sql-check` (casos `contencion` y `sin-esperante`). Aquí, sin base, la forma que lo hace determinista.
import test from 'node:test';
import assert from 'node:assert/strict';
import { contentionScript, heldProbe, sabotageContention, CONTENTION_ENGINES, CONTENTION_SABOTAGES, CONTENTION_CASES } from '../src/lib/gen/version-contention.js';

const target = { table: 'reservations', idColumn: 'id' };

test('el guion bloquea, espera a un bloqueado y solo después sube la versión, en los dos motores', () => {
  for (const engine of CONTENTION_ENGINES) {
    const script = contentionScript(engine, target);
    const lock = script.indexOf('FOR UPDATE;');
    const wait = engine === 'postgresql' ? script.indexOf('pg_blocking_pids') : script.indexOf('CALL keel_await_lock_waiter');
    const bump = script.indexOf('SET lock_version = lock_version + 1');
    assert.ok(lock > 0 && wait > lock && bump > wait, engine);
    assert.match(script, /:entityId/);
    assert.match(script, /:waitSeconds/);
    assert.match(heldProbe(engine, target), /FOR UPDATE NOWAIT/);
  }
});

test('la otra escritura puede cambiar más que la versión', () => {
  assert.match(contentionScript('postgresql', { ...target, set: ["status = 'released'"] }), /SET lock_version = lock_version \+ 1, status = 'released' WHERE id = :entityId/);
});

test('un motor documental no tiene guion', () => {
  assert.equal(contentionScript('mongodb', target), null);
  assert.equal(heldProbe('mongodb', target), null);
});

test('cada sabotaje cambia el guion de los dos motores y solo cae en casos que existen', () => {
  const ids = CONTENTION_CASES.map((c) => c.id);
  for (const [id, { breaks }] of Object.entries(CONTENTION_SABOTAGES)) {
    assert.ok(breaks.every((b) => ids.includes(b)), id);
    for (const engine of CONTENTION_ENGINES) {
      const script = contentionScript(engine, target);
      assert.notEqual(sabotageContention(id, script), script, `${id} en ${engine}`);
    }
  }
});
