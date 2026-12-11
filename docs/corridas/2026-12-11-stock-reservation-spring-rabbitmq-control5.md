# Sonda `stock-reservation`: control de G131 y G132 (spring-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control de G132 (lector de la envoltura de entrada) |
| Generador | `keel-spring@0.4.0` en `b8c6e1ae` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 23/23 OK |
| Huella del agente | 10 reescritos de 304; `audit` sin nada sin declarar |
| Clasificación de la huella | 9 TODO · 0 consulta · 1 generador (G133) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 68 k / 4275 k, 19 turnos |
| Sandbox | small, 30,1 min de reloj |

Lote `stock-reservation-20261211-0652`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G132 confirmado**: `InventoryEventsListener` lee con `EventEnvelope.parse(mapper, body)`, sin lector propio; no captura `MessageContractViolation`, que va a la DLQ; filtra por `metadata().eventType()` y lee `data` con `treeToValue`.
- **G133 (hueco del generador, destapado por G132)**: los helpers `deliver<Evento>` de `AbstractFlowIT` emitían la envoltura con solo `eventId` y `eventType`, y el lector estricto de G132 la rechazaba (8 FALLO de la primera pasada, culprit: harness). El agente la completó y lo declaró en `generator-gaps.yaml`. Arreglado en el generador.
- Nota menor, sin G todavía: el javadoc de cada `<Evento>Message` dice «Lo consume <Evento>Listener», uno por suscripción, cuando con RabbitMQ y la cola compartida la skill exige un solo listener.
- Mejora opcional de la red: FL-RES-004 pasaba con la envoltura incompleta «por la razón equivocada» (el mensaje iba a la DLQ por `MessageContractViolation`); el arnés no afirma el MOTIVO del descarte.
