# Plan: defectos del generador en la corrida payment-dotnet del 2026-11-30

Evaluación de `keel-registry/services/payment-dotnet` (commit `3f4a34b`, diseño `specs/payment` v0.2.4, Stripe,
PostgreSQL, RabbitMQ, Keycloak). Es una de las regeneraciones de control del paso 5 de `PLAN-CORRIDAS-PAYMENT-1128.md`.
Se generó después del último commit del generador (`c2da0315`), así que lo que escribió `build` se reprodujo en memoria
con `planService` (`D:\keel-eval\regen.mjs dotnet`) y se comparó archivo a archivo: 435 archivos, 397 iguales.

| Etiqueta | Valor |
|---|---|
| Matriz final | 32/32 (primera pasada 31/32: FL-MTH-003, `culprit: code`) |
| Huella del agente | 434 registrados por `build`, 0 adoptados, **37 reescritos**, 0 borrados |
| Fuera de los TODO | `WalletRepository.cs` y `config/parameters/{develop,production}/payment.yaml` (de build, parcheados), `PaymentApplicationMapper.cs` (orden de las devoluciones) y `BrokerBindings.cs` (del agente) |

Los defectos de abajo los confirmé contra el código del generador. Lo que no lo es va al final.

## Defectos del generador

### G11 (neutral, los cuatro, grave): develop y production toman el `testValue` del parámetro, no su `default`

`parameterProfileValue` (`keel-core/src/lib/gen/service-parameters.js`) usa `testValue ?? default` en todos los
perfiles, y `buildService` (`gen/model.js:335`) ya rellena `testValue` con el `default`. Con
`actionRequiredTimeoutHours { default: 24, testValue: 1 }` sale `${PAYMENT_ACTION_REQUIRED_TIMEOUT_HOURS:1}` en
develop y en production. En producción el barrido anularía un 3DS a la hora. El agente lo corrigió a mano. La función es
neutral, así que afecta a los cuatro generadores.

- Arreglo: el literal de `local`/`test` sigue siendo `testValue ?? default`. En develop y production va
  `default ?? testValue` (en develop se conserva el respaldo actual cuando no hay default). En production, la variable
  sin default si es obligatorio y no tiene `default`, como hoy. Revisar también `.env` de `deploy/`
  (`gen/deploy.js:411`, que usa `testValue`), con qué perfil arranca, y decidirlo por escrito.
- Red: un caso más en `keel-core/test/scheduling.test.js` con `default` ≠ `testValue` (develop y production dan el
  default). Las pruebas de `config` de los cuatro que comparan el fragmento del perfil.

### G12 (keel-dotnet; medir keel-spring y keel-go): el save en cascada de Wallet viola el índice único condicionado sobre la hija

Es el defecto que se arregló en keel-nest en `37e53dea` (`childReliefs` / `childReliefLines`), pero no se llevó a los
otros tres. `WalletRepository.Save` escribe todas las hijas en un solo `SaveChangesAsync`. EF Core ordena los UPDATE por
clave, y `uk_payment_methods_wallet` (`wallet_id WHERE is_default = TRUE`) se comprueba fila a fila y no se puede
diferir. Si se promueve una hija cuyo id va antes que el de la preferente actual, el guardado muere con 23505, y eso se
traduce como `CONCURRENT_MODIFICATION` en el camino feliz (FL-MTH-003). El agente añadió
`SaveDefaultSwapInTwoPhases` al adaptador, que es de build. Ningún handler lo puede ordenar, porque el agregado se
guarda con un solo save.

- keel-go está expuesto de la misma forma: `wallet_repository.go` hace un upsert de las hijas `ORDER BY id`, así que
  depende de qué id es más antiguo. Pasó la corrida del 11-28 por el orden de los ids. keel-spring depende del orden de
  flush de Hibernate. Hay que medir los dos antes de tocarlos.
- Arreglo: el relevo de keel-nest. Antes del guardado de las hijas, las que salen de la condición la dejan en la base.
  La lista de hijas con índice condicionado (`childReliefs`) tiene que pasar a keel-core (`gen/relational.js`), porque
  hoy vive en `keel-nest/src/scaffold/repositories.js`.
- Red: el sujeto `mailer-child-conditional` (`keel-core/test/helpers/child-conditional-designs.js`) en `db-check` de
  keel-dotnet y keel-go, y en `store-check` o `index-check` de keel-spring. Las sondas tienen que promover en los dos
  órdenes de id (la hija más antigua y la más nueva). Sabotaje `child-relief`, como el de keel-nest, y paridad del
  comentario del relevo en los cuatro.

### G13 (neutral, los cuatro, arnés): no hay forma neutral de que la pasarela responda un 5xx a una llamada

FL-REC-002 2b pide que la pasarela responda a la captura de `ch-315` con «un `5xx` sin código de rechazo de negocio».
El arnés de la pasarela solo trae `GatewayDoesNotAnswer` (respuesta cortada), `GatewayRejects` (rechazo de negocio) y
`GatewayCancelFails`. Los agentes de tres generadores escribieron la ruta de Stripe dentro del flujo:

- dotnet: `StubFailure("POST", $"/v1/payment_intents/{GatewayIdFor("ch-315")}/capture", 500)`
- nest: `stubFailure('POST', '/v1/payment_intents/pi_ch315/capture', 500)`
- spring: `stubFailure("POST", capturePath("ch-315"), 500)`, con un helper propio

Con eso, los escenarios dejan de ser «un único diseño, cualquier pasarela»: con MercadoPago el flujo no compila o no
prueba nada.

- Arreglo: `gatewayFails(call, reference, status)` en los cuatro arneses, con la ruta de cada pasarela y llamada sacada
  de `keel-core/src/lib/gen/payment-probes.js`, que es la fuente única del doble. El status tiene que ser un 5xx o un 4xx
  que esté en `IN_DOUBT_ANSWERS`. La guarda rechaza un 4xx que la pasarela interpreta como rechazo, para que el helper
  no sirva para fingir un `GatewayRejects`.
- Red: `stub-check` de keel-dotnet y keel-go contra WireMock, `test/payment-harness.test.js` de keel-nest,
  `compile-check` de keel-spring y `payment-check` (el helper con las dos pasarelas). La paridad del nombre en los
  cuatro va en `keel-go/test/payment-in-doubt-parity.test.js`.

### G14 (neutral, menor): el mensaje de una constraint con `error` nombrado sale del primer error con ese `code` del servicio

`constraintErrors` (`gen/constraint-errors.js:48`) resuelve `indexes[].error: CONCURRENT_MODIFICATION` con
`errorByCode(model, …)`, que devuelve el primero de `model.errors`, el de `capturePayment`. Por eso
`uk_payment_methods_wallet` responde «El cobro cambió mientras se procesaba la petición». Las tres operaciones que
escriben Wallet declaran «El Wallet cambió…». Pasa lo mismo en keel-go (`errors.go`) y es contrato observable: el
`message` del 409.

- Arreglo: con el error nombrado, buscar primero entre los errores de las operaciones que escriben la raíz de la entidad
  de la constraint (la misma idea que `operationError`). Si no lo declara ninguna, usar el primero del servicio, como
  hoy.
- Red: caso en `keel-core/test/constraint-errors.test.js` (o el que cubra `constraintErrors`) con dos operaciones que
  declaran el mismo `code` con distinto `when`, y la paridad en los cuatro.

## Lo que el informe atribuía al generador y no lo es

- `refunded_amount numeric(38,2)`: es del diseño (`refundedAmount: decimal` sin escala). Sigue pendiente de
  `/keel-evolve`, como en el plan del 11-28.
- `currency` y `card_last4` en `varchar(255)`: los value types solo declaran `pattern`. Si se quiere otra longitud, el
  diseño puede declarar `maxLength`.
- El orden de las devoluciones (`InOrder` en el mapper): la regla «de la más antigua a la más reciente (createdAt e id)»
  está en prosa en `use-cases`. El DSL solo reconoce como campo de orden de una hija `position`/`order`/`sortOrder`/
  `sequence`, así que aplicarla es trabajo del agente. Queda una divergencia entre generadores: sin campo de orden,
  keel-go lee las hijas por id y keel-dotnet, keel-spring y keel-nest no las ordenan. No es un defecto confirmado.
  Si se quiere cerrar, que los cuatro lean por id.
- Usings sin usar y `UseCaseMediator.Run` sin uso: es cosmético, compila sin warnings.
- El hueco `canceling → captured` de `design-gaps.yaml`: es del diseño. El ciclo de vida de `Payment` no tiene esa
  transición. Va a `/keel-evolve`.

## Orden

1. G11 (keel-core, una línea y su prueba; después las pruebas de `config` de los cuatro).
2. G12: llevar `childReliefs` a keel-core, después keel-dotnet, y medir keel-go y keel-spring con el sujeto antes de
   arreglarlos (uno tras otro, desde main).
3. G13 (arnés de los cuatro sobre `payment-probes.js`).
4. G14.
5. Registrar la corrida en `docs/corridas/2026-11-30-payment-dotnet.md` y pasar lo del diseño a `/keel-evolve`.

## Estado

2026-12-01: pasos 1 a 4 hechos y el 5 a medias.

- G11 en `027438a5`. El `.env` de `deploy/` lleva el valor desplegado (el `default`), el mismo que develop.
- G12 en `e9d43e22`. Medido antes de arreglar: keel-go y keel-spring caían igual. En keel-dotnet solo caía el paso entre
  dos hijas, porque EF escribe los UPDATE antes que los INSERT. Hay red nueva en keel-spring: `relief-check`.
- G13 en `43665304`.
- G14 en `da07cce7`. El criterio es la RAÍZ del servicio, porque las operaciones de Wallet se agrupan en el servicio de
  `PaymentMethod`.
- Corrida registrada en `docs/corridas/2026-11-30-payment-dotnet.md`.

Pendiente:

- Pasar a `/keel-evolve` sobre `keel-registry/specs/payment` el hueco `canceling → captured` y la escala de
  `refundedAmount`. Hay que decidir la transición. La escala ya sale en dos corridas, así que es candidata obligatoria a
  id.

Arreglado fuera del plan (2026-12-01): `mysql2` 3.25.0 dejó de pedir la clave pública del servidor con
`caching_sha2_password` sin TLS, y todo servicio keel-nest con MySQL dejó de conectar al MySQL de `infra/`. El DataSource
la pide ahora (`allowPublicKeyRetrieval`, como el driver de keel-go). `db-check` de keel-nest en MySQL: 31 sujetos en
verde, y G12 medido y falsado también ahí.
