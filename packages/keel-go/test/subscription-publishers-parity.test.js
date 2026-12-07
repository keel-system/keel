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

// G61 (corrida notifications-spring, 2026-12-07): la lista va como DATO junto al mensaje, con su comprobación, y la nota la
// nombra; el agente la copiaba de la nota a una constante propia.
const DATA = {
  'keel-go': (list) => [`Publishers = []string{${list.map((n) => `"${n}"`).join(', ')}}`, 'func AdmitsNotificationRequestedMessagePublisher(source string) bool'],
  'keel-dotnet': (list) => [`AdmittedPublishers = new HashSet<string>(StringComparer.Ordinal) { ${list.map((n) => `"${n}"`).join(', ')} }`, 'public static bool AdmitsPublisher(string? source)'],
  'keel-nest': (list) => [`static readonly ADMITTED_PUBLISHERS: ReadonlySet<string> = new Set([${list.map((n) => `'${n}'`).join(', ')}])`, 'static admitsPublisher(source: string | null | undefined): boolean'],
  'keel-spring': (list) => [`ADMITTED_PUBLISHERS = Set.of(${list.map((n) => `"${n}"`).join(', ')})`, 'public static boolean admitsPublisher(String source)']
};
for (const [generator, plan] of Object.entries(PLANS)) {
  test(`${generator}: la lista de emisores va como dato junto al mensaje, y la nota la nombra (G61)`, () => {
    const service = subject({ resolvesTo: true });
    const admitted = admittedPublishers(service.layers, service.layers.messaging.subscriptions[SUBSCRIPTION]);
    const { files } = plan({ ...service, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
    const code = files.filter((file) => typeof file.content === 'string').map((file) => file.content).join('\n');
    for (const piece of DATA[generator](admitted)) assert.ok(code.includes(piece), `${generator}: falta ${piece}`);
    assert.match(flat(code), /y la emite como dato: compruébalo con \S+/, `${generator}: la nota no nombra la comprobación`);
    // Sin resolvesTo no hay lista.
    const plain = plan({ ...subject({ resolvesTo: false }), workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
    assert.ok(!plain.files.some((file) => typeof file.content === 'string' && /ADMITTED_PUBLISHERS|AdmittedPublishers|Publishers = \[\]string/.test(file.content)), generator);
  });
}
