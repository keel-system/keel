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

// G108: si la regla cita a una sola, esa gana; la nota de la perdedora no pide comprobarla antes.
test('con una ganadora citada por la regla: la ganadora se comprueba antes y la perdedora no', () => {
  const produced = { ...base, competing: ['B_TAKEN'], ordered: true, winner: 'A_EXISTS' };
  const winner = producedErrorNote({ code: 'A_EXISTS', http: 409, produced });
  assert.match(winner, /da la precedencia a A_EXISTS: compruébalo ANTES de guardar/);
  const loser = producedErrorNote({ code: 'B_TAKEN', http: 409, produced: { ...produced, competing: ['A_EXISTS'] } });
  assert.match(loser, /da la precedencia a A_EXISTS, no a este: comprueba antes A_EXISTS, y este no hace falta comprobarlo antes/);
  assert.doesNotMatch(loser, /compruébalo ANTES de guardar/);
});

// G126 (control de lot-registry, 2026-12-10): la ganadora se lanza con el mensaje de la traducción de su constraint, el
// mismo en los cuatro; cada agente inventaba el suyo.
test('la ganadora se lanza con el mismo mensaje que la traducción de su constraint', () => {
  const produced = { ...base, competing: ['B_TAKEN'], ordered: true, winner: 'A_EXISTS', message: 'Ya hay una aplicación con esa clave.' };
  const winner = producedErrorNote({ code: 'A_EXISTS', http: 409, produced });
  assert.match(winner, /Lánzalo con el mismo mensaje que la traducción de la constraint: «Ya hay una aplicación con esa clave\.»/);
  // La perdedora no se lanza a mano: no lleva la frase.
  assert.doesNotMatch(producedErrorNote({ code: 'B_TAKEN', http: 409, produced: { ...produced, competing: ['A_EXISTS'] } }), /Lánzalo/);
  // Sin mensaje conocido, la nota de siempre.
  assert.doesNotMatch(producedErrorNote({ code: 'A_EXISTS', http: 409, produced: { ...produced, message: null } }), /Lánzalo/);
});
