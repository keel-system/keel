#!/usr/bin/env node
// Ejercita el ARNÉS DE INTEGRACIÓN documental de keel-nest (incremento 12d) contra su infraestructura real:
// el gemelo de harness-check para MongoDB, y lo que en keel-spring mide mongo-check sobre su AbstractFlowIT.
//
// Lo que solo la base real juzga, porque un script de mongosh roto no falla: devuelve cero o no modifica nada.
//   · que `mongoEval` haga llegar un script con comillas INTACTO (viaja por archivo) y que su salida se
//     imprima (por archivo mongosh no imprime la última expresión: vacío parecería un cero);
//   · que `resetState()` (infra/reset-db.sh) vacíe los documentos y CONSERVE los índices;
//   · que `stallInFlight` deje el estado Y el reloj rancio, que `putInFlight` deje un reloj DISTINTO (a ahora),
//     y que `inFlightWithoutClock` discrimine (cero con el reloj estampado, uno sin él);
//   · que `ageForReconciliation` envejezca SOLO la marca de espera, con el script que emite un diseño que la
//     tiene (asset-vault, que build no genera entero —storage es del incremento 13—: se lee de lo que emite);
//   · y la cadena entera: up.sh, validate-infra.sh, el humo del arnés y score-scenarios.sh puntuando;
//   · el BASELINE documental (incremento 16): con el servidor ya arrancado por los flujos, infra/export-indexes.sh
//     exporta los índices vivos y cada uno es el del contrato (keel-core/gen/document.js), sin que falte ni sobre
//     ninguno. Es lo que hace el agente de calidad; aquí se ejecuta y se falsa (--sabotage=index le quita un
//     índice al document-indexes.ts emitido: tiene que caer ESTA comprobación).
//
//   node packages/keel-nest/scripts/doc-harness-check.js [--keep] [--sabotage=index]
//   npm run doc-harness-check --workspace packages/keel-nest
//
// Necesita podman o docker, y red la primera vez.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { resolveStack, writeStackConfig } from '@keel-system/keel-core/gen/stack';
import { makeWorkspace, mountDesign, runCommand, FIXTURES_DIR } from '../test/helpers/workspace.js';
import { build } from '../src/commands/build.js';
import { planService } from '../src/scaffold/index.js';
import { resolveRuntime } from './lib/database-container.js';
import { documentIndexes, INDEX_EXPORT_FILE } from '@keel-system/keel-core/gen/document';
import { partialFilterObject } from '../src/scaffold/data-lifecycle.js';

const keep = process.argv.includes('--keep');
const sabotage = process.argv.find((arg) => arg.startsWith('--sabotage='))?.slice('--sabotage='.length) ?? null;
const SUBJECT = 'job-dispatch-mongo';
const isWindows = process.platform === 'win32';
const results = [];

function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function bashExecutable() {
  if (process.env.BASH_EXECUTABLE) return process.env.BASH_EXECUTABLE;
  if (isWindows) {
    for (const candidate of [
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe')
    ]) {
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
  }
  return 'bash';
}

const runtime = resolveRuntime();
if (!runtime) {
  console.error('doc-harness-check necesita podman o docker en marcha.');
  process.exit(2);
}
const env = { ...process.env, CONTAINER_RUNTIME: runtime };
const bash = (dir, script, args = []) => {
  const result = spawnSync(bashExecutable(), [script, ...args], { cwd: dir, encoding: 'utf8', env });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};
const npm = (dir, args) => {
  const result = spawnSync('npm', args, { cwd: dir, encoding: 'utf8', shell: isWindows, env });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
};

/**
 * Los scripts de `ageForReconciliation` que EMITE keel-nest para asset-vault, leídos de su flow.ts: medir una
 * copia escrita aquí comprobaría que mongosh sabe hacer un $set, no que el generador acierta.
 */
function emittedAging() {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'asset-vault'));
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'mongodb', broker: 'rabbitmq' } });
  const flow = files.find((file) => file.path.endsWith('support/flow.ts')).content;
  const table = flow.match(/const RECONCILIATION_AGING[^=]*= \{\n([\s\S]*?)\n\};/)?.[1];
  if (!table) throw new Error('asset-vault ya no emite ageForReconciliation');
  // Una entrada: 'activación': [['prefijo', 'sufijo']].
  const [, activation, prefix, suffix] = table.match(/'([^']+)': \[\['(.*)', '(.*)'\]\]/);
  return { activation, prefix: prefix.replace(/\\'/g, "'"), suffix: suffix.replace(/\\'/g, "'") };
}

const workspace = makeWorkspace('keel-nest-doc-harness-');
const specDir = mountDesign(workspace, SUBJECT);
const projectDir = path.join(workspace, 'services', `${SUBJECT}-nest`);
fs.mkdirSync(projectDir, { recursive: true });
writeStackConfig(projectDir, resolveStack({ database: 'mongodb' }, loadService(specDir).layers));
const generated = await runCommand(workspace, build, `specs/${SUBJECT}`, { defaults: true, acceptUnready: true });
if (!step('build genera el proyecto documental', generated.exitCode === undefined && fs.existsSync(path.join(projectDir, 'package.json')), generated.exitCode ? generated.output.slice(-1200) : '')) {
  process.exit(1);
}
// El sabotaje: el índice de la clave natural fuera del document-indexes.ts emitido (el servidor no lo crea).
const SABOTAGED_INDEX = 'uk_jobs_natural';
if (sabotage === 'index') {
  const file = path.join(projectDir, 'src', 'infrastructure', 'persistence', 'document-indexes.ts');
  const source = fs.readFileSync(file, 'utf8');
  const line = source.split('\n').find((candidate) => candidate.includes(`'${SABOTAGED_INDEX}'`));
  if (!line) throw new Error(`document-indexes.ts ya no declara ${SABOTAGED_INDEX} en una línea: el sabotaje no se aplica`);
  fs.writeFileSync(file, source.replace(`${line}\n`, ''));
  console.log(`(sabotaje: ${SABOTAGED_INDEX} fuera de document-indexes.ts)`);
} else if (sabotage) {
  throw new Error(`sabotaje desconocido: ${sabotage}`);
}
const install = npm(projectDir, ['install', '--no-audit', '--no-fund']);
if (!step('npm install', install.ok, install.ok ? '' : install.output.slice(-800))) process.exit(1);
const flows = bash(projectDir, 'infra/check-flows.sh');
step('check-flows.sh en verde (las pruebas de flujo y su arnés compilan)', flows.status === 0, flows.output.slice(-600));

const aging = emittedAging();
const flowsDir = path.join(projectDir, 'test', 'integration');
fs.writeFileSync(
  path.join(flowsDir, 'probe-document.test.ts'),
  `import { inFlightWithoutClock, mongoEval, putInFlight, resetState, stallInFlight, useFlow } from './support/flow.js';
import { randomUUID } from 'node:crypto';

const jobs = 'db.getCollection("jobs")';
const count = async (filter: string) => Number((await mongoEval(\`\${jobs}.countDocuments(\${filter})\`)).trim());
const field = async (id: string, name: string) => (await mongoEval(\`\${jobs}.findOne({ _id: UUID("\${id}") }).\${name}\`)).trim();
const seed = (id: string, status: string, clock: string) =>
  mongoEval(\`\${jobs}.insertOne({ _id: UUID("\${id}"), reference: "probe-\${id}", status: "\${status}", running_since: \${clock} }).acknowledged\`);

describe('FL-PROBE-101 · el arnés documental', () => {
  useFlow();
  it('FL-PROBE-101-A: mongoEval hace llegar las comillas y devuelve lo impreso', async () => {
    expect((await mongoEval('db.getCollection("keel_probe").insertOne({ a: "x \\'y\\'" }).acknowledged')).trim()).toBe('true');
    expect((await mongoEval('db.getCollection("keel_probe").countDocuments({ a: "x \\'y\\'" })')).trim()).toBe('1');
  });
  it('FL-PROBE-101-B: resetState vacía los documentos y conserva los índices', async () => {
    await mongoEval('db.getCollection("keel_probe").createIndex({ a: 1 }, { name: "ix_keel_probe_a" })');
    await resetState();
    expect((await mongoEval('db.getCollection("keel_probe").countDocuments({})')).trim()).toBe('0');
    expect((await mongoEval('db.getCollection("keel_probe").getIndexes().map((ix) => ix.name).join(",")')).trim()).toContain('ix_keel_probe_a');
    expect((await mongoEval('db.getCollection("jobs").getIndexes().map((ix) => ix.name).join(",")')).trim()).toContain('uk_jobs_natural');
  });
  it('FL-PROBE-101-C: stallInFlight deja el estado y el reloj rancio; putInFlight, el reloj a ahora', async () => {
    const stalled = randomUUID();
    const current = randomUUID();
    await seed(stalled, 'QUEUED', 'null');
    await seed(current, 'QUEUED', 'null');
    await stallInFlight('dispatchJobs', stalled);
    await putInFlight('dispatchJobs', current);
    expect(await field(stalled, 'status')).toBe('RUNNING');
    expect(await field(stalled, 'running_since.getTime()')).toBe('0');
    expect(await field(current, 'status')).toBe('RUNNING');
    expect(Date.now() - Number(await field(current, 'running_since.getTime()'))).toBeLessThan(60_000);
  });
  it('FL-PROBE-101-D: inFlightWithoutClock discrimina: cero con reloj, uno sin él', async () => {
    expect(await inFlightWithoutClock('dispatchJobs')).toBe(0);
    await seed(randomUUID(), 'RUNNING', 'null');
    await seed(randomUUID(), 'QUEUED', 'null');
    expect(await inFlightWithoutClock('dispatchJobs')).toBe(1);
    // Dentro del flujo el estado se acumula (el reset es por flujo): los dos de C y el de aquí.
    expect(await count('{ status: "RUNNING" }')).toBe(3);
  });
  it('FL-PROBE-101-E: el script de ageForReconciliation (el que emite asset-vault) envejece solo su marca', async () => {
    const id = randomUUID();
    await mongoEval(\`db.getCollection("assets").insertOne({ _id: UUID("\${id}"), status: "SCANNING", last_scanned_at: new Date() }).acknowledged\`);
    await mongoEval(${JSON.stringify(aging.prefix)} + id + ${JSON.stringify(aging.suffix)});
    expect((await mongoEval(\`db.getCollection("assets").findOne({ _id: UUID("\${id}") }).last_scanned_at.getTime()\`)).trim()).toBe('0');
    expect((await mongoEval(\`db.getCollection("assets").findOne({ _id: UUID("\${id}") }).status\`)).trim()).toBe('SCANNING');
  });
});
`
);
step(`ageForReconciliation de asset-vault emitido para '${aging.activation}'`, Boolean(aging.prefix && aging.suffix), aging.prefix);

const up = bash(projectDir, 'infra/up.sh');
if (!step('bash infra/up.sh', up.status === 0, up.status === 0 ? '' : up.output.slice(-1500))) process.exit(1);
try {
  const validate = bash(projectDir, 'infra/validate-infra.sh');
  step('bash infra/validate-infra.sh (MongoDB primario de su replica set)', validate.status === 0, validate.status === 0 ? '' : validate.output.slice(-1200));
  const scored = bash(projectDir, 'infra/score-scenarios.sh');
  const has = (pattern) => pattern.test(scored.output);
  // El humo corre antes que los flujos: con SMOKE-3 (mongoEval) roto, score sale con 2 y nombra el arnés.
  // score sale con 2 cuando el arnés está roto (el humo falla y no corre ningún flujo): con mongoEval sin su
  // print(...), SMOKE-3 lo pone así (medido).
  step('el humo del arnés en verde (reset, servidor, la base responde a un script)', scored.status !== 2 && !has(/Humo del arnés[^\n]*\n[^\n]*(FALLO|KO)/), scored.status === 2 ? scored.output.slice(-1500) : '');
  step('score-scenarios.sh sale con 0 y la matriz limpia', scored.status === 0 && has(/RESULTADO: OK/), `código ${scored.status}`);
  for (const letter of ['A', 'B', 'C', 'D', 'E']) {
    const id = `FL-PROBE-101-${letter}`;
    step(`sonda ${id} en verde`, has(new RegExp(`OK\\s+${id}`)), has(new RegExp(`OK\\s+${id}`)) ? '' : (scored.output.match(new RegExp(`.*${id}.*`))?.[0] ?? scored.output.slice(-2500)));
  }
  baselineSteps();
} finally {
  const down = bash(projectDir, 'infra/down.sh', ['--volumes']);
  step('bash infra/down.sh --volumes', down.status === 0, down.status === 0 ? '' : down.output.slice(-600));
}

/**
 * El baseline documental: lo que deja export-indexes.sh contra los índices del contrato. Los flujos ya arrancaron el
 * servidor (que crea los índices al arrancar), así que lo vivo es lo que crea lo emitido.
 */
function baselineSteps() {
  const exported = bash(projectDir, 'infra/export-indexes.sh');
  if (!step('bash infra/export-indexes.sh', exported.status === 0, exported.status === 0 ? '' : exported.output.slice(-800))) return;
  const live = JSON.parse(fs.readFileSync(path.join(projectDir, INDEX_EXPORT_FILE), 'utf8'));
  const { manifest, layers } = loadService(specDir);
  const { model } = planService({ manifest, layers, workspace, stack: { database: 'mongodb' } });
  const contract = documentIndexes(model, []);
  const missing = [];
  const different = [];
  for (const { collection, specs } of contract) {
    const byName = new Map((live[collection] ?? []).map((index) => [index.name, index]));
    for (const spec of specs) {
      const got = byName.get(spec.name);
      if (!got) {
        missing.push(`${collection}.${spec.name}`);
        continue;
      }
      const filter = partialFilterObject(spec);
      if (
        JSON.stringify(Object.keys(got.key)) !== JSON.stringify(spec.paths) ||
        got.unique !== spec.unique ||
        JSON.stringify(got.partialFilterExpression) !== JSON.stringify(filter)
      ) {
        different.push(`${collection}.${spec.name}: ${JSON.stringify(got)}`);
      }
    }
  }
  // Lo que sobra: un índice vivo que no sale del contrato (salvo el _id de MongoDB y la colección de la sonda).
  const declared = new Set(contract.flatMap(({ collection, specs }) => specs.map((spec) => `${collection}.${spec.name}`)));
  const extra = Object.entries(live)
    .filter(([collection]) => collection !== 'keel_probe')
    .flatMap(([collection, indexes]) => indexes.map((index) => `${collection}.${index.name}`))
    .filter((id) => !id.endsWith('._id_') && !declared.has(id));
  step(`export-indexes.sh: están los ${declared.size} índices del contrato`, missing.length === 0, missing.join(', '));
  step('export-indexes.sh: cada índice vivo tiene las claves, la unicidad y el filtro del contrato', different.length === 0, different.join(' | '));
  step('export-indexes.sh: no sobra ningún índice', extra.length === 0, extra.join(', '));
}

const failed = results.filter((result) => !result.ok).length;
if (keep) {
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-nest-doc-harness-kept-'));
  fs.cpSync(projectDir, kept, { recursive: true, filter: (source) => !source.includes('node_modules') });
  console.log(`Proyecto conservado en ${kept}`);
}
console.log(failed === 0 ? `\ndoc-harness-check: ${results.length}/${results.length} en verde.` : `\ndoc-harness-check: ${failed} paso(s) en rojo.`);
process.exit(failed === 0 ? 0 : 1);
