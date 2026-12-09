# Corrida de `notifications` con keel-go en keel-registry, sobre la v0.4.1 (control de G60, G61 y G62)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G60 (la página de las hijas), G61 (los emisores admitidos como dato) y G62 (la página trae las listas de la hija) en keel-go, con el diseño y el stack de los controles de keel-spring, keel-nest y keel-dotnet |
| Diseño | `notifications` v0.4.1 (keel-registry `6d02bf0`; relacional, 8 capas) |
| Stack | `postgresql · rabbitmq · keycloak` (sin telemetría), sembrado en `keel-stack.json` |
| Generador | `keel-go@0.3.0` en `99e43c3b` (con G62; sin G64, que llegó con la corrida en marcha) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK**; staticcheck, gofmt y `go vet` limpios; govulncheck sin vulnerabilidades alcanzables |
| Huella del agente | 372 archivos registrados por `build`, 0 adoptados, **33 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 333 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, **2 reformados sin declarar** (los `_queries.go` del paquete `postgres`: solo el comentario guía de build), 3 ampliados, 28 con hueco |
| Clasificación de la huella | 28 TODO · 5 consulta y README · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Convertidos en id | ninguno |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-go`: `6c2bbaa` es lo de build y
`297d5b5` lleva el pipeline entero. Es el primer proyecto de keel-go sobre 0.4.1.

## G60, G61 y G62, medidos

| Hueco | Ahora |
|---|---|
| G60: la página de las `EmailTemplateVersion` | **Cerrado.** `list_template_versions_query_handler.go` pide `emailTemplateRepository.ListVersions(ctx, template.ID(), query.Pageable)`; `email_template_repository.go` queda intacto (sellado) |
| G62: las `Variables` de cada versión en la página | **Cerrado.** `pageEmailTemplateVersion` las carga, y nadie lo tocó |
| G61: los emisores admitidos | **Cerrado.** `cmd/server/broker.go` llama a `messaging.AdmitsNotificationRequestedMessagePublisher(source)` |

## Los dos reformados

`internal/infrastructure/postgres/email_message_queries.go` y `suppressed_address_queries.go` los da build casi vacíos,
con un comentario guía para el agente (cómo unirse a la transacción y qué ayudantes reutilizar). El agente escribió sus
consultas debajo (`ListFiltered`, `FindQueuedIDs`, `ClaimForPurge`, `ListActive`) y recortó ese comentario. `audit` lo
cuenta como reformado porque desaparecen líneas de build, pero ninguna es código: no es un hueco del generador ni un cambio
de comportamiento.

## Del agente (no del generador)

- `broker.go` (su TODO), las consultas de negocio de `EmailMessage` y `SuppressedAddress` en el dominio y en `postgres`, y el README.
- Quitó 22 `//lint:ignore U1000` de los handlers (ya usados) y un ayudante sin usar del arnés.
- Decisión propia: si tras el reclamo falla la construcción del mensaje, el render o la lectura de la plantilla, el mensaje
  se cierra como `failed` con `delivery-error` en vez de quedarse en `sending`.
- No reportó la contradicción del lote del barrido que vio el agente de keel-dotnet (G64), con el mismo comentario viejo
  en `sweep.yaml`.

## designGaps

Ninguno.
