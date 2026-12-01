# Corrida de `payment` con keel-dotnet en keel-registry (Stripe), sobre la v0.2.4

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `payment` v0.2.4 (DSL 2.33, relacional, capa `payments` con `partial-refund`, `customer-action` y `off-session`) |
| Stack | `postgresql · rabbitmq · keycloak · stripe` |
| Generador | `keel-dotnet@0.3.0` (después de `c2da0315`) |
| Diseño listo al generar | sí |
| Matriz final | **32/32 OK** (primera pasada 31/32: FL-MTH-003, `culprit: code`) |
| Huella del agente | 434 archivos registrados por `build`, 0 adoptados, **37 reescritos**, 0 borrados |
| Huecos del diseño | 1 en design-gaps.yaml + 1 que no reportó nadie |
| Huecos del generador | 4: G11, G12, G13 y G14 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\payment-dotnet`, commit `3f4a34b` («Generado
desde specs/payment v0.2.4»). Es una de las regeneraciones de control del paso 5 de `PLAN-CORRIDAS-PAYMENT-1128.md`. La
evaluación y el plan de los arreglos: `PLAN-CORRIDAS-PAYMENT-1130.md`.

## Lo que pasó

Lo que escribió `build` se reprodujo en memoria con `planService` y se comparó archivo a archivo: 435 archivos, 397
iguales. La huella son los TODO del agente (handlers, entidades, mapper, README) y cuatro archivos fuera de ellos:
`WalletRepository.cs` y `config/parameters/{develop,production}/payment.yaml` (de build, parcheados), el orden de las
devoluciones en `PaymentApplicationMapper.cs` y `BrokerBindings.cs` (del agente).

## Arreglos

- **G11, develop y production tomaban el `testValue` del parámetro** (los cuatro, grave). `parameterProfileValue` usaba
  `testValue ?? default` en todos los perfiles: con `actionRequiredTimeoutHours { default: 24, testValue: 1 }` producción
  anulaba un 3DS a la hora. El agente lo corrigió a mano. Ahora develop y production van con el `default`, y el `.env`
  de `deploy/`, que corre con develop, también (decisión escrita en `gen/deploy.js`). `027438a5`.
- **G12, el save en cascada de Wallet violaba el índice condicionado sobre la hija** (FL-MTH-003, la primera pasada en
  rojo). El relevo que keel-nest tenía desde `37e53dea` pasa a keel-core (`childReliefs`, `childReliefNote`) y lo emiten
  los cuatro. Medido antes de arreglar con el sujeto `mailer-child-conditional`: keel-go y keel-spring caían igual; en
  keel-dotnet EF escribe los UPDATE antes que los INSERT, así que solo caía el paso entre dos hijas. Redes: `db-check` de
  keel-dotnet y keel-go y `relief-check` nuevo de keel-spring, con `--sabotage=child-relief` en PostgreSQL y MySQL.
  `e9d43e22`.
- **G13, no había forma neutral de que la pasarela respondiera un 5xx a una llamada** (los cuatro, arnés). Los agentes de
  dotnet, nest y spring escribieron la ruta de Stripe en FL-REC-002. `gatewayFails(llamada, referencia, status)` en los
  cuatro arneses, sobre `payment-probes.js`, con la guarda de IN_DOUBT_ANSWERS. `43665304`.
- **G14, el mensaje de la unicidad nombrada salía del primer error con ese `code`** (los cuatro). La unicidad del medio
  preferente respondía «El cobro cambió…» (el `when` de capturePayment). Ahora sale del `when` de las operaciones que
  escriben la raíz de la constraint. `da07cce7`.

Lo que el informe atribuía al generador y no lo es:

- `refunded_amount numeric(38,2)`: es del diseño (`refundedAmount: decimal` sin escala), como en la corrida del 11-28.
- `currency` y `card_last4` en `varchar(255)`: los value types solo declaran `pattern`; el diseño puede declarar
  `maxLength`.
- El orden de las devoluciones (`InOrder` en el mapper): la regla está en prosa en `use-cases` y el DSL solo reconoce
  `position`/`order`/`sortOrder`/`sequence` como campo de orden de una hija. Divergencia entre generadores sin un campo
  de orden (keel-go lee las hijas por id, los otros tres no las ordenan): no es un defecto confirmado.
- Usings sin usar y `UseCaseMediator.Run` sin uso: cosmético, compila sin warnings.

## designGaps

- `payment.cancelPayment.canceling-captured` — la transición `canceling → captured` no está en el ciclo de vida de
  `Payment`: si la pasarela responde una anulación con el cobro ya capturado, o el barrido lo consulta en canceling y lo
  da por capturado, el cobro se queda en canceling y el barrido lo consulta para siempre. Propuesta: añadir la transición
  (la aplicaría markCaptured, con PaymentCaptured) o rechazar la anulación y volver a cancelOrigin con un
  PaymentActionRejected. Fuente: keel-dotnet-code.
- `payment.refundedAmount.scale` — no lo reportó nadie como hueco del diseño (sigue de la corrida payment-spring del
  11-30): `refundedAmount` es `decimal` sin escala mientras `amount` y las devoluciones son `Amount`.

Los dos se cierran con `/keel-evolve` sobre `keel-registry/specs/payment`.
