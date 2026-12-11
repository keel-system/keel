#!/usr/bin/env node
// La persistencia DOCUMENTAL de keel-nest contra un MongoDB REAL (incremento 12): lo único que juzga si
// lo emitido sostiene lo que el diseño pidió. `ts-check` dice que compila; esto dice que el documento que
// escribe el adaptador es el del contrato (keel-core/gen/document.js, el mismo que escribe keel-spring)
// y que los índices, la transacción y la traducción de errores hacen lo que dicen.
//
// Sobre un MongoDB miembro de un replica set (en contenedor) y por sujeto (fixtures documentales):
//
//   conexión     la `DB_URL` de keel-spring vale tal cual: la opción que el driver de Node rechaza se quita;
//   índices      los vivos (listIndexes) contra keel-core/gen/document.js: nombre, claves en orden,
//                unicidad y filtro parcial; crearlos dos veces no falla;
//   documento    el documento CRUDO contra la forma neutral, campo a campo y a todo nivel (subdocumentos
//                e hijas anidadas): cada clave del contrato con su tipo BSON —uuid binario de subtipo 4,
//                decimal Decimal128 con su escala, fechas, Int64, el enum por su constante— y NINGUNA de
//                más (ni `_class` ni nada que el otro servidor no espere);
//   ida y vuelta el adaptador guarda un agregado entero y lo vuelve a leer igual;
//   versión      guardar dos veces la MISMA lectura: la segunda es un conflicto de concurrencia (409);
//   unicidad     la clave natural duplicada y el índice condicionado salen como el error del diseño;
//   carrera      dos transacciones que escriben el mismo documento: la segunda es un conflicto
//                TRANSITORIO (el que el mediator reintenta), no un 500;
//   auditoría    `created_at` no cambia al reescribir; `updated_at` sí;
//   página       list(pageable) con orden, desempate y total; deleteById borra el documento.
//
//   node packages/keel-nest/scripts/doc-check.js [--keep]
//   npm run doc-check --workspace packages/keel-nest
//
// Necesita podman o docker, y red la primera vez (npm instala el driver).

import fs from 'node:fs';
import { CONDITIONAL_WRITE_DESIGNS } from '../../keel-core/test/helpers/conditional-write-designs.js';
import { conditionalWriteBlock } from './lib/conditional-probes.js';
import { READ_SCOPE_SABOTAGE_SPECS, isReadScopeSabotage, readScopeBlock, readScopeCases, readScopeSabotageVerdict } from './lib/read-scope-probes.js';
import { READ_SCOPE_DESIGNS } from '../../keel-core/test/helpers/read-scope-designs.js';
import { DATA_LIFECYCLE_DESIGNS } from '../../keel-core/test/helpers/data-lifecycle-designs.js';
import { LIFECYCLE_SABOTAGE_SPECS, isLifecycleSabotage, lifecycleBlock, lifecycleCases, lifecycleSabotageVerdict } from './lib/lifecycle-probes.js';
import { HISTORY_DESIGNS } from '../../keel-core/test/helpers/history-designs.js';
import { BATCH_DESIGNS, BATCH_JOB_DESIGNS, BATCH_KEY_DESIGNS } from '../../keel-core/test/helpers/batch-designs.js';
import { BATCH_JOB_SABOTAGE_SPECS, isBatchJobSabotage, batchJobBlock, batchJobCases, batchJobSabotageVerdict } from './lib/batch-job-probes.js';
import { BATCH_KEY_SABOTAGE_SPECS, isBatchKeySabotage, batchKeyBlock, batchKeyCases, batchKeySabotageVerdict } from './lib/batch-key-probes.js';
import { BATCH_SABOTAGE_SPECS, isBatchSabotage, batchBlock, batchCases, batchProbePatch, batchSabotageVerdict } from './lib/batch-probes.js';
import { HISTORY_SABOTAGE_SPECS, isHistorySabotage, historyBlock, historyCases, historyPreamble, historySabotageVerdict } from './lib/history-probes.js';
import { partialFilterObject } from '../src/scaffold/data-lifecycle.js';
import { listsUnscoped } from '@keel-system/keel-core/gen/features';
import os from 'node:os';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { documentShape, documentValueObjects, valueObjectShape, documentIndexes, partialDocumentIndexSpecs } from '@keel-system/keel-core/gen/document';
import { foldedShadow } from '@keel-system/keel-core/gen/relational';
import { planService } from '../src/scaffold/index.js';
import { DB_NAME, run, resolveRuntime, startMongo, stopDatabase } from './lib/database-container.js';
import { sampleEntity, PROBE_HELPERS } from './lib/samples.js';
import { ENTITY_CHECK_DESIGNS } from '../../keel-core/test/helpers/entity-check-designs.js';
import { INVARIANT_SABOTAGE_SPECS, isInvariantSabotage, invariantBlock, invariantCases, invariantSabotageVerdict } from './lib/invariant-probes.js';
import { finderBlock } from './lib/finder-probes.js';
import { rankBlock, inverseBlock } from './lib/rank-inverse-probes.js';
import { FINDER_DESIGNS, SEARCH_DESIGNS } from '../../keel-core/test/helpers/finder-designs.js';
import { OPTIONAL_VO_DESIGNS } from '../../keel-core/test/helpers/optional-vo-designs.js';
import { CHILD_DEADLINE_DESIGNS } from '../../keel-core/test/helpers/child-deadline-designs.js';
import { CHILD_TIMER_SABOTAGES, childTimerBlock, childTimerProbePatch, childTimerSabotageVerdict, childTimerSubject, isChildTimerSabotage } from './lib/timer-probes.js';
import { SEARCH_SABOTAGE_SPECS, isSearchSabotage, searchBlock, searchCases, searchSabotageVerdict } from './lib/search-probes.js';
import { CHILD_PAGE_SABOTAGE_SPECS, childPageBlock, childPageCases, childPageSabotageVerdict, isChildPageSabotage } from './lib/child-page-probes.js';
import { CHILD_PAGE_DESIGNS } from '../../keel-core/test/helpers/child-page-designs.js';
import { adapterArgs, storeBlocks, storePreamble } from './lib/document-store-probes.js';
import { PURGE_TIMER_SABOTAGES, TIMER_SABOTAGES, isPurgeTimerSabotage, isTimerSabotage, purgeTimerBlock, purgeTimerSabotageVerdict, timerBlock, timerPreamble, timerProbePatch, timerSabotage, timerSabotageVerdict } from './lib/timer-probes.js';
import { timerPurges, timerSchedules } from '@keel-system/keel-core/gen/timer-plan';
import { DRAIN_SABOTAGES, drainSabotageVerdict, isDrainSabotage } from './lib/timer-probes.js';
import { RELAY_WAKE_SABOTAGES, isRelayWakeSabotage, relayWakeSabotageVerdict } from './lib/relay-wake-probes.js';
import { modelDeadlines, usesDeadlines } from '@keel-system/keel-core/gen/deadlines';
import { makeWorkspace, mountDesign, runCommand, FIXTURES_DIR, NEST_READY_DESIGN } from '../test/helpers/workspace.js';
import { AMQPLIB_VERSION, AWS_SDK_VERSION, FASTIFY_MULTIPART_VERSION, JOSE_VERSION, MONGODB_VERSION, NODEMAILER_VERSION, HANDLEBARS_VERSION, REDIS_CLIENT_VERSION } from '../src/lib/assets.js';
import { build } from '../src/commands/build.js';
import { classPath, DIRS } from '../src/scaffold/render.js';
import { repositoryRoots, adapterPath, adapterClass, naturalKeyFinder, occupantFinders, credentialFinders } from '../src/scaffold/repositories.js';
import { guardClaimsFor } from '../src/scaffold/claim.js';
import { PAYMENT_DOCUMENT_DESIGNS } from '../../keel-core/test/helpers/payment-designs.js';
import { PAYMENT_SWEEP_DOCUMENT_SABOTAGES, PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES, documentPaymentSweepBlock } from './lib/payment-sweep-probes.js';

const keep = process.argv.includes('--keep');
// --subject=<etiqueta>[,<etiqueta>…]: solo esos de SUBJECTS (para iterar; la red completa es sin él).
const onlySubject = process.argv.find((arg) => arg.startsWith('--subject='))?.split('=')[1] ?? null;
// --sabotage=<id> rompe lo emitido EN MEMORIA, antes de escribirlo, conservando la forma: la red tiene que salir en rojo
// en las comprobaciones de esa regla. [sufijo del archivo, texto o expresión, sustituto].
const SABOTAGES = {
  // La escritura condicional (api.concurrency): con --subject=catalog-conditional-mongo, cada uno cae en su caso CW.
  'cw-ignore-expected': ['product-repository-impl.ts', 'expectedVersions.includes(Number(version))', 'expectedVersions.length >= 0'],
  'cw-stale-version': ['product-repository-impl.ts', '      return toDomainProduct({ _id: id, ...fields });', '      return expected == null ? toDomainProduct({ _id: id, ...fields }) : entity;'],
  // El borrado condicional borra aunque la valla de la versión no case (G116): cae CW-13.
  'cw-delete-unversioned': ['product-repository-impl.ts', 'if (!fenced?.matchedCount) {', 'if (fenced === undefined) {'],
  // La fila que otra petición ya borró sale como el conflicto y no como false (G127): cae CW-14.
  'cw-delete-gone-conflict': ['product-repository-impl.ts', 'if (!present) return false;', 'if (present === undefined) return false;'],
  'cw-collapse-409': ['persistence-errors.ts', "{ code: 'CONCURRENT_MODIFICATION', httpStatus: 409, details: [] }", "{ code: 'PRECONDITION_FAILED', httpStatus: 412, details: [] }"],
  // Una página fuera de rango lleva los totales reales, y no la forma de la página vacía del contrato.
  'empty-page': ['repository/page.ts', /^ {2}if \(items\.length === 0\) return .*\n/m, ''],
  // El save que abre su transacción devuelve el error CRUDO del driver (corrida payment-nest): caen los casos que guardan
  // fuera de transacción y esperan el error del diseño (la clave natural, la versión, el índice condicionado, la plegada).
  'raw-own-tx': ['-repository-impl.ts', /\}, \{ translate: asContractError \}\);/g, '});'],
  // Los finders (DSL 2.22): el texto buscado como patrón y no como literal, y el where que no filtra.
  'finder-literal': ['job-repository-impl.ts', String.raw`return value.replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&');`, 'return value;'],
  'finder-where': ['job-repository-impl.ts', /^ {4}conditions\.push\(\{ '[^']+': toEnumName\(.*\) \}\);\n/gm, ''],
  // El orden por un enum (shop-api-mongo): la sombra de rango mapeada a la clave del nombre, que es ordenar alfabéticamente.
  'rank-sort': ['-repository-impl.ts', /\['(\w+)Rank', '(\w+)_rank'\]/g, "['$1Rank', '$2']"],
  // La lectura por la FK inversa (shop-api-mongo) se deja una de las filas de su dueño.
  'inverse-finder': ['-repository-impl.ts', /(const found = await this\.collection\.find\(\{ \w+_id: \w+\(\w+Id\) \}, \{ session: this\.session \}\)\.toArray\(\);\n\s+return found)\.map/g, '$1.slice(1).map'],
  // El cronómetro y los plazos (DSL 2.26): con --subject=verification-codes-mongo, cada uno cae en exactamente sus casos DL.
  ...Object.fromEntries(
    Object.keys(TIMER_SABOTAGES)
      .filter((id) => timerSabotage(id, 'document'))
      .map((id) => [id, timerSabotage(id, 'document')])
  ),
  // El plazo sobre una hija (G46): con --subject=inbox-child-deadline-mongo, cada uno cae en exactamente su caso DLC.
  ...Object.fromEntries(Object.entries(CHILD_TIMER_SABOTAGES).map(([id, spec]) => [id, spec.document])),
  // Las purgas en modo clúster (DSL 2.26, inc. 7): con --subject=notification-mailer-mongo, caen R1 y RC-1 del bloque.
  ...Object.fromEntries(Object.entries(PURGE_TIMER_SABOTAGES).map(([id, { spec }]) => [id, spec])),
  // El reclamo cambia el estado sin subir la versión: con --subject=notification-mailer-mongo o job-dispatch-mongo, cae GV-1.
  'claim-no-version': ['-repository-impl.ts', /, \$inc: \{ lock_version: 1 \}/g, ''],
  // El drenaje del schedule (DSL 2.26, inc. 8): con --subject=job-dispatch-mongo, caen DR-1 o DR-3 del bloque del reclamo.
  ...Object.fromEntries(Object.entries(DRAIN_SABOTAGES).map(([id, { spec }]) => [id, spec])),
  // El relay por réplica (DSL 2.26, inc. 9): con --subject=notification-mailer-mongo, caen RW-1 o RW-3 del bloque del outbox.
  ...Object.fromEntries(Object.entries(RELAY_WAKE_SABOTAGES).map(([id, { spec }]) => [id, spec])),
  // La lectura acotada (DSL 2.27): con --subject=vault-scoped-mongo o conduit-scoped, cada uno cae en exactamente sus casos RS.
  ...Object.fromEntries(Object.entries(READ_SCOPE_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // El ciclo de vida del dato (DSL 2.28): con --subject=cards-logical-mongo o codes-anonymize-mongo, cada uno cae en
  // exactamente sus casos LC/RT/PD.
  ...Object.fromEntries(Object.entries(LIFECYCLE_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // El historial de cambios (DSL 2.29): con --subject=cards-history-mongo o vault-history-scoped-mongo, cada uno cae en
  // exactamente sus casos HI.
  ...Object.fromEntries(Object.entries(HISTORY_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // Los lotes (DSL 2.30): con un sujeto catalog-batch*, cada uno cae en exactamente sus casos BA.
  ...Object.fromEntries(Object.entries(BATCH_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // Los lotes asíncronos (DSL 2.30, fase B): con --subject=catalog-batch-async-mongo, cada uno cae en exactamente sus casos BJ.
  ...Object.fromEntries(Object.entries(BATCH_JOB_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // Los lotes síncronos con clave (DSL 2.30, D15): con --subject=catalog-batch-keyed-mongo, cada uno cae en exactamente sus
  // casos BK.
  ...Object.fromEntries(Object.entries(BATCH_KEY_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // La guarda del agregado (DSL 2.31): con --subject=catalog-invariants-mongo, cada uno cae en exactamente sus casos IC/CP.
  ...Object.fromEntries(Object.entries(INVARIANT_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // La búsqueda de 2.32: con --subject=catalog-search-mongo, cada uno cae en exactamente sus casos FS/SO.
  ...Object.fromEntries(Object.entries(SEARCH_SABOTAGE_SPECS).filter(([, specs]) => specs.document).map(([id, specs]) => [id, specs.document])),
  ...Object.fromEntries(Object.entries(CHILD_PAGE_SABOTAGE_SPECS).map(([id, specs]) => [id, specs.document])),
  // El reclamo del barrido de pagos (G11): con --subject=payment-checkout-mongo, cada uno cae en exactamente sus casos PS.
  ...PAYMENT_SWEEP_DOCUMENT_SABOTAGES
};
const sabotage = process.argv.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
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
// Los sujetos y lo que cubre cada uno: hijas anidadas en dos niveles, un value object dentro de otro,
// fechas sin hora y listas de escalares (inspection-reports, sin su mensajería, que es del 12c); el
// reloj y la clave natural del barrido (job-dispatch-mongo); value objects en listas, sombras plegadas,
// índices condicionados y la auditoría de política (notification-mailer-mongo).
const SUBJECTS = [
  { name: 'inspection-reports', withoutLayers: [] },
  { name: 'job-dispatch-mongo', withoutLayers: [] },
  // El cronómetro y los plazos (DSL 2.26): DL-1 a DL-10 y R1 sobre documentos.
  { name: 'verification-codes-mongo', withoutLayers: [] },
  // Con su capa mail (incremento 12e): la guarda del envío sobre el documento.
  { name: 'notification-mailer-mongo', withoutLayers: [] },
  // El reclamo de la reconciliación sobre documentos: la única fixture documental que lo declara.
  // Sin la autoría de política (created_by/updated_by), que keel-nest rechaza en su frontera: como las capas
  // que quedan fuera, se quita en vez de medir un hueco declarado.
  { name: 'asset-vault', withoutLayers: [], withoutAuthorship: true },
  // La sombra PLEGADA sobre documentos (incremento 16): ninguna fixture documental declara `compare`, así que se
  // deriva de job-dispatch-mongo con la clave natural plegada. Es la celda folded-text/document de la matriz.
  {
    name: 'job-dispatch-mongo',
    label: 'job-dispatch-mongo-compare',
    withoutLayers: [],
    mutate(layers) {
      layers.domain.entities.Job.fields.reference.compare = 'ignore-case-accents';
    }
  },
  // La silueta de un legacy sobre documentos: ids `long`, el orden por un enum (la sombra de rango) y la lectura por la
  // FK inversa. Ninguna fixture documental la tiene; se deriva de shop-api cambiando solo el modelo (la misma derivada
  // que el doc-check de keel-dotnet).
  {
    name: 'shop-api',
    label: 'shop-api-mongo',
    withoutLayers: [],
    mutate(layers) {
      layers.persistence.default.model = 'document';
    }
  },
  // Los finders de las búsquedas sobre documentos (DSL 2.22): la lista y la página con enum, rango exclusivo y texto
  // por patrón, plegado y sin plegar. El MISMO diseño que mide keel-dotnet (keel-core/test/helpers/finder-designs.js).
  // La escritura condicional sobre documentos (api.concurrency, CW-1 a CW-5): el MISMO diseño que mide keel-dotnet.
  ...CONDITIONAL_WRITE_DESIGNS.filter((design) => design.name === 'catalog-conditional-mongo').map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // La lectura acotada sobre documentos (DSL 2.27, RS-1 a RS-8): los MISMOS diseños que mide keel-spring. El de vault, sin
  // la autoría de política, como el sujeto asset-vault de arriba.
  ...READ_SCOPE_DESIGNS.filter((design) => ['vault-scoped-mongo', 'conduit-scoped'].includes(design.name)).map((design) => ({
    name: design.from,
    label: design.name,
    withoutLayers: [],
    withoutAuthorship: design.from === 'asset-vault',
    mutate: design.mutate
  })),
  ...FINDER_DESIGNS.filter((design) => design.name === 'jobs-mongo-finder').map((design) => ({
    name: design.from,
    label: design.name,
    withoutLayers: [],
    mutate: design.mutate
  })),
  // El ciclo de vida del dato sobre documentos (DSL 2.28, LC-*, RT-* y PD-2): los MISMOS diseños que mide keel-spring.
  ...DATA_LIFECYCLE_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({
    name: design.from,
    label: design.name,
    withoutLayers: [],
    mutate: design.mutate
  })),
  // El historial de cambios sobre documentos (DSL 2.29, HI-1 a HI-10): los MISMOS diseños que mide keel-spring. El de
  // vault, sin la autoría de política, como el sujeto asset-vault de arriba.
  // Los lotes sobre documentos (DSL 2.30, BA-1 a BA-5 y BA-7): el MISMO diseño que mide keel-spring.
  ...BATCH_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // Los lotes asíncronos sobre documentos (DSL 2.30, BJ-1 a BJ-9): el MISMO diseño que mide keel-spring.
  ...BATCH_JOB_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // Los lotes síncronos con clave sobre documentos (DSL 2.30, D15, BK-1 a BK-4): el MISMO diseño que mide keel-spring.
  ...BATCH_KEY_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // La guarda del agregado sobre documentos (DSL 2.31, IC-1 a IC-11 y CP-1 a CP-5): el MISMO diseño que mide keel-spring.
  ...ENTITY_CHECK_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // Un value object con campos opcionales: el MISMO diseño que miden keel-dotnet y keel-go.
  ...OPTIONAL_VO_DESIGNS.filter((design) => design.name.includes('-mongo-')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // El plazo sobre una hija (G46).
  ...CHILD_DEADLINE_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // La búsqueda de 2.32 sobre documentos (FS-* y SO-*): el MISMO diseño que mide keel-spring.
  ...SEARCH_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  // La página de las hijas de una raíz (G60, CL-1 a CL-4).
  ...CHILD_PAGE_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate })),
  ...HISTORY_DESIGNS.filter((design) => design.name.endsWith('-mongo')).map((design) => ({
    name: design.from,
    label: design.name,
    withoutLayers: [],
    withoutAuthorship: design.from === 'asset-vault',
    mutate: design.mutate
  })),
  // Los pagos sobre documentos (G11): el reclamo del barrido de pagos, PS-1 a PS-7. El MISMO diseño que mide keel-spring.
  ...PAYMENT_DOCUMENT_DESIGNS.map((design) => ({ name: design.from, label: design.name, withoutLayers: [], mutate: design.mutate }))
];
const results = [];

function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

const distOf = (file) => `./${file.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js')}`;

/** La forma esperada de cada documento y subdocumento, como datos que viajan a la sonda. */
function expectedShapes(model) {
  const entities = {};
  for (const entity of model.entities.filter((candidate) => candidate.persisted)) {
    entities[entity.name] = documentShape(model, entity).map((entry) => ({
      name: entry.name,
      kind: entry.kind,
      storage: entry.storage ?? null,
      valueObject: entry.valueObject ?? entry.element?.valueObject ?? null,
      entity: entry.entity ?? entry.element?.entity ?? null,
      elementStorage: entry.element?.storage ?? null,
      required: Boolean(entry.field?.required || entry.field?.isId || entry.kind === 'id' || entry.kind === 'version' || entry.kind === 'audit'),
      enumType: entry.field?.kind === 'enum' ? entry.field.namedType : null
    }));
  }
  const valueObjects = {};
  for (const vo of documentValueObjects(model)) {
    valueObjects[vo.name] = valueObjectShape(vo).map((entry) => ({
      name: entry.name,
      kind: entry.kind,
      storage: entry.storage ?? null,
      valueObject: entry.valueObject ?? null,
      required: Boolean(entry.field?.required),
      enumType: entry.field?.kind === 'enum' ? entry.field.namedType : null
    }));
  }
  return { entities, valueObjects };
}

function probeScript(model, db) {
  const roots = repositoryRoots(model);
  const ctx = { imports: new Set(), unsampled: [], nestedValueObjects: true };
  const blocks = roots.map((root, index) => rootBlock(model, root, index, ctx));
  const raceRoot = roots.find((root) => root.usesOptimisticLocking) ?? roots[0];
  const race = raceBlock(model, raceRoot, ctx);
  // Los almacenes del generador (incremento 12c): antes de listar los imports, que sus muestras añaden.
  const stores = storeBlocks(model, ctx);
  // El cronómetro (DSL 2.26), también antes de los imports.
  const deadlineEntity = modelDeadlines(model)[0]?.entity;
  const timerCode = deadlineEntity ? timerBlock(model, ctx, { adapterArgs: adapterArgs(model, deadlineEntity), replicaTx: 'new TransactionContext(client, settings)' }) : '';
  // El plazo sobre una hija (G46): el adaptador es el de su RAÍZ.
  const childTimer = childTimerSubject(model);
  const childTimerCode = childTimer ? childTimerBlock(model, ctx, { adapterArgs: adapterArgs(model, childTimer.owner.root) }) : '';
  // El ciclo de vida del dato (DSL 2.28), también antes de los imports.
  const lifecycleCode = lifecycleBlock(model, ctx, { document: true, engine: 'mongodb', sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  // El historial de cambios (DSL 2.29), también antes de los imports: el almacén lo reciben los adaptadores.
  const historyLine = historyPreamble(model, ctx);
  const historyCode = historyBlock(model, ctx, { document: true, engine: 'mongodb', sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  // Los lotes (DSL 2.30), también antes de los imports.
  const batchCode = batchBlock(model, ctx, { document: true, engine: 'mongodb', adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  const batchJobCode = batchJobBlock(model, ctx, { document: true, engine: 'mongodb', adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  const batchKeyCode = batchKeyBlock(model, ctx, { document: true, engine: 'mongodb', adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  // La guarda del agregado (DSL 2.31), también antes de los imports.
  const invariantRoot = model.entities.find((entity) => entity.name === 'Product');
  const invariantCode = invariantBlock(model, ctx, {
    sampleEntity,
    adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})`,
    rawOf: (id) => `await database.collection(${JSON.stringify(invariantRoot?.collectionName)}).findOne({ _id: new UUID(${id}).toBinary() })`,
    keys: invariantRoot ? Object.fromEntries(documentShape(model, invariantRoot).filter((entry) => entry.field?.computedSpec).map((entry) => [entry.member, entry.name])) : {}
  });
  // El reclamo del barrido de pagos (G11), también antes de los imports.
  const paymentSweepCode = documentPaymentSweepBlock(model, ctx);
  // La búsqueda de 2.32, también antes de los imports.
  const searchCode = searchBlock(model, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  const childPageCode = childPageBlock(model, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` });
  const shapes = expectedShapes(model);
  const enums = new Set([
    ...Object.values(shapes.entities).flat(),
    ...Object.values(shapes.valueObjects).flat()
  ].map((entry) => entry.enumType).filter(Boolean));
  for (const name of enums) ctx.imports.add(`${name}|${classPath(DIRS.enums, name)}`);
  const imports = [...ctx.imports].map((entry) => {
    const [symbol, file] = entry.split('|');
    return `import { ${symbol} } from '${distOf(file)}';`;
  });
  const adapters = roots.map((root) => `import { ${adapterClass(root)} } from '${distOf(adapterPath(root))}';`);
  const indexes = documentIndexes(model, []).map(({ collection, specs }) => ({
    collection,
    // El filtro parcial que se espera: la condición del diseño y, con borrado lógico (DSL 2.28), la vida.
    specs: specs.map((spec) => ({ name: spec.name, paths: spec.paths, unique: spec.unique, partialFilter: partialFilterObject(spec) ?? null }))
  }));
  return {
    root: roots.map((root) => root.name).join(', '),
    unsampled: [...new Set(ctx.unsampled)],
    script: `import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Binary, Decimal128, MongoClient, UUID } from 'mongodb';
import { databaseSettings } from './dist/infrastructure/persistence/mongo-settings.js';
import { ensureDocumentIndexes } from './dist/infrastructure/persistence/document-indexes.js';
import { TransactionContext } from './dist/infrastructure/persistence/transaction-context.js';
import { translatePersistenceError, OptimisticLockConflict, isTransientWriteConflict } from './dist/infrastructure/persistence/persistence-errors.js';
import { DomainException } from './dist/domain/errors/domain-exception.js';
// El save de una raíz que ABRE su transacción lanza ya el error del diseño (\`translate: asContractError\` en su save, corrida payment-nest): lo que
// miden los casos que guardan fuera de transacción es el error que recibe un handler despachado sin ella.
const designError = (error) => (error instanceof DomainException ? error : null);
${adapters.join('\n')}
${imports.join('\n')}

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: String(detail) });
const UNORDERED = new Set([]);
const ENUMS = { ${[...enums].join(', ')} };
const SHAPES = ${JSON.stringify(shapes)};
const INDEXES = ${JSON.stringify(indexes)};

// ── Conexión: la URI de keel-spring tal cual.
const settings = databaseSettings({ get: (key) => ({ 'database.url': ${JSON.stringify(db.url)} })[key] });
check('la URI de keel-spring vale: se quita uuidRepresentation y se lee la base', !/uuidRepresentation/i.test(settings.url) && settings.database === '${DB_NAME}', settings.url);
const client = await new MongoClient(settings.url, { useBigInt64: true }).connect();
const database = client.db(settings.database);
await database.dropDatabase();
await ensureDocumentIndexes(database);
const tx = new TransactionContext(client, settings);
${historyLine}
${storePreamble(model)}
${timerPreamble(model)}

// ── Índices: los vivos contra los del contrato.
try {
  await ensureDocumentIndexes(database);
  check('crear los índices otra vez no falla (idempotente)', true);
} catch (error) {
  check('crear los índices otra vez no falla (idempotente)', false, error?.message);
}
for (const { collection, specs } of INDEXES) {
  const live = await database.collection(collection).listIndexes().toArray();
  const byName = new Map(live.map((index) => [index.name, index]));
  for (const spec of specs) {
    const got = byName.get(spec.name);
    if (!got) { check(\`\${collection}: índice \${spec.name}\`, false, [...byName.keys()].join(', ')); continue; }
    const problems = [];
    if (JSON.stringify(Object.keys(got.key)) !== JSON.stringify(spec.paths)) problems.push(\`claves \${JSON.stringify(got.key)}\`);
    if (Object.values(got.key).some((direction) => Number(direction) !== 1)) problems.push('dirección');
    if (Boolean(got.unique) !== spec.unique) problems.push(\`unique \${got.unique}\`);
    const filter = spec.partialFilter ?? undefined;
    if (JSON.stringify(got.partialFilterExpression) !== JSON.stringify(filter)) problems.push(\`filtro \${JSON.stringify(got.partialFilterExpression)}\`);
    check(\`\${collection}: índice \${spec.name} es el del contrato\`, problems.length === 0, problems.join(', '));
  }
}

${invariantCode
  // El sujeto de la guarda (DSL 2.31) solo mide sus vectores: la muestra de los demás bloques no cumple sus checks a
  // propósito (los vectores parten de ella), y lo demás de catalog-extended lo mide db-check.
  ? invariantCode
  : searchCode
    // El sujeto de la búsqueda (DSL 2.32) solo mide sus casos: FS-9 cuenta los documentos de la colección.
    ? searchCode
    : [blocks.join('\n'), race, stores, timerCode, childTimerCode, lifecycleCode, historyCode, batchCode, batchJobCode, batchKeyCode, paymentSweepCode, purgeTimerBlock(model), childPageCode].join('\n')}

await client.close();
console.log('@@RESULTS@@' + JSON.stringify(results));

/**
 * El documento crudo contra la forma del contrato, a todo nivel: cada clave con su tipo BSON y ninguna
 * de más. Devuelve las discrepancias.
 */
function shapeProblems(document, shape, at) {
  const problems = [];
  if (document == null || typeof document !== 'object') return [\`\${at}: no es un documento\`];
  const expected = new Set(shape.map((entry) => entry.name));
  for (const key of Object.keys(document)) if (!expected.has(key)) problems.push(\`\${at}.\${key}: clave que el contrato no tiene\`);
  for (const entry of shape) {
    const value = document[entry.name];
    const where = \`\${at}.\${entry.name}\`;
    if (!(entry.name in document)) { problems.push(\`\${where}: falta\`); continue; }
    if (value == null) { if (entry.required) problems.push(\`\${where}: null en un campo obligatorio\`); continue; }
    if (entry.kind === 'subdocument' && entry.valueObject) problems.push(...shapeProblems(value, SHAPES.valueObjects[entry.valueObject], where));
    else if (entry.kind === 'subdocument' && entry.entity) problems.push(...shapeProblems(value, SHAPES.entities[entry.entity], where));
    else if (entry.kind === 'array') {
      if (!Array.isArray(value)) { problems.push(\`\${where}: no es un array\`); continue; }
      value.forEach((element, i) => {
        if (entry.valueObject) problems.push(...shapeProblems(element, SHAPES.valueObjects[entry.valueObject], \`\${where}[\${i}]\`));
        else if (entry.entity) problems.push(...shapeProblems(element, SHAPES.entities[entry.entity], \`\${where}[\${i}]\`));
        else problems.push(...typeProblems(element, entry.elementStorage, null, \`\${where}[\${i}]\`));
      });
    } else problems.push(...typeProblems(value, entry.storage, entry.enumType, where));
  }
  return problems;
}

function typeProblems(value, storage, enumType, where) {
  const ok = {
    uuid: () => value instanceof Binary && value.sub_type === 4,
    decimal128: () => value instanceof Decimal128,
    date: () => value instanceof Date,
    long: () => typeof value === 'bigint',
    int: () => typeof value === 'number' && Number.isInteger(value),
    bool: () => typeof value === 'boolean',
    string: () => typeof value === 'string'
  }[storage];
  if (ok && !ok()) return [\`\${where}: \${value?.constructor?.name ?? typeof value} en vez de \${storage}\`];
  if (enumType && !(value in ENUMS[enumType])) return [\`\${where}: '\${value}' no es una constante de \${enumType}\`];
  return [];
}

${PROBE_HELPERS}
`
  };
}

/** La propiedad del dominio de un campo del diseño: una relación a otro agregado es `<relación>Id`. */
function memberOf(entity, field) {
  const relation = (entity.relations ?? []).find((candidate) => candidate.name === field && !candidate.internal);
  return relation ? `${field}Id` : field;
}

/** Lo que se comprueba de una raíz. */
function rootBlock(model, root, index, ctx) {
  const name = root.name;
  // El id por su nombre: un legacy no lo llama `id` (shop-api: `cartId`, long).
  const idName = root.idField?.name ?? 'id';
  const first = sampleEntity(model, root, ctx, `${index}a`);
  const second = sampleEntity(model, root, ctx, `${index}b`);
  const finder = naturalKeyFinder(model, root);
  // list(pageable) solo existe si la raíz tiene un listado sin acotar (DSL 2.27): el acotado va por su finder.
  const paginated = listsUnscoped(model, root);
  const policyAudit = model.audit?.timestamps === 'all';
  const partial = partialDocumentIndexSpecs(model).find((spec) => spec.entity === root.name && !spec.when.field.includes('.'));
  const occupant = partial ? occupantFinders(model, root).find((candidate) => candidate.state === partial.when.equals) : null;
  const otherState = partial?.whenField?.kind === 'enum'
    ? model.enums.find((candidate) => candidate.name === partial.whenField.namedType)?.values.find((value) => value.literal !== partial.when.equals)?.literal
    : null;
  return `
// ═══ ${name} ═══
try {
  const repository = new ${adapterClass(root)}(${adapterArgs(model, root)});
  const collection = database.collection('${root.collectionName}');
  const original = ${first};
  await repository.save(original);
  const loaded = await repository.findById(original.${idName});
  check('${name}: findById devuelve lo que se guardó', loaded != null);
  const diff = differences(snapshot(original), snapshot(loaded));
  check('${name}: ida y vuelta sin perder nada (escala, uuid, fechas, enums, orden)', diff.length === 0, diff.slice(0, 6).join(' | '));
  const raw = await collection.findOne({});
  const problems = shapeProblems(raw, SHAPES.entities['${name}'], '${root.collectionName}');
  check('${name}: el documento crudo es el del contrato (claves, tipos BSON, nada de más)', problems.length === 0, problems.slice(0, 8).join(' | '));
${policyAudit ? `  const born = raw?.created_at;
  await new Promise((resolve) => setTimeout(resolve, 15));
  await repository.save(loaded);
  const rewritten = await collection.findOne({ _id: raw._id });
  check('${name}: reescribir conserva created_at y mueve updated_at', born instanceof Date && rewritten?.created_at?.getTime() === born.getTime() && rewritten?.updated_at > raw.updated_at, JSON.stringify({ born, now: rewritten?.created_at }));
  const current = await repository.findById(original.${idName});` : '  const current = loaded;'}
${root.usesOptimisticLocking ? `  check('${name}: nace con la versión 0', loaded?.lockVersion === 0, loaded?.lockVersion);
  await repository.save(current);
  try {
    await repository.save(current);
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
${partial && occupant && otherState ? `  // El índice condicionado (${partial.name}): la misma clave convive fuera del estado, no dentro.
  {
    const keyed = (sample, state) => new ${name}({ ...stateOf(sample), ${partial.fields.map((field) => `${memberOf(root, field)}: original.${memberOf(root, field)}`).join(', ')}, ${partial.when.field}: state });
    const a = keyed(${sampleEntity(model, root, ctx, `${index}p1`)}, ${JSON.stringify(partial.when.equals)});
    const b = keyed(${sampleEntity(model, root, ctx, `${index}p2`)}, ${JSON.stringify(otherState)});
    const c = keyed(${sampleEntity(model, root, ctx, `${index}p3`)}, ${JSON.stringify(partial.when.equals)});
    // Colección vacía: el original podría ocupar ya el índice con esa misma clave.
    await collection.deleteMany({});
    await repository.save(a);
    let bOk = true;
    try { await repository.save(b); } catch (error) { bOk = false; check('${name}: fuera del estado ${partial.when.equals} la clave se repite', false, error?.message); }
    if (bOk) check('${name}: fuera del estado ${partial.when.equals} la clave se repite', true);
    try {
      await repository.save(c);
      check('${name}: dentro del estado ${partial.when.equals} la clave repetida la rechaza ${partial.name}', false, 'se guardó');
    } catch (error) {
      const translated = designError(error);
      check('${name}: dentro del estado ${partial.when.equals} la clave repetida sale como el error del diseño', translated?.httpStatus === 409, translated?.code ?? error?.message);
    }
    const occupying = await repository.${occupant.name}(${occupant.params.map((param) => (param.name === partial.when.field ? JSON.stringify(partial.when.equals) : `a.${param.name}`)).join(', ')});
    check('${name}: el finder del índice condicionado encuentra al que lo ocupa', occupying?.${idName} === a.${idName}, occupying?.${idName});
  }` : ''}
${paginated ? `  const page = await repository.list({ page: 0, size: 5, sort: [{ property: '${idName}', direction: 'desc' }] });
  check('${name}: list devuelve la página con su total y en el orden pedido', page.totalElements >= 1 && page.items.length >= 1 && page.items.every((item, i, all) => i === 0 || (typeof item.${idName} === 'string' ? String(all[i - 1].${idName}) >= String(item.${idName}) : all[i - 1].${idName} >= item.${idName})), JSON.stringify({ total: page.totalElements, n: page.items.length }));
  const beyond = await repository.list({ page: 99999, size: 5, sort: [] });
  check('${name}: una página fuera de rango es la página vacía del contrato', beyond.items.length === 0 && beyond.totalElements === 0 && beyond.totalPages === 0 && beyond.page === 99999 && beyond.size === 5, JSON.stringify(beyond));
  try {
    await repository.list({ page: 0, size: 5, sort: [{ property: 'noExiste', direction: 'asc' }] });
    check('${name}: ordenar por una propiedad que no existe es un error', false, 'ordenó');
  } catch {
    check('${name}: ordenar por una propiedad que no existe es un error', true);
  }` : ''}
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
${foldedBlock(model, root, index, ctx, finder)}
${finderBlock(model, root, index, ctx, { sampleEntity })}
${readScopeBlock(model, root, index, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` })}
${rankBlock(model, root, index, ctx, { paginated, sampleEntity })}
${inverseBlock(model, root, index, ctx, { sampleEntity, adapterOf: (owner) => `new ${adapterClass(owner)}(${adapterArgs(model, owner)})` })}
${credentialFinders(model, root).map((credential) => `  // La credencial que NO es la primera de la lista: resolver por la clave natural no la encontraría.
  check('${name}: ${credential.name} resuelve por una credencial que no es la primera', (await repository.${credential.name}(original.${credential.field.name}[original.${credential.field.name}.length - 1]))?.${idName} === original.${idName});
  check('${name}: ${credential.name} con una credencial ajena devuelve null', (await repository.${credential.name}('nadie-' + randomUUID())) == null);`).join('\n')}
  await repository.deleteById(original.${idName});
  ${root.deletion === 'logical'
    ? `// Con borrado lógico (DSL 2.28) el documento se QUEDA, marcado: lo que mide la vida es el bloque LC.
  check('${name}: deleteById marca el documento (borrado lógico)', (await repository.findById(original.${idName})) == null && (await collection.findOne({ _id: raw._id }))?.deletedAt != null);`
    : `check('${name}: deleteById borra el documento', (await repository.findById(original.${idName})) == null && (await collection.countDocuments({ _id: raw._id })) === 0);`}
} catch (error) {
  // Un fallo inesperado es una comprobación roja con su causa, no una sonda muerta sin resumen.
  check('${name}: la sonda recorre la raíz sin un error inesperado', false, String(error?.stack ?? error).slice(0, 400));
}`;
}

/**
 * El PLEGADO de un campo con `compare` dentro de la clave natural, sobre documentos: el documento guarda en su
 * sombra el valor plegado por TextFold —el mismo que estampa keel-spring—, el índice único va sobre la sombra, y el
 * mismo valor en MAYÚSCULAS y sin acentos es la MISMA clave. Si el adaptador no plegara, los dos convivirían.
 */
function foldedBlock(model, root, index, ctx, finder) {
  if (!finder) return '';
  const folded = finder.params.map((param) => root.fields.find((field) => field.name === param.name && field.fold)).filter(Boolean);
  return folded
    .map((field) => {
      const { column, accents } = foldedShadow(field);
      const others = finder.params.filter((param) => param.name !== field.name).map((param) => `${param.name}: original.${param.name}`);
      const keyed = (seed, value) => `new ${root.name}({ ...stateOf(${sampleEntity(model, root, ctx, `${index}${seed}`)}), ${[...others, `${field.name}: ${value}`].join(', ')} })`;
      return `  {
    const suffix = randomUUID().slice(0, 8);
    const named = ${keyed('f1', "'Ñandú Ref ' + suffix")};
    await repository.save(named);
    const raw = await collection.findOne({ _id: new UUID(named.id).toBinary() });
    check('${root.name}.${field.name}: el documento guarda en ${column} el valor plegado por TextFold', raw?.['${column}'] === ${accents ? "'nandu ref '" : "'ñandú ref '"} + suffix, raw?.['${column}']);
    const shouted = ${keyed('f2', accents ? "'NANDU REF ' + suffix.toUpperCase()" : "'ÑANDÚ REF ' + suffix.toUpperCase()")};
    const rejected = await repository.save(shouted).then(() => null, (error) => error);
    check('${root.name}.${field.name}: en mayúsculas${accents ? ' y sin acentos' : ''} es la MISMA clave (compare)', designError(rejected)?.httpStatus === 409, rejected?.message ?? 'se guardó');
    await repository.deleteById(named.id);
  }`;
    })
    .join('\n');
}

/**
 * Dos transacciones que escriben el MISMO documento: MongoDB no hace esperar a la segunda, la aborta con
 * un WriteConflict. Tiene que salir como conflicto TRANSITORIO —el que el mediator reintenta y, agotado,
 * es un 409—, nunca como un 500.
 */
function raceBlock(model, root, ctx) {
  if (!root) return '';
  return `
// ═══ Carrera: dos transacciones sobre el mismo documento ═══
try {
  const repository = new ${adapterClass(root)}(${adapterArgs(model, root)});
  const subject = ${sampleEntity(model, root, ctx, 'race')};
  await repository.save(subject);
  const collection = database.collection('${root.collectionName}');
  const raw = await collection.findOne({});
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const touch = (delay) => tx.inNewTransaction(async (session) => {
    await pause(delay);
    await collection.updateOne({ _id: raw._id }, { $set: { race_probe: delay } }, { session });
    await pause(300);
  });
  const outcomes = await Promise.allSettled([touch(0), touch(100)]);
  const failed = outcomes.filter((outcome) => outcome.status === 'rejected');
  check('carrera: una de las dos transacciones pierde', failed.length === 1, outcomes.map((o) => o.status).join(', '));
  check('carrera: la que pierde es un conflicto TRANSITORIO (lo reintenta el mediator)', failed.length === 1 && isTransientWriteConflict(failed[0].reason), failed[0]?.reason?.message);
  await collection.deleteMany({});
} catch (error) {
  check('carrera: la sonda corre sin un error inesperado', false, error?.message ?? error);
}`;
}

// ─── Orquestación ────────────────────────────────────────────────────────────

const runtime = resolveRuntime();
if (!runtime) {
  console.error('No hay podman ni docker en marcha: este check los necesita; el resto de la suite no.');
  process.exit(2);
}

// Un proyecto real para el node_modules, que comparten todos los sujetos: el de referencia más el driver
// (los sujetos se renderizan con planService, sin la frontera de build: miden la persistencia).
const workspace = makeWorkspace('keel-nest-doc-check-');
mountDesign(workspace, NEST_READY_DESIGN.name, NEST_READY_DESIGN);
const generated = await runCommand(workspace, build, `specs/${NEST_READY_DESIGN.name}`, { defaults: true, acceptUnready: true });
const projectDir = path.join(workspace, 'services', `${NEST_READY_DESIGN.name}-nest`);
if (!step('build genera el proyecto de referencia', generated.exitCode === undefined, generated.output.slice(0, 600))) process.exit(1);
// jose: la seguridad de los sujetos que la declaran (notification-mailer-mongo) también tiene que compilar.
const install = run('npm', ['install', '--no-audit', '--no-fund', `mongodb@${MONGODB_VERSION}`, `jose@${JOSE_VERSION}`, `amqplib@${AMQPLIB_VERSION}`, `nodemailer@${NODEMAILER_VERSION}`, `handlebars@${HANDLEBARS_VERSION}`,
  // asset-vault tiene caché y almacenamiento desde el incremento 13: sin estos su sonda no compila y el sujeto entero
  // queda sin medir (lo estuvo desde el 13f hasta el 16; db-check ya lo había corregido para catalog-extended).
  `@redis/client@${REDIS_CLIENT_VERSION}`, `@aws-sdk/client-s3@${AWS_SDK_VERSION}`, `@aws-sdk/s3-request-presigner@${AWS_SDK_VERSION}`, `@fastify/multipart@${FASTIFY_MULTIPART_VERSION}`], { cwd: projectDir });
if (!step('npm install (el driver de MongoDB)', install.status === 0, install.status === 0 ? '' : install.stderr.slice(-800))) process.exit(1);
const tsc = path.join(projectDir, 'node_modules', 'typescript', 'bin', 'tsc');

let db;
try {
  db = await startMongo(runtime);
  step('MongoDB arranca como primario de su replica set', true, `puerto ${db.port}`);
} catch (error) {
  step('MongoDB arranca como primario de su replica set', false, error.message);
  process.exit(1);
}
try {
  for (const subject of SUBJECTS.filter((candidate) => !onlySubject || onlySubject.split(',').includes(candidate.label ?? candidate.name))) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, subject.name));
    for (const layer of subject.withoutLayers) {
      delete manifest.layers[layer];
      delete layers[layer];
    }
    if (subject.withoutAuthorship) delete layers.persistence.audit.authorship;
    subject.mutate?.(layers);
    const label = subject.label ?? subject.name;
    // Con mensajería, sobre RabbitMQ: los almacenes son los mismos con cualquier broker.
    // Con capa payments, sobre Stripe: el reclamo del barrido no depende de la pasarela.
    const { files, model } = planService({ manifest, layers, workspace, stack: { database: 'mongodb', ...(layers.messaging ? { broker: 'rabbitmq' } : {}), ...(layers.payments ? { paymentGateway: 'stripe' } : {}) } });
    if (repositoryRoots(model).length === 0) continue;
    const dir = path.join(workspace, 'doc-check', label);
    for (const file of files) {
      const out = path.join(dir, file.path);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, sabotaged({ ...file, content: typeof file.content === 'string' ? batchProbePatch(model, { ...file, content: childTimerProbePatch(model, { ...file, content: timerProbePatch(model, file) }) }) : file.content }));
    }
    fs.symlinkSync(path.join(projectDir, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    const compiled = run(process.execPath, [tsc, '-p', 'tsconfig.build.json'], { cwd: dir });
    if (!step(`${label}: compila`, compiled.status === 0, compiled.stdout.slice(0, 1200))) continue;
    const probe = probeScript(model, db);
    fs.writeFileSync(path.join(dir, 'doc-probe.mjs'), probe.script);
    const result = run(process.execPath, ['doc-probe.mjs'], { cwd: dir, timeout: 180_000 });
    const marker = result.stdout.split('@@RESULTS@@')[1];
    if (!marker) {
      step(`${label}: la sonda corre`, false, (result.stderr || result.stdout).slice(-3000));
      continue;
    }
    const checks = JSON.parse(marker);
    // El del barrido de pagos (G11): verde si caen EXACTAMENTE sus casos PS (y ningún otro PS).
    if (PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES[sabotage] && model.payments?.reconciliation?.sweep) {
      const failed = [...new Set(checks.filter((entry) => !entry.ok && /^PS-\d+:/.test(entry.name)).map((entry) => entry.name.split(':')[0]))];
      const want = PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES[sabotage];
      for (const check of checks.filter((entry) => !entry.ok && /^PS-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, [...failed].sort().join() === [...want].sort().join(), `esperaba [${want.join(', ')}], cayeron [${failed.join(', ')}]`);
      continue;
    }
    if (isRelayWakeSabotage(sabotage) && checks.some((check) => /^RW-\d+:/.test(check.name))) {
      const verdict = relayWakeSabotageVerdict(checks, sabotage);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // Lo mismo con el de las purgas: verde si caen EXACTAMENTE R1 y RC-1 de su bloque.
    if (sabotage === 'claim-no-version' && checks.some((check) => /^GV-1:/.test(check.name))) {
      // GV-1: verde si caen sus comprobaciones y ninguna otra.
      const failed = checks.filter((check) => !check.ok).map((check) => check.name);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, failed.length > 0 && failed.every((name) => /^GV-1:/.test(name)), failed.join('; '));
      continue;
    }
    if (isDrainSabotage(sabotage) && checks.some((check) => /^DR-\d+:/.test(check.name))) {
      const verdict = drainSabotageVerdict(checks, sabotage);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isPurgeTimerSabotage(sabotage) && (timerPurges(model).length > 0 || timerSchedules(model).length > 0)) {
      const verdict = purgeTimerSabotageVerdict(checks, sabotage);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // La lectura acotada (DSL 2.27): verde si caen EXACTAMENTE sus casos RS de este sujeto (y ningún otro RS).
    if (isReadScopeSabotage(sabotage) && readScopeCases(model).length > 0) {
      const verdict = readScopeSabotageVerdict(checks, sabotage, model);
      for (const check of checks.filter((entry) => !entry.ok && /^RS-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // El ciclo de vida del dato (DSL 2.28): verde si caen EXACTAMENTE sus casos LC/RT/PD de este sujeto (y ningún otro).
    if (isLifecycleSabotage(sabotage) && lifecycleCases(model).length > 0) {
      const verdict = lifecycleSabotageVerdict(checks, sabotage, model, { engine: 'mongodb' });
      for (const check of checks.filter((entry) => !entry.ok && /^(LC|RT|PD)-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // Los lotes síncronos con clave (DSL 2.30, D15): verde si caen EXACTAMENTE sus casos BK (y ningún otro BK).
    if (isBatchKeySabotage(sabotage) && batchKeyCases(model).length > 0) {
      const verdict = batchKeySabotageVerdict(checks, sabotage, model);
      for (const check of checks.filter((entry) => !entry.ok && /^BK-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // Los lotes asíncronos (DSL 2.30, fase B): verde si caen EXACTAMENTE sus casos BJ (y ningún otro BJ).
    if (isBatchJobSabotage(sabotage) && batchJobCases(model).length > 0) {
      const verdict = batchJobSabotageVerdict(checks, sabotage);
      for (const check of checks.filter((entry) => !entry.ok && /^BJ-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // Los lotes (DSL 2.30): verde si caen EXACTAMENTE sus casos BA de este sujeto (y ningún otro BA).
    if (isBatchSabotage(sabotage) && batchCases(model).length > 0) {
      const verdict = batchSabotageVerdict(checks, sabotage, model, 'mongodb');
      for (const check of checks.filter((entry) => !entry.ok && /^BA-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, verdict.unmeasured ? `no observable en ${'mongodb'}: ver BATCH_ONE_TX` : `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // La guarda del agregado (DSL 2.31): verde si caen EXACTAMENTE sus casos IC/CP (sin los que enmascara el documental).
    if (isInvariantSabotage(sabotage) && invariantCases(model).length > 0) {
      const verdict = invariantSabotageVerdict(checks, sabotage, model, { document: true });
      for (const check of checks.filter((entry) => !entry.ok && /^(IC|CP)-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${verdict.masked.length > 0 ? `; enmascarados: ${verdict.masked.join(', ')} (save transaccional, Decimal128)` : ''}`);
      continue;
    }
    // La búsqueda de 2.32: verde si caen EXACTAMENTE sus casos FS/SO.
    if (isChildPageSabotage(sabotage) && childPageCases(model).length > 0) {
      const verdict = childPageSabotageVerdict(checks, sabotage, model);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    if (isSearchSabotage(sabotage) && searchCases(model).length > 0) {
      const verdict = searchSabotageVerdict(checks, sabotage, model, { engine: 'mongodb' });
      for (const check of checks.filter((entry) => !entry.ok && /^(FS|SO)-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // El historial de cambios (DSL 2.29): verde si caen EXACTAMENTE sus casos HI de este sujeto (y ningún otro).
    if (isHistorySabotage(sabotage) && historyCases(model).length > 0) {
      const verdict = historySabotageVerdict(checks, sabotage, model);
      for (const check of checks.filter((entry) => !entry.ok && /^HI-\d+:/.test(entry.name))) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // Un sabotaje del plazo sobre una hija (G46): verde si caen EXACTAMENTE sus casos DLC.
    if (isChildTimerSabotage(sabotage) && childTimerSubject(model)) {
      const verdict = childTimerSabotageVerdict(checks, sabotage);
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    // Un sabotaje del cronómetro se juzga al revés: verde si caen EXACTAMENTE sus casos DL (y ningún otro).
    if (isTimerSabotage(sabotage) && usesDeadlines(model)) {
      const verdict = timerSabotageVerdict(checks, sabotage, 'document');
      step(`${label}: sabotaje ${sabotage} cae en exactamente sus casos`, verdict.exact, `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]`);
      continue;
    }
    const failed = checks.filter((check) => !check.ok);
    for (const check of failed) console.log(`        ✘ ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
    step(
      `${label} (${probe.root}): índices, documento, ida y vuelta, versión, unicidad, carrera`,
      failed.length === 0,
      `${checks.length - failed.length}/${checks.length}${probe.unsampled.length > 0 ? `; sin muestra: ${probe.unsampled.join(', ')}` : ''}`
    );
  }
} finally {
  if (!keep) stopDatabase(runtime, db);
  else console.log(`(contenedor conservado: ${db.name}, puerto ${db.port})`);
}

if (keep) {
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-nest-doc-check-'));
  fs.cpSync(path.join(workspace, 'doc-check'), kept, { recursive: true, filter: (source) => !source.includes('node_modules') });
  console.log(`Sujetos conservados en ${kept}`);
}
if (sabotage && sabotagesApplied === 0) {
  console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy (¿cambió el texto?).`);
  process.exit(2);
}
const failedSteps = results.filter((result) => !result.ok).length;
console.log(failedSteps === 0 ? `\ndoc-check: ${results.length}/${results.length} en verde.` : `\ndoc-check: ${failedSteps} paso(s) en rojo.`);
process.exit(failedSteps === 0 ? 0 : 1);
