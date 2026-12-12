# Sonda card-charges, primera tanda (2026-12-12)

Sonda nueva de la capa de PAGOS, la única sin sonda en el ciclo (keel-probes `acc9b4e`): la fixture payment-checkout
recortada a 11 escenarios —cobro de un paso, devolución, aviso firmado de la pasarela y barrido de reconciliación—, sin
medios guardados, sin autorizar y capturar por separado, sin acción del cliente, sin mensajería ni seguridad. 13/13 con
la revisión y el análisis de huecos de los agentes de contexto limpio y tres pasadas de careo. Generadores en
`dbe5f6e3`, `claude-sonnet-5-5`, small. Lote `card-charges-20261212-0613`. La matriz cruza las dos pasarelas.

| Corrida | Matriz | Huella | audit sin declarar | Tokens (salida / entrada+caché) | Min | Desenlace |
|---|---|---|---|---|---|---|
| spring-postgresql-stripe | 11/11 (KO por la huella) | 11 de 254 | 1 | 45 k / 3315 k | 5,8 | G153 (columna propia, mal declarada) y G154 rodeados |
| nest-mysql-mercadopago | OK (11) | 9 de 237 | 0 | 44 k / 2250 k | 5,1 | verde; G153 rodeado en silencio (sin efecto con MercadoPago) |
| dotnet-mysql-stripe | — | 8 de 265 | 0 | 36 k / 1649 k | 2,6 | parada en la fase 1 por G153 (un mapa en memoria) |
| go-postgresql-mercadopago | 10/11 | 8 de 225 | 0 | 44 k / 2319 k | 5,1 | FL-CHG-003 en rojo por G154; G153 rodeado en silencio |

## Huecos del generador

- **G153 (keel-core, neutral).** Con `payments.refund.reference`, el barrido consulta la devolución en vuelo por esa
  referencia (`refundStatus`), y nada obligaba a que el diseño la guardara: la fixture payment-checkout tampoco lo hacía.
  Los cuatro agentes lo resolvieron distinto: spring con una columna `pending_refund_reference` (declarada a medias),
  dotnet con un mapa en memoria (y se paró en la fase 1), nest pasando el `chargeRequestId` y go una cadena vacía; los dos
  últimos solo funcionan con MercadoPago, que localiza la devolución por diferencia. Arreglo:
  `CHK-PAYMENTS-REFUND-REFERENCE-UNSTORED` exige el campo en el registro o en una hija, con su mutación; payment-checkout y
  la sonda ganan `refundRequestId`, y la nota del barrido dice de dónde se lee.
- **G154 (keel-spring y keel-go).** Con `scalePolicy: reject`, el importe se redondeaba con HALF_UP ANTES de validar: en
  spring en el constructor compacto del mensaje (que corre antes que Bean Validation) y en go en el lector de la API (antes
  de sus comprobaciones). `10.555` se cobraba como `10.56` (FL-CHG-003 de go). Ahora solo se rellena la escala. La prueba
  emitida de la API gana el caso `scale` (regla `digits`) en los cuatro: `api-check --sabotage=scale-round` cae en
  exactamente su caso en las tres fixtures con un decimal reject, y la `go-check` del código anterior cayó en exactamente
  ese caso. keel-nest y keel-dotnet ajustan en el mensaje, después del borde, y lo pasaban.

## Apuntes sin G

- spring declaró el arreglo de G153 en `generator-gaps.yaml` con el archivo de la entidad JPA y no con el del adaptador
  que también cambió: el rojo de la huella es de declaración.
- spring añadió un `ClockConfig` porque inyectó un `Clock` en sus handlers (elección suya; build no lo pide sin plazos).
- go: una pasarela de prueba que contesta algo que no es JSON (una referencia sin programar) sale como 500 en vez de
  dejar el cobro en duda; con el rechazo en el borde de G154 ya no se llega ahí.

## designGaps

- `pendingRefundReference` (spring, persistence): es G153.

## Control (`card-charges-20261212-0700`)

spring, nest y go 11/11; dotnet 11/11 (el «KO» de su matriz era la línea de la puerta de la huella en singular, que el
triage leía como la matriz: arreglado). G153 y G154 confirmados en los cuatro: `refundPayment` guarda `refundRequestId`
y el barrido lo pasa a `consultRefund`; FL-CHG-003 (10.555 → 400) pasa sin que nadie toque el lector ni el mensaje.

- **G155 (keel-dotnet, HECHO).** La prueba emitida del aviso esperaba un 401 en un `GET` a `/webhooks/payments`, y sin
  seguridad la ruta solo sirve `POST`: 405. El agente lo cambió y lo declaró. Ahora la prueba sigue a `usesHttpSecurity`;
  variante `payment-checkout-open` en `cs-check --fixtures` (121 variantes, en verde).

Divergencias entre agentes que ningún escenario mide (de la sonda, no del generador): si `refundRequestId` se vacía al
volver a `captured` (spring y dotnet sí, nest y go no; la prosa dice que se conserva); un `pending` con id de la pasarela
que esta no encuentra (spring y dotnet `notReceived`, nest y go a la siguiente pasada); y una respuesta de devolución que
no es ni `refunded` ni `pending`. **Ciclo de card-charges CERRADO.**
