// G82 (sonda stock-reservation, 2026-12-09): la marca de espera de una reconciliación (`awaitingSince` de una activación
// con `reconciledBy`) la tiene que estampar la operación que encarga el trabajo (`triggeredBy`), y nada se lo decía: ni
// la nota de su handler ni el TODO de la transición. El reclamo del barrido filtra `<marca> < umbral`, así que una marca
// sin estampar (nula) deja el encargo fuera del barrido para siempre; y ningún escenario lo distingue, porque el arnés
// envejece la marca a mano. Los cuatro agentes la estamparon leyendo la descripción del campo; nada lo garantizaba.
// Neutral: la misma nota en los cuatro generadores.

/** Las notas del handler de una operación que encarga trabajo con reconciliación y marca de espera. */
export function awaitingSinceNotes(operation) {
  return (operation.dependencyActivations ?? [])
    .filter(({ activation }) => activation.reconciledBy && activation.awaitingSince && activation.reconciledBy !== operation.name)
    .map(
      ({ dependency, activation }) =>
        `Marca de espera: al encargar ${dependency}.${activation.name}, estampa ${activation.awaitingSince} con la hora del reloj ` +
        `inyectable, en el método semántico de la transición que deja la entidad esperando. El barrido ${activation.reconciledBy} ` +
        `solo ve los encargos cuya marca es anterior al umbral: sin estamparla, uno sin desenlace espera para siempre, y ningún ` +
        'escenario lo distingue (el arnés envejece la marca a mano).'
    );
}

/** Lo que la nota dice siempre: la prueba de paridad lo busca. */
export const AWAITING_SINCE_MARKERS = ['Marca de espera: al encargar', 'espera para siempre'];
