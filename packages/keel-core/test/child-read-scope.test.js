// G55 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md: la lectura acotada de una HIJA del agregado (src/lib/gen/read-scope.js,
// `childScopedRead`). Lo que emite cada generador lo compara keel-go/test/child-read-scope-parity.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { STACK_DEFAULTS } from '../src/lib/gen/infra-catalog.js';
import { PROBE } from './helpers/probe-projection.js';
import { childScopedOwners, childScopedRead, readScopeGenerationErrors, readScopeNote, scopedRootsOf } from '../src/lib/gen/read-scope.js';
import { CHILD_READ_SCOPE_DESIGNS } from './helpers/child-read-scope-designs.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/designs');

function model(mutate = () => {}) {
  const design = CHILD_READ_SCOPE_DESIGNS[0];
  const { manifest, layers } = loadService(path.join(FIXTURES, design.from));
  const copy = structuredClone(layers);
  design.mutate(copy);
  mutate(copy);
  return { ...buildModel({ manifest, layers: copy, stack: { ...STACK_DEFAULTS, database: 'postgresql' }, projection: PROBE }), stack: STACK_DEFAULTS };
}

const operation = (m, name) => m.services.flatMap((group) => group.operations).find((op) => op.name === name);

test('la hija acotada se carga por su raíz con findBy<Hija>Id, y no gana un predicado de adaptador', () => {
  const m = model();
  const read = operation(m, 'getVerificationCode').readScope;
  const child = childScopedRead(m, read);
  assert.equal(child.root.name, 'Inbox');
  assert.equal(child.child.name, 'VerificationCode');
  assert.equal(child.finder, 'findByVerificationCodeId');
  assert.deepEqual(childScopedOwners(m, 'Inbox').map((owner) => owner.child.name), ['VerificationCode']);
  assert.deepEqual(childScopedOwners(m, 'VerificationCode'), []);
  // No tiene adaptador: el predicado del alcance no se le pide a nadie.
  assert.deepEqual(scopedRootsOf(m), []);
  assert.deepEqual(readScopeGenerationErrors(m), []);
});

test('la nota de una hija: carga la raíz, pregunta al scope y responde el readMiss; sin hija, la de siempre', () => {
  const m = model();
  const read = operation(m, 'getVerificationCode').readScope;
  const note = readScopeNote(read, { scope: 'q.scope', call: 'inboxes.findByVerificationCodeId(id)', child: { root: 'Inbox', admits: 'q.scope.admits(…)' } });
  assert.match(note, /de una hija: VerificationCode no es raíz, así que ningún adaptador la filtra\. Carga Inbox con inboxes\.findByVerificationCodeId\(id\)/);
  assert.match(note, /Si q\.scope\.admits\(…\) da falso con su issuedTo .*responde NOT_CODE_HOLDER \(403\)/);
  // G157 (sonda calendar-bookings, 2026-12-13): con el id del padre en la ruta, la hija tiene que ser de ese padre.
  assert.match(note, /el id de Inbox \(la ruta lo lleva\), la VerificationCode tiene que ser de ESA: si la cargada es otra, el mismo 404/);
  assert.doesNotMatch(note, /loadScoped/);
  assert.match(readScopeNote(read, { scope: 'q.scope', call: 'x.loadScoped(id, q.scope)' }), /Carga con loadScoped/);
});

test('un listado acotado de una hija, o con un camino a otra raíz, no se genera: lo dice la frontera neutral', () => {
  const listed = model((layers) => {
    layers['use-cases'].operations.listCodes = {
      description: 'Los códigos de un buzón.',
      kind: 'query',
      input: { fields: { inboxId: { type: 'uuid', required: true } } },
      output: { entity: 'VerificationCode', list: true }
    };
    layers.api.endpoints.listCodes = { method: 'GET', path: '/inboxes/{inboxId}/codes' };
    layers.security.ownership.VerificationCode.reads.push('listCodes');
  });
  const errors = readScopeGenerationErrors(listed);
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /use-cases\.listCodes .*acota una hija del agregado \(VerificationCode, de Inbox\) en un listado/);
});
