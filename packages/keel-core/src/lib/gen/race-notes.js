// La carrera de un consumo (G70, corrida stock-reservation-events del 2026-12-09): qué es «la carrera ya resuelta» y qué
// no lo es.
//
// Cuando otro camino puede sacar a la entidad del mismo estado (`triggerRaces`, de `racingOperations` en gen/model.js),
// el despacho del listener puede fallar de dos formas. La nota decía «las dos son esta carrera: la transición inválida y
// el conflicto de concurrencia; trátalas juntas», y los cuatro agentes del lote confirmaban el mensaje ante cualquier
// conflicto de versión. Pero un conflicto de versión solo dice que ALGUIEN escribió la fila entre la lectura y el commit:
// otra entrega del mismo mensaje, sí, pero también otra suscripción u operación que no transiciona (un recuento) o una
// transición tras la cual la nuestra sigue siendo legal (confirmed → released). Confirmarlo como carrera pierde el
// mensaje: la reserva se queda esperando o se pierde la compensación. Y con el orden `tryRecord` el mensaje ya está
// marcado, así que ni la reentrega del broker lo salva.
//
// La regla: la transición inválida ES la carrera resuelta; el conflicto de versión NO: se vuelve a despachar en el acto,
// releyendo, hasta RACE_REDISPATCH_ATTEMPTS veces. Si el otro camino ya movió el estado, el reintento acaba en la
// transición inválida (la carrera de verdad); si no, se aplica. Es neutral: cada generador pone cómo se llaman las dos
// cosas en su lenguaje.

/** Cuántas veces se despacha como mucho ante un conflicto de versión antes de dejar que el fallo siga su curso. */
export const RACE_REDISPATCH_ATTEMPTS = 3;

/**
 * Las líneas de la nota de un mensaje cuya operación compite con otras (`races`), con `invalid` (cómo se llama la
 * transición inválida en el lenguaje) y `conflict` (cómo se reconoce el conflicto de versión).
 */
export function raceNoteLines({ races, invalid, conflict, helper = null }) {
  return [
    `Compite con ${races.join(', ')}: sacan la entidad del mismo estado. Si al despachar la transición se rechaza porque otro llegó ` +
      `antes (${invalid}), es la carrera resuelta y NO un fallo: confirma el mensaje y no lo reintentes.`,
    `El conflicto de versión (${conflict}) NO es esa carrera: alguien escribió la fila entre tu lectura y tu commit —otra entrega, ` +
      'pero también una operación que no transiciona— y la transición puede seguir siendo legal. ' +
      redispatchSentence(helper) +
      ': si el otro camino ya movió el estado, acabará en la transición inválida; si no, se aplica. Confirmarlo como carrera pierde el mensaje.'
  ];
}

/**
 * G136 (comparación de agentes, 2026-12-11): la frase que manda volver a despachar. Con `helper` (la llamada que emite el
 * generador), lo nombra y prohíbe el bucle propio: las skills pedían escribirlo y unos agentes lo hacían y otros no (4 de 4
 * en stock-reservation, 1 de 4 en mailer-guard-mongo), así que el mismo diseño reintentaba o descartaba según el agente.
 */
function redispatchSentence(helper) {
  return helper
    ? `Vuelve a DESPACHAR en el acto con ${helper}, que relee y lo intenta hasta ${RACE_REDISPATCH_ATTEMPTS} veces en total; no escribas tu propio bucle`
    : `Vuelve a DESPACHAR en el acto, releyendo, hasta ${RACE_REDISPATCH_ATTEMPTS} veces`;
}

/**
 * Lo que hace el helper de cada generador, como referencia ejecutable: `dispatch()` lanza o devuelve, `isConflict(error)` dice
 * si es el conflicto de versión. Despacha como mucho RACE_REDISPATCH_ATTEMPTS veces EN TOTAL (el primero y hasta dos más, que es
 * lo que escribían los cuatro agentes); agotadas, o ante cualquier otro error, el error sigue su curso.
 */
export function redispatchOnConflict(dispatch, isConflict) {
  for (let attempt = 1; ; attempt++) {
    try {
      return dispatch();
    } catch (error) {
      if (!isConflict(error) || attempt >= RACE_REDISPATCH_ATTEMPTS) throw error;
    }
  }
}

/**
 * Los casos que ejecuta la prueba del helper de cada generador: `script` es lo que hace cada despacho sucesivo (`ok`,
 * `conflict` o `other`), `calls` cuántos despachos hace el helper y `outcome` cómo acaba (`applied`, o el error que se propaga).
 */
export const REDISPATCH_CASES = [
  { id: 'RD-1', script: ['ok'], calls: 1, outcome: 'applied' },
  { id: 'RD-2', script: ['conflict', 'ok'], calls: 2, outcome: 'applied' },
  { id: 'RD-3', script: ['conflict', 'conflict', 'ok'], calls: 3, outcome: 'applied' },
  { id: 'RD-4', script: ['conflict', 'conflict', 'conflict', 'ok'], calls: 3, outcome: 'conflict' },
  { id: 'RD-5', script: ['other', 'ok'], calls: 1, outcome: 'other' },
  { id: 'RD-6', script: ['conflict', 'other', 'ok'], calls: 2, outcome: 'other' }
];

/** Los sabotajes del helper, con el mismo id en los cuatro: verde significa que cada uno cae en exactamente sus casos. */
export const REDISPATCH_SABOTAGES = [
  { id: 'rd-no-redispatch', breaks: 'el conflicto se propaga al primer intento', falls: ['RD-2', 'RD-3', 'RD-4', 'RD-6'] },
  { id: 'rd-any-error', breaks: 'reintenta también lo que no es conflicto', falls: ['RD-5', 'RD-6'] }
];

/** Lo que la nota y las skills de los cuatro tienen que decir siempre: la prueba de paridad lo busca. */
export const RACE_NOTE_MARKERS = ['es la carrera resuelta y NO un fallo', 'NO es esa carrera', 'Vuelve a DESPACHAR en el acto'];

// G73 (control de stock-reservation-events, 2026-12-09): lo mismo bajo `tryRecord`, sin carrera declarada. Una operación
// sin transiciones (`noteStockCount`) no compite por un estado, así que no lleva la nota de arriba; pero si escribe una
// raíz con bloqueo optimista que escriben otras, su despacho puede perder el commit por versión. Con `tryRecord` el
// mensaje ya está marcado: ese conflicto lo pierde sin error y ni la reentrega del broker lo salva. Volver a despachar
// en el acto, releyendo, es seguro (el primer commit no llegó a escribir) y lo salva.

/**
 * ¿Escribe la operación que dispara la suscripción una raíz con bloqueo optimista? Es lo que hace posible el conflicto
 * de versión. `rootOf(operation)` lo pone el que llama (la regla neutral es `repositoryOf` de gen/features.js).
 */
export function triggerWritesVersionedRoot(model, sub, rootOf) {
  const operation = (model.services ?? []).flatMap((service) => service.operations ?? []).find((candidate) => candidate.name === sub.trigger);
  if (!operation) return false;
  const root = rootOf(model, operation);
  return Boolean(root?.persisted && root.usesOptimisticLocking);
}

/** La línea de la nota de una suscripción `tryRecord` sobre una raíz versionada, con `conflict` en el lenguaje del generador. */
export function claimedConflictLine({ conflict, helper = null }) {
  return (
    `El conflicto de versión (${conflict}) no es un fallo del handler: alguien escribió la misma raíz entre tu lectura y tu commit, ` +
    `y el mensaje ya está marcado, así que ni la reentrega lo salvaría. ${redispatchSentence(helper)}; solo si se agotan, el fallo ` +
    'sigue su curso.'
  );
}

/**
 * G83 (sonda stock-reservation, 2026-12-09): la carrera de un BARRIDO de reconciliación con el camino feliz. La nota de
 * keel-spring y keel-nest solo nombraba la transición inválida, y sus agentes capturaban solo esa: el conflicto de
 * versión de una escritura entre el reclamo y el save cortaba el resto del lote. En el barrido el candidato se SALTA
 * (vuelve cuando caduque su reclamo), al revés que en un listener o en el handler de un plazo, que no se reintentan
 * solos: ahí el conflicto nunca se traga (el agente de keel-go lo copió al plazo y perdía la caducidad).
 */
export function sweepRaceLine({ invalid, conflict }) {
  return (
    'CARRERA CON EL CAMINO FELIZ: mientras barres puede llegar el evento de desenlace. Si al mover el candidato lo encuentras ya ' +
    `fuera del estado de espera (${invalid}), ganó el otro camino; si el save pierde el bloqueo optimista (${conflict}), otra ` +
    'escritura tocó la raíz entre el reclamo y el save. En los dos casos SÁLTALO: no lo registres como error ni lo reintentes ' +
    'aquí, y sigue con el siguiente (si sigue esperando, vuelve cuando caduque su reclamo). Cualquier otro error se propaga. ' +
    'Saltar el conflicto vale SOLO en el barrido: en un handler que no se reintenta solo (el de un plazo, un listener) el ' +
    'conflicto de versión nunca se traga. '
  );
}

/** Lo que dice siempre la línea del barrido: la prueba de paridad lo busca. */
export const SWEEP_RACE_MARKERS = ['si el save pierde el bloqueo optimista', 'SÁLTALO', 'vale SOLO en el barrido'];

/** Lo que dice siempre esa línea: la prueba de paridad lo busca. */
export const CLAIMED_CONFLICT_MARKERS = ['no es un fallo del handler', 'el mensaje ya está marcado', 'Vuelve a DESPACHAR en el acto'];

/**
 * La carrera perdida del reclamo de GUARDA de un efecto irreversible (el correo): otra ejecución reclamó la fila antes.
 * G95 (sonda notification-mailer-mongo, 2026-12-09): keel-nest y keel-spring decían «tradúcela al error que el diseño
 * declara para "ya no está disponible"» en el handler y en el puerto, mientras el diseño decía «quien pierde la carrera no
 * envía nada y termina sin error» y la misma nota lo repetía más abajo. keel-dotnet y keel-go ya decían esto. La misma
 * frase en los cuatro.
 */
export const GUARD_RACE_LOST = 'la carrera perdida: NO envíes, y termina como digan las reglas, sin efecto o con el error que el diseño declare';

/**
 * Por qué la idempotencia de petición RECLAMA la clave antes del negocio, la misma frase en los cuatro (G109, control
 * de mailer-guard-mongo limpia, 2026-12-10). La de antes decía «Y por eso el orden de arriba: con Save al final, la
 * perdedora choca antes…», justo después de mandar reclamar primero: leída sola, «con Save al final» es el orden
 * antiguo, y un agente que la siguiera guardaría la clave al final.
 */
export const IDEMPOTENCY_CLAIM_FIRST_REASON =
  'Por eso se reclama PRIMERO: si la clave se guardara al final del handler, la perdedora de la carrera chocaría antes ' +
  'contra la primera restricción de negocio (la unicidad de algún campo) y saldría su code, no el de la clave en curso; ' +
  'se seguiría ejecutando una sola vez, pero el contrato de errores no.';
