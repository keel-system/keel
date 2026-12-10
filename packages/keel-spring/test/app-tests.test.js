// La prueba de arranque del contexto dice qué necesita el perfil `test`: con documental, el mongod embebido de
// flapdoodle descarga su binario la primera vez, y el javadoc no puede decir «sin red» (control de
// mailer-guard-mongo, 2026-12-10: la descarga la cortó el proxy del sandbox y la prueba salió en rojo sin explicación).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const startupTest = (design, database) => {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design));
  const files = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database } }).files;
  return String(files.find((file) => /src\/test\/java\/.*ApplicationTests\.java$/.test(file.path)).content);
};

test('con documental, el javadoc dice que la primera ejecución descarga el mongod embebido', () => {
  const source = startupTest('notification-mailer-mongo', 'mongodb');
  assert.match(source, /La PRIMERA ejecución necesita red: descarga el binario de fastdl\.mongodb\.org/);
  assert.doesNotMatch(source, /sin contenedores y sin red/);
});

test('con relacional, sigue siendo sin red', () => {
  assert.match(startupTest('notification-mailer', 'postgresql'), /sin contenedores y sin red/);
});
