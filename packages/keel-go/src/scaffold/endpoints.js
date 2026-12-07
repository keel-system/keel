// Los endpoints REST (`internal/httpapi`): uno por operación con ruta, agrupados en un archivo por grupo (el
// <Grupo>V1Controller de keel-spring), y por cada uno un LECTOR generado que convierte la petición al mensaje del caso
// de uso, que se despacha por su campo de `UseCases`. La tabla `routes` (routes.go) es el ÚNICO mapa de rutas: de ella
// se registran todos los endpoints en el ServeMux, y es lo que compara con keel-spring el test de paridad del contrato.
//
// El lector hace lo que en Spring hacen el binding y Bean Validation, en el MISMO orden que keel-nest y keel-dotnet,
// porque el orden decide qué error ve el cliente cuando hay más de uno:
//   1. los parámetros de ruta, convertidos a su tipo (un uuid mal formado es petición malformada);
//   2. el cuerpo, leído y convertido campo a campo (malformada) y validado (Validation Error, «no supera»);
//   3. la query: el obligatorio ausente («Falta el parámetro»), convertida (malformada);
//   4. las restricciones de ruta y query (Validation Error, «viola restricciones declaradas»).
// Qué se valida sale de las reglas neutrales (inputValidation, keel-core/gen/constraints.js); dónde viaja cada campo y
// si el cuerpo es obligatorio, de keel-core/gen/api-contract.js. Sin reflexión de tags: cada regla es una línea.
//
// El cuerpo NO se lee de golpe sobre el mensaje: encoding/json/v2 llama a UnmarshalJSONFrom también con `null` (medido),
// así que `"price": null` pasaría por NewMoney y saldría «malformada» donde keel-spring dice «price must not be null». Se
// lee primero como objeto (qué miembros llegaron) y después cada miembro presente y no nulo sobre su campo, como el
// JsonBodyReader de keel-dotnet.
//
// Una SUBIDA (capa storage, tramo 13f) es multipart/form-data: el lector lee primero el formulario (multipart.go: 415,
// 413 y FILE_UNREADABLE antes de convertir nada, como el DispatcherServlet de Spring), después la ruta, y los campos y las
// partes en su orden, que es el de los argumentos del controlador de keel-spring. Los campos simples llegan en el
// formulario y se leen con los mismos lectores de la query (withFields).
//
// Lo que el borde necesita de rest-support.js (lectores de texto, `member`, `textLength`…) se emite solo si algún lector
// lo usa: staticcheck (U1000) rechaza una función sin usar. Por eso este módulo apunta en `plan.uses` lo que pide.

import { commitsBeforeOutbound } from '@keel-system/keel-core/gen/outbound-boundary';
import { requestShape, returnsLocation, locationTarget } from '@keel-system/keel-core/gen/api-contract';
import { pageableDefaults } from '@keel-system/keel-core/gen/pagination';
import { usesApi } from '@keel-system/keel-core/gen/features';
import { goExported, goUnexported, enumConstant } from '../lib/go-projection.js';
import { goString } from '../lib/go-source.js';
import { goFileName, layout, packageFile } from './render.js';
import { usesCallerIdentity } from './security.js';
import { callerResolution } from './use-cases.js';
import { EXPECTED_VERSIONS, carriesExpectedVersions, endpointPrelude, returnsVersioned } from './conditional-writes.js';
import { readScopeEndpointLines } from './read-scope.js';
import { BATCH_ITEM_COMPONENT } from './batch.js';
import { batchJobEndpoints, batchJobRouteRows, isKeyedBatch, keyedBatchSpecLiteral, missingKeyGuard } from './batch-jobs.js';
import { SCHEDULE_TRIGGER } from './schedule-trigger.js';
import { manualTriggerOf } from '@keel-system/keel-core/gen/timer-plan';
import { batchSuccessStatus } from '@keel-system/keel-core/gen/batch';

/** ¿Resuelve esta operación la identidad del llamante contra las credenciales del recurso (resolvedBy)? */
export function resolvesCaller(model, operation) {
  return callerResolution(model) != null && messageComponents(operation, model).some((component) => component.resolvedIdentity);
}
import { componentType, entryGateConstant, entryGateField, isThreeState, messageComponents, messageType, operations, scaleRounding, useCaseField } from './services.js';

// Los imports que puede usar un archivo de endpoints: goFile solo escribe los que el cuerpo usa.
const ENDPOINT_IMPORTS = ['context', 'encoding/json/jsontext', 'fmt', 'net/http', 'strings', 'internal/application', 'internal/domain', 'internal/platform/wire'];

// El lector de TEXTO (ruta y query) de cada tipo base del diseño.
const TEXT_READERS = {
  uuid: 'textUUID',
  int: 'textInt32',
  long: 'textInt64',
  decimal: 'textDecimal',
  boolean: 'textBool',
  date: 'textDate',
  timestamp: 'textTimestamp',
  json: 'textJSON'
};

// Las constantes de net/http de los status de éxito.
export const STATUS_CONSTANTS = { 200: 'http.StatusOK', 201: 'http.StatusCreated', 202: 'http.StatusAccepted', 204: 'http.StatusNoContent', 207: 'http.StatusMultiStatus' };
const METHOD_CONSTANTS = { GET: 'http.MethodGet', POST: 'http.MethodPost', PUT: 'http.MethodPut', PATCH: 'http.MethodPatch', DELETE: 'http.MethodDelete' };

const statusOf = (status) => STATUS_CONSTANTS[status] ?? String(status);

const PRESENCE = new Set(['notNull', 'notBlank', 'notEmpty']);

/** ¿Es un binario? Solo viaja en una subida multipart (capa storage). */
function isFile(component) {
  return component.goType === 'FileUpload' || component.elementGoType === 'FileUpload' || component.base === 'file';
}

/** ¿Se sirve la operación? Con ruta; un binario, solo en una subida (multipart). */
export function servedOperation(operation) {
  if (!operation.route) return false;
  return Boolean(operation.multipart) || !messageComponents(operation).some(isFile);
}

/** Cómo viaja la entrada: la de keel-core (api-contract), salvo que una subida no lleva cuerpo JSON. */
export function shapeOf(operation) {
  return operation.multipart ? { asBody: false, bodyRequired: false } : requestShape(operation);
}

/** Las operaciones servidas, con su grupo. */
export function servedRoutes(model) {
  return (model.services ?? []).flatMap((service) => (service.operations ?? []).filter(servedOperation).map((operation) => ({ service, operation })));
}

/** El nombre Go del endpoint de una operación (un método de `api`): `createProduct`. */
export function endpointName(operation) {
  return goUnexported(operation.name);
}

/** El nombre del lector de una operación: `readCreateProduct`. */
export function readerName(operation) {
  return `read${goExported(operation.name)}`;
}

/** El archivo de endpoints de un grupo: ProductV1Controller → product_endpoints.go. */
export function endpointsFile(model, service) {
  const group = service.controllerClass.replace(/V1Controller$/, '').replace(/Controller$/, '');
  return `${layout(model).httpapi.dir}/${goFileName(`${group}Endpoints`)}.go`;
}

const plans = new WeakMap();

/**
 * Lo que emite la API para el modelo, una sola vez: los archivos de endpoints y la tabla de rutas, y lo que piden del
 * soporte (`uses`, los auxiliares; `enums`, los lectores de texto de cada enum; `patterns`, las expresiones de las
 * reglas `pattern`, una variable por expresión).
 */
export function apiPlan(model) {
  if (plans.has(model)) return plans.get(model);
  const plan = { uses: new Set(), enums: new Set(), patterns: new Map(), files: [] };
  plans.set(model, plan);
  if (!usesApi(model)) return plan;
  for (const service of model.services ?? []) {
    const served = (service.operations ?? []).filter(servedOperation);
    if (served.length === 0) continue;
    // G53: el disparo manual de un barrido no lee nada ni despacha: no lleva lector.
    const body = served
      .flatMap((operation) => (manualTriggerOf(model, operation.name) ? [renderEndpoint(model, operation, plan)] : [renderEndpoint(model, operation, plan), renderReader(model, operation, plan)]))
      .join('\n\n');
    plan.files.push({ path: endpointsFile(model, service), content: packageFile(model, layout(model).httpapi, { imports: ENDPOINT_IMPORTS, body: `\n${body}\n` }) });
  }
  plan.files.push(routesFile(model));
  return plan;
}

export function generate(model) {
  return apiPlan(model).files;
}

// ─── Endpoints ──────────────────────────────────────────────────────────────────────────────────

function renderEndpoint(model, operation, plan) {
  // G53: el endpoint de un barrido sobre el cronómetro no lo despacha; adelanta su tick (keel-core, timer-plan.js).
  const trigger = manualTriggerOf(model, operation.name);
  if (trigger) {
    const { method, path, status } = operation.route;
    return `// ${endpointName(operation)} atiende ${method} ${model.api.routeBase}${path} (${operation.name}): el disparo manual del barrido.
// No lo despacha: el tick vence ya y lo ejecuta UNA réplica, sin esperarlo aquí; si ya corre una pasada, no arranca otra
// (el mismo arriendo que el reloj).
func (a *api) ${endpointName(operation)}(w http.ResponseWriter, r *http.Request) error {
	if _, err := a.useCases.${SCHEDULE_TRIGGER.field}().Trigger(r.Context(), ${goString(trigger.kind)}); err != nil {
		return err
	}
	w.WriteHeader(${statusOf(status)})
	return nil
}`;
  }
  // Un lote (DSL 2.30) responde BatchResponse (o el error del culpable), no el resultado del caso de uso.
  if (operation.batch?.execution === 'async') return batchJobEndpoints(model, operation, plan);
  if (operation.batch) return renderBatchEndpoint(model, operation, plan);
  const { method, path, status } = operation.route;
  const full = `${model.api.routeBase}${path}`;
  const variable = operation.messageKind === 'query' ? 'query' : 'cmd';
  // Lo que llama a la pasarela de pago, o encarga una activación HTTP y la deja esperando, va SIN transacción abarcadora
  // (commitsBeforeOutbound, keel-core): su garantía es un orden de commits —registrar la espera y confirmar, llamar,
  // aplicar la respuesta—, no una transacción.
  const ctx = commitsBeforeOutbound(model, operation.name) ? 'application.WithoutTransaction(r.Context())' : 'r.Context()';
  const call = `a.useCases.${useCaseField(operation)}.Handle(${ctx}, ${variable})`;
  // resolvedBy: el lector recibe la resolución de la credencial y la llama al final, tras leer y validar la entrada (una
  // petición malformada es 400 sin tocar la base, como en keel-nest y keel-dotnet).
  const resolver = resolvesCaller(model, operation) ? ', a.useCases.ResolveCaller' : '';
  // La escritura condicional (api.concurrency): If-Match se lee ANTES que el lector, porque el 428 va antes que todo 400
  // (D3), y se estampa en el mensaje.
  const conditional = carriesExpectedVersions(model, operation);
  const lines = [
    ...(conditional ? endpointPrelude(model) : []),
    `\t${variable}, err := ${readerName(operation)}(r${resolver})`,
    '\tif err != nil {',
    '\t\treturn err',
    '\t}'
  ];
  if (conditional) lines.push(`\t${variable}.${EXPECTED_VERSIONS} = expected`);
  // La lectura acotada (DSL 2.27, D1): el scope desde el token, estampado en el mensaje cuando la entrada ya es válida.
  lines.push(...readScopeEndpointLines(model, operation, variable));
  // La puerta, si el mensaje la lleva (keel-core/gen/entry-gates.js): por aquí entra siempre por HTTP, y no la elige el cliente.
  if (entryGateField(model, operation.name, 'HTTP')) lines.push(`\t${variable}.EntryGate = application.${entryGateConstant('HTTP')}`);
  // Con escritura condicional el handler devuelve Versioned[T] (D6): la versión va al ETag y el valor al cuerpo.
  const versioned = returnsVersioned(model, operation);
  // La query de historial (DSL 2.29) responde la página de entradas, como cualquier otra respuesta.
  if (operation.responseDto || operation.historyOf) {
    lines.push(`\t${versioned ? 'versioned' : 'response'}, err := ${call}`, '\tif err != nil {', '\t\treturn err', '\t}');
    if (versioned) lines.push('\tw.Header().Set("ETag", etagOf(versioned.Version))', '\tresponse := versioned.Value');
    if (returnsLocation(model, operation)) {
      plan.uses.add('location');
      const target = locationTarget(model, operation);
      const value = target.param ? `r.PathValue(${goString(target.param)})` : 'fmt.Sprint(response.ID)';
      lines.push(`\t// ${status} con la ruta que LEE el recurso creado (keel-core/gen/api-contract.js).`);
      lines.push(`\tw.Header().Set("Location", location(r, ${goString(target.path)}, ${value}))`);
    }
    lines.push(`\treturn writeJSON(w, ${statusOf(status)}, response)`);
  } else {
    lines.push(`\tif err := ${call}; err != nil {`, '\t\treturn err', '\t}', `\tw.WriteHeader(${statusOf(status)})`, '\treturn nil');
  }
  return `// ${endpointName(operation)} atiende ${method} ${full} (${operation.name}): lee la petición, despacha el caso de uso y
// escribe su resultado. Solo traduce; la lógica es del handler.
func (a *api) ${endpointName(operation)}(w http.ResponseWriter, r *http.Request) error {
${lines.join('\n')}
}`;
}

/**
 * El endpoint de un lote (DSL 2.30): el lector lee el SOBRE y devuelve el mensaje con todo lo demás ya leído y los
 * elementos sin leer; el bucle (batch.go) los lee, valida y despacha uno a uno, cada uno en su copia del mensaje. Un lote
 * por elemento responde siempre 207; uno todo o nada, su successStatus o el error del culpable, con el status que lleva.
 */
function renderBatchEndpoint(model, operation, plan) {
  const { method, path, status } = operation.route;
  const batch = operation.batch;
  const item = goExported(BATCH_ITEM_COMPONENT);
  const call = `a.useCases.${useCaseField(operation)}.Handle(ctx, msg)`;
  const returning = operation.messageKind !== 'command';
  const process = [
    `func(ctx context.Context, item domain.${batch.itemType}) (any, error) {`,
    '		msg := cmd',
    `		msg.${item} = item`,
    `		return ${returning ? call : `nil, ${call}`}`,
    '	}'
  ].join('\n');
  if (isKeyedBatch(model, operation)) return renderKeyedBatchEndpoint(model, operation, plan);
  const lines = [`	cmd, items, err := ${readerName(operation)}(r)`, '	if err != nil {', '		return err', '	}'];
  if (entryGateField(model, operation.name, 'HTTP')) lines.push(`	cmd.EntryGate = application.${entryGateConstant('HTTP')}`);
  if (batch.atomicity === 'per-item') {
    const itemErrors = batch.itemErrors.length > 0 ? `[]string{${batch.itemErrors.map(goString).join(', ')}}` : 'nil';
    lines.push(`	response, err := runPerItem(a, r, items, ${itemErrors}, ${process})`, '	if err != nil {', '		return err', '	}', '	return writeJSON(w, batchMultiStatus, response)');
  } else {
    lines.push(
      '	// Todo o nada: la transacción del lote la abre InTransaction, y los casos de uso que despacha se unen a ella.',
      `	body, failed, err := runAllOrNothing(a, r, ${goString(batch.over)}, items, a.useCases.InTransaction, ${process}, nil)`,
      '	if err != nil {',
      '		return err',
      '	}',
      '	if failed != nil {',
      '		writeErrorResponse(w, *failed)',
      '		return nil',
      '	}',
      `	return writeJSON(w, ${statusOf(status)}, body)`
    );
  }
  return `// ${endpointName(operation)} atiende ${method} ${model.api.routeBase}${path} (${operation.name}), un lote: lee el sobre y despacha el caso
// de uso una vez por elemento (batch.go). Solo traduce; la lógica de cada elemento es del handler.
func (a *api) ${endpointName(operation)}(w http.ResponseWriter, r *http.Request) error {
${lines.join('\n')}
}`;
}

/**
 * El endpoint de un lote síncrono con clave (DSL 2.30, D15): los BYTES del cuerpo (su firma es la de la petición), el sobre
 * leído de ellos como el borde, y el bucle sobre el trabajo de batch_jobs.go, que guarda la clave y la respuesta. Sin la
 * cabecera de la clave, el lote de siempre.
 */
function renderKeyedBatchEndpoint(model, operation, plan) {
  const { method, path, status } = operation.route;
  const batch = operation.batch;
  const item = goExported(BATCH_ITEM_COMPONENT);
  const call = `a.useCases.${useCaseField(operation)}.Handle(ctx, msg)`;
  const returning = operation.messageKind !== 'command';
  plan.uses.add('malformed');
  const process = [
    `func(ctx context.Context, msg application.${messageType(operation)}, item domain.${batch.itemType}) (any, error) {`,
    `		msg.${item} = item`,
    `		return ${returning ? call : `nil, ${call}`}`,
    '	}'
  ].join('\n');
  const guard = missingKeyGuard(model, operation);
  const lines = [
    '	// Lote con clave (DSL 2.30, D15): la repetición responde lo guardado en su trabajo.',
    ...(guard ? [guard.replace(/\n$/, '')] : []),
    '	body, envelope, err := readBatchBody(r)',
    '	if err != nil {',
    '		return err',
    '	}',
    `	cmd, items, err := ${readerName(operation)}(envelope)`,
    '	if err != nil {',
    '		return err',
    '	}'
  ];
  if (entryGateField(model, operation.name, 'HTTP')) lines.push(`	cmd.EntryGate = application.${entryGateConstant('HTTP')}`);
  const spec = keyedBatchSpecLiteral(model, operation);
  if (batch.atomicity === 'per-item') {
    const itemErrors = batch.itemErrors.length > 0 ? `[]string{${batch.itemErrors.map(goString).join(', ')}}` : 'nil';
    lines.push(`	response, err := runKeyedPerItem(a, r, ${spec}, body, cmd, items, ${itemErrors}, ${process})`, '	if err != nil {', '		return err', '	}', '	return writeJSON(w, batchMultiStatus, response)');
  } else {
    lines.push(
      '	// Todo o nada: la transacción del lote la abre runAllOrNothing, y los casos de uso que despacha se unen a ella.',
      `	result, failed, err := runKeyedAllOrNothing(a, r, ${spec}, ${goString(batch.over)}, body, cmd, items, ${process})`,
      '	if err != nil {',
      '		return err',
      '	}',
      '	if failed != nil {',
      '		writeErrorResponse(w, *failed)',
      '		return nil',
      '	}',
      `	return writeJSON(w, ${statusOf(status)}, result)`
    );
  }
  return `// ${endpointName(operation)} atiende ${method} ${model.api.routeBase}${path} (${operation.name}), un lote con clave: lee el sobre y
// despacha el caso de uso una vez por elemento sobre su trabajo (batch_jobs.go). Solo traduce; la lógica de cada elemento es
// del handler.
func (a *api) ${endpointName(operation)}(w http.ResponseWriter, r *http.Request) error {
${lines.join('\n')}
}`;
}

// ─── El lector ──────────────────────────────────────────────────────────────────────────────────

/** El tipo Go de un elemento (el de la lista, o el propio). */
function elementType(component) {
  return component.list ? component.goType.replace(/^\[\]/, '') : component.goType;
}

/** ¿Es texto en Go? */
function isText(component) {
  return elementType(component) === 'string';
}

/** El lector de texto de un componente (de su elemento si es lista). */
function textReader(model, component, plan) {
  if (component.kind === 'enum') {
    const name = elementType(component);
    plan.enums.add(name);
    plan.uses.add('textEnum');
    return `text${name}`;
  }
  if (component.kind === 'composite') throw new Error(`keel-go no lee un value object (${component.name}) de un texto de la ruta o la query`);
  const reader = TEXT_READERS[component.base] ?? 'textString';
  plan.uses.add(reader);
  return reader;
}

/** La variable del patrón de una regla `pattern`, una por expresión. */
function patternVar(plan, regexp, field) {
  if (!plan.patterns.has(regexp)) {
    const taken = new Set(plan.patterns.values());
    let name = `${goUnexported(field)}Pattern`;
    for (let n = 2; taken.has(name); n += 1) name = `${goUnexported(field)}Pattern${n}`;
    plan.patterns.set(regexp, name);
  }
  return plan.patterns.get(regexp);
}

/** Una cota (`min`/`max`) comparada con el valor, según su tipo Go. */
function boundTest(value, goType, bound, op) {
  const text = String(bound);
  // Un puntero se desreferencia ANTES de llamar al método: `*x.Cmp(...)` sería `*(x.Cmp(...))`.
  if (goType === 'wire.Decimal') return `${value.startsWith('*') ? `(${value})` : value}.Cmp(wire.MustDecimal(${goString(text)})) ${op} 0`;
  if (goType === 'int32' || goType === 'int64') {
    if (/^-?\d+$/.test(text)) return `${value} ${op} ${text}`;
    return `wire.NewDecimal(int64(${value}), 0).Cmp(wire.MustDecimal(${goString(text)})) ${op} 0`;
  }
  throw new Error(`keel-go no sabe comparar una cota sobre ${goType}`);
}

/**
 * Las comprobaciones de las reglas que NO son de presencia sobre un valor presente: `{ init?, test, message }`, con
 * el mensaje por defecto de Hibernate Validator (lo que imprime Bean Validation en keel-spring).
 */
function valueChecks(rules, value, goType, list, field, plan) {
  const checks = [];
  for (const rule of rules) {
    switch (rule.rule) {
      case 'size': {
        const min = rule.min ?? 0;
        const max = rule.max ?? 2147483647;
        const length = list ? `len(${value})` : goType === 'string' ? `textLength(${value})` : null;
        if (!length) throw new Error(`keel-go no sabe medir el tamaño de ${goType}`);
        if (!list) plan.uses.add('textLength');
        const tests = [...(min > 0 ? [`n < ${min}`] : []), ...(rule.max != null ? [`n > ${max}`] : [])];
        if (tests.length > 0) checks.push({ init: `n := ${length}`, test: tests.join(' || '), message: `size must be between ${min} and ${max}` });
        break;
      }
      case 'pattern':
        if (goType !== 'string') throw new Error(`keel-go no sabe aplicar un patrón a ${goType}`);
        checks.push({ test: `!${patternVar(plan, rule.regexp, field)}.MatchString(${value})`, message: `must match "${rule.regexp}"` });
        break;
      case 'min':
        checks.push({ test: boundTest(value, goType, rule.value, '<'), message: `must be greater than or equal to ${rule.value}` });
        break;
      case 'max':
        checks.push({ test: boundTest(value, goType, rule.value, '>'), message: `must be less than or equal to ${rule.value}` });
        break;
      case 'digits':
        plan.uses.add('exceedsDigits');
        checks.push({ test: `exceedsDigits(${value}, ${rule.integer}, ${rule.fraction})`, message: `numeric value out of bounds (<${rule.integer} digits>.<${rule.fraction} digits> expected)` });
        break;
      default:
        if (!PRESENCE.has(rule.rule)) throw new Error(`keel-go no sabe escribir la regla de validación '${rule.rule}'`);
    }
  }
  return checks;
}

/** Las líneas de unas comprobaciones, con su sangría. */
function checkLines(checks, sink, path, indent) {
  return checks.flatMap(({ init, test, message }) => [
    `${indent}if ${init ? `${init}; ` : ''}${test} {`,
    `${indent}\t${sink}.add(${path}, ${goString(message)})`,
    `${indent}}`
  ]);
}

/** Las reglas de presencia que no se cumplen con el valor ausente (o, si `present` es null, siempre presente). */
function presenceChecks(rules, present, value) {
  const checks = [];
  const absent = present ? `!${present}` : null;
  for (const rule of rules) {
    if (rule.rule === 'notNull' && absent) checks.push({ test: absent, message: 'must not be null' });
    if (rule.rule === 'notBlank') checks.push({ test: [absent, `strings.TrimSpace(${value}) == ""`].filter(Boolean).join(' || '), message: 'must not be blank' });
    if (rule.rule === 'notEmpty') checks.push({ test: [absent, `len(${value}) == 0`].filter(Boolean).join(' || '), message: 'must not be empty' });
  }
  return checks;
}

/**
 * Todas las comprobaciones de un componente: `present` es la expresión que dice si llegó (null: siempre llega),
 * `value` la del valor y `pathOf` la del campo en el detalle (un literal Go).
 */
export function componentChecks(component, { rules, each, present, value, sink, path, plan, indent = '\t' }) {
  const type = elementType(component);
  const lines = [];
  lines.push(...checkLines(presenceChecks(rules, present, value), sink, path, indent));
  const others = checkLines(valueChecks(rules, value, component.list ? 'list' : type, component.list, component.name, plan), sink, path, present ? `${indent}\t` : indent);
  if (others.length > 0) lines.push(...(present ? [`${indent}if ${present} {`, ...others, `${indent}}`] : others));
  if (each.length > 0) {
    const elementChecks = [
      ...checkLines(presenceChecks(each, null, 'e'), sink, 'at', `${indent}\t`),
      ...checkLines(valueChecks(each, 'e', type, false, component.name, plan), sink, 'at', `${indent}\t`)
    ];
    if (elementChecks.length > 0) {
      lines.push(`${indent}for i, e := range ${value} {`, `${indent}\tat := fmt.Sprintf(${goString(`${path.slice(1, -1)}[%d]`)}, i)`, ...elementChecks, `${indent}}`);
    }
  }
  return lines;
}

/** Las comprobaciones de un opcional de tres estados (PATCH): solo si llegó, y la de presencia si llegó a null. */
function threeStateChecks(component, { rules, each, field, sink, path, plan }) {
  const type = elementType(component);
  const inner = checkLines(valueChecks(rules, 'value', component.list ? 'list' : type, component.list, component.name, plan), sink, path, '		');
  if (each.length > 0) {
    const elementChecks = checkLines(valueChecks(each, 'e', type, false, component.name, plan), sink, 'at', '			');
    if (elementChecks.length > 0) {
      inner.push('		for i, e := range value {', `			at := fmt.Sprintf(${goString(`${path.slice(1, -1)}[%d]`)}, i)`, ...elementChecks, '		}');
    }
  }
  // Llegó a null: lo incumplen las reglas de presencia, y ninguna otra.
  const messages = { notNull: 'must not be null', notBlank: 'must not be blank', notEmpty: 'must not be empty' };
  const nulled = rules.filter((rule) => messages[rule.rule]).map((rule) => `		${sink}.add(${path}, ${goString(messages[rule.rule])})`);
  if (inner.length === 0 && nulled.length === 0) return [];
  if (inner.length === 0) return [`	if ${field}.IsNull() {`, ...nulled, '	}'];
  const head = `	if value, ok := ${field}.Get(); ok {`;
  return nulled.length === 0 ? [head, ...inner, '	}'] : [head, ...inner, `	} else if ${field}.IsNull() {`, ...nulled, '	}'];
}

/** ¿Llega el componente como puntero (opcional, o con default que pone el dominio)? */
function isPointer(operation, component) {
  return componentType(operation, component).startsWith('*');
}

function returnErr(expression) {
  return [`\tif ${expression}; err != nil {`, '\t\treturn msg, err', '\t}'];
}

function renderReader(model, operation, plan) {
  const { asBody, bodyRequired } = shapeOf(operation);
  const multipart = Boolean(operation.multipart);
  const components = messageComponents(operation, model);
  const message = messageType(operation);
  const pathLines = [];
  const bodyLines = [];
  const pathChecks = [];
  const bodyChecks = [];
  const queryRequired = [];
  const queryLines = [];
  const queryChecks = [];
  const mustBePresent = [];
  const identity = [];
  const paramPath = (name) => goString(`${operation.name}.${name}`);

  // 1. Ruta. En la ruta la presencia no dice nada: el segmento existe o la ruta no casa.
  for (const param of components.filter((c) => c.fromPath)) {
    const field = `msg.${goExported(param.name)}`;
    if (isText(param) && param.kind !== 'enum') pathLines.push(`\t${field} = r.PathValue(${goString(param.name)})`);
    else pathLines.push(...returnErr(`${field}, err = ${textReader(model, param, plan)}(r.PathValue(${goString(param.name)}))`));
    const rules = (param.inputValidation ?? []).filter((rule) => !PRESENCE.has(rule.rule));
    pathChecks.push(...componentChecks(param, { rules, each: [], present: null, value: field, sink: 'inParams', path: paramPath(param.name), plan }));
  }

  for (const component of components) {
    if (component.fromPath) continue;
    // El binario se lee de su parte, en SU posición: Spring resuelve los argumentos en orden, así que una parte que falta
    // se descubre antes que un parámetro posterior y antes de validar ninguna restricción.
    if (isFile(component)) {
      if (!multipart) continue;
      const field = `msg.${goExported(component.name)}`;
      if (isPointer(operation, component)) queryLines.push(`	${field} = form.optionalPart(${goString(component.name)})`);
      else queryRequired.push(...returnErr(`${field}, err = form.requirePart(${goString(component.name)})`));
      continue;
    }
    const field = `msg.${goExported(component.name)}`;
    // La identidad del llamante no viaja en la petición: la estampa el lector desde la credencial, DESPUÉS de leer y
    // validar la petición (en keel-spring la estampa el controller sobre el comando ya validado).
    if (component.resolvedIdentity) {
      const pointer = isPointer(operation, component);
      // Con level: optional (DSL 2.27), sin token no hay identidad: el campo se queda vacío y nada lanza.
      const optional = operation.optionalAuth;
      const credential = optional
        ? ['\tcredential, identified, err := optionalCallerIdentity(r.Context())', '\tif err != nil {', '\t\treturn msg, err', '\t}']
        : ['\tcredential, err := callerIdentity(r.Context())', '\tif err != nil {', '\t\treturn msg, err', '\t}'];
      const onlyIdentified = (lines) => (optional ? ['\tif identified {', ...lines.map((line) => `\t${line}`), '\t}'] : lines);
      if (resolvesCaller(model, operation)) {
        // La credencial del token es UNA de las del recurso: se resuelve a su clave natural (vacía si no es de nadie).
        identity.push(...credential);
        if (pointer) {
          identity.push(...onlyIdentified(['\tresolved, err := resolve(r.Context(), credential)', '\tif err != nil {', '\t\treturn msg, err', '\t}', '\tif resolved != "" {', `\t\t${field} = &resolved`, '\t}']));
        } else identity.push(...onlyIdentified(returnErr(`${field}, err = resolve(r.Context(), credential)`)));
      } else if (usesCallerIdentity(model)) {
        if (optional || pointer) identity.push(...credential, ...onlyIdentified([`\t${field} = ${pointer ? '&credential' : 'credential'}`]));
        else identity.push(...returnErr(`${field}, err = callerIdentity(r.Context())`));
      } else (asBody ? bodyChecks : queryLines).push(`\t// ${field}: la identidad del llamante no se lee de la petición (el diseño no autentica).`);
      continue;
    }
    // La página con persistencia: el Pageable de Spring Data (página, tamaño y orden), con el orden del diseño cuando
    // el cliente no pide uno. Los defaults y el tope: keel-core/gen/pagination.js. Lo que el cliente puede pedir en
    // ?sort= (DSL 2.32): ruta del contrato → propiedad del adaptador; sin sortable, nada.
    if (component.pageable) {
      plan.uses.add('pageableParam');
      const { defaultSize, maxSize, defaultSort } = pageableDefaults(model, operation);
      const sort = defaultSort.map((criterion) => `{Property: ${goString(criterion.property)}, Direction: domain.${criterion.direction === 'desc' ? 'SortDesc' : 'SortAsc'}}`);
      const sortable = (operation.sortable ?? []).map((entry) => `${goString(entry.path)}: ${goString(entry.property)}`);
      const sortableArg = sortable.length > 0 ? `map[string]string{${sortable.join(', ')}}` : 'nil';
      queryLines.push(...returnErr(`${field}, err = pageableParam(r, ${defaultSize}, ${maxSize}, []domain.SortOrder{${sort.join(', ')}}, ${sortableArg})`));
      continue;
    }
    // La página sin persistencia: dos enteros de la query con sus defaults (también con cuerpo).
    if (component.paging) {
      plan.uses.add('pageParam');
      const fallback = component.name === 'size' ? model.pagination?.defaultSize ?? 20 : 0;
      queryLines.push(...returnErr(`${field}, err = pageParam(r, ${goString(component.name)}, ${fallback})`));
      continue;
    }
    // El elemento de un lote (DSL 2.30): el sobre trae la LISTA sin leer, y solo se validan su presencia y su maxItems
    // (las reglas de la lista); cada elemento lo lee y valida el bucle, para que uno mal formado sea su resultado (D3).
    if (component.batchItem) {
      const over = operation.bodyFields.find((field) => field.name === operation.batch.over);
      const name = goString(over.name);
      plan.uses.add('rawList');
      plan.uses.add('has');
      bodyLines.push(...returnErr(`err = rawList(fields, ${name}, &items)`));
      bodyChecks.push(...componentChecks(over, { rules: over.inputValidation ?? [], each: [], present: `has(fields, ${name})`, value: 'items', sink: 'inBody', path: name, plan }));
      continue;
    }
    // El null de un PATCH sobre un campo que el dominio exige no vacía nada: es un 400 (keel-core/gen/model.js).
    const rules = component.patchNotNull ? [{ rule: 'notNull' }, ...(component.inputValidation ?? [])] : component.inputValidation ?? [];
    const each = component.list ? component.elementInputValidation ?? [] : [];
    const pointer = isPointer(operation, component);
    if (asBody) {
      // 2. Cuerpo: cada miembro presente sobre su campo, con el contrato del cable.
      const name = goString(component.name);
      if (isThreeState(operation, component)) {
        plan.uses.add('optionalMember');
        bodyLines.push(...returnErr(`err = optionalMember(fields, ${name}, &${field})`));
        bodyChecks.push(...threeStateChecks(component, { rules, each, field, sink: 'inBody', path: name, plan }));
        continue;
      }
      plan.uses.add('member');
      bodyLines.push(...returnErr(`err = member(fields, ${name}, &${field})`));
      const rounding = scaleRounding(operation, component, 'msg');
      if (rounding) bodyLines.push(rounding);
      if (!pointer) plan.uses.add('has');
      const present = pointer ? `${field} != nil` : `has(fields, ${name})`;
      bodyChecks.push(...componentChecks(component, { rules, each, present, value: pointer ? `*${field}` : field, sink: 'inBody', path: name, plan }));
      if (component.required && !pointer && !component.list) mustBePresent.push(component.name);
      continue;
    }
    // 3. Query.
    const name = goString(component.name);
    if (component.required && !pointer) {
      plan.uses.add('requireParam');
      queryRequired.push(...returnErr(`err = requireParam(r, ${name})`));
    }
    if (component.kind === 'composite') {
      plan.uses.add('unreadableParam');
      queryLines.push(...returnErr(`err = unreadableParam(r, ${name})`));
      continue;
    }
    let present;
    if (component.list) {
      plan.uses.add('listParam');
      queryLines.push(...returnErr(`${field}, err = listParam(r, ${name}, ${textReader(model, component, plan)})`));
      present = `${field} != nil`;
    } else if (pointer) {
      if (isText(component) && component.kind !== 'enum') {
        plan.uses.add('optionalText');
        queryLines.push(`\t${field} = optionalText(r, ${name})`);
      } else {
        plan.uses.add('optionalParam');
        queryLines.push(...returnErr(`${field}, err = optionalParam(r, ${name}, ${textReader(model, component, plan)})`));
      }
      present = `${field} != nil`;
    } else {
      if (isText(component) && component.kind !== 'enum') {
        plan.uses.add('queryValue');
        queryLines.push(`\t${field}, _ = queryValue(r, ${name})`);
      } else {
        plan.uses.add('requiredParam');
        queryLines.push(...returnErr(`${field}, err = requiredParam(r, ${name}, ${textReader(model, component, plan)})`));
      }
      present = null;
    }
    queryChecks.push(...componentChecks(component, { rules, each, present, value: pointer ? `*${field}` : field, sink: 'inParams', path: paramPath(component.name), plan }));
  }

  // Una subida lee el formulario lo primero: un cuerpo que no es multipart, demasiado grande o roto se rechaza antes de
  // convertir la ruta. Sus campos pasan a ser la query de r.
  const out = multipart
    ? ['	form, err := readMultipart(r)', '	if err != nil {', '		return msg, err', '	}', '	r = form.withFields(r)', ...pathLines]
    : [...pathLines];
  if (asBody) {
    plan.uses.add('readObject');
    out.push(`	fields, err := readObject(r, ${bodyRequired})`, '	if err != nil {', '		return msg, err', '	}', ...bodyLines);
    if (bodyChecks.some((line) => !line.startsWith('	//'))) {
      plan.uses.add('violations');
      // El sobre de un lote asíncrono (DSL 2.30) se valida como los parámetros: el mensaje invalidParams de keel-spring, que
      // no tiene MethodParameter con el que construir el del cuerpo.
      out.push(`	inBody := violations{${operation.batch?.execution === 'async' || isKeyedBatch(model, operation) ? 'params: true' : ''}}`, ...bodyChecks, ...returnErr('err = inBody.err()'));
    } else out.push(...bodyChecks);
  }
  out.push(...queryRequired, ...queryLines);
  const paramChecks = [...pathChecks, ...queryChecks];
  if (paramChecks.length > 0) {
    plan.uses.add('violations');
    out.push('\tinParams := violations{params: true}', ...paramChecks, ...returnErr('err = inParams.err()'));
  }
  if (mustBePresent.length > 0) {
    // Lo que el diseño exige y no llegó sin una regla que lo diga: la petición no se puede leer (en keel-spring, el
    // constructor del record no admite el null).
    plan.uses.add('has');
    plan.uses.add('malformed');
    out.push(`\tif ${mustBePresent.map((name) => `!has(fields, ${goString(name)})`).join(' || ')} {`, '\t\treturn msg, malformed(nil)', '\t}');
  }
  out.push(...identity);
  if (operation.batch) {
    // El sobre de un lote (DSL 2.30): el mensaje sin el elemento, y los elementos sin leer.
    const body = out.join('\n').replace(/return msg, /g, 'return msg, items, ');
    return `// ${readerName(operation)} lee el sobre del lote ${operation.route.method} ${model.api.routeBase}${operation.route.path} (${operation.name}): el
// mensaje con todo lo demás ya leído, sin el elemento, y los elementos sin leer, que lee el bucle (batch.go).
func ${readerName(operation)}(r *http.Request) (msg application.${message}, items []jsontext.Value, err error) {
${body}${out.length > 0 ? '\n' : ''}\treturn msg, items, nil
}`;
  }
  return `// ${readerName(operation)} lee ${operation.route.method} ${model.api.routeBase}${operation.route.path} (${operation.name}) al mensaje de su caso de
// uso, en el orden del binding de keel-spring: la ruta, el cuerpo, la query y después sus reglas.
func ${readerName(operation)}(r *http.Request${resolvesCaller(model, operation) ? ', resolve func(context.Context, string) (string, error)' : ''}) (msg application.${message}, err error) {
${out.join('\n')}${out.length > 0 ? '\n' : ''}\treturn msg, nil
}`;
}

// ─── La tabla de rutas ──────────────────────────────────────────────────────────────────────────

/** La fila del contrato HTTP de una operación: lo que registra `routes` y compara la paridad. */
export function routeRow(model, operation) {
  const { asBody, bodyRequired } = shapeOf(operation);
  // El Pageable viaja como los parámetros de Spring Data; `sort`, solo con sortable (DSL 2.32, U3).
  const names = (c) => (c.pageable ? ((operation.sortable ?? []).length > 0 ? ['page', 'size', 'sort'] : ['page', 'size']) : [c.name]);
  const query = asBody
    ? messageComponents(operation, model).filter((c) => c.paging).flatMap(names)
    : messageComponents(operation, model)
        .filter((c) => !c.fromPath && !c.resolvedIdentity && !isFile(c))
        .flatMap(names);
  return {
    operation: operation.name,
    method: operation.route.method,
    path: `${model.api.routeBase}${operation.route.path}`,
    // Un lote (DSL 2.30): el per-item responde 207 y el alta asíncrona 202 con el trabajo.
    status: batchSuccessStatus(operation),
    location: operation.batch?.execution === 'async' || returnsLocation(model, operation),
    query,
    body: asBody ? (bodyRequired ? 'required' : 'optional') : null
  };
}

function routesFile(model) {
  const { httpapi } = layout(model);
  const rowsOf = ({ operation }) => [
    { ...routeRow(model, operation), handle: endpointName(operation) },
    // Las dos rutas del trabajo de un lote asíncrono (DSL 2.30): su estado y sus resultados.
    ...(operation.batch?.execution === 'async' ? batchJobRouteRows(model, operation) : [])
  ];
  const rows = servedRoutes(model).flatMap(rowsOf).map((row) => {
    const parts = [
      `Operation: ${goString(row.operation)}`,
      `Method: ${METHOD_CONSTANTS[row.method] ?? goString(row.method)}`,
      `Path: ${goString(row.path)}`,
      `Status: ${statusOf(row.status)}`,
      ...(row.location ? ['Location: true'] : []),
      ...(row.query.length > 0 ? [`Query: []string{${row.query.map(goString).join(', ')}}`] : []),
      ...(row.body ? [`Body: ${goString(row.body)}`] : []),
      `handle: (*api).${row.handle}`
    ];
    return `\t{${parts.join(', ')}},`;
  });
  const body = `
// Route es una fila del contrato HTTP del servicio: una operación con su ruta, su status de éxito y cómo viaja su
// entrada.
type Route struct {
	// Operation es la operación del diseño.
	Operation string
	// Method es el método HTTP.
	Method string
	// Path es la ruta completa, con sus parámetros entre llaves.
	Path string
	// Status es el status de éxito.
	Status int
	// Location dice si la respuesta lleva la cabecera Location.
	Location bool
	// Query son los parámetros que se leen de la query.
	Query []string
	// Body es "required" u "optional" si la operación lee un cuerpo JSON, o "" si no lo lee.
	Body string

	handle func(*api, http.ResponseWriter, *http.Request) error
}

// routes es el contrato HTTP del servicio como DATOS, una fila por operación con ruta en el orden del diseño. Es el
// único mapa de rutas: de aquí se registran todos los endpoints, y lo compara con keel-spring el test de paridad.
var routes = []Route{
${rows.join('\n')}
}

// Routes devuelve el contrato HTTP del servicio: una copia de la tabla de la que se registran los endpoints.
func Routes() []Route {
	return slices.Clone(routes)
}
`;
  return { path: `${httpapi.dir}/routes.go`, content: packageFile(model, httpapi, { imports: ['net/http', 'slices'], body }) };
}

/** Las constantes Go de los valores de un enum, para su lector de texto. */
export function enumValues(model, name) {
  const enumDef = (model.enums ?? []).find((e) => e.name === name);
  if (!enumDef) throw new Error(`keel-go: el enum ${name} no está en el modelo`);
  return enumDef.values.map((value) => `domain.${enumConstant(name, value.literal)}`);
}

