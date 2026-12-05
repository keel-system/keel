# Corrida de `notifications` con keel-spring en keel-registry, sobre la v0.4.0 (control del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `notifications` v0.4.0 (relacional, 8 capas: api, domain, mail, messaging, persistence, security, use-cases, service) |
| Stack | `postgresql · rabbitmq · keycloak` |
| Generador | `keel-spring@0.4.0` (después de `8f721ecb`: con la puerta de la huella) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **80/80 OK** (sin arbitrajes ni ciclos de corrección, según el informe del agente) |
| Huella del agente | 414 archivos registrados por `build`, 0 adoptados, **37 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 320 sellados, 0 cambiados; sin `generator-gaps.yaml` |
| Auditoría | `audit`: 0 sellados, **1 reformado sin declarar** (`EmailMessageJpaRepository.java`), 8 ampliados, 28 con hueco |
| Huecos del diseño | 2 en `design-gaps.yaml` (los dos, redacción de escenarios) |
| Huecos del generador | 5: G39 a G43 (ver § Huecos del generador); 4 declarados por el agente como del generador, 1 sin reportar |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno todavía |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-spring`, commit `44cd3db`
(«Generado desde specs/notifications v0.4.0»). Generación desde cero. La corrida anterior sobre el mismo diseño y stack
(2026-12-02, G18–G22) está apartada en `D:\keel-eval\corridas-previas\notifications-spring-1204`.

## Lo que pasó

Verde a la primera. Ningún archivo sellado cambió, así que la clase C del plan (el agente edita lo que build dejó
completo y lo cuenta como decisión) no aparece. Tampoco hay ningún defecto de compilación (clase A): los cinco
huecos de la corrida del 2026-12-02 eran de esa clase o de la D.

Lo nuevo es el informe. Tiene una sección «Hallazgos que son del GENERADOR» con seis entradas, cada una con su archivo y
una propuesta, y ninguna presentada como decisión propia. Contrastadas con el código:

| # del informe | Veredicto |
|---|---|
| 1. Reintentos del «no existe» frente a la prosa de la suscripción | cierto, pero es **del DSL**, no del generador: build aplica su regla (`retriesMissingTarget`: guarda de dominio + `retry` + un 404 declarado) y el diseño solo dice en la `description` que un rechazo de negocio no se reintenta. No hay campo para decirlo. El agente lo rodeó en el listener (su TODO), envolviendo el rechazo sin la causa de dominio. Candidato a DSL |
| 2. La lista de emisores aceptados no se genera | cierto, pero es **consulta de negocio**: la regla («un source solo resuelve si coincide con un serviceClient con `notification:send`») está en la prosa de `trustedPublishers`. El agente la escribió en `NotificationRequestedListener.REGISTERED_SENDERS`, en su TODO. Candidato a DSL (con qué resuelve la identidad de una suscripción) |
| 3. `SmtpMailSender` registra el asunto renderizado | **G40**, cierto y en los cuatro |
| 4. Topología RabbitMQ con nombres fijos | **G41**, cierto |
| 5. `publishedMessages` devuelve `[]` con el broker parado | **G42**, cierto |
| 6. Precondición «la raíz es un repo git» | **G43**, cierto |

Y uno que no reportó nadie, porque la puerta no sella lo ampliable: **G39**, el único candidato de `audit`.

## Huecos del generador

- **G39** (keel-spring, clase C): `listMessages` no tiene finder de build (`recipient` es pertenencia a una lista
  plegada, una forma sin finder, y el finder es entero o ninguno). La nota manda escribir la consulta; la forma natural
  es una `Specification`, pero `EmailMessageJpaRepository` solo extiende `JpaSpecificationExecutor` cuando build emite
  finders (`repositories.js`, `specifications`). El agente cambió la línea `extends` del archivo de build, en silencio.
  La regla de lo ampliable no lo admite: cambió una línea de build en vez de añadir. Arreglo propuesto: extender
  `JpaSpecificationExecutor` también en la raíz con un listado sin finder.
- **G40** (los cuatro, clase D): el adaptador SMTP de build registra `message.subject()` al entregar (keel-spring
  `mail.js`, keel-nest `mail.js`, keel-dotnet `LogDelivered`, keel-go `InfoContext`), y el asunto renderizado es
  `personal: true` en este diseño. `check-logging.sh` no lo ve: su regla `personal` busca el getter del agregado, y aquí
  el valor llega por `MailMessage`. Arreglo propuesto: registrar el `messageId` o el número de destinatarios, nunca el
  asunto.
- **G41** (keel-spring): `RabbitTopologyConfig` declara el exchange, la cola y su DLQ como literales, mientras que
  `parameters/*/messaging.yaml` los expone con `MESSAGING_SUBSCRIPTIONS_NOTIFICATION_REQUESTED_TOPIC/QUEUE` y el
  `@RabbitListener` lee la propiedad. Cambiar la variable deja al listener escuchando una cola que nadie declara. Pendiente
  de comprobar en los otros tres.
- **G42** (arnés de keel-spring): `publishedMessages` atrapa el broker parado y devuelve `[]` (`emptyIfBrokerStopped`),
  así que «el canal no recibió nada» es cierto por construcción con el canal caído (FL-OBX-001, Then 2). Debe distinguir
  «canal ilegible» de «canal vacío».
- **G43** (skill de los cuatro): la precondición «esta raíz es un repo git» pasa dentro del repo del workspace, que
  ignora `services/`. Debe comprobar que `git rev-parse --show-toplevel` es la raíz del proyecto. El agente hizo
  `git init -b main` al cerrar.

Los arreglos van después de las cuatro corridas, para agrupar lo que se repita.

## Pendientes del proyecto (pase de calidad, no aplicados)

N+1 en la purga (`lockPurgeCandidates`: un `findById` por candidato) y en el rescate. `dispatchExecutor` sin
`@PreDestroy`. Son del código del agente.

## designGaps

- `obx-then-channel-down` — FL-OBX-001: «el canal no ha recibido nada todavía» se afirma con el canal caído y no
  distingue vacío de ilegible (va con G42)
- `rsc-no-event-scope` — FL-RSC-002: «no se publica ningún evento» no dice de qué mensaje; acotarlo a m1
- `subscription-business-rejection` — la `description` de la suscripción dice que un rechazo de negocio no se
  reintenta y el DSL no tiene dónde declararlo (informe, hallazgo 1)
- `subscription-identity-resolution` — con qué se resuelve `metadata.source` (los `serviceClients` con el scope) solo
  está en la prosa de `trustedPublishers` (informe, hallazgo 2)
