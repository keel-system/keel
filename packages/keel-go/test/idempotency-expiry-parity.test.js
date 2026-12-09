// G74 en los cuatro arneses: `expireIdempotencyKey` (`ExpireIdempotencyKey` en dotnet y go) caduca una clave de
// idempotencia con la sentencia o el script de keel-core. Se emite cuando el diseño registra claves y el arnés tiene con
// qué hablar con la base; sin claves registradas, no.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { expireIdempotencyKeyStatement, EXPIRE_IDEMPOTENCY_KEY_MISS } from '@keel-system/keel-core/gen/request-idempotency';
import { expireIdempotencyKeyScript } from '@keel-system/keel-core/gen/mongo-probes';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-go': { plan: planGo, declares: 'func (s *Scenario) ExpireIdempotencyKey(key string)' },
  'keel-dotnet': { plan: planDotnet, declares: 'protected static void ExpireIdempotencyKey(string key)' },
  'keel-nest': { plan: planNest, declares: 'export async function expireIdempotencyKey(key: string): Promise<void>' },
  'keel-spring': { plan: planSpring, declares: 'protected static void expireIdempotencyKey(String key)' }
};

const harnessOf = (plan) => plan.files.map((file) => String(file.content ?? '')).filter((content) => /expireIdempotencyKey|ExpireIdempotencyKey/.test(content)).join('\n');

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const [name, database] of [['stock-reservation-events', 'postgresql'], ['stock-reservation-events', 'mysql'], ['notification-mailer-mongo', 'mongodb']]) {
    test(`${generator} ${name} ${database}: el arnés caduca la clave con lo de keel-core`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
      const harness = harnessOf(spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database, broker: 'rabbitmq' } }));
      assert.ok(harness.includes(spec.declares), `${generator}: no declara el helper`);
      assert.ok(harness.includes(EXPIRE_IDEMPOTENCY_KEY_MISS), `${generator}: no dice por qué falla`);
      if (database === 'mongodb') {
        assert.ok(harness.includes('_id.idempotency_key'), `${generator}: no usa el script de keel-core`);
        assert.ok(expireIdempotencyKeyScript().includes('_id.idempotency_key'));
      } else {
        const [before] = expireIdempotencyKeyStatement(database).split(':key');
        assert.ok(harness.includes(before.replaceAll("'", '').slice(0, 60)) || harness.includes(before.slice(0, 60)), `${generator}: no usa la sentencia de keel-core`);
      }
    });
  }
  test(`${generator}: sin claves registradas no hay helper`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'job-dispatch-cycles'));
    const harness = harnessOf(spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' } }));
    assert.ok(!harness.includes(spec.declares));
  });
}
