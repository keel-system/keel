# Sonda file-vault, segundo control (2026-12-11)

Segundo control, con G144-G147 arreglados. Generadores en `17ecb3f0`, `claude-sonnet-5-5`, small. Lote
`file-vault-20261211-2305`.

| Corrida | Matriz | Huella | audit sin declarar | Tokens (salida / entrada+caché) | Min | Desenlace |
|---|---|---|---|---|---|---|
| spring-postgresql-rabbitmq-redis | OK (13) | 5 de 243 | 0 | 30 k / 1839 k | 4,2 | verde; dos designGaps (uno falso, otro es G148) |
| nest-mysql-kafka-valkey | OK (13) | 8 de 230 | 0 | 23 k / 1228 k | 4,1 | verde, limpio |
| dotnet-postgresql-snssqs-valkey | OK (13) | 8 de 252 | 0 | 31 k / 1763 k | 7,1 | verde, limpio |
| go-mysql-rabbitmq-redis | OK (13) | 8 de 222 | 0 | 27 k / 1582 k | 5,4 | verde, limpio |

Los cuatro clasificadores: ningún reescrito rodea un defecto del generador. Confirmados G144 (la CLI de MySQL ya lleva
utf8mb4 y nadie la toca), G146 (`PublicURL` con `EscapedPath`) y G147 (`EnsureBuckets` sin `smithy-go`; `go.mod` solo
gana indirectos de tidy).

## Huecos del generador

- **G148 (keel-spring)**: keel-nest, keel-dotnet y keel-go emiten una prueba de la API con los casos de
  `keel-core/gen/api-cases.js` (los 400 de cada restricción de entrada, el 401/403, el 404/405, el 415…); keel-spring
  no. Las sondas delegan los 400 de validación en esa prueba («la mide la prueba emitida de la API»), y en keel-spring
  nadie los mide. Lo declaró el agente de spring como designGap; el veredicto de «ruido» del mismo designGap en
  purchase-orders (2026-12-10) no valía para spring.

## De la herramienta

- **El triage leía la matriz del texto del agente**: `scenarioVerdict` buscaba `RESULTADO:` en todo el jsonl, y en nest
  cogió «100%».» del resumen final. Peor: un resumen que dijera OK tras un KO real habría ganado. Ahora solo lee las
  salidas de las órdenes de shell (`shellOutputs`, `scripts/cloud-runs/lib/triage.js`), no el texto del agente ni el
  informe de un subagente; prueba en `scripts/cloud-runs/test/cloud-runs.test.js`, y sobre las tres tandas de file-vault
  da lo mismo salvo esa línea.

## designGaps

- `FL-DOC-002/003` «no fijan la portada»: falso, el diseño dice «una portada PNG de 1024 bytes».
- `input-constraint-scenarios`: es G148.

**Ciclo de file-vault CERRADO** salvo G148, que es de paridad y no de la sonda.
