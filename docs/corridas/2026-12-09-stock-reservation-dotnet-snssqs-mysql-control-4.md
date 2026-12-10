# Cuarto control (G91, G92) sobre la sonda `stock-reservation` (dotnet-snssqs-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | cuarto control: mide G91 (los sondeos huérfanos de SQS al parar la réplica) y G92 (el gate de plazos que nadie ejecutaba) |
| Generador | `keel-dotnet@0.3.0` en `def821a3` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Puerta de la huella | sin `generator-gaps.yaml` ni `design-gaps.yaml`; `audit.red` vacío |
| Clasificación de la huella | 11 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del generador | 0 |
| Tokens (salida / entrada+caché) | 48 k / 2702 k, 15 turnos |

Lote `stock-reservation-20261209-2018`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G91: `Support/Messaging.cs` intacto, la espera de 11 s está en `ReplicaServer.Stop()` y tras los FL-CLU-* las entregas llegan en 6-11 s (antes, 30 s). Ningún `Eventually` subido para tapar un rojo: 23/23 a la primera. G92: `deadlines: OK`. Control limpio.
