// G44 (corrida de control notifications-nest, 2026-12-05, PLAN-ROBUSTEZ-GENERADORES.md inc. 6b): el sondeador del
// cronómetro aseguraba sus recurrentes UNA vez al arrancar en keel-spring, keel-nest y keel-dotnet. Si esa escritura
// fallaba, el recurrente no existía y ningún barrido corría en esa réplica (en la corrida, 10 escenarios en rojo); el log
// de keel-spring decía «lo reintenta en la siguiente pasada» y no lo hacía. keel-go ya lo reintentaba.
//
// Aquí, sin red: los cuatro sondeadores emitidos reintentan asegurar sus recurrentes DENTRO del bucle de pasadas, hasta
// conseguirlo. Lo EJECUTA en keel-nest `test/timer-ensure-retry.test.js` (con un almacén que falla la primera vez).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: el sondeador emitido y la forma del bucle. El flag se declara FUERA del bucle y se consulta como lo
// primero de cada pasada; la llamada que asegura va antes de marcarlo.
const GENERATORS = {
  'keel-go': {
    plan: planGo,
    poller: /internal\/infrastructure\/timer\/poller\.go$/,
    loop: /ensured := false\s+for ctx\.Err\(\) == nil \{[\s\S]*?if !ensured \{\s+if err := p\.EnsureRecurring\(pass\); err != nil \{[\s\S]*?\} else \{\s+ensured = true/
  },
  'keel-dotnet': {
    plan: planDotnet,
    poller: /TimerPoller\.cs$/,
    loop: /var ensured = false;\s+while \(!stoppingToken\.IsCancellationRequested\)\s+\{\s+if \(!ensured\)\s+\{\s+try\s+\{\s+await EnsureRecurring\(stoppingToken\);\s+ensured = true;/
  },
  'keel-nest': {
    plan: planNest,
    poller: /\/timer-poller\.ts$/,
    loop: /let ensured = false;\s+while \(this\.running\) \{\s+if \(!ensured\) \{\s+try \{\s+await this\.ensureRecurring\(\);\s+ensured = true;/
  },
  'keel-spring': {
    plan: planSpring,
    poller: /\/TimerPoller\.java$/,
    loop: /boolean ensured = false;\s+while \(running\) \{\s+if \(!ensured\) \{\s+try \{\s+ensureRecurring\(\);\s+ensured = true;/
  }
};

const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));

for (const [name, { plan, poller, loop }] of Object.entries(GENERATORS)) {
  test(`${name}: el sondeador reintenta asegurar sus recurrentes en cada pasada hasta conseguirlo (G44)`, () => {
    const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
    const file = files.find((candidate) => poller.test(candidate.path));
    assert.ok(file, `${name} no emite el sondeador del cronómetro para notification-mailer`);
    assert.match(file.content, loop, `${name}: el sondeador asegura sus recurrentes fuera del bucle (una sola vez)`);
    // Y el log no promete un reintento que no hace: ninguno dice que lo reintenta otra réplica.
    assert.doesNotMatch(file.content, /lo reintenta la réplica siguiente/);
  });
}
