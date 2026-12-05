// `designEnumValue` (gen/enum-values.js): el valor de un enum del diseño resuelto en un solo sitio, desde el literal o
// desde la constante guardada. Es lo que lee `valueLiteral` de las cuatro proyecciones (PLAN-ROBUSTEZ-GENERADORES.md, inc. 4).

import test from 'node:test';
import assert from 'node:assert/strict';
import { designEnumValue, storedWhenValue } from '../src/lib/gen/index.js';

const model = { enums: [{ name: 'Status', values: [{ literal: 'in-review', constant: 'IN_REVIEW' }, { literal: 'active', constant: 'ACTIVE' }] }] };

test('designEnumValue: el literal y la constante dan el mismo valor', () => {
  assert.deepEqual(designEnumValue(model, 'Status', 'in-review'), { literal: 'in-review', constant: 'IN_REVIEW' });
  assert.deepEqual(designEnumValue(model, 'Status', 'IN_REVIEW'), { literal: 'in-review', constant: 'IN_REVIEW' });
});

test('designEnumValue: un valor que el enum no declara sale con la constante que le daría el modelo', () => {
  assert.deepEqual(designEnumValue(model, 'Status', 'gone-away'), { literal: 'gone-away', constant: 'GONE_AWAY' });
  assert.deepEqual(designEnumValue(model, 'Other', 'x'), { literal: 'x', constant: 'X' });
});

test('storedWhenValue sigue devolviendo la constante, y el literal si el enum no lo declara', () => {
  const entity = { fields: [{ name: 'status', kind: 'enum', namedType: 'Status' }] };
  assert.equal(storedWhenValue(model, entity, { field: 'status', equals: 'in-review' }), 'IN_REVIEW');
  assert.equal(storedWhenValue(model, entity, { field: 'status', equals: 'nope' }), 'nope');
});
