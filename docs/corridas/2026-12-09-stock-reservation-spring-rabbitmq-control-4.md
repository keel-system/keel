# Cuarto control (G91, G92) sobre la sonda `stock-reservation` (spring-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | cuarto control: mide G91 (los sondeos huérfanos de SQS al parar la réplica) y G92 (el gate de plazos que nadie ejecutaba) |
| Generador | `keel-spring@0.4.0` en `def821a3` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Puerta de la huella | sin `generator-gaps.yaml` ni `design-gaps.yaml`; `audit.red` vacío |
| Clasificación de la huella | 9 TODO · 0 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del generador | 0 |
| Tokens (salida / entrada+caché) | 64 k / 4178 k, 12 turnos |

Lote `stock-reservation-20261209-2018`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G92: el agente de calidad ejecuta `check-deadlines.sh` (`deadlines OK`). G91 no aplica (RabbitMQ). Control limpio.
