// La pasarela de pago de prueba en el arnés (incremento 13d): una API NEUTRA —los mismos helpers con cualquier pasarela,
// y los mismos nombres que el AbstractFlowIT de keel-spring y el payment-gateway.ts de keel-nest— para que los
// escenarios se traduzcan a pruebas una sola vez, igual que el diseño se escribe una sola vez. Por debajo, cada helper
// programa el WireMock de infra/ con la forma de la pasarela elegida (keel-core/gen/payment-probes.js) y firma los
// avisos como los firmaría ella.
//
// No es un doble dentro del proceso: el servidor habla HTTP con WireMock por el mismo socket que con la pasarela real, con
// el mismo adaptador. Lo que se mide es el servidor.
//
// `Support/PaymentGateway.cs` solo usa HttpStubHarness y la biblioteca base: `stub-check` lo compila SOLO, junto a
// Support/HttpStub.cs, y lo ejecuta contra un WireMock real con el adaptador emitido. Los dos helpers que MANDAN el aviso
// necesitan el Post del flujo, así que van en FlowTest.cs (`paymentNoticeMembers`).

import { DEFAULT_SAVED_CARD, GATEWAY_FAILS_TARGETS, REFUND_KEY_MARKER, gatewayAmountMessage, gatewayCurrencyMessage, gatewayCurrencyRows, gatewayFailsBody, gatewayFailsMessage, gatewayFailsStatuses, REFUND_REFERENCE_DOC_LINES, incompleteSavedCardResponses, paymentProbesFor, refundReferenceMessage, saveAuthenticationRejection, savedCardResponse } from '@keel-system/keel-core/gen/payment-probes';
/** Las dos mitades del rechazo de G7 alrededor del valor recibido (refundReferenceMessage de keel-core). */
const refundMistake = (helper) => refundReferenceMessage(helper, '\u0000').split('\u0000');

import { PAYMENT_NOTICE_PATH, PAYMENT_TEST_SECRETS, gatewayTranslation, refundTranslation, tracksRefundInFlight } from '@keel-system/keel-core/gen/payment-gateways';
import { paymentTestCurrency } from '@keel-system/keel-core/gen/payments-config';
import { csFile, csString, solution } from './render.js';

export function usesPaymentHarness(model) {
  return Boolean(model.payments);
}

export function paymentHarnessPath(model) {
  return `${solution(model).integrationTests.dir}/Support/PaymentGateway.cs`;
}

/** Las llamadas que el servidor le hace a la pasarela, como miembros C# (`SAVE_METHOD` → `SaveMethod`). */
const callMember = (call) => call.toLowerCase().replace(/(^|_)([a-z])/g, (_, __, letter) => letter.toUpperCase());

export function paymentHarnessFile(model, namespace) {
  if (!usesPaymentHarness(model)) return null;
  return {
    path: paymentHarnessPath(model),
    content: csFile({
      namespace,
      usings: ['System.Globalization', 'System.Security.Cryptography', 'System.Text', 'System.Text.Json.Nodes'],
      body: harnessBody(model)
    })
  };
}

/** Los miembros de FlowTest que mandan el aviso: necesitan el Post del flujo, así que van en FlowTest.cs. */
export function paymentNoticeMembers(model) {
  if (!usesPaymentHarness(model)) return [];
  return [
    `    /// <summary>
    /// La pasarela avisa de que algo cambió en el cobro de esa referencia, firmado como lo firma ella. El servidor no se fía
    /// del aviso: le pregunta el estado a la pasarela (programa antes lo que responde con GatewayReports).
    /// </summary>
    protected static Task<FlowResponse> SendGatewayNotice(string reference)
    {
        var notice = PaymentGatewayHarness.Notice(reference, forged: false);
        return Post(notice.Path, notice.Body, notice.Headers);
    }`,
    `    /// <summary>Un aviso con la firma ALTERADA: el servidor tiene que rechazarlo (401) sin consultar nada.</summary>
    protected static Task<FlowResponse> SendForgedGatewayNotice(string reference)
    {
        var notice = PaymentGatewayHarness.Notice(reference, forged: true);
        return Post(notice.Path, notice.Body, notice.Headers);
    }`
  ];
}

function harnessBody(model) {
  const gateway = model.payments.gateway;
  const probes = paymentProbesFor(gateway.id);
  const currency = paymentTestCurrency(model);
  // gatewayCurrency (G15): la tabla de keel-core entera, y los mensajes partidos donde va el valor.
  const currencyRows = gatewayCurrencyRows(10)
    .map((row) => `        ${row.map(([code, digits]) => `[${csString(code)}] = ${digits},`).join(' ')}`)
    .join('\n');
  const [unknownBefore, unknownAfter] = gatewayCurrencyMessage('\u0000').split('\u0000');
  const [amountBefore, amountMiddle] = gatewayAmountMessage('\u0000', '\u0001').split(/\u0000|\u0001/);
  const calls = Object.keys(probes.calls);
  const routes = Object.entries(probes.calls)
    .map(([call, route]) => `        [GatewayCall.${callMember(call)}] = (${csString(route.method)}, ${csString(route.path)}),`)
    .join('\n');
  // gatewayFails (G13): a qué apunta cada llamada de un cobro, los 4xx que dejan la acción en duda y el cuerpo de cada uno.
  const failTargets = Object.entries(GATEWAY_FAILS_TARGETS[gateway.id])
    .map(([call, target]) => `        [GatewayCall.${callMember(call)}] = ${csString(target)},`)
    .join('\n');
  const failStatuses = gatewayFailsStatuses(gateway.id);
  const failBodies = [...failStatuses.map((status) => `        ${status} => ${csString(JSON.stringify(gatewayFailsBody(gateway.id, status)))},`), `        _ => ${csString(JSON.stringify(gatewayFailsBody(gateway.id, 500)))},`].join('\n');
  const failMessage = gatewayFailsMessage(gateway.id, 0).split(' 0 ');
  const tracks = tracksRefundInFlight(model.payments);
  const specific = gateway.id === 'stripe' ? stripeSpecific(probes, tracks) : mercadopagoSpecific(probes, tracks);
  // La respuesta de guardar con el resumen en las rutas que lee el adaptador (keel-core: savedCardResponse), la MISMA que
  // escriben el AbstractFlowIT de keel-spring y el payment-gateway.ts de keel-nest.
  const cardNode = (node, indent) => {
    const entries = Object.entries(node).map(([key, value]) => {
      const literal =
        value === '@B@' ? 'brand' : value === '@L@' ? 'last4' : value === -71 ? 'expMonth' : value === -72 ? 'expYear'
        : typeof value === 'object' ? cardNode(value, indent) : csString(value);
      return `[${csString(key)}] = ${literal}`;
    });
    return `new JsonObject { ${entries.join(', ')} }`;
  };
  const cardObject = cardNode(savedCardResponse(gateway.id, { brand: '@B@', last4: '@L@', expMonth: -71, expYear: -72 }));
  const authentication = saveAuthenticationRejection(gateway.id);
  const card = DEFAULT_SAVED_CARD;
  return `/// <summary>Las llamadas que el servidor le hace a la pasarela de pago.</summary>
public enum GatewayCall
{
${calls.map((call) => `    ${callMember(call)},`).join('\n')}
}

/// <summary>Un aviso de la pasarela ya firmado: la ruta (con su query), el cuerpo tal cual viaja y las cabeceras.</summary>
public sealed record GatewayNotice(string Path, string Body, Dictionary<string, string> Headers);

/// <summary>
/// La pasarela de pago de prueba (capa payments, ${gateway.label}): el WireMock de infra/ hablando el protocolo de la pasarela
/// elegida, al que apunta <c>payments.gateway.base-url</c> en el perfil <c>local</c>. La API es NEUTRA —los mismos helpers con
/// cualquier pasarela, porque los escenarios no nombran ninguna— y los flujos llegan a ella por FlowTest.
/// </summary>
public abstract partial class FlowTest
{
    /// <summary>
    /// El id que la pasarela de prueba asigna al cobro de esa referencia. Es determinista para que el escenario pueda
    /// nombrarlo antes de pedir el cobro (para un aviso, por ejemplo).
    /// </summary>
    protected static string GatewayIdFor(string reference) => PaymentGatewayHarness.IdFor(reference);

    /// <summary>
    /// El cobro de esa referencia es en esa moneda (el código ISO 4217 que pone el escenario: "KWD", "JPY"): el doble habla
    /// de sus importes en la unidad menor de ESA moneda y la nombra en sus respuestas, que es de donde el servidor la lee.
    /// Llámalo antes de programar el cobro. Sin él, la de los escenarios (${currency}). Un código que no es vigente lanza.
    /// </summary>
    protected static void GatewayCurrency(string reference, string currency) => PaymentGatewayHarness.UseCurrency(reference, currency);

    /// <summary>El siguiente cobro con esa referencia queda autorizado (importe retenido).</summary>
    protected static Task GatewayAuthorizes(string reference) => PaymentGatewayHarness.ChargeAnswers(reference, "AUTHORIZED");

    /// <summary>El siguiente cobro con esa referencia queda cobrado en el acto.</summary>
    protected static Task GatewayCharges(string reference) => PaymentGatewayHarness.ChargeAnswers(reference, "CAPTURED");

    /// <summary>El siguiente cobro con esa referencia exige que el cliente se autentique (3DS).</summary>
    protected static Task GatewayRequiresAction(string reference) => PaymentGatewayHarness.ChargeAnswers(reference, "ACTION_REQUIRED");

    /// <summary>
    /// El siguiente cobro con esa referencia se rechaza, con un motivo del vocabulario neutro (declined, insufficientFunds,
    /// expiredCard, authenticationFailed, fraudSuspected, invalidPaymentMethod, processingError).
    /// </summary>
    protected static Task GatewayDeclines(string reference, string reason) => PaymentGatewayHarness.Declines(reference, reason);

    /// <summary>La pasarela no contesta a esa llamada: corta la conexión. La acción queda EN DUDA.</summary>
    protected static Task GatewayDoesNotAnswer(GatewayCall call) => PaymentGatewayHarness.DoesNotAnswer(call);

    /// <summary>
    /// La pasarela FALLA a esa llamada del cobro de esa referencia con ese status: un 5xx, o un 4xx que la pasarela usa para
    /// «no se sabe» (${failStatuses.join(', ')}), sin código de rechazo de negocio. La acción queda EN DUDA, como con
    /// <c>GatewayDoesNotAnswer</c>, pero con respuesta. Un status que la pasarela usa como respuesta (un 400, un 402) lanza: para
    /// un rechazo, <c>GatewayRejects</c> o <c>GatewayDeclines</c>. Vale para Charge, Capture, Cancel, Refund, Status y Search.
    /// </summary>
    protected static Task GatewayFails(GatewayCall call, string reference, int status) => PaymentGatewayHarness.Fails(call, reference, status);

    /// <summary>
    /// Lo que responde la pasarela cuando se le pregunta por el cobro de esa referencia, por su id y por la referencia. Con
    /// "NOT_FOUND" no lo conoce: la petición no le llegó nunca.
    /// </summary>
    protected static Task GatewayReports(string reference, string status) => PaymentGatewayHarness.Reports(reference, status);

    /// <summary>La pasarela captura el cobro de esa referencia en el acto.</summary>
    protected static Task GatewayCaptures(string reference) => PaymentGatewayHarness.Captures(reference);

    /// <summary>La pasarela anula la autorización del cobro de esa referencia en el acto.</summary>
    protected static Task GatewayCancels(string reference) => PaymentGatewayHarness.Cancels(reference);

    /// <summary>
    /// La autorización del cobro de esa referencia caducó antes de capturarse: la captura se rechaza y, preguntada, la
    /// pasarela lo da por anulado. Es el desenlace que la pasarela impone sola pasado su plazo (unos días), y ningún
    /// escenario puede esperarlo.
    /// </summary>
    protected static Task GatewayExpiresAuthorization(string reference) => PaymentGatewayHarness.ExpiresAuthorization(reference);

    /// <summary>
    /// La pasarela rechaza esa llamada (4xx): la acción no se hizo. Tras rechazar una captura, una anulación o una
    /// devolución, el servidor le PREGUNTA a la pasarela el estado real del cobro (el rechazo no lo dice): programa también
    /// <c>GatewayReports(referencia, "AUTHORIZED")</c> —o "CAPTURED" para una devolución—. Sin él la consulta no lo
    /// encuentra (NOT_FOUND), y un rechazo no se distingue de un cobro que la pasarela no conoce.
    /// </summary>
    protected static Task GatewayRejects(GatewayCall call) => PaymentGatewayHarness.Rejects(call);

    /// <summary>La pasarela guarda el medio de pago que se le pase, con una tarjeta ${card.brand} terminada en ${card.last4} (${card.expMonth}/${card.expYear}).</summary>
    protected static Task GatewaySavesPaymentMethod() => PaymentGatewayHarness.SavesPaymentMethod();

    /// <summary>
    /// La pasarela guarda el medio con ESTE resumen de tarjeta: lo que un escenario afirma en la respuesta o en la ficha del
    /// medio guardado (savePaymentMethod.cardDetails).
    /// </summary>
    protected static Task GatewaySavesCard(string brand, string last4, int expMonth, int expYear) => PaymentGatewayHarness.SavesCard(brand, last4, expMonth, expYear);

    /// <summary>
    /// La pasarela ACEPTA el medio, pero su resumen de tarjeta no trae ese campo ("brand", "last4", "expMonth" o "expYear"):
    /// la tarjeta ${card.brand} terminada en ${card.last4} (${card.expMonth}/${card.expYear}) sin él. Es el escenario «la pasarela acepta pero el resumen
    /// viene incompleto»: no escribas ese stub a mano.
    /// </summary>
    protected static Task GatewaySavesCardWithout(string field) => PaymentGatewayHarness.SavesCardWithout(field);

    /// <summary>
    /// La pasarela exige autenticar al cliente (3DS) para guardar la tarjeta.${authentication ? '' : ` ${gateway.label} no lo pide al guardar (la
    /// autenticación es del cobro), así que un escenario que lo use no se puede ejecutar con ella.`}
    /// </summary>
    protected static Task GatewayRequiresAuthenticationToSave() => PaymentGatewayHarness.RequiresAuthenticationToSave();

${tracks
  ? `    /// <summary>
    /// Lo que la pasarela dice de UNA devolución del cobro de esa referencia, la de <paramref name="refundReference"/>, cuando el
    /// servidor le pregunta por ella (una devolución cuya respuesta no llegó y el barrido resuelve consultando): "REFUNDED" (se
    /// completó por <paramref name="amount"/>), "PENDING" (la sigue procesando), "FAILED" (la rechazó) o "MISSING" (no le llegó
    /// nunca; el importe no se usa). <paramref name="previouslyRefunded"/> es lo que la pasarela ya había devuelto del cobro en
    /// devoluciones ANTERIORES, ya registradas ("0" si es la primera): es lo que distingue el importe de ESTA devolución del
    /// acumulado (corrida payment-spring).
${REFUND_REFERENCE_DOC_LINES.map((line) => `    /// ${line.replace('<cobro>', '&lt;cobro&gt;').replace('<devolución>', '&lt;devolución&gt;')}`).join('\n')}
    /// </summary>
    protected static Task GatewayReportsRefund(string reference, string refundReference, string outcome, string amount, string previouslyRefunded) =>
        PaymentGatewayHarness.ReportsRefund(reference, refundReference, outcome, amount, previouslyRefunded);
`
  : `    /// <summary>
    /// Preguntada por el cobro de esa referencia, la pasarela lo da por devuelto con ESE total ("7.50"): lo que mide un
    /// escenario de devolución parcial, o una devolución cuya respuesta no llegó y el barrido resuelve consultando.
    /// </summary>
    protected static Task GatewayReportsRefunded(string reference, string refundedTotal) => PaymentGatewayHarness.ReportsRefunded(reference, refundedTotal);
`}
    /// <summary>
    /// La anulación del cobro de esa referencia vuelve como un cobro FALLIDO con un motivo del vocabulario neutro (la del 3DS
    /// que el cliente no completó es "authenticationFailed"): el desenlace no es la anulación sino el fallo.
    /// </summary>
    protected static Task GatewayCancelFails(string reference, string reason) => PaymentGatewayHarness.CancelFails(reference, reason);

    /// <summary>
    /// La captura del cobro de esa referencia vuelve como un cobro FALLIDO con un motivo del vocabulario neutro: la pasarela
    /// contesta (no es un rechazo con su 4xx ni una acción en duda) y lo que contesta es que falló. Qué hace el servicio con
    /// eso lo dice el diseño.
    /// </summary>
    protected static Task GatewayCaptureFails(string reference, string reason) => PaymentGatewayHarness.CaptureFails(reference, reason);

    /// <summary>
    /// La pasarela RETIENE su respuesta a esa llamada <paramref name="delayMs"/> milisegundos y después contesta con el cobro en
    /// ese estado: lo que hace escribible un escenario en el que el aviso llega ANTES que la respuesta (envía el aviso sin
    /// esperar a la petición). Vale para Charge, Capture y Cancel, y para Status: la consulta por el id y la búsqueda por la
    /// referencia (lo que programa GatewayReports), retenidas; así un aviso enviado a la vez que la acción se aplica con la
    /// acción ya en vuelo si la acción se retiene más que la consulta. El retardo tiene que quedar por debajo del read-timeout
    /// del cliente de la pasarela (payments.gateway.read-timeout), o la acción quedará en duda.
    /// </summary>
    protected static Task GatewayAnswersLate(GatewayCall call, string reference, string status, int delayMs) => PaymentGatewayHarness.AnswersLate(call, reference, status, delayMs);

    /// <summary>La devolución del cobro de esa referencia se completa por ese importe ("5.00").</summary>
    protected static Task GatewayRefunds(string reference, string amount) => PaymentGatewayHarness.Refunds(reference, amount);

    /// <summary>Cuántas veces llamó el servidor a la pasarela por esa llamada.</summary>
    protected static Task<int> GatewayCallCount(GatewayCall call) => PaymentGatewayHarness.CallCount(call);

    /// <summary>Las peticiones que recibió la pasarela por esa llamada (para afirmar cabeceras y cuerpos).</summary>
    protected static Task<IReadOnlyList<StubRequest>> GatewayRequests(GatewayCall call) => PaymentGatewayHarness.Requests(call);
}

/// <summary>
/// Lo que hay debajo de los helpers: los mappings del WireMock con las formas de la pasarela, y los avisos firmados. Solo usa
/// HttpStubHarness y la biblioteca base (stub-check lo compila solo).
/// </summary>
public static partial class PaymentGatewayHarness
{
    private static readonly Dictionary<GatewayCall, (string Method, string Path)> Routes = new()
    {
${routes}
    };

    /// <summary>El secreto con el que el perfil local verifica los avisos (config/parameters/local/payments.yaml).</summary>
    private const string WebhookSecret = ${csString(PAYMENT_TEST_SECRETS.webhookSecret)};

    /// <summary>La ruta del aviso en el servidor.</summary>
    private const string NoticePath = ${csString(PAYMENT_NOTICE_PATH)};

    /// <summary>La moneda de los escenarios (el testValue del parámetro de despliegue, o EUR): la de un cobro sin GatewayCurrency.</summary>
    private const string Currency = ${csString(currency)};

    /// <summary>Los decimales de la unidad menor de cada moneda vigente (la tabla de keel-core, ISO 4217).</summary>
    private static readonly Dictionary<string, int> CurrencyDigits = new(StringComparer.Ordinal)
    {
${currencyRows}
    };

    /// <summary>La moneda de cada cobro que no habla la de los escenarios, por referencia (GatewayCurrency).</summary>
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> CurrencyByReference = new(StringComparer.Ordinal);

    public static void UseCurrency(string reference, string currency)
    {
        ArgumentNullException.ThrowIfNull(reference);
        ArgumentNullException.ThrowIfNull(currency);
        if (!CurrencyDigits.ContainsKey(currency))
        {
            throw new ArgumentException(${csString(unknownBefore)} + currency + ${csString(unknownAfter)}, nameof(currency));
        }
        CurrencyByReference[reference] = currency;
    }

    private static string CurrencyOf(string reference) => CurrencyByReference.TryGetValue(reference, out var currency) ? currency : Currency;

    public static string IdFor(string reference)
    {
        ArgumentNullException.ThrowIfNull(reference);
        return ${csString(probes.idPrefix)} + NonAlphanumeric().Replace(reference, string.Empty);
    }

    public static Task ChargeAnswers(string reference, string status) => Stub(GatewayCall.Charge, null, reference, 200, GatewayObject(reference, status, null, null));

    public static Task DoesNotAnswer(GatewayCall call)
    {
        var (method, path) = Routes[call];
        return HttpStubHarness.MappingAsync(method, path, StubResponse.ConnectionFault());
    }

    // gatewayFails (G13): cómo apunta el doble cada llamada a UN cobro (keel-core: GATEWAY_FAILS_TARGETS).
    private static readonly Dictionary<GatewayCall, string> FailTargets = new()
    {
${failTargets}
    };

    // Los 4xx que dejan la acción en duda con esta pasarela (keel-core: IN_DOUBT_ANSWERS).
    private static readonly HashSet<int> InDoubtStatuses = [${failStatuses.join(', ')}];

    public static Task Fails(GatewayCall call, string reference, int status)
    {
        ArgumentNullException.ThrowIfNull(reference);
        if (status is < 500 or > 599 && !InDoubtStatuses.Contains(status))
        {
            throw new ArgumentException(${csString(failMessage[0].replace('gatewayFails', 'GatewayFails'))} + " " + status + " " + ${csString(failMessage[1].replace('gatewayRejects o gatewayDeclines', 'GatewayRejects o GatewayDeclines'))}, nameof(status));
        }
        if (!FailTargets.TryGetValue(call, out var target))
        {
            throw new ArgumentException($"GatewayFails: {call} no es una llamada sobre un cobro", nameof(call));
        }
        var body = JsonNode.Parse(FailureBody(status))!;
        return target switch
        {
            "path" => StubPath(call, IdFor(reference), status, body),
            "body-reference" => Stub(call, null, reference, status, body),
            "body-id" => Stub(call, null, IdFor(reference), status, body),
            _ => Stub(call, reference, null, status, body)
        };
    }

    // El cuerpo del fallo, sin código de rechazo de negocio (keel-core: gatewayFailsBody).
    private static string FailureBody(int status) => status switch
    {
${failBodies}
    };

    public static async Task Reports(string reference, string status)
    {
        if (status == "NOT_FOUND")
        {
            await StubPath(GatewayCall.Status, IdFor(reference), 404, new JsonObject());
            await Stub(GatewayCall.Search, reference, null, 200, new JsonObject { ["data"] = new JsonArray() });
            return;
        }
        if (status == "REFUNDED")
        {
${tracks
  ? `            // Con varias devoluciones por cobro, la consulta del cobro no dice nada de una devolución: la contesta la de la
            // devolución en vuelo.
            throw new ArgumentException("Reports: una devolución se programa con GatewayReportsRefund(referencia, referencia de la devolución, desenlace, importe, lo devuelto antes)", nameof(status));`
  : `            await ReportsRefunded(reference, "10.00");
            return;`}
        }
        await ReportsObject(reference, () => GatewayObject(reference, status, null, null));
    }
${tracks
  ? `
    public static Task ReportsRefund(string reference, string refundReference, string outcome, string amount, string previouslyRefunded)
    {
        ArgumentNullException.ThrowIfNull(refundReference);
        if (refundReference.Contains(${csString(REFUND_KEY_MARKER)}, StringComparison.Ordinal))
        {
            throw new ArgumentException(${csString(refundMistake('GatewayReportsRefund')[0])} + refundReference + ${csString(refundMistake('GatewayReportsRefund')[1])}, nameof(refundReference));
        }
        if (outcome is not ("REFUNDED" or "PENDING" or "FAILED" or "MISSING"))
        {
            throw new ArgumentException($"ReportsRefund: {outcome} no es REFUNDED, PENDING, FAILED ni MISSING", nameof(outcome));
        }
        return RefundsAtGateway(reference, refundReference, outcome, amount, previouslyRefunded);
    }
`
  : `
    public static Task ReportsRefunded(string reference, string refundedTotal) =>
        ReportsObject(reference, () => GatewayObject(reference, "REFUNDED", null, refundedTotal));
`}
    private static async Task ReportsObject(string reference, Func<JsonObject> gatewayObject)
    {
        await StubPath(GatewayCall.Status, IdFor(reference), 200, gatewayObject());
        await Stub(GatewayCall.Search, reference, null, 200, new JsonObject { ["data"] = new JsonArray(gatewayObject()) });
    }

    public static Task CancelFails(string reference, string reason) =>
        StubPath(GatewayCall.Cancel, IdFor(reference), 200, GatewayObject(reference, "FAILED", DeclineFor(reason), null));

    public static Task CaptureFails(string reference, string reason) =>
        StubPath(GatewayCall.Capture, IdFor(reference), 200, GatewayObject(reference, "FAILED", DeclineFor(reason), null));

    public static Task AnswersLate(GatewayCall call, string reference, string status, int delayMs) => call switch
    {
        GatewayCall.Charge => Stub(GatewayCall.Charge, null, reference, 200, GatewayObject(reference, status, null, null), delayMs),
        GatewayCall.Capture or GatewayCall.Cancel => StubPath(call, IdFor(reference), 200, GatewayObject(reference, status, null, null), delayMs),
        GatewayCall.Status => ReportsLate(reference, status, delayMs),
        _ => throw new ArgumentException($"AnswersLate: {call} no devuelve el cobro; usa Charge, Capture, Cancel o Status", nameof(call))
    };

    private static async Task ReportsLate(string reference, string status, int delayMs)
    {
        await StubPath(GatewayCall.Status, IdFor(reference), 200, GatewayObject(reference, status, null, null), delayMs);
        await Stub(GatewayCall.Search, reference, null, 200, new JsonObject { ["data"] = new JsonArray(GatewayObject(reference, status, null, null)) }, delayMs);
    }

    public static Task Captures(string reference) => StubPath(GatewayCall.Capture, IdFor(reference), 200, GatewayObject(reference, "CAPTURED", null, null));

    public static Task Cancels(string reference) => StubPath(GatewayCall.Cancel, IdFor(reference), 200, GatewayObject(reference, "CANCELED", null, null));

    public static async Task ExpiresAuthorization(string reference)
    {
        await StubPath(GatewayCall.Capture, IdFor(reference), 400, ExpiredCapture());
        await Reports(reference, "CANCELED");
    }

    public static Task Rejects(GatewayCall call)
    {
        var (method, path) = Routes[call];
        return HttpStubHarness.MappingAsync(method, path, StubResponse.Ok(400, new JsonObject { ["error"] = new JsonObject { ["code"] = "rejected_by_test" } }.ToJsonString()));
    }

    public static Task SavesPaymentMethod() => SavesCard(${csString(card.brand)}, ${csString(card.last4)}, ${card.expMonth}, ${card.expYear});

    public static async Task SavesCard(string brand, string last4, int expMonth, int expYear)
    {
        var (saveMethod, savePath) = Routes[GatewayCall.SaveMethod];
        var (attachMethod, attachPath) = Routes[GatewayCall.AttachMethod];
        await HttpStubHarness.MappingAsync(saveMethod, savePath, StubResponse.Ok(200, new JsonObject { ["id"] = "cus_keel_test" }.ToJsonString()));
        await HttpStubHarness.MappingAsync(attachMethod, attachPath, StubResponse.Ok(200, ${cardObject}.ToJsonString()));
    }

    // El resumen de la tarjeta sin cada campo (keel-core: incompleteSavedCardResponses), en la forma de la pasarela.
    private static readonly Dictionary<string, string> IncompleteCards = new()
    {
${Object.entries(incompleteSavedCardResponses(gateway.id)).map(([field, body]) => `        [${csString(field)}] = ${csString(JSON.stringify(body))},`).join('\n')}
    };

    public static async Task SavesCardWithout(string field)
    {
        var body = Known(IncompleteCards, field, "Campo del resumen de la tarjeta");
        var (saveMethod, savePath) = Routes[GatewayCall.SaveMethod];
        var (attachMethod, attachPath) = Routes[GatewayCall.AttachMethod];
        await HttpStubHarness.MappingAsync(saveMethod, savePath, StubResponse.Ok(200, new JsonObject { ["id"] = "cus_keel_test" }.ToJsonString()));
        await HttpStubHarness.MappingAsync(attachMethod, attachPath, StubResponse.Ok(200, body));
    }

    public static ${authentication ? 'async ' : ''}Task RequiresAuthenticationToSave()
    {
${authentication
  ? `        var (saveMethod, savePath) = Routes[GatewayCall.SaveMethod];
        var (attachMethod, attachPath) = Routes[GatewayCall.AttachMethod];
        await HttpStubHarness.MappingAsync(saveMethod, savePath, StubResponse.Ok(200, new JsonObject { ["id"] = "cus_keel_test" }.ToJsonString()));
        await HttpStubHarness.MappingAsync(attachMethod, attachPath, StubResponse.Ok(${authentication.status}, ${csString(JSON.stringify(authentication.body))}));`
  : `        throw new NotSupportedException(${csString(`${gateway.id} no pide autenticar al guardar un medio: este escenario no aplica con ella`)});`}
    }

    public static Task<int> CallCount(GatewayCall call)
    {
        var (method, path) = Routes[call];
        return HttpStubHarness.CallCountAsync(method, path);
    }

    public static Task<IReadOnlyList<StubRequest>> Requests(GatewayCall call)
    {
        var (method, path) = Routes[call];
        return HttpStubHarness.RequestsAsync(method, path);
    }

    // ─── Mappings ─────────────────────────────────────────────────────────────

    /// <summary>
    /// Un mapping del doble para una llamada: con <paramref name="bodyContains"/> solo casa la petición cuyo cuerpo lo lleve (la
    /// referencia), con <paramref name="queryContains"/> la que lo lleve en su parámetro de búsqueda.
    /// </summary>
    private static Task Stub(GatewayCall call, string? queryContains, string? bodyContains, int status, JsonNode body, int delayMs = 0)
    {
        var (method, path) = Routes[call];
        return Mapping(method, path, queryContains, bodyContains, status, body, delayMs);
    }

    /// <summary>Igual, sobre la ruta concreta de un id (la de captura, anulación o consulta de ESE cobro).</summary>
    private static Task StubPath(GatewayCall call, string gatewayId, int status, JsonNode body, int delayMs = 0)
    {
        var (method, path) = Routes[call];
        var concrete = path.Replace("(?!search)[^/]+", gatewayId, StringComparison.Ordinal).Replace("[^/]+", gatewayId, StringComparison.Ordinal);
        return Mapping(method, concrete, null, null, status, body, delayMs);
    }

    // Con delayMs > 0, la respuesta llega tarde (fixedDelayMilliseconds de WireMock).
    private static Task Mapping(string method, string pathPattern, string? queryContains, string? bodyContains, int status, JsonNode body, int delayMs = 0)
    {
        var request = new JsonObject { ["method"] = method, ["urlPathPattern"] = pathPattern };
        if (queryContains is not null)
        {
            request["queryParameters"] = new JsonObject { [${csString(probes.calls.SEARCH.query)}] = new JsonObject { ["contains"] = queryContains } };
        }
        if (bodyContains is not null)
        {
            request["bodyPatterns"] = new JsonArray(new JsonObject { ["contains"] = bodyContains });
        }
        return HttpStubHarness.RawMappingAsync(request, HttpStubHarness.Response(status, body.ToJsonString(), delayMs));
    }

    private static string Hmac(string secret, string payload) =>
        Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(payload)));

    private static string Secret(bool forged) => forged ? WebhookSecret + "-falso" : WebhookSecret;

    private static string Now() => DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);

    /// <summary>Un importe decimal ("10.00") en la unidad menor de la moneda del cobro de esa referencia, sin redondear.</summary>
    private static long MinorUnits(string amount, string reference)
    {
        var currency = CurrencyOf(reference);
        var digits = CurrencyDigits[currency];
        var parts = amount.Split('.');
        var fraction = parts.Length > 1 ? parts[1] : string.Empty;
        if (fraction.Length > digits)
        {
            throw new ArgumentException(${csString(amountBefore)} + amount + ${csString(amountMiddle)} + currency, nameof(amount));
        }
        return long.Parse(parts[0] + fraction.PadRight(digits, '0'), CultureInfo.InvariantCulture);
    }

    /// <summary>Un importe decimal ("10") con la escala de la moneda del cobro de esa referencia ("10.00").</summary>
    private static string MajorUnits(string amount, string reference)
    {
        var digits = CurrencyDigits[CurrencyOf(reference)];
        var parts = amount.Split('.');
        return digits == 0 ? parts[0] : parts[0] + "." + (parts.Length > 1 ? parts[1] : string.Empty).PadRight(digits, '0');
    }

    private static T Known<T>(Dictionary<string, T> table, string key, string what) =>
        table.TryGetValue(key, out var value) ? value : throw new ArgumentException($"{what} desconocido: '{key}'. Los hay: {string.Join(", ", table.Keys)}", nameof(key));

    [System.Text.RegularExpressions.GeneratedRegex("[^A-Za-z0-9]")]
    private static partial System.Text.RegularExpressions.Regex NonAlphanumeric();
${specific}
}`;
}

function stripeSpecific(probes, tracks) {
  const translation = gatewayTranslation('stripe');
  const refund = refundTranslation('stripe');
  const statuses = Object.entries(probes.statuses).map(([key, value]) => `        [${csString(key)}] = ${csString(value)},`).join('\n');
  const declines = Object.entries(probes.declines).map(([key, value]) => `        [${csString(key)}] = ${csString(value)},`).join('\n');
  return `
    private static readonly Dictionary<string, string> Statuses = new(StringComparer.Ordinal)
    {
${statuses}
    };

    private static readonly Dictionary<string, string> DeclineCodes = new(StringComparer.Ordinal)
    {
${declines}
    };

    /// <summary>Un PaymentIntent con la forma que lee el adaptador de Stripe.</summary>
    private static JsonObject GatewayObject(string reference, string status, string? declineCode, string? refunded)
    {
        var id = IdFor(reference);
        var intent = new JsonObject
        {
            ["id"] = id,
            ["object"] = "payment_intent",
            ["currency"] = CurrencyOf(reference).ToLowerInvariant(),
            ["status"] = Known(Statuses, status, "Estado"),
            ["metadata"] = new JsonObject { [${csString(translation.referenceKey)}] = reference },
            ["client_secret"] = id + "_secret_test"
        };
        if (status == "ACTION_REQUIRED")
        {
            intent["next_action"] = new JsonObject { ["type"] = "use_stripe_sdk" };
        }
        if (status == "FAILED")
        {
            intent["last_payment_error"] = new JsonObject { ["code"] = "card_declined", ["decline_code"] = declineCode ?? "generic_decline" };
        }
        if (refunded is not null)
        {
            intent["latest_charge"] = new JsonObject { ["amount_refunded"] = MinorUnits(refunded, reference), ["currency"] = CurrencyOf(reference).ToLowerInvariant() };
        }
        return intent;
    }

    /// <summary>
    /// Stripe rechaza un cobro confirmado con un 402 y el PaymentIntent dentro del error. El de autenticación no: un 402
    /// authentication_required es una ACCIÓN del cliente pendiente, así que ese motivo llega como el PaymentIntent fallido.
    /// </summary>
    private static string DeclineFor(string reason) => Known(DeclineCodes, reason, "Motivo");

    public static Task Declines(string reference, string reason)
    {
        var code = DeclineFor(reason);
        var failed = GatewayObject(reference, "FAILED", code, null);
        if (reason == "authenticationFailed")
        {
            return Stub(GatewayCall.Charge, null, reference, 200, failed);
        }
        return Stub(GatewayCall.Charge, null, reference, 402, new JsonObject
        {
            ["error"] = new JsonObject { ["type"] = "card_error", ["code"] = "card_declined", ["decline_code"] = code, ["payment_intent"] = failed }
        });
    }

    /// <summary>Stripe contesta a capturar una autorización caducada con este código, y el adaptador lo lee.</summary>
    private static JsonObject ExpiredCapture() =>
        new() { ["error"] = new JsonObject { ["type"] = "invalid_request_error", ["code"] = ${csString(translation.expiredCaptureMarker)} } };

    public static Task Refunds(string reference, string amount)
    {
        var id = IdFor(reference);
        return Stub(GatewayCall.Refund, null, id, 200, new JsonObject
        {
            ["id"] = "re_" + id,
            ["status"] = "succeeded",
            ["amount"] = MinorUnits(amount, reference),
            ["currency"] = CurrencyOf(reference).ToLowerInvariant(),
            ["payment_intent"] = id
        });
    }

${tracks
  ? `    /// <summary>
    /// Las devoluciones del cobro tal como las lista Stripe (GET /v1/refunds?payment_intent=…), con la referencia de cada una
    /// en su metadata: es lo que lee el RefundStatus del adaptador.
    /// </summary>
    private static Task RefundsAtGateway(string reference, string refundReference, string outcome, string amount, string previouslyRefunded)
    {
        var id = IdFor(reference);
        var refunds = new JsonArray();
        if (MinorUnits(previouslyRefunded, reference) > 0)
        {
            refunds.Add(StripeRefund(id + "_previous", "keel-previous-refund", ${csString(refund.succeeded[0])}, previouslyRefunded, reference));
        }
        if (outcome != "MISSING")
        {
            var status = outcome switch { "REFUNDED" => ${csString(refund.succeeded[0])}, "PENDING" => ${csString(refund.pending[0])}, _ => "failed" };
            refunds.Add(StripeRefund(id + "_" + NonAlphanumeric().Replace(refundReference, string.Empty), refundReference, status, amount, reference));
        }
        var request = new JsonObject
        {
            ["method"] = "GET",
            ["urlPath"] = "/v1/refunds",
            ["queryParameters"] = new JsonObject { ["payment_intent"] = new JsonObject { ["equalTo"] = id } }
        };
        var list = new JsonObject { ["object"] = "list", ["has_more"] = false, ["data"] = refunds };
        return HttpStubHarness.RawMappingAsync(request, HttpStubHarness.Response(200, list.ToJsonString(), 0));
    }

    private static JsonObject StripeRefund(string id, string refundReference, string status, string amount, string reference) => new()
    {
        ["id"] = "re_" + id,
        ["object"] = "refund",
        ["status"] = status,
        ["amount"] = MinorUnits(amount, reference),
        ["currency"] = CurrencyOf(reference).ToLowerInvariant(),
        ["metadata"] = new JsonObject { [${csString(refund.referenceKey)}] = refundReference }
    };

`
  : ''}    /// <summary>Un aviso firmado como Stripe: <c>${probes.notice.signatureHeader}: t=…,v1=HMAC(t.cuerpo)</c>.</summary>
    public static GatewayNotice Notice(string reference, bool forged)
    {
        var id = IdFor(reference);
        var body = new JsonObject
        {
            ["id"] = "evt_" + id,
            ["type"] = "payment_intent.updated",
            ["data"] = new JsonObject { ["object"] = new JsonObject { ["id"] = id, ["object"] = "payment_intent" } }
        }.ToJsonString();
        var t = Now();
        return new GatewayNotice(NoticePath, body, new Dictionary<string, string> { [${csString(probes.notice.signatureHeader)}] = $"t={t},v1={Hmac(Secret(forged), t + "." + body)}" });
    }`;
}

function mercadopagoSpecific(probes, tracks) {
  const translation = gatewayTranslation('mercadopago');
  const refund = refundTranslation('mercadopago');
  const statuses = Object.entries(probes.statuses)
    .map(([key, [status, detail]]) => `        [${csString(key)}] = (${csString(status)}, ${csString(detail)}),`)
    .join('\n');
  const declines = Object.entries(probes.declines).map(([key, value]) => `        [${csString(key)}] = ${csString(value)},`).join('\n');
  return `
    private static readonly Dictionary<string, (string Status, string Detail)> Statuses = new(StringComparer.Ordinal)
    {
${statuses}
    };

    private static readonly Dictionary<string, string> DeclineDetails = new(StringComparer.Ordinal)
    {
${declines}
    };

    /// <summary>Una order con la forma que lee el adaptador de MercadoPago.</summary>
    private static JsonObject GatewayObject(string reference, string status, string? detail, string? refunded)
    {
        var id = IdFor(reference);
        var (state, defaultDetail) = Known(Statuses, status, "Estado");
        var statusDetail = detail ?? defaultDetail;
        var transactions = new JsonObject
        {
            ["payments"] = new JsonArray(new JsonObject
            {
                ["id"] = "PAY" + id,
                ["status_detail"] = statusDetail,
                ["payment_method"] = new JsonObject { ["type"] = "credit_card", ["url"] = "https://pasarela.test/3ds/" + id }
            })
        };
        if (refunded is not null)
        {
            transactions["refunds"] = new JsonArray(MercadopagoRefund(id + "-new", ${csString(refund.succeeded[0])}, refunded, reference));
        }
        return new JsonObject
        {
            ["id"] = id,
            ["status"] = state,
            ["status_detail"] = statusDetail,
            [${csString(translation.referenceKey)}] = reference,
            ["currency"] = CurrencyOf(reference),
            ["transactions"] = transactions
        };
    }

    /// <summary>Una devolución de la order con la forma que leen el adaptador y su RefundStatus: id, importe y estado.</summary>
    private static JsonObject MercadopagoRefund(string id, string status, string amount, string reference) =>
        new() { ["id"] = "REF" + id, ["status"] = status, ["amount"] = MajorUnits(amount, reference) };
${tracks
  ? `
    /// <summary>
    /// La order con sus devoluciones: MercadoPago no guarda referencia propia en una devolución, así que RefundStatus la
    /// localiza por lo procesado por encima de lo que el registro ya cuenta como devuelto.
    /// </summary>
    private static Task RefundsAtGateway(string reference, string refundReference, string outcome, string amount, string previouslyRefunded)
    {
        var id = IdFor(reference);
        return ReportsObject(reference, () =>
        {
            var refunds = new JsonArray();
            if (MinorOf(previouslyRefunded) > 0)
            {
                refunds.Add(MercadopagoRefund(id + "-previous", ${csString(refund.succeeded[0])}, previouslyRefunded, reference));
            }
            if (outcome != "MISSING")
            {
                var status = outcome switch { "REFUNDED" => ${csString(refund.succeeded[0])}, "PENDING" => ${csString(refund.pending[0])}, _ => "failed" };
                refunds.Add(MercadopagoRefund(id + "-" + NonAlphanumeric().Replace(refundReference, string.Empty), status, amount, reference));
            }
            var order = GatewayObject(reference, "CAPTURED", null, null);
            order["transactions"]!["refunds"] = refunds;
            return order;
        });
    }

    private static decimal MinorOf(string amount) => decimal.Parse(amount, NumberStyles.Number, CultureInfo.InvariantCulture);
`
  : ''}
    private static string DeclineFor(string reason) => Known(DeclineDetails, reason, "Motivo");

    public static Task Declines(string reference, string reason) =>
        Stub(GatewayCall.Charge, null, reference, 200, GatewayObject(reference, "FAILED", DeclineFor(reason), null));

    /// <summary>MercadoPago no documenta un código para la captura caducada: el adaptador consulta el estado.</summary>
    private static JsonObject ExpiredCapture() => new() { ["errors"] = new JsonArray(new JsonObject { ["code"] = "order_expired" }) };

    /// <summary>
    /// Programa también la consulta de la order (capturada), porque una devolución parcial la lee antes para nombrar la
    /// transacción.
    /// </summary>
    public static async Task Refunds(string reference, string amount)
    {
        await StubPath(GatewayCall.Status, IdFor(reference), 200, GatewayObject(reference, "CAPTURED", null, null));
        await StubPath(GatewayCall.Refund, IdFor(reference), 200, GatewayObject(reference, "REFUNDED", null, amount));
    }

    /// <summary>
    /// Un aviso firmado como MercadoPago: la firma es del manifiesto <c>id:&lt;data.id&gt;;request-id:&lt;x-request-id&gt;;ts:&lt;ts&gt;;</c>,
    /// no del cuerpo, y el id viaja en la query.
    /// </summary>
    public static GatewayNotice Notice(string reference, bool forged)
    {
        var id = IdFor(reference);
        var requestId = Guid.NewGuid().ToString();
        var ts = Now();
        var manifest = $"id:{id.ToLowerInvariant()};request-id:{requestId};ts:{ts};";
        var body = new JsonObject { ["action"] = "order.updated", ["type"] = "order", ["data"] = new JsonObject { ["id"] = id } }.ToJsonString();
        return new GatewayNotice(
            $"{NoticePath}?${translation.notice.dataIdQuery}={id}&type=order",
            body,
            new Dictionary<string, string>
            {
                [${csString(probes.notice.signatureHeader)}] = $"ts={ts},v1={Hmac(Secret(forged), manifest)}",
                [${csString(translation.notice.requestIdHeader)}] = requestId
            });
    }`;
}
