#!/usr/bin/env node
// EJECUTA el helper `contendVersion` del arnés de keel-nest (G136 de extremo a extremo, keel-core/gen/version-contention.js)
// contra la base real de stock-reservation: el guion de keel-core por stdin en una sesión aparte, la sonda NOWAIT, la
// entrega y el final del guion, tal como lo emite flow.ts. En el papel del listener va el escritor de prueba de keel-core
// (`contentionWriterScript`): lee la versión y escribe con `WHERE lock_version = v`. No arranca el servidor: la tabla la
// crea la red, con solo el id y la versión. Los casos y los sabotajes son los de keel-spring (CT-1, CT-2).
//
//   node packages/keel-nest/scripts/contention-check.js [--database=mysql] [--sabotage=contention-wait-zero|contention-ignore-exit] [--keep]
//
// Salidas: 0 verde (con sabotaje: cae en exactamente sus casos) · 1 rojo · 2 sin veredicto.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { resolveStack, writeStackConfig } from '@keel-system/keel-core/gen/stack';
import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { CONTENTION_HARNESS_SABOTAGES, CONTENTION_NO_WAITER, contentionCliArgv, contentionWriterScript } from '@keel-system/keel-core/gen/version-contention';
import { makeWorkspace, mountDesign, runCommand } from '../test/helpers/workspace.js';
import { build } from '../src/commands/build.js';
import { resolveRuntime } from './lib/database-container.js';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const isWindows = process.platform === 'win32';
const DESIGN = 'stock-reservation';

const SABOTAGES = {
  'contention-wait-zero': (text) => text.replace(/\.replaceAll\(':waitSeconds', '\d+'\)/, ".replaceAll(':waitSeconds', '0')"),
  'contention-ignore-exit': (text) => text.replace(/\n {2}if \(failure\) throw new Error\(`contendVersion: [^\n]*\n/, '\n')
};
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}
const runtime = resolveRuntime();
if (!runtime) {
  console.error('contention-check necesita podman o docker en marcha.');
  process.exit(2);
}
const env = { ...process.env, CONTAINER_RUNTIME: runtime };
const run = (command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', env, ...options });
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};

const workspace = makeWorkspace('keel-nest-contention-check-');
const specDir = mountDesign(workspace, DESIGN);
const projectDir = path.join(workspace, 'services', `${DESIGN}-nest`);
fs.mkdirSync(projectDir, { recursive: true });
writeStackConfig(projectDir, resolveStack({ database, broker: 'rabbitmq' }, loadService(specDir).layers));
const generated = await runCommand(workspace, build, `specs/${DESIGN}`, { defaults: true, acceptUnready: true });
if (generated.exitCode) {
  console.error(generated.output);
  process.exit(1);
}
const flowTs = path.join(projectDir, 'test', 'integration', 'support', 'flow.ts');
const flowText = fs.readFileSync(flowTs, 'utf8');
if (!flowText.includes('export async function contendVersion(')) {
  console.error('El flow.ts emitido no trae contendVersion.');
  process.exit(1);
}
if (sabotage) {
  const changed = SABOTAGES[sabotage](flowText);
  if (changed === flowText) {
    console.error(`El sabotaje '${sabotage}' no se aplica al flow.ts de hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  fs.writeFileSync(flowTs, changed);
  console.log(`(sabotaje: ${sabotage}; tiene que caer ${CONTENTION_HARNESS_SABOTAGES[sabotage].breaks.join(', ')})`);
}

const entry = DATABASES[database];
const dbName = DESIGN.replaceAll('-', '_');
const container = `${DESIGN}-db`;
const argv = contentionCliArgv(database, entry, dbName);
const literal = (id) => `${entry.uuidLiteral.prefix}${id}${entry.uuidLiteral.suffix}`;
const target = { table: 'reservations', idColumn: 'id' };
const ids = { 'CT-1': crypto.randomUUID(), 'CT-2': crypto.randomUUID() };
const idType = database === 'postgresql' ? 'uuid' : 'binary(16)';
const setup = [`CREATE TABLE ${target.table} (${target.idColumn} ${idType} PRIMARY KEY, lock_version bigint NOT NULL);`, ...Object.values(ids).map((id) => `INSERT INTO ${target.table} (${target.idColumn}, lock_version) VALUES (${literal(id)}, 0);`)].join('\n');
const sql = (script) => run(runtime, ['exec', '-i', container, ...argv], { input: script });

fs.writeFileSync(
  path.join(projectDir, 'test', 'integration', 'contention-probe.test.ts'),
  `import { spawn } from 'node:child_process';
import { contendVersion } from './support/flow.js';

const RUNTIME = ${JSON.stringify(runtime)};
const ARGV: readonly string[] = ${JSON.stringify(['exec', '-i', container, ...argv])};

function session(script: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(RUNTIME, [...ARGV], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.on('close', (status) => {
      const last = out.trim().split('\\n').filter((line) => line && !line.startsWith('mysql:')).at(-1)?.trim() ?? '';
      resolve(status === 0 ? last : \`\${last} (salida \${status}: \${out.trim()})\`);
    });
    child.stdin.end(script);
  });
}

describe('contendVersion', () => {
  it('CT-1: el escritor que leyó antes se queda sin fila', async () => {
    let writer: Promise<string> = Promise.resolve('sin entrega');
    await contendVersion(${JSON.stringify('Reservation')}, ${JSON.stringify(ids['CT-1'])}, () => {
      writer = session(${JSON.stringify(contentionWriterScript(database, target).replaceAll(':entityId', literal(ids['CT-1'])))});
    });
    expect(await writer).toBe('0');
    expect(await session(${JSON.stringify(`SELECT lock_version FROM ${target.table} WHERE id = ${literal(ids['CT-1'])};`)})).toBe('1');
  });

  it('CT-2: sin nadie que escriba, el helper falla', async () => {
    await expect(contendVersion(${JSON.stringify('Reservation')}, ${JSON.stringify(ids['CT-2'])}, () => undefined)).rejects.toThrow(${JSON.stringify(CONTENTION_NO_WAITER.split(' (')[0])});
    expect(await session(${JSON.stringify(`SELECT lock_version FROM ${target.table} WHERE id = ${literal(ids['CT-2'])};`)})).toBe('0');
  });
});
`
);

console.log(`contention-check · ${DESIGN} (${database}) · ${runtime}`);
const compose = (more) => run(runtime, ['compose', '-f', 'infra/docker-compose.yaml', ...more], { cwd: projectDir });
let exitCode = 2;
try {
  const install = run('npm', ['install', '--no-audit', '--no-fund'], { cwd: projectDir, shell: isWindows });
  const up = install.status === 0 ? compose(['up', '-d', 'db']) : install;
  if (up.status !== 0) {
    console.error(up.output.slice(-3000));
  } else {
    const deadline = Date.now() + 180_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      ready = sql('SELECT 1;').status === 0;
      if (!ready) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
    const created = ready ? sql(setup) : { status: 1, output: 'la base no aceptó conexiones a tiempo' };
    if (created.status !== 0) {
      console.error(`No se pudo preparar la tabla: ${created.output}`);
    } else {
      const report = path.join(projectDir, 'build', 'contention-probe.json');
      run('npx', ['vitest', 'run', '--config', 'vitest.integration.config.ts', 'test/integration/contention-probe.test.ts', '--reporter=json', `--outputFile=${report}`], { cwd: projectDir, shell: isWindows });
      const results = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')).testResults.flatMap((file) => file.assertionResults) : [];
      if (results.length === 0) {
        console.error('La sonda no llegó a ejecutarse.');
      } else {
        for (const item of results) console.log(`  ${item.status === 'passed' ? 'OK  ' : 'KO  '} ${item.title}${item.failureMessages?.length ? ` — ${item.failureMessages[0].split('\n')[0].slice(0, 300)}` : ''}`);
        const fell = results.filter((item) => item.status !== 'passed').map((item) => item.title.split(':')[0]).sort();
        if (sabotage) {
          const want = [...CONTENTION_HARNESS_SABOTAGES[sabotage].breaks].sort();
          const exact = fell.join() === want.join();
          console.log(`\n  cayeron ${fell.join(', ') || 'ninguno'}; tenían que caer ${want.join(', ')} → ${exact ? 'VERDE' : 'ROJO'}`);
          exitCode = exact ? 0 : 1;
        } else {
          console.log(`\n  ${results.length - fell.length}/${results.length} en verde`);
          exitCode = fell.length > 0 ? 1 : 0;
        }
      }
    }
  }
} finally {
  if (keep) console.log(`\n  --keep: el proyecto queda en ${projectDir} y la base en pie.`);
  else compose(['down', '-v']);
}
process.exit(exitCode);
