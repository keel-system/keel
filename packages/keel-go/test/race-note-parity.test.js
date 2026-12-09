// G70 (corrida stock-reservation-events del 2026-12-09), en los cuatro generadores. La nota de un mensaje cuya operación
// compite con otras decía que la transición inválida y el conflicto de versión «son la misma carrera; trátalas juntas», y
// los cuatro agentes confirmaban el mensaje ante cualquier conflicto de versión: un StockCountAdjusted concurrente bastaba
// para perder un StockReserved o un StockRejected. La regla es neutral (keel-core/src/lib/gen/race-notes.js): la
// transición inválida es la carrera; el conflicto de versión se vuelve a despachar. Aquí, que los cuatro la escriban con
// los nombres de su lenguaje.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { CLAIMED_CONFLICT_MARKERS, RACE_NOTE_MARKERS } from '@keel-system/keel-core/gen/race-notes';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-go': { plan: planGo, invalid: 'domain.ErrInvalidStateTransition', conflict: 'domain.ErrConcurrentModification' },
  'keel-dotnet': { plan: planDotnet, invalid: 'InvalidStateTransitionException', conflict: 'ConflictException' },
  'keel-nest': { plan: planNest, invalid: 'InvalidStateTransitionException', conflict: 'OptimisticLockConflict' },
  'keel-spring': { plan: planSpring, invalid: 'InvalidStateTransitionException', conflict: 'OptimisticLockingFailureException' }
};

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const broker of ['kafka', 'rabbitmq']) {
    test(`${generator} ${broker}: la nota de la carrera separa la transición inválida del conflicto de versión`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'stock-reservation-events'));
      const plan = spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker } });
      const message = plan.files.find((file) => /stock[-_]?rejected[-_]?message\.(ts|cs|go|java)$/i.test(file.path));
      assert.ok(message, `${generator}: no se emite el mensaje de StockRejected`);
      const flat = String(message.content).replace(/\n\s*(\/\/\/?|\*)\s*/g, ' ');
      for (const marker of RACE_NOTE_MARKERS) assert.ok(flat.includes(marker), `${generator}: falta «${marker}»`);
      assert.ok(flat.includes(spec.invalid) && flat.includes(spec.conflict), `${generator}: no nombra ${spec.invalid} y ${spec.conflict}`);
      assert.doesNotMatch(flat, /las dos son esta carrera|DOS formas/, `${generator}: queda la nota vieja`);
    });
  }
}

// G73 (control de stock-reservation-events, 2026-12-09): StockCountAdjusted dispara noteStockCount, que no transiciona
// (orden tryRecord) y escribe la misma raíz versionada que las otras dos. Su conflicto de versión perdía el mensaje ya
// marcado: la nota dice que se vuelve a despachar. Las suscripciones con guarda de dominio no la llevan.
for (const [generator, spec] of Object.entries(GENERATORS)) {
  test(`${generator}: bajo tryRecord sobre una raíz versionada, la nota manda volver a despachar el conflicto de versión`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'stock-reservation-events'));
    const plan = spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'kafka' } });
    const flat = (pattern) => String(plan.files.find((file) => pattern.test(file.path))?.content).replace(/\n\s*(\/\/\/?|\*)\s*/g, ' ');
    const counted = flat(/stock[-_]?count[-_]?adjusted[-_]?message\.(ts|cs|go|java)$/i);
    for (const marker of CLAIMED_CONFLICT_MARKERS) assert.ok(counted.includes(marker), `${generator}: falta «${marker}» en StockCountAdjusted`);
    assert.ok(counted.includes(spec.conflict), `${generator}: no nombra ${spec.conflict}`);
    assert.ok(!flat(/stock[-_]?reserved[-_]?message\.(ts|cs|go|java)$/i).includes('no es un fallo del handler'), `${generator}: StockReserved tiene guarda de dominio`);
  });
}
