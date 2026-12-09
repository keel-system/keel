// Entidades de dominio PURAS (sin JPA, patrón del prototipo de referencia):
// raíces de agregado en domain/aggregate, entidades internas en domain/entity.
// Modelo encapsulado (conventions/domain-modeling.md): constructor completo solo
// para rehidratar desde persistencia, getters (colecciones como vista inmutable),
// guard privado de lifecycle (transitionTo) y TODOs guiados de factory, métodos
// semánticos e invariantes. Sin setters: la mutación es por métodos de negocio
// que escribe el agente. La persistencia vive aparte en
// infrastructure/persistence (XxxJpa + adaptador).

import { clockedSinceNote } from '@keel-system/keel-core/gen/deadlines';
import { idHelperImports } from './ids.js';
import { refIdJava } from './persistence-members.js';
import { javaFile, javaPath, subPackage, javadoc } from './render.js';
import { lateGuardBlock, transitionNeedsClock } from './timer.js';
import { claimedLifecycleLine } from '@keel-system/keel-core/gen/claimed-transitions';
import { invariantMembers } from './entity-checks.js';
import { factoryDutiesClause, semanticRuleClause } from '@keel-system/keel-core/gen/entity-checks';

// Subpaquete de una entidad de dominio según su rol en el agregado.
export function domainSubPackage(entity) {
  return entity.isAggregateRoot ? 'domain.aggregate' : 'domain.entity';
}

// Import del tipo de dominio de un campo resuelto (enum/VO), si aplica.
export function domainTypeImport(model, field) {
  // En un campo colección el tipo importable es el del elemento, no el List<>.
  const typeName = field.elementJavaType ?? field.javaType;
  if (field.kind === 'enum') return `${subPackage(model, 'domain.enums')}.${typeName}`;
  if (field.kind === 'composite') return `${subPackage(model, 'domain.valueobject')}.${typeName}`;
  // Una subida binaria viaja como FileUpload (application.dtos), no como tipo de dominio.
  if (field.kind === 'fileUpload') return `${subPackage(model, 'application.dtos')}.FileUpload`;
  return null;
}

export function generate(model) {
  return model.entities.map((entity) => renderEntity(model, entity));
}

// Campos "planos" de la entidad de dominio: fields del diseño + relaciones
// (internas como tipo de dominio, externas como UUID id con persistence).
export function domainMembers(model, entity) {
  const members = entity.fields.map((field) => ({
    kind: 'field',
    field,
    name: field.name,
    javaType: field.javaType
  }));

  for (const relation of entity.relations) {
    // La back-reference hacia la raíz del agregado no es un miembro del dominio:
    // dentro del agregado el contexto ya es la raíz, y modelarla obligaría al
    // mapeo a recorrer el ciclo hija→padre→hija. Solo existe en la Jpa (FK).
    if (relation.backReference) continue;
    const toMany = relation.cardinality === 'one-to-many' || relation.cardinality === 'many-to-many';
    if (!relation.internal && model.layersPresent.persistence) {
      members.push({ kind: 'externalRef', relation, name: `${relation.name}Id`, ...refIdJava(model, relation.entity) });
    } else {
      members.push({
        kind: toMany ? 'relationMany' : 'relationOne',
        relation,
        name: relation.name,
        javaType: toMany ? `List<${relation.entity}>` : relation.entity
      });
    }
  }
  return members;
}

function renderEntity(model, entity) {
  const imports = new Set();
  const members = domainMembers(model, entity);
  const declarations = [];

  for (const member of members) {
    const lines = [];
    if (member.kind === 'field') {
      const { field } = member;
      for (const name of field.imports) imports.add(name);
      const typeImport = domainTypeImport(model, field);
      if (typeImport) imports.add(typeImport);
      if (field.description) lines.push(`    // ${field.description}`);
      // Un derivado en prosa lo escribe el agente; el estructurado (DSL 2.31) lo calcula el getter que emite build.
      if (field.computed && !field.computedSpec) lines.push(`    // TODO computed: ${field.computed}`);
      if (field.list) {
        // Colección de valores sin identidad (list): lista mutable internamente,
        // expuesta como vista inmutable; la altera solo la raíz por métodos de negocio.
        imports.add('java.util.List');
        imports.add('java.util.ArrayList');
        lines.push(`    private ${field.javaType} ${field.name} = new ArrayList<>();`);
      } else {
        const init = field.initializer ? ` = ${field.initializer}` : '';
        for (const imported of idHelperImports(model, field.initializer)) imports.add(imported);
        lines.push(`    private ${field.javaType} ${field.name}${init};`);
      }
    } else if (member.kind === 'externalRef') {
      for (const imported of member.imports) imports.add(imported);
      lines.push(`    // Referencia a la raíz del agregado ${member.relation.entity} (otro agregado: solo el id).`);
      lines.push(`    private ${member.javaType} ${member.name};`);
    } else {
      imports.add(relatedImport(model, member.relation.entity));
      if (member.kind === 'relationMany') {
        imports.add('java.util.List');
        imports.add('java.util.ArrayList');
        lines.push(`    private ${member.javaType} ${member.name} = new ArrayList<>();`);
      } else {
        lines.push(`    private ${member.javaType} ${member.name};`);
      }
    }
    declarations.push(lines.join('\n'));
  }

  // Concurrencia optimista: la raíz de agregado porta la versión que gestiona el
  // @Version de su XxxJpa. Viaja por el constructor de rehidratación para que el
  // ida-y-vuelta domain↔JPA no la pierda. Es un valor opaco de infraestructura:
  // nadie la muta a mano y no sale al contrato. Un `version` declarado por el
  // diseño es otra cosa (contador de dominio) y ya está entre los members.
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) {
    declarations.push(
      '    // Versión de concurrencia optimista del agregado; la gestiona el @Version\n    // de la XxxJpa. Null hasta la primera persistencia.\n    private Long lockVersion;'
    );
  }

  const header = [];
  if (entity.description) header.push(javadoc(entity.description).trimEnd());
  for (const invariant of entity.invariants) {
    header.push(`// TODO invariante (guarda en el factory y en cada método mutador, ver conventions/domain-modeling.md): ${invariant}`);
  }

  const bodyParts = [];

  // Buffer de eventos: solo en las raíces que el diseño declara emisoras.
  const emitted = model.events.filter((event) => event.aggregates.includes(entity.name));
  if (emitted.length > 0) {
    imports.add('java.util.Collections');
    imports.add('java.util.List');
    imports.add('java.util.ArrayList');
    imports.add(`${subPackage(model, 'domain.events')}.DomainEvent`);
    for (const event of emitted) imports.add(`${subPackage(model, 'domain.events')}.${event.className}`);
    bodyParts.push(renderDomainEvents(emitted, entity.name));
  }

  bodyParts.push(declarations.join('\n\n'));

  // Formato de los value types escalares: el DTO de entrada lo valida, pero lo que no entra
  // por la API no pasa por él, y la clase <Tipo>Format es quien lo hace cumplir en el dominio.
  // Se nombran aquí, campo a campo, porque el sitio donde tienen que llamarse es este:
  // sin decir cuáles, la corrida real solo los puso donde un escenario los exigía.
  const formatGuards = entity.fields.filter((field) => field.inheritedPattern && field.typeName);
  for (const field of formatGuards) {
    imports.add(`${subPackage(model, 'domain.valueobject')}.${field.typeName}Format`);
  }
  const guardTodo = formatGuards.length
    ? [
        '',
        '    // TODO (agente): formato de los value types, tras normalizar, en el factory y en TODO',
        ...formatGuards.map(
          (field) =>
            `    //   método que asigne el campo: ${field.typeName}Format.validate(${field.list ? `cada elemento de ${field.name}` : field.name});`
        )
      ].join('\n')
    : '';

  bodyParts.push(`    // TODO (agente): factory de creación create(...) ${factoryDutiesClause(entity)}
    // (conventions/domain-modeling.md). La mutación va por métodos de negocio, no por setters.${clockedSinceNote(entity) ? `\n    // ${clockedSinceNote(entity)}` : ''}${guardTodo}`);

  if (members.length > 0 || entity.isAggregateRoot) {
    const paramParts = members.map((m) => `${m.javaType} ${m.name}`);
    // Copia defensiva de las colecciones: el toDomain del adaptador entrega una
    // lista inmutable y la raíz debe poder mutarla desde sus métodos de negocio.
    const assignParts = members.map((m) => {
      const isCollection = m.kind === 'relationMany' || m.field?.list;
      return `        this.${m.name} = ${isCollection ? `new ArrayList<>(${m.name})` : m.name};`;
    });
    // La versión de concurrencia entra como último parámetro (solo en raíces).
    if (entity.usesOptimisticLocking && !entity.declaresLockVersion) {
      paramParts.push('Long lockVersion');
      assignParts.push('        this.lockVersion = lockVersion;');
    }
    bodyParts.push(`    // Rehidratación desde persistencia (lo usa el toDomain del adaptador de repositorio):
    // el estado ya es válido y no se revalida. La creación de negocio va por el factory.
    public ${entity.name}(${paramParts.join(', ')}) {
${assignParts.join('\n')}
    }`);
  }

  if (entity.lifecycle) {
    imports.add(`${subPackage(model, 'domain.errors')}.InvalidStateTransitionException`);
    bodyParts.push(renderLifecycle(model, entity, imports));
  }
  // La guarda del agregado (DSL 2.31): ensureInvariants(), sus derivados y sus ayudas (scaffold/entity-checks.js).
  const guard = invariantMembers(model, entity, imports);
  if (guard.members.length > 0) bodyParts.push(guard.members.join('\n\n'));
  const accessors = renderAccessors(members, guard.getters);
  // Getter de la versión (solo raíz): lo usa el toJpa del adaptador para
  // devolver la versión a la XxxJpa antes de persistir.
  const versionAccessor =
    entity.usesOptimisticLocking && !entity.declaresLockVersion
      ? '    public Long getLockVersion() {\n        return lockVersion;\n    }'
      : '';
  bodyParts.push([accessors, versionAccessor].filter(Boolean).join('\n\n'));

  const body = `${header.join('\n')}
public class ${entity.name} {

${bodyParts.join('\n\n')}
}`;

  const pkg = domainSubPackage(entity);
  return {
    path: javaPath(model, pkg, entity.name),
    content: javaFile(subPackage(model, pkg), [...imports], body)
  };

  function relatedImport(model, entityName) {
    const related = model.entities.find((e) => e.name === entityName);
    const relatedPkg = related ? domainSubPackage(related) : 'domain.entity';
    return `${subPackage(model, relatedPkg)}.${entityName}`;
  }
}

// Acumulación de eventos de dominio en la raíz: el método de negocio que
// provoca el cambio hace raise(...); el adaptador de repositorio drena el
// buffer al persistir (conventions/domain-modeling.md). El agregado no conoce
// Spring ni el broker: solo registra lo que ocurrió.
function renderDomainEvents(emitted, entityName) {
  const pending = emitted
    .map((event) => {
      const args = event.fields.map((f) => f.name).join(', ');
      // Solo las operaciones de ESTE agregado: un evento que emiten dos raíces distintas se
      // genera en las dos, y citarle a cada una las operaciones de la otra manda a escribir
      // el raise() donde no va.
      const origin = event.emittedBy
        .filter((e) => e.aggregate === entityName)
        .map((e) => e.operation)
        .join(', ');
      return `    // TODO (agente): emitir ${event.name} en el método de negocio de ${origin || 'la operación que lo declara'}:
    //   raise(${event.className}.of(${args}));`;
    })
    .join('\n');

  return `    // ─── Eventos de dominio ───────────────────────────────────────────────────
    // Se acumulan aquí y salen por pullDomainEvents() al persistir; nadie más
    // construye eventos de este agregado.
    private final List<DomainEvent> domainEvents = new ArrayList<>();

${pending}

    protected void raise(DomainEvent event) {
        domainEvents.add(event);
    }

    /** Vacía el buffer y devuelve lo acumulado; lo llama el adaptador de repositorio. */
    public List<DomainEvent> pullDomainEvents() {
        List<DomainEvent> pending = Collections.unmodifiableList(new ArrayList<>(domainEvents));
        domainEvents.clear();
        return pending;
    }`;
}

function renderLifecycle(model, entity, imports) {
  imports.add('java.util.Map');
  imports.add('java.util.Set');
  const { field, enumType, transitions } = entity.lifecycle;
  const entries = transitions
    .map(({ from, to }) => {
      const targets = to.map((state) => `${enumType}.${state}`).join(', ');
      return `        ${enumType}.${from}, Set.of(${targets})`;
    })
    .join(',\n');

  // El diseño dice qué operación ejecuta cada transición (use-cases.<op>.transitions):
  // nombrarla aquí es lo que ata el método semántico a su handler. Sin ella el TODO
  // queda sin destinatario y el estado acaba mutándose desde fuera del agregado.
  const executedBy = entity.lifecycle.executedBy ?? {};
  const semanticTodos = transitions
    .flatMap(({ from, to }) =>
      to.map((state) => {
        // La aplica un reclamo de cola y ninguna otra operación (G68): sin método semántico.
        const claimed = claimedLifecycleLine(entity.lifecycle, from, state);
        if (claimed) return `    // ${claimed}`;
        const ops = executedBy[`${from}|${state}`] ?? [];
        const origin = ops.length ? ` (lo ejecuta ${ops.join(', ')})` : '';
        // Si la transición sale de un estado con plazo (DSL 2.26), el método recibe la hora y los plazos vigentes.
        const args = transitionNeedsClock(entity, from, state) ? `${enumType}.${state}, now, deadlines` : `${enumType}.${state}`;
        return `    // TODO (agente): método semántico ${from} → ${state}${origin} ${semanticRuleClause(entity)} y llame a transitionTo(${args}).`;
      })
    )
    .join('\n');

  const guarded = lateGuardBlock(model, entity, imports);
  const guard = guarded ?? `    // Guard interno del lifecycle: lo llaman los métodos semánticos, nunca un handler.
    private void transitionTo(${enumType} target) {
        if (!TRANSITIONS.getOrDefault(${field}, Set.of()).contains(target)) {
            throw new InvalidStateTransitionException(${field}.name(), target.name());
        }
        this.${field} = target;
    }`;
  return `    // Transiciones válidas del lifecycle del diseño; un estado con Set.of() es terminal.
    private static final Map<${enumType}, Set<${enumType}>> TRANSITIONS = Map.of(
${entries}
    );

${semanticTodos}

${guard}`;
}

// Solo getters: el dominio no expone setters (conventions/domain-modeling.md).
// Las colecciones salen como vista inmutable; el alta/baja de hijas la gobiernan
// métodos de negocio de la raíz que escribe el agente.
function renderAccessors(members, overrides = new Map()) {
  const accessors = [];
  for (const { kind, name, javaType, field } of members) {
    if (overrides.has(name)) {
      accessors.push(overrides.get(name));
      continue;
    }
    const isCollection = kind === 'relationMany' || field?.list;
    const value = isCollection ? `List.copyOf(${name})` : name;
    accessors.push(`    public ${javaType} get${capitalize(name)}() {\n        return ${value};\n    }`);
  }
  return accessors.join('\n\n');
}

export function capitalize(name) {
  return name[0].toUpperCase() + name.slice(1);
}
