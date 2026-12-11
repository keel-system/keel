# Listeners de SNS/SQS en keel-dotnet

El listener es la única pieza de la recepción que escribe el agente. Todo lo demás —la cola, la DLQ, la curva del
reintento, el borrado del mensaje— lo pone la conexión de build según lo que haga tu handler: **terminar es confirmar
(el mensaje se borra), lanzar es fallar**. Eso convierte cada `return` y cada `throw` del listener en una decisión sobre
si un mensaje se pierde.

## Una cola por suscripción

Cada suscripción tiene su cola propia, `<servicio>-<evento>` (`MessagingSettings.Subscriptions[<e>].Queue`), suscrita al
topic de la FUENTE con raw delivery y una `FilterPolicy` por su `eventType`. Por eso, a diferencia de RabbitMQ, a la cola
de una suscripción solo le llegan los mensajes de su tipo, y el listener es **uno por suscripción**, registrado con
`connection.Consume("<Suscripción>", …)`. La comprobación del tipo en el listener sigue valiendo la pena: es una línea y
no depende de que el filtro esté bien sembrado.

Con raw delivery el cuerpo de SQS ES lo que publicó la fuente (la envoltura Keel, si es un servicio Keel). Sin él, SNS
lo metería dentro de su propio sobre (`{"Type":"Notification","Message":"…"}`): eso sería infraestructura mal sembrada,
no un `envelope: wrapped` del diseño.

## El ámbito de DI, por mensaje

El listener es un `IHostedService` (singleton) y los casos de uso viven en un ámbito: el `IUseCaseMediator`, el
`DbContext` y la transacción. Abre **un ámbito por mensaje** con `IServiceScopeFactory` y resuelve el mediator dentro;
nunca inyectes el mediator en el constructor del listener: el contenedor solo lo rechaza con la validación de ámbitos
encendida, y donde no, todos los mensajes compartirían un `DbContext`. La guarda (`IdempotencyGuard`) es singleton y abre
sus propias transacciones.

## El `contract` de la suscripción manda

El comentario del mensaje (`Messaging/Subscriptions/<Evento>Message.cs`) lo trae traducido; impleméntalo literalmente:

- **`envelope: keel`** → `EventEnvelope.Parse(message.Body)`, el tipo en `envelope.Metadata.EventType` y el payload en
  `envelope.Data`. La clave de deduplicación es `envelope.Metadata.EventId`.
- **`envelope: wrapped`** → `<Evento>Envelope.Parse(message.Body)` y el payload con `.Message()`. El tipo está donde lo
  diga el `discriminator`: con `location: header`, en `message.Attribute("<name>")` (los message attributes de SNS viajan
  como atributos del mensaje de SQS); con `location: field`, en la propiedad de la envoltura. La clave, donde diga
  `messageId`.
- **`envelope: none`** → el cuerpo ES el payload: `<Evento>Message.FromWire(JsonDocument.Parse(message.Body).RootElement)`
  (un cuerpo que no es JSON se lanza como `MessageContractViolation`).

**Nunca deduplices por `message.MessageId`**: es el id que pone SQS y cambia en cada reenvío a la cola.

## Lo ajeno con `return`, lo propio roto con `throw`

| Caso | Qué haces | Por qué |
|---|---|---|
| Un tipo que no es de esta suscripción | `return` | Se borra: no es tuyo |
| Tuyo, pero no parsea o incumple el contrato | dejas que lance (`MessageContractViolation`) | La conexión lo lleva a la DLQ sin reintento |
| Tuyo y el dominio lo rechaza (`DomainException`) | dejas que lance | A la DLQ sin reintento: no se resuelve mejor en la siguiente recepción |
| Tuyo y el dominio dice que no existe (`NotFoundException`), en una suscripción cuya nota lo marca como reintentable | dejas que lance | Se reintenta con la curva de `onFailure.retry` (suele ser la carrera de orden: el mensaje llegó antes que el hecho del que depende) y, agotado, al descarte. Lo decide build por suscripción (`SnsSqsConsumption`, `RetriesNotFound`); fuera de esas, es un rechazo más |
| Un fallo transitorio (la base no responde) | dejas que lance | Vuelve a la cola con la curva de `onFailure.retry`; al agotar `maxReceiveCount`, SQS lo mueve a la DLQ |
| Ya procesado (el guard lo dice) | `return` | La reentrega absorbida: borrada sin segundo efecto |

**Nunca `logger.LogError(...); return;` con un mensaje tuyo**: eso lo borra, la DLQ no recibe nada y la aserción «acabó
en el descarte» mira una cola vacía.

SQS no distingue tipos de excepción: cuenta recepciones. Que lo no reintentable vaya directo a la DLQ lo hace la conexión
de build (es la salida que la skill de keel-spring da para los errores que el diseño no quiere reintentar). Sin
`onFailure.deadLetter`, lo agotado o no reintentable se registra y se borra.

## El orden del guard lo dicta el diseño

El guard escribe en su **propia** transacción, así que sobrevive al fallo del handler, y eso hace que el orden importe.
Cuál toca lo dice el comentario del mensaje:

- **`AlreadyProcessed(...)` antes y `Record(...)` DESPUÉS** de despachar bien, cuando la operación tiene guarda de
  dominio (`transitions`, o su clave de idempotencia en la clave natural): un fallo transitorio deja el mensaje sin
  marcar y vuelve; la repetición la frena el agregado.
- **`TryRecord(...)` antes** de despachar cuando no hay guarda de dominio: cierra la ventana del duplicado al precio de
  perder el mensaje si el handler falla — la siguiente recepción lo encuentra marcado y lo borra.

Una clave nula o vacía no se pasa al guard (deduplicaría contra todos los mensajes sin clave): regístralo con
`LogWarning` y lanza un `MessageContractViolation`, que va a la DLQ.

SQS estándar es at-least-once y sin orden: un mensaje puede llegar dos veces aunque nadie lo reintente. El guard es lo
que lo hace inocuo.

## La carrera ya resuelta no es un fallo

Cuando otro camino —otra suscripción, un barrido, una operación de la API— puede sacar a la entidad del mismo estado,
el despacho puede fallar de dos formas, y **solo una es la carrera**:

- `InvalidStateTransitionException` (`Domain/Errors`): el otro llegó antes y la transición ya no aplica. **Esa es la carrera resuelta.** Captúrala y
  **no lances**: regístralo a `Debug` diciendo por qué y, con el orden `record`, llama a `Record(...)` igualmente
  (el mensaje quedó atendido, por el otro camino).
- la `ConflictException` con el `code` `CONCURRENT_MODIFICATION` (o el que el diseño declare para la concurrencia), que la transacción traduce de un `OptimisticLockConflict`: alguien escribió la fila entre tu lectura y tu commit. Puede ser otra entrega del mismo mensaje, pero
  también otra suscripción u operación que no transiciona (un recuento) o una transición tras la cual la tuya sigue siendo
  legal. **No es la carrera: vuelve a despachar en el acto** con `ConflictRedispatch.Run(() => …)` (`Infrastructure/Messaging`, de build: no escribas tu propio bucle), que relee y lo intenta hasta 3 veces en total. Si el otro camino ya movió el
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

Todo el trabajo del mensaje dentro de `InboundContext.Run(envelope.Metadata, ...)` (`Messaging/InboundContext.cs`): los
eventos que provoque heredan la correlación de origen. Con SNS/SQS la envoltura es la ÚNICA vía de la correlación: no
hay cabeceras nativas que la lleven por otro lado. Con una fuente ajena sin envoltura Keel,
`CorrelationContext.Open(...)` con el message attribute que lleve su correlación, o ninguna.

## La identidad del emisor

Si la suscripción declara `identity`, el valor sale de donde diga (`Metadata.Source`, un message attribute) y se pasa YA
RESUELTO al comando; nunca del payload. Un emisor que no corresponde a nadie registrado es el caso de `onUnresolved`:
`discard` → `return` (y queda en el log); `deadLetter` → lanza un `MessageContractViolation`.

## El comando

El mapeo campo a campo del payload al comando de `triggers` está en el comentario del mensaje
(`OrderId = message.OrderId`, `EventId = envelope.Metadata.EventId`…). Despacha por el `IUseCaseMediator` del ámbito del
mensaje: nunca llames a un handler ni a un repositorio desde el listener.
