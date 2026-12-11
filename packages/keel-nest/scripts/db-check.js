#!/usr/bin/env node
// La persistencia de keel-nest contra un MOTOR REAL: lo único que juzga si lo emitido sostiene lo que
// el diseño pidió. `ts-check` dice que compila; esto dice que el esquema que TypeORM crea es el del
// diseño y que el adaptador guarda y lee sin perder nada.
//
// Por motor (PostgreSQL y MySQL, en contenedor) y por sujeto (fixtures que cubren las formas del
// esquema: value objects aplanados, decimales con escala, enums, listas de escalares y de value
// objects, hijas uni y bidireccionales, sombras plegadas, claves naturales, bloqueo optimista):
//
//   esquema      el catálogo del motor (information_schema) contra keel-core/gen/relational.js:
//                cada columna con su nulabilidad, su cota de texto, su precisión y escala, y su
//                collation donde se fuerza; cada constraint única, índice y FK con SU NOMBRE, que es
//                lo que lee el traductor de errores;
//   cota         una escritura más larga que el `maxLength` del diseño la rechaza el MOTOR;
//   ida y vuelta el adaptador generado guarda un agregado entero y lo vuelve a leer igual (decimales
//                con su escala, enteros de 64 bits, uuid, fechas, enums por su constante, el orden de
//                las listas y de las hijas);
//   versión      guardar dos veces la MISMA lectura: la segunda es un conflicto de concurrencia;
//   unicidad     un segundo agregado con la misma clave natural sale como el error que el diseño
//                declara para ella (translatePersistenceError);
//   página       list(pageable) con su total; deleteById borra el grafo;
//   autoría      created_by es de quien crea y no cambia, updated_by del último que escribe, con el actor de
//                currentActor(); con la autoría DECLARADA, el alta la deja vacía y vacía es ausente (raíz e hija);
//   mensajería   el puente escribe el outbox en la transacción del cambio; el reclamo del relay (orden,
//                lote, lease, SKIP LOCKED), el backoff y la rendición; el registro de procesados (la
//                repetición, la transacción propia y la carrera). Lo que en keel-spring mide store-check.
//
//   node packages/keel-nest/scripts/db-check.js [--database=postgresql|mysql] [--keep]
//   npm run db-check --workspace packages/keel-nest
//
// Necesita podman o docker, y red la primera vez (npm instala TypeORM y los drivers).

import fs from 'node:fs';
import { CONDITIONAL_WRITE_DESIGNS } from '../../keel-core/test/helpers/conditional-write-designs.js';
import { CHILD_CONDITIONAL_DESIGNS } from '../../keel-core/test/helpers/child-conditional-designs.js';
import { ENUM_SHADOW_DESIGNS } from '../../keel-core/test/helpers/enum-shadow-designs.js';
import { OPTIONAL_VO_DESIGNS } from '../../keel-core/test/helpers/optional-vo-designs.js';
import { CHILD_DEADLINE_DESIGNS } from '../../keel-core/test/helpers/child-deadline-designs.js';
import { conditionalWriteBlock } from './lib/conditional-probes.js';
import { READ_SCOPE_SABOTAGE_SPECS, isReadScopeSabotage, readScopeBlock, readScopeCases, readScopeSabotageVerdict } from './lib/read-scope-probes.js';
import { READ_SCOPE_DESIGNS } from '../../keel-core/test/helpers/read-scope-designs.js';
import { DATA_LIFECYCLE_DESIGNS } from '../../keel-core/test/helpers/data-lifecycle-designs.js';
import { LIFECYCLE_SABOTAGE_SPECS, isLifecycleSabotage, lifecycleBlock, lifecycleCases, lifecycleSabotageVerdict } from './lib/lifecycle-probes.js';
import { HISTORY_DESIGNS } from '../../keel-core/test/helpers/history-designs.js';
import { ENTITY_CHECK_DESIGNS } from '../../keel-core/test/helpers/entity-check-designs.js';
import { INVARIANT_SABOTAGE_SPECS, isInvariantSabotage, invariantBlock, invariantCases, invariantSabotageVerdict } from './lib/invariant-probes.js';
import { batchJobStoreOperations } from '@keel-system/keel-core/gen/batch';
import { BATCH_JOB, BATCH_ITEM_RESULT } from '@keel-system/keel-core/gen/batch-store';
import { BATCH_DESIGNS, BATCH_JOB_DESIGNS, BATCH_KEY_DESIGNS } from '../../keel-core/test/helpers/batch-designs.js';
import { BATCH_JOB_SABOTAGE_SPECS, isBatchJobSabotage, batchJobBlock, batchJobCases, batchJobSabotageVerdict } from './lib/batch-job-probes.js';
import { BATCH_KEY_SABOTAGE_SPECS, isBatchKeySabotage, batchKeyBlock, batchKeyCases, batchKeySabotageVerdict } from './lib/batch-key-probes.js';
import { BATCH_SABOTAGE_SPECS, isBatchSabotage, batchBlock, batchCases, batchProbePatch, batchSabotageVerdict } from './lib/batch-probes.js';
import { HISTORY_SABOTAGE_SPECS, isHistorySabotage, historyBlock, historyCases, historyPreamble, historySabotageVerdict } from './lib/history-probes.js';
import { recordsHistory, usesHistory } from '../src/scaffold/history.js';
import { CHANGE_HISTORY, CHANGE_HISTORY_FIELD } from '@keel-system/keel-core/gen/history-store';
import { DELETED_AT, ANONYMIZED_AT } from '@keel-system/keel-core/gen/relational';
import { lifecycleMarks } from '../src/scaffold/data-lifecycle.js';
import { listsUnscoped } from '@keel-system/keel-core/gen/features';
import { DRAIN_SABOTAGES, drainSabotageVerdict, isDrainSabotage } from './lib/timer-probes.js';
import { RELAY_WAKE_SABOTAGES, isRelayWakeSabotage, relayWakeBlock, relayWakeSabotageVerdict } from './lib/relay-wake-probes.js';
import { scheduleTimerClass, scheduleTimerPath } from '../src/scaffold/timer.js';
import { claimDrains, timerSchedules } from '@keel-system/keel-core/gen/timer-plan';
import { PURGE_TIMER_SABOTAGES, TIMER_ADAPTER_ARGS, TIMER_SABOTAGES, isPurgeTimerSabotage, isTimerSabotage, purgeTimerBlock, purgeTimerSabotageVerdict, timerBlock, timerPreamble, timerProbePatch, timerSabotage, timerSabotageVerdict } from './lib/timer-probes.js';
import { modelDeadlines, usesDeadlines } from '@keel-system/keel-core/gen/deadlines';
import { armingDependencies } from '../src/scaffold/timer.js';
import { CHILD_TIMER_SABOTAGES, childTimerBlock, childTimerProbePatch, childTimerSabotageVerdict, childTimerSubject, isChildTimerSabotage } from './lib/timer-probes.js';
import { timerPurges, usesTimer } from '@keel-system/keel-core/gen/timer-plan';
import { KEEL_TIMER } from '@keel-system/keel-core/gen/timer-store';
import os from 'node:os';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { loadService } from '@keel-system/keel-core';
import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { partialIndexSpecs, discriminatorColumn, orderingFieldOf, persistedMembers, uniqueConstraints, crossAggregateForeignKeys, elementTable, foreignKeyIndexColumns, foreignKeyIndexName, indexName, collectionIndexesOf, columnsFor, foreignKeyName, joinColumnOf, usesAuditableEntity, AUDIT_COLUMNS, LOCK_VERSION, foldedShadow } from '@keel-system/keel-core/gen';
import { planService } from '../src/scaffold/index.js';
import { DB_NAME, run, resolveRuntime, startDatabase } from './lib/database-container.js';
import { freshIdLiteral, idFieldOf, sampleEntity, sampleValue, PROBE_HELPERS } from './lib/samples.js';
import { finderBlock } from './lib/finder-probes.js';
import { FINDER_DESIGNS, SEARCH_DESIGNS } from '../../keel-core/test/helpers/finder-designs.js';
import { SEARCH_SABOTAGE_SPECS, isSearchSabotage, searchBlock, searchCases, searchSabotageVerdict } from './lib/search-probes.js';
import { CHILD_PAGE_SABOTAGE_SPECS, childPageBlock, childPageCases, childPageSabotageVerdict, isChildPageSabotage } from './lib/child-page-probes.js';
import { CHILD_PAGE_DESIGNS } from '../../keel-core/test/helpers/child-page-designs.js';
import { makeWorkspace, mountDesign, runCommand, FIXTURES_DIR, NEST_READY_DESIGN, declaredAuthorship } from '../test/helpers/workspace.js';
import { SECURITY_CONTEXT_TS, usesHttpSecurity } from '../src/scaffold/security.js';
import { CORRELATION_TS, usesApi, usesCorrelation } from '../src/scaffold/rest-support.js';
import { build } from '../src/commands/build.js';
import { usesSchemaBaseline, BASELINE_FILE, MIGRATIONS_DIR, generatorTables, schemaSteps } from '../src/scaffold/schema-baseline.js';
import { AMQPLIB_VERSION, JOSE_VERSION, NODEMAILER_VERSION, HANDLEBARS_VERSION, REDIS_CLIENT_VERSION, AWS_SDK_VERSION, FASTIFY_MULTIPART_VERSION } from '../src/lib/assets.js';
import { domainMembers } from '../src/scaffold/entities.js';
import { classPath, entityDir, DIRS } from '../src/scaffold/render.js';
import { repositoryRoots, adapterPath, adapterClass, naturalKeyFinder, occupantFinders, credentialFinders, emitsDomainEvents, childReliefs } from '../src/scaffold/repositories.js';
import { guardClaimsFor } from '../src/scaffold/claim.js';
import { claimsForEntity, sweepClaims, claimOrderField, screamingSnake, rescueProbes, stallSql, missingClockCountSql } from '@keel-system/keel-core/gen';
import { ormPath, ormClass, unidirectionalParents, orderCollations } from '../src/scaffold/persistence-entities.js';
import { usesRequestIdempotency, IDEMPOTENCY_STORE_IMPL_TS, IDEMPOTENCY_CONFLICT_TS } from '../src/scaffold/request-idempotency.js';
import { IDEMPOTENCY_RECORD } from '@keel-system/keel-core/gen/request-idempotency';
import { OUTBOX_EVENT, PROCESSED_EVENT } from '@keel-system/keel-core/gen/messaging-stores';
import { RECONCILIATION_CLAIM, reconciliationClaims } from '@keel-system/keel-core/gen/reconciliation-stores';
import { RECONCILIATION_CLAIM_ORM_TS, RECONCILIATION_CLAIM_STORE_TS } from '../src/scaffold/reconciliation-claim.js';
import { TABLE_PURGES_TS, tablePurges } from '../src/scaffold/purge.js';
import { IDEMPOTENCY_RECORD_ORM_TS } from '../src/scaffold/request-idempotency.js';
import {
  usesNestOutbox,
  usesProcessedEvents,
  bridgeClass,
  bridgePath,
  MESSAGING_SETTINGS_TS,
  OUTBOX_ORM_TS,
  PROCESSED_EVENT_ORM_TS,
  OUTBOX_RELAY_STORE_TS,
  OUTBOX_RELAY_TS,
  OUTBOX_APPENDED_TS,
  IDEMPOTENCY_GUARD_TS
} from '../src/scaffold/messaging.js';
import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { idempotencyOutcomeCodes } from '@keel-system/keel-core/gen';
import { rankBlock, inverseBlock } from './lib/rank-inverse-probes.js';
import { idBatchReason } from '@keel-system/keel-core/gen/ref-targets';

const args = process.argv.slice(2);

// --sabotage=<id> rompe lo emitido EN MEMORIA, antes de escribirlo, conservando la forma (sigue compilando): la red
// tiene que salir en rojo en las comprobaciones de esa regla. [sufijo del archivo, texto o expresión, sustituto].
const SABOTAGES = {
  // La escritura condicional (api.concurrency): con --subject=catalog-conditional, cada uno cae en su caso CW.
  'cw-ignore-expected': ['product-repository-impl.ts', 'expectedVersions.includes(Number(version))', 'expectedVersions.length >= 0'],
  'cw-stale-version': ['product-repository-impl.ts', '      return toDomainProduct(saved);', '      return expected == null ? toDomainProduct(saved) : entity;'],
  // El borrado condicional borra aunque la valla de la versión no case (G116): cae CW-13.
  'cw-delete-unversioned': ['product-repository-impl.ts', 'if (!fenced?.affected) {', 'if (fenced === undefined) {'],
  // La fila que otra petición ya borró sale como el conflicto y no como false (G127): cae CW-14.
  'cw-delete-gone-conflict': ['product-repository-impl.ts', 'if (!present) return false;', 'if (present === undefined) return false;'],
  'cw-collapse-409': ['persistence-errors.ts', "{ code: 'CONCURRENT_MODIFICATION', httpStatus: 409, details: [] }", "{ code: 'PRECONDITION_FAILED', httpStatus: 412, details: [] }"],
  // Una página fuera de rango lleva los totales reales, y no la forma de la página vacía del contrato.
  'empty-page': ['repository/page.ts', /^ {2}if \(items\.length === 0\) return .*\n/m, ''],
  // El orden por un enum (shop-api): la sombra de rango con la posición ALFABÉTICA, que es ordenar por el nombre.
  'rank-sort': ['-repository-impl.ts', /Object\.values\((\w+)\)\.indexOf\(/g, 'Object.values($1).sort().indexOf('],
  // La lectura por la FK inversa (shop-api) se deja una de las filas de su dueño.
  'inverse-finder': ['-repository-impl.ts', /(const found = await this\.manager\.find\(\w+Orm, \{ where: \{ \w+Id \} \}\);\n\s+return found)\.map/g, '$1.slice(1).map'],
  // Los finders (DSL 2.22): el where que no filtra, el texto sin plegar y el patrón LIKE que no escapa % ni _.
  'finder-where': ['product-repository-impl.ts', /^ {4}and\('[^']+', Equal\(.*\)\);\n/gm, ''],
  'finder-fold': ['product-repository-impl.ts', /LikePattern\.(\w+)\(TextFold\.\w+\((filter\.\w+)\)\)/g, 'LikePattern.$1($2)'],
  'finder-literal': ['like-pattern.ts', String.raw`const SPECIAL = /[\\%_]/g;`, String.raw`const SPECIAL = /[\\]/g;`],
  // La autoría declarada: el '' del alta cuenta como valor (el `??=` de la corrida catalog-dotnet).
  'created-by-empty': ['-repository-impl.ts', 'createdBy ||= actor;', 'createdBy ??= actor;'],
  // El actor sin petición autenticada pierde la correlación: queda `system` a secas (sujeto product-catalog-authorship).
  'actor-correlation': ['audit-actor.ts', 'correlationId != null ? `${SYSTEM_ACTOR}:${correlationId}` : SYSTEM_ACTOR', 'SYSTEM_ACTOR'],
  // El cronómetro y los plazos (DSL 2.26): con --subject=verification-codes, cada uno cae en exactamente sus casos DL.
  ...Object.fromEntries(
    Object.keys(TIMER_SABOTAGES)
      .filter((id) => timerSabotage(id, 'relational'))
      .map((id) => [id, timerSabotage(id, 'relational')])
  ),
  // El plazo sobre una hija (G46): con --subject=inbox-child-deadline, cada uno cae en exactamente su caso DLC.
  ...Object.fromEntries(Object.entries(CHILD_TIMER_SABOTAGES).map(([id, spec]) => [id, spec.relational])),
  // Las purgas en modo clúster (DSL 2.26, inc. 7): con --subject=notification-mailer, caen R1 y RC-1 del bloque de purgas.
  ...Object.fromEntries(Object.entries(PURGE_TIMER_SABOTAGES).map(([id, { spec }]) => [id, spec])),
  // El reclamo cambia el estado sin subir la versión: con --subject=notification-mailer o job-dispatch, cae GV-1.
  'claim-no-version': ['-repository-impl.ts', /, lockVersion: \(\) => 'lock_version \+ 1'/g, ''],
  // El drenaje del schedule (DSL 2.26, inc. 8): con --subject=job-dispatch, caen DR-1 o DR-3 del bloque del reclamo.
  ...Object.fromEntries(Object.entries(DRAIN_SABOTAGES).map(([id, { spec }]) => [id, spec])),
  // El relay por réplica (DSL 2.26, inc. 9): con --subject=notification-mailer, caen RW-1 o RW-3 del bloque del outbox.
  ...Object.fromEntries(Object.entries(RELAY_WAKE_SABOTAGES).map(([id, { spec }]) => [id, spec])),
  // La lectura acotada (DSL 2.27): con --subject=shop-scoped o vault-scoped, cada uno cae en exactamente sus casos RS.
  ...Object.fromEntries(Object.entries(READ_SCOPE_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // El ciclo de vida del dato (DSL 2.28): con --subject=cards-logical, codes-anonymize, codes-delete o vault-logical-scoped,
  // cada uno cae en exactamente sus casos LC/RT/PD.
  ...Object.fromEntries(Object.entries(LIFECYCLE_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // El historial de cambios (DSL 2.29): con --subject=cards-history, cards-history-anonymize o vault-history-scoped, cada
  // uno cae en exactamente sus casos HI.
  ...Object.fromEntries(Object.entries(HISTORY_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // Los lotes (DSL 2.30): con un sujeto catalog-batch*, cada uno cae en exactamente sus casos BA.
  ...Object.fromEntries(Object.entries(BATCH_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // Los lotes asíncronos (DSL 2.30, fase B): con --subject=catalog-batch-async, cada uno cae en exactamente sus casos BJ.
  ...Object.fromEntries(Object.entries(BATCH_JOB_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // Los lotes síncronos con clave (DSL 2.30, D15): con --subject=catalog-batch-keyed o catalog-batch-atomic-keyed, cada uno
  // cae en exactamente sus casos BK.
  ...Object.fromEntries(Object.entries(BATCH_KEY_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // La guarda del agregado (DSL 2.31): con --subject=catalog-invariants, cada uno cae en exactamente sus casos IC/CP.
  ...Object.fromEntries(Object.entries(INVARIANT_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // La búsqueda de 2.32: con --subject=catalog-search, cada uno cae en exactamente sus casos FS/SO (order-collation, solo
  // en MySQL).
  ...Object.fromEntries(Object.entries(SEARCH_SABOTAGE_SPECS).filter(([, specs]) => specs.relational).map(([id, specs]) => [id, specs.relational])),
  // La página de las hijas (G60): con --subject=mailer-child-page, cada uno cae en exactamente sus casos CL.
  ...Object.fromEntries(Object.entries(CHILD_PAGE_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.relational])),
  // El reclamo del barrido de pagos (G11 de PLAN-CORRIDAS-GELSA.md): con --subject=payment-checkout, cada uno cae en
  // exactamente sus casos PS (PAYMENT_SWEEP_SABOTAGE_CASES).
  // El relevo de un índice condicionado sobre una HIJA (corrida payment-nest): con --subject=mailer-child-conditional caen
  // los cuatro casos de su bloque.
  'child-relief': ['-repository-impl.ts', /\n {6}\/\/ Relevo del índice único condicionado[\s\S]*?\.execute\(\);\n {6}\}/g, ''],
  // El save que abre su transacción devuelve el error CRUDO del motor: caen los casos que guardan fuera de transacción y
  // esperan el error del diseño (la clave natural, la versión, el índice condicionado y la clave plegada).
  'raw-own-tx': ['-repository-impl.ts', /\}, \{ translate: asContractError \}\);/g, '});'],
  'payment-sweep-no-lease': ['payment-repository-impl.ts', '.set({ awaitingSince: leasedAt })', '.set({ awaitingSince: new Date(staleBefore.getTime() - 1000) })'],
  'payment-sweep-cutoff': ['payment-repository-impl.ts', 'awaitingSince: LessThan(staleBefore)', 'awaitingSince: LessThan(new Date(Date.now() + 86_400_000))']
};
// Los casos PS que tiene que tirar cada sabotaje del barrido de pagos, y solo esos.
const PAYMENT_SWEEP_SABOTAGE_CASES = {
  // El reclamo no renueva el reloj: se lleva la fila, pero una segunda pasada inmediata la vuelve a tomar.
  'payment-sweep-no-lease': ['PS-1'],
  // La cota se va al futuro: se lleva lo reciente, y una segunda pasada vuelve a tomar lo ya reclamado.
  'payment-sweep-cutoff': ['PS-1', 'PS-2']
};
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}
let sabotagesApplied = 0;
/** El contenido de un archivo emitido, con el sabotaje aplicado si le toca. */
function sabotaged(file) {
  if (!sabotage || typeof file.content !== 'string') return file.content;
  const [suffix, from, to] = SABOTAGES[sabotage];
  // El sufijo, o una expresión sobre la ruta cuando el archivo depende del sujeto (la entidad con plazo).
  if (!(suffix instanceof RegExp ? suffix.test(file.path) : file.path.endsWith(suffix))) return file.content;
  const content = typeof from === 'string' ? file.content.replaceAll(from, to) : file.content.replace(from, to);
  if (content !== file.content) sabotagesApplied += 1;
  return content;
}
const keep = args.includes('--keep');
const only = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? null;
// --subject=<nombre>[,<nombre>…]: solo esos de SUBJECTS (para iterar; la red completa es sin él).
const onlySubject = args.find((arg) => arg.startsWith('--subject='))?.split('=')[1] ?? null;
const ENGINES = (only ? [only] : ['postgresql', 'mysql']).filter((engine) => DATABASES[engine]);
// Las formas del esquema que cubre cada sujeto (ver la cabecera).
const SUBJECTS = ['product-catalog', 'job-dispatch', 'job-dispatch-cycles', 'payout-runs', 'notification-mailer', 'catalog-extended', 'stock-reservation', 'product-catalog-finder', 'product-catalog-authorship', 'mailer-author', 'shop-api', 'catalog-conditional', 'verification-codes', 'vault-scoped', 'shop-scoped', 'cards-logical', 'codes-anonymize', 'codes-delete', 'vault-logical-scoped', 'cards-history', 'cards-history-anonymize', 'vault-history-scoped', 'catalog-batch', 'catalog-batch-atomic', 'catalog-batch-async', 'catalog-batch-keyed', 'catalog-batch-atomic-keyed', 'catalog-invariants', 'catalog-search', 'payment-checkout', 'mailer-child-conditional', 'mailer-child-conditional-enum', 'mailer-optional-vo', 'inbox-child-deadline', 'mailer-child-page'];
// Los sujetos DERIVADOS, por nombre: los finders de las búsquedas (DSL 2.22) en la forma de lista con un subcampo de value
// object, el MISMO diseño que mide keel-dotnet (keel-core/test/helpers/finder-designs.js); y la autoría, que ninguna
// fixture relacional declara: por política sobre product-catalog y DECLARADA sobre notification-mailer (raíz e hija),
// los mismos parches que mide el db-check de keel-dotnet.
const DERIVED = {
  ...Object.fromEntries(FINDER_DESIGNS.filter((design) => design.name === 'product-catalog-finder').map((design) => [design.name, design])),
  'product-catalog-authorship': {
    from: 'product-catalog',
    mutate: (layers) => {
      layers.persistence.audit = { ...(layers.persistence.audit ?? {}), authorship: 'all' };
    }
  },
  'mailer-author': { from: 'notification-mailer', mutate: declaredAuthorship },
  // La escritura condicional (api.concurrency, CW-1 a CW-5): el MISMO diseño que mide keel-dotnet.
  ...Object.fromEntries(CONDITIONAL_WRITE_DESIGNS.filter((design) => design.name === 'catalog-conditional').map((design) => [design.name, design])),
  // La lectura acotada (DSL 2.27, RS-1 a RS-8): los MISMOS diseños relacionales que mide keel-spring.
  ...Object.fromEntries(READ_SCOPE_DESIGNS.filter((design) => ['vault-scoped', 'shop-scoped'].includes(design.name)).map((design) => [design.name, design])),
  // El ciclo de vida del dato (DSL 2.28, LC-1 a LC-10, RT-1 a RT-4 y PD-2): los MISMOS diseños relacionales que mide keel-spring.
  ...Object.fromEntries(DATA_LIFECYCLE_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // El historial de cambios (DSL 2.29, HI-1 a HI-10): los MISMOS diseños relacionales que mide keel-spring.
  ...Object.fromEntries(HISTORY_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // Los lotes (DSL 2.30, BA-1 a BA-7): los MISMOS diseños relacionales que mide keel-spring.
  ...Object.fromEntries(BATCH_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // Los lotes asíncronos (DSL 2.30, BJ-1 a BJ-9): el MISMO diseño relacional que mide keel-spring.
  ...Object.fromEntries(BATCH_JOB_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // Los lotes síncronos con clave (DSL 2.30, D15, BK-1 a BK-5): los MISMOS diseños relacionales que mide keel-spring.
  ...Object.fromEntries(BATCH_KEY_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // La guarda del agregado (DSL 2.31, IC-1 a IC-11 y CP-1 a CP-5): el MISMO diseño relacional que mide keel-spring.
  ...Object.fromEntries(ENTITY_CHECK_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // La búsqueda de 2.32 (FS-* y SO-*): el MISMO diseño relacional que mide keel-spring.
  ...Object.fromEntries(SEARCH_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design])),
  // El relevo de un índice condicionado sobre una HIJA (corrida payment-nest, 2026-11-27).
  ...Object.fromEntries(CHILD_CONDITIONAL_DESIGNS.map((design) => [design.name, design])),
  // Y con la condición sobre un ENUM (corrida notifications-nest, 2026-12-04, G32): el relevo compara con su constante.
  ...Object.fromEntries(ENUM_SHADOW_DESIGNS.filter((design) => design.name === 'mailer-child-conditional-enum').map((design) => [design.name, design])),
  // Un value object con campos opcionales: el MISMO diseño que miden keel-dotnet y keel-go.
  ...Object.fromEntries(OPTIONAL_VO_DESIGNS.filter((design) => design.name === 'mailer-optional-vo').map((design) => [design.name, design])),
  // El plazo sobre una hija (G46).
  ...Object.fromEntries(CHILD_DEADLINE_DESIGNS.filter((design) => design.name === 'inbox-child-deadline').map((design) => [design.name, design])),
  // La página de las hijas de una raíz (G60, CL-1 a CL-4).
  ...Object.fromEntries(CHILD_PAGE_DESIGNS.filter((design) => !design.name.endsWith('-mongo')).map((design) => [design.name, design]))
};
const results = [];

function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

// ─── Lo esperado del esquema ─────────────────────────────────────────────────

/** Las tablas, columnas, constraints e índices que el esquema neutral promete para el diseño. */
function expectedSchema(model, engine) {
  const tables = new Map();
  const collation = DATABASES[engine].caseSensitiveCollation ?? null;
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, { columns: new Map(), uniques: new Set(), indexes: new Set(), fks: new Set() });
    return tables.get(name);
  };
  const column = (tableName, spec, nullable = spec.nullable) => {
    table(tableName).columns.set(spec.name, {
      nullable,
      length: spec.long ? null : spec.length ?? (spec.textual && !spec.enum ? 255 : spec.enum ? 255 : null),
      scale: spec.base === 'decimal' ? spec.scale ?? 2 : null,
      collation: spec.collation ?? null
    });
  };
  for (const entity of model.entities.filter((candidate) => candidate.persisted)) {
    const t = table(entity.tableName);
    const members = persistedMembers(model, entity);
    // La collation binaria del orden (DSL 2.32, U7) de cada columna de texto ordenable, por su propiedad.
    const ordered = orderCollations(model, entity);
    const orderedSpec = (spec, propertyName) => (ordered.has(propertyName) && !spec.collation && !spec.enum ? { ...spec, collation: ordered.get(propertyName) } : spec);
    for (const member of members) {
      if (member.kind === 'scalar') {
        column(entity.tableName, orderedSpec(member.field.columns, member.name));
        if (member.folded) t.columns.set(member.folded.column, { nullable: !member.folded.required, length: member.folded.maxLength ?? 255, scale: null, collation: ordered.get(member.folded.name) ?? null });
      } else if (member.kind === 'vo') {
        for (const sub of member.subs) {
          if (sub.subKind === 'composite' || !sub.sub.columns) continue;
          column(entity.tableName, orderedSpec({ ...sub.sub.columns, name: sub.column }, sub.name), !(sub.ownerRequired && !sub.sub.columns.nullable));
        }
      } else if (member.kind === 'externalRef') {
        t.columns.set(member.column, { nullable: !member.relation.required, length: null, scale: null, collation: null });
      } else if (member.kind === 'relationOne') {
        t.columns.set(joinColumnOf(member.relation), { nullable: !member.relation.required, length: null, scale: null, collation: null });
        t.fks.add(foreignKeyName(entity.tableName, member.relation.name));
      } else if (member.kind === 'elementCollection') {
        const element = elementTable(entity, member);
        const et = table(element.table);
        et.fks.add(element.foreignKey);
        et.indexes.add(element.foreignKeyIndex);
        if (member.element.kind !== 'vo' && member.field.elementColumns) column(element.table, member.field.elementColumns);
        for (const index of collectionIndexesOf(entity, members).byMember.get(member.name) ?? []) (index.unique ? et.uniques : et.indexes).add(indexName(entity, index));
      }
    }
    for (const owner of unidirectionalParents(model, entity)) {
      t.columns.set(owner.column, { nullable: true, length: null, scale: null, collation: null });
      t.fks.add(owner.foreignKey);
    }
    if (entity.usesOptimisticLocking && !entity.declaresLockVersion) t.columns.set(LOCK_VERSION.column, { nullable: true, length: null, scale: null, collation: null });
    // Las marcas del ciclo de vida del dato (DSL 2.28): del generador, nulas.
    for (const mark of lifecycleMarks(model, entity)) t.columns.set(mark.column, { nullable: true, length: null, scale: null, collation: null });
    if (entity.auditTimestamps === 'all') for (const audit of AUDIT_COLUMNS.timestamps) t.columns.set(audit.column, { nullable: false, length: null, scale: null, collation: null });
    // Los condicionados: el índice con su nombre y, en MySQL, la columna que discrimina.
    for (const spec of partialIndexSpecs(model, engine).filter((candidate) => candidate.entity === entity.name)) {
      t.uniques.add(spec.name);
      if (engine === 'mysql') t.columns.set(discriminatorColumn(spec), { nullable: true, length: null, scale: null, collation: null });
    }
    for (const entry of uniqueConstraints(model).filter((u) => u.entity === entity.name && !u.when)) {
      // Los índices únicos de una LISTA viven en su tabla de elementos (arriba).
      if (collectionIndexesOf(entity, members).handled.has((entity.indexes ?? []).find((index) => indexName(entity, index) === entry.constraint))) continue;
      t.uniques.add(entry.constraint);
    }
    for (const index of (entity.indexes ?? []).filter((candidate) => !candidate.when && !candidate.unique)) {
      if (collectionIndexesOf(entity, members).handled.has(index)) continue;
      const probe = [];
      for (const name of index.fields) columnsFor(model, entity, members, name, probe);
      if (probe.length === 0) t.indexes.add(indexName(entity, index));
    }
    for (const fkColumn of foreignKeyIndexColumns(model, entity, members)) t.indexes.add(foreignKeyIndexName(entity.tableName, fkColumn));
  }
  // La marca del reclamo de la reconciliación (incremento 11c): la tabla de keel-core.
  // La tabla del cronómetro (DSL 2.26): la de keel-core, con su unicidad y su índice de vencimiento.
  if (usesTimer(model)) {
    const t = table(KEEL_TIMER.table);
    for (const spec of KEEL_TIMER.columns) {
      t.columns.set(spec.name, { nullable: spec.nullable, length: spec.base === 'string' ? spec.length : null, scale: null, collation: null });
    }
    for (const unique of KEEL_TIMER.uniques) t.uniques.add(unique.name);
    for (const index of KEEL_TIMER.indexes) t.indexes.add(index.name);
  }
  // Las dos tablas del historial (DSL 2.29): las de keel-core, con el índice de la lectura y la FK en cascada.
  if (usesHistory(model)) {
    for (const spec of [CHANGE_HISTORY, CHANGE_HISTORY_FIELD]) {
      const t = table(spec.table);
      for (const column of spec.columns) {
        t.columns.set(column.name, { nullable: column.nullable, length: column.base === 'string' ? column.length : null, scale: null, collation: null });
        if (column.references) t.fks.add(column.references.name);
      }
      for (const index of spec.indexes) t.indexes.add(index.name);
    }
  }
  // Las dos tablas de los lotes con trabajo (DSL 2.30: asíncronos y síncronos con clave): las de keel-core, con la unicidad
  // de la clave, el índice de la purga y la FK en cascada.
  if (batchJobStoreOperations(model).length > 0) {
    for (const spec of [BATCH_JOB, BATCH_ITEM_RESULT]) {
      const t = table(spec.table);
      for (const column of spec.columns) {
        t.columns.set(column.name, { nullable: column.nullable, length: column.base === 'string' ? column.length : null, scale: null, collation: null });
        if (column.references) t.fks.add(column.references.name);
      }
      for (const unique of spec.uniques ?? []) t.uniques.add(unique.name);
      for (const index of spec.indexes) t.indexes.add(index.name);
    }
  }
  if (reconciliationClaims(model).length > 0) {
    const t = table(RECONCILIATION_CLAIM.table);
    for (const spec of RECONCILIATION_CLAIM.columns) {
      t.columns.set(spec.name, { nullable: spec.nullable, length: spec.base === 'string' ? spec.length : null, scale: null, collation: null });
    }
    for (const index of RECONCILIATION_CLAIM.indexes) t.indexes.add(index.name);
  }
  return tables;
}

// ─── La sonda ────────────────────────────────────────────────────────────────

const distOf = (file) => `./dist/${file.replace(/^src\//, '').replace(/\.ts$/, '.js')}`;

function probeScript(model, engine, db, expected) {
  const roots = repositoryRoots(model);
  const ctx = { imports: new Set(), unsampled: [] };
  const blocks = roots.map((root, index) => rootBlock(model, engine, root, index, ctx));
  // Antes de listar los imports: sus valores de muestra también añaden alguno.
  const messagingCode = messagingBlock(model, engine, ctx);
  const claimCode = claimBlock(model, engine, ctx);
  const reconciliationCode = reconciliationBlock(model, ctx);
  const paymentSweepCode = paymentSweepBlock(model, ctx);
  // El cronómetro (DSL 2.26): antes de listar los imports, que el bloque también añade.
  const timerCode = timerBlock(model, ctx, { adapterArgs: adapterCtorArgs(model, modelDeadlines(model)[0]?.entity, ctx), replicaTx: 'new TransactionContext(dataSource, settings)' });
  // El plazo sobre una hija (G46): el adaptador es el de su RAÍZ.
  const childTimer = childTimerSubject(model);
  const childTimerCode = childTimer ? childTimerBlock(model, ctx, { adapterArgs: adapterCtorArgs(model, childTimer.owner.root, ctx) }) : '';
  // El ciclo de vida del dato (DSL 2.28), también antes de los imports.
  const lifecycleCode = lifecycleBlock(model, ctx, { document: false, engine, sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  // El historial de cambios (DSL 2.29), también antes de los imports: el almacén lo reciben los adaptadores.
  const historyLine = historyPreamble(model, ctx);
  const historyCode = historyBlock(model, ctx, { document: false, engine, sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  // Los lotes (DSL 2.30), también antes de los imports.
  const batchCode = batchBlock(model, ctx, { document: false, engine, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  const batchJobCode = batchJobBlock(model, ctx, { document: false, engine, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  const batchKeyCode = batchKeyBlock(model, ctx, { document: false, engine, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  // La guarda del agregado (DSL 2.31), también antes de los imports.
  const invariantCode = invariantBlock(model, ctx, {
    sampleEntity,
    adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})`,
    rawOf: (id) => `await rawRow(${JSON.stringify(model.entities.find((entity) => entity.name === 'Product')?.tableName)}, ${id})`,
    keys: derivedColumns(model, 'Product')
  });
  // La búsqueda de 2.32, también antes de los imports.
  const searchCode = searchBlock(model, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  const childPageCode = childPageBlock(model, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` });
  const imports = [...ctx.imports].map((entry) => {
    const [symbol, file] = entry.split('|');
    return `import { ${symbol} } from '${distOf(file)}';`;
  });
  const adapters = roots.map((root) => `import { ${adapterClass(root)} } from '${distOf(adapterPath(root))}';`);
  const bounded = roots.map((root) => boundedColumn(model, root)).find(Boolean);
  // Las colecciones hijas SIN campo de orden: no prometen orden (tampoco en keel-spring, que no les
  // pone @OrderBy), así que se comparan como conjuntos. Las que lo tienen, en su orden.
  const unordered = [];
  for (const entity of model.entities) {
    for (const relation of entity.relations ?? []) {
      if (relation.internal && relation.cardinality === 'one-to-many' && !orderingFieldOf(model, relation.entity)) unordered.push(relation.name);
    }
  }
  return {
    unsampled: [...new Set(ctx.unsampled)],
    root: roots.map((root) => root.name).join(', '),
    script: `import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { databaseSettings } from './dist/infrastructure/persistence/data-source-options.js';
import { TransactionContext } from './dist/infrastructure/persistence/transaction-context.js';
import { translatePersistenceError, OptimisticLockConflict, isTransientWriteConflict } from './dist/infrastructure/persistence/persistence-errors.js';
import { DomainException } from './dist/domain/errors/domain-exception.js';
// El save de una raíz que ABRE su transacción (aquí, todos: el adaptador se llama sin la del mediator) lanza ya el
// error del diseño (\`translate: asContractError\` en su save, corrida payment-nest). Lo que miden los casos que guardan fuera de transacción es
// ESO: el error que recibe un handler despachado sin transacción, y no una traducción hecha aquí.
const designError = (error) => (error instanceof DomainException ? error : null);
${adapters.join('\n')}
${imports.join('\n')}

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: String(detail) });
const UNORDERED = new Set(${JSON.stringify(unordered)});
const values = {
  'database.url': 'jdbc:${engine}://127.0.0.1:${db.port}/${DB_NAME}',
  'database.username': '${DB_NAME}',
  'database.password': '${db.password}',
  // Sin sincronizar al arrancar: alteraría el esquema del sujeto ANTERIOR, que comparte motor y a veces tablas, y una
  // columna NOT NULL nueva sobre filas viejas no entra (product-catalog-authorship tras product-catalog). El esquema
  // limpio lo crea el synchronize(true) de abajo, que borra antes.
  'database.synchronize': false,
  'database.transaction-timeout': '30s'
};
const settings = databaseSettings({ get: (key) => values[key], application: { name: 'db-check' } });
const dataSource = await new DataSource(settings.options).initialize();
await dataSource.synchronize(true);
const tx = new TransactionContext(dataSource, settings);
${historyLine}
// Los adaptadores de una raíz que emite eventos los entregan al puente: aquí se miden la persistencia y
// sus tablas, así que reciben un sumidero; el puente de verdad lo mide el bloque de mensajería.
const eventSink = { publish: async () => {} };
${timerPreamble(model)}

// ── Esquema: el catálogo del motor contra lo que promete el esquema neutral.
const expected = ${JSON.stringify([...expected.entries()].map(([name, t]) => [name, { columns: [...t.columns.entries()], uniques: [...t.uniques], indexes: [...t.indexes], fks: [...t.fks] }]))};
const schema = ${engine === 'postgresql' ? "'public'" : `'${DB_NAME}'`};
for (const [table, want] of expected) {
  const columns = await dataSource.query(${engine === 'postgresql'
    ? "`SELECT column_name AS name, is_nullable AS nullable, character_maximum_length AS length, numeric_scale AS scale, collation_name AS collation FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`"
    : "`SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, CHARACTER_MAXIMUM_LENGTH AS length, NUMERIC_SCALE AS scale, COLLATION_NAME AS collation, DATA_TYPE AS type FROM information_schema.columns WHERE table_schema = ? AND table_name = ?`"}, [schema, table]);
  check(\`tabla \${table} existe\`, columns.length > 0);
  const byName = new Map(columns.map((c) => [c.name, c]));
  for (const [name, spec] of want.columns) {
    const got = byName.get(name);
    if (!got) { check(\`\${table}.\${name} existe\`, false); continue; }
    const problems = [];
    if ((got.nullable === 'YES') !== spec.nullable) problems.push(\`nullable \${got.nullable}\`);
    if (spec.length != null && Number(got.length) !== spec.length) problems.push(\`longitud \${got.length} (diseño \${spec.length})\`);
    if (spec.scale != null && Number(got.scale) !== spec.scale) problems.push(\`escala \${got.scale} (diseño \${spec.scale})\`);
    if (spec.collation != null && got.collation !== spec.collation) problems.push(\`collation \${got.collation} (forzada \${spec.collation})\`);
    check(\`\${table}.\${name} es la columna del diseño\`, problems.length === 0, problems.join(', '));
  }
${engine === 'postgresql'
    ? `  const indexes = (await dataSource.query('SELECT indexname AS name, indexdef AS def FROM pg_indexes WHERE schemaname = $1 AND tablename = $2', [schema, table]));
  const constraints = (await dataSource.query('SELECT conname AS name, contype AS type FROM pg_constraint c JOIN pg_class t ON c.conrelid = t.oid WHERE t.relname = $1', [table]));
  const unique = new Set([...constraints.filter((c) => c.type === 'u').map((c) => c.name), ...indexes.filter((i) => /UNIQUE/i.test(i.def)).map((i) => i.name)]);
  const plain = new Set(indexes.map((i) => i.name));
  const fks = new Set(constraints.filter((c) => c.type === 'f').map((c) => c.name));`
    : `  const stats = await dataSource.query('SELECT DISTINCT INDEX_NAME AS name, NON_UNIQUE AS nonUnique FROM information_schema.statistics WHERE table_schema = ? AND table_name = ?', [schema, table]);
  const unique = new Set(stats.filter((s) => Number(s.nonUnique) === 0).map((s) => s.name));
  const plain = new Set(stats.map((s) => s.name));
  const fks = new Set((await dataSource.query("SELECT CONSTRAINT_NAME AS name FROM information_schema.table_constraints WHERE table_schema = ? AND table_name = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'", [schema, table])).map((r) => r.name));`}
  for (const name of want.uniques) check(\`\${table}: unicidad \${name} con su nombre\`, unique.has(name), [...unique].join(', '));
  for (const name of want.indexes) check(\`\${table}: índice \${name}\`, plain.has(name), [...plain].join(', '));
  for (const name of want.fks) check(\`\${table}: FK \${name}\`, fks.has(name), [...fks].join(', '));
}
${bounded ? `
// ── Cota: lo que el diseño declara imposible lo rechaza el motor, no solo la validación de entrada.
try {
  await dataSource.query(${JSON.stringify(`INSERT INTO ${bounded.table} (${bounded.columns.join(', ')}) VALUES (${bounded.values.join(', ')})`)});
  check('${bounded.table}.${bounded.column} rechaza un texto más largo que ${bounded.max}', false, 'el motor lo aceptó');
} catch (error) {
  check('${bounded.table}.${bounded.column} rechaza un texto más largo que ${bounded.max}', /too long|Data too long|22001|1406/i.test(String(error?.driverError?.code ?? '') + String(error?.message)), error?.message);
}
` : ''}
${invariantCode
  // El sujeto de la guarda (DSL 2.31) solo mide sus vectores: la muestra de los demás bloques no cumple sus checks a
  // propósito (los vectores parten de ella), y lo demás de catalog-extended ya lo mide su propio sujeto.
  ? invariantCode
  : searchCode
    // El sujeto de la búsqueda (DSL 2.32) solo mide sus casos: FS-9 cuenta las filas de la tabla, y el resto de
    // product-catalog ya lo mide su propio sujeto.
    ? searchCode
    : [blocks.join('\n'), concurrencyBlock(model, engine, roots[0], ctx), idempotencyBlock(model, engine), messagingCode, claimCode, reconciliationCode, paymentSweepCode, timerCode, childTimerCode, purgeBlock(model), purgeTimerBlock(model), lifecycleCode, historyCode, batchCode, batchJobCode, batchKeyCode, childPageCode].join('\n')}

await dataSource.destroy();
console.log('@@RESULTS@@' + JSON.stringify(results));

/** La fila tal como la guarda el motor, sin pasar por el ORM. */
async function rawRow(table, id, column = 'id', uuid = true) {
  ${engine === 'postgresql'
    ? "const rows = await dataSource.query(`SELECT * FROM \"${table}\" WHERE \"${column}\" = $1`, [String(id)]);"
    : "const rows = await dataSource.query(`SELECT * FROM \\`${table}\\` WHERE \\`${column}\\` = ${uuid ? 'UUID_TO_BIN(?)' : '?'}`, [String(id)]);"}
  return rows[0] ?? null;
}

${PROBE_HELPERS}
`
  };
}

/** Las columnas de los derivados estructurados (DSL 2.31) de una raíz, por campo. */
function derivedColumns(model, rootName) {
  const root = model.entities.find((entity) => entity.name === rootName);
  if (!root) return {};
  return Object.fromEntries(persistedMembers(model, root).filter((member) => member.kind === 'scalar' && member.field.computedSpec).map((member) => [member.name, member.field.columns.name]));
}

/**
 * Los argumentos del constructor del adaptador de una raíz en la sonda: la transacción, el sumidero de eventos y, si la
 * raíz tiene plazos (DSL 2.26), el almacén del cronómetro y los plazos en su lugar (repositories.js los pone los últimos;
 * sin mensajería no hay puente, así que el sumidero no va).
 */
function adapterCtorArgs(model, root, ctx) {
  // El cronómetro lo recibe la raíz que arma: por un plazo suyo o de una hija (G46), lo mismo que decide el generador.
  if (!root || (armingDependencies(model, root).length === 0 && !recordsHistory(root))) return 'tx, eventSink';
  // En el orden del constructor emitido (constructorOf): la transacción, el puente, la configuración de los barridos,
  // la tienda y los números de la reconciliación, y el cronómetro el último. stock-reservation (v1.2.0) los lleva todos:
  // sin los de en medio, el almacén del cronómetro llegaba en el sitio de otro y el adaptador no armaba nada.
  const reconciled = reconciliationClaims(model).filter((claim) => claim.entity === root.name);
  if (reconciled.length > 0) ctx.imports.add(`ReconciliationClaimStore|${RECONCILIATION_CLAIM_STORE_TS}`);
  const windows = `{ ${reconciled.map((claim) => `${JSON.stringify(claim.activation)}: { unansweredAfterSeconds: 1800, claimTimeoutMs: 60_000, batchSize: 10 }`).join(', ')} }`;
  return [
    'tx',
    ...(emitsDomainEvents(model, root) && model.layersPresent?.messaging ? ['eventSink'] : []),
    ...(claimsForEntity(model, root.name).length > 0 ? ['{ batchSize: {}, stalledAfterSeconds: {} }'] : []),
    ...(reconciled.length > 0 ? ['new ReconciliationClaimStore(tx)', windows] : []),
    ...(armingDependencies(model, root).length > 0 ? TIMER_ADAPTER_ARGS : []),
    // El almacén del historial (DSL 2.29), el último del constructor.
    ...(recordsHistory(root) ? ['historyStore'] : [])
  ].join(', ');
}

/** Lo que se comprueba de una raíz: ida y vuelta, la fila en crudo, versión, unicidad, página y borrado. */
function rootBlock(model, engine, root, index, ctx) {
  // El id de la raíz por su nombre y su columna: un legacy no lo llama `id` (shop-api: `cartId`, long).
  const idName = root.idField?.name ?? 'id';
  const idRow = `'${root.idField?.columns?.name ?? 'id'}', ${(root.idField?.base ?? 'uuid') === 'uuid'}`;
  const first = sampleEntity(model, root, ctx, `${index}a`);
  const second = sampleEntity(model, root, ctx, `${index}b`);
  const finder = naturalKeyFinder(model, root);
  const name = root.name;
  // list(pageable) solo existe si la raíz tiene un listado sin acotar (DSL 2.27): el acotado va por su finder.
  const paginated = listsUnscoped(model, root);
  // Lo que solo se ve en la fila cruda: el enum por su CONSTANTE y el decimal con su escala.
  const raw = [];
  for (const member of persistedMembers(model, root)) {
    if (member.kind === 'scalar' && member.field.kind === 'enum') {
      ctx.imports.add(`${member.field.namedType}|${classPath(DIRS.enums, member.field.namedType)}`);
      raw.push(`  check('${name}.${member.name}: el motor guarda la CONSTANTE del enum', row?.['${member.field.columns.name}'] === Object.entries(${member.field.namedType}).find(([, v]) => v === original.${member.name})?.[0], row?.['${member.field.columns.name}']);`);
    } else if (member.kind === 'scalar' && member.field.base === 'decimal') {
      raw.push(`  check('${name}.${member.name}: el motor guarda el decimal con su escala', String(row?.['${member.field.columns.name}']) === original.${member.name}?.toString(), row?.['${member.field.columns.name}']);`);
    } else if (member.kind === 'vo') {
      for (const sub of member.subs.filter((s) => s.sub.base === 'decimal')) {
        raw.push(`  check('${name}.${member.name}.${sub.voAccessor}: el motor guarda el decimal con su escala', String(row?.['${sub.column}'] ?? null) === String(original.${member.name}?.${sub.voAccessor} ?? null), row?.['${sub.column}']);`);
      }
    }
  }
  return `
// ═══ ${name} ═══
{
  const repository = new ${adapterClass(root)}(${adapterCtorArgs(model, root, ctx)});
  const original = ${first};
  await repository.save(original);
  const loaded = await repository.findById(original.${idName});
  check('${name}: findById devuelve lo que se guardó', loaded != null);
  const diff = differences(snapshot(original), snapshot(loaded));
  check('${name}: ida y vuelta sin perder nada (escala, uuid, fechas, enums, orden)', diff.length === 0, diff.slice(0, 6).join(' | '));
  const row = await rawRow('${root.tableName}', original.${idName}, ${idRow});
  check('${name}: la fila está en ${root.tableName}', row != null);
${raw.join('\n')}
${root.usesOptimisticLocking ? `  check('${name}: nace con la versión 0', loaded?.lockVersion === 0, loaded?.lockVersion);
  // La misma lectura guardada dos veces: la segunda escribe sobre una versión que ya no existe.
  await repository.save(loaded);
  try {
    await repository.save(loaded);
    check('${name}: guardar una lectura obsoleta es un conflicto de concurrencia', false, 'se guardó');
  } catch (error) {
    const translated = designError(error);
    check('${name}: guardar una lectura obsoleta es un conflicto de concurrencia, y el save lo lanza ya como el del diseño', translated?.httpStatus === 409, translated?.code ?? error?.message);
  }` : ''}
${conditionalWriteBlock(model, root, ctx, sampleEntity(model, root, ctx, `${index}cw`))}
${finder ? `  const found = await repository.${finder.name}(${finder.params.map((param) => `original.${param.name}`).join(', ')});
  check('${name}: el finder de la clave natural encuentra el agregado', found?.${idName} === original.${idName});
  const rival = ${second};
  const clash = new ${name}({ ...stateOf(rival), ${finder.params.map((param) => `${param.name}: original.${param.name}`).join(', ')} });
  try {
    await repository.save(clash);
    check('${name}: la clave natural duplicada la rechaza el motor', false, 'se guardó');
  } catch (error) {
    const translated = designError(error);
    check('${name}: la clave natural duplicada sale como el error del diseño, ya desde el save', translated?.httpStatus === 409, translated?.code ?? error?.message);
  }` : ''}
${foldedBlock(model, root, index, ctx, finder)}
${filterFoldBlock(model, root, index, ctx)}
${finderBlock(model, root, index, ctx, { sampleEntity })}
${readScopeBlock(model, root, index, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` })}
${rankBlock(model, root, index, ctx, { paginated, sampleEntity })}
${inverseBlock(model, root, index, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterCtorArgs(model, owner, ctx)})` })}
${idBatchReason(model, root) ? `  {
    // findAllById: UNA consulta con In([...]) — en MySQL el id es binary(16) con transformador, y que TypeORM lo
    // aplique a cada valor del In es lo que aquí se mide (si no, la consulta no casaría nada sin dar error).
    const batch = await repository.findAllById([original.${idName}, ${freshIdLiteral(root.idField)}]);
    check('${name}: findAllById devuelve la raíz guardada y omite el id que no existe', batch.length === 1 && String(batch[0]?.${idName}) === String(original.${idName}), JSON.stringify(batch.map((item) => String(item.${idName}))));
    check('${name}: findAllById con la lista vacía no consulta y devuelve vacío', (await repository.findAllById([])).length === 0);
  }` : ''}
${conditionalBlock(model, root, index, ctx)}
${childReliefBlock(model, root, index, ctx)}
${authorshipBlock(model, root, index, ctx)}
${paginated ? `  const page = await repository.list({ page: 0, size: 5, sort: [] });
  check('${name}: list devuelve la página con su total', page.totalElements >= 1 && page.items.length >= 1 && page.totalPages >= 1, JSON.stringify({ total: page.totalElements, n: page.items.length }));
  const beyond = await repository.list({ page: 99999, size: 5, sort: [] });
  check('${name}: una página fuera de rango es la página vacía del contrato', beyond.items.length === 0 && beyond.totalElements === 0 && beyond.totalPages === 0 && beyond.page === 99999 && beyond.size === 5, JSON.stringify(beyond));` : ''}
${guardClaimsFor(model, root.name).map((claim) => `  // La guarda del efecto irreversible (mail.sentBy): la primera ejecución se lleva la fila y la deja en
  // ${claim.to}; la SEGUNDA no se la lleva — esa es toda la promesa, y su fallo es un segundo correo real.
  {
    const guarded = await repository.findById(original.${idName});
    const first = await repository.${claim.method}(guarded.${idName});
    check('${name}: ${claim.method} se lleva la fila y la pasa a ${claim.to}', first != null && String(first.${idName}) === String(guarded.${idName}) && String(first.${root.lifecycle.field}) !== String(guarded.${root.lifecycle.field}), JSON.stringify(first?.${root.lifecycle.field}));
${claim.stampField ? `    check('${name}: ${claim.method} estampa ${claim.stampField} en el mismo reclamo', first?.${claim.stampField} instanceof Date, String(first?.${claim.stampField}));\n` : ''}    const second = await repository.${claim.method}(guarded.${idName});
    check('${name}: ${claim.method} por segunda vez devuelve null (la carrera perdida)', second == null, JSON.stringify(second?.${root.lifecycle.field}));
    const reloaded = await repository.findById(guarded.${idName});
    check('${name}: ${claim.method} CONFIRMÓ la marca (la ve una lectura posterior)', String(reloaded?.${root.lifecycle.field}) === String(first?.${root.lifecycle.field}), JSON.stringify(reloaded?.${root.lifecycle.field}));
${root.usesOptimisticLocking ? `    // GV-1: la guarda sube la versión con el estado, así que la copia leída ANTES no la pisa (corrida notifications-spring).
    check('GV-1: ${name}: ${claim.method} sube la versión con el estado', Number(first?.lockVersion) === Number(guarded.lockVersion) + 1, \`\${guarded.lockVersion} → \${first?.lockVersion}\`);
    const overwrote = await repository.save(guarded).then(() => true, () => false);
    const kept = await repository.findById(guarded.${idName});
    check('GV-1: ${name}: la copia leída antes de ${claim.method} no pisa el estado reclamado', !overwrote && String(kept?.${root.lifecycle.field}) === String(first?.${root.lifecycle.field}), \`\${overwrote} \${kept?.${root.lifecycle.field}}\`);
` : ''}  }`).join('\n')}
${credentialFinders(model, root).map((credential) => `  // La credencial que NO es la primera de la lista: resolver por la clave natural no la encontraría.
  check('${name}: ${credential.name} resuelve por una credencial que no es la primera', (await repository.${credential.name}(original.${credential.field.name}[original.${credential.field.name}.length - 1]))?.${idName} === original.${idName});
  check('${name}: ${credential.name} con una credencial ajena devuelve null', (await repository.${credential.name}('nadie-' + randomUUID())) == null);`).join('\n')}
  await repository.deleteById(original.${idName});
  check('${name}: ${root.deletion === 'logical' ? 'deleteById lo deja fuera de las lecturas (borrado lógico)' : 'deleteById borra el agregado y su grafo'}', (await repository.findById(original.${idName})) == null);
}`;
}

/**
 * La AUTORÍA (`persistence.audit.authorship`, incremento 13h) contra el motor: quien crea queda en created_by y no
 * cambia al reescribir; quien escribe la última vez, en updated_by. El actor es el de currentActor(): con seguridad, el
 * `sub` del token; sin ella, el sistema con la correlación (o sin ella). Con la autoría DECLARADA la muestra nace con
 * ella vacía (la de sampleEntity), y la hija también tiene que salir con el actor: se lee por el dominio, que la expone.
 * La misma sonda que el db-check de keel-dotnet (authorshipProbe).
 */
function authorshipBlock(model, root, index, ctx) {
  if (root.auditAuthorship !== 'all' && root.auditAuthorship !== 'declared') return '';
  const security = usesHttpSecurity(model);
  const correlation = usesApi(model) || usesCorrelation(model);
  if (security) ctx.imports.add(`SecurityContext|${SECURITY_CONTEXT_TS}`);
  else if (correlation) ctx.imports.add(`CorrelationContext|${CORRELATION_TS}`);
  const writer = security
    ? "SecurityContext.runWith({ kind: 'token', name: 'nombre-' + who, authorities: new Set(), claims: { sub: who } }, action)"
    : correlation
      ? 'CorrelationContext.runWith(who, action)'
      : 'action()';
  const expected = security ? 'who' : correlation ? "'system:' + who" : "'system'";
  const column = (name) => root.fields.find((field) => field.name === name)?.columns?.name ?? (name === 'createdBy' ? 'created_by' : 'updated_by');
  // Las hijas que declaran su autoría la exponen en el dominio: así se mide el `child.createdBy` del adaptador.
  const children = root.auditAuthorship === 'declared'
    ? (root.relations ?? [])
        .filter((relation) => relation.internal && relation.cardinality === 'one-to-many' && !relation.backReference)
        .filter((relation) => model.entities.find((entity) => entity.name === relation.entity)?.fields.some((field) => field.name === 'createdBy'))
    : [];
  const name = root.name;
  const idName = root.idField?.name ?? 'id';
  const idRow = `'${root.idField?.columns?.name ?? 'id'}', ${(root.idField?.base ?? 'uuid') === 'uuid'}`;
  return `  {
    const writeAs = (who, action) => ${writer};
    const actorOf = (who) => ${expected};
    const sample = ${sampleEntity(model, root, ctx, `${index}w`)};
    await writeAs('autor-que-crea', () => repository.save(sample));
    const read = await repository.findById(sample.${idName});
${children.map((relation) => `    check('${name}.${relation.name}: la hija nace con created_by de quien crea', (read?.${relation.name} ?? []).length > 0 && read.${relation.name}.every((child) => child.createdBy === actorOf('autor-que-crea')), JSON.stringify((read?.${relation.name} ?? []).map((child) => child.createdBy)));`).join('\n')}
    await writeAs('autor-que-modifica', () => repository.save(read));
    const stored = await rawRow('${root.tableName}', sample.${idName}, ${idRow});
    check('${name}: created_by es de quien crea y no cambia al reescribir', stored?.['${column('createdBy')}'] === actorOf('autor-que-crea'), stored?.['${column('createdBy')}']);
    check('${name}: updated_by es del último que escribe', stored?.['${column('updatedBy')}'] === actorOf('autor-que-modifica'), stored?.['${column('updatedBy')}']);
    await repository.deleteById(sample.${idName});
  }`;
}

/**
 * Lo que el motor hace con dos transacciones que se pisan, y cómo lo CLASIFICA lo emitido. Es lo que
 * se rompe en silencio: con un código equivocado el interbloqueo no se reintenta nunca y el tope sale
 * como 500. Se fabrican los dos de verdad con el TransactionContext generado:
 *   · interbloqueo: dos transacciones bloquean dos filas en orden inverso; el motor aborta a una, y
 *     tiene que salir como conflicto transitorio (el que el mediator reintenta);
 *   · tope: una transacción espera una fila que otra tiene bloqueada más allá de su tope, y tiene que
 *     salir como tope de transacción (503), no como conflicto ni como 500.
 */
function concurrencyBlock(model, engine, root, ctx) {
  if (!root) return '';
  // El id por su nombre, su columna y su tipo: un legacy no lo llama `id` ni lo hace uuid (shop-api).
  const idName = root.idField?.name ?? 'id';
  const idColumn = root.idField?.columns?.name ?? 'id';
  const param = engine === 'postgresql' ? '$1' : (root.idField?.base ?? 'uuid') === 'uuid' ? 'UUID_TO_BIN(?)' : '?';
  const pick = engine === 'postgresql' ? `SELECT "${idColumn}" FROM "${root.tableName}" WHERE "${idColumn}" = ${param} FOR UPDATE` : `SELECT \`${idColumn}\` FROM \`${root.tableName}\` WHERE \`${idColumn}\` = ${param} FOR UPDATE`;
  return `
// ═══ Concurrencia: interbloqueo y tope de transacción ═══
{
  const repository = new ${adapterClass(root)}(${adapterCtorArgs(model, root, ctx)});
  const a = ${sampleEntity(model, root, ctx, 'xa')};
  const b = ${sampleEntity(model, root, ctx, 'xb')};
  await repository.save(a);
  await repository.save(b);
  const lock = (manager, id) => manager.query(${JSON.stringify(pick)}, [String(id)]);
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Interbloqueo: T1 toma a y luego b; T2 toma b y luego a.
  const outcomes = await Promise.allSettled([
    tx.inTransaction(async (manager) => { await lock(manager, a.${idName}); await pause(400); await lock(manager, b.${idName}); }),
    new TransactionContext(dataSource, settings).inTransaction(async (manager) => { await lock(manager, b.${idName}); await pause(400); await lock(manager, a.${idName}); })
  ]);
  const lost = outcomes.filter((outcome) => outcome.status === 'rejected').map((outcome) => outcome.reason);
  check('interbloqueo: el motor aborta una de las dos', lost.length === 1, lost.map((error) => error?.message).join(' | '));
  check('interbloqueo: sale como conflicto transitorio (el mediator lo reintenta)', lost.length === 1 && isTransientWriteConflict(lost[0]), lost[0]?.driverError?.code ?? lost[0]?.message);

  // Tope: una transacción con tope de 1 s espera una fila que otra retiene 4 s.
  const hurried = new TransactionContext(dataSource, { ...settings, transactionTimeoutMs: 1000 });
  let release;
  const holder = tx.inTransaction(async (manager) => { await lock(manager, a.${idName}); await new Promise((resolve) => { release = resolve; setTimeout(resolve, 4000); }); });
  await pause(300);
  const waited = await hurried.inTransaction((manager) => lock(manager, a.${idName})).then(() => null, (error) => error);
  release?.();
  await holder;
  check('tope: la espera de bloqueo se corta', waited != null, 'la sentencia esperó más que su tope');
  check('tope: sale como tope de transacción (503), no como conflicto', waited != null && translatePersistenceError(waited) === 'timeout' && !isTransientWriteConflict(waited), waited?.driverError?.code ?? waited?.message);
}`;
}

/**
 * El REGISTRO de la idempotencia de petición contra el motor: la tabla es la del esquema neutral (la de
 * keel-spring), el adaptador guarda y encuentra, el ámbito forma parte de la clave, una clave repetida
 * y una CARRERA de dos transacciones salen como el conflicto con su code, una clave caducada se
 * sustituye, y el registro revierte con la transacción del comando.
 */
function idempotencyBlock(model, engine) {
  if (!usesRequestIdempotency(model)) return '';
  // El code de la carrera es POR OPERACIÓN (`idempotencyOutcomeCodes`): el ámbito de la sonda, `createThing`, no es
  // ninguna, así que sale con el canónico; la que declara uno de su familia (catalog-extended: createProduct →
  // PRODUCT_KEY_IN_PROGRESS) se mide aparte. Con el code del servicio entero, esta sonda esperaba el declarado en
  // TODO ámbito —lo que el arreglo de la corrida de catalog de keel-nest quitó— y salía roja con lo correcto.
  const race = { code: FRAMEWORK_ERRORS.idempotencyRace.code, http: FRAMEWORK_ERRORS.idempotencyRace.http };
  const declaredRace = idempotencyOutcomeCodes(model, FRAMEWORK_ERRORS.idempotencyRace).find((row) => row.declared) ?? null;
  const schema = engine === 'postgresql' ? "'public'" : `'${DB_NAME}'`;
  const columnsQuery = engine === 'postgresql'
    ? 'SELECT column_name AS name, is_nullable AS nullable, character_maximum_length AS length FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2'
    : 'SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, CHARACTER_MAXIMUM_LENGTH AS length FROM information_schema.columns WHERE table_schema = ? AND table_name = ?';
  const indexQuery = engine === 'postgresql'
    ? 'SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename = $2'
    : 'SELECT DISTINCT INDEX_NAME AS name FROM information_schema.statistics WHERE table_schema = ? AND table_name = ?';
  return `
// ═══ Idempotencia de petición: el registro idempotency_record ═══
{
  const { IdempotencyStoreImpl } = await import('${distOf(IDEMPOTENCY_STORE_IMPL_TS)}');
  const { IdempotencyConflictException } = await import('${distOf(IDEMPOTENCY_CONFLICT_TS)}');
  const spec = ${JSON.stringify(IDEMPOTENCY_RECORD)};
  const columns = await dataSource.query(${JSON.stringify(columnsQuery)}, [${schema}, spec.table]);
  for (const want of spec.columns) {
    const got = columns.find((column) => (column.name ?? column.NAME) === want.name);
    const length = got?.length ?? got?.LENGTH;
    const nullable = (got?.nullable ?? got?.NULLABLE) === 'YES';
    check(\`\${spec.table}.\${want.name} es la columna del esquema neutral\`, got != null && nullable === want.nullable && (want.length == null || Number(length) === want.length), JSON.stringify(got));
  }
  const indexes = (await dataSource.query(${JSON.stringify(indexQuery)}, [${schema}, spec.table])).map((row) => row.name ?? row.NAME);
  check(\`\${spec.table}: índice \${spec.indexes[0].name}\`, indexes.includes(spec.indexes[0].name), indexes.join(', '));

  const store = new IdempotencyStoreImpl(tx);
  const key = randomUUID();
  check('idempotencia: una clave nueva no tiene registro', (await tx.inTransaction(() => store.find('createThing', key))) == null);
  await tx.inTransaction(() => store.save('createThing', key, 'firma-a', 'recurso-1', 3600));
  const stored = await tx.inTransaction(() => store.find('createThing', key));
  check('idempotencia: guarda y encuentra la firma y el recurso', stored?.signature === 'firma-a' && stored?.resourceId === 'recurso-1', JSON.stringify(stored));
  check('idempotencia: el ámbito forma parte de la clave', (await tx.inTransaction(() => store.find('otherThing', key))) == null);
  const repeated = await tx.inTransaction(() => store.save('createThing', key, 'firma-b', 'recurso-2', 3600)).then(() => null, (error) => error);
  check('idempotencia: la misma clave otra vez es el conflicto de clave en curso', repeated instanceof IdempotencyConflictException && repeated.code === '${race.code}' && repeated.httpStatus === ${race.http}, repeated?.code ?? repeated?.message ?? 'se guardó');
${declaredRace ? `  {
    const own = randomUUID();
    await tx.inTransaction(() => store.save('${declaredRace.operation}', own, 'firma-a', 'recurso-1', 3600));
    const clash = await tx.inTransaction(() => store.save('${declaredRace.operation}', own, 'firma-b', 'recurso-2', 3600)).then(() => null, (error) => error);
    check('idempotencia: en ${declaredRace.operation} el conflicto lleva el code que declara (${declaredRace.code})', clash instanceof IdempotencyConflictException && clash.code === '${declaredRace.code}', clash?.code ?? clash?.message ?? 'se guardó');
  }
` : ''}
  const reverted = randomUUID();
  await tx.inTransaction(async () => { await store.save('createThing', reverted, 'firma', 'recurso', 3600); throw new Error('el comando falla'); }).catch(() => null);
  check('idempotencia: el registro revierte con la transacción del comando', (await tx.inTransaction(() => store.find('createThing', reverted))) == null);

  const expired = randomUUID();
  await tx.inTransaction(() => store.save('createThing', expired, 'firma-vieja', 'recurso-viejo', 0));
  check('idempotencia: una clave caducada es como si no estuviera', (await tx.inTransaction(() => store.find('createThing', expired))) == null);
  const reused = await tx.inTransaction(() => store.save('createThing', expired, 'firma-nueva', 'recurso-nuevo', 3600)).then(() => null, (error) => error);
  const renewed = await tx.inTransaction(() => store.find('createThing', expired));
  check('idempotencia: la clave caducada se puede volver a usar', reused == null && renewed?.signature === 'firma-nueva', reused?.message ?? JSON.stringify(renewed));

  // La CARRERA: dos transacciones registran la misma clave nueva a la vez; la primera tarda en confirmar.
  const contested = randomUUID();
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const outcomes = await Promise.allSettled([
    tx.inTransaction(async () => { await store.save('createThing', contested, 'firma', 'r1', 3600); await pause(800); }),
    (async () => { await pause(200); const other = new TransactionContext(dataSource, settings); return other.inTransaction(() => new IdempotencyStoreImpl(other).save('createThing', contested, 'firma', 'r2', 3600)); })()
  ]);
  const lost = outcomes.filter((outcome) => outcome.status === 'rejected').map((outcome) => outcome.reason);
  check('idempotencia: en una carrera gana UNA', lost.length === 1, outcomes.map((outcome) => outcome.status).join(', '));
  check('idempotencia: la que pierde la carrera sale como el conflicto de clave en curso', lost.length === 1 && lost[0] instanceof IdempotencyConflictException && lost[0].code === '${race.code}', lost[0]?.code ?? lost[0]?.message);
}`;
}

/**
 * Los ALMACENES DE LA MENSAJERÍA contra el motor (incremento 9), lo que en keel-spring mide store-check:
 *   · las tablas outbox_event y processed_event son las de keel-core/gen/messaging-stores.js;
 *   · el puente escribe la fila del outbox DENTRO de la transacción del cambio: si revierte, no queda;
 *   · el reclamo del relay: en orden de llegada, con su tamaño de lote, sin las filas que el lease retiró,
 *     SIN ESPERAR a una fila bloqueada por otra transacción (SKIP LOCKED), sin las publicadas;
 *   · el desenlace: el backoff aplaza la fila, la rendición la retira y la cuenta countDeadLettered;
 *   · el registro de procesados: la repetición y la carrera las arbitra la clave primaria, el registro
 *     sobrevive al rollback del handler (su transacción es propia) y dos consumidores no se pisan.
 */
function messagingBlock(model, engine, ctx) {
  const outbox = usesNestOutbox(model);
  const processed = usesProcessedEvents(model);
  if (!outbox && !processed) return '';
  const schema = engine === 'postgresql' ? "'public'" : `'${DB_NAME}'`;
  const columnsQuery = engine === 'postgresql'
    ? 'SELECT column_name AS name, is_nullable AS nullable, character_maximum_length AS length FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2'
    : 'SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, CHARACTER_MAXIMUM_LENGTH AS length FROM information_schema.columns WHERE table_schema = ? AND table_name = ?';
  const indexQuery = engine === 'postgresql'
    ? 'SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename = $2'
    : 'SELECT DISTINCT INDEX_NAME AS name FROM information_schema.statistics WHERE table_schema = ? AND table_name = ?';
  const tables = [outbox ? OUTBOX_EVENT : null, processed ? PROCESSED_EVENT : null].filter(Boolean);
  const schemaChecks = `
  for (const spec of ${JSON.stringify(tables)}) {
    const columns = await dataSource.query(${JSON.stringify(columnsQuery)}, [${schema}, spec.table]);
    for (const want of spec.columns.filter((column) => !column.onlyIn || column.onlyIn === 'relational')) {
      const got = columns.find((column) => (column.name ?? column.NAME) === want.name);
      const length = got?.length ?? got?.LENGTH;
      const nullable = (got?.nullable ?? got?.NULLABLE) === 'YES';
      check(\`\${spec.table}.\${want.name} es la columna de keel-core\`, got != null && nullable === want.nullable && (want.length == null || Number(length) === want.length), JSON.stringify(got));
    }
    check(\`\${spec.table} no tiene columnas de más\`, columns.length === spec.columns.filter((column) => !column.onlyIn || column.onlyIn === 'relational').length, columns.map((column) => column.name ?? column.NAME).join(', '));
    const indexes = (await dataSource.query(${JSON.stringify(indexQuery)}, [${schema}, spec.table])).map((row) => row.name ?? row.NAME);
    for (const index of spec.indexes) check(\`\${spec.table}: índice \${index.name}\`, indexes.includes(index.name), indexes.join(', '));
  }`;
  let bridge = '';
  if (outbox) {
    const event = model.events[0];
    const args = event.fields.map((field) => (field.list ? '[]' : sampleValue(model, field, ctx, 'ev') ?? 'null'));
    bridge = `
  // ── El puente: la fila del outbox en la transacción del cambio.
  const { ${bridgeClass(model)}: Bridge } = await import('${distOf(bridgePath(model))}');
  const { ${event.className}: DomainEventClass } = await import('${distOf(classPath(DIRS.events, event.className))}');
  const { messagingSettings } = await import('${distOf(MESSAGING_SETTINGS_TS)}');
  const messaging = messagingSettings({ get: () => undefined });
  // La señal del relay (DSL 2.26): aquí no hay relay escuchando, el despertar lo mide el bloque RW.
  const bridge = new Bridge(tx, messaging, { notify() {} });
  const kept = DomainEventClass.of(${args.join(', ')});
  await tx.inTransaction(() => bridge.publish([kept]));
  const rows = await dataSource.getRepository(OutboxEventOrm).find();
  const row = rows.find((candidate) => JSON.parse(candidate.payload).metadata.eventId === kept.metadata.eventId);
  check('outbox: el puente escribe la fila del evento', row != null, rows.length);
  check('outbox: la fila lleva el destino, la routing key y el NOMBRE del evento', row?.destination === messaging.destination && row?.routingKey === messaging.routingKeys[${JSON.stringify(event.name)}] && row?.eventType === ${JSON.stringify(event.name)}, JSON.stringify(row && { destination: row.destination, routingKey: row.routingKey, eventType: row.eventType }));
  check('outbox: el payload es la envoltura (metadata + data)', row != null && JSON.stringify(Object.keys(JSON.parse(row.payload))) === '["metadata","data"]', row?.payload);
  const lost = DomainEventClass.of(${args.join(', ')});
  await tx.inTransaction(async () => { await bridge.publish([lost]); throw new Error('el cambio revierte'); }).catch(() => null);
  const after = await dataSource.getRepository(OutboxEventOrm).find();
  check('outbox: si el cambio revierte, la fila tampoco queda', !after.some((candidate) => JSON.parse(candidate.payload).metadata.eventId === lost.metadata.eventId), after.length);`;
  }
  const relay = outbox
    ? `
  // ── El reclamo del relay.
  const { OutboxRelayStore } = await import('${distOf(OUTBOX_RELAY_STORE_TS)}');
  const store = new OutboxRelayStore(tx);
  await dataSource.getRepository(OutboxEventOrm).clear();
  const base = Date.now() - 60_000;
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const id = randomUUID();
    ids.push(id);
    await dataSource.getRepository(OutboxEventOrm).insert({ id, destination: 'd', routingKey: 'k', eventType: 'E', payload: '{}', createdAt: new Date(base + i * 1000), publishedAt: null, attempts: 0, nextAttemptAt: null, lastError: null });
  }
  const first = await store.claimBatch(10, 2, 60_000);
  check('relay: reclama en orden de llegada y con su tamaño de lote', JSON.stringify(first.map((r) => r.id)) === JSON.stringify(ids.slice(0, 2)), JSON.stringify(first.map((r) => r.id)));
  const second = await store.claimBatch(10, 10, 60_000);
  check('relay: el lease retira las reclamadas de la pasada siguiente', JSON.stringify(second.map((r) => r.id)) === JSON.stringify(ids.slice(2)), JSON.stringify(second.map((r) => r.id)));
  // SKIP LOCKED: con una fila bloqueada por OTRA transacción, el reclamo sigue sin ella y sin esperar.
  await dataSource.createQueryBuilder().update(OutboxEventOrm).set({ nextAttemptAt: null }).where('1 = 1').execute();
  const holder = new TransactionContext(dataSource, settings);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  // Como la retendría otra réplica: UNA fila por su id y en READ COMMITTED. Con un predicado sin índice en
  // REPEATABLE READ, InnoDB bloquea todas las filas que recorre, y eso no lo hace ningún relay.
  const locking = holder.inTransaction(async (manager) => {
    await manager.findOne(OutboxEventOrm, { where: { id: ids[0] }, lock: { mode: 'pessimistic_write' } });
    await held;
  }, { isolation: 'READ COMMITTED' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const started = Date.now();
  const skipping = await store.claimBatch(10, 10, 60_000);
  const waited = Date.now() - started;
  release();
  await locking;
  check('relay: no espera a una fila bloqueada por otra réplica (SKIP LOCKED)', waited < 5_000 && skipping.length === 3 && !skipping.some((r) => r.id === ids[0]), \`\${skipping.length} filas en \${waited} ms\`);
  // El desenlace.
  await dataSource.createQueryBuilder().update(OutboxEventOrm).set({ nextAttemptAt: null }).where('1 = 1').execute();
  await store.markPublished(ids[0]);
  const failedOnce = await store.markFailed(ids[1], 'broker caído', 3, 1000, 60_000);
  const delayed = await dataSource.getRepository(OutboxEventOrm).findOneBy({ id: ids[1] });
  const delay = delayed.nextAttemptAt.getTime() - Date.now();
  check('relay: un fallo cuenta el intento y aplaza la fila según el backoff', failedOnce.attempts === 1 && !failedOnce.deadLettered && delay > 500 && delay <= 1_000 && delayed.lastError === 'broker caído', \`\${JSON.stringify(failedOnce)} \${delay} ms\`);
  await store.markFailed(ids[2], 'x', 2, 1000, 60_000);
  const surrendered = await store.markFailed(ids[2], 'x', 2, 1000, 60_000);
  check('relay: al alcanzar el máximo la fila se rinde', surrendered.deadLettered && surrendered.attempts === 2, JSON.stringify(surrendered));
  check('relay: countDeadLettered la cuenta', (await store.countDeadLettered(2)) === 1);
  await dataSource.getRepository(OutboxEventOrm).update({ id: ids[1] }, { nextAttemptAt: null });
  const remaining = await store.claimBatch(2, 10, 60_000);
  check('relay: ni la publicada ni la rendida vuelven a reclamarse', JSON.stringify(remaining.map((r) => r.id).sort()) === JSON.stringify([ids[1], ids[3]].sort()), JSON.stringify(remaining.map((r) => r.id)));
${relayWakeBlock({
  paths: { relay: distOf(OUTBOX_RELAY_TS), signal: distOf(OUTBOX_APPENDED_TS), store: distOf(OUTBOX_RELAY_STORE_TS) },
  handle: 'dataSource',
  clear: 'await dataSource.getRepository(OutboxEventOrm).clear();',
  newEvent: `DomainEventClass.of(${model.events[0].fields.map((field) => (field.list ? '[]' : sampleValue(model, field, ctx, 'ev') ?? 'null')).join(', ')})`
})}`
    : '';
  const guard = processed
    ? `
  // ── El registro de mensajes procesados.
  const { IdempotencyGuard } = await import('${distOf(IDEMPOTENCY_GUARD_TS)}');
  const guard = new IdempotencyGuard(tx);
  const eventId = randomUUID();
  check('consumo: un mensaje nuevo no está procesado', !(await guard.alreadyProcessed('ListenerA', eventId)));
  check('consumo: record lo registra', await guard.record('ListenerA', eventId));
  check('consumo: la repetición la arbitra la clave (record da false)', !(await guard.record('ListenerA', eventId)));
  check('consumo: alreadyProcessed lo ve', await guard.alreadyProcessed('ListenerA', eventId));
  check('consumo: otro consumidor del mismo mensaje no se pisa', await guard.tryRecord('ListenerB', eventId));
  const survivor = randomUUID();
  await tx.inTransaction(async () => { await guard.record('ListenerA', survivor); throw new Error('el handler falla'); }).catch(() => null);
  check('consumo: el registro sobrevive al rollback del handler (su transacción es propia)', await guard.alreadyProcessed('ListenerA', survivor));
  const contested = randomUUID();
  const outcomes = await Promise.all([guard.record('ListenerC', contested), new IdempotencyGuard(new TransactionContext(dataSource, settings)).record('ListenerC', contested)]);
  check('consumo: en una carrera registra UNA entrega', outcomes.filter(Boolean).length === 1, JSON.stringify(outcomes));
  check('consumo: handler_id admite ${PROCESSED_EVENT.columns[0].length} caracteres y event_id ${PROCESSED_EVENT.columns[1].length}', await guard.record('h'.repeat(${PROCESSED_EVENT.columns[0].length}), 'e'.repeat(${PROCESSED_EVENT.columns[1].length})));`
    : '';
  return `
// ═══ Mensajería: el outbox y el registro de procesados ═══
{${outbox ? `\n  const { OutboxEventOrm } = await import('${distOf(OUTBOX_ORM_TS)}');` : ''}${schemaChecks}${bridge}${relay}${guard}
}`;
}

/**
 * Los RECLAMOS de barrido (incremento 10c) contra el motor, lo que en keel-spring mide claim-check:
 *   · la COLA: el lote sale del más antiguo al más nuevo, con su tamaño, ya en el estado de destino (y con el
 *     reloj estampado si un rescate lo lee); la pasada siguiente se lleva el resto y nada más;
 *   · SKIP LOCKED: una fila bloqueada por otra réplica no se espera, se salta;
 *   · la CARRERA: dos réplicas a la vez se reparten el lote sin llevarse ninguna fila dos veces;
 *   · el RESCATE: solo lo abandonado (más viejo que su plazo), sin cambiarle el estado y renovando el reloj,
 *     así que la pasada siguiente ya no lo ve; lo recién entrado en vuelo no se toca.
 * Antes de cada caso se aparcan las filas de la tabla en un estado que ningún reclamo lee.
 */
/**
 * El DRENAJE del tick (DSL 2.26, inc. 8): DR-1 a DR-3 sobre el reclamo de la cola, con el <Operación>ScheduleTimer EMITIDO
 * y un scheduler que, en vez de despachar al handler (un stub del agente), llama al reclamo real. Lote de 3. Los mismos
 * casos que claim-check de keel-spring; los sabotajes `drain-no-signal` y `drain-no-budget` caen en DR-1 y DR-3.
 */
function drainCases(model, claims, { enumType, field, orm, ctx }) {
  const queue = claims.find((claim) => !claim.stalled && claimDrains(model, claim));
  if (!queue) return '';
  const operation = sweepClaims(model).find((entry) => entry.claim === queue).operation.name;
  const timer = scheduleTimerClass(operation);
  ctx.imports.add(`${timer}|${scheduleTimerPath(operation)}`);
  return `
  {
    const from = ${enumType}.${screamingSnake(queue.from[0])};
    const left = async () => (await dataSource.getRepository(${orm}).findBy({ ${field}: from })).length;
    let passes = 0;
    // El scheduler de la operación, doblado: cada pasada del tick es una llamada al reclamo REAL, lote de 3.
    const tickOf = (budget) => new ${timer}({ ${operation}: async () => { passes += 1; await adapter(3).${queue.method}(); } }, { drainBudgetMs: budget });

    await park();
    passes = 0;
    await seed(7, from, () => ({}));
    await tickOf(60_000).tick();
    check('DR-1: con más candidatos que el lote, UN tick los drena todos, en varias pasadas', (await left()) === 0 && passes === 3, \`\${await left()} pendientes tras \${passes} pasadas\`);

    await park();
    passes = 0;
    await seed(2, from, () => ({}));
    await tickOf(60_000).tick();
    check('DR-2: con menos candidatos que el lote, el tick hace una sola pasada', (await left()) === 0 && passes === 1, \`\${await left()} pendientes tras \${passes} pasadas\`);

    await park();
    passes = 0;
    await seed(9, from, () => ({}));
    await tickOf(0).tick();
    check('DR-3: agotado el presupuesto, el tick para aunque el lote siga saliendo lleno', (await left()) === 6 && passes === 1, \`\${await left()} pendientes tras \${passes} pasadas\`);
  }`;
}

function claimBlock(model, engine, ctx) {
  const blocks = [];
  for (const root of repositoryRoots(model)) {
    const claims = claimsForEntity(model, root.name);
    if (claims.length === 0) continue;
    const { enumType, field } = root.lifecycle;
    const enumDef = model.enums.find((candidate) => candidate.name === enumType);
    const read = new Set(claims.flatMap((claim) => claim.from));
    const parked = enumDef.values.find((value) => !read.has(value.literal));
    if (!parked) continue;
    ctx.imports.add(`${enumType}|${classPath(DIRS.enums, enumType)}`);
    ctx.imports.add(`${ormClass(root.name)}|${ormPath(root.name)}`);
    const orm = ormClass(root.name);
    // 48 y no 24: los casos del drenaje (DR-1 a DR-3, inc. 8 del plan 2.26) siembran 18 filas más.
    const samples = Array.from({ length: 48 }, (_, i) => `() => ${sampleEntity(model, root, ctx, `claim${i}`)}`);
    const stalledParameters = claims.filter((claim) => claim.stalled?.parameter).map((claim) => claim.stalled.parameter.name);
    // Los argumentos del constructor, en su orden: la transacción, el puente si la raíz emite, la
    // configuración de los barridos y los parámetros si un rescate lee de ellos su plazo. Plazo de un minuto.
    const args = ['context', emitsDomainEvents(model, root) ? 'eventSink' : null, 'sweeps(batch)', stalledParameters.length > 0 ? `{ ${stalledParameters.map((name) => `${name}: 1`).join(', ')} }` : null].filter(Boolean);
    // Con historial (DSL 2.29), el almacén va el último: la reconciliación, que este bloque no mide, ocupa su sitio vacía.
    if (recordsHistory(root)) args.push(...(reconciliationClaims(model).some((claim) => claim.entity === root.name) ? ['undefined', 'undefined'] : []), 'historyStore');
    const stalledSettings = claims.filter((claim) => claim.stalled && !claim.stalled.parameter).map((claim) => `${JSON.stringify(claim.stalled.configKey)}: 60`);
    const batchKeys = [...new Set(claims.map((claim) => claim.sweepKey))];
    // Las sentencias con las que el ARNÉS fabrica la precondición del rescate (stallInFlight, putInFlight,
    // inFlightWithoutClock), con los literales del motor: tienen que CASAR, o el escenario del rescate sale
    // verde sin haber atascado nada.
    const harnessProbe = (claim) => {
      const entry = DATABASES[engine];
      const probe = rescueProbes(model).find((candidate) => candidate.table === root.tableName && candidate.state === screamingSnake(claim.stalled.state));
      if (!probe || !entry?.staleTimestamp || !entry?.uuidLiteral) return '';
      const label = `${root.name}.${claim.method}`;
      const stall = JSON.stringify(stallSql({ ...probe, clockSql: entry.staleTimestamp }));
      const put = JSON.stringify(stallSql({ ...probe, clockSql: entry.nowTimestamp ?? 'CURRENT_TIMESTAMP' }));
      const literal = (id) => `${JSON.stringify(entry.uuidLiteral.prefix)} + ${id} + ${JSON.stringify(entry.uuidLiteral.suffix)}`;
      return `

    // El arnés: stallInFlight y putInFlight sobre dos filas creadas por el adaptador, aparcadas fuera de vuelo.
    await park();
    const [stalledRow, currentRow] = await seed(2, ${enumType}.${screamingSnake(parked.literal)}, () => ({}));
    await dataSource.query(${stall} + ${literal('stalledRow')});
    await dataSource.query(${put} + ${literal('currentRow')});
    const viaHarness = await adapter(10).${claim.method}();
    check('${label}: stallInFlight deja una fila que el rescate se lleva, y putInFlight una que no', same(viaHarness.map((e) => e.id), [stalledRow]), JSON.stringify(viaHarness.map((e) => e.id)));
    const withoutClock = async () => Number(Object.values((await dataSource.query(${JSON.stringify(missingClockCountSql(probe))}))[0])[0]);
    check('${label}: inFlightWithoutClock cuenta cero con todo el reloj estampado', (await withoutClock()) === 0);
    await dataSource.createQueryBuilder().update(${orm}).set({ ${claim.stalled.stampField}: null }).where({ id: currentRow }).execute();
    check('${label}: inFlightWithoutClock ve la fila en vuelo sin reloj', (await withoutClock()) === 1);`;
    };
    const cases = claims.map((claim) => {
      const label = `${root.name}.${claim.method}`;
      if (claim.stalled) {
        const stamp = claim.stalled.stampField;
        return `
  {
    await park();
    const state = ${enumType}.${screamingSnake(claim.stalled.state)};
    const stale = await seed(3, state, (i) => ({ ${stamp}: new Date(Date.now() - 7_200_000 - i * 1000) }));
    const fresh = await seed(2, state, () => ({ ${stamp}: new Date(Date.now() - 5_000) }));
    const before = new Date(Date.now() - 1_000);
    const rescued = await adapter(10).${claim.method}();
    check('${label}: el rescate se lleva SOLO lo abandonado', same(rescued.map((e) => e.id), stale), JSON.stringify(rescued.map((e) => e.id)));
    check('${label}: no cambia el estado: lo arrienda', rescued.every((e) => e.${field} === state), rescued.map((e) => e.${field}).join(','));
    check('${label}: y renueva el reloj en el mismo UPDATE', rescued.every((e) => e.${stamp} != null && e.${stamp}.getTime() >= before.getTime()), rescued.map((e) => e.${stamp}?.toISOString()).join(','));
    check('${label}: la pasada siguiente ya no lo ve (el reloj renovado no está atascado)', (await adapter(10).${claim.method}()).length === 0);
    const untouched = await dataSource.getRepository(${orm}).findBy(fresh.map((id) => ({ id })));
    check('${label}: lo recién entrado en vuelo no se toca', untouched.length === 2 && untouched.every((row) => Date.now() - row.${stamp}.getTime() >= 4_000), untouched.map((row) => row.${stamp}?.toISOString()).join(','));${harnessProbe(claim)}
  }`;
      }
      const order = claimOrderField(root, claim);
      const ordered = order !== 'id';
      return `
  {
    await park();
    const from = ${enumType}.${screamingSnake(claim.from[0])};
    // Instantes al revés del orden de inserción: el más antiguo es el último insertado.
    const ids = await seed(5, from, (i) => (${ordered ? `{ ${order}: new Date(Date.now() - 60_000 - i * 1000) }` : '{}'}));
    const before = new Date(Date.now() - 1_000);
    const first = await adapter(2).${claim.method}();
    ${ordered ? `check('${label}: el lote sale del más antiguo al más nuevo, con su tamaño', JSON.stringify(first.map((e) => e.id)) === JSON.stringify([ids[4], ids[3]]), JSON.stringify({ got: first.map((e) => e.id), ids, at: (await dataSource.getRepository(${orm}).findBy(ids.map((id) => ({ id })))).map((row) => [row.id, row.${order}]) }));` : `check('${label}: el lote tiene su tamaño', first.length === 2, first.length);`}
    check('${label}: lo reclamado sale ya en ${claim.to}', first.every((e) => e.${field} === ${enumType}.${screamingSnake(claim.to)}), first.map((e) => e.${field}).join(','));${root.usesOptimisticLocking ? `
    check('GV-1: ${label} sube la versión con el estado', first.every((e) => Number(e.lockVersion) === 1), first.map((e) => e.lockVersion).join(','));` : ''}${claim.stamps ? `
    check('${label}: con ${claim.stamps.field} estampado en el mismo UPDATE', first.every((e) => e.${claim.stamps.field} != null && e.${claim.stamps.field}.getTime() >= before.getTime()), first.map((e) => e.${claim.stamps.field}?.toISOString()).join(','));` : ''}
    const rest = await adapter(10).${claim.method}();
    check('${label}: la pasada siguiente se lleva el resto', same(rest.map((e) => e.id), ids.slice(0, 3)), JSON.stringify(rest.map((e) => e.id)));
    check('${label}: y la tercera, nada', (await adapter(10).${claim.method}()).length === 0);

    // La CARRERA: dos réplicas reclaman a la vez; ninguna fila sale dos veces y ninguna se queda.
    await park();
    const raced = await seed(6, from, () => ({}));
    const replica = () => new ${adapterClass(root)}(${args.map((arg) => (arg === 'context' ? 'new TransactionContext(dataSource, settings)' : arg)).join(', ').replace('sweeps(batch)', 'sweeps(6)')});
    const [a, b] = await Promise.all([replica().${claim.method}(), replica().${claim.method}()]);
    const both = [...a, ...b].map((e) => e.id);
    check('${label}: dos réplicas a la vez no se llevan la misma fila', new Set(both).size === both.length && same(both, raced), \`\${a.length} + \${b.length}\`);

    // SKIP LOCKED: con una fila bloqueada por otra réplica, el reclamo sigue sin ella y sin esperar.
    await park();
    const locked = await seed(3, from, () => ({}));
    const holder = new TransactionContext(dataSource, settings);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const locking = holder.inTransaction(async (manager) => {
      await manager.findOne(${orm}, { where: { id: locked[0] }, lock: { mode: 'pessimistic_write' } });
      await held;
    }, { isolation: 'READ COMMITTED' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    // Sin SKIP LOCKED el reclamo se queda esperando a esa fila hasta el tope de la transacción: es un fallo
    // de esta comprobación, no de la sonda.
    const skipping = await adapter(10).${claim.method}().catch((error) => ({ error }));
    const waited = Date.now() - started;
    release();
    await locking;
    check('${label}: no espera a una fila bloqueada por otra réplica (SKIP LOCKED)', waited < 5_000 && Array.isArray(skipping) && same(skipping.map((e) => e.id), locked.slice(1)), skipping.error ? skipping.error.message : \`\${skipping.length} filas en \${waited} ms\`);
  }`;
    });
    cases.push(drainCases(model, claims, { enumType, field, orm, ctx }));
    blocks.push(`
// ═══ Reclamos de barrido: ${root.name} ═══
{
  const SAMPLES = [
    ${samples.join(',\n    ')}
  ];
  let next = 0;
  const context = tx;
  const sweeps = (batch) => ({ batchSize: { ${batchKeys.map((key) => `${JSON.stringify(key)}: batch`).join(', ')} }, stalledAfterSeconds: { ${stalledSettings.join(', ')} } });
  const adapter = (batch) => new ${adapterClass(root)}(${args.join(', ')});
  const same = (got, want) => got.length === want.length && [...got].sort().join() === [...want].sort().join();
  // Aparca toda fila de la tabla en un estado que ningún reclamo lee: cada caso empieza sin candidatos.
  const park = () => dataSource.createQueryBuilder().update(${orm}).set({ ${field}: ${enumType}.${screamingSnake(parked.literal)} }).where('1 = 1').execute();
  // Los instantes se escriben en SQL crudo: una columna como created_at es update: false (el updatable =
  // false de JPA) y el ORM la salta en silencio. Tabla, columnas, marcadores y el id, desde los metadatos.
  const meta = dataSource.getMetadata(${orm});
  const rawSet = async (id, values) => {
    const entries = Object.entries(values);
    if (entries.length === 0) return;
    const idColumn = meta.primaryColumns[0];
    const params = { id: idColumn.transformer ? idColumn.transformer.to(id) : id };
    const sets = entries.map(([property, value], i) => {
      params[\`v\${i}\`] = value;
      return \`\${dataSource.driver.escape(meta.findColumnWithPropertyName(property).databaseName)} = :v\${i}\`;
    });
    const [sql, bound] = dataSource.driver.escapeQueryWithParameters(
      \`UPDATE \${dataSource.driver.escape(meta.tableName)} SET \${sets.join(', ')} WHERE \${dataSource.driver.escape(idColumn.databaseName)} = :id\`,
      params,
      {}
    );
    await dataSource.query(sql, bound);
  };
  // Crea filas por el adaptador (como las crearía un caso de uso) y las pone en el estado y con los
  // instantes del caso. Cada muestra se usa una sola vez: la clave natural es única.
  const seed = async (count, state, at) => {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const saved = await adapter(10).save(SAMPLES[next++]());
      await dataSource.createQueryBuilder().update(${orm}).set({ ${field}: state }).where({ id: saved.id }).execute();
      await rawSet(saved.id, at(i));
      ids.push(saved.id);
    }
    return ids;
  };${cases.join('')}
}`);
  }
  return blocks.join('\n');
}

/**
 * El reclamo de la RECONCILIACIÓN (incremento 11c), lo que en keel-spring mide store-check: la tienda de
 * reconciliation_claim (la inserción es el reclamo, la marca viva lo niega, la caducada se renueva, y de dos
 * réplicas a la vez gana una) y el reclamo del adaptador (solo lo que lleva más que el umbral, el que más lleva
 * primero, con su lote, SIN cambiar el estado de espera, y otra vez cuando la marca caduca).
 */
function reconciliationBlock(model, ctx) {
  const blocks = [];
  for (const root of repositoryRoots(model)) {
    const claims = reconciliationClaims(model).filter((claim) => claim.entity === root.name);
    if (claims.length === 0) continue;
    const { enumType, field } = root.lifecycle;
    const enumDef = model.enums.find((candidate) => candidate.name === enumType);
    const waiting = new Set(claims.flatMap((claim) => claim.states));
    const parked = enumDef.values.find((value) => !waiting.has(value.literal));
    if (!parked) continue;
    ctx.imports.add(`${enumType}|${classPath(DIRS.enums, enumType)}`);
    ctx.imports.add(`${ormClass(root.name)}|${ormPath(root.name)}`);
    ctx.imports.add(`ReconciliationClaimStore|${RECONCILIATION_CLAIM_STORE_TS}`);
    const orm = ormClass(root.name);
    const samples = Array.from({ length: 24 }, (_, i) => `() => ${sampleEntity(model, root, ctx, `reconcile${i}`)}`);
    // El constructor del adaptador, en su orden: la transacción, el puente si la raíz emite, la configuración de
    // los barridos si alguno la reclama, y la tienda y los números de la reconciliación.
    const args = ['context', emitsDomainEvents(model, root) ? 'eventSink' : null, claimsForEntity(model, root.name).length > 0 ? 'sweepsStub' : null, 'store', 'windows(batch, timeoutMs)', recordsHistory(root) ? 'historyStore' : null].filter(Boolean);
    const cases = claims.map((claim) => {
      const label = `${root.name}.${claim.method}`;
      const awaiting = `${enumType}.${screamingSnake(claim.states[0])}`;
      const at = claim.awaitingField;
      return `
  {
    await park();
    const staleAt = (i) => new Date(Date.now() - (UNANSWERED + 600) * 1000 - i * 1000);
    // Instantes al revés del orden de inserción: el que más lleva esperando es el último insertado.
    const stale = await seed(3, ${awaiting}, (i) => ({ ${at}: staleAt(i) }));
    const fresh = await seed(2, ${awaiting}, () => ({ ${at}: new Date(Date.now() - 5_000) }));
    const first = await adapter(2, 60_000).${claim.method}();
    check('${label}: solo lo que lleva más que el umbral, el que más lleva primero, con su lote', JSON.stringify(first.map((e) => e.id)) === JSON.stringify([stale[2], stale[1]]), JSON.stringify({ got: first.map((e) => e.id), stale, fresh }));
    check('${label}: no cambia el estado de espera (es lo que el barrido busca)', first.every((e) => e.${field} === ${awaiting}), first.map((e) => e.${field}).join(','));
    // Con el MISMO lote: si la lectura no excluyera las marcas vivas, la cabeza de la cola volvería a ocuparlo y el
    // de detrás no saldría hasta que caducaran.
    const rest = await adapter(2, 60_000).${claim.method}();
    check('${label}: la pasada siguiente, con el mismo lote, se lleva al de detrás y no lo ya reclamado', same(rest.map((e) => e.id), [stale[0]]), JSON.stringify(rest.map((e) => e.id)));
    check('${label}: y la tercera, nada (las marcas siguen vivas)', (await adapter(10, 60_000).${claim.method}()).length === 0);
    const marks = await dataSource.getRepository(ReconciliationClaimOrmRef()).findBy({ activation: '${claim.activation}' });
    check('${label}: deja una marca por candidato en reconciliation_claim', marks.length === 3, marks.length);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const expired = await adapter(10, 10).${claim.method}();
    check('${label}: con la marca caducada, el candidato vuelve (la réplica que lo tenía murió)', same(expired.map((e) => e.id), stale), JSON.stringify(expired.map((e) => e.id)));

    // La CARRERA: dos réplicas a la vez; ningún candidato sale dos veces y ninguno se queda.
    await park();
    const raced = await seed(6, ${awaiting}, (i) => ({ ${at}: staleAt(i) }));
    const replica = () => new ${adapterClass(root)}(${args.map((arg) => (arg === 'context' ? 'new TransactionContext(dataSource, settings)' : arg === 'store' ? 'new ReconciliationClaimStore(new TransactionContext(dataSource, settings))' : arg)).join(', ').replace('windows(batch, timeoutMs)', 'windows(6, 60_000)')});
    const [a, b] = await Promise.all([replica().${claim.method}(), replica().${claim.method}()]);
    const both = [...a, ...b].map((e) => e.id);
    check('${label}: dos réplicas a la vez no se llevan el mismo candidato', new Set(both).size === both.length && same(both, raced), \`\${a.length} + \${b.length}\`);
  }`;
    });
    blocks.push(`
// ═══ Reclamo de reconciliación: ${root.name} ═══
{
  const SAMPLES = [
    ${samples.join(',\n    ')}
  ];
  let next = 0;
  const context = tx;
  const UNANSWERED = 1800;
  const sweepsStub = { batchSize: {}, stalledAfterSeconds: {} };
  const windows = (batchSize, claimTimeoutMs) => ({ ${claims.map((claim) => `${JSON.stringify(claim.activation)}: { unansweredAfterSeconds: UNANSWERED, claimTimeoutMs, batchSize }`).join(', ')} });
  const store = new ReconciliationClaimStore(tx);
  const adapter = (batch, timeoutMs) => new ${adapterClass(root)}(${args.join(', ')});
  const same = (got, want) => got.length === want.length && [...got].sort().join() === [...want].sort().join();
  const ReconciliationClaimOrmRef = () => dataSource.entityMetadatas.find((meta) => meta.tableName === '${RECONCILIATION_CLAIM.table}').target;
  // Aparca toda fila en un estado que ningún barrido busca, y vacía las marcas: cada caso empieza limpio.
  const park = async () => {
    await dataSource.createQueryBuilder().update(${orm}).set({ ${field}: ${enumType}.${screamingSnake(parked.literal)} }).where('1 = 1').execute();
    await dataSource.getRepository(ReconciliationClaimOrmRef()).clear();
  };
  const meta = dataSource.getMetadata(${orm});
  const rawSet = async (id, values) => {
    const entries = Object.entries(values);
    if (entries.length === 0) return;
    const idColumn = meta.primaryColumns[0];
    const params = { id: idColumn.transformer ? idColumn.transformer.to(id) : id };
    const sets = entries.map(([property, value], i) => {
      params[\`v\${i}\`] = value;
      return \`\${dataSource.driver.escape(meta.findColumnWithPropertyName(property).databaseName)} = :v\${i}\`;
    });
    const [sql, bound] = dataSource.driver.escapeQueryWithParameters(
      \`UPDATE \${dataSource.driver.escape(meta.tableName)} SET \${sets.join(', ')} WHERE \${dataSource.driver.escape(idColumn.databaseName)} = :id\`,
      params,
      {}
    );
    await dataSource.query(sql, bound);
  };
  const seed = async (count, state, at) => {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const saved = await adapter(10, 60_000).save(SAMPLES[next++]());
      await dataSource.createQueryBuilder().update(${orm}).set({ ${field}: state }).where({ id: saved.id }).execute();
      await rawSet(saved.id, at(i));
      ids.push(saved.id);
    }
    return ids;
  };

  // ── La tienda, sola: la regla de keel-core (reconciliationClaimReference).
  {
    await park();
    const id = randomUUID();
    const t0 = new Date();
    check('reconciliation_claim: sin marca, la inserción es el reclamo', await store.claim('probe', id, t0, new Date(t0.getTime() - 60_000)));
    check('reconciliation_claim: con la marca viva, otra réplica no se lo lleva', !(await store.claim('probe', id, new Date(), new Date(Date.now() - 60_000))));
    check('reconciliation_claim: con la marca caducada, se renueva y es de quien llega', await store.claim('probe', id, new Date(), new Date(Date.now() + 1_000)));
    check('reconciliation_claim: la marca es por activación (la misma entidad puede esperar dos)', await store.claim('other', id, new Date(), new Date(Date.now() - 60_000)));
    const racedId = randomUUID();
    const replicas = [0, 1, 2].map(() => new ReconciliationClaimStore(new TransactionContext(dataSource, settings)));
    const outcomes = await Promise.all(replicas.map((replica) => replica.claim('probe', racedId, new Date(), new Date(Date.now() - 60_000))));
    check('reconciliation_claim: de tres réplicas que insertan a la vez, gana UNA', outcomes.filter(Boolean).length === 1, JSON.stringify(outcomes));
  }${cases.join('')}
}`);
  }
  return blocks.join('\n');
}

/**
 * El reclamo del barrido de pagos (G11 de PLAN-CORRIDAS-GELSA.md), que build genera fuera de `operation.claim`: los
 * casos de claim-check de keel-spring, contra el motor. Lo rancio de CADA estado en espera entra sin mover el estado y
 * con el reloj renovado (una segunda pasada inmediata no lo vuelve a tomar); lo reciente, lo de otro estado y una fila
 * sin reloj no; el lote va acotado por el argumento; y dos réplicas a la vez no se llevan el mismo cobro. El corte lo
 * pasa el handler, así que aquí es un instante cualquiera: lo que se mide es el predicado.
 */
function paymentSweepBlock(model, ctx) {
  const payments = model.payments;
  if (!payments?.reconciliation?.sweep) return '';
  const root = repositoryRoots(model).find((entity) => entity.name === payments.record.entity);
  if (!root?.lifecycle) return '';
  const { enumType, field } = root.lifecycle;
  const stamp = payments.record.awaitingSince;
  const awaiting = new Set(payments.awaitingStates);
  const enumDef = model.enums.find((candidate) => candidate.name === enumType);
  const constant = (literal) => `${enumType}.${enumDef.values.find((value) => value.literal === literal)?.constant ?? screamingSnake(literal)}`;
  const other = enumDef.values.find((value) => !awaiting.has(value.literal));
  const waiting = payments.awaitingStates.map(constant);
  ctx.imports.add(`${enumType}|${classPath(DIRS.enums, enumType)}`);
  ctx.imports.add(`${ormClass(root.name)}|${ormPath(root.name)}`);
  const orm = ormClass(root.name);
  const samples = Array.from({ length: 24 }, (_, i) => `() => ${sampleEntity(model, root, ctx, `sweep${i}`)}`);
  const args = adapterCtorArgs(model, root, ctx);
  return `
// ═══ Reclamo del barrido de pagos (G11): ${root.name}.claimForPaymentSweep ═══
{
  const SAMPLES = [
    ${samples.join(',\n    ')}
  ];
  let next = 0;
  const adapter = () => new ${adapterClass(root)}(${args});
  const replica = () => new ${adapterClass(root)}(${args.replace(/^tx\b/, 'new TransactionContext(dataSource, settings)')});
  const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000);
  // Aparca toda fila en un estado que el barrido no busca: cada caso empieza limpio.
  const park = () => dataSource.createQueryBuilder().update(${orm}).set({ ${field}: ${other ? constant(other.literal) : waiting[0]} }).where('1 = 1').execute();
  const row = async (state, at) => {
    const saved = await adapter().save(SAMPLES[next++]());
    await dataSource.createQueryBuilder().update(${orm}).set({ ${field}: state, ${stamp}: at }).where({ id: saved.id }).execute();
    return saved.id;
  };
  const stampOf = async (id) => (await dataSource.getRepository(${orm}).findOneByOrFail({ id })).${stamp};
  {
    await park();
    const stale = await row(${waiting[0]}, minutesAgo(60));
    const cutoff = minutesAgo(10);
    const claimed = await adapter().claimForPaymentSweep(cutoff, 10);
    const after = await dataSource.getRepository(${orm}).findOneByOrFail({ id: stale });
    check('PS-1: el reclamo se lleva lo rancio, sin mover el estado y con el reloj renovado',
      claimed.length === 1 && claimed[0].id === stale && after.${field} === ${waiting[0]} && new Date(after.${stamp}).getTime() > cutoff.getTime() &&
        (await adapter().claimForPaymentSweep(cutoff, 10)).length === 0,
      JSON.stringify({ claimed: claimed.map((e) => e.id), state: after.${field}, stamp: after.${stamp} }));
  }
  {
    await park();
    await row(${waiting[0]}, new Date());
    check('PS-2: no se lleva lo recién puesto en espera', (await adapter().claimForPaymentSweep(minutesAgo(10), 10)).length === 0);
  }
${other ? `  {
    await park();
    await row(${constant(other.literal)}, minutesAgo(60));
    check('PS-3: no toca un cobro que no espera a la pasarela', (await adapter().claimForPaymentSweep(minutesAgo(10), 10)).length === 0);
  }
` : ''}  {
    await park();
    for (const state of [${waiting.join(', ')}]) await row(state, minutesAgo(60));
    const claimed = await adapter().claimForPaymentSweep(minutesAgo(10), 50);
    check('PS-4: cubre cada estado en espera', claimed.length === ${waiting.length}, claimed.map((e) => e.${field}).join(','));
  }
  {
    await park();
    for (let i = 0; i < 3; i++) await row(${waiting[0]}, minutesAgo(60 + i));
    check('PS-5: el lote va acotado por su argumento', (await adapter().claimForPaymentSweep(minutesAgo(10), 2)).length === 2);
  }
  {
    await park();
    // NULL < staleBefore no es falso, es UNKNOWN: la fila no entra en ningún lote.
    await row(${waiting[0]}, null);
    check('PS-6: un cobro en espera sin reloj no lo recoge nadie', (await adapter().claimForPaymentSweep(minutesAgo(10), 10)).length === 0);
  }
  {
    await park();
    const raced = [];
    for (let i = 0; i < 6; i++) raced.push(await row(${waiting[0]}, minutesAgo(60 + i)));
    const [a, b] = await Promise.all([replica().claimForPaymentSweep(minutesAgo(10), 6), replica().claimForPaymentSweep(minutesAgo(10), 6)]);
    const both = [...a, ...b].map((e) => e.id);
    check('PS-7: dos réplicas a la vez no se llevan el mismo cobro, y entre las dos se llevan todos',
      new Set(both).size === both.length && [...both].sort().join() === [...raced].sort().join(), \`\${a.length} + \${b.length}\`);
    void stampOf;
  }
}`;
}

/**
 * Las PURGAS por lotes de las tablas del generador (incremento 10b), lo que en keel-spring mide store-check
 * con BatchedPurge: borran lo caducado y solo eso (lo pendiente del outbox nunca), en lotes —con lotes de
 * DOS filas e instantes repetidos en la frontera—, y con el tope alcanzado dejan el resto a la pasada
 * siguiente, que lo termina.
 */
function purgeBlock(model) {
  const purges = tablePurges(model);
  if (purges.length === 0) return '';
  // Con las purgas en el cronómetro (DSL 2.26, inc. 7) TablePurges no se registra en el reloj y no lo recibe.
  const onTimer = timerPurges(model).length > 0;
  const ORM = {
    outbox_event: ['OutboxEventOrm', OUTBOX_ORM_TS],
    processed_event: ['ProcessedEventOrm', PROCESSED_EVENT_ORM_TS],
    idempotency_record: ['IdempotencyRecordOrm', IDEMPOTENCY_RECORD_ORM_TS],
    reconciliation_claim: ['ReconciliationClaimOrm', RECONCILIATION_CLAIM_ORM_TS]
  };
  // Cada tabla: cómo es una fila caducada, una vigente y (en el outbox) una pendiente antigua.
  const ROWS = {
    outbox_event: {
      expired: "(at) => ({ id: randomUUID(), destination: 'd', routingKey: 'k', eventType: 'E', payload: '{}', createdAt: at, publishedAt: at, attempts: 1, nextAttemptAt: null, lastError: null })",
      kept: "(at) => ({ id: randomUUID(), destination: 'd', routingKey: 'k', eventType: 'E', payload: '{}', createdAt: at, publishedAt: at, attempts: 1, nextAttemptAt: null, lastError: null })",
      pending: "(at) => ({ id: randomUUID(), destination: 'd', routingKey: 'k', eventType: 'E', payload: '{}', createdAt: at, publishedAt: null, attempts: 3, nextAttemptAt: null, lastError: 'x' })",
      old: 'old(8)',
      recent: 'old(1)'
    },
    processed_event: {
      expired: "(at) => ({ handlerId: 'H', eventId: randomUUID(), processedAt: at })",
      kept: "(at) => ({ handlerId: 'H', eventId: randomUUID(), processedAt: at })",
      old: 'old(15)',
      recent: 'old(1)'
    },
    idempotency_record: {
      expired: "(at) => ({ operationScope: 'op', idempotencyKey: randomUUID(), signature: 's', resourceId: null, createdAt: old(2), expiresAt: at })",
      kept: "(at) => ({ operationScope: 'op', idempotencyKey: randomUUID(), signature: 's', resourceId: null, createdAt: now, expiresAt: at })",
      old: 'old(1)',
      recent: 'new Date(now.getTime() + 3_600_000)'
    },
    // Retención de 7 días (RECONCILIATION_PURGE): una marca de hace 8 se va, una de ayer se queda.
    reconciliation_claim: {
      expired: "(at) => ({ activation: 'probe', entityId: randomUUID(), claimedAt: at })",
      kept: "(at) => ({ activation: 'probe', entityId: randomUUID(), claimedAt: at })",
      old: 'old(8)',
      recent: 'old(1)'
    }
  };
  const imports = purges.map((purge) => `  const { ${ORM[purge.table][0]} } = await import('${distOf(ORM[purge.table][1])}');`).join('\n');
  const checks = purges
    .map((purge) => {
      const rows = ROWS[purge.table];
      const orm = ORM[purge.table][0];
      return `
  {
    const repository = dataSource.getRepository(${orm});
    await repository.clear();
    const at = ${rows.old};
    // Cinco caducadas, tres con el MISMO instante (caen en el mismo lote), y dos vigentes${rows.pending ? '; y dos pendientes antiguas' : ''}.
    const expired = [at, at, at, new Date(at.getTime() - 1000), new Date(at.getTime() - 2000)].map(${rows.expired});
    const kept = [${rows.recent}, ${rows.recent}].map(${rows.kept});
    ${rows.pending ? `const pending = [old(30), old(30)].map(${rows.pending});
    await repository.insert([...expired, ...kept, ...pending]);` : 'await repository.insert([...expired, ...kept]);'}
    const capped = new TablePurges(${onTimer ? "" : "scheduling, "}settings({ batchSize: 2, maxBatches: 1 }), dataSource, tx);
    const first = await capped.${purge.method}(now);
    check('${purge.what}: con el tope alcanzado, la pasada borra un lote y deja el resto', first >= 2 && first < 5 && (await repository.count()) === ${rows.pending ? 9 : 7} - first, \`\${first} borradas\`);
    const purger = new TablePurges(${onTimer ? "" : "scheduling, "}settings({ batchSize: 2, maxBatches: 100 }), dataSource, tx);
    const second = await purger.${purge.method}(now);
    check('${purge.what}: la pasada siguiente borra lo que quedaba, en lotes', first + second === 5, \`\${first} + \${second}\`);
    check('${purge.what}: lo vigente no se toca', (await repository.count()) === ${rows.pending ? 4 : 2}, await repository.count());${rows.pending ? `
    check('outbox_event: lo PENDIENTE no se toca nunca, por antiguo que sea', (await repository.countBy({ publishedAt: IsNull() })) === 2);` : ''}
    check('${purge.what}: sin nada caducado, la purga no borra nada', (await purger.${purge.method}(now)) === 0);
  }`;
    })
    .join('');
  return `
// ═══ Purgas por lotes: ${purges.map((purge) => purge.what).join(', ')} ═══
{
  const { TablePurges } = await import('${distOf(TABLE_PURGES_TS)}');
  const { IsNull } = await import('typeorm');
${imports}
  // El reloj no corre aquí: la sonda llama a las purgas a mano, con el mismo DataSource y la misma transacción.
  const scheduling = { register: () => {} };
  const settings = (batch) => ({ outbox: { cron: 'x', retentionDays: 7, ...batch }, processedEvent: { cron: 'x', retentionDays: 14, ...batch }, idempotencyRecord: { cron: 'x', ...batch }, reconciliationClaim: { cron: 'x', retentionDays: 7, ...batch } });
  const now = new Date();
  const old = (days) => new Date(now.getTime() - days * 86_400_000);${checks}
}`;
}

/**
 * El PLEGADO de un campo con `compare` dentro de la clave natural: el mismo valor en MAYÚSCULAS es la
 * misma clave para el diseño, y solo la sombra plegada lo sabe. Si el adaptador no plegara, las dos
 * filas convivirían.
 */
function foldedBlock(model, root, index, ctx, finder) {
  // El id de la raíz por su nombre y su columna: un legacy no lo llama `id` (shop-api: long).
  const idName = root.idField?.name ?? 'id';
  const idRow = `'${root.idField?.columns?.name ?? 'id'}', ${(root.idField?.base ?? 'uuid') === 'uuid'}`;
  if (!finder) return '';
  const folded = finder.params.map((param) => root.fields.find((field) => field.name === param.name && field.fold)).filter(Boolean);
  if (folded.length === 0) return '';
  const keys = finder.params.map((param) => `${param.name}: original.${param.name}`);
  const shout = folded.map((field) => `${field.name}: original.${field.name}.toUpperCase()`);
  return `  {
    const shouted = new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}f`)}), ${keys.join(', ')}, ${shout.join(', ')} });
    const rejected = await repository.save(shouted).then(() => null, (error) => error);
    check('${root.name}: ${folded.map((field) => field.name).join(', ')} en mayúsculas es la MISMA clave (compare)', designError(rejected)?.httpStatus === 409, rejected?.message ?? 'se guardó');
  }`;
}

/**
 * La sombra de un FILTRO (`filterFold`): un filtro de query pliega un campo que no declara `compare`. El motor
 * tiene que guardar en la sombra el valor plegado por `TextFold` —el mismo que estampa keel-spring—, y la sombra
 * NO lleva la unicidad del campo: dos nombres que solo difieren en mayúsculas conviven.
 */
function filterFoldBlock(model, root, index, ctx) {
  // El id de la raíz por su nombre y su columna: un legacy no lo llama `id` (shop-api: long).
  const idName = root.idField?.name ?? 'id';
  const idRow = `'${root.idField?.columns?.name ?? 'id'}', ${(root.idField?.base ?? 'uuid') === 'uuid'}`;
  const blocks = [];
  // Solo un campo de tipo base, como en keel-dotnet: un value type con patrón (el SKU de catalog-extended, que pliega una
  // búsqueda de 2.32) no admite el texto de la sonda, y su sombra la miden los casos FS-* de su sujeto.
  for (const field of root.fields.filter((candidate) => candidate.filterFold && !candidate.fold && candidate.kind === 'base')) {
    const { column, accents } = foldedShadow(field);
    // NFD descompone la Ñ y las vocales acentuadas (la marca se quita); Æ y Ø no se descomponen: solo bajan.
    const expected = accents ? "'nandu ærø portatil'" : "'ñandú ærø portátil'";
    blocks.push(`  {
    const named = new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}n`)}), ${field.name}: 'Ñandú Ærø Portátil' });
    await repository.save(named);
    const raw = await rawRow('${root.tableName}', named.${idName}, ${idRow});
    check('${root.name}.${field.name}: la sombra del filtro guarda el valor plegado por TextFold', raw?.['${column}'] === ${expected}, raw?.['${column}']);
    const twin = new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}m`)}), ${field.name}: 'ÑANDÚ ÆRØ PORTÁTIL' });
    const clash = await repository.save(twin).then(() => null, (error) => error);
    check('${root.name}.${field.name}: la sombra del filtro no lleva unicidad (el mismo nombre en mayúsculas convive)', clash == null, clash?.message);
    await repository.deleteById(named.${idName});
    if (clash == null) await repository.deleteById(twin.${idName});
  }`);
  }
  return blocks.join('\n');
}

/**
 * La unicidad CONDICIONADA, preguntada al motor: dos filas con la misma clave en el estado de la
 * condición no conviven (y la violación sale traducida), una tercera con la misma clave en OTRO estado
 * sí, y el finder del ocupante encuentra la que está. Es el invariante entero; un índice que se crea sin
 * error y no casa con ninguna fila (el predicado con el literal del diseño) deja pasar la segunda.
 */
function conditionalBlock(model, root, index, ctx) {
  // El id de la raíz por su nombre y su columna: un legacy no lo llama `id` (shop-api: long).
  const idName = root.idField?.name ?? 'id';
  const idRow = `'${root.idField?.columns?.name ?? 'id'}', ${(root.idField?.base ?? 'uuid') === 'uuid'}`;
  const blocks = [];
  for (const occupant of occupantFinders(model, root)) {
    const whenIndex = (root.indexes ?? []).find((candidate) => candidate.unique && candidate.when?.equals === occupant.state);
    const field = root.fields.find((candidate) => candidate.name === whenIndex?.when.field);
    if (field?.kind !== 'enum') continue;
    const enumDef = model.enums.find((candidate) => candidate.name === field.namedType);
    const inside = enumDef.values.find((value) => value.literal === occupant.state);
    const outside = enumDef.values.find((value) => value !== inside);
    const keys = occupant.params.filter((param) => param.name !== field.name);
    // Si la clave natural cabe entera en la del índice, la segunda fila chocaría por ella antes.
    const natural = new Set((root.naturalKey ?? []).map((key) => keys.find((param) => param.name === key || param.name === `${key}Id`)?.name ?? key));
    if (!inside || !outside || (root.naturalKey?.length > 0 && [...natural].every((key) => keys.some((param) => param.name === key)))) continue;
    ctx.imports.add(`${enumDef.name}|${classPath(DIRS.enums, enumDef.name)}`);
    const state = (constant) => `${field.name}: ${enumDef.name}.${constant}`;
    const sameKeys = keys.map((param) => `${param.name}: first.${param.name}`).join(', ');
    blocks.push(`  {
    const first = new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}c`)}), ${state(inside.constant)} });
    await repository.save(first);
    const second = new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}d`)}), ${sameKeys}, ${state(inside.constant)} });
    try {
      await repository.save(second);
      check('${root.name}: dos con la misma clave en ${occupant.state} no conviven', false, 'el motor aceptó la segunda');
    } catch (error) {
      const translated = designError(error);
      check('${root.name}: dos con la misma clave en ${occupant.state} no conviven, y sale el error del diseño', translated?.httpStatus === 409, translated?.code ?? error?.message);
    }
    const third = new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}e`)}), ${sameKeys}, ${state(outside.constant)} });
    // Sin la condición (la unicidad normal, el invariante CONTRARIO) es esta la que el motor rechaza.
    const kept = await repository.save(third).then(() => null, (error) => error);
    check('${root.name}: la misma clave en otro estado (${outside.literal}) sí convive', kept == null && (await repository.findById(third.${idName})) != null, kept?.message);
    const occupant = await repository.${occupant.name}(${keys.map((param) => `first.${param.name}`).join(', ')}, ${enumDef.name}.${inside.constant});
    check('${root.name}: ${occupant.name} encuentra la que ocupa ${occupant.state}', occupant?.${idName} === first.${idName}, occupant?.${idName});
  }`);
  }
  return blocks.join('\n');
}

/**
 * El RELEVO de un índice único condicionado sobre una HIJA (corrida payment-nest, FL-MTH-003): el agregado se guarda con
 * UN save en cascada, y TypeORM inserta la hija nueva antes de actualizar las demás. Dos casos, los dos de un solo save:
 * la condición pasa de una hija que ya existía a otra, y entra una hija NUEVA mientras la anterior sale. Sin el relevo
 * del adaptador, los dos mueren con la unicidad del diseño (sabotaje child-relief).
 */
function childReliefBlock(model, root, index, ctx) {
  const idName = root.idField?.name ?? 'id';
  return childReliefs(model, root).map(({ collection, child, idName: childId, field, stored }) => {
    const member = child.fields.find((candidate) => candidate.name === field);
    let inside;
    let outside;
    if (member?.kind === 'enum') {
      const enumDef = model.enums.find((candidate) => candidate.name === member.namedType);
      const other = enumDef?.values.find((value) => value.constant !== stored);
      if (!other) return '';
      ctx.imports.add(`${enumDef.name}|${classPath(DIRS.enums, enumDef.name)}`);
      inside = `${enumDef.name}.${stored}`;
      outside = `${enumDef.name}.${other.constant}`;
    } else if (typeof stored === 'boolean') {
      inside = String(stored);
      outside = String(!stored);
    } else {
      return '';
    }
    ctx.imports.add(`${child.name}|${classPath(entityDir(child), child.name)}`);
    const label = `${root.name}: relevo de ${child.name}.${field}`;
    return `  {
    const base = ${sampleEntity(model, root, ctx, `${index}rl`)};
    await repository.save(base);
    const holders = (aggregate) => (aggregate?.${collection} ?? []).filter((item) => item.${field} === ${inside}).map((item) => String(item.${childId}));
    // La condición pasa de la hija que la tenía a la otra, en UN save.
    const before = await repository.findById(base.${idName});
    const target = before.${collection}.find((item) => item.${field} !== ${inside});
    const moved = new ${root.name}({ ...stateOf(before), ${collection}: before.${collection}.map((item) => new ${child.name}({ ...stateOf(item), ${field}: item.${childId} === target.${childId} ? ${inside} : ${outside} })) });
    const movedError = await repository.save(moved).then(() => null, (error) => error);
    check('${label}: la condición pasa de una hija a otra en un solo save', movedError == null, movedError?.code ?? movedError?.message);
    const afterMove = await repository.findById(base.${idName});
    check('${label}: tras pasarla, solo la tiene la hija nueva', JSON.stringify(holders(afterMove)) === JSON.stringify([String(target.${childId})]), JSON.stringify(holders(afterMove)));
    // Entra una hija NUEVA con la condición y la que la tenía sale, en UN save.
    const fresh = new ${child.name}({ ...stateOf(${sampleEntity(model, child, ctx, `${index}rn`)}), ${field}: ${inside} });
    const grown = new ${root.name}({ ...stateOf(afterMove), ${collection}: [...afterMove.${collection}.map((item) => new ${child.name}({ ...stateOf(item), ${field}: ${outside} })), fresh] });
    const grownError = await repository.save(grown).then(() => null, (error) => error);
    check('${label}: entra una hija nueva con la condición mientras sale la anterior', grownError == null, grownError?.code ?? grownError?.message);
    const afterGrow = await repository.findById(base.${idName});
    check('${label}: tras entrar, solo la tiene la hija nueva', JSON.stringify(holders(afterGrow)) === JSON.stringify([String(fresh.${childId})]), JSON.stringify(holders(afterGrow)));
  }`;
  }).join('\n');
}

/** Una columna de texto acotada de la raíz y una fila mínima que la desborda. */
function boundedColumn(model, root) {
  const members = persistedMembers(model, root);
  const bounded = members.find((m) => m.kind === 'scalar' && !m.field.isId && m.field.columns?.length != null && m.field.columns.length < 1000 && !m.field.columns.enum && !m.folded);
  if (!bounded) return null;
  // Solo si las demás columnas obligatorias se pueden rellenar con un literal neutro.
  const required = [];
  for (const member of members) {
    if (member.kind === 'scalar') {
      const spec = member.field.columns;
      if (member === bounded) continue;
      if (spec.nullable && !member.field.isId) continue;
      const literal = literalFor(spec, member, model);
      if (literal == null) return null;
      required.push([spec.name, literal]);
      if (member.folded && member.folded.required) required.push([member.folded.column, `'x'`]);
    } else if (member.kind === 'vo') {
      for (const sub of member.subs) {
        if (!sub.sub.columns || sub.sub.columns.nullable || !sub.ownerRequired) continue;
        const literal = literalFor(sub.sub.columns, { field: sub.sub }, model);
        if (literal == null) return null;
        required.push([sub.column, literal]);
      }
    } else if (member.kind === 'externalRef' && member.relation.required) {
      const target = idFieldOf(model, member.relation.entity);
      required.push([member.column, target && ['long', 'int'].includes(target.base) ? String(randomInt(1, 2 ** 31 - 1)) : uuidLiteral(model)]);
    }
  }
  if (root.auditTimestamps === 'all') for (const audit of AUDIT_COLUMNS.timestamps) required.push([audit.column, 'CURRENT_TIMESTAMP']);
  const max = bounded.field.columns.length;
  return {
    table: root.tableName,
    column: bounded.field.columns.name,
    max,
    columns: [bounded.field.columns.name, ...required.map(([name]) => name)].map((name) => quoted(model, name)),
    values: [`'${'x'.repeat(max + 1)}'`, ...required.map(([, value]) => value)]
  };
}

function quoted(model, name) {
  return model.stack?.database === 'mysql' ? `\`${name}\`` : `"${name}"`;
}

function uuidLiteral(model) {
  const literal = DATABASES[model.stack?.database ?? 'postgresql'].uuidLiteral;
  return `${literal.prefix}${randomUUID()}${literal.suffix}`;
}

function literalFor(spec, member, model) {
  if (spec.enum) {
    const enumDef = model.enums.find((e) => e.name === member.field.namedType);
    return `'${enumDef?.values?.[0]?.constant ?? 'X'}'`;
  }
  switch (spec.base) {
    case 'uuid':
      return uuidLiteral(model);
    case 'int':
    case 'long':
    case 'decimal':
      return '1';
    case 'boolean':
      return 'true';
    case 'date':
      return `'2026-03-14'`;
    case 'timestamp':
      return 'CURRENT_TIMESTAMP';
    default:
      return `'x'`;
  }
}

// ─── El baseline con las FK entre agregados ─────────────────────────────────
//
// La entidad solo guarda el id de la otra raíz, así que TypeORM no ve esas FK: las añade el exportador del baseline
// con los nombres de `crossAggregateForeignKeys` (los mismos que el apéndice de keel-spring), y el verify las exige
// y no cuenta como diferencia que el ORM las quiera quitar. Se mide con el exportador y el verify EMITIDOS, sobre el
// motor real, y se falsa quitándolas de la migración.
function baselineBlock(model, engine, db, dir, subject) {
  const fks = crossAggregateForeignKeys(model);
  if (fks.length === 0 || !usesSchemaBaseline({ ...model, stack: { ...model.stack, database: engine } })) return;
  const dbYaml = path.join(dir, 'config', 'parameters', 'local', 'db.yaml');
  const yaml = fs.readFileSync(dbYaml, 'utf8')
    .replace(/^ {2}url: .*$/m, `  url: jdbc:${engine}://127.0.0.1:${db.port}/${DB_NAME}`)
    .replace(/^ {2}username: .*$/m, `  username: ${DB_NAME}`)
    .replace(/^ {2}password: .*$/m, `  password: ${db.password}`);
  fs.writeFileSync(dbYaml, yaml);
  fs.writeFileSync(
    path.join(dir, 'baseline-reset.mjs'),
    `import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseSettings } from './dist/infrastructure/persistence/data-source-options.js';
const values = { 'database.url': 'jdbc:${engine}://127.0.0.1:${db.port}/${DB_NAME}', 'database.username': '${DB_NAME}', 'database.password': '${db.password}', 'database.synchronize': false, 'database.transaction-timeout': '30s' };
const settings = databaseSettings({ get: (key) => values[key], application: { name: 'db-check' } });
const dataSource = await new DataSource({ ...settings.options, synchronize: false, migrationsRun: false }).initialize();
await dataSource.dropDatabase();
await dataSource.destroy();
`
  );
  const node = (args) => run(process.execPath, args, { cwd: dir, timeout: 180_000 });
  const reset = () => node(['baseline-reset.mjs']);
  const label = `${engine} · ${subject}: baseline`;
  reset();
  const exported = node(['dist/infrastructure/persistence/schema-baseline.js', 'export']);
  const migration = path.join(dir, 'build', 'schema', BASELINE_FILE);
  const text = fs.existsSync(migration) ? fs.readFileSync(migration, 'utf8') : '';
  if (!step(`${label}: el export añade las FK entre agregados (${fks.map((fk) => fk.name).join(', ')})`, exported.status === 0 && fks.every((fk) => text.includes(fk.name)), (exported.stderr || exported.stdout).slice(-800))) return;
  const install = (content) => {
    fs.mkdirSync(path.join(dir, MIGRATIONS_DIR), { recursive: true });
    fs.writeFileSync(path.join(dir, MIGRATIONS_DIR, BASELINE_FILE), content);
    return run(process.execPath, [path.join(dir, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], { cwd: dir });
  };
  if (!step(`${label}: la migración exportada compila`, install(text).status === 0)) return;
  reset();
  const verified = node(['dist/infrastructure/persistence/schema-baseline.js', 'verify']);
  step(`${label}: verify en verde — las migraciones crean el esquema de las entidades MÁS las FK entre agregados`, verified.status === 0 && /baseline: OK/.test(verified.stdout), (verified.stderr || verified.stdout).slice(-1200));
  // Falsado: sin las FK en la migración, el verify tiene que salir rojo nombrándolas.
  const stripped = text.split('\n').filter((line) => !fks.some((fk) => line.includes(fk.name))).join('\n');
  if (install(stripped).status === 0) {
    reset();
    const sabotaged = node(['dist/infrastructure/persistence/schema-baseline.js', 'verify']);
    step(`${label}: falsado — sin las FK en la migración, el verify sale rojo y las nombra`, sabotaged.status !== 0 && fks.every((fk) => sabotaged.stderr.includes(fk.name)), `código ${sabotaged.status}`);
  }
  install(text);
}

// ─── El paso de esquema de build (inc. 2b del plan 2.26) ─────────────────────
//
// Una base desplegada cuyo baseline no tiene las tablas del generador: el baseline EXPORTADO por el exportador emitido,
// sin sus sentencias. build escribe el paso leyendo ese baseline de disco (`schemaSteps`, keel-core/gen/schema-steps.js),
// y se mide lo que solo el motor dice: que el paso lleva las tablas a la base desplegada al arrancar como en develop
// (`migrationsRun`), que el redespliegue no lo reaplica y que el verify EMITIDO —baseline + paso sobre un esquema vacío,
// comparado con las entidades— no ve diferencia. Falsado: sin el paso, el verify sale rojo.
const STEP_SUBJECT = 'notification-mailer';

function schemaStepBlock(model, files, engine, db, dir, subject) {
  if (!usesSchemaBaseline({ ...model, stack: { ...model.stack, database: engine } })) return;
  const tables = generatorTables(files).map((table) => table.table);
  const label = `${engine} · ${subject}: paso de build`;
  const settingsJs = `import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseSettings } from './dist/infrastructure/persistence/data-source-options.js';
const values = { 'database.url': 'jdbc:${engine}://127.0.0.1:${db.port}/${DB_NAME}', 'database.username': '${DB_NAME}', 'database.password': '${db.password}', 'database.synchronize': false, 'database.transaction-timeout': '30s' };
const settings = databaseSettings({ get: (key) => values[key], application: { name: 'db-check' } });
`;
  // El reset (vaciar el esquema) y el arranque de develop (aplicar las migraciones pendientes), y las tablas que quedan.
  fs.writeFileSync(path.join(dir, 'step-reset.mjs'), `${settingsJs}const ds = await new DataSource({ ...settings.options, synchronize: false, migrationsRun: false }).initialize();\nawait ds.dropDatabase();\nawait ds.destroy();\n`);
  fs.writeFileSync(
    path.join(dir, 'step-migrate.mjs'),
    `${settingsJs}const ds = await new DataSource({ ...settings.options, synchronize: false, migrationsRun: true }).initialize();
const rows = await ds.query(${JSON.stringify(engine === 'mysql' ? 'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()' : "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'")});
console.log('@@TABLES@@' + JSON.stringify(rows.map((row) => row.t ?? row.T ?? row.TABLE_NAME)));
await ds.destroy();
`
  );
  const node = (args) => run(process.execPath, args, { cwd: dir, timeout: 180_000 });
  const compile = () => run(process.execPath, [path.join(dir, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], { cwd: dir });
  const migrate = () => {
    const result = node(['step-migrate.mjs']);
    const marker = result.stdout.split('@@TABLES@@')[1];
    return { ok: result.status === 0 && Boolean(marker), tables: marker ? JSON.parse(marker.trim().split('\n')[0]) : [], output: (result.stderr || result.stdout).slice(-1200) };
  };
  const migrationsDir = path.join(dir, MIGRATIONS_DIR);

  node(['step-reset.mjs']);
  const exported = node(['dist/infrastructure/persistence/schema-baseline.js', 'export']);
  const migration = path.join(dir, 'build', 'schema', BASELINE_FILE);
  if (!step(`${label}: el exportador da el baseline`, exported.status === 0 && fs.existsSync(migration), (exported.stderr || exported.stdout).slice(-800))) return;
  // Una sentencia por línea (el exportador las escribe con JSON.stringify): fuera las que nombran una tabla del generador.
  const named = (line) => tables.some((table) => new RegExp(`[\\\\"\`]${table}[\\\\"\`]`).test(line));
  const lines = fs.readFileSync(migration, 'utf8').split('\n');
  const deployedBaseline = lines.filter((line) => !(line.includes('queryRunner.query(') && named(line))).join('\n');
  if (!step(`${label}: el baseline desplegado no tiene ${tables.join(', ')}`, deployedBaseline.length < lines.join('\n').length)) return;
  fs.rmSync(migrationsDir, { recursive: true, force: true });
  fs.mkdirSync(migrationsDir, { recursive: true });
  fs.writeFileSync(path.join(migrationsDir, BASELINE_FILE), deployedBaseline);
  if (!step(`${label}: el baseline desplegado compila`, compile().status === 0)) return;
  node(['step-reset.mjs']);
  const deployed = migrate();
  if (!step(`${label}: la base desplegada arranca sin las tablas del generador`, deployed.ok && tables.every((table) => !deployed.tables.includes(table)), deployed.output)) return;

  // build --refresh: el paso se decide leyendo el baseline de disco.
  const steps = schemaSteps(model, files, dir);
  if (!step(`${label}: build escribe el paso`, steps.added.length === 1, steps.added[0] ?? 'ninguno')) return;
  for (const file of steps.files) fs.writeFileSync(path.join(dir, file.path), file.content);
  if (!step(`${label}: el paso compila`, compile().status === 0)) return;
  const stepped = migrate();
  step(`${label}: las tablas llegan a la base desplegada al arrancar`, stepped.ok && tables.every((table) => stepped.tables.includes(table)), stepped.output);
  const again = migrate();
  step(`${label}: el redespliegue no lo reaplica`, again.ok, again.output);
  node(['step-reset.mjs']);
  const verified = node(['dist/infrastructure/persistence/schema-baseline.js', 'verify']);
  step(`${label}: verify en verde — baseline + paso crean el esquema de las entidades`, verified.status === 0 && /baseline: OK/.test(verified.stdout), (verified.stderr || verified.stdout).slice(-1500));

  // Falsado: sin el paso, el verify ve las tablas que faltan.
  fs.rmSync(path.join(dir, steps.added[0]));
  fs.rmSync(path.join(dir, 'dist', 'migrations'), { recursive: true, force: true });
  if (compile().status === 0) {
    node(['step-reset.mjs']);
    const sabotaged = node(['dist/infrastructure/persistence/schema-baseline.js', 'verify']);
    step(`${label}: falsado — sin el paso, el verify sale rojo`, sabotaged.status !== 0, `código ${sabotaged.status}`);
  }
}

// ─── Orquestación ────────────────────────────────────────────────────────────

const runtime = resolveRuntime();
if (!runtime) {
  console.error('No hay podman ni docker en marcha: este check los necesita; el resto de la suite no.');
  process.exit(2);
}

// Un proyecto real para el node_modules (TypeORM y los DOS drivers), que comparten todos los sujetos.
const workspace = makeWorkspace('keel-nest-db-check-');
mountDesign(workspace, NEST_READY_DESIGN.name, NEST_READY_DESIGN);
const generated = await runCommand(workspace, build, `specs/${NEST_READY_DESIGN.name}`, { defaults: true, acceptUnready: true });
const projectDir = path.join(workspace, 'services', `${NEST_READY_DESIGN.name}-nest`);
if (!step('build genera el proyecto de referencia', generated.exitCode === undefined, generated.output.slice(0, 400))) process.exit(1);
const install = run('npm', ['install', '--no-audit', '--no-fund', 'mysql2', 'pg', `amqplib@${AMQPLIB_VERSION}`, `jose@${JOSE_VERSION}`, `nodemailer@${NODEMAILER_VERSION}`, `handlebars@${HANDLEBARS_VERSION}`,
  // catalog-extended tiene caché y almacenamiento desde el incremento 13: sin estos su sonda no compila y el sujeto
  // entero queda sin medir (lo estuvo desde el 13f hasta que lo destapó la sombra de filtro).
  `@redis/client@${REDIS_CLIENT_VERSION}`, `@aws-sdk/client-s3@${AWS_SDK_VERSION}`, `@aws-sdk/s3-request-presigner@${AWS_SDK_VERSION}`, `@fastify/multipart@${FASTIFY_MULTIPART_VERSION}`], { cwd: projectDir });
if (!step('npm install (TypeORM y los drivers)', install.status === 0, install.status === 0 ? '' : install.stderr.slice(-800))) process.exit(1);
const tsc = path.join(projectDir, 'node_modules', 'typescript', 'bin', 'tsc');

for (const engine of ENGINES) {
  let db;
  try {
    db = await startDatabase(runtime, engine);
    step(`${engine}: el motor arranca (${DATABASES[engine].image})`, true, `puerto ${db.port}`);
  } catch (error) {
    step(`${engine}: el motor arranca`, false, error.message);
    continue;
  }
  try {
    for (const subject of SUBJECTS.filter((name) => !onlySubject || onlySubject.split(',').includes(name))) {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, DERIVED[subject]?.from ?? subject));
      DERIVED[subject]?.mutate(layers);
      // Con mensajería, sobre RabbitMQ: el broker que keel-nest genera.
      // Con pagos, una pasarela: el reclamo del barrido de pagos (G11) no depende de cuál.
      const { files, model } = planService({ manifest, layers, workspace, stack: { database: engine, ...(layers.messaging ? { broker: 'rabbitmq' } : {}), ...(layers.payments ? { paymentGateway: 'stripe' } : {}) } });
      if (repositoryRoots(model).length === 0) continue;
      const dir = path.join(workspace, 'db-check', engine, subject);
      for (const file of files) {
        const out = path.join(dir, file.path);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        // Lo que escribiría el agente para el plazo (el método semántico de la sonda), y después el sabotaje.
        fs.writeFileSync(out, sabotaged({ ...file, content: typeof file.content === 'string' ? batchProbePatch(model, { ...file, content: childTimerProbePatch(model, { ...file, content: timerProbePatch(model, file) }) }) : file.content }));
      }
      fs.symlinkSync(path.join(projectDir, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
      const compiled = run(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: dir });
      if (!step(`${engine} · ${subject}: compila`, compiled.status === 0, compiled.stdout.slice(0, 600))) continue;
      const expected = expectedSchema(model, engine);
      const probe = probeScript(model, engine, db, expected);
      fs.writeFileSync(path.join(dir, 'db-probe.mjs'), probe.script);
      // Cada sujeto sobre un esquema limpio: la sonda sincroniza con drop.
      const result = run(process.execPath, ['db-probe.mjs'], { cwd: dir, timeout: 180_000 });
      const marker = result.stdout.split('@@RESULTS@@')[1];
      if (!marker) {
        step(`${engine} · ${subject}: la sonda corre`, false, (result.stderr || result.stdout).slice(-3000));
        continue;
      }
      const checks = JSON.parse(marker);
      // Lo mismo con el de las purgas: verde si caen EXACTAMENTE R1 y RC-1 de su bloque.
      if (isPurgeTimerSabotage(sabotage) && (timerPurges(model).length > 0 || timerSchedules(model).length > 0)) {
        const verdict = purgeTimerSabotageVerdict(checks, sabotage);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // El del drenaje (inc. 8), igual: verde si caen EXACTAMENTE sus casos DR, donde la cola corre sobre el cronómetro.
      if (isRelayWakeSabotage(sabotage) && checks.some((check) => /^RW-\d+:/.test(check.name))) {
        const verdict = relayWakeSabotageVerdict(checks, sabotage);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      if (sabotage === 'claim-no-version' && checks.some((check) => /^GV-1:/.test(check.name))) {
        // GV-1: verde si caen sus comprobaciones y ninguna otra.
        const failed = checks.filter((check) => !check.ok).map((check) => check.name);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, failed.length > 0 && failed.every((name) => /^GV-1:/.test(name)), failed.join('; '));
        continue;
      }
      if (isDrainSabotage(sabotage) && checks.some((check) => /^DR-\d+:/.test(check.name))) {
        const verdict = drainSabotageVerdict(checks, sabotage);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // La lectura acotada (DSL 2.27): verde si caen EXACTAMENTE sus casos RS de este sujeto (y ningún otro RS).
      if (isReadScopeSabotage(sabotage) && readScopeCases(model).length > 0) {
        const verdict = readScopeSabotageVerdict(checks, sabotage, model);
        for (const check of checks.filter((entry) => !entry.ok && /^RS-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // El ciclo de vida del dato (DSL 2.28): verde si caen EXACTAMENTE sus casos LC/RT/PD de este sujeto (y ningún otro).
      if (isLifecycleSabotage(sabotage) && lifecycleCases(model).length > 0) {
        const verdict = lifecycleSabotageVerdict(checks, sabotage, model, { engine });
        for (const check of checks.filter((entry) => !entry.ok && /^(LC|RT|PD)-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // Los lotes síncronos con clave (DSL 2.30, D15): verde si caen EXACTAMENTE sus casos BK (y ningún otro BK).
      if (isBatchKeySabotage(sabotage) && batchKeyCases(model).length > 0) {
        const verdict = batchKeySabotageVerdict(checks, sabotage, model);
        for (const check of checks.filter((entry) => !entry.ok && /^BK-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // Los lotes asíncronos (DSL 2.30, fase B): verde si caen EXACTAMENTE sus casos BJ (y ningún otro BJ).
      if (isBatchJobSabotage(sabotage) && batchJobCases(model).length > 0) {
        const verdict = batchJobSabotageVerdict(checks, sabotage);
        for (const check of checks.filter((entry) => !entry.ok && /^BJ-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // Los lotes (DSL 2.30): verde si caen EXACTAMENTE sus casos BA de este sujeto (y ningún otro BA).
      if (isBatchSabotage(sabotage) && batchCases(model).length > 0) {
        const verdict = batchSabotageVerdict(checks, sabotage, model, engine);
        for (const check of checks.filter((entry) => !entry.ok && /^BA-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, verdict.unmeasured ? `no observable en ${engine}: ver BATCH_ONE_TX` : `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // El historial de cambios (DSL 2.29): verde si caen EXACTAMENTE sus casos HI de este sujeto (y ningún otro).
      if (isInvariantSabotage(sabotage) && invariantCases(model).length > 0) {
        const verdict = invariantSabotageVerdict(checks, sabotage, model, { document: false });
        for (const check of checks.filter((entry) => !entry.ok && /^(IC|CP)-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${verdict.masked.length > 0 ? `; enmascarados: ${verdict.masked.join(', ')} (save transaccional${verdict.masked.includes('CP-4') ? ', Decimal128' : ''})` : ''}`);
        continue;
      }
      if (isChildPageSabotage(sabotage) && childPageCases(model).length > 0) {
        const verdict = childPageSabotageVerdict(checks, sabotage, model);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // La búsqueda de 2.32: verde si caen EXACTAMENTE sus casos FS/SO (order-collation: FS-3 y FS-9 solo en MySQL).
      if (isSearchSabotage(sabotage) && searchCases(model).length > 0) {
        const verdict = searchSabotageVerdict(checks, sabotage, model, { engine });
        for (const check of checks.filter((entry) => !entry.ok && /^(FS|SO)-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      if (isHistorySabotage(sabotage) && historyCases(model).length > 0) {
        const verdict = historySabotageVerdict(checks, sabotage, model);
        for (const check of checks.filter((entry) => !entry.ok && /^HI-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // El del barrido de pagos (G11): verde si caen EXACTAMENTE sus casos PS (y ningún otro PS).
      if (PAYMENT_SWEEP_SABOTAGE_CASES[sabotage] && model.payments?.reconciliation?.sweep) {
        const failed = checks.filter((entry) => !entry.ok && /^PS-\d+:/.test(entry.name)).map((entry) => entry.name.split(':')[0]);
        const want = PAYMENT_SWEEP_SABOTAGE_CASES[sabotage];
        for (const check of checks.filter((entry) => !entry.ok && /^PS-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, [...new Set(failed)].sort().join() === [...want].sort().join(), `esperaba [${want.join(', ')}], cayeron [${[...new Set(failed)].join(', ')}]`);
        continue;
      }
      // Un sabotaje del plazo sobre una hija (G46): verde si caen EXACTAMENTE sus casos DLC.
      if (isChildTimerSabotage(sabotage) && childTimerSubject(model)) {
        const verdict = childTimerSabotageVerdict(checks, sabotage);
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      // Un sabotaje del cronómetro se juzga al revés: verde si caen EXACTAMENTE sus casos DL (y ningún otro).
      if (isTimerSabotage(sabotage) && usesDeadlines(model)) {
        const verdict = timerSabotageVerdict(checks, sabotage, 'relational');
        step(`${engine} · ${subject}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
        continue;
      }
      const failed = checks.filter((check) => !check.ok);
      for (const check of failed) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(
        `${engine} · ${subject} (${probe.root}): esquema, cota, ida y vuelta, versión, unicidad`,
        failed.length === 0,
        `${checks.length - failed.length}/${checks.length}${probe.unsampled.length > 0 ? `; sin muestra: ${probe.unsampled.join(', ')}` : ''}`
      );
      baselineBlock(model, engine, db, dir, subject);
      if (subject === STEP_SUBJECT) schemaStepBlock(model, files, engine, db, dir, subject);
    }
  } finally {
    if (!keep) run(runtime, ['rm', '-f', db.name]);
    else console.log(`(contenedor conservado: ${db.name}, puerto ${db.port})`);
  }
}

if (keep) {
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-nest-db-check-'));
  fs.cpSync(path.join(workspace, 'db-check'), kept, { recursive: true, filter: (source) => !source.includes('node_modules') });
  console.log(`Sujetos conservados en ${kept}`);
}
if (sabotage && sabotagesApplied === 0) {
  console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy (¿cambió el texto?).`);
  process.exit(2);
}
const failedSteps = results.filter((result) => !result.ok).length;
console.log(failedSteps === 0 ? `\ndb-check: ${results.length}/${results.length} en verde.` : `\ndb-check: ${failedSteps} paso(s) en rojo.`);
process.exit(failedSteps === 0 ? 0 : 1);
