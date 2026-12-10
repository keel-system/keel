// Persistencia hexagonal de cada raíz de agregado persistida, el mismo reparto que keel-spring:
//   · el PUERTO `<Raíz>Repository` en domain/repository, una clase abstracta (sirve de token de
//     inyección) que solo nombra el dominio y la página de domain/repository/page.ts;
//   · el ADAPTADOR `<Raíz>RepositoryImpl` en infrastructure/persistence/repositories, sobre TypeORM,
//     con el mapeo dominio↔ORM escrito campo a campo (toDomain/toOrm), sin reflexión.
//
// El adaptador toma el EntityManager de la transacción abierta (TransactionContext, que la propaga
// con AsyncLocalStorage): los handlers no ven la transacción, la abre el UseCaseMediator. Una
// escritura sin transacción ambiente —un barrido despachado sin ella— abre la suya, como el
// @Transactional de método de keel-spring.
//
// Dos cosas que TypeORM no hace y Hibernate sí, y que aquí se escriben:
//   · el BLOQUEO OPTIMISTA: la versión se sube con un UPDATE condicionado a la esperada antes de
//     guardar el grafo; cero filas es otra escritura que ganó (o un borrado), y sale como conflicto;
//   · la AUDITORÍA: `created_*`/`updated_*` los estampa el adaptador, como el listener de Spring Data.

import { childPages } from '@keel-system/keel-core/gen/child-pages';
import { persistedMembers, collectInternalEntities, orderingFieldOf, orderingTieBreakerOf, partialUniqueIndexes, storedWhenValue, LOCK_VERSION, keyShadow, naturalKeyBatchReason, uniqueFields, internalUniqueKeys, childReliefs, childReliefNote, backReferenceTo } from '@keel-system/keel-core/gen';
import { pluralize } from '@keel-system/keel-core/gen/naming';
import { idBatchReason, listedIdQueries } from '@keel-system/keel-core/gen/ref-targets';
import { inverseFindersOf } from '@keel-system/keel-core/gen/inverse-collections';
import { DIRS, classPath, capitalize, decapitalize, entityDir, tsModule, tsString } from './render.js';
import { PRECONDITION_FAILED_TS, deleteLoadedPort, deleteLoadedRelational, deletesLoaded, loadExpectingAdapter, loadExpectingPort, loadsExpecting } from './conditional-writes.js';
import { bridgeClass, bridgePath, usesBridge } from './messaging.js';
import { domainMembers } from './entities.js';
import { adapterClaimMethods, adapterGuardMethods, claimDependencies, portClaimMethods, portGuardMethods } from './claim.js';
import { adapterArming, armingDependencies, childArming, childDeadlinesOf } from './timer.js';
import { childIdDocumentPath } from '@keel-system/keel-core/gen/internal-unique';
import { rootByChildFinder } from '@keel-system/keel-core/gen/deadlines';
import { adapterReconciliationMethods, portReconciliationMethods, reconciliationDependencies } from './reconciliation-claim.js';
import { renderDocumentAdapter } from './document-repositories.js';
import { AUDIT_ACTOR_TS } from './audit-actor.js';
import {
  usesPersistence,
  usesDocument,
  ormClass,
  ormPath,
  elementClass,
  unidirectionalParents,
  fkProperty,
  TEXT_FOLD_TS,
  LIKE_PATTERN_TS
} from './persistence-entities.js';
import { entityFinders, portFinderParts, relationalFinderMethods, sortConstants } from './finders.js';
import { readScopePortMethods, readScopeRelationalHelpers, readScopeRelationalMethods } from './read-scope.js';
import { childScopedOwners } from '@keel-system/keel-core/gen/read-scope';
import { listsUnscoped } from '@keel-system/keel-core/gen/features';
import * as lifecycle from './data-lifecycle.js';
import * as history from './history.js';
import * as paymentSweepClaim from './payment-sweep-claim.js';
import { saveGuardLine, DERIVED_MARK } from './entity-checks.js';
import { parametersClass, parametersPath } from './service-parameters.js';
import { repositoryRoots, isPaginated, resolvedByOf } from '@keel-system/keel-core/gen/features';
import { TS_PROJECTION } from '../lib/ts-projection.js';
export { repositoryRoots, isPaginated };

export const PORT_DIR = 'domain/repository';
export const REPO_DIR = 'infrastructure/persistence/repositories';
export const PAGE_TS = `src/${PORT_DIR}/page.ts`;
export const TRANSACTION_CONTEXT_TS = 'src/infrastructure/persistence/transaction-context.ts';
export const PERSISTENCE_ERRORS_TS = 'src/infrastructure/persistence/persistence-errors.ts';

export const portClass = (entity) => `${entity.name}Repository`;
export const portPath = (entity) => classPath(PORT_DIR, portClass(entity));
export const adapterClass = (entity) => `${entity.name}RepositoryImpl`;
export const adapterPath = (entity) => classPath(REPO_DIR, adapterClass(entity));

export function generate(model) {
  const roots = repositoryRoots(model);
  if (roots.length === 0) return [];
  const files = [{ path: PAGE_TS, content: tsModule(PAGE_TS, [], pageBody()) }];
  for (const entity of roots) {
    files.push(renderPort(model, entity));
    // El puerto es el mismo; el adaptador, el del almacén (documental: document-repositories.js).
    files.push(usesDocument(model) ? renderDocumentAdapter(model, entity) : renderAdapter(model, entity));
  }
  return files;
}

// ─── Clave natural ───────────────────────────────────────────────────────────

/**
 * El finder de la clave natural, resuelto contra los MIEMBROS del dominio: una clave que atraviesa
 * otro agregado (`naturalKey: [owner, slug]`) se busca por `ownerId`, que es lo que el agregado
 * guarda. Cada parámetro dice cómo se escribe su condición en la entidad ORM.
 */
export function naturalKeyFinder(model, entity) {
  return keyFinder(model, entity, entity.naturalKey ?? []);
}

/**
 * Los finders de la fila que OCUPA cada índice único condicionado (`indexes` con `when` sobre un campo
 * directo): como mucho una por clave, que es lo que el índice garantiza. La operación que releva la
 * busca aquí para retirarla antes de activar la nueva. El mismo criterio que keel-spring; no se repite
 * el de la clave natural si coincidieran.
 */
export function occupantFinders(model, entity) {
  const seen = new Set([naturalKeyFinder(model, entity)?.name].filter(Boolean));
  const finders = [];
  for (const index of partialUniqueIndexes(entity)) {
    if (!index.when?.field || index.when.field.includes('.')) continue;
    const finder = keyFinder(model, entity, [...index.fields, index.when.field]);
    if (!finder || seen.has(finder.name)) continue;
    seen.add(finder.name);
    finders.push({ ...finder, state: index.when.equals });
  }
  return finders;
}

/**
 * El finder de cada campo `unique` suelto de la raíz (`findByChecksum`): para comprobar la unicidad ANTES de un efecto
 * que la transacción no deshace. Lo escribieron a mano las tres corridas de asset-vault; mismo criterio que keel-spring
 * (`uniqueFieldFinders`): los campos con `uk_` propio de keel-core, sin repetir la clave natural ni un ocupante.
 */
export function uniqueFieldFinders(model, entity) {
  const seen = new Set([naturalKeyFinder(model, entity)?.name, ...occupantFinders(model, entity).map((f) => f.name)].filter(Boolean));
  const finders = [];
  for (const field of uniqueFields(entity)) {
    if (field.list) continue;
    const finder = keyFinder(model, entity, [field.name]);
    if (!finder || seen.has(finder.name)) continue;
    seen.add(finder.name);
    finders.push({ ...finder, field: field.name });
  }
  return finders;
}

/**
 * Las claves únicas GLOBALES de las hijas del agregado (`internalUniqueKeys` de keel-core): `existsBy<Campo>` en el puerto
 * de la raíz, para comprobarlas antes de un efecto que la transacción no deshace, como `uniqueFieldFinders` con las de la
 * raíz. Sin él, el agente lo escribía a mano en el puerto y el adaptador generados (corrida payment-dotnet,
 * `ExistsByRefundRequestId`). El mismo criterio que keel-spring, keel-dotnet y keel-go.
 */
/**
 * `findBy<Hija>Id` en el puerto de una raíz con hijas que tienen un plazo (DSL 2.26 sobre una hija, G46): el handler del
 * cronómetro solo tiene el id de la HIJA y carga la raíz por él (keel-core, `deadlines.js`, D3). Uno por hija.
 */
export function childDeadlineFinders(model, entity) {
  const seen = new Set();
  // Las hijas con un plazo (G46) y las que se leen acotadas (G55): las dos se cargan por la raíz con el id de la hija.
  return [...childDeadlinesOf(model, entity).map(({ owner }) => owner), ...childScopedOwners(model, entity.name)]
    .filter((owner) => !seen.has(owner.child.name) && seen.add(owner.child.name))
    .map((owner) => ({
      owner,
      name: rootByChildFinder(owner),
      param: `${owner.child.name.charAt(0).toLowerCase()}${owner.child.name.slice(1)}Id`,
      childId: owner.child.idField?.name ?? 'id',
      documentPath: childIdDocumentPath(model, owner)
    }));
}

export function internalUniqueFinders(model, entity) {
  if (!entity.isAggregateRoot) return [];
  const taken = new Set(
    [naturalKeyFinder(model, entity), ...occupantFinders(model, entity), ...uniqueFieldFinders(model, entity)].filter(Boolean).map((finder) => finder.name)
  );
  return internalUniqueKeys(model, entity)
    .map((key) => ({
      ...key,
      name: `existsBy${capitalize(key.field.name)}`,
      param: key.field.name,
      type: key.field.tsType.replace(/ \| null$/, ''),
      imports: typeImportsOf(key.field),
      property: key.shadow?.name ?? key.field.name,
      value: key.shadow ? `TextFold.${key.shadow.accents ? 'foldCaseAndAccents' : 'foldCase'}(${key.field.name})` : key.field.name
    }))
    .filter((finder) => !taken.has(finder.name));
}

/**
 * El finder de la clave natural POR LOTE (`findAllBy<Clave>In`): una consulta para una colección de claves en vez
 * de una por elemento. Cuándo hace falta lo decide keel-core (`naturalKeyBatchReason`), igual que para keel-spring:
 * una lista del mismo value type en la entrada, la copia de una réplica que lee una operación de listado (las
 * corridas de catalog lo escribieron a mano en los dos generadores) o el `over` del alcance por recurso.
 *
 * Más estrecho que el de keel-spring a propósito: una clave de UN campo escalar, sin pliegue y sin transformador
 * de columna. Con transformador (el uuid binario de MySQL), el `In(...)` de TypeORM podría no transformar sus
 * valores y la consulta no casaría nada sin dar error; mejor sin lote que un lote que devuelve vacío.
 */
const BATCHABLE_BASES = new Set(['string', 'text', 'int', 'long']);

export function naturalKeyBatchFinder(model, entity) {
  const reason = naturalKeyBatchReason(model, entity);
  if (!reason) return null;
  const finder = naturalKeyFinder(model, entity);
  if (!finder || finder.params.length !== 1) return null;
  const [param] = finder.params;
  const field = entity.fields.find((f) => f.name === param.name);
  if (!field || param.fold || field.kind === 'composite' || field.kind === 'enum' || !BATCHABLE_BASES.has(field.base)) return null;
  const plural = pluralize(param.name);
  return {
    reason,
    name: `findAllBy${capitalize(param.name)}In`,
    field,
    param,
    plural,
    signature: `${plural}: readonly ${param.type}[]`
  };
}

function keyFinder(model, entity, keys) {
  if (keys.length === 0) return null;
  const members = domainMembers(model, entity);
  const persisted = persistedMembers(model, entity);
  const params = keys.map((key) => {
    const member = members.find((m) => m.name === key || m.relation?.name === key);
    if (!member) return { name: key, type: 'string', where: [[key, key]], imports: [] };
    if (member.kind === 'externalRef') return { name: member.name, type: member.type.replace(/ \| null$/, ''), where: [[member.name, member.name]], imports: [] };
    const field = member.field;
    if (field?.kind === 'composite') {
      const vo = persisted.find((m) => m.kind === 'vo' && m.name === field.name);
      return {
        name: field.name,
        type: field.tsType,
        where: (vo?.subs ?? []).map((sub) => [sub.name, `${field.name}.${sub.voAccessor}`]),
        imports: [{ symbol: field.namedType, from: classPath(DIRS.valueObjects, field.namedType), type: true }]
      };
    }
    // Un campo con `compare: ignore-case` se busca por su SOMBRA plegada, que es lo que la unicidad indexa: por el
    // valor crudo, «Tools» no encontraría la categoría «tools» que el índice dice que ya existe (corrida catalog).
    // El puerto sigue recibiendo el valor tal cual; el pliegue lo hace el adaptador (`fold`).
    const shadow = keyShadow(field);
    if (shadow) return { name: field.name, type: field.tsType, where: [[shadow.name, `TextFold.${shadow.accents ? 'foldCaseAndAccents' : 'foldCase'}(${field.name})`]], imports: typeImportsOf(field), fold: true };
    return { name: field.name, type: field.tsType, where: [[field.name, field.name]], imports: typeImportsOf(field) };
  });
  return { name: `findBy${params.map((p) => capitalize(p.name)).join('And')}`, params };
}

function typeImportsOf(field) {
  const imports = (field.imports ?? []).filter((imp) => imp.from?.startsWith('src/')).map((imp) => ({ ...imp, type: true }));
  if (field.kind === 'enum' && field.namedType) imports.push({ symbol: field.namedType, from: classPath(DIRS.enums, field.namedType), type: true });
  return imports;
}

// ─── La credencial que resuelve al agregado (resolvedBy) ─────────────────────

/**
 * Los finders por ELEMENTO de una colección, cuando el diseño declara que un recurso tiene varias
 * credenciales: por HTTP (`security.authentication.callerIdentity.from.resolvedBy`) o por el broker
 * (`messaging.subscriptions.<E>.identity.resolvedBy`, DSL 2.17). La misma decisión que keel-spring: uno por
 * `Entidad.campo` distinto que nombre el diseño para ESTA entidad, y ninguno si no nombra ninguno. Sin él,
 * el finder de la clave natural resuelve solo la credencial que casualmente coincide con la clave, y las
 * demás acaban en un 403 en el camino feliz (corrida notification-mailer de keel-spring).
 */
export function credentialFinders(model, entity) {
  const declared = [
    model.security?.callerIdentity?.resolvedBy,
    ...(model.subscriptions ?? []).map((sub) => resolvedByOf(sub.identity?.resolvedBy))
  ].filter((resolved) => resolved && resolved.entity === entity.name);
  const seen = new Set();
  const finders = [];
  for (const resolved of declared) {
    if (seen.has(resolved.field)) continue;
    seen.add(resolved.field);
    const field = entity.fields.find((candidate) => candidate.name === resolved.field);
    if (!field || !field.list) continue;
    finders.push({ name: credentialFinderName(resolved.field), field, param: resolved.field.replace(/s$/, '') });
  }
  return finders;
}

/** El nombre del finder de `Entidad.campo`: el mismo que keel-spring, y el que nombran las notas al agente. */
export function credentialFinderName(field) {
  return `findBy${capitalize(field)}Containing`;
}

// ─── El puerto ───────────────────────────────────────────────────────────────

function pageBody() {
  return `/**
 * Paginación del puerto de persistencia, sin framework: el dominio la nombra y el adaptador la
 * resuelve. Es la misma semántica que el Pageable/Page de Spring Data que usa keel-spring: página
 * desde 0, el orden pedido y el desempate por id lo pone el adaptador.
 */

export type SortDirection = 'asc' | 'desc';

export interface SortOrder {
  /**
   * Propiedad por la que se ordena, como la nombra el contrato: la de la columna (\`name\`,
   * \`createdAt\`, \`priceAmount\` para un value object aplanado).
   */
  readonly property: string;
  readonly direction: SortDirection;
}

export interface Pageable {
  /** Página pedida, desde 0. */
  readonly page: number;
  /** Elementos por página, ya acotados al tope del diseño. */
  readonly size: number;
  /** Orden pedido, en orden de prioridad. Vacío: el que decida el adaptador (el id). */
  readonly sort: readonly SortOrder[];
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly size: number;
  readonly totalElements: number;
  readonly totalPages: number;
}

/**
 * La página de \`items\` dentro de \`pageable\`, de un total de filas. Sin elementos es la página vacía del contrato: cero
 * elementos y cero páginas, también fuera de rango, con el \`page\` y el \`size\` que se pidieron.
 */
export function pageOf<T>(items: readonly T[], pageable: Pageable, total: number): Page<T> {
  if (items.length === 0) return { items, page: pageable.page, size: pageable.size, totalElements: 0, totalPages: 0 };
  return { items, page: pageable.page, size: pageable.size, totalElements: total, totalPages: Math.ceil(total / pageable.size) };
}

/** La misma página con sus elementos transformados (la del dominio → la del contrato). */
export function mapPage<T, R>(page: Page<T>, map: (item: T) => R): Page<R> {
  return { ...page, items: page.items.map(map) };
}`;
}

function renderPort(model, entity) {
  const file = portPath(entity);
  const domainFile = classPath(entityDir(entity), entity.name);
  const imports = [{ symbol: entity.name, from: domainFile, type: true }];
  const id = entity.idField;
  const idType = id?.tsType ?? 'string';
  const methods = [`  abstract findById(${id?.name ?? 'id'}: ${idType}): Promise<${entity.name} | null>;`];
  // La carga que compara la versión (api.concurrency, D4): la de las raíces que escribe alguna escritura condicional.
  if (loadsExpecting(model, entity)) methods.push(loadExpectingPort(entity, id?.name ?? 'id', idType));
  // El borrado de una escritura condicional, con la versión cargada (G116).
  if (deletesLoaded(model, entity)) methods.push(deleteLoadedPort(entity));
  // La carga acotada (DSL 2.27, D5): por id o por la clave natural de la ruta (T7).
  methods.push(...readScopePortMethods(model, entity, imports));
  const idBatch = idBatchReason(model, entity);
  if (idBatch) {
    methods.push(
      `  /**
   * Las raíces de esos ids en UNA consulta: el orden no está garantizado y lo que no exista no aparece; quien llama
   * indexa por id. ${idBatch === 'embed' ? `La usa ${entity.name}RefResolver para el \`embed\` de una página` : idBatch === 'replica-listing' ? `La usa el byKeys(...) del lector de la copia, que lee un listado` : `La usa ${listedIdQueries(model, entity).map((op) => op.name).join(', ')}, que recibe la lista de ids`}:
   * leerlos en un bucle es una consulta por elemento.
   */
` + `  abstract findAllById(ids: readonly ${idType}[]): Promise<${entity.name}[]>;`
    );
  }
  for (const inverse of inverseFindersOf(model, entity.name)) {
    const ownerId = model.entities.find((candidate) => candidate.name === inverse.owner)?.idField;
    const ownerType = ownerId?.tsType ?? 'string';
    const param = `${inverse.relation}Id`;
    methods.push(
      `  /**
   * Las raíces cuya relación ${inverse.relation} apunta a ese ${inverse.owner}: la colección que su respuesta lleva y que el
   * agregado ${inverse.owner} no guarda. Una consulta, sea cual sea el número de filas.
   */
` + `  abstract ${inverse.finder}(${param}: ${ownerType}): Promise<${entity.name}[]>;`
    );
  }
  const finder = naturalKeyFinder(model, entity);
  if (finder) {
    for (const param of finder.params) imports.push(...param.imports);
    methods.push(
      `  /** El agregado por su clave natural (${entity.naturalKey.join(', ')}), o null. */\n` +
        `  abstract ${finder.name}(${finder.params.map((p) => `${p.name}: ${p.type}`).join(', ')}): Promise<${entity.name} | null>;`
    );
  }
  const batch = naturalKeyBatchFinder(model, entity);
  if (batch) {
    imports.push(...batch.param.imports);
    methods.push(
      `  /**
   * El mismo finder para una colección de ${batch.param.name}: UNA consulta en vez de una por elemento. ${
        batch.reason === 'replica-listing'
          ? 'Es la copia de una réplica y la lee una operación de listado: leerla en un bucle son N consultas por página.'
          : batch.reason === 'scope-claim'
            ? 'Es el recurso sobre el que se acota el acceso (scoping.over): el claim del token enumera los valores que el llamante puede ver.'
            : 'Alguna operación recibe esos valores en una lista acotada de su entrada.'
      }
   * El orden no está garantizado y lo que no exista no aparece: quien llama indexa lo que le vuelve.
   */
` + `  abstract ${batch.name}(${batch.signature}): Promise<${entity.name}[]>;`
    );
  }
  for (const occupant of occupantFinders(model, entity)) {
    for (const param of occupant.params) imports.push(...param.imports);
    methods.push(
      `  /**
   * La fila que OCUPA el índice único condicionado sobre '${occupant.state}': como mucho una por clave.
` +
        `   * La operación que releva la busca aquí para retirarla antes de activar la nueva.
   */
` +
        `  abstract ${occupant.name}(${occupant.params.map((p) => `${p.name}: ${p.type}`).join(', ')}): Promise<${entity.name} | null>;`
    );
  }
  for (const unique of uniqueFieldFinders(model, entity)) {
    for (const param of unique.params) imports.push(...param.imports);
    methods.push(
      `  /**
   * El ${entity.name} que ya tiene este ${unique.field}, que es único: para comprobarlo antes de un efecto que la
   * transacción no deshace. La carrera la sigue arbitrando la constraint.
   */
` + `  abstract ${unique.name}(${unique.params.map((p) => `${p.name}: ${p.type}`).join(', ')}): Promise<${entity.name} | null>;`
    );
  }
  for (const page of childPages(model, entity.name)) {
    const child = page.owner.child.name;
    imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true }, { symbol: child, from: classPath(DIRS.entities, child), type: true });
    methods.push(
      `  /**
   * La página de los ${child} de un ${entity.name} (${page.operations.join(', ')}): con el orden del Pageable —el del diseño si
   * el cliente no pide otro— y el desempate por id, y el total de las suyas. G60.
   */
` + `  abstract ${page.method}(${decapitalize(entity.name)}Id: string, pageable: Pageable): Promise<Page<${child}>>;`
    );
  }
  for (const child of childDeadlineFinders(model, entity)) {
    methods.push(
      `  /**
   * El ${entity.name} que contiene el ${child.owner.child.name} con este id: lo usan el plazo de la hija (el cronómetro
   * solo tiene su id) y la lectura acotada de la hija, que la carga por la raíz.
   */
` + `  abstract ${child.name}(${child.param}: string): Promise<${entity.name} | null>;`
    );
  }
  for (const exists of internalUniqueFinders(model, entity)) {
    imports.push(...exists.imports);
    methods.push(
      `  /**
   * ¿Hay ya un ${exists.entity.name} con este ${exists.field.name}, en cualquier ${entity.name}? Es único en todos: para
   * comprobarlo antes de un efecto que la transacción no deshace. La carrera la sigue arbitrando la constraint.
   */
` + `  abstract ${exists.name}(${exists.param}: ${exists.type}): Promise<boolean>;`
    );
  }
  for (const credential of credentialFinders(model, entity)) {
    methods.push(
      `  /**
   * Resuelve el agregado a partir de UNA de sus credenciales: el diseño declara que un mismo ${entity.name} tiene
   * varias (resolvedBy: ${entity.name}.${credential.field.name}), así que la del token o la del mensaje no tiene por qué
   * ser su clave natural. Buscar por la clave natural resolvería solo una de ellas: un 403 en el camino feliz.
   */
  abstract ${credential.name}(${credential.param}: string): Promise<${entity.name} | null>;`
    );
  }
  // Un listado acotado (DSL 2.27) no da el list(pageable) sin scope: la única puerta paginada es su finder.
  if (listsUnscoped(model, entity)) {
    imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true });
    methods.push(`  /** Una página de agregados, en el orden pedido y con el id como desempate. */\n  abstract list(pageable: Pageable): Promise<Page<${entity.name}>>;`);
  }
  // Los finders de las búsquedas con todos sus inputs enlazados (DSL 2.22, keel-core/gen/query-filters.js).
  const finderParts = portFinderParts(model, entity, imports);
  methods.push(...finderParts.methods);
  if (finderParts.methods.length > 0) imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true });
  // Los reclamos de los barridos que sacan filas de esta raíz (incremento 10c).
  methods.push(...portClaimMethods(model, entity));
  // La guarda de un efecto irreversible (mail.sentBy con estado en vuelo, incremento 12e).
  methods.push(...portGuardMethods(model, entity, idType, id?.name ?? 'id'));
  // Los reclamos de los barridos de reconciliación que la esperan (incremento 11c).
  methods.push(...portReconciliationMethods(model, entity));
  // El reclamo del barrido de pagos (G11 de la corrida payment de prueba-gelsa): lo escribía el agente.
  methods.push(...paymentSweepClaim.portMethods(model, entity));
  methods.push(
    `  /**\n   * Guarda el agregado entero (sus entidades internas y sus listas) y devuelve lo guardado. Con\n   * bloqueo optimista, una versión obsoleta sale como conflicto de concurrencia.\n   */\n  abstract save(entity: ${entity.name}): Promise<${entity.name}>;`,
    lifecycle.deletePortMethod(model, entity, id?.name ?? 'id', idType)
  );
  // La restauración de un borrado lógico (DSL 2.28, D6): la borrada por su clave y la restauración por id.
  methods.push(...lifecycle.restorePortMethods(model, entity, id?.name ?? 'id', idType, finder, imports));
  // El historial de cambios (DSL 2.29, D7): su lectura carga la raíz como su ficha.
  methods.push(...history.historyPortMethods(model, entity, imports));
  const body = `${finderParts.declarations.map((declaration) => `${declaration}\n\n`).join('')}/**
 * Puerto de persistencia del agregado ${entity.name}. Clase abstracta y no interfaz: sirve también de
 * token de inyección, sin que el dominio importe nada del framework. El adaptador vive en
 * infrastructure/persistence/repositories.
 */
export abstract class ${portClass(entity)} {
${methods.join('\n\n')}
}`;
  return { path: file, content: tsModule(file, imports, body) };
}

// ─── El adaptador ────────────────────────────────────────────────────────────

/** Las relaciones que se cargan con la raíz: el árbol del agregado, listas incluidas. */
export function relationsTree(model, entity, seen = new Set([entity.name])) {
  const tree = {};
  for (const member of persistedMembers(model, entity)) {
    if (member.kind === 'elementCollection') tree[member.name] = true;
    else if ((member.kind === 'relationMany' || member.kind === 'relationOne') && !member.relation.backReference && member.relation.cardinality !== 'many-to-many') {
      const child = model.entities.find((candidate) => candidate.name === member.relation.entity);
      if (!child || seen.has(child.name)) continue;
      const nested = relationsTree(model, child, new Set([...seen, child.name]));
      tree[member.name] = Object.keys(nested).length > 0 ? nested : true;
    }
  }
  return tree;
}

function literal(tree) {
  const entries = Object.entries(tree).map(([key, value]) => `${key}: ${value === true ? 'true' : literal(value)}`);
  return `{ ${entries.join(', ')} }`;
}

function renderAdapter(model, entity) {
  const file = adapterPath(entity);
  const involved = collectInternalEntities(model, entity).filter((candidate) => candidate.persisted);
  const imports = [
    { symbol: 'Inject', from: '@nestjs/common' },
    { symbol: 'Injectable', from: '@nestjs/common' },
    { symbol: 'EntityManager', from: 'typeorm', type: true },
    { symbol: portClass(entity), from: portPath(entity) },
    { symbol: 'TransactionContext', from: TRANSACTION_CONTEXT_TS }
  ];
  for (const candidate of involved) {
    imports.push({ symbol: candidate.name, from: classPath(entityDir(candidate), candidate.name) });
    imports.push({ symbol: ormClass(candidate.name), from: ormPath(candidate.name) });
  }
  const mappers = [];
  const helpers = new Set();
  for (const candidate of involved) {
    mappers.push(toDomainFunction(model, candidate, imports, helpers));
    mappers.push(toOrmFunction(model, candidate, entity, imports, helpers));
  }

  const id = entity.idField;
  const idName = id?.name ?? 'id';
  const idType = id?.tsType ?? 'string';
  const relations = relationsTree(model, entity);
  const hasRelations = Object.keys(relations).length > 0;
  const findOptions = (where) => `{ where: ${where}${hasRelations ? ', relations: RELATIONS' : ''} }`;
  // Las lecturas VIVAS (DSL 2.28, D2): con borrado lógico, toda carga y todo listado del puerto deja fuera lo borrado.
  // findAllById no: es la lectura por referencia, y una raíz borrada sigue siendo historia de quien la referencia (D3).
  const liveOptions = (where) => findOptions(lifecycle.liveWhere(entity, where, imports));
  const methods = [];

  methods.push(`  async findById(${idName}: ${idType}): Promise<${entity.name} | null> {
    const found = await this.manager.findOne(${ormClass(entity.name)}, ${liveOptions(`{ ${idName} }`)});
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  if (loadsExpecting(model, entity)) {
    imports.push({ symbol: 'PreconditionFailedException', from: PRECONDITION_FAILED_TS });
    methods.push(loadExpectingAdapter(entity, idName, idType));
  }
  if (idBatchReason(model, entity)) {
    // `In(...)`: TypeORM aplica el transformador de la columna a cada valor (el uuid binario de MySQL); lo mide db-check.
    imports.push({ symbol: 'In', from: 'typeorm' });
    methods.push(`  async findAllById(ids: readonly ${idType}[]): Promise<${entity.name}[]> {
    if (ids.length === 0) return [];
    const found = await this.manager.find(${ormClass(entity.name)}, ${findOptions(`{ ${idName}: In([...ids]) }`)});
    return found.map(toDomain${entity.name});
  }`);
  }
  for (const inverse of inverseFindersOf(model, entity.name)) {
    const ownerId = model.entities.find((candidate) => candidate.name === inverse.owner)?.idField;
    const ownerType = ownerId?.tsType ?? 'string';
    const param = `${inverse.relation}Id`;
    methods.push(`  async ${inverse.finder}(${param}: ${ownerType}): Promise<${entity.name}[]> {
    const found = await this.manager.find(${ormClass(entity.name)}, ${liveOptions(`{ ${param} }`)});
    return found.map(toDomain${entity.name});
  }`);
  }

  const finder = naturalKeyFinder(model, entity);
  if (finder) {
    for (const param of finder.params) imports.push(...param.imports, ...(param.fold ? [{ symbol: 'TextFold', from: TEXT_FOLD_TS }] : []));
    const where = finder.params.flatMap((param) => param.where.map(([prop, expr]) => (prop === expr ? prop : `${prop}: ${expr}`)));
    methods.push(`  async ${finder.name}(${finder.params.map((p) => `${p.name}: ${p.type}`).join(', ')}): Promise<${entity.name} | null> {
    const found = await this.manager.findOne(${ormClass(entity.name)}, ${liveOptions(`{ ${where.join(', ')} }`)});
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  }

  const batch = naturalKeyBatchFinder(model, entity);
  if (batch) {
    imports.push(...batch.param.imports, { symbol: 'In', from: 'typeorm' });
    methods.push(`  async ${batch.name}(${batch.signature}): Promise<${entity.name}[]> {
    if (${batch.plural}.length === 0) return [];
    const found = await this.manager.find(${ormClass(entity.name)}, ${liveOptions(`{ ${batch.param.name}: In([...${batch.plural}]) }`)});
    return found.map(toDomain${entity.name});
  }`);
  }

  for (const occupant of [...occupantFinders(model, entity), ...uniqueFieldFinders(model, entity)]) {
    for (const param of occupant.params) imports.push(...param.imports, ...(param.fold ? [{ symbol: 'TextFold', from: TEXT_FOLD_TS }] : []));
    const where = occupant.params.flatMap((param) => param.where.map(([prop, expr]) => (prop === expr ? prop : `${prop}: ${expr}`)));
    methods.push(`  async ${occupant.name}(${occupant.params.map((p) => `${p.name}: ${p.type}`).join(', ')}): Promise<${entity.name} | null> {
    const found = await this.manager.findOne(${ormClass(entity.name)}, ${liveOptions(`{ ${where.join(', ')} }`)});
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  }

  for (const page of childPages(model, entity.name)) {
    const child = page.owner.child.name;
    const childOrm = ormClass(child);
    const fk = fkProperty(backReferenceTo(model, child, entity.name) ?? `${decapitalize(entity.name)}Owner`);
    const rootId = `${decapitalize(entity.name)}Id`;
    const idName = page.owner.child.idField?.name ?? 'id';
    // G62: la hija viene con lo suyo (sus listas en sus tablas), como cuando se carga con la raíz.
    const childTree = relationsTree(model, page.owner.child);
    const childRelations = Object.keys(childTree).length > 0 ? `
      relations: ${literal(childTree)},` : '';
    imports.push(
      { symbol: childOrm, from: ormPath(child) },
      { symbol: 'Page', from: PAGE_TS, type: true },
      { symbol: 'Pageable', from: PAGE_TS, type: true },
      { symbol: 'pageOf', from: PAGE_TS },
      { symbol: 'FindOptionsOrder', from: 'typeorm', type: true },
      { symbol: child, from: classPath(DIRS.entities, child), type: true }
    );
    // G60: la página de las hijas en SU tabla, por la clave foránea de su raíz; el orden del Pageable más el desempate por id.
    methods.push(`  async ${page.method}(${rootId}: string, pageable: Pageable): Promise<Page<${child}>> {
    const order: Record<string, 'ASC' | 'DESC'> = {};
    for (const { property, direction } of pageable.sort) order[property] ??= direction === 'desc' ? 'DESC' : 'ASC';
    order[${tsString(idName)}] ??= 'ASC';
    const [rows, total] = await this.manager.findAndCount(${childOrm}, {
      where: { ${fk}: ${rootId} },${childRelations}
      order: order as FindOptionsOrder<${childOrm}>,
      skip: pageable.page * pageable.size,
      take: pageable.size
    });
    return pageOf(rows.map(toDomain${child}), pageable, total);
  }`);
  }

  for (const child of childDeadlineFinders(model, entity)) {
    const childOrm = ormClass(child.owner.child.name);
    imports.push({ symbol: childOrm, from: ormPath(child.owner.child.name) });
    const fk = fkProperty(backReferenceTo(model, child.owner.child.name, entity.name) ?? `${decapitalize(entity.name)}Owner`);
    // La hija se busca en SU tabla y la raíz se carga ENTERA por su id: filtrar la raíz por la hija cargaría la colección
    // recortada a esa hija.
    methods.push(`  async ${child.name}(${child.param}: string): Promise<${entity.name} | null> {
    const child = await this.manager.findOne(${childOrm}, { where: { ${child.childId}: ${child.param} }, select: { ${child.childId}: true, ${fk}: true } });
    return child?.${fk} == null ? null : this.findById(child.${fk});
  }`);
  }

  for (const exists of internalUniqueFinders(model, entity)) {
    imports.push(...exists.imports, { symbol: ormClass(exists.entity.name), from: ormPath(exists.entity.name) });
    if (exists.shadow) imports.push({ symbol: 'TextFold', from: TEXT_FOLD_TS });
    // Sobre la tabla de la HIJA: la clave es única en todas las raíces, así que la vida de la raíz no cuenta.
    methods.push(`  async ${exists.name}(${exists.param}: ${exists.type}): Promise<boolean> {
    return this.manager.exists(${ormClass(exists.entity.name)}, { where: { ${exists.property === exists.value ? exists.property : `${exists.property}: ${exists.value}`} } });
  }`);
  }

  for (const credential of credentialFinders(model, entity)) {
    const member = persistedMembers(model, entity).find((m) => m.kind === 'elementCollection' && m.name === credential.field.name);
    const element = elementClass(entity, member);
    imports.push({ symbol: element, from: ormPath(entity.name) });
    methods.push(`  async ${credential.name}(${credential.param}: string): Promise<${entity.name} | null> {
    // La credencial vive en la tabla de elementos de la lista: se busca ahí al dueño y se carga el agregado
    // ENTERO por su id (filtrar la raíz por un elemento cargaría la lista recortada a ese elemento).
    const owner = await this.manager.findOne(${element}, { where: { value: ${credential.param} } });
    return owner == null ? null : this.findById(owner.ownerId);
  }`);
  }
  if (listsUnscoped(model, entity)) {
    imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true }, { symbol: 'pageOf', from: PAGE_TS });
    imports.push({ symbol: 'FindOptionsOrder', from: 'typeorm', type: true });
    methods.push(`  async list(pageable: Pageable): Promise<Page<${entity.name}>> {
    const [rows, total] = await this.manager.findAndCount(${ormClass(entity.name)}, {
      ${lifecycle.lifecycleOf(model, entity)?.logical ? `where: ${lifecycle.liveWhere(entity, '{}', imports)},\n      ` : ''}${hasRelations ? 'relations: RELATIONS,\n      ' : ''}order: withStableOrder(pageable),
      skip: pageable.page * pageable.size,
      take: pageable.size
    });
    return pageOf(rows.map(toDomain${entity.name}), pageable, total);
  }`);
  }

  // Los finders de las búsquedas (DSL 2.22): los filtros del diseño sobre la entidad ORM, y solo esos.
  const finders = relationalFinderMethods(model, entity, imports, { ormClass: ormClass(entity.name), hasRelations, pageTs: PAGE_TS, textFold: TEXT_FOLD_TS, likePattern: LIKE_PATTERN_TS });
  if (finders.length > 0) {
    imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true }, { symbol: 'FindOptionsOrder', from: 'typeorm', type: true });
    for (const finder of entityFinders(model, entity)) imports.push(...(finder.criteria.length > 0 ? [{ symbol: finder.filterType, from: portPath(entity), type: true }] : []));
  }
  methods.push(...finders);
  // La lectura acotada (DSL 2.27): las cargas y el predicado que los finders acotados suman a su where.
  methods.push(...readScopeRelationalMethods(model, entity, imports, { ormClass, ormPath }));

  methods.push(...adapterClaimMethods(model, entity, imports, findOptions));
  methods.push(...adapterGuardMethods(model, entity, imports, findOptions, idType, idName));
  methods.push(...adapterReconciliationMethods(model, entity, imports, findOptions));
  methods.push(...paymentSweepClaim.adapterMethods(model, entity, imports, findOptions));
  methods.push(saveMethod(model, entity, imports));
  // Con borrado lógico (DSL 2.28), deleteById MARCA, y la restauración y la carga de la borrada van con él.
  const keyWhere = finder ? `{ ${finder.params.flatMap((param) => param.where.map(([prop, expr]) => (prop === expr ? prop : `${prop}: ${expr}`))).join(', ')} }` : null;
  methods.push(
    ...(lifecycle.relationalAdapterMethods(model, entity, { idName, idType, orm: ormClass(entity.name), relations: hasRelations, keyFinder: finder, imports, keyWhere }) ?? [
      history.recordsHistory(entity)
        ? `  async deleteById(${idName}: ${idType}): Promise<void> {
    await this.transactions.inTransaction(async (manager) => {
      // Se carga y se borra el GRAFO: las filas de las hijas y de las listas van antes que la raíz.
      const found = await manager.findOne(${ormClass(entity.name)}, ${findOptions(`{ ${idName} }`)});
      if (found == null) return;
      await manager.remove(found);
${history.historyRecordLine(entity, 'deleted', idName, imports, '      ')}    });
  }`
        : `  async deleteById(${idName}: ${idType}): Promise<void> {
    await this.transactions.inTransaction(async (manager) => {
      // Se carga y se borra el GRAFO: las filas de las hijas y de las listas van antes que la raíz.
      const found = await manager.findOne(${ormClass(entity.name)}, ${findOptions(`{ ${idName} }`)});
      if (found != null) await manager.remove(found);
    });
  }`
    ]),
    // El historial de cambios (DSL 2.29): la lectura (D7) y lo que save necesita para escribir su entrada (D2, D3).
    ...history.historyReadMethods(model, entity, imports),
    ...history.historyAdapterHelpers(model, entity, imports)
  );
  if (deletesLoaded(model, entity)) {
    imports.push({ symbol: 'OptimisticLockConflict', from: PERSISTENCE_ERRORS_TS }, { symbol: 'asContractError', from: PERSISTENCE_ERRORS_TS });
    methods.push(
      deleteLoadedRelational(entity, {
        orm: ormClass(entity.name),
        idName,
        versionProp: entity.declaresLockVersion ? 'lockVersion' : LOCK_VERSION.field,
        versionColumn: LOCK_VERSION.column
      })
    );
  }

  const sortable = sortableProperties(model, entity);
  const body = `${hasRelations ? `/** El agregado entero: lo que se carga con la raíz y se borra con ella. */\nconst RELATIONS = ${literal(relations)} as const;\n\n` : ''}${isPaginated(model, entity) || entityFinders(model, entity).length > 0 ? stableOrderHelper(entity, sortable) : ''}${sortConstants(model, entity, imports, PAGE_TS)}${readScopeRelationalHelpers(model, entity)}/**
 * Adaptador del puerto ${portClass(entity)} sobre TypeORM. Toma el EntityManager de la transacción
 * abierta (la abre el UseCaseMediator); sin ella, cada lectura va sola y cada escritura abre la suya.
 */
@Injectable()
export class ${adapterClass(entity)} extends ${portClass(entity)} {
${constructorOf(model, entity, imports)}

  private get manager(): EntityManager {
    return this.transactions.manager();
  }

${methods.join('\n\n')}
}

// ─── Mapeo dominio ↔ ORM ─────────────────────────────────────────────────────

${mappers.join('\n\n')}${[...helpers].length > 0 ? `\n\n${[...helpers].join('\n\n')}` : ''}`;
  return { path: file, content: tsModule(file, imports, body) };
}

/**
 * Las propiedades por las que se puede ordenar un listado: las columnas de la raíz con el nombre que
 * les da la entidad de persistencia (un value object aplanado es `priceAmount`, un campo plegado
 * ordena por su sombra). Es lo que acepta el `?sort=` de keel-spring, que ordena por las propiedades
 * de su entidad JPA, y lo que el diseño escribe en su orden por defecto (`output.sort`).
 */
function sortableProperties(model, entity) {
  const props = [];
  for (const member of persistedMembers(model, entity)) {
    if (member.kind === 'scalar') {
      props.push(member.name);
      if (member.folded) props.push(member.folded.name);
      if (member.ranked) props.push(member.ranked.name);
    } else if (member.kind === 'externalRef') props.push(member.name);
    else if (member.kind === 'vo') for (const sub of member.subs) if (sub.subKind !== 'composite') props.push(sub.name);
  }
  if (entity.auditTimestamps === 'all') props.push('createdAt', 'updatedAt');
  return props;
}

function stableOrderHelper(entity, sortable) {
  const idName = entity.idField?.name ?? 'id';
  return `/** Las propiedades por las que se puede ordenar: las de la entidad de persistencia. */
const SORTABLE = new Set<string>([${sortable.map(tsString).join(', ')}]);

/**
 * El orden pedido más el id como último criterio si no está ya: sin desempate, dos páginas
 * consecutivas pueden repetir una fila y omitir otra, porque cuando el ORDER BY empata el motor no
 * promete un orden estable entre consultas. Una propiedad que no existe es un error, como la
 * PropertyReferenceException de Spring Data.
 */
function withStableOrder(pageable: Pageable): FindOptionsOrder<${ormClass(entity.name)}> {
  const order: Record<string, 'ASC' | 'DESC'> = {};
  for (const { property, direction } of pageable.sort) {
    if (!SORTABLE.has(property)) throw new Error(\`No existe la propiedad '\${property}' para ordenar ${entity.name}\`);
    order[property] ??= direction === 'desc' ? 'DESC' : 'ASC';
  }
  order[${tsString(idName)}] ??= 'ASC';
  return order as FindOptionsOrder<${ormClass(entity.name)}>;
}

`;
}

/**
 * El constructor del adaptador: la transacción; si la raíz emite eventos y hay mensajería, el puente de
 * integración al que los entrega; y si algún barrido la reclama, la configuración de los barridos (y los
 * parámetros del servicio, si un rescate lee de ellos su plazo).
 */
export function constructorOf(model, entity, imports) {
  const deps = [{ token: 'TransactionContext', name: 'transactions', type: 'TransactionContext' }];
  if (emitsDomainEvents(model, entity)) {
    imports.push({ symbol: bridgeClass(model), from: bridgePath(model) });
    deps.push({ token: bridgeClass(model), name: 'events', type: bridgeClass(model) });
  }
  // El almacén del cronómetro y los plazos vigentes (DSL 2.26) van los últimos: el adaptador arma al guardar.
  // La ventana de una restauración que lee un parámetro del servicio (DSL 2.28), antes del cronómetro.
  const lifecycleDeps = lifecycle.lifecycleDependencies(model, entity, { parametersClass: parametersClass(model), parametersPath: parametersPath(model) })
    .filter((dep) => !claimDependencies(model, entity).some((other) => other.name === dep.name));
  // El almacén del historial (DSL 2.29), detrás de todos: lo escriben save, deleteById y restore.
  for (const dep of [...claimDependencies(model, entity), ...reconciliationDependencies(model, entity), ...lifecycleDeps, ...armingDependencies(model, entity), ...history.historyDependency(entity)]) {
    imports.push(...dep.imports);
    deps.push(dep);
  }
  if (deps.length === 1) {
    return `  constructor(@Inject(TransactionContext) private readonly transactions: TransactionContext) {
    super();
  }`;
  }
  return `  constructor(
${deps.map((dep) => `    @Inject(${dep.token}) private readonly ${dep.name}: ${dep.type}`).join(',\n')}
  ) {
    super();
  }`;
}

/** ¿La raíz emite eventos que salen por el puente? */
export function emitsDomainEvents(model, entity) {
  return usesBridge(model) && (model.events ?? []).some((event) => event.aggregates.includes(entity.name));
}

function saveMethod(model, entity, imports) {
  const versioned = entity.usesOptimisticLocking;
  const versionProp = entity.declaresLockVersion ? 'lockVersion' : LOCK_VERSION.field;
  const idName = entity.idField?.name ?? 'id';
  const audits = auditStamps(model, entity);
  const lines = [...saveGuardLine(entity), `      const orm = toOrm${entity.name}(entity);`];
  if (audits.some((line) => line.includes('now;'))) lines.push('      const now = new Date();');
  if (audits.some((line) => line.includes('actor;'))) {
    imports.push({ symbol: 'currentActor', from: AUDIT_ACTOR_TS });
    lines.push('      const actor = currentActor();');
  }
  lines.push(...audits.map((line) => `      ${line}`));
  if (versioned) {
    imports.push({ symbol: 'OptimisticLockConflict', from: PERSISTENCE_ERRORS_TS });
    lines.push(`      const expected = entity.${versionProp};
      if (expected == null) {
        // Agregado nuevo: nace con la versión 0, como el @Version de JPA al persistir.
        orm.${versionProp} = 0;
      } else {
        // Sube la versión SOLO si sigue siendo la que el agregado leyó; el UPDATE además bloquea la
        // fila hasta el commit. Cero filas: otra escritura ganó (o la borró), y reaplicar esta
        // reharía en silencio una intención obsoleta.
        const bumped = await manager
          .createQueryBuilder()
          .update(${ormClass(entity.name)})
          .set({ ${versionProp}: () => '${LOCK_VERSION.column} + 1' })
          .where({ ${idName}: entity.${idName}, ${versionProp}: expected })
          .execute();
        if (!bumped.affected) throw new OptimisticLockConflict(${tsString(entity.name)}, String(entity.${idName}));
        orm.${versionProp} = Number(expected) + 1;
      }`);
  }
  // Los eventos que la raíz acumuló: sin capa de mensajería no hay quién los escuche (llega con el
  // incremento 9), pero se vacían igual para que el buffer no crezca con cada escritura.
  const emitsEvents = (model.events ?? []).some((event) => event.aggregates.includes(entity.name));
  // El armado del plazo (DSL 2.26): el estado que la fila tenía ANTES de este save dice si la entidad ENTRA en el estado.
  // Se lee tras subir la versión (la fila ya está bloqueada) y dentro de la transacción del caso de uso.
  const lifecycleField = entity.lifecycle?.field;
  const arming = entity.lifecycle ? adapterArming(model, entity, imports, `previous?.${lifecycleField}`) : null;
  if (arming) {
    lines.push(`      const previous = await manager.findOne(${ormClass(entity.name)}, { where: { ${idName}: entity.${idName} }, select: { ${idName}: true, ${lifecycleField}: true } });`);
  }
  // El armado de los plazos de las HIJAS (G46): la raíz guardada, con sus hijas, leída en esta misma transacción.
  const childRelations = Object.keys(relationsTree(model, entity)).length > 0 ? `, relations: ${literal(relationsTree(model, entity))}` : '';
  const childArmed = childArming(
    model,
    entity,
    imports,
    `await manager.findOne(${ormClass(entity.name)}, { where: { ${idName}: entity.${idName} }${childRelations} }).then((row) => (row == null ? null : toDomain${entity.name}(row)))`
  );
  if (childArmed) lines.push(childArmed.before);
  // El historial (DSL 2.29, T1): lo que había, LEÍDO antes de escribir —TypeORM no tiene entidad gestionada—, tras subir
  // la versión (la fila ya está bloqueada) y dentro de la misma transacción.
  const recorded = history.recordsHistory(entity);
  if (recorded) {
    const relations = Object.keys(relationsTree(model, entity)).length > 0 ? `, relations: ${literal(relationsTree(model, entity))}` : '';
    lines.push(`      const historyRow = await manager.findOne(${ormClass(entity.name)}, { where: { ${idName}: entity.${idName} }${relations} });`);
  }
  lines.push(...childReliefLines(model, entity, imports));
  lines.push(`      const saved = await manager.save(${ormClass(entity.name)}, orm);`);
  if (arming) lines.push(arming);
  if (childArmed) lines.push(childArmed.after);
  if (emitsEvents && usesBridge(model)) {
    // Los eventos que la raíz acumuló salen por el puente DENTRO de esta transacción: con outbox, la fila
    // y el cambio confirman o revierten juntos; con best-effort, se publican tras el commit.
    lines.push('      await this.events.publish(entity.pullDomainEvents());');
  } else if (emitsEvents) {
    // Sin capa de mensajería nadie los escucha, pero se vacían igual para que el buffer no crezca.
    lines.push('      entity.pullDomainEvents();');
  }
  if (recorded) {
    lines.push(`      const result = toDomain${entity.name}(saved);
      await this.recordSave(historyRow == null ? null : this.historySnapshot(toDomain${entity.name}(historyRow)), result);
      return result;`);
  } else {
    lines.push(`      return toDomain${entity.name}(saved);`);
  }
  // La copia local de una dependencia replicada se guarda en su PROPIA transacción (el REQUIRES_NEW de keel-spring):
  // a este save se llega también desde la hidratación del lector (onMiss: fetch), que corre dentro de una consulta
  // de solo lectura. Contrapartida deliberada: la copia queda confirmada aunque la lectura falle después.
  const open = entity.replicaOf ? 'inNewTransaction' : 'inTransaction';
  imports.push({ symbol: 'asContractError', from: PERSISTENCE_ERRORS_TS });
  // `translate`: si este save ABRE la transacción (un handler despachado sin ella), la carrera perdida sale ya como el
  // error del diseño —la clave natural, la versión— y el handler la captura sin bajar a la infraestructura (corrida
  // payment-nest: el agente añadió `trySave` al puerto para poder hacerlo). Unido a la del mediator, no cambia nada.
  return `  async save(entity: ${entity.name}): Promise<${entity.name}> {
    return this.transactions.${open}(async (manager) => {
${lines.join('\n')}
    }, { translate: asContractError });
  }`;
}

// `childReliefs` es neutral (keel-core/gen/relational.js): la reexporta para db-check.
export { childReliefs };

/**
 * El RELEVO de un índice único condicionado sobre una hija: antes del save en cascada, las hijas que SALEN de la
 * condición la dejan en la base. TypeORM inserta las hijas nuevas antes de actualizar las que ya existían, y un índice
 * parcial se comprueba por fila y no se puede diferir: sin esto, cambiar el medio preferente o la versión activa
 * dentro del agregado muere con el error de unicidad del diseño en el camino feliz (corrida payment-nest, FL-MTH-003,
 * donde el agente lo escribió a mano). Una hija nueva o que sigue dentro de la condición no toca ninguna fila.
 */
function childReliefLines(model, entity, imports) {
  return childReliefs(model, entity).map((relief) => {
    const { collection, child, idName, field, stored } = relief;
    // El valor tal como lo guarda el ORM: la CONSTANTE de un enum (storedWhenValue), un booleano o un número a pelo. El
    // enum va CUALIFICADO: la columna del ORM tiene el tipo del enum, y compararla con su literal no compila (TS2367;
    // corrida notifications-nest, 2026-12-04, G32).
    const declared = child.fields.find((candidate) => candidate.name === field);
    const { code: inside, imports: needed } = TS_PROJECTION.valueLiteral(declared, stored, { model });
    imports.push(...needed);
    // TypeORM inserta las hijas nuevas antes de actualizar las que ya existían.
    return `      // ${childReliefNote(relief)}
      for (const child of orm.${collection} ?? []) {
        if (child.${field} === ${inside}) continue;
        await manager.createQueryBuilder().update(${ormClass(child.name)}).set({ ${field}: child.${field} }).where({ ${idName}: child.${idName}, ${field}: ${inside} }).execute();
      }`;
  });
}

/** Las líneas que estampan la auditoría en la raíz y sus hijas al guardar. */
function auditStamps(model, entity) {
  const lines = [];
  const stamp = (target, axis) => {
    if (axis === 'createdAt') lines.push(`${target}.createdAt ??= now;`);
    else lines.push(`${target}.updatedAt = now;`);
  };
  const involved = collectInternalEntities(model, entity).filter((candidate) => candidate.persisted);
  for (const candidate of involved) {
    const ts = candidate.auditTimestamps;
    const by = candidate.auditAuthorship;
    const hasCreated = ts === 'all' || (ts === 'declared' && candidate.fields.some((field) => field.name === 'createdAt'));
    const hasUpdated = ts === 'all' || (ts === 'declared' && candidate.fields.some((field) => field.name === 'updatedAt'));
    // La autoría (13h): `createdBy` no cambia después de nacer y `updatedBy` se estampa en cada escritura, como
    // @CreatedBy/@LastModifiedBy; el actor es el de currentActor() (audit-actor.ts). La autoría vacía es AUSENTE (`||=`):
    // el dominio no conoce al llamante y en el alta la deja en '' (domain-modeling.md); con `??=` se guardaba ese ''.
    const hasCreatedBy = by === 'all' || (by === 'declared' && candidate.fields.some((field) => field.name === 'createdBy'));
    const hasUpdatedBy = by === 'all' || (by === 'declared' && candidate.fields.some((field) => field.name === 'updatedBy'));
    if (candidate === entity) {
      if (hasCreated) stamp('orm', 'createdAt');
      if (hasUpdated) stamp('orm', 'updatedAt');
      if (hasCreatedBy) lines.push('orm.createdBy ||= actor;');
      if (hasUpdatedBy) lines.push('orm.updatedBy = actor;');
    } else {
      const path = pathTo(model, entity, candidate);
      if (!path) continue;
      const parts = [];
      if (hasCreated) parts.push('child.createdAt ??= now;');
      if (hasUpdated) parts.push('child.updatedAt = now;');
      if (hasCreatedBy) parts.push('child.createdBy ||= actor;');
      if (hasUpdatedBy) parts.push('child.updatedBy = actor;');
      if (parts.length > 0) lines.push(`for (const child of ${walk(path)}) { ${parts.join(' ')} }`);
    }
  }
  return lines;
}

/** El camino de relaciones de la raíz a una entidad interna. */
function pathTo(model, from, target, seen = new Set()) {
  for (const relation of from.relations ?? []) {
    if (!relation.internal || relation.backReference || seen.has(relation.entity)) continue;
    const next = model.entities.find((candidate) => candidate.name === relation.entity);
    if (!next) continue;
    const toMany = relation.cardinality === 'one-to-many' || relation.cardinality === 'many-to-many';
    if (next === target) return [{ name: relation.name, toMany }];
    const rest = pathTo(model, next, target, new Set([...seen, from.name]));
    if (rest) return [{ name: relation.name, toMany }, ...rest];
  }
  return null;
}

/** Las instancias ORM de una entidad interna, recorriendo el camino desde la raíz. */
function walk(path) {
  const step = (source, { name, toMany }) => (toMany ? `(${source}.${name} ?? [])` : `[${source}.${name}].filter((node) => node != null)`);
  return path.reduce(
    (expr, current, index) => (index === 0 ? step('orm', current) : `${expr}.flatMap((node) => ${step('node', current)})`),
    ''
  );
}

// ─── toDomain ────────────────────────────────────────────────────────────────

function toDomainFunction(model, entity, imports, helpers) {
  const persisted = persistedMembers(model, entity);
  const state = [];
  for (const member of domainMembers(model, entity)) {
    state.push(`    ${member.name}: ${domainValue(model, entity, member, persisted, imports, helpers)}`);
  }
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) state.push(`    ${LOCK_VERSION.field}: orm.${LOCK_VERSION.field}`);
  return `function toDomain${entity.name}(orm: ${ormClass(entity.name)}): ${entity.name} {
  return new ${entity.name}({
${state.join(',\n')}
  });
}`;
}

function domainValue(model, entity, member, persisted, imports, helpers) {
  if (member.kind === 'externalRef') return `orm.${member.name}`;
  if (member.kind === 'relationMany') {
    const child = member.relation.entity;
    const ordering = orderingFieldOf(model, child);
    const tie = orderingTieBreakerOf(model, child);
    const sorted = ordering ? `[...(orm.${member.name} ?? [])].sort((a, b) => compareOrder(a.${ordering.name}, b.${ordering.name}) || compareId(a.${tie}, b.${tie}))` : `(orm.${member.name} ?? [])`;
    if (ordering) helpers.add(compareOrderHelper());
    return `${sorted}.map(toDomain${child})`;
  }
  if (member.kind === 'relationOne') {
    return `orm.${member.name} == null ? null : toDomain${member.relation.entity}(orm.${member.name})`;
  }
  const field = member.field;
  if (field.list) {
    helpers.add(byPositionHelper());
    const elements = `[...(orm.${field.name} ?? [])].sort(byPosition)`;
    if (field.kind === 'composite') {
      const vo = model.valueObjects.find((candidate) => candidate.name === field.namedType);
      if (!vo || vo.fields.some((sub) => sub.kind === 'composite')) return unmapped(entity, field, helpers);
      imports.push({ symbol: vo.name, from: classPath(DIRS.valueObjects, vo.name) });
      const args = vo.fields.map((sub) => `element.${sub.name}${sub.required ? '' : ''}`);
      return `${elements}.map((element) => new ${vo.name}(${args.join(', ')}))`;
    }
    return `${elements}.map((element) => element.value!)`;
  }
  if (field.kind === 'composite') {
    const vo = persisted.find((m) => m.kind === 'vo' && m.name === field.name);
    const voDef = model.valueObjects.find((candidate) => candidate.name === field.namedType);
    if (!vo || !voDef || vo.subs.length === 0 || vo.subs.some((sub) => sub.subKind === 'composite')) return unmapped(entity, field, helpers);
    imports.push({ symbol: voDef.name, from: classPath(DIRS.valueObjects, voDef.name) });
    // Un value object OPCIONAL ausente es null, no un objeto con todo a null: la marca de presencia
    // es un campo obligatorio del propio value object.
    const marker = voDef.fields.find((sub) => sub.required);
    const guarded = !field.required && marker;
    const args = vo.subs.map((sub) => `orm.${sub.name}${guarded && sub.sub.required ? '!' : ''}`);
    const build = `new ${voDef.name}(${args.join(', ')})`;
    return guarded ? `orm.${field.name}${capitalize(marker.name)} == null ? null : ${build}` : build;
  }
  return `orm.${field.name}`;
}

function unmapped(entity, field, helpers) {
  helpers.add(`/** Lo que build no sabe mapear (un value object anidado): compila y falla al usarse, nombrándolo. */
function unmapped(what: string): never {
  throw new Error(\`TODO (agente): mapear \${what} (value object anidado, ver skill keel-nest-database)\`);
}`);
  return `unmapped(${tsString(`${entity.name}.${field.name}`)})`;
}

function byPositionHelper() {
  return `/** El orden de una lista guardada: la posición con la que se escribió cada elemento. */
function byPosition(a: { position: number }, b: { position: number }): number {
  return a.position - b.position;
}`;
}

function compareOrderHelper() {
  return `/** El orden propio de una colección hija (su campo de posición), con los vacíos al final. */
function compareOrder(a: unknown, b: unknown): number {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  return Number(a) - Number(b);
}

/** Desempate de dos hijas con la misma posición: su id como texto, el orden de bytes del uuid. */
function compareId(a: unknown, b: unknown): number {
  const left = String(a ?? '');
  const right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}`;
}

/** El nombre del campo id de una entidad. */
function idOf(model, entityName) {
  return model.entities.find((candidate) => candidate.name === entityName)?.idField?.name ?? 'id';
}

// ─── toOrm ───────────────────────────────────────────────────────────────────

function toOrmFunction(model, entity, root, imports, helpers) {
  const lines = [];
  const domainProps = new Set(domainMembers(model, entity).map((member) => member.name));
  for (const member of persistedMembers(model, entity)) {
    if (member.kind === 'scalar') {
      // Un derivado estructurado (DSL 2.31) se guarda con el valor que calcula su getter.
      if (member.field.computedSpec) lines.push(`  ${DERIVED_MARK}`);
      lines.push(`  orm.${member.name} = entity.${member.name};`);
      if (member.folded) {
        imports.push({ symbol: 'TextFold', from: TEXT_FOLD_TS });
        lines.push(`  orm.${member.folded.name} = TextFold.${member.folded.accents ? 'foldCaseAndAccents' : 'foldCase'}(entity.${member.name});`);
      }
      if (member.ranked && member.ranked.enum) {
        imports.push({ symbol: member.ranked.enum, from: classPath(DIRS.enums, member.ranked.enum) });
        const position = `Object.values(${member.ranked.enum}).indexOf(entity.${member.name})`;
        lines.push(`  orm.${member.ranked.name} = ${member.ranked.required ? position : `entity.${member.name} == null ? null : ${position}`};`);
      }
    } else if (member.kind === 'vo') {
      for (const sub of member.subs) {
        if (sub.subKind === 'composite') {
          lines.push(`  // TODO (agente): mapear ${member.field.namedType}.${sub.voAccessor} (value object anidado).`);
          continue;
        }
        lines.push(
          member.field.required
            ? `  orm.${sub.name} = entity.${member.name}.${sub.voAccessor};`
            : `  orm.${sub.name} = entity.${member.name}?.${sub.voAccessor} ?? null;`
        );
      }
    } else if (member.kind === 'externalRef') {
      lines.push(`  orm.${member.name} = entity.${member.name};`);
    } else if (member.kind === 'elementCollection') {
      const element = elementClass(entity, member);
      imports.push({ symbol: element, from: ormPath(entity.name) });
      const idName = entity.idField?.name ?? 'id';
      if (member.element.kind === 'vo') {
        const vo = model.valueObjects.find((candidate) => candidate.name === member.field.namedType);
        const copies = (vo?.fields ?? []).filter((sub) => sub.kind !== 'composite').map((sub) => `${sub.name}: value.${sub.name}`);
        lines.push(
          `  orm.${member.name} = entity.${member.name}.map((value, position) =>\n    Object.assign(new ${element}(), { ownerId: entity.${idName}, position, ${copies.join(', ')} })\n  );`
        );
      } else {
        lines.push(`  orm.${member.name} = entity.${member.name}.map((value, position) => Object.assign(new ${element}(), { ownerId: entity.${idName}, position, value }));`);
      }
    } else if (member.kind === 'relationMany') {
      if (member.relation.cardinality === 'many-to-many') {
        lines.push(`  // TODO (agente): mapear ${member.name} (many-to-many dentro del agregado).`);
        continue;
      }
      const child = member.relation.entity;
      lines.push(`  orm.${member.name} = entity.${member.name}.map((child) => toOrm${child}(child, orm));`);
    } else if (member.kind === 'relationOne') {
      if (member.relation.backReference) continue;
      if (!domainProps.has(member.name)) continue;
      lines.push(`  orm.${member.name} = entity.${member.name} == null ? null : toOrm${member.relation.entity}(entity.${member.name}, orm);`);
      lines.push(`  orm.${fkProperty(member.name)} = entity.${member.name}?.${idOf(model, member.relation.entity)} ?? null;`);
    }
  }
  // La vuelta a la raíz (back-reference declarada, o la sintética del one-to-many unidireccional):
  // la pone el padre al mapear, porque el dominio no la nombra.
  const parentParams = [];
  for (const member of persistedMembers(model, entity)) {
    if (member.kind === 'relationOne' && member.relation.backReference) {
      parentParams.push({
        type: ormClass(member.relation.entity),
        assign: `  orm.${member.name} = parent as ${ormClass(member.relation.entity)};
    orm.${fkProperty(member.name)} = (parent as ${ormClass(member.relation.entity)}).${idOf(model, member.relation.entity)};`
      });
    }
  }
  for (const owner of unidirectionalParents(model, entity)) {
    parentParams.push({
      type: ormClass(owner.parent.name),
      assign: `  orm.${owner.property} = parent as ${ormClass(owner.parent.name)};
    orm.${fkProperty(owner.property)} = (parent as ${ormClass(owner.parent.name)}).${idOf(model, owner.parent.name)};`
    });
  }
  const parentTypes = [...new Set(parentParams.map((p) => p.type))];
  const parentParam = entity === root ? '' : `, parent?: ${parentTypes.length > 0 ? parentTypes.join(' | ') : 'object'}`;
  const parentAssigns = parentParams.length > 0 ? `  if (parent != null) {\n${parentParams.map((p) => `  ${p.assign}`).join('\n')}\n  }\n` : '';
  if (entity !== root && parentParams.length === 0) {
    // Ninguna vuelta que poner: el parámetro existe por uniformidad de la llamada.
  }
  return `function toOrm${entity.name}(entity: ${entity.name}${parentParam}): ${ormClass(entity.name)} {
  const orm = new ${ormClass(entity.name)}();
${lines.join('\n')}
${parentAssigns}  return orm;
}`;
}

