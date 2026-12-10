# Control de G111 y de las esperas sobre `mailer-guard-mongo` (dotnet-rabbitmq)

| Etiqueta | Valor |
|---|---|
| Papel | control de G111, de `assertNoMailTo` con adelanto de barridos, de los agentes de pruebas con `fireTimer` y de FL-CLU-001 reescrito |
| Generador | `keel-dotnet@0.3.0` en `95f245d0` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 347 (0 sellados, 0 reformados, 3 ampliados, 14 con hueco); `audit` sin nada sin declarar |
| Clasificación de la huella | 15 TODO · 2 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 77 k / 5771 k, 21 turnos, 8.2 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-1013`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- `dotnet build` con 0 avisos. Comprueba también las credenciales antes de guardar.
- FL-NTF-001-B tarda 47 s: tras un segundo envío espera con `AwaitMailTo`, que no adelanta el barrido, y el correo llega con el cron. Candidato: que `awaitMailTo` adelante los barridos como `assertNoMailTo`.
- `MaxVersionBy` («la versión siguiente por aplicación, clave e idioma») la escriben a mano dotnet, nest y go: candidata a algo que el DSL estructure si se repite.
- Lo medido: G111 a la primera (go usa el asunto congelado, sin un rojo en el camino). G108-G110 y las tres decisiones de diseño se sostienen en los cuatro. `assertNoMailTo` adelanta los barridos y cuesta unos 15 s. Los cuatro agentes adelantan el barrido con `fireTimer` (nest incluido).
- Duración (agente, de pared): spring 18 min, nest 22, dotnet 16, go 14 (en el primer control, 43, 61, 47 y 44). FL-CLU-001 pasa de 224 s a 32 s en nest. Lo que queda: el ciclo de parar y levantar el broker (LocalStack, unos 55 s en FL-OBX-001/002), la espera fija de 17 s de `abandonOutboxEvent` con Kafka, el `reset-db.sh` por flujo (unos 3 s en go), `awaitMailTo`, que no adelanta los barridos (FL-NTF-001-B, 47 s en dotnet), y sleeps fijos de los agentes.
- Nota sobre la medida: el JUnit de go lleva el caso padre de cada `Test*` además de sus subtests, y la suma de testcases lo cuenta dos veces. La suite real de go tarda 206 s, no 364.
