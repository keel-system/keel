// La activación HTTP con `onFailure: degrade` (G50, corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06): el
// diseño pide que la operación siga con un resultado DISTINGUIBLE («calendarSync outdated; con un 4xx, rejected»), y el
// resultado sellado de la llamada (`CreateEventResult(eventId)`, `void cancelEvent`) no podía decirlo: los cuatro agentes
// cambiaron el puerto a mano. Ninguna fixture tenía una activación degradada (las dos `degrade` del corpus son needs).
// Dos formas: una llamada con campos de respuesta (stock-reservation, relacional) y una sin cuerpo (asset-vault, documental).

function degrade(dependency, activation, degradedTo) {
  return (layers) => {
    layers.dependencies.dependencies[dependency].activations[activation].onFailure = { action: 'degrade', degradedTo };
  };
}

export const DEGRADE_ACTIVATION_DESIGNS = [
  {
    name: 'stock-degrade',
    from: 'stock-reservation',
    mutate: degrade(
      'inventory',
      'cancelStock',
      'La reserva se da por cancelada igual y queda marcada para reintentar la anulación; con un rechazo (4xx), sin reintento.'
    )
  },
  {
    name: 'vault-degrade',
    from: 'asset-vault',
    // G56 (corrida room-bookings-go, 2026-12-07): un 404 al purgar es que la miniatura ya no estaba, así que cuenta como
    // aplicado. La llamada no tiene response: es la forma en la que appliedOn vale.
    mutate: (layers) => {
      degrade(
        'rendering',
        'purgeThumbnail',
        'La cuarentena se aplica igual y la miniatura queda pendiente de purgar; un 404 es que ya no estaba; con otro rechazo (4xx), sin reintento.'
      )(layers);
      layers['http-clients'].clients.rendering.calls.purgeThumbnail.appliedOn = [404];
    }
  }
];
