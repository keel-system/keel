// El paso 5 sin contenedores: el ejecutor de los escenarios de caracterización contra un legacy falso
// en memoria que se porta como el de fixture (test/helpers/stock-design.js). Lo que importa medir es
// el COMPROBADOR: que una expectativa saboteada salga en rojo con su flujo, porque un comprobador que
// nunca falla da el mismo verde que un legacy fiel. La red en vivo es `npm run characterize-check`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { loadCharacterized, loadProvenance, readCharacterization, resolveCharacterized } from '@keel-system/keel-core';
import { tmpDir } from './helpers/tmp.js';
import { CONTRACT_MAP, PROVENANCE, SCENARIOS, fakeStock, writeStockDesign } from './helpers/stock-design.js';
import { abortedBy, ambiguousErrors, check, forgeToken, hypothesisTally, plannedFlows, readFlowBlock, runCharacterization, runFlow, sealDocument, tally } from '../src/lib/characterize.js';
import { characterizationContext, prepareCharacterization, reusableRecords, writeCharacterization } from '../src/lib/characterize-legacy.js';
import { middlewareWithoutDecision, renderFidelity, routeKey, routesWithoutOperation } from '../src/lib/fidelity.js';

test('FIDELITY.md: el middleware que ningún archivo de decisión nombra (RW-SURF-02, methodOverride)', () => {
  const surface = { http: { middleware: [{ name: 'jsonParser' }, { name: 'methodOverride' }, { name: 'session' }, { name: 'jsonParser' }, { name: '<anonymous>' }] } };
  const decided = 'decisions:\n  - jsonParser: sin efecto\n  - { id: fix-session, legacy: "session de express" }';
  assert.deepEqual(middlewareWithoutDecision(surface, decided), ['methodOverride']);
  assert.equal(middlewareWithoutDecision({ http: {} }, decided), null);
  const md = renderFidelity({ service: 's', legacy: { name: 'l' }, records: [], map: { legacy: { operations: {} } }, surface, decisionText: decided });
  assert.match(md, /Middleware del legacy sin decidir\*\* \(1\)[^\n]*\n {2}- `methodOverride`/);
  // sin textos de decisión que leer (una llamada vieja) no se acusa nada
  assert.doesNotMatch(renderFidelity({ service: 's', legacy: { name: 'l' }, records: [], map: { legacy: { operations: {} } }, surface }), /Middleware/);
});

const marks = (scenarios = SCENARIOS) => readCharacterization(scenarios, PROVENANCE).flows;

function ctxFor(legacy, map = CONTRACT_MAP) {
  return { side: map.legacy, sideName: 'legacy', semantics: map.semantics, base: 'http://stock:4000', http: legacy.http, reset: legacy.reset, random: () => 'r'.repeat(24) };
}

async function run(scenarios = SCENARIOS, legacy = fakeStock(), map = CONTRACT_MAP) {
  return runCharacterization(ctxFor(legacy, map), plannedFlows(scenarios, marks(scenarios)));
}

const byId = (records) => Object.fromEntries(records.map((r) => [r.id, r]));

test('los flujos marcados se ejecutan; new no, porque no existe en el legacy', async () => {
  const records = await run();
  assert.deepEqual(records.map((r) => `${r.id}:${r.mark}`), ['FL-ITM-001:keep', 'FL-ITM-002:fix', 'FL-ITM-003:keep', 'FL-ITM-004:frontier']);
  assert.deepEqual(records.filter((r) => !r.ok).map((r) => [r.id, r.failures]), []);
  assert.deepEqual(tally(records), { keep: { ok: 2, total: 2 }, fix: { ok: 1, total: 1 }, frontier: { ok: 1, total: 1 } });
  // Los datos se guardan siempre, en la forma del diseño: la paridad del paso 7 compara todo.
  assert.deepEqual(byId(records)['FL-ITM-001'].steps[1].data, { items: [{ sku: 'a', quantity: 2 }] });
});

// El comprobador, falsado: cada sabotaje conserva la forma del escenario y cambia lo que afirma.
const SABOTAGES = [
  ['un status', 'FL-ITM-001', (s) => s.replace('expect: { status: created, body: { sku: a } }', 'expect: { status: ok, body: { sku: a } }'), /status 201, se esperaba 200 \(ok\)/],
  ['un valor', 'FL-ITM-001', (s) => s.replace('items.0.quantity: 2 }', 'items.0.quantity: 3 }'), /items\.0\.quantity = 2, se esperaba 3/],
  ['un miembro', 'FL-ITM-003', (s) => s.replace('{ sku: b, quantity: 0 }', '{ sku: b, quantity: 1 }'), /items = .*se esperaba \{"sameMembers"/],
  ['el defecto de un fix', 'FL-ITM-002', (s) => s.replace('legacy: { status: 422 }', 'legacy: { status: 400 }'), /status 422, se esperaba 400/],
  ['una plantilla', 'FL-ITM-001', (s) => s.replace('items.0.sku: "{{sku}}"', 'items.0.sku: "{{otro}}"'), /items\.0\.sku = "a", se esperaba "\{\{otro\}\}"/],
];

for (const [what, id, sabotage, message] of SABOTAGES) {
  test(`una expectativa saboteada (${what}) saca en rojo ${id} y solo ${id}`, async () => {
    const scenarios = sabotage(SCENARIOS);
    assert.notEqual(scenarios, SCENARIOS, 'el sabotaje tiene que aplicarse');
    const records = await run(scenarios);
    assert.deepEqual(records.filter((r) => !r.ok).map((r) => r.id), [id]);
    assert.match(byId(records)[id].failures.join('\n'), message);
  });
}

test('el orden de una lista se afirma con la lista literal y sameMembers lo ignora', async () => {
  const literal = SCENARIOS.replace('items: { sameMembers: [{ sku: b, quantity: 0 }, { sku: c, quantity: 5 }] }', 'items: [{ sku: c, quantity: 5 }, { sku: b, quantity: 0 }]');
  const records = await run(literal);
  assert.match(byId(records)['FL-ITM-003'].failures[0], /se esperaba \[\{"sku":"c"/);
});

test('sin restaurar el estado entre flujos, el verde de un flujo dependería del anterior', async () => {
  const legacy = fakeStock();
  const leaky = { ...legacy, reset: async () => ({ ok: true }) };
  const records = await run(SCENARIOS, leaky);
  assert.ok(records.some((r) => !r.ok), 'sin reset, FL-ITM-001 deja su artículo y el siguiente listado ya no es el esperado');
  const broken = { ...legacy, reset: async () => ({ ok: false, error: 'mongorestore salió con 1' }) };
  // una restauración rota para la ejecución en el primer flujo: los demás fallarían igual y el sello mentiría
  const stopped = await run(SCENARIOS, broken);
  assert.equal(stopped.length, 1);
  assert.match(abortedBy(stopped).failures[0], /no se pudo restaurar el estado de partida: mongorestore/);
  assert.equal(abortedBy(await run(SCENARIOS)), null);
});

test('un paso sin expectativa no es un paso sin comprobar: un 5xx lo saca en rojo', async () => {
  const legacy = fakeStock();
  const flaky = { ...legacy, http: async (req) => (req.method === 'POST' && req.body?.sku === 'b' ? { status: 500, body: 'boom' } : legacy.http(req)) };
  const records = await run(SCENARIOS, flaky);
  assert.match(byId(records)['FL-ITM-003'].failures[0], /paso 1 \(createItem\): status 500 en un paso sin expectativa/);
});

test('los defectos del flujo se dicen antes de tocar el legacy', async () => {
  const cases = [
    [SCENARIOS.replace('    legacy: { status: 422 }\n', ''), 'FL-ITM-002', /ningún paso dice qué hace el legacy/],
    [SCENARIOS.replace('  - { op: createItem, input: { sku: d, quantity: muchos }, expect: { status: created } }', '  - { op: createItem, input: { sku: d, quantity: muchos }, legacy: { status: 201 } }'), 'FL-ITM-004', /trae `legacy:`, que solo tiene sentido en un fix/],
    [SCENARIOS.replace('    expect: { status: ok, body: { items.0.quantity: muchos } }', '').replace(', expect: { status: created } }', ' }'), 'FL-ITM-004', /ningún paso afirma nada/],
    [SCENARIOS.replace('  - op: listItems\n    expect: { status: ok, body: { items.length: 1', '  - op: listItem\n    expect: { status: ok, body: { items.length: 1'), 'FL-ITM-001', /la operación listItem no está en contract-map.yaml/],
  ];
  for (const [scenarios, id, message] of cases) {
    const legacy = fakeStock();
    let calls = 0;
    const counted = { ...legacy, http: (req) => (calls++, legacy.http(req)) };
    const planned = plannedFlows(scenarios, marks(scenarios)).filter((p) => p.id === id);
    const record = await runFlow(ctxFor(counted), planned[0]);
    assert.equal(record.ok, false, id);
    assert.match(record.failures.join('\n'), message);
    if (!/listItem no está/.test(message)) assert.equal(calls, 0, 'un flujo defectuoso no se ejecuta');
  }
});

test('el bloque ```keel-flow```: uno por flujo, cerrado, YAML válido y sin un «# » que corte el sello', () => {
  const block = (body) => `FL-X-001: algo\n\n**Caracterización**: \`keep\`.\n\n${body}\n`;
  assert.match(readFlowBlock(block('nada')).error, /no trae su bloque/);
  assert.match(readFlowBlock(block('```keel-flow\nsteps: [{ op: a }]\n```\n```keel-flow\nsteps: [{ op: b }]\n```')).error, /más de un bloque/);
  assert.match(readFlowBlock(block('```keel-flow\nsteps: [{ op: a }]')).error, /no se cierra/);
  assert.match(readFlowBlock(block('```keel-flow\n# comentario\nsteps: [{ op: a }]\n```')).error, /empieza por «# »: corta el flujo/);
  assert.match(readFlowBlock(block('```keel-flow\nsteps: []\n```')).error, /keel-flow```: \/steps/);
  assert.match(readFlowBlock(block('```keel-flow\nsteps: [{ op: a, expect: { estado: 200 } }]\n```')).error, /estado/);
  assert.deepEqual(readFlowBlock(block('```keel-flow\nsteps: [{ op: a }]\n```')).flow, { steps: [{ op: 'a' }] });
});

test('las credenciales de los actores: por la propia API, forjadas con el secreto de desarrollo o ninguna', async () => {
  const secret = 'recover-sandbox-secret';
  const seen = [];
  const http = async (req) => {
    seen.push(req);
    if (req.url.endsWith('/api/users')) return { status: 200, body: { user: { token: `tok-${req.body.user.username}` } } };
    return { status: 200, body: { user: { username: 'x' } } };
  };
  const map = {
    legacy: {
      statusClasses: { ok: 200 },
      auth: { scheme: 'Token' },
      actors: {
        profile: { via: 'op', op: 'register', input: { username: '{{actor}}' }, token: 'token' },
        ghost: { via: 'forge', secret, claims: { id: '{{random}}', username: '{{actor}}' } },
        anon: { via: 'none' },
      },
      operations: {
        register: { method: 'POST', path: '/api/users', wrap: 'user', extraInput: { email: '{{username}}@x.io' }, result: 'user' },
        me: { method: 'GET', path: '/api/user', result: 'user' },
      },
    },
  };
  const planned = {
    id: 'FL-AUT-001',
    mark: 'keep',
    sha256: '0'.repeat(64),
    flow: { actors: { alice: 'profile', zed: 'ghost', nadie: 'anon' }, steps: [{ op: 'me', as: 'alice', expect: { status: 'ok' } }, { op: 'me', as: 'zed' }, { op: 'me', as: 'nadie' }] },
  };
  const record = await runFlow({ side: map.legacy, sideName: 'legacy', semantics: {}, base: 'http://x', http, reset: async () => ({ ok: true }), random: () => 'f'.repeat(24) }, planned);
  assert.deepEqual(record.failures, []);
  assert.deepEqual(seen[0].body, { user: { email: 'alice@x.io', username: 'alice' } }, 'el registro lleva lo que el lado exige y el diseño no');
  assert.equal(seen[1].headers.Authorization, 'Token tok-alice');
  const forged = seen[2].headers.Authorization.split(' ')[1];
  const [h, p, sig] = forged.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { id: 'f'.repeat(24), username: 'zed' });
  assert.equal(sig, crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url'), 'firmado con el secreto de desarrollo');
  assert.equal(forged, forgeToken(secret, { id: 'f'.repeat(24), username: 'zed' }));
  assert.equal(seen[3].headers.Authorization, undefined, 'el actor sin credencial no manda cabecera');
});

test('unwrap: el lado recibe un campo del input como cuerpo desnudo (una lista o un escalar), y la ruta sigue saliendo de params', async () => {
  const seen = [];
  const http = async (req) => (seen.push(req), { status: 200, body: {} });
  const side = {
    statusClasses: { ok: 200 },
    operations: {
      mergeCart: { method: 'POST', path: '/api/cart', unwrap: 'items' },
      modifyCartItem: { method: 'PUT', path: '/api/cart/{productId}', unwrap: 'quantity' },
    },
  };
  const planned = {
    id: 'FL-CRT-001',
    mark: 'keep',
    sha256: '0'.repeat(64),
    flow: { steps: [{ op: 'mergeCart', input: { items: [{ productId: 'B1', count: 2 }] }, expect: { status: 'ok' } }, { op: 'modifyCartItem', params: { productId: 'B1' }, input: { quantity: 3 }, expect: { status: 'ok' } }] },
  };
  const record = await runFlow({ side, sideName: 'legacy', semantics: {}, base: 'http://x', http, reset: async () => ({ ok: true }) }, planned);
  assert.deepEqual(record.failures, []);
  assert.deepEqual(seen[0].body, [{ productId: 'B1', count: 2 }], 'la lista, sin el objeto que la envuelve');
  assert.equal(seen[1].url, 'http://x/api/cart/B1');
  assert.equal(seen[1].body, 3, 'el escalar desnudo');
});

test('resultAs: una respuesta desnuda del lado (`true`) va al campo del diseño (`{ added }`)', async () => {
  const side = { statusClasses: { ok: 200 }, operations: { addToCart: { method: 'POST', path: '/api/cart/add', resultAs: 'added' } } };
  const planned = { id: 'FL-CRT-003', mark: 'keep', sha256: '0'.repeat(64), flow: { steps: [{ op: 'addToCart', input: { productId: 'B1', quantity: 1 }, expect: { status: 'ok', body: { added: true } } }] } };
  const record = await runFlow({ side, sideName: 'legacy', semantics: {}, base: 'http://x', http: async () => ({ status: 200, body: true }), reset: async () => ({ ok: true }) }, planned);
  assert.deepEqual(record.failures, []);
  assert.deepEqual(record.steps[0].data, { added: true });
});

test('el code solo se compara en el lado que dice dónde lo lleva', () => {
  const res = { status: 409, raw: { error: { code: 'TAKEN' } }, data: null };
  assert.deepEqual(check({ status: 409, code: 'USERNAME_TAKEN' }, res, { side: { statusClasses: {} } }), []);
  assert.deepEqual(check({ status: 409, code: 'USERNAME_TAKEN' }, res, { side: { errorCode: 'error.code' } }), ['code "TAKEN", se esperaba USERNAME_TAKEN']);
  assert.deepEqual(check({ status: 'gone' }, res, { side: { statusClasses: {} } }), ['la clase de status «gone» no tiene valor en contract-map.yaml']);
  assert.deepEqual(check({ body: { image: null } }, { status: 200, data: {} }, { side: {}, semantics: { absentIsNull: true } }), []);
  assert.equal(check({ body: { image: null } }, { status: 200, data: {} }, { side: {}, semantics: {} }).length, 1);
});

test('el sello lo lee el criterio characterized de keel-core: en verde, y un flujo tocado deja de estarlo', async () => {
  const root = tmpDir('keel-recover-characterize-');
  const { legacyDir, specDir } = writeStockDesign(root);
  fs.mkdirSync(path.join(legacyDir, 'recordings'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'recordings', 'coverage.json'), JSON.stringify([{ round: 'round-1', unit: 'lines', cumulative: { covered: 20, total: 25, files: 1 }, thisRound: { covered: 20, total: 25, files: 1 } }]));
  fs.writeFileSync(path.join(legacyDir, 'surface.yaml'), YAML.stringify({ http: { routes: [{ method: 'GET', path: '/items' }, { method: 'POST', path: '/items/' }, { method: 'GET', path: '/health' }] } }));
  fs.writeFileSync(path.join(legacyDir, 'unobserved.yaml'), YAML.stringify({ races: [{ id: 'U-1', what: 'dos altas del mismo sku', why: 'sin unicidad: no observada' }] }));

  // prepareCharacterization lee lo mismo que el comando, salvo el sandbox (que aquí no hay).
  const prep = prepareCharacterization(legacyDir);
  assert.deepEqual(prep.errors.filter((e) => !/[\\/]sandbox$/.test(e)), []);
  assert.deepEqual(prep.planned.map((p) => p.id), ['FL-ITM-001', 'FL-ITM-002', 'FL-ITM-003', 'FL-ITM-004']);
  assert.equal(prep.newFlows, 1);

  const records = await run();
  writeCharacterization(prep, records, { snapshotHash: 'abc' });
  const resolve = (scenarios) => resolveCharacterized(loadCharacterized(specDir), scenarios, readCharacterization(scenarios, loadProvenance(specDir).doc).flows, 'stock');
  const green = resolve(SCENARIOS);
  assert.deepEqual([green.passed, green.failed, green.notRun, green.changed, green.orphans, green.errors], [['FL-ITM-001', 'FL-ITM-002', 'FL-ITM-003', 'FL-ITM-004'], [], [], [], [], []]);
  assert.equal(loadCharacterized(specDir).doc.legacy.snapshot, 'abc');

  const touched = SCENARIOS.replace('**Then**: Status `201`; `sku` es `"a"`.', '**Then**: Status `201`; `sku` es `"a"` y nada más.');
  assert.deepEqual(resolve(touched).changed, ['FL-ITM-001'], 'tocar la prosa de un flujo también lo deja sin ejecutar');

  const fidelity = fs.readFileSync(path.join(legacyDir, 'FIDELITY.md'), 'utf8');
  assert.match(fidelity, /^# Fidelidad del diseño recuperado: stock ← stock @ ba04b70$/m);
  assert.match(fidelity, /\| `keep` \| \*\*2 \/ 2\*\* \|/);
  assert.match(fidelity, /\| `fix` \| \*\*1 \/ 1\*\* \|/);
  assert.match(fidelity, /\| `frontier` \| \*\*1 \/ 1\*\* \|/);
  assert.match(fidelity, /\| `new` \| no aplica \| 1 flujo/);
  // La forma real de la serie (la escribe observe.js): la unidad fuera de `cumulative` y la etiqueta en `round`.
  assert.match(fidelity, /acumulada hasta `round-1`\): 20\/25 líneas \(80,0 %\)/);
  assert.match(fidelity, /Rutas del legacy sin operación en el diseño\*\* \(1\)[^\n]*\n {2}- `GET \/health`/);
  assert.match(fidelity, /races: `U-1` — dos altas del mismo sku — sin unicidad/);
  assert.match(fidelity, /`fix-validation-400`: el legacy responde 422 a un alta sin sku → .*\(FL-ITM-002\)/);
  assert.match(fidelity, /\| F-UNTYPED-QUANTITY \| guarda cualquier valor/);
  assert.doesNotMatch(fidelity, /\d{4}-\d{2}-\d{2}/, 'sin fechas: determinista');
  assert.equal(fs.readdirSync(path.join(legacyDir, 'recordings', 'characterization')).length, 4);
});

test('FIDELITY.md nombra los flujos en rojo con su primer motivo', () => {
  const records = [{ id: 'FL-A-001', mark: 'keep', ok: false, failures: ['paso 1 (x): status 500', 'otro'] }];
  const md = renderFidelity({ service: 's', legacy: { name: 'l' }, records, map: { legacy: { operations: {} } } });
  assert.match(md, /\| `keep` \| \*\*0 \/ 1\*\* \|/);
  assert.match(md, /- `FL-A-001` \(keep\): paso 1 \(x\): status 500 \(y 1 más\)/);
  assert.match(md, /sin serie/);
  assert.match(md, /sin `surface.yaml` con rutas/);
});

test('una ruta del legacy es la misma con :param, {param} o barra final', () => {
  assert.equal(routeKey('get', '/api/profiles/:username/'), routeKey('GET', '/api/profiles/{name}'));
  assert.equal(routeKey('POST', '/my-infos/unregister?passwordRequest=x'), routeKey('POST', '/my-infos/unregister'), 'la consulta fija del mapa no es parte de la ruta');
  assert.deepEqual(routesWithoutOperation({ http: { routes: [{ method: '*', path: '/x' }] } }, { legacy: { operations: {} } }), [], 'un * es un middleware, no una operación');
});

test('el sello no se escribe con un subconjunto (--only), y lleva la huella de lo ejecutado', async () => {
  const root = tmpDir('keel-recover-characterize-only-');
  const { legacyDir, specDir } = writeStockDesign(root);
  const prep = prepareCharacterization(legacyDir);
  writeCharacterization(prep, (await run()).slice(0, 1), { seal: false });
  assert.equal(loadCharacterized(specDir).present, false);
  assert.equal(fs.existsSync(path.join(legacyDir, 'FIDELITY.md')), false);
  const doc = sealDocument({ legacy: { name: 'stock', commit: null }, scenariosText: SCENARIOS, records: await run() });
  assert.deepEqual(doc.legacy, { name: 'stock' }, 'lo que no se sabe no se escribe');
  assert.ok(doc.flows.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)));
});

test('el diseño se llama como su directorio, aunque no se llame como el legacy (conduit ← realworld-node)', () => {
  const root = tmpDir('keel-recover-characterize-spec-');
  const { legacyDir, specDir } = writeStockDesign(root);
  const other = path.join(root, 'specs', 'almacen');
  fs.cpSync(specDir, other, { recursive: true });
  const prep = prepareCharacterization(legacyDir, { spec: other, sandbox: false });
  assert.deepEqual([prep.name, prep.service, prep.legacy.name], ['stock', 'almacen', 'stock']);
});

// ─── Hipótesis: una expectativa del lado legacy leída del código (`hypothesis`) ─────────────────────────────────────
// La corrida de control de shop-api (2026-10-23): FL-ORD-027 salió en rojo DOS veces porque su `legacy:` venía de leer el
// código y nada lo decía; el legacy dejaba el stock en 2000, no en 999. Con la marca, characterize lo dice como hipótesis
// refutada y trae lo que el legacy hizo de verdad.

const hypothesisSide = { statusClasses: { ok: 200 }, operations: { buy: { method: 'POST', path: '/api/buy' } } };
const hypothesisFlow = (step) => ({ id: 'FL-ORD-027', mark: 'fix', sha256: '0'.repeat(64), flow: { steps: [{ op: 'buy', expect: { status: 'ok' }, ...step }] } });
const hypothesisCtx = (body, sideName = 'legacy') => ({ side: hypothesisSide, sideName, semantics: {}, base: 'http://x', http: async () => ({ status: 200, body }), reset: async () => ({ ok: true }) });

test('una hipótesis que el legacy contradice sale como «hipótesis refutada», con lo que el legacy hizo de verdad', async () => {
  const planned = hypothesisFlow({ legacy: { status: 'ok', body: { stock: 999 } }, hypothesis: 'src/main/java/OrderService.java:88' });
  const record = await runFlow(hypothesisCtx({ stock: 2000 }), planned);
  assert.equal(record.ok, false, 'refutada, el flujo sigue en rojo: el diseño dice algo que el legacy no hace');
  assert.match(record.failures[0], /^paso 1 \(buy\): hipótesis refutada \(src\/main\/java\/OrderService\.java:88\): /);
  assert.deepEqual(record.hypotheses.refuted, [{ step: 1, op: 'buy', at: 'src/main/java/OrderService.java:88', observed: { status: 200, data: { stock: 2000 } } }]);
  assert.deepEqual(record.hypotheses.confirmed, []);
  assert.deepEqual(hypothesisTally([record]), { confirmed: 0, refuted: [{ id: 'FL-ORD-027', ...record.hypotheses.refuted[0] }] });
});

test('una hipótesis que el legacy cumple queda confirmada, y sin la marca el mismo rojo no dice que era una hipótesis', async () => {
  const confirmed = await runFlow(hypothesisCtx({ stock: 999 }), hypothesisFlow({ legacy: { status: 'ok', body: { stock: 999 } }, hypothesis: 'src/A.java:1' }));
  assert.equal(confirmed.ok, true);
  assert.deepEqual(confirmed.hypotheses.confirmed, [{ step: 1, op: 'buy', at: 'src/A.java:1' }]);
  const unmarked = await runFlow(hypothesisCtx({ stock: 2000 }), hypothesisFlow({ legacy: { status: 'ok', body: { stock: 999 } } }));
  assert.equal(unmarked.ok, false);
  assert.doesNotMatch(unmarked.failures[0], /hipótesis/);
  assert.deepEqual(unmarked.hypotheses.refuted, []);
});

test('la hipótesis es del lado legacy: contra el servicio regenerado (paridad) no cuenta', async () => {
  const record = await runFlow(hypothesisCtx({}, 'keel'), hypothesisFlow({ legacy: { status: 'ok' }, hypothesis: 'src/A.java:1', expect: { status: 'ok', body: { stock: 1 } } }));
  assert.equal(record.ok, false);
  assert.doesNotMatch(record.failures[0], /hipótesis/);
  assert.deepEqual(record.hypotheses, { confirmed: [], refuted: [] });
});

test('una hipótesis sin expectativa del lado legacy, o sin archivo:línea, es un defecto del flujo', async () => {
  const keep = { id: 'FL-X-001', mark: 'keep', sha256: '0'.repeat(64), flow: { steps: [{ op: 'buy', expect: { status: 'ok' } }, { op: 'buy', hypothesis: 'src/A.java:1' }] } };
  let touched = false;
  const record = await runFlow({ ...hypothesisCtx({}), reset: async () => ((touched = true), { ok: true }) }, keep);
  assert.equal(touched, false, 'el defecto se dice antes de tocar el legacy');
  assert.match(record.failures[0], /paso 2 \(buy\): marca una hipótesis \(src\/A\.java:1\) y no dice qué espera del legacy/);
  const block = '#### FL-X-002 — x\n\n```keel-flow\nsteps:\n  - op: buy\n    expect: { status: ok }\n    hypothesis: "lo leí en el servicio"\n```\n';
  assert.match(readFlowBlock(block).error, /hypothesis/);
});

test('FIDELITY.md cuenta las hipótesis y nombra cada refutada con lo que respondió el legacy', () => {
  const records = [
    { id: 'FL-ORD-027', mark: 'fix', ok: false, failures: ['paso 1 (buy): hipótesis refutada (src/A.java:88): body.stock'], hypotheses: { confirmed: [], refuted: [{ step: 1, op: 'buy', at: 'src/A.java:88', observed: { status: 200, data: { stock: 2000 } } }] } },
    { id: 'FL-ORD-001', mark: 'keep', ok: true, failures: [], hypotheses: { confirmed: [{ step: 2, op: 'buy', at: 'src/A.java:40' }], refuted: [] } }
  ];
  const md = renderFidelity({ service: 's', legacy: { name: 'l' }, records, map: { legacy: { operations: {} } } });
  assert.match(md, /\*\*Hipótesis\*\* \(expectativas leídas del código, `hypothesis` en el paso\): 1 confirmada\(s\) por el legacy, 1 refutada\(s\)\./);
  assert.match(md, /- `FL-ORD-027` paso 1 \(`buy`\): src\/A\.java:88 no es lo que hace el legacy, que respondió 200 con \{"stock":2000\}/);
});

test('un fix con noFlow y sin bloque (una carrera) no se planifica contra el legacy y FIDELITY.md lo cuenta aparte', () => {
  const doc = { fixes: [{ id: 'fix-carrera', noFlow: { why: 'una carrera no se ve en serie', proof: 'R0-034' } }], frontier: [] };
  const text = '### FL-CON-001: dos reservas a la vez\n**Caracterización**: `fix` (`fix-carrera`).\n**Then**: solo una gana.';
  const flows = readCharacterization(text, doc).flows;
  assert.deepEqual(plannedFlows(text, flows), [], 'su prueba contra el legacy es noFlow.proof');
  const md = renderFidelity({ service: 's', legacy: { name: 'l' }, records: [], proseOnlyFixes: 1, map: { legacy: { operations: {} } } });
  assert.match(md, /\| `fix` con `noFlow` \| no aplica \| 1 flujo\(s\)/);
});

test('errors: el error del diseño que el legacy responde a su manera se comprueba con su status, y el flujo sigue keep', () => {
  // El método fija 404 VENUE_NOT_FOUND; el legacy responde 400 con un mensaje. Sin `errors` sería un fix, y el
  // comportamiento de negocio (que el recinto no existe) no se contrastaría con el legacy.
  const legacy = {
    errorCode: undefined,
    errors: {
      VENUE_NOT_FOUND: { status: 400, when: { path: 'message', matches: 'no existe el recinto' } },
      VENUE_ALREADY_EXISTS: { status: 400, when: { path: 'message', matches: 'ya existe' } },
      ACCESS_DENIED: { status: 401 },
    },
  };
  const want = { status: 404, code: 'VENUE_NOT_FOUND' };
  assert.deepEqual(check(want, { status: 400, raw: { message: 'no existe el recinto 7' } }, { side: legacy }), []);
  // sabotaje: el mismo 400 por OTRA causa no pasa por el error traducido
  assert.deepEqual(check(want, { status: 400, raw: { message: 'ya existe' } }, { side: legacy }), [
    'message = "ya existe", no dice VENUE_NOT_FOUND (/no existe el recinto/)',
  ]);
  // sabotaje: otro status
  assert.deepEqual(check(want, { status: 500, raw: { message: 'no existe el recinto 7' } }, { side: legacy }), [
    'status 500, se esperaba 400 (VENUE_NOT_FOUND en este lado)',
  ]);
  // sin discriminador, solo el status
  assert.deepEqual(check({ status: 403, code: 'ACCESS_DENIED' }, { status: 401, raw: {} }, { side: legacy }), []);
  // el otro lado no traduce: el diseño se compara tal cual
  const keel = { errorCode: 'code' };
  assert.deepEqual(check(want, { status: 404, raw: { code: 'VENUE_NOT_FOUND' } }, { side: keel }), []);
  assert.equal(check(want, { status: 400, raw: { message: 'no existe el recinto' } }, { side: keel }).length, 2);
});

test('errors con el code propio del lado: se compara ese, no el del diseño', () => {
  const side = { errorCode: 'error.kind', errors: { VENUE_NOT_FOUND: { status: 400, code: 'E_NOT_FOUND' } } };
  const want = { status: 404, code: 'VENUE_NOT_FOUND' };
  assert.deepEqual(check(want, { status: 400, raw: { error: { kind: 'E_NOT_FOUND' } } }, { side }), []);
  assert.deepEqual(check(want, { status: 400, raw: { error: { kind: 'E_DUP' } } }, { side }), [
    'code "E_DUP", se esperaba "E_NOT_FOUND" (VENUE_NOT_FOUND en este lado)',
  ]);
});

test('errors que comparten status sin nada que los distinga son ambiguos (FIDELITY.md lo dice)', () => {
  const side = {
    errors: {
      VENUE_NOT_FOUND: { status: 400 },
      HALL_NOT_FOUND: { status: 400 },
      VENUE_ALREADY_EXISTS: { status: 400, when: { path: 'message', matches: 'ya existe' } },
      ACCESS_DENIED: { status: 401 },
    },
  };
  assert.deepEqual(ambiguousErrors(side), [{ status: 400, codes: ['HALL_NOT_FOUND', 'VENUE_NOT_FOUND'] }]);
  assert.deepEqual(ambiguousErrors({}), []);
});

test('FIDELITY.md lista las traducciones del método aparte de los fix, y las que no se distinguen', () => {
  const map = {
    legacy: {
      operations: {},
      errors: {
        VENUE_NOT_FOUND: { status: 400, reason: 'fix-business-status, decidido el 2026-10-26' },
        HALL_NOT_FOUND: { status: 400 },
        ACCESS_DENIED: { status: 401, when: { path: 'message', matches: 'rol' } },
      },
    },
  };
  const md = renderFidelity({ service: 's', legacy: { name: 'l' }, records: [], map });
  assert.match(md, /## Traducciones del método/);
  assert.match(md, /\| `ACCESS_DENIED` \| 401 \| `message` ~ \/rol\/ \|/);
  assert.match(md, /\| `VENUE_NOT_FOUND` \| 400 \| solo el status \| fix-business-status/);
  assert.match(md, /\*\*Sin distinguir\.\*\*[\s\S]*- 400: `HALL_NOT_FOUND`, `VENUE_NOT_FOUND`/);
  const none = renderFidelity({ service: 's', legacy: { name: 'l' }, records: [], map: { legacy: { operations: {} } } });
  assert.match(none, /## Traducciones del método[^\n]*\n\nNinguna\./);
});

test('characterize no repite un flujo en verde que no cambió: mismo sello que la ejecución entera', async () => {
  const root = tmpDir('keel-recover-characterize-');
  const { legacyDir, specDir } = writeStockDesign(root);
  const prep = prepareCharacterization(legacyDir);
  const ctx0 = characterizationContext(prep, 'abc');
  const counted = () => {
    const legacy = fakeStock();
    let calls = 0;
    const http = legacy.http;
    legacy.http = (req) => {
      calls++;
      return http(req);
    };
    return { legacy, calls: () => calls };
  };

  const first = counted();
  const full = await runCharacterization(ctxFor(first.legacy), prep.planned);
  writeCharacterization(prep, full, { snapshotHash: 'abc', context: ctx0 });
  const fullSeal = fs.readFileSync(path.join(specDir, 'characterized.yaml'), 'utf8');
  assert.ok(first.calls() > 0);

  // nada cambió: los cuatro se reutilizan, el legacy no recibe ni una petición y el sello sale idéntico
  const reuse = reusableRecords(prep, prep.planned, ctx0);
  assert.deepEqual([...reuse.keys()], ['FL-ITM-001', 'FL-ITM-002', 'FL-ITM-003', 'FL-ITM-004']);
  const second = counted();
  const again = await runCharacterization(ctxFor(second.legacy), prep.planned, { reuse });
  assert.equal(second.calls(), 0);
  assert.ok(again.every((r) => r.reused));
  writeCharacterization(prep, again, { snapshotHash: 'abc', context: ctx0 });
  assert.equal(fs.readFileSync(path.join(specDir, 'characterized.yaml'), 'utf8'), fullSeal);

  // un flujo tocado se ejecuta, y solo ese
  const touchedText = SCENARIOS.replace('**Then**: Status `201`; `sku` es `"a"`.', '**Then**: Status `201`; `sku` es `"a"` y nada más.');
  const touched = { ...prep, scenariosText: touchedText, planned: plannedFlows(touchedText, marks(touchedText)) };
  assert.deepEqual([...reusableRecords(touched, touched.planned, ctx0).keys()], ['FL-ITM-002', 'FL-ITM-003', 'FL-ITM-004']);

  // otro contexto (contract-map, snapshot, convenciones o versión del comprobador): ninguno vale
  for (const key of ['contractMap', 'snapshot', 'conventions', 'tool']) {
    assert.equal(reusableRecords(prep, prep.planned, { ...ctx0, [key]: 'otro' }).size, 0, key);
  }
  // otra marca: tampoco
  const remarked = prep.planned.map((p) => (p.id === 'FL-ITM-001' ? { ...p, mark: 'frontier' } : p));
  assert.ok(!reusableRecords(prep, remarked, ctx0).has('FL-ITM-001'));

  // un rojo se repite siempre: es lo que se está reparando
  const recFile = path.join(legacyDir, 'recordings', 'characterization', 'FL-ITM-003.json');
  const rec = JSON.parse(fs.readFileSync(recFile, 'utf8'));
  fs.writeFileSync(recFile, JSON.stringify({ ...rec, ok: false, failures: ['x'] }));
  assert.ok(!reusableRecords(prep, prep.planned, ctx0).has('FL-ITM-003'));

  // el contexto real cambia con contract-map.yaml
  fs.appendFileSync(path.join(legacyDir, 'contract-map.yaml'), '\n# otro comentario\n');
  assert.notEqual(characterizationContext(prep, 'abc').contractMap, ctx0.contractMap);
});

test('setup.stubs (RG-15): se programan antes del primer paso, se quitan al terminar aunque falle, y un lado sin stubs no ejecuta', async () => {
  const side = { statusClasses: { created: 201 }, operations: { createOrder: { method: 'POST', path: '/orders' } } };
  const planned = (expectStatus) => ({
    id: 'FL-ORD-011',
    mark: 'keep',
    sha256: '0'.repeat(64),
    flow: { setup: { stubs: [{ request: { url: '/paymentAuth' }, response: { status: 200, jsonBody: { authorised: false } } }] }, steps: [{ op: 'createOrder', input: {}, expect: { status: expectStatus } }] },
  });
  const log = [];
  const ctx = {
    side,
    sideName: 'legacy',
    semantics: {},
    base: 'http://x',
    reset: async () => ({ ok: true }),
    http: async () => {
      log.push(`http con ${log.filter((l) => l.startsWith('+')).length - log.filter((l) => l === '-').length} stub(s)`);
      return { status: 406, body: { message: 'Payment declined' } };
    },
    addStub: async (m) => {
      log.push(`+${m.request.url}`);
      return { ok: true, undo: async () => (log.push('-'), { ok: true }) };
    },
  };
  assert.deepEqual((await runFlow(ctx, planned(406))).failures, []);
  assert.deepEqual(log, ['+/paymentAuth', 'http con 1 stub(s)', '-']);
  log.length = 0;
  const red = await runFlow(ctx, planned(201));
  assert.equal(red.ok, false);
  assert.equal(log.at(-1), '-', 'el stub se quita también con el flujo en rojo');
  // la paridad (sin addStub) no lo ejecuta contra el tercero de siempre
  let called = false;
  const noStubs = await runFlow({ ...ctx, sideName: 'keel', addStub: undefined, http: async () => ((called = true), { status: 201 }) }, planned(406));
  assert.equal(called, false);
  assert.match(noStubs.failures[0], /programa 1 stub\(s\) \(setup\.stubs\) y el lado keel no programa stubs/);
  // el bloque con setup valida contra el schema
  const fenced = (t) => '```keel-flow\n' + t + '```\n';
  assert.equal(readFlowBlock(fenced('setup:\n  stubs:\n    - request: { url: /x }\nsteps:\n  - op: createOrder\n')).error, null);
  assert.match(readFlowBlock(fenced('setup:\n  db: down\nsteps:\n  - op: createOrder\n')).error, /additional properties \(db\)/);
});
