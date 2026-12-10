# Sonda `notification-mailer-mongo`, primera tanda (go-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: persistencia documental (índices vivos, unicidad condicionada, conflicto transitorio), correo con su guarda contra el doble envío, mensajería |
| Generador | `keel-go@0.3.0` en `9a5dd641` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 13 TODO · 3 consulta · 1 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 75 k / 4741 k, 13 turnos, 11 min |
| Sandbox | small |

Lote `notification-mailer-mongo-20261209-2053`. Clasificado por `corrida-classifier`. En go, dotnet y nest el orquestador cerró su turno con el agente de calidad en segundo plano y `claude -p` lo mató a los 10 min: sin informe final ni laterales (arreglado en `provision-sandbox.sh`, `2accd323`).

## Lo que vio el clasificador

- G93 (`StartSending` muerto) y G95 confirmados.
- **G97 (nuevo):** la nota de identidad del listener dice «se resuelve 1:1» aunque el diseño declara `resolvedBy: Application.credentialKeys`; solo keel-go (`messaging.js`), los otros tres tienen la rama. El agente usó `ResolveCaller`, bien.
- **G98 (nuevo):** el Reply-To fijo del diseño: `MailMessage.ReplyTo()` dice «o nil para que se responda al remitente» pero el adaptador SMTP pone siempre `MAIL_REPLY_TO`; la nota del handler no lo dice y el agente fijó una constante muerta. Probablemente también en dotnet.
- **G99 (nuevo):** `klauspost/compress` fijado en v1.20.2 con persistencia documental aunque Kafka (franz-go) pide v1.20.3: `go mod tidy` lo sube y la vista de `go.mod` lo cuenta como sellado reescrito (los 3 «sin declarar» del audit: `go.mod` y los dos `template_queries.go`).
- **G100 (nuevo, auditoría):** `type <Raíz>Queries interface{}` en una línea: ampliarlo con una consulta de negocio cuenta como «reformado».
