#!/usr/bin/env node
// EJECUTA el RELEVO de un índice único condicionado sobre una HIJA (G12 de PLAN-CORRIDAS-PAYMENT-1130.md) en el save que
// emite keel-spring, contra el motor real: el sujeto mailer-child-conditional (keel-core/test/helpers/child-conditional-designs.js),
// el MISMO que miden db-check de keel-nest, keel-dotnet y keel-go.
//
// Por qué existe: el agregado se guarda con UN save y Hibernate decide el orden de flush de sus hijas; el índice parcial se
// comprueba fila a fila y no se puede diferir. Si el flush escribe la hija que entra antes que la que sale, el camino
// feliz (cambiar el medio preferente de un Wallet, FL-MTH-003) muere con la unicidad del diseño. Nada de eso lo ve javac
// ni el arnés, que corre sobre H2.
//
//   node packages/keel-spring/scripts/relief-check.js [--database=<motor>] [--sabotage=child-relief] [--keep]
//   npm run relief-check --workspace packages/keel-spring
//
// Necesita podman o docker, y JDK. --sabotage=child-relief quita el relevo del adaptador: verde significa que caen las dos
// sondas, y solo ellas.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { loadService } from '@keel-system/keel-core';
import { tmpDir } from '../test/helpers/tmp.js';
import { buildModel } from '../src/lib/model.js';
import { scaffoldService } from '../src/scaffold/index.js';
import { databaseHealthProbe } from '../src/lib/stack-catalog.js';
import { conexionPerezosa } from '../src/lib/claim-probes.js';
import { CLASS_NAME, PACKAGE_LEAF, reliefRoots, reliefTestClass } from '../src/lib/child-relief-probes.js';
import { CHILD_CONDITIONAL_DESIGNS } from '../../keel-core/test/helpers/child-conditional-designs.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;

// El sabotaje quita el bloque del relevo del adaptador relacional: sigue compilando.
const SABOTAGES = {
  'child-relief': ['RepositoryImpl.java', /\n {8}\/\/ Relevo del índice único condicionado[^\n]*\n[\s\S]*?\n {8}\}(?=\n)/g, '']
};
// Los campos del sujeto cuyo formato no sabe fabricar sampleFor (finder-probes.js).
const OVERRIDES = { Template: { locale: '"es"' } };
// Lo que tiene que caer con cada sabotaje.
// Medido en PostgreSQL y MySQL: caen las DOS, porque Hibernate vuelca los INSERT antes que los UPDATE (como TypeORM en
// keel-nest; en keel-dotnet EF escribe al revés y la hija nueva entra bien sin el relevo).
const BREAKS = { 'child-relief': ['entraUnaHijaNuevaMientrasSaleLaAnterior', 'pasaDeUnaHijaAOtraYVuelve'] };

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function resolveRuntime() {
  const preferred = process.env.CONTAINER_RUNTIME;
  for (const runtime of preferred ? [preferred] : ['docker', 'podman']) {
    if (run(runtime, ['--version']).status !== 0) continue;
    const frontends = runtime === 'podman' ? [{ command: 'podman', prefix: ['compose'] }, { command: 'podman-compose', prefix: [] }] : [{ command: 'docker', prefix: ['compose'] }];
    return { runtime, frontends };
  }
  return null;
}

function composeUp(frontends, projectDir) {
  for (const frontend of frontends) {
    const result = run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'up', '-d', 'db'], { cwd: projectDir });
    if (result.status === 0) return frontend;
  }
  return null;
}

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

function classOf(projectDir, className) {
  const file = walk(path.join(projectDir, 'src/main/java')).find((candidate) => path.basename(candidate) === `${className}.java`);
  if (!file) throw new Error(`relief-check: no encuentro ${className}.java en el proyecto generado`);
  return /^package\s+([\w.]+);/m.exec(fs.readFileSync(file, 'utf8'))[1];
}

function readResults(projectDir, className) {
  const dir = path.join(projectDir, 'build/test-results/test');
  if (!fs.existsSync(dir)) return [];
  const file = fs.readdirSync(dir).find((name) => name.includes(className) && name.endsWith('.xml'));
  if (!file) return [];
  const xml = fs.readFileSync(path.join(dir, file), 'utf8');
  const cases = [];
  const re = /<testcase[^>]*\bname="([^"]+)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const failure = /<(failure|error)[^>]*message="([^"]*)"/.exec(match[3] ?? '');
    cases.push({ name: match[1].replace(/\(.*\)$/, ''), ok: !failure, detail: failure ? failure[2].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').slice(0, 300) : '' });
  }
  return cases;
}

// Los puertos que implementa el AGENTE: sin ellos el contexto no arranca. La misma regla que invariant-check.
function agentPorts(projectDir) {
  const sources = walk(path.join(projectDir, 'src/main/java')).filter((file) => file.endsWith('.java')).map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
  const all = sources.map(({ text }) => text).join('\n');
  const ports = [];
  for (const { text } of sources) {
    const match = /^public interface (\w+)(?:<[^>]*>)?\s*(?:extends ([^{]+))?\{/m.exec(text);
    if (!match) continue;
    const name = match[1];
    if (/Repository</.test(match[2] ?? '') || /<[^>]*>/.test(match[0].split('interface')[1].split('{')[0].split('extends')[0])) continue;
    if (new RegExp(`implements\\s[^{]*\\b${name}\\b`).test(all) || new RegExp(`interface \\w+[^{]*extends\\s[^{]*\\b${name}\\b`).test(all)) continue;
    if (new RegExp(`public ${name} \\w+\\(`).test(all)) continue;
    if (!new RegExp(`[(,]\\s*${name}\\s+\\w+\\s*[,)]`).test(all)) continue;
    ports.push({ type: name, fqn: `${/^package\s+([\w.]+);/m.exec(text)[1]}.${name}` });
  }
  return ports;
}

if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}
const runtime = resolveRuntime();
if (!runtime) {
  console.error('No hay docker ni podman en el PATH.');
  process.exit(2);
}
if (run('java', ['-version']).status !== 0) {
  console.error('No hay JDK en el PATH.');
  process.exit(2);
}

const [design] = CHILD_CONDITIONAL_DESIGNS;
const service = loadService(path.join(fixturesDir, design.from));
design.mutate(service.layers);
const stack = { database };
const model = buildModel({ manifest: service.manifest, layers: service.layers, stack });
const workspace = keep ? fs.mkdtempSync(path.join(os.tmpdir(), 'keel-relief-keep-')) : tmpDir('keel-relief-check-');
scaffoldService({ manifest: service.manifest, layers: service.layers, workspace, force: true, stack, acceptUnready: true });
const projectDir = path.join(workspace, 'services', fs.readdirSync(path.join(workspace, 'services'))[0]);

if (sabotage) {
  const [suffix, from, to] = SABOTAGES[sabotage];
  let applied = 0;
  for (const file of walk(path.join(projectDir, 'src/main/java')).filter((candidate) => candidate.endsWith(suffix))) {
    const text = fs.readFileSync(file, 'utf8');
    const changed = text.replace(from, to);
    if (changed !== text) {
      fs.writeFileSync(file, changed);
      applied += 1;
    }
  }
  if (applied === 0) {
    console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  console.log(`(sabotaje: ${sabotage} en ${applied} archivo(s); tiene que caer ${BREAKS[sabotage].join(', ')})`);
}

const db = YAML.parse(fs.readFileSync(path.join(projectDir, 'src/main/resources/parameters/local/db.yaml'), 'utf8'));
const roots = reliefRoots(model);
const typeNames = [...new Set([...roots.map((root) => root.name), ...model.entities.filter((entity) => !entity.isAggregateRoot && entity.persisted).map((entity) => entity.name), ...model.enums.map((e) => e.name)])];
const packages = {
  port: Object.fromEntries(roots.map((root) => [root.name, classOf(projectDir, `${root.name}Repository`)])),
  types: Object.fromEntries(typeNames.map((name) => [name, classOf(projectDir, name)]))
};
const testDir = path.join(projectDir, 'src/test/java', ...model.service.basePackage.split('.'), PACKAGE_LEAF);
fs.mkdirSync(testDir, { recursive: true });
const doubles = agentPorts(projectDir);
if (doubles.length > 0) console.log(`  (dobles de los puertos del agente: ${doubles.map((port) => port.type).join(', ')})`);
fs.writeFileSync(path.join(testDir, `${CLASS_NAME}.java`), reliefTestClass(model, { packages, properties: conexionPerezosa(db?.spring?.datasource ?? {}), doubles, overrides: OVERRIDES }), 'utf8');

console.log(`relief-check · ${design.name} (${database}) · ${runtime.runtime}`);
const frontend = composeUp(runtime.frontends, projectDir);
if (!frontend) {
  console.error('No se pudo levantar la base de infra/.');
  process.exit(2);
}
let exitCode = 2;
try {
  const probe = databaseHealthProbe(database, model.service.name.replaceAll('-', '_'));
  const deadline = Date.now() + probe.budgetSeconds * 1000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    ready = run(runtime.runtime, ['exec', `${service.manifest.service.name}-db`, ...probe.argv]).status === 0;
    if (!ready) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, probe.intervalSeconds * 1000);
  }
  if (!ready) {
    console.error('El motor no aceptó conexiones a tiempo.');
  } else {
    const gradle = run('sh', ['gradlew', 'test', '--tests', `*.${CLASS_NAME}`, '--console=plain', '--no-daemon'], { cwd: projectDir });
    const results = readResults(projectDir, CLASS_NAME);
    if (results.length === 0) {
      console.error('La suite no llegó a ejecutarse. Salida de Gradle:');
      console.error((gradle.stdout + gradle.stderr).split('\n').slice(-60).join('\n'));
    } else {
      for (const item of results) console.log(`  ${item.ok ? 'OK  ' : 'KO  '} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
      const fell = results.filter((item) => !item.ok).map((item) => item.name.replace(/^\w+_/, '')).sort();
      if (sabotage) {
        const want = [...BREAKS[sabotage]].sort();
        const exact = fell.join() === want.join();
        console.log(`\n  cayeron ${fell.join(', ') || 'ninguno'}; tenían que caer ${want.join(', ')} → ${exact ? 'VERDE (el sabotaje se ve, y solo en sus casos)' : 'ROJO'}`);
        exitCode = exact ? 0 : 1;
      } else {
        console.log(`\n  ${results.length - fell.length}/${results.length} en verde`);
        exitCode = fell.length > 0 ? 1 : 0;
      }
    }
  }
} finally {
  if (keep) console.log(`\n  --keep: el proyecto queda en ${projectDir} y la base en pie.`);
  else run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'down', '-v'], { cwd: projectDir });
}
process.exit(exitCode);
