# Control de la sonda `stock-reservation-events` con keel-dotnet (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G70, G71 y G72 sobre la misma matriz que la primera tanda |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`, `retryNotFound: false`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `2fdd473c` |
| Modelo del agente | `claude-sonnet-5-5` (otra cuenta de Claude desde este lote) |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 259 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 8 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 1 que no se ve en la huella: G73 (común a los cuatro) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 30 k de salida / 1551 k de entrada+caché, 13 turnos |
| Sandbox | small, pico 1,1 GB |

Lote `stock-reservation-events-20261209-0900`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0900/dotnet-rabbitmq/`. Clasificado por `corrida-classifier`.

## Los arreglos, medidos

- **G70:** `DispatchRacing` en `InventoryEventsListener`. `InvalidStateTransitionException` es la carrera; la `ConflictException` con `CONCURRENT_MODIFICATION` se vuelve a despachar hasta `MaxConflictAttempts = 3`.
- **G72:** `RetriesNotFound = false` en la cola compartida, coherente con el diseño.

## Observaciones (no son huecos)

- FL-RES-001-D envejece la clave con un `UPDATE idempotency_record …` sin `WHERE`: el arnés no tiene un helper como `ageDeletion` para envejecer una clave. Candidato si se repite en otras corridas.
- El TODO de la factory pide aplicar los invariantes, cosa que desde DSL 2.31 hace el save; `Create` los repite. Inocuo, pero el texto está desfasado.

## G73 (abierto por este control): `tryrecord-version-conflict-lost`

`noteStockCount` no transiciona y su suscripción (StockCountAdjusted) va con `tryRecord`: marca el mensaje y despacha.
- Si choca por versión con un StockReserved o un StockRejected del mismo pedido, el recuento se pierde sin error: el mensaje ya está marcado y la reentrega no lo salva.
- La nota de redespacho de G70 solo sale con `triggerRaces`, que exige transiciones.
- Lo señalaron los cuatro clasificadores; común a los cuatro generadores. El usuario decidió abrirlo y arreglarlo (2026-12-09).

## designGaps

Ninguno.
