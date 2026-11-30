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

**Siguiente: G3 y G4** (neutral, primero keel-core y después los cuatro generadores).
