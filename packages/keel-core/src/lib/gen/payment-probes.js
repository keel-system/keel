// Cómo se imita cada pasarela de pago en la infraestructura de prueba: qué rutas tiene, qué devuelve
// para cada estado neutro y cómo firma sus avisos. Fuente ÚNICA, como broker-probes.js para los
// brokers: el arnés (payments-harness.js) y payment-check la leen de aquí, nunca escriben un literal.
//
// Tiene que decir lo mismo que el adaptador generado (payment-gateways/*.js): si el doble devuelve
// una forma que el adaptador no lee, los escenarios miden el doble y no el servidor. Por eso cada
// forma de aquí cita el campo del adaptador que la consume.
//
// NEUTRAL (keel-core/gen): la consumen todos los generadores, porque es contrato con la
// imagen o con la pasarela, no con un lenguaje. Los comentarios cuentan cómo la usa keel-spring,
// que es la implementación de referencia; un arnés de otro lenguaje la renderiza igual.

import { CURRENCY_MINOR_UNITS, currencyDigits, gatewayTranslation, inDoubtAnswers, refundIdempotencyKey } from './payment-gateways.js';
import { SAVED_CARD_FIELDS } from '../payment-vocabulary.js';

export const PAYMENT_PROBES = {
  stripe: {
    // pi_<referencia sin símbolos>: determinista, para que el escenario sepa el id antes de pedir.
    idPrefix: 'pi_',
    calls: {
      CHARGE: { method: 'POST', path: '/v1/payment_intents' },
      CAPTURE: { method: 'POST', path: '/v1/payment_intents/[^/]+/capture' },
      CANCEL: { method: 'POST', path: '/v1/payment_intents/[^/]+/cancel' },
      REFUND: { method: 'POST', path: '/v1/refunds' },
      STATUS: { method: 'GET', path: '/v1/payment_intents/[^/]+' },
      SEARCH: { method: 'GET', path: '/v1/payment_intents/search', query: 'query' },
      SAVE_METHOD: { method: 'POST', path: '/v1/customers' },
      ATTACH_METHOD: { method: 'POST', path: '/v1/payment_methods/[^/]+/attach' }
    },
    // El estado neutro → status del PaymentIntent (StripePaymentGateway.outcomeOf).
    statuses: {
      PENDING: 'processing',
      ACTION_REQUIRED: 'requires_action',
      AUTHORIZED: 'requires_capture',
      CAPTURED: 'succeeded',
      CANCELED: 'canceled',
      FAILED: 'requires_payment_method',
      REFUNDED: 'succeeded'
    },
    // El motivo neutro → decline_code (StripePaymentGateway.reasonOf).
    declines: {
      declined: 'generic_decline',
      insufficientFunds: 'insufficient_funds',
      expiredCard: 'expired_card',
      fraudSuspected: 'fraudulent',
      authenticationFailed: 'authentication_required',
      invalidPaymentMethod: 'incorrect_number',
      notReceived: 'generic_decline',
      processingError: 'processing_error'
    },
    notice: {
      signatureHeader: 'Stripe-Signature',
      // HMAC-SHA256 de `${t}.${cuerpo}` (StripeNoticeVerifier).
      scheme: 'stripe-v1'
    }
  },
  mercadopago: {
    idPrefix: 'ORD',
    calls: {
      CHARGE: { method: 'POST', path: '/v1/orders' },
      CAPTURE: { method: 'POST', path: '/v1/orders/[^/]+/capture' },
      CANCEL: { method: 'POST', path: '/v1/orders/[^/]+/cancel' },
      REFUND: { method: 'POST', path: '/v1/orders/[^/]+/refund' },
      STATUS: { method: 'GET', path: '/v1/orders/(?!search)[^/]+' },
      SEARCH: { method: 'GET', path: '/v1/orders/search', query: 'external_reference' },
      SAVE_METHOD: { method: 'POST', path: '/v1/customers' },
      ATTACH_METHOD: { method: 'POST', path: '/v1/customers/[^/]+/cards' }
    },
    // El estado neutro → [status, status_detail] de la order (MercadopagoPaymentGateway.outcomeOf).
    statuses: {
      PENDING: ['processing', 'in_process'],
      ACTION_REQUIRED: ['action_required', 'pending_challenge'],
      AUTHORIZED: ['processed', 'waiting_capture'],
      CAPTURED: ['processed', 'accredited'],
      CANCELED: ['canceled', 'canceled'],
      FAILED: ['failed', 'rejected'],
      REFUNDED: ['refunded', 'refunded']
    },
    // El motivo neutro → status_detail (MercadopagoPaymentGateway.reasonOf).
    declines: {
      declined: 'cc_rejected_other_reason',
      insufficientFunds: 'cc_rejected_insufficient_amount',
      expiredCard: 'cc_rejected_bad_filled_date',
      fraudSuspected: 'cc_rejected_high_risk',
      authenticationFailed: 'cc_rejected_3ds_challenge',
      invalidPaymentMethod: 'cc_rejected_bad_filled_card_number',
      notReceived: 'cc_rejected_other_reason',
      processingError: 'cc_rejected_card_error'
    },
    notice: {
      signatureHeader: 'x-signature',
      // HMAC-SHA256 del manifiesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (MercadopagoNoticeVerifier).
      scheme: 'mercadopago-manifest'
    }
  }
};

export function paymentProbesFor(gatewayId) {
  const probes = PAYMENT_PROBES[gatewayId];
  if (!probes) throw new Error(`payment-probes: la pasarela '${gatewayId}' no tiene doble de prueba`);
  return probes;
}

// ─── Guardar un medio de pago (DSL 2.33: el resumen de la tarjeta y el 3DS) ──────────────────────────────────────

/** La tarjeta con la que el doble guarda un medio si el escenario no pide otra. */
export const DEFAULT_SAVED_CARD = Object.freeze({ brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 });

/**
 * La respuesta del último paso de guardar (el attach de Stripe, la tarjeta del cliente de MercadoPago), con el resumen
 * en las rutas que lee el adaptador (`savedCard` de payment-gateways.js). Un doble con el resumen en otra ruta haría que
 * el escenario midiera el doble y no el servidor.
 */
export function savedCardResponse(gatewayId, card = DEFAULT_SAVED_CARD, id = 'card_keel_test') {
  const paths = gatewayTranslation(gatewayId).savedCard;
  const body = { id };
  for (const [field, route] of Object.entries(paths)) {
    if (card[field] === undefined) continue;
    const keys = route.split('.');
    let node = body;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    node[keys.at(-1)] = card[field];
  }
  return body;
}

/**
 * La respuesta de guardar con el resumen de la tarjeta INCOMPLETO: por cada campo de SAVED_CARD_FIELDS, la tarjeta por
 * defecto sin ese campo (`{ last4: {...sin last4} }`). Es lo que un escenario necesita para «la pasarela acepta el medio
 * pero su resumen no trae X», y sin ella el agente escribía el stub a mano con la ruta y la forma de una pasarela
 * (corrida payment-spring, 2026-11-28, FL-MTH-004). Cada arnés la incrusta tal cual: el helper solo elige el campo.
 */
export function incompleteSavedCardResponses(gatewayId) {
  return Object.fromEntries(SAVED_CARD_FIELDS.map((field) => {
    const { [field]: _omitted, ...card } = DEFAULT_SAVED_CARD;
    return [field, savedCardResponse(gatewayId, card)];
  }));
}

/**
 * El 4xx con el que la pasarela dice que guardar la tarjeta exige autenticar (3DS), o null si esa pasarela no lo pide
 * al guardar (MercadoPago: la autenticación es del cobro).
 */
export function saveAuthenticationRejection(gatewayId) {
  const [code] = gatewayTranslation(gatewayId).saveAuthenticationCodes;
  return code ? { status: 402, body: { error: { type: 'card_error', code, decline_code: code } } } : null;
}


// ─── La referencia de UNA devolución en el arnés (G7, corrida payment-dotnet, 2026-11-28) ─────────────────────────────
//
// FL-REC-002 salió en rojo en la primera pasada de keel-dotnet con culprit: test: la prueba pasó a GatewayReportsRefund la
// clave de idempotencia de la devolución (`ch-314:refund:rf-023`) donde iba la referencia de la devolución tal cual
// (`rf-023`, el valor del campo de payments.refund.reference). El doc de los cuatro arneses lo dice, y el helper rechaza
// con este mensaje cualquier valor con la forma de la clave, que sale de refundIdempotencyKey y no de un literal.

/** Lo que separa la referencia del cobro de la de la devolución en la clave de idempotencia (`:refund:`). */
export const REFUND_KEY_MARKER = refundIdempotencyKey('', 'x').slice(0, -1);

/** La frase del doc de los helpers que reciben la referencia de una devolución, en líneas que caben en un comentario. */
export const REFUND_REFERENCE_DOC_LINES = Object.freeze([
  'refundReference es el valor del campo de payments.refund.reference tal cual (el que viaja en el mensaje',
  `de la devolución), no la clave de idempotencia ante la pasarela (${refundIdempotencyKey('<cobro>', '<devolución>')}).`
]);

/** La misma frase en una línea. */
export const REFUND_REFERENCE_DOC = REFUND_REFERENCE_DOC_LINES.join(' ');

/** El mensaje con el que el helper rechaza una clave de idempotencia donde va la referencia, o null si no lo es. */
export function refundReferenceMistake(helper, refundReference) {
  if (typeof refundReference !== 'string' || !refundReference.includes(REFUND_KEY_MARKER)) return null;
  return refundReferenceMessage(helper, refundReference);
}

/** El texto del rechazo, con el valor recibido (cada arnés lo compone con su propia interpolación). */
export function refundReferenceMessage(helper, refundReference) {
  return (
    `${helper}: '${refundReference}' es la clave de idempotencia de la devolución, no su referencia: pasa el valor del ` +
    `campo de payments.refund.reference tal cual (lo que va detrás de '${REFUND_KEY_MARKER}').`
  );
}

// ─── La pasarela FALLA a una llamada de UN cobro (G13, corrida payment-dotnet, 2026-11-30) ─────────────────────────────
//
// FL-REC-002 2b pide que la pasarela responda a la captura de un cobro «un 5xx sin código de rechazo de negocio», y el arnés
// solo traía el corte de conexión (`gatewayDoesNotAnswer`), el rechazo (`gatewayRejects`) y la anulación fallida. Los agentes
// de tres generadores escribieron la ruta de Stripe dentro del flujo, y el escenario dejó de ser «un diseño, cualquier
// pasarela». `gatewayFails(llamada, referencia, status)` lo programa en los cuatro arneses con la ruta de cada pasarela.
// Solo admite lo que deja la acción EN DUDA (`isInDoubtAnswer`): un 5xx, o un 4xx de IN_DOUBT_ANSWERS; con un status que la
// pasarela usa como respuesta lanza, para que no sirva de `gatewayRejects` disfrazado.

/** El nombre neutral del helper (cada arnés lo escribe con la caja de su lenguaje). */
export const GATEWAY_FAILS_HELPER = 'gatewayFails';

/**
 * Cómo apunta el doble una llamada a UN cobro: por su ruta con el id (`path`), por la referencia en el cuerpo
 * (`body-reference`), por el id en el cuerpo (`body-id`: la devolución de Stripe lleva el payment_intent) o por la
 * referencia en el parámetro de búsqueda (`query-reference`). Las llamadas de guardar un medio no son de un cobro.
 */
export const GATEWAY_FAILS_TARGETS = Object.freeze({
  stripe: Object.freeze({ CHARGE: 'body-reference', CAPTURE: 'path', CANCEL: 'path', REFUND: 'body-id', STATUS: 'path', SEARCH: 'query-reference' }),
  mercadopago: Object.freeze({ CHARGE: 'body-reference', CAPTURE: 'path', CANCEL: 'path', REFUND: 'path', STATUS: 'path', SEARCH: 'query-reference' })
});

export function gatewayFailsTargets(gatewayId) {
  const targets = GATEWAY_FAILS_TARGETS[gatewayId];
  if (!targets) throw new Error(`payment-probes: la pasarela '${gatewayId}' no dice cómo falla a una llamada`);
  return targets;
}

/** Los 4xx que el helper admite con esa pasarela: los de IN_DOUBT_ANSWERS, por status o por código. */
export function gatewayFailsStatuses(gatewayId) {
  const answers = inDoubtAnswers(gatewayId);
  return [...new Set([...answers.statuses, ...Object.keys(answers.codes).map(Number)])].sort((a, b) => a - b);
}

/** ¿Lo admite el helper? Un 5xx, o un 4xx de los de arriba. */
export function gatewayFailsAccepts(gatewayId, status) {
  return Number.isInteger(status) && ((status >= 500 && status <= 599) || gatewayFailsStatuses(gatewayId).includes(status));
}

/**
 * El cuerpo del fallo, en la forma de la pasarela y SIN código de rechazo de negocio (ni `decline_code` ni un
 * `status_detail`): un 5xx es un error del servidor, y un 4xx de los admitidos lleva el código que lo deja en duda.
 */
export function gatewayFailsBody(gatewayId, status) {
  if (!gatewayFailsAccepts(gatewayId, status)) throw new Error(gatewayFailsMessage(gatewayId, status));
  if (gatewayId === 'stripe') {
    const type = status >= 500 ? 'api_error' : status === 429 ? 'rate_limit_error' : status === 409 ? 'idempotency_error' : 'invalid_request_error';
    return { error: { type, message: 'keel: fallo de la pasarela de prueba' } };
  }
  const code = status >= 500 ? 'internal_error' : inDoubtAnswers(gatewayId).codes[status]?.[0] ?? (status === 429 ? 'usage_quota_exceeded' : 'unauthorized');
  return { errors: [{ code, message: 'keel: fallo de la pasarela de prueba' }] };
}

/** El mensaje con el que el helper rechaza un status que la pasarela usa como RESPUESTA. */
export function gatewayFailsMessage(gatewayId, status) {
  return (
    `${GATEWAY_FAILS_HELPER}: con ${gatewayId}, ${status} es una respuesta de la pasarela, no un fallo: solo un 5xx o ` +
    `${gatewayFailsStatuses(gatewayId).join(', ')} dejan la acción en duda. Para un rechazo, gatewayRejects o gatewayDeclines.`
  );
}

/** Los casos que ejecutan los cuatro arneses (stub-check de keel-dotnet y keel-go, la prueba de keel-nest, payment-check). */
export const GATEWAY_FAILS_CASES = Object.freeze([
  { id: 'GF-1', call: 'CAPTURE', status: 500, accepted: true, why: 'el 5xx de FL-REC-002 2b: la captura queda en duda' },
  { id: 'GF-2', call: 'CHARGE', status: 503, accepted: true, why: 'un 5xx al pedir el cobro' },
  { id: 'GF-3', call: 'CAPTURE', status: 429, accepted: true, why: 'un 4xx que la pasarela usa para «repite»' },
  { id: 'GF-4', call: 'CAPTURE', status: 400, accepted: false, why: 'un 400 es un rechazo: gatewayRejects' },
  { id: 'GF-5', call: 'CAPTURE', status: 402, accepted: false, why: 'un 402 es un rechazo de la tarjeta: gatewayDeclines' }
]);

// --- gatewayCurrency (G15 de la corrida payment-dotnet del 2026-12-01) -----------------------------------------------------
// El doble hablaba UNA moneda: la de `paymentTestCurrency` (el testValue del parámetro, o EUR), fija en las respuestas y en la
// conversión a unidades menores. Pero cuando la moneda del cobro viaja en la ENTRADA (`charge.currency: { input }`), los
// escenarios cobran en varias, y el adaptador lee la moneda de la RESPUESTA para convertir el importe: el doble que contesta
// `eur` a un cobro en KWD hace que 1.235 KWD se lean como 12.35, y un importe de tres decimales ni se puede programar. El
// agente lo parcheó con una tabla de cuatro monedas. `gatewayCurrency(referencia, moneda)` dice, antes de programar el cobro,
// en qué moneda habla el doble de ESE cobro; los decimales salen de CURRENCY_MINOR_UNITS (la tabla entera de keel-core), y un
// código que no es vigente lanza, comparado tal cual («kwd» no es KWD), como `currencyDigits`. Se emite siempre: con la moneda
// en un parámetro nadie lo llama y el doble sigue en la de siempre.

/** El nombre neutral del helper (cada arnés lo escribe con la caja de su lenguaje). */
export const GATEWAY_CURRENCY_HELPER = 'gatewayCurrency';

/** El mensaje con el que el helper rechaza un código que no es una moneda vigente. */
export function gatewayCurrencyMessage(currency) {
  return `${GATEWAY_CURRENCY_HELPER}: '${currency}' no es una moneda vigente de ISO 4217 (en mayúsculas, como la escribe el escenario)`;
}

/** El mensaje con el que el doble rechaza un importe con más decimales de los que admite la moneda de su cobro. */
export function gatewayAmountMessage(amount, currency) {
  return `El importe ${amount} tiene más decimales de los que admite ${currency}`;
}

/**
 * La referencia ejecutable de lo que hace el doble con un importe: su texto decimal en la unidad menor de la moneda del
 * cobro, sin redondear (lanza con más decimales de los que admite). Es lo que viaja en `amount`/`amount_refunded` de Stripe.
 */
export function gatewayMinorUnits(amount, currency) {
  const digits = currencyDigits(currency);
  if (digits === null) throw new Error(gatewayCurrencyMessage(currency));
  const [whole, fraction = ''] = String(amount).split('.');
  if (fraction.length > digits) throw new Error(gatewayAmountMessage(amount, currency));
  return String(BigInt(whole + fraction.padEnd(digits, '0')));
}

/**
 * La tabla que lleva el doble, partida en filas de `perRow` entradas `[código, decimales]` (el arnés de cada lenguaje la
 * escribe como su diccionario literal): la de keel-core entera, no las monedas de un escenario.
 */
export function gatewayCurrencyRows(perRow = 12) {
  const entries = Object.entries(CURRENCY_MINOR_UNITS);
  const rows = [];
  for (let i = 0; i < entries.length; i += perRow) rows.push(entries.slice(i, i + perRow));
  return rows;
}

/**
 * Los casos que ejecutan los cuatro arneses contra su doble (stub-check de keel-dotnet y keel-go, la prueba de keel-nest y
 * payment-check de keel-spring). `currency: null` es el cobro sin `gatewayCurrency`: la moneda de los escenarios. `minor`
 * es lo que el doble pone en la devolución (`amount` de Stripe) y `null` que el helper o el importe lanzan. `minorUnitOnly`:
 * el caso solo existe con una pasarela que cobra en unidades menores (`amountUnit: 'minor'` del catálogo).
 */
export const GATEWAY_CURRENCY_CASES = Object.freeze([
  { id: 'GC-1', currency: 'KWD', amount: '1.235', minor: '1235', why: 'tres decimales: la devolución de FL-STL-005' },
  { id: 'GC-2', currency: 'JPY', amount: '500', minor: '500', why: 'una moneda sin decimales' },
  { id: 'GC-3', currency: null, amount: '5.00', minor: '500', why: 'sin gatewayCurrency, la moneda de los escenarios (dos decimales)' },
  { id: 'GC-4', currency: 'KWD', amount: '1.2345', minor: null, minorUnitOnly: true, why: 'más decimales de los que admite su moneda: lanza al pasarlo a unidades menores (una pasarela en unidades mayores lo escribe tal cual)' },
  { id: 'GC-5', currency: 'ZZZ', amount: '1.00', minor: null, why: 'un código que no es vigente: lanza el helper' },
  { id: 'GC-6', currency: 'kwd', amount: '1.00', minor: null, why: 'el código se compara tal cual: «kwd» no es KWD' }
]);
