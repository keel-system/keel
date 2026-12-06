// La sonda del plazo sobre una HIJA del agregado (G46, inc. 7a de PLAN-ROBUSTEZ-GENERADORES.md): el JUnit que
// `scripts/timer-check.js` escribe dentro del proyecto generado de un sujeto con el plazo en una hija
// (keel-core/test/helpers/child-deadline-designs.js) y ejecuta contra el motor que levanta su `infra/`.
//
// Mide lo que el plazo de la raíz no tiene: que el save de la RAÍZ arme el temporizador de la hija que entra en el estado
// (DLC-1, con su transacción), que el handler cargue la raíz por el id de la HIJA y despache `by` con los dos ids
// (DLC-2), y que una hija que ya salió se descarte (DLC-3). El sondeo, el reclamo y el arriendo son los del plazo de la
// raíz, que ya miden DL-4 a DL-10 sobre verification-codes. Los constructores de rehidratación se leen del Java EMITIDO
// (`constructors`): la sonda no recalcula el orden de sus parámetros.

import { subPackage } from '../scaffold/render.js';
import { modelDeadlines, deadlineOwner, childDeadlineMessage, rootByChildFinder } from '@keel-system/keel-core/gen/deadlines';
import { deadlinesClass, deadlineComponent } from '../scaffold/timer.js';

export const CHILD_CLASS_NAME = 'ChildTimerProbeTest';

const cap = (name) => name[0].toUpperCase() + name.slice(1);
const decap = (name) => name[0].toLowerCase() + name.slice(1);

/** Los casos de la hija, con el id que llevan delante en el JUnit. */
export const CHILD_DEADLINE_PROBE_CASES = Object.freeze([
  { id: 'DLC-1', test: 'dlc1_laHijaQueEntraSeArmaEnElSaveDeLaRaiz', what: 'el save de la raíz arma el temporizador de la hija que entra en el estado, en su transacción' },
  { id: 'DLC-2', test: 'dlc2_elVencidoCargaLaRaizPorLaHijaYCaduca', what: 'el handler carga la raíz por el id de la hija y despacha by con los dos ids: la hija caduca' },
  { id: 'DLC-3', test: 'dlc3_unaHijaQueYaSalioSeDescarta', what: 'el temporizador de una hija que ya salió del estado se descarta sin transición' }
]);

/** El sujeto: el primer plazo sobre una hija, con su raíz y su relación. */
export function childTimerSubject(model) {
  const entry = modelDeadlines(model).find(({ entity }) => deadlineOwner(model, entity)?.child);
  if (!entry) throw new Error('el diseño no declara ningún plazo sobre una hija');
  const owner = deadlineOwner(model, entry.entity);
  const operation = (model.services ?? []).flatMap((service) => service.operations ?? []).find((op) => op.name === entry.deadline.by);
  const lateTarget =
    entry.entity.lifecycle.transitions.find((transition) => transition.from === entry.deadline.state)?.to.find((state) => state !== entry.deadline.to) ?? null;
  return { ...entry, owner, operation, lateTarget, enumType: entry.entity.lifecycle.enumType, statusField: entry.entity.lifecycle.field };
}

/** Los sabotajes de la hija: el archivo, qué se cambia y los casos que TIENEN que caer. */
export function childSabotages(model) {
  const { entity, deadline, owner } = childTimerSubject(model);
  const kindConstant = `${entity.name}_${deadline.stateName}`.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
  return {
    'dl-child-no-arm': {
      file: `${owner.root.name}RepositoryImpl.java`,
      find: `                timers.arm(TimerKinds.${kindConstant}, child.`,
      replace: `                if (false) timers.arm(TimerKinds.${kindConstant}, child.`,
      breaks: ['dlc1_laHijaQueEntraSeArmaEnElSaveDeLaRaiz']
    },
    'dl-child-finder': {
      relational: { file: `${owner.root.name}JpaRepository.java`, find: ` c where c.${entity.idField.name} = :`, replace: ` c where r.${owner.root.idField.name} = :` },
      document: { file: `${owner.root.name}MongoRepository.java`, find: /@Query\("\{ '[\w.]+\._id': \?0 \}"\)/, replace: `@Query("{ '_id': ?0 }")` },
      breaks: ['dlc2_elVencidoCargaLaRaizPorLaHijaYCaduca']
    }
  };
}

/**
 * Lo que escribiría el agente, como parches sobre el proyecto generado: el método semántico de la hija (los de transición
 * son privados) y el handler de `by`, que carga la raíz por su id, caduca la hija y guarda la raíz.
 */
export function childTimerProbePatches(model) {
  const { entity, deadline, owner, operation, enumType } = childTimerSubject(model);
  const { rootField, childField } = childDeadlineMessage(owner);
  const repository = `${decap(owner.root.name)}Repository`;
  return [
    {
      file: `${entity.name}.java`,
      find: '    public UUID getId() {',
      replace: `    /** Sonda del plazo sobre una hija (timer-check): el método semántico que escribiría el agente. */
    public void probeTransition(${enumType} target) {
        transitionTo(target);
    }

    /** Sonda del plazo sobre una hija (timer-check): la transición con la hora y los plazos. */
    public void probeTransition(${enumType} target, java.time.Instant now, ${subPackage(model, 'domain.deadline')}.${deadlinesClass(model)} deadlines) {
        transitionTo(target, now, deadlines);
    }

    public UUID getId() {`
    },
    {
      file: `${operation.handlerClass}.java`,
      find: `        throw new UnsupportedOperationException("TODO: ${operation.name}");`,
      replace: `        // Sonda del plazo sobre una hija (timer-check): lo que escribiría el agente.
        var root = ${repository}.findById(command.${rootField}()).orElseThrow();
        root.get${cap(owner.relation.name)}().stream()
                .filter(child -> child.get${cap(entity.idField.name)}().equals(command.${childField}()))
                .findFirst()
                .orElseThrow()
                .probeTransition(${subPackage(model, 'domain.enums')}.${enumType}.${deadline.to});
        ${repository}.save(root);`
    }
  ];
}

/** Los parámetros de un constructor emitido, `[{ type, name }]`, leídos de su firma. */
export function constructorParams(source, className) {
  const match = source.match(new RegExp(`public ${className}\\(([^)]*)\\)`));
  if (!match) throw new Error(`no encuentro el constructor de rehidratación de ${className}`);
  return match[1]
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const at = part.lastIndexOf(' ');
      return { type: part.slice(0, at).trim(), name: part.slice(at + 1) };
    });
}

/** El valor de una sonda para un parámetro que la sonda no fija: cotas pequeñas y válidas. */
function defaultArg({ type, name }) {
  if (name === 'lockVersion' || name === 'version') return 'null';
  if (type === 'String') return '"111111"';
  if (type === 'Instant') return 'since';
  if (type === 'UUID') return 'UUID.randomUUID()';
  if (type === 'Integer' || type === 'int') return '1';
  if (type === 'Long' || type === 'long') return '1L';
  if (type === 'Boolean' || type === 'boolean') return 'false';
  if (type === 'java.math.BigDecimal' || type === 'BigDecimal') return 'java.math.BigDecimal.ONE';
  if (/^List</.test(type)) return 'List.of()';
  return 'null';
}

function support(model, subject) {
  const document = model.persistenceKind === 'document';
  if (document) {
    return {
      imports: ['org.springframework.data.mongodb.core.MongoTemplate', 'org.springframework.data.mongodb.core.query.Criteria', 'org.springframework.data.mongodb.core.query.Query'],
      fields: `    @Autowired
    private MongoTemplate mongo;`,
      clear: 'mongo.remove(new Query(), "keel_timer");',
      count: 'return mongo.count(Query.query(Criteria.where("kind").is(kind).and("entity_id").is(id.toString())), "keel_timer");'
    };
  }
  const mysql = model.stack.database === 'mysql';
  const idParam = mysql ? 'java.nio.ByteBuffer.allocate(16).putLong(id.getMostSignificantBits()).putLong(id.getLeastSignificantBits()).array()' : 'id';
  return {
    imports: ['javax.sql.DataSource', 'org.springframework.jdbc.core.simple.JdbcClient'],
    fields: `    @Autowired
    private DataSource dataSource;

    private JdbcClient jdbc() {
        return JdbcClient.create(dataSource);
    }`,
    clear: 'jdbc().sql("DELETE FROM keel_timer").update();',
    count: `return jdbc().sql("SELECT count(*) FROM keel_timer WHERE kind = :kind AND entity_id = :id").param("kind", kind).param("id", ${idParam}).query(Long.class).single();`
  };
}

/**
 * La clase JUnit de la hija. `constructors` trae la firma emitida de la raíz y de la hija:
 * `{ root: [{ type, name }], child: [{ type, name }] }`.
 */
export function childTimerTestClass(model, { properties = [], constructors }) {
  const subject = childTimerSubject(model);
  const { entity, deadline, kind, owner, enumType, statusField, lateTarget } = subject;
  const root = owner.root;
  const helper = support(model, subject);
  const component = deadlineComponent(entity.name, deadline.stateName);
  const relation = owner.relation.name;
  const caseOf = (id) => CHILD_DEADLINE_PROBE_CASES.find((entry) => entry.id === id);
  const childArgs = constructors.child.map((param) => {
    if (param.name === entity.idField.name) return 'id';
    if (param.name === statusField) return 'status';
    if (param.name === deadline.since) return 'since';
    return defaultArg(param);
  });
  const rootArgs = constructors.root.map((param) => {
    if (param.name === root.idField.name) return 'rootId';
    if (param.name === relation) return 'new ArrayList<>(List.of(hija))';
    return defaultArg(param);
  });
  const getStatus = `get${cap(statusField)}()`;
  const imports = [
    `${subPackage(model, 'domain.enums')}.${enumType}`,
    `${subPackage(model, 'domain.repository')}.${root.name}Repository`,
    `${subPackage(model, 'domain.aggregate')}.${root.name}`,
    `${subPackage(model, 'domain.entity')}.${entity.name}`,
    `${subPackage(model, 'domain.deadline')}.${deadlinesClass(model)}`,
    ...helper.imports,
    'java.time.Duration',
    'java.time.Instant',
    'java.util.ArrayList',
    'java.util.List',
    'java.util.UUID',
    'org.junit.jupiter.api.BeforeEach',
    'org.junit.jupiter.api.Test',
    'org.springframework.beans.factory.annotation.Autowired',
    'org.springframework.boot.test.context.SpringBootTest',
    'org.springframework.test.context.ActiveProfiles',
    'org.springframework.test.util.ReflectionTestUtils',
    'org.springframework.transaction.PlatformTransactionManager',
    'org.springframework.transaction.support.TransactionTemplate',
    'static org.junit.jupiter.api.Assertions.assertEquals'
  ];
  const body = `/**
 * La sonda del plazo sobre una hija (DSL 2.26, G46), escrita por timer-check: ejecuta lo que build emitió contra el motor
 * real. ${entity.name} es hija de ${root.name}; su temporizador lleva el id de la hija y lo arma el save de la raíz.
 */
@SpringBootTest(properties = {
${['"scheduling.enabled=false"', ...properties].map((property) => `        ${property}`).join(',\n')}
})
@ActiveProfiles("local")
class ${CHILD_CLASS_NAME} {

    private static final String KIND = "${kind}";

    @Autowired
    private TimerStore store;

    @Autowired
    private ${root.name}Repository repository;

    @Autowired
    private ${deadlinesClass(model)} deadlines;

    @Autowired
    private List<TimerHandler> handlers;

    @Autowired
    private List<RecurringTimerHandler> recurrings;

    @Autowired
    private PlatformTransactionManager transactionManager;

${helper.fields}

    @BeforeEach
    void limpia() {
        ${helper.clear}
    }

    private long temporizadores(String kind, UUID id) {
        ${helper.count}
    }

    private static ${entity.name} hija(UUID id, ${enumType} status, Instant since) {
        return new ${entity.name}(${childArgs.join(', ')});
    }

    private static ${root.name} raiz(UUID rootId, ${entity.name} hija, Instant since) {
        return new ${root.name}(${rootArgs.join(', ')});
    }

    /** Guarda una raíz nueva con una hija en \`status\` por el adaptador, en una transacción; devuelve [raíz, hija]. */
    private UUID[] guarda(${enumType} status, Instant since, boolean revierte) {
        UUID rootId = UUID.randomUUID();
        UUID childId = UUID.randomUUID();
        new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
            repository.save(raiz(rootId, hija(childId, status, since), since));
            if (revierte) {
                tx.setRollbackOnly();
            }
        });
        return new UUID[] { rootId, childId };
    }

    private ${entity.name} hijaGuardada(UUID rootId, UUID childId) {
        return repository.findById(rootId).orElseThrow().get${cap(relation)}().stream()
                .filter(child -> child.get${cap(entity.idField.name)}().equals(childId))
                .findFirst()
                .orElseThrow();
    }

    private TimerPoller sondeador() {
        TimerPoller poller = new TimerPoller(store, handlers, recurrings, transactionManager);
        ReflectionTestUtils.setField(poller, "maxSleepMs", 30_000L);
        ReflectionTestUtils.setField(poller, "batchSize", 50);
        ReflectionTestUtils.setField(poller, "leaseMs", 60_000L);
        ReflectionTestUtils.setField(poller, "maxAttempts", 10);
        ReflectionTestUtils.setField(poller, "retryDelayMs", 0L);
        return poller;
    }

    /** Una hija con el plazo vencido hace un minuto, con su temporizador armado a mano (no mide el armado). */
    private UUID[] vencida() {
        Instant since = store.dbNow().minus(deadlines.${component}()).minus(Duration.ofMinutes(1));
        UUID[] ids = guarda(${enumType}.${deadline.state}, since, false);
        new TransactionTemplate(transactionManager).executeWithoutResult(tx -> store.arm(KIND, ids[1], since.plus(deadlines.${component}())));
        return ids;
    }

    /** ${caseOf('DLC-1').id}: ${caseOf('DLC-1').what}. */
    @Test
    void ${caseOf('DLC-1').test}() {
        UUID[] ids = guarda(${enumType}.${deadline.state}, store.dbNow(), false);
        assertEquals(1, temporizadores(KIND, ids[1]), "guardar la raíz con una hija que entra en '${deadline.stateName}' no armó el temporizador de la hija");
        assertEquals(0, temporizadores(KIND, ids[0]), "el temporizador se armó con el id de la raíz, no con el de la hija");

        UUID[] revertidos = guarda(${enumType}.${deadline.state}, store.dbNow(), true);
        assertEquals(0, temporizadores(KIND, revertidos[1]), "la transacción revirtió y el temporizador de la hija se quedó: se armó fuera de ella");
    }

    /** ${caseOf('DLC-2').id}: ${caseOf('DLC-2').what} (${rootByChildFinder(owner)}). */
    @Test
    void ${caseOf('DLC-2').test}() {
        UUID[] ids = vencida();

        sondeador().pollOnce();

        assertEquals(${enumType}.${deadline.to}, hijaGuardada(ids[0], ids[1]).${getStatus}, "vencido el plazo, la hija no pasó a '${deadline.toName}'");
        assertEquals(0, temporizadores(KIND, ids[1]), "el temporizador cumplido no se borró");
    }

    /** ${caseOf('DLC-3').id}: ${caseOf('DLC-3').what}. */
    @Test
    void ${caseOf('DLC-3').test}() {
        UUID[] ids = vencida();
        ${lateTarget ? `new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
            ${root.name} found = repository.findById(ids[0]).orElseThrow();
            ${entity.name} child = found.get${cap(relation)}().stream().filter(c -> c.get${cap(entity.idField.name)}().equals(ids[1])).findFirst().orElseThrow();
            child.probeTransition(${enumType}.${lateTarget}, child.get${cap(deadline.since)}(), deadlines);
            repository.save(found);
        });` : ''}

        sondeador().pollOnce();

        assertEquals(0, temporizadores(KIND, ids[1]), "el temporizador de una hija que ya salió del estado no se descartó");
        assertEquals(${enumType}.${lateTarget ?? deadline.to}, hijaGuardada(ids[0], ids[1]).${getStatus}, "el cronómetro movió una hija que ya no estaba en '${deadline.stateName}'");
    }
}`;
  return `package ${subPackage(model, 'infrastructure.timer')};\n\n${[...new Set(imports)].sort().map((name) => `import ${name};`).join('\n')}\n\n${body}`;
}
