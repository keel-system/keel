// G44 (corrida de control notifications-nest, 2026-12-05): el sondeador del cronómetro aseguraba sus recurrentes UNA vez
// al arrancar. Si esa escritura fallaba (venció la primera conexión del pool), lo registraba y seguía: el recurrente no
// existía y ningún barrido corría en esa réplica. Ahora lo reintenta en cada pasada hasta asegurarlo, como keel-go.
//
// Se EJECUTA el TimerPoller emitido con un almacén falso cuya primera `ensureRecurring` falla.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planFixture, transpileTree } from './helpers/emitted.js';

const NEST_STUB = `
export const Inject = () => () => {};
export const Injectable = () => () => {};
export const Global = () => () => {};
export const Module = () => () => {};
export class Logger {
  log() {}
  warn() {}
  error() {}
}
`;

const CRON_STUB = `
export class CronTime {
  getNextDateFrom() {
    return { toJSDate: () => new Date(Date.now() + 86_400_000) };
  }
}
`;

test('G44: el sondeador reintenta asegurar sus recurrentes hasta conseguirlo', async () => {
  const nest = planFixture('notification-mailer');
  const pollerFile = nest.files.find((file) => file.path.endsWith('/timer-poller.ts'));
  assert.ok(pollerFile, 'notification-mailer no emite el sondeador del cronómetro');
  const tree = transpileTree(nest.files, { stubs: { '@nestjs/common': NEST_STUB, cron: CRON_STUB } });
  const { TimerPoller } = await tree.load(pollerFile.path);

  const kind = 'purge:keel_timer';
  let attempts = 0;
  const ensured = [];
  const store = {
    dbNow: async () => new Date(),
    ensureRecurring: async (recurringKind) => {
      attempts += 1;
      if (attempts === 1) throw new Error('timeout exceeded when trying to connect');
      ensured.push(recurringKind);
    },
    claim: async () => [],
    reschedule: async () => true,
    nextDueMs: async () => null,
    lagMs: async () => 0,
    parkedCount: async () => 0
  };
  // El sueño máximo corto: el reintento llega en la pasada siguiente.
  const settings = { enabled: true, maxSleepMs: 5, batchSize: 10, leaseMs: 60_000, maxAttempts: 3, retryDelayMs: 0, drainBudgetMs: 1_000, retentionDays: 7, purgeCron: '0 30 5 * * *' };
  const poller = new TimerPoller(store, [], [{ kind, spec: '0 30 5 * * *', tick: async () => {} }], settings, { inTransaction: (work) => work() }, { subscribe: () => () => {} });
  poller.onApplicationBootstrap();
  const deadline = Date.now() + 5_000;
  while (ensured.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  await poller.beforeApplicationShutdown();
  assert.deepEqual(ensured, [kind], `tras fallar la primera vez, el recurrente no se aseguró (${attempts} intento(s))`);

  // Y una vez asegurado no se vuelve a escribir en cada pasada.
  const after = attempts;
  assert.equal(after, 2, `se aseguró ${after} veces: debía ser una tras el fallo`);
});
