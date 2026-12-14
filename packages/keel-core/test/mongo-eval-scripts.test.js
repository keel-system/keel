// G163 y G164 (sondas profile-directory-mongo y stock-reservation-mongo, 2026-12-14): los scripts que el arnés de los
// cuatro generadores pasa a su `mongoEval` tienen que ser UNA expresión sin envolver, porque `mongoEval` ya los envuelve en
// PRINT_WRAPPER (`print((function () { return (<script>); })());`). Uno traía su propio print y otro dos sentencias con `;`:
// los dos salían como mongosh inválido o sin la cuenta en la última línea, y los cuatro agentes los corrigieron a mano. Su red
// en vivo (mongo-check) los ejecutaba en crudo, sin el envoltorio. Aquí, sin Mongo: cada script, envuelto como lo envuelve el
// arnés y con sus marcadores rellenos, tiene que PARSEAR como JavaScript (mongosh lee JavaScript) y no llevar print propio.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRINT_WRAPPER,
  printed,
  fill,
  setStateScript,
  ageClockScript,
  ageDeadlineScript,
  ageDeletionScript,
  fireTimerScript,
  timerTickPendingScript,
  holdClockScript,
  missingClockCountScript,
  outboxPendingScript,
  outboxPendingOfTypeScript,
  abandonOutboxScript,
  clearAbandonedScript,
  expireIdempotencyKeyScript
} from '../src/lib/gen/mongo-probes.js';
import { SET_FIELD_TEXT_VALUE, setFieldScript } from '../src/lib/gen/set-field.js';

const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const filled = (text) => text.replace(/\{id\}/g, ID).replace(/\{ms\}/g, '1000').replace(/\{key\}/g, 'k-1');

// Los scripts que los arneses pasan a mongoEval, con su forma de componerse.
const SCRIPTS = {
  setState: fill(setStateScript({ collection: 'jobs', stateField: 'status', state: 'RUNNING', clockField: 'running_since', clock: 'new Date(0)' }), ID),
  ageClock: fill(ageClockScript({ collection: 'reservations', clockField: 'awaiting_since' }), ID),
  ageDeadline: ageDeadlineScript({ collection: 'reservations', sinceField: 'held_since', kind: 'deadline:Reservation.expired' }),
  ageDeletion: ageDeletionScript({ collection: 'contact_cards' }),
  fireTimer: fireTimerScript('schedule:tick'),
  timerTickPending: timerTickPendingScript('schedule:tick'),
  holdClock: fill(holdClockScript({ collection: 'reservations', clockField: 'awaiting_since' }), ID),
  missingClockCount: missingClockCountScript({ collection: 'jobs', stateField: 'status', state: 'RUNNING', clockField: 'running_since' }),
  outboxPending: fill(outboxPendingScript(), 'orders'),
  outboxPendingOfType: fill(outboxPendingOfTypeScript(), 'OrderPlaced'),
  abandonOutbox: fill(abandonOutboxScript(40), 'OrderPlaced'),
  clearAbandoned: clearAbandonedScript(40),
  expireIdempotencyKey: expireIdempotencyKeyScript(),
  // G166: el valor de un texto, en base64 como lo compone el arnés.
  setField: setFieldScript({ collection: 'documents' }, 'title').replace('{value}', `${SET_FIELD_TEXT_VALUE.prefix}SG9sYQ==${SET_FIELD_TEXT_VALUE.suffix}`)
};

for (const [name, script] of Object.entries(SCRIPTS)) {
  test(`${name}: una expresión sin envolver, que parsea dentro del envoltorio de mongoEval`, () => {
    assert.ok(!script.includes(PRINT_WRAPPER.prefix), `${name} lleva su propio print: mongoEval lo envolvería dos veces`);
    // mongosh define UUID, db y print: aquí solo se parsea, no se ejecuta.
    assert.doesNotThrow(() => new Function('db', 'UUID', 'print', printed(filled(script))), `${name} no es JavaScript válido envuelto`);
  });
}
