# Segundo control (G85, G87, G88) sobre la sonda `stock-reservation` (nest-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | segundo control: mide G85 (el conflicto en el barrido), G87 (la guarda del plazo) y G88 (el reloj del inicio del plazo) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`) |
| Stack | `postgresql · kafka · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-nest@0.3.0` en `35999105` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 283 archivos registrados por `build`, 0 adoptados, **11 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados |
| Clasificación de la huella | 11 TODO · 0 consulta · 1 generador · 0 diseño · 0 puerta |
| Tokens | 43 k de salida / 2304 k de entrada+caché, 14 turnos |

Lote `stock-reservation-20261209-1714`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G85 (captura `ConflictException` con `CONCURRENT_MODIFICATION`), G87 y G88 confirmados. El agente tuvo que añadir `Clock` al `inject` de `createReservation` para pasarle `now` a la factory (G89).
