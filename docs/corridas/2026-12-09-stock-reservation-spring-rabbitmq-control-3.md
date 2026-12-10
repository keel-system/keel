# Tercer control (G89, G90) sobre la sonda `stock-reservation` (spring-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | tercer control: mide G89 (el reloj de la operación que hace nacer la entidad) y G90 (`@CreatedDate` de keel-spring) |
| Generador | `keel-spring@0.4.0` en `a9179f87` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 1 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 56 k / 3682 k, 14 turnos |

Lote `stock-reservation-20261209-1820`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G89 (el `Clock` viene de build en `createReservation`) y G90 (`createdAt` sin `@CreatedDate`) confirmados; `check-footprint`: 231 sellados, 0 cambiados. `design-gaps.yaml`: el Then 3 de FL-OBX-001 lee el canal caído; la guía ya está corregida (`8cd14656`) pero la sonda conserva el texto viejo. Residuo cosmético: `@EntityListeners(AuditingEntityListener)` y `@EnableJpaAuditing` sin ningún campo auditado.
