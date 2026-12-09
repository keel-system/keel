# Sonda `product-catalog` (dotnet-postgresql), primera tanda

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: lotes (2.30, síncrono y asíncrono), orden del cliente (`sortable`, 2.32) y guarda del agregado (`checks`, 2.31) |
| Diseño | `product-catalog` v1.2.0 (fixture de keel-system en keel-probes; relacional, sin mensajería) |
| Stack | `postgresql · keycloak`, de `probes/product-catalog/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `121472ea` |
| Modelo del agente | `claude-sonnet-5-5` (también los subagentes, por `modelUsage`) |
| Diseño listo al generar | sí (13/13, `check` sin avisos) |
| Matriz final | **36/36 OK** |
| Huella del agente | 273 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 en el código; candidatos de nota G75 y G76, comunes a los cuatro |
| Agujeros de la puerta | `sortable` sin escenario y sin aviso (G77) |
| Convertidos en id | pendiente |
| Tokens | 38 k de salida / 1535 k de entrada+caché, 13 turnos |

Lote `product-catalog-20261209-1119`. Triage y proyecto en
`D:/keel-eval/cloud-runs/product-catalog-20261209-1119/dotnet-postgresql/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

Duplica el check del precio en `Activate()` (`Product.cs:49-51`): el 422 de FL-PRD-007-D sale del código del agente y la guarda del `Save` queda sin medir (G75).

Comunes a la tanda:
- **G75:** la nota de `activateProduct` dice «no repitas la guarda» y a la vez «lanzar PRODUCT_PRICE_NOT_POSITIVE» (el `code` es el `error` de un check de la raíz), y el TODO de la entidad pide «que valide la regla del diseño». Tres de cuatro agentes duplicaron el check.
- **G76:** la nota de la guarda depende de `entityFromOperationName`: `importProducts` la lleva e `importCatalog` no, en los cuatro.
- **G77:** ningún escenario manda `?sort=`; no hay `CHK-SCEN-SORTABLE-UNCOVERED`.

## designGaps

Ninguno.
