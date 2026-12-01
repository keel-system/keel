// La clase JUnit que ejecuta payment-check (scripts/payment-check.js) dentro de un proyecto generado.
// No forma parte del proyecto: la escribe el script, y por eso vive en src/lib y no en src/scaffold.
//
// Habla con el adaptador y el verificador GENERADOS a través de una pasarela falsa servida por el
// HttpServer del JDK, con las formas de payment-probes.js. Cada caso nombra la defensa que mide.

import fs from 'node:fs';
import path from 'node:path';
import { inDoubtCasesFor } from '@keel-system/keel-core/gen/payment-gateways';
import { DEFAULT_SAVED_CARD, GATEWAY_CURRENCY_CASES, GATEWAY_FAILS_CASES, gatewayFailsBody, gatewayMinorUnits, incompleteSavedCardResponses, paymentProbesFor, saveAuthenticationRejection, savedCardResponse } from '@keel-system/keel-core/gen/payment-probes';
import {
  CURRENCY_CASES,
  CURRENCY_MINOR_UNITS,
  JDK_MISSING_CURRENCIES,
  REFUND_OUTCOME_CASES,
  REFUND_RESPONSE_CASES,
  REFUND_TRANSLATIONS,
  refundIdempotencyKey,
  tracksRefundInFlight
} from '@keel-system/keel-core/gen/payment-gateways';
import { PAYMENT_TEST_SECRETS } from '../scaffold/config.js';
import { isRawJsonField } from '../scaffold/jackson.js';
import { OUTBOUND_POLICY_CLASS } from '../scaffold/outbound-address.js';

const q = (value) => JSON.stringify(value);

function stripeObject(probes, reference, status, extra = {}) {
  const id = `${probes.idPrefix}${reference.replace(/[^A-Za-z0-9]/g, '')}`;
  return JSON.stringify({
    id,
    object: 'payment_intent',
    currency: 'brl',
    status: probes.statuses[status],
    metadata: { keel_reference: reference },
    client_secret: `${id}_secret`,
    ...extra
  });
}

function mercadopagoObject(probes, reference, status, detailOverride = null) {
  const id = `${probes.idPrefix}${reference.replace(/[^A-Za-z0-9]/g, '')}`;
  const [state, detail] = probes.statuses[status];
  const statusDetail = detailOverride ?? detail;
  return JSON.stringify({
    id,
    status: state,
    status_detail: statusDetail,
    external_reference: reference,
    currency: 'BRL',
    transactions: { payments: [{ id: `PAY${id}`, status_detail: statusDetail, payment_method: { type: 'credit_card' } }] }
  });
}

/** Las formas de la pasarela falsa para este caso: rutas, cuerpos y cómo se ve el importe en el cable. */
function gatewayShapes(gateway) {
  const probes = paymentProbesFor(gateway);
  if (gateway === 'stripe') {
    return {
      probes,
      adapter: 'StripePaymentGateway',
      verifier: 'StripeNoticeVerifier',
      verifierArgs: 'properties(), JsonMapper.builder().configureForJackson2().build(), clock',
      authorized: stripeObject(probes, 'ch-1', 'AUTHORIZED'),
      captured: stripeObject(probes, 'ch-9', 'CAPTURED'),
      declineStatus: 402,
      decline: JSON.stringify({
        error: {
          type: 'card_error',
          code: 'card_declined',
          decline_code: probes.declines.insufficientFunds,
          payment_intent: JSON.parse(stripeObject(probes, 'ch-2', 'FAILED'))
        }
      }),
      // «Cualquier aviso pasa»: la decisión final del verificador deja de mirar la firma.
      signatureSabotage: { from: 'boolean valid = signatures.stream()', to: 'boolean valid = true || signatures.stream()' },
      expiredCapture: JSON.stringify({ error: { type: 'invalid_request_error', code: 'charge_expired_for_capture' } }),
      canceled: stripeObject(probes, 'ch-7', 'CANCELED'),
      // Stripe dice qué pasó en la respuesta: no hace falta otra petición.
      expiredCaptureRequests: 1,
      // Deja de reconocer la captura caducada: consulta el estado (una petición de más).
      expiredSabotage: { from: 'contains("charge_expired_for_capture")', to: 'contains("__sabotaje__")' },
      // Vuelve el defecto de la corrida: una lectura previa a la pasarela fuera del try.
      prefetchSabotage: {
        from: 'Long.toString(MoneyAmounts.toMinorUnits(amount, currency))',
        to: 'Long.toString(MoneyAmounts.toMinorUnits(amount, http.get().uri("/v1/payment_intents/" + gatewayPaymentId).retrieve().body(String.class) == null ? currency : currency))'
      },
      amountOnWire: 'amount=2590',
      referenceOnWire: 'ch-1',
      searchMarker: 'ch-9',
      notice: `
        String body = "{\\"id\\": \\"evt_1\\", \\"data\\": {\\"object\\": {\\"id\\": \\"pi_ch1\\", \\"object\\": \\"payment_intent\\"}}}";
        long t = timestamp;
        String signature = hmac(secret, t + "." + body);
        HttpHeaders headers = new HttpHeaders();
        headers.set("${probes.notice.signatureHeader}", "t=" + t + ",v1=" + extraSignature + signature);
        return new Notice(body.getBytes(StandardCharsets.UTF_8), headers, Map.of(), "pi_ch1");`
    };
  }
  return {
    probes,
    adapter: 'MercadopagoPaymentGateway',
    verifier: 'MercadopagoNoticeVerifier',
    verifierArgs: 'properties(), clock',
    authorized: mercadopagoObject(probes, 'ch-1', 'AUTHORIZED'),
    captured: mercadopagoObject(probes, 'ch-9', 'CAPTURED'),
    declineStatus: 200,
    decline: mercadopagoObject(probes, 'ch-2', 'FAILED', probes.declines.insufficientFunds),
    signatureSabotage: {
      from: 'if (!MessageDigest.isEqual(expected, signature.getBytes(StandardCharsets.UTF_8))) {',
      to: 'if (false && !MessageDigest.isEqual(expected, signature.getBytes(StandardCharsets.UTF_8))) {'
    },
    expiredCapture: JSON.stringify({ errors: [{ code: 'order_expired' }] }),
    canceled: mercadopagoObject(probes, 'ch-7', 'CANCELED'),
    // MercadoPago no documenta el código: el adaptador consulta la order.
    expiredCaptureRequests: 2,
    // Una captura rechazada deja de ser una respuesta: queda en duda en vez de anulada.
    expiredSabotage: {
      from: '            return status(reference, gatewayPaymentId);\n        } catch (RestClientException noAnswer) {\n            throw unavailable(action, noAnswer);',
      to: '            throw unavailable(action, error);\n        } catch (RestClientException noAnswer) {\n            throw unavailable(action, noAnswer);'
    },
    // Vuelve el defecto de la corrida: la lectura de la order fuera del tratamiento de «sin respuesta».
    prefetchSabotage: { from: '} catch (RestClientException noAnswer) {\n            throw unavailable("refund"', to: '} catch (IllegalStateException noAnswer) {\n            throw unavailable("refund"' },
    amountOnWire: '"total_amount":"25.90"',
    referenceOnWire: '"external_reference":"ch-1"',
    searchMarker: 'ch-9',
    notice: `
        String requestId = "req-1";
        long ts = timestamp;
        String manifest = "id:ordch1;request-id:" + requestId + ";ts:" + ts + ";";
        HttpHeaders headers = new HttpHeaders();
        headers.set("${probes.notice.signatureHeader}", "ts=" + ts + ",v1=" + extraSignature + hmac(secret, manifest));
        headers.set("x-request-id", requestId);
        String body = "{\\"type\\": \\"order\\", \\"data\\": {\\"id\\": \\"ORDch1\\"}}";
        return new Notice(body.getBytes(StandardCharsets.UTF_8), headers, Map.of("data.id", "ORDch1"), "ORDch1");`
  };
}

/** Los sabotajes con los que se falsa la red: cada uno rompe UNA defensa conservando la forma. */
const SABOTAGES = {
  // G4: todo 4xx vuelve a ser la respuesta de la pasarela (caen los ID-* en duda).
  'in-doubt': {
    file: (s) => `${s.adapter}.java`,
    from: 'int status = error.getStatusCode().value();\n        if (status >= 500) {',
    to: 'int status = error.getStatusCode().value();\n        if (status < 500) {\n            return false;\n        }\n        if (status >= 500) {'
  },
  // G3: consult vuelve a dar por fallido (notReceived) un cobro que la pasarela conoció (cae NF-2).
  'notfound-any-state': {
    file: () => 'PaymentReconciliation.java',
    from: 'if (gatewayPaymentId == null || gatewayPaymentId.isEmpty()) {',
    to: 'if (true) {'
  },
  // G5: la tabla del dominio vuelve a preguntarle al JDK (caen CU-7, UYW, y CU-8, ESP retirada).
  'currencies-jdk': {
    file: () => 'Currencies.java',
    from: 'Integer digits = currency == null ? null : MINOR_UNITS.get(currency);',
    to: 'Integer digits;\n        try {\n            digits = java.util.Currency.getInstance(currency).getDefaultFractionDigits();\n        } catch (RuntimeException unknown) {\n            digits = null;\n        }'
  },
  // La comparación de la firma deja de mirar: cualquier aviso pasa.
  signature: { file: (s) => `${s.verifier}.java`, from: (s) => s.signatureSabotage.from, to: (s) => s.signatureSabotage.to },
  // La clave de idempotencia sale de un aleatorio: un reintento cobra dos veces.
  idempotency: {
    file: (s) => `${s.adapter}.java`,
    from: 'return reference + ":" + action;',
    to: 'return java.util.UUID.randomUUID().toString();'
  },
  // La devolución vuelve a la clave del cobro: dos devoluciones parciales comparten clave (corrida payment-go).
  'refund-key': {
    file: (s) => `${s.adapter}.java`,
    from: 'idempotencyKey(reference, "refund:" + refundReference)',
    to: 'idempotencyKey(reference, "refund")'
  },
  // La ventana del aviso deja de aplicarse: un aviso repetido días después pasa.
  tolerance: { file: (s) => `${s.verifier}.java`, from: '> properties.noticeToleranceSeconds()', to: '> Long.MAX_VALUE' },
  // La autorización caducada deja de leerse como un cobro anulado.
  expired: { file: (s) => `${s.adapter}.java`, from: (s) => s.expiredSabotage.from, to: (s) => s.expiredSabotage.to },
  // Una lectura previa a la devolución escapa del tratamiento de «sin respuesta».
  prefetch: { file: (s) => `${s.adapter}.java`, from: (s) => s.prefetchSabotage.from, to: (s) => s.prefetchSabotage.to },
  // La pasarela de prueba vuelve a cortar ANTES de responder: el JDK repite el GET y la consulta llega dos veces (G2).
  'transport-retry': { test: true },
  // El cliente de la pasarela se construye sin el filtro anti-SSRF: sale a cualquier dirección.
  filter: {
    file: () => `${OUTBOUND_POLICY_CLASS}.java`,
    from: '\n                        .withInetAddressFilter(allowed));',
    to: ');'
  },
  // El resumen de la tarjeta guardada deja de leerse: el medio se guarda sin él (DSL 2.33, G9).
  'saved-card': {
    file: (s) => `${s.adapter}.java`,
    from: 'private static SavedCard savedCardOf(JsonNode saved) {\n        return ',
    to: 'private static SavedCard savedCardOf(JsonNode saved) {\n        if (true) return null;\n        return '
  },
  // La acción del cliente vuelve a salir como cadena con el JSON escapado dentro.
  'raw-json': { file: (s) => `${s.rawJson.eventClass}.java`, from: '@JsonRawValue ', to: '' },
  // La devolución en vuelo (corrida payment-spring). Stripe: deja de buscarla por su referencia y toma la primera que
  // liste la pasarela (cae RF-1 a RF-4).
  'rf-not-mine': {
    gateway: 'stripe',
    file: (s) => `${s.adapter}.java`,
    from: 'if (!refundReference.equals(refund.path("metadata").path(REFUND_REFERENCE_KEY).asString(null))) {',
    to: 'if (false && !refundReference.equals(refund.path("metadata").path(REFUND_REFERENCE_KEY).asString(null))) {'
  },
  // MercadoPago: vuelve al acumulado, sin restar lo ya registrado (caen RF-5 y RF-6).
  'rf-cumulative': {
    gateway: 'mercadopago',
    file: (s) => `${s.adapter}.java`,
    from: 'processed.subtract(alreadyRefunded == null ? BigDecimal.ZERO : alreadyRefunded)',
    to: 'processed'
  },
  // MercadoPago: la respuesta síncrona cuenta también las devoluciones que ya tenía la order (caen RF-8 y RF-9).
  'rf-known': {
    gateway: 'mercadopago',
    file: (s) => `${s.adapter}.java`,
    from: 'if (known.contains(refund.path("id").asString(""))) {',
    to: 'if (false && known.contains(refund.path("id").asString(""))) {'
  }
};

export function paymentCheckTest(model, gateway) {
  const shapes = gatewayShapes(gateway);
  shapes.rawJson = rawJsonEvent(model);
  const { probes } = shapes;
  const base = model.service.basePackage;
  const failure = model.payments.record.failureReasonType;
  const calls = probes.calls;
  const content = `package ${base};

import ${base}.domain.enums.${failure};
import ${base}.domain.payment.ChargeRequest;
import ${base}.domain.payment.Currencies;
import ${base}.domain.payment.GatewayOutcome;
import ${base}.domain.payment.GatewayStatus;
import ${base}.domain.payment.PaymentGatewayUnavailableException;
import ${base}.domain.payment.PaymentSource;
${model.payments.savePaymentMethod ? `import ${base}.domain.payment.PaymentMethodAuthenticationRequiredException;
import ${base}.domain.payment.PaymentMethodRejectedException;
import ${base}.domain.payment.SavedPaymentMethod;
` : ''}import ${base}.application.port.out.PaymentGateway;
import ${base}.application.payment.PaymentOutcomeApplier;
import ${base}.application.payment.PaymentReconciliation;
import ${base}.infrastructure.messaging.events.${shapes.rawJson.eventClass};
import ${base}.infrastructure.http.${OUTBOUND_POLICY_CLASS};
import ${base}.infrastructure.payment.InvalidPaymentNoticeException;
import ${base}.infrastructure.payment.MoneyAmounts;
import ${base}.infrastructure.payment.PaymentGatewayHttpConfig;
import ${base}.infrastructure.payment.PaymentGatewayProperties;
import ${base}.infrastructure.payment.${gateway}.${shapes.adapter};
import ${base}.infrastructure.payment.${gateway}.${shapes.verifier};
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.http.client.FilteredHostException;
import org.springframework.http.HttpHeaders;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

/** payment-check (${gateway}): el adaptador y el verificador generados, ejecutados. */
class PaymentCheckTest {

    private static final String SECRET = ${q(PAYMENT_TEST_SECRETS.webhookSecret)};
    private static final Instant NOW = Instant.parse("2026-10-02T12:00:00Z");

    record Recorded(String method, String path, String query, String idempotencyKey, String body) {}

    // truncated: la cabecera sale con un Content-Length que el cuerpo no cumple, y se cierra (la respuesta se corta a
    // mitad, el MALFORMED_RESPONSE_CHUNK con el que el arnés imita a la pasarela que no contesta).
    record Route(String method, String pathRegex, int status, String body, boolean drop, boolean truncated) {
        Route(String method, String pathRegex, int status, String body, boolean drop) {
            this(method, pathRegex, status, body, drop, false);
        }
    }

    record Notice(byte[] body, HttpHeaders headers, Map<String, String> query, String id) {}

    private static HttpServer server;
    private static final List<Route> ROUTES = new CopyOnWriteArrayList<>();
    private static final List<Recorded> RECORDED = new CopyOnWriteArrayList<>();

    @BeforeAll
    static void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            String path = exchange.getRequestURI().getPath();
            RECORDED.add(new Recorded(exchange.getRequestMethod(), path, exchange.getRequestURI().getRawQuery(),
                    exchange.getRequestHeaders().getFirst(${q(model.payments.gateway.idempotencyHeader)}), body));
            Route route = ROUTES.stream()
                    .filter(candidate -> candidate.method().equals(exchange.getRequestMethod()) && path.matches(candidate.pathRegex()))
                    .reduce((first, second) -> second)
                    .orElse(new Route("", "", 404, "{}", false));
            if (route.drop()) {
                exchange.close(); // sin respuesta: la conexión se corta
                return;
            }
            if (route.truncated()) {
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, 1000);
                exchange.getResponseBody().write("{\\"basura".getBytes(StandardCharsets.UTF_8));
                exchange.getResponseBody().flush();
                exchange.close();
                return;
            }
            byte[] out = route.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(route.status(), out.length);
            exchange.getResponseBody().write(out);
            exchange.close();
        });
        server.start();
    }

    @AfterAll
    static void stop() {
        server.stop(0);
    }

    @BeforeEach
    void reset() {
        ROUTES.clear();
        RECORDED.clear();
    }

    private static void route(String method, String pathRegex, int status, String body) {
        ROUTES.add(new Route(method, pathRegex, status, body, false));
    }

    private static PaymentGatewayProperties properties() {
        return new PaymentGatewayProperties("http://127.0.0.1:" + server.getAddress().getPort(), "test-key", SECRET,
                Duration.ofSeconds(2), Duration.ofSeconds(2), 300);
    }

    private static PaymentGateway gateway() {
        return gateway(properties(), new ${OUTBOUND_POLICY_CLASS}(List.of()));
    }

    private static PaymentGateway gateway(PaymentGatewayProperties properties, ${OUTBOUND_POLICY_CLASS} policy) {
        return new ${shapes.adapter}(new PaymentGatewayHttpConfig().paymentGatewayRestClient(properties, policy), properties,
                JsonMapper.builder().configureForJackson2().build());
    }

    private static ChargeRequest charge(String reference, String amount) {
        return new ChargeRequest(reference, new BigDecimal(amount), "BRL", PaymentSource.token("tok_test"));
    }

    @Test
    void laClaveDeIdempotenciaSaleDeLaReferenciaYElImporteVaEnLaUnidadDeLaPasarela() {
        route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, 200, ${q(shapes.authorized)});
        GatewayOutcome outcome = gateway().authorize(charge("ch-1", "25.90"));
        assertEquals(GatewayStatus.AUTHORIZED, outcome.status());
        assertEquals("ch-1", outcome.reference());
        assertEquals(1, RECORDED.size());
        assertEquals("ch-1:authorize", RECORDED.get(0).idempotencyKey());
        assertTrue(RECORDED.get(0).body().contains(${q(shapes.amountOnWire)}), RECORDED.get(0).body());
        assertTrue(RECORDED.get(0).body().contains(${q(shapes.referenceOnWire)}), RECORDED.get(0).body());
    }

    @Test
    void reintentarConLaMismaReferenciaRepiteLaClave() {
        route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, 200, ${q(shapes.authorized)});
        gateway().authorize(charge("ch-1", "25.90"));
        gateway().authorize(charge("ch-1", "25.90"));
        assertEquals(RECORDED.get(0).idempotencyKey(), RECORDED.get(1).idempotencyKey());
    }

    @Test
    void unRechazoCaeEnElVocabularioNeutro() {
        route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, ${shapes.declineStatus}, ${q(shapes.decline)});
        GatewayOutcome outcome = gateway().authorize(charge("ch-2", "10.00"));
        assertEquals(GatewayStatus.FAILED, outcome.status());
        assertEquals(${failure}.INSUFFICIENT_FUNDS, outcome.failureReason());
    }

    @Test
    void unErrorDeLaPasarelaDejaLaAccionEnDudaYNoSeReintenta() {
        route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, 503, "{}");
        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway().authorize(charge("ch-3", "10.00")));
        assertEquals(1, RECORDED.size(), "un 5xx no se reintenta: puede haber cobrado");
    }

    @Test
    void unCorteDeConexionDejaLaAccionEnDuda() {
        ROUTES.add(new Route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, 0, "", true));
        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway().authorize(charge("ch-4", "10.00")));
    }

    // El filtro anti-SSRF (OutboundAddressPolicy). Un host filtrado NO es un fallo de la pasarela:
    // no salió nada, así que no puede quedar en duda (PaymentGatewayUnavailableException); llega
    // FilteredHostException, cruda, y se propaga como error de configuración.
    @Test
    void elEndpointDeMetadatosDeLaNubeSeRechazaSinQuedarEnDuda() {
        PaymentGatewayProperties metadata = new PaymentGatewayProperties("http://169.254.169.254", "test-key", SECRET,
                Duration.ofSeconds(2), Duration.ofSeconds(2), 300);
        assertThrows(FilteredHostException.class,
                () -> gateway(metadata, new ${OUTBOUND_POLICY_CLASS}(List.of())).authorize(charge("ch-8", "10.00")));
    }

    @Test
    void unaDireccionDenegadaPorConfiguracionSeRechazaSinAbrirConexion() {
        ${OUTBOUND_POLICY_CLASS} denyLoopback = new ${OUTBOUND_POLICY_CLASS}(List.of(" 127.0.0.0/8 ", ""));
        route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, 200, ${q(shapes.authorized)});
        assertThrows(FilteredHostException.class, () -> gateway(properties(), denyLoopback).authorize(charge("ch-8", "10.00")));
        assertEquals(0, RECORDED.size(), "la petición no puede llegar a la pasarela");
    }

    // G2 de la corrida payment-spring: el HttpClient del JDK reintenta un GET cuando la conexión del pool aparece
    // cerrada ANTES de recibir nada, y con un corte así la pasarela contaba dos consultas donde el barrido hizo una
    // (FL-REC-005 las cuenta). Por eso gatewayDoesNotAnswer corta la respuesta A MITAD: esto mide que entonces llega
    // una sola, sobre una conexión reutilizada, y que la consulta queda en duda.
    @Test
    void unaConsultaQueSeCortaAMitadLlegaUnaSolaVezYQuedaEnDuda() {
        PaymentGateway gateway = gateway();
        route(${q(calls.STATUS.method)}, ${q(calls.STATUS.path)}, 200, ${q(shapes.captured)});
        gateway.status("ch-9", "${probes.idPrefix}ch9");
        ROUTES.clear();
        RECORDED.clear();
        ROUTES.add(new Route(${q(calls.STATUS.method)}, ${q(calls.STATUS.path)}, 200, "", false, true));
        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway.status("ch-9", "${probes.idPrefix}ch9"));
        assertEquals(1, RECORDED.size(), "la consulta cortada llegó " + RECORDED.size() + " veces");
    }

    @Test
    void sinIdSeBuscaPorLaReferencia() {
        route(${q(calls.SEARCH.method)}, ${q(calls.SEARCH.path)}, 200, ${q(`{"data": [${shapes.captured}]}`)});
        GatewayOutcome outcome = gateway().status("ch-9", null);
        assertEquals(GatewayStatus.CAPTURED, outcome.status());
        assertTrue(RECORDED.get(0).query() != null && RECORDED.get(0).query().contains(${q(shapes.searchMarker)}),
                "la búsqueda tiene que llevar la referencia: " + RECORDED.get(0).query());
    }

    @Test
    void loQueLaPasarelaNoConoceEsNotFound() {
        route(${q(calls.SEARCH.method)}, ${q(calls.SEARCH.path)}, 200, "{\\"data\\": []}");
        assertEquals(GatewayStatus.NOT_FOUND, gateway().status("ch-404", null).status());
    }

    @Test
    void unImporteConMasDecimalesQueLaMonedaNoSeRedondea() {
        assertThrows(IllegalArgumentException.class, () -> gateway().authorize(charge("ch-5", "10.555")));
        assertEquals(0, RECORDED.size(), "no se llama a la pasarela con un importe que no se puede representar");
    }

    // La tabla de monedas (G5) es la de keel-core: las vigentes de ISO 4217, la misma en los cuatro generadores. El JDK
    // tiene que decir lo mismo de cada una salvo las que no conoce (JDK_MISSING_CURRENCIES), y lo que el JDK conoce con
    // unidad menor y no está en la tabla tiene que ser una moneda retirada: aquí se ve cuando ISO o el JDK cambian.
    @Test
    void lasUnidadesMenoresDelJdkSonLasDeKeelCore() {
        String table = "${Object.entries(CURRENCY_MINOR_UNITS).map(([code, digits]) => `${code}=${digits}`).join(' ')}";
        java.util.Set<String> jdkMissing = java.util.Set.of(${JDK_MISSING_CURRENCIES.map(q).join(', ')});
        java.util.Set<String> listed = new java.util.HashSet<>();
        for (String entry : table.split(" ")) {
            String[] pair = entry.split("=");
            listed.add(pair[0]);
            assertEquals(Integer.parseInt(pair[1]), Currencies.minorUnits(pair[0]), pair[0]);
            assertEquals(Integer.parseInt(pair[1]), MoneyAmounts.fromMinorUnits(1, pair[0]).scale(), pair[0]);
            if (jdkMissing.contains(pair[0])) {
                continue;
            }
            assertEquals(Integer.parseInt(pair[1]), java.util.Currency.getInstance(pair[0]).getDefaultFractionDigits(), "JDK: " + pair[0]);
        }
        for (java.util.Currency currency : java.util.Currency.getAvailableCurrencies()) {
            if (currency.getDefaultFractionDigits() >= 0 && !listed.contains(currency.getCurrencyCode())) {
                assertEquals(-1, Currencies.minorUnits(currency.getCurrencyCode()), "retirada: " + currency.getCurrencyCode());
            }
        }
    }

    // G5: la referencia ejecutable de keel-core (currencyDigits, amountFitsCurrency) sobre el Currencies emitido.
    @Test
    void lasMonedasDelDominioCumplenLosCasosDeKeelCore() {
${CURRENCY_CASES.map((entry) => `        assertEquals(${entry.digits ?? -1}, Currencies.minorUnits(${q(entry.currency)}), ${q(`${entry.id}: ${entry.why}`)});
        assertEquals(${entry.fits}, Currencies.fitsScale(new BigDecimal(${q(entry.amount)}), ${q(entry.currency)}), ${q(`${entry.id}: ${entry.why}`)});`).join('\n')}
    }

${model.payments.refund?.amount ? `    @Test
    void unaDevolucionParcialSinRespuestaQuedaEnDudaAunqueFalleUnaLecturaPrevia() {
        // Corrida payment-checkout: una consulta previa (la moneda en Stripe, la order en
        // MercadoPago) fuera del tratamiento de «sin respuesta» salía como un 500.
        ROUTES.add(new Route("GET", ".*", 0, "", true));
        ROUTES.add(new Route("POST", ".*", 0, "", true));
        assertThrows(PaymentGatewayUnavailableException.class,
                () -> gateway().refund("ch-6", ${model.payments.refund.reference ? '"rf-6", ' : ''}"pay6", new BigDecimal("5.00"), "BRL"));
    }

` : ''}${model.payments.refund?.reference ? `    @Test
    void dosDevolucionesDelMismoCobroLlevanCadaUnaSuClave() {
        // Corrida payment-go: con la clave del cobro, la segunda devolución parcial reutilizaba la de la primera y la
        // pasarela la rechazaba (otro importe) o devolvía la respuesta de la primera sin devolver nada (el mismo).
        // La lectura previa de la order (MercadoPago) contesta; solo cuentan las peticiones de devolución.
        ROUTES.add(new Route("GET", ".*", 200, "{}", false));
        ROUTES.add(new Route("POST", ".*", 503, "{}", false));
        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway().refund("ch-7", "rf-1", "pay7", null, "BRL"));
        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway().refund("ch-7", "rf-2", "pay7", null, "BRL"));
        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway().refund("ch-7", "rf-1", "pay7", null, "BRL"));
        List<Recorded> refunds = RECORDED.stream().filter(recorded -> recorded.method().equals("POST")).toList();
        assertEquals(${q(refundIdempotencyKey('ch-7', 'rf-1'))}, refunds.get(0).idempotencyKey());
        assertEquals(${q(refundIdempotencyKey('ch-7', 'rf-2'))}, refunds.get(1).idempotencyKey());
        assertEquals(refunds.get(0).idempotencyKey(), refunds.get(2).idempotencyKey());
    }

` : ''}${refundTests(model, gateway, calls)}${model.payments.capture ? `    @Test
    void capturarUnaAutorizacionCaducadaEsUnCobroAnulado() {
        route(${q(calls.CAPTURE.method)}, ${q(calls.CAPTURE.path)}, 400, ${q(shapes.expiredCapture)});
        route(${q(calls.STATUS.method)}, ${q(calls.STATUS.path)}, 200, ${q(shapes.canceled)});
        assertEquals(GatewayStatus.CANCELED, gateway().capture("ch-7", "pay7"${model.payments.capture.amount ? ', null, "BRL"' : ''}).status());
        assertEquals(${shapes.expiredCaptureRequests}, RECORDED.size());
    }

` : ''}    // ─── El aviso ────────────────────────────────────────────────────────────

    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private static ${shapes.verifier} verifier() {
        try {
            var constructor = ${shapes.verifier}.class.getDeclaredConstructor(PaymentGatewayProperties.class${gateway === 'stripe' ? ', ObjectMapper.class' : ''}, Clock.class);
            constructor.setAccessible(true);
            Clock clock = CLOCK;
            return constructor.newInstance(${shapes.verifierArgs});
        } catch (ReflectiveOperationException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static Notice notice(String secret, long timestamp, String extraSignature) {${shapes.notice}
    }

    private static String hmac(String secret, String payload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.GeneralSecurityException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

${inDoubtTests(gateway, calls)}${gatewayFailsTests(model, gateway, calls)}${gatewayCurrencyTests(model, gateway, calls)}${notFoundTests(calls, probes, failure)}${savedMethodTests(model, gateway, calls)}${rawJsonTest(shapes.rawJson)}    @Test
    void unAvisoFirmadoPorLaPasarelaVerificaYDiceDeQueCobroHabla() {
        Notice notice = notice(SECRET, NOW.getEpochSecond(), "");
        assertEquals(notice.id(), verifier().verify(notice.body(), notice.headers(), notice.query()).orElseThrow());
    }

    @Test
    void unAvisoConOtraFirmaSeRechaza() {
        Notice forged = notice(SECRET + "-falso", NOW.getEpochSecond(), "");
        assertThrows(InvalidPaymentNoticeException.class, () -> verifier().verify(forged.body(), forged.headers(), forged.query()));
    }

    @Test
    void unAvisoFueraDeLaVentanaSeRechazaAunqueLaFirmaSeaBuena() {
        Notice stale = notice(SECRET, NOW.getEpochSecond() - 3600, "");
        assertThrows(InvalidPaymentNoticeException.class, () -> verifier().verify(stale.body(), stale.headers(), stale.query()));
    }
}
`;
  const relativePath = `src/test/java/${base.replaceAll('.', '/')}/PaymentCheckTest.java`;
  const saboteur = (projectDir, kind) => {
    const sabotage = SABOTAGES[kind];
    if (!sabotage) throw new Error(`sabotaje desconocido: ${kind} (${Object.keys(SABOTAGES).join(', ')})`);
    if (sabotage.gateway && sabotage.gateway !== gateway) throw new Error(`el sabotaje '${kind}' es de ${sabotage.gateway}, no de ${gateway}`);
    if (sabotage.test) {
      // Sabotea la pasarela de prueba, no el Java generado: es lo que mide que el corte a mitad es portante.
      const target = path.join(projectDir, relativePath);
      const text = fs.readFileSync(target, 'utf8');
      const truncated = 'false, true));';
      if (!text.includes(truncated)) throw new Error(`el sabotaje '${kind}' ya no se aplica a PaymentCheckTest`);
      fs.writeFileSync(target, text.replace(truncated, 'true, false));'));
      return;
    }
    const target = findFile(path.join(projectDir, 'src', 'main', 'java'), sabotage.file(shapes));
    const text = fs.readFileSync(target, 'utf8');
    const from = typeof sabotage.from === 'function' ? sabotage.from(shapes) : sabotage.from;
    const to = typeof sabotage.to === 'function' ? sabotage.to(shapes) : sabotage.to;
    if (!text.includes(from)) throw new Error(`el sabotaje '${kind}' ya no se aplica a ${path.basename(target)}`);
    fs.writeFileSync(target, text.replace(from, to));
  };
  return { relativePath, content, saboteur };
}

export const PAYMENT_CHECK_SABOTAGES = Object.keys(SABOTAGES);

/** Los sabotajes que solo existen con una pasarela (la devolución en vuelo se localiza distinto en cada una). */
export const PAYMENT_CHECK_SABOTAGE_GATEWAY = Object.fromEntries(
  Object.entries(SABOTAGES).filter(([, sabotage]) => sabotage.gateway).map(([kind, sabotage]) => [kind, sabotage.gateway])
);

// El evento publicado que lleva la acción del cliente (u otro campo `json`): con él se mide que el
// documento sale EMBEBIDO del servicio y se lee como objeto, que es lo que javac no puede ver —
// las anotaciones compilan igual sobre un componente que Jackson ignorase.
function rawJsonEvent(model) {
  for (const event of model.events ?? []) {
    const field = event.fields.find(isRawJsonField);
    if (field) return { eventClass: event.integrationClass, field: field.name };
  }
  throw new Error('payment-check: el diseño no publica ningún evento con un campo json que medir');
}

function rawJsonTest({ eventClass, field }) {
  return `    @Test
    void unCampoJsonSaleEmbebidoYSeLeeComoObjeto() throws Exception {
        ObjectMapper mapper = JsonMapper.builder().configureForJackson2().findAndAddModules().build();
        String action = "{\\"type\\":\\"redirect\\",\\"url\\":\\"https://example.test/3ds\\"}";
        ${eventClass} event = mapper.readValue("{\\"${field}\\": " + action + "}", ${eventClass}.class);
        assertEquals(action, event.${field}(), "el objeto del cable se guarda como su texto");
        String wire = mapper.writeValueAsString(event);
        assertTrue(wire.contains("\\"${field}\\":" + action), "sale escapado en vez de embebido: " + wire);
    }

`;
}

/**
 * La devolución en vuelo (corrida payment-spring): los casos RF-* de keel-core contra el adaptador generado. Las
 * devoluciones del caso se sirven con la forma de la pasarela; los importes del caso van en unidades menores y la
 * moneda de prueba (BRL) tiene dos decimales.
 */
function refundTests(model, gateway, calls) {
  if (!tracksRefundInFlight(model.payments)) return '';
  const t = REFUND_TRANSLATIONS[gateway];
  const major = (minor) => (minor / 100).toFixed(2);
  const id = gateway === 'stripe' ? 'pi_chr' : 'ORDchr';
  const listOf = (refunds) =>
    gateway === 'stripe'
      ? JSON.stringify({
          object: 'list',
          has_more: false,
          data: refunds.map((r, i) => ({ id: `re_${i}`, object: 'refund', status: r.status, amount: r.amount, currency: 'brl', metadata: r.reference ? { [t.referenceKey]: r.reference } : {} }))
        })
      : JSON.stringify({
          id,
          status: 'processed',
          status_detail: 'partially_refunded',
          external_reference: 'ch-r',
          transactions: { payments: [{ id: `PAY${id}` }], refunds: refunds.map((r, i) => ({ id: r.id ?? `REF-${i}`, status: r.status, amount: major(r.amount) })) }
        });
  const route = gateway === 'stripe' ? { method: 'GET', path: '/v1/refunds' } : { method: calls.STATUS.method, path: calls.STATUS.path };
  const assertion = (expected) =>
    expected.status === 'REFUNDED'
      ? `assertEquals(GatewayStatus.REFUNDED, outcome.status());
        assertEquals(0, new BigDecimal("${major(expected.amount)}").compareTo(outcome.refundedAmount()), "importe: " + outcome.refundedAmount());`
      : `assertEquals(GatewayStatus.${expected.status}, outcome.status());`;
  const outcomeTests = REFUND_OUTCOME_CASES.filter((c) => c.gateway === gateway).map(
    (c) => `    @Test
    void ${c.id.replace('-', '')}_${camel(c.what)}() {
        route(${q(route.method)}, ${q(route.path)}, 200, ${q(listOf(c.refunds))});
        GatewayOutcome outcome = gateway().refundStatus("ch-r", ${q(c.refundReference)}, "${id}", new BigDecimal("${major(c.alreadyRefunded)}"));
        ${assertion(c.expected)}
    }

`
  );
  const responseTests = REFUND_RESPONSE_CASES.filter((c) => c.gateway === gateway).map(
    (c) => `    @Test
    void ${c.id.replace('-', '')}_${camel(c.what)}() {
        route(${q(calls.STATUS.method)}, ${q(calls.STATUS.path)}, 200, ${q(listOf(c.refunds.filter((r) => c.knownIds.includes(r.id))))});
        route(${q(calls.REFUND.method)}, ${q(calls.REFUND.path)}, 200, ${q(listOf(c.refunds))});
        GatewayOutcome outcome = gateway().refund("ch-r", "rf-new", "${id}", new BigDecimal("2.00"), "BRL");
        ${assertion(c.expected)}
    }

`
  );
  return [...outcomeTests, ...responseTests].join('');
}

function camel(text) {
  const words = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join('');
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

/**
 * Guardar un medio (DSL 2.33, G9): el resumen de la tarjeta leído de la respuesta del doble, escrita con las rutas de
 * keel-core (`savedCardResponse`), y las dos negativas distinguidas. El 3DS al guardar solo existe donde la pasarela lo
 * pide (`saveAuthenticationRejection`).
 */
function savedMethodTests(model, gateway, calls) {
  if (!model.payments.savePaymentMethod) return '';
  const card = DEFAULT_SAVED_CARD;
  const authentication = saveAuthenticationRejection(gateway);
  return `    @Test
    void guardarDevuelveLaReferenciaYElResumenDeLaTarjeta() {
        route(${q(calls.SAVE_METHOD.method)}, ${q(calls.SAVE_METHOD.path)}, 200, "{\\"id\\": \\"cus_1\\"}");
        route(${q(calls.ATTACH_METHOD.method)}, ${q(calls.ATTACH_METHOD.path)}, 200, ${q(JSON.stringify(savedCardResponse(gateway)))});
        SavedPaymentMethod saved = gateway().savePaymentMethod("tok_save", "payer-1");
        assertTrue(saved.reference().startsWith("cus_1|"), saved.reference());
        assertEquals(${q(card.brand)}, saved.card().brand());
        assertEquals(${q(card.last4)}, saved.card().last4());
        assertEquals(${card.expMonth}, saved.card().expMonth());
        assertEquals(${card.expYear}, saved.card().expYear());
    }

    // Corrida payment-spring (2026-11-28, FL-MTH-004): la pasarela acepta el medio, pero su resumen no trae last4. El
    // adaptador lo devuelve sin él y sin lanzar: decidir si un medio así se guarda es del handler, no del adaptador.
    @Test
    void unResumenSinLast4SeDevuelveSinElYSinRechazo() {
        route(${q(calls.SAVE_METHOD.method)}, ${q(calls.SAVE_METHOD.path)}, 200, "{\\"id\\": \\"cus_1\\"}");
        route(${q(calls.ATTACH_METHOD.method)}, ${q(calls.ATTACH_METHOD.path)}, 200, ${q(JSON.stringify(incompleteSavedCardResponses(gateway).last4))});
        SavedPaymentMethod saved = gateway().savePaymentMethod("tok_save", "payer-1");
        assertEquals(${q(card.brand)}, saved.card().brand());
        assertNull(saved.card().last4());
        assertEquals(${card.expMonth}, saved.card().expMonth());
    }

    @Test
    void unMedioQueLaPasarelaNoAceptaEsUnRechazo() {
        route(${q(calls.SAVE_METHOD.method)}, ${q(calls.SAVE_METHOD.path)}, 200, "{\\"id\\": \\"cus_1\\"}");
        route(${q(calls.ATTACH_METHOD.method)}, ${q(calls.ATTACH_METHOD.path)}, 400, "{\\"error\\": {\\"code\\": \\"card_declined\\"}}");
        assertThrows(PaymentMethodRejectedException.class, () -> gateway().savePaymentMethod("tok_save", "payer-1"));
    }

${authentication ? `    @Test
    void guardarConAutenticacionPendienteNoEsUnRechazo() {
        route(${q(calls.SAVE_METHOD.method)}, ${q(calls.SAVE_METHOD.path)}, 200, "{\\"id\\": \\"cus_1\\"}");
        route(${q(calls.ATTACH_METHOD.method)}, ${q(calls.ATTACH_METHOD.path)}, ${authentication.status}, ${q(JSON.stringify(authentication.body))});
        assertThrows(PaymentMethodAuthenticationRequiredException.class, () -> gateway().savePaymentMethod("tok_save", "payer-1"));
    }

` : ''}`;
}

// G4 (evaluación de las corridas payment, 2026-11-30): los casos ID-* de keel-core contra el adaptador al pedir un cobro.
// Uno en duda tiene que lanzar PaymentGatewayUnavailableException y llegar UNA sola vez (no se reintenta); el control
// (un 409 de MercadoPago que es un conflicto de estado del negocio) sigue siendo una respuesta.
// G13: el fallo que programa gatewayFails (el cuerpo de keel-core, sin código de rechazo de negocio) lo lee el adaptador
// emitido como duda, con cada status que el helper admite (GF-1 a GF-3). Que el helper apunte la ruta de cada pasarela lo
// compila compile-check y lo ejecutan los arneses de keel-nest, keel-dotnet y keel-go contra su doble.
// G15 (corrida payment-dotnet, 2026-12-01): gatewayCurrency. El doble habla la moneda de CADA cobro, en las unidades menores
// que dice keel-core (gatewayMinorUnits), y el adaptador emitido tiene que leer el importe con la moneda de la RESPUESTA: es
// lo que el doble de una sola moneda rompía (1.235 KWD leído como 12.35). Solo con una pasarela en unidades menores; que el
// helper del AbstractFlowIT escriba esas formas lo compila compile-check y lo ejecutan los arneses de los otros tres.
function gatewayCurrencyTests(model, gateway, calls) {
  if (gateway !== 'stripe' || !model.payments.refund?.amount) return '';
  return GATEWAY_CURRENCY_CASES.filter((entry) => entry.currency && entry.minor !== null)
    .map((entry) => `    // ${entry.id}: ${entry.why}.
    @Test
    void ${entry.id.toLowerCase().replace('-', '')}_laDevolucionSeLeeConLaMonedaDeLaRespuesta() {
        route(${q(calls.REFUND.method)}, ${q(calls.REFUND.path)}, 200, ${q(JSON.stringify({ id: 're_gc', status: 'succeeded', amount: Number(gatewayMinorUnits(entry.amount, entry.currency)), currency: entry.currency.toLowerCase(), payment_intent: 'pi_gc' }))});
        GatewayOutcome outcome = gateway().refund("ch-gc", ${model.payments.refund.reference ? '"rf-gc", ' : ''}"pi_gc", new BigDecimal(${q(entry.amount)}), ${q(entry.currency)});
        assertEquals(0, new BigDecimal(${q(entry.amount)}).compareTo(outcome.refundedAmount()), "importe: " + outcome.refundedAmount());
    }

`)
    .join('');
}

function gatewayFailsTests(model, gateway, calls) {
  return GATEWAY_FAILS_CASES.filter((entry) => entry.accepted)
    .filter((entry) => entry.call !== 'CAPTURE' || model.payments.capture)
    .map((entry) => {
      const action = entry.call === 'CAPTURE'
        ? `gateway().capture("ch-${entry.id}", "pay${entry.id.replace('-', '')}"${model.payments.capture?.amount ? ', null, "BRL"' : ''})`
        : `gateway().authorize(charge("ch-${entry.id}", "10.00"))`;
      return `    // ${entry.id}: ${entry.status} — ${entry.why}.
    @Test
    void ${entry.id.toLowerCase().replace('-', '')}_unFalloDeGatewayFailsDejaLaAccionEnDuda() {
        route(${q(calls[entry.call].method)}, ${q(calls[entry.call].path)}, ${entry.status}, ${q(JSON.stringify(gatewayFailsBody(gateway, entry.status)))});
        assertThrows(PaymentGatewayUnavailableException.class, () -> ${action});
        assertEquals(1, RECORDED.size(), "una acción en duda no se reintenta");
    }

`;
    })
    .join('');
}

function inDoubtTests(gateway, calls) {
  return inDoubtCasesFor(gateway)
    .map((entry) => {
      const method = `${entry.id.toLowerCase().replace('-', '')}_${entry.inDoubt ? 'unaRespuestaQueNoEsLaPasarelaDejaElCobroEnDuda' : 'unConflictoDelNegocioSigueSiendoUnaRespuesta'}`;
      const route = `route(${q(calls.CHARGE.method)}, ${q(calls.CHARGE.path)}, ${entry.status}, ${q(JSON.stringify(entry.body))});`;
      const body = entry.inDoubt
        ? `        assertThrows(PaymentGatewayUnavailableException.class, () -> gateway().authorize(charge("ch-${entry.id}", "10.00")));
        assertEquals(1, RECORDED.size(), "una acción en duda no se reintenta");`
        : `        assertEquals(GatewayStatus.FAILED, gateway().authorize(charge("ch-${entry.id}", "10.00")).status());`;
      return `    // ${entry.id}: ${entry.status} — ${entry.why}.
    @Test
    void ${method}() {
        ${route}
${body}
    }

`;
    })
    .join('');
}

// G3: la consulta del barrido solo da por fallido (notReceived) lo que no tiene id de la pasarela (NF-1); con id, la
// pasarela lo conoció y lo decide el handler (NF-2). El applier es un doble: lo medido es si consult lo llama.
function notFoundTests(calls, probes, failure) {
  return `    private PaymentReconciliation reconciliation(PaymentOutcomeApplier applier) {
        return new PaymentReconciliation(gateway(), applier, 60, 10);
    }

    // NF-1: sin id, la petición no llegó nunca: notReceived.
    @Test
    void nf1_sinIdDeLaPasarelaLoQueNoConoceEsNotReceived() {
        route(${q(calls.SEARCH.method)}, ${q(calls.SEARCH.path)}, 200, "{\\"data\\": []}");
        PaymentOutcomeApplier applier = mock(PaymentOutcomeApplier.class);
        assertEquals(GatewayStatus.NOT_FOUND, reconciliation(applier).consult("ch-nf1", null));
        verify(applier).apply(argThat(outcome -> outcome.status() == GatewayStatus.FAILED
                && outcome.failureReason() == ${failure}.NOT_RECEIVED));
    }

    // NF-2: con id, la pasarela lo conoció; consult no aplica nada.
    @Test
    void nf2_conIdDeLaPasarelaConsultNoLoDaPorFallido() {
        route(${q(calls.STATUS.method)}, ${q(calls.STATUS.path)}, 404, "{}");
        PaymentOutcomeApplier applier = mock(PaymentOutcomeApplier.class);
        assertEquals(GatewayStatus.NOT_FOUND, reconciliation(applier).consult("ch-nf2", "${probes.idPrefix}nf2"));
        verify(applier, never()).apply(any());
    }

`;
}
