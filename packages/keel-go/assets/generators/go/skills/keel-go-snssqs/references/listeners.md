# Listeners de SNS/SQS en keel-go

El listener es la única pieza de la recepción que escribe el agente. Todo lo demás —el sondeo de la cola, el
reintento por visibilidad, la DLQ, el borrado— lo pone la conexión de build según lo que devuelva tu handler: **`nil`
es borrar el mensaje, un error es fallar**. Eso convierte cada `return` del handler en una decisión sobre si un
mensaje se pierde.

## Una cola por suscripción

De un topic de SNS no se lee: cada suscripción tiene **su cola propia** de SQS, suscrita al topic de su fuente con
raw delivery y un filtro por el message attribute `eventType` (`deps.Settings.Subscriptions[<e>].Queue`,
`snssqs.Subscriptions()` y el comentario de `messageListeners` las listan; las siembra `infra/init-messaging.sh`). Dos
suscripciones de la misma fuente tienen dos colas, y cada una recibe solo su tipo.

Por eso: **un listener por suscripción**, cada uno con `deps.SNSSQS.Consume(ctx, "<Suscripción>", handle)`. Un
listener que faltara deja su cola llenándose sin que nadie la lea; uno que llama a `Consume` con un nombre que no es
el de la suscripción en el diseño devuelve el error y el servicio no arranca.

## El contexto del handler

`Consume` le pasa al handler un contexto que **no se cancela con el apagado**: un mensaje empezado se termina, y el
apagado espera al que esté en vuelo. Úsalo para todo lo que haga el mensaje (el caso de uso, la guarda) y no crees
otro con `context.Background()`. Los mensajes de una cola se procesan **de uno en uno** y se borran después de cada
desenlace: no abras goroutines desde el handler.

## El `contract` de la suscripción manda

El comentario del mensaje (`internal/infrastructure/messaging/<evento>_message.go`) lo trae traducido; impleméntalo
literalmente:

- **`envelope: keel`** → `messaging.ParseEnvelope(message.Body)`, el tipo en `envelope.Metadata.EventType` y el
  payload con `messaging.Read<Evento>Message(envelope.Data)`. La clave de deduplicación es `envelope.Metadata.EventID`
  (el emisor la estampa y la reentrega la repite intacta).
- **`envelope: wrapped`** → `messaging.Parse<Evento>Envelope(message.Body)` y el payload con `.Message()`. El tipo
  está donde lo diga el `discriminator`: con `location: header`, en `message.Attribute("<name>")` (los message
  attributes); con `location: field`, en el campo de la envoltura. La clave, donde diga `messageId`
  (`message.Attribute("<name>")` o el campo).
- **`envelope: none`** → el cuerpo ES el payload: `messaging.Read<Evento>Message(jsontext.Value(message.Body))` (un
  cuerpo que no es un objeto JSON es un `*messaging.ContractError`).

`message.MessageID` es el id de SQS y **cambia en cada reenvío a la cola**: no sirve para deduplicar.

Filtra por el tipo **antes** de `Read…`/`RequireContract`. El filtro de la suscripción ya deja fuera lo ajeno, pero
no es la única defensa: una cola mal sembrada o un emisor que no estampa `eventType` no deben mandar un mensaje
ajeno a tu DLQ.

## Lo ajeno con `nil`, lo propio roto con su error

| Caso | Qué devuelves | Por qué |
|---|---|---|
| Un tipo que no es de esta suscripción | `nil` | Se borra: no es de nadie que lea esta cola |
| Tuyo, pero no se lee o incumple el contrato | el `*messaging.ContractError` | La conexión lo lleva a la DLQ sin reintento, que es donde el emisor lo ve |
| Tuyo y el dominio lo rechaza (`*domain.Error`) | el error | DLQ sin reintento: no se resuelve mejor con otra recepción |
| Tuyo y el dominio dice que no existe (`domain.KindNotFound`), en una suscripción que lo reintenta | el error | Se reintenta con la curva de `onFailure.retry` (suele ser la carrera de orden) y, agotado, a la DLQ. Lo decide build por cola (`RetriesNotFound` en `snssqs.Subscriptions()`); en las demás, es un rechazo más |
| Un fallo transitorio (la base no responde) | el error | La conexión alarga la visibilidad con la curva; al agotar `MaxReceive`, la RedrivePolicy lo lleva a la DLQ |
| Ya procesado (la guarda lo dice) | `nil` | La reentrega absorbida: borrada sin segundo efecto |

Sin `onFailure.deadLetter`, lo no reintentable o agotado **se registra y se borra** (es lo que significa no
declararlo, como en keel-spring). **Nunca `logger.Error(...); return nil` con un mensaje tuyo**: eso lo borra, la DLQ
no recibe nada y la aserción «acabó en el descarte» mira una cola vacía. Y no envuelvas el error en uno tuyo sin
`%w`: `IsRetryable` lo reconoce con `errors.As`.

## El orden de la guarda lo dicta el diseño

La guarda escribe en su **propia** transacción, así que sobrevive al fallo del handler, y eso hace que el orden
importe. Cuál toca lo dice el comentario del mensaje:

- **`AlreadyProcessed(...)` antes y `Record(...)` DESPUÉS** de despachar bien, cuando la operación tiene guarda de
  dominio: un fallo transitorio deja el mensaje sin marcar y se reintenta; la repetición la frena el agregado.
- **`TryRecord(...)` antes** de despachar cuando no hay guarda de dominio: si devuelve `false`, otra entrega ya lo
  reclamó y se borra sin efecto.

En SQS **el reintento es una recepción nueva del mismo mensaje**: con `TryRecord`, la segunda recepción lo encuentra
ya marcado, devuelve `nil` y se borra sin llegar nunca a la DLQ. Es el precio declarado de ese orden; si no encaja, lo
que falta es una guarda de dominio en el diseño.

SQS además reentrega por su cuenta (entrega «al menos una vez»), y un apagado a mitad deja el mensaje para cuando
venza su visibilidad. La guarda es lo que lo absorbe.

Una clave vacía no se pasa a la guarda: regístralo con `logger.WarnContext` y devuelve un
`&messaging.ContractError{Reason: …}`, que va a la DLQ. El primer argumento de la guarda es el **consumidor**
(`handlerID`): un nombre estable por listener, distinto en cada uno.

## La carrera ya resuelta no es un fallo

Cuando otro camino —otra suscripción, un barrido, una operación de la API— puede sacar a la entidad del mismo estado,
el despacho puede fallar de dos formas, y **solo una es la carrera**:

- `domain.ErrInvalidStateTransition`: el otro llegó antes y la transición ya no aplica. **Esa es la carrera resuelta.** Reconócela con `errors.Is` y
  **no lances**: regístralo a `Debug` diciendo por qué y, con el orden `record`, llama a `Record(...)` igualmente
  (el mensaje quedó atendido, por el otro camino).
- `domain.ErrConcurrentModification` (o el error que el diseño declare para la concurrencia): alguien escribió la fila entre tu lectura y tu commit. Puede ser otra entrega del mismo mensaje, pero
  también otra suscripción u operación que no transiciona (un recuento) o una transición tras la cual la tuya sigue siendo
  legal. **No es la carrera: vuelve a despachar en el acto** con `messaging.RedispatchOnConflict(func() error { … })` (de build: no escribas tu propio bucle), que relee y lo intenta hasta 3 veces en total. Si el otro camino ya movió el
  estado, el reintento acaba en la transición inválida y entonces sí es la carrera; si no, se aplica.

Confirmar el conflicto de versión como carrera pierde el mensaje sin un solo error: una reserva que se queda esperando,
una compensación que no ocurre. Y con el orden `tryRecord` el mensaje ya está marcado, así que ni la reentrega del
broker lo salvaría. El comentario del mensaje anota la carrera cuando build la ve; que no la anote no significa que no
exista.

El conflicto de versión se vuelve a despachar **también sin carrera**: una suscripción con el orden `tryRecord` (la
operación no tiene guarda en el dominio) cuya operación escribe una raíz con bloqueo optimista que escriben otras. Su
mensaje ya está marcado antes de despachar, así que el conflicto, que no es un fallo del handler, lo perdería sin
error. El comentario del mensaje lo dice cuando se da.

## La correlación

Con envoltura Keel, despacha con `messaging.Inbound(ctx, envelope.Metadata)`. Con una fuente ajena (`wrapped` o
`none`), `correlation.WithID(ctx, correlation.Accept(""))` abre una nueva (o
`correlation.Accept(message.Attribute("<atributo>"))` si la fuente manda la suya en un message attribute). Es lo que
dice el despacho escrito en el comentario de cada mensaje.

## La identidad del emisor

Si la suscripción declara `identity`, el valor sale de donde diga (`envelope.Metadata.Source`, un message attribute)
y se pasa YA RESUELTO al comando; nunca del payload. Un emisor que no corresponde a nadie registrado es el caso de
`onUnresolved`: `discard` → `return nil` (y queda en el log); `deadLetter` → devuelve un `*messaging.ContractError`.

## El comando

El mapeo campo a campo del payload al comando de `triggers` está en el comentario del mensaje: lo obligatorio llega
como puntero, y `RequireContract` ya garantizó que viene. Despacha por `deps.UseCases.<Operación>.Handle(ctx, comando)`:
nunca llames a un handler ni a un repositorio desde el listener.

## Lo que comprueba `infra/check-idempotency.sh`

Que cada listener mire la guarda en el orden que dicta el diseño (y su respuesta: `_, err := deps.Guard.TryRecord(...)`
no deduplica nada), que llame a `RequireContract()` y que no invente la clave con `uuid.New…`. Localiza el listener por
los mensajes que nombra y lo juzga por la **función de primer nivel** que los nombra, así que escribe cada listener en
su propia función de `cmd/server/broker.go`: con todos dentro de `messageListeners`, el orden de uno prohibiría el
de su vecino. Y que `brokerAdapters` devuelva tu `Dispatcher` (no `nil`) cuando el diseño publica con outbox.
