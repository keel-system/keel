// G60: la PÁGINA de las hijas de una raíz (keel-core/gen/child-pages.js, CHILD_PAGE_CASES) para db-check y doc-check, sobre
// los sujetos mailer-child-page[-mongo] (keel-core/test/helpers/child-page-designs.js), con los MISMOS ids que el
// finder-check de keel-spring.
//
// Tres raíces guardadas por el ADAPTADOR emitido: A con cinco hijas en desorden, B con dos y C sin ninguna. CL-1 la página
// de A trae solo las suyas, CL-2 en el orden del diseño, CL-3 el total y las páginas solo de A, CL-4 C da la página vacía.

import { childPages } from '@keel-system/keel-core/gen/child-pages';
import { classPath, DIRS } from '../../src/scaffold/render.js';

const js = (value) => JSON.stringify(value);
const IMPL = '-repository-impl.ts';

/** Los sabotajes, por rama: no filtrar por la raíz (caen los cuatro) e ignorar el orden pedido (cae CL-2). */
export const CHILD_PAGE_SABOTAGE_SPECS = {
  'child-page-root': {
    relational: [IMPL, /where: \{ \w+OwnerId: \w+Id \},/, 'where: {},'],
    document: [IMPL, /\{ \$match: \{ _id: toUuid\(\w+Id\) \} \}, /, '']
  },
  'child-page-order': {
    relational: [IMPL, /order: order as FindOptionsOrder<(\w+)>,/, "order: { id: 'ASC' } as FindOptionsOrder<$1>,"],
    document: [IMPL, '{ $sort: sort }', '{ $sort: { _id: 1 } }']
  }
};
const BREAKS = { 'child-page-root': ['CL-1', 'CL-2', 'CL-3', 'CL-4'], 'child-page-order': ['CL-2'] };

export const isChildPageSabotage = (id) => Object.hasOwn(BREAKS, id);

/** Los casos del sujeto, o [] si no tiene página de hijas. */
export function childPageCases(model) {
  return model.entities.some((entity) => entity.isAggregateRoot && childPages(model, entity.name).length > 0) ? ['CL-1', 'CL-2', 'CL-3', 'CL-4'] : [];
}

export function childPageSabotageVerdict(checks, id, model) {
  const want = childPageCases(model).length > 0 ? [...BREAKS[id]].sort() : [];
  const failed = [...new Set(checks.filter((check) => !check.ok && /^CL-\d+:/.test(check.name)).map((check) => /^(CL-\d+):/.exec(check.name)[1]))].sort();
  return { exact: failed.length === want.length && failed.every((name, index) => name === want[index]), failed, want };
}

/**
 * El bloque de los casos, con `check`, `stateOf` y `randomUUID` del script de la sonda. `sampleEntity` da la entidad de
 * muestra (de la que salen los campos que no se fuerzan) y `adapterOf(entity)` el adaptador de la raíz.
 */
export function childPageBlock(model, ctx, { sampleEntity, adapterOf }) {
  const blocks = [];
  for (const root of model.entities.filter((entity) => entity.isAggregateRoot)) {
    for (const page of childPages(model, root.name)) {
      const child = page.owner.child;
      ctx.imports.add(`${child.name}|${classPath(DIRS.entities, child.name)}`);
      ctx.imports.add(`${root.name}|${classPath(DIRS.aggregates, root.name)}`);
      const [first] = page.sort;
      const property = first?.property ?? 'id';
      const direction = first?.direction ?? 'asc';
      const sort = js([{ property, direction }]);
      const textsA = ['cl-d', 'cl-b', 'cl-e', 'cl-a', 'cl-c'];
      const textsB = ['cl-z', 'cl-y'];
      const expectedA = [...textsA].sort();
      if (direction === 'desc') expectedA.reverse();
      const childOf = (text, tag) => `new ${child.name}({ ...stateOf(${sampleEntity(model, child, ctx, tag)}), ${child.idField?.name ?? 'id'}: randomUUID(), ${property}: ${js(text)} })`;
      const rootWith = (texts, tag) =>
        `new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, tag)}), ${root.idField?.name ?? 'id'}: randomUUID(), ${page.owner.relation.name}: [${texts.map((text, at) => childOf(text, `${tag}c${at}`)).join(', ')}] })`;
      blocks.push(`
// ─── G60: la página de las ${child.name} de un ${root.name} (CL-*) ───
{
  const repository = ${adapterOf(root)};
  const a = await repository.save(${rootWith(textsA, 'cla')});
  const b = await repository.save(${rootWith(textsB, 'clb')});
  const c = await repository.save(${rootWith([], 'clc')});
  void b;
  const texts = async (id, page, size) => (await repository.${page.method}(id, { page, size, sort: ${sort} })).items.map((found) => String(found.${property}));
  {
    const got = await texts(a.${root.idField?.name ?? 'id'}, 0, 50);
    check('CL-1: la página trae solo las hijas de su raíz', got.length === ${textsA.length} && got.every((text) => ${js(textsA)}.includes(text)), got.join(', '));
  }
  {
    const got = await texts(a.${root.idField?.name ?? 'id'}, 0, 50);
    check('CL-2: en el orden del diseño, con el desempate por id', JSON.stringify(got) === ${js(JSON.stringify(expectedA))}, got.join(', '));
  }
  {
    const first = await repository.${page.method}(a.${root.idField?.name ?? 'id'}, { page: 0, size: 2, sort: ${sort} });
    const last = await texts(a.${root.idField?.name ?? 'id'}, 2, 2);
    check('CL-3: el total cuenta solo las hijas de su raíz', first.totalElements === ${textsA.length} && first.totalPages === ${Math.ceil(textsA.length / 2)} && last.length === 1, \`\${first.totalElements}/\${first.totalPages} [\${last.join(', ')}]\`);
  }
  {
    const empty = await repository.${page.method}(c.${root.idField?.name ?? 'id'}, { page: 0, size: 10, sort: ${sort} });
    check('CL-4: una raíz sin hijas da la página vacía', empty.totalElements === 0 && empty.items.length === 0, JSON.stringify(empty));
  }
}`);
    }
  }
  return blocks.join('\n');
}
