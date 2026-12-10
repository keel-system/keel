# Control final de `mailer-guard-mongo` (dotnet-rabbitmq): G107-G110, decisiones de diseño, mongod embebido, NU1903 y esperas

| Etiqueta | Valor |
|---|---|
| Papel | control de G107-G110, de las tres decisiones de diseño (2026-12-10), del mongod embebido de spring, de NU1903 y del arreglo de las esperas |
| Generador | `keel-dotnet@0.3.0` en `53b736d5` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 347 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 15 TODO · 2 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 81 k / 4993 k, 14 turnos, 4.3 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-0843`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- Sin NU1903 ni ningún otro aviso: `Microsoft.Bcl.Cryptography` se resuelve a 10.0.16, con `TreatWarningsAsErrors` y `NuGetAuditMode=all`.
- Usa `FireSchedule` (el helper de build que llama a `FireTimer`), con esperas fijas de 3-6 s detrás.
- La aplicación dada de baja por la vía de evento lanza un error no declarado y acaba en la cola de descarte (inalcanzable hoy; repetido).
- Lo medido de la tanda anterior: G108 (spring aún comprueba también las credenciales; nest, dotnet y go, solo la clave), G109 y G110 se sostienen. Las tres decisiones de diseño (envío parcial por el destinatario principal, fallo antes del relay en `sending`, nombre de variable y asunto acotados) las aplican los cuatro igual. Ningún agente busca los escenarios recortados.
- Duración, el arreglo de las esperas (`3b3fdc79`): de pared, spring 43 → 24 min, nest 61 → 43, dotnet 47 → 12 y go 44 → 23. La suite por pasada pasa de 1016 a 439 s (spring), de 934 a 740 (nest), de 624 a 184 (dotnet) y de 2150 a 368 (go). spring, dotnet y go adelantan el barrido con `fireTimer`; nest no, aunque leyó la convención.
- Lo que queda de las esperas: `assertNoMailTo` duerme fijo 75 s (el cron más 15, en nest y go), FL-CLU-001 dice «durante 3 minutos» y nest lo cumple al pie de la letra, y dotnet duerme 3-6 s tras `FireSchedule`. Los agentes de pruebas de los cuatro no nombran `fireTimer`: solo lo dice la convención.
