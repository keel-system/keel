# Corrida de `room-bookings` con keel-dotnet en keel-registry, sobre la v0.1.1 (generalidad, inc. 7 del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | generalidad: diseño nuevo, que ningún arreglo del generador había visto |
| Diseño | `room-bookings` v0.1.1 (keel-registry `a70ca4b`) |
| Stack | `postgresql · keycloak` (sin broker, sin telemetría) |
| Generador | `keel-dotnet@0.3.0` (después de `1a1c2e92`: G45 y G46 ya arreglados) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **25/25 OK**; `dotnet test` 198/198; baseline de migraciones verificado en vivo |
| Huella del agente | 371 archivos registrados por `build`, 0 adoptados, **33 reescritos**, 0 borrados |
| Puerta de la huella | 13 sellados cambiados, todos declarados en `generator-gaps.yaml` |
| Auditoría | `audit`: 13 sellados declarados, 3 ampliados, 17 con hueco, 0 sin declarar |
| Huecos del diseño | 0 |
| Huecos del generador | 7: G47, G48, G49, G50, G52 (repetidos) y **G54, G55**, nuevos |
| Agujeros de la puerta | **1** (G54: un arreglo dentro de un método de build pasa por «ampliado») |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\room-bookings-dotnet`: `2ecc7fa` es la salida
de `build` sin agente y `d62e734` el pipeline entero.

## Huecos (contrastados con el código)

Repetidos, con la misma causa que en keel-spring y keel-nest:

- **G47**: confirm, cancel, change y el barrido (endpoint y scheduler) se despachaban con `Dispatch`; FL-CAL-006 salía 409
  hasta pasarlos a `DispatchWithoutTransaction`. La nota de build de `syncCalendarEvents` («una transacción, no llama a
  nadie en medio») contradice el diseño por la misma razón: sin `dependencies`, build no sabe que llama al calendario.
- **G48**: seis DTOs de `Booking` y su mapper sin `roomId`.
- **G49** y **G52**: en `RoomV1Endpoints.cs`, sin `NotNull` en `title`/`attendees` del PATCH y sin la guarda de
  `Idempotency-Key` del lote.
- **G50**: `ICalendarClient.CancelEvent` y `CreateEventResult` sin desenlace.

G53 (la exclusión del disparo manual del barrido) no apareció: el agente de keel-dotnet no la escribió ni la echó en falta,
y ningún escenario lo mide.

Nuevos:

| Id | Hueco | Dónde | Alcance |
|---|---|---|---|
| G54 | El `Save` de la raíz reutilizaba filas RASTREADAS y obsoletas cuando la misma petición ya había cargado el grafo (dos guardados del mismo agregado en un ámbito, fuera de transacción); el agente lo parcheó con `db.ChangeTracker.Clear()` en la rama de actualización. **Y un agujero de la puerta**: esa línea va DENTRO del `Save` generado de `RoomRepository.cs`, que es ampliable, y `audit` la clasificó como «ampliado (solo líneas añadidas)»: la regla de lo ampliable mira que solo se añadan líneas, no dónde. El defecto está por reproducir con una sonda. | keel-dotnet (`repositories.js`) y `corrida-metrics.js audit` | keel-dotnet (el agujero, los cuatro) |
| G55 | La nota de la lectura acotada de una HIJA (`getBooking`, `security.ownership.Booking.reads`) manda usar `bookingRepository.LoadScoped(...)`, un puerto que no existe: `Booking` no es raíz. Falta decidir cómo se acota la lectura de una hija (por el puerto de su raíz). | nota de lectura acotada (`gen/read-scope.js` y el `services.js` de cada generador) | a verificar en los cuatro |

## Del agente (no del generador)

El orden de la guarda de `Idempotency-Key` en `importRooms` (tras parsear el cuerpo, antes de despachar) y que
`changeBooking` sin campos editables devuelva 200 tal cual: el diseño no fija ese orden.
