# Sonda `job-dispatch-telemetry` (dotnet-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda de telemetría: el diseño de job-dispatch-cycles con `telemetry: otel` (runtime-panel, telemetry-store-spans, timer-telemetry) |
| Generador | `keel-dotnet@0.4.0` en `f871be9d` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 12/12 OK, con commit |
| Huella del agente | 6 reescritos de 234; `audit` sin nada sin declarar |
| Clasificación de la huella | 5 TODO · 1 ampliado · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 18 k / 972 k, 13 turnos |
| Sandbox | small (2 CPU, 4 GB) |

Lote `job-dispatch-cycles-20261210-2015` (sonda en keel-probes `fe5379d`). Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- El agente no tocó nada de telemetría: ni el panel y las alertas, ni los spans del almacén, ni el cronómetro y su telemetría. `check-footprint.sh`: 220 archivos sellados, 0 cambiados.
- Gates en verde según el agente de calidad: `check-telemetry.sh` (`cardinality OK`), `check-logging.sh` (`logging OK`), `check-idempotency.sh` (`sweepClaim OK`) y la huella.
- El handler del barrido usa los dos reclamos de build (la cola y el rescate) tal como vienen, sin reimplementar nada ni rodear nada dentro de un TODO.
- Mejora candidata, no hueco: `TimerPoller` lee el `TimeProvider` inyectado, pero el adaptador del reclamo y el dominio usan `DateTimeOffset.UtcNow`. El diseño no declara plazos, así que nada lo exige; build lo hace así y el agente lo sigue.

## Lo que esta corrida no mide

Los escenarios no afirman nada de la telemetría y los gates son estáticos. Que la fila de runtime, la alerta del pool y los spans funcionen en marcha lo mide el `telemetry-check` del generador, no la corrida. Lo que la corrida dice es que con la telemetría encendida el agente genera sin tocarla y sin romper los gates.
