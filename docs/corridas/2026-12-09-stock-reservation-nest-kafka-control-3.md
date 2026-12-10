# Tercer control (G89, G90) sobre la sonda `stock-reservation` (nest-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | tercer control: mide G89 (el reloj de la operación que hace nacer la entidad) y G90 (`@CreatedDate` de keel-spring) |
| Generador | `keel-nest@0.3.0` en `a9179f87` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 11 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 46 k / 2878 k, 18 turnos |

Lote `stock-reservation-20261209-1820`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G89 confirmado: el `Clock` viene de build y el agente solo lo usa. Control limpio.
