# Segundo control (G85, G87, G88) sobre la sonda `stock-reservation` (spring-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | segundo control: mide G85 (el conflicto en el barrido), G87 (la guarda del plazo) y G88 (el reloj del inicio del plazo) |
| Diseño | `stock-reservation` v1.2.0 (keel-probes `a8b5d76`) |
| Stack | `postgresql · rabbitmq · keycloak`, de `probes/stock-reservation/matrix.yaml` |
| Generador | `keel-spring@0.4.0` en `35999105` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Diseño listo al generar | sí (13/13) |
| Matriz final | **23/23 OK** |
| Huella del agente | 302 archivos registrados por `build`, 0 adoptados, **9 reescritos**, 0 borrados |
| Puerta de la huella | sin `generator-gaps.yaml`; `audit`: 0 sellados, 0 reformados |
| Clasificación de la huella | 9 TODO · 0 consulta · 1 generador · 1 diseño · 0 puerta |
| Tokens | 51 k de salida / 3676 k de entrada+caché, 16 turnos |

Lote `stock-reservation-20261209-1714`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G85, G87 y G88 en el dominio confirmados. `@CreatedDate` de `ReservationJpa.java:53` pisaba al persistir el `createdAt` que la factory estampa con el reloj (G90). `design-gaps.yaml`: las cotas de entrada sin escenario propio (candidato ya anotado) y el Then de FL-OBX-001 que lee el canal caído, que sale de la guía de autoría (corregida).
