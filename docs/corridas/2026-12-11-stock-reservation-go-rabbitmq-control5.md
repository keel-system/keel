# Sonda `stock-reservation`: control de G131 y G132 (go-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control de G131 (createdAt declarado) |
| Generador | `keel-go@0.3.0` en `b8c6e1ae` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 23/23 OK |
| Huella del agente | 11 reescritos de 273; `audit` sin nada sin declarar |
| Clasificación de la huella | 11 TODO · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 51 k / 2632 k, 19 turnos |
| Sandbox | small, 8,8 min de reloj |

Lote `stock-reservation-20261211-0652`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G131 confirmado**: `writeReservation` estampa el `createdAt` vacío con `now` y el UPDATE no toca `created_at`; la factory del agente pasa el del reloj y se conserva. FL-EXP-001/B en OK.
- G130 no se ejercita aquí (`Reservation` no declara `updatedAt`); ya se confirmó en el control de policy-drafts.
- Misma contradicción de redacción del id que en keel-nest, resuelta por el agente con `NewReservationWithID`.
