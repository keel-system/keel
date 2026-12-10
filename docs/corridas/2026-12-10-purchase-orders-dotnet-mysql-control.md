# Sonda `purchase-orders`: control de G120 a G122 (dotnet-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | tanda de control tras G120 (check sobre un derivado en keel-spring), G121 (audit) y G122 (Decimal de keel-nest) |
| Generador | `keel-dotnet@0.4.0` en `619a098f` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK |
| Huella del agente | 8 reescritos de 179; `audit` sin nada sin declarar |
| Clasificación de la huella | 7 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 19 k / 947 k, 15 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `purchase-orders-20261210-1809` (sonda en keel-probes `06160fd`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Corrida limpia. Los 5 handlers y las 2 factories rellenan solo sus TODO. Ningún handler comprueba el límite de crédito ni calcula derivados: lo hacen el getter `Total` y `EnsureInvariants()` de build.
- Lo ampliado es el `README.md`, con la sección de despliegue que manda la skill. Trae exactamente las tres variables sin default de `config/parameters/production/db.yaml`.
