// G5 de la evaluación de las corridas payment (2026-11-30), en los cuatro generadores sobre payment-checkout: la tabla de
// las monedas vigentes de ISO 4217 vive en el DOMINIO (`Currencies`), es la de keel-core (CURRENCY_MINOR_UNITS) código a
// código, el MoneyAmounts de infraestructura no tiene otra, y la nota del handler del cobro y de la devolución la nombra
// (currencyNote). Antes, los cuatro agentes escribieron su propia tabla en el dominio: keel-spring con java.util.Currency
// (acepta ESP, no conoce UYW) y keel-dotnet con 158 códigos.
//
// Lo EJECUTAN, contra los casos CU-* de keel-core: payment-check (keel-spring, `--sabotage=currencies-jdk`),
// test/payments.test.js (keel-nest), la prueba emitida PaymentGatewayTests de keel-dotnet (cs-check,
// `--sabotage=payment-currency-fits`) y la prueba emitida `currencies_test.go` de keel-go.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { CURRENCY_MINOR_UNITS, currencyNote } from '@keel-system/keel-core/gen/payment-gateways';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

/** Cada generador: dónde está su tabla, cómo se lee una entrada y cómo se llama su MoneyAmounts. */
const GENERATORS = {
  'keel-go': { plan: planGo, table: /internal\/domain\/currencies\.go$/, entry: /"([A-Z]{3})": (\d),/g, money: /internal\/infrastructure\/payment\/money\.go$/ },
  'keel-dotnet': { plan: planDotnet, table: /\.Domain\/Payment\/Currencies\.cs$/, entry: /\["([A-Z]{3})"\] = (\d)/g, money: /\/Payment\/MoneyAmounts\.cs$/ },
  'keel-nest': { plan: planNest, table: /src\/domain\/payment\/currencies\.ts$/, entry: /\b([A-Z]{3}): (\d)/g, money: /money-amounts\.ts$/ },
  'keel-spring': { plan: planSpring, table: /\/domain\/payment\/Currencies\.java$/, entry: /Map\.entry\("([A-Z]{3})", (\d)\)/g, money: /MoneyAmounts\.java$/ }
};

const compact = (text) => text.replace(/\/\/\/?\s?|\*\s?|\s+/g, ' ').replace(/\s+/g, ' ');

/** Lo que la nota dice sin los nombres de cada lenguaje: el mismo texto en los cuatro. */
const NEUTRAL_PART = (note) => note.slice(note.indexOf('Compruébalo ANTES'), note.indexOf('No escribas otra tabla'));

for (const [generator, { plan, table, entry, money }] of Object.entries(GENERATORS)) {
  test(`${generator}: la tabla de monedas del dominio es la de keel-core, y MoneyAmounts no tiene otra`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
    const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: 'stripe', broker: 'rabbitmq' } });
    const currencies = files.find((file) => table.test(file.path));
    assert.ok(currencies, `${generator}: no emite la tabla del dominio`);
    const emitted = Object.fromEntries([...currencies.content.matchAll(entry)].map((match) => [match[1], Number(match[2])]));
    assert.deepEqual(emitted, { ...CURRENCY_MINOR_UNITS }, generator);
    const moneyFile = files.find((file) => money.test(file.path));
    assert.ok(moneyFile, `${generator}: sin MoneyAmounts`);
    assert.doesNotMatch(moneyFile.content, /"EUR"/, `${generator}: MoneyAmounts lleva su propia tabla`);
    assert.doesNotMatch(moneyFile.content, /java\.util\.Currency|Currency\.getInstance/, `${generator}: MoneyAmounts pregunta a la plataforma`);
  });

  test(`${generator}: la nota del cobro y de la devolución nombra la tabla del dominio`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'payment-checkout'));
    const { files, model } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { paymentGateway: 'stripe', broker: 'rabbitmq' } });
    for (const name of [model.payments.charge.operation, model.payments.refund.operation]) {
      const handler = files.find((file) => /handler/i.test(path.basename(file.path)) && path.basename(file.path).replace(/[-_]/g, '').toLowerCase().startsWith(name.toLowerCase()));
      assert.ok(handler, `${generator}: no se encuentra el handler de ${name}`);
      const text = compact(handler.content);
      assert.match(text, /MONEDA E IMPORTE/, `${generator}: ${name} sin la nota de la moneda`);
      const reference = currencyNote(model.payments, name, { table: 'T', digits: 'D', fits: 'F', absent: 'A', platform: 'P' });
      assert.ok(text.includes(compact(NEUTRAL_PART(reference))), `${generator}: ${name} con otra nota`);
    }
    const capture = model.payments.capture?.operation;
    if (capture && !model.payments.capture.amount) {
      const handler = files.find((file) => /handler/i.test(path.basename(file.path)) && path.basename(file.path).replace(/[-_]/g, '').toLowerCase().startsWith(capture.toLowerCase()));
      assert.doesNotMatch(compact(handler?.content ?? ''), /MONEDA E IMPORTE/, `${generator}: la captura sin importe no lleva la nota`);
    }
  });
}
