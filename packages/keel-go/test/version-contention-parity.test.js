// G136 de extremo a extremo (fase 3 de la sonda del redespacho, PLAN-CICLO-CON-SONDAS.md): el arnés de los cuatro
// generadores emite el helper que FUERZA el choque de versión de un listener (keel-core/gen/version-contention.js), con el
// mismo guion y la misma CLI, sobre las mismas raíces. Aquí, sin red: dónde sale, con qué, y que no sale en un diseño
// documental. Lo EJECUTAN las redes `contention-check` de los cuatro (CT-1 y CT-2, `--sabotage=contention-wait-zero|
// contention-ignore-exit`), contra PostgreSQL y MySQL.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { contentionCliArgv, contentionScript } from '@keel-system/keel-core/gen/version-contention';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR, makeWorkspace } from './helpers/workspace.js';

const GENERATORS = {
  'keel-spring': { plan: planSpring, file: /AbstractFlowIT\.java$/, helper: 'protected static void contendVersion(' },
  'keel-nest': { plan: planNest, file: /test\/integration\/support\/flow\.ts$/, helper: 'export async function contendVersion(' },
  'keel-dotnet': { plan: planDotnet, file: /Support\/Harness\.cs$/, helper: 'public static void ContendVersion(' },
  'keel-go': { plan: planGo, file: /tests\/integration\/contention_test\.go$/, helper: 'func (s *Scenario) ContendVersion(' }
};

function emitted(name, fixture, stack) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
  const { files } = GENERATORS[name].plan({ manifest, layers, workspace: makeWorkspace('keel-go-contention-'), stack });
  return files.find((file) => GENERATORS[name].file.test(file.path))?.content ?? '';
}

for (const database of ['postgresql', 'mysql']) {
  test(`${database}: los cuatro arneses emiten el helper con el guion y la CLI de keel-core sobre Reservation`, () => {
    const script = contentionScript(database, { table: 'reservations', idColumn: 'id' });
    const argv = contentionCliArgv(database, DATABASES[database], 'stock_reservation');
    for (const name of Object.keys(GENERATORS)) {
      const content = emitted(name, 'stock-reservation', { database, broker: 'rabbitmq' });
      assert.ok(content.includes(GENERATORS[name].helper), `${name}: falta el helper`);
      // El guion viaja como literal de cada lenguaje: se compara su primera y su última sentencia.
      for (const line of [script.split('\n').find((l) => l.includes('FOR UPDATE')), script.split('\n').find((l) => l.includes('lock_version + 1'))]) {
        assert.ok(content.includes(line), `${name}: no lleva «${line}»`);
      }
      assert.ok(content.includes(argv.at(-1)), `${name}: la CLI no es la de keel-core`);
      if (database === 'mysql') assert.match(content, /-u["', ]+root|"root"|'root'/, `${name}: en MySQL entra como root`);
    }
  });
}

test('en un diseño documental ningún arnés emite el helper', () => {
  for (const name of Object.keys(GENERATORS)) {
    const content = emitted(name, 'notification-mailer-mongo', { database: 'mongodb', broker: 'rabbitmq' });
    assert.ok(!content.includes(GENERATORS[name].helper), `${name}: no debería emitirlo`);
  }
});

test('sin una suscripción que escriba una raíz versionada, ningún arnés lo emite', () => {
  for (const name of Object.keys(GENERATORS)) {
    const content = emitted(name, 'product-catalog', { database: 'postgresql' });
    assert.ok(!content.includes(GENERATORS[name].helper), `${name}: no debería emitirlo`);
  }
});
