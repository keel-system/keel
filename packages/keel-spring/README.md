# keel-spring

Generador **Spring Boot** para diseños [Keel](https://github.com/keel-system/keel). Es un paquete independiente con CLI propia que reparte el trabajo en dos fases, separadas por un `cd`: `build` —ejecutado en el workspace de diseño— valida el diseño, pregunta el stack al diseñador y genera de forma **determinista**, dentro de `services/<servicio>-spring/`, el scaffolding **transversal al stack** — todo lo necesario para levantar el proyecto con arquitectura hexagonal + CQRS (Gradle con las dependencias del stack elegido y springdoc, perfiles `local`/`develop`/`production`/`test`, dominio puro + espejo de persistencia con puerto/adaptador —`XxxJpa` con base relacional, `XxxDocument` con base documental, según el `persistence.default.model` que declara el **diseño**, no el stack—, commands/queries + handlers stub vía `UseCaseMediator`, controllers `V1`, jerarquía de errores con `@RestControllerAdvice`, puertos de publicación de eventos con stub) — más el conocimiento del agente (skill propia, agentes, conventions y las skills por tecnología del stack), **proyectado a cada harness soportado** —Claude Code y opencode— desde una fuente única y neutral, y un snapshot del diseño en `specs/`. **En el workspace de diseño no se instala nada**: el conocimiento del generador vive solo dentro del proyecto que produce. El código que depende de la infraestructura elegida (publishers/listeners del broker, adaptador de storage) y la lógica de negocio los completa el agente (Claude Code) ejecutando `/keel-generate-spring` **dentro del proyecto**, que orquesta cinco subagentes instalados por `build`: `keel-spring-code` (código, sin pruebas unitarias, guiado por las skills `keel-spring-<tech>` instaladas en el proyecto según `keel-stack.json`) en paralelo con `keel-spring-infra` (levanta la infraestructura de prueba de `infra/` con docker o podman) y con `keel-spring-tests` (traduce **una vez** los escenarios `FL-*` de `validation-scenarios.md` a pruebas de integración JUnit en `src/integrationTest/`, en caja negra y sin leer `src/main/java` — el source set deja `main` fuera de su `compileClasspath`, así que compilan en paralelo con el código y la caja negra es estructural), después la puntuación de escenarios, que **no es un agente**: el orquestador ejecuta `infra/score-scenarios.sh` (corre `./gradlew integrationTest` —la app la arranca JUnit, con reset de datos por flujo vía `infra/reset-db.sh`— y compone la matriz desde el XML de JUnit, con la salida de Gradle al log para no cargarle el contexto), y **solo si sale algo en rojo** invoca `keel-spring-validate`, que arbitra cada fallo en `culprit: code | test | harness | design`; al final `keel-spring-quality` (pase de calidad no-conductual, los escenarios como no-regresión propia, más el esquema, que cambia con el modelo de persistencia: con base **relacional** redacta el baseline de migraciones —build deja el mecanismo Flyway con `db/migration/` vacío; el agente lo exporta de las entidades finales con `infra/export-schema.sh` y lo doble-checkea en estático, y la prueba en vivo es del diseñador porque exigiría borrar el volumen de la misma base sobre la que corre su no-regresión—; con base **documental** no hay baseline que redactar y lo que hace es **verificar los índices vivos** con `infra/export-indexes.sh`, que solo lee). El criterio de terminado es `./gradlew build -x test` en verde más `./gradlew integrationTest` con el 100% de los escenarios end-to-end en OK; la suite de pruebas **unitarias** es un proceso independiente y posterior a que el diseñador valide el servidor. Cada subagente reporta con un bloque estructurado (`status`/`blockers`/`failures`) sobre el que la skill orquestadora decide avances y relanzamientos.

## Uso

```bash
npm i -g @keel-system/keel-spring

# 0) antes de cerrar el diseño — no escribe nada, y contesta lo que hasta ahora
#    solo se veía al generar: qué del diseño no materializa keel-spring, y qué va a
#    quedar como trabajo del agente porque el diseño no lo decide
keel-spring check specs/<servicio>
keel-spring check specs/<servicio> --database mysql   # contra el motor que vayas a usar
keel-spring check specs/<servicio> --strict           # cualquier aviso es rojo: puerta de CI

# 1) en un workspace Keel (keel init), con el diseño terminado (keel validate --ready en verde):
keel-spring build specs/<servicio>
# → comprueba la compatibilidad DSL y ejecuta la validación (schemas + referencias cruzadas)
# → exige el diseño LISTO: si keel validate --ready sale en rojo, se niega sin escribir nada
#   (--accept-unready genera igualmente, y queda estampado en keel-generated.json)
# → cuestionario de stack (BD/broker/auth/cache/storage, solo lo que el diseño necesita) → keel-stack.json
# → genera services/<servicio>-spring/: scaffolding transversal al stack estilo Spring Initializr
#   (wrapper de Gradle incluido + infraestructura de prueba en infra/; compila y arranca tal cual),
#   más el conocimiento del agente (skill, agentes, conventions, skills del stack), proyectado
#   a cada harness soportado, y snapshots de specs/ y docs/
# → el workspace de diseño no recibe ningún archivo

# 2) dentro del proyecto generado:
cd services/<servicio>-spring

# y en Claude Code, abierto en esa raíz:
#   /keel-generate-spring   → sin argumentos; orquesta código + infraestructura + validación funcional
```

Para arrancarlo a mano en cualquier momento: `docker compose -f infra/docker-compose.yaml up -d && ./gradlew bootRun`.

**La puerta de «diseño listo».** `build` se niega a generar, **y también a refrescar**, un diseño que no pasa `keel validate --ready`: le falta revisión, análisis de huecos, registro estructural, escenarios con su matriz, careo o `DESIGN.md` de su versión. Si hay que generar igualmente, `--accept-unready` lo permite y lo deja escrito en `keel-generated.json` (`design.acceptedUnready`, junto a los ids que faltaban): lo que reporte esa corrida puede ser del diseño y no del método. `build --check` no escribe, así que solo informa. `keel-spring check` predice ese mismo veredicto: un diseño no listo sale en rojo, con o sin `--strict`.

`build --defaults` (o sin terminal interactiva) omite el cuestionario con los defaults (PostgreSQL, Kafka, Keycloak, Redis). `build` es idempotente y de regeneración segura: no sobrescribe el código ya implementado por el agente salvo con `--force`; el stack persistido en `keel-stack.json` se reutiliza sin repreguntar, y los snapshots de `specs/` y `docs/` se refrescan siempre.

### Evolucionar un proyecto ya generado

Si el diseño cambia después de terminar la generación (`/keel-evolve` en el workspace), no se regenera desde cero:

```bash
keel-spring build specs/<servicio> --refresh --prune   # desde el workspace
cd services/<servicio>-spring
/keel-generate-spring                                  # entra en modo evolución
```

`--refresh` pone al día lo que build generó y nadie tocó. Lo que el agente tocó y el generador cambió (un conflicto) no se pisa: su versión nueva queda en `build/keel-refresh/` y la ruta entra en `pendingMerge` de `keel-generated.json`. `--prune` borra lo que build ya no emite, solo si nadie lo tocó. Si el diseño empieza a pedir una categoría nueva del stack (p. ej. un broker), build la pregunta, y solo esa. El resultado es `build/keel-refresh/EVOLUTION.md`, con el delta del diseño, los escenarios afectados, las fusiones y los huérfanos que el agente tiene que retirar; con él la skill trabaja sobre lo que cambió y puntúa la suite completa como no-regresión. `--check` sale en rojo mientras quede una evolución o una fusión pendiente.

## Plataforma del proyecto generado

Spring Boot **4.1.2** (Framework 7, Security 7, Hibernate 7.4, Jackson 3, Flyway 12, Micrometer 1.17, JUnit 6) sobre **Java 25 LTS** y **Gradle 9.8.2**, con el wrapper vendorizado y su distribución verificada por sha256. Desde la 0.3.0 el proyecto aprovecha lo que Boot 4.1 y Java 25 aportan en rendimiento o seguridad, cada pieza medida contra un motor real y falsada:

- **Conexión JDBC perezosa** (`spring.datasource.connection-fetch: lazy`, variable `DB_CONNECTION_FETCH`, solo con base relacional): la conexión sale del pool en la primera sentencia SQL, no al abrir la transacción, así que un rechazo del dominio no ocupa el pool.
- **Filtro de direcciones salientes** (anti-SSRF): los clientes de `http-clients` y la pasarela de pago no salen nunca al endpoint de metadatos de la nube ni a direcciones link-local o any-local; la lista se amplía con `OUTBOUND_DENIED_ADDRESSES`. Es defensa en profundidad: no protege de un DNS rebinding.
- **Caché AOT** entrenada dentro de `deploy/Dockerfile` (perfil `aot-training`, sin infraestructura): el arranque de Spring baja de ~7,1 s a ~3,1 s.
- **Cabeceras de objeto compactas** (`-XX:+UseCompactObjectHeaders`) en la imagen, con las mismas banderas en el entrenamiento y en el arranque.

Para completar y validar el proyecto hace falta un **JDK 25** y Docker o Podman. Un proyecto generado por una versión anterior (Java 21) no se rechaza: `build --refresh` pone al día el toolchain y el wrapper, avisa del salto, y el código del agente no cambia. Un proyecto anterior a la 0.2.0 (Spring Boot 3) sí se rechaza al refrescar.

## Compatibilidad

| Paquete | DSL Keel | Proyecto generado |
|---------|----------|-------------------|
| keel-spring 0.5.x | `keel: "2.33"` | Spring Boot 4.1.2 · Java 25 · Gradle 9.8.2 |
| keel-spring 0.4.x | `keel: "2.32"` | Spring Boot 4.1.2 · Java 25 · Gradle 9.8.2 |
| keel-spring 0.3.x | `keel: "2.24"` | Spring Boot 4.1.2 · Java 25 · Gradle 9.8.2 |
| keel-spring 0.2.x | `keel: "2.23"` | Spring Boot 4.1.2 · Java 21 |

Una sola versión, en espejo de lo que acepta `keel validate`: los schemas del DSL no gatean primitivos por versión, así que aceptar las anteriores haría que el campo `keel` de un manifiesto declarase una intención que nada comprueba. El razonamiento completo, en `docs/dsl-reference.md § Historial de versiones`.

El contrato completo del generador está en [`assets/generators/spring/README.md`](https://github.com/keel-system/keel/blob/main/packages/keel-spring/assets/generators/spring/README.md). Para crear un generador de otra tecnología con este mismo patrón: `docs/building-a-generator.md` del workspace (o `packages/keel-core/assets/core/docs/building-a-generator.md` en el monorepo).
