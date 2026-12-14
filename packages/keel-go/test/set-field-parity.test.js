// G142 (tanda 1 de file-vault, 2026-12-11): el arnés de los cuatro emite `setField`, que cambia un campo de una fila por
// detrás del servicio, con la MISMA sentencia de keel-core (gen/set-field.js), sobre las mismas raíces y campos. Sin red: la
// sentencia la ejecuta `npm run timer-sql-check` (SF-1 a SF-5, `--sabotage=set-field-row-count|set-field-all-rows`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { setFieldScript, setFieldStatement } from '@keel-system/keel-core/gen/set-field';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-spring': { plan: planSpring, file: /AbstractFlowIT\.java$/, helper: 'protected static void setField(String entity, String id, String field, Object value)' },
  'keel-nest': { plan: planNest, file: /test\/integration\/support\/flow\.ts$/, helper: 'export async function setField(entity: string, id: string, field: string, value: string | number | boolean)' },
  'keel-dotnet': { plan: planDotnet, file: /Support\/FlowTest\.cs$/, helper: 'protected static void SetField(string entity, string id, string field, object value)' },
  'keel-go': { plan: planGo, file: /tests\/integration\/flow_test\.go$/, helper: 'func (s *Scenario) SetField(entity, id, field string, value any)' }
};

function emitted(name, fixture, stack) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
  return GENERATORS[name].plan({ manifest, layers, workspace: FIXTURES_DIR, stack }).files.find((file) => GENERATORS[name].file.test(file.path))?.content ?? '';
}

for (const database of ['postgresql', 'mysql']) {
  test(`${database}: los cuatro arneses emiten setField con la sentencia de keel-core`, () => {
    const statement = setFieldStatement(database, { table: 'products', idColumn: 'id' }, 'name');
    for (const name of Object.keys(GENERATORS)) {
      const content = emitted(name, 'product-catalog', { database });
      assert.ok(content.includes(GENERATORS[name].helper), `${name}: falta el helper`);
      // keel-spring compone la sentencia como Java: se comparan sus dos mitades.
      for (const piece of [statement.split(';')[0].split(' = :value')[0], 'SELECT count(*) FROM products WHERE id = ']) {
        assert.ok(content.includes(piece), `${name}: no lleva «${piece}»`);
      }
    }
  });
}

// G166 (gemela file-vault-mongo, 2026-12-14): en documental los cuatro emiten setField con el script de keel-core, sobre la
// colección y la ruta del modelo. Antes no lo emitía ninguno y los cuatro agentes escribían el updateOne a mano.
test('documental: los cuatro arneses emiten setField con el script de keel-core', () => {
  const script = setFieldScript({ collection: 'templates' }, 'key');
  for (const name of Object.keys(GENERATORS)) {
    const content = emitted(name, 'notification-mailer-mongo', { database: 'mongodb' });
    assert.ok(content.includes(GENERATORS[name].helper), `${name}: falta el helper`);
    // Cada lenguaje cita el script en su literal: se compara la parte sin comillas.
    for (const piece of ['db.getCollection(', 'templates', '.updateOne({ _id: UUID(', '{id}', '{ $set: { ', 'key', '{value} } }).matchedCount']) {
      assert.ok(content.includes(piece), `${name}: no lleva «${piece}» (${script})`);
    }
  }
});
