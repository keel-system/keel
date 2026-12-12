// Capa application con patrón mediator (arquitectura del prototipo): por cada
// operación se genera su mensaje CQRS (record en application/commands o
// application/queries; los commands llevan la Bean Validation del diseño
// porque son el body HTTP) y su handler stub en application/usecases — aquí es
// donde el agente implementa la lógica. Los handlers dependen del PUERTO de
// dominio (domain/repository) y del mapper de aplicación, nunca del JPA.

import { FRAMEWORK_RESPONSES as FW_API } from '@keel-system/keel-core/gen/api-errors';
import { scopingExemptClause, scopingListTail } from '@keel-system/keel-core/gen/read-scope';
import { DEFAULT_IDEMPOTENCY_TTL_SECONDS } from '@keel-system/keel-core/gen/request-idempotency';
import { constraintErrors } from '@keel-system/keel-core/gen/constraint-errors';
import { fixedReplyToNote, PARTIAL_DELIVERY_CLAUSE } from '@keel-system/keel-core/gen/mail-message';
import { GUARD_RACE_LOST } from '@keel-system/keel-core/gen/race-notes';
import { clockedCreationNote } from '@keel-system/keel-core/gen/deadlines';
import { awaitingSinceNotes } from '@keel-system/keel-core/gen/awaiting-since';
import { IDEMPOTENCY_CLAIM_FIRST_REASON, sweepRaceLine } from '@keel-system/keel-core/gen/race-notes';
import { childPageNote, childPageOf } from '@keel-system/keel-core/gen/child-pages';
import { unsupportedContentTypeRaise } from './storage.js';
import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { adjustsInputScale } from '@keel-system/keel-core/gen/constraints';
import { textFilterNotes } from '@keel-system/keel-core/gen/text-filters';
import { finderNote } from '@keel-system/keel-core/gen/query-filters';
import { finderCall } from './finders.js';
import { listedIdsNote } from '@keel-system/keel-core/gen/ref-targets';
import { inverseCollectionsNote } from '@keel-system/keel-core/gen/inverse-collections';
import { uploadNotes } from '@keel-system/keel-core/gen/buckets';
import { declaredErrorFor, effectiveErrorCode, operationError } from '@keel-system/keel-core/gen/declared-errors';
import {
  idempotencyOutcomeCode,
  declaredUniquenessErrorFor,
  hasScheduledOperations,
  scheduleSeconds,
  scheduleDispatch,
  dispatchNote,
  carriesEntryGate,
  entryGateNote,
  ownershipNotes,
  usesEntryGate
} from '@keel-system/keel-core/gen';
import { javaFile, javaPath, subPackage, javadoc } from './render.js';
import { kebabCase } from '../lib/naming.js';
import { INTERFACES_PKG, ANNOTATIONS_PKG, MEDIATOR_PKG } from './mediator.js';
import { domainTypeImport } from './entities.js';
import { refTargetsOf } from './ref-resolvers.js';
import { usesCorrelation, correlationImport } from './correlation.js';
import { deadlineHandlerNote, lateTransitionNote } from '@keel-system/keel-core/gen/deadlines';
import { invariantHandlerNotes } from '@keel-system/keel-core/gen/entity-checks';
import { producedErrorNote, producedErrors } from '@keel-system/keel-core/gen/produced-errors';
import { deadlinesClass, scheduleTimerClass } from './timer.js';
import { manualTriggerNote, scheduledByTimer } from '@keel-system/keel-core/gen/timer-plan';
import { claimMechanism } from './claim.js';
import { cacheNote } from '@keel-system/keel-core/gen/cache-plan';
import { naturalKeyBatchFinder, naturalKeyFinder } from './repositories.js';
import { outboundBoundaryNote } from '@keel-system/keel-core/gen/outbound-boundary';
import { missingKeyNote } from '@keel-system/keel-core/gen/idempotency-key';
import { callOutcomeNote } from '@keel-system/keel-core/gen/call-outcome';
import { deletedRootOf, logicalDeletionNote, restoreNote } from '@keel-system/keel-core/gen/data-lifecycle';
import * as history from './history.js';
import { BATCH_ITEM_COMPONENT } from './batch.js';
import { batchNote } from '@keel-system/keel-core/gen/batch';
import { stubNote as conditionalUniquenessNote } from './conditional-uniqueness.js';
import { callerResolution } from './security.js';
import { followUpRejectionNote, refundReferenceNote, savedMethodNote } from '@keel-system/keel-core/gen/rejection-notes';
import { currencyNote, notFoundSweepNote, refundSweepNote, sweepIsolationNote, tracksRefundInFlight } from '@keel-system/keel-core/gen/payment-gateways';
import { CURRENCY_NOTE_NAMES } from './payments.js';
import { storedInNote } from '@keel-system/keel-core/gen/natural-key-guard';
import { rawJsonAnnotations } from './jackson.js';
import { readScopeNote, optionalIdentityNote } from '@keel-system/keel-core/gen/read-scope';
import { readScopeChild, readScopeComponent, readScopeHandlerCall } from './read-scope.js';
import { rescueConflict, rescueFailureNote } from '@keel-system/keel-core/gen/rescue-notes';
import { repositoryOf as neutralRepositoryOf } from '@keel-system/keel-core/gen/features';
import {
  carriesExpectedVersions,
  conditionalHandlerNote,
  expectedVersionsComponent,
  returnsVersioned,
  versionedImport,
  versionedType
} from './conditional-writes.js';

// Componentes del record mensaje: parámetros de ruta (en el orden del path) +
// campos del body + paginación (queries). Compartidos con el controller para
// construir/fusionar el mensaje.
export function messageComponents(model, operation) {
  const components = [];
  for (const param of operation.pathParams ?? []) components.push(param);
  for (const field of operation.bodyFields) {
    // Un lote (DSL 2.30): el mensaje lleva UN elemento del campo que se recorre, no la lista. Sin validación propia: el
    // elemento ya lo leyó y validó BatchRunner, y el mensaje no es el cuerpo de ninguna petición.
    if (operation.batch?.over === field.name) {
      components.push({ ...field, name: BATCH_ITEM_COMPONENT, javaType: field.elementJavaType, list: false, imports: [], validation: [], inputValidation: [], inputRules: [], inheritedPattern: null, batchItem: true });
      continue;
    }
    components.push(field);
  }
  if (operation.paginated) {
    if (model.layersPresent.persistence) {
      components.push({
        javaType: 'Pageable',
        name: 'pageable',
        imports: ['org.springframework.data.domain.Pageable'],
        validation: [],
        kind: 'base'
      });
    } else {
      components.push({ javaType: 'int', name: 'page', imports: [], validation: [], kind: 'base' });
      components.push({ javaType: 'int', name: 'size', imports: [], validation: [], kind: 'base' });
    }
  }
  // La puerta por la que llegó (keel-core/gen/entry-gates.js): un componente más del record, que Jackson no bindea
  // (@JsonIgnore) y que estampa quien lo construye, como la identidad del llamante.
  if (carriesEntryGate(model, operation)) {
    components.push({ javaType: 'EntryGate', name: 'entryGate', imports: [`${subPackage(model, INTERFACES_PKG)}.EntryGate`], validation: [], kind: 'base', entryGate: true });
  }
  // Las versiones que valen (api.concurrency, D5): como la puerta, no llegan del cuerpo; las estampa el controller
  // desde If-Match y llegan nulas desde otra puerta.
  if (carriesExpectedVersions(model, operation)) components.push(expectedVersionsComponent(model));
  // El alcance de una lectura acotada (DSL 2.27, D1): como la identidad, lo estampa el controller desde el token.
  if (operation.readScope) components.push(readScopeComponent(model));
  return components;
}

/**
 * El valor de la puerta en la construcción de un mensaje (`EntryGate.SUBSCRIPTION`), o null si el mensaje de esa
 * operación no la lleva. La usan el controller, el scheduler y la nota de la suscripción.
 */
export function entryGateValue(model, operationName, gate) {
  const operation = model.services.flatMap((service) => service.operations).find((candidate) => candidate.name === operationName);
  return operation && carriesEntryGate(model, operation) ? `EntryGate.${gate}` : null;
}

function entryGateFile(model) {
  const body = `/**
 * La puerta por la que entra una operación. Solo la lleva el mensaje de una operación que entra por HTTP y por alguna
 * otra: HTTP es la única que puede responder un error a quien llamó, y las reglas del diseño distinguen por ella.
 */
public enum EntryGate {
    HTTP,
    SUBSCRIPTION,
    DISPATCH,
    SCHEDULE
}`;
  return { path: javaPath(model, INTERFACES_PKG, 'EntryGate'), content: javaFile(subPackage(model, INTERFACES_PKG), [], body) };
}

// Tipo de retorno de la operación (compartido con controller y handler).
export function returnTypeOf(operation) {
  // La query de historial (DSL 2.29) devuelve la página de entradas de wire-contract.md, no un DTO del diseño.
  if (operation.historyOf) return history.HISTORY_RESPONSE;
  if (!operation.responseDto) return 'void';
  // PagedResponse<T> ya es la envoltura de la lista: envolver además en List<>
  // produciría PagedResponse<List<Dto>> y rompería a cualquier cliente.
  if (operation.paginated) return `PagedResponse<${operation.responseDto.name}>`;
  if (operation.returnsList) return `List<${operation.responseDto.name}>`;
  return operation.responseDto.name;
}

/**
 * El tipo que devuelve el HANDLER (y el que lleva el mensaje): el de la operación o, en la lectura que da el ETag y en
 * la escritura condicional que devuelve su raíz, `Versioned<T>` (D6 de PLAN-DSL-225-ESCRITURA-CONDICIONAL.md): el
 * compilador obliga al agente a dar la versión. El controller desenvuelve el valor y pone el ETag.
 */
export function handlerReturnTypeOf(model, operation) {
  return returnsVersioned(model, operation) ? versionedType(returnTypeOf(operation)) : returnTypeOf(operation);
}

// Imports que exige el tipo de retorno.
export function returnTypeImports(model, operation, imports) {
  if (returnsVersioned(model, operation)) imports.add(versionedImport(model));
  const dtoPkg = subPackage(model, 'application.dtos');
  if (operation.responseDto) imports.add(`${dtoPkg}.${operation.responseDto.name}`);
  if (operation.historyOf) imports.add(history.historyImport(model, 'HistoryEntry'));
  if (operation.paginated || operation.historyOf) imports.add(`${dtoPkg}.PagedResponse`);
  else if (operation.returnsList) imports.add('java.util.List');
}

// Si el diseño declara operaciones por reloj, el segundo de arranque de cada una y cómo se
// despacha (con la transacción del caso de uso o sin ella) son decisiones NEUTRALES: el servidor de
// keel-nest del mismo diseño dispara en el mismo segundo y despacha igual (keel-core/gen/scheduling.js).
// `hasScheduledOperations` lo consume application.js: sin @EnableScheduling, el <Servicio>Scheduler se
// genera con sus @Scheduled y no se dispara nunca.
export { hasScheduledOperations, scheduleSeconds };

export function generate(model) {
  const files = [];
  // Se calcula una vez para todo el modelo, no por servicio: dos agregados con barrido
  // son dos clases Scheduler distintas, pero corren en el mismo proceso y contra los
  // mismos proveedores. Repartir dentro de cada clase los dejaría coincidiendo entre sí.
  const seconds = scheduleSeconds(model);
  for (const service of model.services) {
    for (const operation of service.operations) {
      files.push(renderMessage(model, operation));
      files.push(renderHandler(model, service, operation));
    }
    const scheduled = service.operations.filter((operation) => operation.schedule);
    if (scheduled.length > 0) files.push(renderScheduler(model, service, scheduled, seconds));
  }
  if (usesEntryGate(model)) files.push(entryGateFile(model));
  return files;
}

// Interfaz de mensaje y de handler según el messageKind de la operación.
export function mediatorContracts(operation, returnType) {
  const contracts = {
    query: { message: `Query<${returnType}>`, messageBase: 'Query', handler: `QueryHandler<${operation.messageClass}, ${returnType}>`, handlerBase: 'QueryHandler' },
    returningCommand: { message: `ReturningCommand<${returnType}>`, messageBase: 'ReturningCommand', handler: `ReturningCommandHandler<${operation.messageClass}, ${returnType}>`, handlerBase: 'ReturningCommandHandler' },
    command: { message: 'Command', messageBase: 'Command', handler: `CommandHandler<${operation.messageClass}>`, handlerBase: 'CommandHandler' }
  };
  return contracts[operation.messageKind];
}

export function messagePackage(operation) {
  return operation.messageKind === 'query' ? 'application.queries' : 'application.commands';
}

/**
 * ¿La operación es una actualización parcial (PATCH)? En ese caso un campo
 * opcional del cuerpo tiene TRES estados que el contrato distingue: ausente
 * (conserva el valor actual), presente con null (vacía el campo) y presente con
 * valor. Un tipo plano colapsa los dos primeros, así que los campos opcionales
 * se declaran JsonNullable<T>.
 */
export function isPartialUpdate(operation) {
  return operation.route?.method === 'PATCH';
}

// Campos del cuerpo de un PATCH que van envueltos en JsonNullable<T>.
export function partialUpdateFields(operation) {
  if (!isPartialUpdate(operation)) return [];
  return operation.bodyFields.filter((field) => !field.required && !field.file);
}

// ¿Algún mensaje del servicio usa JsonNullable? Decide la dependencia gradle y
// el módulo Jackson + value extractor que la hacen funcionar.
export function usesPartialUpdate(model) {
  return model.services.some((service) =>
    service.operations.some((operation) => partialUpdateFields(operation).length > 0)
  );
}

export const JSON_NULLABLE_IMPORT = 'org.openapitools.jackson.nullable.JsonNullable';

/** ¿Este componente va envuelto en `JsonNullable<T>` por ser opcional de un PATCH? */
function isWrappedInJsonNullable(operation, component, fromPath) {
  if (!isPartialUpdate(operation) || fromPath.has(component.name)) return false;
  if (component.required || component.file) return false;
  return operation.bodyFields.some((field) => field.name === component.name);
}

/**
 * Tipo del componente y sus anotaciones, ya colocadas donde Bean Validation las
 * entiende.
 *
 * <p>La colocación es lo delicado, y equivocarla no da un aviso: da un 500. Sobre un
 * campo envuelto, `@Size(max = 200) JsonNullable<String>` deja la constraint sobre el
 * CONTENEDOR, y Hibernate Validator resuelve el validador por el tipo declarado —
 * antes de mirar el valor—, así que lanza `UnexpectedTypeException` (HV000030) en
 * **toda** petición que traiga el campo, sea válido o no. El endpoint entero nace
 * roto, y de una forma que ninguna comparación de cadenas ve: el texto contiene la
 * anotación y contiene el tipo.
 *
 * <p>Lo correcto es dentro del genérico —`JsonNullable<@Size(max = 200) String>`—,
 * que es además lo que dice el contrato: la restricción es del VALOR, no de que el
 * campo venga o deje de venir. El `JsonNullableValueExtractor` que genera `web.js`
 * es lo que hace que Bean Validation sepa desenvolverlo.
 */
/**
 * El `regexp` del `@Pattern` que el campo hereda de su value type ESCALAR, o `null`. Desde la corrida
 * notification-mailer-mongo se valida también en la entrada; este dato decide la nota que dice que el
 * dominio lo repite (con `<Tipo>Format`) para lo que no entra por la API.
 */
function inheritedPatternOf(component) {
  // El contenedor de una colección no hereda el formato del elemento: sus
  // anotaciones son de cardinalidad, y la nota iría al campo equivocado.
  if (component.list) return null;
  return component.inheritedPattern ?? null;
}

function renderComponentType(operation, component, fromPath, imports, annotations) {
  const prefix = annotations.length > 0 ? `${annotations.join(' ')} ` : '';
  const javaType = elementAnnotatedType(component, fromPath, imports);
  if (!isWrappedInJsonNullable(operation, component, fromPath)) {
    return `${prefix}${javaType}`;
  }
  imports.add(JSON_NULLABLE_IMPORT);
  return `JsonNullable<${prefix}${javaType}>`;
}

// Las cotas de CADA ELEMENTO de una colección de entrada van dentro del tipo
// (`List<@Size(max = 40) String>`): las anotaciones del componente son del contenedor y solo
// dicen cuántos. Sin esto, una etiqueta de 41 caracteres entraba por la API (corrida
// asset-vault de keel-nest, VAL-UPL-5; keel-spring tenía el mismo hueco). Lo usa también el
// controller para los @RequestParam: el record del comando no lo valida nadie en el camino
// HTTP (corrida asset-vault de keel-spring).
export function elementAnnotatedType(component, fromPath, imports) {
  const rules = component.elementInputValidation ?? [];
  if (!component.list || rules.length === 0 || fromPath.has(component.name) || component.resolvedIdentity) return component.javaType;
  const match = /^List<(.+)>$/.exec(component.javaType);
  if (!match) return component.javaType;
  for (const annotation of rules) imports.add(`jakarta.validation.constraints.${annotation.slice(1).split('(')[0]}`);
  return `List<${rules.join(' ')} ${match[1]}>`;
}

// Record del mensaje. Lleva la Bean Validation de las constraints del diseño, sea
// command o query: una query también puede ser el body HTTP (una consulta en lote
// viaja en POST y se bindea con @Valid @RequestBody), y cuando se bindea por
// @RequestParam las anotaciones no llegan a evaluarse pero documentan el contrato
// —la validación efectiva de ese caso la ponen los @RequestParam del controller.
function renderMessage(model, operation) {
  const imports = new Set();
  const components = messageComponents(model, operation);
  const returnType = handlerReturnTypeOf(model, operation);
  returnTypeImports(model, operation, imports);
  const contracts = mediatorContracts(operation, returnType);
  imports.add(`${subPackage(model, INTERFACES_PKG)}.${contracts.messageBase}`);
  // Los componentes que vienen de la ruta NUNCA se validan aquí: el cliente no
  // los manda en el cuerpo (van en el path) y el controller los sobrescribe al
  // reconstruir el record. Un @NotNull sobre ellos rechaza con 422 toda petición
  // correcta, sin importar el contenido enviado.
  const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));

  const rendered = components.map((component) => {
    for (const name of component.imports) imports.add(name);
    if (component.entryGate) {
      // No llega del cuerpo: sin @JsonIgnore un cliente podría decir por qué puerta entra.
      imports.add('com.fasterxml.jackson.annotation.JsonIgnore');
      return `        // La puerta por la que llegó este mensaje (keel-core/gen/entry-gates.js): la estampa quien lo construye,
        // el controller con HTTP. No se acepta del cuerpo.
        @JsonIgnore EntryGate entryGate`;
    }
    if (component.readScope) {
      imports.add('com.fasterxml.jackson.annotation.JsonIgnore');
      return `        // Qué filas ve quien lee (lectura acotada, DSL 2.27): lo estampa el controller generado desde el token. No se
        // acepta del cuerpo ni de la query. Pásalo tal cual al puerto: el adaptador filtra con él.
        @JsonIgnore ReadScope readScope`;
    }
    if (component.expectedVersions) {
      imports.add('com.fasterxml.jackson.annotation.JsonIgnore');
      return `        // Las versiones que valen, del If-Match de la petición (api.concurrency). Las estampa el controller
        // generado; null —sin cabecera, '*' u otra puerta— no compara. Pásala tal cual a loadExpecting.
        @JsonIgnore List<Long> expectedVersions`;
    }
    const typeImport = domainTypeImport(model, component);
    if (typeImport) imports.add(typeImport);

    const annotations = [];
    const notes = [];
    // La identidad del llamante no se valida como si viniera del cuerpo, porque NO viene: con
    // `@JsonIgnore` Jackson no la bindea, así que llega nula y un `@NotBlank` la rechazaría con un
    // 400 ANTES de que el controller pueda estamparla — toda petición legítima, incluida la del
    // camino feliz. El valor lo pone el servidor desde la credencial, y su presencia la garantiza
    // la cadena de seguridad: sin token no se llega hasta aquí.
    if (!fromPath.has(component.name) && !component.resolvedIdentity) {
      // Entrada: presencia, tamaño, rango y TAMBIÉN el formato heredado del value type
      // (keel-core/gen/constraints.js): un valor mal formado es un 400 antes que cualquier
      // error de negocio, igual que en keel-nest.
      // El null de un PATCH sobre un campo que el dominio exige no vacía nada: es un 400
      // (keel-core/gen/model.js, derivePatchNotNull). Va DENTRO del JsonNullable, así que el
      // extractor solo lo evalúa cuando el campo viene: ausente sigue siendo «no tocar».
      const presence = component.patchNotNull ? ['@NotNull'] : [];
      for (const annotation of [...presence, ...(component.inputValidation ?? component.validation ?? [])]) {
        imports.add(`jakarta.validation.constraints.${annotation.slice(1).split('(')[0]}`);
        annotations.push(annotation);
      }
      // Y se dice que el dominio lo repite: lo que no entra por la API (un evento, una
      // operación interna) no pasa por aquí, y para eso está la guarda del dominio.
      const dropped = inheritedPatternOf(component);
      if (dropped) {
        // A dónde mandar al agente depende de la forma del tipo, y decirlo mal es peor
        // que no decirlo: un tipo ESCALAR (`ApplicationCode: {type: string, pattern: …}`)
        // se aplana a String y NO tiene clase propia, así que mandarlo al "constructor del
        // value object" es mandarlo a un archivo que no existe — y una instrucción que no
        // se puede seguir no se sigue: el formato acaba sin comprobarse en ningún sitio.
        notes.push(
          `// El @Pattern del value type ${component.typeName ?? 'del campo'} (${dropped}) se valida YA aquí: mal formado es`,
          '// un 400 antes que cualquier precondición. No lo valides otra vez al principio del handler.'
        );
        if (component.kind !== 'composite') {
          notes.push(
            `// El dominio lo repite con ${component.typeName}Format.validate(...) en el factory o el método de`,
            '// negocio de la entidad que recibe el valor: cubre lo que no entra por la API (un evento, una',
            '// operación interna), y lo exige el gate check-domain-guards.sh.'
          );
        }
      }
      if (component.kind === 'composite' && !component.batchItem) {
        imports.add('jakarta.validation.Valid');
        annotations.push('@Valid');
      }
    }
    // La identidad del llamante la estampa el servidor: no se acepta del cuerpo ni se anuncia en
    // el contrato de entrada. Sin `@JsonIgnore` el campo seguiría siendo bindeable y saldría en el
    // OpenAPI como si el integrador pudiera elegirlo — que es justo lo contrario de lo que el
    // diseño declara al resolverlo por credencial.
    if (component.resolvedIdentity) {
      imports.add('com.fasterxml.jackson.annotation.JsonIgnore');
      annotations.push('@JsonIgnore');
      notes.push(
        '// La resuelve el servidor desde la credencial (security.authentication.callerIdentity):',
        '// no llega del cuerpo, la estampa el controller. Por el canal de eventos la estampa el listener.'
      );
      // Y CON QUÉ se resuelve al agregado, cuando el diseño dice que no es 1:1.
      //
      // Sin esta nota, el valor que llega es un client_id y el único método del puerto es el de la
      // clave natural: el camino de menor resistencia es buscar por ahí, y toda credencial que no
      // coincida con la clave no encuentra nada — un 403 en el camino feliz, en la puerta de
      // entrada del servicio. Ocurrió: nueve escenarios y cinco clases enteras.
      const resolvedBy = model.security?.callerIdentity?.resolvedBy;
      const resolution = callerResolution(model);
      if (resolution) {
        // Resuelto ya en la puerta: las dos (controller y listener) pasan la clave natural, así que
        // el handler no vuelve a mirar credenciales. Lo único que decide es qué hacer con el null.
        notes.push(
          `// Llega YA resuelta a la clave natural de ${resolution.entity} (${resolution.keyField}): por HTTP la`,
          `// resuelve CallerIdentity con ${resolution.port}.${resolution.finder}(...), y por eventos el listener`,
          '// con el mismo finder. null = la credencial no pertenece a ningún ' + resolution.entity + ': es la',
          '// precondición de la operación y responde con el error que el diseño declare para ella.'
        );
      } else if (resolvedBy) {
        const finder = `findBy${resolvedBy.field.charAt(0).toUpperCase()}${resolvedBy.field.slice(1)}Containing`;
        notes.push(
          `// OJO: el valor es un client_id, NO la clave natural de ${resolvedBy.entity}. El diseño declara`,
          `// que un mismo recurso tiene varias credenciales (resolvedBy: ${resolvedBy.entity}.${resolvedBy.field}),`,
          `// así que se resuelve con ${resolvedBy.entity}Repository.${finder}(...) — que build ya generó.`,
          '// Buscar por la clave natural resuelve solo la credencial que coincide con ella y deja a las'
            + ' demás sin recurso.'
        );
      }
    }
    const noteBlock = notes.length > 0 ? notes.map((line) => `        ${line}\n`).join('') : '';
    // Un `json` del cuerpo llega embebido como objeto (jackson.js). Fuera del JsonNullable de un
    // PATCH, porque no es una anotación de tipo: dentro, se aplicaría al contenedor.
    const rawJson = isWrappedInJsonNullable(operation, component, fromPath) ? '' : rawJsonAnnotations(model, component, imports);
    return `${noteBlock}        ${rawJson}${renderComponentType(operation, component, fromPath, imports, annotations)} ${component.name}`;
  });

  const componentBlock = rendered.length > 0 ? `\n${rendered.join(',\n')}\n` : '';
  const body = `${javadoc(operation.description, '')}public record ${operation.messageClass}(${componentBlock}) implements ${contracts.message} {${compactConstructor(operation, components, fromPath, imports)}${idempotencyScopeMethod(operation)}
}`;

  return {
    path: javaPath(model, messagePackage(operation), operation.messageClass),
    content: javaFile(subPackage(model, messagePackage(operation)), [...imports], body)
  };
}

/**
 * El ÁMBITO de la clave de idempotencia, ya compuesto (DSL 2.17, `idempotency.partitionBy`).
 *
 * La clave del almacén es (ámbito, clave). Hasta aquí el ámbito era el nombre de la operación y lo
 * escribía el agente a partir de una nota, así que una clave elegida por el cliente era GLOBAL entre
 * llamantes: dos sistemas con la misma Idempotency-Key se veían, y el segundo recibía el 409 de
 * reutilización —la firma incluye la identidad que estampa el servidor— o, con la misma firma, la
 * respuesta del primero (hallazgo 9 de R9). Generarlo aquí hace que el ámbito lo decida el diseño
 * y no la lectura de una nota; sin `partitionBy` devuelve el nombre de la operación, que es
 * exactamente lo de antes.
 */
function idempotencyScopeMethod(operation) {
  const idempotency = operation.idempotency;
  if (!idempotency || idempotency.guard === 'natural-key') return '';
  const partition = idempotency.partitionBy ?? [];
  const value = [`"${operation.name}"`, ...partition.map((field) => `String.valueOf(${field})`)].join(' + ":" + ');
  const what = partition.length > 0
    ? `la operación y ${partition.map((field) => `{@code ${field}}`).join(', ')} (idempotency.partitionBy): dos llamantes con la misma clave no se ven`
    : 'la operación: sin idempotency.partitionBy la clave es GLOBAL entre llamantes, y eso lo decidió el diseño';
  return `

    /**
     * Ámbito de la clave de idempotencia: ${what}.
     * Es el primer argumento de IdempotencyStore.find/save; no lo compongas a mano.
     */
    public String idempotencyScope() {
        return ${value};
    }

    /** La ventana de la clave (idempotency.ttlSeconds, o el default del mecanismo): el último argumento de save. */
    public long idempotencyTtlSeconds() {
        return ${idempotency.ttlSeconds ?? DEFAULT_IDEMPOTENCY_TTL_SECONDS};
    }`;
}

// Handler de la operación: stub con las notas del diseño; lo implementa el
// agente. Inyecta el puerto de dominio del agregado y el mapper si aplican.
/** ¿El diseño le atribuye a esta operación la salida por correo? (`mail.sentBy`) */
function sendsMail(model, operation) {
  return (model.mail?.sentBy ?? []).includes(operation.name);
}

function renderHandler(model, service, operation) {
  // Sin imports de Spring: @ApplicationComponent es propia y la transacción la
  // abre el UseCaseMediator (Query→readOnly, Command→escritura).
  const imports = new Set([`${subPackage(model, ANNOTATIONS_PKG)}.ApplicationComponent`]);
  const returnType = handlerReturnTypeOf(model, operation);
  returnTypeImports(model, operation, imports);
  const contracts = mediatorContracts(operation, returnType);
  imports.add(`${subPackage(model, INTERFACES_PKG)}.${contracts.handlerBase}`);
  imports.add(`${subPackage(model, messagePackage(operation))}.${operation.messageClass}`);

  const dependencies = [];
  const targetEntity = model.entities.find((entity) => entity.name === service.entity);
  // La raíz que restaura o borra una operación del ciclo de vida (DSL 2.28) cuenta como la suya aunque su payload no la
  // nombre (`restoreMyCard`): sin el puerto inyectado, la nota diría a qué llamar sin poder hacerlo.
  const lifecycleRoot = operation.restores ?? deletedRootOf(model, operation)?.name;
  // Y la raíz de la entidad que mueven sus `transitions`: una operación que solo transiciona una HIJA (la `by` de un plazo
  // sobre una hija, G46: `expireCode` con `void` de salida) se agrupa por su nombre y se quedaba sin puerto con el que
  // cargar el agregado.
  const transitionRoot = model.entities.find((entity) => entity.name === operation.transitions?.[0]?.entity)?.rootEntity;
  const candidates = [targetEntity?.rootEntity ?? service.entity ?? lifecycleRoot, transitionRoot];
  // Y si ninguno da raíz, la regla neutral (`repositoryOf`, keel-core/gen/features.js): una operación sin señal de entidad
  // (`noteStockCount` anota un recuento sobre una reserva) recibe el repositorio del ÚNICO agregado persistido. Los otros
  // tres generadores ya la usaban; aquí el handler salía sin repositorio y el agente lo añadía a mano (G71, corrida
  // stock-reservation-events del 2026-12-09).
  const repositoryEntity =
    candidates
      .map((name) => model.entities.find((entity) => entity.name === name && entity.persisted && entity.isAggregateRoot))
      .find(Boolean) ?? neutralRepositoryOf(model, operation);
  if (repositoryEntity) {
    const port = `${repositoryEntity.name}Repository`;
    imports.add(`${subPackage(model, 'domain.repository')}.${port}`);
    dependencies.push({ type: port, name: port[0].toLowerCase() + port.slice(1) });
  }
  if (operation.responseDto?.entity && model.entities.some((e) => e.name === operation.responseDto.entity)) {
    const mapper = `${operation.responseDto.entity}ApplicationMapper`;
    imports.add(`${subPackage(model, 'application.mappers')}.${mapper}`);
    dependencies.push({ type: mapper, name: mapper[0].toLowerCase() + mapper.slice(1) });
  }
  // Referencias embebidas (`embed`): el mapper las exige por parámetro y el
  // agregado solo guarda el id ajeno, así que sin el resolver el handler ni
  // siquiera compila. Se inyecta el resolver —nunca el repositorio de la otra
  // raíz— porque es lo que resuelve por lote (conventions/read-composition.md).
  const embedded = refTargetsOf(model, operation);
  for (const { entity } of embedded) {
    const resolver = `${entity.name}RefResolver`;
    imports.add(`${subPackage(model, 'application.support')}.${resolver}`);
    dependencies.push({ type: resolver, name: resolver[0].toLowerCase() + resolver.slice(1) });
  }
  // El handler NO publica eventos: los emite el agregado con raise(...) y el
  // adaptador de repositorio los drena al persistir (conventions/domain-modeling.md).

  // Dependencias con otros servidores. Mismo criterio que el RefResolver: lo que
  // el handler necesita para cumplir lo que el diseño le atribuyó se inyecta, o
  // el camino de menor resistencia es no llamarlo. `usedBy` y `triggeredBy` son
  // el único enlace del DSL entre el caso de uso y el trabajo que delega.
  const injected = new Set(dependencies.map((dep) => dep.type));
  const inject = (type, pkg) => {
    if (injected.has(type)) return;
    injected.add(type);
    imports.add(`${subPackage(model, pkg)}.${type}`);
    dependencies.push({ type, name: type[0].toLowerCase() + type.slice(1) });
  };
  for (const { need } of operation.dependencyNeeds ?? []) {
    // on-demand: se pide al proveedor en el momento, por el puerto del cliente.
    if (need.strategy === 'on-demand' && need.fetch) inject(need.fetch.clientClass, 'domain.clients');
    // replicada: se lee por el Reader, que es quien aplica onMiss. Nunca el
    // repositorio de la réplica: saltárselo se salta la política declarada.
    if (need.strategy === 'replicated' && need.replica) inject(need.replica.readerClass, 'application.projection');
  }
  for (const { activation } of operation.dependencyActivations ?? []) {
    // Solo el canal síncrono inyecta: `via.publishes` lo emite el agregado.
    if (activation.http) inject(activation.http.clientClass, 'domain.clients');
  }
  // El registro de idempotencia, por el mismo criterio que lo anterior: el diseño
  // le atribuyó a esta operación la garantía de no ejecutarse dos veces, y sin el
  // puerto delante el camino de menor resistencia es no usarlo — o escribir otro.
  // Con la guarda en la clave natural NO se inyecta: build no genera el puerto, y pedirlo aquí
  // dejaría el handler sin compilar. La garantía la da la constraint del agregado.
  if (operation.idempotency && operation.idempotency.guard !== 'natural-key' && model.layersPresent.persistence) {
    inject('IdempotencyStore', 'domain.idempotency');
  }
  // La salida por correo, por el mismo criterio: `mail.sentBy` es el único enlace
  // del DSL entre un caso de uso y el correo, así que la operación que lo declara
  // recibe el puerto delante. Sin inyectarlo, el camino de menor resistencia es no
  // mandar el correo — y no lo detecta nada: la operación compila, responde y pasa
  // sus escenarios salvo el que mire el buzón.
  if (sendsMail(model, operation)) {
    inject('MailSender', 'application.port.out');
    if (model.mail?.templating) inject('TemplateRenderer', 'application.port.out');
  }
  // El despacho de otro caso de uso (use-cases.dispatches, 2.21), por el mismo criterio: el diseño
  // dice que esta operación ejecuta otra, así que recibe el puerto delante y la nota de cómo.
  if ((operation.dispatches ?? []).length > 0) inject('CommandDispatcher', 'application.port.out');
  // Los plazos de negocio (DSL 2.26): quien saca la entidad de un estado con plazo hacia otro destino le da al dominio la
  // hora del reloj inyectable y la duración vigente de los plazos, con los que el método de transición hace el rechazo
  // tardío. Sin inyectarlos, el camino de menor resistencia es Instant.now(), que no deja probar el segundo exacto.
  if (lateTransitionNote(model, operation)) {
    if (!injected.has('Clock')) {
      injected.add('Clock');
      imports.add('java.time.Clock');
      dependencies.push({ type: 'Clock', name: 'clock' });
    }
    inject(deadlinesClass(model), 'domain.deadline');
  }
  // G89: la operación que hace nacer una entidad cuyo campo es el inicio de un plazo recibe el reloj (solo el reloj).
  if (clockedCreationNote(model, operation) && !injected.has('Clock')) {
    injected.add('Clock');
    imports.add('java.time.Clock');
    dependencies.push({ type: 'Clock', name: 'clock' });
  }
  // La caché de lectura, por el mismo criterio: el diseño la atribuye a esta operación, así que recibe el
  // puerto delante. Sin él, el camino de menor resistencia era escribir otro con otro nombre (las dos
  // corridas de keel-spring: GetAssetCache y ResponseCache).
  if (operation.cache) inject('OperationCache', 'application.port.out');
  // La subida, por el mismo criterio: la operación con un campo `file` comprueba la política de su bucket y sube
  // el binario. Los dos agentes de catalog inyectaron los dos puertos a mano (2026-10-11).
  if (uploadNotes(model, operation, { sizeCode: '' }).length > 0) {
    inject('StoragePolicies', 'domain.storage');
    inject('FileStorage', 'domain.storage');
  }

  let fields = '';
  let constructor = '';
  if (dependencies.length > 0) {
    fields = '\n' + dependencies.map((dep) => `    private final ${dep.type} ${dep.name};`).join('\n') + '\n';
    const params = dependencies.map((dep) => `${dep.type} ${dep.name}`).join(', ');
    const assigns = dependencies.map((dep) => `        this.${dep.name} = ${dep.name};`).join('\n');
    constructor = `\n    public ${operation.handlerClass}(${params}) {\n${assigns}\n    }\n`;
  }

  const annotations = ['    @Override'];
  imports.add(`${subPackage(model, ANNOTATIONS_PKG)}.LogExceptions`);
  annotations.push('    @LogExceptions');

  const notes = [];
  if (sendsMail(model, operation)) {
    const guard = operation.guardClaim;
    notes.push(
      `Correo: esta operación lo manda (mail.sentBy). Compón el MailMessage y llama a mailSender.send(...). ` +
        `Un correo que sale NO lo deshace ningún rollback, así que la guarda tiene que estar CONFIRMADA ` +
        `antes del envío — no basta con que haya ocurrido: ` +
        (guard
          ? // El reclamo existe: lo afirmable es exacto, y decirlo evita el camino de menor
            // resistencia, que es hacer la transición en memoria y confiar en el save() final.
            `empieza por ${guard.method}(...) del puerto ${guard.entity}Repository, que pasa el agregado a ` +
            `${guard.to} en su PROPIA transacción y devuelve vacío si otra ejecución llegó antes ` +
            `(${GUARD_RACE_LOST}). ` +
            `Hacer esa transición solo en memoria la deja sin existir para nadie hasta el commit final, que ` +
            `llega DESPUÉS del envío: si el proceso cae en medio, la transacción revierte, el agregado vuelve a ` +
            `${guard.from.join(' o ')} y el ciclo siguiente manda un SEGUNDO correo a una persona real. Y que esta operación NO corra en una ` +
            `transacción abierta que ya haya leído la fila (dispatchWithoutTransaction): el reclamo sube la versión, y ` +
            `el save final con la entidad vieja del contexto sería un conflicto con el correo ya enviado`
          : `${operation.idempotency ? 'la clave de idempotencia' : 'la transición declarada'} tiene que estar ` +
            `persistida y confirmada antes de llamar a mailSender.send(...), no solo aplicada en memoria`) +
        `. Una MailDeliveryException con partial() ${PARTIAL_DELIVERY_CLAUSE}` +
        `. El adaptador y el renderizador ya están escritos: no los toques — ver la skill keel-spring-mail`
    );
    const fixedReplyTo = fixedReplyToNote(model.mail);
    if (fixedReplyTo) notes.push(fixedReplyTo);
  }
  const dispatch = dispatchNote(model, operation, { call: 'commandDispatcher.{variant}(new {message}(...))' });
  if (dispatch) notes.push(dispatch);
  const gate = entryGateNote(model, operation, { read: 'command.entryGate()', value: (entry) => `EntryGate.${entry}` });
  if (gate) notes.push(gate);
  // Los plazos (DSL 2.26): la nota de la operación que caduca y la de las que salen del estado. Neutrales, las mismas en los cuatro.
  const expiring = deadlineHandlerNote(model, operation);
  if (expiring) notes.push(expiring);
  const creation = clockedCreationNote(model, operation, { clock: 'clock.instant()' });
  if (creation) notes.push(creation);
  const late = lateTransitionNote(model, operation);
  if (late) notes.push(`${late} En Java: clock.instant() y ${decap(deadlinesClass(model))}.`);
  // La guarda del agregado y sus derivados (DSL 2.31): neutrales, las mismas en los cuatro.
  for (const note of invariantHandlerNotes(model, operation)) notes.push(note);
  // G82: la operación que encarga estampa la marca de espera de su reconciliación.
  notes.push(...awaitingSinceNotes(operation));
  // La escritura condicional (api.concurrency): cargar con loadExpecting y devolver la versión persistida.
  const conditional = conditionalHandlerNote(
    model,
    operation,
    operation.messageKind === 'query' ? 'query' : 'command',
    repositoryEntity ? decap(`${repositoryEntity.name}Repository`) : 'repository'
  );
  if (conditional) notes.push(conditional);
  const cacheParam = operation.messageKind === 'query' ? 'query' : 'command';
  const cached = cacheNote(model, operation, {
    call: `operationCache.getOrLoad(CachedOperations.{cache}, CachedOperations.${operation.name}Key(${cacheParam}), () -> ...)`
  });
  if (cached) notes.push(cached);
  // La búsqueda con finder (DSL 2.22) ya aplica sus filtros, plegado y patrón incluidos: su nota sustituye a las de texto.
  const finder = finderNote(operation, { call: operation.finder ? finderCall(operation.finder) : '' });
  if (finder) notes.push(finder);
  if (!operation.finder) for (const note of textFilterNotes(model, operation)) notes.push(note);
  const repositoryOf = `${operation.responseDto?.entity ?? ''}Repository`;
  const listed = listedIdsNote(model, operation, { call: `${repositoryOf[0].toLowerCase()}${repositoryOf.slice(1)}.findAllById(query.{ids}())` });
  if (listed) notes.push(listed);
  const inverse = inverseCollectionsNote(operation, { port: (name) => `${name[0].toLowerCase()}${name.slice(1)}Repository`, id: '<id del agregado>' });
  if (inverse) notes.push(inverse);
  // El ciclo de vida del dato (DSL 2.28): el borrado que marca y la restauración. Notas neutrales, las mismas en los cuatro.
  const deleted = deletedRootOf(model, operation);
  const deletion = logicalDeletionNote(model, operation, { deleteCall: `${decap(`${deleted?.name ?? 'Raiz'}Repository`)}.deleteById(...)` });
  if (deletion) notes.push(deletion);
  if (operation.restores) {
    const port = decap(`${operation.restores}Repository`);
    const restored = model.entities.find((candidate) => candidate.name === operation.restores);
    const keyFinder = restored ? naturalKeyFinder(model, restored) : null;
    const byKey = keyFinder ? `${port}.${keyFinder.name.replace(/^findBy/, 'findDeletedBy')}(...)` : `<el id de la borrada>`;
    const restore = restoreNote(model, operation, { findCall: byKey, restoreCall: `${port}.restore(<su id>)`, absent: 'Optional vacío' });
    if (restore) notes.push(restore);
  }
  // El lote (DSL 2.30): la nota neutral. El handler procesa UN elemento; el bucle es de BatchRunner.
  if (operation.batch) notes.push(...batchNote(operation.batch));
  // El historial (DSL 2.29): la nota neutral, con la llamada al puerto de la raíz.
  if (operation.historyOf) {
    const historyRead = history.handlerNote(model, operation);
    if (historyRead) notes.push(historyRead);
  }
  const content =unsupportedContentTypeRaise(model);
  const sizeCode = effectiveErrorCode(model, FRAMEWORK_ERRORS.fileTooLarge);
  const sizeDeclared = declaredErrorFor(model, FRAMEWORK_ERRORS.fileTooLarge);
  const sizeError = sizeDeclared ? `new ${sizeDeclared.exceptionClass}(...)` : `new PayloadTooLargeException(${JSON.stringify(FW_API.fileTooLarge.message)}, ${JSON.stringify(sizeCode)}, 413, null)`;
  for (const note of uploadNotes(model, operation, { sizeCode, sizeError, contentCode: content?.code, contentError: content?.raise })) notes.push(note);
  for (const text of operation.preconditions) notes.push(`Precondición: ${text}`);
  for (const text of operation.rules) notes.push(`Regla (en orden): ${text}`);
  // Lo que hace el handler cuando la pasarela contesta que NO (DSL 2.20): nota neutral, la misma en los dos generadores.
  const rejection = followUpRejectionNote(model.payments, operation.name);
  if (rejection) notes.push(rejection);
  const refundReference = refundReferenceNote(model.payments, operation.name);
  if (refundReference) notes.push(refundReference);
  const saving = savedMethodNote(model.payments, operation.name, {
    saved: 'SavedPaymentMethod',
    rejected: 'PaymentMethodRejectedException',
    authentication: 'PaymentMethodAuthenticationRequiredException',
    unavailable: 'PaymentGatewayUnavailableException'
  });
  if (saving) notes.push(saving);
  // La moneda y el importe (G5 de la evaluación de las corridas payment): la tabla del dominio, la misma en los cuatro.
  const currency = currencyNote(model.payments, operation.name, CURRENCY_NOTE_NAMES);
  if (currency) notes.push(currency);
  // El barrido de pagos (G11 de la corrida payment de prueba-gelsa): el reclamo lo genera build en el puerto del registro.
  if (model.payments?.reconciliation?.sweep === operation.name) {
    const record = model.payments.record.entity;
    notes.push(
      `BARRIDO DE PAGOS: los candidatos ya RECLAMADOS los da ${record.charAt(0).toLowerCase()}${record.slice(1)}Repository.claimForPaymentSweep(paymentReconciliation.staleBefore(Instant.now()), paymentReconciliation.batchSize()), ` +
        'que build generó (renueva awaitingSince con una escritura condicional en su propia transacción y la confirma antes de volver). ' +
        'Inyecta PaymentReconciliation (application.payment) y llama a paymentReconciliation.consult(reference, gatewayPaymentId) con cada uno, ' +
        'fuera de toda transacción, y aplica lo que devuelva según las reglas. No escribas otro reclamo: un @Modifying en el adaptador hereda su ' +
        '@Transactional(readOnly = true) y el motor lo rechaza.'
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
        conflict: 'ObjectOptimisticLockingFailureException, o el error del diseño en que lo traduce el save',
        domain: 'DomainException',
        aggregate: 'una excepción con los demás fallos añadidos con addSuppressed'
      })
    );
  }
  const produced = producedErrors(model, operation);
  for (const code of operation.errors) {
    const error = operationError(model, operation.name, code);
    // G75 y G79: el error que produce build (la guarda del save, restore() del adaptador o una constraint única) no
    // es del handler: la nota no manda lanzarlo.
    const producer = produced.get(String(code).toUpperCase());
    if (producer) {
      notes.push(producedErrorNote({ code, http: error?.http ?? 409, produced: producer }));
      continue;
    }
    notes.push(`Error: lanzar ${error?.exceptionClass ?? code} (${code}, HTTP ${error?.http ?? 400})${error?.when ? ` cuando: ${error.when}` : ''}`);
  }
  // El alcance por recurso: el puerto y su adaptador JWT ya los generó build. Lo que queda es
  // USARLO, en el punto que dicen las reglas, y los finders acotados de los listados.
  // La propiedad (DSL 2.23): nota neutral, la misma en los tres generadores.
  const ownerParam = operation.messageKind === 'query' ? 'query' : 'command';
  // Los exentos se comprueban con CallerRoles (application.support), que build genera junto al adaptador JWT.
  const ownership = ownershipNotes(model, operation, { read: (field) => `${ownerParam}.${field}()`, hasRole: (role) => `callerRoles.has("${role}")` });
  for (const note of ownership) notes.push(note);
  if (ownership.some((note) => note.includes('callerRoles.has'))) notes.push('Inyecta CallerRoles (application.support) en este handler: es como se sabe el rol del llamante sin importar Spring Security.');
  // La lectura acotada (DSL 2.27): el adaptador ya filtra; la nota neutral dice qué pasar y que no se filtre a mano.
  const scopedRead = readScopeNote(operation.readScope, {
    scope: `${ownerParam}.readScope()`,
    call: readScopeHandlerCall(model, operation, operation.finder ? finderCall(operation.finder) : ''),
    child: readScopeChild(model, operation)
  });
  if (scopedRead) notes.push(scopedRead);
  // La identidad opcional (DSL 2.27, R3c): null es «anónimo», el token roto ya fue un 401 en el borde.
  const identityField = model.security?.callerIdentity?.field;
  if (operation.optionalAuth && identityField && messageComponents(model, operation).some((component) => component.resolvedIdentity)) {
    notes.push(optionalIdentityNote(`${ownerParam}.${identityField}()`));
  }
  const scoping = model.security?.scoping;
  if (scoping && operation.errors.includes(scoping.error) && !operation.readScope) {
    notes.push(
      `Alcance (security.authentication.scoping): inyecta CallerScope (application.support), que build ya ` +
        `generó con su adaptador JWT, y comprueba callerScope.covers(<${scoping.over} del recurso>) donde lo ` +
        `digan las reglas; fuera del alcance, ${scoping.error}. ${scopingExemptClause(scoping)}` +
        scopingListTail(operation, 'callerScope.scopedValues()')
    );
  }
  for (const eventName of operation.emits) {
    const event = (model.events ?? []).find((e) => e.name === eventName);
    // El agregado que lo emite DESDE ESTA operación, no el primero de la lista: un mismo
    // evento puede salir de dos raíces distintas, y nombrar la ajena manda a escribir el
    // raise() en la clase equivocada.
    // Un barrido que mueve varias raíces las nombra todas: el DSL no dice cuál emite qué.
    const emisores = [
      ...new Set((event?.emittedBy ?? []).filter((e) => e.operation === operation.name && e.aggregate).map((e) => e.aggregate))
    ];
    const emisor = emisores.length > 0 ? emisores.join(' o ') : null;
    notes.push(
      `Emite: ${eventName} — lo hace ${emisor ?? 'el agregado'} con raise(${event?.className ?? `${eventName}Event`}.of(...)) dentro del método de negocio; el handler no publica nada`
    );
  }
  // La guarda es la clave natural del agregado: otro esqueleto entero, y por eso su nota va
  // aparte en vez de como variante de la de abajo. Aquí no hay almacén que reclamar ni firma que
  // comparar — la constraint arbitra la carrera por su cuenta—, y lo que el handler tiene que
  // hacer es buscar por esa clave y DEVOLVER lo que ya existe. Sin decirlo, el camino de menor
  // resistencia es insertar y dejar que el choque suba como error, que rompe el contrato: una
  // repetición devuelve la respuesta original, no un 409.
  if (operation.idempotency?.guard === 'natural-key') {
    const { keyField, storedIn, naturalKey } = operation.idempotency;
    notes.push(
      `Idempotencia: keySource=payload-field, keyField=${keyField}${storedIn ? `, storedIn=${storedIn}` : ''}. La guarda es la CLAVE NATURAL ` +
        `(${naturalKey.join(', ')}) del agregado, no un almacén: build NO genera IdempotencyStore ni ` +
        `CommandSignature para esta operación, y no debes escribir otro registro. Es permanente (no caduca ` +
        `como un ttl) y cubre por igual todas las puertas por las que entra la operación, incluida la del ` +
        `broker — que es lo que la cabecera Idempotency-Key no podía hacer. Algoritmo: busca por la clave ` +
        `natural ANTES de insertar; si ya existe, devuelve ese mismo recurso sin re-ejecutar nada (ni ` +
        `escrituras ni eventos) — una repetición devuelve la respuesta original, NO un error. La CARRERA la ` +
        `arbitra la constraint: dos peticiones simultáneas fallan las dos la búsqueda y llegan las dos al ` +
        `insert, así que NO captures la DataIntegrityViolationException para "arreglarlo" — reléela y ` +
        `devuelve el recurso ganador, o déjala subir traducida a ${naturalKeyConflict(model, operation)}. ` +
        `Qué NO cubre: nada que ya haya salido del proceso antes del choque` +
        (storedInNote(operation.idempotency) ? `. ${storedInNote(operation.idempotency)}` : '')
    );
  }
  if (operation.idempotency && operation.idempotency.guard !== 'natural-key') {
    const ttl = operation.idempotency.ttlSeconds ?? 86400;
    const common =
      `find(scope, clave) con scope = command.idempotencyScope() (build lo genera desde el diseño: no lo compongas a mano); si hay registro con la MISMA firma, reconstruye la respuesta desde su resourceId sin re-ejecutar nada (ni escrituras ni eventos); si la firma difiere, lanza IdempotencyReuseException (${FRAMEWORK_ERRORS.idempotencyReuse.http} ${idempotencyOutcomeCode(model, operation.name, FRAMEWORK_ERRORS.idempotencyReuse)}), que build genera para eso — no inventes un code ni reutilices el de la carrera, que es otro desenlace; si no hay registro, RECLAMA PRIMERO: decide el identificador del recurso, llama a save(scope, clave, firma, resourceId, command.idempotencyTtlSeconds()) —la ventana la da el comando: no la escribas— y SOLO DESPUÉS ejecuta el negocio, todo dentro de la misma transacción del comando. ` +
      // La CARRERA no la resuelve el find: dos peticiones simultáneas lo fallan las dos
      // —ninguna ha commiteado— y llegan las dos a save. Quien arbitra es la clave
      // primaria del registro, y el adaptador ya traduce esa violación al 409 del
      // contrato. Sin decirlo, el camino de menor resistencia es envolver save en un
      // try/catch «defensivo» que se traga justo la excepción que cierra la ventana, y
      // el resultado es un servidor que pasa el reintento secuencial y ejecuta dos veces
      // bajo concurrencia — que es el caso normal en cuanto hay más de una réplica.
      `La CARRERA (dos peticiones con la misma clave a la vez) no la ve find: las dos encuentran vacío y las dos llegan a save. La arbitra la clave primaria del registro y el adaptador ya traduce la violación a IdempotencyConflictException (${FRAMEWORK_ERRORS.idempotencyRace.http} ${idempotencyOutcomeCode(model, operation.name, FRAMEWORK_ERRORS.idempotencyRace)}) — NO captures esa excepción ni la DataIntegrityViolationException que la origina: dejarla subir es lo que garantiza que de dos peticiones idénticas se ejecutó exactamente una. ` +
      // Y por eso el orden del párrafo anterior no es una preferencia de estilo: si el
      // save va al FINAL del handler, en la carrera la perdedora choca antes contra la
      // primera restricción de negocio que encuentre —la unicidad de un campo, típicamente—
      // y el cliente recibe ESE código en vez del de la clave en curso. El servidor sigue
      // ejecutando una sola vez, así que parece correcto; lo que rompe es el contrato de
      // errores, y solo lo delata un escenario de concurrencia que afirme el code exacto.
      `${IDEMPOTENCY_CLAIM_FIRST_REASON} ` +
      `Qué NO cubre: la reentrega del mismo mensaje por el broker — esa la para el IdempotencyGuard del listener (tabla processed_event), que es otro mecanismo y no se toca desde aquí`;
    // De dónde sale la clave cambia el ESQUELETO del handler, no un detalle: con
    // payload-hash no hay cabecera que pueda faltar, así que la rama "sin clave,
    // ejecuta sin deduplicar" no existe — escribirla dejaría la operación sin
    // deduplicar nunca, en silencio.
    //
    // Y con payload-field la clave tampoco viaja por cabecera: es un campo del command. Esta
    // rama caía en la de client-key y mandaba al agente a un IdempotencyContext que build no
    // genera con esta guarda (corrida user-profile, 2026-10-01): el agente lo leyó, lo copió a
    // su designGap como «keySource: client-key» y el hueco se diagnosticó contra un diseño
    // que no existía.
    const source =
      operation.idempotency.keySource === 'payload-hash'
        ? `La clave es CommandSignature.of(command) (application/support), que también es la firma: aquí NO hay cabecera ni IdempotencyContext, y por tanto tampoco caso "sin clave" — siempre se deduplica. `
        : operation.idempotency.keySource === 'payload-field'
          ? `La clave es el campo ${operation.idempotency.keyField} del command (keyField del diseño), así que NO hay cabecera ni IdempotencyContext; la firma es CommandSignature.of(command) (application/support) — no la calcules a mano. El campo es parte del contrato: si llega vacío lo rechaza la validación del input, no esta rama. `
          : `La clave llega por IdempotencyContext.get() (${missingKeyNote(model, operation, (error) => `throw new ${error.exceptionClass}(...)`)}) y la firma es CommandSignature.of(command) (application/support) — no la calcules a mano. Si hay clave: `;
    notes.push(
      `Idempotencia: keySource=${operation.idempotency.keySource}, ttlSeconds=${ttl}. El puerto IdempotencyStore, su adaptador y CommandSignature ya están generados — NO escribas otro registro (ni tabla propia, ni SET NX en la caché) ni otra forma de firmar. ${source}${common}`
    );
  }
  // El orden que impone un índice único condicionado. Va aquí y no en una convention porque es
  // de ESTA operación: el código correcto y el roto se parecen demasiado —los dos guardan la
  // retirada y luego la nueva— y solo uno de los dos ordena las escrituras.
  const ordenNota = conditionalUniquenessNote(model, operation);
  if (ordenNota) notes.push(ordenNota);

  // Todo barrido corre replicado, declare `reconciles` o no. La nota de reconciliación
  // de abajo dice esto mismo con mucho más detalle, pero SOLO llega si la operación está
  // enlazada a una activación — y el barrido que despacha una cola normalmente no lo
  // está. Sin esta nota, el camino de menor resistencia es un findByEstado(...) que se
  // lleva las mismas filas en las N réplicas y sale verde en una máquina con una sola.
  if (operation.sweep && (operation.reconciles ?? []).length === 0) {
    const claims = operation.claim ?? [];
    notes.push(
      replicasNote(model, operation, claims.length === 0) +
        (claims.length > 0
          ? `Toma su lote con ${claims.map((claim) => `${claim.method}()`).join(' y ')}, que build ya generó en el puerto del repositorio: reclama con ${claimMechanism(model).conditional} y devuelve SOLO las filas que esta instancia se llevó. El tamaño del lote NO se pasa desde aquí — lo acota el adaptador con sweep.${claims[0].sweepKey}.batch-size, que es donde Spring está permitido. `
          : `El puerto del repositorio NO trae método de reclamo para este barrido, así que lo escribes tú: ${claimMechanism(model).conditional} que marque la fila y devuelva cuántas afectó (1 = es mía, 0 = otra llegó antes). `) +
        `Lo que NO vale es leer con un finder y marcar después: entre la lectura y la marca las N réplicas ya se llevaron las mismas filas, y con un efecto que no se puede retirar —un correo, un cobro— eso son N efectos. ` +
        `El lote va acotado, y actúa sobre lo reclamado FUERA de la transacción del reclamo: sostenerla durante una llamada externa retiene una conexión del pool por la latencia de un tercero. ` +
        (claims.some((claim) => claim.stalled)
          ? `Lo que devuelve el RESCATE (${claims.filter((claim) => claim.stalled).map((claim) => `${claim.method}()`).join(', ')}) se transiciona y se guarda fila a fila. ${rescueNote(model)} `
          : '') +
        `Lo verifica infra/check-idempotency.sh, familia sweepClaim`
    );
  }
  // Reconciliar es lo contrario de reaccionar: esta operación no la dispara ningún
  // hecho, la dispara el reloj, y lo que busca es lo que NO ha pasado. Sin esta nota
  // su stub sería un @Scheduled vacío.
  for (const { dependency, activation, waiting, claim } of operation.reconciles ?? []) {
    // Dos notas distintas, y la diferencia no es de estilo: cuando build genera el
    // reclamo, decirle al agente CÓMO reclamar sería pedirle que reescriba lo que ya
    // existe — y el camino de menor resistencia de esa petición es un segundo mecanismo
    // en paralelo al generado. Lo que sigue siendo suyo (el ORDEN de los commits, la
    // carrera con el camino feliz, qué hacer con cada candidato) no lo puede generar
    // nadie, y eso se queda en las dos.
    if (claim) {
      notes.push(
        `Reconciliación de ${dependency}.${activation.name}: barre los encargos que nunca recibieron desenlace — el evento que los cerraría puede no llegar nunca. ` +
          `EL RECLAMO YA ESTÁ GENERADO: toma el lote con ${claim.method}() del puerto ${claim.entity}Repository. Devuelve SOLO los candidatos que ESTA réplica se llevó —${scheduledByTimer(model, operation.name) ? 'el tick del cronómetro es al menos una vez y puede repetirse en otra réplica' : 'el barrido corre en todas a la vez'}— y ya trae dentro las tres decisiones: el umbral de espera que declara el diseño, la cota del lote y la caducidad de la marca, leídos de parameters/<perfil>/reconciliation.yaml. NO escribas otro reclamo (ni un finder por estado, ni un lock, ni una marca propia en ${claim.entity}): un segundo mecanismo en paralelo al generado no reclama nada, solo reparte peor. ` +
          `Y decide qué hace con cada uno según el efecto declarado ("${activation.effect}"): reintentar el encargo o disparar la compensación. Si el diseño no lo dice, es designGap. ` +
          `SIN TRANSACCIÓN ABARCADORA: a diferencia de los demás casos de uso, este NO corre dentro de una transacción — el scheduler lo despacha con mediator.dispatchWithoutTransaction() justo para que puedas colocar los commits donde toca. Cada llamada al adaptador abre y confirma la suya, y la del reclamo ya está confirmada cuando ${claim.method}() te devuelve la lista. ` +
          reconciliationOrder(operation, activation, true) +
          `La transición del agregado NO sustituye al reclamo, y el reclamo no sustituye a la idempotencia saliente: lo que absorbe una llamada repetida al proveedor —tras una caducidad, o tras un reintento— es solo esa. ` +
          `Y si lo que haces es reencargar publicando un evento, no lo absorbe nada: cada réplica hace su propio raise y estampa un metadata.eventId distinto, así que para el consumidor son N hechos y su processed_event no los deduplica. ` +
          sweepRaceLine({ invalid: 'InvalidStateTransitionException', conflict: sweepConflict(model) }) +
          `Lo verifica infra/check-idempotency.sh, familia reconciliation`
      );
      continue;
    }
    notes.push(
      `Reconciliación de ${dependency}.${activation.name}: barre los encargos que nunca recibieron desenlace — el evento que los cerraría puede no llegar nunca. ` +
        (waiting.length > 0
          ? `Los candidatos son ${waiting.join(', ')} que llevan demasiado tiempo ahí. `
          : `Los candidatos son las entidades que quedaron esperando el desenlace. `) +
        `DESDE CUÁNDO: el estado dice que espera, no cuánto lleva. La marca temporal la declara el diseño en dependencies.${dependency}.activations.${activation.name}.awaitingSince${activation.awaitingSince ? ` — es el campo ${activation.awaitingSince} de la entidad, que estampa la operación que encarga` : ''}. NO uses createdAt —es cuándo nació la entidad, no cuándo empezó a esperar— ni un updatedAt de auditoría, que rejuvenece con cualquier otra escritura y deja la entidad invisible al barrido para siempre. ` +
        (activation.unansweredParameter
          ? `El umbral de "demasiado tiempo" LO DECLARA EL DISEÑO: es el parámetro ${activation.unansweredParameter.name} (en ${activation.unansweredParameter.unit}), ` +
            `y se lee de su propiedad ${activation.unansweredParameter.property} multiplicada por ${activation.unansweredParameter.unitSeconds} para tenerlo en segundos, nunca de una constante ni de otra clave: ` +
            `no hay reconciliation.${kebabCase(activation.name)}.unanswered-after-seconds, para que el servicio no tenga dos umbrales para la misma espera. `
          : `El umbral de "demasiado tiempo" LO DECLARA EL DISEÑO y build ya lo dejó escrito: léelo de ` +
            `reconciliation.${kebabCase(activation.name)}.unanswered-after-seconds (parameters/<perfil>/reconciliation.yaml), nunca de una constante. `) +
        `En el mismo bloque están claim-timeout-ms y batch-size, que NO son del diseño (mecánica y capacidad) pero se leen igual: de ahí, no del código. ` +
        `Y decide qué hace con cada uno según el efecto declarado ("${activation.effect}"): reintentar el encargo o disparar la compensación. Si el diseño no lo dice, es designGap. ` +
        (scheduledByTimer(model, operation.name)
          ? `CONCURRENCIA: este método lo dispara el cronómetro en UNA réplica por tick, pero al menos una vez (si la réplica muere a mitad, otra repite el tick al vencer el arriendo), así que la consulta tiene que RECLAMAR los candidatos, no solo leerlos, y el lote va acotado (Pageable/limit). El tick DRENA: avisa del lote lleno con SweepPass.claimed(reclamados, lote) (application/support) y repetirá la pasada. `
          : `CONCURRENCIA: este método corre en TODAS las réplicas del servicio a la vez, así que la consulta tiene que RECLAMAR los candidatos, no solo leerlos, y el lote va acotado (Pageable/limit) para que cada réplica se lleve un conjunto disjunto. `) +
        `CÓMO se reclama no es indiferente, porque la llamada al proveedor va EN MEDIO: reclama con una MARCA PERSISTIDA (UPDATE … SET ${activation.name}ClaimedAt = now, o findAndModify en Mongo) que confirmas ANTES de llamar, no con un lock pesimista. Un lock solo aísla mientras dura su transacción, así que sostenerlo durante la llamada retendría una conexión del pool por la latencia de un tercero. El ejemplo a copiar es la rama DOCUMENTAL de OutboxRelay (claimPending(), con claim-timeout-ms); la relacional usa lock pesimista y NO es el modelo aquí, porque lo que envuelve su transacción es la entrega al broker, corta y local. ` +
        `La marca CADUCA: como sobrevive al commit, sobrevive también a la réplica que muera con el candidato en vuelo, y sin plazo lo retendría para siempre. El timeout es reconciliation.${kebabCase(activation.name)}.claim-timeout-ms, y se dimensiona claim-timeout > lote × timeout de llamada; por debajo, dos réplicas actúan sobre el mismo candidato. ` +
        `NO vale reclamar con SKIP LOCKED y confirmar antes de llamar: al confirmar se suelta el lock y no queda nada en la fila que diga que alguien la tomó, así que las N vuelven a verla y todas actúan — el fallo exacto que el reclamo evita, con apariencia de resuelto. Es lo único de este barrido que check-idempotency.sh no puede distinguir: ve el patrón del reclamo, no dónde cae el commit. ` +
        `La transición del agregado NO basta: las réplicas leen antes de que ninguna confirme, así que todas pasan el guard y todas actúan; lo único que absorbe las llamadas repetidas al proveedor es la idempotencia saliente. ` +
        `Y si lo que haces es reencargar publicando un evento, no lo absorbe nada: cada réplica hace su propio raise y estampa un metadata.eventId distinto, así que para el consumidor son N hechos y su processed_event no los deduplica. ` +
        `SIN TRANSACCIÓN ABARCADORA: a diferencia de los demás casos de uso, este NO corre dentro de una transacción — el scheduler lo despacha con mediator.dispatchWithoutTransaction() justo para que puedas colocar los commits donde toca. La consecuencia práctica: cada llamada al adaptador de repositorio abre y confirma la SUYA, así que el commit del reclamo sale de que el método del adaptador esté anotado @Transactional (a secas: no hace falta REQUIRES_NEW, porque no hay ninguna transacción externa a la que unirse), y la llamada al proveedor cae fuera de todas. A cambio, el adaptador tiene que bastarse solo: la clase lleva @Transactional(readOnly = true) y toda consulta que añadas hereda esa transacción de lectura; si añades una ESCRITURA, anótala @Transactional o fallará por transacción de solo lectura. ` +
        reconciliationOrder(operation, activation, false) +
        sweepRaceLine({ invalid: 'InvalidStateTransitionException', conflict: sweepConflict(model) }).trimEnd()
    );
  }

  // Compensar no es "otra escritura": deshace trabajo ya encargado a otro servidor,
  // llega por un canal at-least-once y puede llegar antes que el hecho que compensa.
  // Nada de eso se ve leyendo la operación sola, así que se escribe aquí.
  if (operation.compensates) {
    const { dependency, undoes, moves, event, deduplicated } = operation.compensates;
    const restored = new Set((operation.transitions ?? []).map((transition) => transition.entity));
    const pending = moves.filter((entity) => !restored.has(entity));
    const guard = (operation.transitions ?? []).length > 0 ? 'transitions' : deduplicated ? 'messageId' : null;
    notes.push(
      `Compensación de ${dependency}${undoes ? ` — deshace la activación '${undoes}'` : ''}: la dispara la suscripción a ${event}. ` +
        (moves.length > 0
          ? `El trabajo que deshaces movió el lifecycle de ${moves.join(', ')}: devolver ese estado es parte de la compensación, no un extra${pending.length > 0 ? ` (el diseño NO declara transición sobre ${pending.join(', ')} — repórtalo como designGap en vez de inventar el estado destino)` : ''}. `
          : '') +
        (guard === 'transitions'
          ? `Aplicarla dos veces no debe deshacer dos veces: la guarda es la transición del agregado, que rechaza la segunda desde un estado que ya no está en 'from'. Va en el DOMINIO, no en el handler.`
          : guard === 'messageId'
            ? `Aplicarla dos veces no debe deshacer dos veces: la guarda es la deduplicación del listener por el id del mensaje (IdempotencyGuard). El handler no añade ninguna otra.`
            : `Aplicarla dos veces no debe deshacer dos veces y el diseño no declara guarda: repórtalo como designGap.`)
    );
  }
  if (operation.cache) {
    notes.push(`Caché: ttlSeconds=${operation.cache.ttlSeconds}, keyFields=[${operation.cache.keyFields.join(', ')}]`);
  }
  // Ordenar por un campo de otro agregado es el único caso en que la resolución
  // por lote no basta: no se pagina en BD por una columna ausente de la consulta
  // madre. Aquí el agente necesita saberlo antes de escribir nada.
  for (const criterion of operation.sort ?? []) {
    if (!criterion.embedded) continue;
    notes.push(
      `Orden: el diseño ordena por '${criterion.path}', campo del agregado embebido — el lote no puede ordenar por él. Hace falta un adaptador de LECTURA con JPQL proyectado (left join sobre la columna id), no el repositorio del agregado: skills/keel-spring-database/references/read-queries.md`
    );
  }
  // El patrón se escribe entero en el stub porque es donde el agente decide, y
  // la diferencia entre lote y bucle no se ve en el resultado: solo en el número
  // de consultas (100 elementos × 2 embeds = 201 vs. 3).
  for (const { entity, ref } of embedded) {
    const resolver = `${entity.name[0].toLowerCase()}${entity.name.slice(1)}RefResolver`;
    if (operation.paginated || operation.returnsList) {
      notes.push(
        `Embed ${entity.name}: resolver por LOTE — recoge los ${entity.name[0].toLowerCase()}${entity.name.slice(1)}Id distintos de la página, una sola llamada a ${resolver}.resolve(ids) y ${ref.name} = map.get(id) al mapear cada elemento. NUNCA findById dentro del stream: es un N+1 (conventions/read-composition.md)`
      );
    } else {
      notes.push(
        `Embed ${entity.name}: ${ref.name} = ${resolver}.resolve(<id>) (conventions/read-composition.md)`
      );
    }
  }
  // Lo que este caso de uso debe a otros servidores. Va al final de las notas
  // porque es lo último que se resuelve: el dato de fuera se trae antes de
  // decidir, y el trabajo delegado sale después de haber decidido.
  for (const { dependency, need } of operation.dependencyNeeds ?? []) notes.push(needNote(dependency, need, operation, model));
  for (const { dependency, activation } of operation.dependencyActivations ?? []) {
    notes.push(activationNote(dependency, activation, (operation.reconciles ?? []).length > 0));
  }
  // La frontera: encargar y dejar esperando es un orden de commits, no una transacción (keel-core/gen/outbound-boundary).
  const boundary = outboundBoundaryNote(model, operation);
  if (boundary) notes.push(boundary);
  // G50: la activación degradada devuelve su desenlace; qué hacer con cada uno es de este handler.
  const outcome = callOutcomeNote(operation, (constant) => `CallOutcome.${constant.toUpperCase()}`);
  if (outcome) notes.push(outcome);
  // G60: la página de las hijas de una raíz sale de su puerto.
  const childPage = childPageOf(model, operation);
  if (childPage) notes.push(childPageNote(childPage, decap(childPage.owner.root.name + "Repository") + "." + childPage.method + "(" + decap(childPage.owner.root.name) + "Id, pageable)"));
  // G53: el endpoint de un barrido sobre el cronómetro adelanta su tick; este handler solo lo ejecuta el cronómetro.
  const trigger = manualTriggerNote(model, operation.name);
  if (trigger) notes.push(trigger);
  // Orden de los efectos. Solo se dice cuando hay las dos cosas, porque solo entonces
  // se puede equivocar: una llamada saliente NO participa de la transacción, así que
  // si sale antes de la guarda de estado y la guarda rechaza, el rollback deshace la
  // fila y deja el encargo hecho. Es el fallo que convierte una reentrega inocente en
  // un doble efecto real contra otro servidor.
  //
  // Y NO se dice en un barrido, aunque tenga las dos cosas: ahí el orden lo fija la nota
  // de reconciliación, que es el contrario y por buenas razones. La regla de abajo existe
  // para que la guarda del agregado rechace ANTES de una llamada irreversible; en un
  // barrido esa arbitración ya la hizo el reclamo, y la transición no es la precondición
  // sino el DESENLACE de la llamada. Aplicarla primero sería resolver la entidad sin saber
  // si el proveedor aceptó — el orden que deja el trabajo vivo y a nadie buscándolo. Dos
  // órdenes opuestos en el mismo stub no son dos consejos: son uno que el agente va a
  // elegir al azar.
  const calls = (operation.dependencyActivations ?? []).filter(({ activation }) => activation.http);
  // Con `awaits: outcome` el orden es el contrario: el veredicto del proveedor DECIDE qué
  // transición aplicar (publicar o poner en cuarentena), así que no se puede aplicar antes.
  // La nota general decía «transición primero» también aquí, y contradecía la regla del
  // diseño; el agente siguió al diseño (asset-vault, R8).
  // La señal no es solo `awaits: outcome`: es que la operación RAMIFICA —dos transiciones
  // desde el mismo estado de la misma entidad (draft → published | quarantined)—. Con una
  // sola transición a un estado de espera, el desenlace llega después y la nota general vale.
  const fromKeys = (operation.transitions ?? []).flatMap((t) => (t.from ?? []).map((state) => `${t.entity}::${state}`));
  const branches = fromKeys.some((key, index) => fromKeys.indexOf(key) !== index);
  const decided = branches ? calls.filter(({ activation }) => activation.awaits === 'outcome') : [];
  const decidedNames = new Set(decided.map(({ activation }) => activation.name));
  if ((operation.transitions ?? []).length > 0 && decided.length > 0 && !(operation.reconciles ?? []).length) {
    const names = decided.map(({ dependency, activation }) => `${dependency}.${activation.name}`).join(', ');
    notes.push(
      `ORDEN de los efectos: ${names} es awaits: outcome y su resultado DECIDE la transición. Comprueba primero la ` +
        `precondición de estado SIN escribir nada, llama después y aplica la transición que corresponda al veredicto. ` +
        `Si una regla del diseño fija el orden, manda la regla`
    );
  }
  const outgoing = calls.filter(({ activation }) => !decidedNames.has(activation.name));
  if ((operation.transitions ?? []).length > 0 && outgoing.length > 0 && !(operation.reconciles ?? []).length) {
    const names = outgoing.map(({ dependency, activation }) => `${dependency}.${activation.name}`).join(', ');
    const guards = operation.transitions
      .map((t) => `${t.entity}: ${(t.from ?? []).join('|')} → ${t.to}`)
      .join('; ');
    notes.push(
      `ORDEN de los efectos: aplica PRIMERO la transición de estado (${guards}) y solo después llama a ${names}. ` +
        `La llamada saliente no es transaccional: si sale antes y la guarda del agregado rechaza el cambio, el rollback ` +
        `revierte la fila pero el trabajo ya está encargado en el otro servidor y nadie lo deshace`
    );
  }

  const noteLines = notes.map((note) => `        // ${note}`);

  const paramName = operation.messageKind === 'query' ? 'query' : 'command';
  const handleReturn = operation.messageKind === 'command' ? 'void' : returnType;
  const body = `${javadoc(operation.description, '')}@ApplicationComponent
public class ${operation.handlerClass} implements ${contracts.handler} {
${fields}${constructor}
${annotations.join('\n')}
    public ${handleReturn} handle(${operation.messageClass} ${paramName}) {
        // TODO (agente): implementar la lógica de negocio de esta operación.
${noteLines.length > 0 ? noteLines.join('\n') + '\n' : ''}        throw new UnsupportedOperationException("TODO: ${operation.name}");
    }
}`;

  return {
    path: javaPath(model, 'application.usecases', operation.handlerClass),
    content: javaFile(subPackage(model, 'application.usecases'), [...imports], body)
  };
}

function decap(name) {
  return name[0].toLowerCase() + name.slice(1);
}

// Nota de una necesidad (`needs`): de dónde sale el dato ajeno que esta
// operación necesita, y por dónde NO se lee.
// Dónde TERMINA el dato, cuando el diseño declara que además se devuelve. Sin esta
// mitad, la nota decía cómo traerlo y nada más: el camino de menor resistencia era
// pedirlo, mapearlo a dominio y descartarlo. El mapper ya lo exige por parámetro —no
// compila sin él—, así que esto solo dice de dónde sacarlo.
function exposeNote(need, operation) {
  if (!need.exposedAs || !need.dtoName) return '';
  const many = Boolean(operation?.returnsList || operation?.paginated);
  const batch =
    need.strategy === 'replicated' && many
      ? ` Como la salida es de varios elementos, resuélvelo POR LOTE (una consulta con todas las claves) y NUNCA con una llamada dentro del stream: eso es un N+1.`
      : '';
  return ` El dato SALE en la respuesta: el mapper pide un ${need.dtoName} por parámetro y lo pone en el campo '${need.exposedAs}' — si no lo tienes, pásalo nulo, que es lo que el contrato admite cuando el proveedor no responde.${batch}`;
}

function needNote(depId, need, operation, model) {
  const why = need.description ? ` — ${need.description}` : '';
  if (need.strategy === 'on-demand') {
    if (!need.fetch) {
      return `Dependencia ${depId}.${need.name} (on-demand)${why}: el diseño no resuelve la llamada (fetchedFrom no apunta a ninguna de http-clients). No inventes el canal: dilo en el reporte`;
    }
    return `Dependencia ${depId}.${need.name} (on-demand)${why}: pide el dato a ${depId} con ${decap(need.fetch.clientClass)}.${need.fetch.call}(...) y mapea el ${need.fetch.resultType} a dominio con ${decap(need.fetch.mapperClass)} — el record wire nunca cruza a domain ni a application. El retry y el circuit breaker ya están en el adaptador: no los repitas (conventions/dependencies.md).${exposeNote(need, operation)}`;
  }

  const { replica } = need;
  if (!replica) {
    return `Dependencia ${depId}.${need.name} (replicada)${why}: la réplica no se pudo resolver (revisa los avisos del build); no leas el dato por tu cuenta`;
  }
  const reader = `${decap(replica.readerClass)}.byKey(...)`;
  const onMiss = {
    fetch: `Si la copia aún no tiene el dato, el Reader lo pide al proveedor y lo guarda: no lo hidrates tú.`,
    fail: `Si la copia aún no tiene el dato, el Reader lanza ${replica.onMiss.exceptionClass ?? replica.onMiss.error}: no lo captures para seguir con un valor inventado.`,
    degrade: `Si la copia aún no tiene el dato, el Reader devuelve vacío y el resultado degradado lo escribes TÚ, distinguible por el cliente de una respuesta normal: ${replica.onMiss.degradedTo}`
  }[replica.onMiss.action];
  // En un listado, primero el lote: un byKey(...) por elemento son N consultas por página.
  const listing = operation?.returnsList || operation?.paginated;
  const replicaEntity = model?.entities?.find((entity) => entity.name === replica.entityName);
  const batch = listing && replicaEntity && naturalKeyBatchFinder(model, replicaEntity)
    ? ` Esta operación devuelve una lista: lee la página entera con ${decap(replica.readerClass)}.byKeys(...) (UNA consulta) y pasa por byKey(...) solo las claves que falten, que es donde se aplica onMiss.`
    : '';
  return `Dependencia ${depId}.${need.name} (replicada)${why}: lee ${replica.entityName} por ${reader}, que ya aplica onMiss: ${replica.onMiss.action}. ${onMiss}${batch} NUNCA leas el repositorio de la réplica directamente ni la escribas desde aquí — la proyección solo se escribe desde ${replica.projectorClass} (conventions/dependencies.md).${exposeNote(need, operation)}`;
}

// Nota de una activación (`activations`): el trabajo que esta operación delega
// en otro servidor. Es lo que el DSL declara y ningún artefacto materializaba.
// `sweep` cambia una sola frase, la del `awaits: nothing`, pero no es un matiz: un barrido
// se despacha SIN transacción abarcadora (ver renderScheduler), así que decirle ahí que la
// llamada «ocurre dentro de la transacción que abrió el UseCaseMediator» sería contradecir,
// en el mismo comentario, la nota de reconciliación que le dice lo contrario.
/**
 * El ORDEN de un barrido de reconciliación, que depende de QUÉ llama. Si reintenta la misma
 * activación que reconcilia, el desenlace es el resultado de la llamada: proveedor primero,
 * transición después. Si llama a OTRA activación que DESHACE el encargo (cancelar lo reservado),
 * la entidad se resuelve primero y la llamada va después: es lo que declaró stock-reservation
 * (R8), y el orden genérico de la nota le mandaba lo contrario. En los dos casos, una regla del
 * diseño que fije el orden manda sobre esto.
 */
function reconciliationOrder(operation, activation, claimGenerated) {
  const calls = (operation.dependencyActivations ?? []).filter(({ activation: called }) => called.http);
  const retries = calls.some(({ activation: called }) => called.name === activation.name);
  const undoes = calls.filter(({ activation: called }) => called.name !== activation.name);
  const first = claimGenerated
    ? '(1) el reclamo, que ya está hecho y confirmado'
    : '(1) marcar el reclamo y confirmar, que es lo que lo hace visible a las demás réplicas';
  if (undoes.length > 0 && !retries) {
    const names = undoes.map(({ dependency, activation: called }) => `${dependency}.${called.name}`).join(', ');
    return (
      `ORDEN: aquí el barrido no reintenta el encargo, lo DESHACE con ${names}, así que va al revés que un reintento — ` +
      `${first}; (2) transición al estado final y confirmar; (3) después, fuera de toda transacción, llamar a ${names}. ` +
      `Llamar antes y morir antes de confirmar dejaría deshecho el trabajo del proveedor y la entidad todavía en espera. ` +
      `Si una regla del diseño fija el orden, manda la regla. `
    );
  }
  return (
    `ORDEN: son DOS commits y no se confunden — ${first}; (2) llamar al proveedor, FUERA de toda transacción; (3) transición al estado final y confirmar. ` +
    `Si actúas contra el proveedor y mueres antes de (3), la marca caduca y la siguiente pasada repite la llamada, que es lo que absorbe la idempotencia saliente: tiene red. ` +
    `Al revés —confirmar el desenlace y luego actuar— si mueres en medio dejas la entidad resuelta y el trabajo vivo en el proveedor: un huérfano que no detecta nadie. ` +
    `Si una regla del diseño fija el orden, manda la regla. `
  );
}

function activationNote(depId, activation, sweep = false) {
  if (activation.event) {
    const raise = activation.event.className ? `raise(${activation.event.className}.of(...))` : 'raise(...)';
    return `Activación ${depId}.${activation.name}: ${activation.effect} — se delega publicando ${activation.event.name}, que emite el agregado con ${raise} dentro del método de negocio. El handler no publica nada, y no esperes respuesta: publicar un evento no devuelve resultado`;
  }
  if (!activation.http) {
    return `Activación ${depId}.${activation.name}: ${activation.effect} — el diseño no resuelve el canal (via.client/call no existe en http-clients). No inventes la llamada: dilo en el reporte`;
  }

  const awaits = {
    outcome: `awaits: outcome — el resultado que devuelve ${depId} condiciona el desenlace de esta operación: no basta con que la llamada no falle. Qué significa un desenlace negativo lo dice el diseño: si specs/decisions.yaml acepta OBL-OUTCOME-NEGATIVE-UNDECIDED, manda esa decisión (y puede que el cuerpo no importe).`,
    acknowledgement: `awaits: acknowledgement — basta con que ${depId} acuse recibo; no interpretes el cuerpo como parte del desenlace.`,
    nothing: sweep
      ? `awaits: nothing — no se espera nada de vuelta, pero la llamada sigue siendo síncrona y su timeout bloquea la pasada del barrido. Aquí NO hay transacción abarcadora que mantener abierta (este barrido se despacha sin ella), así que lo que se retiene es el turno, no una conexión del pool.`
      : `awaits: nothing — no se espera nada de vuelta, pero la llamada sigue siendo síncrona y ocurre DENTRO de la transacción que abrió el UseCaseMediator: su timeout la mantiene abierta (conventions/dependencies.md § transacción).`
  }[activation.awaits];

  const onFailure = activation.onFailure;
  const failure = {
    ignore: `onFailure: ignore — que ${depId} no responda no interrumpe esta operación; el fallback del adaptador ya lo absorbe y lo registra. No lo reintentes aquí.`,
    fail: `onFailure: fail — si ${depId} no responde, esta operación falla con ${onFailure?.exceptionClass ?? onFailure?.error}; el fallback del adaptador ya la lanza. No la captures para convertirla en otra cosa.`,
    degrade: `onFailure: degrade — si ${depId} no responde, esta operación degrada y el resultado degradado lo escribes TÚ: ${onFailure?.degradedTo}`
  }[onFailure?.action];

  return `Activación ${depId}.${activation.name}: ${activation.effect} — invoca ${decap(activation.http.clientClass)}.${activation.http.call}(...). ${awaits} ${failure ?? ''}`.trim();
}

/**
 * El arranque de la nota MULTI-INSTANCIA de un barrido: quién lo dispara y por qué tiene que reclamar igualmente. Con el
 * cronómetro (inc. 8 del plan 2.26) ya no corre en todas las réplicas, pero el tick es al menos una vez; y si el lote lo
 * reclama el agente, es él quien avisa del lote lleno para que el tick drene.
 */
function replicasNote(model, operation, agentClaims) {
  if (!scheduledByTimer(model, operation.name)) {
    return `MULTI-INSTANCIA (no es opcional): este barrido corre en TODAS las réplicas del servicio a la vez — @Scheduled es «una vez por instancia», no «una vez en el clúster». `;
  }
  return (
    `MULTI-INSTANCIA (no es opcional): este barrido lo dispara el cronómetro (${scheduleTimerClass(operation.name)}), que ejecuta cada tick en UNA réplica, pero AL MENOS UNA VEZ: si la réplica muere a mitad de la pasada, otra la repite al vencer el arriendo, y un despacho por otra puerta puede coincidir con ella. Por eso sigue haciendo falta reclamar. ` +
    `El tick DRENA: repite la pasada mientras el lote salga lleno, así que no proceses más de un lote por pasada. ` +
    (agentClaims
      ? `Como el reclamo lo escribes tú, AVISA del lote lleno con SweepPass.claimed(reclamadas, lote) (application/support) justo después de reclamar; sin el aviso el tick hace una sola pasada y un atraso grande tarda en vaciarse. `
      : '')
  );
}

function renderScheduler(model, service, scheduled, seconds) {
  const className = service.className.replace(/Service$/, 'Scheduler');
  // La correlación existe si el servicio tiene por dónde propagarla (api o messaging), que
  // es la misma condición con la que se genera CorrelationContext.
  const correlated = usesCorrelation(model);
  const onTimer = scheduled.every((operation) => scheduledByTimer(model, operation.name));
  const imports = new Set([
    `${subPackage(model, MEDIATOR_PKG)}.UseCaseMediator`,
    ...(onTimer ? [] : ['org.springframework.scheduling.annotation.Scheduled']),
    'org.springframework.stereotype.Component',
    ...(correlated ? [correlationImport(model), 'java.util.UUID'] : [])
  ]);

  const methods = scheduled.map((operation) => {
    // La puerta no es un argumento que construir: el reloj la conoce (SCHEDULE).
    const components = messageComponents(model, operation).filter((component) => !component.entryGate);
    const gate = entryGateValue(model, operation.name, 'SCHEDULE');
    if (gate) imports.add(`${subPackage(model, INTERFACES_PKG)}.EntryGate`);
    // El barrido de una activación saliente NO se despacha dentro de una transacción, y
    // el criterio no es una heurística: `reconciles` lo puebla el modelo desde
    // `dependencies.activations.<a>.reconciledBy`, que es el enlace del DSL que dice
    // «esta operación con schedule barre los encargos de esta activación». Justo el
    // conjunto de operaciones que tienen una llamada a un tercero EN MEDIO del trabajo.
    // Las demás (una purga, un cierre diario) siguen con su transacción única, que es lo
    // correcto para ellas: no llaman a nadie en medio.
    // Y todo barrido con un reclamo GENERADO: el reclamo confirma en su propia transacción
    // (REQUIRES_NEW) antes de devolver el lote, así que envolver el lote entero en una
    // transacción única hace que un conflicto en una fila revierta el trabajo de todas y
    // las deje reclamadas a medias. La corrida room-booking (R8) lo tuvo que cambiar a mano.
    const dispatchMode = scheduleDispatch(model, operation);
    const sweep = dispatchMode.withoutTransaction;
    const efectoExterno = {
      provider: 'llama al proveedor',
      irreversible: 'produce un efecto que no se deshace',
      claimed: 'confirma cada reclamo en su propia transacción y actúa sobre las filas una a una'
    }[dispatchMode.reason];
    const sweepNote = sweep
      ? `${operation.schedule.description ? '<p>' : ''}Despachado <b>sin transacción abarcadora</b> a propósito: este barrido ${efectoExterno}
EN MEDIO de su trabajo, así que su garantía es un orden de commits —reclamar y confirmar, actuar
fuera de toda transacción, confirmar el desenlace— y no una transacción única. Igualarlo a
{@code mediator.dispatch(...)} «por coherencia» con los demás métodos de esta clase deja el reclamo
sin confirmar hasta el final del lote: ninguna réplica lo ve y todas actúan sobre los mismos
candidatos.`
      : '';
    const description = javadoc(
      [operation.schedule.description, sweepNote].filter(Boolean).join('\n\n'),
      '    '
    );
    let call;
    if (components.length === 0) {
      imports.add(`${subPackage(model, messagePackage(operation))}.${operation.messageClass}`);
      const dispatch = `mediator.${sweep ? 'dispatchWithoutTransaction' : 'dispatch'}(new ${operation.messageClass}(${gate ?? ''}));`;
      call = correlated
        ? `// Una pasada del barrido es una TRAZA nueva: no la origina ninguna petición, así que
        // aquí nace su correlación. Sin esto el hilo del @Scheduled no tiene ninguna abierta
        // y todo lo que publique viaja con correlationId nulo — el reloj es el único de los
        // tres puntos de entrada (filtro HTTP, listener del broker, esto) que no la establecía,
        // y su rastro era justo el que no se podía seguir de punta a punta.
        CorrelationContext.runWith(UUID.randomUUID().toString(), () -> ${dispatch.replace(/;$/, '')});`
        : dispatch;
    } else {
      call = `// TODO (agente): el mensaje requiere argumentos; construirlos aquí.
        throw new UnsupportedOperationException("TODO: despachar ${operation.messageClass} desde el scheduler");`;
    }
    // El DSL usa cron de 5 campos; Spring añade el campo de segundos al inicio, y ese
    // segundo lo reparte scheduleSeconds() para que dos barridos con la misma cadencia
    // no arranquen a la vez. No es decorativo: si vuelve a 0 en todos, vuelven a salir
    // todas las llamadas al mismo tiempo. Con cronómetro (inc. 8 del plan 2.26) el cron va
    // en su <Operación>ScheduleTimer, con el mismo segundo, y este método solo despacha.
    const trigger = scheduledByTimer(model, operation.name)
      ? `    // Lo dispara ${scheduleTimerClass(operation.name)} (el cronómetro): una réplica por tick, con drenaje.\n`
      : `    @Scheduled(cron = "${seconds.get(operation.name) ?? 0} ${operation.schedule.cron}")\n`;
    return `${description}${trigger}    public void ${operation.name}() {
        ${call}
    }`;
  });

  const replicas = onTimer
    ? ` * <p><strong>Los dispara el cronómetro</strong>: cada operación tiene su {@code <Operación>ScheduleTimer}
 * en infrastructure/timer, un recurrente de {@code keel_timer} que ejecuta UNA réplica por tick
 * —la que gana su fila— y que repite la pasada mientras el lote salga lleno. Este método solo
 * despacha. El tick es <em>al menos una vez</em> (si la réplica muere a mitad, otra lo repite al
 * vencer el arriendo), así que el handler de una operación que ACTÚA sobre lo que encuentra
 * sigue reclamando sus candidatos en vez de solo leerlos — el patrón está en
 * docs/keel/conventions/dependencies.md.`
    : ` * <p><strong>Cada método corre en TODAS las réplicas del servicio</strong>: \`@Scheduled\` es
 * "una vez por instancia", no "una vez en el clúster". El handler de una operación que
 * ACTÚA sobre lo que encuentra (un barrido de reconciliación) tiene que reclamar sus
 * candidatos en vez de solo leerlos — el patrón está en {@code OutboxRelay} y en
 * docs/keel/conventions/dependencies.md. Las purgas generadas no lo necesitan: borrar lo
 * caducado es idempotente por forma.`;
  const body = `/**
 * Disparadores por reloj de las operaciones que declaran \`schedule\`.
 *
${replicas}
 *
 * <p><strong>No todos los métodos despachan igual, y no es un descuido.</strong> Un barrido
 * que reconcilia una activación saliente va por {@code dispatchWithoutTransaction}: su
 * garantía es un ORDEN de commits (reclamar y confirmar, llamar al proveedor fuera de toda
 * transacción, confirmar el desenlace), y una transacción abarcadora la rompe entera. Lo
 * mismo todo barrido con un reclamo generado: sus filas ya están confirmadas como tomadas, y
 * un fallo en una no puede revertir las demás. El resto —purgas, cierres— va por {@code dispatch} y corre en una transacción única, que es
 * lo correcto cuando no hay ninguna llamada a un tercero en medio. Quién usa cuál lo decide
 * el diseño (\`dependencies.activations.<a>.reconciledBy\`), no esta clase.
 *
 * <p><strong>El campo de segundos del cron no es 0 por casualidad.</strong> El diseño
 * declara cinco campos y build añade el sexto, repartiendo el arranque dentro del minuto
 * para que dos operaciones con la misma cadencia no salgan a la vez: lo que se amontona
 * cuando coinciden no son las consultas —el reclamo es corto— sino las llamadas a los
 * proveedores. La cadencia declarada no cambia; solo en qué segundo del minuto cae.
 * Igualarlos a 0 «por limpieza» deshace ese reparto.
 */
@Component
public class ${className} {

    private final UseCaseMediator mediator;

    public ${className}(UseCaseMediator mediator) {
        this.mediator = mediator;
    }

${methods.join('\n\n')}
}`;

  // El scheduler es un adaptador de entrada (timer): vive en infraestructura.
  return {
    path: javaPath(model, 'infrastructure.scheduling', className),
    content: javaFile(subPackage(model, 'infrastructure.scheduling'), [...imports], body)
  };
}

/**
 * El código con el que sale el choque de una guarda de CLAVE NATURAL.
 *
 * No es `IDEMPOTENCY_KEY_IN_PROGRESS`, y confundirlos no es cosmético: con esta guarda no
 * hay `IdempotencyStore`, así que no existe ninguna «clave en curso» que reproducir — lo que
 * hay es una violación de UNICIDAD, que es otra familia del catálogo y otro contrato público.
 * La nota citaba el de la carrera del almacén, y en un diseño que tiene las dos guardas a la
 * vez —una operación con clave natural y otra con almacén— eso manda al agente a lanzar el
 * `code` de OTRA operación.
 *
 * Se resuelve como lo resuelve el controller (`declaredUniquenessErrorFor`), que es el único
 * sitio donde este canónico se sintetiza por entidad y campos. Si el diseño no lo declaró se
 * nombra la FORMA en vez de inventar un literal: build no elige un `code` público por el
 * diseñador, y decirlo como hueco es lo que hace que se cierre.
 */
function naturalKeyConflict(model, operation) {
  const { entity, naturalKey } = operation.idempotency;
  const declared = declaredUniquenessErrorFor(model, FRAMEWORK_ERRORS.uniqueness, entity, naturalKey, {
    soleConstraint: true
  });
  if (declared) return `${declared.http ?? FRAMEWORK_ERRORS.uniqueness.http} ${declared.code}`;
  // Sin error declarado, el canónico de la constraint: el que pone PersistenceErrors y la puerta de keel-core da por bueno
  // (CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED calla sin 409 declarados). La nota decía «repórtalo como designGap» y el agente
  // lo reportaba como hueco del diseño sin serlo (G101, control de mailer-guard-mongo, 2026-12-10).
  const canonical = constraintErrors(model).find(
    (constraint) => constraint.entity === entity && constraint.fields?.length === naturalKey.length && naturalKey.every((field) => constraint.fields.includes(field))
  )?.code;
  return (
    `${FRAMEWORK_ERRORS.uniqueness.http} ${canonical ?? `el canónico de UNICIDAD de ${entity} sobre (${naturalKey.join(', ')})`}, el que la persistencia ` +
    'generada pone sin error declarado (no es un hueco del diseño); no reutilices el de la idempotencia, que es otra familia'
  );
}

/**
 * El constructor compacto que pone a su ESCALA los decimales escalares de entrada (DSL 2.14,
 * `adjustsInputScale` de keel-core): con `round` los redondea; con `reject` solo los rellena,
 * porque el `@Digits` del componente ya rechazó los decimales de más. Un decimal escalar se
 * aplana a `BigDecimal` y no tiene clase propia donde vivir la normalización —la de un value
 * object compuesto la pone su constructor (`value-types.js`)—, así que va en el mensaje, que es
 * el primer punto por el que pasa. Sin él, lo haría la columna al escribir, en silencio y solo
 * en el camino que persiste.
 */
/**
 * El constructor compacto del mensaje: lo que la entrada fija antes de que nadie lo lea.
 *
 *   · `constraints.scale` con `scalePolicy` — el importe se pone a su escala al entrar;
 *   · una LISTA no informada se lee como lista vacía, nunca null (contrato del cable, `list-never-null` de
 *     keel-core/gen/wire.js). Es lo que ya hacía el lector de keel-nest; aquí dependía de que el agente lo
 *     recordara al construir el agregado (corrida notification-mailer-mongo, 2026-10-08). En un PATCH la lista
 *     opcional del cuerpo es de tres estados (JsonNullable): ausente significa «no tocar», y no se toca.
 */
function compactConstructor(operation, components, fromPath, imports) {
  const lists = components.filter(
    (component) => component.list && !component.resolvedIdentity && !component.file && !isWrappedInJsonNullable(operation, component, fromPath)
  );
  const rounding = scaleRoundingLines(components, imports);
  if (lists.length === 0 && rounding.length === 0) return '';
  const header = [
    ...(rounding.length > 0 ? ['    // constraints.scale — el importe se pone a su escala al entrar (con round se redondea; con reject solo se rellena).'] : []),
    ...(lists.length > 0 ? ['    // Una lista no informada es una lista vacía, nunca null (contrato del cable).'] : [])
  ];
  const lines = [...rounding, ...lists.map((component) => `        ${component.name} = ${component.name} == null ? List.of() : ${component.name};`)];
  if (lists.length > 0) imports.add('java.util.List');
  return `

${header.join('\n')}
    public ${operation.messageClass} {
${lines.join('\n')}
    }`;
}

function scaleRoundingLines(components, imports) {
  const rounded = components.filter(
    (component) =>
      component.kind !== 'composite' && adjustsInputScale(component.numeric)
  );
  if (rounded.length > 0) imports.add('java.math.RoundingMode');
  return rounded.map((component) =>
    component.numeric.scalePolicy === 'reject'
      ? // G154 (sonda card-charges, 2026-12-12): con reject NO se redondea. Este constructor corre ANTES que Bean
        // Validation, así que redondear aquí hacía pasar a @Digits un importe con decimales de más. Solo se rellena
        // (o se quitan ceros a la derecha); el exceso lo rechaza @Digits con su 400.
        `        if (${component.name} != null && ${component.name}.stripTrailingZeros().scale() <= ${component.numeric.scale}) {
            ${component.name} = ${component.name}.setScale(${component.numeric.scale}, RoundingMode.UNNECESSARY);
        }`
      : `        if (${component.name} != null) {
            ${component.name} = ${component.name}.setScale(${component.numeric.scale}, RoundingMode.HALF_UP);
        }`
  );
}


/**
 * Qué hace el handler del barrido con un fallo al guardar una fila rescatada (G69): la carrera tal como llega a
 * application (el error del diseño, o la ConflictException con el code canónico que traduce el save que abre su
 * transacción: application no puede nombrar las excepciones de Spring) y con qué se registra el resto. La regla es
 * neutral: keel-core/gen/rescue-notes.js.
 */
/**
 * El conflicto de versión tal como llega a un handler despachado SIN transacción (el barrido y el rescate): el save abre
 * la suya y lo traduce al error del diseño (G85/G86, control de la sonda stock-reservation). La excepción de Spring no
 * llega ahí, y nombrarla hacía que la aplicación importara Spring y no capturara nada.
 */
function sweepConflict(model) {
  const { declared, code } = rescueConflict(model);
  return declared ? `una ${declared.exceptionClass}` : `una ConflictException con getCode() "${code}"`;
}

function rescueNote(model) {
  const { declared, code } = rescueConflict(model);
  return rescueFailureNote({
    code,
    conflict: declared ? `una ${declared.exceptionClass}` : `una ConflictException con getCode() "${code}"`,
    logWith: 'con un Logger de slf4j (LoggerFactory.getLogger)'
  });
}
