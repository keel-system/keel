// El FINDER de una búsqueda (DSL 2.22) en TypeScript: la interfaz de sus filtros junto al puerto, el método abstracto
// y el del adaptador, relacional (el `where` de TypeORM con sus operadores) y documental (el filtro del driver). Qué
// restringe cada input lo decide keel-core/gen/query-filters.js, el mismo para los tres generadores: aquí solo se
// escribe. Los nombres son los de keel-dotnet en camelCase: la misma API sobre otro lenguaje.

import { criterionNullable, findersOf, RANGE_OPERATORS } from '@keel-system/keel-core/gen';
import { persistedMembers } from '@keel-system/keel-core/gen/relational';
import { screamingSnake } from '@keel-system/keel-core/gen/naming';
import { fieldImports, tsString } from './render.js';
import { RELATIONAL_SCOPE_LINE, readScopeImport } from './read-scope.js';
import { RELATIONAL_LIVE_LINE } from './data-lifecycle.js';
import { TS_PROJECTION } from '../lib/ts-projection.js';

export const entityFinders = (model, entity) => findersOf(model, entity.name);
export const hasFilter = (finder) => finder.criteria.length > 0;
const sortConstant = (finder) => `${screamingSnake(finder.method)}_SORT`;

/**
 * El tipo de un campo del filtro de un finder. Una lista es de solo lectura (G118, tanda de title-search del 2026-12-10):
 * el mensaje la lleva `readonly`, y con el puerto mutable la llamada que dicta la nota del handler (`statuses:
 * query.statuses`) no compilaba en strict; el agente la rodeaba con una copia.
 */
function filterFieldType(criterion) {
  return criterion.input.list ? `readonly ${criterion.input.tsType}` : criterion.input.tsType;
}

export function finderSignature(finder, entity) {
  // En una lectura acotada (DSL 2.27, D2) el scope es OBLIGATORIO: el compilador obliga al handler a pasarlo.
  const params = [hasFilter(finder) ? `filter: ${finder.filterType}` : null, finder.result === 'page' ? 'pageable: Pageable' : null, finder.scope ? 'scope: ReadScope' : null].filter(Boolean);
  const result = finder.result === 'page' ? `Page<${entity.name}>` : `${entity.name}[]`;
  return `${finder.method}(${params.join(', ')}): Promise<${result}>`;
}

const OPERATOR_DOC = { eq: 'igual a', gt: 'mayor que', gte: 'mayor o igual que', lt: 'menor que', lte: 'menor o igual que' };
function criterionDoc(criterion) {
  const folding = criterion.compare === 'ignore-case-accents' ? ', sin mayúsculas ni acentos' : criterion.compare === 'ignore-case' ? ', sin mayúsculas' : '';
  // La búsqueda libre (DSL 2.32, D13): un OR sobre los campos de over.
  if (criterion.op === 'search') {
    const over = criterion.targets.map((entry) => entry.target.path).join(' o ');
    return criterion.match === 'contains' ? `${over} lo contiene${folding}` : criterion.match === 'prefix' ? `${over} empieza por él${folding}` : `${over} es igual a él${folding}`;
  }
  const subject = criterion.target.kind === 'relation' ? `el id de ${criterion.target.path}` : criterion.target.path;
  if (criterion.op === 'in') return `${subject} es uno de ellos${folding} (vacía no restringe: es la no informada; la vacía explícita es 400 en el borde)`;
  if (criterion.op === 'ne') return `${subject} distinto de él${criterionNullable(criterion) ? ', también sin valor' : ''}`;
  if (criterion.match === 'contains') return `${subject} lo contiene${folding}`;
  if (criterion.match === 'prefix') return `${subject} empieza por él${folding}`;
  return `${subject} ${OPERATOR_DOC[criterion.op]} él${folding}`;
}

/** Las interfaces de los filtros y las firmas abstractas, para el archivo del puerto. */
export function portFinderParts(model, entity, imports) {
  const finders = entityFinders(model, entity);
  const declarations = [];
  const methods = [];
  for (const finder of finders) {
    if (finder.scope) imports.push(readScopeImport());
    if (hasFilter(finder)) {
      for (const criterion of finder.criteria) imports.push(...fieldImports(model, criterion.input));
      declarations.push(`/**
 * Los filtros de ${finder.operation}, como los declara el diseño (DSL 2.22). Un filtro opcional a null no restringe.
${finder.criteria.map((criterion) => ` * ${criterion.name}: ${criterionDoc(criterion)}.`).join('\n')}
 */
export interface ${finder.filterType} {
${finder.criteria.map((criterion) => `  readonly ${criterion.name}: ${filterFieldType(criterion)}${criterion.required ? '' : ' | null'};`).join('\n')}
}`);
    }
    methods.push(
      `  /** La búsqueda de ${finder.operation} con los filtros del diseño y solo esos${finder.fixed.length > 0 ? ` (siempre: ${finder.fixed.map((entry) => `${entry.name} = ${entry.value}`).join(', ')})` : ''}. ${finder.result === 'page' ? 'Una página, en el orden pedido' : 'Todas, en el orden del diseño'} y con el id como desempate. */\n` +
        `  abstract ${finderSignature(finder, entity)};`
    );
  }
  return { declarations, methods };
}

/** El valor fijo de un `where`: la constante del enum, el booleano o el literal. */
function fixedValue(model, entry, imports) {
  const { code, imports: needed } = TS_PROJECTION.valueLiteral(entry.field, entry.value, { model });
  imports.push(...needed);
  return code;
}

/** La propiedad de la entidad ORM que restringe un criterio. */
function ormProperty(model, entity, criterion) {
  const { target } = criterion;
  if (criterion.shadow) return criterion.shadow.name;
  if (target.kind === 'relation') return `${target.relation.name}Id`;
  if (target.kind === 'vo') {
    const member = persistedMembers(model, entity).find((candidate) => candidate.kind === 'vo' && candidate.name === target.field.name);
    return member?.subs.find((candidate) => candidate.voAccessor === target.sub.name)?.name ?? `${target.field.name}${target.sub.name[0].toUpperCase()}${target.sub.name.slice(1)}`;
  }
  return target.field.name;
}

const TYPEORM_OPERATOR = { eq: 'Equal', gt: 'MoreThan', gte: 'MoreThanOrEqual', lt: 'LessThan', lte: 'LessThanOrEqual' };

/** El valor buscado ya plegado: la MISMA función que estampa la sombra al guardar. */
function prepared(criterion, value, imports, textFold) {
  if (!criterion.shadow) return value;
  imports.push({ symbol: 'TextFold', from: textFold });
  return `TextFold.${criterion.shadow.accents ? 'foldCaseAndAccents' : 'foldCase'}(${value})`;
}

/** La condición de texto de una búsqueda sobre el valor ya plegado: un patrón LIKE literal, o la igualdad. */
function textCondition(match, value, imports, likePattern) {
  if (match === 'exact') {
    imports.push({ symbol: 'Equal', from: 'typeorm' });
    return `Equal(${value})`;
  }
  // El texto buscado es LITERAL: LikePattern lo escapa (el Like() de TypeORM no escribe cláusula ESCAPE).
  imports.push({ symbol: 'Like', from: 'typeorm' }, { symbol: 'LikePattern', from: likePattern });
  return `Like(LikePattern.${match}(${value}))`;
}

/** Los métodos del adaptador relacional. Usan RELATIONS, withStableOrder y toDomain<Raíz> del propio adaptador. */
export function relationalFinderMethods(model, entity, imports, { ormClass, hasRelations, pageTs, textFold, likePattern }) {
  const finders = entityFinders(model, entity);
  if (finders.length === 0) return [];
  imports.push({ symbol: 'And', from: 'typeorm' }, { symbol: 'FindOperator', from: 'typeorm', type: true }, { symbol: 'FindOptionsWhere', from: 'typeorm', type: true });
  return finders.map((finder) => {
    const lines = [];
    for (const entry of finder.fixed) {
      imports.push({ symbol: 'Equal', from: 'typeorm' });
      lines.push(`    and(${tsString(entry.name)}, Equal(${fixedValue(model, entry, imports)}));`);
    }
    const searches = [];
    for (const criterion of finder.criteria) {
      // La búsqueda libre (DSL 2.32, D13) no es una condición más del where: es un OR entre propiedades, y se reparte al
      // final en una rama por campo de over, cada una con todo lo demás.
      if (criterion.op === 'search') {
        searches.push(criterion);
        continue;
      }
      // `in` (D12) pliega cada elemento con la función de la sombra.
      const value =
        criterion.op === 'in' && criterion.shadow
          ? `filter.${criterion.name}.map((item) => ${prepared(criterion, 'item', imports, textFold)})`
          : prepared(criterion, `filter.${criterion.name}`, imports, textFold);
      let condition;
      if (criterion.op === 'in') {
        imports.push({ symbol: 'In', from: 'typeorm' });
        // La lista del filtro es de solo lectura (G118): In recibe una copia.
        condition = criterion.shadow ? `In(${value})` : `In([...${value}])`;
      } else if (criterion.op === 'ne') {
        // Distinto, y la fila sin valor también lo es (D11): el `<>` de SQL a pelo la dejaría fuera.
        imports.push({ symbol: 'Or', from: 'typeorm' }, { symbol: 'IsNull', from: 'typeorm' }, { symbol: 'Not', from: 'typeorm' }, { symbol: 'Equal', from: 'typeorm' });
        condition = `Or(IsNull(), Not(Equal(${value})))`;
      } else if (criterion.match !== 'exact') {
        condition = textCondition(criterion.match, value, imports, likePattern);
      } else {
        imports.push({ symbol: TYPEORM_OPERATOR[criterion.op], from: 'typeorm' });
        condition = `${TYPEORM_OPERATOR[criterion.op]}(${value})`;
      }
      const statement = `and(${tsString(ormProperty(model, entity, criterion))}, ${condition});`;
      // La lista vacía de un `in` tampoco restringe: es como llega la no informada (FS-11), y la explícita es 400 en el borde.
      const present = criterion.op === 'in' ? `filter.${criterion.name} != null && filter.${criterion.name}.length > 0` : `filter.${criterion.name} != null`;
      lines.push(criterion.required ? `    ${statement}` : `    if (${present}) ${statement}`);
    }
    // El alcance (D4) y lo borrado (DSL 2.28, D2) se SUMAN a los criterios, la vida la última: así sustituir en vez de
    // sumar (lc-implicit-replace) se lleva todo lo de antes y se ve. La misma condición da las filas y el total.
    if (finder.scope) {
      imports.push(readScopeImport());
      lines.push(RELATIONAL_SCOPE_LINE);
    }
    if (finder.live) {
      imports.push({ symbol: 'IsNull', from: 'typeorm' });
      lines.push(RELATIONAL_LIVE_LINE);
    }
    // La búsqueda libre: una rama del where por campo de over (el array de TypeORM es un OR), cada una con todas las
    // condiciones de arriba; con dos búsquedas, el producto. Las filas y el total salen de las mismas ramas.
    if (searches.length > 0) {
      lines.push('    let branches: Record<string, FindOperator<any>>[] = [where];');
      for (const criterion of searches) {
        const value = prepared({ shadow: criterion.targets[0]?.shadow }, `filter.${criterion.name}`, imports, textFold);
        const alternatives = criterion.targets
          .map((entry) => `[${tsString(ormProperty(model, entity, { target: entry.target, shadow: entry.shadow }))}, ${textCondition(criterion.match, 'text', imports, likePattern)}]`)
          .join(', ');
        const statement = `{
      const text = ${value};
      const anyOf: [string, FindOperator<any>][] = [${alternatives}];
      branches = branches.flatMap((branch) => anyOf.map(([property, condition]) => ({ ...branch, [property]: branch[property] == null ? condition : And(branch[property], condition) })));
    }`;
        lines.push(criterion.required ? `    ${statement}` : `    if (filter.${criterion.name} != null) ${statement}`);
      }
    }
    const order = finder.result === 'page' ? 'withStableOrder(pageable)' : `withStableOrder({ page: 0, size: 0, sort: ${sortConstant(finder)} })`;
    const options = `{
      where: ${finder.criteria.some((criterion) => criterion.op === 'search') ? `branches as FindOptionsWhere<${ormClass}>[]` : `where as FindOptionsWhere<${ormClass}>`},
      ${hasRelations ? 'relations: RELATIONS,\n      ' : ''}order: ${order}${finder.result === 'page' ? ',\n      skip: pageable.page * pageable.size,\n      take: pageable.size' : ''}
    }`;
    if (finder.result === 'page') imports.push({ symbol: 'pageOf', from: pageTs });
    const tail =
      finder.result === 'page'
        ? `    const [rows, total] = await this.manager.findAndCount(${ormClass}, ${options});
    return pageOf(rows.map(toDomain${entity.name}), pageable, total);`
        : `    const rows = await this.manager.find(${ormClass}, ${options});
    return rows.map(toDomain${entity.name});`;
    return `  async ${finderSignature(finder, entity)} {
    // Las condiciones del diseño por propiedad; dos sobre la misma (un rango) van juntas con And.
    // FindOperator<any>: los operadores de propiedades de tipos distintos conviven en el mismo where.
    const where: Record<string, FindOperator<any>> = {};
    const and = (property: string, condition: FindOperator<any>): void => {
      const prior = where[property];
      where[property] = prior == null ? condition : And(prior, condition);
    };
${lines.join('\n')}
${tail}
  }`;
  });
}

/** El orden fijo de cada finder de lista, como constante del módulo del adaptador (el de una página lo trae el Pageable). */
export function sortConstants(model, entity, imports, pageTs) {
  const lists = entityFinders(model, entity).filter((finder) => finder.result === 'list');
  if (lists.length > 0) imports.push({ symbol: 'SortOrder', from: pageTs, type: true });
  return lists
    .map(
      (finder) =>
        `/** El orden que declara ${finder.operation}. */\nconst ${sortConstant(finder)}: readonly SortOrder[] = [${finder.sort
          .map((criterion) => `{ property: ${tsString(criterion.property)}, direction: ${tsString(criterion.direction === 'desc' ? 'desc' : 'asc')} }`)
          .join(', ')}];\n\n`
    )
    .join('');
}

export { sortConstant };

/** La llamada que nombra la nota del handler. */
export function finderCall(finder) {
  const repository = `this.${finder.entity[0].toLowerCase()}${finder.entity.slice(1)}Repository`;
  const args = [];
  if (hasFilter(finder)) args.push(`{ ${finder.criteria.map((criterion) => `${criterion.name}: query.${criterion.name}`).join(', ')} }`);
  if (finder.result === 'page') args.push('query.pageable');
  if (finder.scope) args.push('query.readScope');
  return `await ${repository}.${finder.method}(${args.join(', ')})`;
}

export { RANGE_OPERATORS };
