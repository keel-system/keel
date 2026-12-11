# Sonda `purchase-orders`: control de G123 (go-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | repetición de la corrida de control de keel-go tras G123 (toolchain go1.27.5, x/net fijado con telemetría, x/text v0.44.0 y x/sync v0.25.0) |
| Generador | `keel-go@0.3.0` en `1cf05941` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK, con commit |
| Huella del agente | 8 reescritos de 158; `audit` sin nada sin declarar |
| Clasificación de la huella | 7 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 19 k / 984 k, 16 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `purchase-orders-20261210-1941` (sonda en keel-probes `06160fd`; solo la entrada de keel-go de la matriz). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- `keel-go-quality` devuelve `status: OK`, con todos los campos en OK. `vulnerabilities` sale OK: `govulncheck` dice «No vulnerabilities found». `footprint`: 146 sellados, 0 cambiados. El KO de la corrida anterior ya no aparece.
- `go.mod` lleva `toolchain go1.27.5` y `golang.org/x/sync v0.25.0`. El agente no tocó el bloque directo: `tidy` solo añadió los indirectos.
- `x/net` queda en v0.61.0 como indirecto, porque esta sonda no lleva telemetría y el fijado no entra. `govulncheck` no lo alcanza. Donde sí entra, lo mide el proyecto de telemetría del `go-check` completo, que salió en verde.
- Lo ampliado es el `README.md`, con la sección de despliegue que manda la skill.

## Por arbitrar

- keel-go no tiene una función que pase `domain.Page` a `PagedResponse` (keel-spring tiene `PagedResponse.from`), y cada handler de listado copia los cinco campos a mano. No es un defecto.
