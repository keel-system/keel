# Cuarto control (G91, G92) sobre la sonda `stock-reservation` (go-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | cuarto control: mide G91 (los sondeos huérfanos de SQS al parar la réplica) y G92 (el gate de plazos que nadie ejecutaba) |
| Generador | `keel-go@0.3.0` en `def821a3` |
| Modelo del agente | `claude-sonnet-5-5`, sin `--model` (verificado en el proceso del sandbox y en `modelUsage`) |
| Matriz final | **23/23 OK** |
| Puerta de la huella | sin `generator-gaps.yaml` ni `design-gaps.yaml`; `audit.red` vacío |
| Clasificación de la huella | 10 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Huecos del generador | 0 |
| Tokens (salida / entrada+caché) | 50 k / 2414 k, 20 turnos |

Lote `stock-reservation-20261209-2018`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

G92: el agente de calidad de go ejecuta `check-deadlines.sh` (en el control anterior no lo hacía). G91 no aplica. Control limpio.
