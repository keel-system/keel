// Las sondas y los sabotajes de db-check, sin Go ni base: la sonda de cada fixture relacional se genera, es Go válido con
// sus imports en uso, y cada sabotaje se sigue aplicando al texto que emite hoy build y nombra sondas que existen en un
// sujeto donde se aplica. Los ejecuta `npm run db-check -- --sabotage=<id>`: un sabotaje que ya no encuentra lo que
// buscaba no falsa nada.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { probeFile } from '../scripts/lib/db-probes.js';
import { DB_SABOTAGES, applyDbSabotage, sabotageApplies } from './helpers/db-sabotages.js';
import { checkGoTree } from './helpers/go-tree.js';
import { AUTHORSHIP_DESIGNS, FIXTURES_DIR, UNCOVERED_BRANCHES } from './helpers/workspace.js';
import { FINDER_DESIGNS } from '../../keel-core/test/helpers/finder-designs.js';

const relational = fs.readdirSync(FIXTURES_DIR).filter((name) => {
  const file = path.join(FIXTURES_DIR, name, 'persistence.keel.yaml');
  return fs.existsSync(file) && !/model:\s*document/.test(fs.readFileSync(file, 'utf8'));
});
// Las fixtures relacionales y los diseños derivados de los finders que salen de una de ellas: los sujetos de db-check.
const designs = [
  ...relational.map((name) => ({ name, from: name, mutate: null })),
  ...FINDER_DESIGNS.filter((design) => relational.includes(design.from)),
  ...AUTHORSHIP_DESIGNS.filter((design) => relational.includes(design.from)).map((design) => ({ ...design, mutate: (layers, manifest) => design.mutate(manifest, layers) })),
  // La escritura condicional (DSL 2.25) y el value object con campos opcionales: las siluetas relacionales que mide db-check.
  ...UNCOVERED_BRANCHES.filter((design) => ['catalog-conditional', 'shop-conditional', 'mailer-optional-vo'].includes(design.name)).map((design) => ({ ...design, mutate: (layers, manifest) => design.mutate(manifest, layers) })),
  // El relevo de un índice condicionado sobre una hija (G12): el sujeto de `--sabotage=child-relief`.
  ...UNCOVERED_BRANCHES.filter((design) => design.name === 'mailer-child-conditional').map((design) => ({ ...design, mutate: (layers, manifest) => design.mutate(manifest, layers) }))
];
// Los dos motores: db-check corre sobre cada uno (`--database=`), y cada sabotaje tiene que seguir aplicándose en los
// motores donde existe su mecanismo.
const ENGINES = ['postgresql', 'mysql'];
const subjects = ENGINES.flatMap((engine) =>
  designs.map(({ name, from, mutate }) => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, from));
    if (mutate) mutate(layers, manifest);
    const plan = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: engine } });
    const probe = probeFile(plan.model, plan.files);
    const probes = [...probe.content.matchAll(/^func (Test\w+)\(t \*testing\.T\)/gm)].map((m) => m[1]);
    return { name, engine, plan, probe, probes };
  })
);

for (const { name, engine, plan, probe } of subjects) {
  test(`${name} (${engine}): la sonda de db-check es Go válido, con sus imports en uso y muestras para todo`, async () => {
    assert.deepEqual(probe.unsampled, []);
    assert.deepEqual(await checkGoTree([...plan.files, probe], plan.model.service.goModule), []);
  });
}

for (const [id, sabotage] of Object.entries(DB_SABOTAGES)) {
  for (const engine of ENGINES.filter((candidate) => sabotageApplies(sabotage, candidate))) {
    test(`el sabotaje de db-check ${id} se sigue aplicando sobre ${engine} y nombra sondas que existen donde se aplica`, () => {
      const touched = subjects.filter((subject) => subject.engine === engine && applyDbSabotage(sabotage, subject.plan.files, engine).changed > 0);
      assert.ok(touched.length > 0, `${id} no cambia lo emitido en ninguna fixture`);
      const named = touched.flatMap((subject) => subject.probes.filter((probe) => sabotage.expect.test(probe)).map((probe) => `${subject.name}:${probe}`));
      assert.ok(named.length > 0, `${id} espera sondas que no existen en ${touched.map((s) => s.name).join(', ')}`);
    });
  }
}

test('un sabotaje de un solo motor no cambia nada en el otro', () => {
  for (const [id, sabotage] of Object.entries(DB_SABOTAGES).filter(([, candidate]) => candidate.engines)) {
    for (const engine of ENGINES.filter((candidate) => !sabotageApplies(sabotage, candidate))) {
      for (const subject of subjects.filter((candidate) => candidate.engine === engine)) {
        assert.equal(applyDbSabotage(sabotage, subject.plan.files, engine).changed, 0, `${id} sobre ${engine} (${subject.name})`);
      }
    }
  }
});
