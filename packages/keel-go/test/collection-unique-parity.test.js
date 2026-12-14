// G159 (sonda template-markers, 2026-12-13): un índice ÚNICO sobre un campo lista es único en toda la tabla, no dentro de la
// lista de cada raíz. Los cuatro generadores lo emitían sobre (valor, FK a la raíz), así que dos aplicaciones podían compartir
// un client_id y `findByCredentialKeysContaining` dejaba de resolver a una sola; el agente de keel-nest lo corrigió a mano y
// lo declaró en generator-gaps.yaml. La regla es neutral (`collectionIndexWithOwner` de keel-core): el único va sobre el valor
// SOLO, y el no único conserva la FK detrás. Sujeto: `Application.credentialKeys` de notification-mailer, en los dos motores.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const INDEX = 'uk_applications_credential_keys';

// Por generador: el archivo que declara el índice y cómo se leen sus columnas en él.
const GENERATORS = {
  'keel-spring': {
    plan: planSpring,
    file: /ApplicationJpa\.java$/,
    columns: (text, index = INDEX) => text.match(new RegExp(`@Index\\(name = "${index}", columnList = "([^"]+)"`))?.[1].split(', ')
  },
  'keel-nest': {
    plan: planNest,
    file: /application-orm\.ts$/,
    columns: (text, index = INDEX) => text.match(new RegExp(`@Index\\('${index}', \\[([^\\]]+)\\]`))?.[1].split(', ').map((c) => c.replace(/'/g, ''))
  },
  'keel-dotnet': {
    plan: planDotnet,
    file: /Rows\/ApplicationRow\.cs$/,
    columns: (text, index = INDEX) => {
      const lambda = text.match(new RegExp(`row\\.HasIndex\\(r => (new \\{ [^}]+ \\}|r\\.\\w+), "${index}"\\)`))?.[1];
      return lambda && [...lambda.matchAll(/r\.(\w+)/g)].map((m) => m[1]);
    }
  },
  'keel-go': {
    plan: planGo,
    file: /migrations\/00001_baseline\.sql$/,
    columns: (text, index = INDEX) => text.match(new RegExp(`CREATE UNIQUE INDEX ${index} ON \\w+ \\(([^)]+)\\)`))?.[1].split(', ')
  }
};

function design(mutate) {
  const service = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));
  const layers = structuredClone(service.layers);
  mutate?.(layers);
  return { ...service, layers };
}

for (const database of ['postgresql', 'mysql']) {
  for (const [name, generator] of Object.entries(GENERATORS)) {
    test(`${name} (${database}): el índice único de una lista va sobre el valor solo (G159)`, () => {
      const { files } = generator.plan({ ...design(), workspace: FIXTURES_DIR, stack: { database, broker: 'rabbitmq', auth: 'keycloak' }, acceptUnready: true });
      const file = files.find((f) => generator.file.test(f.path));
      assert.ok(file, `${name}: no emite el archivo del índice`);
      const columns = generator.columns(file.content);
      assert.ok(columns, `${name}: no encuentra ${INDEX} en ${file.path}`);
      assert.equal(columns.length, 1, `${name}: ${INDEX} sobre ${columns.join(', ')}; la FK a la raíz lo deja único solo dentro de cada lista`);
    });
  }
}

test('el índice NO único de una lista conserva la FK detrás en los cuatro', () => {
  const nonUnique = (layers) => {
    const index = layers.persistence.entities.Application.indexes.find((i) => Array.isArray(i.fields) && i.fields[0] === 'credentialKeys');
    delete index.unique;
    delete index.error;
  };
  for (const [name, generator] of Object.entries(GENERATORS)) {
    if (name === 'keel-go') continue; // la baseline de goose solo escribe CREATE UNIQUE INDEX en este patrón
    const { files } = generator.plan({ ...design(nonUnique), workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq', auth: 'keycloak' }, acceptUnready: true });
    const columns = generator.columns(files.find((f) => generator.file.test(f.path)).content, INDEX.replace(/^uk_/, 'idx_'));
    assert.equal(columns?.length, 2, `${name}: ${columns}`);
  }
});
