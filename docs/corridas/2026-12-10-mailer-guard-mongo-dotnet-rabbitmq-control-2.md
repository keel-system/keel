# Control de G101-G104 sobre la sonda corta `mailer-guard-mongo` (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control de G101-G104 (y de G93-G100), con FL-TPL-001 corregido (`templateId`) |
| Generador | `keel-dotnet@0.3.0` en `d0fbf597` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 347 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 15 TODO · 2 consulta · 0 generador en lo reescrito, más G106 en una nota de build · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 86 k / 4538 k, 22 turnos, 20.7 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0153`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G93, G94, G95, G98, G102, G103 y G104 se sostienen; la prueba afirma `templateId` en cada variable.
- **G106 (nuevo, los cuatro, en lo neutral):** la nota de la factory de `TemplateVariable`, una entidad interna, decía «que aplique los invariantes» aunque su `EnsureInvariants()` lo llama el de la raíz en el save. Es G78 en las hijas: `guardsInvariants` solo se calculaba para las raíces. El agente no la siguió.
- Hueco de la SONDA, no del generador: al recortarla a 15 escenarios quedaron citados FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003, que no tienen bloque (`validation-scenarios.md:116, 163, 237, 404-407, 528`), y `flow-review.yaml` conserva sus sellos. `--ready` no lo caza.
