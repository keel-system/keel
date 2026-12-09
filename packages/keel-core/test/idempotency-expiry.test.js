// G74 (corridas stock-reservation-events del 2026-12-09, y antes stock-reservation de dotnet y go): el escenario de «la
// ventana de la clave caduca» se escribía con SQL a mano, una vez sin WHERE. Lo neutral del helper: la sentencia por motor,
// el script documental y la forma de la clave. Las sentencias las EJECUTA timer-sql-check (`--sabotage=expire-key-*`) y
// el script, mongo-check de keel-spring (MONGO-13).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPIRABLE_IDEMPOTENCY_KEY,
  EXPIRE_IDEMPOTENCY_KEY_ENGINES,
  EXPIRE_IDEMPOTENCY_KEY_MISS,
  IDEMPOTENCY_RECORD,
  expireIdempotencyKeyStatement
} from '../src/lib/gen/request-idempotency.js';
import { expireIdempotencyKeyScript } from '../src/lib/gen/mongo-probes.js';

test('la sentencia caduca por clave, deja la ventana antes de la creación y devuelve cuántas filas caducó', () => {
  for (const engine of EXPIRE_IDEMPOTENCY_KEY_ENGINES) {
    const sql = expireIdempotencyKeyStatement(engine);
    assert.ok(sql.includes(`UPDATE ${IDEMPOTENCY_RECORD.table} SET expires_at = `), engine);
    assert.ok(sql.includes("WHERE idempotency_key = ':key'"), `${engine}: sin el WHERE caducaría todas las claves`);
    assert.equal(sql.split(':key').length, 2, `${engine}: un solo marcador`);
    assert.match(sql, engine === 'postgresql' ? /created_at - interval '1 second'.*SELECT count\(\*\)/ : /DATE_SUB\(created_at, INTERVAL 1 SECOND\).*SELECT ROW_COUNT\(\)/);
  }
  assert.equal(expireIdempotencyKeyStatement('oracle'), null);
});

test('el script documental filtra por la clave del _id subdocumento e imprime cuántos caducó', () => {
  const script = expireIdempotencyKeyScript();
  assert.ok(script.includes('db.getCollection("idempotency_record").updateMany({ "_id.idempotency_key": "{key}" }'));
  assert.ok(script.includes('$subtract: ["$created_at", 1000]'));
  assert.ok(script.includes('.modifiedCount'));
});

test('la forma de la clave admite lo que viaja sin escaparse y rechaza comillas y espacios', () => {
  const pattern = new RegExp(EXPIRABLE_IDEMPOTENCY_KEY);
  for (const key of ['k-1', '9f1c2a7e-0000-4000-8000-000000000001', 'order:42.retry_2']) assert.ok(pattern.test(key), key);
  for (const key of ["k'1", 'k 1', 'k"1', '', 'x'.repeat(256)]) assert.ok(!pattern.test(key), JSON.stringify(key));
  assert.match(EXPIRE_IDEMPOTENCY_KEY_MISS, /^no está registrada/);
});
