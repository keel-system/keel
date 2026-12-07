// G52 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md: el error que exige la clave de idempotencia por cabecera
// (src/lib/gen/idempotency-key.js). Lo que emite cada generador lo compara keel-go/test/key-required-parity.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { KEY_REQUIRED_CODE, clientKeyIdempotency, keyRequiredError, missingKeyNote } from '../src/lib/gen/idempotency-key.js';

const model = {
  errors: [
    { code: 'IDEMPOTENCY_KEY_REQUIRED', http: 400, when: 'Falta la cabecera.', exceptionClass: 'IdempotencyKeyRequiredError' },
    { code: 'SKU_ALREADY_EXISTS', http: 409, exceptionClass: 'SkuAlreadyExistsError' }
  ]
};
const op = (extra) => ({ name: 'importProducts', errors: ['SKU_ALREADY_EXISTS', 'IDEMPOTENCY_KEY_REQUIRED'], ...extra });

test('KEY_REQUIRED_CODE: los tres nombres de «falta la clave», y nada que solo los contenga', () => {
  for (const code of ['IDEMPOTENCY_KEY_REQUIRED', 'KEY_REQUIRED', 'MISSING_IDEMPOTENCY_KEY', 'ORDER_KEY_REQUIRED']) assert.ok(KEY_REQUIRED_CODE.test(code), code);
  for (const code of ['KEY_REQUIRED_NOW', 'IDEMPOTENCY_KEY_REUSED', 'MONKEY_REQUIRED']) assert.ok(!KEY_REQUIRED_CODE.test(code), code);
});

test('clientKeyIdempotency: la de la operación o la de su lote, solo por cabecera', () => {
  assert.equal(clientKeyIdempotency(op({ idempotency: { keySource: 'client-key' } })).keySource, 'client-key');
  assert.equal(clientKeyIdempotency(op({ batch: { idempotency: { keySource: 'client-key' } } })).keySource, 'client-key');
  assert.equal(clientKeyIdempotency(op({ idempotency: { keySource: 'payload-hash' } })), null);
  assert.equal(clientKeyIdempotency(op({})), null);
});

test('keyRequiredError: el error de ESTA operación, con su status', () => {
  const error = keyRequiredError(model, op({ batch: { idempotency: { keySource: 'client-key' } } }));
  assert.equal(error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(error.http, 400);
  assert.equal(error.exceptionClass, 'IdempotencyKeyRequiredError');
  // Sin el error en la operación, o sin clave por cabecera, nada.
  assert.equal(keyRequiredError(model, op({ idempotency: { keySource: 'client-key' }, errors: ['SKU_ALREADY_EXISTS'] })), null);
  assert.equal(keyRequiredError(model, op({ idempotency: { keySource: 'payload-hash' } })), null);
});

test('missingKeyNote: rechazar con el error declarado, o ejecutar sin deduplicar', () => {
  const name = (error) => `throw new ${error.exceptionClass}`;
  assert.match(missingKeyNote(model, op({ idempotency: { keySource: 'client-key' } }), name), /la exige: rechaza con throw new IdempotencyKeyRequiredError \(IDEMPOTENCY_KEY_REQUIRED, 400\)/);
  assert.match(missingKeyNote(model, op({ idempotency: { keySource: 'client-key' }, errors: [] }), name), /ejecuta sin deduplicar, no rechaces/);
});
