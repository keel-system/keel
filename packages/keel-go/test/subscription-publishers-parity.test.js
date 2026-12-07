// El designGap `subscription-identity-resolution` de las corridas notifications (spring y nest, 2026-12-05), en los cuatro
// generadores: con `identity.resolvesTo: serviceClient` (DSL 2.33) la nota del listener lleva los clientes máquina que
// resuelven, derivados de security (keel-core/gen/subscription-publishers.js), en vez del «1:1 contra la clave natural» que
// aquí no significa nada. Los agentes copiaban la lista a mano de la prosa de trustedPublishers.
//
// Sin red: la nota es un comentario, no cambia ninguna rama compilada.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { admittedPublishers } from '../../keel-core/src/lib/gen/subscription-publishers.js';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const PLANS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };
const SUBSCRIPTION = 'NotificationRequested';

/** notification-mailer con la identidad por las dos puertas 1:1 contra el cliente máquina, sin resolvedBy. */
function subject({ resolvesTo }) {
  const service = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));
  const layers = structuredClone(service.layers);
  delete layers.security.authentication.callerIdentity.from.resolvedBy;
  const identity = layers.messaging.subscriptions[SUBSCRIPTION].identity;
  delete identity.resolvedBy;
  if (resolvesTo) identity.resolvesTo = 'serviceClient';
  return { ...service, layers };
}

/** El texto sin las marcas de comentario ni los saltos: una nota partida en líneas se lee entera. */
const flat = (text) => text.replace(/\s*(\/\/\/?|\*|#)\s*/g, ' ').replace(/\s+/g, ' ');

function notes(plan, service) {
  const { files } = plan({ ...service, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
  return files.filter((file) => typeof file.content === 'string').map((file) => flat(file.content)).join('\n');
}

test('el sujeto existe: la suscripción dispara una operación con scope y hay clientes que lo tienen', () => {
  const { layers } = subject({ resolvesTo: true });
  const admitted = admittedPublishers(layers, { ...layers.messaging.subscriptions[SUBSCRIPTION], name: SUBSCRIPTION });
  assert.ok(admitted.length > 0, 'ningún serviceClient resuelve');
  assert.ok(admitted.length < Object.keys(layers.security.serviceClients).length, 'todos resuelven: el filtro por scope no se ve');
});

for (const [generator, plan] of Object.entries(PLANS)) {
  test(`${generator}: con resolvesTo la nota del listener lleva los clientes que resuelven (subscription-identity-resolution)`, () => {
    const service = subject({ resolvesTo: true });
    const sub = service.layers.messaging.subscriptions[SUBSCRIPTION];
    const admitted = admittedPublishers(service.layers, sub);
    const text = notes(plan, service);
    const list = admitted.map((name) => `'${name}'`).join(', ');
    assert.ok(text.includes(`resuelve solo si es uno de ${list}`), `${generator}: la nota no lleva la lista ${list}`);
    assert.ok(!text.includes('Se resuelve 1:1: el valor leído ES la clave natural'), `${generator}: sigue diciendo 1:1`);
  });

  test(`${generator}: sin resolvesTo sigue el 1:1`, () => {
    const text = notes(plan, subject({ resolvesTo: false }));
    assert.ok(text.includes('Se resuelve 1:1: el valor leído ES la clave natural'), `${generator}: perdió la nota 1:1`);
    assert.ok(!text.includes('resolvesTo: serviceClient'), generator);
  });
}
