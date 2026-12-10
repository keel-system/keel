// La parte del arnés de integración que sabe leer el buzón de correo.
//
// Vive aparte de integration-tests.js —que ya es el módulo más grande del
// generador— pero es exactamente el mismo tipo de código: Java por plantilla que
// se incrusta en AbstractFlowIT, con las mismas dos redes detrás
// (test/java-syntax.test.js sin JDK, `npm run compile-check` con javac).
//
// Por qué existe la sección. Sin ella, el Then de un escenario que termina en un
// correo solo puede afirmar sobre el 2xx que devolvió la API: que la petición se
// aceptó, no que el correo saliera ni que dijera lo que tenía que decir. La API del
// buzón es lo que separa «lo he mirado y se ve bien» de una prueba de regresión.
//
// Las rutas y los nombres de campo salen de keel-core/src/lib/gen/mail-probes.js, nunca de literales
// escritos aquí: es el mismo módulo del que se renderizan el sondeo de
// validate-infra.sh, la purga de reset-db.sh y el runner de conformidad. Escritos a
// mano en cada sitio, el gate en vivo comprobaría algo distinto de lo que se genera.

import { MAIL_ARRIVAL_ADVANCE_SECONDS, mailAbsence } from '@keel-system/keel-core/gen/mail-absence';
import {
  HOST_BASE,
  ROUTES,
  FIELDS,
  HTTP_PORT,
  SEARCH_PREFIX,
  SEARCH_LIMIT,
  SEARCH_LIMIT_PARAM,
  searchSuffix,
  CHAOS_REJECT_CODE,
  CHAOS_REJECT_RECIPIENTS,
  CHAOS_OFF,
  REJECTED_DOMAIN
} from '@keel-system/keel-core/gen/mail-probes';
import { MAIL_AWAIT, mailAwaitSeconds } from '@keel-system/keel-core/gen/mail-probes';

// Un literal de cadena Java: los cuerpos JSON de chaos llevan comillas dobles.
const javaString = (value) => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

export function hasMail(model) {
  return Boolean(model.layersPresent.mail);
}

// Cuántos segundos espera el arnés a que llegue un correo lo decide keel-core
// (`mailAwaitSeconds` y `MAIL_AWAIT` en gen/mail-probes.js), el mismo para los dos arneses: no es
// un número de estilo, porque una espera menor que el periodo del barrido que envía el correo
// falla según la fase del minuto en que arranque la suite.

/**
 * Imports que la sección añade a AbstractFlowIT. Van aparte porque el emisor de la
 * clase los necesita ANTES de renderizar el cuerpo, y porque un import que sobra en
 * los proyectos sin capa mail lo marca cualquier análisis estático.
 */
export const MAIL_IMPORTS = ['java.net.URLEncoder', 'java.nio.charset.StandardCharsets'];

export function mailSection(model, { firesTimer = false } = {}) {
  if (!hasMail(model)) return '';
  const absence = mailAbsence(model, { firesTimer });
  const senders = model.mail.sentBy.map((op) => `{@code ${op}}`).join(', ');
  const parts = model.mail.multipart
    ? 'las dos partes del cuerpo (HTML y texto)'
    : model.mail.hasHtml
      ? 'solo el cuerpo HTML'
      : 'solo el cuerpo en texto';

  const wait = mailAwaitSeconds(model);
  const tooSlow = wait.period != null && wait.period + MAIL_AWAIT.marginSeconds > MAIL_AWAIT.capSeconds;

  return `
    /** API del buzón de prueba (Mailpit de infra/docker-compose.yaml). */
    private static final String MAIL_API = "${HOST_BASE}";

    private static final HttpClient MAIL_HTTP = HttpClient.newHttpClient();

    /**
     * Techo de cualquier espera de correo.${
       wait.period == null
         ? `
     *
     * <p>El correo sale dentro de la operación que atiende la petición, así que no hay
     * ningún barrido de por medio: lo único que cubre esta espera es el viaje al relay.`
         : `
     *
     * <p>Sale del contrato, no de un número redondo: el correo lo empuja un barrido con
     * cadencia de ${wait.period} s (el \`schedule\` más rápido del diseño), y una espera
     * más corta que su periodo falla según la fase en que arranque la suite — verde o
     * rojo por el reloj y no por el código. Lleva ${MAIL_AWAIT.marginSeconds} s de margen por el
     * desfase que build reparte entre barridos de la misma cadencia.`
     }${
       tooSlow
         ? `
     *
     * <p><b>Ojo</b>: ese periodo excede el techo de ${MAIL_AWAIT.capSeconds} s y se ha recortado
     * ahí. Ningún escenario que dependa del barrido va a pasar tal cual, y no es algo que
     * se arregle en la prueba: si tiene que ser verificable, el diseño necesita exponer un
     * disparador de ese trabajo además del \`schedule\`.`
         : ''
     }
     */
    private static final int MAIL_AWAIT_SECONDS = ${wait.seconds};

    /**
     * Espera a que haya {@code count} correos para esa dirección y devuelve sus ids,
     * el más reciente primero.
     *
     * <p><b>Es el helper con el que empieza cualquier Then sobre correo, y la espera
     * no es opcional.</b> Las operaciones que lo mandan (${senders}) responden
     * aceptando el encargo, no habiéndolo cumplido: la entrega ocurre DESPUÉS de la
     * respuesta, y es lo que evita que la disponibilidad del proveedor entre en la
     * transacción de quien llama. Una lectura seca justo tras el 2xx es una carrera, y
     * el escenario fallaría unas veces sí y otras no — que es peor que fallar siempre.
     *
     * @throws AssertionError si en {@value #MAIL_AWAIT_SECONDS} s no han llegado los que se esperaban
     */
    protected static List<String> awaitMailTo(String address, int count) {
        List<String> ids = new ArrayList<>();
        Instant deadline = Instant.now().plusSeconds(MAIL_AWAIT_SECONDS);${absence.rounds > 0 ? `
        // Adelanta los barridos del servicio cada ${MAIL_ARRIVAL_ADVANCE_SECONDS} s mientras espera: el correo no aguarda al cron.
        Instant nextAdvance = Instant.now();` : ''}
        while (Instant.now().isBefore(deadline)) {${absence.rounds > 0 ? `
            if (!Instant.now().isBefore(nextAdvance)) {
${absence.kinds.map((kind) => `                fireTimer(${JSON.stringify(kind)});`).join('\n')}
                nextAdvance = Instant.now().plusSeconds(${MAIL_ARRIVAL_ADVANCE_SECONDS});
            }` : ''}
            ids = mailIdsTo(address);
            if (ids.size() >= count) {
                return ids;
            }
            try {
                Thread.sleep(200L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError("Espera de correo interrumpida", e);
            }
        }
        throw new AssertionError("Se esperaban " + count + " correo(s) para " + address + " y llegaron "
                + ids.size() + " en " + MAIL_AWAIT_SECONDS + " s. El buzón se mira en http://localhost:${HTTP_PORT}");
    }

    /** El correo más reciente para esa dirección, ya resuelto a su detalle completo. */
    protected static Map<String, Object> lastMailTo(String address) {
        return mailMessage(awaitMailTo(address, 1).get(0));
    }

    /**
     * Cuántos correos hay AHORA para esa dirección, sin esperar.
     *
     * <p>Para el Then que afirma que no se duplicó: se espera primero al que sí debe
     * llegar (con {@link #awaitMailTo}) y solo entonces se cuenta. Contar sin haber
     * esperado nada mide el estado de antes de que ocurriera lo que se quería medir, y
     * eso sale verde siempre.
     */
    protected static int mailCount(String address) {
        return mailIdsTo(address).size();
    }

    /**
     * Que NO salió ningún correo para esa dirección. Es el Then de los rechazos, y el
     * único que puede afirmar que el rechazo llegó ANTES del envío y no después.
     *
     * <p>Espera un margen a propósito: sin él, «no ha llegado» y «todavía no ha llegado»
     * son indistinguibles, y el escenario pasaría en verde también cuando el correo acaba
     * saliendo un momento más tarde. El margen es el MISMO techo que
     * {@link #awaitMailTo}${
       wait.period == null
         ? ', porque es lo que tarda el camino que se está negando.'
         : `, y por la misma razón: si el correo lo empuja un barrido de ${wait.period} s,
     * un margen menor que su periodo hace que este Then salga verde SIEMPRE — también
     * cuando el correo sale, que es justo lo que dice estar comprobando.`
     }
     */
    protected static void assertNoMailTo(String address) {
${absence.rounds > 0
    ? `        // Adelanta los barridos del servicio (lo mismo que si su cron tocara ahora) en ${absence.rounds} rondas, y con eso
        // basta la ventana corta: si el correo tuviera que salir, sale en ese tick (keel-core/gen/mail-absence.js).
        for (int round = 0; round < ${absence.rounds}; round++) {
${absence.kinds.map((kind) => `            fireTimer(${JSON.stringify(kind)});`).join('\n')}
            sleepQuietly(${absence.seconds} * 1000L / ${absence.rounds});
        }`
    : '        sleepQuietly(MAIL_AWAIT_SECONDS * 1000L);'}
        int count = mailCount(address);
        if (count > 0) {
            throw new AssertionError("No debía salir ningún correo para " + address + " y salieron " + count);
        }
    }

    /**
     * A partir de aquí el relay de prueba RECHAZA todo destinatario con un
     * ${CHAOS_REJECT_CODE} (rechazo permanente), hasta {@link #relayAccepts()} o hasta el
     * reset del siguiente flujo. Es la primitiva con la que se alcanza en caja negra lo que
     * solo ocurre cuando el proveedor dice «no» —el envío que acaba {@code failed}— sin
     * fabricarlo escribiendo en el almacén.
     *
     * <p>Es <b>global</b>: rechaza a cualquier dirección mientras está activo. El Given lo
     * activa justo antes del When que envía, y el Then afirma sobre ese envío.
     */
    protected static void relayRejectsRecipients() {
        mailPut("${ROUTES.chaos()}", ${javaString(CHAOS_REJECT_RECIPIENTS)});
    }

    /**
     * Una dirección que el relay de prueba RECHAZA siempre, ella sola: un ${CHAOS_REJECT_CODE} a su
     * {@code RCPT TO}, mientras el resto de destinatarios del mismo envío se aceptan.
     *
     * <p>Es la primitiva del rechazo SELECTIVO —«el relay rechaza a luis y acepta a ana»—, que
     * {@link #relayRejectsRecipients()} no da porque rechaza a todos. No hay que activarla: el
     * buzón arranca rechazando el dominio reservado {@code ${REJECTED_DOMAIN}} (TLD {@code .invalid},
     * RFC 2606), así que basta con poner esta dirección en la petición.
     *
     * <p>Ojo al afirmar: el buzón indexa la cabecera {@code To}, así que el correo que SÍ salió
     * para los demás sigue NOMBRANDO al rechazado. Que no le llegó se afirma por el desenlace del
     * envío (su estado, su evento, su supresión), no con {@link #assertNoMailTo}.
     */
    protected static String rejectedAddress(String localPart) {
        return localPart + "@${REJECTED_DOMAIN}";
    }

    /** El relay vuelve a aceptarlo todo. El reset entre flujos lo hace siempre. */
    protected static void relayAccepts() {
        mailPut("${ROUTES.chaos()}", ${javaString(CHAOS_OFF)});
    }

    private static void mailPut(String path, String json) {
        try {
            HttpResponse<String> response = MAIL_HTTP.send(
                    HttpRequest.newBuilder(URI.create(MAIL_API + path))
                            .header("Content-Type", "application/json")
                            .PUT(HttpRequest.BodyPublishers.ofString(json))
                            .build(),
                    HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 300) {
                throw new AssertionError("El buzón de prueba rechazó " + path + " (HTTP "
                        + response.statusCode() + "): " + response.body()
                        + ". ¿Arrancó con MP_ENABLE_CHAOS? (infra/docker-compose.yaml)");
            }
        } catch (IOException | InterruptedException e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            throw new AssertionError("No se pudo hablar con el buzón de prueba en " + MAIL_API, e);
        }
    }

    /** Asunto tal como lo lee quien recibe el correo: ya interpolado y ya saneado. */
    protected static String mailSubject(Map<String, Object> message) {
        return (String) message.get("Subject");
    }

    /** Cuerpo HTML. Cadena vacía si el mensaje no lleva parte HTML. */
    protected static String mailHtml(Map<String, Object> message) {
        Object value = message.get("HTML");
        return value == null ? "" : (String) value;
    }

    /**
     * Cuerpo en texto plano. Este servicio envía ${parts}${
       model.mail.multipart
         ? ', y afirmar solo sobre el\n     * HTML deja sin cubrir la mitad que miran los filtros antispam'
         : ''
     }.
     */
    protected static String mailText(Map<String, Object> message) {
        Object value = message.get("Text");
        return value == null ? "" : (String) value;
    }

    /** Dirección desde la que salió el correo: el remitente que el diseño resuelve por envío. */
    @SuppressWarnings("unchecked")
    protected static String mailFrom(Map<String, Object> message) {
        Map<String, Object> from = (Map<String, Object>) message.get("From");
        return from == null ? null : (String) from.get("Address");
    }

    /**
     * Techo de una búsqueda en el buzón, y el punto donde se repagina.
     * Ver {@link #mailIdsTo}.
     */
    private static final int MAIL_SEARCH_LIMIT = ${SEARCH_LIMIT};

    /**
     * Ids de los correos para esa dirección, más reciente primero.
     *
     * <p>La respuesta trae dos cosas distintas: la lista de mensajes, <b>recortada</b> por
     * {@code limit}, y el conteo de los que de verdad casan con el término, que no se recorta.
     * Leer solo la lista deja un techo estructural: {@link #mailCount} y
     * {@link #assertNoMailTo} saturan en {@value #MAIL_SEARCH_LIMIT}, y
     * {@link #awaitMailTo} no se puede satisfacer por encima de esa cifra por muchos correos
     * que entregue el servidor. El síntoma es un conteo plano en el escenario de volumen, y
     * ningún cambio en la aplicación lo arregla — pasó tal cual en una corrida real.
     *
     * <p>Por eso se mira el total y, solo si supera el techo, se repite la búsqueda pidiendo
     * exactamente ese total.
     */
    private static List<String> mailIdsTo(String address) {
        String query = urlEncode("to:" + address);
        String body = mailApi("${SEARCH_PREFIX}" + query + "${searchSuffix()}");
        Number matching = JsonPath.read(body, "${FIELDS.searchTotal}");
        if (matching.intValue() > MAIL_SEARCH_LIMIT) {
            body = mailApi("${SEARCH_PREFIX}" + query + "${SEARCH_LIMIT_PARAM}" + matching.intValue());
        }
        List<String> ids = JsonPath.read(body, "${FIELDS.searchIds}");
        return new ArrayList<>(ids);
    }

    /**
     * El mensaje COMPLETO por su id. La búsqueda solo devuelve el resumen de cada uno:
     * sin esta segunda llamada no hay forma de afirmar sobre el cuerpo, que es justo lo
     * que separa «ha salido un correo» de «ha salido el correo correcto».
     *
     * <p>Es {@code protected} para el Then que necesita un correo concreto de los que
     * devolvió {@link #awaitMailTo} y no el último: copiar este GET en la clase de prueba
     * duplica la ruta del buzón, que solo vive aquí.
     */
    protected static Map<String, Object> mailMessage(String id) {
        return JsonPath.read(mailApi("${ROUTES.message('')}" + id), "$");
    }

    private static String mailApi(String path) {
        try {
            HttpResponse<String> response = MAIL_HTTP.send(
                    HttpRequest.newBuilder(URI.create(MAIL_API + path)).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() >= 300) {
                throw new AssertionError("El buzón de prueba rechazó " + path + " (HTTP "
                        + response.statusCode() + "): " + response.body());
            }
            return response.body();
        } catch (IOException | InterruptedException e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            throw new AssertionError("No se pudo hablar con el buzón de prueba en " + MAIL_API
                    + ". ¿Está levantado el compose de infra/? (bash infra/validate-infra.sh)", e);
        }
    }

    private static String urlEncode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError("Espera interrumpida", e);
        }
    }
`;
}

/**
 * La palanca del RELAY CAÍDO: detener el contenedor del buzón y volver a levantarlo.
 *
 * Es otro desenlace que el rechazo y no se alcanza con el chaos: con el chaos el relay CONTESTA
 * (un 5xx a RCPT TO) y el envío termina en un rechazo; con el relay caído el intento falla SIN
 * respuesta —conexión rehusada—, que es el error de entrega que el diseño distingue del rechazo
 * (`failureReason` distinto, sin supresión). Sin ella el agente no podía escribir ese escenario:
 * la clase base es de build y una clase de prueba no debe parar contenedores por su cuenta.
 *
 * Mismo contrato que la palanca del almacenamiento: flag de caída provocada, espera a que deje
 * de servir y a que vuelva, y restauración en el reset de cada clase si el `finally` del
 * escenario no llegó a correr. Necesita el motor de contenedores del arnés (`runProcess`).
 */
export function mailRelayControlSection(model, container) {
  if (!hasMail(model)) return '';
  return `
    /** Contenedor del relay de prueba (Mailpit) en \`infra/docker-compose.yaml\`. */
    private static final String MAIL_RELAY_CONTAINER = "${container}";

    /** Espera máxima a que el relay vuelva a servir tras levantarlo. */
    private static final Duration MAIL_RELAY_READY_TIMEOUT = Duration.ofSeconds(60);

    /** ¿Lo tiró el propio escenario? Mismo papel que el flag del broker. */
    private static final AtomicBoolean MAIL_RELAY_STOPPED = new AtomicBoolean(false);

    /**
     * Detiene el relay de correo: a partir de aquí el servicio no puede ni CONECTAR con él, así
     * que un envío falla sin respuesta del relay —el error de entrega, no el rechazo—. Para el
     * rechazo está {@link #relayRejectsRecipients()}, que deja el relay en pie contestando que no.
     *
     * <p>Con el relay parado tampoco responde la API del buzón: los Then sobre el correo van
     * después de {@link #startMailRelay()}. <b>El escenario que lo llama lo restaura</b> en un
     * {@code finally}; {@link #resetState} lo levanta igualmente al abrir cada clase. Al volver,
     * el buzón arranca VACÍO y con el chaos apagado: lo que llegue después es lo que se envió
     * después.
     */
    protected static void stopMailRelay() {
        runProcess(List.of(containerRuntime(), "stop", MAIL_RELAY_CONTAINER));
        MAIL_RELAY_STOPPED.set(true);
        awaitMailRelay(false);
    }

    /** Levanta el relay y <b>espera a que sirva</b>: arrancado no es listo. */
    protected static void startMailRelay() {
        runProcess(List.of(containerRuntime(), "start", MAIL_RELAY_CONTAINER));
        awaitMailRelay(true);
        MAIL_RELAY_STOPPED.set(false);
    }

    /** Restaura el relay si algún escenario lo dejó caído, y solo entonces. */
    private static void restoreMailRelay() {
        if (MAIL_RELAY_STOPPED.get()) {
            startMailRelay();
        }
    }

    private static void awaitMailRelay(boolean up) {
        Instant deadline = Instant.now().plus(MAIL_RELAY_READY_TIMEOUT);
        while (Instant.now().isBefore(deadline)) {
            if (mailRelayAnswers() == up) {
                return;
            }
            sleepQuietly(500L);
        }
        throw new IllegalStateException("El relay de correo no " + (up ? "volvió a servir" : "dejó de servir")
                + " en " + MAIL_RELAY_READY_TIMEOUT);
    }

    /** Sondeo de disponibilidad (la API del buzón): aquí el fallo es la respuesta, no un error. */
    private static boolean mailRelayAnswers() {
        try {
            mailApi("${ROUTES.info()}");
            return true;
        } catch (AssertionError e) {
            return false;
        }
    }
`;
}
