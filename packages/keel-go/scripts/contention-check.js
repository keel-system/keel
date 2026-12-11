#!/usr/bin/env node
// EJECUTA el helper `ContendVersion` del arnés de keel-go (G136 de extremo a extremo, keel-core/gen/version-contention.js)
// contra la base real de stock-reservation: el guion de keel-core por la entrada estándar en una sesión aparte, la sonda
// NOWAIT, la entrega y el final del guion, tal como lo emite tests/integration/contention_test.go. En el papel del listener
// va el escritor de prueba de keel-core (`contentionWriterScript`). No arranca el servidor: la tabla la crea la red, con
// solo el id y la versión. Los casos y los sabotajes son los de los otros tres (CT-1, CT-2). En Go el fallo del helper es un
// `Fatalf`, que una prueba no captura: CT-2 es una prueba que TIENE que fallar con la frase del guion.
//
//   node packages/keel-go/scripts/contention-check.js [--database=mysql] [--sabotage=contention-wait-zero|contention-ignore-exit] [--keep]
//
// Salidas: 0 verde (con sabotaje: cae en exactamente sus casos) · 1 rojo · 2 sin veredicto.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { CONTENTION_HARNESS_SABOTAGES, CONTENTION_NO_WAITER, contentionCliArgv, contentionWriterScript } from '@keel-system/keel-core/gen/version-contention';
import { resolveRuntime } from '../../keel-nest/scripts/lib/database-container.js';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR, makeWorkspace } from '../test/helpers/workspace.js';
import { goString } from '../src/lib/go-source.js';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const DESIGN = 'stock-reservation';
const FILE = path.join('tests', 'integration', 'contention_test.go');

const SABOTAGES = {
  'contention-wait-zero': (text) => text.replace(/":waitSeconds", "\d+"/, '":waitSeconds", "0"'),
  'contention-ignore-exit': (text) => text.replace(/\t\tif err != nil \{\n\t\t\ts\.Fatalf\("ContendVersion: %s %s: %v\\n%s"[^\n]*\n\t\t\}\n/, '\t\t_ = err\n')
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
const run = (command, commandArgs, options = {}) => {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options, env: { ...process.env, CONTAINER_RUNTIME: runtime, ...(options.env ?? {}) } });
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};

const workspace = makeWorkspace('keel-go-contention-check-');
const dir = path.join(workspace, 'project');
const { manifest, layers } = loadService(path.join(FIXTURES_DIR, DESIGN));
const plan = planService({ manifest, layers, workspace, stack: { database, broker: 'rabbitmq' } });
for (const file of plan.files) {
  const target = path.join(dir, file.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, file.content);
}
const harness = path.join(dir, FILE);
if (!fs.existsSync(harness)) {
  console.error('El arnés emitido no trae contention_test.go.');
  process.exit(1);
}
if (sabotage) {
  const text = fs.readFileSync(harness, 'utf8');
  const changed = SABOTAGES[sabotage](text);
  if (changed === text) {
    console.error(`El sabotaje '${sabotage}' no se aplica al contention_test.go de hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  fs.writeFileSync(harness, changed);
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
  path.join(dir, 'tests', 'integration', 'contention_probe_test.go'),
  `//go:build integration

package integration

import (
\t"os/exec"
\t"strings"
\t"testing"
)

func contentionSession(script string) string {
\tcmd := exec.Command(containerRuntime(), append([]string{"exec", "-i", dbContainer}, contentionArgs...)...)
\tcmd.Stdin = strings.NewReader(script)
\tout, err := cmd.CombinedOutput()
\tlast := ""
\tfor _, line := range strings.Split(strings.TrimSpace(string(out)), "\\n") {
\t\tif line != "" && !strings.HasPrefix(line, "mysql:") {
\t\t\tlast = strings.TrimSpace(line)
\t\t}
\t}
\tif err != nil {
\t\treturn last + " (" + err.Error() + ": " + string(out) + ")"
\t}
\treturn last
}

func TestContention_CT1(t *testing.T) {
\ts := &Scenario{T: t}
\twriter := make(chan string, 1)
\ts.ContendVersion("Reservation", ${goString(ids['CT-1'])}, func() {
\t\tgo func() { writer <- contentionSession(${goString(contentionWriterScript(database, target).replaceAll(':entityId', literal(ids['CT-1'])))}) }()
\t})
\tif got := <-writer; got != "0" {
\t\tt.Fatalf("el escritor tenía que quedarse sin fila: %s", got)
\t}
\tif got := contentionSession(${goString(`SELECT lock_version FROM ${target.table} WHERE id = ${literal(ids['CT-1'])};`)}); got != "1" {
\t\tt.Fatalf("la versión tenía que subir una sola vez: %s", got)
\t}
}

// TestContention_CT2 TIENE que fallar: sin nadie que escriba, el helper falla el escenario con la frase del guion.
func TestContention_CT2(t *testing.T) {
\ts := &Scenario{T: t}
\ts.ContendVersion("Reservation", ${goString(ids['CT-2'])}, func() {})
}
`
);

console.log(`contention-check · ${DESIGN} (${database}) · ${runtime}`);
const compose = (more) => run(runtime, ['compose', '-f', 'infra/docker-compose.yaml', ...more], { cwd: dir });
let exitCode = 2;
try {
  const tidied = run('go', ['mod', 'tidy'], { cwd: dir });
  const binary = path.join(dir, 'build', process.platform === 'win32' ? 'contention.test.exe' : 'contention.test');
  const built = tidied.status === 0 ? run('go', ['test', '-c', '-tags', 'integration', '-o', binary, './tests/integration/'], { cwd: dir }) : tidied;
  const up = built.status === 0 ? compose(['up', '-d', 'db']) : built;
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
      const tested = run(binary, ['-test.run', '^TestContention_', '-test.count', '1', '-test.v'], { cwd: path.join(dir, 'tests', 'integration') });
      const block = (name) => {
        const start = tested.output.indexOf(`=== RUN   ${name}`);
        return start < 0 ? '' : tested.output.slice(start, tested.output.indexOf('=== RUN', start + 10) >= 0 ? tested.output.indexOf('=== RUN', start + 10) : undefined);
      };
      const verdict = (name) => (new RegExp(`^--- PASS: ${name}\\b`, 'm').test(tested.output) ? 'PASS' : new RegExp(`^--- FAIL: ${name}\\b`, 'm').test(tested.output) ? 'FAIL' : 'NONE');
      const ct1 = verdict('TestContention_CT1') === 'PASS';
      const ct2 = verdict('TestContention_CT2') === 'FAIL' && tested.output.includes(CONTENTION_NO_WAITER.split(' (')[0]);
      if (verdict('TestContention_CT1') === 'NONE') {
        console.error(`La sonda no llegó a ejecutarse:\n${tested.output.slice(-3000)}`);
      } else {
        console.log(`  ${ct1 ? 'OK  ' : 'KO  '} CT-1: el escritor que leyó antes se queda sin fila${ct1 ? '' : ` — ${block('TestContention_CT1').slice(0, 600)}`}`);
        console.log(`  ${ct2 ? 'OK  ' : 'KO  '} CT-2: sin nadie que escriba, el helper falla${ct2 ? '' : ` — ${block('TestContention_CT2').slice(0, 600)}`}`);
        const fell = [ct1 ? null : 'CT-1', ct2 ? null : 'CT-2'].filter(Boolean);
        if (sabotage) {
          const want = [...CONTENTION_HARNESS_SABOTAGES[sabotage].breaks].sort();
          const exact = fell.join() === want.join();
          console.log(`\n  cayeron ${fell.join(', ') || 'ninguno'}; tenían que caer ${want.join(', ')} → ${exact ? 'VERDE' : 'ROJO'}`);
          exitCode = exact ? 0 : 1;
        } else {
          console.log(`\n  ${2 - fell.length}/2 en verde`);
          exitCode = fell.length > 0 ? 1 : 0;
        }
      }
    }
  }
} finally {
  if (keep) console.log(`\n  --keep: el proyecto queda en ${dir} y la base en pie.`);
  else compose(['down', '-v']);
}
process.exit(exitCode);
