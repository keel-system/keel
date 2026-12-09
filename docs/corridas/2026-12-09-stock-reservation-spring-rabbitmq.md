# Sonda `stock-reservation` (spring-rabbitmq), primera tanda

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: reconciliación de una llamada saliente con su reclamo, cliente HTTP saliente con su resiliencia, compensación por evento y outbox |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `deb971f`; relacional, con mensajería y clientes HTTP) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `25a7a093` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13; `check` sin avisos en nest, dotnet y go, y cuatro informativos de la frontera de keel-spring) |
| Matriz final | **23/23 OK** |
| Huella del agente | 302 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | `audit`: 0 sellados, 0 reformados, 0 ampliados, 9 con hueco |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | G82 y G83 en las notas (comunes); ninguno en el código |
| Agujeros de la puerta | 0 |
| Convertidos en id | G82, G83 |
| Tokens | 54 k de salida / 3648 k de entrada+caché, 12 turnos |

Lote `stock-reservation-20261209-1503`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-20261209-1503/spring-rabbitmq/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

Estampa `reserveStockAwaitingSince` en `requestStock` leyendo la descripción del campo, sin que ninguna nota lo pida (G82). El barrido solo captura `InvalidStateTransitionException`: un conflicto de versión cortaría el lote (G83).

Los cuatro usan el reclamo generado del barrido y los helpers del arnés (`ageForReconciliation`, `stubSequence`, `stubFailure`, `startReplica`), sin SQL a mano.

## designGaps

Ninguno. El diseño se contradice en prosa (la descripción de `reserveStockSilenceMinutes` y un comentario de `dependencies` dicen que el barrido «vuelve a pedir el bloqueo», y las reglas y `decisions.yaml` § 3.11 dicen que se rinde y cancela); `decisions.yaml` (`CHK-DEPS-CLOCK-NOT-OBSERVABLE`) da por hecha una vigilancia del estampado que build no emite. Las dos van a la sonda, no al generador.
