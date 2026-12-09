# Control de G74 sobre la sonda `stock-reservation-events` (nest-snssqs-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G74 (`expireIdempotencyKey` en el arnés) sobre la misma matriz |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`; DSL 2.33, relacional, con mensajería) |
| Stack | `mysql · snssqs · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `34b8f5a1` |
| Modelo del agente | `claude-sonnet-5-5` (también los subagentes, por `modelUsage`) |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 232 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 8 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 37 k de salida / 1827 k de entrada+caché, 16 turnos |

Lote `stock-reservation-events-20261209-1049`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-1049/nest-snssqs-mysql/`. Clasificado por `corrida-classifier`.

## G74, medido

`reservation-creation.test.ts:95` hace `await expireIdempotencyKey(k1)` tras FL-RES-001; el único `db(...)` de los flujos es el `SELECT 1` del humo. Ruido de entorno: un ciclo extra de `keel-nest-code` porque al primer subagente se le denegó Bash.

G70-G73 siguen cerrados.

## designGaps

Ninguno.
