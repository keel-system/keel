// G133 (control de stock-reservation, 2026-12-11): los helpers deliver<Evento> del arnés entregan la envoltura Keel
// COMPLETA, la que acepta EventEnvelope.parse (G132): con solo eventId y eventType el listener la rechazaba y el agente
// tuvo que parchear AbstractFlowIT. Aquí, sin JDK: la concatenación de cadenas que emite el arnés es también JavaScript
// válido, así que se evalúa con valores de muestra y se lee con las reglas de parse.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');

function deliveredEnvelopes(fixture) {
  const { manifest, layers } = loadService(path.join(FIXTURES, fixture));
  const { files } = planService({ manifest, layers, workspace: FIXTURES, acceptUnready: true, stack: { broker: 'rabbitmq' } });
  const harness = files.find((file) => file.path.endsWith('AbstractFlowIT.java')).content;
  return [...harness.matchAll(/deliverMessage\(.*?, messageId, ("\{\\"metadata\\".*?\+ "\}"), Map\.of/g)].map((match) => match[1]);
}

// Las reglas de EventEnvelope.parse (keel-spring/src/scaffold/messaging.js), las mismas que keel-nest y keel-dotnet.
function parsesAsKeelEnvelope(json) {
  const root = JSON.parse(json);
  const metadata = root.metadata;
  assert.ok(metadata && typeof metadata === 'object' && 'data' in root, 'metadata + data');
  for (const name of ['eventId', 'eventType', 'source', 'occurredAt']) assert.equal(typeof metadata[name], 'string', `metadata.${name}`);
  assert.ok(Number.isInteger(metadata.eventVersion), 'metadata.eventVersion');
  assert.ok(!Number.isNaN(Date.parse(metadata.occurredAt)), 'metadata.occurredAt');
}

for (const fixture of ['stock-reservation', 'notification-mailer']) {
  test(`G133: ${fixture} entrega la envoltura Keel completa en cada helper deliver<Evento>`, () => {
    const expressions = deliveredEnvelopes(fixture);
    assert.ok(expressions.length > 0, 'ningún helper con envoltura Keel');
    for (const expression of expressions) {
      const evaluate = new Function('messageId', 'payloadJson', 'source', 'java', `return ${expression};`);
      const java = { time: { Instant: { now: () => '2026-12-11T10:00:00Z' } } };
      parsesAsKeelEnvelope(evaluate('m-1', '{"id":"x"}', 'sistema-a', java));
    }
  });
}
