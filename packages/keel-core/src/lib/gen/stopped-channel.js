// El canal con el broker parado POR EL ESCENARIO (G42, corridas de control notifications-spring y
// notifications-nest del plan de robustez, 2026-12-05).
//
// Los cuatro arneses traducían a «vacío» cualquier fallo al leer un canal mientras `stopBroker()`
// lo tenía parado, para que el Then «el canal no ha recibido nada todavía» fuera asertable. Pero
// ese Then era cierto POR CONSTRUCCIÓN: de un broker parado no se lee nada, publique el servicio
// lo que publique, así que la aserción no distinguía un outbox que retiene de un servidor que
// descartó el evento. Lo observable durante la caída es la fila RETENIDA en el outbox; lo
// entregado, el canal después de `startBroker()`.
//
// Por eso, con el broker parado, leer el canal FALLA con este mensaje, y el arnés trae el helper
// que cuenta lo retenido. La consulta es la misma en los cuatro: las filas (o documentos) de
// `outbox_event` de ese tipo de evento sin publicar —las rendidas incluidas: tampoco salieron, y
// las cuenta además `deadLetteredEvents()`—.

/**
 * El error de leer un canal con el broker parado por el escenario. `helper` es el nombre del
 * contador de lo retenido en el arnés de cada generador (`pendingOutboxEvents`,
 * `PendingOutboxEvents`); `start`, el de la palanca que lo levanta. Sin outbox no hay nada
 * retenido que contar, y el mensaje lo dice.
 */
export function unreadableWhileStopped({ helper, start, outbox }) {
  const retained = outbox
    ? `lo retenido se afirma con ${helper}(<evento>) antes de ${start}(), y lo entregado leyendo el canal después`
    : `este servicio no tiene outbox: lo que publique durante la caída se pierde, y lo que se afirma es el canal después de ${start}()`;
  return (
    'El canal no se puede leer: el broker lo paró el propio escenario. Leer un canal caído no dice que no recibió ' +
    `nada (sería cierto publique el servicio lo que publique): ${retained}.`
  );
}

/** Las filas de `outbox_event` de un tipo de evento sin publicar, en SQL: el tipo va como literal. */
export function pendingOutboxOfTypeSql(typeLiteral) {
  return `SELECT COUNT(*) FROM outbox_event WHERE event_type = ${typeLiteral} AND published_at IS NULL`;
}
