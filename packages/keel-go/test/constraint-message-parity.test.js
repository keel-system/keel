// G14 de PLAN-CORRIDAS-PAYMENT-1130.md, en los cuatro generadores: el `message` del 409 de una constraint que nombra su
// error es el `when` de las operaciones que escriben la raíz de su entidad (keel-core: constraintErrors), no el del primero
// que declara ese code en el servicio. Sujeto: mailer-child-conditional, con una operación de OTRA raíz que declara el mismo
// code primero (la forma de la corrida payment-dotnet, 2026-11-30: capturePayment antes que las de Wallet). La regla la
// fija keel-core/test/constraint-errors.test.js; aquí, que los cuatro la emiten.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { CHILD_CONDITIONAL_DESIGNS } from '../../keel-core/test/helpers/child-conditional-designs.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };
const [design] = CHILD_CONDITIONAL_DESIGNS;
const MINE = 'Otra publicación modificó la misma plantilla a la vez';
const ELSEWHERE = 'La aplicación cambió a la vez';

function subject() {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design.from));
  const mutated = structuredClone(layers);
  design.mutate(mutated);
  const operation = mutated['use-cases'].operations.registerApplication;
  operation.errors = [...(operation.errors ?? []), { code: 'CONCURRENT_MODIFICATION', when: `${ELSEWHERE}.`, http: 409 }];
  return { manifest, layers: mutated };
}

for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: la constraint de la hija responde con el when de su raíz, no con el de la primera operación del servicio`, () => {
    const { files } = plan({ ...subject(), workspace: FIXTURES_DIR, stack: { database: 'postgresql' }, acceptUnready: true });
    // La entrada de la tabla constraint → error, con la línea siguiente (keel-spring parte la del mensaje).
    const line = files
      .filter((file) => typeof file.content === 'string')
      .flatMap((file) => file.content.split('\n').map((text, at, all) => `${text} ${all[at + 1] ?? ''}`))
      .find((candidate) => /["']uk_template_variables_template["']/.test(candidate) && (candidate.includes(MINE) || candidate.includes(ELSEWHERE)));
    assert.ok(line, `${generator}: no se encuentra la traducción de uk_template_variables_template con su mensaje`);
    assert.ok(line.includes(MINE), `${generator}: ${line.trim()}`);
  });
}
