# Control de G74 sobre la sonda `stock-reservation-events` (go-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G74 (`expireIdempotencyKey` en el arnés) sobre la misma matriz |
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `21ecd63`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-go@0.3.0` en `34b8f5a1` |
| Modelo del agente | `claude-sonnet-5-5` (también los subagentes, por `modelUsage`) |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 224 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 31 k de salida / 1425 k de entrada+caché, 15 turnos |

Lote `stock-reservation-events-20261209-1049`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-events-20261209-1049/go-kafka/`. Clasificado por `corrida-classifier`.

## G74, medido

`reservation_creation_test.go:120` llama a `s.ExpireIdempotencyKey(k1)`; ningún flujo llama a `s.Db`. El clasificador notó que la convención de go no nombraba el helper (añadido tras el control, en las de go, spring y dotnet).

G70-G73 siguen cerrados.

## designGaps

Ninguno.
