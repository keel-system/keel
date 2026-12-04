// Que la red de COMPILACIÓN de keel-spring (SPRING_SUBJECTS, que recorren java-syntax y compile-check) lleva todos los
// sujetos compartidos de keel-core/test/helpers/subjects.js, o dice por qué no en SUBJECT_EXCLUSIONS. Un sujeto que solo
// recorría otro generador destapaba aquí el mismo defecto en una corrida (G32 era G29 en otra forma).

import test from 'node:test';
import assert from 'node:assert/strict';
import { subjectCoverage } from '../../keel-core/test/helpers/subjects.js';
import { SUBJECT_EXCLUSIONS, SPRING_SUBJECTS } from './helpers/workspace.js';

test('SPRING_SUBJECTS recorre todos los sujetos compartidos o los excluye con motivo', () => {
  const { missing, stale, unexplained } = subjectCoverage(SPRING_SUBJECTS.map((subject) => subject.name), SUBJECT_EXCLUSIONS);
  assert.deepEqual(missing, [], 'sujetos sin recorrer ni excluir');
  assert.deepEqual(stale, [], 'exclusiones de un sujeto que ya no existe o que sí se recorre');
  assert.deepEqual(unexplained, [], 'exclusiones sin un motivo escrito');
});

test('los nombres de SPRING_SUBJECTS no se repiten (compile-check los resuelve por nombre)', () => {
  const names = SPRING_SUBJECTS.map((subject) => subject.name);
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
});
