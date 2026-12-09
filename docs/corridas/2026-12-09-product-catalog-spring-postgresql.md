# Sonda `product-catalog` (spring-postgresql), primera tanda

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: lotes (2.30, síncrono y asíncrono), orden del cliente (`sortable`, 2.32) y guarda del agregado (`checks`, 2.31) |
| Diseño | `product-catalog` v1.2.0 (fixture de keel-system en keel-probes; relacional, sin mensajería) |
| Stack | `postgresql · keycloak`, de `probes/product-catalog/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `121472ea` |
| Modelo del agente | `claude-sonnet-5-5` (también los subagentes, por `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **36/36 OK** |
| Huella del agente | 269 archivos registrados por `build`, 0 adoptados, **8 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 8 con hueco |
| Clasificación de la huella | 8 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 en el código; candidatos de nota G75 y G76, comunes a los cuatro |
| Agujeros de la puerta | `sortable` sin escenario y sin aviso (G77) |
| Convertidos en id | pendiente |
| Tokens | 34 k de salida / 1636 k de entrada+caché, 13 turnos |

Lote `product-catalog-20261209-1119`. Triage y proyecto en
`D:/keel-eval/cloud-runs/product-catalog-20261209-1119/spring-postgresql/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

No duplica el check del precio: `activate()` es solo la transición y el 422 sale de `ensureInvariants()` en el `save`. El agente escribió `awaitJob` sobre el `await` del arnés para sondear el trabajo del lote asíncrono (segunda evidencia de que falta ese helper).

Comunes a la tanda:
- **G75:** la nota de `activateProduct` dice «no repitas la guarda» y a la vez «lanzar PRODUCT_PRICE_NOT_POSITIVE» (el `code` es el `error` de un check de la raíz), y el TODO de la entidad pide «que valide la regla del diseño». Tres de cuatro agentes duplicaron el check.
- **G76:** la nota de la guarda depende de `entityFromOperationName`: `importProducts` la lleva e `importCatalog` no, en los cuatro.
- **G77:** ningún escenario manda `?sort=`; no hay `CHK-SCEN-SORTABLE-UNCOVERED`.

## designGaps

Ninguno.
