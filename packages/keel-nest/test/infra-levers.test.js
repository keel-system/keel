// Las palancas de la base y del relay de correo en flow.ts (G31, corrida notifications-dotnet, 2026-12-03): las mismas que
// el AbstractFlowIT de keel-spring y el FlowTest de keel-dotnet. La forma de lo emitido; que paren y levanten de verdad lo
// mide harness-check (FL-PROBE-001-G, `--sabotage=db-lever`).

import test from 'node:test';
import assert from 'node:assert/strict';
import { planFixture } from './helpers/emitted.js';

const FLOW = 'test/integration/support/flow.ts';
const fileOf = (files, suffix) => {
  const found = files.find((file) => file.path.endsWith(suffix));
  assert.ok(found, `no se emitió ${suffix}`);
  return found.content;
};

test('con base y correo, flow.ts trae stopDatabase y stopMailRelay, y restaura antes de arrancar el servidor', async () => {
  const { files } = await planFixture('notification-mailer');
  const flow = fileOf(files, FLOW);
  for (const lever of ['stopDatabase', 'startDatabase', 'stopMailRelay', 'startMailRelay']) {
    assert.match(flow, new RegExp(`export async function ${lever}\\(\\): Promise<void>`), lever);
  }
  assert.match(flow, /DATABASE_CONTAINER = 'notification-mailer-db'/);
  assert.match(flow, /MAIL_RELAY_CONTAINER = 'notification-mailer-mailpit'/);
  assert.match(flow, /db\('SELECT 1'\)/);
  assert.match(flow, /import \{ mailAnswers \} from '\.\/mail\.js';/);
  const restore = flow.indexOf('await restoreInfrastructure();');
  assert.ok(restore > 0 && restore < flow.indexOf('app = await startServer();'), 'la restauración va antes de arrancar el servidor');
  // Pregunta en vez de recordar: Vitest puede aislar los módulos por archivo.
  assert.match(flow, /if \(!\(await databaseAccepts\(\)\)\) await startDatabase\(\);/);
  assert.match(flow, /if \(!\(await mailAnswers\(\)\)\) await startMailRelay\(\);/);
  const mail = fileOf(files, 'test/integration/support/mail.ts');
  assert.match(mail, /export async function mailAnswers\(\): Promise<boolean>/);
  assert.doesNotMatch(flow, /export \{[^}]*mailAnswers/, 'el sondeo no es un helper de los flujos');
});

test('sobre documentos el sondeo espera al primario; sin correo no hay palanca del relay', async () => {
  const { files } = await planFixture('notification-mailer-mongo');
  assert.match(fileOf(files, FLOW), /mongoEval\('db\.hello\(\)\.isWritablePrimary'\)/);
  const { files: withoutMail } = await planFixture('job-dispatch');
  const flow = fileOf(withoutMail, FLOW);
  assert.match(flow, /export async function stopDatabase\(\)/);
  assert.doesNotMatch(flow, /stopMailRelay|mailAnswers/);
});
