# Sonda version-contention, primera tanda (2026-12-11)

G136 medido de extremo a extremo por primera vez. Sonda nueva de keel-probes (`44f490e`): stock-reservation-events con las
tres suscripciones SIN `retry` y los flujos FL-VC-*, que fuerzan con `contendVersion` del arnés (fase 3, `d16f7bb7`) que el
commit del listener pierda la versión de la reserva. Generadores en `e4d4ad30`, `claude-sonnet-5-5`, small. Lote
`version-contention-20261211-1537`. Un `corrida-classifier` por corrida.

| Corrida | Matriz | Huella | audit sin declarar | Tokens (salida / entrada+caché) | Min |
|---|---|---|---|---|---|
| spring-rabbitmq-mysql | OK (16) | 7 de 254 | 0 | 38 k / 2587 k | 6,9 |
| nest-kafka | OK (16) | 9 de 232 | 0 | 26 k / 1470 k | 6,0 |
| dotnet-snssqs-mysql | OK (16) | 9 de 261 | 0 | 31 k / 1639 k | 11,9 |
| go-rabbitmq | OK (16) | 9 de 226 | 0 | 29 k / 1474 k | 4,7 |

**Ningún hueco del generador ni del diseño.** Todos los reescritos son TODO legítimos (más el README ampliado en nest, dotnet y go).
Sin `generator-gaps.yaml` ni `design-gaps.yaml`.

**Lo que se midió, en los cuatro:**
- Las pruebas de los FL-VC-* meten la entrega DENTRO de `contendVersion` y afirman el efecto con una espera; el helper falla
  si nadie llega a esperar la fila, así que el verde implica que hubo choque.
- Los tres listeners (StockReserved, StockCountAdjusted, StockRejected) despachan con el helper de redespacho de build
  (`ConflictRedispatch.run`, `redispatchOnConflict`, `ConflictRedispatch.Run`, `messaging.RedispatchOnConflict`), sin bucle
  propio; el de recuento marca con `tryRecord` antes de despachar.
- Los logs muestran UN conflicto por flujo seguido de su `ok`: `ObjectOptimisticLockingFailureException` (spring),
  `OptimisticLockConflict` (nest), `CONCURRENT_MODIFICATION` (dotnet y go). Las reentregas de FL-VC-002-B las frena `tryRecord`
  (la clave duplicada de `processed_event` en el log).

**Apuntes de los clasificadores, sin G:**
- keel-nest (y keel-spring) registran como ERROR, en el mediator, el conflicto que el redespacho absorbe: candidato menor a
  bajarlo de nivel o a marcar el redespacho, porque una alerta sobre ERROR saltaría por algo que se resolvió.
- keel-go y keel-dotnet lo registran como `rechazado … CONCURRENT_MODIFICATION` a nivel INFO, y el helper no deja rastro
  propio: nada afirma que hubo un redespacho.
- La sonda no mide qué pasa al agotar los tres intentos (con `tryRecord`, el mensaje queda marcado y perdido, documentado en
  build y aceptado en el diseño), ni la reentrega tras el redespacho en la compensación (FL-VC-003 no tiene -B).
- Los -B esperan un tiempo fijo antes de afirmar la ausencia: el arnés no tiene señal de «mensaje procesado» (no es nuevo).
