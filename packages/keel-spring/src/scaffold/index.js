// Orquestador del scaffolding determinista: construye el modelo desde el
// diseño validado y renderiza todos los artefactos en services/<name>-spring/.
// Regeneración segura: sin force solo se escriben archivos que no existen.

import { derivedOpenapiFiles } from '@keel-system/keel-core/gen/openapi';
import path from 'node:path';
import { buildModel } from '../lib/model.js';
import { materializeProject } from '@keel-system/keel-core/gen/materialize';
import { resolveStack as resolveNeutralStack } from '@keel-system/keel-core/gen/stack';
import { listKeelDocs } from '../lib/keel-docs.js';
import { packageVersion } from '../lib/assets.js';
import { checkGatewaySupport } from '../lib/gateway-support.js';
import { checkIdentitySupport } from '@keel-system/keel-core/gen/identity-support';
import { defaultGroup } from '../lib/naming.js';
import * as gradle from './gradle.js';
import * as wrapper from './wrapper.js';
import * as application from './application.js';
import * as appTests from './app-tests.js';
import * as tokenContractTest from './token-contract-test.js';
import * as apiTests from './api-tests.js';
import * as integrationTests from './integration-tests.js';
import * as config from './config.js';
import * as migrations from './migrations.js';
import * as engineLimits from './engine-limits.js';
import * as docker from './docker.js';
import * as deploy from './deploy.js';
import * as observabilityAssets from './observability-assets.js';
import * as authProvisioning from './auth-provisioning.js';
import * as mediator from './mediator.js';
import * as logging from './logging.js';
import * as enums from './enums.js';
import * as valueTypes from './value-types.js';
import * as entities from './entities.js';
import * as ids from './ids.js';
import * as embeddables from './embeddables.js';
import * as persistenceEntities from './persistence-entities.js';
import * as auditing from './auditing.js';
import * as exceptions from './exceptions.js';
import * as entityChecks from './entity-checks.js';
import { warnUnsupportedDialect } from './claim.js';
import * as repositories from './repositories.js';
import * as dtos from './dtos.js';
import * as mappers from './mappers.js';
import * as refResolvers from './ref-resolvers.js';
import * as events from './events.js';
import * as correlation from './correlation.js';
import * as telemetry from './telemetry.js';
import * as concurrency from './concurrency.js';
import * as afterCommit from './after-commit.js';
import * as messaging from './messaging.js';
import * as deadLetterConfig from './dead-letter-config.js';
import * as outbox from './outbox.js';
import * as idempotency from './idempotency.js';
import * as reconciliationClaim from './reconciliation-claim.js';
import * as httpIdempotency from './http-idempotency.js';
import * as purge from './purge.js';
import * as persistenceErrors from './persistence-errors.js';
import * as idempotencyCheck from './idempotency-check.js';
import * as conditionalWrites from './conditional-writes.js';
import * as readScope from './read-scope.js';
import * as domainGuardsCheck from './domain-guards-check.js';
import * as deadlinesCheck from './deadlines-check.js';
import * as loggingCheck from './logging-check.js';
import * as telemetryGate from './telemetry-gate.js';
import * as cache from './cache.js';
import * as scheduling from './scheduling.js';
import * as jackson from './jackson.js';
import * as controllers from './controllers.js';
import * as web from './web.js';
import * as security from './security.js';
import * as httpClients from './http-clients.js';
import * as outboundAddress from './outbound-address.js';
import * as lastKnown from './last-known.js';
import * as dependencies from './dependencies.js';
import * as storage from './storage.js';
import * as serviceParameters from './service-parameters.js';
import * as mail from './mail.js';
import * as payments from './payments.js';
import * as services from './services.js';
import * as timer from './timer.js';
import * as dataLifecycle from './data-lifecycle.js';
import * as history from './history.js';
import * as batch from './batch.js';
import * as batchJobs from './batch-jobs.js';
import { enginesWithPartialIndex } from './migrations.js';
import * as readme from './readme.js';
import * as contextMd from './context-md.js';
import * as generatorDocs from './generator-docs.js';
import * as documentEntities from './document-entities.js';
import * as documentEmbeddables from './document-embeddables.js';
import * as documentRepositories from './document-repositories.js';
import * as documentIndexes from './document-indexes.js';
import * as documentConfig from './document-config.js';
import * as textFold from './text-fold.js';
import { readScopeGenerationErrors } from '@keel-system/keel-core/gen/read-scope';
import { footprintFiles } from '@keel-system/keel-core/gen/footprint-gate';
import { AGENT_EXTENSIBLE } from '../lib/agent-extensible.js';

const GENERATORS = [
  gradle,
  // El contrato formal de la API, derivado del modelo neutral (el mismo en los dos generadores), salvo que el
  // workspace traiga el de /keel-docs: keel-core/gen/openapi.js.
  { generate: derivedOpenapiFiles },
  wrapper,
  application,
  appTests,
  tokenContractTest,
  apiTests,
  integrationTests,
  config,
  migrations,
  docker,
  deploy,
  // El panel y las alertas del backend de prueba: se gatea a si mismo por telemetria.
  observabilityAssets,
  authProvisioning,
  mediator,
  logging,
  enums,
  valueTypes,
  entities,
  // El helper de ids UUID v7 con el que nacen las raíces (ver ids.js).
  ids,
  embeddables,
  persistenceEntities,
  // Rama documental de la persistencia: cada uno se gatea a sí mismo por
  // model.persistenceKind, igual que sus gemelos relacionales de arriba.
  documentEmbeddables,
  documentEntities,
  documentIndexes,
  documentConfig,
  // La función de plegado de la sombra de un campo con `compare` (DSL 2.14): la usan
  // los adaptadores de las DOS ramas, así que se gatea por el diseño y no por el modelo.
  textFold,
  auditing,
  exceptions,
  entityChecks,
  repositories,
  documentRepositories,
  dtos,
  mappers,
  refResolvers,
  events,
  correlation,
  // Solo con `telemetry: otel`: se gatea a sí mismo, como los documentales.
  telemetry,
  // El executor que propaga el contexto a las tareas paralelas: con y sin telemetría.
  concurrency,
  // El puerto para encargar un efecto tras el commit (las reglas «después de confirmar»).
  afterCommit,
  messaging,
  deadLetterConfig,
  outbox,
  idempotency,
  // La tabla del reclamo del barrido de reconciliación. Va con las demás tablas del
  // generador (outbox, processed_event, idempotency_record) porque es de la misma
  // familia: mecánica de multi-instancia, no algo que el diseño declare.
  reconciliationClaim,
  httpIdempotency,
  // La purga POR LOTES que comparten las cuatro tablas de arriba en la rama relacional.
  purge,
  // La traducción de los fallos de persistencia al error del diseño: la usan el ApiExceptionHandler y el save() que abre
  // su transacción.
  persistenceErrors,
  cache,
  // El TaskScheduler de hilos de plataforma. Va junto a los mecanismos de arriba porque
  // sirve a todos: los @Scheduled que emiten outbox, idempotency, reconciliationClaim y el
  // <Servicio>Scheduler comparten scheduler, y el que pone Boot los dejaría en los carriers
  // de los hilos virtuales, compartidos con la carga web (por qué, en scheduling.js).
  scheduling,
  jackson,
  controllers,
  // Los lotes con resultado por elemento (DSL 2.30): el sobre, el bucle y la respuesta que llama el controller.
  batch,
  // Los lotes asíncronos (DSL 2.30, fase B): el trabajo, su almacén y su procesador sobre el cronómetro.
  batchJobs,
  web,
  security,
  // La política de direcciones salientes: la inyectan los clientes de http-clients y la pasarela.
  outboundAddress,
  httpClients,
  // Después de httpClients: su almacén lo inyectan los adaptadores que genera aquel.
  lastKnown,
  dependencies,
  storage,
  serviceParameters,
  mail,
  // La pasarela de pago: el puerto, el adaptador de la elegida y el aviso con su firma.
  payments,
  services,
  // El cronómetro del servicio y los plazos de negocio (DSL 2.26): se gatea a sí mismo por el diseño.
  timer,
  // La retención de los agregados (DSL 2.28): qué ha vencido y qué se hace con ello; la dispara el cronómetro.
  dataLifecycle,
  // El historial de cambios (DSL 2.29): el puerto, el diff y su almacén; lo escriben los adaptadores de las raíces.
  history,
  // Después de services: su matriz cita clases que los generadores de arriba nombran,
  // aunque el script solo las busque en tiempo de ejecución.
  idempotencyCheck,
  // La escritura condicional (DSL 2.25): Versioned, las excepciones 412/428, el borde y el gate.
  conditionalWrites,
  // La lectura acotada (DSL 2.27): el ReadScope y su construcción desde el token.
  readScope,
  domainGuardsCheck,
  // El gate de los plazos (DSL 2.26): lo que el agente escribe para que caduquen de verdad.
  deadlinesCheck,
  loggingCheck,
  telemetryGate,
  readme,
  contextMd,
  generatorDocs,
  engineLimits
];

// Normaliza el stack: defaults para lo que el diseño necesita y no fue elegido
// (p. ej. tests o scaffolding sin cuestionario), null para lo que no aplica. La normalización es
// neutral (keel-core/gen/stack.js); lo de Java es el grupo, que va delante.
export function resolveStack(stack, layers, manifest) {
  return { group: stack?.group ?? defaultGroup(manifest), ...resolveNeutralStack(stack, layers) };
}

/**
 * Todo lo que hay que resolver para generar, SIN tocar disco: el stack normalizado, el
 * modelo con sus avisos y el árbol de archivos ya renderizado en memoria.
 *
 * Existe aparte porque hay dos consumidores con intenciones distintas. `scaffoldService`
 * lo usa para escribir; `keel-spring check` lo usa para no escribir — y el valor de esa
 * segunda pasada es justo lo que esta función incluye: `buildModel` cosecha en
 * `model.warnings` las familias cuya causa raíz está en el DISEÑO (el rescate sin reloj,
 * la reconciliación con dos entidades esperando, la llamada sin method/path), y
 * `generate()` revienta si una plantilla no cuadra. Las dos cosas se descubrían solo al
 * generar, o sea con el diseño ya dado por cerrado y el stack ya elegido.
 *
 * No lee nada del proyecto generado —ni manifiesto, ni digests— a propósito: eso es
 * estado del destino, y aquí todavía no hay destino.
 */
export function planService({ manifest, layers, fixtures = null, workspace, stack = null }) {
  const resolved = resolveStack(stack, layers, manifest);
  // La pasarela elegida tiene que cubrir lo que el diseño exige (gateway-support.js). Se
  // comprueba aquí y no solo en build para que NINGÚN camino genere un adaptador a medias.
  if (resolved.paymentGateway) {
    const { errors } = checkGatewaySupport(layers, resolved.paymentGateway);
    if (errors.length > 0) throw new Error(errors.join('\n'));
  }
  // Y el proveedor de identidad, lo que el diseño lee del token (keel-core/gen/identity-support.js), con la misma razón.
  const identityErrors = checkIdentitySupport(layers, resolved.auth).errors;
  if (identityErrors.length > 0) throw new Error(identityErrors.join('\n'));
  const model = buildModel({ manifest, layers, stack: resolved });
  model.stack = resolved;
  // Contratos de /keel-docs presentes en el workspace: el README los enlaza y
  // build.js los copia a docs/ del proyecto (la copia no pasa por writeFiles
  // aquí porque se refresca siempre, al margen de --force).
  model.docs = listKeelDocs(workspace, model.service.name);
  // El estado de partida de los escenarios (specs/<servicio>/fixtures.yaml): lo carga infra/reset-db.sh.
  model.fixtures = fixtures;
  // El motor elegido puede no repartir candidatos entre réplicas. No impide generar
  // —el reclamo sigue siendo correcto— pero el diseñador tiene que saberlo antes de
  // desplegar replicado, que es lo único que hace un barrido.
  warnUnsupportedDialect(model);
  // Los plazos (DSL 2.26) necesitan un motor con las sentencias del cronómetro medidas.
  const timerErrors = timer.timerStackErrors(model);
  if (timerErrors.length > 0) throw new Error(timerErrors.join('\n'));
  // La lectura acotada (DSL 2.27) que no se puede generar por construcción (T7, T8 y compañía): la frontera neutral.
  // El ciclo de vida del dato (DSL 2.28) que este motor no puede sostener: la unicidad entre vivas, lo que se anonimiza.
  const lifecycleErrors = dataLifecycle.lifecycleStackErrors(model, enginesWithPartialIndex());
  if (lifecycleErrors.length > 0) throw new Error(lifecycleErrors.join('\n'));
  // El historial (DSL 2.29): sentencias medidas para PostgreSQL y MySQL, y MongoDB.
  const historyErrors = history.historyStackErrors(model);
  if (historyErrors.length > 0) throw new Error(historyErrors.join('\n'));
  // Los lotes asíncronos (DSL 2.30, fase B): el almacén de los trabajos y lo que el trabajo no puede llevarse de la petición.
  const batchJobErrors = batchJobs.batchJobStackErrors(model);
  if (batchJobErrors.length > 0) throw new Error(batchJobErrors.join('\n'));
  const scopeErrors = readScopeGenerationErrors(model);
  if (scopeErrors.length > 0) throw new Error(scopeErrors.join('\n'));
  return { model, stack: resolved, files: withFootprint(GENERATORS.flatMap((generator) => generator.generate(model))) };
}

// La puerta de la huella (keel-core/gen/footprint-gate.js): infra/check-footprint.sh y la huella de lo que build deja
// COMPLETO, que el agente no reescribe sin declararlo en generator-gaps.yaml. Al final: la lista ve todo lo demás.
function withFootprint(files) {
  return [...files, ...footprintFiles(files, { extensible: AGENT_EXTENSIBLE, views: null })];
}


export function scaffoldService({
  manifest,
  layers,
  fixtures = null,
  workspace,
  force = false,
  stack = null,
  mode = null,
  prune = false,
  readiness = null,
  acceptedUnready = false
}) {
  const { model, files } = planService({ manifest, layers, fixtures, workspace, stack });
  const outDir = path.join('services', model.service.projectName);
  const projectDir = path.join(workspace, outDir);
  // Los pasos de esquema de build: se deciden leyendo las migraciones de disco, así que van ANTES de escribir.
  const schema = migrations.schemaSteps(model, files, projectDir);

  // Qué se escribe, qué se deja al lado como conflicto, qué se poda y cómo queda el registro: es
  // la misma decisión para cualquier generador y vive en keel-core/gen/materialize.js.
  const written = materializeProject({
    files: [...files, ...schema.files],
    projectDir,
    generator: `keel-spring@${packageVersion()}`,
    force,
    mode,
    prune,
    readiness,
    acceptedUnready
  });

  return {
    outDir: outDir.split(path.sep).join('/'),
    copied: written.copied,
    skipped: written.skipped,
    warnings: model.warnings,
    stack: model.stack,
    docs: model.docs,
    buckets: written.buckets,
    huerfanosVivos: written.huerfanosVivos,
    pruned: written.pruned,
    pendingMerge: written.pendingMerge,
    nuevosConTodo: written.nuevosConTodo,
    schema: { added: schema.added, work: schema.work }
  };
}
