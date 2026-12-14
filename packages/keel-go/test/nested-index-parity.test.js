// G160 (sonda calendar-bookings-mongo, 2026-12-13): con el modelo documental una hija va anidada en el documento de su
// raíz, y sus índices NO únicos no los creaba ningún generador (keel-spring avisaba; los otros tres, nada). El agente de
// keel-spring los añadió a mano a MongoIndexConfig para el barrido de reservas desactualizadas, que cruza todas las salas.
// La regla es neutral (`nestedIndexSpecs` de keel-core): el no único va sobre la ruta del array en la colección de la
// raíz (multiclave), y el único o condicionado no se crea, porque un multiclave único lo es entre documentos.
// Sujeto: notification-mailer-mongo con dos índices en TemplateVariable, hija de Template.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const NON_UNIQUE = 'idx_template_variables_name';
const UNIQUE = 'uk_template_variables_required';

// Por generador: el archivo de los índices documentales y si declara un índice con ese nombre.
const GENERATORS = {
  'keel-spring': { plan: planSpring, file: /MongoIndexConfig\.java$/, has: (text, name) => text.includes(`.named("${name}")`) },
  'keel-nest': { plan: planNest, file: /document-indexes\.ts$/, has: (text, name) => text.includes(`name: '${name}'`) },
  'keel-dotnet': { plan: planDotnet, file: /DocumentIndexes\.cs$/, has: (text, name) => text.includes(`Name = "${name}"`) },
  'keel-go': { plan: planGo, file: /\/indexes\.go$/, has: (text, name) => text.includes(`SetName("${name}")`) }
};

function design() {
  const service = loadService(path.join(FIXTURES_DIR, 'notification-mailer-mongo'));
  const layers = structuredClone(service.layers);
  layers.persistence.entities.TemplateVariable = {
    ...(layers.persistence.entities.TemplateVariable ?? {}),
    indexes: [['name'], { fields: ['required'], unique: true }]
  };
  return { ...service, layers };
}

for (const [name, generator] of Object.entries(GENERATORS)) {
  test(`${name}: el índice no único de una hija anidada va sobre la ruta del array; el único no se crea (G160)`, () => {
    const { files } = generator.plan({ ...design(), workspace: FIXTURES_DIR, stack: { database: 'mongodb', broker: 'rabbitmq', auth: 'keycloak' }, acceptUnready: true });
    const file = files.find((f) => generator.file.test(f.path));
    assert.ok(file, `${name}: no emite el archivo de índices`);
    assert.ok(generator.has(file.content, NON_UNIQUE), `${name}: falta ${NON_UNIQUE}`);
    assert.match(file.content, /variables\.name/, `${name}: el índice no va sobre la ruta del array`);
    assert.ok(!generator.has(file.content, UNIQUE), `${name}: crea el índice único de una hija, que sería único entre documentos`);
  });
}
