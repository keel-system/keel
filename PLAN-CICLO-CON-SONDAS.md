# Plan: el ciclo con sondas (robustecer los generadores con diseños sonda, corridas en paralelo y redes en sandboxes)

## Contexto

Hoy cada vuelta del ciclo de robustez (PLAN-ROBUSTEZ-GENERADORES.md) es lenta por tres motivos:

- las corridas usan diseños grandes (notifications, room-bookings): de 1 a 2 h cada una;
- se lanzan de una en una en la máquina local;
- las redes en vivo (`db-check`, `broker-check`, `typecheck-all`…) corren en secuencia en podman y tardan de minutos a horas.

`scripts/cloud-runs/` ya lanza una corrida por generador en sandboxes de la nube, desde plantillas small. El usuario quiere cuatro cosas: una skill que conduzca el ciclo entero, diseños cortos centrados en una característica, el mismo diseño con varios stacks, y las pruebas y redes también en sandboxes y en paralelo.

### Evaluación del planteamiento

El planteamiento es bueno. Estos son los ajustes que lo hacen efectivo:

1. **Distinguir dos clases de paralelismo.**
   - Las redes y las pruebas no gastan tokens. Paralelizarlas es ganancia pura, solo con coste de cómputo. Es la mayor ganancia y la más segura, así que va primero.
   - Las corridas sí gastan la cuota de la suscripción. En paralelo terminan antes en reloj, pero no ahorran cuota.
   - Decidido con el usuario: **4 corridas a la vez por defecto**.
   - Mitigación del riesgo de quedarse sin cuota:
     - diseños sonda cortos (menos tokens por corrida);
     - medir los tokens de cada corrida desde `agent.jsonl` para saber cuánto cuesta una tanda;
     - `--max-parallel` para bajar el número si la cuota no aguanta.
2. **Los arreglos no se paralelizan.** Tocar keel-core y los cuatro generadores sigue siendo secuencial desde main (memoria `secuencial-desde-main`). Lo que se paraleliza es la verificación de cada arreglo, que pasa a hacerse en sandboxes.
3. **El juez no puede ser el informe del agente.** Los agentes rodean defectos y los presentan como decisión propia (G19, G34). La clasificación sale de `corrida-metrics.js audit`, `generator-gaps.yaml` y `design-gaps.yaml`, y la hace un agente de contexto limpio con la rúbrica de `docs/corridas/README.md`.
4. **Un diseño sonda es un activo que se reutiliza, no un desechable.**
   - Llevarlo a `--ready` cuesta tokens, así que se hace una vez y se corre muchas veces, con matrices de stack y tras cada arreglo.
   - El camino barato: **promover un sujeto compartido** de `keel-core/test/helpers/*-designs.js` (ya es un diseño pequeño centrado en una forma) añadiéndole escenarios, laterales y `DESIGN.md`.
5. **Una matriz de stacks no es una matriz de diseños.**
   - Mongo es otro diseño, porque cambia la capa `persistence`: va como gemelo `-mongo`.
   - El motor relacional, el broker, la identidad y la pasarela son stack, así que van en variantes de `keel-stack.json`.

## Arquitectura

```
skill harden-generators (sesión del host, en keel-system)
  1. elegir la característica → diseño sonda en keel-probes (lo crea o lo reutiliza)
  2. cloud-runs launch --matrix  → N sandboxes (diseño × tech × variante de stack), hasta 4 a la vez
  3. cloud-runs watch            → fetch + triage automático (score, footprint, audit, gaps, tokens)
  4. agente corrida-classifier (contexto limpio) → clasificación con la rúbrica
  5. registrar en docs/corridas y abrir los G-nuevos en el plan
  6. arreglar en secuencia (keel-core → generadores) → cloud-runs nets (redes en paralelo en sandboxes)
  7. relanzar la misma matriz como control → cerrar con commit
```

## Incrementos (uno por sesión, secuencial desde main)

### Inc. 1: las redes y las pruebas en sandboxes (sin tokens; la mayor ganancia)

- **Nuevo `scripts/cloud-runs/nets.js`**, que reutiliza las funciones de sandbox de `cloud-runs.js`. Antes hay que moverlas a `scripts/cloud-runs/lib/sandbox.js`: `createSandbox`, `copyToSandbox`, `exec`, `fetchResults`, `listTemplates` y `templateName`.
- **El catálogo de redes**, en `scripts/cloud-runs/lib/net-catalog.js`:
  - Por cada red: `{ id, package, script, args, toolchains, size, minutes }`.
  - `id` es el de `NETS` de `keel-core/scripts/lib/net-status.js` cuando existe, y `script` es el `npm run`.
  - Grupos: `typecheck` (las cuatro de `NETS`), `live:<tech>` (db, doc, harness, broker, security…) y `unit` (`npm test` partido por workspace).
- **Lo que viaja al sandbox es el ÁRBOL DE TRABAJO, no HEAD**, porque un arreglo en curso no está commiteado:
  - un tar de `git ls-files -co --exclude-standard`;
  - `commit` y `dirty` en `nets-batch.json`.
- **Plantilla `keel-toolchain-full-<size>-<versions>`**:
  - las cuatro toolchains;
  - las CACHÉS CALIENTES: npm ci del repo, Gradle, NuGet, el módulo de Go y las imágenes de Docker de la infra (`docker pull` del catálogo de `infra-catalog.js`).
  - En las corridas la plantilla ahorraba poco; en las redes ahorra horas: `typecheck-all` en frío tarda horas.
  - Requiere ampliar `provision-sandbox.sh --toolchain-only` con `full` y un paso `--warm-caches`.
- **Tamaño**: medium (8 GB) para las redes en vivo, porque Kafka y Keycloak se levantan a la vez; small para typecheck y unit. Se reajusta con lo que midan `peakMemoryMb` y `oomKills`, que `status` ya cuenta.
- **Resultados**:
  - por red, `exit`, log y minutos;
  - las filas de `docs/redes/estado.json` que escribió `recordGreen` en el sandbox se FUSIONAN en el host solo si su `commit` coincide con el del lote y el árbol no ha cambiado desde el envío.
  - Resumen: `OK / FALLA / sin terminar` por red.
- **Política de red**: añadir los registries de imágenes (docker.io, mcr.microsoft.com, quay, ghcr) y proxy.golang.org/sum.golang.org con `sbx --cloud policy allow` (lo documenta CORRIDAS-EN-LA-NUBE.md).
- **Cuidado**: el sandbox es Linux. Las redes en vivo ya corren en contenedores Linux, así que su veredicto vale. `npm test` en Linux NO sustituye al de Windows (CRLF, rutas, Git Bash), por eso el grupo `unit` es un adelanto y no la autoridad.
- **Comandos**:
  - `node scripts/cloud-runs/nets.js run --group typecheck,live:go [--sabotage-sweep]`
  - `nets.js status|fetch|stop|remove`

### Inc. 2: la matriz de stacks, los tokens y el triage automático en `cloud-runs.js`

- **`launch --matrix <matrix.yaml>`**:
  - El archivo lista entradas `{ tech, variant, stack: <ruta a keel-stack.json> }`, y una entrada sin stack usa el sembrado de siempre.
  - Nombre del sandbox: `keel-<svc>-<tech>-<variant>-<HHMM>` (amplía `sandboxName`).
  - `--max-parallel` (por defecto 4) encola el resto y `watch` lanza el siguiente cuando una termina.
- **Tokens por corrida**: `status` y `fetch` suman el `usage` de los eventos `result` de `agent.jsonl` (entrada, salida y caché) y los guardan en `batch.json`. Con eso se calibra el tamaño de las tandas frente a la cuota.
- **`fetch` hace el triage solo**: por cada proyecto traído escribe `<batch>/<tech>-<variant>/triage.json` y un `<batch>/TRIAGE.md` común con:
  - la matriz (`score-scenarios`, la última línea de `scoreTail`);
  - `corrida-metrics.js footprint` y `audit` (sellados y reformados sin declarar);
  - `generator-gaps.yaml` y `design-gaps.yaml`;
  - los tokens y los minutos.
- **Corte por cuota**: si un agente termina por límite de uso (lo marca `agent.err`/el `result` del jsonl), el estado pasa a `quota-exhausted`. `watch` deja de lanzar los encolados y avisa.

### Inc. 3: el workspace `keel-probes` y los primeros diseños sonda

- `D:/keel-eval/../keel-probes`, o junto a keel-registry, como repo git. Se confirma la ruta al empezar: `keel init`.
- **Convención de cada sonda** `specs/<probe>/`:
  - Una raíz, de 2 a 5 operaciones, la característica bajo prueba, de 6 a 12 escenarios y `--ready` en verde con las decisiones aceptadas por escrito en `decisions.yaml`. Una sonda es sintética: el agente decide y lo deja escrito.
  - Lateral propio fuera del DSL, `probe.yaml`: mecanismos que ejercita (ids de `gen/mechanisms.js`), gemelo `-mongo` si aplica, matriz de stacks por defecto (`matrix.yaml`) y duración objetivo (≤ 30 min).
- **Creación**: se promueve un sujeto de `keel-core/test/helpers/` (el índice está en `subjects.js`) con `/keel-design` en una sesión del workspace (escenarios, careo, `DESIGN.md` de `/keel-handoff`).
- **Primeras sondas**: las características con G recientes o sin corrida en los cuatro:
  - `child-page` (G60/G62);
  - `degrade-applied-on` (G56);
  - `manual-trigger` (G53);
  - `batch-keyed` (2.30).
  - La lista final la decide la skill con la tabla de cobertura (inc. 4).

### Inc. 4: la skill y el agente clasificador

- **`.claude/skills/harden-generators/SKILL.md`**: configuración del repo, NO payload de `assets/`.
  - Prosa en español; nombre, archivos y comandos en inglés.
  - Orquesta los pasos 1 a 7 del diagrama, con el criterio de parada (un G por arreglo, red en verde en sandbox y control relanzado).
  - Lleva las reglas del método que hoy viven en la memoria:
    - secuencial desde main;
    - no tocar una corrida en curso;
    - `score-scenarios.sh` no se relanza sobre una corrida terminada;
    - el sujeto va a los cuatro generadores;
    - cada arreglo con su sabotaje;
    - la red de ese generador sobre el corpus entero antes de cerrar.
  - `references/`:
    - `probe-design.md`: cómo promover un sujeto a sonda;
    - `triage.md`: cómo leer `TRIAGE.md`;
    - `fix-loop.md`: dónde se añade cada arreglo, que remite a la tabla de CLAUDE.md;
    - `coverage.md`: mecanismo × generador → última corrida, derivado de `docs/corridas/` y de los `probe.yaml`.
- **`.claude/agents/corrida-classifier.md`**:
  - Herramientas de solo lectura y la rúbrica de `docs/corridas/README.md` § Clasificar un reescrito.
  - Recibe el diseño, `triage.json` y los diffs de `audit`, SIN la conversación de diseño.
  - Devuelve cada reescrito y cada hueco en una clase; el humano arbitra los desacuerdos.
- **Salida de cada ciclo**:
  - `docs/corridas/<fecha>-<probe>-<tech>-<variant>.md`, con las etiquetas fijas más `Tokens` y `Sandbox`;
  - los G-nuevos en el plan abierto;
  - un commit por arreglo.

### Inc. 5: primer ciclo real y medida

- Una sonda × 4 generadores × 2 variantes de stack, como máximo 4 a la vez.
- Se mide:
  - minutos y tokens por corrida frente a notifications;
  - huecos del generador por corrida;
  - tiempo del arreglo a la red en verde, con `nets.js` frente al local.
- Se ajustan los tamaños y `--max-parallel` con lo medido.
- Se actualizan CORRIDAS-EN-LA-NUBE.md (nueva sección «Redes en sandboxes» y «Matriz de stacks») y la memoria `corridas-en-la-nube`.

## Archivos críticos

- `scripts/cloud-runs/cloud-runs.js`: matriz, tokens, triage, cola; se extrae `lib/sandbox.js`.
- `scripts/cloud-runs/provision-sandbox.sh`: toolchain `full` y `--warm-caches`.
- Nuevos:
  - `scripts/cloud-runs/nets.js`
  - `scripts/cloud-runs/lib/{sandbox,net-catalog,triage}.js`
- Se reutilizan:
  - `packages/keel-core/scripts/lib/net-status.js` (`NETS`, `recordGreen`, `readStatus`);
  - `packages/keel-spring/src/lib/corrida-metrics.js` (`footprint`, `audit`);
  - `keel-core/test/helpers/subjects.js`;
  - `keel-core/src/lib/gen/mechanisms.js`;
  - `infra-catalog.js` (las imágenes que se calientan).
- Nuevos de configuración:
  - `.claude/skills/harden-generators/` (SKILL.md + references/)
  - `.claude/agents/corrida-classifier.md`
- Docs: `CORRIDAS-EN-LA-NUBE.md`, `PLAN-ROBUSTEZ-GENERADORES.md` (sección «Ciclo con sondas»).

## Verificación

- **Inc. 1**:
  - `nets.js run --group typecheck` en 4 sandboxes; comparar el veredicto y los minutos con `npm run typecheck-all` local.
  - Un sabotaje conocido (`--sabotage=child-page-order` en `db-check` de keel-go) cae en rojo en el sandbox igual que en local.
  - `estado.json` fusionado solo cuando coinciden el commit y el árbol.
- **Inc. 2**:
  - `launch --matrix` con 2 variantes × 2 techs y `--setup-only`: nombres, cola y `batch.json`.
  - Una corrida real corta: `TRIAGE.md` con la matriz, `audit` y tokens.
  - Pruebas de `parseArgs`/`sandboxName`/el lector de la matriz y el de `usage` con `node --test` sobre las funciones exportadas.
- **Inc. 3**: cada sonda pasa `keel validate --ready` y `keel-<tech> check` sin avisos en los cuatro.
- **Inc. 4**: la skill se ejecuta en seco sobre una tanda ya traída (el lote de notifications en `D:/keel-eval/cloud-runs`) y el clasificador reproduce la clasificación registrada en `docs/corridas/2026-12-08-notifications-dotnet-control.md`.
- **Inc. 5**: el ciclo completo, con el resultado registrado en `docs/corridas/`.

Abierto el 2026-12-08. Un incremento por sesión, secuencial desde main; cada uno se cierra con «Para retomar» en § Estado y su commit.

## Estado

### Inc. 1 — las redes y las pruebas en sandboxes (HECHO, 2026-12-08)

**Hecho (2026-12-08):**
- `scripts/cloud-runs/nets.js` + `lib/net-catalog.js` + `lib/sandbox.js` + `run-net.sh`. La parte común sale de `cloud-runs.js`, que ahora la importa.
- Plantilla `keel-toolchain-full-medium-…` y `provision-sandbox.sh full --toolchain-only --warm-caches`.
- Pruebas puras en `scripts/cloud-runs/test/`.
- Guía en `CORRIDAS-EN-LA-NUBE.md` § 11.
- Medido con las cuatro redes de tipos en paralelo: spring OK 3,2 min, dotnet OK 8,3 min (medium), go OK 308/308 en 14,6 min (large), nest rojo por un defecto real.

**Ajustes que salieron de la medida:**
- `/tmp` es tmpfs: `TMPDIR` va al disco.
- Las imágenes de Docker no sobreviven a la plantilla.
- La caché de verdes de Linux es aparte de la del host.
- El verde se fusiona si no cambió lo que la red juzga, y no el árbol entero.
- La creación se reintenta.
- Las cuatro plantillas small de las corridas se borraron (ahorraban segundos).

**Hallazgo — G65 candidato (keel-nest):** ante SIGTERM el servidor emitido hace el apagado ordenado pero termina por la señal (código 143), no con 0. La causa es `app.enableShutdownHooks()` de Nest, que se reenvía la señal al terminar. `ts-check` solo lo mide fuera de Windows.

**G65 (hecho, 2026-12-08):**
- **Arreglo:** keel-nest emite `app.enableShutdownHooks([], { useProcessExit: true })`. La opción existe desde `@nestjs/common` 12.1.2, el mínimo que fija.
- **Prueba:** `test/scaffold.test.js`.
- **Falsado:** con `ts-check --sabotage=shutdown-signal`, que se aplica al proyecto de referencia y cae en exactamente el paso de SIGTERM.
- **Medido en sandboxes:**
  - `ts-check` OK;
  - el sabotaje en rojo;
  - `test` OK en Linux y 1472/1472 en Windows.
- **Otros generadores:** keel-dotnet (`cs-check`) y keel-go (`go-check`) se midieron por primera vez en Linux y ya salían con 0.

**Ajustes de las herramientas de esa medida:**
- Una spec de `--nets` es la orden EXACTA: `keel-dotnet:cs-check` es la pasada de referencia, no la del catálogo con `--fixtures`.
- Cada caché de verdes solo la devuelve una red de su paquete (`GREEN_CACHE_OWNERS`). Una red de otro paquete reponía la de un lote anterior.
- Con eso, `go-check --fixtures` en el sandbox pasa de 15 min a 0,4 min cuando nada cambió.

**Para retomar:**
- lanzar un grupo `live:<pkg>` entero por primera vez y medir sus tamaños;
- después, el inc. 2 (matriz de stacks, tokens y triage en `cloud-runs.js`).

### Inc. 2 — matriz de stacks, tokens y triage (HECHO, 2026-12-08)

- **`launch --matrix <matrix.yaml>`:** `runs: [{ tech, variant?, stack? }]`, una corrida por entrada.
  - Clave `<tech>[-<variante>]` en el nombre del sandbox y de la carpeta.
  - El stack va relativo al archivo de la matriz; sin él, el sembrado del diseño.
- **`--max-parallel`** (4 por defecto, decisión del usuario): las demás quedan `queued` y `watch` las lanza al liberarse un hueco.
- **Tokens:**
  - en vivo, `status` muestra los de salida (jq sobre `agent.jsonl`);
  - al traer la corrida, los del `result` de stream-json (entrada, salida, caché, turnos, minutos) van a `batch.json` y a `triage.json`.
- **Límite de uso:** si `agent.err` o un `result` con error lo dicen, la corrida queda `quota-exhausted` y `watch` NO lanza las encoladas. `resume <lote>` las lanza cuando se renueve.
- **Triage automático al traer** (`lib/triage.js`) → `<lote>/TRIAGE.md`:
  - la matriz: la última línea `RESULTADO:` de score-scenarios en la salida del agente;
  - `footprintOf` y `audit` de corrida-metrics, con los sellados y reformados sin declarar;
  - `generator-gaps.yaml` y `design-gaps.yaml`;
  - tokens y minutos.
  - `triage <lote>` lo rehace.
- **Verificado:**
  - 19 pruebas puras;
  - `triageRun` sobre la corrida previa notifications-go-1204: 35 reescritos de 369; audit con 5 ampliados, 27 con hueco, 3 sin juzgar y 0 sin declarar.
  - Falta la prueba en vivo de `--matrix`, que va en el inc. 5.

### Inc. 3 — el workspace `keel-probes` y las primeras sondas (HECHO, 2026-12-08)

- **El workspace:** `../keel-probes` (repo git propio, `keel init`).
- **Las dos primeras sondas**, promovidas de fixtures listas de keel-system. Con su DESIGN.md en `docs/`, cada una da 13/13 de `--ready` y `keel-<tech> check` «Factible, sin avisos» en los cuatro generadores:
  - `job-dispatch-cycles`: reloj, reclamo de la cola y rescate por plazo; 4 operaciones y 6 escenarios.
  - `stock-reservation-events`: outbox, idempotencia de petición y de consumo, y compensación; 6 operaciones y 7 escenarios.
- **Laterales fuera del DSL** (`probes/<sonda>/`):
  - `probe.yaml`: los mecanismos del catálogo neutral que ejercita;
  - `matrix.yaml`: en diagonal, cada generador con otro motor o broker;
  - `stacks/`.
- `scripts/cloud-runs/probe-coverage.js` cruza el catálogo con los `probe.yaml`: hoy hay 12 de 35 mecanismos con sonda.
- **Prueba en vivo del inc. 2:** la matriz de `job-dispatch-cycles` con `--setup-only`.
  - Crea los 4 sandboxes y hace el build de cada uno con el motor de su variante (nest y go en MySQL, spring y dotnet en PostgreSQL, comprobado en su `keel-stack.json`).
  - `fetch` deja `TRIAGE.md` con la huella y `audit` de los cuatro: 204, 188, 212 y 189 archivos, 0 reescritos.

### Inc. 4 — la skill y el agente clasificador (HECHO, 2026-12-08)

- `.claude/skills/harden-generators/SKILL.md`: el ciclo de 7 pasos, las tres reglas (la cuota es de las corridas y no de las redes; los arreglos, secuenciales; el juez no es el informe) y lo que no se hace.
  - `references/probe-design.md`: crear y promover una sonda.
  - `references/triage.md`: leer TRIAGE.md.
  - `references/fix-loop.md`: arreglar un G y verificarlo con nets.js.
- `.claude/agents/corrida-classifier.md`: contexto limpio, solo lectura, la rúbrica de docs/corridas/README.md, y en cada caso la evidencia (diff contra el commit de build y cita del diseño).

### Inc. 5 — primer ciclo real (EN CURSO, 2026-12-08/09)

**Grupo `live:go` entero en sandboxes** (12 redes, 6 a la vez, medium):
- 11 de 12 en verde; `deploy-check` en rojo (G66).
- `broker-check` 37,7 min (la más lenta: el grupo tarda lo que ella), `security-check` 5,8, `harness-check` 3,9; las demás, menos de 2,5 min.
- Pico máximo 1,7 GB: para las redes en vivo small bastaría (a confirmar con más grupos).

**G66 (hecho, 2026-12-08), de keel-core, en los cuatro:** el colector de `deploy/` corre con su usuario (10001) y escribe en `otel/out`, montado del host.
- En Docker sobre Linux ese directorio le es ajeno: el colector moría al arrancar (`open /var/otel-out/metrics.json: permission denied`) y no llegaba ninguna señal al backend.
- Síntoma: DEP-2 a DEP-5 en rojo en keel-nest, keel-dotnet y keel-go.
- Con podman en Windows el usuario se mapea y nunca se vio.
- **Arreglo:** el `up.sh` neutral (`OTEL_OUT_PERMISSIONS` de `gen/deploy.js`) abre `otel/out` antes de levantar el stack, solo con telemetría.
- **Prueba:** `keel-go/test/deploy-otel-out-parity.test.js`, la misma apertura en los cuatro y antes de `compose up`.
- **Falsado:** `deploy-check --sabotage=otel-out-perms` de keel-nest cae en exactamente DEP-2 a DEP-5.
- **Medido en sandboxes:** `deploy-check` OK en los cuatro (spring, nest, dotnet y go).

**Lo que destapó del entorno de los sandboxes** (arreglado en las herramientas):
- **Nombres:** dos lotes en el mismo minuto compartían carpeta (`createBatchDir` añade `-2`, `-3`…), y truncar el nombre de un sandbox se comía su hora (`stampedName`).
- **`CONTAINER_RUNTIME`:** `/etc/sandbox-persistent.sh` lo carga CADA bash (`BASH_ENV`), y su `export CONTAINER_RUNTIME=docker` pisaba el stub de kcadm de `keycloak-script-runs.test.js`: 6 rojos falsos en keel-spring. Ahora es un default (`${CONTAINER_RUNTIME:-docker}`), y run-net.sh corrige la línea en la plantilla ya guardada.
- **Suites unitarias de los seis paquetes en paralelo:** cinco en verde, y keel-spring por esto último, 10/10 tras el arreglo. En Windows, keel-core 1941/1941.

**Primera tanda real** (lote `job-dispatch-cycles-20261208-2212`, `claude-sonnet-5-5`, matriz en diagonal):

| Corrida | Matriz | Huella | audit sin declarar | Tokens (salida / entrada+caché) | Min |
|---|---|---|---|---|---|
| spring-postgresql | 12/12 OK | 5 de 204 | 0 | 22 k / 1510 k | 8,3 |
| nest-mysql | 12/12 OK | 7 de 188 | 0 (1 sellado declarado) | 34 k / 1716 k | 6,3 |
| dotnet-postgresql | 12/12 OK | 6 de 212 | 0 | 19 k / 824 k | 4,3 |
| go-mysql | 12/12 OK | 6 de 189 | 0 | 19 k / 1025 k | 4,6 |

- **Las cuatro en paralelo, en menos de 9 minutos**, cuando una corrida de notifications tardaba de 1 a 2 h. La sonda corta cumple.
- **Defectos de las herramientas que destapó la tanda** (arreglados, `62422651`):
  - `watch` no veía el fin del agente, porque el `pgrep` se encontraba a sí mismo; los sandboxes siguieron encendidos 6 h.
  - Los tokens se sumaban por `result` en vez de leer el acumulado de `modelUsage`.
- **Hueco del diseño de la sonda (decidido por el usuario: diseño, no generador):** FL-RSC-001 no fijaba `runningSince` tras el rescate, que su arriendo reestampa. Corregido en keel-probes (`412f6c1`): el Then, la descripción del campo y la pasada 3 del careo; sigue 13/13 y sin avisos en los cuatro.

**G67 (hecho, 2026-12-09, keel-nest; lo clasificó el agente corrida-classifier):** el arnés se bloqueaba a sí mismo.
- **Causa:**
  - `db()`, `mongoEval()` y `resetState()` del arnés emitido (`test/integration/support/flow.ts`) van por `run()`, que es `spawnSync`.
  - El servidor del flujo corre en el MISMO proceso (`useFlow` → `startServer()`), con su `TimerPoller`, el relay y los barridos.
  - Si una transacción del servidor tiene la fila que la orden del arnés escribe, el `spawnSync` congela el bucle de eventos y esa transacción no llega a su commit.
  - El CLI espera un bloqueo que solo suelta él mismo. En MySQL cae a los 50 s (`innodb_lock_wait_timeout`, 23 errores 1205 en la corrida). En PostgreSQL probablemente se colgaría sin límite, aunque no está medido.
- **Lo que hizo el agente de la corrida:** tocó el arnés sellado (declarado en `generator-gaps.yaml`) con reintentos síncronos que no corrigen la causa.
- **Solo afecta a keel-nest:** los otros tres levantan el servidor en otros hilos o gorrutinas (go-mysql, 0 errores 1205). `harness-check` llama a `fireTimer` una sola vez y la carrera es rara, así que no lo veía.
- **Arreglo diseñado:**
  - `runAsync()` (`spawn`, sin bloquear) para `db()`, `mongoEval()` y `resetState()`, más un contador de órdenes en vuelo.
  - `send()` lanza si hay alguna pendiente: «falta un await delante de su llamada». Así un ayudante sin `await` no es una carrera silenciosa.
  - Se hacen `async` todos los ayudantes que pasan por ellos:
    - `stallInFlight`, `putInFlight` e `inFlightWithoutClock` (integration-tests.js y document-harness.js);
    - `fireTimer`, `fireSchedule`, `fireAgedSweeps` y `ageForDeadline` (timer.js);
    - `ageForReconciliation` y `holdFromReconciliation` (http-stub-harness.js y document-harness.js);
    - `ageDeletion` (data-lifecycle.js);
    - los del outbox (messaging-harness.js: `clearAbandonedOutboxEvents`, `resumeOutboxRelay` y los que cuentan con `db`);
    - la sonda de `infra-levers.js`.
  - `run()` síncrono se queda para lo que no toca filas: parar y arrancar contenedores, y el broker.
  - Se actualizan con `await`:
    - el beforeAll (`await resetState()`) y SMOKE-1;
    - las skills y docs de `assets/` que citan los ayudantes;
    - `test/generator-docs.test.js` y `test/schedule-timer.test.js`;
    - los flujos sonda de `scripts/harness-check.js`, `db-check.js` y `doc-harness-check.js`.
- **Red:** en sandboxes Linux, a la vez:

  ```bash
  nets.js run --nets "keel-nest:test;keel-nest:ts-check;keel-nest:harness-check;keel-nest:doc-harness-check;keel-nest:db-check;keel-nest:doc-check;keel-nest:broker-check;keel-nest:stub-check"
  ```

  Sabotaje: devolver `db()` a `spawnSync` con una transacción del servidor abierta sobre la fila; tiene que caer por tiempo.
- **Control:** relanzar la matriz de job-dispatch-cycles. La de nest-mysql tiene que salir sin tocar `flow.ts`.
- **Hecho como se diseñó**, con dos añadidos:
  - `databaseAccepts` (el sondeo de las palancas de `infra-levers.js`) también pasa a async;
  - el humo espera `resetState()` y `db('SELECT 1')`.
- **Prueba sin red:** `test/harness-probes.test.js` EJECUTA el `runAsync` emitido:
  - el bucle sigue vivo durante una orden, y `run` síncrono sí lo congela;
  - `send()` lanza con una orden pendiente;
  - fallo, ejecutable inexistente y stdin;
  - en ocho fixtures, ningún ayudante de la base síncrono, ninguna llamada sin `await`, y `db`/`mongoEval`/`resetState` por `runAsync`.
  - Falsada quitando un `await` del emisor y devolviendo `db()` a `run`.
- **Sonda viva:** FL-PROBE-001-E de `harness-check`. Una transacción del propio proceso (un `DataSource` con la configuración del servicio) retiene la fila y la suelta en un temporizador; la orden lleva su tope de espera (10 s) para que la versión saboteada falle en vez de colgarse en PostgreSQL.
- **Sabotaje `--sabotage=sync-probe`:** `db()` vuelve a `run()` dentro de una función async (con `Promise.resolve(run(...))` el fallo salía síncrono y caía también FL-PROBE-001-D).
- **Lo que destapó la propia sonda:** la limpieza tiene que esperar el commit antes del `DROP`. Con la orden saboteada el `DROP` esperaba el bloqueo de la transacción congelada para siempre: los dos primeros sabotajes se colgaron 20 min y hubo que retirarlos.
- **Redes en sandboxes** (lotes `20261209-0518` y `-0539`): `test`, `ts-check`, `harness-check` (PostgreSQL y MySQL), `doc-harness-check`, `db-check`, `doc-check`, `broker-check` y `stub-check` en verde. En Windows, `npm test` de keel-nest 1476/1477; el rojo era `infra-levers.test.js`, que fijaba el sondeo síncrono, y tras corregirlo pasa (y la suite entera en el sandbox, `-0539`).

**Tanda registrada** en `docs/corridas/2026-12-09-job-dispatch-cycles-{spring-postgresql,nest-mysql,dotnet-postgresql,go-mysql}.md`, clasificada por `corrida-classifier` (una por corrida).
- Huella: 5, 7, 6 y 6 reescritos, todos TODO legítimos salvo el `flow.ts` de nest (G67).
- Desacuerdo con el clasificador: el `design-gaps.yaml` de spring (`runningSince` tras el rescate) lo cuenta como consulta, porque el arriendo lo fija build y `persistence.keel.yaml` lo dice en prosa. Manda el arbitraje del usuario: hueco del diseño de la sonda.
- Dos huecos del generador que ningún agente reportó, comunes a los cuatro. Salieron dentro de TODO bien llenados, así que la matriz y `audit` no los ven:

**G68 (hecho, 2026-12-09, los cuatro; `queue-claim-semantic-todo`):** build pide un método semántico para una transición que ya aplica el reclamo de cola.
- `dispatchJobs` declara `queued → running`. `queued` es una cola, así que el reclamo generado deja la fila en running con `runningSince` en el mismo UPDATE.
- Aun así, la entidad lleva «TODO (agente): método semántico QUEUED → RUNNING (lo ejecuta dispatchJobs)», y la nota del handler dice a la vez «el reclamo devuelve los Job ya en running» y «Transición: Job queued → running. La aplica el método semántico».
- Los cuatro agentes escribieron un método que nadie llama: `dispatch` (spring), `startRunning` (nest), `Dispatch` (dotnet y go).
- **Arreglo:** lo neutral en `keel-core/src/lib/gen/claimed-transitions.js`.
  - `attachClaimedTransitions` (llamado tras `classifyClaims` en `gen/model.js`) indexa `lifecycle.claimedBy` y quita la operación que reclama de `executedBy`. Si otra operación declara la misma transición, su TODO sigue.
  - La entidad de los cuatro escribe `claimedLifecycleLine`: «la aplica el reclamo … No lleva método semántico: no lo escribas».
  - La nota del handler de nest, dotnet y go escribe `claimedTransitionNote` en lugar de «la aplica el método semántico». keel-spring no tenía esa línea.
  - El rescate no cambia: arrienda, y la transición es del dominio.
  - Afecta también a `job-dispatch[-mongo]`, `notification-mailer[-mongo]` (accepted → queued) y `payout-runs` (requested → sending). Comprobado que su UPDATE escribe `status = :to`.
- **Pruebas:** `keel-core/test/claimed-transitions.test.js` y `keel-go/test/claimed-transition-parity.test.js` (los cuatro, relacional y documental). Sin el enganche caen 2 y 8.
- **Redes en sandboxes** (`20261209-0602`): las seis suites unitarias y las cuatro de tipos (`compile-check --subjects`, `ts-check`, `cs-check --fixtures`, `go-check --fixtures`) en verde. La de keel-go cayó en un test de paridad que G67 dejó con la firma vieja de `ageDeletion` (arreglado aparte, `ea1b5375`).

**G69 (hecho, 2026-12-09, los cuatro; `rescue-save-catch-unnamed`):** la nota del rescate no nombra la carrera.
- La nota dice «un fallo en una fila NO corta el lote: cada Save va en su try, y un conflicto de versión es la carrera… sigue con la siguiente».
- No dice qué excepción es esa carrera en el lenguaje del proyecto, ni qué hacer con las demás. Cada agente lo resolvió distinto:
  - spring captura `RuntimeException` entera;
  - nest captura todo y deja un `warn`;
  - dotnet captura todo sin log;
  - go hace `return err` ante cualquier otro fallo y corta el lote.
- Una caída de la base en el rescate deja el trabajo arrendado otro `abandonAfterMinutes`, en dotnet sin rastro.
- **Lo que destapó en keel-spring:** sin un error de concurrencia declarado, la carrera llegaba a `application` como `ObjectOptimisticLockingFailureException`, que `application` no puede nombrar (constitution.md). El `catch (RuntimeException)` era la única salida que tenía el agente.
- **Arreglo:**
  - **Spring:** `PersistenceErrors.asContractError` traduce también el conflicto no declarado a `ConflictException` con el code canónico `CONCURRENT_MODIFICATION`. Solo cuando el save abre su transacción o en el despacho. La respuesta HTTP es la misma.
  - **La nota, neutral en `keel-core/src/lib/gen/rescue-notes.js`** (`rescueConflict`, `rescueFailureNote`). Cada generador pone cómo se reconoce la carrera y con qué se registra:
    - spring: `ConflictException` + `getCode()`, con un `Logger` de slf4j;
    - nest: `code ===`, con `ApplicationLog`;
    - dotnet: `Code ==`, con `ILogger<T>`;
    - go: `errors.Is(err, domain.ErrConcurrentModification)`, con `useCaseLogger(ctx)`;
    - en los cuatro, el error declarado si lo hay.
  - La regla: cualquier otro fallo se registra con el id de la fila y el lote sigue, y se prohíbe capturar el tipo base.
- **Pruebas:**
  - `keel-core/test/rescue-notes.test.js`;
  - `keel-go/test/rescue-note-parity.test.js` (los cuatro, relacional y documental; quitando la nota de nest caen sus 2);
  - el caso «sin error declarado» en `keel-spring/test/save-contract.test.js`.
- **Red viva:**
  - Las sondas SC del save aceptan ya el error canónico, así que `job-dispatch-cycles` y `job-dispatch-mongo` son sujetos.
  - Script nuevo `npm run save-check` (claim-check sobre `job-dispatch-cycles`): 21/21. Con `--sabotage=undeclared-conflict` cae exactamente SC-1.
  - Al ser sujeto, `job-dispatch-mongo` no cargaba el contexto de la sonda: el adaptador lee el plazo del rescate de un parámetro de servicio. La sonda fija ahora la propiedad de cada rescate (`rescueTiming`); en local da 17/17.
- **Redes en sandboxes** (`20261209-0622` y `-0642`): las cuatro de tipos, las seis suites unitarias, `save-check` y `claim-check`. Las tres suites que fijaban el texto viejo de la nota están al día.

**Control de job-dispatch-cycles (lote `job-dispatch-cycles-20261209-0653`, generadores en `20a70958`): el ciclo de la sonda se cierra.**

| Corrida | Matriz | Huella | audit sin declarar | Huecos del generador (1.ª tanda → control) | Tokens de salida | Min |
|---|---|---|---|---|---|---|
| spring-postgresql | 12/12 OK | 5 de 204 | 0 | 2 → 0 | 21 k | 8,5 |
| nest-mysql | 12/12 OK | 6 de 188 | 0 | 3 → 0 | 18 k (antes 34 k) | 3,3 (antes 6,3) |
| dotnet-postgresql | 12/12 OK | 6 de 212 | 0 | 2 → 0 | 19 k | 4,2 |
| go-mysql | 12/12 OK | 6 de 189 | 0 | 2 → 0 | 19 k | 4,8 |

- Registrado en `docs/corridas/2026-12-09-job-dispatch-cycles-<tech>-<variante>-control.md`. Clasificado por `corrida-classifier`: todos los reescritos son TODO legítimos, sin huecos nuevos ni defectos rodeados.
- **G67:** el `flow.ts` de nest está intacto (sha256 de build) y no aparece ningún 1205.
- **G68:** nadie escribió el método muerto.
- **G69:** los cuatro rescates distinguen la carrera por su nombre y registran el resto con el id sin cortar el lote.
- **Observaciones de los clasificadores** (no son huecos; opcionales):
  - el bucle del rescate lo escribe el agente en los cuatro, así que G69 lo sostiene una nota y ninguna red ni escenario mide la rama «otro fallo se registra»;
  - el `warn` de nest no lleva el `code` del error.

### Segunda sonda: stock-reservation-events (primera tanda, 2026-12-09)

Lote `stock-reservation-events-20261209-0713`, generadores en `01c47847`, `claude-sonnet-5-5`, en diagonal por broker; antes
con `--setup-only` (los cuatro `build` limpios).

| Corrida | Matriz | Huella | audit sin declarar | Huecos del generador | Tokens de salida |
|---|---|---|---|---|---|
| spring-kafka | 14/14 OK | 7 de 250 | 0 | 3 (G70, G71, G72) | 34 k |
| nest-snssqs-mysql | 14/14 OK | 9 de 232 | 0 | 1 (G70) | 35 k |
| dotnet-rabbitmq | 14/14 OK | 9 de 259 | 0 | 2 (G70, G72) | 31 k |
| go-kafka | 14/14 OK | 9 de 224 | 0 | 2 (G70, G72) | 32 k |

- Registrado en `docs/corridas/2026-12-09-stock-reservation-events-<tech>-<variante>.md`, clasificado por `corrida-classifier`.
- La matriz sale verde en las cuatro con defectos dentro. Los tres huecos los encontraron los clasificadores, no los agentes.
- **Defecto de las herramientas** (arreglado, `6bb6a002`): `fetch` sobre el lote entero volvió a encender tres sandboxes ya detenidos (leer uno detenido lo arranca). Ahora sin `--tech` solo trae los encendidos.

**G70 (hecho, 2026-12-09, `545acfad`, los cuatro; `race-conflict-as-resolved`):** un conflicto de versión en un consumo se da por «carrera resuelta» y el mensaje se pierde.
- La nota de la carrera (`triggerRaces` de `racingOperations`, `keel-core/gen/model.js`) dice en nest, dotnet y go «Se rechaza de DOS formas y las dos son esta carrera: la transición inválida … y el conflicto de concurrencia; trátalas juntas». En keel-spring solo la primera frase.
- Los cuatro agentes registran y confirman el mensaje ante `CONCURRENT_MODIFICATION`.
- Un conflicto de versión solo dice que otro escribió la fila en medio (un `StockCountAdjusted`, o una confirmación tras la cual la liberación sigue siendo legal). La reserva se queda en `awaitingStock` o se pierde la compensación.
- **Variante `tryrecord-optimistic-loss`** (nest): con `tryRecord` el broker reentrega tras el conflicto, `tryRecord` ya lo ve marcado y el recuento se pierde.
- Ningún nivel reintenta el conflicto de versión (ni la transacción ni el consumo), y ningún escenario lo cubre (FL-CMP-001-C son dos copias del mismo mensaje).
- **Arreglo diseñado:**
  - Lo neutral en keel-core: una nota de «la carrera de un consumo», la misma en los cuatro. El conflicto de versión NO es la carrera: el listener vuelve a despachar en el acto (relee), con un tope. Solo la transición inválida es la carrera resuelta.
  - Lo mismo bajo `tryRecord`: el redespacho es en el proceso, no por reentrega del broker.
  - Cada generador pone el nombre del conflicto y de la transición inválida en su lenguaje (como en G69).
  - **Red:** paridad de la nota en los cuatro. Medir el redespacho en vivo pide un escenario de carrera que la sonda no trae; valorar una sonda de `broker-check`.

**G71 (hecho, 2026-12-09, `eb0f6e3c`, solo keel-spring; `spring-single-root-repository`):** el handler de una operación sin señal de entidad sale sin repositorio.
- `noteStockCount` no tiene payload de entidad, nombre ni transiciones, y el servicio tiene un solo agregado.
- `repositoryOf` (`keel-core/gen/features.js`) cubre ese caso desde la corrida 9e. `keel-spring/src/scaffold/services.js` calcula los candidatos a mano y no lo cubre.
- El agente añadió el campo y el constructor dentro del TODO, sin reportarlo.
- **Arreglo:** el candidato de keel-spring cae a `repositoryOf` cuando los suyos no dan raíz. Prueba: `NoteStockCountCommandHandler` con el repositorio inyectado.

**G72 (hecho, 2026-12-09, `6ab71122`, keel-core y los cuatro; `retry-not-found-shared-destination`):** un `retryNotFound: true` imposible pasa la puerta y build lo descarta sin avisar.
- `missingTargetRetryDestinations` (`keel-core/gen/dead-letter.js`) decide por destino: una suscripción `tryRecord` en el mismo topic o cola anula el `true` de las otras.
- En Kafka y RabbitMQ se descarta (`RETRIES_NOT_FOUND = Set.of()`, `RetriesNotFound = false`); en SNS/SQS, con cola por suscripción, se cumple. El mismo diseño se comporta distinto por broker.
- `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE` (`crossrefs.js`) mira cada suscripción por separado y no lo vio; el careo de FL-RES-004 tampoco.
- **Decisión del usuario** (2026-12-09): manda la prosa, el «no encontrada» va al descarte sin reintentar. La sonda pasa a `retryNotFound: false` (keel-probes).
- **Arreglo:**
  - La puerta avisa del `retryNotFound: true` sobre un destino que comparte con una suscripción `tryRecord`, con su mutación en el corpus.
  - Build avisa al descartarlo, desde lo neutral.

**Cómo quedaron G70, G71 y G72:**
- **G70:**
  - `keel-core/src/lib/gen/race-notes.js` (`raceNoteLines`, `RACE_NOTE_MARKERS`) en los cuatro emisores de la nota del mensaje.
  - Las 21 skills de broker reescritas; el ejemplo de Go con `redispatchOnConflict`.
  - Paridad en `keel-go/test/race-note-parity.test.js`, falsada con la nota vieja.
  - Sin red en vivo del redespacho: lo escribe el agente, y lo sostienen la nota y las skills.
- **G71:** `services.js` de keel-spring cae a `repositoryOf`. Prueba `test/single-root-repository.test.js`, falsada.
- **G72:**
  - `CHK-MSG-RETRY-NOT-FOUND-SHARED` compara por ORIGEN: en Kafka y RabbitMQ el destino sale del `source`. Una primera versión por canal fallaba en las dos direcciones.
  - Su mutación se apoya en la extensión `compensation` del corpus, que tenía el mismo defecto latente.
  - Build avisa al descartar el `true` (`ignoredRetryNotFound`, `gen/dead-letter.js`).
  - Las fixtures `stock-reservation` y `stock-reservation-events` pasan a `false` (decisión del usuario), y la sonda también (keel-probes `21ecd63`).
  - `catalog-extended` no salta: orígenes distintos.
- **Redes en sandboxes** (`20261209-0746`, `-0752` y `-0752-2`):
  - las seis suites unitarias y las cuatro de tipos;
  - `broker-check --broker=snssqs` de go, dotnet y nest;
  - todo en verde.

**Control de stock-reservation-events** (lote `stock-reservation-events-20261209-0900`, generadores en `2fdd473c`; desde este lote, otra cuenta de Claude en los sandboxes):

| Corrida | Matriz | Huella | audit sin declarar | Huecos del generador (1.ª tanda → control) | Tokens de salida |
|---|---|---|---|---|---|
| spring-kafka | 14/14 OK | 7 de 250 | 0 | 3 → 1 (G73) | 32 k |
| nest-snssqs-mysql | 14/14 OK | 9 de 232 | 0 | 1 → 1 (G73) | 29 k |
| dotnet-rabbitmq | 14/14 OK | 9 de 259 | 0 | 2 → 1 (G73) | 30 k |
| go-kafka | 14/14 OK | 9 de 224 | 0 | 2 → 1 (G73) | 34 k |

- Registrado en `docs/corridas/2026-12-09-stock-reservation-events-<tech>-<variante>-control.md`.
- **G70:** los cuatro vuelven a despachar ante el conflicto de versión.
- **G71:** spring ya no toca el constructor.
- **G72:** no hay `design-gaps.yaml`. La regla nueva no se ejerce con el diseño ya en `false`; la miden la puerta, su mutación y la prueba de keel-core.
- Los cuatro clasificadores coinciden en un residuo de G70: G73.

**G73 (hecho, 2026-12-09, keel-core y los cuatro; `tryrecord-version-conflict-lost`):** el conflicto de versión de una suscripción `tryRecord` pierde el mensaje.
- `noteStockCount` no transiciona: su suscripción marca el mensaje con `tryRecord` y despacha.
- Un conflicto de versión con un StockReserved o un StockRejected simultáneo sobre la misma reserva pierde el recuento sin error. Va al descarte (dotnet) o se marca y se pierde (nest), y ni la reentrega lo salva.
- La nota de redespacho de G70 solo sale con `triggerRaces`, que exige transiciones.
- `decisions.yaml` de la sonda acepta perder la entrega ante «un fallo pasajero del handler». Pero un conflicto de versión se puede redespachar en el acto sin riesgo, y el usuario decidió abrirlo (2026-12-09).
- **Arreglo:**
  - La regla de `race-notes.js` se extiende a toda suscripción `tryRecord` cuya operación escribe una raíz con bloqueo optimista: vuelve a despachar ante el conflicto, hasta 3 veces.
  - Lo neutral en keel-core: el predicado y la línea. Llega a los cuatro emisores y a la sección de las skills de broker. Con su paridad.

**Observaciones de los clasificadores** (no son huecos):
- FL-RES-001-D de dotnet envejece la clave de idempotencia con SQL a mano, sin `WHERE`: no hay helper como `ageDeletion`.
- El TODO de la factory de la entidad pide aplicar los invariantes, cosa que desde DSL 2.31 hace el save.
- El healthcheck de LocalStack sale `unhealthy` en nest-snssqs aunque `validate-infra.sh` pasa.

- **Hecho:** `triggerWritesVersionedRoot` y `claimedConflictLine` en `race-notes.js`, tras la nota del orden `tryRecord` de los cuatro emisores. Sale en StockCountAdjusted y no en las suscripciones con guarda de dominio. Las 12 secciones de la carrera de las skills lo explican. Paridad en `race-note-parity.test.js` (12/12, falsada quitando la línea en go); suites y redes de tipos en verde (`20261209-0923`).

**Control de G73** (lote `stock-reservation-events-20261209-0943`, generadores en `caa173e2`): **el ciclo de stock-reservation-events se cierra.**
- Las cuatro corridas salen 14/14, sin reescritos sin declarar y con 0 huecos del generador y del diseño según `corrida-classifier`.
- **G73:** los cuatro listeners de StockCountAdjusted vuelven a despachar el conflicto de versión tras `tryRecord`.
- **G70, G71 y G72:** siguen cerrados.
- Registrado en `docs/corridas/2026-12-09-stock-reservation-events-<tech>-<variante>-control-g73.md`.
- **Medida del ciclo, huecos del generador por corrida:** 2-3 en la primera tanda, 1 (G73) en el primer control y 0 en el segundo.

**Candidatos que dejaron los clasificadores** (no son G todavía; decidir):
- ~~`harness-age-idempotency-key`~~: abierto como G74 y hecho (abajo).
- La nota del TODO de la factory de la entidad pide aplicar los invariantes, cosa que desde DSL 2.31 hace el save, y los agentes los repiten.
- `validation-bounds-unnamed`: los agentes de pruebas afirman los 400 de las cotas de entrada sin id de escenario. Sería un `FL-RES-001-E` en la sonda.
- Un helper de build para el redespacho ante el conflicto de versión: cada agente escribe el mismo bucle de 3 intentos.
- `durationMinutes` del triage mide solo al orquestador, no la corrida.

**G74 (hecho, 2026-12-09, keel-core y los cuatro; `harness-age-idempotency-key`):** los flujos de «la ventana de la clave caduca» envejecían la clave de idempotencia con SQL a mano, en dotnet con un UPDATE sin `WHERE` que caducaba las claves de todos los escenarios. Se repetía desde 2026-10-14.
- **Lo neutral** (`keel-core/src/lib/gen/request-idempotency.js` y `mongo-probes.js`): `expireIdempotencyKeyStatement(engine)` para PostgreSQL y MySQL y `expireIdempotencyKeyScript()`. Caducan por la clave (el `operation_scope` lo compone build y el flujo no lo conoce), dejan `expires_at` un segundo antes de `created_at` e imprimen cuántas caducaron. La clave se valida con `EXPIRABLE_IDEMPOTENCY_KEY`, y `EXPIRE_IDEMPOTENCY_KEY_MISS` es el mensaje común.
- **El arnés de los cuatro:** `expireIdempotencyKey(key)` en spring (`AbstractFlowIT`) y nest (`flow.ts`, asíncrono) y `ExpireIdempotencyKey` en dotnet (`FlowTest`) y go (`flow_test.go`). Se emite cuando el diseño registra claves; falla si no caducó ninguna.
- **Redes:**
  - `keel-core/test/idempotency-expiry.test.js`.
  - La paridad de los cuatro, `keel-go/test/idempotency-expiry-parity.test.js`: cae en sus 3 casos sin la sección de nest.
  - `timer-sql-check` ejecuta la sentencia en los dos motores, con `--sabotage=expire-key-all|expire-key-future`, cada uno en exactamente su caso.
  - MONGO-13 de `mongo-check` de keel-spring ejecuta el script.
  - `go-check --fixtures` destapó un `+` con espacios en la lista de argumentos que gofmt no admite.
- **Documentado en** `validation-scenarios.md` y en la tabla de ayudantes de nest.

**Control de G74** (lote `stock-reservation-events-20261209-1049`, generadores en `34b8f5a1`, `claude-sonnet-5-5`):
- Las cuatro corridas salen 14/14, sin reescritos sin declarar y con 0 huecos del generador y del diseño según `corrida-classifier`.
- **G74:** los cuatro flujos de FL-RES-001-D caducan la clave con el helper; ninguno escribe SQL sobre `idempotency_record`.
- Tras el control, el helper entra en las convenciones de pruebas de go, spring y dotnet (el clasificador de go vio que solo la de nest lo nombraba).
- Pendiente en la sonda: el Given de FL-RES-001-D aún dice «envejece `expires_at` directamente». Cambiarlo obliga a recarear el flujo, así que se deja para la próxima versión de la sonda.
- `cloud-runs.js` usa ahora `claude-sonnet-5-5` por defecto (`386d21a0`): sin `--model` el sandbox usaba el modelo de la cuenta.

### Sonda `product-catalog` (lotes, orden del cliente y guarda del agregado)

Fixture de keel-system en keel-probes (`probes/product-catalog/`): 13/13 y `check` sin avisos en los cuatro. Mide `batch`, `sortable` y `entity-checks` (15 de 35 mecanismos con sonda). Matriz en diagonal de motores.

**Primera tanda** (lote `product-catalog-20261209-1119`, generadores en `121472ea`, `claude-sonnet-5-5` verificado en el proceso de cada sandbox y en `modelUsage`):

| Corrida | Matriz | Huella | audit: sin declarar | Huecos del generador | Tokens de salida |
|---|---|---|---|---|---|
| spring-postgresql | 36/36 OK | 8 de 269 | 0 | 0 | 34 k |
| nest-mysql | 36/36 OK | 9 de 244 | 0 | 0 (duplica la guarda) | 37 k |
| dotnet-postgresql | 36/36 OK | 9 de 273 | 0 | 0 (duplica la guarda) | 38 k |
| go-mysql | 36/36 OK | 9 de 225 | 0 | 0 (duplica la guarda) | 35 k |

Ningún defecto de build rodeado en el código. Lo que vieron los cuatro clasificadores, todo neutral de keel-core:
- **G75 (hecho, `77021d5e`, `invariant-note-contradiction`):** cuando el `code` de un error de la operación es el `error` de un check de la raíz que se guarda, la nota del handler dice «no repitas la guarda» y a la vez «Error: lanzar …» (`operationError`), y el TODO del método semántico de la entidad pide «que valide la regla del diseño». nest, dotnet y go duplicaron el check en `activate()`. Por eso el 422 de FL-PRD-007-D sale del código del agente y la guarda del `save` queda sin medir: con ella rota, la suite seguiría en verde.
- **G76 (hecho, `77021d5e`, `guard-note-by-name`):** `guardedRootsWrittenBy` lee `targetEntity`, que sin payload con entidad sale de `entityFromOperationName`. `importProducts` lleva la nota de la guarda; `importCatalog`, con la misma forma, no. Sin efecto en esta tanda.
- **G77 (hecho, `c254131e`, puerta):** ningún escenario manda `?sort=` y no hay `CHK-SCEN-SORTABLE-UNCOVERED`, al contrario que con lotes, lectura acotada e historial. La tanda no midió el orden del cliente.
- **Los arreglos:**
  - G75: la línea del error que produce la guarda dice que no es del handler (`guardedErrorNote`) y el TODO del método semántico excluye las invariantes (`semanticRuleClause`).
  - G76: `guardedRootsWrittenBy` suma la raíz de `repositoryOf`.
  - G77: `CHK-SCEN-SORTABLE-UNCOVERED` con su mutación; la fixture y la sonda ganan `FL-PRD-005-D` (`?sort=sku,desc` y el 400 de `?sort=apiToken`), careado como pasada 2.
  - Paridad de los cuatro en `guarded-error-note-parity.test.js`, falsada; unit y typecheck en verde (`20261209-1137`).
**Control de G75-G77** (lote `product-catalog-20261209-1158`, generadores en `7798d6d7`, Sonnet 5.5 por defecto, sin `--model`): **el ciclo de product-catalog se cierra.**
- Las cuatro corridas salen 37/37, sin reescritos sin declarar y con 0 huecos del generador y del diseño según `corrida-classifier`.
- G75: ningún agente comprueba el precio fuera de la guarda; G76: `importCatalog` lleva la nota; G77: FL-PRD-005-D afirma el orden y el 400.
- **Medida del ciclo, huecos del generador por corrida:** 0 en el código en las dos tandas; las notas que llevaban a duplicar la guarda (3 de 4 corridas) a 0.
- Registrado en `docs/corridas/2026-12-09-product-catalog-<tech>-<motor>-control.md`.
- **G78 (hecho):** el TODO de la factory de la entidad decía «que aplique los invariantes» en los cuatro emisores (lo vieron los controles de stock-reservation-events y product-catalog). Con guarda, ahora pide fijar el estado inicial y los generated sin repetir cotas, checks ni derivados (`factoryDutiesClause` de keel-core); paridad en `guarded-error-note-parity.test.js`, falsada; unit y typecheck en verde (`20261209-1212`).
- Candidatos que dejó el control (sin efecto medido): la línea «Regla:» de la prosa del diseño repite el check (refinamiento de G75); spring (`awaitJob`) y go (`pcAwaitJob`) escriben su propio sondeo del trabajo asíncrono.

- Candidatos sin G: un helper del arnés para sondear un trabajo de lote (spring escribió `awaitJob`; segunda evidencia); la `durationMinutes` del triage mide solo al orquestador (tercera vez que lo ve un clasificador).

### Sonda `profile-directory` (ciclo de vida del dato e historial)

Fixture de keel-system en keel-probes (`probes/profile-directory/`): 13/13 y `check` sin avisos en los cuatro. Mide `data-lifecycle` y `history` (17 de 35 mecanismos con sonda). Matriz con los motores al revés que product-catalog.

**Primera tanda** (lote `profile-directory-20261209-1236`, generadores en `1252746c`, Sonnet 5.5 por defecto, verificado):

| Corrida | Matriz | Huella | audit: sin declarar | Huecos del generador | Tokens de salida |
|---|---|---|---|---|---|
| spring-mysql | 37/37 OK | 6 de 228 | 0 | 0 (duplica la unicidad del correo) | 33 k |
| nest-postgresql | 37/37 OK | 7 de 203 | 0 | 1 (duplica la unicidad del correo) | 28 k |
| dotnet-mysql | 37/37 OK | 7 de 227 | 0 | 0 | 28 k |
| go-postgresql | 37/37 OK | 7 de 198 | 0 | 0 | 29 k |

Ningún defecto de build rodeado en los mecanismos de la sonda: los cuatro usan `ageDeletion` y `fireTimer`, y la ventana, la unicidad entre vivas, el historial y la purga los pone build.
- **G79 (hecho, `d7ee7275`, `adapter-error-note`):** hermano de G75. La nota del handler sigue diciendo «Error: lanzar/devolver …» para los códigos que produce build (el `error` de `restorableFor`, que lanza el adaptador, y los de las constraints únicas, que traduce `PersistenceErrors`). En `restoreMyCard` contradice la línea de arriba («no compruebes la ventana ni la clave a mano»). nest y spring añadieron una lectura previa con `findByEmail` (redundante, con carrera y con otro `message`); dotnet y go la ignoraron. Los cuatro builds la llevan.
- **G80 (hecho, `d7ee7275`, `history-note-absence`):** `historyNote` (`gen/history.js`) dice «vacío si la raíz no existe…» y el puerto de nest, dotnet y go devuelve null (o `found=false`): un agente que lo leyera literal haría 404 de una página sin elementos. Ninguno cayó.
- Candidatos sin G: un helper del arnés para contar el historial de una raíz (los cuatro escribieron el `SELECT … FROM change_history` a mano; acertaron porque el diseño nombra la tabla, el mismo patrón que dio `ageDeletion`); el 409 de `uk_contact_cards_natural` lleva el mensaje del alta también en la restauración.
- Registrado en `docs/corridas/2026-12-09-profile-directory-<tech>-<motor>.md`.
- **Los arreglos:** `produced-errors.js` (neutral) junta lo que produce build —la guarda de G75, la ventana de `restorableFor` y las constraints únicas de las raíces que escribe la operación— y `producedErrorNote` da su línea en los cuatro; `historyNote` recibe la palabra de la ausencia de cada puerto. Paridad en `guarded-error-note-parity.test.js`, falsada; unit y typecheck en verde (`20261209-1354`, con las dos pruebas de notas de keel-go ajustadas).

**Control de G79-G80** (lote `profile-directory-20261209-1426`, generadores en `64d0a82d`, Sonnet 5.5 por defecto):
- Las cuatro corridas salen 37/37, sin reescritos sin declarar y con 0 huecos del generador en el código según `corrida-classifier`.
- G79: ningún agente comprueba antes la unicidad ni la ventana. G80: la ausencia del historial se trata como el no encontrado en los cuatro.
- **G81 (hecho, `restore-note-absence`):** el patrón de G80 en `restoreNote`. La nota no decía que la ausencia que devuelve `restore()` (otra petición la restauró entretanto) también es el no encontrado; spring, nest y dotnet descartaban el resultado, y con dos restauraciones a la vez la segunda respondería éxito. go no cae (su tupla obliga a mirar `found`). `restoreNote` recibe la palabra de la ausencia de cada generador; paridad en `guarded-error-note-parity.test.js`, falsada; unit y typecheck en verde (`20261209-1437`, con ts-check y cs-check repetidos en `20261209-1449` tras un fallo de npm y del ejecutor de pruebas).
- **Decidido (usuario, 2026-12-09): el borrado repetido en carrera es idempotente.** `deleteById` no dice si marcó algo, así que dos bajas a la vez responden el éxito las dos; el 404 de «si no hay ninguna viva» es el de la baja secuencial, que el handler ve con su carga. No es hueco.
- Registrado en `docs/corridas/2026-12-09-profile-directory-<tech>-<motor>-control.md`.

### Sonda `stock-reservation` (reconciliación, cliente saliente, compensación)

Fixture de keel-system en keel-probes (`probes/stock-reservation/`): 13/13; `check` sin avisos en nest, dotnet y go, y cuatro informativos de la frontera de keel-spring. Mide `reconciliation-claim` (18 de 35 mecanismos con sonda). Matriz con los brokers al revés que stock-reservation-events.

**Primera tanda** (lote `stock-reservation-20261209-1503`, generadores en `25a7a093`, Sonnet 5.5 por defecto, verificado):

| Corrida | Matriz | Huella | audit: sin declarar | Huecos del generador | Tokens de salida |
|---|---|---|---|---|---|
| spring-rabbitmq | 23/23 OK | 9 de 302 | 0 | 2 (G82, G83) | 54 k |
| nest-kafka | 23/23 OK | 11 de 283 | 0 | 2 (G82, G83) | 48 k |
| dotnet-snssqs-mysql | 23/23 OK | 12 de 312 | 0 (1 declarado) | 2 (G82, G84) | 72 k |
| go-rabbitmq | 23/23 OK | 11 de 273 | 0 | 2 (G82, G83) | 54 k |

- **G82 (hecho, `awaiting-since-stamp`; nota neutral `awaiting-since.js` en el handler que encarga, sin unidad de gate: la rehidratación ya asigna la marca y un patrón no lo distinguiría):** ninguna nota manda a la operación que encarga (`triggeredBy` de una activación con `reconciledBy` y `awaitingSince`) estampar la marca de espera, ni el gate de reconciliación lo comprueba; `ageForReconciliation` la reescribe, así que sin estamparla FL-REC-* pasan y la reserva espera para siempre (el reclamo filtra `awaitingSince < :staleBefore`, y NULL no entra). Los cuatro agentes la estamparon leyendo la descripción del campo. Neutral: `awaitingField` ya lo resuelve `model.js`; falta la nota en el handler de `triggeredBy` (o en el TODO de la transición) y una unidad en la familia `reconciliation` de `idempotency-gate.js`.
- **G83 (hecho, `sweep-version-conflict`; `sweepRaceLine` en `race-notes.js` para los cuatro barridos):** la nota del barrido de nest y spring no nombra el conflicto de versión (`services.js:712` y `:886/915`): los agentes capturan solo la transición inválida, y el `OptimisticLockConflict` de una carrera con el desenlace corta el resto del lote (se reintenta al caducar el reclamo). dotnet y go sí lo dicen («sigue con el siguiente»), pero el agente de go lo copió al handler del plazo, donde tragárselo pierde la caducidad. Llevarlo a una nota neutral de `keel-core/gen` con las dos ramas: en el barrido, saltar el candidato; en un handler que no se reintenta solo, devolver el error.
- **G84 (hecho, `snssqs-poll-dies`, solo keel-dotnet; `test/snssqs-poll.test.js`, falsada; `broker-check --broker=snssqs` en verde):** el `catch` del sondeo de SQS (`keel-dotnet/src/scaffold/snssqs.js:471`) solo reintentaba `AmazonServiceException`, `AmazonClientException`, `HttpRequestException` y `TaskCanceledException`; una `IOException` cruda tras el corte de LocalStack mató al consumidor de StockCountAdjusted sin log. El agente lo arregló y lo declaró en `generator-gaps.yaml`. Kafka de dotnet, nest y go ya reintentan cualquier fallo mientras no se pare. Revisar también `Publish`/`TopicArn` (`:372`, `:414`) y los filtros de `rabbitmq.js`; la red `broker-check` no lo falsa.
- Candidatos sin G: el stub de la factory propone `Instant.now()`/`time.Now()`/`DateTimeOffset.UtcNow` para un `createdAt` del que cuenta un plazo, cuando el resto de notas exige el reloj inyectable; el diseño se contradice en prosa sobre si el barrido reencarga o se rinde, y `CHK-DEPS-CLOCK-NOT-OBSERVABLE` cita una vigilancia que build no emite (se arregla con G82); el primer flujo SNS→SQS en frío de LocalStack pasa de 30 s (una corrida).
- Registrado en `docs/corridas/2026-12-09-stock-reservation-<tech>-<variante>.md`.

**Control de G82-G84** (lote `stock-reservation-20261209-1617`, generadores en `36505ac0`, Sonnet 5.5 por defecto): las cuatro salen 23/23, sin `generator-gaps.yaml`.
- G82: los cuatro estampan la marca en la transición que encarga. G84: el sondeo de SQS no se toca y los consumidores vuelven tras el corte de LocalStack. G83: dotnet y go saltan los dos casos y el plazo de go ya devuelve el conflicto.
- **G85 (hecho, `b5bf3568`, `sweep-conflict-name`, spring y nest):** la nota del barrido nombraba la excepción de la persistencia (`OptimisticLockingFailureException`; `OptimisticLockConflict`/`WriteConflictExhausted`), pero el barrido se despacha sin transacción y su `save` traduce el conflicto al error del diseño (`ConflictException` `CONCURRENT_MODIFICATION`). La captura de spring era una rama muerta, `application` importaba Spring, y nest no podía importar la de infraestructura. Arreglo: el barrido nombra el conflicto como el rescate de G69 (`rescueConflict`), en los cuatro.
- **G87 (hecho, `7e4c8f63`, `late-guard-undeclared-edge`, los cuatro):** la transición sin la hora se negaba con un error de programación a salir de un estado con plazo hacia CUALQUIER destino salvo el suyo, también uno no declarado: un `StockReserved` sobre una reserva en `pending` daba un 500 en vez de la transición inválida que el listener trata como carrera. dotnet lo rodeó en silencio (`RejectFromPending`). Arreglo: `lateGuards` lleva `clocked` (las salidas declaradas) y la guarda solo mira esas (`towardsClocked`), en los cuatro.
- **G88 (hecho, `643698c7`, `clocked-since`, los cuatro; antes candidato, lo vieron tres clasificadores):** el TODO de la factory proponía la hora del sistema (`Instant.now()`, `new Date()`, `DateTimeOffset.UtcNow`, `time.Now()`) para un `generated` que es el `since` de un plazo, mientras el rechazo tardío compara con el reloj inyectable. Sin efecto con el reloj del sistema; con uno fijo, el plazo se descuadra.
- Registrado en `docs/corridas/2026-12-09-stock-reservation-<tech>-<variante>-control.md`.

**Segundo control** (lote `stock-reservation-20261209-1714`, generadores en `35999105`): las cuatro 23/23, sin `generator-gaps.yaml`. G85, G87 y G88 (en el dominio) confirmados en los cuatro.
- **G89 (hecho, `clocked-creation`, spring, nest y dotnet):** la operación que hace nacer la entidad con un campo `clockedSince` no recibía el reloj; los agentes lo añadían a mano y, con la hora del sistema, ninguna puerta lo cazaba. `clockedCreationNote` (neutral): la nota del handler, el reloj inyectado (solo el reloj) y la fila `clock` del gate de plazos de los cuatro. go ya lo recibía (G58).
- **G90 (hecho, `created-date-overrides`, keel-spring):** `@CreatedDate` pisaba al persistir el `createdAt` que la factory estampa con el reloj. El campo `clockedSince` no lleva la anotación (JPA y documental).
- **Guía (hecho):** `scenario-authoring.md` y el aviso de `CHK-SCEN-OUTBOX-UNAVAILABLE` pedían afirmar «el canal sigue vacío», una lectura que el arnés rechaza desde G42; ahora piden el evento retenido en el outbox.
- Candidatos sin G (del clasificador de go): la familia `reconciliation` del gate no comprueba el ORDEN del barrido que deshace (guardar antes de cancelar), y el agente de go lo invirtió para esquivar una carrera de su prueba; el arnés no tiene una espera hasta N llamadas al proveedor, y la prueba de FL-REC-002 leía las llamadas sin esperar.
- Registrado en `docs/corridas/2026-12-09-stock-reservation-<tech>-<variante>-control-2.md`.

**Tercer control** (lote `stock-reservation-20261209-1820`, generadores en `a9179f87`): las cuatro 23/23. G89 confirmado en los cuatro y G90 en keel-spring; spring y nest, limpios.
- **G92 (hecho, `deadlines-gate-unrun`, nest, dotnet y go):** `infra/check-deadlines.sh` se emitía en los cuatro y solo el agente de calidad de keel-spring lo nombraba: la fila `clock` de G89 no la corrió nadie en los otros tres. El agente de calidad de los tres lo ejecuta y lo informa (`deadlines:`), y el `AGENTS.md` del proyecto lo nombra entre los gates que nacen rojos.
- **G91 (hecho, `orphan-long-poll`; medido contra LocalStack 3.8: 33,8/33,3/33,7 s de entrega con el sondeo matado frente a 6,1 s sin él, y 6,0/6,1/6,2 s esperando poll-timeout + 1 s; `orphanPollDrainMs` en `messaging-plan.js` y la espera en el `Stop` de la réplica de los cuatro, solo con SNS/SQS):** `ReplicaServer.Stop` de keel-dotnet mata la réplica con sondeos largos de SQS aparcados en LocalStack; SQS entrega el siguiente mensaje a un sondeo huérfano y queda invisible los 30 s del `VisibilityTimeout` por defecto (`infra/init-messaging.sh` crea las colas sin atributos). El agente lo declaró con otra causa («los consumidores tardan en reabrir») y lo tapó subiendo el `Eventually` a 60 s; su margen de 20 s no toca nada. Inferido, sin medir. Probablemente en los cuatro con snssqs (spring `destroyForcibly`, go `Process.Kill`, nest por comprobar) y quizá en Kafka (particiones hasta `session.timeout.ms`). Arreglo candidato: esperar en el `Stop` de la réplica a que caduque el sondeo largo.
- Candidatos sin G: el log «consumidor de X en Y» de keel-dotnet sale tras el primer sondeo (10 s tarde) y alimentó el diagnóstico falso; spring conserva `@EnableJpaAuditing` sin campos auditados; el Then 3 de FL-OBX-001 de la sonda sigue con el texto viejo de la guía.
- Registrado en `docs/corridas/2026-12-09-stock-reservation-<tech>-<variante>-control-3.md`.

**Cuarto control** (lote `stock-reservation-20261209-2018`, generadores en `def821a3`): **el ciclo de stock-reservation se cierra.**
- Las cuatro corridas 23/23, sin `generator-gaps.yaml` ni `design-gaps.yaml`, y 0 huecos del generador según los cuatro `corrida-classifier`.
- G91: dotnet no toca su arnés y, tras los FL-CLU-*, las entregas llegan en 6-11 s (antes, 30 s). G92: los agentes de calidad de los cuatro ejecutan `check-deadlines.sh`.
- **Medida del ciclo, huecos del generador por corrida:** 2 en la primera tanda (G82-G84), 1-2 en el primer control (G85, G87), 1 en el segundo (G89, G90), 0-1 en el tercero (G91, G92) y 0 en el cuarto.
- Candidatos sin G que dejó el ciclo: un helper de build para el redespacho ante el conflicto de versión (los agentes de los cuatro escriben el mismo bucle de 3 intentos, ya anotado); el `INFORME-GENERACION.md` no repite la línea `deadlines:` del agente de calidad; el Then 3 de FL-OBX-001 de la sonda conserva el texto viejo de la guía; spring conserva `@EnableJpaAuditing` sin campos auditados.
- Registrado en `docs/corridas/2026-12-09-stock-reservation-<tech>-<variante>-control-4.md`.

### Sonda notification-mailer-mongo (2026-12-09)

Primera sonda sobre MongoDB (fixture del par del MVP, 23 escenarios: la última fixture entera; las siguientes son CORTAS, de 6 a 12 escenarios). Lote `notification-mailer-mongo-20261209-2053`, generadores en `9a5dd641`, diagonal spring-kafka, nest-snssqs, dotnet-rabbitmq y go-kafka: las cuatro 23/23. Registro en `docs/corridas/2026-12-09-notification-mailer-mongo-<tech>-<variante>.md`.

Destapó dos fallos de la herramienta, arreglados en `2accd323` y en `cloud-runs.js`: el triage leía como matriz el `RESULTADO:` de `check-footprint.sh`; `claude -p` mataba a los 10 min el agente de calidad que el orquestador dejaba en segundo plano (`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`), y `watch` detenía un sandbox que no había podido traer (ahora lo reintenta en la pasada siguiente).

Huecos del generador:
- **G93** (los cuatro, dotnet/go/nest/spring): la transición que aplica el reclamo de GUARDA del correo (`queued → sending`) seguía pidiendo método semántico; G68 solo miraba el reclamo de cola. `stateClaimsOf` incluye `guardClaim` y `attachClaimedTransitions` corre después de `classifyGuardClaims`. HECHO.
- **G94** (los cuatro): la nota mandaba lanzar `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_IN_PROGRESS` y `CONCURRENT_MODIFICATION`, que produce el mecanismo. `producedErrors` gana las fuentes `idempotency-race`, `idempotency-reuse` y `concurrency`. HECHO.
- **G95** (nest y spring, y sus skills de correo): la carrera perdida del reclamo de guarda «se traduce al error que el diseño declara», contra «termina sin error». `GUARD_RACE_LOST` en `race-notes.js`, la misma frase en los cuatro. HECHO.
- **G96** (spring, rama documental): el relay del outbox guarda el documento entero (`save(row)`) tras el envío; un envío en vuelo largo (Kafka) deja pisar `attempts` o `published_at` escritos por otro. El desenlace va ahora con `updateFirst`/`findAndModify` por `_id`, como en los otros tres; OR1 y OR2 en `store-check` documental, y `--sabotage=relay-save-row` cae en OR1, OR2 y RW-3 (la copia rancia pisa también el backoff programado). HECHO.
- **G97** (go): la nota de identidad del listener dice «se resuelve 1:1» ignorando `resolvedBy`. La frase pasa a keel-core (`publisherResolvedByNote`) con el finder de credencial de go. HECHO.
- **G98** (los cuatro): Reply-To fijo; el campo del mensaje decía «o null para responder al remitente» y el adaptador lo ignora. La nota del handler y el comentario del campo lo dicen (`fixedReplyToNote`, `fixedReplyToFieldClause` en `mail-message.js`). HECHO.
- **G99** (go): `klauspost/compress` fijado con documental aunque Kafka pide otra versión; tidy lo mueve y la huella lo cuenta. Sin el pin con Kafka (`pinsFor`). HECHO.
- **G100** (go): los `<raíz>_queries.go` son del agente pero no llevaban `TODO (agente)`, así que la auditoría los juzgaba como ampliables y un relleno de la interfaz vacía salía «reformado». Llevan el marcador. HECHO.

Decisiones pendientes del usuario:
- **`templateId` en FL-TPL-001** (fixtures `notification-mailer{,-mongo}` y la sonda): el escenario dice «ninguno más» y la doctrina de G48 pone el id de la raíz en toda hija. Lo coherente es corregir el escenario y recarear; el `@JsonIgnore` del agente de spring es el parche equivocado.
- Candidatos sin G: la nota `naturalKeyConflict` de keel-spring («repórtalo como designGap») cuando el diseño ya decidió; la interna sin `dispatches` cableada a mano (¿aviso para una interna huérfana?); las pruebas que esperan con `sleep` en vez de `fireTimer` para afirmar una ausencia; el envío parcial que cuenta como `sent`.

De paso, `store-check` de keel-spring sobre `stock-reservation` estaba en rojo desde la DSL 2.33: las propiedades del cronómetro (los parámetros del servicio con su valor de despliegue) pisaban el umbral del barrido enlazado a un parámetro (`propiedadesDelBarrido`). Redes del lote `20261209-2306` en verde: los cinco `test`, las cuatro de tipos y `store-check` entero.

Control: la sonda CORTA `mailer-guard-mongo` (keel-probes `c806bc3`, 15 escenarios de 23, 13/13), con la misma matriz.

**Control** (lote `mailer-guard-mongo-20261209-2328`, generadores en `c16d7a07`, sonda corta de 15 escenarios): G93-G100 se sostienen en las cuatro. La matriz no sale limpia por el hueco del DISEÑO de `templateId` (spring 13/15, nest 14/15 y go 12/15 se detienen con `culprit: design`; dotnet 15/15 quitándolo, declarado). Registro en `docs/corridas/2026-12-10-mailer-guard-mongo-<tech>-<variante>-control.md`.

Huecos nuevos del generador:
- **G101** (spring): la nota `naturalKeyConflict` manda reportar como designGap la clave natural sin error declarado, contra la puerta y `PersistenceErrors`. Ahora nombra el canónico de la constraint (`constraintErrors`). HECHO.
- **G102** (los cuatro): el TTL de la idempotencia de petición acaba como literal en el handler; build da el scope y no el TTL. El comando da la ventana (`idempotencyTtlSeconds()` / `IdempotencyTtlSeconds()` / `IdempotencyTTLSeconds()`) y la nota la cita. HECHO.
- **G103** (los cuatro, GRAVE): la clave de la caché de plantillas del renderizador se documenta como «clave y versión», sin la aplicación: fuga de plantillas entre inquilinos en go. El puerto de los cuatro dice que identifica la VERSIÓN con su inquilino (`TEMPLATE_CACHE_KEY_IDENTITY`), y las cuatro skills de correo también. HECHO.
- **G104** (los cuatro): `docs/openapi.yaml` pierde las cotas de un value object compuesto. El esquema del value object sale con sus reglas (`openapi.js`). HECHO.

**Para retomar:**
1. `templateId` decidido (el usuario, 2026-12-10): FL-TPL-001 afirma `templateId: <t1>` en cada variable, como manda `use-cases.md` y emiten los cuatro desde G48. Corregido en las dos sondas y en el par del MVP, con careo acotado de FL-TPL-001/010/012 por el agente de careo en contexto limpio (sin hallazgos) y resello con `sealAfter` (`d0fbf597`, keel-probes `4b6bf84`). De paso, `nets.js` no registraba en `estado.json` los verdes de las redes de tipos de keel-dotnet y keel-go (`54368925`).
2. **Control de G101-G104** (lote `mailer-guard-mongo-20261210-0153`, generadores en `d0fbf597`): **4×15/15 OK**, `audit` sin nada sin declarar, G93-G104 se sostienen en los cuatro y el `templateId` ya no para ninguna corrida. Registro en `docs/corridas/2026-12-10-mailer-guard-mongo-<tech>-<variante>-control-2.md`. Huecos nuevos del generador, los dos menores y los dos HECHOS:
   - **G105** (keel-go, cosmético): la nota del Reply-To fijo iba pegada a la frase anterior. HECHO (commit de G105; la paridad de los cuatro mira la línea sin aplanar).
   - **G106** (los cuatro, en lo neutral): la factory de una entidad interna pedía «aplicar los invariantes» que ya comprueba la guarda de su raíz (G78 en las hijas). HECHO (`7b479bcf`: la hija hereda `guardsInvariants`; suites de los cinco paquetes en verde).
   Huecos del generador por corrida: 2 → 1 → 0,5 (dos menores en cuatro corridas).
3. **Hueco de la sonda, HECHO (2026-12-10).** Al recortarla quedaron citados cinco escenarios sin bloque (FL-APP-001-B, FL-TPL-003, FL-TPL-011, FL-EVT-002 y FL-EVT-003). Lo caza ahora `CHK-SCEN-DANGLING-REF`, un aviso de incoherencia: cita en la prosa un `FL-` que ningún bloque define (la matriz ya tenía `CHK-SCEN-MATRIX-DANGLING-FL`). Tiene su mutación, `M-SCEN-DANGLING-REF`. En el corpus solo destapó una remisión más, la futura `FL-QUA-001-D` de asset-vault, reescrita sin id. La sonda queda limpia: se quitan las remisiones, la nota del reintento pasajero pasa a «Lo que no tiene escenario», y se resellan FL-APP-001, FL-TPL-001, FL-TPL-010 y FL-EVT-001 con `sealAfter`, porque ningún Given, When ni Then cambió. También se borran los ocho sellos huérfanos. Queda 13/13 y sin avisos. El sello huérfano no tiene aviso: el careo lo ignora y no engaña a nadie.
4. Candidatos sin G, para arbitrar:
   - **G107, HECHO (`309cab25`)**: la precedencia entre dos unicidades. La nota de `registerApplication` decía «no hace falta comprobarlo antes» a las dos constraints, y la regla exige que gane APPLICATION_ALREADY_EXISTS. Cuál salta primero lo decide el motor, y la traducción solo ve la que saltó. Lo comprobaron antes por su cuenta los agentes de spring y go, en dos corridas seguidas. Ahora la nota de cada constraint nombra a las rivales del mismo guardado (`producedErrors`, en lo neutral). Si una regla de la operación cita alguno de sus códigos, manda comprobar antes, con la consulta del puerto, los que deben ganar; si no, lo deja al orden del diseño, sea una regla o el «Orden de evaluación» del escenario. Paridad en los cuatro, en `guarded-error-note-parity.test.js`; sin el arreglo cae en los cuatro.
   - El envío parcial cuenta como `sent` (doctrina de la nota y no del diseño).
   - La aplicación dada de baja en la vía de evento (inalcanzable hoy).
   - `fireTimer` fuera de la tabla de helpers.
   - El truncado del asunto en puntos de código frente a la prosa UTF-16.
   - FL-OBX-001 paso 3 («el canal no recibió nada» con el broker parado).
   - El designGap indebido de nest: leyó `gaps.yaml` con `head` (¿la skill debería decir que se busca por `unit`?).
5. **Control de G105-G107** (lote `mailer-guard-mongo-20261210-0619`, generadores en `08f0a124`): **4×15/15 OK**, `audit` sin nada sin declarar, 0 huecos del generador en lo reescrito. G105, G106 y G107 se sostienen, y ningún agente busca los escenarios recortados. Registro en `docs/corridas/2026-12-10-mailer-guard-mongo-<tech>-<variante>-control-3.md`. Candidatos nuevos, todos de notas o del entorno:
   - **G108, HECHO (`5b5ef5cd`)** (los cuatro, en lo neutral): la nota de G107 era simétrica; la constraint que pierde también decía «comprueba ANTES», y los cuatro comprobaban las dos (N+1). Si la regla cita a una sola de las rivales, esa gana: su nota manda comprobarla antes y la de las demás dice que no hace falta. Paridad en los cuatro; sin la ganadora, cae en los cuatro.
   - **G109, HECHO (`9dbca8f0`)** (los cuatro; keel-spring decía lo mismo con otras palabras): la nota de idempotencia por cabecera decía «reclama primero» y, en la frase siguiente, «con Save al final», el orden antiguo. La razón es ahora `IDEMPOTENCY_CLAIM_FIRST_REASON` (`keel-core/gen/race-notes.js`). Paridad en los cuatro; con la frase vieja en keel-go cae solo su caso.
   - **Entorno de spring documental, HECHO (`1699e31f`, `1ca732fa`)**: `contextLoads` fallaba por dos motivos. El proxy del sandbox corta la descarga de fastdl.mongodb.org, y además el sandbox es Debian 13, que flapdoodle 4.33 no conoce: pide el binario de Debian 11, que necesita OpenSSL 1.1. Ahora `cloud-runs.js` baja una vez el binario de Debian 12 (OpenSSL 3), verificado contra el sha256 publicado, y `provision-sandbox.sh` lo deja en la ruta de la caché que pide flapdoodle (`lib/embedded-mongo.js`). Medido en un sandbox nuevo: `./gradlew test` en verde. El javadoc de `<App>Tests` dice en documental que la primera ejecución descarga el mongod. **Debian 13, HECHO**: flapdoodle 4.33.0 ya es la última versión del adaptador de Spring Boot 4, y la regla que decide el binario por cada Debian es la misma en la 5.0.0 del núcleo; lo que decide es la versión del servidor. Con 7.0.4, Debian 13 caía al binario de Debian 11 (OpenSSL 1.1); keel-spring fija ahora `EMBEDDED_MONGO_VERSION` 7.0.34, la última de la rama de la imagen `mongo:7`, y con ella flapdoodle pide el binario de Debian 12. Medido: `./gradlew test` en verde en un sandbox (Debian 13) y en Windows; la 7.0.34 está publicada también para macOS y Ubuntu. Ya sin el apaño de colocar un binario de otra distribución en el sandbox.
   - **NU1903, HECHO (`c4f84e5e`)**: `Microsoft.Bcl.Cryptography`, transitiva de `Microsoft.IdentityModel.Tokens` (capa security), queda fijada en 10.0.16. El aviso es GHSA-jhxf-6qff-p2jg (CVE-2026-128145, alta, publicado el 2026-12-10, afecta hasta la 10.0.15), y ni IdentityModel 8.25.0 pide la corregida. El aviso alcanza también al runtime y a `System.Text.Json`, pero esos los pone el framework: `deploy/` usa `aspnet:10.0` y el sandbox instala el canal más nuevo. `cs-check --fixtures` en verde sobre todo el corpus. Pendiente del usuario: el runtime 10.0.15 de su máquina.
   - **Diseño o puerta, DECIDIDO por el usuario (2026-12-10)** y aplicado en el par del MVP, en `mailer-guard-mongo` y en la sonda `notification-mailer-mongo` (YAML y `DESIGN.md`, sin tocar escenarios):
     - **Envío parcial**: decide el destinatario principal. Si el relay lo acepta, `sent` aunque rebote alguna copia; si lo rechaza, `failed` aunque salga alguna copia. Es una regla de `sendAcceptedNotification`. Con ello, **G110** (los cuatro, en lo neutral): la nota del parcial decidía el desenlace («SALIÓ para alguien: no lo trates como no salió»); ahora es `PARTIAL_DELIVERY_CLAUSE` (`keel-core/gen/mail-message.js`), que remite a las reglas. También se retocan las cuatro skills de correo y el comentario de `Partial()`. Paridad en los cuatro; con la nota vieja en keel-nest cae solo su caso.
     - **Nombre de variable y asunto**: `name` con el patrón de identificador de `MARKER_NAME_CLASS`, en la declaración, el valor y la entidad; `subject` no en blanco, en la entidad y en la entrada de `registerTemplate`.
     - **Fallo antes de entregar al relay**: la operación falla y el envío se queda en `sending`, visible por `sendingSince`; ni `failed` ni vuelta a `queued`. La vuelta a `queued` queda como mejora futura con su propia sonda, porque toca la forma de la guarda.
     - **La puerta**: la clase 17 de `gap-analysis.md` pregunta ahora por el envío parcial y por el fallo antes de enviar.
   - **Duración, ARREGLO HECHO (`3b3fdc79`), falta medirlo**: 45-61 min de pared por 11-29 de agente. La suite tarda 620-1000 s por pasada, casi todo en esperas. Hay dos causas. (1) Los agentes de pruebas de los cuatro esperaban al cron del barrido, que corre cada minuto, en vez de adelantarlo (nest con un `sleep(75_000)`). (2) Aun con `fireTimer`, el sondeador del cronómetro dormía hasta 30 s en `local`. Ahora `timer.max-sleep-ms` vale 1 s en `local` (keel-core; nest y go escribían el default en todos los perfiles), y las convenciones de pruebas de los cuatro mandan adelantar el barrido con `fireTimer("schedule:<operación>")`. No cubre FL-CLU-001 (réplicas) ni las ventanas de `holdsFor`. Se mide en el próximo control comparando los tiempos por escenario con el lote `mailer-guard-mongo-20261210-0619`.
6. **Control final** (lote `mailer-guard-mongo-20261210-0843`, generadores en `53b736d5`): **4×15/15 OK**, `audit` sin nada sin declarar. Registro en `docs/corridas/2026-12-10-mailer-guard-mongo-<tech>-<variante>-control-4.md`. Se sostienen:
   - G107-G110 (spring aún comprueba también las credenciales, sin daño);
   - las tres decisiones de diseño, que los cuatro aplican igual;
   - `contextLoads` de spring en verde, con el agente de calidad en OK;
   - dotnet sin avisos.
   Las esperas: de pared, de 43-61 min a 12-43; la suite, de 624-2150 s por pasada a 184-740. Un hueco nuevo del generador en cuatro corridas:
   - **G111** (keel-go, en una nota y en su skill de correo): manda renderizar el asunto, que el diseño congela al aceptar. El agente lo rodeó tras un rojo de FL-NTF-001, sin declararlo.
   Para arbitrar:
   - **Esperas que quedan:** `assertNoMailTo` duerme fijo 75 s (el cron más 15) en nest y go. FL-CLU-001 dice «durante 3 minutos» y «corre en todas las réplicas» (es una por tick). nest no usó `fireTimer`: los agentes de pruebas de los cuatro no lo nombran, solo la convención.
   - **Candidatos:** que la nota de una precondición cubierta por `transitionTo` lo diga (spring declaró un designGap falso); y la aplicación dada de baja por la vía de evento, que acaba en la cola de descarte (repetido en dotnet y go, inalcanzable hoy).
7. **G111 y las esperas, HECHOS y medidos.** G111 en `6c9e177e`; `assertNoMailTo` con adelanto de barridos y los agentes de pruebas con `fireTimer` en `aa856b2f`; FL-CLU-001 reescrito en `6618b94f`; redes de tipos en verde sobre `6618b94f`. El control (lote `mailer-guard-mongo-20261210-1013`) da **4×15/15 OK**, 0 huecos del generador, del diseño y de la puerta en las cuatro corridas. Registro en `docs/corridas/2026-12-10-mailer-guard-mongo-<tech>-<variante>-control-5.md`.
   - **Duración de pared del agente:** spring 18 min, nest 22, dotnet 16 y go 14. En el primer control eran 43, 61, 47 y 44. El ciclo de esta sonda queda cerrado: el último G nuevo (G111) se confirmó y no salió ninguno más.
   - **Candidatos, sin G (para arbitrar):**
     - Que `awaitMailTo` adelante los barridos como `assertNoMailTo` (FL-NTF-001-B, 47 s en dotnet); falta además un ayudante de «exactamente N correos» (go lo reimplementa).
     - Una puerta que exija una aserción por paso del «Orden de evaluación»: spring se saltó el paso 2 de FL-TPL-010 por una mala lectura, y la matriz salió al 100 %.
     - Reformular el Then de FL-OBX-001 paso 3, que se repite en varias corridas.
     - El aislamiento por aplicación de las lecturas, solo en prosa y sin puerta que lo vigile.
     - La cota `maxLength`: runas en keel-go frente a UTF-16 en keel-spring.
     - `MaxVersionBy`, escrita a mano en tres generadores.
     - Lo que queda de las esperas: el ciclo del broker (LocalStack), los 17 s de `abandonOutboxEvent` con Kafka y los sleeps fijos de los agentes.
8. **`awaitMailTo` adelanta los barridos, HECHO (`a7b2f72e`)**: con cronómetro adelanta los barridos cada 5 s mientras espera (y `lastMailTo` con él), con los mismos `kinds` que `assertNoMailTo`. Hay una prueba de paridad en los cuatro (sin el adelanto caen los doce casos), y `unit` y las cuatro redes de tipos están en verde sobre `a7b2f72e`. Falta medirlo en una corrida.
9. **Siguiente sonda.** `deadline` no hacía falta: `stock-reservation` ya lo ejercitaba (FL-EXP-001 y FL-EXP-001-B) y solo faltaba declararlo en su `probe.yaml` (keel-probes `7afa623`). Quedan 23 de 35 mecanismos con sonda. El siguiente de negocio era `read-scope`. Los sujetos de `read-scope-designs.js` resultaron ser variantes de fixtures grandes, así que el usuario eligió un diseño mínimo desde cero: **`case-files`** (keel-probes `dc46864`). Tiene dos raíces, `Office` y `CaseFile`, y un alcance por el claim `offices` sobre `CaseFile.office → Office.code`, con `reads` y `readMiss: not-found`, `registry-admin` exento y el alta acotada en el handler (`CASE_OUT_OF_SCOPE`). Son 13 escenarios y 4 operaciones, sin mensajería ni storage. Queda 13/13: la revisión y los huecos los escribió el diseñador, y el careo lo hizo keel-flow-review en contexto limpio en dos pasadas (un hallazgo, resuelto en el escenario). `check` sin avisos de traducción en los cuatro, y `--setup-only` de la matriz (spring y dotnet en PostgreSQL, nest y go en MySQL, Keycloak) listo en los cuatro. Quedan 24 de 35 mecanismos con sonda.
10. **Tanda de `case-files`** (lote `case-files-20261210-1123`, generadores en `52411246`): **4×13/13 OK** en unos 6 min de pared por corrida, con unos 20 k tokens de salida cada una; `audit` sin nada sin declarar; 0 huecos del generador en el código y 0 del diseño. La lectura acotada la hace bien el adaptador en los cuatro: ficha y listado con su total; la ficha ajena y la inexistente, mismo 404 y mismo camino; sin claim, la página vacía. Las pruebas usan dos llamantes. Registro en `docs/corridas/2026-12-10-case-files-<tech>-<motor>.md`. Candidatos, todos en notas o comentarios:
   - **G112** (los cuatro): la coletilla «En un listado, filtra … con un finder acotado que escribes tú» de la nota del alcance sale también en comandos y en lecturas con `reads`.
   - **G113** (keel-go): el comentario del campo `callerScope` la repite en todos los handlers, también en `getCase`/`listCases`.
   - **G114** (keel-core): `finderNote` deja la enumeración vacía en un listado acotado sin `filter`; en go nombra `msg` donde la variable es `query`.
   - **G115** (keel-core): `test-credentials.env` promete un cliente máquina `keel-scoped-resource` que no se crea.
   **G112-G115, HECHOS (`a8ef043c`)**: la cola del listado solo en una query que lista (`scopingListTail`), «Exentos» dice que `covers` ya los admite, el comentario del campo de Go en las lecturas acotadas dice que acota el adaptador, `finderNote` sin enumeración vacía y la llamada de Go con `query`/`cmd`, y el comentario del cliente máquina solo si existe (`scopedResourceIsClient`). Paridad en los cuatro sobre asset-vault mutado (los sabotajes de G112 y G114 caen en sus cuatro casos); `unit` en verde en la nube.
11. **Sonda `policy-drafts`** (escritura condicional, DSL 2.25; keel-probes `5fb98b0`), desde cero: una raíz `Draft` con bloqueo optimista y `conditionalWrites: required` en la edición (PUT) y el borrado (DELETE). 12 escenarios: la actualización perdida (412), la cabecera que falta (428), `*`, el ETag débil, la lista, el orden 404 antes que 412 y 428 antes que 400, y el borrado condicional. Queda 13/13, con el careo de keel-flow-review en dos pasadas (tres hallazgos resueltos en los escenarios; uno destapó que el alta no da ETag). `check` «Factible, sin avisos» en los cuatro, y `--setup-only` listo (spring y dotnet en MySQL, nest y go en PostgreSQL). Hay 25 de 35 mecanismos con sonda.
12. **Tanda de `policy-drafts`** (lote `policy-drafts-20261210-1202`, generadores en `cdba6611`): **4×12/12 OK** en 3-4 min por corrida, con unos 17 k tokens de salida; `audit` sin nada sin declarar. La escritura condicional la hace build en los cuatro y el contrato se cumple entero. Registro en `docs/corridas/2026-12-10-policy-drafts-<tech>-<motor>.md`.
   - **G116, candidato del generador, PARA DECIDIR**: el borrado condicional no es atómico. `loadExpecting` compara y el borrado no lleva la versión: en keel-go y keel-nest siempre, y en keel-dotnet con PostgreSQL (READ COMMITTED). En keel-spring probablemente no. Ningún escenario lo ve y CW-5 solo mide el `save`. El arreglo es un borrado que lleve la versión esperada (`WHERE lock_version = ?`, 0 filas → 409) y un caso CW del borrado con su sabotaje en las redes de los cuatro.
   **G116, HECHO (`b11ccbd9`, redes en `ecd14b97` y `a3faec8b`)**: toda raíz que borra una escritura condicional (`conditionalDeleteRoots`, un DELETE cuyo último parámetro de ruta es su id) gana `deleteLoaded`. Primero hace una valla, que sube la versión solo si sigue siendo la cargada y bloquea la fila; después, el `deleteById` de siempre en la misma transacción, así que el borrado lógico y el historial no cambian. La nota del handler y el gate (`check_delete`) lo exigen, y lo dicen los agentes de código. CW-13 en verde en los cuatro: keel-go y keel-dotnet en PostgreSQL, MySQL y MongoDB; keel-nest en PostgreSQL, MySQL y MongoDB (este en local: el doc-check de keel-nest se para al arrancar en el sandbox); keel-spring en la cadena entera de `precondition-check`. `--sabotage=cw-delete-unversioned` cae en exactamente CW-13 en las ocho variantes; los de keel-spring van en local, porque el script de npm encadena cuatro órdenes y los argumentos solo llegan a la última. La paridad sin base está en `keel-go/test/conditional-delete-parity.test.js`.
   - Medido de paso: keel-spring relacional NO estaba expuesto, porque `deleteById` borra la fila gestionada que cargó `loadExpecting`, con su `@Version`; su sabotaje es un borrado en bloque.
   - CW-5 de keel-spring sobre MongoDB llevaba en rojo desde el 2026-11-30: el save que abre su transacción traduce al 409 del diseño y la sonda solo aceptaba la excepción de Spring. Arreglado en la sonda.
   - Pendiente aparte: el doc-check de keel-nest no arranca en un sandbox de la nube.
13. **Control de `policy-drafts`** (lote `policy-drafts-20261210-1315`, generadores en `1fdf688a`): **4×OK** en los 12 escenarios declarados, con unos 17 k tokens de salida por corrida y `audit` sin nada sin declarar. G116 se confirma en las cuatro corridas: el agente borra con `deleteLoaded` y el gate lo ve. Ningún hueco nuevo en el código emitido. Registro en `docs/corridas/2026-12-10-policy-drafts-<tech>-<motor>-control.md`.
   - **G117, candidato del arnés, PARA DECIDIR**: `score-scenarios.sh` acepta ids inventados con el sufijo de un id declarado (`FL-DRF-001-V`, que el agente de nest puso a sus casos de rechazo 400) y cuenta testcases en vez de ids distintos. Por eso nest da 29 donde el diseño declara 12. El veredicto no cambia, pero el número miente. La pertenencia está en `keel-core/gen/junit-scoring.js`, el recuento en el `integration-tests.js` de los cuatro, y la convención no dice con qué id van los casos de rechazo.
   **G117, HECHO (`1297b16c`, redes en `0b6a91c2`)**: el `RESULTADO` de `score-scenarios.sh` cuenta escenarios DECLARADOS, no pruebas. Lo hace `SCENARIO_COUNTS` (neutral, en `keel-core/gen/junit-scoring.js`), que usan los cuatro. Cada fila va al id declarado más largo que la contiene (`FL-DRF-002-B` no es de `FL-DRF-002`), y un escenario sale en FALLO si falla cualquiera de sus pruebas. Las prolongaciones siguen pudiendo tumbar su escenario; ya no suman. La pertenencia por prefijo se queda: es deliberada. La miden 4 casos de `keel-core/test/junit-scoring.test.js` que ejecutan el bash, falsados con «contar filas» (caen 2) y «el primer id que casa» (caen 3). El `harness-check` de keel-nest, keel-dotnet y keel-go afirma el recuento nuevo contra la `infra/` real, y sale en verde. La convención de pruebas no se tocó.
14. **Sonda `title-search`** (búsqueda, DSL 2.32; keel-probes `768f5db`), desde cero. Un catálogo de títulos con una sola búsqueda paginada:
   - búsqueda libre sin mayúsculas ni acentos sobre nombre, autor y resumen;
   - `statuses` con `op: in`, repetido y con comas (la lista vacía es 400);
   - `notSeries` con `op: ne`, donde un título sin colección sale;
   - `maxPrice`;
   - `sortable` por punto de código («Árboles» detrás de «Zalacaín»);
   - la página fuera de rango;
   - un `catalogCode` único con `compare: ignore-case`.
   Son 15 escenarios. Queda 13/13, con el careo limpio en la primera pasada, y `check` sale sin avisos en los cuatro. `--setup-only` listo, con spring y dotnet en PostgreSQL y nest y go en MySQL. Hay 28 de 35 mecanismos con sonda (entran `search`, `finder-in-ne` y `folded-text`).
15. **Tanda de `title-search`** (lote `title-search-20261210-1438`, generadores en `59a80e1a`): **4×15/15 OK**, con 2-4 min por corrida y unos 15 k tokens de salida; `audit` sin nada sin declarar. La búsqueda la hace build en los cuatro y los handlers solo llaman al finder. El contrato se cumple en lo emitido, y las pruebas afirman el orden exacto. Registro en `docs/corridas/2026-12-10-title-search-<tech>-<motor>.md`.
   - **G118, candidato (keel-nest)**: la nota del handler de un `op: in` propone `statuses: query.statuses`, que no compila (lista `readonly` contra el puerto mutable). El agente lo rodeó con una copia.
   - **G119, candidato (keel-core y los cuatro, MySQL), PARA DECIDIR**: un filtro de texto exacto (`eq`/`ne`/`in` con `compare: exact`) sobre una columna ni única ni ordenable se queda con `utf8mb4_0900_ai_ci`, que pliega mayúsculas y acentos. `notSeries=naturaleza` excluiría «Naturaleza». `collectEntities` solo da la collation sensible a lo único y exacto. Hace falta un escenario o un caso FS que lo pida (hoy ninguno lo hace), y la misma decisión para la sombra de `compare: ignore-case`.
   - Menor: keel-dotnet y keel-go no emiten la conversión de `Page` a `PagedResponse`.
   **G119, HECHO (`c14fd39c`, redes en `72b5df7d`)**: la collation binaria la decide `binaryTextColumns` (neutral, en `keel-core/gen/pagination.js`). Se la lleva toda columna de texto que se ordena, que compara un filtro exacto o que es la sombra plegada de un campo. Los cuatro la leen donde ya leían la del orden, y ningún emisor cambió. De paso se cierra el hallazgo de las sombras de `compare: ignore-case`, que en MySQL perdían los acentos. `EVOLUTION.md` avisa de cada columna con su motivo. Lo mide FS-12 (`notNotes=roble` deja dentro «Roble»), en los cuatro sobre PostgreSQL, MySQL y MongoDB. `--sabotage=filter-collation` cae en exactamente FS-12, y solo en MySQL; la comparación del catálogo contra el diseño la ve también. El `db-check` completo de keel-nest, keel-dotnet y keel-go sale en verde, y `finder-check`, `mapping-check` e `index-check` de keel-spring también, igual que la red de tipos de los cuatro.
   - Medido de paso: las sondas de los mailer llevaban en rojo desde las decisiones de G110 (`944da6bf`), sin que ninguna red completa pasara por ellas. La página de hijas fijaba el `name` de `TemplateVariable` con guion, y el guardado rastreado de keel-dotnet comparaba dos muestras del `subject` que salían iguales. Ya están arregladas.
   **G118, HECHO (`98360a75`)**: el campo de lista del filtro de un finder de keel-nest es `readonly`, como en el mensaje, así que la llamada que dicta la nota compila tal cual. El adaptador pasa a `In` una copia. Lo mide `keel-nest/test/finder-note-compiles.test.js`, que compila en strict, con el compilador real y en memoria, la llamada exacta de la nota contra el mensaje y el puerto emitidos. Falsado: con el puerto mutable cae con el error de `readonly` que rodeó el agente. `ts-check`, las pruebas y la sonda de búsqueda (en verde y con `finder-in`) salen en verde en la nube.
16. **Control de `title-search`** (lote `title-search-20261210-1559`, generadores en `b96ce140`, sonda `9b06948` con el escenario nuevo FL-TTL-001-N): **4×16/16 OK**, `audit` sin nada sin declarar y **0 huecos nuevos**. G118 queda confirmado: el agente de nest pasa `statuses: query.statuses` sin copia. G119 también: `series` y las sombras llevan la collation binaria en lo emitido de los cuatro, y FL-TTL-001-N sale en verde también en MySQL. **Ciclo de `title-search` cerrado.** Registro en `docs/corridas/2026-12-10-title-search-<tech>-<motor>-control.md`.
17. **Sonda `purchase-orders`** (derivados, DSL 2.31; keel-probes `06160fd`), desde cero. Un pedido de compra con líneas (cantidades con decimales) cuyo `total` (`sum: lines.unitPrice, times: quantity`) y `lineCount` (`count: lines`) deriva el agregado. Sus 12 escenarios cubren:
   - el redondeo HALF_UP (`0.25 × 0.500` es `0.13`);
   - un solo redondeo al final (dos líneas así suman `0.25`, no `0.26`);
   - el cliente que manda un `total`, que se ignora;
   - el check `total ≤ creditLimit` sobre el derivado, que no guarda la línea que lo pasa y acepta justo en el límite;
   - filtrar y ordenar por el total guardado.
   Queda 13/13, con el careo limpio en la primera pasada, y `check` sale sin avisos en los cuatro. `--setup-only` listo, con spring y dotnet en MySQL y nest y go en PostgreSQL. Hay 29 de 35 mecanismos con sonda.
19. **Tanda de `purchase-orders`** (lote `purchase-orders-20261210-1636`, generadores en `3f6819a4`): **4×12/12 OK**, con `audit` sin nada sin declarar. El derivado lo calcula build en los cuatro y los handlers no lo tocan. Registro en `docs/corridas/2026-12-10-purchase-orders-<tech>-<motor>.md`.
   - **G120, candidato (keel-spring), PARA ARREGLAR**: un check sobre un derivado compara el campo guardado (que no se actualiza tras cambiar las hijas) en vez del derivado recalculado. El agente lo rodeó dentro de `ensureInvariants()` y no lo declaró. Falta un vector IC con un check sobre un derivado en `catalog-invariants`.
   **G120, HECHO (`63f0040a`, redes en `55a306d7`)**: en keel-spring, `memberOf` de `src/scaffold/entity-checks.js` lee el getter de un derivado estructurado (`computedSpec`), como la referencia y los otros tres. Lo mide IC-12 en `catalog-invariants`: un check `printTotal ≤ 1000` en activo, con el derivado guardado en `0.00` en el estado base de los vectores (el mismo en las cuatro redes); las imágenes suman 1200 (rechaza) o 800 (pasa). `ic-derived-stored` cae en exactamente IC-12 en keel-spring y keel-nest, en relacional y documental, y en la referencia de keel-core. En keel-dotnet y keel-go no tiene forma: la entidad no guarda el derivado. IC-12 sale en verde en los cuatro, igual que la red de tipos y las pruebas.
   - **G121, HECHO (`audit`)**: un archivo con TODO se daba por «con hueco» sin mirar si el agente había reformado otro método de build del mismo archivo. Familia de G54. Ahora `keepsBuildOutsideHoles` (`keel-spring/src/lib/corrida-metrics.js`) exige que se conserven literalmente los cuerpos de build sin hueco. Un hueco es el cuerpo que lleva la nota o el miembro que va justo detrás de una nota a nivel de tipo. Los constructores son cableado y quedan exentos: el agente les inyecta otro puerto (`constructor(`, `func New…`, o el nombre del tipo en Java y C#). Con el generador de la corrida, `PurchaseOrder.java` de purchase-orders-spring sale reformado y sin declarar. Sobre las 116 corridas guardadas no cambia nada: sin la exención de los constructores, 13 se ponían en rojo por error. Pruebas en los cuatro lenguajes en `test/corrida-metrics.test.js`.
   - **G122, HECHO (keel-nest, `158c3bad`)**: el `Decimal` emitido (`src/scaffold/wire.js`) heredaba la precisión de `decimal.js` (20 dígitos significativos) y redondeaba cada producto y cada suma parcial. Un total de 17 dígitos enteros salía con doble redondeo (`…000.0049` → `…000.005` → `.01`). Ahora se construye con `DecimalJs.clone({ precision: 1000 })`. Lo mide un vector nuevo de CP-2 en `catalog-invariants`, de diecisiete dígitos enteros y compartido por los cuatro. El sabotaje `cp-intermediate-precision` cae en exactamente CP-2 en la referencia de keel-core y en el `db-check`/`doc-check` de keel-nest. La prueba unitaria de keel-nest lo ve sin base. Red de tipos, pruebas e invariantes de los cuatro en verde (lote 20261210-1749).
   **Control de purchase-orders (lote 20261210-1809, 4×12/12):** G120 y G122 confirmados en lo emitido y sin rodear; ningún sellado ni reformado sin declarar. Destapó uno nuevo:
   - **G123, HECHO (keel-go, `c1188347` y `31654253`)**: `govulncheck` daba KO y la corrida paraba sin commit. Dos arreglos:
     - `GO_TOOLCHAIN` pasa a go1.27.5 (go.mod e imagen de `deploy/`), junto con `GO_VERSION` de los sandboxes. `test/toolchain.test.js` ata las dos versiones. go1.27.4 traía 4 vulnerabilidades alcanzables de la biblioteca estándar.
     - Con telemetría quedaba GO-2026-7051 en el `golang.org/x/net` v0.61.0 que trae OpenTelemetry (lo vio el `go-check` completo; `--fixtures` no pasa `govulncheck`). Se fija a v0.64.0 (`TELEMETRY_PINS`), del 2026-12-08: es la única que lo corrige, con la misma excepción a las dos semanas que go1.27.4. Arrastra `x/text` a v0.44.0 y `x/sync` a v0.25.0, para que `tidy` no mueva ningún directo.

     En verde: el `go-check` completo (`govulncheck` limpio en referencia, almacenamiento y telemetría), `go-check --fixtures`, `deploy-check`, `security-check`, `telemetry-check` y las pruebas (lotes 20261210-1822 y -1905).

     **Decidido por el usuario (2026-12-10)**: una vulnerabilidad en lo que fija build no bloquea la corrida. `keel-go-quality` la declara en `generator-gaps.yaml` (`file: go.mod`) y reporta `vulnerabilities: GAP`, que no cuenta para `status`; `go-check` sigue en rojo hasta subir la versión.
   **Ciclo de purchase-orders CERRADO.** La corrida de keel-go, repetida tras G123 (lote 20261210-1941), sale 12/12 con commit, `keel-go-quality` OK y `govulncheck` limpio, con 0 huecos del generador. Las otras tres del control (lote 20261210-1809) ya estaban limpias. Para arbitrar quedan:
   - el `updatedAt` duplicado en `edit`;
   - si `deleteLoaded` responde 409 o 404;
   - los decimales comparados como texto en las pruebas;
   - FL-PO-001-B, que no puede fallar;
   - las columnas de los derivados sin `not null`;
   - la función de página de keel-go;
   - si las sondas cortas declaran que no cubren la validación de entrada.
18. **El doc-check de keel-nest «no arrancaba» en la nube (`fc973089`)**: era el nombre del sandbox. `stampedName` recortaba y dos redes del mismo lote (la de verde y la del sabotaje) quedaban con el mismo nombre. La segunda no se creaba y, al limpiarla, se borraba la primera. Ahora, al recortar, el nombre lleva un resumen del nombre entero.
3. Siguiente sonda: un mecanismo `SIN SONDA` de `probe-coverage.js`, en diseño corto.
2. Opcional: una red en vivo del redespacho de G70 y G73 en `broker-check` (dos escrituras sobre la misma raíz, una sin transición).

   **Decisiones del usuario (2026-12-10), aplicadas:**
   - las vulnerabilidades no bloquean (`438507a8`);
   - párrafo de alcance en los escenarios de las once sondas (`67cbdcee` y keel-probes `976029f`);
   - `NewPagedResponse` en keel-go (`f871be9d`, `go-check --fixtures` en verde).

   **Sonda job-dispatch-telemetry (keel-probes `fe5379d`):** el diseño de job-dispatch-cycles con `telemetry: otel`, que cubre runtime-panel, telemetry-store-spans y timer-telemetry (32 de 35 mecanismos con sonda). Primera tanda (lote 20261210-2015): 4×12/12 con commit, 0 huecos del generador y nada de telemetría tocado; los gates de cardinalidad y de logs salen en verde en los cuatro. Confirma G123 en una corrida real: keel-go resuelve `x/net` v0.64.0 y `govulncheck` sale limpio. Con 0 huecos nuevos, el ciclo se cierra sin control. Dos observaciones, sin G:
   - en keel-dotnet, `TimerPoller` lee el `TimeProvider` y el adaptador y el dominio usan `UtcNow`;
   - la columna «Min» del triage mide solo el último tramo del orquestador, no la corrida entera.

   **Sonda lot-registry (keel-probes `1fa54ed`, 13/13, careo limpio):** unique-collation (33 de 35 con sonda). Un código único sin `compare` (byte a byte), un alias con `compare: ignore-case-accents`, un filtro exacto y el orden por punto de código; los cuatro generadores sobre MySQL. Diseñarla destapó G124 antes de lanzar nada:
   - **G124, HECHO (keel-core, `1c20ad9a`)**: la collation binaria de MySQL era `utf8mb4_bin`, que es PAD SPACE. Medido en mysql:8.0.46: «lote-a » chocaba con «lote-a» en la unicidad, `= 'lote-a'` encontraba también «lote-a » y el orden los empataba. PostgreSQL y MongoDB los distinguen. Ahora es `utf8mb4_0900_bin` (NO PAD); MariaDB conserva la suya, sin medir. Los casos son `TEXT_EQUALITY_CASES` del catálogo y `timer-sql-check` los ejecuta en los dos motores; el sabotaje `collation-pad` cae en `texto-espacio`, `texto-igualdad` y `texto-orden`, solo en MySQL. `orderCollationWork` avisa ahora también de una base desplegada con OTRA collation, y de las columnas únicas (`uniqueCollation`, neutral). La tanda de la sonda sirve de control del arreglo.
   **Primera tanda de lot-registry (lote 20261210-2136):** 4×13/13 sobre MySQL, 0 huecos del generador, y G124 confirmado en los cuatro (FL-LOT-001-D en verde). El clasificador de keel-dotnet destapó uno del método:
   - **G125, HECHO (keel-core, `c144f493`)**: dos unicidades con error nombrado en el mismo guardado y ninguna regla que diga cuál gana. Medido en mysql:8.0 y postgres:16: gana el índice creado primero, y cada ORM los crea en otro orden (Hibernate y goose por declaración, TypeORM y EF por nombre), así que el mismo alta doble respondía LOT_CODE_TAKEN en keel-spring y keel-go y LOT_ALIAS_TAKEN en keel-nest y keel-dotnet. Igualar el orden no es viable (EF ordena por nombre, y los nombres son contrato), así que el arreglo es del diseño: `OBL-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED` (`gen/constraint-precedence.js`, con su mutación), que se cierra con una regla que cite al ganador (la nota G108 manda comprobarlo antes de guardar, la misma en los cuatro) o se acepta en decisions.yaml. Solo la disparan lot-registry (ahora con la regla y FL-LOT-001-G, keel-probes `2471daa`) y conduit (aceptada: el legacy no fija el ganador). La tanda de control mide la precedencia en los cuatro.
   **Control de lot-registry (lote 20261210-2203):** 4×14/14, 0 huecos. G124 y G125 confirmados: los cuatro comprueban el código antes de guardar y responden lo mismo a la doble colisión. **Ciclo de lot-registry CERRADO.** El control dejó uno menor:
   - **G126, HECHO (keel-core, `0658d520`)**: la nota de la ganadora no decía con qué mensaje lanzarla, y cada agente inventaba uno distinto del de la traducción de la constraint. La nota cita ahora el `message` de `constraint-errors` (prueba en `test/produced-errors.test.js`).
   **Cobertura 35 de 35 (keel-probes, 2026-12-10).** harness-db-probes y harness-sql-literals no necesitaban sonda nueva: job-dispatch-cycles (StallInFlight, PutInFlight, InFlightWithoutClock, en PostgreSQL y MySQL), stock-reservation (AgeForReconciliation, HoldFromReconciliation, AbandonOutboxEvent, ExpireIdempotencyKey) y profile-directory (AgeDeletion) ya los ejercitaban en escenarios en verde. Faltaba declararlo en su probe.yaml. Red de tipos y pruebas en verde sobre `0658d520` (G126).
   **PagedResponse en keel-nest y keel-dotnet (`b8e9e278`):** `PagedResponse.of` (estructural en keel-nest) y `PagedResponse<T>.Of` (sobre `Page<T>` en keel-dotnet, solo con repositorios), citadas en la nota del handler de un listado, como `NewPagedResponse` de keel-go. `ts-check` y `cs-check --fixtures` en verde.

   **Para arbitrar (usuario):**
   - de purchase-orders: el `updatedAt` duplicado en `edit`; si `deleteLoaded` responde 409 o 404; los decimales comparados como texto en las pruebas; FL-PO-001-B, que no puede fallar; las columnas de los derivados sin `not null`;
   - de la sonda de telemetría: en keel-dotnet, el sondeador lee el reloj inyectable y el adaptador y el dominio usan `UtcNow`; la columna «Min» del triage solo mide el último tramo del orquestador;
   - de lot-registry: en keel-nest el `SORTABLE` del adaptador admite más campos que el contrato (el borde lo corta).

   **Decisiones del usuario (2026-12-11) sobre lo pendiente de arbitrar:**
   - **G127 (cuatro generadores)**: la carrera de `deleteLoaded` (la fila desaparece entre la carga y el borrado) responde 404, como la petición repetida, y no 409. Con su caso CW y su sabotaje.
   - **G128 (keel-dotnet)**: dominio y adaptador leen el `TimeProvider` del sondeador en vez de `DateTime.UtcNow`.
   - **G129 (cuatro generadores)**: la nota del TODO de la factory no pide fijar los campos que build ya rellena (los agentes repetían `updatedAt` en `edit`).
   - La columna «Min» del triage mide la corrida entera.
   - El `SORTABLE` del adaptador de keel-nest se ciñe al contrato.
   - FL-PO-001-B sale de la sonda purchase-orders (no puede fallar).
   - Se quedan como están: los derivados sin `not null` (sin fallo observable; tocarlo exige un paso de esquema) y los decimales comparados como texto en las pruebas (más estricto que el diseño, sin falsos verdes).

   **Revisado al aplicarlas (2026-12-11):**
   - **G128, NO ES DEFECTO**: la premisa («como keel-spring con su Clock») era falsa. Los cuatro reclaman con el reloj del sistema (`Instant.now()`, `new Date()`, `time.Now()`, `UtcNow`); el reloj inyectable es de los plazos, y con plazos el gate `check-deadlines.sh` ya exige que el handler le pase `timeProvider.GetUtcNow()` al dominio. Cambiar solo keel-dotnet rompería la paridad, y cambiar los cuatro no lo mediría ninguna red. Pendiente de confirmar con el usuario.
   - **El `SORTABLE` de keel-nest, NO SE TOCA**: es paridad a propósito con keel-spring (el adaptador acepta las propiedades de la entidad de persistencia, como la entidad JPA) y el contrato lo hace cumplir el borde (`readSort` con el `sortable` del endpoint, casos SO-*). Ceñirlo rompería el orden por defecto del diseño (`output.sort`) y los órdenes internos.
   - **G129, HECHO (keel-core)**: `factoryDutiesClause` nombra los `generated` que pone build (`buildFilledFields`: el id generado y la auditoría declarada) y dice que un método que edita no los toca.
   - La columna «Min» del triage es ahora de reloj (`agent.start` → `agent.end`, `wallMinutes`); la suma de `duration_ms` daba 1,5 min donde la corrida duró 3,8.
   - FL-PO-001-B fuera de la sonda (keel-probes `3abdd27`), sigue 13/13.
   - **G127, HECHO (`f9d0ec90`)**: `deleteLoaded` devuelve false si la fila ya no está cuando llega la valla. La existencia se pregunta con una lectura que bloquea (`FOR UPDATE`; en keel-dotnet un UPDATE sin la condición de versión, cuya subida deshace el rollback del conflicto). CW-14 en verde y `cw-delete-gone-conflict` cayendo en exactamente CW-14: keel-dotnet y keel-go en PostgreSQL, MySQL y MongoDB (lotes 20261211-0337 y -0352); keel-nest en PostgreSQL y MySQL en la nube y MongoDB en local; keel-spring en local con `precondition-check` en los tres. `cw-delete-unversioned` cae ahora en CW-13 y CW-14 en los cuatro (sin la valla tampoco sabe que la fila se fue). Redes de tipos de los cuatro en verde (lote 20261211-0412) y `npm test` entero en verde.

   **Control de policy-drafts tras G127 y G129 (lote `policy-drafts-20261211-0533`):** 4×12/12, `audit` limpio, huella de 5 o 6 por corrida. G127 y G129 confirmados en los cuatro: cada handler del borrado traduce el `false` de `deleteLoaded` al «no encontrado», y ningún método que edita asigna `updatedAt`. Registro en `docs/corridas/2026-12-11-policy-drafts-<tech>-<motor>-control2.md`. El clasificador de keel-go destapó uno:
   - **G130, HECHO (keel-go)**: con `audit.timestamps: declared`, keel-go escribía `updated_at` con lo que traía la entidad; los otros tres lo estampan al guardar (`@LastModifiedDate`, `orm.updatedAt = now`, `row.UpdatedAt = now`). Lo tapaban los agentes asignando `updatedAt` a mano, justo lo que G129 les pidió dejar de hacer. Ahora el guardado lo estampa en relacional y documental (`declaredStampedTimestamps` de `audit-actor.js`, como la autoría declarada). Sonda `Test<Raíz>_DeclaredUpdatedAtIsStampedOnSave` sobre `mailer-author`/`mailer-mongo-author`, que declaran ahora también las marcas de tiempo; `--sabotage=audit-updated-at` cae en exactamente ella.
   - La frase de G129 se ajustó: «no los decide el agente: al construir llevan el valor inicial que indica build, y la auditoría la vuelve a estampar el adaptador al guardar» (el clasificador de keel-spring vio que «el id al nacer» prometía de más).
   - **Control de G130 (lote `policy-drafts-20261211-0604`, solo keel-go):** 12/12, huella 6 de 154, `audit` limpio, sin hueco nuevo. El adaptador estampa `updated_at` en alta y edición y el agente no asigna `updatedAt` al editar. **Ciclo de policy-drafts CERRADO.** Nota menor sin G: en el alta, `createdAt` (de la factory) y `updatedAt` (del adaptador) difieren en microsegundos, como en keel-nest y keel-dotnet.

   **Comparación de lo que escribe el agente (2026-12-11, sin cuota):** 12 sondas × 4 generadores, leyendo el diff build→agente de cada corrida guardada y contrastando cada asimetría con el generador actual. Muchas ya estaban cerradas (la respuesta paginada, G79, G80, G81, G93-G100, G129, G130). Huecos abiertos con efecto:
   - **G131, HECHO (keel-go, `bac00fea`)**: un `createdAt` declarado que el agente no fijaba se guardaba como 0001-01-01; ahora el alta lo estampa si llega vacío (relacional y documental), como el `??= now` de keel-nest y keel-dotnet. `db-check`/`doc-check` completos en verde, `--sabotage=audit-created-at` cae en exactamente `DeclaredCreatedAtIsStampedWhenEmpty`.
   - **G132, HECHO (keel-spring)**: no había lector de la envoltura de entrada y el agente lo escribía a mano; en stock-reservation un mensaje sin `eventId` se confirmaba y se perdía. Ahora build emite `EventEnvelope.parse(mapper, texto)` y `MessageContractViolation` (un `IllegalArgumentException`, que RabbitMQ y Kafka ya no reintentan) con cualquier suscripción `envelope: keel`, la nota del mensaje lo cita y las skills de los tres brokers lo mandan usar. Red nueva: `npm run envelope-check` (JDK, sin contenedores) ejecuta la prueba emitida `EventEnvelopeParseTest`; `--sabotage=event-id-optional|not-retryable` caen. `compile-check --subjects` en verde.
   - **Pendiente, incremento propio**: el reintento del conflicto de versión en los listeners lo piden las skills de los cuatro y cada agente lo hace o no (4 de 4 en stock-reservation, 1 de 4 en mailer-guard-mongo); lo coherente es que lo haga build, en lo neutral.
   - **Menores, sin efecto en el servidor** (para una tanda): la nota del listener no menciona la aplicación «dada de baja»; build cuenta puntos de código y tres agentes truncaron en UTF-16; la sección de despliegue del README solo la emite keel-spring; faltan `dbSql` en el arnés de keel-spring (PostgreSQL y MySQL) y un lector de campo JSON en el de keel-go; la nota del ayudante de página no llega a los handlers de historial.

   **Control de stock-reservation tras G131 y G132 (lote `stock-reservation-20261211-0652`):** spring, nest y go 23/23 con `audit` limpio; dotnet detenido a mano a los ~66 min (7 de 9 pasadas KO por 3 omitidos de arranque, la última 30/30). G131 y G132 confirmados. Registro en `docs/corridas/2026-12-11-stock-reservation-<tech>-<variante>-control5.md`.
   - **G133, HECHO (keel-spring)**: los helpers `deliver<Evento>` del arnés emitían la envoltura con solo `eventId` y `eventType`; el lector de G132 la rechazaba y el agente parcheó `AbstractFlowIT`. Ahora sale completa, como en keel-nest (`envelopeExpression` de `integration-tests.js`), y `test/harness-envelope.test.js` EVALÚA la expresión emitida contra las reglas de `parse` (cae sin el arreglo). `compile-check --subjects` en verde.
   - **Redacción de G129 ajustada**: «el id, salvo que la nota del handler pida decidirlo antes (un alta con clave de idempotencia)»; los agentes de nest y go lo conciliaron solos.
   - **Candidato G134, POR MEDIR (arnés neutral, SNS/SQS)**: el reset purga las colas con el servidor en long poll y la entrega llega enseguida; en LocalStack el mensaje aparece ~30 s tarde (el `VisibilityTimeout` por defecto, que `init-messaging.sh` no fija). Medir con `harness-check --broker=snssqs` de keel-dotnet (purga con consumidor en long poll y entrega inmediata) antes de tocar nada.
   - Menores anotados: el javadoc «Lo consume <Evento>Listener» con RabbitMQ y cola compartida (keel-spring); el arnés no afirma el motivo del descarte.
   - **G134, HECHO (keel-dotnet y keel-go)**: medido contra LocalStack 3.8, purgar con un long poll vivo NO pierde nada (ese long poll recibe el mensaje). Lo que lo retiene es un consumidor que MUERE con un long poll abierto: LocalStack le entrega el siguiente mensaje a la conexión cerrada y queda invisible 30 s (36 s frente a 9-10 s del control, 3 de 3). Es G91, que solo se había aplicado a la réplica. `score-scenarios.sh` corre antes la prueba de humo en otro proceso, cuyo servidor muere sondeando, y el primer flujo de la suite (CompensationFlow) entregaba su evento en esa ventana. Ahora parar el servidor PRINCIPAL espera `orphanPollDrainMs` (11 s, solo con SNS/SQS) en keel-dotnet (`FlowServer.Stop`) y keel-go (`stopLocked`, que lo comparte con la réplica). keel-nest (cierra al final de cada archivo de flujos, aborta el long poll) y keel-spring (cierre ordenado del contexto) no se tocan: sin fallo medido, y en keel-nest costaría minutos por suite (decisión del usuario). Prueba en `keel-go/test/guarded-error-note-parity.test.js`.
   - **Control de G134 (lote `stock-reservation-20261211-0855`, solo keel-dotnet):** 23/23 a la primera, sin arbitraje, en 19,9 min; CompensationFlow en verde en las dos pasadas y FL-CMP-001 en 9 s. **G134 confirmado.**
   - **Candidato G135, sin arreglar (infra neutral)**: `init-messaging.sh` no espera a que LocalStack responda, y los agentes de infra de keel-dotnet y keel-nest lo mandan ejecutar antes del sondeo; falla con LocalStack arrancando y el agente pierde minutos. Arreglo propuesto: que el script reintente hasta que el endpoint responda, en `messaging-provisioning.js`.
   - **G135, HECHO (keel-core, neutral)**: `init-messaging.sh` espera a que LocalStack conteste a SNS y SQS (`wait_ready`, como mucho `INIT_MESSAGING_WAIT_SECONDS`, 120 s) y, si no, falla diciendo por qué. `keel-nest/test/init-messaging-wait.test.js` EJECUTA el script emitido con un runtime falso (LocalStack que tarda y LocalStack que nunca contesta); sin la espera caen los dos casos. `broker-check --broker=snssqs` de keel-dotnet y keel-go en verde con el script contra un LocalStack real (lote 20261211-0923).
   - **G136, HECHO (keel-core y los cuatro)**: el reintento del conflicto de versión en los listeners ya no lo escribe el agente. Las skills lo pedían y cada agente lo hacía o no (4 de 4 en stock-reservation, 1 de 4 en mailer-guard-mongo), así que el mismo diseño reintentaba o descartaba según el agente. Build emite el helper con la regla neutral de `race-notes.js` (`redispatchOnConflict`, tres despachos en total y solo ante el conflicto; `REDISPATCH_CASES` RD-1 a RD-6 y los sabotajes `rd-no-redispatch`, `rd-any-error`), y las notas del mensaje (`raceNoteLines`, `claimedConflictLine`) lo nombran en vez de describir el bucle: `ConflictRedispatch.run` en keel-spring, `redispatchOnConflict` en keel-nest, `ConflictRedispatch.Run` en keel-dotnet y `messaging.RedispatchOnConflict` en keel-go. La transición ya inválida (la carrera resuelta) sigue siendo decisión del listener. Redes: `envelope-check` en keel-spring (`ConflictRedispatchTest`), `test/conflict-redispatch.test.js` en keel-nest (ejecuta lo emitido), la prueba emitida `MessagingTests` con `cs-check --sabotage=rd-*` en keel-dotnet y `redispatch_test.go` con sus sabotajes en `go-check`; cada sabotaje cae en exactamente sus casos. Redes de tipos de los cuatro en verde. De paso, `stampedName` de `nets.js` resumía el nombre ya recortado y dos redes de sabotaje chocaban (`314091c9`).
   - **Control de G136 (lote `stock-reservation-20261211-1147`):** 4×23/23, `audit` limpio, 0 huecos del generador, keel-dotnet en 24,7 min sin intermitentes (G134 sigue confirmado). Los cuatro listeners despachan con el helper de build y ninguno escribe su bucle. **G136 confirmado.** Registro en `docs/corridas/2026-12-11-stock-reservation-<tech>-<variante>-control7.md`. Lo que dejaron los clasificadores, sin G:
     - **candidato (keel-core, cuatro generadores)**: `transitionTo` solo comprueba la tabla del lifecycle, no el `from` de CADA operación. Pasar de `confirmed` a `released` es legal para `releaseReservation`, pero `reconcileReservations` declara `from: [awaitingStock]`, y la nota del barrido promete la transición inválida cuando la reserva ya no espera: eso solo ocurre si el agente escribe la guarda por operación (el de keel-spring la escribió en `giveUpWaiting`). Medir antes si algún agente la omite;
     - el agente de pruebas de keel-dotnet contó las llamadas al proveedor antes del reintento con backoff (FL-REC-002, culprit: test); la guía podría decir que lo que cuenta llamadas salientes espera con `Eventually`;
     - redacción: el javadoc de `ConflictRedispatch` (keel-spring) dice que, agotado, el error «sigue su curso (el reintento y el descarte del broker)», y en RabbitMQ un `DomainException` no se reintenta.

   **Barrido de regresión (2026-12-11, `docs/corridas/2026-12-11-barrido-regresion.md`):** job-dispatch-cycles 4×12/12, profile-directory 4×37/37, title-search 4×16/16; 65 reescritos, todos TODO legítimos; ninguna regresión ni hueco nuevo del generador. Candidatos anotados: los reintentos de `validate-infra.sh` con Keycloak en frío, y la frase de «El reloj» de job-dispatch-cycles frente a `fireTimer` (de la sonda).
   **Pendiente, menor y sin efecto en el servidor**: la sección de despliegue del README en keel-nest, keel-dotnet y keel-go (keel-spring la emite); `dbSql` en el arnés de keel-spring con PostgreSQL y MySQL; un lector de campo JSON en el arnés de keel-go.
   - **Reintentos de `validate-infra.sh`, HECHO (keel-core, neutral)**: el default pasa de 5 a 24 intentos de 5 s (unos 2 minutos). Con la infra sana el primer intento acierta y no cuesta nada; con 5 (unos 20 s), Keycloak en frío en la nube no llegaba y los agentes subían los reintentos a mano. `test/infra-scripts.test.js` EJECUTA el script emitido con un runtime que tarda 8 intentos: con el default acaba en OK y con 5 cae.

   **Sonda del redespacho (G136 de extremo a extremo), en curso (2026-12-11).** El choque por azar (entrega y petición a la vez) no sirve: un verde no prueba que hubo choque. Lo determinista es ordenarlo desde la base.
   - **Fase 1 (lectura), hecha.** Ningún generador carga la raíz del listener con bloqueo pesimista; el `PESSIMISTIC_FORCE_INCREMENT` de keel-spring solo sube la versión al guardar sin cambios (escritura condicional). El conflicto de versión NO es `DomainException` en keel-spring ni en keel-nest: si la suscripción declara `retry`, el reintento del broker puede tapar la falta del redespacho. La sonda declarará sus suscripciones SIN `retry`; si el conflicto llega traducido a `CONCURRENT_MODIFICATION`, se medirá por generador en la fase 3.
   - **Fase 2, hecha (`9d0ac7cc`).** `keel-core/src/lib/gen/version-contention.js`: el guion de UNA sesión (bloquea la fila, espera a que otra sesión quede bloqueada por ella con `pg_blocking_pids` o `performance_schema.data_lock_waits`, sube `lock_version` y confirma; sin esperante falla en el plazo) y la sonda «¿está bloqueada?» con NOWAIT. Medido en `timer-sql-check` contra PostgreSQL y MySQL (casos `contencion` y `sin-esperante`; `--sabotage=contention-no-wait` cae en los dos, `contention-no-lock` solo en `contencion`). En MySQL necesita el usuario root de la infra de prueba.
   - **Fase 3, hecha.** El helper `contendVersion`/`ContendVersion` en los cuatro arneses, sobre las raíces relacionales versionadas que escribe una suscripción (`contentionTargets`); en MySQL entra como root (el usuario del servicio no lee performance_schema ni crea procedimientos). La red de cada uno, `npm run contention-check` sobre stock-reservation con un escritor de prueba en el papel del listener: CT-1 y CT-2 en verde en PostgreSQL y MySQL en los cuatro, y `contention-wait-zero` (CT-1) y `contention-ignore-exit` (CT-2) en exactamente su caso en los cuatro. Destapó un defecto latente de keel-dotnet: `Harness.Run` mandaba la entrada estándar en la página de códigos de la consola de Windows, así que un texto con tildes llegaba al contenedor con bytes que no son UTF-8; arreglado con `StandardInputEncoding` UTF-8.
   - **Fase 4, sonda preparada (keel-probes `44f490e`).** `version-contention`: stock-reservation-events con las tres suscripciones sin `retry` y cinco flujos FL-VC-* (el choque en las tres suscripciones y las dos reentregas tras el redespacho); quita cuatro caminos caros de la base que no miden esto. 13/13 y `check` sin avisos en los cuatro, `--setup-only` verde en las cuatro variantes. El careo destapó que el redespacho no estaba en el contrato: va en `docs/dsl/messaging.md` § onFailure (`1fc3003b`). Matriz: spring rabbitmq-mysql, nest kafka, dotnet snssqs-mysql, go rabbitmq.
   - **Sigue:** la tanda (gasta cuota) y clasificarla.
   - **Tanda 1 de version-contention (2026-12-11, `docs/corridas/2026-12-11-version-contention.md`): 4×16/16, audit 0, ningún G.** Los cuatro listeners redespachan con el helper de build y los logs muestran el choque y su salida en los tres flujos de cada generador: G136 queda medido de extremo a extremo. Apunte menor: el conflicto absorbido se registra como ERROR en el mediator de keel-nest y keel-spring.
   - **El conflicto de versión es un rechazo en los cuatro, HECHO.** keel-spring y keel-nest registraban como ERROR, y contaban como `error` en la observación, el conflicto que el redespacho absorbe (una alerta de la tasa de error saltaba por algo resuelto); keel-dotnet y keel-go ya lo recibían traducido como `rechazado (CONCURRENT_MODIFICATION)`. Ahora los cuatro: `rejected` con `concurrencyErrorCode(model)` (keel-core, `gen/constraint-errors.js`), a nivel INFO y sin marcar el span. Lo miden `keel-nest/test/conflict-outcome.test.js` (EJECUTA el mediator emitido con las dos formas del conflicto) y `keel-spring/test/conflict-outcome.test.js` (la forma; compila con compile-check), los dos falsados con el mediator anterior.

**Sonda file-vault, preparada (2026-12-11, keel-probes `760d0c7`).** El almacenamiento y la caché de lectura, que ningún mecanismo del catálogo nombra y ninguna corrida del ciclo había ejercitado. Un documento con su archivo en un bucket privado (solo se escribe) y su portada en uno público (URL absoluta, leída sin credencial), y la ficha cacheada e invalidada por los eventos de renombrar y publicar. 13 flujos: la subida (lo que calcula el servicio, la clave de los dos objetos, el tipo por su tipo base sin mayúsculas ni parámetros, la cota de tamaño, la firma del binario, las dos unicidades antes de escribir en los buckets), la caché (servida aunque la base cambie por detrás, invalidada al renombrar y al publicar) y los 404. 13/13, `check` sin avisos en los cuatro y `--setup-only` verde. Matriz: spring postgresql+rabbitmq+redis, nest mysql+kafka+valkey, dotnet postgresql+snssqs+valkey, go mysql+rabbitmq+redis. Sigue: la tanda (gasta cuota).
   **Tanda 1 de file-vault (2026-12-11, `docs/corridas/2026-12-11-file-vault.md`):** spring y dotnet 13/13; nest y go parados en la fase 1. Siete huecos del generador: G137 (prueba emitida de keel-go con `"undefined"`), G138 (tipo base del MIME en `BucketPolicy`, los cuatro), G139 (subida de varias partes en el arnés, los cuatro), G140 (puerto `FileStorage` demasiado ancho, los cuatro), G141 (puerto best-effort de keel-nest en el dominio importando infraestructura), G142 (helper para cambiar un campo de una fila, los cuatro arneses), G143 (constructor del 413 en la nota, menor). Y D, el falso reformado de `audit` con un constructor multilínea.
   - **G137, HECHO (keel-go, `2fa308da`).** `sampleDomainError` (`src/scaffold/api-tests.js`) calcula los textos de un status sin categoría como el borde (`http.StatusText`, con las frases de net/http que difieren de las de Node) y el emisor falla en voz alta si un status no tiene frase. Variante `asset-vault-415-first` en `UNCOVERED_BRANCHES`, que ejecuta go-check; prueba en `test/api.test.js`, falsada.
   - **G141, HECHO (keel-nest y keel-spring).** El puerto de publicación best-effort pasa de `domain/events` a `infrastructure/messaging` en los dos (keel-dotnet ya lo tenía ahí; keel-go juzga la frontera con su prueba emitida). keel-nest: `ts-check` pasa ahora `dependency-cruiser` por CADA silueta. keel-spring: `test/domain-boundary.test.js` (ningún archivo del dominio importa de infraestructura ni de aplicación, todas las fixtures × tres brokers), falsado con el emisor anterior.
   - **G138, HECHO (los cuatro).** El tipo base del MIME (RFC 9110 § 8.3.1) neutral en keel-core (`mediaTypeBase`, la referencia `bucketAdmits`, los casos `MT-*` y los sabotajes `mt-raw-type`/`mt-raw-signature`, en `gen/content-signatures.js`). En los cuatro, `allowsContentType` Y la búsqueda de la firma reducen el tipo por su cuenta (con una sola mitad, la firma quedaba puenteada), `BucketPolicy.baseType`/`BaseType`/`domain.MediaTypeBase` para guardarlo, y la nota de la subida y las skills de S3 lo dicen. Redes: la prueba EMITIDA de la política con los MT-* en keel-spring (`BucketPolicyTest`, medida a mano con gradle: limpio 6/6 y cada sabotaje en exactamente sus casos), keel-dotnet (`BucketPolicyTests`, `cs-check --sabotage=mt-*`), keel-go (`TestBucketPolicyComparaPorElTipoBase`, go-check con los sabotajes de `storage-sabotages.js`) y keel-nest (`test/storage.test.js` ejecuta la política transpilada y los dos sabotajes). De paso, `ts-check` de keel-nest: la frontera por silueta solo entre capas (`--include-only ^src`), y el sabotaje `domain-imports-infra` que la falsa.
     Medido en la nube (lotes `20261211-1839` y `-1901`): las cinco suites, compile-check, ts-check, cs-check --fixtures y go-check en verde (la variante del 415 de G137 incluida); los sabotajes cayendo en exactamente sus casos: `mt-raw-type` en MT-2 y MT-4 y `mt-raw-signature` en MT-3 y MT-5 en keel-dotnet y keel-go, y `domain-imports-infra` (G141) en las tres siluetas de metering-digest.
   - **G140, HECHO (los cuatro).** `readsPrivateBucket` en el modelo neutral (`privateBucketsRead` de `gen/model.js`: un bucket privado que nombra un campo `file` fuera de una entrada, en el dominio, en la salida de una operación o en un evento) decide si el puerto pide `download` y `signedUrl`, en lugar de `hasPrivateBucket`. El bucket privado que solo se sube (file-vault, asset-vault) ya no obliga a implementar código muerto. Sujeto compartido `asset-vault-download` (`keel-core/test/helpers/private-read-designs.js`), que devuelve el archivo, para que esas ramas sigan compilándose en los cuatro.
   - **G139, HECHO (los cuatro arneses).** La subida del arnés admite varias partes binarias, cada una con su tipo DECLARADO tal cual: `multipart(path, List<FilePart>, campos)` en keel-spring y `flow.upload(path, [partes], campos)` en keel-nest (los dos escriben ya el cuerpo multipart a mano: `MediaType.parseMediaType` y `Blob` pasaban el tipo a minúsculas), `Upload(path, IReadOnlyList<UploadPart>, …)` en keel-dotnet y `s.UploadParts(...)` en keel-go; la firma de una parte delega en la nueva. Lo dicen los cuatro agentes de pruebas. Mide: `keel-nest/test/storage.test.js` (EJECUTA el `uploadForm` emitido y un Fastify con @fastify/multipart separa las dos partes; el tipo viaja tal cual; falsado con el emisor anterior) y las redes de tipos de los cuatro, que compilan los arneses; en vivo, el control de file-vault.
   - **G142, HECHO (los cuatro arneses).** `setField(Entidad, id, campo, valor)` cambia un campo de una fila por detrás del servicio, con la tabla, la columna y la sentencia de keel-core (`gen/set-field.js`: los escalares de una raíz relacional; la sentencia cuenta al final si la fila existe, no `ROW_COUNT()`). En keel-spring (`setFieldSection`), keel-nest, keel-dotnet y keel-go (`src/scaffold/set-field.js`), y lo dicen los cuatro agentes de pruebas. Mide: `timer-sql-check` (SF-1 a SF-5 en PostgreSQL y MySQL; `set-field-row-count` en SF-3 y `set-field-all-rows` en SF-4, exactamente) y la paridad sin base `keel-go/test/set-field-parity.test.js`. Apunte: el caso «siguiente vencimiento» de `timer-sql-check` cayó una vez sin relación con el cambio (depende de tiempos) y pasó al repetir.
   - **G143, HECHO (los cuatro).** La nota de la subida nombra con qué se lanza el 413, como ya hacía con el 415: la excepción del diseño si declara una de su familia, o `PayloadTooLargeException` con el code del catálogo (keel-spring, keel-nest, keel-dotnet) y el centinela `ErrFileTooLarge` con `domain.Errorf` (keel-go). Lo neutral es `sizeError` en `uploadNotes` (`keel-core/gen/buckets.js`), con `keel-core/test/buckets.test.js`.
   - **D, HECHO (corrida-metrics).** `openerOf` (`keel-spring/src/lib/corrida-metrics.js`) toma como línea de apertura de un bloque la que abrió el paréntesis cuando la firma va partida (`  ) {`): un constructor de firma multilínea vuelve a ser cableado y deja de salir reformado. La prueba de `test/corrida-metrics.test.js` cae sin el arreglo. La corrida de keel-nest no se puede volver a juzgar con el generador de hoy (G138 cambió ese archivo: «sin juzgar»), pero su constructor tiene esa forma.
   - **Control de file-vault (lote `file-vault-20261211-2208`, `docs/corridas/2026-12-11-file-vault-control.md`)**: 4×13/13, G137-G143 y D confirmados por los cuatro clasificadores. Destapó G144 (charset de la CLI de MySQL del arnés, neutral, medido con SF-6 y `--sabotage=cli-charset`), G145 (skills de S3 con la regla de antes de G140), G146 y G147 (skill `keel-go-s3`: `PathEscape` y `EnsureBuckets` sin ejemplo, que llevó a `smithy-go` en `go.mod`), todos HECHOS. Como el control destapó G nuevos, se relanza un segundo control (regla de la skill) con G144-G147 commiteados.
   - **Segundo control de file-vault (lote `file-vault-20261211-2305`, `docs/corridas/2026-12-11-file-vault-control-2.md`)**: 4×13/13, limpio en los cuatro; G144, G146 y G147 confirmados. **Ciclo de file-vault CERRADO.** Destapó G148 (keel-spring no emite la prueba de la API de `api-cases.js`, que las sondas dan por hecha) y un defecto del triage (leía la matriz del texto del agente; ahora solo de las salidas de shell, HECHO).
   - **G148, HECHO (keel-spring).** La prueba emitida de la API (`ApiTests`, MockMvc sobre el perfil `test`) con los casos de `api-cases.js`; red `api-check` (17 de 17 fixtures, con las documentales gracias al mongod embebido que ahora sube `nets.js`), `--sabotage=not-found|method-not-allowed` en exactamente su caso en las 17.
   - **Barrido de regresión tras G136-G148 (2026-12-12)**: product-catalog 4×37/37 y policy-drafts 4×12/12, limpias (clasificadores sin candidatos). El de policy-drafts destapó G149.
   - **G149 (los cuatro, neutral).** El preámbulo de las sondas dice que «las restricciones de los inputs las mide la prueba emitida de la API», y `api-cases` solo elegía un campo `notBlank`. Ahora `invalidRules`: una regla de cada tipo (patrón, longitud máxima, cotas de un entero) con el detalle de Bean Validation (`RULE_MESSAGES`), pintada en las cuatro pruebas; falsado con `api-check --sabotage=rule-pattern`.
   - G149 medido: ts-check, cs-check --fixtures y go-check --fixtures ejecutan las pruebas emitidas con los casos nuevos (verde), `api-check` 17/17 y `--sabotage=rule-pattern` cae en exactamente su caso en las 3 fixtures con patrón.
   - **Barrido, segunda mitad (2026-12-12)**: stock-reservation 4×23/23 y case-files 4×13/13, limpias; G136 se ve funcionando (los listeners usan el redespacho generado) y G148 pasa en las cuatro sondas sin que el agente la toque. Dos menores:
   - **G150, HECHO (instrucciones de los cuatro).** El agente de infraestructura sondeaba antes de sembrar el realm: con alcance por recurso, el primer `validate-infra.sh` caía siempre en el claim (un ciclo por corrida en las cuatro de case-files). Paso 3b en los cuatro `*-infra.md`: `init-keycloak.sh` antes del primer sondeo.
   - **G151, HECHO (keel-go y keel-dotnet, documentación del arnés).** El comentario de `AgeForReconciliation` (y de `StallInFlight` documental en keel-dotnet) decía «no dispara el barrido» cuando el helper sí lo adelanta (`fireAgedSweeps`); el agente de go lo rodeó con `SetField` sin anotarlo. El texto sigue ahora a la misma condición que emite el disparo, como en keel-spring y keel-nest.
   - **Control de case-files (lote `case-files-20261212-0106`)**: 4×13/13, limpio. G150 confirmado (el primer `validate-infra.sh` pasa a la primera en las cuatro, con `init-keycloak.sh` antes) y G149 en vivo (los casos de patrón y longitud pasan en las cuatro pruebas emitidas, sin que el agente las toque). Sin G nuevos. Apunte sin G: con el alcance sobre OTRO agregado (`Office.code`), spring, nest y dotnet no inyectan su puerto en el handler del alta y el agente lo añade (cableado exento; keel-go ya lo inyecta).
   - **Barrido, tercera parte (2026-12-12)**: purchase-orders 4×11/11 y mailer-guard-mongo 4×15/15, limpias; G148 pasa en Mongo (9/9) y G149 en las cuatro (sin cotas de entero: las de purchase-orders son decimales, fuera a propósito). Destapó G152.
   - **G152, HECHO (keel-nest).** La nota del listado paginado manda `PagedResponse.of(...)` (b8e9e278) y build lo importaba solo como tipo: seguir la nota daba TS1361, y el agente quitaba el `type` sin declararlo. El handler lo importa ahora como valor, con la misma condición que la nota (`test/rest.test.js`). Apunte sin G: la nota de una transición no dice que `transitionTo` responde `INVALID_STATE_TRANSITION` 409 cuando una precondición pide un estado de origen (el diseño de mailer-guard-mongo lo dice en el escenario, y go abrió un falso designGap).
   - **Sonda nueva card-charges (keel-probes `acc9b4e`)**: la capa de pagos, la única sin sonda, recortada de payment-checkout a 11 escenarios (cobro de un paso, devolución, aviso firmado, barrido), 13/13 con review, gaps y tres pasadas de careo. Primera tanda (lote `card-charges-20261212-0613`): nest 11/11; spring y dotnet chocaron con G153 (dotnet paró en la fase 1); go 10/11. Destapó:
   - **G153, HECHO (keel-core, neutral).** Con `refund.reference` el barrido consulta la devolución en vuelo por esa referencia, y nada obligaba a guardarla: spring añadió una columna y dotnet un mapa en memoria. `CHK-PAYMENTS-REFUND-REFERENCE-UNSTORED` (incoherencia, con su mutación) exige el campo en el registro o en una hija; la fixture payment-checkout tenía el mismo hueco y gana `refundRequestId`, y la nota del barrido dice de dónde leerla.
   - **G154, HECHO (keel-spring).** El constructor compacto del mensaje redondeaba con HALF_UP aunque el diseño declara `scalePolicy: reject`, y corre ANTES que Bean Validation: un importe con un decimal de más entraba redondeado. Con reject solo se rellena la escala. G149 gana el caso `scale` (regla `digits`) en los cuatro, que lo ve; `api-check --sabotage=scale-round` cae en exactamente su caso.
   - **G154 también en keel-go.** El lector de la API ajustaba la escala con `RoundHalfUp` ANTES de sus comprobaciones, y FL-CHG-003 de la corrida de go cayó por eso (10,555 guardado como 10,56 y cobrado). Con reject solo se rellena (`RoundDown` si no cambia el valor). La red lo vio sola: `go-check --fixtures` sobre el código anterior cayó en exactamente `TestLaReglaDeEntradaScaleEs400ConSuDetalle` (payment-checkout); keel-nest y keel-dotnet ajustan en el mensaje, después del borde, y lo pasaban.
   - **G155, HECHO (keel-dotnet).** Control de card-charges (4×11/11, G153 y G154 confirmados): la prueba emitida del aviso esperaba 401 en un GET también sin seguridad (405). Variante `payment-checkout-open` en `cs-check`. **Ciclo de card-charges CERRADO** (`docs/corridas/2026-12-12-card-charges.md`).
   - **Barrido con los stacks ROTADOS (2026-12-12)**: profile-directory 4×37, title-search 4×16, job-dispatch-cycles 4×12 (con y sin telemetría) y notification-mailer-mongo 4×23 (spring sobre SNS/SQS relanzado tras un setup-failed por el límite de sandboxes), todo en verde y sin rodeos; el clasificador de job-dispatch-cycles destapó G156.
   - **G156, HECHO (los cuatro arneses).** Para afirmar lo que un disparo del cronómetro NO hizo (FL-RSC-002: tras una pasada, la fila sigue en vuelo), el arnés solo tenía `fireTimer`, que no espera a que el disparo termine: siete de ocho agentes escribieron su espera con SQL propio sobre `keel_timer`, y las que no miraban el arriendo podían dar la pasada por terminada antes de tiempo. `awaitTimerTick(kind)` en los cuatro, sobre la sentencia neutral `tickPending` (y `timerTickPendingScript` en documental), medida en `timer-sql-check` (TT-1 a TT-3, `--sabotage=tick-no-lease` en TT-2).
   - **Sonda nueva `calendar-bookings` (2026-12-13)**, recortada de room-bookings para medir con agente G50/G56 (desenlace de la llamada degradada), G52/G57 (clave exigida), G53 (disparo manual) y G55 (lectura acotada sobre una hija): 4×11/11, sin nada sin declarar; los cuatro mecanismos se usan sin rodeos. Control de G156 en job-dispatch-cycles: 4×12/12, los cuatro con `awaitTimerTick`.
   - **G157, HECHO (nota neutral).** La nota de G55 mandaba cargar la raíz por el id de la hija sin decir que, con el id del padre en la ruta, la hija tiene que ser de ESE padre: una reserva de otra sala se devolvería en vez del 404. Tres agentes lo esquivaron cargando por el id de la ruta y go comprobó la sala por su cuenta, sin declararlo. `childReadScopeNote` lo dice ahora en los cuatro.
   - **Control de G157 (`calendar-bookings-20261213-1844`)**: 4×11/11; los cuatro handlers de la lectura acotada cargan la sala por el id de la ruta. Destapó **G158, HECHO (keel-dotnet y keel-nest)**: el alta de la persona y del titular del alcance en Keycloak no se serializaba; dos peticiones de la misma persona en un `Task.WhenAll` chocaban en `partialImport` (409), y el agente de dotnet lo declaró en generator-gaps.yaml. keel-spring (`synchronized`) y keel-go (`personas.Lock`) ya lo hacían. Cerrojo de la administración en los dos (`AdminLock`, `serializedAdmin`); falsado en `keel-nest/test/scoped-token.test.js` (sin el cerrojo, dos usuarios).
   - **Sonda nueva `template-markers` (2026-12-13)**, relacional, recortada de mailer-guard-mongo: la gramática de marcadores del correo (DSL 2.33) y la página de las hijas (G60/G62). 4×11/11 (spring mysql, nest postgresql, dotnet mysql, go postgresql), sin nada sin declarar. Destapó **G159, HECHO (neutral, los cuatro)**: un índice ÚNICO sobre un campo lista se emitía sobre (valor, FK a la raíz), único solo dentro de cada lista; dos aplicaciones podían compartir un client_id (nest lo corrigió a mano y lo declaró). `collectionIndexWithOwner` de keel-core: el único va sobre el valor solo. Paridad y sabotaje en `keel-go/test/collection-unique-parity.test.js`. Control 4×11/11 limpio (`template-markers-20261213-1945`). Ojo: una base ya desplegada conserva el índice viejo (mismo nombre, otras columnas); no hay paso de esquema que lo cambie. Y, sin G, un aviso falso de keel-spring: la interna despachada por `dispatches` salía como huérfana (arreglado).
   - **Sonda nueva `calendar-bookings-mongo` (2026-12-13)**, gemela documental de calendar-bookings: 4×11/11. Destapó **G160, HECHO (neutral, los cuatro)**: en documental los índices NO únicos de una hija anidada no los creaba ningún generador (keel-spring avisaba, los otros tres callaban), y el agente de keel-spring los añadió a mano a MongoIndexConfig (lo declaró). `nestedIndexSpecs` de keel-core los emite como multiclave sobre la ruta del array en la colección de la raíz; el único o condicionado sigue sin crearse, con su aviso. Paridad y dos sabotajes en `keel-go/test/nested-index-parity.test.js`.
   - **G161, HECHO (nota neutral, los cuatro)**, de la misma sonda: la nota de un error que produce la guarda (G75) decía «no es del handler» aunque el diseño ordenara ese 422 antes que los errores del handler; keel-go copió la condición en el método semántico (y lo dio como design-gap). La nota dice ahora que, con ese orden, se llama a `ensureInvariants()` en ese punto: la misma guarda, adelantada.
   - **G162, HECHO (nest, dotnet y go, con cláusula neutral)**: la nota del reloj mandaba RECLAMAR en toda operación con `schedule`, también en una que no es un barrido; el agente de dotnet se inventó un arriendo con un campo fuera del modelo (`sync_claim_until`) y go lo dio como design-gap. keel-spring ya lo limitaba a los barridos; ahora los cuatro con `scheduleRepeatClause` de keel-core. Queda abierta, sin medir, la pregunta de si un tick que dura más que `timer.lease-ms` (120 s, sin renovación) puede solaparse con otra réplica.
   - **Gemelas documentales (2026-12-13/14)**: template-markers-mongo, case-files-mongo, title-search-mongo, policy-drafts-mongo, purchase-orders-mongo y lot-registry-mongo, todas limpias a la primera (los cuatro sobre MongoDB). calendar-bookings-mongo destapó G160-G162 (control limpio). profile-directory-mongo (4×37/37) destapó **G163, HECHO (neutral, el arnés de los cuatro)**: `ageDeletionScript` traía su propio `print(...)` y el `mongoEval` de los arneses lo volvía a envolver (SyntaxError en spring; sin la cuenta en los otros tres); los cuatro agentes lo corrigieron a mano y lo declararon. Su red, MONGO-12 de `mongo-check`, lo ejecutaba en crudo y no por el envoltorio del arnés: ahora pasa por `printed`, como el arnés.
   - **G164, HECHO (neutral, el arnés de los cuatro)**: la gemela `stock-reservation-mongo` (4×23/23) destapó el resto de la familia de G163, declarado por los cuatro agentes: `ageDeadlineScript` eran dos sentencias con `;` (inválido dentro del envoltorio de `mongoEval`) y `expireIdempotencyKeyScript` traía su propio print. Los dos son ahora una expresión sin envolver. Red nueva sin Mongo, `keel-core/test/mongo-eval-scripts.test.js`: todo script que el arnés pasa a `mongoEval`, envuelto como él y parseado como JavaScript (sin el arreglo caen exactamente esos dos); y en vivo, MONGO-13 por el envoltorio y MONGO-14 nuevo (ageForDeadline) en `mongo-check`. card-charges-mongo: 4×11/11, limpia salvo un design-gap de go por clasificar.
   - **G165, HECHO (keel-nest)**: la gemela `file-vault-mongo` (4×13/13) tiene una raíz llamada `Document`, que chocaba en keel-nest con el tipo `Document` de mongodb que importa el adaptador documental (no compilaba); el agente renombró el import sin declararlo (audit en rojo). keel-nest importa ahora siempre `Document as BsonDocument` en sus emisores documentales. Sujeto compartido nuevo, `dispatch-document-root[-mongo]` (job-dispatch con la raíz renombrada a `Document`, `name-collision-designs.js`), que entra en la red de compilación de los cuatro. job-dispatch-cycles-mongo: 4×12/12, limpia.
   - **G166, HECHO (neutral, el arnés de los cuatro)**: la misma gemela file-vault-mongo destapó que `setField` (G142) solo existía en relacional, mientras los agentes de pruebas de los cuatro mandan usarlo; los cuatro escribieron a mano un `updateOne` adivinando la colección (nest recorría todas). Rama documental en los cuatro sobre `settableDocumentFields`/`setFieldScript` de keel-core (colección y ruta del modelo, `matchedCount`, el texto en base64 que decodifica mongosh, o el literal JSON/`strconv.Quote`), con MONGO-15 en `mongo-check` (tildes, comillas y barra; el mismo valor cuenta 1; un id ajeno, 0) y la paridad en `keel-go/test/set-field-parity.test.js`.
   - **Barrido con Cognito (2026-12-14)**: case-files y calendar-bookings con `auth: cognito` (el emulador del arnés). calendar-bookings 4×11/11 limpia (sus dos design-gaps de spring son de la sonda: el `message` de un elemento del lote y FL-CAL-001 por diferencia, ya vistos). case-files destapó **G167, HECHO (keel-go)**: con ids de cliente generados y alcance por recurso SIN clientes exentos, `caller_scope.go` nombraba `Principal.Client`, que security.js solo emite si hay clientes que traducir: no compilaba y el agente paró (con razón: los dos archivos son de build). Sin exentos ya no hay cliente que comprobar. Sujeto `asset-vault-cognito-no-exempt` en `go-check --token`.
   - **G168, HECHO (el arnés de los cuatro, con Cognito)**: template-markers (4×11/11) y mailer-guard-mongo (4×15/15) con Cognito y clientes máquina: los ocho agentes necesitaron el `client_id` que el proveedor generó para un cliente (los `credentialKeys` de un alta casan con el token), y el arnés no lo exponía: spring lo tenía privado (dos agentes lo hicieron protected), dotnet no lo tenía (el agente lo añadió), nest y go lo rodearon y lo dieron como design-gap. `clientId`/`ClientId`/`s.ClientID` público en los cuatro con un proveedor que genera los ids, que también usa `serviceCredential`; la línea en los cuatro agentes de pruebas; paridad en `keel-go/test/client-id-parity.test.js`.
   - **Rotación de las sondas nuevas (2026-12-14)**: calendar-bookings 4×11/11 limpia (sus design-gaps de spring son de la sonda). card-charges con las pasarelas cruzadas, 4×11/11, destapó **G169, HECHO (keel-dotnet)**: con MercadoPago y una devolución TOTAL, las pruebas emitidas de la respuesta de la devolución llamaban a `Refund` con importe y moneda (la firma de la parcial) y no compilaban; el agente las corrigió y lo declaró. Ahora solo se emiten con `refund.amount`. Variante `payment-checkout-mp-total` en `cs-check`.
   - **Sucesor (2026-12-14): `PLAN-ROBUSTEZ-FASE2.md`.** El barrido amplio ya rinde poco (las últimas ~40 corridas solo dieron G169 y dos detalles del contrato `openapi`); los frentes siguientes, por prioridad y con las decisiones que toca tomar, están allí.
