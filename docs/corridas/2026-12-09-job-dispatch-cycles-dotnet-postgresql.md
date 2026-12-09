# Corrida de la sonda `job-dispatch-cycles` con keel-dotnet sobre PostgreSQL (primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `f3fb3d1`; DSL 2.33, relacional, 6 capas) |
| Stack | `postgresql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `ca689c92` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 212 archivos registrados por `build`, 0 adoptados, **6 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 5 con hueco |
| Clasificación de la huella | 6 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 |
| Huecos del generador | 2 que no reportó el agente, comunes a los cuatro: G68 y G69 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 19 k de salida / 824 k de entrada+caché, 14 turnos |
| Sandbox | small, 4,3 min, pico 0,9 GB |

Lote `job-dispatch-cycles-20261208-2212`. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261208-2212/dotnet-postgresql/`. Clasificado por `corrida-classifier`.

## Los reescritos

`Job.cs` (factoría y métodos semánticos), los cuatro handlers y la sección de despliegue del README, que manda el cierre del
pipeline. El barrido usa los dos reclamos de build.

## Huecos del generador (no los reportó el agente)

- **G68 `queue-claim-semantic-todo`:** `Job.Dispatch(now)`, escrito por el TODO de build, no lo llama nadie: la transición
  `queued → running` ya la aplica el reclamo (`UPDATE jobs SET status = 'RUNNING', running_since = …`).
- **G69 `rescue-save-catch-unnamed`:** el rescate lleva `catch (Exception ex) when (ex is not OperationCanceledException)`
  sin log. Desde Application la carrera llega como `ConflictException` con `CONCURRENT_MODIFICATION`, y la nota no lo dice.
  Una caída de la base en el rescate deja el trabajo arrendado otro `abandonAfterMinutes` sin rastro. El agente lo dejó
  como observación en su informe.

## designGaps

Ninguno.
