// Las funciones puras de las herramientas de sandboxes (cloud-runs.js, nets.js y lib/). Sin red ni sandboxes:
//   node --test scripts/cloud-runs/test/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETS } from '../../../packages/keel-core/scripts/lib/net-status.js';
import { sandboxName, resolveSize, AUTO_SIZE } from '../cloud-runs.js';
import { templateName, parseToolchainVersions, mapWithLimit, safeName, parseArgs } from '../lib/sandbox.js';
import { catalog, selectNets, netSlug, EXCLUDED } from '../lib/net-catalog.js';
import { greenRows, minutesBetween, netSandboxName, STATE } from '../nets.js';

const VERSIONS = { node: 'v24.23.0', java: '25', dotnet: '10.0', go: 'go1.27.4' };

test('el nombre de un sandbox es válido y lleva la hora del lote', () => {
  assert.equal(sandboxName('notifications', 'go', '20261208-1530'), 'keel-notifications-go-1530');
  assert.equal(safeName('Keel_Net:compile check--'), 'keel-net-compile-check');
  assert.ok(netSandboxName('x'.repeat(80), '20261208-1530').length <= 63);
});

test('la plantilla full lleva las cuatro toolchains y la de un generador solo la suya', () => {
  assert.equal(templateName('full', 'medium', VERSIONS), 'keel-toolchain-full-medium-jdk25-net10-0-go1-27-4-node24-23-0');
  assert.equal(templateName('dotnet', 'small', VERSIONS), 'keel-toolchain-dotnet-small-net10-0-node24-23-0');
  assert.throws(() => templateName('rust', 'small', VERSIONS), /desconocida/);
});

test('las versiones se leen de provision-sandbox.sh', () => {
  const script = 'NODE_VERSION=v24.23.0\nJAVA_MAJOR=25\nDOTNET_CHANNEL=10.0\nGO_VERSION=go1.27.4\n';
  assert.deepEqual(parseToolchainVersions(script), VERSIONS);
  assert.throws(() => parseToolchainVersions('NODE_VERSION=v1\n'), /JAVA_MAJOR/);
});

test('auto es small para los generadores y medium para la plantilla de las redes', () => {
  for (const tech of ['nest', 'spring', 'dotnet', 'go']) assert.equal(resolveSize(tech).name, 'small');
  assert.equal(AUTO_SIZE.full, 'medium');
  assert.throws(() => resolveSize('go', 'huge'), /tamaño desconocido/);
});

test('parseArgs separa posicionales y opciones', () => {
  assert.deepEqual(parseArgs(['run', '--group', 'typecheck', '--detach']), { _: ['run'], group: 'typecheck', detach: true });
});

test('mapWithLimit no pasa del límite y conserva el orden de los resultados', async () => {
  let active = 0;
  let peak = 0;
  const results = await mapWithLimit([1, 2, 3, 4, 5], 2, async (n) => {
    active++; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    if (n === 3) throw new Error('tres');
    return n * 10;
  });
  assert.equal(peak, 2);
  assert.deepEqual(results.map((r) => r.status === 'fulfilled' ? r.value : r.reason.message), [10, 20, 'tres', 40, 50]);
});

test('el catálogo deriva las redes de tipos de NETS, con su fila de estado.json', () => {
  const nets = catalog();
  const typecheck = nets.filter((entry) => entry.group === 'typecheck');
  assert.deepEqual(typecheck.map((entry) => entry.statusId), NETS.map((entry) => entry.id));
  assert.deepEqual(typecheck.map((entry) => entry.command), NETS.map((entry) => entry.run));
  // Una red de tipos no se repite como red en vivo.
  assert.ok(!nets.some((entry) => entry.group !== 'typecheck' && entry.id === 'keel-spring:compile-check-subjects'));
  for (const id of Object.keys(EXCLUDED)) assert.ok(!nets.some((entry) => entry.id === id), id);
  assert.ok(nets.some((entry) => entry.id === 'keel-go:db-check' && entry.group === 'live:go'));
  assert.ok(nets.some((entry) => entry.id === 'keel-core:test' && entry.group === 'unit'));
});

test('una red con argumentos no escribe estado.json', () => {
  const [net] = selectNets({ specs: ['keel-dotnet:cs-check --fixtures --only=notification-mailer'] });
  assert.equal(net.statusId, null);
  assert.deepEqual(net.command, ['npm', 'run', 'cs-check', '--workspace', 'packages/keel-dotnet', '--', '--fixtures', '--only=notification-mailer']);
  assert.throws(() => selectNets({ specs: ['keel-recover:bench-check'] }), /no corre en un sandbox/);
  assert.throws(() => selectNets({ specs: ['keel-go:nope'] }), /desconocida/);
  assert.ok(selectNets({ groups: ['live'] }).every((entry) => entry.group.startsWith('live:')));
});

test('el slug de una red sirve de carpeta', () => {
  assert.equal(netSlug('keel-go:db-check --sabotage=child-order'), 'go-db-check-sabotage-child-order');
});

test('greenRows solo escribe los verdes enteros y solo si lo que juzga cada red no cambió en el host', () => {
  const batch = {
    commitFull: 'abc123',
    nets: {
      go: { statusId: 'keel-go:go-check --fixtures', state: STATE.passed, judges: ['packages/keel-go/src'], judgesHash: 'G1', judgesDirty: true },
      spring: { statusId: 'keel-spring:compile-check --subjects', state: STATE.passed, judges: ['packages/keel-spring/src'], judgesHash: 'S1', judgesDirty: false },
      nest: { statusId: 'keel-nest:ts-check', state: STATE.failed, judges: ['packages/keel-nest/src'], judgesHash: 'N1', judgesDirty: false },
      partial: { statusId: null, state: STATE.passed, judgesDirty: null },
      old: { statusId: 'keel-dotnet:cs-check --fixtures', state: STATE.passed, judgesDirty: false },
    },
  };
  // En el host solo cambió lo que juzga keel-spring.
  const hostHashes = { 'packages/keel-go/src': 'G1', 'packages/keel-spring/src': 'S2' };
  const { rows, skipped } = greenRows(batch, { judgesHashOf: (judges) => hostHashes[judges[0]], today: '2026-12-08' });
  assert.deepEqual(rows, { 'keel-go:go-check --fixtures': { commit: 'abc123', dirty: true, date: '2026-12-08' } });
  assert.deepEqual(skipped.map((s) => s.id), ['keel-spring:compile-check --subjects', 'keel-dotnet:cs-check --fixtures']);
  assert.match(skipped[0].reason, /cambió/);
});

test('minutesBetween', () => {
  assert.equal(minutesBetween('2026-12-08T10:00:00Z', '2026-12-08T10:12:30Z'), 12.5);
  assert.equal(minutesBetween('', '2026-12-08T10:00:00Z'), null);
});

test('el tamaño de una red: el de NET_SIZES, también con más argumentos, y si no medium', async () => {
  const { sizeFor, NET_SIZES } = await import('../lib/net-catalog.js');
  for (const [id, size] of Object.entries(NET_SIZES)) {
    assert.equal(sizeFor(id), size);
    assert.equal(sizeFor(`${id} --only=notification-mailer`), size);
  }
  assert.equal(sizeFor('keel-dotnet:cs-check --fixtures'), 'medium');
  assert.equal(sizeFor('keel-go:db-check'), 'medium');
});

test('una spec es la orden exacta: sin argumentos no es la entrada del catálogo que los lleva', () => {
  const [reference] = selectNets({ specs: ['keel-dotnet:cs-check'] });
  assert.deepEqual(reference.command, ['npm', 'run', 'cs-check', '--workspace', 'packages/keel-dotnet']);
  assert.equal(reference.statusId ?? null, null);
  const [whole] = selectNets({ specs: ['keel-dotnet:cs-check  --fixtures'] });
  assert.equal(whole.statusId, 'keel-dotnet:cs-check --fixtures');
});

test('cada caché de verdes la guarda solo una red de su paquete', async () => {
  const { GREEN_CACHE_OWNERS } = await import('../nets.js');
  assert.deepEqual(Object.values(GREEN_CACHE_OWNERS).sort(), ['keel-go', 'keel-spring']);
});
