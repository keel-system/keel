# Plan de `keel-recover`, fase 2: robustez medida en la nube

## Contexto

`keel-recover` tiene construido todo su plan (`PLAN-KEEL-RECOVER.md`, incrementos 0-11, MySQL incluido). Su
última medida con el agente fue el 2026-10-27 (ticker-svc sobre show-ticketing). Desde entonces el DSL pasó de la
2.23 a la 2.33 y el paquete solo ha recibido retoques de versión. Hay cinco problemas abiertos:

1. **La corrección contra el legacy casi no se mide.** En ticker-svc salieron 22 flujos: 1 `keep`, 18 `fix`
   y 3 `new` (`D:/keel-example/recover-ticket/legacy/ticker-svc/FIDELITY.md`). Casi todos los `fix` son del
   método y no del negocio: `fix-wire-contract`, `fix-business-status`, `fix-pagination`, `fix-void-status`
   y `fix-authz-status`. Un `fix` solo comprueba que el defecto sigue ahí (`legacy:`). Así que el
   comportamiento de negocio de esos flujos no se contrasta con el legacy. `contract-map.yaml` solo traduce
   el status por clase (`statusClasses`), no por código de error.
2. **El coste.** Una corrida cuesta unos 151M de tokens. Tres tareas del diseñador se llevan 82M. Además
   `characterize`, las revisiones y los `apply` repiten trabajo cuyas entradas no han cambiado.
3. **Lo que nunca se ha medido.** sockshop-orders y sockshop-shipping no han pasado por la herramienta
   entera. `/keel-recover-run` no tiene una corrida de control limpia de principio a fin con paridad. El
   legacy retenido no se ha elegido. Nada de keel-recover ha corrido en Linux con Docker.
4. **La nube no sabe lanzar keel-recover.** Las redes `live:recover` ya salen solas de `net-catalog.js`.
   Pero `cloud-runs.js launch` y `provision-sandbox.sh` solo saben ejecutar `/keel-generate-<tech>`: no
   suben el legacy y no saben qué hacer en los tres puntos de decisión.
5. **keel-go no está en `/keel-recover-run`**, que solo ofrece spring, nest y dotnet.

Lo que decidiste:
- Medir el banco entero más un legacy nuevo que elijas tú.
- Primero lo determinista, y las corridas con agente después de bajar el coste.
- Traducir en `contract-map` las diferencias que impone el método.
- Cerrar la paridad con los cuatro generadores, uno por legacy.

**Resultado buscado:** una herramienta medida en Linux sobre seis legacys, cuyo `FIDELITY.md` diga la verdad
(muchos `keep`, y `fix` solo para defectos reales), y que cueste bastante menos por corrida. Cada hueco que
salga se registra con un id estable y se cierra con su red y su sabotaje.

## Cómo se ejecuta este plan (eficiencia)

- Los incrementos van **en secuencia desde `main`**. Localmente no se lanzan subagentes en paralelo, salvo
  el clasificador de cada corrida, que va en contexto limpio.
- Las suites y las redes van en la nube con `nets.js`. En local solo se pasa lo sensible a Windows (podman,
  rutas MSYS).
- Cada incremento termina con un commit y un «Para retomar».
- Antes de tocar una skill, se mide su coste por subagente en los jsonl.
- Las hojas de respuestas (`docs/recover-bench/*.answers.yaml`) **nunca viajan** al sandbox del agente.

## Incrementos

### R0. Línea base sin agente (sin código)
- Poner al día la tabla del §4 de `PLAN-KEEL-RECOVER.md`: el inc. 11 está cerrado y el 9 tiene una
  corrida parcial. Abrir una sección «Fase 2: robustez» con estos incrementos.
- Repartir el coste de ticker-svc por subagente y por fase, leyendo el campo `usage` de sus jsonl. Para
  agregar, reutilizar el patrón de `scripts/cloud-runs/lib/triage.js`. El resultado es la tabla de partida
  de R3.
- Ejecutar `nets.js run --group live:recover` más `keel-recover:test` en la nube. Así se ven por primera vez
  los checks en vivo `verify`, `probe`, `characterize` y `target-db` en Linux con Docker.
- **Puerta:** `docs/recover-bench/corridas/2026-12-XX-linea-base-nube.md`, con cada rojo clasificado (de la
  herramienta, del entorno o del sandbox).

### R1. Portabilidad a Linux y Docker (lo que destape R0)
- Que `resolveRuntime()` (`packages/keel-recover/src/lib/containers.js:37`) respete `CONTAINER_RUNTIME`,
  como el resto del repo.
- Confirmar la red `internal: true` de `verify-check` con Docker. El egreso es criterio `VER-NET-INTERNAL`.
- Hacer viajar los sandboxes del laboratorio (`../keel-recover-lab/<legacy>/sandbox`), empaquetados por
  `nets.js`, para que `bench-verify` y `bench-check` salgan de `EXCLUDED` en `net-catalog.js:11`.
- Medir qué descargas de un build viejo corta el proxy: imágenes antiguas, Maven Central y npm sin lockfile.
  Lo cortado se apunta en `CORRIDAS-EN-LA-NUBE.md`.
- **Puerta:** `live:recover`, `bench-verify` y `bench-check` en verde en la nube. Una pasada local desde Git
  Bash con podman en verde (no se rompe Windows).

### R2. Las diferencias del método se traducen y no son `fix`
- `contract-map.schema.json` gana una sección `method` en el lado legacy. En ella se declaran:
  - el status por `code` de error;
  - la forma del error;
  - la envoltura de lista;
  - el prefijo de ruta;
  - la paginación (base y nombres);
  - el status vacío de un comando.
- La aplican tanto `characterize` (`src/lib/characterize-legacy.js`) como `parity`, con el mismo traductor
  que ya usa `parity.js`.
- Un flujo cuyas únicas diferencias son del método se queda en `keep`, y su `expect` de negocio se
  comprueba contra el legacy.
- `FIDELITY.md` lista la sección `method` aparte de los `fix`.
- En `provenance.yaml`, los `fix-*` de método pasan a `method` con su evidencia.
- La skill del diseñador (`assets/agents/keel-recover-designer.md` y `assets/skills/keel-recover/`) tiene
  que distinguir los dos casos. Una pregunta `scope: method` ya contestada se escribe en `contract-map` y no
  como `fix`.
- Ponerlo al día con la DSL 2.33 **solo en las referencias de la skill**: qué forma del legacy pide
  `deletion: logical`, `deadlines`, `history`, `checks` y `batch`. Las sondas de clase nuevas
  (`class-probes.js`) entran solo si una corrida las pide.
- **Puerta:**
  - `test/characterize.test.js` con sabotajes. Una traducción de método NO puede tapar una diferencia de
    negocio: un 400 del legacy con otro `code` sigue en rojo, y un campo de negocio distinto sigue en rojo.
  - `characterize-check` en la nube.
  - Medida: rehacer la caracterización de ticker-svc contra el sandbox de show-ticketing del laboratorio.
    Los `keep` tienen que pasar de 1 a la mayoría, y los `fix` quedarse en los defectos reales
    (`fix-invalid-input-500`, `fix-reference-500`, la doble venta…).

### R3. No repetir trabajo: el coste por corrida
Cada pieza entra solo si R0 la señala como cara. Las candidatas son estas:
- **`characterize` incremental.** Reutilizar la grabación y la fila del sello de un flujo cuyo `flowDigest`,
  `contract-map` y huella del snapshot no han cambiado, y ejecutar solo los flujos tocados. El sello sale
  idéntico al de una ejecución entera. Se apoya en `flowDigests`/`scenariosDigest` de
  `keel-core/src/lib/flow-review.js`.
- **`fixtures` solo si cambia `contract-map → data`** o el snapshot. `status` lo deriva de un hash y el
  orquestador se salta el paso.
- **Un resumen determinista de las grabaciones para el diseñador.** Sería `keel-recover digest`: una vista
  compacta por operación, con los status, las formas y los efectos. Así el diseñador no lee
  `recordings/` en crudo en `design`, `apply` y `repair`. Entra solo si los jsonl muestran que leer
  grabaciones es el motor del coste.
- **`keel-gap-sweep` en el cierre solo si el criterio `gaps` de `--ready` no está ya en verde.** Hoy se lanza
  siempre junto a `keel-design-review`.
- **Presupuesto de turnos por tarea del diseñador** escrito en la skill de `/keel-recover-run`. Al agotarse,
  el diseñador sale con un informe; no sigue indefinidamente.
- **Puerta:**
  - Por cada pieza, su prueba sin contenedores, falsada: un flujo tocado se ejecuta y uno intacto no.
  - Nada cambia de salida: mismo sello, mismo `FIDELITY.md` y mismo `PARITY-*.md` en la corrida de R5,
    frente a una ejecución entera.
  - Tokens por fase comparados con la tabla de R0.

### R4. `/keel-recover-run` en la nube, sin nadie delante
- Crear un manifiesto legible por máquina, `docs/recover-bench/legacys.yaml`, con repo, commit, subcarpeta,
  pila y generador asignado. Hoy esos datos solo están en la tabla del README.
- `cloud-runs.js launch --recover <legacy> --tech <t>`, en un modo nuevo de `provision-sandbox.sh`:
  1. `git clone` al commit fijado;
  2. `keel init`;
  3. `npm link` de keel-recover y del generador;
  4. `keel-recover init`;
  5. `claude -p '/keel-recover-run legacy/<s>'`;
  6. al parar en `generate`, el propio script hace `cd` al proyecto y ejecuta `/keel-generate-<tech>`. No
     hay anidamiento: son dos procesos `claude` en serie;
  7. vuelve a lanzar `/keel-recover-run` para la paridad.
- **Piloto automático para la medida.** Con `KEEL_RECOVER_AUTOPILOT=recommended`, la skill contesta en cada
  punto de decisión con la opción recomendada y escribe `answeredBy: autopilot` en `questions.yaml` y
  `exploration.yaml`. El cierre usa el generador que asigna el manifiesto. Las respuestas del piloto se
  revisan en el triage; ninguna se da por buena sin mirarla.
- Añadir keel-go a la tabla de generadores de `assets/skills/keel-recover-run/SKILL.md` y a `status.js`.
- `fetchResults` y `triage.js` amplían lo que traen y lo que leen:
  - `legacy/<s>/`, sin `sandbox/` pesado;
  - `specs/<s>/`;
  - `PARITY-*.md`;
  - `design-gaps.yaml`;
  - los jsonl;
  - TRIAGE.md con el coste por subagente y por fase (la misma tabla que R0).
- **Puerta:** `--setup-only` sobre realworld-node, y después una corrida completa de realworld-node con
  keel-go. Es la más pequeña y conduit ya es fixture del monorepo.

### R5. Puntuación contra la hoja, fuera del sandbox
- `scripts/cloud-runs/recover-score.js` saca lo determinista del resultado traído:
  - `keep`/`fix`/`method`/`new`/`frontier`;
  - cobertura;
  - procedencia;
  - canarios presentes (búsqueda literal);
  - diferencias de paridad;
  - tokens por fase.
- Un agente `recover-classifier` (en `.claude/agents/`, gemelo de `corrida-classifier`) puntúa en contexto
  limpio el recall por categoría, los huecos confesados y el verde engañoso. Lo hace con la hoja y el diseño,
  siguiendo las métricas de `docs/recover-bench/README.md`. Se lanza uno por corrida.
- **Puerta:** el clasificador reproduce la puntuación de shop-api que ya existe
  (`2026-10-23-shop-api-control-puntuacion.md`) dentro de una tolerancia escrita.

### R6. Tanda 1: el banco entero, un generador por legacy

| Legacy | Motor | Generador | Hasta dónde |
|---|---|---|---|
| realworld-node | MongoDB | keel-go | paridad (ya hecha en R4) |
| shop-api | PostgreSQL | keel-spring | paridad |
| show-ticketing | MySQL | keel-dotnet | paridad (cierra la corrida de ticker-svc, que no llegó a generar) |
| sockshop-orders | MongoDB y saliente | keel-nest | paridad, con las URL del cuerpo como frontera |
| sockshop-shipping | RabbitMQ sin persistencia | — | hasta `characterize`. Los cuatro generadores rechazan la mensajería sin persistencia, y la frontera queda declarada |

- Lanzamiento con `cloud-runs.js launch --recover … --batch`, un sandbox por legacy, y `watch` lo detiene al
  terminar.
- Clasificación con R5 y registro en `docs/recover-bench/corridas/2026-12-XX-tanda1-<legacy>.md`.
- Cada hueco recibe un id `RG-<n>` (recover-gap) con una de cuatro causas: herramienta, skill, generador o
  diseño.

### R7. El bucle de arreglos
- Los `RG-*` se arreglan de uno en uno. Cada arreglo lleva su prueba o su red y un sabotaje que lo falsa. Se
  verifica con un solo lote de `nets.js` con las suites y las redes tocadas.
- Un `RG-*` del generador entra por el flujo normal del generador (`harden-generators`/`fix-loop`). No se
  arregla dentro de keel-recover.
- Al final se relanzan **solo los legacys afectados**, con el mismo generador, para que se pueda comparar
  con la corrida anterior.
- **Puerta:** cada `RG-*` cerrado y falsado. La relanzada no trae `RG-*` nuevos de la misma causa.

### R8. El legacy nuevo y retenido
- Lo eliges tú: real, poco conocido y que cubra un hueco del banco (correo, `@Scheduled`, listener o
  migraciones Flyway/Liquibase).
- La hoja de respuestas se escribe **antes** de la corrida, en una sesión aparte que no toca el código de
  keel-recover.
- La corrida va a ciegas por R4, con el generador que quede libre o con el que elijas.
- Si pide un mecanismo nuevo (por ejemplo, `@Scheduled` en `unobserved.yaml` o espiar un listener), se abre
  como incremento propio con su fixture en `fixtures/sandbox/`.
- **Puerta:** la medida completa con calibración y contaminación 0.

### R9. Cierre
- Poner al día `PLAN-KEEL-RECOVER.md`, `packages/keel-recover/README.md`, `CORRIDAS-EN-LA-NUBE.md` (el modo
  `--recover`) y la fila de CLAUDE.md (keel-recover en la nube).
- Memoria: el estado y el coste por corrida antes y después.

## Archivos principales

- `packages/keel-recover/src/lib/{containers,characterize,characterize-legacy,parity,status,fidelity}.js` y
  `assets/schema/contract-map.schema.json`.
- `packages/keel-recover/assets/{skills/keel-recover-run,skills/keel-recover,agents/keel-recover-designer.md}`.
- `scripts/cloud-runs/{cloud-runs.js,provision-sandbox.sh,lib/net-catalog.js,lib/triage.js}` y un
  `recover-score.js` nuevo.
- `.claude/agents/recover-classifier.md` (nuevo) y `docs/recover-bench/legacys.yaml` (nuevo).

## Verificación

- Las pruebas de `keel-recover` y de `keel-core` (el criterio `characterized`/`provenance`) en la nube con
  `nets.js` (grupo `unit`), más `live:recover`.
- Lo que toca podman o rutas, también en local desde Git Bash.
- R2: sabotajes de la traducción de método, y ticker-svc con mayoría de `keep`.
- R3: el mismo sello y los mismos `FIDELITY.md` y `PARITY-*.md` con menos tokens por fase, frente a R0.
- R4-R6: una corrida en la nube por legacy con su puntuación (R5) y su coste. La paridad en verde, o cada
  diferencia sin declarar convertida en `RG-*`.

## Estado (se actualiza al cerrar cada incremento)

- **R0 y R1** hechos (0f93a315): `docs/recover-bench/corridas/2026-12-17-linea-base-nube.md`.
- **R2** hecho en código (cd64ede3); su medida es la corrida de show-ticketing de R6.
- **R3** (93aed4cf): `characterize` incremental, medido en vivo. Descartadas con motivo: saltar `fixtures` (segundos,
  sin tokens) y saltar `keel-gap-sweep` (en el cierre `gaps` nunca está en verde: lo escribe el barrido). Con la tabla por subagente de la corrida de realworld-node (R4): `keel-recover digest`, la vista compacta de las
  grabaciones, porque el diseñador se escribió la suya a mano (`/tmp/sum.py`, 54k caracteres) antes de diseñar. Lo que
  llena su contexto (359k de máximo, 14M de 32.5M en la tarea de diseño inicial) son las lecturas de la documentación
  del DSL (~200k caracteres), no las grabaciones. El presupuesto de turnos se descarta: recortaría un diseño de 70
  turnos sin decir qué deja sin hacer.
- **R4** hecho: la corrida de realworld-node llegó sola a `generate` (33/33 keep, 13/13 fix, 32.5M tokens) y la
  puntuación da 41/48 con contaminación 0 (`docs/recover-bench/corridas/2026-12-17-r4-realworld-node-nube.md`). La
  paridad la cierra la misma corrida en R6, con RG-6 y RG-7 arreglados. Lo construido: `scripts/cloud-runs/recover-runs.js` + `provision-recover.sh` + `lib/recover-triage.js`;
  `--setup-only` en verde sobre realworld-node (lote 20261217-0816), y su corrida completa con keel-go en marcha.
- **R5** hecho: `scripts/cloud-runs/recover-score.js` (la entrada) y el agente `recover-classifier`. Puerta sobre el
  workspace de la corrida de control de shop-api: 64/70 frente a 61/70 a mano, con los mismos 6 fallos que la
  puntuación a mano, contaminación 0 y 0 huecos confesados en los dos. De las 3 diferencias, 2 son filas que se
  arreglaron en el workspace después de la puntuación a mano (`runtime.yaml` regenerado, FL-ORD-021 añadido), y 1
  (SA-CONC-04) era indulgencia del clasificador con lo «parcial»: corregido en sus instrucciones (63/70). Tolerancia
  escrita: el mismo conjunto de fallos, salvo lo que cambió en el workspace. Coste: 167k tokens.
  Sus candidatos nuevos van a la tabla RG (RG-3 a RG-5).

- **R6** corrida 1 (lote `D:/keel-eval/recover-runs/20261217-1217`, 1e9c43aa): ninguna llegó a generar. realworld-node
  y show-ticketing paran en `close` (24/24 y 14/14 keep), shop-api en `design`, sockshop-orders en `characterize`
  (9/15 keep) y sockshop-shipping en `build` (sin generador, como estaba previsto). realworld-node, shop-api y show-ticketing
  murieron por el límite de 5 h de la cuenta (cinco corridas a la vez; desde ahora, de una en una), y sockshop-orders
  por RG-15. **Siguiente**: leer el TRIAGE.md y el final de cada `agent-*-recover.jsonl`, abrir los
  RG, puntuar con recover-classifier y relanzar solo las afectadas.

- **Eficiencia en tokens (2026-12-17, pedida por el usuario)**: coste de cada lectura = su tamaño × los turnos que la
  arrastran, sobre los jsonl de R4 y R6. El diseñador es el 88 %; dentro de él, la mitad es leer el método (skill, docs
  del DSL, schemas), y casi todo en el diseño inicial: ~300k caracteres leídos al principio y arrastrados 70 turnos
  (14.1M de 32.5M). Las tareas siguientes leen poco. Medida: el diseño inicial pasa a dos agentes nuevos, `design`
  (capas, procedencia, mapa) y `scenarios` (pre-barrido y escenarios), para que la documentación de las capas no se
  arrastre a los escenarios. Se mide en la próxima corrida contra los 14.1M. Descartado: otro modelo para el
  explorador o el sandbox (son el 5 %), y el presupuesto de turnos. Las corridas, de una en una.

- **realworld-node de punta a punta** (lote 20261217-1754, 93758d06): la primera corrida que recorre todo sin nadie:
  keep 22/22 y fix 7/7 contra el legacy Y contra conduit-go, 77 pasos comparados y 5 diferencias sin declarar (RG-16 y
  RG-17), 35.5M tokens en total. Diseño inicial en dos agentes: 7.8M + 3.4M = 11.2M frente a 14.1M (−21 %); la pasada
  de recuperación, 29.9M frente a 32.5M (−8 %), porque `apply` pesó más (7.3M, 54 turnos). Una sola muestra.

### Huecos `RG-*` abiertos (para R7)

| id | Causa | Qué | Origen |
|---|---|---|---|
| RG-1 | herramienta | **Hecho**: `init --subdir` (la CI y los compose/Dockerfiles de la RAÍZ, no los de otro directorio; probado y falsado en init.test.js). Un legacy en un subdirectorio de su repo (shop-api: `backend/`) pierde el commit (`gitSource` exige `.git` en la raíz) y las declaraciones de la raíz (el compose con postgres 9.4.5, SA-ENV-07). Arreglo: `init <repo> --subdir <dir>`, con la raíz para git y las declaraciones marcadas como del repo; no subir a buscar `.git` (las fixtures viven dentro de keel-system) | puntuación de shop-api, 2026-10-23 |
| RG-2 | herramienta | El orden aleatorio de una colección no se ve con una sola ejecución (SA-RULE-11): repetir cada sonda una vez y avisar de las colecciones que solo cambian de orden | puntuación de shop-api, 2026-10-23 |
| RG-3 | herramienta | **Hecho** (87e4439f). `env-deps` no lee `spring.jpa.hibernate.ddl-auto: create`, que borra y recarga la base en cada arranque (SA-EFFECT-03): es un efecto del arranque que el sandbox y el snapshot tienen que saber | clasificador R5 |
| RG-4 | skill | **Hecho** (87e4439f). El subagente del sandbox justifica `-DskipTests` con un motivo falso («las pruebas necesitan una base»; son unitarias, SA-ENV-05): un motivo de adaptación tiene que estar medido o decir que no se comprobó | clasificador R5 |
| RG-5 | skill | **Hecho** (87e4439f). Un `fix` que sustituye un mecanismo entero (la identidad propia → OIDC) no enumera los defectos del mecanismo viejo que desaparecen con él (SA-DEF-10, SA-SEC-06): deberían listarse en el `fix` para que no se pierdan como hallazgos | clasificador R5 |
| RG-6 | skill | **Hecho**. Un `PUT` con semántica parcial (ausente no se toca, null vacía) se diseñó como `PUT`, y los cuatro generadores solo distinguen ausente, null y valor en un `PATCH`: FL-USR-007 en rojo con keel-go (51/52). Arreglo: fila en `evidence-to-dsl.md`: en el diseño es `PATCH` y `contract-map` conserva el `PUT`; el bloque `keel-flow` lleva el paso con `null` | corrida de realworld-node, 2026-12-17 |
| RG-7 | herramienta (nube) | **Hecho**. Sin humano, `/keel-generate-<tech>` para ante un rojo o un `blocker` y pregunta: sin `design-gaps.yaml` la fase no pasa a `parity` y el driver paraba. Arreglo: una segunda pasada que cierra la generación tal como está (informe y design-gaps con los rojos, sin commit) | corrida de realworld-node, 2026-12-17 |
| RG-8 | herramienta + skill | **Hecho**. Un flujo cuyo HTTP sale en verde y deja una referencia colgante en la base (borrar un comentario por la ruta de otro artículo deja su id en el artículo real, RW-DEF-03) se conservó como `keep`. Arreglo: `digest` marca `⚠ referencia colgante` (una fila escrita que nombra algo que la sonda creó o borró y no está; una sola en las cinco rondas de conduit, la buena) y la skill exige decidirla | puntuación de realworld-node R4 |
| RG-9 | skill | **Hecho**. El motivo de la versión del motor era un límite recordado («< 6»), no el medido (≤ 3.4, `$pushAll`), RW-ENV-06 | puntuación de realworld-node R4 |
| RG-10 | skill | **Hecho**. `legacy.errors` con un patrón genérico (/taken/) pierde los mensajes literales («can't be blank», «is invalid»), RW-ERR-01 | puntuación de realworld-node R4 |
| RG-11 | skill | **Hecho**. Las respuestas del framework sondeadas (404 de ruta desconocida) no llegaban a ningún artefacto, RW-ERR-03 | puntuación de realworld-node R4 |
| RG-12 | herramienta + skill | **Hecho**. `methodOverride` en `surface.yaml` sin decidir y «Frontera: Ninguna» (RW-SURF-02, RW-FRONT-02). Arreglo: `FIDELITY.md` lista los middleware que ningún archivo de decisión nombra, y la skill pide decidir cada uno | puntuación de realworld-node R4 |
| RG-13 | skill | **Hecho**. Un `fix` que retira las credenciales no deja los parámetros del hash para migrarlas (RW-RULE-10) | puntuación de realworld-node R4 |
| RG-14 | skill | **Hecho**. El piloto automático paraba en toda pregunta del sandbox: shop-api (padre `BUILD-SNAPSHOT` desaparecido; la recomendada pedía aportarlo) y sockshop-shipping (versión de RabbitMQ de producción) no llegaron a sondear. Arreglo: la pregunta del sandbox se contesta con la mejor opción ejecutable sin nada de fuera, con su coste en fidelidad; solo para un `REJECTED` sin sustituto | tanda R6, 2026-12-17 |
| RG-15 | herramienta | **Hecho**. Un `keep` que necesita un tercero distinto (servicio caído, pago rechazado, envío con 500, pago lento) no se podía caracterizar: el bloque `keel-flow` no tenía `setup` (sockshop-orders: 6 de 15 `keep` sin ejecutar y la corrida parada en `characterize`). Arreglo: `setup.stubs` en el bloque, programados en el WireMock del sandbox y quitados al terminar. Pendiente: la paridad no programa stubs en el servicio nuevo, y esos flujos salen ahí en rojo con su motivo | tanda R6, 2026-12-17 |
| RG-16 | herramienta | **Hecho**. `absentIsNull` solo valía en un sentido en la paridad: el legacy con `bio: null` frente al regenerado que lo omite (`conventions.nulls: omit`) salía `solo-legacy` (conduit, 2 de las 5 diferencias) | corrida 20261217-1754 |
| RG-17 | skill | **Hecho**. El `token` que quita `fix-identity` no se declaró en `declaredDifferences` y la paridad salió en rojo con tres diferencias que nadie decidió: el diseñador las declara en `design` | corrida 20261217-1754 |
| RG-18 | skill | **Hecho**. La infraestructura de la generación ocupaba el puerto de `deploy/` (27017) y el primer intento de paridad falló: antes de `deploy/up.sh`, `infra/down.sh` | corrida 20261217-1754 |
