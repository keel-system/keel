// Que la red de COMPILACIÓN de keel-dotnet (UNCOVERED_BRANCHES, dentro de CS_VARIANTS: las recorren cs-syntax y cs-check) lleva todos los
// sujetos compartidos de keel-core/test/helpers/subjects.js, o dice por qué no en SUBJECT_EXCLUSIONS. Un sujeto que solo
// recorría otro generador destapaba aquí el mismo defecto en una corrida (G32 era G29 en otra forma).

import test from 'node:test';
import assert from 'node:assert/strict';
import { subjectCoverage } from '../../keel-core/test/helpers/subjects.js';
import { SUBJECT_EXCLUSIONS, UNCOVERED_BRANCHES } from './helpers/workspace.js';

test('UNCOVERED_BRANCHES recorre todos los sujetos compartidos o los excluye con motivo', () => {
  const { missing, stale, unexplained } = subjectCoverage(UNCOVERED_BRANCHES.map((branch) => branch.name), SUBJECT_EXCLUSIONS);
  assert.deepEqual(missing, [], 'sujetos sin recorrer ni excluir');
  assert.deepEqual(stale, [], 'exclusiones de un sujeto que ya no existe o que sí se recorre');
  assert.deepEqual(unexplained, [], 'exclusiones sin un motivo escrito');
});

test('los nombres de UNCOVERED_BRANCHES no se repiten (cada uno es su namespace raíz)', () => {
  const names = UNCOVERED_BRANCHES.map((branch) => branch.name);
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
});
