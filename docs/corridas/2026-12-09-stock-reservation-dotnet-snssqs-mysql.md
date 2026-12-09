# Sonda `stock-reservation` (dotnet-snssqs-mysql), primera tanda

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda: reconciliación de una llamada saliente con su reclamo, cliente HTTP saliente con su resiliencia, compensación por evento y outbox |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `deb971f`; relacional, con mensajería y clientes HTTP) |
| Stack | `mysql · snssqs · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-dotnet@0.3.0` en `25a7a093` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13; `check` sin avisos en nest, dotnet y go, y cuatro informativos de la frontera de keel-spring) |
| Matriz final | **23/23 OK** |
| Huella del agente | 312 archivos registrados por `build`, 0 adoptados, **12 reescritos**, 0 borrados |
| Puerta de la huella | `audit`: 1 sellado declarado en `generator-gaps.yaml`, 0 reformados, 1 ampliado (README), 10 con hueco |
| Clasificación de la huella | 10 TODO · 1 consulta · 1 generador · 0 diseño · 0 puerta |
| Huecos del diseño | 0 (sin `design-gaps.yaml`) |
| Huecos del generador | G82 y G83 en las notas (comunes); G84 en el código |
| Agujeros de la puerta | 0 |
| Convertidos en id | G82, G83, G84 |
| Tokens | 72 k de salida / 4544 k de entrada+caché, 23 turnos |

Lote `stock-reservation-20261209-1503`. Triage y proyecto en
`D:/keel-eval/cloud-runs/stock-reservation-20261209-1503/dotnet-snssqs-mysql/`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

`generator-gaps.yaml`: el sondeo de SQS (`SnsSqsConnection.cs`, de `keel-dotnet/src/scaffold/snssqs.js:471`) solo reintentaba cuatro tipos de excepción; una `IOException` cruda tras el corte de LocalStack mató al consumidor de StockCountAdjusted sin log, y FL-CNT-001/-B cayeron en la primera puntuación (G84). El agente lo arregló con `when (!stopping.IsCancellationRequested)`, como ya hace su Kafka. Estampa la marca leyendo la prosa (G82).

Los cuatro usan el reclamo generado del barrido y los helpers del arnés (`ageForReconciliation`, `stubSequence`, `stubFailure`, `startReplica`), sin SQL a mano.

## designGaps

Ninguno. El diseño se contradice en prosa (la descripción de `reserveStockSilenceMinutes` y un comentario de `dependencies` dicen que el barrido «vuelve a pedir el bloqueo», y las reglas y `decisions.yaml` § 3.11 dicen que se rinde y cancela); `decisions.yaml` (`CHK-DEPS-CLOCK-NOT-OBSERVABLE`) da por hecha una vigilancia del estampado que build no emite. Las dos van a la sonda, no al generador.
