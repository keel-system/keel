// La sonda de los FINDERS de las búsquedas (DSL 2.22) para keel-spring: un JUnit que construye el agregado por su
// constructor, lo guarda con el ADAPTADOR generado y llama a cada finder contra el motor real que levanta infra/. Las
// mismas preguntas que el db-check/doc-check de keel-dotnet y keel-nest, con el vocabulario de
// keel-core/gen/query-filters.js: una fila que cumple el `where` (releída tras guardarla) y otra que no; por criterio,
// un valor que la encuentra y otros que no — los extremos de gte/lte dentro, los de gt/lt fuera y el texto como literal.
// La escribe scripts/finder-check.js; no forma parte del proyecto generado.

import { findersOf, FINDER_PROBE_TEXT, finderTextProbes } from '@keel-system/keel-core/gen';
import { FINDER_SEARCH_CASES, FINDER_SEARCH_ROWS } from '@keel-system/keel-core/gen/query-filters';
import { SO_CASES } from '@keel-system/keel-core/gen/pagination';
import { screamingSnake } from '@keel-system/keel-core/gen/naming';
import { LOCK_VERSION } from '@keel-system/keel-core/gen/relational';
import { domainMembers } from '../scaffold/entities.js';
import { conexionPerezosa } from './claim-probes.js';
import { childPageLists, childPages } from '@keel-system/keel-core/gen/child-pages';

export const CLASS_NAME = 'FinderCheckTest';
export const PACKAGE_LEAF = 'findercheck';

const capital = (name) => `${name[0].toUpperCase()}${name.slice(1)}`;
const java = (text) => JSON.stringify(text);

/**
 * Un texto que cumple un patrón sencillo (clases `[A-Z]`, `[a-z]`, `[0-9]`, `\d`, literales y cuantificadores
 * `{n}`, `{n,m}`, `+`, `*`, `?`). `seed` varía los dígitos y las letras: dos filas no comparten valor. Null si el patrón
 * tiene algo que no sé recorrer, y entonces lo dice el runner nombrando el campo.
 */
export function textForPattern(pattern, seed) {
  // Un grupo opcional sin anidar (el «-ES» de un locale) se omite; quien llama contrasta el texto con el patrón entero.
  let source = pattern.replace(/^\^/, '').replace(/\$$/, '').replace(/\([^()]*\)\?/g, '');
  const tokens = [];
  while (source.length > 0) {
    let set;
    const klass = /^\[([^\]]+)\]/.exec(source) ?? (/^\\d/.test(source) ? ['\\d', '0-9'] : null);
    if (klass) {
      set = klass[1];
      source = source.slice(klass[0].length);
    } else if (/^[\\(|.]/.test(source)) {
      if (source.startsWith('\\') && source.length > 1 && !/[dws]/i.test(source[1])) {
        set = { literal: source[1] };
        source = source.slice(2);
      } else return null;
    } else {
      set = { literal: source[0] };
      source = source.slice(1);
    }
    let count = 1;
    const quantifier = /^\{(\d+)(?:,(\d*))?\}|^[+*?]/.exec(source);
    if (quantifier) {
      count = quantifier[1] != null ? Number(quantifier[1]) : quantifier[0] === '+' ? 1 : 0;
      source = source.slice(quantifier[0].length);
    }
    tokens.push({ set, count });
  }
  let index = 0;
  const pick = (set) => {
    if (typeof set === 'object') return set.literal;
    const ranges = [...set.matchAll(/(.)-(.)/g)].map((match) => [match[1].charCodeAt(0), match[2].charCodeAt(0)]);
    if (ranges.length === 0) return set[0];
    const [from, to] = ranges[0];
    const value = String.fromCharCode(from + ((seed + index++) % (to - from + 1)));
    return value;
  };
  return tokens.map(({ set, count }) => Array.from({ length: count }, () => pick(set)).join('')).join('');
}

/** El valor Java de muestra de un campo del dominio (o de un value object), o lanza nombrando el campo. */
function sampleFor(model, field, seed, use) {
  if (field.list) {
    // Los elementos que pide su mínimo (minItems): la guarda del agregado rechaza una lista por debajo de sus cotas.
    const min = (field.inputRules ?? []).find((rule) => rule.rule === 'size')?.min ?? 0;
    const element = { ...field, list: false, inputRules: field.elementInputRules ?? [] };
    return `List.of(${Array.from({ length: min }, (_, index) => sampleFor(model, element, seed * 10 + index, use)).join(', ')})`;
  }
  if (field.kind === 'enum') {
    use.enum(field.namedType);
    return `${field.namedType}.values()[0]`;
  }
  if (field.kind === 'composite') {
    const vo = model.valueObjects.find((candidate) => candidate.name === field.namedType);
    use.type(vo.name);
    return `new ${vo.name}(${vo.fields.map((sub) => sampleFor(model, sub, seed, use)).join(', ')})`;
  }
  switch (field.base) {
    case 'uuid':
      return 'UUID.randomUUID()';
    case 'int':
      return String(seed);
    case 'long':
      return `${seed}L`;
    case 'decimal':
      return 'new BigDecimal("10.00")';
    case 'boolean':
      return 'false';
    case 'timestamp':
      return 'Instant.now()';
    case 'date':
      return 'LocalDate.now()';
    default: {
      const fabricated = (pattern) => {
        const text = textForPattern(pattern, seed);
        if (text === null || !new RegExp(pattern).test(text)) throw new Error(`finder-check: no sé fabricar un valor para el formato de '${field.name}' (${pattern})`);
        return java(text);
      };
      if (field.inheritedPattern) return fabricated(field.inheritedPattern);
      // Dentro de las cotas del campo (`size`): un Money con su moneda de 3 letras no admite otra cosa.
      const size = (field.inputRules ?? []).find((rule) => rule.rule === 'size') ?? {};
      const min = size.min ?? 1;
      const max = size.max ?? field.textMaxLength ?? Infinity;
      const text = `m${seed}`.padEnd(min, 'x').slice(0, max);
      // El patrón del propio campo (un código de seis dígitos): la guarda del agregado (DSL 2.31) también lo hace cumplir.
      const own = (field.inputRules ?? []).find((rule) => rule.rule === 'pattern')?.regexp;
      return own && !new RegExp(own).test(text) ? fabricated(own) : java(text);
    }
  }
}

/** Los argumentos del constructor completo del agregado, en el orden de sus miembros, con los valores forzados. */
export function constructorArgs(model, entity, seed, forced, use) {
  const args = domainMembers(model, entity).map((member) => {
    if (forced[member.name] != null) return forced[member.name];
    if (member.kind === 'externalRef') return 'UUID.randomUUID()';
    if (member.kind === 'relationMany') return 'List.of()';
    if (member.kind === 'relationOne') return 'null';
    return sampleFor(model, member.field, seed, use);
  });
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) args.push('null');
  return args;
}

/** Las clases de prueba de cada raíz con finders, y lo que hay que importar de cada una. */
export function finderTestClass(model, { packages, document, datasource }) {
  const roots = model.entities.filter((entity) => entity.persisted && entity.isAggregateRoot && findersOf(model, entity.name).length > 0);
  const imports = new Set([
    'java.math.BigDecimal',
    'java.time.Instant',
    'java.time.LocalDate',
    'java.util.Arrays',
    'java.util.List',
    'java.util.UUID',
    'org.junit.jupiter.api.Test',
    'org.springframework.beans.factory.annotation.Autowired',
    'org.springframework.context.annotation.Import',
    'org.springframework.data.domain.PageRequest',
    'static org.junit.jupiter.api.Assertions.assertTrue',
    'static org.junit.jupiter.api.Assertions.assertFalse'
  ]);
  const use = {
    enum: (name) => imports.add(`${packages.types[name]}.${name}`),
    type: (name) => imports.add(`${packages.types[name]}.${name}`)
  };
  const fields = [];
  const tests = [];
  let seed = 1;
  for (const entity of roots) {
    imports.add(`${packages.types[entity.name]}.${entity.name}`);
    imports.add(`${packages.port}.${entity.name}Repository`);
    imports.add(`${packages.adapters}.${entity.name}RepositoryImpl`);
    const port = `${entity.name[0].toLowerCase()}${entity.name.slice(1)}Repository`;
    fields.push(`    @Autowired\n    private ${entity.name}Repository ${port};`);
    for (const finder of findersOf(model, entity.name)) {
      // Los criterios de 2.32 (in, ne, search) los miden los casos FS-* de su sujeto (searchTests), no esta sonda.
      const classic = (criterion) => !['in', 'ne', 'search'].includes(criterion.op);
      const textCriteria = finder.criteria.filter((criterion) => classic(criterion) && criterion.match !== 'exact' && (criterion.target.field.textMaxLength ?? Infinity) > FINDER_PROBE_TEXT.length);
      const fixedLiteral = (entry) => {
        if (entry.field.kind === 'enum') {
          use.enum(entry.field.namedType);
          return `${entry.field.namedType}.${screamingSnake(String(entry.value))}`;
        }
        return typeof entry.value === 'string' ? java(entry.value) : String(entry.value);
      };
      const otherThan = (field, expr) =>
        field.kind === 'enum'
          ? `Arrays.stream(${field.namedType}.values()).filter(value -> value != ${expr}).findFirst().orElseThrow()`
          : field.base === 'boolean'
            ? `!${expr}`
            : `${expr} + "-otro"`;
      const forced = (text, fixed) => Object.fromEntries([
        ...textCriteria.map((criterion) => [criterion.target.field.name, java(text)]),
        ...finder.fixed.map((entry) => [entry.name, fixed(entry)])
      ]);
      const inside = constructorArgs(model, entity, seed++, forced(FINDER_PROBE_TEXT, fixedLiteral), use);
      const outside = constructorArgs(model, entity, seed++, forced(`${FINDER_PROBE_TEXT}2`, (entry) => otherThan(entry.field, fixedLiteral(entry))), use);

      const stored = (criterion) => {
        const { target } = criterion;
        if (target.kind === 'relation') return `s.get${capital(target.relation.name)}Id()`;
        if (target.kind === 'vo') return `s.get${capital(target.field.name)}().${target.sub.name}()`;
        return `s.get${capital(target.field.name)}()`;
      };
      const base = (criterion) => (criterion.target.kind === 'vo' ? criterion.target.sub : criterion.target.field)?.base;
      const shift = (criterion, value, sign) => {
        const kind = base(criterion);
        if (kind === 'timestamp') return `${value}.${sign > 0 ? 'plusSeconds' : 'minusSeconds'}(86400)`;
        if (kind === 'date') return `${value}.${sign > 0 ? 'plusDays' : 'minusDays'}(1)`;
        if (kind === 'decimal') return `${value}.${sign > 0 ? 'add' : 'subtract'}(BigDecimal.ONE)`;
        if (kind === 'long') return `(${value} ${sign > 0 ? '+' : '-'} 1L)`;
        return `(${value} ${sign > 0 ? '+' : '-'} 1)`;
      };
      const locals = [];
      const cases = finder.criteria
        .map((criterion, at) => {
          if (!classic(criterion)) return null;
          if (criterion.match !== 'exact') {
            if (!textCriteria.includes(criterion)) return null;
            const { hit, misses } = finderTextProbes(criterion);
            return { criterion, hits: [java(hit)], misses: misses.map(java) };
          }
          const local = `v${at}`;
          locals.push(`        var ${local} = ${stored(criterion)};`);
          const field = criterion.target.kind === 'vo' ? criterion.target.sub : criterion.target.field;
          if (criterion.target.kind === 'relation' || field?.base === 'uuid') return { criterion, hits: [local], misses: ['UUID.randomUUID()'] };
          if (criterion.op === 'eq') {
            const textual = ['string', 'text'].includes(field?.base);
            return { criterion, hits: [textual && criterion.compare !== 'exact' ? `${local}.toUpperCase()` : local], misses: [otherThan(field, local)] };
          }
          const plus = shift(criterion, local, 1);
          const minus = shift(criterion, local, -1);
          const table = { gte: [[local], [plus]], gt: [[minus], [local]], lte: [[local], [minus]], lt: [[plus], [local]] };
          const [hits, misses] = table[criterion.op];
          return { criterion, hits, misses };
        })
        .filter(Boolean);
      const filterOf = (probed, value) =>
        `new ${entity.name}Repository.${finder.filterType}(${finder.criteria
          .map((criterion, at) => (criterion === probed ? value : criterion.required && classic(criterion) ? `v${at}` : 'null'))
          .join(', ')})`;
      const call = (filter) =>
        finder.result === 'page'
          ? `${port}.${finder.method}(${filter ? `${filter}, ` : ''}PageRequest.of(0, 1000)).getContent()`
          : `${port}.${finder.method}(${filter ?? ''})`;
      const finds = (filter, target) => `${call(filter)}.stream().anyMatch(found -> found.getId().equals(${target}.getId()))`;
      const noFilter = finder.criteria.length > 0 ? filterOf(null, null) : null;
      const checks = [`        assertTrue(${finds(noFilter, 's')}, "sin filtros no encuentra la fila");`];
      for (const { criterion, hits, misses } of cases) {
        for (const hit of hits) checks.push(`        assertTrue(${finds(filterOf(criterion, hit), 's')}, ${java(`${criterion.name} = ${hit} no la encuentra`)});`);
        for (const miss of misses) checks.push(`        assertFalse(${finds(filterOf(criterion, miss), 's')}, ${java(`${criterion.name} = ${miss} la encuentra`)});`);
      }
      if (finder.fixed.length > 0 && !finder.criteria.some((criterion) => criterion.required)) {
        checks.push(`        assertFalse(${finds(noFilter, 'outside')}, "la fila que no cumple el where sale");`);
      }
      tests.push(`
    @Test
    void ${entity.name[0].toLowerCase()}${entity.name.slice(1)}${capital(finder.method)}AplicaLosFiltrosDelDiseño() {
        ${entity.name} inside = ${port}.save(new ${entity.name}(${inside.join(', ')}));
        ${entity.name} outside = ${port}.save(new ${entity.name}(${outside.join(', ')}));
        ${entity.name} s = ${port}.findById(inside.getId()).orElseThrow();
${locals.join('\n')}${locals.length > 0 ? '\n' : ''}${checks.join('\n')}
    }`);
      if (finder.criteria.some((criterion) => !classic(criterion))) tests.push(...searchTests(model, entity, finder, { port, use, imports, packages, seed: () => seed++ }));
      if (finder.result === 'page') {
        imports.add(`${packages.dtos}.PagedResponse`);
        // Su propia fila: la de arriba puede seguir en la base, y dos filas con el mismo seed chocan en la clave natural.
        const own = constructorArgs(model, entity, seed++, forced(FINDER_PROBE_TEXT, fixedLiteral), use);
        tests.push(`
    @Test
    void ${entity.name[0].toLowerCase()}${entity.name.slice(1)}${capital(finder.method)}FueraDeRangoEsLaPaginaVaciaDelContrato() {
        ${entity.name} inside = ${port}.save(new ${entity.name}(${own.join(', ')}));
        ${entity.name} s = ${port}.findById(inside.getId()).orElseThrow();
${locals.join('\n')}${locals.length > 0 ? '\n' : ''}        var beyond = PagedResponse.from(${port}.${finder.method}(${noFilter ? `${noFilter}, ` : ''}PageRequest.of(99999, 5)));
        assertTrue(beyond.items().isEmpty() && beyond.totalElements() == 0 && beyond.totalPages() == 0 && beyond.page() == 99999 && beyond.size() == 5, String.valueOf(beyond));
    }`);
      }
    }
  }

  const adapters = roots.map((entity) => `${entity.name}RepositoryImpl.class`).join(', ');
  const header = document
    ? `@DataMongoTest(properties = {
        ${java(`spring.mongodb.uri=${datasource.uri}`)},
        // El perfil test arranca un mongod EMBEBIDO: sin apagarlo, la sonda mediría una base en memoria. El local trae
        // además los parámetros que el adaptador lee (los plazos de sus barridos).
        "spring.profiles.active=local"
})
@ImportAutoConfiguration(exclude = EmbeddedMongoAutoConfiguration.class)
@Import({ ${adapters} })`
    : `@DataJpaTest(properties = {
        ${java(`spring.datasource.url=${datasource.url}`)},
        ${java(`spring.datasource.username=${datasource.username}`)},
        ${java(`spring.datasource.password=${datasource.password ?? ''}`)},${conexionPerezosa(datasource).map((p) => `\n        ${p},`).join('')}
        "spring.jpa.hibernate.ddl-auto=create-drop",
        "spring.flyway.enabled=false"
})
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@Import({ ${adapters} })
// Sin transacción de test: el adaptador guarda con la suya, y la del finder lee lo confirmado.
@Transactional(propagation = Propagation.NOT_SUPPORTED)`;
  if (document) {
    imports.add('org.springframework.boot.data.mongodb.test.autoconfigure.DataMongoTest');
    imports.add('org.springframework.boot.autoconfigure.ImportAutoConfiguration');
    imports.add('de.flapdoodle.embed.mongo.spring.autoconfigure.EmbeddedMongoAutoConfiguration');
  } else {
    imports.add('org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest');
    imports.add('org.springframework.boot.jdbc.test.autoconfigure.AutoConfigureTestDatabase');
    imports.add('org.springframework.transaction.annotation.Propagation');
    imports.add('org.springframework.transaction.annotation.Transactional');
  }
  return `package ${model.service.basePackage}.${PACKAGE_LEAF};

${[...imports].sort().map((entry) => `import ${entry};`).join('\n')}

/**
 * Los finders de las búsquedas (DSL 2.22), ejecutados contra el motor real que levanta infra/. Lo escribe
 * scripts/finder-check.js desde src/lib/finder-probes.js: no es parte del proyecto generado.
 */
${header}
class ${CLASS_NAME} {

${fields.join('\n\n')}
${tests.join('\n')}
}
`;
}

/**
 * Los casos de la búsqueda de 2.32 sobre su sujeto (`catalog-search`): un @Test por caso FS-* (las filas de
 * FINDER_SEARCH_ROWS, guardadas por el adaptador, y los `sku` que el finder devuelve en el orden del diseño) y uno por
 * caso SO-* (QueryParameters.sort, el lector de ?sort= que emiten los controllers). El nombre del método ES el id del
 * caso: finder-check comprueba que cada sabotaje cae en exactamente los suyos.
 */
function searchTests(model, entity, finder, { port, use, imports, packages, seed }) {
  for (const name of ['java.util.Map', 'org.springframework.data.domain.Sort', 'static org.junit.jupiter.api.Assertions.assertEquals', 'static org.junit.jupiter.api.Assertions.assertThrows']) imports.add(name);
  imports.add(`${packages.rest}.QueryParameters`);
  const status = entity.fields.find((field) => field.name === 'status');
  use.enum(status.namedType);
  const rows = FINDER_SEARCH_ROWS.map((row) => {
    const forced = {
      sku: java(row.sku),
      name: java(row.name),
      notes: row.notes === null ? 'null' : java(row.notes),
      status: `${status.namedType}.${screamingSnake(row.status)}`
    };
    return `        ${port}.save(new ${entity.name}(${constructorArgs(model, entity, seed(), forced, use).join(', ')}));`;
  });
  const order = (sort) => `Sort.by(${sort.map((entry) => `Sort.Order.${entry.direction}("${entry.property}")`).join(', ')})`;
  const property = new Map((finder.sort ?? []).concat(model.services.flatMap((group) => group.operations).find((operation) => operation.name === finder.operation)?.sortable ?? []).map((entry) => [entry.path, entry.property]));
  const sortable = `Map.of(${[...property.entries()].filter(([path]) => path !== undefined).map(([path, prop]) => `${java(path)}, ${java(prop)}`).join(', ')})`;
  const skus = `List.of(${FINDER_SEARCH_ROWS.map((row) => java(row.sku)).join(', ')})`;
  const valueOf = (criterion, value) => {
    if (value === undefined) return 'null';
    if (criterion.op === 'in') return `List.of(${value.map((item) => (criterion.input.kind === 'enum' ? `${criterion.input.namedType}.${screamingSnake(item)}` : java(item))).join(', ')})`;
    return java(value);
  };
  const tests = [
    `
    /** Las filas de FINDER_SEARCH_ROWS, una vez por clase (JUnit crea una instancia por caso): los FS-* solo miran sus sku. */
    private static boolean searchRowsSaved;

    private List<String> searchSkus(${entity.name}Repository.${finder.filterType} filter) {
        if (!searchRowsSaved) {
${rows.join('\n')}
            searchRowsSaved = true;
        }
        return ${port}.${finder.method}(filter, PageRequest.of(0, 1000, ${order(finder.sort ?? [])})).getContent().stream()
                .map(found -> found.getSku().toString()).filter(${skus}::contains).toList();
    }`
  ];
  for (const testCase of FINDER_SEARCH_CASES) {
    const filter = `new ${entity.name}Repository.${finder.filterType}(${finder.criteria.map((criterion) => valueOf(criterion, testCase.inputs[criterion.name])).join(', ')})`;
    tests.push(`
    /** ${testCase.what}. */
    @Test
    void ${testCase.id.replace('-', '_')}() {
        assertEquals(List.of(${testCase.expect.map(java).join(', ')}), searchSkus(${filter}));
    }`);
  }
  for (const testCase of SO_CASES) {
    const values = testCase.values === null ? 'null' : `new String[] { ${testCase.values.map(java).join(', ')} }`;
    const allowed = testCase.sortable && testCase.sortable.length === 0 ? 'Map.of()' : sortable;
    const call = `QueryParameters.sort(${values}, ${allowed}, ${order(finder.sort ?? [])})`;
    const body =
      testCase.expect === 400
        ? `assertThrows(QueryParameters.InvalidQuery.class, () -> ${call});`
        : `assertEquals(${order(testCase.expect.map(([path, direction]) => ({ property: property.get(path), direction })))}, ${call});`;
    tests.push(`
    /** ${testCase.what}. */
    @Test
    void ${testCase.id.replace('-', '_')}() {
        ${body}
    }`);
  }
  return tests;
}

/** Los tipos que la sonda nombra y cuyo paquete hay que leer del proyecto generado. */
export function namedTypes(model) {
  const names = new Set();
  for (const entity of model.entities.filter((candidate) => candidate.persisted && candidate.isAggregateRoot && findersOf(model, candidate.name).length > 0)) {
    names.add(entity.name);
    const visit = (field) => {
      if (field.kind === 'enum') names.add(field.namedType);
      if (field.kind === 'composite') {
        names.add(field.namedType);
        model.valueObjects.find((candidate) => candidate.name === field.namedType)?.fields.forEach(visit);
      }
    };
    entity.fields.filter((field) => field.name !== LOCK_VERSION.field || entity.declaresLockVersion).forEach(visit);
  }
  return [...names];
}

// ─── G60: la página de las hijas de una raíz ─────────────────────────────────

export const CHILD_PAGE_CLASS = 'ChildPageCheckTest';

/** Las raíces con página de hijas, y los tipos que nombra la sonda (raíz, hija y los de sus campos). */
export function childPageTypes(model) {
  const names = new Set();
  const visit = (field) => {
    if (field.kind === 'enum') names.add(field.namedType);
    if (field.kind === 'composite') names.add(field.namedType);
  };
  for (const root of model.entities.filter((entity) => entity.isAggregateRoot && childPages(model, entity.name).length > 0)) {
    names.add(root.name);
    root.fields.forEach(visit);
    for (const page of childPages(model, root.name)) {
      names.add(page.owner.child.name);
      page.owner.child.fields.forEach(visit);
    }
  }
  return [...names];
}

/**
 * La sonda de la página de las hijas (keel-core/gen/child-pages.js, CHILD_PAGE_CASES): tres raíces guardadas por el
 * ADAPTADOR, A con cinco hijas en desorden, B con dos y C sin ninguna, y la página leída del puerto. CL-1 solo las de A,
 * CL-2 en el orden del diseño, CL-3 el total y las páginas solo de A, CL-4 C da la página vacía, y CL-5 (G62), si la hija
 * tiene listas, que cada hija de la página las trae como las guardó la raíz.
 */
export function childPageTestClass(model, { packages, document, datasource }) {
  const imports = new Set([
    'java.math.BigDecimal',
    'java.time.Instant',
    'java.time.LocalDate',
    'java.util.HashMap',
    'java.util.List',
    'java.util.UUID',
    'org.junit.jupiter.api.Test',
    'org.springframework.beans.factory.annotation.Autowired',
    'org.springframework.context.annotation.Import',
    'org.springframework.data.domain.PageRequest',
    'org.springframework.data.domain.Sort',
    'static org.junit.jupiter.api.Assertions.assertEquals',
    'static org.junit.jupiter.api.Assertions.assertTrue'
  ]);
  const use = {
    enum: (name) => imports.add(`${packages.types[name]}.${name}`),
    type: (name) => imports.add(`${packages.types[name]}.${name}`)
  };
  const roots = model.entities.filter((entity) => entity.isAggregateRoot && childPages(model, entity.name).length > 0);
  const fields = [];
  const tests = [];
  let seed = 100;
  for (const root of roots) {
    const port = `${root.name[0].toLowerCase()}${root.name.slice(1)}Repository`;
    imports.add(`${packages.types[root.name]}.${root.name}`);
    imports.add(`${packages.port}.${root.name}Repository`);
    fields.push(`    @Autowired\n    private ${root.name}Repository ${port};`);
    for (const page of childPages(model, root.name)) {
      const child = page.owner.child;
      imports.add(`${packages.types[child.name]}.${child.name}`);
      const [first] = page.sort;
      const property = first?.property ?? 'id';
      const direction = first?.direction ?? 'asc';
      const order = `Sort.by(Sort.Order.${direction}(${java(property)}))`;
      // Las hijas con el campo del orden forzado, en desorden; el orden esperado sale de ordenar esos textos.
      // G62: las listas de la hija van con dos elementos (la muestra solo pone los de su mínimo), para que CL-5 mida algo.
      const listed = (at) =>
        Object.fromEntries(
          childPageLists(page).map((name) => {
            const element = { ...child.fields.find((candidate) => candidate.name === name), list: false };
            element.inputRules = element.elementInputRules ?? [];
            return [name, `List.of(${[1, 2].map((index) => sampleFor(model, element, at * 10 + index, use)).join(', ')})`];
          })
        );
      const childOf = (text) => {
        const at = seed++;
        return `new ${child.name}(${constructorArgs(model, child, at, { ...listed(at), [property]: java(text) }, use).join(', ')})`;
      };
      const textsA = ['cl-d', 'cl-b', 'cl-e', 'cl-a', 'cl-c'];
      const textsB = ['cl-z', 'cl-y'];
      const expectedA = [...textsA].sort();
      if (direction === 'desc') expectedA.reverse();
      const rootWith = (texts) => `new ${root.name}(${constructorArgs(model, root, seed++, { [page.owner.relation.name]: `List.of(${texts.map(childOf).join(', ')})` }, use).join(', ')})`;
      const getter = `get${capital(property)}()`;
      const method = page.method;
      tests.push(`
    private static UUID rootA, rootB, rootC;
    private static ${root.name} savedA;

    /** Las tres raíces, una vez por clase (JUnit crea una instancia por caso). */
    private void seed() {
        if (rootA != null) return;
        savedA = ${port}.save(${rootWith(textsA)});
        rootA = savedA.getId();
        rootB = ${port}.save(${rootWith(textsB)}).getId();
        rootC = ${port}.save(${rootWith([])}).getId();
    }

    private List<String> texts(UUID root, int page, int size) {
        return ${port}.${method}(root, PageRequest.of(page, size, ${order})).getContent().stream().map(found -> String.valueOf(found.${getter})).toList();
    }

    /** CL-1: la página trae solo las hijas de su raíz. */
    @Test
    void CL_1() {
        seed();
        assertEquals(${textsA.length}, texts(rootA, 0, 50).stream().filter(${`List.of(${textsA.map(java).join(', ')})`}::contains).count());
        assertEquals(${textsA.length}, texts(rootA, 0, 50).size());
    }

    /** CL-2: en el orden del diseño, con el desempate por id. */
    @Test
    void CL_2() {
        seed();
        assertEquals(List.of(${expectedA.map(java).join(', ')}), texts(rootA, 0, 50));
    }

    /** CL-3: el total y las páginas cuentan solo las de su raíz. */
    @Test
    void CL_3() {
        seed();
        var page = ${port}.${method}(rootA, PageRequest.of(0, 2, ${order}));
        assertEquals(${textsA.length}L, page.getTotalElements());
        assertEquals(${Math.ceil(textsA.length / 2)}, page.getTotalPages());
        assertEquals(1, texts(rootA, 2, 2).size());
    }

    /** CL-4: una raíz sin hijas da la página vacía. */
    @Test
    void CL_4() {
        seed();
        var page = ${port}.${method}(rootC, PageRequest.of(0, 10, ${order}));
        assertEquals(0L, page.getTotalElements());
        assertEquals(List.of(), page.getContent());
    }${
      childPageLists(page).length === 0
        ? ''
        : `

    /** CL-5: cada hija de la página trae sus listas, como las guardó la raíz (G62). */
    @Test
    void CL_5() {
        seed();
        var got = ${port}.${method}(rootA, PageRequest.of(0, 50, ${order})).getContent();${childPageLists(page)
          .map(
            (list) => `
        var want${capital(list)} = new HashMap<Object, Integer>();
        for (var saved : savedA.get${capital(page.owner.relation.name)}()) want${capital(list)}.put(saved.get${capital(child.idField?.name ?? 'id')}(), saved.get${capital(list)}().size());
        assertTrue(want${capital(list)}.values().stream().mapToInt(Integer::intValue).sum() > 0, "la muestra no trae ${list}");
        assertEquals(want${capital(list)}.size(), got.size());
        for (var found : got) assertEquals(want${capital(list)}.get(found.get${capital(child.idField?.name ?? 'id')}()), found.get${capital(list)}().size());`
          )
          .join('')}
    }`
    }`);
    }
  }
  const adapters = roots.map((entity) => `${entity.name}RepositoryImpl.class`).join(', ');
  for (const entity of roots) imports.add(`${packages.adapters}.${entity.name}RepositoryImpl`);
  const header = document
    ? `@DataMongoTest(properties = {
        ${java(`spring.mongodb.uri=${datasource.uri}`)},
        "spring.profiles.active=local"
})
@ImportAutoConfiguration(exclude = EmbeddedMongoAutoConfiguration.class)
@Import({ ${adapters} })`
    : `@DataJpaTest(properties = {
        ${java(`spring.datasource.url=${datasource.url}`)},
        ${java(`spring.datasource.username=${datasource.username}`)},
        ${java(`spring.datasource.password=${datasource.password ?? ''}`)},${conexionPerezosa(datasource).map((p) => `\n        ${p},`).join('')}
        "spring.jpa.hibernate.ddl-auto=create-drop",
        "spring.flyway.enabled=false"
})
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@Import({ ${adapters} })
@Transactional(propagation = Propagation.NOT_SUPPORTED)`;
  if (document) {
    imports.add('org.springframework.boot.data.mongodb.test.autoconfigure.DataMongoTest');
    imports.add('org.springframework.boot.autoconfigure.ImportAutoConfiguration');
    imports.add('de.flapdoodle.embed.mongo.spring.autoconfigure.EmbeddedMongoAutoConfiguration');
  } else {
    imports.add('org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest');
    imports.add('org.springframework.boot.jdbc.test.autoconfigure.AutoConfigureTestDatabase');
    imports.add('org.springframework.transaction.annotation.Propagation');
    imports.add('org.springframework.transaction.annotation.Transactional');
  }
  return `package ${model.service.basePackage}.${PACKAGE_LEAF};

${[...imports].sort().map((entry) => `import ${entry};`).join('\n')}

/**
 * G60: la página de las hijas de una raíz, ejecutada contra el motor real que levanta infra/. La escribe
 * scripts/finder-check.js desde src/lib/finder-probes.js: no es parte del proyecto generado.
 */
${header}
class ${CHILD_PAGE_CLASS} {

${fields.join('\n\n')}
${tests.join('\n')}
}
`;
}
