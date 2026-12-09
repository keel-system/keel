# Control de la sonda `job-dispatch-cycles` con keel-dotnet (dotnet-postgresql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G67, G68 y G69 sobre la misma matriz que la primera tanda |
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `412f6c1`; DSL 2.33, relacional, 6 capas) |
| Stack | `postgresql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `20a70958` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 212 archivos registrados por `build`, 0 adoptados, **6 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 5 con hueco |
| Clasificación de la huella | 6 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 19 k de salida / 887 k de entrada+caché, 14 turnos |
| Sandbox | small, 4,2 min, pico 0,9 GB |

Lote `job-dispatch-cycles-20261209-0653`, cuatro corridas a la vez. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261209-0653/dotnet-postgresql/`. Clasificado por `corrida-classifier`.
Todos los reescritos son los TODO de build (y la sección de despliegue del README que manda la skill).

## Los arreglos, medidos

- **G68:** `Job.cs` solo tiene `Create`, `Complete` y `Abandon`: no hay `Dispatch`.
- **G69:** `catch (ConflictException ex) when (ex.Code == "CONCURRENT_MODIFICATION")` sin hacer nada, y un segundo `catch` (sin `OperationCanceledException`) con `LogWarning(ex, …, job.Id)`. En la primera tanda: un catch de todo sin log.

## Observación (no es hueco)

La rama «otro fallo se registra» del rescate no la ejerce ningún escenario `FL-*`: la matriz solo prueba la carrera (FL-RSC-002).

## designGaps

Ninguno.
