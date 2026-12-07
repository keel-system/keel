// G57 de la corrida room-bookings-go (2026-12-07): la prueba emitida de la API elegía como sujeto del cuerpo malformado y del
// 413 el lote que exige la clave en su borde (G52), que sin la cabecera responde el error de la clave antes de leer el cuerpo.
// La elección es neutral (src/lib/gen/api-cases.js) y la leen keel-nest, keel-dotnet y keel-go.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { STACK_DEFAULTS } from '../src/lib/gen/infra-catalog.js';
import { apiCases } from '../src/lib/gen/api-cases.js';
import { edgeRequiresKey } from '../src/lib/gen/idempotency-key.js';
import { KEY_REQUIRED_DESIGNS } from './helpers/key-required-designs.js';
import { PROBE } from './helpers/probe-projection.js';

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');

function subjectModel() {
  const design = KEY_REQUIRED_DESIGNS.find((entry) => entry.name === 'catalog-key-required');
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design.from));
  design.mutate(layers);
  return buildModel({ manifest, layers, stack: STACK_DEFAULTS, projection: PROBE });
}

const components = (operation) => [...(operation.pathParams ?? []), ...(operation.bodyFields ?? [])];

test('el sujeto pone primero el lote que exige la clave, como room-bookings', () => {
  const model = subjectModel();
  const first = model.services.flatMap((group) => group.operations).find((operation) => operation.route && !operation.multipart);
  assert.equal(first.name, 'importProducts');
  assert.ok(edgeRequiresKey(model, first));
});

test('G57: ningún caso de la prueba de la API apunta al lote que exige la clave en su borde', () => {
  const model = subjectModel();
  const batch = model.services.flatMap((group) => group.operations).find((operation) => operation.name === 'importProducts');
  const batchUrl = `${model.api.routeBase}${batch.route.path}`;
  const cases = apiCases(model, { components });
  assert.ok(cases.malformedBody, 'hay otra operación con cuerpo que sirve de sujeto');
  for (const [name, request] of Object.entries(cases)) {
    if (name === 'methodNotAllowed') continue;
    assert.notEqual(request?.url, batchUrl, `${name} apunta a ${batchUrl}`);
  }
});
