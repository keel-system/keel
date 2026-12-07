# Corrida de `room-bookings` con keel-go en keel-registry, sobre la v0.3.0 → v0.3.1 (control del inc. 7 del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | control: repite la corrida de go que se bloqueó el 2026-12-06, después de arreglar G45–G55, desde un `build` limpio |
| Diseño | `room-bookings` v0.3.0 (keel-registry `b951679`, con `dependencies`) y v0.3.1 a mitad de corrida (`appliedOn: [404]` en `cancelEvent`, por G56) (DSL 2.33, relacional, 7 capas) |
| Stack | `postgresql · keycloak` (sin broker, sin telemetría), el mismo de las cuatro corridas de la v0.1.1 |
| Generador | `keel-go@0.3.0` en `2c419b5d` al empezar; `4a7ebd5b` (G56, G57) desde el refresh |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí (13/13 en las dos versiones) |
| Matriz final | **28/28 OK**; código de salida de `score-scenarios.sh` 0 |
| Huella del agente | 307 archivos registrados por `build`, 0 adoptados, **19 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh`: 282 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, 0 reformados, 3 ampliados (README y los dos `room_queries.go`), 16 con hueco, **0 sin declarar** |
| Clasificación de la huella | 16 TODO · 2 consulta (los `room_queries.go`) · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Convertidos en id | `CHK-HTTP-APPLIED-ON-UNUSABLE` (con `appliedOn`, DSL 2.33 aditivo) |
| Huecos del generador | 4: **G56, G57** (bloquearon la fase 1; arreglados en `4a7ebd5b` y llevados con `--refresh`), **G58** y **G59**, pendientes |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\room-bookings-go`: `a66661c` lleva el pipeline
entero (el commit de cierre de la evolución a v0.3.1; no hay commit de la salida de `build` sola).

## Lo que pasó

La v0.3.0 declara la capa `dependencies` (G47 ya lo exigía como incoherencia) y `keel-go check` salió sin avisos. Los tres
bloqueos de la corrida del 2026-12-06 (G47 cableado del cliente, G48 `roomId`, G53 disparo manual) no aparecieron: el cliente
llegó cableado a los handlers, `Booking` lleva `roomId` y `POST /calendar-sync` adelanta el tick por `ScheduleTrigger`.

El agente de código paró al cerrar la fase 1 con tres bloqueos, de nuevo sin tocar ningún archivo con `DO NOT EDIT`:

1. El 404 de `cancelEvent` volvía `Rejected`, y el diseño dice que cuenta como anulado (FL-CAL-003 habría caído). **G56.**
2. `go test ./...` en rojo: las pruebas emitidas del 400 y del 413 iban a `POST /rooms/batch`, que exige `Idempotency-Key`
   antes de leer el cuerpo. **G57**, efecto colateral del arreglo de G52.
3. `createBooking`, `changeBooking` y `retireRoom` sin `Clock` inyectado. **G58**; no bloqueaba.

Se arreglaron G56 y G57 en el generador (`4a7ebd5b`), el diseño pasó a v0.3.1 con `appliedOn: [404]`, se refrescó el proyecto
con `keel-go build --refresh` y el pipeline siguió en la misma sesión. El refresh dejó tres fusiones de handlers, solo el texto
de la nota del desenlace, que el orquestador cerró (`pendingMerge` vacío, `build --check` al día).

## Huecos (contrastados con el código)

| Id | Hueco | Dónde | Estado |
|---|---|---|---|
| G56 | Un 4xx que significa «ya estaba hecho» (el 404 al anular un evento ya anulado). El diseño lo decía solo en prosa (`contract` y `degradedTo`) porque el DSL no tenía dónde, y el adaptador sellado de los cuatro lo devolvía como rechazado. | DSL (`appliedOn` en la llamada) y `http-clients.js` de los cuatro | hecho, `4a7ebd5b` |
| G57 | La prueba emitida de la API elegía como sujeto del cuerpo malformado y del 413 el lote que exige la clave en su borde (G52), que responde el error de la clave antes de leer el cuerpo. | `keel-core/gen/api-cases.js` (keel-nest, keel-dotnet y keel-go) | hecho, `4a7ebd5b` |
| G58 | El reloj inyectable solo llega a las operaciones que salen de un estado con plazo. `createBooking`/`changeBooking` comparan con «el instante de la petición» (`BOOKING_IN_PAST`, `BOOKING_TOO_FAR_AHEAD`) y el agente escribe `time.Now()` en ellas, en `retireRoom` y en el barrido (`sync_calendar_events`): esas reglas no se pueden probar con un reloj controlado. | keel-go `use-cases.js` (`lateOperations`); a verificar en los otros tres | pendiente |
| G59 | `build --refresh` deja las versiones nuevas de los conflictos (`.go`) en `build/keel-refresh/`, dentro del módulo: `go build ./...` y `score-scenarios.sh` fallaban (`BUILD: KO`, símbolos indefinidos) mientras existían. El orquestador las sacó del módulo tras compararlas. | keel-go (el directorio de refresco es neutral, `gen/evolution.js`; solo Go compila todo directorio del módulo) | pendiente |

Ninguno de G49, G50 ni G52 volvió a salir: los tres se arreglaron antes de esta corrida, y la matriz entera pasa.

## Del agente (no del generador)

`room_queries.go` de dominio y de postgres: las consultas de negocio de la raíz (solape de franjas, reservas de una sala),
ampliadas como mandan las convenciones.

## designGaps

Ninguno.
