---
name: keel-spring-payments
description: Guía de los cobros con pasarela (capa payments) en un proyecto generado por keel-spring — qué generó build y qué te toca a ti, cómo se cobra sin cobrar dos veces, y las defensas que no puedes quitar. Es la misma con cualquier pasarela; lo propio de la elegida está en su skill (keel-spring-stripe, keel-spring-mercadopago). Usar cuando el diseño declara la capa payments.
---

# Cobros con pasarela (capa `payments`)

**Lee esto antes de escribir el primer handler que toque un cobro.** Igual que con el correo,
build genera **más** de lo habitual: el puerto, el adaptador de la pasarela elegida y el aviso
con su firma ya están escritos. Lo que te queda es la lógica de los casos de uso, y en ella está
lo único que puede cobrar dos veces.

## Antes de empezar

- Aplica solo si el diseño declara la capa `payments` (mira `specs/payments.keel.yaml`).
- Lee ese artefacto entero, y `{{keel:docs}}/conventions/mapping.md`.
- La pasarela elegida está en `keel-stack.json` (`paymentGateway`). Sus particularidades —sandbox,
  lo que está sin verificar, cómo se ve un rechazo— están en su skill.

## Qué dejó listo build — y qué NO vas a escribir

| Ya está | Dónde |
|---|---|
| El vocabulario neutro: estado, desenlace, medio de pago, petición de cobro | `domain/payment/` |
| El puerto de salida | `application/port/out/PaymentGateway` |
| **El adaptador de la pasarela elegida**, entero | `infrastructure/payment/<pasarela>/<Pasarela>PaymentGateway` |
| **La verificación de la firma de sus avisos** | `infrastructure/payment/<pasarela>/<Pasarela>NoticeVerifier` |
| El endpoint del aviso (`POST /webhooks/payments`, sin credencial) | `infrastructure/payment/PaymentNoticeController` |
| Aviso → consulta a la pasarela → desenlace | `application/payment/PaymentNotices` |
| Desenlace → la operación del diseño que lo aplica | `application/payment/PaymentOutcomeApplier` |
| La consulta del barrido para un cobro | `application/payment/PaymentReconciliation` |
| Configuración por perfil, con la pasarela de prueba en local | `parameters/<perfil>/payments.yaml` |

> **No escribas otro adaptador, no toques la verificación de la firma y no leas el estado del
> cuerpo del aviso.** Las razones están en `references/security.md`, y quitar cualquiera de esas
> cosas no rompe ningún escenario: el servidor sigue cobrando, y cobra mal.

## Lo que sí te toca

Los handlers de las operaciones que nombra la capa. Siempre en este orden, y el orden es la
defensa:

1. **Cobro** (`charge.operation`): comprueba las precondiciones, **registra el cobro en `pending`
   con `awaitingSince` y confirma la transacción**, y solo entonces llama a
   `paymentGateway.authorize(...)`. Con la respuesta, aplica el desenlace con
   `PaymentOutcomeApplier` (o directamente la transición, si estás en la misma operación).
   - Si `authorize` lanza `PaymentGatewayUnavailableException`: **no reintentes**. El cobro se
     queda en `pending` y respondes con él; lo resolverá el barrido.
   - La referencia de la `ChargeRequest` es `charge.reference`: de ella sale la clave de
     idempotencia hacia la pasarela. Nunca otra.
2. **Captura, anulación, devolución**: pasa el cobro a su estado en vuelo (`inFlight`) **y
   confirma**, después llama al puerto, después aplica el resultado. Sin respuesta: el cobro se
   queda en vuelo y respondes con él. Con un resultado que no es el esperado (una devolución que
   vuelve como `CAPTURED`), la pasarela la rechazó: aplica el error que declara el diseño.
   - Un importe parcial viaja **con la moneda del cobro**, que ya tienes en el registro: no le
     preguntes la moneda a la pasarela. Cualquier llamada extra antes de la acción tendría que ir
     dentro del mismo tratamiento de «sin respuesta», y es mejor que no exista.
3. **Desenlaces** (`outcomes.*`): **idempotentes**. Si el cobro ya no está en el estado de origen
   —lo aplicó otro camino—, no hagas nada y no lances. Ver `references/outcomes.md`.
   - Al salir de un estado de espera, **vacía `awaitingSince`** (y `customerAction` fuera de
     `actionRequired`): un cobro conserva solo lo que sigue siendo verdad. Pasar de `pending` a
     `actionRequired` no es salir, porque el cobro sigue esperando.
   - Un cobro que rechazas **antes** de llamar a la pasarela (un medio ajeno por la puerta del
     evento) nace sin el medio y sin `gatewayPaymentId`: lo que no llegó a existir no se anota.
4. **Barrido** (`reconciliation.sweep`): pide los candidatos ya RECLAMADOS con
   `<Registro>Repository.claimForPaymentSweep(paymentReconciliation.staleBefore(now), paymentReconciliation.batchSize())`
   —lo genera build: no escribas otro reclamo— y llama a `paymentReconciliation.consult(reference, gatewayPaymentId)`
   con cada uno, fuera de toda transacción. Ver `references/reconciliation.md`.
   Cada cobro aislado: el fallo de uno no aborta la pasada, y solo se descarta lo esperado (la pasarela no
   contesta, un conflicto de versión, un error del diseño); lo demás se acumula y se lanza al acabar la pasada
   (una excepción con los demás con addSuppressed), para que lo registre el reloj. Nunca un catch que lo descarte todo.
5. **Guardar un medio** (`savePaymentMethod`): el puerto devuelve un `SavedPaymentMethod` con la referencia
   opaca (se guarda y no sale nunca) y el resumen de la tarjeta, `SavedCard`. Si el diseño declara
   `savePaymentMethod.cardDetails`, ese campo de la entidad se rellena con el resumen, campo a campo; un
   campo que la pasarela no informa llega `null`. Las dos negativas son distintas y cada una tiene su
   error en el diseño: `PaymentMethodAuthenticationRequiredException` (la pasarela exige autenticar al
   cliente, 3DS: puede completarla y volver a pedirlo) y `PaymentMethodRejectedException` (el medio no
   vale). Sin respuesta, `PaymentGatewayUnavailableException`: aquí no se guardó nada.

En los escenarios, sin stubs a mano (la forma de la pasarela la pone el arnés):
`gatewaySavesCard(marca, últimos4, mes, año)` y `gatewayRequiresAuthenticationToSave()` al guardar un medio,
y `gatewaySavesCardWithout("last4")` (o `"brand"`, `"expMonth"`, `"expYear"`) cuando la pasarela acepta el medio pero su resumen de tarjeta viene sin ese campo;
`gatewayReportsRefunded(referencia, total)` para una consulta que da el cobro devuelto por ese total (solo sin `refund.reference`; con ella, `gatewayReportsRefund(referencia, devolución, desenlace, importe, devueltoAntes)` para lo que la pasarela dice de UNA devolución: `"REFUNDED"`, `"PENDING"`, `"FAILED"` o `"MISSING"`, con lo que ya había devuelto antes);
`gatewayCancelFails(referencia, "authenticationFailed")` para una anulación que vuelve como cobro fallido, y `gatewayCaptureFails(referencia, motivo)` para la captura que la pasarela contesta como fallida (no es un 4xx ni una duda; si el escenario no nombra el motivo, cualquiera del vocabulario) —no programes la ruta de captura a mano—;
`gatewayFails(GatewayCall.CAPTURE, referencia, 500)` para «la pasarela responde un 5xx» a esa llamada de ese cobro (un 5xx, o un 4xx que usa para «repite», como 429): la acción queda EN DUDA, y el escenario sigue valiendo con cualquier pasarela —no escribas su ruta en el flujo—; con 400 o 402 lanza, porque eso es un rechazo;
`gatewayCurrency(referencia, "KWD")` antes de programar un cobro en otra moneda que la de los escenarios: el doble habla de sus importes con SUS decimales (KWD 3, JPY 0) y la nombra en sus respuestas, que es de donde el adaptador la lee —no parchees el doble con una tabla tuya ni conviertas importes a mano; un código que no es vigente lanza—;
`gatewayAnswersLate(GatewayCall.CAPTURE, referencia, "CAPTURED", ms)` para la pasarela que retiene su respuesta
mientras el aviso llega antes (envía el aviso desde otro hilo); con `GatewayCall.STATUS` retiene la consulta (por el id y por la referencia) que dispara el aviso.
`gatewayExpiresAuthorization(referencia)` simula la autorización que caducó
antes de capturarse, y `ageForReconciliation("<barrido>", id)` deja rancia la marca de espera de
un cobro para que lo tome la próxima pasada del barrido; `holdFromReconciliation("<barrido>", id)` hace lo
contrario —deja la marca en el futuro, para que el barrido NO toque un cobro que acaba de entrar en vuelo—. No
escribas un UPDATE a mano para ninguna de las dos cosas.

Por qué el registro va **antes** y en su propia transacción: si la llamada a la pasarela va dentro
de una transacción que después se deshace, la pasarela cobró y aquí no queda nada que reconciliar.

## Lo que nunca

- Datos de tarjeta en ningún sitio: solo tokens y referencias opacas.
- Un `UUID.randomUUID()` como clave de idempotencia.
- Decidir un desenlace leyendo el cuerpo del aviso.
- Reintentar una escritura a la pasarela tras un timeout o un 5xx.
- `java.util.Currency`, o una tabla tuya, para saber si una moneda es vigente o cuántos decimales tiene: el JDK acepta
  monedas retiradas y no conoce UYW. Usa `Currencies` (`domain.payment`), la tabla del dominio que comparten los cuatro
  servidores del diseño y que lee `MoneyAmounts`.

## Referencias

| Archivo | Cuándo leerlo |
|---|---|
| `references/security.md` | Antes de tocar nada del aviso, del adaptador o de la idempotencia |
| `references/outcomes.md` | Al escribir los handlers de los desenlaces |
| `references/reconciliation.md` | Al escribir el handler del barrido |
| `references/troubleshooting.md` | Cuando un escenario de pagos falla |

## Validación

- `./gradlew compileJava` y el `integrationTest` de los escenarios `FL-*`, contra la pasarela de
  prueba de `infra/` (WireMock hablando el protocolo de la elegida).
- `references/troubleshooting.md` para lo que suele fallar.
