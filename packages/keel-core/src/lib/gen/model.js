// Construye el modelo intermedio del scaffolding: un contexto plano derivado
// mecánicamente del diseño (manifest + capas parseadas). Los generadores solo renderizan
// este modelo; aquí vive toda la interpretación del DSL.
//
// NEUTRAL (keel-core/gen): la interpretación es la misma para cualquier generador, y por eso
// dos servidores del mismo diseño —el de keel-spring y el de keel-nest— nacen del mismo modelo.
// Lo que depende del lenguaje (tipos, imports, anotaciones, inicializadores, los textos que
// nombran el framework) lo pone la PROYECCIÓN que cada generador le pasa a `buildModel`; la de
// referencia es `keel-spring/src/lib/java-projection.js`. Los comentarios de abajo cuentan a
// menudo cómo lo consume keel-spring, que es la implementación de referencia.

import { admittedPublishers } from './subscription-publishers.js';
import { emulationWarning, identityProvider } from './identity-providers.js';
import { identityClaimDemands } from './identity-support.js';
import { collectPayments } from './payments-model.js';
import {
  pascalCase,
  camelCase,
  kebabCase,
  snakeCase,
  screamingSnake,
  pluralize,
  brokerSafeName
} from './naming.js';
import { resolveType, isTextual } from './types.js';
import { FORMAT_TEXT_BASES, validationRules, elementValidationRules } from './constraints.js';
import { DATABASES, caseSensitiveCollationFor } from './infra-catalog.js';
import {
  DEFAULT_UNANSWERED_AFTER_SECONDS,
  RECONCILIATION_BATCH_SIZE,
  reconciliationClaimTimeoutMs,
  reconciliationParameters
} from './reconciliation-stores.js';
import { assertProjection } from './projection.js';
import { attachQueryFinders } from './query-filters.js';
import { readScopesOfLayers, readScopeOfOperation, isOptionalAuth } from './read-scope.js';
import { guardedByNaturalKey } from './natural-key-guard.js';
import { domainGuardKind } from './domain-guard.js';
import { historyShape } from './history.js';
import { resolvedChecks, boundGuards, invariantPlan, guardsAggregate } from './entity-checks.js';
import { computedSpec } from './computed.js';
import { uniqueFields } from './relational.js';
import { attachClaimedTransitions } from './claimed-transitions.js';
import { ignoredRetryNotFoundWarnings } from './dead-letter.js';

const CRUD_PREFIXES = ['create', 'get', 'list', 'update', 'delete'];

// La proyección del lenguaje destino durante una llamada a buildModel. Es estado de módulo y no
// un parámetro de cada función porque la piden decenas de puntos repartidos por la
// interpretación, y buildModel es síncrona: no hay dos llamadas entrelazadas. Se restaura al
// salir, también si la interpretación lanza.
let P = null;

// Base de rutas del servicio: el basePath del diseño (o /api/<servicio>) más la
// versión. Si el diseño ya versiona el basePath (/api/v1, /api/v2) se respeta
// tal cual: volver a añadir /v1 produciría /api/v1/v1 en los @RequestMapping y
// en los matchers de seguridad a la vez.
export function versionedRouteBase(basePath, serviceName) {
  const base = basePath ?? `/api/${kebabCase(serviceName)}`;
  return /\/v\d+$/.test(base) ? base : `${base}/v1`;
}

/**
 * Interpreta el diseño. `projection` dice cómo se escribe cada campo en el lenguaje destino (la
 * de keel-spring es `java-projection.js`); el resto del modelo no depende de él. Es obligatoria y
 * se comprueba entera al entrar (keel-core/gen/projection.js): un modelo sin lenguaje no tiene
 * nada que renderizar.
 */
export function buildModel({ manifest, layers, stack = null, projection }) {
  assertProjection(projection);
  const previous = P;
  P = projection;
  try {
    return interpret({ manifest, layers, stack });
  } finally {
    P = previous;
  }
}

function interpret({ manifest, layers, stack = null }) {
  const warnings = [];
  const domain = layers.domain ?? { entities: {} };
  const domainTypes = domain.types ?? {};
  const persistence = layers.persistence ?? null;
  const hasPersistence = Boolean(persistence);
  // Modelo de persistencia que gobierna el scaffolding. Se lee del catálogo y no
  // del diseño para que haya UNA fuente: el motor elegido y el modelo declarado no
  // pueden discrepar, porque el cuestionario solo ofrece motores del modelo que el
  // diseño declara. Sin persistencia da igual el valor: nadie lo consulta.
  const persistenceKind = DATABASES[stack?.database]?.kind ?? 'relational';

  const service = buildService(manifest, stack);
  service.basePath = layers.api?.basePath ?? null;
  const layersPresent = {
    api: Boolean(layers.api),
    persistence: hasPersistence,
    messaging: Boolean(layers.messaging),
    security: Boolean(layers.security),
    httpClients: Boolean(layers['http-clients']),
    dependencies: Boolean(layers.dependencies),
    storage: Boolean(layers.storage),
    mail: Boolean(layers.mail),
    payments: Boolean(layers.payments)
  };

  const enums = collectEnums(domain, layers['http-clients'], warnings, layers);
  const inlineEnumName = buildInlineEnumIndex(enums);
  const valueObjects = collectValueObjects(domainTypes, domainTypes, inlineEnumName, hasPersistence);
  const formatTypes = collectFormatTypes(domainTypes);
  const entities = collectEntities(domain, persistence, domainTypes, inlineEnumName, hasPersistence, warnings, stack);
  attachTransitionExecutors(entities, layers['use-cases']?.operations ?? {});
  // Lo que registra el historial de cada raíz que lo lleva (DSL 2.29): rutas del contrato, hijas y rutas personales.
  for (const entity of entities) entity.historyShape = entity.history ? historyShape(layers, entity.name) : null;

  // Un VO usado en un campo colección (list) de una entidad persistida necesita
  // su espejo @Embeddable (XxxJpa): @ElementCollection<List<XxxJpa>>. Se marca
  // aquí, cuando ya conocemos entidades y VOs, y lo consumen embeddables.js y la Jpa.
  if (hasPersistence) {
    const collectionVoNames = new Set();
    for (const entity of entities) {
      if (!entity.persisted) continue;
      for (const field of entity.fields) {
        if (field.list && field.kind === 'composite') collectionVoNames.add(field.elementJavaType);
      }
    }
    for (const vo of valueObjects) vo.usedInCollection = collectionVoNames.has(vo.name);
  }
  const { services, errors } = collectOperations(layers, domainTypes, inlineEnumName, service, warnings, persistenceKind, entities);
  deriveFilterFolds(services, entities, warnings);
  derivePatchNotNull(services, entities);
  // La lectura acotada de cada query (DSL 2.27, `reads`), antes del finder: el predicado es un criterio más del finder.
  const readPlan = readScopesOfLayers(layers);
  for (const group of services) {
    for (const operation of group.operations) {
      operation.readScope = readScopeOfOperation(readPlan, operation.name);
      // `level: optional` (R3c): sin token entra anónima y el campo de la identidad llega vacío.
      operation.optionalAuth = isOptionalAuth(layers, operation.name);
    }
  }
  // El finder de cada búsqueda con todos sus inputs enlazados (DSL 2.22), después de las sombras de los filtros.
  attachQueryFinders({ services, entities, valueObjects, persistence: hasPersistence });
  // DTOs de las entidades hijas proyectadas en algún payload de salida.
  const childDtos = collectChildDtos(layers, services, domainTypes, inlineEnumName, warnings);
  // DTOs de referencia de las relaciones que el diseño marca con embed.
  // Y las variantes recortadas cuando las operaciones embeben la misma raíz con recortes distintos.
  const { refDtos, refVariants } = collectRefDtos(layers, services, domainTypes, inlineEnumName, childDtos, warnings);
  const events = collectEvents(layers, services, service, domainTypes, inlineEnumName, warnings, stack);
  // Garantía de entrega declarada en el diseño: decide cómo se materializa la
  // publicación (outbox transaccional vs. envío directo tras commit).
  const channels = layers.messaging ? collectChannels(layers, service, stack) : null;
  const messaging = layers.messaging
    ? {
        reliability: layers.messaging.publishing?.reliability ?? 'best-effort',
        // Destinos a purgar entre flujos, y el subconjunto que publica el servicio.
        channels: channels.all,
        publishChannels: channels.publish,
        // Topología FÍSICA de la publicación: un solo destino por servicio con una
        // routing key por evento (mapping.md § messaging). El canal del diseño es
        // una agrupación lógica, NO el nombre del topic: quien sondee el broker
        // tiene que leer `destination` y discriminar por evento.
        destinationDefault: channels.destinationDefault,
        destinationEnv: 'MESSAGING_DESTINATION',
        eventTypesByChannel: channels.eventTypesByChannel
      }
    : null;
  classifyClaims(services, entities, layers, warnings, service);
  // Lo que un reclamo de cola ya transiciona no lo ejecuta ningún método semántico (G68).
  classifyGuardClaims(services, entities, layers);
  // Después de la guarda: su reclamo también aplica una transición (G93).
  attachClaimedTransitions(entities, services);
  const subscriptions = collectSubscriptions(layers, services, domainTypes, inlineEnumName, warnings, stack, service);
  const pagination = layers.api?.pagination ?? null;

  // Base de rutas versionada (estilo del prototipo de referencia): el basePath
  // del diseño (o /api/<servicio>) + /v1, puesta en el @RequestMapping de cada
  // controller (no en server.servlet.context-path).
  // `concurrency` (DSL 2.25) tal cual lo escribe el diseño; lo interpreta conditional-writes.js.
  const api = {
    routeBase: versionedRouteBase(layers.api?.basePath, service.name),
    concurrency: layers.api?.concurrency ?? null
  };

  // Política de auditoría del diseño. La consumen persistence-entities (qué lleva
  // AuditableEntity) y auditing (si hace falta el AuditorAware que puebla la autoría).
  const audit = auditPolicies(persistence);

  const security = collectSecurity(layers, services, api.routeBase, warnings);
  // Las lecturas acotadas (DSL 2.27), las mismas que lleva cada operación en `readScope`.
  if (security) security.readScopes = readPlan.reads;
  // Qué se emula en local con Cognito, dicho ANTES de que nadie lea una matriz en
  // verde. No va en supported-features.js porque aquello corre antes de conocer el
  // stack: allí solo se sabe qué declara el diseño, y esto depende del proveedor
  // elegido en el cuestionario.
  const emulation = emulationWarning(stack?.auth, identityProvider(stack?.auth).skill ? P.messages.providerSkill(stack.auth) : null);
  if (emulation && (security?.protocol === 'oidc' || security?.protocol === 'jwt')) warnings.push(emulation);
  const httpClients = collectHttpClients(layers, domainTypes, inlineEnumName, warnings);
  const storage = collectStorage(layers);
  const mail = collectMail(layers);
  const payments = collectPayments(layers, stack, services, entities, warnings, P);
  // El umbral del barrido enlazado a un parámetro (DSL 2.33), resuelto como el de un rescate: su clave deja de emitirse.
  if (payments) payments.reconciliation.unansweredParameter = stalledParameter(payments.reconciliation.unansweredAfter, service);

  const hasFileUploads = services.some((group) => group.operations.some((operation) => operation.multipart));

  // Dependencias con otros servidores. Va al final: sintetiza entidades, clientes
  // y suscripciones ya resueltos, y les cuelga los retro-enlaces que consumen los scaffolds.
  const dependencies = collectDependencies(
    layers,
    entities,
    httpClients,
    subscriptions,
    errors,
    events,
    services,
    warnings,
    service
  );

  // Los `need` que el diseño expone (`exposedAs`) pasan a ser un campo más de la
  // respuesta de cada operación que los usa. Va después de collectDependencies porque
  // es quien resuelve la forma del dato, y después de los refDtos porque es el mismo
  // tipo de campo: uno que NO se deriva de la entidad y que por eso tiene que entrar
  // al mapper por parámetro (ver mappers.js).
  const needDtos = collectNeedDtos(layers, dependencies, services, domainTypes, inlineEnumName, warnings);

  // Qué reloj estampa cada reclamo en su propio UPDATE. Va aquí y no en `classifyClaims`
  // porque necesita el reclamo de RECONCILIACIÓN, que lo resuelve `collectDependencies`.
  stampClaimClocks(services);

  const model = { service, layersPresent, persistenceKind, enums, valueObjects, formatTypes, entities, services, errors, childDtos, refDtos, refVariants, needDtos, hasFileUploads, events, messaging, subscriptions, pagination, api, audit, security, httpClients, dependencies, storage, mail, payments, warnings };
  // G72: el retryNotFound: true que el destino compartido anula en este broker se dice, no se descarta en silencio.
  warnings.push(...ignoredRetryNotFoundWarnings(model, stack?.broker));
  return model;
}

// El DTO de un dato ajeno expuesto, y su campo en la respuesta.
//
// La forma sale de donde ya está declarada —`response.fields` de la llamada con
// on-demand, la entidad réplica con replicated—, nunca de `dependencies`: declararla
// dos veces es invitar a que diverjan, y la que manda es la del proveedor.
//
// El campo es SIEMPRE opcional en el contrato. La llamada puede declarar `fallback` y
// la réplica `onMiss: degrade`: el propio diseño ya dice que el dato puede faltar, así
// que presentarlo como obligatorio prometería lo que él mismo desmiente.
function collectNeedDtos(layers, dependencies, services, domainTypes, inlineEnumName, warnings) {
  if (!dependencies) return [];
  const domainEntities = layers.domain?.entities ?? {};
  const built = [];
  const seen = new Map(); // dtoName → fields ya resueltos
  const opByName = new Map();
  for (const group of services ?? []) {
    for (const operation of group.operations) opByName.set(operation.name, operation);
  }

  // El campo se inyecta AQUÍ y no en payloadFields porque no sale de la entidad: sale
  // de la capa dependencies, que se resuelve al final. Y se inyecta solo si el DTO se
  // llegó a construir — un campo cuyo tipo no existe no compila.
  const expose = (need, fields) => {
    for (const opName of need.usedBy) {
      const operation = opByName.get(opName);
      if (!operation?.responseDto) continue;
      if (operation.responseDto.fields.some((field) => field.name === need.exposedAs)) continue;
      operation.responseDto.fields.push({
        name: need.exposedAs,
        ...P.namedType(need.dtoName),
        kind: 'needDto',
        need: need.name,
        needFields: fields
      });
    }
  };

  for (const dependency of dependencies) {
    for (const need of dependency.needs ?? []) {
      if (!need.exposedAs) continue;
      if (seen.has(need.dtoName)) {
        expose(need, seen.get(need.dtoName));
        continue;
      }

      let fields = [];
      if (need.strategy === 'replicated' && need.replica?.entity) {
        // La copia local ya es una entidad de dominio: se proyecta como cualquier otra.
        if (!domainEntities[need.replica.entity]) continue;
        fields = payloadFields(need.replica.entity, { entity: need.replica.entity }, {
          direction: 'output',
          domainEntities,
          domainTypes,
          inlineEnumName,
          relations: null,
          warnings
        });
      } else {
        fields = need.fetch?.responseFields ?? [];
      }

      // Un DTO sin campos no se puede renderizar (un record vacío no tiene sentido) y
      // además significa que el contrato del que sale no está tipado: el agente tiene
      // que completarlo antes, y avisarlo aquí es más barato que un error de compilación.
      if (fields.length === 0) {
        warnings.push(
          `Necesidad '${dependency.id}.${need.name}' (dependencies): declara exposedAs pero su origen no tiene campos tipados; el agente tiene que completar el contrato antes de poder exponerlo.`
        );
        continue;
      }
      seen.set(need.dtoName, fields);
      built.push({ name: need.dtoName, fields });
      expose(need, fields);
    }
  }
  return built;
}

function buildService(manifest, stack) {
  const meta = manifest?.service ?? {};
  const name = meta.name ?? 'service';
  return {
    name,
    version: meta.version ?? '0.0.1',
    description: meta.description ?? '',
    domain: meta.domain ?? null,
    ...P.service(manifest, stack),
    artifactId: kebabCase(name),
    projectName: `${kebabCase(name)}-${P.projectSuffix}`,
    className: pascalCase(name),
    applicationClass: `${pascalCase(name)}Application`,
    basePath: null, // se rellena desde la capa api
    // `conventions.nulls: omit` (DSL 2.14): un campo sin valor no viaja en respuestas ni en
    // payloads de evento. Por CLASE y no en el ObjectMapper: el global movería también el
    // cuerpo de error, que tiene forma fija (ver config.js).
    omitNulls: manifest?.conventions?.nulls === 'omit',
    // `parameters` del manifiesto: los parámetros de DESPLIEGUE del servicio. Se resuelven
    // aquí y no en el emisor porque de ellos cuelgan cuatro artefactos que tienen que decir lo
    // mismo (el fragmento de cada perfil, el record de configuración, el `.env` de deploy/ y la
    // nota del stub), y el gradiente por perfil —literal en prueba, variable con default en
    // develop, variable pelada en producción— es una sola decisión.
    parameters: Object.entries(manifest?.parameters ?? {}).map(([key, spec]) => ({
      name: key,
      key: kebabCase(key),
      envVar: `${screamingSnake(name)}_${screamingSnake(key)}`,
      type: spec.type,
      ...P.parameterType(spec.type),
      description: spec.description ?? '',
      constraints: spec.constraints ?? {},
      testValue: spec.testValue ?? spec.default ?? null,
      default: spec.default ?? null,
      requiredInProduction: spec.requiredInProduction !== false
    }))
  };
}

// ─── Enums ───────────────────────────────────────────────────────────────────

function collectEnums(domain, httpClients, warnings, layers = {}) {
  const enums = [];
  const byName = new Map();

  const add = (name, values, description, origin) => {
    const existing = byName.get(name);
    if (existing) {
      if (JSON.stringify(existing.values.map((v) => v.literal)) !== JSON.stringify(values)) {
        warnings.push(`Enum '${name}' (${origin}) colisiona con otro enum de valores distintos; revisa el diseño.`);
      }
      return existing;
    }
    const built = {
      name,
      description: description ?? null,
      values: values.map((literal) => ({ constant: screamingSnake(literal), literal }))
    };
    byName.set(name, built);
    enums.push(built);
    return built;
  };

  for (const [name, def] of Object.entries(domain.types ?? {})) {
    if (def?.values) add(name, def.values, def.description, 'types');
  }

  const addInline = (ownerName, fields) => {
    for (const [fieldName, field] of Object.entries(fields ?? {})) {
      if (field?.type === 'enum' && Array.isArray(field.values)) {
        const built = add(`${ownerName}${pascalCase(fieldName)}`, field.values, field.description, `${ownerName}.${fieldName}`);
        built.inlineOf = built.inlineOf ?? `${ownerName}.${fieldName}`;
      }
    }
  };

  for (const [name, def] of Object.entries(domain.types ?? {})) {
    if (def?.fields) addInline(name, def.fields);
  }
  for (const [name, def] of Object.entries(domain.entities ?? {})) {
    addInline(name, def.fields);
  }

  // Enums inline en requests/responses estructurados de http-clients: deben
  // existir como clase para que los records generados compilen.
  for (const client of Object.values(httpClients?.clients ?? {})) {
    for (const [callName, call] of Object.entries(client.calls ?? {})) {
      const requestOwner = `${pascalCase(callName)}Request`;
      for (const section of ['pathParams', 'queryParams', 'headers', 'body']) {
        addInline(requestOwner, call.request?.[section]);
      }
      addInline(`${pascalCase(callName)}Response`, call.response?.fields);
    }
  }

  // Enums inline en los payloads de las operaciones y de los mensajes. `payloadFields` les
  // da nombre (`<Op><Campo>`, `<Evento><Campo>`) y los commands, DTOs y eventos los importan,
  // así que tienen que existir como clase: sin esto el proyecto recién generado no compilaba
  // (corrida notifications, 2026-09-30: `ReportEmailBounceBounceType`, `SuppressAddressReason`).
  // El owner es el MISMO que usa `payloadFields`; una entrada derivada de entidad
  // (`{ entity: X }`) ya está cubierta arriba.
  for (const [opName, op] of Object.entries(layers['use-cases']?.operations ?? {})) {
    for (const payload of [op?.input, op?.output]) {
      if (payload && typeof payload === 'object' && payload.fields) addInline(pascalCase(opName), payload.fields);
    }
  }
  for (const [name, def] of Object.entries(layers.messaging?.publishing?.events ?? {})) {
    addInline(pascalCase(name), def?.payload);
  }
  for (const [name, def] of Object.entries(layers.messaging?.subscriptions ?? {})) {
    addInline(pascalCase(name), def?.payload);
  }

  return enums;
}

// Índice (owner, campo) → nombre del enum generado para campos enum inline.
function buildInlineEnumIndex(enums) {
  const index = new Map();
  for (const e of enums) {
    if (e.inlineOf) index.set(e.inlineOf, e.name);
  }
  return (ownerName, fieldName) => index.get(`${ownerName}.${fieldName}`) ?? `${ownerName}${pascalCase(fieldName)}`;
}

// ─── Campos ──────────────────────────────────────────────────────────────────

// Resuelve un campo del diseño al contexto que necesitan los renders. Qué es el campo lo decide
// aquí el modelo; cómo se escribe (tipo, imports, anotaciones, inicialización) lo pone la
// proyección del lenguaje.
function resolveField(ownerName, fieldName, field, domainTypes, inlineEnumName, { persisted, collation = null }) {
  let resolved;
  if (field.type === 'enum') {
    resolved = { kind: 'enum', name: inlineEnumName(ownerName, fieldName), constraints: {} };
  } else {
    resolved = resolveType(field.type, domainTypes);
  }

  // Campo colección (DSL 2.1 list): la proyección envuelve el tipo del elemento en la
  // colección del lenguaje. Todo render interpola el tipo del campo, así que basta con aquí.
  const isList = Boolean(field.list);

  // `compare` (DSL 2.14): cómo se comparan dos textos de este campo. Un campo que pliega
  // mayúsculas (y acentos) lleva una columna SOMBRA con el valor plegado, que es donde vive
  // su unicidad y contra la que se filtra (persistence-members.js § folded).
  const compare = field.compare ?? 'exact';
  // La cota del texto, la conserve o no el campo: la sombra de un FILTRO (`deriveFilterFolds`) se decide después,
  // cuando ya se conocen las queries, y necesita la misma cota que tendría la del campo.
  const textMaxLength = !isList && isTextual(resolved) ? ({ ...resolved.constraints, ...(field.constraints ?? {}) }.maxLength ?? null) : null;
  const fold =
    compare !== 'exact' && !isList && isTextual(resolved)
      ? {
          accents: compare === 'ignore-case-accents',
          maxLength: textMaxLength,
          // El nombre de la sombra vive AQUÍ y en ningún otro sitio: lo leen el emisor de la
          // columna (`foldedShadow`) y el orden por defecto de los listados, que tienen que
          // ordenar por la misma fuente contra la que filtran.
          shadow: `${fieldName}Normalized`
        }
      : null;

  return {
    name: fieldName,
    ...P.fieldType(resolved, { list: isList }),
    list: isList,
    compare,
    fold,
    textMaxLength,
    // La sombra que pide un filtro y no el campo: la pone `deriveFilterFolds`.
    filterFold: null,
    // Cómo casa un filtro de texto (solo en el input de una query; crossrefs lo exige).
    match: field.match ?? 'exact',
    // Qué restringe este input de una query cuando no se llama como el campo (DSL 2.22): lo lee query-filters.js.
    filter: field.filter ? { field: field.filter.field, op: field.filter.op } : null,
    // La búsqueda libre de este input (DSL 2.32, D13): un OR de `match` sobre los campos de `over`, con un solo `compare`.
    search: Array.isArray(field.search?.over) ? { over: [...field.search.over], match: field.search.match ?? 'contains', compare: field.search.compare ?? 'exact' } : null,
    ...P.elementType(resolved),
    kind: resolved.kind,
    base: resolved.base ?? null,
    // El nombre del tipo TAL COMO lo escribe el diseño (`SKU`, `Email`), que
    // `resolved` ya no conserva porque lo ha aplanado a su primitivo. Solo lo usa
    // la nota del command cuando build deja fuera el formato heredado del tipo:
    // sin el nombre, la nota no dice a qué declaración ir a mirar.
    typeName: typeof field.type === 'string' ? field.type : null,
    // La clase generada que nombra el campo cuando es un enum o un value object compuesto (la del
    // elemento, si es lista), SIN la proyección de por medio: el esquema relacional
    // (relational.js) la necesita para encontrar su value object o su enum, y no puede leer el
    // nombre de la propiedad de tipo de un lenguaje. Un enum inline no tiene `typeName` propio.
    namedType: resolved.name ?? null,
    // Bucket lógico de un campo `file`. Sin él, aguas abajo nadie puede decidir
    // por visibilidad: el DTO de salida de un bucket público expone la URL y el
    // de uno privado la key, y esa decisión se toma en el mapper.
    bucket: field.bucket ?? null,
    isId: Boolean(field.id),
    required: Boolean(field.required),
    unique: Boolean(field.unique),
    generated: Boolean(field.generated),
    computed: field.computed ?? null,
    sensitive: Boolean(field.sensitive),
    // Dato personal del titular (DSL 2.28): ningún log ni traza lo lleva, y una retención con anonymize lo vacía.
    personal: Boolean(field.personal),
    // Nombre real en el cable cuando la fuente externa no usa el nombre del DSL.
    wireName: field.wireName && field.wireName !== fieldName ? field.wireName : null,
    description: field.description ?? null,
    // Las reglas de entrada como DATOS, sin pasar por la proyección (que las escribe en su lenguaje: anotaciones de
    // Bean Validation en keel-spring). Las lee el contrato formal (gen/openapi.js), el mismo en los dos generadores.
    inputRules: validationRules(field, resolved, { input: true, honourDefault: true }),
    elementInputRules: elementValidationRules(field, resolved),
    // La collation de una columna ÚNICA exacta en un motor que pliega (G124): la lee orderCollationWork para avisar a una
    // base desplegada con otra. La proyección la escribe en su lenguaje; esta es la neutral.
    uniqueCollation: collation,
    ...P.fieldDetails(field, resolved, { fieldName, isList, persisted, collation })
  };
}

// ─── La sombra plegada de un FILTRO ──────────────────────────────────────────
//
// Un filtro de query puede pedir `compare: ignore-case[-accents]` sobre un campo de la entidad que no lo declara
// (`listProducts.name` frente a `Product.name`): el campo se compara exacto —su unicidad, su orden— y solo ese
// filtro pliega. Hasta aquí build no emitía nada y cada generador lo resolvía distinto: el agente de keel-spring
// escribía a mano la columna `name_normalized`, y el de keel-nest plegaba en la consulta (`translate(lower(…))`),
// que es una función de plegado distinta de la que estampa `TextFold` — el mismo listado podía devolver filas
// distintas en los dos servidores (corridas de catalog, 2026-10-10 y 2026-10-11).
//
// Ahora el campo lleva `filterFold`, con la misma forma que `fold`, y la columna se emite y se estampa igual. Lo que
// NO hace es lo que hace `fold`: no lleva la unicidad del campo, no la usan los finders por clave y no cambia el
// orden (`foldedShadow` la marca `filterOnly`). Dos filtros que pidan plegados distintos sobre el mismo campo no
// caben en una sola columna: entonces no se emite ninguna y se avisa.
function deriveFilterFolds(services, entities, warnings) {
  const wanted = new Map();
  for (const group of services) {
    const entity = entities.find((candidate) => candidate.name === group.entity);
    if (!entity?.persisted) continue;
    for (const operation of group.operations) {
      if (operation.kind !== 'query') continue;
      for (const input of operation.bodyFields ?? []) {
        // La búsqueda libre (2.32, D13) pliega con su `compare` CADA campo de `over`; un subcampo de value object no
        // tiene sombra (como el `filter` sobre uno), y el finder lo dice.
        const compare = input.search?.compare ?? input.compare ?? 'exact';
        if (compare === 'exact') continue;
        // El campo que el filtro restringe: el que nombra `filter` (2.22) o, sin él, el que se llama como el input.
        const targets = input.search
          ? input.search.over.filter((path) => !path.includes('.'))
          : [input.filter && !input.filter.field.includes('.') ? input.filter.field : input.name];
        for (const target of targets) {
          const field = entity.fields.find((candidate) => candidate.name === target);
          if (!field || field.fold || field.list || !isTextual(field)) continue;
          const key = `${entity.name}.${field.name}`;
          const entry = wanted.get(key) ?? { field, accents: new Set(), operations: [] };
          entry.accents.add(compare === 'ignore-case-accents');
          if (!entry.operations.includes(operation.name)) entry.operations.push(operation.name);
          wanted.set(key, entry);
        }
      }
    }
  }
  for (const [key, { field, accents, operations }] of wanted) {
    if (accents.size > 1) {
      warnings.push(
        `${key}: los filtros de ${operations.join(', ')} lo comparan con plegados distintos (ignore-case e ignore-case-accents); ` +
          'una sola columna sombra no sirve a los dos, así que build no emite ninguna y el plegado de esos filtros queda al agente.'
      );
      continue;
    }
    field.filterFold = { accents: [...accents][0], maxLength: field.textMaxLength, shadow: `${field.name}Normalized`, operations };
  }
}

// ─── El null de un PATCH sobre un campo que el dominio exige ─────────────────
//
// En un PATCH el opcional del cuerpo tiene tres estados: ausente conserva, presente con valor cambia y presente con
// null VACÍA (JsonNullable en keel-spring, `undefined` frente a `null` en keel-nest). Vaciar un campo `required` de la
// entidad —o la FK `<relación>Id` de una many-to-one requerida— no tiene desenlace válido: el agregado no puede quedar
// sin él. Hasta aquí ese null llegaba al handler, y cada agente lo rechazaba a mano o lo dejaba caer en el
// constructor del value object (corrida catalog-nest, 2026-10-13: la regla vivía en prosa en las tres altas).
//
// Ahora el campo lleva `patchNotNull` y los dos generadores lo rechazan a la ENTRADA con el 400 de validación
// («must not be null»), solo cuando viene: ausente sigue siendo «no tocar». El enlace es por nombre con la entidad
// del grupo, el mismo que usa `deriveFilterFolds`: no hereda cotas (eso sería inventar un contrato), solo dice que
// el null de un PATCH apunta a ESE campo, que es lo que el propio PATCH significa.
function derivePatchNotNull(services, entities) {
  const requiredOf = (entity) => {
    const required = new Set(entity.fields.filter((field) => field.required && !field.list).map((field) => field.name));
    for (const relation of entity.relations ?? []) {
      if (relation.required && relation.cardinality === 'many-to-one' && !relation.backReference) required.add(`${relation.name}Id`);
    }
    return required;
  };
  for (const group of services) {
    const groupEntity = entities.find((candidate) => candidate.name === group.entity);
    if (!groupEntity) continue;
    for (const operation of group.operations) {
      if (operation.route?.method !== 'PATCH') continue;
      const fromPath = new Set((operation.pathParams ?? []).map((param) => param.name));
      // G49 (corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): el PATCH de una HIJA
      // (`/rooms/{roomId}/bookings/{bookingId}`) modifica la hija, no la raíz del grupo: el homónimo obligatorio se
      // busca en la entidad interna del agregado cuyo `<hija>Id` va en la ruta. Con la raíz, `title` y `attendees` de
      // `Booking` no tenían homónimo en `Room` y el `null` explícito se colaba.
      const target =
        entities.find(
          (candidate) =>
            !candidate.isAggregateRoot &&
            candidate.rootEntity === groupEntity.name &&
            fromPath.has(`${candidate.name.charAt(0).toLowerCase()}${candidate.name.slice(1)}Id`)
        ) ?? groupEntity;
      const required = requiredOf(target);
      for (const field of operation.bodyFields ?? []) {
        if (field.required || field.list || field.file || field.resolvedIdentity || fromPath.has(field.name)) continue;
        if (required.has(field.name)) field.patchNotNull = true;
      }
    }
  }
}

// ─── Formato de los value types ESCALARES ────────────────────────────────────
//
// Un value type compuesto tiene clase propia y su constructor compacto hace cumplir
// el `pattern` (value-types.js § patternGuards). Uno ESCALAR se aplana a su primitivo
// y no tiene dónde: el DTO de entrada deja caer el formato a propósito —describe el
// valor ya normalizado y Bean Validation corre antes de que el handler normalice—, y
// si nadie lo recoge después, el formato no se comprueba en ningún sitio. Esto es el
// «después»: una clase por tipo, con la regex del diseño escrita UNA vez.

function collectFormatTypes(domainTypes) {
  const formatTypes = [];
  for (const [name, def] of Object.entries(domainTypes ?? {})) {
    // Solo escalares: `values` es un enum y `fields` un compuesto, y los dos ya
    // tienen su propio punto de cumplimiento.
    if (!def?.base || def.values || def.fields) continue;
    // Un `pattern` solo se puede hacer cumplir sobre texto: los bases que no se
    // aplanan a String no llegan aquí ni aunque el diseño declare uno.
    if (!FORMAT_TEXT_BASES.has(def.base)) continue;
    const pattern = def.constraints?.pattern ?? null;
    // Sin `pattern` no hay nada que comprobar aquí: `minLength`/`maxLength` los emite
    // Bean Validation como @Size en el DTO de entrada, así que una clase para ellos no
    // distinguiría «cumple» de «no mira».
    //
    // OJO con lo que esto NO dice. Es cierto del MECANISMO —una cota declarada sobre el campo
    // del input llega al DTO— y falso de una forma concreta del DSL: un `input: { fields: … }`
    // que redeclara el campo sin repetir la cota no hereda nada del dominio, así que ahí no hay
    // @Size que emitir. Eso no se arregla aquí (heredar por nombre sería inventar un enlace que
    // el diseño no declara): lo avisa `crossrefs.js` en el workspace, antes de generar.
    if (!pattern) continue;
    formatTypes.push({
      name,
      className: `${name}Format`,
      base: def.base,
      pattern,
      description: def.description ?? null
    });
  }
  return formatTypes;
}

// ─── Value objects compuestos ────────────────────────────────────────────────

function collectValueObjects(types, domainTypes, inlineEnumName, hasPersistence) {
  const valueObjects = [];
  for (const [name, def] of Object.entries(types ?? {})) {
    if (!def?.fields) continue;
    valueObjects.push({
      name,
      description: def.description ?? null,
      // `persisted` sigue al diseño y no es siempre false: un VO usado en una
      // colección se materializa como @Embeddable con columnas propias
      // (embeddables.js), y sin esto sus campos salen sin `length` ni `nullable`
      // —las constraints del value type no llegan al DDL de la tabla de elementos—.
      // Cuando el VO se aplana con prefijo en la entidad, quien manda es `subs[]`
      // de persistence-members.js y estas columnas no se consultan.
      fields: Object.entries(def.fields).map(([fieldName, field]) =>
        resolveField(name, fieldName, field, domainTypes, inlineEnumName, { persisted: hasPersistence })
      ),
      embeddable: hasPersistence
    });
  }
  return valueObjects;
}

// ─── Entidades ───────────────────────────────────────────────────────────────

// Índice entidad interna → su agregado y su raíz, derivado de domain.aggregates.
// Es lo que permite distinguir una entidad hija (parte del agregado, se mapea y
// se proyecta anidada) de una referencia a otro agregado (solo su id).
export function aggregateIndex(domain) {
  const internalOf = new Map();
  for (const [aggName, agg] of Object.entries(domain.aggregates ?? {})) {
    for (const inner of agg.entities ?? []) internalOf.set(inner, { aggregate: aggName, root: agg.root });
  }
  return internalOf;
}

// Clasifica una relación del diseño desde la entidad que la declara:
// - internal: entidad hija del mismo agregado (con backReference si apunta a su padre)
// - external: otro agregado, representado por su id
// - unsupported: colección hacia otro agregado, que el scaffolding no modela
function classifyRelation(entityName, rel, internalOf, hasPersistence) {
  const targetInternal = internalOf.get(rel.entity);
  const sameAggregate =
    (targetInternal && (targetInternal.root === entityName || internalOf.get(entityName)?.aggregate === targetInternal.aggregate)) ||
    internalOf.get(entityName)?.root === rel.entity;

  if (sameAggregate || !hasPersistence) {
    // El padre de una entidad interna NO es necesariamente la raíz del agregado:
    // en Raíz → Hija → Nieta, la nieta apunta a la hija. Mirar solo a la raíz
    // dejaba la relación intermedia sin back-reference, y entonces el padre emite
    // un @OneToMany unidireccional con su propio @JoinColumn mientras el hijo
    // conserva el suyo — DOS columnas de FK físicas para una sola relación, cada
    // una rellenada por un lado distinto del mapeo.
    const self = internalOf.get(entityName);
    const pointsAtOwnParent =
      Boolean(self) && (rel.entity === self.root || internalOf.get(rel.entity)?.aggregate === self.aggregate);
    const backReference =
      pointsAtOwnParent && (rel.cardinality === 'many-to-one' || rel.cardinality === 'one-to-one');
    return { kind: 'internal', backReference };
  }
  if (rel.cardinality === 'many-to-one' || rel.cardinality === 'one-to-one') return { kind: 'external', backReference: false };
  return { kind: 'unsupported', backReference: false };
}

// Política de concurrencia optimista (persistence.consistency.optimisticLocking).
// El default es 'all' — toda raíz de agregado protegida — porque perder una
// escritura en silencio es el fallo caro; 'none' es una decisión explícita del
// diseño ("último escritor gana") y 'declared' delega en el campo reservado
// lockVersion, entidad a entidad.
export function locksEntity(policy, isAggregateRoot, declaresLockVersion) {
  if (!isAggregateRoot) return false;
  if (policy === 'none') return false;
  if (policy === 'declared') return declaresLockVersion;
  return true;
}

// Auditoría (persistence.audit), dos ejes independientes con el mismo enum que el
// bloqueo optimista. Los defectos son los del schema: registrar CUÁNDO cambió una
// fila es sano por defecto ('all'); registrar QUIÉN exige capa security, así que
// se pide explícitamente ('none'). `keel validate` ya garantiza que los campos
// reservados solo aparezcan con 'declared', de modo que aquí no hay que arbitrar
// entre la política y lo que el dominio nombra.
const AUDIT_FIELDS = {
  timestamps: ['createdAt', 'updatedAt'],
  authorship: ['createdBy', 'updatedBy']
};

export function auditPolicies(persistence) {
  return {
    timestamps: persistence?.audit?.timestamps ?? 'all',
    authorship: persistence?.audit?.authorship ?? 'none',
    // Las raíces con historial de cambios consultable (DSL 2.29): un eje aparte, no una política de columnas.
    history: [...(persistence?.audit?.history ?? [])]
  };
}

// Política EFECTIVA de un eje para una entidad concreta: 'all' la lleva por
// herencia de AuditableEntity (columna invisible al contrato), 'declared' solo si
// esta entidad nombra alguno de los campos reservados (y entonces el campo es del
// dominio, proyectable en un output).
function auditsEntity(policy, persisted, fieldNames, axis) {
  if (!persisted || policy === 'none') return 'none';
  if (policy === 'declared') return AUDIT_FIELDS[axis].some((name) => fieldNames.has(name)) ? 'declared' : 'none';
  return 'all';
}

function collectEntities(domain, persistence, domainTypes, inlineEnumName, hasPersistence, warnings, stack = null) {
  // La collation solo la necesita el motor que PLIEGA mayúsculas; en los demás es null y las
  // columnas salen exactamente como antes (ver stack-catalog.js § Collation de las columnas únicas).
  const collation = caseSensitiveCollationFor(stack?.database);
  const aggregates = domain.aggregates ?? {};
  const internalOf = aggregateIndex(domain);
  const lockingPolicy = persistence?.consistency?.optimisticLocking ?? 'all';
  const auditPolicy = auditPolicies(persistence);

  const entities = [];
  for (const [name, def] of Object.entries(domain.entities ?? {})) {
    const persisted = hasPersistence && (persistence?.entities?.[name]?.persisted ?? true);
    const persistenceMeta = persistence?.entities?.[name] ?? {};
    // Qué campos participan en una constraint ÚNICA: la clave natural entera —cada una de sus
    // columnas— más los `unique` sueltos. Se calcula ANTES de resolver los campos porque decide
    // cómo sale su `@Column`: en un motor que pliega mayúsculas, una columna única sin collation
    // sensible da una garantía DISTINTA de la que el diseño declaró, y en silencio.
    const uniqueNames = new Set([
      ...(def.naturalKey ?? persistence?.entities?.[name]?.naturalKey ?? []),
      ...Object.entries(def.fields ?? {})
        .filter(([, field]) => field?.unique)
        .map(([fieldName]) => fieldName)
    ]);
    const fields = Object.entries(def.fields ?? {}).map(([fieldName, field]) =>
      resolveField(name, fieldName, field, domainTypes, inlineEnumName, {
        persisted,
        // Un campo que PLIEGA (compare: ignore-case…) no lleva la collation sensible: su
        // unicidad no vive en esta columna sino en la sombra plegada, y forzarla aquí sería
        // decir con la columna lo contrario de lo que el diseño declaró.
        collation: persisted && uniqueNames.has(fieldName) && (field?.compare ?? 'exact') === 'exact' ? collation : null
      })
    );
    // El derivado estructurado (DSL 2.31), resuelto: lo calcula la entidad y lo persiste el save (gen/computed.js).
    for (const field of fields) field.computedSpec = computedSpec(domain, name, field.name);
    const fieldNames = new Set(fields.map((field) => field.name));

    const relations = [];
    for (const [relName, rel] of Object.entries(def.relations ?? {})) {
      // La back-reference (hija → raíz de su agregado) es la FK del lado dueño en
      // JPA, pero no un miembro del modelo de dominio (el agregado ya es el
      // contexto) y sobre todo no puede entrar en el mapeo: toJpa(hija) →
      // toJpa(raíz) → toJpa(hija) es recursión infinita.
      const { kind, backReference } = classifyRelation(name, rel, internalOf, hasPersistence);
      if (kind === 'unsupported') {
        // Con la relación inversa en el destino, no es un hueco: la colección no es del agregado (sus filas son de la
        // otra raíz) y sale en las respuestas leída por esa FK (relationPayloadFields, inverse-collections.js).
        if (!inverseRelationOf(domain?.entities, name, rel)) {
          warnings.push(
            `Relación ${name}.${relName} (${rel.cardinality} hacia ${rel.entity}, otro agregado): no se genera campo; el agente debe modelarla.`
          );
        }
        continue;
      }
      relations.push({
        name: relName,
        entity: rel.entity,
        cardinality: rel.cardinality,
        required: Boolean(rel.required),
        internal: kind === 'internal',
        backReference
      });
    }

    // `lockVersion` es el campo que build reserva para el @Version de JPA en toda
    // raíz de agregado: es un valor opaco de infraestructura, distinto de un
    // `version` que el diseño declare (contador de dominio que viaja en la API y en
    // los eventos, y que incrementa el agregado). Si el diseño usa ese nombre,
    // generar el propio duplicaría campo y accesores — no compila: se avisa y se
    // deja el declarado, que pasa a portar el bloqueo optimista.
    const declaresLockVersion = fields.some((f) => f.name === 'lockVersion');
    // Con la política 'declared' el diseño usa ese campo a propósito: es la forma
    // de decir "esta raíz sí protege la concurrencia", y avisar sobraría.
    if (declaresLockVersion && !internalOf.has(name) && lockingPolicy !== 'declared') {
      warnings.push(P.messages.lockVersionReserved(name));
    }

    const auditTimestamps = auditsEntity(auditPolicy.timestamps, persisted, fieldNames, 'timestamps');
    const auditAuthorship = auditsEntity(auditPolicy.authorship, persisted, fieldNames, 'authorship');

    const lifecycle = def.lifecycle
      ? {
          field: def.lifecycle.field,
          enumType: P.typeNameOf(fields.find((f) => f.name === def.lifecycle.field)) ?? inlineEnumName(name, def.lifecycle.field),
          transitions: Object.entries(def.lifecycle.transitions).map(([from, to]) => ({
            from: screamingSnake(from),
            to: to.map((state) => screamingSnake(state))
          })),
          // Los plazos de negocio (DSL 2.26), uno por estado de origen: los nombres del diseño y sus constantes. La duración
          // y lo demás se resuelven en gen/deadlines.js, que es quien decide para los cuatro generadores.
          deadlines: Object.entries(def.lifecycle.deadlines ?? {}).map(([state, deadline]) => ({
            stateName: state,
            state: screamingSnake(state),
            toName: deadline.to,
            to: screamingSnake(deadline.to),
            since: deadline.since,
            after: deadline.after,
            by: deadline.by,
            lateAction: deadline.lateAction ?? null
          }))
        }
      : null;

    entities.push({
      name,
      description: def.description ?? null,
      tableName: snakeCase(pluralize(name)),
      // Alias de tableName, no un nombre distinto: es el MISMO identificador, y
      // tiene que serlo porque de él salen los nombres de constraint/índice
      // (`uk_<tabla>_natural`) que el ApiExceptionHandler busca en el mensaje de la
      // violación. Existe para que la rama documental no tenga que decir «tabla».
      collectionName: snakeCase(pluralize(name)),
      persisted,
      fields,
      idField: fields.find((f) => f.isId) ?? null,
      relations,
      lifecycle,
      invariants: def.invariants ?? [],
      // Las invariantes que se hacen cumplir (DSL 2.31): sus checks y sus cotas, con los nombres del diseño. La raíz lleva
      // además el plan de su agregado entero, que es lo que hace `ensureInvariants()` y llama el save (gen/entity-checks.js).
      checks: resolvedChecks({ domain }, name),
      bounds: boundGuards(domain, name),
      invariantPlan: internalOf.has(name) ? null : invariantPlan({ domain }, name),
      isAggregateRoot: !internalOf.has(name),
      internalOf: internalOf.get(name)?.aggregate ?? null,
      rootEntity: internalOf.get(name)?.root ?? name,
      declaresLockVersion,
      // Política de concurrencia declarada en persistence.consistency: decide si
      // esta raíz porta control de versión y, con ello, si dos escrituras
      // concurrentes producen un conflicto observable o gana la última.
      usesOptimisticLocking: locksEntity(lockingPolicy, !internalOf.has(name), declaresLockVersion),
      // Auditoría efectiva de esta entidad, eje a eje ('all' | 'declared' | 'none').
      // 'all' la resuelve la herencia de AuditableEntity; 'declared' anota los
      // campos que el dominio ya nombra. Y si la entidad proyecta alguno de esos
      // campos al dominio, su repositorio tiene que hacer flush al guardar: el
      // listener de auditoría escribe en el flush, no en el save.
      auditTimestamps,
      auditAuthorship,
      projectsManagedAudit: auditTimestamps === 'declared' || auditAuthorship === 'declared',
      naturalKey: persistenceMeta.naturalKey ?? null,
      // DSL 2.16: el 409 que significa violar la clave, si el diseño lo nombra.
      naturalKeyError: persistenceMeta.naturalKeyError ?? null,
      indexes: normalizeIndexes(persistenceMeta.indexes),
      // La raíz del agregado al que pertenece (ella misma si es raíz o suelta): de quién hereda su ciclo de vida.
      aggregateRoot: internalOf.get(name)?.root ?? name,
      // El ciclo de vida del dato (DSL 2.28): qué significa borrar la raíz, su ventana de restauración y su retención.
      deletion: persistenceMeta.deletion ?? 'physical',
      restorableFor: persistenceMeta.restorableFor ? { ...persistenceMeta.restorableFor } : null,
      retention: persistenceMeta.retention ? { ...persistenceMeta.retention, keep: { ...persistenceMeta.retention.keep } } : null,
      // El historial de cambios consultable (DSL 2.29): solo de una raíz persistida, y alcanza a su agregado entero.
      history: persisted && !internalOf.has(name) && (persistence?.audit?.history ?? []).includes(name)
    });
    const entry = entities[entities.length - 1];
    foldUniqueFieldIndexes(entry);
    entry.guardsInvariants = entry.invariantPlan ? guardsAggregate(entry.invariantPlan) : false;
    // G88 (control de la sonda stock-reservation): el campo generado del que cuenta un plazo con rechazo tardío nace con la
    // hora del reloj inyectable, no con la del sistema que pone la proyección (Instant.now(), new Date()…): el rechazo
    // tardío compara con ese reloj, y con uno fijo de prueba los dos relojes descuadraban el plazo. Sin inicializador: lo
    // estampa la factory con `now`, y lo dice clockedSinceNote (gen/deadlines.js).
    for (const deadline of entry.lifecycle?.deadlines ?? []) {
      if (!deadline.lateAction || deadline.lateAction === 'allow' || !deadline.lateAction.error) continue;
      const since = (entry.fields ?? []).find((field) => field.name === deadline.since && field.generated);
      if (since) {
        since.initializer = null;
        since.clockedSince = deadline.stateName;
      }
    }
  }
  // G106 (control de mailer-guard-mongo, 2026-12-10): una entidad interna no tiene plan propio, pero la guarda de su raíz
  // la recorre (ensureInvariants() de la hija, llamado desde el de la raíz en el save). Sin heredarla, la nota de su
  // factory caía en «que aplique los invariantes» e invitaba a copiar las cotas que ya se comprueban (G78 en las hijas).
  const byName = new Map(entities.map((entry) => [entry.name, entry]));
  for (const entry of entities) {
    const owner = internalOf.get(entry.name);
    if (owner) entry.guardsInvariants = Boolean(byName.get(owner.root)?.guardsInvariants);
  }

  addImplicitAggregateRelations(entities, aggregates, warnings);
  warnMappingCycles(entities, warnings);
  return entities;
}

/**
 * Los índices del diseño, en una sola forma. El DSL admite dos —la lista de
 * campos a secas y el objeto con `unique`/`when`— porque la corta cubre el caso
 * habitual y obligar al objeto habría reescrito todos los diseños existentes.
 * Todo lo que consume índices (el espejo relacional, el config de Mongo, el
 * appendix de migraciones) trabaja contra ESTA forma y no vuelve a mirar cuál
 * de las dos escribió el diseñador.
 */
export function normalizeIndexes(declared) {
  return (declared ?? []).map((index) =>
    Array.isArray(index)
      ? { fields: index, unique: false, when: null }
      : {
          fields: index.fields,
          unique: index.unique === true,
          when: index.when ?? null,
          description: index.description ?? null,
          error: index.error ?? null
        }
  );
}

/**
 * Un índice único (sin `when`) sobre un campo que el dominio ya marca `unique` es la MISMA constraint, con el mismo nombre:
 * el diseño lo declara para darle su `error`. Se funde aquí, en el campo, para que el esquema y la traducción de errores
 * de los cuatro generadores la vean una vez: repetida, en relacional keel-go no compilaba y el PersistenceErrors de
 * keel-spring no se podía cargar (G23, 2026-12-02; en documental ya se había visto en la corrida conduit).
 */
function foldUniqueFieldIndexes(entity) {
  const constrained = new Map(uniqueFields(entity).map((field) => [field.name, field]));
  entity.indexes = entity.indexes.filter((index) => {
    const field = index.unique && !index.when && index.fields.length === 1 ? constrained.get(index.fields[0]) : null;
    if (!field) return true;
    field.uniqueError = index.error ?? field.uniqueError ?? null;
    return false;
  });
}

// Salvaguarda del mapeo domain↔JPA: el adaptador mapea cada relación interna
// invocando el mapper de la entidad destino, así que un ciclo que la
// back-reference no rompa (A → B → A entre hijas, p. ej.) se traduce en un
// StackOverflowError al guardar. Se avisa en build, que es cuando se puede
// corregir el diseño; el síntoma en runtime no señala a nada.
// Quién ejecuta cada transición: lo declara `use-cases.<op>.transitions` desde 2.6, y es
// lo que convierte el TODO del guard en una instrucción con destinatario. Sin el nombre de
// la operación, el agente lee «método semántico ACTIVE → RETIRED» y tiene que deducir a qué
// handler pertenece; el camino de menor resistencia es no cablearlo y mutar el estado desde
// fuera, que es justo lo que el guard privado existe para impedir.
// `crossrefs` ya garantizó que la transición existe en el lifecycle: aquí solo se indexa.
function attachTransitionExecutors(entities, operations) {
  const byEntity = new Map(); // entidad → Map<`FROM|TO`, [operaciones]>
  for (const [opName, op] of Object.entries(operations)) {
    for (const transition of op.transitions ?? []) {
      if (!byEntity.has(transition.entity)) byEntity.set(transition.entity, new Map());
      const index = byEntity.get(transition.entity);
      for (const from of transition.from ?? []) {
        const key = `${screamingSnake(from)}|${screamingSnake(transition.to)}`;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(opName);
      }
    }
  }
  for (const entity of entities) {
    if (!entity.lifecycle) continue;
    const index = byEntity.get(entity.name) ?? new Map();
    entity.lifecycle.executedBy = Object.fromEntries(index);
  }
}

function warnMappingCycles(entities, warnings) {
  const byName = new Map(entities.map((entity) => [entity.name, entity]));
  const done = new Set();
  const reported = new Set();

  const visit = (name, stack) => {
    if (stack.includes(name)) {
      const cycle = [...stack.slice(stack.indexOf(name)), name].join(' → ');
      if (!reported.has(cycle)) {
        reported.add(cycle);
        warnings.push(
          `Ciclo de mapeo entre entidades internas (${cycle}): toDomain/toJpa se llamarían a sí mismos. Declara la relación de vuelta hacia la raíz del agregado (back-reference) o rompe el ciclo en el diseño.`
        );
      }
      return;
    }
    if (done.has(name)) return;
    for (const relation of byName.get(name)?.relations ?? []) {
      if (!relation.internal || relation.backReference) continue;
      if (byName.has(relation.entity)) visit(relation.entity, [...stack, name]);
    }
    done.add(name);
  };

  for (const entity of entities) visit(entity.name, []);
}

// Una entidad interna de un agregado pertenece a su raíz por definición: es lo
// que declara `aggregates.<A>.entities`. Si el diseño no la ata además con una
// `relations` explícita, la relación se deriva aquí (raíz → colección de hijas),
// para que el agregado tenga su campo de colección y la Jpa su @OneToMany en vez
// de que el agente tenga que modelarlo de cero.
function addImplicitAggregateRelations(entities, aggregates, warnings) {
  const byName = new Map(entities.map((entity) => [entity.name, entity]));

  for (const [aggName, agg] of Object.entries(aggregates)) {
    const root = byName.get(agg.root);
    if (!root) continue;
    const members = [agg.root, ...(agg.entities ?? [])];

    for (const inner of agg.entities ?? []) {
      if (!byName.has(inner)) continue;
      // Ya alcanzada: algún otro miembro del agregado declara una relación hacia
      // ella. NINGUNA back-reference cuenta, venga de quien venga: es el lado dueño
      // de la FK, no la colección que el agregado necesita para gobernar sus hijas.
      // Mirar solo la de la propia hija no bastaba — en Raíz → Hija → Nieta, la
      // back-reference de la NIETA apunta a la hija, y contarla daba por alcanzada a
      // la hija sin que nadie declarase la colección que la raíz necesita: el
      // agregado quedaba sin forma de gobernar sus hijas desde la raíz.
      const reachable = members.some(
        (member) =>
          member !== inner &&
          (byName.get(member)?.relations ?? []).some((rel) => rel.entity === inner && !rel.backReference)
      );
      if (reachable) continue;

      // Dónde cuelga la colección derivada. Por defecto la raíz, pero si la hija ya
      // declara ella misma hacia quién apunta DENTRO del agregado, es ese su padre y
      // ahí va: derivarla en la raíz emitiría un @OneToMany con su propio @JoinColumn
      // mientras la hija conserva el de su back-reference, que son dos FK para una
      // sola relación (el mismo fallo que classifyRelation evita en el otro lado).
      const owner =
        byName.get(
          (byName.get(inner)?.relations ?? []).find((rel) => rel.backReference)?.entity ?? agg.root
        ) ?? root;

      const relName = camelCase(pluralize(inner));
      owner.relations.push({
        name: relName,
        entity: inner,
        cardinality: 'one-to-many',
        required: false,
        internal: true,
        implicit: true
      });
      warnings.push(
        `Agregado ${aggName}: la entidad interna ${inner} no tiene relación declarada con ${owner.name}; se deriva ${owner.name}.${relName} (one-to-many). Decláralas en domain.entities.${owner.name}.relations si el nombre o la cardinalidad deben ser otros.`
      );
    }
  }
}

// ─── Operaciones, servicios, controllers y errores ───────────────────────────

// Orden por defecto de una salida de varios elementos (`sort` del DSL). Solo el
// orden DECLARADO: el desempate por id lo añade el adaptador de repositorio, que
// es el único punto por el que pasa toda consulta paginada del agregado — y que
// tiene que aplicarlo también cuando el cliente manda su propio ?sort=.
//
// Un criterio sobre un agregado embebido (`brand.name`) NO se puede traducir a una
// property path de Spring Data, y da igual el motor: lo que este agregado guarda
// del ajeno es su id, no una referencia navegable —una columna UUID en relacional,
// un campo UUID en el documento—. Se marca `embedded` para que build avise y el
// agente lo resuelva con un join proyectado (conventions/read-composition.md).
function resolveSort(opName, op, domainEntities, entities, warnings, persistenceKind = 'relational') {
  const output = typeof op.output === 'object' ? op.output : null;
  const declared = output?.sort ?? [];
  if (declared.length === 0) return [];

  const entityName = payloadEntity(op.output);
  const embedded = new Set(output?.embed ?? []);
  const readQueriesRef = P.messages.readQueriesRef(persistenceKind);

  return declared.map((criterion) => {
    const [path, direction = 'asc'] = String(criterion).split(':');
    const [head, nested] = path.split('.');
    const relation = nested ? domainEntities[entityName]?.relations?.[head] : null;

    if (relation && embedded.has(head)) {
      warnings.push(
        `Operación '${opName}': ordena por '${path}', un campo del agregado embebido '${relation.entity}'. La resolución por lote no puede ordenar por él (de ese agregado solo se guarda su id): hace falta un adaptador de lectura con join proyectado — ${readQueriesRef}`
      );
      return { path, direction, embedded: true, relation: head, field: nested, property: null };
    }

    return { path, direction, ...sortTarget(entityName, path, entities, persistenceKind) };
  });
}

// La columna (o sombra) por la que se ordena una ruta de la entidad, sin agregados embebidos: la comparten el orden por
// defecto (`sort`) y el que pide el cliente (`sortable`, DSL 2.32), que tienen que ordenar por la MISMA fuente.
function sortTarget(entityName, path, entities, persistenceKind) {
  const [head, nested] = path.split('.');
  // En el modelo documental el dot-path es literal: un value object es un
  // subdocumento y una entidad hija va anidada DENTRO del documento raíz, así que
  // `price.amount` y `sections.status` son las dos rutas reales del documento.
  // En el relacional un VO se aplana a columna con prefijo, y la property path de
  // JPA es el nombre compuesto.
  const property = !nested
    ? head
    : persistenceKind === 'document'
      ? `${head}.${nested}`
      : `${head}${nested[0].toUpperCase()}${nested.slice(1)}`;

  // `compare` (DSL 2.14): si el campo por el que se ordena tiene columna SOMBRA, se ordena
  // por ella y no por el valor crudo. No es cosmética — ordenar por el crudo ordena por
  // bytes, así que 'Ácme' cae detrás de 'Zeta', y el mismo listado FILTRA por la sombra: el
  // orden y el filtro discrepan, y el escenario falla en un elemento del medio de la página,
  // que es el fallo más caro de diagnosticar. La corrida `catalog` lo pagó en tres
  // controllers, y la convención se lo pedía al agente en vez de emitirlo.
  const folded = nested ? null : entities?.find((e) => e.name === entityName)?.fields?.find((f) => f.name === head)?.fold;
  // Un ENUM se ordena por la posición en que el diseño declara sus valores (NEW, FINISHED, CANCELED), no por su nombre,
  // que es lo que guarda la columna: ordenar por ella es alfabético. Se ordena por una sombra de RANGO (la posición) que el
  // adaptador escribe al guardar, como la sombra plegada de un texto. Hasta la corrida de control de shop-api los tres
  // generadores ordenaban listOrders alfabéticamente, y el agente de keel-dotnet lo cambió a mano por un CASE.
  const enumField = nested ? null : entities?.find((e) => e.name === entityName)?.fields?.find((f) => f.name === head && f.kind === 'enum' && !f.list);
  if (enumField) {
    enumField.rank ??= { shadow: `${head}Rank` };
    return { embedded: false, relation: null, field: head, property: enumField.rank.shadow, folded: false, ranked: true };
  }
  if (folded) {
    return { embedded: false, relation: null, field: head, property: folded.shadow, folded: true };
  }
  return { embedded: false, relation: null, field: nested ?? head, property, folded: false };
}

// Los campos por los que el CLIENTE puede ordenar (`output.sortable`, DSL 2.32, D15), con la columna de cada uno:
// la misma que usaría el orden por defecto. crossrefs ya prohíbe lo sensible, lo personal, las relaciones y las listas.
function resolveSortable(op, entities, persistenceKind) {
  const output = typeof op.output === 'object' ? op.output : null;
  if (!output?.sortable) return null;
  const entityName = payloadEntity(op.output);
  return output.sortable.map((path) => ({ path, ...sortTarget(entityName, path, entities, persistenceKind) }));
}

function collectOperations(layers, domainTypes, inlineEnumName, service, warnings, persistenceKind, entities = []) {
  const operations = layers['use-cases']?.operations ?? {};
  const api = layers.api ?? null;
  const domainEntities = layers.domain?.entities ?? {};
  const relations = {
    internalOf: aggregateIndex(layers.domain ?? {}),
    hasPersistence: Boolean(layers.persistence)
  };
  const errorsByCode = new Map();
  const groups = new Map();

  for (const [opName, op] of Object.entries(operations)) {
    const targetEntity = operationTargetEntity(opName, op, domainEntities);
    // El grupo, que NO es lo mismo que `targetEntity`: aquel decide la ruta y la
    // idempotencia, y este solo con qué otras operaciones comparte clase de servicio.
    //
    // Antes de caer al nombre del servicio se miran las TRANSICIONES. Un barrido no tiene
    // payload ni nombre que resuelva entidad —`dispatchQueuedOrders` no termina en
    // `DispatchOrder`—, pero sí declara sobre qué agregado actúa, y eso no es una
    // heurística: es el enlace del DSL que dice qué fila mueve.
    //
    // Sin esto salían DOS servicios que se distinguían por una sola «s»
    // (`DispatchOrderService` y `DispatchOrdersService`, este último del nombre del
    // servicio `dispatch-orders`). Nadie lee eso como dos cosas distintas: en la quinta
    // corrida el agente los tomó por un duplicado y fusionó los dos schedulers, dejando
    // en rojo el único gate que verifica la reconciliación.
    const groupName = targetEntity ?? sweptEntity(op, domainEntities) ?? serviceGroupName(service, domainEntities);
    const route = resolveRoute(opName, op, api, targetEntity, warnings);

    const inputFields = payloadFields(opName, op.input, { direction: 'input', domainEntities, domainTypes, inlineEnumName, relations, warnings });
    // Los parámetros de ruta salen de la propia ruta ({id}, {productId}, {slug}…),
    // no del nombre del campo: es lo único que garantiza un @PathVariable por
    // segmento y con el tipo declarado en el diseño.
    const pathParams = resolvePathParams(opName, route, inputFields, warnings);
    const pathParamNames = new Set(pathParams.map((p) => p.name));
    // El campo que recibe la identidad del llamante sigue EN el mensaje —el handler la necesita—
    // pero no se acepta del cuerpo: lo estampa el servidor desde la credencial. Se marca en vez de
    // filtrarse porque el record del comando ES el cuerpo HTTP, y quitarlo de la lista lo quitaría
    // también del mensaje, dejando al handler sin la identidad.
    const identityField = layers.security?.authentication?.callerIdentity?.field ?? null;
    const bodyFields = inputFields
      .filter((f) => !pathParamNames.has(f.name))
      .map((f) => (f.name === identityField ? { ...f, resolvedIdentity: true } : f));
    const outputFields = payloadFields(opName, op.output, { direction: 'output', domainEntities, domainTypes, inlineEnumName, relations, warnings });

    for (const error of op.errors ?? []) {
      const http = error.http ?? 400;
      const existing = errorsByCode.get(error.code);
      if (!existing) {
        errorsByCode.set(error.code, {
          code: error.code,
          // Naming del prototipo de referencia: <PascalCode>Error.
          exceptionClass: `${pascalCase(error.code.toLowerCase())}Error`,
          http,
          sharedException: P.errorBase(http),
          when: error.when ?? null,
          // Rastro de dónde se declara: si el mismo code aparece con http
          // distinto en dos operaciones, el status no puede quemarse en la clase.
          statuses: new Map([[http, [opName]]]),
          // El `when` de CADA operación: el mismo code puede significar cosas distintas según quién lo declara
          // (TEMPLATE_NOT_FOUND por id en una, por clave e idioma en otra), y el contrato derivado cita el suyo.
          whenByOperation: new Map([[opName, error.when ?? null]])
        });
      } else {
        if (!existing.statuses.has(http)) existing.statuses.set(http, []);
        existing.statuses.get(http).push(opName);
        existing.whenByOperation.set(opName, error.when ?? null);
      }
    }

    // Mensaje CQRS de la operación (patrón mediator): las queries con respuesta
    // son Query<R>; los commands con respuesta ReturningCommand<R>; el resto Command.
    // La raíz cuyo historial devuelve una query (DSL 2.29): su respuesta es la página de entradas de wire-contract.md,
    // no un DTO del diseño, así que no tiene outputFields y la construye cada generador.
    const historyOf = typeof op.output === 'object' && op.output?.history ? op.output.history : null;
    const hasResponse = outputFields.length > 0 || historyOf !== null;
    const kind = op.kind ?? 'command';
    const messageKind = kind === 'query' && hasResponse ? 'query' : hasResponse ? 'returningCommand' : 'command';
    const messageClass = `${pascalCase(opName)}${messageKind === 'query' ? 'Query' : 'Command'}`;

    const operation = {
      name: opName,
      description: op.description ?? '',
      kind,
      messageKind,
      messageClass,
      handlerClass: `${messageClass}Handler`,
      internal: Boolean(op.internal),
      // Los commands que esta operación despacha (2.21): su handler recibe el puerto de despacho y
      // la nota. Nombres de operación; cada generador resuelve sus mensajes.
      dispatches: [...(op.dispatches ?? [])],
      // Las igualdades fijas de una query (DSL 2.22): el finder las aplica siempre (query-filters.js).
      where: op.where ? { ...op.where } : null,
      // La raíz cuyo borrado lógico deshace esta operación (DSL 2.28): su puerto gana la restauración.
      restores: op.restores ?? null,
      // El historial que lee esta query (DSL 2.29) y qué campo del input hace de cada filtro (field, from, to), o null.
      historyOf,
      historyFilters: historyFiltersOf(op),
      // El lote (DSL 2.30): qué campo del input recorre, cómo se confirma y qué devuelve cada elemento, o null. Su
      // respuesta es la de wire-contract.md § Lotes, no un DTO del diseño: el output de la operación es void.
      batch: op.batch
        ? batchModelOf(op, payloadFields(opName, op.batch.output ?? 'void', { direction: 'output', domainEntities, domainTypes, inlineEnumName, relations, warnings }))
        : null,
      // La entidad sobre la que actúa (operationTargetEntity): la raíz que compara una escritura condicional.
      targetEntity,
      route,
      pathParams,
      hasIdParam: pathParams.length > 0,
      // Sin XxxRequest (estilo prototipo): el Command es el body HTTP y sus
      // componentes llevan la Bean Validation del diseño.
      bodyFields,
      // Con un campo binario en la entrada el endpoint deja de ser JSON (solo
      // tiene sentido en los verbos que llevan cuerpo).
      multipart: bodyFields.some((field) => field.file) && ['POST', 'PUT', 'PATCH'].includes(route?.method),
      responseDto:
        outputFields.length > 0
          ? { name: `${pascalCase(opName)}ResponseDto`, fields: outputFields, entity: payloadEntity(op.output) }
          : null,
      returnsList: Boolean(typeof op.output === 'object' && op.output?.list),
      paginated: Boolean(typeof op.output === 'object' && op.output?.paginated),
      sort: resolveSort(opName, op, domainEntities, entities, warnings, persistenceKind),
      // Los campos por los que el cliente puede ordenar con `?sort=` (DSL 2.32), o null: sin ellos todo `?sort=` es 400.
      sortable: resolveSortable(op, entities, persistenceKind),
      preconditions: op.preconditions ?? [],
      rules: op.rules ?? [],
      errors: (op.errors ?? []).map((e) => e.code),
      emits: op.emits ?? [],
      // La guarda de la idempotencia NO se declara: se deriva, y solo de hechos del diseño.
      // Con `payload-field`, si el campo de la clave participa en la `naturalKey` de la entidad
      // que la operación escribe, esa constraint YA es la guarda —permanente y común a todas las
      // puertas por las que entre la operación—, así que un almacén aparte sería un segundo
      // registro de lo mismo que además caduca. Es el mismo tipo de derivación que hace
      // `soleConstraint` en keel-core/gen (declared-errors.js), no una adivinanza.
      // Un lote (DSL 2.30, D13 y D15) guarda su clave en el TRABAJO (`batch_job`), no en el registro de claves de petición:
      // la operación no la lleva y la lleva su lote (`batch.idempotency`), para que ningún generador monte
      // `idempotency_record` ni su filtro para ella.
      idempotency: op.batch ? null : resolveIdempotency(op, targetEntity, layers),
      // Las transiciones del lifecycle que esta operación ejecuta (DSL 2.6). Aquí se
      // usan para el ORDEN de los efectos en el stub del handler; el TODO del método
      // semántico dentro del agregado lo cablea attachTransitionExecutors.
      transitions: op.transitions ?? [],
      cache: op.cache ?? null,
      schedule: op.schedule ?? null,
      // Relay: un barrido que RECLAMA trabajo pendiente. Se deduce, no se declara —
      // correr replicado no es una decisión del diseño sino una restricción del
      // despliegue, así que no hay campo del DSL que ponerle.
      //
      // La señal es `schedule` + `transitions`: sacar filas de un estado ES
      // reclamarlas, y `@Scheduled` corre en TODAS las réplicas a la vez. Sin reclamo
      // atómico las N instancias se llevan las mismas filas y todas actúan sobre ellas.
      //
      // Las purgas quedan fuera a propósito, y no por descuido: un barrido que solo
      // borra lo caducado es idempotente por forma —borrar dos veces la misma fila da
      // el mismo resultado que borrarla una—, así que solaparse no produce ningún
      // efecto doble. El razonamiento largo está en conventions/dependencies.md
      // § El barrido puede correr en varias réplicas a la vez.
      claim: null
    };

    if (!groups.has(groupName)) {
      groups.set(groupName, {
        entity: targetEntity,
        className: `${groupName}Service`,
        controllerClass: `${groupName}V1Controller`,
        // Subpaquete versionado del controller (estilo prototipo).
        controllerPackage: `infrastructure.rest.controllers.${groupName.toLowerCase()}.v1`,
        operations: []
      });
    }
    if (operation.batch) shapeBatchOperation(operation);
    groups.get(groupName).operations.push(operation);
  }

  return { services: [...groups.values()], errors: resolveErrorStatuses([...errorsByCode.values()], warnings) };
}

/**
 * Qué barrido reclama trabajo, y qué reclama exactamente.
 *
 * Correr replicado no es una decisión del diseño sino una restricción del despliegue:
 * `@Scheduled` es «una vez por instancia», no «una vez en el clúster», así que un
 * barrido que LEA su lote se lo da entero a las N réplicas. Por eso no hay campo del
 * DSL que declarar — se deduce — y por eso el reclamo lo genera build.
 *
 * Es barrido la operación que (a) tiene `schedule`, (b) NO recibe el id de lo que
 * procesa —si el llamante ya eligió la fila, quien tuvo que reclamarla es él— y (c)
 * declara `transitions`, que es lo que dice sobre qué entidad trabaja. Quedan fuera las
 * disparadas por una suscripción (procesan el mensaje que les llega, no un lote) y las
 * purgas sin transiciones (borrar lo caducado es idempotente por forma: solaparse no
 * produce ningún efecto doble).
 *
 * Y lo que reclama sale del LIFECYCLE, no de las transiciones que el barrido declare:
 * la cola es el estado inicial de la entidad —aquel al que ninguna transición lleva—,
 * y su sucesor es la marca de que alguien la tomó. Esa marca es persistida y sobrevive
 * al commit, que es lo que hace falta cuando entre reclamar y actuar hay una llamada
 * externa. Mirar solo las transiciones del barrido no vale: en el diseño de referencia
 * el paso `queued → sending` lo declara la operación interna que el barrido invoca, no
 * el barrido.
 */
function classifyClaims(services, entities, layers, warnings, serviceMeta = null) {
  const byName = new Map(entities.map((entity) => [entity.name, entity]));
  const bySubscription = new Set(
    Object.values(layers.messaging?.subscriptions ?? {})
      .map((sub) => sub?.triggers)
      .filter(Boolean)
  );
  // Los barridos de reconciliación tienen su propio reclamo, y NO es este: sacan filas de
  // un estado de espera —que por definición está «en vuelo»— con la cota temporal que el
  // diseño declara (unansweredAfterSeconds) y una marca persistida que sobrevive al
  // commit, porque la llamada al proveedor va en medio. Lo resuelve `reconciliationClaim`
  // al recorrer las dependencias. Tratarlos aquí sería a la vez generar dos reclamos
  // distintos para el mismo barrido y avisar de una cota que el diseño sí dio.
  const byReconciliation = new Set(
    Object.values(layers.dependencies?.dependencies ?? {})
      .flatMap((dependency) => Object.values(dependency?.activations ?? {}))
      .map((activation) => activation?.reconciledBy)
      .filter(Boolean)
  );
  // El barrido de la capa payments tampoco: su reclamo es re-estampar `record.awaitingSince` antes
  // de consultar a la pasarela, y lo genera payments-reconciliation.
  if (layers.payments?.reconciliation?.sweep) byReconciliation.add(layers.payments.reconciliation.sweep);

  // Estados de los que SALE una operación expuesta (ni programada ni interna): ahí la fila
  // espera una decisión de fuera, no a una réplica nuestra.
  const exposedExits = new Set();
  for (const [, op] of Object.entries(layers['use-cases']?.operations ?? {})) {
    if (op?.schedule || op?.internal) continue;
    for (const transition of op?.transitions ?? []) {
      for (const state of transition.from ?? []) exposedExits.add(`${transition.entity}::${state}`);
    }
  }
  // El timestamp de un índice [<campo del lifecycle>, <timestamp>] de persistence.
  const dueFieldOf = (entity) => {
    const lifecycleField = entity?.lifecycle?.field;
    for (const index of entity?.indexes ?? []) {
      const fields = index.fields ?? [];
      if (fields.length !== 2 || fields[0] !== lifecycleField) continue;
      const stamp = (entity.fields ?? []).find((field) => field.name === fields[1] && field.base === 'timestamp');
      if (stamp) return stamp.name;
    }
    return null;
  };

  for (const service of services) {
    for (const operation of service.operations) {
      if (!operation.schedule) continue;
      if (bySubscription.has(operation.name)) continue;
      if (byReconciliation.has(operation.name)) continue;
      // El llamante ya eligió la fila: reclamarla era cosa suya.
      if (operation.hasIdParam || operation.bodyFields.length > 0) continue;

      const transitions = operation.transitions ?? [];
      if (transitions.length === 0) continue;

      // Marca de barrido: vale aunque build no pueda generarle el reclamo. La nota al
      // agente y el gate de calidad cuelgan de ESTO, no de que el reclamo exista.
      operation.sweep = true;

      const claims = [];
      // Un `from` que se repite en varias transiciones del MISMO barrido y la misma entidad
      // hace ambigua la selección: `waiting → offered` y `waiting → lapsed` salen del mismo
      // estado, y cuál toca a cada fila lo decide una regla, no el estado. Uno de los dos
      // suele ser EFECTO de otra cosa (la promoción), no selección. Build reclamaba por
      // transición y generaba los dos, sin predicado: habría pasado a `lapsed` —o a
      // `offered`— todas las esperas vivas (room-booking, R8).
      const fromCount = new Map();
      for (const transition of transitions) {
        for (const state of transition.from ?? []) {
          const key = `${transition.entity}::${state}`;
          fromCount.set(key, (fromCount.get(key) ?? 0) + 1);
        }
      }
      // «Varias» cuenta solo las transiciones que SELECCIONAN filas (cola o espera), no los
      // rescates: job-dispatch tiene cola y rescate en el mismo barrido y su cola no es ambigua.
      const selecting = transitions.filter((transition) => {
        const lifecycle = byName.get(transition.entity)?.lifecycle;
        if (!lifecycle) return false;
        // Un rescate declarado (`stalledAfter`) tampoco selecciona: ver `waits` abajo.
        if (transition.stalledAfter) return false;
        const reachedHere = new Set((lifecycle.transitions ?? []).flatMap((t) => t.to ?? []));
        return (transition.from ?? []).some(
          (state) => !reachedHere.has(screamingSnake(state)) || exposedExits.has(`${transition.entity}::${state}`)
        );
      });
      const several = selecting.length > 1;
      for (const transition of transitions) {
        const entity = byName.get(transition.entity);
        const lifecycle = entity?.lifecycle;
        if (!lifecycle) continue;
        const reached = new Set((lifecycle.transitions ?? []).flatMap((t) => t.to ?? []));

        // Una COLA es un estado al que ninguna transición lleva: las filas se acumulan
        // ahí esperando a que alguien las tome, y tomarlas todas es lo que el barrido
        // quiere. Un estado al que sí se llega está EN VUELO: hay una instancia
        // trabajando en esas filas ahora mismo, y reclamarlas a secas le arrancaría el
        // trabajo de las manos. Por eso el rescate lleva una cota temporal encima —ver
        // `rescueClaim`—, y sin ella no se genera nada.
        //
        // Salvo que sea una ESPERA CON PLAZO: si una operación expuesta (ni programada ni
        // interna) saca la entidad de ese estado, lo que la tiene ahí es la decisión de
        // alguien de fuera, no una réplica nuestra a medias. Pedirle un reloj de rescate la
        // confundía con trabajo abandonado (WaitlistEntry.offered, room-booking R8): lo que
        // necesita es el predicado de su plazo, igual que una cola.
        //
        // Y salvo que el diseño haya DICHO que es un rescate: una transición con `stalledAfter`
        // (DSL 2.18) declara que la fila se da por abandonada pasado un plazo medido desde que
        // entró en el estado. Que además una operación expuesta la saque de ahí —el ejecutor que
        // confirma— no la convierte en una espera: es justo el trabajo que alguien de fuera no
        // terminó. Tratarla como espera la dejaba con el predicado del índice [estado, reloj]
        // —«el reloj ya pasó», o sea siempre— y sin plazo: el rescate se lo llevaba todo al minuto
        // y, con dos transiciones «seleccionando», la cola heredaba el mismo predicado sobre filas
        // sin reloj y no tomaba ninguna (job-dispatch-cycles, preparación de la corrida 10e).
        const waits = transition.stalledAfter
          ? []
          : (transition.from ?? []).filter(
              (state) => reached.has(screamingSnake(state)) && exposedExits.has(`${transition.entity}::${state}`)
            );
        const queues = (transition.from ?? []).filter((state) => !reached.has(screamingSnake(state)));
        const inFlight = (transition.from ?? []).filter(
          (state) => reached.has(screamingSnake(state)) && !waits.includes(state)
        );

        const base = `${pascalCase(operation.name)}${transitions.length > 1 ? pascalCase(transition.to) : ''}`;

        if (inFlight.length > 0) {
          const rescue = rescueClaim({ operation, transition, entity, inFlight, base, warnings, service: serviceMeta });
          if (rescue) claims.push(rescue);
        }

        const selectable = [...queues, ...waits];
        if (selectable.length === 0) continue;

        const ambiguous = selectable.filter((state) => fromCount.get(`${transition.entity}::${state}`) > 1);
        if (ambiguous.length > 0) {
          warnings.push(
            `use-cases: ${operation.name} saca ${transition.entity} de ${ambiguous.join(', ')} por más de una ` +
              `transición (una de ellas va a ${transition.to}), así que el estado no dice qué fila toca a cada una: ` +
              `lo decide una regla. build NO genera ese reclamo — lo escribes tú con el predicado de la regla, y ` +
              `la transición que sea efecto de otra cosa (una promoción) no se reclama.`
          );
          continue;
        }

        // El predicado de selección, cuando el diseño lo deja derivar: un índice de
        // persistence sobre [<campo del lifecycle>, <timestamp>] es el índice del barrido
        // («estado + plazo»), y su timestamp es lo que marca que la fila ya toca.
        // Solo hace falta cuando el estado no basta: varias transiciones que seleccionan, o
        // una espera con plazo. Una cola simple se vacía entera, como siempre.
        const due = several || waits.length > 0 ? dueFieldOf(entity) : null;
        if (!due && (several || waits.length > 0)) {
          warnings.push(
            `use-cases: ${operation.name} saca ${transition.entity} de ${selectable.join(', ')} y el diseño no deja ` +
              `derivar QUÉ filas tocan: con ${several ? 'varias transiciones en el barrido' : 'una espera con plazo'} ` +
              `hace falta un predicado (un plazo vencido, un intervalo empezado) y persistence no declara un índice ` +
              `[${lifecycle.field}, <timestamp>] del que sacarlo. build NO genera el reclamo —uno sin predicado se ` +
              `llevaría también las filas vigentes—: lo escribes tú con el predicado de la regla.`
          );
          continue;
        }

        const suffix = base;
        claims.push({
          entity: transition.entity,
          from: selectable,
          to: transition.to,
          suffix,
          method: `claimFor${suffix}`,
          ...(due ? { due: { field: due } } : {})
        });
      }

      // La cota del lote es de la OPERACIÓN, no del reclamo: una pasada del barrido es una
      // unidad de trabajo, y sus reclamos —cola y rescate— se la reparten. Se estampa aquí,
      // junto al resto de lo que decide QUÉ se genera, para que `claim.js` no tenga que
      // volver a recorrer las operaciones solo para saber de cuál cuelga cada reclamo.
      for (const claim of claims) claim.sweepKey = kebabCase(operation.name);
      if (claims.length > 0) operation.claim = claims;
    }
  }
}

/**
 * El reloj de un reclamo: qué marca temporal tiene que estampar SU PROPIO `UPDATE`.
 *
 * Corre al final de `buildModel`, después de `collectDependencies`, porque solo entonces
 * están a la vez las dos cosas que hay que cruzar: los reclamos de `classifyClaims` y el
 * reclamo de reconciliación, que resuelve `reconciliationClaim` al recorrer dependencias.
 *
 * El agujero que cierra, y que una corrida en vivo destapó. Un reclamo mueve el estado y
 * nada más; el reloj que ese estado necesita lo estampaba el handler DESPUÉS, en otra
 * escritura. Pero el reclamo se commitea en transacción propia (REQUIRES_NEW), así que
 * entre las dos hay una ventana real: la réplica que muere ahí deja la fila en el estado
 * nuevo con el reloj a NULL. Y como quien vendría a recogerla filtra por
 * `reloj < :staleBefore`, y en SQL `NULL < x` no es falso sino UNKNOWN, esa fila **no la
 * recoge nadie jamás** — que es exactamente el fallo que el rescate existía para cerrar,
 * reintroducido un paso antes.
 *
 * La regla, una sola para los dos relojes del método: si el estado de DESTINO de un
 * reclamo es el estado de partida de un mecanismo que filtra por una marca temporal, esa
 * marca va en el MISMO `UPDATE`. Ahí es atómica y sale gratis —es una columna más en un
 * SET que ya se escribe—, mientras que fuera es una ventana que nadie puede cerrar.
 *
 * Los dos casos, y son simétricos:
 *
 *   · el reclamo de una COLA deja la fila donde la rescata el RESCATE (`<estado>Since`),
 *   · el reclamo del RESCATE deja la fila donde la recoge la RECONCILIACIÓN
 *     (`awaitingSince`, que declara el diseño).
 *
 * No se aplica a los reclamos de guarda: aquellos ya estampan su marca por su cuenta
 * (`classifyGuardClaims`), y por la misma razón.
 */
function stampClaimClocks(services) {
  const operations = (services ?? []).flatMap((service) => service.operations ?? []);
  const allClaims = operations.flatMap((operation) => operation.claim ?? []);

  // Los relojes que alguien consulta, indexados por «entidad + estado de partida». Salen
  // de los dos mecanismos que esperan sobre una marca, y de ningún sitio más: inventar un
  // reloj por convención de nombre es justo lo que `rescueClaim` se niega a hacer.
  const clocks = new Map();
  const put = (entity, state, field, reason) => {
    if (!entity || !state || !field) return;
    if (!clocks.has(`${entity}::${state}`)) clocks.set(`${entity}::${state}`, { field, reason });
  };

  for (const claim of allClaims) {
    if (claim.stalled) put(claim.entity, claim.stalled.state, claim.stalled.stampField, 'el rescate del barrido');
  }
  for (const operation of operations) {
    for (const { claim } of operation.reconciles ?? []) {
      if (!claim) continue;
      for (const state of claim.states ?? []) {
        put(claim.entity, state, claim.awaitingField, 'el barrido de reconciliación');
      }
    }
  }

  for (const claim of allClaims) {
    const clock = clocks.get(`${claim.entity}::${claim.to}`);
    if (clock) claim.stamps = clock;
  }
}

/**
 * El rescate de un estado EN VUELO: recuperar las filas que otra réplica se llevó y dejó
 * a medias porque murió con ellas en la mano.
 *
 * Es el MISMO reclamo que el de una cola —escritura condicional sobre el lifecycle— con
 * una cota temporal encima: solo entran las filas que llevan en el estado más de lo que
 * tarda un ciclo en terminar. Sin esa cota, «rescatar» es arrancarle el trabajo de las
 * manos a quien lo está haciendo ahora mismo, y por eso build no generaba nada.
 *
 * Cerrarlo pide dos cosas, y solo una la aporta el diseño:
 *
 *   · CUÁNDO entró la fila en el estado. Es un campo de la entidad —`<estado>Since` o
 *     `<estado>At`, timestamp—, la misma convención que ya estampa el reclamo de guarda
 *     al entrar. Sin él no hay reloj sobre el que medir, y build no inventa uno:
 *     `createdAt` es cuándo nació la fila, no cuándo empezó ESTE trabajo, y un
 *     `updatedAt` de auditoría rejuvenece con cualquier otra escritura, que es el fallo
 *     que pasa las pruebas y no se acaba nunca en producción.
 *   · CUÁNTO se tolera. Eso NO es del diseño: es la caducidad de un reclamo —«asumimos
 *     que la réplica que la tomó murió»—, la misma familia que
 *     `outbox.relay.claim-timeout-ms` y `reconciliation.<x>.claim-timeout-ms`. Vive en
 *     `parameters/<perfil>/sweep.yaml` y se mueve por entorno sin recompilar.
 *
 * Y ahí está la frontera con la reconciliación, que se le parece y no es lo mismo: allí
 * lo que se espera es el desenlace de UN TERCERO, y cuánto silencio se tolera es una
 * decisión de negocio que el diseño declara (`unansweredAfterSeconds`). Aquí lo que
 * falló es una réplica NUESTRA, y cuánto tarda en dar señales de vida es mecánica.
 */
function rescueClaim({ operation, transition, entity, inFlight, base, warnings, service = null }) {
  const gap = (reason) => {
    warnings.push(
      `use-cases: ${operation.name} saca ${transition.entity} de ${inFlight.join(', ')}, que es un estado EN VUELO: ` +
        `otra réplica puede estar trabajando en esas filas ahora mismo, así que el rescate necesita una cota ` +
        `temporal. build NO puede generarlo — ${reason}. El barrido corre en TODAS las réplicas, así que el ` +
        `reclamo tiene que existir igual: lo escribes tú con esa cota, y el gate de calidad (familia sweepClaim) ` +
        `lo comprueba.`
    );
    return null;
  };

  // Con dos estados en vuelo hay dos relojes —uno por estado—, y «lleva demasiado» deja
  // de estar definido para el lote.
  if (inFlight.length > 1) {
    return gap(
      `son dos estados en vuelo (${inFlight.join(', ')}) y cada uno tiene su propia marca de cuándo se entró en él`
    );
  }

  const [state] = inFlight;
  const stampNames = [`${state}Since`, `${state}At`];
  const stamp = (entity.fields ?? []).find(
    (field) => stampNames.includes(field.name) && field.base === 'timestamp'
  );
  if (!stamp) {
    return gap(
      `${transition.entity} no declara CUÁNDO entró en '${state}' (un campo ${stampNames.join(' o ')} de tipo ` +
        `timestamp, estampado al entrar), y sin ese reloj no hay «lleva más de N minutos ahí» que medir`
    );
  }

  const suffix = `Stalled${base}`;
  return {
    entity: transition.entity,
    from: inFlight,
    to: transition.to,
    suffix,
    method: `claimFor${suffix}`,
    // Lo que lo distingue del reclamo de una cola, y lo único que claim.js necesita para
    // añadirle su predicado temporal y su @Value.
    stalled: {
      state,
      stampField: stamp.name,
      // La rama de `parameters/<perfil>/sweep.yaml` que emite config.js. Va por reclamo
      // y no por operación: un barrido con dos transiciones rescata dos cosas distintas
      // y cada una tiene su propio plazo.
      configKey: kebabCase(base),
      defaultSeconds: 300,
      // DSL 2.18: el diseño puede enlazar el plazo a un parámetro del servicio
      // (`transitions[].stalledAfter`) cuando expirar tiene consecuencia de negocio. Entonces el
      // plazo deja de ser del generador: se lee de ese parámetro, y `sweep.<x>.stalled-after-seconds`
      // no se emite — dos plazos para el mismo rescate es exactamente lo que dejó la corrida
      // notifications (el del diseño en un parámetro que nadie leía, y 300 s en el reclamo).
      parameter: stalledParameter(transition.stalledAfter, service)
    }
  };
}

/** Segundos por unidad de `stalledAfter.unit` (y de `unansweredAfter.unit`, DSL 2.33). */
const STALLED_UNIT_SECONDS = { seconds: 1, minutes: 60, hours: 3600 };

/**
 * El enlace de un rescate con su parámetro, ya resuelto a lo que necesita quien lo emite: la
 * propiedad de configuración que ese parámetro ya tiene (la de service-parameters.js) y cuántos
 * segundos vale una unidad. Sin enlace, o con uno que no casa (lo rechaza `keel validate`), null.
 */
function stalledParameter(link, service) {
  if (!link?.parameter) return null;
  const parameter = (service?.parameters ?? []).find((candidate) => candidate.name === link.parameter);
  const unitSeconds = STALLED_UNIT_SECONDS[link.unit];
  if (!parameter || !unitSeconds) return null;
  return {
    name: parameter.name,
    unit: link.unit,
    unitSeconds,
    property: `${service.artifactId}.${parameter.key}`
  };
}

/**
 * La guarda de una operación que produce un efecto externo IRREVERSIBLE sobre una fila
 * concreta: un correo que sale no lo deshace ningún rollback.
 *
 * La forma es reconocible sin adivinar nada. La operación declara `A → B` y, en la misma
 * lista, `B → C`: ese `B` intermedio no es un estado en el que la fila se quede, es la
 * marca de que ESTA ejecución se llevó el trabajo. El diseño de referencia lo escribe
 * así — `queued → sending`, `sending → sent`, `sending → failed` — y su prosa lo llama
 * por su nombre: «la transición de queued a sending es la guarda contra el doble envío».
 *
 * Y no basta con hacer esa transición en memoria antes de enviar. El handler corre
 * dentro de la transacción que abre el mediator, así que la marca no existe para nadie
 * hasta el commit final, que llega DESPUÉS del envío: si el proceso cae entre el relay
 * aceptando el correo y ese commit, la transacción revierte, la fila vuelve a estar
 * disponible y el ciclo siguiente manda un SEGUNDO correo a una persona real. Ocurrió
 * tal cual en una corrida. Por eso la marca se persiste en una transacción PROPIA
 * (REQUIRES_NEW) antes de enviar: a partir de ahí, una caída deja la fila en `B`, que es
 * exactamente el estado que el rescate del barrido busca — y el rescate no reenvía.
 *
 * `classifyClaims` no lo cubre y no es un olvido: allí el sujeto es un barrido que elige
 * su lote, y esta operación recibe el id ya elegido. Quien se lo pasa tampoco lo reclamó
 * —su propia transición sale de un estado EN VUELO, así que build no le generó reclamo—,
 * de modo que sin esto la fila no la reclama nadie.
 */
function classifyGuardClaims(services, entities, layers) {
  const byName = new Map(entities.map((entity) => [entity.name, entity]));
  // Hoy el único efecto externo irreversible que build sabe atribuir a una operación es
  // el correo (`mail.sentBy`): es el diseño quien lo dice, no una inferencia. Una llamada
  // saliente no entra —el DSL declara su compensación aparte— y una subida a un bucket
  // tampoco: sobrescribir la misma key es idempotente.
  const irreversible = new Set(layers.mail?.sentBy ?? []);
  if (irreversible.size === 0) return;

  for (const service of services) {
    for (const operation of service.operations) {
      if (!irreversible.has(operation.name)) continue;
      // Un barrido elige su propio lote, y su reclamo es el de `classifyClaims`: por
      // lote y no por fila. Aquí el sujeto es la operación que trabaja sobre UNA, con el
      // id ya elegido por quien la invoca.
      if (operation.schedule) continue;

      const transitions = operation.transitions ?? [];
      // El estado intermedio: destino de una transición y origen de otra, en la MISMA
      // operación. Es lo que lo distingue de un desenlace.
      const departures = new Set(transitions.flatMap((t) => t.from ?? []));
      const guard = transitions.find((t) => departures.has(t.to));
      if (!guard) continue;

      const entity = byName.get(guard.entity);
      if (!entity?.lifecycle) continue;

      // La marca de tiempo del estado intermedio, si la entidad la declara. El rescate
      // mide sobre ella («lleva más de N minutos en B»), así que estamparla es parte del
      // reclamo y no del trabajo posterior: una fila marcada sin instante es una fila que
      // el rescate no encuentra nunca. El nombre se deriva del estado, y si la entidad no
      // declara ninguno el reclamo solo cambia el estado.
      const stampNames = [`${guard.to}Since`, `${guard.to}At`];
      const stamp = entity.fields.find((field) => stampNames.includes(field.name) && field.base === 'timestamp');

      operation.guardClaim = {
        entity: guard.entity,
        from: guard.from ?? [],
        to: guard.to,
        suffix: pascalCase(operation.name),
        method: `claimFor${pascalCase(operation.name)}`,
        stampField: stamp?.name ?? null,
        operation: operation.name
      };
    }
  }
}

// Un mismo `code` declarado con `http` distinto en dos operaciones no puede
// generar una clase con el status quemado: la primera operación se llevaría el
// status de la otra. En ese caso la excepción extiende DomainException directamente
// y recibe el status por constructor, que es lo que ApiExceptionHandler lee de la
// metadata (onDomainException).
function resolveErrorStatuses(errors, warnings) {
  return errors.map((error) => {
    const statuses = [...error.statuses.keys()];
    if (statuses.length < 2) return { ...error, dynamicStatus: false, usages: [] };

    const usages = [...error.statuses.entries()].map(([http, operations]) => ({ http, operations }));
    warnings.push(
      `Nota: '${error.code}' se declara con status distintos según la operación (${usages
        .map((u) => `${u.http} en ${u.operations.join(', ')}`)
        .join('; ')}) — diseño válido y soportado. ${error.exceptionClass} recibe el status por constructor; pásalo en cada handler.`
    );
    return { ...error, sharedException: 'DomainException', dynamicStatus: true, usages };
  });
}

// ─── DTOs de entidades hijas ─────────────────────────────────────────────────

// Una entidad hija proyectada en un payload de salida necesita su propio record
// (<Hija>Dto) para que la respuesta lleve la colección completa y no una lista de
// nulls. Se resuelven en cascada: una hija puede proyectar a su vez sus hijas.
function collectChildDtos(layers, services, domainTypes, inlineEnumName, warnings) {
  const domainEntities = layers.domain?.entities ?? {};
  const relations = {
    internalOf: aggregateIndex(layers.domain ?? {}),
    hasPersistence: Boolean(layers.persistence)
  };

  const pending = [];
  for (const group of services) {
    for (const operation of group.operations) {
      for (const field of operation.responseDto?.fields ?? []) {
        if (field.kind === 'childDto') pending.push(field.childEntity);
      }
    }
  }

  const built = new Map();
  while (pending.length > 0) {
    const entityName = pending.shift();
    if (built.has(entityName) || !domainEntities[entityName]) continue;
    const fields = payloadFields(entityName, { entity: entityName }, {
      direction: 'output',
      domainEntities,
      domainTypes,
      inlineEnumName,
      relations,
      warnings
    });
    built.set(entityName, { name: `${entityName}Dto`, entity: entityName, fields });
    for (const field of fields) {
      if (field.kind === 'childDto') pending.push(field.childEntity);
    }
  }
  return [...built.values()];
}

// DTOs de referencia de los payloads con embed: los campos propios del agregado
// referenciado, SIN sus relaciones (relations: null) — la proyección se corta a
// profundidad 1 para que embebir una categoría no arrastre su árbol entero.
//
// El recorte por operación (`exclude: [brand.createdAt]`, en `field.refExclude`) lo aplica
// build y no el agente. Si todas las proyecciones de una entidad piden el mismo recorte, se
// recorta el propio <E>RefDto. Si difieren —la gestión ve la auditoría de la marca y la tienda
// no—, un único record compartido no admite «quítale X»: el <E>RefDto se queda completo (es lo
// que produce el resolver, un lote por raíz) y cada recorte distinto es una VARIANTE
// <E>SummaryDto (<E>Summary2Dto…, por orden de aparición), con un `from(<E>RefDto)` que el
// mapper llama. Hasta la corrida `catalog` (2026-09-29) esto eran 40 avisos que pedían al
// agente quitar campos a un DTO que otras operaciones necesitaban enteros.
function collectRefDtos(layers, services, domainTypes, inlineEnumName, childDtos, warnings) {
  const domainEntities = layers.domain?.entities ?? {};
  // entidad → { fields: [campos refDto que la embeben], keys: [recortes distintos en orden] }
  const referenced = new Map();

  const scan = (fields) => {
    for (const field of fields ?? []) {
      if (field.kind !== 'refDto') continue;
      if (!referenced.has(field.refEntity)) referenced.set(field.refEntity, { fields: [], keys: [] });
      const entry = referenced.get(field.refEntity);
      entry.fields.push(field);
      const key = (field.refExclude ?? []).join(',');
      if (!entry.keys.includes(key)) entry.keys.push(key);
    }
  };
  for (const group of services) {
    for (const operation of group.operations) scan(operation.responseDto?.fields);
  }
  for (const child of childDtos) scan(child.fields);

  const built = [];
  const variants = [];
  for (const [entityName, { fields: embeds, keys }] of referenced) {
    if (!domainEntities[entityName]) continue;
    const full = payloadFields(entityName, { entity: entityName }, {
      direction: 'output',
      domainEntities,
      domainTypes,
      inlineEnumName,
      relations: null,
      warnings
    });
    const refName = `${entityName}RefDto`;
    const trim = (key) => {
      const drop = new Set(key ? key.split(',') : []);
      return full.filter((field) => !drop.has(field.name));
    };

    if (keys.length === 1) {
      built.push({ name: refName, entity: entityName, fields: trim(keys[0]) });
      continue;
    }
    built.push({ name: refName, entity: entityName, fields: full });
    const variantByKey = new Map();
    for (const key of keys.filter(Boolean)) {
      const name = `${entityName}Summary${variantByKey.size === 0 ? '' : variantByKey.size + 1}Dto`;
      variantByKey.set(key, name);
      variants.push({ name, entity: entityName, source: refName, fields: trim(key) });
    }
    for (const field of embeds) {
      const variant = variantByKey.get((field.refExclude ?? []).join(','));
      if (!variant) continue;
      Object.assign(field, P.renamed(variant));
      field.refSource = refName;
    }
  }
  return { refDtos: built, refVariants: variants };
}

// ─── Eventos de dominio (messaging.publishing.events) ────────────────────────

// Destinos de mensajería que la validación funcional debe dejar limpios entre
// flujos: los canales declarados (`messaging.channels`) más los destinos por
// convención de lo que no declara canal — el exchange/topic del servicio para la
// publicación, y `<origen>.events` por suscripción. Sin esta lista el reset deja
// en la cola los mensajes de la corrida anterior y un escenario acaba leyendo un
// evento que no publicó (rompe por igual las aserciones de "último evento" y las
// de "ningún evento").
// `all` es lo que hay que dejar limpio; `publish` son los canales **declarados**
// a los que publica este servicio. Solo esos tienen nombre fijado por el diseño en
// todos los brokers, así que solo esos puede exigir la prueba de humo del arnés:
// sin `channels`, el destino por convención es el exchange/topic del servicio, que
// en un broker direccionado por cola (RabbitMQ) no es un destino legible.
function collectChannels(layers, service, stack) {
  const serviceSlug = kebabCase(service.name);
  // Nombre FÍSICO del destino: el del diseño saneado para el broker elegido.
  // Se aplica a todo lo que sale de aquí porque estos nombres acaban siendo
  // recursos reales (topic, cola, exchange) y la URL de cola del arnés.
  const safe = (name) => brokerSafeName(name, stack?.broker);
  const declared = Object.keys(layers.messaging?.channels ?? {}).map(safe);
  const events = Object.entries(layers.messaging?.publishing?.events ?? {});
  const publish = new Set();
  const all = new Set(declared);
  // Canal lógico → nombres de evento que caen en él. Es lo que permite discriminar
  // dentro del destino único: el nombre del evento es literalmente el
  // `metadata.eventType` que estampa EventMetadata.now(...) al emitirlo.
  const eventTypesByChannel = {};
  for (const [name, def] of events) {
    const channel = safe(def?.channel ?? `${serviceSlug}.events`);
    // Declarado o implícito, es un canal por el que este servicio PUBLICA, y de
    // eso cuelga todo lo que hay que sembrar y sondear: la cola de arnés de
    // snssqs y el humo SMOKE-4. Mientras el implícito no contó, un diseño que no
    // declarase `channel:` en sus eventos —el caso normal— generaba un arnés que
    // leía una cola que nadie creaba: NonExistentQueue en el primer escenario que
    // afirmara un evento publicado.
    publish.add(channel);
    if (!def?.channel) all.add(channel);
    (eventTypesByChannel[channel] ??= []).push(name);
  }
  for (const [name, def] of Object.entries(layers.messaging?.subscriptions ?? {})) {
    if (!def?.channel) all.add(safe(`${def?.source ? kebabCase(def.source) : kebabCase(name)}.events`));
  }
  return {
    all: [...all],
    publish: [...publish],
    eventTypesByChannel,
    // Mismo default que emite config.js en `messaging.publishing.destination`.
    destinationDefault: safe(`${serviceSlug}.events`)
  };
}

function collectEvents(layers, services, service, domainTypes, inlineEnumName, warnings, stack) {
  const events = layers.messaging?.publishing?.events ?? {};
  const domainEntities = layers.domain?.entities ?? {};
  const internalOf = aggregateIndex(layers.domain ?? {});
  const emitters = emittersByEvent(services, (name) => internalOf.get(name)?.root ?? name);
  const serviceSlug = kebabCase(service.name);
  const safe = (name) => brokerSafeName(name, stack?.broker);

  return Object.entries(events).map(([name, def]) => {
    const emitted = emitters.get(name) ?? [];
    return {
      name,
      className: `${pascalCase(name)}Event`,
      integrationClass: `${pascalCase(name)}IntegrationEvent`,
      publisherClass: `${pascalCase(name)}Publisher`,
      description: def?.description ?? null,
      channel: def?.channel ?? null,
      // Enrutado por convención: exchange/topic del servicio + clave por evento.
      // Ambos salen a parameters/ y llegan al código por @Value (nunca literales).
      destinationProperty: 'messaging.publishing.destination',
      destinationDefault: safe(`${serviceSlug}.events`),
      routingKeyProperty: `messaging.publishing.routing-keys.${kebabCase(name)}`,
      // La routing key NO se sanea: no es el nombre de un recurso, es un atributo
      // del mensaje (clave de enrutado en RabbitMQ, message attribute en SNS).
      routingKeyDefault: `${serviceSlug}.${kebabCase(name)}`,
      // Quién lo emite: las raíces de agregado de los grupos cuyas operaciones lo declaran
      // en `emits` — RAÍCES, resueltas por emittersByEvent, y no la entidad que la operación
      // devuelve. Es lo que permite sembrar el raise(...) donde corresponde.
      //
      // Es una LISTA y no un nombre, y esa fue la diferencia entre generar el mecanismo
      // entero y generar la mitad: un mismo evento puede salir de dos agregados distintos
      // —un traspaso de dinero que piden tanto un reembolso como un crédito comercial— y
      // quedarse con `emitted[0]` dejaba al segundo sin buffer de eventos, sin raise(), sin
      // drenaje en su adaptador de repositorio y, lo peor, sin que el gate lo echara de menos
      // (comprobaba una sola clase). El agregado que se quedaba fuera dependía del ORDEN en
      // que el diseño declara las operaciones, que no significa nada.
      aggregates: [...new Set(emitted.map((entry) => entry.aggregate).filter(Boolean))],
      emittedBy: emitted,
      // messaging declara el payload como fieldMap directo (campo → field), no
      // como el payload de use-cases: se envuelve para reutilizar la resolución
      // de tipos. Sin esto el evento saldría solo con metadata, sin datos.
      fields: payloadFields(name, def?.payload ? { fields: def.payload } : null, {
        direction: 'output',
        domainEntities,
        domainTypes,
        inlineEnumName,
        warnings
      })
    };
  });
}

/**
 * Índice evento → operaciones que lo declaran en `emits`, con la RAÍZ de su agregado.
 *
 * La raíz y no `group.entity`, que es lo que este índice registraba: aquel sale del
 * `output.entity` de la operación, y una operación puede devolver una entidad HIJA
 * (`addProductImage` → `output: { entity: ProductImage }`) sin dejar de actuar sobre el
 * agregado entero. Registrar la hija no dejaba el evento a medias de forma visible, que
 * es lo que lo mantuvo escondido: `build` sembraba el buffer de eventos DENTRO de la
 * hija, y una hija no tiene adaptador de repositorio, así que nadie lo drena — el
 * `raise` se acumula y el evento no sale del servicio. El gate de `domainEvent` además
 * pedía el `raise` en una clase que no puede publicarlo, y su camino de menor
 * resistencia era escribirlo ahí.
 *
 * `rootOf` viene de `domain.aggregates`, que es donde el diseño dice quién es la raíz:
 * no es una heurística sobre el nombre.
 */
function emittersByEvent(services, rootOf) {
  const index = new Map();
  for (const group of services) {
    for (const operation of group.operations) {
      // Sin entidad de grupo —un barrido sin payload que mueve varias entidades cae en el
      // cajón del servicio—, los emisores son las raíces que sus transiciones mueven. Antes
      // quedaba `aggregate: null`, se descartaba, y la raíz se generaba sin buffer de eventos
      // ni drenaje: el agente tuvo que añadirlos a mano (room-booking, R8). El DSL no dice
      // cuál de ellas emite cada evento, así que todas llevan el buffer.
      const roots = group.entity
        ? [rootOf(group.entity)]
        : [...new Set((operation.transitions ?? []).map((transition) => rootOf(transition.entity)))];
      for (const eventName of operation.emits) {
        if (!index.has(eventName)) index.set(eventName, []);
        if (roots.length === 0) index.get(eventName).push({ aggregate: rootOf(group.entity), operation: operation.name });
        for (const aggregate of roots) index.get(eventName).push({ aggregate, operation: operation.name });
      }
    }
  }
  return index;
}

// ─── Seguridad (security.access → matchers del SecurityFilterChain) ──────────

// Traduce una regla de acceso del diseño a la llamada terminal de autorización
// de Spring (permitAll / authenticated / hasAnyRole / hasAnyAuthority). Los
// nombres de rol se pasan verbatim (hasRole antepone ROLE_, que es lo que emite
// el JwtAuthConverter); los permisos recurso:accion van como authority sin
// prefijo. Con roles y permisos a la vez se combinan en un único hasAnyAuthority
// (roles prefijados ROLE_), semántica "cualquiera de".
export function accessAuthority(rule) {
  if (rule.level === 'public') return 'permitAll()';
  // `optional` (DSL 2.27) entra como pública: sin token, anónima. Lo que la distingue —un bearer inválido es 401— ya lo
  // hace el resource server en TODA ruta, también en las de permitAll (BearerTokenAuthenticationFilter decide antes).
  if (rule.level === 'optional') return 'permitAll()';
  const roles = rule.roles ?? [];
  const perms = rule.permissions ?? [];
  // Los scopes del diseño llegan como authorities SCOPE_<scope> (prefijo estándar
  // del resource server de Spring para el claim scope).
  const scopes = (rule.scopes ?? []).map((s) => `SCOPE_${s}`);
  const quote = (v) => JSON.stringify(v);
  const mixed = [...roles.map((r) => `ROLE_${r}`), ...perms, ...scopes];
  if ((roles.length > 0 ? 1 : 0) + (perms.length > 0 ? 1 : 0) + (scopes.length > 0 ? 1 : 0) > 1) {
    return `hasAnyAuthority(${mixed.map(quote).join(', ')})`;
  }
  if (scopes.length > 0) return `hasAnyAuthority(${scopes.map(quote).join(', ')})`;
  if (perms.length > 0) return `hasAnyAuthority(${perms.map(quote).join(', ')})`;
  if (roles.length > 0) return `hasAnyRole(${roles.map(quote).join(', ')})`;
  if (rule.level === 'admin') return 'hasRole("admin")';
  return 'authenticated()';
}

function collectSecurity(layers, services, routeBase, warnings) {
  const sec = layers.security;
  if (!sec) return null;

  const protocol = sec.authentication?.protocol ?? 'none';
  const defaultRule = sec.access?.default ?? { level: 'required' };
  const rules = sec.access?.rules ?? {};

  // Índice operación → ruta (solo las expuestas por REST), fuente única con los
  // controllers para que los matchers no se desincronicen de los endpoints.
  const routeByOp = new Map();
  for (const svc of services) {
    for (const op of svc.operations) {
      if (op.route) routeByOp.set(op.name, op.route);
    }
  }

  const matchers = [];
  for (const [opName, rule] of Object.entries(rules)) {
    const route = routeByOp.get(opName);
    if (!route) {
      warnings.push(
        `Regla de acceso '${opName}' (security) no corresponde a ninguna operación con endpoint REST; se ignora en el SecurityFilterChain.`
      );
      continue;
    }
    matchers.push({
      method: route.method,
      path: `${routeBase}${route.path}`,
      authority: accessAuthority(rule),
      // La regla sin traducir: lo que cada generador escribe con su mecanismo (gen/access-plan.js).
      access: rule,
      audience: route.audience ?? 'users'
    });
  }

  const allRules = [defaultRule, ...Object.values(rules)];
  const usesAuthorities = allRules.some(
    (r) =>
      (r.roles?.length ?? 0) > 0 ||
      (r.permissions?.length ?? 0) > 0 ||
      (r.scopes?.length ?? 0) > 0 ||
      r.level === 'admin'
  );

  // Autenticación de clientes máquina (endpoints audience services/both).
  const rawServiceAuth = sec.authentication?.serviceAuth ?? null;
  const serviceAuth = rawServiceAuth
    ? {
        protocol: rawServiceAuth.protocol,
        validateAudience: rawServiceAuth.validateAudience === true,
        audience: rawServiceAuth.audience ?? null // null → el scaffolding usa el nombre del servicio
      }
    : null;
  const serviceClients = Object.entries(sec.serviceClients ?? {}).map(([name, def]) => ({
    name,
    description: def?.description ?? null,
    scopes: def?.scopes ?? []
  }));

  // Alcance por recurso (security.authentication.scoping). Roles, permissions y scopes son
  // globales, así que sin este bloque no hay nada declarado que distinga a un solicitante
  // permitido de uno prohibido sobre UN recurso concreto. Lo que el generador necesita de él
  // es el nombre del claim y a quién NO se acota: con eso aprovisiona el proveedor de
  // identidad, que es la mitad que antes había que parchear a mano en cada proyecto.
  // La identidad del llamante por HTTP. El campo que la recibe deja de viajar en el cuerpo: lo
  // estampa el servidor desde la credencial, igual que el listener lo estampa desde el mensaje.
  // Sin esto, el campo llegaba del cuerpo —que lo elige el llamante— y la resolución acababa en un
  // segundo campo sintético que alguien tenía que reconciliar a mano.
  const rawCallerIdentity = sec.authentication?.callerIdentity ?? null;
  // `resolvedBy` (Entidad.campo) se transporta ya PARTIDO: es lo que necesitan los dos consumidores
  // —el finder del repositorio y la nota del stub—, y partirlo en cada uno sería la misma regla
  // escrita dos veces. Null cuando la correspondencia es 1:1, que es la de por defecto.
  const resolvedBy = rawCallerIdentity?.from?.resolvedBy ?? null;
  const [resolvedEntity, resolvedField] = resolvedBy ? String(resolvedBy).split('.') : [null, null];
  const callerIdentity = rawCallerIdentity
    ? {
        field: rawCallerIdentity.field,
        source: rawCallerIdentity.from.source,
        claim: rawCallerIdentity.from.name ?? null,
        resolvedBy: resolvedBy ? { entity: resolvedEntity, field: resolvedField } : null
      }
    : null;

  const rawScoping = sec.authentication?.scoping ?? null;
  const scoping = rawScoping
    ? {
        claim: rawScoping.claim,
        over: rawScoping.over,
        error: rawScoping.error,
        exemptRoles: rawScoping.exemptRoles ?? [],
        // Los clientes máquina que no se acotan (2.21). Se reconocen en el token por el cliente de la
        // credencial, el mismo criterio que `callerIdentity` con `source: serviceClient`.
        exemptClients: rawScoping.exemptClients ?? [],
        // El recurso con el que se siembran los usuarios de prueba no exentos. Se deriva aquí y no
        // en el emisor porque lo consumen DOS —el script que siembra el realm y el arnés que pide
        // los tokens—, y cuando cada uno lo resolvía por su cuenta el desajuste tumbaba clases
        // enteras con un 403 en su `@BeforeAll`.
        //
        // Es el PRIMER `serviceClient` declarado: en un diseño con superficie M2M es el único
        // candidato que puede originar tráfico, que es lo que el escenario del alcance necesita
        // ejercitar. Sin `serviceClients` no hay nada que originar y basta un literal.
        testResource: Object.keys(sec.serviceClients ?? {})[0] ?? 'keel-scoped-resource'
      }
    : null;

  // Autorización por propietario (2.23): una entrada por entidad, con el camino al dueño ya partido
  // (relaciones y el campo final). Lo consume la nota neutral del handler (ownership.js).
  const ownership = Object.entries(sec.ownership ?? {}).map(([entity, rule]) => {
    const path = String(rule.owner).split('.');
    return {
      entity,
      owner: rule.owner,
      relations: path.slice(0, -1),
      field: path[path.length - 1],
      error: rule.error,
      operations: rule.operations ?? [],
      exemptRoles: rule.exemptRoles ?? []
    };
  });

  // Permisos que otorga cada rol (security.roleGrants): derivable al 100% del
  // diseño, se materializa como mapa estático en el JwtAuthConverter para que
  // hasAnyAuthority("<recurso>:<accion>") funcione con IdPs que solo emiten roles.
  const roleGrants = Object.entries(sec.roleGrants ?? {})
    .map(([role, permissions]) => ({ role, permissions: permissions ?? [] }))
    .filter((grant) => grant.permissions.length > 0);

  // Roles y scopes que el diseño nombra en alguna parte: es lo que el proveedor
  // de identidad de prueba tiene que existir para poder ejercitar los escenarios
  // (un usuario por rol, un client scope por scope). Ver scaffold/auth-provisioning.js.
  const roles = [
    ...new Set([...allRules.flatMap((r) => r.roles ?? []), ...Object.keys(sec.roleGrants ?? {})])
  ].sort();
  const scopes = [
    ...new Set([...allRules.flatMap((r) => r.scopes ?? []), ...serviceClients.flatMap((c) => c.scopes)])
  ].sort();

  return {
    protocol,
    matchers,
    defaultAuthority: accessAuthority(defaultRule),
    // La regla de cierre, sin traducir: quien tenga que AUTENTICARSE contra una ruta que no
    // tiene matcher propio (el arnés, contra el actuator) necesita saber qué credencial la
    // satisface, y eso no se puede leer de la cadena de Spring ya renderizada.
    defaultRule: {
      level: defaultRule.level ?? 'required',
      roles: defaultRule.roles ?? [],
      permissions: defaultRule.permissions ?? [],
      scopes: defaultRule.scopes ?? []
    },
    usesAuthorities,
    serviceAuth,
    callerIdentity,
    scoping,
    ownership,
    serviceClients,
    // Los claims que el diseño lee del token además de la forma fija del proveedor (identity-support.js).
    claimDemands: identityClaimDemands(sec),
    roleGrants,
    roles,
    scopes,
    cors: collectCors(sec.cors, routeByOp)
  };
}

// Política CORS (security.cors). El diseño declara la política; los orígenes son
// dato de despliegue y salen por configuración. Los métodos se derivan de los
// endpoints reales (mismo routeByOp que los matchers) más OPTIONS del preflight.
function collectCors(cors, routeByOp) {
  if (!cors) return null;
  const methods = [...new Set([...[...routeByOp.values()].map((route) => route.method), 'OPTIONS'])].sort();
  return {
    allowCredentials: cors.allowCredentials === true,
    allowedHeaders: cors.allowedHeaders ?? ['*'],
    exposedHeaders: cors.exposedHeaders ?? [],
    maxAgeSeconds: cors.maxAgeSeconds ?? 3600,
    methods
  };
}

// ─── Object storage (storage.buckets → política por bucket) ──────────────────

// La política de cada bucket (visibilidad, tamaño máximo, tipos permitidos) es
// del diseño, no del proveedor: viaja al fragmento de configuración para que el
// adaptador que escribe el agente la aplique sin reinventarla, y fija el límite
// de multipart de Spring.
function collectStorage(layers) {
  const storage = layers.storage;
  if (!storage) return null;
  const buckets = Object.entries(storage.buckets ?? {}).map(([name, def]) => ({
    name,
    visibility: def?.visibility ?? 'private',
    // Cuánto vale la URL firmada de este bucket. Solo tiene sentido en los privados,
    // que son los únicos que se leen por firma; el schema lo veta en los públicos.
    signedUrlTtlSeconds: def?.signedUrlTtlSeconds ?? null,
    maxSizeMb: def?.maxSizeMb ?? null,
    allowedContentTypes: def?.allowedContentTypes ?? [],
    description: def?.description ?? null
  }));
  const sizes = buckets.map((b) => b.maxSizeMb).filter((mb) => typeof mb === 'number');
  return {
    buckets,
    // Límite de subida del servlet: el mayor de los declarados (cada bucket
    // aplica además el suyo). Sin ninguno, se deja el default de Spring.
    maxSizeMb: sizes.length > 0 ? Math.max(...sizes) : null,
    hasPublicBucket: buckets.some((b) => b.visibility === 'public'),
    // Decide si el puerto FileStorage declara download: un bucket público se lee
    // del borde y el servicio nunca intermedia el binario, así que ahí el método
    // no lo invoca nadie y solo obliga al agente a implementar un camino
    // inalcanzable (ver storage.js § renderPort).
    hasPrivateBucket: buckets.some((b) => b.visibility === 'private'),
    // ¿Alguna operación LEE un bucket privado? Lo que decide si el puerto pide `download` y `signedUrl`. Un bucket privado
    // que solo aparece en entradas de subida es de solo escritura (el servicio guarda la clave y nadie lee el binario), y
    // emitir esos métodos obligaba al agente a implementar código muerto, que además la skill le mandaba reportar como hueco
    // del diseño (G140, tanda 1 de file-vault, 2026-12-11).
    readsPrivateBucket: privateBucketsRead(layers, buckets).length > 0
  };
}

/**
 * Los buckets privados que algo LEE: los que nombra un campo `file` fuera de una entrada (en una entidad o un tipo del
 * dominio, en la salida de una operación o en el payload de un evento). Las entradas (`input`) son subidas: escriben.
 */
export function privateBucketsRead(layers, buckets) {
  const privateNames = new Set(buckets.filter((bucket) => bucket.visibility === 'private').map((bucket) => bucket.name));
  const read = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (node.type === 'file' && privateNames.has(node.bucket)) read.add(node.bucket);
    for (const [key, value] of Object.entries(node)) if (key !== 'input') walk(value);
  };
  walk(layers.domain);
  walk(layers['use-cases']);
  walk(layers.messaging);
  return [...read];
}

// ─── Correo saliente (mail → puerto MailSender + adaptador SMTP) ─────────────

// Lo que el diseño decide sobre el correo, ya resuelto a la forma que consumen el
// scaffolding y el fragmento de configuración. Nada de proveedor: el servidor SMTP
// y sus credenciales son dato de despliegue y viven en parameters/<perfil>/mail.yaml.
function collectMail(layers) {
  const mail = layers.mail;
  if (!mail) return null;
  const parts = mail.delivery?.parts ?? [];
  return {
    transport: mail.delivery?.transport ?? 'smtp',
    parts,
    hasHtml: parts.includes('html'),
    hasText: parts.includes('text'),
    // Las dos partes ⇒ multipart/alternative. Con una sola el mensaje es simple, y
    // la diferencia la ve el adaptador: componer un multipart de una parte es un
    // sobre vacío alrededor del mismo cuerpo.
    multipart: parts.includes('html') && parts.includes('text'),
    attachments: mail.delivery?.attachments === true,
    sentBy: mail.sentBy ?? [],
    sender: addressSource(mail.sender),
    replyTo: addressSource(mail.replyTo),
    templating: mail.templating
      ? {
          source: mail.templating.source,
          // El cuerpo lo escribe alguien de fuera del equipo: el motor no puede
          // evaluar expresiones arbitrarias. No es un campo del DSL —sería una
          // capacidad que nada comprueba— sino la consecuencia de source: data,
          // y aquí es donde el scaffolding la lee.
          externalContent: mail.templating.source === 'data',
          declaredVariables: mail.templating.declaredVariables === true,
          // La gramática de la plantilla (DSL 2.33): `markers` es la cerrada de gen/template-markers.js.
          syntax: mail.templating.syntax ?? 'handlebars'
        }
      : null,
    description: mail.description ?? null
  };
}

function addressSource(spec) {
  if (!spec) return null;
  return {
    source: spec.source,
    address: spec.address ?? null,
    fallback: spec.fallback ?? null,
    description: spec.description ?? null
  };
}

// ─── HTTP clients salientes (http-clients → puerto + adaptador RestClient) ───

// Fallback legacy para llamadas solo-prosa: si el contract empieza por
// "MÉTODO /ruta" se parsean método, ruta y path vars para armar el esqueleto;
// con method/path estructurados en el diseño este parseo no se usa.
function parseContract(contract) {
  const match = /^\s*([A-Z]+)\s+(\S+)/.exec(contract ?? '');
  if (!match) return { method: null, path: null, pathVars: [] };
  const pathVars = [...match[2].matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  return { method: match[1], path: match[2], pathVars };
}

function resolveOutboundIdempotency(clientId, callName, call, layers, warnings) {
  const header = call.idempotency.header ?? 'Idempotency-Key';
  const hasCorrelation = Boolean(layers.api || layers.messaging);
  if (call.idempotency.keyFrom === 'correlation' && !hasCorrelation) {
    warnings.push(
      `http-clients ${clientId}.${callName}: idempotency.keyFrom 'correlation' sin capa api ni messaging — nadie abre el contexto de correlación, así que la clave sale del contenido de la petición.`
    );
    return { keyFrom: 'payload-hash', header };
  }
  return { keyFrom: call.idempotency.keyFrom, header };
}

function collectHttpClients(layers, domainTypes, inlineEnumName, warnings) {
  const clients = layers['http-clients']?.clients;
  if (!clients) return null;

  const result = [];
  for (const [clientId, def] of Object.entries(clients)) {
    const base = pascalCase(clientId);
    const calls = Object.entries(def.calls ?? {}).map(([callName, call]) => {
      // Método/ruta: preferir los campos estructurados del diseño; la prosa del
      // contract queda como fallback legacy.
      const parsed = parseContract(call.contract);
      const method = call.method ?? parsed.method;
      const path = call.path ?? parsed.path;
      const pathVars = call.path ? [...call.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]) : parsed.pathVars;
      if (!method) {
        warnings.push(
          `Llamada '${clientId}.${callName}' (http-clients): sin method/path estructurados y el contract '${call.contract}' no empieza por 'MÉTODO /ruta'; el agente debe completar el método/ruta.`
        );
      }

      const callPascal = pascalCase(callName);
      const requestOwner = `${callPascal}Request`;
      const resolveMap = (owner, fieldMap) =>
        Object.entries(fieldMap ?? {}).map(([fieldName, field]) =>
          resolveField(owner, fieldName, field, domainTypes, inlineEnumName, { persisted: false })
        );

      // Path params en el orden de aparición en la ruta; tipados si el diseño
      // los declara, String legacy si no.
      const declaredPathParams = call.request?.pathParams ?? null;
      const pathParams = pathVars.map((v) =>
        declaredPathParams?.[v]
          ? resolveField(requestOwner, v, declaredPathParams[v], domainTypes, inlineEnumName, { persisted: false })
          : { name: v, ...P.fieldType(resolveType('string')), kind: 'base' }
      );
      const queryParams = resolveMap(requestOwner, call.request?.queryParams);
      const headerParams = resolveMap(requestOwner, call.request?.headers);
      const bodyFields = resolveMap(requestOwner, call.request?.body);
      const responseFields = resolveMap(`${callPascal}Response`, call.response?.fields);

      const typed = Boolean(call.request || call.response);
      // Sin `response` declarada, en una llamada tipada o un DELETE, no hay nada que
      // devolver: el método es `void` y no se emiten Result, Response ni mapper con TODO.
      // Build los emitía vacíos, con TODO de campos y un `.body(...)` sobre una respuesta
      // sin cuerpo; la corrida asset-vault (R8) los reescribió dos veces (purgeThumbnail).
      const bodiless = Boolean(method) && !call.response && (Boolean(call.request) || method === 'DELETE');
      const hasBody = bodyFields.length > 0 || (!call.request && (method === 'POST' || method === 'PUT' || method === 'PATCH'));
      return {
        name: callName,
        method,
        path,
        pathVars,
        hasBody,
        typed,
        requestType: bodyFields.length > 0 ? requestOwner : null,
        pascal: callPascal,
        bodiless,
        responseType: bodiless ? null : `${callPascal}Response`,
        resultType: bodiless ? 'void' : `${callPascal}Result`,
        pathParams,
        queryParams,
        headerParams,
        bodyFields,
        responseFields,
        contract: call.contract ?? '',
        timeoutMs: call.timeoutMs ?? null,
        // Los 4xx que significan «ya estaba hecho» (G56): el desenlace es aplicado, no rechazado.
        appliedOn: call.appliedOn ?? [],
        // La cara saliente de la idempotencia: la clave que le mandamos al proveedor
        // para que NUESTRO reintento no ejecute su trabajo dos veces. `correlation`
        // exige que haya correlación que leer: sin api ni messaging nadie abre el
        // contexto, así que se degrada al contenido y se dice — una clave nula o
        // aleatoria pediría una ejecución nueva en cada intento.
        idempotency: call.idempotency ? resolveOutboundIdempotency(clientId, callName, call, layers, warnings) : null,
        retry: call.retry ?? null,
        circuitBreaker: call.circuitBreaker ?? null,
        fallback: call.fallback ?? null,
        instanceName: `${clientId}-${kebabCase(callName)}`,
        fallbackMethod: `${callName}Fallback`,
        // El fallback son varias sobrecargas tipadas —una por excepción que de verdad
        // significa que el proveedor no está— y todas delegan aquí, que es donde vive
        // la política. Una sola: si el cuerpo se duplicara por sobrecarga, las ramas
        // podrían divergir y el llamante no distingue por cuál entró.
        unavailableMethod: `${callName}Unavailable`
      };
    });

    // Autenticación saliente declarada en el diseño (las credenciales llegan
    // por configuración; aquí solo el mecanismo y los nombres de propiedad).
    const rawAuth = def.auth ?? null;
    const auth =
      rawAuth && rawAuth.type !== 'none'
        ? {
            type: rawAuth.type,
            headerName: rawAuth.headerName ?? 'X-Api-Key',
            tokenUrl: rawAuth.tokenUrl ?? null,
            scopes: rawAuth.scopes ?? [],
            propertyPrefix: `http-clients.${clientId}.auth`,
            registrationId: clientId
          }
        : null;

    const timeouts = calls.map((c) => c.timeoutMs).filter((t) => typeof t === 'number');
    result.push({
      id: clientId,
      purpose: def.purpose ?? '',
      clientClass: `${base}Client`,
      adapterClass: `${base}HttpAdapter`,
      mapperClass: `${base}Mapper`,
      configClass: `${base}ClientConfig`,
      beanName: `${camelCase(clientId)}RestClient`,
      baseUrlProperty: `http-clients.${clientId}.base-url`,
      envPrefix: clientId.toUpperCase().replace(/-/g, '_'),
      auth,
      readTimeoutMs: timeouts.length > 0 ? Math.max(...timeouts) : 5000,
      calls
    });
  }
  return result;
}

// ─── Dependencias con otros servidores (dependencies) ────────────────────────
//
// Capa de síntesis: no crea clientes ni listeners (ya salen de http-clients y
// messaging), solo declara por qué existen y qué hay que materializar además.
// Lo único que exige código propio es `replica`: la copia local y su política
// de lectura cuando el dato falta (onMiss).
//
// Las dos mitades del DSL —`needs` (leo un dato del proveedor) y `activations`
// (le pido trabajo)— acaban aquí como retro-enlaces colgados de las piezas ya
// resueltas, igual que `entity.replicaOf` o `sub.feedsReplica`:
//
//   operation.dependencyNeeds       ← needs cuyo `usedBy` cita la operación
//   operation.dependencyActivations ← activaciones cuyo `triggeredBy` la cita
//   call.activations                ← activaciones que salen por esa llamada HTTP
//
// `usedBy` y `triggeredBy` son el único enlace del DSL entre un caso de uso y el
// trabajo que delega: si no aterrizan en el stub del handler, el diseño declara
// una obligación que nadie ve al escribir el código.

/**
 * El reclamo del barrido de reconciliación, cuando build puede generarlo.
 *
 * Aquí el reclamo NO puede ser un lock: entre reclamar y actuar hay una llamada al
 * proveedor, y un lock solo aísla mientras dura su transacción. Hace falta una marca
 * PERSISTIDA con caducidad, y por eso el reclamo se apoya en una tabla propia del
 * generador (`reconciliation_claim`) en vez de en el lifecycle: el estado de espera no
 * puede cambiar —es justo lo que el barrido busca— así que no hay transición con la que
 * marcar. La misma familia que `processed_event` o `idempotency_record`, y por el mismo
 * motivo: es mecánica del generador, no algo que el diseño declare.
 *
 * Tres cosas tienen que salir del diseño, y si falta alguna build NO inventa nada: se
 * queda sin reclamo generado, lo dice, y el barrido vuelve a ser entero del agente.
 *
 *   · UNA sola entidad en espera. Con dos, el barrido reclama dos cosas distintas y qué
 *     significa «el lote» deja de estar definido.
 *   · Su lifecycle, que es de donde salen los estados de espera.
 *   · La MARCA TEMPORAL de la espera, que el diseño declara en `awaitingSince`. Sin ella
 *     no hay «lleva demasiado tiempo»: el estado dice que espera, no cuánto lleva. Es
 *     obligatoria junto a `reconciledBy`, así que aquí solo falta con `--wip`.
 */
function reconciliationClaim({ depId, activation, sweeper, waitingByEntity, entityByName, warnings }) {
  const gap = (reason) => {
    warnings.push(
      `dependencies: ${depId}.${activation.name} declara reconciledBy: ${sweeper.name}, pero build no puede ` +
        `generarle el reclamo — ${reason}. El barrido corre en TODAS las réplicas, así que el reclamo tiene que ` +
        `existir igual: lo escribe el agente, y el gate de calidad (familia reconciliation) lo comprueba.`
    );
    return null;
  };

  if (waitingByEntity.size === 0) return gap('ninguna operación de triggeredBy declara transitions, así que no se sabe qué entidad queda esperando');
  if (waitingByEntity.size > 1) {
    // Aquí el aviso dice ADEMÁS qué escribir, y no es un lujo: build se niega porque «el lote»
    // no está definido sobre dos entidades, pero UNO POR ENTIDAD sí lo está —cada una tiene su
    // propio reloj y su propio lote—, y esa es la forma correcta. En la corrida `refunds-http`
    // el agente llegó a ella solo, pero porque tenía delante el otro barrido del mismo diseño
    // para copiarlo; en un diseño cuyo único barrido sea este no hay ejemplo que mirar, y lo
    // que sale entonces es una consulta que LEE en vez de reclamar. Medido antes de decidir
    // generarlo: esta forma aparece en un solo diseño de los que existen, y fabricado a
    // propósito, así que lo que compensa es decir la forma, no generarla (la lista de
    // consumidores de `claim` es larga y está en la zona del generador donde equivocarse sale
    // más caro que no hacer nada).
    const nombres = [...waitingByEntity.keys()];
    const suffix = `${pascalCase(sweeper.name)}${pascalCase(activation.name)}`;
    return gap(
      `las operaciones que la disparan dejan esperando a ${nombres.join(' y ')}, y un reclamo sobre dos ` +
        `entidades no define qué es «el lote» —son dos relojes—. Escribe UNO POR ENTIDAD, que sí está ` +
        `definido: ${nombres.map((name) => `${name}Repository.claimFor${suffix}()`).join(' y ')}, cada uno ` +
        `eligiendo candidatos por el estado de espera de SU entidad y por su propio ` +
        `${activation.awaitingSince ?? '<awaitingSince>'}, con la misma forma que el reclamo que build sí ` +
        `genera (marca persistida y caducable, lote acotado, umbral leído de ` +
        `reconciliation.${kebabCase(activation.name)}.unanswered-after-seconds). El barrido llama a los dos ` +
        `y trata cada lote por separado`
    );
  }

  const [entityName, states] = [...waitingByEntity][0];
  const entity = entityByName.get(entityName);
  if (!entity?.lifecycle) return gap(`${entityName} no declara lifecycle, y los candidatos se eligen por su estado de espera`);

  // La marca sale del diseño, no de una convención de nombre: `awaitingSince` es
  // obligatorio junto a `reconciledBy` y `keel validate` ya comprobó que existe, que es
  // timestamp y que no la gestiona la auditoría. La guarda que queda es defensiva —
  // `build --wip` no exige diseño válido— y no el camino normal.
  const awaitingField = activation.awaitingSince;
  if (!awaitingField || !(entity.fields ?? []).some((field) => field.name === awaitingField)) {
    return gap(
      awaitingField
        ? `${entityName} no declara el campo ${awaitingField} que nombra su awaitingSince`
        : `la activación no declara 'awaitingSince', la marca de CUÁNDO empezó la espera (obligatoria con ` +
          `reconciledBy desde el DSL 2.10: 'keel validate' lo dice como error, esto solo se alcanza con --wip)`
    );
  }

  const suffix = `${pascalCase(sweeper.name)}${pascalCase(activation.name)}`;
  return {
    dependency: depId,
    activation: activation.name,
    entity: entityName,
    states: [...states],
    awaitingField,
    // El umbral que declara el diseño. Viaja en el descriptor porque es el DEFAULT del
    // @Value del adaptador: el valor vive en parameters/<perfil>/reconciliation.yaml, y
    // el default tiene que ser el mismo número o el diseño diría una cosa y el binario
    // otra en cuanto falte el fichero.
    unansweredAfterSeconds: activation.unansweredParameter ? null : (activation.unansweredAfterSeconds ?? DEFAULT_UNANSWERED_AFTER_SECONDS),
    // El umbral enlazado a un parámetro (DSL 2.33): se lee de su propiedad, en segundos con unitSeconds.
    unansweredParameter: activation.unansweredParameter ?? null,
    suffix,
    method: `claimFor${suffix}`,
    // La rama de `parameters/<perfil>/reconciliation.yaml` que config.js ya emite para
    // esta activación: umbral del diseño, caducidad del reclamo y cota del lote.
    configKey: kebabCase(activation.name),
    claimTimeoutMs: reconciliationClaimTimeoutMs(activation, sweeper),
    // Los tres con su clave, su variable y su default: lo que el adaptador de cada generador lee.
    parameters: reconciliationParameters(activation, sweeper)
  };
}

// El lote y la caducidad del reclamo de la reconciliación viven con su tabla (reconciliation-stores.js);
// se reexportan aquí porque keel-spring los importa del modelo.
export { RECONCILIATION_BATCH_SIZE, reconciliationClaimTimeoutMs };

function collectDependencies(layers, entities, httpClients, subscriptions, errors, events, services, warnings, service = null) {
  const declared = layers.dependencies?.dependencies;
  if (!declared) return null;

  const entityByName = new Map(entities.map((entity) => [entity.name, entity]));
  const clientById = new Map((httpClients ?? []).map((client) => [client.id, client]));
  const subscriptionByEvent = new Map((subscriptions ?? []).map((sub) => [sub.name, sub]));
  const errorByCode = new Map((errors ?? []).map((error) => [error.code, error]));
  const eventByName = new Map((events ?? []).map((event) => [event.name, event]));
  const opByName = new Map();
  for (const group of services ?? []) {
    for (const operation of group.operations) opByName.set(operation.name, operation);
  }

  const result = [];
  for (const [depId, dep] of Object.entries(declared)) {
    const needs = [];
    for (const [needName, spec] of Object.entries(dep.needs ?? {})) {
      const fetch = resolveFetch(depId, needName, spec.fetchedFrom, clientById, warnings);
      const replica = spec.replica
        ? resolveReplica(depId, needName, spec.replica, entityByName, subscriptionByEvent, errorByCode, warnings)
        : null;
      const need = {
        name: needName,
        description: spec.description ?? '',
        strategy: spec.strategy,
        usedBy: spec.usedBy ?? [],
        // El campo con el que el dato viaja en la salida, si el diseño lo declara.
        // Sin él, el dato solo sirve para decidir y no sale del servicio.
        exposedAs: spec.exposedAs ?? null,
        dtoName: spec.exposedAs ? `${pascalCase(needName)}Dto` : null,
        fetch,
        // Qué ve el cliente cuando el proveedor no da el dato. Es lo que permite a
        // http-clients.js escribir el cuerpo del fallback en vez de dejar un TODO con la
        // prosa del `fallback` de la llamada, que es lo que hacía que la política la
        // eligiera quien construía.
        onUnavailable: resolveOnUnavailable(depId, needName, spec.onUnavailable, errorByCode, warnings),
        replica
      };
      // Retro-enlace hacia la llamada, hermano del de las activaciones: sin él la
      // política del need no llega al sitio donde se escribe el fallback.
      if (need.onUnavailable && fetch?.callRef) {
        (fetch.callRef.needs ??= []).push({ dependency: depId, need });
      }
      needs.push(need);
      for (const opName of need.usedBy) {
        const operation = opByName.get(opName);
        if (!operation) continue;
        (operation.dependencyNeeds ??= []).push({ dependency: depId, need });
      }
    }

    const activations = [];
    for (const [name, spec] of Object.entries(dep.activations ?? {})) {
      const via = spec.via ?? {};
      const activation = {
        name,
        description: spec.description ?? '',
        triggeredBy: spec.triggeredBy ?? [],
        effect: spec.effect ?? '',
        // El default del schema: pedir el trabajo y esperar solo el acuse.
        awaits: spec.awaits ?? 'acknowledgement',
        onFailure: resolveOnFailure(depId, name, spec.onFailure, errorByCode, warnings),
        // La pata del silencio: qué operación programada barre los encargos que
        // nunca recibieron desenlace. Sin ella, un encargo perdido no tiene final.
        reconciledBy: spec.reconciledBy ?? null,
        // Cuánto silencio de ESTE proveedor se tolera antes de volver a insistir: es lo
        // que el barrido usa para elegir candidatos. Va por activación porque un mismo
        // barrido puede reconciliar varias y cada proveedor tarda lo suyo.
        unansweredAfterSeconds: spec.unansweredAfterSeconds ?? null,
        // O el mismo umbral desde un service.parameters (DSL 2.33): entonces es ese parámetro, resuelto como el plazo de
        // un rescate (stalledAfter), y su clave propia no se emite. Dos umbrales para la misma espera es lo que dejó la
        // corrida order de prueba-gelsa.
        unansweredAfter: spec.unansweredAfter ?? null,
        unansweredParameter: stalledParameter(spec.unansweredAfter, service),
        // Y desde cuándo se cuenta ese silencio: el campo de la entidad que estampa la
        // operación que encarga. Lo declara el diseño (DSL 2.10) porque el nombre depende
        // de lo que la marca signifique —una espera o la última revalidación— y adivinarlo
        // por convención acusaba de hueco a diseños que sí la declaraban.
        awaitingSince: spec.awaitingSince ?? null,
        http: via.client ? resolveActivationCall(depId, name, via, clientById, warnings) : null,
        // Evento propio del servicio: lo emite el agregado con raise(...), no el
        // handler. Aquí solo se resuelve su clase para poder citarla en el stub.
        event: via.publishes ? (eventByName.get(via.publishes) ?? { name: via.publishes, className: null }) : null
      };
      activations.push(activation);

      for (const opName of activation.triggeredBy) {
        const operation = opByName.get(opName);
        if (!operation) continue;
        (operation.dependencyActivations ??= []).push({ dependency: depId, activation });
      }
      // La operación que reconcilia no aparece en ningún triggeredBy —no la dispara
      // un caso de uso, la dispara el reloj—, así que sin este enlace su stub sería
      // un @Scheduled vacío sin ninguna pista de qué tiene que barrer.
      if (activation.reconciledBy) {
        const sweeper = opByName.get(activation.reconciledBy);
        // Qué queda esperando: el estado en el que dejaron la entidad las
        // operaciones que encargaron el trabajo. Es por dónde empieza el barrido.
        //
        // Si el propio barrido declara transiciones, sus `from` SON los estados que reclama: es
        // lo que dice el diseño. Si no, se infieren de los `to` de `triggeredBy`, pero sin los
        // terminales (de ahí no se sale: no hay nada que reconciliar) ni los del propio barrido
        // cuando está en su triggeredBy. Antes se tomaba la unión de todos los `to` y el reclamo
        // de asset-vault (R8) incluía QUARANTINED, un estado terminal: el agente lo quitó a mano.
        const waitingByEntity = new Map();
        const add = (entity, state) => {
          if (!waitingByEntity.has(entity)) waitingByEntity.set(entity, new Set());
          waitingByEntity.get(entity).add(state);
        };
        const ownTransitions = sweeper?.transitions ?? [];
        if (ownTransitions.length > 0) {
          for (const transition of ownTransitions) {
            for (const state of transition.from ?? []) add(transition.entity, state);
          }
        } else {
          const terminal = (entity, state) => {
            const next = layers.domain?.entities?.[entity]?.lifecycle?.transitions?.[state];
            return Array.isArray(next) && next.length === 0;
          };
          for (const opName of activation.triggeredBy ?? []) {
            if (opName === activation.reconciledBy) continue;
            for (const transition of opByName.get(opName)?.transitions ?? []) add(transition.entity, transition.to);
          }
          // Un terminal se descarta solo si la entidad conserva otro estado de espera: un
          // diseño cuya única espera está declarada sin salida sigue teniendo esa espera.
          for (const [entity, states] of waitingByEntity) {
            const alive = [...states].filter((state) => !terminal(entity, state));
            if (alive.length > 0 && alive.length < states.size) waitingByEntity.set(entity, new Set(alive));
          }
        }
        const waiting = [...waitingByEntity].flatMap(([entity, states]) =>
          [...states].map((state) => `${entity} en ${state}`)
        );
        // Lo mismo, ESTRUCTURADO. `waiting` es prosa para el stub; esto es el dato con el
        // que el arnés de integración genera su helper de envejecer la marca — la tabla, la
        // columna y los estados de los que el barrido saca sus candidatos. Sin él, un
        // escenario de reconciliación tendría que adivinar los tres, y el barrido es
        // justamente el mecanismo cuyo disparador no se alcanza de ninguna otra forma.
        const waitingTargets = [...waitingByEntity].map(([entityName, states]) => ({
          entity: entityName,
          table: entityByName.get(entityName)?.tableName ?? null,
          states: [...states],
          awaitingField: activation.awaitingSince ?? null
        }));
        if (sweeper) {
          (sweeper.reconciles ??= []).push({
            dependency: depId,
            activation,
            waiting,
            waitingTargets,
            // El reclamo que build puede generarle, o null cuando el diseño no da lo
            // que hace falta para generarlo sin inventar nada.
            claim: reconciliationClaim({ depId, activation, sweeper, waitingByEntity, entityByName, warnings })
          });
        }
      }
      // Retro-enlace hacia la llamada: es lo que permite a http-clients.js
      // escribir el cuerpo del fallback del circuit breaker con la política que
      // el diseño ya declaró en onFailure, en vez de dejar un TODO.
      if (activation.http?.callRef) {
        (activation.http.callRef.activations ??= []).push({ dependency: depId, activation });
      }
    }

    // Compensaciones. No generan código propio —son una suscripción normal—, pero sí
    // cambian lo que el agente tiene que escribir en el handler que dispara la
    // suscripción: deshacer trabajo encargado no es aplicar un cambio más. `undoes`
    // es el único dato que dice QUÉ encargo se deshace, y con él, qué entidades movió
    // ese encargo y por tanto a qué estado hay que devolverlas. Sin llevarlo hasta el
    // stub, el agente lee un handler indistinguible de cualquier otro.
    const compensations = (dep.compensations ?? []).map((item) => {
      const sub = subscriptionByEvent.get(item.onEvent);
      const undone = item.undoes ? (activations.find((a) => a.name === item.undoes) ?? null) : null;
      // Las entidades cuyo lifecycle movieron las operaciones que encargaron el
      // trabajo: son las que la compensación tiene que devolver a su sitio.
      const moves = [
        ...new Set(
          (undone?.triggeredBy ?? [])
            .flatMap((opName) => opByName.get(opName)?.transitions ?? [])
            .map((transition) => transition.entity)
        )
      ];
      const mark = { dependency: depId, description: item.description ?? '', undoes: item.undoes ?? null, moves };
      if (sub) {
        sub.compensates = mark;
        const undoOp = sub.trigger ? opByName.get(sub.trigger) : null;
        // Hay clave de deduplicación en el listener si la declara el contrato o si la pone
        // la envoltura Keel (`metadata.eventId`): las dos alimentan el mismo
        // `processed_event`, así que las dos valen como guarda de puerta.
        const deduplicated = Boolean(sub.messageId) || sub.envelope === 'keel';
        if (undoOp) undoOp.compensates = { ...mark, event: item.onEvent, deduplicated };
      }
      return {
        event: item.onEvent,
        description: item.description ?? '',
        undoes: item.undoes ?? null,
        subscription: sub ?? null
      };
    });

    result.push({
      id: depId,
      className: pascalCase(depId),
      description: dep.description ?? '',
      contractVersion: dep.contract?.version ?? null,
      contractSource: dep.contract?.source ?? null,
      needs,
      activations,
      compensations
    });
  }
  return result;
}

function resolveFetch(depId, needName, fetchedFrom, clientById, warnings) {
  if (!fetchedFrom) return null;
  const client = clientById.get(fetchedFrom.client);
  const call = client?.calls.find((c) => c.name === fetchedFrom.call) ?? null;
  if (!call) return null;
  if (!call.method) {
    warnings.push(
      `Necesidad '${depId}.${needName}' (dependencies): la llamada '${fetchedFrom.client}.${fetchedFrom.call}' no tiene method/path estructurados; el agente debe completar la hidratación a mano.`
    );
  }
  return {
    clientId: client.id,
    clientClass: client.clientClass,
    mapperClass: client.mapperClass,
    call: call.name,
    resultType: call.resultType,
    // La forma del dato, para el DTO de `exposedAs`: sale del contrato de la llamada
    // y no se vuelve a declarar en `dependencies`. Dos declaraciones de lo mismo
    // pueden divergir, y la que manda es la del proveedor.
    responseFields: call.responseFields ?? [],
    // La llamada viva, para colgarle el retro-enlace que lee http-clients.js al
    // escribir el fallback. Igual que en resolveActivationCall, y por lo mismo.
    callRef: call
  };
}

// Canal síncrono de una activación. Mismo shape que resolveFetch más `callRef`:
// la llamada viva, para colgarle el retro-enlace que lee http-clients.js.
function resolveActivationCall(depId, name, via, clientById, warnings) {
  const client = clientById.get(via.client);
  const call = client?.calls.find((c) => c.name === via.call) ?? null;
  if (!call) {
    warnings.push(
      `Activación '${depId}.${name}' (dependencies): la llamada '${via.client}.${via.call}' no existe en http-clients; el stub del handler no podrá citarla.`
    );
    return null;
  }
  return {
    clientId: client.id,
    clientClass: client.clientClass,
    mapperClass: client.mapperClass,
    call: call.name,
    resultType: call.resultType,
    instanceName: call.instanceName,
    callRef: call
  };
}

// Política declarada para cuando el proveedor no responde. Se resuelve igual que
// `onMiss` de una réplica —misma tabla de errores, mismo status por constructor—
// porque es la misma decisión en el otro lado del acoplamiento.
function resolveOnFailure(depId, name, onFailure, errorByCode, warnings) {
  if (!onFailure) return null;
  const error = onFailure.error ? errorByCode.get(onFailure.error) : null;
  if (onFailure.error && !error) {
    warnings.push(
      `Activación '${depId}.${name}' (dependencies): el error '${onFailure.error}' de onFailure no está en el catálogo de use-cases; su clase no existe todavía.`
    );
  }
  return {
    action: onFailure.action,
    error: onFailure.error ?? null,
    exceptionClass: error?.exceptionClass ?? null,
    dynamicStatus: error?.dynamicStatus ?? false,
    httpStatus: error?.http ?? 502,
    degradedTo: onFailure.degradedTo ?? null
  };
}

// Política de indisponibilidad de un need, hermana de resolveOnFailure. La acción
// `lastKnown` es la única con mecanismo propio: un almacén del último valor leído,
// acotado por `maxAgeSeconds` — y el error es lo que pasa cuando ya no queda nada lo
// bastante fresco, no un adorno.
function resolveOnUnavailable(depId, needName, onUnavailable, errorByCode, warnings) {
  if (!onUnavailable) return null;
  const error = onUnavailable.error ? errorByCode.get(onUnavailable.error) : null;
  if (onUnavailable.error && !error) {
    warnings.push(
      `Need '${depId}.${needName}' (dependencies): el error '${onUnavailable.error}' de onUnavailable no está en el catálogo de use-cases; su clase no existe todavía.`
    );
  }
  return {
    action: onUnavailable.action,
    error: onUnavailable.error ?? null,
    exceptionClass: error?.exceptionClass ?? null,
    dynamicStatus: error?.dynamicStatus ?? false,
    httpStatus: error?.http ?? 502,
    degradedTo: onUnavailable.degradedTo ?? null,
    maxAgeSeconds: onUnavailable.maxAgeSeconds ?? null
  };
}

function resolveReplica(depId, needName, replica, entityByName, subscriptionByEvent, errorByCode, warnings) {
  const entity = entityByName.get(replica.entity);
  if (!entity) return null;
  if (!entity.persisted) {
    warnings.push(
      `Réplica '${replica.entity}' (dependencies: ${depId}.${needName}): la entidad no está persistida; sin repositorio no hay dónde materializar la copia.`
    );
    return null;
  }

  // La clave con la que el proveedor identifica el recurso es, por definición, la
  // clave natural de la copia: garantiza el finder findBy<KeyField> del repositorio.
  // Salvo que sea la identidad de la copia: ya es única y ya la lee findById, y meterla
  // en la clave daba un findById duplicado (corrida order de prueba-gelsa, G6).
  if (replica.keyField !== entity.idField?.name && !(entity.naturalKey ?? []).includes(replica.keyField)) {
    entity.naturalKey = [replica.keyField, ...(entity.naturalKey ?? [])];
  }

  const keyField = entity.fields.find((field) => field.name === replica.keyField) ?? null;
  const fedBy = (replica.fedBy ?? []).map((event) => {
    const sub = subscriptionByEvent.get(event);
    if (sub) sub.feedsReplica = { dependency: depId, entity: entity.name, projectorClass: `${entity.name}Projector` };
    return { event, subscription: sub ?? null };
  });

  const onMissError = replica.onMiss?.error ? errorByCode.get(replica.onMiss.error) : null;
  if (replica.onMiss?.error && !onMissError) {
    warnings.push(
      `Réplica '${replica.entity}' (dependencies: ${depId}.${needName}): el error '${replica.onMiss.error}' de onMiss no está en el catálogo de use-cases; el Reader no compilará hasta declararlo.`
    );
  }

  entity.replicaOf = { dependency: depId, need: needName };

  return {
    entityName: entity.name,
    keyField: replica.keyField,
    keyGetter: `get${capitalizeName(replica.keyField)}`,
    ...P.replicaKey(keyField),
    fedBy,
    freshness: replica.freshness ?? null,
    projectorClass: `${entity.name}Projector`,
    readerClass: `${entity.name}Reader`,
    repositoryPort: `${entity.name}Repository`,
    onMiss: {
      action: replica.onMiss?.action ?? 'fail',
      error: replica.onMiss?.error ?? null,
      exceptionClass: onMissError?.exceptionClass ?? null,
      dynamicStatus: onMissError?.dynamicStatus ?? false,
      httpStatus: onMissError?.http ?? 409,
      degradedTo: replica.onMiss?.degradedTo ?? null
    }
  };
}

function capitalizeName(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// ─── Suscripciones de mensajería (messaging.subscriptions → consumers) ───────

/**
 * Operaciones que sacan a la misma entidad del mismo estado de partida que `op`. Son las
 * que compiten con ella: el barrido que se rinde frente al evento que confirma, dos
 * desenlaces del mismo encargo. Devuelve los nombres, para poder citarlos.
 */
function racingOperations(op, opByName) {
  if (!op) return [];
  const origins = new Set(
    (op.transitions ?? []).flatMap((t) => (t.from ?? []).map((from) => `${t.entity}|${from}`))
  );
  if (origins.size === 0) return [];
  const racing = [];
  for (const other of opByName.values()) {
    if (other.name === op.name) continue;
    const competes = (other.transitions ?? []).some((t) =>
      (t.from ?? []).some((from) => origins.has(`${t.entity}|${from}`))
    );
    if (competes) racing.push(other.name);
  }
  return racing;
}

function collectSubscriptions(layers, services, domainTypes, inlineEnumName, warnings, stack, service) {
  const subs = layers.messaging?.subscriptions ?? {};
  const domainEntities = layers.domain?.entities ?? {};

  // Lookup operación → operación CQRS (para citar el destino del dispatch y sus componentes).
  const opByName = new Map();
  for (const svc of services) {
    for (const op of svc.operations) opByName.set(op.name, op);
  }

  return Object.entries(subs).map(([name, def]) => {
    const trigger = def.triggers ?? null;
    if (trigger && !opByName.has(trigger)) {
      warnings.push(`Suscripción '${name}': triggers '${trigger}' no corresponde a ninguna operación de use-cases.`);
    }
    const triggerOp = trigger ? opByName.get(trigger) ?? null : null;
    const triggerGuard = domainGuardKind(trigger, triggerOp, triggerOp?.idempotency?.naturalKey, layers);
    const contract = def.contract ?? {};
    const external = def.channel ? layers.messaging?.channels?.[def.channel]?.external === true : false;
    const fields = payloadFields(name, { fields: def.payload }, {
      direction: 'output',
      domainEntities,
      domainTypes,
      inlineEnumName,
      warnings
    });

    return {
      name,
      source: def.source ?? null,
      channel: def.channel ?? null,
      externalChannel: external,
      trigger,
      triggerMessageClass: triggerOp?.messageClass ?? null,
      // ¿Hay una guarda EN EL DOMINIO detrás de este listener? Es lo que decide el
      // orden del registro de idempotencia: con ella, procesar y luego registrar (un
      // fallo transitorio se reintenta); sin ella, la única forma de no repetir el
      // efecto es reclamar antes, al precio de perder el mensaje si el handler falla.
      //
      // Son DOS formas, no una. La transición del agregado es la evidente. La otra la trajo
      // el DSL 2.12: con `keySource: payload-field` cuyo `keyField` participa en la clave
      // natural, la constraint del agregado ES la guarda —permanente y común a todas las
      // puertas—, y `resolveIdempotency` ya la resolvió como `guard: 'natural-key'`. Mirar
      // solo las transiciones prescribía `tryRecord` sobre una operación que sí está
      // guardada, y eso no es un matiz de estilo: introduce la carrera que se quería evitar
      // —el fallo terminal marca el evento como procesado y su reintento no llega nunca al
      // descarte—, y el gate de `check-idempotency.sh`, construido desde esta misma bandera,
      // acababa cantando KO sobre el listener correcto.
      // Y una tercera, la de la capa payments: la referencia del cobro es clave natural del registro
      // (CHK-PAYMENTS-REFERENCE-UNGUARDED lo exige), así que repetirlo responde CHARGE_ALREADY_REQUESTED
      // y no cobra dos veces. Sin ella la corrida de MercadoPago marcaba el mensaje ANTES de cobrar, y
      // un fallo transitorio de la base perdía el cobro (designGap de la suscripción).
      // La decisión es de `domainGuardKind` (domain-guard.js), la misma que lee el aviso de los
      // reintentos muertos (CHK-MSG-RETRY-AFTER-CLAIM): la clave natural es la que `resolveIdempotency`
      // dejó en la política, que solo la lleva cuando la guarda es la clave natural.
      triggerHasDomainGuard: triggerGuard !== null,
      // Cuál de las formas, que no es lo mismo a la hora de explicarla: el javadoc del
      // <Evento>Message tiene que nombrar la que de verdad frena la repetición.
      triggerGuardKind: triggerGuard,
      // La política resuelta cuando la guarda es la clave natural: el javadoc tiene que nombrar el
      // campo GUARDADO si no es el de la clave (`storedIn`, DSL 2.24), o el agente busca por uno que
      // la entidad no tiene. `storedInNote` (natural-key-guard.js) es la frase.
      triggerNaturalKeyGuard: triggerOp?.idempotency?.guard === 'natural-key' ? triggerOp.idempotency : null,
      // ¿Hay OTRO camino que saque a la entidad del mismo estado del que la saca este
      // listener? Si lo hay, los dos compiten y el guard del agregado arbitra: al perdedor
      // se le rechaza la transición, y eso es la carrera resuelta, no un fallo. Importa
      // decirlo porque tratarlo como error manda a la DLQ un mensaje perfectamente válido.
      // Se precomputa aquí —y no en el javadoc— porque contractJavadoc solo recibe `sub`.
      triggerRaces: racingOperations(triggerOp, opByName),
      // Cómo se construye el mensaje CQRS desde el payload: componente del
      // command → campo del payload que lo alimenta (null = el agente decide).
      triggerArguments: triggerArguments(def, triggerOp, fields),
      messageRecord: `${pascalCase(name)}Message`,
      listenerClass: `${pascalCase(name)}Listener`,
      topicProperty: `messaging.subscriptions.${kebabCase(name)}.topic`,
      // Nombre físico de la cola/topic de origen: saneado para el broker, igual
      // que los destinos de publicación (naming.js § brokerSafeName).
      topicDefault: brokerSafeName(
        `${def.source ? kebabCase(def.source) : kebabCase(name)}.events`,
        stack?.broker
      ),
      // La cola PROPIA de este servicio sobre ese canal, que es de dónde consume de verdad
      // en un broker con fan-out. `topicDefault` es el canal del EMISOR —un exchange en
      // RabbitMQ, un topic en SNS/SQS—, y de un exchange no se consume: cuelga de él una cola
      // por consumidor, o dos servicios suscritos al mismo canal se robarían los mensajes.
      //
      // Va por CANAL DE ORIGEN y no por suscripción a propósito: dos suscripciones que
      // comparten `source` comparten cola, que es lo que ya asume `sharesQueue()`
      // (scaffold/idempotency-check.js) para prescribir un solo listener que enruta por
      // `eventType`. Nombrarla por suscripción obligaría a bindear por routing key, y eso lo
      // decide el PUBLICADOR — que aquí es ajeno y no promete ninguna.
      queueDefault: brokerSafeName(
        `${service.name}.${def.source ? kebabCase(def.source) : kebabCase(name)}`,
        stack?.broker
      ),
      // Contrato de recepción: sin él se asume la envoltura de Keel salvo que el
      // canal sea ajeno, donde el mensaje llega plano.
      envelope: contract.envelope ?? (external ? 'none' : 'keel'),
      payloadPath: contract.payloadPath ?? null,
      format: contract.format ?? 'json',
      schemaRef: contract.schemaRef ?? null,
      discriminator: contract.discriminator ?? null,
      messageId: contract.messageId ?? null,
      unknownFields: contract.unknownFields ?? 'ignore',
      // De dónde sale la identidad de quien pide el trabajo cuando el camino es un
      // broker y no llega ningún token. El dato lo declara y lo valida el DSL, pero
      // si no llega hasta aquí no lo conoce nadie: ni el javadoc del listener, que es
      // donde el agente lee qué resolver, ni el arnés, que es quien tiene que poder
      // variarlo para escribir dos inquilinos distintos.
      // Con `resolvesTo: serviceClient` (DSL 2.33), los clientes máquina que resuelven, derivados de security.
      identity: def.identity ? { ...def.identity, admittedPublishers: admittedPublishers(layers, def) } : null,
      identityDelivery: identityDelivery(name, def.identity, contract, external, warnings),
      envelopeRecord: contract.envelope === 'wrapped' ? `${pascalCase(name)}Envelope` : null,
      fields,
      retry: def.onFailure?.retry ?? null,
      deadLetter: Boolean(def.onFailure?.deadLetter),
      // ¿Reintenta el «no existe»? Lo decide el diseño (DSL 2.33, designGap subscription-business-rejection); sin decirlo, null:
      // la heurística de la carrera de orden de dead-letter.js.
      retryNotFound: typeof def.onFailure?.retryNotFound === 'boolean' ? def.onFailure.retryNotFound : null,
      // Los rechazos de negocio con los que el mensaje se da por atendido (DSL 2.20).
      acknowledgeOn: def.onFailure?.acknowledgeOn ?? []
    };
  });
}

/**
 * Dónde tiene que escribir el arnés la identidad del emisor para que el consumidor la
 * lea por donde el contrato dice que viaja. No es una preferencia de estilo: si el
 * escenario no puede variar ese valor, todos los mensajes que entrega pertenecen al
 * mismo inquilino y el flujo multi-aplicación no es escribible.
 *
 * Devuelve null cuando el contrato no deja ningún hueco donde ponerla, avisando: el
 * caso existe (`envelope: none` es el mensaje pelado) y callarlo dejaría al diseñador
 * creyendo que su escenario discrimina emisores cuando no puede.
 */
function identityDelivery(name, identity, contract, external, warnings) {
  if (!identity?.from) return null;
  const { location, name: path } = identity.from;
  const envelope = contract.envelope ?? (external ? 'none' : 'keel');

  // Cabecera: la estampa el broker y el arnés la añade al mapa que ya compone.
  // Es la única opción que no depende de cómo se envuelva el payload.
  if (location === 'header') return { placement: 'header', name: path };

  if (envelope === 'keel') {
    // La envoltura Keel solo tiene dos ramas, y `data` la aporta el escenario en su
    // payload: lo colocable aquí es `metadata.<algo>`.
    const key = path.startsWith('metadata.') ? path.slice('metadata.'.length) : null;
    if (key && !key.includes('.')) return { placement: 'metadata', name: key };
    warnings.push(
      `Suscripción ${name}: identity.from.name '${path}' no es un campo de metadata de la envoltura Keel, así que el arnés no puede variarlo. Decláralo como 'metadata.<campo>' o como location: header.`
    );
    return null;
  }

  if (envelope === 'wrapped') {
    if (!path.includes('.')) return { placement: 'envelopeField', name: path };
    warnings.push(
      `Suscripción ${name}: identity.from.name '${path}' está anidado y el arnés solo compone campos del primer nivel de la envoltura. Aplánalo o decláralo como location: header.`
    );
    return null;
  }

  warnings.push(
    `Suscripción ${name}: con envelope 'none' el mensaje ES el payload y no hay dónde poner la identidad, que el DSL prohíbe llevar en el payload. Los escenarios de esta suscripción no podrán variar el emisor: decláralo como location: header.`
  );
  return null;
}

// Mapeo declarado (input) o identidad por nombre, sobre los componentes del
// command/query que dispara la suscripción.
function triggerArguments(def, triggerOp, fields) {
  if (!triggerOp) return [];
  const mapping = def.input ?? {};
  const payloadNames = new Set(fields.map((f) => f.name));
  const components = triggerOp.hasIdParam ? ['id', ...triggerOp.bodyFields.map((f) => f.name)] : triggerOp.bodyFields.map((f) => f.name);
  return components.map((component) => {
    const source = mapping[component] ?? (payloadNames.has(component) ? component : null);
    // DSL 2.16: un campo de la ENVOLTURA Keel (`metadata.eventId`, `metadata.occurredAt`,
    // `metadata.source`). El caso que lo trajo: una regla derivaba `dedupeKey` del eventId del
    // mensaje, el comando solo llevaba campos del payload y las dos corridas del servicio
    // añadieron el campo a mano. `crossrefs` ya garantizó que la envoltura es la Keel.
    if (typeof source === 'string' && source.startsWith('metadata.')) {
      return { component, source: source.slice('metadata.'.length), from: 'envelope' };
    }
    // La identidad del emisor no viene del payload ni se mapea: la resuelve el listener con la
    // política de `identity`, que el javadoc del mensaje ya describe en su propia línea.
    if (source === null && def.identity?.field === component) return { component, source: null, from: 'identity' };
    return { component, source, from: source ? 'payload' : null };
  });
}

function payloadEntity(payload) {
  return typeof payload === 'object' && payload?.entity ? payload.entity : null;
}

/**
 * La entidad sobre la que actúa una operación: la de su salida, la de su entrada o la que cierra su nombre. Decide la
 * ruta por convención, la idempotencia y la raíz cuya versión compara una escritura condicional (conditional-writes.js);
 * la exporta el modelo para que keel validate la derive igual.
 */
export function operationTargetEntity(opName, op, domainEntities) {
  const history = typeof op.output === 'object' && op.output?.history ? op.output.history : null;
  return payloadEntity(op.output) ?? history ?? payloadEntity(op.input) ?? entityFromOperationName(opName, domainEntities);
}

/**
 * El lote de una operación (DSL 2.30) tal como lo leen los generadores: el campo que se recorre y el value type de su
 * elemento, la confirmación (`atomicity`, null si el diseño no la decidió: lo abre OBL-BATCH-ATOMICITY-UNDECIDED), los
 * errores que fallan solo su elemento, la ejecución, el tope y lo que devuelve cada elemento con éxito.
 */
export function batchModelOf(op, resultFields) {
  const batch = op.batch;
  const over = typeof op.input === 'object' ? op.input?.fields?.[batch.over] : undefined;
  return {
    over: batch.over,
    itemType: over?.type ?? null,
    atomicity: batch.atomicity ?? null,
    itemErrors: [...(batch.itemErrors ?? [])],
    execution: batch.execution ?? 'sync',
    maxItems: over?.constraints?.maxItems ?? null,
    // La clave del lote (D13 en async, D15 en sync): `keySource` (client-key o payload-hash) y su ventana; null sin
    // idempotency. La guarda el trabajo (`batch_job`) en los dos modos.
    idempotency: op.idempotency ? { keySource: op.idempotency.keySource, ttlSeconds: op.idempotency.ttlSeconds ?? null } : null,
    resultFields
  };
}

/**
 * Una operación por lotes (DSL 2.30) tal como la escriben los cuatro generadores: su handler procesa UN elemento, así que
 * devuelve lo que `batch.output` declara para cada elemento —`<Op>ItemResult`, un DTO más— y su mensaje es un
 * ReturningCommand. El output de la operación es void (CHK-USECASES-BATCH-OUTPUT): la respuesta HTTP es la de
 * wire-contract.md § Lotes, que pone cada generador.
 */
function shapeBatchOperation(operation) {
  const { resultFields } = operation.batch;
  if (resultFields.length === 0) return;
  operation.responseDto = {
    name: `${pascalCase(operation.name)}ItemResult`,
    fields: resultFields,
    entity: null,
    description: `Lo que devuelve cada elemento del lote ${operation.name} que sale bien.`
  };
  operation.messageKind = 'returningCommand';
}

/** Qué campo del input de una query de historial (DSL 2.29) hace de cada filtro: `{ field, from, to }`, null el que falte. */
export function historyFiltersOf(op) {
  const filters = { field: null, from: null, to: null };
  const fields = typeof op?.input === 'object' ? op.input?.fields ?? {} : {};
  for (const [name, spec] of Object.entries(fields)) {
    if (spec?.historyFilter in filters && filters[spec.historyFilter] === null) filters[spec.historyFilter] = name;
  }
  return filters;
}

// Operaciones sin entidad en el payload (ej. retireProduct con input { id } y
// output void): se agrupan por la entidad cuyo nombre cierra el de la operación.
/**
 * El nombre del grupo para lo que no se pudo atribuir a ninguna entidad.
 *
 * Siempre queda algo así —una suscripción que solo anota, una operación sin payload— y su
 * cajón se llamaba `pascalCase(service.name)` a secas. Eso colisiona en cuanto el servicio
 * se llama como el plural de su agregado, que es lo NORMAL: `dispatch-orders` sobre
 * `DispatchOrder` daba `DispatchOrdersService` junto a `DispatchOrderService`.
 *
 * Dos clases que se distinguen por una «s» no se leen como dos cosas: se leen como un
 * duplicado, y alguien las fusiona. Cuando el nombre del servicio ES el plural (o el
 * singular) de un agregado, ese agregado es el sujeto del servicio, así que lo no atribuible
 * va con él y no queda ninguna clase gemela. Sin colisión, el nombre del servicio se
 * conserva: `billing` con entidades `Invoice` sigue dando `BillingService`, que es correcto.
 */
function serviceGroupName(service, domainEntities) {
  const pascal = pascalCase(service.name);
  for (const entityName of Object.keys(domainEntities)) {
    if (pascal === entityName || pascal === pluralize(entityName)) return entityName;
  }
  return pascal;
}

/**
 * El agregado que una operación mueve, cuando lo dice por sus transiciones y solo por ahí.
 *
 * Es la última señal antes de caer al nombre del servicio, y solo se usa para AGRUPAR. Exige
 * que las transiciones hablen de UNA sola entidad: con dos, «el agregado de esta operación»
 * deja de estar definido y agrupar por cualquiera de ellas sería elegir a cara o cruz — ahí
 * el nombre del servicio es la respuesta honesta.
 */
function sweptEntity(op, domainEntities) {
  const entities = [...new Set((op.transitions ?? []).map((transition) => transition.entity).filter(Boolean))];
  if (entities.length !== 1) return null;
  return domainEntities[entities[0]] ? entities[0] : null;
}

function entityFromOperationName(opName, domainEntities) {
  const pascal = pascalCase(opName);
  for (const entityName of Object.keys(domainEntities)) {
    if (pascal.endsWith(entityName) || pascal.endsWith(pluralize(entityName))) return entityName;
  }
  return null;
}

// Deriva los campos de un payload: explícitos (fields) o desde la entidad,
// aplicando las exclusiones de mapping.md según la dirección.
function payloadFields(opName, payload, { direction, domainEntities, domainTypes, inlineEnumName, relations: relationCtx = null, warnings = [] }) {
  if (!payload || payload === 'void') return [];

  if (payload.fields) {
    return Object.entries(payload.fields).map(([fieldName, field]) =>
      asPayloadField(
        resolveField(pascalCase(opName), fieldName, field, domainTypes, inlineEnumName, { persisted: false }),
        direction
      )
    );
  }

  const entity = domainEntities[payload.entity];
  if (!entity) return [];

  // exclude admite dot-paths hacia una relación, una entidad hija o un value object. Los que
  // recortan un campo de un agregado EMBEBIDO (`brand.createdAt`) los aplica build: el recorte
  // viaja con el campo `refDto` y collectRefDtos saca de ahí la proyección (el <E>RefDto
  // recortado, o una variante si otras operaciones lo piden entero). El resto —hija, value
  // object— no cabe en un DTO plano y se avisa para que el agente lo recorte al escribir el
  // DTO: nunca se ignora en silencio. La ruta ya viene validada por `keel validate`.
  const excludePaths = payload.exclude ?? [];
  const exclude = new Set(excludePaths.filter((path) => !path.includes('.')));
  const nestedPaths = excludePaths.filter((path) => path.includes('.'));

  // El campo de estado del `lifecycle` NO entra en una entrada derivada, aunque no esté
  // marcado `generated`: quien lo mueve es la máquina de estados que el propio dominio
  // declara —`createProduct` lo pone en su `default`, `retireProduct` lo mueve por su
  // `transitions`—, nunca el cliente. Colarlo en el DTO no era ruido inofensivo: con
  // `required: true` en el dominio, el DTO salía con `@NotNull` y el camino feliz de la
  // creación respondía 400 hasta que el agente lo quitaba a mano. Dos generaciones
  // seguidas lo reportaron y lo corrigieron igual, que es la señal de que le toca a build.
  // Una operación que SÍ quiera recibir el estado lo declara en `input.fields`, y ese
  // camino no pasa por aquí.
  const lifecycleField = direction === 'input' ? entity.lifecycle?.field : null;

  const fields = [];
  const defaulted = [];
  for (const [fieldName, field] of Object.entries(entity.fields ?? {})) {
    if (exclude.has(fieldName)) continue;
    // Un id que nadie genera ni calcula lo asigna QUIEN da de alta (el código de producto B0001 de shop-api): es
    // entrada. Descartarlo, como a un id generado, dejaba el alta sin su clave en los tres generadores.
    if (direction === 'input' && (field.generated || field.computed)) continue;
    if (fieldName === lifecycleField) continue;
    if (direction === 'output' && field.sensitive) continue;
    // Lo que no se puede decidir mecánicamente: un campo con `default` puede ser una
    // preferencia que el cliente sobreescribe (`currency: EUR`) o estado interno que
    // decide el dominio (un contador de intentos). Build no lo adivina —lo pone en la
    // entrada, que es lo que dice el diseño— pero lo enumera: si el diseñador quería lo
    // segundo, la respuesta está en el DSL (`input.exclude`) y no en el código.
    if (direction === 'input' && field.default !== undefined) defaulted.push(fieldName);
    // Y en la entrada es obligatorio, aunque el dominio no lo diga (un id no lleva `required`): sin él no hay alta.
    const declared = direction === 'input' && field.id ? { ...field, required: true } : field;
    fields.push(asPayloadField(resolveField(payload.entity, fieldName, declared, domainTypes, inlineEnumName, { persisted: false }), direction));
  }
  if (defaulted.length > 0) {
    warnings.push(
      `Operación '${opName}': la entrada derivada de '${payload.entity}' incluye ${defaulted.map((name) => `'${name}'`).join(', ')}, ` +
        `con 'default' declarado en domain. El cliente puede mandarlos y sobreescribir el valor del dominio; si son estado interno, ` +
        `sácalos con 'input.exclude' en use-cases.keel.yaml en vez de dejar que el handler los ignore.`
    );
  }

  // Las relaciones son parte del recurso, no un detalle de persistencia: una
  // referencia a otro agregado se proyecta como su id y una entidad hija como su
  // propio DTO. Omitirlas por defecto dejaba payloads incompletos (sin categoryId,
  // sin images) sin que el diseño hubiera declarado ningún exclude.
  const consumed = new Set();
  fields.push(
    ...relationPayloadFields(opName, payload, entity, { direction, relations: relationCtx, exclude, nestedPaths, consumed, warnings, domainEntities, domainTypes })
  );
  for (const path of nestedPaths) {
    if (!consumed.has(path)) warnings.push(nestedExcludeWarning(opName, payload.entity, path, entity, domainTypes));
  }
  return fields;
}

/**
 * El tipo con el que viaja la referencia a una entidad: el de SU id, reducido a su base (un value type escalar viaja
 * como su base). Sin id declarado, uuid, que es lo que el generador le pone. Hasta la corrida de control de shop-api
 * toda referencia salía uuid, y con una raíz de id `long` los tres generadores emitían `Guid?`/`UUID`/`string` donde
 * el dominio guardaba un número: el mapper no cerraba y el agente lo cambió a mano.
 */
function refIdBase(domainEntities, domainTypes, entityName) {
  const id = Object.values(domainEntities?.[entityName]?.fields ?? {}).find((field) => field?.id);
  const resolved = resolveType(id?.type ?? 'uuid', domainTypes);
  return resolved.kind === 'base' || resolved.kind === 'scalar-vt' ? resolved.base : 'uuid';
}

/**
 * La relación INVERSA de una uno-a-muchos hacia otra raíz: la many-to-one (o one-to-one) del destino que apunta de vuelta
 * al origen (`ProductInOrder.cart` para `Cart.products`). Es la FK por la que se leen las filas. Si hay varias, ninguna:
 * elegir una sería adivinar.
 */
export function inverseRelationOf(domainEntities, ownerName, rel) {
  const candidates = Object.entries(domainEntities?.[rel.entity]?.relations ?? {}).filter(
    ([, other]) => other?.entity === ownerName && (other.cardinality === 'many-to-one' || other.cardinality === 'one-to-one')
  );
  return candidates.length === 1 ? { relation: candidates[0][0], entity: rel.entity, owner: ownerName } : null;
}

// Proyección de las relaciones de la entidad sobre el payload.
function relationPayloadFields(opName, payload, entity, { direction, relations: relationCtx, exclude, nestedPaths = [], consumed = new Set(), warnings, domainEntities = {}, domainTypes = {} }) {
  if (!relationCtx) return [];
  const { internalOf, hasPersistence } = relationCtx;
  const embed = new Set(payload.embed ?? []);
  const projected = [];

  for (const [relName, rel] of Object.entries(entity.relations ?? {})) {
    if (exclude.has(relName)) continue;
    const { kind, backReference } = classifyRelation(payload.entity, rel, internalOf, hasPersistence);
    if (kind === 'unsupported') {
      // Una uno-a-muchos hacia OTRA raíz («el carrito y sus líneas», cuando la línea es raíz porque cambia de dueño al
      // hacer el pedido). No la guarda el agregado —sus filas son de la otra raíz—, pero es parte de la respuesta: se
      // proyecta como la lista de `<Destino>Dto`, leída por lote por la relación INVERSA del destino (su many-to-one
      // hacia aquí), y el mapper la recibe como parámetro, como un `RefDto`. Hasta la corrida de control de shop-api se
      // saltaba en silencio y la respuesta de getCart salía sin sus líneas en los tres generadores.
      const inverse = direction === 'output' ? inverseRelationOf(domainEntities, payload.entity, rel) : null;
      if (inverse) {
        if (exclude.has(relName)) continue;
        const dtoName = `${rel.entity}Dto`;
        projected.push(
          relationField({
            name: relName,
            type: P.namedType(dtoName, { list: true }),
            element: P.namedElement(dtoName),
            kind: 'childDto',
            childEntity: rel.entity,
            list: true,
            inverse,
            required: false,
            description: rel.description
          })
        );
      } else if (direction === 'output' && hasPersistence) {
        warnings.push(
          `${payload.entity}.${relName}: es ${rel.cardinality} hacia la raíz ${rel.entity} y ${rel.entity} no tiene la relación inversa (una many-to-one hacia ${payload.entity}): no hay por dónde leerla y no sale en la respuesta. Declara la inversa en ${rel.entity}, o haz de ${rel.entity} una entidad interna del agregado.`
        );
      }
      continue;
    }
    if (backReference) {
      // Apuntar al padre no se proyecta como objeto —eso encadenaría hija → raíz → hijas
      // y devolvería el agregado entero dos veces—, pero SU ID sí es parte del recurso.
      // Una entidad hija se proyecta de dos formas y las dos pasan por aquí: anidada en el
      // payload de su raíz, y SUELTA cuando una operación la declara como su `output`
      // (`output: { entity: <Hija> }`). En el segundo caso, un DTO sin el id del padre no
      // dice a qué padre pertenece y el consumidor no tiene forma de recomponerlo; en el
      // primero es una redundancia inofensiva, y es el mismo record en los dos sitios.
      // No entra en el input: quien crea la hija ya nombra al padre en la ruta.
      if (direction !== 'output') continue;
      const parentId = `${relName}Id`;
      if (exclude.has(parentId)) continue;
      const parentBase = refIdBase(domainEntities, domainTypes, rel.entity);
      projected.push(
        relationField({
          name: parentId,
          type: P.fieldType(resolveType(parentBase)),
          // `parentId` y no `base`: el mapper no puede derivarlo de la entidad —el dominio
          // es puro y una hija no guarda un puntero a su raíz, la FK vive en persistencia—,
          // así que entra como PARÁMETRO del método, igual que un `refDto`. Es lo que hace
          // que el compilador no deje olvidarlo en vez de dejar un TODO que sale a null.
          kind: 'parentId',
          base: parentBase,
          parentEntity: rel.entity,
          required: Boolean(rel.required),
          description: rel.description
        })
      );
      continue;
    }

    if (kind === 'external') {
      // embed: el diseño pide el objeto anidado en vez del id (p. ej. 'category'
      // en vez de 'categoryId'). Es su propio DTO de referencia, sin relaciones,
      // para que la proyección no encadene agregado tras agregado.
      if (embed.has(relName) && direction === 'output') {
        const dtoName = `${rel.entity}RefDto`;
        // `brand.createdAt`: un campo del agregado embebido que esta operación no deja ver.
        // Solo un nivel —un value object dentro del embebido (`brand.price.currency`) sigue
        // siendo del agente—, y ordenado para que dos operaciones con el mismo recorte
        // compartan proyección.
        const refExclude = [];
        for (const path of nestedPaths) {
          const [head, ...rest] = path.split('.');
          if (head !== relName || rest.length !== 1) continue;
          refExclude.push(rest[0]);
          consumed.add(path);
        }
        projected.push({
          ...relationField({
            name: relName,
            type: P.namedType(dtoName),
            element: P.namedElement(dtoName),
            kind: 'refDto',
            refEntity: rel.entity,
            required: Boolean(rel.required),
            description: rel.description
          }),
          refExclude: [...new Set(refExclude)].sort()
        });
        continue;
      }
      const name = `${relName}Id`;
      if (exclude.has(name)) continue;
      const refBase = refIdBase(domainEntities, domainTypes, rel.entity);
      const reference = relationField({ name, type: P.fieldType(resolveType(refBase)), kind: 'base', base: refBase, required: Boolean(rel.required), description: rel.description });
      // En la ENTRADA, una relación obligatoria es presencia como la de cualquier campo: sin la regla,
      // un alta sin `categoryId` llegaba al handler con null y respondía 500 en vez de 400 (corrida catalog
      // de keel-nest; keel-spring tampoco ponía el @NotNull). Las reglas salen de la proyección, igual que
      // las de un campo propio.
      if (direction === 'input' && rel.required) {
        const { validation, inputValidation } = P.fieldDetails({ name, type: refBase, required: true }, resolveType(refBase), { fieldName: name });
        Object.assign(reference, { validation, inputValidation });
      }
      projected.push(reference);
      continue;
    }

    // Entidad hija del agregado.
    const toMany = rel.cardinality === 'one-to-many' || rel.cardinality === 'many-to-many';
    if (direction === 'input') {
      warnings.push(
        `Operación '${opName}': la entidad hija ${rel.entity} (${relName}) no entra en el input; si el flujo la recibe anidada, el agente debe modelarla (conventions/mapping.md).`
      );
      continue;
    }
    const dtoName = `${rel.entity}Dto`;
    projected.push(
      relationField({
        name: relName,
        type: P.namedType(dtoName, { list: toMany }),
        element: P.namedElement(dtoName),
        kind: 'childDto',
        childEntity: rel.entity,
        list: toMany,
        required: Boolean(rel.required),
        description: rel.description
      })
    );
  }
  // G48 (corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): «el DTO de una entidad hija lleva SIEMPRE el
  // id de su raíz» (use-cases.md), también cuando la hija no declara la relación de vuelta (`Booking`, de la que solo
  // `Room.bookings` habla). Sin esto el id salía solo con la back-reference, y los cuatro agentes lo añadieron a mano a
  // seis DTOs sellados y a su mapper. Es el mismo campo `parentId`: el mapper lo recibe por parámetro.
  const owner = direction === 'output' ? internalOf.get(payload.entity) : null;
  if (owner && !projected.some((field) => field.kind === 'parentId')) {
    const parentId = `${owner.root.charAt(0).toLowerCase()}${owner.root.slice(1)}Id`;
    if (!exclude.has(parentId)) {
      const parentBase = refIdBase(domainEntities, domainTypes, owner.root);
      projected.push(
        relationField({
          name: parentId,
          type: P.fieldType(resolveType(parentBase)),
          kind: 'parentId',
          base: parentBase,
          parentEntity: owner.root,
          required: true,
          description: `El ${owner.root} al que pertenece.`
        })
      );
    }
  }
  return projected;
}

// Campo de payload derivado de una relación, con la misma forma que los campos
// resueltos por resolveField (todo render interpola estas propiedades).
// `type` y `element` son propiedades de la proyección: el tipo del campo y el de su elemento
// (por defecto, el mismo).
function relationField({ name, type, element = null, kind, base = null, childEntity = null, refEntity = null, parentEntity = null, list = false, required = false, description = null, inverse = null }) {
  return {
    name,
    // La relación del destino por la que se leen las filas de una colección hacia otra raíz (inverse-collections.js).
    ...(inverse ? { inverse } : {}),
    ...type,
    list,
    ...(element ?? P.namedElement(P.typeNameOf(type))),
    kind,
    base,
    bucket: null,
    childEntity,
    refEntity,
    parentEntity,
    isId: false,
    required,
    unique: false,
    generated: false,
    computed: null,
    sensitive: false,
    wireName: null,
    description: description ?? null,
    validation: [],
    columns: [],
    initializer: null
  };
}

// Ajuste de un campo resuelto al entrar en un payload. Un campo `file` en la
// entrada es una subida binaria, no una cadena: el mensaje lo transporta como
// subida (la proyección dice con qué tipo) y el endpoint se expone multipart. En la salida sigue siendo la
// clave del objeto en su bucket (String), que es lo que guarda el dominio.
function asPayloadField(field, direction) {
  if (direction !== 'input' || field.base !== 'file' || field.list) return field;
  return {
    ...field,
    ...P.uploadType(),
    kind: 'fileUpload',
    file: true,
    inputRules: field.required ? [{ rule: 'notNull' }] : [],
    elementInputRules: [],
    ...P.uploadValidation(field.required)
  };
}

// Mensaje del dot-path de exclude que el scaffolding no puede aplicar sobre su DTO plano:
// dice qué falta y quién lo completa, para que el hueco sea visible en la salida de build.
function nestedExcludeWarning(opName, entityName, path, entity, domainTypes) {
  const [head, ...rest] = path.split('.');
  const nested = rest.join('.');
  const prefix = `Operación '${opName}': exclude '${path}' de ${entityName}`;

  if (entity.relations?.[head]) {
    // El id de la RAÍZ es el único campo del DTO de una hija que no se recorta nunca: es
    // convención escrita (`dsl/use-cases.md § output`), porque el record es el mismo cuando la
    // hija se devuelve suelta —donde el id del padre es imprescindible— que cuando va anidada.
    // Decirle al agente que lo quite es lo que le hizo poner un @JsonIgnore a mano en la
    // corrida `catalog`, y con él el DTO suelto se queda sin el id de su padre.
    const parentId = `${entityName.charAt(0).toLowerCase()}${entityName.slice(1)}Id`;
    if (nested === parentId) {
      return `${prefix}: el id de la raíz viaja SIEMPRE en el DTO de una hija (dsl/use-cases.md § output) — no se recorta, y anidado es redundante, no una fuga. Quita el exclude del diseño o acepta la redundancia; no toques el DTO.`;
    }
    return `${prefix}: el DTO anidado de la relación '${head}' se genera completo — el agente debe quitarle '${nested}' (conventions/mapping.md).`;
  }
  const type = entity.fields?.[head]?.type;
  if (type && domainTypes?.[type]?.fields) {
    return `${prefix}: el value object '${type}' sale entero en el DTO — el agente debe recortar '${nested}' al escribir el DTO de respuesta (conventions/mapping.md).`;
  }
  return `${prefix}: build no puede aplicarlo a su DTO plano — revísalo al escribir el DTO de respuesta (conventions/mapping.md).`;
}

// Parámetros de ruta de una operación, en orden de aparición en el path. Cada
// {segmento} se resuelve contra el input del diseño para heredar su tipo; si no
// hay campo homónimo se asume el id del agregado (UUID) y se avisa, porque el
// contrato HTTP queda a medias sin él.
function resolvePathParams(opName, route, inputFields, warnings) {
  if (!route) return [];
  const names = [...String(route.path).matchAll(/\{(\w+)\}/g)].map((match) => match[1]);

  return names.map((name) => {
    const field = inputFields.find((f) => f.name === name);
    if (field) return { ...field, fromPath: true };
    if (name !== 'id') {
      warnings.push(P.messages.pathParamFallback(opName, route.path, name));
    }
    return {
      name,
      ...P.fieldType(resolveType('uuid')),
      list: false,
      ...P.elementType(resolveType('uuid')),
      kind: 'base',
      base: 'uuid',
      isId: name === 'id',
      required: true,
      validation: [],
      columns: [],
      initializer: null,
      fromPath: true
    };
  });
}

// Ruta de una operación: endpoint explícito > convención CRUD (auto) > fallback POST.
//
// `schedule` NO entra en esta guarda, y la diferencia costó cuatro escenarios en una corrida.
// Un barrido puede tener DOS disparadores —el reloj y una llamada manual—, y el diseño lo dice
// declarando las dos cosas: `schedule` en use-cases y su entrada en `api.endpoints`, con su regla
// de acceso. Descartar la ruta por tener `schedule` dejaba la operación sin controller, la
// petición caía en el patrón hermano (`GET /messages/{id}` para un `POST /messages/purge`) y
// respondía 405 — con el agravante de que build no avisaba de nada, así que el agente de código
// acababa escribiendo el mapping a mano y el siguiente `build --force` se lo llevaba por delante.
// Lo que sí sigue sin exponerse es el barrido que NO declara endpoint: ver más abajo.
/**
 * La política de idempotencia de una operación, con su guarda ya resuelta.
 *
 * `guard` es `natural-key` cuando la clave es un campo del input que participa en la clave natural
 * de la entidad que la operación escribe —o acaba en uno que participa, si declara `storedIn`—: ahí la constraint de la base es la guarda, cubre todas
 * las puertas por igual y no caduca. En cualquier otro caso es `store`, y el generador emite el
 * registro de claves.
 */
function resolveIdempotency(op, targetEntity, layers) {
  const idempotency = op.idempotency ?? null;
  if (!idempotency) return null;
  if (idempotency.keySource !== 'payload-field') return { ...idempotency, guard: 'store' };

  const naturalKey = layers?.persistence?.entities?.[targetEntity]?.naturalKey ?? [];
  // El campo que se compara con la clave natural es `storedIn` si el diseño lo declara (DSL 2.24):
  // la clave del input acaba, derivada por una rule, en un campo que se llama de otra forma.
  const guard = guardedByNaturalKey(idempotency, naturalKey) ? 'natural-key' : 'store';
  // La entidad viaja con la política: quien la consume (el gate) necesita resolver el finder de
  // la clave natural, y la operación no lleva su entidad objetivo por ningún otro sitio.
  return {
    ...idempotency,
    guard,
    entity: guard === 'natural-key' ? targetEntity : null,
    naturalKey: guard === 'natural-key' ? naturalKey : null
  };
}

export function resolveRoute(opName, op, api, targetEntity, warnings) {
  if (op.internal || !api) return null;

  // Público del endpoint (users | services | both): el propio, el default de la
  // capa api o users. Decide en qué SecurityFilterChain cae la ruta cuando el
  // diseño valida la audiencia de los tokens M2M (ver collectSecurity).
  const defaultAudience = api.defaultAudience ?? 'users';

  const explicit = api.endpoints?.[opName];
  if (explicit) {
    // Un lote por elemento (también el asíncrono) responde el status del método, 207 o 202 (batchSuccessStatus), no
    // el de este endpoint: lo mismo que calla CHK-API-POST-NO-STATUS.
    if (explicit.method === 'POST' && explicit.successStatus == null && op.batch?.atomicity !== 'per-item') {
      warnings.push(
        `Operación '${opName}': endpoint POST sin successStatus; se asume ${defaultStatus('POST', opName)}. Decláralo en api.keel.yaml si el contrato es otro.`
      );
    }
    return {
      method: explicit.method,
      path: explicit.path,
      status: explicit.successStatus ?? defaultStatus(explicit.method, opName),
      audience: explicit.audience ?? defaultAudience
    };
  }
  // Sin endpoint declarado, un barrido no se expone: su disparador es el reloj y nadie ha decidido
  // que además tenga puerta. Inferirle una por convención CRUD —o peor, por el fallback POST— le
  // abriría al mundo una operación que el diseño no publicó, y rompería la doctrina que sostienen
  // el aviso de `crossrefs.js` sobre el schedule sin efecto declarado y § Lo que no tiene escenario
  // de validation-scenarios.md, que dan por hecho que un barrido no se alcanza desde fuera.
  if (op.schedule || !api.auto) return null;

  const prefix = CRUD_PREFIXES.find((p) => opName.startsWith(p) && opName.length > p.length);
  if (prefix) {
    const rest = opName.slice(prefix.length);
    const collection = `/${kebabCase(prefix === 'list' ? rest : pluralize(rest))}`;
    switch (prefix) {
      case 'create':
        return { method: 'POST', path: collection, status: 201, audience: defaultAudience };
      case 'list':
        return { method: 'GET', path: collection, status: 200, audience: defaultAudience };
      case 'get':
        return { method: 'GET', path: `${collection}/{id}`, status: 200, audience: defaultAudience };
      case 'update':
        return { method: 'PUT', path: `${collection}/{id}`, status: 200, audience: defaultAudience };
      case 'delete':
        return { method: 'DELETE', path: `${collection}/{id}`, status: 204, audience: defaultAudience };
    }
  }

  warnings.push(`Operación '${opName}' sin endpoint explícito ni patrón CRUD: se expone como POST /${kebabCase(opName)} (revísala).`);
  return { method: 'POST', path: `/${kebabCase(opName)}`, status: 200, fallback: true, audience: defaultAudience };
}

// 201 solo cuando la operación crea un recurso nuevo. Un POST de transición de
// estado (/products/{id}/retire) o de consulta en lote responde 200: asumir 201
// por el verbo rompe el contrato declarado en los escenarios de validación.
function defaultStatus(method, opName = '') {
  if (method === 'POST') return opName.startsWith('create') ? 201 : 200;
  if (method === 'DELETE') return 204;
  return 200;
}
