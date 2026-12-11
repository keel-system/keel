// G136 (comparación de agentes, 2026-12-11): el helper que vuelve a despachar ante el conflicto de versión lo emite build en
// los cuatro generadores. Aquí, la referencia ejecutable contra sus casos, y la nota que lo nombra en vez del bucle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RACE_REDISPATCH_ATTEMPTS, REDISPATCH_CASES, REDISPATCH_SABOTAGES, claimedConflictLine, raceNoteLines, redispatchOnConflict } from '../src/lib/gen/race-notes.js';

/** Ejecuta un caso contra un helper con la firma de la referencia; devuelve cuántos despachos y cómo acabó. */
export function runCase(helper, { script }) {
  let calls = 0;
  const dispatch = () => {
    const step = script[calls++];
    if (step !== 'ok') throw Object.assign(new Error(step), { kind: step });
    return 'applied';
  };
  try {
    return { calls, ...{ outcome: helper(dispatch, (error) => error.kind === 'conflict') }, calls };
  } catch (error) {
    return { calls, outcome: error.kind };
  }
}

test('la referencia cumple los casos RD-*: tres despachos en total, y solo ante el conflicto', () => {
  assert.equal(RACE_REDISPATCH_ATTEMPTS, 3);
  for (const entry of REDISPATCH_CASES) {
    const result = runCase(redispatchOnConflict, entry);
    assert.deepEqual({ calls: result.calls, outcome: result.outcome }, { calls: entry.calls, outcome: entry.outcome }, entry.id);
  }
});

test('cada sabotaje cae en exactamente sus casos', () => {
  const broken = {
    'rd-no-redispatch': (dispatch) => dispatch(),
    'rd-any-error': (dispatch) => redispatchOnConflict(dispatch, () => true)
  };
  for (const sabotage of REDISPATCH_SABOTAGES) {
    const fell = REDISPATCH_CASES.filter((entry) => {
      const result = runCase(broken[sabotage.id], entry);
      return result.calls !== entry.calls || result.outcome !== entry.outcome;
    }).map((entry) => entry.id);
    assert.deepEqual(fell, sabotage.falls, sabotage.id);
  }
});

test('con el helper, la nota lo nombra y prohíbe el bucle propio; sin él, no cambia', () => {
  const lines = raceNoteLines({ races: ['otra'], invalid: 'I', conflict: 'C', helper: 'Redispatch.run(...)' });
  assert.match(lines[1], /Vuelve a DESPACHAR en el acto con Redispatch\.run\(\.\.\.\), que relee y lo intenta hasta 3 veces en total; no escribas tu propio bucle/);
  assert.match(raceNoteLines({ races: ['otra'], invalid: 'I', conflict: 'C' })[1], /Vuelve a DESPACHAR en el acto, releyendo, hasta 3 veces: si el otro camino/);
  assert.match(claimedConflictLine({ conflict: 'C', helper: 'H()' }), /con H\(\), que relee .* no escribas tu propio bucle; solo si se agotan/);
});
