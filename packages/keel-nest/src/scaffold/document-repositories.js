// El ADAPTADOR documental de cada raíz de agregado (incremento 12): `<Raíz>RepositoryImpl` sobre el
// driver oficial de MongoDB, con el mapeo dominio ↔ documento escrito campo a campo. El PUERTO es el
// mismo que en la rama relacional (repositories.js): el dominio no sabe qué almacén hay debajo.
//
// El documento es el de keel-core/gen/document.js, el mismo que escribe keel-spring: el agregado es
// el documento, las hijas van anidadas dentro de la raíz, un value object es un subdocumento y una
// referencia a otro agregado es su id. Cada valor pasa por bson-values.ts, con la representación
// física del contrato.
//
// Lo que aquí escribe el adaptador porque el driver no lo hace:
//   · el BLOQUEO OPTIMISTA: la versión va en el filtro del UPDATE; cero coincidencias es otra escritura
//     que ganó (o un borrado), y sale como conflicto. Un agregado nuevo se INSERTA con la versión 0;
//   · la AUDITORÍA: `created_*` no cambia después de nacer —`$setOnInsert` con la política `all`, la
//     del dominio con `declared`— y `updated_*` se estampa en cada escritura, como el callback de
//     auditoría de Spring Data. Guardar es un `$set` del documento entero y no un reemplazo, para que
//     lo que el dominio no lleva (la auditoría de política) no se pierda.

import { childPageDocument, childPages } from '@keel-system/keel-core/gen/child-pages';
import { persistedMembers, collectInternalEntities, LOCK_VERSION, orderingFieldOf, orderingTieBreakerOf } from '@keel-system/keel-core/gen';
import { inverseFindersOf } from '@keel-system/keel-core/gen/inverse-collections';
import { documentShape, DOCUMENT_ID, storageOf } from '@keel-system/keel-core/gen/document';
import { snakeCase } from '@keel-system/keel-core/gen/naming';
import { idBatchReason } from '@keel-system/keel-core/gen/ref-targets';
import { DIRS, classPath, entityDir, tsModule, tsString } from './render.js';
import { PRECONDITION_FAILED_TS, deleteLoadedDocument, deletesLoaded, loadExpectingAdapter, loadsExpecting } from './conditional-writes.js';
import { domainMembers } from './entities.js';
import { TEXT_FOLD_TS } from './persistence-entities.js';
import { BSON_VALUES_TS } from './document-persistence.js';
import { PERSISTENCE_ERRORS_TS, PAGE_TS, TRANSACTION_CONTEXT_TS, adapterClass, adapterPath, portClass, portPath, isPaginated, naturalKeyFinder, naturalKeyBatchFinder, occupantFinders, uniqueFieldFinders, internalUniqueFinders, constructorOf, emitsDomainEvents, credentialFinders } from './repositories.js';
import { adapterArming, childArming } from './timer.js';
import { childDeadlineFinders } from './repositories.js';
import { documentGuardMethods, documentReconciliationMethods, documentSweepClaimMethods, storedState } from './document-stores.js';
import { sweepPassImport } from './timer.js';
import { entityFinders, finderSignature, RANGE_OPERATORS, sortConstant, sortConstants } from './finders.js';
import { AUDIT_ACTOR_TS } from './audit-actor.js';
import { DOCUMENT_SCOPE_LINE, readScopeDocumentHelpers, readScopeDocumentMethods, readScopeImport } from './read-scope.js';
import { listsUnscoped } from '@keel-system/keel-core/gen/features';
import * as lifecycle from './data-lifecycle.js';
import * as history from './history.js';
import * as paymentSweepClaim from './payment-sweep-claim.js';
import { saveGuardLine, DERIVED_MARK } from './entity-checks.js';
import { sortablePaths } from '@keel-system/keel-core/gen/document';
import { TS_PROJECTION } from '../lib/ts-projection.js';

// ─── Valores ─────────────────────────────────────────────────────────────────

/**
 * El campo id de la raíz a la que apunta una referencia: la referencia se guarda y se lee con SU convertidor. Con un uuid
 * fijo, una referencia a una raíz con id `long` (un legacy: shop-api) se escribía como binario y no se leía.
 */
function refIdField(model, relation) {
  return model.entities.find((candidate) => candidate.name === relation.entity)?.fields.find((field) => field.isId) ?? { base: 'uuid', kind: 'base' };
}

/** La expresión que lleva un valor ESCALAR del dominio al documento (`expr` es el valor del dominio). */
export function writeScalar(field, expr, use) {
  if (field.kind === 'enum') {
    use.enum(field.namedType);
    return use.helper('toEnumName', `${field.namedType}, ${expr}`);
  }
  switch (storageOf(field)) {
    case 'uuid':
      return use.helper('toUuid', expr);
    case 'decimal128':
      return use.helper('toDecimal128', expr);
    case 'long':
      return use.helper('toInt64', expr);
    case 'date':
      return field.base === 'date' ? use.helper('toDay', expr) : expr;
    default:
      return field.base === 'json' ? use.helper('toJsonText', expr) : expr;
  }
}

/** La expresión que lleva un valor ESCALAR del documento al dominio (`expr` es el valor guardado). */
function readScalar(field, expr, use, required) {
  if (field.kind === 'enum') {
    use.enum(field.namedType);
    return use.helper('fromEnumName', `${field.namedType}, ${expr}`);
  }
  switch (storageOf(field)) {
    case 'uuid':
      return use.helper('fromUuid', expr);
    case 'decimal128':
      return use.helper('fromDecimal128', expr);
    case 'long':
      return use.helper('fromInt64', expr);
    case 'date':
      if (field.base === 'date') return use.helper('fromDay', expr);
      return required ? expr : `${expr} ?? null`;
    default:
      if (field.base === 'json') return use.helper('fromJsonText', expr);
      // Un campo opcional ausente del documento (otro cliente no lo escribió) es null, no undefined.
      return required ? expr : `${expr} ?? null`;
  }
}

// ─── Value objects ───────────────────────────────────────────────────────────

/** El par de funciones de un value object: a subdocumento y de vuelta. Los anidados, por recursión. */
function valueObjectFunctions(model, voName, use, done = new Set()) {
  if (done.has(voName)) return [];
  done.add(voName);
  const vo = model.valueObjects.find((candidate) => candidate.name === voName);
  if (!vo) return [];
  use.import({ symbol: vo.name, from: classPath(DIRS.valueObjects, vo.name) });
  const out = [];
  const writes = [];
  const reads = [];
  for (const sub of vo.fields) {
    const key = snakeCase(sub.name);
    const value = `value.${sub.name}`;
    if (sub.kind === 'composite') {
      out.push(...valueObjectFunctions(model, sub.namedType, use, done));
      writes.push(`    ${key}: ${sub.required ? `toDocument${sub.namedType}(${value})` : `${value} == null ? null : toDocument${sub.namedType}(${value})`}`);
      reads.push(sub.required ? `toDomain${sub.namedType}(document.${key})` : `document.${key} == null ? null : toDomain${sub.namedType}(document.${key})`);
    } else {
      writes.push(`    ${key}: ${writeScalar(sub, value, use)}`);
      reads.push(readScalar(sub, `document.${key}`, use, sub.required));
    }
  }
  out.push(`/** ${vo.name} → su subdocumento. */
function toDocument${vo.name}(value: ${vo.name}): BsonDocument {
  return {
${writes.join(',\n')}
  };
}

/** Su subdocumento → ${vo.name}. */
function toDomain${vo.name}(document: BsonDocument): ${vo.name} {
  return new ${vo.name}(${reads.join(', ')});
}`);
  return out;
}

// ─── Entidades ───────────────────────────────────────────────────────────────

/** La clave del documento de un miembro del dominio, leída de la forma neutral. */
function keyOf(model, entity, memberName) {
  const shape = documentShape(model, entity);
  return shape.find((entry) => entry.member === memberName)?.name ?? snakeCase(memberName);
}

function entityFunctions(model, entity, use, vos) {
  const shape = documentShape(model, entity);
  const members = persistedMembers(model, entity);
  const writes = [];
  for (const entry of shape) {
    const value = `entity.${entry.member}`;
    if (entry.kind === 'id' || entry.kind === 'scalar') {
      // Un derivado estructurado (DSL 2.31) se guarda con el valor que calcula su getter.
      const derived = entry.field?.computedSpec ? `    ${DERIVED_MARK}\n` : '';
      writes.push(`${derived}    ${entry.name}: ${writeScalar(entry.field, value, use)}`);
    } else if (entry.kind === 'folded') {
      const folded = members.find((m) => m.kind === 'scalar' && m.name === entry.of)?.folded;
      use.import({ symbol: 'TextFold', from: TEXT_FOLD_TS });
      writes.push(`    ${entry.name}: TextFold.${folded?.accents ? 'foldCaseAndAccents' : 'foldCase'}(entity.${entry.of})`);
    } else if (entry.kind === 'rank') {
      // La posición del valor del CAMPO (`entry.of`), no de la sombra: `entity.<sombra>` no existe en el dominio.
      use.import({ symbol: entry.enum, from: classPath(DIRS.enums, entry.enum) });
      const ranked = members.find((m) => m.kind === 'scalar' && m.name === entry.of)?.ranked;
      const source = `entity.${entry.of}`;
      const position = `Object.values(${entry.enum}).indexOf(${source})`;
      writes.push(`    ${entry.name}: ${ranked?.required ? position : `${source} == null ? null : ${position}`}`);
    } else if (entry.kind === 'ref') {
      writes.push(`    ${entry.name}: ${writeScalar(refIdField(model, entry.relation), value, use)}`);
    } else if (entry.kind === 'subdocument' && entry.valueObject) {
      vos.add(entry.valueObject);
      writes.push(`    ${entry.name}: ${entry.field.required ? `toDocument${entry.valueObject}(${value})` : `${value} == null ? null : toDocument${entry.valueObject}(${value})`}`);
    } else if (entry.kind === 'subdocument' && entry.entity) {
      writes.push(`    ${entry.name}: ${value} == null ? null : toDocument${entry.entity}(${value})`);
    } else if (entry.kind === 'array' && entry.element.valueObject) {
      vos.add(entry.element.valueObject);
      writes.push(`    ${entry.name}: ${value}.map(toDocument${entry.element.valueObject})`);
    } else if (entry.kind === 'array' && entry.element.entity) {
      writes.push(`    ${entry.name}: ${value}.map(toDocument${entry.element.entity})`);
    } else if (entry.kind === 'array') {
      writes.push(`    ${entry.name}: ${value}.map((element) => ${writeScalar(entry.field, 'element', use)})`);
    }
    // `version` y `audit` no salen del dominio: los pone save().
  }

  const reads = [];
  for (const member of domainMembers(model, entity)) {
    const key = keyOf(model, entity, member.name);
    const source = `document.${key}`;
    if (member.kind === 'externalRef') {
      reads.push(`    ${member.name}: ${readScalar(refIdField(model, member.relation), source, use, Boolean(member.relation.required))}`);
    } else if (member.kind === 'relationMany') {
      // El orden de un array de Mongo es el de inserción, que tras reordenar ya no es el del diseño: con un campo de
      // posición, el mapeo lo restablece —y desempata por id—, como el Comparator de keel-spring y la consulta
      // relacional. Sin esto la rama documental devolvía las hijas en el orden en que se guardaron.
      const ordering = orderingFieldOf(model, member.relation.entity);
      const tie = orderingTieBreakerOf(model, member.relation.entity);
      const sorted = ordering
        ? `.sort((a, b) => Number(a.${ordering.name}) - Number(b.${ordering.name}) || (String(a.${tie}) < String(b.${tie}) ? -1 : String(a.${tie}) > String(b.${tie}) ? 1 : 0))`
        : '';
      reads.push(`    ${member.name}: ((${source} ?? []) as BsonDocument[]).map(toDomain${member.relation.entity})${sorted}`);
    } else if (member.kind === 'relationOne') {
      reads.push(`    ${member.name}: ${source} == null ? null : toDomain${member.relation.entity}(${source})`);
    } else {
      const field = member.field;
      if (field.list && field.kind === 'composite') {
        vos.add(field.namedType);
        reads.push(`    ${member.name}: ((${source} ?? []) as BsonDocument[]).map(toDomain${field.namedType})`);
      } else if (field.list) {
        reads.push(`    ${member.name}: ((${source} ?? []) as BsonDocument[keyof BsonDocument][]).map((element) => ${readScalar(field, 'element', use, true)})`);
      } else if (field.kind === 'composite') {
        vos.add(field.namedType);
        reads.push(`    ${member.name}: ${field.required ? `toDomain${field.namedType}(${source})` : `${source} == null ? null : toDomain${field.namedType}(${source})`}`);
      } else {
        reads.push(`    ${member.name}: ${readScalar(field, source, use, field.required || field.isId || field.generated)}`);
      }
    }
  }
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) {
    reads.push(`    ${LOCK_VERSION.field}: document.${LOCK_VERSION.column} == null ? null : Number(document.${LOCK_VERSION.column})`);
  }
  use.import({ symbol: entity.name, from: classPath(entityDir(entity), entity.name) });
  return `/** ${entity.name} → su documento${entity.isAggregateRoot ? '' : ' (anidado dentro del de su raíz)'}. */
function toDocument${entity.name}(entity: ${entity.name}): BsonDocument {
  return {
${writes.join(',\n')}
  };
}

/** Su documento → ${entity.name}. */
function toDomain${entity.name}(document: BsonDocument): ${entity.name} {
  return new ${entity.name}({
${reads.join(',\n')}
  });
}`;
}

// ─── Consultas ───────────────────────────────────────────────────────────────

/**
 * El filtro de un finder por clave (la clave natural o la de un índice condicionado) en rutas del
 * documento, con cada valor convertido como se guarda. Los parámetros son los del PUERTO
 * (repositories.js): mismo nombre, mismo tipo.
 */
function keyFilter(model, entity, finder, use) {
  const members = persistedMembers(model, entity);
  const conditions = [];
  for (const param of finder.params) {
    const member = members.find((m) => m.name === param.name || (m.kind === 'externalRef' && m.name === param.name));
    if (member?.kind === 'externalRef') {
      conditions.push(`${tsString(member.column)}: ${writeScalar(refIdField(model, member.relation), param.name, use)}`);
    } else if (member?.kind === 'vo') {
      const vo = member.vo;
      for (const sub of vo?.fields ?? []) {
        if (sub.kind === 'composite') continue;
        conditions.push(`${tsString(`${snakeCase(member.name)}.${snakeCase(sub.name)}`)}: ${writeScalar(sub, `${param.name}.${sub.name}`, use)}`);
      }
    } else if (member?.kind === 'scalar' && member.folded && !member.folded.filterOnly) {
      // Un campo con `compare: ignore-case` se busca por su SOMBRA plegada, que es lo que la unicidad indexa:
      // por el valor crudo, «Tools» no encontraría la categoría «tools» que el índice dice que ya existe.
      use.import({ symbol: 'TextFold', from: TEXT_FOLD_TS });
      conditions.push(`${tsString(keyOf(model, entity, member.folded.name))}: TextFold.${member.folded.accents ? 'foldCaseAndAccents' : 'foldCase'}(${param.name})`);
    } else if (member?.kind === 'scalar') {
      conditions.push(`${tsString(keyOf(model, entity, member.name))}: ${writeScalar(member.field, param.name, use)}`);
    } else {
      conditions.push(`${tsString(snakeCase(param.name))}: ${param.name}`);
    }
  }
  return `{ ${conditions.join(', ')} }`;
}

// ─── El adaptador ────────────────────────────────────────────────────────────

/** El camino de una hija dentro del documento de la raíz: los nombres de los campos que la anidan. */
function nestedPath(model, from, target, seen = new Set()) {
  for (const relation of from.relations ?? []) {
    if (!relation.internal || relation.backReference || seen.has(relation.entity)) continue;
    const next = model.entities.find((candidate) => candidate.name === relation.entity);
    if (!next) continue;
    const toMany = relation.cardinality === 'one-to-many' || relation.cardinality === 'many-to-many';
    const step = { key: snakeCase(relation.name), toMany };
    if (next === target) return [step];
    const rest = nestedPath(model, next, target, new Set([...seen, from.name]));
    if (rest) return [step, ...rest];
  }
  return null;
}

/** Las líneas que estampan la auditoría DECLARADA (campos del dominio) en la raíz y sus hijas. */
function declaredAuditStamps(model, entity) {
  const lines = [];
  for (const candidate of collectInternalEntities(model, entity).filter((c) => c.persisted)) {
    const declaredTs = candidate.auditTimestamps === 'declared';
    const declaredBy = candidate.auditAuthorship === 'declared';
    if (!declaredTs && !declaredBy) continue;
    const has = (name) => candidate.fields.some((field) => field.name === name);
    const stamps = [
      declaredTs && has('createdAt') ? 'node.created_at ??= now;' : null,
      declaredTs && has('updatedAt') ? 'node.updated_at = now;' : null,
      // La autoría declarada (13h): campos del dominio, con el actor de currentActor().
      // Vacía es AUSENTE: el alta la deja en '' (domain-modeling.md).
      declaredBy && has('createdBy') ? 'node.created_by ||= actor;' : null,
      declaredBy && has('updatedBy') ? 'node.updated_by = actor;' : null
    ]
      .filter(Boolean)
      .join(' ');
    if (!stamps) continue;
    if (candidate === entity) {
      lines.push(stamps.replaceAll('node.', 'document.'));
      continue;
    }
    const path = nestedPath(model, entity, candidate);
    if (!path) continue;
    const nodes = path.reduce(
      (expr, { key, toMany }) => `${expr}.flatMap((node: BsonDocument) => ${toMany ? `(node.${key} ?? []) as BsonDocument[]` : `[node.${key}].filter((child) => child != null) as BsonDocument[]`})`,
      '[document]'
    );
    lines.push(`for (const node of ${nodes}) { ${stamps} }`);
  }
  return lines;
}

function saveMethod(model, entity, use) {
  const idName = entity.idField?.name ?? 'id';
  const versioned = entity.usesOptimisticLocking;
  const policyTimestamps = model.audit?.timestamps === 'all';
  const policyAuthorship = model.audit?.authorship === 'all';
  const lines = [...saveGuardLine(entity), `      const document = toDocument${entity.name}(entity);`];
  const declared = declaredAuditStamps(model, entity);
  if (declared.some((line) => line.includes('now;')) || policyTimestamps) lines.push('      const now = new Date();');
  if (declared.some((line) => line.includes('actor;')) || policyAuthorship) {
    use.import({ symbol: 'currentActor', from: AUDIT_ACTOR_TS });
    lines.push('      const actor = currentActor();');
  }
  lines.push(...declared.map((line) => `      ${line}`));
  lines.push(`      const { ${DOCUMENT_ID}: id, ...fields } = document;`);
  // El historial (DSL 2.29, T1): lo que había, LEÍDO de la base antes de escribirlo y con la sesión de la transacción.
  const recorded = history.recordsHistory(entity);
  if (recorded) lines.push(`      const historyDocument = await this.collection.findOne({ ${DOCUMENT_ID}: id }, { session });`);
  // El armado del plazo (DSL 2.26): el estado que el documento tenía en la base dice si la entidad ENTRA en el estado.
  // Se lee antes de escribirlo, con la sesión de la transacción del caso de uso.
  const lifecycle = entity.lifecycle;
  const lifecycleKey = lifecycle ? entity.fields.find((candidate) => candidate.name === lifecycle.field)?.columns?.name ?? lifecycle.field : null;
  const armingImports = [];
  const arming = lifecycle ? adapterArming(model, entity, armingImports, 'previousState') : null;
  if (arming) {
    for (const imp of armingImports) use.import(imp);
    lines.push(
      `      const previous = await this.collection.findOne({ ${DOCUMENT_ID}: id }, { projection: { ${lifecycleKey}: 1 }, session });`,
      `      const previousState = previous == null ? null : ${use.helper('fromEnumName', `${lifecycle.enumType}, previous.${lifecycleKey}`)};`
    );
  }
  // El armado de los plazos de las HIJAS (G46): el documento guardado, leído con la sesión de la transacción.
  const childImports = [];
  const childArmed = childArming(
    model,
    entity,
    childImports,
    `await this.collection.findOne({ ${DOCUMENT_ID}: id }, { session }).then((row) => (row == null ? null : toDomain${entity.name}(row)))`
  );
  if (childArmed) {
    for (const imp of childImports) use.import(imp);
    lines.push(childArmed.before);
  }
  if (policyTimestamps) lines.push('      // La auditoría de política: `updated_at` en cada escritura, `created_at` solo al nacer.', '      fields.updated_at = now;');
  if (policyAuthorship) lines.push('      // La autoría de política: `updated_by` en cada escritura, `created_by` solo al nacer.', '      fields.updated_by = actor;');
  const onInsert = [policyTimestamps ? 'created_at: now' : null, policyAuthorship ? 'created_by: actor' : null].filter(Boolean);
  const creation = onInsert.length > 0 ? `, $setOnInsert: { ${onInsert.join(', ')} }` : '';
  if (versioned) {
    use.import({ symbol: 'OptimisticLockConflict', from: PERSISTENCE_ERRORS_TS });
    const versionProp = entity.declaresLockVersion ? 'lockVersion' : LOCK_VERSION.field;
    lines.push(`      const expected = entity.${versionProp};
      if (expected == null) {
        // Agregado nuevo: nace con la versión 0, como el @Version de Spring Data al insertar. Un id que ya
        // existe es una violación del _id, que sale como conflicto de integridad.
        fields.${LOCK_VERSION.column} = 0n;${policyTimestamps ? '\n        fields.created_at = now;' : ''}${policyAuthorship ? '\n        fields.created_by = actor;' : ''}
        await this.collection.insertOne({ ${DOCUMENT_ID}: id, ...fields }, { session });
      } else {
        // La versión va en el FILTRO: si otra escritura la subió (o borró el documento) no casa nada, y
        // reaplicar esta reharía en silencio una intención obsoleta.
        fields.${LOCK_VERSION.column} = BigInt(Number(expected) + 1);
        const updated = await this.collection.updateOne(
          { ${DOCUMENT_ID}: id, ${LOCK_VERSION.column}: BigInt(Number(expected)) },
          { $set: fields${creation} },
          { session }
        );
        if (updated.matchedCount === 0) throw new OptimisticLockConflict(${tsString(entity.name)}, String(entity.${idName}));
      }`);
  } else {
    lines.push(`      await this.collection.updateOne({ ${DOCUMENT_ID}: id }, { $set: fields${creation} }, { upsert: true, session });`);
  }
  if (arming) lines.push(arming);
  if (childArmed) lines.push(childArmed.after);
  const emitsEvents = (model.events ?? []).some((event) => event.aggregates.includes(entity.name));
  if (emitsEvents && emitsDomainEvents(model, entity)) {
    // Los eventos que la raíz acumuló salen por el puente DENTRO de esta transacción: con outbox, el documento
    // del outbox y el cambio confirman o abortan juntos; con best-effort, se publican tras el commit.
    lines.push('      await this.events.publish(entity.pullDomainEvents());');
  } else if (emitsEvents) {
    // Sin mensajería nadie los escucha, pero se vacían igual para que el buffer no crezca.
    lines.push('      entity.pullDomainEvents();');
  }
  if (recorded) {
    lines.push(`      const result = toDomain${entity.name}({ ${DOCUMENT_ID}: id, ...fields });
      await this.recordSave(historyDocument == null ? null : this.historySnapshot(toDomain${entity.name}(historyDocument)), result);
      return result;`);
  } else {
    lines.push(`      return toDomain${entity.name}({ ${DOCUMENT_ID}: id, ...fields });`);
  }
  // La copia local de una dependencia replicada se guarda en su PROPIA transacción (el REQUIRES_NEW de keel-spring):
  // a este save se llega también desde la hidratación del lector (onMiss: fetch), que corre dentro de una consulta
  // de solo lectura. Contrapartida deliberada: la copia queda confirmada aunque la lectura falle después.
  const open = entity.replicaOf ? 'inNewTransaction' : 'inTransaction';
  use.import({ symbol: 'asContractError', from: PERSISTENCE_ERRORS_TS });
  // `translate`: si este save ABRE la transacción, la carrera perdida sale ya como el error del diseño (la de repositories.js).
  return `  async save(entity: ${entity.name}): Promise<${entity.name}> {
    return this.transactions.${open}(async (session) => {
${lines.join('\n')}
    }, { translate: asContractError });
  }`;
}

/** El adaptador documental de una raíz. Lo llama repositories.js con el modelo `document`. */
export function renderDocumentAdapter(model, entity) {
  const file = adapterPath(entity);
  const imports = [
    { symbol: 'Inject', from: '@nestjs/common' },
    { symbol: 'Injectable', from: '@nestjs/common' },
    { symbol: 'ClientSession', from: 'mongodb', type: true },
    { symbol: 'Collection', from: 'mongodb', type: true },
    { symbol: 'Document as BsonDocument', from: 'mongodb', type: true },
    { symbol: 'StoredDocument', from: BSON_VALUES_TS, type: true },
    { symbol: portClass(entity), from: portPath(entity) },
    { symbol: 'TransactionContext', from: TRANSACTION_CONTEXT_TS }
  ];
  const helpers = new Set();
  const use = {
    helper: (name, args) => {
      helpers.add(name);
      return `${name}(${args})`;
    },
    enum: (name) => imports.push({ symbol: name, from: classPath(DIRS.enums, name) }),
    import: (imp) => imports.push(imp)
  };

  const involved = collectInternalEntities(model, entity).filter((candidate) => candidate.persisted);
  const vos = new Set();
  const entityFns = involved.map((candidate) => entityFunctions(model, candidate, use, vos));
  const voFns = [];
  const done = new Set();
  for (const vo of vos) voFns.push(...valueObjectFunctions(model, vo, use, done));

  const id = entity.idField;
  const idName = id?.name ?? 'id';
  const idType = id?.tsType ?? 'string';
  const idFilter = `{ ${DOCUMENT_ID}: ${id ? writeScalar(id, idName, use) : idName} }`;
  const methods = [];
  // Las lecturas VIVAS (DSL 2.28, D2): con borrado lógico, toda carga y todo listado del puerto deja fuera lo borrado
  // (`deletedAt: null` casa con el campo nulo y con el ausente). findAllById no: es la lectura por referencia (D3).
  const live = (filter) => lifecycle.liveFilter(entity, filter);
  methods.push(`  async findById(${idName}: ${idType}): Promise<${entity.name} | null> {
    const found = await this.collection.findOne(${live(idFilter)}, { session: this.session });
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  // La carga que compara la versión (api.concurrency, D4), la misma que la del adaptador relacional.
  if (loadsExpecting(model, entity)) {
    imports.push({ symbol: 'PreconditionFailedException', from: PRECONDITION_FAILED_TS });
    methods.push(loadExpectingAdapter(entity, idName, idType));
  }
  if (idBatchReason(model, entity)) {
    methods.push(`  async findAllById(ids: readonly ${idType}[]): Promise<${entity.name}[]> {
    if (ids.length === 0) return [];
    const found = await this.collection
      .find({ ${DOCUMENT_ID}: { $in: ids.map((value) => ${id ? writeScalar(id, 'value', use) : 'value'}) } }, { session: this.session })
      .toArray();
    return found.map(toDomain${entity.name});
  }`);
  }
  // La FK inversa es el campo `<relación>_id` del documento, escrito como el id de su dueño.
  for (const inverse of inverseFindersOf(model, entity.name)) {
    const ownerId = model.entities.find((candidate) => candidate.name === inverse.owner)?.idField;
    const ownerType = ownerId?.tsType ?? 'string';
    const param = `${inverse.relation}Id`;
    const field = `${inverse.relation.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}_id`;
    methods.push(`  async ${inverse.finder}(${param}: ${ownerType}): Promise<${entity.name}[]> {
    const found = await this.collection.find(${live(`{ ${field}: ${ownerId ? writeScalar(ownerId, param, use) : param} }`)}, { session: this.session }).toArray();
    return found.map(toDomain${entity.name});
  }`);
  }

  const finders = [naturalKeyFinder(model, entity), ...occupantFinders(model, entity), ...uniqueFieldFinders(model, entity)].filter(Boolean);
  for (const finder of finders) {
    for (const param of finder.params) imports.push(...param.imports);
    // El finder de un índice condicionado recibe también el estado (es un parámetro más del puerto).
    const filter = live(keyFilter(model, entity, finder, use));
    methods.push(`  async ${finder.name}(${finder.params.map((p) => `${p.name}: ${p.type}`).join(', ')}): Promise<${entity.name} | null> {
    const found = await this.collection.findOne(${filter}, { session: this.session });
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  }

  for (const page of childPages(model, entity.name)) {
    const child = page.owner.child.name;
    const rootId = `${entity.name.charAt(0).toLowerCase()}${entity.name.slice(1)}Id`;
    const { array, sortPaths } = childPageDocument(model, page);
    imports.push(
      { symbol: 'Page', from: PAGE_TS, type: true },
      { symbol: 'Pageable', from: PAGE_TS, type: true },
      { symbol: 'pageOf', from: PAGE_TS },
      { symbol: child, from: classPath(DIRS.entities, child), type: true }
    );
    // G60: las hijas van dentro del documento de la raíz: una agregación (la raíz, sus hijas desplegadas, el orden traducido
    // a su ruta en el documento más el desempate por id, salto y límite) y otra que cuenta solo las suyas.
    methods.push(`  async ${page.method}(${rootId}: string, pageable: Pageable): Promise<Page<${child}>> {
    const paths: Readonly<Record<string, string>> = { ${sortPaths.map(([property, path]) => `${tsString(property)}: ${tsString(path)}`).join(', ')} };
    const sort: Record<string, 1 | -1> = {};
    for (const { property, direction } of pageable.sort) sort[paths[property] ?? property] ??= direction === 'desc' ? -1 : 1;
    sort['_id'] ??= 1;
    const ofRoot = [{ $match: { _id: toUuid(${rootId}) } }, { $unwind: ${tsString(`$${array}`)} }, { $replaceRoot: { newRoot: ${tsString(`$${array}`)} } }];
    const rows = await this.collection.aggregate([...ofRoot, { $sort: sort }, { $skip: pageable.page * pageable.size }, { $limit: pageable.size }], { session: this.session }).toArray();
    const [counted] = await this.collection.aggregate([...ofRoot, { $count: 'total' }], { session: this.session }).toArray();
    return pageOf(rows.map(toDomain${child}), pageable, Number(counted?.total ?? 0));
  }`);
  }

  for (const child of childDeadlineFinders(model, entity)) {
    // La ruta del id de la hija dentro del documento de la raíz (keel-core, childIdDocumentPath).
    const idField = child.owner.child.idField;
    methods.push(`  async ${child.name}(${child.param}: string): Promise<${entity.name} | null> {
    const found = await this.collection.findOne({ ${tsString(child.documentPath)}: ${writeScalar(idField, child.param, use)} }, { session: this.session });
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  }

  for (const exists of internalUniqueFinders(model, entity)) {
    imports.push(...exists.imports);
    if (exists.shadow) imports.push({ symbol: 'TextFold', from: TEXT_FOLD_TS });
    // La ruta dentro del documento de la raíz (keel-core la deriva de documentShape): Mongo la recorre por el array.
    const value = exists.shadow ? exists.value : writeScalar(exists.field, exists.param, use);
    methods.push(`  async ${exists.name}(${exists.param}: ${exists.type}): Promise<boolean> {
    return (await this.collection.countDocuments({ ${tsString(exists.documentPath)}: ${value} }, { session: this.session, limit: 1 })) > 0;
  }`);
  }

  const batch = naturalKeyBatchFinder(model, entity);
  if (batch) {
    imports.push(...batch.param.imports);
    methods.push(`  async ${batch.name}(${batch.signature}): Promise<${entity.name}[]> {
    if (${batch.plural}.length === 0) return [];
    const found = await this.collection
      .find(${live(`{ ${tsString(keyOf(model, entity, batch.field.name))}: { $in: ${batch.plural}.map((value) => ${writeScalar(batch.field, 'value', use)}) } }`)}, { session: this.session })
      .toArray();
    return found.map(toDomain${entity.name});
  }`);
  }

  for (const credential of credentialFinders(model, entity)) {
    // La lista es un array del propio documento: MongoDB casa un array con uno de sus elementos.
    methods.push(`  async ${credential.name}(${credential.param}: string): Promise<${entity.name} | null> {
    const found = await this.collection.findOne(${live(`{ ${tsString(keyOf(model, entity, credential.field.name))}: ${writeScalar(credential.field, credential.param, use)} }`)}, { session: this.session });
    return found == null ? null : toDomain${entity.name}(found);
  }`);
  }
  // Un listado acotado (DSL 2.27) no da el list(pageable) sin scope: la única puerta paginada es su finder.
  if (listsUnscoped(model, entity)) {
    imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true }, { symbol: 'pageOf', from: PAGE_TS });
    imports.push({ symbol: 'Sort', from: 'mongodb', type: true });
    methods.push(`  async list(pageable: Pageable): Promise<Page<${entity.name}>> {
    // Una tras otra y no en paralelo: dentro de una transacción el driver no admite operaciones
    // concurrentes sobre la misma sesión.
    const documents = await this.collection
      .find(${live('{}')}, { session: this.session })
      .sort(withStableOrder(pageable))
      .skip(pageable.page * pageable.size)
      .limit(pageable.size)
      .toArray();
    const total = await this.collection.countDocuments(${live('{}')}, { session: this.session });
    return pageOf(documents.map(toDomain${entity.name}), pageable, total);
  }`);
  }

  // Los finders de las búsquedas (DSL 2.22): los filtros del diseño sobre el documento, y solo esos.
  const searchFinders = documentFinderMethods(model, entity, use, imports);
  if (searchFinders.length > 0) {
    imports.push({ symbol: 'Page', from: PAGE_TS, type: true }, { symbol: 'Pageable', from: PAGE_TS, type: true }, { symbol: 'Sort', from: 'mongodb', type: true });
    for (const finder of entityFinders(model, entity)) if (finder.criteria.length > 0) imports.push({ symbol: finder.filterType, from: portPath(entity), type: true });
  }
  methods.push(...searchFinders);
  // La lectura acotada (DSL 2.27): las cargas y el predicado que los finders acotados suman a su filtro.
  methods.push(...readScopeDocumentMethods(model, entity, imports, { documentId: DOCUMENT_ID, idWrite: (expr) => (id ? writeScalar(id, expr, use) : expr) }));
  const literalPatterns = entityFinders(model, entity).some((finder) => finder.criteria.some((criterion) => criterion.match !== 'exact'));

  // Los reclamos de los barridos que sacan documentos de esta raíz y los de las reconciliaciones que la esperan.
  const claimMethods = [
    ...documentSweepClaimMethods(model, entity),
    ...documentReconciliationMethods(model, entity),
    // El reclamo del barrido de pagos (G11 de la corrida payment de prueba-gelsa).
    ...paymentSweepClaim.documentAdapterMethods(model, entity, [], { keyOf: (member) => keyOf(model, entity, member), storedState: (state) => storedState(model, entity, state) })
  ];
  // La señal del drenaje del cronómetro (inc. 8 del plan 2.26): su import, si algún reclamo la lleva.
  if (claimMethods.some((method) => method.includes('SweepPass.claimed('))) imports.push(sweepPassImport());
  methods.push(...claimMethods);
  methods.push(...documentGuardMethods(model, entity, idFilter, idType, idName));
  methods.push(saveMethod(model, entity, use));
  // Con borrado lógico (DSL 2.28), deleteById MARCA, y la restauración y la carga de la borrada van con él.
  const keyFinder = naturalKeyFinder(model, entity);
  methods.push(
    ...(lifecycle.documentAdapterMethods(model, entity, { idName, idType, idFilter, keyFilter: keyFinder ? keyFilter(model, entity, keyFinder, use) : null, keyFinder, imports }) ?? [
      history.recordsHistory(entity)
        ? `  async deleteById(${idName}: ${idType}): Promise<void> {
    // El agregado es el documento: borrarlo borra también sus hijas, que van dentro.
    await this.transactions.inTransaction(async (session) => {
      const removed = await this.collection.deleteOne(${idFilter}, { session });
      if (removed.deletedCount === 0) return;
${history.historyRecordLine(entity, 'deleted', idName, imports, '      ')}    });
  }`
        : `  async deleteById(${idName}: ${idType}): Promise<void> {
    // El agregado es el documento: borrarlo borra también sus hijas, que van dentro.
    await this.transactions.inTransaction((session) => this.collection.deleteOne(${idFilter}, { session }));
  }`
    ]),
    // El historial de cambios (DSL 2.29): la lectura (D7) y lo que save necesita para escribir su entrada (D2, D3).
    ...history.historyReadMethods(model, entity, imports),
    ...history.historyAdapterHelpers(model, entity, imports)
  );
  if (deletesLoaded(model, entity)) {
    imports.push({ symbol: 'OptimisticLockConflict', from: PERSISTENCE_ERRORS_TS }, { symbol: 'asContractError', from: PERSISTENCE_ERRORS_TS });
    methods.push(
      deleteLoadedDocument(entity, {
        idName,
        idFilter,
        versionProp: entity.declaresLockVersion ? 'lockVersion' : LOCK_VERSION.field,
        versionKey: LOCK_VERSION.column
      })
    );
  }

  for (const name of helpers) imports.push({ symbol: name, from: BSON_VALUES_TS });
  const paginated =
    (isPaginated(model, entity) || searchFinders.length > 0 ? stableOrderHelper(model, entity) : '') +
    sortConstants(model, entity, imports, PAGE_TS) +
    (literalPatterns ? LITERAL_PATTERN : '') +
    readScopeDocumentHelpers(model, entity);
  const body = `/** La colección del agregado: el documento de la raíz, con sus hijas dentro. */
const COLLECTION = ${tsString(entity.collectionName)};

${paginated}/**
 * Adaptador del puerto ${portClass(entity)} sobre el driver de MongoDB. Toma la sesión de la
 * transacción abierta (la abre el UseCaseMediator); sin ella, cada lectura va sola y cada escritura
 * abre la suya.
 */
@Injectable()
export class ${adapterClass(entity)} extends ${portClass(entity)} {
${constructorOf(model, entity, imports)}

  private get collection(): Collection<StoredDocument> {
    return this.transactions.collection(COLLECTION);
  }

  private get session(): ClientSession | undefined {
    return this.transactions.session();
  }

${methods.join('\n\n')}
}

// ─── Mapeo dominio ↔ documento ───────────────────────────────────────────────

${[...entityFns, ...voFns].join('\n\n')}`;
  return { path: file, content: tsModule(file, imports, body) };
}

// ─── Los finders de las búsquedas (DSL 2.22) ─────────────────────────────────

const MONGO_OPERATOR = { gt: '$gt', gte: '$gte', lt: '$lt', lte: '$lte' };

// String.raw: la expresión del escape lleva barras que tienen que llegar tal cual.
const LITERAL_PATTERN = String.raw`/**
 * El texto buscado como LITERAL dentro de una expresión regular: un punto, un asterisco o un corchete del
 * parámetro casan consigo mismos. Sin escapar, ?q=5. casaría con cualquier carácter detrás del 5.
 */
function literalPattern(value: string): string {
  return value.replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&');
}

`;

/** La clave del documento que restringe un criterio, y cómo se escribe su valor (el mismo convertidor con que se guarda). */
function documentTarget(model, entity, criterion, use) {
  const { target } = criterion;
  if (criterion.shadow) return { key: keyOf(model, entity, criterion.shadow.name), write: (expr) => expr };
  if (target.kind === 'relation') {
    const member = persistedMembers(model, entity).find((candidate) => candidate.kind === 'externalRef' && candidate.relation.name === target.relation.name);
    return { key: member?.column ?? `${snakeCase(target.relation.name)}_id`, write: (expr) => writeScalar(refIdField(model, target.relation), expr, use) };
  }
  if (target.kind === 'vo') return { key: `${keyOf(model, entity, target.field.name)}.${snakeCase(target.sub.name)}`, write: (expr) => writeScalar(target.sub, expr, use) };
  // Un enum EN LÍNEA de la entrada es otro tipo que el de la entidad aunque tenga sus valores: el filtro llega con el
  // suyo, y convertirlo con el de la entidad no compila (TS2769; matriz de formas, shape-finder-filter-mongo). El
  // nombre guardado sale del valor, así que el de la entrada da el mismo.
  const input = criterion.input;
  const source = target.field.kind === 'enum' && input?.kind === 'enum' && input.namedType !== target.field.namedType ? input : target.field;
  return { key: keyOf(model, entity, target.field.name), write: (expr) => writeScalar(source, expr, use) };
}

function documentFinderMethods(model, entity, use, imports) {
  const finders = entityFinders(model, entity);
  if (finders.length === 0) return [];
  imports.push({ symbol: 'Filter', from: 'mongodb', type: true });
  return finders.map((finder) => {
    const lines = ['    const conditions: Filter<StoredDocument>[] = [];'];
    for (const entry of finder.fixed) {
      const { code: value, imports: needed } = TS_PROJECTION.valueLiteral(entry.field, entry.value, { model });
      for (const imp of needed) use.import(imp);
      lines.push(`    conditions.push({ ${tsString(keyOf(model, entity, entry.name))}: ${writeScalar(entry.field, value, use)} });`);
    }
    const folded = (shadow, value) => {
      if (!shadow) return value;
      use.import({ symbol: 'TextFold', from: TEXT_FOLD_TS });
      return `TextFold.${shadow.accents ? 'foldCaseAndAccents' : 'foldCase'}(${value})`;
    };
    const textMatch = (key, match, value) =>
      match === 'exact' ? `{ ${tsString(key)}: ${value} }` : `{ ${tsString(key)}: { $regex: ${match === 'prefix' ? "'^' + " : ''}literalPattern(${value}) } }`;
    for (const criterion of finder.criteria) {
      let condition;
      if (criterion.op === 'search') {
        // La búsqueda libre (DSL 2.32, D13): un $or de expresiones CITADAS sobre la sombra de cada campo de over.
        const value = folded(criterion.targets[0]?.shadow, `filter.${criterion.name}`);
        const branches = criterion.targets.map((entry) => textMatch(documentTarget(model, entity, { target: entry.target, shadow: entry.shadow }, use).key, criterion.match, value));
        condition = `{ $or: [${branches.join(', ')}] }`;
      } else {
        const { key, write } = documentTarget(model, entity, criterion, use);
        const value = folded(criterion.shadow, `filter.${criterion.name}`);
        condition =
          criterion.op === 'in'
            ? // Uno de la lista (D12), cada elemento plegado y escrito como se guarda.
              `{ ${tsString(key)}: { $in: filter.${criterion.name}.map((item) => ${write(folded(criterion.shadow, 'item'))}) } }`
            : criterion.op === 'ne'
              ? // Distinto (D11): $ne ya deja pasar el documento sin el campo o con null.
                `{ ${tsString(key)}: { $ne: ${write(value)} } }`
              : criterion.match !== 'exact'
                ? textMatch(key, criterion.match, value)
                : RANGE_OPERATORS.has(criterion.op)
                  ? `{ ${tsString(key)}: { ${MONGO_OPERATOR[criterion.op]}: ${write(value)} } }`
                  : `{ ${tsString(key)}: ${write(value)} }`;
      }
      const statement = `conditions.push(${condition});`;
      // La lista vacía de un `in` tampoco restringe: es como llega la no informada (FS-11), y la explícita es 400 en el borde.
      const present = criterion.op === 'in' ? `filter.${criterion.name} != null && filter.${criterion.name}.length > 0` : `filter.${criterion.name} != null`;
      lines.push(criterion.required ? `    ${statement}` : `    if (${present}) ${statement}`);
    }
    // El alcance (D4) y lo borrado (DSL 2.28) se SUMAN a los criterios, la vida la última, y la misma consulta da el total.
    if (finder.scope) {
      imports.push(readScopeImport());
      lines.push(DOCUMENT_SCOPE_LINE);
    }
    if (finder.live) lines.push(lifecycle.DOCUMENT_LIVE_LINE);
    lines.push('    const query: Filter<StoredDocument> = conditions.length === 0 ? {} : { $and: conditions };');
    if (finder.result === 'page') imports.push({ symbol: 'pageOf', from: PAGE_TS });
    const tail =
      finder.result === 'page'
        ? `    // Una tras otra y no en paralelo: dentro de una transacción el driver no admite operaciones
    // concurrentes sobre la misma sesión.
    const documents = await this.collection
      .find(query, { session: this.session })
      .sort(withStableOrder(pageable))
      .skip(pageable.page * pageable.size)
      .limit(pageable.size)
      .toArray();
    const total = await this.collection.countDocuments(query, { session: this.session });
    return pageOf(documents.map(toDomain${entity.name}), pageable, total);`
        : `    const documents = await this.collection
      .find(query, { session: this.session })
      .sort(withStableOrder({ page: 0, size: 0, sort: ${sortConstant(finder)} }))
      .toArray();
    return documents.map(toDomain${entity.name});`;
    return `  async ${finderSignature(finder, entity)} {
${lines.join('\n')}
${tail}
  }`;
  });
}

function stableOrderHelper(model, entity) {
  const paths = sortablePaths(model, entity);
  return `/** Las propiedades por las que se puede ordenar, con su ruta en el documento. */
const SORTABLE = new Map<string, string>([
${paths.map(([property, path]) => `  [${tsString(property)}, ${tsString(path)}]`).join(',\n')}
]);

/**
 * El orden pedido más el \`_id\` como último criterio si no está ya: sin desempate, dos páginas
 * consecutivas pueden repetir un documento y omitir otro. Una propiedad que no existe es un error,
 * como la PropertyReferenceException de Spring Data.
 */
function withStableOrder(pageable: Pageable): Sort {
  const order: Record<string, 1 | -1> = {};
  for (const { property, direction } of pageable.sort) {
    const path = SORTABLE.get(property);
    if (path == null) throw new Error(\`No existe la propiedad '\${property}' para ordenar ${entity.name}\`);
    order[path] ??= direction === 'desc' ? -1 : 1;
  }
  order['${DOCUMENT_ID}'] ??= 1;
  return order;
}

`;
}
