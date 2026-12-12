import { FRAMEWORK_ERRORS, overrideFor, conditionalUniquenessToken } from './framework-errors.js';
import { admittedPublishers, requiredScopes } from './gen/subscription-publishers.js';
import { obligationFor } from './obligations.js';
import { checkFor } from './checks.js';
import { FAILURE_REASONS, SAVED_CARD_FIELDS } from './payment-vocabulary.js';
import { implicitDefaults } from './structural-defaults.js';
import { splitScenarioBlocks, scenarioFamilyOf, scenarioIdOf, scenarioBody, parseCoverageMatrix, conventionsText } from './scenario-blocks.js';
import { versionedRouteBase, operationTargetEntity } from './gen/model.js';
import { screamingSnake } from './gen/naming.js';
import { guardedByNaturalKey } from './gen/natural-key-guard.js';
import { conditionalWritesOfLayers, undecidedConditionalWrites } from './gen/conditional-writes.js';
import { undecidedClientSorts } from './gen/pagination.js';
import { undecidedConstraintPrecedence } from './gen/constraint-precedence.js';
import { domainGuardKind } from './gen/domain-guard.js';
import { declaredDeadlines } from './gen/deadlines.js';
import { KEY_REQUIRED_CODE } from './gen/idempotency-key.js';
import { declaredChecks, declaredComputed, checkPaths, checkCondition, resolveCheckPath, resolveFieldType, sameAggregate, operationsWriting } from './gen/entity-checks.js';
import { readScopesOfLayers, optionalAuthRules } from './gen/read-scope.js';
import { declaredLifecycles, restoringOperations, personalFieldsOfAggregate, incomingReferences, substituteProblem, aggregateIndex, FROM_DELETED } from './gen/data-lifecycle.js';
import { historyRoots, historyQueries, historyFilterFields, isPersistedRoot, HISTORY_FILTERS } from './gen/history.js';
import { batchOperations, batchExecutionOf, batchOverField, batchHttpEntry, batchForeignEntries, BATCH_SYNC_MAX_ITEMS, BATCH_MULTI_STATUS } from './gen/batch.js';

const BASE_TYPES = new Set(['string', 'text', 'int', 'long', 'decimal', 'boolean', 'uuid', 'date', 'timestamp', 'json', 'file']);

// Statuses de éxito que por definición de HTTP no llevan cuerpo. El schema de api
// limita successStatus a 2xx, así que 304 no es alcanzable, pero se enumera igual:
// la regla es del protocolo, no del rango que hoy admita el schema.
const STATUSES_WITHOUT_BODY = new Set([204, 205, 304]);

// ─── Los plazos de negocio sobre el estado (DSL 2.26, lifecycle.deadlines) ──────────────────────────────────────

/** ¿Es `fieldName` un timestamp de la entidad, directo o por un tipo nominal cuya base lo es? */
function isTimestampField(entity, fieldName, domainTypes) {
  const type = entity?.fields?.[fieldName]?.type;
  return type === 'timestamp' || domainTypes?.[type]?.base === 'timestamp';
}

/** Las transiciones que una operación declara sobre una entidad: `[{ from: [...], to }]`. */
const transitionsOn = (op, entityName) => (op?.transitions ?? []).filter((transition) => transition?.entity === entityName);

/**
 * Cada plazo declarado contra el resto del diseño. Lo mecanizable es la forma: que el destino sea una arista, que se cuente
 * desde un timestamp, que el parámetro exista, que la operación que caduca sea la que dice ser y que el error de una
 * acción tardía lo declaren las operaciones que la sufrirían. Lo que no se ve en el YAML —que alguien ESTAMPE `since` al
 * entrar en el estado, que es prosa de las rules— lo pregunta la revisión (REV-DOMAIN-DEADLINE-SINCE).
 */
function checkDeadlines(layers, manifest, error, warnIn) {
  const domainEntities = layers.domain?.entities ?? {};
  const operations = layers['use-cases']?.operations ?? {};
  // Sin manifiesto (una llamada que solo pasa las capas) no se puede saber; con él, un parámetro citado que no está es
  // desconocido aunque el servicio no declare ninguno.
  const parameters = manifest ? (manifest.parameters ?? {}) : null;
  for (const { entityName, entity, state, deadline } of declaredDeadlines(layers)) {
    const where = `domain: ${entityName}.lifecycle.deadlines.${state}`;
    const targets = entity.lifecycle.transitions?.[state];
    if (!targets || !targets.includes(deadline.to)) {
      error(
        'CHK-DOMAIN-DEADLINE-TO-UNDECLARED',
        targets
          ? `${where}.to: '${deadline.to}' no es una arista de transitions.${state} (${targets.join(', ') || 'terminal'}) — la caducidad sería una transición que el guard del lifecycle rechaza siempre`
          : `${where}: '${state}' no es un estado de origen de transitions — un plazo sobre un estado del que no se sale no puede vencer en nada`
      );
    }
    if (!isTimestampField(entity, deadline.since, layers.domain?.types)) {
      error(
        'CHK-DOMAIN-DEADLINE-SINCE-INVALID',
        entity.fields?.[deadline.since]
          ? `${where}.since: '${deadline.since}' no es un timestamp de ${entityName} — el plazo se cuenta desde un instante`
          : `${where}.since: ${entityName} no tiene el campo '${deadline.since}'`
      );
    }
    const parameter = deadline.after?.parameter;
    if (parameter && parameters && parameters[parameter]?.type !== 'int') {
      error(
        'CHK-DOMAIN-DEADLINE-PARAM-UNKNOWN',
        parameters[parameter]
          ? `${where}.after.parameter: '${parameter}' es ${parameters[parameter].type}, y un plazo es un número entero de su unidad`
          : `${where}.after.parameter: '${parameter}' no está en service.parameters`
      );
    }
    const by = operations[deadline.by];
    const byProblems = [];
    if (!by) byProblems.push(`la operación '${deadline.by}' no existe`);
    else {
      if ((by.kind ?? 'command') !== 'command') byProblems.push('no es un command');
      if (by.internal !== true) byProblems.push('no es internal (la despacha el cronómetro, no un cliente)');
      if (by.schedule) byProblems.push('declara schedule (no es un barrido: la despacha el cronómetro por cada entidad vencida)');
      if (!inputNamesOf(by, domainEntities).some((name) => idNamesOf(entityName, entity).includes(name))) {
        byProblems.push(`su entrada no lleva el id de ${entityName} (${idNamesOf(entityName, entity).slice(0, 2).join(' o ')})`);
      }
      if (!transitionsOn(by, entityName).some((transition) => (transition.from ?? []).includes(state) && transition.to === deadline.to)) {
        byProblems.push(`no declara la transición ${state} → ${deadline.to} de ${entityName}`);
      }
    }
    if (byProblems.length > 0) error('CHK-DOMAIN-DEADLINE-BY-INVALID', `${where}.by: ${byProblems.join('; ')}`);
    if (deadline.lateAction === undefined) {
      warnIn(
        `domain.${entityName}.lifecycle.deadlines.${state}`,
        'CHK-DOMAIN-DEADLINE-LATE-UNDECIDED',
        `${where}: sin lateAction — vencido el plazo y antes de que la caducidad pase, ¿una transición que sale de '${state}' hacia otro destino se rechaza o se admite? ` +
          `Rechazarla rompe al cliente que llega en el último segundo; admitirla vende lo que el negocio ya daba por caducado. Escribe lateAction: { error: <CODE> } o lateAction: allow`
      );
    }
    const lateCode = deadline.lateAction?.error;
    if (lateCode) {
      for (const [opName, op] of Object.entries(operations)) {
        if (opName === deadline.by) continue;
        const leaves = transitionsOn(op, entityName).some((transition) => (transition.from ?? []).includes(state) && transition.to !== deadline.to);
        if (leaves && !(op.errors ?? []).some((declared) => declared?.code === lateCode)) {
          error(
            'CHK-DOMAIN-DEADLINE-ERROR-UNDECLARED',
            `${where}.lateAction.error: ${opName} saca a ${entityName} de '${state}' y no declara ${lateCode} — es el error que responde pasado el plazo, y sin declararlo no tiene status ni lo ve la matriz de escenarios`
          );
        }
      }
    }
  }
}

// ─── Las invariantes que se hacen cumplir y los derivados (DSL 2.31, checks y computed estructurado) ─────────────

/**
 * Cada check y cada derivado estructurado contra la entidad. Lo mecanizable es que nombren lo que existe dentro del
 * agregado, que comparen tipos comparables, que la condición nombre estados del enum y que el `error` de un check lo
 * declaren las operaciones que lo responderían. Que la invariante sea la que el negocio quiere lo juzga un lector.
 */
function checkEntityChecks(layers, error, warn) {
  const domainTypes = layers.domain?.types ?? {};
  for (const { entityName, entity, index, check, kind } of declaredChecks(layers)) {
    const where = `domain: ${entityName}.checks[${index}]`;
    const unknown = [];
    const resolved = new Map();
    for (const path of checkPaths(check)) {
      const target = resolveCheckPath(layers, entityName, path);
      if (!target) unknown.push(`'${path}' no es un campo, un subcampo de un value object ni una relación de ${entityName}`);
      else if (target.kind === 'relation' && !target.inAggregate) {
        unknown.push(`'${path}' es una colección hacia otro agregado (${target.relation.entity}): no está en la entidad, y una invariante no cruza agregados`);
      } else resolved.set(path, target);
    }
    const condition = checkCondition(check);
    const conditionField = condition ? entity.fields?.[condition.field] : undefined;
    if (condition && !conditionField) unknown.push(`la condición nombra '${condition.field}', que no es un campo de ${entityName}`);
    if (unknown.length > 0) error('CHK-DOMAIN-CHECK-FIELD-UNKNOWN', `${where}: ${unknown.join('; ')}`);

    if (conditionField) {
      const type = resolveFieldType(conditionField, domainTypes);
      const allowed = type.list ? null : type.category === 'enum' ? type.values : type.category === 'boolean' ? [true, false] : null;
      if (!allowed) {
        error('CHK-DOMAIN-CHECK-WHEN-STATE', `${where}: la condición es sobre '${condition.field}', que no es un enum ni un boolean — when/unless solo distinguen estados`);
      } else {
        const strange = condition.values.filter((value) => !allowed.includes(value));
        if (strange.length > 0) {
          error('CHK-DOMAIN-CHECK-WHEN-STATE', `${where}: la condición nombra ${strange.map((value) => `'${value}'`).join(', ')}, que no ${strange.length > 1 ? 'son valores' : 'es un valor'} de '${condition.field}' (${allowed.join(', ')})`);
        }
      }
    }

    if (kind === 'compare') {
      const left = resolved.get(check.field);
      const right = check.than !== undefined ? resolved.get(check.than) : undefined;
      const problem = compareProblem(check, left, right);
      if (problem) error('CHK-DOMAIN-CHECK-OP-TYPE', `${where}: ${problem}`);
    }
  }

  for (const { entityName, fieldName, field, spec } of declaredComputed(layers)) {
    const where = `domain: ${entityName}.${fieldName}.computed`;
    const problems = [];
    const [relationName, childField] = spec.sum !== undefined ? spec.sum.split('.') : [spec.count];
    const relation = layers.domain?.entities?.[entityName]?.relations?.[relationName];
    const own = resolveFieldType(field, domainTypes);
    if (!relation) problems.push(`'${relationName}' no es una relación de ${entityName}`);
    else if (relation.cardinality !== 'one-to-many' || !sameAggregate(layers.domain, entityName, relation.entity)) {
      problems.push(`'${relationName}' no es una relación a-muchos hacia una entidad interna del agregado de ${entityName} — el derivado se recalcula en la entidad, y solo ve sus hijas`);
    } else if (spec.sum !== undefined) {
      const child = layers.domain.entities[relation.entity];
      for (const name of [childField, ...(spec.times !== undefined ? [spec.times] : [])]) {
        const childType = child?.fields?.[name] ? resolveFieldType(child.fields[name], domainTypes) : null;
        if (!childType) problems.push(`'${name}' no es un campo de ${relation.entity}`);
        else if (childType.category !== 'numeric' || childType.list) problems.push(`'${relation.entity}.${name}' no es numérico`);
      }
    }
    if (own.list) problems.push('un derivado no es una lista');
    else if (spec.count !== undefined && !['int', 'long'].includes(own.base)) problems.push(`'${fieldName}' cuenta elementos y es ${field.type}: tiene que ser int o long`);
    else if (spec.sum !== undefined && own.category !== 'numeric') problems.push(`'${fieldName}' es una suma y es ${field.type}: tiene que ser numérico`);
    if (problems.length > 0) error('CHK-DOMAIN-COMPUTED-PATH', `${where}: ${problems.join('; ')}`);
  }

  // El `error` de un check tiene que tener status, y lo tiene donde se declara: en las operaciones que lo responderían.
  for (const { entityName, index, check } of declaredChecks(layers)) {
    if (!check.error) continue;
    const writers = operationsWriting(layers, entityName);
    if (writers.length === 0) continue;
    if (writers.some(({ op }) => (op.errors ?? []).some((declared) => declared?.code === check.error && declared.http !== undefined))) continue;
    warn(
      'CHK-DOMAIN-CHECK-ERROR-UNDECLARED',
      `domain: ${entityName}.checks[${index}].error: ${check.error} no lo declara ninguna operación que escriba ${entityName} (${writers.map(({ opName }) => opName).join(', ')}) — sin declararlo no tiene status, y ningún escenario lo ve en la matriz`
    );
  }
}

/** Por qué una comparación de check no se puede evaluar, o null. `left`/`right` son rutas ya resueltas. */
function compareProblem(check, left, right) {
  if (!left) return null;
  if (left.kind === 'relation') return `'${check.field}' es una relación: una relación no se compara, se exige con requires o exactlyOne`;
  const type = left.type;
  const ordering = ['lt', 'lte', 'gt', 'gte'].includes(check.op);
  if (type.list || ['object', 'json', 'file', 'unknown'].includes(type.category)) return `'${check.field}' es ${type.list ? 'una lista' : type.base}: no se compara`;
  if (ordering && !['numeric', 'instant'].includes(type.category)) return `'${check.op}' ordena, y '${check.field}' es ${type.base}: solo números e instantes tienen orden`;
  if (check.than !== undefined) {
    if (!right) return null;
    if (right.kind === 'relation') return `'${check.than}' es una relación: una relación no se compara`;
    const other = right.type;
    const comparable = other.category === type.category && !other.list &&
      (type.category === 'instant' ? other.base === type.base : type.category === 'enum' ? other.enumName === type.enumName && other.values.join() === type.values.join() : true);
    return comparable ? null : `'${check.field}' (${type.base}) y '${check.than}' (${other.base}) no son comparables`;
  }
  const value = check.value;
  const fits = type.category === 'numeric' ? typeof value === 'number'
    : type.category === 'boolean' ? typeof value === 'boolean'
      : type.category === 'enum' ? type.values.includes(value)
        : typeof value === 'string';
  return fits ? null : `el literal ${JSON.stringify(value)} no es un valor de '${check.field}' (${type.category === 'enum' ? type.values.join(', ') : type.base})`;
}

// ─── El ciclo de vida del dato (DSL 2.28: deletion, restorableFor, retention, restores, personal) ────────────────

/**
 * Cada declaración del ciclo de vida contra el resto del diseño. Lo mecanizable es la forma: que se declare en una raíz,
 * que la restauración tenga su operación y su error, que la retención se cuente desde un timestamp, que borrar no deje
 * referencias colgando y que anonimizar tenga algo que vaciar y pueda hacerlo. Y una pregunta sin default seguro: cuánto
 * vive un agregado con datos personales.
 */
function checkDataLifecycle(layers, manifest, error, obligation) {
  const domainEntities = layers.domain?.entities ?? {};
  const parameters = manifest ? (manifest.parameters ?? {}) : null;
  const checkParameter = (where, parameter) => {
    if (!parameter || !parameters || parameters[parameter]?.type === 'int') return;
    error('CHK-PERSIST-LIFECYCLE-PARAM-UNKNOWN',
      parameters[parameter]
        ? `${where}.parameter: '${parameter}' es ${parameters[parameter].type}, y una duración es un número entero de su unidad`
        : `${where}.parameter: '${parameter}' no está en service.parameters`
    );
  };
  const restorers = restoringOperations(layers);
  const lifecycles = declaredLifecycles(layers);
  for (const lifecycle of lifecycles) {
    const where = `persistence: ${lifecycle.entity}`;
    if (!lifecycle.isRoot || !lifecycle.persisted) {
      const declared = ['deletion', 'restorableFor', 'retention'].filter((key) => layers.persistence.entities[lifecycle.entity]?.[key] !== undefined);
      error('CHK-PERSIST-DELETION-NOT-ROOT',
        `${where}: declara ${declared.join(', ')} y ${lifecycle.persisted ? 'no es la raíz de su agregado' : 'no se persiste'} — ` +
          'una entidad interna nace, se borra y caduca con su raíz; decláralo en la raíz'
      );
      continue;
    }
    if (lifecycle.restorableFor) {
      checkParameter(`${where}.restorableFor`, lifecycle.restorableFor.parameter);
      const problems = [];
      if (lifecycle.deletion !== 'logical') problems.push('el borrado no es lógico (deletion: logical), así que no queda nada que restaurar');
      const ops = restorers.filter((restorer) => restorer.root === lifecycle.entity);
      if (ops.length === 0) problems.push(`ninguna operación declara restores: ${lifecycle.entity}`);
      if (problems.length > 0) error('CHK-PERSIST-RESTORE-UNPAIRED', `${where}.restorableFor: ${problems.join('; ')}`);
      for (const { operation, op } of ops) {
        if (!(op.errors ?? []).some((declared) => declared?.code === lifecycle.restorableFor.error)) {
          error('CHK-PERSIST-RESTORE-ERROR',
            `${where}.restorableFor.error: ${operation} restaura ${lifecycle.entity} y no declara '${lifecycle.restorableFor.error}' — ` +
              'es lo que responde restaurar pasada la ventana, y sin declararlo no tiene status ni lo ve la matriz de escenarios'
          );
        }
      }
    }
    const retention = lifecycle.retention;
    if (retention) {
      checkParameter(`${where}.retention.keep`, retention.keep?.parameter);
      const from = retention.from;
      const fromType = domainEntities[lifecycle.entity]?.fields?.[from]?.type;
      const isTimestamp = fromType === 'timestamp' || layers.domain?.types?.[fromType]?.base === 'timestamp';
      if (from === FROM_DELETED ? lifecycle.deletion !== 'logical' : !isTimestamp) {
        error('CHK-PERSIST-RETENTION-FROM',
          from === FROM_DELETED
            ? `${where}.retention.from: 'deleted' cuenta desde el borrado lógico, y ${lifecycle.entity} no declara deletion: logical`
            : domainEntities[lifecycle.entity]?.fields?.[from]
              ? `${where}.retention.from: '${from}' no es un timestamp de ${lifecycle.entity} — la retención se cuenta desde un instante`
              : `${where}.retention.from: ${lifecycle.entity} no tiene el campo '${from}'`
        );
      }
      if (retention.then === 'delete') {
        const incoming = incomingReferences(layers, lifecycle.entity);
        if (incoming.length > 0) {
          error('CHK-PERSIST-RETENTION-REFERENCED',
            `${where}.retention.then: delete borra ${lifecycle.entity}, y la referencian ${incoming.map((ref) => `${ref.entity}.${ref.relation}`).join(', ')} — ` +
              'la fila no se puede ir sin dejar esas referencias colgando. Usa then: anonymize, que conserva la fila'
          );
        }
      }
      if (retention.then === 'anonymize') {
        const personal = personalFieldsOfAggregate(layers, lifecycle.entity);
        if (personal.length === 0) {
          error('CHK-PERSIST-ANONYMIZE-NOTHING',
            `${where}.retention.then: anonymize, y ni ${lifecycle.entity} ni sus entidades internas tienen campos personal — ` +
              'anonimizar no vaciaría nada. Marca los campos personales, o usa then: delete'
          );
        }
        for (const { entity, field, spec } of personal) {
          const problem = substituteProblem(layers, entity, field, spec);
          if (problem) {
            error('CHK-PERSIST-ANONYMIZE-SUBSTITUTE',
              `${where}.retention.then: anonymize no puede vaciar ${entity}.${field}: es obligatorio y ${problem} — ` +
                'hazlo opcional (se anonimiza a null) o relaja su forma'
            );
          }
        }
      }
    }
  }
  for (const { operation, op, root } of restorers) {
    const declared = lifecycles.find((lifecycle) => lifecycle.entity === root);
    const problems = [];
    if ((op.kind ?? 'command') !== 'command') problems.push('no es un command');
    if (!declared?.restorableFor) problems.push(`${root} no declara restorableFor en persistence`);
    if (problems.length > 0) error('CHK-PERSIST-RESTORE-UNPAIRED', `use-cases: ${operation}.restores: ${problems.join('; ')}`);
  }
  // La pregunta sin contestar: cuánto vive un agregado que guarda datos personales. Sin default seguro —conservarlos para
  // siempre es justo lo que la ley veta, y borrarlos puede violar otra obligación (la fiscal)—, pero legítimo de aceptar
  // por raíz con su motivo.
  for (const [entityName, at] of aggregateIndex(layers)) {
    const persisted = layers.persistence?.entities?.[entityName];
    if (!at.isRoot || persisted === undefined || persisted?.persisted === false || persisted?.retention) continue;
    const personal = personalFieldsOfAggregate(layers, entityName);
    if (personal.length === 0) continue;
    obligation('OBL-PERSONAL-RETENTION-UNDECIDED', `persistence.${entityName}.retention`,
      `persistence: ${entityName} guarda datos personales (${personal.map((p) => `${p.entity}.${p.field}`).join(', ')}) y no declara retention — ` +
        'nada dice cuánto viven ni qué pasa después, y el default es guardarlos para siempre. Declara retention (from, keep, then) o ' +
        'acéptalo en decisions.yaml con su motivo (una obligación legal de conservarlos) — ver docs/dsl/persistence.md § El ciclo de vida del dato'
    );
  }
}

// ─── El historial de cambios consultable (DSL 2.29: audit.history y output: { history }) ─────────────────────

/**
 * El historial contra el resto del diseño. Lo mecanizable es la forma: que se guarde de una raíz persistida y con un
 * actor (la capa security), que la query que lo lee sea una query paginada sobre una raíz que lo guarda, que sus filtros
 * sean los tres del método y con su tipo, y que no deje ver lo que la lectura por id de la raíz esconde. Y una pregunta
 * sin contestar: un historial que se escribe y que ninguna operación lee.
 */
function checkHistory(layers, error, obligation) {
  const roots = historyRoots(layers);
  const queries = historyQueries(layers);
  for (const root of roots) {
    if (!isPersistedRoot(layers, root)) {
      error('CHK-PERSIST-HISTORY-NOT-ROOT',
        `persistence: audit.history nombra '${root}', que ${layers.domain?.entities?.[root] ? 'no es la raíz persistida de un agregado' : 'no existe en domain: entities'} — ` +
          'el historial es del agregado entero y se guarda en su raíz: nombra la raíz'
      );
    }
  }
  if (roots.length > 0 && !layers.security) {
    error('CHK-PERSIST-HISTORY-NO-SECURITY',
      'persistence: audit.history exige la capa security — una entrada del historial dice QUIÉN hizo el cambio, y sin ' +
        'principal autenticado no hay autor que registrar (el mismo actor que audit.authorship)'
    );
  }
  for (const { operation, op, root } of queries) {
    const where = `use-cases: ${operation}.output.history`;
    if (!roots.includes(root)) {
      error('CHK-USECASES-HISTORY-UNKNOWN',
        `${where}: '${root}' no está en persistence.audit.history — no se guarda su historial, así que no hay nada que leer`
      );
    }
    const problems = [];
    if ((op.kind ?? 'command') !== 'query') problems.push('no es una query (kind: query): leer el historial no muta nada');
    if (op.output.paginated !== true) problems.push('no es paginated: true — el historial crece con cada escritura y se lee por páginas');
    if (problems.length > 0) error('CHK-USECASES-HISTORY-SHAPE', `${where}: ${problems.join('; ')}`);
    const seen = new Map();
    for (const { field, role, spec } of historyFilterFields(op)) {
      const expected = HISTORY_FILTERS[role];
      const base = layers.domain?.types?.[spec.type]?.base ?? spec.type;
      if (base !== expected || spec.list === true) {
        error('CHK-USECASES-HISTORY-FILTER',
          `use-cases: ${operation}.input.${field}: historyFilter: ${role} es ${spec.list ? 'una lista' : spec.type}, y el filtro ${role} es un ${expected}`
        );
      }
      if (seen.has(role)) {
        error('CHK-USECASES-HISTORY-FILTER',
          `use-cases: ${operation}.input.${field}: historyFilter: ${role} repite el de ${seen.get(role)} — cada filtro, a lo sumo una vez`
        );
      }
      seen.set(role, field);
    }
    for (const [field, spec] of Object.entries(op.input?.fields ?? {})) {
      if (spec?.filter) {
        error('CHK-USECASES-HISTORY-FILTER',
          `use-cases: ${operation}.input.${field}: filter restringe campos de una entidad de salida, y las de un historial son entradas — ` +
            'usa historyFilter (field, from o to); los demás campos del input localizan la raíz'
        );
      }
    }
  }
  // historyFilter fuera del input de una query de historial: en cualquier otro sitio no filtra nada.
  const historyOps = new Set(queries.map((query) => query.operation));
  const misplaced = (where, fields) => {
    for (const [field, spec] of Object.entries(fields ?? {})) {
      if (spec?.historyFilter === undefined) continue;
      error('CHK-USECASES-HISTORY-FILTER',
        `${where}.${field}: historyFilter solo tiene sentido en el input de una query de historial (output: { history: <Raíz> })`
      );
    }
  };
  for (const [operation, op] of Object.entries(layers['use-cases']?.operations ?? {})) {
    if (!historyOps.has(operation) && typeof op?.input === 'object') misplaced(`use-cases: ${operation}.input`, op.input?.fields);
    if (typeof op?.output === 'object') misplaced(`use-cases: ${operation}.output`, op.output?.fields);
  }
  for (const [entityName, entity] of Object.entries(layers.domain?.entities ?? {})) misplaced(`domain: ${entityName}.fields`, entity?.fields);
  for (const [typeName, type] of Object.entries(layers.domain?.types ?? {})) misplaced(`domain: types.${typeName}.fields`, type?.fields);
  for (const [eventName, event] of Object.entries(layers.messaging?.publishing?.events ?? {})) misplaced(`messaging: ${eventName}.payload`, event?.payload);
  // El historial no puede enseñar lo que la ficha esconde (D7): si la lectura por id de la raíz va acotada, la de su
  // historial también.
  const security = layers.security;
  const blocks = [];
  if (security?.authentication?.scoping?.reads) {
    blocks.push({ where: 'security.authentication.scoping', reads: security.authentication.scoping.reads });
  }
  for (const [entity, rule] of Object.entries(security?.ownership ?? {})) {
    if (rule?.reads) blocks.push({ where: `security.ownership.${entity}`, reads: rule.reads });
  }
  const operations = layers['use-cases']?.operations ?? {};
  for (const { operation, root } of queries) {
    for (const block of blocks) {
      if (block.reads.includes(operation)) continue;
      const scopedGet = block.reads.find((name) => {
        const output = operations[name]?.output;
        return typeof output === 'object' && output?.entity === root && !output.list && !output.paginated;
      });
      if (scopedGet) {
        error('CHK-SECURITY-HISTORY-UNSCOPED',
          `${block.where}.reads: acota ${scopedGet}, que lee ${root} por id, y no ${operation}, que lee su historial — ` +
            `el historial enseñaría los valores de la ficha que esa lectura esconde. Añade ${operation} a reads`
        );
      }
    }
  }
  // La pregunta sin contestar: un historial que se escribe y que nadie lee por la API.
  for (const root of roots) {
    if (!isPersistedRoot(layers, root) || queries.some((query) => query.root === root)) continue;
    obligation('OBL-HISTORY-UNREAD', `persistence.audit.history.${root}`,
      `persistence: audit.history guarda el historial de ${root} y ninguna query lo lee (output: { history: ${root} }) — ` +
        'se escribe en cada cambio y nadie lo puede consultar por la API. Declara la query, o acéptalo en decisions.yaml con ' +
        'su motivo (lo consulta un auditor directamente en la base) — ver docs/dsl/persistence.md § El historial de cambios'
    );
  }
}

// ─── Los lotes con resultado por elemento (DSL 2.30: use-cases.<op>.batch) ───────────────────────────────

/**
 * Un lote contra el resto del diseño. Lo mecanizable es la forma: que recorra un campo list del input de un tipo con
 * campos, que sea un command que solo entra por HTTP (alguien tiene que recibir el resultado por elemento), que no
 * declare otra respuesta que la del método, que sus itemErrors sean errores de la operación y que tenga tope. Y una
 * pregunta sin contestar y sin default seguro: si un elemento que falla deshace los demás.
 */
function checkBatch(layers, error, obligation) {
  const api = layers.api;
  for (const { operation, op, batch } of batchOperations(layers)) {
    const where = `use-cases: ${operation}.batch`;
    const execution = batchExecutionOf(batch);

    const entry = [];
    if ((op.kind ?? 'command') !== 'command') entry.push('es una query: un lote escribe, y lo que se lee no falla por elemento');
    if (!batchHttpEntry(layers, operation)) entry.push('no tiene endpoint HTTP: nadie espera el resultado por elemento');
    const foreign = batchForeignEntries(layers, operation);
    if (foreign.length > 0) entry.push(`también entra por ${foreign.join(', ')}, donde no hay a quién devolver el resultado por elemento`);
    if (entry.length > 0) error('CHK-USECASES-BATCH-NOT-COMMAND', `${where}: ${entry.join('; ')}`);

    if (op.output !== 'void') {
      error('CHK-USECASES-BATCH-OUTPUT',
        `use-cases: ${operation}.output: una operación por lotes responde con el resultado por elemento que fija wire-contract.md § Lotes — ` +
          'pon output: void, y lo que devuelve cada elemento con éxito, en batch.output'
      );
    }
    const status = api?.endpoints?.[operation]?.successStatus;
    if (batch.atomicity === 'per-item' && status !== undefined && status !== BATCH_MULTI_STATUS) {
      error('CHK-USECASES-BATCH-OUTPUT',
        `api: endpoints.${operation}.successStatus: ${status}, y un lote per-item responde siempre ${BATCH_MULTI_STATUS}, también si todo salió bien — ` +
          'quita successStatus o pon 207'
      );
    }

    const over = batchOverField(op);
    if (!over) {
      error('CHK-USECASES-BATCH-OVER', `${where}.over: '${batch.over}' no es un campo del input de ${operation}`);
    } else {
      const problems = [];
      if (over.spec.list !== true) problems.push('no es una lista (list: true)');
      if (!layers.domain?.types?.[over.spec.type]?.fields) {
        problems.push(`su elemento es ${over.spec.type}, y tiene que ser un value type con campos (domain.types.<T>.fields): es lo que valida y procesa cada elemento`);
      }
      if (problems.length > 0) error('CHK-USECASES-BATCH-OVER', `${where}.over: ${operation}.input.${over.name} ${problems.join('; ')}`);

      const maxItems = over.spec.constraints?.maxItems;
      if (maxItems === undefined) {
        error('CHK-USECASES-BATCH-UNBOUNDED',
          `use-cases: ${operation}.input.${over.name}: un lote sin constraints.maxItems — el tope es contrato (lo que excede es un 400 del lote) ` +
            `y sin él un lote ${execution === 'sync' ? 'síncrono es un timeout esperando a pasar' : 'asíncrono no tiene cota de lo que guarda'}`
        );
      } else if (execution === 'sync' && maxItems > BATCH_SYNC_MAX_ITEMS) {
        error('CHK-USECASES-BATCH-UNBOUNDED',
          `use-cases: ${operation}.input.${over.name}: maxItems ${maxItems} en un lote síncrono — por encima de ${BATCH_SYNC_MAX_ITEMS} el 207 no cabe ` +
            'en una petición; baja el tope o declara execution: async'
        );
      }
    }

    const declared = new Set((op.errors ?? []).map((item) => item.code));
    const itemErrors = batch.itemErrors ?? [];
    const unknown = itemErrors.filter((code) => !declared.has(code));
    if (unknown.length > 0) {
      error('CHK-USECASES-BATCH-ITEM-ERRORS',
        `${where}.itemErrors: ${unknown.join(', ')} no está en errors de ${operation} — itemErrors elige cuáles de sus errores fallan solo su elemento, no declara otros`
      );
    }
    if (batch.atomicity === 'all-or-nothing' && itemErrors.length > 0) {
      error('CHK-USECASES-BATCH-ITEM-ERRORS',
        `${where}.itemErrors: en un lote all-or-nothing cualquier error revierte el lote entero, así que ninguno falla solo su elemento — ` +
          'quita itemErrors, o declara atomicity: per-item'
      );
    }

    if (execution === 'async' && !layers.security) {
      error('CHK-USECASES-BATCH-NO-AUTH',
        `${where}.execution: async sin capa security — el trabajo y sus resultados solo los lee quien lo creó, y sin principal ` +
          'autenticado cualquiera que adivine su URL los vería. Declara la capa security, o execution: sync'
      );
    }

    // D14: un trabajo por chunks no cabe en una transacción; el todo o nada de un lote de minutos sería una transacción de
    // minutos, que el tope de transacción mata.
    if (execution === 'async' && batch.atomicity === 'all-or-nothing') {
      error('CHK-USECASES-BATCH-ASYNC-ATOMIC',
        `${where}: execution: async con atomicity: all-or-nothing — un lote asíncrono se procesa por partes, cada elemento en ` +
          'su transacción, y no puede revertirse entero. Declara atomicity: per-item, o parte el lote en lotes sync todo o nada'
      );
    }

    // D13: la clave de un lote se acota por el DUEÑO del trabajo, no por campos, y la guarda no es un campo de ningún
    // elemento. Ningún generador sabe generar otra cosa (batchFrontierErrors), y sin esta regla el diseño salía listo
    // sin ser generable: el aviso del ámbito de la clave empujaba a declarar partitionBy (corrida room-bookings del
    // inc. 7 del plan de robustez, 2026-12-06, G45).
    const batchKey = op.idempotency;
    if (batchKey && (batchKey.keySource === 'payload-field' || batchKey.partitionBy)) {
      error('CHK-USECASES-BATCH-KEY-SCOPE',
        `use-cases: ${operation}.idempotency en un lote: ${batchKey.keySource === 'payload-field' ? 'keySource payload-field' : 'partitionBy'} — ` +
          'la clave de un lote es la Idempotency-Key (client-key) o la firma del cuerpo (payload-hash), y ya va acotada por el ' +
          'dueño del trabajo: dos llamantes con la misma clave no se ven. Quita partitionBy y usa client-key o payload-hash'
      );
    }

    if (batch.atomicity === undefined) {
      obligation('OBL-BATCH-ATOMICITY-UNDECIDED', `use-cases.${operation}.batch`,
        `${where}: sin atomicity — no está decidido si un elemento que falla deshace los demás (all-or-nothing) o solo falla él ` +
          '(per-item, con un 207 por elemento). Es lo primero que el cliente lee del contrato y no tiene default seguro — ver docs/dsl/use-cases.md § Lotes'
      );
    }
  }
}

/**
 * Validación mecánica de referencias cruzadas entre capas.
 * Recibe { layers } (ya validadas contra sus schemas) y devuelve { errors, warnings, pending }.
 * Con wip: true, las referencias hacia delante a una capa messaging aún no diseñada
 * (emits, cache.invalidatedBy) van a pending (diseño en progreso), no a errors.
 *
 * `scenarios` es el TEXTO de validation-scenarios.md, o null si no existe todavía. Se
 * recibe en vez de leerse: esta función es pura y no toca disco (lo lee validateService,
 * que es quien tiene el directorio). Solo hay una regla que lo mire —la obligación de los
 * dos escenarios de una compensación—, y existe porque ese documento es la única parte
 * del diseño que nada cruzaba con el resto: es prosa, y el gate conductual del generador
 * solo puntúa lo que el documento declara, así que un escenario que falta no lo echa de
 * menos nadie.
 *
 * La calidad semántica (invariantes ambiguas, mínimo privilegio...) es de la skill /keel-validate.
 */
// ─── Lo que una operación no dice y su código tendría que adivinar ───────────────────────────────────────────────

const capitalized = (name) => `${name[0].toUpperCase()}${name.slice(1)}`;
const uncapitalized = (name) => `${name[0].toLowerCase()}${name.slice(1)}`;
const singleOutputEntity = (output) =>
  output && typeof output === 'object' && output.entity && !output.list && !output.paginated ? output.entity : null;
const TO_ONE = new Set(['many-to-one', 'one-to-one']);

/** Los nombres de la entrada de una operación: sus `fields`, o los de su entidad (con `<relación>Id`) menos los excluidos. */
function inputNamesOf(op, domainEntities) {
  if (op?.input?.fields) return Object.keys(op.input.fields);
  const entity = domainEntities[op?.input?.entity];
  if (!entity) return [];
  const excluded = new Set(op.input.exclude ?? []);
  const toOne = Object.entries(entity.relations ?? {}).filter(([, relation]) => TO_ONE.has(relation?.cardinality ?? 'many-to-one'));
  return [...Object.keys(entity.fields ?? {}), ...toOne.map(([name]) => `${name}Id`)].filter(
    (name) => !excluded.has(name) && !excluded.has(name.replace(/Id$/, ''))
  );
}

/** Cómo se llama la referencia a una entidad desde fuera: su id con el nombre de la entidad delante (`productId`). */
function idNamesOf(entityName, entity) {
  const idField = Object.entries(entity?.fields ?? {}).find(([, field]) => field?.id)?.[0] ?? 'id';
  return [idField, `${uncapitalized(entityName)}Id`, `${uncapitalized(entityName)}${capitalized(idField)}`];
}

function checkUnstatedLookups(layers, warnIn) {
  const domainEntities = layers.domain?.entities ?? {};
  const operations = layers['use-cases']?.operations ?? {};
  const persisted = layers.persistence?.entities ?? {};
  const security = layers.security ?? {};
  const callerField = security.authentication?.callerIdentity?.field ?? security.callerIdentity?.field ?? null;

  // Una consulta que promete UN resultado y cuya entrada no lo identifica: ni el id, ni la clave natural entera, ni un
  // campo único, ni la identidad del llamante. Con varios candidatos, cuál devuelve lo decide quien la escribe.
  for (const [opName, op] of Object.entries(operations)) {
    if ((op?.kind ?? 'command') !== 'query') continue;
    const entityName = singleOutputEntity(op.output);
    const given = new Set(Object.keys(op.input?.fields ?? {}));
    if (!entityName || !domainEntities[entityName] || given.size === 0) continue;
    if (callerField && given.has(callerField)) continue;
    const entity = domainEntities[entityName];
    const unique = Object.entries(entity.fields ?? {}).filter(([, field]) => field?.unique).map(([name]) => name);
    const naturalKey = persisted[entityName]?.naturalKey ?? [];
    const byNaturalKey = naturalKey.length > 0 && naturalKey.every((key) => given.has(key) || given.has(`${key}Id`));
    if (idNamesOf(entityName, entity).some((name) => given.has(name)) || unique.some((name) => given.has(name)) || byNaturalKey) continue;
    warnIn(
      `use-cases.operations.${opName}`,
      'CHK-USECASES-SINGLE-NOT-IDENTIFIED',
      `use-cases: operations.${opName} devuelve un solo ${entityName} y su entrada (${[...given].join(', ')}) no lo identifica: no es su id, ni su clave natural entera, ni un campo único. Si hay varios, cuál devuelve lo decide quien la escribe, y cada generador puede elegir otro. Busca por lo que lo identifica, devuelve una lista, o di el criterio en una rule`
    );
  }

  // Un campo obligatorio de la llamada de una activación que no sale de la entrada de la operación que la dispara ni de
  // la entidad sobre la que trabaja. La llamada y la operación se casan por nombre; sin casar, el valor lo inventa el
  // código (en la corrida catalog-extended, un motivo literal).
  const clients = layers['http-clients']?.clients ?? {};
  for (const [dependencyName, dependency] of Object.entries(layers.dependencies?.dependencies ?? {})) {
    for (const [activationName, activation] of Object.entries(dependency?.activations ?? {})) {
      const call = activation?.via?.client ? clients[activation.via.client]?.calls?.[activation.via.call] : null;
      if (!call) continue;
      const request = call.request ?? {};
      const required = [request.body, request.pathParams, request.queryParams, request.query, request.headers]
        .flatMap((group) => Object.entries(group ?? {}))
        .filter(([, field]) => field?.required)
        .map(([name]) => name);
      if (required.length === 0) continue;
      const triggers = (activation.triggeredBy ?? []).filter((name) => operations[name]);
      // Un barrido no tiene entrada ni entidad propia: trabaja sobre la de las operaciones que encargaron el trabajo.
      const triggerEntities = triggers
        .map((name) => operationTargetEntity(name, operations[name], domainEntities))
        .filter((name) => domainEntities[name]);
      const missing = new Map();
      for (const opName of triggers) {
        const own = operationTargetEntity(opName, operations[opName], domainEntities);
        const pool = domainEntities[own] ? [own] : [...new Set(triggerEntities)];
        const sources = new Set([
          ...inputNamesOf(operations[opName], domainEntities),
          ...pool.flatMap((name) => [
            ...Object.keys(domainEntities[name].fields ?? {}),
            ...Object.keys(domainEntities[name].relations ?? {}).map((relation) => `${relation}Id`),
            ...idNamesOf(name, domainEntities[name])
          ])
        ]);
        for (const field of required) {
          const matched = sources.has(field) || [...sources].some((source) => source.endsWith(capitalized(field)) || field.endsWith(capitalized(source)));
          if (!matched) missing.set(field, [...(missing.get(field) ?? []), opName]);
        }
      }
      for (const [field, by] of missing) {
        warnIn(
          `dependencies.${dependencyName}.activations.${activationName}.${field}`,
          'CHK-DEPS-CALL-FIELD-UNSOURCED',
          `dependencies: ${dependencyName}.activations.${activationName} llama a ${activation.via.client}.${activation.via.call}, que exige '${field}', y ninguna entrada ni campo de ${by.join(', ')} lo da por su nombre: el valor lo inventaría el código. Añádelo a la entrada de la operación, nómbralo como el campo del que sale, o di de dónde sale`
        );
      }
    }
  }

  // Una referencia a otra entidad que un command protege con <ENTIDAD>_NOT_FOUND y otro, que recibe la misma, no. Lo
  // normal es que el segundo la herede sin decirlo; si no la comprueba, una referencia rota entra sin error. Una operación
  // `internal` que lo declara sigue probando que la referencia puede venir rota, pero no se avisa sobre ella: ningún
  // cliente ve su error, y lo que pasa con el mensaje que la dispara cuando falla lo dice el onFailure de su suscripción
  // (closePendingReports de inspection-reports: el inspector dado de baja que no existe aquí no es una referencia rota,
  // es nada que cerrar).
  const byReference = new Map();
  for (const [opName, op] of Object.entries(operations)) {
    if ((op?.kind ?? 'command') !== 'command') continue;
    const target = operationTargetEntity(opName, op, domainEntities);
    for (const field of inputNamesOf(op, domainEntities)) {
      if (!/Id$/.test(field) || field === 'id') continue;
      const referenced = capitalized(field.slice(0, -2));
      // La referencia a OTRA entidad: el id de la propia raíz es la operación buscando su sujeto, otra pregunta.
      if (!domainEntities[referenced] || referenced === target) continue;
      const code = `${screamingSnake(referenced)}_NOT_FOUND`;
      if (!byReference.has(field)) byReference.set(field, { code, users: [] });
      byReference.get(field).users.push({ opName, internal: op.internal === true, declares: (op.errors ?? []).some((error) => error?.code === code) });
    }
  }
  for (const [field, { code, users }] of byReference) {
    const declaring = users.filter((user) => user.declares).map((user) => user.opName);
    if (declaring.length === 0) continue;
    for (const { opName } of users.filter((user) => !user.declares && !user.internal)) {
      warnIn(
        `use-cases.operations.${opName}.${field}`,
        'CHK-USECASES-REF-ERROR-ASYMMETRY',
        `use-cases: operations.${opName} recibe '${field}' y no declara ${code}, que sí declara ${declaring.join(', ')} para la misma referencia: si no existe, el diseño no dice qué pasa aquí. Declara el error, o di por qué aquí no aplica`
      );
    }
  }
}

export function checkCrossRefs({ layers, wip = false, scenarios = null, manifest = null }) {
  const errors = [];
  const warnings = [];
  const pending = [];
  const obligations = [];

  // Una obligación es un aviso con id: una decisión que el diseño abrió al declarar algo y que
  // nadie echa de menos si no se cierra. El id es lo que permite exentarla por escrito
  // (decisions.yaml), contarla en el catálogo de diseños y seguirle la pista entre corridas —
  // cosas que una cadena suelta no permite. Van por un canal propio y no por `warnings` porque
  // su destino es otro: un aviso se lee, una obligación se cierra.
  const obligation = (id, scope, message) => {
    if (!obligationFor(id)) throw new Error(`crossrefs emite la obligación '${id}', que no está en el catálogo`);
    obligations.push({ id, scope, message });
  };

  // Los hallazgos CON id. `errors` y `warnings` siguen siendo las listas de cadenas de
  // siempre —lo que imprime la CLI y lo que consumen los generadores no cambia— y
  // `findings` los acompaña con el id, que es lo único sobre lo que se puede afirmar sin
  // depender de la redacción. Un id que no esté en el catálogo lanza, igual que con las
  // obligaciones: emitirlo sería tener una comprobación que nadie puede citar ni contar.
  const findings = [];
  const record = (id, severity, message, scope = null) => {
    const entry = checkFor(id);
    if (!entry) throw new Error(`crossrefs emite el hallazgo '${id}', que no está en el catálogo de checks`);
    if (entry.severity !== severity) {
      throw new Error(`crossrefs emite '${id}' como ${severity} y el catálogo lo declara ${entry.severity}`);
    }
    // Una decisión no tomada se acepta en decisions.yaml por `id` + `scope`, así que sin
    // scope no habría clave: aceptar un POST sin status aceptaría todos los del diseño.
    if (entry.nature === 'undecided' && !scope) {
      throw new Error(`crossrefs emite '${id}' (undecided) sin scope: no se podría aceptar por unidad`);
    }
    findings.push(scope ? { id, severity, message, scope } : { id, severity, message });
    (severity === 'error' ? errors : warnings).push(message);
  };
  const error = (id, message) => record(id, 'error', message);
  const warn = (id, message) => record(id, 'warning', message);
  // Un aviso de una decisión no tomada, con la unidad a la que se refiere: es la clave con la
  // que se acepta en decisions.yaml, así que tiene que ser estable y distinguir una unidad de
  // otra (dos POST sin status son dos decisiones, no una).
  const warnIn = (scope, id, message) => record(id, 'warning', message, scope);
  // `messaging: subscriptions.X` → `messaging.subscriptions.X`: el mismo lugar que ya nombra
  // el mensaje, escrito como se escribe en decisions.yaml.
  const scopeOf = (where) => String(where).replace(/^([\w-]+): /, '$1.');

  const domain = layers['domain'] ?? {};
  const useCases = layers['use-cases'] ?? {};
  const api = layers['api'];
  const security = layers['security'];
  const messaging = layers['messaging'];
  const httpClients = layers['http-clients'];
  const dependencies = layers['dependencies'];
  const persistence = layers['persistence'];
  const storage = layers['storage'];
  const mail = layers['mail'];
  const payments = layers['payments'];

  const types = new Set(Object.keys(domain.types ?? {}));
  const entities = new Set(Object.keys(domain.entities ?? {}));
  const operations = useCases.operations ?? {};
  const operationNames = new Set(Object.keys(operations));
  const publishedEvents = new Set(Object.keys(messaging?.publishing?.events ?? {}));
  const consumedEvents = new Set(Object.keys(messaging?.subscriptions ?? {}));
  const roles = new Set(Object.keys(security?.roles ?? {}));
  const permissions = new Set(Object.keys(security?.permissions ?? {}));
  const buckets = new Set(Object.keys(storage?.buckets ?? {}));
  const referencedBuckets = new Set(); // buckets citados por algún campo file (para detectar huérfanos)
  const channels = new Set(Object.keys(messaging?.channels ?? {}));
  const referencedChannels = new Set(); // canales citados por eventos/suscripciones (para detectar huérfanos)
  const emittedEvents = new Set(); // eventos citados por algún emits (para detectar publicados que nadie emite)
  // Operaciones que encargan trabajo a otro servidor. `triggeredBy` es el único enlace del
  // DSL entre un caso de uso y el trabajo que delega, así que es también la única forma de
  // saber que repetir esa operación repite un efecto fuera de este proceso.
  const activatesProvider = new Set(
    Object.values(dependencies?.dependencies ?? {}).flatMap((dep) =>
      Object.values(dep.activations ?? {}).flatMap((spec) => spec.triggeredBy ?? [])
    )
  );
  const httpCallKeys = new Set(); // `${clientId}|${callName}` — lo llena el bloque http-clients
  const usedHttpCalls = new Set(); // clientes citados por algún need o activación (para detectar clientes sin dependencia)

  // Códigos de error declarados: el catálogo completo y el subconjunto por operación.
  // Los consume dependencies (onMiss.action: fail exige un error que alguien declare).
  const declaredErrorCodes = new Set();
  const errorCodesByOp = new Map();
  for (const [opName, op] of Object.entries(useCases.operations ?? {})) {
    const codes = new Set((op.errors ?? []).map((error) => error?.code).filter(Boolean));
    errorCodesByOp.set(opName, codes);
    for (const code of codes) declaredErrorCodes.add(code);
  }

  // allowWireName: solo los contratos de sistemas externos (messaging.subscriptions,
  // http-clients) pueden renombrar campos al nombre real del cable.
  // listRejection: un campo colección (list) se admite en casi todas partes; los dos
  // sitios donde no tiene mapeo posible pasan aquí el motivo concreto.
  const checkFieldMap = (fieldMap, where, { allowWireName = false, listRejection = null } = {}) => {
    for (const [name, field] of Object.entries(fieldMap ?? {})) {
      const type = field?.type;
      if (field?.wireName !== undefined && !allowWireName) {
        errors.push(
          `${where}.${name}: wireName solo es válido en contratos de sistemas externos (messaging: subscriptions, http-clients)`
        );
      }
      if (field?.list === true && listRejection) {
        errors.push(`${where}.${name}: ${listRejection}`);
      }
      const { minItems, maxItems } = field?.constraints ?? {};
      if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
        errors.push(`${where}.${name}: minItems (${minItems}) no puede ser mayor que maxItems (${maxItems})`);
      }
      if (typeof type === 'string' && /^[A-Z]/.test(type) && !types.has(type)) {
        errors.push(`${where}.${name}: el tipo '${type}' no existe en domain: types`);
      }
      // Un default que no es uno de los valores del enum es un estado inalcanzable:
      // el generador lo emite tal cual y la entidad nace en un valor que su propia
      // máquina de estados no conoce.
      if (field?.default !== undefined) {
        const values = enumValuesOf(field);
        if (values) {
          const defaults = field.list === true && Array.isArray(field.default) ? field.default : [field.default];
          for (const value of defaults) {
            if (!values.includes(value)) {
              errors.push(
                `${where}.${name}: default '${value}' no es un valor del enum (${values.join(', ')})`
              );
            }
          }
        }
      }
      // Campo file: su bucket debe existir en la capa storage (que se diseña al final).
      if (type === 'file' && field?.bucket) {
        referencedBuckets.add(field.bucket);
        if (!buckets.has(field.bucket)) {
          if (!storage && wip) {
            pending.push(`${where}.${name}: el bucket '${field.bucket}' está pendiente de definir en storage`);
          } else {
            errors.push(
              `${where}.${name}: el bucket '${field.bucket}' no está en storage: buckets` +
                (storage ? '' : ' (no hay capa storage)')
            );
          }
        }
      }
    }
  };

  // Valores de un campo enum: inline (values) o vía enum nominal declarado en types.
  const enumValuesOf = (field) => {
    if (!field) return null;
    if (field.type === 'enum') return field.values ?? null;
    const named = domain.types?.[field.type];
    return Array.isArray(named?.values) ? named.values : null;
  };

  // Campos que el input de una operación espera recibir de fuera: los generated
  // (id, timestamps de auditoría) y los computed nunca vienen en el mensaje.
  const inputFieldsOf = (input) => {
    if (!input || input === 'void') return null;
    if (input.fields) return input.fields;
    if (input.entity && entities.has(input.entity)) {
      const excluded = new Set(input.exclude ?? []);
      return Object.fromEntries(
        Object.entries(domain.entities[input.entity].fields ?? {}).filter(([name]) => !excluded.has(name))
      );
    }
    return null;
  };

  // ¿Puede el input de una operación resolver este nombre? Lo consultan las variables
  // de ruta de api y las keyFields de cache. Con input { entity: X } se admite además
  // una relación, por su nombre o con el sufijo del id, con la misma tolerancia que
  // aplica persistence a naturalKey/indexes.
  const inputAcceptsName = (op, name) => {
    const fields = inputFieldsOf(op?.input);
    if (fields && Object.hasOwn(fields, name)) return true;
    const entityName = op?.input?.entity;
    const relations = entityName ? domain.entities?.[entityName]?.relations ?? {} : {};
    if (Object.hasOwn(relations, name)) return true;
    return name.endsWith('Id') && Object.hasOwn(relations, name.slice(0, -2));
  };

  // Un item de exclude puede ser un dot-path que entra en entidades hijas (relaciones) o en
  // value objects compuestos: cada segmento no terminal debe permitir descender y el terminal
  // debe existir. Cruzar a otro agregado (relación serializada por id, no anidada) es warning:
  // no hay campos anidados que excluir. Ruta plana (un solo segmento) = comportamiento previo.
  // `embedded`: las relaciones que la salida resuelve con `embed`. Por ellas SÍ hay un agregado
  // anidado que recortar, y cruzar a otro agregado no es aviso (dsl/use-cases.md § exclude).
  // `output`: en una salida, el DTO de una entidad HIJA lleva siempre el id de su raíz (`<raíz>Id`, use-cases.md § exclude),
  // y un `exclude` plano con ese nombre lo quita de la salida suelta (G48: conduit, cuyo legacy no lo devuelve).
  const ownerRootIdOf = (entityName) => {
    for (const agg of Object.values(domain.aggregates ?? {})) {
      if (agg?.root && (agg.entities ?? []).includes(entityName)) return `${agg.root.charAt(0).toLowerCase()}${agg.root.slice(1)}Id`;
    }
    return null;
  };
  const checkExcludePath = (rootEntity, rawPath, where, embedded = new Set(), { output = false } = {}) => {
    const segments = rawPath.split('.');
    let ctx = { kind: 'entity', name: rootEntity };
    let crossedAggregate = false;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const label = ctx.kind === 'entity' ? `la entidad '${ctx.name}'` : `el value object '${ctx.name}'`;
      const container = ctx.kind === 'entity' ? domain.entities[ctx.name] : domain.types[ctx.name];
      const field = container?.fields?.[seg];
      const relation = ctx.kind === 'entity' ? container?.relations?.[seg] : undefined;

      if (i === segments.length - 1) {
        if (output && i === 0 && seg === ownerRootIdOf(ctx.name)) return;
        if (!field && !relation) {
          errors.push(`${where}.exclude '${rawPath}': el campo '${seg}' no existe en ${label}`);
        }
        return;
      }

      // Segmento no terminal: tiene que permitir descender.
      if (relation) {
        if (!entities.has(relation.entity)) return; // relación rota: ya la reporta la validación de domain
        if (!crossedAggregate && ctx.kind === 'entity' && !(i === 0 && embedded.has(seg))) {
          const from = aggregateOf.get(ctx.name);
          const to = aggregateOf.get(relation.entity);
          if (from !== undefined && to !== undefined && from !== to) {
            warn('CHK-USECASES-EXCLUDE-CROSSES-AGGREGATE',
              `${where}.exclude '${rawPath}': la relación '${seg}' apunta al agregado '${to}', que se serializa por id — no hay campos anidados que excluir`
            );
            crossedAggregate = true;
          }
        }
        ctx = { kind: 'entity', name: relation.entity };
      } else if (field && typeof field.type === 'string' && domain.types?.[field.type]?.fields) {
        ctx = { kind: 'type', name: field.type };
      } else {
        errors.push(
          field
            ? `${where}.exclude '${rawPath}': el campo '${seg}' de ${label} no es una relación ni un value object anidable`
            : `${where}.exclude '${rawPath}': el campo '${seg}' no existe en ${label}`
        );
        return;
      }
    }
  };

  // embed proyecta una relación hacia OTRO agregado como objeto anidado en vez de
  // como '<relación>Id'. Solo tiene sentido ahí: una entidad hija del propio
  // agregado ya entra anidada por defecto, y un campo no es una relación.
  const checkEmbed = (rootEntity, relName, where) => {
    const relation = domain.entities[rootEntity]?.relations?.[relName];
    if (!relation) {
      errors.push(`${where}.embed '${relName}': la entidad '${rootEntity}' no declara esa relación`);
      return;
    }
    if (!entities.has(relation.entity)) return; // relación rota: la reporta domain
    // El destino tiene que ser la RAÍZ de un agregado: es lo que se referencia
    // por id y, por tanto, lo único que embed puede sustituir por el objeto. Una
    // entidad interna del mismo agregado ya se proyecta anidada por defecto.
    // La auto-referencia (Category.parent → Category) sí es válida: apunta a
    // otra instancia, que es su propio agregado.
    // Una entidad que no figura en ningún agregado es un agregado propio de una sola
    // entidad (el bloque domain ya lo avisa), así que referenciarla es referenciar una raíz.
    const aggregateRoots = new Set(Object.values(domain.aggregates ?? {}).map((agg) => agg.root));
    const targetIsRoot =
      aggregateRoots.size === 0 || aggregateRoots.has(relation.entity) || !aggregateOf.has(relation.entity);
    if (!targetIsRoot) {
      errors.push(
        `${where}.embed '${relName}': '${relation.entity}' es una entidad interna del agregado '${aggregateOf.get(relation.entity)}' y ya se proyecta anidada; embed es para referencias a la raíz de otro agregado`
      );
      return;
    }
    if (
      relation.entity !== rootEntity &&
      aggregateOf.has(rootEntity) &&
      aggregateOf.get(rootEntity) === aggregateOf.get(relation.entity)
    ) {
      errors.push(
        `${where}.embed '${relName}': '${relation.entity}' pertenece al mismo agregado que '${rootEntity}'; embed es para referencias a otro agregado`
      );
      return;
    }
    if (relation.cardinality !== 'many-to-one' && relation.cardinality !== 'one-to-one') {
      errors.push(
        `${where}.embed '${relName}': solo se pueden embeber relaciones many-to-one/one-to-one hacia otro agregado (declarada '${relation.cardinality}')`
      );
    }
  };

  // sort declara el orden POR DEFECTO de una salida de varios elementos. Es
  // contrato —es lo que recibe quien no pide un orden concreto— y por eso solo
  // vive en el output y solo sobre campos que ese payload realmente proyecta.
  // El desempate por id lo añade el generador siempre, se declare o no: sin él
  // dos páginas consecutivas pueden repetir u omitir filas.
  const checkSort = (payload, where) => {
    const scalarField = (entityName, fieldName) => {
      const field = domain.entities[entityName]?.fields?.[fieldName];
      if (!field) return { ok: false, reason: 'missing' };
      // Una colección no tiene un orden por columna, y un value object compuesto
      // ordena por un subcampo suyo, no por el objeto entero.
      if (field.list === true) return { ok: false, reason: 'list' };
      if (typeof field.type === 'string' && domain.types?.[field.type]?.fields) {
        return { ok: false, reason: 'composite' };
      }
      return { ok: true };
    };

    const seen = new Set();
    for (const criterion of payload.sort ?? []) {
      const [path] = String(criterion).split(':');
      if (seen.has(path)) {
        errors.push(`${where}.sort '${criterion}': '${path}' ya está declarado; un criterio de orden no se repite`);
        continue;
      }
      seen.add(path);

      const [head, nested] = path.split('.');
      if (!nested) {
        // Una relación no se ordena como tal: o es otro agregado (y entonces se
        // ordena por uno de sus campos, con dot-path) o es una entidad hija.
        if (domain.entities[payload.entity]?.relations?.[head]) {
          errors.push(
            `${where}.sort '${criterion}': '${head}' es una relación, no un campo; para ordenar por el agregado referenciado usa '${head}.<campo>' y embébelo`
          );
          continue;
        }
        const check = scalarField(payload.entity, head);
        if (check.reason === 'missing') {
          errors.push(`${where}.sort '${criterion}': el campo '${head}' no existe en la entidad '${payload.entity}'`);
        } else if (check.reason === 'list') {
          errors.push(`${where}.sort '${criterion}': '${head}' es una colección y no define un orden; ordena por un campo escalar`);
        } else if (check.reason === 'composite') {
          errors.push(
            `${where}.sort '${criterion}': '${head}' es un value object compuesto; ordena por uno de sus subcampos ('${head}.<subcampo>')`
          );
        }
        continue;
      }

      // Dot-path: solo sobre una relación EMBEBIDA. Ordenar por algo que la
      // respuesta no devuelve rompe el contrato, y exigir el embed es lo que
      // hace que el generador pueda detectar que este listado necesita un join.
      const relation = domain.entities[payload.entity]?.relations?.[head];
      const composite = domain.entities[payload.entity]?.fields?.[head];
      if (relation) {
        if (!(payload.embed ?? []).includes(head)) {
          errors.push(
            `${where}.sort '${criterion}': ordena por un campo de '${relation.entity}', que este payload no proyecta; añade '${head}' a embed o ordena por un campo propio`
          );
          continue;
        }
        if (!entities.has(relation.entity)) continue; // relación rota: la reporta domain
        const check = scalarField(relation.entity, nested);
        if (check.reason === 'missing') {
          errors.push(`${where}.sort '${criterion}': el campo '${nested}' no existe en la entidad '${relation.entity}'`);
        } else if (check.reason !== undefined && check.ok !== true) {
          errors.push(`${where}.sort '${criterion}': '${nested}' no es un campo escalar de '${relation.entity}'`);
        }
      } else if (composite && typeof composite.type === 'string' && domain.types?.[composite.type]?.fields) {
        if (!domain.types[composite.type].fields[nested]) {
          errors.push(`${where}.sort '${criterion}': el value object '${composite.type}' no tiene el campo '${nested}'`);
        }
      } else {
        errors.push(
          `${where}.sort '${criterion}': '${head}' no es una relación ni un value object de '${payload.entity}'`
        );
      }
    }
  };

  // Los campos por los que el CLIENTE puede ordenar (2.32, D15). Ordenar por un campo que la respuesta no enseña es un
  // oráculo de su valor: con `?sort=apiToken` y páginas de uno, la posición de cada fila acota su token. Lo de otro
  // agregado necesitaría un join que el finder no tiene, y una lista o un compuesto no tienen orden por columna.
  const checkSortable = (payload, where) => {
    const entity = domain.entities[payload.entity] ?? {};
    const sortable = new Set(payload.sortable);
    for (const path of payload.sortable) {
      const bad = (why) => error('CHK-USECASES-SORTABLE-FIELD', `${where}.sortable '${path}': ${why}`);
      const [head, nested] = path.split('.');
      if (entity.relations?.[head]) {
        bad(`'${head}' es una relación: el cliente no ordena por otro agregado ni por una entidad hija`);
        continue;
      }
      const field = entity.fields?.[head];
      if (!field) {
        bad(`el campo '${head}' no existe en la entidad '${payload.entity}'`);
        continue;
      }
      const composite = typeof field.type === 'string' ? domain.types?.[field.type]?.fields : null;
      const leaf = nested ? composite?.[nested] : field;
      if (field.list === true || (nested && !composite)) {
        bad(`'${head}' ${field.list === true ? 'es una colección y no define un orden' : 'no es un value object compuesto'}`);
      } else if (!nested && composite) {
        bad(`'${head}' es un value object compuesto; ordena por uno de sus subcampos ('${head}.<subcampo>')`);
      } else if (!leaf) {
        bad(`el value object '${field.type}' no tiene el campo '${nested}'`);
      } else if (leaf.list === true || (typeof leaf.type === 'string' && domain.types?.[leaf.type]?.fields)) {
        bad(`'${path}' no es un campo escalar`);
      } else if (field.sensitive === true || field.personal === true || leaf.sensitive === true || leaf.personal === true) {
        bad(`'${path}' es ${field.sensitive === true || leaf.sensitive === true ? 'sensitive' : 'personal'}: ordenar por él revela su valor fila a fila`);
      }
    }
    for (const criterion of payload.sort ?? []) {
      const [path] = String(criterion).split(':');
      if (sortable.has(path)) continue;
      warnIn(
        `${scopeOf(where)}.sortable`,
        'CHK-USECASES-SORT-NOT-SORTABLE',
        `${where}.sort '${criterion}': el orden por defecto no está en 'sortable', así que el cliente recibe ese orden pero no puede volver a pedirlo con '?sort=' — añade '${path}' a sortable, o acéptalo en decisions.yaml si es deliberado`
      );
    }
  };

  const checkPayload = (payload, where, { direction = 'output' } = {}) => {
    if (!payload || payload === 'void') return;
    if (payload.entity && !entities.has(payload.entity)) {
      errors.push(`${where}: la entidad '${payload.entity}' no existe en domain: entities`);
    }
    // paginated ya implica la colección (el sobre { items, page, size, … } la envuelve),
    // pero sin la política de pagination de api el generador no tiene tamaño de página ni tope.
    if (direction === 'output' && payload.paginated === true && !api?.pagination) {
      warnIn(scopeOf(where), 'CHK-USECASES-PAGINATED-NO-POLICY',
        `${where}: paginated: true pero api no declara pagination (style/defaultSize/maxSize) — el generador no tiene tamaño de página ni tope`
      );
    }
    if (payload.entity && entities.has(payload.entity)) {
      for (const path of payload.exclude ?? []) {
        checkExcludePath(payload.entity, path, where, new Set(direction === 'output' ? payload.embed ?? [] : []), { output: direction === 'output' });
      }
      for (const relName of payload.embed ?? []) {
        if (direction === 'input') {
          errors.push(`${where}.embed '${relName}': embed solo aplica al output; en la entrada la referencia viaja por id`);
          continue;
        }
        checkEmbed(payload.entity, relName, where);
      }
      // Un campo marcado `sensitive` en el dominio y proyectado tal cual en una salida o
      // en el payload de un evento sale del servicio. Con `{ entity: X }` la proyección
      // es TODA la entidad, así que basta con no acordarse de excluirlo: no hay nada que
      // falle, y el dato aparece en la respuesta HTTP, en el cuerpo del evento y en el
      // log de quien lo consuma. Es aviso porque exponerlo puede ser deliberado (un
      // endpoint de administración), pero entonces se dice.
      if (direction === 'output') {
        const excluded = new Set(payload.exclude ?? []);
        for (const [fieldName, field] of Object.entries(domain.entities[payload.entity]?.fields ?? {})) {
          if (field?.sensitive !== true || excluded.has(fieldName)) continue;
          warnIn(
            `${scopeOf(where)}.${fieldName}`,
            'CHK-MODEL-SENSITIVE-PROJECTED',
            `${where}: proyecta '${fieldName}', que domain marca 'sensitive: true' — sale del servicio en la respuesta y en cualquier log que la registre. Sácalo con 'exclude', o di en la descripción por qué este consumidor sí debe verlo`
          );
        }
      }
      if (payload.sortable) {
        if (direction === 'input') {
          error('CHK-USECASES-SORTABLE-FIELD', `${where}.sortable: el orden que el cliente puede pedir es de la salida; en la entrada no tiene efecto`);
        } else {
          checkSortable(payload, where);
        }
      }
      if ((payload.sort ?? []).length > 0) {
        if (direction === 'input') {
          errors.push(`${where}.sort: el orden es una decisión de la salida; en la entrada no tiene efecto`);
        } else if (payload.list !== true && payload.paginated !== true) {
          errors.push(`${where}.sort: solo tiene sentido en una salida de varios elementos (list o paginated)`);
        } else {
          checkSort(payload, where);
        }
      } else if (direction === 'output' && (payload.list === true || payload.paginated === true)) {
        // La simetría que faltaba. Un `sort` declarado se vigila con once reglas; su
        // AUSENCIA no se vigilaba con ninguna, y es el caso que esconde una decisión
        // en vez de una errata: hay un default correcto (orden por id, con su
        // desempate), así que nada se rompe y nada avisa.
        //
        // El problema no es el default: es que el orden es CONTRATO, y cuando el
        // diseño calla, la decisión se acaba tomando fuera del diseño — en la prosa de
        // validation-scenarios.md, que ningún schema contrasta, o en el adaptador que
        // el agente improvisa porque tiene que escribir algo. Las dos veces el
        // artefacto promete una cosa y el servicio hace otra, sin que nada lo cruce.
        // Por eso es aviso y no error: el orden por id es una decisión legítima — lo que
        // no es legítimo es no haberla tomado. Y se toma ESCRIBIÉNDOLA (`sort: [id]`), no
        // aceptándola en decisions.yaml: es de las clases sin default seguro.
        warnIn(
          scopeOf(where),
          'CHK-USECASES-COLLECTION-NO-SORT',
          `${where}: devuelve varios elementos y no declara 'sort' — el orden será por id del agregado. ` +
            (payload.paginated === true
              ? `Es contrato: es lo que recibe quien no pide un '?sort='. `
              : `Es contrato: es el orden en el que el consumidor recibe la colección. `) +
            `Si los escenarios o el consumidor asumen otro (más reciente primero, alfabético…), decláralo aquí en vez de darlo por hecho fuera del diseño`
        );
      }
    }
    if (payload.fields) checkFieldMap(payload.fields, where);
  };

  // domain: campos internos de value objects compuestos
  for (const [typeName, typeDef] of Object.entries(domain.types ?? {})) {
    if (typeDef?.fields) {
      checkFieldMap(typeDef.fields, `domain: types.${typeName}.fields`, {
        // Colección dentro de un value object = colección anidada, sin mapeo relacional limpio.
        listRejection:
          'list no es válido dentro de un value object (sería una colección anidada); declara la colección como campo de la entidad'
      });
    }
  }

  // domain: tipos en fields, entidades en relations y lifecycle
  for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
    checkFieldMap(entity.fields, `domain: ${entityName}.fields`);
    // La identidad de la entidad: ni cero ni dos. Sin ninguna, el generador no tiene
    // clave primaria ni sabe por qué campo resolver un `{id}` de ruta; con dos, elige
    // una y la otra queda como un campo normal, así que la unicidad que el diseño creía
    // declarar no la sostiene nadie. El schema no puede expresarlo: `id` es un booleano
    // por campo y ningún `required` cuenta cuántos lo traen.
    const idFields = Object.entries(entity.fields ?? {})
      .filter(([, field]) => field?.id === true)
      .map(([name]) => name);
    if (idFields.length === 0) {
      error(
        'CHK-DOMAIN-SINGLE-ID',
        `domain: ${entityName}.fields: ningún campo declara 'id: true' — la entidad no tiene identidad y el generador no sabe por qué campo resolverla`
      );
    } else if (idFields.length > 1) {
      error(
        'CHK-DOMAIN-SINGLE-ID',
        `domain: ${entityName}.fields: varios campos declaran 'id: true' (${idFields.join(', ')}) — la identidad de una entidad es un solo campo; para una clave compuesta usa 'persistence: entities.${entityName}.naturalKey'`
      );
    }
    for (const [relName, rel] of Object.entries(entity.relations ?? {})) {
      if (!entities.has(rel.entity)) {
        errors.push(`domain: ${entityName}.relations.${relName}: la entidad '${rel.entity}' no existe`);
      }
    }
    if (entity.lifecycle) {
      const where = `domain: ${entityName}.lifecycle`;
      const stateField = entity.fields?.[entity.lifecycle.field];
      if (!stateField) {
        errors.push(`${where}: el campo '${entity.lifecycle.field}' no existe en la entidad`);
      } else {
        const values = enumValuesOf(stateField);
        if (!values) {
          errors.push(`${where}: el campo '${entity.lifecycle.field}' no es un enum (inline o nominal)`);
        } else {
          const valueSet = new Set(values);
          for (const [from, targets] of Object.entries(entity.lifecycle.transitions ?? {})) {
            if (!valueSet.has(from)) {
              errors.push(`${where}.transitions: el estado '${from}' no es un valor del enum`);
            }
            for (const to of targets ?? []) {
              if (!valueSet.has(to)) {
                errors.push(`${where}.transitions.${from}: el estado destino '${to}' no es un valor del enum`);
              }
            }
          }
          for (const value of values) {
            if (!(value in (entity.lifecycle.transitions ?? {}))) {
              warn('CHK-DOMAIN-STATE-NO-TRANSITIONS', `${where}.transitions: el estado '${value}' no declara transiciones (¿terminal? decláralo con [])`);
            }
          }
        }
      }
    }
  }

  // domain: agregados — raíz y miembros existen, pertenencia sin solapes
  const aggregates = domain.aggregates ?? {};
  const aggregateOf = new Map(); // entidad → nombre del agregado al que pertenece
  for (const [aggName, agg] of Object.entries(aggregates)) {
    const where = `domain: aggregates.${aggName}`;
    if (!entities.has(agg.root)) {
      errors.push(`${where}.root: la entidad '${agg.root}' no existe en domain: entities`);
    }
    const members = [agg.root, ...(agg.entities ?? [])];
    if ((agg.entities ?? []).includes(agg.root)) {
      errors.push(`${where}.entities: la raíz '${agg.root}' es miembro implícito, no se repite como entidad interna`);
    }
    for (const member of members) {
      if (member !== agg.root && !entities.has(member)) {
        errors.push(`${where}.entities: la entidad '${member}' no existe en domain: entities`);
      }
      if (aggregateOf.has(member) && aggregateOf.get(member) !== aggName) {
        errors.push(
          `domain: aggregates: la entidad '${member}' pertenece a más de un agregado ('${aggregateOf.get(member)}' y '${aggName}')`
        );
      } else {
        aggregateOf.set(member, aggName);
      }
    }
  }
  if (Object.keys(aggregates).length > 0) {
    const roots = new Set(Object.values(aggregates).map((agg) => agg.root));
    for (const entityName of entities) {
      if (!aggregateOf.has(entityName)) {
        warn('CHK-DOMAIN-ENTITY-NO-AGGREGATE',
          `domain: la entidad '${entityName}' no pertenece a ningún agregado (¿es un agregado propio de una sola entidad?)`
        );
      }
    }
    // referencias hacia entidades internas de otro agregado: deberían apuntar a la raíz (por id)
    for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
      for (const [relName, rel] of Object.entries(entity.relations ?? {})) {
        const targetAgg = aggregateOf.get(rel.entity);
        if (
          targetAgg !== undefined &&
          !roots.has(rel.entity) &&
          aggregateOf.get(entityName) !== targetAgg
        ) {
          warn('CHK-DOMAIN-RELATION-TO-INNER',
            `domain: ${entityName}.relations.${relName}: apunta a '${rel.entity}', entidad interna del agregado '${targetAgg}' — referencia la raíz '${aggregates[targetAgg].root}' por id`
          );
        }
        // Una colección hacia la RAÍZ de otro agregado es composición encubierta: dice
        // «estas otras raíces son mías», y no lo son —cada una tiene su propia frontera
        // transaccional y su propio ciclo de vida—. Lo que el generador materializa a
        // partir de ahí es una relación navegable entre agregados, que es justo lo que la
        // arquitectura prohíbe: la lectura conjunta se resuelve proyectando, no navegando.
        // La auto-referencia a-muchos de una raíz (Profile.follows → Profile) es el mismo caso: apunta a OTRAS
        // instancias, y cada una es su propio agregado. Se escapaba porque las dos puntas son el mismo agregado
        // por nombre, y el generador la dejaba sin campo al agente (conduit, inc. 8 de keel-recover).
        const selfCollection = rel.entity === entityName;
        if (
          targetAgg !== undefined &&
          roots.has(rel.entity) &&
          (aggregateOf.get(entityName) !== targetAgg || selfCollection) &&
          (rel.cardinality === 'one-to-many' || rel.cardinality === 'many-to-many')
        ) {
          warn(
            'CHK-DOMAIN-COLLECTION-CROSSES-AGGREGATE',
            selfCollection
              ? `domain: ${entityName}.relations.${relName}: es una colección '${rel.cardinality}' hacia '${rel.entity}' mismo — cada otra instancia es su propio agregado, así que es composición encubierta igual que hacia otra raíz. La relación entre instancias es una entidad propia (un agregado con dos referencias por id), y la lectura conjunta se proyecta`
              : `domain: ${entityName}.relations.${relName}: es una colección '${rel.cardinality}' hacia '${rel.entity}', que es la raíz de OTRO agregado ('${targetAgg}') — eso es composición encubierta: cada raíz tiene su propia frontera. Si de verdad son suyas, están en el mismo agregado; si no, la relación va por id y la lectura conjunta se proyecta`
          );
        }
      }
    }
    // Una entidad interna con máquina de estados propia compite con su raíz: la raíz
    // gobierna el agregado, y si la hija cambia de estado por su cuenta hay dos dueños
    // de la misma consistencia. El generador le dará su propio guard de transición, y
    // entonces el invariante que la raíz creía sostener depende de quién escriba antes.
    for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
      const agg = aggregateOf.get(entityName);
      if (!entity.lifecycle || agg === undefined || roots.has(entityName)) continue;
      warn(
        'CHK-DOMAIN-INNER-LIFECYCLE',
        `domain: ${entityName}.lifecycle: es una entidad interna del agregado '${agg}' y declara su propia máquina de estados — la consistencia del agregado la gobierna su raíz '${aggregates[agg].root}'. Si el estado de '${entityName}' cambia por su cuenta, hay dos dueños; si lo dirige la raíz, dilo en las transiciones de la raíz`
      );
    }
  }

  // ─── Las cotas del dominio no llegan al input, y nada lo decía ─────────────────
  //
  // `payload: { entity: X }` HEREDA las constraints de la entidad; `payload: { fields: … }`
  // toma el nodo tal cual. Redeclarar `subject: { type: string, required: true }` cuando
  // `Template.subject` declara `maxLength: 200` no es un error —el input y el almacén son
  // contratos distintos, y un input puede aceptar a propósito otra cosa—, pero hoy la diferencia
  // es INVISIBLE: el DTO sale sin @Size, la violación se descubre como 409 de integridad en el
  // INSERT en vez de 400 en el borde, y el code que el cliente recibe no es el del diseño.
  //
  // Por eso avisa y no obliga: se cierra actuando (declarando la cota en el input), no
  // aceptándolo por escrito. Y no se hereda por nombre: eso sería inventar un enlace que el
  // diseño no declara.

  // Constraints efectivas de un campo: las suyas más las que le llegan por su value type.
  const constraintsOf = (field) => {
    const propias = Object.keys(field?.constraints ?? {});
    const delTipo = Object.keys(domain.types?.[field?.type]?.constraints ?? {});
    return [...new Set([...propias, ...delTipo])];
  };

  const acotadosDelDominio = new Map();
  for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
    for (const [name, field] of Object.entries(entity.fields ?? {})) {
      const cotas = constraintsOf(field);
      if (cotas.length === 0) continue;
      if (!acotadosDelDominio.has(name)) acotadosDelDominio.set(name, []);
      acotadosDelDominio.get(name).push({ entityName, cotas });
    }
  }

  const checkInputConstraints = (op, opName) => {
    for (const [name, field] of Object.entries(op?.input?.fields ?? {})) {
      if (constraintsOf(field).length > 0) continue;
      const enElDominio = acotadosDelDominio.get(name);
      if (!enElDominio) continue;
      const donde = enElDominio.map((d) => `${d.entityName}.${name} (${d.cotas.join(', ')})`).join(', ');
      warn('CHK-USECASES-INPUT-UNBOUNDED',
        `use-cases: ${opName}.input.fields.${name}: el dominio acota este campo (${donde}) y el input no. Un input con fields NO hereda del dominio: el DTO saldrá sin la validación, así que la violación se descubrirá como conflicto de integridad al escribir —no como 400 en el borde— y con un code que no es el del diseño. Declara aquí la cota, o el value type que ya la lleva`
      );
    }
  };

  // ─── Convenciones de determinación, declaradas (DSL 2.14) ──────────────────────
  //
  // `compare`, `match` y `constraints.scalePolicy` existen porque tres decisiones de contrato
  // —qué es el mismo texto, cómo casa un filtro, qué pasa con un decimal de más— solo podían
  // escribirse en la prosa de `validation-scenarios.md`, y el generador no la lee. Lo de aquí
  // es su coherencia mecánica; la obligación de decidir la escala va más abajo.
  const baseOf = (field) => {
    const type = field?.type;
    return domain.types?.[type]?.base ?? type ?? null;
  };
  const isText = (field) => ['string', 'text'].includes(baseOf(field));
  const typeConstraints = (field) => domain.types?.[field?.type]?.constraints ?? {};
  const scaleOf = (field) => field?.constraints?.scale ?? typeConstraints(field).scale ?? null;
  const scalePolicyOf = (field) => field?.constraints?.scalePolicy ?? typeConstraints(field).scalePolicy ?? null;

  for (const [typeName, type] of Object.entries(domain.types ?? {})) {
    if (type?.constraints?.scalePolicy && type.constraints.scale == null) {
      error(
        'CHK-DOMAIN-SCALE-POLICY-WITHOUT-SCALE',
        `domain: types.${typeName}.constraints.scalePolicy: no hay scale al lado — la política dice qué hacer con los decimales DE MÁS, y sin escala no hay «de más»`
      );
    }
  }

  // Todos los nodos de campo que se pueden declarar, con lo que cada sitio admite.
  const fieldSites = [];
  for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
    for (const [name, field] of Object.entries(entity.fields ?? {})) {
      fieldSites.push({ where: `domain: ${entityName}.fields.${name}`, field, filter: false });
    }
  }
  for (const [opName, op] of Object.entries(operations)) {
    for (const [name, field] of Object.entries(op?.input?.fields ?? {})) {
      fieldSites.push({ where: `use-cases: ${opName}.input.fields.${name}`, field, filter: op.kind === 'query' });
    }
    for (const [name, field] of Object.entries(op?.output?.fields ?? {})) {
      fieldSites.push({ where: `use-cases: ${opName}.output.fields.${name}`, field, filter: false });
    }
  }
  for (const [eventName, event] of Object.entries(messaging?.publishing?.events ?? {})) {
    for (const [name, field] of Object.entries(event?.payload ?? {})) {
      fieldSites.push({ where: `messaging: publishing.events.${eventName}.payload.${name}`, field, filter: false });
    }
  }
  for (const { where, field, filter } of fieldSites) {
    if (!field || typeof field !== 'object') continue;
    for (const prop of ['compare', 'match']) {
      if (field[prop] !== undefined && !isText(field)) {
        error(
          'CHK-FIELD-COMPARE-NOT-TEXT',
          `${where}.${prop}: el campo es '${field.type}', no texto — plegar mayúsculas y acentos o casar por partes solo tiene sentido en un string o text`
        );
      }
    }
    if (field.match !== undefined && !filter) {
      error(
        'CHK-USECASES-MATCH-OUTSIDE-QUERY',
        `${where}.match: match dice cómo casa un FILTRO, y aquí no hay ninguno — solo vale en el input de una query (kind: query)`
      );
    }
    if (field.constraints?.scalePolicy && scaleOf(field) == null) {
      error(
        'CHK-DOMAIN-SCALE-POLICY-WITHOUT-SCALE',
        `${where}.constraints.scalePolicy: ni el campo ni su tipo declaran scale — la política dice qué hacer con los decimales DE MÁS, y sin escala no hay «de más»`
      );
    }
  }

  // ─── Los filtros de una query (DSL 2.22) ──────────────────────────────────────
  //
  // `filter` dice qué restringe un input que no se llama como el campo, y `where` las igualdades
  // fijas de la query. Con todos los inputs enlazados el generador emite el finder, así que una
  // ruta que no existe o un operador que no casa con su tipo saldría como un finder que no
  // compila o, peor, que compara otra cosa: se paran aquí.
  const FILTER_NUMERIC = new Set(['int', 'long', 'decimal']);
  const FILTER_TEMPORAL = new Set(['date', 'timestamp']);
  const filterFamilyOf = (base) => (FILTER_NUMERIC.has(base) ? 'number' : FILTER_TEMPORAL.has(base) ? base : ['string', 'text'].includes(base) ? 'text' : base);
  // La ruta de un filtro sobre la entidad: un campo, un subcampo de un value object o una relación a otra raíz.
  const filterTarget = (entity, path) => {
    const [head, sub] = path.split('.');
    const field = entity.fields?.[head];
    if (field && sub) {
      const subField = domain.types?.[field.type]?.fields?.[sub];
      return subField && !subField.list && !domain.types?.[subField.type]?.fields ? { field: subField, base: baseOf(subField) } : null;
    }
    if (field) return field.list || domain.types?.[field.type]?.fields ? null : { field, base: baseOf(field) };
    const relation = sub ? null : entity.relations?.[head];
    if (relation && ['many-to-one', 'one-to-one'].includes(relation.cardinality)) return { relation, base: 'uuid' };
    return null;
  };
  for (const [opName, op] of Object.entries(operations)) {
    const filtered = Object.entries(op?.input?.fields ?? {}).filter(([, field]) => field?.filter);
    const searched = Object.entries(op?.input?.fields ?? {}).filter(([, field]) => field?.search);
    if (op?.kind !== 'query') {
      for (const [name] of filtered) {
        error('CHK-USECASES-FILTER-OUTSIDE-QUERY', `use-cases: ${opName}.input.fields.${name}.filter: un filtro restringe lo que devuelve una búsqueda, y ${opName} no es una query (kind: query)`);
      }
      for (const [name] of searched) {
        error('CHK-USECASES-FILTER-OUTSIDE-QUERY', `use-cases: ${opName}.input.fields.${name}.search: una búsqueda libre restringe lo que devuelve una búsqueda, y ${opName} no es una query (kind: query)`);
      }
      if (op?.where) error('CHK-USECASES-FILTER-OUTSIDE-QUERY', `use-cases: ${opName}.where: el filtro fijo de una búsqueda, y ${opName} no es una query (kind: query)`);
      continue;
    }
    if (filtered.length === 0 && searched.length === 0 && !op.where) continue;
    const entityName = typeof op.output === 'object' ? op.output?.entity : null;
    const entity = entityName ? domain.entities?.[entityName] : null;
    if (!entity) {
      error('CHK-USECASES-FILTER-FIELD-UNKNOWN', `use-cases: ${opName}: filter y where restringen la entidad de la salida, y la de ${opName} no es una entidad del dominio (output.entity)`);
      continue;
    }
    for (const [name, input] of filtered) {
      const where = `use-cases: ${opName}.input.fields.${name}.filter`;
      const target = filterTarget(entity, input.filter.field);
      if (!target) {
        error('CHK-USECASES-FILTER-FIELD-UNKNOWN', `${where}: '${input.filter.field}' no es un campo escalar de ${entityName}, ni el subcampo de uno de sus value objects, ni una relación many-to-one/one-to-one a otra raíz`);
        continue;
      }
      const op_ = input.filter.op;
      const ranged = !['eq', 'ne', 'in'].includes(op_);
      if (ranged && (input.match !== undefined || input.compare !== undefined)) {
        error('CHK-USECASES-FILTER-TYPE', `${where}: '${op_}' compara por orden, y match/compare dicen cómo casa una IGUALDAD de texto — quítalos o usa op: eq`);
      }
      // ne (2.32) es la negación EXACTA: «distinto de ACME ignorando mayúsculas» no lo ha pedido ningún diseño, y su
      // sombra plegada con nulos es otra pregunta por motor. in pliega cada elemento (D12), pero un `contains` sobre
      // una lista es una búsqueda libre: para eso está `search`.
      if (op_ === 'ne' && (input.match !== undefined || input.compare !== undefined)) {
        error('CHK-USECASES-FILTER-TYPE', `${where}: 'ne' es la desigualdad exacta y no admite match ni compare — quítalos`);
      }
      if (op_ === 'in' && input.match !== undefined && input.match !== 'exact') {
        error('CHK-USECASES-FILTER-TYPE', `${where}: 'in' casa cada valor ENTERO (match: exact); '${input.match}' sobre una lista es una búsqueda libre — usa search`);
      }
      if (ranged && !FILTER_NUMERIC.has(target.base) && !FILTER_TEMPORAL.has(target.base)) {
        error('CHK-USECASES-FILTER-TYPE', `${where}: '${op_}' ordena, y '${input.filter.field}' es ${target.base}: los operadores de orden solo valen sobre números e instantes`);
      }
      // D10: in pide una lista del tipo del campo; cualquier otro operador, un valor solo.
      if (op_ === 'in' && !input.list) {
        error('CHK-USECASES-FILTER-IN-NOT-LIST', `${where}: 'in' casa con uno de VARIOS valores, y '${name}' no es una lista — decláralo 'list: true' del tipo de '${input.filter.field}', o usa op: eq`);
      } else if ((input.list && op_ !== 'in') || filterFamilyOf(baseOf(input)) !== filterFamilyOf(target.base)) {
        error('CHK-USECASES-FILTER-TYPE', `${where}: el input es ${input.list && op_ !== 'in' ? 'una lista' : baseOf(input)} y '${input.filter.field}' es ${target.base} — un filtro compara un valor con otro del mismo tipo${input.list && op_ !== 'in' ? " (una lista solo filtra con op: in)" : ''}`);
      }
    }
    // La búsqueda libre (2.32, D13): un OR de comparaciones de texto sobre los campos de `over`. Un campo que no es
    // texto no tiene sombra que plegar ni LIKE que escapar: se para aquí.
    for (const [name, input] of searched) {
      const where = `use-cases: ${opName}.input.fields.${name}.search`;
      if (input.list || filterFamilyOf(baseOf(input)) !== 'text') {
        error('CHK-USECASES-SEARCH-FIELD', `${where}: la búsqueda libre recibe UN texto, y '${name}' es ${input.list ? 'una lista' : baseOf(input)}`);
      }
      for (const path of input.search.over ?? []) {
        const target = filterTarget(entity, path);
        if (!target || target.relation || filterFamilyOf(target.base) !== 'text') {
          error('CHK-USECASES-SEARCH-FIELD', `${where}.over: '${path}' no es un campo de texto de ${entityName} ni el subcampo de texto de uno de sus value objects`);
        }
      }
    }
    for (const [name, value] of Object.entries(op.where ?? {})) {
      const where = `use-cases: ${opName}.where.${name}`;
      const field = entity.fields?.[name];
      if (!field || field.list || domain.types?.[field.type]?.fields) {
        error('CHK-USECASES-FILTER-FIELD-UNKNOWN', `${where}: '${name}' no es un campo escalar de ${entityName}`);
        continue;
      }
      const values = enumValuesOf(field);
      const base = baseOf(field);
      const fits = values ? values.includes(value) : base === 'boolean' ? typeof value === 'boolean' : filterFamilyOf(base) === 'text' ? typeof value === 'string' : FILTER_NUMERIC.has(base) ? Number.isInteger(value) : false;
      if (!fits) {
        error('CHK-USECASES-FILTER-TYPE', `${where}: ${JSON.stringify(value)} no es un valor de '${name}' (${values ? `uno de ${values.join(', ')}` : base})`);
      }
    }
  }

  // La escala de un decimal de ENTRADA no tiene default seguro. Rechazar rompe al cliente que
  // manda `19.999`; redondear le cambia el importe sin decírselo. Hasta 2.14 el diseño solo podía
  // decirlo en prosa —«la escala se valida, no se ajusta»— y el generador hacía lo único que el
  // YAML le dejaba ver: nada en el borde, y el redondeo silencioso de la columna al escribir. La
  // corrida `catalog` lo pagó con `@Digits` escritos a mano en cada comando y parámetro de query.
  const unscaled = [];
  const decimalsNeedingPolicy = (field, label) => {
    if (!field || typeof field !== 'object' || field.generated || field.computed) return;
    const composite = domain.types?.[field.type]?.fields;
    if (composite) {
      for (const [sub, subField] of Object.entries(composite)) {
        decimalsNeedingPolicy(subField, `${label}.${sub}`);
      }
      return;
    }
    if (baseOf(field) === 'decimal' && scaleOf(field) != null && !scalePolicyOf(field)) {
      unscaled.push(`${label}${domain.types?.[field.type] ? ` (${field.type})` : ''}`);
    }
  };
  for (const [opName, op] of Object.entries(operations)) {
    for (const [name, field] of Object.entries(op?.input?.fields ?? {})) {
      decimalsNeedingPolicy(field, `${opName}.${name}`);
    }
    const inputEntity = op?.input?.entity;
    for (const [name, field] of Object.entries(domain.entities?.[inputEntity]?.fields ?? {})) {
      decimalsNeedingPolicy(field, `${opName}.${name}`);
    }
  }
  // La política de cada decimal con escala del diseño (tipos y campos), para contrastarla
  // con la prosa de convenciones: null donde no se declaró.
  const scaledDecimalPolicies = () => {
    const out = [];
    for (const type of Object.values(domain.types ?? {})) {
      if (type?.base === 'decimal' && type.constraints?.scale != null) out.push(type.constraints.scalePolicy ?? null);
    }
    for (const { field } of fieldSites) {
      if (field?.constraints?.scale != null && baseOf(field) === 'decimal') out.push(scalePolicyOf(field));
    }
    return out;
  };

  if (unscaled.length > 0) {
    obligation(
      'OBL-DECIMAL-SCALE-POLICY',
      'domain',
      `${[...new Set(unscaled)].join(', ')}: un decimal con escala llega por la entrada y el diseño no dice qué pasa ` +
        `si trae más decimales. Rechazarlo (400) y redondearlo son las dos legítimas y ninguna es un default seguro; ` +
        `declara constraints.scalePolicy (reject | round) donde vive la escala, o acepta por escrito que el generador redondee`
    );
  }

  // use-cases: payloads, emits, cache
  for (const [opName, op] of Object.entries(operations)) {
    checkInputConstraints(op, opName);
    // `dispatches` (2.21): cada destino, un command de este servicio que no es la propia operación.
    for (const target of op.dispatches ?? []) {
      const dispatched = operations[target];
      if (target === opName) {
        error('CHK-USECASES-DISPATCH-TARGET', `use-cases: ${opName}.dispatches: la operación se despacha a sí misma — eso no es un enlace, es un bucle`);
      } else if (!dispatched) {
        error('CHK-USECASES-DISPATCH-TARGET', `use-cases: ${opName}.dispatches: '${target}' no es una operación de use-cases — el despacho apunta a algo que el servicio no hace`);
      } else if ((dispatched.kind ?? 'command') !== 'command') {
        error('CHK-USECASES-DISPATCH-TARGET', `use-cases: ${opName}.dispatches: '${target}' es una query — una lectura no se despacha, se consulta (inyecta su puerto o su lector)`);
      }
    }
    checkPayload(op.input, `use-cases: ${opName}.input`, { direction: 'input' });
    checkPayload(op.output, `use-cases: ${opName}.output`);
    for (const event of op.emits ?? []) {
      emittedEvents.add(event);
      if (!publishedEvents.has(event)) {
        if (!messaging && wip) {
          pending.push(`use-cases: ${opName}.emits: el evento '${event}' está pendiente de definir en messaging`);
        } else {
          errors.push(
            `use-cases: ${opName}.emits: el evento '${event}' no está en messaging: publishing.events` +
              (messaging ? '' : ' (no hay capa messaging)')
          );
        }
      }
    }
    for (const event of op.cache?.invalidatedBy ?? []) {
      if (!publishedEvents.has(event) && !consumedEvents.has(event)) {
        if (!messaging && wip) {
          pending.push(
            `use-cases: ${opName}.cache.invalidatedBy: el evento '${event}' está pendiente de definir en messaging`
          );
        } else {
          errors.push(`use-cases: ${opName}.cache.invalidatedBy: el evento '${event}' no existe en messaging`);
        }
      }
    }
    // La clave de caché se compone con campos del input: un nombre que la operación no
    // recibe produce una clave que nunca varía por ese eje (o que el generador no puede
    // resolver), y el fallo es silencioso — se sirve la entrada equivocada.
    for (const keyField of op.cache?.keyFields ?? []) {
      if (!inputAcceptsName(op, keyField)) {
        errors.push(
          `use-cases: ${opName}.cache.keyFields: el campo '${keyField}' no está en el input de la operación`
        );
      }
    }
    if (op.cache && op.kind !== 'query') {
      warn('CHK-USECASES-CACHE-ON-COMMAND', `use-cases: ${opName}: tiene cache pero no es kind: query`);
    }
    // Gemela de la anterior, por el otro lado: una lectura no produce hechos. Si los
    // produce, una de las dos declaraciones miente, y el generador no tiene forma de
    // saber cuál: emitiría el evento desde un handler de consulta, que es donde nadie
    // lo busca cuando aparezca publicado dos veces.
    if (op.kind === 'query' && (op.emits ?? []).length > 0) {
      error(
        'CHK-USECASES-QUERY-EMITS',
        `use-cases: ${opName}.emits: una operación kind: query no publica eventos (emite ${op.emits.join(', ')}) — si de verdad produce un hecho, es un command`
      );
    }
    // Los campos que la infraestructura asigna no vienen de fuera. Declararlos en el
    // input los convierte en parámetros que el cliente elige: un `generated` deja de
    // ser generado y un `computed` deja de ser derivado, sin que nada falle — el
    // servidor acepta el valor que le manden. El resto del módulo ya da por hecho lo
    // contrario (los salta al cruzar payloads de suscripción), así que sin esta regla
    // las dos mitades del validador suponen cosas distintas del mismo campo.
    // Una escritura que no puede fallar no existe: hay precondiciones, hay conflictos de
    // estado, hay unicidad. Un command sin ningún `error` declarado no dice que no falle
    // — dice que nadie escribió qué pasa cuando falla, y entonces el generador contesta
    // con el 500 genérico o inventa un code, y el escenario que debería cubrirlo no se
    // puede escribir porque no hay nada contra lo que afirmar.
    // Una operación que mueve el estado de dos agregados a la vez pide una transacción
    // que los abarque, y eso contradice la frontera que define un agregado: cada uno es
    // su propia unidad de consistencia. El generador puede materializarlo —con
    // `per-operation` cabe todo en una transacción— y entonces la frontera existe en el
    // diseño y no en el código. La salida es la de siempre: uno de los dos se entera por
    // un evento.
    const touchedAggregates = new Set(
      (op.transitions ?? [])
        .map((transition) => aggregateOf.get(transition.entity))
        .filter((name) => name !== undefined)
    );
    // Con `per-aggregate` no se puede materializar: es una contradicción y se corrige. Con
    // `per-operation` sí cabe en una transacción, y entonces es una DECISIÓN por operación —la
    // de room-booking (corrida R8): liberar franjas y re-ocuparlas para quien espera tiene que ser
    // atómico—, que se toma a sabiendas y se acepta por escrito, o se deshace con un evento.
    if (touchedAggregates.size > 1) {
      const list = `${touchedAggregates.size} agregados a la vez (${[...touchedAggregates].join(', ')})`;
      if (persistence?.consistency?.transactionalBoundary === 'per-operation') {
        warnIn(
          `use-cases.${opName}.transitions`,
          'CHK-USECASES-MULTI-AGGREGATE-TX',
          `use-cases: ${opName}.transitions: mueve el estado de ${list} en una sola transacción, que la frontera por operación permite — ` +
            `pero la frontera de los agregados existe entonces en el diseño y no en el código. Acéptalo por escrito para esta operación, o que uno se entere por un evento`
        );
      } else {
        warn(
          'CHK-USECASES-MULTI-AGGREGATE',
          `use-cases: ${opName}.transitions: mueve el estado de ${list} — cada agregado es una unidad de consistencia propia. Si de verdad tienen que cambiar juntos, están mal separados; si no, uno se entera por un evento`
        );
      }
    }
    // Se excluye lo que no tiene a quién contestar. Un barrido programado no responde a
    // nadie: su desenlace es una transición o un evento, y exigirle un catálogo de
    // errores sería pedir un contrato con un llamante que no existe. La exclusión es
    // deliberada y se descubrió midiendo: sin ella, los tres únicos casos que la regla
    // encuentra en los diseños reales son barridos, o sea ruido en el 100%.
    const answersToSomeone = op.schedule === undefined && op.internal !== true;
    if (op.kind === 'command' && answersToSomeone && (op.errors ?? []).length === 0) {
      warnIn(
        `use-cases.${opName}`,
        'CHK-USECASES-COMMAND-NO-ERRORS',
        `use-cases: ${opName}: es un command expuesto y no declara ningún 'error' — qué contesta el servicio cuando la operación no se puede aplicar no está en el diseño, así que lo elegiría el generador y ningún escenario podría afirmarlo`
      );
    }
    for (const [fieldName, field] of Object.entries(op.input?.fields ?? {})) {
      const why =
        field?.generated === true
          ? "'generated: true' lo asigna la infraestructura"
          : field?.computed !== undefined
            ? "'computed' se deriva de otros campos"
            : null;
      if (!why) continue;
      error(
        'CHK-USECASES-INPUT-GENERATED',
        `use-cases: ${opName}.input.fields.${fieldName}: ${why} y no puede venir del cliente — quítalo del input, o quítale la marca si de verdad es un dato de entrada`
      );
    }
  }

  // use-cases: transiciones de lifecycle que ejecuta cada operación. Es el único enlace
  // del DSL entre un caso de uso y la máquina de estados de domain, y lo que hace
  // verificable que la transición existe de verdad: el generador deriva un guard que
  // rechaza cualquier destino no declarado, así que una operación que pide una arista
  // que el lifecycle no tiene no falla al generar — falla en cada ejecución, en runtime.
  const executedTransitions = new Set(); // `${entidad}|${from}|${to}` (para la inversa)
  for (const [opName, op] of Object.entries(operations)) {
    if (!op.transitions) continue;
    // Una query no cambia de estado: si declara transiciones, una de las dos cosas miente.
    if (op.kind === 'query') {
      errors.push(`use-cases: ${opName}.transitions: una operación kind: query no cambia de estado`);
    }
    for (const [index, transition] of op.transitions.entries()) {
      const where = `use-cases: ${opName}.transitions[${index}]`;
      const entity = domain.entities?.[transition.entity];
      if (!entity) {
        errors.push(`${where}.entity: la entidad '${transition.entity}' no existe en domain: entities`);
        continue;
      }
      const lifecycle = entity.lifecycle;
      if (!lifecycle) {
        errors.push(
          `${where}.entity: la entidad '${transition.entity}' no declara lifecycle — sin máquina de estados no hay transición que ejecutar`
        );
        continue;
      }
      const values = enumValuesOf(entity.fields?.[lifecycle.field]);
      // Si el lifecycle está mal formado, el bloque de domain ya lo reportó: no se duplica.
      if (!values) continue;
      const valueSet = new Set(values);
      if (!valueSet.has(transition.to)) {
        errors.push(
          `${where}.to: el estado '${transition.to}' no es un valor del enum '${lifecycle.field}' de ${transition.entity}`
        );
        continue;
      }
      for (const from of transition.from ?? []) {
        if (!valueSet.has(from)) {
          errors.push(
            `${where}.from: el estado '${from}' no es un valor del enum '${lifecycle.field}' de ${transition.entity}`
          );
          continue;
        }
        if (!(lifecycle.transitions?.[from] ?? []).includes(transition.to)) {
          errors.push(
            `${where}: la transición '${from}' → '${transition.to}' no está declarada en ` +
              `domain: ${transition.entity}.lifecycle.transitions.${from} — el guard del generador la rechazaría siempre`
          );
          continue;
        }
        executedTransitions.add(`${transition.entity}|${from}|${transition.to}`);
      }
    }
  }

  // Inversa: una transición que ninguna operación ejecuta no es contrato, es intención.
  for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
    for (const [from, targets] of Object.entries(entity.lifecycle?.transitions ?? {})) {
      for (const to of targets ?? []) {
        if (!executedTransitions.has(`${entityName}|${from}|${to}`)) {
          warn('CHK-DOMAIN-TRANSITION-UNEXECUTED',
            `domain: ${entityName}.lifecycle.transitions.${from}: ninguna operación de use-cases declara ejecutar '${from}' → '${to}'`
          );
        }
      }
    }
  }

  // use-cases: una caché que embebe otro agregado tiene que poder invalidarse cuando
  // cambia ESE agregado, no solo cuando cambia la entidad principal. `invalidatedBy`
  // se validaba solo en la dirección barata —que el nombre del evento exista—, que no
  // ve el fallo caro: una query que proyecta `brand` como objeto anidado y lista
  // únicamente eventos de producto sirve el nombre (o el estado) viejo de la marca
  // hasta que expire el TTL, y ninguna capa del diseño lo delata. Peor aún cuando la
  // entidad embebida no publica ningún evento: ahí la invalidación no es que se haya
  // olvidado, es que es MECÁNICAMENTE IMPOSIBLE, y eso solo se descubre con la suite
  // de integración y la infraestructura levantada.
  //
  // Qué muta una entidad: los eventos que emiten los commands que la devuelven. Es la
  // aproximación que el DSL permite, y basta para separar los dos casos.
  const mutationEvents = new Map();
  for (const op of Object.values(operations)) {
    if (op.kind !== 'command') continue;
    const mutated = op.output?.entity ?? op.input?.entity;
    if (!mutated || !entities.has(mutated)) continue;
    for (const event of op.emits ?? []) {
      if (!mutationEvents.has(mutated)) mutationEvents.set(mutated, new Set());
      mutationEvents.get(mutated).add(event);
    }
  }
  for (const [opName, op] of Object.entries(operations)) {
    // Sin capa messaging y con el diseño en progreso, los nombres de invalidatedBy ya
    // están en pending: no hay nada firme contra lo que contrastar todavía.
    if (!op.cache || (!messaging && wip)) continue;
    const output = op.output;
    if (!output || output === 'void' || !output.entity || !entities.has(output.entity)) continue;
    const where = `use-cases: ${opName}.cache`;
    const invalidatedBy = new Set(op.cache.invalidatedBy ?? []);
    const covers = (events) => [...events].some((event) => invalidatedBy.has(event));
    let ownReported = false;

    for (const relName of output.embed ?? []) {
      const target = domain.entities?.[output.entity]?.relations?.[relName]?.entity;
      if (!target || !entities.has(target)) continue; // relación rota: la reporta checkEmbed
      const mutators = mutationEvents.get(target) ?? new Set();
      if (covers(mutators)) continue;
      if (target === output.entity) ownReported = true;
      errors.push(
        mutators.size === 0
          ? `${where}: la caché proyecta '${target}' anidado (embed: [${relName}]) y ninguna operación publica eventos de '${target}': el objeto embebido no tiene forma de invalidarse antes del TTL — declara el evento en messaging y añádelo a invalidatedBy, o quita el embed`
          : `${where}: la caché proyecta '${target}' anidado (embed: [${relName}]) y invalidatedBy no incluye ninguno de los eventos que lo mutan [${[...mutators].sort().join(', ')}] — el objeto embebido queda rancio hasta el TTL`
      );
    }

    // La entidad cacheada en sí. Aviso y no error: aceptar staleness acotado por el TTL
    // en la entidad principal es una decisión legítima (y a veces el propósito de la
    // caché), mientras que un embed rancio suele sorprender a quien lee el contrato.
    const own = mutationEvents.get(output.entity) ?? new Set();
    const uncovered = [...own].filter((event) => !invalidatedBy.has(event)).sort();
    if (!ownReported && uncovered.length > 0) {
      warnIn(scopeOf(where), 'CHK-USECASES-CACHE-STALE-OWN',
        `${where}: '${output.entity}' cambia con [${uncovered.join(', ')}], que invalidatedBy no lista — ` +
          'si el staleness hasta el TTL es deliberado, ignóralo; si no, la lectura sirve datos viejos'
      );
    }
  }

  // use-cases: consistencia de proyección — si la mayoría de las operaciones que
  // devuelven una entidad resuelven una referencia con `embed`, la que no lo hace
  // suele ser un olvido, no una decisión.
  //
  // Es la única forma MECÁNICA de ver un hueco que hoy solo aparece generando: los
  // escenarios de `validation-scenarios.md` son prosa y nada los cruza con los
  // artefactos, así que "cada elemento del listado trae brand y category como
  // objetos anidados" contra un `output` sin `embed` no se detecta hasta que la
  // suite de integración falla, con toda la infraestructura levantada — el punto
  // más caro posible. La señal no es el escenario: es la asimetría dentro del
  // propio DSL. Aviso y no error: proyectar distinto en un listado que en el
  // detalle es una decisión legítima (payload más liviano), solo que hay que
  // tomarla a propósito.
  const projections = new Map();
  for (const [opName, op] of Object.entries(operations)) {
    const output = op.output;
    if (!output || output === 'void' || !output.entity || !entities.has(output.entity)) continue;
    if (!projections.has(output.entity)) projections.set(output.entity, []);
    projections.get(output.entity).push({
      opName,
      embed: new Set(output.embed ?? []),
      // Un `exclude` deja la relación fuera del payload entero: no hay nada que
      // embeber y no es asimetría.
      exclude: new Set((output.exclude ?? []).map((path) => String(path).split('.')[0]))
    });
  }
  for (const [entityName, payloads] of projections) {
    if (payloads.length < 2) continue;
    const relations = Object.keys(domain.entities?.[entityName]?.relations ?? {});
    for (const relName of relations) {
      const embedders = payloads.filter((payload) => payload.embed.has(relName));
      if (embedders.length === 0) continue;
      const plain = payloads.filter((payload) => !payload.embed.has(relName) && !payload.exclude.has(relName));
      if (plain.length === 0) continue;
      warnIn(`use-cases.${entityName}.embed.${relName}`, 'CHK-USECASES-EMBED-ASYMMETRY',
        `use-cases: ${plain.map((payload) => payload.opName).join(', ')}: ` +
          `devuelve${plain.length > 1 ? 'n' : ''} '${entityName}' con '${relName}Id' plano, ` +
          `mientras ${embedders.map((payload) => payload.opName).join(', ')} ` +
          `lo${embedders.length > 1 ? 's' : ''} resuelve${embedders.length > 1 ? 'n' : ''} con embed: [${relName}] — ` +
          'si es deliberado, ignóralo; si no, el consumidor recibe un id que le obliga a una segunda llamada'
      );
    }
  }

  // use-cases: un campo que el diseño recorta en una proyección de una entidad y deja viajar
  // en otra que la EMBEBE. Un `exclude` dice «esto no es para el cliente»; si el mismo campo
  // llega por la puerta de al lado (el agregado anidado en otra respuesta), el recorte no
  // protege nada y el contrato depende de por dónde se pida. Lo vio la serie de control de la
  // 2.26: `updateProduct` dejaba viajar `category.recordWithdrawalAwaitingSince`, que
  // `addProductImage` recorta. Decisión y no errata: dos proyecciones con recortes distintos
  // pueden ser deliberadas (una ficha más rica que otra), pero hay que tomarla.
  const fieldViews = new Map(); // entidad → [{ opName, embeddedAs, excluded }]
  const addView = (entityName, view) => {
    if (!fieldViews.has(entityName)) fieldViews.set(entityName, []);
    fieldViews.get(entityName).push(view);
  };
  for (const [opName, op] of Object.entries(operations)) {
    const output = op.output;
    if (!output || output === 'void' || !output.entity || !entities.has(output.entity)) continue;
    const excludes = (output.exclude ?? []).map(String);
    addView(output.entity, { opName, embeddedAs: null, excluded: new Set(excludes.filter((path) => !path.includes('.'))) });
    for (const relName of output.embed ?? []) {
      const target = domain.entities?.[output.entity]?.relations?.[relName]?.entity;
      if (!target || !entities.has(target)) continue;
      const nested = excludes.filter((path) => path.startsWith(`${relName}.`)).map((path) => path.slice(relName.length + 1));
      addView(target, { opName, embeddedAs: relName, excluded: new Set(nested) });
    }
  }
  for (const [entityName, views] of fieldViews) {
    const direct = views.filter((view) => view.embeddedAs === null);
    for (const [fieldName, field] of Object.entries(domain.entities?.[entityName]?.fields ?? {})) {
      // Un campo `sensitive` ya sale de toda proyección, también anidada: no hay fuga posible.
      if (field?.sensitive) continue;
      const cutting = views.filter((view) => view.excluded.has(fieldName));
      if (cutting.length === 0) continue;
      // Si alguna proyección DIRECTA lo deja viajar, la entidad ya lo expone: recortarlo en
      // otra es aligerar, no esconder.
      if (direct.some((view) => !view.excluded.has(fieldName))) continue;
      const leaking = views.filter((view) => view.embeddedAs !== null && !view.excluded.has(fieldName));
      if (leaking.length === 0) continue;
      const path = (view) => (view.embeddedAs ? `${view.embeddedAs}.${fieldName}` : fieldName);
      warnIn(`use-cases.${entityName}.exclude.${fieldName}`, 'CHK-USECASES-EXCLUDE-EMBED-LEAK',
        `use-cases: '${entityName}.${fieldName}' se recorta en ${cutting.map((view) => `${view.opName} (${path(view)})`).join(', ')} ` +
          `y viaja anidado en ${leaking.map((view) => `${view.opName} (embed: [${view.embeddedAs}])`).join(', ')} — ` +
          `si no es para el cliente, añade '${leaking[0].embeddedAs}.${fieldName}' al exclude de ${leaking.length > 1 ? 'esas operaciones' : 'esa operación'}; ` +
          'si en esa respuesta sí lo es, acéptalo en decisions.yaml'
      );
    }
  }

  // `resolvedBy` (Entidad.campo lista) en cualquiera de las dos puertas por las que llega una
  // identidad: la credencial por HTTP (callerIdentity) y el emisor por el broker
  // (subscriptions.<E>.identity, DSL 2.17). Mismas tres preguntas en los dos lados, o una puerta
  // aceptaría lo que la otra rechaza.
  const checkResolvedBy = (resolvedBy, where) => {
    if (!resolvedBy) return;
    const [entityName, fieldName] = String(resolvedBy).split('.');
    const entity = domain.entities?.[entityName];
    const field = entity?.fields?.[fieldName];
    if (!entity) {
      errors.push(`${where}: la entidad '${entityName}' no existe en domain — la identidad se resolvería contra un recurso que el servicio no modela`);
    } else if (!field) {
      errors.push(`${where}: '${entityName}' no declara el campo '${fieldName}' — la credencial se compararía contra algo que no existe`);
    } else if (field.list !== true) {
      errors.push(
        `${where}: '${resolvedBy}' no es una lista — resolvedBy declara que un recurso tiene VARIAS credenciales; sobre un campo escalar es la correspondencia 1:1, que es la de por defecto y no hace falta declarar`
      );
    }
  };

  // ¿Hay un GET que lea la entidad por id? Es la ruta a la que puede apuntar un Location:
  // salida de esa entidad sin lista, y un único parámetro de ruta que sea su id. Misma
  // regla que `readingPath` del generador (keel-spring/src/scaffold/controllers.js).
  const lowerFirst = (name) => `${name[0].toLowerCase()}${name.slice(1)}`;
  const readsEntity = (output, entity) =>
    Boolean(output) && typeof output === 'object' && output.entity === entity && !output.list && !output.paginated;
  // Con `api.auto`, un `get<X>` sin endpoint explícito se expone por convención en GET …/{id}.
  const autoReads = (entity) =>
    api?.auto === true &&
    Object.entries(operations).some(
      ([name, op]) => !api.endpoints?.[name] && /^get[A-Z]/.test(name) && !op.schedule && readsEntity(op.output, entity)
    );
  const readsById = (entity) =>
    autoReads(entity) ||
    Object.entries(api?.endpoints ?? {}).some(([name, candidate]) => {
      const output = operations[name]?.output;
      if (candidate.method !== 'GET' || !output || typeof output !== 'object') return false;
      if (output.entity !== entity || output.list || output.paginated) return false;
      const variables = [...(candidate.path ?? '').matchAll(/{([A-Za-z][A-Za-z0-9]*)}/g)].map((m) => m[1]);
      return variables.length === 1 && (variables[0] === 'id' || variables[0] === `${lowerFirst(entity)}Id`);
    });

  // api: endpoints → operaciones, variables de ruta ↔ input, y coherencia con la operación
  for (const [opName, endpoint] of Object.entries(api?.endpoints ?? {})) {
    const where = `api: endpoints.${opName}`;
    if (!operationNames.has(opName)) {
      errors.push(`${where}: la operación no existe en use-cases`);
      continue;
    }
    const op = operations[opName];
    // internal: true declara que la operación no tiene superficie externa. Exponerla por
    // HTTP contradice esa declaración; el warning de operación huérfana cubre el caso opuesto.
    if (op.internal === true) {
      errors.push(
        `${where}: la operación está declarada internal: true — una operación interna no se expone por HTTP`
      );
    }
    // Cada {variable} de la ruta se convierte en un parámetro de ruta que el generador
    // tiene que bindear a un campo del input. La comprobación espejo existe desde 2.1
    // para http-clients (path ↔ request.pathParams); esta es la del lado servidor.
    for (const variable of [...(endpoint.path ?? '').matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((m) => m[1])) {
      if (!inputAcceptsName(op, variable)) {
        errors.push(
          `${where}.path: la variable '{${variable}}' no está en el input de la operación — el generador no tiene a qué bindear el parámetro de ruta`
        );
      }
    }
    // Aviso, no error: una búsqueda con criterios extensos por POST es legítima.
    if (op.kind === 'query' && endpoint.method !== undefined && endpoint.method !== 'GET') {
      warnIn(`${scopeOf(where)}.method`, 'CHK-API-QUERY-NOT-GET',
        `${where}.method: la operación es kind: query y se expone con ${endpoint.method} — una lectura se expone con GET salvo que la entrada no quepa en la URL`
      );
    }
    if (op.kind === 'command' && endpoint.method === 'GET') {
      warn('CHK-API-COMMAND-GET',
        `${where}.method: la operación es kind: command y se expone con GET — una escritura no debe viajar en un método idempotente y cacheable`
      );
    }
    // El status y el cuerpo son las dos mitades de la misma respuesta, y viven en capas
    // distintas: nada las cruzaba, así que un 204 con output entity llegaba intacto al
    // controller generado (build combina ambos tal cual vienen del diseño) y producía una
    // respuesta que ningún cliente HTTP puede consumir.
    // Un lote (DSL 2.30) lleva output: void y responde con cuerpo igualmente: el resultado por elemento de
    // wire-contract.md § Lotes. Y uno per-item responde siempre 207, así que no tiene status que elegir.
    const voidOutput = op.output === 'void' && !op.batch;
    const perItemBatch = op.batch?.atomicity === 'per-item';
    if (STATUSES_WITHOUT_BODY.has(endpoint.successStatus) && !voidOutput) {
      errors.push(
        `${where}.successStatus: ${endpoint.successStatus} es un status sin cuerpo y la operación declara output — sube el status a uno que admita cuerpo (200) o pon output: "void" en use-cases`
      );
    }
    if (endpoint.successStatus !== undefined && !STATUSES_WITHOUT_BODY.has(endpoint.successStatus) && voidOutput) {
      warn('CHK-API-BODY-STATUS-ON-VOID',
        `${where}.successStatus: ${endpoint.successStatus} admite cuerpo y la operación declara output: "void" — la respuesta irá vacía; 204 describe mejor ese contrato`
      );
    }
    // El hermano del de abajo, que faltaba. Un POST sin `successStatus` deja que el
    // generador elija: 201 si el nombre empieza por `create`, 200 en cualquier otro caso.
    // Eso es CONTRATO PÚBLICO —lo que ve un integrador y lo que afirma un escenario—
    // decidido por una heurística sobre el nombre de la operación, y el diseño se escribe
    // igual lo haya decidido alguien o no. De once fixtures, seis caían aquí.
    if (endpoint.successStatus === undefined && endpoint.method === 'POST' && !perItemBatch) {
      warnIn(
        scopeOf(where),
        'CHK-API-POST-NO-STATUS',
        `${where}: POST sin 'successStatus' — el generador tendrá que elegir uno (201 al crear, 200 si no), y eso es contrato público: lo ve el integrador y lo afirma el escenario. Declara el que quieres`
      );
    }
    // Un 201 promete un recurso con dirección: la cabecera `Location`. El generador la
    // construye con la ruta de la operación que LEE esa entidad por id; sin ella no la
    // emite, porque "ruta de la petición + id" apuntaba a rutas que nadie sirve (hallazgo 3
    // de R9: un PUT /templates/{key}/{locale} que se lee en GET /templates/{templateId}, un
    // alta de aplicación sin ninguna lectura). Es pregunta, no incoherencia: dejar el alta
    // sin dirección es legítimo si nadie la va a leer, pero tiene que decirlo alguien.
    const created = op.output && typeof op.output === 'object' ? op.output : null;
    if (endpoint.successStatus === 201 && created?.entity && !created.list && !created.paginated &&
        !readsById(created.entity)) {
      warnIn(scopeOf(where), 'CHK-API-CREATED-NO-READ',
        `${where}: responde 201 con '${created.entity}' y ninguna operación la lee por id (GET con {id} o {${lowerFirst(created.entity)}Id}) — el alta saldrá sin cabecera Location. Añade la lectura si alguien va a seguir ese enlace, o acéptalo`
      );
    }
    // DELETE sin successStatus: el generador asume 204 (no hay dónde declararlo si no).
    if (endpoint.successStatus === undefined && endpoint.method === 'DELETE' && !voidOutput) {
      warnIn(scopeOf(where), 'CHK-API-DELETE-NO-STATUS',
        `${where}: DELETE sin successStatus se genera como 204 (sin cuerpo) y la operación declara output — declara el successStatus que quieres o pon output: "void"`
      );
    }
  }

  // security: reglas → operaciones, roles, permisos y scopes → catálogos
  if (security) {
    const checkAccessRule = (rule, where) => {
      for (const role of rule?.roles ?? []) {
        if (!roles.has(role)) errors.push(`${where}: el rol '${role}' no existe en security: roles`);
      }
      for (const perm of rule?.permissions ?? []) {
        if (!permissions.has(perm)) errors.push(`${where}: el permiso '${perm}' no existe en security: permissions`);
      }
      for (const scope of rule?.scopes ?? []) {
        if (!permissions.has(scope)) errors.push(`${where}: el scope '${scope}' no existe en security: permissions`);
      }
      if (rule?.level === 'service' && rule?.roles) {
        errors.push(`${where}: level 'service' no admite roles (los roles son de usuarios humanos)`);
      }
      if (rule?.level === 'service' && !rule?.scopes) {
        warnIn(scopeOf(where), 'CHK-SEC-SERVICE-NO-SCOPES', `${where}: level 'service' sin scopes — cualquier cliente autenticado podrá invocar la operación`);
      }
    };
    checkAccessRule(security.access?.default, 'security: access.default');
    for (const [opName, rule] of Object.entries(security.access?.rules ?? {})) {
      if (!operationNames.has(opName)) {
        errors.push(`security: access.rules.${opName}: la operación no existe en use-cases`);
      }
      checkAccessRule(rule, `security: access.rules.${opName}`);
    }
    for (const [role, grants] of Object.entries(security.roleGrants ?? {})) {
      if (!roles.has(role)) errors.push(`security: roleGrants.${role}: el rol no existe en security: roles`);
      for (const perm of grants ?? []) {
        if (!permissions.has(perm)) {
          errors.push(`security: roleGrants.${role}: el permiso '${perm}' no existe en security: permissions`);
        }
      }
    }
    for (const [client, def] of Object.entries(security.serviceClients ?? {})) {
      for (const scope of def?.scopes ?? []) {
        if (!permissions.has(scope)) {
          errors.push(`security: serviceClients.${client}: el scope '${scope}' no existe en security: permissions`);
        }
      }
    }
    // Inversa de las tres comprobaciones de arriba, que solo miran que lo citado exista.
    // Un rol o un permiso que nadie usa no rompe nada, y por eso sobrevive: es privilegio
    // declarado que el servicio concede sin que ninguna operación lo pida. En una revisión
    // de seguridad se lee como capacidad real, y en un token emitido por el proveedor de
    // identidad, también.
    const usedRoles = new Set();
    const usedPermissions = new Set();
    const collectUse = (rule) => {
      for (const role of rule?.roles ?? []) usedRoles.add(role);
      for (const perm of rule?.permissions ?? []) usedPermissions.add(perm);
      for (const scope of rule?.scopes ?? []) usedPermissions.add(scope);
    };
    collectUse(security.access?.default);
    for (const rule of Object.values(security.access?.rules ?? {})) collectUse(rule);
    for (const grants of Object.values(security.roleGrants ?? {})) {
      for (const perm of grants ?? []) usedPermissions.add(perm);
    }
    for (const def of Object.values(security.serviceClients ?? {})) {
      for (const scope of def?.scopes ?? []) usedPermissions.add(scope);
    }
    // Los permisos que alguna regla EXIGE. Un rol que concede uno de ellos lo usa el diseño
    // aunque ninguna regla lo nombre: es como se escribe el control por permisos, y el rol es
    // la vía por la que un usuario llega a esa operación. Avisar ahí era un falso positivo,
    // medido en `asset-vault` (2026-09-28): los dos roles de su día a día, marcados sin uso.
    const requiredPermissions = new Set();
    for (const rule of [security.access?.default, ...Object.values(security.access?.rules ?? {})]) {
      for (const perm of rule?.permissions ?? []) requiredPermissions.add(perm);
    }
    for (const role of roles) {
      // Un rol que ninguna regla exige y que solo concede permisos que nadie exige sigue
      // siendo privilegio declarado sin uso: quien lo tenga no gana ninguna operación.
      const grantsRequired = (security.roleGrants?.[role] ?? []).some((perm) => requiredPermissions.has(perm));
      if (!usedRoles.has(role) && !grantsRequired) {
        warn(
          'CHK-SEC-UNUSED-ROLE',
          `security: roles.${role}: ninguna regla de acceso lo exige — es privilegio declarado que nada del diseño pide; quítalo, o di qué operación debería pedirlo`
        );
      }
    }
    for (const permission of permissions) {
      if (!usedPermissions.has(permission)) {
        warn(
          'CHK-SEC-ORPHAN-PERMISSION',
          `security: permissions.${permission}: ningún rol lo concede, ningún serviceClient lo pide y ninguna regla lo exige — es un permiso huérfano`
        );
      }
    }
    // Una escritura abierta a cualquiera es una decisión legítima (un alta pública, un
    // webhook), pero casi nunca es la que se quería: el default del template y el olvido
    // se escriben igual que la decisión. Aviso, para que sea lo segundo.
    for (const [opName, rule] of Object.entries(security.access?.rules ?? {})) {
      const op = operations[opName];
      if (rule?.level === 'public' && op?.kind === 'command') {
        warnIn(
          `security.access.rules.${opName}`,
          'CHK-SEC-PUBLIC-COMMAND',
          `security: access.rules.${opName}: es una escritura con level: public — cualquiera puede ejecutarla sin identidad. Si es a propósito, dilo en la descripción de la operación; si no, es el default que nadie cambió`
        );
      }
    }
    // protocol: none declara que el servicio no autentica a nadie. Una regla que exija
    // identidad (nivel por encima de public, roles, permisos o scopes) no tiene entonces
    // de dónde sacar el sujeto contra el que decidir: el diseño se contradice.
    if (security.authentication?.protocol === 'none') {
      const demandsIdentity = (rule) =>
        Boolean(rule) &&
        ((rule.level !== undefined && rule.level !== 'public') ||
          rule.roles !== undefined ||
          rule.permissions !== undefined ||
          rule.scopes !== undefined);
      const offending = [
        ...(demandsIdentity(security.access?.default) ? ['access.default'] : []),
        ...Object.entries(security.access?.rules ?? {})
          .filter(([, rule]) => demandsIdentity(rule))
          .map(([opName]) => `access.rules.${opName}`)
      ];
      if (offending.length > 0) {
        errors.push(
          `security: authentication.protocol: 'none' pero ${offending.join(', ')} exige identidad (level distinto de public, roles, permissions o scopes) — sin autenticación no hay sujeto contra el que decidir`
        );
      }
    }
    // level: optional (2.27) es «con identidad si la hay»: sin token la operación se ejecuta como pública, así que no hay
    // a quién exigirle un rol, un permiso o un scope. Pedirlos convierte la regla en required con otro nombre.
    for (const [where, rule] of [['access.default', security.access?.default], ...Object.entries(security.access?.rules ?? {}).map(([opName, rule]) => [`access.rules.${opName}`, rule])]) {
      if (rule?.level !== 'optional') continue;
      const named = ['roles', 'permissions', 'scopes'].filter((key) => rule[key] !== undefined);
      if (named.length > 0) {
        error('CHK-SECURITY-OPTIONAL-RULE',
          `security: ${where}: level: optional con ${named.join(', ')} — sin token la operación se ejecuta como pública y no hay a quién ` +
            'exigírselos. Si los exige, es required; si es para todos, quítalos'
        );
      }
    }
    const optionalCaller = security.authentication?.callerIdentity?.field;
    if (optionalCaller) {
      for (const entry of optionalAuthRules(layers)) {
        const names = entry.default ? Object.keys(operations).filter((opName) => !security.access?.rules?.[opName]) : [entry.operation];
        for (const opName of names) {
          const field = operations[opName]?.input?.fields?.[optionalCaller];
          if (field?.required === true) {
            error('CHK-USECASES-OPTIONAL-CALLER-REQUIRED',
              `use-cases: operations.${opName}.input.${optionalCaller} es required, y la operación es level: optional — sin token no hay ` +
                'identidad que estampar, así que la petición anónima se rechazaría por un campo que el llamante no puede mandar. Decláralo opcional'
            );
          }
        }
      }
    }
    // cors: política del canal HTTP entrante, sin sentido sin capa api. Y con el
    // token en cookie, el navegador no la enviaría cross-origin sin credenciales.
    if (security.cors) {
      if (!api) {
        errors.push('security: cors declarado sin capa api — no hay endpoints HTTP a los que aplicar la política');
      }
      if (security.authentication?.tokenLocation === 'cookie' && security.cors.allowCredentials !== true) {
        errors.push(
          'security: cors.allowCredentials debe ser true con tokenLocation cookie — el navegador no enviaría la cookie cross-origin'
        );
      }
    }
  }

  // auto: true solo deriva rutas por convención para operaciones con nombre CRUD
  const autoCoversOp = (name) => api?.auto === true && /^(create|get|list|update|delete)[A-Z]/.test(name);
  const apiEndpoints = new Set(Object.keys(api?.endpoints ?? {}));

  // M2M: coherencia entre la audiencia de los endpoints y las reglas de acceso
  if (api && security) {
    const defaultAudience = api.defaultAudience ?? 'users';
    const audienceOf = (opName) => api.endpoints?.[opName]?.audience ?? defaultAudience;
    const exposedOps = new Set(
      [...Object.keys(api.endpoints ?? {}), ...Object.keys(operations).filter(autoCoversOp)].filter((op) =>
        operationNames.has(op)
      )
    );
    const serviceAuth = security.authentication?.serviceAuth;
    const serviceClients = security.serviceClients ?? {};

    let hasMachineEndpoint = false;
    for (const opName of exposedOps) {
      const aud = audienceOf(opName);
      if (aud !== 'users') hasMachineEndpoint = true;
      const namedRule = security.access?.rules?.[opName];
      const rule = namedRule ?? security.access?.default;
      if (!rule) continue;
      const where = namedRule
        ? `security: access.rules.${opName}`
        : `security: access.default (operación ${opName})`;
      if (rule.level === 'service' && aud === 'users') {
        errors.push(
          `${where}: level 'service' pero el endpoint de la operación es audience 'users' — decláralo audience: services (o both con required + scopes)`
        );
      }
      if (rule.level === 'service' && aud === 'both') {
        errors.push(
          `${where}: level 'service' en un endpoint audience 'both' excluiría a los usuarios — usa level required con scopes y roles/permissions`
        );
      }
      if (aud === 'services' && (rule.level === 'required' || rule.level === 'admin')) {
        errors.push(
          `api: endpoints.${opName}: audience 'services' pero su regla de acceso (${namedRule ? `access.rules.${opName}` : 'access.default'}) es level '${rule.level}' (audiencia humana) — usa level service`
        );
      }
      if (aud === 'services' && rule.level === 'public') {
        warnIn(`api.endpoints.${opName}`, 'CHK-SEC-SERVICES-PUBLIC',
          `api: endpoints.${opName}: audience 'services' con level 'public' — ¿de verdad no requiere credencial de máquina?`
        );
      }
      if (rule.scopes && rule.level !== 'service' && aud !== 'both') {
        errors.push(
          `${where}: declara scopes pero ni es level 'service' ni su endpoint es audience 'both'`
        );
      }
    }

    if (hasMachineEndpoint && !serviceAuth) {
      errors.push(
        `api: hay endpoints con audience 'services' o 'both' pero security: authentication no declara serviceAuth`
      );
    }
    if (Object.keys(serviceClients).length > 0 && !serviceAuth) {
      errors.push('security: serviceClients declarado sin authentication.serviceAuth');
    }
    if (Object.keys(serviceClients).length > 0 && !hasMachineEndpoint) {
      warn('CHK-SEC-CLIENTS-NO-MACHINE-ENDPOINT',
        `security: serviceClients declarado pero ningún endpoint es audience 'services' ni 'both'`
      );
    }

    // mínimo privilegio: scopes concedidos vs scopes exigidos
    if (Object.keys(serviceClients).length > 0) {
      const requiredScopes = new Set();
      const effectiveRules = [
        security.access?.default,
        ...Object.values(security.access?.rules ?? {}),
      ];
      for (const rule of effectiveRules) {
        for (const scope of rule?.scopes ?? []) requiredScopes.add(scope);
      }
      const grantedScopes = new Set();
      for (const [client, def] of Object.entries(serviceClients)) {
        for (const scope of def?.scopes ?? []) {
          grantedScopes.add(scope);
          if (!requiredScopes.has(scope)) {
            warn('CHK-SEC-CLIENT-SCOPE-UNUSED',
              `security: serviceClients.${client}: el scope '${scope}' no lo exige ninguna regla de acceso`
            );
          }
        }
      }
      for (const scope of requiredScopes) {
        if (!grantedScopes.has(scope)) {
          warn('CHK-SEC-SCOPE-UNGRANTED',
            `security: el scope '${scope}' exigido por las reglas de acceso no está concedido a ningún serviceClient — ningún cliente podría invocar esas operaciones`
          );
        }
      }
    }

    // Alcance por recurso: el bloque que hace producible ese 403.
    // La identidad del llamante por HTTP: el hermano de `subscriptions.identity`, que cubre la
    // otra puerta. Lo que se comprueba aquí es que el campo exista, que haya de dónde sacar la
    // identidad, y —lo que más rinde— que las dos puertas dejen el dato en el MISMO sitio.
    const callerIdentity = security.authentication?.callerIdentity;
    if (callerIdentity) {
      // El campo tiene que existir en ALGUNA operación, no en todas las de `level: service`. No
      // toda operación de máquina actúa en nombre de un recurso: un relay que reporta un rebote
      // llama con su propia credencial y no representa a ningún inquilino. Exigirlo en todas era
      // pedir la forma incorrecta — y el camino de menor resistencia para callar ese error habría
      // sido añadir un campo que nadie usa.
      const landsSomewhere = Object.values(operations).some((op) => {
        const inputFields = op.input && typeof op.input === 'object' ? (op.input.fields ?? {}) : {};
        return Object.hasOwn(inputFields, callerIdentity.field);
      });
      if (!landsSomewhere) {
        errors.push(
          `security: authentication.callerIdentity.field: '${callerIdentity.field}' no es un campo del input de ninguna operación — la identidad resuelta no tiene dónde aterrizar`
        );
      }
      if (callerIdentity.from?.source === 'serviceClient' && Object.keys(security.serviceClients ?? {}).length === 0) {
        errors.push(
          `security: authentication.callerIdentity.from: 'serviceClient' pero el diseño no declara ningún serviceClient — no hay credencial de la que sacar la identidad`
        );
      }
      // La resolución 1:N, cuando se declara. `resolvedBy` existe porque la relación «varias
      // credenciales, un recurso» solo vivía en la prosa de una `description`, que no es
      // estructura: el generador emitía la búsqueda por la clave natural y toda credencial que no
      // coincidiera con ella acababa en un 403 en el camino feliz.
      //
      // Se comprueban las dos mitades. Que la entidad y el campo EXISTAN —igual que `scoping.over`
      // un poco más abajo—, y que el campo sea una LISTA: sobre un escalar esto es la forma 1:1
      // escrita de otra manera, y aceptarlo haría que el generador emitiera una búsqueda por
      // colección sobre algo que no lo es.
      checkResolvedBy(callerIdentity.from?.resolvedBy, 'security: authentication.callerIdentity.from.resolvedBy');

      // Dos puertas, dos campos: el servicio tendría dos verdades sobre quién pide el trabajo, y
      // la operación decidiría con una u otra según por dónde entrara. Es el hueco que hace que
      // alguien acabe reconciliando dos campos a mano.
      for (const [subName, sub] of Object.entries(messaging?.subscriptions ?? {})) {
        const subField = sub?.identity?.field;
        if (subField && subField !== callerIdentity.field) {
          errors.push(
            `security: authentication.callerIdentity.field es '${callerIdentity.field}' y messaging.subscriptions.${subName}.identity.field es '${subField}': la misma identidad aterriza en dos campos distintos según la puerta por la que entre, así que la operación decidiría con uno u otro sin saberlo`
          );
        }
      }
    }

    const scoping = security.authentication?.scoping;
    if (scoping) {
      const [entityName, fieldName] = String(scoping.over).split('.');
      const entity = domain.entities?.[entityName];
      if (!entity) {
        errors.push(
          `security: authentication.scoping.over: la entidad '${entityName}' no existe en domain — el alcance acota un recurso que el servicio no modela`
        );
      } else if (!Object.hasOwn(entity.fields ?? {}, fieldName)) {
        errors.push(
          `security: authentication.scoping.over: '${entityName}' no declara el campo '${fieldName}' — el claim tendría que compararse contra algo que no existe`
        );
      }
      for (const role of scoping.exemptRoles ?? []) {
        if (!Object.hasOwn(security.roles ?? {}, role)) {
          errors.push(`security: authentication.scoping.exemptRoles: el rol '${role}' no está en el catálogo de roles`);
        }
      }
      for (const client of scoping.exemptClients ?? []) {
        if (!Object.hasOwn(security.serviceClients ?? {}, client)) {
          error('CHK-SECURITY-SCOPING-EXEMPT-CLIENT-UNKNOWN',
            `security: authentication.scoping.exemptClients: '${client}' no está en serviceClients — la exención es la parte peligrosa del alcance y tiene que nombrar un cliente que el servicio reconoce`
          );
        }
      }
      // El error del alcance tiene que ser un `code` que alguna operación declare: es ahí donde
      // viven su status y su `when`. Declarar el alcance y no el error deja el 403 prometido y
      // sin contrato — exactamente el hueco que este bloque existe para cerrar.
      const declaresScopingError = Object.values(operations).some((op) =>
        (op.errors ?? []).some((error) => error.code === scoping.error)
      );
      if (!declaresScopingError) {
        errors.push(
          `security: authentication.scoping.error: '${scoping.error}' no lo declara ninguna operación — declara el error (con su status 403 y su descripción) en las operaciones que se acotan`
        );
      }
    }

    // Autorización por propietario (2.23). `scoping` acota por un claim del token; esto acota por
    // un campo DEL RECURSO comparado con la identidad del llamante, que es lo que «solo el autor
    // edita su artículo» necesita y no se podía decir: el inc. 1 de keel-recover lo dejó como
    // frontera (F-OWNERSHIP) y OBL-RESOURCE-SCOPE, que no se acepta, bloqueaba la generación.
    // Todo lo que se comprueba aquí es lo que el generador necesita para escribir la nota del
    // handler sin adivinar: la entidad, el camino hasta el dueño, quién llama y con qué se rechaza.
    const ownershipErrors = new Map(); // operación → codes de propiedad que declara
    const callerField = security.authentication?.callerIdentity?.field;
    for (const [entityName, rule] of Object.entries(security.ownership ?? {})) {
      const where = `security: ownership.${entityName}`;
      const entity = domain.entities?.[entityName];
      if (!entity) {
        error('CHK-SECURITY-OWNERSHIP-ENTITY', `${where}: la entidad '${entityName}' no existe en domain — no hay recurso del que ser dueño`);
      } else {
        // El camino: relaciones a-uno hasta una entidad, y un campo suyo al final. Una relación a-muchos
        // no tiene UN dueño, y una relación al final no es un valor que comparar con la identidad.
        let current = entityName;
        const segments = String(rule.owner).split('.');
        for (const [index, segment] of segments.entries()) {
          const node = domain.entities?.[current];
          const last = index === segments.length - 1;
          const relation = node?.relations?.[segment];
          if (!last && relation && ['many-to-one', 'one-to-one'].includes(relation.cardinality) && domain.entities?.[relation.entity]) {
            current = relation.entity;
            continue;
          }
          if (last && Object.hasOwn(node?.fields ?? {}, segment)) break;
          error('CHK-SECURITY-OWNERSHIP-OWNER-PATH',
            `${where}.owner: '${rule.owner}' no llega a un campo — '${segment}' ${last ? `no es un campo de '${current}'` : `no es una relación a-uno de '${current}'`}; el dueño es un campo que guarda la identidad del llamante, al que se llega por relaciones many-to-one o one-to-one`
          );
          break;
        }
      }
      if (!callerField) {
        error('CHK-SECURITY-OWNERSHIP-NO-CALLER',
          `${where}: no hay authentication.callerIdentity — el dueño se compara con la identidad resuelta del llamante, y sin ella la comparación sería contra lo que mande el cliente`
        );
      }
      for (const opName of rule.operations ?? []) {
        const op = operations[opName];
        if (!op) {
          error('CHK-SECURITY-OWNERSHIP-OPERATION', `${where}.operations: '${opName}' no es una operación de use-cases`);
          continue;
        }
        // Desde la 2.27 una lectura se acota en el adaptador (`reads`): en `operations` solo quedaría la nota del handler,
        // que ni filtra un listado ni impide un findById que se la salte.
        if (op.kind === 'query') {
          error('CHK-SECURITY-OWNERSHIP-QUERY-IN-OPERATIONS',
            `${where}.operations: '${opName}' es una query — una lectura va en ownership.${entityName}.reads, donde el adaptador generado la acota por construcción (con su readMiss); operations es para las escrituras`
          );
          continue;
        }
        const inputFields = op.input && typeof op.input === 'object' ? (op.input.fields ?? {}) : {};
        if (callerField && !Object.hasOwn(inputFields, callerField)) {
          error('CHK-SECURITY-OWNERSHIP-CALLER-NOT-RECEIVED',
            `${where}.operations: '${opName}' no recibe '${callerField}' en su input — el handler no sabría quién llama para compararlo con el dueño`
          );
        }
        const declared = (op.errors ?? []).find((e) => e.code === rule.error);
        if (!declared || declared.http !== 403) {
          error('CHK-SECURITY-OWNERSHIP-ERROR-UNDECLARED',
            `${where}.error: '${opName}' ${declared ? `declara '${rule.error}' con http ${declared.http}, no 403` : `no declara '${rule.error}' en sus errors`} — ahí viven su status y su when, que son contrato público`
          );
        } else {
          if (!ownershipErrors.has(opName)) ownershipErrors.set(opName, new Set());
          ownershipErrors.get(opName).add(rule.error);
        }
      }
      for (const role of rule.exemptRoles ?? []) {
        if (!Object.hasOwn(security.roles ?? {}, role)) {
          error('CHK-SECURITY-OWNERSHIP-EXEMPT-ROLE-UNKNOWN',
            `${where}.exemptRoles: el rol '${role}' no está en el catálogo de roles — la exención es la parte peligrosa y tiene que nombrar un rol que exista`
          );
        }
      }
    }

    // La lectura acotada (2.27, `reads` y `readMiss`): el predicado va en el adaptador generado, así que se rechaza aquí
    // exactamente lo que ningún generador sabría emitir. La derivación es la de los generadores (gen/read-scope.js).
    const readPlan = readScopesOfLayers(layers);
    for (const problem of readPlan.problems) {
      const where = `security: ${problem.where.replace(/^security\./, '')}.reads '${problem.operation}'`;
      if (problem.kind === 'operation') {
        error('CHK-SECURITY-READS-OPERATION',
          `${where}: no es una query expuesta por HTTP que devuelva ${problem.where.startsWith('security.ownership.') ? `'${problem.where.split('.').pop()}'` : 'una entidad'} (única, lista o página) — ` +
            'el alcance de una lectura se aplica en el adaptador que carga esas filas, y sin ellas no hay qué acotar'
        );
      } else if (problem.kind === 'level') {
        error('CHK-SECURITY-READS-LEVEL',
          `${where}: su regla de acceso es level: ${problem.detail} — una lectura acotada necesita a quién acotar (required o admin); ` +
            'con public u optional, sin token no hay identidad ni claim, y con service el llamante es una máquina'
        );
      } else if (problem.kind === 'path') {
        error('CHK-SECURITY-SCOPING-READ-PATH',
          `${where}: ${problem.detail === 0 ? 'no hay ningún camino' : `hay ${problem.detail} caminos`} de relaciones many-to-one o one-to-one ` +
            `desde lo que devuelve hasta '${security.authentication.scoping.over}' — el filtro del adaptador necesita UNO, el que lleva al recurso acotado`
        );
      } else {
        const rule = problem.where === 'security.authentication.scoping' ? security.authentication.scoping : security.ownership?.[problem.where.split('.').pop()];
        error('CHK-SECURITY-READS-MISS-ERROR',
          `${where}: carga una fila por id con readMiss: ${problem.detail}, y no declara ` +
            (problem.detail === 'forbidden' ? `'${rule?.error}' con http 403` : 'un error con http 404') +
            ' en sus errors — lo que recibe quien pide una fila ajena es contrato público, y vive ahí'
        );
      }
    }
    // Una lectura acotada con readMiss: forbidden produce su 403: lo cubre la regla, como las operaciones de ownership.
    for (const read of readPlan.reads) {
      if (read.kind !== 'ownership' || read.readMiss !== 'forbidden') continue;
      if (!ownershipErrors.has(read.operation)) ownershipErrors.set(read.operation, new Set());
      ownershipErrors.get(read.operation).add(read.error);
    }
    // La pregunta sin contestar: una lectura que alcanza la entidad acotada en un bloque que no dice si sus lecturas se
    // acotan. Sin default seguro —el de no decidir es servir las filas de todos—, pero legítimo de aceptar por operación
    // (un listado que de verdad es de todos). `reads: []` lo cierra para el bloque entero.
    for (const candidate of readPlan.undecided) {
      obligation(
        'OBL-READ-SCOPE-UNDECIDED',
        candidate.scope,
        `security: ${candidate.operation} lee '${candidate.entity}', que ${candidate.where.replace(/^security\./, '')} acota, y ese bloque no ` +
          'declara reads — si su alcance es una rule en prosa, el adaptador sirve a cualquier titular del rol las filas de todos y ' +
          'nada lo hace fallar. Lista la lectura en reads (con readMiss), declara reads: [] si ninguna se acota por construcción, o ' +
          'acéptalo en decisions.yaml con su motivo — ver docs/dsl/security.md § Lecturas acotadas'
      );
    }

    // Un 403 que nada de lo declarado puede producir.
    //
    // Roles, permissions y scopes son GLOBALES: quien tiene el rol lo tiene para todo, así
    // que una vez pasada la regla de acceso no queda nada declarado que distinga a un
    // solicitante permitido de uno prohibido. Un error 403 declarado sobre esa operación
    // describe entonces una discriminación —típicamente por recurso o por inquilino— que
    // el diseño no dice cómo se evalúa: no hay claim, ni tabla de asignación, ni campo.
    //
    // Se descubre tarde y caro: el escenario que lo ejercita no es implementable, y el
    // generador emite el catálogo del error igual, así que queda un código público que
    // ningún camino produce. Aviso y no error porque la decisión es del diseño: puede
    // acotarse por algo que todavía no se ha declarado.
    const globallyScoped = new Set();
    for (const [opName, op] of Object.entries(operations)) {
      if (!exposedOps.has(opName)) continue;
      // El error del alcance por recurso SÍ es producible: `authentication.scoping` declara de
      // dónde sale la acotación, el generador la aprovisiona y su escenario es implementable.
      // Es la respuesta que este aviso llevaba pidiendo sin que el DSL tuviera dónde darla.
      // Y el de propiedad (2.23), declarado en `ownership` para ESTA operación: también lo produce algo.
      const forbidden = (op.errors ?? []).filter(
        (error) =>
          error.http === 403 && !(scoping && error.code === scoping.error) && !ownershipErrors.get(opName)?.has(error.code)
      );
      if (forbidden.length === 0) continue;
      const rule = security.access?.rules?.[opName] ?? security.access?.default;
      // `public` no discrimina nada y ya tiene su propio aviso en otra regla. Y `service`
      // queda FUERA: ahí quien llama es el cliente máquina, y su identidad es por cliente,
      // no global — acotar por "los recursos de quien llama" es perfectamente producible
      // sin declarar ningún claim extra. El hueco es el de los roles humanos.
      if (!rule || rule.level === 'public' || rule.level === 'optional' || rule.level === 'service') continue;
      for (const error of forbidden) globallyScoped.add(`${error.code}\u0000${opName}`);
    }
    if (globallyScoped.size > 0) {
      // Uno por código, no uno por operación: son cinco síntomas de una decisión que falta.
      const byCode = new Map();
      for (const entry of globallyScoped) {
        const [code, opName] = entry.split('\u0000');
        if (!byCode.has(code)) byCode.set(code, []);
        byCode.get(code).push(opName);
      }
      for (const [code, ops] of byCode) {
        const listed = ops.length > 3 ? `${ops.slice(0, 3).join(', ')} y ${ops.length - 3} más` : ops.join(', ');
        // Obligación y no aviso desde que existe `authentication.scoping` (DSL 2.11): mientras
        // el DSL no tuvo dónde declarar la acotación, esto solo se podía aceptar a sabiendas, y
        // un aviso que solo se puede ignorar deja de ser un aviso.
        obligation(
          'OBL-RESOURCE-SCOPE',
          'security',
          `el error '${code}' (403) que declara ${ops.length === 1 ? 'la operación' : 'las operaciones'} ` +
            `${listed} no lo puede producir nada de lo declarado — roles, permissions y scopes son globales, ` +
            `así que quien pasa la regla de acceso pasa para todos los recursos. Si el permiso se acota por recurso o ` +
            `por inquilino, declara con qué se acota (el claim del token en authentication.scoping, el campo del dueño ` +
            `en ownership); si no se ` +
            `acota, ese 403 sobra y su escenario no será implementable`
        );
      }
    }
  }

  // La identidad del llamante, con clientes máquina. El mecanismo existe entero
  // (`authentication.callerIdentity`: build marca el campo con @JsonIgnore —ni bindeable ni
  // visible en el OpenAPI— y lo estampa el controller desde la credencial), y hasta esta regla
  // NINGÚN diseño lo había declarado: nueve con `serviceAuth`, cero con `callerIdentity`. Un
  // mecanismo que nadie usa porque nadie lo pide.
  //
  // Y no decidirlo no es neutro. El campo que atribuye el trabajo a un sistema —el que dice de
  // quién es la plantilla, el envío, el documento— se queda en el CUERPO de la petición, así que
  // cualquier cliente autenticado puede escribir la clave de otro y operar sobre sus datos. Se
  // detectó a mano en la corrida `mail-guard`, leyendo el controller generado; no lo cazaba nada.
  //
  // El disparador es deliberadamente simple: hay clientes máquina y hay entrada. Afinarlo
  // —adivinar QUÉ campo es el que atribuye— exigiría leer prosa, y una regla que adivina se
  // equivoca en los dos sentidos. La pregunta se contesta una vez por diseño, en una línea.
  if (security?.authentication?.serviceAuth && !security?.authentication?.callerIdentity) {
    const conEntrada = Object.entries(operations).filter(
      ([, op]) => Object.keys(op?.input?.fields ?? {}).length > 0
    );
    if (conEntrada.length > 0) {
      const nombres = conEntrada.map(([name]) => name);
      const listado = nombres.length > 3 ? `${nombres.slice(0, 3).join(', ')} y ${nombres.length - 3} más` : nombres.join(', ');
      obligation(
        'OBL-CALLER-IDENTITY',
        'security',
        `el diseño declara clientes máquina ('serviceAuth') y ${nombres.length === 1 ? 'la operación' : 'las operaciones'} ` +
          `${listado} reciben campos de entrada, pero no se declara 'authentication.callerIdentity': no está dicho si la ` +
          `identidad de QUIÉN llama entra en el trabajo. No decidirlo no es neutro — el campo que atribuye el trabajo a un ` +
          `sistema se queda en el cuerpo de la petición, y entonces un cliente autenticado puede escribir la clave de OTRO y ` +
          `operar sobre sus datos. Si participa, nómbralo: 'callerIdentity' con el campo del input que la recibe y de dónde ` +
          `sale (el propio cliente máquina, o un claim), y build deja de aceptarlo del cuerpo y lo estampa desde la ` +
          `credencial. Si no participa —quién llama no cambia el trabajo—, acéptalo por escrito`
      );
    }
  }

  // messaging: canales, payloads y triggers
  // El nombre de un canal es contrato de integración y tiene que sobrevivir a un cambio
  // de broker: es lo único que un consumidor de otro servicio conoce. Un nombre que
  // nombra la tecnología convierte una migración de infraestructura en un cambio de
  // contrato para todo el que escuche. La lista es corta y literal a propósito: lo que
  // busca son nombres copiados del stack, no una opinión sobre el estilo.
  const TECH_WORDS = ['kafka', 'rabbit', 'rabbitmq', 'sqs', 'sns', 'topic', 'queue', 'exchange', 'stream', 'pubsub'];
  const checkChannelName = (channel, where) => {
    const words = String(channel)
      .split(/[-_.]|(?=[A-Z])/)
      .map((word) => word.toLowerCase())
      .filter(Boolean);
    const leaked = words.filter((word) => TECH_WORDS.includes(word));
    if (leaked.length > 0) {
      warn(
        'CHK-MSG-CHANNEL-TECH-NAME',
        `${where}: el nombre del canal '${channel}' nombra la tecnología ('${leaked.join("', '")}') — el canal es el contrato que conoce quien te escucha, y tiene que sobrevivir a un cambio de broker. Nómbralo por lo que transporta`
      );
    }
  };
  for (const channel of channels) checkChannelName(channel, `messaging: channels.${channel}`);

  const checkChannel = (channel, where) => {
    if (!channel) return;
    referencedChannels.add(channel);
    if (!channels.has(channel)) {
      errors.push(`${where}: el canal '${channel}' no está en messaging: channels`);
    }
  };
  // Un consumidor de eventos recibe at-least-once: el mismo mensaje puede llegar dos veces
  // (reintento, redespliegue, fallo del ack). Dos mecanismos impiden que el efecto se
  // aplique dos veces, y basta con uno.
  //
  // `use-cases.<op>.idempotency` NO es uno de ellos, aunque lo parezca: es el otro eje de
  // repetición —el reintento de un llamante HTTP, identificado por la clave que manda en
  // una cabecera—. El broker no manda esa cabecera, así que en el camino de eventos esa
  // clave no existe y declararla no impide nada. Son dos mecanismos distintos incluso en
  // el código generado (`processed_event` frente a `idempotency_record`), y confundirlos
  // es peor que no tener la regla: da por protegida una operación que no lo está.
  // La envoltura efectiva, con el default que documenta docs/dsl/messaging.md: keel si el
  // canal no es external, none si lo es.
  const envelopeOf = (sub) => {
    const external = sub?.channel ? messaging?.channels?.[sub.channel]?.external === true : false;
    return sub?.contract?.envelope ?? (external ? 'none' : 'keel');
  };
  // La clave con la que el listener deduplica antes de llegar al dominio. Puede declararla
  // el contrato —una fuente ajena que la publica en un metadato del broker o en un campo—,
  // pero con la envoltura Keel existe sin declarar nada: `metadata.eventId`, estampado una
  // vez en el `raise`. Las dos alimentan el mismo `processed_event`, así que valen igual
  // como guarda; lo que no vale igual es exigir la declarada cuando ya hay envoltura, que
  // sería pedir un dato que ningún emisor Keel escribe.
  const listenerDedupeKeyOf = (sub) => Boolean(sub?.contract?.messageId) || envelopeOf(sub) === 'keel';
  // Una transición cuyo destino no está entre sus propios orígenes es irrepetible por
  // construcción: al segundo intento la entidad ya está en `to` y el guard la rechaza.
  // Es la única guarda que vive en el DOMINIO y no en un borde, así que vale para los
  // dos ejes de repetición —la reentrega del broker y el reintento del llamante HTTP—:
  // de ahí que la usen las dos reglas y no una copia cada una.
  const hasIrrepeatableTransition = (op) => (op?.transitions ?? []).some((t) => !(t.from ?? []).includes(t.to));

  // Los escenarios de un evento, troceados por su encabezado `### FL-XXX-NNN: …`. Se
  // busca el nombre del evento —un token PascalCase, inconfundible en prosa— y dentro de
  // los bloques que lo mencionan, la señal de que uno de ellos lo REENTREGA. Es una
  // lectura de texto, con lo que eso implica: puede no reconocer una redacción rara, así
  // que lo que produce es un aviso que dice «no encuentro», nunca un error que afirme que
  // no existe. El coste de equivocarse en esa dirección es una frase; en la contraria,
  // una compensación que deshace dos veces y ningún escenario que lo note.
  const REDELIVERY = /reentrega|reentregad|reentregar|mismo mensaje|mismo messageId|segundo efecto|dos veces|duplicad/i;
  // Señal de que el escenario ejercita la repetición SIMULTÁNEA, que no es la
  // secuencial con otras palabras: la de después encuentra la marca ya commiteada y
  // la resuelve una lectura; la de a la vez cae en la ventana en la que todavía no lo
  // está, que es donde vive el fallo y donde un servicio replicado pasa la mayor
  // parte de su vida. Por eso `dos veces` NO entra aquí aunque esté en REDELIVERY:
  // describe igual de bien las dos, y admitirla dejaría pasar el secuencial como si
  // fuera el simultáneo — que es exactamente el escenario que falta.
  const CONCURRENT = /simult[áa]ne|a la vez|al mismo tiempo|en paralelo|concurrent|carrera/i;
  // El troceado vive en scenario-blocks.js: también lo usa design-delta.js.
  const scenarioBlocks = splitScenarioBlocks(scenarios);
  const scenariosMentioning = (eventName) => {
    const mention = new RegExp(`\\b${eventName}\\b`);
    return scenarioBlocks.filter((block) => mention.test(block));
  };
  // Los escenarios de la FAMILIA de un flujo, no solo el bloque que nombra algo. El formato
  // es jerárquico —`### FL-SUB-001` es el flujo y `#### FL-SUB-001-B` uno de sus pasos—, y el
  // `Given`, que es donde se nombra el evento, vive en el padre. Buscar solo en el bloque
  // propio da por ausente un escenario que está escrito: pasa hoy en la fixture
  // `catalog-extended`, cuyo `FL-SUB-001-B` ES la reentrega de `SupplierPriceChanged` y no
  // repite el nombre del evento dentro.
  //
  // Estrena aquí y no sustituye a `scenariosMentioning`: las otras cuatro reglas de cobertura
  // funcionan hoy con la búsqueda estricta, y cambiárselas de paso podría silenciar avisos
  // legítimos sin que nada lo delate. Si alguna vez se migran, se mide antes.
  const familyOf = scenarioFamilyOf;
  const scenariosCovering = (name) => {
    const mention = new RegExp(`\\b${name}\\b`);
    const families = new Set(scenarioBlocks.filter((block) => mention.test(block)).map(familyOf));
    return scenarioBlocks.filter((block) => families.has(familyOf(block)));
  };
  const redeliveryGuardsOf = (eventName) => {
    const sub = messaging?.subscriptions?.[eventName];
    const op = operations[sub?.triggers];
    const guards = [];
    if (sub && listenerDedupeKeyOf(sub)) guards.push('messageId'); // deduplicación antes del dominio
    if (hasIrrepeatableTransition(op)) guards.push('transitions');
    return guards;
  };

  // El outbox es una tabla: la fila del evento se escribe en la MISMA transacción que el
  // cambio de estado y un relay la publica después. Sin capa `persistence` no hay dónde
  // escribirla, así que no hay nada que generar — y el generador no lo avisa, porque la
  // ausencia de una capa entera no es un campo que él mire: `keel-spring` simplemente no
  // genera outbox y publica en el acto. El diseño declara entrega garantizada y lo que se
  // construye es best-effort, que es la peor forma de equivocarse: la promesa sobrevive en
  // el documento y desaparece del servidor.
  if (messaging?.publishing?.reliability === 'outbox' && !persistence) {
    errors.push(
      `messaging: publishing.reliability: 'outbox' exige capa persistence — la fila del evento se escribe en la misma ` +
        `transacción que el cambio de estado, y sin almacén no hay dónde ponerla. Declara la capa persistence o baja a ` +
        `best-effort, que es lo que de verdad se generaría`
    );
  }

  // Escenario del outbox. La misma lectura de texto que la compensación, y por el
  // mismo motivo: el gate del generador solo puntúa lo que validation-scenarios.md
  // declara, así que un `reliability: outbox` sin escenario no lo echaba de menos
  // nadie — y es el mecanismo cuyo escenario decorativo es más fácil de escribir sin
  // darse cuenta. «El evento acaba llegando al canal» lo cumple igual un servicio que
  // publica en línea dentro de la transacción; lo que separa a los dos es la mitad
  // negativa (con el canal caído, la API responde igual y el canal sigue vacío), y por
  // eso lo que se busca aquí es la señal de la INDISPONIBILIDAD, no la del evento.
  if (scenarios !== null && messaging?.publishing?.reliability === 'outbox' && persistence) {
    const UNAVAILABLE = /(canal|broker|mensajer[íi]a)[^.]{0,60}(indisponible|no disponible|ca[íi]d|detenid|apagad|parad|fuera de servicio)/i;
    if (!scenarioBlocks.some((block) => UNAVAILABLE.test(block))) {
      warn('CHK-SCEN-OUTBOX-UNAVAILABLE',
        `messaging: publishing.reliability: 'outbox' no tiene escenario que lo distinga de best-effort — no encuentro ` +
          `ninguno en validation-scenarios.md con el canal INDISPONIBLE. Un escenario que solo afirme que el evento ` +
          `acaba publicado lo pasa igual un servidor que publica en línea dentro de la operación, así que la garantía ` +
          `que compra este campo queda sin verificar. Añade uno que, con el canal caído, afirme que la mutación responde ` +
          `igual y que el evento queda retenido en el outbox (no leyendo el canal caído, que el arnés rechaza), y que ` +
          `restablecido el evento llega exactamente una vez`
      );
    }
  }

  // El OTRO desenlace del outbox, y el último que no miraba nadie: el relay AGOTA su
  // presupuesto de reintentos y da el evento por perdido. La fila deja de reclamarse y se
  // queda ahí — pérdida de datos en el mecanismo cuya única promesa es que no se pierde
  // nada—, y el cron de purga no la borra nunca porque solo borra lo publicado.
  //
  // OJO con la señal que se busca, que es donde esto se tuerce: la palabra «abandonado» NO
  // sirve. La aserción «ningún evento abandonado» cabe —y conviene— en TODOS los escenarios
  // del outbox, así que un regex sobre ella lo silenciaría cualquiera de ellos y el aviso no
  // saltaría jamás. Lo que distingue al escenario que falta es que habla de AGOTAR o de
  // RENDIRSE, que es justo lo que ninguno de los demás dice.
  if (scenarios !== null && messaging?.publishing?.reliability === 'outbox' && persistence) {
    const EXHAUSTED = /(agotad?[oa]?s?|se rinde|rendirse|renuncia)[^.]{0,80}(reintento|intento|relay|outbox)|(reintento|intento)[^.]{0,60}(agotad|exhaust)/i;
    if (!scenarioBlocks.some((block) => EXHAUSTED.test(block))) {
      warn('CHK-SCEN-OUTBOX-EXHAUSTED',
        `messaging: publishing.reliability: 'outbox' no tiene escenario del evento que el relay ABANDONA — no ` +
          `encuentro ninguno en validation-scenarios.md que hable de agotar los reintentos. Es el otro desenlace ` +
          `del mecanismo y el único que pierde datos: la fila deja de reclamarse, el cron de purga no la borra ` +
          `(solo borra lo publicado) y el evento no sale nunca. El escenario del canal indisponible no lo cubre ` +
          `—ahí el evento acaba saliendo—, y afirmar «ningún evento abandonado» en los demás tampoco: eso ` +
          `comprueba el caso bueno. Escribe uno que agote el presupuesto de reintentos de un evento y afirme que ` +
          `el servidor lo dice y que, restablecido el canal, ese evento NO se publica`
      );
    }
  }

  // El RESCATE de una fila en vuelo. Un barrido que saca filas de un estado al que alguna
  // transición del lifecycle LLEGA no está vaciando una cola: está tomando filas en las que
  // otra réplica puede estar trabajando ahora mismo. Eso solo es correcto con una cota
  // temporal, y la cota solo se comprueba con dos escenarios — el que rescata lo abandonado y
  // el que deja en paz lo recién entrado.
  //
  // Se emite UN aviso y no dos. La señal del rescate es reconocible; la de la cota («no se
  // toca», «dentro del plazo») es prosa demasiado libre, y un segundo regex que no salte casi
  // nunca enseña a ignorar el primero. Que la cota esté escrita lo juzga /keel-validate, que lee.
  if (scenarios !== null) {
    const RESCUE = /(rescat|atascad|a medias|abandonad|en vuelo|estancad)/i;
    // Un barrido que es el reconciledBy de una activación queda fuera: su estado de espera
    // también es "alcanzado", pero lo que espera es a un TERCERO, no a una réplica nuestra —
    // otro mecanismo, con su propia regla y su propio escenario. Es la misma exclusión que hace
    // classifyClaims() antes de plantearse un rescate.
    const reconcilers = new Set(
      Object.values(dependencies?.dependencies ?? {}).flatMap((dep) =>
        Object.values(dep?.activations ?? {})
          .map((activation) => activation?.reconciledBy)
          .filter(Boolean)
      )
    );
    // Una ESPERA con plazo no es trabajo a medias: si una operación expuesta (ni programada ni
    // interna) saca la entidad de ese estado, lo que la tiene ahí es la decisión de alguien de
    // fuera, no una réplica nuestra. Pedir un rescate ahí era un falso positivo (la oferta de
    // room-booking, R8), y el generador aplica la misma regla en classifyClaims().
    const exposedExits = new Set();
    for (const op of Object.values(operations)) {
      if (op?.schedule || op?.internal) continue;
      for (const transition of op?.transitions ?? []) {
        for (const state of transition.from ?? []) exposedExits.add(`${transition.entity}::${state}`);
      }
    }
    for (const [opName, op] of Object.entries(operations)) {
      if (!op?.schedule || reconcilers.has(opName)) continue;
      for (const transition of op.transitions ?? []) {
        const lifecycle = domain?.entities?.[transition.entity]?.lifecycle;
        if (!lifecycle?.transitions) continue;
        // «En vuelo» se calcula igual que en el generador: el estado es destino de alguna
        // transición del lifecycle de su entidad. Una COLA no lo es, y no pide rescate.
        const reached = new Set(Object.values(lifecycle.transitions).flat());
        const inFlight = (transition.from ?? []).filter(
          (state) => reached.has(state) && !exposedExits.has(`${transition.entity}::${state}`)
        );
        if (inFlight.length === 0) continue;

        const mentions = scenariosMentioning(opName);
        if (mentions.some((block) => RESCUE.test(block))) continue;
        warn('CHK-SCEN-RESCUE-UNCOVERED',
          `use-cases: operations.${opName} saca ${transition.entity} de ${inFlight.join(
)}, que es un estado ` +
            `EN VUELO, pero no encuentro en validation-scenarios.md ningún escenario que nombre esa operación y ` +
            `hable de rescatar lo que otra réplica dejó a medias. Hacen falta DOS: el que rescata una fila ` +
            `atascada más tiempo del tolerado, y —el que de verdad separa rescatar de robarle el trabajo a quien ` +
            `lo está haciendo— el que comprueba que lo recién entrado en vuelo NO se toca. Sin el segundo, un ` +
            `rescate sin cota temporal pasa el primero sin despeinarse, y su modo de fallo en producción no es ` +
            `un error: son dos réplicas haciendo el mismo trabajo a la vez`
        );
        break;
      }
    }
  }

  // Escenario del barrido de reconciliación. Estuvo declarado como no ejercitable —un cron
  // no se llama desde fuera— y dejó de estarlo por el mismo criterio que sacó al outbox de
  // esa lista: lo que decide no es si se puede LLAMAR, sino si hay algo que cambie ahí
  // fuera. Aquí lo hay por partida doble (mueve el lifecycle y publica la cancelación al
  // proveedor), y su precondición se fabrica envejeciendo la marca de espera de esa fila.
  //
  // Lo que se busca es la señal de la ESPERA AGOTADA, no la del efecto: «el pedido acaba en
  // released» lo cumple igual la compensación, que llega por un evento y no prueba nada del
  // barrido. Es la misma asimetría que en el outbox.
  if (scenarios !== null) {
    const EXPIRED = /(espera|esperando|silencio|sin (respuesta|contestar|desenlace))[^.]{0,80}(demasiado|agotad|caducad|vencid|m[áa]s de|expirad)|(marca|reloj)[^.]{0,40}(rancia|envejec)/i;
    for (const [depId, dep] of Object.entries(dependencies?.dependencies ?? {})) {
      for (const [name, spec] of Object.entries(dep?.activations ?? {})) {
        if (!spec?.reconciledBy) continue;
        const mentions = scenariosMentioning(spec.reconciledBy);
        if (mentions.some((block) => EXPIRED.test(block))) continue;
        warn('CHK-SCEN-RECONCILE-EXPIRED',
          `dependencies: ${depId}.activations.${name} declara reconciledBy: ${spec.reconciledBy}, pero no encuentro ` +
            `en validation-scenarios.md ningún escenario que nombre esa operación y hable de una espera AGOTADA. Es el ` +
            `único desenlace del encargo que no produce ningún hecho —nadie contesta—, así que el camino feliz y la ` +
            `compensación no lo cubren: los dos llegan por un evento. Escribe uno cuyo Given fabrique el silencio (no ` +
            `bajando el umbral, que es global y se lleva por delante las filas de los demás escenarios) y cuyo Then ` +
            `afirme las DOS mitades de rendirse: el estado propio y el mensaje que sale al proveedor`
        );
      }
    }
  }

  // Escenario de carrera de la clave de idempotencia, uno por operación que la
  // declare. La señal se busca solo entre los escenarios que mencionan la operación:
  // un servicio puede tener carreras de otras cosas, y encontrarlas no dice nada de
  // esta. Misma asimetría que en la compensación — el reintento secuencial encuentra
  // el registro de la clave ya commiteado y lo resuelve una lectura.
  //
  // No se pide a una operación SIN puerta HTTP guardada por su clave natural (DSL 2.24, el mismo
  // salto que OBL-IDEM-RACE-CODE): no hay registro de claves que arbitrar ni código de «en curso»,
  // la carrera de dos entregas del mismo mensaje la arbitra la misma constraint que la reentrega, y
  // con un consumidor por cola el arnés las serializa, así que el escenario no podría fallar. Por
  // HTTP sí se pide: dos peticiones a la vez fallan las dos la búsqueda, una inserta y la otra se
  // lleva el conflicto de la unicidad, y eso es contrato que el cliente ve. Sin puerta es
  // `internal: true` o un servicio sin capa api: con `api.auto` el modelo da ruta por defecto a
  // cualquier otra, así que en la duda el aviso sigue saliendo.
  if (scenarios !== null) {
    for (const [opName, op] of Object.entries(operations)) {
      if (!op?.idempotency) continue;
      const withoutHttpDoor = op.internal === true || !api;
      if (withoutHttpDoor && guardedByNaturalKey(op.idempotency, naturalKeyOfTarget(op, persistence))) continue;
      const mentions = scenariosMentioning(opName);
      if (mentions.length > 0 && !mentions.some((block) => CONCURRENT.test(block))) {
        warn('CHK-SCEN-IDEM-RACE',
          `use-cases: operations.${opName} declara idempotency pero sus escenarios no cubren la CARRERA — dos peticiones ` +
            `con la misma clave a la vez. El reintento secuencial encuentra el registro de la clave ya escrito, así que ` +
            `pasa aunque no haya nada que arbitre la ventana previa al commit, que es la que un cliente con reintentos ` +
            `automáticos golpea de verdad. El 'Then' es disyunción cerrada más un conteo por la API que afirme un solo recurso`
        );
      }
    }
  }

  // Escenario de CLÚSTER de un barrido. `@Scheduled` no es «una vez en el clúster», es «una vez
  // por instancia»: con N réplicas, un barrido que consulta «los atascados» obtiene en las N las
  // MISMAS filas. Por eso el generador emite el reclamo con marca persistida y caducable, y por
  // eso el gate del generador lo exige y prohíbe `findAllBy…`.
  //
  // Pero NO se le pide a todo barrido que actúa, y la corrida `refunds-http` es la razón: se
  // escribieron los dos escenarios, se rompió el reclamo a propósito —`claim()` devolviendo
  // siempre true, que deja intacta la forma que el gate mira— y los dos siguieron VERDES, con
  // check-idempotency.sh verde entero. Un escenario que no puede ponerse rojo no es cobertura:
  // es cobertura aparente, y su camino de menor resistencia es escribirlo y darlo por hecho.
  //
  // Lo que decide si el duplicado se puede ver es si el efecto ESCAPA DE LA TRANSACCIÓN:
  //
  //   - `via: {client, call}` (o correo): la llamada sale por el cable antes del commit, así que
  //     el proveedor cuenta también la del perdedor aunque su transacción haga rollback después.
  //     Es la forma que `stock-reservation` (FL-CLU-002) ejercita contando `stubCallCount`.
  //   - `via: {publishes}`: el evento se escribe en el outbox DENTRO de la transacción que mueve
  //     el estado, así que el guard del agregado y su `@Version` ya arbitran la fila — el perdedor
  //     hace rollback y su evento no sale nunca. El reclamo sigue haciendo falta (evita el trabajo
  //     tirado y la contención), y su FORMA la sigue mirando el gate; lo que no hay es efecto
  //     duplicado que un Then pueda contar.
  //
  // Con una excepción que devuelve el caso al primer grupo: si la raíz NO lleva bloqueo optimista
  // (`persistence.consistency.optimisticLocking: none`, o `declared` sin el campo), nada arbitra
  // la fila y las dos transacciones commitean su evento. Ahí el duplicado vuelve a ser observable.
  if (scenarios !== null) {
    // Dos INSTANCIAS, que no es lo mismo que dos cosas a la vez. `CONCURRENT` lo cumple una doble
    // entrega dentro de un solo proceso, y esa no prueba nada del reparto entre réplicas: la
    // señal aquí es la segunda instancia.
    const CLUSTER = /(dos|2|otra|segunda)\s+(r[ée]plicas?|instancias?|procesos?)|cl[úu]ster|entre r[ée]plicas|entre procesos/i;
    const lockingPolicy = persistence?.consistency?.optimisticLocking ?? 'all';
    const declaresLockVersion = (entityName) =>
      Object.prototype.hasOwnProperty.call(domain.entities?.[entityName]?.fields ?? {}, 'lockVersion');
    // La raíz que el barrido mueve, ¿está arbitrada? Con 'all' lo están todas las raíces.
    const arbitratedRow = (op) => {
      const touched = (op.transitions ?? []).map((transition) => transition?.entity).filter(Boolean);
      if (lockingPolicy === 'none') return false;
      if (lockingPolicy === 'declared') return touched.length > 0 && touched.every(declaresLockVersion);
      return touched.length > 0;
    };
    // Las activaciones que dispara este barrido, y por qué canal salen.
    const activationsOf = (opName) =>
      Object.values(dependencies?.dependencies ?? {}).flatMap((dep) =>
        Object.entries(dep?.activations ?? {})
          .filter(([, activation]) => (activation?.triggeredBy ?? []).includes(opName))
          .map(([name, activation]) => ({ name, ...activation }))
      );
    const sendsMail = new Set(mail?.sentBy ?? []);
    for (const [opName, op] of Object.entries(operations)) {
      if (!op?.schedule) continue;
      // Solo si ACTÚA sobre lo que encuentra. Un barrido que solo lee no tiene nada que repartir,
      // y una purga es idempotente por forma —borrar lo caducado dos veces es borrarlo una—; las
      // que genera el generador ni siquiera son operaciones del diseño.
      const activations = activationsOf(opName);
      const acts = (op.transitions ?? []).length > 0 || (op.emits ?? []).length > 0 || activations.length > 0;
      if (!acts) continue;
      // El efecto que escapa de la transacción: una llamada saliente o un correo.
      const outbound = activations.filter((activation) => activation?.via && !('publishes' in activation.via));
      const escapes = outbound.length > 0 || sendsMail.has(opName);
      if (!escapes && arbitratedRow(op)) continue;
      const mentions = scenariosMentioning(opName);
      if (mentions.some((block) => CLUSTER.test(block))) continue;
      const why = escapes
        ? `dispara ${outbound.length > 0 ? `la activación '${outbound[0].name}'` : 'un correo'} por un canal que ` +
          `SALE de la transacción, así que la llamada del perdedor llega al proveedor aunque su transacción haga ` +
          `rollback después: el duplicado es observable`
        : `mueve una fila que NADIE arbitra (persistence.consistency.optimisticLocking deja esa raíz sin ` +
          `'@Version'), así que las dos réplicas commitean su efecto y el duplicado es observable`;
      warn('CHK-SCEN-CLUSTER-UNCOVERED',
        `use-cases: operations.${opName} tiene 'schedule', ${why}, pero no encuentro en validation-scenarios.md ` +
          `ningún escenario que nombre esa operación y la ejercite con DOS INSTANCIAS. @Scheduled corre en todas ` +
          `las réplicas, así que sin reclamo las N se llevan las mismas filas y cada una actúa: es la propiedad que ` +
          `el mecanismo existe para dar, y la única que ningún escenario de una sola instancia distingue —con una ` +
          `réplica, reclamar y leer dan el mismo resultado—. El gate del generador comprueba la forma del reclamo, ` +
          `no que reparta. Escribe uno con VARIAS filas candidatas (con una sola, la ventana en que las dos réplicas ` +
          `coinciden es tan estrecha que pasaría por suerte), las dos instancias vivas, y un Then que cuente el ` +
          `efecto externo RECIBIDO y afirme que ocurrió exactamente una vez por fila — recibido y no su ` +
          `consecuencia: con idempotencia saliente declarada, el proveedor absorbería los duplicados y los escondería`
      );
    }
  }

  // Escenario de reentrega de una suscripción, que hasta aquí solo se le exigía a las
  // compensaciones. La asimetría no tenía defensa: el canal es at-least-once para todas, y
  // una suscripción que declara su guarda —`contract.messageId`, la envoltura `keel` que ya
  // trae `metadata.eventId`, o una transición irrepetible— está haciendo una promesa que
  // nada prueba. El gate del generador comprueba la FORMA (familia `dedupe` de
  // check-idempotency.sh: que el listener llame al guard y en el orden que toca), y eso es
  // otra cosa que comprobar el EFECTO; y `score-scenarios.sh` solo puntúa lo que este
  // documento declara, así que el escenario que falta no lo echaba de menos nadie — el mismo
  // hueco de doble fondo que ya se cerró para las compensaciones.
  //
  // Se pide UNA señal, la reentrega, y no la doble entrega simultánea: esa se le sigue
  // exigiendo solo a la compensación, donde deshacer dos veces cuesta lo que cuesta. Pedirla
  // aquí también dispara sobre proyecciones de réplica y sobre operaciones que solo anotan,
  // y el ruido entrena a ignorar el aviso — el mismo recorte deliberado que ya llevó la regla
  // del command repetible a mirar solo el efecto que sale del proceso.
  if (scenarios !== null) {
    const compensated = new Set(
      Object.values(dependencies?.dependencies ?? {}).flatMap((dep) =>
        (dep?.compensations ?? []).map((compensation) => compensation?.onEvent).filter(Boolean)
      )
    );
    for (const eventName of Object.keys(messaging?.subscriptions ?? {})) {
      // La compensación ya tiene su regla, más fuerte (pide tres escenarios). Avisar dos
      // veces de lo mismo con dos redacciones distintas enseña a saltarse las dos.
      if (compensated.has(eventName)) continue;
      // Sin guarda declarada no hay promesa que probar. Y ese caso no queda impune: si
      // además reintenta, es error más arriba.
      const guards = redeliveryGuardsOf(eventName);
      if (guards.length === 0) continue;
      const covering = scenariosCovering(eventName);
      if (covering.some((block) => REDELIVERY.test(block))) continue;
      const declared =
        guards.includes('messageId') && guards.includes('transitions')
          ? 'la deduplicación del listener y una transición irrepetible'
          : guards.includes('messageId')
            ? 'la deduplicación del listener por el id del mensaje'
            : 'una transición de lifecycle irrepetible';
      warn('CHK-SCEN-REDELIVERY-UNCOVERED',
        `messaging: subscriptions.${eventName} declara ${declared} contra la reentrega, pero no encuentro en ` +
          `validation-scenarios.md ningún escenario suyo que entregue el mismo mensaje otra vez. El canal es ` +
          `at-least-once para todas las suscripciones, no solo para las compensatorias: sin ese escenario, la guarda ` +
          `es una promesa que nadie comprueba y el primer duplicado real se ve en producción. Escribe uno que entregue ` +
          `el MISMO messageId por segunda vez y afirme que no hay segundo efecto observable — con messageId distintos ` +
          `son dos hechos distintos y el escenario pasa contra un consumidor que no deduplica nada`
      );
    }
  }

  // Identidades que los escenarios NOMBRAN y el diseño no declara.
  //
  // Un escenario que dice «con la credencial de máquina del cliente `billing`» describe una
  // superficie que no existe si `security.serviceClients` no declara a `billing`: no hay
  // credencial que aprovisionar, así que el escenario no es ejercitable por la vía que él
  // mismo exige. Y no se descubre al validar —el diseño es coherente consigo mismo— sino en
  // mitad de la puntuación, cuando ya no hay identidad que inventar.
  //
  // No se puede comprobar «todo token entre comillas existe»: los escenarios están llenos de
  // literales de datos de prueba, y un código de aplicación se escribe igual que un cliente.
  // Lo que hace comprobable esto es que el vocabulario ya está fijado en
  // docs/validation-scenarios.md § Reglas de cobertura («los escenarios hablan de "credencial
  // de máquina del cliente `<serviceClient>`"»): se buscan ESAS formas, y de paso la regla le
  // da dientes a la convención — un escenario que nombra al cliente de otra manera deja de
  // ser comprobable, que es el incentivo correcto.
  if (scenarios !== null && security) {
    const undeclared = (pattern, declared) => {
      const found = new Set();
      for (const match of scenarios.matchAll(pattern)) {
        const name = match[1]?.trim();
        // `<serviceClient>` es el hueco de la plantilla del documento, no una identidad.
        if (name && !name.startsWith('<') && !declared.has(name)) found.add(name);
      }
      return [...found];
    };

    // El `[\s*_`]*` intermedio no es laxitud: en markdown el nombre se resalta
    // (`` `serviceClient` **`billing`** ``), y un `\s+` a secas no vería ninguna
    // mención real. El ancla sigue siendo la palabra del vocabulario, no el backtick.
    const clients = undeclared(
      /(?:credencial de m[áa]quina del cliente|cliente (?:de )?m[áa]quina(?: del)?|serviceClient)[\s*_`]*`([^`]+)`/gi,
      new Set(Object.keys(security.serviceClients ?? {}))
    );
    if (clients.length > 0) {
      const one = clients.length === 1;
      warn('CHK-SCEN-UNDECLARED-CLIENT',
        `security: los escenarios nombran ${one ? 'el cliente máquina' : 'los clientes máquina'} ` +
          `${clients.map((name) => `'${name}'`).join(', ')}, que serviceClients no declara — no hay credencial que ` +
          `aprovisionar, así que ${one ? 'ese escenario no es ejercitable' : 'esos escenarios no son ejercitables'} ` +
          `por la superficie M2M que ${one ? 'exige' : 'exigen'}. Declara ${one ? 'ese serviceClient' : 'esos serviceClients'} ` +
          `con su mínimo privilegio, o corrige la prosa para que nombre a los que el diseño sí declara`
      );
    }

    const roles = undeclared(/\brol(?:es)?[\s*_]*`([^`]+)`/gi, new Set(Object.keys(security.roles ?? {})));
    if (roles.length > 0) {
      const one = roles.length === 1;
      warn('CHK-SCEN-UNDECLARED-ROLE',
        `security: los escenarios nombran ${one ? 'el rol' : 'los roles'} ` +
          `${roles.map((name) => `'${name}'`).join(', ')}, que roles no declara — no hay token que emitir para ` +
          `${one ? 'ese escenario' : 'esos escenarios'}. Declara ${one ? 'el rol' : 'los roles'}, o corrige la prosa`
      );
    }
  }

  for (const [eventName, event] of Object.entries(messaging?.publishing?.events ?? {})) {
    checkFieldMap(event.payload, `messaging: publishing.events.${eventName}.payload`);
    checkChannel(event.channel, `messaging: publishing.events.${eventName}.channel`);
    if (event.channel && messaging?.channels?.[event.channel]?.external === true) {
      warnIn(`messaging.publishing.events.${eventName}.channel`, 'CHK-MSG-PUBLISH-EXTERNAL',
        `messaging: publishing.events.${eventName}.channel: '${event.channel}' está marcado external (lo posee otro sistema) — publicar ahí exige acuerdo con su dueño`
      );
    }
  }
  // Varias suscripciones sobre el MISMO canal: cada listener ve el destino entero y
  // tiene que saber qué mensajes son suyos. Con envoltura Keel eso ya está resuelto
  // —`metadata.eventType` lo estampa el emisor—, y exigir que se declare sería pedir
  // el mismo dato dos veces, igual que con `messageId`. Sin envoltura no lo está: los
  // payloads llegan crudos y sin discriminador el listener deserializa el mensaje de
  // otro, que según la forma del JSON falla con un error de parseo o —peor— cuela
  // campos a null y procesa un evento que no era el suyo.
  const subsByChannel = new Map();
  for (const [eventName, sub] of Object.entries(messaging?.subscriptions ?? {})) {
    if (!sub.channel) continue;
    if (!subsByChannel.has(sub.channel)) subsByChannel.set(sub.channel, []);
    subsByChannel.get(sub.channel).push([eventName, sub]);
  }
  for (const [channel, subs] of subsByChannel) {
    if (subs.length < 2) continue;
    const undiscriminated = subs.filter(
      ([, sub]) => envelopeOf(sub) !== 'keel' && !sub.contract?.discriminator
    );
    for (const [eventName] of undiscriminated) {
      warnIn(`messaging.subscriptions.${eventName}.contract.discriminator`, 'CHK-MSG-SHARED-CHANNEL-NO-DISCRIMINATOR',
        `messaging: subscriptions.${eventName}.contract.discriminator: el canal '${channel}' lo comparten ${subs.length} suscripciones y esta no declara ` +
          `con qué distinguir sus mensajes de los demás. Sin envoltura Keel no hay 'metadata.eventType' que lo resuelva solo, así que el listener recibirá ` +
          `también los ajenos y los deserializará como propios`
      );
    }
  }

  for (const [eventName, sub] of Object.entries(messaging?.subscriptions ?? {})) {
    const where = `messaging: subscriptions.${eventName}`;
    checkFieldMap(sub.payload, `${where}.payload`, { allowWireName: true });
    checkChannel(sub.channel, `${where}.channel`);
    const externalChannel = sub.channel ? messaging?.channels?.[sub.channel]?.external === true : false;
    const payloadFields = new Set(Object.keys(sub.payload ?? {}));

    // Contrato de recepción: sin él, el generador tiene que suponer la forma del mensaje.
    if (externalChannel && !sub.contract) {
      warnIn(scopeOf(where), 'CHK-MSG-EXTERNAL-NO-CONTRACT',
        `${where}: consume del canal externo '${sub.channel}' sin contract — el generador tendría que suponer la forma del mensaje (envoltura, formato, discriminador, id de deduplicación)`
      );
    }
    // Qué se hace cuando el handler falla no es un detalle de infraestructura: decide si
    // el mensaje se reintenta, se descarta o va a parar a un destino de descarte, y el
    // generador tiene que elegir uno si el diseño no elige. Sin declararlo, el default
    // del broker manda —y no es el mismo en los tres—, así que el mismo diseño se
    // comporta distinto según el stack, que es justo lo que el método promete evitar.
    if (!sub.onFailure) {
      warnIn(
        scopeOf(where),
        'CHK-MSG-SUB-NO-ONFAILURE',
        `${where}: no declara 'onFailure' — qué pasa cuando el handler falla (reintentos y destino de descarte) lo decidiría el default del broker elegido, y no es el mismo en todos`
      );
    }
    // Los rechazos de negocio con los que el mensaje se da por ATENDIDO. Cada uno tiene que ser un error que la
    // operación disparada pueda dar: uno que no está en sus `errors` no se produce nunca, y el mensaje que debía
    // confirmarse acabaría en el descarte sin que el diseño lo note.
    const acknowledgeOn = sub.onFailure?.acknowledgeOn ?? [];
    if (acknowledgeOn.length > 0) {
      const triggered = sub.triggers ? operations[sub.triggers] : null;
      const codes = new Set((triggered?.errors ?? []).map((entry) => entry?.code));
      const unknown = acknowledgeOn.filter((code) => !codes.has(code));
      if (!sub.triggers || unknown.length > 0) {
        error('CHK-MSG-ACK-CODE-UNKNOWN',
          `${where}.onFailure.acknowledgeOn: ` +
            (sub.triggers
              ? `${unknown.join(', ')} no ${unknown.length === 1 ? 'está' : 'están'} en los errors de '${sub.triggers}', así que nunca se producen`
              : 'la suscripción no dispara ninguna operación, así que no hay errores de negocio que confirmar'));
      }
    }
    // Un formato binario con schema registrado necesita saber DÓNDE está el schema: sin
    // esa referencia, el generador no puede deserializar y el diseño describe un
    // contrato que nadie puede resolver.
    const format = sub.contract?.format;
    if ((format === 'avro' || format === 'protobuf') && !sub.contract?.schemaRef) {
      warnIn(
        `${scopeOf(where)}.contract`,
        'CHK-MSG-NO-SCHEMAREF',
        `${where}.contract: formato '${format}' sin 'schemaRef' — un formato con schema registrado no se puede deserializar sin saber dónde está el schema`
      );
    }
    // La envoltura Keel la escribe un emisor Keel. Declararla sobre un canal que otro
    // sistema posee afirma algo sobre un tercero, y si ese tercero no es un servicio
    // Keel el listener leerá una envoltura que nadie escribe.
    if (externalChannel && sub.contract?.envelope === 'keel') {
      warn(
        'CHK-MSG-KEEL-ENVELOPE-EXTERNAL',
        `${where}.contract.envelope: 'keel' sobre el canal externo '${sub.channel}' — la envoltura Keel la estampa un emisor Keel; si la fuente no lo es, el listener buscará metadatos que nadie escribe`
      );
    }
    const wrapped = sub.contract?.envelope === 'wrapped';
    // Con la envoltura Keel la identidad del mensaje YA existe: `metadata.eventId`, que el
    // emisor estampa una vez en el `raise` y viaja intacta hasta el cable. Un `messageId`
    // propio no añade nada y sí quita: un emisor Keel no escribe metadatos nativos del
    // broker —la envoltura entera va en el cuerpo—, así que el listener leería vacío el
    // dato que el diseño le manda usar para deduplicar.
    if (envelopeOf(sub) === 'keel' && sub.contract?.messageId) {
      warn('CHK-MSG-KEEL-MESSAGEID',
        `${where}.contract.messageId: con envelope keel la identidad del mensaje ya es metadata.eventId (lo estampa el emisor en el raise y viaja intacto) — ` +
          `declararlo aparte apunta a un dato que ningún emisor Keel escribe y el listener lo leería vacío. Este campo es para envelope none/wrapped, canales external ` +
          `o fuentes que usan una propiedad nativa del broker`
      );
    }
    for (const key of ['discriminator', 'messageId']) {
      const ref = sub.contract?.[key];
      if (ref?.location !== 'field') continue;
      const root = ref.name.split('.')[0];
      if (payloadFields.has(root)) continue;
      if (wrapped) {
        warnIn(`${scopeOf(where)}.contract.${key}`, 'CHK-MSG-CONTRACT-FIELD-ASSUMED', `${where}.contract.${key}: el campo '${ref.name}' no está en payload — se asume que vive en la envoltura de la fuente`);
      } else {
        errors.push(`${where}.contract.${key}: el campo '${ref.name}' no existe en el payload de la suscripción`);
      }
    }

    // triggers + cobertura del input de la operación disparada
    if (!operationNames.has(sub.triggers)) {
      errors.push(`${where}.triggers: la operación '${sub.triggers}' no existe en use-cases`);
      continue;
    }

    // Reintentar es pedir explícitamente que el mismo mensaje se entregue más de una vez.
    // Sin nada que lo impida, el efecto se aplica tantas veces como intentos haya.
    const maxAttempts = sub.onFailure?.retry?.maxAttempts ?? 1;
    if (maxAttempts > 1 && redeliveryGuardsOf(eventName).length === 0) {
      errors.push(
        `${where}: reintenta (maxAttempts: ${maxAttempts}) y nada impide que '${sub.triggers}' se aplique dos veces — ` +
          `la fuente no trae envoltura Keel, así que no hay metadata.eventId del que deduplicar: declara contract.messageId ` +
          `(el id que sí publique la fuente) o la transición de lifecycle que hace irrepetible la operación. La idempotency ` +
          `de la operación no vale aquí: su clave llega por cabecera HTTP y el broker no la manda`
      );
    }

    // Y el caso contrario: el listener SÍ deduplica, pero la operación no tiene guarda en el dominio.
    // Entonces la única forma de no repetir el efecto es reclamar el mensaje ANTES de despacharlo
    // (`tryRecord`), en su propia transacción, y el reintento de un fallo pasajero posterior al
    // reclamo lo ve como procesado y no hace nada: los reintentos declarados no sirven para lo que
    // falla dentro del handler. La pregunta es la misma que decide el orden en el generador
    // (`domainGuardKind`), así que el aviso no puede discrepar del código que se emite. Es una
    // decisión y no un error: un contador prefiere perder una entrega a contarla dos veces.
    if (maxAttempts > 1 && listenerDedupeKeyOf(sub) && domainGuardKind(sub.triggers, operations[sub.triggers], naturalKeyOfTarget(operations[sub.triggers], persistence), layers) === null) {
      warnIn(scopeOf(where), 'CHK-MSG-RETRY-AFTER-CLAIM',
        `${where}: reintenta (maxAttempts: ${maxAttempts}), pero '${sub.triggers}' no tiene guarda en el dominio, así que el listener reclama el mensaje ` +
          `ANTES de despacharlo y el reintento de un fallo posterior al reclamo lo confirma como duplicado sin ejecutar nada. Declara la guarda ` +
          `(una transición del lifecycle, o idempotency con keySource: payload-field sobre la clave natural de la entidad, con storedIn si la clave ` +
          `se guarda en un campo de otro nombre), acéptalo en decisions.yaml si perder esa entrega es preferible a aplicarla dos veces, o quita el retry, ` +
          `que manda el fallo al descarte en vez de confirmarlo en silencio`
      );
    }

    // El «no existe» de la operación disparada (DSL 2.33): ¿la carrera de orden que el reintento resuelve, o un rechazo permanente?
    // El generador lo reintentaba por una heurística y el diseño solo podía contradecirla en prosa (designGap
    // subscription-business-rejection, corridas notifications de spring y nest, 2026-12-05). Solo se pregunta donde la
    // respuesta cambia el código: con retry de más de un intento, una guarda en el dominio y un 404 declarado por la operación.
    {
      const triggerOp = operations[sub.triggers];
      const notFound = (triggerOp?.errors ?? []).filter((error) => error && typeof error === 'object' && error.http === 404).map((error) => error.code);
      const guarded = domainGuardKind(sub.triggers, triggerOp, naturalKeyOfTarget(triggerOp, persistence), layers) !== null;
      const declared = sub.onFailure?.retryNotFound;
      if (declared === undefined && maxAttempts > 1 && guarded && notFound.length > 0) {
        warnIn(scopeOf(where), 'CHK-MSG-RETRY-NOT-FOUND-UNDECIDED',
          `${where}: reintenta (maxAttempts: ${maxAttempts}) y '${sub.triggers}' declara ${notFound.join(', ')} (404): ¿es la carrera de ` +
            'orden que el reintento resuelve (el hecho aún no ha llegado) o un rechazo permanente que no debe gastar reintentos? ' +
            'Decláralo con onFailure.retryNotFound (true o false); sin decirlo, build lo reintenta'
        );
      }
      if (declared === true && (maxAttempts <= 1 || !guarded || notFound.length === 0)) {
        warn('CHK-MSG-RETRY-NOT-FOUND-UNUSABLE',
          `${where}.onFailure.retryNotFound: true no reintenta nada — ` +
            (notFound.length === 0
              ? `'${sub.triggers}' no declara ningún error 404`
              : maxAttempts <= 1
                ? 'la suscripción no declara un retry de más de un intento'
                : `'${sub.triggers}' no tiene guarda en el dominio, así que el listener reclama antes y el reintento perdería el mensaje`) +
            ' — quita retryNotFound o declara lo que falta'
        );
      }
      // G72 (corrida stock-reservation-events, 2026-12-09): el reintento del «no existe» se decide por DESTINO de consumo
      // (keel-core/gen/dead-letter.js, missingTargetRetryDestinations), y en Kafka (`<origen>.events`) y en RabbitMQ (la cola
      // del servicio sobre el origen) ese destino sale del ORIGEN de la suscripción (`source`, o su nombre si no lo
      // declara: `topicDefault`/`queueDefault` de gen/model.js). Basta una del mismo origen que NO pueda reintentar —sin
      // guarda en el dominio, sin retry o con retryNotFound: false— para que build anule el `true` de las demás en esos dos
      // brokers, y no en SNS/SQS, que da una cola a cada suscripción: el mismo diseño se comporta distinto por broker. Con el
      // `true` utilizable en sí misma, se mira solo a las compañeras.
      if (declared === true && maxAttempts > 1 && guarded && notFound.length > 0) {
        const originOf = (name, def) => def.source ?? name;
        const cannotRetry = Object.entries(messaging?.subscriptions ?? {})
          .filter(([other, def]) => other !== eventName && def && originOf(other, def) === originOf(eventName, sub))
          .filter(([, def]) => {
            const op = operations[def.triggers];
            const otherGuarded = domainGuardKind(def.triggers, op, naturalKeyOfTarget(op, persistence), layers) !== null;
            return !(otherGuarded && (def.onFailure?.retry?.maxAttempts ?? 1) > 1 && def.onFailure?.retryNotFound !== false);
          })
          .map(([other]) => other);
        if (cannotRetry.length > 0) {
          warn('CHK-MSG-RETRY-NOT-FOUND-SHARED',
            `${where}.onFailure.retryNotFound: true no se cumple en Kafka ni en RabbitMQ — comparte origen (source: ` +
              `${sub.source ?? eventName}), y con él el topic y la cola de consumo, con ${cannotRetry.join(', ')}, que no puede reintentar el ` +
              '«no existe» (sin guarda en el dominio, sin retry o con retryNotFound: false), y el reintento se decide por destino; en SNS/SQS ' +
              'sí se cumpliría. Decide qué quieres: retryNotFound: false (el «no existe» va al descarte), o que las del mismo origen puedan ' +
              'reintentarlo todas'
          );
        }
      }
    }

    // La identidad de quien pide el trabajo: no viene del payload, así que ni cuenta
    // como campo mapeado ni puede estar además en `input`. Que el dato de identidad
    // esté en un solo sitio es lo que impide que dos versiones de la verdad se
    // desincronicen — y lo que hace que la operación reciba el inquilino ya resuelto
    // en vez del mensaje crudo.
    const identity = sub.identity;
    if (identity) {
      const opInputFields = inputFieldsOf(operations[sub.triggers]?.input);
      if (opInputFields && !(identity.field in opInputFields)) {
        errors.push(
          `${where}.identity.field: la operación '${sub.triggers}' no declara '${identity.field}' en su input`
        );
      }
      if (identity.field in (sub.input ?? {})) {
        errors.push(
          `${where}.identity.field: '${identity.field}' se resuelve además en 'input' — la identidad viaja por un ` +
            `solo camino, o hay dos versiones de la verdad y una dejará de validarse`
        );
      }
      // Con envoltura Keel el dato existe (metadata.source lo estampa el emisor); con
      // una fuente que no la usa, un dot-path a 'metadata.*' apunta a algo que no llega.
      const envelope = sub.contract?.envelope;
      if (identity.from?.location === 'field' && identity.from.name.startsWith('metadata.') && envelope === 'none') {
        errors.push(
          `${where}.identity.from: lee '${identity.from.name}' pero contract.envelope es 'none' (el mensaje ES el ` +
            `payload): no hay envoltura de la que sacar la identidad`
        );
      }
      // DSL 2.17: contra qué se resuelve el emisor. Por HTTP ya se podía decir (callerIdentity
      // .from.resolvedBy) y por el broker no, así que «el emisor se resuelve IGUAL que la
      // credencial» quedaba en una rule en prosa y el generador solo sabía decirle al agente
      // «resuélvelo» (hallazgo 1 de R9).
      checkResolvedBy(identity.resolvedBy, `${where}.identity.resolvedBy`);
      // DSL 2.33 (designGap subscription-identity-resolution): por HTTP la identidad es el cliente máquina de la credencial y
      // por el broker no se decía contra qué se resuelve el nombre que escribe el emisor. Los agentes copiaban a mano la
      // lista de serviceClients de la prosa de trustedPublishers.
      const httpIdentity = security?.authentication?.callerIdentity;
      if (
        httpIdentity?.from?.source === 'serviceClient' &&
        !httpIdentity.from.resolvedBy &&
        identity.field === httpIdentity.field &&
        !identity.resolvedBy &&
        !identity.resolvesTo
      ) {
        warn('CHK-MSG-IDENTITY-SERVICE-CLIENT-UNDECLARED',
          `${where}.identity: por HTTP '${identity.field}' es el cliente máquina de la credencial, y por el broker no se dice ` +
            'contra qué se resuelve el nombre del emisor — el generador lo resolvería contra la clave natural de un recurso que ' +
            'no existe. Declara identity.resolvesTo: serviceClient (resuelve si es un serviceClient con los scopes de la operación)'
        );
      }
      if (identity.resolvesTo === 'serviceClient') {
        const admitted = admittedPublishers(layers, sub);
        if (admitted.length === 0) {
          warn('CHK-MSG-IDENTITY-SERVICE-CLIENT-NONE',
            `${where}.identity.resolvesTo: ningún serviceClient tiene ${requiredScopes(security, sub.triggers).join(', ') || 'ningún scope'} ` +
              `(lo que exige la regla de acceso de '${sub.triggers}'), así que ningún emisor resolvería — declara el cliente o concédele el scope`
          );
        }
      }
      const httpResolvedBy = security?.authentication?.callerIdentity?.from?.resolvedBy;
      if (httpResolvedBy && !identity.resolvedBy && identity.field === security.authentication.callerIdentity.field) {
        warnIn(`${scopeOf(where)}.identity`, 'CHK-MSG-IDENTITY-RESOLVEDBY-UNDECIDED',
          `${where}.identity: por HTTP la misma identidad se resuelve contra '${httpResolvedBy}' (varias credenciales por recurso), y por el broker no se dice contra qué — el generador la resolverá 1:1 contra la clave natural, y un emisor registrado con cualquier otra credencial no resolverá a nada. Declara identity.resolvedBy (el mismo, si el emisor se nombra igual que la credencial), o acepta el 1:1`
        );
      }
    }

    const mapping = sub.input ?? {};
    // DSL 2.16: un campo de la envoltura. Solo existe si la envoltura es la Keel —con `none` o
    // `wrapped` no hay metadata que estampe un emisor Keel—, y su tipo lo fija ella: el id y el
    // emisor son texto (el `eventId` viaja como cadena aunque su contenido sea un UUID) y el
    // instante un timestamp.
    const ENVELOPE_TYPES = { eventId: ['string'], source: ['string'], occurredAt: ['timestamp'] };
    for (const [inputField, payloadField] of Object.entries(mapping)) {
      if (String(payloadField).startsWith('metadata.')) {
        const metaField = payloadField.slice('metadata.'.length);
        if (envelopeOf(sub) !== 'keel') {
          error(
            'CHK-MSG-INPUT-ENVELOPE-FIELD',
            `${where}.input.${inputField}: lee '${payloadField}' y la envoltura del mensaje no es la Keel ` +
              `(contract.envelope: ${envelopeOf(sub)}) — no hay metadata de la que sacarlo; mapea un campo del payload`
          );
          continue;
        }
        const declared = inputFieldsOf(operations[sub.triggers]?.input)?.[inputField];
        const declaredType = domain.types?.[declared?.type]?.base ?? declared?.type;
        if (declared && !declared.list && declaredType && !ENVELOPE_TYPES[metaField].includes(declaredType)) {
          error(
            'CHK-MSG-INPUT-ENVELOPE-FIELD',
            `${where}.input.${inputField}: '${payloadField}' es de tipo ${ENVELOPE_TYPES[metaField][0]} en la envoltura y ` +
              `'${sub.triggers}' declara '${inputField}' como ${declared.type}`
          );
        }
        continue;
      }
      if (!payloadFields.has(payloadField)) {
        errors.push(`${where}.input.${inputField}: el campo '${payloadField}' no existe en el payload de la suscripción`);
      }
    }
    const opInput = inputFieldsOf(operations[sub.triggers].input);
    if (!opInput) continue;
    for (const inputField of Object.keys(mapping)) {
      if (!(inputField in opInput)) {
        errors.push(
          `${where}.input.${inputField}: la operación '${sub.triggers}' no declara ese campo en su input`
        );
      }
    }
    const covered = new Set(Object.keys(mapping));
    if (sub.identity) covered.add(sub.identity.field);
    const usedPayloadFields = new Set(Object.values(mapping));
    for (const [inputField, def] of Object.entries(opInput)) {
      if (covered.has(inputField)) continue;
      if (def?.generated === true || def?.computed !== undefined) continue;
      if (payloadFields.has(inputField)) {
        usedPayloadFields.add(inputField); // identidad por nombre
        continue;
      }
      if (def?.required === true) {
        errors.push(
          `${where}: el campo requerido '${inputField}' del input de '${sub.triggers}' no llega en el payload — declara el campo o mapéalo en input`
        );
      }
    }
    for (const field of payloadFields) {
      if (!usedPayloadFields.has(field)) {
        warn('CHK-MSG-PAYLOAD-FIELD-UNUSED', `${where}.payload.${field}: no alimenta ningún campo del input de '${sub.triggers}'`);
      }
    }
  }

  // http-clients: tipado de requests/responses y coherencia path ↔ pathParams.
  // (method↔path juntos, request→method, GET/DELETE sin body y retryOn sin 4xx los cubre ya el schema.)
  for (const [clientId, client] of Object.entries(httpClients?.clients ?? {})) {
    // El endpoint de tokens es la URL del entorno de referencia: lo que cambia por entorno ya
    // lo externaliza el generador en su variable. Un marcador (`${IDP_TOKEN_URL}`) llega tal
    // cual a la configuración local, nadie lo define y toda llamada saliente da 500 (corrida
    // order de prueba-gelsa: 33 de 38 escenarios en rojo en la primera pasada).
    const tokenUrl = client.auth?.tokenUrl;
    if (typeof tokenUrl === 'string' && !isAbsoluteHttpUrl(tokenUrl)) {
      warn(
        'CHK-HTTP-TOKENURL-PLACEHOLDER',
        `http-clients: clients.${clientId}.auth.tokenUrl: '${tokenUrl}' no es una URL absoluta http(s) — el generador la usa ` +
          `como valor por defecto de la configuración y ya la externaliza por variable de entorno. Escribe la URL del ` +
          `proveedor de identidad de referencia (la de producción o la de su documentación), no un marcador`
      );
    }
    for (const [callName, call] of Object.entries(client.calls ?? {})) {
      const where = `http-clients: clients.${clientId}.calls.${callName}`;
      httpCallKeys.add(`${clientId}|${callName}`);
      for (const section of ['pathParams', 'queryParams', 'headers', 'body']) {
        checkFieldMap(call.request?.[section], `${where}.request.${section}`, {
          allowWireName: true,
          // Una variable de ruta es un solo valor: no hay forma de interpolar una colección.
          listRejection:
            section === 'pathParams' ? 'list no es válido en pathParams: una variable de ruta es un solo valor' : null
        });
      }
      checkFieldMap(call.response?.fields, `${where}.response.fields`, { allowWireName: true });

      if (call.path) {
        const pathVars = [...call.path.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((m) => m[1]);
        const declared = Object.keys(call.request?.pathParams ?? {});
        if (call.request?.pathParams) {
          for (const variable of pathVars) {
            if (!declared.includes(variable)) {
              errors.push(`${where}.request.pathParams: la variable '{${variable}}' de path no está declarada`);
            }
          }
        } else if (pathVars.length > 0) {
          warn('CHK-HTTP-PATH-NO-PARAMS',
            `${where}: path con variables {…} sin request.pathParams — el generador no podrá tipar los parámetros`
          );
        }
        for (const param of declared) {
          if (!pathVars.includes(param)) {
            errors.push(`${where}.request.pathParams.${param}: no aparece como '{${param}}' en path`);
          }
        }
      } else if (call.request || call.response) {
        warn('CHK-HTTP-TYPED-NO-ROUTE',
          `${where}: declara request/response tipados pero no method+path — el generador seguirá parseando la prosa del contract`
        );
      }

      // Sin presupuesto de latencia declarado, el que manda es el del cliente HTTP del
      // generador, que es infinito o arbitrario según la librería. No hay diseño
      // legítimo que lo quiera así: una llamada saliente sin tope convierte la lentitud
      // del proveedor en lentitud nuestra, y con una transacción abierta delante, en
      // conexiones retenidas. Es además el dato del que cuelgan el retry y el breaker.
      if (call.timeoutMs === undefined) {
        warnIn(
          scopeOf(where),
          'CHK-HTTP-NO-TIMEOUT',
          `${where}: no declara 'timeoutMs' — sin tope, la llamada espera lo que el proveedor tarde y el generador no tiene presupuesto del que derivar el retry ni el circuit breaker. Aviso y no error porque el valor sale del negocio (cuánto puede esperar quien llama), no de una regla`
        );
      }
      if (call.circuitBreaker && !call.fallback) {
        warnIn(scopeOf(where), 'CHK-HTTP-BREAKER-NO-FALLBACK', `${where}: circuitBreaker sin fallback — define qué hace el servicio con el circuito abierto`);
      }

      // Reintentar una escritura ajena la ejecuta dos veces al otro lado. Nuestra
      // `idempotency` de use-cases protege de que un cliente nos repita a nosotros;
      // no protege de que nosotros repitamos al proveedor, y un timeout no dice si
      // el trabajo se hizo. Es además la deuda que las compensaciones intentan
      // arreglar después, cuando ya hay dos cobros. GET es seguro por definición.
      const unsafe = call.method && !['GET'].includes(call.method);
      if (call.retry && (call.retry.maxAttempts ?? 1) > 1 && unsafe && !call.idempotency) {
        warnIn(scopeOf(where), 'CHK-HTTP-RETRY-UNSAFE',
          `${where}: reintenta un ${call.method} sin declarar 'idempotency' — cada reintento vuelve a ejecutar el ` +
            `trabajo en el proveedor, y un timeout no distingue "no llegó" de "llegó y se hizo". Declara la clave que ` +
            `le mandas (idempotency.keyFrom) o, si el proveedor no la honra, deja escrito en 'contract' que reintentar ` +
            `duplica`
        );
      }
      // Al revés: prometer una clave sin decir cómo se llama la cabecera es del
      // schema; prometerla sin reintentos ni circuito no es un error, pero sí un
      // dato del contrato del proveedor que conviene que se lea.
      if (call.idempotency && call.method === 'GET') {
        warn('CHK-HTTP-IDEMPOTENCY-ON-GET',
          `${where}: 'idempotency' en un GET no aporta nada — una lectura repetida no duplica ningún efecto`
        );
      }
    }
  }

  // dependencies: la capa de síntesis — solo referencia a las demás, nunca las redeclara.
  // Todo el bloque (incluidas las reglas inversas del final) va dentro de este if: un diseño
  // que no declara la capa no puede ganar avisos nuevos.
  if (dependencies) {
    const subscriptions = messaging?.subscriptions ?? {};
    const replicaEntities = new Map(); // entidad → primer need que la replica

    // `exposedAs` dice que el dato ajeno, además de servir para DECIDIR, viaja en la
    // salida de las operaciones que lo usan. Es el hermano de `embed` para datos que
    // no están en nuestra base, y se valida por lo mismo: que quepa donde dice que va.
    //
    // Sin este campo el dato se pedía, atravesaba el anticorrupción y se descartaba, y
    // no había forma de expresar otra cosa —la forma `{entity: X}` de un payload no
    // admite campos extra—. Tres diseños llegaron a producción así.
    const checkExposedAs = (spec, where) => {
      const field = spec.exposedAs;
      for (const opName of spec.usedBy ?? []) {
        const op = operations[opName];
        if (!op) continue; // el usedBy roto ya lo reporta su propia regla

        // Sin salida no hay dónde aterrizar, y el diseño se está contradiciendo:
        // declara que el dato se devuelve por una operación que no devuelve nada.
        if (op.output === 'void' || op.output == null) {
          errors.push(
            `${where}.exposedAs: '${opName}' no devuelve nada (output: void), así que el dato no tiene dónde viajar`
          );
          continue;
        }

        // Colisión con la entidad que se proyecta: el DTO tendría dos campos con el
        // mismo nombre, y el que gana lo decide el orden en que se generan.
        const entityName = op.output.entity;
        const entity = entityName ? domain.entities?.[entityName] : null;
        if (entity && (entity.fields?.[field] || entity.relations?.[field])) {
          errors.push(
            `${where}.exposedAs '${field}': '${entityName}' ya declara un campo o relación con ese nombre (output de '${opName}')`
          );
        }
        // Y con los campos que el propio payload declara a mano.
        if (op.output.fields?.[field]) {
          errors.push(
            `${where}.exposedAs '${field}': el output de '${opName}' ya declara un campo con ese nombre`
          );
        }

        // Una llamada al proveedor POR ELEMENTO. No es un error —el diseño puede
        // asumirlo a sabiendas— pero casi nunca es lo que se quiere, y el propio DSL
        // ofrece la salida: `replicated` mantiene la copia local y la lectura del
        // listado no sale del proceso. Es la misma clase de señal que la asimetría de
        // proyección de `embed`: no hace falta un escenario para verla, basta con
        // cruzar dos declaraciones del diseño.
        if (spec.strategy === 'on-demand' && (op.output.list || op.output.paginated)) {
          warnIn(`${scopeOf(where)}.exposedAs`, 'CHK-DEPS-EXPOSED-ON-DEMAND-LIST',
            `${where}.exposedAs: '${opName}' devuelve varios elementos y la estrategia es on-demand, así que el proveedor recibe una llamada por elemento — si el dato se expone en un listado, la estrategia que lo evita es 'replicated'`
          );
        }
      }
    };

    // Una réplica es una entidad de dominio que hay que guardar: sin persistence no hay dónde.
    // Como el per-aggregate de persistence, es error también con --wip.
    const checkReplica = (replica, need, where) => {
      const entityName = replica.entity;
      const entity = domain.entities?.[entityName];
      if (!entity) {
        errors.push(`${where}.replica.entity: la entidad '${entityName}' no existe en domain: entities`);
      } else if (!(replica.keyField in (entity.fields ?? {}))) {
        errors.push(
          `${where}.replica.keyField: el campo '${replica.keyField}' no existe en la entidad '${entityName}'`
        );
      } else if (entity.fields[replica.keyField]?.unique !== true) {
        warn('CHK-DEPS-REPLICA-KEY-NOT-UNIQUE',
          `${where}.replica.keyField: '${replica.keyField}' no es unique en '${entityName}' — la copia podría duplicarse ante reentregas`
        );
      }

      if (!persistence) {
        errors.push(`${where}.replica: una copia local exige capa persistence (no hay dónde guardarla)`);
      } else if (entity && !(entityName in (persistence.entities ?? {}))) {
        warn('CHK-DEPS-REPLICA-UNPERSISTED',
          `${where}.replica.entity: '${entityName}' no aparece en persistence: entities — la copia local no se persistiría`
        );
      }

      if (entityName) {
        if (replicaEntities.has(entityName)) {
          warn('CHK-DEPS-REPLICA-DUPLICATED',
            `${where}.replica.entity: '${entityName}' ya la replica el need '${replicaEntities.get(entityName)}'`
          );
        } else {
          replicaEntities.set(entityName, need);
        }
      }
    };

    // Una llamada saliente citada por un need (fetchedFrom) o por una activación (via).
    // Citarla es lo que justifica que el cliente exista: alimenta usedHttpCalls.
    const checkHttpCallRef = (ref, where) => {
      const { client, call } = ref;
      usedHttpCalls.add(client);
      if (!httpClients) {
        if (wip) {
          pending.push(`${where}: el cliente '${client}' está pendiente de definir en http-clients`);
        } else {
          errors.push(`${where}: el cliente '${client}' no está en http-clients: clients (no hay capa http-clients)`);
        }
      } else if (!(client in (httpClients.clients ?? {}))) {
        errors.push(`${where}: el cliente '${client}' no está en http-clients: clients`);
      } else if (!httpCallKeys.has(`${client}|${call}`)) {
        errors.push(`${where}: la llamada '${call}' no existe en http-clients: clients.${client}.calls`);
      }
    };

    // Un error de negocio citado por un need (onMiss) o por una activación (onFailure):
    // el generador solo lo genera si alguna operación lo declaró en su catálogo.
    const checkDeclaredError = (code, where, ops, opsField) => {
      if (!code) return;
      if (!declaredErrorCodes.has(code)) {
        errors.push(`${where}: el código '${code}' no lo declara ninguna operación de use-cases`);
      } else if (!(ops ?? []).some((opName) => errorCodesByOp.get(opName)?.has(code))) {
        warn('CHK-DEPS-ERROR-NOT-IN-OPS', `${where}: '${code}' no lo declara ninguna de las operaciones de ${opsField}`);
      }
    };

    // Un evento consumido del proveedor: existe como suscripción y su source concuerda.
    // `anySource`: si el evento consumido puede venir legítimamente de un servicio
    // distinto del proveedor. Los dos sitios que llaman aquí no quieren lo mismo, y la
    // asimetría es de fondo:
    //
    //   - `replica.fedBy` → NO. Una copia de un proveedor se alimenta de SUS eventos; que
    //     la alimente un tercero es casi siempre un error de referencia.
    //   - `compensations.onEvent` → SÍ. Que el fallo lo publique un tercero es la forma
    //     más común de saga —encargamos stock a inventory y lo que falla después es el
    //     pago, en payments— y avisar ahí empuja al diseño equivocado: la salida obvia
    //     para quitarse el aviso es mover la suscripción al proveedor, que es justo lo que
    //     no hay que hacer (quien encarga el trabajo es quien lo deshace). Lo que SÍ hay
    //     que comprobar en ese caso ya lo cubre la regla del alcance al proveedor, más
    //     abajo: sin evento suyo, el proveedor sigue creyendo que su encargo está en pie,
    //     así que exige la activación de vuelta.
    const checkConsumedEvent = (event, where, depName, label, { anySource = false } = {}) => {
      if (!consumedEvents.has(event)) {
        if (!messaging && wip) {
          pending.push(`${where}: el evento '${event}' está pendiente de definir en messaging: subscriptions`);
        } else {
          errors.push(
            `${where}: el evento '${event}' no está en messaging: subscriptions` +
              (messaging ? '' : ' (no hay capa messaging)')
          );
        }
        return;
      }
      const source = subscriptions[event]?.source;
      if (!anySource && source && source !== depName) {
        warn('CHK-DEPS-SOURCE-MISMATCH',
          `${where}: la ${label} '${event}' declara source '${source}', distinto de la dependencia '${depName}'`
        );
      }
    };

    for (const [depName, dep] of Object.entries(dependencies.dependencies ?? {})) {
      for (const [need, spec] of Object.entries(dep.needs ?? {})) {
        const where = `dependencies: ${depName}.needs.${need}`;

        for (const opName of spec.usedBy ?? []) {
          if (!operationNames.has(opName)) {
            errors.push(`${where}.usedBy: la operación '${opName}' no existe en use-cases`);
          }
        }

        if (spec.exposedAs) {
          checkExposedAs(spec, where);
        }

        if (spec.fetchedFrom) {
          checkHttpCallRef(spec.fetchedFrom, `${where}.fetchedFrom`);

          // Qué ve el cliente cuando el proveedor no contesta. Es la mitad que le
          // faltaba a esta capa: la activación lo declara en `onFailure` y la réplica
          // en `onMiss`, pero el dato que se PIDE al proveedor no tenía dónde, así que
          // la respuesta acababa en la prosa del `fallback` de la llamada — capa
          // técnica, y prosa que ningún generador puede aplicar. Aviso y no error
          // porque el diseño sigue siendo legible sin ello; lo que no queda es
          // construible sin que alguien invente la política.
          if (!spec.onUnavailable) {
            const call = `${spec.fetchedFrom.client}.${spec.fetchedFrom.call}`;
            warnIn(
              scopeOf(where),
              'CHK-DEPS-NEED-NO-ONUNAVAILABLE',
              `${where}: no declara 'onUnavailable': si ${call} falla, el diseño no dice qué ve el cliente ` +
                `—fallar con un error propio, degradar, o servir el último valor conocido con su edad máxima—. ` +
                `El 'fallback' de la llamada es prosa en la capa técnica: describe el mecanismo, no la política, ` +
                `y quien construya elegirá por su cuenta`
            );
          } else {
            // Mismo trato que `onMiss.error` y `onFailure.error`: el generador lanza esa
            // excepción y solo existe si alguna operación la declaró en su catálogo.
            checkDeclaredError(spec.onUnavailable.error, `${where}.onUnavailable.error`, spec.usedBy, 'usedBy');
          }
        }

        if (spec.replica) {
          checkReplica(spec.replica, need, where);
          for (const event of spec.replica.fedBy ?? []) {
            checkConsumedEvent(event, `${where}.replica.fedBy`, depName, 'suscripción');
          }

          // Que el error exista es error duro: el generador lanza esa excepción y solo
          // la genera si alguna operación la declaró en su catálogo.
          checkDeclaredError(spec.replica.onMiss?.error, `${where}.replica.onMiss.error`, spec.usedBy, 'usedBy');
        }
      }

      // Activaciones: la otra forma de depender. Se le pide trabajo al proveedor, así que
      // lo que se comprueba no es de dónde se lee un dato, sino que el canal por el que se
      // le pide exista de verdad y que la operación propia sepa qué hacer si no sale.
      for (const [action, spec] of Object.entries(dep.activations ?? {})) {
        const where = `dependencies: ${depName}.activations.${action}`;

        for (const opName of spec.triggeredBy ?? []) {
          if (!operationNames.has(opName)) {
            errors.push(`${where}.triggeredBy: la operación '${opName}' no existe en use-cases`);
          }
        }

        const via = spec.via ?? {};
        if (via.client) {
          checkHttpCallRef(via, `${where}.via`);
        } else if (via.publishes) {
          if (!publishedEvents.has(via.publishes)) {
            if (!messaging && wip) {
              pending.push(`${where}.via: el evento '${via.publishes}' está pendiente de definir en messaging: publishing`);
            } else {
              errors.push(
                `${where}.via: el evento '${via.publishes}' no está en messaging: publishing.events` +
                  (messaging ? '' : ' (no hay capa messaging)')
              );
            }
          }
          // Encargar trabajo publicando se apoya en que el evento salga sí o sí: por eso el
          // schema prohíbe `onFailure` en esta rama —no hay fallo que capturar— y por eso no
          // hay reintento que declarar. Pero esa garantía no la da publicar, la da el outbox:
          // con `best-effort` el evento se manda y punto, y si el broker no está el encargo se
          // pierde sin dejar rastro ni aquí ni en el proveedor. Y no hay compensación que
          // valga para un trabajo que nunca llegó a encargarse: no hay nada que deshacer y
          // nadie que publique el fallo. Es el único sitio donde `reliability` deja de ser una
          // preferencia de entrega y pasa a sostener una dependencia.
          if (publishedEvents.has(via.publishes) && (messaging?.publishing?.reliability ?? 'best-effort') !== 'outbox') {
            warnIn(`${scopeOf(where)}.via`, 'CHK-DEPS-PUBLISH-WITHOUT-OUTBOX',
              `${where}.via: el encargo a '${depName}' viaja publicando '${via.publishes}', pero messaging declara ` +
                `reliability: ${messaging?.publishing?.reliability ?? 'best-effort'} — si el broker no está en ese instante ` +
                `el encargo se pierde en silencio, y no hay compensación posible de un trabajo que nunca se pidió. ` +
                `Declara publishing.reliability: outbox`
            );
          }
          // Publicar no devuelve resultado: si la operación necesita el desenlace para
          // continuar, el canal tiene que ser síncrono. Es una contradicción del diseño,
          // no una preferencia de implementación.
          if (spec.awaits === 'outcome') {
            errors.push(
              `${where}.awaits: 'outcome' exige un canal síncrono — publicar '${via.publishes}' no devuelve el resultado del trabajo`
            );
          }
        }

        checkDeclaredError(spec.onFailure?.error, `${where}.onFailure.error`, spec.triggeredBy, 'triggeredBy');

        // `awaits: outcome` dice que la operación espera el RESULTADO del trabajo, no solo que
        // la llamada salga. Cuando la respuesta trae un booleano, ese booleano ES el resultado
        // —y el diseño no dice qué significa el `false`—. `onFailure` no lo cubre: gobierna que
        // la llamada FALLE, y una respuesta 200 con `{ cancelled: false }` no es un fallo.
        //
        // Sin esa decisión, quien construya elige: en la corrida de `stock-reservation` del
        // 2026-09-20 el agente liberó la reserva igualmente y dejó un WARN «por analogía con el
        // fallback», que es una regla de negocio inventada en tiempo de generación. Y no hay
        // default seguro: tratarlo como éxito da por hecho un efecto que el proveedor niega, y
        // tratarlo como fallo puede bloquear un flujo que debía seguir.
        //
        // Obligación y no aviso, por eso mismo. Se acota al BOOLEANO a propósito: ahí el campo
        // es el desenlace por construcción. Un `recordId` es un valor de vuelta, no un
        // desenlace, y acusar a esa forma sería pedir que el diseño decida algo que no tiene.
        if (spec.awaits === 'outcome' && via.client) {
          const call = httpClients?.clients?.[via.client]?.calls?.[via.call];
          const banderas = Object.entries(call?.response?.fields ?? {})
            .filter(([, field]) => field?.type === 'boolean')
            .map(([fieldName]) => fieldName);
          if (banderas.length > 0) {
            obligation(
              'OBL-OUTCOME-NEGATIVE-UNDECIDED',
              'dependencies',
              `${depName}.activations.${action} declara awaits: outcome y ${via.client}.${via.call} devuelve ` +
                `${banderas.join(', ')} — un booleano que ES el desenlace. El diseño no dice qué pasa cuando vale ` +
                `false: no es un fallo de la llamada (responde 200), así que onFailure no lo gobierna y quien ` +
                `construya tiene que inventar la regla. Declara un code en los errors de ` +
                `${(spec.triggeredBy ?? []).join(', ') || 'la operación que la dispara'}, o acepta por escrito que el ` +
                `caso negativo se trata como el fallback`
            );
          }
        }

        // La reconciliación es un barrido, no una reacción: si no corre sola, no
        // corre. Una operación sin `schedule` que se declare aquí es una promesa
        // que nadie cumple — y justo la que se cumple sola cuando todo va bien.
        if (spec.reconciledBy) {
          // Cuánto silencio se tolera. El barrido no puede escribirse sin este número, así
          // que no declararlo no lo elimina: lo traslada a quien construya, y ahí queda
          // fuera del diseño y de su revisión. Los dos lados duelen —por debajo el barrido
          // insiste antes de que al proveedor le haya dado tiempo a contestar, y cada
          // insistencia es trabajo repetido contra él; por encima, un encargo perdido tarda
          // de más en detectarse— y cuál es el correcto depende del proveedor, que es justo
          // lo que el diseñador sabe y el generador no.
          if (spec.unansweredAfterSeconds == null && !spec.unansweredAfter) {
            warnIn(`${scopeOf(where)}.reconciledBy`, 'CHK-DEPS-NO-UNANSWERED-AFTER',
              `${where}.reconciledBy: no declara 'unansweredAfterSeconds' (ni 'unansweredAfter'), así que el diseño no dice cuánto ` +
                `silencio de ${depName} se tolera antes de volver a insistir. El barrido necesita ese umbral para ` +
                `elegir candidatos: sin declararlo lo fija quien construya, y deja de ser una decisión revisable`
            );
          }
          // El umbral enlazado a un parámetro del servicio (DSL 2.33): que exista y sea un entero, como stalledAfter.
          const unansweredLink = spec.unansweredAfter;
          if (unansweredLink && manifest) {
            const parameter = manifest.parameters?.[unansweredLink.parameter];
            if (!parameter) {
              error('CHK-DEPS-UNANSWERED-AFTER-INVALID',
                `${where}.unansweredAfter: nombra el parámetro '${unansweredLink.parameter}', que service.keel.yaml § parameters no declara`);
            } else if (parameter.type !== 'int') {
              error('CHK-DEPS-UNANSWERED-AFTER-INVALID',
                `${where}.unansweredAfter: el parámetro '${unansweredLink.parameter}' es de tipo ${parameter.type}, y un umbral es un número entero de ${unansweredLink.unit}`);
            }
          }
          // Dos fuentes para el mismo umbral (corrida order de prueba-gelsa, D2): la activación fija segundos y una regla
          // del barrido mide la MISMA marca contra un parámetro del servicio. El agente lee uno de los dos y el otro queda
          // como configuración muerta. La señal es mecánica: la regla nombra la marca y un parámetro int.
          if (spec.unansweredAfterSeconds != null && spec.awaitingSince && manifest) {
            const integers = Object.entries(manifest.parameters ?? {}).filter(([, p]) => p?.type === 'int').map(([n]) => n);
            const names = (text, name) => new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(text);
            const duplicated = (operations[spec.reconciledBy]?.rules ?? [])
              .map(String)
              .filter((rule) => names(rule, spec.awaitingSince))
              .map((rule) => integers.find((n) => names(rule, n)))
              .find(Boolean);
            if (duplicated) {
              warn('CHK-DEPS-UNANSWERED-DUPLICATES-PARAMETER',
                `${where}: declara unansweredAfterSeconds: ${spec.unansweredAfterSeconds} y una regla de '${spec.reconciledBy}' mide ` +
                  `${spec.awaitingSince} contra el parámetro '${duplicated}': dos umbrales para la misma espera, y quien construya ` +
                  `solo puede leer uno. Enlaza el parámetro con unansweredAfter: { parameter: ${duplicated}, unit: … } en vez de los segundos`);
            }
          }
          const sweeper = operations[spec.reconciledBy];
          if (!sweeper) {
            errors.push(`${where}.reconciledBy: la operación '${spec.reconciledBy}' no existe en use-cases`);
          } else if (!sweeper.schedule) {
            errors.push(
              `${where}.reconciledBy: '${spec.reconciledBy}' no declara 'schedule' — la reconciliación detecta lo que ` +
                `NO ha pasado (un desenlace que no llegó), así que nada la dispara salvo el reloj`
            );
          } else if (sweeper.kind === 'query') {
            errors.push(
              `${where}.reconciledBy: '${spec.reconciledBy}' es kind: query — reconciliar es corregir el estado, no leerlo`
            );
          } else {
            // Hasta aquí solo se ha comprobado la FORMA del barrido: que exista, que lo
            // dispare el reloj y que no sea una lectura. Falta lo que lo hace un barrido
            // de ESTO: un `schedule` que no toca nada de esta activación cumple las tres
            // condiciones y no reconcilia nada — y como es la pata del silencio, nadie se
            // entera nunca. Son las MISMAS dos salidas que §3.11 le pregunta al diseñador
            // —«¿qué hace con lo que encuentra: reintentar el encargo o compensarlo?»— más
            // la de rendirse, y basta con una:
            //
            //   - mueve el lifecycle de alguna entidad que dejó esperando el encargo
            //     (se rinde y la saca de ahí), o
            //   - encarga algo a ESTE MISMO proveedor: reintentar el encargo (aparece en
            //     el `triggeredBy` de esta activación) o compensarlo (en el de la
            //     activación de vuelta). Las dos son un `triggeredBy` de la dependencia,
            //     y por eso no se distinguen aquí: distinguirlas obligaría a adivinar
            //     cuál de las activaciones deshace a cuál, que es lo que `undoes` declara
            //     en `compensations` y no en este lado.
            //
            // Sin ninguna de las dos, el generador tampoco tiene por dónde: `triggeredBy`
            // y `transitions` son el único enlace del DSL entre una operación y lo que
            // hace, así que el stub del barrido nace sin cliente que llamar ni estado que
            // mover. Aviso y no error: el desenlace puede ser solo avisar a un operador,
            // pero entonces se dice, no se deja implícito.
            const waiting = new Set(
              (spec.triggeredBy ?? [])
                .flatMap((name) => operations[name]?.transitions ?? [])
                .map((transition) => transition.entity)
            );
            // Antes que el enlace, el requisito. Reconciliar es barrer lo que se quedó
            // ESPERANDO, así que hace falta un estado del lifecycle que signifique eso —y
            // lo crea la operación que encarga, moviendo la entidad al pedir el trabajo—.
            // Si ninguna de las que disparan esta activación mueve ningún lifecycle, no
            // hay nada parado que encontrar: el barrido correría cada N minutos sobre una
            // consulta que no puede escribirse. Va aparte del enlace de abajo porque un
            // barrido que reencarga lo enmascara: cumpliría esa comprobación y seguiría
            // sin tener qué barrer.
            if (waiting.size === 0) {
              warn('CHK-DEPS-RECONCILE-NO-WAIT-STATE',
                `${where}.reconciledBy: ninguna de las operaciones que encargan '${action}' mueve el lifecycle de nada, ` +
                  `así que no hay un estado que signifique «esperando» y el barrido no tiene qué buscar. Reconciliar es ` +
                  `sacar de la espera lo que se quedó ahí: o la operación que encarga deja la entidad en ese estado ` +
                  `—declarando su 'transitions'— o, si el desenlace se conoce en el acto, lo que sobra es 'reconciledBy'`
              );
            } else {
              // La marca temporal: qué campo dice DESDE CUÁNDO. El estado dice que espera,
              // no cuánto lleva, y `status = 'awaitingStock'` incluye lo que empezó hace
              // tres segundos. El schema ya exige declararla junto a `reconciledBy`; lo que
              // no puede comprobar es que el campo exista, que sea una marca de tiempo y
              // que la estampe la operación que encarga y no otra cosa. Las dos primeras se
              // comprueban aquí; la tercera es semántica y se queda en /keel-validate.
              // Y una tercera, que ninguna corrida había echado de menos: que la marca
              // sea OBSERVABLE. El barrido depende de ella, pero si ninguna salida la
              // proyecta, ningún escenario de caja negra puede afirmar que se estampó —y
              // estamparla mal es el fallo que el propio schema describe como «el que pasa
              // las pruebas y no se acaba nunca en producción»—. Lo destapó la corrida de
              // `stock-reservation`: su `reserveStockAwaitingSince` está en el
              // `output.exclude` de las tres operaciones, así que FL-RES-002 no podía
              // afirmar el estampado y la única red que quedaba era estática.
              //
              // Aviso y no error: no exponer una marca interna es una decisión legítima —el
              // contrato público no tiene por qué enseñarla—. Lo que no es legítimo es no
              // saber que, al ocultarla, se renuncia a comprobarla desde fuera.
              for (const waitingEntity of waiting) {
                const proyectada = Object.entries(operations).some(([, op]) => {
                  const output = op.output;
                  if (!output || output === 'void' || output.entity !== waitingEntity) return false;
                  return !(output.exclude ?? []).includes(spec.awaitingSince);
                });
                if (!proyectada) {
                  warnIn(
                    `${scopeOf(where)}.awaitingSince`,
                    'CHK-DEPS-CLOCK-NOT-OBSERVABLE',
                    `${where}.awaitingSince: '${spec.awaitingSince}' es la marca de la que depende el barrido, y ninguna ` +
                      `salida de ${waitingEntity} la proyecta —o no hay ninguna, o todas la excluyen—. Ningún escenario de ` +
                      `caja negra podrá afirmar que se estampó al encargar, así que un estampado incorrecto (la marca que ` +
                      `rejuvenece, la que se pone antes de tiempo) no lo caza nadie más que un gate estático. Proyéctala en ` +
                      `alguna operación, o cuenta con que esa mitad queda sin comprobar`
                  );
                }
                const field = domain.entities?.[waitingEntity]?.fields?.[spec.awaitingSince];
                if (!field) {
                  errors.push(
                    `${where}.awaitingSince: '${spec.awaitingSince}' no es un campo de ${waitingEntity}, que es la ` +
                      `entidad que este encargo deja esperando. Es la marca de CUÁNDO empezó la espera, y sin ella el ` +
                      `umbral no se puede aplicar a nada: el barrido no sabría distinguir lo que lleva atascado una ` +
                      `hora de lo que entró hace tres segundos`
                  );
                  continue;
                }
                if (field.type !== 'timestamp') {
                  errors.push(
                    `${where}.awaitingSince: '${spec.awaitingSince}' es ${field.type}, y la marca de la espera tiene ` +
                      `que ser timestamp — el barrido la compara contra 'ahora menos el umbral'`
                  );
                  continue;
                }
                // Y los dos campos que el método ya señala como marca equivocada, que
                // fallan de formas distintas y por eso no reciben el mismo trato.
                //
                // `updatedAt` gestionado por la auditoría REJUVENECE con cualquier otra
                // escritura, así que la entidad se vuelve invisible al barrido para
                // siempre. No da error, no da log y pasa todas las pruebas —donde nada más
                // toca la entidad—, que es el perfil exacto de un fallo que solo aparece en
                // producción y no se acaba nunca. Error, porque no hay lectura legítima: si
                // la auditoría lo escribe, no es la marca de ESTA espera.
                // Sin capa persistence no hay auditoría que gestione nada: el default 'all'
                // solo aplica cuando la capa existe y no dice otra cosa.
                const auditedTimestamps = persistence ? (persistence.audit?.timestamps ?? 'all') : 'none';
                if (spec.awaitingSince === 'updatedAt' && auditedTimestamps !== 'none') {
                  errors.push(
                    `${where}.awaitingSince: 'updatedAt' lo gestiona la auditoría (persistence.audit.timestamps: ` +
                      `${auditedTimestamps}), así que se reescribe en CADA escritura de ${waitingEntity}. Una marca que ` +
                      `rejuvenece deja la entidad invisible al barrido para siempre, y no lo delata nada. Declara un ` +
                      `campo propio que estampe la operación que encarga y que no toque nadie más — la convención es ` +
                      `<activacion>AwaitingSince`
                  );
                  continue;
                }
                // `createdAt` no rejuvenece: dice cuándo NACIÓ la entidad. Es la marca
                // correcta solo si entra en la espera al crearse, y eso el diseñador lo
                // sabe y esta validación no. Aviso, con el caso que lo rompe.
                if (spec.awaitingSince === 'createdAt') {
                  warnIn(`${scopeOf(where)}.awaitingSince`, 'CHK-DEPS-AWAITING-CREATEDAT',
                    `${where}.awaitingSince: 'createdAt' es cuándo nació ${waitingEntity}, no cuándo entró en la espera. ` +
                      `Solo vale si las dos cosas ocurren a la vez; si la entidad se crea antes y el encargo se hace ` +
                      `después —minutos u horas—, el barrido mide desde el nacimiento y da por atascado un encargo ` +
                      `recién hecho. La marca segura es un campo propio que estampe la operación que encarga`
                  );
                }
              }

              // Y con el estado de espera ya declarado, el enlace: qué hace el barrido con
              // lo que encuentra.
              const movesWaiting = (sweeper.transitions ?? []).some((transition) => waiting.has(transition.entity));
              const encargaAlProveedor = Object.values(dep.activations ?? {}).some((activation) =>
                (activation.triggeredBy ?? []).includes(spec.reconciledBy)
              );
              if (!movesWaiting && !encargaAlProveedor) {
                warn('CHK-DEPS-RECONCILE-UNLINKED',
                  `${where}.reconciledBy: '${spec.reconciledBy}' corre por el reloj, pero nada en el diseño lo enlaza con ` +
                    `lo que tiene que reconciliar: no declara ninguna transición sobre ${[...waiting].join(', ')} —las ` +
                    `entidades que este encargo dejó esperando— ni aparece en el triggeredBy de ninguna activación de ` +
                    `'${depName}' para reintentar el encargo o compensarlo. Un barrido que no toca lo que barre pasa esta ` +
                    `validación y no reconcilia nada, y es justo el camino que nadie ejercita: declara la transición de ` +
                    `salida, el reintento del encargo o la activación de vuelta`
                );
              }

              // Y lo que cuesta barrer. La consulta del barrido filtra por el estado de
              // espera y corre cada N minutos EN CADA RÉPLICA; sin un índice que empiece
              // por ese campo es un recorrido completo de la tabla, repetido para siempre.
              // No lo delata nada —el barrido es correcto, solo caro— y a escala se lleva
              // por delante la caché de la base que sirve al camino feliz, así que el
              // síntoma aparece lejos de la causa. Es lo único de este bloque que el
              // diseño puede cerrar por sí solo: el campo lo nombra el lifecycle y el
              // índice se declara en persistence.
              //
              // «Que EMPIECE por el campo» y no «que lo contenga»: un índice (customerId,
              // status) no sirve para filtrar por status. Aviso y no error —un índice no
              // es corrección— y redactado como el hecho que es, porque un orden distinto
              // puede ser deliberado.
              for (const waitingEntity of waiting) {
                // `persistence` puede no estar declarada (no es capa requerida): sin ella
                // no hay tabla de la que hablar, y el aviso no aplica.
                const stored = persistence?.entities?.[waitingEntity];
                const stateField = domain.entities?.[waitingEntity]?.lifecycle?.field;
                if (!stored || stored.persisted === false || !stateField) continue;
                if ((stored.indexes ?? []).some((index) => index[0] === stateField)) continue;
                warnIn(`persistence.entities.${waitingEntity}.indexes`, 'CHK-DEPS-RECONCILE-NO-INDEX',
                  `${where}.reconciledBy: el barrido '${spec.reconciledBy}' busca ${waitingEntity} por su estado de espera, ` +
                    `pero ningún índice de persistence.entities.${waitingEntity} empieza por '${stateField}' — esa consulta ` +
                    `recorre la tabla entera cada vez que corre el schedule, y en cada réplica. Nada más lo va a señalar: ` +
                    `el barrido sigue siendo correcto, solo caro. Declara ` +
                    `persistence.entities.${waitingEntity}.indexes: [[${stateField}, ${spec.awaitingSince}]]`
                );
              }
            }
          }
        }
      }

      // Compensaciones. Hasta aquí solo se comprobaba que las referencias existieran, que
      // es tratarlas como un hecho de topología. Pero una compensación es el punto del
      // diseño donde un fallo silencioso cuesta más caro: se ejecuta ante un evento de
      // fallo, por un canal at-least-once, y deshace trabajo real. Aplicarla dos veces
      // libera el stock dos veces o reembolsa dos veces, y dejar la entidad propia en el
      // estado que le puso el trabajo que se acaba de deshacer es una inconsistencia que
      // ninguna otra capa ve.
      const activationNames = new Set(Object.keys(dep.activations ?? {}));
      for (const [index, compensation] of (dep.compensations ?? []).entries()) {
        const where = `dependencies: ${depName}.compensations[${index}]`;
        // anySource: el fallo que dispara una compensación lo puede publicar el proveedor
        // (ya sabe que su trabajo no vale) o un tercero (no lo sabe, y hay que decírselo).
        // Las dos son formas legítimas y se distinguen más abajo, no aquí.
        checkConsumedEvent(compensation.onEvent, where, depName, 'suscripción', { anySource: true });
        if (compensation.undoes && !activationNames.has(compensation.undoes)) {
          errors.push(`${where}.undoes: la activación '${compensation.undoes}' no existe en ${depName}.activations`);
        }
        // Sin `undoes` el par hacer/deshacer no es verificable: nada puede contrastar que la
        // compensación devuelva el estado que movió el trabajo encargado, ni saber qué encargo
        // se queda sin deshacer si esta compensación desaparece. Y no es una comprobación
        // menos: su ausencia apaga en cascada las CUATRO reglas que hacen que una compensación
        // sea algo más que una suscripción con buen nombre. Un aviso que desactiva media
        // sección de validación no está proporcionado al daño, así que es error mientras haya
        // activaciones — sin ellas, lo que se deshace es otra cosa y el campo no tendría a qué
        // apuntar.
        if (!compensation.undoes && activationNames.size > 0) {
          errors.push(
            `${where}: no declara 'undoes' habiendo activaciones en '${depName}' (${[...activationNames].join(', ')}) — ` +
              `sin él el par hacer/deshacer no es verificable y quedan sin evaluar las cuatro comprobaciones que dependen ` +
              `de saber qué encargo se deshace: el estado de vuelta, el alcance al proveedor, la reconciliación del ` +
              `desenlace silencioso y la saga incompleta. Declara cuál de esas activaciones deshace`
          );
        }

        // Los tres escenarios obligatorios. La regla la escribe docs/validation-scenarios.md
        // § Reglas de cobertura, pero hasta ahora vivía solo ahí: el documento es prosa y
        // el gate conductual del generador puntúa lo declarado contra lo ejercitado, así
        // que una compensación sin escenario de reentrega salía verde por los dos lados —
        // el diseño no lo exigía y el generador no lo echaba de menos. Y es exactamente el
        // camino que menos se prueba a mano: solo se ejecuta cuando algo ya salió mal.
        if (scenarios !== null) {
          const mentions = scenariosMentioning(compensation.onEvent);
          if (mentions.length === 0) {
            warn('CHK-SCEN-COMPENSATION-UNCOVERED',
              `${where}: no encuentro ningún escenario de validation-scenarios.md que mencione '${compensation.onEvent}' — ` +
                `una compensación necesita tres: el efecto completo (llega el evento, el trabajo se deshace y el estado ` +
                `propio vuelve, leído por la API), la reentrega del mismo evento sin segundo efecto, y la entrega del ` +
                `mismo evento dos veces A LA VEZ`
            );
          } else {
            if (!mentions.some((block) => REDELIVERY.test(block))) {
              warn('CHK-SCEN-COMPENSATION-NO-REDELIVERY',
                `${where}: los escenarios de '${compensation.onEvent}' cubren el efecto pero no encuentro el de REENTREGA — ` +
                  `deshacer dos veces el mismo trabajo no es deshacerlo, y es lo único que prueba que la guarda declarada ` +
                  `funciona de verdad. Añade un escenario que entregue el mismo mensaje otra vez y afirme que no hay ` +
                  `segundo efecto`
              );
            }
            // La tercera comprobación, y la que más se confunde con la anterior: un
            // escenario que reentrega DESPUÉS encuentra la marca de procesado ya
            // escrita y pasa aunque la guarda no cubra la ventana previa al commit —
            // que con varias réplicas es el caso frecuente. Se pide por separado
            // porque prueba algo distinto, no porque sea más exhaustivo.
            if (!mentions.some((block) => CONCURRENT.test(block))) {
              warn('CHK-SCEN-COMPENSATION-NO-CONCURRENT',
                `${where}: los escenarios de '${compensation.onEvent}' no cubren la DOBLE ENTREGA SIMULTÁNEA — la ` +
                  `reentrega secuencial encuentra la marca de procesado ya escrita, así que pasa aunque la guarda no ` +
                  `cubra la ventana en la que aún no lo está, que es donde el fallo ocurre de verdad. Añade un escenario ` +
                  `que entregue el mismo mensaje dos veces a la vez y afirme el mismo efecto único`
              );
            }
          }
        }

        const sub = subscriptions[compensation.onEvent];
        const undoOpName = sub?.triggers;
        const undoOp = operations[undoOpName];
        if (!undoOp) continue; // suscripción o triggers inexistentes: ya está reportado

        if (undoOp.kind === 'query') {
          errors.push(
            `${where}: la operación '${undoOpName}' que dispara la compensación es kind: query — una lectura no deshace nada`
          );
        }

        const guards = redeliveryGuardsOf(compensation.onEvent);
        if (guards.length === 0) {
          errors.push(
            `${where}: la compensación se ejecuta ante un evento que puede reentregarse y nada impide que '${undoOpName}' ` +
              `se aplique dos veces (deshacer dos veces el mismo trabajo no es deshacerlo) — la fuente no trae envoltura Keel, ` +
              `así que no hay metadata.eventId del que deduplicar: declara contract.messageId en ` +
              `messaging: subscriptions.${compensation.onEvent} o la transición de lifecycle que la hace irrepetible. ` +
              `La idempotency de la operación no vale aquí: su clave llega por cabecera HTTP y el broker no la manda`
          );
        } else if (
          guards.length === 1 &&
          guards[0] === 'transitions' &&
          sub.channel &&
          messaging?.channels?.[sub.channel]?.external === true
        ) {
          // Sin envoltura Keel el consumidor no tiene un id de mensaje por defecto con el
          // que deduplicar antes: la reentrega llega al dominio y sale rechazada por el
          // guard. Es correcto, pero cada reentrega normal acaba en la cola de descartes.
          warnIn(scopeOf(where), 'CHK-DEPS-COMPENSATION-EXTERNAL-NO-MESSAGEID',
            `${where}: sobre el canal externo '${sub.channel}' la reentrega solo la frena el guard de lifecycle de '${undoOpName}' — ` +
              `declara contract.messageId para deduplicar antes de llegar al dominio y no mandar a la DLQ una reentrega normal`
          );
        }

        // Llegar fuera de orden. Entre que este servicio confirma su trabajo y que el
        // proveedor publica su fallo no hay ninguna garantía de orden: el evento de
        // compensación puede llegar ANTES del hecho que compensa. Y entonces se rechaza
        // —el guard de lifecycle no admite la transición desde un estado al que aún no se
        // ha llegado, y sin guard el handler no encuentra qué deshacer—, así que lo que
        // decide el desenlace es la política de la suscripción: sin reintentos el mensaje
        // se pierde, y lo que se pierde es lo que deshace trabajo real contra otro
        // servidor. No es un caso exótico; es el orden normal de dos hechos concurrentes.
        const attempts = sub.onFailure?.retry?.maxAttempts ?? 1;
        if (attempts <= 1 && !sub.onFailure?.deadLetter) {
          errors.push(
            `${where}: la suscripción a '${compensation.onEvent}' no reintenta ni tiene deadLetter — un evento de ` +
              `compensación que llegue antes del hecho que compensa se rechaza y se pierde en silencio, y con él el ` +
              `trabajo que nadie deshará. Declara onFailure.retry (absorbe la carrera sin intervención) o, como mínimo, deadLetter`
          );
        } else if (attempts <= 1) {
          warnIn(scopeOf(where), 'CHK-DEPS-COMPENSATION-NO-RETRY',
            `${where}: la suscripción a '${compensation.onEvent}' no reintenta, así que una llegada fuera de orden ` +
              `acaba en la DLQ al primer intento — se salva el mensaje, pero exige intervención manual para una carrera ` +
              `que unos reintentos con backoff resolverían solos`
          );
        }

        // Guarda de puerta frente a guarda de dominio. `contract.messageId` deduplica en
        // el listener y la `idempotency` HTTP en el filtro: cada uno cierra SU puerta y no
        // sabe de la otra — son dos tablas con espacios de clave distintos (processed_event,
        // por listener y id de mensaje; idempotency_record, por operación y clave del
        // cliente). Si la compensación además se puede invocar por HTTP, una guarda de
        // puerta deja el otro camino abierto; y ese llamante —el operador que la reejecuta
        // a mano— es justo el que no manda cabecera, así que añadir `idempotency` tampoco
        // lo cierra. Lo único que protege por debajo de las dos puertas es el guard del
        // agregado, porque vive en el dominio y no en el borde.
        const undone = compensation.undoes ? (dep.activations?.[compensation.undoes] ?? null) : null;
        const reachableByHttp = Boolean(api && (autoCoversOp(undoOpName) || apiEndpoints.has(undoOpName)));

        // El silencio. Toda esta compensación cuelga de que llegue un evento, y hay
        // un desenlace en el que no llega ninguno: el proveedor cae, pierde el
        // mensaje, o ni siquiera sabe que su trabajo hay que deshacerlo. Entonces el
        // encargo queda hecho, nuestro estado queda donde lo dejó, y no hay ningún
        // hecho que dispare nada — el sistema no está roto, está callado, que es
        // peor. Lo único que detecta lo que NO pasa es un barrido.
        if (undone && !undone.reconciledBy) {
          warnIn(scopeOf(where), 'CHK-DEPS-COMPENSATION-SILENCE',
            `${where}: la compensación solo se dispara si llega '${compensation.onEvent}'. Si ese evento no llega nunca ` +
              `—el proveedor cae, el mensaje se pierde, o el fallo ni se publica— el encargo de '${compensation.undoes}' ` +
              `queda hecho y nadie lo deshace. Declara ${depName}.activations.${compensation.undoes}.reconciledBy con una ` +
              `operación programada que barra los encargos sin desenlace`
          );
        }

        // Y el otro final silencioso: la DLQ. Es la red que exige la regla de arriba,
        // pero un mensaje ahí es trabajo que nadie deshizo esperando a que alguien
        // lo mire. Si el diseño no dice por dónde se reejecuta —ni endpoint ni
        // barrido— ese alguien tendrá que abrir la base de datos a mano.
        if (sub.onFailure?.deadLetter && !reachableByHttp && !undone?.reconciledBy) {
          warnIn(scopeOf(where), 'CHK-DEPS-COMPENSATION-DLQ-NO-RERUN',
            `${where}: la suscripción manda a la DLQ lo que no logra procesar, y lo que caiga ahí no tiene forma declarada ` +
              `de reejecutarse: '${undoOpName}' no se expone por HTTP ni hay reconciliación que lo barra. Un mensaje en la ` +
              `DLQ es trabajo sin deshacer esperando a que alguien lo note`
          );
        }

        if (reachableByHttp && !guards.includes('transitions')) {
          errors.push(
            `${where}: '${undoOpName}' se puede ejecutar por dos caminos (la suscripción a '${compensation.onEvent}' y su ` +
              `endpoint HTTP), y lo declarado solo protege el de eventos — deduplicar el mensaje no impide una segunda ` +
              `ejecución por HTTP. Declara la transición de lifecycle que la hace irrepetible: es la única guarda que vive ` +
              `en el dominio y cubre los dos caminos. Añadir idempotency no basta: sin cabecera se ejecuta sin deduplicar, ` +
              `y quien la reejecuta a mano no la manda`
          );
        }

        // El par hacer/deshacer completo: si el trabajo que se encargó movió el estado
        // propio, deshacerlo contra el proveedor sin devolver ese estado deja la entidad
        // donde la dejó un trabajo que ya no existe.
        if (compensation.undoes && activationNames.has(compensation.undoes)) {
          const movedEntities = new Set(
            (dep.activations[compensation.undoes].triggeredBy ?? [])
              .flatMap((name) => operations[name]?.transitions ?? [])
              .map((transition) => transition.entity)
          );
          const restoredEntities = new Set((undoOp.transitions ?? []).map((transition) => transition.entity));
          for (const entityName of movedEntities) {
            if (!restoredEntities.has(entityName)) {
              warnIn(`${scopeOf(where)}.${entityName}`, 'CHK-DEPS-COMPENSATION-NO-RESTORE',
                `${where}: la activación '${compensation.undoes}' se dispara desde operaciones que mueven el lifecycle de ` +
                  `'${entityName}', y '${undoOpName}' no declara ninguna transición sobre esa entidad — ¿a qué estado vuelve?`
              );
            }
          }

          // Y el destino de la vuelta. Devolver el estado no basta si de ese estado no sale
          // ninguna transición: la entidad queda parada para siempre donde la dejó una
          // compensación, y el trabajo que se acaba de deshacer no se puede volver a
          // encargar. A veces es exactamente lo correcto —`cancelled` y `refunded` son
          // desenlaces, no callejones—, y distinguir un desenlace de un callejón es juicio
          // semántico, de /keel-validate. Lo mecánico es el dato: aquí se pone encima de la
          // mesa que la máquina de estados no deja salir de ahí.
          for (const transition of undoOp.transitions ?? []) {
            if (!movedEntities.has(transition.entity)) continue;
            const outgoing = domain.entities?.[transition.entity]?.lifecycle?.transitions?.[transition.to];
            if (Array.isArray(outgoing) && outgoing.length === 0) {
              warnIn(
                scopeOf(where),
                'CHK-DEPS-COMPENSATION-DEAD-END',
                `${where}: '${undoOpName}' devuelve '${transition.entity}' a '${transition.to}', que es un estado terminal ` +
                  `de su lifecycle — de ahí no sale ninguna transición, así que el trabajo que se acaba de deshacer no se ` +
                  `puede volver a encargar. Si '${transition.to}' es el desenlace definitivo, correcto; si se esperaba ` +
                  `reintentar, el destino de la compensación es otro`
              );
            }
          }

          // La otra mitad. Deshacer el estado propio es la parte que se ve al probar; el
          // trabajo encargado vive en el proveedor, y ahí solo hay dos desenlaces buenos:
          // o el proveedor ya sabe que aquello no vale, o alguien se lo dice.
          //
          // Lo sabe cuando el evento que dispara la compensación lo publica ÉL: rechazar
          // el trabajo y avisar es la misma acción, y pedirle además que lo deshaga sería
          // hablar de más. Cuando el disparo viene de otro sitio —un fallo nuestro
          // posterior, un tercero— el proveedor sigue creyendo que su encargo está en pie,
          // y quien tiene que sacarlo de ese error es este servicio. Si la operación
          // compensadora no aparece en ningún `triggeredBy` ni `usedBy` de la dependencia,
          // no tiene por dónde: `triggeredBy` y `usedBy` son el único enlace del DSL entre
          // un caso de uso y el trabajo que delega, así que el generador no le inyecta
          // cliente alguno y el camino de menor resistencia del agente es no llamar a
          // nadie. Aviso y no error: la deuda puede ser tolerable (un correo que ya se
          // envió no se desenvía), pero se decide, no se olvida.
          const fromProvider = !sub.source || sub.source === depName;
          const reachesProvider =
            Object.values(dep.activations ?? {}).some((spec) => (spec.triggeredBy ?? []).includes(undoOpName)) ||
            Object.values(dep.needs ?? {}).some((spec) => (spec.usedBy ?? []).includes(undoOpName));
          if (undone.via?.client && !fromProvider && !reachesProvider) {
            warnIn(scopeOf(where), 'CHK-DEPS-COMPENSATION-PROVIDER-UNTOLD',
              `${where}: '${undoOpName}' devuelve el estado propio, pero '${compensation.onEvent}' lo publica '${sub.source}' ` +
                `y no '${depName}' — para '${depName}' el trabajo de '${compensation.undoes}' sigue en pie, y nada en el diseño ` +
                `se lo desmiente: '${undoOpName}' no aparece en ningún 'triggeredBy' ni 'usedBy' suyo, así que tampoco recibe su ` +
                `cliente. Declara la activación de vuelta con triggeredBy: [${undoOpName}], o deja escrito por qué la deuda con ` +
                `'${depName}' es tolerable`
            );
          }
        }
      }
    }

    // La saga incompleta. Una operación que encarga trabajo a DOS proveedores tiene un
    // punto intermedio: el primero ya está hecho y el segundo aún no. Si el diseño
    // declara cómo deshacer uno de esos encargos, está admitiendo que ese punto
    // intermedio existe y que hay que salir de él — y entonces callar sobre el otro
    // encargo no es una decisión, es un olvido. Es la deuda que menos se ve, porque
    // cada dependencia se lee por separado y el hueco solo aparece al cruzarlas.
    const encargosPorOperacion = new Map();
    const compensadas = new Set();
    for (const [depName, dep] of Object.entries(dependencies.dependencies ?? {})) {
      for (const [action, spec] of Object.entries(dep.activations ?? {})) {
        for (const opName of spec.triggeredBy ?? []) {
          if (!encargosPorOperacion.has(opName)) encargosPorOperacion.set(opName, []);
          encargosPorOperacion.get(opName).push({ depName, action });
        }
      }
      for (const compensation of dep.compensations ?? []) {
        if (compensation.undoes) compensadas.add(`${depName}|${compensation.undoes}`);
      }
    }
    for (const [opName, encargos] of encargosPorOperacion) {
      if (new Set(encargos.map((e) => e.depName)).size < 2) continue;
      const conVuelta = encargos.filter((e) => compensadas.has(`${e.depName}|${e.action}`));
      const sinVuelta = encargos.filter((e) => !compensadas.has(`${e.depName}|${e.action}`));
      // Sin ninguna compensación no hay contradicción que señalar: el diseño no ha
      // admitido todavía que el encargo pueda tener que deshacerse.
      if (conVuelta.length === 0 || sinVuelta.length === 0) continue;
      warnIn(`dependencies.sagas.${opName}`, 'CHK-DEPS-SAGA-INCOMPLETE',
        `dependencies: la operación '${opName}' encarga trabajo a varios proveedores y solo declara cómo deshacer el de ` +
          `${conVuelta.map((e) => `${e.depName}.${e.action}`).join(', ')} — si falla después de haber encargado los dos, ` +
          `${sinVuelta.map((e) => `${e.depName}.${e.action}`).join(', ')} queda hecho y nadie lo deshace. Declara su ` +
          `compensación o deja escrito por qué esa deuda es tolerable`
      );
    }

    // Inversas: todo canal de integración existe porque alguna dependencia lo justifica.
    const declaredDependencies = new Set(Object.keys(dependencies.dependencies ?? {}));
    for (const clientId of Object.keys(httpClients?.clients ?? {})) {
      if (!usedHttpCalls.has(clientId)) {
        warn('CHK-HTTP-CLIENT-UNUSED',
          `http-clients: clients.${clientId}: ningún need ni activación de dependencies lo usa — ¿de qué dependencia forma parte?`
        );
      }
    }
    for (const [event, sub] of Object.entries(subscriptions)) {
      // Una suscripción `request` es una puerta de entrada nuestra, no una dependencia:
      // quien la emite se acopla a nosotros, y exigirle un bloque en dependencies
      // invertiría el sentido del acoplamiento.
      if (sub.nature === 'request') continue;
      if (sub.source && !declaredDependencies.has(sub.source)) {
        warn('CHK-MSG-SOURCE-UNDECLARED',
          `messaging: subscriptions.${event}: su source '${sub.source}' no está declarado en dependencies`
        );
      }
    }
  }

  // G56 (corrida room-bookings-go, 2026-12-07): `appliedOn` convierte un 4xx en el desenlace APLICADO de una llamada degradada
  // (G50). Solo tiene dónde aplicarse en una llamada sin response —un 404 no trae el cuerpo que devolvería— y cuyas activaciones
  // declaran todas `onFailure: degrade`: con otra política, o con un need, la llamada no lleva desenlace y nada lo leería.
  for (const [clientId, client] of Object.entries(httpClients?.clients ?? {})) {
    for (const [callName, call] of Object.entries(client.calls ?? {})) {
      if (!Array.isArray(call.appliedOn) || call.appliedOn.length === 0) continue;
      const where = `http-clients: clients.${clientId}.calls.${callName}.appliedOn`;
      const sameCall = (via) => via?.client === clientId && via?.call === callName;
      const activations = [];
      let needs = 0;
      for (const dep of Object.values(dependencies?.dependencies ?? {})) {
        for (const spec of Object.values(dep.activations ?? {})) if (sameCall(spec.via)) activations.push(spec);
        for (const spec of Object.values(dep.needs ?? {})) if (sameCall(spec.fetchedFrom)) needs += 1;
      }
      if (call.response) {
        warn('CHK-HTTP-APPLIED-ON-UNUSABLE',
          `${where}: la llamada declara response, y un ${call.appliedOn.join('/')} no trae el cuerpo con el que terminaría como aplicada — ` +
            'quita appliedOn, o deja la llamada sin response si lo que se pide es solo que algo deje de estar'
        );
      } else if (activations.length === 0 || needs > 0 || activations.some((spec) => spec.onFailure?.action !== 'degrade')) {
        warn('CHK-HTTP-APPLIED-ON-UNUSABLE',
          `${where}: solo una llamada cuyas activaciones declaran todas onFailure: degrade devuelve su desenlace, y esta no ` +
            '(la usa un need, no la usa ninguna activación o alguna tiene otra política) — quita appliedOn o degrada sus activaciones'
        );
      }
    }
  }

  // G47 (corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): sin capa dependencies, un cliente HTTP no lo
  // cita nadie. Las operaciones que lo llaman solo lo dicen en prosa, así que build no puede inyectarlo en sus handlers ni
  // sacarlas de la transacción del caso de uso: los cuatro agentes lo cablearon a mano, y keel-go se quedó bloqueado.
  if (!dependencies) {
    for (const clientId of Object.keys(httpClients?.clients ?? {})) {
      warn('CHK-HTTP-CLIENT-UNUSED',
        `http-clients: clients.${clientId}: el diseño no tiene capa dependencies, así que ninguna operación lo usa de forma ` +
          'declarada — decláralo como dependencia: una activación (triggeredBy + via.client/call) por cada llamada que una ' +
          'operación encarga, o un need (usedBy) si solo lee. Lo que diga la prosa de las rules no llega al código generado'
      );
    }
  }

  // Un miembro de naturalKey/indexes nombra un campo, una relación o el subcampo de un
  // value object. Una relación se admite por su nombre ('category') o con el sufijo del
  // id ('categoryId'): cuál de los dos usa el código generado depende de si la relación
  // cruza frontera de agregado, un detalle del generador ajeno al diseño.
  const checkPersistenceMember = (entityName, entity, member, key) => {
    const where = `persistence: entities.${entityName}.${key}`;
    const [head, ...rest] = String(member).split('.');
    const fields = entity.fields ?? {};
    const relations = entity.relations ?? {};
    const isRelation = head in relations || (head.endsWith('Id') && head.slice(0, -2) in relations);

    if (!(head in fields) && !isRelation) {
      errors.push(`${where}: '${member}' no es un campo ni una relación de la entidad '${entityName}'`);
      return;
    }
    if (rest.length === 0) return;

    // Dot-path sobre una relación a una entidad del MISMO agregado. Solo tiene
    // sentido con `model: document`: ahí la hija va anidada dentro del documento de
    // su raíz, así que 'sections.status' es una ruta real del mismo registro. En el
    // modelo relacional la hija vive en otra tabla y un índice no la alcanza.
    const relationTarget = relations[head]?.entity ?? relations[head.replace(/Id$/, '')]?.entity;
    if (relationTarget) {
      if (persistence?.default?.model !== 'document') {
        errors.push(
          `${where}: '${member}': '${head}' es una relación, y solo se puede indexar por un campo suyo con 'default.model: document' (ahí la entidad va anidada en el mismo registro); en el modelo relacional vive en otra tabla`
        );
        return;
      }
      if (!aggregateMembers(entityName).has(relationTarget)) {
        errors.push(
          `${where}: '${member}': '${relationTarget}' es otro agregado, del que este solo guarda el id; indexa por '${head}Id' o por un campo propio`
        );
        return;
      }
      const targetFields = domain.entities?.[relationTarget]?.fields ?? {};
      if (!(rest[0] in targetFields)) {
        errors.push(`${where}: '${member}': la entidad '${relationTarget}' no declara el campo '${rest[0]}'`);
      }
      return;
    }

    // 'price.amount': el campo debe ser de un value type compuesto que declare ese subcampo.
    const subFields = domain.types?.[fields[head]?.type]?.fields;
    if (!subFields) {
      errors.push(`${where}: '${member}': '${head}' no es un value type compuesto de la entidad '${entityName}'`);
    } else if (!(rest[0] in subFields)) {
      errors.push(`${where}: '${member}': el tipo '${fields[head].type}' no declara el campo '${rest[0]}'`);
    }
  };

  // Entidades que comparten agregado con `entityName` (la raíz y sus internas).
  // Es lo que distingue "va anidada en el mismo registro" de "es otro agregado, del
  // que solo se guarda el id" — la frontera que ningún índice puede cruzar.
  const aggregateMembers = (entityName) => {
    for (const agg of Object.values(domain.aggregates ?? {})) {
      const members = new Set([agg.root, ...(agg.entities ?? [])]);
      if (members.has(entityName)) return members;
    }
    return new Set([entityName]);
  };

  // La inversa del bucle de abajo, que solo comprueba que lo citado exista: una entidad
  // del dominio que persistence no menciona no tiene almacén, y el diseño no dice si es
  // a propósito (un value object elevado a entidad, algo que solo vive en memoria) o si
  // es un olvido. El generador tiene que elegir, y elige no persistirla: el servicio
  // arranca, la operación que la escribe compila, y el dato se pierde al terminar la
  // petición sin que nada falle.
  if (persistence) {
    for (const entityName of entities) {
      if (Object.hasOwn(persistence.entities ?? {}, entityName)) continue;
      // Una entidad INTERNA de un agregado no se declara aquí y no falta: se persiste
      // con su raíz, que es lo que significa ser un agregado. Sin esta excepción el
      // aviso sonaría en todos los diseños que usan agregados bien, que son justo los
      // que más cuidado han puesto.
      const aggregate = aggregateOf.get(entityName);
      if (aggregate && aggregates[aggregate]?.root !== entityName) continue;
      warnIn(
        `persistence.entities.${entityName}`,
        'CHK-PERSIST-ROOT-UNMAPPED',
        `persistence: la entidad '${entityName}' de domain no aparece en 'entities' — no tendrá almacén. Si es deliberado dilo en su descripción; si no, lo que se pierde son sus datos, y en silencio`
      );
    }
  }

  // persistence: entidades → domain
  for (const [entityName, spec] of Object.entries(persistence?.entities ?? {})) {
    if (!entities.has(entityName)) {
      errors.push(`persistence: entities.${entityName}: la entidad no existe en domain: entities`);
      continue;
    }
    // naturalKey e indexes se declaran sobre miembros del dominio: un nombre que no
    // resuelve es un typo, y el generador solo puede avisarlo cuando ya está generando.
    const entity = domain.entities?.[entityName] ?? {};
    for (const member of spec?.naturalKey ?? []) {
      checkPersistenceMember(entityName, entity, member, 'naturalKey');
    }
    // La identidad ya es única: una natural key que la incluye no añade ninguna constraint, y
    // lo que sí añade es un finder por esa clave que repite el `findById` del puerto (la corrida
    // order de prueba-gelsa no compilaba por eso). Una natural key es OTRA forma de encontrar la fila.
    const idField = Object.entries(entity.fields ?? {}).find(([, field]) => field?.id === true)?.[0];
    if (idField && (spec?.naturalKey ?? []).includes(idField)) {
      warn(
        'CHK-PERSIST-NATURALKEY-IS-ID',
        `persistence: entities.${entityName}.naturalKey incluye '${idField}', que es la identidad de la entidad y ya es única — ` +
          `la natural key es otra clave por la que se encuentra la fila (un código, un slug, una referencia externa). ` +
          `Quítala, o nombra el campo de negocio que la identifica`
      );
    }
    for (const index of spec?.indexes ?? []) {
      // Dos formas admitidas: la lista de campos a secas y el objeto con unique/when.
      const fields = Array.isArray(index) ? index : (index?.fields ?? []);
      for (const member of fields) {
        checkPersistenceMember(entityName, entity, member, 'indexes');
      }
      // El campo de la condición también es del dominio, y un typo ahí es peor que
      // en los demás: el índice se crearía sobre una columna que no existe (o, en
      // el modelo documental, sobre una ruta que nunca casa) y la unicidad que el
      // diseño declaró no la sostendría nada, en silencio.
      if (!Array.isArray(index) && index?.when) {
        checkPersistenceMember(entityName, entity, index.when.field, 'indexes.when');
        // Y el VALOR, no solo el campo. Si la condición va sobre un enum, un valor que no
        // está entre los suyos produce un índice que se crea sin error y no casa con ninguna
        // fila: el mismo silencio que un campo inexistente, y más difícil de ver porque el
        // nombre del campo sí existe. Es una incoherencia entre dos capas del mismo diseño,
        // no una decisión pendiente, así que es error y no aviso.
        const whenValues = enumValuesOf((entity.fields ?? {})[index.when.field]);
        if (whenValues && !whenValues.includes(index.when.equals)) {
          errors.push(
            `persistence: entities.${entityName}.indexes.when: '${index.when.equals}' no es un valor de '${index.when.field}' (${whenValues.join(', ')}); el índice condicionado se crearía y no casaría con ninguna fila`
          );
        }
      }
    }

    // Una natural key (= constraint UNIQUE) sobre un campo `computed` de una entidad
    // hija es el patrón de la colección ordenada por posición: `(productId, position)`
    // con `position` recompactada al borrar y reasignada al reordenar. El agregado se
    // guarda entero, y cualquier orden de escritura que pase por un estado intermedio
    // —dos filas compartiendo posición a mitad del reparto— choca contra el índice
    // único, que es inmediato y no diferido, incluso sin concurrencia ninguna.
    // El diseño tiene ya toda la información para verlo; el generador solo lo descubre
    // con la base de datos delante y un fallo por cada fila afectada.
    const aggregate = aggregateOf.get(entityName);
    const isChild = aggregate !== undefined && aggregates[aggregate]?.root !== entityName;
    if (isChild) {
      const computed = (spec?.naturalKey ?? []).filter(
        (member) => entity.fields?.[String(member).split('.')[0]]?.computed
      );
      for (const member of computed) {
        warnIn(`persistence.entities.${entityName}.naturalKey.${member}`, 'CHK-PERSIST-COMPUTED-NATURAL-KEY',
          `persistence: entities.${entityName}.naturalKey: '${member}' es un campo computed de una entidad interna del agregado '${aggregate}', y la natural key es una constraint UNIQUE — ` +
            'al recalcularlo para toda la colección el guardado debe evitar el estado intermedio en que dos filas comparten valor; si el recálculo no es masivo, ignóralo'
        );
      }
    }
  }
  if (
    persistence?.consistency?.transactionalBoundary === 'per-aggregate' &&
    Object.keys(aggregates).length === 0
  ) {
    // persistence se diseña después de domain: error también con --wip
    errors.push(
      `persistence: consistency.transactionalBoundary: 'per-aggregate' exige que domain declare aggregates`
    );
  }
  // La inversa: el diseño se tomó el trabajo de declarar fronteras de agregado y luego
  // pide una transacción por OPERACIÓN, que puede abarcar varias. No es un error —hay
  // operaciones que legítimamente tocan dos cosas— pero casi nunca es una elección: es
  // el default de la plantilla, y entonces la frontera que el dominio declara no la
  // sostiene la transacción.
  if (
    persistence &&
    (persistence.consistency?.transactionalBoundary ?? 'per-operation') === 'per-operation' &&
    Object.keys(aggregates).length > 0
  ) {
    warnIn(
      'persistence.consistency.transactionalBoundary',
      'CHK-PERSIST-BOUNDARY-DEFAULT',
      `persistence: consistency.transactionalBoundary: es 'per-operation' y domain declara ${Object.keys(aggregates).length} agregado(s) — una transacción por operación puede abarcar varios, y entonces la frontera que el dominio declara no la sostiene nadie. Si es elección, dilo; si es el default de la plantilla, mírala`
    );
  }
  // 'declared' delega el bloqueo optimista a las raíces que declaran el campo
  // reservado `lockVersion`. Si ninguna lo hace, la política es indistinguible de
  // 'none' y lo más probable es que el diseñador esperase lo contrario.
  if (persistence?.consistency?.optimisticLocking === 'declared') {
    const roots = Object.values(aggregates)
      .map((aggregate) => aggregate?.root)
      .filter(Boolean);
    const withVersion = roots.filter((root) =>
      Object.hasOwn(domain.entities?.[root]?.fields ?? {}, 'lockVersion')
    );
    if (withVersion.length === 0) {
      warn('CHK-PERSIST-DECLARED-NO-LOCKVERSION',
        `persistence: consistency.optimisticLocking: 'declared' pero ninguna raíz de agregado declara el campo reservado 'lockVersion' en domain (p. ej. 'lockVersion: { type: int, generated: true }' en la raíz, ver docs/dsl/persistence.md) — tal como está equivale a 'none' (último escritor gana). Declara el campo donde el conflicto deba observarse, o usa 'all'/'none' explícitamente`
      );
    }
  }
  // Los DOS desenlaces de conflicto que trae encender `idempotency`, y que el diseño casi
  // nunca nombra porque no los provoca su lógica: los provoca el mecanismo. El generador
  // los emite con el código canónico del catálogo —si no, cada generación elegiría el suyo,
  // que es lo que pasó en tres corridas seguidas—, pero el diseñador no se entera de que
  // ese contrato existe salvo leyendo el código generado.
  //
  // Se mira el catálogo de errores del DISEÑO ENTERO y se avisa una vez, no por operación:
  // los `errors` se agregan por servicio, así que un code declarado en una operación es el
  // que sale también por las demás. Un aviso por operación prometería el canónico en la que
  // no lo declara mientras el generador emite el de al lado — un aviso que miente.
  {
    // Las que se guardan con la clave natural no cuentan: ahí no hay almacén de claves, así que el
    // generador no emite ni la carrera ni la reutilización (`idempotencyOutcomeCodes`), y pedir sus
    // códigos sería pedir un contrato que nada produce. El predicado es el mismo que usa el modelo.
    const idempotentOps = Object.entries(useCases.operations ?? {})
      .filter(([, op]) => op?.idempotency && !guardedByNaturalKey(op.idempotency, naturalKeyOfTarget(op, persistence)))
      .map(([name]) => name);
    if (idempotentOps.length > 0) {
      const declared = Object.values(useCases.operations ?? {}).flatMap((op) =>
        (op.errors ?? []).map((error) => ({ code: error.code, http: error.http }))
      );
      // Un desenlace por obligación, y no los dos en una: son dos contratos públicos distintos y
      // un diseño puede tener motivos para cerrar uno y aceptar el otro. Agruparlos obligaría a
      // decidir los dos con el mismo argumento.
      const desenlaces = [
        { id: 'OBL-IDEM-RACE-CODE', entry: FRAMEWORK_ERRORS.idempotencyRace },
        { id: 'OBL-IDEM-REUSE-CODE', entry: FRAMEWORK_ERRORS.idempotencyReuse }
      ];
      // La tercera, y la que ninguna corrida había echado de menos: con `client-key` la
      // clave viaja en una cabecera HTTP, que es OPCIONAL. El diseño declara qué pasa
      // cuando dos peticiones traen la misma y cuando una la reutiliza con otro cuerpo,
      // pero no qué pasa cuando NO VIENE — y entonces la operación se ejecuta sin
      // deduplicar, que es justo lo contrario de lo que `idempotency` promete.
      //
      // Nada falla: el servidor responde 2xx, el efecto ocurre, y si el cliente reintenta
      // ocurre otra vez. Ningún `Then` lo observa porque ningún escenario omite la
      // cabecera a propósito. Lo destapó la corrida de `stock-reservation`, donde el
      // agente de código tuvo que decidirlo por su cuenta.
      //
      // Es obligación y no aviso porque no hay default seguro que el generador pueda
      // elegir: exigirla rompe a los clientes que no la mandan, y no exigirla deja la
      // garantía a medias. La decisión es del diseño, y aceptarla por escrito vale.
      const clientKeyOps = Object.entries(useCases.operations ?? {})
        .filter(([, op]) => op?.idempotency?.keySource === 'client-key')
        .map(([name]) => name);
      if (clientKeyOps.length > 0 && !declared.some((error) => KEY_REQUIRED_CODE.test(error.code ?? ''))) {
        obligation(
          'OBL-IDEM-KEY-REQUIRED',
          'use-cases',
          `${clientKeyOps.join(', ')} declara${clientKeyOps.length > 1 ? 'n' : ''} idempotency con keySource: client-key, ` +
            `así que la clave llega en una cabecera HTTP — que es opcional. El diseño no dice qué pasa cuando NO viene: ` +
            `tal cual, la operación se ejecuta SIN deduplicar y un reintento del cliente repite el efecto, sin que nada ` +
            `falle ni ningún escenario lo note. Declara un code con status 400 que la exija, o acepta por escrito que ` +
            `sin cabecera no hay garantía — ver docs/framework-errors.md`
        );
      }

      for (const { id, entry } of desenlaces) {
        if (overrideFor(declared, entry)) continue;
        obligation(
          id,
          'use-cases',
          `${idempotentOps.join(', ')} declara${idempotentOps.length > 1 ? 'n' : ''} idempotency y el diseño no nombra ` +
            `este desenlace de conflicto: ${entry.when.split(/[.:]/)[0]}. Se usará el código canónico ` +
            `'${entry.http} ${entry.code}'. Es contrato público: lo ven los integradores y lo afirman los escenarios. ` +
            `Si este servicio usa otro code, decláralo en errors con el mismo status — ver docs/framework-errors.md`
        );
      }
    }
  }

  // Una raíz de agregado a la que NINGUNA operación se refiere: nada la crea, nada la lee y
  // nada la cambia, pero el diseño la persiste y normalmente la exige como precondición en
  // prosa («la aplicación está registrada y activa»).
  //
  // Por qué es obligación y no aviso, y por qué se detecta aquí y no en el generador: en `build`
  // ya es tarde. Un agente que se encuentra la precondición sin manera de satisfacerla no tiene
  // ninguna salida buena — o inventa el alta desde una fuente que el diseño no declara (pasó: se
  // derivó de un claim del JWT), o falla y se lleva por delante todo lo que dependa de ella. En
  // la corrida de `notification-mailer` fueron 16 de 19 escenarios, y el diseño estaba
  // mecánicamente VÁLIDO: ninguna referencia rota, porque la referencia que falta no existe.
  //
  // El criterio es deliberadamente conservador — no se refiere NADIE, ni por `output`, ni por
  // `input`, ni por una transición—. Con algo más fino (exigir que exista una operación que la
  // CREE) habría que decidir qué cuenta como crear, y una obligación con falsos positivos
  // enseña a exentar sin leer, que es justo lo contrario de para lo que existe.
  if (persistence && domain.aggregates && useCases.operations) {
    const referenced = new Set();
    for (const operation of Object.values(useCases.operations)) {
      if (operation?.output?.entity) referenced.add(operation.output.entity);
      if (operation?.input?.entity) referenced.add(operation.input.entity);
      for (const transition of operation?.transitions ?? []) {
        if (transition?.entity) referenced.add(transition.entity);
      }
    }
    // Las raíces declaradas y, además, las entidades persistidas que no están en ningún
    // agregado (las que `CHK-DOMAIN-ENTITY-NO-AGGREGATE` señala): de hecho son raíz de su propio
    // agregado. La serie de control de la 2.26 lo destapó con `Category` en `catalog-extended`:
    // ninguna operación la crea, los escenarios la sembraban por SQL y cada agente decidía cómo.
    const grouped = new Set(
      Object.entries(domain.aggregates).flatMap(([name, aggregate]) => [aggregate?.root ?? name, ...(aggregate?.entities ?? [])])
    );
    // Una réplica tampoco: la escribe su `fedBy`, que no es una operación con entidad.
    const replicas = new Set(
      Object.values(dependencies?.dependencies ?? {}).flatMap((dependency) =>
        Object.values(dependency?.needs ?? {}).map((need) => need?.replica?.entity).filter(Boolean)
      )
    );
    const loose = [...entities].filter((name) => !grouped.has(name) && !replicas.has(name) && persistence.entities?.[name]);
    const roots = [...Object.entries(domain.aggregates).map(([name, aggregate]) => aggregate?.root ?? name), ...loose];
    for (const root of roots) {
      if (!entities.has(root) || referenced.has(root)) continue;
      obligation(
        'OBL-ENTITY-UNREACHABLE',
        'domain',
        `la raíz de agregado '${root}' se persiste, pero ninguna operación la nombra —ni como entrada, ni ` +
          `como salida, ni en una transición—: nada del servicio puede crearla, así que toda precondición ` +
          `que la exija es insatisfacible y quien genere el código tendrá que inventarse de dónde sale. ` +
          `Declara la operación que la produce, o acepta por escrito quién la aprovisiona fuera del servicio`
      );
    }
  }

  // El conflicto del bloqueo optimista es OBSERVABLE por la API —el cliente recibe un 409—,
  // así que tiene un `code` que forma parte del contrato. Se avisa una vez por diseño y no
  // por operación: la política es del servicio entero, y repetirlo en cada command sería
  // ruido en el sitio donde menos ayuda.
  //
  // Se exige que el diseño se haya PRONUNCIADO (que `consistency.optimisticLocking` esté
  // escrito), no que la política resulte de aplicar el default del schema. La diferencia no es
  // de rigor sino de a quién le sirve el aviso: quien eligió la política está decidiendo sobre
  // concurrencia y quiere saber qué ve el cliente; a quien no ha llegado ahí, el mismo aviso en
  // todos sus diseños solo le enseña a ignorar los avisos. El código canónico se aplica igual, y
  // eso es lo que garantiza que el contrato exista: el catálogo, no este recordatorio.
  if (['all', 'declared'].includes(persistence?.consistency?.optimisticLocking) && useCases.operations) {
    const declared = Object.values(useCases.operations).flatMap((op) =>
      (op.errors ?? []).map((error) => ({ code: error.code, http: error.http }))
    );
    if (!overrideFor(declared, FRAMEWORK_ERRORS.concurrency)) {
      obligation(
        'OBL-CONCURRENCY-CODE',
        'persistence',
        `consistency.optimisticLocking: dos escrituras concurrentes sobre la misma raíz devuelven un ` +
          `${FRAMEWORK_ERRORS.concurrency.http} al cliente y ninguna operación nombra ese error. Se usará el código canónico ` +
          `'${FRAMEWORK_ERRORS.concurrency.code}'. Es contrato público: si este servicio usa otro, decláralo en los errors de ` +
          `la operación donde el conflicto se observe, con status ${FRAMEWORK_ERRORS.concurrency.http} — ver docs/framework-errors.md`
      );
    }
  }
  // Escritura condicional (DSL 2.25, api.concurrency): ETag en la lectura e If-Match en la escritura. La derivación —qué
  // escrituras se pueden generar y qué lecturas dan el ETag— es la de los generadores (gen/conditional-writes.js), así que
  // lo que aquí se rechaza es exactamente lo que ninguno sabría emitir. Un problema por operación, el primero que tenga.
  const conditionalPlan = conditionalWritesOfLayers(layers);
  for (const problem of conditionalPlan?.problems ?? []) {
    const where = `api: concurrency.operations '${problem.operation}'`;
    if (problem.kind === 'unknown') {
      error('CHK-API-CONCURRENCY-OP-UNKNOWN',
        `${where}: no es un command de use-cases expuesto por HTTP — If-Match llega en una petición, así que solo una escritura con endpoint puede compararlo`
      );
    } else if (problem.kind === 'unversioned') {
      error('CHK-API-CONCURRENCY-UNVERSIONED',
        `${where}: escribe sobre ${problem.root ? `'${problem.root}'` : 'una entidad que no se deduce'}, que no es una raíz con versión ` +
          `(persistence.consistency.optimisticLocking: none, o declared sin 'lockVersion' en la raíz) — sin versión no hay ETag que comparar`
      );
    } else if (problem.kind === 'create') {
      error('CHK-API-CONCURRENCY-CREATE',
        `${where}: su ruta no lleva el id de '${problem.root}' ({id} o {${lowerFirst(problem.root)}Id}) — un alta no tiene versión previa que comparar, y una escritura que no nombra su recurso no sabe cuál cargar`
      );
    } else {
      error('CHK-API-CONCURRENCY-NO-READER',
        `${where}: ninguna query con endpoint devuelve '${problem.root}' (sin lista ni página), así que nadie da su ETag y el cliente no tiene qué mandar en If-Match. Expón esa lectura`
      );
    }
  }
  // La pregunta sin contestar: un PUT o PATCH que edita una raíz con versión en un diseño que no dice nada de la escritura
  // condicional. Con optimisticLocking la carrera DENTRO del servidor ya está arbitrada; la de dos peticiones separadas en
  // el tiempo no, y perderla no rompe ningún escenario. Por operación: «el cliente es una máquina que no edita
  // formularios» se acepta de una en una.
  // U3 de PLAN-DSL-231-232: desde 2.32 un listado sin `sortable` no admite `?sort=`. Para un consumidor máquina es lo
  // de siempre (pide el orden del diseño); para una pantalla, quitarle el orden de las columnas es una decisión.
  // G125 (sonda lot-registry): dos unicidades con error nombrado en el mismo guardado y ninguna regla que diga cuál gana.
  // Lo decidía el orden en que cada ORM crea los índices, distinto en los cuatro generadores.
  for (const candidate of undecidedConstraintPrecedence(layers)) {
    obligation(
      'OBL-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED',
      `use-cases.${candidate.operation}.rules`,
      `use-cases: ${candidate.operation} puede violar a la vez ${candidate.competing.join(' y ')} (unicidades de '${candidate.entity}') y ninguna regla dice cuál ve el cliente — ` +
        'gana el índice que el motor comprueba primero, y cada generador los crea en otro orden. Añade una regla que cite el código que gana ' +
        '(«si choca el código y el alias, gana X»), o acéptalo en decisions.yaml con su motivo — ver docs/dsl/use-cases.md § errors'
    );
  }
  for (const candidate of undecidedClientSorts(layers)) {
    obligation(
      'OBL-QUERY-SORT-UNDECIDED',
      `use-cases.${candidate.operation}.output.sortable`,
      `use-cases: ${candidate.operation} pagina '${candidate.entity}' para personas (audience ${candidate.audience}) y no declara sortable — ` +
        "desde 2.32 todo '?sort=' de ese listado es 400 y el cliente solo recibe el orden por defecto. Declara en output.sortable " +
        'los campos por los que una pantalla puede ordenar, o acéptalo en decisions.yaml con su motivo — ver docs/dsl/use-cases.md § sortable'
    );
  }
  for (const candidate of undecidedConditionalWrites(layers)) {
    obligation(
      'OBL-API-CONCURRENCY-UNDECIDED',
      `api.concurrency.${candidate.operation}`,
      `api: ${candidate.operation} (${candidate.method}) edita '${candidate.root}', que tiene versión, y el diseño no declara concurrency — ` +
        'quien guarda un formulario cargado antes de que otro lo cambiara pisa ese cambio sin error: optimisticLocking solo arbitra ' +
        'dos transacciones dentro del servidor. Lista la operación en api.concurrency (optional o required), declara ' +
        "conditionalWrites: none para todo el servicio, o acéptalo en decisions.yaml con su motivo — ver docs/dsl/api.md § concurrency"
    );
  }
  if (scenarios !== null) {
    const preconditionCode = overrideFor(
      Object.values(operations).flatMap((op) => (op?.errors ?? []).map((e) => ({ code: e.code, http: e.http }))),
      FRAMEWORK_ERRORS.preconditionFailed
    )?.code ?? FRAMEWORK_ERRORS.preconditionFailed.code;
    const PRECONDITION = new RegExp(`(?<![0-9])412(?![0-9])|(?<![A-Z0-9_])${preconditionCode}(?![A-Z0-9_])`);
    for (const write of conditionalPlan?.writes ?? []) {
      if (scenariosMentioning(write.name).map(scenarioBody).some((body) => PRECONDITION.test(body))) continue;
      warn('CHK-SCEN-PRECONDITION-UNCOVERED',
        `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${write.name}' y la ejercite con un If-Match viejo ` +
          `(412 / ${preconditionCode}) — la garantía de la escritura condicional es justo la que ningún escenario de una sola ` +
          'escritura distingue. Escribe uno con dos lecturas y dos escrituras separadas: la segunda, con el ETag de antes, da 412 y no cambia nada'
      );
    }
  }
  // La lectura acotada (2.27): su garantía es justo la que ningún escenario de un solo llamante distingue —con todo
  // filtrado o nada filtrado, el dueño ve lo suyo igual—. Aviso, como toda regla sobre el documento de escenarios.
  if (scenarios !== null && security) {
    const FOREIGN = /ajen[oa]s?|de otr[oa]s?|fuera de(l| su) alcance|no (es|son) suy[oa]s?|no (ve|aparece|aparecen|incluye|devuelve)|solo (ve|devuelve|lista|aparece|aparecen)/i;
    for (const read of readScopesOfLayers(layers).reads) {
      // Solo lo que afirma el escenario: el Given ya describe la fila ajena, y casar con él daría por cubierto lo que no se mide.
      const bodies = scenariosMentioning(read.operation)
        .map(scenarioBody)
        .map((body) => body.split(/\*\*Then\*\*/).slice(1).join(' ') || body);
      const signal =
        read.shape !== 'single'
          ? (body) => FOREIGN.test(body)
          : read.readMiss === 'forbidden'
            ? (body) => new RegExp(`(?<![0-9])403(?![0-9])|(?<![A-Z0-9_])${read.error}(?![A-Z0-9_])`).test(body)
            : (body) => FOREIGN.test(body) && /(?<![0-9])404(?![0-9])/.test(body);
      if (bodies.some(signal)) continue;
      warn('CHK-SCEN-READ-SCOPE-UNCOVERED',
        `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${read.operation}' y la ejercite con una fila ajena ` +
          (read.shape === 'single'
            ? `(${read.readMiss === 'forbidden' ? `403 / ${read.error}` : '404 de una fila que existe pero no es suya'})`
            : '(una fila de otro que no aparece en el listado ni cuenta en el total)') +
          ' — la lectura acotada es justo la garantía que un escenario de un solo llamante no distingue. Escribe uno con dos llamantes'
      );
    }
  }
  // El ciclo de vida del dato (2.28): un borrado lógico y una retención fallan en silencio —la fila borrada que sigue
  // apareciendo, la clave que no se puede volver a usar, el agregado que vive para siempre— y ningún escenario de una sola
  // escritura los distingue. Aviso, como toda regla sobre el documento de escenarios.
  if (scenarios !== null && persistence) {
    const thenOf = (body) => body.split(/\*\*Then\*\*/).slice(1).join(' ') || body;
    const DELETED = /(?<![0-9])404(?![0-9])|(\bno\b|\bningun[oa]?\b)[^.;]{0,40}\baparecen?\b|ya no (está|sale)|vuelve a (registrar|crear|usar|darse de alta)|se puede volver a/i;
    const RETAINED = /retenci[oó]n|anonimiz|se purga|purgad[oa]|se borra(n)? (pasad|a los|tras)/i;
    for (const lifecycle of declaredLifecycles(layers)) {
      if (!lifecycle.isRoot || !lifecycle.persisted) continue;
      const names = [lifecycle.entity, ...restoringOperations(layers).filter((r) => r.root === lifecycle.entity).map((r) => r.operation)];
      const blocks = [...new Set(names.flatMap((name) => scenariosMentioning(name)))];
      if (lifecycle.deletion === 'logical' && !blocks.map(scenarioBody).map(thenOf).some((body) => DELETED.test(body))) {
        warn('CHK-SCEN-DELETION-UNCOVERED',
          `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${lifecycle.entity}' y afirme lo que ve quien llega ` +
            'después de un borrado lógico (un 404, que no aparece en el listado, o que su clave se puede volver a usar) — ' +
            'es justo la garantía que un escenario que solo borra no distingue de un borrado físico'
        );
      }
      if (lifecycle.retention && !blocks.map(scenarioBody).some((body) => RETAINED.test(body))) {
        warn('CHK-SCEN-RETENTION-UNCOVERED',
          `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${lifecycle.entity}' y describa su retención ` +
            `(${lifecycle.retention.then === 'anonymize' ? 'qué queda anonimizado' : 'que se purga'} pasado el plazo, y que lo que no ha vencido sigue) — ` +
            'el barrido que la aplica no lo dispara ninguna operación, y sin escenario nadie afirma lo que deja'
        );
      }
    }
  }
  // El historial de cambios (2.29): la query que lo lee no la ejerce ninguna escritura, y sin un escenario que la llame
  // tras escribir nadie afirma qué entradas deja cada cambio. Aviso, como toda regla sobre el documento de escenarios.
  if (scenarios !== null) {
    for (const { operation } of historyQueries(layers)) {
      if (scenariosMentioning(operation).length > 0) continue;
      warn('CHK-SCEN-HISTORY-UNCOVERED',
        `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${operation}' — nadie afirma qué entradas ` +
          'deja cada escritura (quién, cuándo, qué campo, antes y después), y es justo lo que una corrida verde no distingue de un historial vacío'
      );
    }
  }
  // Los lotes (2.30): un lote que solo se prueba entero en verde no distingue un 207 de un 200, ni un elemento que falla
  // solo de uno que se lleva el lote por delante. Aviso, como toda regla sobre el documento de escenarios.
  if (scenarios !== null) {
    for (const { operation, op, batch } of batchOperations(layers)) {
      const perItem = batch.atomicity === 'per-item';
      const codes = [...(perItem ? batch.itemErrors ?? [] : (op.errors ?? []).map((item) => item.code)), 'VALIDATION_ERROR'];
      const covered = scenariosMentioning(operation).some(
        (block) => codes.some((code) => new RegExp(`\\b${code}\\b`).test(block)) && (!perItem || /\b207\b/.test(block))
      );
      if (covered) continue;
      warn('CHK-SCEN-BATCH-UNCOVERED',
        `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${operation}' con un elemento que falla ` +
          `(${perItem ? `el 207 con uno de ${codes.join(', ')}` : `uno de ${codes.join(', ')}`}) — sin él, nadie afirma qué le pasa al resto del lote ` +
          'cuando uno falla, que es lo único que un lote añade a la operación'
      );
    }
  }
  // El orden del cliente (2.32, G77 de la sonda product-catalog): sin un escenario que pida '?sort=', nadie afirma que el
  // orden pedido se aplica, y una corrida verde no lo distingue de un listado que lo ignora. Aviso, como toda regla sobre
  // el documento de escenarios.
  if (scenarios !== null) {
    for (const [operation, op] of Object.entries(layers['use-cases']?.operations ?? {})) {
      const sortable = op && typeof op.output === 'object' ? op.output?.sortable : null;
      if (!Array.isArray(sortable) || sortable.length === 0) continue;
      if (scenariosMentioning(operation).some((block) => /[?&]sort=/.test(block))) continue;
      warn('CHK-SCEN-SORTABLE-UNCOVERED',
        `validation-scenarios.md: no encuentro ningún escenario FL- que nombre '${operation}' y pida un orden con '?sort=' ` +
          `(uno de ${sortable.join(', ')}) — sin él, nadie afirma que el orden que pide el cliente se aplica, y una corrida verde ` +
          'no lo distingue de un listado que lo ignora'
      );
    }
  }
  // Auditoría: cada eje ('timestamps', 'authorship') se declara de UNA sola forma.
  // Con 'all' las columnas las pone la infraestructura y no se nombran en domain; con
  // 'declared' se nombran ahí porque el diseño quiere proyectarlas en algún output.
  // Mezclar ambas cosas es justo lo que hacía el comportamiento implícito anterior,
  // donde declarar el campo desactivaba la política sin que nadie lo hubiese decidido.
  if (persistence) {
    const AUDIT_AXES = [
      { axis: 'timestamps', fields: ['createdAt', 'updatedAt'], type: 'timestamp', fallback: 'all' },
      { axis: 'authorship', fields: ['createdBy', 'updatedBy'], type: 'string', fallback: 'none' }
    ];
    for (const { axis, fields, type, fallback } of AUDIT_AXES) {
      const policy = persistence.audit?.[axis] ?? fallback;
      const declaredBy = [];
      for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
        for (const fieldName of fields) {
          const field = entity?.fields?.[fieldName];
          if (!field) continue;
          declaredBy.push(`${entityName}.${fieldName}`);
          if (policy !== 'declared') continue;
          // Sin `generated` el campo entra en el input de las operaciones que derivan
          // su payload de la entidad: el cliente podría mandar su propia auditoría.
          if (!field.generated) {
            errors.push(
              `domain: entities.${entityName}.fields.${fieldName}: campo reservado de auditoría declarado sin 'generated: true' — lo asigna la infraestructura y nunca puede venir del cliente (ver docs/dsl/persistence.md § audit)`
            );
          }
          if (field.type !== type) {
            errors.push(
              `domain: entities.${entityName}.fields.${fieldName}: campo reservado de auditoría de tipo '${field.type}'; persistence: audit.${axis} exige '${type}'`
            );
          }
        }
      }
      if (policy !== 'declared' && declaredBy.length > 0) {
        errors.push(
          `persistence: audit.${axis}: '${policy}' pero domain declara el campo reservado ${declaredBy.join(', ')} — con '${policy}' esas columnas las decide la política y no se nombran en domain. Usa 'declared' si el diseño necesita proyectarlas en algún output`
        );
      }
      if (policy === 'declared' && declaredBy.length === 0) {
        errors.push(
          `persistence: audit.${axis}: 'declared' pero ninguna entidad declara los campos reservados (${fields.join('/')}) en domain — tal como está equivale a 'none'. Decláralos donde deban registrarse, o usa 'all'/'none' explícitamente`
        );
      }
    }
    // La autoría sale del principal autenticado: sin capa security no hay actor y la
    // columna solo registraría el centinela del generador, que es trazabilidad
    // técnica (el correlation id), no autoría.
    const authorship = persistence.audit?.authorship ?? 'none';
    if (authorship !== 'none' && !security) {
      errors.push(
        `persistence: audit.authorship: '${authorship}' exige la capa security: sin principal autenticado no hay autor que registrar (declara la capa, o usa 'none' y confía la trazabilidad al correlation id)`
      );
    }
  }

  // storage: una operación que devuelve un archivo puede encontrarse con que la clave ya
  // no está en el bucket (objeto borrado, bucket migrado; la entidad conserva la key).
  // Sin un error declarado para esa ausencia, el adaptador propaga la excepción cruda del
  // SDK de storage y sale un 500 que no está en ningún contrato.
  for (const [opName, op] of Object.entries(useCases.operations ?? {})) {
    const outputFields = Object.values(op?.output?.fields ?? {});
    if (!outputFields.some((field) => field?.type === 'file')) continue;
    const coversAbsence = (op.errors ?? []).some(
      (error) => error?.http === 404 || /NOT_FOUND$/.test(error?.code ?? '')
    );
    if (!coversAbsence) {
      warnIn(`use-cases.${opName}`, 'CHK-USECASES-FILE-NO-NOT-FOUND',
        `use-cases: operations.${opName}: devuelve un archivo pero no declara ningún error para la clave inexistente (p. ej. FILE_NOT_FOUND con http: 404) — una lectura cuyo objeto ya no está en el bucket saldría como 500`
      );
    }
  }

  // storage: buckets declarados pero sin ningún campo file que los referencie
  for (const bucketName of buckets) {
    if (!referencedBuckets.has(bucketName)) {
      warn('CHK-STORAGE-BUCKET-UNUSED',
        `storage: buckets.${bucketName}: bucket declarado pero sin ningún campo file que lo referencie`
      );
    }
    // Y cuánto vale el enlace con el que se lee lo que no es público. `private` significa
    // que la lectura pasa por una firma que caduca, y esa caducidad es contrato con quien
    // recibe el enlace: cuánto tiempo tiene para descargar, y durante cuánto le sirve a
    // quien se lo reenvíe. Sin declararla, la ventana la elige quien construya y no queda
    // en ninguna parte del diseño — que es como un enlace pensado para minutos acaba
    // durando días sin que nadie lo haya decidido.
    const bucket = storage?.buckets?.[bucketName] ?? {};
    // Una subida sin tope de tamaño la decide entonces el servidor de aplicaciones, que
    // trae el suyo y no es el mismo en todos. El diseño declara `allowedContentTypes`
    // —qué se acepta— y se queda a medias sin declarar cuánto: son las dos mitades del
    // mismo contrato de subida, y la que falta es la que se convierte en incidente.
    if (bucket.maxSizeMb == null) {
      warnIn(
        `storage.buckets.${bucketName}`,
        'CHK-STORAGE-NO-MAXSIZE',
        `storage: buckets.${bucketName}: no declara 'maxSizeMb' — el tope de tamaño lo pondría el servidor elegido, y el error de subida que el diseño promete no tendría umbral que lo dispare`
      );
    }
    if ((bucket.visibility ?? 'private') === 'private' && bucket.signedUrlTtlSeconds == null) {
      warnIn(`storage.buckets.${bucketName}`, 'CHK-STORAGE-NO-SIGNED-TTL',
        `storage: buckets.${bucketName}: es private y no declara 'signedUrlTtlSeconds': la URL firmada con la ` +
          `que se lee su contenido caduca, pero el diseño no dice cuándo`
      );
    }
  }

  // mail: qué operaciones mandan correo. Es el único enlace del DSL entre un caso de uso
  // y la salida por correo, así que un nombre que no existe deja la capa apuntando al
  // vacío: el generador no encontraría dónde inyectar el envío y no lo generaría en
  // ninguna parte, sin que nada lo dijera.
  if (mail) {
    for (const opName of mail.sentBy ?? []) {
      if (operationNames.size > 0 && !operationNames.has(opName)) {
        errors.push(`mail: sentBy: la operación '${opName}' no existe en use-cases: operations`);
      }
    }

    // Un correo que sale es un efecto FUERA de este proceso y no lo deshace ninguna
    // transacción: si la operación que lo manda se repite, el destinatario recibe dos.
    // Con N sistemas reintentando —y con un consumidor de eventos, que es at-least-once
    // por definición— eso no es una hipótesis. La guarda existe en el DSL (idempotency en
    // la operación, o la transición de un agregado): lo que no puede pasar es que no haya
    // ninguna y nadie lo haya decidido.
    for (const opName of mail.sentBy ?? []) {
      const op = operations[opName];
      if (!op) continue;
      const guarded = op.idempotency != null || (op.transitions ?? []).length > 0;
      if (!guarded) {
        warnIn(`mail.sentBy.${opName}`, 'CHK-MAIL-OP-UNGUARDED',
          `mail: sentBy: la operación '${opName}' manda correo y no declara 'idempotency' ni ninguna ` +
            `transición: si se repite, el destinatario recibe el mensaje dos veces y eso no lo deshace ` +
            `ninguna transacción`
        );
      }
    }

    // El remitente sin red: con source: data y sin fallback, un dato que no resuelve
    // deja el mensaje sin remitente y el envío falla. Puede ser lo correcto (fallar
    // cerrado antes que enviar desde una dirección que nadie verificó ante el proveedor),
    // pero es una decisión, y el diseño tiene que haberla tomado a sabiendas.
    if (mail.sender?.source === 'data' && !mail.sender.fallback) {
      warnIn('mail.sender', 'CHK-MAIL-SENDER-NO-FALLBACK',
        "mail: sender: es 'data' y no declara 'fallback': un envío cuyo dato no resuelva el remitente no " +
          'sale (falla cerrado). Si eso es lo que se quiere, dilo en su description; si no, declara la dirección de respaldo'
      );
    }

    // La alternativa textual. No es por los clientes de correo de texto —quedan pocos—
    // sino porque los filtros antispam desconfían de un HTML sin ella, y eso no se
    // descubre en ninguna prueba local: se descubre en la carpeta de spam del cliente.
    const parts = mail.delivery?.parts ?? [];
    if (parts.includes('html') && !parts.includes('text')) {
      warnIn('mail.delivery.parts', 'CHK-MAIL-HTML-NO-TEXT',
        "mail: delivery.parts: declara 'html' sin 'text': un correo HTML sin alternativa textual lo penalizan " +
          'los filtros antispam, y eso no falla en ninguna prueba — se ve en la carpeta de spam de quien lo recibe'
      );
    }

    // Validar contra las variables DECLARADAS es lo que evita el fallo más caro: mandar
    // un correo que dice «Tu pedido por  € está confirmado». Sin la declaración, una
    // variable que falta se interpola vacía y el fallo se descubre por la reclamación.
    if (mail.templating?.source === 'data' && !mail.templating.declaredVariables) {
      warnIn('mail.templating', 'CHK-MAIL-NO-DECLARED-VARIABLES',
        "mail: templating: el cuerpo es 'data' y no declara 'declaredVariables': una variable que falte se " +
          'interpolará como vacío y el correo saldrá con un hueco donde iba el dato, sin que nada falle'
      );
    }
  }

  if (payments) checkPayments();

  // payments: cobros con tarjeta a través de una pasarela que se elige al GENERAR. La capa no
  // nombra pasarela, así que todo lo que el generador necesita para cumplirla en cualquiera de
  // ellas tiene que estar enlazado aquí con el resto del diseño: qué operación ejecuta cada
  // acción, de qué campos sale cada dato y qué entidad recuerda cada cobro. Un enlace roto no
  // lo detectaría nadie después: el adaptador se generaría contra un campo que no existe.
  function checkPayments() {
    const capabilities = new Set(payments.capabilities ?? []);
    const recordEntity = payments.record?.entity;
    const triggeredByEvent = new Set(
      Object.values(messaging?.subscriptions ?? {}).map((sub) => sub?.triggers).filter(Boolean)
    );
    const inputFieldsOf = (opName) => {
      const input = operations[opName]?.input;
      return input && typeof input === 'object' ? (input.fields ?? {}) : {};
    };

    // Las operaciones que nombra la capa. Con use-cases aún en plantilla no hay contra qué.
    const named = [
      ['charge.operation', payments.charge?.operation],
      ['capture.operation', payments.capture?.operation],
      ['void.operation', payments.void?.operation],
      ['refund.operation', payments.refund?.operation],
      ['savePaymentMethod.operation', payments.savePaymentMethod?.operation],
      ...Object.entries(payments.outcomes ?? {}).map(([outcome, opName]) => [`outcomes.${outcome}`, opName]),
      ['reconciliation.sweep', payments.reconciliation?.sweep]
    ].filter(([, opName]) => opName);
    for (const [where, opName] of operationNames.size > 0 ? named : []) {
      if (!operationNames.has(opName)) {
        error('CHK-PAYMENTS-OP-UNKNOWN', `payments: ${where}: la operación '${opName}' no existe en use-cases: operations`);
      }
    }

    // El flujo decide qué piezas existen. Con authorize-capture la autorización es un estado
    // por derecho propio —retiene el importe y caduca—, así que necesita quien la capture y
    // quien registre que se autorizó; con single-step ninguna de las dos tiene sentido.
    if (payments.flow === 'authorize-capture') {
      if (!payments.capture) {
        error('CHK-PAYMENTS-FLOW-MISMATCH',
          "payments: flow: authorize-capture sin 'capture': lo autorizado no lo captura nadie y la autorización caduca sola");
      }
      if (!payments.outcomes?.authorized) {
        error('CHK-PAYMENTS-FLOW-MISMATCH',
          "payments: flow: authorize-capture sin 'outcomes.authorized': el servicio no registra que el importe quedó retenido");
      }
    } else if (payments.flow === 'single-step') {
      for (const piece of ['capture', 'outcomes.authorized']) {
        const present = piece === 'capture' ? payments.capture : payments.outcomes?.authorized;
        if (present) {
          error('CHK-PAYMENTS-FLOW-MISMATCH',
            `payments: ${piece}: declarado con flow: single-step, donde autorizar y capturar son el mismo acto`);
        }
      }
    }

    // Cada capacidad es una exigencia a la pasarela y tiene que tener la pieza que la usa; y
    // cada pieza que la usa tiene que declararla, porque es la lista contra la que el generador
    // contrasta su matriz de paridad. Una capacidad sin pieza estrecha sin motivo las pasarelas
    // que sirven el diseño; una pieza sin capacidad se generaría en una que no la cubre.
    const capabilityPieces = {
      'partial-capture': ['capture.amount', payments.capture?.amount],
      'partial-refund': ['refund.amount', payments.refund?.amount],
      'customer-action': ['record.customerAction', payments.record?.customerAction],
      'off-session': ['savePaymentMethod', payments.savePaymentMethod]
    };
    for (const [capability, [piece, present]] of Object.entries(capabilityPieces)) {
      if (capabilities.has(capability) && !present) {
        error('CHK-PAYMENTS-CAPABILITY-UNBACKED',
          `payments: capabilities: declara '${capability}' y no hay '${piece}' que la use`);
      }
      if (!capabilities.has(capability) && present) {
        error('CHK-PAYMENTS-CAPABILITY-UNBACKED',
          `payments: ${piece}: exige la capacidad '${capability}', que capabilities no declara`);
      }
    }
    if (capabilities.has('customer-action') && !payments.outcomes?.actionRequired) {
      error('CHK-PAYMENTS-CAPABILITY-UNBACKED',
        "payments: capabilities: declara 'customer-action' y no hay 'outcomes.actionRequired' que registre que el cobro espera al cliente");
    }
    if (capabilities.has('off-session') !== Boolean(payments.charge?.source?.saved)) {
      error('CHK-PAYMENTS-CAPABILITY-UNBACKED',
        capabilities.has('off-session')
          ? "payments: capabilities: declara 'off-session' y charge.source no tiene 'saved': no hay con qué cobrar sin el cliente"
          : "payments: charge.source.saved: cobrar un medio guardado exige la capacidad 'off-session'");
    }

    // Los campos. El adaptador de cada pasarela se genera contra ellos, así que tienen que estar
    // en el input de su operación y con el tipo que la pasarela entiende.
    const isText = (type) => type === 'string' || (typeof type === 'string' && types.has(type));
    const fieldChecks = [
      [payments.charge?.operation, 'charge.reference', payments.charge?.reference, (t) => t === 'string' || t === 'uuid', 'string o uuid'],
      [payments.charge?.operation, 'charge.amount', payments.charge?.amount, (t) => t === 'decimal', 'decimal'],
      [payments.charge?.operation, 'charge.currency.input', payments.charge?.currency?.input, isText, 'string'],
      [payments.charge?.operation, 'charge.source.token', payments.charge?.source?.token, (t) => t === 'string', 'string'],
      // El medio guardado puede ser la referencia opaca de la pasarela (string) o el id de un registro
      // propio (uuid), que es lo que permite atarlo a su titular sin exponer la de la pasarela.
      [payments.charge?.operation, 'charge.source.saved', payments.charge?.source?.saved, (t) => t === 'string' || t === 'uuid', 'string o uuid'],
      [payments.capture?.operation, 'capture.amount', payments.capture?.amount, (t) => t === 'decimal', 'decimal'],
      [payments.refund?.operation, 'refund.amount', payments.refund?.amount, (t) => t === 'decimal', 'decimal'],
      [payments.refund?.operation, 'refund.reference', payments.refund?.reference, (t) => t === 'string' || t === 'uuid' || Boolean(domain.types?.[t]) && !domain.types[t].fields, 'string, uuid o un value type escalar'],
      [payments.savePaymentMethod?.operation, 'savePaymentMethod.token', payments.savePaymentMethod?.token, (t) => t === 'string', 'string']
    ];
    for (const [opName, where, field, accepts, expected] of fieldChecks) {
      if (!field || !operations[opName]) continue;
      const declared = inputFieldsOf(opName)[field];
      if (!declared) {
        error('CHK-PAYMENTS-FIELD-UNKNOWN',
          `payments: ${where}: '${field}' no es un campo del input de '${opName}'`);
      } else if (!accepts(declared.type)) {
        error('CHK-PAYMENTS-FIELD-UNKNOWN',
          `payments: ${where}: '${field}' es ${declared.type} en el input de '${opName}' y tiene que ser ${expected}`);
      }
    }
    // La referencia de la devolución (corrida payment-go, 2026-11-27): la clave de ESTA devolución ante la pasarela. Tiene
    // que venir siempre —una clave ausente no distingue nada— y solo la tiene la devolución: una captura o una anulación
    // hay como mucho una por cobro, y su clave ya es la del cobro.
    const refundReference = payments.refund?.reference;
    if (refundReference && operations[payments.refund.operation] && inputFieldsOf(payments.refund.operation)[refundReference]?.required !== true) {
      const declared = inputFieldsOf(payments.refund.operation)[refundReference];
      if (declared) {
        error('CHK-PAYMENTS-FIELD-UNKNOWN',
          `payments: refund.reference: '${refundReference}' tiene que ser obligatorio (required: true) en el input de '${payments.refund.operation}': sin ella la clave de la devolución ante la pasarela no distingue nada`);
      }
    }
    // G153 (sonda card-charges, 2026-12-12): con refund.reference el barrido consulta la devolución EN VUELO por su
    // referencia (refundStatus), así que alguien tiene que haberla guardado: un campo con ese nombre en la entidad del
    // registro, o en una hija suya (las devoluciones como entidad, como el diseño de pagos del registry). Sin él, los
    // agentes la guardaban en una columna inventada o en un mapa en memoria que no sobrevive a un reinicio.
    if (refundReference && recordEntity && domain.entities?.[recordEntity] && inputFieldsOf(payments.refund.operation)[refundReference]) {
      const holds = (entityName) => Boolean(domain.entities?.[entityName]?.fields?.[refundReference]);
      const children = Object.values(domain.entities[recordEntity].relations ?? {}).map((relation) => relation?.entity).filter(Boolean);
      if (!holds(recordEntity) && !children.some(holds)) {
        warn('CHK-PAYMENTS-REFUND-REFERENCE-UNSTORED',
          `payments: refund.reference: '${refundReference}' no se guarda en ${recordEntity} ni en ninguna hija suya: el barrido ` +
            `consulta la devolución en vuelo por esa referencia y no tendría de dónde leerla. Declara el campo '${refundReference}' ` +
            `en ${recordEntity} (la devolución en curso o la última) o en la entidad hija de las devoluciones`);
      }
    }
    for (const action of ['capture', 'void']) {
      if (payments[action]?.reference) {
        error('CHK-PAYMENTS-FIELD-UNKNOWN',
          `payments: ${action}.reference: solo la devolución lleva referencia propia (un cobro tiene como mucho una ${action === 'capture' ? 'captura' : 'anulación'}, y su clave es la del cobro)`);
      }
    }
    const currencyParameter = payments.charge?.currency?.parameter;
    if (currencyParameter && manifest && !Object.hasOwn(manifest.parameters ?? {}, currencyParameter)) {
      error('CHK-PAYMENTS-FIELD-UNKNOWN',
        `payments: charge.currency.parameter: '${currencyParameter}' no está declarado en service.parameters`);
    }
    // El umbral del barrido enlazado a un parámetro (DSL 2.33): que exista y sea un entero.
    const unansweredLink = payments.reconciliation?.unansweredAfter;
    if (unansweredLink && manifest) {
      const parameter = manifest.parameters?.[unansweredLink.parameter];
      if (!parameter) {
        error('CHK-PAYMENTS-FIELD-UNKNOWN',
          `payments: reconciliation.unansweredAfter.parameter: '${unansweredLink.parameter}' no está declarado en service.parameters`);
      } else if (parameter.type !== 'int') {
        error('CHK-PAYMENTS-FIELD-UNKNOWN',
          `payments: reconciliation.unansweredAfter.parameter: '${unansweredLink.parameter}' es de tipo ${parameter.type}, y un umbral es un número entero de ${unansweredLink.unit}`);
      }
    }

    // El resumen de la tarjeta al guardar un medio (DSL 2.33, corrida payment de prueba-gelsa, D7). Solo lo puede
    // informar la pasarela: el input trae el token, nunca la tarjeta. Si la entidad que devuelve la operación lleva un
    // value object compuesto obligatorio que el input no trae, nadie lo informa salvo que el diseño diga que es ese.
    const saving = payments.savePaymentMethod;
    const savedEntityName = saving && operations[saving.operation]?.output?.entity;
    const savedFields = savedEntityName ? domain.entities?.[savedEntityName]?.fields : null;
    if (saving && savedFields) {
      const composite = (type) => Boolean(domain.types?.[type]?.fields);
      if (saving.cardDetails) {
        const field = savedFields[saving.cardDetails];
        const unreported = Object.keys(domain.types?.[field?.type]?.fields ?? {}).filter((name) => !SAVED_CARD_FIELDS.includes(name));
        if (!field || !composite(field.type)) {
          error('CHK-PAYMENTS-FIELD-UNKNOWN',
            `payments: savePaymentMethod.cardDetails: '${saving.cardDetails}' tiene que ser un campo de ${savedEntityName} de tipo value object compuesto`);
        } else if (unreported.length > 0) {
          error('CHK-PAYMENTS-FIELD-UNKNOWN',
            `payments: savePaymentMethod.cardDetails: ${field.type} lleva ${unreported.join(', ')}, que la pasarela no informa ` +
              `(solo ${SAVED_CARD_FIELDS.join(', ')})`);
        }
      }
      const inputs = inputFieldsOf(saving.operation);
      for (const [name, field] of Object.entries(savedFields)) {
        if (name === saving.cardDetails || !field?.required || field.id || field.generated || field.computed || field.default !== undefined) continue;
        if (!composite(field.type) || Object.hasOwn(inputs, name)) continue;
        warn('CHK-PAYMENTS-SAVED-CARD-UNSOURCED',
          `payments: savePaymentMethod: ${savedEntityName}.${name} (${field.type}) es obligatorio y el input de '${saving.operation}' ` +
            `no lo trae: solo lo puede informar la pasarela al guardar. Si es el resumen de la tarjeta, declara ` +
            `savePaymentMethod.cardDetails: ${name}`);
      }
    }

    // El registro: la memoria del servicio frente a la pasarela.
    const recordFields = domain.entities?.[recordEntity]?.fields;
    if (recordEntity && entities.size > 0 && !recordFields) {
      error('CHK-PAYMENTS-RECORD-UNKNOWN', `payments: record.entity: '${recordEntity}' no existe en domain: entities`);
    }
    if (recordFields) {
      const enumValues = (type) => domain.types?.[type]?.values;
      const recordChecks = [
        ['gatewayRef', (t) => t === 'string', 'string'],
        ['awaitingSince', (t) => t === 'timestamp', 'timestamp'],
        ['failureReason', (t) => Array.isArray(enumValues(t)), 'un enum del dominio'],
        ['customerAction', (t) => t === 'string' || t === 'json', 'string o json']
      ];
      for (const [key, accepts, expected] of recordChecks) {
        const name = payments.record?.[key];
        if (!name) continue;
        if (!recordFields[name]) {
          error('CHK-PAYMENTS-RECORD-UNKNOWN', `payments: record.${key}: '${name}' no es un campo de ${recordEntity}`);
        } else if (!accepts(recordFields[name].type)) {
          error('CHK-PAYMENTS-RECORD-UNKNOWN',
            `payments: record.${key}: '${name}' es ${recordFields[name].type} en ${recordEntity} y tiene que ser ${expected}`);
        }
      }

      // El motivo del fallo es lo único de un desenlace que cada pasarela dice en su idioma. Con un
      // vocabulario propio del diseño, el adaptador de cada una tendría que adivinar a qué valor
      // traducir, y el mismo diseño fallaría distinto según la pasarela.
      const reasons = enumValues(recordFields[payments.record?.failureReason]?.type);
      if (Array.isArray(reasons)) {
        const sobran = reasons.filter((value) => !FAILURE_REASONS.includes(value));
        const faltan = FAILURE_REASONS.filter((value) => !reasons.includes(value));
        if (sobran.length > 0 || faltan.length > 0) {
          error('CHK-PAYMENTS-FAILURE-VOCABULARY',
            `payments: record.failureReason: el enum ${recordFields[payments.record.failureReason].type} tiene que tener ` +
              `exactamente el vocabulario neutro (${FAILURE_REASONS.join(', ')})` +
              (sobran.length > 0 ? ` — sobran: ${sobran.join(', ')}` : '') +
              (faltan.length > 0 ? ` — faltan: ${faltan.join(', ')}` : ''));
        }
      }

      // Los estados en vuelo de las acciones de seguimiento. Sin ellos, una captura cuya respuesta
      // no llegó no se puede reconciliar —no hay nada que diga que estaba en curso— y una captura
      // y una anulación simultáneas llegan las dos a la pasarela.
      const states = new Set(Object.keys(domain.entities?.[recordEntity]?.lifecycle?.transitions ?? {}));
      const followUps = [
        ['capture', payments.capture, payments.outcomes?.captured],
        ['void', payments.void, payments.outcomes?.canceled],
        ['refund', payments.refund, payments.outcomes?.refunded]
      ];
      for (const [action, spec, outcomeOp] of followUps) {
        if (!spec?.inFlight || !operations[spec.operation]) continue;
        const where = `payments: ${action}.inFlight: '${spec.inFlight}'`;
        if (!states.has(spec.inFlight)) {
          error('CHK-PAYMENTS-INFLIGHT-INVALID', `${where} no es un estado del lifecycle de ${recordEntity}`);
          continue;
        }
        const enters = (operations[spec.operation].transitions ?? [])
          .some((t) => t.entity === recordEntity && t.to === spec.inFlight);
        if (!enters) {
          error('CHK-PAYMENTS-INFLIGHT-INVALID',
            `${where}: '${spec.operation}' no deja el cobro en ese estado antes de llamar a la pasarela`);
        }
        const leaves = (operations[outcomeOp]?.transitions ?? [])
          .some((t) => t.entity === recordEntity && (t.from ?? []).includes(spec.inFlight));
        if (outcomeOp && operations[outcomeOp] && !leaves) {
          error('CHK-PAYMENTS-INFLIGHT-INVALID',
            `${where}: '${outcomeOp}', que aplica su desenlace, no saca el cobro de ese estado`);
        }
      }

      // La guarda permanente contra el doble cargo. La idempotencia de la pasarela no lo es:
      // guarda también los errores con su clave y la olvida pasado un tiempo. Lo que no caduca es
      // una constraint sobre la referencia de negocio, y por eso la referencia tiene que ser —por
      // nombre, igual que el keyField de payload-field— miembro de la clave natural del registro.
      const reference = payments.charge?.reference;
      const naturalKey = persistence?.entities?.[recordEntity]?.naturalKey ?? [];
      const guarded = naturalKey.includes(reference) || recordFields[reference]?.unique === true;
      if (reference && !guarded) {
        error('CHK-PAYMENTS-REFERENCE-UNGUARDED',
          `payments: charge.reference: '${reference}' no participa en la naturalKey de ${recordEntity} ni es unique: ` +
            'nada impide registrar dos cobros para la misma petición, y la idempotencia de la pasarela no es una guarda ' +
            'permanente (guarda también los errores y caduca)');
      }
    }

    const chargeOpName = payments.charge?.operation;
    const chargeOp = operations[chargeOpName];
    // Por evento no hay cliente delante: no hay token recién producido ni nadie que resuelva un
    // 3DS. Lo único con lo que se puede cobrar es un medio guardado.
    const chargedByEvent = Boolean(chargeOp) && triggeredByEvent.has(chargeOpName);
    if (chargedByEvent && !capabilities.has('off-session')) {
      error('CHK-PAYMENTS-ASYNC-NEEDS-OFF-SESSION',
        `payments: charge: '${chargeOpName}' la dispara una suscripción y la capa no declara 'off-session': por ` +
          'evento no hay cliente presente, así que solo se puede cobrar un medio de pago guardado');
    }

    // El TERCER desenlace de una acción de seguimiento. La regla de cada operación suele decir qué pasa si la
    // pasarela confirma y si no contesta; el que falta es el que contesta que NO. Las cuatro corridas
    // payment-checkout del 2026-10-09 lo resolvieron de dos formas, una por generador —keel-spring devolvió el
    // cobro a su estado de origen con un 409; keel-nest lo dejó en vuelo con un 200 para el barrido—, las dos
    // pasaban todos los escenarios y las dos son defendibles. Sin default seguro: obligación que no se acepta.
    for (const [action, spec] of [['capture', payments.capture], ['void', payments.void], ['refund', payments.refund]]) {
      const op = spec?.operation ? operations[spec.operation] : null;
      if (!op) continue;
      if (spec.onRejected == null) {
        obligation(
          'OBL-PAYMENTS-FOLLOWUP-REJECTED',
          `payments.${action}`,
          `payments: ${action}: el diseño no dice qué pasa cuando la pasarela CONTESTA QUE NO a '${spec.operation}' ` +
            '(no cuando no contesta: eso lo resuelve el barrido). Declara onRejected: { error: <code> } —el cobro ' +
            'vuelve al estado de origen y la operación responde ese error— u onRejected: reconcile —se queda en vuelo ' +
            'y lo resuelve el barrido—'
        );
      } else if (typeof spec.onRejected === 'object') {
        const codes = (op.errors ?? []).map((entry) => entry?.code);
        if (!codes.includes(spec.onRejected.error)) {
          error('CHK-PAYMENTS-REJECTED-ERROR-UNKNOWN',
            `payments: ${action}.onRejected.error: '${spec.onRejected.error}' no está en los errors de '${spec.operation}': ` +
              'la operación no tendría con qué responder el rechazo');
        }
      }
    }

    // Varias devoluciones parciales del mismo cobro necesitan una clave cada una ante la pasarela (corrida payment-go,
    // 2026-11-27): con la del cobro, la segunda reutilizaba la de la primera y Stripe la rechazaba —otro importe— o
    // devolvía la respuesta guardada de la primera sin devolver nada —el mismo—. Solo el diseño sabe qué identifica a
    // cada devolución, y no hay default seguro: obligación que no se acepta.
    if (payments.refund?.operation && operations[payments.refund.operation] && capabilities.has('partial-refund') && !payments.refund.reference) {
      obligation(
        'OBL-PAYMENTS-REFUND-REFERENCE',
        'payments.refund',
        `payments: refund: con partial-refund un cobro admite varias devoluciones, y el diseño no dice qué identifica a cada una ` +
          `ante la pasarela. Declara refund.reference: <campo obligatorio del input de '${payments.refund.operation}'> ` +
          '(la clave de negocio de la devolución, p. ej. refundRequestId); sin ella la segunda devolución reutilizaría la clave de idempotencia de la primera'
      );
    }

    // Un cobro por evento con una referencia que YA tiene cobro, en un mensaje distinto (otro eventId: la
    // deduplicación por mensaje no lo ve). La naturalKey impide el segundo cobro, así que lo que queda por decidir
    // es qué se hace con el MENSAJE: confirmarlo como duplicado ya resuelto, o descartarlo para que alguien lo mire.
    // Las mismas corridas lo resolvieron de las dos formas, una por generador.
    if (chargedByEvent) {
      for (const [subName, sub] of Object.entries(messaging?.subscriptions ?? {})) {
        if (sub?.triggers !== chargeOpName || (sub.onFailure?.acknowledgeOn ?? []).length > 0) continue;
        obligation(
          'OBL-PAYMENTS-REFERENCE-REUSED',
          `messaging.subscriptions.${subName}`,
          `messaging: ${subName} dispara el cobro, y el diseño no dice qué se hace con un mensaje DISTINTO cuya ` +
            `referencia (${payments.charge?.reference}) ya tiene cobro: la guarda impide el segundo cobro, pero el ` +
            'mensaje se confirma o se descarta según quien construya. Declara en onFailure.acknowledgeOn el error de ' +
            'la referencia repetida para confirmarlo como duplicado, o acepta por escrito que va al descarte'
        );
      }
    }

    // Los desenlaces. Los dispara el generador, nunca un cliente.
    for (const [outcome, opName] of Object.entries(payments.outcomes ?? {})) {
      const op = operations[opName];
      if (!op) continue;
      if (op.internal !== true) {
        error('CHK-PAYMENTS-OUTCOME-EXPOSED',
          `payments: outcomes.${outcome}: '${opName}' no es internal — si tiene puerta propia, un cliente puede marcar ` +
            'un cobro como resuelto sin que la pasarela haya dicho nada');
      }
      if (recordEntity && !(op.transitions ?? []).some((t) => t.entity === recordEntity)) {
        warn('CHK-PAYMENTS-OUTCOME-NO-TRANSITION',
          `payments: outcomes.${outcome}: '${opName}' no mueve el lifecycle de ${recordEntity}, así que el desenlace ` +
            'no queda registrado y el barrido volvería a encontrar el cobro esperando');
      }
      // Lo que recibe un desenlace tiene que salir de lo que la capa sabe del cobro: la referencia, el
      // id de la pasarela, el motivo de fallo, la acción del cliente y —en la devolución— el importe
      // devuelto. Cualquier otro campo no tiene de dónde salir cuando el desenlace llega por el aviso
      // o por el barrido, y el generador tendría que adivinarlo o dejarlo sin rellenar.
      const named = new Set(
        [payments.charge?.reference, payments.record?.gatewayRef, payments.record?.failureReason, payments.record?.customerAction]
          .filter(Boolean)
      );
      const outcomeInput = op.input && typeof op.input === 'object' ? (op.input.fields ?? {}) : {};
      const unbacked = Object.entries(outcomeInput)
        .filter(([name, field]) => !named.has(name) && !(outcome === 'refunded' && field?.type === 'decimal'))
        .map(([name]) => name);
      if (unbacked.length > 0) {
        warnIn(`payments.outcomes.${outcome}`, 'CHK-PAYMENTS-OUTCOME-INPUT-UNBACKED',
          `payments: outcomes.${outcome}: '${opName}' recibe ${unbacked.join(', ')}, que la capa no nombra: cuando el ` +
            'desenlace llega por el aviso de la pasarela o por el barrido no hay de dónde sacarlo');
      }
      // Quien pidió el cobro por evento no recibe respuesta HTTP: se entera por lo que se publica.
      const reported = ['authorized', 'captured', 'failed', 'actionRequired'].includes(outcome);
      if (chargedByEvent && reported && (op.emits ?? []).length === 0) {
        warnIn(`payments.outcomes.${outcome}`, 'CHK-PAYMENTS-OUTCOME-SILENT',
          `payments: outcomes.${outcome}: el cobro se pide por evento y '${opName}' no emite nada — quien lo pidió ` +
            'no recibe respuesta HTTP y no se entera del desenlace');
      }
    }
    if (payments.refund && !payments.outcomes?.refunded) {
      error('CHK-PAYMENTS-OUTCOME-MISSING',
        "payments: refund: declarado sin 'outcomes.refunded': nadie registra que la devolución se completó");
    }
    if ((payments.void || payments.flow === 'authorize-capture') && !payments.outcomes?.canceled) {
      error('CHK-PAYMENTS-OUTCOME-MISSING',
        payments.void
          ? "payments: void: declarado sin 'outcomes.canceled': nadie registra que la autorización se anuló"
          : "payments: flow: authorize-capture sin 'outcomes.canceled': la autorización caduca y la pasarela la cancela " +
            'sola, y el servicio no tendría dónde registrarlo');
    }

    // El barrido detecta lo que NO ha pasado (una respuesta que no llegó): solo el reloj lo dispara.
    const sweep = operations[payments.reconciliation?.sweep];
    if (sweep && (!sweep.schedule || sweep.kind === 'query')) {
      error('CHK-PAYMENTS-SWEEP-INVALID',
        !sweep.schedule
          ? `payments: reconciliation.sweep: '${payments.reconciliation.sweep}' no declara 'schedule' — nada más lo disparará`
          : `payments: reconciliation.sweep: '${payments.reconciliation.sweep}' es kind: query — reconciliar es corregir el estado`);
    }
  }

  // messaging: eventos publicados que ninguna operación emite. Nada los produciría en
  // ejecución: o falta el emits en la operación que causa el hecho, o el evento sobra.
  // Con use-cases aún en plantilla no hay nada que contrastar (el pending ya lo dice).
  for (const eventName of operationNames.size > 0 ? publishedEvents : []) {
    if (!emittedEvents.has(eventName)) {
      warn('CHK-MSG-EVENT-NOT-EMITTED',
        `messaging: publishing.events.${eventName}: evento declarado pero ninguna operación lo emite (use-cases: emits) — nada lo publicaría`
      );
    }
  }

  // messaging: canales declarados pero sin ningún evento/suscripción que los referencie
  for (const channelName of channels) {
    if (!referencedChannels.has(channelName)) {
      warn('CHK-MSG-CHANNEL-UNUSED',
        `messaging: channels.${channelName}: canal declarado pero sin ningún evento o suscripción que lo referencie`
      );
    }
  }

  // warnings de cobertura
  if (api && !security) {
    warnIn(
      'api',
      'CHK-API-NO-SECURITY',
      'Hay capa api pero no capa security: todos los endpoints quedarían sin regla de acceso explícita'
    );
  }

  const triggeredBySubscription = new Set(
    Object.values(messaging?.subscriptions ?? {}).map((sub) => sub.triggers)
  );
  // Las suscripciones que disparan cada operación, para poder mirar SUS guardas: una operación
  // con dos puertas está protegida en la del broker solo si la suscripción deduplica el mensaje.
  const subscriptionsTriggering = new Map();
  for (const [subName, sub] of Object.entries(messaging?.subscriptions ?? {})) {
    if (!sub?.triggers) continue;
    if (!subscriptionsTriggering.has(sub.triggers)) subscriptionsTriggering.set(sub.triggers, []);
    subscriptionsTriggering.get(sub.triggers).push({ name: subName, sub });
  }
  // Las operaciones a las que el diseño atribuye un efecto externo que no se deshace.
  // Hoy solo el correo; cualquier otro efecto irreversible que el DSL llegue a declarar entra
  // por aquí sin tocar la regla.
  const sendsMailIrreversibly = new Set(mail?.sentBy ?? []);

  /**
   * El estado EN VUELO de una operación: el que es destino de una de sus transiciones y origen
   * de las demás. Es la silueta de la que se deriva una guarda por fila —`queued → sending` y
   * `sending → sent|failed`—, y lo que la distingue de un desenlace.
   */
  const inFlightStateOf = (op) => {
    const transitions = op?.transitions ?? [];
    if (transitions.length < 2) return null;
    const destinos = new Set(transitions.map((t) => t.to));
    const origenes = new Set(transitions.flatMap((t) => t.from ?? []));
    return [...destinos].find((estado) => origenes.has(estado)) ?? null;
  };

  /** ¿La alcanza algo desde fuera del servicio, o solo otra operación? */
  const hasOwnDoor = (opName, op, reachableByHttp) =>
    reachableByHttp || op?.schedule !== undefined || triggeredBySubscription.has(opName);

  // Las que otra operación despacha (`dispatches`, 2.21): esa operación es su disparador.
  const dispatchedOps = new Set(Object.values(operations).flatMap((op) => op?.dispatches ?? []));

  for (const [opName, op] of Object.entries(operations)) {
    const reachableByHttp = Boolean(api && (autoCoversOp(opName) || apiEndpoints.has(opName)));
    const exposed =
      op.internal === true ||
      op.schedule !== undefined ||
      reachableByHttp ||
      triggeredBySubscription.has(opName) ||
      dispatchedOps.has(opName);
    if (!exposed) {
      warn('CHK-USECASES-ORPHAN-OP',
        `use-cases: ${opName}: operación huérfana — sin endpoint, sin subscription, sin schedule, sin internal: true y sin nadie que la despache`
      );
    }

    // La guarda que nada puede observar.
    //
    // Una operación que produce un efecto externo IRREVERSIBLE y lo protege con un estado EN
    // VUELO —destino de una transición y origen de las demás, todo en ella misma— tiene su
    // guarda por FILA: reclamar antes de producir el efecto. Pero si a esa operación no la
    // alcanza ninguna puerta propia (ni endpoint, ni schedule, ni suscripción), el único que
    // la invoca es otra operación del servicio, y entonces **quien serializa es el reclamo de
    // quien la llama**, no la guarda.
    //
    // La consecuencia es sutil y cara: el escenario de no-duplicación que se escribe para ella
    // —«pasadas repetidas no mandan un segundo correo»— pasa en verde con la guarda ROTA,
    // porque el llamante ya no vuelve a ofrecer la fila. Medido en la corrida
    // notification-mailer-mongo: romper la guarda deja la suite entera en verde; romper el
    // reclamo del llamante da tres correos a la misma persona.
    //
    // No es un defecto del diseño —la guarda sigue haciendo falta para la caída entre el
    // efecto y el commit, que ningún arnés de caja negra puede provocar—, así que es una
    // DECISIÓN: o se le da puerta propia, o se acepta por escrito que su única verificación
    // es el gate estático. Lo que no puede pasar es que el contrato prometa medirla.
    if (sendsMailIrreversibly.has(opName) && inFlightStateOf(op) && !hasOwnDoor(opName, op, reachableByHttp)) {
      obligation(
        'OBL-GUARD-UNOBSERVABLE',
        `mail.${opName}`,
        `la operación '${opName}' manda correo y se guarda con el estado en vuelo '${inFlightStateOf(op)}', pero no ` +
          `tiene puerta propia: solo la alcanza otra operación, así que quien impide el segundo envío en cualquier ` +
          `escenario de caja negra es el reclamo de QUIEN LA LLAMA, no esta guarda — el escenario de no-duplicación ` +
          `pasaría en verde con la guarda rota. Dale una puerta propia, o acepta por escrito que su única ` +
          `verificación es infra/check-idempotency.sh y dilo en validation-scenarios.md § Lo que no tiene escenario`
      );
    }

    // Una operación a la que solo alcanza el reloj. No hay puerta por la que un ejecutor
    // de caja negra pueda llamarla, así que ningún escenario la va a ejercitar de verdad:
    // esperar el ciclo es inviable (un barrido diario, más aún) y el escenario o no se
    // escribe —queda un hueco que nadie declaró— o se escribe decorativo, que es peor
    // porque además apaga la sospecha.
    //
    // Lo que separa a un barrido verificable de uno que no lo es NO es que alguien le
    // haya escrito un escenario —FL-PRG-001 existía y era decorativo—, sino si el diseño
    // declara algo que cambie ahí fuera: la pregunta correcta según
    // docs/validation-scenarios.md § Lo que no tiene escenario («no "¿puedo llamarlo?"
    // sino "¿hay algo que cambie ahí fuera según esté bien o mal?"»). Con `transitions`
    // o con `emits`, ese algo está declarado y el escenario se escribe contra el efecto
    // —así se verifica el barrido que despacha correo, sin poder invocarlo—. Sin
    // ninguno de los dos, no hay ni puerta ni efecto declarado: nada que afirmar.
    const sweepEffect = (op.transitions ?? []).length > 0 || (op.emits ?? []).length > 0;
    if (
      op.schedule !== undefined &&
      !reachableByHttp &&
      !triggeredBySubscription.has(opName) &&
      op.internal !== true &&
      !sweepEffect
    ) {
      warnIn(`use-cases.${opName}`, 'CHK-USECASES-SCHEDULE-NO-EFFECT',
        `use-cases: ${opName}: su único disparador es el schedule (${op.schedule.cron}) y no declara transitions ni ` +
          `emits — no hay puerta por la que un ejecutor de caja negra la alcance NI efecto declarado contra el que ` +
          `afirmar, así que cualquier escenario que se le escriba será decorativo. Si su efecto sí se observa, ` +
          `decláralo (la transición o el evento) y escribe el escenario contra él; si su condición de entrada es un ` +
          `umbral de tiempo que ninguna suite puede esperar, decláralo como hueco en validation-scenarios.md ` +
          `§ Lo que no tiene escenario; y si tiene que ser verificable en el pipeline, expón además un disparador manual`
      );
    }

    // DOS PUERTAS con guarda de una sola. Si la operación se alcanza por HTTP y además la dispara
    // una suscripción, la cabecera Idempotency-Key cierra la primera y no existe en la segunda: la
    // mitad de las entradas se ejecuta sin deduplicar. La doctrina ya estaba escrita para las
    // compensaciones («añadir idempotency no basta: sin cabecera se ejecuta sin deduplicar»); esto
    // la generaliza, porque la forma peligrosa no tiene nada de específico de una compensación.
    //
    // No basta con mirar `idempotency`: la puerta del broker puede estar cerrada por su cuenta —con
    // `contract.messageId` en la suscripción, o con una transición irrepetible, que vive en el
    // dominio y cubre las dos—. Solo es error cuando no hay ninguna de las dos.
    if (op.idempotency?.keySource === 'client-key' && reachableByHttp && triggeredBySubscription.has(opName)) {
      const subs = subscriptionsTriggering.get(opName) ?? [];
      const brokerGuarded =
        hasIrrepeatableTransition(op) || subs.every(({ sub }) => sub?.contract?.messageId !== undefined);
      if (!brokerGuarded) {
        const sinGuarda = subs
          .filter(({ sub }) => sub?.contract?.messageId === undefined)
          .map(({ name }) => name)
          .join(', ');
        errors.push(
          `use-cases: ${opName}.idempotency: la operación entra por DOS puertas —su endpoint HTTP y la suscripción ` +
            `${sinGuarda}— y 'client-key' solo cierra la primera: el broker no manda la cabecera Idempotency-Key, así que ` +
            `los mensajes se ejecutan sin deduplicar. Declara la clave como campo del contrato ` +
            `(keySource: payload-field, que llega por las dos), o messaging.subscriptions.${sinGuarda.split(', ')[0]}.contract.messageId, ` +
            `o una transición de lifecycle irrepetible`
        );
      }
    }

    // La clave que ES un campo del input: no depende del transporte, así que llega igual por
    // HTTP y por el canal de eventos. Tiene que existir en el input — nombrar un campo que no
    // está deja el mecanismo apuntando a la nada.
    if (op.idempotency?.keySource === 'payload-field') {
      const keyField = op.idempotency.keyField;
      const inputFields = op.input && typeof op.input === 'object' ? (op.input.fields ?? {}) : {};
      if (!Object.hasOwn(inputFields, keyField)) {
        errors.push(
          `use-cases: ${opName}.idempotency.keyField: '${keyField}' no es un campo del input de la operación — la clave tiene que viajar en el contrato para poder deduplicar por ella`
        );
      }

      // Con payload-field la guarda la PROVOCA el diseño en vez de declararla: es la clave natural
      // si `keyField` participa en la `naturalKey` de la entidad que la operación escribe, y un
      // almacén de claves si no. La comparación es por NOMBRE —no hay otro enlace en el DSL—, así
      // que un input `callerSubject` frente a una naturalKey `[subject]` cae al almacén sin que
      // nada lo diga, aunque una rule en prosa los iguale. Y no son la misma garantía: el almacén
      // caduca y compara la firma del contenido, de modo que un refresco legítimo con otro valor
      // sale como reutilización de la clave. Lo destapó la corrida user-profile (2026-10-01): el
      // diseño escribía «naturalKey es la guarda» en un comentario y el generador hacía lo otro.
      const target = idempotencyTarget(op);
      const naturalKey = naturalKeyOfTarget(op, persistence);
      const storedIn = op.idempotency.storedIn;
      // DSL 2.24: el enlace que faltaba. La clave del input puede acabar, derivada por una rule, en un
      // campo de la entidad que se llama de otra forma (el `eventId` de un evento que se guarda como
      // `dedupeKey`, que comparte con la puerta HTTP), y renombrar no es una salida. `storedIn` nombra
      // ese campo; declararlo y que no lleve a ninguna guarda es una incoherencia, no una pregunta.
      if (storedIn !== undefined) {
        const entityFields = target ? (domain?.entities?.[target]?.fields ?? {}) : {};
        if (!target || !Object.hasOwn(entityFields, storedIn)) {
          error('CHK-USECASES-IDEM-STOREDIN-UNKNOWN',
            `use-cases: ${opName}.idempotency.storedIn: '${storedIn}' no es un campo de ` +
              `${target ? `la entidad ${target}, que es la que la operación escribe` : 'la entidad que la operación escribe (no se resuelve: ni output ni input nombran una entidad, ni hay una sola transición)'} — ` +
              `storedIn nombra el campo en el que acaba guardada la clave`
          );
        } else if (!naturalKey.includes(storedIn)) {
          error('CHK-USECASES-IDEM-STOREDIN-NOT-NATURAL',
            `use-cases: ${opName}.idempotency.storedIn: '${storedIn}' no participa en la naturalKey de ${target} ` +
              `(${naturalKey.length > 0 ? `[${naturalKey.join(', ')}]` : 'no declara ninguna'}), así que no lleva a ninguna guarda: ` +
              `storedIn existe para decir que la constraint de la clave natural es la guarda. Nombra el campo de la naturalKey ` +
              `que guarda la clave, o quita storedIn y deja que la guarda sea el almacén de claves`
          );
        }
      } else if (naturalKey.length > 0 && Object.hasOwn(inputFields, keyField) && !naturalKey.includes(keyField)) {
        warnIn(`use-cases.${opName}.idempotency`, 'CHK-USECASES-IDEM-KEYFIELD-NOT-NATURAL',
          `use-cases: ${opName}.idempotency.keyField: '${keyField}' no participa en la naturalKey de ${target} ` +
            `([${naturalKey.join(', ')}]), así que la guarda no será la constraint sino un almacén de claves que caduca ` +
            `y compara la firma del contenido. Si la guarda que quieres es la clave natural, nombra en keyField el campo ` +
            `del input que la lleva; si no puedes renombrarlo porque la clave acaba en un campo que se llama de otra forma ` +
            `(una rule la deriva), dilo con storedIn: <campo de la naturalKey>. O quita el bloque idempotency y deja que la ` +
            `constraint la dé; si quieres el almacén, acéptalo`
        );
      }
    }

    // DSL 2.17: el ÁMBITO de la clave. Sin él, la clave es global por operación: dos llamantes
    // que eligen la misma Idempotency-Key se ven —el segundo recibe la respuesta del primero, o
    // un 409 de reutilización si la firma difiere—, y en un servicio con varios inquilinos eso
    // es un dato de uno llegando a otro. Que se acote al llamante vivía en una rule en prosa
    // (hallazgo 9 de R9). Los campos tienen que llegar a la operación: del input, o la
    // identidad del llamante, que el servidor estampa en el input.
    for (const field of op.idempotency?.partitionBy ?? []) {
      if (!inputAcceptsName(op, field)) {
        error('CHK-USECASES-IDEM-PARTITION-UNKNOWN',
          `use-cases: ${opName}.idempotency.partitionBy: '${field}' no está en el input de la operación — el ámbito de la clave se compone con lo que la operación recibe`
        );
      }
    }
    // La pregunta, cuando hay a quién acotar: con una identidad del llamante (o un alcance por
    // recurso) el servicio distingue quién pide, y una clave que viaja en la cabecera la elige el
    // cliente — nada impide que dos elijan la misma. Con payload-hash la clave ya incluye todo el
    // input (la identidad estampada también), y con payload-field la guarda es otra.
    const auth = security?.authentication;
    // Un lote no: su clave ya va acotada por el dueño del trabajo (D13, CHK-USECASES-BATCH-KEY-SCOPE).
    if (op.idempotency?.keySource === 'client-key' && !op.idempotency.partitionBy && !op.batch && (auth?.callerIdentity || auth?.scoping)) {
      warnIn(`use-cases.${opName}.idempotency`, 'CHK-USECASES-IDEM-SCOPE-UNDECIDED',
        `use-cases: ${opName}.idempotency: la clave la elige el cliente (client-key) y el servicio distingue llamantes${auth.callerIdentity ? ` ('${auth.callerIdentity.field}')` : ''}, pero no se dice si la clave es GLOBAL o por llamante — sin partitionBy es global: dos llamantes con la misma clave se ven. Declara idempotency.partitionBy (p. ej. [${auth.callerIdentity?.field ?? '<campo>'}]) o acepta que sea global`
      );
    }

    // `idempotency` con `client-key` deduplica el reintento de un llamante que reenvía su clave
    // por la cabecera Idempotency-Key. Sin endpoint HTTP esa cabecera no llega nunca, y lo que
    // se genera es un almacén que nadie puebla: el bloque promete una garantía que nada
    // implementa, y nadie vuelve a mirarlo. El mecanismo correcto depende del disparador.
    //
    // `payload-field` queda FUERA de esta regla, y es justo lo que vino a resolver: si la clave
    // es un campo del cuerpo, no hay cabecera que echar de menos y una operación disparada solo
    // por una suscripción puede declarar idempotencia con todo el sentido.
    if (op.idempotency && op.idempotency.keySource !== 'payload-field' && !reachableByHttp) {
      const alternativa = triggeredBySubscription.has(opName)
        ? `la dispara una suscripción: la reentrega se ataja con contract.messageId en messaging`
        : `no la invoca ningún cliente externo: lo que evita el efecto doble es la clave natural en persistence o una transición de lifecycle irrepetible`;
      errors.push(
        `use-cases: ${opName}.idempotency: la clave llega por la cabecera Idempotency-Key y esta operación no tiene endpoint HTTP que la reciba — ${alternativa}`
      );
    }

    // El contrato de la idempotencia no es rechazar la repetición: es DEVOLVER la
    // respuesta original. Y lo que se guarda de la primera ejecución es el id del
    // recurso creado — con eso se reconstruye la ficha de una entidad, pero no una
    // lista ni una página: esas dependen del estado del resto del sistema en el
    // momento de responder, y para entonces ya cambió. La repetición devolvería algo
    // distinto de lo que devolvió la primera llamada, que es justo lo que promete no
    // hacer. Void no entra: no devolver nada se reproduce solo.
    const output = op.output;
    if (op.idempotency && output && typeof output === 'object' && (output.list || output.paginated)) {
      warnIn(`use-cases.${opName}.idempotency`, 'CHK-USECASES-IDEMPOTENT-LIST',
        `use-cases: ${opName}.idempotency: la respuesta es ${output.paginated ? 'paginada' : 'una lista'} y de la primera ` +
          `ejecución solo se guarda el id del recurso — una repetición no puede devolver la MISMA respuesta, que es lo que ` +
          `la idempotencia promete. O la operación devuelve el recurso creado, o lo que hace falta declarar es que la ` +
          `repetición devuelve el estado actual`
      );
    }

    // El reintento del llamante. Un command expuesto por HTTP lo reenvía cualquiera sin
    // pedir permiso —el móvil que perdió la respuesta, el proxy, el botón pulsado dos
    // veces— y nada del protocolo distingue ese reenvío de una segunda intención. Dos
    // cosas lo atajan y basta con una: `idempotency`, que deduplica en la puerta por la
    // clave del cliente, o una transición irrepetible, que lo rechaza en el dominio. Es el
    // simétrico del aviso de http-clients sobre `retry` sin `idempotency`: allí repetimos
    // nosotros contra un proveedor, aquí nos repiten a nosotros.
    //
    // Dos recortes, y ninguno es por comodidad. El primero es del protocolo: PUT y DELETE
    // son idempotentes por definición —repetirlos converge al mismo estado—, así que la
    // repetición que hace daño llega por POST o PATCH. El segundo separa el daño
    // recuperable del que no: dentro del servicio, un segundo insert lo puede frenar una
    // clave natural en persistence, que es una salida legítima y el DSL no la ve; lo que
    // ninguna clave natural desanda es un evento ya publicado o un encargo ya hecho a otro
    // servidor. Se avisa de eso, que es donde la repetición sale del proceso y ya no vuelve.
    const endpointMethod = api?.endpoints?.[opName]?.method;
    const repeatableMethod = endpointMethod
      ? endpointMethod === 'POST' || endpointMethod === 'PATCH'
      : /^create[A-Z]/.test(opName); // auto: true deriva POST solo del prefijo create
    const escapes = (op.emits ?? []).length > 0 || activatesProvider.has(opName);
    if (
      op.kind === 'command' &&
      reachableByHttp &&
      repeatableMethod &&
      escapes &&
      !op.idempotency &&
      !hasIrrepeatableTransition(op)
    ) {
      const efecto = (op.emits ?? []).length > 0 ? `publica ${op.emits.join(', ')}` : 'encarga trabajo a otro servidor';
      warnIn(
        `use-cases.${opName}`,
        'CHK-USECASES-REPEATABLE-ESCAPES',
        `use-cases: ${opName}: es un command ${endpointMethod ?? 'POST'} que ${efecto}, y no declara ni 'idempotency' ni ` +
          `una transición de lifecycle irrepetible — un reenvío del llamante (timeout, reintento del cliente, doble ` +
          `pulsación) lo hace dos veces, y eso ya salió del servicio: ninguna clave natural lo desanda. Declara ` +
          `idempotency para deduplicar en la puerta, o la transición que lo hace irrepetible en el dominio`
      );
    }
  }

  // Un `input: { entity: X }` proyecta los campos de X, pero una COLECCIÓN de entidades
  // hijas no cabe en esa proyección: el generador la deja fuera y se la pasa al agente.
  // Si el flujo las recibe anidadas —un alta con sus líneas—, el contrato de entrada que
  // el diseño declara no es el que el servicio va a aceptar, y eso no se descubre hasta
  // que alguien escribe el escenario.
  for (const [opName, op] of Object.entries(operations)) {
    // Solo las ESCRITURAS. El input de una query es criterio de búsqueda, no carga: nadie
    // espera mandarle las hijas, así que ahí el aviso sería ruido en todos los diseños que
    // filtran por una entidad con colecciones. Medido: sin este recorte saltaba en quince
    // fixtures de test y en solo dos diseños reales, que son ambos commands.
    if (op.kind !== 'command') continue;
    const inputEntity = op.input?.entity;
    if (!inputEntity) continue;
    const excluded = new Set(op.input?.exclude ?? []);
    for (const [relName, rel] of Object.entries(domain.entities?.[inputEntity]?.relations ?? {})) {
      if (excluded.has(relName)) continue;
      const toMany = rel.cardinality === 'one-to-many' || rel.cardinality === 'many-to-many';
      // Solo las hijas del MISMO agregado: una referencia a otra raíz viaja por id y eso
      // sí cabe en la proyección.
      if (!toMany || aggregateOf.get(rel.entity) !== aggregateOf.get(inputEntity)) continue;
      warnIn(
        `use-cases.${opName}.input.${relName}`,
        'CHK-USECASES-CHILD-NOT-IN-INPUT',
        `use-cases: ${opName}.input: deriva de '${inputEntity}', que tiene la colección '${relName}' de '${rel.entity}' — una colección de entidades hijas no entra en la proyección del input. Si la operación las recibe anidadas, declara el input con 'fields'; si no, sácala con 'input.exclude' para que se vea que es deliberado`
      );
    }
  }

  // Un input derivado de la entidad (`input: { entity }`) lleva sus campos con `default`: el cliente puede mandarlos y
  // sobreescribir el valor del dominio. A veces es lo querido (una preferencia, `currency: EUR`) y a veces es estado que
  // decide el dominio (un contador, un estado de venta), y build no lo adivina: lo deja en la entrada y AVISA. El aviso
  // se decide mirando solo el YAML, así que es de aquí (corrida de control de shop-api: `createProduct` dejaba al
  // cliente fijar `productStatus`, y lo avisaba el generador, no la validación). El campo del lifecycle no entra: lo
  // mueve la máquina de estados y el generador ya lo saca de la entrada.
  for (const [opName, op] of Object.entries(operations)) {
    const inputEntity = op.input?.entity;
    if (!inputEntity) continue;
    const entity = domain.entities?.[inputEntity];
    const excluded = new Set(op.input?.exclude ?? []);
    for (const [fieldName, field] of Object.entries(entity?.fields ?? {})) {
      if (field?.default === undefined || field.generated || field.computed || excluded.has(fieldName)) continue;
      if (fieldName === entity.lifecycle?.field) continue;
      warnIn(
        `use-cases.${opName}.input.${fieldName}`,
        'CHK-USECASES-INPUT-DEFAULT-OVERRIDABLE',
        `use-cases: ${opName}.input: deriva de '${inputEntity}', y su campo '${fieldName}' tiene default — el cliente puede mandarlo y sobreescribir el valor del dominio. Si es estado que decide el dominio, sácalo con 'input.exclude'; si el cliente puede elegirlo, acéptalo en decisions.yaml`
      );
    }
  }

  // El mismo `code` con dos status distintos es diseño válido —una misma condición puede
  // ser 404 en una lectura y 422 en una escritura— pero es contrato público y casi nunca
  // está decidido: sale de haber copiado el code de otra operación sin mirar su status.
  const statusesByCode = new Map();
  for (const [opName, op] of Object.entries(operations)) {
    for (const error of op.errors ?? []) {
      if (!error?.code || error.http === undefined) continue;
      if (!statusesByCode.has(error.code)) statusesByCode.set(error.code, new Map());
      const porStatus = statusesByCode.get(error.code);
      if (!porStatus.has(error.http)) porStatus.set(error.http, []);
      porStatus.get(error.http).push(opName);
    }
  }
  for (const [code, porStatus] of statusesByCode) {
    if (porStatus.size < 2) continue;
    const detalle = [...porStatus]
      .map(([http, ops]) => `${http} en ${ops.join(', ')}`)
      .join('; ');
    warnIn(
      `use-cases.errors.${code}`,
      'CHK-USECASES-CODE-MULTI-STATUS',
      `use-cases: el code '${code}' se declara con status distintos (${detalle}) — el mismo nombre significa dos cosas para quien integra. Es válido si es deliberado; dilo en la descripción del error, porque se escribe igual que una copia sin mirar`
    );
  }

  // Lo que los cuatro agentes de la corrida catalog-extended (2026-11-07) tuvieron que adivinar, cada uno por su cuenta:
  // qué devuelve una consulta de un solo resultado que no lo identifica, de dónde sale un campo de una llamada saliente y
  // si una referencia inexistente es un error en una operación cuando lo es en otra.
  checkUnstatedLookups(layers, warnIn);

  // Los plazos de negocio (DSL 2.26): su forma contra el lifecycle, los parámetros y la operación que caduca.
  checkDeadlines(layers, manifest, error, warnIn);

  // Las invariantes que se hacen cumplir y los derivados estructurados (DSL 2.31).
  checkEntityChecks(layers, error, warn);

  // El ciclo de vida del dato (DSL 2.28): borrado lógico, restauración, retención y datos personales.
  checkDataLifecycle(layers, manifest, error, obligation);

  // El historial de cambios consultable (DSL 2.29): de qué raíces se guarda, quién lo lee y con qué filtros.
  checkHistory(layers, error, obligation);

  // Los lotes con resultado por elemento (DSL 2.30).
  checkBatch(layers, error, obligation);

  // En el modelo documental una entidad interna del agregado NO es una colección propia:
  // va anidada dentro del documento de su raíz, y la auditoría automática puebla el objeto
  // que se guarda, no lo anidado. `audit: all` promete entonces algo que solo se cumple
  // para las raíces, y la diferencia no se ve en ninguna parte.
  // `?? 'all'` porque ESE es el default que declara el schema del DSL (persistence:
  // audit.timestamps), no una suposición sobre el generador: un diseño que no declara
  // `audit` está pidiendo la política 'all' igual que si la escribiera. Sin el default,
  // la regla solo veía los diseños que la declaran a mano — y el que la destapó,
  // notification-mailer-mongo, no la declara.
  if (persistence?.default?.model === 'document' && (persistence.audit?.timestamps ?? 'all') === 'all') {
    for (const [entityName, aggName] of aggregateOf) {
      if (aggregates[aggName]?.root === entityName) continue;
      warnIn(
        `persistence.audit.${entityName}`,
        'CHK-PERSIST-AUDIT-NESTED',
        `persistence: audit 'all' con modelo documental, pero '${entityName}' va anidada dentro de '${aggregates[aggName].root}' y la auditoría automática no la alcanza — si hace falta saber cuándo cambió, sus marcas son campos del dominio (audit: declared), no política`
      );
    }
  }

  // ─── Cobertura de los escenarios, DERIVADA en vez de leída ─────────────────
  //
  // `validation-scenarios.md` es el contrato de equivalencia y el único gate funcional de
  // la generación: lo que no fija, cada generador lo decide por su cuenta. Hasta aquí su
  // matriz de cobertura la escribía el agente y la verificaba el mismo agente, y de las
  // reglas de cobertura solo estaban mecanizadas las nueve que buscan la señal de un
  // mecanismo (la reentrega, el canal caído, la carrera).
  //
  // Lo de abajo cruza el DISEÑO contra el documento: qué operaciones hay, qué errores se
  // declararon, qué estados existen. Sigue siendo lectura de texto —por eso todo es
  // aviso— pero la pregunta ya no la contesta quien escribió la respuesta.
  if (scenarios !== null) {
    const definedFlows = new Set(scenarioBlocks.map((block) => scenarioIdOf(block)));
    const matrix = parseCoverageMatrix(scenarios);

    if (matrix.length > 0) {
      const listed = new Set(matrix.map((row) => row.operation));
      for (const opName of Object.keys(operations)) {
        if (!listed.has(opName)) {
          warn(
            'CHK-SCEN-MATRIX-MISSING-OP',
            `validation-scenarios.md: la operación '${opName}' no tiene fila en la matriz de cobertura — una matriz incompleta significa diseño sin cerrar, y el gate del generador solo puntúa lo que este documento declara`
          );
        }
      }
      for (const row of matrix) {
        if (!operationNames.has(row.operation)) {
          warn(
            'CHK-SCEN-MATRIX-UNKNOWN-OP',
            `validation-scenarios.md: la matriz de cobertura nombra '${row.operation}', que no es una operación de use-cases — o se renombró en el diseño y el documento se quedó atrás, o es un typo que hace parecer cubierto algo que no existe`
          );
          continue;
        }
        // Una fila sin ningún `FL-` pasa por las otras dos: la operación está listada y no
        // hay flujo citado que pueda estar colgando. Parece cobertura y es una fila vacía.
        if (row.flows.length === 0) {
          warn(
            'CHK-SCEN-MATRIX-EMPTY-ROW',
            `validation-scenarios.md: la matriz lista '${row.operation}' sin ningún flujo FL- que la ejercite — la fila parece cobertura y no la hay`
          );
        }
        for (const flow of row.flows) {
          if (!definedFlows.has(flow)) {
            warn(
              'CHK-SCEN-MATRIX-DANGLING-FL',
              `validation-scenarios.md: la matriz dice que '${row.operation}' lo cubre ${flow}, y no encuentro ningún escenario con ese id — la fila parece cobertura y no la hay`
            );
          }
        }
      }
    }

    // Una referencia a un flujo que no existe, en la prosa (la matriz tiene su propio aviso).
    // Nace de recortar un documento: al quitar un escenario, las líneas que remitían a él se
    // quedan («ver FL-TPL-003»), y el agente que genera las lee, busca el bloque y no lo
    // encuentra — lo reporta como hueco o lo ignora, y en los dos casos paga la búsqueda en
    // cada corrida (sonda mailer-guard-mongo, 2026-12-10: cinco ids colgantes). Un aviso por
    // id, con la primera línea que lo cita.
    const matrixFlows = new Set(matrix.flatMap((row) => row.flows));
    const danglingRefs = new Map();
    scenarios.split(/\r?\n/).forEach((line, index) => {
      for (const match of line.matchAll(/\bFL-[A-Za-z0-9]+-\d+(?:-[A-Za-z0-9]+)*/g)) {
        const ref = match[0];
        if (definedFlows.has(ref) || matrixFlows.has(ref) || danglingRefs.has(ref)) continue;
        danglingRefs.set(ref, index + 1);
      }
    });
    for (const [ref, lineNumber] of danglingRefs) {
      warn(
        'CHK-SCEN-DANGLING-REF',
        `validation-scenarios.md:${lineNumber}: cita ${ref}, y ningún escenario tiene ese id — quien genera buscará un flujo que no existe; o se escribe el escenario, o se quita la referencia`
      );
    }

    // Un `code` declarado que ningún escenario provoca es un desenlace que nadie va a
    // ejercitar: el servidor puede no emitirlo nunca y la suite seguiría en verde.
    // Por CODE y no por operación: el mismo `code` lo declaran varias operaciones a
    // propósito (un NOT_FOUND compartido), y avisar una vez por cada una convierte un
    // hueco en cinco líneas que dicen lo mismo — y el resto de la salida en ruido.
    //
    // «Provocado» es DENTRO de un escenario `FL-`, y como token entero. Buscarlo en el
    // documento completo daba por cubierto un code nombrado en la matriz, en una nota de
    // pendientes o dentro de otro más largo (`NOT_FOUND` en `TICKET_NOT_FOUND`).
    // `scenarioBody` y no el bloque crudo: el último de cada sección arrastra la prosa de
    // la siguiente.
    const bodies = scenarioBlocks.map(scenarioBody);
    const provoked = (code) => {
      const token = new RegExp('(?<![A-Z0-9_])' + code + '(?![A-Z0-9_])');
      return bodies.some((body) => token.test(body));
    };
    const codeOwners = new Map();
    for (const [opName, op] of Object.entries(operations)) {
      for (const error of op.errors ?? []) {
        if (!error?.code) continue;
        if (!codeOwners.has(error.code)) codeOwners.set(error.code, []);
        codeOwners.get(error.code).push(opName);
      }
    }
    for (const [code, owners] of codeOwners) {
      if (provoked(code)) continue;
      const donde = owners.length === 1 ? owners[0] : `${owners.length} operaciones: ${owners.join(', ')}`;
      warn(
        'CHK-SCEN-ERROR-UNCOVERED',
        `validation-scenarios.md: no encuentro el code '${code}' (${donde}) en ningún escenario FL- — un error declarado que ningún caso provoca no lo comprueba nadie`
      );
    }

    // Una aserción que ningún arnés de caja negra puede escribir. «Ni DLQ ni reintentos» tiene
    // dos mitades y solo una se ve desde fuera: el descarte deja el mensaje en un destino que
    // se puede leer, pero los reintentos del listener no los expone nada —ni la API, ni el
    // broker, ni el actuator—. Quien traduzca el escenario afirmará la mitad que puede y
    // dará la otra por cubierta, que es peor que no haberla escrito: el `Then` promete una
    // garantía que la fila verde de la matriz no sostiene.
    //
    // Es la forma que más viaja entre diseños —una frase de plantilla—: apareció en
    // `stock-reservation` (dos veces) y en `asset-vault` con las MISMAS palabras, que es lo
    // que la convierte en regla en vez de en la anotación de una corrida.
    for (const bloque of scenarioBlocks) {
      // `\\b` y no `\b`: el segundo es el carácter BACKSPACE, y aquí el fallo es el ESPEJO
      // del que ya documenta el estado del lifecycle — allí la expresión casaba con todo y
      // el aviso salía siempre; aquí no casa con nada y NO SALE NUNCA. El segundo es peor:
      // un aviso que grita se arregla, uno que calla se confunde con no tener hallazgos.
      if (!/(sin|ni)\s+reintentos?\b/i.test(bloque)) continue;
      warn(
        'CHK-SCEN-UNOBSERVABLE-RETRY',
        `validation-scenarios.md: ${scenarioIdOf(bloque)} afirma que no hubo reintentos, y eso no se ve desde fuera: ` +
          `nada expone los reintentos del listener. La mitad observable es que no hay descarte —ese destino sí se ` +
          `lee—; déjala sola, o el Then promete una garantía que su fila verde no sostiene`
      );
    }

    // Un estado que ningún escenario nombra puede ser inalcanzable de verdad, y entonces
    // es diseño muerto; o alcanzable y sin cubrir, y entonces el primero que llegue ahí
    // es un usuario. Las dos cosas se ven igual desde el YAML.
    for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
      const values = entity.lifecycle ? enumValuesOf(entity.fields?.[entity.lifecycle.field]) : null;
      for (const state of values ?? []) {
        // `\\b` y no `\b`: dentro de un template literal, `\b` es el carácter BACKSPACE y
        // la expresión no casa con nada — el aviso salía sobre TODOS los estados, incluidos
        // los que el documento nombra en cada línea.
        if (new RegExp(`\\b${state}\\b`).test(scenarios)) continue;
        warn(
          'CHK-SCEN-STATE-UNREACHED',
          `validation-scenarios.md: ningún escenario nombra el estado '${state}' de ${entityName} — o no lo alcanza nada (y sobra en el lifecycle), o lo alcanza el servicio y no lo comprueba nadie`
        );
      }
    }

    // ─── Lo que un escenario AFIRMA contra lo que el YAML DECLARA ────────────────
    //
    // Las cuatro de abajo salieron de la misma corrida (`catalog`, 2026-09-21), y las cuatro
    // son la misma forma: el `Then` dice algo que el diseño permite comprobar y nadie lo
    // comprobaba. Ninguna la vio `keel validate`; las encontró un agente con la suite ya
    // escrita, que es el sitio más caro para encontrarlas — y el único desde el que la
    // tentación es corregir el escenario para que pase.
    const sections = scenarioBlocks.map((block) => ({ id: scenarioIdOf(block), ...givenWhenThen(scenarioBody(block)) }));

    // La operación que ejercita un When: por su nombre entre comillas invertidas, o por el
    // método y la ruta. La ruta del escenario lleva el prefijo real (`/api/v1`) y la de api
    // no, así que se compara por el FINAL; gana la plantilla más larga que case.
    const endpointRoutes =
      api && api.auto !== true
        ? Object.entries(api.endpoints ?? {}).map(([opName, endpoint]) => {
            const path = String(endpoint?.path ?? '').replace(/^\//, '').replace(/\/$/, '');
            const pattern = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+');
            return {
              opName,
              method: String(endpoint?.method ?? '').toUpperCase(),
              length: path.length,
              re: new RegExp('(^|/)' + pattern + '$')
            };
          })
        : [];
    const whenOperation = (when) => {
      const byName = [...when.matchAll(/`([a-z][A-Za-z0-9]*)`/g)].map((m) => m[1]).find((n) => operationNames.has(n));
      if (byName) return byName;
      const call = /\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/[^\s`?]*)/.exec(when);
      if (!call) return null;
      const target = call[2].replace(/\/$/, '');
      const hits = endpointRoutes.filter((route) => route.method === call[1] && route.re.test(target));
      hits.sort((a, b) => b.length - a.length);
      return hits[0]?.opName ?? null;
    };

    // (1) Contar operaciones es la aserción más fácil de dejar vieja: se escribe una vez y
    // el diseño sigue añadiendo o quitando endpoints. Se contrasta solo con `api.endpoints`
    // explícitos; con `auto`, las rutas no son del diseño y contar sería adivinar.
    if (api && api.auto !== true) {
      const basePath = String(api.basePath ?? '').replace(/\/$/, '');
      const paths = Object.values(api.endpoints ?? {}).map((endpoint) => `${basePath}${endpoint?.path ?? ''}`);
      for (const { id, then } of sections) {
        for (const match of then.matchAll(/\b(\d+)\s+operaciones\s+(?:de|bajo|en)\s+`([^`]+)`/gi)) {
          const prefix = match[2].replace(/\/\*{1,2}$/, '').replace(/\/$/, '');
          const count = paths.filter((p) => p === prefix || p.startsWith(`${prefix}/`)).length;
          if (count === Number(match[1])) continue;
          warn(
            'CHK-SCEN-OP-COUNT',
            `validation-scenarios.md: ${id} cuenta ${match[1]} operaciones bajo '${match[2]}' y api declara ${count} — ` +
              `quien traduzca el escenario tendrá que elegir entre el número y el diseño, y cualquiera de las dos deja una aserción que no mide lo que dice`
          );
        }
      }
    }

    // (1b) La RUTA que un escenario llama tiene que ser la que se sirve. Con un basePath sin versión
    // (`/api`) el generador añade `/v1` (docs/dsl/api.md), y un documento escrito con `/api/jobs`
    // describe un contrato que no existe: los dos agentes de la corrida job-dispatch-cycles
    // (2026-10-07) usaron la ruta servida sin decirlo, y nadie lo vio hasta leer sus informes.
    // Se compara por el FINAL —el endpoint— y se exige el prefijo servido delante; con `auto`, las
    // rutas no son del diseño y no se mira.
    if (api && api.auto !== true && (api.basePath || manifest?.service?.name)) {
      const served = versionedRouteBase(api.basePath ? String(api.basePath).replace(/\/$/, '') : null, manifest?.service?.name ?? '');
      for (const { id, given, when, then } of sections) {
        const text = [given, when, then].join('\n');
        for (const call of text.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/[^\s`?]*)/g)) {
          const target = call[2].replace(/\/$/, '');
          const hit = endpointRoutes.find((route) => route.method === call[1] && route.re.test(target));
          if (!hit) continue;
          const endpointPath = String(api.endpoints?.[hit.opName]?.path ?? '');
          const expected = `${served}${endpointPath.startsWith('/') ? '' : '/'}${endpointPath}`;
          const prefixLength = target.length - (target.match(hit.re)?.[0] ?? '').replace(/^\//, '').length;
          const prefix = target.slice(0, prefixLength).replace(/\/$/, '');
          if (prefix === served) continue;
          warn(
            'CHK-SCEN-ROUTE-UNSERVED',
            `validation-scenarios.md: ${id} llama a ${call[1]} ${call[2]} y la ruta que se sirve es ${expected} ` +
              `(basePath ${api.basePath ?? '(por defecto)'}${served !== String(api.basePath ?? '').replace(/\/$/, '') ? ', con la versión que añade el generador' : ''}) — ` +
              `quien traduzca el escenario tendrá que elegir entre el documento y el servidor. Escribe la ruta servida`
          );
          break;
        }
      }
    }

    // (2) Un `Then` que enumera un payload se lee como EXHAUSTIVO en cuanto el documento
    // tiene la convención «un Then que enumera el cuerpo da por ausentes los campos que no
    // nombra». Dejarse uno es afirmar que no viaja, y el servidor —que sigue a `messaging`—
    // lo manda: el escenario sale rojo contra un servidor correcto. Solo se mira el ítem que
    // nombra el evento Y enumera al menos la mitad de sus campos: nombrar dos no es
    // enumerar, y avisar ahí sería ruido.
    const payloads = Object.entries(messaging?.publishing?.events ?? {}).map(([name, event]) => ({
      name,
      fields: Object.keys(event?.payload ?? {})
    }));
    for (const { id, then } of sections) {
      for (const item of numberedItems(then)) {
        const named = new Set([...item.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
        for (const { name, fields } of payloads) {
          if (!named.has(name) || fields.length === 0) continue;
          const hits = fields.filter((field) => named.has(field));
          if (hits.length < 3 || hits.length * 2 < fields.length) continue;
          const missing = fields.filter((field) => !named.has(field));
          if (missing.length === 0) continue;
          const plural = missing.length > 1;
          warn(
            'CHK-SCEN-EVENT-PAYLOAD-PARTIAL',
            `validation-scenarios.md: ${id} enumera el payload de ${name} y no nombra ${missing.map((f) => `'${f}'`).join(', ')}, ` +
              `que messaging declara — con la convención de ausencia eso es afirmar que no viaja${plural ? 'n' : ''}. ` +
              `Nómbra${plural ? 'los' : 'lo'} con su valor, o di expresamente que no viaja${plural ? 'n' : ''} y por qué`
          );
        }
      }
    }

    // (3) Ordenar por un campo que estampa cada escritura (`updatedAt`) hace que la posición
    // dependa de la ÚLTIMA escritura de cada fila, no de cuándo se creó. Un Given que crea
    // filas y luego mueve algunas de estado —y un Then que afirma quién va primero— depende de
    // un orden que el Given no dice. Se calla cuando el Given habla de la última escritura.
    for (const { id, given, when, then } of sections) {
      const opName = [...when.matchAll(/`([a-z][A-Za-z0-9]*)`/g)].map((m) => m[1]).find((n) => operationNames.has(n));
      const op = operations[opName];
      const firstSort = String(op?.output?.sort?.[0] ?? '').split(':')[0];
      if (!/^(updatedAt|lastModifiedAt|modifiedAt)$/.test(firstSort)) continue;
      if (!/\b(primer|primera|último|última)\b[^.\n]{0,40}\b(elemento|item|resultado|fila)\b|\bel primero\b/i.test(then)) continue;
      if (/(últim[oa]s?\s+(mutaci[oó]n|escritura|transici[oó]n|cambio)|en este orden)/i.test(given)) continue;
      const entity = domain.entities?.[op.output.entity];
      const states = entity?.lifecycle ? enumValuesOf(entity.fields?.[entity.lifecycle.field]) ?? [] : [];
      const initial = entity?.lifecycle ? entity.fields?.[entity.lifecycle.field]?.default ?? states[0] : null;
      const moved = states.filter((state) => state !== initial && given.includes(`\`${state}\``));
      if (moved.length === 0) continue;
      warn(
        'CHK-SCEN-ORDER-BY-MUTATED',
        `validation-scenarios.md: ${id} afirma una posición en ${opName}, que ordena por '${firstSort}', y su Given lleva filas a ` +
          `${moved.map((state) => `'${state}'`).join(', ')} después de crearlas — cada transición reescribe '${firstSort}', así que el orden ` +
          `depende de cuál fue la ÚLTIMA escritura, no la creación. Di en el Given en qué orden ocurren las transiciones`
      );
    }

    // (4) Las convenciones de determinación que el generador puede traducir desde 2.14. Una
    // dicha solo en la prosa es una decisión que el diseño ya tomó y que el código generado
    // no va a respetar hasta que un agente la lea — o que respetará distinto cada corrida.
    const conventions = conventionsSection(scenarios);
    if (conventions) {
      const nulls = manifest?.conventions?.nulls ?? 'include';
      // Las dos promesas se leen por separado y la del nulo manda: «viaja como nulo; nunca se
      // omite» casa también con «se omite», y no es la promesa de omitir.
      const promisesNull = /((?<!\b(?:nunca|no)\s+)viaja\s+como\s+`?nul[lo]|nunca\s+se\s+omite|se\s+serializa\s+como\s+`?null)/i.test(conventions.ausencia ?? '');
      const promisesOmit = !promisesNull && /(no\s+aparece|nunca\s+viaja|se\s+omite|no\s+viaja)/i.test(conventions.ausencia ?? '');
      if (promisesOmit && nulls !== 'omit') {
        warn(
          'CHK-SCEN-CONVENTION-UNBACKED',
          `validation-scenarios.md: la convención de ausencia dice que un campo sin valor no viaja, y el manifiesto no lo declara ` +
            `(conventions.nulls: omit) — el generador serializará los nulos y el agente tendrá que corregirlo clase a clase`
        );
      }
      // Y al revés: la prosa promete el nulo y el manifiesto lo omite. Lo vio la serie de
      // control de la 2.26 en `catalog-extended`: los Then comparaban «cuerpo completo» con
      // nulos que el servidor, con razón, no manda.
      if (promisesNull && nulls === 'omit') {
        warn(
          'CHK-SCEN-CONVENTION-UNBACKED',
          `validation-scenarios.md: la convención de ausencia dice que un campo sin valor viaja como nulo, y el manifiesto ` +
            `declara conventions.nulls: omit — el servidor lo omitirá y los Then que comparan el cuerpo completo esperarán un ` +
            `campo que no llega. Alinea la prosa con el manifiesto, o cambia la convención`
        );
      }
      if (conventions.numeros && /(no\s+se\s+(ajusta|redondea)|se\s+rechaza)/i.test(conventions.numeros)) {
        const policies = scaledDecimalPolicies();
        if (policies.length === 0 || policies.some((policy) => policy !== 'reject')) {
          warn(
            'CHK-SCEN-CONVENTION-UNBACKED',
            `validation-scenarios.md: la convención de números dice que la escala se valida y no se ajusta, y ` +
              (policies.length === 0 ? 'ningún decimal con escala declara' : 'no todos los decimales con escala declaran') +
              ` constraints.scalePolicy: reject — sin eso el generador no rechaza los decimales de más`
          );
        }
      }
      // Nombrar las mayúsculas no es prometer que se ignoran: «distingue mayúsculas», «tal cual»
      // y «compare: exact» dicen lo contrario.
      const ignoresCase =
        /(acentos?|may[uú]sculas)/i.test(conventions.texto ?? '') &&
        /(ignora|insensible|indistint|da\s+igual|sin\s+distinguir|no\s+distingue|plega)/i.test(conventions.texto ?? '') &&
        !/((?<!no\s)distingue\s+may|sensible\s+a\s+may|tal\s+cual|compare:\s*exact)/i.test(conventions.texto ?? '');
      if (ignoresCase) {
        if (!fieldSites.some(({ field }) => field?.compare && field.compare !== 'exact')) {
          warn(
            'CHK-SCEN-CONVENTION-UNBACKED',
            `validation-scenarios.md: la convención de texto dice que se ignoran mayúsculas o acentos, y ningún campo declara ` +
              `compare (ignore-case | ignore-case-accents) — la unicidad y los filtros saldrán sensibles a la caja`
          );
        }
      }
    }

    // (4b) El orden de una colección afirmado en prosa —en un Then o en la convención «Orden»—
    // que el `sort` de la salida no declara, o declara distinto. Sin `sort` el contrato es el
    // orden por id; un escenario que afirma otro sale rojo contra el servidor correcto, o
    // empuja al agente a ordenar a mano desviándose del spec. Lo destapó la serie de control
    // de la 2.26: keel-dotnet se paró en FL-PRD-003-B/-C con `culprit: design`, y keel-spring
    // y keel-nest lo habían improvisado sin decirlo.
    const orderClaims = [];
    const orderPattern = /\bordena(?:d[oa]s?|n)?\s+por\s+`([A-Za-z_][A-Za-z0-9_.]*)`\s*(ascendente|descendente|asc|desc)?/gi;
    for (const { id, when, then } of sections) {
      const opName = [...when.matchAll(/`([a-z][A-Za-z0-9]*)`/g)].map((m) => m[1]).find((n) => operationNames.has(n));
      if (!opName) continue;
      const match = orderPattern.exec(then);
      orderPattern.lastIndex = 0;
      if (match) orderClaims.push({ where: id, opName, field: match[1], direction: match[2] });
    }
    for (const sentence of String(conventions?.orden ?? '').split(/(?<=\.)\s+/)) {
      const opName = [...sentence.matchAll(/`([a-z][A-Za-z0-9]*)`/g)].map((m) => m[1]).find((n) => operationNames.has(n));
      if (!opName) continue;
      const match = orderPattern.exec(sentence);
      orderPattern.lastIndex = 0;
      if (match) orderClaims.push({ where: 'la convención de orden', opName, field: match[1], direction: match[2] });
    }
    const orderReported = new Set();
    for (const { where, opName, field, direction } of orderClaims) {
      const output = operations[opName]?.output;
      if (!output || typeof output !== 'object' || !(output.list || output.paginated)) continue;
      const claimed = /^desc/i.test(direction ?? '') ? 'desc' : direction ? 'asc' : null;
      const [declaredField, declaredDir = 'asc'] = String(output.sort?.[0] ?? '').split(':');
      if (output.sort?.length && declaredField === field && (claimed === null || claimed === declaredDir)) continue;
      if (orderReported.has(opName)) continue;
      orderReported.add(opName);
      warn(
        'CHK-SCEN-ORDER-UNDECLARED',
        `validation-scenarios.md: ${where} afirma que ${opName} ordena por '${field}'${claimed ? ` ${claimed}` : ''}, y su output ` +
          (output.sort?.length
            ? `declara sort: [${output.sort.join(', ')}]`
            : 'no declara sort (el contrato es el orden por id)') +
          ` — el servidor seguirá al YAML. Declara ese orden en output.sort, o corrige el escenario`
      );
    }

    // (4c) La página vacía lleva los totales a cero, también FUERA DE RANGO aunque haya elementos
    // en otras páginas (contrato del cable, wire-contract.md § Página). Tres corridas lo
    // escribieron al revés —catalog-nest, y payment y notifications de prueba-gelsa— y la tercera
    // se paró en KO con el servidor correcto. Por CLÁUSULA (ítem numerado partido por `;`): un
    // Then encadena varias peticiones y los totales de una no son los de la otra.
    const emptyItems = /`?items`?\s*(?::|=)\s*`?\[\s*\]/;
    const nonZeroTotal = /`?total(Elements|Pages)`?\s*(?::|=)\s*`?([1-9]\d*)/;
    for (const { id, when, then } of sections) {
      const opName = whenOperation(when);
      if (operations[opName]?.output?.paginated !== true) continue;
      const items = numberedItems(then);
      const clause = (items.length > 0 ? items : [then])
        .flatMap((item) => item.split(';'))
        .find((part) => emptyItems.test(part) && nonZeroTotal.test(part));
      if (!clause) continue;
      const [, which, value] = nonZeroTotal.exec(clause);
      warn(
        'CHK-SCEN-PAGE-TOTALS',
        `validation-scenarios.md: ${id} afirma en ${opName} una página con items [] y total${which} ${value} — la página ` +
          `vacía o fuera de rango lleva totalElements 0 y totalPages 0 aunque haya elementos en otras páginas, y el ` +
          `servidor seguirá al contrato del cable. Corrige el Then`
      );
    }
    // (4d) Una proyección enumerada en la convención («lleva exactamente `a`, `b`…») es la forma con la que se comparan
    // todos los cuerpos: un campo que la entidad no tiene la hace imposible de cumplir para un servidor correcto. La
    // corrida order de prueba-gelsa dio a `OrderLine` un `orderId` que el dominio no declara, y el agente tuvo que
    // elegir entre el documento y el YAML. «Cada línea» o «cada elemento de `rel`» pasan a la hija.
    for (const claim of projectionClaims(conventionsText(scenarios) ?? '', domain.entities ?? {})) {
      warn(
        'CHK-SCEN-PROJECTION-UNKNOWN-FIELD',
        `validation-scenarios.md: la proyección de ${claim.entity} enumera ${claim.unknown.map((f) => `'${f}'`).join(', ')}, que ` +
          `${claim.entity} no declara en domain (ni como campo ni como relación) — ningún servidor correcto lo devuelve. ` +
          `Declara el campo o la relación en domain, o quítalo de la proyección`
      );
    }
    if (conventions?.paginacion && /fuera\s+de\s+rango/i.test(conventions.paginacion) && /\bsi\s+no\s+hay\b/i.test(conventions.paginacion)) {
      warn(
        'CHK-SCEN-PAGE-TOTALS',
        `validation-scenarios.md: la convención de paginación condiciona los totales a cero de la página fuera de rango a ` +
          `que no haya ningún elemento — el contrato los pone a cero en toda página vacía o fuera de rango. Escríbela así: ` +
          `«página vacía o fuera de rango: items [], totalElements 0 y totalPages 0»`
      );
    }

    // (5) Un Then que afirma en la RESPUESTA un dato que el YAML no pone en ningún contrato.
    // Salió dos veces en la misma corrida (`asset-vault`, 2026-09-28) y el agente eligió al
    // revés cada vez: con la auditoría siguió al YAML y el escenario salió rojo; con la
    // miniatura siguió al escenario y añadió un campo que el diseño no expone. Las dos son la
    // misma contradicción, y ni el careo ni el barrido de huecos la preguntaban.
    const thenItems = (then) => {
      const items = numberedItems(then);
      return items.length > 0 ? items : [then];
    };
    // Lo que el Then dice de la base o de un evento no es la respuesta: ahí el campo puede
    // existir aunque ningún contrato HTTP lo devuelva.
    const notResponse = (item) =>
      /\b(fila|documento|registro|base de datos|colecci[oó]n|tabla|payload)\b/i.test(item) ||
      [...publishedEvents].some((event) => new RegExp(`\\b${event}\\b`).test(item));

    // (5a) Los campos reservados de la auditoría solo viajan con la política `declared`: con
    // `all` las columnas existen para operar, no para que las lea un cliente, y con `none` no
    // existen. Un Then que los afirma pide lo que el generador, con razón, no va a devolver.
    const audit = persistence?.audit ?? {};
    const auditAxes = [
      { axis: 'timestamps', policy: audit.timestamps ?? 'all', names: ['createdAt', 'updatedAt'] },
      { axis: 'authorship', policy: audit.authorship ?? 'none', names: ['createdBy', 'updatedBy'] }
    ];
    for (const { id, when, then } of sections) {
      const opName = whenOperation(when);
      for (const { axis, policy, names } of auditAxes) {
        if (policy === 'declared') continue;
        const hits = new Set();
        for (const item of thenItems(then)) {
          if (notResponse(item)) continue;
          for (const name of names) {
            if (!new RegExp('`' + name + '`').test(item)) continue;
            if (operations[opName]?.output?.fields?.[name]) continue;
            hits.add(name);
          }
        }
        if (hits.size === 0) continue;
        const list = [...hits].map((name) => `'${name}'`).join(', ');
        warn(
          'CHK-SCEN-AUDIT-NOT-EXPOSED',
          `validation-scenarios.md: ${id} afirma ${list} en la respuesta${opName ? ` de ${opName}` : ''} y persistence declara ` +
            `audit.${axis}: ${policy} — con esa política el rastro no aparece en ningún contrato. Si el cliente lo lee, la ` +
            `política es 'declared' con los campos reservados en domain; si no, el Then no lo nombra`
        );
      }
    }

    // (5b) El dato de un `need` sin `exposedAs` sirve para decidir y no sale del servicio. Se
    // delata de dos formas: el Then nombra un campo de la respuesta del proveedor que la salida
    // de la operación no tiene, o repite un literal que el Given puso en boca del proveedor.
    const opOutputFields = (op) => {
      const output = op?.output;
      if (!output || typeof output !== 'object') return new Set();
      const own = Object.keys(output.fields ?? {});
      const fromEntity = Object.keys(domain.entities?.[output.entity]?.fields ?? {});
      return new Set([...own, ...fromEntity]);
    };
    for (const [depName, dep] of Object.entries(dependencies?.dependencies ?? {})) {
      for (const [need, spec] of Object.entries(dep?.needs ?? {})) {
        if (spec?.exposedAs || !spec?.fetchedFrom?.client || !spec?.fetchedFrom?.call) continue;
        const { client, call } = spec.fetchedFrom;
        const callSpec = httpClients?.clients?.[client]?.calls?.[call];
        const providerFields = Object.keys(callSpec?.response?.fields ?? {});
        for (const { id, given, when, then } of sections) {
          const opName = whenOperation(when);
          if (!opName || !(spec.usedBy ?? []).includes(opName)) continue;
          const own = opOutputFields(operations[opName]);
          const response = thenItems(then).filter((item) => !notResponse(item)).join('\n');
          const named = [need, ...providerFields].filter(
            (field) => !own.has(field) && new RegExp('`' + field + '(?![A-Za-z0-9_])').test(response)
          );
          const mention = given.indexOf(`${client}.${call}`);
          const echoed =
            mention < 0
              ? []
              : [...given.slice(mention, mention + 240).matchAll(/"([^"\n]{4,})"/g)]
                  .map((m) => m[1])
                  .filter((literal) => response.includes(`"${literal}"`));
          if (named.length === 0 && echoed.length === 0) continue;
          const evidence = named.length > 0 ? `nombra ${named.map((f) => `'${f}'`).join(', ')}` : `repite "${echoed[0]}", que devolvió ${client}.${call}`;
          warn(
            'CHK-SCEN-NEED-NOT-EXPOSED',
            `validation-scenarios.md: ${id} afirma en la respuesta de ${opName} el dato del need '${need}' (${depName}) — ${evidence} — ` +
              `y el need no declara exposedAs: sin él el dato solo sirve para decidir y no sale del servicio. Declara exposedAs ` +
              `si es parte del contrato, o quita del Then lo que devolvió el proveedor`
          );
        }
      }
    }
  }

  // ─── Unicidad CONDICIONADA sin nombre ─────────────────────────────────────────
  //
  // Un índice `unique` con `when` dice «como mucho uno en ese estado», no «ya existe uno con
  // esos campos». Sin un code propio, el generador solo puede derivar el de los campos
  // (`PRODUCT_IMAGE_PRODUCT_ID_ALREADY_EXISTS`), cuyo mensaje es falso para cualquiera que lo
  // lea: un producto tiene muchas imágenes. La familia sale de la condición.
  for (const [entityName, spec] of Object.entries(persistence?.entities ?? {})) {
    for (const index of spec?.indexes ?? []) {
      if (Array.isArray(index) || !index?.unique || !index.when || index.error) continue;
      const token = conditionalUniquenessToken(index.when);
      const family = FRAMEWORK_ERRORS.uniqueness.conditionalFamilyFor(token);
      const declared = Object.values(operations).some((op) =>
        (op?.errors ?? []).some((e) => (e?.http ?? 409) === 409 && family.test(String(e?.code ?? '')))
      );
      if (declared) continue;
      const entitySnake = String(entityName).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
      warnIn(
        `persistence.entities.${entityName}.indexes.${(index.fields ?? []).join('+')}`,
        'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE',
        `persistence: entities.${entityName}.indexes: el índice único sobre [${(index.fields ?? []).join(', ')}] cuando ` +
          `${index.when.field} = ${JSON.stringify(index.when.equals)} no tiene un error 409 que lo nombre — declara en la operación ` +
          `que escribe ${entityName} un code con '${token}' (p. ej. ${token}_${entitySnake}_ALREADY_EXISTS); si no, el generador ` +
          `solo puede tratar el choque como una carrera (CONCURRENT_MODIFICATION), y el cliente que de verdad pidió un segundo ` +
          `'${index.when.field} = ${JSON.stringify(index.when.equals)}' recibirá un «reintenta» que no se arregla reintentando`
      );
    }
  }

  // ─── Unicidad ACOTADA A LA COLECCIÓN sin nombre ───────────────────────────────
  //
  // El hermano del anterior por el otro lado: un índice único de una entidad INTERNA que
  // incluye la relación a su raíz («dos imágenes del mismo producto no comparten posición»)
  // no dice «ya existe un X con esos campos». La raíz es implícita en la petición —viaja en
  // la ruta— y el otro miembro lo reparte el servicio entre toda la colección, así que pedir
  // un valor ocupado es legal y lo único que rompe la constraint es el estado intermedio del
  // reparto o una carrera. Sin un code propio el generador solo puede derivar el de los
  // campos (`PRODUCT_IMAGE_PRODUCT_POSITION_ALREADY_EXISTS`), que manda al cliente a corregir
  // una entrada correcta; por eso lo trata como carrera, y eso hay que decidirlo, no heredarlo.
  for (const [entityName, spec] of Object.entries(persistence?.entities ?? {})) {
    const aggregate = aggregateOf.get(entityName);
    if (aggregate === undefined || aggregates[aggregate]?.root === entityName) continue;
    const root = aggregates[aggregate].root;
    const backRefs = Object.entries(domain.entities?.[entityName]?.relations ?? {})
      .filter(([, relation]) => relation?.entity === root)
      .map(([relName]) => relName);
    if (backRefs.length === 0) continue;

    for (const index of spec?.indexes ?? []) {
      // El condicionado tiene su propio id: su familia sale de la condición, no de los campos.
      if (Array.isArray(index) || !index?.unique || index.when || index.error) continue;
      const fields = index.fields ?? [];
      const scoped = fields.some((member) => {
        const head = String(member).split('.')[0];
        return backRefs.some((relName) => head === relName || head === `${relName}Id`);
      });
      if (!scoped) continue;
      const snake = (value) =>
        String(value).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
      const derived = `${snake(entityName)}_${fields.map(snake).join('_')}_ALREADY_EXISTS`;
      const family = FRAMEWORK_ERRORS.uniqueness.familyFor(fields.map(snake).join('_'));
      const declared = Object.values(operations).some((op) =>
        (op?.errors ?? []).some((e) => (e?.http ?? 409) === 409 && family.test(String(e?.code ?? '')))
      );
      if (declared) continue;
      warnIn(
        `persistence.entities.${entityName}.indexes.${fields.join('+')}`,
        'CHK-PERSIST-CHILD-UNIQUE-CODE',
        `persistence: entities.${entityName}.indexes: el índice único sobre [${fields.join(', ')}] acota la unicidad a la ` +
          `colección de ${root} (incluye la relación al padre), y ninguna operación declara un error 409 que nombre ese ` +
          `conflicto — el generador no puede llamarlo ${derived}, porque pedir un valor ya ocupado es legal y el servicio ` +
          `reparte el resto de la colección: lo tratará como carrera (CONCURRENT_MODIFICATION). Si dentro del padre ese ` +
          `choque SÍ es un error del cliente, decláralo; si no, esto confirma la carrera`
      );
    }
  }

  // ─── La unicidad que NOMBRA su error (DSL 2.16) ───────────────────────────────
  //
  // `naturalKeyError` y `indexes[].error` dicen qué 409 significa violar cada unicidad. Sin
  // ellos el generador deduce: por los campos (`<CAMPOS>_ALREADY_EXISTS`) o, con una sola
  // unicidad en la entidad, por su único 409 de «ya existe». Con dos o más y un code con otra
  // forma —`APPLICATION_ALREADY_EXISTS` para la clave, `CREDENTIAL_ALREADY_ASSIGNED` para las
  // credenciales— no hay deducción posible, y el choque salía como TODO en el handler: las dos
  // corridas de notification-mailer lo mapearon a mano.
  {
    const conflictCodes = new Set(
      Object.values(operations).flatMap((op) =>
        (op?.errors ?? []).filter((e) => (e?.http ?? 409) === 409).map((e) => String(e?.code ?? ''))
      )
    );
    const snake = (value) =>
      String(value).replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();

    for (const [entityName, spec] of Object.entries(persistence?.entities ?? {})) {
      const named = [
        ...(spec?.naturalKeyError ? [[`naturalKeyError`, spec.naturalKeyError]] : []),
        ...(spec?.indexes ?? [])
          .filter((index) => !Array.isArray(index) && index?.error)
          .map((index) => [`indexes [${(index.fields ?? []).join(', ')}] error`, index.error])
      ];
      for (const [where, code] of named) {
        if (conflictCodes.has(code)) continue;
        error(
          'CHK-PERSIST-UNIQUE-ERROR-UNKNOWN',
          `persistence: entities.${entityName}.${where}: '${code}' no lo declara ninguna operación con http 409 — ` +
            `el error que significa violar una unicidad tiene que existir en el catálogo de errores de quien escribe ${entityName}`
        );
      }

      // Las unicidades de la entidad, contadas como las cuenta el generador: la naturalKey, los
      // campos `unique` del dominio y todos los índices únicos, condicionados incluidos.
      const naturalKey = spec?.naturalKey ?? [];
      const uniqueIndexes = (spec?.indexes ?? []).filter((index) => !Array.isArray(index) && index?.unique);
      const uniqueFields = Object.entries(domain.entities?.[entityName]?.fields ?? {}).filter(
        ([fieldName, field]) => field?.unique && !(naturalKey.length === 1 && naturalKey[0] === fieldName)
      );
      const total = (naturalKey.length > 0 ? 1 : 0) + uniqueIndexes.length + uniqueFields.length;

      // Con UNA sola unicidad —la naturalKey— el generador también deduce: por los campos
      // (`<CAMPOS>_ALREADY_EXISTS`) o por el único 409 de «ya existe» de quien escribe la entidad.
      // Si las operaciones de la entidad declaran 409 y NINGUNO encaja en esa deducción, el choque
      // sale con el code canónico, que no es ninguno de los declarados: la corrida job-dispatch-cycles
      // (2026-10-07) declaraba JOB_ALREADY_ENQUEUED para el duplicado y los DOS servidores
      // devolvían JOB_REFERENCE_ALREADY_EXISTS en la carrera. Sin 409 declarados, el canónico es el
      // default seguro y no se avisa.
      if (total === 1 && naturalKey.length > 0 && !spec?.naturalKeyError) {
        const own = Object.entries(operations).filter(
          ([, op]) =>
            op?.output?.entity === entityName ||
            op?.input?.entity === entityName ||
            (op?.transitions ?? []).some((transition) => transition?.entity === entityName)
        );
        // Los 409 que son de OTRO mecanismo del framework (la carrera y la reutilización de una clave
        // de idempotencia, el bloqueo optimista, una transición inválida) no pueden ser esta colisión.
        const otherMechanism = [
          FRAMEWORK_ERRORS.idempotencyRace.family,
          FRAMEWORK_ERRORS.idempotencyReuse.family,
          FRAMEWORK_ERRORS.concurrency.family,
          FRAMEWORK_ERRORS.invalidTransition.family
        ];
        const ownConflicts = [
          ...new Set(
            own.flatMap(([, op]) => (op?.errors ?? []).filter((e) => (e?.http ?? 409) === 409).map((e) => String(e?.code ?? '')))
          )
        ].filter((code) => !otherMechanism.some((family) => family.test(code)));
        const family = FRAMEWORK_ERRORS.uniqueness.familyFor(naturalKey.map(snake).join('_'));
        const deduced =
          ownConflicts.filter((code) => family.test(code)).length === 1 ||
          ownConflicts.filter((code) => /(^|_)ALREADY_EXISTS$/.test(code)).length === 1;
        if (ownConflicts.length > 0 && !deduced) {
          const canonical = `${snake(entityName)}_${naturalKey.map(snake).join('_')}_ALREADY_EXISTS`;
          warnIn(
            `persistence.entities.${entityName}.naturalKey`,
            'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED',
            `persistence: entities.${entityName}.naturalKey: la clave natural [${naturalKey.join(', ')}] no nombra su error y ` +
              `ninguno de los 409 que declaran las operaciones de ${entityName} (${ownConflicts.join(', ')}) tiene la forma que el ` +
              `generador deduce — el choque (la carrera de dos altas con la misma clave) saldrá como ${canonical}, que no es ninguno ` +
              `de ellos. Si uno es el de esta colisión, nómbralo en naturalKeyError; si el canónico vale, acéptalo en decisions.yaml`
          );
        }
      }
      if (total < 2) continue;

      // Solo las que el generador tiene que deducir por los CAMPOS: la condicionada y la acotada
      // a la colección tienen su propio aviso y su propia familia.
      const aggregate = aggregateOf.get(entityName);
      const root = aggregate === undefined ? null : aggregates[aggregate]?.root;
      const backRefs =
        root && root !== entityName
          ? Object.entries(domain.entities?.[entityName]?.relations ?? {})
              .filter(([, relation]) => relation?.entity === root)
              .map(([relName]) => relName)
          : [];
      const collectionScoped = (fields) =>
        fields.some((member) => {
          const head = String(member).split('.')[0];
          return backRefs.some((relName) => head === relName || head === `${relName}Id`);
        });
      const candidates = [
        ...(naturalKey.length > 0 && !spec.naturalKeyError
          ? [{ scope: `persistence.entities.${entityName}.naturalKey`, label: 'la naturalKey', fields: naturalKey, fix: 'naturalKeyError' }]
          : []),
        ...uniqueIndexes
          .filter((index) => !index.when && !index.error && !collectionScoped(index.fields ?? []))
          .map((index) => ({
            scope: `persistence.entities.${entityName}.indexes.${(index.fields ?? []).join('+')}`,
            label: `el índice único [${(index.fields ?? []).join(', ')}]`,
            fields: index.fields ?? [],
            fix: 'error en el índice'
          }))
      ];
      for (const { scope, label, fields, fix } of candidates) {
        const family = FRAMEWORK_ERRORS.uniqueness.familyFor(fields.map(snake).join('_'));
        if ([...conflictCodes].filter((code) => family.test(code)).length === 1) continue;
        warnIn(
          scope,
          'CHK-PERSIST-UNIQUE-ERROR-UNDECLARED',
          `persistence: entities.${entityName}: ${label} no nombra su error, y ${entityName} tiene ${total} unicidades — el ` +
            `generador no puede deducir cuál de los 409 declarados es el suyo (ninguno se llama ` +
            `${snake(entityName)}_${fields.map(snake).join('_')}_ALREADY_EXISTS ni sigue esa forma). Declara ${fix}; si no, ` +
            `el choque sale con el code canónico del framework y el handler queda con un TODO`
        );
      }
    }
  }

  // ─── Parámetro de DESPLIEGUE dicho solo en prosa ──────────────────────────────
  //
  // La corrida `catalog` no lo reportó como hueco y solo lo delató el diff: una `rule` del
  // dominio decía «la currency de price es la moneda del catálogo, un parámetro de despliegue
  // único para todo el servicio», el YAML no tenía dónde escribirlo, y el agente se inventó
  // el fragmento de configuración, la clave, la variable de entorno y su presencia en los
  // cuatro perfiles — en producción sin default, o sea un despliegue que la olvide no arranca,
  // y eso no quedaba escrito en ninguna parte. Es el mismo patrón que las convenciones de
  // determinación del DSL 2.14: una decisión tomada en prosa que el generador no puede leer.
  {
    const declarados = Object.keys(manifest?.parameters ?? {});
    const prosa = [];
    for (const [entityName, entity] of Object.entries(domain.entities ?? {})) {
      for (const rule of [...(entity?.rules ?? []), ...(entity?.invariants ?? [])]) {
        prosa.push([`domain: entities.${entityName}`, String(rule)]);
      }
    }
    for (const [opName, op] of Object.entries(operations)) {
      for (const rule of [...(op?.rules ?? []), ...(op?.preconditions ?? [])]) {
        prosa.push([`use-cases: operations.${opName}`, String(rule)]);
      }
    }
    const SENAL = /par[áa]metro\s+(?:de\s+(?:despliegue|configuraci[óo]n)|del\s+servicio)/i;
    for (const [where, texto] of prosa) {
      if (!SENAL.test(texto)) continue;
      // Con alguno declarado se da por cubierto: emparejar la frase con el parámetro concreto
      // exigiría leer la prosa, y eso es trabajo de un lector, no de una regexp.
      if (declarados.length > 0) break;
      warn(
        'CHK-SERVICE-PARAM-UNBACKED',
        `${where}: la regla habla de un parámetro de despliegue del servicio y el manifiesto no declara ninguno ` +
          `(service.keel.yaml § parameters) — sin él, quien genere elige la clave de configuración, la variable de ` +
          `entorno, los perfiles en los que aparece y si el arranque falla cuando falta, y ninguna de esas cuatro ` +
          `cosas queda escrita en el diseño: «${texto.slice(0, 90)}${texto.length > 90 ? '…' : ''}»`
      );
      break;
    }
  }

  // ─── El plazo de un rescate, enlazado a un parámetro del servicio (DSL 2.18) ────
  //
  // La corrida notifications declaró `sendingTimeoutMinutes` como parámetro y dijo en prosa que
  // era el plazo del rescate; el generador no podía leer la prosa y usó el suyo (300 s), así que
  // el servicio tenía dos plazos y solo uno era el del diseño. `stalledAfter` es el enlace, y lo
  // que se comprueba aquí es que apunte a algo que exista y que tenga sentido.
  for (const [opName, op] of Object.entries(operations)) {
    for (const transition of op?.transitions ?? []) {
      const link = transition?.stalledAfter;
      if (!link) continue;
      const where =
        `use-cases: operations.${opName}.transitions (${transition.entity}: ` +
        `${(transition.from ?? []).join(', ')} → ${transition.to}).stalledAfter`;
      if (!op.schedule) {
        error(
          'CHK-USECASES-STALLED-AFTER-INVALID',
          `${where}: la operación no es un barrido (no declara schedule), así que no hay rescate al que darle plazo`
        );
      }
      if (!manifest) continue;
      const parameter = manifest.parameters?.[link.parameter];
      if (!parameter) {
        error(
          'CHK-USECASES-STALLED-AFTER-INVALID',
          `${where}: nombra el parámetro '${link.parameter}', que service.keel.yaml § parameters no declara`
        );
      } else if (parameter.type !== 'int') {
        error(
          'CHK-USECASES-STALLED-AFTER-INVALID',
          `${where}: el parámetro '${link.parameter}' es de tipo ${parameter.type}, y un plazo es un número entero de ${link.unit}`
        );
      }
    }
  }

  // Los campos del catálogo estructural con default que el diseño no escribió. Ausente y
  // escrito con el mismo valor generan el mismo código, pero no el mismo diseño: solo el
  // segundo dice que alguien lo decidió. Solo mira la AUSENCIA — nunca el valor — y la lista
  // de campos es la de structural-defaults.js, atada a structural-decisions.md por su test.
  for (const { scope, entry } of implicitDefaults(layers)) {
    warnIn(
      scope,
      'CHK-MODEL-IMPLICIT-DEFAULT',
      `${scope}: no está escrito y se aplicaría '${entry.default}' sin que conste que nadie lo decidiera — ` +
        `${entry.question} Escríbelo explícitamente, aunque sea con ese mismo valor ` +
        `(structural-decisions.md § ${entry.section})`
    );
  }

  return { errors, warnings, pending, obligations, findings };
}

// ─── Lectura de un escenario por secciones ──────────────────────────────────
//
// Un bloque `FL-*` puede tener varios When/Then encadenados: se concatenan por clase, porque
// las comprobaciones que los usan preguntan «¿dice esto el Given?», no «¿en qué paso?».
function givenWhenThen(body) {
  const out = { given: '', when: '', then: '' };
  const marks = [...body.matchAll(/\*\*(Given|When|Then)\*\*/g)];
  marks.forEach((mark, index) => {
    const end = index + 1 < marks.length ? marks[index + 1].index : body.length;
    out[mark[1].toLowerCase()] += `${body.slice(mark.index + mark[0].length, end)}\n`;
  });
  return out;
}

// Los ítems numerados de un Then, cada uno con sus líneas de continuación.
function numberedItems(text) {
  return text.split(/^\s*(?=\d+\.\s)/m).filter((item) => /^\d+\.\s/.test(item));
}

// La sección «Convenciones de determinación» troceada por sus párrafos en negrita
// (**Ausencia.**, **Números.**, **Mayúsculas y acentos.**). Null si el documento no la tiene.
function conventionsSection(text) {
  const body = conventionsText(text);
  if (body === null) return null;
  const out = {};
  // Dos formas en uso: párrafos que empiezan en negrita y una lista (`- **Ausencia vs nulo**: …`).
  for (const para of body.split(/\n\s*\n|\n(?=\s*[-*]\s+\*\*)/)) {
    const head = (/^(?:[-*]\s+)?\*\*([^*]+)\*\*/.exec(para.trim()) ?? [])[1] ?? '';
    if (/ausencia|nulos?/i.test(head)) out.ausencia = para;
    else if (/n[uú]meros|decimal|escala/i.test(head)) out.numeros = para;
    else if (/may[uú]sculas|acentos|texto|colaci[oó]n/i.test(head)) out.texto = para;
    else if (/paginaci[oó]n/i.test(head)) out.paginacion = para;
    else if (/orden/i.test(head)) out.orden = para;
  }
  return out;
}

/**
 * Las proyecciones que la convención enumera con «exactamente» y los campos que su entidad no tiene. Cada viñeta (o
 * párrafo) nombra su entidad en un fragmento entre comillas invertidas (`Order`, o `output: { entity: Payment }`); una
 * frase que empieza por «Cada» habla de la hija: la de la relación que nombra, o la única one-to-many de la entidad.
 */
function projectionClaims(conventions, entities) {
  const members = (entity) => {
    const known = new Set(Object.keys(entity.fields ?? {}));
    for (const relation of Object.keys(entity.relations ?? {})) {
      known.add(relation);
      known.add(`${relation}Id`);
      known.add(`${relation}Ids`);
    }
    return known;
  };
  const claims = [];
  for (const block of conventions.split(/\n(?=\s*[-*]\s)|\n\s*\n/)) {
    const spans = [...block.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    let current = spans.flatMap((span) => span.match(/[A-Z][A-Za-z0-9]*/g) ?? []).find((word) => entities[word]) ?? null;
    if (!current) continue;
    for (const sentence of block.split(/(?<=\.)\s+/)) {
      const at = sentence.search(/exactamente/i);
      if (at < 0) continue;
      let target = current;
      if (/^\s*cada\b/i.test(sentence)) {
        const relations = Object.entries(entities[current]?.relations ?? {});
        const named = relations.find(([name]) => new RegExp('`' + name + '`').test(sentence.slice(0, at)));
        const toMany = relations.filter(([, relation]) => relation?.cardinality === 'one-to-many');
        target = (named ?? (toMany.length === 1 ? toMany[0] : null))?.[1]?.entity ?? null;
      }
      if (!target || !entities[target]) continue;
      const known = members(entities[target]);
      const listed = [...sentence.slice(at).matchAll(/`([a-z][A-Za-z0-9]*)`/g)].map((m) => m[1]);
      const unknown = [...new Set(listed.filter((name) => !known.has(name)))];
      if (unknown.length > 0) claims.push({ entity: target, unknown });
    }
  }
  return claims;
}

/** Si el texto es una URL absoluta http(s) sin marcadores de plantilla. */
function isAbsoluteHttpUrl(text) {
  if (/[${}]/.test(text)) return false;
  try {
    const url = new URL(text);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

/** La entidad de un `input`/`output` de la forma `{ entity: X }`, o null. */
function payloadEntityName(payload) {
  return payload && typeof payload === 'object' && typeof payload.entity === 'string' ? payload.entity : null;
}

/** La entidad que escribe una operación con `idempotency`: la de su output, la de su input o la de su única transición. */
function idempotencyTarget(op) {
  return payloadEntityName(op.output) ?? payloadEntityName(op.input) ?? singleTransitionEntity(op);
}

/** La `naturalKey` de esa entidad, o `[]`. */
function naturalKeyOfTarget(op, persistence) {
  const target = idempotencyTarget(op);
  return target ? (persistence?.entities?.[target]?.naturalKey ?? []) : [];
}

/** La entidad que mueven las `transitions` de una operación, si es una sola; null si no. */
function singleTransitionEntity(op) {
  const entities = new Set((op.transitions ?? []).map((transition) => transition?.entity).filter(Boolean));
  return entities.size === 1 ? [...entities][0] : null;
}
