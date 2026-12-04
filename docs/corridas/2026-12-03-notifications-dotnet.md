# Corrida de `notifications` con keel-dotnet en keel-registry, sobre la v0.4.0

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `notifications` v0.4.0 (relacional, 8 capas: api, domain, mail, messaging, persistence, security, use-cases, service) |
| Stack | `postgresql · rabbitmq · keycloak` |
| Generador | `keel-dotnet@0.3.0` (después de `76f7cea4`) |
| Modelo del agente | sin anotar |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK** (196/196 unitarias; baseline: 149 elementos, OK) |
| Huella del agente | 425 archivos registrados por `build`, 0 adoptados, **35 reescritos**, 0 borrados |
| Huecos del diseño | 0 |
| Huecos del generador | 4: G28 a G31 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-dotnet`, commit `b4183ea`
(«Generado desde specs/notifications v0.4.0»). Es una generación desde cero; el commit ya incluye lo que tocó el agente.

## La huella

Para separar lo que escribió build de lo que escribió el agente, se renderizó el diseño en memoria con `planService` y se
comparó archivo a archivo. De los 35 reescritos, 22 son handlers (TODO legítimos), 5 son las entidades (factorías,
transiciones y comportamiento), 3 son puertos de repositorio, 3 son sus adaptadores, más `BrokerBindings.cs` y `README.md`.
En los puertos y en los adaptadores, el agente añadió consultas de negocio: `ListMessages` (sin finder de build, porque el
input `recipient` no declara `filter`, y la nota del handler lo dice), `ListVersions`, `FindActiveByAddresses`, `ListActive`,
`FindQueuedIds` y `FindPurgeCandidates`. Dos de los archivos reescritos esconden arreglos a código de build: G28 en
`EmailMessage.cs` y G29 en `EmailTemplateRepository.cs`.

## Arreglos

- **G28 — el enum tapado por su propiedad.** El check del agregado `requires: sendingSince, when: { field: failureReason,
  in: [...] }` salía como `FailureReason == FailureReason.DeliveryRejected`. La propiedad `FailureReason?` se llama como su
  enum, y la regla «Color Color» de C# solo resuelve al tipo cuando la propiedad es exactamente de ese tipo, no
  `Nullable<T>`, así que no compilaba. Ahora `enumLiteral` de `entity-checks.js` cualifica con `global::<ns>.Enums.<Tipo>`
  cuando un miembro de la entidad se llama como el enum. El campo del lifecycle nunca es opcional, así que ahí no hace
  falta. Solo .NET: en keel-spring y keel-nest la propiedad va en camelCase, y en keel-go la constante lleva prefijo.
- **G29 — el `using` del relevo.** El relevo de un índice único condicionado sobre una hija (G12) compara con la constante
  del enum (`TemplateVersionStatus.Active`), pero el `using` de Enums del adaptador solo entraba con un finder que nombrara
  un enum. El sujeto de G12 tenía una condición booleana, así que ninguna red lo vio. Ahora `reliefUsesEnum`
  (`repositories.js`). keel-spring ya importaba el tipo (`reliefLines`).
- **G30 — el caso de uso no podía loguear.** El diseño dice «un rebote transient solo se registra en el log». Application
  solo referenciaba Domain, así que su handler no podía pedir `ILogger<T>`, aunque `conventions/observability.md` lo pide y
  `check-logging.sh` solo veta `LogError` ahí. El agente lo dejó en el log de frontera del mediator, que va en `Debug` y
  solo lleva el nombre de la operación. Ahora Application referencia `Microsoft.Extensions.Logging.Abstractions` 10.0.13
  (MIT) y nada más del framework (`project.js`, `dotnet-stack.js`). La convención dice cuándo usarlo. keel-spring y keel-go
  lo registran desde el handler.
- **G31 — las palancas del arnés.** FL-DSP-022 (el relay caído) y FL-EVT-003 (el almacén indisponible) paraban los
  contenedores a mano con `Harness.Run`. keel-spring trae `stopMailRelay`/`stopDatabase` desde hace tiempo; keel-dotnet
  solo tenía `StopBroker` y `StopStorage`. Ahora `StopDatabase`/`StartDatabase` (con persistencia, relacional o
  documental; en MongoDB la espera pide primario) y `StopMailRelay`/`StartMailRelay` (con correo), con
  `RestoreInfrastructure` antes de arrancar el servidor de cada flujo (`infra-levers.js`, y `MailHarness.AnswersAsync`
  en `Support/Mail.cs`). keel-nest y keel-go tampoco los tenían: ahora los emiten con los mismos nombres y el mismo
  contenedor (`stopDatabase`/`stopMailRelay` en `flow.ts`; `s.StopDatabase()`/`s.StopMailRelay()` en
  `infra_levers_test.go`), y `keel-go/test/infra-levers.test.js` compara la paridad en los cuatro. En keel-nest, la
  restauración pregunta en vez de recordar, porque Vitest puede aislar los módulos por archivo.

Descartado como defecto del generador: la lista fija de `serviceClients` en `NotificationRequestsListener`. La regla de
resolución del emisor («un source solo resuelve si es un serviceClient con `notification:send`») va en la prosa de
`trustedPublishers`, no en un campo del DSL.

## Redes

- `keel-core/test/helpers/enum-shadow-designs.js`: `mailer-shadowed-enum-check` (G28) y `mailer-child-conditional-enum`
  (G29, sobre Application, que no tiene ningún finder con enum: sobre Template el `using` ya llegaba por sus finders y el
  sujeto no habría caído). Los dos están en `UNCOVERED_BRANCHES` de keel-dotnet, así que los recorren `cs-syntax` y
  `cs-check`.
- `keel-dotnet/test/notifications-1203.test.js`: la forma de G28 a G31. La suite de keel-dotnet, 1113/1113.
- `cs-check --fixtures --only=mailer-shadowed-enum-check,mailer-child-conditional-enum,notification-mailer,notification-mailer-mongo`:
  24/24 ensamblados sin warnings y 661 pruebas emitidas en verde. Falsado: con G28 y G29 revertidos, los dos sujetos dan
  exactamente los errores de la corrida (CS1061 sobre `FailureReason?` y CS0103 sobre el enum).
- `harness-check`: la sonda nueva `FL-PROBE-001-G` para la base con `StopDatabase`, comprueba que la sentencia del arnés
  falla y la ruta no responde 200, la levanta y espera a que el servidor vuelva a leer. 48/48. Con
  `--sabotage=db-lever` (StopDatabase sin parar) caen exactamente sus 3 pasos, como con los otros dos sabotajes.
- `mail-check`, en verde: `Support/Mail.cs`, con `AnswersAsync`, sigue compilando solo. `StopMailRelay` no tiene sonda en vivo:
  el diseño de `harness-check` (product-catalog) no tiene correo, y la palanca solo está medida por la compilación de
  notification-mailer.

- keel-nest y keel-go: la sonda de la palanca en su `harness-check` (`FL-PROBE-001-D` en keel-nest, que mide la palanca
  y el servidor vivo, porque recién generado todo handler que lee la base es un TODO; `FL-PROBE-001-H` en keel-go, con la
  ruta de `FL-PROBE-001-F`, que lee la base sin handler y mide además la reconexión). 29/29 y 33/33. Con
  `--sabotage=db-lever` cae exactamente la sonda y lo que arrastra: 3 pasos en keel-nest y 4 en keel-go, su lista
  declarada. keel-nest arrastraba el mismo hueco que keel-dotnet: no sembraba el realm y sus sondas iban sin token.
  Ahora siembra, y las sondas llevan `probeAuth()`, con la credencial del SMOKE-4 de `harness-smoke.test.ts`.

De paso, `harness-check` de keel-dotnet estaba roto de antes, con el mismo defecto que el de keel-go. No sembraba el realm
(`up.sh` ya no lo hace), así que el humo caía y la suite no llegaba a ejecutarse. Además, sus sondas pedían sin token a
una API con seguridad y recibían 401. Ahora siembra con `init-keycloak.sh`, y las sondas llevan `ProbeAuth()`, la
credencial del SMOKE-4 leída de `HarnessSmoke.cs`.

## designGaps

Ninguno.
