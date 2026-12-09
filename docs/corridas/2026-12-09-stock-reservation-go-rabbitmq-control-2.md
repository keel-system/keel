# Segundo control (G85, G87, G88) sobre la sonda `stock-reservation` (go-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | segundo control: mide G85 (el conflicto en el barrido), G87 (la guarda del plazo) y G88 (el reloj del inicio del plazo) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-go@0.3.0` en `35999105` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 273 archivos registrados por `build`, 0 adoptados, **11 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados |
| Clasificación de la huella | 11 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens | 67 k de salida / 4078 k de entrada+caché, 26 turnos |

Lote `stock-reservation-20261209-1714`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G85, G87 y G88 confirmados (go ya recibe el reloj en todos los handlers). Tardó más por dos ciclos de fix: un `skipNotFound` propio que tragaba el «no existe» (FL-RES-004) y la carrera de FL-REC-002, donde la prueba lee las llamadas al proveedor sin esperar; el agente lo resolvió invirtiendo el orden del barrido (cancelar antes de guardar), contra la nota, y ninguna puerta lo vio. `design-gaps.yaml` (el 400 de un id que no es uuid) es un falso hueco: build ya lo prueba.
