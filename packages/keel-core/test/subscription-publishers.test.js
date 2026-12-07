// `identity.resolvesTo: serviceClient` (DSL 2.33, designGap subscription-identity-resolution de las corridas notifications):
// qué clientes máquina resuelven como emisor de una suscripción (src/lib/gen/subscription-publishers.js). Lo que emite cada
// generador lo compara keel-go/test/subscription-publishers-parity.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { admittedPublishers, publisherResolutionNote, requiredScopes } from '../src/lib/gen/subscription-publishers.js';

const layers = (access) => ({
  security: {
    serviceClients: {
      billing: { scopes: ['notification:send', 'notification:read'] },
      shipping: { scopes: ['notification:send'] },
      'mail-provider': { scopes: ['bounce:report'] }
    },
    access
  }
});
const sub = (identity) => ({ triggers: 'requestNotification', identity });

test('los clientes con los scopes de la regla de la operación, en el orden del diseño', () => {
  const design = layers({ rules: { requestNotification: { level: 'service', scopes: ['notification:send'] } } });
  assert.deepEqual(admittedPublishers(design, sub({ resolvesTo: 'serviceClient' })), ['billing', 'shipping']);
});

test('sin regla propia manda access.default', () => {
  const design = layers({ default: { level: 'service', scopes: ['notification:read'] }, rules: {} });
  assert.deepEqual(requiredScopes(design.security, 'requestNotification'), ['notification:read']);
  assert.deepEqual(admittedPublishers(design, sub({ resolvesTo: 'serviceClient' })), ['billing']);
});

test('sin scopes en la regla resuelven todos; sin resolvesTo, null', () => {
  const design = layers({ rules: { requestNotification: { level: 'required', roles: ['admin'] } } });
  assert.deepEqual(admittedPublishers(design, sub({ resolvesTo: 'serviceClient' })), ['billing', 'shipping', 'mail-provider']);
  assert.equal(admittedPublishers(design, sub({ resolvedBy: 'Application.credentials' })), null);
  assert.equal(admittedPublishers(design, sub(null)), null);
});

test('la nota nombra la lista, y no hay nota sin resolvesTo', () => {
  assert.match(publisherResolutionNote({ admittedPublishers: ['billing', 'shipping'] }), /resuelve solo si es uno de 'billing', 'shipping'/);
  assert.match(publisherResolutionNote({ admittedPublishers: [] }), /resuelve solo si es uno de ninguno/);
  assert.equal(publisherResolutionNote({ admittedPublishers: null }), null);
  assert.equal(publisherResolutionNote({}), null);
});
