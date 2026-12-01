// G12 de PLAN-CORRIDAS-PAYMENT-1130.md, en los cuatro generadores sobre el sujeto mailer-child-conditional
// (keel-core/test/helpers/child-conditional-designs.js): el agregado se guarda de una vez y un índice único condicionado sobre
// una HIJA no se puede diferir, así que el adaptador RELEVA antes de escribir las hijas lo que sale de la condición. Lo había
// arreglado keel-nest (corrida payment-nest, 2026-11-27) y en la corrida payment-dotnet (2026-11-30) el agente lo escribió a
// mano en el adaptador de build. Medido sin el arreglo: keel-go y keel-spring caían también.
//
// Aquí, sin red: los cuatro emiten el relevo con el comentario NEUTRAL de keel-core (`childReliefNote`) en el adaptador
// relacional de la raíz, y ninguno lo emite sin la forma (sobre una fixture sin índice condicionado en una hija, ni sobre
// documentos, donde el agregado es una sola escritura). Lo EJECUTAN: db-check de keel-nest, keel-dotnet y keel-go y
// relief-check de keel-spring, cada uno con `--sabotage=child-relief`.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { childReliefNote, childReliefs } from '@keel-system/keel-core/gen';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { CHILD_CONDITIONAL_DESIGNS } from '../../keel-core/test/helpers/child-conditional-designs.js';
import { DB_SABOTAGES, applyDbSabotage } from './helpers/db-sabotages.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-go': { plan: planGo, adapter: /internal\/infrastructure\/postgres\/template_repository\.go$/ },
  'keel-dotnet': { plan: planDotnet, adapter: /Repositories\/TemplateRepository\.cs$/ },
  'keel-nest': { plan: planNest, adapter: /template-repository-impl\.ts$/ },
  'keel-spring': { plan: planSpring, adapter: /TemplateRepositoryImpl\.java$/ }
};

const [design] = CHILD_CONDITIONAL_DESIGNS;
function subject() {
  const service = loadService(path.join(FIXTURES_DIR, design.from));
  const layers = structuredClone(service.layers);
  design.mutate(layers);
  return { ...service, layers };
}

test('keel-core: el relevo de mailer-child-conditional es TemplateVariable.isPrimary sobre la colección variables', () => {
  const { manifest, layers } = subject();
  const { model } = planGo({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' }, acceptUnready: true });
  const reliefs = model.entities.flatMap((entity) => childReliefs(model, entity).map((relief) => ({ root: entity.name, ...relief })));
  assert.deepEqual(
    reliefs.map(({ root, collection, child, idName, field, stored }) => ({ root, collection, child: child.name, idName, field, stored })),
    [{ root: 'Template', collection: 'variables', child: 'TemplateVariable', idName: 'id', field: 'isPrimary', stored: true }]
  );
});

for (const [generator, { plan, adapter }] of Object.entries(GENERATORS)) {
  test(`${generator}: el adaptador relacional de la raíz releva con el comentario neutral, y solo con la forma`, () => {
    const { manifest, layers } = subject();
    const { files, model } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql' }, acceptUnready: true });
    const [relief] = model.entities.flatMap((entity) => childReliefs(model, entity));
    const file = files.find((candidate) => adapter.test(candidate.path));
    assert.ok(file, `${generator}: no emite el adaptador de Template`);
    assert.equal(file.content.split(childReliefNote(relief)).length - 1, 1, `${generator}: el relevo no está una vez`);
    // Sin la forma, nada: la fixture de partida no tiene índice condicionado en una hija.
    const plain = loadService(path.join(FIXTURES_DIR, design.from));
    const plainFiles = plan({ ...plain, workspace: FIXTURES_DIR, stack: { database: 'postgresql' }, acceptUnready: true }).files;
    assert.ok(!plainFiles.some((candidate) => typeof candidate.content === 'string' && candidate.content.includes('Relevo del índice único condicionado')), generator);
  });
}

test('keel-go: el sabotaje child-relief de db-check se sigue aplicando a lo emitido hoy', () => {
  const { manifest, layers } = subject();
  for (const database of ['postgresql', 'mysql']) {
    const { files } = planGo({ manifest, layers, workspace: FIXTURES_DIR, stack: { database }, acceptUnready: true });
    const sabotaged = applyDbSabotage(DB_SABOTAGES['child-relief'], files, database);
    assert.equal(sabotaged.changed, 1, database);
    assert.ok(!sabotaged.files.some((file) => typeof file.content === 'string' && file.content.includes('Relevo del índice único condicionado')), database);
  }
});
