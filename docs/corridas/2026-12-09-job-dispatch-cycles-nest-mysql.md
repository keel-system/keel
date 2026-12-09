# Corrida de la sonda `job-dispatch-cycles` con keel-nest sobre MySQL (primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `job-dispatch-cycles` v1.0.1 (keel-probes `f3fb3d1`; DSL 2.33, relacional, 6 capas) |
| Stack | `mysql · keycloak` (sin broker ni telemetría), de `probes/job-dispatch-cycles/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `ca689c92` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **12/12 OK** |
| Huella del agente | 188 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | `generator-gaps.yaml` con 1 entrada (`flow.ts`); `audit`: 1 sellado (declarado), 0 reformados, 1 ampliado, 5 con hueco |
| Clasificación de la huella | 6 TODO · 0 consulta · 1 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 |
| Huecos del generador | 3: G67 (declarado) y, sin reportar, G68 y G69, comunes a los cuatro |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Tokens | 34 k de salida / 1716 k de entrada+caché, 18 turnos |
| Sandbox | small, 6,3 min, pico 0,9 GB |

Lote `job-dispatch-cycles-20261208-2212`. Triage y proyecto en
`D:/keel-eval/cloud-runs/job-dispatch-cycles-20261208-2212/nest-mysql/`. Clasificado por `corrida-classifier`.

## G67: el arnés se bloqueaba a sí mismo

El agente tocó `test/integration/support/flow.ts`, que está sellado, y lo declaró en `generator-gaps.yaml`:

```yaml
- file: test/integration/support/flow.ts
  missing: "fireTimer() hacía el UPDATE de keel_timer sin acotar la espera: si el sondeador reclama la fila a la vez, esperaba los 50 s por defecto de innodb_lock_wait_timeout y tumbaba el flujo."
  change: "fireTimer acota la espera a 5 s por intento (SET SESSION innodb_lock_wait_timeout = 5) y reintenta hasta 6 veces ante ERROR 1205."
```

La causa no era la espera, sino que `db()` iba por `spawnSync` con el servidor en el mismo proceso (23 errores 1205 en
la corrida). Los reintentos del agente rodeaban el síntoma. Arreglado en `96e460ed`; detalle en `PLAN-CICLO-CON-SONDAS.md`.

## Huecos del generador que no reportó el agente

- **G68 `queue-claim-semantic-todo`:** el agente escribió `startRunning()` para la transición que ya aplica el reclamo de
  cola. Nadie lo llama.
- **G69 `rescue-save-catch-unnamed`:** el rescate captura cualquier fallo y deja un `warn`. La nota no nombra la carrera.

## designGaps

Ninguno.
