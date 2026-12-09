#!/usr/bin/env node
// Ejercita el RECLAMO generado contra un motor de verdad.
//
// Es el hermano que faltaba de `broker-check`, `mail-check` y `mongo-check`, y le hacía falta
// al mecanismo con menos red de todo el generador. El reclamo vive entero en `main`, y su
// núcleo son dos cadenas: el JPQL de un `@Query` y el predicado que lo acompaña. Ninguna de las
// redes existentes las mira —los tests comparan cadenas, `java-syntax` solo tokeniza— y
// `compile-check`, que desde hoy sí compila `main`, tampoco puede: javac da por bueno cualquier
// JPQL sintácticamente válido. Un predicado que no casa con nada compila, arranca y **reclama
// cero filas sin fallar**, que es el gemelo silencioso del `updateOne` que modifica cero
// documentos y por el que existe `mongo-check`.
//
// Y hay una propiedad que ni siquiera es del JPQL sino del motor: `NULL < :staleBefore` no es
// falso, es UNKNOWN. Una fila en vuelo con el reloj a NULL no entra en ningún lote nunca más —
// el javadoc que emite `claim.js` lo anuncia, y hasta ahora nadie lo había comprobado.
//
// **Qué se ejecuta, y por qué es fiel.** No se traduce nada: el runner escribe un JUnit dentro
// del proyecto generado que llama a los métodos que `build` emitió —el adaptador con su
// `REQUIRES_NEW`, la interfaz Spring Data con su `@Query`— y los ejercita contra el motor que
// levanta `infra/`. Los nombres (entidad, métodos, estados, reloj, claves de `parameters/`)
// salen del MODELO, no escritos a mano: un runner con sus propios nombres comprobaría que
// Postgres responde, no que el generador acierta.
//
// Hibernate valida además todos los `@Query` al arrancar, así que un campo inexistente o un
// error de sintaxis tumba el arranque antes de llegar a ninguna aserción. Eso es gratis y viene
// incluido.
//
// **Dos ejes.** Por MOTOR (`--database=`), porque el literal con el que se nombra una fila y el
// instante rancio con el que se fabrica una precondición cambian con el dialecto —y un literal
// que no casa no falla: se lleva cero filas por delante—. Y por MODELO DE PERSISTENCIA, que lo
// decide el DISEÑO: con una fixture documental lo que se ejercita es la otra rama entera
// (`findAndModify` con su `Criteria`), que no comparte una línea con la relacional y que hasta
// ahora no ejecutaba nadie — `mongo-check` mira los scripts del ARNÉS, no el reclamo.
//
//   node packages/keel-spring/scripts/claim-check.js [fixture] [--database=<motor>] [--keep] [--sabotage=<id>]
//   npm run claim-check --workspace packages/keel-spring
//
// El DRENAJE del cronómetro (DSL 2.26, inc. 8) entra aquí porque su sujeto es el reclamo: DR-1 a DR-3 ejecutan el
// `<Operación>ScheduleTimer` emitido con un scheduler que llama al reclamo real. Dos sabotajes lo falsan, y con
// `--sabotage` el verde es que caigan EXACTAMENTE sus casos: `drain-no-signal` quita el aviso del lote lleno del
// adaptador (DR-1) y `drain-no-budget` quita el tope de tiempo del tick (DR-3).
//
// Y el reclamo del BARRIDO DE PAGOS (G11 de la corrida payment de prueba-gelsa), que build genera fuera de
// `operation.claim`: con `payment-checkout` (`--database=postgresql|mysql`) se ejercitan sus seis casos, y dos sabotajes
// lo falsan: `payment-sweep-no-lease` (la escritura del reclamo no renueva el reloj) y `payment-sweep-cutoff` (la cota al revés).
// Su rama DOCUMENTAL (un findAndModify por candidato) se ejercita con `payment-checkout-mongo`, el diseño derivado de
// keel-core/test/helpers/payment-designs.js, con los mismos casos y los mismos dos sabotajes.
//
// GV-1 (corrida notifications-spring, 2026-12-02): el reclamo de cola y la guarda suben la versión al cambiar el estado, y una
// copia leída antes no los pisa. `--sabotage=claim-no-version` quita esa subida (relacional).
//
// Necesita podman o docker, y JDK (Gradle compila el proyecto entero, `main` incluido).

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
import { claimScenarios, claimTestClass, drainSubject, claimVersionSabotageCases, CLASS_NAME, DRAIN_SABOTAGE_CASES, PAYMENT_SWEEP_SABOTAGE_CASES, PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES, PACKAGE_LEAF } from '../src/lib/claim-probes.js';

import { SAVE_CLASS_NAME, SAVE_SABOTAGES, SAVE_SABOTAGE_CASES, saveContractSubject, saveContractTestClass } from '../src/lib/save-contract-probes.js';
import { conexionPerezosa } from '../src/lib/claim-probes.js';

const SABOTAGE_CASES = { ...DRAIN_SABOTAGE_CASES, ...PAYMENT_SWEEP_SABOTAGE_CASES, ...SAVE_SABOTAGE_CASES, 'claim-no-version': [] };
import { databaseHealthProbe } from '../src/lib/stack-catalog.js';
import { PAYMENT_DOCUMENT_DESIGNS } from '../../keel-core/test/helpers/payment-designs.js';

// La URI del Mongo del perfil `local`, leída del db.yaml GENERADO. En Boot 4 la conexión del cliente
// es `spring.mongodb.uri` (antes `spring.data.mongodb.uri`). Si no aparece, el runner se para aquí:
// pasarla `undefined` al contexto daba un rojo en todos los casos que no hablaba de su causa.
function mongoUriOf(db) {
  const uri = db?.spring?.mongodb?.uri;
  if (!uri) throw new Error('el db.yaml generado no trae spring.mongodb.uri: ¿cambió la clave de la conexión?');
  return uri;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const fixture = args.find((arg) => !arg.startsWith('--')) ?? 'job-dispatch';
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;
if (sabotage && !SABOTAGE_CASES[sabotage]) {
  console.error(`sabotaje desconocido: ${sabotage} (los hay: ${Object.keys(SABOTAGE_CASES).join(', ')})`);
  process.exit(2);
}

// ─── Procesos y compose (misma resolución que los scripts generados) ─────────

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function resolveRuntime() {
  const preferred = process.env.CONTAINER_RUNTIME;
  for (const runtime of preferred ? [preferred] : ['docker', 'podman']) {
    if (run(runtime, ['--version']).status !== 0) continue;
    const frontends =
      runtime === 'podman'
        ? [
            { command: 'podman', prefix: ['compose'] },
            { command: 'podman-compose', prefix: [] }
          ]
        : [{ command: 'docker', prefix: ['compose'] }];
    return { runtime, frontends };
  }
  return null;
}

function composeUp(frontends, projectDir) {
  const failures = [];
  for (const frontend of frontends) {
    const result = run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'up', '-d', 'db'], {
      cwd: projectDir
    });
    if (result.status === 0) return { frontend, log: result.stdout + result.stderr };
    failures.push(`${frontend.command}: ${(result.stderr || result.stdout).trim().split('\n').slice(-2).join(' ')}`);
  }
  return { frontend: null, log: failures.join('\n') };
}

function composeDown(frontend, projectDir) {
  run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'down', '-v'], { cwd: projectDir });
}

// Sello del veredicto: cuándo se emitió y sobre QUÉ árbol, por lo mismo que en mongo-check —
// un artefacto rojo de un borrador anterior es indistinguible de uno recién emitido.
function verdictStamp() {
  const head = run('git', ['rev-parse', '--short', 'HEAD']);
  const dirty = run('git', ['status', '--porcelain']);
  return {
    generatedAt: new Date().toISOString(),
    head: head.status === 0 ? head.stdout.trim() : null,
    dirty: dirty.status === 0 ? dirty.stdout.trim().length > 0 : null
  };
}

// El CONTRATO DEL SAVE con transacción propia (corrida payment-spring, 2026-11-28) también entra aquí, porque su sujeto
// es el mismo adaptador: con una raíz con bloqueo optimista, clave natural con error declarado y error de concurrencia
// declarado (payment-checkout y su gemelo documental), se escribe además SaveContractCheckTest (src/lib/save-contract-
// probes.js, SC-1 a SC-5). Tres sabotajes sobre PersistenceErrors.java lo falsan: `stale-version` (SC-1, SC-2),
// `raw-own-tx` (SC-1, SC-3) y `translate-foreign-tx` (SC-5); en documental solo `raw-own-tx`.
//
// ─── Preparación ─────────────────────────────────────────────────────────────

function prepare() {
  // Un diseño derivado (los pagos sobre MongoDB) se carga de su fixture y se muta en memoria.
  const derived = PAYMENT_DOCUMENT_DESIGNS.find((candidate) => candidate.name === fixture);
  const service = loadService(path.join(fixturesDir, derived?.from ?? fixture));
  if (service.errors.length > 0) throw new Error(`la fixture '${fixture}' no carga: ${service.errors.join(' | ')}`);
  if (derived) derived.mutate(service.layers, service.manifest);

  // El modelo de persistencia lo declara el DISEÑO, así que el motor sale de él y no del
  // argumento: pedir `--database=postgresql` sobre una fixture documental no significa nada.
  const document = (service.layers.persistence?.default?.model ?? 'relational') === 'document';
  const engine = document ? 'mongodb' : database;

  // Con capa payments el modelo necesita una pasarela; el reclamo del barrido de pagos no depende de cuál.
  const stack = { database: engine, ...(service.layers.payments ? { paymentGateway: 'stripe' } : {}) };
  const model = buildModel({ manifest: service.manifest, layers: service.layers, stack });
  // El stack se cuelga del modelo como en planService: el cronómetro (y con él el drenaje) depende del motor.
  model.stack = stack;
  const scenarios = claimScenarios(model);
  // La guarda cuenta como sujeto por sí sola: un diseño puede no tener barridos y tener un
  // efecto externo irreversible que reclamar, y ahí también hay algo que ejercitar.
  if (scenarios.claims.length === 0 && !scenarios.guard && !scenarios.paymentSweep) {
    throw new Error(`la fixture '${fixture}' no genera ningún reclamo: no hay nada que ejercitar`);
  }

  // Sin `--keep` el temporal cuelga de `tmpDir()` y lo barre el propio proceso al salir, también
  // si el runner muere a mitad. Con `--keep` la promesa es que el proyecto SIGA ahí para mirarlo,
  // así que ahí no puede colgar de un directorio autolimpiable — una bandera que borra lo que
  // dice conservar es peor que no tenerla.
  const workspace = keep ? fs.mkdtempSync(path.join(os.tmpdir(), 'keel-claim-keep-')) : tmpDir('keel-claim-check-');
  scaffoldService({ manifest: service.manifest, layers: service.layers, workspace, force: true, stack });
  const projectName = fs
    .readdirSync(path.join(workspace, 'services'), { withFileTypes: true })
    .find((entry) => entry.isDirectory()).name;
  const projectDir = path.join(workspace, 'services', projectName);

  // La conexión sale del fichero de parámetros que build EMITIÓ, no de constantes de aquí:
  // es la misma que usa el proyecto contra su propia infraestructura, y si build la cambia
  // este runner la sigue.
  const db = YAML.parse(fs.readFileSync(path.join(projectDir, 'src/main/resources/parameters/local/db.yaml'), 'utf8'));
  const datasource = document ? { uri: mongoUriOf(db) } : (db?.spring?.datasource ?? {});

  // El paquete de cada clase se LEE del proyecto generado en vez de suponerse: si el scaffold
  // reorganiza el layout, este runner lo sigue en vez de escribir un import que no existe.
  const drain = drainSubject(model, scenarios);
  if (sabotage && DRAIN_SABOTAGE_CASES[sabotage] && !drain) throw new Error(`sabotaje ${sabotage}: '${fixture}' no tiene un barrido de cola sobre el cronómetro`);
  if (sabotage && PAYMENT_SWEEP_SABOTAGE_CASES[sabotage] && !scenarios.paymentSweep) throw new Error(`sabotaje ${sabotage}: '${fixture}' no tiene barrido de pagos`);
  // El contrato del save cuando abre su transacción (src/lib/save-contract-probes.js): con una raíz que lo tenga.
  const saveSubject = saveContractSubject(model);
  // GV-1: qué casos tumba `claim-no-version` depende de qué reclamos genere el diseño.
  if (sabotage === 'claim-no-version') {
    SABOTAGE_CASES[sabotage] = claimVersionSabotageCases(scenarios);
    if (document) throw new Error(`sabotaje ${sabotage}: en documental la versión la sube MongoTemplate.findAndModify, no lo emitido`);
    if (SABOTAGE_CASES[sabotage].length === 0) throw new Error(`sabotaje ${sabotage}: '${fixture}' no tiene un reclamo que suba la versión`);
  }
  if (sabotage && SAVE_SABOTAGES[sabotage]) {
    if (!saveSubject) throw new Error(`sabotaje ${sabotage}: '${fixture}' no tiene una raíz con el contrato del save`);
    // En documental la versión la comprueba Spring Data (el documento sale del dominio) y SC-5 no se ejecuta.
    if (document && !['raw-own-tx', 'undeclared-conflict'].includes(sabotage)) throw new Error(`sabotaje ${sabotage}: no aplica a la rama documental`);
    if (sabotage === 'undeclared-conflict' && saveSubject.declaredConcurrency) throw new Error(`sabotaje ${sabotage}: '${fixture}' declara su error de concurrencia (usa job-dispatch-cycles)`);
  }
  if (sabotage) applySabotage(projectDir, sabotage, scenarios, drain, document);
  const packages = resolvePackages(projectDir, {
    ...(drain ? { scheduling: `${drain.scheduler}.java`, timer: `${drain.timer}.java` } : {}),
    enums: `${scenarios.enumType}.java`,
    port: `${scenarios.entity.name}Repository.java`,
    // El espejo y su repositorio cambian de nombre con el modelo: son dos ramas del
    // scaffolding que no comparten una línea.
    entities: document ? `${scenarios.entity.name}Document.java` : `${scenarios.entity.name}Jpa.java`,
    repositories: document
      ? `${scenarios.entity.name}RepositoryImpl.java`
      : `${scenarios.entity.name}JpaRepository.java`
  });

  const testFile = path.join(
    projectDir,
    'src/test/java',
    ...model.service.basePackage.split('.'),
    PACKAGE_LEAF,
    `${CLASS_NAME}.java`
  );
  fs.mkdirSync(path.dirname(testFile), { recursive: true });
  fs.writeFileSync(testFile, claimTestClass(model, scenarios, { datasource, packages, database: engine }), 'utf8');
  if (saveSubject) {
    const resolve = (name) => resolvePackages(projectDir, { found: `${name}.java` }).found;
    const saveDatasource = document
      ? datasource
      : {
          properties: [
            `"spring.datasource.url=${datasource.url}"`,
            `"spring.datasource.username=${datasource.username}"`,
            `"spring.datasource.password=${datasource.password ?? ''}"`,
            ...conexionPerezosa(datasource),
            '"spring.jpa.hibernate.ddl-auto=create-drop"',
            '"spring.flyway.enabled=false"'
          ]
        };
    const pkg = `${model.service.basePackage}.${PACKAGE_LEAF}`;
    fs.writeFileSync(
      path.join(path.dirname(testFile), `${SAVE_CLASS_NAME}.java`),
      saveContractTestClass(model, saveSubject, { pkg, resolve, document, datasource: saveDatasource }),
      'utf8'
    );
  }

  // El sondeo se resuelve AQUÍ y no en el bucle de espera: si el motor elegido no declara
  // ninguno, la pasada tiene que morir diciendo eso —y no agotando un plazo contra un motor
  // sano, que es un rojo indistinguible de «la base no arranca».
  const probe = databaseHealthProbe(engine, model.service.name.replaceAll('-', '_'));
  if (!probe) {
    throw new Error(`el motor '${engine}' no declara sondeo en el catálogo: no hay a qué esperar`);
  }

  return { projectDir, model, scenarios, probe, engine, saveSubject, container: `${service.manifest.service.name}-db` };
}

/** Los sabotajes del drenaje, sobre el árbol generado. Cada uno conserva la forma (compila) y rompe una mitad. */
function applySabotage(projectDir, id, scenarios, drain, document) {
  const stamp = scenarios.paymentSweep?.stampField;
  // En documental el reclamo es un findAndModify del adaptador: el mismo sabotaje con su forma.
  const documentPatches = {
    'payment-sweep-no-lease': {
      file: `${scenarios.entity.name}RepositoryImpl.java`,
      find: `new Update().set("${stamp}", leasedAt)`,
      // Deja el reloj rancio: la fila sigue siendo candidata en la pasada siguiente.
      replace: `new Update().set("${stamp}", staleBefore.minusSeconds(1))`
    },
    'payment-sweep-cutoff': {
      file: `${scenarios.entity.name}RepositoryImpl.java`,
      find: `.and("${stamp}").lt(staleBefore)`,
      replace: `.and("${stamp}").gt(staleBefore)`
    }
  };
  const patches = {
    // El adaptador deja de avisar del lote lleno: el tick hace una pasada y deja candidatos.
    'drain-no-signal': {
      file: `${scenarios.entity.name}RepositoryImpl.java`,
      find: /^\s*SweepPass\.claimed\(.*\);\n/m,
      replace: ''
    },
    // El tick ignora su presupuesto: drena mientras el lote salga lleno, aunque se solape con su arriendo.
    'drain-no-budget': {
      file: `${drain?.timer}.java`,
      find: ' || Duration.between(start, Instant.now()).toMillis() >= budget',
      replace: ''
    },
    // El reclamo cambia el estado sin subir la versión: una copia leída antes lo pisa.
    'claim-no-version': {
      file: `${scenarios.entity.name}JpaRepository.java`,
      find: /, e\.lockVersion = e\.lockVersion \+ 1/g,
      replace: ''
    },
    'payment-sweep-no-lease': {
      file: `${scenarios.entity.name}JpaRepository.java`,
      find: `set e.${scenarios.paymentSweep?.stampField} = :leasedAt where`,
      // Deja el reloj como estaba (no al corte: PostgreSQL redondea a microsegundos y el reloj podía quedar por encima).
      replace: `set e.${scenarios.paymentSweep?.stampField} = e.${scenarios.paymentSweep?.stampField} where e.${scenarios.paymentSweep?.stampField} <> :leasedAt and`
    },
    'payment-sweep-cutoff': {
      file: `${scenarios.entity.name}JpaRepository.java`,
      find: new RegExp(`e\.${scenarios.paymentSweep?.stampField} < :staleBefore`, 'g'),
      replace: `e.${scenarios.paymentSweep?.stampField} > :staleBefore`
    }
  };
  if (SAVE_SABOTAGES[id]) {
    const [find, replace] = SAVE_SABOTAGES[id];
    patches[id] = { file: 'PersistenceErrors.java', find, replace };
  }
  const patch = (document && documentPatches[id]) || patches[id];
  const file = findFile(projectDir, patch.file);
  const source = fs.readFileSync(file, 'utf8');
  const next = source.replace(patch.find, patch.replace);
  if (next === source) throw new Error(`sabotaje ${id}: ${patch.file} ya no tiene la forma que el sabotaje rompe`);
  fs.writeFileSync(file, next, 'utf8');
}

function findFile(projectDir, basename) {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  const file = walk(path.join(projectDir, 'src/main/java')).find((candidate) => path.basename(candidate) === basename);
  if (!file) throw new Error(`claim-check: no encuentro ${basename} en el proyecto generado`);
  return file;
}

/** Busca cada clase en el árbol generado y devuelve su paquete, leído de su propia cabecera. */
function resolvePackages(projectDir, wanted) {
  const root = path.join(projectDir, 'src/main/java');
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  const files = walk(root);
  const packages = {};
  for (const [key, basename] of Object.entries(wanted)) {
    const file = files.find((candidate) => path.basename(candidate) === basename);
    if (!file) throw new Error(`claim-check: no encuentro ${basename} en el proyecto generado`);
    const declared = /^package\s+([\w.]+);/m.exec(fs.readFileSync(file, 'utf8'));
    if (!declared) throw new Error(`claim-check: ${basename} no declara paquete`);
    packages[key] = declared[1];
  }
  return packages;
}

/**
 * El motor tarda en aceptar conexiones; se sondea con el comando que declara el CATÁLOGO.
 *
 * Aquí había el sondeo de PostgreSQL escrito a mano, y eso ataba el runner entero a ese motor:
 * con cualquier otro, el sondeo no daba 0 nunca y la pasada moría a los 90 s en «el motor no
 * aceptó conexiones a tiempo» sin haber ejecutado ni una aserción. Ese rojo no distingue «el
 * motor no arrancó» de «este runner no sabe preguntárselo», que es la peor forma de fallar.
 *
 * El comando y el plazo salen los dos de `databaseHealthProbe` —la misma tabla que usa el
 * compose de `deploy/`—: escribirlos aquí mediría que el motor responde, no que el generador
 * acierta, que es justo la regla que ya motivó `broker-probes.js` y `mongo-probes.js`.
 */
function waitForDatabase(runtime, container, probe) {
  const deadline = Date.now() + probe.budgetSeconds * 1000;
  let last = '';
  while (Date.now() < deadline) {
    const result = run(runtime, ['exec', container, ...probe.argv]);
    if (result.status === 0) return true;
    last = (result.stderr || result.stdout).trim().split('\n').at(-1) ?? '';
    // Espera SÍNCRONA sin lanzar un proceso: el runner es secuencial de arriba abajo.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, probe.intervalSeconds * 1000);
  }
  if (last) console.error(`  último error del sondeo: ${last}`);
  return false;
}

// ─── Resultados ──────────────────────────────────────────────────────────────

/** Lee el XML de JUnit y devuelve [{ name, ok, detail }]. */
function readResults(projectDir, className) {
  const dir = path.join(projectDir, 'build/test-results/test');
  if (!fs.existsSync(dir)) return [];
  const file = fs.readdirSync(dir).find((name) => name.includes(className) && name.endsWith('.xml'));
  if (!file) return [];
  const xml = fs.readFileSync(path.join(dir, file), 'utf8');
  const cases = [];
  // Un `<testcase .../>` cerrado en sí mismo pasó; uno con hijos trae el <failure>.
  const re = /<testcase[^>]*\bname="([^"]+)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const body = match[3] ?? '';
    const failure = /<(failure|error)[^>]*message="([^"]*)"/.exec(body);
    cases.push({
      name: match[1].replace(/\(\)$/, ''),
      ok: !failure,
      detail: failure ? decodeEntities(failure[2]).split('\n')[0].slice(0, 240) : ''
    });
  }
  return cases;
}

const decodeEntities = (text) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#10;', ' ')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');

// ─── Entrada ─────────────────────────────────────────────────────────────────

const runtimeInfo = resolveRuntime();
if (!runtimeInfo) {
  console.error('No hay docker ni podman en el PATH. Este check los necesita; el resto de la suite no.');
  process.exit(2);
}
if (run('java', ['-version']).status !== 0) {
  console.error('No hay JDK en el PATH. Este check compila el proyecto entero con Gradle.');
  process.exit(2);
}

let prepared;
try {
  prepared = prepare();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const { projectDir, model, scenarios, probe, engine, saveSubject, container } = prepared;
const testClasses = [CLASS_NAME, ...(saveSubject ? [SAVE_CLASS_NAME] : [])];

console.log(`claim-check · ${fixture} (${engine}) · ${runtimeInfo.runtime}`);
console.log(
  `  reclamos ejercitados: ${[
    ...scenarios.claims.map((claim) => claim.method),
    ...(scenarios.guard ? [`${scenarios.guard.method} (guarda)`] : []),
    ...(scenarios.paymentSweep ? [`${scenarios.paymentSweep.method} (barrido de pagos)`] : []),
    ...(saveSubject ? [`${saveSubject.entity.name}Repository.save (contrato con transacción propia)`] : [])
  ].join(', ')}`
);

const { frontend, log } = composeUp(runtimeInfo.frontends, projectDir);
if (!frontend) {
  console.error(`No se pudo levantar la infraestructura:\n${log}`);
  process.exit(2);
}

let exitCode = 2;
try {
  if (!waitForDatabase(runtimeInfo.runtime, container, probe)) {
    console.error('El motor no aceptó conexiones a tiempo.');
  } else {
    const gradle = run('sh', [
      'gradlew',
      'test',
      ...testClasses.flatMap((className) => ['--tests', `*${className}`]),
      '--console=plain',
      '--no-daemon'
    ], { cwd: projectDir });

    const cases = testClasses.flatMap((className) => readResults(projectDir, className));
    if (cases.length === 0) {
      // Sin XML no hay veredicto: o no compiló, o el contexto de Spring no arrancó —y eso
      // último ya es un hallazgo, porque Hibernate valida los @Query al arrancar.
      console.error('La suite no llegó a ejecutarse. Salida de Gradle:');
      console.error((gradle.stdout + gradle.stderr).split('\n').slice(-40).join('\n'));
    } else {
      console.log('');
      for (const item of cases) {
        console.log(`  ${item.ok ? 'OK  ' : 'KO  '} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
      }
      const failed = cases.filter((item) => !item.ok).length;
      console.log(`\n  ${cases.length - failed}/${cases.length} en verde`);
      exitCode = failed > 0 ? 1 : 0;
      if (sabotage) {
        // Con sabotaje, el verde es que caigan EXACTAMENTE sus casos: ni uno de más, ni uno de menos.
        const sabotageCases = engine === 'mongodb' ? { ...SABOTAGE_CASES, ...PAYMENT_SWEEP_DOCUMENT_SABOTAGE_CASES } : SABOTAGE_CASES;
        const expected = [...sabotageCases[sabotage]].sort();
        const red = cases.filter((item) => !item.ok).map((item) => item.name).sort();
        const exact = JSON.stringify(expected) === JSON.stringify(red);
        console.log(`  sabotaje ${sabotage}: ${exact ? 'cae exactamente en' : 'NO cae exactamente en'} ${expected.join(', ')}${exact ? '' : ` (cayeron: ${red.join(', ') || 'ninguno'})`}`);
        exitCode = exact ? 0 : 1;
      }
      fs.writeFileSync(
        path.join(here, '..', 'claim-check.json'),
        `${JSON.stringify({ ...verdictStamp(), fixture, database: engine, sabotage, cases }, null, 2)}\n`,
        'utf8'
      );
    }
  }
} finally {
  if (keep) {
    console.log(`\n  --keep: el proyecto queda en ${projectDir} y la infraestructura en pie.`);
  } else {
    composeDown(frontend, projectDir);
  }
}

process.exit(exitCode);
