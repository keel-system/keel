// Lo que cada pasarela de pago del catálogo exige al ADAPTADOR, como datos: la matriz de paridad
// (qué capacidad del diseño cubre cada una), la traducción de sus rechazos al vocabulario neutro,
// las claves con que viaja la referencia del cobro, la clave de idempotencia de cada acción, la
// ruta del aviso y las unidades menores de cada moneda.
//
// NEUTRAL (keel-core/gen): son contrato con la PASARELA, no con un lenguaje. Dos generadores del
// mismo diseño tienen que mandar la misma clave de idempotencia (o un reintento por el otro
// servidor cobra dos veces), leer el mismo rechazo como el mismo motivo y convertir 12.50 IQD a la
// misma unidad menor. Escrita dos veces, cualquiera de esas decisiones diverge al primer matiz.
//
// Lo que NO está aquí: cómo se habla HTTP con cada pasarela en un lenguaje (eso es del adaptador de
// cada generador) ni cómo se IMITA en la infraestructura de prueba (payment-probes.js).

// ─── La matriz de paridad ────────────────────────────────────────────────────
//
// Por qué existe. La promesa de la capa es UN diseño que genera el mismo servidor con cualquier
// pasarela del menú. Esa promesa solo es honesta si una pasarela que no puede cumplir algo que el
// diseño exige NO genera: lo contrario —generar y que el adaptador lo cumpla a medias— es un
// servidor que acepta una devolución parcial y devuelve el importe entero, en silencio. Es la
// misma razón que `engine-support.js` para los motores de base de datos, en el eje de la pasarela.
//
// Tres estados por celda, y el tercero es el importante:
//
//   - `supported`: la pasarela lo hace y el contrato está contrastado con su documentación.
//   - `unsupported`: no lo hace, o no hay forma verificada de hacerlo. build se NIEGA.
//   - `unverified`: la documentación dice que sí pero hay una parte del contrato que no aclara
//     (qué responde exactamente, en qué países). build genera y AVISA, y el aviso nombra lo que
//     falta. Se convierte en `supported` cuando una red lo ejecuta contra la pasarela real
//     (la verificación en el sandbox de la skill de la pasarela), nunca porque alguien lo dé por bueno leyendo.
//
// La fuente de cada `why` es docs/pasarelas/fase0-contratos-stripe-mercadopago.md. La matriz es la
// misma para todos los generadores: lo que una pasarela cubre no depende del lenguaje del servidor.

export const GATEWAY_STATES = ['supported', 'unverified', 'unsupported'];

/** Lo que el diseño puede exigir: el flujo y las capacidades de la capa payments. */
export const GATEWAY_REQUIREMENTS = {
  'flow:authorize-capture': {
    stripe: { state: 'supported', why: 'PaymentIntent con capture_method=manual; captura con /capture.' },
    mercadopago: {
      state: 'supported',
      why: 'Orders con capture_mode manual, solo con tarjeta de crédito: la capa payments es solo tarjeta.'
    }
  },
  'flow:single-step': {
    stripe: { state: 'supported', why: 'PaymentIntent con captura automática.' },
    mercadopago: { state: 'supported', why: 'Orders con captura automática (el default).' }
  },
  'partial-capture': {
    stripe: { state: 'supported', why: 'amount_to_capture; el resto se libera solo.' },
    mercadopago: {
      state: 'unsupported',
      why:
        'La API clásica de pagos admite transaction_amount en la captura, pero la de Orders —la única con ' +
        'cobro sin el cliente— no documenta la captura parcial. Hasta verificarla en el sandbox, un diseño ' +
        'que la exija no se genera con MercadoPago.'
    }
  },
  'partial-refund': {
    stripe: { state: 'supported', why: 'Refund con amount.' },
    mercadopago: { state: 'supported', why: 'Reembolso de la order con importe e id de transacción.' }
  },
  'customer-action': {
    stripe: { state: 'supported', why: 'Estado requires_action con next_action; la acción la consume Stripe.js.' },
    mercadopago: {
      state: 'unverified',
      why:
        'Orders admite 3DS, pero la documentación consultada no fija la forma exacta de la acción que devuelve: ' +
        'el adaptador la guarda opaca, y la verificación en el sandbox (la skill de MercadoPago del generador) tiene que confirmar de dónde sale.'
    }
  },
  'off-session': {
    stripe: {
      state: 'supported',
      why: 'customer + payment_method + off_session=true; si el emisor exige autenticación, decline_code authentication_required.'
    },
    mercadopago: {
      state: 'unverified',
      why:
        'Pagos automáticos de Orders (payment_profile_id, sin CVV ni token nuevo). Sin documentar: qué responde ' +
        'cuando el emisor exige autenticación a un cobro sin cliente, y en qué países está disponible.'
    }
  }
};

/** Lo que exige este diseño, como claves de la matriz. */
export function gatewayRequirements(payments) {
  if (!payments) return [];
  return [`flow:${payments.flow}`, ...(payments.capabilities ?? [])].filter((key) => GATEWAY_REQUIREMENTS[key]);
}

/**
 * El veredicto de una pasarela sobre un diseño: `errors` (lo que no cubre: no se genera) y
 * `warnings` (lo que cubre sin verificar contra la pasarela real), ya redactados para consola.
 */
export function checkGatewaySupport(layers, gatewayId) {
  const errors = [];
  const warnings = [];
  for (const key of gatewayRequirements(layers?.payments)) {
    const cell = GATEWAY_REQUIREMENTS[key][gatewayId];
    if (!cell || cell.state === 'unsupported') {
      errors.push(`payments: ${key}: la pasarela '${gatewayId}' no lo cubre — ${cell?.why ?? 'sin celda en la matriz'}`);
    } else if (cell.state === 'unverified') {
      warnings.push(`payments: ${key}: la pasarela '${gatewayId}' lo cubre SIN verificar contra la real — ${cell.why}`);
    }
  }
  return { errors, warnings };
}

/** Qué pasarelas del catálogo pueden servir este diseño: la portabilidad del diseño, de un vistazo. */
export function gatewayCoverage(layers, gatewayIds) {
  return gatewayIds.map((id) => ({ id, ...checkGatewaySupport(layers, id) }));
}

// ─── El aviso ────────────────────────────────────────────────────────────────

/**
 * La ruta del aviso de la pasarela. Fuera de la API versionada: no es contrato con ningún cliente,
 * pero sí con la pasarela (es la URL que se registra en su panel) y con la seguridad de los dos
 * servidores, que la dejan pasar sin credencial porque la protege la firma.
 */
export const PAYMENT_NOTICE_PATH = '/webhooks/payments';

/**
 * La credencial y el secreto de firma de la pasarela de PRUEBA (perfiles local y test): el arnés firma
 * con este secreto los avisos de los escenarios, y el doble de infra/ acepta esta credencial. Son los
 * mismos para los dos generadores, así que un mismo .env sirve para el servidor de cualquiera.
 */
export const PAYMENT_TEST_SECRETS = Object.freeze({ apiKey: 'keel-test-api-key', webhookSecret: 'keel-test-webhook-secret' });

// ─── Las claves que viajan a la pasarela ─────────────────────────────────────

/**
 * La clave de idempotencia de una acción sobre un cobro: `<referencia>:<acción>`. Sale de la
 * referencia de NEGOCIO, nunca de un aleatorio, para que un reintento —por cualquiera de las dos
 * puertas, y por cualquiera de los dos servidores— repita la clave.
 */
export function paymentIdempotencyKey(reference, action) {
  return `${reference}:${action}`;
}

/**
 * La clave de idempotencia de UNA devolución: `<referencia del cobro>:refund:<referencia de la devolución>`. Con
 * devoluciones parciales un cobro tiene varias, y con la clave del cobro (`<referencia>:refund`) la segunda reutilizaba
 * la de la primera: Stripe la rechaza si cambia el importe y, si no, devuelve la respuesta guardada de la primera sin
 * devolver nada (corrida payment-go, 2026-11-27; WireMock no lo ve). Sale de las dos referencias de NEGOCIO, así que un
 * reintento de la misma devolución repite la clave y otra devolución no. Sin referencia de la devolución (un diseño sin
 * `refund.reference`, que solo admite una por cobro), la clave de siempre.
 */
export function refundIdempotencyKey(reference, refundReference) {
  return refundReference ? `${paymentIdempotencyKey(reference, 'refund')}:${refundReference}` : paymentIdempotencyKey(reference, 'refund');
}

/** Las acciones con clave propia. Son las del puerto `PaymentGateway`. */
export const PAYMENT_ACTIONS = ['authorize', 'capture', 'void', 'refund'];

/** La clave de cada paso de guardar un medio de pago: `save:<token>:<paso>`. */
export function savedMethodIdempotencyKey(token, step) {
  return `save:${token}:${step}`;
}

/**
 * La referencia opaca de un medio guardado junta dos ids de la pasarela (`<cliente>|<medio>`): es lo
 * que devuelve `savePaymentMethod` y lo que un cobro sin el cliente delante parte en dos. Si un
 * servidor la escribiera con otro separador, un medio guardado por uno no lo podría cobrar el otro.
 */
export const SAVED_METHOD_SEPARATOR = '|';

// ─── Lo propio de cada pasarela ──────────────────────────────────────────────
//
// `declines`: el código de rechazo de la pasarela → el motivo NEUTRO (FAILURE_REASONS de
// payment-vocabulary.js). En orden; lo que no está aquí es `declined`.

export const GATEWAY_TRANSLATIONS = {
  stripe: {
    // La clave de metadata con la que viaja la referencia del cobro; es lo que permite buscarlo.
    referenceKey: 'keel_reference',
    // La de metadata con la que se guarda el pagador de un medio guardado.
    payerKey: 'keel_payer',
    // Los pasos de guardar un medio: el cliente y adjuntarle el medio.
    savedMethodSteps: ['customer', 'attach'],
    // El resumen de la tarjeta guardada (DSL 2.33, SAVED_CARD_FIELDS): dónde lo trae la respuesta del último paso,
    // campo neutro → ruta. El attach devuelve el PaymentMethod con su `card` (docs.stripe.com/api/payment_methods/attach).
    savedCard: { brand: 'card.brand', last4: 'card.last4', expMonth: 'card.exp_month', expYear: 'card.exp_year' },
    // El `code` o el `decline_code` de un 4xx al guardar que dice que la tarjeta exige autenticar (3DS): no es un
    // rechazo del medio, y el cliente puede completarla y volver a pedirlo (docs.stripe.com/declines/codes).
    saveAuthenticationCodes: ['authentication_required', 'authentication_not_handled'],
    // Un 4xx a la captura con este código es una autorización caducada: el cobro está anulado y no
    // hace falta preguntarle a la pasarela.
    expiredCaptureMarker: 'charge_expired_for_capture',
    // decline_code (o code si no hay) → motivo neutro.
    declines: [
      ['insufficient_funds', 'insufficientFunds'],
      ['expired_card', 'expiredCard'],
      ['fraudulent', 'fraudSuspected'],
      ['stolen_card', 'fraudSuspected'],
      ['lost_card', 'fraudSuspected'],
      ['pickup_card', 'fraudSuspected'],
      ['merchant_blacklist', 'fraudSuspected'],
      ['authentication_required', 'authenticationFailed'],
      ['incorrect_cvc', 'invalidPaymentMethod'],
      ['incorrect_number', 'invalidPaymentMethod'],
      ['invalid_cvc', 'invalidPaymentMethod'],
      ['invalid_expiry_month', 'invalidPaymentMethod'],
      ['invalid_expiry_year', 'invalidPaymentMethod'],
      ['invalid_number', 'invalidPaymentMethod'],
      ['card_not_supported', 'invalidPaymentMethod'],
      ['resource_missing', 'invalidPaymentMethod'],
      ['processing_error', 'processingError'],
      ['try_again_later', 'processingError'],
      ['issuer_not_available', 'processingError']
    ],
    notice: {
      // Stripe-Signature: t=<segundos>,v1=<firma>[,v1=<firma>]. Solo cuenta v1 (contra el downgrade).
      timestampField: 't',
      signatureField: 'v1'
    }
  },
  mercadopago: {
    referenceKey: 'external_reference',
    savedMethodSteps: ['customer', 'card'],
    // La tarjeta del cliente que devuelve POST /v1/customers/{id}/cards: la marca es el id de su medio de pago.
    savedCard: { brand: 'payment_method.id', last4: 'last_four_digits', expMonth: 'expiration_month', expYear: 'expiration_year' },
    // Guardar una tarjeta en MercadoPago no pasa por 3DS: la autenticación es del cobro.
    saveAuthenticationCodes: [],
    expiredCaptureMarker: null,
    // status_detail de un pago → motivo neutro.
    declines: [
      ['cc_rejected_insufficient_amount', 'insufficientFunds'],
      ['insufficient_amount', 'insufficientFunds'],
      ['cc_rejected_bad_filled_date', 'expiredCard'],
      ['expired_card', 'expiredCard'],
      ['cc_rejected_high_risk', 'fraudSuspected'],
      ['cc_rejected_blacklist', 'fraudSuspected'],
      ['high_risk', 'fraudSuspected'],
      ['cc_rejected_3ds_challenge', 'authenticationFailed'],
      ['cc_rejected_3ds_mandatory', 'authenticationFailed'],
      ['cc_rejected_bad_filled_security_code', 'invalidPaymentMethod'],
      ['cc_rejected_bad_filled_card_number', 'invalidPaymentMethod'],
      ['cc_rejected_bad_filled_other', 'invalidPaymentMethod'],
      ['cc_rejected_card_disabled', 'invalidPaymentMethod'],
      ['invalid_card_token', 'invalidPaymentMethod'],
      ['cc_rejected_card_error', 'processingError'],
      ['processing_error', 'processingError']
    ],
    notice: {
      // x-signature: ts=<segundos o milisegundos>,v1=<firma>. La firma es del manifiesto
      // `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, NO del cuerpo.
      timestampField: 'ts',
      signatureField: 'v1',
      requestIdHeader: 'x-request-id',
      dataIdQuery: 'data.id',
      // Un ts por encima de esto viene en milisegundos y se normaliza a segundos antes de comparar.
      millisecondsAbove: 100_000_000_000
    }
  }
};

// ─── La devolución en vuelo (corrida payment-spring, 2026-11-27) ─────────────
//
// Con `partial-refund` un cobro admite varias devoluciones, y el desenlace `refunded` lleva el importe de ESTA
// devolución, nunca el acumulado devuelto sobre el cobro (`markRefunded.amount` en el diseño de pagos). La consulta del
// cobro solo sabe el acumulado (`latest_charge.amount_refunded` de Stripe, la suma de `transactions.refunds` de
// MercadoPago), así que leerla como el desenlace de la devolución en curso fallaba de tres formas: el importe salía
// mal (el acumulado, recortado a lo que quedaba), una devolución que NUNCA llegó a la pasarela se daba por hecha (había
// una anterior y el acumulado era > 0) y una rechazada también. La devolución en vuelo se localiza aparte, con
// `refundStatus`, y la consulta del cobro deja de deducir el desenlace de la devolución del acumulado.
//
// Cómo se localiza depende de lo que la pasarela guarda de cada devolución:
//   - `reference`: la devolución lleva en su metadata la referencia de negocio de la devolución (`refund.reference`),
//     y se busca por ella. Stripe (Refund.metadata, GET /v1/refunds?payment_intent=…).
//   - `delta`: la pasarela no admite referencia ni metadata propia en la devolución (MercadoPago Orders: `id` y
//     `reference_id` los genera ella), así que la devolución en vuelo es lo procesado por encima de lo que el registro
//     ya cuenta como devuelto. Como el diseño solo admite una devolución en curso por cobro, la diferencia es esa
//     devolución. Una devolución hecha fuera del servicio (en el panel de la pasarela) la inflaría: es la asunción.
// `succeeded` y `pending` son los estados de la devolución en la pasarela; cualquier otro es una devolución rechazada.

export const REFUND_TRANSLATIONS = Object.freeze({
  stripe: Object.freeze({
    locate: 'reference',
    referenceKey: 'keel_refund_reference',
    succeeded: Object.freeze(['succeeded']),
    pending: Object.freeze(['pending', 'requires_action'])
  }),
  mercadopago: Object.freeze({
    locate: 'delta',
    referenceKey: null,
    succeeded: Object.freeze(['processed']),
    pending: Object.freeze(['processing'])
  })
});

export function refundTranslation(gatewayId) {
  const translation = REFUND_TRANSLATIONS[gatewayId];
  if (!translation) throw new Error(`payment-gateways: la pasarela '${gatewayId}' no dice cómo localiza una devolución`);
  return translation;
}

/**
 * Si el diseño sigue cada devolución por separado: con `refund.reference` (que `partial-refund` exige,
 * `OBL-PAYMENTS-REFUND-REFERENCE`) el puerto lleva `refundStatus` y la consulta del cobro no dice nada de devoluciones.
 * Sin ella el cobro admite una sola devolución, el acumulado ES esa devolución y todo queda como estaba.
 */
export function tracksRefundInFlight(payments) {
  return Boolean(payments?.refund?.reference);
}

/**
 * REFERENCIA EJECUTABLE del desenlace de la devolución en vuelo, la que siguen los adaptadores de los cuatro
 * generadores. Importes en unidades MENORES (enteros), para no depender de una aritmética decimal.
 *
 * @param gatewayId        la pasarela (decide cómo se localiza)
 * @param refunds          las devoluciones que la pasarela tiene del cobro: `{ amount, status, reference? }`
 * @param refundReference  la referencia de negocio de la devolución en vuelo
 * @param alreadyRefunded  lo que el registro ya cuenta como devuelto (solo lo usa `delta`)
 * @returns `{ status: 'REFUNDED', amount }`, `{ status: 'PENDING' }` o `{ status: 'CAPTURED' }`: CAPTURED es el estado
 *          del que salió la devolución, así que la devolución no llegó o se rechazó y el cobro vuelve a él
 */
export function refundOutcome(gatewayId, refunds, { refundReference, alreadyRefunded = 0 }) {
  const t = refundTranslation(gatewayId);
  if (t.locate === 'reference') {
    const mine = refunds.find((refund) => refund.reference === refundReference);
    if (!mine) return { status: 'CAPTURED' };
    if (t.succeeded.includes(mine.status)) return { status: 'REFUNDED', amount: mine.amount };
    if (t.pending.includes(mine.status)) return { status: 'PENDING' };
    return { status: 'CAPTURED' };
  }
  if (refunds.some((refund) => t.pending.includes(refund.status))) return { status: 'PENDING' };
  const processed = refunds.filter((refund) => t.succeeded.includes(refund.status)).reduce((sum, refund) => sum + refund.amount, 0);
  const delta = processed - alreadyRefunded;
  return delta > 0 ? { status: 'REFUNDED', amount: delta } : { status: 'CAPTURED' };
}

/**
 * REFERENCIA EJECUTABLE de la respuesta SÍNCRONA a pedir una devolución cuando la respuesta es el cobro entero con
 * todas sus devoluciones (MercadoPago: POST /v1/orders/{id}/refund devuelve la order). La devolución nueva es la que
 * no estaba en la lectura previa del cobro, que el adaptador ya hace para nombrar la transacción. Si no aparece
 * ninguna nueva, la respuesta no dice nada de ESTA devolución: queda en vuelo (PENDING) y la resuelve el barrido.
 *
 * @param knownIds  los ids de las devoluciones que el cobro tenía antes de pedirla
 * @param refunds   las de la respuesta: `{ id, amount, status }`, importes en unidades menores
 */
export function refundResponseOutcome(gatewayId, knownIds, refunds) {
  const t = refundTranslation(gatewayId);
  const fresh = refunds.filter((refund) => !knownIds.includes(refund.id));
  if (fresh.length === 0 || fresh.some((refund) => t.pending.includes(refund.status))) return { status: 'PENDING' };
  const amount = fresh.filter((refund) => t.succeeded.includes(refund.status)).reduce((sum, refund) => sum + refund.amount, 0);
  return amount > 0 ? { status: 'REFUNDED', amount } : { status: 'CAPTURED' };
}

/**
 * Los casos RF-*: lo que cada adaptador tiene que contestar, por pasarela. `refunds` en unidades menores y con las
 * referencias que cada pasarela guarda (Stripe en la metadata; MercadoPago no guarda ninguna). Los ejecuta la red de
 * cada generador contra el adaptador emitido (payment-check en keel-spring).
 */
export const REFUND_OUTCOME_CASES = Object.freeze([
  {
    id: 'RF-1',
    gateway: 'stripe',
    what: 'la devolución en vuelo se completó: su importe, no el acumulado',
    refunds: [{ amount: 300, status: 'succeeded', reference: 'rf-1' }, { amount: 200, status: 'succeeded', reference: 'rf-2' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'REFUNDED', amount: 200 }
  },
  {
    id: 'RF-2',
    gateway: 'stripe',
    what: 'la devolución en vuelo no llegó a la pasarela, aunque hubo otra antes',
    refunds: [{ amount: 300, status: 'succeeded', reference: 'rf-1' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'CAPTURED' }
  },
  {
    id: 'RF-3',
    gateway: 'stripe',
    what: 'la devolución en vuelo está pendiente en la pasarela',
    refunds: [{ amount: 300, status: 'succeeded', reference: 'rf-1' }, { amount: 200, status: 'pending', reference: 'rf-2' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'PENDING' }
  },
  {
    id: 'RF-4',
    gateway: 'stripe',
    what: 'la pasarela rechazó la devolución en vuelo',
    refunds: [{ amount: 300, status: 'succeeded', reference: 'rf-1' }, { amount: 200, status: 'failed', reference: 'rf-2' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'CAPTURED' }
  },
  {
    id: 'RF-5',
    gateway: 'mercadopago',
    what: 'la devolución en vuelo se completó: lo procesado por encima de lo ya registrado',
    refunds: [{ amount: 300, status: 'processed' }, { amount: 200, status: 'processed' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'REFUNDED', amount: 200 }
  },
  {
    id: 'RF-6',
    gateway: 'mercadopago',
    what: 'la devolución en vuelo no llegó a la pasarela, aunque hubo otra antes',
    refunds: [{ amount: 300, status: 'processed' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'CAPTURED' }
  },
  {
    id: 'RF-7',
    gateway: 'mercadopago',
    what: 'la devolución en vuelo está procesándose en la pasarela',
    refunds: [{ amount: 300, status: 'processed' }, { amount: 200, status: 'processing' }],
    refundReference: 'rf-2',
    alreadyRefunded: 300,
    expected: { status: 'PENDING' }
  }
]);

/** Los casos de la respuesta síncrona (solo MercadoPago: la de Stripe es el objeto de la devolución). */
export const REFUND_RESPONSE_CASES = Object.freeze([
  {
    id: 'RF-8',
    gateway: 'mercadopago',
    what: 'la respuesta trae la devolución nueva y la anterior: cuenta solo la nueva',
    knownIds: ['REF-1'],
    refunds: [{ id: 'REF-1', amount: 300, status: 'processed' }, { id: 'REF-2', amount: 200, status: 'processed' }],
    expected: { status: 'REFUNDED', amount: 200 }
  },
  {
    id: 'RF-9',
    gateway: 'mercadopago',
    what: 'la respuesta no trae ninguna devolución nueva: queda en vuelo para el barrido',
    knownIds: ['REF-1'],
    refunds: [{ id: 'REF-1', amount: 300, status: 'processed' }],
    expected: { status: 'PENDING' }
  }
]);

/** La nota del handler del barrido sobre un candidato con una devolución en vuelo, con la llamada de cada generador. */
export function refundSweepNote(payments, call) {
  const inFlight = payments.refund.inFlight;
  return (
    `Un candidato en ${inFlight} NO se consulta con la llamada de arriba sino con ${call}: la referencia de su devolución ` +
    `pendiente (${payments.refund.reference}, la que la devolución guardó en el registro al pasar a ${inFlight}: ` +
    'CHK-PAYMENTS-REFUND-REFERENCE-UNSTORED exige que el diseño tenga dónde) y lo que el registro ya cuenta como devuelto ' +
    '(sin esa devolución). La consulta ' +
    'del cobro solo sabe el acumulado devuelto, y con una devolución anterior daría por hecha una que no llegó. ' +
    `Devuelve REFUNDED (ya aplicado, con el importe de ESA devolución), PENDING (sigue en ${inFlight}) o CAPTURED: la ` +
    'devolución no llegó a la pasarela o la rechazó, y el cobro vuelve al estado del que salió.'
  );
}

// ─── Una respuesta que NO es la pasarela diciendo que no (G4, evaluación de las corridas payment, 2026-11-30) ────
//
// Los ocho adaptadores tomaban cualquier 4xx por la respuesta de la pasarela sobre la tarjeta o sobre la acción: un
// cobro con un 401 (las credenciales del comercio mal puestas), un 429 (límite de peticiones) o un 409 de Stripe (otra
// petición con la misma clave de idempotencia en curso) acababa en failed/declined, que es terminal, y una devolución
// en «rechazada». Ninguna de las tres es una respuesta del emisor: la acción puede haberse hecho o no, y la resuelve el
// barrido, como un 5xx. `statuses`: los status que siempre dejan la acción en duda. `codes`: status → los códigos de
// error que la dejan en duda con ESE status (los demás con ese status son respuestas: MercadoPago contesta con 409 los
// conflictos de estado del negocio —`cannot_capture_order`, `order_already_refunded`— y con el mismo status el «otra
// petición en curso, repite»). El código se lee de `errors[0].code` (Orders) o de `error` (la API clásica).
//
//   - Stripe (docs.stripe.com/api/errors): 401 sin clave válida, 403 la clave no tiene permiso, 409 conflicto con
//     otra petición (la misma clave de idempotencia), 424 falló una dependencia externa, 429 demasiadas peticiones.
//   - MercadoPago (API de Orders): 401 token inválido o sin permiso, 429 cuota agotada; 409 solo con
//     `idempotency_key_already_used`, `refund_in_progress` y `movement_operations_pending` («espera y repite»).

export const IN_DOUBT_ANSWERS = Object.freeze({
  stripe: Object.freeze({ statuses: Object.freeze([401, 403, 409, 424, 429]), codes: Object.freeze({}) }),
  mercadopago: Object.freeze({
    statuses: Object.freeze([401, 429]),
    codes: Object.freeze({ 409: Object.freeze(['idempotency_key_already_used', 'refund_in_progress', 'movement_operations_pending']) })
  })
});

export function inDoubtAnswers(gatewayId) {
  const answers = IN_DOUBT_ANSWERS[gatewayId];
  if (!answers) throw new Error(`payment-gateways: la pasarela '${gatewayId}' no dice qué respuestas dejan la acción en duda`);
  return answers;
}

/** El código de error de un cuerpo de respuesta de la pasarela, o '' (la misma lectura que hacen los adaptadores). */
export function gatewayErrorCode(body) {
  let parsed;
  try {
    parsed = typeof body === 'string' ? JSON.parse(body) : body;
  } catch {
    return '';
  }
  const first = Array.isArray(parsed?.errors) ? parsed.errors[0] : null;
  const code = first?.code ?? parsed?.error;
  return typeof code === 'string' ? code : '';
}

/**
 * La referencia ejecutable: ¿la respuesta con este status y este cuerpo deja la acción EN DUDA (como un 5xx o un corte)
 * en vez de ser la respuesta de la pasarela? Lo que devuelve false sigue el camino de siempre (rechazo traducido,
 * estado real consultado).
 */
export function isInDoubtAnswer(gatewayId, status, body) {
  if (status >= 500) return true;
  const answers = inDoubtAnswers(gatewayId);
  if (answers.statuses.includes(status)) return true;
  const codes = answers.codes[status];
  return Boolean(codes && codes.includes(gatewayErrorCode(body)));
}

/** Los casos que ejecutan las redes de los cuatro generadores contra el adaptador al pedir un cobro (`authorize`). */
export const IN_DOUBT_CASES = Object.freeze([
  { id: 'ID-1', gateway: 'stripe', status: 401, body: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } }, inDoubt: true, why: 'las credenciales del comercio, no la tarjeta' },
  { id: 'ID-2', gateway: 'stripe', status: 429, body: { error: { type: 'rate_limit_error', code: 'rate_limit' } }, inDoubt: true, why: 'demasiadas peticiones: hay que repetir' },
  { id: 'ID-3', gateway: 'stripe', status: 409, body: { error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used for the same request' } }, inDoubt: true, why: 'otra petición con la misma clave' },
  { id: 'ID-4', gateway: 'mercadopago', status: 401, body: { errors: [{ code: 'unauthorized', message: 'invalid access token' }] }, inDoubt: true, why: 'el token del comercio' },
  { id: 'ID-5', gateway: 'mercadopago', status: 429, body: { errors: [{ code: 'usage_quota_exceeded' }] }, inDoubt: true, why: 'la cuota de peticiones' },
  { id: 'ID-6', gateway: 'mercadopago', status: 409, body: { errors: [{ code: 'idempotency_key_already_used' }] }, inDoubt: true, why: 'otra petición con la misma clave' },
  // El control: un 409 de MercadoPago que ES una respuesta (el estado del negocio no lo permite) sigue siéndolo.
  { id: 'ID-7', gateway: 'mercadopago', status: 409, body: { errors: [{ code: 'cannot_capture_order' }] }, inDoubt: false, why: 'un conflicto de estado del negocio es una respuesta' }
]);

/** Los casos de una pasarela. */
export function inDoubtCasesFor(gatewayId) {
  return IN_DOUBT_CASES.filter((entry) => entry.gateway === gatewayId);
}

// ─── Un cobro que la pasarela no conoce (G3, corrida payment-dotnet, 2026-11-28) ─────────────────────────────────────
//
// `PaymentReconciliation.consult` daba por fallido (notReceived) cualquier cobro que la pasarela dijera no conocer,
// estuviera en el estado que estuviera. El diseño (la regla del barrido y REV-PAYMENTS-RECONCILE-INFLIGHT-NOTFOUND) lo
// limita a la petición que no llegó nunca: un cobro en vuelo de una acción de seguimiento (capturing, canceling,
// refunding) ya existía en la pasarela. La consulta no conoce el estado del cobro, pero sí si tiene el id de la
// pasarela: sin él, la petición no llegó y es notReceived; con él, consult devuelve NOT_FOUND SIN aplicar nada y lo
// decide el handler con su regla (notFoundSweepNote).

/** La referencia ejecutable: ¿consult aplica notReceived ante un NOT_FOUND? Solo sin id de la pasarela. */
export function notFoundAppliesNotReceived(gatewayPaymentId) {
  return gatewayPaymentId === null || gatewayPaymentId === undefined || gatewayPaymentId === '';
}

export const NOT_FOUND_CASES = Object.freeze([
  { id: 'NF-1', gatewayPaymentId: null, appliesNotReceived: true, why: 'la petición no llegó nunca a la pasarela' },
  { id: 'NF-2', gatewayPaymentId: 'pi_known', appliesNotReceived: false, why: 'la pasarela lo conoció: lo decide la regla del barrido' }
]);

/** La nota del handler del barrido sobre un NOT_FOUND con id, con los estados del diseño. */
export function notFoundSweepNote(payments) {
  const followUps = ['capture', 'void', 'refund'].map((action) => payments[action]?.inFlight).filter(Boolean);
  const record = payments.record?.gatewayRef ?? 'gatewayPaymentId';
  return (
    'NOT_FOUND: consult solo da el cobro por fallido (notReceived) cuando no tiene ' + record + ', porque entonces la ' +
    'petición no llegó nunca a la pasarela. Si lo tiene, la pasarela lo conoció y ahora no lo encuentra: consult no aplica ' +
    'nada y lo decides aquí con las reglas del barrido. ' +
    (followUps.length > 0
      ? `En ${followUps.join(', ')} la pasarela ya le dio ${record}: que no lo conozca NO es que no recibiera la acción en ` +
        'vuelo (eso lo contesta conociendo el cobro, y es un desenlace que lo devuelve a su origen como un rechazo). Qué ' +
        'se hace con un cobro en vuelo que la pasarela no conoce lo dice la regla del barrido del diseño ' +
        '(REV-PAYMENTS-RECONCILE-INFLIGHT-NOTFOUND); no lo devuelvas a su origen por tu cuenta. '
      : '') +
    'En pending se da por fallido con notReceived, como dice el diseño. En los demás estados, si ninguna regla lo dice, el ' +
    'cobro se queda como está para la siguiente pasada: no se da por fallido a ciegas un cobro que la pasarela conoció.'
  );
}

// ─── Cada cobro aislado, sin tragarse lo inesperado (G6, corrida payment-dotnet, 2026-11-28) ─────────────────────────
//
// La regla del barrido «cada cobro aislado» prohíbe abortar la pasada por un cobro, y sin decir más cada agente la
// cumplió a su manera: keel-spring y keel-go registraban un aviso, keel-nest acumulaba lo inesperado y lo lanzaba al final,
// y keel-dotnet lo atrapaba todo y lo descartaba SIN RASTRO (su capa Application no registra: lanza). Un fallo inesperado
// descartado en silencio solo se ve como un cobro que nunca se resuelve. La regla, la misma en los cuatro: se descarta solo
// lo esperado —la pasarela no contesta, otro cambió el cobro a la vez, un error del diseño—, porque el cobro sigue reclamado
// y la siguiente pasada lo vuelve a mirar; lo demás se acumula y se lanza al final de la pasada, y lo registra el reloj o el
// cronómetro que la ejecuta (los cuatro registran el fallo de una pasada sin morir).

/**
 * La nota del handler del barrido de pagos sobre los fallos de cada cobro. Neutral: la escriben igual los cuatro
 * generadores, con sus nombres en `names` ({ unavailable, conflict, domain, aggregate }).
 */
export function sweepIsolationNote(names) {
  return (
    'CADA COBRO AISLADO: el fallo de un cobro no aborta la pasada, pero tampoco se descarta sin rastro. Descarta solo lo ' +
    `esperado —la pasarela no contesta (${names.unavailable}), otro cambió el cobro a la vez (${names.conflict}) o un error ` +
    `del diseño (${names.domain})—: el cobro sigue reclamado y la siguiente pasada lo vuelve a mirar. Cualquier otro fallo ` +
    `sigue con los demás cobros, se acumula y se lanza al acabar la pasada (${names.aggregate}), para que lo registre el ` +
    'reloj que la ejecuta. Un catch que lo descarta todo esconde un defecto que solo se ve como un cobro que nunca se resuelve.'
  );
}

export function gatewayTranslation(gatewayId) {
  const translation = GATEWAY_TRANSLATIONS[gatewayId];
  if (!translation) throw new Error(`payment-gateways: la pasarela '${gatewayId}' no tiene traducción`);
  return translation;
}

// ─── Las monedas: la tabla del DOMINIO (G5, evaluación de las corridas payment, 2026-11-30) ───────────────────────────
//
// Los decimales de la unidad menor de cada moneda VIGENTE de ISO 4217: 12.50 EUR son 1250 céntimos y 12.500 IQD son
// 12500 fils. Es la List One de ISO 4217 (la publicada el `CURRENCY_TABLE_PUBLISHED`) sin las trece entradas que no
// tienen unidad menor (metales, DEG, códigos de prueba: XAU, XDR, XTS, XXX…), que no se cobran.
//
// Hasta G5 era la tabla entera del JDK (218 códigos): mezclaba 53 monedas retiradas (ESP, DEM, VEF…) y no tenía UYW. El
// diseño pide «código vigente de ISO 4217» (CURRENCY_UNKNOWN) y que el importe no tenga más decimales que los de la
// moneda (AMOUNT_SCALE_INVALID), y las dos cosas se deciden en el DOMINIO, adonde no llegaba ninguna tabla: los cuatro
// agentes escribieron la suya (keel-spring con java.util.Currency, que acepta ESP; keel-dotnet con 158 códigos). Ahora
// los cuatro generadores la emiten en el dominio (`Currencies`, en el paquete de los pagos) y el `MoneyAmounts` de
// infraestructura la lee: una sola tabla por servidor, y la misma en los cuatro.
//
// Tabla y no plataforma: `Intl` de JavaScript (CLDR) discrepa en 25 monedas, IQD entre ellas (0 decimales en vez de 3),
// y con él un cobro de 12.500 IQD saldría como 13 en la unidad de la pasarela; el JDK no tiene UYW. payment-check compara
// en cada pasada el JDK con esta tabla, con `JDK_MISSING_CURRENCIES` como única diferencia admitida.
//
// Una moneda que no está aquí no se cobra: el dominio la rechaza y el adaptador también.

/** La fecha de publicación de la List One de ISO 4217 de la que sale la tabla. */
export const CURRENCY_TABLE_PUBLISHED = '2026-09-17';

const MINOR_UNIT_EXCEPTIONS = {
  0: 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF',
  3: 'BHD IQD JOD KWD LYD OMR TND',
  4: 'CLF UYW'
};

const TWO_DIGIT_CURRENCIES =
  'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CNY COP ' +
  'COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR ' +
  'JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN ' +
  'NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL ' +
  'THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED VES WST XAD XCD XCG YER ZAR ZMW ZWG';

/** Código ISO 4217 vigente → decimales de su unidad menor. Ordenado por código. */
export const CURRENCY_MINOR_UNITS = Object.freeze(
  Object.fromEntries(
    [
      ...TWO_DIGIT_CURRENCIES.split(' ').map((code) => [code, 2]),
      ...Object.entries(MINOR_UNIT_EXCEPTIONS).flatMap(([digits, codes]) => codes.split(' ').map((code) => [code, Number(digits)]))
    ].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  )
);

/** Las vigentes que el JDK no conoce: la única diferencia con `java.util.Currency` que admite payment-check. */
export const JDK_MISSING_CURRENCIES = Object.freeze(['UYW']);

/**
 * La referencia ejecutable de `Currencies.minorUnits`: los decimales de la moneda, o null si no es un código vigente
 * (CURRENCY_UNKNOWN). El código se compara tal cual: «eur» no es EUR.
 */
export function currencyDigits(code) {
  return typeof code === 'string' && Object.hasOwn(CURRENCY_MINOR_UNITS, code) ? CURRENCY_MINOR_UNITS[code] : null;
}

/**
 * La referencia ejecutable de `Currencies.fitsScale`: ¿el importe (su texto decimal) se escribe en la moneda SIN
 * redondear? Los ceros a la derecha no cuentan (12.500 EUR son 12.50), que es lo que hace `MoneyAmounts` al convertir:
 * lo que no cabe es lo que habría que redondear (AMOUNT_SCALE_INVALID). Una moneda que no es vigente no admite ninguno.
 */
export function amountFitsCurrency(amount, code) {
  const digits = currencyDigits(code);
  if (digits === null) return false;
  const [, fraction = ''] = String(amount).split('.');
  return fraction.replace(/0+$/, '').length <= digits;
}

/** Los casos que ejecutan las redes de los cuatro generadores contra su `Currencies` emitido. */
export const CURRENCY_CASES = Object.freeze([
  { id: 'CU-1', currency: 'EUR', amount: '12.50', digits: 2, fits: true, why: 'dos decimales en una moneda de dos' },
  { id: 'CU-2', currency: 'EUR', amount: '12.505', digits: 2, fits: false, why: 'habría que redondear el tercer decimal' },
  { id: 'CU-3', currency: 'EUR', amount: '12.500', digits: 2, fits: true, why: 'los ceros a la derecha no cuentan' },
  { id: 'CU-4', currency: 'JPY', amount: '1250', digits: 0, fits: true, why: 'una moneda sin decimales' },
  { id: 'CU-5', currency: 'JPY', amount: '12.5', digits: 0, fits: false, why: 'un decimal en una moneda sin ninguno' },
  { id: 'CU-6', currency: 'IQD', amount: '12.500', digits: 3, fits: true, why: 'tres decimales (Intl diría cero)' },
  { id: 'CU-7', currency: 'UYW', amount: '1.2345', digits: 4, fits: true, why: 'vigente con cuatro decimales, aunque el JDK no la tenga' },
  { id: 'CU-8', currency: 'ESP', amount: '10', digits: null, fits: false, why: 'retirada: el JDK la conoce, ISO 4217 ya no' },
  { id: 'CU-9', currency: 'XAU', amount: '1', digits: null, fits: false, why: 'vigente pero sin unidad menor: no se cobra' },
  { id: 'CU-10', currency: 'eur', amount: '1', digits: null, fits: false, why: 'el código se compara tal cual' }
]);

/**
 * La nota del handler sobre la moneda y el importe, o null si la operación no cobra ni mueve un importe de la capa
 * payments. Neutral: la escriben igual los cuatro generadores, con sus nombres en `names`
 * ({ table: dónde está la clase, digits: la llamada que da los decimales, fits: la que dice si cabe, absent: lo que
 * devuelve `digits` con una moneda que no es vigente, platform: lo que NO hay que usar en ese lenguaje }).
 */
export function currencyNote(payments, operationName, names) {
  if (!payments) return null;
  const lines = [];
  if (payments.charge?.operation === operationName) {
    const currency = payments.charge.currency ?? {};
    const source = currency.input
      ? `la moneda es el campo ${currency.input} del mensaje`
      : currency.parameter
        ? `la moneda es el parámetro de despliegue ${currency.parameter} (service.parameters)`
        : 'la moneda es la que declare la capa';
    lines.push(`${source}; el importe, ${payments.charge.amount ?? 'el de la capa'}`);
  }
  for (const action of ['capture', 'refund']) {
    const spec = payments[action];
    if (spec?.operation === operationName && spec.amount) {
      lines.push(`el importe es el campo ${spec.amount} del mensaje, en la moneda del cobro guardado`);
    }
  }
  if (lines.length === 0) return null;
  return (
    `MONEDA E IMPORTE: ${lines.join('; ')}. La tabla de las monedas vigentes de ISO 4217 está en ${names.table}: ` +
    `${names.digits} da los decimales de la moneda (${names.absent} si no es vigente) y ${names.fits} dice si el importe ` +
    'se escribe en ella sin redondear (los ceros a la derecha no cuentan). Compruébalo ANTES de llamar a la pasarela, con ' +
    `los errores que el diseño declare para la moneda desconocida y para los decimales de más. No escribas otra tabla ni le ` +
    `preguntes a la plataforma (${names.platform}): el MoneyAmounts que convierte el importe para la pasarela lee esta ` +
    'misma, y una moneda que el dominio aceptara y él no rompería el cobro después de registrarlo.'
  );
}

/**
 * Lo que dice el comentario del puerto de la pasarela sobre un RECHAZO, el mismo en los cuatro (sonda card-charges-mongo,
 * 2026-12-14): solo nombraba el error de indisponible, y el agente de keel-go dedujo de la firma que un token rechazado
 * subía como error genérico (y lo dio como hueco del diseño). El adaptador de build ya lo devuelve como desenlace.
 */
export const AUTHORIZE_REJECTION_NOTE = 'Un rechazo del emisor (la tarjeta o el token no sirven) NO es un error: vuelve como un desenlace failed con su motivo neutro.';
