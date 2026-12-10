#!/usr/bin/env node
// Ejercita el ARNÉS DE INTEGRACIÓN que emite keel-nest contra su infraestructura real.
//
// Por qué no está en `npm test`: necesita red (npm instala el proyecto), podman o docker, y tarda
// minutos. La suite del paquete compara el texto emitido y ejecuta el awk de la matriz contra un XML
// fabricado; esto es lo único que dice que la cadena entera funciona: que `infra/up.sh` levanta lo que
// el diseño pide, que `validate-infra.sh` lo ve listo, que el arnés arranca el servidor contra esa
// base, que `reset-db.sh` vacía los datos y RESPETA el historial de migraciones, que Vitest escribe el
// XML que `score-scenarios.sh` sabe leer, y que cada desenlace sale con su código y su evidencia.
//
//   node packages/keel-nest/scripts/harness-check.js [--keep] [--database=mysql] [--sabotage=reset-timer|db-lever|sync-probe]
//
// --sabotage=sync-probe (G67, corrida job-dispatch-cycles nest-mysql 2026-12-08) devuelve db() a spawnSync: con una
// transacción del PROPIO proceso sobre la fila, la orden del arnés espera un bloqueo que solo suelta ese proceso, que
// está congelado. La sonda de G67 (FL-PROBE-001-E) tiene que salir en rojo por tiempo, y solo ella.
//
// --sabotage=db-lever (G31, corrida notifications-dotnet 2026-12-03) deja stopDatabase sin parar nada (`inspect` en vez
// de `stop`): la sonda de la palanca (FL-PROBE-001-D) tiene que salir en rojo, y solo ella.
//   npm run harness-check --workspace packages/keel-nest
//
// Las pruebas de flujo son SONDAS escritas aquí (los handlers del proyecto recién generado son TODOs):
// una que pasa, una que falla a propósito, una cuyo flujo no llega a arrancar y una que rompe la caja
// negra. Cada una afirma un desenlace distinto del script.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeWorkspace, mountDesign, runCommand, NEST_READY_DESIGN } from '../test/helpers/workspace.js';
import { build } from '../src/commands/build.js';
import { resolveRuntime } from './lib/database-container.js';
import { loadService } from '@keel-system/keel-core';
import { resolveStack, writeStackConfig } from '@keel-system/keel-core/gen/stack';

const keep = process.argv.includes('--keep');
// El motor relacional: postgresql por defecto; --database=mysql pasa la misma batería por el otro.
const database = (process.argv.find((arg) => arg.startsWith('--database=')) ?? '--database=postgresql').split('=')[1];
// Un uuid en una sentencia de la sonda del cronómetro, y la hora de la base: `uuid` nativo en PostgreSQL, binary(16) en MySQL.
const uuidLiteral = (id) => (database === 'mysql' ? `UUID_TO_BIN('${id}')` : `'${id}'`);
const dbNow = database === 'mysql' ? 'UTC_TIMESTAMP(6)' : 'current_timestamp';
// Un plazo de una entidad que no existe: el reset tiene que llevárselo.
// El tope de espera de un bloqueo en la sentencia de la sonda de G67: sin él, en PostgreSQL la orden saboteada esperaría
// para siempre (y con ella el proceso entero, congelado por spawnSync).
const lockWaitPrefix = database === 'mysql' ? 'SET SESSION innodb_lock_wait_timeout = 10; ' : "SET lock_timeout = '10s'; ";
const timerProbeInsert =`INSERT INTO keel_timer (id, kind, entity_id, due_at, attempts) VALUES (${uuidLiteral('11111111-1111-4111-8111-111111111111')}, 'deadline:Probe.pending', ${uuidLiteral('22222222-2222-4222-8222-222222222222')}, ${dbNow}, 0)`;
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
  console.error('harness-check necesita podman o docker en marcha.');
  process.exit(2);
}
const env = { ...process.env, CONTAINER_RUNTIME: runtime };

function bash(projectDir, script, args = []) {
  const result = spawnSync(bashExecutable(), [script, ...args], { cwd: projectDir, encoding: 'utf8', env });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function npm(projectDir, args) {
  const result = spawnSync('npm', args, { cwd: projectDir, encoding: 'utf8', shell: isWindows, env });
  return { ok: result.status === 0, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

const workspace = makeWorkspace('keel-nest-harness-check-');
const specDir = mountDesign(workspace, NEST_READY_DESIGN.name, NEST_READY_DESIGN);
// El stack se fija ANTES del build escribiendo su keel-stack.json: build lo respeta en vez de preguntar.
const preProjectDir = path.join(workspace, 'services', `${NEST_READY_DESIGN.name}-nest`);
fs.mkdirSync(preProjectDir, { recursive: true });
writeStackConfig(preProjectDir, resolveStack({ database }, loadService(specDir).layers));
const generated = await runCommand(workspace, build, `specs/${NEST_READY_DESIGN.name}`, { defaults: true, acceptUnready: true });
const projectDir = path.join(workspace, 'services', `${NEST_READY_DESIGN.name}-nest`);
if (!step('build genera el proyecto', generated.exitCode === undefined && fs.existsSync(projectDir), generated.exitCode ? generated.output : '')) {
  process.exit(1);
}
// --sabotage=reset-timer (DSL 2.26, inc. 8): el reset vuelve a vaciar keel_timer entera, como antes. Verde es que caiga
// exactamente el paso del cronómetro (FL-PROBE-001-C): sin recurrentes, fireTimer no tiene qué adelantar.
if (process.argv.includes('--sabotage=reset-timer')) {
  const reset = path.join(projectDir, 'infra', 'reset-db.sh');
  const original = fs.readFileSync(reset, 'utf8');
  // La lista de lo que el TRUNCATE no toca, tal como queda escapada para `sh -c` (PostgreSQL y MySQL).
  const sabotaged = original.replace(/, (?:'\\''|\\?")keel_timer(?:'\\''|\\?")\)/g, ')');
  if (sabotaged === original) {
    console.error('sabotaje reset-timer: reset-db.sh ya no tiene la forma que el sabotaje rompe');
    process.exit(2);
  }
  fs.writeFileSync(reset, sabotaged);
}
// --sabotage=db-lever (G31): stopDatabase pregunta por el contenedor en vez de pararlo. Verde es que caiga FL-PROBE-001-D.
if (process.argv.includes('--sabotage=db-lever')) {
  const flowTs = path.join(projectDir, 'test', 'integration', 'support', 'flow.ts');
  const original = fs.readFileSync(flowTs, 'utf8');
  const sabotaged = original.replace("['stop', DATABASE_CONTAINER]", "['inspect', DATABASE_CONTAINER]");
  if (sabotaged === original) {
    console.error('sabotaje db-lever: flow.ts ya no tiene la forma que el sabotaje rompe');
    process.exit(2);
  }
  fs.writeFileSync(flowTs, sabotaged);
}
/// --sabotage=sync-probe (G67): db() vuelve a ir por run(), que es spawnSync, dentro de una función async para conservar la
// forma (el fallo llega como promesa rechazada, no como excepción síncrona). Verde es que caiga FL-PROBE-001-E.
if (process.argv.includes('--sabotage=sync-probe')) {
  const flowTs = path.join(projectDir, 'test', 'integration', 'support', 'flow.ts');
  const original = fs.readFileSync(flowTs, 'utf8');
  const sabotaged = original.replace(/return runAsync\((containerRuntime\(\), \['exec', DB_CONTAINER, \.\.\.DB_QUERY_ARGV, sql\][^\n]*)\);/, 'return (async () => run($1))();');
  if (sabotaged === original) {
    console.error('sabotaje sync-probe: flow.ts ya no tiene la forma que el sabotaje rompe');
    process.exit(2);
  }
  fs.writeFileSync(flowTs, sabotaged);
}
const sabotaged = process.argv.some((arg) => arg.startsWith('--sabotage='));
const install = npm(projectDir, ['install', '--no-audit', '--no-fund']);
if (!step('npm install', install.ok)) {
  console.error(install.output);
  process.exit(1);
}

const flowsDir = path.join(projectDir, 'test', 'integration');
const probe = (name, content) => fs.writeFileSync(path.join(flowsDir, `${name}.test.ts`), content);
const unprobe = (name) => fs.rmSync(path.join(flowsDir, `${name}.test.ts`), { force: true });

// La credencial de las sondas: con seguridad, la autorización se decide ANTES de enrutar, así que un camino sin ella es
// 401 y la sonda mediría la seguridad en vez de la API. Es la misma que lleva el humo (SMOKE-4), leída de lo que emitió
// build para no tener una segunda fuente; sin seguridad, ninguna. El mismo arreglo que el harness-check de keel-go.
{
  const smoke = fs.readFileSync(path.join(flowsDir, 'harness-smoke.test.ts'), 'utf8');
  const credential = /\{ \.\.\.(.+), 'X-Correlation-Id'/.exec(smoke)?.[1] ?? null;
  const exported = /import \{ ([^}]+) \} from '\.\/support\/flow\.js';/.exec(smoke)?.[1].split(',').map((name) => name.trim()) ?? [];
  const used = credential ? exported.filter((name) => new RegExp(`\\b${name}\\b`).test(credential)) : [];
  fs.writeFileSync(
    path.join(flowsDir, 'support', 'probe-auth.ts'),
    `${used.length > 0 ? `import { ${used.join(', ')} } from './flow.js';\n\n` : ''}/** La credencial con la que piden a la API las sondas de harness-check. */
export async function probeAuth(): Promise<Record<string, string>> {
  return ${credential ? `{ ...${credential} }` : '{}'};
}
`
  );
}

// ── La caja negra: una prueba de flujo que importa el servicio no pasa check:architecture ──
probe(
  'probe-import',
  `import { AppModule } from '../../src/app.module.js';
it('FL-PROBE-009-A: importa el servicio', () => expect(AppModule).toBeDefined());
`
);
const architecture = npm(projectDir, ['run', 'check:architecture']);
step(
  'una prueba de flujo que importa src/ rompe check:architecture (flujos-caja-negra)',
  !architecture.ok && architecture.output.includes('flujos-caja-negra'),
  architecture.ok ? 'salió en verde' : ''
);
unprobe('probe-import');
const clean = npm(projectDir, ['run', 'check:architecture']);
step('sin ella, check:architecture vuelve a verde', clean.ok, clean.ok ? '' : clean.output.slice(-800));

// ── El gate del agente de pruebas: compila SOLO las pruebas de flujo ──
probe('probe-types', `import { useFlow } from './support/flow.js';\ndescribe('FL-PROBE-008', () => {\n  useFlow();\n  it('FL-PROBE-008-A: mal tipada', () => {\n    const n: number = 'texto';\n    expect(n).toBeDefined();\n  });\n});\n`);
const flowsRed = bash(projectDir, 'infra/check-flows.sh');
step('check-flows.sh sale en rojo con una prueba de flujo que no compila', flowsRed.status === 1 && /probe-types/.test(flowsRed.output), `código ${flowsRed.status}`);
unprobe('probe-types');
// Un error en src/ (el agente de código a medio trabajo) no es de las pruebas: aviso, no rojo.
// app.module.ts y no main.ts: el arnés lo importa, así que tsc lo compila con las pruebas de flujo.
const mainTs = path.join(projectDir, 'src', 'app.module.ts');
const mainSource = fs.readFileSync(mainTs, 'utf8');
fs.writeFileSync(mainTs, `${mainSource}\nconst roto: number = 'src a medio escribir';\n`);
const flowsSrc = bash(projectDir, 'infra/check-flows.sh');
fs.writeFileSync(mainTs, mainSource);
step(
  'check-flows.sh no se pone rojo por un error en src/, y lo dice',
  flowsSrc.status === 0 && /AVISO/.test(flowsSrc.output),
  `código ${flowsSrc.status}: ${flowsSrc.output.slice(-400)}`
);
const flowsGreen = bash(projectDir, 'infra/check-flows.sh');
step('check-flows.sh en verde sobre el proyecto recién generado', flowsGreen.status === 0, flowsGreen.output.slice(-400));

// ── La infraestructura, con sus propios scripts ──
const up = bash(projectDir, 'infra/up.sh');
if (!step('bash infra/up.sh', up.status === 0, up.status === 0 ? '' : up.output.slice(-1200))) process.exit(1);
try {
  const validate = bash(projectDir, 'infra/validate-infra.sh');
  step('bash infra/validate-infra.sh', validate.status === 0, validate.status === 0 ? '' : validate.output.slice(-1200));
  // El realm de prueba lo siembra init-keycloak.sh tras cada up.sh, como dice el README (up.sh dejó de hacerlo): sin él, el
  // humo del arnés cae en las credenciales. El mismo arreglo que el harness-check de keel-go y keel-dotnet.
  if (fs.existsSync(path.join(projectDir, 'infra', 'init-keycloak.sh'))) {
    const seeded = bash(projectDir, 'infra/init-keycloak.sh');
    step('bash infra/init-keycloak.sh siembra el realm de prueba', seeded.status === 0, seeded.status === 0 ? '' : seeded.output.slice(-1200));
  }

  // Una que pasa, y que además mide el reset contra la base real: vacía los datos y respeta el
  // historial de migraciones (el placeholder {history} del catálogo, sustituido por la plataforma).
  probe(
    'probe-ok',
    `import { DataSource } from 'typeorm';
import { INSTANT_SHAPE, ROUTE_BASE, UUID_SHAPE, db, eventually, fireTimer, resetState, startDatabase, stopDatabase, useFlow } from './support/flow.js';
import { probeAuth } from './support/probe-auth.js';
import { loadConfiguration } from '../../src/infrastructure/config/configuration.js';
import { databaseSettings } from '../../src/infrastructure/persistence/data-source-options.js';
describe('FL-PROBE-001 · sonda en verde', () => {
  const flow = useFlow();
  it('FL-PROBE-001-A: una ruta inexistente responde 404 con ErrorResponse', async () => {
    const response = await flow.get(\`\${ROUTE_BASE}/keel-probe\`, await probeAuth());
    expect(response.status, response.body).toBe(404);
    // Las piezas de aserción del arnés: el número con su texto exacto y la forma de lo generado.
    expect(response.jsonExact().status).toBe('404');
    expect(response.json()).toMatchObject({ status: 404, timestamp: INSTANT_SHAPE, correlationId: UUID_SHAPE });
  });
  it('FL-PROBE-001-B: el reset vacía los datos y respeta el historial de migraciones', async () => {
    await db('CREATE TABLE IF NOT EXISTS keel_probe (id int)');
    await db('INSERT INTO keel_probe VALUES (1)');
    await db('CREATE TABLE IF NOT EXISTS typeorm_migrations (id int)');
    await db('INSERT INTO typeorm_migrations VALUES (1)');
    await resetState();
    expect((await db('SELECT count(*) FROM keel_probe')).trim()).toBe('0');
    expect((await db('SELECT count(*) FROM typeorm_migrations')).trim()).toBe('1');
    await db('DROP TABLE typeorm_migrations');
    await db('DROP TABLE keel_probe');
  });
  // El cronómetro (DSL 2.26, inc. 8): el reset conserva sus RECURRENTES —el reloj de la app, que solo los asegura al
  // arrancar: sin ellos ningún barrido volvería a dispararse en la suite— y borra sus plazos; y fireTimer adelanta un
  // recurrente que el sondeador de la app recoge y rearma (product-catalog tiene cronómetro por sus purgas).
  it('FL-PROBE-001-C: el reset conserva los recurrentes del cronómetro y fireTimer despierta al sondeador de la app', async () => {
    const count = async (where: string): Promise<string> => (await db(\`SELECT count(*) FROM keel_timer WHERE \${where}\`)).trim();
    await eventually(async () => (await count("kind = 'purge:keel_timer'")) === '1', 20_000, 'la app no aseguró su recurrente al arrancar');
    await db(${JSON.stringify(timerProbeInsert)});
    await resetState();
    expect(await count("kind = 'purge:keel_timer'"), 'el reset se llevó el recurrente').toBe('1');
    expect(await count("kind = 'deadline:Probe.pending'"), 'el reset dejó un plazo de una entidad que ya no existe').toBe('0');
    await fireTimer('purge:keel_timer');
    const fired = (await db("SELECT due_at FROM keel_timer WHERE kind = 'purge:keel_timer'")).trim();
    // El sondeador duerme como mucho timer.max-sleep-ms (30 s en local): lo recoge, lo ejecuta y lo rearma.
    await eventually(async () => (await db("SELECT due_at FROM keel_timer WHERE kind = 'purge:keel_timer'")).trim() !== fired, 45_000, 'el sondeador de la app no recogió el recurrente adelantado');
  }, 70_000);
  // La palanca del almacén indisponible (G31, corrida notifications-dotnet 2026-12-03): con la base parada, la sentencia
  // del arnés falla; levantada, vuelve a contestar y el servidor del flujo sigue vivo. Mide la PALANCA, no una ruta: recién
  // generado, todo handler que lee la base es un TODO del agente y responde 500.
  it('FL-PROBE-001-D: stopDatabase para la base y startDatabase la devuelve', async () => {
    expect((await db('SELECT 1')).trim()).toContain('1');
    try {
      await stopDatabase();
      await expect(db('SELECT 1')).rejects.toThrow();
    } finally {
      await startDatabase();
    }
    expect((await db('SELECT 1')).trim()).toContain('1');
    expect((await flow.get('/livez')).status).toBe(200);
  }, 300_000);
  // G67 (corrida job-dispatch-cycles nest-mysql, 2026-12-08): el servidor del flujo corre en ESTE proceso. Una
  // transacción suya (aquí, una del mismo proceso con la configuración del servicio) tiene la fila y suelta el bloqueo
  // en un temporizador; la orden del arnés que escribe esa fila tiene que esperarla SIN congelar el bucle de eventos.
  // Con spawnSync el commit no llega nunca y la orden cae por su propio tope de espera (10 s). Y una orden sin await
  // delante no es una carrera silenciosa: la petición siguiente lanza nombrando la causa.
  it('FL-PROBE-001-E: una orden del arnés no bloquea al proceso del servidor', async () => {
    const settings = databaseSettings(loadConfiguration({ ...process.env, PROFILE: process.env.PROFILE ?? 'local' }));
    const dataSource = await new DataSource(settings.options!).initialize();
    // El commit de la transacción que retiene la fila. La limpieza lo espera ANTES de tocar la tabla: con la orden
    // saboteada (síncrona) el commit aún no ha salido, y un DROP sobre la tabla esperaría su bloqueo para siempre.
    let released: Promise<unknown> = Promise.resolve();
    try {
      await db('CREATE TABLE IF NOT EXISTS keel_lock_probe (id int PRIMARY KEY, n int)');
      await db('DELETE FROM keel_lock_probe');
      await db('INSERT INTO keel_lock_probe VALUES (1, 0)');
      const runner = dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      await runner.query('UPDATE keel_lock_probe SET n = 1 WHERE id = 1');
      released = new Promise((resolve) => setTimeout(resolve, 1_000)).then(() => runner.commitTransaction()).finally(() => runner.release());
      await db(${JSON.stringify(lockWaitPrefix)} + 'UPDATE keel_lock_probe SET n = n + 1 WHERE id = 1');
      await released;
      expect((await db('SELECT n FROM keel_lock_probe WHERE id = 1')).trim()).toMatch(/(^|\\s)2$/);
      const forgotten = db('SELECT 1');
      await expect(flow.get('/livez')).rejects.toThrow(/Falta un await/);
      await forgotten;
    } finally {
      await released.catch(() => undefined);
      await db('DROP TABLE IF EXISTS keel_lock_probe');
      await dataSource.destroy();
    }
  }, 60_000);
  // Un id que el documento no declara: sale AJENO y no puntúa (keel-core/gen/junit-scoring).
  it('FL-PROBE-099-A: un caso fuera del documento', () => expect(true).toBe(true));
});
`
  );
  // Una que falla a propósito: su evidencia tiene que llevar la petición y la respuesta.
  probe(
    'probe-fail',
    `import { ROUTE_BASE, useFlow } from './support/flow.js';
import { probeAuth } from './support/probe-auth.js';
describe('FL-PROBE-002 · sonda en rojo', () => {
  const flow = useFlow();
  it('FL-PROBE-002-A: espera un 200 que no llega', async () => {
    const response = await flow.get(\`\${ROUTE_BASE}/keel-probe-rojo\`, await probeAuth());
    expect(response.status).toBe(200);
  });
});
`
  );
  // Un flujo que no llega a arrancar: bajo production faltan variables obligatorias y la
  // configuración se niega. Vitest da sus casos por OMITIDOS; el arnés deja <flujo>-init.json.
  probe(
    'probe-init',
    `import { useFlow } from './support/flow.js';
describe('FL-PROBE-003 · sonda que no arranca', () => {
  const previous = process.env.PROFILE;
  beforeAll(() => {
    process.env.PROFILE = 'production';
  });
  afterAll(() => {
    process.env.PROFILE = previous;
  });
  useFlow();
  it('FL-PROBE-003-A: no llega a ejecutarse', () => {
    expect(true).toBe(true);
  });
});
`
  );

  // Un documento de escenarios con un flujo que ninguna prueba ejercita: tiene que salir NO_EJERC.
  // Sustituye al del diseño (product-catalog trae el suyo desde el incremento 7d), así que su línea sale
  // del sello: specs.sha256 vigila lo que lista, y el documento sonda no lo escribió build.
  fs.writeFileSync(
    path.join(projectDir, 'specs', 'validation-scenarios.md'),
    ['FL-PROBE-001', 'FL-PROBE-002', 'FL-PROBE-003', 'FL-PROBE-004'].map((id) => `#### ${id} — sonda\n`).join('\n')
  );
  const seal = path.join(projectDir, 'specs.sha256');
  if (fs.existsSync(seal)) {
    const kept = fs.readFileSync(seal, 'utf8').split('\n').filter((line) => !line.endsWith('specs/validation-scenarios.md'));
    fs.writeFileSync(seal, kept.join('\n'));
  }

  const evidence = path.join(projectDir, 'build', 'keel-failures');
  const run1 = bash(projectDir, 'infra/score-scenarios.sh');
  const lines = run1.output;
  const has = (pattern) => pattern.test(lines);
  step('score: un escenario en verde sale OK', has(/OK\s+FL-PROBE-001-A/) && has(/OK\s+FL-PROBE-001-B/), has(/OK\s+FL-PROBE-001-B/) ? '' : lines.slice(-2500));
  step('el reset conserva los recurrentes del cronómetro y fireTimer despierta al sondeador de la app', has(/OK\s+FL-PROBE-001-C/), has(/OK\s+FL-PROBE-001-C/) ? '' : lines.slice(-2500));
  step('la palanca de la base la para y la devuelve (FL-PROBE-001-D)', has(/OK\s+FL-PROBE-001-D/), has(/FL-PROBE-001-D/) ? '' : 'sin fila FL-PROBE-001-D');
  step('una orden del arnés espera la transacción del proceso sin congelarlo, y sin await la petición lanza (FL-PROBE-001-E, G67)', has(/OK\s+FL-PROBE-001-E/), has(/FL-PROBE-001-E/) ? '' : 'sin fila FL-PROBE-001-E');
  step('score: el que falla sale FALLO con la ruta de su evidencia', has(/FALLO\s+FL-PROBE-002-A\s+probe-fail\s+build\/keel-failures\/FL-PROBE-002-A\.json/));
  step('score: el flujo que no arranca deja sus casos OMITIDOS', has(/OMITIDO\s+FL-PROBE-003-A/), has(/OMITIDO/) ? '' : 'sin fila OMITIDO');
  step('score: y lo nombra como arnés roto, con su causa', has(/ARNÉS/) && has(/probe-init\s+\(arranque del flujo\)/) && has(/DB_URL|obligatori/i));
  // El RESULTADO cuenta escenarios DECLARADOS en OK, no pruebas (G117): un FL-PROBE-NNN con todas sus pruebas en verde.
  step('score: un id FL-* que el documento no declara sale AJENO y no puntúa', has(/AJENO\s+FL-PROBE-099-A/) && !has(/^\s+OK\s+FL-PROBE-099-A/m) && new RegExp(`RESULTADO: KO — ${sabotaged ? 0 : 1} OK`).test(lines), lines.match(/RESULTADO:.*/)?.[0] ?? '');
  step('score: un flujo del documento sin prueba sale NO_EJERC', has(/NO_EJERC\s+FL-PROBE-004/) && !has(/NO_EJERC\s+FL-PROBE-00[123]/));
  step('score: con algo que arbitrar sale con 1', run1.status === 1, `código ${run1.status}`);
  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(path.join(evidence, 'FL-PROBE-002-A.json'), 'utf8'));
  } catch {
    report = null;
  }
  step(
    'la evidencia del fallo lleva escenario, aserción, petición y respuesta',
    report?.scenario === 'FL-PROBE-002-A' &&
      report.testClass === 'probe-fail' &&
      /200/.test(report.assertion ?? '') &&
      report.request?.method === 'GET' &&
      report.request?.path?.endsWith('/keel-probe-rojo') &&
      report.response?.status === 404,
    report ? JSON.stringify(report).slice(0, 300) : 'no existe'
  );
  step('el flujo que no arranca deja probe-init-init.json', fs.existsSync(path.join(evidence, 'probe-init-init.json')));

  // Sin escenarios en FALLO, un flujo que no arranca es el arnés, no algo que arbitrar: sale con 2.
  unprobe('probe-fail');
  const run2 = bash(projectDir, 'infra/score-scenarios.sh');
  step('score: un flujo que no arranca y ningún FALLO sale con 2', run2.status === 2, `código ${run2.status}`);

  // Todo en verde: sin el documento de escenarios (ni su sello), la matriz limpia sale con 0.
  unprobe('probe-init');
  fs.rmSync(path.join(projectDir, 'specs.sha256'), { force: true });
  fs.rmSync(path.join(projectDir, 'specs', 'validation-scenarios.md'), { force: true });
  const run3 = bash(projectDir, 'infra/score-scenarios.sh');
  step('score: todo en verde sale con 0', run3.status === 0 && /RESULTADO: OK/.test(run3.output), `código ${run3.status}`);

  // El baseline de migraciones: se exporta desde las entidades, se copia a src/migrations/ y se
  // verifica aplicándolo a un esquema vacío (lo que hace el arranque en develop y production).
  const exported = bash(projectDir, 'infra/export-schema.sh');
  const baselineSql = path.join(projectDir, 'build', 'schema', 'baseline.sql');
  const candidate = path.join(projectDir, 'build', 'schema', '1000000000000-baseline-schema.ts');
  step(
    'export-schema.sh escribe el DDL de las entidades y la migración candidata',
    exported.status === 0 && fs.existsSync(baselineSql) && /CREATE TABLE/i.test(fs.readFileSync(baselineSql, 'utf8')) && fs.existsSync(candidate),
    exported.status === 0 ? '' : exported.output.slice(-1500)
  );
  if (fs.existsSync(candidate)) {
    const migration = path.join(projectDir, 'src', 'migrations', '1000000000000-baseline-schema.ts');
    fs.copyFileSync(candidate, migration);
    const verified = bash(projectDir, 'infra/verify-baseline.sh');
    step('verify-baseline.sh: las migraciones crean exactamente el esquema de las entidades', verified.status === 0 && /baseline: OK/.test(verified.output), verified.status === 0 ? '' : verified.output.slice(-1500));
    // Falsado: un baseline al que le falta una sentencia (la última: un índice o una FK) no pasa.
    const original = fs.readFileSync(migration, 'utf8');
    const upCalls = [...original.matchAll(/^    await queryRunner.query(.*);$/gm)];
    const downStart = original.indexOf('async down(');
    const lastUp = upCalls.filter((m) => m.index < downStart).pop();
    fs.writeFileSync(migration, original.slice(0, lastUp.index) + original.slice(lastUp.index + lastUp[0].length + 1));
    const sabotaged = bash(projectDir, 'infra/verify-baseline.sh');
    step('verify-baseline.sh sale en rojo con un baseline al que le falta una sentencia', sabotaged.status === 1 && /baseline: KO/.test(sabotaged.output), `código ${sabotaged.status}`);
    fs.writeFileSync(migration, original);
    const develop = bash(projectDir, 'infra/verify-baseline.sh');
    step('restaurado, vuelve a verde (y la base queda con el esquema de las migraciones)', develop.status === 0);
  }

  // Un snapshot editado desde el proyecto no se puntúa.
  fs.writeFileSync(path.join(projectDir, 'specs.sha256'), `${'0'.repeat(64)}  specs/service.keel.yaml\n`);
  const run4 = bash(projectDir, 'infra/score-scenarios.sh');
  step('score: un specs/ que no casa con su sello sale con 2 sin ejecutar nada', run4.status === 2 && /DISEÑO/.test(run4.output), `código ${run4.status}`);
} finally {
  const down = bash(projectDir, 'infra/down.sh', ['--volumes']);
  step('bash infra/down.sh --volumes', down.status === 0, down.status === 0 ? '' : down.output.slice(-600));
}

const failed = results.filter((result) => !result.ok).length;
if (keep) {
  const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'keel-nest-harness-kept-'));
  fs.cpSync(projectDir, kept, { recursive: true });
  console.log(`Proyecto conservado en ${kept}`);
}
console.log(failed === 0 ? `\nharness-check: ${results.length}/${results.length} en verde.` : `\nharness-check: ${failed} paso(s) en rojo.`);
process.exit(failed === 0 ? 0 : 1);
