// El CONTRATO FORMAL de la API (`openapi.yaml`), derivado del modelo neutral: el mismo documento para el servidor de
// keel-spring y el de keel-nest del mismo diseño, porque los dos sirven ese contrato.
//
// Hasta aquí el `openapi.yaml` solo existía si el diseñador pasaba `/keel-docs`, que lo escribe un LLM siguiendo una
// guía; sin él, el agente de pruebas deducía la forma de cada respuesta del DSL y de `mapping.md` y no podía asertar
// en STRICT. Lo pidieron tres corridas seguidas (asset-vault y catalog de keel-spring, catalog de keel-nest), y el
// primer ciclo de asset-vault en keel-nest fueron once rojos por un `revisions: []` que nadie esperaba.
//
// Todo sale de lo que ya deciden los módulos neutrales: la ruta, el status y dónde viaja la entrada (`api-contract`),
// las cotas de cada campo (`validationRules`), el cable de cada tipo y la forma del error y de la página (`wire`), el
// acceso de cada ruta (`access-plan`). Nada de un lenguaje: lo vigila `gen-neutral.test.js`.

import YAML from 'yaml';
import { requestShape, returnsLocation, locationTarget } from './api-contract.js';
import { accessRequirement, usesTokenProtocol } from './access-plan.js';
import { isPublicBucket } from './buckets.js';
import { IDEMPOTENCY_HEADER } from './request-idempotency.js';
import { WIRE_SHAPES } from './wire.js';
import { FRAMEWORK_ERRORS } from '../framework-errors.js';
import { effectiveErrorCode, idempotencyOutcomeCodes } from './declared-errors.js';
import {
  ETAG_HEADER,
  IF_MATCH_HEADER,
  conditionalWrite,
  conditionalWriteErrors,
  conditionalWritePolicy,
  returnsVersioned
} from './conditional-writes.js';
import { lifecycleContractClause } from './data-lifecycle.js';
import { HISTORY_CHANGES, HISTORY_CHANGE_FIELDS, HISTORY_ENTRY_FIELDS, historyContractClause, historyPersonalPaths } from './history.js';
import { guardedRootsWrittenBy, isStructuredComputed, INVARIANT_CONTRACT_CLAUSE } from './entity-checks.js';
import { BATCH_ITEM_STATUSES, BATCH_JOB_PARAM, batchContractClause, batchJobPaths, batchSuccessStatus } from './batch.js';
import { BATCH_JOB_STATUSES } from './batch-store.js';
import { sortParameterValues } from './pagination.js';

const API_KEY_HEADER = 'X-API-Key';
const OPENAPI_VERSION = '3.1.0';

/** ¿Hay contrato HTTP que derivar? Una capa api con alguna operación con ruta. */
export function usesOpenapi(model) {
  return Boolean(model.layersPresent?.api) && operationsWithRoute(model).length > 0;
}

function operationsWithRoute(model) {
  return (model.services ?? []).flatMap((service) => service.operations ?? []).filter((operation) => operation.route);
}

/** El documento como objeto (para los tests) — el orden de las claves es el que se escribe. */
export function openapiDocument(model) {
  const components = new Map();
  const schema = (name, build) => {
    if (!components.has(name)) {
      components.set(name, null);
      components.set(name, build());
    }
    return { $ref: `#/components/schemas/${name}` };
  };
  const context = { model, schema };

  const paths = {};
  for (const operation of operationsWithRoute(model)) {
    const full = `${model.api.routeBase}${operation.route.path}`;
    paths[full] ??= {};
    paths[full][operation.route.method.toLowerCase()] = operationObject(context, operation);
    // Un lote asíncrono (DSL 2.30, D8): las dos rutas de su trabajo, colgadas de la suya.
    if (operation.batch?.execution === 'async') {
      const jobPaths = batchJobPaths(full);
      paths[jobPaths.status] = { get: batchJobStatusObject(context, operation) };
      paths[jobPaths.results] = { get: batchJobResultsObject(context, operation) };
    }
  }

  schema('ErrorResponse', () => errorResponseSchema());
  const document = {
    openapi: OPENAPI_VERSION,
    info: {
      title: model.service.name,
      version: model.service.version,
      description: `${model.service.description ?? ''}`.trim() || undefined,
      'x-keel-derived': 'Derivado del diseño por el generador (keel-core/gen/openapi.js). No se edita: se regenera con build.'
    },
    // El host y el puerto son parámetro de despliegue, nunca dato de diseño (`SERVER_PORT`, 8080 por defecto en los dos).
    servers: [
      {
        url: '{baseUrl}',
        description: 'El host y el puerto son parámetro de despliegue, nunca dato de diseño.',
        variables: { baseUrl: { default: 'http://localhost:8080', description: 'Raíz del servicio desplegado.' } }
      }
    ],
    paths,
    components: { schemas: Object.fromEntries([...components.entries()].sort(([a], [b]) => a.localeCompare(b))) }
  };
  const schemes = securitySchemes(model);
  if (schemes) document.components.securitySchemes = schemes;
  // Sin capa security la API es abierta, y se dice: un documento sin `security` no distingue «abierta» de «nadie lo miró».
  else document.security = [];
  return prune(document);
}

/** El documento como YAML, determinista (sin timestamps): build lo escribe y un test lo compara. */
export function openapiYaml(model) {
  return YAML.stringify(openapiDocument(model), { lineWidth: 0 });
}

// ─── Operaciones ─────────────────────────────────────────────────────────────

function operationObject(context, operation) {
  const { model } = context;
  const shape = requestShape(operation);
  const inputs = (operation.bodyFields ?? []).filter((field) => !field.resolvedIdentity);
  const parameters = [];
  for (const param of operation.pathParams ?? []) {
    parameters.push({ name: param.name, in: 'path', required: true, schema: fieldSchema(context, param, { input: true }) });
  }
  if (!shape.asBody && !operation.multipart) {
    for (const field of inputs) {
      parameters.push({ name: field.name, in: 'query', required: Boolean(field.required), ...queryListStyle(field), schema: personalMark(queryListBound(fieldSchema(context, field, { input: true }), field), field), description: field.description ?? undefined });
    }
  }
  if (operation.paginated) {
    const pagination = model.pagination ?? {};
    parameters.push(
      { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
      { name: 'size', in: 'query', required: false, schema: { type: 'integer', minimum: 1, ...(pagination.maxSize ? { maximum: pagination.maxSize } : {}), ...(pagination.defaultSize ? { default: pagination.defaultSize } : {}) } }
    );
    // `sort` solo con `sortable` (DSL 2.32, U3): sin él todo `?sort=` es 400 y el contrato no lo ofrece. El historial
    // (DSL 2.29, D10) tiene un orden fijo y no lo declara nunca.
    if (!operation.historyOf && sortParameterValues(operation).length > 0) {
      parameters.push({
        name: 'sort',
        in: 'query',
        required: false,
        style: 'form',
        explode: true,
        schema: { type: 'array', items: { type: 'string', enum: sortParameterValues(operation) } },
        description: '`campo` o `campo,asc|desc`, repetido para ordenar por varios; sustituye al orden del diseño, y cualquier otro valor es 400.'
      });
    }
  }
  // La escritura condicional (api.concurrency, DSL 2.25): el ETag de la última lectura, obligatorio con `required`.
  if (conditionalWrite(model, operation)) {
    const required = conditionalWritePolicy(model) === 'required';
    parameters.push({
      name: IF_MATCH_HEADER,
      in: 'header',
      required,
      schema: { type: 'string' },
      description:
        'El ETag de la última lectura del recurso. Si ya no es el vigente, 412 y no se escribe nada' +
        (required ? '; sin él, 428.' : '; sin él, la escritura no compara.')
    });
  }
  if ((operation.idempotency ?? operation.batch?.idempotency)?.keySource === 'client-key') {
    parameters.push({ name: IDEMPOTENCY_HEADER, in: 'header', required: false, schema: { type: 'string' }, description: 'Clave de idempotencia: repetir la petición con la misma clave no la ejecuta dos veces.' });
  }

  const result = {
    operationId: operation.name,
    summary: operation.description ?? undefined,
    tags: [tagOf(model, operation)],
    parameters: parameters.length > 0 ? parameters : undefined,
    requestBody: requestBody(context, operation, inputs, shape),
    responses: responses(context, operation, inputs),
    security: operationSecurity(model, operation)
  };
  return result;
}

/** Una lista en la query viaja repitiendo el parámetro (DSL 2.32, D14; wire-contract.md § Entrada). */
function queryListStyle(field) {
  return field.list ? { style: 'form', explode: true } : {};
}

/** La lista de un `in` no puede ir vacía (D10): ausente no filtra, y vacía es 400. */
function queryListBound(schema, field) {
  return field.list && field.filter?.op === 'in' && schema?.type === 'array' && schema.minItems === undefined ? { ...schema, minItems: 1 } : schema;
}

function tagOf(model, operation) {
  return (model.services ?? []).find((service) => service.operations.includes(operation))?.entity ?? model.service.name;
}

function requestBody(context, operation, inputs, shape) {
  if (operation.multipart) {
    return {
      required: true,
      content: { 'multipart/form-data': { schema: objectSchema(context, inputs, { input: true }) } }
    };
  }
  if (!shape.asBody) return undefined;
  const name = `${capitalize(operation.name)}Request`;
  return {
    required: shape.bodyRequired,
    content: { 'application/json': { schema: context.schema(name, () => objectSchema(context, inputs, { input: true, nullableOptional: true })) } }
  };
}

function responses(context, operation, inputs) {
  const { model } = context;
  const result = {};
  // Un lote (DSL 2.30, wire-contract.md § Lotes): `per-item` responde siempre 207, y los dos modos con el resultado por
  // elemento. El output de la operación es void: lo que un generador ponga en su responseDto es lo de UN elemento.
  const batch = operation.batch;
  const perItem = batch?.atomicity === 'per-item';
  // Un lote asíncrono (D8) responde 202 con el trabajo y su URL: no procesa nada en la petición.
  const asynchronous = batch?.execution === 'async';
  const status = String(batchSuccessStatus(operation));
  const success = { description: successDescription(context.model, operation) };
  const dto = batch ? null : operation.responseDto;
  if (batch) success.content = { 'application/json': { schema: asynchronous ? batchJobSchema(context) : batchResponseSchema(context, operation) } };
  if (asynchronous) success.headers = { Location: { description: `URL del trabajo: ${batchJobPaths(operation.route.path).status}`, schema: { type: 'string' } } };
  if (dto && operation.route.status !== 204) {
    const item = context.schema(dto.name, () => dtoSchema(context, dto.fields));
    const body = operation.paginated ? pagedSchema(context, dto.name, item) : operation.returnsList ? { type: 'array', items: item } : item;
    success.content = { 'application/json': { schema: body } };
  }
  if (operation.historyOf) {
    const entry = historyEntrySchema(context, operation.historyOf);
    success.content = { 'application/json': { schema: pagedSchema(context, `${operation.historyOf}HistoryEntry`, entry) } };
  }
  if (!batch && returnsLocation(model, operation)) {
    const target = locationTarget(model, operation);
    success.headers = { Location: { description: `URL del recurso: ${target.path}`, schema: { type: 'string' } } };
  }
  // La versión del recurso (api.concurrency): fuerte, opaca, la que el cliente devuelve en If-Match.
  if (returnsVersioned(model, operation)) {
    success.headers = {
      ...(success.headers ?? {}),
      [ETAG_HEADER]: { description: 'La versión del recurso, fuerte y opaca: se devuelve tal cual en If-Match al escribir.', schema: { type: 'string' } }
    };
  }
  result[status] = success;

  const errors = new Map();
  const add = (http, code, description) => {
    const key = String(http);
    if (!errors.has(key)) errors.set(key, []);
    errors.get(key).push(code ? `\`${code}\`: ${description ?? ''}`.trim() : description);
  };
  const validated = inputs.length > 0 || (operation.pathParams ?? []).length > 0;
  if (batch) add(400, 'VALIDATION_ERROR', `el sobre del lote: '${batch.over}' ausente o con más de ${batch.maxItems} elementos.`);
  else if (validated) add(400, 'VALIDATION_ERROR', 'la entrada no cumple el contrato.');
  if (operation.optionalAuth && operationSecurity(model, operation)?.length) {
    // `level: optional` (DSL 2.27): sin credencial entra como anónima; solo una que no valida se rechaza, y no hay permiso que negar.
    add(401, 'UNAUTHENTICATED', 'la credencial no valida o caducó (sin credencial, la operación se ejecuta como anónima).');
  } else if (operationSecurity(model, operation)?.length) {
    add(401, 'UNAUTHENTICATED', 'sin credencial, o la credencial no valida.');
    add(403, 'ACCESS_DENIED', 'la credencial no tiene el permiso de esta operación.');
  }
  // Lo que el servidor responde sin que el diseño lo declare (framework-errors.md), con el code de ESTA operación.
  if (operation.multipart) {
    add(FRAMEWORK_ERRORS.fileTooLarge.http, effectiveErrorCode(model, FRAMEWORK_ERRORS.fileTooLarge), 'el archivo supera el tamaño máximo de su bucket.');
    const buckets = new Map((model.storage?.buckets ?? []).map((bucket) => [bucket.name, bucket]));
    const typed = (operation.bodyFields ?? []).some((field) => field.kind === 'fileUpload' && (buckets.get(field.bucket)?.allowedContentTypes ?? []).length > 0);
    if (typed) add(FRAMEWORK_ERRORS.unsupportedContentType.http, effectiveErrorCode(model, FRAMEWORK_ERRORS.unsupportedContentType), 'el archivo no es de ningún tipo que admita su bucket.');
  }
  const idempotency = operation.idempotency ?? operation.batch?.idempotency;
  if (idempotency && idempotency.guard !== 'natural-key') {
    // En un lote asíncrono (D13) la repetición durante la carrera espera a la ganadora y responde su trabajo: no hay 409 «en curso».
    const outcomes = [[FRAMEWORK_ERRORS.idempotencyRace, 'otra petición con la misma clave está en curso.'], [FRAMEWORK_ERRORS.idempotencyReuse, 'la misma clave con otro contenido.']];
    for (const [entry, what] of asynchronous ? outcomes.slice(1) : outcomes) {
      const row = idempotencyOutcomeCodes(model, entry).find((candidate) => candidate.operation === operation.name);
      if (row) add(entry.http, row.code, what);
    }
  }
  if (conditionalWrite(model, operation)) {
    const { failed, required } = conditionalWriteErrors(model);
    if (conditionalWritePolicy(model) === 'required') add(required.status, required.code, 'la petición no trae If-Match.');
    add(failed.status, failed.code, 'If-Match no es la versión vigente: otro escribió después de tu lectura.');
  }
  // La guarda del agregado (DSL 2.31, U1): un valor del servidor que rompería una invariante es un 422 de framework.
  if (!perItem && guardedRootsWrittenBy(model, operation).length > 0) {
    add(FRAMEWORK_ERRORS.invariantViolated.http, effectiveErrorCode(model, FRAMEWORK_ERRORS.invariantViolated), INVARIANT_CONTRACT_CLAUSE);
  }
  // En un lote por elemento ningún error del diseño es la respuesta: viaja en el resultado de su elemento (D1, D4).
  for (const code of perItem ? [] : operation.errors ?? []) {
    const error = (model.errors ?? []).find((candidate) => candidate.code === code);
    if (!error) continue;
    add(statusIn(error, operation.name), code, `${error.whenByOperation?.get(operation.name) ?? error.when}${readMissClause(operation, code)}`);
  }
  for (const [http, lines] of [...errors.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (result[http]) continue;
    result[http] = {
      description: lines.join('\n'),
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } }
    };
  }
  return result;
}

/**
 * La descripción de la respuesta de éxito. Un listado acotado (DSL 2.27, `reads`) lo dice: el cliente no puede
 * deducirlo de la forma, y la página y su total cuentan solo lo que el llamante puede ver.
 */
function successDescription(model, operation) {
  const parts = [operation.description ?? 'Éxito'];
  const read = operation.readScope;
  if (read && read.shape !== 'single') {
    parts.push(`Solo las filas del alcance del llamante (${read.block}.reads)${read.shape === 'page' ? ': el total y las páginas cuentan solo esas' : ''}.`);
  }
  // El ciclo de vida del dato (DSL 2.28): un borrado lógico o una restauración, con su ventana.
  const lifecycle = lifecycleContractClause(model, operation);
  if (lifecycle) parts.push(lifecycle);
  // El lote (DSL 2.30): qué falla solo su elemento, qué lo detiene y qué queda confirmado.
  const batch = batchContractClause(operation.batch);
  if (batch) parts.push(batch);
  // El historial (DSL 2.29): el orden fijo, qué casa con cada filtro y que la raíz se carga como su ficha.
  const history = historyContractClause(operation);
  if (history) parts.push(history);
  return parts.join('\n\n');
}

/**
 * Lo que añade `readMiss` (DSL 2.27) al error con el que sale una fila fuera del alcance: con `not-found`, el 404 de la
 * fila que no existe es también el de la que existe y es ajena (la respuesta no revela cuál); con `forbidden`, el error
 * declarado es el de la fila que existe y es ajena, siempre después del 404 de la que no existe.
 */
function readMissClause(operation, code) {
  const read = operation.readScope;
  if (!read || read.shape !== 'single') return '';
  if (read.readMiss === 'not-found' && code === read.notFound) {
    return ` También una fila que existe y está fuera del alcance del llamante (${read.block}.readMiss: not-found): la respuesta no revela cuál de las dos.`;
  }
  if (read.readMiss === 'forbidden' && code === read.error) {
    return ` La fila existe y está fuera del alcance del llamante (${read.block}.readMiss: forbidden); una que no existe sale antes con su 404.`;
  }
  return '';
}

/**
 * El status con el que ESTA operación declara un code. El mismo code puede ir con status distintos según la
 * operación (`statuses` es un Map status → operaciones); leerlo como un objeto por operación devolvía siempre
 * undefined y el contrato heredaba el status de la primera declaración (corrida de control del incremento 16:
 * TEMPLATE_NOT_FOUND salía 404 en requestNotification, que lo declara 422).
 */
function statusIn(error, operationName) {
  for (const [http, operations] of error.statuses ?? []) if (operations.includes(operationName)) return http;
  return error.http;
}

// ─── Esquemas ────────────────────────────────────────────────────────────────

/**
 * Un objeto de entrada: las cotas del diseño, y obligatorio lo que declara presencia. En un cuerpo JSON (`nullableOptional`),
 * un opcional admite también `null`, que el contrato del cable lee como «sin valor» (wire-contract.md § Nulos y § Listas):
 * salvo una lista, que nunca es null, y el opcional de un PATCH cuyo homónimo de la entidad es obligatorio
 * (`patchNotNull`), cuyo null es un 400. Sin esto el contrato decía que un `null` explícito no valía, y el servidor lo
 * aceptaba (design-gap de la sonda template-markers con Cognito, 2026-12-14).
 */
function objectSchema(context, fields, { input, nullableOptional = false }) {
  const properties = {};
  const required = [];
  for (const field of fields) {
    const schema = fieldSchema(context, field, { input });
    const nullable = nullableOptional && !field.required && !field.list && !field.patchNotNull;
    properties[field.wireName ?? field.name] = personalMark(nullable ? orNull(schema) : schema, field);
    if (field.required) required.push(field.wireName ?? field.name);
  }
  return { type: 'object', properties, required: required.length > 0 ? required : undefined };
}

/**
 * Un DTO de respuesta, en el orden de sus campos. Con nulos incluidos (lo de defecto) TODOS los campos viajan, así
 * que todos son `required` y los que pueden faltar admiten null; con `conventions.nulls: omit` solo son `required`
 * los que nunca faltan. Una lista nunca es null (`list-never-null`).
 */
function dtoSchema(context, fields) {
  const omitNulls = Boolean(context.model.service.omitNulls);
  const properties = {};
  const required = [];
  for (const field of fields) {
    const name = field.wireName ?? field.name;
    const nullable = mayBeNull(field);
    const plain = fieldSchema(context, field, { input: false });
    // El derivado estructurado (DSL 2.31, D4) lo calcula la entidad y nunca viene del cliente.
    const schema = isStructuredComputed(field.computed) ? { ...plain, readOnly: true } : plain;
    properties[name] = personalMark(nullable && !omitNulls ? orNull(schema) : schema, field);
    if (!omitNulls || !nullable) required.push(name);
  }
  return { type: 'object', properties, required: required.length > 0 ? required : undefined, additionalProperties: false };
}

function mayBeNull(field) {
  if (field.list) return false;
  if (field.kind === 'needDto') return true; // el dato ajeno puede faltar: lo dice el propio diseño (fallback, onMiss)
  // Un derivado estructurado (DSL 2.31: computed { sum, count }) lo calcula la entidad desde sus hijas y sin hijas vale 0:
  // nunca es null (design-gap de spring en purchase-orders rotada, 2026-12-14: el contrato lo declaraba anulable).
  if (isStructuredComputed(field.computed)) return false;
  return !(field.required || field.isId || field.generated);
}

function pagedSchema(context, dtoName, item) {
  return context.schema(`Paged${dtoName}`, () => {
    const types = { items: { type: 'array', items: item }, page: { type: 'integer' }, size: { type: 'integer' }, totalElements: { type: 'integer', format: 'int64' }, totalPages: { type: 'integer' } };
    return {
      type: 'object',
      properties: Object.fromEntries(WIRE_SHAPES.pagedResponse.map((name) => [name, types[name]])),
      required: [...WIRE_SHAPES.pagedResponse],
      additionalProperties: false
    };
  });
}

/**
 * La entrada del historial de una raíz (DSL 2.29, wire-contract.md § Historial). `before` y `after` llevan el valor con
 * las reglas del cable del campo que nombra `field`, así que su esquema es cualquier valor JSON. Las rutas personales de
 * esa raíz van en `x-personal-fields`: sus valores siguen el régimen de la raíz (se anonimizan o se borran con ella).
 */
function historyEntrySchema(context, root) {
  const change = context.schema('HistoryChange', () => {
    const types = {
      field: { type: 'string', description: 'La ruta del contrato: `price.amount`, `lines[<id>].quantity`.' },
      before: { description: 'El valor anterior con las reglas del cable de su campo; null si no había.' },
      after: { description: 'El valor nuevo con las reglas del cable de su campo; null si ya no hay.' }
    };
    return {
      type: 'object',
      properties: Object.fromEntries(HISTORY_CHANGE_FIELDS.map((name) => [name, types[name]])),
      required: [...HISTORY_CHANGE_FIELDS],
      additionalProperties: false
    };
  });
  return context.schema(`${root}HistoryEntry`, () => {
    const entity = (context.model.entities ?? []).find((candidate) => candidate.name === root);
    const personal = historyPersonalPaths(entity?.historyShape);
    const types = {
      at: { type: 'string', format: 'date-time', description: 'Cuándo se confirmó la escritura.' },
      author: { type: 'string', description: 'El sub del token, el cliente de la clave de API o `system` (`system:<correlationId>`) fuera de una petición.' },
      change: { type: 'string', enum: [...HISTORY_CHANGES] },
      changes: {
        type: 'array',
        items: change,
        description: 'Solo los campos que cambiaron; vacía en `deleted` y `restored`.',
        ...(personal.length > 0 ? { 'x-personal-fields': personal } : {})
      }
    };
    return {
      type: 'object',
      properties: Object.fromEntries(HISTORY_ENTRY_FIELDS.map((name) => [name, types[name]])),
      required: [...HISTORY_ENTRY_FIELDS],
      additionalProperties: false
    };
  });
}

/** El resumen de un lote o de un trabajo (DSL 2.30), compartido. */
function batchSummarySchema(context) {
  return context.schema('BatchSummary', () => ({
    type: 'object',
    properties: Object.fromEntries(WIRE_SHAPES.batchSummary.map((field) => [field, { type: 'integer', minimum: 0 }])),
    required: [...WIRE_SHAPES.batchSummary],
    additionalProperties: false
  }));
}

/**
 * El trabajo de un lote asíncrono (DSL 2.30, wire-contract.md § Lotes asíncronos), compartido por todas las operaciones:
 * su forma no depende de la operación.
 */
function batchJobSchema(context) {
  const summary = batchSummarySchema(context);
  return context.schema('BatchJob', () => {
    const types = {
      id: { type: 'string', format: 'uuid' },
      status: { type: 'string', enum: Object.values(BATCH_JOB_STATUSES) },
      summary,
      createdAt: { type: 'string', format: 'date-time' },
      finishedAt: { type: ['string', 'null'], format: 'date-time', description: 'null mientras el trabajo no termina.' }
    };
    return {
      type: 'object',
      properties: Object.fromEntries(WIRE_SHAPES.batchJob.map((field) => [field, types[field]])),
      required: [...WIRE_SHAPES.batchJob],
      additionalProperties: false
    };
  });
}

/** Las respuestas de error de las dos rutas del trabajo (D11): el 404 que no distingue lo ajeno de lo inexistente. */
function batchJobErrors(model, operation) {
  const error = (description) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } });
  const responses = {};
  if (operationSecurity(model, operation)?.length) {
    responses['401'] = error('`UNAUTHENTICATED`: sin credencial, o la credencial no valida.');
    responses['403'] = error('`ACCESS_DENIED`: la credencial no tiene el permiso de la operación del lote.');
  }
  responses[String(FRAMEWORK_ERRORS.batchJobNotFound.http)] = error(
    `\`${FRAMEWORK_ERRORS.batchJobNotFound.code}\`: el trabajo no existe, ya se purgó o lo creó otro llamante.`
  );
  return responses;
}

const jobParameter = () => ({ name: BATCH_JOB_PARAM, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });

/** `GET <ruta>/jobs/{jobId}`: el trabajo de un lote asíncrono, solo para quien lo creó (D11). */
function batchJobStatusObject(context, operation) {
  const { model } = context;
  return {
    operationId: `${operation.name}Job`,
    summary: `El trabajo de ${operation.name}: su estado y su resumen.`,
    tags: [tagOf(model, operation)],
    parameters: [jobParameter()],
    responses: {
      200: { description: 'El trabajo. Solo lo lee quien lo creó.', content: { 'application/json': { schema: batchJobSchema(context) } } },
      ...batchJobErrors(model, operation)
    },
    security: operationSecurity(model, operation)
  };
}

/** `GET <ruta>/jobs/{jobId}/results`: los resultados de los elementos intentados, paginados en orden de índice. */
function batchJobResultsObject(context, operation) {
  const { model } = context;
  const pagination = model.pagination ?? {};
  return {
    operationId: `${operation.name}JobResults`,
    summary: `Los resultados de los elementos intentados del trabajo de ${operation.name}, en orden de índice.`,
    tags: [tagOf(model, operation)],
    parameters: [
      jobParameter(),
      { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
      { name: 'size', in: 'query', required: false, schema: { type: 'integer', minimum: 1, ...(pagination.maxSize ? { maximum: pagination.maxSize } : {}), ...(pagination.defaultSize ? { default: pagination.defaultSize } : {}) } }
    ],
    responses: {
      200: {
        description: 'Una página de resultados, en orden de índice. Los elementos notAttempted de un trabajo aborted no salen: los cuenta su resumen.',
        content: { 'application/json': { schema: pagedSchema(context, `${capitalize(operation.name)}BatchItem`, batchItemSchema(context, operation)) } }
      },
      ...batchJobErrors(model, operation)
    },
    security: operationSecurity(model, operation)
  };
}

/** Un elemento del resultado de un lote de ESTA operación, con el `result` que declara `batch.output`. */
function batchItemSchema(context, operation) {
  const name = capitalize(operation.name);
  const fields = operation.batch.resultFields ?? [];
  const result = fields.length > 0 ? orNull(context.schema(`${name}ItemResult`, () => dtoSchema(context, fields))) : { type: 'null' };
  return context.schema(`${name}BatchItem`, () => {
    const types = {
      index: { type: 'integer', minimum: 0 },
      status: { type: 'string', enum: [...BATCH_ITEM_STATUSES] },
      result,
      error: { type: ['string', 'null'], description: 'El code del fallo del elemento.' },
      message: { type: ['string', 'null'] }
    };
    return {
      type: 'object',
      properties: Object.fromEntries(WIRE_SHAPES.batchItem.map((field) => [field, types[field]])),
      required: [...WIRE_SHAPES.batchItem],
      additionalProperties: false
    };
  });
}

/**
 * La respuesta de un lote (DSL 2.30, wire-contract.md § Lotes): el resumen, compartido, y los elementos de ESTA
 * operación, cuyo `result` es lo que declara `batch.output` (null si no declara nada o si el elemento no tuvo éxito).
 */
function batchResponseSchema(context, operation) {
  const name = capitalize(operation.name);
  const summary = batchSummarySchema(context);
  const item = batchItemSchema(context, operation);
  return context.schema(`${name}BatchResponse`, () => {
    const types = { summary, items: { type: 'array', items: item, description: 'Un resultado por elemento, en orden de índice.' } };
    return {
      type: 'object',
      properties: Object.fromEntries(WIRE_SHAPES.batchResponse.map((field) => [field, types[field]])),
      required: [...WIRE_SHAPES.batchResponse],
      additionalProperties: false
    };
  });
}

function errorResponseSchema() {
  const types = {
    timestamp: { type: 'string', format: 'date-time' },
    status: { type: 'integer' },
    error: { type: 'string' },
    code: { type: ['string', 'null'] },
    message: { type: 'string' },
    details: { type: ['array', 'null'], items: { type: 'string' } },
    correlationId: { type: ['string', 'null'] }
  };
  return {
    type: 'object',
    description: 'El cuerpo de error del contrato del cable: lleva siempre todos sus campos.',
    properties: Object.fromEntries(WIRE_SHAPES.errorResponse.map((name) => [name, types[name]])),
    required: [...WIRE_SHAPES.errorResponse]
  };
}

/** El esquema de un campo: el tipo como viaja por el cable y, en la entrada, sus cotas. */
function fieldSchema(context, field, { input }) {
  const element = elementSchema(context, field, { input });
  const described = field.description && !element.$ref ? { ...element, description: field.description } : element;
  if (field.list) {
    const items = input ? withRules(described, field.elementInputRules ?? []) : described;
    const array = { type: 'array', items };
    return input ? withRules(array, field.inputRules ?? [], { list: true }) : array;
  }
  return input ? withRules(described, field.inputRules ?? []) : described;
}

function elementSchema(context, field, { input }) {
  const { model } = context;
  switch (field.kind) {
    case 'enum': {
      const enumeration = (model.enums ?? []).find((candidate) => candidate.name === field.namedType);
      return enumeration
        ? context.schema(enumeration.name, () => ({ type: 'string', enum: enumeration.values.map((value) => value.literal), description: enumeration.description ?? undefined }))
        : { type: 'string' };
    }
    case 'composite': {
      const vo = (model.valueObjects ?? []).find((candidate) => candidate.name === field.namedType);
      // Con sus cotas también en la salida: el constructor del value object las hace cumplir siempre, así que el contrato
      // que las calla miente (G104, control de mailer-guard-mongo, 2026-12-10: TemplateVariableDeclaration sin maxLength).
      return vo ? context.schema(vo.name, () => objectSchema(context, vo.fields, { input: true })) : { type: 'object' };
    }
    case 'childDto': {
      const child = (model.childDtos ?? []).find((candidate) => candidate.entity === field.childEntity);
      return child ? context.schema(child.name, () => dtoSchema(context, child.fields)) : { type: 'object' };
    }
    case 'refDto': {
      const ref = refDtoOf(model, field);
      return ref ? context.schema(ref.name, () => dtoSchema(context, ref.fields)) : { type: 'object' };
    }
    case 'needDto':
      return dtoSchema(context, field.needFields ?? []);
    case 'fileUpload':
      return { type: 'string', format: 'binary' };
    default:
      return baseSchema(model, field, { input });
  }
}

/** La RefDto de un campo embebido: la variante recortada si el campo excluye algo, la completa si no. */
function refDtoOf(model, field) {
  const full = (model.refDtos ?? []).find((candidate) => candidate.entity === field.refEntity);
  const excluded = field.refExclude ?? [];
  if (excluded.length === 0 || !full) return full;
  const wanted = full.fields.filter((candidate) => !excluded.includes(candidate.name)).map((candidate) => candidate.name).join(',');
  return (model.refVariants ?? []).find((variant) => variant.entity === field.refEntity && variant.fields.map((candidate) => candidate.name).join(',') === wanted) ?? full;
}

/** El cable de cada tipo base (`WIRE_RULES`). */
function baseSchema(model, field, { input }) {
  switch (field.base) {
    case 'uuid':
      return { type: 'string', format: 'uuid' };
    case 'int':
      return { type: 'integer', format: 'int32' };
    case 'long':
      return { type: 'integer', format: 'int64' };
    case 'decimal':
      return { type: 'number', description: 'Decimal exacto: viaja con su escala y en notación plana (2.50, nunca 2.5 ni 1E-7).' };
    case 'boolean':
      return { type: 'boolean' };
    case 'timestamp':
      return { type: 'string', format: 'date-time', description: 'ISO-8601 en UTC con tres decimales y sufijo Z.' };
    case 'date':
      return { type: 'string', format: 'date' };
    case 'json':
      return { description: 'Valor JSON embebido (no una cadena escapada).' };
    case 'file':
      if (input) return { type: 'string', format: 'binary' };
      return isPublicBucket(model, field.bucket)
        ? { type: 'string', format: 'uri', description: `URL absoluta del objeto en el bucket público ${field.bucket}.` }
        : { type: 'string', description: `Referencia al objeto en el bucket ${field.bucket}.` };
    default:
      return { type: 'string' };
  }
}

/** Las reglas neutrales de entrada (`validationRules`) como palabras de JSON Schema. */
function withRules(schema, rules, { list = false } = {}) {
  if (schema.$ref) return schema;
  const out = { ...schema };
  for (const rule of rules) {
    if (rule.rule === 'notBlank') {
      out.minLength = Math.max(out.minLength ?? 0, 1);
      out.pattern ??= '\\S';
    } else if (rule.rule === 'notEmpty') {
      out.minItems = Math.max(out.minItems ?? 0, 1);
    } else if (rule.rule === 'size') {
      if (list) {
        if (rule.min != null) out.minItems = rule.min;
        if (rule.max != null) out.maxItems = rule.max;
      } else {
        if (rule.min != null) out.minLength = rule.min;
        if (rule.max != null) out.maxLength = rule.max;
      }
    } else if (rule.rule === 'pattern') {
      out.pattern = rule.regexp;
    } else if (rule.rule === 'min') {
      out.minimum = Number(rule.value);
    } else if (rule.rule === 'max') {
      out.maximum = Number(rule.value);
    } else if (rule.rule === 'digits') {
      out['x-keel-digits'] = { integer: rule.integer, fraction: rule.fraction };
    }
  }
  return out;
}

/**
 * Un dato personal del titular (DSL 2.28, `personal`) lo dice en el contrato con la extensión `x-personal`, para que un
 * consumidor sepa qué campos tratar como tales sin leer el diseño. Va en el esquema de la propiedad, junto a un `$ref` si
 * lo hay (OpenAPI 3.1 lo admite).
 */
function personalMark(schema, field) {
  return field.personal ? { ...schema, 'x-personal': true } : schema;
}

function orNull(schema) {
  if (schema.$ref) return { anyOf: [schema, { type: 'null' }] };
  if (typeof schema.type === 'string') return { ...schema, type: [schema.type, 'null'] };
  if (schema.type === undefined && !schema.enum) return schema; // sin tipo (json): ya admite null
  return { anyOf: [schema, { type: 'null' }] };
}

// ─── Seguridad ───────────────────────────────────────────────────────────────

function securitySchemes(model) {
  const security = model.layersPresent?.security ? model.security : null;
  if (!security || security.protocol === 'none') return null;
  if (usesTokenProtocol(security)) return { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } };
  if (security.protocol === 'api-key') return { apiKeyAuth: { type: 'apiKey', in: 'header', name: API_KEY_HEADER } };
  return null;
}

/**
 * Lo que exige la regla de la ruta (o la de por defecto): público → sin seguridad; `optional` (DSL 2.27) → la
 * alternativa vacía y el esquema (`[{}, {bearerAuth: []}]`: sin credencial o con una válida); si no, el esquema.
 */
function operationSecurity(model, operation) {
  const schemes = securitySchemes(model);
  if (!schemes) return undefined;
  const full = `${model.api.routeBase}${operation.route.path}`;
  const matcher = (model.security.matchers ?? []).find((candidate) => candidate.path === full && (!candidate.method || candidate.method === operation.route.method));
  const requirement = accessRequirement(matcher?.access ?? model.security.defaultRule);
  if (requirement.kind === 'public') return [];
  const scheme = Object.fromEntries(Object.keys(schemes).map((name) => [name, []]));
  return requirement.kind === 'optional' ? [{}, scheme] : [scheme];
}

// ─── Utilidades ──────────────────────────────────────────────────────────────

function capitalize(name) {
  return `${name[0].toUpperCase()}${name.slice(1)}`;
}

/** Sin claves `undefined`: el YAML no las escribe, pero un deepEqual sí las ve. */
function prune(value) {
  if (Array.isArray(value)) return value.map(prune);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, prune(item)]));
  }
  return value;
}

/**
 * El archivo que escribe build: `docs/openapi.yaml`, salvo que el diseñador haya pasado `/keel-docs` y el workspace
 * traiga el suyo (entonces build copia ese, que puede llevar ejemplos y prosa que este no tiene).
 */
export function derivedOpenapiFiles(model) {
  if (!usesOpenapi(model)) return [];
  if ((model.docs?.files ?? []).some((file) => file.path === 'openapi.yaml')) return [];
  return [{ path: 'docs/openapi.yaml', content: openapiYaml(model) }];
}
