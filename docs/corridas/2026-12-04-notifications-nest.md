# Corrida de `notifications` con keel-nest en keel-registry, sobre la v0.4.0

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `notifications` v0.4.0 (relacional, 8 capas: api, domain, mail, messaging, persistence, security, use-cases, service) |
| Stack | `postgresql · rabbitmq · keycloak` |
| Generador | `keel-nest@0.3.0` (en `f8777dd8`) |
| Modelo del agente | sin anotar |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK** (94/94 unitarias; baseline OK y verificado en vivo) |
| Huella del agente | 392 archivos registrados por `build`, 0 adoptados, **37 reescritos**, 0 borrados |
| Huecos del diseño | 0 |
| Huecos del generador | 4: G32 a G35 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-nest`, commit `e0576eb`
(«Generado desde specs/notifications v0.4.0»). Es una generación desde cero; el commit ya incluye lo que tocó el agente.

## La huella

El diseño se renderizó en memoria con `planService` y se comparó archivo a archivo: 355 de 393 idénticos. De los 37
reescritos, 22 son handlers y 5 entidades (TODO legítimos). Hay además los tres puertos de repositorio y sus adaptadores, con
`listMessages`, `listVersions`, `findActiveByAddresses`, `listActive`, `findQueuedIds` y `findPurgeCandidates`, que son las
mismas consultas de negocio que en las corridas de keel-dotnet y keel-go. A eso se suman `broker-bindings.ts` (TODO de la
skill), `README.md` (la sección de despliegue que pide el paso 5 del pipeline), `notifications-scheduler.ts` (G33) y
`use-case-module.ts` (G34). El adaptador de `EmailTemplate` esconde G32.

## Arreglos

- **G32 — el relevo con un enum.** El relevo de un índice único condicionado sobre una hija (`childReliefLines`,
  `repositories.js`) escribía el valor guardado como literal: `child.status === 'ACTIVE'`. No compilaba (TS2367: el campo
  del ORM es el enum de TS). Además era la CONSTANTE y no el valor guardado (`'active'`), así que con el tipo forzado tampoco
  habría casado en la base. Ahora va cualificado (`TemplateVersionStatus.ACTIVE`) con su import. Es el G29 de keel-dotnet
  en otra forma: el sujeto `mailer-child-conditional-enum` ya existía, pero solo lo recorría keel-dotnet. keel-spring
  cualifica el enum y keel-go pasa la constante como parámetro del SQL.
- **G33 — la operación programada con salida.** El disparador del reloj declaraba `Promise<void>` y devolvía el
  `dispatch`, que con `output` es `Promise<Output>` (TS2322). Ninguna de las doce operaciones con `schedule` de las fixtures
  declaraba salida. Ahora es `async` y espera el despacho (`scheduling.js`). keel-dotnet ya hacía `await`; keel-spring y
  keel-go descartan el resultado.
- **G34 — el caso de uso no podía loguear.** Es el G30 de keel-dotnet. El diseño dice «un rebote transient solo se registra
  en el log», la convención pedía `new Logger(Contexto)` y depcruise prohíbe Nest en `src/application`. El agente se
  inventó el puerto y **editó `use-case-module.ts`, que es de build**: un `--refresh` habría borrado el provider y el
  arranque habría caído por DI. Ahora build emite el puerto `ApplicationLog` (`log`/`warn`/`debug`, sin `error`: en
  application un fallo se lanza, y `check-logging.sh` lo veta), su adaptador `NestApplicationLog` sobre el Logger de Nest y
  el provider (`mediator.js`). El agente de código y `observability.md` lo dicen. El puerto del agente llamaba `info` a lo
  que aquí es `log`, el nombre que reconoce la regla de `check-logging.sh`.
- **G35 — el marcador escapado.** `literalMarkers` reescribía también `\{{name}}`, el escape de Handlebars. Por eso el
  correo decía `{{this.[name]}}` en vez de `{{name}}`. El agente escapaba así los `{{` mal formados de una versión
  anterior a la v0.2.0 (`TemplateMarkers`). Lo que contó el informe (los tabuladores dentro de `{{ }}`) es la gramática del
  diseño, que escribe el agente; el defecto del generador es no respetar el escape. **Estaba en los cuatro**: lo
  confirmaron los cuatro `mail-check` con los casos nuevos MK-5 y MK-6 (`keel-core/src/lib/gen/mail-message.js`). El arreglo
  es no reescribir un `{{` precedido de barra: un lookbehind en TS, C# y Java, y en Go la comprobación del byte anterior,
  como la triple. La barra escapada (`\\{{name}}`) no es contrato: Handlebars.js, Handlebars.Net y raymond escriben una
  barra y la variable, y Handlebars.java una barra y el marcador literal. Por eso no hay caso neutral para ella.

Descartado como defecto del generador: la lista fija de `serviceClients` en el listener (prosa de `trustedPublishers`) y
los finders escritos a mano (inputs sin `filter`), como en las corridas de keel-dotnet y keel-go.

## Redes

- `keel-core/test/helpers/scheduled-output-designs.js` (G33) y `enum-shadow-designs.js` (G32), en `DERIVED_SILHOUETTES` de
  keel-nest. Falsado con `ts-check --only=…`: sin los arreglos, TS2367 en `application-repository-impl.ts` y TS2322 en
  `job-scheduler.ts`. Con ellos, el `ts-check` entero da 13/13 (81 siluetas en strict y sus pruebas emitidas).
- `db-check --subject=mailer-child-conditional-enum` (G32): 16/16 en PostgreSQL y MySQL. Con `--sabotage=child-relief` caen
  exactamente las dos sondas del relevo en los dos motores.
- `keel-nest/test/application-log.test.js`: el puerto, el provider y el adaptador emitido EJECUTADO (G34), y la forma de G32
  y G33.
- `mail-check` de los cuatro (G35): en verde. Con `--sabotage=marker-escape`, caen exactamente MK-5 y MK-6 en keel-nest,
  keel-spring y keel-dotnet, y la prueba emitida del renderizador en keel-go. El sabotaje deja el código como antes del
  arreglo, y la primera medición de keel-go, sin arreglo, cayó solo en esos dos.
- Suites: keel-core 1764, keel-nest 1310, keel-spring 2147, keel-dotnet 1113 y keel-go 1789, en verde. Una prueba de
  keel-spring fijaba el patrón viejo del marcador y se actualizó.
- Un `mail-check` de keel-spring cayó con ECONNRESET contra la API de Mailpit mientras corrían en paralelo `ts-check` y las
  suites. A solas, en verde: era contención.

## designGaps

Ninguno.
