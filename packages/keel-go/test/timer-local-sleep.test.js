// En `local` el sondeador del cronómetro duerme como mucho 1 s (TIMER_PARAMETERS.maxSleepMs.local): el arnés mueve
// temporizadores por SQL a sus espaldas (fireTimer, ageForDeadline) y con 30 s cada escenario de barrido esperaba hasta
// medio minuto tras adelantarlo (control de mailer-guard-mongo, 2026-12-10). Lo mismo en los cuatro; fuera de local, 30 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { TIMER_PARAMETERS } from '@keel-system/keel-core/gen/timer-store';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };
const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));

test('el valor de local es 1 s y el de fuera, 30 s', () => {
  assert.equal(TIMER_PARAMETERS.maxSleepMs.local, 1000);
  assert.equal(TIMER_PARAMETERS.maxSleepMs.default, 30000);
});

for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: el timer.yaml de local duerme 1 s y el de develop 30 s`, () => {
    const files = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const sleepIn = (profile) => {
      const file = files.find((entry) => entry.path.endsWith(`parameters/${profile}/timer.yaml`));
      assert.ok(file, `sin parameters/${profile}/timer.yaml`);
      return /max-sleep-ms: (.*)/.exec(String(file.content))[1].trim();
    };
    assert.equal(sleepIn('local'), '1000');
    assert.match(sleepIn('develop'), /30000/);
  });
}
