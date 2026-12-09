# Corridas en la nube con Docker Sandboxes

Cómo lanzar las corridas de los cuatro generadores (keel-spring, keel-nest, keel-dotnet y keel-go)
sobre un mismo diseño **a la vez**, cada una en su propio sandbox de la nube, y qué ocurre en cada
paso. Herramientas: `scripts/cloud-runs/cloud-runs.js` (se ejecuta en tu equipo) y
`scripts/cloud-runs/provision-sandbox.sh` (se ejecuta dentro de cada sandbox).

Todo lo que dice este documento se probó el 2026-12-08 con `sbx` v0.55.0:

- una corrida real de keel-nest sobre `notifications` 0.4.1: llegó a la puntuación de escenarios a los 23 minutos y se detuvo a propósito;
- el montaje de los cuatro generadores en paralelo, hasta descargar las dependencias de cada proyecto generado.

---

## 1. La idea

Hoy una corrida ocupa tu equipo entero: la `infra/` del proyecto generado levanta PostgreSQL, el
broker, Keycloak y Mailpit con **nombres y puertos fijos** (`notifications-db`, 5432…). Dos corridas
en el mismo podman chocan, y con 15,7 GB de RAM no caben cuatro.

Un **sandbox de la nube** es una microVM en la infraestructura de Docker con **su propio Docker
dentro**. Cuatro sandboxes son cuatro máquinas: cada corrida tiene sus contenedores, sus puertos y su
memoria, y tu equipo queda libre.

```
 tu equipo                                   nube de Docker
 ─────────                                   ──────────────
 cloud-runs.js launch ──┬── sandbox keel-…-nest    (microVM: Docker + Node + Claude Code)
                        ├── sandbox keel-…-spring  (microVM: Docker + Node + JDK 25)
                        ├── sandbox keel-…-dotnet  (microVM: Docker + Node + .NET 10)
                        └── sandbox keel-…-go      (microVM: Docker + Node + Go)
 cloud-runs.js watch  ◄─── trae cada proyecto y DETIENE su sandbox cuando su agente termina
```

**Un sandbox por generador, siempre.** Nest y dotnet no pueden compartir sandbox: los dos proyectos
levantan contenedores con el mismo nombre (`notifications-db`, `notifications-rabbitmq`…) y
chocarían igual que en tu podman.

---

## 2. Preparación (una sola vez)

### 2.1 Suscripción y login

1. Suscripción a Docker Agentic Platform (https://agentic-platform.docker.com).
2. `sbx login`: inicia sesión con tu **cuenta** de Docker en el navegador. Un token personal de acceso no da acceso a la nube.
3. Comprobación: `sbx --cloud ls` responde `No sandboxes found` y no un error de suscripción.

### 2.2 La credencial del agente: tu suscripción de Claude

```
sbx --cloud secret set anthropic --oauth --force
```

Abre el navegador, inicias sesión en claude.ai y el token queda guardado **solo en la nube**, para
todos tus sandboxes. Qué pasa por debajo: el agente del sandbox no ve el token. Sale a internet por
un proxy del sandbox que **inyecta la credencial** en cada llamada a `api.anthropic.com`.

Dos cosas que aprendimos en la prueba:

- **Sin `--oauth`, el secreto se toma como clave de API** (`sk-ant-api03-…`, de console.anthropic.com). Con otro valor, la API responde `invalid x-api-key` y Claude se queda colgado reintentando, sin dar ningún error.
- **Un sandbox usa la credencial que había cuando se creó.** Si la cambias, los sandboxes ya creados siguen con la vieja (`SBX_CRED_ANTHROPIC_MODE=apikey`) y hay que recrearlos. Los nuevos salen con `oauth`.

### 2.3 La política de red

Los sandboxes de la nube salen a internet solo hacia lo permitido. Se partió del preset `balanced`,
que bloquea todo salvo los servicios de desarrollo habituales (npm, Maven Central, Gradle, el proxy
de Go, Docker Hub, quay.io, mcr.microsoft.com, GitHub…), y se añadió lo que faltaba:

```
sbx --cloud policy init balanced
sbx --cloud policy allow network "**.nuget.org,builds.dotnet.microsoft.com,dotnetcli.azureedge.net,**.dotnet.microsoft.com,go.dev,**.go.dev,repo1.maven.org,services.gradle.org,plugins.gradle.org,downloads.gradle.org,**.quay.io,pkg-containers.githubusercontent.com,api.adoptium.net,adoptium.net"
```

Ya está aplicado en tu cuenta. Si una descarga falla dentro de un sandbox, `sbx policy log` dice qué
dominio se bloqueó, y se añade con el mismo `allow`.

---

## 3. Lanzar un lote

```
node scripts/cloud-runs/cloud-runs.js launch --design ../keel-registry --service notifications --tech nest,spring,dotnet,go
```

| Opción | Qué hace | Por defecto |
|---|---|---|
| `--design` | el workspace de diseño (donde está `specs/<servicio>`) | obligatoria |
| `--service` | el servicio a generar | obligatoria |
| `--tech` | qué generadores, separados por comas | los cuatro |
| `--size` | `auto`, `micro`, `small`, `medium`, `large`, `xl` (ver § 7) | `auto` (small) |
| `--template` | `auto`: parte de la plantilla de la toolchain si existe (§ 10); `none`: instala siempre | `auto` |
| `--ttl` | vida máxima del sandbox antes de detenerse solo (máximo 24 h) | `6h` |
| `--model` | modelo del agente (`--model` de Claude Code; los subagentes lo heredan) | `claude-sonnet-5-5`: nunca el de la cuenta, que puede ser Opus |
| `--stack` | un `keel-stack.json` para todos | el de `<design>/services/<servicio>-<tech>/keel-stack.json` |
| `--setup-only` | monta y genera, pero no lanza el agente (para probar sin gastar la suscripción) | — |
| `--dir` | carpeta donde se guardan los lotes | `D:/keel-eval/cloud-runs` |
| `--verbose` | muestra en vivo la salida del montaje de cada sandbox | — |

Un **lote** es una carpeta `D:/keel-eval/cloud-runs/<servicio>-<AAAAMMDD-HHMM>/` con `batch.json` (los
sandboxes, su tamaño y su estado), lo que se sube y, al final, lo que vuelve.

### Qué ocurre, paso a paso

**En tu equipo (`cloud-runs.js launch`):**

1. **Comprueba el stack de cada generador.** El `build` de la nube no puede contestar el cuestionario, así que cada generador necesita su `keel-stack.json`. Lo busca donde lo dejó la última corrida local (`services/<servicio>-<tech>/`) o usa el que pases con `--stack`. Si falta, se para antes de crear nada.
2. **Comprueba que hay credencial `anthropic`** en la nube.
3. **Empaqueta los generadores**: `git bundle create keel-system.bundle HEAD`, que es el repo entero en el **commit actual**, en un archivo (unos 15 MB). **Lo que no está commiteado no viaja**: si hay cambios en `packages/`, avisa y los lista. Una corrida mide un commit.
4. **Empaqueta el diseño**: `design.tgz` con `schema/` (sin él, el directorio no se reconoce como workspace de Keel), `specs/<servicio>/` y `docs/<servicio>/` (el `DESIGN.md` que exige `--ready` y los contratos que `build` copia al proyecto). Esto sí sale del disco tal como está: el diseño que evalúas puede no estar commiteado.
5. **Crea los sandboxes, todos a la vez.** Si existe la plantilla de la toolchain del generador en ese tamaño (§ 10): `sbx --cloud create --name keel-<servicio>-<tech>-<HHMM> --template <plantilla> --ttl 6h --on-timeout stop`, y el sandbox nace con la toolchain ya instalada. Si no: `… --cpus … --memory … --platform linux/amd64 claude`, desde la imagen `docker.io/sbx/claude` (Debian con Docker 29, git, curl, jq y Claude Code, **sin Node ni ninguna otra toolchain**), y la instala el paso siguiente. Con `--on-timeout stop`, si vence el TTL el sandbox se detiene en lugar de borrarse, así que no pierdes el trabajo.
6. **Sube los archivos** con `sbx --cloud cp`: el bundle, el diseño, el stack (como `keel-stack.json`) y `provision-sandbox.sh`.
7. **Ejecuta el montaje** dentro (`sbx --cloud exec … bash provision-sandbox.sh <tech> <servicio>`) y espera a que termine. Si uno falla, los demás siguen, y el lote lo marca como `setup-failed`.

**Dentro de cada sandbox (`provision-sandbox.sh`):**

1. **git**: nombre y correo para los commits del proyecto.
2. **`CONTAINER_RUNTIME=docker`**, también en `/etc/sandbox-persistent.sh`, que lo carga cada sesión. Los scripts de Keel y de la `infra/` generada eligen el motor con esta variable: en tu equipo es podman, aquí el Docker de la microVM.
3. **Node 24** (v24.23.0, desde nodejs.org). Lo necesitan las CLIs de Keel en los cuatro generadores, no solo en nest. Se baja el `.tar.gz` porque la imagen no trae `xz`.
4. **La toolchain del generador**, en la versión que fija cada uno:
   - **spring**: JDK 25 Temurin (api.adoptium.net), en `/opt/jdk`. Además **importa en el almacén del JDK la autoridad de certificados del sandbox** (`PROXY_CA_CERT_B64`). El proxy del sandbox inspecciona el HTTPS con su propio certificado; el sistema lo trae instalado, pero Java usa su propio almacén y sin este paso Gradle falla con `PKIX path building failed`.
   - **dotnet**: **libicu** con apt (sin ella .NET aborta al arrancar: *Couldn't find a valid ICU package*), y después el SDK del canal 10.0 con `dotnet-install.sh` (salió el 10.0.404; `global.json` admite cualquier banda 10.0.x). No se usa el modo invariante de globalización, porque cambiaría la comparación y el formato de texto que miden las pruebas.
   - **go**: go1.27.4 (el `GO_TOOLCHAIN` de keel-go) desde go.dev.
   - **nest**: nada más que Node.
5. **keel-system**: lo extrae del bundle (`git fetch` + `checkout`), hace `npm ci` y enlaza las CLIs `keel` y `keel-<tech>` con `npm link`.
6. **El diseño**: lo descomprime en `~/workspace/design/` y ejecuta `keel validate --ready specs/<servicio>`. Si el diseño no está listo, el montaje se para aquí: `build` también se negaría.
7. **build**: copia el stack a `services/<servicio>-<tech>/keel-stack.json` (build lo reutiliza sin preguntar), ejecuta `keel-<tech> build specs/<servicio>` y hace un primer commit con lo que escribió build. Ese commit es la referencia para medir después la huella del agente. En nest, además, `npm install`.
8. **El muestreo de recursos**: un bucle en segundo plano escribe en `resources.log`, cada minuto, la memoria usada y la carga. Es el dato para dimensionar (§ 7).
9. **El agente**: `claude -p "/keel-generate-<tech>" --dangerously-skip-permissions --output-format stream-json --verbose`, lanzado con `setsid nohup` para que sobreviva al cierre de la sesión de `sbx exec` (`exec` no admite segundo plano). Es el mismo pipeline que lanzas tú en local: el orquestador y sus subagentes de código, infra, pruebas y calidad. Saltarse los permisos es seguro aquí porque la microVM es desechable y no ve tu disco. Escribe:
   - `agent.jsonl`: cada evento del agente (herramientas, subagentes, modelo y resultado final);
   - `agent.start`, `agent.end` y `agent.exit`: la hora de inicio, la de fin y el código de salida.

En la prueba, los cuatro montajes en paralelo, en sandboxes small, terminaron en pocos minutos, y la
`infra/` de notifications se levantó en 12 s con el Docker del sandbox.

---

## 4. Seguir el lote

```
node scripts/cloud-runs/cloud-runs.js status notifications-20261208-1512
node scripts/cloud-runs/cloud-runs.js watch  notifications-20261208-1512 [--every 5]
```

- **`status`** pregunta a cada sandbox si el agente sigue vivo y desde cuándo, cuántos eventos lleva, el pico de memoria, la carga media y las últimas líneas de `build/keel-scenarios/run.log`, la puntuación de escenarios cuando el agente llega a ella. Además cuenta los **procesos muertos por falta de memoria** (`dmesg`). Si hay alguno, lo avisa: un contenedor o una compilación muertos así los puede tomar el agente por un fallo del generador, y esa corrida hay que repetirla con `--size medium` antes de sacar conclusiones.
- **`watch`** hace lo mismo cada N minutos y, **en cuanto el agente de un sandbox termina, trae su resultado y DETIENE el sandbox**. Es el comando que ahorra factura: un sandbox detenido no paga cómputo, y sin `watch` seguiría encendido hasta su TTL. Termina cuando no queda ninguno en marcha. Puede ejecutarse en segundo plano o en otra terminal.

Para entrar a mirar uno a mano: `sbx --cloud exec -it <sandbox> bash`. El proyecto está en
`~/workspace/design/services/<servicio>-<tech>` y los registros en `~/workspace/`.

---

## 5. Traer y medir

```
node scripts/cloud-runs/cloud-runs.js fetch notifications-20261208-1512 [--tech go]
```

Empaqueta dentro del sandbox el proyecto y los registros, lo baja con `sbx --cloud cp` y lo extrae en
`<batch>/<tech>/`. Sin `--tech` solo trae las corridas que siguen encendidas: leer un sandbox detenido lo vuelve a
arrancar, y lo detenido ya lo trajo `watch`. Para traer uno detenido, se nombra con `--tech`, y después se detiene.

Lo trae:

- `<servicio>-<tech>/`: el proyecto con **su historial de git**: el commit de build y lo que hizo el agente. Sin `node_modules`, `.gradle`, `bin/obj` ni los binarios de build; sí `build/keel-scenarios` y `build/keel-failures`.
- `agent.jsonl`, `resources.log`, `provision.log` y las marcas de tiempo.

A partir de ahí la corrida se mide como siempre, contra ese proyecto:

```
node packages/keel-spring/scripts/corrida-metrics.js footprint <batch>/<tech>/<servicio>-<tech>
node packages/keel-spring/scripts/corrida-metrics.js audit     <batch>/<tech>/<servicio>-<tech>
```

y se registra en `docs/corridas/<fecha>-<servicio>-<tech>.md`, desde main y una detrás de otra.
`watch` ya llama a `fetch` por su cuenta; `fetch` sirve para repetirlo o para traer un sandbox que
no terminó.

## 6. Parar y borrar

```
node scripts/cloud-runs/cloud-runs.js stop   <batch>   # detiene: no paga cómputo, conserva disco y memoria, se puede reanudar
node scripts/cloud-runs/cloud-runs.js remove <batch>   # elimina los sandboxes (no se puede deshacer)
```

Borra el lote cuando ya tengas los resultados traídos. Para reanudar uno detenido:
`sbx --cloud run <sandbox>`.

---

## 7. Dimensionar: el tamaño óptimo para la factura

### Lo que se paga

La nube factura **por tamaño y por tiempo encendido**. Los tamaños son fijos:

| Tamaño | CPU | Memoria |
|---|---|---|
| micro | 1 | 2 GB |
| small | 2 | 4 GB |
| medium | 4 | 8 GB |
| large | 8 | 16 GB |
| xl | 16 | 32 GB |

Cada escalón duplica los recursos, y es de suponer que también el precio por hora (compruébalo en
tu primera factura). El coste de una corrida es **precio del tamaño × horas encendido**, así que hay
dos palancas: el tamaño más pequeño que no falle y no dejar el sandbox encendido ni un minuto de más.

### Lo que se midió

En plena corrida de keel-nest, con la `infra/` arriba (PostgreSQL, RabbitMQ, Keycloak, Mailpit) y el
agente trabajando, en un sandbox de 8 CPU y 16 GB:

| Medida | Valor |
|---|---|
| Memoria usada | **1,5 GB** de 16 |
| Carga de CPU | **0,03** de 8 núcleos |
| Keycloak | 624 MB (lo más pesado de la infra) |
| RabbitMQ / PostgreSQL / Mailpit | 123 / 31 / 18 MB |
| Claude Code (orquestador y subagente) | unos 340 MB |
| Disco | 2,8 GB de 30 |

La conclusión: **una corrida pasa casi todo su tiempo esperando al modelo**, con la CPU ociosa. Más CPU
no la acorta, porque el reloj lo marca el agente pensando y no la máquina. Los momentos de carga son
cortos: compilar y ejecutar la suite. Lo que fija el tamaño mínimo es el **pico de memoria** en esos
momentos: la infra (~0,8 GB) + Claude (~0,4 GB) + Docker y el sistema (~0,3 GB) + la compilación y la
suite, que en spring y dotnet es un JVM o un compilador con varios GB.

### La recomendación: small para los cuatro

`--size auto` es **small (2 CPU, 4 GB) para los cuatro generadores**: la mitad de precio que medium,
y por encima de lo medido (1,5 GB en plena corrida, con toda la infra arriba).

| Generador | Margen en small | Qué vigilar |
|---|---|---|
| keel-nest | holgado: la base medida es 1,5 GB y Vitest suma poco | — |
| keel-go | holgado: el compilador de Go es ligero | `go test -race`, si el agente lo lanza |
| keel-spring | **justo**: Gradle (daemon y JVM de pruebas) más la infra en el pico de la suite | muertes por falta de memoria al compilar o en la suite |
| keel-dotnet | **justo**: el servidor de compilación de .NET y el host de pruebas xUnit | lo mismo |
| cualquiera | nunca **large** ni **xl** | duplican o cuadruplican el precio para una CPU en reposo el 95 % del tiempo |

El pico de spring y dotnet en 4 GB **no está medido todavía**: es la primera corrida en small la que lo
mide. La herramienta no se queda en la suposición:

- cada corrida deja su `resources.log`, y `status` imprime el **pico de memoria** y la **carga media**;
- `status` cuenta los **procesos muertos por falta de memoria**. Si un generador los tiene, se relanza con `--size medium`; si le pasa en dos corridas, se sube su fila de `AUTO_SIZE` en `scripts/cloud-runs/cloud-runs.js` a `medium`;
- micro (2 GB) no da: solo la infra y Claude ya ocupan 1,5 GB.

### Reglas para no pagar de más

1. **Siempre `watch`**: detiene cada sandbox en cuanto su agente termina. Sin él, un sandbox de una corrida de 1 hora con `--ttl 6h` paga 6 horas.
2. **TTL ajustado**: el `--ttl` es la red de seguridad si nadie vigila. 6 h cubre una corrida con varios ciclos de corrección; súbelo solo si una corrida concreta lo necesita (`sbx --cloud ttl +2h <sandbox>`; el máximo son 24 h).
3. **`--setup-only` para probar**: comprueba toolchains, diseño y build sin lanzar el agente.
4. **Borrar al terminar**: un sandbox detenido no paga cómputo, pero sí ocupa almacenamiento.

---

## 8. Lo que no cambia

- **El límite de uso de tu suscripción de Claude.** Cada corrida en la nube gasta de la misma suscripción que tus sesiones locales. Cuatro corridas a la vez consumen cuatro veces más rápido, y ya pasó que los subagentes en paralelo agotaron el límite. La nube quita el límite de la máquina, no el de uso. Empieza con dos a la vez y mira cuánto consume cada una.
- **La cobertura de podman en Windows.** En la nube todo corre en Docker sobre Linux. Las reglas de portabilidad que solo aparecen con podman en Windows (las de `deploy/`) necesitan, de vez en cuando, una corrida de control local.
- **El registro de la corrida.** Clasificar la huella, los huecos del generador y `docs/corridas/` siguen siendo trabajo en main, uno detrás de otro.

## 9. Trampas encontradas en la prueba (ya resueltas en las herramientas)

| Síntoma | Causa | Arreglo |
|---|---|---|
| `claude -p` colgado sin salida | la credencial guardada no era una clave de API válida (`invalid x-api-key`) | `secret set anthropic --oauth` |
| cambiada la credencial, sigue fallando | el sandbox la fija al crearse | recrear el sandbox |
| `node: command not found` | la imagen solo trae Claude Code, git, curl y jq | Node 24 en el montaje |
| `xz: Cannot exec` | la imagen no trae xz | el `.tar.gz` de Node |
| .NET aborta: *Couldn't find a valid ICU package* | falta libicu | apt instala libicu en el montaje |
| Gradle: `PKIX path building failed` | el JDK no conoce la autoridad del proxy del sandbox | se importa en el almacén del JDK |
| `sbx --cloud cp`: *no se encuentra el archivo* | las rutas cortas de Windows (`ANTONI~1`) | se copia con rutas relativas desde la carpeta del lote |
| el agente muere al cerrar `exec` | `sbx exec` no admite segundo plano | `setsid nohup` |
| el sandbox se apaga a la hora | el TTL por defecto es 1 h | `--ttl 6h --on-timeout stop` |

## 10. Plantillas de la toolchain

Una **plantilla** es la foto del disco de un sandbox con la toolchain de un generador ya instalada.
Un sandbox creado desde ella arranca con Node, el JDK, .NET o Go listos, y `provision-sandbox.sh` se
salta su instalación, porque no reinstala lo que encuentra.

```
node scripts/cloud-runs/cloud-runs.js template build  [--tech nest,spring,dotnet,go] [--size small]
node scripts/cloud-runs/cloud-runs.js template list
node scripts/cloud-runs/cloud-runs.js template remove --stale | --all | --tech <t,…> [--size <s>]
```

**Qué hace `template build`, por generador y en paralelo:**

1. Crea un sandbox temporal del tamaño pedido (`keel-template-<tech>-<HHMM>`).
2. Ejecuta `provision-sandbox.sh <tech> --toolchain-only`: lo mismo que en una corrida hasta la toolchain incluida (git, `CONTAINER_RUNTIME`, Node, la toolchain, libicu, la autoridad del proxy en el JDK) y nada más. Ni keel-system ni el diseño entran: cambian en cada corrida.
3. Limpia lo descargado (los instaladores y las listas de apt).
4. `sbx --cloud template save` lo guarda (unos 160 MB y menos de un minuto) y borra el sandbox temporal. Si ya había una plantilla con ese nombre, la sustituye.

**El nombre dice lo que contiene:** `keel-toolchain-<tech>-<tamaño>-<versiones>`, por ejemplo
`keel-toolchain-dotnet-small-net10-0-node24-23-0`.

- **El tamaño va en el nombre** porque la plantilla fija la CPU y la memoria del sandbox del que salió (sbx no deja combinar `--template` con `--cpus`/`--memory`). Hay una plantilla por generador y tamaño.
- **Las versiones salen de `provision-sandbox.sh`** (`NODE_VERSION`, `JAVA_MAJOR`, `DOTNET_CHANNEL`, `GO_VERSION`), su única fuente. Si se cambia una versión ahí, el nombre esperado cambia: `launch` no encuentra la plantilla vieja, instala la toolchain nueva sin plantilla y no hay riesgo de usar una versión equivocada. `template list` marca la vieja como **obsoleta**, y `template remove --stale` la borra. Después, `template build` hace la nueva.

**Las credenciales:** `~/.claude/.credentials.json` **se conserva** dentro de la plantilla. Solo lleva
marcadores de 26 caracteres que el proxy del sandbox sustituye por el token real en cada llamada:
ningún secreto real se escribe nunca en disco. Se probó a borrarlo, y un sandbox creado desde esa
plantilla no lo vuelve a escribir: Claude respondía «Not logged in».

**Lo que ahorra, medido el 2026-12-08** (instalar desde cero en cada sandbox):

| Generador | Node + toolchain sin plantilla |
|---|---|
| nest | ~2 s |
| go | ~2 s |
| spring | ~4 s (JDK y autoridad del proxy) |
| dotnet | **~44 s** (libicu con apt y el SDK) |

El ahorro es pequeño: solo dotnet gana algo, y menos de un minuto frente a una corrida de más de media
hora. La plantilla sirve más para **fijar** la toolchain (todas las corridas parten de la misma) que
para acelerar. Los cuatro sandboxes de un lote salen listos en ~70 s desde plantilla, con build
incluido. Si se borran todas, nada se rompe: `launch` instala la toolchain como antes.

Se borraron el 2026-12-08 por ese ahorro tan pequeño: `launch` instala la toolchain en cada sandbox.
Si se quieren recuperar: `template build` (small por defecto; otro tamaño con `--size medium`).

## 11. Redes en sandboxes

Las redes (`typecheck-all`, `db-check`, `broker-check`…) y las suites unitarias también corren en sandboxes, **una red
por sandbox y en paralelo**, con `scripts/cloud-runs/nets.js`. No gastan tokens: solo cómputo.

```bash
node scripts/cloud-runs/nets.js list                                  # el catálogo, por grupos
node scripts/cloud-runs/nets.js run --group typecheck                 # las cuatro redes de tipos a la vez
node scripts/cloud-runs/nets.js run --group live:go,unit              # grupos: typecheck, unit, live, live:<paquete>
node scripts/cloud-runs/nets.js run --nets "keel-go:db-check --sabotage=child-order;keel-go:doc-check"
node scripts/cloud-runs/nets.js run --group unit --replace           # para la tanda viva (su watch y sus sandboxes) y lanza esta
node scripts/cloud-runs/nets.js status|watch|fetch|merge|remove <lote>
```

**Una sola tanda de corridas por sonda, y una sola de redes.** `cloud-runs.js launch` mira antes los sandboxes `keel-<sonda>-<generador>-…` en marcha (los detenidos son corridas terminadas y no cuentan) y se niega si la sonda tiene otra tanda viva; `--replace` para su `watch` y borra sus sandboxes en marcha, y tira lo que llevaban gastado. Lo mismo hace `nets.js run` con las redes. **Una sola tanda de redes a la vez.** `run` mira antes los sandboxes `keel-net-*` vivos y se niega si hay otra tanda en marcha: dos a la vez pagan el doble de cómputo, y la vieja ya no mide el árbol de trabajo de ahora (pasó el 2026-12-09). Con `--replace` para el `watch` de la anterior (su pid está en `<lote>/watch.pid`) y borra sus sandboxes antes de lanzar.

**El catálogo no se escribe a mano.** Lo deduce `lib/net-catalog.js`:
- de los `package.json`, donde cada script `*-check` es una red en vivo y cada `test` una suite;
- y de `NETS` de keel-core, las redes de tipos que escriben `docs/redes/estado.json`.

Solo las exclusiones llevan su motivo, por ejemplo las dos de keel-recover que leen `../keel-recover-lab`.

**Qué viaja:**
- el **árbol de trabajo tal como está**, también lo no commiteado (un arreglo en curso);
- las **cachés de verdes de Linux**, que viven en `D:/keel-eval/cloud-nets/green-caches/`. La primera vez se siembran con las del host. La de `go-check` lleva `go version`, que incluye el sistema operativo, y la de Windows nunca acierta en Linux. Una red solo comprueba lo que cambió desde su último verde en un sandbox.

**Qué ocurre, paso a paso:**
1. `run` empaqueta el árbol y las cachés en `<lote>/` y crea hasta `--max-parallel` (6) sandboxes desde la plantilla `full` de su tamaño. Un tamaño sin plantilla instala la toolchain al crearse.
2. `run-net.sh` hace en cada sandbox `npm ci`, con la caché de npm de la plantilla, y lanza la red con `setsid nohup`.
3. `watch` (cada 2 min) trae cada red al terminar (`net.log`, `net.exit`, `resources.log`), **borra su sandbox** y lanza la siguiente de la cola.
4. Al final, un resumen OK/FALLA con minutos y pico de memoria, y `merge`:
   - escribe en `estado.json` la fila de cada red de tipos ENTERA en verde, pero solo si lo que esa red juzga (`judges`) sigue en el host como se envió;
   - guarda las cachés de verdes que trajo cada red.

**La plantilla `full`** (`cloud-runs.js template build --tech full`, 43 min, 5,5 GB) lleva:
- las cuatro toolchains;
- las cachés de descargas: Gradle, NuGet, módulos de Go y npm.

Las cachés se calientan con una pasada corta de cada red de tipos. Las imágenes de Docker **no sobreviven** a la plantilla (el Docker del sandbox nace vacío), así que cada red descarga las suyas.

**Tamaños**, medidos el 2026-12-08:

| Red | Tamaño | Tiempo | Pico |
|---|---|---|---|
| keel-spring `compile-check --subjects` (con caché de verdes) | medium | 3,2 min | 2,0 GB |
| keel-nest `ts-check` | medium | 10,4 min | 1,6 GB |
| keel-dotnet `cs-check --fixtures` (828 ensamblados, 21 319 pruebas) | medium | 8,3 min | 5,4 GB |
| keel-go `go-check --fixtures` (308 variantes, sin caché) | **large** | 14,6 min | 4,7 GB |

Todas van en medium salvo `go-check --fixtures`: con 16 GB comprueba 4 fixtures a la vez en vez de 2. El tamaño de cada red está en `NET_SIZES` de `lib/net-catalog.js`, y `run --size <s>` lo fuerza para todas.

**Trampas medidas:**
- **En el sandbox `/tmp` es un tmpfs de la mitad de la RAM.** Los proyectos que generan las redes (`tmpDir()` de las pruebas) gastaban memoria y lo llenaban: en medium, una aparente falta de memoria; en large, «No space left on device». `run-net.sh` pone `TMPDIR` en el disco.
- **La creación desde una plantilla recién guardada puede agotar la espera** («operation wait budget exceeded»). `createSandbox` reintenta.
- **Linux mide lo que Windows no.** `ts-check` de keel-nest prueba el apagado con SIGTERM solo fuera de Windows, y en el sandbox salió rojo: el servidor termina por la señal y no con 0 (G65 candidato).

## 12. Matriz de stacks, cola, tokens y triage

Una **sonda** se corre con una **matriz**: el mismo diseño con varios stacks, una corrida por entrada. Las sondas viven
en el workspace `../keel-probes`, cada una con su `probes/<sonda>/matrix.yaml` y sus `stacks/`.

```bash
cd ../keel-probes
node ../keel-system/scripts/cloud-runs/cloud-runs.js launch --design . --service job-dispatch-cycles \
     --matrix probes/job-dispatch-cycles/matrix.yaml [--max-parallel 4] [--setup-only]
node ../keel-system/scripts/cloud-runs/cloud-runs.js watch  <lote>      # trae, hace el triage, detiene y lanza la cola
node ../keel-system/scripts/cloud-runs/cloud-runs.js triage <lote>      # rehace TRIAGE.md
node ../keel-system/scripts/cloud-runs/cloud-runs.js resume <lote>      # tras el límite de uso: lanza lo encolado
```

```yaml
# probes/<sonda>/matrix.yaml: en diagonal, cada generador con otro stack
runs:
  - { tech: spring, variant: postgresql, stack: stacks/postgresql.json }
  - { tech: nest,   variant: mysql,      stack: stacks/mysql.json }
```

- **La clave de cada corrida es `<tech>-<variante>`.** Va en el nombre del sandbox y en la carpeta de lo traído.
- **`--max-parallel`** vale 4 por defecto. Las demás corridas quedan `queued`, y `watch` las lanza cuando una termina.
- **El límite de uso de la suscripción.** Si una corrida para por él (lo dicen `agent.err` o el `result` del agente), queda `quota-exhausted` y `watch` deja de lanzar lo encolado: gastaría la cuota para parar igual. `resume` lo retoma.
- **`TRIAGE.md`** sale de lo que dejó cada corrida y NUNCA de su informe:
  - la matriz: la última línea `RESULTADO:` de `score-scenarios.sh`;
  - la huella y `audit` de `corrida-metrics`, con los sellados y reformados sin declarar;
  - `generator-gaps.yaml` y `design-gaps.yaml`;
  - los tokens del `result` de stream-json: salida, entrada y caché, turnos y minutos.
  
  Cómo leerlo: `.claude/skills/harden-generators/references/triage.md`.
- **Probar una matriz nueva sin gastar cuota:** `--setup-only` crea los sandboxes y hace el build de cada variante sin lanzar al agente. Después, `fetch` y `remove`.

El ciclo entero (elegir la sonda, la tanda, el triage, clasificar, arreglar uno a uno y verificar con `nets.js`, y el control) lo conduce la skill `harden-generators`.
