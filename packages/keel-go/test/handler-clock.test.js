// G58 de la corrida room-bookings-go (2026-12-07, inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md): el reloj inyectable solo llegaba
// a los handlers que sacan una entidad de un estado con plazo. Una regla que compara con «el instante de la petición»
// (BOOKING_IN_PAST, BOOKING_TOO_FAR_AHEAD) solo la dice la prosa, y en Go el agente no puede añadir una dependencia: el
// cableado de use_cases.go es de build. El agente escribía time.Now() en createBooking, changeBooking y retireRoom, que así
// no se podían probar con un reloj controlado. Los otros tres generadores lo inyectan por su contenedor, y sus agentes lo
// hicieron. Con reloj en el proyecto, todo handler lo recibe, como los parámetros de despliegue.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

function plan(name) {
  const service = loadService(path.join(FIXTURES_DIR, name));
  return planService({ ...service, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }).files;
}

const handlers = (files) => files.filter((file) => /internal\/application\/[a-z_]+_(command|query)_handler\.go$/.test(file.path));

test('con plazos, TODO handler recibe el reloj, y NewUseCases se lo pasa (G58)', () => {
  const files = plan('verification-codes');
  const all = handlers(files);
  assert.ok(all.length > 2, 'verification-codes no tiene handlers');
  for (const file of all) {
    assert.match(file.content, /\n\tclock Clock\n/, `${file.path}: sin el campo del reloj`);
    assert.match(file.content, /func New\w+\([^)]*clock Clock[^)]*\)/, `${file.path}: el constructor no recibe el reloj`);
  }
  const useCases = files.find((file) => file.path.endsWith('internal/application/use_cases.go')).content;
  const constructors = useCases.match(/New\w+(Command|Query)Handler\([^)]*\)/g) ?? [];
  assert.equal(constructors.length, all.length, 'NewUseCases no construye todos los handlers');
  for (const call of constructors) assert.match(call, /\bclock\b/, `NewUseCases no le pasa el reloj: ${call}`);
});

test('sin plazos no hay reloj que inyectar', () => {
  const files = plan('product-catalog');
  assert.ok(!files.some((file) => file.path.endsWith('internal/application/clock.go')));
  for (const file of handlers(files)) assert.doesNotMatch(file.content, /clock Clock/, file.path);
});
