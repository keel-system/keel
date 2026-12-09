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
export function raceNoteLines({ races, invalid, conflict }) {
  return [
    `Compite con ${races.join(', ')}: sacan la entidad del mismo estado. Si al despachar la transición se rechaza porque otro llegó ` +
      `antes (${invalid}), es la carrera resuelta y NO un fallo: confirma el mensaje y no lo reintentes.`,
    `El conflicto de versión (${conflict}) NO es esa carrera: alguien escribió la fila entre tu lectura y tu commit —otra entrega, ` +
      'pero también una operación que no transiciona— y la transición puede seguir siendo legal. Vuelve a DESPACHAR en el acto, ' +
      `releyendo, hasta ${RACE_REDISPATCH_ATTEMPTS} veces: si el otro camino ya movió el estado, acabará en la transición inválida; ` +
      'si no, se aplica. Confirmarlo como carrera pierde el mensaje.'
  ];
}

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
export function claimedConflictLine({ conflict }) {
  return (
    `El conflicto de versión (${conflict}) no es un fallo del handler: alguien escribió la misma raíz entre tu lectura y tu commit, ` +
    'y el mensaje ya está marcado, así que ni la reentrega lo salvaría. Vuelve a DESPACHAR en el acto, releyendo, ' +
    `hasta ${RACE_REDISPATCH_ATTEMPTS} veces; solo si se agotan, el fallo sigue su curso.`
  );
}

/** Lo que dice siempre esa línea: la prueba de paridad lo busca. */
export const CLAIMED_CONFLICT_MARKERS = ['no es un fallo del handler', 'el mensaje ya está marcado', 'Vuelve a DESPACHAR en el acto'];
