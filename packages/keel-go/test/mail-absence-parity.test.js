// assertNoMailTo con cronómetro adelanta los barridos y espera la ventana corta, en los cuatro arneses
// (keel-core/gen/mail-absence.js). Medido en el control final de mailer-guard-mongo (2026-12-10): con el techo de 75 s,
// cada afirmación de ausencia dormía más que el escenario entero, también tras un 409 que no crea ningún envío.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Dónde vive assertNoMailTo en cada arnés y cómo se llama ahí adelantar un recurrente.
const HARNESS = {
  'keel-go': { plan: planGo, file: /tests\/integration\/mail_test\.go$/, fire: 's.FireTimer("schedule:queueAcceptedNotifications")' },
  'keel-dotnet': { plan: planDotnet, file: /Support\/Mail\.cs$/, fire: 'FireTimer("schedule:queueAcceptedNotifications");' },
  'keel-nest': { plan: planNest, file: /support\/flow\.ts$/, fire: "await fireTimer('schedule:queueAcceptedNotifications');" },
  'keel-spring': { plan: planSpring, file: /AbstractFlowIT\.java$/, fire: 'fireTimer("schedule:queueAcceptedNotifications");' }
};

for (const [generator, { plan, file, fire }] of Object.entries(HARNESS)) {
  for (const [design, database] of [['notification-mailer-mongo', 'mongodb'], ['notification-mailer', 'postgresql']]) {
    test(`${generator} (${database}): assertNoMailTo adelanta el barrido antes de mirar el buzón`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design));
      const files = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database } }).files;
      const source = String(files.find((entry) => file.test(entry.path))?.content ?? '');
      const at = source.search(/(func \(s \*Scenario\) |static async Task |export async function |static void )AssertNoMailTo|assertNoMailTo\(/i);
      assert.ok(at >= 0, 'sin assertNoMailTo');
      const body = source.slice(at, at + 900);
      assert.ok(body.includes(fire), `assertNoMailTo no adelanta el barrido:\n${body}`);
    });
  }
}

// Y la espera de la LLEGADA (awaitMailTo) adelanta los mismos barridos mientras espera, en vez de aguardar al cron:
// FL-NTF-001-B tardaba 47 s en keel-dotnet (control de mailer-guard-mongo, 2026-12-10). En keel-nest lo hace mail.ts por el
// gancho que flow.ts registra; en keel-dotnet, los envoltorios de FlowTest pasan AdvanceSweeps.
const ARRIVAL = {
  'keel-go': { file: /tests\/integration\/mail_test\.go$/, start: 'func (s *Scenario) AwaitMailTo', fire: 's.FireTimer("schedule:queueAcceptedNotifications")' },
  'keel-dotnet': { file: /Support\/Mail\.cs$/, start: 'private static void AdvanceSweeps()', fire: 'FireTimer("schedule:queueAcceptedNotifications");' },
  'keel-nest': { file: /support\/flow\.ts$/, start: 'advanceSweepsWith(async () => {', fire: "await fireTimer('schedule:queueAcceptedNotifications');" },
  'keel-spring': { file: /AbstractFlowIT\.java$/, start: 'protected static List<String> awaitMailTo(', fire: 'fireTimer("schedule:queueAcceptedNotifications");' }
};
for (const [generator, { file, start, fire }] of Object.entries(ARRIVAL)) {
  test(`${generator}: awaitMailTo adelanta el barrido mientras espera el correo`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
    const files = HARNESS[generator].plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const source = String(files.find((entry) => file.test(entry.path))?.content ?? '');
    const at = source.indexOf(start);
    assert.ok(at >= 0, `sin ${start}`);
    assert.ok(source.slice(at, at + 900).includes(fire), `no adelanta el barrido:
${source.slice(at, at + 900)}`);
  });
}
