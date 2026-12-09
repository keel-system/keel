# Control de G73 sobre la sonda `stock-reservation-events` (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G73 y vuelve a mirar G70, G71 y G72 sobre la misma matriz |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `caa173e2` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 259 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 7 TODO · 2 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 32 k de salida / 1768 k de entrada+caché, 16 turnos |

Lote `stock-reservation-events-20261209-0943`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0943/dotnet-rabbitmq/`. Clasificado por `corrida-classifier`.

## G73, medido

`InventoryEventsListener.Process(..., tryRecordFirst: true)` repite el despacho ante la `ConflictException` de `CONCURRENT_MODIFICATION`, hasta 3 veces. En el control anterior ese recuento se perdía ante un conflicto de versión.

G70 y G72 siguen cerrados: G72 no se ejerce con el diseño en `false`. En spring, G71 también.

## designGaps

Ninguno.
