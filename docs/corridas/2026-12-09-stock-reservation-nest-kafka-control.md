# Control de G82-G84 sobre la sonda `stock-reservation` (nest-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G82 (la marca de espera), G83 (el conflicto en el barrido) y G84 (el sondeo de SQS de keel-dotnet) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`; relacional, con mensajería y clientes HTTP) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `36505ac0` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 283 archivos registrados por `build`, 0 adoptados, **11 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 10 con hueco |
| Clasificación de la huella | 10 TODO · 1 consulta · 1 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | G85 |
| Agujeros de la puerta | 0 |
| Convertidos en id | G85 |
| Tokens | 46 k de salida / 2781 k de entrada+caché, 20 turnos |

Lote `stock-reservation-20261209-1617`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-20261209-1617/nest-kafka/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G82 cumplido (`reservation.ts:62`). G83: la nota nombraba `OptimisticLockConflict`/`WriteConflictExhausted`, de infraestructura, que la regla de arquitectura no deja importar; el agente comparó `error.name`, y además el `save` del barrido traduce el conflicto a `ConflictException` (G85).

Candidato común, sin G: el TODO de la factory propone la hora del sistema para `createdAt`, el `since` del plazo, mientras el rechazo tardío compara con el reloj inyectable.

## designGaps

Ninguno.
