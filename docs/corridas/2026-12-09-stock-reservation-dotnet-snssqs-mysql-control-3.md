# Tercer control (G89, G90) sobre la sonda `stock-reservation` (dotnet-snssqs-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | tercer control: mide G89 (el reloj de la operación que hace nacer la entidad) y G90 (`@CreatedDate` de keel-spring) |
| Generador | `keel-dotnet@0.3.0` en `a9179f87` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 9 TODO · 1 consulta · 1 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 59 k / 3545 k, 24 turnos |

Lote `stock-reservation-20261209-1820`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G89 confirmado. `generator-gaps.yaml` declara que los consumidores de SNS/SQS tardan en reabrir su cola tras reiniciar el broker y añade 20 s en `Support/Messaging.cs`: diagnóstico falso (los tres ya sondeaban 50 s antes de publicar). La causa (G91): `ReplicaServer.Stop` mata la réplica con tres `ReceiveMessage` de sondeo largo aparcados en LocalStack; SQS entrega el mensaje siguiente a un sondeo huérfano y queda invisible los 30 s del `VisibilityTimeout` por defecto. Lo tapó subir el `Eventually` del flujo a 60 s. Inferido del `agent.jsonl`, sin medir contra LocalStack.
