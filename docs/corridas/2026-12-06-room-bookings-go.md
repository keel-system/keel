# Corrida de `room-bookings` con keel-go en keel-registry, sobre la v0.1.1 (generalidad, inc. 7 del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | generalidad: diseño nuevo, que ningún arreglo del generador había visto |
| Diseño | `room-bookings` v0.1.1 (keel-registry `a70ca4b`) |
| Stack | `postgresql · keycloak` (sin broker, sin telemetría) |
| Generador | `keel-go` (después de `1a1c2e92`: G45 y G46 ya arreglados) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **sin matriz: bloqueada por el generador** al cerrar la fase 1 (decisión del usuario: no parchear a mano) |
| Huella del agente | 305 archivos registrados por `build`, 0 adoptados, 19 reescritos (sin commit del pipeline) |
| Puerta de la huella | 0 sellados cambiados: el agente no edita lo que lleva `DO NOT EDIT` |
| Auditoría | `audit` (a mitad): 2 reformados sin declarar (`room_queries.go` de dominio y de postgres), 17 con hueco; sin `generator-gaps.yaml` porque el pipeline no llegó a cerrar |
| Huecos del diseño | 0 |
| Huecos del generador | 3, los tres ciertos y ya vistos: G47, G48 y G53 |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\room-bookings-go`: `bc8a48a` es la salida de
`build`; el trabajo del agente quedó sin confirmar.

## Lo que pasó

La fase 1 terminó: los quince handlers, el comportamiento del dominio, el fallback del calendario y ocho archivos de flujos.
`go build`, `go vet` y la compilación de los flujos (`-tags integration`) salen limpios. Antes de puntuar, `keel-go-code`
devolvió tres bloqueadores, los tres en archivos con la cabecera de código generado, y el orquestador se detuvo a preguntar en
vez de editarlos. Es la regla de keel-go («lo que escribe el agente vive SOLO en archivos sin la cabecera») haciendo su
trabajo: los otros tres agentes rodearon los mismos huecos tocando archivos sellados y declarándolo; este los nombra y para.

## Huecos (contrastados con el código)

| Bloqueador | Verificado | Hueco |
|---|---|---|
| `NewUseCases` no pasa `deps.CalendarClient` a confirm, change, cancel ni al barrido: el cliente queda nil y el espejo sale siempre `outdated` | `use_cases.go`: `CalendarClient` está en las Dependencies (l. 33) y los constructores de esos handlers no lo reciben (l. 95, 101) | G47 (en Go bloquea: el cableado es de build) |
| Los DTOs de respuesta de `Booking` sin `roomId` | cierto | G48 |
| `POST /calendar-sync` espera a que termine el barrido; el diseño pide 204 al arrancar, sin esperar, y 204 sin arrancar otra si ya hay una en curso | `room_bookings_endpoints.go` despacha y espera; la regla está en prosa en `use-cases.keel.yaml` | G53, ampliado: el disparo manual ASÍNCRONO además de la exclusión |

No se ejecutó ningún escenario, así que G49, G50 y G52 (que en los otros tres solo salieron al puntuar) quedan sin medir
aquí. La corrida se repetirá desde un `build` limpio como control, después de arreglar G47–G55.
