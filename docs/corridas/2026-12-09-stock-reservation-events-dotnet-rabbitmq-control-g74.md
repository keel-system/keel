# Control de G74 sobre la sonda `stock-reservation-events` (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G74 (`expireIdempotencyKey` en el arnés) sobre la misma matriz |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `34b8f5a1` |
| Modelo del agente | `claude-sonnet-5-5` (también los subagentes, por `modelUsage`) |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 259 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 32 k de salida / 1669 k de entrada+caché, 13 turnos |

Lote `stock-reservation-events-20261209-1049`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-1049/dotnet-rabbitmq/`. Clasificado por `corrida-classifier`.

## G74, medido

`ReservationCreationFlow.cs:105` llama a `ExpireIdempotencyKey(k1)`; en el control anterior el agente de dotnet escribió el UPDATE sin `WHERE`.

G70-G73 siguen cerrados.

## designGaps

Ninguno.
