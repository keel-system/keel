# Sonda `notification-mailer-mongo`, primera tanda (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: persistencia documental (índices vivos, unicidad condicionada, conflicto transitorio), correo con su guarda contra el doble envío, mensajería |
| Generador | `keel-spring@0.4.0` en `9a5dd641` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 14 TODO · 3 consulta · 1 generador · 1 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 121 k / 8980 k, 20 turnos, 33 min |
| Sandbox | small |

Lote `notification-mailer-mongo-20261209-2053`. Clasificado por `corrida-classifier`. En go, dotnet y nest el orquestador cerró su turno con el agente de calidad en segundo plano y `claude -p` lo mató a los 10 min: sin informe final ni laterales (arreglado en `provision-sandbox.sh`, `2accd323`).

## Lo que vio el clasificador

- **G96 (nuevo, grave):** el relay del outbox de la rama DOCUMENTAL guarda el documento entero tras reclamarlo (`outboxRepository.save(row)`). Con Kafka el envío en vuelo dura hasta `delivery.timeout.ms`; si en medio alguien escribe la fila (el `abandonOutboxEvent` del arnés en FL-OBX-002, u otra réplica que la reclama al vencer `claim-timeout-ms`), el `save` rancio pisa `attempts` o `published_at` y el evento abandonado se publica. El agente lo arregló con `updateFirst`/`findAndModify` y lo declaró en `generator-gaps.yaml` (ciclo culprit:code en FL-OBX-002). La relacional relee la fila; nest, dotnet y go actualizan con `$inc`.
- G93, G94 y G95 confirmados; el Reply-To fijo (`replyTo = null`).
- **Hueco del diseño:** `TemplateVariableDto.templateId`. FL-TPL-001 Then 2 dice «los campos de TemplateVariable y ninguno más», pero desde G48 (2026-12-06) el DTO de una hija lleva siempre el id de su raíz y el `openapi.yaml` derivado lo pone requerido. El careo es anterior a G48. El agente le puso `@JsonIgnore` (sellado y declarado), con lo que el servidor contradice su contrato.
- `design-gaps.yaml`: el n.º 1 es el mismo; el n.º 2 (`uk_notifications_natural` sin error) lo decide la regla de `requestNotification`, empujado por la nota «repórtalo como designGap» de keel-spring (`naturalKeyConflict`); el n.º 3 lo resuelve el cliente `test-m2m-bad-aud` del arnés.
