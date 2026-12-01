// `gatewayFails` (G13 de PLAN-CORRIDAS-PAYMENT-1130.md): la pasarela de prueba responde a una llamada de UN cobro con un
// fallo que deja la acción EN DUDA, en la forma de cada pasarela. Lo que se fija aquí es la referencia que renderizan los
// cuatro arneses: qué admite, con qué cuerpo, y que ese cuerpo lo lea como duda la MISMA regla que los adaptadores
// (`isInDoubtAnswer`).

import test from 'node:test';
import assert from 'node:assert/strict';
import { PAYMENT_GATEWAYS } from '../src/lib/gen/infra-catalog.js';
import { isInDoubtAnswer, IN_DOUBT_ANSWERS } from '../src/lib/gen/payment-gateways.js';
import {
  GATEWAY_FAILS_CASES,
  GATEWAY_FAILS_TARGETS,
  PAYMENT_PROBES,
  gatewayFailsAccepts,
  gatewayFailsBody,
  gatewayFailsMessage,
  gatewayFailsStatuses
} from '../src/lib/gen/payment-probes.js';

const GATEWAYS = Object.keys(PAYMENT_PROBES);

test('cada pasarela del catálogo dice cómo falla a una llamada, y solo nombra llamadas que su doble tiene', () => {
  assert.deepEqual(Object.keys(GATEWAY_FAILS_TARGETS).sort(), Object.keys(PAYMENT_GATEWAYS).sort());
  for (const gateway of GATEWAYS) {
    for (const [call, target] of Object.entries(GATEWAY_FAILS_TARGETS[gateway])) {
      assert.ok(PAYMENT_PROBES[gateway].calls[call], `${gateway}: ${call} no es una llamada del doble`);
      assert.ok(['path', 'body-reference', 'body-id', 'query-reference'].includes(target), `${gateway}.${call}: ${target}`);
      // Por la ruta solo si la ruta lleva el id.
      if (target === 'path') assert.match(PAYMENT_PROBES[gateway].calls[call].path, /\[\^\/\]\+/, `${gateway}.${call}`);
    }
  }
});

test('lo que admite el helper es exactamente lo que deja la acción en duda, y su cuerpo lo deja en duda', () => {
  for (const gateway of GATEWAYS) {
    for (let status = 400; status <= 599; status++) {
      const accepted = gatewayFailsAccepts(gateway, status);
      if (!accepted) {
        assert.throws(() => gatewayFailsBody(gateway, status), /es una respuesta de la pasarela/, `${gateway} ${status}`);
        continue;
      }
      const body = gatewayFailsBody(gateway, status);
      assert.equal(isInDoubtAnswer(gateway, status, body), true, `${gateway} ${status}`);
      // Sin código de rechazo de negocio.
      assert.doesNotMatch(JSON.stringify(body), /decline_code|status_detail|cc_rejected/, `${gateway} ${status}`);
    }
    // Los 4xx admitidos son los de IN_DOUBT_ANSWERS, por status o por código.
    const answers = IN_DOUBT_ANSWERS[gateway];
    assert.deepEqual(gatewayFailsStatuses(gateway), [...new Set([...answers.statuses, ...Object.keys(answers.codes).map(Number)])].sort((a, b) => a - b));
  }
});

test('los casos GF-* son los que mide cada arnés, y el mensaje del rechazo nombra la salida', () => {
  for (const gateway of GATEWAYS) {
    for (const item of GATEWAY_FAILS_CASES) {
      assert.equal(gatewayFailsAccepts(gateway, item.status), item.accepted, `${gateway} ${item.id}`);
      assert.ok(GATEWAY_FAILS_TARGETS[gateway][item.call], `${gateway} ${item.id}: ${item.call}`);
    }
  }
  assert.match(gatewayFailsMessage('stripe', 400), /gatewayRejects o gatewayDeclines/);
});

// G15 (corrida payment-dotnet, 2026-12-01): `gatewayCurrency(referencia, moneda)`. El doble habla la moneda de CADA cobro, con
// los decimales de la tabla de keel-core, y el adaptador la lee de la respuesta para convertir el importe.
test('gatewayCurrency: los casos GC-* contra la referencia, con la tabla entera de keel-core (G15)', async () => {
  const { CURRENCY_MINOR_UNITS } = await import('../src/lib/gen/payment-gateways.js');
  const { GATEWAY_CURRENCY_CASES, gatewayCurrencyRows, gatewayMinorUnits } = await import('../src/lib/gen/payment-probes.js');
  for (const item of GATEWAY_CURRENCY_CASES) {
    const currency = item.currency ?? 'EUR';
    if (item.minor === null) assert.throws(() => gatewayMinorUnits(item.amount, currency), item.id);
    else assert.equal(gatewayMinorUnits(item.amount, currency), item.minor, item.id);
  }
  assert.deepEqual(Object.fromEntries(gatewayCurrencyRows(12).flat()), CURRENCY_MINOR_UNITS, 'las filas son la tabla entera');
  assert.ok(gatewayCurrencyRows(12).every((row) => row.length <= 12));
});
