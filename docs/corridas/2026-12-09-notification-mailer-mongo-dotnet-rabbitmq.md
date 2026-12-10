# Sonda `notification-mailer-mongo`, primera tanda (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: persistencia documental (índices vivos, unicidad condicionada, conflicto transitorio), correo con su guarda contra el doble envío, mensajería |
| Generador | `keel-dotnet@0.3.0` en `9a5dd641` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 11 TODO · 3 consulta · 2 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 77 k / 5018 k, 13 turnos, 10 min |
| Sandbox | small |

Lote `notification-mailer-mongo-20261209-2053`. Clasificado por `corrida-classifier`. En go, dotnet y nest el orquestador cerró su turno con el agente de calidad en segundo plano y `claude -p` lo mató a los 10 min: sin informe final ni laterales (arreglado en `provision-sandbox.sh`, `2accd323`).

## Lo que vio el clasificador

- **G93** (H2 del clasificador): el TODO de `Notification` pedía «método semántico QUEUED → SENDING», que ya aplica `ClaimForSendAcceptedNotification`; el agente no lo escribió y lo explicó. Causa en keel-core: `stateClaimsOf` solo leía `operation.claim[]` y `attachClaimedTransitions` corría antes de `classifyGuardClaims`.
- **G94** (H1): la nota mandaba «lanzar IdempotencyKeyReusedError / IdempotencyKeyInProgressError / ConcurrentModificationError», que produce el mecanismo; `producedErrors` no reconocía esas fuentes. El agente eligió bien.
- Índices vivos verificados por el agente de calidad antes de que `claude -p` lo cortara.
