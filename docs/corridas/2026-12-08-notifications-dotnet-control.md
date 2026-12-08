# Corrida de `notifications` con keel-dotnet en keel-registry, sobre la v0.4.1 (control de G60, G61 y G62)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G60 (la página de las hijas), G61 (los emisores admitidos como dato) y G62 (la página trae las listas de la hija) en keel-dotnet, con el diseño y el stack de los controles de keel-spring y keel-nest |
| Diseño | `notifications` v0.4.1 (keel-registry `6d02bf0`; relacional, 8 capas) |
| Stack | `postgresql · rabbitmq · keycloak` (sin telemetría), sembrado en `keel-stack.json` |
| Generador | `keel-dotnet@0.3.0` en `99e43c3b` (con G62) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK**; `dotnet test` 197/197; baseline de `dotnet ef` verificada en vivo (149 elementos) |
| Huella del agente | 427 archivos registrados por `build`, 0 adoptados, **33 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 384 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, **0 reformados**, 5 ampliados, 28 con hueco; 0 candidatos a hueco del generador |
| Clasificación de la huella | 28 TODO · 5 consulta y README · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 1 reportado (`design-gaps.yaml`), que no es del diseño: G64 |
| Convertidos en id | ninguno |
| Huecos del generador | 1, reportado como designGap: **G64** (texto del parámetro del rescate) |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-dotnet`: `73ec51a` es lo de build y
`f210598` lleva el pipeline entero. Es el primer proyecto de keel-dotnet sobre 0.4.1: el anterior (`D:\keel-eval\notifications-dotnet-1205`) era un build que nunca se ejecutó.

## G60, G61 y G62, medidos

| Hueco | Ahora |
|---|---|
| G60: la página de las `EmailTemplateVersion` | **Cerrado.** `IEmailTemplateRepository` y su adaptador quedan intactos; el handler usa `ListVersions` |
| G62: las `Variables` de cada versión en la página | **Cerrado.** El `ListVersions` de build lleva `.Include("Variables")` y nadie lo tocó (en keel-nest, la corrida anterior, el agente tuvo que añadir la carga) |
| G61: los emisores admitidos | **Cerrado.** `AnyRegisteredSystemListener` llama a `NotificationRequestedMessage.AdmitsPublisher(source)` |

## Huecos del generador

| Id | Hueco | Dónde | Estado |
|---|---|---|---|
| G64 | El agente reportó como designGap una contradicción entre «toma hasta 200 mensajes queued» de `dispatchQueuedMessages` y `sweep.dispatch-queued-messages.batch-size: 100`. No la hay: ese parámetro es el lote del RESCATE que build genera (`ClaimForStalledDispatchQueuedMessages`, los atascados en `sending`), y los 200 son la lectura de la cola, que el agente escribió aparte (`FindQueuedIds(200)`, ampliado). Pero la clave lleva el nombre de la operación y su comentario («cota del lote por pasada: capacidad, no diseño») no dice de qué reclamo es: con una operación cuyo único reclamo de build es el rescate, se lee como el lote del barrido entero. | el comentario del `sweep.yaml` (y la nota del handler) cuando el reclamo es un rescate: keel-core `scheduling.js` y los cuatro | pendiente |

## Del agente (no del generador)

`BrokerBindings.cs` (su TODO), los puertos `IEmailMessageRepository` y `ISuppressedAddressRepository` con sus adaptadores
(consultas de negocio ampliadas, entre ellas `FindQueuedIds`) y el README.

## designGaps

- `dispatch-queued-batch-size` (use-cases, `dispatchQueuedMessages`): reportado como contradicción; es G64, no del diseño.
