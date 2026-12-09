// G67 (corrida job-dispatch-cycles nest-mysql, 2026-12-08): el arnés se bloqueaba a sí mismo. `db()`, `mongoEval()`
// y `resetState()` iban por `spawnSync`, y el servidor del flujo corre en el MISMO proceso: una transacción suya con la
// fila que la orden escribía no llegaba a su commit, porque el bucle de eventos estaba congelado, y la orden esperaba un
// bloqueo que solo soltaba ella misma (23 errores 1205 de MySQL en la corrida). Aquí se EJECUTA lo emitido sin base ni
// contenedores: `runAsync` deja correr el bucle, una orden pendiente hace lanzar a la petición siguiente, y todo
// ayudante que pasa por la base es asíncrono. Contra la base real lo mide harness-check (FL-PROBE-001-E,
// `--sabotage=sync-probe`).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { planFixture } from './helpers/emitted.js';
import { tmpDir } from './helpers/tmp.js';

const flowOf = (name, stack = null) => planFixture(name, stack ? { stack } : {}).files.find((file) => file.path === 'test/integration/support/flow.ts').content;
const flow = flowOf('job-dispatch');

/** El tramo de flow.ts con `run`, `runAsync`, el contador y `probed`, transpilado e importable. */
async function emittedProbes() {
  const start = flow.indexOf('export function run(');
  const end = flow.indexOf('/**', flow.indexOf('function probed('));
  assert.ok(start > 0 && end > start, 'flow.ts ya no tiene la forma que esta prueba recorta');
  const source = `import { spawn, spawnSync } from 'node:child_process';
let lastProbe: unknown = null;
${flow.slice(start, end)}
export { assertNoPendingProbe };
export const probeOf = () => lastProbe;
`;
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const file = path.join(tmpDir('keel-nest-probes-'), 'probes.mjs');
  fs.writeFileSync(file, js);
  return import(pathToFileURL(file).href);
}

const node = process.execPath;
const later = (ms, text) => ['-e', `setTimeout(() => process.stdout.write(${JSON.stringify(text)}), ${ms})`];

test('runAsync no congela el proceso: un temporizador del servidor corre mientras la orden espera', async () => {
  const { runAsync } = await emittedProbes();
  let ticked = false;
  setTimeout(() => (ticked = true), 30);
  const output = await runAsync(node, later(400, 'hecho'));
  assert.equal(output, 'hecho');
  assert.ok(ticked, 'el temporizador no corrió mientras la orden esperaba: el bucle estaba congelado');
});

test('run síncrono sí lo congela: la causa de G67, que runAsync evita', async () => {
  const { run } = await emittedProbes();
  let ticked = false;
  setTimeout(() => (ticked = true), 30);
  assert.equal(run(node, later(400, 'hecho')), 'hecho');
  assert.equal(ticked, false);
});

test('con una orden pendiente la petición siguiente lanza nombrando el await que falta, y después no', async () => {
  const { runAsync, assertNoPendingProbe } = await emittedProbes();
  const pending = runAsync(node, later(200, ''));
  assert.throws(() => assertNoPendingProbe('GET /x'), /GET \/x: hay 1 orden\(es\) del arnés sin terminar.*Falta un await delante de su llamada/);
  await pending;
  assert.doesNotThrow(() => assertNoPendingProbe('GET /x'));
  // send() lo comprueba antes de salir a la red.
  const send = flow.slice(flow.indexOf('async function send('));
  assert.ok(send.indexOf('assertNoPendingProbe(') < send.indexOf('await fetch('), 'send() comprueba las órdenes pendientes antes del fetch');
});

test('runAsync rechaza con la pista y las últimas líneas, registra el sondeo y libera el contador', async () => {
  const { runAsync, assertNoPendingProbe, probeOf } = await emittedProbes();
  await assert.rejects(runAsync(node, ['-e', "process.stderr.write('linea mala'); process.exit(3)"], '¿Está la base arriba?'), /falló \(código 3\)\. ¿Está la base arriba\?\nlinea mala/);
  assert.equal(probeOf().exitCode, 3);
  await assert.rejects(runAsync('keel-no-existe-este-ejecutable', ['x']), /keel-no-existe-este-ejecutable x falló/);
  assert.doesNotThrow(() => assertNoPendingProbe('GET /x'), 'un fallo deja el contador como estaba');
  // La entrada llega por stdin, como el script de mongoEval.
  assert.equal(await runAsync(node, ['-e', "process.stdin.pipe(process.stdout)"], '', 'por stdin'), 'por stdin');
});

test('todo ayudante que pasa por la base es asíncrono, y lo que lo llama lo espera', () => {
  const flows = [
    flow,
    flowOf('job-dispatch-mongo', { database: 'mongodb' }),
    flowOf('stock-reservation'),
    flowOf('asset-vault', { database: 'mongodb', broker: 'rabbitmq' }),
    flowOf('verification-codes'),
    flowOf('verification-codes-mongo', { database: 'mongodb' }),
    flowOf('profile-directory'),
    flowOf('payment-checkout')
  ];
  const helpers = ['db', 'mongoEval', 'resetState', 'fireTimer', 'fireSchedule', 'fireAgedSweeps', 'ageDeletion', 'expireIdempotencyKey', 'ageForDeadline', 'ageForReconciliation', 'holdFromReconciliation', 'stallInFlight', 'putInFlight', 'inFlightWithoutClock', 'clearAbandonedOutboxEvents', 'databaseAccepts'];
  const seen = new Set();
  for (const text of flows) {
    for (const helper of helpers) {
      const declared = new RegExp(`^(?:export )?(async )?function ${helper}\\([^)]*\\): (\\S+)`, 'm').exec(text);
      if (!declared) continue;
      seen.add(helper);
      assert.ok(declared[1] || declared[2].startsWith('Promise<'), `${helper} sigue siendo síncrono: ${declared[0]}`);
    }
    // Ninguna llamada sin esperar: o va con await, o es lo que devuelve una función (return db(...)).
    for (const line of text.split('\n')) {
      if (/^\s*(\*|\/\/)/.test(line) || /function \w+\(/.test(line)) continue;
      const call = new RegExp(`(^|[^\\w.])(${helpers.join('|')})\\(`).exec(line);
      if (!call) continue;
      assert.match(line, new RegExp(`(await|return) \\(?${call[2]}\\(|=> ${call[2]}\\(`), `llamada sin await: ${line.trim()}`);
    }
  }
  for (const helper of helpers.filter((name) => name !== 'databaseAccepts')) assert.ok(seen.has(helper), `ninguna fixture emite ${helper}: la prueba no lo mide`);
  // Las tres puertas a la base van por runAsync: una promesa sobre run() seguiría congelando el proceso.
  for (const [text, gates] of [[flow, ['db', 'resetState']], [flows[1], ['mongoEval', 'resetState']]]) {
    for (const gate of gates) {
      const body = text.slice(text.search(new RegExp(`function ${gate}\\(`))).split('\n}\n')[0];
      assert.match(body, /runAsync\(/, `${gate} no va por runAsync`);
      assert.doesNotMatch(body, /[^\w]run\(/, `${gate} pasa por run(), que es spawnSync`);
    }
  }
  const smoke = planFixture('job-dispatch').files.find((file) => file.path === 'test/integration/harness-smoke.test.ts').content;
  assert.match(smoke, /await expect\(resetState\(\)\)\.resolves/);
  assert.match(smoke, /expect\(\(await db\('SELECT 1'\)\)\.trim\(\)\)/);
});
