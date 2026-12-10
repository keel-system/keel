---
name: keel-spring-mail
description: Guía del correo saliente (capa mail) en un proyecto generado por keel-spring — qué generó build y qué te toca a ti, cómo se compone un mensaje, y las dos defensas que no puedes quitar. Usar cuando el diseño declara la capa mail.
---

# Correo saliente (capa `mail`)

**Lee esto antes de escribir la primera línea de un handler que manda correo.** El
reparto aquí no es el habitual del generador: build genera **más** de lo que sueles
esperar, y lo que te queda es más pequeño y más de negocio.

## Antes de empezar

- Aplica solo si el diseño declara la capa `mail` (mira `specs/mail.keel.yaml`).
- Lee ese artefacto entero: es corto y cada campo cambia el código.
- Sigue estrictamente `{{keel:docs}}/conventions/mapping.md`; la estructura de paquetes está en `{{keel:docs}}/conventions/project-layout.md`.

## Qué dejó listo build — y qué NO vas a escribir

| Ya está | Dónde |
|---|---|
| Dependencias (`spring-boot-starter-mail`, Handlebars) | `build.gradle` |
| Configuración SMTP por perfil, con timeouts | `parameters/<perfil>/mail.yaml` |
| Mailpit en la infraestructura de prueba, con su sondeo y su purga | `infra/` |
| El value object del mensaje | `domain/mail/MailMessage` |
| El puerto de salida | `application/port/out/MailSender` |
| **El adaptador SMTP completo** | `infrastructure/mail/SmtpMailSender` |
| El puerto y el adaptador de renderizado | `TemplateRenderer`, `infrastructure/mail/HandlebarsTemplateRenderer`; con `templating.syntax: markers`, `infrastructure/mail/MarkerTemplateRenderer` (la gramática cerrada de marcadores, entera, y `markers(source)` en el puerto) |

> **No escribas otro adaptador de correo, no toques el que hay, y no cambies el
> motor de plantillas.** No es una regla de estilo: las dos cosas que ese código
> hace y que nadie recuerda hacer están explicadas en `references/security.md`, y
> quitarlas no rompe ninguna prueba — el correo sale igual, y sale mal.

## Lo que sí te toca

Componer el `MailMessage` dentro del handler de las operaciones que
`mail.sentBy` declara, y llamar a `mailSender.send(...)`. Eso es lógica de negocio
y por eso es tuya: qué plantilla se elige, con qué variables se rellena, qué pasa
si falta una, y cuándo exactamente sale el correo respecto a la transacción.

```java
String subject = templateRenderer.render(Part.SUBJECT, cacheKey, template.subject(), variables);
String html = templateRenderer.render(Part.HTML, cacheKey, template.bodyHtml(), variables);
String text = templateRenderer.render(Part.TEXT, cacheKey, template.bodyText(), variables);
mailSender.send(new MailMessage(sender, null, List.of(recipient), List.of(), subject, html, text));
```

Se renderiza solo lo que la operación compone en ese momento. Lo que el diseño congela ya interpolado (un asunto renderizado al aceptar la petición y guardado en la entidad) se usa tal cual: renderizarlo otra vez lo deja sin la transformación que se le aplicó al congelarlo (un truncado, por ejemplo), y el correo no dice lo que se guardó.

Si el diseño pide **cabeceras propias** (p. ej. un `X-…` con el id del envío, que el proveedor
devuelve con el rebote), van en el último argumento: `new MailMessage(…, text, Map.of("X-Notification-Id",
id))`. El constructor las sanea y rechaza las que el mensaje ya compone (`From`, `To`, `Bcc`,
`Subject`, `Content-*`…): no las añadas en el adaptador.

Si el diseño pide un **Message-ID propio** (que su parte local sea el id del agregado, para asociar un rebote), va detrás
de las cabeceras: `new MailMessage(…, text, Map.of(), id.toString())`, solo la parte local. El dominio lo pone el
adaptador: `mail.message-id-domain` (`MAIL_MESSAGE_ID_DOMAIN`) o, sin él, el del remitente. No sustituyas el
`JavaMailSender` para ponerlo.

**Un fallo de envío puede ser PARCIAL.** El transporte va con `sendpartial=true`: si el relay
rechaza a un destinatario y acepta a otro, el correo sale para los aceptados y `send` lanza
igualmente `MailDeliveryException`. Decide con lo que trae, sin desenvolver la causa ni escribir
otro puerto: `partial()` (¿salió para alguno?), `accepted()`, `rejected()` (los 5xx de su
`RCPT TO`) y `detail()` (la respuesta del relay). Qué desenlace es lo dicen las reglas de la
operación (por ejemplo, el destinatario principal); sin regla, tratarla siempre como «no salió»
da por fallido un correo que ya llegó.

Tres decisiones que el diseño ya tomó y que tienes que respetar:

0. **La parte (`Part`) decide el escapado**: HTML escapa las variables, TEXT y SUBJECT no. No
   la metas en la clave ni deshagas el escapado a mano: lo resuelve el renderizador.
   Y la operación que **da de alta** una plantilla la valida con `templateRenderer.compile(source)`
   por cada parte —sin cachear— y traduce `TemplateRenderException` al 422 que declare el diseño:
   inyecta `TemplateRenderer` en su handler tú mismo, porque esa operación no envía correo y
   build no puede saber que es la de alta.
1. **`cacheKey` identifica contenido, no plantilla.** Dos contenidos distintos no
   pueden compartir clave: la caché serviría el viejo para siempre. Si el diseño
   versiona las plantillas, la versión va en la clave. Y el inquilino: dos aplicaciones
   pueden tener la misma clave y versión con contenidos distintos, así que la clave es el
   id de la versión o su clave natural ENTERA (aplicación incluida); sin ella el correo
   de una sale con la plantilla de la otra.
2. **El remitente sale de donde diga `mail.sender.source`.** Con `data`, de un dato
   del servicio; el respaldo lo aplica el adaptador, tú no.
3. **Dónde va el `send` respecto a la transacción.** Ver abajo.

## Lo que más cuesta arreglar después: dónde sale el correo

Un correo que sale **no lo deshace ningún rollback**. Si el `send` va dentro de la
transacción y algo falla después, el destinatario ya lo ha recibido y la fila no
existe. Si va fuera y el proceso muere en medio, la fila existe y el correo no salió
nunca.

Mira qué dice el diseño antes de elegir:

- Si la operación responde **aceptando el encargo** (un `202`, o cualquier salida
  que no prometa que el correo ya salió), el envío va **después** de confirmar la
  transacción, y el estado de la entidad es lo que registra el desenlace. Es lo que
  impide que la disponibilidad del proveedor entre en la transacción de quien llama.
- Si la operación promete el correo en su respuesta, no hay salida buena: díselo al
  orquestador como `designGap` en vez de elegir por tu cuenta.

Y en cualquiera de los dos casos: la operación tiene su guarda de repetición
(`idempotency` o una transición) porque **un reintento manda un segundo correo**.
Respétala; no la sustituyas por una comprobación previa, que no cierra la ventana
entre dos peticiones simultáneas.

### Cuando quien envía es un barrido

Si la operación de `sentBy` es `internal: true` y la invoca un barrido (su `<Operación>ScheduleTimer`, o un `@Scheduled`) por cada
elemento de su tanda —el caso normal de una cola de salida—, la guarda de la transición
**tiene que confirmar antes del envío**. Y eso no ocurre solo: el handler corre dentro de la
transacción que abre el mediator, así que una transición hecha en memoria no existe para
nadie hasta el `save()` final, que cae DESPUÉS del envío. Si el proceso muere en medio, la
transacción revierte, la fila vuelve a estar disponible y el ciclo siguiente manda un
**segundo correo a una persona real**. Y el estado intermedio (`sending`) no llega a existir
nunca, con lo que un rescate por marca de tiempo no encuentra jamás a sus candidatos.

Cuando el diseño declara ese estado intermedio —`A → B` y, en la misma operación, `B → C`—
`build` genera el reclamo y **empieza por ahí**: `claimFor<Operación>(id)` en el puerto de la
raíz, que hace la transición en una escritura condicional con transacción propia
(`REQUIRES_NEW`) y devuelve el agregado ya reclamado, o vacío si otra ejecución llegó antes
—esa es la carrera perdida: NO envíes, y termina como digan las reglas, sin efecto o con
el error que el diseño declare—. La nota del stub lo nombra, y el gate `mailDelivery` de
`infra/check-idempotency.sh` comprueba que lo llames: ningún escenario `FL-*` puede ver
fallar esto, porque ninguno mata la aplicación entre el envío y el commit.

Aparte de la guarda queda el argumento del pool: bajo la transacción del llamante, una tanda
de N elementos la retiene durante N latencias del proveedor. Para eso está la segunda
variante del puerto `CommandDispatcher` —`dispatchWithoutTransaction(...)`, que `build`
genera junto a la transaccional— y `mediator.dispatchWithoutTransaction(...)` en el
scheduler. `build` avisa de la forma («operación interna sin ningún disparador generado»)
pero **no elige por ti** quién invoca a quién. Detalle completo en
`{{keel:docs}}/conventions/concurrency.md` § *El reclamo con una llamada externa en medio*.

## Qué NO cubre Mailpit

Tres cosas que solo se prueban contra un proveedor real, y conviene no descubrirlas
tarde:

- **Rebotes y quejas.** Mailpit no rebota nada: rechaza en el `RCPT` cuando el arnés se lo
  pide (`relayRejectsRecipients()`), que es el fallo síncrono con el que se llega a `failed`,
  pero un rebote que llega DESPUÉS de aceptar no existe. Si el diseño tiene lista de
  supresión alimentada por un webhook del proveedor, ese camino se ejercita
  invocando el endpoint con un payload de ejemplo, nunca provocando un rebote.
- **Entregabilidad.** Que el correo salga no es que llegue a la bandeja de entrada.
  SPF, DKIM, DMARC y la reputación del remitente son trabajo de DNS y de proveedor.
- **Los límites del proveedor.** Tamaño máximo del mensaje (10–25 MB según cuál, y
  los adjuntos viajan en base64, que infla un 33 %) y envíos por segundo. Mailpit lo
  acepta todo.

## Validación

Desde devtools: `curl -sf http://mailpit:8025/api/v1/info`. Desde el host, la
interfaz está en `http://localhost:8025` y la API bajo `/api/v1` — es la misma que
usa el arnés (`awaitMailTo`, `lastMailTo`, `mailSubject`…), así que lo que veas ahí a
mano es exactamente lo que puede afirmar un escenario.

`bash infra/reset-db.sh` vacía el buzón junto al resto del estado. Recetas completas
en `{{keel:docs}}/conventions/infra-validation.md`.

## Referencias

| Archivo | Cuándo leerlo |
|---|---|
| `references/security.md` | **Antes de tocar `SmtpMailSender` o el renderizador.** Las dos defensas y por qué el motor es el que es. |
| `references/configuration.md` | Al pasar de local a un proveedor real, o al depurar la conexión SMTP. |
| `references/troubleshooting.md` | Cuando un escenario de correo falla y no sabes de qué lado está el fallo. |
