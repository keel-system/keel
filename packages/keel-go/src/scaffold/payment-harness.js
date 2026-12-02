// La pasarela de pago de prueba en el arnés de keel-go (incremento 13c): una API NEUTRA —los mismos helpers con cualquier
// pasarela, y los mismos nombres que el AbstractFlowIT de keel-spring, el payment-gateway.ts de keel-nest y el
// `Support/PaymentGateway.cs` de keel-dotnet, como métodos del `*Scenario`— para que los escenarios se traduzcan a pruebas
// una sola vez, igual que el diseño se escribe una sola vez. Por debajo, cada helper programa el WireMock de infra/ con la
// forma de la pasarela elegida (keel-core/gen/payment-probes.js) sobre los helpers de http_stub_test.go, y firma los
// avisos como los firmaría ella.
//
// No es un doble dentro del proceso: el servidor habla HTTP con WireMock por el mismo socket que con la pasarela real, con
// el mismo adaptador. Lo que se mide es el servidor. Lo que el stub ENTIENDE de lo que se programa aquí, y que lo que
// devuelve es lo que lee el adaptador emitido, lo mide `npm run stub-check` (scripts/probes/payment_probe_test.go).

import { DEFAULT_SAVED_CARD, GATEWAY_FAILS_TARGETS, REFUND_KEY_MARKER, gatewayAmountMessage, gatewayCurrencyMessage, gatewayCurrencyRows, gatewayFailsBody, gatewayFailsMessage, gatewayFailsStatuses, REFUND_REFERENCE_DOC_LINES, incompleteSavedCardResponses, paymentProbesFor, refundReferenceMessage, saveAuthenticationRejection, savedCardResponse } from '@keel-system/keel-core/gen/payment-probes';
/** Las dos mitades del rechazo de G7 alrededor del valor recibido (refundReferenceMessage de keel-core). */
const refundMistake = (helper) => refundReferenceMessage(helper, '\u0000').split('\u0000');

import { PAYMENT_NOTICE_PATH, PAYMENT_TEST_SECRETS, gatewayTranslation, refundTranslation, tracksRefundInFlight } from '@keel-system/keel-core/gen/payment-gateways';
import { paymentTestCurrency } from '@keel-system/keel-core/gen/payments-config';
import { HTTP_STUB_ENDPOINTS } from '@keel-system/keel-core/gen/http-stub-probes';
import { alignRows, goString, keyedLiteral } from '../lib/go-source.js';

/** El archivo del arnés en tests/integration. */
export const PAYMENT_HARNESS_FILE = 'payment_gateway_test.go';

export const PAYMENT_HARNESS_IMPORTS = ['crypto/hmac', 'crypto/rand', 'crypto/sha256', 'encoding/hex', 'fmt', 'net/http', 'slices', 'strconv', 'strings', 'sync', 'time'];

export function usesPaymentHarness(model) {
  return Boolean(model.payments);
}

/** La constante Go de una llamada a la pasarela (`SAVE_METHOD` → `CallSaveMethod`). */
export const gatewayCallConstant = (call) => `Call${call.toLowerCase().replace(/(^|_)([a-z])/g, (_, __, letter) => letter.toUpperCase())}`;

/** El cuerpo de tests/integration/payment_gateway_test.go, o null sin capa payments. */
export function paymentHarnessBody(model) {
  if (!usesPaymentHarness(model)) return null;
  const gateway = model.payments.gateway;
  const probes = paymentProbesFor(gateway.id);
  const currency = paymentTestCurrency(model);
  // gatewayCurrency (G15): la tabla de keel-core entera, y los mensajes partidos donde va el valor.
  const currencyRows = gatewayCurrencyRows(10)
    .map((row) => `\t${row.map(([code, digits]) => `${goString(code)}: ${digits},`).join(' ')}`)
    .join('\n');
  const [unknownBefore, unknownAfter] = gatewayCurrencyMessage('\u0000').split('\u0000');
  const [amountBefore, amountMiddle] = gatewayAmountMessage('\u0000', '\u0001').split(/\u0000|\u0001/);
  const calls = Object.entries(probes.calls);
  const constants = alignRows(calls.map(([call]) => ({ indent: '\t', cells: [gatewayCallConstant(call), `GatewayCall = ${goString(call)}`] }))).join('\n');
  const routes = keyedLiteral(calls.map(([call, route]) => [gatewayCallConstant(call), `{${goString(route.method)}, ${goString(route.path)}}`])).join('\n');
  // gatewayFails (G13): a qué apunta cada llamada de un cobro, los 4xx que dejan la acción en duda y el cuerpo de cada uno.
  const failTargets = keyedLiteral(Object.entries(GATEWAY_FAILS_TARGETS[gateway.id]).map(([call, target]) => [gatewayCallConstant(call), goString(target)])).join('\n');
  const failStatuses = gatewayFailsStatuses(gateway.id);
  const failCases = failStatuses.map((status) => `\tcase ${status}:\n\t\treturn ${goLiteral(gatewayFailsBody(gateway.id, status), {})}`).join('\n');
  const failMessage = gatewayFailsMessage(gateway.id, 0).replace('gatewayFails', 'GatewayFails').replace('gatewayRejects o gatewayDeclines', 'GatewayRejects o GatewayDeclines').split(' 0 ');
  const tracks = tracksRefundInFlight(model.payments);
  const specific = gateway.id === 'stripe' ? stripeSpecific(probes, tracks) : mercadopagoSpecific(probes, tracks);
  // La respuesta de guardar con el resumen en las rutas que lee el adaptador (keel-core: savedCardResponse), la MISMA que
  // escriben los arneses de los otros tres; y el 4xx de la autenticación al guardar, si la pasarela lo pide.
  const placeholders = { '@B@': 'brand', '@L@': 'last4', '-71': 'expMonth', '-72': 'expYear' };
  const cardObject = goLiteral(savedCardResponse(gateway.id, { brand: '@B@', last4: '@L@', expMonth: -71, expYear: -72 }), placeholders);
  const authentication = saveAuthenticationRejection(gateway.id);
  const card = DEFAULT_SAVED_CARD;
  return String.raw`
// La pasarela de pago de prueba (capa payments, ${gateway.label}) es el WireMock de infra/docker-compose.yaml hablando el
// protocolo de la pasarela elegida, al que apunta payments.gateway.base-url en el perfil local. La API es NEUTRA —los
// mismos helpers con cualquier pasarela, porque los escenarios no nombran ninguna— y la pasarela de prueba NO tiene
// respuesta por defecto: lo que un escenario no programa en su Given, el stub lo contesta con un 404.

// GatewayCall es una de las llamadas que el servidor le hace a la pasarela de pago.
type GatewayCall string

// Las llamadas a la pasarela.
const (
${constants}
)

// gatewayRoute es el método y la ruta (regex sobre el path, como en StubFor) de una llamada.
type gatewayRoute struct {
	method string
	path   string
}

var gatewayRoutes = map[GatewayCall]gatewayRoute{
${routes}
}

// GatewayNotice es un aviso de la pasarela ya firmado: la ruta (con su query), el cuerpo tal cual viaja y las cabeceras.
type GatewayNotice struct {
	Path   string
	Body   string
	Header http.Header
}

const (
	// paymentWebhookSecret es el secreto con el que el perfil local verifica los avisos (config/parameters/local/payments.yaml).
	paymentWebhookSecret = ${goString(PAYMENT_TEST_SECRETS.webhookSecret)}
	// paymentNoticePath es la ruta del aviso en el servidor.
	paymentNoticePath = ${goString(PAYMENT_NOTICE_PATH)}
	// paymentCurrency es la moneda de los escenarios (el testValue del parámetro de despliegue, o EUR): la de un cobro sin
	// GatewayCurrency.
	paymentCurrency = ${goString(currency)}
)

// gatewayCurrencyDigits son los decimales de la unidad menor de cada moneda vigente (la tabla de keel-core, ISO 4217).
var gatewayCurrencyDigits = map[string]int{
${currencyRows}
}

// gatewayCurrencyByReference es la moneda de cada cobro que no habla la de los escenarios, por referencia (GatewayCurrency).
var gatewayCurrencyByReference sync.Map

// GatewayCurrency dice que el cobro de esa referencia es en esa moneda (el código ISO 4217 que pone el escenario: "KWD",
// "JPY"): el doble habla de sus importes en la unidad menor de ESA moneda y la nombra en sus respuestas, que es de donde
// el servidor la lee. Llámalo antes de programar el cobro. Sin él, la de los escenarios (${currency}). Un código que no es
// vigente para la prueba.
func (s *Scenario) GatewayCurrency(reference, currency string) {
	s.Helper()
	if err := useGatewayCurrency(reference, currency); err != nil {
		s.Fatal(err)
	}
}

func useGatewayCurrency(reference, currency string) error {
	if _, ok := gatewayCurrencyDigits[currency]; !ok {
		return fmt.Errorf(${goString(`${unknownBefore}%s${unknownAfter}`)}, currency)
	}
	gatewayCurrencyByReference.Store(reference, currency)
	return nil
}

// gatewayCurrencyOf es la moneda del cobro de esa referencia.
func gatewayCurrencyOf(reference string) string {
	if currency, ok := gatewayCurrencyByReference.Load(reference); ok {
		return currency.(string)
	}
	return paymentCurrency
}

// GatewayIDFor es el id que la pasarela de prueba asigna al cobro de esa referencia. Es determinista para que el
// escenario pueda nombrarlo antes de pedir el cobro (para un aviso, por ejemplo).
func (s *Scenario) GatewayIDFor(reference string) string {
	return gatewayIDFor(reference)
}

// GatewayAuthorizes hace que el siguiente cobro con esa referencia quede autorizado (importe retenido).
func (s *Scenario) GatewayAuthorizes(reference string) {
	s.Helper()
	s.gatewayAnswers(reference, "AUTHORIZED")
}

// GatewayCharges hace que el siguiente cobro con esa referencia quede cobrado en el acto.
func (s *Scenario) GatewayCharges(reference string) {
	s.Helper()
	s.gatewayAnswers(reference, "CAPTURED")
}

// GatewayRequiresAction hace que el siguiente cobro con esa referencia exija que el cliente se autentique (3DS).
func (s *Scenario) GatewayRequiresAction(reference string) {
	s.Helper()
	s.gatewayAnswers(reference, "ACTION_REQUIRED")
}

// GatewayDeclines hace que el siguiente cobro con esa referencia se rechace, con un motivo del vocabulario neutro
// (declined, insufficientFunds, expiredCard, authenticationFailed, fraudSuspected, invalidPaymentMethod,
// processingError).
func (s *Scenario) GatewayDeclines(reference, reason string) {
	s.Helper()
	if err := s.gatewayDeclines(reference, reason); err != nil {
		s.Fatal(err)
	}
}

// GatewayDoesNotAnswer hace que la pasarela no conteste a esa llamada: corta la conexión. La acción queda EN DUDA.
func (s *Scenario) GatewayDoesNotAnswer(call GatewayCall) {
	s.Helper()
	route := s.gatewayRoute(call)
	s.StubConnectionFault(route.method, route.path)
}

// GatewayFails hace que la pasarela FALLE a esa llamada del cobro de esa referencia con ese status: un 5xx, o un 4xx que
// la pasarela usa para «no se sabe» (${failStatuses.join(', ')}), sin código de rechazo de negocio. La acción queda EN DUDA,
// como con GatewayDoesNotAnswer, pero con respuesta. Un status que la pasarela usa como respuesta (un 400, un 402) para el
// escenario: para un rechazo, GatewayRejects o GatewayDeclines. Vale para CallCharge, CallCapture, CallCancel, CallRefund,
// CallStatus y CallSearch.
func (s *Scenario) GatewayFails(call GatewayCall, reference string, status int) {
	s.Helper()
	if (status < 500 || status > 599) && !slices.Contains(gatewayInDoubtStatuses, status) {
		s.Fatalf(${goString(`${failMessage[0]} %d ${failMessage[1]}`)}, status)
	}
	body := gatewayFailureBody(status)
	switch gatewayFailTargets[call] {
	case "path":
		s.gatewayStubPath(call, gatewayIDFor(reference), status, body)
	case "body-reference":
		s.gatewayStub(call, "", reference, status, body)
	case "body-id":
		s.gatewayStub(call, "", gatewayIDFor(reference), status, body)
	case "query-reference":
		s.gatewayStub(call, reference, "", status, body)
	default:
		s.Fatalf("GatewayFails: %q no es una llamada sobre un cobro", call)
	}
}

// gatewayFailTargets es cómo apunta el doble cada llamada a UN cobro (keel-core: GATEWAY_FAILS_TARGETS).
var gatewayFailTargets = map[GatewayCall]string{
${failTargets}
}

// gatewayInDoubtStatuses son los 4xx que dejan la acción en duda con esta pasarela (keel-core: IN_DOUBT_ANSWERS).
var gatewayInDoubtStatuses = []int{${failStatuses.join(', ')}}

// gatewayFailureBody es el cuerpo del fallo, sin código de rechazo de negocio (keel-core: gatewayFailsBody).
func gatewayFailureBody(status int) any {
	switch status {
${failCases}
	default:
		return ${goLiteral(gatewayFailsBody(gateway.id, 500), {})}
	}
}

// GatewayReports programa lo que responde la pasarela cuando se le pregunta por el cobro de esa referencia, por su id y
// por la referencia. Con "NOT_FOUND" no lo conoce: la petición no le llegó nunca.
func (s *Scenario) GatewayReports(reference, status string) {
	s.Helper()
	if status == "NOT_FOUND" {
		s.gatewayStubPath(CallStatus, gatewayIDFor(reference), 404, map[string]any{})
		s.gatewayStub(CallSearch, reference, "", 200, map[string]any{"data": []any{}})
		return
	}
${tracks
  ? `	if status == "REFUNDED" {
		// Con varias devoluciones por cobro, la consulta del cobro no dice nada de una devolución: la contesta la de la
		// devolución en vuelo.
		s.Fatal("GatewayReports: una devolución se programa con GatewayReportsRefund(referencia, referencia de la devolución, desenlace, importe, lo devuelto antes)")
	}
	object := s.gatewayObject(reference, status, "", "")`
  : `	refunded := ""
	if status == "REFUNDED" {
		refunded = "10.00"
	}
	object := s.gatewayObject(reference, status, "", refunded)`}
	s.gatewayStubPath(CallStatus, gatewayIDFor(reference), 200, object)
	s.gatewayStub(CallSearch, reference, "", 200, map[string]any{"data": []any{object}})
}

// GatewayCaptures hace que la pasarela capture el cobro de esa referencia en el acto.
func (s *Scenario) GatewayCaptures(reference string) {
	s.Helper()
	s.gatewayStubPath(CallCapture, gatewayIDFor(reference), 200, s.gatewayObject(reference, "CAPTURED", "", ""))
}

// GatewayCancels hace que la pasarela anule la autorización del cobro de esa referencia en el acto.
func (s *Scenario) GatewayCancels(reference string) {
	s.Helper()
	s.gatewayStubPath(CallCancel, gatewayIDFor(reference), 200, s.gatewayObject(reference, "CANCELED", "", ""))
}

// GatewayExpiresAuthorization hace que la autorización del cobro de esa referencia haya caducado antes de capturarse:
// la captura se rechaza y, preguntada, la pasarela lo da por anulado. Es el desenlace que la pasarela impone sola
// pasado su plazo (unos días), y ningún escenario puede esperarlo.
func (s *Scenario) GatewayExpiresAuthorization(reference string) {
	s.Helper()
	s.gatewayStubPath(CallCapture, gatewayIDFor(reference), 400, expiredCapture())
	s.GatewayReports(reference, "CANCELED")
}

// GatewayRejects hace que la pasarela rechace esa llamada (4xx): la acción no se hizo. Tras rechazar una captura, una
// anulación o una devolución, el servidor le PREGUNTA a la pasarela el estado real del cobro (el rechazo no lo dice):
// programa también s.GatewayReports(referencia, "AUTHORIZED") —o "CAPTURED" para una devolución—. Sin él la consulta no
// lo encuentra (NOT_FOUND), y un rechazo no se distingue de un cobro que la pasarela no conoce.
func (s *Scenario) GatewayRejects(call GatewayCall) {
	s.Helper()
	route := s.gatewayRoute(call)
	s.StubFor(route.method, route.path, 400, map[string]any{"error": map[string]any{"code": "rejected_by_test"}})
}

// GatewaySavesPaymentMethod hace que la pasarela guarde el medio de pago que se le pase, con una tarjeta ${card.brand}
// terminada en ${card.last4} (${card.expMonth}/${card.expYear}).
func (s *Scenario) GatewaySavesPaymentMethod() {
	s.Helper()
	s.GatewaySavesCard(${goString(card.brand)}, ${goString(card.last4)}, ${card.expMonth}, ${card.expYear})
}

// GatewaySavesCard hace que la pasarela guarde el medio con ESTE resumen de tarjeta: lo que un escenario afirma en la
// respuesta o en la ficha del medio guardado (savePaymentMethod.cardDetails).
func (s *Scenario) GatewaySavesCard(brand, last4 string, expMonth, expYear int) {
	s.Helper()
	save, attach := s.gatewayRoute(CallSaveMethod), s.gatewayRoute(CallAttachMethod)
	s.StubFor(save.method, save.path, 200, map[string]any{"id": "cus_keel_test"})
	s.StubFor(attach.method, attach.path, 200, ${cardObject})
}

// gatewayIncompleteCards es el resumen de la tarjeta sin cada campo (keel-core: incompleteSavedCardResponses), en la forma
// de la pasarela.
var gatewayIncompleteCards = map[string]map[string]any{
${keyedLiteral(Object.entries(incompleteSavedCardResponses(gateway.id)).map(([field, body]) => [goString(field), goLiteral(body, {}).replace(/^map\[string\]any/, '')])).join('\n')}
}

// GatewaySavesCardWithout hace que la pasarela ACEPTE el medio, pero con un resumen de tarjeta sin ese campo ("brand",
// "last4", "expMonth" o "expYear"): la tarjeta ${card.brand} terminada en ${card.last4} (${card.expMonth}/${card.expYear}) sin él. Es el escenario «la
// pasarela acepta pero el resumen viene incompleto»: no escribas ese stub a mano.
func (s *Scenario) GatewaySavesCardWithout(field string) {
	s.Helper()
	body, known := gatewayIncompleteCards[field]
	if !known {
		s.Fatalf("GatewaySavesCardWithout: campo %q desconocido (brand, last4, expMonth o expYear)", field)
	}
	save, attach := s.gatewayRoute(CallSaveMethod), s.gatewayRoute(CallAttachMethod)
	s.StubFor(save.method, save.path, 200, map[string]any{"id": "cus_keel_test"})
	s.StubFor(attach.method, attach.path, 200, body)
}

// GatewayRequiresAuthenticationToSave hace que la pasarela exija autenticar al cliente (3DS) para guardar la tarjeta.${authentication ? '' : `
// ${gateway.label} no lo pide al guardar (la autenticación es del cobro): un escenario que lo use no se puede ejecutar con
// ella, y el helper lo dice en vez de programar otra cosa.`}
func (s *Scenario) GatewayRequiresAuthenticationToSave() {
	s.Helper()
${authentication
  ? `	save, attach := s.gatewayRoute(CallSaveMethod), s.gatewayRoute(CallAttachMethod)
	s.StubFor(save.method, save.path, 200, map[string]any{"id": "cus_keel_test"})
	s.StubFor(attach.method, attach.path, ${authentication.status}, ${goLiteral(authentication.body, {})})`
  : `	s.Fatal(${goString(`${gateway.id} no pide autenticar al guardar un medio: este escenario no aplica con ella`)})`}
}

${tracks
  ? `// GatewayReportsRefund programa lo que la pasarela dice de UNA devolución del cobro de esa referencia, la de refundReference,
// cuando el servidor le pregunta por ella (una devolución cuya respuesta no llegó y el barrido resuelve consultando):
// "REFUNDED" (se completó por amount), "PENDING" (la sigue procesando), "FAILED" (la rechazó) o "MISSING" (no le llegó
// nunca; amount no se usa). previouslyRefunded es lo que la pasarela ya había devuelto del cobro en devoluciones ANTERIORES,
// ya registradas ("0" si es la primera): es lo que distingue el importe de ESTA devolución del acumulado (corrida
// payment-spring).
${REFUND_REFERENCE_DOC_LINES.map((line) => `// ${line}`).join('\n')}
func (s *Scenario) GatewayReportsRefund(reference, refundReference, outcome, amount, previouslyRefunded string) {
	s.Helper()
	if strings.Contains(refundReference, ${goString(REFUND_KEY_MARKER)}) {
		s.Fatal(${goString(refundMistake('GatewayReportsRefund')[0])} + refundReference + ${goString(refundMistake('GatewayReportsRefund')[1])})
	}
	switch outcome {
	case "REFUNDED", "PENDING", "FAILED", "MISSING":
	default:
		s.Fatalf("GatewayReportsRefund: %s no es REFUNDED, PENDING, FAILED ni MISSING", outcome)
	}
	if err := s.gatewayRefundsAtGateway(reference, refundReference, outcome, amount, previouslyRefunded); err != nil {
		s.Fatal(err)
	}
}

// gatewayRefundStatus es el estado de una devolución en la pasarela para el desenlace que pide el escenario.
func gatewayRefundStatus(outcome string) string {
	switch outcome {
	case "REFUNDED":
		return gatewayRefundSucceeded
	case "PENDING":
		return gatewayRefundPending
	}
	return "failed"
}`
  : `// GatewayReportsRefunded programa que, preguntada por el cobro de esa referencia, la pasarela lo dé por devuelto con ESE
// total ("7.50"): lo que mide un escenario de devolución parcial, o una devolución cuya respuesta no llegó y el barrido
// resuelve consultando.
func (s *Scenario) GatewayReportsRefunded(reference, refundedTotal string) {
	s.Helper()
	object := s.gatewayObject(reference, "REFUNDED", "", refundedTotal)
	s.gatewayStubPath(CallStatus, gatewayIDFor(reference), 200, object)
	s.gatewayStub(CallSearch, reference, "", 200, map[string]any{"data": []any{object}})
}`}

// GatewayCancelFails hace que la anulación del cobro de esa referencia vuelva como un cobro FALLIDO con un motivo del
// vocabulario neutro (la del 3DS que el cliente no completó es "authenticationFailed"): el desenlace no es la anulación
// sino el fallo.
func (s *Scenario) GatewayCancelFails(reference, reason string) {
	s.Helper()
	decline, err := gatewayDeclineFor(reason)
	if err != nil {
		s.Fatal(err)
	}
	s.gatewayStubPath(CallCancel, gatewayIDFor(reference), 200, s.gatewayObject(reference, "FAILED", decline, ""))
}

// GatewayCaptureFails hace que la captura del cobro de esa referencia vuelva como un cobro FALLIDO con un motivo del
// vocabulario neutro: la pasarela contesta (no es un rechazo con su 4xx ni una acción en duda) y lo que contesta es que
// falló. Qué hace el servicio con eso lo dice el diseño.
func (s *Scenario) GatewayCaptureFails(reference, reason string) {
	s.Helper()
	decline, err := gatewayDeclineFor(reason)
	if err != nil {
		s.Fatal(err)
	}
	s.gatewayStubPath(CallCapture, gatewayIDFor(reference), 200, s.gatewayObject(reference, "FAILED", decline, ""))
}

// GatewayAnswersLate hace que la pasarela RETENGA su respuesta a esa llamada durante delay y después conteste con el cobro
// en ese estado: lo que hace escribible un escenario en el que el aviso llega ANTES que la respuesta (envía el aviso sin
// esperar a la petición). Vale para CallCharge, CallCapture y CallCancel, y para CallStatus: la consulta por el id y la
// búsqueda por la referencia (lo que programa GatewayReports), retenidas; así un aviso enviado a la vez que la acción
// (ExchangeAll) se aplica con la acción ya en vuelo si la acción se retiene más que la consulta. El retardo tiene que
// quedar por debajo del read-timeout del cliente de la pasarela (payments.gateway.read-timeout), o la acción quedará en
// duda.
func (s *Scenario) GatewayAnswersLate(call GatewayCall, reference, status string, delay time.Duration) {
	s.Helper()
	object := s.gatewayObject(reference, status, "", "")
	switch call {
	case CallCharge:
		route := s.gatewayRoute(call)
		s.gatewayMappingDelayed(route.method, route.path, "", reference, 200, object, delay)
	case CallCapture, CallCancel:
		route := s.gatewayRoute(call)
		concrete := strings.ReplaceAll(strings.ReplaceAll(route.path, "(?!search)[^/]+", gatewayIDFor(reference)), "[^/]+", gatewayIDFor(reference))
		s.gatewayMappingDelayed(route.method, concrete, "", "", 200, object, delay)
	case CallStatus:
		route := s.gatewayRoute(call)
		concrete := strings.ReplaceAll(strings.ReplaceAll(route.path, "(?!search)[^/]+", gatewayIDFor(reference)), "[^/]+", gatewayIDFor(reference))
		s.gatewayMappingDelayed(route.method, concrete, "", "", 200, object, delay)
		search := s.gatewayRoute(CallSearch)
		s.gatewayMappingDelayed(search.method, search.path, reference, "", 200, map[string]any{"data": []any{object}}, delay)
	default:
		s.Fatalf("GatewayAnswersLate: %s no devuelve el cobro; usa CallCharge, CallCapture, CallCancel o CallStatus", call)
	}
}

// GatewayRefunds hace que la devolución del cobro de esa referencia se complete por ese importe ("5.00").
func (s *Scenario) GatewayRefunds(reference, amount string) {
	s.Helper()
	if err := s.gatewayRefunds(reference, amount); err != nil {
		s.Fatal(err)
	}
}

// GatewayCallCount es cuántas veces llamó el servidor a la pasarela por esa llamada.
func (s *Scenario) GatewayCallCount(call GatewayCall) int {
	s.Helper()
	route := s.gatewayRoute(call)
	return s.StubCallCount(route.method, route.path)
}

// GatewayRequests son las peticiones que recibió la pasarela por esa llamada (para afirmar cabeceras y cuerpos).
func (s *Scenario) GatewayRequests(call GatewayCall) []StubRequest {
	s.Helper()
	route := s.gatewayRoute(call)
	return s.StubRequests(route.method, route.path)
}

// SendGatewayNotice hace que la pasarela avise de que algo cambió en el cobro de esa referencia, firmado como lo firma
// ella. El servidor no se fía del aviso: le pregunta el estado a la pasarela (programa antes lo que responde con
// s.GatewayReports).
func (s *Scenario) SendGatewayNotice(reference string) *Response {
	s.Helper()
	notice := gatewayNotice(reference, false)
	return s.Post(notice.Path, notice.Body, notice.Header)
}

// SendForgedGatewayNotice manda un aviso con la firma ALTERADA: el servidor tiene que rechazarlo (401) sin consultar
// nada.
func (s *Scenario) SendForgedGatewayNotice(reference string) *Response {
	s.Helper()
	notice := gatewayNotice(reference, true)
	return s.Post(notice.Path, notice.Body, notice.Header)
}

// ─── Lo que hay debajo de los helpers ────────────────────────────────────────────────────────────

func gatewayIDFor(reference string) string {
	return ${goString(probes.idPrefix)} + strings.Map(func(r rune) rune {
		if ('a' <= r && r <= 'z') || ('A' <= r && r <= 'Z') || ('0' <= r && r <= '9') {
			return r
		}
		return -1
	}, reference)
}

func (s *Scenario) gatewayRoute(call GatewayCall) gatewayRoute {
	s.Helper()
	route, ok := gatewayRoutes[call]
	if !ok {
		s.Fatalf("llamada a la pasarela desconocida: %q", call)
	}
	return route
}

func (s *Scenario) gatewayAnswers(reference, status string) {
	s.Helper()
	s.gatewayStub(CallCharge, "", reference, 200, s.gatewayObject(reference, status, "", ""))
}

func (s *Scenario) gatewayObject(reference, status, detail, refunded string) map[string]any {
	s.Helper()
	object, err := gatewayObject(reference, status, detail, refunded)
	if err != nil {
		s.Fatal(err)
	}
	return object
}

// gatewayStub programa una llamada: con bodyContains solo casa la petición cuyo cuerpo lo lleve (la referencia), con
// queryContains la que lo lleve en su parámetro de búsqueda. Así conviven varios cobros en el mismo flujo.
func (s *Scenario) gatewayStub(call GatewayCall, queryContains, bodyContains string, status int, body any) {
	s.Helper()
	route := s.gatewayRoute(call)
	s.gatewayMapping(route.method, route.path, queryContains, bodyContains, status, body)
}

// gatewayStubPath programa la ruta concreta de un id (la de captura, anulación o consulta de ESE cobro).
func (s *Scenario) gatewayStubPath(call GatewayCall, gatewayID string, status int, body any) {
	s.Helper()
	route := s.gatewayRoute(call)
	concrete := strings.ReplaceAll(strings.ReplaceAll(route.path, "(?!search)[^/]+", gatewayID), "[^/]+", gatewayID)
	s.gatewayMapping(route.method, concrete, "", "", status, body)
}

func (s *Scenario) gatewayMapping(method, pathPattern, queryContains, bodyContains string, status int, body any) {
	s.Helper()
	s.gatewayMappingDelayed(method, pathPattern, queryContains, bodyContains, status, body, 0)
}

// gatewayMappingDelayed es gatewayMapping con la respuesta retenida delay (fixedDelayMilliseconds de WireMock).
func (s *Scenario) gatewayMappingDelayed(method, pathPattern, queryContains, bodyContains string, status int, body any, delay time.Duration) {
	s.Helper()
	request := stubCriterion(method, pathPattern)
	if queryContains != "" {
		request["queryParameters"] = map[string]any{${goString(probes.calls.SEARCH.query)}: map[string]any{"contains": queryContains}}
	}
	if bodyContains != "" {
		request["bodyPatterns"] = []any{map[string]any{"contains": bodyContains}}
	}
	response := RespondOK(status, body)
	if delay > 0 {
		response = RespondDelayed(status, body, delay)
	}
	wire, err := response.wire()
	if err != nil {
		s.Fatal(err)
	}
	if _, err := stubAdmin(s.Context(), ${goString(HTTP_STUB_ENDPOINTS.mappings)}, map[string]any{"request": request, "response": wire}); err != nil {
		s.Fatal(err)
	}
}

func gatewayHMAC(secret, payload string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payload))
	return hex.EncodeToString(mac.Sum(nil))
}

func gatewaySecret(forged bool) string {
	if forged {
		return paymentWebhookSecret + "-falso"
	}
	return paymentWebhookSecret
}

func gatewayNow() string {
	return strconv.FormatInt(time.Now().Unix(), 10)
}

// minorUnits es un importe decimal ("10.00") en la unidad menor de la moneda del cobro de esa referencia, sin redondear.
func minorUnits(amount, reference string) (int64, error) {
	currency := gatewayCurrencyOf(reference)
	digits := gatewayCurrencyDigits[currency]
	whole, fraction, _ := strings.Cut(amount, ".")
	if len(fraction) > digits {
		return 0, fmt.Errorf(${goString(`${amountBefore}%s${amountMiddle}%s`)}, amount, currency)
	}
	return strconv.ParseInt(whole+fraction+strings.Repeat("0", digits-len(fraction)), 10, 64)
}

// majorUnits es un importe decimal ("10") con la escala de la moneda del cobro de esa referencia ("10.00").
func majorUnits(amount, reference string) string {
	digits := gatewayCurrencyDigits[gatewayCurrencyOf(reference)]
	whole, fraction, _ := strings.Cut(amount, ".")
	if digits == 0 {
		return whole
	}
	return whole + "." + fraction + strings.Repeat("0", max(0, digits-len(fraction)))
}

// known es table[key], o un error que dice cuáles hay.
func known[T any](table map[string]T, key, what string) (T, error) {
	value, ok := table[key]
	if !ok {
		keys := make([]string, 0, len(table))
		for name := range table {
			keys = append(keys, name)
		}
		slices.Sort(keys)
		return value, fmt.Errorf("%s desconocido: %q. Los hay: %s", what, key, strings.Join(keys, ", "))
	}
	return value, nil
}
${specific}`;
}

function stripeSpecific(probes, tracks) {
  const refund = refundTranslation('stripe');
  const translation = gatewayTranslation('stripe');
  const statuses = keyedLiteral(Object.entries(probes.statuses).map(([key, value]) => [goString(key), goString(value)])).join('\n');
  const declines = keyedLiteral(Object.entries(probes.declines).map(([key, value]) => [goString(key), goString(value)])).join('\n');
  const intent = keyedLiteral(
    [
      ['"id"', 'id'],
      ['"object"', '"payment_intent"'],
      ['"currency"', 'strings.ToLower(gatewayCurrencyOf(reference))'],
      ['"status"', 'state'],
      ['"metadata"', `map[string]any{${goString(translation.referenceKey)}: reference}`],
      ['"client_secret"', 'id + "_secret_test"']
    ],
    '\t\t'
  ).join('\n');
  return String.raw`
var gatewayStatuses = map[string]string{
${statuses}
}

var gatewayDeclineCodes = map[string]string{
${declines}
}

// gatewayDeclineFor es el decline_code de Stripe de un motivo del vocabulario neutro.
func gatewayDeclineFor(reason string) (string, error) {
	return known(gatewayDeclineCodes, reason, "Motivo")
}

// gatewayObject es un PaymentIntent con la forma que lee el adaptador de Stripe.
func gatewayObject(reference, status, declineCode, refunded string) (map[string]any, error) {
	state, err := known(gatewayStatuses, status, "Estado")
	if err != nil {
		return nil, err
	}
	id := gatewayIDFor(reference)
	intent := map[string]any{
${intent}
	}
	if status == "ACTION_REQUIRED" {
		intent["next_action"] = map[string]any{"type": "use_stripe_sdk"}
	}
	if status == "FAILED" {
		if declineCode == "" {
			declineCode = "generic_decline"
		}
		intent["last_payment_error"] = map[string]any{"code": "card_declined", "decline_code": declineCode}
	}
	if refunded != "" {
		minor, err := minorUnits(refunded, reference)
		if err != nil {
			return nil, err
		}
		intent["latest_charge"] = map[string]any{"amount_refunded": minor, "currency": strings.ToLower(gatewayCurrencyOf(reference))}
	}
	return intent, nil
}

// gatewayDeclines programa el rechazo: Stripe rechaza un cobro confirmado con un 402 y el PaymentIntent dentro del
// error. El de autenticación no: un 402 authentication_required es una ACCIÓN del cliente pendiente, así que ese motivo
// llega como el PaymentIntent fallido.
func (s *Scenario) gatewayDeclines(reference, reason string) error {
	s.Helper()
	code, err := known(gatewayDeclineCodes, reason, "Motivo")
	if err != nil {
		return err
	}
	failed, err := gatewayObject(reference, "FAILED", code, "")
	if err != nil {
		return err
	}
	if reason == "authenticationFailed" {
		s.gatewayStub(CallCharge, "", reference, 200, failed)
		return nil
	}
	s.gatewayStub(CallCharge, "", reference, 402, map[string]any{
		"error": map[string]any{"type": "card_error", "code": "card_declined", "decline_code": code, "payment_intent": failed},
	})
	return nil
}

// expiredCapture es lo que contesta Stripe a capturar una autorización caducada: el adaptador lee ese código.
func expiredCapture() map[string]any {
	return map[string]any{"error": map[string]any{"type": "invalid_request_error", "code": ${goString(translation.expiredCaptureMarker)}}}
}

func (s *Scenario) gatewayRefunds(reference, amount string) error {
	s.Helper()
	minor, err := minorUnits(amount, reference)
	if err != nil {
		return err
	}
	id := gatewayIDFor(reference)
	s.gatewayStub(CallRefund, "", id, 200, map[string]any{
		"id":             "re_" + id,
		"status":         "succeeded",
		"amount":         minor,
		"currency":       strings.ToLower(gatewayCurrencyOf(reference)),
		"payment_intent": id,
	})
	return nil
}

${tracks
  ? `// gatewayRefundSucceeded y gatewayRefundPending son los estados de una devolución de Stripe (keel-core: REFUND_TRANSLATIONS).
const (
	gatewayRefundSucceeded = ${goString(refund.succeeded[0])}
	gatewayRefundPending   = ${goString(refund.pending[0])}
)

// gatewayRefundsAtGateway programa las devoluciones del cobro tal como las lista Stripe (GET /v1/refunds?payment_intent=…),
// con la referencia de cada una en su metadata: es lo que lee el RefundStatus del adaptador.
func (s *Scenario) gatewayRefundsAtGateway(reference, refundReference, outcome, amount, previouslyRefunded string) error {
	s.Helper()
	id := gatewayIDFor(reference)
	refunds := []any{}
	if previouslyRefunded != "0" && previouslyRefunded != "" {
		previous, err := stripeRefund(id+"_previous", "keel-previous-refund", gatewayRefundSucceeded, previouslyRefunded, reference)
		if err != nil {
			return err
		}
		refunds = append(refunds, previous)
	}
	if outcome != "MISSING" {
		current, err := stripeRefund(id+"_"+refundReference, refundReference, gatewayRefundStatus(outcome), amount, reference)
		if err != nil {
			return err
		}
		refunds = append(refunds, current)
	}
	request := map[string]any{"method": http.MethodGet, "urlPath": "/v1/refunds", "queryParameters": map[string]any{"payment_intent": map[string]any{"equalTo": id}}}
	response, err := RespondOK(200, map[string]any{"object": "list", "has_more": false, "data": refunds}).wire()
	if err != nil {
		return err
	}
	_, err = stubAdmin(s.Context(), ${goString(HTTP_STUB_ENDPOINTS.mappings)}, map[string]any{"request": request, "response": response})
	return err
}

// stripeRefund es un Refund de Stripe con la forma que lee el adaptador.
func stripeRefund(id, refundReference, status, amount, reference string) (map[string]any, error) {
	minor, err := minorUnits(amount, reference)
	if err != nil {
		return nil, err
	}
	return map[string]any{"id": "re_" + id, "object": "refund", "status": status, "amount": minor, "currency": strings.ToLower(gatewayCurrencyOf(reference)), "metadata": map[string]any{${goString(refund.referenceKey)}: refundReference}}, nil
}

`
  : ''}// gatewayNotice es un aviso firmado como Stripe: ${probes.notice.signatureHeader}: t=…,v1=HMAC(t.cuerpo).
func gatewayNotice(reference string, forged bool) GatewayNotice {
	id := gatewayIDFor(reference)
	body := fmt.Sprintf(` + '`' + String.raw`{"id":%q,"type":"payment_intent.updated","data":{"object":{"id":%q,"object":"payment_intent"}}}` + '`' + String.raw`, "evt_"+id, id)
	t := gatewayNow()
	header := http.Header{}
	header.Set(${goString(probes.notice.signatureHeader)}, "t="+t+",v1="+gatewayHMAC(gatewaySecret(forged), t+"."+body))
	return GatewayNotice{Path: paymentNoticePath, Body: body, Header: header}
}

`;
}

function mercadopagoSpecific(probes, tracks) {
  const refund = refundTranslation('mercadopago');
  const translation = gatewayTranslation('mercadopago');
  const statuses = keyedLiteral(Object.entries(probes.statuses).map(([key, [status, detail]]) => [goString(key), `{${goString(status)}, ${goString(detail)}}`])).join('\n');
  const declines = keyedLiteral(Object.entries(probes.declines).map(([key, value]) => [goString(key), goString(value)])).join('\n');
  const order = keyedLiteral(
    [
      ['"id"', 'id'],
      ['"status"', 'state.status'],
      ['"status_detail"', 'detail'],
      [goString(translation.referenceKey), 'reference'],
      ['"currency"', 'gatewayCurrencyOf(reference)'],
      ['"transactions"', 'transactions']
    ],
    '\t\t'
  ).join('\n');
  return String.raw`
// gatewayState es el status y el status_detail de una order.
type gatewayState struct {
	status string
	detail string
}

var gatewayStatuses = map[string]gatewayState{
${statuses}
}

var gatewayDeclineDetails = map[string]string{
${declines}
}

// gatewayDeclineFor es el status_detail de MercadoPago de un motivo del vocabulario neutro.
func gatewayDeclineFor(reason string) (string, error) {
	return known(gatewayDeclineDetails, reason, "Motivo")
}

// gatewayObject es una order con la forma que lee el adaptador de MercadoPago.
func gatewayObject(reference, status, detail, refunded string) (map[string]any, error) {
	state, err := known(gatewayStatuses, status, "Estado")
	if err != nil {
		return nil, err
	}
	if detail == "" {
		detail = state.detail
	}
	id := gatewayIDFor(reference)
	transactions := map[string]any{
		"payments": []any{map[string]any{
			"id":             "PAY" + id,
			"status_detail":  detail,
			"payment_method": map[string]any{"type": "credit_card", "url": "https://pasarela.test/3ds/" + id},
		}},
	}
	if refunded != "" {
		transactions["refunds"] = []any{mercadopagoRefund(id+"-new", ${goString(refund.succeeded[0])}, refunded, reference)}
	}
	return map[string]any{
${order}
	}, nil
}

func (s *Scenario) gatewayDeclines(reference, reason string) error {
	s.Helper()
	detail, err := known(gatewayDeclineDetails, reason, "Motivo")
	if err != nil {
		return err
	}
	failed, err := gatewayObject(reference, "FAILED", detail, "")
	if err != nil {
		return err
	}
	s.gatewayStub(CallCharge, "", reference, 200, failed)
	return nil
}

// mercadopagoRefund es una devolución de la order con la forma que leen el adaptador y su RefundStatus: id, importe y estado.
func mercadopagoRefund(id, status, amount, reference string) map[string]any {
	return map[string]any{"id": "REF" + id, "status": status, "amount": majorUnits(amount, reference)}
}
${tracks
  ? `
// gatewayRefundSucceeded y gatewayRefundPending son los estados de una devolución de la order (keel-core: REFUND_TRANSLATIONS).
const (
	gatewayRefundSucceeded = ${goString(refund.succeeded[0])}
	gatewayRefundPending   = ${goString(refund.pending[0])}
)

// gatewayRefundsAtGateway programa la order con sus devoluciones: MercadoPago no guarda referencia propia en una
// devolución, así que RefundStatus la localiza por lo procesado por encima de lo que el registro ya cuenta como devuelto.
func (s *Scenario) gatewayRefundsAtGateway(reference, refundReference, outcome, amount, previouslyRefunded string) error {
	s.Helper()
	id := gatewayIDFor(reference)
	refunds := []any{}
	if previouslyRefunded != "0" && previouslyRefunded != "" {
		refunds = append(refunds, mercadopagoRefund(id+"-previous", gatewayRefundSucceeded, previouslyRefunded, reference))
	}
	if outcome != "MISSING" {
		refunds = append(refunds, mercadopagoRefund(id+"-"+refundReference, gatewayRefundStatus(outcome), amount, reference))
	}
	order, err := gatewayObject(reference, "CAPTURED", "", "")
	if err != nil {
		return err
	}
	order["transactions"].(map[string]any)["refunds"] = refunds
	s.gatewayStubPath(CallStatus, id, 200, order)
	s.gatewayStub(CallSearch, reference, "", 200, map[string]any{"data": []any{order}})
	return nil
}
`
  : ''}
// expiredCapture: MercadoPago no documenta un código para la captura caducada, así que el adaptador consulta el estado.
func expiredCapture() map[string]any {
	return map[string]any{"errors": []any{map[string]any{"code": "order_expired"}}}
}

// gatewayRefunds programa también la consulta de la order (capturada), porque una devolución parcial la lee antes para
// nombrar la transacción.
func (s *Scenario) gatewayRefunds(reference, amount string) error {
	s.Helper()
	captured, err := gatewayObject(reference, "CAPTURED", "", "")
	if err != nil {
		return err
	}
	refunded, err := gatewayObject(reference, "REFUNDED", "", amount)
	if err != nil {
		return err
	}
	s.gatewayStubPath(CallStatus, gatewayIDFor(reference), 200, captured)
	s.gatewayStubPath(CallRefund, gatewayIDFor(reference), 200, refunded)
	return nil
}

// gatewayNotice es un aviso firmado como MercadoPago: la firma es del manifiesto
// id:<data.id>;request-id:<x-request-id>;ts:<ts>; —no del cuerpo— y el id viaja en la query.
func gatewayNotice(reference string, forged bool) GatewayNotice {
	id := gatewayIDFor(reference)
	requestID := rand.Text()
	ts := gatewayNow()
	manifest := "id:" + strings.ToLower(id) + ";request-id:" + requestID + ";ts:" + ts + ";"
	body := fmt.Sprintf(` + '`' + String.raw`{"action":"order.updated","type":"order","data":{"id":%q}}` + '`' + String.raw`, id)
	header := http.Header{}
	header.Set(${goString(probes.notice.signatureHeader)}, "ts="+ts+",v1="+gatewayHMAC(gatewaySecret(forged), manifest))
	header.Set(${goString(translation.notice.requestIdHeader)}, requestID)
	return GatewayNotice{Path: paymentNoticePath + "?${translation.notice.dataIdQuery}=" + id + "&type=order", Body: body, Header: header}
}
`;
}

/**
 * Un valor JSON como literal de Go (`map[string]any{…}`), con las claves en orden y los marcadores de `placeholders`
 * (texto o número) sustituidos por el nombre de una variable.
 */
function goLiteral(value, placeholders) {
  const placeholder = placeholders[typeof value === 'number' ? String(value) : value];
  if (placeholder) return placeholder;
  if (Array.isArray(value)) return `[]any{${value.map((entry) => goLiteral(entry, placeholders)).join(', ')}}`;
  if (value && typeof value === 'object') {
    return `map[string]any{${Object.entries(value).map(([key, entry]) => `${goString(key)}: ${goLiteral(entry, placeholders)}`).join(', ')}}`;
  }
  return typeof value === 'string' ? goString(value) : String(value);
}
