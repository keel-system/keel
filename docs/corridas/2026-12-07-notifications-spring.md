# Corrida de `notifications` con keel-spring en keel-registry, sobre la v0.4.1 (control de los designGaps del DSL)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide los tres designGaps del DSL cerrados el 2026-12-07 sobre el mismo diseño y stack que la corrida del 2026-12-05 |
| Diseño | `notifications` v0.4.1 (keel-registry `6d02bf0`; relacional, 8 capas), con `retryNotFound: false`, `identity.resolvesTo: serviceClient` y `mail.templating.syntax: markers` |
| Stack | `postgresql · rabbitmq · keycloak` (sin telemetría), `com.keelsystem`: el de la corrida anterior |
| Generador | `keel-spring@0.4.0` en `bd2973e0` |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **86/86 OK**, sin arbitrajes ni ciclos de corrección (`keel-spring-validate` no se invocó) |
| Huella del agente | 414 archivos registrados por `build`, 0 adoptados, **35 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 320 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, **1 reformado sin declarar** (`EmailTemplateRepositoryImpl.java`), 7 ampliados, 27 con hueco |
| Clasificación de la huella | 27 TODO · 7 consulta · 1 generador (G60) · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`; la anterior tenía 2) |
| Convertidos en id | los de los tres designGaps, cerrados antes de la corrida: `CHK-MSG-RETRY-NOT-FOUND-UNDECIDED`/`-UNUSABLE`, `CHK-MSG-IDENTITY-SERVICE-CLIENT-UNDECLARED`/`-NONE` |
| Huecos del generador | 2, sin declarar por el agente: **G60** (repetido de la corrida anterior) y **G61** (residuo de `resolvesTo`) |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-spring`: `bf37ef0` lleva el pipeline
entero. La corrida del 2026-12-05 quedó apartada en `D:\keel-eval\notifications-spring-1205`.

## Los tres designGaps, medidos

| designGap (corrida del 2026-12-05) | Ahora |
|---|---|
| `templating-marker-grammar`: el renderizador de build era Handlebars y el agente rodeó con su `TemplateMarkupService` los cuerpos con marcadores mal formados | **Cerrado.** Build emitió `MarkerTemplateRenderer` y `build.gradle` sin Handlebars; los handlers validan con `templateRenderer.compile`, comparan las variables con `templateRenderer.markers` y renderizan con `render`. Ningún motor propio |
| `subscription-business-rejection`: build reintentaba el «no existe» y el agente lo convirtió en violación de contrato para que no se reintentara | **Cerrado.** `RabbitTopologyConfig` sale con `retriesNotFound` vacío; el listener manda todo rechazo de negocio al descarte, coherente con lo generado, sin rodeo |
| `subscription-identity-resolution`: el listener copió los `serviceClients` con `notification:send` de la prosa de `trustedPublishers` | **A medias (G61).** La lista que escribió el agente (`TRUSTED_SOURCES = Set.of("billing", "shipping", "dispatch-only")`) es exactamente la que deriva build, pero la sigue escribiendo él: build solo la da en la nota del mensaje |

Los dos designGaps de los escenarios de la anterior (FL-OBX-001, FL-RSC-002) no volvieron a reportarse, aunque el diseño no
cambió esos escenarios.

## Huecos del generador

| Id | Hueco | Dónde | Estado |
|---|---|---|---|
| G60 | El listado paginado de una entidad HIJA por su raíz (`listTemplateVersions`: `output: { entity: EmailTemplateVersion, paginated, sort, sortable }` con la clave de la raíz en el input) no tiene buscador de build, y el agente lo escribe cada vez: en la corrida anterior, una consulta sobre `EmailTemplateJpaRepository` (y el reformado de `EmailMessageJpaRepository`); en esta, un `EmailTemplateVersionJpaRepository` propio inyectado en el adaptador de la raíz, cambiando su constructor (el reformado sin declarar). Es la forma de G55 en listado: build sabe que la salida es una hija de esa raíz y su orden. | keel-core (qué listado es de una hija) y los cuatro repositorios | pendiente; dos corridas |
| G61 | Con `identity.resolvesTo: serviceClient` los admitidos van solo en la nota de `NotificationRequestedMessage`, y el agente los copia a una constante. Build debería emitirlos como dato (una constante en el mensaje o en el listener) para que el código los lea y no los copie. | keel-core `subscription-publishers.js` y la clase del mensaje de los cuatro | pendiente |

## Del agente (no del generador)

Los puertos `EmailMessageRepository`, `EmailTemplateRepository` y `SuppressedAddressRepository` y sus adaptadores: consultas
de negocio ampliadas como mandan las convenciones.

## designGaps

Ninguno.
