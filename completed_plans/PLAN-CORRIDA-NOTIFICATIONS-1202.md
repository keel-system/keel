# Plan: defectos del generador en la corrida notifications-spring del 2026-12-02

## Estado

**Cerrado (2026-12-02).** G18 y G22 en keel-spring; G19, G20, G21 y G23 en los cuatro. Registro:
`docs/corridas/2026-12-02-notifications-spring.md`.

Lo que se ejecutó al final, tras G23: `npm test` de los seis paquetes; `db-check` y `doc-check` de keel-nest, keel-dotnet y
keel-go (PostgreSQL, MySQL y MongoDB); `go-check --fixtures --no-race`; la compilación de
los dos diseños `*-enum-key` en los otros tres; y en keel-spring `lifecycle`, `history`, `read-scope`, `finder`,
`precondition`, `relief`, `invariant` y `claim-check` sobre `payment-checkout`, `-mongo` y `notification-mailer`. Antes de
G23, sin repetir después: `batch-check`, `timer-check`, el resto de `claim-check` y los `mail-check`.

Lo que cambió al ejecutarlo:
- G20: `{{!}}` no vale en Handlebars.Net. La forma que da lo mismo en los cuatro motores es `{{…~}} }`, con el `~` que se
  come el espacio.
- G19, documental de keel-spring: `MongoTemplate.findAndModify` ya sube la `@Version` (GV-1 lo mide). También la sube en
  el arriendo del rescate, al contrario que los demás: si el envío acaba entre el arriendo y la transición, pierde el
  envío y no el rescate. Se deja así; es la ventana que el diseño ya acepta.
- `claim-check` sobre `notification-mailer` llevaba roto desde el contrato del save: la muestra no sabía fabricar un
  patrón con un grupo opcional ni una lista con `minItems`. Arreglado en `finder-probes.js`.
- **G23, un defecto más, que no es de esta corrida**: lo destapó `read-scope-check` al pasar las redes. Un campo `unique`
  con un índice único sobre él (para darle su `error`) salía en relacional como dos constraints con el mismo nombre:
  keel-go no compilaba, `PersistenceErrors` de keel-spring no se cargaba, y keel-nest y keel-dotnet repetían la fila.
  Lo funde `foldUniqueFieldIndexes` en el modelo neutral.
- Las demás sondas rotas eran viejas, no regresiones: el umbral de reconciliación enlazado a un parámetro (DSL 2.33) en
  keel-dotnet y keel-go, el stack sin resolver en `read-scope-check`, PD-2 y LC-8 tras el contrato del save, y el patrón
  declarado en el campo en las muestras de keel-spring. PD-2 documental no puede caer con `pd-log-value`: al aspecto le
  llega el error del diseño y no el del motor; lo dice el script.
- El diseño notifications tiene un solo reclamo que cambia el estado (la guarda).

Queda fuera: regenerar notifications-spring con `build --refresh` para que reciba G20.

Abierto después, el 2026-12-03: keel-go ya genera el value object persistido con campos opcionales, así que admite este
diseño (`keel-go check`: «Factible, sin avisos»). Salió G24: dos value objects obligatorios en una entidad no compilaban.
Lo emitido desde notifications pasa `go build` y `go vet`; no se ha hecho ninguna corrida con él.

## Context

Evaluación de `keel-registry/services/notifications-spring` (commit `3b96fc4`, diseño v0.4.0, PostgreSQL, RabbitMQ,
Keycloak, sin telemetría). El pipeline terminó. El informe del agente da 111/111 escenarios, 0 arbitrajes y 0 huecos
del diseño; no he vuelto a ejecutar la suite.

Huella: 412 registrados por `build`, 0 adoptados, **41 reescritos**, 0 borrados. Regenerado en memoria con `planService`
(`D:\keel-eval\regen-notif.mjs`) y comparado archivo a archivo. 30 de los 41 son TODO legítimos o README. Fuera de los
TODO: puertos y adaptadores de tres raíces (consultas que el diseño da en prosa, más G18 y G19) y `messaging.yaml` ×4.

**Sí hay defectos del generador: cinco.** El informe traía tres (G18, G20, G21), presentaba G19 como decisión propia y
no mencionaba G22.

| Id | Defecto | Gravedad | Dónde |
|---|---|---|---|
| G18 | `findBy<Clave>` con clave natural ENUM sin su import: **no compila** | alta | solo keel-spring |
| G19 | El reclamo de guarda y el de cola cambian el estado sin subir la versión optimista | **grave** | spring (relacional), nest, dotnet y go |
| G20 | `{{name}}}` (marcador seguido de `}`) no compila en Handlebars y el correo acaba en `delivery-error` | alta | spring y nest medidos; dotnet y go por medir |
| G21 | `MailMessage` reserva `Message-ID` y no ofrece otra forma de fijarlo | media | los cuatro |
| G22 | El README describe `MAIL_USERNAME`/`MAIL_PASSWORD` como «de un cliente HTTP saliente» y no describe `MAIL_HOST`/`MAIL_PORT` | baja | keel-spring |

## Arreglos

### G18 — import del enum de la clave natural
`naturalKeyParams` (`keel-spring/src/scaffold/repositories.js:70`) devuelve solo los imports del miembro; en un enum
están vacíos. `occupantFinders` y `uniqueFieldFinders` ya lo corrigen cada uno por su lado con `domainTypeImport`.
- Mover ese `domainTypeImport` a `naturalKeyParams` y quitar los dos parches. Cubre también el finder por lote.
- Comprobar `document-repositories.js` (mismo finder) y que keel-nest/dotnet siguen bien: nest importa el tipo; dotnet
  se confirma compilando.
- Red: diseño con `naturalKey: [key]` enum como silueta de `compile-check` (y en `java-syntax`/test de repositorios
  afirmando el import en puerto, Spring Data y adaptador, en las dos ramas). Falsar quitando el import.

### G19 — el reclamo sube la versión
Sin esto: A lee el mensaje `queued` (v0) y ve una supresión; B lo reclama (`sending`, sigue v0) y envía; el save de A
pasa la comprobación y pisa `sending` con `failed`. Sale un correo y se publica `EmailDeliveryFailed`. Lo mismo con una
cancelación concurrente sobre un reclamo de cola. El agente lo arregló a mano en el JPQL (`lockVersion + 1`).
- Regla común: **todo reclamo que cambia el ESTADO sube la versión en la misma escritura**, si la raíz usa bloqueo
  optimista (`usesOptimisticLocking`; respetar `declaresLockVersion` y versión nula). El **arriendo** del rescate no
  cambia de estado y no la sube: quien sigue enviando tiene que poder cerrar su fila.
- keel-spring `src/scaffold/claim.js`: JPQL de `guardJpaRepositoryMethods` y de `jpaRepositoryMethods` (rama no
  `stalled`). Documental: confirmar primero que `MongoTemplate.findAndModify` ya sube la `@Version`; si es así, no tocar.
- keel-nest `claim.js` (cola y guarda) y sus reclamos de `document-repositories.js`; `lockVersion` es `@Column`, no
  `@VersionColumn`, así que TypeORM no la sube.
- keel-dotnet `claim.js` (los dos SQL) y la rama documental.
- keel-go `claim.js` (`update`), `mail.js` (guarda relacional y documental) y `document-repositories.js`.
- Revisar con la misma regla los reclamos de pagos (`payment-sweep-claim.js` ×4) y de reconciliación. Si son arriendos,
  no se tocan; se deja escrito.
- Red: caso **GV-1** en las sondas de guarda que ya existen: leer el agregado, reclamarlo, guardar la copia vieja →
  conflicto de versión y la fila sigue en el estado del reclamo; el save del agregado que devolvió el reclamo sí pasa.
  Igual para el reclamo de cola. Y que el arriendo del rescate no sube la versión donde hoy no la sube. Van en
  `claim-probes.js` de keel-spring (`claim-check`) y en `db-check`/`doc-check` de los otros tres (`guardClaimsFor` en
  `db-probes.js`, `db-check.js`). Sabotaje `claim-no-version`: verde = cae exactamente en GV-*.
- Sujetos existentes: `notification-mailer` y `-mongo` (guarda), `job-dispatch` y `-mongo` (cola).

### G20 — el `}` literal tras un marcador
Medido: `{{amount}}} x` y `{{[amount]}}} x` son error de parseo en handlebars.java 4.4.0 y en handlebars.js;
`{{[amount]}}{{!}}} x` da `5} x` en los dos. Hoy `literalMarkers` excluye el marcador con `(?!})`.
- Quitar el lookahead (la triple llave ya la excluye el lookbehind `(?<!{)`) y, si lo que sigue es `}`, emitir el
  comentario vacío `{{!}}` detrás del marcador. `{{{name}}}` se queda como está.
- Los cuatro: `src/scaffold/mail.js` de cada generador (en go, la condición `triple`). Medir antes Handlebars.Net y
  raymond; si alguno no acepta `{{!}}`, usar ahí la forma que sí acepte, con el mismo resultado.
- Casos como datos neutrales, en `keel-core/src/lib/gen/mail-message.js` (`MARKER_CASES`: `{{a}}}`, `{{ a }}}}`,
  `{{log}}}`, `{{a}}{{b}}`, `{"x":{{a}}}`), que ejecutan el `mail-check` de los cuatro y `keel-nest/test/mail.test.js`.
  Falsar restaurando el lookahead (`--sabotage=marker-brace`; keel-spring no tiene aún sabotajes en su `mail-check`).

### G21 — Message-ID propio
El diseño pide que su parte local sea el id del agregado, para asociar los rebotes. La cabecera sigue reservada; lo que
falta es un campo.
- `MailMessage` gana un campo opcional `messageId` (la **parte local**), validado como dot-atom en el constructor (un
  valor inválido es un error, como el nombre de cabecera). Patrón neutral en `mail-message.js`. Los constructores
  actuales de keel-spring se conservan.
- El adaptador compone `<local@dominio>`; el dominio es despliegue: `mail.message-id-domain` (`MAIL_MESSAGE_ID_DOMAIN`),
  y sin él, el del remitente. Sin `messageId`, todo queda como hoy.
- keel-spring: `mime.setHeader("Message-ID", …)` basta si `JavaMailSenderImpl` conserva el explícito tras
  `saveChanges()`; confirmarlo en `mail-check`. nodemailer: `messageId`; MailKit: `MimeMessage.MessageId`; keel-go: su
  mensaje en `mail.js`.
- Skill de correo de los cuatro (`keel-<tech>-mail`): «si el diseño pide un Message-ID propio, usa `messageId`».
- Red: sonda en `mail-check` de los cuatro (Mailpit da el `MessageID`: parte local, dominio configurado, dominio por
  defecto y parte local inválida rechazada), con sabotaje `message-id`.

### G22 — README
`keel-spring/src/scaffold/readme.js`: añadir `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME`, `MAIL_PASSWORD` a la tabla de
descripciones exactas (gana al patrón `/_USERNAME$/`). Un caso en su test.

## Lo que NO es defecto del generador

- **`listMessages.recipient`, `listActive`, `findActiveAmong`, selección de la purga**: consultas que el diseño da en
  prosa. `listSuppressedAddresses` podría declarar `where` (DSL 2.22): nota para `/keel-evolve`.
- **`trusted-sources` en `messaging.yaml`**: la regla «source = serviceClient con `notification:send`» solo está en la
  prosa de `trustedPublishers`; los tres nombres salen de `security.serviceClients`.
- **keel-go rechaza el diseño** (campo opcional en `SenderSnapshot`): es su frontera escrita y `check` lo dice. Un
  diseño real lo pide ya: candidato a abrirse, fuera de este plan.
- **Segunda suite lanzada a la vez por el agente de calidad**: incidente de proceso, se repitió limpia. Observar si
  vuelve.
- **`{{` mal formado de una versión anterior a la v0.2.0**: no puede existir en un servicio nuevo. Pendiente solo si se
  migran datos.

## Orden de ejecución

Secuencial desde main, sin subagentes, keel-spring → keel-nest → keel-dotnet → keel-go dentro de cada punto:
1. G18 + G22 (solo keel-spring). Commit.
2. G19 en los cuatro. Commit.
3. G20 en los cuatro. Commit.
4. G21 en los cuatro. Commit.
5. Registrar la corrida en `docs/corridas/2026-12-02-notifications-spring.md` con las etiquetas fijas. Copiar este plan
   a `PLAN-CORRIDA-NOTIFICATIONS-1202.md` en la raíz con su § Estado, y actualizar las filas de `CLAUDE.md` y las
   `.claude/rules/` que toque.

El proyecto generado no se toca. Tiene G20 vivo: publicar una plantilla con `{{x}}}` se acepta y su correo falla. Se
corrige con `keel-spring build --refresh` tras el paso 4. Para adoptar G21 hay que retirar `MessageIdMailConfig` y pasar
`messageId` en el handler; `EmailMessageJpaRepository` está reescrito por el agente y ya sube la versión.

## Verificación

- `npm test` desde **Git Bash** (desde PowerShell hay falsos rojos), temporales en `D:`.
- keel-spring: `compile-check` (con la silueta de G18), `claim-check` sobre `notification-mailer`, `-mongo` y
  `job-dispatch` (PostgreSQL y MySQL), `mail-check`.
- keel-nest, keel-dotnet, keel-go: `db-check` (PostgreSQL y MySQL), `doc-check` y `mail-check`, con todos los sujetos si
  se toca el generador de sondas; `cs-check` y `go-check` de las fixtures de correo.
- Cada sabotaje nuevo en rojo exactamente en sus casos, en cada generador.
- Final: repetir `D:\keel-eval\regen-notif.mjs spring` y comprobar que los tres archivos de `SenderSettings` salen
  iguales a los del proyecto (salvo el orden de imports) y que los dos reclamos llevan la versión.
