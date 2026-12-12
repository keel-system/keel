// G149 (barrido de regresión del 2026-12-12): la prueba emitida de la API mide una regla de entrada de cada tipo.
// Aquí: que el valor elegido INCUMPLE la regla y que el detalle es el de Bean Validation que escriben los cuatro.

import test from 'node:test';
import assert from 'node:assert/strict';
import { RULE_MESSAGES, breakingValue } from '../src/lib/gen/api-cases.js';

test('el valor elegido incumple la regla', () => {
  for (const regexp of ['^[A-Z]{3}-[0-9]{4}$', '^[0-9]{6}$', '^[a-z0-9]+(-[a-z0-9]+)*$', '^[A-Za-z0-9_-]+$', '.*#.*|[!~ ¿?]+']) {
    const value = breakingValue({}, { rule: 'pattern', regexp });
    if (value !== undefined) assert.ok(!new RegExp(`^(?:${regexp})$`, 'u').test(value), `${regexp} casa con ${value}`);
  }
  assert.equal(breakingValue({}, { rule: 'size', min: null, max: 8 }).length, 9);
  assert.equal(breakingValue({}, { rule: 'min', value: 1 }), 0);
  assert.equal(breakingValue({}, { rule: 'max', value: 1000000 }), 1000001);
  assert.equal(breakingValue({}, { rule: 'max', value: 10, decimal: true }), undefined, 'un decimal no: viaja con su forma del cable');
});

test('los mensajes son los de Bean Validation', () => {
  assert.equal(RULE_MESSAGES.size({ min: null, max: 8 }), 'size must be between 0 and 8');
  assert.equal(RULE_MESSAGES.pattern({ regexp: '^[0-9]{6}$' }), 'must match "^[0-9]{6}$"');
  assert.equal(RULE_MESSAGES.min({ value: 0 }), 'must be greater than or equal to 0');
  assert.equal(RULE_MESSAGES.max({ value: 5 }), 'must be less than or equal to 5');
});
