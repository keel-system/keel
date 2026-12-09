# Control de la sonda `job-dispatch-cycles` con keel-go (go-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G67, G68 y G69 sobre la misma matriz que la primera tanda |
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `412f6c1`; DSL 2.33, relacional, 6 capas) |
| Stack | `mysql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-go@0.3.0` en `20a70958` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 189 archivos registrados por `build`, 0 adoptados, **6 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 5 con hueco |
| Clasificación de la huella | 6 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 19 k de salida / 898 k de entrada+caché, 15 turnos |
| Sandbox | small, 4,8 min, pico 0,8 GB |

Lote `job-dispatch-cycles-20261209-0653`, cuatro corridas a la vez. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261209-0653/go-mysql/`. Clasificado por `corrida-classifier`.
Todos los reescritos son los TODO de build (y la sección de despliegue del README que manda la skill).

## Los arreglos, medidos

- **G68:** no hay `Dispatch()` en `job_behavior.go`. El único camino a running es el UPDATE del reclamo.
- **G69:** `errors.Is(err, domain.ErrConcurrentModification)` sigue sin registrar, y cualquier otro fallo va a `useCaseLogger(ctx).WarnContext(…, "jobId", job.ID(), …)` sin cortar el lote. Los únicos `return err` son los de los dos reclamos, antes del bucle. En la primera tanda: `return err` dentro del bucle.

## Observación (no es hueco)

El bucle del rescate lo escribe el agente en los cuatro generadores, así que G69 lo sostiene una nota que el agente obedece, no código de build. Ninguna red ni escenario lo mide si un agente vuelve a cortar el lote.

## designGaps

Ninguno.
