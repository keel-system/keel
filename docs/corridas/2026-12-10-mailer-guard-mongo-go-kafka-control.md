# Control de G93-G100 sobre la sonda corta `mailer-guard-mongo` (go-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G93-G100 sobre la sonda CORTA (15 escenarios de los 23 de notification-mailer-mongo) |
| Generador | `keel-go@0.3.0` en `c16d7a07` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso y en `modelUsage`); `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` |
| Matriz final | 12/15 KO (FL-APP-001, FL-TPL-001, FL-TPL-010: `templateId`) |
| Clasificación de la huella | 11 TODO · 5 consulta · 2 generador · 1 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 80 k / 5128 k, 15 turnos |

Lote `mailer-guard-mongo-20261209-2328`. Clasificado por `corrida-classifier`. Hueco del diseño común: FL-TPL-001 dice que la variable de plantilla lleva sus campos «y ninguno más», y desde G48 el DTO de una hija lleva el id de su raíz (el resello del careo lo justificaba con que ningún generador lo emitía, y dejó de ser cierto).

## Lo que vio el clasificador

- G93, G94, G95, G97, G98, G99 (`go.mod` sin el pin, fuera de la huella) y G100 (los `_queries.go` salen `withHoles`) se sostienen.
- **G103 (nuevo, GRAVE, los cuatro):** el puerto del renderizador define la clave de la caché de plantillas como «clave y versión»; el agente la compuso sin la aplicación, y dos inquilinos con `order-shipped/es` v1 comparten entrada: el correo de uno sale con la plantilla del otro. Los otros tres agentes acertaron por su cuenta; la frase está en los cuatro `mail.js`.
- **G104 (nuevo, los cuatro):** `docs/openapi.yaml` pierde las cotas de un value object compuesto (`openapi.js`, `composite` con `input: false`); el servidor sí las aplica.
- FL-APP-001 cae porque la prueba compara el cuerpo entero (su Then solo pide el 201 y el `applicationId`): a la letra sería OK.
