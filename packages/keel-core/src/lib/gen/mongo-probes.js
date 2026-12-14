// Fuente única de los scripts de `mongosh` que el arnés ejecuta contra la base de prueba.
//
// Mismo papel que broker-probes.js y mail-probes.js, pero por un motivo MÁS fuerte que el de
// aquellos, y conviene tenerlo claro antes de tocar nada de aquí.
//
// En los otros ejes del generador hay una red debajo: `compile-check` compila el arnés con
// javac, así que un paréntesis de más o un tipo que no existe salen ahí. Con un script de
// mongosh **javac no puede ayudar**. El script viaja dentro de un literal Java que compone
// `javaString()`, y esa función escapa siempre: un `updateOne` con las comillas mal, un `$set`
// sobre un campo que en el documento se llama de otra forma, o un `countDocuments` con un
// predicado que no casa nada salen como literal Java perfectamente válido con el script roto
// dentro. Está comprobado rompiéndolo a propósito: compila.
//
// Y lo que un script así produce no es un error, es algo peor: un escenario que pasa en verde
// sin haber probado nada. Un `inFlightWithoutClock` que devuelve siempre cero, un
// `stallInFlight` que no atasca ninguna fila, una espera al drenaje del outbox que vuelve al
// instante porque cuenta cero.
//
// De ahí las dos reglas:
//
//   1. Un script de mongosh **no se escribe en `integration-tests.js`**: se pide aquí. Con una
//      definición sola, el runner de conformidad (`scripts/mongo-check.js`) ejercita
//      EXACTAMENTE lo que el generador emite; si construyera los suyos comprobaría que Mongo
//      responde, que no es lo mismo que comprobar que el generador acierta.
//   2. Tras tocar cualquier cosa de aquí, `npm run mongo-check`. Es lo único que juzga si el
//      script es correcto, no solo si está bien escrito.
//
// **El texto sale CRUDO, sin escapar.** Escapar es trabajo de `javaString()` al componer el
// literal Java, y el runner usa estas cadenas tal cual. Pre-escaparlas aquí produciría el
// doble escape que ya se coló una vez y que solo se ve leyendo el Java generado.
//
// NEUTRAL (keel-core/gen): la consumen todos los generadores, porque es contrato con la
// imagen o con la pasarela, no con un lenguaje. Los comentarios cuentan cómo la usa keel-spring,
// que es la implementación de referencia; un arnés de otro lenguaje la renderiza igual.

import { DELETED_AT } from './relational.js';

/**
 * El envoltorio con el que TODO script de aquí se ejecuta, y sin el cual no vuelve nada.
 *
 * `mongosh <archivo>` **no autoimprime** el valor de la última expresión. `--eval` sí, y la REPL
 * también, así que la intuición de cualquiera que pruebe el script a mano es la contraria — y esa
 * es justo la trampa. El arnés no puede usar `--eval` (las comillas no sobreviven al argv en
 * Windows: ver `mongoEvalHelper`), así que va por archivo, y por archivo un
 * `countDocuments(...)` devuelve **cadena vacía**.
 *
 * Lo que eso produce no es un error. En `pendingOutboxRows()` la cadena vacía se leía como CERO
 * —«el outbox está drenado»— y la espera al drenaje volvía al instante: durante tres corridas
 * documentales `awaitOutboxDrained` no esperó a nada, y el aislamiento entre flujos que promete
 * quedó sin existir. Es exactamente el fallo que la cabecera de este módulo describe, colado por
 * la mitad que nadie miraba: no el predicado, el TRANSPORTE.
 *
 * Se usa `print` y no `printjson` a propósito: sobre una cadena `print` la devuelve cruda —que es
 * lo que necesita quien luego hace `JSON.parse`— y sobre un documento imprime su forma de shell,
 * que es lo que afirma un `contains(...)`. `printjson` entrecomillaría la cadena y rompería al
 * primero.
 *
 * Va en dos trozos porque el arnés lo compone en JAVA, alrededor de una variable: es el mismo
 * motivo por el que `uuidLiteral` del catálogo es un par y no una función.
 */
export const PRINT_WRAPPER = {
  prefix: 'print((function () { return (',
  suffix: '); })());'
};

/** El envoltorio aplicado, para quien compone el script entero en JavaScript. */
export const printed = (script) => `${PRINT_WRAPPER.prefix}${script}${PRINT_WRAPPER.suffix}`;

/**
 * Nombres de almacenamiento del outbox, los mismos en los dos modelos de persistencia
 * (los escribe `outbox.js`). Van aquí porque son la mitad del predicado: un script correcto
 * sobre un campo que se llama de otra forma no falla, cuenta cero.
 */
export const OUTBOX = {
  collection: 'outbox_event',
  destination: 'destination',
  eventType: 'event_type',
  publishedAt: 'published_at',
  attempts: 'attempts'
};

/**
 * Los dos relojes del rescate. `new Date(0)` es la época —infinitamente rancio— y `new Date()`
 * el instante de la escritura; la diferencia entre los dos es lo que separa rescatar una fila
 * abandonada de arrancarle el trabajo de las manos a quien lo está haciendo.
 */
export const CLOCK = {
  stale: 'new Date(0)',
  // El inverso de stale: una marca en el futuro, para que un barrido no tome ese documento (holdFromReconciliation).
  held: 'new Date("2037-12-31T00:00:00Z")',
  now: 'new Date()'
};

/**
 * Un script partido en dos mitades, para quien lo compone EN EJECUCIÓN.
 *
 * El Java del arnés no puede recibir una cadena cerrada cuando el script lleva dentro un valor
 * que aporta cada escenario (el id de la fila, el tipo de evento): concatena prefijo + valor +
 * sufijo. Es la misma forma que `SEARCH_PREFIX`/`searchSuffix()` en mail-probes.js, y existe
 * por lo mismo — que las dos mitades salgan del mismo sitio que el resto.
 */
const split = (prefix, suffix) => ({ prefix, suffix });

/** Une las dos mitades con el valor de en medio. Lo usa el runner; el generador las escapa. */
export const fill = ({ prefix, suffix }, value) => `${prefix}${value}${suffix}`;

/**
 * Mueve un documento a un estado y le estampa su reloj, en la misma escritura.
 *
 * El id va como `UUID("…")` y no como cadena: el `_id` es un binario, y un literal que no case
 * deja el `updateOne` en cero modificados **sin fallar** — el análogo exacto del `Data too long
 * for column 'id'` que reventó una corrida en la rama relacional, pero silencioso.
 */
export function setStateScript({ collection, stateField, state, clockField, clock }) {
  return split(
    `db.getCollection("${collection}").updateOne({ _id: UUID("`,
    `") }, { $set: { ${stateField}: "${state}", ${clockField}: ${clock} } })`
  );
}

/**
 * Envejece SOLO el reloj de un documento: lo deja infinitamente rancio, que es la condición de
 * entrada de un barrido de reconciliación.
 *
 * No se reutiliza `setStateScript` y la diferencia no es cosmética: aquélla estampa estado Y
 * reloj porque la precondición de un RESCATE es «la fila está en vuelo y lleva ahí demasiado».
 * Aquí la fila ya está donde el barrido la busca —esperando el desenlace de un tercero— y lo
 * único que sobra es la paciencia. Forzarle un estado la sacaría del lote que se quiere medir.
 *
 * El campo del reloj es el `awaitingSince` que declara la activación, en su forma de
 * almacenamiento (los documentos llevan `@Field(name = snake_case)`). Un `$set` sobre un nombre
 * que no existe **no falla**: crea otro campo, deja el barrido sin candidato y el escenario en
 * verde sin haber envejecido nada. De ahí que el nombre se derive y no se escriba a mano, y de
 * ahí MONGO-9.
 */
export function ageClockScript({ collection, clockField }) {
  return split(
    `db.getCollection("${collection}").updateOne({ _id: UUID("`,
    `") }, { $set: { ${clockField}: ${CLOCK.stale} } })`
  );
}

/**
 * Envejece el PLAZO de una entidad (DSL 2.26, `ageForDeadline` del arnés, D7): retrasa su `since` y el vencimiento de su
 * temporizador en `keel_timer` los mismos milisegundos, con un update con pipeline para que el corrimiento sea relativo
 * (`since - ms`), no una marca absoluta. Lleva dos marcadores que sustituye el arnés: `{id}` (el uuid de la entidad; el
 * `_id` del temporizador es `<kind>|<id>`, timer-store.js) y `{ms}`.
 */
export function ageDeadlineScript({ collection, sinceField, kind }) {
  // UNA expresión (G164, sonda stock-reservation-mongo, 2026-12-14): el mongoEval de los cuatro arneses la envuelve en
  // PRINT_WRAPPER, y dos sentencias separadas por `;` dentro de ese `return (…)` no son mongosh válido. Las dos escrituras
  // van unidas por el operador coma, entre paréntesis; imprime cuántos temporizadores movió.
  return (
    `(db.getCollection("${collection}").updateOne({ _id: UUID("{id}") }, [{ $set: { ${sinceField}: { $subtract: ["$${sinceField}", {ms}] } } }]), ` +
    `db.getCollection("keel_timer").updateOne({ _id: "${kind}|{id}" }, [{ $set: { due_at: { $subtract: ["$due_at", {ms}] } } }]).modifiedCount)`
  );
}

/**
 * Envejece el BORRADO lógico de un documento (DSL 2.28, `ageDeletion` del arnés): retrasa su `deletedAt` `{ms}`
 * milisegundos, relativo y solo si está borrado, e IMPRIME cuántos envejeció (`printed`). El arnés exige un 1, como con la sentencia
 * relacional (`ageDeletionStatement`, data-lifecycle.js). `deletedAt: { $ne: null }` deja fuera el campo ausente y el
 * nulo, que es estar vivo. Marcadores `{id}` y `{ms}`.
 */
export function ageDeletionScript({ collection }) {
  const mark = DELETED_AT.field;
  // Sin envolver (G163, sonda profile-directory-mongo, 2026-12-14): el mongoEval de los cuatro arneses ya lo envuelve en
  // PRINT_WRAPPER, y con el print propio quedaba un `;` dentro del paréntesis (SyntaxError en mongosh, o sin la cuenta).
  // Los cuatro agentes lo corrigieron a mano. MONGO-12 lo ejecuta ahora por el mismo envoltorio que el arnés.
  return `db.getCollection("${collection}").updateOne({ _id: UUID("{id}"), ${mark}: { $ne: null } }, [{ $set: { ${mark}: { $subtract: ["$${mark}", {ms}] } } }]).modifiedCount`;
}

/**
 * Adelanta un temporizador recurrente (`fireTimer` del arnés, inc. 8 del plan 2.26): vence YA, con la hora del servidor
 * (`$$NOW`, la del cronómetro: T1), y sin arriendo. Es la sentencia `fire` de timer-store.js en documental. No dispara
 * nada: el sondeador lo recoge en su próxima pasada, como mucho el sueño máximo.
 */
export function fireTimerScript(kind) {
  return `db.getCollection("keel_timer").updateMany({ kind: "${kind}" }, [{ $set: { due_at: "$$NOW", claimed_until: null, claim_token: null } }])`;
}

/**
 * Cuánto queda por terminar de un disparo del cronómetro (`awaitTimerTick` del arnés, G156): la sentencia `tickPending` de
 * timer-store.js en documental. Lo vencido o lo arrendado, sin lo aparcado: la cuenta, y el arnés espera a un 0.
 */
export function timerTickPendingScript(kind) {
  // Sin envolver: el mongoEval de los cuatro arneses ya lo envuelve en PRINT_WRAPPER.
  return `db.getCollection("keel_timer").countDocuments({ kind: "${kind}", parked_at: null, $expr: { $or: [{ $lte: ["$due_at", "$$NOW"] }, { $ne: [{ $ifNull: ["$claimed_until", null] }, null] }] } })`;
}

/** El inverso de `ageClockScript`: deja la marca de espera de ese documento en el futuro (holdFromReconciliation). */
export function holdClockScript({ collection, clockField }) {
  return split(
    `db.getCollection("${collection}").updateOne({ _id: UUID("`,
    `") }, { $set: { ${clockField}: ${CLOCK.held} } })`
  );
}

/**
 * Cuántos documentos quedaron en un estado con el reloj SIN estampar.
 *
 * Tiene que discriminar de verdad: un predicado que devolviera siempre cero pasaría el
 * escenario del rescate sin ver el defecto para el que existe.
 */
export function missingClockCountScript({ collection, stateField, state, clockField }) {
  return `db.getCollection("${collection}").countDocuments({ ${stateField}: "${state}", ${clockField}: null })`;
}

/**
 * Cuántos eventos siguen pendientes de entregar para un destino.
 *
 * Se cuenta por el destino FÍSICO que escribe el publicador, no por el canal lógico del
 * diseño: consultar por el canal daba cero siempre, y la espera al drenaje volvía al instante
 * sin esperar a nada.
 */
export function outboxPendingScript() {
  return split(
    `db.getCollection("${OUTBOX.collection}").countDocuments({ ${OUTBOX.destination}: "`,
    `", ${OUTBOX.publishedAt}: null })`
  );
}

/**
 * Los eventos de ese tipo sin publicar: lo que el outbox RETIENE con el broker parado (G42,
 * `gen/stopped-channel.js`). Las rendidas también cuentan: tampoco salieron.
 */
export function outboxPendingOfTypeScript() {
  return split(
    `db.getCollection("${OUTBOX.collection}").countDocuments({ ${OUTBOX.eventType}: "`,
    `", ${OUTBOX.publishedAt}: null })`
  );
}

/** Agota el presupuesto de reintentos de los eventos pendientes de ese tipo. */
export function abandonOutboxScript(attempts) {
  return split(
    `db.getCollection("${OUTBOX.collection}").updateMany({ ${OUTBOX.eventType}: "`,
    `", ${OUTBOX.publishedAt}: null }, { $set: { ${OUTBOX.attempts}: ${attempts} } })`
  );
}

/**
 * Retira lo abandonado y **solo** lo abandonado: lo pendiente con presupuesto se queda. Si se
 * llevara eso por delante, limpiar el contador de un escenario borraría el trabajo del
 * siguiente.
 */
export function clearAbandonedScript(attempts) {
  return `db.getCollection("${OUTBOX.collection}").deleteMany({ ${OUTBOX.publishedAt}: null, ${OUTBOX.attempts}: { $gte: ${attempts} } })`;
}

/**
 * Caduca la clave de idempotencia `{key}` en documental (`expireIdempotencyKey` del arnés, G74): `expires_at` un segundo
 * antes de `created_at`, en todos los documentos con esa clave (el `_id` es `{ operation_scope, idempotency_key }`), e
 * IMPRIME cuántos caducó. Es la sentencia de `expireIdempotencyKeyStatement` (request-idempotency.js) en documental.
 */
export function expireIdempotencyKeyScript() {
  // Sin envolver (G164): lo envuelve el mongoEval de los arneses, como `ageDeletionScript` (G163).
  return 'db.getCollection("idempotency_record").updateMany({ "_id.idempotency_key": "{key}" }, [{ $set: { expires_at: { $subtract: ["$created_at", 1000] } } }]).modifiedCount';
}
