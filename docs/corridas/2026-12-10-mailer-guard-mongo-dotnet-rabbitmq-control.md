# Control de G93-G100 sobre la sonda corta `mailer-guard-mongo` (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control de G93-G100 sobre la sonda CORTA (15 escenarios de los 23 de notification-mailer-mongo) |
| Generador | `keel-dotnet@0.3.0` en `c16d7a07` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso y en `modelUsage`); `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` |
| Matriz final | 15/15 OK (quitando `templateId`, declarado) |
| Clasificación de la huella | 15 TODO · 2 consulta · 0 generador · 1 diseño (3 sellados) · 0 puerta |
| Tokens (salida / entrada+caché) | 82 k / 4822 k, 21 turnos |

Lote `mailer-guard-mongo-20261209-2328`. Clasificado por `corrida-classifier`. Hueco del diseño común: FL-TPL-001 dice que la variable de plantilla lleva sus campos «y ninguno más», y desde G48 el DTO de una hija lleva el id de su raíz (el resello del careo lo justificaba con que ningún generador lo emitía, y dejó de ser cierto).

## Lo que vio el clasificador

- G93, G94, G95 y G98 se sostienen.
- El agente de código quitó `templateId` del DTO, del mapper y de `docs/openapi.yaml` sin declararlo; la puerta de la huella lo cazó y el agente de calidad, que esta vez SÍ informó (G de la herramienta, `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`), lo declaró en `generator-gaps.yaml`. Es el hueco del diseño conocido, no del generador.
