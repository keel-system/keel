# Sonda `lot-registry` (spring-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda de la unicidad de un texto (unique-collation), y control de G124 (utf8mb4_0900_bin) |
| Generador | `keel-spring@0.4.0` en `18f8a6a7` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 13/13 OK, con commit |
| Huella del agente | 4 reescritos de 172; `audit` sin nada sin declarar |
| Clasificación de la huella | 4 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 16 k / 1049 k, 12 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `lot-registry-20261210-2136` (sonda en keel-probes `1fa54ed`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G124 confirmado en lo emitido y en vivo:** la columna del código, la sombra plegada del alias y la columna ordenable llevan `utf8mb4_0900_bin`, en el mapeo y en la baseline. Los escenarios del espacio final (FL-LOT-001-D, FL-LOT-002-C, FL-LOT-003-B, FL-LOT-003-C), que con PAD SPACE habrían caído, pasan.
- El agente no tocó ninguna collation ni normalizó, recortó o comparó nada a mano. El alta guarda y deja los dos 409 a la traducción de las constraints; la búsqueda es una sola llamada al finder.
