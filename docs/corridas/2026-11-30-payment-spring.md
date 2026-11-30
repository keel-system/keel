# Corrida de `payment` con keel-spring en keel-registry (Stripe), sobre la v0.2.4

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `payment` v0.2.4 (DSL 2.33, relacional, capa `payments` con `partial-refund`, `customer-action` y `off-session`) |
| Stack | `postgresql · rabbitmq · keycloak · stripe` |
| Generador | `keel-spring@0.4.0` (con G3-G8 de 2026-11-30) |
| Diseño listo al generar | sí |
| Matriz final | **76/76 OK** (primera pasada 57/76: los 19 fallos, `culprit: test`, por un helper del propio agente) |
| Huella del agente | 422 archivos registrados por `build`, 0 adoptados, **24 reescritos**, 0 borrados |
| Huecos del diseño | 1 en design-gaps.yaml + 1 que no reportó nadie |
| Huecos del generador | 2: G9 (la nota del barrido devolvía a su origen el cobro en vuelo que la pasarela no conoce) y G10 (el despacho no traducía el fallo del commit que abre el mediator) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\payment-spring`, commit `6c367ad` («Generado
desde specs/payment v0.2.4»).

## Lo que pasó

La huella son los 18 handlers de `application/usecases/`, las entidades `Payment`, `Wallet`, `PaymentMethod` y `Refund`
y el README (los TODO del agente) y **`CommandDispatcherAdapter.java`**, que es de build y el informe no menciona.

- **G9, la nota del NOT_FOUND con id** (lo reportó el agente). `notFoundSweepNote` de keel-core decía que un cobro en
  capturing, canceling o refunding que la pasarela no conoce «vuelve al estado del que salió», confundiendo «no lo
  conoce» con «lo conoce y no recibió la acción». El diseño 0.2.4 lo declara anomalía (no cambia); el agente siguió el
  diseño. Neutral: estaba en los cuatro generadores. Arreglado en `74620f71`.
- **G10, el despacho no traducía** (no lo reportó nadie: lo destapó la huella). `PaymentOutcomeApplier` (de build) llama
  a `dispatcher.dispatch(markX)` sin transacción abierta: la abre y la confirma el mediator, el `save` de dentro va en
  ella (ajena: no traduce, SC-5) y el conflicto de versión salta en ese commit como
  `ObjectOptimisticLockingFailureException`. Los `catch (ConcurrentModificationError)` de captura, anulación y
  devolución quedaban muertos, y el agente reescribió el adaptador para traducir. Es el hueco que dejó `86c586a6`. Ahora
  `PersistenceErrors.dispatched` y el adaptador lo hacen (SC-6 en `claim-check`, `--sabotage=raw-dispatch`). keel-nest
  tenía el mismo hueco (su adaptador no traducía con la transacción del mediator) y se arregló igual; keel-dotnet y
  keel-go traducen en toda transacción que abren.

Lo que el informe atribuía al generador y no lo es:

- `refundedAmount` sale `numeric(38,2)` frente a `amount` (19,3): el diseño lo declara `type: decimal` sin escala, y
  (38,2) es el default de los cuatro generadores. Corrección del diseño: `refundedAmount` como `Amount`.
- `validate-infra.sh` «necesita» `CONTAINER_RUNTIME=podman`: el script ya cae a podman sin `docker` en el PATH; el
  entorno tenía un `docker` que no respondía.
- La sobrecarga ambigua de `paymentExpect`: helper `PaymentFlowSupport` del propio agente.

## designGaps

- `payment.markCanceled.gateway-payment-id` — `markCanceled` no dice si guarda el `gatewayPaymentId` del desenlace
  cuando el cobro no tenía uno (una anulación que llega antes de la respuesta síncrona). La generación lo guarda solo si
  el cobro no tenía uno. Fuente: keel-spring-code.
- `payment.refundedAmount.scale` — no lo reportó nadie como hueco del diseño: `refundedAmount` es `decimal` sin escala
  mientras `amount` y las devoluciones son `Amount` (3 decimales); con 3 decimales se redondearía al guardar.

Los dos se cierran con `/keel-evolve` sobre `keel-registry/specs/payment`.
