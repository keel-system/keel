// G52 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md, en los cuatro generadores sobre el sujeto catalog-key-required
// (keel-core/test/helpers/key-required-designs.js): el diseño declara IDEMPOTENCY_KEY_REQUIRED y los generadores no lo leían.
// El lote con clave (D15) procesaba el lote sin la cabecera, y la nota del handler de una operación normal decía «no
// rechaces». Los cuatro agentes de las corridas room-bookings (2026-12-06) lo arreglaron a mano.
//
// Aquí, sin red: el borde del lote rechaza ANTES de leer el cuerpo con el error del diseño, la nota de la operación normal
// manda rechazar con él, y sin el error declarado nada cambia. Lo COMPILAN las redes de tipos de los cuatro sobre el sujeto.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { KEY_REQUIRED_DESIGNS } from '../../keel-core/test/helpers/key-required-designs.js';
import { BATCH_KEY_DESIGNS } from '../../keel-core/test/helpers/batch-designs.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: dónde está el borde del lote, cómo se ve el rechazo y dónde lee el cuerpo, y el handler de createProduct.
const GENERATORS = {
  'keel-go': { plan: planGo, edge: /internal\/httpapi\/product_endpoints\.go$/, guard: 'domain.Errorf(domain.ErrIdempotencyKeyRequired', read: 'readBatchBody(r)', handler: /create_product_command_handler\.go$/ },
  'keel-dotnet': { plan: planDotnet, edge: /Endpoints\.cs$/, guard: 'throw new IdempotencyKeyRequiredError(', read: 'BatchJobRequests.Body(http.Request)', handler: /CreateProductCommandHandler\.cs$/ },
  'keel-nest': { plan: planNest, edge: /product-v1-controller\.ts$/, guard: 'throw new IdempotencyKeyRequiredError(', read: 'rawBodyOf(request)', handler: /create-product-command-handler\.ts$/ },
  'keel-spring': { plan: planSpring, edge: /ProductV1Controller\.java$/, guard: 'throw new IdempotencyKeyRequiredError(', read: 'keyedBatches.read(body', handler: /CreateProductCommandHandler\.java$/ }
};

const flat = (text) => text.replace(/\s*(\/\/\/?|\*)\s*/g, ' ').replace(/\s+/g, ' ');

function planOf(plan, design) {
  const service = loadService(path.join(FIXTURES_DIR, design.from));
  const layers = structuredClone(service.layers);
  design.mutate(layers);
  return plan({ manifest: service.manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' }, acceptUnready: true }).files;
}

for (const [generator, spec] of Object.entries(GENERATORS)) {
  test(`${generator}: el lote con clave sin la cabecera es el error del diseño, en el borde y antes de leer el cuerpo (G52)`, () => {
    const files = planOf(spec.plan, KEY_REQUIRED_DESIGNS[0]);
    const edge = files.filter((file) => spec.edge.test(file.path) && file.content.includes(spec.read)).map((file) => file.content).join('\n');
    assert.ok(edge, `${generator}: no emite el borde del lote`);
    const guard = edge.indexOf(spec.guard);
    assert.ok(guard >= 0, `${generator}: el borde no rechaza sin la cabecera`);
    assert.ok(guard < edge.indexOf(spec.read), `${generator}: el rechazo va después de leer el cuerpo`);

    const handler = files.find((file) => spec.handler.test(file.path));
    assert.ok(handler, `${generator}: no emite el handler de createProduct`);
    assert.match(flat(handler.content), /el diseño la exige: rechaza con .*IDEMPOTENCY_KEY_REQUIRED, 400/);
  });

  test(`${generator}: sin el error declarado, el lote con clave sigue sin exigirla y el handler no rechaza`, () => {
    const files = planOf(spec.plan, BATCH_KEY_DESIGNS.find((design) => design.name === 'catalog-batch-keyed'));
    assert.ok(!files.some((file) => typeof file.content === 'string' && file.content.includes('IdempotencyKeyRequired')), `${generator}: exige una clave que el diseño no exige`);
    const handler = files.find((file) => spec.handler.test(file.path));
    assert.match(flat(handler.content), /ejecuta sin deduplicar, no rechaces|SIN deduplicar|sin deduplicar/);
  });
}
