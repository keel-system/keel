// G14 de PLAN-CORRIDAS-PAYMENT-1130.md: el MENSAJE de una constraint que nombra su error (`indexes[].error`,
// `naturalKeyError`) sale del `when` de las operaciones que escriben la raíz de su entidad, no del primero que declara ese
// `code` en el servicio. En la corrida payment-dotnet (2026-11-30) la unicidad del medio preferente del Wallet respondía
// «El cobro cambió mientras se procesaba la petición», el `when` de capturePayment. Es contrato observable: el `message`
// del 409, el mismo en los cuatro generadores (todos leen constraintErrors).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { constraintErrors } from '../src/lib/gen/constraint-errors.js';
import { PROBE } from './helpers/probe-projection.js';
import { ENUM_KEY_DESIGNS } from './helpers/enum-key-designs.js';
import { CHILD_CONDITIONAL_DESIGNS } from './helpers/child-conditional-designs.js';

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');
const [design] = CHILD_CONDITIONAL_DESIGNS;

/** El sujeto del relevo (el índice de TemplateVariable nombra CONCURRENT_MODIFICATION), con `extra` aplicado a sus capas. */
function modelWith(extra = () => {}) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design.from));
  design.mutate(layers);
  extra(layers);
  return buildModel({ manifest, layers, projection: PROBE, stack: { database: 'postgresql' } });
}

const entryOf = (model) => constraintErrors(model).find((entry) => entry.constraint === 'uk_template_variables_template');

// Una operación de OTRA raíz, la primera del servicio, declara el mismo code con otro `when`.
const declaredFirstElsewhere = (layers) => {
  const errors = layers['use-cases'].operations.registerApplication.errors ?? [];
  layers['use-cases'].operations.registerApplication.errors = [...errors, { code: 'CONCURRENT_MODIFICATION', when: 'La aplicación cambió a la vez.', http: 409 }];
};

test('el mensaje de la constraint nombrada es el `when` de las operaciones que escriben su raíz, no el primero del servicio', () => {
  const model = modelWith(declaredFirstElsewhere);
  // El modelo guarda como `when` general el de la primera operación que lo declaró: la trampa.
  assert.equal(model.errors.find((error) => error.code === 'CONCURRENT_MODIFICATION').when, 'La aplicación cambió a la vez.');
  const entry = entryOf(model);
  assert.equal(entry.code, 'CONCURRENT_MODIFICATION');
  assert.equal(entry.named, true);
  // publishTemplate, del servicio de Template (la raíz de TemplateVariable), es quien lo declara para esa raíz.
  assert.equal(entry.message, 'Otra publicación modificó la misma plantilla a la vez');
});

test('si ninguna operación de esa raíz declara el code, el mensaje es el primero del servicio, como antes', () => {
  const model = modelWith((layers) => {
    declaredFirstElsewhere(layers);
    for (const operation of Object.values(layers['use-cases'].operations)) {
      if (operation === layers['use-cases'].operations.registerApplication) continue;
      operation.errors = (operation.errors ?? []).filter((error) => error.code !== 'CONCURRENT_MODIFICATION');
    }
  });
  assert.equal(entryOf(model).message, 'La aplicación cambió a la vez');
});

// G23: un campo `unique` con un índice único que nombra su error es UNA constraint, en los dos modelos. Repetida, el mapa de
// errores de keel-go no compila (clave duplicada) y el PersistenceErrors de keel-spring no se puede cargar.
for (const subject of ENUM_KEY_DESIGNS) {
  test(`${subject.name}: el índice que le pone el error a un campo unique se funde con su constraint`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, subject.from));
    subject.mutate(layers);
    const model = buildModel({ manifest, layers, projection: PROBE, stack: { database: subject.from.endsWith('-mongo') ? 'mongodb' : 'postgresql' } });
    const entries = constraintErrors(model).filter((entry) => entry.entity === 'MailerSettings' && entry.fields.join() === 'alias');
    assert.deepEqual(entries.map(({ named, code, message }) => ({ named, code, message })), [
      { named: true, code: 'APPLICATION_ALREADY_EXISTS', message: 'Ya hay un sistema dado de alta con esa clave' }
    ]);
    const names = constraintErrors(model).map((entry) => entry.constraint);
    assert.equal(new Set(names).size, names.length);
    assert.deepEqual(model.entities.find((entity) => entity.name === 'MailerSettings').indexes, []);
  });
}
