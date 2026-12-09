# Control de la sonda `stock-reservation-events` con keel-spring (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G70, G71 y G72 sobre la misma matriz que la primera tanda |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`, `retryNotFound: false`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `2fdd473c` |
| Modelo del agente | `claude-sonnet-5-5` (otra cuenta de Claude desde este lote) |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 250 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 7 con hueco |
| Clasificación de la huella | 6 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 1 que no se ve en la huella: G73 (común a los cuatro) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 32 k de salida / 1855 k de entrada+caché, 13 turnos |
| Sandbox | small, pico 1,8 GB |

Lote `stock-reservation-events-20261209-0900`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0900/spring-kafka/`. Clasificado por `corrida-classifier`.

## Los arreglos, medidos

- **G70:** `StockReservedListener` y `StockRejectedListener` toman `InvalidStateTransitionException` como la carrera y vuelven a despachar ante `OptimisticLockingFailureException` hasta 3 veces.
- **G71:** `NoteStockCountCommandHandler` trae ya el repositorio de build; el agente solo llenó el cuerpo.
- **G72:** sin `design-gaps.yaml`.

`noteStockCount` cuenta como consulta: su efecto (`lastCountedQuantity`, `adjustmentCount + 1`) solo está en la prosa de `domain.keel.yaml`.

## G73 (abierto por este control): `tryrecord-version-conflict-lost`

`noteStockCount` no transiciona y su suscripción (StockCountAdjusted) va con `tryRecord`: marca el mensaje y despacha.
- Si choca por versión con un StockReserved o un StockRejected del mismo pedido, el recuento se pierde sin error: el mensaje ya está marcado y la reentrega no lo salva.
- La nota de redespacho de G70 solo sale con `triggerRaces`, que exige transiciones.
- Lo señalaron los cuatro clasificadores; común a los cuatro generadores. El usuario decidió abrirlo y arreglarlo (2026-12-09).

## designGaps

Ninguno.
