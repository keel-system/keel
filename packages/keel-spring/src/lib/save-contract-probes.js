// Las sondas del CONTRATO DEL SAVE cuando abre su propia transacción (PersistenceErrors, src/scaffold/persistence-errors.js):
// una clase JUnit que scripts/claim-check.js escribe dentro del proyecto generado, junto a la del reclamo, y que llama al
// PUERTO de la raíz contra el motor real de infra/.
//
// Por qué existe (corrida payment-spring, 2026-11-28). Las operaciones que se despachan sin transacción (los pagos: la
// llamada a la pasarela no puede ir dentro de una) leen el agregado en una transacción y lo guardan en otra. Ahí:
//   · el save partía de la fila GESTIONADA recién leída y le asignaba la versión del dominio, que Hibernate ignora: una
//     escritura confirmada en medio se pisaba sin conflicto (dos capturas del mismo cobro escribían las dos);
//   · la violación de una clave natural llegaba al handler como DataIntegrityViolationException de Spring, que la capa de
//     aplicación no puede nombrar, en vez del error que el diseño declara.
// Ninguno de los dos rompe un escenario feliz ni se ve con javac: los dos el agente los parcheaba a mano.
//
// Los casos (los ids son los nombres de los métodos, que es lo que compara claim-check con --sabotage):
//   SC-1 un save con la versión LEÍDA antes de otra escritura confirmada da el error de concurrencia del diseño;
//   SC-2 y no pisa lo que confirmó la otra escritura (la versión de la fila es la del ganador);
//   SC-3 una clave natural repetida da el error que el diseño nombra para ella, no el de Spring;
//   SC-4 guardados encadenados con la versión que devuelve cada uno no dan un conflicto falso (control);
//   SC-5 dentro de una transacción AJENA el save no traduce: el fallo es del commit del llamante (solo relacional);
//   SC-6 el despacho de otro caso de uso que abre la transacción (PersistenceErrors.dispatched, lo que envuelve el
//        CommandDispatcherAdapter) traduce el fallo de SU commit al error del diseño (solo relacional). Corrida
//        payment-spring (2026-11-30): sin él, PaymentOutcomeApplier recibía la excepción de Spring y el agente reescribió
//        el adaptador. La mitad «con transacción ambiente no traduce» no se puede discriminar desde aquí: ese fallo salta
//        en el commit del llamante, fuera del despacho, con guarda o sin ella.

import { constructorArgs } from './finder-probes.js';
import { rescueTiming } from './claim-probes.js';
import { domainMembers } from '../scaffold/entities.js';
import { constraintErrors, declaredConcurrencyError } from '@keel-system/keel-core/gen/constraint-errors';

export const SAVE_CLASS_NAME = 'SaveContractCheckTest';

export const SAVE_CASES = Object.freeze({
  staleRejected: 'sc1_unaVersionLeidaAntesDeOtraEscrituraDaElConflictoDelDiseno',
  winnerKept: 'sc2_elGuardadoRancioNoPisaAlGanador',
  naturalKey: 'sc3_unaClaveNaturalRepetidaDaElErrorDelDiseno',
  chained: 'sc4_guardadosEncadenadosNoDanUnConflictoFalso',
  foreignTx: 'sc5_dentroDeUnaTransaccionAjenaElSaveNoTraduce',
  dispatched: 'sc6_elDespachoQueAbreLaTransaccionTraduceSuCommit'
});

/** Cada sabotaje de lo emitido y los casos en los que tiene que caer, ni uno más ni uno menos. */
export const SAVE_SABOTAGE_CASES = Object.freeze({
  // PersistenceErrors.expectVersion deja de comparar: el guardado rancio pasa y pisa al ganador.
  'stale-version': [SAVE_CASES.staleRejected, SAVE_CASES.winnerKept],
  // asContractError devuelve el fallo tal cual: llega la excepción de Spring.
  'raw-own-tx': [SAVE_CASES.staleRejected, SAVE_CASES.naturalKey],
  // opensItsTransaction responde siempre que sí: también traduce dentro de una transacción ajena.
  'translate-foreign-tx': [SAVE_CASES.foreignTx],
  // dispatched relanza el fallo de Spring tal cual.
  'raw-dispatch': [SAVE_CASES.dispatched],
  // G69: sin error de concurrencia declarado, asContractError deja la excepción de Spring (solo con ese diseño).
  'undeclared-conflict': [SAVE_CASES.staleRejected]
});

/** Los sabotajes, sobre PersistenceErrors.java emitido: `[buscar, sustituir]`. Todos compilan. */
export const SAVE_SABOTAGES = Object.freeze({
  'stale-version': ['if (read != null && stored != null && read.longValue() != stored.longValue()) {', 'if (false && read != null && stored != null) {'],
  'raw-own-tx': ['    public static RuntimeException asContractError(RuntimeException error) {\n', '    public static RuntimeException asContractError(RuntimeException error) {\n        if (error != null) return error;\n'],
  'translate-foreign-tx': ['            return TransactionAspectSupport.currentTransactionStatus().isNewTransaction();', '            return TransactionAspectSupport.currentTransactionStatus() != null;'],
  'raw-dispatch': ['        } catch (OptimisticLockingFailureException | DataIntegrityViolationException failure) {\n            throw asContractError(failure);', '        } catch (OptimisticLockingFailureException | DataIntegrityViolationException failure) {\n            throw failure;'],
  'undeclared-conflict': ['            return new ConflictException("El recurso fue modificado por otra operación concurrente; reintenta con el estado actual", "CONCURRENT_MODIFICATION", 409, null);', '            return error;']
});

/**
 * La raíz que se mide, o null si el diseño no da forma al contrato: una raíz con bloqueo optimista y clave natural con su
 * error declarado. El conflicto de versión es el error de concurrencia que declare el diseño o, si no declara ninguno, la
 * ConflictException con el code canónico (G69: application no puede nombrar la excepción de Spring).
 */
export function saveContractSubject(model) {
  const concurrency = declaredConcurrencyError(model);
  const errors = constraintErrors(model);
  for (const entity of model.entities) {
    if (!entity.persisted || !entity.isAggregateRoot || !entity.usesOptimisticLocking) continue;
    const key = entity.naturalKey ?? [];
    if (key.length !== 1) continue;
    const field = entity.fields.find((candidate) => candidate.name === key[0]);
    if (!field || field.base !== 'string' || field.kind === 'enum' || field.kind === 'composite') continue;
    const natural = errors.find((entry) => entry.entity === entity.name && entry.declared && entry.constraint.endsWith('_natural'));
    if (!natural) continue;
    return { entity, keyField: field, keyError: natural.declared.exceptionClass, concurrencyError: concurrency?.exceptionClass ?? 'ConflictException', declaredConcurrency: Boolean(concurrency) };
  }
  return null;
}

/**
 * La clase de prueba. `resolve(nombreSimple)` da el paquete de una clase del proyecto (lo lee el script del árbol
 * generado). `document`: la rama documental, sin SC-5 (su transacción de Mongo no está en el slice de test).
 */
export function saveContractTestClass(model, subject, { pkg, resolve, document, datasource }) {
  const { entity, keyField, keyError, concurrencyError } = subject;
  const imports = new Set([
    'java.math.BigDecimal',
    'java.time.Instant',
    'java.time.LocalDate',
    'java.util.List',
    'java.util.UUID',
    'org.junit.jupiter.api.Test',
    'org.springframework.beans.factory.annotation.Autowired',
    'org.springframework.context.annotation.Import',
    'static org.junit.jupiter.api.Assertions.assertEquals',
    'static org.junit.jupiter.api.Assertions.assertFalse',
    'static org.junit.jupiter.api.Assertions.assertThrows',
    `${resolve(entity.name)}.${entity.name}`,
    `${resolve(`${entity.name}Repository`)}.${entity.name}Repository`,
    `${resolve(`${entity.name}RepositoryImpl`)}.${entity.name}RepositoryImpl`,
    `${resolve(keyError)}.${keyError}`,
    `${resolve(concurrencyError)}.${concurrencyError}`
  ]);
  const use = { enum: (name) => imports.add(`${resolve(name)}.${name}`), type: (name) => imports.add(`${resolve(name)}.${name}`) };
  let seed = 41;
  /** `new <Raíz>(...)` con el id, la clave y la versión dados; el resto, muestras de una semilla nueva (contenido distinto). */
  // Los campos OPCIONALES van vacíos: una muestra en todos rompería las invariantes del agregado (un campo que el diseño
  // quiere vacío salvo en un estado), y el save las comprueba antes de escribir. El contenido distinto entre guardados lo
  // ponen los obligatorios, que cambian con la semilla.
  const PRIMITIVES = new Set(['int', 'long', 'boolean', 'double']);
  const empty = Object.fromEntries(
    domainMembers(model, entity)
      .filter((member) => member.kind === 'field' && member.field && !member.field.required && !member.field.isId && !member.field.list && !PRIMITIVES.has(member.javaType))
      .map((member) => [member.name, 'null'])
  );
  const build = (idExpr, keyExpr, lockExpr) => {
    const args = constructorArgs(model, entity, seed++, { ...empty, id: idExpr, [keyField.name]: keyExpr }, use);
    if (!entity.declaresLockVersion) args[args.length - 1] = lockExpr;
    return `new ${entity.name}(${args.join(', ')})`;
  };
  const port = 'repository';

  const tests = [
    `    // SC-1: la versión leída antes de que otra escritura se confirmara es un conflicto, y el del DISEÑO.
    @Test
    void ${SAVE_CASES.staleRejected}() {
        UUID id = UUID.randomUUID();
        String key = clave();
        ${entity.name} read = ${port}.save(${build('id', 'key', 'null')});
        ${port}.save(${build('id', 'key', 'read.getLockVersion()')});
        assertThrows(${concurrencyError}.class, () -> ${port}.save(${build('id', 'key', 'read.getLockVersion()')}));
    }`,
    `    // SC-2: el guardado rancio no pisa lo que confirmó el ganador.
    @Test
    void ${SAVE_CASES.winnerKept}() {
        UUID id = UUID.randomUUID();
        String key = clave();
        ${entity.name} read = ${port}.save(${build('id', 'key', 'null')});
        ${entity.name} winner = ${port}.save(${build('id', 'key', 'read.getLockVersion()')});
        try {
            ${port}.save(${build('id', 'key', 'read.getLockVersion()')});
        } catch (RuntimeException expected) {
            // Lo que se mide aquí es la fila, no el error (SC-1).
        }
        assertEquals(winner.getLockVersion().longValue(), ${port}.findById(id).orElseThrow().getLockVersion().longValue(),
                "el guardado con la versión rancia escribió encima del ganador");
    }`,
    `    // SC-3: la clave natural repetida, con la transacción del propio save, es el error que el diseño nombra.
    @Test
    void ${SAVE_CASES.naturalKey}() {
        String key = clave();
        ${port}.save(${build('UUID.randomUUID()', 'key', 'null')});
        assertThrows(${keyError}.class, () -> ${port}.save(${build('UUID.randomUUID()', 'key', 'null')}));
    }`,
    `    // SC-4 (control): cada guardado devuelve la versión que exigirá el siguiente.
    @Test
    void ${SAVE_CASES.chained}() {
        UUID id = UUID.randomUUID();
        String key = clave();
        ${entity.name} first = ${port}.save(${build('id', 'key', 'null')});
        ${entity.name} second = ${port}.save(${build('id', 'key', 'first.getLockVersion()')});
        ${port}.save(${build('id', 'key', 'second.getLockVersion()')});
    }`
  ];
  if (!document) {
    imports.add('org.springframework.transaction.PlatformTransactionManager');
    imports.add('org.springframework.transaction.support.TransactionTemplate');
    tests.push(`    // SC-5: con una transacción AJENA el save no traduce: el fallo lo traduce quien hace el commit (el borde).
    @Test
    void ${SAVE_CASES.foreignTx}() {
        String key = clave();
        ${port}.save(${build('UUID.randomUUID()', 'key', 'null')});
        TransactionTemplate tx = new TransactionTemplate(transactions);
        RuntimeException failure = assertThrows(RuntimeException.class, () -> tx.executeWithoutResult(status -> ${port}.save(${build('UUID.randomUUID()', 'key', 'null')})));
        assertFalse(failure instanceof ${keyError}, "el save tradujo dentro de una transacción ajena");
    }`);
    imports.add(`${resolve('PersistenceErrors')}.PersistenceErrors`);
    tests.push(`    // SC-6: el despacho que abre la transacción (como el mediator bajo el CommandDispatcherAdapter) traduce el fallo de
    // su commit: el save de dentro va en una transacción ajena y no traduce (SC-5), así que sin esto quien despacha
    // recibiría la excepción de Spring.
    @Test
    void ${SAVE_CASES.dispatched}() {
        String key = clave();
        ${port}.save(${build('UUID.randomUUID()', 'key', 'null')});
        TransactionTemplate tx = new TransactionTemplate(transactions);
        assertThrows(${keyError}.class, () -> PersistenceErrors.dispatched(() -> {
            tx.executeWithoutResult(status -> ${port}.save(${build('UUID.randomUUID()', 'key', 'null')}));
            return null;
        }));
    }`);
  }

  // El plazo de cada rescate del diseño: el adaptador lo lee al construirse, y sin la propiedad el contexto no carga (con
  // `stalledAfter` es un parámetro de servicio que solo existe en los perfiles). job-dispatch-mongo, sujeto desde G69.
  const rescues = model.services
    .flatMap((service) => service.operations ?? [])
    .flatMap((operation) => operation.claim ?? [])
    .filter((claim) => claim.stalled)
    .map((claim) => rescueTiming(claim).property);
  const header = document
    ? `@DataMongoTest(properties = {
        ${['"spring.mongodb.uri=' + datasource.uri + '"', '"spring.profiles.active="', ...rescues].join(',\n        ')}
})
@ImportAutoConfiguration(exclude = EmbeddedMongoAutoConfiguration.class)`
    : `@DataJpaTest(properties = {
        ${[...datasource.properties, ...rescues].join(',\n        ')}
})
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@Transactional(propagation = Propagation.NOT_SUPPORTED)`;
  if (document) {
    imports.add('org.springframework.boot.data.mongodb.test.autoconfigure.DataMongoTest');
    imports.add('org.springframework.boot.autoconfigure.ImportAutoConfiguration');
    imports.add('de.flapdoodle.embed.mongo.spring.autoconfigure.EmbeddedMongoAutoConfiguration');
    // Los índices (la clave natural de SC-3) los crea el ApplicationRunner de MongoIndexConfig, y @DataMongoTest no corre
    // los runners: se importa la clase generada y se invoca una vez, como en index-check.
    imports.add(`${resolve('MongoIndexConfig')}.MongoIndexConfig`);
    imports.add('org.junit.jupiter.api.BeforeEach');
    imports.add('org.springframework.boot.ApplicationRunner');
  } else {
    imports.add('org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest');
    imports.add('org.springframework.boot.jdbc.test.autoconfigure.AutoConfigureTestDatabase');
    imports.add('org.springframework.transaction.annotation.Propagation');
    imports.add('org.springframework.transaction.annotation.Transactional');
  }

  return `package ${pkg};

${[...imports].sort().map((entry) => `import ${entry};`).join('\n')}

/**
 * El contrato del save() de ${entity.name} cuando abre su propia transacción (PersistenceErrors), contra el motor real de
 * infra/. Lo escribe scripts/claim-check.js desde src/lib/save-contract-probes.js: no es parte del proyecto.
 *
 * <p>Sin transacción de test, como en producción para las operaciones que se despachan sin ella: cada save abre la suya.
 */
${header}
@Import(${document ? `{ ${entity.name}RepositoryImpl.class, MongoIndexConfig.class }` : `${entity.name}RepositoryImpl.class`})
class ${SAVE_CLASS_NAME} {

    @Autowired
    private ${entity.name}Repository ${port};
${document ? '' : `
    @Autowired
    private PlatformTransactionManager transactions;
`}
${document ? `    /** El @Bean que build escribió para crear los índices: sin él la clave natural no existe en la colección. */
    @Autowired
    private ApplicationRunner ensureMongoIndexes;

    @BeforeEach
    void indices() throws Exception {
        ensureMongoIndexes.run(null);
    }

` : ''}    /** Una clave natural que no choca con la de otro caso ni con la de otra pasada. */
    private static String clave() {
        return "sc-" + UUID.randomUUID().toString().substring(0, 18);
    }

${tests.join('\n\n')}
}
`;
}
