# Sonda `title-search`: la búsqueda (go-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda corta de la búsqueda (DSL 2.32: `search`, `in`, `ne`, `sortable`, página vacía, unicidad plegada) |
| Generador | `keel-go@0.3.0` en `59a80e1a` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 4 reescritos de 146; `audit` sin nada sin declarar |
| Clasificación de la huella | 4 TODO (uno ampliado) · 0 consulta · 0 generador en lo reescrito (G119 latente en MySQL) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 16 k / 947 k, 17 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `title-search-20261210-1438`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- La búsqueda la hace el código de build en los cuatro: la búsqueda libre como un OR de `contains` sobre las sombras plegadas, `in`, `ne` con el nulo (`IS NULL OR <>`), `lte`, el orden con la lista blanca de `sortable` y el id como desempate, y `LIMIT/OFFSET`. La lectura de `?sort=` y de la lista va en el borde. Los handlers solo llaman al finder: nadie filtra, ordena ni pagina en memoria. El contrato se cumple en el código emitido: la lista vacía es 400, un `?sort=` fuera de `sortable` es 400, la página fuera de rango es la vacía, las columnas ordenables llevan collation binaria (`"C"` y `utf8mb4_bin`) y la unicidad de `catalogCode` va sobre la sombra plegada. Las pruebas comparan el orden exacto, posición a posición, y no solo el conjunto. El recuento de G117 da 15.
- **Candidato G118 (keel-nest, nota del handler)**: para un input `op: in` la nota propone `statuses: query.statuses`, pero el mensaje lleva la lista `readonly` y el puerto la espera mutable (`TitleStatus[] | null`), así que con TypeScript strict no compila. El agente lo rodeó con `[...query.statuses]`.
- **Candidato G119 (keel-core y los cuatro, MySQL, sin medir)**: un filtro de texto exacto (`eq`, `ne` o `in` con `compare: exact`) sobre una columna que no es única ni ordenable deja la columna con la collation por defecto del motor (`utf8mb4_0900_ai_ci`), que ignora mayúsculas y acentos. `notSeries=naturaleza` excluiría «Naturaleza», y el contrato dice que `ne` es la desigualdad exacta. `collectEntities` (`keel-core/gen/model.js`) solo da la collation sensible a las columnas únicas y exactas, y `orderCollations`, a las ordenables. Ningún escenario lo pide: «Naturaleza» casa letra a letra. Pariente ya anotado: la sombra de un `compare: ignore-case` (que sí distingue acentos) también se queda en `ai_ci` (`keel-go/src/lib/engine-support.js`, «hallazgo neutral sin arreglar»).
- Menores: keel-dotnet y keel-go no emiten la conversión de `Page` a `PagedResponse` (keel-spring tiene `PagedResponse.from`), y el agente copia cinco campos a mano en cada query paginada.
