# Corrida de la sonda `stock-reservation-events` con keel-dotnet (dotnet-rabbitmq, primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `412f6c1`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `01c47847` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 259 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 1 ampliado (README), 8 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`); la contradicción de `retryNotFound` la tapa la cola compartida |
| Huecos del generador | 2 que no reportó el agente: G70 y G72 |
| Agujeros de la puerta | 1 (`retry-not-found-shared-destination`: el careo y `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` no vieron la contradicción) |
| Convertidos en id | ninguno todavía (G72 lo convertirá) |
| Tokens | 31 k de salida / 1609 k de entrada+caché, 14 turnos |
| Sandbox | small, pico 1,1 GB |

Lote `stock-reservation-events-20261209-0713` (cuatro corridas a la vez, en diagonal por broker), antes con `--setup-only`.
Triage y proyecto en `D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0713/dotnet-rabbitmq/`. Clasificado por `corrida-classifier`.
Los reescritos son los TODO de build: entidad, handlers, `broker-bindings`/listeners y, salvo spring, la sección de despliegue
del README.

## Huecos del generador

- **G70 `race-conflict-as-resolved`:**
  - `InventoryEventsListener.DispatchResolvingRace` captura `ConflictException` con `CONCURRENT_MODIFICATION` y llama a `Record`, como manda la nota.
  - Si la confirmación gana el commit, la liberación pierde con el conflicto aunque `confirmed → released` sigue siendo legal, y el rechazo se pierde.
  - Con una réplica no se dispara (`AsyncEventingBasicConsumer` despacha de uno en uno); con dos, sí.
- **G72:** `RabbitTopology.cs` da `RetriesNotFound = false` a la cola compartida `stock-reservation-events.inventory`, sin avisar del `true` declarado. FL-RES-004 pasa por casualidad.

## `retry-not-found-shared-destination` (decidido por el usuario: descarte sin reintentar)

`messaging.keel.yaml` declara `retryNotFound: true` en StockReserved y StockRejected, mientras que `gaps.yaml` (clase 7),
`decisions.yaml` §3.5 y FL-RES-004 Then 3 dicen que el `RESERVATION_NOT_FOUND` va al descarte sin reintentar.
- **Diseño:** la sonda pasa a `retryNotFound: false`.
- **Puerta:** `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` no ve que un destino compartido con una suscripción `tryRecord` lo hace imposible.
- **Build:** descarta el `true` sin avisar (G72).

## designGaps

- `retry-not-found-shared-destination` — retryNotFound: true en YAML frente al descarte sin reintento de gaps.yaml, decisions.yaml y FL-RES-004; decidido: descarte sin reintentar
