# Control de G74 sobre la sonda `stock-reservation-events` (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G74 (`expireIdempotencyKey` en el arnés) sobre la misma matriz |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-spring@0.1.6` en `34b8f5a1` |
| Modelo del agente | `claude-sonnet-5-5` (también los subagentes, por `modelUsage`) |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 250 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 7 con hueco |
| Clasificación de la huella | 7 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 37 k de salida / 2147 k de entrada+caché, 12 turnos |

Lote `stock-reservation-events-20261209-1049`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-1049/spring-kafka/`. Clasificado por `corrida-classifier`.

## G74, medido

`ReservationCreationFlowIT.java:130` llama a `expireIdempotencyKey(keyK1)` tras las peticiones que registraron `keyK1`; ningún `*FlowIT` del agente escribe SQL.

G70-G73 siguen cerrados.

## designGaps

Ninguno.
