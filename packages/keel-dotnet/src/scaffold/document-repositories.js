// El ADAPTADOR documental de cada raíz de agregado (incremento 12b): `<Raíz>Repository` sobre el driver oficial de
// MongoDB, con el mapeo dominio ↔ BsonDocument escrito campo a campo. El PUERTO es el mismo que en la rama relacional
// (repositories.js): el dominio no sabe qué almacén hay debajo.
//
// El documento es el de keel-core/gen/document.js, el mismo que escriben keel-spring y keel-nest: el agregado es el
// documento, las hijas van anidadas dentro de la raíz, un value object es un subdocumento y una referencia a otro
// agregado es su id. Cada valor pasa por BsonValues, con la representación física del contrato.
//
// Lo que aquí escribe el adaptador porque el driver no lo hace:
//   · el BLOQUEO OPTIMISTA: la versión va en el filtro del UPDATE; cero coincidencias es otra escritura que ganó (o un
//     borrado), y sale como conflicto. Un agregado nuevo se INSERTA con la versión 0;
//   · la AUDITORÍA: `created_*` no cambia después de nacer —`$setOnInsert` con la política `all`, la del dominio con
//     `declared`— y `updated_*` se estampa en cada escritura. Guardar es un `$set` del documento entero y no un
//     reemplazo, para que lo que el dominio no lleva (la auditoría de política) no se pierda.

import { childPageDocument, childPages } from '@keel-system/keel-core/gen/child-pages';
import { inverseFindersOf } from '@keel-system/keel-core/gen/inverse-collections';
import { persistedMembers, collectInternalEntities, LOCK_VERSION, RANGE_OPERATORS, orderingFieldOf, orderingTieBreakerOf, claimsForEntity } from '@keel-system/keel-core/gen';
import { documentShape, DOCUMENT_ID } from '@keel-system/keel-core/gen/document';
import { snakeCase } from '@keel-system/keel-core/gen/naming';
import { csFile, csLocal, csMember, csString, isNullable, located, namespaceOf, entityPlace, typeUsings } from './render.js';
import { deleteLoadedDocument, deletesLoaded, loadExpectingAdapter, loadExpectingPort, loadsExpecting } from './conditional-writes.js';
import { domainMembers } from './entities.js';
import { persistenceNamespace } from './persistence.js';
import { bridgeClass, messagingNamespace, usesBridge } from './messaging.js';
import { claimDependencies, guardClaimsFor, storedState } from './claim.js';
import { documentArming, sweepPassNamespace, timerDependencies } from './timer.js';
import { reconciliationDependencies } from './reconciliation-claim.js';
import * as paymentSweepClaim from './payment-sweep-claim.js';
import { documentGuardMethods, documentOwnTransactionHelper, documentReconciliationMethods, documentSweepClaimMethods } from './document-stores.js';
import { idBatchReason } from '@keel-system/keel-core/gen/ref-targets';
import { asEntityEnum, defaultSortConstant, entityFinders, finderParameters, fixedValue, hasFilter, methodName, needsOrdering, resultType, sortConstants } from './finders.js';
import { adapterClass, portClass, repositoriesNamespace, isPaginated, naturalKeyFinder, occupantFinders, uniqueFieldFinders, internalUniqueFinders, childDeadlineFinders, emitsEvents, credentialFinders, replicaOwnTransaction, replicaDependencies, naturalKeyBatchFinder } from './repositories.js';
import { sortablePaths } from '@keel-system/keel-core/gen/document';
import { listsUnscoped } from '@keel-system/keel-core/gen/features';
import { DOCUMENT_SCOPE_LINE, readScopeDocumentMethods, scopedLoadsOf } from './read-scope.js';
import * as lifecycle from './data-lifecycle.js';
import * as history from './history.js';
import { saveGuardLines, DERIVED_MARK } from './entity-checks.js';
import { isLogicallyDeleted } from '@keel-system/keel-core/gen/relational';
export { sortablePaths };

// ─── Valores ─────────────────────────────────────────────────────────────────────────────────────

/** La expresión C# que lleva un valor ESCALAR del dominio al documento (un BsonValue). */
function writeScalar(field, expr) {
  if (field.kind === 'enum') return `BsonValues.Enum(${expr}, EnumColumns.${field.namedType ?? field.csType}Constant)`;
  if (field.base === 'date') return `BsonValues.Day(${expr})`;
  if (field.base === 'json') return `BsonValues.Json(${expr})`;
  return `BsonValues.Of(${expr})`;
}

const READERS = {
  uuid: ['Uuid', 'UuidOrNull'],
  int: ['Int32', 'Int32OrNull'],
  long: ['Int64', 'Int64OrNull'],
  decimal: ['Decimal', 'DecimalOrNull'],
  boolean: ['Bool', 'BoolOrNull'],
  timestamp: ['Instant', 'InstantOrNull'],
  date: ['DayOf', 'DayOrNull'],
  json: ['JsonOf', 'JsonOrNull']
};

/** La expresión C# que lleva un valor ESCALAR del documento al dominio. `label` nombra el campo en el mensaje de un dato roto. */
function readScalar(field, expr, label, nullable) {
  if (field.kind === 'enum') {
    return `BsonValues.${nullable ? 'EnumOrNull' : 'EnumOf'}(${expr}, ${csString(label)}, EnumColumns.${field.namedType ?? field.csType}Of)`;
  }
  const [required, optional] = READERS[field.base] ?? ['Text', 'TextOrNull'];
  return `BsonValues.${nullable ? optional : required}(${expr}, ${csString(label)})`;
}

/** Un campo del dominio (escalar, value object, o lista de ellos) → BsonValue. */
function writeField(field, expr) {
  if (field.list) {
    const element = field.kind === 'composite' ? `ToDocument${field.namedType}(element)` : writeScalar(field, 'element');
    return `BsonValues.Array(${expr}, element => ${element})`;
  }
  if (field.kind === 'composite') {
    return isNullable(field) ? `BsonValues.Optional(${expr}, ToDocument${field.namedType})` : `ToDocument${field.namedType}(${expr})`;
  }
  return writeScalar(field, expr);
}

/** BsonValue → un campo del dominio. */
function readField(field, expr, label) {
  if (field.list) {
    const element =
      field.kind === 'composite' ? `ToDomain${field.namedType}(BsonValues.Document(element, ${csString(label)}))` : readScalar(field, 'element', label, false);
    return `BsonValues.List(${expr}, ${csString(label)}, element => ${element})`;
  }
  if (field.kind === 'composite') {
    return isNullable(field)
      ? `BsonValues.OptionalOf(${expr}, ${csString(label)}, ToDomain${field.namedType})`
      : `BsonValues.Required(${expr}, ${csString(label)}, ToDomain${field.namedType})`;
  }
  return readScalar(field, expr, label, isNullable(field));
}

const fieldOf = (document, key) => `BsonValues.Field(${document}, ${csString(key)})`;

// ─── Value objects ───────────────────────────────────────────────────────────────────────────────

/** El par de funciones de un value object: a subdocumento y de vuelta. Los anidados, por recursión. */
function valueObjectFunctions(model, voName, collection, usings, done) {
  if (done.has(voName)) return [];
  done.add(voName);
  const vo = model.valueObjects.find((candidate) => candidate.name === voName);
  if (!vo) return [];
  usings.push(...typeUsings(model, [vo.name]));
  const out = [];
  const writes = [];
  const reads = [];
  for (const sub of vo.fields) {
    if (sub.kind === 'composite') out.push(...valueObjectFunctions(model, sub.namedType, collection, usings, done));
    const key = snakeCase(sub.name);
    writes.push(`            { ${csString(key)}, ${writeField(sub, `value.${csMember(sub.name)}`)} },`);
    reads.push(`${csLocal(sub.name)}: ${readField(sub, fieldOf('document', key), `${collection}…${vo.name}.${key}`)}`);
  }
  out.push(`    /// <summary>${vo.name} → su subdocumento.</summary>
    private static BsonDocument ToDocument${vo.name}(${vo.name} value) =>
        new()
        {
${writes.join('\n')}
        };

    /// <summary>Su subdocumento → ${vo.name}.</summary>
    private static ${vo.name} ToDomain${vo.name}(BsonDocument document) =>
        new(${reads.join(', ')});`);
  return out;
}

/** Los value objects que alcanzan los campos de una entidad (incluidas sus listas). */
function valueObjectsOf(entity) {
  return entity.fields.filter((field) => field.kind === 'composite').map((field) => field.namedType);
}

// ─── Entidades ───────────────────────────────────────────────────────────────────────────────────

/** La clave del documento de un miembro del dominio, leída de la forma neutral. */
function keyOf(model, entity, memberName) {
  return documentShape(model, entity).find((entry) => entry.member === memberName)?.name ?? snakeCase(memberName);
}

/** El campo id de la raíz de OTRO agregado, para escribir y leer la referencia con su tipo. */
function targetIdField(model, relation) {
  const target = model.entities.find((candidate) => candidate.name === relation.entity);
  return target?.idField ?? { base: 'uuid', kind: 'scalar', csType: 'Guid' };
}

function entityFunctions(model, entity, collection) {
  const members = persistedMembers(model, entity);
  const writes = [];
  for (const entry of documentShape(model, entity)) {
    const value = `entity.${csMember(entry.member)}`;
    let expression = null;
    if (entry.kind === 'id' || entry.kind === 'scalar') expression = writeField(entry.field, value);
    else if (entry.kind === 'folded') {
      const folded = members.find((m) => m.kind === 'scalar' && m.name === entry.of)?.folded;
      expression = `BsonValues.Of(TextFold.${folded?.accents ? 'FoldCaseAndAccents' : 'FoldCase'}(entity.${csMember(entry.of)}))`;
    } else if (entry.kind === 'rank') {
      const required = members.find((m) => m.kind === 'scalar' && m.name === entry.of)?.ranked?.required;
      expression = required ? `BsonValues.Of((int)entity.${csMember(entry.of)})` : `entity.${csMember(entry.of)} is { } rank ? BsonValues.Of((int)rank) : BsonNull.Value`;
    } else if (entry.kind === 'ref') expression = writeScalar(targetIdField(model, entry.relation), value);
    else if (entry.kind === 'subdocument' && entry.valueObject) expression = writeField(entry.field, value);
    else if (entry.kind === 'subdocument' && entry.entity) {
      expression = entry.relation?.required ? `ToDocument${entry.entity}(${value})` : `BsonValues.Optional(${value}, ToDocument${entry.entity})`;
    } else if (entry.kind === 'array' && entry.element.entity) expression = `BsonValues.Array(${value}, child => ToDocument${entry.element.entity}(child))`;
    else if (entry.kind === 'array') expression = writeField(entry.field, value);
    // `version` y `audit` no salen del dominio: los pone Save.
    // Un derivado estructurado (DSL 2.31) se guarda con el valor que calcula su propiedad.
    if (expression && entry.field?.computedSpec) writes.push(`            ${DERIVED_MARK}`);
    if (expression) writes.push(`            { ${csString(entry.name)}, ${expression} },`);
  }

  const label = (key) => `${collection}${entity.isAggregateRoot ? '' : `…${entity.name}`}.${key}`;
  const state = [];
  for (const member of domainMembers(model, entity)) {
    const key = keyOf(model, entity, member.name);
    const source = fieldOf('document', key);
    let expression;
    if (member.kind === 'externalRef') {
      expression = readScalar(targetIdField(model, member.relation), source, label(key), !member.relation.required);
    } else if (member.kind === 'relationMany') {
      // El orden de un array de Mongo es el de inserción, que tras reordenar ya no es el del diseño: con un campo de
      // posición, el mapeo lo restablece —y desempata por id, comparado como texto—, como la consulta relacional.
      const child = member.relation.entity;
      const ordering = orderingFieldOf(model, child);
      const tie = csMember(orderingTieBreakerOf(model, child));
      const list = `BsonValues.List(${source}, ${csString(label(key))}, element => ToDomain${child}(BsonValues.Document(element, ${csString(label(key))})))`;
      expression = ordering ? `[.. ${list}.OrderBy(child => child.${csMember(ordering.name)}).ThenBy(child => child.${tie}.ToString(), StringComparer.Ordinal)]` : list;
    } else if (member.kind === 'relationOne') {
      expression = member.relation.required
        ? `BsonValues.Required(${source}, ${csString(label(key))}, ToDomain${member.relation.entity})`
        : `BsonValues.OptionalOf(${source}, ${csString(label(key))}, ToDomain${member.relation.entity})`;
    } else {
      expression = readField(member.field, source, label(key));
    }
    state.push(`            ${csMember(member.name)} = ${expression},`);
  }
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion && entity.isAggregateRoot) {
    state.push(`            ${csMember(LOCK_VERSION.field)} = BsonValues.Int64OrNull(${fieldOf('document', LOCK_VERSION.column)}, ${csString(label(LOCK_VERSION.column))}),`);
  }
  return `    /// <summary>${entity.name} → su documento${entity.isAggregateRoot ? '' : ' (anidado dentro del de su raíz)'}.</summary>
    private static BsonDocument ToDocument${entity.name}(${entity.name} entity) =>
        new()
        {
${writes.join('\n')}
        };

    /// <summary>Su documento → ${entity.name}.</summary>
    private static ${entity.name} ToDomain${entity.name}(BsonDocument document) =>
        new(new ${entity.name}State
        {
${state.join('\n')}
        });`;
}

// ─── Consultas ───────────────────────────────────────────────────────────────────────────────────

/**
 * El filtro de un finder por clave (la clave natural, la de un índice condicionado o un campo único) en rutas del
 * documento, con cada valor convertido como se guarda. Los parámetros son los del PUERTO (repositories.js): mismo
 * nombre, mismo tipo.
 */
export function keyFilter(model, entity, finder) {
  const members = persistedMembers(model, entity);
  const conditions = [];
  for (const param of finder.params) {
    const local = csLocal(param.name);
    const member = members.find((m) => m.name === param.name || m.relation?.name === param.name);
    if (member?.kind === 'externalRef') {
      conditions.push([`${snakeCase(member.relation.name)}_id`, writeScalar(targetIdField(model, member.relation), local)]);
    } else if (member?.kind === 'vo') {
      for (const sub of member.vo?.fields ?? []) {
        if (sub.kind === 'composite' || sub.list) continue;
        conditions.push([`${snakeCase(member.name)}.${snakeCase(sub.name)}`, writeScalar(sub, `${local}.${csMember(sub.name)}`)]);
      }
    } else if (member?.kind === 'scalar' && member.folded && !member.folded.filterOnly) {
      // Un campo con `compare: ignore-case` se busca por su SOMBRA plegada, que es lo que la unicidad indexa: por el valor
      // crudo, «Tools» no encontraría la categoría «tools» que el índice dice que ya existe.
      conditions.push([keyOf(model, entity, member.folded.name), `BsonValues.Of(TextFold.${member.folded.accents ? 'FoldCaseAndAccents' : 'FoldCase'}(${local}))`]);
    } else if (member?.kind === 'scalar') {
      conditions.push([keyOf(model, entity, member.name), writeScalar(member.field, local)]);
    } else {
      conditions.push([snakeCase(param.name), `BsonValues.Of(${local})`]);
    }
  }
  return `new BsonDocument { ${conditions.map(([key, value]) => `{ ${csString(key)}, ${value} }`).join(', ')} }`;
}

// ─── El adaptador ────────────────────────────────────────────────────────────────────────────────

/** El camino de una hija dentro del documento de la raíz: las claves de los campos que la anidan. */
function nestedPath(model, from, target, seen = new Set()) {
  for (const relation of from.relations ?? []) {
    if (!relation.internal || relation.backReference || seen.has(relation.entity)) continue;
    const next = model.entities.find((candidate) => candidate.name === relation.entity);
    if (!next) continue;
    if (next === target) return [snakeCase(relation.name)];
    const rest = nestedPath(model, next, target, new Set([...seen, from.name]));
    if (rest) return [snakeCase(relation.name), ...rest];
  }
  return null;
}

/** Las líneas que estampan la auditoría DECLARADA (campos del dominio) en la raíz y sus hijas, sobre el documento. */
function declaredAuditStamps(model, entity, needs) {
  const lines = [];
  for (const candidate of collectInternalEntities(model, entity).filter((c) => c.persisted)) {
    const declaredTs = candidate.auditTimestamps === 'declared';
    const declaredBy = candidate.auditAuthorship === 'declared';
    if (!declaredTs && !declaredBy) continue;
    const has = (name) => candidate.fields.some((field) => field.name === name);
    const stamps = [
      declaredTs && has('createdAt') ? 'BsonValues.StampCreated(node, "created_at", now);' : null,
      declaredTs && has('updatedAt') ? 'node["updated_at"] = now;' : null,
      declaredBy && has('createdBy') ? 'BsonValues.StampCreated(node, "created_by", actor);' : null,
      declaredBy && has('updatedBy') ? 'node["updated_by"] = actor;' : null
    ].filter(Boolean);
    if (stamps.length === 0) continue;
    if (stamps.some((line) => line.includes('now'))) needs.now = true;
    if (stamps.some((line) => line.includes('actor'))) needs.actor = true;
    const path = candidate === entity ? [] : nestedPath(model, entity, candidate);
    if (!path) continue;
    const nodes = `BsonValues.Nodes(document${path.map((key) => `, ${csString(key)}`).join('')})`;
    lines.push(`foreach (var node in ${nodes})`, '{', ...stamps.map((stamp) => `    ${stamp}`), '}');
  }
  return lines;
}

function saveMethod(model, entity) {
  return replicaOwnTransaction(model, entity, saveMethodBody(model, entity));
}

function saveMethodBody(model, entity) {
  const idProp = csMember(entity.idField?.name ?? 'id');
  const versioned = entity.usesOptimisticLocking;
  const policyTimestamps = entity.auditTimestamps === 'all' && documentShape(model, entity).some((entry) => entry.kind === 'audit' && entry.name === 'created_at');
  const policyAuthorship = entity.auditAuthorship === 'all' && documentShape(model, entity).some((entry) => entry.kind === 'audit' && entry.name === 'created_by');
  const needs = { now: policyTimestamps, actor: policyAuthorship };
  const declared = declaredAuditStamps(model, entity, needs);
  const lines = [...saveGuardLines(entity), `var document = ToDocument${entity.name}(entity);`];
  if (needs.now) lines.push('var now = BsonValues.Of(DateTimeOffset.UtcNow);');
  if (needs.actor) lines.push('var actor = BsonValues.Of(AuditActor.Current());');
  lines.push(...declared);
  lines.push(`var id = document[${csString(DOCUMENT_ID)}];`, `var fields = new BsonDocument(document.Where(element => element.Name != ${csString(DOCUMENT_ID)}));`);
  // El historial (DSL 2.29, T1): lo que había, LEÍDO de la base antes de escribirlo y con la sesión de la transacción.
  const recorded = history.recordsHistory(entity);
  if (recorded) {
    lines.push(
      `var historyDocument = await Collection.Find(session, new BsonDocument(${csString(DOCUMENT_ID)}, id)).FirstOrDefaultAsync(cancellationToken);`,
      `var historyBefore = historyDocument is null ? null : HistorySnapshot(ToDomain${entity.name}(historyDocument));`
    );
  }
  // El armado del plazo (DSL 2.26): el estado que el documento tenía en la base, leído en la sesión antes de escribirlo.
  const arming = documentArming(model, entity, storedState);
  if (arming) lines.push(...arming.before);
  if (policyTimestamps) lines.push('// La auditoría de política: updated_at en cada escritura, created_at solo al nacer.', 'fields["updated_at"] = now;');
  if (policyAuthorship) lines.push('// La autoría de política: updated_by en cada escritura, created_by solo al nacer.', 'fields["updated_by"] = actor;');
  const onInsert = [policyTimestamps ? '{ "created_at", now }' : null, policyAuthorship ? '{ "created_by", actor }' : null].filter(Boolean);
  const column = LOCK_VERSION.column;
  // El tipo BSON de la versión: el `long` que añade build, o el del `lockVersion` que declara el diseño (un `int` es
  // Int32 en el contrato del documento, como el @Version Integer de Spring Data).
  const declaredLock = entity.declaresLockVersion ? entity.fields.find((field) => field.name === LOCK_VERSION.field) : null;
  const versionBson = declaredLock?.csType === 'int' ? 'BsonInt32' : 'BsonInt64';
  if (versioned) {
    const created = [policyTimestamps ? 'fields["created_at"] = now;' : null, policyAuthorship ? 'fields["created_by"] = actor;' : null].filter(Boolean);
    lines.push(
      `var expected = entity.${csMember(LOCK_VERSION.field)};`,
      'if (expected is null)',
      '{',
      '    // Agregado nuevo: nace con la versión 0, como el @Version de Spring Data al insertar. Un id que ya existe es una',
      '    // violación del _id, que sale como conflicto de integridad.',
      `    fields[${csString(column)}] = new ${versionBson}(0);`,
      ...created.map((line) => `    ${line}`),
      `    await Collection.InsertOneAsync(session, new BsonDocument(${csString(DOCUMENT_ID)}, id).AddRange(fields), cancellationToken: cancellationToken);`,
      '}',
      'else',
      '{',
      '    // La versión va en el FILTRO: si otra escritura la subió (o borró el documento) no casa nada, y reaplicar esta',
      '    // reharía en silencio una intención obsoleta.',
      `    fields[${csString(column)}] = new ${versionBson}(expected.Value + 1);`,
      '    var updated = await Collection.UpdateOneAsync(',
      '        session,',
      `        new BsonDocument { { ${csString(DOCUMENT_ID)}, id }, { ${csString(column)}, new ${versionBson}(expected.Value) } },`,
      '        new BsonDocument("$set", fields),',
      '        cancellationToken: cancellationToken);',
      '    if (updated.MatchedCount == 0)',
      '    {',
      `        throw new OptimisticLockConflict(${csString(entity.name)}, entity.${idProp}.ToString());`,
      '    }',
      '}'
    );
  } else {
    const update = onInsert.length > 0 ? `new BsonDocument { { "$set", fields }, { "$setOnInsert", new BsonDocument { ${onInsert.join(', ')} } } }` : 'new BsonDocument("$set", fields)';
    lines.push(
      `await Collection.UpdateOneAsync(session, new BsonDocument(${csString(DOCUMENT_ID)}, id), ${update}, new UpdateOptions { IsUpsert = true }, cancellationToken);`
    );
  }
  // Los eventos que la raíz acumuló salen por el puente DENTRO de esta transacción: con outbox, el documento del outbox y
  // el cambio confirman o abortan juntos; con best-effort, se publican tras el commit. Sin mensajería nadie los escucha,
  // pero se vacían igual para que el buffer no crezca con cada escritura.
  if (emitsEvents(model, entity)) {
    lines.push(usesBridge(model) ? 'await events.Publish(entity.PullDomainEvents(), cancellationToken);' : 'entity.PullDomainEvents();');
  }
  if (arming || recorded) {
    lines.push(`var saved = ToDomain${entity.name}(new BsonDocument(${csString(DOCUMENT_ID)}, id).AddRange(fields));`, ...(arming?.after ?? []));
    // La entrada del historial, en la misma transacción y tras confirmar la versión: un 409 no deja ninguna (T5).
    if (recorded) lines.push('await RecordSave(historyBefore, saved, cancellationToken);');
    lines.push('return saved;');
  } else {
    lines.push(`return ToDomain${entity.name}(new BsonDocument(${csString(DOCUMENT_ID)}, id).AddRange(fields));`);
  }
  return `    public async Task<${entity.name}> Save(${entity.name} entity, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(entity);
        return await transactions.InTransaction(
            async () =>
            {
                var session = transactions.Session!;
${lines.map((line) => (line === '' ? '' : `                ${line}`)).join('\n')}
            },
            readOnly: false,
            cancellationToken);
    }`;
}

/** El adaptador documental de una raíz. Lo llama repositories.js con el modelo `document`. */
export function renderDocumentAdapter(model, entity) {
  const { namespace, path } = located(model, 'repositoryAdapters', adapterClass(entity));
  const collection = entity.collectionName;
  const usings = ['MongoDB.Bson', 'MongoDB.Driver', repositoriesNamespace(model), persistenceNamespace(model), namespaceOf(model, 'useCaseInfra')];
  const involved = collectInternalEntities(model, entity).filter((candidate) => candidate.persisted);
  for (const candidate of involved) usings.push(namespaceOf(model, entityPlace(candidate)));
  for (const candidate of involved) for (const field of candidate.fields) if (field.kind === 'enum') usings.push(...typeUsings(model, [field.namedType ?? field.csType]));

  const entityFns = involved.map((candidate) => entityFunctions(model, candidate, collection));
  const voFns = [];
  const done = new Set();
  for (const candidate of involved) for (const vo of valueObjectsOf(candidate)) voFns.push(...valueObjectFunctions(model, vo, collection, usings, done));
  // Los enums de los value objects: sus campos también se guardan por la constante.
  for (const name of done) {
    const vo = model.valueObjects.find((candidate) => candidate.name === name);
    for (const field of vo?.fields ?? []) if (field.kind === 'enum') usings.push(...typeUsings(model, [field.namedType ?? field.csType]));
  }

  const idField = entity.idField;
  const idType = idField?.csType ?? 'Guid';
  const idName = csLocal(idField?.name ?? 'id');
  const idFilter = `new BsonDocument(${csString(DOCUMENT_ID)}, ${idField ? writeScalar(idField, idName) : `BsonValues.Of(${idName})`})`;
  const methods = [];
  // Las lecturas VIVAS (DSL 2.28, D2): con borrado lógico, toda carga y todo listado del puerto deja fuera lo borrado
  // (`deletedAt: null` casa con el campo nulo y con el ausente). FindAllById no: es la lectura por referencia (D3).
  const live = (filter) => (isLogicallyDeleted(entity) ? `Live(${filter})` : filter);
  methods.push(`    public async Task<${entity.name}?> FindById(${idType} ${idName}, CancellationToken cancellationToken = default)
    {
        var found = await Find(${live(idFilter)}).FirstOrDefaultAsync(cancellationToken);
        return found is null ? null : ToDomain${entity.name}(found);
    }`);
  // La carga que compara la versión (api.concurrency, D4), la misma que la del adaptador relacional.
  if (loadsExpecting(model, entity)) {
    usings.push(namespaceOf(model, 'errors'));
    methods.push(loadExpectingAdapter(entity, idType, idName));
  }
  // La lectura POR LOTE por id (keel-core/gen/ref-targets.js): la de los embebidos de una página y la de una query que recibe
  // la lista de ids de la raíz que devuelve.
  if (idBatchReason(model, entity)) {
    const idValue = idField ? writeScalar(idField, 'key') : 'BsonValues.Of(key)';
    methods.push(`    public async Task<IReadOnlyList<${entity.name}>> FindAllById(IReadOnlyCollection<${idType}> ids, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(ids);
        var keys = ids.Distinct().ToList();
        if (keys.Count == 0)
        {
            return [];
        }
        var found = await Find(new BsonDocument(${csString(DOCUMENT_ID)}, new BsonDocument("$in", new BsonArray(keys.Select(key => ${idValue}))))).ToListAsync(cancellationToken);
        return [.. found.Select(ToDomain${entity.name})];
    }`);
  }
  for (const inverse of inverseFindersOf(model, entity.name)) {
    const ownerId = model.entities.find((candidate) => candidate.name === inverse.owner)?.idField;
    const ownerType = ownerId?.csType ?? 'Guid';
    const param = csLocal(`${inverse.relation}Id`);
    const finder = `${inverse.finder[0].toUpperCase()}${inverse.finder.slice(1)}`;
    const field = `${inverse.relation.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}_id`;
    const value = ownerId ? writeScalar(ownerId, param) : `BsonValues.Of(${param})`;
    methods.push(`    public async Task<IReadOnlyList<${entity.name}>> ${finder}(${ownerType} ${param}, CancellationToken cancellationToken = default)
    {
        var found = await Find(${live(`new BsonDocument(${csString(field)}, ${value})`)}).ToListAsync(cancellationToken);
        return [.. found.Select(ToDomain${entity.name})];
    }`);
  }

  for (const finder of [naturalKeyFinder(model, entity), ...occupantFinders(model, entity), ...uniqueFieldFinders(model, entity)].filter(Boolean)) {
    for (const param of finder.params) usings.push(...param.usings);
    const signature = finder.params.map((p) => `${p.type} ${csLocal(p.name)}`).join(', ');
    methods.push(`    public async Task<${entity.name}?> ${finder.name}(${signature}, CancellationToken cancellationToken = default)
    {
        var found = await Find(${live(keyFilter(model, entity, finder))}).FirstOrDefaultAsync(cancellationToken);
        return found is null ? null : ToDomain${entity.name}(found);
    }`);
  }

  for (const page of childPages(model, entity.name)) {
    const child = page.owner.child.name;
    const rootId = `${entity.name.charAt(0).toLowerCase()}${entity.name.slice(1)}Id`;
    const { array, sortPaths } = childPageDocument(model, page);
    usings.push(namespaceOf(model, 'entities'));
    // G60: las hijas van dentro del documento de la raíz: una agregación (la raíz, sus hijas desplegadas, el orden traducido
    // a su ruta en el documento más el desempate por id, salto y límite) y otra que cuenta solo las suyas.
    methods.push(`    public async Task<Page<${child}>> ${csMember(page.method)}(${entity.idField?.csType ?? 'Guid'} ${rootId}, Pageable pageable, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(pageable);
        var paths = new Dictionary<string, string>(StringComparer.Ordinal) { ${sortPaths.map(([property, path]) => `[${csString(property)}] = ${csString(path)}`).join(', ')} };
        var sort = new BsonDocument();
        foreach (var order in pageable.Sort)
        {
            var path = paths.TryGetValue(order.Property, out var mapped) ? mapped : order.Property;
            if (!sort.Contains(path))
            {
                sort.Add(path, order.Direction == ${namespaceOf(model, 'repositories')}.SortDirection.Desc ? -1 : 1);
            }
        }
        if (!sort.Contains("_id"))
        {
            sort.Add("_id", 1);
        }
        BsonDocument[] ofRoot =
        [
            new BsonDocument("$match", new BsonDocument("_id", BsonValues.Of(${rootId}))),
            new BsonDocument("$unwind", ${csString(`$${array}`)}),
            new BsonDocument("$replaceRoot", new BsonDocument("newRoot", ${csString(`$${array}`)}))
        ];
        var offset = (long)pageable.Page * pageable.Size;
        BsonDocument[] paged = [.. ofRoot, new BsonDocument("$sort", sort), new BsonDocument("$skip", offset), new BsonDocument("$limit", pageable.Size)];
        BsonDocument[] counting = [.. ofRoot, new BsonDocument("$count", "total")];
        var rows = await Aggregate(paged).ToListAsync(cancellationToken);
        var counted = await Aggregate(counting).FirstOrDefaultAsync(cancellationToken);
        var total = counted is null ? 0L : counted["total"].ToInt64();
        return Page<${child}>.Of([.. rows.Select(ToDomain${child})], pageable, total);
    }`);
  }
  if (childPages(model, entity.name).length > 0) {
    methods.push(`    private IAsyncCursor<BsonDocument> Aggregate(BsonDocument[] pipeline) =>
        transactions.Session is { } session
            ? Collection.Aggregate<BsonDocument>(session, pipeline)
            : Collection.Aggregate<BsonDocument>(pipeline);`);
  }

  for (const child of childDeadlineFinders(model, entity)) {
    // La ruta del id de la hija dentro del documento de la raíz (keel-core, childIdDocumentPath).
    methods.push(`    public async Task<${entity.name}?> ${child.name}(${child.type} ${child.local}, CancellationToken cancellationToken = default)
    {
        var found = await Find(new BsonDocument(${csString(child.documentPath)}, ${writeScalar(child.owner.child.idField, child.local)})).FirstOrDefaultAsync(cancellationToken);
        return found is null ? null : ToDomain${entity.name}(found);
    }`);
  }

  for (const exists of internalUniqueFinders(model, entity)) {
    usings.push(...exists.usings);
    const value = exists.shadow ? `BsonValues.Of(${foldCall(exists.shadow)}(${exists.local}))` : writeScalar(exists.field, exists.local);
    methods.push(`    public Task<bool> ${exists.name}(${exists.type} ${exists.local}, CancellationToken cancellationToken = default) =>
        Find(new BsonDocument(${csString(exists.documentPath)}, ${value})).Limit(1).AnyAsync(cancellationToken);`);
  }

  const batch = naturalKeyBatchFinder(model, entity);
  if (batch) {
    methods.push(`    public async Task<IReadOnlyList<${entity.name}>> ${batch.name}(IReadOnlyCollection<${batch.type}> ${batch.plural}, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(${batch.plural});
        var keys = ${batch.plural}.Distinct().ToList();
        if (keys.Count == 0)
        {
            return [];
        }
        var filter = new BsonDocument(${csString(keyOf(model, entity, batch.field.name))}, new BsonDocument("$in", new BsonArray(keys.Select(key => ${writeScalar(batch.field, 'key')}))));
        var found = await Find(${live('filter')}).ToListAsync(cancellationToken);
        return [.. found.Select(ToDomain${entity.name})];
    }`);
  }

  for (const credential of credentialFinders(model, entity)) {
    const local = csLocal(credential.param);
    methods.push(`    public async Task<${entity.name}?> ${credential.name}(string ${local}, CancellationToken cancellationToken = default)
    {
        // La lista es un array del propio documento: MongoDB casa un array con uno de sus elementos.
        var found = await Find(${live(`new BsonDocument(${csString(keyOf(model, entity, credential.field.name))}, ${writeScalar(credential.field, local)})`)}).FirstOrDefaultAsync(cancellationToken);
        return found is null ? null : ToDomain${entity.name}(found);
    }`);
  }

  // Un listado acotado (DSL 2.27) no da el List(pageable) sin scope: la única puerta paginada es su finder.
  if (listsUnscoped(model, entity)) {
    methods.push(`    public async Task<Page<${entity.name}>> List(Pageable pageable, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(pageable);
        var all = ${isLogicallyDeleted(entity) ? 'NotDeleted' : 'FilterDefinition<BsonDocument>.Empty'};
        // Una tras otra y no en paralelo: dentro de una transacción la sesión no admite operaciones concurrentes.
        var total = transactions.Session is { } session
            ? await Collection.CountDocumentsAsync(session, all, cancellationToken: cancellationToken)
            : await Collection.CountDocumentsAsync(all, cancellationToken: cancellationToken);
        var offset = (int)Math.Min((long)pageable.Page * pageable.Size, int.MaxValue);
        // Un límite 0 en MongoDB es «sin límite»: una página de tamaño 0 no lee nada.
        var documents = pageable.Size == 0 ? new List<BsonDocument>() : await Find(all).Sort(Ordered(pageable.Sort)).Skip(offset).Limit(pageable.Size).ToListAsync(cancellationToken);
        return Page<${entity.name}>.Of([.. documents.Select(ToDomain${entity.name})], pageable, total);
    }`);
  }

  // Los finders de las búsquedas (DSL 2.22): los filtros del diseño sobre el documento, y solo esos.
  methods.push(...documentFinderMethods(model, entity));
  if (entityFinders(model, entity).some((finder) => finder.criteria.some((criterion) => criterion.match !== 'exact' && (criterion.op !== 'in')))) usings.push('System.Text.RegularExpressions');
  // La lectura acotada (DSL 2.27): las cargas y el predicado que los finders acotados suman a su filtro.
  if (scopedLoadsOf(model, entity).length > 0) usings.push(namespaceOf(model, 'errors'));
  methods.push(...readScopeDocumentMethods(model, entity, { idWrite: (expr) => (idField ? writeScalar(idField, expr) : `BsonValues.Of(${expr})`) }));

  // Los reclamos de barrido y de reconciliación (incremento 12c): el puerto es el mismo en los dos modelos.
  const sweeps = documentSweepClaimMethods(model, entity);
  const reconciliations = documentReconciliationMethods(model, entity);
  methods.push(...sweeps, ...reconciliations);
  // El reclamo del barrido de pagos (G11 de la corrida payment de prueba-gelsa).
  methods.push(
    ...paymentSweepClaim.documentAdapterMethods(model, entity, {
      keyOf: (member) => keyOf(model, entity, member),
      stored: (state) => storedState(model, entity, state),
      ownTransactionHelper: documentOwnTransactionHelper()
    })
  );
  // Las guardas de un efecto que no se deshace (mail.sentBy).
  methods.push(...documentGuardMethods(model, entity, guardClaimsFor(model, entity.name)));
  if (sweeps.length + reconciliations.length > 0) methods.push(documentOwnTransactionHelper());
  methods.push(saveMethod(model, entity));
  // Con borrado lógico (DSL 2.28), DeleteById MARCA, y la restauración y la carga de la borrada van con él.
  const natural = naturalKeyFinder(model, entity);
  const marking = lifecycle.documentAdapterMethods(model, entity, {
    idType,
    idName,
    idFilter,
    keyFilter: natural ? keyFilter(model, entity, natural) : null,
    keyFinder: natural ? { ...natural, params: natural.params.map((param) => ({ ...param, local: csLocal(param.name) })) } : null
  });
  if (lifecycle.throwsWindowError(model, entity)) usings.push(namespaceOf(model, 'errors'));
  methods.push(
    ...(marking ?? [
      `    public async Task DeleteById(${idType} ${idName}, CancellationToken cancellationToken = default)
    {
        // El agregado es el documento: borrarlo borra también sus hijas, que van dentro.
        await transactions.InTransaction(
            async () =>
            {
                ${history.recordsHistory(entity) ? 'var removed = ' : ''}await Collection.DeleteOneAsync(transactions.Session!, ${idFilter}, cancellationToken: cancellationToken);${history.recordsHistory(entity) ? `
                if (removed.DeletedCount > 0)
                {
${history.historyRecordLine(entity, 'deleted', idName, '                    ')}                }` : ''}
                return true;
            },
            readOnly: false,
            cancellationToken);
    }`
    ]),
    // El historial de cambios (DSL 2.29): la lectura (D7) y lo que Save necesita para escribir su entrada (D2, D3).
    ...history.historyReadMethods(model, entity),
    ...history.historyAdapterHelpers(model, entity)
  );
  if (deletesLoaded(model, entity)) {
    const declaredLock = entity.declaresLockVersion ? entity.fields.find((field) => field.name === LOCK_VERSION.field) : null;
    methods.push(
      deleteLoadedDocument(entity, {
        idName,
        idProp: csMember(entity.idField?.name ?? 'id'),
        idFilter,
        column: LOCK_VERSION.column,
        versionBson: declaredLock?.csType === 'int' ? 'BsonInt32' : 'BsonInt64'
      })
    );
  }

  // Lo que recibe el constructor: la transacción, el puente si la raíz emite eventos, y lo de sus reclamos.
  const ctor = ['PersistenceTransactions transactions'];
  if (usesBridge(model) && emitsEvents(model, entity)) {
    ctor.push(`${bridgeClass(model)} events`);
    usings.push(messagingNamespace(model));
  }
  const claimed = [...claimDependencies(model, entity), ...reconciliationDependencies(model, entity)];
  // La ventana de una restauración que lee un parámetro del servicio (DSL 2.28), si no lo recibe ya.
  const others = [...claimed, ...lifecycle.lifecycleDependencies(model, entity).filter((dep) => !claimed.some((other) => other.name === dep.name))];
  // Los plazos de negocio (DSL 2.26): el almacén del cronómetro y los plazos vigentes, para armar al guardar.
  // El almacén del historial (DSL 2.29), detrás de todos: lo escriben Save, DeleteById y Restore.
  for (const dep of [...others, ...replicaDependencies(entity, others), ...timerDependencies(model, entity), ...history.historyDependency(model, entity)]) {
    ctor.push(`${dep.type} ${dep.name}`);
    usings.push(...dep.usings);
  }
  const sortable = (isPaginated(model, entity) || needsOrdering(model, entity) ? sortableBlock(model, entity) : '') + sortConstants(model, entity).map((line) => `\n\n${line}`).join('');
  const body = `/// <summary>
/// Adaptador del puerto ${portClass(entity)} sobre el driver de MongoDB. Toma la sesión de la transacción abierta (la abre
/// el UseCaseMediator); sin ella, cada lectura va sola y cada escritura abre la suya.
/// </summary>
public sealed class ${adapterClass(entity)}(${ctor.join(', ')}) : ${portClass(entity)}
{
    /// <summary>La colección del agregado: el documento de la raíz, con sus hijas dentro.</summary>
    private const string CollectionName = ${csString(collection)};

    private IMongoCollection<BsonDocument> Collection => transactions.Collection(CollectionName);${sortable}

    /// <summary>Una búsqueda en la sesión de la transacción abierta, si la hay.</summary>
    private IFindFluent<BsonDocument, BsonDocument> Find(FilterDefinition<BsonDocument> filter) =>
        transactions.Session is { } session ? Collection.Find(session, filter) : Collection.Find(filter);${lifecycle.documentLiveMembers(entity)}

${methods.join('\n\n')}

    // ─── Mapeo dominio ↔ documento ──────────────────────────────────────────────────────────────

${[...entityFns, ...voFns].join('\n\n')}
}`;
  // La señal del drenaje del cronómetro (inc. 8 del plan 2.26), si algún reclamo la da.
  if (body.includes('SweepPass.Claimed(')) usings.push(sweepPassNamespace(model));
  return { path, content: csFile({ namespace, usings, body }) };
}

// ─── Los finders de las búsquedas (DSL 2.22) ─────────────────────────────────────────────────────

const MONGO_OPERATOR = { gt: '$gt', gte: '$gte', lt: '$lt', lte: '$lte' };

/** La clave del documento que restringe un criterio, y cómo se escribe su valor (el mismo convertidor con que se guarda). */
function documentTarget(model, entity, criterion) {
  const { target } = criterion;
  if (criterion.shadow) return { key: keyOf(model, entity, criterion.shadow.name), write: (expr) => `BsonValues.Of(${expr})` };
  if (target.kind === 'relation') return { key: `${snakeCase(target.relation.name)}_id`, write: (expr) => writeScalar(targetIdField(model, target.relation), expr) };
  if (target.kind === 'vo') return { key: `${keyOf(model, entity, target.field.name)}.${snakeCase(target.sub.name)}`, write: (expr) => writeScalar(target.sub, expr) };
  return { key: keyOf(model, entity, target.field.name), write: (expr) => writeScalar(target.field, asEntityEnum(criterion, expr)) };
}

const foldCall = (shadow) => `TextFold.${shadow.accents ? 'FoldCaseAndAccents' : 'FoldCase'}`;

/** La condición de texto sobre una clave: la expresión regular CITADA (literal) o la igualdad. */
function textCondition(key, match, value, write) {
  // El texto buscado es LITERAL: se escapa antes de componer la expresión, o un punto casaría con cualquier carácter.
  if (match === 'contains') return `new BsonDocument(${csString(key)}, new BsonRegularExpression(Regex.Escape(${value})))`;
  if (match === 'prefix') return `new BsonDocument(${csString(key)}, new BsonRegularExpression("^" + Regex.Escape(${value})))`;
  return `new BsonDocument(${csString(key)}, ${write(value)})`;
}

function documentCondition(model, entity, criterion) {
  const local = csLocal(criterion.name).replace(/^@/, '');
  const prepared = [];
  // La búsqueda libre (DSL 2.32, D13): un $or de expresiones citadas sobre la sombra de cada campo de over.
  if (criterion.op === 'search') {
    const shadow = criterion.targets[0]?.shadow;
    let value = local;
    if (shadow) {
      prepared.push(`var ${local}Folded = ${foldCall(shadow)}(${local});`);
      value = `${local}Folded`;
    }
    const branches = criterion.targets.map((entry) => {
      const { key, write } = documentTarget(model, entity, { target: entry.target, shadow: entry.shadow });
      return textCondition(key, criterion.match, value, write);
    });
    return { local, prepared, condition: `new BsonDocument("$or", new BsonArray { ${branches.join(', ')} })` };
  }
  const { key, write } = documentTarget(model, entity, criterion);
  // `in` (D12): uno de la lista, cada elemento plegado y escrito como se guarda.
  if (criterion.op === 'in') {
    const item = criterion.shadow ? `${foldCall(criterion.shadow)}(item)` : 'item';
    return { local, prepared, condition: `new BsonDocument(${csString(key)}, new BsonDocument("$in", new BsonArray(${local}.Select(item => ${write(item)}))))` };
  }
  let value = local;
  if (criterion.shadow) {
    prepared.push(`var ${local}Folded = ${foldCall(criterion.shadow)}(${local});`);
    value = `${local}Folded`;
  }
  // Distinto (D11): $ne ya deja pasar el documento sin el campo o con null.
  if (criterion.op === 'ne') return { local, prepared, condition: `new BsonDocument(${csString(key)}, new BsonDocument("$ne", ${write(value)}))` };
  const condition =
    criterion.match !== 'exact'
      ? textCondition(key, criterion.match, value, write)
      : RANGE_OPERATORS.has(criterion.op)
        ? `new BsonDocument(${csString(key)}, new BsonDocument(${csString(MONGO_OPERATOR[criterion.op])}, ${write(value)}))`
        : `new BsonDocument(${csString(key)}, ${write(value)})`;
  return { local, prepared, condition };
}

function documentFinderMethods(model, entity) {
  return entityFinders(model, entity).map((finder) => {
    const lines = ['        var conditions = new List<FilterDefinition<BsonDocument>>();'];
    for (const entry of finder.fixed) {
      lines.push(`        conditions.Add(new BsonDocument(${csString(keyOf(model, entity, entry.name))}, ${writeScalar(entry.field, fixedValue(model, entry.field, entry.value))}));`);
    }
    for (const criterion of finder.criteria) {
      const { local, prepared, condition } = documentCondition(model, entity, criterion);
      const member = `filter.${csMember(criterion.name)}`;
      if (criterion.required) {
        lines.push(`        var ${local} = ${member};`, ...prepared.map((line) => `        ${line}`), `        conditions.Add(${condition});`);
      } else {
        // La lista vacía de un `in` tampoco restringe: es como llega la no informada (FS-11), y la explícita es 400 en el borde.
        lines.push(`        if (${member} is ${criterion.op === 'in' ? '{ Count: > 0 }' : '{ }'} ${local})`, '        {', ...prepared.map((line) => `            ${line}`), `            conditions.Add(${condition});`, '        }');
      }
    }
    lines.push('        var query = conditions.Count == 0 ? FilterDefinition<BsonDocument>.Empty : Builders<BsonDocument>.Filter.And(conditions);');
    // El alcance (D4) y lo borrado (DSL 2.28) se SUMAN a los criterios, la vida la última, y la misma consulta da el total.
    if (finder.scope) lines.push(DOCUMENT_SCOPE_LINE);
    if (finder.live) lines.push(lifecycle.DOCUMENT_LIVE_LINE);
    const guards = [hasFilter(finder) ? '        ArgumentNullException.ThrowIfNull(filter);' : null, finder.result === 'page' ? '        ArgumentNullException.ThrowIfNull(pageable);' : null].filter(Boolean);
    const tail =
      finder.result === 'page'
        ? [
            '        // Una tras otra y no en paralelo: dentro de una transacción la sesión no admite operaciones concurrentes.',
            '        var total = transactions.Session is { } session',
            '            ? await Collection.CountDocumentsAsync(session, query, cancellationToken: cancellationToken)',
            '            : await Collection.CountDocumentsAsync(query, cancellationToken: cancellationToken);',
            '        var offset = (int)Math.Min((long)pageable.Page * pageable.Size, int.MaxValue);',
            '        // Un límite 0 en MongoDB es «sin límite»: una página de tamaño 0 no lee nada.',
            '        var documents = pageable.Size == 0 ? new List<BsonDocument>() : await Find(query).Sort(Ordered(pageable.Sort)).Skip(offset).Limit(pageable.Size).ToListAsync(cancellationToken);',
            `        return Page<${entity.name}>.Of([.. documents.Select(ToDomain${entity.name})], pageable, total);`
          ]
        : [
            `        var documents = await Find(query).Sort(Ordered(${defaultSortConstant(finder)})).ToListAsync(cancellationToken);`,
            `        return [.. documents.Select(ToDomain${entity.name})];`
          ];
    return `    public async Task<${resultType(finder, entity)}> ${methodName(finder)}(${finderParameters(finder)})
    {
${[...guards, ...lines, ...tail].join('\n')}
    }`;
  });
}

function sortableBlock(model, entity) {
  const entries = sortablePaths(model, entity).map(([property, path]) => `        [${csString(property)}] = ${csString(path)},`);
  return `

    /// <summary>
    /// Las propiedades por las que se puede ordenar, con su ruta en el documento: la ruta del espejo, la misma que acepta
    /// el <c>?sort=</c> de keel-spring documental. Una que no existe es un error, como la PropertyReferenceException de
    /// Spring Data.
    /// </summary>
    private static readonly Dictionary<string, string> Sortable = new(StringComparer.Ordinal)
    {
${entries.join('\n')}
    };

    /// <summary>
    /// El orden pedido más el <c>_id</c> como último criterio si no está ya: sin desempate, dos páginas consecutivas
    /// pueden repetir un documento y omitir otro.
    /// </summary>
    private static BsonDocument Ordered(IReadOnlyList<SortOrder> sort)
    {
        var order = new BsonDocument();
        foreach (var criterion in sort)
        {
            if (!Sortable.TryGetValue(criterion.Property, out var path))
            {
                throw new InvalidOperationException($"No existe la propiedad '{criterion.Property}' para ordenar ${entity.name}");
            }
            if (!order.Contains(path))
            {
                // Calificado: MongoDB.Driver tiene también un SortDirection.
                order.Add(path, criterion.Direction == ${repositoriesNamespace(model)}.SortDirection.Desc ? -1 : 1);
            }
        }
        if (!order.Contains(${csString(DOCUMENT_ID)}))
        {
            order.Add(${csString(DOCUMENT_ID)}, 1);
        }
        return order;
    }`;
}
