# Corrida de `notifications` con keel-nest en keel-registry, sobre la v0.4.0 (control del plan de robustez)

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `notifications` v0.4.0 (relacional, 8 capas: api, domain, mail, messaging, persistence, security, use-cases, service) |
| Stack | `postgresql · rabbitmq · keycloak` |
| Generador | `keel-nest@0.3.0` (después de `8f721ecb`: con la puerta de la huella) |
| Modelo del agente | no anotado |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK** (primera puntuación 30/40, una sola causa: G44; un ciclo de corrección) |
| Huella del agente | 396 archivos registrados por `build`, 0 adoptados, **36 reescritos**, 0 borrados |
| Puerta de la huella | `check-footprint.sh` OK: 357 sellados, 1 cambiado y declarado en `generator-gaps.yaml` (`timer-poller.ts`) |
| Auditoría | `audit`: 1 sellado declarado, 0 reformados, 7 ampliados, 28 con hueco; 0 candidatos sin declarar |
| Huecos del diseño | 2 en `design-gaps.yaml` (los mismos dos de la corrida de spring) + 1 que no reportó nadie como hueco |
| Huecos del generador | 5: G44 (nuevo, declarado) y G40–G43 repetidos (ver § Huecos del generador) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno todavía |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-nest`, commit `1a44256`
(«Generado desde specs/notifications v0.4.0»). Generación desde cero.

El 40/40 y el 80/80 de spring cubren los mismos 40 `FL-*`: el agente de spring partió cada flujo en subcasos con su
propio nombre (`FL-TPL-020-A` … `-E`) y la puntuación los cuenta por separado. No se comparan las matrices por su número.

## Lo que pasó

La primera puntuación dio 10 escenarios en rojo (FL-BNC-001, FL-DSP-030, FL-DSP-040, FL-EVT-003, FL-MSG-001,
FL-NTF-001, FL-NTF-002, FL-NTF-010, FL-PRG-001, FL-SND-003), todos con una sola causa: el cronómetro no había creado la
fila del recurrente `schedule:dispatchQueuedMessages`, así que ningún mensaje salía de `queued`. El agente lo arregló en
el archivo sellado de build, **lo declaró** en `generator-gaps.yaml` y la puerta lo dio por bueno. Es justo lo que pide
el inc. 5: un cambio en lo que build dejó completo que no se presenta como decisión. `audit` no encontró nada más.

Los ampliados (los tres puertos de repositorio y sus adaptadores, y el README) solo añaden líneas. Aquí no aparece G39:
TypeORM no necesita cambiar la cabecera de la clase para escribir la consulta de `listMessages`.

Contrastado el informe con el código:

| Hallazgo del informe | Veredicto |
|---|---|
| `timer-poller.ts`: `ensureRecurring()` una sola vez al arrancar | **G44**, cierto. Y no es solo de keel-nest (ver abajo) |
| Motor de marcadores propio (`domain/support/template-markers.ts`) en vez de `TemplateRenderer` | decisión correcta, pero tapa un hueco (§ El renderizador que nadie usa) |
| Remitentes admitidos fijos en el listener (`billing`, `shipping`, `dispatch-only`) | consulta de negocio; el mismo hueco que el hallazgo 2 de spring (`subscription-identity-resolution`) |
| `retriesNotFound: true` frente a «un rechazo de negocio no gasta reintentos» | el mismo que el hallazgo 1 de spring (`subscription-business-rejection`); el listener lo rodea convirtiendo el NotFound en `MessageContractViolation` |
| Keycloak lento en la primera validación de infra | del entorno |

## Huecos del generador

- **G44** (keel-nest, keel-spring y keel-dotnet; clase B): el sondeador del cronómetro asegura sus recurrentes una
  sola vez al arrancar. Si esa primera escritura falla (aquí venció la primera conexión del pool, `timeout exceeded when
  trying to connect` con `connection-timeout-ms` de 5 s; no se averiguó por qué), registra el error y sigue: el recurrente
  no existe y ningún barrido corre en esa réplica. En keel-spring el log incluso dice «lo reintenta en la siguiente
  pasada», y no lo hace (`TimerPoller.loop`, `keel-spring/src/scaffold/timer.js` hacia la línea 1250); keel-dotnet igual
  (`ExecuteAsync`, hacia la 1546). **keel-go ya lo hace bien**: lleva `ensured` y lo reintenta en cada pasada
  (`Poller.Run`). Arreglo propuesto: el de keel-go en los otros tres, con una sonda que haga fallar la primera
  `ensureRecurring` y compruebe que el recurrente acaba existiendo.
- **G40** (repetido): `SmtpMailSender` registra `asunto="${message.subject}"` (`smtp-mail-sender.ts:80`).
- **G41** (repetido, ahora confirmado en keel-nest): `rabbit-topology.ts` declara la cola con el literal
  `notifications.any-registered-system`, el listener consume `settings.subscriptions[...].queue` (que lee
  `MESSAGING_SUBSCRIPTIONS_NOTIFICATION_REQUESTED_QUEUE`) y `retriesNotFoundOn(queue)` busca por el literal. Con la
  variable cambiada, el listener escucha una cola que nadie declara y además pierde su regla de reintento.
- **G42** (repetido): `readQueue` del arnés devuelve `[]` si el escenario paró el broker (`brokerStopped`).
- **G43** (repetido): el agente acabó con el proyecto como raíz de su propio repo (`git rev-parse --show-toplevel` es
  el proyecto); la precondición de la skill no lo comprobaba.

Los arreglos van después de las cuatro corridas.

## El renderizador que nadie usa

Build emite un `HandlebarsTemplateRenderer` (con el escapado de cinco caracteres, el marcador literal y la llave detrás,
todo medido en corridas anteriores) y el agente de nest **no lo llama**: escribió su propio motor de marcadores. El de
spring lo llama solo cuando el cuerpo no tiene un marcador mal formado ni un `\{{` (`SendQueuedMessageCommandHandler.renderBody`);
si no, usa su `TemplateMarkupService`.

Los dos tienen razón. La gramática de marcadores del diseño (`use-cases.keel.yaml`, `publishTemplateVersion` y
`sendQueuedMessage`) no es la de Handlebars: solo `{{nombre}}` con espacios U+0020 (un tabulador no cuenta), una sola
pasada, sin bloques, y un `{{` mal formado de una versión antigua va como texto literal. Handlebars acepta bloques,
`{{#if}}`, tabuladores y `\{{`, y un `{{` suelto lo hace fallar. La regla solo está en prosa: `mail.templating` dice
`source: data` y `declaredVariables: true`, y no tiene dónde decir qué gramática. No es un hueco del generador (build no
podía leerla) sino del DSL: candidato a `templating.syntax` (`markers` o `handlebars`), y con `markers` build generaría
el motor que hoy escribe cada agente.

## designGaps

- `subscription-identity-resolution` — con qué se resuelve `metadata.source` solo está en la prosa de
  `trustedPublishers`; el listener copia a mano los `serviceClients` con `notification:send` (**segunda corrida**:
  candidato obligatorio a id)
- `subscription-business-rejection` — la suscripción dice que un rechazo de negocio no se reintenta y build pone
  `retriesNotFound: true`; el DSL no tiene dónde declararlo (**segunda corrida**: candidato obligatorio a id)
- `templating-marker-grammar` — la gramática de los marcadores de una plantilla de datos solo está en prosa, y el
  renderizador de build implementa otra (Handlebars); los agentes de spring y nest la escribieron a mano (en spring no
  se registró como hueco)
