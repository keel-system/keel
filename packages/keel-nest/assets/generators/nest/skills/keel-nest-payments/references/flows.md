# Los flujos contra la pasarela de prueba

En el perfil `local`, `payments.gateway.base-url` apunta al WireMock de `infra/docker-compose.yaml`, y los flujos lo
programan con los helpers de `test/integration/support/flow.ts` (los mismos nombres que el arnés de keel-spring; por
debajo, `test/integration/support/payment-gateway.ts`). La API es **neutra**: no nombra la pasarela, y el mismo
flujo vale con cualquiera. El reset de cada flujo vacía el stub: lo que necesita un escenario se programa en su
Given.

## Programar el desenlace de un cobro

```ts
import { gatewayAuthorizes, gatewayDeclines, gatewayDoesNotAnswer, GatewayCall, gatewayIdFor, useFlow } from './support/flow.js';

await gatewayAuthorizes('order-1');                     // el cobro de esa referencia queda autorizado
await gatewayCharges('order-2');                        // cobrado en el acto
await gatewayRequiresAction('order-3');                 // exige 3DS: ACTION_REQUIRED con su acción
await gatewayDeclines('order-4', 'insufficientFunds');  // rechazado, con un motivo del vocabulario neutro
await gatewayDoesNotAnswer(GatewayCall.CHARGE);         // corta la conexión: el cobro queda EN DUDA
```

Cada helper de cobro casa **solo** con la petición que lleva esa referencia: varios cobros conviven en el mismo
flujo. `gatewayIdFor(referencia)` es el id que la pasarela de prueba le asigna, determinista, para nombrarlo antes
de pedir el cobro.

## Lo que pasa después

- `gatewayReports(referencia, 'CAPTURED' | 'NOT_FOUND' | …)`: lo que contesta cuando se le pregunta (por id y por
  referencia) — lo que lee el aviso y el barrido.
- `gatewayCaptures`, `gatewayCancels`, `gatewayRefunds(referencia, '5.00')`: las acciones de seguimiento.
- `gatewayExpiresAuthorization(referencia)`: la autorización caducó antes de capturarse — la captura se rechaza y
  el cobro queda anulado. Ningún escenario puede esperar los días reales.
- `gatewayFails(GatewayCall.CAPTURE, referencia, 500)`: la pasarela FALLA a esa llamada de ese cobro (un 5xx, o un
  4xx que usa para «repite», como 429), sin código de rechazo de negocio: la acción queda EN DUDA. Es «la pasarela
  responde un 5xx» de un escenario. **No escribas la ruta de la pasarela en el flujo** (`stubFailure('POST', '/v1/…')`):
  el escenario tiene que valer con cualquier pasarela. Con un status que la pasarela usa como respuesta (400, 402) lanza.
- `gatewayCurrency(referencia, 'KWD')`: el cobro de esa referencia es en esa moneda, y el doble habla de sus importes con
  SUS decimales (KWD 3, JPY 0) y la nombra en sus respuestas, que es de donde el adaptador la lee. Llámalo antes de
  programar el cobro cuando el escenario cobra en otra moneda que la de los escenarios. **No parchees el doble** con una
  tabla tuya ni conviertas los importes a mano. Un código que no es vigente (o en minúsculas) lanza.
- `gatewayRejects(GatewayCall.REFUND)`: la pasarela rechaza esa llamada (4xx). **Tras rechazar una captura, una
  anulación o una devolución, el servidor le pregunta el estado real del cobro** (el rechazo no lo dice; lo hacen los
  adaptadores de los tres generadores), así que el Given programa las dos cosas:

  ```ts
  await gatewayRejects(GatewayCall.CAPTURE);
  await gatewayReports('ch-022', 'AUTHORIZED');   // sigue autorizado: el rechazo no movió nada
  ```

  Sin el `gatewayReports`, la consulta no encuentra el cobro (`NOT_FOUND`) y el handler no puede distinguir el rechazo
  de un cobro que la pasarela no conoce. **No lo arregles en el adaptador**: la pasarela real sí conoce el cobro, y el
  adaptador es el mismo servidor que el de keel-spring y keel-dotnet.
- `gatewaySavesPaymentMethod()`: guardar un medio de pago funciona.
- `gatewayCallCount(GatewayCall.CHARGE)` y `gatewayRequests(...)`: cuántas veces y qué se le mandó (la clave de
  idempotencia viaja en la cabecera de la pasarela: `stubRequestHeader(request, '<cabecera>')`).

## El aviso

```ts
const flow = useFlow();
await gatewayReports('order-1', 'CAPTURED');
const response = await sendGatewayNotice(flow, 'order-1');        // firmado como lo firma la pasarela
expect(response.status).toBe(200);
expect((await sendForgedGatewayNotice(flow, 'order-1')).status).toBe(401); // firma alterada: no se consulta nada
```

## El barrido

El barrido lo dispara su cron, como en producción. Para que tome un cobro concreto sin esperar el umbral real:
`await ageForReconciliation('<barrido>', id)` deja rancia su `awaitingSince` (el nombre es el de
`payments.reconciliation.sweep`), y después se espera con `eventually` a que el estado cambie. No escribas un
UPDATE a mano para eso.

Para lo contrario —un cobro que acaba de entrar en vuelo y que el barrido NO tiene que tocar—,
`await holdFromReconciliation('<barrido>', id)` deja su `awaitingSince` en el futuro. Con el umbral local en segundos y el
cron en minutos, sin él ese cobro también estaría rancio cuando llegue el ciclo:

```ts
await ageForReconciliation('sweepPendingPayments', atascado);      // el que el barrido tiene que rescatar
await holdFromReconciliation('sweepPendingPayments', recienEnVuelo); // el que tiene que dejar en paz
await eventually(async () => (await gatewayRequests(GatewayCall.STATUS)).length >= 1, 6 * 60_000);
```

## Lo que el arnés no programa solo

La pasarela de prueba **no tiene respuesta por defecto**: lo que un escenario no programa, el WireMock lo contesta
con un 404, que el adaptador lee como un cobro `FAILED` (o como `NOT_FOUND` si es una consulta). Cada Given programa
la respuesta de su referencia; «un token válido de la pasarela de prueba» en un escenario es `gatewayAuthorizes`
(o `gatewayCharges`) sobre esa referencia.
