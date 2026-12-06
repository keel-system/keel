// El plazo de 2.26 sobre una HIJA del agregado (G46, inc. 7a del plan de robustez): lo neutral que comparten los cuatro
// generadores. La referencia del armado se ejecuta contra sus casos; la frontera, contra un modelo mínimo.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHILD_ARMING_CASES,
  childDeadlineArming,
  childDeadlineFrontierErrors,
  childDeadlineMessage,
  deadlineOwner,
  rootByChildFinder
} from '../src/lib/gen/deadlines.js';

for (const testCase of CHILD_ARMING_CASES) {
  test(`${testCase.id}: ${testCase.what}`, () => {
    const armed = childDeadlineArming({
      previous: new Map(testCase.previous),
      saved: testCase.saved.map(([id, state]) => ({ id, state })),
      state: 'pending'
    });
    assert.deepEqual(armed, testCase.arms);
  });
}

const deadline = { stateName: 'pending', state: 'pending', by: 'expireBooking' };
const room = {
  name: 'Room',
  isAggregateRoot: true,
  relations: [{ name: 'bookings', entity: 'Booking', internal: true, cardinality: 'one-to-many' }]
};
const booking = { name: 'Booking', isAggregateRoot: false, rootEntity: 'Room', relations: [], lifecycle: { deadlines: [deadline] } };
const model = { entities: [room, booking], services: [] };
const layersWith = (fields) => ({ 'use-cases': { operations: { expireBooking: { input: { fields } } } } });
const uuid = { type: 'uuid', required: true };

test('la hija directa: su raíz, la relación, el mensaje y el método del puerto', () => {
  const owner = deadlineOwner(model, booking);
  assert.equal(owner.root, room);
  assert.equal(owner.relation.name, 'bookings');
  assert.deepEqual(childDeadlineMessage(owner), { rootField: 'roomId', childField: 'bookingId' });
  assert.equal(rootByChildFinder(owner), 'findByBookingId');
  assert.deepEqual(deadlineOwner(model, room), { root: room, child: null, relation: null });
});

test('la frontera: el mensaje de by son exactamente los dos ids, uuid', () => {
  assert.deepEqual(childDeadlineFrontierErrors(model, layersWith({ roomId: uuid, bookingId: uuid }), 'keel-x'), []);
  for (const fields of [{ bookingId: uuid }, { roomId: uuid, bookingId: uuid, reason: { type: 'string' } }, { roomId: uuid, bookingId: { type: 'string' } }]) {
    const [error] = childDeadlineFrontierErrors(model, layersWith(fields), 'keel-x');
    assert.match(error, /exactamente roomId y bookingId, los dos uuid/);
  }
});

test('la frontera: un nieto no se genera', () => {
  const seat = { name: 'Seat', isAggregateRoot: false, rootEntity: 'Room', relations: [], lifecycle: { deadlines: [deadline] } };
  const grandchild = { entities: [room, { ...booking, lifecycle: null, relations: [{ entity: 'Seat', internal: true, cardinality: 'one-to-many' }] }, seat], services: [] };
  const [error] = childDeadlineFrontierErrors(grandchild, layersWith({ roomId: uuid, seatId: uuid }), 'keel-x');
  assert.match(error, /hija DIRECTA de la raíz/);
});
