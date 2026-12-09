# Plan: defectos del generador en las corridas payment del 2026-11-28/30

Evaluación de `keel-registry/services/payment-{spring,nest,dotnet,go}` (diseño `specs/payment` v0.2.3, Stripe,
PostgreSQL, RabbitMQ, Keycloak). Los cuatro se generaron **después** del último commit del generador (88a7b4b7), así que
lo que escribió `build` se reprodujo en memoria con `planService` (`D:\keel-eval\regen.mjs <gen>`) y se comparó archivo a
archivo con el proyecto.

| proyecto | matriz | huella (reescritos / registrados) | fuera de TODOs |
|---|---|---|---|
| payment-spring | 32 flujos, 83 escenarios OK | 28 / 420 | `PaymentRepositoryImpl`, `WalletRepository`, `WalletJpaRepository`, `WalletRepositoryImpl`, `OutboxDispatcherFallbackConfig` |
| payment-nest | 32/32 | 24 / 392 | ninguno (`broker-bindings.ts` es del agente) |
| payment-dotnet | 32/32 | 24 / 433 | ninguno (`BrokerBindings.cs` es del agente) |
| payment-go | 32/32 | 24 / 355 | ninguno (`broker.go` es del agente) |

Los cuatro están en verde. Los defectos de abajo están medidos leyendo el código, no por un escenario que falle; salvo G7, ninguno lo cubre hoy un escenario.

## Defectos del generador

### G1 (keel-spring, grave): el bloqueo optimista se pierde si se guarda fuera de la transacción de la lectura

`save()` carga la fila GESTIONADA (`findById`) y le copia la versión del dominio (`jpa.setLockVersion(domain.getLockVersion())`,
`repositories.js:1129`). Hibernate prohíbe que la aplicación cambie la versión de una entidad gestionada (guía de 7.4,
*Locking › Dedicated version number*). En el UPDATE usa la versión que acaba de cargar y no la que trae el dominio.
Dentro de una sola transacción da igual, porque la caché de primer nivel devuelve la instancia que se leyó. Pero
`capturePayment`, `cancelPayment`, `refundPayment` y `requestCharge` van por `dispatchWithoutTransaction`. Ahí la carga
y el guardado son transacciones distintas, y si dos peticiones leen el mismo cobro, las dos escriben y las dos llaman
a la pasarela. El agente lo parcheó a mano en `PaymentRepositoryImpl` y `WalletRepositoryImpl`. keel-nest, keel-dotnet
y keel-go comparan la versión esperada de forma explícita (`WHERE lock_version = :expected`).

- Arreglo: en `save()` (`repositories.js`, la rama `loadManaged`), comparar `entity.getLockVersion()` con
  `jpa.getLockVersion()` antes de `applyToJpa` y lanzar `ObjectOptimisticLockingFailureException`, que el
  mediator ya traduce a `CONCURRENT_MODIFICATION`. Revisar también el adaptador documental, que debería usar la versión del dominio.
- Red: una sonda en `store-check` (o `payment-check`) sobre `payment-checkout`: cargar, confirmar otra escritura y
  guardar lo leído. Tiene que dar 409. Sabotaje `stale-version`: sin la comparación, la sonda cae.

### G2 (keel-spring): un `save()` que abre su propia transacción no traduce la violación de unicidad al error del diseño

Es el defecto que se arregló en keel-nest en 37e53dea. keel-dotnet y keel-go ya traducían. Fuera de una transacción
ambiente, `DataIntegrityViolationException` llega cruda al handler. El handler no puede atraparla como error de
dominio para releer al ganador: `requestCharge`, con la carrera de `chargeRequestId` (FL-CHG-005), y `refundPayment`,
con la de `refundRequestId` (FL-STL-010). El agente la tradujo a mano dentro del adaptador.

- Arreglo: en el `save()` del adaptador, cuando no hay transacción activa al entrar
  (`TransactionSynchronizationManager.isActualTransactionActive()`), traducir con la tabla `CONSTRAINT_TO_ERROR`
  que ya usa `ApiExceptionHandler`, que viene de `keel-core/src/lib/gen/constraint-errors.js`.
- Red: el `--sabotage=raw-own-tx` de keel-nest, portado a `store-check`.

### G3 (los cuatro, neutral): el barrido da por fallido cualquier cobro que la pasarela no conoce

`PaymentReconciliation.consult` aplica `markFailed(notReceived)` ante `NOT_FOUND` sea cual sea el estado. Un 404 de
`GET /v1/payment_intents/{id}` también da `NOT_FOUND`. El diseño, en la regla del barrido y en su respuesta a
`REV-PAYMENTS-RECONCILE-INFLIGHT-NOTFOUND`, limita `notReceived` a `pending`. En `capturing`, `canceling` y `refunding`
pide volver al estado del que salió. Lo reportó el agente de keel-dotnet (`design-gaps.yaml`). No es un hueco del
diseño.

- Arreglo: `notReceived` solo cuando el cobro no tiene `gatewayPaymentId`, porque entonces la petición no llegó. Con id,
  `consult` devuelve `NOT_FOUND` sin aplicar nada y la nota del handler dice qué hace la regla. La referencia ejecutable
  va en keel-core, junto a `refundOutcome`, y los cuatro `PaymentReconciliation` la siguen.
- Red: un caso más en las sondas del barrido de pagos (`paymentSweepProbes`) en los cuatro: un cobro en `capturing`
  con 404 tiene que volver a `authorized`. Sabotaje `notfound-any-state`.

### G4 (los cuatro, neutral, las dos pasarelas): todo 4xx se toma por un rechazo del cobro

Los adaptadores de Stripe (y los de MercadoPago) tratan cualquier no-5xx como `declined`. Con eso:

- un 401 o 403 (credenciales del comercio mal puestas) deja el cobro del cliente en `failed/declined`, y es terminal;
- un 429 (límite de peticiones) hace lo mismo;
- un 409 de Stripe (`idempotency_error`, otra petición con la misma clave en curso) también.

Ninguno de los tres es una respuesta del emisor sobre la tarjeta. Tienen que quedar en duda
(`PaymentGatewayUnavailableException`) para que los resuelva el barrido. Lo apuntó el agente de keel-spring con XAF.

- Arreglo: una tabla neutral en `keel-core/src/lib/gen/payment-gateways.js`: qué estado y qué tipo de error son un
  rechazo y cuáles quedan en duda, por pasarela. Los ocho adaptadores la leen.
- Red: casos en `payment-check` (keel-spring) y en `stub-check` (los otros tres) con 401, 429 y 409. Sabotaje
  `4xx-declined`.

### G5 (los cuatro, neutral): la tabla de ISO 4217 no llega al dominio y cada agente escribe la suya

El diseño valida `CURRENCY_UNKNOWN` y `AMOUNT_SCALE_INVALID` en el dominio. La tabla buena
(`CURRENCY_MINOR_UNITS`) solo se emite en infraestructura (`MoneyAmounts`). Resultado: cuatro tablas distintas.
keel-spring usa `java.util.Currency`; keel-nest, keel-dotnet y keel-go la teclearon a mano. La de keel-dotnet tiene 158
códigos frente a los 218 de la referencia, y UYW con 4 decimales frente a 2, así que el mismo código de moneda puede
ser válido en un servidor y desconocido en otro.

- Arreglo: con la capa `payments`, emitir en el dominio una tabla de monedas sacada de `CURRENCY_MINOR_UNITS`
  (`domain/support`), que también use `MoneyAmounts`, y nombrarla en la nota de las operaciones. De paso, comprobar
  UYW contra ISO 4217, que le da 4.
- Red: una prueba de paridad que compare la tabla emitida en los cuatro contra la referencia.

### G6 (keel-dotnet): el barrido se traga en silencio los fallos de cada cobro

`Payment.Application` no tiene logging, y la convención dice que desde Application se lanza. Como la regla «cada cobro
aislado» prohíbe abortar la pasada, el agente atrapa y descarta sin dejar rastro. keel-spring y keel-go registran un
aviso. keel-nest acumula los fallos inesperados y los lanza al final.

- Arreglo: la nota del handler y la convención piden lo mismo que en keel-nest: descartar solo lo esperado
  (pasarela que no contesta, conflicto de concurrencia, `DomainException`) y lanzar al final los demás fallos
  (`AggregateException`) para que el temporizador los registre.
- Red: una sonda en `db-check` sobre `payment-checkout`: un fallo inesperado en un cobro deja procesados los demás y
  sale en el log.

### G7 (arnés, los cuatro): `GatewayReportsRefund` no dice qué referencia de devolución espera

FL-REC-002 salió en rojo en la primera pasada de keel-dotnet (`culprit: test`): la prueba pasó la clave de idempotencia
(`ch-314:refund:rf-023`) donde iba el `refundRequestId` tal cual.

- Arreglo: en el doc del helper (neutral, en `payment-probes.js`, y los textos de los cuatro arneses), decir «el valor
  de `payments.refund.reference` tal cual, no la clave de idempotencia». Además, el helper rechaza con ese mensaje
  cualquier valor que contenga `:refund:`.

### G8 (keel-spring, menor): un TODO invita a editar un archivo de build

El `TODO (agente)` de `OutboxDispatcherFallbackConfig` pide «sustituir este stub», pero el dispatcher real es otra
clase (la de la skill `keel-spring-<broker>`) y el respaldo se retira solo. Hay que cambiarlo por un comentario sin
TODO. Así baja la huella sin cambiar el comportamiento.

## Del diseño (no son del generador: `/keel-evolve` sobre `keel-registry/specs/payment`)

- `refundPayment`: qué responde cuando la pasarela no contesta (`design-gaps.yaml` de payment-spring; los cuatro
  supusieron 200 con el cobro en `refunding`).
- FL-STL-003, «Orden de evaluación», punto 3: la condición está escrita al revés (payment-nest).
- `refundedAmount` sin escala: los cuatro emiten `numeric(38,2)` (ya estaba pendiente desde el 11-27).
- `Payment.status`, `PaymentMethod.status`, `isDefault` y `expired` tienen `default` pero no `required`: los cuatro los
  emiten nulables (lo apunta payment-dotnet). Si no pueden ser nulos, hay que declararlos `required: true`.
- El hueco de payment-dotnet sobre `sweepPendingPayments` lo resuelve G3: el diseño ya lo decía.

## Orden

1. G1 y G2, juntos (keel-spring, el mismo `save()`): `store-check` con los dos sabotajes y después `compile-check`.
2. G3 y G4 (neutral, primero keel-core y después los cuatro, uno tras otro desde main): `payment-check` en keel-spring
   y `stub-check`/`db-check` en los otros tres.
3. G5 (neutral, los cuatro) con su prueba de paridad.
4. G6 (keel-dotnet), G7 (arnés) y G8 (texto).
5. `/keel-evolve` del diseño con lo de la sección anterior, y regenerar payment en los cuatro como control.

Las cuatro corridas se registran en `docs/corridas/2026-11-28-payment-*.md` (payment-go, 2026-11-30) con la fila de huella de
`corrida-metrics.js footprint`.

## Estado

**G1 y G2 hechos (2026-11-30)**, juntos y en el mismo `save()`. Cambios:

- `keel-spring/src/scaffold/persistence-errors.js`: la clase nueva `PersistenceErrors`, en `infrastructure.persistence`.
  Lleva la tabla constraint → error, que antes estaba en el `ApiExceptionHandler` y ahora este la lee de aquí;
  `asContractError`; `opensItsTransaction`; y `expectVersion`, que solo se emite en relacional.
- `translatingSave` (en `repositories.js`, que también usa `document-repositories.js`): el `save` público mira si abrió
  la transacción y, solo en ese caso, traduce el error. El guardado va en `store(entity, ownTransaction)`, que con la
  transacción propia compara la versión y hace el flush dentro.
- Red: `claim-check` escribe además `SaveContractCheckTest` (`src/lib/save-contract-probes.js`, casos SC-1 a SC-5)
  sobre `payment-checkout` y su gemelo documental.
- Medido:
  - PostgreSQL 11/11, MySQL 11/11 y MongoDB 11/11.
  - `stale-version` cae en SC-1 y SC-2: sin la comparación, la fila acabó en la versión 2, porque el guardado rancio
    escribió encima del ganador. Esto confirma G1 en vivo.
  - `raw-own-tx` cae en SC-1 y SC-3, en las dos ramas.
  - `translate-foreign-tx` cae en SC-5.
- Suite de keel-spring en verde: 2145/2145. `compile-check` en verde, también por fixture (payment-checkout,
  notification-mailer-mongo y catalog-extended).

**G3 y G4 hechos (2026-11-30).** Lo neutral, en `keel-core/src/lib/gen/payment-gateways.js`:

- G4: `IN_DOUBT_ANSWERS` es la tabla de respuestas que dejan la acción en duda. Stripe: 401, 403, 409, 424 y 429.
  MercadoPago: 401 y 429, y 409 solo con `idempotency_key_already_used`, `refund_in_progress` y
  `movement_operations_pending`; sus otros 409 son conflictos de estado del negocio. Las dos sacadas de la
  documentación de cada pasarela. La referencia ejecutable es `isInDoubtAnswer`, con los casos ID-1 a ID-7 (ID-7 es el
  control: un 409 de MercadoPago que sí es una respuesta).
- G3: `notFoundAppliesNotReceived`, con los casos NF-1 y NF-2, y `notFoundSweepNote`, la nota del handler del barrido.

En cada generador:

- G4: un predicado `inDoubt` (`src/scaffold/payment-gateways/in-doubt.js`), que sustituye todos los `>= 500` que
  lanzaban la duda en los dos adaptadores y en el guardado del medio.
- G3: `consult` solo aplica `notReceived` sin id de la pasarela, y la nota del barrido dice qué hacer con el resto.

Medido:

| generador | red | resultado | sabotaje: cae en |
|---|---|---|---|
| keel-spring | `payment-check`, las dos pasarelas | verde | `in-doubt`: ID-1..6; `notfound-any-state`: NF-2 |
| keel-nest | `test/payments.test.js` (80/80), que ejecuta lo emitido | verde | a mano, ID-1..6 y el caso del barrido |
| keel-dotnet | `cs-check --fixtures --only=payment-checkout,payment-checkout-mp` (392 pruebas) | verde | a mano, ID-1..6 |
| keel-go | `D:\keel-eval\go-pay.mjs`: tidy, gofmt, vet, staticcheck y pruebas de los paquetes de pagos | verde | `--sabotage=in-doubt`: ID-1..6 |

En todos los sabotajes ID-7 aguanta.

- Paridad de los cuatro: `keel-go/test/payment-in-doubt-parity.test.js` (guarda, nota y tabla).
- Lo que NO ejecuta ninguna red: el G3 de keel-dotnet y keel-go. Solo lo ata la paridad, porque sus pruebas emitidas no
  construyen `PaymentReconciliation`.
- Los cuatro arneses rechazan con 400 (`gatewayRejects`), que sigue siendo una respuesta.

**G5 hecho (2026-11-30).** Al medirla, la tabla de referencia tampoco era buena: `CURRENCY_MINOR_UNITS` era la del JDK
entera (218 códigos), con 53 monedas retiradas (ESP, DEM, VEF…) y sin UYW. Contrastada con la List One de ISO 4217
(publicada el 2026-09-17, descargada de six-group.com): 178 entradas, 13 sin unidad menor (XAU, XDR, XTS, XXX…) y 165
vigentes que coinciden con el JDK 25 en todo salvo UYW (4 decimales), que el JDK no tiene. Así que el plan se equivocaba en
un punto: la referencia no tenía «UYW con 2», no tenía UYW.

Lo neutral, en `keel-core/src/lib/gen/payment-gateways.js`:

- `CURRENCY_MINOR_UNITS` son ahora las 165 vigentes (`CURRENCY_TABLE_PUBLISHED`), y `JDK_MISSING_CURRENCIES` (UYW) es la
  única diferencia con `java.util.Currency` que admite payment-check.
- La referencia ejecutable: `currencyDigits` y `amountFitsCurrency` (los ceros a la derecha no cuentan: 12.500 EUR cabe,
  como en `MoneyAmounts`), con los casos CU-1 a CU-10 (UYW, ESP retirada, XAU sin unidad menor, «eur»).
- `currencyNote`: la nota del handler del cobro (con la fuente de la moneda: campo del input o `service.parameters`) y de
  la acción con importe (devolución, captura parcial), con los nombres de cada lenguaje.

En cada generador, `Currencies` en el paquete de los pagos del dominio (`minorUnits`/`isCurrent`/`fitsScale`), el
`MoneyAmounts` de infraestructura la lee (keel-spring ya no usa `java.util.Currency`) y la nota va en el handler. Las
cuatro skills `keel-<tech>-payments` la nombran en «Lo que nunca».

Medido:

| generador | red | resultado | sabotaje: cae en |
|---|---|---|---|
| keel-spring | `payment-check`, las dos pasarelas (CU-*, y el JDK contra la tabla en las dos direcciones) | verde | `currencies-jdk`: CU-7 (UYW) y la comparación con el JDK |
| keel-nest | `test/payments.test.js`, que ejecuta `Currencies` transpilado | verde | a mano, sin la escala: CU-2 |
| keel-dotnet | `cs-check --fixtures --only=payment-checkout,payment-checkout-mp` (394 pruebas) | verde | `payment-currency-fits`: una prueba, en CU-2 |
| keel-go | `D:\keel-eval\go-pay.mjs` (tidy, gofmt, vet, staticcheck y `TestCurrencies` emitida) | verde | `--sabotage=currency-fits`: CU-2 y CU-5 |

- Paridad de los cuatro: `keel-go/test/currency-table-parity.test.js` (la tabla código a código, `MoneyAmounts` sin otra
  y la nota en el cobro y la devolución; sin ella en la captura sin importe). Falsada quitando la nota en keel-nest.
- De paso, `keel-spring/test/payments.test.js` seguía buscando `is5xxServerError()`, que G4 había sustituido por `inDoubt`
  (2 fallos de la suite); ahora afirma el predicado.
- No se ha pasado `compile-check` de keel-spring: `payment-check` compila y ejecuta `Currencies` y `MoneyAmounts`, y lo
  demás que cambia en Java son comentarios del handler.

**G6, G7 y G8 hechos (2026-11-30).**

- **G6, neutral y no solo de keel-dotnet.** El hueco no era de un generador: ninguna nota decía qué hacer con el fallo de
  un cobro, y cada agente lo resolvió a su manera (aviso en keel-spring y keel-go, acumular y lanzar en keel-nest, tragar
  en keel-dotnet). `sweepIsolationNote` (keel-core) es la regla de los cuatro: descartar solo lo esperado (la pasarela no
  contesta, el conflicto de versión, el error del diseño) y lanzar lo demás al final de la pasada; cada generador la
  escribe en el handler del barrido con sus nombres, y las cuatro skills `keel-<tech>-payments` la repiten en su punto
  «Barrido». Lo generado ya era bueno: el scheduler no atrapa, y el sondeador del cronómetro registra el tick que lanza
  (`LogTickFailed` en keel-dotnet) y lo rearma.
  - Red: PT_R3 en el bloque de recurrentes de `db-check` de keel-dotnet (`scripts/lib/timer-probes.js`): con la pasada
    del `schedule` lanzando una `AggregateException`, el sondeador la registra, rearma el `schedule` y los demás
    recurrentes del mismo sondeo corren. Verde en PostgreSQL y MySQL sobre `payment-checkout`; `--sabotage=tick-silent`
    (el sondeador deja de registrar) cae exactamente en R-3 en los dos motores. No es la sonda del plan («un fallo
    inesperado deja procesados los demás»): esa mediría un handler escrito por la sonda, no lo que emite build.
  - Paridad: `keel-go/test/payment-in-doubt-parity.test.js` exige la nota en el handler del barrido de los cuatro
    (falsada quitándola en keel-go: caen sus dos casos).
- **G7.** Lo neutral en `keel-core/src/lib/gen/payment-probes.js`: `REFUND_KEY_MARKER` (sale de `refundIdempotencyKey`),
  `REFUND_REFERENCE_DOC_LINES` y `refundReferenceMessage`. Los cuatro arneses añaden la frase al doc de
  `GatewayReportsRefund` y la guarda que rechaza un valor con `:refund:`. Medido: `test/payment-harness.test.js` de
  keel-nest ejecuta el rechazo; `stub-check` de keel-dotnet (9/9) y de keel-go (12/12) compilan el arnés y pasan sus
  sondas contra WireMock; `compile-check` de keel-spring sobre `payment-checkout`.
- **G8.** El fallback del dispatcher del outbox ya no lleva `TODO (agente)`: un comentario dice que el archivo no se
  edita ni se borra, porque el dispatcher real es otra clase y este bean se aparta solo. El `TODO` del
  `<Evento>PublisherStub` (messaging.js) se queda: ese archivo sí lo retira la skill del broker.

**Siguiente: el paso 5 del orden**, `/keel-evolve` sobre `keel-registry/specs/payment` con los puntos de la sección «Del
diseño», y regenerar payment en los cuatro como control. Ese paso es del diseñador: lo lanza él.
