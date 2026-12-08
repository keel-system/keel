// G60: la PÁGINA de las hijas de una raíz (keel-core/gen/child-pages.js, CHILD_PAGE_CASES) para db-check y doc-check, sobre
// los sujetos mailer-child-page[-mongo] (keel-core/test/helpers/child-page-designs.js), con los MISMOS ids que el
// finder-check de keel-spring y las sondas de keel-nest.
//
// Un [Fact] por caso (`ChildPage_CL1_…`), dentro de la clase de sondas. Tres raíces guardadas una vez por el ADAPTADOR emitido:
// A con cinco hijas en desorden, B con dos y C sin ninguna. CL-1 la página de A trae solo las suyas, CL-2 en el orden del
// diseño, CL-3 el total y las páginas solo de A, CL-4 C da la página vacía, y CL-5 (G62), si la hija tiene listas, que
// cada hija de la página las trae.

import { childPageLists, childPages } from '@keel-system/keel-core/gen/child-pages';
import { domainMembers } from '../../src/scaffold/entities.js';
import { portClass, repositoriesNamespace } from '../../src/scaffold/repositories.js';
import { csMember, csString, entityPlace, namespaceOf } from '../../src/scaffold/render.js';

const ADAPTER = 'Persistence/Repositories/';

/** Los sabotajes, por rama: no filtrar por la raíz (caen los cuatro) e ignorar el orden pedido (cae CL-2). */
export const CHILD_PAGE_SABOTAGE_SPECS = {
  'child-page-root': {
    relational: [ADAPTER, /\.Where\(c => c\.\w+OwnerId == \w+Id\)/, ''],
    document: [ADAPTER, /new BsonDocument\("\$match", new BsonDocument\("_id", BsonValues\.Of\(\w+Id\)\)\),\s*/, '']
  },
  'child-page-order': {
    relational: [ADAPTER, 'foreach (var order in pageable.Sort)\n        {\n            if (!sortable.TryGetValue', 'foreach (var order in Array.Empty<SortOrder>())\n        {\n            if (!sortable.TryGetValue'],
    document: [ADAPTER, 'new BsonDocument("$sort", sort)', 'new BsonDocument("$sort", new BsonDocument("_id", 1))']
  },
  // G62: la página lee la fila de la hija sin sus listas (la lista del sujeto, `examples`, llega vacía).
  'child-page-lists': {
    relational: [ADAPTER, /(db\.Set<\w+Row>\(\))\.Include\("Examples"\)(\.AsNoTracking\(\)\.Where\(c => c\.\w+OwnerId == )/, '$1$2'],
    document: [ADAPTER, 'new BsonDocument("$sort", sort)', 'new BsonDocument("$set", new BsonDocument("examples", new BsonArray())), new BsonDocument("$sort", sort)']
  }
};
const BREAKS = { 'child-page-root': ['CL-1', 'CL-2', 'CL-3', 'CL-4', 'CL-5'], 'child-page-order': ['CL-2'], 'child-page-lists': ['CL-5'] };

export const isChildPageSabotage = (id) => Object.hasOwn(BREAKS, id);

/** Los casos del sujeto, o [] si no tiene página de hijas. */
export function childPageCases(model) {
  const root = model.entities.find((entity) => entity.isAggregateRoot && childPages(model, entity.name).length > 0);
  if (!root) return [];
  return ['CL-1', 'CL-2', 'CL-3', 'CL-4', ...(childPageLists(childPages(model, root.name)[0]).length > 0 ? ['CL-5'] : [])];
}

/** Lo que tiene que caer con un sabotaje: sus casos, y solo esos (los [Fact] llevan `_CL<n>_` en el nombre). */
export function childPageSabotageVerdict(failures, id, model) {
  const cases = childPageCases(model);
  const want = BREAKS[id].filter((name) => cases.includes(name)).sort();
  const failed = [...new Set(failures.flatMap((line) => [...line.matchAll(/_CL(\d+)_/g)].map((match) => `CL-${match[1]}`)))].sort();
  return { exact: failed.length === want.length && failed.every((name, index) => name === want[index]), failed, want };
}

/**
 * Los [Fact] de los casos, o null si el modelo no tiene página de hijas: `{ methods }`. `ctx` es el de la clase de sondas
 * (sus `refs` dan los `Ensure<Raíz>`); `sampleState` da el estado de muestra del que salen los miembros que no se fuerzan.
 */
export function childPageProbeBlock(model, ctx, { sampleState }) {
  const root = model.entities.find((entity) => entity.isAggregateRoot && childPages(model, entity.name).length > 0);
  if (!root) return null;
  const [page] = childPages(model, root.name);
  const child = page.owner.child;
  const repositories = repositoriesNamespace(model);
  ctx.usings.push(repositories, namespaceOf(model, 'repositories'), namespaceOf(model, entityPlace(root)), namespaceOf(model, entityPlace(child)));
  const port = portClass(root);
  const method = csMember(page.method);
  const relation = csMember(page.owner.relation.name);
  const [first] = page.sort;
  const property = first?.property ?? 'id';
  const direction = first?.direction ?? 'asc';
  const lists = childPageLists(page);
  const sortExpr = `new SortOrder[] { new SortOrder(${csString(property)}, ${namespaceOf(model, 'repositories')}.SortDirection.${direction === 'desc' ? 'Desc' : 'Asc'}) }`;
  const textsA = ['cl-d', 'cl-b', 'cl-e', 'cl-a', 'cl-c'];
  const textsB = ['cl-z', 'cl-y'];
  const expectedA = [...textsA].sort();
  if (direction === 'desc') expectedA.reverse();

  // Las referencias a otras raíces del estado de muestra: se aseguran antes (Ensure<Raíz>) y llegan por parámetro.
  const refsBefore = new Set(ctx.refs);
  ctx.refs.clear();
  const bases = ['a', 'b', 'c'].map((tag) => sampleState(model, root, ctx, `cl${tag}`));
  const childBase = sampleState(model, child, ctx, 'clchild');
  const refs = [...ctx.refs];
  for (const ref of refsBefore) ctx.refs.add(ref);
  const params = refs.map((ref) => `${model.entities.find((entity) => entity.name === ref)?.idField?.csType ?? 'Guid'} ${ref[0].toLowerCase()}${ref.slice(1)}Id`).join(', ');
  const args = refs.map((ref) => `await Ensure${ref}(services)`).join(', ');

  const childWith = (text) => {
    const lines = domainMembers(model, child).map((member) => {
      if (member.field?.isId) return `${csMember(member.name)} = Guid.NewGuid(),`;
      if (member.name === property) return `${csMember(member.name)} = ${csString(text)},`;
      return `${csMember(member.name)} = childBase.${csMember(member.name)},`;
    });
    return `new ${child.name}(new ${child.name}State { ${lines.join(' ')} })`;
  };
  const rootWith = (base, texts) => {
    const lines = domainMembers(model, root).map((member) =>
      member.relation?.name === page.owner.relation.name ? `${relation} = [${texts.map(childWith).join(', ')}],` : `${csMember(member.name)} = ${base}.${csMember(member.name)},`
    );
    if (root.usesOptimisticLocking && !root.declaresLockVersion) lines.push('LockVersion = null,');
    return `new ${root.name}(new ${root.name}State { ${lines.join(' ')} })`;
  };
  const idOf = csMember(root.idField?.name ?? 'id');
  const getter = csMember(property);

  const facts = [
    ['CL-1', 'SoloLasHijasDeSuRaiz', `var got = await ChildTexts(services, childPageA, 0, 50);
            Assert.Equal(${textsA.length}, got.Count);
            Assert.All(got, text => Assert.Contains(text, new[] { ${textsA.map(csString).join(', ')} }));`],
    ['CL-2', 'EnElOrdenDelDiseño', `Assert.Equal(${csString(expectedA.join(','))}, string.Join(',', await ChildTexts(services, childPageA, 0, 50)));`],
    ['CL-3', 'ElTotalCuentaSoloLasSuyas', `var first = await InScope(other => other.GetRequiredService<${port}>().${method}(childPageA, new Pageable(0, 2, ${sortExpr}), Cancel));
            Assert.Equal(${textsA.length}L, first.TotalElements);
            Assert.Equal(${Math.ceil(textsA.length / 2)}, first.TotalPages);
            Assert.Single(await ChildTexts(services, childPageA, 2, 2));`],
    ['CL-4', 'SinHijasEsLaPaginaVacia', `var empty = await InScope(other => other.GetRequiredService<${port}>().${method}(childPageC, new Pageable(0, 10, ${sortExpr}), Cancel));
            Assert.Equal(0L, empty.TotalElements);
            Assert.Empty(empty.Items);`],
    ...(lists.length > 0
      ? [
          [
            'CL-5',
            'CadaHijaTraeSusListas',
            `var got = await InScope(other => other.GetRequiredService<${port}>().${method}(childPageA, new Pageable(0, 50, ${sortExpr}), Cancel));
            Assert.Equal(${textsA.length}, got.Items.Count);
${lists.map((list) => `            Assert.True(childPageKept${csMember(list)} > 0, "la muestra no trae ${list}");
            Assert.All(got.Items, item => Assert.Equal(childPageKept${csMember(list)}, item.${csMember(list)}.Count));`).join('\n')}`
          ]
        ]
      : [])
  ].map(
    ([id, name, body]) => `    /// <summary>${id}: G60, la página de las ${child.name} de un ${root.name}.</summary>
    [Fact]
    public async Task ChildPage_${id.replace('-', '')}_${name}() =>
        await InScope(async services =>
        {
            await SeedChildPage(services);
            ${body}
        });`
  );

  const methods = `    // ─── G60: la página de las hijas de una raíz (CL-*) ───

${facts.join('\n\n')}

    private static ${root.idField?.csType ?? 'Guid'} childPageA, childPageC;
    private static bool childPageSeeded;${lists.map((list) => `\n    private static int childPageKept${csMember(list)};`).join('')}

    /** Las tres raíces, una sola vez: la clase comparte la base y los [Fact] corren uno tras otro. */
    private static async Task SeedChildPage(IServiceProvider services)
    {
        if (childPageSeeded)
        {
            return;
        }
        await SeedChildPageWith(${args});
        childPageSeeded = true;
    }

    private static async Task SeedChildPageWith(${params})
    {
        var childBase = ${childBase};
${lists.map((list) => `        childPageKept${csMember(list)} = childBase.${csMember(list)}.Count;
`).join('')}        var baseA = ${bases[0]};
        var baseB = ${bases[1]};
        var baseC = ${bases[2]};
        var a = ${rootWith('baseA', textsA)};
        var b = ${rootWith('baseB', textsB)};
        var c = ${rootWith('baseC', [])};
        await InScope(async other =>
        {
            var port = other.GetRequiredService<${port}>();
            await port.Save(a, Cancel);
            await port.Save(b, Cancel);
            await port.Save(c, Cancel);
        });
        childPageA = a.${idOf};
        childPageC = c.${idOf};
    }

    /** Los textos del campo del orden de una página de las hijas. */
    private static async Task<List<string>> ChildTexts(IServiceProvider services, ${root.idField?.csType ?? 'Guid'} root, int page, int size)
    {
        var found = await InScope(other => other.GetRequiredService<${port}>().${method}(root, new Pageable(page, size, ${sortExpr}), Cancel));
        return [.. found.Items.Select(item => item.${getter}.ToString())];
    }`;
  return { methods };
}
