#!/usr/bin/env node
// EJECUTA el helper `contendVersion` del arnés de keel-spring (G136 de extremo a extremo, gen/version-contention.js)
// contra la infra/ real de stock-reservation: el guion de keel-core en una sesión aparte, la sonda NOWAIT, la entrega y el
// final del guion, por la misma vía que usa el arnés (archivo copiado al contenedor devtools y `sh -c "<cli> < archivo"`).
// En el papel del listener va el escritor de prueba de keel-core (`contentionWriterScript`): lee la versión y escribe con
// `WHERE lock_version = v`. No arranca la aplicación: la tabla la crea la red, con solo el id y la versión.
//
//   CT-1  con el escritor en la entrega, el escritor se queda sin fila y la versión sube una sola vez
//   CT-2  con una entrega que no escribe, el helper falla con CONTENTION_NO_WAITER
//
//   node packages/keel-spring/scripts/contention-check.js [--database=mysql] [--sabotage=contention-wait-zero|contention-ignore-exit] [--keep]
//
// Salidas: 0 verde (con sabotaje: cae en exactamente sus casos) · 1 rojo · 2 sin veredicto (infra, JDK).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { CONTENTION_HARNESS_SABOTAGES, CONTENTION_NO_WAITER, contentionShell, contentionTargets, contentionWriterScript } from '@keel-system/keel-core/gen/version-contention';
import { tmpDir } from '../test/helpers/tmp.js';
import { buildModel } from '../src/lib/model.js';
import { scaffoldService } from '../src/scaffold/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
const CLASS_NAME = 'ContentionProbeIT';

// Cada sabotaje conserva la forma: el helper compila y hace lo mismo salvo la pieza rota.
const SABOTAGES = {
  'contention-wait-zero': (text) => text.replace(/\.replace\(":waitSeconds", "\d+"\)/, '.replace(":waitSeconds", "0")'),
  'contention-ignore-exit': (text) => text.replace(/ {8}if \(session\.exitValue\(\) != 0\) \{\n[^\n]*\n {8}\}\n/, '')
};

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}
const runtime = [process.env.CONTAINER_RUNTIME, 'docker', 'podman'].filter(Boolean).find((name) => run(name, ['--version']).status === 0);
if (!runtime) {
  console.error('No hay docker ni podman en el PATH.');
  process.exit(2);
}
if (run('java', ['-version']).status !== 0) {
  console.error('No hay JDK en el PATH.');
  process.exit(2);
}

const service = loadService(path.join(fixturesDir, 'stock-reservation'));
const stack = { database, broker: 'rabbitmq' };
const model = buildModel({ manifest: service.manifest, layers: service.layers, stack });
model.stack = stack;
const [target] = contentionTargets(model);
const entry = DATABASES[database];
const dbName = model.service.name.replaceAll('-', '_');
const workspace = keep ? fs.mkdtempSync(path.join(os.tmpdir(), 'keel-contention-keep-')) : tmpDir('keel-contention-check-');
scaffoldService({ manifest: service.manifest, layers: service.layers, workspace, force: true, stack, acceptUnready: true });
const projectDir = path.join(workspace, 'services', fs.readdirSync(path.join(workspace, 'services'))[0]);
const abstractFile = walk(path.join(projectDir, 'src/integrationTest/java')).find((file) => path.basename(file) === 'AbstractFlowIT.java');
const abstractText = fs.readFileSync(abstractFile, 'utf8');
if (!abstractText.includes('protected static void contendVersion(')) {
  console.error('El arnés emitido no trae contendVersion.');
  process.exit(1);
}
if (sabotage) {
  const changed = SABOTAGES[sabotage](abstractText);
  if (changed === abstractText) {
    console.error(`El sabotaje '${sabotage}' no se aplica al AbstractFlowIT de hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  fs.writeFileSync(abstractFile, changed);
  console.log(`(sabotaje: ${sabotage}; tiene que caer ${CONTENTION_HARNESS_SABOTAGES[sabotage].breaks.join(', ')})`);
}

const devtools = `${model.service.name}-devtools`;
const literal = (id) => `${entry.uuidLiteral.prefix}${id}${entry.uuidLiteral.suffix}`;
const ids = { 'CT-1': crypto.randomUUID(), 'CT-2': crypto.randomUUID() };
const idType = database === 'postgresql' ? 'uuid' : 'binary(16)';
const setup = [`CREATE TABLE ${target.table} (${target.idColumn} ${idType} PRIMARY KEY, lock_version bigint NOT NULL);`, ...Object.values(ids).map((id) => `INSERT INTO ${target.table} (${target.idColumn}, lock_version) VALUES (${literal(id)}, 0);`)].join('\n');
const files = {
  '/tmp/keel-ct-setup.sql': setup,
  '/tmp/keel-ct-writer.sql': contentionWriterScript(database, target).replaceAll(':entityId', literal(ids['CT-1'])),
  '/tmp/keel-ct-version-1.sql': `SELECT lock_version FROM ${target.table} WHERE ${target.idColumn} = ${literal(ids['CT-1'])};`,
  '/tmp/keel-ct-version-2.sql': `SELECT lock_version FROM ${target.table} WHERE ${target.idColumn} = ${literal(ids['CT-2'])};`
};
const shellOf = (file) => contentionShell(database, entry, dbName, file);
const javaString = (text) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const pkg = /^package\s+([\w.]+);/m.exec(abstractText)[1];
fs.writeFileSync(
  path.join(path.dirname(abstractFile), `${CLASS_NAME}.java`),
  `package ${pkg};

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** La red de contendVersion (scripts/contention-check.js): no es parte del proyecto. */
class ${CLASS_NAME} {
    private static final String RUNTIME = ${javaString(runtime)};
    private static final String DEVTOOLS = ${javaString(devtools)};

    private static Process start(String command) {
        try {
            return new ProcessBuilder(RUNTIME, "exec", DEVTOOLS, "sh", "-c", command).redirectErrorStream(true).start();
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String lastLine(Process process) throws Exception {
        String out = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        process.waitFor();
        String last = "";
        for (String line : out.strip().split("\\\\R")) {
            if (!line.isBlank() && !line.startsWith("mysql:")) last = line.strip();
        }
        return last + (process.exitValue() == 0 ? "" : " (salida " + process.exitValue() + ": " + out.strip() + ")");
    }

    @Test
    void CT1_elEscritorQueLeyoAntesSeQuedaSinFila() throws Exception {
        Process[] writer = new Process[1];
        AbstractFlowIT.contendVersion(${javaString(target.entity)}, ${javaString(ids['CT-1'])}, () -> writer[0] = start(${javaString(shellOf('/tmp/keel-ct-writer.sql'))}));
        assertEquals("0", lastLine(writer[0]), "el escritor tenía que quedarse sin fila");
        assertEquals("1", lastLine(start(${javaString(shellOf('/tmp/keel-ct-version-1.sql'))})), "la versión sube una sola vez");
    }

    @Test
    void CT2_sinNadieQueEscribaElHelperFalla() throws Exception {
        IllegalStateException failure = assertThrows(IllegalStateException.class, () -> AbstractFlowIT.contendVersion(${javaString(target.entity)}, ${javaString(ids['CT-2'])}, () -> {}));
        assertTrue(failure.getMessage().contains(${javaString(CONTENTION_NO_WAITER.split(' (')[0])}), failure.getMessage());
        assertEquals("0", lastLine(start(${javaString(shellOf('/tmp/keel-ct-version-2.sql'))})), "sin choque la versión no se toca");
    }
}
`,
  'utf8'
);

function readResults() {
  const dir = path.join(projectDir, 'build/test-results/integrationTest');
  if (!fs.existsSync(dir)) return [];
  const file = fs.readdirSync(dir).find((name) => name.includes(CLASS_NAME) && name.endsWith('.xml'));
  if (!file) return [];
  const xml = fs.readFileSync(path.join(dir, file), 'utf8');
  const cases = [];
  const re = /<testcase[^>]*\bname="([^"]+)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const failure = /<(failure|error)[^>]*message="([^"]*)"/.exec(match[3] ?? '');
    cases.push({ id: match[1].replace(/^CT(\d)_.*$/, 'CT-$1'), name: match[1].replace(/\(.*\)$/, ''), ok: !failure, detail: failure ? failure[2].replaceAll('&quot;', '"').replaceAll('&#10;', ' ').slice(0, 300) : '' });
  }
  return cases;
}

console.log(`contention-check · stock-reservation (${database}) · ${runtime}`);
const compose = runtime === 'podman' ? ['podman', ['compose']] : ['docker', ['compose']];
const composeRun = (more) => run(compose[0], [...compose[1], '-f', 'infra/docker-compose.yaml', ...more], { cwd: projectDir });
let exitCode = 2;
try {
  const up = composeRun(['up', '-d', '--build', 'db', 'devtools']);
  if (up.status !== 0) {
    console.error(`No se pudo levantar db y devtools:\n${up.stderr.slice(-2000)}`);
  } else {
    let ready = false;
    const deadline = Date.now() + 180_000;
    const tmp = fs.mkdtempSync(path.join(workspace, 'ct-'));
    while (!ready && Date.now() < deadline) {
      ready = run(runtime, ['exec', devtools, 'sh', '-c', shellOf('/dev/null')]).status === 0;
      if (!ready) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
    for (const [target, content] of Object.entries(files)) {
      const local = path.join(tmp, path.basename(target));
      fs.writeFileSync(local, content);
      run(runtime, ['cp', local, `${devtools}:${target}`]);
    }
    const created = ready ? run(runtime, ['exec', devtools, 'sh', '-c', shellOf('/tmp/keel-ct-setup.sql')]) : { status: 1, stderr: 'la base no aceptó conexiones a tiempo' };
    if (created.status !== 0) {
      console.error(`No se pudo preparar la tabla: ${created.stdout}${created.stderr}`);
    } else {
      const gradle = run('sh', ['gradlew', 'integrationTest', '--tests', `*.${CLASS_NAME}`, '--console=plain', '--no-daemon'], { cwd: projectDir, env: { ...process.env, CONTAINER_RUNTIME: runtime } });
      const results = readResults();
      if (results.length === 0) {
        console.error('La sonda no llegó a ejecutarse. Salida de Gradle:');
        console.error((gradle.stdout + gradle.stderr).split('\n').slice(-60).join('\n'));
      } else {
        for (const item of results) console.log(`  ${item.ok ? 'OK  ' : 'KO  '} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
        const fell = results.filter((item) => !item.ok).map((item) => item.id).sort();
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
  if (keep) console.log(`\n  --keep: el proyecto queda en ${projectDir} y la infra en pie.`);
  else composeRun(['down', '-v']);
}
process.exit(exitCode);
