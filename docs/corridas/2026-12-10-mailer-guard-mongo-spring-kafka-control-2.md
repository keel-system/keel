# Control de G101-G104 sobre la sonda corta `mailer-guard-mongo` (spring-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G101-G104 (y de G93-G100), con FL-TPL-001 corregido (`templateId`) |
| Generador | `keel-spring@0.4.0` en `d0fbf597` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 16 reescritos de 333 (0 sellados, 0 reformados, 3 ampliados, 13 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 13 TODO · 3 consulta (un cambio, `findLatestBy…OrderByVersionDesc`) · 0 generador · 1 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 90 k / 6742 k, 19 turnos, 23.5 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0153`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G93, G94, G95, G96, G98, G101, G102, G103 y G104 se sostienen. G101: las notas nombran el canónico de la clave natural y no hay designGap por ella.
- designGaps: los ids citados sin bloque (hueco de la sonda) y `FL-OBX-001` paso 3 («el canal no recibió ningún mensaje» con el broker parado no es legible; el agente lo afirma con la fila del outbox retenida): hueco del diseño menor, heredado de notification-mailer-mongo.
- Candidatos para arbitrar: la precedencia entre dos unicidades en `registerApplication` (la nota dice «no hace falta comprobarlo antes» y la regla exige que gane APPLICATION_ALREADY_EXISTS; el agente comprueba antes) y el truncado del asunto en puntos de código frente a la prosa, que habla de pares sustitutos.
- Hueco de la SONDA, no del generador: al recortarla a 15 escenarios quedaron citados FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003, que no tienen bloque (`validation-scenarios.md:116, 163, 237, 404-407, 528`), y `flow-review.yaml` conserva sus sellos. `--ready` no lo caza.
