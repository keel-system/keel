# Control de G101-G104 sobre la sonda corta `mailer-guard-mongo` (nest-snssqs)

| Etiqueta | Valor |
|---|---|
| Papel | control de G101-G104 (y de G93-G100), con FL-TPL-001 corregido (`templateId`) |
| Generador | `keel-nest@0.3.0` en `d0fbf597` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 321 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 15 TODO · 2 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 70 k / 3921 k, 18 turnos, 11.2 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0153`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G93, G94, G95, G98, G102, G103 y G104 se sostienen.
- designGap indebido del agente: la Notification que se queda en `queued` ya está aceptada en `gaps.yaml:377-387`; el agente leyó el archivo con `head -40` y no llegó.
- El listener solo descarta el emisor desconocido, no la aplicación dada de baja (`use-cases.keel.yaml:226`); hoy es inalcanzable, porque ninguna operación da de baja una aplicación.
- Candidato débil repetido: las pruebas esperan con `sleep` en vez de `fireTimer`.
- Hueco de la SONDA, no del generador: al recortarla a 15 escenarios quedaron citados FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003, que no tienen bloque (`validation-scenarios.md:116, 163, 237, 404-407, 528`), y `flow-review.yaml` conserva sus sellos. `--ready` no lo caza.
