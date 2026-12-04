// Las palancas de la base y del relay de correo en el arnés de flujos (G31, corrida notifications-dotnet, 2026-12-03), y su
// paridad en los cuatro generadores: keel-spring las tenía (stopDatabase, stopMailRelay) y los otros tres no, así que el
// agente paraba los contenedores a mano. La forma de lo emitido; que paren y levanten de verdad lo mide harness-check
// (FL-PROBE-001-G de keel-go y keel-dotnet, FL-PROBE-001-D de keel-nest, con `--sabotage=db-lever`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const plan = (name, planner = planService) => planner({ ...loadService(path.join(FIXTURES_DIR, name)), workspace: FIXTURES_DIR }).files;
const fileOf = (files, suffix) => {
  const found = files.find((file) => file.path.endsWith(suffix));
  assert.ok(found, `no se emitió ${suffix}`);
  return found.content;
};
const LEVERS = fileOf.bind(null);

test('con base y correo, el arnés trae StopDatabase y StopMailRelay, y prepare restaura antes de arrancar el servidor', () => {
  const files = plan('notification-mailer');
  const levers = LEVERS(files, 'tests/integration/infra_levers_test.go');
  for (const lever of ['StopDatabase', 'StartDatabase', 'StopMailRelay', 'StartMailRelay']) {
    assert.match(levers, new RegExp(`func \\(s \\*Scenario\\) ${lever}\\(\\) \\{`), lever);
  }
  assert.match(levers, /databaseContainer = "notification-mailer-db"/);
  assert.match(levers, /mailRelayContainer = "notification-mailer-mailpit"/);
  assert.match(levers, /db\(ctx, "SELECT 1"\)/);
  const flow = fileOf(files, 'tests/integration/flow_test.go');
  const restore = flow.indexOf('restoreInfrastructure(f.t.Context())');
  assert.ok(restore > 0 && restore < flow.indexOf('server.ensureStarted(f.t.Context())'), 'la restauración va antes de arrancar el servidor');
});

test('sobre documentos el sondeo espera al primario; sin correo no hay palanca del relay ni import de net/http', () => {
  assert.match(LEVERS(plan('notification-mailer-mongo'), 'tests/integration/infra_levers_test.go'), /mongoEval\(ctx, "db\.hello\(\)\.isWritablePrimary"\)/);
  const levers = LEVERS(plan('job-dispatch'), 'tests/integration/infra_levers_test.go');
  assert.match(levers, /func \(s \*Scenario\) StopDatabase\(\)/);
  assert.doesNotMatch(levers, /StopMailRelay|mailAnswers|"net\/http"/);
});

test('paridad: los cuatro generadores dan las dos palancas con el mismo contenedor', () => {
  const name = 'notification-mailer';
  const all = (files) => files.map((file) => file.content).join('\n');
  const spring = all(plan(name, planSpring));
  const nest = all(plan(name, planNest));
  const dotnet = all(plan(name, planDotnet));
  const go = all(plan(name));
  for (const [generator, text, names] of [
    ['keel-spring', spring, ['stopDatabase()', 'startDatabase()', 'stopMailRelay()', 'startMailRelay()']],
    ['keel-nest', nest, ['stopDatabase()', 'startDatabase()', 'stopMailRelay()', 'startMailRelay()']],
    ['keel-dotnet', dotnet, ['StopDatabase()', 'StartDatabase()', 'StopMailRelay()', 'StartMailRelay()']],
    ['keel-go', go, ['StopDatabase()', 'StartDatabase()', 'StopMailRelay()', 'StartMailRelay()']]
  ]) {
    for (const lever of names) assert.ok(text.includes(lever), `${generator} no emite ${lever}`);
    assert.ok(text.includes('notification-mailer-db') && text.includes('notification-mailer-mailpit'), `${generator}: otro contenedor`);
  }
});
