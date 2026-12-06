// G50 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md: cuándo una llamada saliente lleva su DESENLACE y qué dice la nota del
// handler (src/lib/gen/call-outcome.js). Lo que emite cada generador lo compara keel-go/test/call-outcome-parity.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { CALL_OUTCOMES, callOutcomeNote, reportsOutcome, usesCallOutcome } from '../src/lib/gen/call-outcome.js';

const act = (action, extra = {}) => ({ dependency: 'calendar', activation: { name: 'pushEvent', http: true, onFailure: { action, ...extra } } });
const degrade = act('degrade', { degradedTo: 'La reserva queda outdated; con un 4xx, rejected.' });

test('los tres desenlaces, en su orden', () => {
  assert.deepEqual([...CALL_OUTCOMES], ['applied', 'unavailable', 'rejected']);
});

test('reportsOutcome: solo con todas las activaciones degradadas y ningún need', () => {
  assert.equal(reportsOutcome({ activations: [degrade] }), true);
  assert.equal(reportsOutcome({ activations: [degrade, degrade] }), true);
  // Con otra política por la misma llamada sigue siendo un conflicto del diseño.
  assert.equal(reportsOutcome({ activations: [degrade, act('ignore')] }), false);
  assert.equal(reportsOutcome({ activations: [act('fail', { error: 'X' })] }), false);
  // Un need tiene su propia política (onUnavailable).
  assert.equal(reportsOutcome({ activations: [degrade], needs: [{ need: { onUnavailable: { action: 'degrade' } } }] }), false);
  assert.equal(reportsOutcome({ activations: [] }), false);
  assert.equal(reportsOutcome(undefined), false);
});

test('usesCallOutcome: alguna llamada de algún cliente', () => {
  assert.equal(usesCallOutcome({ httpClients: [{ calls: [{ activations: [act('ignore')] }, { activations: [degrade] }] }] }), true);
  assert.equal(usesCallOutcome({ httpClients: [{ calls: [{ activations: [act('ignore')] }] }] }), false);
  assert.equal(usesCallOutcome({}), false);
});

test('callOutcomeNote: los tres desenlaces en el lenguaje del generador y lo que pide el diseño', () => {
  const note = callOutcomeNote({ dependencyActivations: [degrade] }, (outcome) => `Outcome.${outcome}`);
  assert.match(note, /^calendar\.pushEvent devuelve su desenlace: Outcome\.applied .*Outcome\.unavailable .*Outcome\.rejected /);
  assert.ok(note.endsWith('La reserva queda outdated; con un 4xx, rejected.'));
  // Sin degradar, o sin salir por HTTP, no hay nota.
  assert.equal(callOutcomeNote({ dependencyActivations: [act('ignore')] }, String), null);
  assert.equal(callOutcomeNote({ dependencyActivations: [{ ...degrade, activation: { ...degrade.activation, http: false } }] }, String), null);
  assert.equal(callOutcomeNote({}, String), null);
});
