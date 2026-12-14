#!/usr/bin/env node
// Conformidad EN VIVO de los scripts de mongosh que emite `build`.
//
// Tercer hermano de broker-check.js y mail-check.js, y el que tiene el argumento más fuerte
// de los tres. En los otros ejes del generador hay una red debajo: `compile-check` compila el
// arnés con javac. Con un script de mongosh **javac no puede ayudar** — el script viaja dentro
// de un literal Java que compone `javaString()`, y esa función escapa siempre, así que un
// `updateOne` con las comillas mal, un `$set` sobre un campo que en el documento se llama de
// otra forma o un `countDocuments` con un predicado que no casa nada salen como literal Java
// perfectamente válido con el script roto dentro. Comprobado rompiéndolo a propósito: compila.
//
// Y lo que un script así produce no es un error, es algo peor: un escenario que pasa en verde
// sin haber probado nada. Un `inFlightWithoutClock` que devuelve siempre cero, un
// `stallInFlight` que no atasca ninguna fila, una espera al drenaje del outbox que vuelve al
// instante porque cuenta cero.
//
// Los scripts NO se escriben aquí: salen de `@keel-system/keel-core/src/lib/gen/mongo-probes.js`, el mismo módulo del que
// el arnés renderiza su Java. Un runner con scripts propios comprobaría que Mongo responde,
// que no es lo mismo que comprobar que el generador acierta.
//
// **No arranca la aplicación**, a propósito y por la misma razón que sus dos hermanos: el
// `main` recién generado no compila (build deja TODOs para el agente). Lo que sí es 100 % de
// `build` son estos scripts, y es exactamente donde vive el fallo. Los documentos los siembra
// el propio runner.
//
// **Y se ejecutan por la MISMA vía que el arnés**: fichero copiado al contenedor y `mongosh
// <argv sin --eval> /tmp/…`, nunca `--eval`. Ese rodeo existe por un fallo real —las comillas
// no sobreviven al argv en Windows, y mongosh recibe `db.getCollection(x)`—, así que un runner
// que usara `--eval` probaría un camino que nadie recorre.
//
//   node packages/keel-spring/scripts/mongo-check.js [--keep]
//   npm run mongo-check --workspace packages/keel-spring
//
// Salidas: 0 todo OK · 1 hay fallos · 2 la infraestructura no levantó (sin veredicto).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { scaffoldService } from '../src/scaffold/index.js';
import { tmpDir } from '../test/helpers/tmp.js';
import { DATABASES } from '../src/lib/stack-catalog.js';
import {
  OUTBOX,
  CLOCK,
  fill,
  setStateScript,
  ageClockScript,
  holdClockScript,
  missingClockCountScript,
  outboxPendingScript,
  abandonOutboxScript,
  clearAbandonedScript,
  ageDeletionScript,
  ageDeadlineScript,
  expireIdempotencyKeyScript,
  printed
} from '@keel-system/keel-core/gen/mongo-probes';
import { SET_FIELD_TEXT_VALUE, setFieldScript } from '@keel-system/keel-core/gen/set-field';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');

const args = process.argv.slice(2);
const keep = args.includes('--keep');

// El presupuesto agotado del outbox, el mismo valor que emite `abandonOutboxSection`.
const ABANDONED = 1000000;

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

// ─── mongosh, por la misma vía que el arnés ──────────────────────────────────

/**
 * Ejecuta un script copiándolo como FICHERO al contenedor, igual que `mongoEval` en
 * AbstractFlowIT. El argv sale del catálogo (`cliQueryArgv` sin `--eval`), así que si alguien
 * cambia la cadena de conexión o los flags, este runner los sigue.
 *
 * Devuelve DOS funciones, y la distinción es la que le faltaba a este runner:
 *
 *   `raw(script)`    ejecuta tal cual. Para SEMBRAR (scripts de varias sentencias).
 *   `probe(script)`  ejecuta la expresión **por el mismo envoltorio que el arnés**
 *                    (`PRINT_WRAPPER` de mongo-probes.js). Para MEDIR.
 *
 * Sin esa segunda, el runner ponía su propio `print(...)` alrededor de cada consulta y con eso
 * medía el PREDICADO pero nunca el TRANSPORTE — que es la mitad por la que se coló que
 * `mongosh <archivo>` no autoimprime: un `countDocuments` devolvía cadena vacía, el arnés la
 * leía como cero, y este check seguía en verde porque él sí imprimía. Es el mismo error de
 * método que ya está escrito para los brokers: un runner con lo suyo comprueba que Mongo
 * responde, no que el generador acierta.
 */
function makeEval({ runtime, container, argv }) {
  // El temporal cuelga de `tmpDir()` y no de `os.tmpdir()` a pelo: lo que cuelga de ahí lo
  // barre el propio proceso al salir, también cuando el runner muere a mitad de un escenario.
  const local = path.join(tmpDir('keel-mongo-eval-'), 'keel-check.js');
  const raw = (script) => {
    fs.writeFileSync(local, script, 'utf8');
    const copy = run(runtime, ['cp', local, `${container}:/tmp/keel-check.js`]);
    if (copy.status !== 0) throw new Error(`no se pudo copiar el script al contenedor: ${copy.stderr.trim()}`);
    const result = run(runtime, ['exec', '-i', container, ...argv, '/tmp/keel-check.js']);
    if (result.status !== 0) {
      throw new Error(`mongosh falló: ${(result.stderr || result.stdout).trim().split('\n').slice(-3).join(' ')}`);
    }
    return result.stdout.trim();
  };
  return { raw, probe: (script) => raw(printed(script)) };
}

// Sello del veredicto: cuándo se emitió y sobre QUÉ árbol. Sin él, un artefacto rojo de un
// borrador anterior es indistinguible de un veredicto recién emitido — que es exactamente lo que
// pasó con `mongo-check.json` el 2026-09-01: el rojo era de la versión de hace tres minutos.
function verdictStamp() {
  const head = run('git', ['rev-parse', '--short', 'HEAD']);
  const dirty = run('git', ['status', '--porcelain']);
  return {
    generatedAt: new Date().toISOString(),
    head: head.status === 0 ? head.stdout.trim() : null,
    dirty: dirty.status === 0 ? dirty.stdout.trim().length > 0 : null
  };
}

const jsonOf = (text) => JSON.parse(text);

// ─── Preparación de una fixture ──────────────────────────────────────────────

function prepare(fixture, runtimeInfo) {
  const service = loadService(path.join(fixturesDir, fixture));
  if (service.errors.length > 0) throw new Error(`la fixture '${fixture}' no carga: ${service.errors.join(' | ')}`);
  if (service.layers.persistence?.default?.model !== 'document') {
    throw new Error(`la fixture '${fixture}' no es documental: no hay mongosh que comprobar`);
  }

  const workspace = tmpDir('keel-mongo-check-');
  scaffoldService({ manifest: service.manifest, layers: service.layers, workspace, force: true });
  const projectName = fs
    .readdirSync(path.join(workspace, 'services'), { withFileTypes: true })
    .find((entry) => entry.isDirectory()).name;
  const projectDir = path.join(workspace, 'services', projectName);

  const dbName = service.manifest.service.name.replaceAll('-', '_');
  const entry = DATABASES.mongodb;
  const argv = entry
    .cliQueryArgv({ user: entry.user ? entry.user(dbName) : '', pass: entry.password ?? '', db: dbName })
    .filter((part) => part !== '--eval');

  return { projectDir, container: `${service.manifest.service.name}-db`, argv, dbName };
}

async function waitForMongo({ probe }) {
  const deadline = Date.now() + 90000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      // El mismo sondeo que `validate-infra.sh`: rs.status(), no un ping. Una base que
      // responde al ping pero cuyo replica set no ha arrancado falla en la primera
      // transacción, que es el falso positivo que este sondeo existe para evitar.
      if (probe('rs.status().ok') === '1') return true;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  console.error(`  último error del sondeo: ${last}`);
  return false;
}

// ─── Escenarios ──────────────────────────────────────────────────────────────

const results = [];

async function check(id, title, fn) {
  try {
    await fn();
    results.push({ id, title, ok: true, detail: '' });
    console.log(`  OK   ${id} ${title}`);
  } catch (error) {
    results.push({ id, title, ok: false, detail: error.message });
    console.log(`  KO   ${id} ${title} — ${error.message}`);
  }
}

/** El id con el que el arnés compone `UUID("…")`: el mismo formato que produce Java. */
const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_ID = '9c858901-8a57-4791-81fe-4c455b099bc9';

async function rescueScenarios({ raw, probe }) {
  const jobs = { collection: 'jobs', stateField: 'status', state: 'RUNNING', clockField: 'running_since' };
  const seed = () =>
    raw(`
      db.getCollection("jobs").deleteMany({});
      db.getCollection("jobs").insertMany([
        { _id: UUID("${ID}"), reference: "a", status: "QUEUED" },
        { _id: UUID("${OTHER_ID}"), reference: "b", status: "QUEUED" }
      ]);
      print("ok");
    `);
  const readJob = (id) =>
    jsonOf(probe(`JSON.stringify(db.getCollection("jobs").findOne({ _id: UUID("${id}") }))`));

  // El transporte, primero: si esto cae, todo lo demás miente. Un script con comillas dobles
  // que llegara mutilado daría `ReferenceError`, no un resultado incorrecto — pero el arnés
  // solo vería una excepción sin relación con el servicio.
  await check('MONGO-1', 'un script con comillas dobles llega intacto y devuelve lo que debe', () => {
    const out = probe('db.getCollection("una_coleccion_que_no_existe").countDocuments({ x: "y" })');
    if (out !== '0') throw new Error(`salida inesperada: ${JSON.stringify(out)} (¿se comieron las comillas?)`);
  });

  await check('MONGO-2', 'el literal UUID("…") CASA con el documento sembrado', () => {
    if (seed() !== 'ok') throw new Error('la siembra no confirmó');
    const found = readJob(ID);
    if (!found) {
      throw new Error('UUID("…") no encuentra el documento: un updateOne con este id modificaría CERO sin fallar');
    }
  });

  await check('MONGO-3', 'atascar deja el estado Y el reloj que el rescate busca', () => {
    seed();
    probe(fill(setStateScript({ ...jobs, clock: CLOCK.stale }), ID));
    const found = readJob(ID);
    if (found.status !== 'RUNNING') throw new Error(`estado ${JSON.stringify(found.status)}, esperaba RUNNING`);
    // Se lee el campo POR SU NOMBRE: un $set sobre un nombre equivocado no falla, crea otro.
    if (found.running_since === undefined) {
      throw new Error(`no hay running_since; el documento quedó: ${JSON.stringify(found)}`);
    }
    const stamped = new Date(found.running_since.$date ?? found.running_since).getTime();
    if (stamped !== 0) throw new Error(`el reloj rancio vale ${found.running_since}, esperaba la época`);
  });

  await check('MONGO-4', 'y el reloj a AHORA es distinto del rancio', () => {
    seed();
    probe(fill(setStateScript({ ...jobs, clock: CLOCK.now }), ID));
    const found = readJob(ID);
    const stamped = new Date(found.running_since.$date ?? found.running_since).getTime();
    if (stamped === 0) throw new Error('putInFlight estampó la época: sería el mismo helper que stallInFlight');
    if (Math.abs(Date.now() - stamped) > 120000) {
      throw new Error(`el reloj «a ahora» vale ${found.running_since}: no es el instante de la escritura`);
    }
  });

  // La discriminación. Un predicado que devolviera siempre cero pasa el escenario del rescate
  // sin ver el defecto para el que existe — la fila que se quedó en vuelo SIN reloj, que es
  // irrescatable para siempre.
  await check('MONGO-5', 'el conteo de las que quedaron sin reloj discrimina', () => {
    raw(`
      db.getCollection("jobs").deleteMany({});
      db.getCollection("jobs").insertMany([
        { _id: UUID("${ID}"), reference: "sin-reloj", status: "RUNNING", running_since: null },
        { _id: UUID("${OTHER_ID}"), reference: "con-reloj", status: "RUNNING", running_since: new Date() },
        { reference: "en-cola", status: "QUEUED" }
      ]);
      print("ok");
    `);
    const count = probe(missingClockCountScript(jobs));
    if (count !== '1') {
      throw new Error(`cuenta ${JSON.stringify(count)} con 1 sin reloj, 1 con reloj y 1 en cola: el predicado no discrimina`);
    }
  });
}

async function outboxScenarios({ raw, probe }) {
  const pending = outboxPendingScript();
  const DEST = 'asset-vault.events';
  const OTHER_DEST = 'otro.events';
  const seed = () =>
    raw(`
      db.getCollection("${OUTBOX.collection}").deleteMany({});
      db.getCollection("${OUTBOX.collection}").insertMany([
        { ${OUTBOX.eventType}: "AssetPublished", ${OUTBOX.destination}: "${DEST}", ${OUTBOX.publishedAt}: null, ${OUTBOX.attempts}: 0 },
        { ${OUTBOX.eventType}: "AssetPublished", ${OUTBOX.destination}: "${DEST}", ${OUTBOX.publishedAt}: null, ${OUTBOX.attempts}: 3 },
        { ${OUTBOX.eventType}: "AssetPublished", ${OUTBOX.destination}: "${DEST}", ${OUTBOX.publishedAt}: new Date(), ${OUTBOX.attempts}: 1 },
        { ${OUTBOX.eventType}: "OtroEvento", ${OUTBOX.destination}: "${OTHER_DEST}", ${OUTBOX.publishedAt}: null, ${OUTBOX.attempts}: 0 }
      ]);
      print("ok");
    `);
  const pendingOf = (destination) => probe(fill(pending, destination));

  // Si esto contara de más, la espera al drenaje no terminaría nunca; si contara de menos
  // —o cero—, volvería al instante sin esperar a nada, que es lo que ya pasó consultando por
  // el canal lógico en vez de por el destino físico.
  await check('MONGO-6', 'el conteo del outbox cuenta lo pendiente DE ESE destino', () => {
    seed();
    const mine = pendingOf(DEST);
    if (mine !== '2') throw new Error(`cuenta ${JSON.stringify(mine)} con 2 pendientes, 1 publicado y 1 de otro destino`);
    const other = pendingOf(OTHER_DEST);
    if (other !== '1') throw new Error(`el otro destino cuenta ${JSON.stringify(other)}, esperaba 1`);
  });

  await check('MONGO-7', 'abandonar saca del pendiente, y limpiar borra SOLO lo abandonado', () => {
    seed();
    probe(fill(abandonOutboxScript(ABANDONED), 'AssetPublished'));
    // El relay deja de reclamarlas, pero siguen sin publicar: el conteo de pendientes no las
    // ve porque el gauge las cuenta aparte, y ese es justo el desenlace que el escenario del
    // dead-letter afirma.
    const abandoned = probe(
      `db.getCollection("${OUTBOX.collection}").countDocuments({ ${OUTBOX.attempts}: { $gte: ${ABANDONED} } })`
    );
    if (abandoned !== '2') throw new Error(`abandonó ${JSON.stringify(abandoned)} de 2 pendientes de ese tipo`);
    const otherStill = pendingOf(OTHER_DEST);
    if (otherStill !== '1') throw new Error('abandonar se llevó por delante eventos de otro tipo');

    probe(clearAbandonedScript(ABANDONED));
    const left = probe(`db.getCollection("${OUTBOX.collection}").countDocuments({})`);
    // Quedan el publicado y el pendiente del otro destino: limpiar solo retira lo abandonado.
    if (left !== '2') throw new Error(`tras limpiar quedan ${JSON.stringify(left)} documentos, esperaba 2`);
  });

  await check('MONGO-8', 'la purga del catálogo vacía los documentos y PRESERVA los índices', () => {
    seed();
    raw(`db.getCollection("${OUTBOX.collection}").createIndex({ ${OUTBOX.destination}: 1 }, { name: "ix_check" });print("ok")`);
    const reset = DATABASES.mongodb.cliResetCmd;
    const script = reset.slice(reset.indexOf("--eval '") + 8, reset.lastIndexOf("'"));
    raw(`${script};print("ok")`);

    const left = probe(`db.getCollection("${OUTBOX.collection}").countDocuments({})`);
    if (left !== '0') throw new Error(`quedan ${JSON.stringify(left)} documentos tras la purga`);
    const indexes = probe(
      `db.getCollection("${OUTBOX.collection}").getIndexes().map(function (ix) { return ix.name; }).join(",")`
    );
    if (!indexes.includes('ix_check')) {
      throw new Error(`la purga se llevó los índices (quedan: ${indexes}): sería un dropDatabase, no un reset`);
    }
  });
}

/**
 * Envejecer la marca de espera de un barrido de reconciliación.
 *
 * Es la última de las precondiciones que el arnés FABRICA en vez de esperar, y la que llegó
 * tarde: mientras el gate de `reconciliationAgingSection` fue el del eje relacional
 * (`staleTimestamp` + `uuidLiteral`, dos literales SQL que Mongo no declara), un diseño
 * documental con `reconciledBy` se quedaba sin el helper EN SILENCIO y no podía tener el
 * escenario que `crossrefs.js` le exige.
 *
 * Lo que se mide aquí es lo que javac no puede: que el `$set` CASE. Un nombre de campo
 * equivocado no falla —crea otro campo—, y entonces el barrido no ve candidato, el `Then`
 * espera su tick y el escenario pasa en verde sin haber envejecido nada.
 */
async function agingScenarios({ raw, probe }) {
  // Colección y campo del diseño de asset-vault: `scanAsset.awaitingSince = lastScannedAt`
  // sobre el agregado Asset, que se almacena en `assets` con `@Field(name = "last_scanned_at")`.
  const assets = { collection: 'assets', clockField: 'last_scanned_at' };
  const seed = () =>
    raw(`
      db.getCollection("assets").deleteMany({});
      db.getCollection("assets").insertMany([
        { _id: UUID("${ID}"), slug: "envejecido", status: "PUBLISHED", last_scanned_at: new Date() },
        { _id: UUID("${OTHER_ID}"), slug: "intacto", status: "PUBLISHED", last_scanned_at: new Date() }
      ]);
      print("ok");
    `);
  const readAsset = (id) =>
    jsonOf(probe(`JSON.stringify(db.getCollection("assets").findOne({ _id: UUID("${id}") }))`));
  const millis = (value) => new Date(value?.$date ?? value).getTime();

  await check('MONGO-9', 'envejecer la marca de espera CASA con el documento y discrimina', () => {
    if (seed() !== 'ok') throw new Error('la siembra no confirmó');
    probe(fill(ageClockScript(assets), ID));

    const aged = readAsset(ID);
    // Se lee el campo POR SU NOMBRE, igual que en MONGO-3: un $set sobre un nombre que no
    // existe no falla, crea otro campo y deja el original donde estaba.
    if (aged.last_scanned_at === undefined) {
      throw new Error(`no hay last_scanned_at; el documento quedó: ${JSON.stringify(aged)}`);
    }
    if (millis(aged.last_scanned_at) !== 0) {
      throw new Error(`la marca vale ${JSON.stringify(aged.last_scanned_at)}, esperaba la época`);
    }
    // Y que no haya nacido un campo nuevo al lado del que se quería tocar, que es exactamente
    // el modo de fallo silencioso: el barrido seguiría sin candidato y nadie se enteraría.
    const extra = Object.keys(aged).filter((key) => /scanned/i.test(key) && key !== 'last_scanned_at');
    if (extra.length > 0) {
      throw new Error(`el $set creó campos nuevos en vez de tocar el existente: ${extra.join(', ')}`);
    }

    // La discriminación: envejecer UNA fila es lo que hace quirúrgico al escenario. Bajar el
    // umbral por configuración es global y se lleva por delante las filas de los demás.
    const untouched = readAsset(OTHER_ID);
    if (millis(untouched.last_scanned_at) === 0) {
      throw new Error('envejecer una fila envejeció también la vecina: el filtro por _id no discrimina');
    }
  });

  await check('MONGO-11', 'retener la marca de espera (holdFromReconciliation) la deja en el futuro, solo en ese documento', () => {
    if (seed() !== 'ok') throw new Error('la siembra no confirmó');
    probe(fill(holdClockScript(assets), ID));
    const held = readAsset(ID);
    if (held.last_scanned_at === undefined) throw new Error(`no hay last_scanned_at; el documento quedó: ${JSON.stringify(held)}`);
    // En el futuro, y como FECHA: una cadena se compararía como texto y el barrido no la vería nunca como rancia ni como fresca.
    if (!(millis(held.last_scanned_at) > Date.now())) {
      throw new Error(`la marca vale ${JSON.stringify(held.last_scanned_at)}, esperaba una fecha futura`);
    }
    const untouched = readAsset(OTHER_ID);
    if (millis(untouched.last_scanned_at) > Date.now()) {
      throw new Error('retener una fila retuvo también la vecina: el filtro por _id no discrimina');
    }
  });
}

// ageDeletion (DSL 2.28): el script con el que el arnés de los cuatro generadores envejece un borrado lógico. Va sobre una
// colección propia en el mismo Mongo: lo que se mide es el script, que no depende del diseño más que por el nombre de la
// colección. Tiene que retrasar `deletedAt` solo en un documento YA borrado, de forma relativa, e IMPRIMIR cuántos tocó:
// el arnés exige un 1, así que un 0 sobre lo borrado o un 1 sobre lo vivo serían un escenario mal fabricado sin fallar.
async function deletionAgingScenarios({ raw, probe }) {
  // Por el MISMO envoltorio que pone el mongoEval de los arneses (G163): ejecutarlo en crudo dejó pasar un print doble.
  const script = (id, days) => printed(ageDeletionScript({ collection: 'contact_cards' }).replace('{id}', id).replace('{ms}', String(days * 86_400_000)));
  const DAY = 86_400_000;
  const readCard = (id) => jsonOf(probe(`JSON.stringify(db.getCollection("contact_cards").findOne({ _id: UUID("${id}") }))`));
  const millis = (value) => new Date(value?.$date ?? value).getTime();

  await check('MONGO-12', 'ageDeletion retrasa deletedAt solo en lo borrado, relativo, e imprime cuántos tocó', () => {
    const seeded = raw(`
      db.getCollection("contact_cards").deleteMany({});
      db.getCollection("contact_cards").insertMany([
        { _id: UUID("${ID}"), subject: "borrada", deletedAt: new Date() },
        { _id: UUID("${OTHER_ID}"), subject: "viva" }
      ]);
      print("ok");
    `);
    if (seeded !== 'ok') throw new Error('la siembra no confirmó');
    const before = millis(readCard(ID).deletedAt);
    const gone = raw(script(ID, 31));
    const live = raw(script(OTHER_ID, 31));
    if (gone !== '1') throw new Error(`sobre la borrada imprimió ${JSON.stringify(gone)}, esperaba 1`);
    if (live !== '0') throw new Error(`sobre la viva imprimió ${JSON.stringify(live)}, esperaba 0: envejecería lo que no está borrado`);
    const after = millis(readCard(ID).deletedAt);
    if (before - after !== 31 * DAY) throw new Error(`deletedAt se movió ${(before - after) / DAY} días, esperaba 31 hacia atrás`);
    const untouched = readCard(OTHER_ID);
    if (untouched.deletedAt !== undefined && untouched.deletedAt !== null) {
      throw new Error(`la viva ganó un deletedAt: ${JSON.stringify(untouched.deletedAt)}`);
    }
  });
}

// expireIdempotencyKey (G74): el script con el que el arnés de los cuatro generadores caduca una clave de idempotencia. Va
// sobre la colección del registro en el mismo Mongo, con el `_id` subdocumento de build ({ operation_scope,
// idempotency_key }). Tiene que caducar solo los documentos de esa clave, con la ventana antes de la creación, e
// IMPRIMIR cuántos tocó: el arnés exige al menos 1.
async function idempotencyExpiryScenarios({ raw, probe }) {
  // Por el MISMO envoltorio que pone el mongoEval de los arneses (G164).
  const script = (key) => printed(expireIdempotencyKeyScript().replace('{key}', key));
  const alive = (key) => probe(`db.getCollection("idempotency_record").countDocuments({ "_id.idempotency_key": "${key}", expires_at: { $gt: new Date() } })`);

  await check('MONGO-13', 'expireIdempotencyKey caduca solo la clave pedida, con la ventana antes de la creación, e imprime cuántas tocó', () => {
    const seeded = raw(`
      db.getCollection("idempotency_record").deleteMany({});
      db.getCollection("idempotency_record").insertMany([
        { _id: { operation_scope: "createReservation", idempotency_key: "k-used" }, signature: "s", resource_id: "r1", created_at: new Date(), expires_at: new Date(Date.now() + 3600000) },
        { _id: { operation_scope: "createReservation", idempotency_key: "k-other" }, signature: "s", resource_id: "r2", created_at: new Date(), expires_at: new Date(Date.now() + 3600000) }
      ]);
      print("ok");
    `);
    if (seeded !== 'ok') throw new Error('la siembra no confirmó');
    const used = raw(script('k-used'));
    const missing = raw(script('k-missing'));
    if (used !== '1') throw new Error(`sobre k-used imprimió ${JSON.stringify(used)}, esperaba 1`);
    if (missing !== '0') throw new Error(`sobre una clave sin usar imprimió ${JSON.stringify(missing)}, esperaba 0`);
    if (alive('k-used') !== '0') throw new Error('k-used sigue viva: la ventana no quedó en el pasado');
    if (alive('k-other') !== '1') throw new Error('k-other dejó de estar viva: el filtro por clave no discrimina');
  });
}

// ageForDeadline (DSL 2.26): el script con el que el arnés de los cuatro generadores envejece un plazo en documental. Retrasa
// el `since` de la entidad y el vencimiento de su temporizador los mismos milisegundos, y pasa por el MISMO envoltorio que
// el mongoEval del arnés (G164: con dos sentencias separadas por `;` no era mongosh válido dentro de él).
async function deadlineAgingScenarios({ raw, probe }) {
  const KIND = 'deadline:Reservation.expired';
  const script = (id, ms) => printed(ageDeadlineScript({ collection: 'reservations', sinceField: 'held_since', kind: KIND }).replace(/\{id\}/g, id).replace(/\{ms\}/g, String(ms)));
  const millis = (value) => new Date(value?.$date ?? value).getTime();

  await check('MONGO-14', 'ageForDeadline retrasa el since y el temporizador a la vez, por el envoltorio del arnés', () => {
    const seeded = raw(`
      db.getCollection("reservations").deleteMany({});
      db.getCollection("keel_timer").deleteMany({ _id: "${KIND}|${ID}" });
      db.getCollection("reservations").insertOne({ _id: UUID("${ID}"), held_since: new Date("2026-01-02T00:00:00Z") });
      db.getCollection("keel_timer").insertOne({ _id: "${KIND}|${ID}", kind: "${KIND}", due_at: new Date("2026-01-03T00:00:00Z") });
      print("ok");
    `);
    if (seeded !== 'ok') throw new Error('la siembra no confirmó');
    const moved = raw(script(ID, 3_600_000));
    if (moved !== '1') throw new Error(`imprimió ${JSON.stringify(moved)}, esperaba 1 (el temporizador movido)`);
    const since = millis(jsonOf(probe(`JSON.stringify(db.getCollection("reservations").findOne({ _id: UUID("${ID}") }))`)).held_since);
    const due = millis(jsonOf(probe(`JSON.stringify(db.getCollection("keel_timer").findOne({ _id: "${KIND}|${ID}" }))`)).due_at);
    if (since !== Date.parse('2026-01-01T23:00:00Z')) throw new Error(`held_since quedó en ${new Date(since).toISOString()}`);
    if (due !== Date.parse('2026-01-02T23:00:00Z')) throw new Error(`due_at quedó en ${new Date(due).toISOString()}`);
  });
}

// setField (G166): el script con el que el arnés de los cuatro cambia un campo de un documento por detrás del servicio, por
// el MISMO envoltorio que su mongoEval y con el texto en base64 como lo compone. Tiene que escribir el texto tal cual (tildes y
// comillas incluidas) en la ruta del campo, contar 1 aunque el valor no cambie y 0 si el documento no existe.
async function setFieldScenarios({ raw, probe }) {
  const text = 'Títulø "con" comillas \\ y barra';
  const literal = `${SET_FIELD_TEXT_VALUE.prefix}${Buffer.from(text, 'utf8').toString('base64')}${SET_FIELD_TEXT_VALUE.suffix}`;
  const script = (id) => printed(setFieldScript({ collection: 'documents' }, 'title').replace('{id}', id).replace('{value}', literal));

  await check('MONGO-15', 'setField escribe el texto tal cual en la ruta del campo y cuenta el documento', () => {
    const seeded = raw(`
      db.getCollection("documents").deleteMany({});
      db.getCollection("documents").insertOne({ _id: UUID("${ID}"), title: "original" });
      print("ok");
    `);
    if (seeded !== 'ok') throw new Error('la siembra no confirmó');
    if (raw(script(ID)) !== '1') throw new Error('no contó el documento');
    if (raw(script(ID)) !== '1') throw new Error('con el mismo valor no contó el documento: el arnés lo daría por inexistente');
    if (raw(script(OTHER_ID)) !== '0') throw new Error('contó un documento que no existe');
    const stored = jsonOf(probe(`JSON.stringify(db.getCollection("documents").findOne({ _id: UUID("${ID}") }))`)).title;
    if (stored !== text) throw new Error(`guardó ${JSON.stringify(stored)}, esperaba ${JSON.stringify(text)}`);
  });
}

// El conflicto de escritura TRANSITORIO, que el UseCaseMediator del modelo documental reintenta
// (hallazgo 7 de R9). Aquí no hay script del generador que probar: lo que se comprueba es la
// PREMISA de la que depende ese Java, contra un mongod real y no contra la documentación, que no la
// fija. (1) El perdedor de dos transacciones sobre el mismo documento recibe el código 112 con la
// etiqueta TransientTransactionError, que es lo que busca `isTransientWriteConflict`. (2) Reintentar
// su transacción después de que la otra confirme la hace pasar sobre lo confirmado: el reintento
// convierte el conflicto en el desenlace que tendría en un motor que serializa.
// El Java del reintento no lo ejecuta nadie desde aquí: el main recién generado no compila
// (build deja TODOs). Lo compila compile-check, y ejecutarlo es de una corrida sobre Mongo.
async function writeConflictScenarios({ probe }) {
  await check('MONGO-10', 'el perdedor de dos transacciones recibe 112 + TransientTransactionError, y reintentar pasa', () => {
    const out = jsonOf(
      probe(`(() => {
        const coll = db.getCollection("jobs");
        coll.deleteMany({});
        coll.insertOne({ _id: UUID("${ID}"), reference: "a", status: "QUEUED" });
        const first = db.getMongo().startSession();
        const second = db.getMongo().startSession();
        const inFirst = first.getDatabase(db.getName()).getCollection("jobs");
        const inSecond = second.getDatabase(db.getName()).getCollection("jobs");
        first.startTransaction();
        inFirst.updateOne({ _id: UUID("${ID}") }, { $set: { status: "FIRST" } });
        second.startTransaction();
        let loser = { conflict: false };
        try {
          inSecond.updateOne({ _id: UUID("${ID}") }, { $set: { status: "SECOND" } });
        } catch (error) {
          loser = { conflict: true, code: error.code, transient: typeof error.hasErrorLabel === "function" && error.hasErrorLabel("TransientTransactionError") };
        }
        try { second.abortTransaction(); } catch (ignored) {}
        first.commitTransaction();
        const afterConflict = coll.findOne({ _id: UUID("${ID}") }).status;
        second.startTransaction();
        inSecond.updateOne({ _id: UUID("${ID}"), status: "FIRST" }, { $set: { status: "SECOND" } });
        second.commitTransaction();
        return JSON.stringify({ ...loser, afterConflict, afterRetry: coll.findOne({ _id: UUID("${ID}") }).status });
      })()`)
    );
    if (!out.conflict) throw new Error('la segunda transacción escribió sin conflicto: no hay nada que reintentar');
    if (out.code !== 112) throw new Error(`el conflicto llegó con el código ${out.code}, no con 112 (WriteConflict)`);
    if (!out.transient) throw new Error('el conflicto no lleva la etiqueta TransientTransactionError que busca el reintento');
    if (out.afterConflict !== 'FIRST') throw new Error(`tras el conflicto se leyó ${out.afterConflict}, no lo que confirmó la primera`);
    if (out.afterRetry !== 'SECOND') throw new Error(`el reintento no pasó sobre lo confirmado: ${out.afterRetry}`);
  });
}

// ─── Entrada ─────────────────────────────────────────────────────────────────

const runtimeInfo = resolveRuntime();
if (!runtimeInfo) {
  console.error('No hay docker ni podman utilizable en el PATH. Este check los necesita; el resto de la suite no.');
  process.exit(2);
}

const PLAN = [
  {
    fixture: 'job-dispatch-mongo',
    scenarios: async (evaluate) => {
      await rescueScenarios(evaluate);
      await writeConflictScenarios(evaluate);
    }
  },
  {
    fixture: 'asset-vault',
    // Dos tandas sobre el mismo Mongo: levantar el contenedor es lo caro, y las dos miran
    // scripts que el arnés de esta misma fixture emite.
    scenarios: async (evaluate) => {
      await outboxScenarios(evaluate);
      await agingScenarios(evaluate);
      await deletionAgingScenarios(evaluate);
      await deadlineAgingScenarios(evaluate);
      await setFieldScenarios(evaluate);
      await idempotencyExpiryScenarios(evaluate);
    }
  }
];

let fatal = null;

for (const { fixture, scenarios } of PLAN) {
  let prepared = null;
  let frontend = null;
  try {
    prepared = prepare(fixture, runtimeInfo);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }

  console.log(`\n${fixture}`);
  process.stdout.write('  levantando Mongo… ');
  const up = composeUp(runtimeInfo.frontends, prepared.projectDir);
  if (!up.frontend) {
    console.error(`no levanta:\n${up.log}`);
    process.exit(2);
  }
  frontend = up.frontend;
  console.log(`OK (${up.frontend.command})`);

  const evaluate = makeEval({
    runtime: runtimeInfo.runtime,
    container: prepared.container,
    argv: prepared.argv
  });

  try {
    if (!(await waitForMongo(evaluate))) {
      fatal = `${fixture}: Mongo no llegó a servir en 90 s`;
      console.error(`  ${fatal}`);
    } else {
      await scenarios(evaluate);
    }
  } finally {
    if (!keep) composeDown(frontend, prepared.projectDir);
    else console.log(`  (--keep) proyecto en ${prepared.projectDir}`);
  }
  if (fatal) break;
}

console.log('\nMatriz de escenarios');
for (const result of results) console.log(`  ${result.id}  ${result.ok ? 'OK' : 'KO'}  ${result.title}`);

fs.writeFileSync(
  path.join(process.cwd(), 'mongo-check.json'),
  JSON.stringify({ ...verdictStamp(), results, fatal }, null, 2),
  'utf8'
);

if (fatal) process.exit(2);
process.exit(results.some((result) => !result.ok) ? 1 : 0);
