# Corrida de `notifications` con keel-nest en keel-registry, sobre la v0.4.1 (control de G60 y G61)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G60 (la página de las hijas de una raíz) y G61 (los emisores admitidos como dato) en keel-nest, con el diseño y el stack del control de keel-spring (`2026-12-07-notifications-spring-control.md`) |
| Diseño | `notifications` v0.4.1 (keel-registry `6d02bf0`; relacional, 8 capas) |
| Stack | `postgresql · rabbitmq · keycloak` (sin telemetría), sembrado en `keel-stack.json` |
| Generador | `keel-nest@0.3.0` en `7c4108a3` |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK** (primera puntuación 36/40: FL-MSG-001, FL-NTF-010, FL-PRG-001 y FL-TPL-010, `culprit: code`; un ciclo de corrección) |
| Huella del agente | 396 archivos registrados por `build`, 0 adoptados, **34 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 357 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, **1 reformado sin declarar** (`email-template-repository-impl.ts`), 5 ampliados, 28 con hueco; 1 candidato a hueco del generador |
| Clasificación de la huella | 28 TODO · 5 consulta y README · 1 generador (G62) · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Convertidos en id | ninguno nuevo |
| Huecos del generador | 1, sin declarar por el agente: **G62** (nuevo) |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-nest`: `b890358` es lo de build y
`269a740` lleva el pipeline entero. La corrida del 2026-12-05 (sobre 0.4.0) quedó apartada en
`D:\keel-eval\notifications-nest-1205`.

## G60 y G61, medidos

| Hueco | Ahora |
|---|---|
| G60: la página de las `EmailTemplateVersion` de un `EmailTemplate` | **Usado, pero incompleto (G62).** `list-template-versions-query-handler.ts` carga la plantilla por código (el 404) y pide `emailTemplateRepository.listVersions(template.id, query.pageable)`, como dice la nota. Pero el agente tuvo que tocar el `listVersions` de build |
| G61: los emisores admitidos | **Cerrado.** `notification-requests-listener.ts` llama a `NotificationRequestedMessage.admitsPublisher(source)` y no copia la lista |

Frente a la corrida del 2026-12-05: la huella baja de 36 a 34 y G40 a G44 no vuelven.

## Huecos del generador

| Id | Hueco | Dónde | Estado |
|---|---|---|---|
| G62 | La página de las hijas (G60) carga la fila de la hija pero no sus colecciones: `EmailTemplateVersion.variables` (una lista de value objects en su propia tabla) llega vacía. El agente añadió `relations: { variables: true }` al `findAndCount` de build (el reformado sin declarar); probablemente es el fallo de FL-TPL-010 en la primera puntuación. Revisando los otros generadores sobre el mismo diseño: keel-dotnet (`ListVersions` sin `Include` de `Variables`, cuando `Graph()` sí lo lleva) y keel-go (`pageEmailTemplateVersion` no llama a `loadEmailTemplateVersionVariables`) tienen el mismo defecto; keel-spring no, porque el `toDomain` corre dentro del `@Transactional(readOnly = true)` del adaptador y la carga perezosa llega. La red CL-1 a CL-4 no lo ve: la hija de `mailer-child-page` no tiene colecciones. | `child-pages` en keel-nest, keel-dotnet y keel-go (relacional); el sujeto y la sonda | pendiente |

## Del agente (no del generador)

`broker-bindings.ts` (los adaptadores del broker, su TODO), los puertos `EmailMessageRepository` y
`SuppressedAddressRepository` con sus adaptadores (consultas de negocio ampliadas) y el README.

## designGaps

Ninguno.
