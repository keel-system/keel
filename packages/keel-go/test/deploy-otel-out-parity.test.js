// G66: el colector de deploy/ corre con su propio usuario (10001) y escribe en otel/out, montado del host. En Docker
// sobre Linux ese directorio le es ajeno y el colector moría al arrancar sin que llegara ninguna señal al backend
// (DEP-2 a DEP-5 en rojo en los cuatro generadores, medido en sandboxes con scripts/cloud-runs/nets.js). El up.sh
// NEUTRAL (keel-core/src/lib/gen/deploy.js, OTEL_OUT_PERMISSIONS) lo abre antes de levantar el stack, solo con
// telemetría. La red que lo ejecuta es el deploy-check de keel-nest en Linux, falsado con --sabotage=otel-out-perms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { OTEL_OUT_PERMISSIONS } from '../../keel-core/src/lib/gen/deploy.js';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = { spring: planSpring, nest: planNest, dotnet: planDotnet, go: planGo };

function upScript(plan, telemetry) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'job-dispatch'));
  const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', auth: 'keycloak', telemetry } });
  return files.find((file) => file.path === 'deploy/up.sh').content;
}

for (const [name, plan] of Object.entries(GENERATORS)) {
  test(`${name}: con telemetría, up.sh abre otel/out antes de levantar el stack y después de saber dónde está`, () => {
    const up = upScript(plan, 'otel');
    const chmod = up.indexOf('chmod a+rwx "$HERE/otel/out"');
    assert.ok(chmod > 0, 'falta la apertura de otel/out');
    assert.ok(up.indexOf('HERE=') < chmod, 'HERE tiene que estar definido antes');
    assert.ok(chmod < up.indexOf('up -d --scale'), 'tiene que ir antes de compose up');
  });

  test(`${name}: sin telemetría no hay colector ni otel/out que abrir`, () => {
    assert.ok(!upScript(plan, 'none').includes('otel/out'));
  });
}

test('la apertura es la de keel-core, la misma en los cuatro', () => {
  assert.match(OTEL_OUT_PERMISSIONS, /chmod a\+rwx "\$HERE\/otel\/out"/);
  const fragments = Object.values(GENERATORS).map((plan) => {
    const up = upScript(plan, 'otel');
    const start = up.indexOf('# El colector corre con su propio usuario');
    return up.slice(start, up.indexOf('\n\n', start));
  });
  assert.equal(new Set(fragments).size, 1);
});
