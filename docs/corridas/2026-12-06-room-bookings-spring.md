# Corrida de `room-bookings` con keel-spring en keel-registry, sobre la v0.1.1 (generalidad, inc. 7 del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | generalidad: diseño nuevo, que ningún arreglo del generador había visto |
| Diseño | `room-bookings` v0.1.1 (keel-registry `a70ca4b`; relacional; api, domain, http-clients, persistence, security, use-cases, service) |
| Stack | `postgresql · keycloak` (sin broker, sin telemetría) |
| Generador | `keel-spring@0.4.0` (después de `1a1c2e92`: G45 y G46 ya arreglados) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí (13/13; `check` de los cuatro «factible, sin avisos») |
| Matriz final | **26/26 OK** tras un ciclo (primera puntuación 24 OK · 2 FALLO: FL-BKG-001 `code`, FL-CAL-003 `test`) |
| Huella del agente | 365 archivos registrados por `build`, 0 adoptados, **36 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh`: 16 sellados cambiados, **todos declarados** en `generator-gaps.yaml` |
| Auditoría | `audit`: 16 sellados declarados, 2 ampliados, 18 con hueco, **0 sin declarar** |
| Huecos del diseño | 0 en `design-gaps.yaml` (una decisión de criterio del agente, ver abajo) |
| Huecos del generador | 6, todos ciertos: G47 a G52 (ver § Huecos); antes de correr, `check` ya había dado G45 y G46 |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\room-bookings-spring`: `28cba7d` es la salida de
`build` sin agente y `7195ae5` el pipeline entero.

## Lo que pasó

La puerta de la huella funcionó como se diseñó en el inc. 5: el agente tuvo que cambiar 16 archivos sellados y los declaró
todos, con su motivo, en `generator-gaps.yaml`; `audit` no encuentra ninguno sin declarar. Lo que mide el inc. 7 está en
esos 16: en un diseño que ningún arreglo había visto salen seis huecos del generador, uno de ellos del método.

## Huecos (contrastados con el código)

| Id | Hueco | Dónde | Alcance |
|---|---|---|---|
| G47 | Un cliente HTTP enlazado a sus operaciones solo en prosa (sin capa `dependencies`): build no inyecta el cliente ni saca de la transacción las operaciones que llaman al proveedor, y `CHK-HTTP-CLIENT-UNUSED` no avisa porque solo se evalúa dentro de `if (dependencies)` (`crossrefs.js:3495`). El agente pasó confirm, cancel, change y el barrido a `dispatchWithoutTransaction`. | keel-core (método) | los cuatro |
| G48 | El DTO de una hija no lleva el id de su raíz si la hija no declara la relación de vuelta (`model.js`, `backReference`), aunque `use-cases.md:68` dice «SIEMPRE». Seis DTOs de `Booking` y su mapper sin `roomId`. | keel-core (`gen/model.js`) | los cuatro |
| G49 | El `null` explícito de un PATCH sobre un campo obligatorio no se rechaza cuando el campo es de la HIJA: `derivePatchNotNull` (`model.js:581`) busca el homónimo en la entidad del grupo (`Room`), no en `Booking`. | keel-core (`gen/model.js`) | los cuatro |
| G50 | El resultado de una llamada saliente con `fallback` no tiene desenlace: `CreateEventResult(eventId)` y `void cancelEvent` no dejan decir «no disponible» ni «rechazado (4xx)», que el diseño pide (`outdated`/`rejected`). El fallback es del agente, pero su tipo de vuelta es sellado. | keel-spring (`http-clients.js`), ver keel-nest | probable en los cuatro |
| G51 | El `RestClient` saliente se construye con `RestClient.builder()` estático y no con el `RestClient.Builder` de Boot, así que no usa el `JsonMapper` de la aplicación y los instantes salen sin el formato del cable. | keel-spring (`http-clients.js`) | keel-spring |
| G52 | El lote con clave (D15) trata la cabecera como opcional aunque el diseño declare `IDEMPOTENCY_KEY_REQUIRED`; para una operación normal sí se exige. | keel-spring (`batch-jobs.js`/`controllers.js`), ver keel-nest | probable en los cuatro |

Y una sugerencia del arnés, no un hueco: `stubForBody` (casar el proveedor por el cuerpo), que FL-CAL-005 necesitó y el
agente escribió en su helper. Un séptimo hallazgo, la exclusión del disparo manual del barrido, lo resolvió aquí el agente
con archivos nuevos (`ExclusiveRun`, sin tocar nada sellado): es G53, registrado en la corrida de keel-nest.

## Decisión de criterio del agente (para el diseñador)

Si anular el evento viejo falla durante `changeBooking`, no crea el nuevo y la reserva queda `outdated`, como haría el
barrido. El diseño no dice si debe intentarse el `createEvent` en ese caso.

## Pendientes del proyecto

`baselineTested: PENDING` (la prueba en vivo del baseline es del diseñador). Calidad, sin aplicar: un import sin uso en
`JdbcBatchJobStore.java` y `@Autowired` en `TimerPoller.java:75`, los dos de build.
