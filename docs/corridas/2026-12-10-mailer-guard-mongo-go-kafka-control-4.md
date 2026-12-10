# Control final de `mailer-guard-mongo` (go-kafka): G107-G110, decisiones de diseño, mongod embebido, NU1903 y esperas

| Etiqueta | Valor |
|---|---|
| Papel | control de G107-G110, de las tres decisiones de diseño (2026-12-10), del mongod embebido de spring, de NU1903 y del arreglo de las esperas |
| Generador | `keel-go@0.3.0` en `53b736d5` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 309 (16 con hueco, 1 ampliado); `audit` sin nada sin declarar |
| Clasificación de la huella | 10 TODO · 8 consulta · 1 generador (G111, en una nota) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 81 k / 4416 k, 19 turnos, 8.5 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0843`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- **G111 (nuevo, solo keel-go):** la nota de correo de `sendAcceptedNotification` manda «asunto y cuerpos con h.templateRenderer.Render, una vez por parte», y el diseño congela el asunto ya interpolado al aceptar (`renderedSubject`). El agente la siguió, FL-NTF-001 cayó (`culprit: code`: el asunto salía sin truncar) y lo rodeó usando `RenderedSubject()`, sin declararlo. La skill `keel-go-mail` repite el ejemplo. Las notas de los otros tres no dicen nada del asunto.
- Usa `s.FireTimer("schedule:…")` en todos los escenarios de barrido.
- La aplicación dada de baja por la vía de evento acaba en la cola de descarte (inalcanzable hoy; repetido).
- Lo medido de la tanda anterior: G108 (spring aún comprueba también las credenciales; nest, dotnet y go, solo la clave), G109 y G110 se sostienen. Las tres decisiones de diseño (envío parcial por el destinatario principal, fallo antes del relay en `sending`, nombre de variable y asunto acotados) las aplican los cuatro igual. Ningún agente busca los escenarios recortados.
- Duración, el arreglo de las esperas (`3b3fdc79`): de pared, spring 43 → 24 min, nest 61 → 43, dotnet 47 → 12 y go 44 → 23. La suite por pasada pasa de 1016 a 439 s (spring), de 934 a 740 (nest), de 624 a 184 (dotnet) y de 2150 a 368 (go). spring, dotnet y go adelantan el barrido con `fireTimer`; nest no, aunque leyó la convención.
- Lo que queda de las esperas: `assertNoMailTo` duerme fijo 75 s (el cron más 15, en nest y go), FL-CLU-001 dice «durante 3 minutos» y nest lo cumple al pie de la letra, y dotnet duerme 3-6 s tras `FireSchedule`. Los agentes de pruebas de los cuatro no nombran `fireTimer`: solo lo dice la convención.
