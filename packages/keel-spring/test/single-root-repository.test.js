// G71 (corrida stock-reservation-events, 2026-12-09): una operación sin señal de entidad (ni payload de entidad, ni nombre,
// ni transiciones: `noteStockCount` anota un recuento sobre una reserva) salía en keel-spring sin repositorio, y el agente
// lo añadía a mano dentro del TODO. La regla es la neutral de keel-core (`repositoryOf`): con un solo agregado persistido,
// recibe su repositorio, como en keel-nest, keel-dotnet y keel-go.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

test('el handler de una operación sin señal de entidad recibe el repositorio del único agregado', () => {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'stock-reservation-events'));
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'kafka' } });
  const handler = files.find((file) => file.path.endsWith('/NoteStockCountCommandHandler.java'))?.content;
  assert.ok(handler, 'no se emite NoteStockCountCommandHandler');
  assert.match(handler, /private final ReservationRepository reservationRepository;/);
  assert.match(handler, /public NoteStockCountCommandHandler\(ReservationRepository reservationRepository\)/);
  assert.match(handler, /import [\w.]+\.domain\.repository\.ReservationRepository;/);
});
