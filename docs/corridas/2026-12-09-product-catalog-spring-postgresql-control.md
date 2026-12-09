# Control de G75-G77 sobre la sonda `product-catalog` (spring-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G75 (la nota de la guarda), G76 (la nota por el repositorio, no por el nombre) y G77 (el escenario de `?sort=`) |
| Diseño | `product-catalog` v1.2.0 con FL-PRD-005-D (keel-probes `009d173`; relacional, sin mensajería) |
| Stack | `postgresql · keycloak`, de `probes/product-catalog/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `7798d6d7` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (el valor por defecto; verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **37/37 OK** |
| Huella del agente | 269 archivos registrados por `build`, 0 adoptados, **8 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 8 con hueco |
| Clasificación de la huella | 8 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 37 k de salida / 2064 k de entrada+caché, 12 turnos |

Lote `product-catalog-20261209-1158`. Triage y proyecto en
`D:/keel-eval/cloud-runs/product-catalog-20261209-1158/spring-postgresql/`. Clasificado por `corrida-classifier`.

## G75-G77, medidos

- **G75:** el agente no añade ninguna comprobación del precio (diff build → agente); en la primera tanda la duplicaban tres de cuatro.
- **G76:** el TODO de build de `importCatalog` lleva la nota de la guarda.
- **G77:** FL-PRD-005-D afirma el orden pedido y el 400 de `?sort=apiToken`, con el orden resuelto por código de build.

`activate()` solo comprueba el draft; el 422 lo lanza `ensureInvariants()` desde el save (`Product.java:120`). FL-PRD-005-D en `ProductQueryFlowIT.java:94-106`.

## designGaps

Ninguno.
