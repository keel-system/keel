// G69 (corrida job-dispatch-cycles del 2026-12-08): la regla del rescate ante un fallo al guardar una fila. Lo neutral:
// el error de la carrera (el declarado o el canónico) y la nota con sus tres partes.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { STACK_DEFAULTS, defaultDatabaseFor } from '../src/lib/gen/infra-catalog.js';
import { FRAMEWORK_ERRORS } from '../src/lib/framework-errors.js';
import { RESCUE_FAILURE_MARKERS, rescueConflict, rescueFailureNote } from '../src/lib/gen/rescue-notes.js';
import { PROBE } from './helpers/probe-projection.js';

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');
const modelOf = (name) => {
  const { manifest, layers } = loadService(path.join(fixtures, name));
  const stack = { ...STACK_DEFAULTS, database: defaultDatabaseFor(layers.persistence?.default?.model) };
  return buildModel({ manifest, layers, stack, projection: PROBE });
};

test('la carrera es el error que declara el diseño, o el canónico', () => {
  const canonical = rescueConflict(modelOf('job-dispatch-cycles'));
  assert.equal(canonical.declared, null);
  assert.equal(canonical.code, FRAMEWORK_ERRORS.concurrency.code);
  const declared = rescueConflict(modelOf('payment-checkout'));
  assert.ok(declared.declared, 'payment-checkout declara su error de concurrencia');
  assert.equal(declared.code, declared.declared.code);
  assert.ok(declared.declared.exceptionClass, 'con su clase, que es como lo nombra cada generador');
});

test('la nota nombra la carrera, manda registrar lo demás y prohíbe el catch de todo', () => {
  const note = rescueFailureNote({ code: 'CONCURRENT_MODIFICATION', conflict: 'X', logWith: 'Y' });
  for (const marker of RESCUE_FAILURE_MARKERS) assert.ok(note.includes(marker), marker);
  assert.match(note, /el error CONCURRENT_MODIFICATION \(X\)/);
  assert.match(note, /se REGISTRA con el id de la fila \(Y\)/);
});
