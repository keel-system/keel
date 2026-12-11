# Sonda `lot-registry` (dotnet-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda de la unicidad de un texto (unique-collation), y control de G124 (utf8mb4_0900_bin) |
| Generador | `keel-dotnet@0.4.0` en `18f8a6a7` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 13/13 OK, con commit |
| Huella del agente | 5 reescritos de 169; `audit` sin nada sin declarar |
| Clasificación de la huella | 4 TODO · 1 ampliado · 0 generador · 0 diseño · 1 puerta (G125) |
| Tokens (salida / entrada+caché) | 17 k / 909 k, 14 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `lot-registry-20261210-2136` (sonda en keel-probes `1fa54ed`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G124 confirmado en lo emitido y en vivo:** la columna del código, la sombra plegada del alias y la columna ordenable llevan `utf8mb4_0900_bin`, en el mapeo y en la baseline. Los escenarios del espacio final (FL-LOT-001-D, FL-LOT-002-C, FL-LOT-003-B, FL-LOT-003-C), que con PAD SPACE habrían caído, pasan.
- El agente no tocó ninguna collation ni normalizó, recortó o comparó nada a mano. El alta guarda y deja los dos 409 a la traducción de las constraints; la búsqueda es una sola llamada al finder.

## designGaps

- `unique-precedence` (api, registerLot): qué error gana cuando un alta viola a la vez la unicidad del código y la del alias. El clasificador lo sube a **agujero de la puerta**: el método ya pedía la pregunta (`validation-scenarios.md` y la clase 2 de `gap-analysis.md`), pero nada la comprobaba, y el `gaps.yaml` de la sonda la cerró en falso. Medido después en mysql:8.0 y postgres:16: gana el índice creado primero, y cada ORM los crea en otro orden, así que la respuesta divergía entre generadores. Es **G125**: `OBL-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED`.
