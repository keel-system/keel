# Control de G93-G100 sobre la sonda corta `mailer-guard-mongo` (nest-snssqs)

| Etiqueta | Valor |
|---|---|
| Papel | control de G93-G100 sobre la sonda CORTA (15 escenarios de los 23 de notification-mailer-mongo) |
| Generador | `keel-nest@0.3.0` en `c16d7a07` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso y en `modelUsage`); `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` |
| Matriz final | 14/15 KO (FL-TPL-001: `templateId`) |
| Clasificación de la huella | 14 TODO · 2 consulta · 0 generador · 1 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 72 k / 4993 k, 16 turnos |

Lote `mailer-guard-mongo-20261209-2328`. Clasificado por `corrida-classifier`. Hueco del diseño común: FL-TPL-001 dice que la variable de plantilla lleva sus campos «y ninguno más», y desde G48 el DTO de una hija lleva el id de su raíz (el resello del careo lo justificaba con que ningún generador lo emitía, y dejó de ser cierto).

## Lo que vio el clasificador

- G93, G94, G95 y G98 se sostienen.
- Sin huecos nuevos del generador. Candidatos débiles: las pruebas esperan 65 y 130 s en vez de `fireTimer` (lo empuja la frase del diseño «ningún escenario acorta el cron», y la convención de pruebas de los cuatro no lo presenta en su tabla de helpers); el diseño no declara `dispatches` del barrido a `sendAcceptedNotification`.
- El agente paró con `culprit: design` (el `templateId`).
