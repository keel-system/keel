// G100 (sonda notification-mailer-mongo con Kafka, 2026-12-09): los dos `<raíz>_queries.go` son del agente, pero build no
// dejaba el marcador `TODO (agente)`, así que la auditoría los juzgaba como AMPLIABLES (solo añadir). Una interfaz vacía en
// una línea no se llena sin tocar esa línea, y el agente reescribe también la prosa: la corrida salía con dos «reformados»
// sin declarar que no eran ningún defecto. Con el marcador son trabajo del agente, como un handler.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { AGENT_HOLE } from '@keel-system/keel-core/gen/footprint-gate';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

test('los <raíz>_queries.go llevan el marcador del agente, en el dominio y en el adaptador (G100)', () => {
  for (const [name, database] of [['notification-mailer-mongo', 'mongodb'], ['notification-mailer', 'postgresql']]) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
    const queries = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database } }).files.filter((file) => /_queries\.go$/.test(file.path));
    assert.ok(queries.some((file) => file.path.startsWith('internal/domain/')), `${name}: sin el de dominio`);
    assert.ok(queries.some((file) => file.path.startsWith('internal/infrastructure/')), `${name}: sin el del adaptador`);
    for (const file of queries) assert.ok(String(file.content).includes(AGENT_HOLE), `${name}: ${file.path} sin ${AGENT_HOLE}`);
  }
});
