# Corrida de la sonda `job-dispatch-cycles` con keel-spring sobre PostgreSQL (primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `f3fb3d1`; DSL 2.33, relacional, 6 capas) |
| Stack | `postgresql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `ca689c92` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 204 archivos registrados por `build`, 0 adoptados, **5 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 5 con hueco |
| Clasificación de la huella | 5 TODO · 0 consulta · 0 generador · 1 diseño · 0 puerta |
| Huecos del diseño | 1 en `design-gaps.yaml` (`rescue-lease-clock-unasserted`) |
| Huecos del generador | 2 que no reportó el agente, comunes a los cuatro: G68 y G69 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 22 k de salida / 1510 k de entrada+caché, 13 turnos |
| Sandbox | small, 8,3 min, pico 1,5 GB |

Lote `job-dispatch-cycles-20261208-2212` (cuatro corridas a la vez, en diagonal). Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261208-2212/spring-postgresql/`. Clasificado por `corrida-classifier`.

## Los reescritos

Los cinco son los TODO de build: `Job` (la factoría y los métodos semánticos) y los handlers de `enqueueJob`, `getJob`,
`completeJob` y `dispatchJobs`. El barrido usa los dos reclamos de build (cola y rescate) sin reimplementarlos.

## Huecos del generador (no los reportó el agente)

- **G68 `queue-claim-semantic-todo`:** build pide en `Job.java` el método semántico `QUEUED → RUNNING`, pero esa transición
  ya la aplica el reclamo de cola. El agente escribió `dispatch(Instant)`, que nadie llama.
- **G69 `rescue-save-catch-unnamed`:** la nota del rescate dice que un conflicto de versión es la carrera y que el lote sigue,
  pero no nombra la excepción. El agente captura `RuntimeException` entera, también una `InvariantViolatedException`.

## Del agente

- El Then de FL-RSC-001 acepta `runningSince` nulo o rancio, y su comentario dice que el rescate deja la marca rancia. No es
  así: el arriendo la reestampa.

## Desacuerdo con el clasificador

El clasificador contó el `design-gaps.yaml` como **consulta**: el arriendo lo fija build y `persistence.keel.yaml` lo dice en
prosa, así que el agente no tuvo que elegir. El usuario lo había arbitrado como **hueco del diseño de la sonda** (el Then de
FL-RSC-001 no fijaba `runningSince`), corregido en keel-probes `412f6c1`. Manda el arbitraje del usuario.

## designGaps

- `rescue-lease-clock-unasserted` — el Then de FL-RSC-001 no fijaba `runningSince` tras el rescate, que el arriendo reestampa (corregido en keel-probes `412f6c1`)
