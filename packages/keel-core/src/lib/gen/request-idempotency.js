// La idempotencia de PETICIÓN (`use-cases.<op>.idempotency`): qué operaciones la deduplican con un
// REGISTRO de claves y cómo es ese registro. Es la misma tabla en los dos generadores —el servidor de
// keel-spring y el de keel-nest del mismo diseño comparten base y esquema—, así que su forma se
// decide aquí y no en cada emisor. La primera corrida de keel-nest (product-catalog, 2026-10-06)
// enseñó por qué: sin el mecanismo generado, el agente se escribió uno con otra tabla
// (`idempotency_keys`) y SQL de un solo motor; pasaba los escenarios y ya no era el mismo servidor.
//
// No confundir con la deduplicación de MENSAJES (`processed_event`), que es otro mecanismo.

/**
 * Operaciones con `idempotency` que usan el REGISTRO, opcionalmente filtradas por `keySource`.
 *
 * Deja fuera las que se guardan con la clave natural (`guard: 'natural-key'`): ahí la constraint del
 * agregado ya arbitra, permanente y para todas las puertas, y un registro aparte sería un segundo
 * almacén de lo mismo sin nadie que lo poblara.
 */
export function registryOperations(model, keySource = null) {
  return (model.services ?? []).flatMap((group) =>
    (group.operations ?? []).filter(
      (operation) =>
        operation.idempotency &&
        operation.idempotency.guard !== 'natural-key' &&
        (!keySource || operation.idempotency.keySource === keySource)
    )
  );
}

/**
 * ¿Hay registro de claves? Solo con persistencia: lo que distingue a este mecanismo es que la clave
 * se registra en la MISMA transacción que el efecto del comando.
 */
export function usesRequestIdempotency(model) {
  return Boolean(model.layersPresent?.persistence) && registryOperations(model).length > 0;
}

/** ¿La clave llega por la cabecera `Idempotency-Key`? Solo con `keySource: client-key`. */
export function usesIdempotencyHeader(model) {
  return usesRequestIdempotency(model) && registryOperations(model, 'client-key').length > 0;
}

/** La cabecera HTTP de la clave. */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** La ventana de deduplicación cuando el diseño no la declara. */
export const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86400;

/**
 * La tabla del registro (modelo relacional), como DATOS: columnas con su tipo del DSL, su cota y su
 * nulabilidad, la clave primaria compuesta y el índice de la purga. Es la que emite keel-spring
 * (`IdempotencyRecordJpa`) y la que tiene que emitir cualquier otro generador:
 *
 *   · clave primaria (operation_scope, idempotency_key): la misma cabecera en dos operaciones no
 *     colisiona, y es la BASE la que arbitra la carrera entre dos peticiones simultáneas — la que
 *     pierde el INSERT revierte entera. La columna no se llama `scope`: lo es en SQL estándar;
 *   · signature: la firma del contenido, para distinguir el reintento de la clave reutilizada;
 *   · resource_id: el id del recurso resultante, para reconstruir la respuesta (255, no 64: un id
 *     de dominio no siempre es un uuid);
 *   · expires_at calculada al escribir: las filas conservan la ventana con la que se registraron
 *     aunque el `ttlSeconds` del diseño cambie entre despliegues; su índice es el de la purga.
 */
export const IDEMPOTENCY_RECORD = Object.freeze({
  table: 'idempotency_record',
  columns: Object.freeze([
    { name: 'operation_scope', base: 'string', length: 128, nullable: false, primary: true },
    { name: 'idempotency_key', base: 'string', length: 255, nullable: false, primary: true },
    { name: 'signature', base: 'string', length: 128, nullable: false },
    { name: 'resource_id', base: 'string', length: 255, nullable: true },
    { name: 'created_at', base: 'timestamp', nullable: false },
    { name: 'expires_at', base: 'timestamp', nullable: false }
  ]),
  indexes: Object.freeze([{ name: 'ix_idempotency_record_expires_at', columns: ['expires_at'] }])
});

/**
 * La purga de las claves caducadas. La retención no se parametriza: cada fila lleva su propia
 * caducidad (`expires_at`), calculada con el `ttlSeconds` que el diseño declara para su operación; la
 * purga solo decide CUÁNDO se borra lo que ya no protege nada.
 */
export const IDEMPOTENCY_RECORD_PURGE = Object.freeze({
  cron: Object.freeze({ key: 'idempotency-record.purge.cron', env: 'IDEMPOTENCY_PURGE_CRON', default: '0 30 4 * * *', cron: true })
});

// ─── El arnés de flujos: expireIdempotencyKey (G74) ───────────────────────────
//
// Un escenario de «la ventana de la clave caduca» (FL-RES-001-D de stock-reservation-events) no puede esperar el
// `ttlSeconds` del diseño: hay que caducar la clave. Los agentes lo escribían con SQL a mano (en una corrida, un UPDATE
// de idempotency_record sin WHERE, que caducaba las claves de todos los escenarios), desde las corridas de octubre de
// stock-reservation en dotnet y go hasta las tres de stock-reservation-events del 2026-12-09. Es el `ageDeletion` de las
// claves: lo neutral (la sentencia por motor, la forma de la clave y la frase del fallo) está aquí, y los cuatro arneses
// lo emiten.
//
// Caduca por CLAVE y no por (operation_scope, idempotency_key): el scope lo compone build desde la operación y su
// partitionBy, y el flujo no tiene por qué saberlo; dentro de un flujo la clave es única. Deja expires_at un segundo
// antes de created_at, que está en el pasado con cualquier reloj (el de la base o el de la aplicación), y devuelve
// cuántas filas caducó: cero es un fallo (la clave aún no se usó, o es otra).

/** La forma que admite el helper: lo que puede viajar dentro de un literal SQL o un script sin escaparse mal. */
export const EXPIRABLE_IDEMPOTENCY_KEY = '^[A-Za-z0-9._:-]{1,255}$';

/** Los motores relacionales con sentencia de `expireIdempotencyKey`. */
export const EXPIRE_IDEMPOTENCY_KEY_ENGINES = Object.freeze(['postgresql', 'mysql']);

/** La sentencia que caduca la clave `:key` (ya validada) e imprime cuántas filas caducó, o null en otro motor. */
export function expireIdempotencyKeyStatement(engine) {
  const table = IDEMPOTENCY_RECORD.table;
  if (engine === 'postgresql') {
    return `WITH expired AS (UPDATE ${table} SET expires_at = created_at - interval '1 second' WHERE idempotency_key = ':key' RETURNING 1) SELECT count(*) FROM expired`;
  }
  // ROW_COUNT() cuenta las filas CAMBIADAS: la primera vez siempre cambia (expires_at pasa a ser anterior a created_at).
  if (engine === 'mysql') return `UPDATE ${table} SET expires_at = DATE_SUB(created_at, INTERVAL 1 SECOND) WHERE idempotency_key = ':key'; SELECT ROW_COUNT()`;
  return null;
}

/** Lo que dice el arnés cuando no caduca nada: la misma frase en los cuatro, detrás de la clave. */
export const EXPIRE_IDEMPOTENCY_KEY_MISS =
  'no está registrada: expireIdempotencyKey caduca una clave YA usada, así que va después de la petición que la registró y con esa misma clave';
