# Control de G82-G84 sobre la sonda `stock-reservation` (dotnet-snssqs-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G82 (la marca de espera), G83 (el conflicto en el barrido) y G84 (el sondeo de SQS de keel-dotnet) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`; relacional, con mensajería y clientes HTTP) |
| Stack | `mysql · snssqs · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `36505ac0` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 312 archivos registrados por `build`, 0 adoptados, **11 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 10 con hueco |
| Clasificación de la huella | 11 TODO · 0 consulta · 1 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | G87 |
| Agujeros de la puerta | 0 |
| Convertidos en id | G87 |
| Tokens | 45 k de salida / 2646 k de entrada+caché, 15 turnos |

Lote `stock-reservation-20261209-1617`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-20261209-1617/dotnet-snssqs-mysql/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G84 confirmado: `SnsSqsConnection.cs` intacto y los tres consumidores vuelven tras el corte de LocalStack (`server.log`). G82 y G83 cumplidos. El agente rodeó en silencio `RejectFromPending` (`Reservation.cs:99-105`): la transición sin la hora lanzaba un error de programación desde `pending` también hacia un destino no declarado (G87).

Candidato común, sin G: el TODO de la factory propone la hora del sistema para `createdAt`, el `since` del plazo, mientras el rechazo tardío compara con el reloj inyectable.

## designGaps

Ninguno.
