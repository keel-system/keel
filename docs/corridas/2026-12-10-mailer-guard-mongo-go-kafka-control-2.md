# Control de G101-G104 sobre la sonda corta `mailer-guard-mongo` (go-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G101-G104 (y de G93-G100), con FL-TPL-001 corregido (`templateId`) |
| Generador | `keel-go@0.3.0` en `d0fbf597` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 309 (16 con hueco, 1 ampliado); `audit` sin nada sin declarar |
| Clasificación de la huella | 16 TODO · 1 consulta · 1 generador (G105, cosmético) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 81 k / 4680 k, 21 turnos, 11.4 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0153`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G93, G94, G95, G97, G98, G99, G100, G102, G103 y G104 se sostienen. G103: el agente pasa el id de la versión como clave de la caché.
- **G105 (nuevo, cosmético, solo keel-go):** la nota del Reply-To fijo iba pegada a la frase anterior («…ver la skill keel-go-mail Reply-To: es fijo…»). En los otros tres es otra línea.
- Candidatos para arbitrar: la precedencia entre dos unicidades en `registerApplication`, la misma que en spring, y el envío marcado `failed` por un error de base al componer.
- Hueco de la SONDA, no del generador: al recortarla a 15 escenarios quedaron citados FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003, que no tienen bloque (`validation-scenarios.md:116, 163, 237, 404-407, 528`), y `flow-review.yaml` conserva sus sellos. `--ready` no lo caza.
