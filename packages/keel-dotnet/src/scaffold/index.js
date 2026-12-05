// Orquestador del scaffolding determinista de keel-dotnet: construye el modelo desde el diseño validado y
// renderiza todos los artefactos en services/<servicio>-dotnet/.
//
// El modelo es el MISMO que el de keel-spring y keel-nest (`buildModel` de keel-core/gen) con la
// proyección C#, y la escritura es la misma (`materializeProject`): lo único de este paquete son los
// renderizadores de abajo.

import path from 'node:path';
import { buildModel } from '@keel-system/keel-core/gen/model';
import { materializeProject } from '@keel-system/keel-core/gen/materialize';
import { resolveStack } from '@keel-system/keel-core/gen/stack';
import { checkGatewaySupport } from '@keel-system/keel-core/gen/payment-gateways';
import { checkIdentitySupport } from '@keel-system/keel-core/gen/identity-support';
import { listKeelDocs } from '@keel-system/keel-core/gen/keel-docs';
import { derivedOpenapiFiles } from '@keel-system/keel-core/gen/openapi';
import { packageVersion } from '../lib/assets.js';
import { CS_PROJECTION } from '../lib/cs-projection.js';
import * as project from './project.js';
import * as config from './config.js';
import * as health from './health.js';
import * as logging from './logging.js';
import * as telemetry from './telemetry.js';
import * as telemetryTests from './telemetry-tests.js';
import * as observabilityAssets from './observability-assets.js';
import * as deploy from './deploy.js';
import * as loggingCheck from './logging-check.js';
import * as telemetryGate from './telemetry-gate.js';
import * as wire from './wire.js';
import * as enums from './enums.js';
import * as exceptions from './exceptions.js';
import * as entityChecks from './entity-checks.js';
import * as valueTypes from './value-types.js';
import * as longIds from './long-ids.js';
import * as entities from './entities.js';
import * as events from './events.js';
import * as dtos from './dtos.js';
import * as mappers from './mappers.js';
import * as services from './services.js';
import * as batch from './batch.js';
import * as batchJobs from './batch-jobs.js';
import { messageComponents } from './services.js';
import { EXPECTED_VERSIONS, carriesExpectedVersions } from './conditional-writes.js';
import { READ_SCOPE_PROPERTY } from './read-scope.js';
import * as mediator from './mediator.js';
import * as persistence from './persistence.js';
import * as persistenceRuntime from './persistence-runtime.js';
import * as statementCount from './statement-count.js';
import * as documentPersistence from './document-persistence.js';
import * as repositories from './repositories.js';
import * as claim from './claim.js';
import * as reconciliationClaim from './reconciliation-claim.js';
import * as requestIdempotency from './request-idempotency.js';
import * as httpClients from './http-clients.js';
import * as mail from './mail.js';
import * as payments from './payments.js';
import * as cache from './cache.js';
import * as storage from './storage.js';
import * as projections from './projections.js';
import * as refResolvers from './ref-resolvers.js';
import * as afterCommit from './after-commit.js';
import * as messaging from './messaging.js';
import * as messagingStores from './messaging-stores.js';
import * as rabbitmq from './rabbitmq.js';
import * as kafka from './kafka.js';
import * as snssqs from './snssqs.js';
import * as messagingTests from './messaging-tests.js';
import * as serviceParameters from './service-parameters.js';
import * as purge from './purge.js';
import * as scheduling from './scheduling.js';
import * as timer from './timer.js';
import * as deadlinesCheck from './deadlines-check.js';
import * as dataLifecycle from './data-lifecycle.js';
import * as history from './history.js';
import * as historyTests from './history-tests.js';
import * as schedulingTests from './scheduling-tests.js';
import * as security from './security.js';
import * as domainGuardsCheck from './domain-guards-check.js';
import * as idempotencyCheck from './idempotency-check.js';
import * as conditionalWrites from './conditional-writes.js';
import * as readScope from './read-scope.js';
import * as optionalAuth from './optional-auth.js';
import { readScopeGenerationErrors } from '@keel-system/keel-core/gen/read-scope';
import * as restSupport from './rest-support.js';
import * as endpoints from './endpoints.js';
import * as api from './api.js';
import * as apiTests from './api-tests.js';
import * as tests from './tests.js';
import * as testCredential from './test-credential.js';
import * as tokenContractTest from './token-contract-test.js';
import * as infra from './infra.js';
import * as integrationTests from './integration-tests.js';
import * as schemaBaseline from './schema-baseline.js';
import * as readme from './readme.js';
import * as generatorDocs from './generator-docs.js';
import { qualifyRootUsings } from './render.js';
import { footprintFiles } from '@keel-system/keel-core/gen/footprint-gate';
import { AGENT_EXTENSIBLE } from '../lib/agent-extensible.js';

// Orden de emisión. Cada módulo se gatea a sí mismo por lo que el modelo declara. El primero es el contrato formal
// de la API, derivado del modelo neutral (el mismo en los tres generadores), salvo que el workspace traiga el de
// /keel-docs: keel-core/gen/openapi.js.
const GENERATORS = [{ generate: derivedOpenapiFiles }, project, config, health, logging, telemetry, telemetryTests, wire, serviceParameters, enums, exceptions, entityChecks, valueTypes, longIds, entities, events, domainGuardsCheck, idempotencyCheck, conditionalWrites, readScope, dtos, mappers, services, mediator, persistence, persistenceRuntime, statementCount, documentPersistence, afterCommit, repositories, claim, reconciliationClaim, requestIdempotency, httpClients, mail, payments, cache, storage, projections, refResolvers, messaging, messagingStores, rabbitmq, kafka, snssqs, messagingTests, purge, scheduling, schedulingTests, timer, dataLifecycle, history, historyTests, deadlinesCheck, security, restSupport, endpoints, batch, batchJobs, api, tests, testCredential, tokenContractTest, apiTests, optionalAuth, infra, integrationTests, schemaBaseline, observabilityAssets, deploy, loggingCheck, telemetryGate, readme, generatorDocs];

/**
 * Todo lo que hay que resolver para generar, SIN tocar disco: el stack normalizado, el modelo con sus
 * avisos y el árbol de archivos ya renderizado en memoria. Lo comparten `build` (para escribir) y `check`
 * (para no escribir): si se duplicara, las dos pasadas opinarían distinto del mismo diseño.
 */
export function planService({ manifest, layers, fixtures = null, workspace, stack = null }) {
  const resolved = resolveStack(stack, layers);
  // La pasarela elegida tiene que cubrir lo que el diseño exige (la matriz neutral de keel-core). Aquí y no solo en build,
  // para que NINGÚN camino genere un adaptador a medias. La misma puerta que keel-spring y keel-nest.
  if (resolved.paymentGateway) {
    const { errors } = checkGatewaySupport(layers, resolved.paymentGateway);
    if (errors.length > 0) throw new Error(errors.join('\n'));
  }
  // Y el proveedor de identidad, lo que el diseño lee del token (keel-core/gen/identity-support.js), con la misma razón.
  const identityErrors = checkIdentitySupport(layers, resolved.auth).errors;
  if (identityErrors.length > 0) throw new Error(identityErrors.join('\n'));
  const model = buildModel({ manifest, layers, stack: resolved, projection: CS_PROJECTION });
  model.stack = resolved;
  // Los plazos (DSL 2.26) necesitan un motor con las sentencias del cronómetro medidas, ids uuid y un code de un solo status.
  const timerErrors = timer.timerStackErrors(model);
  if (timerErrors.length > 0) throw new Error(timerErrors.join('\n'));
  // El ciclo de vida del dato (DSL 2.28) que keel-dotnet no sabe generar: lo que no sabe anonimizar.
  const lifecycleErrors = dataLifecycle.lifecycleStackErrors(model);
  if (lifecycleErrors.length > 0) throw new Error(lifecycleErrors.join('\n'));
  // El historial (DSL 2.29): sentencias medidas para PostgreSQL y MySQL, y MongoDB.
  const historyErrors = history.historyStackErrors(model);
  if (historyErrors.length > 0) throw new Error(historyErrors.join('\n'));
  // Los lotes con trabajo (DSL 2.30, fase B y D15): el almacén de los trabajos y lo que el asíncrono no puede llevarse de la petición.
  const batchJobErrors = batchJobs.batchJobStackErrors(model, (operation) => [
    ...messageComponents(operation, model).filter((component) => component.resolvedIdentity).map((component) => component.name),
    ...(carriesExpectedVersions(model, operation) ? [EXPECTED_VERSIONS] : []),
    ...(operation.readScope ? [READ_SCOPE_PROPERTY] : [])
  ]);
  if (batchJobErrors.length > 0) throw new Error(batchJobErrors.join('\n'));
  // La lectura acotada (DSL 2.27) que no se puede generar por construcción (T7, T8 y compañía): la frontera neutral.
  const scopeErrors = readScopeGenerationErrors(model);
  if (scopeErrors.length > 0) throw new Error(scopeErrors.join('\n'));
  // Contratos de /keel-docs presentes en el workspace: build los copia a docs/ del proyecto.
  model.docs = listKeelDocs(workspace, model.service.name);
  // El estado de partida de los escenarios (specs/<servicio>/fixtures.yaml): lo carga infra/reset-db.sh.
  model.fixtures = fixtures;
  return {
    model,
    stack: resolved,
    files: withFootprint(qualifyRootUsings(model.service.rootNamespace, GENERATORS.flatMap((generator) => generator.generate(model))))
  };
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
    generator: `keel-dotnet@${packageVersion()}`,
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
