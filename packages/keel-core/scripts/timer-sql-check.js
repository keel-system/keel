#!/usr/bin/env node
// Las SENTENCIAS del cronómetro (keel-core/gen/timer-store.js) contra PostgreSQL y MySQL reales (PLAN-DSL-226-PLAZOS.md,
// incremento 2). La referencia en memoria (gen/timer-poller.js) dice qué tienen que hacer; esto mide que lo hacen: que el
// reclamo SALTE lo bloqueado por otra sesión, que el upsert rearme, que la valla proteja, que el aparcado cuente bien con
// el orden de asignación de MySQL y que todo compare con la hora del MOTOR. Nada de esto lo ve una prueba sin base.
//
// La tabla se crea con el paso de esquema del generador (gen/schema-steps.js): timestamptz y uuid en PostgreSQL,
// datetime(6) y binary(16) en MySQL. Los valores van como literales (la CLI del contenedor no liga parámetros), con `bindNamed` a la vista.
//
// Y la sentencia de `ageDeletion` del arnés de flujos (DSL 2.28, gen/data-lifecycle.js): retrasa la marca de borrado de una
// fila YA borrada y devuelve cuántas envejeció, que el arnés exige que sea 1. Va aquí porque es SQL de keel-core que los
// cuatro arneses ejecutan tal cual, con los mismos dos motores.
//
// Y las del HISTORIAL (DSL 2.29, gen/history-store.js): la página con su orden y sus filtros, la reescritura, el borrado
// por raíz y la cascada de la FK.
//
// Y el guion de la CONTENCIÓN DE VERSIÓN del arnés (G136, gen/version-contention.js): que un escritor que leyó la versión
// antes de la subida se quede sin fila, y que sin nadie esperando el guion falle en el plazo.
//
// Y las de los LOTES ASÍNCRONOS (DSL 2.30, fase B, gen/batch-store.js): el alta con su clave y su ventana (D13), la valla
// del cursor (D9), la página de resultados, el final de una sola vez y la purga de lo terminado (D10).
//
// Uso: node scripts/timer-sql-check.js [--database=postgresql|mysql] [--sabotage=collation-pad|no-skip-locked|no-fence|park-order|lag-all-kinds|age-deletion-live|age-deletion-sign|expire-key-all|expire-key-future|history-order|history-filter|batch-fence|batch-key-expiry|batch-purge-live|batch-finish-twice|batch-takeover-live|batch-discard-finished|trigger-steals-lease|contention-no-wait|contention-no-lock|set-field-row-count|set-field-all-rows|cli-charset|tick-no-lease]
//   (podman o docker; ~1 min). Con sabotaje, verde = el sabotaje cae en exactamente sus casos.

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';
import { DATABASES, TEXT_EQUALITY_CASES, binaryCollationFor, caseSensitiveCollationFor } from '../src/lib/gen/infra-catalog.js';
import { timerStatements, expandList, NIL_ENTITY_ID, TIMER_ENGINES } from '../src/lib/gen/timer-store.js';
import { GENERATOR_TABLES, schemaStepSql } from '../src/lib/gen/schema-steps.js';
import { ageDeletionStatement } from '../src/lib/gen/data-lifecycle.js';
import { expireIdempotencyKeyStatement } from '../src/lib/gen/request-idempotency.js';
import { historyCountSql, historyFieldRows, historyPageSql, historyStatements } from '../src/lib/gen/history-store.js';
import { batchStatements, batchSyncStatements } from '../src/lib/gen/batch-store.js';
import { contentionScript, heldProbe, CONTENTION_SABOTAGES, sabotageContention } from '../src/lib/gen/version-contention.js';
import { setFieldStatement, sqlTextLiteral, SET_FIELD_SABOTAGES } from '../src/lib/gen/set-field.js';

const only = process.argv.find((arg) => arg.startsWith('--database='))?.slice('--database='.length);
const sabotage = process.argv.find((arg) => arg.startsWith('--sabotage='))?.slice('--sabotage='.length) ?? null;
const SABOTAGES = {
  // La collation que rellena con espacios (G124): 'lote-a ' choca con 'lote-a', el filtro exacto los iguala y el orden
  // los empata. Solo en MySQL: PostgreSQL no lleva collation en la columna única.
  'collation-pad': { breaks: ['texto-espacio', 'texto-igualdad', 'texto-orden'], onlyIn: 'mysql', apply: (s) => s, collation: (c) => (c === 'utf8mb4_0900_bin' ? 'utf8mb4_bin' : c) },
  // El reclamo sin SKIP LOCKED: la segunda sesión espera al lock y, al soltarlo, ve la fila ya arrendada (la salta por el
  // arriendo) — pero mientras tanto se bloquea. Lo ve el caso que mide que no espera.
  'no-skip-locked': { breaks: ['skip-locked'], apply: (s) => ({ ...s, claimLock: s.claimLock.replace(' SKIP LOCKED', '') }) },
  // El retraso sin el filtro de kinds (inc. 11): cuenta un kind que ninguna réplica conoce, y la alerta saltaría tras cada
  // despliegue que retire uno.
  'lag-all-kinds': { breaks: ['retraso'], apply: (s) => ({ ...s, lagMs: s.lagMs.replace('kind IN (:kinds) AND ', '') }) },
  // El disparo manual sin respetar el arriendo (G53): adelanta un barrido que ya corre y otra réplica arranca otra pasada.
  'trigger-steals-lease': { breaks: ['disparo manual'], apply: (s) => ({ ...s, trigger: s.trigger.replace(/ AND \(claimed_until IS NULL OR claimed_until < [^)]*\)\)?$/, '') }) },
  'no-fence': { breaks: ['valla'], apply: (s) => ({ ...s, complete: s.complete.replace(' AND claim_token = :token', '') }) },
  // La página del historial sin el desempate del id (DSL 2.29): a igual hora el orden lo decide el motor.
  'history-order': { breaks: ['historial-orden'], apply: (s) => s, history: (h) => ({ ...h, pageTail: h.pageTail.replace(', h.id DESC', ', h.id ASC') }) },
  // La hora de la entrada con microsegundos: el `at` del cable ya no es el guardado.
  'history-micros': { breaks: ['historial-hora'], apply: (s) => s, history: (h) => ({ ...h, insertEntry: h.insertEntry.replace("date_trunc('milliseconds', current_timestamp)", 'current_timestamp').replace('utc_timestamp(3)', 'utc_timestamp(6)') }) },
  // El filtro por campo solo con la ruta entera: `price` ya no casa `price.amount`.
  'history-filter': { breaks: ['historial-filtro'], apply: (s) => s, history: (h) => ({ ...h, filters: { ...h.filters, field: h.filters.field.replace(' OR f.top = :field', '') } }) },
  // ageDeletion sin «solo si está borrada»: en PostgreSQL cuenta como envejecida una fila VIVA (NULL - intervalo sigue NULL,
  // pero RETURNING la devuelve). En MySQL no cae: ROW_COUNT() no cuenta una fila que no cambió.
  'age-deletion-live': { breaks: ['ageDeletion'], onlyIn: 'postgresql', apply: (s) => s, aging: (q) => q.replace(' AND deleted_at IS NOT NULL', '') },
  // ageDeletion con el signo cambiado: la marca se va al futuro y la ventana no vence nunca.
  'age-deletion-sign': { breaks: ['ageDeletion'], apply: (s) => s, aging: (q) => q.replace(' - make_interval', ' + make_interval').replace('DATE_SUB(', 'DATE_ADD(') },
  // expireIdempotencyKey sin el WHERE (lo que escribió a mano un agente, G74): caduca las claves de todos los escenarios.
  'expire-key-all': { breaks: ['expireIdempotencyKey'], apply: (s) => s, expiry: (q) => q.replace(/ WHERE idempotency_key = ':key'/, '') },
  // expireIdempotencyKey con el signo cambiado: la ventana se va después de la creación y la clave sigue viva.
  'expire-key-future': { breaks: ['expireIdempotencyKey'], apply: (s) => s, expiry: (q) => q.replace("created_at - interval '1 second'", "created_at + interval '1 day'").replace('DATE_SUB(created_at', 'DATE_ADD(created_at').replace('INTERVAL 1 SECOND', 'INTERVAL 1 DAY') },
  // El cursor sin la valla (D9): avanza aunque otra réplica ya lo moviera, y el elemento de quien perdió el trabajo se confirma.
  'batch-fence': { breaks: ['lote-valla'], apply: (s) => s, batch: (b) => ({ ...b, advance: b.advance.replace(' AND next_index = :index', '') }) },
  // La repetición sin mirar la ventana de la clave (D13): una clave caducada sigue devolviendo el trabajo viejo.
  'batch-key-expiry': { breaks: ['lote-ventana'], apply: (s) => s, batch: (b) => ({ ...b, byKey: b.byKey.replace(/ AND \(key_expires_at IS NULL OR key_expires_at > (?:current_timestamp|utc_timestamp\(6\))\)/, '') }) },
  // La purga por la hora del alta y no por la del final (D10): se lleva un trabajo viejo que sigue en marcha.
  'batch-purge-live': {
    breaks: ['lote-purga'],
    apply: (s) => s,
    batch: (b) => ({ ...b, purgeResults: b.purgeResults.replace('finished_at <', 'created_at <'), purgeJobs: b.purgeJobs.replace('finished_at <', 'created_at <') })
  },
  // El final sin «solo una vez»: un disparo repetido cambia el desenlace de un trabajo ya terminado.
  'batch-finish-twice': { breaks: ['lote-final'], apply: (s) => s, batch: (b) => ({ ...b, finish: b.finish.replace(' AND finished_at IS NULL', '') }) },
  // La toma de un lote síncrono con clave sin mirar si sigue vivo (D15): la repetición procesa a la vez que el primero.
  'batch-takeover-live': { breaks: ['lote-toma'], apply: (s) => s, batch: (b) => ({ ...b, takeOver: b.takeOver.replace(/ AND updated_at <= .*$/, '') }) },
  // El descarte del todo o nada sin «solo si no terminó»: borra un lote confirmado y su repetición lo vuelve a aplicar.
  'batch-discard-finished': { breaks: ['lote-descarte'], apply: (s) => s, batch: (b) => ({ ...b, discardJob: b.discardJob.replace(' AND finished_at IS NULL', '') }) },
  'park-order': {
    breaks: ['aparcado'],
    // PostgreSQL evalúa todas las asignaciones con los valores de antes: ahí el orden no importa, y no debe caer nada.
    onlyIn: 'mysql',
    // attempts antes que parked_at: en MySQL parked_at ve el attempts ya incrementado y aparca un intento antes.
    apply: (s) => ({ ...s, fail: s.fail.replace(/SET (parked_at = CASE[^,]*END), (attempts = attempts \+ 1)/, 'SET $2, $1') })
  }
};
for (const [id, { breaks }] of Object.entries(CONTENTION_SABOTAGES)) SABOTAGES[id] = { breaks, apply: (s) => s };
for (const [id, { breaks, onlyIn }] of Object.entries(SET_FIELD_SABOTAGES)) SABOTAGES[id] = { breaks, onlyIn, apply: (s) => s };
// G156: awaitTimerTick sin el arriendo da el disparo por terminado mientras el sondeador lo tiene en la mano.
SABOTAGES['tick-no-lease'] = { breaks: ['TT-2'], apply: (s) => s };
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}

const runtime = ['podman', 'docker'].find((name) => spawnSync(name, ['ps'], { encoding: 'utf8' }).status === 0);
if (!runtime) {
  console.error('Hace falta podman o docker en marcha.');
  process.exit(2);
}

// La tabla la crea el PASO DE ESQUEMA del generador (gen/schema-steps.js), con todas las tablas del generador y dos
// veces: es el mismo SQL que llega a una base desplegada, y tiene que ser idempotente porque en keel-go una base nueva
// aplica la baseline y el paso.
const STEP_SQL = (engine) => schemaStepSql(engine, GENERATOR_TABLES);

/** Un valor como literal del motor: uuid, instante, texto o número. */
function literal(engine, value) {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) {
    const iso = value.toISOString();
    return engine === 'postgresql' ? `'${iso}'::timestamptz` : `'${iso.replace('T', ' ').replace('Z', '')}'`;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) {
    return engine === 'postgresql' ? `'${value}'::uuid` : `UUID_TO_BIN('${value}')`;
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** Sustituye los marcadores nombrados por literales; las listas se expanden primero. */
function render(engine, sql, params) {
  let text = sql;
  for (const [name, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      text = expandList(text, name, value.length);
      value.forEach((item, index) => (text = text.replaceAll(`:${name}${index}`, literal(engine, item))));
    }
  }
  return text.replace(/(?<![:\w]):([a-zA-Z][a-zA-Z0-9]*)/g, (match, name) => {
    if (!(name in params)) throw new Error(`falta el parámetro :${name} en ${sql}`);
    return literal(engine, params[name]);
  });
}

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(engine) {
  const db = DATABASES[engine];
  const port = await freePort();
  const name = `keel-timer-sql-${engine}-${process.pid}`;
  const env = engine === 'postgresql' ? ['-e', 'POSTGRES_PASSWORD=changeme', '-e', 'POSTGRES_DB=timer'] : ['-e', 'MYSQL_ROOT_PASSWORD=changeme', '-e', 'MYSQL_DATABASE=timer'];
  const started = spawnSync(runtime, ['run', '-d', '--rm', '--name', name, '-p', `${port}:${db.port}`, ...env, db.image], { encoding: 'utf8' });
  if (started.status !== 0) throw new Error(`no arrancó ${db.image}: ${started.stderr}`);
  // En MySQL, por TCP: por socket contesta el servidor temporal del init (el arreglo del db-check de keel-go).
  const probe = engine === 'postgresql' ? ['exec', name, 'pg_isready', '-U', 'postgres', '-d', 'timer'] : ['exec', name, 'mysql', '-h', '127.0.0.1', '-uroot', '-pchangeme', '-e', 'SELECT 1', 'timer'];
  const until = Date.now() + 180_000;
  while (Date.now() < until) {
    if (spawnSync(runtime, probe, { encoding: 'utf8' }).status === 0) {
      await sleep(engine === 'postgresql' ? 1500 : 500);
      return name;
    }
    await sleep(1000);
  }
  throw new Error(`${engine} no estuvo listo en 180 s`);
}

function clientArgs(engine, name) {
  return engine === 'postgresql'
    ? ['exec', '-i', name, 'psql', '-U', 'postgres', '-d', 'timer', '-X', '-q', '-A', '-t', '-F', '\t', '-v', 'ON_ERROR_STOP=1']
    : ['exec', '-i', '-e', 'MYSQL_PWD=changeme', name, 'mysql', '-h', '127.0.0.1', '-uroot', '-N', '-B', 'timer'];
}

function sql(engine, name, text) {
  const result = spawnSync(runtime, clientArgs(engine, name), { input: text, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${engine}: ${(result.stderr || result.stdout).trim()} — en: ${text.slice(0, 300)}`);
  return result.stdout.trim().split('\n').filter((line) => line && !line.startsWith('mysql: [Warning]')).map((line) => line.split('\t'));
}

/** Una sesión que corre en paralelo: devuelve la promesa de su salida. */
function sqlAsync(engine, name, text) {
  return new Promise((resolve, reject) => {
    const child = spawn(runtime, clientArgs(engine, name));
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(err || out))));
    child.stdin.end(text);
  });
}

const results = [];
function step(engine, id, ok, detail = '') {
  results.push({ engine, id, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} [${engine}] ${id}${detail ? ` — ${detail}` : ''}`);
}

const uuid = () => crypto.randomUUID();
const KIND = 'deadline:Reservation.pending';

async function check(engine) {
  let name;
  try {
    name = await start(engine);
    step(engine, 'motor en marcha', true);
  } catch (error) {
    step(engine, 'motor en marcha', false, error.message);
    return;
  }
  const S = sabotage ? SABOTAGES[sabotage].apply(timerStatements(engine)) : timerStatements(engine);
  const run = (statement, params = {}) => sql(engine, name, render(engine, statement, params));
  const hex = engine === 'postgresql' ? (column) => column : (column) => `BIN_TO_UUID(${column})`;
  const count = (where = '1=1') => Number(sql(engine, name, `SELECT count(*) FROM keel_timer WHERE ${where};`)[0][0]);
  const reset = () => sql(engine, name, 'DELETE FROM keel_timer;');
  const dbNow = () => new Date(`${run(S.dbNow)[0][0].replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1').replace(/\+00(:00)?$/, '')}Z`);
  const claim = (token, kinds = [KIND], limit = 10) => {
    const ids = run(S.claimLock, { kinds, limit }).map(([id]) => id);
    if (ids.length > 0) {
      // claimLock devuelve el id crudo; en MySQL es binario: se vuelve a leer como texto.
      const textual = engine === 'postgresql' ? ids : run(`SELECT ${hex('id')} FROM keel_timer WHERE kind IN (:kinds) ORDER BY due_at`, { kinds }).map(([id]) => id).slice(0, ids.length);
      run(S.claimMark, { leaseMs: 120000, token, ids: textual });
    }
    return run(S.claimed.replace('SELECT id, kind, entity_id', `SELECT ${hex('id')}, kind, ${hex('entity_id')}`), { token });
  };

  try {
    // La igualdad de un texto (G124): la columna única con la collation del catálogo para ESTE motor, y el orden con la
    // binaria. Los casos son datos de keel-core (TEXT_EQUALITY_CASES).
    {
      const pick = sabotage && SABOTAGES[sabotage].collation ? SABOTAGES[sabotage].collation : (c) => c;
      const unique = pick(caseSensitiveCollationFor(engine));
      const order = pick(binaryCollationFor(engine));
      const collate = (c) => (c ? ` COLLATE ${c}` : '');
      sql(engine, name, `CREATE TABLE text_equality (n INT PRIMARY KEY, code VARCHAR(40)${collate(unique)} NOT NULL, CONSTRAINT uk_text_equality UNIQUE (code));`);
      const accepted = [];
      TEXT_EQUALITY_CASES.rows.forEach((text, n) => {
        try {
          sql(engine, name, `INSERT INTO text_equality (n, code) VALUES (${n}, '${text}');`);
          accepted.push(text);
        } catch {
          // la unicidad la rechazó: se ve en el caso que la afirma
        }
      });
      const has = (text) => accepted.includes(text);
      step(engine, 'texto-mayusculas', has('LOTE-A'), `aceptados: ${JSON.stringify(accepted)}`);
      step(engine, 'texto-acento', has('lote-á'));
      // 'lote-a ' entra primero: si la columna rellena con espacios, el que choca es 'lote-a'.
      step(engine, 'texto-espacio', has('lote-a ') && has('lote-a'), `aceptados: ${JSON.stringify(accepted)}`);
      let duplicate = false;
      try {
        sql(engine, name, "INSERT INTO text_equality (n, code) VALUES (99, 'LOTE-A');");
      } catch {
        duplicate = true;
      }
      step(engine, 'texto-duplicado', duplicate);
      // Qué filas devuelve, con sus espacios: con PAD SPACE, = 'lote-a' encuentra 'lote-a '.
      const equal = (text) => sql(engine, name, `SELECT concat('[', code, ']') FROM text_equality WHERE code = '${text}' ORDER BY n;`).map(([value]) => value).join(',');
      const [plain, spaced] = [equal('lote-a'), equal('lote-a ')];
      step(engine, 'texto-igualdad', plain === '[lote-a]' && spaced === '[lote-a ]', `= 'lote-a' → ${plain || '(nada)'}; = 'lote-a ' → ${spaced || '(nada)'}`);
      const ordered = sql(engine, name, `SELECT concat('[', code, ']') FROM text_equality ORDER BY code${collate(order)}, n;`).map(([value]) => value.slice(1, -1));
      step(engine, 'texto-orden', ordered.join('|') === TEXT_EQUALITY_CASES.order.join('|'), ordered.join(' | '));
      sql(engine, name, 'DROP TABLE text_equality;');
    }
    sql(engine, name, STEP_SQL(engine));
    sql(engine, name, STEP_SQL(engine));
    const tables = sql(engine, name, `SELECT table_name FROM information_schema.tables WHERE table_name IN (${GENERATOR_TABLES.map((table) => `'${table.table}'`).join(', ')}) AND table_schema = ${engine === 'mysql' ? 'DATABASE()' : 'current_schema()'};`).map(([table]) => table);
    step(engine, 'paso de esquema (dos veces)', tables.length === GENERATOR_TABLES.length, tables.join(', '));
    // Siempre con la hora del motor de ESE momento: el script tarda, y una hora vieja descuadra los vencimientos.
    const ago = (s) => new Date(dbNow().getTime() - s * 1000);
    const ahead = (s) => new Date(dbNow().getTime() + s * 1000);

    // Armar dos veces el mismo plazo: una fila, rearmada.
    run(S.arm, { id: uuid(), kind: KIND, entityId: 'aaaaaaaa-0000-4000-8000-000000000001', spec: null, dueAt: ahead(60) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: 'aaaaaaaa-0000-4000-8000-000000000001', spec: null, dueAt: ahead(120) });
    step(engine, 'armado', count() === 1 && count(`due_at > ${literal(engine, ahead(100))}`) === 1);
    reset();

    // Un recurrente: el mismo spec no lo toca, otro spec lo recalcula.
    const recurring = (spec, dueAt) => run(S.ensureRecurring, { id: uuid(), kind: 'schedule:sweep', entityId: NIL_ENTITY_ID, spec, dueAt });
    recurring('*/5 * * * *', ahead(300));
    recurring('*/5 * * * *', ahead(9000));
    const same = count(`due_at < ${literal(engine, ahead(1000))}`) === 1;
    recurring('*/10 * * * *', ahead(9000));
    step(engine, 'recurrente', same && count(`due_at > ${literal(engine, ahead(1000))}`) === 1, same ? '' : 'el mismo spec cambió due_at');
    reset();

    // El reclamo: solo lo vencido, en orden de due_at, con la hora del motor.
    const ids = ['aaaaaaaa-0000-4000-8000-00000000000a', 'aaaaaaaa-0000-4000-8000-00000000000b', 'aaaaaaaa-0000-4000-8000-00000000000c'];
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ago(1) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[1], spec: null, dueAt: ago(5) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[2], spec: null, dueAt: ahead(3600) });
    const claimed = claim(uuid());
    step(engine, 'reclamo', claimed.map((row) => row[2]).join(',') === [ids[1], ids[0]].join(','), claimed.map((row) => row[2]).join(','));
    // Con el arriendo puesto, nadie más los toma.
    step(engine, 'arriendo', claim(uuid()).length === 0);

    // La valla: completar con otra valla no borra; con la suya, sí.
    const token = uuid();
    reset();
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ago(1) });
    const [own] = claim(token);
    const wrong = run(`${S.complete}${engine === 'postgresql' ? ' RETURNING id' : ''}`, { id: own[0], token: uuid() });
    const leftAfterWrong = count();
    run(S.complete, { id: own[0], token });
    step(engine, 'valla', leftAfterWrong === 1 && count() === 0, `con otra valla quedaron ${leftAfterWrong} (${wrong.length})`);

    // El aparcado: con max-attempts 2, el primer fallo NO aparca y el segundo sí.
    reset();
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ago(1) });
    const fail = () => {
      const t = uuid();
      run(`UPDATE keel_timer SET due_at = ${engine === 'postgresql' ? 'current_timestamp' : 'utc_timestamp(6)'} - interval '1' second;`.replace("interval '1' second", engine === 'postgresql' ? "interval '1 second'" : 'INTERVAL 1 SECOND'));
      const [row] = claim(t);
      // Nada que reclamar: ya estaba aparcado (lo que hace el sabotaje park-order en MySQL, un intento antes).
      if (row) run(S.fail, { id: row[0], token: t, maxAttempts: 2, retryDelayMs: 0 });
    };
    fail();
    const afterOne = count('parked_at IS NOT NULL');
    fail();
    const parked = Number(run(S.parkedCount)[0][0]);
    step(engine, 'aparcado', afterOne === 0 && parked === 1 && count('attempts = 2') === 1, `tras el primer fallo, ${afterOne} aparcados; la métrica cuenta ${parked}`);

    // Lo próximo: unos 7 s, con la hora del motor.
    reset();
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ahead(7) });
    const next = Number(run(S.nextDueMs, { kinds: [KIND] })[0][0]);
    step(engine, 'siguiente vencimiento', next > 5000 && next <= 7000, `${next} ms`);

    // El retraso (inc. 11): el vencido más antiguo y libre de los kinds conocidos, con la hora del motor. Ni lo arrendado,
    // ni lo aparcado, ni un kind que esta réplica no conoce; y sin nada, NULL. La cota de arriba es holgada (cada orden al
    // contenedor tarda segundos y el retraso crece con ellas), pero por debajo del siguiente candidato: el kind ajeno, a 90 s.
    reset();
    const empty = run(S.lagMs, { kinds: [KIND] })[0]?.[0] ?? null;
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ago(30) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[2], spec: null, dueAt: ahead(600) });
    run(S.arm, { id: uuid(), kind: 'schedule:retired', entityId: ids[1], spec: null, dueAt: ago(90) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: 'aaaaaaaa-0000-4000-8000-00000000000d', spec: null, dueAt: ago(200) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: 'aaaaaaaa-0000-4000-8000-00000000000e', spec: null, dueAt: ago(400) });
    sql(engine, name, `UPDATE keel_timer SET claimed_until = ${literal(engine, ahead(600))} WHERE due_at < ${literal(engine, ago(150))} AND due_at > ${literal(engine, ago(300))};`);
    sql(engine, name, `UPDATE keel_timer SET parked_at = ${literal(engine, ago(1))} WHERE due_at < ${literal(engine, ago(300))};`);
    const lag = Number(run(S.lagMs, { kinds: [KIND] })[0][0]);
    step(engine, 'retraso', (empty === null || empty === '' || empty === 'NULL') && lag >= 29000 && lag < 85000, `vacío ${JSON.stringify(empty)}, retraso ${lag} ms`);

    // La purga: lo vencido hace más de la retención y sin reclamar.
    reset();
    run(S.arm, { id: uuid(), kind: 'schedule:retired', entityId: ids[0], spec: null, dueAt: ago(10 * 86400) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[1], spec: null, dueAt: ago(60) });
    run(S.purge, { retentionDays: 7 });
    step(engine, 'purga', count() === 1 && count(`kind = '${KIND}'`) === 1);

    // El arnés: adelantar y envejecer.
    reset();
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ahead(3600) });
    run(S.age, { kind: KIND, entityId: ids[0], ageMs: 3_700_000 });
    const aged = claim(uuid()).length === 1;
    reset();
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ahead(3600) });
    run(S.fire, { kind: KIND });
    step(engine, 'arnés (age y fire)', aged && claim(uuid()).length === 1);

    // awaitTimerTick del arnés (G156): tras un fire, el disparo está pendiente mientras el recurrente esté vencido o
    // arrendado, y termina al rearmarse en el futuro sin arriendo. Lo aparcado no cuenta, ni otro kind.
    {
      reset();
      const tick = sabotage === 'tick-no-lease' ? S.tickPending.replace(' OR claimed_until IS NOT NULL', '') : S.tickPending;
      const pending = (kind) => Number(run(tick, { kind })[0][0]);
      const rowId = uuid();
      run(S.arm, { id: rowId, kind: 'schedule:tick', entityId: NIL_ENTITY_ID, spec: '* * * * *', dueAt: ahead(3600) });
      run(S.arm, { id: uuid(), kind: 'schedule:other', entityId: NIL_ENTITY_ID, spec: '* * * * *', dueAt: ago(5) });
      const idle = pending('schedule:tick');
      run(S.fire, { kind: 'schedule:tick' });
      const fired = pending('schedule:tick');
      // El sondeador lo arrienda y lo adelanta (como un claim): sigue pendiente aunque su due_at ya sea futuro.
      sql(engine, name, `UPDATE keel_timer SET claimed_until = ${literal(engine, ahead(30))}, due_at = ${literal(engine, ahead(60))} WHERE kind = 'schedule:tick';`);
      const leased = pending('schedule:tick');
      sql(engine, name, `UPDATE keel_timer SET claimed_until = NULL WHERE kind = 'schedule:tick';`);
      const done = pending('schedule:tick');
      sql(engine, name, `UPDATE keel_timer SET parked_at = ${literal(engine, ago(1))}, due_at = ${literal(engine, ago(1))} WHERE kind = 'schedule:other';`);
      const parked = pending('schedule:other');
      step(engine, 'TT-1', idle === 0 && fired === 1, `sin disparar ${idle}, disparado ${fired}`);
      step(engine, 'TT-2', leased === 1, `arrendado ${leased}`);
      step(engine, 'TT-3', done === 0 && parked === 0, `rearmado ${done}, aparcado ${parked}`);
    }

    // El disparo manual (G53): el recurrente libre vence ya; el arrendado (corre una pasada) y el aparcado, no.
    reset();
    const recurringRow = (kind) => run(S.arm, { id: uuid(), kind, entityId: NIL_ENTITY_ID, spec: '* * * * *', dueAt: ahead(3600) });
    ['schedule:free', 'schedule:running', 'schedule:parked'].forEach(recurringRow);
    sql(engine, name, `UPDATE keel_timer SET claimed_until = ${literal(engine, ahead(600))} WHERE kind = 'schedule:running';`);
    sql(engine, name, `UPDATE keel_timer SET parked_at = ${literal(engine, ago(1))} WHERE kind = 'schedule:parked';`);
    for (const kind of ['schedule:free', 'schedule:running', 'schedule:parked']) run(S.trigger, { kind });
    const triggered = sql(engine, name, `SELECT kind FROM keel_timer WHERE due_at <= ${literal(engine, ahead(5))} ORDER BY kind;`).map(([kind]) => kind);
    step(engine, 'disparo manual', triggered.join(',') === 'schedule:free', `vencieron ${triggered.join(', ') || 'ninguno'}`);

    // SKIP LOCKED: una sesión tiene bloqueado el primer candidato; la otra, a la vez, toma el siguiente sin esperarla.
    reset();
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[0], spec: null, dueAt: ago(10) });
    run(S.arm, { id: uuid(), kind: KIND, entityId: ids[1], spec: null, dueAt: ago(5) });
    const holdSleep = engine === 'postgresql' ? 'SELECT pg_sleep(6);' : 'DO SLEEP(6);';
    const holder = sqlAsync(engine, name, `${engine === 'postgresql' ? 'BEGIN' : 'START TRANSACTION'};\n${render(engine, S.claimLock, { kinds: [KIND], limit: 1 })};\n${holdSleep}\nCOMMIT;`);
    await sleep(2000);
    const began = Date.now();
    const other = run(S.claimLock, { kinds: [KIND], limit: 10 });
    const waited = Date.now() - began;
    await holder;
    step(engine, 'skip-locked', other.length === 1 && waited < 3000, `la otra sesión tomó ${other.length} en ${waited} ms`);

    // ageDeletion (DSL 2.28): sobre una tabla con la marca del generador, una fila viva y una borrada ahora mismo.
    const cards = { table: 'contact_cards', idColumn: 'id' };
    const reference = ageDeletionStatement(engine, cards);
    const aging = sabotage && SABOTAGES[sabotage].aging ? SABOTAGES[sabotage].aging(reference) : reference;
    sql(engine, name, engine === 'postgresql' ? 'CREATE TABLE contact_cards (id uuid PRIMARY KEY, deleted_at timestamptz NULL);' : 'CREATE TABLE contact_cards (id binary(16) PRIMARY KEY, deleted_at datetime(6) NULL);');
    const live = uuid();
    const gone = uuid();
    run('INSERT INTO contact_cards (id, deleted_at) VALUES (:live, NULL), (:gone, :now)', { live, gone, now: dbNow() });
    const age = (id) => run(aging, { entityId: id, days: 31 }).at(-1)?.[0];
    const agedGone = age(gone);
    const agedLive = age(live);
    const agedNone = age(uuid());
    const sinceDeleted = engine === 'postgresql' ? 'EXTRACT(EPOCH FROM (now() - deleted_at)) / 86400' : 'TIMESTAMPDIFF(SECOND, deleted_at, UTC_TIMESTAMP(6)) / 86400';
    const days = Number(run(`SELECT ${sinceDeleted} FROM contact_cards WHERE id = :gone`, { gone })[0][0]);
    const stillLive = run('SELECT count(*) FROM contact_cards WHERE id = :live AND deleted_at IS NULL', { live })[0][0] === '1';
    step(
      engine,
      'ageDeletion',
      agedGone === '1' && agedLive === '0' && agedNone === '0' && days > 30.9 && days < 31.1 && stillLive,
      `borrada ${agedGone}, viva ${agedLive}, otro id ${agedNone}; la borrada lo está hace ${days.toFixed(2)} días`
    );

    // expireIdempotencyKey (G74): la tabla del registro la creó el paso de esquema de arriba. Dos claves vivas; se caduca una.
    const expiryReference = expireIdempotencyKeyStatement(engine);
    const expiry = sabotage && SABOTAGES[sabotage].expiry ? SABOTAGES[sabotage].expiry(expiryReference) : expiryReference;
    const nowSql = engine === 'postgresql' ? 'now()' : 'UTC_TIMESTAMP(6)';
    const inAnHour = engine === 'postgresql' ? "now() + interval '1 hour'" : 'DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 1 HOUR)';
    sql(engine, name, `INSERT INTO idempotency_record (operation_scope, idempotency_key, signature, resource_id, created_at, expires_at) VALUES ('createReservation', 'k-used', 'sig', 'r1', ${nowSql}, ${inAnHour}), ('createReservation', 'k-other', 'sig', 'r2', ${nowSql}, ${inAnHour});`);
    const expire = (key) => sql(engine, name, expiry.replace(':key', key)).at(-1)?.[0];
    const expiredUsed = expire('k-used');
    const expiredMissing = expire('k-missing');
    const alive = (key) => sql(engine, name, `SELECT count(*) FROM idempotency_record WHERE idempotency_key = '${key}' AND expires_at > ${nowSql};`).at(-1)?.[0];
    step(
      engine,
      'expireIdempotencyKey',
      expiredUsed === '1' && expiredMissing === '0' && alive('k-used') === '0' && alive('k-other') === '1',
      `caducadas ${expiredUsed} (k-used), ${expiredMissing} (clave sin usar); viva k-used ${alive('k-used')}, viva k-other ${alive('k-other')}`
    );

    // El historial (DSL 2.29, gen/history-store.js): las dos tablas las creó el paso de esquema de arriba.
    const H = sabotage && SABOTAGES[sabotage].history ? SABOTAGES[sabotage].history(historyStatements(engine)) : historyStatements(engine);
    const ROOT = { rootType: 'ContactCard', rootId: 'card-42' };
    const entry = (id, change, changes, at) => {
      run(H.insertEntry, { id, ...ROOT, author: 'sub-1', change, changes: JSON.stringify(changes) });
      for (const field of historyFieldRows(changes)) run(H.insertField, { entryId: id, path: field.path, top: field.top });
      sql(engine, name, `UPDATE change_history SET at = ${literal(engine, at)} WHERE id = ${literal(engine, id)};`);
    };
    const e = (n) => `01900000-0000-7000-8000-00000000000${n}`;
    const t0 = new Date('2026-11-13T10:00:00.000Z');
    const at = (minutes) => new Date(t0.getTime() + minutes * 60_000);
    entry(e(1), 'created', [{ field: 'email', before: null, after: 'a@x.com' }, { field: 'address.city', before: null, after: 'Lima' }], at(0));
    entry(e(2), 'updated', [{ field: 'displayName', before: null, after: 'Ana' }], at(5));
    entry(e(3), 'updated', [{ field: 'email', before: 'a@x.com', after: 'b@x.com' }], at(5));
    entry(e(4), 'deleted', [], at(9));
    // Otra raíz con el mismo tipo: no se cuela en la página.
    run(H.insertEntry, { id: e(9), rootType: 'ContactCard', rootId: 'card-43', author: 'sub-2', change: 'created', changes: '[]' });
    // La hora la pone el motor truncada al milisegundo, la precisión del cable: ninguna entrada guarda microsegundos.
    const micro = engine === 'postgresql' ? '(extract(microseconds FROM at)::bigint % 1000)' : '(MICROSECOND(at) % 1000)';
    for (const n of [6, 7, 8]) run(H.insertEntry, { id: e(n), rootType: 'ContactCard', rootId: 'card-44', author: 'sub-3', change: 'created', changes: '[]' });
    const subMillis = run(`SELECT count(*) FROM change_history WHERE root_id IN ('card-43', 'card-44') AND ${micro} <> 0`, {})[0][0];
    step(engine, 'historial-hora', subMillis === '0', `${subMillis} de 4 entradas con microsegundos`);
    sql(engine, name, "DELETE FROM change_history WHERE root_id = 'card-44';");
    const page = (filters, limit = 10, offset = 0) =>
      run(historyPageSql(H, filters).replace('SELECT h.id,', `SELECT ${hex('h.id')},`), { ...ROOT, ...filters, limit, offset }).map((row) => row[0].slice(-1));
    const total = (filters) => Number(run(historyCountSql(H, filters), { ...ROOT, ...filters })[0][0]);
    // El orden: el más reciente primero y, a igual hora, el id mayor (UUIDv7) delante; la página siguiente sigue donde acabó.
    const all = page({}).join('');
    const second = page({}, 2, 2).join('');
    step(engine, 'historial-orden', all === '4321' && second === '21' && total({}) === 4, `orden ${all}, segunda página ${second}, total ${total({})}`);
    // El filtro por campo: la ruta entera o el campo de la raíz que la contiene; las fechas, con sus extremos. Como
    // conjunto: el orden es del paso anterior, y aquí no se mide dos veces.
    const matching = (filters) => page(filters).sort().join('');
    const byTop = matching({ field: 'address' });
    const byPath = matching({ field: 'email' });
    const byLeaf = matching({ field: 'address.city' });
    const prefix = matching({ field: 'addr' });
    const ranged = matching({ from: at(5), to: at(9) });
    const combined = matching({ field: 'email', from: at(1) });
    step(
      engine,
      'historial-filtro',
      byTop === '1' && byPath === '13' && byLeaf === '1' && prefix === '' && ranged === '234' && combined === '3' && total({ field: 'email' }) === 2,
      `address ${byTop}, email ${byPath}, address.city ${byLeaf}, addr ${prefix || '∅'}, rango ${ranged}, email desde ${combined}`
    );
    // La anonimización reescribe `changes` de una entrada; el borrado se lleva las entradas y sus campos, y nada más.
    const rewritten = JSON.stringify([{ field: 'email', before: null, after: null }]);
    run(H.updateChanges, { id: e(1), changes: rewritten });
    const stored = run(`SELECT changes FROM change_history WHERE id = :id`, { id: e(1) })[0][0];
    const kept = run(H.entriesOfRoot.replace('SELECT id,', `SELECT ${hex('id')},`), ROOT).length;
    run(H.deleteFields, ROOT);
    run(H.deleteEntries, ROOT);
    const left = Number(sql(engine, name, `SELECT count(*) FROM change_history WHERE root_id = '${ROOT.rootId}';`)[0][0]);
    const fieldsLeft = Number(sql(engine, name, 'SELECT count(*) FROM change_history_field;')[0][0]);
    const others = Number(sql(engine, name, 'SELECT count(*) FROM change_history;')[0][0]);
    step(engine, 'historial-borrado', stored === rewritten && kept === 4 && left === 0 && fieldsLeft === 0 && others === 1, `reescrita ${stored === rewritten}, de la raíz ${kept} → ${left}, campos ${fieldsLeft}, otras raíces ${others}`);
    // La cascada de la FK: borrar una entrada a mano se lleva sus campos.
    entry(e(5), 'created', [{ field: 'email', before: null, after: 'c@x.com' }], at(20));
    sql(engine, name, `DELETE FROM change_history WHERE id = ${literal(engine, e(5))};`);
    step(engine, 'historial-cascada', Number(sql(engine, name, 'SELECT count(*) FROM change_history_field;')[0][0]) === 0);

    // Los lotes asíncronos (DSL 2.30, gen/batch-store.js): las dos tablas las creó el paso de esquema de arriba. En su bloque:
    // sus nombres son los de los pasos anteriores.
    {
    const allBatch = { ...batchStatements(engine), ...batchSyncStatements(engine) };
    const B = sabotage && SABOTAGES[sabotage].batch ? SABOTAGES[sabotage].batch(allBatch) : allBatch;
    const owned = { operation: 'importProducts', owner: 'sub-1' };
    const job = (n) => `01900000-0000-7000-8000-0000000000b${n}`;
    const alta = (id, key, signature, ttlMs = null) => run(B.insertJob, { id, ...owned, key, signature, ttlMs, input: '{"items":[]}', total: 5 });
    const jobRow = (id) => run(`SELECT status, next_index, succeeded, failed, ${engine === 'postgresql' ? 'finished_at IS NOT NULL' : 'finished_at IS NOT NULL'} FROM batch_job WHERE id = :id`, { id })[0];
    // El alta con su clave: la repetición la encuentra con su firma, y la misma clave no admite un segundo trabajo vivo.
    alta(job(1), 'clave-1', 'firma-1');
    const found = run(B.byKey.replace('SELECT id,', `SELECT ${hex('id')},`), { ...owned, key: 'clave-1' });
    let duplicate = 'aceptado';
    try {
      alta(job(2), 'clave-1', 'firma-2');
    } catch {
      duplicate = 'rechazado';
    }
    const otherOwner = run(B.byKey, { ...owned, owner: 'sub-2', key: 'clave-1' }).length;
    run(B.releaseKey, { ...owned, key: 'clave-1' });
    const kept = run(B.byKey, { ...owned, key: 'clave-1' }).length;
    step(
      engine,
      'lote-alta',
      found.length === 1 && found[0][0] === job(1) && found[0][1] === 'firma-1' && duplicate === 'rechazado' && otherOwner === 0 && kept === 1,
      `encontrada ${found.length}, la misma clave ${duplicate}, de otro dueño ${otherOwner}, sin ventana sigue ${kept}`
    );
    // La ventana (D13): pasada, la repetición no la ve, el alta la libera y otro trabajo puede usarla.
    alta(job(3), 'clave-2', 'firma-3', 1);
    await sleep(20);
    const expired = run(B.byKey, { ...owned, key: 'clave-2' }).length;
    run(B.releaseKey, { ...owned, key: 'clave-2' });
    let reused = 'aceptado';
    try {
      alta(job(4), 'clave-2', 'firma-4', 60_000);
    } catch {
      reused = 'rechazado';
    }
    const live = run(B.byKey.replace('SELECT id,', `SELECT ${hex('id')},`), { ...owned, key: 'clave-2' });
    step(engine, 'lote-ventana', expired === 0 && reused === 'aceptado' && live.length === 1 && live[0][0] === job(4), `caducada visible ${expired}, nueva ${reused}, viva ${live[0]?.[0] ?? '∅'}`);
    // La valla del cursor (D9): avanzar desde el índice en que está mueve una fila; repetirlo desde el mismo índice, ninguna.
    run(B.advance, { id: job(1), index: 0, succeeded: 1, failed: 0 });
    run(B.advance, { id: job(1), index: 0, succeeded: 1, failed: 0 });
    run(B.advance, { id: job(1), index: 1, succeeded: 0, failed: 1 });
    const [status, nextIndex, succeeded, failed] = jobRow(job(1));
    step(engine, 'lote-valla', status === 'running' && nextIndex === '2' && succeeded === '1' && failed === '1', `${status}, cursor ${nextIndex}, ${succeeded} bien y ${failed} mal`);
    // Los resultados: en orden de índice, paginados, con su total, y solo los del trabajo.
    for (const index of [3, 0, 4, 1, 2]) {
      run(B.insertResult, { jobId: job(1), index, status: index === 1 ? 'failed' : 'succeeded', errorCode: index === 1 ? 'SKU_ALREADY_EXISTS' : null, message: null, result: index === 1 ? null : `{"productId":"p-${index}"}` });
    }
    run(B.insertResult, { jobId: job(4), index: 0, status: 'succeeded', errorCode: null, message: null, result: null });
    const second = run(B.resultsPage, { jobId: job(1), limit: 2, offset: 2 }).map((row) => row[0]).join(',');
    const results = Number(run(B.resultsCount, { jobId: job(1) })[0][0]);
    let twice = 'aceptado';
    try {
      run(B.insertResult, { jobId: job(1), index: 2, status: 'succeeded', errorCode: null, message: null, result: null });
    } catch {
      twice = 'rechazado';
    }
    step(engine, 'lote-resultados', second === '2,3' && results === 5 && twice === 'rechazado', `segunda página ${second}, total ${results}, un segundo resultado del mismo elemento ${twice}`);
    // El final, una sola vez: un disparo repetido no cambia el desenlace.
    run(B.finish, { id: job(1), status: 'completed' });
    run(B.finish, { id: job(1), status: 'aborted' });
    step(engine, 'lote-final', jobRow(job(1))[0] === 'completed' && ['t', '1'].includes(jobRow(job(1))[4]), jobRow(job(1)).join(' '));
    // D15, la toma de un lote síncrono con clave: uno sin escribir desde hace más del umbral se toma (su updated_at vuelve a
    // ahora); uno escrito hace menos, no; uno terminado, nunca, por viejo que sea.
    const agoMs = (ms) => literal(engine, new Date(dbNow().getTime() - ms));
    const setUpdated = (id, ms) => sql(engine, name, `UPDATE batch_job SET updated_at = ${agoMs(ms)} WHERE id = ${literal(engine, id)};`);
    const freshSince = (id, ms) => Number(sql(engine, name, `SELECT count(*) FROM batch_job WHERE id = ${literal(engine, id)} AND updated_at > ${agoMs(ms)};`)[0][0]);
    setUpdated(job(4), 600_000);
    run(B.takeOver, { id: job(4), staleMs: 60_000 });
    const dead = freshSince(job(4), 30_000);
    setUpdated(job(4), 30_000);
    run(B.takeOver, { id: job(4), staleMs: 60_000 });
    const alive = freshSince(job(4), 20_000);
    setUpdated(job(1), 600_000);
    run(B.takeOver, { id: job(1), staleMs: 60_000 });
    const finished = freshSince(job(1), 30_000);
    step(engine, 'lote-toma', dead === 1 && alive === 0 && finished === 0, `muerto tomado ${dead}, vivo tomado ${alive}, terminado tomado ${finished}`);
    // D15, el descarte del todo o nada que falla: se lleva el trabajo sin terminar, nunca uno confirmado.
    alta(job(5), 'clave-3', 'firma-5');
    run(B.discardJob, { id: job(5) });
    run(B.discardJob, { id: job(1) });
    const left = sql(engine, name, `SELECT ${hex('id')} FROM batch_job WHERE id IN (${literal(engine, job(5))}, ${literal(engine, job(1))});`).map(([id]) => id.slice(-2)).join(',');
    step(engine, 'lote-descarte', left === 'b1', `quedan ${left || '∅'}`);
    // La purga (D10): lo terminado hace más de la retención, con sus resultados; nunca uno en marcha, por viejo que sea.
    const daysAgo = (days) => literal(engine, new Date(dbNow().getTime() - days * 86_400_000));
    sql(engine, name, `UPDATE batch_job SET created_at = ${daysAgo(12)}, finished_at = ${daysAgo(10)} WHERE id = ${literal(engine, job(1))};`);
    sql(engine, name, `UPDATE batch_job SET created_at = ${daysAgo(12)} WHERE id = ${literal(engine, job(4))};`);
    run(B.finish, { id: job(3), status: 'completed' });
    run(B.purgeResults, { retentionDays: 7 });
    run(B.purgeJobs, { retentionDays: 7 });
    const remaining = sql(engine, name, `SELECT ${hex('id')} FROM batch_job ORDER BY id;`).map(([id]) => id.slice(-2)).join(',');
    const orphanResults = Number(sql(engine, name, `SELECT count(*) FROM batch_item_result WHERE job_id = ${literal(engine, job(1))};`)[0][0]);
    const liveResults = Number(sql(engine, name, `SELECT count(*) FROM batch_item_result WHERE job_id = ${literal(engine, job(4))};`)[0][0]);
    step(engine, 'lote-purga', remaining === 'b3,b4' && orphanResults === 0 && liveResults === 1, `quedan ${remaining}, resultados del purgado ${orphanResults}, del vivo ${liveResults}`);
    }
    // La contención de versión del arnés (G136 de extremo a extremo, gen/version-contention.js): el guion bloquea la fila,
    // un escritor que hace de listener LEE la versión y se queda esperando en su UPDATE … WHERE lock_version = v, el
    // guion lo ve esperando, sube la versión y confirma: el escritor se queda sin fila.
    {
      const idType = engine === 'postgresql' ? 'uuid' : 'binary(16)';
      sql(engine, name, `CREATE TABLE contended (id ${idType} PRIMARY KEY, lock_version bigint NOT NULL);`);
      const target = { table: 'contended', idColumn: 'id' };
      const base = contentionScript(engine, target);
      const guion = sabotage && CONTENTION_SABOTAGES[sabotage] ? sabotageContention(sabotage, base) : base;
      const script = (waitSeconds, id) => render(engine, guion, { entityId: id, waitSeconds });
      const held = (id) => spawnSync(runtime, clientArgs(engine, name), { input: render(engine, heldProbe(engine, target), { entityId: id }), encoding: 'utf8' }).status !== 0;
      const version = (id) => Number(sql(engine, name, `SELECT lock_version FROM contended WHERE id = ${literal(engine, id)};`)[0][0]);
      const writer = (id) => {
        const row = literal(engine, id);
        return engine === 'postgresql'
          ? `BEGIN;\nCREATE TEMP TABLE seen AS SELECT lock_version AS v FROM contended WHERE id = ${row};\nWITH u AS (UPDATE contended SET lock_version = seen.v + 1 FROM seen WHERE contended.id = ${row} AND contended.lock_version = seen.v RETURNING 1) SELECT count(*) FROM u;\nCOMMIT;`
          : `START TRANSACTION;\nSELECT lock_version INTO @v FROM contended WHERE id = ${row};\nUPDATE contended SET lock_version = @v + 1 WHERE id = ${row} AND lock_version = @v;\nSELECT ROW_COUNT();\nCOMMIT;`;
      };
      const lastNumber = (out) => Number(out.trim().split('\n').filter((line) => line && !line.startsWith('mysql:')).pop());
      const a = uuid();
      sql(engine, name, `INSERT INTO contended (id, lock_version) VALUES (${literal(engine, a)}, 0);`);
      const contention = sqlAsync(engine, name, script(15, a)).then(() => 'ok', (error) => error.message.replace(/\s+/g, ' ').slice(0, 200));
      const until = Date.now() + 10_000;
      while (Date.now() < until && !held(a)) await sleep(50);
      const wrote = await sqlAsync(engine, name, writer(a)).then(lastNumber, (error) => `error ${error.message.slice(0, 120)}`);
      const outcome = await contention;
      const finalVersion = version(a);
      step(engine, 'contencion', outcome === 'ok' && wrote === 0 && finalVersion === 1, `guion ${outcome}, el escritor escribió ${wrote} fila(s), versión ${finalVersion}`);
      const b = uuid();
      sql(engine, name, `INSERT INTO contended (id, lock_version) VALUES (${literal(engine, b)}, 0);`);
      const alone = await sqlAsync(engine, name, script(1, b)).then(() => 'subió sin esperante', (error) => (error.message.includes('keel-contention') ? 'falló en el plazo' : error.message.slice(0, 200)));
      step(engine, 'sin-esperante', alone === 'falló en el plazo' && version(b) === 0, `guion ${alone}, versión ${version(b)}`);
    }
    // setField del arnés (G142, gen/set-field.js): cambia un campo de una fila por detrás del servicio y cuenta si la fila
    // está (1), también cuando el valor no cambia; con un id que no existe, 0 y nada tocado.
    {
      const idType = engine === 'postgresql' ? 'uuid' : 'binary(16)';
      sql(engine, name, `CREATE TABLE sf_docs (id ${idType} PRIMARY KEY, title varchar(200) NOT NULL, hits int NOT NULL);`);
      const [one, two] = [uuid(), uuid()];
      sql(engine, name, `INSERT INTO sf_docs (id, title, hits) VALUES (${literal(engine, one)}, 'Plan', 1), (${literal(engine, two)}, 'Otro', 7);`);
      const target = { table: 'sf_docs', idColumn: 'id' };
      let statement = (column) => setFieldStatement(engine, target, column);
      if (sabotage === 'set-field-row-count' && engine === 'mysql') statement = (column) => setFieldStatement(engine, target, column).replace(/SELECT count\(\*\) FROM \S+ WHERE \S+ = :entityId$/, 'SELECT ROW_COUNT()');
      if (sabotage === 'set-field-all-rows') statement = (column) => setFieldStatement(engine, target, column).replace(/ WHERE id = :entityId;/, ';');
      const set = (id, column, value) => Number(sql(engine, name, render(engine, statement(column).replace(':value', sqlTextLiteral(value)), { entityId: id })).pop()?.[0]);
      const read = (id, column) => sql(engine, name, `SELECT ${column} FROM sf_docs WHERE id = ${literal(engine, id)};`)[0]?.[0];
      const sf1 = set(one, 'title', 'Cambiado por detrás');
      step(engine, 'SF-1', sf1 === 1 && read(one, 'title') === 'Cambiado por detrás', `devolvió ${sf1}, título ${read(one, 'title')}`);
      const sf2 = set(one, 'hits', 42);
      step(engine, 'SF-2', sf2 === 1 && read(one, 'hits') === '42', `devolvió ${sf2}, hits ${read(one, 'hits')}`);
      const sf3 = set(one, 'hits', 42);
      step(engine, 'SF-3', sf3 === 1, `devolvió ${sf3} con el mismo valor`);
      const sf4 = set(uuid(), 'title', 'Nadie');
      step(engine, 'SF-4', sf4 === 0 && read(two, 'title') === 'Otro', `devolvió ${sf4}, la otra fila dice ${read(two, 'title')}`);
      const sf5 = set(two, 'title', "Acta d'enero");
      step(engine, 'SF-5', sf5 === 1 && read(two, 'title') === "Acta d'enero", `devolvió ${sf5}, título ${read(two, 'title')}`);
      if (engine === 'mysql') {
        // SF-6: la CLI del ARNÉS, la de DATABASES.mysql.cliQueryArgv, ejecutada como la ejecutan los cuatro arneses: con
        // `exec` en el contenedor de la base (su cliente, sin locale, usa latin1). Escribe por ella y relee por ella.
        const entry = DATABASES.mysql;
        const raw = entry.cliQueryArgv({ user: 'root', pass: 'changeme', db: 'timer' });
        let argv = raw.map((part, i) => (raw[i - 1] === '-h' ? '127.0.0.1' : part));
        if (sabotage === 'cli-charset') argv = argv.filter((part) => !part.startsWith('--default-character-set'));
        const accented = 'Ñandú: año, café y pingüino';
        const statement = setFieldStatement('mysql', target, 'title').replace(':value', sqlTextLiteral(accented)).replaceAll(':entityId', literal('mysql', two));
        const cli = (text) => spawnSync(runtime, ['exec', name, ...argv, text], { encoding: 'utf8' });
        const written = cli(statement);
        const reread = cli(`SELECT title FROM sf_docs WHERE id = ${literal('mysql', two)}`);
        const run = { status: written.status || reread.status, stderr: `${written.stderr ?? ''}${reread.stderr ?? ''}` };
        const out = ['', reread.stdout ?? ''];
        const viaHarness = out[1]?.trim().split('\n').at(-1)?.trim();
        // Lo guardado se compara en bytes (HEX), que no depende del juego de caracteres de ningún cliente.
        const stored = sql(engine, name, `SELECT HEX(title) FROM sf_docs WHERE id = ${literal(engine, two)};`)[0]?.[0];
        const expected = Buffer.from(accented, 'utf8').toString('hex').toUpperCase();
        step(engine, 'SF-6', run.status === 0 && stored === expected && viaHarness === accented, `salida ${run.status}, guardado ${stored === expected ? 'en utf8mb4' : `«${stored}» (se esperaba ${expected})`}, leído por la CLI «${viaHarness}» ${run.status !== 0 ? (run.stderr ?? '').slice(0, 300) : ''}`);
      }
    }
  } catch (error) {
    step(engine, 'sentencias', false, error.message.replace(/\s+/g, ' ').slice(0, 600));
  } finally {
    spawnSync(runtime, ['rm', '-f', name]);
  }
}

for (const engine of TIMER_ENGINES.filter((engine) => !only || engine === only)) await check(engine);

const failed = results.filter((result) => !result.ok);
if (!sabotage) {
  console.log(failed.length === 0 ? `\nVerde: ${results.length} pasos.` : `\nRojo: ${failed.length} de ${results.length}.`);
  process.exit(failed.length === 0 ? 0 : 1);
}
const ran = new Set(results.map((result) => result.engine));
const { onlyIn } = SABOTAGES[sabotage];
const expected = !onlyIn || ran.has(onlyIn) ? SABOTAGES[sabotage].breaks : [];
const fell = [...new Set(failed.map((result) => result.id))];
const ok = expected.every((id) => fell.includes(id)) && fell.every((id) => expected.includes(id));
console.log(`\nSabotaje ${sabotage}: cayeron ${fell.join(', ') || 'ninguno'}; se esperaba ${expected.join(', ')} → ${ok ? 'VERDE' : 'ROJO'}`);
process.exit(ok ? 0 : 1);
