// Las funciones puras de las herramientas de sandboxes (cloud-runs.js, nets.js y lib/). Sin red ni sandboxes:
//   node --test scripts/cloud-runs/test/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NETS } from '../../../packages/keel-core/scripts/lib/net-status.js';
import { sandboxName, resolveSize, AUTO_SIZE, liveRunBatches } from '../cloud-runs.js';
import { templateName, parseToolchainVersions, mapWithLimit, safeName, parseArgs } from '../lib/sandbox.js';
import { catalog, selectNets, netSlug, EXCLUDED } from '../lib/net-catalog.js';
import { greenRows, liveNetBatches, minutesBetween, netSandboxName, STATE } from '../nets.js';

const VERSIONS = { node: 'v24.23.0', java: '25', dotnet: '10.0', go: 'go1.27.4' };

test('el nombre de un sandbox es válido y lleva la hora del lote', () => {
  assert.equal(sandboxName('notifications', 'go', '20261208-1530'), 'keel-notifications-go-1530');
  assert.equal(safeName('Keel_Net:compile check--'), 'keel-net-compile-check');
  assert.ok(netSandboxName('x'.repeat(80), '20261208-1530').length <= 63);
  // Dos redes que solo difieren al final no comparten sandbox aunque se recorten (lo destapó el doc-check de keel-nest).
  const green = netSandboxName('nest-doc-check-subject-catalog-conditional-mongo', '20261210-1302');
  const sabotage = netSandboxName('nest-doc-check-subject-catalog-conditional-mongo-sabotage-cw-delete-unversioned', '20261210-1302');
  assert.notEqual(green, sabotage);
  for (const name of [green, sabotage]) {
    assert.ok(name.length <= 63, name);
    assert.match(name, /-1302$/);
  }
  // Un nombre que cabe sigue igual.
  assert.equal(netSandboxName('keel-go:go-check', '20261210-1302'), 'keel-net-keel-go-go-check-1302');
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

test('el lote conserva la fila de estado.json de cada red de tipos, también las que llevan argumentos en su orden', async () => {
  const { statusIdOf } = await import('../nets.js');
  const typecheck = selectNets({ groups: ['typecheck'] });
  assert.deepEqual(typecheck.map(statusIdOf), NETS.map((entry) => entry.id));
  const [sabotage] = selectNets({ specs: ['keel-dotnet:cs-check --fixtures --sabotage=x'] });
  assert.equal(statusIdOf(sabotage), null);
});

test('cada caché de verdes la guarda solo una red de su paquete', async () => {
  const { GREEN_CACHE_OWNERS } = await import('../nets.js');
  assert.deepEqual(Object.values(GREEN_CACHE_OWNERS).sort(), ['keel-go', 'keel-spring']);
});

// ---------------------------------------------------------------- inc. 2: matriz, tokens y triage

test('la matriz: una corrida por entrada, con su clave y su stack relativo al archivo', async () => {
  const { parseMatrix, runKey } = await import('../cloud-runs.js');
  const runs = parseMatrix('runs:\n  - tech: go\n    variant: mysql\n    stack: stacks/go-mysql.json\n  - tech: nest\n', 'C:/probes');
  assert.deepEqual(runs.map((run) => run.key), ['go-mysql', 'nest']);
  assert.match(runs[0].stack.split(path.sep).join('/'), /probes\/stacks\/go-mysql\.json$/);
  assert.equal(runs[1].stack, null);
  assert.equal(runKey('go', null), 'go');
  assert.throws(() => parseMatrix('runs:\n  - tech: go\n  - tech: go\n', '.'), /repetida/);
  assert.throws(() => parseMatrix('runs:\n  - tech: rust\n', '.'), /desconocida/);
  assert.throws(() => parseMatrix('runs:\n  - tech: go\n    variant: My_SQL\n', '.'), /minúsculas/);
  assert.throws(() => parseMatrix('nada: 1\n', '.'), /runs/);
});

test('los tokens salen del result de stream-json; sin él, de los mensajes sin repetir id', async () => {
  const { agentUsage } = await import('../lib/triage.js');
  const assistant = (id, out) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: 10, output_tokens: out, cache_read_input_tokens: 100 } } });
  const partial = agentUsage([assistant('a', 5), assistant('a', 5), assistant('b', 7), '{"type":"assist'].join('\n'));
  assert.equal(partial.complete, false);
  assert.equal(partial.outputTokens, 12);
  assert.equal(partial.cacheReadTokens, 200);
  // Sin modelUsage, la suma de los `usage` de los result.
  const bare = JSON.stringify({ type: 'result', is_error: false, num_turns: 42, duration_ms: 1_800_000,
    result: 'hecho', usage: { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 50000, cache_creation_input_tokens: 300 } });
  const done = agentUsage([assistant('a', 5), bare].join('\n'));
  assert.deepEqual([done.complete, done.outputTokens, done.inputTokens, done.cacheReadTokens, done.turns, done.durationMinutes], [true, 2000, 1000, 50000, 42, 30]);
});

test('con varios result, los tokens y el coste son el ACUMULADO del último (modelUsage), no la suma', async () => {
  const { agentUsage } = await import('../lib/triage.js');
  const result = (turns, out, cost) => JSON.stringify({ type: 'result', num_turns: turns, duration_ms: 60_000, total_cost_usd: cost, result: 'ok',
    usage: { output_tokens: 100 }, modelUsage: { 'claude-sonnet-5-5': { inputTokens: 80, outputTokens: out, cacheReadInputTokens: 880_839, cacheCreationInputTokens: 143_842 } } });
  const usage = agentUsage([result(7, 9000, 0.4), result(3, 18_634, 0.68)].join('\n'));
  assert.deepEqual([usage.outputTokens, usage.inputTokens, usage.cacheReadTokens, usage.cacheCreationTokens, usage.costUsd, usage.turns],
    [18_634, 80, 880_839, 143_842, 0.68, 10]);
  assert.deepEqual(usage.models, ['claude-sonnet-5-5']);
});

test('el límite de uso se reconoce en agent.err o en el result con error, no en un result normal', async () => {
  const { hitQuota } = await import('../lib/triage.js');
  assert.equal(hitQuota({ isError: false, resultText: 'ok' }, ''), false);
  assert.equal(hitQuota({ isError: true, resultText: "Claude usage limit reached. Your limit will reset at 5am" }, ''), true);
  assert.equal(hitQuota({ isError: null, resultText: null }, 'API Error: 429 rate_limit_error'), true);
  assert.equal(hitQuota({ isError: false, resultText: 'el lote respeta el rate limit del proveedor' }, ''), false);
});

test('la matriz de escenarios es la ÚLTIMA línea RESULTADO de score-scenarios en la salida del agente', async () => {
  const { scenarioVerdict } = await import('../lib/triage.js');
  const call = (id) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'bash infra/score-scenarios.sh' } }] } });
  const output = (id, content) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  const jsonl = [
    call('a'),
    output('a', 'RESULTADO: KO — 3 escenario(s) en FALLO.\nMATRIZ'),
    call('b'),
    output('b', [{ type: 'text', text: 'MATRIZ\n  OK FL-1\nRESULTADO: OK — 40 escenario(s) al 100%.\n' }]),
  ].join('\n');
  assert.deepEqual(scenarioVerdict(jsonl), { verdict: 'OK', scenarios: 40, line: 'RESULTADO: OK — 40 escenario(s) al 100%.' });
  assert.equal(scenarioVerdict('{"type":"result"}'), null);
});

test('TRIAGE.md lleva una fila por corrida y destaca el límite de uso y lo sin declarar', async () => {
  const { renderTriage } = await import('../lib/triage.js');
  const usage = { complete: true, inputTokens: 1000, outputTokens: 20000, cacheReadTokens: 900000, cacheCreationTokens: 0, turns: 50, durationMinutes: 25, resultText: null };
  const text = renderTriage({ service: 'probe', commit: 'abc', design: 'D:/p' }, {
    go: { usage, quota: false, scenarios: { verdict: 'OK', scenarios: 9, line: 'RESULTADO: OK — 9 escenario(s) al 100%.' },
      footprint: { registered: 300, rewritten: 12 }, audit: { rewritten: { sealed: 1 }, red: ['internal/x.go'] }, generatorGaps: null, designGaps: null, errors: [], exitCode: '0' },
    nest: { usage: { ...usage, complete: false }, quota: true, scenarios: null, footprint: null, audit: null, generatorGaps: 'gaps: []', designGaps: null, errors: [], exitCode: '1' },
  });
  assert.match(text, /\| go \| OK \(9\) \| 12 reescritos de 300 \| \*\*1\*\* \| 20 k \/ 901 k \| 50 \| 25 \|/);
  assert.match(text, /\| nest \| — .*LÍMITE DE USO/);
  assert.match(text, /`internal\/x\.go`/);
});

test('el nombre de un sandbox conserva la hora aunque se trunque', async () => {
  const { stampedName } = await import('../lib/sandbox.js');
  const long = stampedName('keel-net', 'nest-deploy-check-job-dispatch-sabotage-otel-out-perms', '20261208-2223');
  assert.ok(long.length <= 63);
  assert.ok(long.endsWith('-2223'), long);
  assert.equal(stampedName('keel', 'probe-go', '20261208-2212'), 'keel-probe-go-2212');
  // Dos redes que solo difieren más allá del carácter 63 tienen nombres distintos (antes chocaban: 2026-12-11).
  const one = stampedName('keel-net', 'dotnet-cs-check-fixtures-only-stock-reservation-sabotage-rd-no-redispatch', '20261211-1101');
  const two = stampedName('keel-net', 'dotnet-cs-check-fixtures-only-stock-reservation-sabotage-rd-any-error', '20261211-1101');
  assert.notEqual(one, two);
  assert.ok(one.length <= 63 && two.length <= 63);
});

// Las corridas van con Sonnet 5.5 por defecto (decisión del usuario, 2026-12-09): sin --model, el sandbox no puede
// caer en el modelo por defecto de la cuenta, que puede ser Opus. Las dos piezas: el lote y el script del sandbox.
test('sin --model, el lote y el sandbox usan claude-sonnet-5-5', () => {
  const runs = fs.readFileSync(new URL('../cloud-runs.js', import.meta.url), 'utf8');
  assert.match(runs, /const DEFAULT_MODEL = 'claude-sonnet-5-5';/);
  assert.match(runs, /model: options\.model \?\? DEFAULT_MODEL,/);
  assert.match(runs, /`--model \$\{batch\.model \?\? DEFAULT_MODEL\}`/);
  const provision = fs.readFileSync(new URL('../provision-sandbox.sh', import.meta.url), 'utf8');
  assert.match(provision, /^MODEL="claude-sonnet-5-5"$/m);
  assert.match(provision, /^MODEL_ARGS=\(--model "\$MODEL"\)$/m);
});

// Una sola tanda de redes a la vez (2026-12-09): run reconoce las vivas por los nombres de sus sandboxes.
test('liveNetBatches agrupa los sandboxes de red por lote, también los que llevan el prefijo del agente', () => {
  const ls = [
    'SANDBOX                                       AGENT    ID     STATUS',
    'keel-net-recover-test-1652                             sbx_1  ● running',
    'keel-net-nest-ts-check-1652                            sbx_2  ● running',
    'claude/keel-net-go-go-check-fixtures-1652     claude   sbx_3  ● running',
    'keel-net-spring-test-1655                              sbx_4  ● running',
    'keel-stock-reservation-go-rabbitmq-1617                sbx_5  ● stopped'
  ].join('\n');
  const live = liveNetBatches(ls);
  assert.deepEqual([...live.keys()].sort(), ['1652', '1655']);
  assert.equal(live.get('1652').length, 3);
  assert.ok(live.get('1652').includes('claude/keel-net-go-go-check-fixtures-1652'));
  assert.equal(liveNetBatches('SANDBOX AGENT ID STATUS\n').size, 0, 'sin sandboxes de red, ninguna tanda');
  // El nombre que pone netSandboxName se reconoce.
  assert.ok(liveNetBatches(`H\n${netSandboxName('keel-go:go-check --fixtures', '20261209-1655')}  x  y`).has('1655'));
});

// Una sola tanda viva por sonda (2026-12-09): launch reconoce las corridas en marcha por sus sandboxes.
test('liveRunBatches cuenta solo las corridas en marcha de ESA sonda, no las detenidas ni las redes ni otra sonda', () => {
  const ls = [
    'SANDBOX                                              AGENT    ID     STATUS',
    'keel-stock-reservation-go-rabbitmq-1617                       sbx_1  ● running',
    'claude/keel-stock-reservation-nest-kafka-1617        claude   sbx_2  ● running',
    'keel-stock-reservation-spring-rabbitmq-1503                   sbx_3  ○ stopped',
    'keel-stock-reservation-events-go-kafka-1049                   sbx_4  ● running',
    'keel-net-spring-test-1655                                     sbx_5  ● running'
  ].join('\n');
  const live = liveRunBatches(ls, 'stock-reservation');
  assert.deepEqual([...live.keys()], ['1617']);
  assert.deepEqual(live.get('1617').sort(), ['claude/keel-stock-reservation-nest-kafka-1617', 'keel-stock-reservation-go-rabbitmq-1617']);
  // Otra sonda cuyo nombre empieza igual: la suya, y solo la suya.
  assert.deepEqual([...liveRunBatches(ls, 'stock-reservation-events').keys()], ['1049']);
  // El nombre que pone sandboxName se reconoce.
  const name = sandboxName('product-catalog', 'go-mysql', '20261209-1119');
  assert.ok(liveRunBatches(`H\n${name}  x  ● running`, 'product-catalog').has('1119'));
});

// Lo que el agente ESCRIBE no es la matriz: solo lo que imprimió una orden de shell (control de file-vault, 2026-12-11).
test('scenarioVerdict no lee la matriz del texto del agente ni del informe de un subagente', async () => {
  const { scenarioVerdict } = await import('../lib/triage.js');
  const jsonl = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 's', name: 'Bash', input: {} }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's', content: 'RESULTADO: KO — 2 escenario(s) en FALLO.\n' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g', name: 'Agent', input: {} }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'g', content: 'RESULTADO: OK — 13 escenario(s) al 100%.' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Todo en verde: RESULTADO: OK — 13 escenario(s) al 100%.»' }] } }),
  ].join('\n');
  assert.equal(scenarioVerdict(jsonl).verdict, 'KO');
});

// El veredicto de la matriz no es la línea de la puerta de la huella (2026-12-09).
test('scenarioVerdict ignora el RESULTADO de check-footprint.sh', async () => {
  const { scenarioVerdict } = await import('../lib/triage.js');
  const jsonl = 'x RESULTADO: OK — 23 escenario(s) al 100%. y RESULTADO: OK — 322 archivos sellados; 0 cambiado(s), declarado(s) en generator-gaps. z';
  // En singular también (control de card-charges, 2026-12-12): «1 archivo(s) sellado(s)» se leía como la matriz.
  assert.equal(scenarioVerdict('RESULTADO: OK — 11 escenario(s) al 100%. RESULTADO: KO — 1 archivo(s) sellado(s) de build cambiado(s) sin declarar.').verdict, 'OK');
  assert.deepEqual(scenarioVerdict(jsonl), { verdict: 'OK', scenarios: 23, line: 'RESULTADO: OK — 23 escenario(s) al 100%.' });
});

// Un subagente en segundo plano no se mata a los 10 min: el de calidad lo dejaba sin informe (2026-12-09).
test('el agente se lanza esperando a sus subagentes en segundo plano', () => {
  const provision = fs.readFileSync(new URL('../provision-sandbox.sh', import.meta.url), 'utf8');
  assert.match(provision, /CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 claude -p/);
});

// El mongod embebido de flapdoodle se precarga donde flapdoodle lo busca. La ruta es la que pidió la prueba que falló en
// el control de mailer-guard-mongo (2026-12-10), copiada de su XML: si cambia la regla, el sandbox vuelve a descargar.
test('el archivo del mongod embebido va a la ruta de la caché de flapdoodle', async () => {
  const { embeddedMongoArchive, needsEmbeddedMongo } = await import('../lib/embedded-mongo.js');
  const archive = embeddedMongoArchive('7.0.4', 'debian11');
  assert.equal(archive.url, 'https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-debian11-7.0.4.tgz');
  assert.equal(
    archive.relativePath,
    'archives/https-fastdl-mongodb-org/56cb3d10404e5b9df5358ac4ee83efcb/linuxmongodb-linux-x86-64-debian11-7-0-4-tgz/' +
      '445c0ff71d20688a56a2ae4047a0466b63e6763afd748920a51bb2e1a4d1f4f8/archive.tgz'
  );
  // Solo keel-spring y solo con un diseño documental.
  const design = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-embedmongo-'));
  try {
    fs.mkdirSync(path.join(design, 'specs', 'doc'), { recursive: true });
    fs.writeFileSync(path.join(design, 'specs', 'doc', 'persistence.keel.yaml'), ['default:', '  model: document', ''].join('\n'));
    fs.mkdirSync(path.join(design, 'specs', 'rel'), { recursive: true });
    fs.writeFileSync(path.join(design, 'specs', 'rel', 'persistence.keel.yaml'), ['default:', '  model: relational', ''].join('\n'));
    assert.equal(needsEmbeddedMongo(design, 'doc', 'spring'), true);
    assert.equal(needsEmbeddedMongo(design, 'doc', 'go'), false);
    assert.equal(needsEmbeddedMongo(design, 'rel', 'spring'), false);
  } finally {
    fs.rmSync(design, { recursive: true, force: true });
  }
});

test('triage: los minutos son de reloj, de agent.start a agent.end', async () => {
  const { wallMinutes } = await import('../lib/triage.js');
  assert.equal(wallMinutes('2026-12-11T01:16:57Z\n', '2026-12-11T01:20:44Z\n'), 3.8);
  assert.equal(wallMinutes('2026-12-11T01:16:57Z', null), null, 'sin fin, la suma de los result');
  assert.equal(wallMinutes('basura', '2026-12-11T01:20:44Z'), null);
});

// G148: las redes que arrancan el perfil test documental de keel-spring llevan el mongod embebido (el proxy lo corta).
test('api-check de keel-spring sube el mongod embebido y run-net.sh lo deja donde flapdoodle lo busca', async () => {
  const { needsEmbeddedMongoNet } = await import('../nets.js');
  assert.equal(needsEmbeddedMongoNet('keel-spring:api-check'), true);
  assert.equal(needsEmbeddedMongoNet('keel-spring:api-check --sabotage=not-found'), true);
  assert.equal(needsEmbeddedMongoNet('keel-spring:test'), false);
  const runner = fs.readFileSync(new URL('../run-net.sh', import.meta.url), 'utf8');
  assert.match(runner, /\$HOME\/\.embedmongo\/\$\(cat "\$WORKSPACE\/embedmongo\.path"\)/);
});
