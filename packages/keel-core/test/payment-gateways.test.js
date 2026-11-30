// Lo que cada pasarela exige al adaptador, como datos neutrales (keel-core/gen/payment-gateways.js):
// la matriz de paridad, la traducción de los rechazos, las claves que viajan a la pasarela y las
// unidades menores de cada moneda. Lo consumen keel-spring y keel-nest; si uno de los dos lo
// escribiera por su cuenta, un reintento por el otro servidor no repetiría la clave.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { schemaPathFor } from '../src/index.js';
import { FAILURE_REASONS } from '../src/lib/payment-vocabulary.js';
import { PAYMENT_GATEWAYS } from '../src/lib/gen/infra-catalog.js';
import { paymentProbesFor } from '../src/lib/gen/payment-probes.js';
import {
  CURRENCY_CASES,
  CURRENCY_MINOR_UNITS,
  CURRENCY_TABLE_PUBLISHED,
  JDK_MISSING_CURRENCIES,
  amountFitsCurrency,
  currencyDigits,
  currencyNote,
  sweepIsolationNote,
  GATEWAY_REQUIREMENTS,
  GATEWAY_STATES,
  GATEWAY_TRANSLATIONS,
  checkGatewaySupport,
  gatewayCoverage,
  gatewayRequirements,
  gatewayTranslation,
  paymentIdempotencyKey,
  savedMethodIdempotencyKey
} from '../src/lib/gen/payment-gateways.js';

const payments = (extra = {}) => ({ flow: 'authorize-capture', capabilities: [], ...extra });
const gatewayIds = Object.keys(PAYMENT_GATEWAYS);

test('toda celda de la matriz existe para TODAS las pasarelas del catálogo, con estado y porqué', () => {
  // Una pasarela nueva sin su columna entera sería una pasarela que genera sin que nadie haya
  // dicho qué cubre: la forma exacta del fallo que la matriz existe para impedir.
  for (const [key, row] of Object.entries(GATEWAY_REQUIREMENTS)) {
    for (const id of gatewayIds) {
      const cell = row[id];
      assert.ok(cell, `${key}: sin celda para ${id}`);
      assert.ok(GATEWAY_STATES.includes(cell.state), `${key}/${id}: estado desconocido`);
      assert.ok(cell.why?.length > 10, `${key}/${id}: el porqué tiene que decir algo`);
    }
  }
});

test('la matriz cubre todo lo que la capa puede exigir', () => {
  const schema = JSON.parse(fs.readFileSync(schemaPathFor('payments'), 'utf8'));
  const declarable = [...schema.properties.flow.enum.map((flow) => `flow:${flow}`), ...schema.properties.capabilities.items.enum];
  assert.deepEqual(declarable.filter((key) => !GATEWAY_REQUIREMENTS[key]), []);
});

test('lo que exige un diseño son su flujo y sus capacidades', () => {
  assert.deepEqual(gatewayRequirements(payments({ capabilities: ['partial-refund'] })), ['flow:authorize-capture', 'partial-refund']);
  assert.deepEqual(gatewayRequirements(undefined), []);
});

test('una capacidad no cubierta es error, una sin verificar es aviso', () => {
  const layers = { payments: payments({ capabilities: ['partial-capture', 'off-session'] }) };
  assert.deepEqual(checkGatewaySupport(layers, 'stripe'), { errors: [], warnings: [] });
  const mp = checkGatewaySupport(layers, 'mercadopago');
  assert.equal(mp.errors.length, 1);
  assert.match(mp.errors[0], /partial-capture/);
  assert.equal(mp.warnings.length, 1);
  assert.match(mp.warnings[0], /off-session/);
});

test('la cobertura dice qué pasarelas pueden servir el diseño', () => {
  const coverage = gatewayCoverage({ payments: payments({ capabilities: ['partial-capture'] }) }, gatewayIds);
  assert.deepEqual(coverage.filter((entry) => entry.errors.length === 0).map((entry) => entry.id), ['stripe']);
});

test('toda pasarela del catálogo tiene su traducción, y cada rechazo cae en un motivo del vocabulario neutro', () => {
  for (const id of gatewayIds) {
    const translation = gatewayTranslation(id);
    assert.ok(translation.referenceKey, `${id}: sin clave de la referencia`);
    assert.ok(translation.savedMethodSteps.length === 2, `${id}: guardar un medio son dos pasos`);
    for (const [code, reason] of translation.declines) {
      assert.ok(FAILURE_REASONS.includes(reason), `${id}: ${code} → ${reason}, que no es del vocabulario`);
    }
    const codes = translation.declines.map(([code]) => code);
    assert.equal(new Set(codes).size, codes.length, `${id}: un código de rechazo repetido`);
  }
  assert.throws(() => gatewayTranslation('paypal'), /no tiene traducción/);
  assert.deepEqual(Object.keys(GATEWAY_TRANSLATIONS).sort(), [...gatewayIds].sort());
});

test('el doble de prueba de cada pasarela habla con los mismos códigos que traduce el adaptador', () => {
  // payment-probes.js dice qué código devuelve el doble para cada motivo; si el adaptador no lo
  // tradujera a ESE motivo, los escenarios medirían el doble y no el servidor.
  for (const id of gatewayIds) {
    const declines = new Map(gatewayTranslation(id).declines);
    for (const [reason, code] of Object.entries(paymentProbesFor(id).declines)) {
      const translated = declines.get(code) ?? 'declined';
      // notReceived no lo produce un rechazo: lo pone el barrido cuando la pasarela no conoce el cobro.
      if (reason === 'notReceived') continue;
      assert.equal(translated, reason, `${id}: el doble manda ${code} para ${reason} y el adaptador lo lee como ${translated}`);
    }
  }
});

test('la clave de idempotencia sale de la referencia de negocio y de la acción, nunca de un aleatorio', () => {
  assert.equal(paymentIdempotencyKey('ch-1', 'authorize'), 'ch-1:authorize');
  assert.equal(paymentIdempotencyKey('ch-1', 'authorize'), paymentIdempotencyKey('ch-1', 'authorize'));
  assert.equal(savedMethodIdempotencyKey('tok_1', 'customer'), 'save:tok_1:customer');
});

test('las unidades menores son las de las monedas VIGENTES de ISO 4217, no las de Intl ni las retiradas del JDK', () => {
  assert.match(CURRENCY_TABLE_PUBLISHED, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(CURRENCY_MINOR_UNITS.EUR, 2);
  assert.equal(CURRENCY_MINOR_UNITS.JPY, 0);
  assert.equal(CURRENCY_MINOR_UNITS.IQD, 3);
  assert.equal(CURRENCY_MINOR_UNITS.CLF, 4);
  assert.equal(CURRENCY_MINOR_UNITS.UYW, 4, 'UYW es vigente con cuatro decimales (el JDK no la tiene)');
  assert.equal(CURRENCY_MINOR_UNITS.XAU, undefined, 'el oro no tiene unidad menor: no se cobra');
  for (const retired of ['ESP', 'DEM', 'FRF', 'VEF', 'HRK', 'SLL', 'ZWL']) {
    assert.equal(CURRENCY_MINOR_UNITS[retired], undefined, `${retired} está retirada`);
  }
  // La List One de 2026-09-17: 178 entradas, de las que 13 no tienen unidad menor.
  assert.equal(Object.keys(CURRENCY_MINOR_UNITS).length, 165);
  assert.deepEqual(Object.keys(CURRENCY_MINOR_UNITS), [...Object.keys(CURRENCY_MINOR_UNITS)].sort());
  for (const [code, digits] of Object.entries(CURRENCY_MINOR_UNITS)) {
    assert.match(code, /^[A-Z]{3}$/);
    assert.ok([0, 2, 3, 4].includes(digits), `${code}: ${digits}`);
  }
  for (const code of JDK_MISSING_CURRENCIES) assert.ok(code in CURRENCY_MINOR_UNITS, code);
  // El motivo de que sea tabla y no plataforma: Intl (CLDR) no dice lo mismo. Si un día coincidiera
  // en todas, la tabla seguiría siendo la fuente; este caso solo documenta que hoy no.
  const intl = (code) => new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
  assert.notEqual(intl('IQD'), CURRENCY_MINOR_UNITS.IQD);
});

test('G5: currencyDigits y amountFitsCurrency, la referencia del Currencies que emiten los cuatro, cumplen sus casos', () => {
  assert.deepEqual(CURRENCY_CASES.map((entry) => entry.id), CURRENCY_CASES.map((_, index) => `CU-${index + 1}`));
  for (const entry of CURRENCY_CASES) {
    assert.equal(currencyDigits(entry.currency), entry.digits, `${entry.id}: ${entry.why}`);
    assert.equal(amountFitsCurrency(entry.amount, entry.currency), entry.fits, `${entry.id}: ${entry.why}`);
  }
  assert.equal(currencyDigits(undefined), null);
  assert.equal(currencyDigits('toString'), null, 'una propiedad heredada no es una moneda');
});

test('G5: la nota de la moneda sale en el cobro y en la acción con importe, con la fuente de la moneda y los nombres del generador', () => {
  const names = { table: 'domain.payment.Currencies', digits: 'Currencies.minorUnits(code)', fits: 'Currencies.fitsScale(amount, code)', absent: '-1', platform: 'java.util.Currency' };
  const payments = {
    charge: { operation: 'requestCharge', amount: 'amount', currency: { parameter: 'currency' } },
    refund: { operation: 'refundPayment', amount: 'amount' },
    capture: { operation: 'capturePayment', amount: null }
  };
  const charge = currencyNote(payments, 'requestCharge', names);
  assert.match(charge, /parámetro de despliegue currency/);
  assert.match(charge, /domain\.payment\.Currencies/);
  assert.match(charge, /Currencies\.fitsScale\(amount, code\)/);
  assert.match(charge, /java\.util\.Currency/);
  assert.match(currencyNote({ ...payments, charge: { ...payments.charge, currency: { input: 'currencyCode' } } }, 'requestCharge', names), /campo currencyCode del mensaje/);
  assert.match(currencyNote(payments, 'refundPayment', names), /moneda del cobro guardado/);
  assert.equal(currencyNote(payments, 'capturePayment', names), null, 'la captura sin importe no mueve ninguno');
  assert.equal(currencyNote(payments, 'getPayment', names), null);
  assert.equal(currencyNote(null, 'requestCharge', names), null);
});
import {
  REFUND_OUTCOME_CASES,
  REFUND_RESPONSE_CASES,
  REFUND_TRANSLATIONS,
  refundOutcome,
  refundResponseOutcome,
  refundSweepNote,
  tracksRefundInFlight
} from '../src/lib/gen/payment-gateways.js';

// ─── La devolución en vuelo (corrida payment-spring, 2026-11-27) ─────────────

test('toda pasarela del catálogo dice cómo localiza una devolución', () => {
  assert.deepEqual(Object.keys(REFUND_TRANSLATIONS).sort(), Object.keys(PAYMENT_GATEWAYS).sort());
  for (const [id, t] of Object.entries(REFUND_TRANSLATIONS)) {
    assert.ok(['reference', 'delta'].includes(t.locate), id);
    assert.equal(t.locate === 'reference', Boolean(t.referenceKey), `${id}: solo 'reference' lleva clave de metadata`);
  }
});

test('la referencia del desenlace de la devolución en vuelo cumple los casos RF-*', () => {
  for (const c of REFUND_OUTCOME_CASES) {
    assert.deepEqual(refundOutcome(c.gateway, c.refunds, c), c.expected, `${c.id}: ${c.what}`);
  }
  for (const c of REFUND_RESPONSE_CASES) {
    assert.deepEqual(refundResponseOutcome(c.gateway, c.knownIds, c.refunds), c.expected, `${c.id}: ${c.what}`);
  }
});

test('los casos RF-* cubren las dos pasarelas y los tres desenlaces', () => {
  for (const gateway of Object.keys(REFUND_TRANSLATIONS)) {
    const statuses = new Set(REFUND_OUTCOME_CASES.filter((c) => c.gateway === gateway).map((c) => c.expected.status));
    assert.deepEqual([...statuses].sort(), ['CAPTURED', 'PENDING', 'REFUNDED'], gateway);
  }
  const ids = [...REFUND_OUTCOME_CASES, ...REFUND_RESPONSE_CASES].map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('el acumulado no es el desenlace: leerlo así falla los casos de una devolución previa', () => {
  // El defecto de la corrida, escrito como alternativa: la suma de lo devuelto.
  const cumulative = (refunds) => ({ status: 'REFUNDED', amount: refunds.reduce((sum, r) => sum + r.amount, 0) });
  const caught = REFUND_OUTCOME_CASES.filter((c) => JSON.stringify(cumulative(c.refunds)) !== JSON.stringify(c.expected));
  assert.equal(caught.length, REFUND_OUTCOME_CASES.length);
});

test('solo un diseño con refund.reference sigue cada devolución por separado', () => {
  assert.equal(tracksRefundInFlight({ refund: { reference: 'refundRequestId' } }), true);
  assert.equal(tracksRefundInFlight({ refund: { reference: null } }), false);
  assert.equal(tracksRefundInFlight({}), false);
  assert.equal(tracksRefundInFlight(null), false);
});

test('la nota del barrido nombra la llamada, la referencia y el estado en vuelo', () => {
  const note = refundSweepNote({ refund: { inFlight: 'refunding', reference: 'refundRequestId' } }, 'x.consultRefund(...)');
  for (const fragment of ['refunding', 'refundRequestId', 'x.consultRefund(...)', 'CAPTURED', 'PENDING', 'REFUNDED']) {
    assert.ok(note.includes(fragment), fragment);
  }
});

import { DEFAULT_SAVED_CARD, incompleteSavedCardResponses, savedCardResponse } from '../src/lib/gen/payment-probes.js';
import { SAVED_CARD_FIELDS } from '../src/lib/payment-vocabulary.js';

test('el resumen incompleto quita exactamente su campo y conserva el resto, en cada pasarela', () => {
  const at = (body, route) => route.split('.').reduce((node, key) => node?.[key], body);
  for (const gateway of Object.keys(PAYMENT_GATEWAYS)) {
    const routes = gatewayTranslation(gateway).savedCard;
    const bodies = incompleteSavedCardResponses(gateway);
    assert.deepEqual(Object.keys(bodies), [...SAVED_CARD_FIELDS], gateway);
    for (const field of SAVED_CARD_FIELDS) {
      for (const [other, route] of Object.entries(routes)) {
        if (other === field) assert.equal(at(bodies[field], route), undefined, `${gateway}: ${field} sigue en ${route}`);
        else assert.equal(at(bodies[field], route), DEFAULT_SAVED_CARD[other], `${gateway}: falta ${other} al quitar ${field}`);
      }
      assert.equal(bodies[field].id, savedCardResponse(gateway).id);
    }
  }
});

// ─── G4 y G3 de la evaluación de las corridas payment (2026-11-30) ─────────────────────────────────────────────────

import {
  IN_DOUBT_ANSWERS,
  IN_DOUBT_CASES,
  NOT_FOUND_CASES,
  isInDoubtAnswer,
  notFoundAppliesNotReceived,
  notFoundSweepNote
} from '../src/lib/gen/payment-gateways.js';

test('G4: cada pasarela del catálogo dice qué respuestas dejan la acción en duda, y tiene casos', () => {
  for (const gatewayId of Object.keys(PAYMENT_GATEWAYS)) {
    assert.ok(IN_DOUBT_ANSWERS[gatewayId], `${gatewayId} no tiene IN_DOUBT_ANSWERS`);
    assert.ok(IN_DOUBT_CASES.some((entry) => entry.gateway === gatewayId && entry.inDoubt), `${gatewayId} no tiene casos`);
  }
});

test('G4: la referencia ejecutable cumple sus casos, y un 5xx sigue en duda y un rechazo del emisor no', () => {
  for (const entry of IN_DOUBT_CASES) {
    assert.equal(isInDoubtAnswer(entry.gateway, entry.status, JSON.stringify(entry.body)), entry.inDoubt, entry.id);
  }
  assert.equal(isInDoubtAnswer('stripe', 503, '{}'), true);
  assert.equal(isInDoubtAnswer('stripe', 402, JSON.stringify({ error: { type: 'card_error', decline_code: 'insufficient_funds' } })), false);
  assert.equal(isInDoubtAnswer('mercadopago', 400, JSON.stringify({ errors: [{ code: 'invalid_card_token' }] })), false);
  // La API clásica de MercadoPago dice el código en `error`, no en `errors[0].code`.
  assert.equal(isInDoubtAnswer('mercadopago', 409, JSON.stringify({ error: 'refund_in_progress' })), true);
  // Un cuerpo que no es JSON no convierte una respuesta en una duda, ni rompe.
  assert.equal(isInDoubtAnswer('mercadopago', 409, '<html>'), false);
});

test('G3: consult solo da por fallido (notReceived) lo que no tiene id de la pasarela', () => {
  for (const entry of NOT_FOUND_CASES) assert.equal(notFoundAppliesNotReceived(entry.gatewayPaymentId), entry.appliesNotReceived, entry.id);
  const payments = { record: { gatewayRef: 'gatewayPaymentId' }, capture: { inFlight: 'capturing' }, void: { inFlight: 'canceling' }, refund: { inFlight: 'refunding' } };
  const note = notFoundSweepNote(payments);
  // Corrida payment-spring (2026-11-30): la nota decía que el cobro en vuelo que la pasarela no conoce «vuelve al estado
  // del que salió», contra el diseño (una anomalía que no cambia). Eso lo decide la regla del barrido, no la nota.
  assert.match(note, /En capturing, canceling, refunding la pasarela ya le dio gatewayPaymentId: que no lo conozca NO es que no recibiera la acción/);
  assert.match(note, /REV-PAYMENTS-RECONCILE-INFLIGHT-NOTFOUND/);
  assert.doesNotMatch(note, /vuelve al estado del que salió/);
  assert.match(note, /cuando no tiene gatewayPaymentId/);
});

test('G6: la nota del barrido descarta solo lo esperado y lanza lo demás al final, con los nombres de cada generador', () => {
  const note = sweepIsolationNote({ unavailable: 'Unavailable', conflict: 'Conflict', domain: 'DomainError', aggregate: 'errors.Join' });
  for (const name of ['Unavailable', 'Conflict', 'DomainError', 'errors.Join']) assert.ok(note.includes(name), name);
  assert.match(note, /no aborta la pasada/);
  assert.match(note, /se lanza al acabar la pasada/);
  assert.match(note, /registre el reloj/);
});
