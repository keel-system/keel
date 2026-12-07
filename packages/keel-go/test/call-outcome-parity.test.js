// G50 del inc. 7 de PLAN-ROBUSTEZ-GENERADORES.md, en los cuatro generadores sobre los sujetos de
// keel-core/test/helpers/degrade-activation-designs.js: una activación HTTP con `onFailure: degrade` devuelve su DESENLACE
// (keel-core/gen/call-outcome.js) y build escribe el fallback entero. En las corridas room-bookings (2026-12-06) el fallback
// era un TODO sobre un resultado sellado que no podía decirlo, y los cuatro agentes cambiaron el puerto a mano.
//
// Aquí, sin red: los cuatro emiten el tipo con sus tres desenlaces, el adaptador devuelve el rechazado y el no disponible sin
// ningún TODO del resultado degradado, y la nota del handler lleva lo que el diseño pide con cada uno. Lo COMPILAN y, en Go,
// lo prueban las redes de tipos de los cuatro sobre los dos sujetos (compile-check, ts-check, cs-check y go-check).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { DEGRADE_ACTIVATION_DESIGNS } from '../../keel-core/test/helpers/degrade-activation-designs.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: el archivo del tipo, cómo se nombra cada desenlace y el adaptador de cada sujeto.
const GENERATORS = {
  'keel-go': {
    plan: planGo,
    applied: /if failure\.Status == 404 \{\s*\/\/[^\n]*\n\s*return domain\.CallOutcomeApplied, nil/,
    type: /internal\/domain\/call_outcome\.go$/,
    members: ['CallOutcomeApplied', 'CallOutcomeUnavailable', 'CallOutcomeRejected'],
    adapter: { 'stock-degrade': /clients\/inventory_(adapter|fallback)\.go$/, 'vault-degrade': /clients\/rendering_(adapter|fallback)\.go$/ }
  },
  'keel-dotnet': {
    plan: planDotnet,
    applied: /if \(failure\.Status == 404\)\s*\{\s*return CallOutcome\.Applied;/,
    type: /CallOutcome\.cs$/,
    members: ['Applied', 'Unavailable', 'Rejected'],
    adapter: { 'stock-degrade': /InventoryHttpAdapter\.cs$/, 'vault-degrade': /RenderingHttpAdapter\.cs$/ }
  },
  'keel-nest': {
    plan: planNest,
    applied: /if \(failure\.status === 404\) return CallOutcome\.APPLIED;/,
    type: /call-outcome\.ts$/,
    members: ['APPLIED', 'UNAVAILABLE', 'REJECTED'],
    adapter: { 'stock-degrade': /inventory-http-adapter\.ts$/, 'vault-degrade': /rendering-http-adapter\.ts$/ }
  },
  'keel-spring': {
    plan: planSpring,
    applied: /if \(throwable\.getStatusCode\(\)\.value\(\) == 404\) \{\s*return CallOutcome\.APPLIED;/,
    type: /CallOutcome\.java$/,
    members: ['APPLIED', 'UNAVAILABLE', 'REJECTED'],
    adapter: { 'stock-degrade': /InventoryHttpAdapter\.java$/, 'vault-degrade': /RenderingHttpAdapter\.java$/ }
  }
};

/** El texto sin las marcas de comentario ni los saltos: una nota partida en líneas se lee entera. */
const flat = (text) => text.replace(/\s*(\/\/\/?|\*)\s*/g, ' ').replace(/\s+/g, ' ');

function subject(design) {
  const service = loadService(path.join(FIXTURES_DIR, design.from));
  const layers = structuredClone(service.layers);
  design.mutate(layers);
  return { ...service, layers };
}

const stackOf = (layers) => ({ database: layers.persistence?.default?.model === 'document' ? 'mongodb' : 'postgresql' });

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const design of DEGRADE_ACTIVATION_DESIGNS) {
    test(`${generator} · ${design.name}: el desenlace en el resultado y el fallback escrito por build (G50)`, () => {
      const { manifest, layers } = subject(design);
      const { files } = spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: stackOf(layers), acceptUnready: true });
      const type = files.filter((file) => spec.type.test(file.path));
      assert.equal(type.length, 1, `${generator}: el tipo del desenlace no sale una vez`);
      for (const member of spec.members) assert.ok(type[0].content.includes(member), `${generator}: falta ${member}`);

      const adapter = files.filter((file) => spec.adapter[design.name].test(file.path)).map((file) => file.content).join('\n');
      assert.ok(adapter, `${generator}: no emite el adaptador`);
      // La política de ESA activación: lo que sigue a su origen es el desenlace, no un TODO (la llamada de un need degradado
      // del mismo cliente sigue siendo del agente).
      const [dependency, activation] = Object.entries(layers.dependencies.dependencies).flatMap(([name, dep]) =>
        Object.entries(dep.activations ?? {}).filter(([, a]) => a.onFailure?.action === 'degrade').map(([act, a]) => [name, { name: act, ...a }])
      )[0];
      const origin = `la activación ${dependency}.${activation.name} (onFailure: degrade).`;
      const at = flat(adapter).indexOf(origin);
      assert.ok(at >= 0, `${generator}: el fallback no cita la política de ${dependency}.${activation.name}`);
      const policy = flat(adapter).slice(at, at + 260);
      assert.ok(!/TODO/.test(policy), `${generator}: el fallback degradado sigue siendo un TODO: ${policy}`);
      assert.match(policy, /[Uu]navailable|UNAVAILABLE/, `${generator}: la caída no devuelve su desenlace`);
      assert.match(adapter, /[Rr]ejected|REJECTED/, `${generator}: el rechazo no devuelve su desenlace`);

      const degradedTo = activation.onFailure.degradedTo;
      const noted = files.filter(
        (file) => typeof file.content === 'string' && flat(file.content).includes('devuelve su desenlace') && flat(file.content).includes(flat(degradedTo))
      );
      assert.ok(noted.length > 0, `${generator}: ningún handler lleva la nota del desenlace con lo que pide el diseño`);
    });
  }

  test(`${generator}: sin una activación degradada no hay desenlace`, () => {
    for (const from of ['stock-reservation', 'asset-vault']) {
      const service = loadService(path.join(FIXTURES_DIR, from));
      const { files } = spec.plan({ ...service, workspace: FIXTURES_DIR, stack: stackOf(service.layers), acceptUnready: true });
      assert.ok(!files.some((file) => spec.type.test(file.path)), `${generator}: ${from} emite el tipo del desenlace`);
    }
  });
}

// G56 (corrida room-bookings-go, 2026-12-07): `appliedOn: [404]` en la llamada sin cuerpo de vault-degrade. El 404 al anular algo
// ya anulado devuelve el desenlace APLICADO antes del rechazado; sin appliedOn (stock-degrade) no hay esa rama.
for (const [generator, spec] of Object.entries(GENERATORS)) {
  test(`${generator}: un status de appliedOn devuelve el desenlace aplicado, antes del rechazado (G56)`, () => {
    for (const design of DEGRADE_ACTIVATION_DESIGNS) {
      const { manifest, layers } = subject(design);
      const { files } = spec.plan({ manifest, layers, workspace: FIXTURES_DIR, stack: stackOf(layers), acceptUnready: true });
      const adapter = files.filter((file) => spec.adapter[design.name].test(file.path)).map((file) => file.content).join('\n');
      const declared = Object.values(layers['http-clients'].clients).some((client) => Object.values(client.calls).some((call) => call.appliedOn));
      if (declared) {
        const match = spec.applied.exec(adapter);
        assert.ok(match, `${generator} · ${design.name}: el 404 no devuelve el aplicado`);
        const rejected = adapter.slice(match.index).search(/[Rr]ejected\b|REJECTED\b/);
        assert.ok(rejected > 0, `${generator} · ${design.name}: el aplicado no va antes del rechazado`);
      } else {
        assert.ok(!/G56/.test(adapter), `${generator} · ${design.name}: sin appliedOn emite la rama del aplicado`);
      }
    }
  });
}
