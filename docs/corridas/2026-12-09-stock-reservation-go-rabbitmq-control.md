# Control de G82-G84 sobre la sonda `stock-reservation` (go-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G82 (la marca de espera), G83 (el conflicto en el barrido) y G84 (el sondeo de SQS de keel-dotnet) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`; relacional, con mensajería y clientes HTTP) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-go@0.3.0` en `36505ac0` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 273 archivos registrados por `build`, 0 adoptados, **11 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 10 con hueco |
| Clasificación de la huella | 10 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 59 k de salida / 2870 k de entrada+caché, 21 turnos |

Lote `stock-reservation-20261209-1617`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-20261209-1617/go-rabbitmq/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G82 y G83 cumplidos: el barrido salta los dos casos y el handler del plazo ya devuelve el conflicto en vez de tragárselo (la primera tanda perdía la caducidad).

Candidato común, sin G: el TODO de la factory propone la hora del sistema para `createdAt`, el `since` del plazo, mientras el rechazo tardío compara con el reloj inyectable.

## designGaps

Ninguno.
