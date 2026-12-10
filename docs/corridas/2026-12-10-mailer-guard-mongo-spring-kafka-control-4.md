# Control final de `mailer-guard-mongo` (spring-kafka): G107-G110, decisiones de diseño, mongod embebido, NU1903 y esperas

| Etiqueta | Valor |
|---|---|
| Papel | control de G107-G110, de las tres decisiones de diseño (2026-12-10), del mongod embebido de spring, de NU1903 y del arreglo de las esperas |
| Generador | `keel-spring@0.4.0` en `53b736d5` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 16 reescritos de 333 (0 sellados, 0 reformados, 3 ampliados, 13 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 13 TODO + 2 adaptadores de broker · 5 consulta (3 ampliados, 2 designGaps falsos) · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 102 k / 6057 k, 10 turnos, 24.8 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0843`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- `contextLoads` en verde (el mongod 7.0.34 precargado) y el agente de calidad cierra en OK: el KO falso de la tanda anterior no vuelve.
- Dos designGaps falsos: el `code` de los 400 ya lo fija `framework-errors.md` (`VALIDATION_ERROR`), y publicar fuera de borrador lo fija FL-TPL-010 (`INVALID_STATE_TRANSITION`, que build lanza desde `transitionTo`). Candidato: que la nota de una precondición que coincide con el `from` de una transición diga que la cubre `transitionTo`.
- FL-CLU-001 (118 s) y FL-OBX-002 (140 s): ventanas largas elegidas por el agente (`holdsSweeping(75 s)`, `holdsFor(45 s)`) y el `sleep(17 s)` de `abandonOutboxEvent`, que es del arnés de Kafka.
- Lo medido de la tanda anterior: G108 (spring aún comprueba también las credenciales; nest, dotnet y go, solo la clave), G109 y G110 se sostienen. Las tres decisiones de diseño (envío parcial por el destinatario principal, fallo antes del relay en `sending`, nombre de variable y asunto acotados) las aplican los cuatro igual. Ningún agente busca los escenarios recortados.
- Duración, el arreglo de las esperas (`3b3fdc79`): de pared, spring 43 → 24 min, nest 61 → 43, dotnet 47 → 12 y go 44 → 23. La suite por pasada pasa de 1016 a 439 s (spring), de 934 a 740 (nest), de 624 a 184 (dotnet) y de 2150 a 368 (go). spring, dotnet y go adelantan el barrido con `fireTimer`; nest no, aunque leyó la convención.
- Lo que queda de las esperas: `assertNoMailTo` duerme fijo 75 s (el cron más 15, en nest y go), FL-CLU-001 dice «durante 3 minutos» y nest lo cumple al pie de la letra, y dotnet duerme 3-6 s tras `FireSchedule`. Los agentes de pruebas de los cuatro no nombran `fireTimer`: solo lo dice la convención.
