import test from 'node:test';
import assert from 'node:assert/strict';
import { producedErrorNote } from '../src/lib/gen/produced-errors.js';

const base = { source: 'constraint', root: 'Application', constraint: 'uk_applications_natural' };

test('una constraint sola: no hace falta comprobarlo antes', () => {
  const note = producedErrorNote({ code: 'A_EXISTS', http: 409, produced: base });
  assert.match(note, /No hace falta comprobarlo antes/);
  assert.doesNotMatch(note, /Ojo/);
});

// G107: con rivales en el mismo guardado, el motor decide cuál salta primero.
test('con rivales sin orden en las reglas: condicional al orden del diseño', () => {
  const note = producedErrorNote({ code: 'A_EXISTS', http: 409, produced: { ...base, competing: ['B_TAKEN'], ordered: false } });
  assert.match(note, /puede violar también la de B_TAKEN/);
  assert.match(note, /Si el diseño los ordena \(una regla o el «Orden de evaluación» de su escenario\)/);
  assert.doesNotMatch(note, /Una regla de esta operación los ordena/);
});

test('con rivales y una regla que los ordena: comprobar antes', () => {
  const note = producedErrorNote({ code: 'A_EXISTS', http: 409, produced: { ...base, competing: ['B_TAKEN', 'C_TAKEN'], ordered: true } });
  assert.match(note, /puede violar también la de B_TAKEN, C_TAKEN/);
  assert.match(note, /Una regla de esta operación los ordena: comprueba ANTES de guardar/);
  assert.doesNotMatch(note, /No hace falta comprobarlo antes/);
});
