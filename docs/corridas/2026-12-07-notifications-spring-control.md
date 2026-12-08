# Corrida de `notifications` con keel-spring en keel-registry, sobre la v0.4.1 (control de G60 y G61)

| Etiqueta | Valor |
|---|---|
| Papel | control: mide G60 (la página de las hijas de una raíz) y G61 (los emisores admitidos como dato) sobre el mismo diseño y stack que `2026-12-07-notifications-spring.md` |
| Diseño | `notifications` v0.4.1 (keel-registry `6d02bf0`; relacional, 8 capas) |
| Stack | `postgresql · rabbitmq · keycloak` (sin telemetría), `com.keelsystem`: el de la corrida anterior, sembrado en `keel-stack.json` |
| Generador | `keel-spring@0.4.0` en `3473c164` |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **40/40 OK** (40 flujos, un escenario `-A` por flujo), sin arbitrajes ni ciclos de corrección |
| Huella del agente | 414 archivos registrados por `build`, 0 adoptados, **33 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 320 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, **0 reformados**, 6 ampliados, 27 con hueco; 0 candidatos a hueco del generador sin declarar |
| Clasificación de la huella | 27 TODO · 6 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Convertidos en id | ninguno nuevo |
| Huecos del generador | 0 |
| Agujeros de la puerta | 0 |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-spring`: `8aa9112` es lo de build
y `61804f8` lleva el pipeline entero. La corrida anterior del mismo día quedó apartada en
`D:\keel-eval\notifications-spring-1207`.

## G60 y G61, medidos

| Hueco | Corrida anterior | Ahora |
|---|---|---|
| G60: la página de las `EmailTemplateVersion` de un `EmailTemplate` | el agente inyectó un `EmailTemplateVersionJpaRepository` propio en el adaptador de la raíz y le cambió el constructor (el único reformado sin declarar) | **Cerrado.** `EmailTemplateRepository` y su adaptador quedan intactos; `ListTemplateVersionsQueryHandler` carga la plantilla por código (el 404 del diseño) y pide `emailTemplateRepository.listVersions(template.getId(), query.pageable())`, como dice la nota |
| G61: los emisores admitidos con `resolvesTo: serviceClient` | el listener copiaba la lista a `TRUSTED_SOURCES` | **Cerrado.** `NotificationRequestedListener` llama a `NotificationRequestedMessage.admitsPublisher(source)`; la lista solo está en `ADMITTED_PUBLISHERS`, que escribió build |

La huella baja de 35 a 33: salen los dos archivos del rodeo de G60 (`EmailTemplateRepositoryImpl.java` y el repositorio
JPA de la hija), y el reformado sin declarar desaparece de la auditoría.

## La matriz: 40 frente a 86

No es cobertura perdida. Esta vez `keel-spring-tests` escribió un `@Test` por flujo (`FL-TPL-010-A` recorre los cuatro
`When` del bloque y sus casos borde) donde la anterior lo partió en variantes `-A` a `-D`. Las clases de flujo son las
mismas (41), y las líneas y aserciones, casi iguales: 5037 líneas y 514 aserciones ahora, 5421 y 521 antes. La
granularidad de los escenarios es del agente; la matriz cuenta lo que él nombra, así que 40/40 y 86/86 no se comparan
como números.

## Del agente (no del generador)

`EmailMessageRepository` y `SuppressedAddressRepository` con sus adaptadores y repositorios JPA: consultas de negocio
ampliadas como mandan las convenciones (los seis ampliados).

## Pendiente fuera del pipeline

`baselineTested: PENDING`: probar `V1__baseline_schema.sql` en vivo sobre una base sin esquema, como en las anteriores.

## designGaps

Ninguno.
