# Sonda `purchase-orders`: los derivados (spring-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda corta de los derivados (DSL 2.31: `computed: { sum, count }` y un check sobre el derivado) |
| Generador | `keel-spring@0.4.0` en `3f6819a4` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 7 reescritos de 181; `audit` sin nada sin declarar |
| Clasificación de la huella | 6 TODO · 0 consulta · 1 generador (G120, rodeado sin declarar) · 0 diseño · 1 puerta (G121: audit no lo vio) |
| Tokens (salida / entrada+caché) | 23 k / 1544 k, 15 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `purchase-orders-20261210-1636`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- El total y el número de líneas los calcula el código de build en los cuatro: un getter, accesor o propiedad que suma desde las líneas, exacto y con UN redondeo HALF_UP al final, y que el save persiste tras `ensureInvariants()`. Los handlers no asignan, recalculan ni redondean nada, y la guarda rechaza la línea que pasa el límite antes de escribir. Las pruebas de FL-PO-002-B (0.13), FL-PO-002-C (25.25, no 25.26), FL-PO-001-B y FL-PO-002-E afirman lo que dicen.
- **Candidato G120 (keel-spring, real; el agente lo rodeó sin declararlo)**: el check `total ≤ creditLimit` que emite build compara el CAMPO guardado `total` (`decimalOf(total)`), que no se actualiza tras `addLine`, y no el derivado recalculado (`computeTotal()`). Sin el arreglo, FL-PO-002-E habría guardado 100.05 y FL-PO-002-F habría rechazado un pedido que cabía justo. La referencia (`evaluateInvariants` de `keel-core/gen/entity-checks.js`) evalúa los checks con el derivado ya calculado. keel-nest, keel-dotnet y keel-go leen el getter o la propiedad calculada. El comentario de la guarda de keel-spring dice «recalcula los derivados», y no lo hace. Ninguna red lo vio porque el sujeto `catalog-invariants` no tiene ningún check sobre un derivado.
- **Candidato G121 (la puerta de la huella)**: `corrida-metrics.js audit` clasificó `PurchaseOrder.java` como «con hueco» (tenía un TODO) y no vio el cambio dentro de `ensureInvariants()`, un método de build del mismo archivo. Es de la familia de G54. El agente lo describe en su informe como un arreglo de proceso, pero declara «Hallazgos del generador: Ninguno».
- **Candidato G122 (keel-nest, latente)**: el `Decimal` del proyecto envuelve `decimal.js` con su precisión por defecto de 20 dígitos significativos, así que `times` y `plus` redondean el intermedio. El clasificador midió un total de 17 dígitos enteros que sale con doble redondeo (`…400.01` en vez de `…400.00`), y ese valor cabe en la columna. Ningún vector CP llega a 20 dígitos.
- Notas: varias pruebas comparan los decimales como texto exacto (`"25.13"`), más estricto que la convención del diseño, que compara como número; no da falsos verdes. FL-PO-001-B no puede caer en ningún generador que ignore lo desconocido, porque `createOrder` no declara `total`.
