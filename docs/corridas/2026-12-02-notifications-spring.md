# Corrida de `notifications` con keel-spring en keel-registry, sobre la v0.4.0

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `notifications` v0.4.0 (relacional, 8 capas: api, domain, mail, messaging, persistence, security, use-cases, service) |
| Stack | `postgresql · rabbitmq · keycloak` |
| Generador | `keel-spring@0.4.0` (después de `64acb600`) |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **111/111 OK** (43 flujos, sin arbitrajes, según el informe del agente) |
| Huella del agente | 412 archivos registrados por `build`, 0 adoptados, **41 reescritos**, 0 borrados |
| Huecos del diseño | 0 |
| Huecos del generador | 5: G18 a G22 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\notifications-spring`, commit `3b96fc4`
(«Generado desde specs/notifications v0.4.0»). Es una generación desde cero, no una evolución.

## Lo que pasó

Verde a la primera, y aun así con cinco defectos del generador, que el agente rodeó: tres los declaró en su informe, uno lo
presentó como decisión propia (la versión del reclamo) y el del README lo corrigió sin decirlo. Regenerado en memoria con
`planService`, fuera de los TODO quedan los puertos y adaptadores de tres raíces (consultas que el diseño da en prosa, más
G18 y G19) y `messaging.yaml` en los cuatro perfiles (`trusted-sources`, la lista de emisores que sale de la prosa de
`trustedPublishers`).

El agente de calidad lanzó una segunda suite con la primera en marcha y la repitió limpia. Es un incidente de proceso: a
vigilar si vuelve.

## Arreglos

- **G18** (keel-spring): el finder de una clave natural enum no importaba su tipo y el proyecto recién generado no
  compilaba. Ahora lo trae `naturalKeyParams`. Sujetos `mailer-enum-key` y `mailer-mongo-enum-key`.
- **G19** (los cuatro, grave): el reclamo de cola y la guarda cambiaban el estado sin subir la versión, así que una copia
  leída antes pisaba el estado reclamado con el correo ya enviado. `claimVersionColumn` en keel-core; GV-1 y
  `--sabotage=claim-no-version`.
- **G20** (los cuatro): `{{name}}}` no compila en ningún motor de Handlebars, así que una plantilla que el diseño acepta
  acababa en `delivery-error`. `MARKER_CASES` y `--sabotage=marker-brace`.
- **G21** (los cuatro): `MailMessage` reserva `Message-ID` y no daba otra forma de ponerlo; el agente sustituyó el
  `JavaMailSender` de Boot entero. Ahora hay `messageId` y `mail.message-id-domain`; `--sabotage=message-id`.
- **G22** (keel-spring): el README describía las credenciales del relay SMTP como las de un cliente HTTP.

Al pasar las redes salió G23 (unicidad repetida en relacional), que no es de esta corrida: está en el plan.

El plan, con lo que se midió por el camino, en `PLAN-CORRIDA-NOTIFICATIONS-1202.md`.

## designGaps

Ninguno. Para `/keel-evolve`: `listSuppressedAddresses` puede declarar su `where` (status active) y build le daría finder.
