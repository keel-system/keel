# Corrida de la sonda `stock-reservation-events` con keel-nest (nest-snssqs-mysql, primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `412f6c1`; DSL 2.33, relacional, con mensajería) |
| Stack | `mysql · snssqs · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `01c47847` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 232 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 1 puerta |
| Huecos del diseño | 1 en `design-gaps.yaml` (`retry-not-found-shared-destination`) |
| Huecos del generador | 1 que no reportó el agente: G70 (con su variante `tryrecord-optimistic-loss`) |
| Agujeros de la puerta | 1 (`retry-not-found-shared-destination`: el careo y `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` no vieron la contradicción) |
| Convertidos en id | ninguno todavía (G72 lo convertirá) |
| Tokens | 35 k de salida / 2042 k de entrada+caché, 21 turnos |
| Sandbox | small, pico 1,3 GB |

Lote `stock-reservation-events-20261209-0713` (cuatro corridas a la vez, en diagonal por broker), antes con `--setup-only`.
Triage y proyecto en `D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0713/nest-snssqs-mysql/`. Clasificado por `corrida-classifier`.
Los reescritos son los TODO de build: entidad, handlers, `broker-bindings`/listeners y, salvo spring, la sección de despliegue
del README.

## Huecos del generador

- **G70 `race-conflict-as-resolved`:**
  - La nota de los mensajes StockReserved y StockRejected dice «Se rechaza de DOS formas y las dos son esta carrera: InvalidStateTransitionException … y el 409 de concurrencia; trátalas juntas».
  - El agente captura `InvalidStateTransitionException || OptimisticLockConflict` y hace `guard.record`.
  - El fallo: un conflicto de versión con un StockCountAdjusted concurrente deja la transición legal, pero el mensaje se marca procesado y se pierde. El mediator no reintenta `OptimisticLockConflict`.
- **G70, variante `tryrecord-optimistic-loss`:**
  - El listener de StockCountAdjusted marca con `tryRecord` antes de despachar.
  - Si `noteStockCount` choca con el bloqueo optimista, SQS reentrega, `tryRecord` devuelve false y el recuento se pierde.
  - `gaps.yaml` (clase 4) dice «el perdedor se reintenta: ninguno se pierde».

## SNS/SQS sí cumple `retryNotFound`

Cada suscripción tiene su cola, así que `retriesNotFound: true` llega al código y el agente lo siguió: su prueba espera 90 s a la DLQ. El mismo diseño se comporta distinto por broker.

## `retry-not-found-shared-destination` (decidido por el usuario: descarte sin reintentar)

`messaging.keel.yaml` declara `retryNotFound: true` en StockReserved y StockRejected, mientras que `gaps.yaml` (clase 7),
`decisions.yaml` §3.5 y FL-RES-004 Then 3 dicen que el `RESERVATION_NOT_FOUND` va al descarte sin reintentar.
- **Diseño:** la sonda pasa a `retryNotFound: false`.
- **Puerta:** `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` no ve que un destino compartido con una suscripción `tryRecord` lo hace imposible.
- **Build:** descarta el `true` sin avisar (G72).

## designGaps

- `retry-not-found-shared-destination` — retryNotFound: true en YAML frente al descarte sin reintento de gaps.yaml, decisions.yaml y FL-RES-004; decidido: descarte sin reintentar
