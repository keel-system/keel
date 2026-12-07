// Qué capacidad del DSL no ejercita ninguna fixture, vista desde keel-go: el gemelo de los de keel-spring, keel-nest y
// keel-dotnet, con el mismo enumerador (keel-core/test/helpers/capability-coverage.js) sobre las MISMAS fixtures.
//
// Lo que este archivo añade:
//   · la tabla de motivos es la de keel-go: que una capacidad sea informativa en un generador no dice nada de otro, y una
//     rama sin fixture aquí es Go que no compila nadie (go-check compila las fixtures y sus variantes);
//   · que «la declara una fixture» signifique «keel-go la genera»: toda fixture entra entera en su frontera;
//   · que un `soloCadenas` tenga sus DOS redes: la rama en lo emitido (uncovered-branches.test.js) y su variante en
//     go-check, que la compila y ejecuta sus pruebas emitidas (UNCOVERED_BRANCHES de test/helpers/workspace.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { checkGatewaySupport } from '@keel-system/keel-core/gen/payment-gateways';
import { uncovered as uncoveredIn } from '../../keel-core/test/helpers/capability-coverage.js';
import { checkSupportedFeatures } from '../src/lib/supported-features.js';
import { FIXTURES_DIR, UNCOVERED_BRANCHES } from './helpers/workspace.js';

const MOTIVOS = {
  // Ninguna fixture la declara, pero sí un sujeto compartido (keel-core/test/helpers/subjects.js), que las redes de tipos de
  // los cuatro generan y compilan como una fixture más.
  sujeto: 'sujeto',
  // keel-go no la lee, o solo la vuelca en un comentario: declararla no cambia ninguna rama de lo emitido.
  informativo: 'informativo',
  // La rama hermana del mismo bloque sí la declara alguna fixture, y el emisor es el mismo código.
  ramaHermana: 'ramaHermana',
  // Un parche de UNCOVERED_BRANCHES la genera: uncovered-branches.test.js exige la rama y go-check la compila.
  soloCadenas: 'soloCadenas',
  // La frontera la rechaza hasta el incremento de otro plan que la trae a keel-go (conditionalWritesPendingErrors).
  pendiente: 'pendiente'
};

const EXCEPCIONES = new Map([
  [
    'mail.templating.syntax',
    {
      motivo: MOTIVOS.sujeto,
      porque: 'DSL 2.33: la declaran los sujetos mailer-markers[-mongo] (keel-core/test/helpers/marker-designs.js), con el renderizador de marcadores que ejecutan los mail-check de keel-spring y keel-dotnet, keel-nest/test/template-markers.test.js y la prueba emitida renderer_test.go de go-check.'
    }
  ],
  [
    'messaging.subscriptions.*.identity.resolvesTo',
    {
      motivo: MOTIVOS.informativo,
      porque: 'DSL 2.33: solo cambia la nota del listener (la lista de clientes que resuelven, de keel-core/gen/subscription-publishers.js); la compara keel-go/test/subscription-publishers-parity.test.js en los cuatro, sobre notification-mailer en memoria.'
    }
  ],
  [
    'payments.reconciliation.unansweredAfterSeconds',
    { motivo: MOTIVOS.ramaHermana, porque: 'DSL 2.33: payment-checkout declara la rama hermana, `unansweredAfter`, con el umbral enlazado a un parámetro. Los segundos son lo que payment-checkout declaró hasta la 2.33, con el mismo emisor de payments.yaml; los mide en memoria el contraste de keel-core/test/dsl-233.test.js, y payments.yaml es byte a byte el de keel-spring y keel-nest.' }
  ],
  [
    'messaging.subscriptions.*.contract.schemaRef',
    { motivo: MOTIVOS.informativo, porque: 'solo entra en el comentario del mensaje de la suscripción (messaging.js): ningún lector depende de él.' }
  ],
  [
    'dependencies.dependencies.*.contract.source',
    { motivo: MOTIVOS.informativo, porque: 'el propio schema lo declara informativo: ni la validación ni los generadores lo resuelven.' }
  ],
  [
    'dependencies.dependencies.*.needs.*.replica.onMiss.error',
    { motivo: MOTIVOS.soloCadenas, porque: 'la rama `onMiss.action: fail` de una réplica (projections.js, el lector que devuelve el error): catalog-extended-replica-fail.' }
  ],
  [
    'dependencies.dependencies.*.needs.*.replica.onMiss.degradedTo',
    { motivo: MOTIVOS.soloCadenas, porque: 'la prosa de la rama `degrade` de esa misma réplica, en el lector y en la nota del handler: catalog-extended-replica-degrade.' }
  ],
  [
    'dependencies.dependencies.*.activations.*.onFailure.degradedTo',
    { motivo: MOTIVOS.soloCadenas, porque: 'la tercera rama del fallback de una activación, con la prosa. `ignore` y `fail` las declara alguna fixture: catalog-extended-activation-degrade.' }
  ],
  [
    'mail.sender.address',
    { motivo: MOTIVOS.ramaHermana, porque: 'remitente `source: fixed`. notification-mailer declara `data` para el remitente y `fixed` para el reply-to, y mail.js emite las dos con la misma expresión.' }
  ],
  [
    'mail.replyTo.fallback',
    { motivo: MOTIVOS.ramaHermana, porque: 'la simétrica de la anterior: reply-to con `source: data`, cuya rama ya se emite por el remitente.' }
  ],
  [
    'payments.capture.reference',
    {
      motivo: MOTIVOS.informativo,
      porque: 'el schema lo admite porque capture, void y refund comparten definición, pero solo la devolución lleva referencia propia: en capture o void lo rechaza CHK-PAYMENTS-FIELD-UNKNOWN y ningún generador lo lee.'
    }
  ],
  [
    'payments.capture.amount',
    { motivo: MOTIVOS.soloCadenas, porque: 'la captura parcial: payment-checkout captura siempre entero porque MercadoPago no la cubre; payment-checkout-partial-capture la genera sobre Stripe.' }
  ],
  [
    'payments.charge.currency.input',
    { motivo: MOTIVOS.ramaHermana, porque: 'la moneda por petición: la fixture la toma de un parámetro de despliegue, y el adaptador emite las dos ramas desde la misma expresión de la moneda.' }
  ]
]);

const uncovered = () => uncoveredIn(FIXTURES_DIR);
const fixtureNames = () => fs.readdirSync(FIXTURES_DIR).filter((name) => fs.existsSync(path.join(FIXTURES_DIR, name, 'service.keel.yaml')));

test('toda fixture entra entera en la frontera de keel-go: declarada por una fixture es generada por keel-go', () => {
  for (const name of fixtureNames()) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
    assert.deepEqual(checkSupportedFeatures(manifest, layers).errors, [], `${name} cae fuera de la frontera de keel-go`);
  }
});

test('toda capacidad opcional del DSL la declara alguna fixture, o EXCEPCIONES dice por qué no', () => {
  const sinAnotar = uncovered().filter((dataPath) => !EXCEPCIONES.has(dataPath));
  assert.deepEqual(sinAnotar, [], `estas capacidades no las declara ninguna fixture, así que su Go no lo compila nadie:\n  ${sinAnotar.join('\n  ')}`);
});

test('EXCEPCIONES no acumula filas muertas', () => {
  const abiertas = new Set(uncovered());
  const muertas = [...EXCEPCIONES.keys()].filter((dataPath) => !abiertas.has(dataPath));
  assert.deepEqual(muertas, [], `ya hay fixture que declara esto: borra su fila de EXCEPCIONES.\n  ${muertas.join('\n  ')}`);
});

test('cada excepción declara un motivo de la tabla y lo explica', () => {
  for (const [dataPath, fila] of EXCEPCIONES) {
    assert.ok(Object.values(MOTIVOS).includes(fila.motivo), `${dataPath}: motivo desconocido '${fila.motivo}'`);
    assert.ok((fila.porque ?? '').length > 40, `${dataPath}: el motivo tiene que decir POR QUÉ, no solo etiquetarlo`);
  }
});

test('un soloCadenas nombra su parche, el test lo recorre y go-check lo compila', () => {
  const tests = fs.readFileSync(new URL('./uncovered-branches.test.js', import.meta.url), 'utf8');
  const goCheck = fs.readFileSync(new URL('../scripts/go-check.js', import.meta.url), 'utf8');
  assert.match(goCheck, /\.\.\.UNCOVERED_BRANCHES/, 'go-check no compila las variantes de UNCOVERED_BRANCHES');
  for (const [dataPath, fila] of EXCEPCIONES) {
    if (fila.motivo !== MOTIVOS.soloCadenas) continue;
    const branch = UNCOVERED_BRANCHES.find((candidate) => fila.porque.includes(candidate.name));
    assert.ok(branch, `${dataPath}: soloCadenas, pero su motivo no nombra ningún parche de UNCOVERED_BRANCHES`);
    assert.ok(tests.includes(`'${branch.name}'`), `${dataPath}: uncovered-branches.test.js no recorre ${branch.name}`);
  }
});

test('el parche de una pasarela es uno que esa pasarela cubre', () => {
  for (const branch of UNCOVERED_BRANCHES.filter((candidate) => candidate.paymentGateway)) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, branch.from));
    branch.mutate(manifest, layers);
    assert.deepEqual(checkGatewaySupport(layers, branch.paymentGateway).errors, [], `${branch.name}: ${branch.paymentGateway} no lo cubre`);
  }
});
