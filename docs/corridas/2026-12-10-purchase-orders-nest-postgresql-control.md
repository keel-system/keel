# Sonda `purchase-orders`: control de G120 a G122 (nest-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G120 (check sobre un derivado en keel-spring), G121 (audit) y G122 (Decimal de keel-nest) |
| Generador | `keel-nest@0.4.0` en `619a098f` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 8 reescritos de 162; `audit` sin nada sin declarar |
| Clasificación de la huella | 7 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 27 k / 1300 k, 19 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `purchase-orders-20261210-1809` (sonda en keel-probes `06160fd`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G122 en el proyecto.** `src/domain/support/decimal.ts` es el de build, sin tocar. Construye con `DecimalJs.clone({ precision: 1000 })`; `parse` y `of(bigint)` usan `new Exact(...)`. Ningún otro archivo de `src/` ni de `test/` importa `decimal.js`, así que nadie lo rodea.
- El derivado `#computeTotal()` y el check sobre el getter `this.total` son de build y siguen intactos.
- Lo ampliado es el `README.md`: solo una sección de despliegue al final.
- Los handlers cargan, llaman al método de negocio y guardan; no repiten nada.
