// G53 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md: el DISPARO MANUAL de un barrido (src/lib/gen/timer-plan.js, `manualTriggers`,
// y la sentencia `trigger` de timer-store.js). Lo que emite cada generador lo compara keel-go/test/manual-trigger-parity.test.js;
// la sentencia la ejecuta `npm run timer-sql-check` (sabotaje `trigger-steals-lease`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { STACK_DEFAULTS } from '../src/lib/gen/infra-catalog.js';
import { PROBE } from './helpers/probe-projection.js';
import { KEEL_TIMER_DOCUMENT, TIMER_ENGINES, scheduleKind, timerStatements } from '../src/lib/gen/timer-store.js';
import { manualTriggerNote, manualTriggerOf, manualTriggers } from '../src/lib/gen/timer-plan.js';
import { MANUAL_TRIGGER_DESIGNS } from './helpers/manual-trigger-designs.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/designs');

function model(from, mutate = () => {}, database = null) {
  const { manifest, layers } = loadService(path.join(FIXTURES, from));
  const copy = structuredClone(layers);
  mutate(copy);
  const document = copy.persistence?.default?.model === 'document';
  const stack = { ...STACK_DEFAULTS, database: database ?? (document ? 'mongodb' : 'postgresql') };
  return { ...buildModel({ manifest, layers: copy, stack, projection: PROBE }), stack };
}

test('el barrido con endpoint sobre el cronómetro es un disparo manual, en las dos ramas', () => {
  for (const design of MANUAL_TRIGGER_DESIGNS) {
    const m = model(design.from, design.mutate);
    assert.deepEqual(manualTriggers(m), [{ operation: 'dispatchJobs', kind: scheduleKind('dispatchJobs'), status: 204 }], design.name);
    assert.match(manualTriggerNote(m, 'dispatchJobs'), /no la despacha; adelanta su tick en el cronómetro y responde 204 en el acto/);
  }
});

test('sin endpoint, o devolviendo algo, el barrido no tiene disparo manual', () => {
  // La fixture tal cual: el barrido no se expone.
  assert.deepEqual(manualTriggers(model('job-dispatch')), []);
  assert.equal(manualTriggerNote(model('job-dispatch'), 'dispatchJobs'), null);
  // Con salida se despacha como siempre: quien llama espera lo que devuelve.
  const withOutput = model('job-dispatch', (layers) => {
    MANUAL_TRIGGER_DESIGNS[0].mutate(layers);
    layers['use-cases'].operations.dispatchJobs.output = { fields: { dispatched: { type: 'integer', required: true } } };
    layers.api.endpoints.dispatchJobs.successStatus = 200;
  });
  assert.equal(manualTriggerOf(withOutput, 'dispatchJobs'), null);
});

test('la sentencia del disparo no toca una fila arrendada ni aparcada, en cada motor', () => {
  for (const engine of TIMER_ENGINES) {
    const { trigger } = timerStatements(engine);
    assert.match(trigger, /^UPDATE keel_timer SET due_at = \S+ WHERE kind = :kind AND parked_at IS NULL AND due_at > /, engine);
    assert.match(trigger, /AND \(claimed_until IS NULL OR claimed_until < [^)]+\)?\)$/, engine);
  }
  const filter = KEEL_TIMER_DOCUMENT.triggerFilter(scheduleKind('dispatchJobs'));
  assert.equal(filter.parked_at, null);
  assert.deepEqual(filter.$expr.$and[1], { $or: [{ $eq: ['$claimed_until', null] }, { $lt: ['$claimed_until', '$$NOW'] }] });
  assert.deepEqual(KEEL_TIMER_DOCUMENT.triggerUpdate, [{ $set: { due_at: '$$NOW' } }]);
});
