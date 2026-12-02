---
name: keel-dotnet-payments
description: Guía de los cobros con pasarela (capa payments) en un proyecto generado por keel-dotnet — qué generó build y qué te toca a ti, cómo se cobra sin cobrar dos veces, y las defensas que no puedes quitar. Es la misma con cualquier pasarela; lo propio de la elegida está en su skill (keel-dotnet-stripe, keel-dotnet-mercadopago). Usar cuando el diseño declara la capa payments.
---

# Cobros con pasarela (capa `payments`)

**Lee esto antes de escribir el primer handler que toque un cobro.** Igual que con el correo, build genera
**más** de lo habitual: el puerto, el adaptador de la pasarela elegida y el aviso con su firma ya están escritos.
Lo que te queda es la lógica de los casos de uso, y en ella está lo único que puede cobrar dos veces. Es el mismo
servidor que el de keel-spring y keel-nest del diseño: misma clave de idempotencia, mismas variables, mismo aviso.

## Antes de empezar

- Aplica solo si el diseño declara la capa `payments` (mira `specs/payments.keel.yaml`, entero).
- Sigue `{{keel:docs}}/conventions/mapping.md` y la frontera de `{{keel:docs}}/architecture.md`: el proyecto
  Application solo ve los puertos (el compilador lo impide de otro modo).
- La pasarela elegida está en `keel-stack.json` (`paymentGateway`). Sus particularidades —sandbox, lo que está sin
  verificar, cómo se ve un rechazo— están en su skill.

## Qué dejó listo build — y qué NO vas a escribir

`<Raíz>` es el nombre de la solución (`PaymentCheckout`, por ejemplo).

| Ya está | Dónde |
|---|---|
| El vocabulario neutro: estado, desenlace, medio de pago, petición de cobro | `src/<Raíz>.Domain/Payment/GatewayStatus.cs`, `src/<Raíz>.Domain/Payment/GatewayOutcome.cs`, `src/<Raíz>.Domain/Payment/PaymentSource.cs`, `src/<Raíz>.Domain/Payment/ChargeRequest.cs` |
| «No se sabe qué hizo la pasarela» | `src/<Raíz>.Domain/Payment/PaymentGatewayUnavailableException.cs` |
| El puerto de salida | `src/<Raíz>.Application/Ports/IPaymentGateway.cs` |
| **El adaptador de la pasarela elegida**, entero, y **la verificación de la firma de sus avisos** | `src/<Raíz>.Infrastructure/Payment/<Pasarela>/` |
| El cliente HTTP de la pasarela, sin reintentos (tampoco por debajo) | `src/<Raíz>.Infrastructure/Payment/PaymentGatewayHttp.cs` |
| La clave de idempotencia y la referencia de un medio guardado | `src/<Raíz>.Infrastructure/Payment/GatewayKeys.cs` |
| La conversión de importes (la tabla de unidades menores de keel-core) | `src/<Raíz>.Infrastructure/Payment/MoneyAmounts.cs` |
| El endpoint del aviso (`POST /webhooks/payments`, sin credencial, cuerpo leído como texto) | `src/<Raíz>.Api/Rest/PaymentNoticeEndpoint.cs` |
| Aviso → consulta a la pasarela → desenlace | `src/<Raíz>.Application/Payment/PaymentNotices.cs` |
| Desenlace → la operación del diseño que lo aplica | `src/<Raíz>.Application/Payment/PaymentOutcomeApplier.cs` |
| La consulta del barrido para un cobro, su umbral y su lote | `src/<Raíz>.Application/Payment/PaymentReconciliation.cs` (`Consult`, `StaleBefore`, `BatchSize`) |
| Configuración por perfil, con la pasarela de prueba en local | `config/parameters/<perfil>/payments.yaml` y `src/<Raíz>.Infrastructure/Payment/PaymentGatewaySettings.cs` |
| El registro en el contenedor | `src/<Raíz>.Infrastructure/Payment/PaymentsRegistration.cs` (`AddPayments`, llamado desde `Program.cs`) |
| Las pruebas del adaptador y del aviso | `tests/<Raíz>.UnitTests/PaymentGatewayTests.cs`, `tests/<Raíz>.UnitTests/PaymentNoticeEndpointTests.cs` |
| El arnés de la pasarela de prueba | `tests/<Raíz>.IntegrationTests/Support/PaymentGateway.cs` (y `SendGatewayNotice` en `FlowTest`) |

> **No escribas otro adaptador, no toques la verificación de la firma, no leas el estado del cuerpo del aviso y no
> hagas que el endpoint del aviso lea el cuerpo con el contrato del cable.** Las razones están en
> `references/security.md`, y quitar cualquiera de esas cosas no rompe ningún escenario: el servidor sigue cobrando,
> y cobra mal.

## Lo que sí te toca

Los handlers de las operaciones que nombra la capa. build **no** les inyecta los puertos de la pasarela: añade tú
`IPaymentGateway`, `PaymentOutcomeApplier` o `PaymentReconciliation` a su constructor primario (el contenedor ya los
tiene registrados). Siempre en este orden, y el orden es la defensa:

1. **Cobro** (`charge.operation`): comprueba las precondiciones, **registra el cobro en `pending` con
   `AwaitingSince` y guárdalo** (`await paymentRepository.Save(payment, cancellationToken)`), y solo entonces llama a
   `paymentGateway.Authorize(new ChargeRequest(...), cancellationToken)`. Con la respuesta, aplica el desenlace con
   `paymentOutcomeApplier.Apply(outcome, cancellationToken)` (o directamente la transición, si estás en la misma
   operación).
   - La operación la despacha el endpoint **sin transacción abarcadora** (`DispatchWithoutTransaction`), así que ese
     `Save` **confirma** antes de la llamada. No la envuelvas en una transacción tuya.
   - Si `Authorize` lanza `PaymentGatewayUnavailableException`: **no reintentes**. El cobro se queda en `pending` y
     respondes con él; lo resolverá el barrido.
   - La referencia de la `ChargeRequest` es `charge.reference`: de ella sale la clave de idempotencia hacia la
     pasarela. Nunca otra.
2. **Captura, anulación, devolución**: pasa el cobro a su estado en vuelo (`inFlight`) **y guárdalo**, después llama
   al puerto, después aplica el resultado. Sin respuesta: el cobro se queda en vuelo y respondes con él. Con un
   resultado que no es el esperado (una devolución que vuelve como `Captured`), la pasarela la rechazó: aplica lo que
   declare el diseño en `onRejected` (la nota del handler lo dice).
   - Un importe parcial viaja **con la moneda del cobro**, que ya tienes en el registro: no le preguntes la moneda a
     la pasarela.
   - **Guardar un medio** (`savePaymentMethod`): devuelve `SavedPaymentMethod` (`src/<Raíz>.Domain/Payment/SavedPaymentMethod.cs`):
     la referencia opaca (se guarda y no sale nunca del servicio) y el resumen de la tarjeta (`Card`: marca, últimos
     cuatro, mes y año), que va al campo que dice `payments.savePaymentMethod.cardDetails`. Tres negativas:
     `GatewayRejectedPaymentMethodException` (el medio no vale), `PaymentMethodAuthenticationRequiredException` (la
     pasarela exige autenticar al cliente, 3DS: puede completarla y volver a pedirlo) y
     `PaymentGatewayUnavailableException` (no contestó: aquí no se guardó nada). Captura **esas** y tradúcelas a los
     errores que declare el diseño; cualquier otra excepción se deja pasar, porque es un fallo de programación y tiene
     que salir como 500.
3. **Desenlaces** (`outcomes.*`): **idempotentes**. Si el cobro ya no está en el estado de origen —lo aplicó otro
   camino—, no hagas nada y no lances. Ver `references/outcomes.md`.
   - Al salir de un estado de espera, **vacía `AwaitingSince`** (y `CustomerAction` fuera de `actionRequired`).
   - Un cobro que rechazas **antes** de llamar a la pasarela nace sin el medio y sin `GatewayPaymentId`: lo que no
     llegó a existir no se anota.
4. **Barrido** (`reconciliation.sweep`): los candidatos YA RECLAMADOS los da
   `ClaimForPaymentSweep(paymentReconciliation.StaleBefore(DateTimeOffset.UtcNow), paymentReconciliation.BatchSize(), cancellationToken)`
   en el repositorio del registro, que build generó; llama a `paymentReconciliation.Consult(reference, gatewayPaymentId,
   cancellationToken)` con cada uno. No escribas otro reclamo. Ver `references/reconciliation.md`.
   Cada cobro aislado: el fallo de uno no aborta la pasada, y solo se descarta lo esperado (la pasarela no
   contesta, un conflicto de versión, un error del diseño); lo demás se acumula y se lanza al acabar la pasada
   (una AggregateException: Application no registra, lanza), para que lo registre el reloj. Nunca un catch que lo descarte todo.

En los escenarios, sin stubs a mano (la forma de la pasarela la pone el arnés, desde `FlowTest`):
`GatewaySavesCard(marca, últimos4, mes, año)` y `GatewayRequiresAuthenticationToSave()` al guardar un medio,
y `GatewaySavesCardWithout("last4")` (o `"brand"`, `"expMonth"`, `"expYear"`) cuando la pasarela acepta el medio pero su resumen de tarjeta viene sin ese campo;
`GatewayReportsRefunded(referencia, total)` para una consulta que da el cobro devuelto por ese total (solo sin `refund.reference`; con ella, `GatewayReportsRefund(referencia, devolución, desenlace, importe, devueltoAntes)` para lo que la pasarela dice de UNA devolución: `"REFUNDED"`, `"PENDING"`, `"FAILED"` o `"MISSING"`, con lo que ya había devuelto antes);
`GatewayCancelFails(referencia, "authenticationFailed")` para una anulación que vuelve como cobro fallido, y `GatewayCaptureFails(referencia, motivo)` para la captura que la pasarela contesta como fallida (no es un 4xx ni una duda; si el escenario no nombra el motivo, cualquiera del vocabulario) —no programes la ruta de captura a mano—;
`GatewayAnswersLate(GatewayCall.Capture, referencia, "CAPTURED", ms)` para la pasarela que retiene su respuesta
mientras el aviso llega antes (envía el aviso sin esperar a la petición; el retardo, por debajo del read-timeout); con `GatewayCall.Status` retiene la consulta (por el id y por la referencia) que dispara el aviso.

## Lo que nunca

- Datos de tarjeta en ningún sitio: solo tokens y referencias opacas.
- Un `Guid.NewGuid()` como clave de idempotencia.
- Decidir un desenlace leyendo el cuerpo del aviso.
- Reintentar una escritura a la pasarela tras un timeout o un 5xx.
- `RegionInfo`/`CultureInfo`, o una tabla tuya, para saber si una moneda es vigente o cuántos decimales tiene: usa
  `Currencies` (`src/<Raíz>.Domain/Payment/Currencies.cs`), la tabla del dominio que comparten los cuatro servidores del
  diseño y que lee `MoneyAmounts`. Con ella decide el handler la moneda desconocida y los decimales de más.

## Referencias

| Archivo | Cuándo leerlo |
|---|---|
| `references/security.md` | Antes de tocar nada del aviso, del adaptador o de la idempotencia |
| `references/outcomes.md` | Al escribir los handlers de los desenlaces y al completar el TODO del aplicador |
| `references/reconciliation.md` | Al escribir el handler del barrido |
| `references/flows.md` | Al escribir los flujos `FL-*` que tocan la pasarela |
| `references/troubleshooting.md` | Cuando un escenario de pagos falla |

## Validación

- `dotnet build` sin warnings, `dotnet test` (incluye `PaymentGatewayTests` y `PaymentNoticeEndpointTests`: si una cae,
  tocaste una defensa) y los flujos `FL-*` (`bash infra/score-scenarios.sh`) contra la pasarela de prueba de `infra/`
  (WireMock hablando el protocolo de la elegida).
- `references/troubleshooting.md` para lo que suele fallar.
