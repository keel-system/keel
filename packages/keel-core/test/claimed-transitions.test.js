// G68 (corrida job-dispatch-cycles del 2026-12-08): la transición que aplica un reclamo de cola no la ejecuta ningún
// método semántico. Aquí lo neutral: qué transiciones marca el modelo, sobre las fixtures que tienen reclamo de cola.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { claimedLifecycleLine, claimedTransition, claimedTransitionNote, stateClaimsOf } from '../src/lib/gen/claimed-transitions.js';
import { STACK_DEFAULTS, defaultDatabaseFor } from '../src/lib/gen/infra-catalog.js';
import { PROBE } from './helpers/probe-projection.js';

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');
const modelOf = (name) => {
  const { manifest, layers } = loadService(path.join(fixtures, name));
  const stack = { ...STACK_DEFAULTS, database: defaultDatabaseFor(layers.persistence?.default?.model) };
  return buildModel({ manifest, layers, stack, projection: PROBE });
};
const entity = (model, name) => model.entities.find((candidate) => candidate.name === name);
const operation = (model, name) => model.services.flatMap((service) => service.operations).find((candidate) => candidate.name === name);

test('el reclamo de cola de dispatchJobs aplica queued → running, y el rescate no transiciona nada', () => {
  const model = modelOf('job-dispatch-cycles');
  const job = entity(model, 'Job').lifecycle;
  assert.deepEqual(job.claimedBy, { 'QUEUED|RUNNING': [{ operation: 'dispatchJobs', method: 'claimForDispatchJobsRunning' }] });
  // dispatchJobs sale de executedBy de la transición que reclama, y sigue en la del rescate (running → abandoned).
  assert.deepEqual(job.executedBy['QUEUED|RUNNING'], []);
  assert.deepEqual(job.executedBy['RUNNING|ABANDONED'], ['dispatchJobs']);
  assert.deepEqual(job.executedBy['RUNNING|DONE'], ['completeJob']);
  const dispatch = operation(model, 'dispatchJobs');
  assert.equal(stateClaimsOf(dispatch).length, 1);
  const [queue, rescue] = dispatch.transitions;
  assert.equal(claimedTransition(dispatch, queue)?.method, 'claimForDispatchJobsRunning');
  assert.equal(claimedTransition(dispatch, rescue), null, 'el rescate arrienda: la transición es del dominio');
  assert.match(claimedTransitionNote(claimedTransition(dispatch, queue), queue), /La aplica el RECLAMO claimForDispatchJobsRunning .*ya está en running/);
});

test('la línea de la entidad sale solo si ninguna otra operación ejecuta la transición', () => {
  const lifecycle = { claimedBy: { 'QUEUED|RUNNING': [{ operation: 'dispatchJobs', method: 'claimForDispatchJobsRunning' }] }, executedBy: { 'QUEUED|RUNNING': [] } };
  assert.match(claimedLifecycleLine(lifecycle, 'QUEUED', 'RUNNING'), /^QUEUED → RUNNING: la aplica el reclamo claimForDispatchJobsRunning \(dispatchJobs\).*No lleva método semántico/);
  assert.equal(claimedLifecycleLine(lifecycle, 'RUNNING', 'DONE'), null, 'sin reclamo, el TODO de siempre');
  const shared = { ...lifecycle, executedBy: { 'QUEUED|RUNNING': ['startNow'] } };
  assert.equal(claimedLifecycleLine(shared, 'QUEUED', 'RUNNING'), null, 'otra operación la ejecuta: su TODO sigue saliendo');
});

test('en las demás fixtures con reclamo de cola, cada transición reclamada sale de executedBy de su barrido', () => {
  const seen = [];
  for (const name of ['job-dispatch', 'job-dispatch-mongo', 'notification-mailer', 'notification-mailer-mongo', 'payout-runs']) {
    const model = modelOf(name);
    for (const op of model.services.flatMap((service) => service.operations)) {
      for (const claim of stateClaimsOf(op)) {
        const lifecycle = entity(model, claim.entity).lifecycle;
        for (const state of claim.from) {
          const key = `${state.toUpperCase()}|${claim.to.toUpperCase()}`;
          assert.ok(lifecycle.claimedBy[key]?.some((entry) => entry.method === claim.method), `${name}: ${key} sin claimedBy`);
          assert.ok(!(lifecycle.executedBy[key] ?? []).includes(op.name), `${name}: ${op.name} sigue ejecutando ${key}`);
          seen.push(`${name}:${key}`);
        }
      }
    }
  }
  assert.ok(seen.length >= 5, seen.join(', '));
});

// G93: el reclamo de GUARDA del correo también aplica su transición (queued → sending), y no lleva método semántico.
test('el reclamo de guarda de sendAcceptedNotification aplica queued → sending (G93)', () => {
  for (const name of ['notification-mailer', 'notification-mailer-mongo']) {
    const model = modelOf(name);
    const send = operation(model, 'sendAcceptedNotification');
    assert.ok(send.guardClaim, `${name}: sin reclamo de guarda`);
    const lifecycle = entity(model, send.guardClaim.entity).lifecycle;
    assert.deepEqual(lifecycle.claimedBy['QUEUED|SENDING'], [{ operation: 'sendAcceptedNotification', method: send.guardClaim.method }], name);
    assert.ok(!(lifecycle.executedBy['QUEUED|SENDING'] ?? []).includes('sendAcceptedNotification'), name);
    const guard = send.transitions.find((t) => t.to === 'sending');
    assert.equal(claimedTransition(send, guard)?.method, send.guardClaim.method, name);
    assert.match(claimedLifecycleLine(lifecycle, 'QUEUED', 'SENDING'), /No lleva método semántico/, name);
    // Los desenlaces (sending → sent|failed) siguen siendo del dominio.
    for (const outcome of send.transitions.filter((t) => t.from?.includes('sending'))) assert.equal(claimedTransition(send, outcome), null, `${name}: ${outcome.to}`);
  }
});
