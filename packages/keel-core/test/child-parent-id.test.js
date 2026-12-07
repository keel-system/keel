// G48 (corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): «el DTO de una entidad hija lleva SIEMPRE el id
// de su raíz» (assets/core/docs/dsl/use-cases.md), también si la hija no declara la relación de vuelta. Los cuatro agentes
// añadieron `roomId` a mano a seis DTOs sellados de `Booking` y a su mapper. Sujeto: `inbox-child-deadline`, donde
// `VerificationCode` (hija de `Inbox`, sin relación hacia ella) sale anidada en el buzón y suelta en `getVerificationCode`.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService, checkCrossRefs } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { PROBE } from './helpers/probe-projection.js';
import { CHILD_DEADLINE_DESIGNS } from './helpers/child-deadline-designs.js';

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');

function model(mutate) {
  const [subject] = CHILD_DEADLINE_DESIGNS;
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, subject.from));
  subject.mutate(layers);
  if (mutate) mutate(layers);
  return buildModel({ manifest, layers, stack: { database: 'postgresql' }, projection: PROBE });
}

const operation = (built, name) => built.services.flatMap((service) => service.operations).find((op) => op.name === name);
const parentIdOf = (dto) => (dto?.fields ?? []).find((field) => field.kind === 'parentId');

test('la hija devuelta suelta lleva el id de su raíz, como parentId obligatorio, aunque no declare la relación de vuelta', () => {
  const dto = operation(model(), 'getVerificationCode').responseDto;
  const parent = parentIdOf(dto);
  assert.ok(parent, `${dto?.name} sin el id de su raíz`);
  assert.equal(parent.name, 'inboxId');
  assert.equal(parent.parentEntity, 'Inbox');
  assert.equal(parent.required, true);
});

test('un exclude con su nombre lo quita de una salida suelta, como con la relación de vuelta', () => {
  const built = model((layers) => {
    layers['use-cases'].operations.getVerificationCode.output = { entity: 'VerificationCode', exclude: ['inboxId'] };
  });
  assert.equal(parentIdOf(operation(built, 'getVerificationCode').responseDto), undefined);
});

// Y la validación lo admite: `<raíz>Id` no es un campo declarado de la hija, pero en una SALIDA es el que el generador añade.
// En una entrada, o sobre la raíz, sigue siendo un campo que no existe. Lo pidió conduit, cuyo legacy no devuelve `articleId`.
const excludeErrors = (mutate) => {
  const [subject] = CHILD_DEADLINE_DESIGNS;
  const { layers } = loadService(path.join(FIXTURES_DIR, subject.from));
  subject.mutate(layers);
  mutate(layers);
  return checkCrossRefs({ layers }).errors.filter((error) => /exclude/.test(error));
};

test('keel validate admite el exclude de <raíz>Id en la salida de una hija y lo rechaza donde no existe', () => {
  assert.deepEqual(
    excludeErrors((layers) => {
      layers['use-cases'].operations.getVerificationCode.output = { entity: 'VerificationCode', exclude: ['inboxId'] };
    }),
    []
  );
  assert.equal(
    excludeErrors((layers) => {
      layers['use-cases'].operations.getVerificationCode.output = { entity: 'VerificationCode', exclude: ['mailboxId'] };
    }).length,
    1
  );
  assert.equal(
    excludeErrors((layers) => {
      const inboxOutput = Object.values(layers['use-cases'].operations).find((op) => op.output?.entity === 'Inbox');
      inboxOutput.output = { ...inboxOutput.output, exclude: ['inboxId'] };
    }).length,
    1
  );
});

test('conduit: el Comment de sus salidas no lleva articleId, que su legacy no devuelve (G48)', () => {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'conduit'));
  assert.deepEqual(checkCrossRefs({ layers }).errors, []);
  const built = buildModel({ manifest, layers, stack: { database: 'postgresql' }, projection: PROBE });
  for (const name of ['listComments', 'addComment']) {
    const dto = operation(built, name).responseDto;
    assert.equal(parentIdOf(dto), undefined, `${name}: ${dto?.name} lleva articleId`);
  }
});

// G49 (mismas corridas): el `null` explícito de un PATCH sobre un campo obligatorio de la HIJA es un 400. derivePatchNotNull
// buscaba el homónimo en la raíz del grupo (`Inbox`, sin `email`) y no en la hija que la ruta nombra.
test('el PATCH de una hija marca patchNotNull en los obligatorios de la hija (G49)', () => {
  const email = operation(model(), 'changeCodeEmail').bodyFields.find((field) => field.name === 'email');
  assert.equal(email?.patchNotNull, true);
});
