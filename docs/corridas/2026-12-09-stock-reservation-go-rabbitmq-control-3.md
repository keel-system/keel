# Tercer control (G89, G90) sobre la sonda `stock-reservation` (go-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | tercer control: mide G89 (el reloj de la operación que hace nacer la entidad) y G90 (`@CreatedDate` de keel-spring) |
| Generador | `keel-go@0.3.0` en `a9179f87` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Clasificación de la huella | 11 TODO · 0 consulta · 1 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 41 k / 1956 k, 15 turnos |

Lote `stock-reservation-20261209-1820`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G89 confirmado (nota y fila `clock` del gate) y el barrido conserva el orden de la nota. G92: `infra/check-deadlines.sh` se emite y ningún agente de nest, dotnet ni go lo ejecuta (solo el de keel-spring lo nombra); el agente recorrió los demás gates y nunca este.
