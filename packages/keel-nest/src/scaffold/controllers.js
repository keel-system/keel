// Controladores REST: uno por grupo (el <Grupo>V1Controller de keel-spring), con la base de la API
// del diseño, y por cada operación con ruta un LECTOR generado que convierte la petición al mensaje
// del caso de uso y lo despacha por el UseCaseMediator.
//
// El lector es lo que en Spring hacen el binding y Bean Validation, en el MISMO orden, porque el
// orden decide qué error ve el cliente cuando hay más de uno:
//   1. los parámetros de ruta, convertidos a su tipo (un uuid mal formado es petición malformada);
//   2. el cuerpo, leído y convertido (malformada) y validado (Validation Error, «no supera»);
//   3. la query: el obligatorio ausente («Falta el parámetro»), convertida (malformada);
//   4. las restricciones de ruta y query (Validation Error, «viola restricciones declaradas»).
// Qué se valida sale de las reglas neutrales (inputValidation, keel-core/gen/constraints.js), las
// mismas que keel-spring escribe como anotaciones; dónde viaja cada campo y si el cuerpo es
// obligatorio, de keel-core/gen/api-contract.js. Sin class-validator: no vería los tipos del cable
// (Decimal, bigint) y sus decoradores tendrían que ir en los mensajes de la capa application.

import { requestShape, returnsLocation, locationTarget } from '@keel-system/keel-core/gen/api-contract';
import { commitsBeforeOutbound } from '@keel-system/keel-core/gen/outbound-boundary';
import { pageableDefaults } from '@keel-system/keel-core/gen/pagination';
import { DIRS, classPath, fieldImports, tsModule, tsdoc, tsString } from './render.js';
import { ENTRY_GATE_TS, MEDIATOR_TS } from './mediator.js';
import { entryGateAssignment, messageComponents, messagePath, returnTypeOf, isPartialUpdate } from './services.js';
import { historyResponseImport } from './history.js';
import { CONDITIONAL_REQUESTS_TS, carriesExpectedVersions, controllerLine, returnsVersioned } from './conditional-writes.js';
import { READ_SCOPES_TS, readScopeImport, readScopesMethod } from './read-scope.js';
import { PAGED_RESPONSE_TS, FILE_UPLOAD_TS } from './dtos.js';
import { MULTIPART_READING_TS } from './storage.js';
import { REQUEST_ERRORS_TS, REQUEST_READING_TS, ROUTES_TS, usesApi } from './rest-support.js';
import { CALLER_IDENTITY_TS, callerResolution } from './security.js';
import { controllerBatchCall, atomicTransaction } from './batch.js';
import { batchSuccessStatus } from '@keel-system/keel-core/gen/batch';
import { controllerBatchJobMethods, controllerKeyedBatchMethod, usesAsyncBatchJobs, usesBatchJobs, usesKeyedBatches } from './batch-jobs.js';
import { TRANSACTION_CONTEXT_TS } from './repositories.js';
import { TIMER_KINDS_TS, TIMER_STORE_TS, scheduleKindConstant } from './timer.js';
import { manualTriggerOf } from '@keel-system/keel-core/gen/timer-plan';

export const VALUE_READERS_TS = 'src/infrastructure/rest/value-readers.ts';
export const PAGEABLE_READING_TS = 'src/infrastructure/rest/pageable-reading.ts';
const CONTROLLERS_DIR = 'infrastructure/rest/controllers';

const BATCH_ITEM = 'item';

/** ¿Es la operación un lote asíncrono que se genera (DSL 2.30, fase B)? */
const isAsyncBatch = (model, operation) => operation.batch?.execution === 'async' && usesBatchJobs(model);

/** ¿Es la operación un lote síncrono con clave que se genera (DSL 2.30, D15)? */
const isKeyedBatch = (model, operation) => Boolean(operation.batch && operation.batch.execution !== 'async' && operation.batch.idempotency) && usesKeyedBatches(model);

const DECORATOR_BY_METHOD ={ GET: 'Get', POST: 'Post', PUT: 'Put', PATCH: 'Patch', DELETE: 'Delete' };

/** Los controladores con su archivo, para quien los registra (AppModule). */
export function controllerClasses(model) {
  if (!usesApi(model)) return [];
  return (model.services ?? [])
    .filter((service) => (service.operations ?? []).some((op) => op.route))
    .map((service) => ({ symbol: service.controllerClass, from: classPath(CONTROLLERS_DIR, service.controllerClass) }));
}

export function generate(model) {
  if (!usesApi(model)) return [];
  const files = [];
  for (const service of model.services ?? []) {
    const routed = (service.operations ?? []).filter((op) => op.route);
    if (routed.length > 0) files.push(renderController(model, service, routed));
  }
  if ((model.valueObjects ?? []).length > 0) files.push(valueReaders(model));
  // Los resultados de un trabajo de un lote asíncrono (DSL 2.30) se leen también por páginas.
  const pageable =
    usesAsyncBatchJobs(model) ||
    (model.services ?? []).some((service) =>
      (service.operations ?? []).some((operation) => operation.route && messageComponents(model, operation).some((c) => c.pageable))
    );
  if (pageable) files.push({ path: PAGEABLE_READING_TS, content: pageableReading() });
  files.push(routesFile(model));
  return files;
}

/**
 * La lectura del Pageable con la semántica del PageableHandlerMethodArgumentResolver de Spring Data,
 * que es indulgente a propósito: una página o un tamaño que no se pueden leer no son un 400 sino el
 * valor por defecto, una página negativa es la 0 y un tamaño por encima del tope es el tope.
 */
function pageableReading() {
  const body = `export interface PageableDefaults {
  readonly defaultSize: number;
  readonly maxSize: number;
  /** El orden del diseño (output.sort), si el cliente no pide uno. */
  readonly defaultSort?: readonly SortOrder[];
  /** Por qué puede ordenar el cliente (output.sortable): ruta del contrato → propiedad del adaptador. Sin él, ninguna. */
  readonly sortable?: Readonly<Record<string, string>>;
}

/**
 * \`?page=&size=&sort=campo,dir\` → Pageable. La página y el tamaño, como los lee Spring Data (indulgente); el orden,
 * contra \`sortable\` (DSL 2.32, D16), y lo que no ofrece es 400.
 */
export function readPageable(query: Record<string, unknown>, defaults: PageableDefaults): Pageable {
  const page = parseBounded(first(query['page']), Number.MAX_SAFE_INTEGER) ?? 0;
  let size = parseBounded(first(query['size']), defaults.maxSize) ?? defaults.defaultSize;
  if (size < 1) size = defaults.defaultSize;
  if (size > defaults.maxSize) size = defaults.maxSize;
  const sort = readSort(query['sort'], defaults.sortable ?? {});
  return { page, size, sort: sort ?? [...(defaults.defaultSort ?? [])] };
}

function first(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : undefined;
  return value == null ? undefined : String(value);
}

/**
 * Un entero con los límites de Spring Data: sin texto no hay valor (se usa el default); lo que no es
 * un entero de Java se lee como 0; negativo, 0; por encima del tope, el tope.
 */
function parseBounded(text: string | undefined, upper: number): number | null {
  if (text == null || text.trim() === '') return null;
  if (!/^[+-]?\\d+$/.test(text)) return 0;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed > 2147483647 || parsed < -2147483648) return 0;
  return parsed < 0 ? 0 : parsed > upper ? upper : parsed;
}

/**
 * Lee ?sort= (la referencia es readClientSort de keel-core): cada valor es campo o campo,asc|desc, con el campo en
 * sortable y la dirección en minúsculas; uno vacío, con más de una coma o con el mismo campo dos veces es 400. El orden
 * del cliente SUSTITUYE al del diseño (null: no pidió ninguno); el desempate por id lo añade el adaptador.
 */
function readSort(raw: unknown, sortable: Readonly<Record<string, string>>): SortOrder[] | null {
  const values = Array.isArray(raw) ? raw.map(String) : raw == null ? [] : [String(raw)];
  if (values.length === 0) return null;
  const orders: SortOrder[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const parts = value.split(',');
    const path = parts[0]!;
    const direction = parts[1] ?? 'asc';
    const property = Object.hasOwn(sortable, path) ? sortable[path] : undefined;
    if (parts.length > 2 || property == null || !(direction === 'asc' || direction === 'desc') || seen.has(path)) {
      throw new InvalidSortError(value);
    }
    seen.add(path);
    orders.push({ property, direction });
  }
  return orders;
}`;
  return tsModule(
    PAGEABLE_READING_TS,
    [
      { symbol: 'Pageable', from: 'src/domain/repository/page.ts', type: true },
      { symbol: 'SortOrder', from: 'src/domain/repository/page.ts', type: true },
      { symbol: 'InvalidSortError', from: REQUEST_ERRORS_TS }
    ],
    body
  );
}

/** Ruta del diseño (`/products/{id}`) en la sintaxis de Nest (`products/:id`). */
function nestPath(path) {
  return String(path).replace(/^\//, '').replace(/\{([^}]+)\}/g, ':$1');
}

// ─── Lectores de valores ────────────────────────────────────────────────────

/** Expresión del lector de un campo, en modo `json` (cuerpo) o `text` (ruta y query). */
export function readerOf(field, mode) {
  let element;
  if (field.kind === 'enum') element = `${mode}.enumOf(${field.elementTsType})`;
  else if (field.kind === 'composite') element = mode === 'json' ? `read${field.elementTsType}` : 'unreadableAsText';
  else {
    const base = { string: 'string', text: 'string', file: 'string', uuid: 'uuid', int: 'int', long: 'long', decimal: 'decimal', boolean: 'boolean', date: 'date', timestamp: 'timestamp', json: 'json' }[field.base] ?? 'string';
    element = `${mode}.${base}`;
  }
  // En la query, la lista lleva su nombre: es el detalle del 400 de una lista vacía (DSL 2.32, D10).
  return field.list ? (mode === 'text' ? `${mode}.listOf(${element}, ${tsString(field.name)})` : `${mode}.listOf(${element})`) : element;
}

/** Imports que necesita leer un campo: su tipo (enum, value object) y su lector de value object. */
export function readerImports(model, field) {
  const imports = fieldImports(model, field);
  if (field.kind === 'composite') imports.push({ symbol: `read${field.elementTsType}`, from: VALUE_READERS_TS });
  return imports;
}

export function valueReaders(model) {
  const imports = [
    { symbol: 'json', from: REQUEST_READING_TS },
    { symbol: 'valueObject', from: REQUEST_READING_TS }
  ];
  const functions = model.valueObjects.map((vo) => {
    imports.push({ symbol: vo.name, from: classPath(DIRS.valueObjects, vo.name) });
    const args = vo.fields.map((field) => {
      for (const imp of readerImports(model, field)) if (imp.symbol !== `read${vo.name}`) imports.push(imp);
      const read = `${readerOf(field, 'json')}(fields[${tsString(field.name)}])`;
      // Un campo obligatorio ausente llega como null y lo rechaza el constructor del value object.
      if (field.list) return `${read} ?? []`;
      return field.required ? `${read}!` : read;
    });
    return `/** ${vo.name} desde el cuerpo JSON: si su constructor lo rechaza, la petición es malformada. */
export function read${vo.name}(value: unknown): ${vo.name} | null {
  return valueObject(value, (fields) => new ${vo.name}(${args.join(', ')}));
}`;
  });
  return { path: VALUE_READERS_TS, content: tsModule(VALUE_READERS_TS, imports, functions.join('\n\n')) };
}

// ─── Controladores ──────────────────────────────────────────────────────────

function renderController(model, service, routed) {
  const file = classPath(CONTROLLERS_DIR, service.controllerClass);
  const imports = [
    { symbol: 'Controller', from: '@nestjs/common' },
    { symbol: 'Inject', from: '@nestjs/common' },
    { symbol: 'HttpCode', from: '@nestjs/common' },
    { symbol: 'Param', from: '@nestjs/common' },
    { symbol: 'Query', from: '@nestjs/common' },
    { symbol: 'Body', from: '@nestjs/common' },
    { symbol: 'UseCaseMediator', from: MEDIATOR_TS }
  ];
  const readers = [];
  const methods = routed.map((operation) => renderMethod(model, operation, imports, readers));
  // Con resolvedBy, la identidad del llamante se resuelve al recurso antes de despachar (callerResolution).
  const resolving = callerResolution(model) != null && routed.some((operation) => resolvesCaller(model, operation) || scopeResolvesCaller(model, operation));
  if (resolving) imports.push({ symbol: 'CallerIdentityResolver', from: CALLER_IDENTITY_TS });
  // El lote todo o nada (DSL 2.30) abre una transacción alrededor de sus despachos, que se unen a ella.
  const atomic = atomicTransaction(model) && routed.some((operation) => operation.batch?.atomicity === 'all-or-nothing' && !isKeyedBatch(model, operation));
  if (atomic) imports.push({ symbol: 'TransactionContext', from: TRANSACTION_CONTEXT_TS });
  const injected = [
    '@Inject(UseCaseMediator) private readonly mediator: UseCaseMediator',
    ...(resolving ? ['@Inject(CallerIdentityResolver) private readonly callerIdentity: CallerIdentityResolver'] : []),
    ...(atomic ? ['@Inject(TransactionContext) private readonly transactions: TransactionContext'] : []),
    // Los lotes asíncronos (DSL 2.30, fase B): el alta y las rutas del trabajo.
    ...(routed.some((operation) => isAsyncBatch(model, operation)) ? ['@Inject(BatchJobs) private readonly batchJobs: BatchJobs'] : []),
    // Los lotes síncronos con clave (DSL 2.30, D15).
    ...(routed.some((operation) => isKeyedBatch(model, operation)) ? ['@Inject(KeyedBatches) private readonly keyedBatches: KeyedBatches'] : []),
    // El disparo manual de un barrido (G53).
    ...(routed.some((operation) => manualTriggerOf(model, operation.name)) ? ['@Inject(TimerStore) private readonly timerStore: TimerStore'] : [])
  ];
  const constructor = injected.length === 1 ? `  constructor(${injected[0]}) {}` : `  constructor(\n    ${injected.join(',\n    ')}\n  ) {}`;
  const body = `${tsdoc(`Operaciones HTTP de ${service.controllerClass.replace(/V1Controller$/, '')}. Solo traduce: lee la petición, despacha el caso de uso y devuelve su resultado.`)}@Controller(${tsString(model.api.routeBase.replace(/^\//, ''))})
export class ${service.controllerClass} {
${constructor}

${methods.join('\n\n')}
}

${readers.join('\n\n')}`;
  return { path: file, content: tsModule(file, imports, body) };
}

function renderMethod(model, operation, imports, readers) {
  const route = operation.route;
  const decorator = DECORATOR_BY_METHOD[route.method];
  // G53: el endpoint de un barrido sobre el cronómetro no lo despacha; adelanta su tick (keel-core, timer-plan.js).
  if (manualTriggerOf(model, operation.name)) {
    imports.push(
      { symbol: decorator, from: '@nestjs/common' },
      { symbol: 'TimerStore', from: TIMER_STORE_TS },
      { symbol: 'TimerKinds', from: TIMER_KINDS_TS }
    );
    return `${tsdoc(operation.description, '  ')}  @${decorator}(${tsString(nestPath(route.path))})
  @HttpCode(${route.status})
  async ${operation.name}(): Promise<void> {
    // Disparo manual: el tick vence ya y lo ejecuta UNA réplica, sin esperarlo aquí; si ya corre una pasada, no arranca
    // otra (el mismo arriendo que el reloj).
    await this.timerStore.trigger(TimerKinds.${scheduleKindConstant(operation.name)});
  }`;
  }
  imports.push({ symbol: decorator, from: '@nestjs/common' }, { symbol: operation.messageClass, from: messagePath(operation) });
  const resultType = returnTypeOf(operation);
  if (operation.responseDto && !operation.batch) imports.push({ symbol: operation.responseDto.name, from: classPath(DIRS.dtos, operation.responseDto.name), type: true });
  if (operation.paginated) imports.push({ symbol: 'PagedResponse', from: PAGED_RESPONSE_TS, type: true });
  // La query de historial (DSL 2.29): la página de entradas de wire-contract.md.
  if (operation.historyOf) imports.push(historyResponseImport());
  // Un lote (DSL 2.30) responde BatchResponse (o el error del culpable), no el DTO de la operación.
  const batch = Boolean(operation.batch);
  const location = !batch && returnsLocation(model, operation);
  const readerName = `read${operation.messageClass}`;
  readers.push(renderReader(model, operation, readerName, imports));
  if (isAsyncBatch(model, operation)) {
    // Un lote asíncrono (DSL 2.30, fase B): el alta firma el TEXTO del cuerpo (D13) y lo guarda; las dos rutas del trabajo
    // cuelgan de la suya. El lector del sobre se exporta: el procesador lo vuelve a usar sobre lo guardado.
    return controllerBatchJobMethods(model, operation, { decorator, readerName, imports, doc: tsdoc(operation.description, '  ') });
  }
  if (isKeyedBatch(model, operation)) {
    // Un lote síncrono con clave (DSL 2.30, D15): el cuerpo como texto, la clave y la respuesta guardada en su trabajo.
    const itemReader = `read${operation.batch.itemType}`;
    imports.push({ symbol: itemReader, from: VALUE_READERS_TS });
    const message = 'envelope.message(item)';
    const dispatch = operation.batch.resultFields.length > 0
      ? `(item) => this.mediator.dispatch(${message})`
      : `async (item) => {
        await this.mediator.dispatch(${message});
        return null;
      }`;
    return controllerKeyedBatchMethod(model, operation, { decorator, readerName, itemReader, dispatch, imports, doc: tsdoc(operation.description, '  ') });
  }
  if (batch) return renderBatchMethod(model, operation, decorator, readerName, imports);

  const params = ['@Param() params: Record<string, string>', '@Query() query: Record<string, unknown>', '@Body() body: unknown'];
  // Lo que llama a la pasarela de pago, o encarga una activación HTTP y la deja esperando, va SIN transacción
  // abarcadora (commitsBeforeOutbound, keel-core): su garantía es registrar y confirmar ANTES de llamar, como en keel-spring.
  const dispatch = commitsBeforeOutbound(model, operation.name) ? 'dispatchWithoutTransaction' : 'dispatch';
  // La escritura condicional (api.concurrency): If-Match se lee ANTES que el lector, porque el 428 va antes que todo 400
  // (D3), y llega al lector, que lo estampa en el mensaje.
  const conditional = carriesExpectedVersions(model, operation);
  let extra = conditional ? ', expectedVersions' : '';
  let resolve = '';
  if (conditional) {
    imports.push({ symbol: 'Headers', from: '@nestjs/common' }, { symbol: 'readExpectedVersions', from: CONDITIONAL_REQUESTS_TS });
    params.push("@Headers('if-match') ifMatch: string | undefined");
    resolve = `${controllerLine(model)}\n`;
  }
  // La lectura acotada (DSL 2.27, D1): el ReadScope desde el token, antes del lector, que lo estampa en el mensaje. Con
  // resolvedBy, el dueño es la identidad ya resuelta al recurso, como en el resto del controlador.
  if (operation.readScope) {
    imports.push({ symbol: 'ReadScopes', from: READ_SCOPES_TS });
    const identity = scopeResolvesCaller(model, operation) ? 'await this.callerIdentity.resolve()' : '';
    resolve += `    const readScope = ReadScopes.${readScopesMethod(operation.readScope)}(${identity});\n`;
    extra += ', readScope';
  }
  let call = `this.mediator.${dispatch}(${readerName}(params, query, body${extra}))`;
  // Una subida: el cuerpo es multipart/form-data. Los campos simples se leen como los de la query (el
  // @RequestParam de keel-spring lee los dos) y los binarios llegan por su nombre de parte.
  const needsRequest = Boolean(location) || operation.multipart;
  if (operation.multipart) {
    imports.push({ symbol: 'readMultipart', from: MULTIPART_READING_TS });
    resolve += '    const form = await readMultipart(request);\n';
    call = `this.mediator.${dispatch}(${readerName}(params, { ...query, ...form.fields }, form.files${extra}))`;
  }
  if (resolvesCaller(model, operation)) {
    // La credencial del token es UNA de las del recurso (resolvedBy): el mensaje lleva su clave natural, o null
    // si no es de nadie (la precondición la responde la operación con el error que declare el diseño).
    const field = messageComponents(model, operation).find((component) => component.resolvedIdentity).name;
    const readArgs = operation.multipart ? '{ ...query, ...form.fields }, form.files' : 'query, body';
    resolve += `    const read = ${readerName}(params, ${readArgs}${extra});\n    const message = new ${operation.messageClass}({ ...read, ${field}: await this.callerIdentity.resolve(read.${field}) });\n`;
    call = `this.mediator.${dispatch}(message)`;
  }
  // Con escritura condicional el handler devuelve Versioned<T> (D6): la versión va al ETag y el valor al cuerpo.
  const versioned = returnsVersioned(model, operation);
  let statements;
  if (needsRequest) {
    imports.push({ symbol: 'Req', from: '@nestjs/common' }, { symbol: 'FastifyRequest', from: 'fastify', type: true });
    params.push('@Req() request: FastifyRequest');
  }
  if (location || versioned) {
    imports.push({ symbol: 'Res', from: '@nestjs/common' }, { symbol: 'FastifyReply', from: 'fastify', type: true });
    params.push('@Res({ passthrough: true }) reply: FastifyReply');
  }
  if (versioned) imports.push({ symbol: 'etagOf', from: CONDITIONAL_REQUESTS_TS });
  const answer = versioned
    ? `    const versioned = await ${call};\n    void reply.header('ETag', etagOf(versioned.version));\n    const response = versioned.value;`
    : `    const response = await ${call};`;
  if (location) {
    imports.push({ symbol: 'locationOf', from: ROUTES_TS });
    const target = locationTarget(model, operation);
    const value = target.param ? `params[${tsString(target.param)}]` : 'response.id';
    statements = `${answer}
    // 201 con la ruta que LEE el recurso creado (keel-core/gen/api-contract.js).
    void reply.header('Location', locationOf(request, ${tsString(target.path)}, ${value}));
    return response;`;
  } else if (versioned) {
    statements = `${answer}\n    return response;`;
  } else {
    statements = resultType ? `    return ${call};` : `    await ${call};`;
  }
  imports.push({ symbol: 'HttpCode', from: '@nestjs/common' });
  return `${tsdoc(operation.description, '  ')}  @${decorator}(${tsString(nestPath(route.path))})
  @HttpCode(${route.status})
  async ${operation.name}(${params.join(', ')}): Promise<${resultType ?? 'void'}> {
${resolve}${statements}
  }`;
}

/**
 * El método de un lote (DSL 2.30): el lector lee el SOBRE y devuelve los elementos sin leer y cómo construir el mensaje de
 * cada uno; el bucle (batch.ts) los lee, valida y despacha uno a uno. Un lote por elemento responde siempre 207; uno todo
 * o nada, su successStatus o el error del culpable, con el status que lleva.
 */
function renderBatchMethod(model, operation, decorator, readerName, imports) {
  const params = ['@Param() params: Record<string, string>', '@Query() query: Record<string, unknown>', '@Body() body: unknown'];
  const itemType = operation.batch.itemType;
  imports.push({ symbol: `read${itemType}`, from: VALUE_READERS_TS });
  const answer = controllerBatchCall(model, operation, {
    envelope: `${readerName}(params, query, body)`,
    reader: `read${itemType}`,
    imports
  });
  if (answer.reply) {
    imports.push({ symbol: 'Res', from: '@nestjs/common' }, { symbol: 'FastifyReply', from: 'fastify', type: true });
    params.push('@Res({ passthrough: true }) reply: FastifyReply');
  }
  return `${tsdoc(operation.description, '  ')}  @${decorator}(${tsString(nestPath(operation.route.path))})
  @HttpCode(${answer.status})
  async ${operation.name}(${params.join(', ')}): Promise<${answer.returnType}> {
${answer.statements}
  }`;
}

/** Las reglas de un campo como literal TypeScript (datos neutrales de keel-core). */
function rulesLiteral(rules) {
  const value = (v) => (typeof v === 'string' ? tsString(v) : JSON.stringify(v));
  return `[${rules.map((rule) => `{ ${Object.entries(rule).map(([key, v]) => `${key}: ${value(v)}`).join(', ')} }`).join(', ')}]`;
}

// El nombre de la variable local de un campo en el lector de su operación. Un campo que se llama como un
// parámetro o una variable del propio lector (`params`, `query`, `body`, `fields`, `files`, la página) o como
// lo que importa (`text`, `json`…) lo redeclaraba: `Article.body` de conduit no compilaba (ts-check, DSL 2.23).
// El sufijo `_` no choca con nada, porque el DSL no admite `_` en el nombre de un campo.
const READER_RESERVED = new Set(['params', 'query', 'body', 'fields', 'files', 'page', 'size', 'text', 'json',
  'bodyObject', 'requireParameter', 'requirePart', 'readPageable', 'CallerIdentity', 'EntryGate', 'Violations']);
function readerLocal(name) {
  return READER_RESERVED.has(name) ? `${name}_` : name;
}

function renderReader(model, operation, name, imports) {
  const local = readerLocal;
  const shape = requestShape(operation);
  // Una subida no tiene cuerpo JSON: sus campos simples vienen del formulario, mezclados con la query.
  const asBody = shape.asBody && !operation.multipart;
  const bodyRequired = shape.bodyRequired;
  const components = messageComponents(model, operation);
  const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));
  const partial = isPartialUpdate(operation);
  const used = new Set();
  const use = (symbol) => used.add(symbol);
  const lines = [];
  const assigns = [];
  const pathChecks = [];
  const bodyChecks = [];
  const queryChecks = [];
  const missing = [];

  // 1. Ruta.
  for (const param of operation.pathParams ?? []) {
    for (const imp of readerImports(model, param)) imports.push(imp);
    use('text');
    lines.push(`  const ${local(param.name)} = ${readerOf(param, 'text')}(params[${tsString(param.name)}]);`);
    // En la ruta la presencia no dice nada: el segmento existe o la ruta no casa.
    const rules = (param.inputValidation ?? []).filter((rule) => !['notNull', 'notBlank', 'notEmpty'].includes(rule.rule));
    if (rules.length > 0) pathChecks.push(`    .check(${tsString(`${operation.name}.${param.name}`)}, ${local(param.name)}, ${rulesLiteral(rules)})`);
  }

  // 2. Cuerpo.
  if (asBody) {
    use('bodyObject');
    lines.push(`  const fields = bodyObject(body, ${bodyRequired});`);
  }
  for (const component of components) {
    if (fromPath.has(component.name)) continue;
    if (component.resolvedIdentity) continue;
    // El binario se lee de su parte, en SU posición: Spring resuelve los argumentos en orden, así que una parte
    // que falta se descubre antes que un parámetro posterior y antes de validar ninguna restricción.
    if (component.file) {
      if (operation.multipart) missing.push({ part: component.name, required: Boolean(component.required) });
      continue;
    }
    // La página no es un campo del diseño: la leen las líneas de abajo.
    if (component.pageable) continue;
    // El elemento de un lote (DSL 2.30): el sobre trae la LISTA sin leer, y solo se validan su presencia y su maxItems
    // (las reglas de la lista); cada elemento lo lee y valida el bucle, para que uno mal formado sea su resultado (D3).
    if (component.batchItem) {
      for (const imp of readerImports(model, component)) imports.push(imp);
      const over = operation.bodyFields.find((field) => field.name === operation.batch.over);
      use('json');
      lines.push(`  const ${local(over.name)} = json.listOf<unknown>((value) => value)(fields[${tsString(over.name)}]);`);
      if ((over.inputValidation ?? []).length > 0) bodyChecks.push(`    .check(${tsString(over.name)}, ${local(over.name)}, ${rulesLiteral(over.inputValidation)})`);
      continue;
    }
    if (operation.paginated && ['page', 'size'].includes(component.name) && !operation.bodyFields.some((f) => f.name === component.name)) continue;
    for (const imp of readerImports(model, component)) imports.push(imp);
    // El null de un PATCH sobre un campo que el dominio exige no vacía nada: es un 400 (keel-core/gen/model.js,
    // derivePatchNotNull). Solo cuando viene: `Violations.check` no mira un ausente (undefined).
    const rules = component.patchNotNull ? [{ rule: 'notNull' }, ...(component.inputValidation ?? [])] : component.inputValidation ?? [];
    // Las de cada elemento de una lista (keel-core/gen, elementValidationRules): las del contenedor solo dicen cuántos.
    const each = component.list ? component.elementInputValidation ?? [] : [];
    if (asBody) {
      use('json');
      const read = `${readerOf(component, 'json')}(fields[${tsString(component.name)}])`;
      // La lista opcional también: ausente es «no tocar» y null o [] la vacían (list-never-null, keel-core/gen/wire.js).
      const threeState = partial && !component.required;
      lines.push(threeState
        ? `  const ${local(component.name)} = ${tsString(component.name)} in fields ? ${read} : undefined;`
        : `  const ${local(component.name)} = ${read};`);
      if (rules.length > 0) bodyChecks.push(`    .check(${tsString(component.name)}, ${local(component.name)}, ${rulesLiteral(rules)})`);
      if (each.length > 0) bodyChecks.push(`    .checkEach(${tsString(component.name)}, ${local(component.name)}, ${rulesLiteral(each)})`);
    } else {
      use('text');
      if (component.required) {
        use('requireParameter');
        missing.push(component.name);
      }
      lines.push(`  const ${local(component.name)} = ${readerOf(component, 'text')}(query[${tsString(component.name)}]);`);
      if (rules.length > 0) queryChecks.push(`    .check(${tsString(`${operation.name}.${component.name}`)}, ${local(component.name)}, ${rulesLiteral(rules)})`);
      if (each.length > 0) queryChecks.push(`    .checkEach(${tsString(`${operation.name}.${component.name}`)}, ${local(component.name)}, ${rulesLiteral(each)})`);
    }
  }

  // La paginación con persistencia: el Pageable de Spring Data (página, tamaño y orden), con el orden
  // por defecto del diseño cuando el cliente no pide uno.
  if (components.some((component) => component.pageable)) {
    imports.push({ symbol: 'readPageable', from: PAGEABLE_READING_TS });
    // El tamaño por defecto, el tope y el orden del diseño: keel-core/gen/pagination.js.
    const { defaultSize, maxSize, defaultSort: order } = pageableDefaults(model, operation);
    const defaults = [`defaultSize: ${defaultSize}`, `maxSize: ${maxSize}`];
    if (order.length > 0) {
      defaults.push(`defaultSort: [${order.map((c) => `{ property: ${tsString(c.property)}, direction: ${tsString(c.direction)} }`).join(', ')}]`);
    }
    // Lo que el cliente puede pedir en ?sort= (DSL 2.32): ruta del contrato → propiedad del adaptador. Sin sortable, nada.
    const sortable = operation.sortable ?? [];
    if (sortable.length > 0) defaults.push(`sortable: { ${sortable.map((entry) => `${tsString(entry.path)}: ${tsString(entry.property)}`).join(', ')} }`);
    lines.push(`  const pageable = readPageable(query, { ${defaults.join(', ')} });`);
  } else if (operation.paginated) {
    // La paginación sin persistencia: dos enteros de la query con sus defaults (también con cuerpo).
    use('text');
    lines.push(`  const page = text.int(query['page']) ?? 0;`);
    lines.push(`  const size = text.int(query['size']) ?? ${model.pagination?.defaultSize ?? 20};`);
  }

  for (const component of components) {
    let value;
    if (component.resolvedIdentity) {
      // La estampa el servidor desde la credencial (security.authentication.callerIdentity), nunca el
      // cuerpo: quien hace la petición no elige en nombre de quién actúa. Con `level: optional` (DSL 2.27), sin token
      // no hay identidad: resolveOptional() da null en vez de lanzar.
      value = operation.optionalAuth ? 'CallerIdentity.resolveOptional()' : 'CallerIdentity.resolve()';
      imports.push({ symbol: 'CallerIdentity', from: CALLER_IDENTITY_TS });
    } else if (component.file) {
      // El binario, por su nombre de parte. Uno vacío llega null, como el MultipartFile vacío de keel-spring.
      value = component.required ? `${local(component.name)}!` : local(component.name);
    } else if (component.pageable) {
      // La variable la escribe el propio lector (`const pageable = readPageable(...)`): no lleva sufijo.
      value = component.name;
    } else if (component.batchItem) {
      // El elemento lo pasa el bucle a la función que construye su mensaje.
      value = BATCH_ITEM;
    } else if (partial && asBody && !fromPath.has(component.name) && !component.required) {
      // En un PATCH el opcional del cuerpo llega tal cual: undefined (ausente) conserva y null vacía.
      value = local(component.name);
    } else if (component.list) {
      value = `${local(component.name)} ?? []`;
    } else if (component.required && !component.initializer) {
      value = `${local(component.name)}!`;
    } else {
      value = local(component.name);
    }
    assigns.push(`    ${component.name}: ${value}`);
  }

  // El orden de Spring: ruta convertida, cuerpo leído y validado, query presente y convertida, y
  // las restricciones de ruta y query al final.
  const ordered = [];
  if (operation.multipart) {
    imports.push({ symbol: 'FileUpload', from: FILE_UPLOAD_TS, type: true });
    ordered.push('  const files = body as Readonly<Record<string, FileUpload | null>>;');
  }
  const pathLines = lines.filter((line) => (operation.pathParams ?? []).some((p) => line.startsWith(`  const ${local(p.name)} =`)));
  const otherLines = lines.filter((line) => !pathLines.includes(line));
  ordered.push(...pathLines);
  if (asBody) {
    ordered.push(...otherLines);
    if (bodyChecks.length > 0) {
      use('Violations');
      ordered.push(`  new Violations('body')\n${bodyChecks.join('\n')}\n    .throwIfAny();`);
    }
  } else {
    for (const entry of missing) {
      if (typeof entry === 'string') ordered.push(`  requireParameter(query, ${tsString(entry)});`);
      else if (entry.required) {
        imports.push({ symbol: 'requirePart', from: MULTIPART_READING_TS });
        ordered.push(`  const ${local(entry.part)} = requirePart(files, ${tsString(entry.part)});`);
      } else ordered.push(`  const ${local(entry.part)} = files[${tsString(entry.part)}] ?? null;`);
    }
    ordered.push(...otherLines);
  }
  const paramChecks = [...pathChecks, ...queryChecks];
  if (paramChecks.length > 0) {
    use('Violations');
    ordered.push(`  new Violations('params')\n${paramChecks.join('\n')}\n    .throwIfAny();`);
  }
  for (const symbol of used) imports.push({ symbol, from: REQUEST_READING_TS });

  // La puerta, si el mensaje la lleva (keel-core/gen/entry-gates.js): por aquí entra siempre por HTTP.
  const gate = entryGateAssignment(model, operation.name, 'HTTP');
  if (gate) {
    imports.push({ symbol: 'EntryGate', from: ENTRY_GATE_TS });
    assigns.push(`    ${gate}`);
  }
  // La versión esperada (api.concurrency): la leyó el controlador de If-Match antes que nada.
  const conditional = carriesExpectedVersions(model, operation);
  if (conditional) assigns.push('    expectedVersions');
  // El alcance de la lectura (DSL 2.27): lo construyó el controlador desde el token.
  if (operation.readScope) {
    imports.push(readScopeImport());
    assigns.push('    readScope');
  }
  const construct = assigns.length > 0 ? `new ${operation.messageClass}({\n${assigns.join(',\n')}\n  })` : `new ${operation.messageClass}()`;
  const versions = (conditional ? ', expectedVersions: readonly number[] | null' : '') + (operation.readScope ? ', readScope: ReadScope' : '');
  if (operation.batch) {
    // El sobre de un lote (DSL 2.30): los elementos sin leer y el mensaje de UNO, con todo lo demás ya leído y estampado.
    const over = operation.batch.over;
    const itemType = operation.batch.itemType;
    const envelope = `{ readonly ${over}: readonly unknown[]; readonly message: (${BATCH_ITEM}: ${itemType}) => ${operation.messageClass} }`;
    return `/** Lee el sobre del lote ${operation.route.method} ${operation.route.path} (${operation.name}): los elementos, sin leer, y el mensaje de cada uno. */
${isAsyncBatch(model, operation) ? 'export ' : ''}function ${name}(params: Record<string, string>, query: Record<string, unknown>, body: unknown): ${envelope} {
${ordered.join('\n')}${ordered.length > 0 ? '\n' : ''}  return {
    ${over}: ${local(over)} ?? [],
    message: (${BATCH_ITEM}: ${itemType}) =>
      ${construct.replace(/\n/g, '\n    ')}
  };
}`;
  }
  return `/** Lee ${operation.route.method} ${operation.route.path} (${operation.name}) al mensaje de su caso de uso. */
function ${name}(params: Record<string, string>, query: Record<string, unknown>, body: unknown${versions}): ${operation.messageClass} {
${ordered.join('\n')}${ordered.length > 0 ? '\n' : ''}  return ${construct};
}`;
}

// ─── La tabla de rutas ──────────────────────────────────────────────────────

function routesFile(model) {
  const rows = [];
  for (const service of model.services ?? []) {
    for (const operation of service.operations ?? []) {
      if (!operation.route) continue;
      const { asBody, bodyRequired } = requestShape(operation);
      const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));
      const query = asBody
        ? []
        : messageComponents(model, operation)
            .filter((c) => !fromPath.has(c.name) && !c.resolvedIdentity && !c.file)
            // El Pageable viaja como los tres parámetros de Spring Data; el historial (DSL 2.29, D10) no admite `sort`.
            // `sort` solo con sortable (DSL 2.32, U3).
            .flatMap((c) => (c.pageable ? ((operation.sortable ?? []).length > 0 ? ['page', 'size', 'sort'] : ['page', 'size']) : [c.name]));
      rows.push(
        `  { operation: ${tsString(operation.name)}, method: ${tsString(operation.route.method)}, path: ${tsString(`${model.api.routeBase}${operation.route.path}`)}, ` +
          `status: ${batchSuccessStatus(operation)}, location: ${operation.batch?.execution === 'async' || returnsLocation(model, operation)}, query: [${query.map(tsString).join(', ')}], ` +
          `body: ${asBody ? (bodyRequired ? "'required'" : "'optional'") : 'null'} }`
      );
    }
  }
  const body = `/**
 * El contrato HTTP del servicio como DATOS: una fila por operación con ruta. Lo usa el filtro de
 * errores para distinguir un 404 (el camino no existe) de un 405 (existe con otro método), y lo
 * compara con keel-spring el test de paridad del contrato.
 */
export interface RouteContract {
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly location: boolean;
  readonly query: readonly string[];
  readonly body: 'required' | 'optional' | null;
}

export const ROUTES: readonly RouteContract[] = [
${rows.join(',\n')}
];

const PATTERNS = ROUTES.map((route) => ({
  method: route.method,
  pattern: new RegExp(\`^\${route.path.split(/\\{[^}]+\\}/).map(escapeRegExp).join('[^/]+')}/?$\`)
}));

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
}

/** ¿El camino de la URL existe con OTRO método (405) y no con este? */
export function allowsOtherMethod(method: string, url: string): boolean {
  const path = url.split('?')[0] ?? url;
  const matching = PATTERNS.filter((route) => route.pattern.test(path));
  return matching.length > 0 && !matching.some((route) => route.method === method.toUpperCase());
}

/**
 * URL absoluta de \`Location\`: el esquema y el host de la petición, y la plantilla de la ruta de
 * lectura expandida con el valor (como ServletUriComponentsBuilder.fromCurrentContextPath()).
 */
export function locationOf(request: FastifyRequest, template: string, value: unknown): string {
  return \`\${request.protocol}://\${request.host}\${template.replace(/\\{[^}]+\\}/, encodeURIComponent(String(value)))}\`;
}`;
  return { path: ROUTES_TS, content: tsModule(ROUTES_TS, [{ symbol: 'FastifyRequest', from: 'fastify', type: true }], body) };
}

/** ¿Construye el dueño de una lectura acotada con la identidad resuelta contra varias credenciales (resolvedBy)? */
function scopeResolvesCaller(model, operation) {
  return operation.readScope?.kind === 'ownership' && callerResolution(model) != null;
}

/** ¿La operación recibe la identidad del llamante y el diseño la resuelve contra varias credenciales? */
function resolvesCaller(model, operation) {
  return callerResolution(model) != null && messageComponents(model, operation).some((component) => component.resolvedIdentity);
}
