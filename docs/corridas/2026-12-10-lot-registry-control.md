# Sonda `lot-registry`: control de G124 y G125 (las cuatro, MySQL)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G124 (utf8mb4_0900_bin) y G125 (la precedencia entre dos unicidades, con su regla y FL-LOT-001-G) |
| Generador | keel-spring, keel-nest y keel-dotnet 0.4.0, keel-go 0.3.0, en `3ff38a26` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 4×14/14 OK, con commit |
| Huella del agente | spring 4 de 172, nest 5 de 153, dotnet 5 de 169, go 5 de 147; `audit` sin nada sin declarar |
| Clasificación de la huella | 19 TODO legítimos (3 son el README ampliado) · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | spring 16 k / 1208 k · nest 13 k / 814 k · dotnet 16 k / 810 k · go 17 k / 935 k |
| Sandbox | small (2 CPU, 4 GB) |

Lote `lot-registry-20261210-2203` (sonda en keel-probes `2471daa`). Un solo `corrida-classifier` para las cuatro.

## Lo que vio el clasificador

- **G124**: la columna del código y la sombra del alias llevan `utf8mb4_0900_bin` en el mapeo y en la baseline de los cuatro. Los escenarios del espacio final pasan, y la comprobación previa por `findByLotCode("lote-a ")` no encuentra `lote-a`: el NO PAD vale también en la consulta del puerto.
- **G125**: los cuatro handlers de `registerLot` comprueban el código con la consulta del puerto antes de guardar (y no el alias, como pide la regla) y responden 409 `LOT_CODE_TAKEN` a la doble colisión. FL-LOT-001-G sale en verde en los cuatro.
- **G126 (arreglado después, `0658d520`)**: el `message` de esa comprobación previa lo inventaba cada agente, distinto en los cuatro y del que da la traducción de la constraint en el mismo servidor. La nota cita ahora el mensaje de la constraint.

## Por arbitrar

- En keel-nest y keel-dotnet el handler del listado arma la respuesta paginada campo a campo. En keel-go la nota nombra `NewPagedResponse` y keel-spring tiene `PagedResponse.from`. No es un defecto.
