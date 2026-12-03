# Corrida de `notifications` con keel-go en keel-registry, sobre la v0.4.0

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `notifications` v0.4.0 (relacional, 8 capas: api, domain, mail, messaging, persistence, security, use-cases, service) |
| Stack | `postgresql · rabbitmq · keycloak` |
| Generador | `keel-go@0.3.0` (después de `b10da82e`, G24) |
| Modelo del agente | sin anotar |
| Diseño listo al generar | sí |
| Matriz final | **40/40 OK** (sin arbitrajes, según el informe del agente) |
| Huella del agente | 369 archivos registrados por `build`, 0 adoptados, **35 reescritos**, 0 borrados |
| Huecos del diseño | 0 |
| Huecos del generador | 3: G25 a G27 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-go`, commit `8a2b760`
(«Generado desde specs/notifications v0.4.0»). Es una generación desde cero; el commit ya incluye lo que tocó el agente.

## Lo que pasó

La primera corrida dio 9 FALLO y 3 OMITIDO: ningún correo salía. El agente encontró la causa (el `MAIL FROM` con el nombre
visible del remitente), parcheó `sender.go` con la autorización del diseñador y lo declaró en `INFORME-GENERACION.md`. La
segunda corrida falló por servidores huérfanos de la primera; los mató a mano. La tercera, 40/40, tardó 2316 s, así que
subió el `-timeout 30m` del script de puntuación a `90m`.

## La huella

De los 35 reescritos, 31 son TODO legítimos (los 22 `_handler.go`, los 7 `_behavior.go` y las consultas de negocio de
`email_message` y `suppressed_address`, dominio y motor) y `cmd/server/broker.go` y `README.md` se sembraron para el agente.
Los dos que llevan la cabecera de build son los dos primeros arreglos: `internal/infrastructure/smtp/sender.go` e
`infra/score-scenarios.sh`.

## Arreglos

- **G25 — el sobre SMTP con el nombre visible.** El diseño congela en el mensaje `senderName` y `senderAddress`
  (`mail.sender.source: data`), así que el From llega como `"Acme Avisos" <avisos@…>`; el adaptador de keel-go lo escribía
  tal cual en `MAIL FROM:<…>` y en cada `RCPT TO`, y el relay lo rechazaba. Solo Go: nodemailer, MailKit y JavaMail sacan el
  sobre de la dirección ya analizada. Ahora el sobre lleva `netmail.ParseAddress(…).Address` y la cabecera conserva el
  nombre (`keel-go/src/scaffold/mail.js`). Red: `TestProbeNamedSenderAndRecipient` de `mail-check`, falsada con
  `--sabotage=envelope-name`. Ninguna sonda usaba un remitente con nombre.
- **G26 — el techo fijo de la suite.** `score-scenarios.sh` pasaba `-timeout 30m` a `go test`, y una suite VERDE de este
  diseño tarda 39 minutos: las esperas del arnés salen del diseño (correo, barridos) y su suma crece con él. Los otros tres
  generadores no ponen techo a la suite. Ahora `-timeout 0` (`integration-tests.js`).
- **G27 — el servidor huérfano.** `TestMain` solo para el servidor si `m.Run()` vuelve; el pánico de `-timeout` (o un
  Ctrl+C) mata el binario de prueba sin pasar por ahí, y el servidor seguía vivo, consumiendo de la cola y escribiendo en
  la base de la corrida siguiente. Ahora el arnés lo lanza con una tubería en stdin que nunca escribe y
  `KEEL_FLOW_PARENT=stdin`, y el `main.go` emitido, solo con esa variable, se apaga en orden cuando la tubería se cierra
  (`server.js`, `integration-tests.js`, `statement-count.js`). Red: el paso «el servidor muere con el arnés» de
  `harness-check`, falsado con `--sabotage=orphan`.

De paso, `harness-check` de keel-go estaba roto de antes: no sembraba el realm (desde que `up.sh` dejó de hacerlo, el
README pide `init-keycloak.sh`) y todo el humo caía. Ahora lo siembra. Además, sus sondas de puntuación pedían rutas sin
token y `product-catalog` tiene seguridad, así que contestaban 401 donde esperaban 404: seis pasos en rojo. Ahora cada
sonda lleva `probeAuth(s)`, con la credencial que el propio arnés emitido usa en su humo (la expresión del SMOKE-4 de
`harness_smoke_test.go`, leída del proyecto generado, no copiada). `harness-check` queda en 32/32.

Descartado: el WARN «el intento de envío falló sin respuesta concluyente» sin el `Detail` del error está en el handler
`send_queued_message_command_handler.go`, que escribe el agente; keel-go no emite ese texto.

El proyecto de keel-registry conserva su parche de `sender.go` y su `90m`: los dos están reescritos, así que
`keel-go build --refresh` no los pisará.

## designGaps

Ninguno.
