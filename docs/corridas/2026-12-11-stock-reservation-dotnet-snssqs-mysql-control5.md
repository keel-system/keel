# Sonda `stock-reservation`: control de G131 y G132 (dotnet-snssqs-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | control tras G127-G132 (en keel-dotnet, solo la nota de la factory) |
| Generador | `keel-dotnet@0.3.0` en `b8c6e1ae` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | sin terminar: detenida a mano a los ~66 min; 7 de 9 pasadas KO por 3 omitidos de CompensationFlow, la última 30/30 |
| Huella del agente | 10 reescritos de 312; `audit` sin nada sin declarar |
| Clasificación de la huella | 10 TODO · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 4 k (sin `result`) / 3104 k, 73 turnos |
| Sandbox | small, detenida a mano |

Lote `stock-reservation-20261211-0652`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Ningún hueco del generador en los reescritos.
- **Candidato a hueco del arnés neutral (sin medir)**: CompensationFlow, el primer flujo, falla en su Given porque `StockReserved` no se aplica en 30 s. La secuencia la fija el arnés: servidor arrancado y en long poll, `reset-db.sh` purga las colas SQS y la entrega llega enseguida. En las pasadas KO el mensaje se procesa ~30 s tarde, justo el `VisibilityTimeout` por defecto (`init-messaging.sh` no lo fija): algún `ReceiveMessage` abierto a través del `purge-queue` se lo lleva sin entregarlo. Aislado sale en verde 2 de 2. Hipótesis de LocalStack, no reproducida; la sonda de topología solo mira el canal saliente.
- Detenida por decisión del usuario tras más de una hora repuntuando; las cinco corridas anteriores de esta matriz cerraron 23/23.
