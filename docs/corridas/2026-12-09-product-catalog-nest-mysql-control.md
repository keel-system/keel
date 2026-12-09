# Control de G75-G77 sobre la sonda `product-catalog` (nest-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G75 (la nota de la guarda), G76 (la nota por el repositorio, no por el nombre) y G77 (el escenario de `?sort=`) |
| Diseño | `product-catalog` v1.2.0 con FL-PRD-005-D (keel-probes `009d173`; relacional, sin mensajería) |
| Stack | `mysql · keycloak`, de `probes/product-catalog/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `7798d6d7` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (el valor por defecto; verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **37/37 OK** |
| Huella del agente | 244 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 35 k de salida / 1367 k de entrada+caché, 13 turnos |

Lote `product-catalog-20261209-1158`. Triage y proyecto en
`D:/keel-eval/cloud-runs/product-catalog-20261209-1158/nest-mysql/`. Clasificado por `corrida-classifier`.

## G75-G77, medidos

- **G75:** el agente no añade ninguna comprobación del precio (diff build → agente); en la primera tanda la duplicaban tres de cuatro.
- **G76:** el TODO de build de `importCatalog` lleva la nota de la guarda.
- **G77:** FL-PRD-005-D afirma el orden pedido y el 400 de `?sort=apiToken`, con el orden resuelto por código de build.

`activate()` solo llama a `transitionTo`; FL-PRD-005-D en `product-listing.test.ts:70-77`. El clasificador vio que el TODO de la factory sigue diciendo «que aplique los invariantes» (candidato, sin efecto).

## designGaps

Ninguno.
