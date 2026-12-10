# Control de G93-G100 sobre la sonda corta `mailer-guard-mongo` (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G93-G100 sobre la sonda CORTA (15 escenarios de los 23 de notification-mailer-mongo) |
| Generador | `keel-spring@0.4.0` en `c16d7a07` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso y en `modelUsage`); `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` |
| Matriz final | 13/15 KO (FL-TPL-001 y FL-TPL-010: `templateId`) |
| Clasificación de la huella | 11 TODO · 5 consulta · 1 generador · 1 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 92 k / 5992 k, 15 turnos |

Lote `mailer-guard-mongo-20261209-2328`. Clasificado por `corrida-classifier`. Hueco del diseño común: FL-TPL-001 dice que la variable de plantilla lleva sus campos «y ninguno más», y desde G48 el DTO de una hija lleva el id de su raíz (el resello del careo lo justificaba con que ningún generador lo emitía, y dejó de ser cierto).

## Lo que vio el clasificador

- G93, G94, G95, G96 y G98 se sostienen: sin método QUEUED→SENDING, sin lanzar los desenlaces del mecanismo, la carrera perdida sin error, el relay documental intacto y sin Reply-To en el mensaje.
- **G101 (nuevo):** la nota de `acceptNotificationRequest` («repórtalo como designGap», `naturalKeyConflict` de keel-spring) contradice la puerta y al propio `PersistenceErrors`, que dan por bueno el canónico de la clave natural sin error declarado; el agente lo reportó en `design-gaps.yaml`.
- **G102 (nuevo, los cuatro):** el TTL de la idempotencia de petición (`86400`) acaba como literal en el handler de los cuatro agentes: build da el scope pero no el TTL.
- El agente paró en la fase 2b con `culprit: design` (el `templateId`), sin calidad ni informe.
