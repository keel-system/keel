// Los endpoints REST: uno por operación con ruta, agrupados en un archivo por grupo (el <Grupo>V1Controller de
// keel-spring), y por cada uno un LECTOR generado que convierte la petición al mensaje del caso de uso y lo
// despacha por el IUseCaseMediator. La tabla ApiRoutes es el ÚNICO mapa de rutas: de ella se registran todos los
// endpoints, y es lo que compara con keel-spring el test de paridad del contrato.
//
// El lector es lo que en Spring hacen el binding y Bean Validation, en el MISMO orden, porque el orden decide qué
// error ve el cliente cuando hay más de uno (el mismo que el de keel-nest):
//   1. los parámetros de ruta, convertidos a su tipo (un uuid mal formado es petición malformada);
//   2. el cuerpo, leído y convertido (malformada) y validado (Validation Error, «no supera»);
//   3. la query: el obligatorio ausente («Falta el parámetro»), convertida (malformada);
//   4. las restricciones de ruta y query (Validation Error, «viola restricciones declaradas»).
// Qué se valida sale de las reglas neutrales (inputValidation, keel-core/gen/constraints.js); dónde viaja cada
// campo y si el cuerpo es obligatorio, de keel-core/gen/api-contract.js.
//
// La identidad del llamante (security.authentication.callerIdentity) NO se lee de la petición: el campo lo estampa el
// lector con CallerIdentity.Resolve(), desde la credencial que validó el middleware de seguridad.
//
// Una SUBIDA (capa storage, incremento 13g) es multipart/form-data: el lector lee primero el formulario con
// MultipartReading (Api/Rest; 415, 413 y FILE_UNREADABLE antes de convertir nada, como el DispatcherServlet de Spring),
// después la ruta, y los campos y las partes en su orden, que es el de los argumentos del controlador de keel-spring.

import { requestShape, returnsLocation, locationTarget } from '@keel-system/keel-core/gen/api-contract';
import { commitsBeforeOutbound } from '@keel-system/keel-core/gen/outbound-boundary';
import { csFile, csLocal, csMember, csString, fieldUsings, located, namespaceOf, xmlDoc } from './render.js';
import { componentType, entryGateAssignment, isPartialUpdate, isThreeState, messageComponents, messageNamespace } from './services.js';
import { restNamespace, usesApi } from './rest-support.js';
import { repositoriesNamespace } from './repositories.js';
import { pageableDefaults } from '@keel-system/keel-core/gen/pagination';
import { callerResolution, securityNamespace } from './security.js';
import { EXPECTED_VERSIONS, carriesExpectedVersions, readerLine, returnsVersioned } from './conditional-writes.js';
import { READ_SCOPE_PROPERTY, readScopeStamp } from './read-scope.js';
import { BATCH_ITEM_COMPONENT } from './batch.js';
import { batchJobEndpoints, batchJobRouteRows, isAsyncBatch, isKeyedBatch, missingKeyGuard } from './batch-jobs.js';
import { batchSuccessStatus } from '@keel-system/keel-core/gen/batch';
import { scheduleKindConstant, timerNamespace } from './timer.js';
import { manualTriggerOf } from '@keel-system/keel-core/gen/timer-plan';

// Los tipos base que en C# son tipos de VALOR: un ausente se escribe `T?` (Nullable<T>), no una referencia nula.
const VALUE_BASES = new Set(['int', 'long', 'decimal', 'boolean', 'uuid', 'date', 'timestamp', 'json']);

// El lector de texto (ruta y query) de cada tipo base.
const TEXT_READERS = { string: 'String', text: 'String', file: 'String', uuid: 'Uuid', int: 'Int', long: 'Long', decimal: 'Decimal', boolean: 'Bool', date: 'Date', timestamp: 'Timestamp', json: 'Json' };

// Los nombres que usa el propio lector: un campo del diseño que se llame igual se renombra.
const READER_LOCALS = new Set(['httpRequest', 'requestFields', 'bodyChecks', 'paramChecks']);

/** ¿Es el campo un tipo de valor de C# (int, decimal, Guid, un enum…)? */
export function isValueType(field) {
  if (field.kind === 'enum') return true;
  if (field.kind === 'composite') return false;
  return VALUE_BASES.has(field.base);
}

/** ¿Se puede servir la operación? Un binario solo viaja en una subida (multipart). */
export function servedOperation(operation) {
  if (!operation.route) return false;
  return operation.multipart || !messageComponents(operation).some((component) => component.file);
}

/** Cómo viaja la entrada: la de keel-core (api-contract), salvo que una subida no lleva cuerpo JSON. */
function shapeOf(operation) {
  const { asBody, bodyRequired } = requestShape(operation);
  return operation.multipart ? { asBody: false, bodyRequired: false } : { asBody, bodyRequired };
}

/** Las operaciones con ruta que se sirven, con su grupo. */
export function servedRoutes(model) {
  return (model.services ?? []).flatMap((service) => (service.operations ?? []).filter(servedOperation).map((operation) => ({ service, operation })));
}

/** El nombre de la clase de endpoints de un grupo: ProductV1Controller → ProductV1Endpoints. */
export function endpointsClass(service) {
  return service.controllerClass.replace(/Controller$/, 'Endpoints');
}

export function generate(model) {
  if (!usesApi(model)) return [];
  const files = [];
  for (const service of model.services ?? []) {
    const served = (service.operations ?? []).filter(servedOperation);
    if (served.length > 0) files.push(renderEndpoints(model, service, served));
  }
  files.push(routesFile(model));
  return files;
}

// ─── Lectores de valores ────────────────────────────────────────────────────────────────────────

/** El nombre del local C# de un componente, sin chocar con los del propio lector. */
function localOf(component) {
  const local = csLocal(component.name);
  return READER_LOCALS.has(local) ? `${local}Value` : local;
}

/**
 * La expresión que lee UN valor de un objeto JSON (`source`, un JsonElement?). `key` es la propiedad del cable: el
 * nombre del campo, o el de la fuente (`wireName`) en el mensaje de una suscripción.
 */
export function jsonRead(field, source, key = field.name) {
  const name = csString(key);
  if (field.list) return `JsonBodyReader.List(${source}, ${name}, ${jsonElementReader(field)})`;
  if (field.kind === 'enum') return `JsonBodyReader.EnumValue<${field.elementCsType}>(${source}, ${name})`;
  if (field.kind === 'composite') return `ValueReaders.Read${field.elementCsType}(JsonBodyReader.Property(${source}, ${name}))`;
  return `JsonBodyReader.Value<${field.elementCsType}?>(${source}, ${name})`;
}

/** La función que lee CADA elemento de una lista JSON (presente: un null dentro de la lista es malformada). */
function jsonElementReader(field) {
  if (field.kind === 'enum') return `JsonBodyReader.EnumElement<${field.elementCsType}>`;
  if (field.kind === 'composite') return `element => JsonBodyReader.Present(ValueReaders.Read${field.elementCsType}(element))`;
  return `JsonBodyReader.Element<${field.elementCsType}>`;
}

/** La expresión que lee un valor de TEXTO (`source`, un StringValues). */
function textRead(field, source) {
  // La lista lleva su nombre: es el detalle del 400 de una lista vacía (DSL 2.32, D10).
  if (field.list) return `TextValues.List<${field.elementCsType}>(${source}, ${csString(field.name)}, item => ${present(field, textElement(field, 'item'))})`;
  return textElement(field, source);
}

function textElement(field, source) {
  if (field.kind === 'enum') return `TextValues.EnumValue<${field.elementCsType}>(${source})`;
  if (field.kind === 'composite') return `TextValues.Unreadable<${field.elementCsType}>(${source})`;
  return `TextValues.${TEXT_READERS[field.base] ?? 'String'}(${source})`;
}

/** Un valor que el diseño exige: si no llegó, la petición no se puede leer. */
export function present(field, expression) {
  return isValueType(field) ? `JsonBodyReader.PresentValue(${expression})` : `JsonBodyReader.Present(${expression})`;
}

/** Las reglas de un campo como argumentos C# (datos neutrales de keel-core). */
export function rulesArgs(rules) {
  return rules
    .map((rule) => {
      switch (rule.rule) {
        case 'notNull':
          return 'InputRule.NotNull';
        case 'notBlank':
          return 'InputRule.NotBlank';
        case 'notEmpty':
          return 'InputRule.NotEmpty';
        case 'size':
          return `InputRule.Size(${rule.min ?? 'null'}, ${rule.max ?? 'null'})`;
        case 'pattern':
          return `InputRule.Pattern(${csString(rule.regexp)})`;
        case 'min':
          return `InputRule.Min(${csString(String(rule.value))})`;
        case 'max':
          return `InputRule.Max(${csString(String(rule.value))})`;
        case 'digits':
          return `InputRule.Digits(${rule.integer}, ${rule.fraction})`;
        default:
          throw new Error(`keel-dotnet no sabe escribir la regla de validación '${rule.rule}'`);
      }
    })
    .join(', ');
}

export function valueReaders(model) {
  const { namespace, path } = located(model, 'appSupport', 'ValueReaders');
  const usings = ['System.Text.Json'];
  const readers = model.valueObjects.map((vo) => {
    usings.push(...fieldUsings(model, { csType: vo.name }));
    const args = vo.fields.map((field) => {
      usings.push(...fieldUsings(model, field));
      const read = jsonRead(field, 'fields');
      // Un campo obligatorio ausente: la petición no se puede leer (el constructor no admite el null).
      if (field.list) return `${read} ?? []`;
      return field.required ? present(field, read) : read;
    });
    return `    /// <summary>${vo.name} desde el cuerpo JSON: si su constructor lo rechaza, la petición es malformada.</summary>
    public static ${vo.name}? Read${vo.name}(JsonElement? value) =>
        JsonBodyReader.ValueObject(value, fields => new ${vo.name}(${args.length > 0 ? `\n            ${args.join(',\n            ')})` : ')'});`;
  });
  const body = `/// <summary>Los value objects del diseño leídos de un cuerpo JSON, con las guardas de su constructor.</summary>
public static class ValueReaders
{
${readers.join('\n\n')}
}`;
  return { path, content: csFile({ namespace, usings, body }) };
}

/** ¿Construye el dueño de una lectura acotada con la identidad resuelta contra varias credenciales (resolvedBy)? */
function scopeResolvesCaller(model, operation) {
  return operation.readScope?.kind === 'ownership' && callerResolution(model) != null;
}

/** ¿Resuelve esta operación la identidad del llamante contra las credenciales del recurso (resolvedBy)? */
export function resolvesCaller(model, operation) {
  return callerResolution(model) != null && messageComponents(operation, model).some((component) => component.resolvedIdentity);
}

// ─── Endpoints ──────────────────────────────────────────────────────────────────────────────────

function renderEndpoints(model, service, served) {
  const className = endpointsClass(service);
  const { namespace, path } = located(model, 'endpoints', className);
  const usings = [
    'Microsoft.AspNetCore.Http',
    'Microsoft.Extensions.DependencyInjection',
    restNamespace(model),
    namespaceOf(model, 'appSupport'),
    namespaceOf(model, 'abstractions')
  ];
  // G53: el disparo manual de un barrido no lee nada ni despacha: no lleva lector.
  const members = served.flatMap((operation) =>
    manualTriggerOf(model, operation.name) ? [renderEndpoint(model, operation, usings)] : [renderEndpoint(model, operation, usings), renderReader(model, operation, usings)]
  );
  const group = service.controllerClass.replace(/V1Controller$/, '');
  const body = `/// <summary>
/// Operaciones HTTP de ${group}. Solo traducen: leen la petición, despachan el caso de uso y escriben su resultado.
/// Las registra ApiRoutes.
/// </summary>
public static class ${className}
{
${members.join('\n\n')}

    private static IUseCaseMediator Mediator(HttpContext http) => http.RequestServices.GetRequiredService<IUseCaseMediator>();
}`;
  return { path, content: csFile({ namespace, usings, body }) };
}

function renderEndpoint(model, operation, usings) {
  // G53: el endpoint de un barrido sobre el cronómetro no lo despacha; adelanta su tick (keel-core, timer-plan.js).
  if (manualTriggerOf(model, operation.name)) {
    usings.push(timerNamespace(model));
    return `${xmlDoc([`${operation.route.method} ${operation.route.path} (${operation.name}).`, operation.description], '    ')}    public static async Task ${csMember(operation.name)}(HttpContext http)
    {
        // Disparo manual: el tick vence ya y lo ejecuta UNA réplica, sin esperarlo aquí; si ya corre una pasada, no arranca
        // otra (el mismo arriendo que el reloj).
        await http.RequestServices.GetRequiredService<ITimerStore>().Trigger(TimerKinds.${scheduleKindConstant(operation.name)}, http.RequestAborted);
        HttpReply.Status(http, ${operation.route.status});
    }`;
  }
  usings.push(messageNamespace(model, operation));
  const { asBody } = shapeOf(operation);
  // resolvedBy: la identidad del llamante se resuelve al recurso DESPUÉS de leer y validar la entrada (como keel-nest):
  // una petición malformada es 400 sin tocar la base. El lector recibe la resolución como función y la llama al final.
  const resolving = resolvesCaller(model, operation) || scopeResolvesCaller(model, operation);
  if (resolving) usings.push(securityNamespace(model));
  // Con level: optional (DSL 2.27) sin token no hay credencial que resolver: ResolveOptional() da null, y el resolutor también.
  const credential = operation.optionalAuth ? 'CallerIdentity.ResolveOptional()' : 'CallerIdentity.Resolve()';
  const callerArg = resolving ? `, () => http.RequestServices.GetRequiredService<CallerIdentityResolver>().Resolve(${credential}, http.RequestAborted)` : '';
  const read = `${asBody || resolving || operation.multipart ? 'await ' : ''}Read${csMember(operation.name)}(http.Request${callerArg})`;
  // Lo que llama a la pasarela de pago, o encarga una activación HTTP y la deja esperando, va SIN transacción abarcadora
  // (commitsBeforeOutbound, keel-core): su garantía es registrar y confirmar ANTES de llamar, como en keel-spring y keel-nest.
  const dispatch = commitsBeforeOutbound(model, operation.name) ? 'DispatchWithoutTransaction' : 'Dispatch';
  const call = `await Mediator(http).${dispatch}(message, http.RequestAborted)`;
  const status = operation.route.status;
  // Un lote asíncrono (DSL 2.30, fase B): el alta sobre los bytes del cuerpo y las dos rutas del trabajo.
  if (isAsyncBatch(model, operation)) {
    const doc = xmlDoc([`${operation.route.method} ${operation.route.path} (${operation.name}).`, operation.description], '    ');
    return batchJobEndpoints(model, operation, { doc, usings });
  }
  // Un lote (DSL 2.30) responde BatchResponse (o el error del culpable), no el DTO de la operación.
  if (operation.batch) return renderBatchEndpoint(model, operation, { read, resolving, callerArg }, usings);
  let statements;
  // La query de historial (DSL 2.29) responde la página de entradas, como cualquier otra respuesta.
  if (operation.responseDto || operation.historyOf) {
    // Con escritura condicional el handler devuelve Versioned<T> (D6): la versión va al ETag y el valor al cuerpo.
    const versioned = returnsVersioned(model, operation);
    const lines = [`        var message = ${read};`, `        var ${versioned ? 'versioned' : 'response'} = ${call};`];
    if (versioned) {
      lines.push('        ConditionalRequests.WriteETag(http, versioned.Version);', '        var response = versioned.Value;');
    }
    if (returnsLocation(model, operation)) {
      const target = locationTarget(model, operation);
      const value = target.param ? `TextValues.Route(http.Request, ${csString(target.param)}).ToString()` : 'response.Id';
      lines.push(`        // ${status} con la ruta que LEE el recurso creado (keel-core/gen/api-contract.js).`);
      lines.push(`        http.Response.Headers.Location = HttpReply.Location(http.Request, ${csString(target.path)}, ${value});`);
    }
    lines.push(`        await HttpReply.Json(http, ${status}, response);`);
    statements = lines.join('\n');
  } else {
    statements = [`        var message = ${read};`, `        ${call};`, `        HttpReply.Status(http, ${status});`].join('\n');
  }
  return `${xmlDoc([`${operation.route.method} ${operation.route.path} (${operation.name}).`, operation.description], '    ')}    public static async Task ${csMember(operation.name)}(HttpContext http)
    {
${statements}
    }`;
}

/**
 * El endpoint de un lote (DSL 2.30): el lector lee el SOBRE y devuelve los elementos sin leer y cómo construir el mensaje
 * de cada uno; el bucle (Batch.cs) los lee, valida y despacha uno a uno. Un lote por elemento responde siempre 207; uno
 * todo o nada, su successStatus o el error del culpable, con el status que lleva.
 */
function renderBatchEndpoint(model, operation, { read, resolving, callerArg }, usings) {
  const batch = operation.batch;
  const item = BATCH_ITEM_COMPONENT;
  const dispatch = `Mediator(http).Dispatch(envelope.Message(${item}), http.RequestAborted)`;
  const process = batch.resultFields.length > 0
    ? `async ${item} => await ${dispatch}`
    : `async ${item} =>
            {
                await ${dispatch};
                return null;
            }`;
  const reader = `ValueReaders.Read${batch.itemType}`;
  const translate = 'error => ApiErrorMiddleware.Translate(http, error)';
  const doc = xmlDoc([`${operation.route.method} ${operation.route.path} (${operation.name}).`, operation.description], '    ');
  if (isKeyedBatch(model, operation)) return renderKeyedBatchEndpoint(model, operation, { doc, resolving, callerArg, process, reader }, usings);
  const head = `${doc}    public static async Task ${csMember(operation.name)}(HttpContext http)
    {
        var envelope = ${read};`;
  if (batch.atomicity === 'per-item') {
    return `${head}
        var response = await BatchRunner.PerItem<${batch.itemType}>(
            envelope.Items,
            ${reader},
            [${batch.itemErrors.map(csString).join(', ')}],
            ${process},
            ${translate},
            http.RequestAborted);
        await HttpReply.Json(http, BatchRunner.MultiStatus, response);
    }`;
  }
  usings.push(namespaceOf(model, 'useCaseInfra'));
  return `${head}
        // Todo o nada: la transacción del lote la abre aquí el bucle, y los despachos del mediator se unen a ella.
        var outcome = await BatchRunner.AllOrNothing<${batch.itemType}>(
            ${csString(batch.over)},
            envelope.Items,
            ${reader},
            http.RequestServices.GetRequiredService<IUseCaseTransactions>(),
            ${process},
            ${translate},
            sink: null,
            http.RequestAborted);
        if (outcome.Error is { } error)
        {
            await HttpReply.Json(http, error.Status, error);
            return;
        }
        await HttpReply.Json(http, ${operation.route.status}, outcome.Body);
    }`;
}

/**
 * El endpoint de un lote síncrono con clave (DSL 2.30, D15): los BYTES del cuerpo (su firma es la de la petición), el sobre
 * leído de ellos como el borde, y KeyedBatches, que guarda la clave y la respuesta en el trabajo. Sin la cabecera de la
 * clave, KeyedBatches corre el lote de siempre.
 */
function renderKeyedBatchEndpoint(model, operation, { doc, resolving, callerArg, process, reader }, usings) {
  const batch = operation.batch;
  const idempotency = batch.idempotency;
  usings.push('Microsoft.Extensions.DependencyInjection');
  const op = csString(operation.name);
  const key = `${csString(idempotency.keySource)}, ${idempotency.keySource === 'client-key' ? 'BatchJobRequests.IdempotencyKey(http.Request)' : 'null'}, ${idempotency.ttlSeconds ?? 'null'}`;
  const head = `${doc}    public static async Task ${csMember(operation.name)}(HttpContext http)
    {
        // Lote con clave (DSL 2.30, D15): la repetición responde lo guardado en su trabajo.
${missingKeyGuard(model, operation, usings)}        var body = await BatchJobRequests.Body(http.Request);
        var envelope = ${resolving ? 'await ' : ''}Read${csMember(operation.name)}(http.Request, body${callerArg});
        var batches = http.RequestServices.GetRequiredService<KeyedBatches>();`;
  if (batch.atomicity === 'per-item') {
    const dispatch = 'services.GetRequiredService<IUseCaseMediator>().Dispatch(message, cancellationToken)';
    const perItemProcess = batch.resultFields.length > 0
      ? `static async (services, message, cancellationToken) => await ${dispatch}`
      : `static async (services, message, cancellationToken) =>
            {
                await ${dispatch};
                return null;
            }`;
    return `${head}
        var response = await batches.PerItem<${batch.itemType}, ${operation.messageClass}>(
            ${op},
            body,
            ${key},
            envelope,
            ${reader},
            [${batch.itemErrors.map(csString).join(', ')}],
            ${perItemProcess},
            http.RequestAborted);
        await HttpReply.Json(http, BatchRunner.MultiStatus, response);
    }`;
  }
  return `${head}
        // Todo o nada: la transacción del lote la abre KeyedBatches (o el bucle, sin clave), y los despachos se unen a ella.
        var outcome = await batches.AllOrNothing<${batch.itemType}, ${operation.messageClass}>(
            ${op},
            ${csString(batch.over)},
            body,
            ${key},
            envelope,
            ${reader},
            ${process},
            http.RequestAborted);
        if (outcome.Error is { } error)
        {
            await HttpReply.Json(http, error.Status, error);
            return;
        }
        await HttpReply.Json(http, ${operation.route.status}, outcome.Body);
    }`;
}

function renderReader(model, operation, usings) {
  const { asBody, bodyRequired } = shapeOf(operation);
  const multipart = Boolean(operation.multipart);
  const components = messageComponents(operation, model);
  const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));
  const partial = isPartialUpdate(operation);
  const pathLines = [];
  const pathChecks = [];
  const bodyLines = [];
  const bodyChecks = [];
  const queryRequired = [];
  const queryLines = [];
  const queryChecks = [];

  // 1. Ruta. En la ruta la presencia no dice nada: el segmento existe o la ruta no casa.
  for (const param of operation.pathParams ?? []) {
    usings.push(...fieldUsings(model, param));
    pathLines.push(`        var ${localOf(param)} = ${textRead(param, `TextValues.Route(httpRequest, ${csString(param.name)})`)};`);
    const rules = (param.inputValidation ?? []).filter((rule) => !['notNull', 'notBlank', 'notEmpty'].includes(rule.rule));
    if (rules.length > 0) pathChecks.push(`        paramChecks.Check(${csString(`${operation.name}.${param.name}`)}, ${localOf(param)}, ${rulesArgs(rules)});`);
  }

  // 2. Cuerpo, o 3. query.
  for (const component of components) {
    if (fromPath.has(component.name)) continue;
    // La identidad del llamante no viaja en la petición: la estampa el servidor (abajo).
    if (component.resolvedIdentity) continue;
    // La página no es un campo del diseño: la leen las líneas de abajo.
    if (component.pageable) continue;
    if (operation.paginated && ['page', 'size'].includes(component.name) && !(operation.bodyFields ?? []).some((f) => f.name === component.name)) continue;
    const local = localOf(component);
    // El binario se lee de su parte, en SU posición: Spring resuelve los argumentos en orden, así que una parte que falta
    // se descubre antes que un parámetro posterior y antes de validar ninguna restricción.
    if (component.file) {
      if (multipart) queryRequired.push(`        var ${local} = MultipartReading.${component.required ? 'RequirePart' : 'OptionalPart'}(form, ${csString(component.name)});`);
      continue;
    }
    usings.push(...fieldUsings(model, component));
    // El elemento de un lote (DSL 2.30): el sobre trae la LISTA sin leer, y solo se validan su presencia y su maxItems
    // (las reglas de la lista); cada elemento lo lee y valida el bucle, para que uno mal formado sea su resultado (D3).
    if (component.batchItem) {
      const over = operation.bodyFields.find((field) => field.name === operation.batch.over);
      bodyLines.push(`        var ${localOf(over)} = JsonBodyReader.List(requestFields, ${csString(over.name)}, element => element);`);
      if ((over.inputValidation ?? []).length > 0) bodyChecks.push(`        bodyChecks.Check(${csString(over.name)}, ${localOf(over)}, ${rulesArgs(over.inputValidation)});`);
      continue;
    }
    // El null de un PATCH sobre un campo que el dominio exige no vacía nada: es un 400 (keel-core/gen/model.js,
    // derivePatchNotNull). Solo cuando viene.
    const rules = component.patchNotNull ? [{ rule: 'notNull' }, ...(component.inputValidation ?? [])] : component.inputValidation ?? [];
    // Las de cada elemento de una lista (keel-core/gen, elementValidationRules): las del contenedor solo dicen cuántos.
    const each = component.list ? component.elementInputValidation ?? [] : [];
    if (asBody) {
      bodyLines.push(`        var ${local} = ${jsonRead(component, 'requestFields')};`);
      const threeState = isThreeState(operation, component);
      const checks = [];
      if (rules.length > 0) checks.push(`bodyChecks.Check(${csString(component.name)}, ${local}, ${rulesArgs(rules)});`);
      if (each.length > 0) checks.push(`bodyChecks.CheckEach(${csString(component.name)}, ${local}, ${rulesArgs(each)});`);
      if (threeState) {
        // Un opcional ausente en un PATCH es «no tocar»: no se valida, como el JsonNullable sin valor de keel-spring.
        bodyLines.push(`        var ${local}Present = JsonBodyReader.Has(requestFields, ${csString(component.name)});`);
        if (checks.length > 0) bodyChecks.push(`        if (${local}Present)\n        {\n${checks.map((c) => `            ${c}`).join('\n')}\n        }`);
      } else {
        bodyChecks.push(...checks.map((c) => `        ${c}`));
      }
    } else {
      // En una subida, los campos simples llegan en el formulario (o en la query: el @RequestParam de Spring lee los dos).
      const source = multipart ? `MultipartReading.Field(httpRequest, form, ${csString(component.name)})` : `httpRequest.Query[${csString(component.name)}]`;
      if (component.required) {
        queryRequired.push(multipart ? `        MultipartReading.RequireField(httpRequest, form, ${csString(component.name)});` : `        TextValues.Require(httpRequest, ${csString(component.name)});`);
      }
      queryLines.push(`        var ${local} = ${textRead(component, source)};`);
      if (rules.length > 0) queryChecks.push(`        paramChecks.Check(${csString(`${operation.name}.${component.name}`)}, ${local}, ${rulesArgs(rules)});`);
      if (each.length > 0) queryChecks.push(`        paramChecks.CheckEach(${csString(`${operation.name}.${component.name}`)}, ${local}, ${rulesArgs(each)});`);
    }
  }
  if (components.some((component) => component.pageable)) {
    // La paginación con persistencia: el Pageable de Spring Data (página, tamaño y orden), con el orden del diseño
    // cuando el cliente no pide uno. Los defaults y el tope: keel-core/gen/pagination.js.
    const { defaultSize, maxSize, defaultSort } = pageableDefaults(model, operation);
    usings.push(repositoriesNamespace(model));
    const sort = defaultSort.map((criterion) => `new SortOrder(${csString(criterion.property)}, SortDirection.${criterion.direction === 'desc' ? 'Desc' : 'Asc'})`);
    // Lo que el cliente puede pedir en ?sort= (DSL 2.32): ruta del contrato → propiedad del adaptador. Sin sortable, nada.
    const sortable = (operation.sortable ?? []).map((entry) => `[${csString(entry.path)}] = ${csString(entry.property)}`);
    const sortableArg = sortable.length > 0 ? `, sortable: new Dictionary<string, string> { ${sortable.join(', ')} }` : '';
    queryLines.push(`        var pageable = PageableReading.Read(httpRequest.Query, defaultSize: ${defaultSize}, maxSize: ${maxSize}, defaultSort: [${sort.join(', ')}]${sortableArg});`);
  } else if (operation.paginated) {
    // La paginación sin persistencia: dos enteros de la query con sus defaults (también con cuerpo).
    queryLines.push('        var page = TextValues.Int(httpRequest.Query["page"]) ?? 0;');
    queryLines.push(`        var size = TextValues.Int(httpRequest.Query["size"]) ?? ${model.pagination?.defaultSize ?? 20};`);
  }

  // El mensaje, campo a campo.
  const assigns = components.map((component) => {
    const member = csMember(component.name);
    const local = localOf(component);
    const type = componentType(operation, component, model);
    let value;
    if (component.batchItem) {
      // El elemento lo pasa el bucle a la función que construye su mensaje.
      value = BATCH_ITEM_COMPONENT;
    } else if (component.resolvedIdentity && callerResolution(model)) {
      // resolvedBy: la credencial del token es UNA de las del recurso, y el endpoint la resolvió antes de leer a su clave
      // natural (o null si no es de nadie: la precondición la responde la operación con el error que declare el diseño).
      value = 'resolvedCaller';
    } else if (component.resolvedIdentity) {
      // La estampa el servidor desde la credencial (security.authentication.callerIdentity), nunca el cuerpo: quien hace
      // la petición no elige en nombre de quién actúa.
      usings.push(securityNamespace(model));
      // Con level: optional (DSL 2.27), sin token no hay identidad: ResolveOptional() da null en vez de lanzar.
      value = operation.optionalAuth ? 'CallerIdentity.ResolveOptional()' : 'CallerIdentity.Resolve()';
    } else if (component.file) {
      // El binario de su parte: la obligatoria ya no puede ser null (RequirePart), la opcional llega tal cual.
      value = local;
    } else if (type.startsWith('Optional<')) {
      const inner = type.slice('Optional<'.length, -1);
      usings.push(namespaceOf(model, 'appSupport'));
      value = `${local}Present ? Optional<${inner}>.Of(${component.list ? `${local} ?? []` : local}) : Optional<${inner}>.Absent`;
    } else if (component.list) {
      value = `${local} ?? []`;
    } else if (type.endsWith('?')) {
      // Opcional, o con default que pone el dominio: llega tal cual, null incluido.
      value = local;
    } else if (component.pageable || (operation.paginated && ['page', 'size'].includes(component.name) && !fromPath.has(component.name))) {
      value = local;
    } else {
      value = present(component, local);
    }
    return `            ${member} = ${value},`;
  });

  // Una subida lee el formulario lo primero: un cuerpo que no es multipart, demasiado grande o roto se rechaza antes de
  // convertir la ruta, como en Spring (el multipart se resuelve antes de los argumentos).
  const lines = multipart ? ['        var form = await MultipartReading.Read(httpRequest);', ...pathLines] : [...pathLines];
  // If-Match lo primero: sin él y con `required` es un 428 que no necesita leer nada (D3: 428 antes que todo 400).
  const conditional = readerLine(model, operation);
  if (conditional) lines.unshift(conditional);
  // Un lote asíncrono (DSL 2.30) lee el sobre de los BYTES que guarda el trabajo, y una cota de la lista incumplida es el 400 del
  // sobre con el mensaje de las restricciones declaradas (invalidParams, el de keel-spring, que lo valida fuera del cuerpo).
  // Un lote síncrono con clave (D15) también: firma los bytes, y su sobre se lee de ellos con el 400 del asíncrono.
  const asyncBatch = isAsyncBatch(model, operation);
  const keyedBatch = isKeyedBatch(model, operation);
  const fromBytes = asyncBatch || keyedBatch;
  if (asBody) {
    lines.push(
      fromBytes
        ? '        var requestFields = JsonBodyReader.ParseObject(body.Span, required: true);'
        : `        var requestFields = await HttpJsonBody.ReadObject(httpRequest, required: ${bodyRequired});`
    );
    lines.push(...bodyLines);
    if (bodyChecks.length > 0) lines.push(`        var bodyChecks = new InputViolations(ViolationSource.${fromBytes ? 'Params' : 'Body'});`, ...bodyChecks, '        bodyChecks.ThrowIfAny();');
  } else {
    lines.push(...queryRequired);
  }
  lines.push(...queryLines);
  const paramChecks = [...pathChecks, ...queryChecks];
  if (paramChecks.length > 0) lines.push('        var paramChecks = new InputViolations(ViolationSource.Params);', ...paramChecks, '        paramChecks.ThrowIfAny();');
  if (carriesExpectedVersions(model, operation)) assigns.push(`            ${EXPECTED_VERSIONS} = expectedVersions,`);
  // La lectura acotada (DSL 2.27, D1): el ReadScope desde el token, estampado en el mensaje. Con resolvedBy, el dueño es
  // la identidad ya resuelta al recurso, como en el resto del endpoint.
  if (operation.readScope) {
    usings.push(securityNamespace(model));
    assigns.push(`            ${READ_SCOPE_PROPERTY} = ${readScopeStamp(operation, scopeResolvesCaller(model, operation) ? 'resolvedCaller' : null)},`);
  }
  // La puerta, si el mensaje la lleva (keel-core/gen/entry-gates.js): por aquí entra siempre por HTTP.
  const gate = entryGateAssignment(model, operation.name, 'HTTP');
  if (gate) assigns.push(`            ${gate},`);
  const construct = assigns.length > 0 ? `new ${operation.messageClass}\n        {\n${assigns.join('\n')}\n        }` : `new ${operation.messageClass}()`;
  const resolving = resolvesCaller(model, operation) || scopeResolvesCaller(model, operation);
  const resolved = resolving ? ', Func<Task<string?>> resolveCaller' : '';
  if (resolving) lines.push('        // La identidad, resuelta al recurso solo cuando la entrada ya es válida.', '        var resolvedCaller = await resolveCaller();');
  if (operation.batch) {
    // El sobre de un lote (DSL 2.30): los elementos sin leer y el mensaje de UNO, con todo lo demás ya leído y estampado.
    const over = operation.bodyFields.find((field) => field.name === operation.batch.over);
    const envelope = `BatchEnvelope<${operation.batch.itemType}, ${operation.messageClass}>`;
    const message = construct.replace(/\n/g, '\n    ');
    if (asyncBatch) {
      return `    /// <summary>
    /// Lee el sobre del lote asíncrono ${operation.route.method} ${operation.route.path} (${operation.name}) de los bytes del cuerpo: los elementos, sin
    /// leer, y el mensaje de cada uno. Público: el procesador del trabajo lo vuelve a usar sobre lo guardado.
    /// </summary>
    public static ${envelope} Read${csMember(operation.name)}(ReadOnlyMemory<byte> body)
    {
${lines.join('\n')}${lines.length > 0 ? '\n' : ''}        return new ${envelope}(
            ${localOf(over)} ?? [],
            ${BATCH_ITEM_COMPONENT} => ${message});
    }`;
    }
    if (keyedBatch) {
      const returns = resolving ? `async Task<${envelope}>` : envelope;
      return `    /// <summary>
    /// Lee el sobre del lote con clave ${operation.route.method} ${operation.route.path} (${operation.name}) de los bytes del cuerpo (su firma es la de la
    /// petición): los elementos, sin leer, y el mensaje de cada uno.
    /// </summary>
    private static ${returns} Read${csMember(operation.name)}(HttpRequest httpRequest, ReadOnlyMemory<byte> body${resolved})
    {
        ArgumentNullException.ThrowIfNull(httpRequest);
${lines.join('\n')}${lines.length > 0 ? '\n' : ''}        return new ${envelope}(
            ${localOf(over)} ?? [],
            ${BATCH_ITEM_COMPONENT} => ${message});
    }`;
    }
    return `    /// <summary>Lee el sobre del lote ${operation.route.method} ${operation.route.path} (${operation.name}): los elementos, sin leer, y el mensaje de cada uno.</summary>
    private static async Task<${envelope}> Read${csMember(operation.name)}(HttpRequest httpRequest${resolved})
    {
${lines.join('\n')}${lines.length > 0 ? '\n' : ''}        return new ${envelope}(
            ${localOf(over)} ?? [],
            ${BATCH_ITEM_COMPONENT} => ${message});
    }`;
  }
  const signature = asBody || resolving || multipart
    ? `private static async Task<${operation.messageClass}> Read${csMember(operation.name)}(HttpRequest httpRequest${resolved})`
    : `private static ${operation.messageClass} Read${csMember(operation.name)}(HttpRequest httpRequest${resolved})`;
  return `    /// <summary>Lee ${operation.route.method} ${operation.route.path} (${operation.name}) al mensaje de su caso de uso.</summary>
    ${signature}
    {
${lines.join('\n')}${lines.length > 0 ? '\n' : ''}        return ${construct};
    }`;
}

// ─── La tabla de rutas ──────────────────────────────────────────────────────────────────────────

/** La fila del contrato HTTP de una operación: lo que registra ApiRoutes y compara la paridad. */
export function routeRow(model, operation) {
  const { asBody, bodyRequired } = shapeOf(operation);
  const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));
  const query = asBody
    ? []
    : messageComponents(operation, model)
        // El binario de una subida es una PARTE (el @RequestPart de keel-spring), no un parámetro.
        .filter((c) => !fromPath.has(c.name) && !c.resolvedIdentity && !c.file)
        // El Pageable viaja como los parámetros de Spring Data; `sort`, solo con sortable (DSL 2.32, U3).
        .flatMap((c) => (c.pageable ? ((operation.sortable ?? []).length > 0 ? ['page', 'size', 'sort'] : ['page', 'size']) : [c.name]));
  return {
    operation: operation.name,
    method: operation.route.method,
    path: `${model.api.routeBase}${operation.route.path}`,
    // Un lote (DSL 2.30): el per-item responde 207 y el alta asíncrona 202 con la URL del trabajo.
    status: batchSuccessStatus(operation),
    location: operation.batch?.execution === 'async' || returnsLocation(model, operation),
    query,
    body: asBody ? (bodyRequired ? 'required' : 'optional') : null
  };
}

function routesFile(model) {
  const { namespace, path } = located(model, 'rest', 'ApiRoutes');
  const served = servedRoutes(model);
  const usings = ['Microsoft.AspNetCore.Builder', 'Microsoft.AspNetCore.Http', 'Microsoft.AspNetCore.Routing', ...(served.length > 0 ? [namespaceOf(model, 'endpoints')] : [])];
  const line = (row, handler) =>
    `        new(${csString(row.operation)}, ${csString(row.method)}, ${csString(row.path)}, ${row.status}, ` +
    `Location: ${row.location}, Query: [${row.query.map(csString).join(', ')}], ` +
    `Body: ${row.body ? csString(row.body) : 'null'}, Handler: ${handler}),`;
  const rows = served.flatMap(({ service, operation }) => {
    const row = routeRow(model, operation);
    if (!isAsyncBatch(model, operation)) return [line(row, `${endpointsClass(service)}.${csMember(operation.name)}`)];
    // Un lote asíncrono (DSL 2.30): el alta responde 202 con la URL del trabajo, y cuelgan de ella sus dos rutas.
    return [
      line(row, `${endpointsClass(service)}.${csMember(operation.name)}`),
      ...batchJobRouteRows(model, operation).map((job) => line(job, `${endpointsClass(service)}.${job.member}`))
    ];
  });
  const body = `/// <summary>Una fila del contrato HTTP del servicio: la operación, su ruta, su status y cómo viaja su entrada.</summary>
public sealed record ApiRoute(string Operation, string Method, string Path, int Status, bool Location, IReadOnlyList<string> Query, string? Body, RequestDelegate Handler);

/// <summary>
/// El contrato HTTP del servicio como DATOS: una fila por operación con ruta. Es el único mapa de rutas (de aquí se
/// registran todos los endpoints) y lo compara con keel-spring el test de paridad del contrato.
/// </summary>
public static class ApiRoutes
{
    public static IReadOnlyList<ApiRoute> All { get; } =
    [
${rows.join('\n')}
    ];

    public static IEndpointRouteBuilder MapApiRoutes(this IEndpointRouteBuilder endpoints)
    {
        foreach (var route in All)
        {
            endpoints.MapMethods(route.Path, [route.Method], route.Handler);
        }
        return endpoints;
    }
}`;
  return { path, content: csFile({ namespace, usings, body }) };
}
