// El conflicto de versión es un RECHAZO con su code, no un fallo (tanda 1 de la sonda version-contention, 2026-12-11):
// el mediator lo registraba como ERROR («falló con ObjectOptimisticLockingFailureException») y lo contaba como `error` en
// la observación, así que la alerta de la tasa de error saltaba por conflictos que el redespacho absorbe. Ahora es
// `rejected` con el code de concurrencia, como en keel-dotnet y keel-go. La forma, aquí; que compila, compile-check.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { concurrencyErrorCode } from '@keel-system/keel-core/gen/constraint-errors';
import { buildModel } from '../src/lib/model.js';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

function mediator(fixture, stack) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack });
  return { text: files.find((file) => file.path.endsWith('UseCaseMediator.java')).content, code: concurrencyErrorCode(buildModel({ manifest, layers, stack })) };
}

for (const [fixture, stack] of [
  ['stock-reservation', { database: 'postgresql', broker: 'rabbitmq' }],
  ['stock-reservation', { database: 'postgresql', broker: 'rabbitmq', telemetry: 'otel' }],
  ['notification-mailer-mongo', { database: 'mongodb' }]
]) {
  test(`${fixture}${stack.telemetry ? ' con telemetría' : ''}: el conflicto de versión es un rechazo con su code, antes del catch de los fallos`, () => {
    const { text, code } = mediator(fixture, stack);
    assert.match(text, /^import org\.springframework\.dao\.OptimisticLockingFailureException;$/m);
    const conflict = text.indexOf('} catch (OptimisticLockingFailureException ex) {', text.indexOf('private static <T> T logged('));
    const failure = text.indexOf('} catch (RuntimeException | Error ex) {', conflict);
    assert.ok(conflict > 0 && failure > conflict, 'el catch del conflicto va antes que el de los fallos');
    const branch = text.slice(conflict, failure);
    assert.match(branch, /log\.atInfo\(\)/);
    assert.match(branch, /"keel\.outcome", "rejected"/);
    assert.ok(branch.includes(`"keel.error_code", "${code}"`), branch);
    assert.ok(branch.includes(`rechazado (${code})`), branch);
    if (stack.telemetry) {
      const observed = text.slice(text.indexOf('} catch (OptimisticLockingFailureException ex) {'), text.indexOf('} catch (RuntimeException | Error ex) {'));
      assert.match(observed, /"rejected"/);
      assert.doesNotMatch(observed, /observation\.error/);
    }
  });
}
