# Control de la sonda `job-dispatch-cycles` con keel-nest (nest-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G67, G68 y G69 sobre la misma matriz que la primera tanda |
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `412f6c1`; DSL 2.33, relacional, 6 capas) |
| Stack | `mysql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `20a70958` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 188 archivos registrados por `build`, 0 adoptados, **6 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 5 con hueco |
| Clasificación de la huella | 6 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 18 k de salida / 939 k de entrada+caché, 14 turnos |
| Sandbox | small, 3,3 min, pico 0,8 GB |

Lote `job-dispatch-cycles-20261209-0653`, cuatro corridas a la vez. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261209-0653/nest-mysql/`. Clasificado por `corrida-classifier`.
Todos los reescritos son los TODO de build (y la sección de despliegue del README que manda la skill).

## Los arreglos, medidos

- **G67:**
  - `test/integration/support/flow.ts` intacto: su sha256 es el de `keel-generated.json`.
  - `db()`, `resetState()` y los ayudantes del rescate son async sobre `runAsync`, y los seis flujos los llaman con `await`.
  - Ni un `1205` ni un `Lock wait timeout` en `build/`.
  - En la primera tanda: 23 errores 1205 y el arnés reescrito.
  - La corrida bajó de 6,3 a 3,3 min y de 34 k a 18 k tokens de salida.
- **G68:** el agente no escribió `startRunning()`.
- **G69:** `ConflictException` con `code === 'CONCURRENT_MODIFICATION'` hace `continue`. El resto, `this.log.warn` con el id, con `ApplicationLog` inyectado como pide la nota.

## Observación (no es hueco)

El `warn` lleva el id pero no el `code` del error. La nota podría pedir los dos.

## designGaps

Ninguno.
