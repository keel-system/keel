#!/usr/bin/env node
// La persistencia DOCUMENTAL de keel-dotnet contra un MongoDB REAL (incremento 12): lo único que juzga si lo emitido
// sostiene lo que el diseño pidió. `cs-check` dice que compila; esto dice que el documento que escribe el adaptador es el
// del contrato (keel-core/gen/document.js, el mismo que escriben keel-spring y keel-nest) y que los índices, la
// transacción y la traducción de errores hacen lo que dicen. Es el doc-check de keel-nest.
//
// Sobre un MongoDB miembro de un replica set (en contenedor) y por sujeto (las fixtures documentales):
//
//   sondas   un proyecto xUnit generado a partir del modelo (scripts/lib/doc-probes.js) que EJECUTA los adaptadores con
//            la DB_URL de keel-spring tal cual: ida y vuelta, el documento CRUDO contra la forma neutral a todo nivel, la
//            versión obsoleta, la clave natural y el índice condicionado con su error declarado, la carrera de dos
//            transacciones, la auditoría y la página;
//   índices  los vivos (listIndexes) contra keel-core/gen/document.js: nombre, claves en orden, unicidad y filtro
//            parcial, y ninguno de más; crearlos dos veces no falla (la fixture arranca dos veces).
//
//   node packages/keel-dotnet/scripts/doc-check.js [--keep] [--sabotage=<id>] [--only=<sujeto>]
//   npm run doc-check --workspace packages/keel-dotnet
//
// --sabotage=<id> rompe lo emitido CONSERVANDO LA FORMA (sigue compilando), y el check tiene que salir rojo en su
// comprobación:
//   decimal     el decimal se guarda como texto (se ordenaría lexicográficamente)
//   uuid        el uuid se guarda como texto EN LOS DOS SENTIDOS (la ida y vuelta pasa: solo lo ve el documento crudo)
//   version     la versión no va en el filtro del UPDATE (la escritura obsoleta pasa)
//   transient   el clasificador no reconoce el WriteConflict, ni por la etiqueta ni por el código (la carrera sale como 500)
//   constraint  el traductor no reconoce ningún índice (la clave repetida sale como 409 sin code)
//   partial     el filtro parcial lleva el literal del diseño y no la constante guardada (el índice no indexa nada)
//   created     el created_at DECLARADO (un campo del dominio) se reescribe en cada guardado
//   created-policy  el created_at de la auditoría de POLÍTICA (que el dominio no lleva) se reescribe en cada guardado
//   created-by  el created_by de la autoría de política se reescribe en cada guardado
//   created-by-empty  la autoría DECLARADA que el alta deja vacía se guarda vacía, sin el actor (sujeto mailer-mongo-author)
//   id-batch    la lectura por lote por id (FindAllById) se deja el primer id
//   enum        el enum se guarda por su miembro de C# y no por la constante del diseño
//   day         el día se guarda en la zona del proceso, no a medianoche UTC
// y los de los almacenes del generador (incremento 12c):
//   outbox-order   el relay reclama sin el orden de llegada
//   outbox-mark    el reclamo del relay ignora la marca viva (lo reclamado vuelve en la pasada siguiente)
//   guard          la guarda no reconoce el _id repetido (la reentrega sale como error)
//   key-order      el _id del registro de idempotencia con sus campos en otro orden (la ida y vuelta pasa: solo lo ve el crudo)
//   claim-state    el reclamo de un barrido no filtra por su estado de partida
//   claim-stale    el rescate se lleva también lo recién entrado en vuelo (sin cota temporal)
//   claim-order    el reclamo ordena por el _id y no por el campo del diseño
//   reconciliation-held       la lectura de candidatos no excluye los de marca viva
//   reconciliation-threshold  el reclamo de reconciliación se lleva también lo recién encargado
//   reconciliation-expiry     la marca caduca con < y no con el <= de keel-core
//   purge-batch    cada lote borra hasta el corte y no hasta su frontera
//   purge-column   la purga del outbox corta por created_at y no por published_at
//   bridge-session el puente escribe la fila del outbox fuera de la sesión del cambio (sobrevive al aborto)
//   credential     el finder de resolvedBy busca solo en la primera credencial de la lista
//   send-guard     la guarda del envío (mail.sentBy) escribe en la sesión del caso de uso, no confirma al volver
//   fold-accents   TextFold.FoldCaseAndAccents solo baja la caja: la sombra conserva los acentos y la clave natural de
//                  job-dispatch-mongo-compare con otra grafía pasa por otra
// y los del cronómetro y los plazos (DSL 2.26), sobre verification-codes-mongo (sin --only, solo ese sujeto): verde = el
// sabotaje cae en EXACTAMENTE sus casos DL (scripts/lib/timer-probes.js):
//   dl-boundary  dl-no-guard  dl-no-revalidate  dl-no-lease  dl-outside-tx
//
// Los del historial de cambios (DSL 2.29), sobre las variantes -mongo de history-designs.js (sin --only, esas), cada uno en
// EXACTAMENTE sus casos HI (scripts/lib/history-probes.js): hi-outside-tx, hi-full-snapshot, hi-sensitive, hi-author,
// hi-order, hi-unscoped, hi-anonymize-miss y hi-purge-miss.
//
// Necesita el SDK de .NET 10, podman o docker y red la primera vez (NuGet).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { documentIndexes } from '@keel-system/keel-core/gen/document';
import { usesHistory } from '@keel-system/keel-core/gen/history';
import { CHANGE_HISTORY_COLLECTION } from '@keel-system/keel-core/gen/history-store';
import { BATCH_JOB_COLLECTIONS } from '@keel-system/keel-core/gen/batch-store';
import { batchJobStoreOperations } from '@keel-system/keel-core/gen/batch';
import { planFixture, makeWorkspace, UNCOVERED_BRANCHES } from '../test/helpers/workspace.js';
import { docProbeProject, documentDatabaseOf } from './lib/doc-probes.js';
import { DRAIN_SABOTAGES, drainSabotageVerdict, isDrainSabotage } from './lib/timer-probes.js';
import { RELAY_WAKE_SABOTAGES, isRelayWakeSabotage, relayWakeSabotageVerdict } from './lib/relay-wake-probes.js';
import { timerSchedules } from '@keel-system/keel-core/gen/timer-plan';
import { PURGE_TIMER_SABOTAGES, TIMER_SABOTAGES, isPurgeTimerSabotage, isTimerSabotage, purgeTimerSabotageVerdict, timerProbePatch, timerSabotageVerdict, timerSubject, childTimerSubject } from './lib/timer-probes.js';
import { timerPurges } from '@keel-system/keel-core/gen/timer-plan';
import { READ_SCOPE_SABOTAGE_SPECS, READ_SCOPE_SUBJECTS, isReadScopeSabotage, readScopeSabotageVerdict } from './lib/read-scope-probes.js';
import { PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES, paymentSweepFailures } from './lib/db-probes.js';
import { PAYMENT_DOCUMENT_DESIGNS } from '../../keel-core/test/helpers/payment-designs.js';
import { LIFECYCLE_SABOTAGE_SPECS, LIFECYCLE_SUBJECTS, isLifecycleSabotage, lifecycleSabotageVerdict } from './lib/lifecycle-probes.js';
import { HISTORY_SABOTAGE_SPECS, HISTORY_SUBJECTS, isHistorySabotage, historySabotageVerdict } from './lib/history-probes.js';
import { BATCH_SABOTAGE_SPECS, BATCH_SUBJECTS, batchProbePatch, batchSabotageVerdict, isBatchSabotage } from './lib/batch-probes.js';
import { BATCH_JOB_SABOTAGE_SPECS, BATCH_JOB_SUBJECTS, batchJobSabotageVerdict, isBatchJobSabotage } from './lib/batch-job-probes.js';
import { BATCH_KEY_SABOTAGE_SPECS, BATCH_KEY_SUBJECTS, batchKeySabotageVerdict, isBatchKeySabotage } from './lib/batch-key-probes.js';
import { INVARIANT_SABOTAGE_SPECS, invariantCases, invariantSabotageVerdict, isInvariantSabotage } from './lib/invariant-probes.js';
import { SEARCH_SABOTAGE_SPECS, isSearchSabotage, searchCases, searchSabotageVerdict } from './lib/search-probes.js';
import { CHILD_PAGE_SABOTAGE_SPECS, childPageCases, childPageSabotageVerdict, isChildPageSabotage } from './lib/child-page-probes.js';
import { resolveRuntime, startMongo, stopDatabase, run } from '../../keel-nest/scripts/lib/database-container.js';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const only = args.find((arg) => arg.startsWith('--only='))?.split('=')[1] ?? null;

// Los sujetos y lo que cubre cada uno: hijas anidadas en dos niveles, un value object dentro de otro, fechas sin hora y
// listas de escalares (inspection-reports); el reloj y la clave natural del barrido (job-dispatch-mongo); value objects en
// listas, índices condicionados y la auditoría (notification-mailer-mongo); la autoría de política y otra raíz
// referenciada (asset-vault). Los mecanismos del 12c (mensajería, barridos, registro de idempotencia, reconciliación)
// no los mide esto: sobre documentos todavía se rechazan.
const SUBJECTS = [
  { name: 'inspection-reports' },
  // Los pagos sobre documentos (G11 de PLAN-CORRIDAS-GELSA.md): el reclamo del barrido de pagos, PS1 a PS7. El MISMO diseño
  // que miden keel-spring y keel-nest (keel-core/test/helpers/payment-designs.js).
  ...PAYMENT_DOCUMENT_DESIGNS.map((design) => ({ name: design.name, from: design.from, mutate: (manifest, layers) => design.mutate(layers, manifest) })),
  { name: 'job-dispatch-mongo' },
  { name: 'notification-mailer-mongo' },
  { name: 'asset-vault' },
  // El cronómetro y los plazos (DSL 2.26): DL-1 a DL-10 y R1 contra el almacén documental.
  { name: 'verification-codes-mongo' },
  // La sombra PLEGADA sobre documentos: ninguna fixture documental declara `compare`, así que se deriva de
  // job-dispatch-mongo con la clave natural plegada (la misma derivada que el doc-check de keel-nest).
  {
    name: 'job-dispatch-mongo-compare',
    from: 'job-dispatch-mongo',
    mutate(manifest, layers) {
      manifest.service.name = 'job-dispatch-mongo-compare';
      layers.domain.entities.Job.fields.reference.compare = 'ignore-case-accents';
    }
  },
  // La silueta de un legacy sobre documentos: ids `long`, el orden por un enum (la sombra de rango) y la lectura por la FK
  // inversa. Ninguna fixture documental la tiene; se deriva de shop-api (relacional) cambiando solo el modelo.
  {
    name: 'shop-api-mongo',
    from: 'shop-api',
    mutate(manifest, layers) {
      manifest.service.name = 'shop-api-mongo';
      layers.persistence.default.model = 'document';
    }
  },
  // `optimisticLocking: declared` sobre documentos: la versión que declara el dominio (el MISMO parche que compila cs-check).
  ...UNCOVERED_BRANCHES.filter((branch) => ['mailer-mongo-lock', 'jobs-mongo-finder', 'mailer-mongo-author', 'catalog-conditional-mongo', ...READ_SCOPE_SUBJECTS.document, ...LIFECYCLE_SUBJECTS.document, ...HISTORY_SUBJECTS.document, ...BATCH_SUBJECTS.document, ...BATCH_JOB_SUBJECTS.document, ...BATCH_KEY_SUBJECTS.document, 'catalog-invariants-mongo', 'catalog-search-mongo', 'mailer-mongo-optional-vo', 'inbox-child-deadline-mongo', 'mailer-child-page-mongo'].includes(branch.name)).map((branch) => ({
    name: branch.name,
    from: branch.from,
    mutate: (manifest, layers) => branch.mutate(manifest, layers, branch.name),
    // conduit no era sujeto de doc-check: sus sondas GENERALES no saben de una clave natural de dos referencias (todas las
    // muestras de Follow y Favorite apuntan a la misma raíz asegurada y chocan) ni del conflicto transitorio de Profile.
    // Es un hueco de las sondas, no de la lectura acotada: aquí solo se juzgan las RS (PLAN-DSL-227, inc. 3).
    readScopeOnly: branch.name === 'conduit-scoped',
    // cards-logical-mongo (profile-directory sobre documentos, DSL 2.28) tropieza con lo mismo que conduit en Profile: una raíz
    // con clave natural y sin bloqueo optimista, en la que la sonda GENERAL del conflicto transitorio no ve el 409. Su Save no
    // lo toca el ciclo de vida: aquí se juzgan solo los casos LC, RT y PD (PLAN-DSL-228, inc. 3).
    lifecycleOnly: branch.name === 'cards-logical-mongo',
    // La misma ficha con historial (DSL 2.29): se juzgan los casos HI y los del ciclo de vida que la acompañan (PLAN-DSL-229, inc. 3).
    historyOnly: ['cards-history-mongo', 'cards-history-anonymize-mongo'].includes(branch.name)
  }))
].filter((subject) =>
  only
    ? only.split(',').includes(subject.name)
    : isBatchSabotage(sabotage)
      ? BATCH_SUBJECTS.document.includes(subject.name)
    : isBatchJobSabotage(sabotage)
      ? BATCH_JOB_SUBJECTS.document.includes(subject.name)
    : isBatchKeySabotage(sabotage)
      ? BATCH_KEY_SUBJECTS.document.includes(subject.name)
    : isInvariantSabotage(sabotage)
      ? subject.name === 'catalog-invariants-mongo'
    : isSearchSabotage(sabotage)
      ? subject.name === 'catalog-search-mongo'
    : isChildPageSabotage(sabotage)
      ? subject.name === 'mailer-child-page-mongo'
    : PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES[sabotage]
      ? PAYMENT_DOCUMENT_DESIGNS.some((design) => design.name === subject.name)
    : isHistorySabotage(sabotage)
      ? HISTORY_SUBJECTS.document.includes(subject.name)
      : isLifecycleSabotage(sabotage)
      ? LIFECYCLE_SUBJECTS.document.includes(subject.name)
      : isReadScopeSabotage(sabotage)
      ? READ_SCOPE_SUBJECTS.document.includes(subject.name)
      : isDrainSabotage(sabotage)
      ? subject.name === 'job-dispatch-mongo'
      : isPurgeTimerSabotage(sabotage) || isRelayWakeSabotage(sabotage)
      ? subject.name === 'notification-mailer-mongo'
      : !isTimerSabotage(sabotage) || subject.name === 'verification-codes-mongo'
);

// Los sabotajes: [archivo (sufijo, en todos los sujetos), texto, sustituto].
// El fin de línea de lo emitido (la llamada sigue en la línea siguiente).
const NL = String.fromCharCode(10);
const SABOTAGES = {
  // El reclamo cambia el estado sin subir la versión: con --only=notification-mailer-mongo o job-dispatch-mongo, cae GV-1.
  'claim-no-version': ['Repositories/', /, \{ "\$inc", new BsonDocument\("lock_version", 1\) \}/g, ''],
  // El reclamo del barrido de pagos (G11): con --only=payment-checkout-mongo, cada uno cae en exactamente sus casos PS.
  'payment-sweep-no-lease': ['Repositories/PaymentRepository.cs', 'new BsonDocument("$set", new BsonDocument("awaiting_since", leasedAt))', 'new BsonDocument("$set", new BsonDocument("awaiting_since", BsonValues.Of(staleBefore.AddSeconds(-1))))'],
  'payment-sweep-cutoff': ['Repositories/PaymentRepository.cs', '{ "awaiting_since", new BsonDocument("$lt", BsonValues.Of(staleBefore)) }', '{ "awaiting_since", new BsonDocument("$lt", BsonValues.Of(DateTimeOffset.UtcNow.AddDays(1))) }'],
  // La escritura condicional (api.concurrency): con --only=catalog-conditional-mongo, cada uno cae en su caso CW.
  'cw-ignore-expected': ['Repositories/ProductRepository.cs', 'expectedVersions.Contains(version)', 'expectedVersions.Count >= 0'],
  'cw-stale-version': ['Repositories/ProductRepository.cs', 'return ToDomainProduct(new BsonDocument(', 'return expected is not null ? entity : ToDomainProduct(new BsonDocument('],
  // La fila que otra petición ya borró sale como el conflicto y no como false (G127): cae CW-14.
  'cw-delete-gone-conflict': ['Repositories/ProductRepository.cs', 'if (present == 0)', 'if (present < 0)'],
  // El borrado condicional borra aunque la valla de la versión no case (G116): cae CW-13.
  'cw-delete-unversioned': ['Repositories/ProductRepository.cs', '                if (fenced == 0)' + NL + '                {' + NL + '                    throw new OptimisticLockConflict', '                if (fenced < 0)' + NL + '                {' + NL + '                    throw new OptimisticLockConflict'],
  'cw-collapse-409': [
    'Persistence/PersistenceErrors.cs',
    '        if (error is OptimisticLockConflict or WriteConflictExhaustedException)',
    '        if (error is OptimisticLockConflict)' + NL + '        {' + NL + '            return new PreconditionFailedException();' + NL + '        }' + NL + '        if (error is OptimisticLockConflict or WriteConflictExhaustedException)'
  ],
  // Una página fuera de rango lleva los totales reales, y no la forma de la página vacía del contrato.
  'empty-page': ['Repository/Page.cs', 'if (items.Count == 0)', 'if (items.Count < 0)'],
  // El orden por un enum (shop-api-mongo): la sombra de rango mapeada a la clave del nombre, que es ordenar alfabéticamente.
  'rank-sort': ['Repositories/', /\["(\w+)Rank"\] = "(\w+)_rank"/g, '["$1Rank"] = "$2"'],
  // La lectura por la FK inversa (shop-api-mongo) se deja una de las filas de su dueño.
  'inverse-finder': ['Repositories/', /(var found = await Find\(new BsonDocument\("\w+_id", BsonValues\.Of\(\w+Id\)\)\)\.ToListAsync\(cancellationToken\);\s+return \[\.\. found)\.Select/g, '$1.Skip(1).Select'],
  decimal: ['Persistence/BsonValues.cs', 'public static BsonValue Of(decimal value) => new BsonDecimal128(new Decimal128(value));', 'public static BsonValue Of(decimal value) => new BsonString(value.ToString(System.Globalization.CultureInfo.InvariantCulture));'],
  uuid: [
    'Persistence/BsonValues.cs',
    'BsonBinaryData { SubType: BsonBinarySubType.UuidStandard } binary => binary.ToGuid(GuidRepresentation.Standard),',
    'BsonString text => Guid.Parse(text.Value),'
  ],
  version: ['Repositories/', '{ "lock_version", new BsonInt64(expected.Value) } }', '{ "lock_version", new BsonDocument("$exists", true) } }'],
  transient: ['Persistence/PersistenceErrors.cs', 'mongo.HasErrorLabel("TransientTransactionError")', 'mongo.HasErrorLabel("TransientTransactionErrorX")'],
  'created-policy': ['Repositories/', 'fields["updated_at"] = now;', 'fields["updated_at"] = now; fields["created_at"] = now;'],
  // La autoría de política (13h): created_by se reescribe en cada guardado.
  // La lectura por lote por id (los embebidos de una página) se deja el primer id.
  'id-batch': ['Repositories/', 'new BsonDocument("$in", new BsonArray(keys.Select(', 'new BsonDocument("$in", new BsonArray(keys.Skip(1).Select('],
  // Los finders (DSL 2.22): el texto buscado como patrón y no como literal, y el where que no filtra.
  'finder-literal': ['Repositories/', 'new BsonRegularExpression("^" + Regex.Escape(', 'new BsonRegularExpression("^" + ('],
  'finder-where': ['Repositories/', /conditions\.Add\(new BsonDocument\("status", [^;]+\);\n/g, ''],
  'created-by': ['Repositories/', 'fields["updated_by"] = actor;', 'fields["updated_by"] = actor; fields["created_by"] = actor;'],
  // La autoría declarada: el "" del alta cuenta como valor.
  'created-by-empty': ['Persistence/BsonValues.cs', 'if (current.IsBsonNull || current is BsonString { Value: "" }', 'if (current.IsBsonNull'],
  constraint: ['Persistence/PersistenceErrors.cs', 'detail.IndexOf("index: " + index, StringComparison.Ordinal)', 'detail.IndexOf("index: " + index + "-", StringComparison.Ordinal)'],
  partial: ['Persistence/DocumentIndexes.cs', 'PartialFilterExpression = new BsonDocument("status", "', 'PartialFilterExpression = new BsonDocument("status", "x'],
  created: ['Persistence/BsonValues.cs', 'if (current.IsBsonNull || current is BsonString { Value: "" }', 'if (true || current.IsBsonNull || current is BsonString { Value: "" }'],
  enum: ['Persistence/BsonValues.cs', 'where T : struct, System.Enum => new BsonString(constant(value));', 'where T : struct, System.Enum => new BsonString(value.ToString());'],
  day: ['Persistence/BsonValues.cs', 'new DateTimeOffset(value.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero)', 'new DateTimeOffset(value.ToDateTime(TimeOnly.MinValue), TimeSpan.FromHours(-5))'],
  // Los almacenes del generador (incremento 12c).
  'outbox-order': ['Outbox/OutboxRelayStore.cs', 'Sort = new BsonDocument("created_at", 1), ', ''],
  'outbox-mark': [
    'Outbox/OutboxRelayStore.cs',
    'new BsonDocument("$or", new BsonArray { new BsonDocument("claimed_at", BsonNull.Value), new BsonDocument("claimed_at", new BsonDocument("$lte", claimCutoff)) })',
    'new BsonDocument()'
  ],
  guard: ['Idempotency/IdempotencyGuard.cs', 'when (PersistenceErrors.DuplicateKeyMessage(error) is not null)', 'when (PersistenceErrors.DuplicateKeyMessage(error) is null)'],
  'key-order': [
    'Persistence/IdempotencyStore.cs',
    'new BsonDocument { { "operation_scope", BsonValues.Of(scope) }, { "idempotency_key", BsonValues.Of(idempotencyKey) } }',
    'new BsonDocument { { "idempotency_key", BsonValues.Of(idempotencyKey) }, { "operation_scope", BsonValues.Of(scope) } }'
  ],
  'claim-state': ['Repositories/', 'new BsonDocument("$in", new BsonArray {', 'new BsonDocument("$nin", new BsonArray {'],
  'claim-stale': ['Repositories/', 'new BsonDocument("$lt", staleBefore)', 'new BsonDocument("$lt", claimedAt)'],
  'claim-order': ['Repositories/', '{ Sort = new BsonDocument(', '{ Sort = new BsonDocument("_id", 1).Add('],
  'reconciliation-held': ['Repositories/', 'new BsonDocument("$nin", new BsonArray(held))', 'new BsonDocument("$nin", new BsonArray())'],
  'reconciliation-threshold': ['Repositories/', 'new BsonDocument("$lt", BsonValues.Of(unansweredBefore))', 'new BsonDocument("$lt", BsonValues.Of(now.AddDays(1)))'],
  'reconciliation-expiry': ['Persistence/ReconciliationClaimStore.cs', 'new BsonDocument("$lte", BsonValues.Of(expiredBefore))', 'new BsonDocument("$lt", BsonValues.Of(expiredBefore))'],
  'purge-batch': ['Purge/TablePurges.cs', '{ "$lte", BsonValues.Of(upTo) }', '{ "$lte", BsonValues.Of(cutoff) }'],
  'purge-column': ['Purge/TablePurges.cs', 'new BsonDocument("published_at", ', 'new BsonDocument("created_at", '],
  'bridge-session': ['DomainEventBridge.cs', 'InsertManyAsync(session, rows, ', 'InsertManyAsync(rows, '],
  // resolvedBy (12e): el finder por credencial busca solo en la PRIMERA de la lista.
  credential: ['Repositories/', 'new BsonDocument("credential_keys", ', 'new BsonDocument("credential_keys.0", '],
  // La guarda del envío (mail.sentBy, 12e) escribe en la sesión del caso de uso: su marca se deshace con ella.
  'send-guard': ['Repositories/', 'Sin sesión: confirma al volver.' + NL + '        var document = await Collection.FindOneAndUpdateAsync<BsonDocument>(' + NL, 'Sin sesión: confirma al volver.' + NL + '        var document = await Collection.FindOneAndUpdateAsync<BsonDocument>(transactions.Session!,' + NL],
  // El plegado (DSL 2.14), en la derivada job-dispatch-mongo-compare.
  'fold-accents': ['Persistence/TextFold.cs', 'return kept.ToString().Normalize(NormalizationForm.FormC).ToLowerInvariant();', 'return value.ToLowerInvariant();'],
  // El cronómetro y los plazos (DSL 2.26): cada uno cae en exactamente sus casos DL (scripts/lib/timer-probes.js).
  ...Object.fromEntries(Object.entries(TIMER_SABOTAGES).map(([id, spec]) => [id, spec.document])),
  // Las purgas en modo clúster (DSL 2.26, inc. 7): sobre notification-mailer-mongo, caen PT_R1 y PT_RC1.
  ...Object.fromEntries(Object.entries(PURGE_TIMER_SABOTAGES).map(([id, spec]) => [id, spec.document])),
  // El drenaje del schedule (DSL 2.26, inc. 8): sobre job-dispatch-mongo, caen DR1 o DR3 del bloque del reclamo.
  ...Object.fromEntries(Object.entries(DRAIN_SABOTAGES).map(([id, spec]) => [id, spec.document])),
  // El relay por réplica (DSL 2.26, inc. 9): sobre notification-mailer-mongo, caen RW1 o RW3.
  ...Object.fromEntries(Object.entries(RELAY_WAKE_SABOTAGES).map(([id, spec]) => [id, spec.document])),
  // La lectura acotada (DSL 2.27): sobre vault-scoped-mongo y conduit-scoped, cada uno cae en exactamente sus casos RS.
  ...Object.fromEntries(Object.entries(READ_SCOPE_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // El ciclo de vida del dato (DSL 2.28): sobre cards-logical-mongo y codes-anonymize-mongo, cada uno en exactamente sus
  // casos. pd-log-value no tiene qué romper en documental (ver scripts/lib/lifecycle-probes.js).
  ...Object.fromEntries(Object.entries(LIFECYCLE_SABOTAGE_SPECS).filter(([, spec]) => spec.document).map(([id, spec]) => [id, spec.document])),
  // El historial de cambios (DSL 2.29): sobre los sujetos documentales de history-designs.js, cada uno en exactamente sus casos HI.
  ...Object.fromEntries(Object.entries(HISTORY_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los lotes (DSL 2.30): sobre catalog-batch-mongo, cada uno cae en exactamente sus casos BA.
  ...Object.fromEntries(Object.entries(BATCH_SABOTAGE_SPECS).filter(([id]) => id !== 'ba-atomic-no-tx').map(([id, spec]) => [id, spec.document])),
  // Los lotes asíncronos (DSL 2.30, fase B): sobre catalog-batch-async-mongo, cada uno cae en exactamente sus casos BJ.
  ...Object.fromEntries(Object.entries(BATCH_JOB_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los lotes síncronos con clave (DSL 2.30, D15): sobre catalog-batch-keyed-mongo, cada uno cae en exactamente sus casos
  // BK. bk-keep-failed no: el todo o nada con clave solo tiene sujeto relacional (BATCH_KEY_DESIGNS).
  ...Object.fromEntries(Object.entries(BATCH_KEY_SABOTAGE_SPECS).filter(([id]) => id !== 'bk-keep-failed').map(([id, spec]) => [id, spec.document])),
  // La guarda del agregado (DSL 2.31): sobre catalog-invariants-mongo, cada uno cae en exactamente sus casos IC y CP.
  ...Object.fromEntries(Object.entries(INVARIANT_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // La búsqueda de 2.32: sobre catalog-search-mongo, cada uno cae en exactamente sus casos FS y SO.
  ...Object.fromEntries(Object.entries(SEARCH_SABOTAGE_SPECS).filter(([, spec]) => spec.document).map(([id, spec]) => [id, spec.document])),
  ...Object.fromEntries(Object.entries(CHILD_PAGE_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document]))
};
// El sabotaje del uuid tiene que cambiar las DOS direcciones (si no, la ida y vuelta lo cazaría sola): también al escribir.
// Y el del clasificador, sus DOS vías: la etiqueta y el código 112 dicen lo mismo, así que quitar una sola es una mutación
// equivalente (medido: con solo la etiqueta, doc-check seguía en verde).
const SECOND = {
  transient: ['Persistence/PersistenceErrors.cs', 'if (cause is MongoCommandException { Code: 112 } || cause is MongoWriteException { WriteError.Code: 112 })', 'if (cause is MongoCommandException { Code: -112 } || cause is MongoWriteException { WriteError.Code: -112 })'],
  uuid: ['Persistence/BsonValues.cs', 'public static BsonValue Of(Guid value) => new BsonBinaryData(value, GuidRepresentation.Standard);', 'public static BsonValue Of(Guid value) => new BsonString(value.ToString());']
};

const results = [];
function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function dotnet(cwd, dotnetArgs, env = {}) {
  const result = spawnSync('dotnet', dotnetArgs, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', ...env },
    maxBuffer: 64 * 1024 * 1024
  });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const runtime = resolveRuntime();
if (!step('podman o docker disponible', Boolean(runtime), runtime ?? 'instala podman (o docker) y arráncalo')) process.exit(1);
let database;
try {
  database = await startMongo(runtime);
  step('MongoDB en replica set, en contenedor', true, `puerto ${database.port}`);
} catch (error) {
  step('MongoDB en replica set, en contenedor', false, error.message);
  process.exit(1);
}

const root = makeWorkspace('keel-dotnet-doc-check-');
const subjects = [];
class Abort extends Error {
  constructor(code) {
    super(`doc-check abortado (${code})`);
    this.code = code;
  }
}
let aborted = 0;
try {
  const projects = [];
  for (const subject of SUBJECTS) {
    const { model, files } = await planFixture(subject.from ?? subject.name, { mutate: subject.mutate ?? null });
    const probes = docProbeProject(model);
    // Lo que escribiría el agente en la entidad con plazo: el método semántico que llaman los casos DL.
    // Y en el handler de un lote, el de la sonda: guarda UN elemento (scripts/lib/batch-probes.js).
    for (const file of [...files.map((emitted) => batchProbePatch(model, timerProbePatch(model, emitted), files)), ...probes.files]) {
      const target = path.join(root, subject.name, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content);
      if (file.path === 'global.json') fs.writeFileSync(path.join(root, 'global.json'), file.content);
    }
    projects.push(`${subject.name}/tests/${probes.name}/${probes.name}.csproj`);
    subjects.push({ ...subject, model, files, probes });
  }
  if (sabotage) {
    let applied = 0;
    for (const [suffix, from, to, guard] of [SABOTAGES[sabotage], SECOND[sabotage]].filter(Boolean)) {
      for (const { name } of subjects) {
        for (const file of walk(path.join(root, name, 'src'))) {
          if (!file.replaceAll('\\', '/').includes(suffix)) continue;
          const content = fs.readFileSync(file, 'utf8');
          if (guard && !guard.test(content)) continue;
          // Una cadena se sustituye entera; una expresión regular (con su `g`), donde case.
          const changed = typeof from === 'string' ? content.replaceAll(from, to) : content.replace(from, to);
          if (changed !== content) {
            fs.writeFileSync(file, changed);
            applied += 1;
          }
        }
      }
    }
    if (!SABOTAGES[sabotage] || applied === 0) {
      console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy (¿cambió el texto?). Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
      throw new Abort(2);
    }
    console.log(`(sabotaje: ${sabotage}, en ${applied} archivo(s))`);
  }
  fs.writeFileSync(path.join(root, 'DocCheck.slnx'), ['<Solution>', ...projects.map((p) => `  <Project Path="${p}" />`), '</Solution>', ''].join('\n'));

  const built = dotnet(root, ['build', 'DocCheck.slnx', '-c', 'Release']);
  if (!step(`los ${subjects.length} sujetos y sus sondas compilan`, built.ok)) {
    console.error([...new Set(built.output.split('\n').filter((line) => /(error|warning) [A-Za-z]+\d+/.test(line)))].slice(0, 60).join('\n'));
    throw new Abort(1);
  }

  // ─── Las sondas, contra el motor ──────────────────────────────────────────────────────────────
  // La URL con la forma de la de keel-spring, uuidRepresentation incluida: la misma DB_URL tiene que servir.
  const url = `mongodb://127.0.0.1:${database.port}/{database}?directConnection=true&uuidRepresentation=standard`;
  const tested = dotnet(root, ['test', '--solution', 'DocCheck.slnx', '--no-build', '-c', 'Release'], { DOC_CHECK_URL: url });
  const failures = tested.output.split('\n').filter((line) => /^\s*(con errores|failed)\s/i.test(line)).map((line) => line.trim());
  for (const subject of subjects) {
    const mine = failures.filter((line) => line.includes(` ${subject.probes.name}.`));
    const ran = tested.output.includes(`${subject.probes.name}.dll`);
    // El del barrido de pagos (G11): verde si caen EXACTAMENTE sus casos PS.
    if (PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES[sabotage] && subject.model.payments?.reconciliation?.sweep) {
      const failed = paymentSweepFailures(mine);
      const want = [...PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES[sabotage]].sort();
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && failed.join() === want.join(), `esperaba [${want.join(', ')}], cayeron [${failed.join(', ')}]`);
      continue;
    }
    // La guarda del agregado (DSL 2.31): verde si caen EXACTAMENTE sus casos IC/CP (sin los que enmascara el documental).
    if (isInvariantSabotage(sabotage) && invariantCases(subject.model).length > 0) {
      const verdict = invariantSabotageVerdict(mine, sabotage, subject.model, { document: true });
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${verdict.masked.length > 0 ? `; enmascarados: ${verdict.masked.join(', ')} (Save transaccional, Decimal128)` : ''}`);
      continue;
    }
    // La página de las hijas (G60): verde si caen EXACTAMENTE sus casos CL.
    if (isChildPageSabotage(sabotage) && childPageCases(subject.model).length > 0) {
      const verdict = childPageSabotageVerdict(mine, sabotage, subject.model);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // La búsqueda de 2.32: verde si caen EXACTAMENTE sus casos FS/SO.
    if (isSearchSabotage(sabotage) && searchCases(subject.model).length > 0) {
      const verdict = searchSabotageVerdict(mine, sabotage, subject.model, { engine: 'mongodb' });
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isBatchKeySabotage(sabotage)) {
      const verdict = batchKeySabotageVerdict(mine, sabotage, subject.model);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isBatchJobSabotage(sabotage)) {
      const verdict = batchJobSabotageVerdict(mine, sabotage);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isBatchSabotage(sabotage)) {
      const verdict = batchSabotageVerdict(mine, sabotage, subject.model, 'mongodb');
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isHistorySabotage(sabotage)) {
      const verdict = historySabotageVerdict(mine, sabotage, subject.model);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isLifecycleSabotage(sabotage)) {
      const verdict = lifecycleSabotageVerdict(mine, sabotage, subject.model, { engine: 'mongodb' });
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isReadScopeSabotage(sabotage)) {
      const verdict = readScopeSabotageVerdict(mine, sabotage, subject.model);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isRelayWakeSabotage(sabotage)) {
      const verdict = relayWakeSabotageVerdict(mine, sabotage);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (sabotage === 'claim-no-version') {
      // GV-1: verde si caen sus sondas (la de la guarda y la del lote de la cola) y ninguna otra.
      const ours = (line) => /_GV1_|_SeLlevaElLoteEnOrdenAlDestino/.test(line);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && mine.length > 0 && mine.every(ours), mine.join('; ').slice(0, 600));
      continue;
    }
    if (isDrainSabotage(sabotage)) {
      const verdict = drainSabotageVerdict(mine, sabotage);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isPurgeTimerSabotage(sabotage) && (timerPurges(subject.model).length > 0 || timerSchedules(subject.model).length > 0)) {
      const verdict = purgeTimerSabotageVerdict(mine, sabotage);
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isTimerSabotage(sabotage) && (timerSubject(subject.model) || childTimerSubject(subject.model))) {
      const verdict = timerSabotageVerdict(mine, sabotage, 'document');
      step(`${subject.name}: sabotaje ${sabotage} cae en exactamente sus casos`, ran && verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (subject.historyOnly) {
      const judged = mine.filter((line) => /_(HI|LC|RT|PD)\d+_/.test(line));
      step(`${subject.name}: el historial (HI-*) y el ciclo de vida (LC-*, RT-*) contra MongoDB`, ran && judged.length === 0, ran ? judged.join('; ') : 'las sondas no se ejecutaron');
      continue;
    }
    if (subject.lifecycleOnly) {
      const lifecycle = mine.filter((line) => /_(LC|RT|PD)\d+_/.test(line));
      step(`${subject.name}: el ciclo de vida del dato (LC-*, RT-*) contra MongoDB`, ran && lifecycle.length === 0, ran ? lifecycle.join('; ') : 'las sondas no se ejecutaron');
      continue;
    }
    if (subject.readScopeOnly) {
      const scoped = mine.filter((line) => /_RS\d+_/.test(line));
      step(`${subject.name}: la lectura acotada (RS-*) contra MongoDB`, ran && scoped.length === 0, ran ? scoped.join('; ') : 'las sondas no se ejecutaron');
      continue;
    }
    step(`${subject.name}: los adaptadores guardan, leen y traducen contra MongoDB`, ran && mine.length === 0, ran ? mine.join('; ') : 'las sondas no se ejecutaron');
  }
  if (!tested.ok && failures.length === 0) console.error(tested.output.split('\n').slice(-40).join('\n'));
  if (process.env.DOC_CHECK_VERBOSE || (!tested.ok && sabotage == null)) console.log(detailOf(tested.output));
  const total = Number(/total: (\d+)/.exec(tested.output)?.[1] ?? 0);
  step('las sondas se ejecutaron', total > 0, `${total} sondas`);

  // ─── Los índices vivos, contra el contrato ────────────────────────────────────────────────────
  for (const subject of subjects) step(`${subject.name}: los índices vivos son los del contrato`, ...indexCheck(subject));
} catch (error) {
  if (!(error instanceof Abort)) throw error;
  aborted = error.code;
} finally {
  stopDatabase(runtime, database);
  if (keep) {
    const kept = fs.mkdtempSync(path.join(path.dirname(root), 'keel-dotnet-doc-kept-'));
    fs.cpSync(root, kept, { recursive: true });
    console.log(`Sujetos conservados en ${kept}`);
  }
}

/** Lo que dice dotnet test de cada prueba en rojo: el nombre y su primer mensaje. */
function detailOf(output) {
  return output
    .split('\n')
    .filter((line) => /error|con errores|failed|Assert|Exception/i.test(line))
    .slice(0, 80)
    .join('\n');
}

/** Los índices de cada colección de la base del sujeto, leídos por mongosh dentro del contenedor. */
function liveIndexes(databaseName) {
  const script = `const out = {}; db.getCollectionNames().forEach(function (name) { out[name] = db.getCollection(name).getIndexes(); }); print(JSON.stringify(out));`;
  const result = run(runtime, ['exec', database.name, 'mongosh', '--quiet', `mongodb://localhost:27017/${databaseName}?directConnection=true`, '--eval', script]);
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

function indexCheck({ model }) {
  const problems = [];
  let live;
  try {
    live = liveIndexes(documentDatabaseOf(model));
  } catch (error) {
    return [false, `no se pudieron leer los índices: ${error.message.split('\n')[0]}`];
  }
  const expected = documentIndexes(model, []);
  for (const { collection, specs } of expected) {
    const have = (live[collection] ?? []).filter((index) => index.name !== '_id_');
    for (const spec of specs) {
      const index = have.find((candidate) => candidate.name === spec.name);
      if (!index) {
        problems.push(`${collection}: falta ${spec.name}`);
        continue;
      }
      const keys = Object.entries(index.key);
      const want = spec.paths.map((p) => [p, 1]);
      if (JSON.stringify(keys) !== JSON.stringify(want)) problems.push(`${spec.name}: claves ${JSON.stringify(keys)}, no ${JSON.stringify(want)}`);
      if ((index.unique === true) !== Boolean(spec.unique)) problems.push(`${spec.name}: unique ${index.unique === true}, no ${Boolean(spec.unique)}`);
      // La condición del diseño y, con borrado lógico (DSL 2.28, D4), la vida: `deletedAt: null`.
      const filter = spec.partialFilter || spec.live ? { ...(spec.partialFilter ? { [spec.partialFilter.path]: spec.partialFilter.equals } : {}), ...(spec.live ? { [spec.live.path]: null } : {}) } : null;
      if (JSON.stringify(index.partialFilterExpression ?? null) !== JSON.stringify(filter)) {
        problems.push(`${spec.name}: filtro ${JSON.stringify(index.partialFilterExpression ?? null)}, no ${JSON.stringify(filter)}`);
      }
    }
    for (const index of have) if (!specs.some((spec) => spec.name === index.name)) problems.push(`${collection}: sobra ${index.name}`);
  }
  // Las colecciones de los almacenes del generador que documentIndexes no lleva (las añade cada generador), con sus
  // direcciones: el historial de cambios (DSL 2.29, CHANGE_HISTORY_COLLECTION) y los trabajos de los lotes asíncronos
  // (DSL 2.30, BATCH_JOB_COLLECTIONS: la clave del lote es única y PARCIAL).
  const generated = [
    ...(usesHistory(model) ? [CHANGE_HISTORY_COLLECTION] : []),
    ...(batchJobStoreOperations(model).length > 0 ? Object.values(BATCH_JOB_COLLECTIONS) : [])
  ];
  for (const store of generated) {
    const have = (live[store.collection] ?? []).filter((index) => index.name !== '_id_');
    for (const spec of store.indexes) {
      const index = have.find((candidate) => candidate.name === spec.name);
      if (!index) {
        problems.push(`${store.collection}: falta ${spec.name}`);
        continue;
      }
      if (JSON.stringify(Object.entries(index.key)) !== JSON.stringify(spec.keys)) problems.push(`${spec.name}: claves ${JSON.stringify(Object.entries(index.key))}, no ${JSON.stringify(spec.keys)}`);
      if ((index.unique === true) !== Boolean(spec.unique)) problems.push(`${spec.name}: unique ${index.unique === true}, no ${Boolean(spec.unique)}`);
      if (JSON.stringify(index.partialFilterExpression ?? null) !== JSON.stringify(spec.partialFilter ?? null)) {
        problems.push(`${spec.name}: filtro ${JSON.stringify(index.partialFilterExpression ?? null)}, no ${JSON.stringify(spec.partialFilter ?? null)}`);
      }
    }
    for (const index of have) if (!store.indexes.some((spec) => spec.name === index.name)) problems.push(`${store.collection}: sobra ${index.name}`);
  }
  // Una colección con índices que el contrato no conoce: los creó otra cosa.
  for (const [collection, indexes] of Object.entries(live)) {
    if (expected.some((entry) => entry.collection === collection) || generated.some((store) => store.collection === collection)) continue;
    const extra = indexes.filter((index) => index.name !== '_id_').map((index) => index.name);
    if (extra.length > 0) problems.push(`${collection}: índices fuera del contrato (${extra.join(', ')})`);
  }
  return [problems.length === 0, problems.slice(0, 8).join('; ')];
}

function* walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

if (aborted) process.exit(aborted);
const failed = results.filter((result) => !result.ok).length;
console.log(failed === 0 ? `\ndoc-check: ${results.length}/${results.length} en verde.` : `\ndoc-check: ${failed} paso(s) en rojo.`);
process.exit(failed === 0 ? 0 : 1);
