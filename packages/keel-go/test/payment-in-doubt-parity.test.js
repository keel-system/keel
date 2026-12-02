// G3 y G4 de la evaluación de las corridas payment (2026-11-30), en los cuatro generadores sobre payment-checkout:
//
//   - G3: la consulta del barrido solo da por fallido (notReceived) un cobro sin id de la pasarela, y la nota del handler
//     del barrido dice qué hacer con el resto (notFoundSweepNote de keel-core). La EJECUTAN payment-check (keel-spring) y
//     test/payments.test.js (keel-nest); aquí se ata la guarda de los cuatro.
//   - G4: el predicado de cada adaptador lleva los status y los códigos de IN_DOUBT_ANSWERS de keel-core, y ninguno deja
//     un `>= 500` suelto delante de la duda. Lo EJECUTAN payment-check, test/payments.test.js de keel-nest y las pruebas
//     emitidas de keel-dotnet (cs-check) y de keel-go (los `<pasarela>_test.go`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { inDoubtAnswers, notFoundSweepNote, sweepIsolationNote } from '@keel-system/keel-core/gen/payment-gateways';
import { GATEWAY_FAILS_TARGETS, gatewayFailsBody, gatewayFailsStatuses } from '@keel-system/keel-core/gen/payment-probes';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };

/** La guarda del id en la consulta de cada generador: sin ella, notReceived para todo NOT_FOUND. */
const NOT_FOUND_GUARD = {
  'keel-go': 'if gatewayPaymentID != "" {',
  'keel-dotnet': 'if (string.IsNullOrEmpty(gatewayPaymentId))',
  'keel-nest': "if (gatewayPaymentId == null || gatewayPaymentId === '') {",
  'keel-spring': 'if (gatewayPaymentId == null || gatewayPaymentId.isEmpty()) {'
};

const compact = (text) => text.replace(/\/\/\s?|\*\s?|\s+/g, ' ').replace(/\s+/g, ' ');

for (const [generator, plan] of Object.entries(GENERATORS)) {
  for (const gateway of ['stripe', 'mercadopago']) {
    test(`${generator} (${gateway}): la consulta del barrido no da por fallido lo que la pasarela conoció, y la nota lo dice`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
      const { files, model } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: gateway, broker: 'rabbitmq' } });
      // El archivo que DEFINE la consulta (en keel-go vive en payment_outcomes.go; en los demás, junto a sus ajustes).
      const reconciliation = files.find((file) => !/test/i.test(file.path) && /[Cc]onsult\((String reference|string reference|reference: string|ctx context\.Context, reference)/.test(file.content));
      assert.ok(reconciliation, 'no se encuentra PaymentReconciliation');
      assert.ok(reconciliation.content.includes(NOT_FOUND_GUARD[generator]), `${generator}: consult sin la guarda del id`);
      const sweep = model.payments.reconciliation.sweep.toLowerCase();
      const handler = files.find((file) => /handler/i.test(path.basename(file.path)) && path.basename(file.path).replace(/[-_]/g, '').toLowerCase().startsWith(sweep));
      assert.ok(handler, 'no se encuentra el handler del barrido');
      assert.ok(compact(handler.content).includes(compact(notFoundSweepNote(model.payments))), `${generator}: falta la nota del NOT_FOUND`);
      // G6: cada cobro aislado, sin tragarse lo inesperado. Lo común de la nota, sin los nombres de cada lenguaje.
      const isolation = sweepIsolationNote({ unavailable: 'U', conflict: 'C', domain: 'D', aggregate: 'A' });
      for (const part of [isolation.slice(0, isolation.indexOf(' (U)')), isolation.slice(isolation.indexOf('para que lo registre'))]) {
        assert.ok(compact(handler.content).includes(compact(part)), `${generator}: falta la nota de cada cobro aislado`);
      }
    });

    test(`${generator} (${gateway}): el adaptador lleva las respuestas en duda de keel-core`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
      const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: gateway, broker: 'rabbitmq' } });
      const adapter = files.find((file) => new RegExp(`${gateway}(payment)?gateway|^${gateway}\\.go$|${gateway}-payment-gateway`, 'i').test(path.basename(file.path).replace(/[-_]/g, '')) && !/test|verifier/i.test(file.path));
      assert.ok(adapter, `no se encuentra el adaptador de ${gateway}`);
      const { statuses, codes } = inDoubtAnswers(gateway);
      for (const status of statuses) assert.match(adapter.content, new RegExp(`\\b${status}\\b`), `${generator}: el adaptador no nombra ${status}`);
      for (const code of Object.values(codes).flat()) assert.ok(adapter.content.includes(`"${code}"`), `${generator}: falta el código ${code}`);
      // Ningún 5xx suelto delante de un unavailable: el que queda en el predicado es el único.
      assert.doesNotMatch(adapter.content, /(status|Status)\(?\)?\s*>=\s*500\)?\s*\{?\s*\n?\s*(throw|return [^\n]*unavailable)/i);
    });
  }
}

// G13 de PLAN-CORRIDAS-PAYMENT-1130.md: `gatewayFails(llamada, referencia, status)` en el arnés de los cuatro, con el
// nombre de cada lenguaje, la guarda de los 4xx de IN_DOUBT_ANSWERS, el cuerpo de keel-core y la forma de apuntar cada
// llamada de GATEWAY_FAILS_TARGETS. Lo EJECUTAN stub-check de keel-dotnet y keel-go (WireMock real), la prueba
// test/payment-harness.test.js de keel-nest y payment-check y compile-check de keel-spring.
const GATEWAY_FAILS = {
  'keel-go': { harness: /tests\/integration\/payment_gateway_test\.go$/, helper: 'func (s *Scenario) GatewayFails(call GatewayCall, reference string, status int)' },
  'keel-dotnet': { harness: /Support\/PaymentGateway\.cs$/, helper: 'protected static Task GatewayFails(GatewayCall call, string reference, int status)' },
  'keel-nest': { harness: /support\/payment-gateway\.ts$/, helper: 'export async function gatewayFails(call: GatewayCall, reference: string, status: number)' },
  'keel-spring': { harness: /AbstractFlowIT\.java$/, helper: 'protected static void gatewayFails(GatewayCall call, String reference, int status)' }
};

for (const [generator, plan] of Object.entries(GENERATORS)) {
  for (const gateway of ['stripe', 'mercadopago']) {
    test(`${generator} (${gateway}): el arnés trae gatewayFails con la guarda, los cuerpos y las rutas de keel-core (G13)`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
      const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: gateway, broker: 'rabbitmq' } });
      const harness = files.find((file) => GATEWAY_FAILS[generator].harness.test(file.path));
      assert.ok(harness, `${generator}: no se encuentra el arnés de la pasarela`);
      assert.ok(harness.content.includes(GATEWAY_FAILS[generator].helper), `${generator}: falta el helper`);
      assert.ok(harness.content.includes(gatewayFailsStatuses(gateway).join(', ')), `${generator}: la guarda no lleva los 4xx de IN_DOUBT_ANSWERS`);
      for (const status of [...gatewayFailsStatuses(gateway), 500]) {
        const body = JSON.stringify(gatewayFailsBody(gateway, status));
        const code = body.match(/"(?:code|type)":"([^"]+)"/)[1];
        assert.ok(harness.content.includes(code), `${generator}: falta el cuerpo del ${status} (${code})`);
      }
      for (const target of new Set(Object.values(GATEWAY_FAILS_TARGETS[gateway]))) assert.ok(harness.content.includes(`"${target}"`) || harness.content.includes(`'${target}'`), `${generator}: falta ${target}`);
    });
  }
}

// G15 (corrida payment-dotnet, 2026-12-01): `gatewayCurrency(referencia, moneda)` en el arnés de los cuatro, con la tabla
// ENTERA de keel-core y el mensaje del código desconocido de keel-core. Lo EJECUTAN stub-check de keel-dotnet y keel-go
// (WireMock real), test/payment-harness.test.js de keel-nest y, contra el adaptador, payment-check de keel-spring.
const GATEWAY_CURRENCY = {
  'keel-go': { harness: /tests\/integration\/payment_gateway_test\.go$/, helper: 'func (s *Scenario) GatewayCurrency(reference, currency string)', entry: (code, digits) => `"${code}": ${digits},` },
  'keel-dotnet': { harness: /Support\/PaymentGateway\.cs$/, helper: 'protected static void GatewayCurrency(string reference, string currency)', entry: (code, digits) => `["${code}"] = ${digits},` },
  'keel-nest': { harness: /support\/payment-gateway\.ts$/, helper: 'export function gatewayCurrency(reference: string, currency: string): void', entry: (code, digits) => `${code}: ${digits}` },
  'keel-spring': { harness: /AbstractFlowIT\.java$/, helper: 'protected static void gatewayCurrency(String reference, String currency)', entry: (code, digits) => `Map.entry("${code}", ${digits})` }
};

for (const [generator, plan] of Object.entries(GENERATORS)) {
  for (const gateway of ['stripe', 'mercadopago']) {
    test(`${generator} (${gateway}): el arnés trae gatewayCurrency con la tabla entera de keel-core (G15)`, async () => {
      const { CURRENCY_MINOR_UNITS } = await import('@keel-system/keel-core/gen/payment-gateways');
      const { gatewayCurrencyMessage } = await import('@keel-system/keel-core/gen/payment-probes');
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
      const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: gateway, broker: 'rabbitmq' } });
      const harness = files.find((file) => GATEWAY_CURRENCY[generator].harness.test(file.path));
      assert.ok(harness.content.includes(GATEWAY_CURRENCY[generator].helper), `${generator}: falta el helper`);
      for (const [code, digits] of Object.entries(CURRENCY_MINOR_UNITS)) {
        assert.ok(harness.content.includes(GATEWAY_CURRENCY[generator].entry(code, digits)), `${generator}: falta ${code}`);
      }
      const [before] = gatewayCurrencyMessage('\u0000').split('\u0000');
      assert.ok(harness.content.includes(before.replace(/'$/, '')), `${generator}: el mensaje del código desconocido no es el de keel-core`);
    });
  }
}

// G16 y G17 (corrida payment-go, 2026-12-01): la captura que la pasarela da por fallida (`gatewayCaptureFails`) y la
// consulta retenida (`gatewayAnswersLate` con la llamada de estado) en el arnés de los cuatro. Lo EJECUTAN stub-check de
// keel-dotnet, keel-go y keel-nest (WireMock real) y test/payment-harness.test.js de keel-nest.
const CAPTURE_FAILS_AND_LATE_STATUS = {
  'keel-go': { harness: GATEWAY_CURRENCY['keel-go'].harness, helper: 'func (s *Scenario) GatewayCaptureFails(reference, reason string)', status: '\tcase CallStatus:' },
  'keel-dotnet': { harness: GATEWAY_CURRENCY['keel-dotnet'].harness, helper: 'protected static Task GatewayCaptureFails(string reference, string reason)', status: 'GatewayCall.Status => ReportsLate(reference, status, delayMs)' },
  'keel-nest': { harness: GATEWAY_CURRENCY['keel-nest'].harness, helper: 'export async function gatewayCaptureFails(reference: string, reason: string): Promise<void>', status: "if (call === 'STATUS') {" },
  'keel-spring': { harness: GATEWAY_CURRENCY['keel-spring'].harness, helper: 'protected static void gatewayCaptureFails(String reference, String reason)', status: 'case STATUS -> {' }
};

for (const [generator, plan] of Object.entries(GENERATORS)) {
  for (const gateway of ['stripe', 'mercadopago']) {
    test(`${generator} (${gateway}): el arnés trae la captura fallida y la consulta retenida (G16, G17)`, () => {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
      const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: gateway, broker: 'rabbitmq' } });
      const expected = CAPTURE_FAILS_AND_LATE_STATUS[generator];
      const harness = files.find((file) => expected.harness.test(file.path));
      assert.ok(harness.content.includes(expected.helper), `${generator}: falta gatewayCaptureFails`);
      assert.ok(harness.content.includes(expected.status), `${generator}: gatewayAnswersLate no admite la consulta de estado`);
    });
  }
}
