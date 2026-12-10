# Control de G111 y de las esperas sobre `mailer-guard-mongo` (go-kafka)

| Etiqueta | Valor |
|---|---|
| Papel | control de G111, de `assertNoMailTo` con adelanto de barridos, de los agentes de pruebas con `fireTimer` y de FL-CLU-001 reescrito |
| Generador | `keel-go@0.3.0` en `95f245d0` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 15/15 OK |
| Huella del agente | 17 reescritos de 309 (16 con hueco, 1 ampliado); `audit` sin nada sin declarar |
| Clasificación de la huella | 15 TODO · 1 consulta · 0 generador · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 75 k / 4107 k, 14 turnos, 4.7 min |
| Sandbox | small (2 CPU, 4 GB) |

Lote `mailer-guard-mongo-20261210-1013`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- G111 confirmado: `Subject: notification.RenderedSubject()` desde la primera escritura.
- No usa `AssertNoMailTo`: lo reimplementa con `settle` (dos ticks, 8 s), porque cinco de sus siete usos piden «exactamente N correos» y el arnés no tiene ese ayudante.
- Duda de paridad: la cota `maxLength` de un texto la mide keel-go en runas (`utf8.RuneCountInString`) y keel-spring en unidades UTF-16. Aquí no muerde.
- Lo medido: G111 a la primera (go usa el asunto congelado, sin un rojo en el camino). G108-G110 y las tres decisiones de diseño se sostienen en los cuatro. `assertNoMailTo` adelanta los barridos y cuesta unos 15 s. Los cuatro agentes adelantan el barrido con `fireTimer` (nest incluido).
- Duración (agente, de pared): spring 18 min, nest 22, dotnet 16, go 14 (en el primer control, 43, 61, 47 y 44). FL-CLU-001 pasa de 224 s a 32 s en nest. Lo que queda: el ciclo de parar y levantar el broker (LocalStack, unos 55 s en FL-OBX-001/002), la espera fija de 17 s de `abandonOutboxEvent` con Kafka, el `reset-db.sh` por flujo (unos 3 s en go), `awaitMailTo`, que no adelanta los barridos (FL-NTF-001-B, 47 s en dotnet), y sleeps fijos de los agentes.
- Nota sobre la medida: el JUnit de go lleva el caso padre de cada `Test*` además de sus subtests, y la suma de testcases lo cuenta dos veces. La suite real de go tarda 206 s, no 364.
