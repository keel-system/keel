# Control de la sonda `job-dispatch-cycles` con keel-spring (spring-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G67, G68 y G69 sobre la misma matriz que la primera tanda |
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `412f6c1`; DSL 2.33, relacional, 6 capas) |
| Stack | `postgresql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `20a70958` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 204 archivos registrados por `build`, 0 adoptados, **5 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 5 con hueco |
| Clasificación de la huella | 5 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 21 k de salida / 1239 k de entrada+caché, 12 turnos |
| Sandbox | small, 8,5 min, pico 1,5 GB |

Lote `job-dispatch-cycles-20261209-0653`, cuatro corridas a la vez. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261209-0653/spring-postgresql/`. Clasificado por `corrida-classifier`.
Todos los reescritos son los TODO de build (y la sección de despliegue del README que manda la skill).

## Los arreglos, medidos

- **G68:** `Job.java` trae «QUEUED → RUNNING: la aplica el reclamo claimForDispatchJobsRunning … No lleva método semántico». El agente no escribió `dispatch()`: el handler solo llama al reclamo.
- **G69:** el rescate captura `ConflictException` y solo calla la de `CONCURRENT_MODIFICATION`. Cualquier otro fallo (otro `ConflictException` o un `RuntimeException`) va a `log.warn` con el id y el lote sigue. Debajo, el save que abre su transacción traduce el conflicto con `PersistenceErrors.asContractError`, sin error declarado en el diseño.

## Del agente

- `completedAt` y `abandonedAt` con `Instant.now()`: el proyecto no tiene `Clock` (el diseño no declara plazos), y el reclamo de build estampa igual.

## designGaps

Ninguno.
