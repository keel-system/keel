# Sonda `purchase-orders`: control de G120 a G122 (go-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G120 (check sobre un derivado en keel-spring), G121 (audit) y G122 (Decimal de keel-nest) |
| Generador | `keel-go@0.3.0` en `619a098f` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK; el agente de calidad dio KO (govulncheck) y la corrida paró sin commit |
| Huella del agente | 7 reescritos de 158; `audit` sin nada sin declarar |
| Clasificación de la huella | 7 TODO · 0 consulta · 1 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 19 k / 862 k, 12 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `purchase-orders-20261210-1809` (sonda en keel-probes `06160fd`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Los 7 TODO son legítimos: los handlers no repiten la guarda ni calculan los derivados.
- **G123, hueco del generador.** `keel-go-quality` dio KO solo en `vulnerabilities`: `govulncheck` encuentra 4 vulnerabilidades alcanzables de la biblioteca estándar en go1.27.4 (GO-2026-7052, -7051, -7049 en `net/http`, y GO-2026-7038 en `encoding/json/v2`), corregidas en go1.27.5. La versión la fija build: `toolchain go1.27.4` en `go.mod` sale de `GO_TOOLCHAIN` (`keel-go/src/lib/assets.js`), y la imagen de `deploy/` de `GOLANG_IMAGE` (`src/scaffold/deploy.js`). El agente siguió su contrato: una vulnerabilidad del generador va a `blockers`, y el orquestador para sin commit.
- Lint, módulos, escenarios, pruebas, esquema, logging y huella salieron OK.
- Es la segunda vez: el comentario de `assets.js` recuerda el mismo caso con go1.27.3 (GO-2026-6859) en la corrida asset-vault 2.27.
