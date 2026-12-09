# Corrida de la sonda `job-dispatch-cycles` con keel-go sobre MySQL (primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `f3fb3d1`; DSL 2.33, relacional, 6 capas) |
| Stack | `mysql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-go@0.3.0` en `ca689c92` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 189 archivos registrados por `build`, 0 adoptados, **6 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 5 con hueco |
| Clasificación de la huella | 6 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 |
| Huecos del generador | 2 que no reportó el agente, comunes a los cuatro: G68 y G69 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 19 k de salida / 1025 k de entrada+caché, 16 turnos |
| Sandbox | small, 4,6 min, pico 0,8 GB |

Lote `job-dispatch-cycles-20261208-2212`. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261208-2212/go-mysql/`. Clasificado por `corrida-classifier`.

Sobre MySQL y sin un solo error 1205: keel-go levanta el servidor en otras gorrutinas, así que G67 no le afecta.

## Los reescritos

`job_behavior.go` (`NewJob` y los métodos semánticos), los cuatro handlers y la sección de despliegue del README.

## Huecos del generador (no los reportó el agente)

- **G68 `queue-claim-semantic-todo`:** `Dispatch(now)` no lo llama nadie. Build da dos instrucciones contradictorias en el
  handler: «el reclamo devuelve los Job ya en running» y «Transición: Job queued → running. La aplica el método semántico».
- **G69 `rescue-save-catch-unnamed`:** el rescate salta el conflicto de versión, pero ante cualquier otro fallo hace
  `return err` y deja sin rescatar el resto del lote, contra la nota («un fallo en una fila NO corta el lote»).

## Del agente

- `NewJob` repite la cota de `reference` que ya hacen `EnsureInvariants` y la entrada HTTP.
- FL-RSC-001 afirma `"runningSince":"<any>"`; el diseño lo fija como instante.

## designGaps

Ninguno.
