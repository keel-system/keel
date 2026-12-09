# Control de G73 sobre la sonda `stock-reservation-events` (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G73 y vuelve a mirar G70, G71 y G72 sobre la misma matriz |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `caa173e2` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 250 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 7 con hueco |
| Clasificación de la huella | 6 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 1 en `design-gaps.yaml`, descartado como hueco: el 400 de las cotas de `createReservation` ya lo fija el diseño y lo emite build; propone un escenario con id propio (`validation-bounds-unnamed`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 35 k de salida / 2470 k de entrada+caché, 14 turnos |

Lote `stock-reservation-events-20261209-0943`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0943/spring-kafka/`. Clasificado por `corrida-classifier`.

## G73, medido

`StockCountAdjustedListener` hace `tryRecord` y después `dispatchWithRetry`, con 3 intentos ante `OptimisticLockingFailureException`. En el control anterior ese recuento se perdía ante un conflicto de versión.

G70 y G72 siguen cerrados: G72 no se ejerce con el diseño en `false`. En spring, G71 también.

## designGaps

- `validation-bounds-unnamed` — los 400 de las cotas de entrada de createReservation se afirman dentro de FL-RES-001, sin escenario propio (no es hueco: el diseño los fija)
