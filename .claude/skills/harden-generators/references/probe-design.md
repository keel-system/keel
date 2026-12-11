# Crear una sonda

Una sonda es un diseño CORTO (una o dos raíces, de 2 a 6 operaciones, de 6 a 12 escenarios) centrado en los mecanismos que se quieren medir, que pasa 13/13 de `keel validate --ready` y `keel-<tech> check` sin avisos en los cuatro generadores. Vive en el workspace `keel-probes` (repo git propio, junto a keel-system), no en keel-registry: no es un diseño para publicar.

## De dónde sale (de más barato a más caro)

1. **Una fixture lista de keel-system** (`fixtures/designs/<n>/` con sus laterales y `fixtures/design-docs/<n>/DESIGN.md`). Copiarla a `specs/<n>/` y `docs/<n>/` ya da 13/13: así nacieron `job-dispatch-cycles` y `stock-reservation-events`. Para ver cuáles están listas: `keel validate --ready` sobre cada una desde `fixtures/` (fuera de un workspace solo falla `design-doc`).
2. **Un sujeto compartido** de `packages/keel-core/test/helpers/*-designs.js` (índice en `subjects.js`): ya es un diseño pequeño centrado en una forma, pero sin laterales. Se escribe en `specs/<n>/` (los generadores de los sujetos devuelven las capas) y se completa con `/keel-design` en una sesión abierta en `keel-probes`: escenarios, decisiones, revisión, análisis de huecos, careo, hasta 13/13, y `/keel-handoff` para el `DESIGN.md`.
3. **Desde cero**, con `/keel-design` sobre un brief de una línea que nombre los mecanismos. Es lo más caro en tokens: solo si los dos primeros no dan la forma.

Una sonda es SINTÉTICA: cuando el método pide una decisión de negocio, la toma quien la diseña y la deja escrita en `decisions.yaml` (aceptada, con su motivo). Lo que no se hace es dejarla abierta: con `--ready` en rojo la corrida mezcla los huecos del diseño con los del generador.

**El alcance va escrito.** La cabecera de `validation-scenarios.md` lleva un párrafo `> **Alcance.**` que dice que la sonda solo cubre los rechazos de entrada que nombran sus escenarios: el resto de los 400 de validación los mide la prueba emitida de la API. Sin él, un agente reporta como designGap que falta un escenario por restricción (ruido de la tanda de purchase-orders, 2026-12-10). Cambiar esa cabecera no toca el careo ni `--ready`.

## Los laterales de la sonda (`probes/<n>/`, fuera del DSL)

- `probe.yaml`: `probe`, `source` (de dónde salió), `mechanisms` (ids de `keel-core/src/lib/gen/mechanisms.js`; `probe-coverage.js` avisa de uno que no exista), `scenarios`, `operations`, `target-minutes`.
- `matrix.yaml`: `runs: [{ tech, variant, stack }]`, en diagonal. Para persistencia, motores distintos (postgresql/mysql); para mensajería, brokers distintos (rabbitmq/kafka/snssqs); MongoDB es otra sonda (gemelo `-mongo`).
- `stacks/<variante>.json`: un `keel-stack.json` completo (`database`, `broker`, `auth`, `cache`, `storage`, `paymentGateway`, `telemetry`; `null` lo que no use). Lo que el diseño no tiene (un broker sin capa `messaging`) va a `null`.

## Antes de lanzar

```bash
keel validate --ready specs/<n>                      # 13/13
for t in spring nest dotnet go; do keel-$t check specs/<n>; done   # «Factible, sin avisos» en los cuatro
node <keel-system>/scripts/cloud-runs/cloud-runs.js launch --design . --service <n> --matrix probes/<n>/matrix.yaml --setup-only --ttl 1h
node <keel-system>/scripts/cloud-runs/cloud-runs.js remove <lote>
```

El `--setup-only` hace el build de cada variante en su sandbox sin lanzar al agente: si una matriz nueva falla, falla sin gastar cuota.
