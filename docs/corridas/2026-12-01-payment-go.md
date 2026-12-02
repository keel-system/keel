# Corrida de `payment` con keel-go en keel-registry (Stripe), sobre la v0.3.1

| Etiqueta | Valor |
|---|---|
| Papel | control |
| Diseño | `payment` v0.3.1 (la v0.3.0 con el `/keel-evolve` de los designGaps de payment-dotnet; capa `payments` con `partial-refund`, `customer-action` y `off-session`; moneda en la entrada) |
| Stack | `postgresql · rabbitmq · keycloak · stripe` |
| Generador | `keel-go@0.3.0` (después de `735e08f7`: G15 ya dentro) |
| Diseño listo al generar | sí |
| Matriz final | **33/33 OK** (sin arbitrajes) |
| Huella del agente | 357 archivos registrados por `build`, 0 adoptados, **24 reescritos**, 0 borrados |
| Huecos del diseño | 1 en design-gaps.yaml (`cancelPayment` desde `actionRequired` con la pasarela en `authorized`) |
| Huecos del generador | 2: G16 y G17 (ver § Arreglos) |
| Agujeros de la puerta | 0 |
| Convertidos en id | ninguno |
| Coste del diseño | — |

Proyecto en `C:\Users\antonio.suarez\proyectos\keel\keel-registry\services\payment-go`, commit `706ecb8` («Generado
desde specs/payment v0.3.1»).

## Lo que pasó

La huella son los TODO del agente: 18 handlers, los cuatro `*_behavior.go` y `cmd/server/broker.go`, todos sin la
cabecera de generado y sin rodear ningún defecto. A eso se suma una sección «Despliegue en producción» añadida al README.
Los `//lint:ignore U1000` de `internal/domain/payment.go` (generado) que el informe señala no son defecto:
`go tool staticcheck ./...` sale vacío sobre el proyecto terminado. Los dos helpers que el agente escribió en
`tests/integration/flow_helpers_test.go` usando piezas privadas del arnés sí son huecos del generador.

## Arreglos

- **G16, no había forma de programar una captura que la pasarela da por fallida** (los cuatro, arnés).
  - FL-STL-002 pide `ch-063`, «a cuya captura la pasarela responde que falló», tras la decisión B del evolve: es un rechazo de la captura.
  - El adaptador ya lo trataba (`Capture` devuelve `GatewayFailed`), pero el arnés solo tenía el éxito (`GatewayCaptures`), el 4xx (`GatewayRejects`) y la autorización caducada.
  - Para la anulación existía `GatewayCancelFails`. El agente escribió el equivalente de la captura con `gatewayStubPath` y `gatewayObject`.
  - Ahora los cuatro arneses tienen `gatewayCaptureFails(referencia, motivo)`.
- **G17, `gatewayAnswersLate` no admitía la consulta de estado** (los cuatro, arnés; lo nota keel-go).
  - FL-STL-009 necesita el aviso aplicado con la captura en vuelo.
  - En keel-dotnet el agente lanzó la captura sin esperar y mandó el aviso al ver la llamada en la pasarela. En Go la única concurrencia del arnés es `ExchangeAll`, que lo lanza todo a la vez, así que el orden solo se fija reteniendo también la consulta que dispara el aviso.
  - El agente lo escribió con `gatewayRoute` y `gatewayMappingDelayed`.
  - Ahora `gatewayAnswersLate` con la llamada de estado retiene la consulta por el id y la búsqueda por la referencia (lo mismo que programa `gatewayReports`). La skill de keel-go enseña la receta.
- **Redes**:
  - Sondas nuevas en los `stub-check` de keel-dotnet, keel-go y keel-nest, contra WireMock y con las dos pasarelas.
  - `test/payment-harness.test.js` de keel-nest.
  - La forma del helper en `test/saved-card.test.js` de keel-spring, más `compile-check`.
  - La paridad de los cuatro en `keel-go/test/payment-in-doubt-parity.test.js`.

Lo que el informe atribuía al generador y no lo es: los `//lint:ignore` (ver arriba).

## designGaps

- `payment.cancelPayment.actionRequired-authorized` — el diseño no dice qué hace `cancelPayment` desde `actionRequired`
  cuando la pasarela responde que el cobro ya está `authorized`. Hoy el código lo devuelve a `authorized` y publica
  `PaymentActionRejected` con `status: authorized`. Propuesta: fijar esa arista (o su alternativa) y el evento.
  Fuente: keel-go-code. Se cierra con `/keel-evolve` sobre `keel-registry/specs/payment`.
