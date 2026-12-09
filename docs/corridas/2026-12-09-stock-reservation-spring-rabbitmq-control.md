# Control de G82-G84 sobre la sonda `stock-reservation` (spring-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G82 (la marca de espera), G83 (el conflicto en el barrido) y G84 (el sondeo de SQS de keel-dotnet) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`; relacional, con mensajería y clientes HTTP) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `36505ac0` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 302 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 9 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 1 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | G85 |
| Agujeros de la puerta | 0 |
| Convertidos en id | G85 |
| Tokens | 62 k de salida / 3959 k de entrada+caché, 12 turnos |

Lote `stock-reservation-20261209-1617`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-20261209-1617/spring-rabbitmq/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G82 cumplido (`Reservation.java:116`). G83 seguido al pie de la letra, pero la nota nombraba `OptimisticLockingFailureException` y el `save` del barrido, que abre su transacción, la traduce a `ConflictException` `CONCURRENT_MODIFICATION`: la captura de `ReconcileReservationsCommandHandler.java:34` es una rama muerta, y `application` importa Spring (G85).

Candidato común, sin G: el TODO de la factory propone la hora del sistema para `createdAt`, el `since` del plazo, mientras el rechazo tardío compara con el reloj inyectable.

## designGaps

Ninguno.
