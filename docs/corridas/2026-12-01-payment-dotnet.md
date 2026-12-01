# Corrida de `payment` con keel-dotnet en keel-registry (Stripe), sobre la v0.3.0

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `payment` v0.3.0 (relacional, capa `payments` con `partial-refund`, `customer-action` y `off-session`; moneda en la entrada) |
| Stack | `postgresql · rabbitmq · keycloak · stripe` |
| Generador | `keel-dotnet@0.3.0` (después de `c1bc13db`: G11-G14 ya dentro) |
| Diseño listo al generar | sí |
| Matriz final | **33/33 OK** (un arbitraje: FL-STL-005, `culprit: harness` y `culprit: test`) |
| Huella del agente | 434 archivos registrados por `build`, 0 adoptados, **26 reescritos**, 0 borrados |
| Huecos del diseño | 1 en design-gaps.yaml (`capturing → failed`) + 2 que siguen abiertos de la corrida anterior |
| Huecos del generador | 1: G15 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\payment-dotnet`, commit `2a19524` («Generado
desde specs/payment v0.3.0»).

## Lo que pasó

Lo que escribió `build` se reprodujo en memoria con `planService` y se comparó archivo a archivo: 434 archivos, 408
iguales (37 reescritos en la corrida del 11-30, 26 ahora). La huella son los TODO del agente (18 handlers, 4 entidades,
`BrokerBindings.cs`), una sección «Despliegue en producción» añadida al README, un `using` sin usar quitado de
`PaymentOutcomeApplier.cs` (cosmético: compila sin warnings, el mismo criterio que el 11-30) y **el arnés de la pasarela,
`Support/PaymentGateway.cs`, parcheado**. Los `catch` de los handlers se leyeron: lógica del caso de uso, ningún defecto
del generador rodeado dentro de un TODO.

## Arreglos

- **G15, el doble de la pasarela hablaba UNA moneda** (los cuatro, arnés). `paymentTestCurrency` da la del parámetro de
  despliegue (o EUR) y los cuatro arneses la fijaban como constante, en las respuestas y en la conversión a unidades
  menores. En `payment` la moneda viaja en la entrada (`charge.currency: { input }`) y los escenarios cobran en EUR, JPY y
  KWD; el adaptador lee la moneda de la RESPUESTA, así que `GatewayRefunds("ch-005", "1.235")` lanzaba (EUR admite dos
  decimales) y, de no lanzar, 1.235 KWD se habría leído como 12.35. El agente lo parcheó con una tabla de cuatro monedas.
  keel-spring estaba peor: convertía con `movePointRight(2)` fijo, sin mirar ni la moneda de los escenarios. Ahora
  `gatewayCurrency(referencia, moneda)` en los cuatro arneses, con la tabla ENTERA de keel-core
  (`CURRENCY_MINOR_UNITS`), la moneda de cada cobro en sus respuestas y en sus importes, y un código no vigente lanza.
  Lo neutral en `keel-core/gen/payment-probes.js` (`gatewayCurrencyRows`, `gatewayMinorUnits`, los mensajes y los casos
  `GC-*`). Redes: `stub-check` de keel-dotnet y keel-go contra WireMock con las dos pasarelas (`--sabotage=gateway-currency`:
  con Stripe cae GC-1 en keel-dotnet y GC-1 y GC-2 en keel-go, donde el sabotaje es la moneda de la respuesta), la prueba
  `test/payment-harness.test.js` de keel-nest, `payment-check` de keel-spring (GC-1 y GC-2 contra el adaptador) y
  `compile-check`; la paridad de los cuatro en `keel-go/test/payment-in-doubt-parity.test.js`. Con MercadoPago el
  sabotaje no cae, y es lo esperable: viaja en unidades mayores y el adaptador no convierte con la moneda (por eso GC-4 es
  `minorUnitOnly`).

Lo que el informe atribuía al generador y no lo es: nada más. El 5000 KWD de FL-STL-005 (5.000 en el escenario) es del
agente de pruebas, como dice el propio informe.

## designGaps

- `payment.capturePayment.capturing-failed` — el ciclo de vida no define `capturing → failed`: si la pasarela responde
  `failed` a una captura, el cobro se queda en `capturing` y solo lo resuelve el barrido. Propuesta: añadir la arista (con
  su evento) o declarar que `capturing` es el estado hasta que el barrido consulte. Fuente: keel-dotnet-code
  (`GatewayFlows.cs`, `RunCapture`).
- `payment.cancelPayment.canceling-captured` — sigue abierto de la corrida del 11-30.
- `payment.refundedAmount.scale` — sigue abierto, ya en DOS corridas (11-28 y 11-30) sin que lo reporte nadie:
  `refundedAmount` es `decimal` sin escala. Candidato obligatorio a id.

Los tres se cierran con `/keel-evolve` sobre `keel-registry/specs/payment`.
