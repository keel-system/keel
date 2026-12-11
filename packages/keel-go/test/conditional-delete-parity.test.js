// G116 (tanda de policy-drafts, 2026-12-10): el borrado de una escritura condicional borra con la versión que CARGÓ
// loadExpecting, en los cuatro generadores. Antes la comparación quedaba en la carga y el borrado iba por deleteById, sin
// versión: una edición confirmada entre las dos se borraba sin el 409. Aquí, sin base: el puerto gana el método, el
// adaptador lo emite con su valla, la nota del handler del borrado lo nombra (y solo la suya) y el gate lo exige. Lo que
// el método HACE contra el motor lo mide CW-13 en db-check/doc-check (y precondition-check en keel-spring), con
// --sabotage=cw-delete-unversioned.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { CONDITIONAL_WRITE_DESIGNS } from '../../keel-core/test/helpers/conditional-write-designs.js';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-go': {
    plan: planGo,
    port: [/internal\/domain\/product_repository\.go$/, /DeleteLoaded\(ctx context\.Context, e \*Product\) \(bool, error\)/],
    adapter: [/internal\/infrastructure\/(postgres|mongo)\/product_repository\.go$/, /func \(r \*ProductRepository\) DeleteLoaded\(/],
    handler: /delete_product_command_handler\.go$/,
    update: /update_product_command_handler\.go$/,
    call: 'DeleteLoaded'
  },
  'keel-dotnet': {
    plan: planDotnet,
    port: [/IProductRepository\.cs$/, /Task<bool> DeleteLoaded\(Product entity, CancellationToken cancellationToken = default\);/],
    adapter: [/Infrastructure\/Persistence\/Repositories\/ProductRepository\.cs$/, /public async Task<bool> DeleteLoaded\(Product entity/],
    handler: /DeleteProductCommandHandler\.cs$/,
    update: /UpdateProductCommandHandler\.cs$/,
    call: 'DeleteLoaded'
  },
  'keel-nest': {
    plan: planNest,
    port: [/domain\/repository\/product-repository\.ts$/, /abstract deleteLoaded\(entity: Product\): Promise<boolean>;/],
    adapter: [/product-repository-impl\.ts$/, /async deleteLoaded\(entity: Product\): Promise<boolean>/],
    handler: /delete-product-command-handler\.ts$/,
    update: /update-product-command-handler\.ts$/,
    call: 'deleteLoaded'
  },
  'keel-spring': {
    plan: planSpring,
    port: [/domain\/repository\/ProductRepository\.java$/, /boolean deleteLoaded\(Product entity\);/],
    adapter: [/ProductRepositoryImpl\.java$/, /public boolean deleteLoaded\(Product entity\)/],
    handler: /DeleteProductCommandHandler\.java$/,
    update: /UpdateProductCommandHandler\.java$/,
    call: 'deleteLoaded'
  }
};

for (const [subject, database] of [['catalog-conditional', 'postgresql'], ['catalog-conditional-mongo', 'mongodb']]) {
  const design = CONDITIONAL_WRITE_DESIGNS.find((entry) => entry.name === subject);
  for (const [generator, spec] of Object.entries(GENERATORS)) {
    test(`G116 ${generator} (${subject}): el borrado condicional borra con la versión cargada`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design.from));
      design.mutate(layers);
      const files = spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database } }).files;
      const find = (pattern) => String(files.find((file) => pattern.test(file.path.replaceAll('\\', '/')))?.content ?? '');
      assert.match(find(spec.port[0]), spec.port[1], 'el puerto no tiene el borrado con la versión cargada');
      assert.match(find(spec.adapter[0]), spec.adapter[1], 'el adaptador no lo emite');
      // La nota del borrado lo nombra; la de la edición, no.
      const deleteNote = find(spec.handler).replace(/\s*(\/\/|\*)\s*/g, ' ');
      assert.match(deleteNote, new RegExp(`Para borrar, llama a \\S*${spec.call}\\(`), 'la nota del borrado no dice con qué borrar');
      assert.doesNotMatch(find(spec.update), new RegExp(`${spec.call}\\(`), 'la nota de la edición habla del borrado');
      // El gate exige la llamada en el handler del borrado, y solo en él.
      const gate = find(/infra\/check-conditional-writes\.sh$/);
      assert.equal([...gate.matchAll(/^check_delete '(\w+)'/gm)].map((m) => m[1]).join(','), 'deleteProduct');
      assert.match(gate, new RegExp(`grep -q '${spec.call}\\('`));
    });
  }
}
