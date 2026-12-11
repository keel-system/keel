# Sonda `stock-reservation`: control de G131 y G132 (nest-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control tras G127-G132 (en keel-nest, solo la nota de la factory) |
| Generador | `keel-nest@0.3.0` en `b8c6e1ae` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 23/23 OK |
| Huella del agente | 11 reescritos de 283; `audit` sin nada sin declarar |
| Clasificación de la huella | 9 TODO · 2 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 45 k / 2719 k, 19 turnos |
| Sandbox | small, 13,6 min de reloj |

Lote `stock-reservation-20261211-0652`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Sin hueco del generador. G129 confirmado: ningún método de edición toca `createdAt`, y el adaptador lo conserva (`??= now`).
- **Redacción de G129 corregida**: el TODO de la factory decía que el id no lo decide el agente, y la nota de idempotencia `client-key` pide decidirlo antes de guardar. El agente lo concilió con un `id?` en `create`. La nota dice ahora «el id, salvo que la nota del handler pida decidirlo antes».
- 17 fallos de la primera pasada con `culprit: test` por `jsonExact()` sobre enteros; la documentación ya lo limita a decimales y `long`.
