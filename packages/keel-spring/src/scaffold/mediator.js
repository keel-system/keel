// Infraestructura del patrón mediator (portada del prototipo de referencia,
// sin paquete shared: keel genera UN microservicio independiente): contratos
// CQRS en application/interfaces, anotaciones propias @ApplicationComponent /
// @DomainComponent (la capa application no importa Spring) registradas por el
// @ComponentScan filtrado de UseCaseConfig, y UseCaseMediator + UseCaseContainer
// + UseCaseAutoRegister en infrastructure/configurations/usecase. La frontera
// TRANSACCIONAL vive en el mediator (Query→readOnly, Command→escritura), no en
// los handlers — esto completa el desacople que el prototipo dejó a medias
// (sus handlers seguían importando @Transactional).

import { javaFile, javaPath, subPackage } from './render.js';
import { orphanInternalOperations, dispatchingOperations } from '@keel-system/keel-core/gen';
import { mediatorCacheInvalidations, OPERATION_CACHE_PKG, CACHED_OPERATIONS_PKG } from './cache.js';
import { usesTelemetry, OBSERVATIONS } from './telemetry.js';
import { ATTRIBUTES } from '../lib/telemetry-probes.js';
import { WRITE_CONFLICT_ATTEMPTS } from '@keel-system/keel-core/gen/transactions';
import { usesPersonalData } from '@keel-system/keel-core/gen/personal-data';
import { concurrencyErrorCode } from '@keel-system/keel-core/gen/constraint-errors';
import { usesPersistenceErrors, persistenceErrorsImport } from './persistence-errors.js';

export const INTERFACES_PKG = 'application.interfaces';
export const ANNOTATIONS_PKG = 'application.annotations';
export const MEDIATOR_PKG = 'infrastructure.configurations.usecase';
const CONFIG_PKG = MEDIATOR_PKG;

export function generate(model) {
  if (!model.services.some((service) => service.operations.length > 0)) return [];

  const interfacesPkg = subPackage(model, INTERFACES_PKG);
  const files = [];

  const iface = (name, body, imports = []) => ({
    path: javaPath(model, INTERFACES_PKG, name),
    content: javaFile(interfacesPkg, imports, body)
  });

  files.push(
    iface(
      'Dispatchable',
      `/**
 * Marca los mensajes que puede despachar el UseCaseMediator.
 */
public interface Dispatchable {
}`
    ),
    iface(
      'Handler',
      `/**
 * Marca los handlers registrables en el UseCaseContainer.
 */
public interface Handler {
}`
    ),
    iface(
      'Command',
      `/**
 * Comando sin valor de retorno.
 */
public interface Command extends Dispatchable {
}`
    ),
    iface(
      'Query',
      `/**
 * Consulta que devuelve un resultado de tipo R.
 */
public interface Query<R> extends Dispatchable {
}`
    ),
    iface(
      'ReturningCommand',
      `/**
 * Comando que devuelve un resultado de tipo R.
 */
public interface ReturningCommand<R> extends Dispatchable {
}`
    ),
    iface(
      'CommandHandler',
      `public interface CommandHandler<T extends Command> extends Handler {

    void handle(T command);
}`
    ),
    iface(
      'QueryHandler',
      `public interface QueryHandler<Q extends Query<R>, R> extends Handler {

    R handle(Q query);
}`
    ),
    iface(
      'ReturningCommandHandler',
      `public interface ReturningCommandHandler<C extends ReturningCommand<R>, R> extends Handler {

    R handle(C command);
}`
    )
  );

  files.push(...renderAnnotations(model));
  files.push(renderContainer(model), renderMediator(model), renderAutoRegister(model), renderUseCaseConfig(model));
  files.push(...renderCommandDispatcher(model));
  return files;
}

// Anotaciones propias: la capa application/dominio se marca sin importar
// Spring; UseCaseConfig las registra como beans con un component-scan filtrado.
function renderAnnotations(model) {
  const annotationImports = [
    'java.lang.annotation.ElementType',
    'java.lang.annotation.Retention',
    'java.lang.annotation.RetentionPolicy',
    'java.lang.annotation.Target'
  ];
  const annotationBody = (name, layer) => `/**
 * Marca un componente de la capa ${layer} sin acoplarlo a anotaciones de
 * Spring; UseCaseConfig lo registra como bean.
 */
@Target(ElementType.TYPE)
@Retention(RetentionPolicy.RUNTIME)
public @interface ${name} {
}`;

  return [
    {
      path: javaPath(model, ANNOTATIONS_PKG, 'ApplicationComponent'),
      content: javaFile(subPackage(model, ANNOTATIONS_PKG), annotationImports, annotationBody('ApplicationComponent', 'application'))
    },
    {
      path: javaPath(model, 'domain.annotations', 'DomainComponent'),
      content: javaFile(subPackage(model, 'domain.annotations'), annotationImports, annotationBody('DomainComponent', 'domain (servicios de dominio)'))
    }
  ];
}

function renderUseCaseConfig(model) {
  const body = `@Configuration
@ComponentScan(
        basePackages = { "${model.service.basePackage}" },
        includeFilters = {
                @ComponentScan.Filter(type = FilterType.ANNOTATION, value = ApplicationComponent.class),
                @ComponentScan.Filter(type = FilterType.ANNOTATION, value = DomainComponent.class)
        })
public class UseCaseConfig {
}`;

  return {
    path: javaPath(model, CONFIG_PKG, 'UseCaseConfig'),
    content: javaFile(
      subPackage(model, CONFIG_PKG),
      [
        `${subPackage(model, ANNOTATIONS_PKG)}.ApplicationComponent`,
        `${subPackage(model, 'domain.annotations')}.DomainComponent`,
        'org.springframework.context.annotation.ComponentScan',
        'org.springframework.context.annotation.Configuration',
        'org.springframework.context.annotation.FilterType'
      ],
      body
    )
  };
}

function renderContainer(model) {
  const body = `/**
 * Registro mensaje → handler que alimenta al UseCaseMediator.
 */
@Component
public class UseCaseContainer {

    private final Map<Class<? extends Dispatchable>, Handler> instances = new HashMap<>();

    public void register(Class<? extends Dispatchable> type, Handler useCase) {
        instances.put(type, useCase);
    }

    public Handler resolve(Class<? extends Dispatchable> type) {
        Handler instance = instances.get(type);
        if (instance == null) {
            throw new IllegalArgumentException("No hay handler registrado para el tipo: " + type.getName());
        }
        return instance;
    }
}`;

  return {
    path: javaPath(model, CONFIG_PKG, 'UseCaseContainer'),
    content: javaFile(
      subPackage(model, CONFIG_PKG),
      [
        `${subPackage(model, INTERFACES_PKG)}.Dispatchable`,
        `${subPackage(model, INTERFACES_PKG)}.Handler`,
        'java.util.HashMap',
        'java.util.Map',
        'org.springframework.stereotype.Component'
      ],
      body
    )
  };
}

// El cuarto camino de despacho, y el único que no abre transacción. Se emite SIEMPRE
// —también sin capa persistence, donde es idéntico a dispatch(Command)— para que el
// scheduler pueda llamarlo sin preguntar por la capa: quién lo usa lo decide el DSL
// (una operación con `schedule` que reconcilia una activación saliente), no el stack.
//
// Existe porque la garantía del barrido es un ORDEN de commits, no una transacción:
// reclamar y confirmar, llamar fuera de toda transacción, confirmar el desenlace. Con
// el handle() envuelto en una sola transacción de escritura, el reclamo no confirma
// hasta el final del lote —así que no aísla a ninguna réplica— y la llamada al
// proveedor retiene una conexión del pool por la latencia de un tercero. Ver
// conventions/dependencies.md § El orden dentro del barrido.
const dispatchWithoutTransaction = ({ call, run }) => `    /**
     * Despacha un Command <b>sin abrir transacción</b>: las abre el adaptador de repositorio
     * en cada llamada, así que el barrido controla dónde cae cada commit.
     *
     * <p>Es para las operaciones con {@code schedule} que ACTÚAN sobre lo que encuentran —un
     * barrido de reconciliación—, donde la llamada al proveedor va EN MEDIO del trabajo. Su
     * garantía es un orden de commits: (1) reclamar los candidatos y confirmar, que es lo que
     * hace el reclamo visible a las demás réplicas; (2) llamar al proveedor, fuera de toda
     * transacción; (3) confirmar el desenlace. Una transacción abarcadora rompe (1) —el
     * reclamo no confirmaría hasta el final del lote— y rompe (2) —una conexión del pool
     * retenida por la latencia de un tercero, multiplicada por el tamaño del lote—.
     *
     * <p>Las demás operaciones con {@code schedule} (una purga, un cierre diario) NO usan este
     * camino: no llaman a nadie en medio y su transacción única es lo correcto.
     *
     * <p>Mismo razonamiento que el {@code OutboxRelay} de la rama documental, que tampoco es
     * {@code @Transactional}: abrir una transacción solo serviría para mantenerla abierta
     * durante I/O externo.
     *
     * <p>Ver docs/keel/conventions/dependencies.md § El orden dentro del barrido.
     */
    @SuppressWarnings("unchecked")
    public <C extends Command> void dispatchWithoutTransaction(C command) {
        CommandHandler<C> instance = (CommandHandler<C>) useCaseContainer.resolve(command.getClass());
        ${run('command', 'instance.handle(command)')};
    }

    /** Igual que el anterior, para un barrido cuya operación declara \`output\`. */
    @SuppressWarnings("unchecked")
    public <R, C extends ReturningCommand<R>> R dispatchWithoutTransaction(C command) {
        ReturningCommandHandler<C, R> instance = (ReturningCommandHandler<C, R>) useCaseContainer.resolve(command.getClass());
        return ${call('command', 'instance.handle(command)')};
    }`;

// Todo despacho pasa por UNO de dos envoltorios, y es el único punto por el que pasan todas las
// operaciones —también los barridos programados y los mensajes consumidos—: por eso es aquí donde
// se fija el LOG DE FRONTERA de cada caso de uso (operación, resultado y duración), con y sin
// telemetría. Con ella, además, cada despacho es una observación `keel.use-case` (span + timer) y
// el log va DENTRO de ella, así que su línea lleva el traceId del caso de uso.
//
// Dos envoltorios con nombre distinto y no una sobrecarga: una lambda cuyo cuerpo es una llamada
// encaja a la vez en Supplier y en Runnable, y javac lo rechazaría por ambiguo.
function observation() {
  return {
    call: (message, expr) => `callUseCase(${message}, () -> ${expr})`,
    run: (message, stmt) => `runUseCase(${message}, () -> ${stmt})`
  };
}

// La PILA de un fallo inesperado no la imprime el mediator: la imprime el adaptador por el que
// entró (ApiExceptionHandler en HTTP, el contenedor del listener en un mensaje, el scheduler en un
// barrido). Si la imprimiera también aquí, cada fallo saldría con dos pilas idénticas —la prueba
// de humo lo vio—. El mediator deja la línea de frontera: qué operación, qué resultado, cuánto.
/**
 * El vaciado de las cachés de lectura al terminar bien cada caso de uso que las invalida: envuelve la acción de
 * callUseCase y añade la tabla mensaje → cachés y el método que la aplica.
 */
function withCacheInvalidation(helpers, invalidations) {
  const original = `    private <T> T callUseCase(Object message, Supplier<T> action) {
        String operation = message.getClass().getSimpleName();`;
  if (!helpers.includes(original)) {
    throw new Error('mediator.js: callUseCase cambió de forma; la invalidación de la caché no sabe dónde engancharse');
  }
  const rows = invalidations
    .map((entry) => {
      const why = entry.caches.map((cache) => `${cache.constant} por ${cache.events.join(', ')}`).join('; ');
      return `            // ${entry.operation}: ${why}.
            Map.entry(${entry.messageClass}.class, List.of(${entry.caches.map((cache) => `CachedOperations.${cache.constant}`).join(', ')}))`;
    })
    .join(',\n');
  return (
    helpers.replace(
      original,
      `    private <T> T callUseCase(Object message, Supplier<T> useCase) {
        Supplier<T> action = () -> {
            T result = useCase.get();
            invalidateCaches(message);
            return result;
        };
        String operation = message.getClass().getSimpleName();`
    ) +
    `

    /**
     * Qué cachés vacía cada operación al terminar bien: la que EMITE un evento de su invalidatedBy y la que
     * DISPARA la suscripción a uno de ellos. Sale del diseño (keel-core/gen/cache-plan.js), así que ningún
     * handler tiene que acordarse. Se vacía la caché ENTERA: la clave es la entrada de la lectura y el evento no
     * tiene por qué llevarla. Invalida de más, nunca de menos —que es el error que no se ve: datos viejos hasta
     * el TTL—.
     */
    private static final Map<Class<?>, List<String>> CACHE_INVALIDATIONS = Map.ofEntries(
${rows});

    /** Tras el commit si hay una transacción abierta (lo difiere el puerto); si no, ya. Un store caído no falla. */
    private void invalidateCaches(Object message) {
        for (String cache : CACHE_INVALIDATIONS.getOrDefault(message.getClass(), List.of())) {
            operationCache.clear(cache);
        }
    }`
  );
}

function useCaseHelpers(telemetry, personal = false, conflictCode = null) {
  // El desenlace va en la OBSERVACIÓN y no solo en el log, y no es simetría: sin la etiqueta
  // `keel.outcome` no hay PromQL que separe los fallos del resto, así que la alerta de tasa de
  // error consultaría una etiqueta inexistente — no dispararía nunca y nadie se enteraría.
  const body = telemetry
    ? `Observation observation = observationOf(operation).start();
        try (Observation.Scope scope = observation.openScope()) {
            T result = logged(operation, action);
            observation.lowCardinalityKeyValue("${ATTRIBUTES.outcome}", "ok");
            return result;
        } catch (DomainException ex) {
            // Un rechazo del dominio NO es un error del span: es un desenlace esperado (un 4xx).
            // Marcarlo como error llenaría de rojo el muestreo por cola justo con lo que funciona.
            observation.lowCardinalityKeyValue("${ATTRIBUTES.outcome}", "rejected");
            throw ex;
        }${conflictCode ? ` catch (OptimisticLockingFailureException ex) {
            // El conflicto de versión es el 409 ${conflictCode}, no un fallo del servicio: un rechazo, como en los otros tres.
            observation.lowCardinalityKeyValue("${ATTRIBUTES.outcome}", "rejected");
            throw ex;
        }` : ''} catch (RuntimeException | Error ex) {
            observation.lowCardinalityKeyValue("${ATTRIBUTES.outcome}", "error");${personal ? `
            // Con datos personales (DSL 2.28, PD-3) el span lleva solo la CLASE de una excepción de acceso a datos: su
            // mensaje es el del motor, y al violar una unicidad lleva el valor que chocó («Duplicate entry 'ana@…'»).
            // La traduce el @ControllerAdvice, fuera de esta observación.
            observation.error(ex instanceof DataAccessException ? new IllegalStateException(ex.getClass().getName()) : ex);` : `
            observation.error(ex);`}
            throw ex;
        } finally {
            observation.stop();
        }`
    : 'return logged(operation, action);';
  const observationOf = telemetry
    ? `

    /** Baja cardinalidad a propósito: el nombre de la clase del mensaje, nunca sus valores. */
    private Observation observationOf(String operation) {
        return Observation.createNotStarted("${OBSERVATIONS.useCase}", observationRegistry)
                .contextualName(operation)
                .lowCardinalityKeyValue("${ATTRIBUTES.operation}", operation);
    }`
    : '';
  return `

    private <T> T callUseCase(Object message, Supplier<T> action) {
        String operation = message.getClass().getSimpleName();
        ${body}
    }

    private void runUseCase(Object message, Runnable action) {
        callUseCase(message, () -> {
            action.run();
            return null;
        });
    }

    /**
     * El log de frontera del caso de uso. Solo nombres y códigos, nunca los valores del mensaje:
     * un Command lleva datos de quien llama, y lo que se loguea se queda en el backend de logs.
     *
     * <p>Niveles fijos: DEBUG si salió bien (en producción no se imprime), INFO si el dominio lo
     * rechazó —un 4xx es un resultado esperado, no un fallo del servicio— y ERROR si falló. La pila
     * de un fallo NO va aquí: la imprime el adaptador por el que entró (ApiExceptionHandler, el
     * contenedor del listener o el scheduler), y con las dos cada fallo saldría duplicado.
     */
    private static <T> T logged(String operation, Supplier<T> action) {
        long start = System.nanoTime();
        try {
            T result = action.get();
            log.atDebug()
                    .addKeyValue("keel.operation", operation)
                    .addKeyValue("keel.outcome", "ok")
                    .addKeyValue("keel.duration_ms", elapsedMillis(start))
                    .log("Caso de uso {}: ok", operation);
            return result;
        } catch (DomainException ex) {
            log.atInfo()
                    .addKeyValue("keel.operation", operation)
                    .addKeyValue("keel.outcome", "rejected")
                    .addKeyValue("keel.error_code", ex.getCode())
                    .addKeyValue("keel.duration_ms", elapsedMillis(start))
                    .log("Caso de uso {}: rechazado ({})", operation, ex.getCode());
            throw ex;
        }${conflictCode ? ` catch (OptimisticLockingFailureException ex) {
            // El conflicto de versión: un rechazo con su code, no un ERROR. En un listener lo absorbe el redespacho, y el
            // «ok» siguiente con la misma correlación lo dice; contado como error, la alerta saltaba por algo resuelto.
            log.atInfo()
                    .addKeyValue("keel.operation", operation)
                    .addKeyValue("keel.outcome", "rejected")
                    .addKeyValue("keel.error_code", "${conflictCode}")
                    .addKeyValue("keel.duration_ms", elapsedMillis(start))
                    .log("Caso de uso {}: rechazado (${conflictCode})", operation);
            throw ex;
        }` : ''} catch (RuntimeException | Error ex) {
            log.atError()
                    .addKeyValue("keel.operation", operation)
                    .addKeyValue("keel.outcome", "error")
                    .addKeyValue("keel.error_type", ex.getClass().getName())
                    .addKeyValue("keel.duration_ms", elapsedMillis(start))
                    .log("Caso de uso {}: falló con {}", operation, ex.getClass().getSimpleName());
            throw ex;
        }
    }

    private static long elapsedMillis(long startNanos) {
        return (System.nanoTime() - startNanos) / 1_000_000;
    }${observationOf}`;
}

// El conflicto de escritura TRANSITORIO, en los dos modelos y con dos clasificadores.
//
// Documental (hallazgo 7 de R9): en una transacción de MongoDB dos escrituras concurrentes sobre el
// mismo documento no esperan: el perdedor aborta al momento con un WriteConflict (código 112,
// etiqueta TransientTransactionError) y llegaba al catch-all como 500.
//
// Relacional: el comentario que estuvo aquí decía que «el motor serializa y no hay nada que
// reintentar», y es cierto para dos escrituras sobre UNA fila —el perdedor espera al bloqueo y falla
// con el error declarado—, pero no para un INTERBLOQUEO: dos transacciones que toman dos filas en
// orden inverso, o en InnoDB los bloqueos de hueco de un índice único y los compartidos de una FK.
// El motor aborta a una (40P01 en PostgreSQL, 1213 en MySQL y MariaDB, 1205 en SQL Server, ORA-00060
// en Oracle) y Spring la traduce a PessimisticLockingFailureException en los cinco; llegaba al
// catch-all como 500.
//
// Lo que iguala los dos modelos es REINTENTAR la transacción: en el reintento el perdedor ya ve lo
// confirmado y falla con el error declarado, o pasa. Agotado el reintento, sale como conflicto de
// concurrencia (409 CONCURRENT_MODIFICATION). Lo que NO se reintenta nunca: el conflicto de @Version
// —reintentarlo a ciegas reaplicaría la intención obsoleta del cliente y escondería la actualización
// perdida, y por eso es un 409— ni el tope de transacción, que no es un conflicto sino lentitud.
function writeConflictRetry(document) {
  const exhausted = document ? 'OptimisticLockingFailureException' : 'ObjectOptimisticLockingFailureException';
  const classifier = document
    ? `    /**
     * Se busca en la CADENA de causas y no por la clase de Spring que la envuelve: el traductor de
     * excepciones de Spring Data MongoDB no fija a qué DataAccessException va un WriteConflict.
     *
     * <p>Visible en el paquete para que store-check lo mida contra el error que da el motor.
     */
    static boolean isTransientWriteConflict(Throwable ex) {
        for (Throwable cause = ex; cause != null; cause = cause.getCause() == cause ? null : cause.getCause()) {
            if (cause instanceof MongoException mongo
                    && (mongo.hasErrorLabel(MongoException.TRANSIENT_TRANSACTION_ERROR_LABEL) || mongo.getCode() == 112)) {
                return true;
            }
        }
        return false;
    }`
    : `    /**
     * El interbloqueo y la espera de bloqueo agotada, que Spring traduce a
     * PessimisticLockingFailureException en los cinco motores. Se busca en la CADENA de causas porque
     * al confirmar la transacción el error puede llegar envuelto. Ni el conflicto de @Version
     * (OptimisticLockingFailureException, otra rama de la jerarquía) ni el tope de transacción
     * (QueryTimeoutException) caen aquí: ninguno se arregla repitiendo.
     *
     * <p>Visible en el paquete para que store-check lo mida contra el error que da el motor.
     */
    static boolean isTransientWriteConflict(Throwable ex) {
        for (Throwable cause = ex; cause != null; cause = cause.getCause() == cause ? null : cause.getCause()) {
            if (cause instanceof PessimisticLockingFailureException) {
                return true;
            }
        }
        return false;
    }`;
  const what = document
    ? 'MongoDB: dos transacciones que tocan el mismo documento a la vez, y el motor aborta a la que\n     * llega segunda en vez de hacerla esperar'
    : 'un motor relacional: un interbloqueo entre dos transacciones que toman filas en orden\n     * inverso, y el motor aborta a una de las dos';
  return `

    /** Intentos de una transacción de escritura que pierde un conflicto transitorio. */
    private static final int WRITE_CONFLICT_ATTEMPTS = ${WRITE_CONFLICT_ATTEMPTS};

    /**
     * Reintenta la transacción de escritura cuando pierde un conflicto de escritura TRANSITORIO de
     * ${what}. En el reintento ve lo que la otra confirmó y falla con el error que el diseño declara
     * (la unicidad, el bloqueo optimista), o pasa. Agotados los intentos, sale como conflicto de
     * concurrencia (409).
     *
     * <p>El reintento repite el handler ENTERO, así que dentro de la transacción no puede haber
     * efectos que salgan del proceso (llamar a un proveedor, mandar un correo): la constitución ya lo
     * prohíbe, y aquí se vería como un efecto duplicado.
     *
     * <p>Dentro de una transacción AJENA no se reintenta: la del llamante ya quedó marcada para
     * revertir, y repetir el handler en ella solo cambiaría el error por otro más confuso.
     */
    private <T> T retryingWriteConflicts(Supplier<T> transaction) {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            return transaction.get();
        }
        for (int attempt = 1; ; attempt++) {
            try {
                return transaction.get();
            } catch (RuntimeException ex) {
                if (!isTransientWriteConflict(ex)) {
                    throw ex;
                }
                if (attempt >= WRITE_CONFLICT_ATTEMPTS) {
                    throw new ${exhausted}(
                            "Conflicto de escritura concurrente tras " + attempt + " intentos", ex);
                }
                log.atDebug().addKeyValue("keel.attempt", attempt)
                        .log("Conflicto de escritura transitorio: se reintenta la transacción");
                pause(attempt);
            }
        }
    }

${classifier}

    private static void pause(int attempt) {
        try {
            Thread.sleep(10L * attempt + ThreadLocalRandom.current().nextLong(10));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrumpido mientras se reintentaba una transacción", interrupted);
        }
    }`;
}

function renderMediator(model) {
  const transactional = model.layersPresent.persistence;
  const document = model.persistenceKind === 'document';
  // Con persistencia, toda transacción de escritura pasa por el reintento del conflicto transitorio:
  // el WriteConflict en documental, el interbloqueo en relacional (ver writeConflictRetry).
  const retriesConflicts = transactional;
  const write = (expression) => (retriesConflicts ? `retryingWriteConflicts(() -> ${expression})` : expression);
  const writeVoid = (statement) =>
    retriesConflicts ? `retryingWriteConflicts(() -> { ${statement}; return null; })` : statement;

  const javadocHeader = `/**
 * Fachada única de despacho de casos de uso: resuelve el handler registrado
 * para la clase del mensaje y lo invoca. Los controllers dependen solo de
 * este componente, no de los handlers concretos.${transactional ? `
 *
 * La frontera transaccional del diseño vive aquí: las Query corren en
 * transacción readOnly y los Command en transacción de escritura, así los
 * handlers no dependen de Spring.
 *
 * <p>Con una excepción, {@link #dispatchWithoutTransaction}: los barridos que
 * llaman a un proveedor EN MEDIO de su trabajo no pueden correr bajo una
 * transacción abarcadora. Su javadoc explica por qué.
 *
 * <p>Si una operación necesita semántica transaccional especial, se resuelve en
 * el ADAPTADOR de repositorio, que sí vive en infraestructura y puede hablar con
 * Spring. El handler no: no importa Spring (constitution.md).` : ''}
 */`;

  const telemetry = usesTelemetry(model);
  const obs = observation();
  const { call, run } = obs;
  // La invalidación de la caché de lectura (keel-core/gen/cache-plan.js): tras cada caso de uso que emite o
  // consume un evento de un invalidatedBy, se vacía la caché entera. El puerto la difiere al commit si hay una
  // transacción abierta (un despacho anidado); en el de primer nivel, cuando esto corre ya confirmó.
  const invalidations = mediatorCacheInvalidations(model);
  const cache = invalidations.length > 0;
  const registryField =
    (telemetry ? '\n    private final ObservationRegistry observationRegistry;' : '') +
    (cache ? '\n    private final OperationCache operationCache;' : '');
  const registryParam = (telemetry ? ', ObservationRegistry observationRegistry' : '') + (cache ? ', OperationCache operationCache' : '');
  const registryAssign =
    (telemetry ? '\n        this.observationRegistry = observationRegistry;' : '') +
    (cache ? '\n        this.operationCache = operationCache;' : '');
  const conflictCode = transactional ? concurrencyErrorCode(model) : null;
  const helpers = cache ? withCacheInvalidation(useCaseHelpers(telemetry, telemetry && usesPersonalData(model), conflictCode), invalidations) : useCaseHelpers(telemetry, telemetry && usesPersonalData(model), conflictCode);

  let members;
  let dispatchers;
  if (transactional) {
    members = `    private final UseCaseContainer useCaseContainer;
    private final TransactionTemplate writeTransaction;
    private final TransactionTemplate readTransaction;${registryField}

    public UseCaseMediator(UseCaseContainer useCaseContainer, PlatformTransactionManager transactionManager${registryParam}) {
        this.useCaseContainer = useCaseContainer;
        this.writeTransaction = new TransactionTemplate(transactionManager);
        this.readTransaction = new TransactionTemplate(transactionManager);
        this.readTransaction.setReadOnly(true);${registryAssign}
    }`;
    dispatchers = `    @SuppressWarnings("unchecked")
    public <R, Q extends Query<R>> R dispatch(Q query) {
        QueryHandler<Q, R> instance = (QueryHandler<Q, R>) useCaseContainer.resolve(query.getClass());
        return ${call('query', 'readTransaction.execute(status -> instance.handle(query))')};
    }

    @SuppressWarnings("unchecked")
    public <C extends Command> void dispatch(C command) {
        CommandHandler<C> instance = (CommandHandler<C>) useCaseContainer.resolve(command.getClass());
        ${run('command', writeVoid('writeTransaction.executeWithoutResult(status -> instance.handle(command))'))};
    }

    @SuppressWarnings("unchecked")
    public <R, C extends ReturningCommand<R>> R dispatch(C command) {
        ReturningCommandHandler<C, R> instance = (ReturningCommandHandler<C, R>) useCaseContainer.resolve(command.getClass());
        return ${call('command', write('writeTransaction.execute(status -> instance.handle(command))'))};
    }

${dispatchWithoutTransaction(obs)}${helpers}${retriesConflicts ? writeConflictRetry(document) : ''}`;
  } else {
    members = `    private final UseCaseContainer useCaseContainer;${registryField}

    public UseCaseMediator(UseCaseContainer useCaseContainer${registryParam}) {
        this.useCaseContainer = useCaseContainer;${registryAssign}
    }`;
    dispatchers = `    @SuppressWarnings("unchecked")
    public <R, Q extends Query<R>> R dispatch(Q query) {
        QueryHandler<Q, R> instance = (QueryHandler<Q, R>) useCaseContainer.resolve(query.getClass());
        return ${call('query', 'instance.handle(query)')};
    }

    @SuppressWarnings("unchecked")
    public <C extends Command> void dispatch(C command) {
        CommandHandler<C> instance = (CommandHandler<C>) useCaseContainer.resolve(command.getClass());
        ${run('command', 'instance.handle(command)')};
    }

    @SuppressWarnings("unchecked")
    public <R, C extends ReturningCommand<R>> R dispatch(C command) {
        ReturningCommandHandler<C, R> instance = (ReturningCommandHandler<C, R>) useCaseContainer.resolve(command.getClass());
        return ${call('command', 'instance.handle(command)')};
    }

${dispatchWithoutTransaction(obs)}${helpers}`;
  }

  const body = `${javadocHeader}
@Component
public class UseCaseMediator {

    private static final Logger log = LoggerFactory.getLogger(UseCaseMediator.class);

${members}

${dispatchers}
}`;

  const interfacesPkg = subPackage(model, INTERFACES_PKG);
  const imports = [
    `${interfacesPkg}.Command`,
    `${interfacesPkg}.CommandHandler`,
    `${interfacesPkg}.Query`,
    `${interfacesPkg}.QueryHandler`,
    `${interfacesPkg}.ReturningCommand`,
    `${interfacesPkg}.ReturningCommandHandler`,
    `${subPackage(model, 'domain.errors')}.DomainException`,
    'java.util.function.Supplier',
    'org.slf4j.Logger',
    'org.slf4j.LoggerFactory',
    'org.springframework.stereotype.Component'
  ];
  if (transactional) {
    imports.push('org.springframework.transaction.PlatformTransactionManager', 'org.springframework.transaction.support.TransactionTemplate');
  }
  if (telemetry) {
    imports.push('io.micrometer.observation.Observation', 'io.micrometer.observation.ObservationRegistry');
    if (usesPersonalData(model)) imports.push('org.springframework.dao.DataAccessException');
  }
  if (cache) {
    imports.push(
      `${subPackage(model, OPERATION_CACHE_PKG)}.OperationCache`,
      `${subPackage(model, CACHED_OPERATIONS_PKG)}.CachedOperations`,
      'java.util.List',
      'java.util.Map',
      ...invalidations.map((entry) => entry.messageImport)
    );
  }
  if (retriesConflicts) {
    imports.push(
      'java.util.concurrent.ThreadLocalRandom',
      'org.springframework.transaction.support.TransactionSynchronizationManager',
      ...(document
        ? ['com.mongodb.MongoException', 'org.springframework.dao.OptimisticLockingFailureException']
        : [
            'org.springframework.dao.PessimisticLockingFailureException',
            'org.springframework.orm.ObjectOptimisticLockingFailureException'
          ])
    );
  }

  if (transactional && !imports.includes('org.springframework.dao.OptimisticLockingFailureException')) imports.push('org.springframework.dao.OptimisticLockingFailureException');

  return {
    path: javaPath(model, CONFIG_PKG, 'UseCaseMediator'),
    content: javaFile(subPackage(model, CONFIG_PKG), imports, body)
  };
}

function renderAutoRegister(model) {
  const body = `/**
 * Al arrancar, descubre los handlers del contexto Spring y los registra en el
 * UseCaseContainer, deduciendo por reflexión el tipo de mensaje que maneja
 * cada uno.
 */
@Component
public class UseCaseAutoRegister implements CommandLineRunner {

    private final UseCaseContainer useCaseContainer;
    private final ApplicationContext applicationContext;

    public UseCaseAutoRegister(UseCaseContainer useCaseContainer, ApplicationContext applicationContext) {
        this.useCaseContainer = useCaseContainer;
        this.applicationContext = applicationContext;
    }

    @Override
    @SuppressWarnings("rawtypes")
    public void run(String... args) {
        Map<String, CommandHandler> commandHandlers = applicationContext.getBeansOfType(CommandHandler.class);
        commandHandlers.values().forEach(handler -> useCaseContainer.register(getGenericType(handler.getClass()), handler));

        Map<String, QueryHandler> queryHandlers = applicationContext.getBeansOfType(QueryHandler.class);
        queryHandlers.values().forEach(handler -> useCaseContainer.register(getGenericType(handler.getClass()), handler));

        Map<String, ReturningCommandHandler> returningCommandHandlers = applicationContext.getBeansOfType(ReturningCommandHandler.class);
        returningCommandHandlers.values().forEach(handler -> useCaseContainer.register(getGenericType(handler.getClass()), handler));
    }

    @SuppressWarnings("unchecked")
    private Class<Dispatchable> getGenericType(Class<?> handlerClass) {
        Class<?> currentClass = handlerClass;
        while (currentClass != null) {
            for (Type genericInterface : currentClass.getGenericInterfaces()) {
                if (genericInterface instanceof ParameterizedType parameterizedType
                        && parameterizedType.getRawType() instanceof Class<?> interfaceClass
                        && Handler.class.isAssignableFrom(interfaceClass)) {
                    return (Class<Dispatchable>) parameterizedType.getActualTypeArguments()[0];
                }
            }
            currentClass = currentClass.getSuperclass();
        }
        throw new IllegalArgumentException("No se puede deducir el tipo de mensaje del handler: " + handlerClass.getName());
    }
}`;

  const interfacesPkg = subPackage(model, INTERFACES_PKG);
  return {
    path: javaPath(model, CONFIG_PKG, 'UseCaseAutoRegister'),
    content: javaFile(
      subPackage(model, CONFIG_PKG),
      [
        `${interfacesPkg}.CommandHandler`,
        `${interfacesPkg}.Dispatchable`,
        `${interfacesPkg}.Handler`,
        `${interfacesPkg}.QueryHandler`,
        `${interfacesPkg}.ReturningCommandHandler`,
        'java.lang.reflect.ParameterizedType',
        'java.lang.reflect.Type',
        'java.util.Map',
        'org.springframework.boot.CommandLineRunner',
        'org.springframework.context.ApplicationContext',
        'org.springframework.stereotype.Component'
      ],
      body
    )
  };
}

const PORT_PKG = 'application.port.out';

// Las operaciones internas sin disparador y las que declaran `dispatches` (2.21) las decide keel-core
// (`@keel-system/keel-core/gen/dispatch.js`), igual para keel-nest: un handler no puede llamar a otro handler
// (constitution.md), así que ese enlace necesita un puerto, que si build no lo genera se inventa el agente.

/**
 * El puerto de despacho entre casos de uso, y su adaptador sobre el mediator.
 *
 * Se genera —y no se deja al agente— por lo que pasó cuando no existía: el agente lo
 * escribió con UN solo método, el transaccional, porque es el que necesitaba para
 * compilar. Con eso, la operación invocada corre SIEMPRE dentro de la transacción del
 * llamante, y si produce un efecto externo irreversible (un correo) la única salida
 * —sacarla de esa transacción— exigía ampliar un puerto que él mismo acababa de
 * escribir: nadie hace eso a mitad de un handler. El camino de menor resistencia era
 * dejar el envío dentro de la transacción, y ahí está el segundo correo.
 *
 * Build no infiere QUIÉN llama a quién —adivinarlo sacaría de su transacción a barridos
 * que sí la necesitan— pero sí sabe que ALGUIEN tiene que llamar, que es lo único que
 * hace falta para dar las dos variantes y decir cuándo va cada una.
 */
function renderCommandDispatcher(model) {
  const orphans = orphanInternalOperations(model);
  const dispatching = dispatchingOperations(model);
  if (orphans.length === 0 && dispatching.length === 0) return [];

  const interfacesPkg = subPackage(model, INTERFACES_PKG);
  const names = orphans.map((operation) => operation.name).join(', ');
  const dispatchedBy = dispatching.map((operation) => `${operation.name} → ${operation.dispatches.join(', ')}`).join('; ');
  const irreversible = orphans.filter((operation) => operation.guardClaim);

  const portBody = `/**
 * Puerto de despacho de OTRO caso de uso desde un handler. Un handler nunca invoca a
 * otro handler directamente (constitution.md); cuando lo necesita, despacha su mensaje
 * por este puerto, que implementa un adaptador de infraestructura sobre el
 * {@code UseCaseMediator}.
 *
 * <p>Existe porque ${[
   orphans.length > 0
     ? `el diseño declara ${orphans.length === 1 ? 'una operación interna' : 'operaciones internas'}
 * sin disparador propio (${names}): no ${orphans.length === 1 ? 'tiene' : 'tienen'} ni {@code schedule}, ni
 * endpoint, ni suscripción, así que ${orphans.length === 1 ? 'solo puede ejecutarla' : 'solo pueden ejecutarlas'}
 * otro caso de uso`
     : null,
   dispatching.length > 0 ? `el diseño declara despachos entre casos de uso (use-cases.dispatches: ${dispatchedBy})` : null
 ]
   .filter(Boolean)
   .join(', y porque ')}.
 *
 * <p><b>Las dos variantes no son intercambiables</b>, y elegir la primera «porque es la
 * de siempre» tiene consecuencias que no se ven hasta producción:
 *
 * <ul>
 *   <li>{@code dispatch}: la operación invocada se une a la transacción del llamante.
 *       Es lo correcto cuando todo el trabajo es de base de datos y quieres que sea
 *       atómico con el del llamante.</li>
 *   <li>{@code dispatchWithoutTransaction}: la operación invocada abre sus propias
 *       transacciones, una por llamada al adaptador. Es lo correcto cuando hace <b>I/O
 *       externo</b> —un correo, una llamada a un proveedor—: bajo la transacción del
 *       llamante, una tanda de N elementos retiene una conexión del pool durante N
 *       latencias de un tercero, y ningún estado intermedio existe para las demás
 *       réplicas hasta que la tanda entera confirma.</li>
 * </ul>${
   irreversible.length > 0
     ? `
 *
 * <p>Aquí ${irreversible.length === 1 ? 'la hay' : 'las hay'}: ${irreversible
         .map((operation) => operation.name)
         .join(', ')} produce${irreversible.length === 1 ? '' : 'n'} un efecto que no se deshace.
 * Su guarda contra la repetición es un reclamo con transacción propia
 * (${irreversible.map((operation) => `${operation.guardClaim.method}()`).join(', ')}), así que
 * está a salvo con cualquiera de las dos — pero el argumento del pool sigue en pie.`
     : ''
 }
 */
public interface CommandDispatcher {

    /** Despacha un Command dentro de la transacción del llamante. */
    void dispatch(Command command);

    /** Igual, para una operación que declara {@code output}. */
    <R> R dispatch(ReturningCommand<R> command);

    /** Despacha un Command <b>sin transacción abarcadora</b>: los commits los coloca el invocado. */
    void dispatchWithoutTransaction(Command command);

    /** Igual que el anterior, para una operación que declara {@code output}. */
    <R> R dispatchWithoutTransaction(ReturningCommand<R> command);
}`;

  // Con persistencia, el despacho TRADUCE el fallo del commit que abre el mediator (PersistenceErrors.dispatched): sin
  // eso, el conflicto de versión de una operación despachada llegaba a quien despacha como la excepción de Spring, que
  // application no puede capturar, y sus catch del error del diseño quedaban muertos (corrida payment-spring,
  // 2026-11-30: el agente reescribió este adaptador a mano para que PaymentOutcomeApplier funcionara).
  const translates = usesPersistenceErrors(model);
  const call = (expr, returns) =>
    translates
      ? returns
        ? `return PersistenceErrors.dispatched(() -> ${expr});`
        : `PersistenceErrors.dispatched(() -> {\n            ${expr};\n            return null;\n        });`
      : `${returns ? 'return ' : ''}${expr};`;
  const adapterBody = `/**
 * Adaptador del puerto {@link CommandDispatcher} sobre el {@link UseCaseMediator}. Vive
 * en infraestructura porque es aquí donde se conoce el mediator; la capa application
 * solo ve el puerto.${
   translates
     ? `
 *
 * <p>Cuando el despacho abre la transacción (no hay una ambiente), el conflicto de versión o de
 * clave natural salta en el commit del mediator y aquí se traduce al error del diseño
 * ({@link PersistenceErrors#dispatched}): quien despacha está en application, que no puede
 * nombrar las excepciones de Spring, y decide sobre {@code CONCURRENT_MODIFICATION} y compañía.`
     : ''
 }
 */
@Component
public class CommandDispatcherAdapter implements CommandDispatcher {

    private final UseCaseMediator mediator;

    public CommandDispatcherAdapter(UseCaseMediator mediator) {
        this.mediator = mediator;
    }

    @Override
    public void dispatch(Command command) {
        ${call('mediator.dispatch(command)', false)}
    }

    @Override
    public <R> R dispatch(ReturningCommand<R> command) {
        ${call('mediator.dispatch(command)', true)}
    }

    @Override
    public void dispatchWithoutTransaction(Command command) {
        ${call('mediator.dispatchWithoutTransaction(command)', false)}
    }

    @Override
    public <R> R dispatchWithoutTransaction(ReturningCommand<R> command) {
        ${call('mediator.dispatchWithoutTransaction(command)', true)}
    }
}`;

  return [
    {
      path: javaPath(model, PORT_PKG, 'CommandDispatcher'),
      content: javaFile(subPackage(model, PORT_PKG), [`${interfacesPkg}.Command`, `${interfacesPkg}.ReturningCommand`], portBody)
    },
    {
      path: javaPath(model, MEDIATOR_PKG, 'CommandDispatcherAdapter'),
      content: javaFile(
        subPackage(model, MEDIATOR_PKG),
        [
          `${subPackage(model, PORT_PKG)}.CommandDispatcher`,
          `${interfacesPkg}.Command`,
          `${interfacesPkg}.ReturningCommand`,
          ...(translates ? [persistenceErrorsImport(model)] : []),
          'org.springframework.stereotype.Component'
        ],
        adapterBody
      )
    }
  ];
}
