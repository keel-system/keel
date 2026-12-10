// Las transiciones que aplica un RECLAMO DE COLA y no el dominio (G68, corrida job-dispatch-cycles del 2026-12-08).
//
// El reclamo de una cola (`operation.claim[]` sin `stalled`, de `classifyClaims`) mueve la fila de `from` a `to` en su
// PROPIO UPDATE condicional, con el reloj que el rescate vigila estampado en la misma sentencia: lo que devuelve ya está
// en `to`. El rescate es otra cosa —arrienda sin cambiar el estado, y la transición la hace el dominio—, y no cuenta.
//
// Hasta aquí build pedía igualmente en la entidad «TODO (agente): método semántico QUEUED → RUNNING (lo ejecuta
// dispatchJobs)» y en la nota del handler «la aplica el método semántico del agregado», junto a «el reclamo devuelve
// los Job ya en running». Los cuatro agentes del lote escribieron el método (dispatch, startRunning, Dispatch) y nadie lo
// llama: código muerto, y un segundo camino que contradice el «no escribas otro reclamo». Esto es lo NEUTRAL: qué
// transición aplica qué reclamo y las dos frases que lo dicen; los cuatro generadores solo las ponen en su sitio.
import { screamingSnake } from './naming.js';

/**
 * Los reclamos de una operación que MUEVEN el estado: los de cola (todos menos el rescate) y el de GUARDA de un efecto
 * irreversible (`operation.guardClaim`, el correo): ese pasa la fila al estado intermedio en su propia transacción antes
 * de enviar. G93 (sonda notification-mailer-mongo, 2026-12-09): G68 solo miraba la cola, y build seguía pidiendo
 * «método semántico QUEUED → SENDING» que nadie llama, con la nota del handler diciendo a la vez que lo aplica el reclamo.
 */
export function stateClaimsOf(operation) {
  const queue = (operation?.claim ?? []).filter((claim) => !claim.stalled);
  return operation?.guardClaim ? [...queue, operation.guardClaim] : queue;
}

/**
 * El reclamo de `operation` que aplica `transition` (`{ entity, from[], to }` del diseño), o null. Lo aplica si es de la
 * misma entidad, lleva al mismo destino y sale de alguno de sus estados.
 */
export function claimedTransition(operation, transition) {
  const to = screamingSnake(transition?.to ?? '');
  const from = new Set((transition?.from ?? []).map(screamingSnake));
  return (
    stateClaimsOf(operation).find(
      (claim) => claim.entity === transition.entity && screamingSnake(claim.to) === to && (claim.from ?? []).some((state) => from.has(screamingSnake(state)))
    ) ?? null
  );
}

/**
 * Indexa en cada lifecycle las transiciones que aplica un reclamo de cola (`lifecycle.claimedBy`, con la misma clave
 * `FROM|TO` que `executedBy`) y quita de `executedBy` la operación que la reclama: esa operación no ejecuta ningún método
 * semántico. Si otra operación declara la misma transición, sigue en `executedBy` y su TODO sigue saliendo.
 */
export function attachClaimedTransitions(entities, services) {
  const byEntity = new Map((entities ?? []).filter((entity) => entity.lifecycle).map((entity) => [entity.name, entity.lifecycle]));
  for (const lifecycle of byEntity.values()) lifecycle.claimedBy = {};
  for (const operation of (services ?? []).flatMap((service) => service.operations ?? [])) {
    for (const claim of stateClaimsOf(operation)) {
      const lifecycle = byEntity.get(claim.entity);
      if (!lifecycle) continue;
      for (const state of claim.from ?? []) {
        const key = `${screamingSnake(state)}|${screamingSnake(claim.to)}`;
        (lifecycle.claimedBy[key] ??= []).push({ operation: operation.name, method: claim.method });
        const executors = lifecycle.executedBy?.[key];
        if (executors) lifecycle.executedBy[key] = executors.filter((name) => name !== operation.name);
      }
    }
  }
}

/**
 * La línea de la entidad para una transición que aplica un reclamo y ninguna otra operación: sin TODO y sin método
 * semántico. Sin el marcador de comentario, que pone cada generador. null si la transición no la reclama nadie o si
 * además la ejecuta otra operación (entonces sale su TODO de siempre).
 */
export function claimedLifecycleLine(lifecycle, from, to) {
  const key = `${screamingSnake(from)}|${screamingSnake(to)}`;
  const claimed = lifecycle?.claimedBy?.[key] ?? [];
  if (claimed.length === 0 || (lifecycle?.executedBy?.[key] ?? []).length > 0) return null;
  const by = claimed.map(({ operation, method }) => `${method} (${operation})`).join(', ');
  return `${from} → ${to}: la aplica el reclamo ${by} en el adaptador del repositorio, en su propio UPDATE. No lleva método semántico: no lo escribas.`;
}

/** La nota del handler para una transición que aplica el reclamo de la propia operación, en lugar de «la aplica el método semántico». */
export function claimedTransitionNote(claim, transition) {
  return (
    `Transición: ${transition.entity} ${(transition.from ?? []).join('|')} → ${transition.to}. La aplica el RECLAMO ${claim.method} ` +
    `(build ya lo generó) en su propio UPDATE: lo que devuelve ya está en ${transition.to}. No escribas un método semántico para ` +
    'ella ni la vuelvas a aplicar: sería código muerto y un segundo camino al estado.'
  );
}
