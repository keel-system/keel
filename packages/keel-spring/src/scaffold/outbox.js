// Patrón outbox (messaging.publishing.reliability: outbox): garantiza que
// ningún evento se pierde si la transacción confirma, y que ninguno sale si
// revierte. El bridge escribe la fila DENTRO de la transacción del cambio
// (messaging.js) y este relay la entrega después, fuera de ella.
//
// Todo lo de aquí es transversal al broker: la tabla, el repositorio, el
// polling, los reintentos y la purga. Lo único acoplado al broker es el ENVÍO,
// que sale por el puerto OutboxDispatcher; su implementación la escribe el
// agente siguiendo la skill keel-spring-<broker>.

import { OUTBOX_DEAD_LETTERED } from '@keel-system/keel-core/gen/telemetry-vocabulary';
import { javaFile, javaPath, subPackage } from './render.js';
import { claimSelectionSnippet, claimTransaction, supportsSkipLocked } from '../lib/claim-sql.js';
import { usesTelemetry, tracedDispatch, messageTracingImport, TRACED_DISPATCH_IMPORTS } from './telemetry.js';
import { purgeQueries, purgeSettings, purgeCall, purgeCallImports, purgeSchedule, purgeScheduleImports, PURGE_QUERY_IMPORTS } from './purge.js';
import { TIMER_SWITCH } from '@keel-system/keel-core/gen/timer-store';
import {
  OUTBOX_EVENT,
  OUTBOX_LAST_ERROR_LENGTH,
  OUTBOX_PURGE,
  OUTBOX_RELAY,
  usesOutbox
} from '@keel-system/keel-core/gen/messaging-stores';

const OUTBOX_PKG = 'infrastructure.messaging.outbox';

/** La clase del relay. Se nombra aquí una vez porque más de uno la referencia. */
export const OUTBOX_RELAY_CLASS = 'OutboxRelay';

/**
 * El nombre con el que el relay vive en el contexto de Spring: el de su clase con la
 * inicial en minúscula, que es la convención de `@Component` sin valor explícito.
 *
 * Existe como función exportada, y no como literal en quien lo necesite, por lo mismo que
 * `harnessQueueName` o `publishedDestination`: el arnés de integración tiene que pausar
 * este bean durante la resiembra de la topología y lo resuelve POR NOMBRE —no puede
 * importar su clase, que vive en `main` y está fuera de su compileClasspath—, así que si
 * el nombre se escribiera a mano en la plantilla del arnés, renombrar la clase aquí
 * dejaría la pausa sin efecto y en silencio.
 */
export function outboxRelayBeanName() {
  return `${OUTBOX_RELAY_CLASS.charAt(0).toLowerCase()}${OUTBOX_RELAY_CLASS.slice(1)}`;
}

// El outbox necesita una transacción de BD que compartir con el cambio del
// agregado: sin capa persistence no hay nada que hacer atómico. La pregunta es
// neutral (la misma para keel-nest), igual que la tabla y los parámetros del relay.
export { usesOutbox };

/**
 * Nombres del espejo persistido del outbox, que cambian con el modelo pero no su
 * papel. Se centralizan aquí para que el relay —cuya lógica de backoff,
 * dead-letter y purga es idéntica— no los repita.
 */
export function outboxNames(model) {
  return model.persistenceKind === 'document'
    ? { entity: 'OutboxEventDocument', repository: 'OutboxEventMongoRepository' }
    : { entity: 'OutboxEventJpa', repository: 'OutboxEventJpaRepository' };
}

/**
 * Con telemetría, la publicación de cada evento se hace DENTRO de la traza que lo originó: el
 * relay corre en su propio hilo, un segundo o una hora después de la petición, y lo único que
 * conserva aquel contexto es el `metadata.traceparent` que `EventEnvelope.of` dejó en la fila.
 * Con el contexto restaurado, el template del broker (con observación activa) propaga además la
 * cabecera nativa. Sin telemetría el relay queda byte a byte como estaba.
 *
 * Reemplaza la línea exacta y falla si no la encuentra: una plantilla que cambia la llamada sin
 * cambiar esto dejaría el relay sin trazar y en silencio.
 */
function withTracedDispatch(model, body, dispatchCall, payloadExpr, eventTypeExpr) {
  if (!usesTelemetry(model)) return { body, imports: [] };
  const line = `${dispatchCall};`;
  if (!body.includes(line)) throw new Error(`outbox.js: no encuentro la llamada al dispatcher (${dispatchCall}) para trazarla.`);
  return {
    body: body.replace(line, tracedDispatch(payloadExpr, eventTypeExpr, dispatchCall)),
    imports: [messageTracingImport(model), ...TRACED_DISPATCH_IMPORTS]
  };
}

export function generate(model) {
  if (!usesOutbox(model)) return [];
  const document = model.persistenceKind === 'document';
  return [
    document ? renderDocument(model) : renderEntity(model),
    document ? renderDocumentRepository(model) : renderRepository(model),
    renderDispatcherPort(model),
    renderDispatcherStub(model),
    document ? renderDocumentRelay(model) : renderRelay(model),
    renderPurge(model),
    renderAppended(model),
    // Las dos piezas que sacan la publicación de la transacción, solo en la rama
    // relacional: la documental nunca la tuvo dentro (ver renderDocumentRelay).
    ...(document ? [] : [renderClaimedEvent(model), renderRelayStore(model)])
  ];
}

function renderEntity(model) {
  const body = `/**
 * Fila del outbox: un evento pendiente de entregar al broker.
 *
 * Se escribe en la misma transacción que el cambio del agregado que lo provocó
 * (por eso la atomicidad) y el relay la marca publicada cuando sale.
 */
@Entity
@Table(name = "outbox_event", indexes = {
        @Index(name = "ix_outbox_event_pending", columnList = "published_at, created_at")
})
public class OutboxEventJpa {

    @Id
    private UUID id;

    /** Exchange / topic destino, tal como lo resolvió el bridge. */
    @Column(name = "destination", nullable = false)
    private String destination;

    /** Clave de enrutado dentro del destino. */
    @Column(name = "routing_key", nullable = false)
    private String routingKey;

    /** Tipo del evento de integración serializado (trazabilidad y filtros). */
    @Column(name = "event_type", nullable = false)
    private String eventType;

    /** EventEnvelope serializada a JSON: lo que viaja tal cual al broker. */
    @Column(name = "payload", nullable = false, columnDefinition = "text")
    private String payload;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    /** Null mientras esté pendiente; es lo que distingue una fila por entregar. */
    @Column(name = "published_at")
    private Instant publishedAt;

    @Column(name = "attempts", nullable = false)
    private int attempts;

    /** Momento a partir del cual la fila vuelve a ser elegible; null = ya. */
    @Column(name = "next_attempt_at")
    private Instant nextAttemptAt;

    @Column(name = "last_error", length = 1024)
    private String lastError;

    protected OutboxEventJpa() {
        // Requerido por JPA.
    }

    public OutboxEventJpa(
            UUID id,
            String destination,
            String routingKey,
            String eventType,
            String payload,
            Instant createdAt,
            Instant publishedAt,
            int attempts,
            String lastError,
            Instant nextAttemptAt) {
        this.id = id;
        this.destination = destination;
        this.routingKey = routingKey;
        this.eventType = eventType;
        this.payload = payload;
        this.createdAt = createdAt;
        this.publishedAt = publishedAt;
        this.attempts = attempts;
        this.lastError = lastError;
        this.nextAttemptAt = nextAttemptAt;
    }

    public UUID getId() {
        return id;
    }

    public String getDestination() {
        return destination;
    }

    public String getRoutingKey() {
        return routingKey;
    }

    public String getEventType() {
        return eventType;
    }

    public String getPayload() {
        return payload;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getPublishedAt() {
        return publishedAt;
    }

    public int getAttempts() {
        return attempts;
    }

    public Instant getNextAttemptAt() {
        return nextAttemptAt;
    }

    public String getLastError() {
        return lastError;
    }

    public void markPublished(Instant publishedAt) {
        this.publishedAt = publishedAt;
    }

    public void markFailed(String error) {
        this.attempts = this.attempts + 1;
        this.lastError = error;
    }

    /** Aplaza la próxima elegibilidad de la fila (backoff calculado por el relay). */
    public void scheduleNextAttempt(Instant nextAttemptAt) {
        this.nextAttemptAt = nextAttemptAt;
    }
}`;

  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxEventJpa'),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'jakarta.persistence.Column',
        'jakarta.persistence.Entity',
        'jakarta.persistence.Id',
        'jakarta.persistence.Index',
        'jakarta.persistence.Table',
        'java.time.Instant',
        'java.util.UUID'
      ],
      body
    )
  };
}

function renderRepository(model) {
  // De qué motor se trata lo decide lib/claim-sql.js, igual que en el reclamo de un
  // barrido: emitir el hint donde el motor no lo entiende no es inocuo — en H2 se acepta
  // y se IGNORA (las réplicas siguen compitiendo, pero el javadoc promete lo contrario) y
  // en MySQL <8.0, MariaDB <10.6 u Oracle 11 la consulta falla por sintaxis.
  const skipLocked = supportsSkipLocked(model.stack?.database);
  const selection = claimSelectionSnippet({
    database: model.stack?.database,
    subject: 'la entrega'
  });
  const body = `public interface OutboxEventJpaRepository extends JpaRepository<OutboxEventJpa, UUID> {

    /**
     * Pendientes en orden de llegada que aún no agotaron los reintentos y cuyo
     * backoff ya venció (nextAttemptAt null = elegible ya). ${
       skipLocked
         ? `Toma un lock de
     * escritura con SKIP LOCKED (el hint de lock timeout -2): con varias réplicas
     * del relay, cada una se lleva un lote disjunto en vez de competir por las
     * mismas filas. El lock se sostiene hasta el fin de la transacción del relay,
     * que es corta: lo que envuelve es la entrega al broker, no una llamada a un
     * proveedor.`
         : `El motor elegido no reparte
     * candidatos entre réplicas, así que todas ven la misma página: la entrega
     * sigue sin duplicarse —lo impide el marcado de la fila, que va en la misma
     * transacción— pero N-1 réplicas tiran su ciclo.`
     }
     */
${selection.annotations}
    @Query("select o from OutboxEventJpa o where o.publishedAt is null and o.attempts < :maxAttempts and (o.nextAttemptAt is null or o.nextAttemptAt <= :now) order by o.createdAt asc")
    List<OutboxEventJpa> findPending(@Param("maxAttempts") int maxAttempts, @Param("now") Instant now, Pageable pageable);

    /**
     * Cuántas filas se rindieron: agotaron los reintentos y siguen sin publicar.
     *
     * <p>Es el dato de la única promesa que este mecanismo hace —«ningún evento se
     * pierde»— justo cuando deja de cumplirse. Era derivable desde siempre y nadie lo
     * derivaba: al rendirse solo ocurría una línea de log, y una línea de log no
     * dispara nada. Alimenta la métrica del relay.
     */
    @Query("select count(o) from OutboxEventJpa o where o.publishedAt is null and o.attempts >= :maxAttempts")
    long countDeadLettered(@Param("maxAttempts") int maxAttempts);

${purgeQueries({
    entity: 'OutboxEventJpa',
    alias: 'o',
    field: 'publishedAt',
    // Lo PENDIENTE no se toca nunca: es la mitad cuya pérdida sería pérdida de datos.
    predicate: 'o.publishedAt is not null',
    deleteMethod: 'deletePublishedBefore'
  })}
}`;

  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxEventJpaRepository'),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.util.List',
        'java.util.UUID',
        'org.springframework.data.domain.Pageable',
        'org.springframework.data.jpa.repository.JpaRepository',
        'org.springframework.data.jpa.repository.Modifying',
        'org.springframework.data.jpa.repository.Query',
        'org.springframework.data.repository.query.Param',
        ...PURGE_QUERY_IMPORTS,
        // Solo los arrastra el motor que reparte candidatos: pedirlos siempre dejaría
        // imports sin usar en el que no.
        ...selection.imports
      ],
      body
    )
  };
}

// ─── Espejo documental del outbox ────────────────────────────────────────────
//
// Mismo papel, misma tabla de campos y mismos nombres lógicos que la versión JPA;
// dos diferencias de fondo, y ambas vienen de que en Mongo no hay lock de fila:
//
//  1. El reclamo del lote no puede ser `SELECT … FOR UPDATE SKIP LOCKED`. Se hace
//     con findAndModify, que es atómico por documento: quien gana la operación se
//     lleva la fila estampándole `claimed_at`, y el resto de réplicas dejan de
//     verla. Es el equivalente exacto del SKIP LOCKED, con el mismo efecto (lotes
//     disjuntos) y sin transacción larga.
//  2. `claimed_at` caduca. Un lock de base de datos se suelta solo cuando muere la
//     conexión; una marca en un documento no, así que una réplica que muera entre
//     el reclamo y la entrega dejaría la fila retenida para siempre. Pasado
//     `outbox.relay.claim-timeout-ms` la fila vuelve a ser elegible.

function renderDocument(model) {
  const body = `/**
 * Documento del outbox: un evento pendiente de entregar al broker.
 *
 * Se escribe en la misma transacción que el cambio del agregado que lo provocó —de
 * ahí que la infraestructura arranque como replica set— y el relay lo marca
 * publicado cuando sale.
 */
@Document(collection = "outbox_event")
public class OutboxEventDocument {

    @Id
    private UUID id;

    /** Exchange / topic destino, tal como lo resolvió el bridge. */
    @Field(name = "destination")
    private String destination;

    /** Clave de enrutado dentro del destino. */
    @Field(name = "routing_key")
    private String routingKey;

    /** Tipo del evento de integración serializado (trazabilidad y filtros). */
    @Field(name = "event_type")
    private String eventType;

    /** EventEnvelope serializada a JSON: lo que viaja tal cual al broker. */
    @Field(name = "payload")
    private String payload;

    @Field(name = "created_at")
    private Instant createdAt;

    /** Null mientras esté pendiente; es lo que distingue una fila por entregar. */
    @Field(name = "published_at")
    private Instant publishedAt;

    @Field(name = "attempts")
    private int attempts;

    /** Momento a partir del cual la fila vuelve a ser elegible; null = ya. */
    @Field(name = "next_attempt_at")
    private Instant nextAttemptAt;

    /**
     * Marca de reclamo: la estampa el relay que se lleva la fila, y es lo que evita
     * que dos réplicas entreguen el mismo evento. Caduca (ver la cabecera del
     * generador): una réplica que muera con filas reclamadas no las retiene.
     */
    @Field(name = "claimed_at")
    private Instant claimedAt;

    @Field(name = "last_error")
    private String lastError;

    protected OutboxEventDocument() {
        // Requerido por el mapeo de Spring Data.
    }

    public OutboxEventDocument(
            UUID id,
            String destination,
            String routingKey,
            String eventType,
            String payload,
            Instant createdAt,
            Instant publishedAt,
            int attempts,
            String lastError,
            Instant nextAttemptAt) {
        this.id = id;
        this.destination = destination;
        this.routingKey = routingKey;
        this.eventType = eventType;
        this.payload = payload;
        this.createdAt = createdAt;
        this.publishedAt = publishedAt;
        this.attempts = attempts;
        this.lastError = lastError;
        this.nextAttemptAt = nextAttemptAt;
    }

    public UUID getId() {
        return id;
    }

    public String getDestination() {
        return destination;
    }

    public String getRoutingKey() {
        return routingKey;
    }

    public String getEventType() {
        return eventType;
    }

    public String getPayload() {
        return payload;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getPublishedAt() {
        return publishedAt;
    }

    public int getAttempts() {
        return attempts;
    }

    public Instant getNextAttemptAt() {
        return nextAttemptAt;
    }

    public Instant getClaimedAt() {
        return claimedAt;
    }

    public String getLastError() {
        return lastError;
    }

    public void markPublished(Instant publishedAt) {
        this.publishedAt = publishedAt;
    }

    public void markFailed(String error) {
        this.attempts = this.attempts + 1;
        this.lastError = error;
    }

    /** Aplaza la próxima elegibilidad de la fila (backoff calculado por el relay). */
    public void scheduleNextAttempt(Instant nextAttemptAt) {
        this.nextAttemptAt = nextAttemptAt;
    }

    /** Libera el reclamo para que la fila vuelva al polling sin esperar a que caduque. */
    public void releaseClaim() {
        this.claimedAt = null;
    }
}`;

  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxEventDocument'),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.util.UUID',
        'org.springframework.data.annotation.Id',
        'org.springframework.data.mongodb.core.mapping.Document',
        'org.springframework.data.mongodb.core.mapping.Field'
      ],
      body
    )
  };
}

function renderDocumentRepository(model) {
  const body = `public interface OutboxEventMongoRepository extends MongoRepository<OutboxEventDocument, UUID> {

    /**
     * Purga de lo ya entregado. El reclamo del lote pendiente NO está aquí: necesita
     * findAndModify (atómico por documento) y lo hace el relay con MongoTemplate.
     *
     * <p><b>No puede ser un método derivado.</b> El nombre que lo describiría —
     * {@code deleteByPublishedAtNotNullAndPublishedAtBefore} — pone DOS criterios sobre el
     * MISMO campo, y {@code org.bson.Document} no admite dos expresiones para la misma clave:
     * Spring Data lo rechaza en ejecución con {@code InvalidMongoDbApiUsageException}. Como el
     * único que lo llamaba era un {@code @Scheduled}, el cron de purga moría en cada pasada, el
     * scheduler se tragaba la excepción y la colección crecía sin tope. Compilaba, arrancaba y
     * no hacía nada — lo destapó {@code store-check}, y ninguna otra red podía verlo porque un nombre
     * de método derivado es Java válido diga lo que diga.
     *
     * <p>El filtro va en JSON y con el nombre de ALMACENAMIENTO del campo, como el resto de este
     * paquete. {@code $ne: null} deja fuera lo pendiente, que es la mitad cuya pérdida sería
     * pérdida de datos.
     */
    @Query(value = "{ 'published_at': { $ne: null, $lt: ?0 } }", delete = true)
    long deletePublishedBefore(Instant cutoff);
}`;

  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxEventMongoRepository'),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.util.UUID',
        'org.springframework.data.mongodb.repository.MongoRepository',
        'org.springframework.data.mongodb.repository.Query'
      ],
      body
    )
  };
}

function renderDocumentRelay(model) {
  const body = `/**
 * Reenvía al broker los documentos pendientes del outbox, ya fuera de la
 * transacción que los creó.
 *
 * Un fallo de entrega no revierte nada: incrementa el contador de intentos y la
 * fila se reintenta en la pasada siguiente (entrega at-least-once — el consumidor
 * deduplica por metadata.eventId). Una fila que agota maxAttempts queda como
 * dead-letter: deja de reclamarse y se reporta a ERROR, sin borrarse, para
 * inspección. Un cron diario purga lo ya publicado. Cadencias, retención y tope de
 * intentos salen de parameters/, nunca del código.
 *
 * Sin @Transactional, y a propósito: en la versión JPA la transacción existe para
 * sostener el lock pesimista del lote hasta el commit. Aquí el reclamo ya es atómico
 * por documento (findAndModify) y cada actualización también lo es, así que abrir
 * una transacción solo serviría para mantenerla abierta durante la entrega al
 * broker — I/O externo dentro de una transacción de base de datos.
 */
@Component
public class OutboxRelay implements SmartLifecycle {

    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);

    private final MongoTemplate mongoTemplate;
    private final OutboxDispatcher dispatcher;
    private final MeterRegistry meterRegistry;

    @Value("\${${OUTBOX_RELAY.batchSize.key}:${OUTBOX_RELAY.batchSize.default}}")
    private int batchSize;

    @Value("\${${OUTBOX_RELAY.maxAttempts.key}:${OUTBOX_RELAY.maxAttempts.default}}")
    private int maxAttempts;

    @Value("\${${OUTBOX_RELAY.backoffInitialMs.key}:${OUTBOX_RELAY.backoffInitialMs.default}}")
    private long backoffInitialMs;

    @Value("\${${OUTBOX_RELAY.backoffMaxMs.key}:${OUTBOX_RELAY.backoffMaxMs.default}}")
    private long backoffMaxMs;

    /** Cuánto retiene un reclamo antes de que la fila vuelva a ser elegible. */
    @Value("\${${OUTBOX_RELAY.claimTimeoutMs.key}:${OUTBOX_RELAY.claimTimeoutMs.default}}")
    private long claimTimeoutMs;

${relayLoopFields()}

    public OutboxRelay(
            MongoTemplate mongoTemplate,
            OutboxDispatcher dispatcher,
            MeterRegistry meterRegistry) {
        this.mongoTemplate = mongoTemplate;
        this.dispatcher = dispatcher;
        this.meterRegistry = meterRegistry;
    }

    /**
     * La señal de que el outbox se rindió. Mismo razonamiento que en la rama relacional:
     * una fila que agota sus reintentos es pérdida de datos en el mecanismo que promete
     * que no se pierde nada, y hasta ahora lo único que pasaba era un {@code log.error}.
     * Gauge y no contador: un contador no ve lo que se rindió antes de arrancar.
     */
    @PostConstruct
    void registerDeadLetterGauge() {
        Gauge.builder("${OUTBOX_DEAD_LETTERED}", this, relay -> relay.countDeadLettered())
                .description("Documentos del outbox que agotaron sus reintentos y siguen sin entregarse")
                .register(meterRegistry);
    }

    private long countDeadLettered() {
        return mongoTemplate.count(
                Query.query(new Criteria().andOperator(
                        Criteria.where("published_at").is(null),
                        Criteria.where("attempts").gte(maxAttempts))),
                OutboxEventDocument.class);
    }

    /**
     * Una pasada: reclama, publica y devuelve CUÁNDO correr la siguiente (ver {@link #nextRun}). La llama el bucle del
     * relay; visible para las pruebas.
     */
    public long relay() {
        long passStart = System.currentTimeMillis();
        long retryAt = Long.MAX_VALUE;
        List<OutboxEventDocument> claimed = claimPending();
        for (OutboxEventDocument row : claimed) {
            // El desenlace se escribe con actualizaciones ATÓMICAS por _id, nunca guardando la copia reclamada: el envío
            // puede durar (Kafka espera hasta delivery.timeout.ms) y, mientras, otro escritor toca el documento —otra
            // réplica que lo reclama al vencer el reclamo, o el arnés que lo da por abandonado—. Un save(row) le pisaba
            // attempts o published_at con la copia rancia, y el evento abandonado acababa publicándose (G96, sonda
            // notification-mailer-mongo con Kafka, FL-OBX-002). Es lo que ya hacen los otros tres generadores.
            Query byId = Query.query(Criteria.where("_id").is(row.getId()));
            try {
                dispatcher.dispatch(row.getDestination(), row.getRoutingKey(), row.getEventType(), row.getPayload());
                mongoTemplate.updateFirst(byId, new Update().set("published_at", Instant.now()).unset("claimed_at"), OutboxEventDocument.class);
                log.atDebug()
                        .addKeyValue("keel.outbox.id", row.getId())
                        .addKeyValue("keel.event_type", row.getEventType())
                        .addKeyValue("keel.outcome", "published")
                        .log("Outbox: {} publicado", row.getEventType());
            } catch (RuntimeException ex) {
                // El intento se incrementa en la base y la rendición se decide con lo que devuelve, no con la copia.
                OutboxEventDocument failed = mongoTemplate.findAndModify(
                        byId,
                        new Update().inc("attempts", 1).set("last_error", truncate(ex.getMessage())).unset("claimed_at"),
                        FindAndModifyOptions.options().returnNew(true),
                        OutboxEventDocument.class);
                if (failed == null) {
                    continue; // El documento desapareció entre el reclamo y el desenlace.
                }
                if (failed.getAttempts() >= maxAttempts) {
                    // Dead-letter: agotó los reintentos. Queda parada (fuera de futuros
                    // reclamos) para inspección manual; no se borra ni bloquea al resto.
                    log.error("Outbox: {} agotó {} reintentos y queda como dead-letter: {}",
                            row.getId(), maxAttempts, ex.getMessage());
                } else {
                    // Backoff: aplaza el próximo intento crecientemente para no
                    // reintentar en bucle apretado si el broker está caído.
                    Instant nextAttempt = Instant.now().plusMillis(backoffDelayMs(failed.getAttempts()));
                    mongoTemplate.updateFirst(byId, new Update().set("next_attempt_at", nextAttempt), OutboxEventDocument.class);
                    // Hacia ARRIBA: truncado, la pasada llegaría microsegundos antes de que la fila sea elegible.
                    retryAt = Math.min(retryAt, nextAttempt.toEpochMilli() + 1);
                    log.warn("Outbox: fallo entregando {} (intento {}): {}", row.getId(), failed.getAttempts(), ex.getMessage());
                }
            }
        }
        return nextRun(claimed.size() >= batchSize, retryAt, passStart);
    }

    /**
     * Reclama hasta batchSize pendientes, en orden de llegada. Cada findAndModify es
     * atómico: con varias réplicas del relay, cada una se lleva un lote disjunto en
     * vez de entregar todas el mismo evento. Es el equivalente del SKIP LOCKED de la
     * rama relacional.
     *
     * <p><b>Package-private, no privado.</b> Es la mitad MEDIBLE del relay: el reclamo se
     * puede ejercitar contra el motor real sin arrastrar la publicación al broker, que es
     * I/O de red y no cabe en una aserción. La rama relacional ya lo tiene por otra vía
     * —{@code OutboxRelayStore} es un bean aparte, también package-private— y por el mismo
     * motivo. Sin esto, lo único ejercitable sería {@code relay()} entero, con un
     * dispatcher de prueba y dos hilos: mide lo mismo y falla de forma intermitente.
     */
    List<OutboxEventDocument> claimPending() {
        Instant now = Instant.now();
        Instant claimCutoff = now.minusMillis(claimTimeoutMs);
        Query query = new Query(new Criteria().andOperator(
                        Criteria.where("published_at").is(null),
                        Criteria.where("attempts").lt(maxAttempts),
                        new Criteria().orOperator(
                                Criteria.where("next_attempt_at").is(null),
                                Criteria.where("next_attempt_at").lte(now)),
                        new Criteria().orOperator(
                                Criteria.where("claimed_at").is(null),
                                Criteria.where("claimed_at").lte(claimCutoff))))
                .with(Sort.by(Sort.Direction.ASC, "created_at"));
        Update claim = new Update().set("claimed_at", now);
        FindAndModifyOptions options = FindAndModifyOptions.options().returnNew(true);

        List<OutboxEventDocument> claimed = new ArrayList<>();
        for (int i = 0; i < batchSize; i++) {
            OutboxEventDocument row = mongoTemplate.findAndModify(query, claim, options, OutboxEventDocument.class);
            if (row == null) {
                break;
            }
            claimed.add(row);
        }
        return claimed;
    }

    // Backoff exponencial (multiplicador 2) con tope: initial * 2^(attempts-1),
    // saturado en max. En long y con guarda del desplazamiento para no desbordar.
    private long backoffDelayMs(int attempts) {
        int shift = Math.min(attempts - 1, 62);
        long delay = backoffInitialMs << shift;
        if (delay < 0 || delay > backoffMaxMs) {
            return backoffMaxMs;
        }
        return delay;
    }

${relayLoopMethods(model)}

    private static String truncate(String message) {
        if (message == null) {
            return null;
        }
        return message.length() <= ${OUTBOX_LAST_ERROR_LENGTH} ? message : message.substring(0, ${OUTBOX_LAST_ERROR_LENGTH});
    }
}`;

  const traced = withTracedDispatch(model, body, 'dispatcher.dispatch(row.getDestination(), row.getRoutingKey(), row.getEventType(), row.getPayload())', 'row.getPayload()', 'row.getEventType()');
  return {
    path: javaPath(model, OUTBOX_PKG, OUTBOX_RELAY_CLASS),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.util.ArrayList',
        'java.util.List',
        'org.slf4j.Logger',
        'org.slf4j.LoggerFactory',
        'org.springframework.beans.factory.annotation.Value',
        'io.micrometer.core.instrument.Gauge',
        'io.micrometer.core.instrument.MeterRegistry',
        'jakarta.annotation.PostConstruct',
        'org.springframework.data.domain.Sort',
        'org.springframework.data.mongodb.core.FindAndModifyOptions',
        'org.springframework.data.mongodb.core.MongoTemplate',
        'org.springframework.data.mongodb.core.query.Criteria',
        'org.springframework.data.mongodb.core.query.Query',
        'org.springframework.data.mongodb.core.query.Update',
        'org.springframework.stereotype.Component',
        ...RELAY_LOOP_IMPORTS,
        ...traced.imports
      ],
      traced.body
    )
  };
}

// Única frontera con el broker en todo el patrón outbox.
function renderDispatcherPort(model) {
  const body = `/**
 * Puerto de salida del outbox: entrega al broker una fila ya serializada.
 *
 * Es lo ÚNICO acoplado al broker en todo el patrón; la implementación vive en
 * infrastructure/messaging y la escribe el agente según keel-stack.json
 * (skill keel-spring-<broker>).
 */
public interface OutboxDispatcher {

    /**
     * Envía el payload al destino indicado. Debe lanzar excepción si la entrega
     * no se confirma: el relay cuenta el intento y reintenta en la pasada siguiente.
     */
    void dispatch(String destination, String routingKey, String eventType, String payload);
}`;

  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxDispatcher'),
    content: javaFile(subPackage(model, OUTBOX_PKG), [], body)
  };
}

// Stub del puerto: el contexto arranca (y el relay corre) sin broker todavía.
//
// Tres decisiones, y ninguna es de estilo:
//
// 1. `dispatch` NO lanza. El relay lo interpretaría como fallo de entrega y las filas
//    se acumularían con `attempts` creciendo hasta la dead-letter.
// 2. Va como @Bean con @ConditionalOnMissingBean, no como @Component. El agente
//    escribe el dispatcher real y este se aparta solo: sin la condición serían dos
//    beans del mismo puerto y el contexto no arrancaría, así que el camino de menor
//    resistencia sería BORRAR este archivo — y entonces nada quedaría avisando.
//    Sobre un @Component la condición no es fiable: depende del orden del scan.
// 3. Falla al arrancar fuera de `local`/`test`. Que `dispatch` no lance tiene un
//    precio: el relay marca como publicadas filas que nunca salieron, y `reliability:
//    outbox` —que el diseño eligió para que ningún evento se perdiera— se convierte en
//    perder todos los eventos sin un solo error. En local eso es justo lo que se quiere
//    (arrancar sin broker); en cualquier otro perfil es la peor forma de fallar.
function renderDispatcherStub(model) {
  const body = `/**
 * Fallback del puerto de salida del outbox mientras no hay dispatcher real.
 *
 * Cede el sitio en cuanto exista otro bean de {@link OutboxDispatcher}: no hay que
 * borrar este archivo, hay que escribir el de verdad.
 */
@Configuration
public class OutboxDispatcherFallbackConfig {

    private static final Logger log = LoggerFactory.getLogger(OutboxDispatcherFallbackConfig.class);

    /** Perfiles en los que arrancar sin broker es legítimo. */
    private static final Set<String> TOLERATED = Set.of("local", "test");

    @Bean
    @ConditionalOnMissingBean(OutboxDispatcher.class)
    public OutboxDispatcher outboxDispatcherStub(Environment environment) {
        List<String> active = List.of(environment.getActiveProfiles());
        if (!active.isEmpty() && active.stream().noneMatch(TOLERATED::contains)) {
            // El relay daría por publicada cada fila que le pase por aquí. Con
            // reliability: outbox eso no es degradarse, es perderlo todo en silencio.
            throw new IllegalStateException(
                "No hay implementación de OutboxDispatcher y el perfil activo es " + active
                    + ": el relay marcaría como publicados eventos que nunca salen del proceso. "
                    + "Impleméntalo con la skill keel-spring-<broker> del stack elegido en keel-stack.json.");
        }
        log.warn("OutboxDispatcher sin implementar: los eventos NO salen del proceso (perfil {})", active);
        return (destination, routingKey, eventType, payload) -> {
            // Este archivo no se edita ni se borra: el dispatcher real es OTRA clase, la que
            // enseña la skill keel-spring-<broker> del stack elegido en keel-stack.json, y en
            // cuanto existe este bean se aparta solo (@ConditionalOnMissingBean).
            log.warn("OutboxDispatcher no implementado: {} no salió a {}/{}", eventType, destination, routingKey);
        };
    }
}`;

  return {
    path: javaPath(model, 'infrastructure.messaging', 'OutboxDispatcherFallbackConfig'),
    content: javaFile(
      subPackage(model, 'infrastructure.messaging'),
      [
        'java.util.List',
        'java.util.Set',
        'org.slf4j.Logger',
        'org.slf4j.LoggerFactory',
        'org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean',
        'org.springframework.context.annotation.Bean',
        'org.springframework.context.annotation.Configuration',
        'org.springframework.core.env.Environment',
        `${subPackage(model, OUTBOX_PKG)}.OutboxDispatcher`
      ],
      body
    )
  };
}

// El relay relacional, en TRES pasos y con la publicación FUERA de toda transacción.
//
// Antes era un único método `@Transactional` que envolvía también el `dispatch(...)`: una
// conexión del pool retenida durante la llamada de red, por todo el lote. Bajo carga normal
// no se nota; bajo la puntual de un escenario que arranca y mata una réplica entera, el pool
// acotado de test se queda sin conexiones justo cuando el listener de al lado necesita una, y
// lo que se ve desde fuera es «un estado no transicionó a tiempo» — tres ciclos de arbitraje
// en la corrida `refunds-http` para llegar hasta aquí.
//
// La rama documental ya no lo hacía y lo decía con todas las letras (ver renderDocumentRelay:
// «abrir una transacción solo serviría para mantenerla abierta durante la entrega al broker»).
// Lo que ataba a la relacional era su reclamo: el SKIP LOCKED solo reparte filas disjuntas
// MIENTRAS la transacción sigue abierta. Por eso el reclamo estampa además un LEASE sobre
// `next_attempt_at`, que es lo que retira la fila de las siguientes pasadas una vez soltado el
// lock — la misma marca persistida y caducable que usan los demás reclamos del generador
// (claim.js, ReconciliationClaimStore), no una invención de aquí.
function renderRelay(model) {
  const body = `/**
 * Reenvía al broker las filas pendientes del outbox, ya fuera de la transacción
 * que las creó.
 *
 * <p><b>Tres pasos, y la publicación no está dentro de ninguna transacción:</b>
 * (1) {@link OutboxRelayStore#claimBatch} reclama el lote en una transacción corta;
 * (2) el dispatcher publica, sin conexión de base de datos retenida; (3)
 * {@code markPublished}/{@code markFailed} escriben el desenlace en otra transacción
 * corta. Meter (2) dentro de (1) es retener una conexión del pool durante I/O de red:
 * con el broker lento, el pool se agota y lo que falla es cualquier otra cosa que
 * necesitara una conexión en ese momento.
 *
 * Un fallo de entrega no revierte nada: incrementa el contador de intentos y la
 * fila se reintenta en la pasada siguiente (entrega at-least-once — el
 * consumidor deduplica por metadata.eventId). Una fila que agota maxAttempts
 * queda como dead-letter: se excluye de findPending y se reporta a ERROR, sin
 * borrarse, para inspección. Un cron diario purga lo ya publicado. Cadencias,
 * retención y tope de intentos salen de parameters/, nunca del código.
 */
@Component
public class OutboxRelay implements SmartLifecycle {

    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);

    private final OutboxEventJpaRepository outboxRepository;
    private final OutboxRelayStore store;
    private final OutboxDispatcher dispatcher;
    private final MeterRegistry meterRegistry;

    @Value("\${${OUTBOX_RELAY.batchSize.key}:${OUTBOX_RELAY.batchSize.default}}")
    private int batchSize;

    @Value("\${${OUTBOX_RELAY.maxAttempts.key}:${OUTBOX_RELAY.maxAttempts.default}}")
    private int maxAttempts;

    @Value("\${${OUTBOX_RELAY.backoffInitialMs.key}:${OUTBOX_RELAY.backoffInitialMs.default}}")
    private long backoffInitialMs;

    @Value("\${${OUTBOX_RELAY.backoffMaxMs.key}:${OUTBOX_RELAY.backoffMaxMs.default}}")
    private long backoffMaxMs;

    /**
     * Cuánto retiene el lease una fila reclamada mientras su publicación está en vuelo.
     * Tiene que cubrir con holgura el timeout de la llamada al broker: si se queda corto,
     * otra pasada recoge una fila que sigue despachándose y el consumidor recibe el evento
     * dos veces (lo absorbe su deduplicación, pero es trabajo de más). Si una réplica muere
     * con la fila en vuelo, el lease caduca y la siguiente pasada la recoge.
     */
    @Value("\${${OUTBOX_RELAY.claimTimeoutMs.key}:${OUTBOX_RELAY.claimTimeoutMs.default}}")
    private long claimTimeoutMs;

${relayLoopFields()}

    public OutboxRelay(OutboxEventJpaRepository outboxRepository, OutboxRelayStore store,
            OutboxDispatcher dispatcher, MeterRegistry meterRegistry) {
        this.outboxRepository = outboxRepository;
        this.store = store;
        this.dispatcher = dispatcher;
        this.meterRegistry = meterRegistry;
    }

    /**
     * La señal de que el outbox se rindió.
     *
     * <p>Una fila que agota sus reintentos deja de reclamarse y se queda ahí: es pérdida
     * de datos en el mecanismo cuya ÚNICA promesa es que ningún evento se pierde. Sin
     * esto lo único que ocurre es un {@code log.error}, y un log no dispara nada.
     *
     * <p>Va como GAUGE y no como contador a propósito: un contador se reinicia con el
     * proceso y no ve las filas que se rindieron antes de arrancar, que son justo las que
     * llevan más tiempo perdidas. El gauge dice cuántas hay AHORA, que es la pregunta.
     *
     * <p>Sale por el endpoint {@code metrics} del actuator, ya expuesto: es lo que permite
     * alertar en producción, y lo que hace la rendición observable desde fuera.
     */
    @PostConstruct
    void registerDeadLetterGauge() {
        Gauge.builder("${OUTBOX_DEAD_LETTERED}", outboxRepository, repository -> repository.countDeadLettered(maxAttempts))
                .description("Filas del outbox que agotaron sus reintentos y siguen sin entregarse")
                .register(meterRegistry);
    }

    /**
     * Una pasada: reclama, publica y devuelve CUÁNDO correr la siguiente (ver {@link #nextRun}). La llama el bucle del
     * relay; visible para las pruebas.
     */
    public long relay() {
        long passStart = System.currentTimeMillis();
        long retryAt = Long.MAX_VALUE;
        // (1) Reclamo: transacción corta, solo base de datos.
        List<ClaimedOutboxEvent> claimed = store.claimBatch(maxAttempts, batchSize, claimTimeoutMs);
        for (ClaimedOutboxEvent row : claimed) {
            try {
                // (2) Publicación: FUERA de toda transacción. Ninguna conexión retenida.
                dispatcher.dispatch(row.destination(), row.routingKey(), row.eventType(), row.payload());
                // (3) Desenlace, en su propia transacción corta.
                store.markPublished(row.id());
                log.atDebug()
                        .addKeyValue("keel.outbox.id", row.id())
                        .addKeyValue("keel.event_type", row.eventType())
                        .addKeyValue("keel.outcome", "published")
                        .log("Outbox: {} publicado", row.eventType());
            } catch (RuntimeException ex) {
                OutboxRelayStore.MarkFailedOutcome outcome =
                        store.markFailed(row.id(), truncate(ex.getMessage()), maxAttempts, backoffInitialMs, backoffMaxMs);
                if (outcome.deadLettered()) {
                    // Dead-letter: agotó los reintentos. Queda parada (fuera de futuros
                    // polls) para inspección manual; no se borra ni bloquea al resto.
                    log.error("Outbox: {} agotó {} reintentos y queda como dead-letter: {}",
                            row.id(), maxAttempts, ex.getMessage());
                } else {
                    retryAt = Math.min(retryAt, outcome.nextAttemptAtMs());
                    log.warn("Outbox: fallo entregando {} (intento {}): {}", row.id(), outcome.attempts(), ex.getMessage());
                }
            }
        }
        return nextRun(claimed.size() >= batchSize, retryAt, passStart);
    }

${relayLoopMethods(model)}

    private static String truncate(String message) {
        if (message == null) {
            return null;
        }
        return message.length() <= ${OUTBOX_LAST_ERROR_LENGTH} ? message : message.substring(0, ${OUTBOX_LAST_ERROR_LENGTH});
    }
}`;

  const traced = withTracedDispatch(model, body, 'dispatcher.dispatch(row.destination(), row.routingKey(), row.eventType(), row.payload())', 'row.payload()', 'row.eventType()');
  return {
    path: javaPath(model, OUTBOX_PKG, OUTBOX_RELAY_CLASS),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.util.List',
        'org.slf4j.Logger',
        'org.slf4j.LoggerFactory',
        'io.micrometer.core.instrument.Gauge',
        'io.micrometer.core.instrument.MeterRegistry',
        'jakarta.annotation.PostConstruct',
        'org.springframework.beans.factory.annotation.Value',
        'org.springframework.stereotype.Component',
        ...RELAY_LOOP_IMPORTS,
        ...traced.imports
      ],
      traced.body
    )
  };
}

/**
 * La copia inmutable de lo que el relay necesita para despachar, ya fuera de la
 * transacción de reclamo.
 */
function renderClaimedEvent(model) {
  const body = `/**
 * Lo que el relay necesita de una fila reclamada del outbox para publicarla.
 *
 * <p>Un record y no la entidad JPA a propósito: la entidad queda detached en cuanto la
 * transacción de reclamo confirma —que es justo antes de publicar—, así que leerla ahí
 * depende de qué tuviera cargado Hibernate. Esto no depende de nada.
 */
record ClaimedOutboxEvent(UUID id, String destination, String routingKey, String eventType, String payload) {
}`;
  return {
    path: javaPath(model, OUTBOX_PKG, 'ClaimedOutboxEvent'),
    content: javaFile(subPackage(model, OUTBOX_PKG), ['java.util.UUID'], body)
  };
}

/**
 * Las transacciones cortas del relay, en un bean APARTE.
 *
 * No son métodos `@Transactional` del propio relay porque un `@Transactional` invocado desde
 * otro método de la misma clase no pasa por el proxy de Spring y no se aplica: el reclamo se
 * quedaría sin transacción y la publicación seguiría igual de dentro que antes — el defecto
 * que esto viene a arreglar, y sin que nada lo delatara. Es el mismo motivo por el que
 * `ReconciliationClaimWriter` vive separado de su store.
 */
function renderRelayStore(model) {
  // El aislamiento del RECLAMO. Ahora la transacción dura lo que el SELECT y el UPDATE del
  // lease, no lo que la entrega del lote entero: los gap locks de REPEATABLE READ, que antes
  // se sostenían durante toda la publicación, se sueltan en milisegundos.
  const claimTx = claimTransaction(model.stack?.database, { propagation: null });
  const body = `/**
 * Las tres transacciones CORTAS del relay, separadas a propósito de la publicación al
 * broker (I/O de red).
 *
 * <ol>
 *   <li>{@link #claimBatch}: reclamo con SKIP LOCKED más un LEASE sobre
 *       {@code next_attempt_at}, que retira la fila de {@code findPending} mientras dura el
 *       despacho. Confirma y suelta el lock en cuanto reclama: ninguna llamada de red ocurre
 *       dentro.</li>
 *   <li>{@link #markPublished} / {@link #markFailed}: el desenlace, cada uno en su
 *       transacción, ya sin ningún lock del paso 1.</li>
 * </ol>
 *
 * <p>El lease sustituye a la garantía que el SKIP LOCKED daba gratis mientras la transacción
 * seguía abierta: sin él, otra réplica —o esta misma en la pasada siguiente— volvería a
 * encontrar elegible una fila cuyo despacho sigue en vuelo.
 */
@Component
class OutboxRelayStore {

    private final OutboxEventJpaRepository outboxRepository;

    OutboxRelayStore(OutboxEventJpaRepository outboxRepository) {
        this.outboxRepository = outboxRepository;
    }

${claimTx.annotation}
    List<ClaimedOutboxEvent> claimBatch(int maxAttempts, int batchSize, long claimTimeoutMs) {
        Instant now = Instant.now();
        List<OutboxEventJpa> pending = outboxRepository.findPending(maxAttempts, now, PageRequest.of(0, batchSize));
        Instant leaseUntil = now.plusMillis(claimTimeoutMs);
        List<ClaimedOutboxEvent> claimed = new ArrayList<>(pending.size());
        for (OutboxEventJpa row : pending) {
            claimed.add(new ClaimedOutboxEvent(row.getId(), row.getDestination(), row.getRoutingKey(),
                    row.getEventType(), row.getPayload()));
            // El lease. Si el despacho sale bien, markPublished la saca del todo; si falla,
            // markFailed pisa este valor con el backoff real.
            row.scheduleNextAttempt(leaseUntil);
        }
        return claimed;
    }

    @Transactional
    void markPublished(UUID id) {
        outboxRepository.findById(id).ifPresent(row -> row.markPublished(Instant.now()));
    }

    /**
     * Incrementa el intento, decide dead-letter contra backoff con el contador YA
     * incrementado y aplica el resultado, todo en la misma transacción: el relay nunca
     * vuelve a preguntar «cuántos intentos lleva» con una consulta aparte que podría leer
     * otra cosa.
     */
    @Transactional
    MarkFailedOutcome markFailed(UUID id, String truncatedError, int maxAttempts, long backoffInitialMs, long backoffMaxMs) {
        return outboxRepository.findById(id)
                .map(row -> {
                    row.markFailed(truncatedError);
                    int attempts = row.getAttempts();
                    boolean deadLettered = attempts >= maxAttempts;
                    long nextAttemptAtMs = Long.MAX_VALUE;
                    if (!deadLettered) {
                        // Backoff: aplaza el próximo intento crecientemente para no
                        // reintentar en bucle apretado si el broker está caído.
                        Instant nextAttempt = Instant.now().plusMillis(backoffDelayMs(attempts, backoffInitialMs, backoffMaxMs));
                        row.scheduleNextAttempt(nextAttempt);
                        // Hacia ARRIBA: truncado, la pasada llegaría microsegundos antes de que la fila sea elegible.
                        nextAttemptAtMs = nextAttempt.toEpochMilli() + 1;
                    }
                    return new MarkFailedOutcome(attempts, deadLettered, nextAttemptAtMs);
                })
                // La fila desapareció entre el reclamo y el desenlace: no hay nada que
                // actualizar, y se reporta agotada para no reintentar sobre un id que ya no está.
                .orElse(new MarkFailedOutcome(maxAttempts, true, Long.MAX_VALUE));
    }

    // Backoff exponencial (multiplicador 2) con tope: initial * 2^(attempts-1), saturado en
    // max. En long y con guarda del desplazamiento para no desbordar.
    private static long backoffDelayMs(int attempts, long backoffInitialMs, long backoffMaxMs) {
        int shift = Math.min(attempts - 1, 62);
        long delay = backoffInitialMs << shift;
        if (delay < 0 || delay > backoffMaxMs) {
            return backoffMaxMs;
        }
        return delay;
    }

    /** {@code nextAttemptAtMs}: cuándo vuelve a ser elegible la fila (Long.MAX_VALUE si se rindió); el relay lo recuerda. */
    record MarkFailedOutcome(int attempts, boolean deadLettered, long nextAttemptAtMs) {
    }
}`;

  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxRelayStore'),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.util.ArrayList',
        'java.util.List',
        'java.util.UUID',
        'org.springframework.data.domain.PageRequest',
        'org.springframework.stereotype.Component',
        ...claimTx.imports
      ],
      body
    )
  };
}

// ─── El relay por réplica (DSL 2.26, inc. 9) ─────────────────────────────────
//
// El relay ya no es un `@Scheduled` de 1 s: lleva su propio bucle, uno por réplica, en un hilo de plataforma (como el
// sondeador del cronómetro). Lo despierta el commit de la transacción que escribe en el outbox (`OutboxAppended`, que
// publica el bridge), sondea de respaldo cada `outbox.relay.poll-ms` y recuerda el reintento más próximo que programó
// para no esperar al respaldo tras un fallo. La regla de cuándo corre la pasada siguiente es `relayNextRunMs` de
// keel-core/gen/timer-plan.js, la misma en los cuatro generadores.
//
// La pausa del arnés (resiembra del broker) deja de depender de `ScheduledAnnotationBeanPostProcessor`: el relay expone
// `pause()`/`resume()`, y el arnés los llama por reflexión sobre el bean, que resuelve por nombre.

/** El evento con el que el bridge avisa de una fila nueva del outbox: lo oye el relay TRAS el commit. */
export const OUTBOX_APPENDED_CLASS = 'OutboxAppended';

/** La línea con la que el bridge avisa al relay, tras escribir la fila (el sabotaje `relay-no-wake` la quita). */
export const OUTBOX_WAKE_LINE = `events.publishEvent(${OUTBOX_APPENDED_CLASS}.INSTANCE);`;

function renderAppended(model) {
  const body = `/**
 * Una fila nueva en el outbox. La publica el bridge al escribirla, DENTRO de la transacción del cambio, y el relay de
 * esta réplica la oye después del commit ({@code @TransactionalEventListener}): es lo que hace que el evento salga en
 * milisegundos en vez de esperar al sondeo de respaldo. Si la transacción revierte, no llega a nadie.
 */
public record ${OUTBOX_APPENDED_CLASS}() {

    public static final ${OUTBOX_APPENDED_CLASS} INSTANCE = new ${OUTBOX_APPENDED_CLASS}();
}`;
  return { path: javaPath(model, OUTBOX_PKG, OUTBOX_APPENDED_CLASS), content: javaFile(subPackage(model, OUTBOX_PKG), [], body) };
}

/** Los imports del bucle del relay, en las dos ramas. */
const RELAY_LOOP_IMPORTS = [
  'java.util.concurrent.CountDownLatch',
  'java.util.concurrent.TimeUnit',
  'java.util.concurrent.atomic.AtomicLong',
  'java.util.concurrent.locks.ReentrantLock',
  'org.springframework.context.SmartLifecycle',
  'org.springframework.core.task.SimpleAsyncTaskExecutor',
  'org.springframework.transaction.event.TransactionPhase',
  'org.springframework.transaction.event.TransactionalEventListener'
];

/** Los campos del bucle: el sondeo de respaldo, el interruptor y el estado del despertar y de la pausa. */
function relayLoopFields() {
  return `    /** El sondeo de RESPALDO: lo normal es que despierte el commit (ver {@link #onAppended}). */
    @Value("\${${OUTBOX_RELAY.pollMs.key}:${OUTBOX_RELAY.pollMs.default}}")
    private long pollMs;

    /** El interruptor de los relojes, el mismo que el del cronómetro: en {@code test} va apagado. */
    @Value("\${${TIMER_SWITCH.key}:${TIMER_SWITCH.default}}")
    private boolean enabled;

    private final Object monitor = new Object();
    /** Lo tiene la pasada mientras corre: {@link #pause()} lo toma para esperar a la que esté en vuelo. */
    private final ReentrantLock passLock = new ReentrantLock();
    private volatile boolean running;
    private volatile boolean paused;
    private boolean woken;
    /** El reintento más próximo que esta réplica programó y aún no ha llegado; {@code Long.MAX_VALUE}: ninguno. */
    private long pendingRetryMs = Long.MAX_VALUE;
    private volatile CountDownLatch stopped;
    private final AtomicLong passes = new AtomicLong();`;
}

/** Los métodos del bucle, comunes a las dos ramas: `relay()` es la pasada de cada una. */
function relayLoopMethods(model) {
  return `    /**
     * Cuándo corre la pasada siguiente ({@code relayNextRunMs} de keel-core/gen/timer-plan.js): en el acto con el lote
     * lleno (quedan pendientes); si no, al primero del reintento más próximo que esta réplica programó y del sondeo de
     * respaldo. Un reintento ya vencido al empezar la pasada lo reclamó ella, así que se olvida.
     */
    long nextRun(boolean full, long retryAtMs, long passStartMs) {
        long remembered = pendingRetryMs > passStartMs ? pendingRetryMs : Long.MAX_VALUE;
        pendingRetryMs = Math.min(remembered, retryAtMs);
        long now = System.currentTimeMillis();
        if (full) {
            return now;
        }
        return Math.min(pendingRetryMs, now + pollMs);
    }

    /** Una fila nueva confirmada en ESTA réplica: el relay sale ya, sin esperar al sondeo. */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onAppended(${OUTBOX_APPENDED_CLASS} appended) {
        wake();
    }

    /** Adelanta la pasada a AHORA. Un despertar durante una pasada no se pierde: la siguiente va sin dormir. */
    public void wake() {
        synchronized (monitor) {
            woken = true;
            monitor.notifyAll();
        }
    }

    /**
     * Para el relay de esta réplica y ESPERA a la pasada que esté en vuelo: al volver, no hay ninguna publicando. Lo usa
     * el arnés durante la resiembra del broker. Devuelve si había un relay en marcha que pausar.
     */
    public boolean pause() {
        synchronized (monitor) {
            paused = true;
            monitor.notifyAll();
        }
        passLock.lock();
        passLock.unlock();
        return running;
    }

    /** Lo reanuda, con una pasada en el acto: lo escrito durante la pausa despertó a un relay parado. */
    public void resume() {
        synchronized (monitor) {
            paused = false;
            woken = true;
            monitor.notifyAll();
        }
    }

    private void loop() {
        while (running) {
            synchronized (monitor) {
                while (running && paused) {
                    try {
                        monitor.wait();
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                woken = false;
            }
            long next;
            passLock.lock();
            try {
                // La pausa pudo llegar entre la espera y el candado: entonces esta pasada no corre.
                if (paused || !running) {
                    continue;
                }
                passes.incrementAndGet();
                next = relay();
            } catch (RuntimeException failure) {
                log.error("La pasada del relay falló; se reintenta tras el sondeo de respaldo", failure);
                next = System.currentTimeMillis() + pollMs;
            } finally {
                passLock.unlock();
            }
            synchronized (monitor) {
                long remaining;
                while (running && !woken && !paused && (remaining = next - System.currentTimeMillis()) > 0) {
                    try {
                        monitor.wait(remaining);
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            }
        }
    }

    /**
     * El hilo lo da un ejecutor de Spring con hilos de PLATAFORMA, no un {@code Thread} a mano (lo veta
     * check-logging.sh), y empieza sin contexto, como el {@code @Scheduled} al que sustituye.
     */
    @Override
    public void start() {
        running = true;
        stopped = new CountDownLatch(1);
        SimpleAsyncTaskExecutor executor = new SimpleAsyncTaskExecutor("${model.service.artifactId}-outbox-relay-");
        executor.setVirtualThreads(false);
        executor.execute(() -> {
            try {
                loop();
            } finally {
                stopped.countDown();
            }
        });
    }

    /** Al apagar se espera a la pasada en vuelo: cortarla deja filas con su lease, que otra réplica tendría que esperar. */
    @Override
    public void stop() {
        running = false;
        synchronized (monitor) {
            monitor.notifyAll();
        }
        if (stopped != null) {
            try {
                stopped.await(30, TimeUnit.SECONDS);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        }
    }

    @Override
    public boolean isRunning() {
        return running;
    }

    @Override
    public boolean isAutoStartup() {
        return enabled;
    }

    /** Cuántas pasadas lleva el bucle de esta réplica: en reposo, una por sondeo de respaldo. */
    long passes() {
        return passes.get();
    }`;
}

/**
 * La purga de lo ya publicado, en un bean APARTE del relay (inc. 9): antes compartían bean, y pausar el relay pausaba la
 * purga. La dispara el cronómetro (`OutboxEventPurgeTimer`) o, en un motor sin él, su `@Scheduled`; lo que hace es lo de
 * siempre.
 */
function renderPurge(model) {
  const document = model.persistenceKind === 'document';
  const { repository } = outboxNames(model);
  const call = document
    ? 'outboxRepository.deletePublishedBefore(cutoff)'
    : purgeCall({ what: 'Outbox', repository: 'outboxRepository', deleteMethod: 'deletePublishedBefore' });
  const body = `/**
 * Purga lo ya publicado del outbox (lo pendiente no se toca nunca): la tabla no es un histórico.${document ? '' : `
 *
 * <p>Por lotes y SIN transacción propia: cada lote confirma en la suya (ver BatchedPurge). Una sola transacción
 * alrededor de todo volvería a ser el DELETE único que esto sustituye.`}
 */
@Component
public class OutboxPurge {

    private static final Logger log = LoggerFactory.getLogger(OutboxPurge.class);

    private final ${repository} outboxRepository;

    @Value("\${${OUTBOX_PURGE.retentionDays.key}:${OUTBOX_PURGE.retentionDays.default}}")
    private int retentionDays;
${document ? '' : `\n${purgeSettings('outbox.purge')}\n`}
    public OutboxPurge(${repository} outboxRepository) {
        this.outboxRepository = outboxRepository;
    }

${purgeSchedule(model, OUTBOX_EVENT.table, OUTBOX_PURGE.cron)}    public void purge() {
        Instant cutoff = Instant.now().minus(retentionDays, ChronoUnit.DAYS);
        long deleted = ${call};
        if (deleted > 0) {
            log.info("Outbox: purgadas {} ${document ? 'documentos publicados' : 'filas publicadas'} antes de {}", deleted, cutoff);
        }
    }
}`;
  return {
    path: javaPath(model, OUTBOX_PKG, 'OutboxPurge'),
    content: javaFile(
      subPackage(model, OUTBOX_PKG),
      [
        'java.time.Instant',
        'java.time.temporal.ChronoUnit',
        'org.slf4j.Logger',
        'org.slf4j.LoggerFactory',
        'org.springframework.beans.factory.annotation.Value',
        'org.springframework.stereotype.Component',
        ...purgeScheduleImports(model, OUTBOX_EVENT.table),
        ...(document ? [] : purgeCallImports(model))
      ],
      body
    )
  };
}
