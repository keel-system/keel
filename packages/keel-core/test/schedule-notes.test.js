// G161 y G162 (sonda calendar-bookings-mongo, 2026-12-13): dos notas neutrales del handler que llevaban al agente a
// escribir lo que no tocaba.
//   · G161: la nota de un error que produce la guarda del agregado (G75) decía «no es del handler» sin más, y el diseño
//     ordenaba ese 422 ANTES que los errores del handler: keel-go copió la condición en el método semántico. Ahora dice
//     que, con ese orden, se adelanta la MISMA guarda (ensureInvariants()).
//   · G162: la nota del reloj mandaba RECLAMAR en toda operación con `schedule`, también en una que no es un barrido, y el
//     agente de keel-dotnet se inventó un arriendo con un campo fuera del modelo. keel-spring ya lo limitaba a los
//     barridos; ahora los cuatro, con la misma cláusula.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scheduleRepeatClause } from '../src/lib/gen/scheduling.js';
import { guardedErrorNote } from '../src/lib/gen/entity-checks.js';

const PACKAGES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('G162: reclamar solo en un barrido; sin él, tolerar la repetición sin inventar un reclamo', () => {
  assert.match(scheduleRepeatClause({ sweep: { entity: 'Job' } }), /tiene que RECLAMARLO/);
  const plain = scheduleRepeatClause({});
  assert.doesNotMatch(plain, /RECLAMARLO/);
  assert.match(plain, /no es un barrido, así que no le añadas un reclamo/);
});

test('G162: ningún generador conserva la orden de reclamar escrita a mano en la nota del reloj', () => {
  for (const generator of ['keel-nest', 'keel-dotnet', 'keel-go']) {
    const services = fs.readFileSync(path.join(PACKAGES, generator, 'src', 'scaffold', 'services.js'), 'utf8');
    assert.doesNotMatch(services, /'actúa sobre lo que encuentra tiene que RECLAMARLO/, generator);
    assert.match(services, /scheduleRepeatClause\(operation\)/, generator);
  }
});

test('G161: la nota de un error de la guarda dice que, con el orden del diseño, se adelanta la misma guarda', () => {
  const note = guardedErrorNote({ code: 'INVALID_TIME_SLOT', http: 422, root: 'Room' });
  assert.match(note, /no es del handler: lo produce ensureInvariants\(\) de Room/);
  assert.match(note, /Si el orden de evaluación del diseño lo pone ANTES que otros errores .* llama a ensureInvariants\(\) de la entidad en ese punto/);
  assert.match(note, /No compruebes su condición/);
});
