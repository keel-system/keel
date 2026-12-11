// La CONTENCIÓN DE VERSIÓN del arnés (G136, medido de extremo a extremo): fuerza, sin depender del azar, que un
// listener choque por bloqueo optimista con otra escritura de la misma fila, para que un escenario de caja negra pueda
// afirmar que el redespacho del conflicto (race-notes.js, `redispatchOnConflict`) lo resuelve.
//
// Lanzar a la vez una entrega y una petición HTTP no sirve: la ventana entre la lectura del listener y su commit es de
// milisegundos, el retardo de cada entrega varía en cientos, y un verde no dice si hubo choque. Lo determinista es
// ordenar el choque desde la base, en UNA sesión:
//
//   1. bloquea la fila (SELECT … FOR UPDATE);
//   2. el arnés, que espera a verla bloqueada (`heldProbe`), entrega el mensaje: el listener LEE la versión v (la
//      lectura sin bloqueo no espera) y se queda esperando en su UPDATE … WHERE lock_version = v;
//   3. la sesión espera a que ALGUIEN esté bloqueado por ella (si nadie lo está en `waitSeconds`, falla: el escenario
//      no puede salir verde sin haber chocado);
//   4. sube la versión y confirma. El UPDATE del listener ya no casa ninguna fila: es el conflicto.
//
// Vale en PostgreSQL (READ COMMITTED: el UPDATE reevalúa el WHERE sobre la fila nueva) y en MySQL (REPEATABLE READ: el
// UPDATE lee la fila actual, no la del snapshot). MongoDB no tiene un bloqueo de fila externo que haga esperar a un
// escritor: no hay sentencia y el helper no existe en un diseño documental.
//
// Lo mide `npm run timer-sql-check` (casos `contencion` y `sin-esperante`, sabotajes `contention-no-wait` y
// `contention-no-lock`). En MySQL lee performance_schema.data_lock_waits y crea un procedimiento: necesita el usuario
// root de la infra de prueba, no el de la aplicación.

import { LOCK_VERSION } from './relational.js';
import { repositoryOf } from './features.js';

export const CONTENTION_ENGINES = Object.freeze(['postgresql', 'mysql']);

/** Lo que dice el helper cuando nadie esperó la fila: la misma frase en los cuatro arneses. */
export const CONTENTION_NO_WAITER = 'keel-contention: nadie quedó esperando la fila en el plazo (¿otra entidad u otro id?)';

const MYSQL_PROCEDURE = 'keel_await_lock_waiter';

/**
 * El guion de UNA sesión (texto para la CLI del motor, con `:entityId` y `:waitSeconds` por ligar) que bloquea la fila,
 * espera a un bloqueado y sube la versión. `set` son asignaciones de más para la misma escritura (`status = 'released'`),
 * ya en SQL: la otra escritura puede cambiar el estado además de la versión.
 */
export function contentionScript(engine, { table, idColumn, set = [] }) {
  const assignments = [`${LOCK_VERSION.column} = ${LOCK_VERSION.column} + 1`, ...set].join(', ');
  const lock = `SELECT 1 FROM ${table} WHERE ${idColumn} = :entityId FOR UPDATE;`;
  const bump = `UPDATE ${table} SET ${assignments} WHERE ${idColumn} = :entityId;`;
  if (engine === 'postgresql') {
    // pg_locks y pg_blocking_pids son vivos (pg_stat_activity se congela dentro de la transacción).
    return [
      'BEGIN;',
      lock,
      'DO $keel$ DECLARE deadline timestamptz := clock_timestamp() + make_interval(secs => :waitSeconds); BEGIN',
      '  LOOP',
      '    EXIT WHEN EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND pg_backend_pid() = ANY (pg_blocking_pids(l.pid)));',
      `    IF clock_timestamp() > deadline THEN RAISE EXCEPTION '${CONTENTION_NO_WAITER}'; END IF;`,
      '    PERFORM pg_sleep(0.05);',
      '  END LOOP;',
      'END $keel$;',
      bump,
      'COMMIT;'
    ].join('\n');
  }
  if (engine === 'mysql') {
    // El procedimiento se crea ANTES de la transacción (el DDL confirma de forma implícita). SYSDATE y no NOW: dentro de
    // una rutina NOW() es la hora de la sentencia que la llamó y el plazo no vencería nunca.
    return [
      `DROP PROCEDURE IF EXISTS ${MYSQL_PROCEDURE};`,
      'DELIMITER //',
      `CREATE PROCEDURE ${MYSQL_PROCEDURE}(IN wait_seconds DOUBLE)`,
      'BEGIN',
      '  DECLARE deadline DATETIME(6) DEFAULT SYSDATE(6) + INTERVAL ROUND(wait_seconds * 1000000) MICROSECOND;',
      '  WHILE NOT EXISTS (SELECT 1 FROM performance_schema.data_lock_waits WHERE BLOCKING_THREAD_ID = PS_CURRENT_THREAD_ID()) DO',
      `    IF SYSDATE(6) > deadline THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${CONTENTION_NO_WAITER}'; END IF;`,
      '    DO SLEEP(0.05);',
      '  END WHILE;',
      'END//',
      'DELIMITER ;',
      'START TRANSACTION;',
      lock,
      `CALL ${MYSQL_PROCEDURE}(:waitSeconds);`,
      bump,
      'COMMIT;'
    ].join('\n');
  }
  return null;
}

/**
 * ¿Tiene alguien la fila bloqueada? Una sesión aparte la pide con NOWAIT: si FALLA, está bloqueada. El arnés la repite
 * hasta que falle antes de entregar el mensaje; sin ella entregaría antes de que el guion tome el bloqueo y el listener
 * escribiría sin chocar.
 */
export function heldProbe(engine, { table, idColumn }) {
  const probe = `SELECT 1 FROM ${table} WHERE ${idColumn} = :entityId FOR UPDATE NOWAIT;`;
  if (engine === 'postgresql') return `BEGIN;\n${probe}\nROLLBACK;`;
  if (engine === 'mysql') return `START TRANSACTION;\n${probe}\nROLLBACK;`;
  return null;
}

/** Lo que mide timer-sql-check, y los sabotajes que lo falsan (cada uno cae en exactamente sus casos). */
export const CONTENTION_CASES = Object.freeze([
  { id: 'contencion', asserts: 'el escritor que leyó antes de la subida queda sin fila (0 filas) y la versión final es la de la subida' },
  { id: 'sin-esperante', asserts: 'sin nadie esperando la fila, el guion falla en el plazo y no sube la versión' }
]);

export const CONTENTION_SABOTAGES = Object.freeze({
  // Subir sin esperar al bloqueado: el escritor llega tarde, lee la versión nueva y escribe sin chocar.
  'contention-no-wait': { breaks: ['contencion', 'sin-esperante'] },
  // Esperar sin haber bloqueado: nadie queda esperando, el guion vence el plazo y el escritor escribe sin chocar.
  'contention-no-lock': { breaks: ['contencion'] }
});

/** El sabotaje aplicado al guion: misma forma, el mecanismo roto. */
export function sabotageContention(id, script) {
  if (id === 'contention-no-wait') {
    return script.replace(/DO \$keel\$[\s\S]*?END \$keel\$;\n/, '').replace(/CALL keel_await_lock_waiter\([^)]*\);\n/, '');
  }
  if (id === 'contention-no-lock') return script.replace(/SELECT 1 FROM \S+ WHERE \S+ = :entityId FOR UPDATE;\n/, '');
  return script;
}

// ── Lo que el ARNÉS de los cuatro generadores emite sobre esto (fase 3) ─────────────────────────────────────────────


/** Cuánto espera el guion a que el mensaje deje al listener bloqueado, y cuánto el arnés a ver la fila bloqueada. */
export const CONTENTION_WAIT_SECONDS = 15;
export const CONTENTION_HELD_TIMEOUT_MS = 10_000;

/** Dónde deja el arnés los dos guiones dentro del contenedor desde el que habla con la base. */
export const CONTENTION_SCRIPT_FILE = '/tmp/keel-contention.sql';
export const CONTENTION_HELD_FILE = '/tmp/keel-contention-held.sql';

/**
 * Las raíces sobre las que el arnés puede forzar el choque: las relacionales con bloqueo optimista que escribe la
 * operación de alguna suscripción (`triggerWritesVersionedRoot` de race-notes.js, con la misma regla de raíz). Con su
 * tabla y la columna de su id. Vacío en un diseño documental: el guion no existe.
 */
export function contentionTargets(model) {
  if (model.persistenceKind === 'document') return [];
  const operations = (model.services ?? []).flatMap((service) => service.operations ?? []);
  const roots = new Map();
  for (const sub of model.subscriptions ?? []) {
    const operation = operations.find((candidate) => candidate.name === sub.trigger);
    const root = operation ? repositoryOf(model, operation) : null;
    if (!root?.persisted || !root.usesOptimisticLocking || roots.has(root.name)) continue;
    roots.set(root.name, Object.freeze({ entity: root.name, table: root.tableName, idColumn: root.idField?.columns?.name ?? 'id' }));
  }
  return [...roots.values()];
}

/**
 * La CLI con la que el arnés ejecuta los guiones: la del catálogo sin su último argumento (el `-c`/`-e` de la sentencia
 * suelta), porque el guion llega por stdin desde un archivo. En MySQL entra como root: leer performance_schema y crear el
 * procedimiento no se le conceden al usuario del servicio. Sin espacios dentro de ninguna parte: viaja por `sh -c`.
 */
export function contentionCliArgv(engine, entry, dbName) {
  const user = engine === 'mysql' ? 'root' : entry.user ? entry.user(dbName) : '';
  const argv = entry.cliQueryArgv({ user, pass: entry.password ?? '', db: dbName });
  const last = argv[argv.length - 1];
  if (last !== '-c' && last !== '-e') throw new Error(`contentionCliArgv: la CLI de ${engine} no acaba en -c/-e (${argv.join(' ')})`);
  return argv.slice(0, -1);
}

/** La orden de shell que ejecuta un guion ya copiado al contenedor. */
export function contentionShell(engine, entry, dbName, file) {
  return `${contentionCliArgv(engine, entry, dbName).join(' ')} < ${file}`;
}

/** La frase del helper cuando la fila no llega a verse bloqueada (el guion no tomó el bloqueo). */
export const CONTENTION_NOT_HELD = 'keel-contention: la fila no llegó a verse bloqueada; ¿existe la fila con ese id?';

/**
 * Lo que mide la red de cada arnés sobre el helper emitido, `contendVersion(entidad, id, entrega)`, con un escritor de
 * prueba en el papel del listener (lee la versión y escribe con `WHERE lock_version = v`).
 */
export const CONTENTION_HARNESS_CASES = Object.freeze([
  { id: 'CT-1', asserts: 'con un escritor en la entrega, el escritor se queda sin fila y la versión sube una sola vez' },
  { id: 'CT-2', asserts: 'con una entrega que no escribe, el helper falla con CONTENTION_NO_WAITER' }
]);

export const CONTENTION_HARNESS_SABOTAGES = Object.freeze({
  // Un plazo de espera de cero: el guion se rinde antes de que la entrega llegue a esperar la fila. (Entregar antes de
  // ver la fila bloqueada no sirve de sabotaje: el orden entre el bloqueo y la escritura queda al azar.)
  'contention-wait-zero': { breaks: ['CT-1'] },
  // No mirar cómo acabó el guion: sin esperante, el helper vuelve como si hubiera chocado.
  'contention-ignore-exit': { breaks: ['CT-2'] }
});

/**
 * El escritor de PRUEBA de las redes del arnés, en el papel del listener: lee la versión sin bloquear y escribe con
 * `WHERE lock_version = v`; su última línea es cuántas filas escribió (0 = chocó). Lo ejecutan las cuatro redes y
 * timer-sql-check lo calca; no lo emite ningún generador. Marcador `:entityId`.
 */
export function contentionWriterScript(engine, { table, idColumn }) {
  const version = LOCK_VERSION.column;
  if (engine === 'postgresql') {
    return [
      'BEGIN;',
      `CREATE TEMP TABLE keel_seen AS SELECT ${version} AS v FROM ${table} WHERE ${idColumn} = :entityId;`,
      `WITH written AS (UPDATE ${table} SET ${version} = keel_seen.v + 1 FROM keel_seen WHERE ${table}.${idColumn} = :entityId AND ${table}.${version} = keel_seen.v RETURNING 1) SELECT count(*) FROM written;`,
      'COMMIT;'
    ].join('\n');
  }
  if (engine === 'mysql') {
    return [
      'START TRANSACTION;',
      `SELECT ${version} INTO @keel_seen FROM ${table} WHERE ${idColumn} = :entityId;`,
      `UPDATE ${table} SET ${version} = @keel_seen + 1 WHERE ${idColumn} = :entityId AND ${version} = @keel_seen;`,
      'SELECT ROW_COUNT();',
      'COMMIT;'
    ].join('\n');
  }
  return null;
}
