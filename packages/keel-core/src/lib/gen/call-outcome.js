// El DESENLACE de una llamada saliente cuya activación declara `onFailure: degrade` (G50, corridas room-bookings del inc. 7
// del plan de robustez, 2026-12-06). Neutral: lo comparten los cuatro generadores.
//
// `degrade` promete que la operación sigue con un resultado DISTINGUIBLE de uno normal («la reserva queda outdated; con un
// 4xx, rejected»). El fallback lo dejaba como TODO del agente sobre un tipo de vuelta sellado que no podía expresarlo
// (`CreateEventResult(eventId)`, `void cancelEvent`): los cuatro agentes cambiaron el puerto a mano. Con el desenlace en el
// resultado, build escribe el fallback entero —el proveedor no respondió es `unavailable`, nos rechazó (4xx) es `rejected`—
// y lo que el diseño pide hacer con cada uno es del handler, con su nota.

/** Los desenlaces, en el orden de su constante: aplicada, el proveedor no está, el proveedor nos rechazó (4xx). */
export const CALL_OUTCOMES = Object.freeze(['applied', 'unavailable', 'rejected']);

/** El nombre del tipo del desenlace en el dominio de cada servicio. */
export const CALL_OUTCOME_TYPE = 'CallOutcome';

/**
 * ¿Lleva la llamada su desenlace en el resultado? Cuando TODAS las activaciones que salen por ella declaran
 * `onFailure: degrade` y ningún need la usa (un need tiene su propia política, `onUnavailable`). Con políticas distintas el
 * fallback sigue siendo un conflicto del diseño, que cada generador ya deja escrito.
 */
export function reportsOutcome(call) {
  const activations = call?.activations ?? [];
  if (activations.length === 0 || (call.needs ?? []).length > 0) return false;
  return activations.every(({ activation }) => activation.onFailure?.action === 'degrade');
}

/** Las llamadas de un modelo que llevan su desenlace: decide si se emite el tipo. */
export function usesCallOutcome(model) {
  return (model.httpClients ?? model.clients ?? []).some((client) => (client.calls ?? []).some(reportsOutcome));
}

/**
 * La nota del handler de la operación que dispara una activación degradada, o null. `outcomeRef(constante)` es cómo se
 * nombra cada desenlace en el lenguaje del generador.
 */
export function callOutcomeNote(operation, outcomeRef) {
  const degraded = (operation?.dependencyActivations ?? []).filter(
    ({ activation }) => activation.http && activation.onFailure?.action === 'degrade'
  );
  if (degraded.length === 0) return null;
  return degraded
    .map(
      ({ dependency, activation }) =>
        `${dependency}.${activation.name} devuelve su desenlace: ${outcomeRef('applied')} (el proveedor lo aplicó), ` +
        `${outcomeRef('unavailable')} (no respondió: timeout, 5xx, conexión o circuito abierto) o ${outcomeRef('rejected')} ` +
        `(nos rechazó con un 4xx). El fallback ya lo resuelve; aquí aplica lo que el diseño pide con cada uno: ` +
        `${activation.onFailure.degradedTo}`
    )
    .join(' ');
}
