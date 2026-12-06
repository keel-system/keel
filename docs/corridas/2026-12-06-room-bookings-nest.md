# Corrida de `room-bookings` con keel-nest en keel-registry, sobre la v0.1.1 (generalidad, inc. 7 del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | generalidad: diseño nuevo, que ningún arreglo del generador había visto |
| Diseño | `room-bookings` v0.1.1 (keel-registry `a70ca4b`) |
| Stack | `postgresql · keycloak` (sin broker, sin telemetría) |
| Generador | `keel-nest` (después de `1a1c2e92`: G45 y G46 ya arreglados) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **25/25 OK** tras un ciclo (primera pasada 23 OK · 2 FALLO: FL-BKG-030 y FL-ROOM-002, los dos `code`) |
| Huella del agente | 340 archivos registrados por `build`, 0 adoptados, **31 reescritos**, 0 borrados |
| Puerta de la huella | 11 sellados cambiados, **todos declarados** en `generator-gaps.yaml` |
| Auditoría | `audit`: 11 sellados declarados, 3 ampliados, 17 con hueco, **0 sin declarar** |
| Huecos del diseño | 0 |
| Huecos del generador | 6: G47, G48, G49, G50 y G52 (los de keel-spring, repetidos) y **G53**, nuevo |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\room-bookings-nest`: `92e1d0f` es la salida de
`build` sin agente y `25e20a4` el pipeline entero. Spring cuenta 26 escenarios porque puntúa FL-ROOM-010-B aparte.

## Huecos (contrastados con el código)

Se repiten, con la misma causa, cinco de los de keel-spring (`docs/corridas/2026-12-06-room-bookings-spring.md`):

- **G48**: seis DTOs de `Booking` y su mapper sin `roomId`.
- **G50**: `calendar-client.ts` y `create-event-result.ts` sin desenlace (`outdated` frente a `rejected`).
- **G52** y **G49**: en `room-v1-controller.ts`, `importRooms` procesaba el lote sin la cabecera obligatoria y el lector del
  PATCH tomaba el `null` explícito por ausente.
- **G47**: el barrido (`room-bookings-scheduler.ts`) se despacha dentro de una transacción aunque llama al proveedor; el
  agente lo rodeó con `AfterCommit` en vez de despacharlo sin transacción.

Nuevo:

| Id | Hueco | Dónde | Alcance |
|---|---|---|---|
| G53 | Una operación con `schedule` y además endpoint (`syncCalendarEvents`: el tick del cronómetro y el disparo manual por HTTP) no tiene exclusión entre los dos: el cronómetro arbitra solo sus ticks. Los dos agentes la inventaron por su cuenta: keel-nest con un `SweepLock` (advisory lock) registrado en el `persistence-module.ts` sellado, keel-spring con `ExclusiveRun` en archivos nuevos. | neutral (cronómetro / despacho) | los cuatro |
