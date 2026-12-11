// Mensajería del servicio: solo los contratos transversales al broker.
// Build genera la EventEnvelope (envoltura de wire que reutiliza la
// EventMetadata que el agregado estampó al emitir: el eventId es la clave de
// idempotencia y no se regenera), por evento el record de integración
// <Evento>IntegrationEvent (gemelo de wire, desacoplado del dominio) y el
// PUERTO <Evento>Publisher (interfaz junto al record del evento en
// domain/events), y el bridge <Servicio>DomainEventBridge que traduce cada
// evento de dominio a su evento de integración y lo entrega según la
// reliability declarada (outbox transaccional o envío tras commit). También el
// record del payload de cada suscripción (contrato de la fuente, con su
// envoltura propia cuando envelope: wrapped).
//
// Lo único que depende del broker elegido (keel-stack.json) es el ENVÍO: la
// implementación de OutboxDispatcher (modo outbox) o de <Evento>Publisher
// (best-effort) y los listeners, que escribe el agente siguiendo la skill
// keel-spring-<broker>.

import { publisherResolutionNote } from '@keel-system/keel-core/gen/subscription-publishers';
import { callsPaymentGateway } from '../lib/payments-model.js';
import { commitsBeforeOutbound } from '@keel-system/keel-core/gen/outbound-boundary';
import { javaFile, javaPath, subPackage } from './render.js';
import { domainTypeImport } from './entities.js';
import { nullInclusion } from './dtos.js';
import { rawJsonAnnotations } from './jackson.js';
import { usesOutbox, outboxNames, OUTBOX_APPENDED_CLASS, OUTBOX_WAKE_LINE } from './outbox.js';
import { correlationImport } from './correlation.js';
import { usesTelemetry, messageTracingImport } from './telemetry.js';
import { deadLetterDestination, missingTargetRetryDestinations, subscriptionDestination } from '@keel-system/keel-core/gen';
import { acknowledgeNote } from '@keel-system/keel-core/gen/rejection-notes';
import { storedInNote } from '@keel-system/keel-core/gen/natural-key-guard';
import { credentialFinderName } from './repositories.js';
import { entryGateValue } from './services.js';
import { RACE_REDISPATCH_ATTEMPTS, REDISPATCH_CASES, raceNoteLines } from '@keel-system/keel-core/gen/race-notes';
import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { declaredConcurrencyError } from '@keel-system/keel-core/gen/constraint-errors';
import { claimedConflictLine, triggerWritesVersionedRoot } from '@keel-system/keel-core/gen/race-notes';
import { repositoryOf as triggerRootOf } from '@keel-system/keel-core/gen/features';

const MESSAGING_PKG = 'infrastructure.messaging';
const INTEGRATION_PKG = 'infrastructure.messaging.events';
const EVENTS_PKG = 'domain.events';
const SUBSCRIPTIONS_PKG = 'infrastructure.messaging.subscriptions';

export function generate(model) {
  if (!model.layersPresent.messaging) return [];
  const subscriptions = model.subscriptions ?? [];
  if (model.events.length === 0 && subscriptions.length === 0) return [];

  // El envelope es el contrato de (de)serialización tanto al publicar como al
  // consumir; se genera si hay publicación o suscripción.
  const files = [renderEnvelope(model)];
  // G132 (comparación de agentes, 2026-12-11): con una suscripción `envelope: keel`, el lector de la envoltura y su
  // violación de contrato, como EventEnvelope.parse de keel-nest y keel-dotnet. Sin él, el agente lo escribía a mano y
  // un mensaje sin eventId se confirmaba y se perdía, en vez de ir al descarte.
  if (readsKeelEnvelope(model)) files.push(renderContractViolation(model), renderEnvelopeParseTest(model));
  // G136: el helper que vuelve a despachar ante el conflicto de versión, con una suscripción que escribe por la persistencia.
  if (usesConflictRedispatch(model)) files.push(renderConflictRedispatch(model), renderConflictRedispatchTest(model));
  const outbox = usesOutbox(model);
  for (const event of model.events) {
    files.push(renderIntegrationEvent(model, event));
    if (!outbox) {
      files.push(renderPublisherPort(model, event));
      files.push(renderPublisherStub(model, event));
    }
  }
  if (model.events.length > 0) files.push(renderBridge(model, outbox));
  for (const sub of subscriptions) {
    files.push(renderSubscriptionMessage(model, sub));
    if (sub.envelopeRecord) files.push(renderSubscriptionEnvelope(model, sub));
  }
  return files;
}

/** G136: ¿emite build el helper que vuelve a despachar ante el conflicto de versión? Con suscripciones y persistencia. */
export function usesConflictRedispatch(model) {
  return Boolean(model.layersPresent?.persistence) && (model.subscriptions ?? []).length > 0;
}

const REDISPATCH_CALL = 'ConflictRedispatch.run(() -> …) (infrastructure.messaging)';

function renderConflictRedispatch(model) {
  const code = declaredConcurrencyError(model)?.code ?? FRAMEWORK_ERRORS.concurrency.code;
  const body = `/**
 * Despacha y, ante el conflicto de versión, vuelve a despachar en el acto, releyendo, hasta {@link #ATTEMPTS} veces en total;
 * agotadas, o ante cualquier otro error, el error sigue su curso: lo clasifica el reintento del listener. La transición ya
 * inválida NO es el conflicto: esa es la carrera resuelta, y la decide el listener con la nota de su mensaje. Lo emite build
 * para que ningún listener escriba su propio bucle (G136: unos agentes lo hacían y otros no).
 */
public final class ConflictRedispatch {

    /** Despachos como mucho, el primero incluido. */
    public static final int ATTEMPTS = ${RACE_REDISPATCH_ATTEMPTS};

    private ConflictRedispatch() {
    }

    /**
     * ¿Es el conflicto de versión? El bloqueo optimista de Spring (la base de org.springframework.dao, no la de JPA ni la de
     * Mongo) o el error del diseño en que lo traduce el guardado que abre su transacción (${code}).
     */
    public static boolean isVersionConflict(RuntimeException error) {
        return error instanceof OptimisticLockingFailureException
                || (error instanceof DomainException domain && ${JSON.stringify(code)}.equals(domain.getCode()));
    }

    /** Despacha con el reintento del conflicto de versión. */
    public static void run(Runnable dispatch) {
        for (int attempt = 1; ; attempt++) {
            try {
                dispatch.run();
                return;
            } catch (RuntimeException error) {
                if (!isVersionConflict(error) || attempt >= ATTEMPTS) {
                    throw error;
                }
            }
        }
    }
}`;
  return {
    path: javaPath(model, MESSAGING_PKG, 'ConflictRedispatch'),
    content: javaFile(subPackage(model, MESSAGING_PKG), ['org.springframework.dao.OptimisticLockingFailureException', `${subPackage(model, 'domain.errors')}.DomainException`], body)
  };
}

/** El helper EJECUTADO contra los casos RD-* de keel-core (keel-core/gen/race-notes.js), con el conflicto de Spring. */
function renderConflictRedispatchTest(model) {
  const className = 'ConflictRedispatchTest';
  const cases = REDISPATCH_CASES.map(
    (entry) => `    @Test
    void ${entry.id.replace('-', '').toLowerCase()}() {
        assertRedispatch(new String[] {${entry.script.map((step) => JSON.stringify(step)).join(', ')}}, ${entry.calls}, ${JSON.stringify(entry.outcome)});
    }`
  );
  const body = `/** G136: ConflictRedispatch contra los casos RD-* de keel-core: tres despachos en total, y solo ante el conflicto. */
class ${className} {

    private static void assertRedispatch(String[] script, int calls, String outcome) {
        int[] made = {0};
        String result = "applied";
        try {
            ConflictRedispatch.run(() -> {
                String step = script[made[0]++];
                if (step.equals("conflict")) {
                    throw new OptimisticLockingFailureException("conflicto de versión");
                }
                if (step.equals("other")) {
                    throw new IllegalStateException("otro");
                }
            });
        } catch (OptimisticLockingFailureException conflict) {
            result = "conflict";
        } catch (IllegalStateException other) {
            result = "other";
        }
        assertEquals(calls, made[0]);
        assertEquals(outcome, result);
    }

${cases.join('\n\n')}
}`;
  return {
    path: javaPath(model, MESSAGING_PKG, className, 'test'),
    content: javaFile(
      subPackage(model, MESSAGING_PKG),
      ['org.junit.jupiter.api.Test', 'org.springframework.dao.OptimisticLockingFailureException', 'static org.junit.jupiter.api.Assertions.assertEquals'],
      body
    )
  };
}

/** ¿Alguna suscripción recibe la envoltura estándar de Keel? Entonces la envoltura se LEE del cable (G132). */
export function readsKeelEnvelope(model) {
  return (model.subscriptions ?? []).some((sub) => sub.envelope === 'keel');
}

function renderContractViolation(model) {
  const body = `/**
 * Un mensaje que incumple el contrato de la suscripción (la envoltura Keel que no lo es: sin metadata, sin data, sin
 * eventId…). Es un IllegalArgumentException a propósito: el reintento del listener (RabbitTopologyConfig, el
 * DefaultErrorHandler de Kafka) ya no reintenta esa clase, así que el mensaje va al descarte, donde el emisor lo ve, y
 * no se confirma ni se pierde. Lo mismo que MessageContractViolation de keel-nest y keel-dotnet.
 */
public class MessageContractViolation extends IllegalArgumentException {

    public MessageContractViolation(String message) {
        super(message);
    }

    public MessageContractViolation(String message, Throwable cause) {
        super(message, cause);
    }
}`;
  return { path: javaPath(model, MESSAGING_PKG, 'MessageContractViolation'), content: javaFile(subPackage(model, MESSAGING_PKG), [], body) };
}

/** El lector de la envoltura, EJECUTADO por la prueba unitaria del proyecto: los casos de EventEnvelope.parse de keel-nest. */
function renderEnvelopeParseTest(model) {
  const className = 'EventEnvelopeParseTest';
  const body = `/**
 * El lector de la envoltura Keel (G132): lo que cumple el contrato se lee con el data sin leer, y lo que no, es
 * MessageContractViolation, que el listener no reintenta. Sin contenedores ni contexto de Spring.
 */
class ${className} {

    private final ObjectMapper mapper = JsonMapper.builder().build();

    private static final String VALID = """
            {"metadata": {"eventId": "e-1", "eventType": "thing.happened", "eventVersion": 1,
             "occurredAt": "2026-12-11T10:00:00Z", "source": "svc", "correlationId": null},
             "data": {"id": "x"}}""";

    @Test
    void readsAValidEnvelopeLeavingDataUnread() {
        EventEnvelope<JsonNode> envelope = EventEnvelope.parse(mapper, VALID);
        assertEquals("e-1", envelope.metadata().eventId());
        assertEquals("thing.happened", envelope.metadata().eventType());
        assertEquals(1, envelope.metadata().eventVersion());
        assertNull(envelope.metadata().correlationId());
        assertEquals("x", envelope.data().get("id").asString());
    }

    @Test
    void rejectsWhatBreaksTheContract() {
        for (String broken : new String[] {
                "no es json",
                "{\\"data\\": {}}",
                VALID.replace("\\"data\\": {\\"id\\": \\"x\\"}", "\\"payload\\": {}"),
                VALID.replace("\\"eventId\\": \\"e-1\\", ", ""),
                VALID.replace("\\"eventId\\": \\"e-1\\"", "\\"eventId\\": null"),
                VALID.replace("\\"eventType\\": \\"thing.happened\\"", "\\"eventType\\": 7"),
                VALID.replace("2026-12-11T10:00:00Z", "ayer")}) {
            assertThrows(MessageContractViolation.class, () -> EventEnvelope.parse(mapper, broken), broken);
        }
    }

    @Test
    void theViolationIsNotRetried() {
        assertInstanceOf(IllegalArgumentException.class, new MessageContractViolation("x"));
    }
}`;
  return {
    path: javaPath(model, MESSAGING_PKG, className, 'test'),
    content: javaFile(
      subPackage(model, MESSAGING_PKG),
      [
        'org.junit.jupiter.api.Test',
        'tools.jackson.databind.JsonNode',
        'tools.jackson.databind.ObjectMapper',
        'tools.jackson.databind.json.JsonMapper',
        'static org.junit.jupiter.api.Assertions.assertEquals',
        'static org.junit.jupiter.api.Assertions.assertInstanceOf',
        'static org.junit.jupiter.api.Assertions.assertNull',
        'static org.junit.jupiter.api.Assertions.assertThrows'
      ],
      body
    )
  };
}

// G132: el lector de la envoltura del cable, con la regla de EventEnvelope.parse de keel-nest y keel-dotnet.
const ENVELOPE_PARSE = `

    /**
     * Lee una envoltura Keel del cable (lo que llega a una suscripción con {@code envelope: keel}). El {@code data}
     * queda sin leer, como {@link JsonNode}: se lee DESPUÉS de filtrar por {@code metadata.eventType}, con la clase del
     * mensaje de la suscripción ({@code mapper.treeToValue(envelope.data(), XxxMessage.class)}), porque el canal
     * transporta también eventos que no son de este servicio. Una envoltura que no lo es incumple el contrato: es
     * {@link MessageContractViolation}, que el listener no reintenta y manda al descarte.
     */
    public static EventEnvelope<JsonNode> parse(ObjectMapper mapper, String text) {
        JsonNode root;
        try {
            root = mapper.readTree(text);
        } catch (RuntimeException notJson) {
            throw new MessageContractViolation("El mensaje no es JSON válido", notJson);
        }
        JsonNode metadata = root == null ? null : root.get("metadata");
        if (root == null || !root.isObject() || !root.has("data") || metadata == null || !metadata.isObject()) {
            throw new MessageContractViolation("El mensaje no trae la envoltura Keel (metadata + data)");
        }
        JsonNode version = metadata.get("eventVersion");
        if (version == null || !version.isInt()) {
            throw new MessageContractViolation("metadata.eventVersion no cumple el contrato del cable");
        }
        Instant occurredAt;
        try {
            occurredAt = Instant.parse(text(metadata, "occurredAt", true));
        } catch (DateTimeParseException wrong) {
            throw new MessageContractViolation("metadata.occurredAt no cumple el contrato del cable", wrong);
        }
        return new EventEnvelope<>(
                new EventMetadata(
                        text(metadata, "eventId", true),
                        text(metadata, "eventType", true),
                        version.intValue(),
                        occurredAt,
                        text(metadata, "source", true),
                        text(metadata, "correlationId", false),
                        text(metadata, "traceparent", false)),
                root.get("data"));
    }

    private static String text(JsonNode metadata, String name, boolean required) {
        JsonNode value = metadata.get(name);
        if (value == null || value.isNull()) {
            if (required) {
                throw new MessageContractViolation("La envoltura no trae metadata." + name);
            }
            return null;
        }
        if (!value.isString()) {
            throw new MessageContractViolation("metadata." + name + " no es texto");
        }
        return value.asString();
    }`;

function renderEnvelope(model) {
  // Con telemetría, el contexto de traza se estampa AQUÍ y no en el bridge: por aquí pasan las
  // dos vías de publicación —el bridge en modo outbox y el <Evento>Publisher que escribe el
  // agente en best-effort—, así que el agente no tiene que acordarse de nada y la firma no
  // cambia. Se lee del span activo, que en los dos casos es todavía el de la petición.
  const telemetry = usesTelemetry(model);
  const traceparent = telemetry ? 'MessageTracing.currentTraceparent()' : 'null';
  const reads = readsKeelEnvelope(model);
  const body = `/**
 * Envoltura estándar de los eventos publicados: metadata + payload.
 *
 * La metadata es la MISMA que el agregado estampó al emitir el evento de
 * dominio (ver domain/events/EventMetadata): conserva el eventId, que es la
 * clave de idempotencia del consumidor. Aquí solo se le añaden la correlación
 * y el contexto de traza del request, que el dominio no conoce${
   telemetry ? '' : ' (este servicio\n * no tiene telemetría: el traceparent viaja a null)'
 }.
 */
public record EventEnvelope<T>(EventMetadata metadata, T data) {

    public static <T> EventEnvelope<T> of(EventMetadata metadata, T data, String correlationId) {
        return new EventEnvelope<>(metadata.withContext(correlationId, ${traceparent}), data);
    }${reads ? ENVELOPE_PARSE : ''}
}`;
  const imports = [`${subPackage(model, EVENTS_PKG)}.EventMetadata`];
  if (reads) imports.push('java.time.Instant', 'java.time.format.DateTimeParseException', 'tools.jackson.databind.JsonNode', 'tools.jackson.databind.ObjectMapper');
  if (telemetry) imports.push(messageTracingImport(model));
  return {
    path: javaPath(model, MESSAGING_PKG, 'EventEnvelope'),
    content: javaFile(subPackage(model, MESSAGING_PKG), imports, body)
  };
}

// Gemelo de wire del evento de dominio: lo que sale del servicio. Existe para
// que un cambio de serialización o de broker nunca obligue a tocar el dominio.
function renderIntegrationEvent(model, event) {
  const imports = new Set([
    `${subPackage(model, EVENTS_PKG)}.EventMetadata`,
    'com.fasterxml.jackson.annotation.JsonIgnore'
  ]);
  const components = event.fields.map((field) => {
    for (const name of field.imports) imports.add(name);
    const typeImport = domainTypeImport(model, field);
    if (typeImport) imports.add(typeImport);
    return `${rawJsonAnnotations(model, field, imports)}${field.javaType} ${field.name}`;
  });
  const payloadParams = components.join(', ');

  const body = `/**
 * Evento de integración ${event.name}: proyección de wire del evento de dominio
 * ${event.className}${event.channel ? `, publicado en el canal '${event.channel}'` : ''}.
 *
 * Deliberadamente desacoplado del dominio: cambiar el broker o el formato de
 * serialización no debe alcanzar a domain/events.
 *
 * La metadata se conserva como componente (el bridge la necesita para construir
 * la EventEnvelope) pero NO se serializa: la metadata autoritativa del mensaje
 * es la del envelope, y duplicarla en 'data' confundiría al consumidor.
 */
${nullInclusion(model, imports)}public record ${event.integrationClass}(@JsonIgnore EventMetadata metadata${payloadParams ? `, ${payloadParams}` : ''}) {
}`;
  return {
    path: javaPath(model, INTEGRATION_PKG, event.integrationClass),
    content: javaFile(subPackage(model, INTEGRATION_PKG), [...imports], body)
  };
}

// Bridge domain → integración. Escucha lo que el adaptador de repositorio
// publicó al drenar el agregado y entrega según la reliability del diseño:
//   outbox      → @EventListener síncrono, DENTRO de la transacción del cambio
//                 (la fila y el cambio confirman o revierten juntos).
//   best-effort → @TransactionalEventListener(AFTER_COMMIT): nunca se publica
//                 un evento de una transacción que revirtió.
function renderBridge(model, outbox) {
  const imports = new Set([
    correlationImport(model),
    'org.springframework.stereotype.Component'
    // EventEnvelope vive en este mismo paquete: no se importa.
  ]);
  for (const event of model.events) {
    imports.add(`${subPackage(model, EVENTS_PKG)}.${event.className}`);
    imports.add(`${subPackage(model, INTEGRATION_PKG)}.${event.integrationClass}`);
  }

  const fields = [];
  const ctorParams = [];
  const ctorAssigns = [];

  if (outbox) {
    imports.add('org.springframework.beans.factory.annotation.Value');
    imports.add('org.springframework.context.event.EventListener');
    imports.add('tools.jackson.core.JacksonException');
    imports.add('tools.jackson.databind.ObjectMapper');
    // El espejo persistido del outbox cambia de nombre con el modelo (Jpa /
    // Document), pero el bridge lo usa igual: escribe la fila y se acabó.
    const outboxTypes = outboxNames(model);
    imports.add(`${subPackage(model, 'infrastructure.messaging.outbox')}.${outboxTypes.entity}`);
    imports.add(`${subPackage(model, 'infrastructure.messaging.outbox')}.${outboxTypes.repository}`);
    imports.add(`${subPackage(model, 'infrastructure.messaging.outbox')}.${OUTBOX_APPENDED_CLASS}`);
    imports.add('org.springframework.context.ApplicationEventPublisher');
    imports.add('java.time.Instant');
    imports.add('java.util.UUID');
    fields.push(
      `    private final ${outboxTypes.repository} outboxRepository;`,
      '    private final ObjectMapper objectMapper;',
      '    private final ApplicationEventPublisher events;'
    );
    ctorParams.push(`${outboxTypes.repository} outboxRepository`, 'ObjectMapper objectMapper', 'ApplicationEventPublisher events');
    ctorAssigns.push(
      '        this.outboxRepository = outboxRepository;',
      '        this.objectMapper = objectMapper;',
      '        this.events = events;'
    );
  } else {
    imports.add('org.springframework.transaction.event.TransactionalEventListener');
    imports.add('org.springframework.transaction.event.TransactionPhase');
    for (const event of model.events) {
      // El puerto vive en el mismo paquete que el bridge (G141): sin import.
      const field = publisherField(event);
      fields.push(`    private final ${event.publisherClass} ${field};`);
      ctorParams.push(`${event.publisherClass} ${field}`);
      ctorAssigns.push(`        this.${field} = ${field};`);
    }
  }

  // Destino y routing key solo los necesita el modo outbox, que es quien escribe
  // la fila (append). En best-effort el bridge no toca el transporte: cada
  // <Evento>Publisher lee sus propias propiedades, así que declararlas aquí
  // dejaba un @Value muerto por evento más el del destino.
  const destinationField =
    outbox && model.events[0]
      ? `    @Value("\${${model.events[0].destinationProperty}:${model.events[0].destinationDefault}}")\n    private String destination;`
      : '';
  const routingFields = outbox
    ? model.events
        .map(
          (event) =>
            `    @Value("\${${event.routingKeyProperty}:${event.routingKeyDefault}}")\n    private String ${routingField(event)};`
        )
        .join('\n\n')
    : '';

  const methods = model.events.map((event) => renderBridgeMethod(event, outbox)).join('\n\n');

  const body = `/**
 * ${model.service.className}DomainEventBridge — traduce cada evento de dominio a su evento de
 * integración y lo entrega ${
   outbox
     ? 'al outbox DENTRO de la transacción que provocó el cambio: la fila y el\n * cambio del agregado confirman o revierten juntos (reliability: outbox).'
     : 'tras confirmar la transacción (reliability: best-effort): un rollback\n * no publica nada, pero un fallo del broker sí pierde el evento.'
 }
 *
 * Los eventos llegan aquí porque el adaptador de repositorio drena
 * pullDomainEvents() al persistir el agregado. Nadie más publica eventos.
 */
@Component
public class ${model.service.className}DomainEventBridge {

${[destinationField, routingFields, fields.join('\n')].filter(Boolean).join('\n\n')}

    public ${model.service.className}DomainEventBridge(${ctorParams.join(', ')}) {
${ctorAssigns.join('\n')}
    }

${methods}${outbox ? `\n\n${renderOutboxAppend(model)}` : ''}
}`;

  return {
    path: javaPath(model, MESSAGING_PKG, `${model.service.className}DomainEventBridge`),
    content: javaFile(subPackage(model, MESSAGING_PKG), [...imports], body)
  };
}

function renderBridgeMethod(event, outbox) {
  const args = event.fields.map((f) => `event.${f.name}()`).join(', ');
  const listener = outbox ? '@EventListener' : '@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)';
  // El `eventType` de la fila del outbox es la ETIQUETA DEL SOBRE, no el tipo Java: el
  // dispatcher la publica como atributo nativo del mensaje (message attribute en SNS,
  // `props.setType` en AMQP) y en SNS es sobre ESE valor que filtra la FilterPolicy que
  // siembra `init-messaging.sh` — cuyos valores salen de `eventTypesByChannel`, o sea,
  // del nombre del evento en el diseño. Con el nombre de la clase el filtro no casa y
  // SNS descarta el mensaje EN SILENCIO: no hay error, ni log, ni excepción; el evento
  // simplemente no llega. Debe ser el mismo literal que estampa EventMetadata.now(...)
  // en el cuerpo, o el sobre y la carta dirían cosas distintas.
  const delivery = outbox
    ? `        append(${routingField(event)}, "${event.name}", envelope);`
    : `        ${publisherField(event)}.publish(integrationEvent, correlationId);`;

  // La envoltura solo la construye el bridge en modo outbox: es lo que serializa
  // en la fila. En best-effort la arma el publisher (tiene que hacerlo de todos
  // modos, porque es quien conoce el transporte), así que calcularla aquí dejaba
  // una variable local sin usar por evento.
  const envelope = outbox
    ? `        EventEnvelope<${event.integrationClass}> envelope = EventEnvelope.of(event.metadata(), integrationEvent, correlationId);\n`
    : '';

  return `    /** ${event.name}: evento de dominio → evento de integración. */
    ${listener}
    public void on${event.className}(${event.className} event) {
        String correlationId = CorrelationContext.get();
        ${event.integrationClass} integrationEvent = new ${event.integrationClass}(event.metadata()${args ? `, ${args}` : ''});
${envelope}${delivery}
    }`;
}

// Escritura de la fila del outbox: misma transacción que el cambio del agregado.
function renderOutboxAppend(model) {
  return `    private void append(String routingKey, String eventType, EventEnvelope<?> envelope) {
        try {
            outboxRepository.save(new ${outboxNames(model).entity}(
                    UUID.randomUUID(),
                    destination,
                    routingKey,
                    eventType,
                    objectMapper.writeValueAsString(envelope),
                    Instant.now(),
                    null,
                    0,
                    null,
                    null));
            // Despierta al relay de ESTA réplica tras el commit (DSL 2.26, inc. 9): el evento sale ya, sin esperar
            // al sondeo de respaldo. Si la transacción revierte, el aviso no llega a nadie.
            ${OUTBOX_WAKE_LINE}
        } catch (JacksonException ex) {
            // Serializar un evento propio no puede fallar: si falla, el diseño
            // del payload está roto y la transacción debe revertir.
            throw new IllegalStateException("No se pudo serializar el evento " + eventType, ex);
        }
    }`;
}

function publisherField(event) {
  return event.publisherClass[0].toLowerCase() + event.publisherClass.slice(1);
}

function routingField(event) {
  return `${event.className[0].toLowerCase()}${event.className.slice(1).replace(/Event$/, '')}RoutingKey`;
}

// Puerto de publicación del evento: interfaz pura en domain/events. Solo existe
// en modo best-effort; con outbox la entrega la hace el relay vía OutboxDispatcher.
function renderPublisherPort(model, event) {
  const body = `/**
 * Puerto de publicación del evento de integración ${event.name}. La
 * implementación (broker del stack) vive en infrastructure/messaging y la
 * escribe el agente; el único que lo invoca es el bridge de eventos.
 */
public interface ${event.publisherClass} {

    void publish(${event.integrationClass} event, String correlationId);
}`;
  return {
    // En infrastructure.messaging y no en domain.events: nombra el evento de INTEGRACIÓN, que es de infraestructura, y solo lo
    // usan el bridge y el stub. En domain.events el dominio dependía de la infraestructura (G141, tanda 1 de file-vault).
    path: javaPath(model, MESSAGING_PKG, event.publisherClass),
    content: javaFile(subPackage(model, MESSAGING_PKG), [`${subPackage(model, INTEGRATION_PKG)}.${event.integrationClass}`], body)
  };
}

// Stub transversal del puerto: satisface la inyección para que el contexto
// arranque sin broker; el agente lo sustituye por el publisher real.
function renderPublisherStub(model, event) {
  const stubClass = `${event.publisherClass}Stub`;
  const body = `@Component
public class ${stubClass} implements ${event.publisherClass} {

    private static final Logger log = LoggerFactory.getLogger(${stubClass}.class);

    @Override
    public void publish(${event.integrationClass} event, String correlationId) {
        // TODO (agente): sustituir este stub por el publisher real del broker
        //   elegido en keel-stack.json (skill keel-spring-<broker>):
        //   envolver con EventEnvelope.of(event.metadata(), event, correlationId)
        //   y publicar en el destino/routing key declarados. Mientras tanto solo
        //   se traza, para que el contexto arranque sin broker.
        log.warn("Publisher no implementado: {} no salió del servicio (correlationId={})", "${event.name}", correlationId);
    }
}`;
  return {
    path: javaPath(model, MESSAGING_PKG, stubClass),
    content: javaFile(subPackage(model, MESSAGING_PKG), [
      'org.slf4j.Logger',
      'org.slf4j.LoggerFactory',
      'org.springframework.stereotype.Component',
      `${subPackage(model, INTEGRATION_PKG)}.${event.integrationClass}`
    ], body)
  };
}

// Record del payload esperado del evento suscrito (contrato de la fuente).
// El listener que lo consume depende del broker: lo escribe el agente
// (skill keel-spring-<broker>) despachando la operación
// 'triggers' vía UseCaseMediator.
/**
 * Anticorrupción del payload entrante: los campos que el diseño declara `required`
 * tienen que venir de verdad.
 *
 * `@JsonIgnoreProperties(ignoreUnknown = true)` cubre los campos de MÁS. Los que
 * FALTAN entran como `null` sin que nada chiste, y no todos son inocuos: la marca
 * temporal que ordena las reentregas —para que un hecho viejo no pise a uno nuevo—
 * es un campo más de este record, y nula esa garantía se cae en silencio.
 *
 * **Va en un método aparte y NO en el constructor compacto**, que es la diferencia
 * con la guarda gemela de `http-clients.js`, y no es simetría mal hecha: en una
 * respuesta HTTP lanzar sube y sale como 500, pero aquí una excepción dispara el
 * `onFailure.retry` del diseño y acaba mandando el mensaje al DESCARTE. Un canal
 * compartido trae mensajes que no son nuestros —y hay que descartarlos sin lanzar,
 * como ya avisa el javadoc del contrato—, así que una guarda en el constructor
 * saltaría al deserializar, antes del filtro por `eventType`, y mandaría a la DLQ un
 * mensaje ajeno perfectamente válido. Por eso la llamada va DESPUÉS de enrutar, y
 * por eso `check-idempotency.sh` la exige (familia `payloadContract`): un método que
 * nadie llama no comprueba nada.
 */
function requireContractMethod(sub) {
  const required = (sub.fields ?? []).filter((field) => field.required);
  const bounded = (sub.fields ?? []).some((field) => (field.validation ?? []).length > 0);
  if (required.length === 0 && !bounded) return '';

  // Las COTAS del payload (longitudes, patrones, tamaños de lista) viajan como anotaciones en
  // los componentes del record y se comprueban aquí. Antes solo se miraba la presencia: un
  // payload fuera de cota entraba y reventaba después, o se reintentaba hasta la DLQ
  // (stock-reservation, R8). Es IllegalArgumentException, que build excluye de los reintentos.
  const bounds = bounded
    ? `
        var violations = VALIDATOR.validate(this);
        if (!violations.isEmpty()) {
            var first = violations.iterator().next();
            throw new IllegalArgumentException(
                    "${sub.name}: el mensaje incumple el contrato en '" + first.getPropertyPath() + "': " + first.getMessage());
        }`
    : '';

  const checks = required
    .map(
      (field) => `        if (${field.name} == null) {
            throw new IllegalArgumentException(
                    "${sub.name}: el mensaje no trae '${field.name}', que el contrato declara obligatorio");
        }`
    )
    .join('\n');

  return `
    /**
     * Contrato de la fuente: los campos que el diseño declara obligatorios tienen que
     * venir. Llámalo DESPUÉS de filtrar por {@code metadata.eventType} — un mensaje
     * ajeno del canal compartido se descarta SIN lanzar, y lanzar aquí lo mandaría al
     * descarte. Un payload que incumple el contrato (un campo que falta o fuera de cota)
     * lanza {@code IllegalArgumentException}, que va al descarte SIN reintentos: no se va a
     * volver válido reintentándolo. En SQS no hay exclusión por tipo: ahí manda el
     * maxReceiveCount de la cola.
     */
    public void requireContract() {
${[checks, bounds].filter(Boolean).join('\n')}
    }
`;
}

function renderSubscriptionMessage(model, sub) {
  const imports = new Set();
  for (const field of sub.fields) {
    for (const name of field.imports) imports.add(name);
    // Un enum o value object del diseño vive en otro paquete: sin este import el
    // record no compila (los campos de tipo de dominio no traen su propio import).
    const typeImport = domainTypeImport(model, field);
    if (typeImport) imports.add(typeImport);
  }
  // wireName: la fuente externa nombra el campo distinto que el diseño.
  // Las cotas del diseño como anotaciones de los componentes: las lee requireContract(). La
  // presencia la comprueba él mismo, con su mensaje propio, así que las de nulidad no van.
  const bounded = sub.fields.some((f) => (f.validation ?? []).length > 0);
  const components = sub.fields
    .map((f) => {
      const checks = (f.validation ?? []).filter((a) => !/^@(NotNull|NotBlank|NotEmpty)\b/.test(a));
      for (const annotation of checks) {
        const name = /^@(\w+)/.exec(annotation)[1];
        imports.add(name === 'Valid' ? 'jakarta.validation.Valid' : `jakarta.validation.constraints.${name}`);
      }
      const prefix = `${rawJsonAnnotations(model, f, imports)}${checks.length > 0 ? `${checks.join(' ')} ` : ''}`;
      if (!f.wireName) return `${prefix}${f.javaType} ${f.name}`;
      imports.add('com.fasterxml.jackson.annotation.JsonProperty');
      return `@JsonProperty("${f.wireName}") ${prefix}${f.javaType} ${f.name}`;
    })
    .join(', ');
  if (bounded) {
    imports.add('jakarta.validation.Validation');
    imports.add('jakarta.validation.Validator');
  }

  const annotations = [];
  if (sub.unknownFields !== 'fail') {
    imports.add('com.fasterxml.jackson.annotation.JsonIgnoreProperties');
    annotations.push('@JsonIgnoreProperties(ignoreUnknown = true)');
  }

  const body = `/**
 * Payload del evento ${sub.name}${sub.source ? ` (fuente: ${sub.source})` : ''}.
${contractJavadoc(sub, model)} */
${annotations.map((a) => `${a}\n`).join('')}public record ${sub.messageRecord}(${components}) {
${bounded ? '\n    private static final Validator VALIDATOR = Validation.buildDefaultValidatorFactory().getValidator();\n' : ''}${admittedPublishersMembers(sub, imports)}${requireContractMethod(sub)}}`;
  return {
    path: javaPath(model, SUBSCRIPTIONS_PKG, sub.messageRecord),
    content: javaFile(subPackage(model, SUBSCRIPTIONS_PKG), [...imports], body)
  };
}

// G61 (corrida notifications-spring, 2026-12-07): con `identity.resolvesTo: serviceClient` los emisores admitidos van como DATO
// en el mensaje, no solo en la nota: el agente los copiaba a una constante propia.
function admittedPublishersMembers(sub, imports) {
  const admitted = sub.identity?.admittedPublishers;
  if (!admitted) return '';
  imports.add('java.util.Set');
  return `
    /**
     * Los clientes máquina que resuelven como emisor (identity.resolvesTo: serviceClient): los de security.serviceClients
     * con los scopes de la regla de acceso de la operación. Los deriva build del diseño.
     */
    public static final Set<String> ADMITTED_PUBLISHERS = Set.of(${admitted.map((name) => JSON.stringify(name)).join(', ')});

    /** ¿Resuelve este emisor? Si no, es el caso de onUnresolved. */
    public static boolean admitsPublisher(String source) {
        return source != null && ADMITTED_PUBLISHERS.contains(source);
    }
`;
}

// Envoltura propia de la fuente (envelope: wrapped): el payload cuelga de
// payloadPath, no de la EventEnvelope de Keel.
function renderSubscriptionEnvelope(model, sub) {
  const imports = new Set(['com.fasterxml.jackson.annotation.JsonIgnoreProperties']);
  const components = [];
  const path = sub.payloadPath.split('.');
  if (path.length > 1) {
    // Payload anidado: el agente completa los niveles intermedios.
    components.push(`Object ${path[0]}`);
  } else {
    components.push(`${sub.messageRecord} ${path[0]}`);
  }
  if (sub.discriminator?.location === 'field' && !sub.discriminator.name.includes('.')) {
    components.push(`String ${sub.discriminator.name}`);
  }
  if (sub.messageId?.location === 'field' && !sub.messageId.name.includes('.')) {
    components.push(`String ${sub.messageId.name}`);
  }

  const body = `/**
 * Envoltura con la que ${sub.source ?? 'la fuente'} publica ${sub.name}: el
 * payload cuelga de '${sub.payloadPath}'.
${path.length > 1 ? ` * TODO (agente): tipar los niveles intermedios de '${sub.payloadPath}' hasta ${sub.messageRecord}.\n` : ''} */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ${sub.envelopeRecord}(${components.join(', ')}) {
}`;
  return {
    path: javaPath(model, SUBSCRIPTIONS_PKG, sub.envelopeRecord),
    content: javaFile(subPackage(model, SUBSCRIPTIONS_PKG), [...imports], body)
  };
}

// Quién consume la suscripción. Con RabbitMQ, las que comparten COLA las consume un solo listener que enruta por
// eventType (la skill lo exige: varios serían consumidores compitiendo que se reparten los mensajes); nombrar uno por
// suscripción contradecía a la skill (clasificador del control de stock-reservation, 2026-12-11).
function consumerOf(model, sub) {
  const broker = model.stack?.broker;
  if (broker === 'rabbitmq') {
    const queue = subscriptionDestination(broker, model, sub);
    const sharing = (model.subscriptions ?? []).filter((other) => subscriptionDestination(broker, model, other) === queue);
    if (sharing.length > 1) {
      return `el listener de la cola ${queue}, uno solo para ${sharing.map((other) => other.name).join(', ')}, que enruta por eventType (comparten la cola; lo escribe el agente)`;
    }
  }
  return `${sub.listenerClass} (listener del broker del stack; lo escribe el agente)`;
}

// El contrato de recepción, escrito donde el agente lo va a leer al escribir el listener.
function contractJavadoc(sub, model) {
  const lines = [];
  if (sub.envelope === 'wrapped') {
    lines.push(`Llega envuelto en ${sub.envelopeRecord}; el payload cuelga de '${sub.payloadPath}'.`);
  } else if (sub.envelope === 'keel') {
    lines.push(
      'Llega en la EventEnvelope estándar de Keel (metadata + data): léela con EventEnvelope.parse(mapper, texto), que ' +
        'rechaza la que incumple el contrato con MessageContractViolation (no la captures ni confirmes el mensaje: ' +
        'acaba en el descarte, donde el emisor lo ve). Filtra por metadata().eventType() y lee el payload con ' +
        `mapper.treeToValue(envelope.data(), ${sub.messageRecord}.class).`
    );
  } else {
    lines.push('Llega plano: el mensaje es este payload.');
  }
  if (sub.format !== 'json') {
    lines.push(`Formato: ${sub.format}${sub.schemaRef ? ` (schema '${sub.schemaRef}')` : ''}.`);
  }
  if (sub.discriminator) {
    lines.push(
      `Se reconoce por ${sub.discriminator.location} '${sub.discriminator.name}' == '${sub.discriminator.value}': el canal transporta más tipos, descarta el resto.`
    );
  } else if (sub.envelope === 'keel') {
    // El discriminador que NADIE declara y que hace falta igual. Con una fuente ajena
    // el diseño escribe `contract.discriminator` y este javadoc lo baja al listener;
    // con una fuente Keel no hay nada que declarar —`metadata.eventType` viaja siempre—
    // y por eso se olvidaba: el destino por convención es `<source>.events`, que
    // transporta TODOS los eventos de esa fuente, así que un listener sin filtro
    // despacha como suyo lo que no lo es. Se dice aunque este diseño tenga una sola
    // suscripción de ese origen: cuántos tipos viajan por el canal lo decide lo que
    // PUBLICA el emisor, no lo que nosotros consumimos.
    const shared = (model.subscriptions ?? [])
      .filter((other) => other.name !== sub.name && other.topicDefault === sub.topicDefault)
      .map((other) => other.name);
    lines.push(
      `Se reconoce por metadata.eventType == '${sub.name}': '${sub.topicDefault}' transporta todos los eventos de ${sub.source ?? 'la fuente'}, ` +
        `así que descarta el resto SIN lanzar excepción (una excepción dispara onFailure.retry y acaba mandando al descarte un mensaje válido que no era para ti).` +
        (shared.length > 0 ? ` En este diseño el destino lo comparten ${shared.join(', ')}.` : '')
    );
  }
  // De dónde sale la clave de deduplicación. El contrato puede declararla —una fuente
  // ajena que la pone en un metadato nativo del broker o en un campo del cuerpo—, pero con
  // la envoltura Keel ya existe sin declarar nada: `metadata.eventId`. Y con `none` o
  // `wrapped` sin `messageId` no hay ninguna, así que tampoco hay orden que prescribir.
  const dedupeKey = sub.messageId
    ? `${sub.messageId.location} '${sub.messageId.name}'`
    : sub.envelope === 'keel'
      ? 'metadata.eventId de la envoltura (lo estampa el emisor en el raise y viaja intacto)'
      : null;
  if (dedupeKey) {
    lines.push(`Deduplica por ${dedupeKey} antes de despachar (la entrega es at-least-once).`);
    // El orden del registro no es estilo: decide si un fallo transitorio se
    // reintenta o se traga el mensaje. Lo elige el diseño, no el agente.
    // Qué es lo que frena la repetición cambia la frase, y la frase es lo que el agente
    // implementa: decir «declara transiciones» sobre una operación guardada por su clave
    // natural es falso y manda a buscar un lifecycle que no existe.
    const guardReason =
      sub.triggerGuardKind === 'payment-reference'
        ? `es el cobro de la capa payments y su referencia (payments.charge.reference) es clave natural del registro: repetirlo responde el error de cobro ya pedido —trátalo como duplicado, sin segundo efecto— y no llega a la pasarela`
        : sub.triggerGuardKind === 'natural-key'
        ? `la clave de idempotencia participa en la clave natural del agregado, así que esa constraint ES la guarda —permanente y común a todas las puertas por las que entre la operación—`
        : `la operación declara transiciones, así que la repetición la frena el agregado`;
    lines.push(
      sub.triggerHasDomainGuard
        ? `Orden: IdempotencyGuard.alreadyProcessed(...) antes de despachar y record(...) DESPUÉS de que el handler termine bien. ${guardReason} y lo que no puede perderse es el mensaje: registrar ANTES haría que un fallo terminal se viera como «ya procesado» y su reintento no llegara nunca al descarte.`
        : `Orden: IdempotencyGuard.tryRecord(...) antes de despachar — la operación no declara ninguna guarda de dominio (ni transiciones, ni una clave de idempotencia sobre la clave natural) que frene la repetición, así que la ventana se cierra reclamando antes. Ojo: un fallo del handler deja el mensaje marcado y perdido; si eso no es tolerable, lo que falta es la guarda de dominio en el diseño.`
    );
    // G73: bajo tryRecord, el conflicto de versión pierde el mensaje marcado: se vuelve a despachar (keel-core/gen/race-notes.js).
    if (!sub.triggerHasDomainGuard && triggerWritesVersionedRoot(model, sub, triggerRootOf)) lines.push(claimedConflictLine({ conflict: 'OptimisticLockingFailureException, la base de org.springframework.dao', helper: REDISPATCH_CALL }));
    // Con storedIn (DSL 2.24) la clave del mensaje no es el campo de la clave natural: se dice cuál
    // es, o el agente busca por uno que la entidad no tiene. La frase es neutral y común a los cuatro.
    const storedIn = storedInNote(sub.triggerNaturalKeyGuard);
    if (storedIn) lines.push(storedIn);
    // La ventana. Se dice AQUÍ —y no solo en la referencia del DSL— porque este javadoc
    // es lo que lee quien escribe el listener, y la garantía que va a implementar no es
    // la que su nombre sugiere: el registro se purga, así que «no se procesa dos veces»
    // tiene fecha de caducidad. Con guarda de dominio da igual (el agregado no caduca);
    // sin ella, el efecto es repetible en cuanto pasa la retención.
    lines.push(
      `La deduplicación tiene VENTANA: el registro se purga a los processed-event.purge.retention-days (default 14, en parameters/), así que una reentrega posterior se procesa como nueva.` +
        (sub.triggerHasDomainGuard
          ? ` Aquí es inocuo: ${sub.triggerGuardKind === 'natural-key' ? 'la constraint de la clave natural' : 'la transición del agregado'} sigue rechazándola, y esa no caduca.`
          : ' Aquí NO es inocuo: sin transición que la frene, pasada la retención el efecto se vuelve a aplicar. Si el negocio necesita una ventana mayor, el mecanismo correcto es una guarda de dominio, no esta deduplicación — y eso es un hueco del diseño, no algo que se arregle en el listener.')
    );
  }
  // El «no existe» que SÍ se reintenta (keel-core, `missingTargetRetryDestinations`). Con Kafka
  // y RabbitMQ lo aplica la configuración de build; con SNS/SQS el reintento es la visibilidad
  // de la cola y el que decide es el listener del agente. En los tres, lo que lo rompe es lo
  // mismo: tragarse la excepción o mandarla a la DLQ por su cuenta como un rechazo más.
  const broker = model.stack?.broker;
  if (broker && missingTargetRetryDestinations(model, broker).includes(subscriptionDestination(broker, model, sub))) {
    lines.push(
      `Un «no existe» (NotFoundException) del caso de uso SÍ se reintenta: aquí suele ser la carrera de orden de un consumo asíncrono —el mensaje llega antes que el hecho del que depende— y el reintento la resuelve; agotado, va al descarte igual. ${
        broker === 'snssqs'
          ? 'Relánzalo para que la visibilidad de la cola lo reintente con la curva del diseño; no lo trates como los demás rechazos de negocio (ni lo confirmes ni lo mandes tú a la DLQ).'
          : 'Relánzalo tal cual (envuelto o no): lo reintenta la configuración que genera build. No lo confirmes ni lo mandes tú a la DLQ.'
      }`
    );
  }
  // La identidad de quien pide el trabajo. Por HTTP la pone el proveedor de identidad en
  // un claim; por un broker no llega ningún token, así que el diseño declara qué lo
  // sustituye — y si eso no se dice AQUÍ, que es lo que lee quien escribe el listener, la
  // costura de un solo punto que el DSL promete acaba repartida por el handler, o peor:
  // el inquilino se toma del payload, que lo elige el llamante.
  if (sub.identity) {
    lines.push(
      `Identidad del emisor: resuelve ${sub.identity.field} desde ${sub.identity.from.location === 'header' ? `el header '${sub.identity.from.name}'` : `el campo '${sub.identity.from.name}' del mensaje`}, y pásala YA RESUELTA a la operación. No la leas del payload: el DSL prohíbe que viaje ahí precisamente para que no haya dos versiones de la verdad.` +
        resolutionNote(sub.identity, `${sub.messageRecord}.admitsPublisher(source)`)
    );
    lines.push(
      sub.identity.onUnresolved === 'deadLetter'
        ? `Un emisor que no corresponda a nadie registrado va a la cola de descartes (onUnresolved: deadLetter): NO lo proceses y NO lo confirmes en silencio, porque el caso frecuente es un alta que falta y en silencio son efectos que no ocurren sin que nada dé error.`
        : `Un emisor que no corresponda a nadie registrado se descarta (onUnresolved: discard): confirma el mensaje y déjalo trazado en el log. Es un fallo PERMANENTE — reintentarlo no hará aparecer un registro que no existe.`
    );
  }
  // Otro camino puede sacar a la entidad del mismo estado antes que este listener. El
  // guard del agregado arbitra, y al perdedor se le rechaza la transición: eso es la
  // carrera resuelta, no un fallo. Si el handler lo trata como error, onFailure.retry lo
  // reintenta y acaba en la DLQ un mensaje perfectamente válido — ruido operativo que se
  // lee como incidente. Solo se dice cuando build ve la carrera, no en toda suscripción.
  if ((sub.triggerRaces ?? []).length > 0) {
    // G70: la transición inválida es la carrera; el conflicto de versión NO (keel-core/gen/race-notes.js). El de una carrera
    // SIMULTÁNEA de verdad también sale como conflicto de versión, pero al volver a despachar acaba en la transición inválida,
    // así que redespachar cubre los dos casos sin perder el mensaje de una escritura ajena. Se nombra la base de Spring
    // (OptimisticLockingFailureException) y no la de JPA: cubre también la documental.
    lines.push(
      ...raceNoteLines({
        races: sub.triggerRaces,
        invalid: 'InvalidStateTransitionException',
        conflict: 'OptimisticLockingFailureException, la base de org.springframework.dao, no la de JPA ni la de Mongo',
        helper: REDISPATCH_CALL
      })
    );
    if (sub.triggerHasDomainGuard) {
      // Sin esto, la rama se escribe con un `return` seco y cada reentrega vuelve a cruzar
      // el dominio entero para lanzar y capturar la misma excepción. El mensaje SÍ quedó
      // atendido: lo atendió el otro camino.
      lines.push(
        `La rama de la carrera termina igualmente en IdempotencyGuard.record(...): el mensaje quedó atendido —por el otro camino— y sin registrarlo cada reentrega vuelve a atravesar el dominio para acabar en el mismo catch.`
      );
    }
  }
  // La capa dependencies puede etiquetar esta suscripción como compensación de una
  // dependencia: no cambia el código, pero sí por qué existe.
  if (sub.compensates) {
    const { dependency, description, undoes, moves } = sub.compensates;
    lines.push(
      `Compensa la dependencia de ${dependency}${undoes ? ` deshaciendo la activación '${undoes}'` : ''}${description ? `: ${description}` : '.'}`
    );
    if (moves.length > 0) {
      lines.push(
        `Ese trabajo movió el lifecycle de ${moves.join(', ')}: la operación que despacha este listener tiene que devolver ese estado, no solo avisar al proveedor.`
      );
    }
  }
  if (sub.deadLetter) {
    // La topología es de BUILD desde que `dead-letter-config.js` la genera para los tres
    // brokers. Antes esto decía «lo configura el agente», y con eso el campo del DSL
    // declaraba una garantía que solo existía en SNS/SQS y cuyo destino nadie podía
    // nombrar: ningún escenario podía afirmar sobre la cola.
    const destination = deadLetterDestination(model.stack?.broker, model, sub);
    lines.push(
      `Con onFailure.deadLetter: tras agotar los reintentos el broker mueve el mensaje a ${destination}. La topología la genera build — NO la declares tú.`
    );
  }
  // Los rechazos de negocio que dan el mensaje por atendido (DSL 2.20): nota neutral, la misma en los dos generadores.
  const acknowledged = acknowledgeNote(sub);
  if (acknowledged) lines.push(acknowledged);
  if (sub.trigger) {
    // El cobro de la capa payments por evento: no hay cliente delante, así que el token del
    // componente de la pasarela no existe — no es un hueco que el agente tenga que rellenar.
    const paymentToken = model.payments?.charge?.operation === sub.trigger ? model.payments.charge.source.token : null;
    const argument = (a) =>
      a.from === 'envelope'
        ? `envelope.metadata().${a.source}()`
        : a.from === 'identity'
          ? 'la identidad resuelta'
          : a.source
            ? `payload.${a.source}()`
            : a.component === paymentToken
              ? 'null (por evento no hay cliente delante: solo se cobra un medio guardado)'
              : 'TODO (agente)';
    // La puerta, si el mensaje la lleva (keel-core/gen/entry-gates.js): por aquí es SUBSCRIPTION.
    const gate = entryGateValue(model, sub.trigger, 'SUBSCRIPTION');
    const args = [...sub.triggerArguments.map((a) => `${a.component} = ${argument(a)}`), ...(gate ? [`entryGate = ${gate}`] : [])].join(', ');
    // La misma regla que el controller y el scheduler: lo que llama a la pasarela, o encarga una activación HTTP que
    // deja esperando, va sin transacción abarcadora (commitsBeforeOutbound).
    const via = callsPaymentGateway(model, sub.trigger)
      ? 'UseCaseMediator.dispatchWithoutTransaction(...) —llama a la pasarela: registra y confirma antes de llamarla—'
      : commitsBeforeOutbound(model, sub.trigger)
        ? 'UseCaseMediator.dispatchWithoutTransaction(...) —encarga trabajo que deja esperando: registra la espera y confirma antes de llamar—'
        : 'UseCaseMediator';
    lines.push(
      `Lo consume ${consumerOf(model, sub)} despachando ${sub.triggerMessageClass ?? sub.trigger}${args ? `(${args})` : ''} vía ${via}.`
    );
  } else {
    lines.push(`Lo consume ${consumerOf(model, sub)}.`);
  }
  return lines.map((line) => ` * ${line}\n`).join('');
}

// Contra QUÉ se resuelve el valor leído (DSL 2.17). Sin `resolvedBy` es 1:1 contra la clave natural
// del recurso; con él, el valor es UNA de varias credenciales y se resuelve con el finder que build
// ya generó en el puerto. Sin nombrarlo aquí, el camino de menor resistencia era buscar por la clave
// natural, y un emisor registrado con otra credencial acababa en la cola de descartes (hallazgo 1 de
// R9).
function resolutionNote(identity, check = null) {
  const publishers = publisherResolutionNote(identity, check);
  if (publishers) return publishers;
  if (!identity.resolvedBy) {
    return ' Se resuelve 1:1: el valor leído ES la clave natural del recurso que identifica.';
  }
  const [entity, field] = String(identity.resolvedBy).split('.');
  return ` El valor es UNA de las credenciales de ${entity} (resolvedBy: ${identity.resolvedBy}), no su clave natural: se resuelve con ${entity}Repository.${credentialFinderName(field)}(...), que build ya generó — el mismo finder que usa CallerIdentity en la puerta HTTP. Al comando se le pasa la CLAVE NATURAL del ${entity} encontrado, no la credencial: es lo que el campo significa en el diseño y lo que la puerta HTTP le pasa, así que a la operación le llega lo mismo entre por donde entre. Si no encuentra ningún ${entity}, el emisor no está registrado: es el caso de onUnresolved, no un error que reintentar.`;
}

