// Orquestador del scaffolding determinista de keel-nest: construye el modelo desde el diseño
// validado y renderiza todos los artefactos en services/<name>-nest/.
//
// El modelo es el MISMO que el de keel-spring (`buildModel` de keel-core/gen) con la proyección
// TypeScript, y la escritura es la misma (`materializeProject`): lo único de este paquete son los
// renderizadores de abajo.

import { derivedOpenapiFiles } from '@keel-system/keel-core/gen/openapi';
import path from 'node:path';
import { buildModel } from '@keel-system/keel-core/gen/model';
import { materializeProject } from '@keel-system/keel-core/gen/materialize';
import { resolveStack } from '@keel-system/keel-core/gen/stack';
import { listKeelDocs } from '@keel-system/keel-core/gen/keel-docs';
import { checkGatewaySupport } from '@keel-system/keel-core/gen/payment-gateways';
import { checkIdentitySupport } from '@keel-system/keel-core/gen/identity-support';
import { packageVersion } from '../lib/assets.js';
import { TS_PROJECTION } from '../lib/ts-projection.js';
import * as project from './project.js';
import * as config from './config.js';
import * as logging from './logging.js';
import * as telemetry from './telemetry.js';
import * as observabilityAssets from './observability-assets.js';
import * as deploy from './deploy.js';
import * as loggingCheck from './logging-check.js';
import * as telemetryGate from './telemetry-gate.js';
import * as serviceParameters from './service-parameters.js';
import * as wire from './wire.js';
import * as application from './application.js';
import * as enums from './enums.js';
import * as valueTypes from './value-types.js';
import * as entities from './entities.js';
import * as ids from './ids.js';
import * as events from './events.js';
import * as exceptions from './exceptions.js';
import * as entityChecks from './entity-checks.js';
import * as dtos from './dtos.js';
import * as mappers from './mappers.js';
import * as services from './services.js';
import * as mediator from './mediator.js';
import * as persistenceEntities from './persistence-entities.js';
import * as repositories from './repositories.js';
import * as persistenceRuntime from './persistence-runtime.js';
import * as documentPersistence from './document-persistence.js';
import * as schemaBaseline from './schema-baseline.js';
import * as requestIdempotency from './request-idempotency.js';
import * as messaging from './messaging.js';
import * as messagingStores from './messaging-stores.js';
import * as rabbitmq from './rabbitmq.js';
import * as kafka from './kafka.js';
import * as snssqs from './snssqs.js';
import * as httpClients from './http-clients.js';
import * as mail from './mail.js';
import * as payments from './payments.js';
import * as cache from './cache.js';
import * as storage from './storage.js';
import * as auditActor from './audit-actor.js';
import * as projections from './projections.js';
import * as refResolvers from './ref-resolvers.js';
import * as scheduling from './scheduling.js';
import * as timer from './timer.js';
import * as deadlinesCheck from './deadlines-check.js';
import * as purge from './purge.js';
import * as claim from './claim.js';
import * as reconciliationClaim from './reconciliation-claim.js';
import * as idempotencyCheck from './idempotency-check.js';
import * as conditionalWrites from './conditional-writes.js';
import * as readScope from './read-scope.js';
import * as dataLifecycle from './data-lifecycle.js';
import * as history from './history.js';
import { readScopeGenerationErrors } from '@keel-system/keel-core/gen/read-scope';
import * as domainGuardsCheck from './domain-guards-check.js';
import * as architecture from './architecture.js';
import * as restSupport from './rest-support.js';
import * as controllers from './controllers.js';
import * as batch from './batch.js';
import * as batchJobs from './batch-jobs.js';
import * as security from './security.js';
import * as testCredential from './test-credential.js';
import * as tokenContractTest from './token-contract-test.js';
import * as apiTests from './api-tests.js';
import * as health from './health.js';
import * as appTests from './app-tests.js';
import * as infra from './infra.js';
import * as integrationTests from './integration-tests.js';
import * as readme from './readme.js';
import * as generatorDocs from './generator-docs.js';
import { footprintFiles } from '@keel-system/keel-core/gen/footprint-gate';
import { AGENT_EXTENSIBLE } from '../lib/agent-extensible.js';

// Orden de emisión. Cada módulo se gatea a sí mismo por lo que el modelo declara.
const GENERATORS = [
  // El contrato formal de la API, derivado del modelo neutral (el mismo en los dos generadores), salvo que el
  // workspace traiga el de /keel-docs: keel-core/gen/openapi.js.
  { generate: derivedOpenapiFiles },
  project,
  // La frontera hexagonal, como regla ejecutable (npm run check:architecture).
  architecture,
  config,
  // Los parámetros de despliegue del servicio (service.parameters): el value object y su módulo.
  serviceParameters,
  wire,
  application,
  health,
  // Dominio (incremento 4): TypeScript puro, sin Nest ni persistencia.
  enums,
  valueTypes,
  entities,
  ids,
  events,
  exceptions,
  entityChecks,
  // Aplicación: mensajes, handlers, DTOs y mappers; el mediator que los despacha y el módulo que
  // los cablea (este necesita saber qué mappers hay).
  dtos,
  mappers,
  services,
  // Persistencia relacional (incremento 6): las entidades TypeORM sobre el esquema neutral, los
  // puertos con sus adaptadores y el DataSource con su transacción.
  persistenceEntities,
  repositories,
  persistenceRuntime,
  // Persistencia documental (incremento 12): el cliente de MongoDB, la transacción, los índices del diseño y
  // los mismos archivos de errores y módulo que la relacional; el adaptador de cada raíz sale de repositories.js.
  documentPersistence,
  // La idempotencia de petición: el registro, su firma y su contexto (la misma tabla que keel-spring).
  requestIdempotency,
  // La mensajería (incremento 9): la envoltura, los eventos de integración, el puente, los mensajes de
  // suscripción, el outbox con su relay, el registro de procesados y la conexión con el broker (RabbitMQ, Kafka o SNS/SQS).
  messaging,
  messagingStores,
  rabbitmq,
  kafka,
  snssqs,
  // Los clientes HTTP salientes (incremento 11b): puerto en domain/clients, adaptador sobre fetch con el
  // retry, el circuito y el fallback de la política neutral, DTOs wire y mapper de anticorrupción.
  httpClients,
  // El correo saliente (incremento 12e): mensaje, puertos, adaptador SMTP y renderizador, enteros (como keel-spring).
  mail,
  // Los cobros con pasarela (incremento 13): la parte neutra y el adaptador y el verificador de la pasarela del stack.
  payments,
  // La caché de lectura (incremento 13f): el puerto, las cachés del diseño, sus lectores, el adaptador sobre
  // Redis/Valkey y qué vacía cada operación.
  cache,
  // El almacenamiento de binarios (incremento 13g): el contrato (puerto, política con la firma del contenido,
  // buckets), su configuración, el módulo con el stub del adaptador S3 y la lectura de la entrada multipart.
  storage,
  // La autoría de las escrituras (incremento 13h): quién crea y modifica, con la regla del AuditorAware de keel-spring.
  auditActor,
  // La copia local de un dato de otro servidor (incremento 13j): el proyector y el lector de cada réplica.
  projections,
  // La lectura por lote del `embed`: el <Raíz>RefResolver de keel-spring, sobre el findAllById del puerto.
  refResolvers,
  // Los logs (incremento 14b): texto en local, JSON ECS fuera de él, con el correlationId en cada línea.
  logging,
  // La telemetría (incremento 14c): trazas por OTLP, métricas por scrape y los interruptores de cada subsistema.
  telemetry,
  // El panel y las alertas de deploy/ (incremento 14d): los neutrales de keel-core, con el runtime de Node.
  observabilityAssets,
  // El servicio en contenedor para pruebas manuales (incremento 14d): el deploy/ neutral de keel-core.
  deploy,
  // Los gates de prohibición sobre lo que escribe el agente (incremento 14e): la higiene de los logs y la
  // cardinalidad de las métricas.
  loggingCheck,
  telemetryGate,
  // El reloj (incremento 10b): los schedulers de las operaciones con `schedule` y las purgas por lotes de las
  // tablas del generador.
  scheduling,
  purge,
  // El cronómetro del servicio y los plazos de negocio (DSL 2.26): se gatea a sí mismo por el diseño.
  timer,
  // La retención de los agregados (DSL 2.28): qué ha vencido y qué se hace con ello; la dispara el cronómetro.
  dataLifecycle,
  // El historial de cambios (DSL 2.29): la entrada, el diff y su almacén; lo escriben los adaptadores de las raíces.
  history,
  // El gate de los plazos: lo que el agente escribe para que caduquen de verdad.
  deadlinesCheck,
  // Los reclamos de barrido (incremento 10c): la configuración de los lotes y los plazos; los métodos van en
  // el puerto y el adaptador de cada raíz (repositories.js).
  claim,
  // El reclamo de la reconciliación (incremento 11c): reconciliation_claim, su tienda y los números de cada barrido.
  reconciliationClaim,
  // El gate de idempotencia y compensación (incremento 10d): infra/check-idempotency.sh, con el motor de keel-core.
  idempotencyCheck,
  // La escritura condicional (DSL 2.25): Versioned, las excepciones 412/428, el borde y el gate.
  conditionalWrites,
  // La lectura acotada (DSL 2.27): el ReadScope y su construcción desde el token.
  readScope,
  // El baseline de migraciones: cómo se exporta y cómo se demuestra (lo usa el pase de calidad).
  schemaBaseline,
  { generate: (model) => mediator.generate(model, { mappers: [...mappers.mapperClasses(model), ...refResolvers.resolverClasses(model)], payments: payments.paymentApplicationClasses(model), projections: projections.projectionClasses(model) }) },
  // API REST (incremento 5): correlación, ErrorResponse, lectura de peticiones, filtro de errores y
  // un controlador por grupo.
  restSupport,
  controllers,
  // Los lotes con resultado por elemento (DSL 2.30): la respuesta y el bucle que llama el controlador.
  batch,
  // Los lotes asíncronos (DSL 2.30, fase B): el trabajo, su almacén y su procesador sobre el cronómetro.
  batchJobs,
  // La seguridad (incremento 8): el hook de la entrada HTTP con el plan de acceso neutral, el JWT, las
  // claves, CORS, la identidad del llamante y el alcance por recurso.
  security,
  // La credencial con la que las pruebas del perfil test pasan la autorización.
  testCredential,
  tokenContractTest,
  domainGuardsCheck,
  appTests,
  apiTests,
  // La infraestructura de prueba (neutral, keel-core/gen) y el arnés de integración que puntúa los
  // escenarios FL-* contra ella (incremento 7).
  infra,
  integrationTests,
  readme,
  generatorDocs
];

/**
 * Todo lo que hay que resolver para generar, SIN tocar disco: el stack normalizado, el modelo con
 * sus avisos y el árbol de archivos ya renderizado en memoria. Lo comparten `build` (para escribir)
 * y `check` (para no escribir): si se duplicara, las dos pasadas opinarían distinto del mismo diseño.
 */
export function planService({ manifest, layers, fixtures = null, workspace, stack = null }) {
  const resolved = resolveStack(stack, layers);
  // La pasarela elegida tiene que cubrir lo que el diseño exige (la matriz neutral de keel-core). Aquí y no solo en
  // build, para que NINGÚN camino genere un adaptador a medias. La misma puerta que keel-spring.
  if (resolved.paymentGateway) {
    const { errors } = checkGatewaySupport(layers, resolved.paymentGateway);
    if (errors.length > 0) throw new Error(errors.join('\n'));
  }
  // Y el proveedor de identidad, lo que el diseño lee del token (keel-core/gen/identity-support.js), con la misma razón.
  const identityErrors = checkIdentitySupport(layers, resolved.auth).errors;
  if (identityErrors.length > 0) throw new Error(identityErrors.join('\n'));
  const model = buildModel({ manifest, layers, stack: resolved, projection: TS_PROJECTION });
  model.stack = resolved;
  // Contratos de /keel-docs presentes en el workspace: build los copia a docs/ del proyecto.
  model.docs = listKeelDocs(workspace, model.service.name);
  // El estado de partida de los escenarios (specs/<servicio>/fixtures.yaml): lo carga infra/reset-db.sh.
  model.fixtures = fixtures;
  // Los plazos (DSL 2.26) necesitan un motor con las sentencias del cronómetro medidas: se rechaza aquí, que conoce el stack.
  const timerErrors = timer.timerStackErrors(model);
  if (timerErrors.length > 0) throw new Error(timerErrors.join('\n'));
  // El ciclo de vida del dato (DSL 2.28) que keel-nest no sabe generar: lo que no sabe anonimizar.
  const lifecycleErrors = dataLifecycle.lifecycleStackErrors(model);
  if (lifecycleErrors.length > 0) throw new Error(lifecycleErrors.join('\n'));
  // El historial (DSL 2.29): sentencias medidas para PostgreSQL y MySQL, y MongoDB.
  const historyErrors = history.historyStackErrors(model);
  if (historyErrors.length > 0) throw new Error(historyErrors.join('\n'));
  // Los lotes asíncronos (DSL 2.30, fase B): el almacén de los trabajos y lo que el trabajo no puede llevarse de la petición.
  const batchJobErrors = batchJobs.batchJobStackErrors(model, services.messageComponents);
  if (batchJobErrors.length > 0) throw new Error(batchJobErrors.join('\n'));
  // La lectura acotada (DSL 2.27) que no se puede generar por construcción (T7, T8 y compañía): la frontera neutral.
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
  const schema = schemaBaseline.schemaSteps(model, files, projectDir);
  const written = materializeProject({
    files: [...files, ...schema.files],
    projectDir,
    generator: `keel-nest@${packageVersion()}`,
    force,
    mode,
    prune,
    readiness,
    acceptedUnready
  });
  return {
    outDir: outDir.split(path.sep).join('/'),
    projectDir,
    warnings: model.warnings,
    stack: model.stack,
    docs: model.docs,
    ...written,
    schema: { added: schema.added, work: schema.work }
  };
}
