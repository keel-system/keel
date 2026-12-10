# Sonda `title-search`: control de G118 y G119 (spring-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G118 (la lista readonly del filtro en keel-nest) y G119 (la collation de un filtro exacto) |
| Generador | `keel-spring@0.4.0` en `b96ce140` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 16/16 OK |
| Huella del agente | 3 reescritos de 170; `audit` sin nada sin declarar |
| Clasificación de la huella | 3 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 16 k / 1224 k, 13 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `title-search-20261210-1559` (sonda en keel-probes `9b06948`, con FL-TTL-001-N). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Control de G118 y G119. Los cuatro agentes solo llaman al finder: nadie filtra, ordena ni pagina en memoria. En keel-nest la llamada pasa `statuses: query.statuses` tal cual, sin la copia de la primera tanda; la copia la hace el adaptador de build (`In([...filter.statuses])`).
- G119 en lo emitido: `series` (el filtro exacto de `notSeries`) y las cuatro sombras `*_normalized` llevan la collation binaria en los cuatro. Es `collate "C"` en PostgreSQL y `utf8mb4_bin` en MySQL, en el mapeo y en la baseline o migración. `name` y `author` la llevan por el orden. `summary` no la lleva, porque solo se compara por su sombra.
- FL-TTL-001-N (`notSeries=naturaleza` deja los cinco títulos) sale en verde en los cuatro. Discrimina en MySQL (nest y go); en PostgreSQL el motor ya compara exacto. Las pruebas afirman el total y los cinco nombres en orden.
- Ningún hueco nuevo del generador ni del diseño, y nada rodeado dentro de un TODO.
