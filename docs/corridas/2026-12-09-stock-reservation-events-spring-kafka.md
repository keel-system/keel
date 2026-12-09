# Corrida de la sonda `stock-reservation-events` con keel-spring (spring-kafka, primera tanda)

| Etiqueta | Valor |
|---|---|
| Diseño | `stock-reservation-events` v1.0.0 (keel-probes `412f6c1`; DSL 2.33, relacional, con mensajería) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation-events/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `01c47847` |
| Modelo del agente | `claude-sonnet-5-5` |
| Diseño listo al generar | sí |
| Matriz final | **14/14 OK** |
| Huella del agente | 250 archivos registrados por `build`, 0 adoptados, **7 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados, 0 ampliados, 7 con hueco |
| Clasificación de la huella | 7 TODO · 0 consulta · 1 generador · 0 diseño · 1 puerta |
| Huecos del diseño | 1 en `design-gaps.yaml` (`retry-not-found-shared-destination`) |
| Huecos del generador | 3 que no reportó el agente: G70, G71 y G72 |
| Agujeros de la puerta | 1 (`retry-not-found-shared-destination`: el careo y `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` no vieron la contradicción) |
| Convertidos en id | ninguno todavía (G72 lo convertirá) |
| Tokens | 34 k de salida / 2133 k de entrada+caché, 13 turnos |
| Sandbox | small, pico 2,1 GB |

Lote `stock-reservation-events-20261209-0713` (cuatro corridas a la vez, en diagonal por broker), antes con `--setup-only`.
Triage y proyecto en `D:/keel-eval/cloud-runs/stock-reservation-events-20261209-0713/spring-kafka/`. Clasificado por `corrida-classifier`.
Los reescritos son los TODO de build: entidad, handlers, `broker-bindings`/listeners y, salvo spring, la sección de despliegue
del README.

## Huecos del generador

- **G71 `spring-single-root-repository` (solo keel-spring):** `NoteStockCountCommandHandler` salió sin repositorio. `noteStockCount` no tiene señal de entidad, y `services.js` de keel-spring calcula el repositorio a mano, sin el caso «un solo agregado persistido» de `repositoryOf` (keel-core `gen/features.js`), que ya usan los otros tres. El agente añadió el campo y el constructor dentro del TODO, sin reportarlo.
- **G70 `race-conflict-as-resolved`:** la nota de keel-spring solo dice la primera frase de la carrera; los listeners tratan la transición inválida como resuelta. El defecto de fondo es el de los otros tres, ver su registro.
- **G72:** `DeadLetterConfig.java` sale con `RETRIES_NOT_FOUND = Set.of()` aunque el YAML declara `true`, sin aviso.

## `retry-not-found-shared-destination` (decidido por el usuario: descarte sin reintentar)

`messaging.keel.yaml` declara `retryNotFound: true` en StockReserved y StockRejected, mientras que `gaps.yaml` (clase 7),
`decisions.yaml` §3.5 y FL-RES-004 Then 3 dicen que el `RESERVATION_NOT_FOUND` va al descarte sin reintentar.
- **Diseño:** la sonda pasa a `retryNotFound: false`.
- **Puerta:** `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` no ve que un destino compartido con una suscripción `tryRecord` lo hace imposible.
- **Build:** descarta el `true` sin avisar (G72).

## designGaps

- `retry-not-found-shared-destination` — retryNotFound: true en YAML frente al descarte sin reintento de gaps.yaml, decisions.yaml y FL-RES-004; decidido: descarte sin reintentar
