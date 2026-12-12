// Capa application con el patrón mediator: por cada operación, su mensaje CQRS (en
// application/commands o application/queries) y su handler en application/usecases, que es donde el
// agente implementa la lógica. El mismo reparto que keel-spring.
//
// El mensaje es una clase inmutable con sus campos declarados (los decoradores de validación del
// borde los pone el incremento 5 sobre ellos) y un constructor por objeto: con muchos campos, una
// lista posicional se desordena sin que el compilador lo note si dos comparten tipo.
//
// El handler nace con las notas del diseño (precondiciones, reglas, errores, eventos, formato) y
// termina en `throw`: COMPILA y falla en ejecución nombrando la operación, como el
// UnsupportedOperationException de keel-spring. No importa nada de Nest: lo marca
// @ApplicationComponent(), declara su mensaje con @Handles(...) y sus dependencias en `inject`.
//
// Lo que cuelga de capas que keel-nest todavía no genera (el puerto del repositorio, el almacén de
// idempotencia, el correo, los clientes salientes) llega con su incremento: el handler de hoy solo
// inyecta lo que existe.

import { FRAMEWORK_RESPONSES as FW_API } from '@keel-system/keel-core/gen/api-errors';
import { scopingExemptClause, scopingListTail } from '@keel-system/keel-core/gen/read-scope';
import { fixedReplyToNote, PARTIAL_DELIVERY_CLAUSE } from '@keel-system/keel-core/gen/mail-message';
import { GUARD_RACE_LOST } from '@keel-system/keel-core/gen/race-notes';
import { clockedCreationNote } from '@keel-system/keel-core/gen/deadlines';
import { awaitingSinceNotes } from '@keel-system/keel-core/gen/awaiting-since';
import { IDEMPOTENCY_CLAIM_FIRST_REASON, sweepRaceLine } from '@keel-system/keel-core/gen/race-notes';
import { childPageNote, childPageOf } from '@keel-system/keel-core/gen/child-pages';
import { unsupportedContentTypeRaise } from './storage.js';
import { adjustsInputScale } from '@keel-system/keel-core/gen/constraints';
import { BATCH_ITEM_COMPONENT } from './batch.js';
import { batchNote } from '@keel-system/keel-core/gen/batch';
import { DIRS, classPath, declType, fieldImports, isNullable, tsModule, tsdoc } from './render.js';
import { textFilterNotes, hasPatternFilter } from '@keel-system/keel-core/gen/text-filters';
import { finderNote } from '@keel-system/keel-core/gen/query-filters';
import { finderCall } from './finders.js';
import { usesLikePattern, LIKE_PATTERN_TS } from './persistence-entities.js';
import { refTargetsOf, listedIdsNote } from '@keel-system/keel-core/gen/ref-targets';
import { outboundBoundaryNote } from '@keel-system/keel-core/gen/outbound-boundary';
import { missingKeyNote } from '@keel-system/keel-core/gen/idempotency-key';
import { callOutcomeNote } from '@keel-system/keel-core/gen/call-outcome';
import { inverseCollectionsNote } from '@keel-system/keel-core/gen/inverse-collections';
import { resolverPath } from './ref-resolvers.js';
import { uploadNotes } from '@keel-system/keel-core/gen/buckets';
import { declaredErrorFor, effectiveErrorCode, operationError } from '@keel-system/keel-core/gen/declared-errors';
import { STORAGE_POLICIES_TS, FILE_STORAGE_TS } from './storage.js';
import { callerResolution } from './security.js';
import { mailPorts, sendsMail } from './mail.js';
import { ANNOTATIONS_TS, ENTRY_GATE_TS, HANDLERS_TS, MESSAGES_TS } from './mediator.js';
import { PAGED_RESPONSE_TS } from './dtos.js';
import { repositoryRoots, portClass, portPath, occupantFinders, naturalKeyFinder, PAGE_TS } from './repositories.js';
import { deadlineHandlerNote, lateTransitionNote } from '@keel-system/keel-core/gen/deadlines';
import { invariantHandlerNotes } from '@keel-system/keel-core/gen/entity-checks';
import { producedErrorNote, producedErrors } from '@keel-system/keel-core/gen/produced-errors';
import { clockDependencies, lateTransitionHint } from './timer.js';
import { relievingOperations, idempotencyOutcomeCode, scheduleDispatch, dispatchNote, carriesEntryGate, entryGateNote, usesEntryGate, ownershipNotes } from '@keel-system/keel-core/gen';
import { manualTriggerNote, scheduledByTimer } from '@keel-system/keel-core/gen/timer-plan';
import { COMMAND_DISPATCHER_TS } from './mediator.js';
import { OPERATION_CACHE_TS } from './cache.js';
import { cacheNote } from '@keel-system/keel-core/gen/cache-plan';
import { deletedRootOf, logicalDeletionNote, restoreNote } from '@keel-system/keel-core/gen/data-lifecycle';
import * as history from './history.js';
import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { DEFAULT_IDEMPOTENCY_TTL_SECONDS } from '@keel-system/keel-core/gen/request-idempotency';
import { IDEMPOTENCY_STORE_TS, usesRequestIdempotency } from './request-idempotency.js';
import { CALLER_SCOPE_TS, scopedOperation, CALLER_ROLES_TS, roleCheckedOperation } from './security.js';
import { schedulerPath } from './scheduling.js';
import { followUpRejectionNote, refundReferenceNote, savedMethodNote } from '@keel-system/keel-core/gen/rejection-notes';
import { currencyNote, notFoundSweepNote, refundSweepNote, sweepIsolationNote, tracksRefundInFlight } from '@keel-system/keel-core/gen/payment-gateways';

/**
 * Lo que la nota del handler dice de la tabla de monedas (currencyNote de keel-core), con los nombres de TypeScript. Vive
 * aquí y no en payments.js, que importa este módulo: el ciclo revienta al cargar.
 */
export const CURRENCY_NOTE_NAMES = Object.freeze({
  table: 'src/domain/payment/currencies.ts (Currencies)',
  digits: 'Currencies.minorUnits(currency)',
  fits: 'Currencies.fitsScale(amount, currency)',
  absent: 'null',
  platform: 'Intl, que discrepa en 25 monedas'
});
import { storedInNote } from '@keel-system/keel-core/gen/natural-key-guard';
import { portPath as clientPortPath } from './http-clients.js';
import { projectorPath, readerPath, replicaBatchFinder, replicas } from './projections.js';
import { repositoryOf, isPartialUpdate } from '@keel-system/keel-core/gen/features';
import { VERSIONED_TS, carriesExpectedVersions, conditionalHandlerNote, returnsVersioned, versionedType } from './conditional-writes.js';
import { readScopeChild, readScopeHandlerCall, readScopeImport } from './read-scope.js';
import { readScopeNote, optionalIdentityNote } from '@keel-system/keel-core/gen/read-scope';
import { compensationNote } from '@keel-system/keel-core/gen/compensation';
import { claimedTransition, claimedTransitionNote } from '@keel-system/keel-core/gen/claimed-transitions';
import { rescueConflict, rescueFailureNote } from '@keel-system/keel-core/gen/rescue-notes';
export { isPartialUpdate };

export function generate(model) {
  const files = [];
  for (const service of model.services ?? []) {
    for (const operation of service.operations ?? []) {
      files.push(renderMessage(model, operation));
      files.push(renderHandler(model, operation));
    }
  }
  if (usesEntryGate(model)) files.push(entryGateFile());
  return files;
}

/**
 * La puerta en el inicializador de un mensaje (`entryGate: EntryGate.SUBSCRIPTION`), o null si el mensaje de esa
 * operación no la lleva. La usan el controlador, el reloj y la nota de la suscripción.
 */
export function entryGateAssignment(model, operationName, gate) {
  const operation = (model.services ?? []).flatMap((service) => service.operations ?? []).find((candidate) => candidate.name === operationName);
  return operation && carriesEntryGate(model, operation) ? `entryGate: EntryGate.${gate}` : null;
}

function entryGateFile() {
  const body = `/**
 * La puerta por la que entra una operación. Solo la lleva el mensaje de una operación que entra por HTTP y por alguna
 * otra: HTTP es la única que puede responder un error a quien llamó, y las reglas del diseño distinguen por ella.
 */
export enum EntryGate {
  HTTP = 'HTTP',
  SUBSCRIPTION = 'SUBSCRIPTION',
  DISPATCH = 'DISPATCH',
  SCHEDULE = 'SCHEDULE'
}`;
  return { path: ENTRY_GATE_TS, content: tsModule(ENTRY_GATE_TS, [], body) };
}

export function messagePath(operation) {
  return classPath(operation.messageKind === 'query' ? DIRS.queries : DIRS.commands, operation.messageClass);
}

export function handlerPath(operation) {
  return classPath(DIRS.usecases, operation.handlerClass);
}

/**
 * Componentes del mensaje: parámetros de ruta (en el orden del path) + campos del cuerpo +
 * paginación. Los comparte el controlador (incremento 5) para construir el mensaje.
 */
export function messageComponents(model, operation) {
  const components = [...(operation.pathParams ?? [])];
  for (const field of operation.bodyFields ?? []) {
    // Un lote (DSL 2.30): el mensaje lleva UN elemento del campo que se recorre, no la lista. Sin reglas propias: el
    // elemento ya lo leyó y validó el bucle (batch.ts), y el mensaje no es el cuerpo de ninguna petición.
    if (operation.batch?.over === field.name) {
      components.push({ ...field, name: BATCH_ITEM_COMPONENT, tsType: field.elementTsType, list: false, inputValidation: [], elementInputValidation: [], inputRules: [], elementInputRules: [], batchItem: true });
      continue;
    }
    components.push(field);
  }
  if (operation.paginated) {
    if (repositoryRoots(model).length > 0) {
      // Con persistencia, la página viaja como un Pageable (página, tamaño y orden), el de Spring Data.
      components.push({ name: 'pageable', tsType: 'Pageable', elementTsType: 'Pageable', kind: 'base', required: true, pageable: true, imports: [{ symbol: 'Pageable', from: PAGE_TS, type: true }] });
    } else {
      // Sin persistencia, dos enteros.
      components.push({ name: 'page', tsType: 'number', elementTsType: 'number', kind: 'base', base: 'int', required: true, imports: [] });
      components.push({ name: 'size', tsType: 'number', elementTsType: 'number', kind: 'base', base: 'int', required: true, imports: [] });
    }
  }
  return components;
}

/** El tipo de retorno de la operación, o null si no devuelve nada. */
export function returnTypeOf(operation, model = null) {
  // La query de historial (DSL 2.29) devuelve la página de entradas de wire-contract.md, no un DTO del diseño.
  if (operation.historyOf) return history.HISTORY_RESPONSE;
  if (!operation.responseDto) return null;
  // La lectura que da el ETag y la escritura condicional que devuelve su raíz devuelven también la versión (D6 de
  // PLAN-DSL-225-ESCRITURA-CONDICIONAL.md): el compilador obliga al agente a darla.
  if (model && returnsVersioned(model, operation)) return versionedType(operation.responseDto.name);
  // PagedResponse<T> ya envuelve la lista: envolverla además daría PagedResponse<T[]>.
  if (operation.paginated) return `PagedResponse<${operation.responseDto.name}>`;
  if (operation.returnsList) return `${operation.responseDto.name}[]`;
  return operation.responseDto.name;
}

function returnImports(operation, model = null) {
  const imports = [];
  if (model && returnsVersioned(model, operation)) imports.push({ symbol: 'Versioned', from: VERSIONED_TS, type: true });
  if (operation.responseDto) imports.push({ symbol: operation.responseDto.name, from: classPath(DIRS.dtos, operation.responseDto.name), type: true });
  if (operation.historyOf) imports.push(history.historyResponseImport());
  if (operation.paginated) imports.push({ symbol: 'PagedResponse', from: PAGED_RESPONSE_TS, type: true });
  return imports;
}

/** Mensaje y handler que corresponden a la clase de la operación. */
function contracts(operation, returnType) {
  if (operation.messageKind === 'query') {
    return { base: `Query<${returnType ?? 'void'}>`, baseSymbol: 'Query', handler: `QueryHandler<${operation.messageClass}, ${returnType ?? 'void'}>`, handlerSymbol: 'QueryHandler' };
  }
  if (operation.messageKind === 'returningCommand') {
    return { base: `ReturningCommand<${returnType}>`, baseSymbol: 'ReturningCommand', handler: `ReturningCommandHandler<${operation.messageClass}, ${returnType}>`, handlerSymbol: 'ReturningCommandHandler' };
  }
  return { base: 'Command', baseSymbol: 'Command', handler: `CommandHandler<${operation.messageClass}>`, handlerSymbol: 'CommandHandler' };
}

function renderMessage(model, operation) {
  const file = messagePath(operation);
  const returnType = returnTypeOf(operation, model);
  const contract = contracts(operation, returnType);
  const imports = [{ symbol: contract.baseSymbol, from: MESSAGES_TS }, ...returnImports(operation, model)];
  const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));
  const partial = isPartialUpdate(operation);
  const components = messageComponents(model, operation);

  const declarations = [];
  const props = [];
  const assigns = [];
  for (const component of components) {
    imports.push(...fieldImports(model, component));
    // En un PATCH, un opcional del cuerpo distingue AUSENTE (undefined: conserva el valor) de
    // PRESENTE CON NULL (vacía el campo). El tipo lo dice: `campo?: T | null`. También una lista: ausente no
    // la toca y null o [] la vacían (list-never-null, keel-core/gen/wire.js), como el JsonNullable de keel-spring.
    const threeState = partial && !fromPath.has(component.name) && !component.required && (operation.bodyFields ?? []).some((f) => f.name === component.name);
    // Un campo con default puede no llegar (por eso la entrada no exige su presencia): en el
    // mensaje admite null, y el default lo aplica el dominio.
    // La identidad resuelta contra varias credenciales (resolvedBy) puede no ser de nadie: el mensaje lleva
    // null y la operación responde con el error que declare el diseño (la misma decisión que keel-spring).
    const unresolvable = component.resolvedIdentity && callerResolution(model) != null;
    const type = (component.initializer != null && !component.generated && !component.list && !isNullable(component)) || unresolvable
      ? `${declType(component)} | null`
      : declType(component);
    const optional = threeState ? '?' : '';
    const notes = componentNotes(model, component, fromPath);
    declarations.push(`${notes}${tsdoc(component.description, '  ')}  readonly ${component.name}${optional}: ${type}${threeState && !isNullable(component) ? ' | null' : ''};`);
    props.push(`    readonly ${component.name}${optional}: ${type}${threeState && !isNullable(component) ? ' | null' : ''};`);
    assigns.push(`    this.${component.name} = ${scaleRounded(component, `props.${component.name}`)};`);
  }

  // La puerta por la que llegó (keel-core/gen/entry-gates.js): obligatoria, así que nadie construye el mensaje sin decirla.
  if (carriesEntryGate(model, operation)) {
    imports.push({ symbol: 'EntryGate', from: ENTRY_GATE_TS });
    declarations.push(`  /** La puerta por la que llegó este mensaje. La fija quien lo construye: el controlador generado pone HTTP. */
  readonly entryGate: EntryGate;`);
    props.push('    readonly entryGate: EntryGate;');
    assigns.push('    this.entryGate = props.entryGate;');
  }
  // La versión que el cliente leyó (api.concurrency): la estampa el controlador desde If-Match; nula desde otra puerta.
  if (carriesExpectedVersions(model, operation)) {
    declarations.push(`  /**
   * Las versiones que valen, del If-Match de la petición (api.concurrency). Las estampa el controlador generado; null
   * —sin cabecera, '*' u otra puerta— no compara. Pásala tal cual a loadExpecting.
   */
  readonly expectedVersions: readonly number[] | null;`);
    props.push('    readonly expectedVersions?: readonly number[] | null;');
    assigns.push('    this.expectedVersions = props.expectedVersions ?? null;');
  }
  // El alcance de una lectura acotada (DSL 2.27, D1): lo estampa el controlador desde el token. Obligatorio: nadie
  // construye el mensaje sin decir qué filas ve quien lee.
  if (operation.readScope) {
    imports.push(readScopeImport());
    declarations.push(`  /**
   * Qué filas ve quien lee (lectura acotada, DSL 2.27): lo estampa el controlador generado desde el token; no se acepta
   * del cuerpo ni de la query. Pásalo tal cual al puerto: el adaptador filtra con él.
   */
  readonly readScope: ReadScope;`);
    props.push('    readonly readScope: ReadScope;');
    assigns.push('    this.readScope = props.readScope;');
  }
  const scope = idempotencyScope(operation);
  const body = `${tsdoc(operation.description)}export class ${operation.messageClass} extends ${contract.base} {
${declarations.join('\n')}${declarations.length > 0 ? '\n\n' : ''}  constructor(${props.length > 0 ? `props: {\n${props.join('\n')}\n  }` : ''}) {
    super();${assigns.length > 0 ? `\n${assigns.join('\n')}` : ''}
  }${scope}
}`;
  return { path: file, content: tsModule(file, imports, body) };
}

/**
 * `constraints.scale` (DSL 2.14, `adjustsInputScale` de keel-core): el decimal escalar se pone a su escala al ENTRAR;
 * con `round` se redondea, y con `reject` solo se rellena, porque la validación del borde ya rechazó los decimales de
 * más. No tiene clase propia donde normalizarse —la de un compuesto la pone su value object—, así que va en el
 * mensaje, el primer punto por el que pasa: el `save` de keel-nest devuelve la entidad en memoria, no lo que guardó la
 * columna.
 */
function scaleRounded(component, expression) {
  const numeric = component.numeric;
  if (component.kind === 'composite' || !adjustsInputScale(numeric)) return expression;
  return `${expression} == null ? ${expression} : ${expression}.setScale(${numeric.scale}, 'HALF_UP')`;
}

/** Las notas de un componente del mensaje que el diseño obliga a decir donde se ve. */
function componentNotes(model, component, fromPath) {
  const notes = [];
  if (fromPath.has(component.name)) return '';
  // El formato heredado de un value type se valida YA en la entrada (keel-core/gen/constraints.js): un valor mal
  // formado es un 400 antes que cualquier error de negocio. El dominio lo repite para lo que no entra por la API.
  const inherited = component.list ? null : component.inheritedPattern;
  if (inherited) {
    notes.push(
      `El formato del value type ${component.typeName ?? 'del campo'} (${inherited}) se valida YA en la entrada: mal formado`,
      'es un 400 antes que cualquier precondición. No lo valides otra vez al principio del handler.',
      `El dominio lo repite con ${component.typeName}Format.validate(...) (${classPath(DIRS.valueObjects, `${component.typeName}Format`)})`,
      'en el factory o el método de negocio de la entidad que recibe el valor: es lo que cubre lo que no entra por',
      'la API (un evento, una operación interna), y lo exige el gate check-domain-guards.sh.'
    );
  }
  if (component.resolvedIdentity) {
    notes.push(
      'Lo resuelve el servidor desde la credencial (security.authentication.callerIdentity): no llega del',
      'cuerpo, lo estampa el controlador.'
    );
    const resolution = callerResolution(model);
    if (resolution) {
      // Resuelto ya en la puerta: las dos (controlador y listener) pasan la clave natural, así que el handler
      // no vuelve a mirar credenciales. Lo único que decide es qué hacer con el null.
      notes.push(
        `Llega YA resuelto a la clave natural de ${resolution.entity.name} (${resolution.keyField}): por HTTP lo resuelve`,
        `CallerIdentityResolver con ${resolution.port}.${resolution.finder}(...), y por eventos el listener con el`,
        `mismo finder. null = la credencial no pertenece a ningún ${resolution.entity.name}: es la precondición de la`,
        'operación y responde con el error que el diseño declare para ella.'
      );
    }
  }
  return notes.length > 0 ? `${notes.map((line) => `  // ${line}`).join('\n')}\n` : '';
}

/**
 * El ÁMBITO de la clave de idempotencia, ya compuesto (DSL 2.17, `idempotency.partitionBy`): la
 * misma decisión que keel-spring. Lo usa el registro de idempotencia (request-idempotency.js).
 */
function idempotencyScope(operation) {
  const idempotency = operation.idempotency;
  if (!idempotency || idempotency.guard === 'natural-key') return '';
  const partition = idempotency.partitionBy ?? [];
  const value = [operation.name, ...partition.map((field) => `\${String(this.${field})}`)].join(':');
  return `

  /**
   * Ámbito de la clave de idempotencia: ${partition.length > 0 ? `la operación y ${partition.join(', ')} (idempotency.partitionBy)` : 'la operación (sin partitionBy la clave es GLOBAL entre llamantes: lo decidió el diseño)'}.
   * No lo compongas a mano.
   */
  idempotencyScope(): string {
    return \`${value}\`;
  }

  /** La ventana de la clave (idempotency.ttlSeconds, o el default del mecanismo): el último argumento de save. */
  idempotencyTtlSeconds(): number {
    return ${idempotency.ttlSeconds ?? DEFAULT_IDEMPOTENCY_TTL_SECONDS};
  }`;
}

function renderHandler(model, operation) {
  const file = handlerPath(operation);
  const returnType = returnTypeOf(operation, model);
  const contract = contracts(operation, returnType);
  const imports = [
    { symbol: 'ApplicationComponent', from: ANNOTATIONS_TS },
    { symbol: 'Handles', from: ANNOTATIONS_TS },
    { symbol: contract.handlerSymbol, from: HANDLERS_TS, type: true },
    { symbol: operation.messageClass, from: messagePath(operation) },
    // G152 (barrido de purchase-orders, 2026-12-12): la nota manda escribir `PagedResponse.of(...)`, un VALOR; importado solo
    // como tipo, seguir la nota no compila (TS1361) y el agente quitaba el `type` a mano. La misma condición que la nota.
    ...returnImports(operation, model).map((entry) =>
      entry.symbol === 'PagedResponse' && operation.responseDto && repositoryRoots(model).length > 0 ? { ...entry, type: false } : entry
    )
  ];

  const dependencies = [];
  // El puerto del repositorio del agregado de la operación (el de su raíz si opera sobre una hija),
  // como en keel-spring: lo que el handler necesita para cumplir su caso de uso, inyectado. La raíz que restaura o borra
  // una operación del ciclo de vida (DSL 2.28) cuenta como la suya aunque su payload no la nombre (`restoreMyCard`).
  const repository = repositoryOf(model, operation) ?? lifecycleRootOf(model, operation);
  if (repository) {
    imports.push({ symbol: portClass(repository), from: portPath(repository) });
    dependencies.push({ type: portClass(repository), name: decap(portClass(repository)) });
  }
  // El registro de la idempotencia de petición: el handler lo usa (la nota de abajo dice cómo).
  if (usesRegistry(model, operation)) {
    imports.push({ symbol: 'IdempotencyStore', from: IDEMPOTENCY_STORE_TS });
    dependencies.push({ type: 'IdempotencyStore', name: 'idempotencyStore' });
  }
  // El alcance por recurso: el puerto ya está generado con su adaptador; el handler lo usa donde lo digan
  // las reglas (la nota de abajo).
  if (scopedOperation(model, operation)) {
    imports.push({ symbol: 'CallerScope', from: CALLER_SCOPE_TS });
    dependencies.push({ type: 'CallerScope', name: 'callerScope' });
  }
  // Los exentos de una regla de propiedad: el puerto ya está generado con su adaptador.
  if (roleCheckedOperation(model, operation)) {
    imports.push({ symbol: 'CallerRoles', from: CALLER_ROLES_TS });
    dependencies.push({ type: 'CallerRoles', name: 'callerRoles' });
  }
  // El trabajo que el diseño le atribuye a esta operación en otro servidor (`dependencies.activations`, por
  // `triggeredBy`): el puerto del cliente se inyecta, o el camino de menor resistencia es no llamarlo. Solo
  // el canal síncrono: `via.publishes` lo emite el agregado.
  for (const { activation } of operation.dependencyActivations ?? []) {
    const client = (model.httpClients ?? []).find((candidate) => candidate.clientClass === activation.http?.clientClass);
    if (!client || dependencies.some((dep) => dep.type === client.clientClass)) continue;
    imports.push({ symbol: client.clientClass, from: clientPortPath(client) });
    dependencies.push({ type: client.clientClass, name: decap(client.clientClass) });
  }
  // La operación de PROYECCIÓN (la que dispara la suscripción de un `fedBy`): escribe la copia por su proyector, que es
  // la única puerta de escritura de la réplica (13j).
  for (const projection of projectionsFedBy(model, operation)) {
    if (dependencies.some((dep) => dep.type === projection.projectorClass)) continue;
    imports.push({ symbol: projection.projectorClass, from: projectorPath(projection) });
    dependencies.push({ type: projection.projectorClass, name: decap(projection.projectorClass) });
  }
  // El dato que esta operación PIDE a otro servidor (`dependencies.needs`, por `usedBy`), bajo demanda: el puerto
  // del cliente se inyecta por el mismo criterio que el de una activación (incremento 13i).
  for (const { need } of operation.dependencyNeeds ?? []) {
    // Replicada (13j): se lee por el lector, que es quien aplica onMiss; nunca el repositorio de la réplica.
    if (need.strategy === 'replicated' && need.replica) {
      if (!dependencies.some((dep) => dep.type === need.replica.readerClass)) {
        imports.push({ symbol: need.replica.readerClass, from: readerPath(need.replica) });
        dependencies.push({ type: need.replica.readerClass, name: decap(need.replica.readerClass) });
      }
      continue;
    }
    if (need.strategy !== 'on-demand' || !need.fetch) continue;
    const client = (model.httpClients ?? []).find((candidate) => candidate.clientClass === need.fetch.clientClass);
    if (!client || dependencies.some((dep) => dep.type === client.clientClass)) continue;
    imports.push({ symbol: client.clientClass, from: clientPortPath(client) });
    dependencies.push({ type: client.clientClass, name: decap(client.clientClass) });
  }
  // La salida por correo, por el mismo criterio (mail.sentBy es el único enlace del DSL entre un caso de uso y el
  // correo): sin el puerto delante, el camino de menor resistencia es no mandarlo, y no lo detecta nada.
  if (sendsMail(model, operation)) {
    for (const port of mailPorts(model)) {
      imports.push(port);
      dependencies.push({ type: port.symbol, name: decap(port.symbol) });
    }
  }
  // El despacho de otro caso de uso (use-cases.dispatches, 2.21): el diseño dice que esta operación ejecuta otra,
  // así que recibe el puerto delante y la nota de cómo. El mismo criterio que keel-spring.
  if ((operation.dispatches ?? []).length > 0) {
    imports.push({ symbol: 'CommandDispatcher', from: COMMAND_DISPATCHER_TS });
    dependencies.push({ type: 'CommandDispatcher', name: 'commandDispatcher' });
  }
  // Los plazos de negocio (DSL 2.26): quien saca la entidad de un estado con plazo hacia otro destino le da al dominio la
  // hora del reloj inyectable y la duración vigente de los plazos, con los que el método de transición hace el rechazo
  // tardío. Sin inyectarlos, el camino de menor resistencia es new Date(), que no deja probar el segundo exacto.
  // G89: la operación que hace nacer una entidad cuyo campo es el inicio de un plazo recibe el reloj.
  if (lateTransitionNote(model, operation) || clockedCreationNote(model, operation)) {
    for (const dep of clockDependencies(model).filter((candidate) => lateTransitionNote(model, operation) || /clock/i.test(candidate.name))) {
      if (dependencies.some((candidate) => candidate.type === dep.type)) continue;
      imports.push(dep.import);
      dependencies.push({ type: dep.type, name: dep.name });
    }
  }
  // La caché de lectura, por el mismo criterio: el diseño la atribuye a esta operación, así que recibe el puerto
  // delante (keel-spring igual).
  if (operation.cache) {
    imports.push({ symbol: 'OperationCache', from: OPERATION_CACHE_TS });
    dependencies.push({ type: 'OperationCache', name: 'operationCache' });
  }
  // Las referencias embebidas (`embed`): el mapper exige la RefDto por parámetro y el agregado solo guarda el id
  // ajeno, así que el handler recibe el resolver —nunca el repositorio de la otra raíz—, que resuelve por lote.
  for (const { entity } of refTargetsOf(model, operation)) {
    const resolver = `${entity.name}RefResolver`;
    if (dependencies.some((dep) => dep.type === resolver)) continue;
    imports.push({ symbol: resolver, from: resolverPath(entity) });
    dependencies.push({ type: resolver, name: decap(resolver) });
  }
  // La subida: la operación con un campo `file` comprueba la política de su bucket y sube el binario. Los dos agentes
  // de catalog inyectaron los dos puertos a mano (2026-10-11); keel-spring igual.
  if (uploadNotes(model, operation, { sizeCode: '' }).length > 0) {
    imports.push({ symbol: 'StoragePolicies', from: STORAGE_POLICIES_TS }, { symbol: 'FileStorage', from: FILE_STORAGE_TS });
    dependencies.push({ type: 'StoragePolicies', name: 'storagePolicies' }, { type: 'FileStorage', name: 'fileStorage' });
  }
  if (operation.responseDto?.entity && model.entities.some((e) => e.name === operation.responseDto.entity)) {
    const mapper = `${operation.responseDto.entity}ApplicationMapper`;
    imports.push({ symbol: mapper, from: classPath(DIRS.mappers, mapper) });
    dependencies.push({ type: mapper, name: mapper[0].toLowerCase() + mapper.slice(1) });
  }

  const notes = handlerNotes(model, operation);
  const param = operation.messageKind === 'query' ? 'query' : 'command';
  const result = returnType ?? 'void';
  const ctor = dependencies.length > 0
    ? `\n\n  constructor(${dependencies.map((dep) => `private readonly ${dep.name}: ${dep.type}`).join(', ')}) {}`
    : '';
  const body = `${tsdoc(operation.description)}@ApplicationComponent()
@Handles(${operation.messageClass})
export class ${operation.handlerClass} implements ${contract.handler} {
  /** Dependencias del constructor, en su orden: las inyecta UseCaseModule. */
  static readonly inject = [${dependencies.map((dep) => dep.type).join(', ')}] as const;${ctor}

  async handle(${param}: ${operation.messageClass}): Promise<${result}> {
    // TODO (agente): implementar la lógica de negocio de esta operación.
${notes.map((note) => `    // ${note}`).join('\n')}${notes.length > 0 ? '\n' : ''}    throw new Error('TODO: ${operation.name}');
  }
}`;
  return { path: file, content: tsModule(file, imports, body) };
}

function decap(name) {
  return name[0].toLowerCase() + name.slice(1);
}

function handlerNotes(model, operation) {
  const notes = [];
  // El relevo en un índice único condicionado: la ÚNICA forma de escribirlo que funciona es en orden.
  for (const relieving of relievingOperations(model).filter((r) => r.operation.name === operation.name)) {
    const occupant = occupantFinders(model, repositoryRoots(model).find((root) => root.name === relieving.entity.rootEntity) ?? relieving.entity)
      .find((finder) => finder.state === relieving.state);
    notes.push(
      `ORDEN OBLIGATORIO (índice único condicionado sobre ${relieving.entity.name}.${relieving.state}): esta operación RELEVA — saca una fila ` +
        `de '${relieving.state}' y mete otra en el mismo acto—, y el índice se comprueba por FILA y no se puede diferir. Retira la que ` +
        `estaba${occupant ? ` (la encuentras con ${relieving.entity.name}Repository.${occupant.name}(...))` : ''} y GUÁRDALA con save(...) ANTES ` +
        'de guardar la nueva: cada save escribe en ese momento, así que el orden de los save es el orden en que el motor los comprueba. ' +
        'Al revés, la transición legítima muere con el error de unicidad del diseño — un 409 en el camino feliz. No lo arregles quitando ' +
        'el índice: es el invariante que el diseño declaró.'
    );
  }
  if (sendsMail(model, operation)) {
    const guard = operation.guardClaim;
    notes.push(
      'Correo: esta operación lo manda (mail.sentBy). Compón el MailMessage y llama a this.mailSender.send(...). ' +
        'Un correo que sale NO lo deshace ningún rollback, así que la guarda tiene que estar CONFIRMADA antes del envío — ' +
        'no basta con que haya ocurrido: ' +
        (guard
          ? `empieza por ${guard.method}(...) del puerto ${guard.entity}Repository, que pasa el agregado a ${guard.to} en su PROPIA ` +
            `transacción y devuelve null si otra ejecución llegó antes (${GUARD_RACE_LOST}). Hacer esa transición solo en memoria la deja sin existir para nadie hasta el ` +
            `commit final, que llega DESPUÉS del envío: si el proceso cae en medio, el agregado vuelve a ${guard.from.join(' o ')} ` +
            'y el ciclo siguiente manda un SEGUNDO correo a una persona real'
          : `${operation.idempotency ? 'la clave de idempotencia' : 'la transición declarada'} tiene que estar persistida y ` +
            'confirmada antes de llamar a this.mailSender.send(...), no solo aplicada en memoria') +
        `. Un MailDeliveryException con partial() ${PARTIAL_DELIVERY_CLAUSE}. ` +
        'El adaptador y el renderizador ya están escritos: no los toques — ver la skill keel-nest-mail'
    );
    const fixedReplyTo = fixedReplyToNote(model.mail);
    if (fixedReplyTo) notes.push(fixedReplyTo);
  }
  for (const note of scheduleNotes(model, operation)) notes.push(note);
  for (const note of idempotencyNotes(model, operation)) notes.push(note);
  const dispatch = dispatchNote(model, operation, { call: 'await this.commandDispatcher.{variant}(new {message}(...))' });
  const gate = entryGateNote(model, operation, { read: 'command.entryGate', value: (entry) => `EntryGate.${entry}` });
  // La escritura condicional (api.concurrency): cargar con loadExpecting y devolver la versión persistida.
  const repository = repositoryOf(model, operation) ?? lifecycleRootOf(model, operation);
  const conditional = conditionalHandlerNote(model, operation, operation.messageKind === 'query' ? 'query' : 'command', repository ? decap(portClass(repository)) : 'repository');
  if (conditional) notes.push(conditional);
  if (dispatch) notes.push(dispatch);
  if (gate) notes.push(gate);
  // Los plazos (DSL 2.26): la nota de la operación que caduca y la de las que salen del estado. Neutrales, las mismas en los cuatro.
  const expiring = deadlineHandlerNote(model, operation);
  if (expiring) notes.push(expiring);
  const creation = clockedCreationNote(model, operation, { clock: 'this.clock.now()' });
  if (creation) notes.push(creation);
  const late = lateTransitionNote(model, operation);
  if (late) notes.push(`${late} ${lateTransitionHint(model)}`);
  // La guarda del agregado y sus derivados (DSL 2.31): neutrales, las mismas en los cuatro.
  for (const note of invariantHandlerNotes(model, operation)) notes.push(note);
  // G82: la operación que encarga estampa la marca de espera de su reconciliación.
  notes.push(...awaitingSinceNotes(operation));
  const cacheParam = operation.messageKind === 'query' ? 'query' : 'command';
  const cached = cacheNote(model, operation, { call: `await this.operationCache.getOrLoad({cache}, ${cacheParam}, () => ...)` });
  if (cached) notes.push(cached);
  // La búsqueda con finder (DSL 2.22) ya aplica sus filtros, plegado y patrón incluidos: su nota sustituye a las de texto.
  const finder = finderNote(operation, { call: operation.finder ? finderCall(operation.finder) : '' });
  if (finder) notes.push(finder);
  // La respuesta paginada desde la página del dominio (control de lot-registry, 2026-12-10): sin la nota, el agente copiaba
  // los cinco campos a mano. Solo con repositorios, que es cuando existe la página del dominio.
  if (operation.paginated && operation.responseDto && repositoryRoots(model).length > 0) {
    notes.push(
      `Respuesta: \`PagedResponse.of(página, <conversión>)\` construye la página del contrato desde la del dominio, con los metadatos tal cual; ` +
        'no copies sus campos a mano. La conversión es la del mapper que pasa cada elemento a su DTO.'
    );
  }
  if (!operation.finder) for (const note of textFilterNotes(model, operation)) notes.push(note);
  if (!operation.finder && usesLikePattern(model) && hasPatternFilter(operation)) {
    notes.push(
      `El patrón LIKE de esos filtros lo compone LikePattern.prefix(...)/contains(...) (${LIKE_PATTERN_TS}, de build) sobre el valor ya plegado: ` +
        "nunca '%' concatenado a mano"
    );
  }
  for (const { entity, ref } of refTargetsOf(model, operation)) {
    const resolver = `this.${decap(`${entity.name}RefResolver`)}`;
    notes.push(
      operation.paginated || operation.returnsList
        ? `Embed ${entity.name}: por LOTE — recoge los ids de ${entity.name} de la página, UNA llamada a await ${resolver}.resolveAll(ids) y ${ref.name} = map.get(id) al mapear cada elemento. NUNCA findById dentro del bucle: es un N+1`
        : `Embed ${entity.name}: ${ref.name} = await ${resolver}.resolve(<id>)`
    );
  }
  const listed = listedIdsNote(model, operation, { call: `await this.${decap(`${operation.responseDto?.entity}Repository`)}.findAllById(query.{ids})` });
  if (listed) notes.push(listed);
  const inverse = inverseCollectionsNote(operation, { port: (name) => `await this.${decap(`${name}Repository`)}`, id: '<id del agregado>' });
  if (inverse) notes.push(inverse);
  // El ciclo de vida del dato (DSL 2.28): el borrado que marca y la restauración. Notas neutrales, las mismas en los cuatro.
  const deletedRoot = deletedRootOf(model, operation);
  const deletion = logicalDeletionNote(model, operation, { deleteCall: `await this.${decap(`${deletedRoot?.name ?? 'Raiz'}Repository`)}.deleteById(...)` });
  if (deletion) notes.push(deletion);
  if (operation.restores) {
    const port = `this.${decap(`${operation.restores}Repository`)}`;
    const restored = model.entities.find((candidate) => candidate.name === operation.restores);
    const keyFinder = restored ? naturalKeyFinder(model, restored) : null;
    const byKey = keyFinder ? `await ${port}.${keyFinder.name.replace(/^findBy/, 'findDeletedBy')}(...)` : '<el id de la borrada>';
    const restore = restoreNote(model, operation, { findCall: byKey, restoreCall: `await ${port}.restore(<su id>)`, absent: 'null' });
    if (restore) notes.push(restore);
  }
  // El lote (DSL 2.30): la nota neutral. El handler procesa UN elemento; el bucle es de batch.ts.
  if (operation.batch) notes.push(...batchNote(operation.batch));
  // El historial (DSL 2.29): la nota neutral, con la llamada al puerto de la raíz.
  if (operation.historyOf) {
    const historyRead = history.handlerNote(model, operation);
    if (historyRead) notes.push(historyRead);
  }
  const content = unsupportedContentTypeRaise(model);
  const sizeCode = effectiveErrorCode(model, FRAMEWORK_ERRORS.fileTooLarge);
  const sizeDeclared = declaredErrorFor(model, FRAMEWORK_ERRORS.fileTooLarge);
  const sizeError = sizeDeclared ? `new ${sizeDeclared.exceptionClass}(...)` : `new PayloadTooLargeException(${JSON.stringify(FW_API.fileTooLarge.message)}, { code: ${JSON.stringify(sizeCode)} })`;
  for (const note of uploadNotes(model, operation, { sizeCode, sizeError, contentCode: content?.code, contentError: content?.raise })) notes.push(note);
  for (const text of operation.preconditions ?? []) notes.push(`Precondición: ${text}`);
  for (const text of operation.rules ?? []) notes.push(`Regla (en orden): ${text}`);
  // Lo que hace el handler cuando la pasarela contesta que NO (DSL 2.20): nota neutral, la misma en los dos generadores.
  const rejection = followUpRejectionNote(model.payments, operation.name);
  if (rejection) notes.push(rejection);
  const refundReference = refundReferenceNote(model.payments, operation.name);
  if (refundReference) notes.push(refundReference);
  const saving = savedMethodNote(model.payments, operation.name, {
    saved: 'SavedPaymentMethod',
    rejected: 'GatewayRejectedPaymentMethodException',
    authentication: 'PaymentMethodAuthenticationRequiredException',
    unavailable: 'PaymentGatewayUnavailableException'
  });
  // La moneda y el importe (G5 de la evaluación de las corridas payment): la tabla del dominio, la misma en los cuatro.
  const currency = currencyNote(model.payments, operation.name, CURRENCY_NOTE_NAMES);
  if (currency) notes.push(currency);
  if (saving) notes.push(saving);
  // El barrido de pagos (G11 de la corrida payment de prueba-gelsa): el reclamo lo genera build en el puerto del registro.
  if (model.payments?.reconciliation?.sweep === operation.name) {
    const record = model.payments.record.entity;
    notes.push(
      `BARRIDO DE PAGOS: los candidatos ya RECLAMADOS los da this.${record.charAt(0).toLowerCase()}${record.slice(1)}Repository.claimForPaymentSweep(this.paymentReconciliation.staleBefore(new Date()), this.paymentReconciliation.batchSize()), ` +
        'que build generó (renueva awaitingSince con una escritura condicional en su propia transacción y la confirma antes de volver). ' +
        'Inyecta PaymentReconciliation (application/payment) y llama a paymentReconciliation.consult(reference, gatewayPaymentId) con cada uno, ' +
        'fuera de toda transacción, y aplica lo que devuelva según las reglas. No escribas otro reclamo: un segundo mecanismo en paralelo al generado no reclama nada, solo reparte peor.'
    );
    // La devolución en vuelo (corrida payment-spring): la consulta del cobro solo sabe el acumulado devuelto.
    if (tracksRefundInFlight(model.payments)) {
      notes.push(refundSweepNote(model.payments, 'paymentReconciliation.consultRefund(reference, refundReference, gatewayPaymentId, alreadyRefunded)'));
    }
    // El cobro que la pasarela no conoce (G3 de la evaluación de las corridas payment): con id, lo decide el handler.
    notes.push(notFoundSweepNote(model.payments));
    // Cada cobro aislado sin tragarse lo inesperado (G6 de la evaluación de las corridas payment): la regla de los cuatro.
    notes.push(
      sweepIsolationNote({
        unavailable: 'PaymentGatewayUnavailableException',
        conflict: 'OptimisticLockConflict, o el error del diseño en que lo traduce el save',
        domain: 'DomainException',
        aggregate: 'un AggregateError con todos'
      })
    );
  }
  const produced = producedErrors(model, operation);
  for (const code of operation.errors ?? []) {
    const error = operationError(model, operation.name, code);
    // G75 y G79: el error que produce build (la guarda del save, restore() del adaptador o una constraint única) no
    // es del handler: la nota no manda lanzarlo.
    const producer = produced.get(String(code).toUpperCase());
    if (producer) {
      notes.push(producedErrorNote({ code, http: error?.http ?? 409, produced: producer }));
      continue;
    }
    notes.push(
      `Error: lanzar ${error?.exceptionClass ?? code} (${code}, HTTP ${error?.http ?? 400})${error?.when ? ` cuando: ${error.when}` : ''}` +
        (error ? ` — ${classPath(DIRS.errors, error.exceptionClass)}` : '')
    );
  }
  // La propiedad (DSL 2.23): nota neutral, la misma en los tres generadores.
  const ownerParam = operation.messageKind === 'query' ? 'query' : 'command';
  for (const note of ownershipNotes(model, operation, { read: (field) => `${ownerParam}.${field}`, hasRole: (role) => `this.callerRoles.has('${role}')` })) notes.push(note);
  // La lectura acotada (DSL 2.27): el adaptador ya filtra; la nota neutral dice qué pasar y que no se filtre a mano.
  const scopedRead = readScopeNote(operation.readScope, {
    scope: `${ownerParam}.readScope`,
    call: readScopeHandlerCall(model, operation, operation.finder ? finderCall(operation.finder) : ''),
    child: readScopeChild(model, operation)
  });
  if (scopedRead) notes.push(scopedRead);
  // La identidad opcional (DSL 2.27, R3c): null es «anónimo», el token roto ya fue un 401 en el borde.
  const identityField = model.security?.callerIdentity?.field;
  if (operation.optionalAuth && identityField && messageComponents(model, operation).some((component) => component.resolvedIdentity)) {
    notes.push(optionalIdentityNote(`${ownerParam}.${identityField}`));
  }
  const scoping = model.security?.scoping;
  if (scopedOperation(model, operation)) {
    notes.push(
      `Alcance (security.authentication.scoping): this.callerScope ya está inyectado; comprueba ` +
        `this.callerScope.covers(<${scoping.over} del recurso>) donde lo digan las reglas; fuera del alcance, ${scoping.error}. ` +
        scopingExemptClause(scoping) + scopingListTail(operation, 'this.callerScope.scopedValues()')
    );
  }
  for (const transition of operation.transitions ?? []) {
    // La que aplica el reclamo de cola de esta operación no la aplica ningún método semántico (G68).
    const claim = claimedTransition(operation, transition);
    notes.push(
      claim
        ? claimedTransitionNote(claim, transition)
        : `Transición: ${transition.entity} ${(transition.from ?? []).join('|')} → ${transition.to}. La aplica el método semántico ` +
            'del agregado (que llama a transitionTo), nunca el handler asignando el estado.'
    );
  }
  for (const note of reconciliationNotes(model, operation)) notes.push(note);
  const compensation = compensationNote(operation);
  if (compensation) notes.push(compensation);
  for (const note of activationNotes(operation)) notes.push(note);
  // La frontera: encargar y dejar esperando es un orden de commits, no una transacción (keel-core/gen/outbound-boundary).
  const boundary = outboundBoundaryNote(model, operation);
  if (boundary) notes.push(boundary);
  // G50: la activación degradada devuelve su desenlace; qué hacer con cada uno es de este handler.
  const outcome = callOutcomeNote(operation, (constant) => `CallOutcome.${constant.toUpperCase()}`);
  if (outcome) notes.push(outcome);
  // G60: la página de las hijas de una raíz sale de su puerto.
  const childPage = childPageOf(model, operation);
  if (childPage) {
    const p = childPage;
    notes.push(childPageNote(p, `await this.${(p.owner.root.name.charAt(0).toLowerCase() + p.owner.root.name.slice(1))}Repository.${p.method}(${(p.owner.root.name.charAt(0).toLowerCase() + p.owner.root.name.slice(1))}Id, pageable)`));
  }
  // G53: el endpoint de un barrido sobre el cronómetro adelanta su tick; este handler solo lo ejecuta el cronómetro.
  const trigger = manualTriggerNote(model, operation.name);
  if (trigger) notes.push(trigger);
  for (const { dependency, need } of operation.dependencyNeeds ?? []) notes.push(needNote(dependency, need, operation, model));
  for (const note of projectionNotes(model, operation)) notes.push(note);
  for (const eventName of operation.emits ?? []) {
    const event = (model.events ?? []).find((e) => e.name === eventName);
    const emisores = [
      ...new Set((event?.emittedBy ?? []).filter((e) => e.operation === operation.name && e.aggregate).map((e) => e.aggregate))
    ];
    notes.push(
      `Emite: ${eventName} — lo hace ${emisores.length > 0 ? emisores.join(' o ') : 'el agregado'} con this.raise(${event?.className ?? `${eventName}Event`}.of(...)) dentro del método de negocio; el handler no publica nada`
    );
  }
  return notes.flatMap((note) => wrap(note));
}

/**
 * La nota de una operación disparada por reloj: cómo la despacha su scheduler (keel-core/gen/scheduling.js,
 * la misma decisión que keel-spring) y lo que eso le cambia al handler.
 */
/**
 * La nota de un barrido de RECONCILIACIÓN (incremento 11c), la de keel-spring. Dos formas: con el reclamo
 * generado no se le dice CÓMO reclamar —sería pedirle que reescriba lo que existe, y el camino de menor
 * resistencia es un segundo mecanismo en paralelo—; sin él, sí. Lo que es suyo en las dos (el ORDEN de los
 * commits, la carrera con el camino feliz, qué hacer con cada candidato) va en las dos.
 */
function reconciliationNotes(model, operation) {
  return (operation.reconciles ?? []).map(({ dependency, activation, waiting, claim }) => {
    const head =
      `Reconciliación de ${dependency}.${activation.name}: barre los encargos que nunca recibieron desenlace — el evento que los cerraría puede no llegar nunca. `;
    const decide = `Decide qué hace con cada uno según el efecto declarado ("${activation.effect}"): reintentar el encargo o disparar la compensación. Si el diseño no lo dice, es designGap. `;
    const noTransaction =
      'SIN TRANSACCIÓN ABARCADORA: el scheduler lo despacha con dispatchWithoutTransaction, así que cada llamada al adaptador de repositorio abre y confirma la SUYA y la llamada al proveedor cae fuera de todas. ';
    const race = sweepRaceLine({ invalid: 'InvalidStateTransitionException', conflict: sweepConflict(model) });
    const republish =
      'Y si lo que haces es reencargar publicando un evento, no lo absorbe nada: cada réplica hace su propio raise y estampa un metadata.eventId distinto, así que para el consumidor son N hechos. ';
    if (claim) {
      return (
        head +
        `EL RECLAMO YA ESTÁ GENERADO: toma el lote con this.${decap(`${claim.entity}Repository`)}.${claim.method}(). Devuelve SOLO los candidatos que ESTA réplica se llevó —${scheduledByTimer(model, operation.name) ? 'el tick del cronómetro es al menos una vez y puede repetirse en otra réplica' : 'el barrido corre en todas a la vez'}— y ya trae dentro el umbral que declara el diseño, la cota del lote y la caducidad de la marca (config/parameters/<perfil>/reconciliation.yaml). NO escribas otro reclamo (ni un finder por estado, ni un lock, ni una marca propia en ${claim.entity}): un segundo mecanismo en paralelo al generado no reclama nada, solo reparte peor. ` +
        decide +
        noTransaction +
        reconciliationOrder(operation, activation, true) +
        'El reclamo no sustituye a la idempotencia saliente: lo que absorbe una llamada repetida al proveedor —tras una caducidad o un reintento— es solo esa. ' +
        republish +
        race +
        'Lo verifica infra/check-idempotency.sh, familia reconciliation'
      );
    }
    const key = `reconciliation.${activation.name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`;
    return (
      head +
      (waiting.length > 0 ? `Los candidatos son ${waiting.join(', ')} que llevan demasiado tiempo ahí. ` : 'Los candidatos son las entidades que quedaron esperando el desenlace. ') +
      `build NO pudo generar el reclamo (su aviso dice por qué), así que lo escribes tú, en el adaptador del repositorio y no aquí. DESDE CUÁNDO: la marca temporal la declara el diseño en awaitingSince${activation.awaitingSince ? ` (${activation.awaitingSince})` : ''}; NO uses createdAt ni un updatedAt de auditoría. ` +
      `Los tres números —umbral (${activation.unansweredParameter ? `el parámetro ${activation.unansweredParameter.name}, en ${activation.unansweredParameter.unit}: no hay ${key}.unanswered-after-seconds` : `${key}.unanswered-after-seconds`}, del diseño), caducidad del reclamo y cota del lote— están en RECONCILIATION_SETTINGS[${JSON.stringify(activation.name)}] (infrastructure/persistence/reconciliation/reconciliation-settings.ts): léelos de ahí, no de una constante. ` +
      'CÓMO reclamar: con la MISMA tienda que build genera para los reclamos que sí puede (ReconciliationClaimStore.claim, una marca persistida que caduca), confirmada ANTES de llamar al proveedor; no con un lock, que solo aísla mientras dura su transacción. ' +
      decide +
      noTransaction +
      reconciliationOrder(operation, activation, false) +
      republish +
      race +
      'Lo verifica infra/check-idempotency.sh, familia reconciliation'
    );
  });
}

/**
 * El ORDEN de un barrido de reconciliación, el de keel-spring: si reintenta la misma activación, proveedor
 * primero y transición después; si llama a OTRA que DESHACE el encargo, la entidad se resuelve primero.
 */
function reconciliationOrder(operation, activation, claimGenerated) {
  const calls = (operation.dependencyActivations ?? []).filter(({ activation: called }) => called.http);
  const retries = calls.some(({ activation: called }) => called.name === activation.name);
  const undoes = calls.filter(({ activation: called }) => called.name !== activation.name);
  const first = claimGenerated ? '(1) el reclamo, que ya está hecho y confirmado' : '(1) marcar el reclamo y confirmar, que es lo que lo hace visible a las demás réplicas';
  if (undoes.length > 0 && !retries) {
    const names = undoes.map(({ dependency, activation: called }) => `${dependency}.${called.name}`).join(', ');
    return (
      `ORDEN: aquí el barrido no reintenta el encargo, lo DESHACE con ${names}, así que va al revés que un reintento — ` +
      `${first}; (2) transición al estado final y confirmar (save); (3) después, fuera de toda transacción, llamar a ${names}. ` +
      'Llamar antes y morir antes de confirmar dejaría deshecho el trabajo del proveedor y la entidad todavía en espera. Si una regla del diseño fija el orden, manda la regla. '
    );
  }
  return (
    `ORDEN: son DOS commits y no se confunden — ${first}; (2) llamar al proveedor, FUERA de toda transacción; (3) transición al estado final y confirmar (save). ` +
    'Si actúas y mueres antes de (3), la marca caduca y la pasada siguiente repite la llamada, que es lo que absorbe la idempotencia saliente. ' +
    'Al revés —confirmar el desenlace y luego actuar— si mueres en medio dejas la entidad resuelta y el trabajo vivo en el proveedor: un huérfano que no detecta nadie. Si una regla del diseño fija el orden, manda la regla. '
  );
}

function activationNotes(operation) {
  const notes = [];
  const sweep = Boolean(operation.schedule);
  const reconciles = (operation.reconciles ?? []).length > 0;
  for (const { dependency, activation } of operation.dependencyActivations ?? []) notes.push(activationNote(dependency, activation, sweep));
  // El ORDEN de los efectos, el mismo que keel-spring. En un barrido de reconciliación el orden es otro y
  // lo dice su nota (incremento 11c), así que aquí no se da: dos órdenes opuestos en el mismo stub no son dos
  // consejos, son uno que el agente elegiría al azar.
  const calls = (operation.dependencyActivations ?? []).filter(({ activation }) => activation.http);
  if ((operation.transitions ?? []).length === 0 || calls.length === 0 || reconciles) return notes;
  const fromKeys = operation.transitions.flatMap((t) => (t.from ?? []).map((state) => `${t.entity}::${state}`));
  const branches = fromKeys.some((key, index) => fromKeys.indexOf(key) !== index);
  const decided = branches ? calls.filter(({ activation }) => activation.awaits === 'outcome') : [];
  const decidedNames = new Set(decided.map(({ activation }) => activation.name));
  if (decided.length > 0) {
    notes.push(
      `ORDEN de los efectos: ${decided.map(({ dependency, activation }) => `${dependency}.${activation.name}`).join(', ')} es awaits: outcome y su resultado DECIDE la transición. ` +
        'Comprueba primero la precondición de estado SIN escribir nada, llama después y aplica la transición que corresponda al veredicto. ' +
        'Si una regla del diseño fija el orden, manda la regla'
    );
  }
  const outgoing = calls.filter(({ activation }) => !decidedNames.has(activation.name));
  if (outgoing.length > 0) {
    const guards = operation.transitions.map((t) => `${t.entity}: ${(t.from ?? []).join('|')} → ${t.to}`).join('; ');
    notes.push(
      `ORDEN de los efectos: aplica PRIMERO la transición de estado (${guards}) y solo después llama a ${outgoing.map(({ dependency, activation }) => `${dependency}.${activation.name}`).join(', ')}. ` +
        'La llamada saliente no es transaccional: si sale antes y la guarda del agregado rechaza el cambio, el rollback revierte la fila ' +
        'pero el trabajo ya está encargado en el otro servidor y nadie lo deshace'
    );
  }
  return notes;
}

/** Si el dato SALE en la respuesta (`exposedAs`): el mapper lo pide por parámetro. */
function exposeNote(need, operation) {
  if (!need.exposedAs || !need.dtoName) return '';
  const many = operation.returnsList || operation.paginated;
  const batch = need.strategy === 'replicated' && many ? ' En un listado, lee el lote de una vez, no un dato por elemento.' : '';
  return ` El dato SALE en la respuesta: el mapper pide un ${need.dtoName} por parámetro y lo pone en el campo '${need.exposedAs}' — si no lo tienes, pásalo null, que es lo que el contrato admite cuando el proveedor no responde.${batch}`;
}

/** La nota de un dato que esta operación pide a otro servidor (`needs`): la de keel-spring. */
function needNote(depId, need, operation, model) {
  const why = need.description ? ` — ${need.description}` : '';
  if (need.strategy === 'on-demand') {
    if (!need.fetch) {
      return `Dependencia ${depId}.${need.name} (on-demand)${why}: el diseño no resuelve la llamada (fetchedFrom no apunta a ninguna de http-clients). No inventes el canal: dilo en el reporte`;
    }
    const policy = need.onUnavailable
      ? ` Si ${depId} no responde, el fallback del adaptador ya aplica onUnavailable: ${need.onUnavailable.action}; no lo captures para convertirlo en otra cosa.`
      : '';
    return `Dependencia ${depId}.${need.name} (on-demand)${why}: pide el dato con await this.${decap(need.fetch.clientClass)}.${need.fetch.call}(...), que ya devuelve el resultado de dominio (${need.fetch.resultType}): el DTO del cable no cruza a application. El retry y el circuito ya están en el adaptador: no los repitas.${policy}${exposeNote(need, operation)}`;
  }
  const { replica } = need;
  if (!replica) {
    return `Dependencia ${depId}.${need.name} (replicada)${why}: la réplica no se pudo resolver (revisa los avisos del build); no leas el dato por tu cuenta`;
  }
  const onMiss = {
    fetch: `Si la copia aún no tiene el dato, el lector lo pide a ${depId} y lo guarda (su hydrate es tuyo: lo dice su TODO).`,
    fail: `Si la copia aún no tiene el dato, el lector lanza ${replica.onMiss.exceptionClass ?? replica.onMiss.error}: no lo captures para seguir con un valor inventado.`,
    degrade: `Si la copia aún no tiene el dato, el lector devuelve null y el resultado degradado lo escribes TÚ, distinguible por el cliente de una respuesta normal: ${replica.onMiss.degradedTo}`
  }[replica.onMiss.action];
  // En un listado, primero el lote: un byKey(...) por elemento son N consultas por página. La misma nota que keel-spring.
  const replicaEntity = model?.entities?.find((entity) => entity.name === replica.entityName);
  const batch = (operation?.returnsList || operation?.paginated) && replicaEntity && replicaBatchFinder(model, replicaEntity)
    ? ` Esta operación devuelve una lista: lee la página entera con await this.${decap(replica.readerClass)}.byKeys(...) (UNA consulta) y pasa por byKey(...) solo las claves que falten, que es donde se aplica onMiss.`
    : '';
  return `Dependencia ${depId}.${need.name} (replicada)${why}: lee ${replica.entityName} con await this.${decap(replica.readerClass)}.byKey(...), que ya aplica onMiss: ${replica.onMiss.action}. ${onMiss}${batch} NUNCA leas el repositorio de la réplica directamente ni la escribas desde aquí: la copia solo se escribe desde ${replica.projectorClass}.${exposeNote(need, operation)}`;
}

/** Las réplicas que alimenta la suscripción que dispara esta operación (`fedBy`). */
function projectionsFedBy(model, operation) {
  const fed = (model.subscriptions ?? []).filter((sub) => sub.trigger === operation.name && sub.feedsReplica);
  return replicas(model)
    .filter(({ entity }) => fed.some((sub) => sub.feedsReplica.entity === entity.name))
    .map(({ need }) => need.replica);
}

/** La nota de la operación de proyección. */
function projectionNotes(model, operation) {
  return projectionsFedBy(model, operation).map(
    (replica) =>
      `Proyección de ${replica.entityName}: aplica el estado que informa el evento con await this.${decap(replica.projectorClass)}.apply({ ... }) —upsert idempotente que ya descarta la reentrega tardía—. Es la ÚNICA escritura de la copia: no la guardes por el repositorio.`
  );
}

/** La nota de una activación: el trabajo que esta operación delega en otro servidor (la de keel-spring). */
function activationNote(depId, activation, sweep) {
  if (activation.event) {
    return `Activación ${depId}.${activation.name}: ${activation.effect} — se delega publicando ${activation.event.name}, que emite el agregado con this.raise(${activation.event.className ?? '...'}.of(...)) dentro del método de negocio. El handler no publica nada, y no esperes respuesta: publicar un evento no devuelve resultado`;
  }
  if (!activation.http) {
    return `Activación ${depId}.${activation.name}: ${activation.effect} — el diseño no resuelve el canal (via.client/call no existe en http-clients). No inventes la llamada: dilo en el reporte`;
  }
  const awaits = {
    outcome: `awaits: outcome — el resultado que devuelve ${depId} condiciona el desenlace de esta operación: no basta con que la llamada no falle. Qué significa un desenlace negativo lo dice el diseño: si specs/decisions.yaml acepta OBL-OUTCOME-NEGATIVE-UNDECIDED, manda esa decisión (y puede que el cuerpo no importe).`,
    acknowledgement: `awaits: acknowledgement — basta con que ${depId} acuse recibo; no interpretes el cuerpo como parte del desenlace.`,
    nothing: sweep
      ? 'awaits: nothing — no se espera nada de vuelta, pero la llamada sigue siendo síncrona y su timeout bloquea la pasada del barrido.'
      : 'awaits: nothing — no se espera nada de vuelta, pero la llamada sigue siendo síncrona y ocurre DENTRO de la transacción que abrió el UseCaseMediator: su timeout la mantiene abierta.'
  }[activation.awaits];
  const onFailure = activation.onFailure;
  const failure = {
    ignore: `onFailure: ignore — que ${depId} no responda no interrumpe esta operación; el fallback del adaptador ya lo absorbe y lo registra. No lo reintentes aquí.`,
    fail: `onFailure: fail — si ${depId} no responde, esta operación falla con ${onFailure?.exceptionClass ?? onFailure?.error}; el fallback del adaptador ya la lanza. No la captures para convertirla en otra cosa.`,
    degrade: `onFailure: degrade — si ${depId} no responde, esta operación degrada y el resultado degradado lo escribes TÚ: ${onFailure?.degradedTo}`
  }[onFailure?.action];
  const port = activation.http.clientClass;
  return `Activación ${depId}.${activation.name}: ${activation.effect} — invoca this.${decap(port)}.${activation.http.call}(...) (con await). El retry y el circuito ya están en el adaptador: no los repitas. ${awaits ?? ''} ${failure ?? ''}`.trim();
}

function scheduleNotes(model, operation) {
  if (!operation.schedule) return [];
  const mode = scheduleDispatch(model, operation);
  const where = `${schedulerPath(model.services.find((service) => service.operations.includes(operation)))}`;
  // Con el cronómetro (inc. 8 del plan 2.26) la dispara su <Operación>ScheduleTimer en UNA réplica por tick, al menos una
  // vez; y si el reclamo lo escribe el agente, es él quien avisa del lote lleno para que el tick drene.
  const agentClaims = (operation.claim ?? []).length === 0 && !(operation.reconciles ?? []).some((reconcile) => reconcile.claim);
  const notes = [
    scheduledByTimer(model, operation.name)
      ? `Por reloj (cron ${operation.schedule.cron}): la dispara el cronómetro (${operation.name[0].toUpperCase()}${operation.name.slice(1)}ScheduleTimer, que llama a ${where}) en UNA réplica por tick, pero AL MENOS UNA VEZ: si la réplica muere a mitad de la pasada, otra la repite al vencer el arriendo. Lo que ` +
        'actúa sobre lo que encuentra tiene que RECLAMARLO (marcar la fila y quedarse con las que esta réplica se llevó), no solo leerlo. ' +
        'El tick DRENA: repite la pasada mientras el lote salga lleno, así que no proceses más de un lote por pasada.' +
        (agentClaims && operation.sweep
          ? ' Si el lote lo reclamas tú, AVISA del lote lleno con SweepPass.claimed(reclamadas, lote) (application/support) justo después de reclamar; sin el aviso el tick hace una sola pasada.'
          : '')
      : `Por reloj (cron ${operation.schedule.cron}): la dispara ${where} en TODAS las réplicas a la vez. Lo que ` +
        'actúa sobre lo que encuentra tiene que RECLAMARLO (marcar la fila y quedarse con las que esta réplica se llevó), no solo leerlo.'
  ];
  notes.push(
    mode.withoutTransaction
      ? 'SIN TRANSACCIÓN ABARCADORA: el scheduler la despacha con dispatchWithoutTransaction, así que cada llamada al adaptador de ' +
          'repositorio confirma la SUYA. El orden es el de los commits: reclamar y confirmar, actuar fuera de toda transacción, ' +
          'confirmar el desenlace. Un fallo en una fila no puede revertir las demás.'
      : 'Corre en UNA transacción, la del caso de uso: no llama a nadie en medio de su trabajo, así que todo o nada.'
  );
  const repository = (claim) => `${claim.entity}Repository`;
  for (const claim of operation.claim ?? []) {
    notes.push(
      claim.stalled
        ? `EL RESCATE YA ESTÁ GENERADO: this.${decap(repository(claim))}.${claim.method}() devuelve los ${claim.entity} que llevan atascados en ` +
            `${claim.stalled.state} más que su plazo y que ESTA réplica se llevó, SIGUIENDO en ${claim.stalled.state} con ${claim.stalled.stampField} ` +
            `renovado. La transición a ${claim.to} la haces TÚ con el método del agregado (fija los campos que ${claim.to} exige) y la guardas. ` +
            'No escribas otro rescate, ni un finder por estado, ni una cota propia. ' +
            rescueNote(model)
        : `EL RECLAMO YA ESTÁ GENERADO: toma el lote con this.${decap(repository(claim))}.${claim.method}(), que devuelve SOLO los ${claim.entity} ` +
            `que ESTA réplica se llevó, ya en ${claim.to}${claim.stamps ? ` y con ${claim.stamps.field} estampado` : ''}. El tamaño del lote no se pasa: ` +
            `lo acota el adaptador con sweep.${claim.sweepKey}.batch-size. No escribas otro reclamo (ni un finder por estado ni un lock): ` +
            'un segundo mecanismo en paralelo no reclama nada. Actúa sobre cada fila y guárdala: un fallo en una no revierte las demás.'
    );
  }
  return notes;
}

/** Parte una nota larga en líneas de comentario legibles. */
function wrap(text, width = 100) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(line);
      line = `  ${word}`;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** ¿La operación deduplica con el registro de claves? (no con la clave natural, y con persistencia) */
function usesRegistry(model, operation) {
  return usesRequestIdempotency(model) && Boolean(operation.idempotency && operation.idempotency.guard !== 'natural-key');
}

/**
 * Las notas de la idempotencia de petición: el algoritmo que el agente escribe con las piezas que build
 * ya generó. Las mismas reglas que keel-spring (services.js), con los nombres de este proyecto: sin
 * ellas el camino de menor resistencia es escribir otro registro, o guardar la clave AL FINAL, que deja
 * a la perdedora de una carrera con el code de la primera restricción de negocio que encuentre.
 */
function idempotencyNotes(model, operation) {
  const idempotency = operation.idempotency;
  if (!idempotency) return [];
  if (idempotency.guard === 'natural-key') {
    return [
      `Idempotencia: keySource=payload-field, keyField=${idempotency.keyField}${idempotency.storedIn ? `, storedIn=${idempotency.storedIn}` : ''}. La guarda es la CLAVE NATURAL ` +
        `(${(idempotency.naturalKey ?? []).join(', ')}) del agregado, no un registro: build NO genera IdempotencyStore para ` +
        'esta operación y no debes escribir otro. Busca por la clave natural ANTES de insertar; si ya existe, devuelve ese mismo ' +
        'recurso sin re-ejecutar nada — una repetición devuelve la respuesta original, NO un error. La carrera la arbitra la ' +
        'constraint: no captures su violación para «arreglarla».' +
        (storedInNote(idempotency) ? ` ${storedInNote(idempotency)}` : '')
    ];
  }
  if (!usesRequestIdempotency(model)) return [];
  const ttl = idempotency.ttlSeconds ?? DEFAULT_IDEMPOTENCY_TTL_SECONDS;
  const reuse = `${FRAMEWORK_ERRORS.idempotencyReuse.http} ${idempotencyOutcomeCode(model, operation.name, FRAMEWORK_ERRORS.idempotencyReuse)}`;
  const race = `${FRAMEWORK_ERRORS.idempotencyRace.http} ${idempotencyOutcomeCode(model, operation.name, FRAMEWORK_ERRORS.idempotencyRace)}`;
  const source =
    idempotency.keySource === 'payload-hash'
      ? 'La clave es CommandSignature.of(command), que también es la firma: NO hay cabecera ni IdempotencyContext, y por tanto tampoco caso «sin clave» — siempre se deduplica.'
      : idempotency.keySource === 'payload-field'
        ? `La clave es el campo ${idempotency.keyField} del comando; la firma, CommandSignature.of(command). No hay cabecera.`
        : `La clave es IdempotencyContext.get() (application/support): null ${missingKeyNote(model, operation, (error) => `throw new ${error.exceptionClass}(...)`).replace(/^vacío /, '')}. La firma es CommandSignature.of(command).`;
  return [
    `Idempotencia: keySource=${idempotency.keySource}, ttlSeconds=${ttl}. El puerto IdempotencyStore (inyectado), su adaptador, ` +
      'la tabla idempotency_record y CommandSignature ya están generados: NO escribas otro registro, otra tabla ni otra firma, y ' +
      'no toques el mediator ni el controlador para esto. ' +
      source,
    'Algoritmo, dentro de la transacción del comando (ya abierta por el mediator): scope = command.idempotencyScope() (build lo ' +
      'compone desde el diseño); previa = await this.idempotencyStore.find(scope, clave). Si hay previa con la MISMA firma, ' +
      'reconstruye la respuesta desde previa.resourceId sin re-ejecutar nada (ni escrituras ni eventos). Si la firma difiere, ' +
      `lanza IdempotencyReuseException (${reuse}). Si no hay previa, RECLAMA PRIMERO: decide el id del recurso (Uuids.v7()), ` +
      `await this.idempotencyStore.save(scope, clave, firma, id, command.idempotencyTtlSeconds()) —la ventana la da el comando: no la escribas— y SOLO DESPUÉS ejecuta el negocio con ese id.`,
    'La CARRERA (dos peticiones con la misma clave a la vez) no la ve find: la arbitra la clave primaria del registro, y el ' +
      `adaptador la traduce a IdempotencyConflictException (${race}). NO la captures. ${IDEMPOTENCY_CLAIM_FIRST_REASON}`
  ];
}

/** La raíz que restaura o borra una operación del ciclo de vida (DSL 2.28), cuando su grupo no la nombra. */
function lifecycleRootOf(model, operation) {
  const name = operation.restores ?? deletedRootOf(model, operation)?.name;
  return name ? (model.entities ?? []).find((entity) => entity.name === name && entity.persisted && entity.isAggregateRoot) ?? null : null;
}

/**
 * Qué hace el handler del barrido con un fallo al guardar una fila rescatada (G69): la carrera tal como llega a
 * application (el error del diseño, o la ConflictException con el code canónico que traduce el save) y el puerto con que
 * se registra el resto. La regla es neutral: keel-core/gen/rescue-notes.js.
 */
/**
 * El conflicto de versión tal como llega a un handler despachado SIN transacción (el barrido y el rescate): el save abre
 * la suya y lo traduce al error del diseño (G85, control de la sonda stock-reservation). OptimisticLockConflict no llega
 * ahí, y además vive en infraestructura, que la aplicación no puede importar.
 */
function sweepConflict(model) {
  const { declared, code } = rescueConflict(model);
  return declared ? `una ${declared.exceptionClass}` : `una ConflictException con code === '${code}'`;
}

function rescueNote(model) {
  const { declared, code } = rescueConflict(model);
  return rescueFailureNote({
    code,
    conflict: declared ? `una ${declared.exceptionClass}` : `una ConflictException con code === '${code}'`,
    logWith: 'con ApplicationLog, el puerto de application/port/out/application-log.ts: añádelo a inject y al constructor'
  });
}
