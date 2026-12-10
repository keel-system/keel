# Sonda `purchase-orders`: control de G120 a G122 (spring-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G120 (check sobre un derivado en keel-spring), G121 (audit) y G122 (Decimal de keel-nest) |
| Generador | `keel-spring@0.4.0` en `619a098f` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 7 reescritos de 181; `audit` sin nada sin declarar |
| Clasificación de la huella | 7 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta (1 designGap de ruido) |
| Tokens (salida / entrada+caché) | 19 k / 1163 k, 13 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `purchase-orders-20261210-1809` (sonda en keel-probes `06160fd`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G120 confirmado en lo emitido.** El check 0 de `PurchaseOrder.ensureInvariants()` compara `decimalOf(getTotal())`, el derivado recalculado desde las líneas. El agente no tocó `ensureInvariants()`, `computeTotal()` ni ningún otro método de build (diff entre `bf229de` y `c8ad10a`). Solo rellenó la factory, `addLine` y `removeLine`. FL-PO-002-E (422) y FL-PO-002-F (justo en el límite) pasan sin rodear nada.
- **G121:** no había nada que cazar. Los 7 reescritos son `withHoles` de verdad.
- Ningún handler repite la guarda de crédito, recalcula derivados ni comprueba la referencia a mano.

## designGaps

- `input-constraint-scenarios` (api, createOrder/addLine): pide escenarios 400 para `reference`, `sku` y `quantity`. Es **ruido**. Las restricciones están declaradas y build las emite como Bean Validation, y la sonda dice en `validation-scenarios.md` que solo mide los derivados. La validación de entrada ya tiene su red en la prueba emitida de la API.

## Por arbitrar

- Las columnas de los derivados (`total`, `line_count`) salen sin `not null` en la baseline, aunque `ensureInvariants()` siempre las recalcula. No afecta a ningún escenario.
