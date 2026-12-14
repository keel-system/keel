# Redes de cada paquete

Los `*-check` y demás scripts de cada paquete, trasladados de `CLAUDE.md` § Comandos de desarrollo, donde siguen los comandos generales. Qué mide cada uno, qué encontró y con qué mutaciones está falsado: en `.claude/rules/` (`spring-arnes-y-gates.md` y la regla de cada generador).

## keel-core

```bash
npm run timer-sql-check --workspace packages/keel-core    # las SENTENCIAS del cronómetro (gen/timer-store.js) contra PostgreSQL y MySQL reales: armado, recurrente, reclamo, arriendo, valla, aparcado, siguiente vencimiento, purga, arnés y SKIP LOCKED entre dos sesiones (`-- --database=<motor>`, `-- --sabotage=no-skip-locked|no-fence|park-order`; y el guion de la CONTENCIÓN DE VERSIÓN del arnés, `gen/version-contention.js`, con `--sabotage=contention-no-wait|contention-no-lock`) (podman/docker, ~2 min)
```

## keel-spring

```bash
npm run compile-check-subjects --workspace packages/keel-spring # el CORPUS entero (cada fixture y cada sujeto compartido, matriz de formas incluida), una pasada por diseño con kafka y caché de verdes en node_modules/.cache/keel-spring-compile-check (`node scripts/compile-check.js --subjects=<a,b>` para unos pocos; `--no-cache`)
npm run broker-check --workspace packages/keel-spring     # levanta la infra y ejercita los tres brokers (podman/docker)
npm run mail-check --workspace packages/keel-spring       # levanta Mailpit y lee el buzón por SMTP real, y EJECUTA el adaptador y el renderizador emitidos: los marcadores con una llave detrás (MK-*) y el Message-ID propio (MID-*) (`node scripts/mail-check.js [fixture] --sabotage=marker-brace|message-id`: verde = cae en exactamente sus casos) (JDK, podman/docker)
npm run store-check --workspace packages/keel-spring      # relay del outbox, almacenes de idempotencia y reclamo de reconciliación
npm run mongo-check --workspace packages/keel-spring      # ejercita los scripts de mongosh que emite el arnés
npm run telemetry-check --workspace packages/keel-spring  # arranca la app y mide la TELEMETRÍA (único check que la arranca)
npm run mapping-check --workspace packages/keel-spring    # pregunta al motor si el MAPEO es el que el diseño pidió
npm run index-check --workspace packages/keel-spring      # ejercita la UNICIDAD CONDICIONADA en sus dos ramas
npm run deploy-check --workspace packages/keel-spring     # levanta deploy/ entero y le pregunta AL BACKEND
npm run security-check --workspace packages/keel-spring   # la SEGURIDAD de extremo a extremo contra el proveedor REAL de prueba, Keycloak y el emulador de Cognito (`-- --auth=keycloak|cognito`): discovery, JWKS, emisor, 401/403, identidad, personas de tokenAs y, con Cognito, el ID token rechazado; falsada con la regla rebajada y sin token_use (JDK, podman/docker, minutos)
npm run payment-check --workspace packages/keel-spring    # EJECUTA el adaptador y el verificador de avisos de cada pasarela contra una pasarela falsa del JDK (JDK, sin contenedores)
npm run envelope-check --workspace packages/keel-spring   # EJECUTA el lector de la envoltura Keel de entrada (EventEnvelope.parse, G132) con la prueba emitida EventEnvelopeParseTest (`node scripts/envelope-check.js --sabotage=event-id-optional|not-retryable`) (JDK, sin contenedores)
npm run claim-check --workspace packages/keel-spring      # ejercita los RECLAMOS generados contra el motor real
npm run finder-check --workspace packages/keel-spring     # EJECUTA los finders de las búsquedas (DSL 2.22) y la página vacía contra PostgreSQL, MySQL y MongoDB (un sabotaje, por diseño y sin npm, que encadena tres órdenes y `--` solo llega a la última: `node packages/keel-spring/scripts/finder-check.js <diseño> --sabotage=finder-where|finder-literal|empty-page`; y la búsqueda de 2.32 sobre `catalog-search`/`-mongo` (`[--database=mysql]`, `--sabotage=finder-in|finder-ne-null|finder-search-literal|finder-search-regex|so-*|order-collation`: verde = cae en exactamente sus casos FS-*/SO-*))
npm run read-scope-check --workspace packages/keel-spring  # EJECUTA la lectura acotada (DSL 2.27): RS-1 a RS-8 contra el adaptador en PostgreSQL, MySQL y MongoDB, y RS-9 a RS-11 en el borde (clave de caché, ReadScopes desde un token, el 403), sobre los diseños de keel-core/test/helpers/read-scope-designs.js (`node packages/keel-spring/scripts/read-scope-check.js <diseño> [--database=mysql] --sabotage=rs-*`: verde = cae en exactamente sus casos) (podman/docker, JDK, minutos)
npm run precondition-check --workspace packages/keel-spring # EJECUTA la escritura condicional (DSL 2.25): CW-1 a CW-5 contra el adaptador en PostgreSQL, MySQL y MongoDB, y CW-6 a CW-11 en el borde (MockMvc, CORS, caché), sobre los diseños de keel-core/test/helpers/conditional-write-designs.js (`node packages/keel-spring/scripts/precondition-check.js <diseño> --sabotage=cw-*`)
npm run history-check --workspace packages/keel-spring      # EJECUTA el HISTORIAL DE CAMBIOS (DSL 2.29): HI-1 a HI-10 contra PostgreSQL, MySQL y MongoDB sobre los diseños de keel-core/test/helpers/history-designs.js (`node packages/keel-spring/scripts/history-check.js <diseño> [--database=mysql] --sabotage=hi-*`: verde = cae en exactamente sus casos)
npm run relief-check --workspace packages/keel-spring       # EJECUTA el RELEVO de un índice único condicionado sobre una HIJA (G12): el save de la raíz contra PostgreSQL y MySQL sobre mailer-child-conditional, la condición pasando entre dos hijas y una hija nueva que entra (`node packages/keel-spring/scripts/relief-check.js [--database=mysql] --sabotage=child-relief`: verde = caen sus dos sondas) (podman/docker, JDK, minutos)
npm run invariant-check --workspace packages/keel-spring    # EJECUTA la GUARDA DEL AGREGADO (DSL 2.31): los vectores IC-1 a IC-11 y CP-1 a CP-5 de keel-core/test/helpers/entity-check-designs.js contra PostgreSQL, MySQL y MongoDB por el save del puerto (`node packages/keel-spring/scripts/invariant-check.js <diseño> [--database=mysql] --sabotage=ic-*|cp-*`: verde = cae en exactamente sus casos; lo que keel-spring enmascara de `ic-after-write` lo dice el script con su motivo)
npm run timer-check --workspace packages/keel-spring        # EJECUTA el CRONÓMETRO y los PLAZOS (DSL 2.26): DL-1 a DL-10 y R1 contra PostgreSQL, MySQL y MongoDB sobre el par verification-codes (`node packages/keel-spring/scripts/timer-check.js <fixture> [--database=mysql] --sabotage=dl-boundary|dl-no-guard|dl-no-revalidate|dl-no-lease|dl-outside-tx`: verde = cae en exactamente sus casos)
node packages/keel-spring/scripts/claim-check.js <fixture> [--database=<motor>] [--keep]   # una sola pasada
```

## keel-nest

```bash
npm run ts-check --workspace packages/keel-nest  # genera, instala, compila, prueba y ARRANCA el proyecto Nest contra PostgreSQL (red, podman/docker, minutos)
npm run db-check --workspace packages/keel-nest  # la persistencia de keel-nest contra PostgreSQL y MySQL reales, finders incluidos (`-- --subject=<s>`, `-- --sabotage=finder-*`) (podman/docker)
npm run harness-check --workspace packages/keel-nest  # el ARNÉS de keel-nest: infra/ real, flujos sonda y cada código de score-scenarios.sh (podman/docker, minutos)
npm run broker-check --workspace packages/keel-nest   # la MENSAJERÍA de keel-nest contra RabbitMQ, Kafka y LocalStack reales (`-- --broker=kafka` para uno): consumo con reintento y descarte, outbox con el broker caído, helpers del arnés (podman/docker, minutos)
npm run security-check --workspace packages/keel-nest # la SEGURIDAD de keel-nest contra un Keycloak real: realm sembrado, tokens del arnés, 401/403 e identidad (podman/docker, minutos)
npm run stub-check --workspace packages/keel-nest     # el ARNÉS del proveedor de prueba, el adaptador saliente y la pasarela de pago de prueba (las dos) contra un WireMock real (podman/docker, ~1 min)
npm run doc-harness-check --workspace packages/keel-nest  # el ARNÉS documental de keel-nest contra la infra/ real: mongoEval, reset, rescate, reconciliación y puntuación (podman/docker, ~4 min)
npm run doc-check --workspace packages/keel-nest      # la persistencia DOCUMENTAL de keel-nest contra un MongoDB real en replica set: índices vivos, documento crudo contra el contrato, versión, unicidad, carrera y los almacenes del generador (podman/docker, ~3 min)
npm run mail-check --workspace packages/keel-nest     # el CORREO de keel-nest contra un Mailpit real: adaptador, renderizador y arnés emitidos (`-- --sabotage=<id>` para falsarlo) (podman/docker, ~1 min)
npm run cache-check --workspace packages/keel-nest    # la CACHÉ de keel-nest contra Redis y Valkey reales: entrada, TTL, acierto, vaciado, reset y store caído (`-- --cache=redis`, `-- --sabotage=<id>`) (podman/docker, ~1 min)
npm run telemetry-check --workspace packages/keel-nest # la TELEMETRÍA de keel-nest con la app arrancada contra PostgreSQL y MySQL reales: series, exemplar, pool, traza, logs, puerto de gestión (podman/docker, ~5 min)
npm run deploy-check --workspace packages/keel-nest    # deploy/ de keel-nest ENTERO y las preguntas al backend que comparte con keel-spring (keel-core/gen/deploy-probes.js) (podman/docker, minutos)
```

## keel-dotnet

```bash
npm run db-check --workspace packages/keel-dotnet  # los ADAPTADORES de keel-dotnet contra PostgreSQL y MySQL reales: sondas xUnit generadas desde el modelo y el catálogo del motor contra el esquema emitido (`-- --database=mysql`, `-- --only=<fixture>`, `-- --sabotage=<id>`) (podman/docker, minutos)
npm run doc-check --workspace packages/keel-dotnet # la persistencia DOCUMENTAL de keel-dotnet contra un MongoDB real en replica set: documento crudo contra el contrato, índices vivos, versión, unicidad, carrera y auditoría (`-- --only=<sujeto>`, `-- --sabotage=<id>`) (SDK 10, podman/docker, ~3 min)
npm run doc-harness-check --workspace packages/keel-dotnet # el ARNÉS documental de keel-dotnet contra la infra/ real: MongoEval, reset, rescate, reconciliación, puntuación e índices vivos (`-- --sabotage=<id>`) (SDK 10, podman/docker, ~4 min)
npm run cs-check --workspace packages/keel-dotnet  # genera, restaura, compila sin warnings, prueba, comprueba licencias (transitivas), genera el baseline con dotnet ef y ARRANCA el proyecto .NET contra PostgreSQL (`-- --database=mysql`: contra MySQL) (SDK 10, red y podman/docker, minutos)
npm run security-check --workspace packages/keel-dotnet # la SEGURIDAD de keel-dotnet contra un Keycloak real: realm sembrado, Credentials.cs del arnés (TokenFor, TokenAs, TokenWithScope), 401/403 e identidad, falsado (SDK 10, podman/docker, minutos)
npm run harness-check --workspace packages/keel-dotnet  # el ARNÉS de keel-dotnet: infra/ real, flujos sonda caja negra, cada código de score-scenarios.sh y el baseline de dotnet ef verificado y falsado (SDK 10, podman/docker, ~6 min)
npm run broker-check --workspace packages/keel-dotnet   # la MENSAJERÍA de keel-dotnet contra RabbitMQ, Kafka y LocalStack reales (`-- --broker=kafka` para uno): sondas del dispatcher y del listener en BrokerBindings.cs, flujos sonda con los helpers del arnés puntuados por score-scenarios.sh, falsado (SDK 10, podman/docker, minutos)
npm run stub-check --workspace packages/keel-dotnet     # el ARNÉS del proveedor de prueba (Support/HttpStub.cs, compilado solo) y el adaptador saliente de stock-reservation, y la pasarela de pago de prueba (Support/PaymentGateway.cs) con el adaptador y el verificador de payment-checkout en las dos pasarelas, contra un WireMock real (`-- --sabotage=<id>`) (SDK 10, podman/docker, ~3 min)
npm run cache-check --workspace packages/keel-dotnet    # la CACHÉ de keel-dotnet contra Redis y Valkey reales: el store y el adaptador emitidos de catalog-extended, entrada con su TTL y su JSON, acierto, vaciado, reset y store caído (`-- --cache=redis`, `-- --sabotage=<id>`) (SDK 10, podman/docker, ~2 min)
npm run mail-check --workspace packages/keel-dotnet     # el CORREO de keel-dotnet contra un Mailpit real: adaptador SMTP, renderizador y arnés del buzón (Support/Mail.cs, compilado solo) de notification-mailer (`-- --sabotage=<id>`) (SDK 10, podman/docker, ~2 min)
npm run telemetry-check --workspace packages/keel-dotnet # la TELEMETRÍA de keel-dotnet con la app arrancada contra PostgreSQL y MySQL y un colector OTLP falso que lee protobuf: series, exemplar, runtime, el pool de Npgsql y de MySqlConnector, traza, logs y puerto de gestión (`-- --sabotage=<id>`) (SDK 10, podman/docker, ~4 min)
npm run deploy-check --workspace packages/keel-dotnet    # deploy/ de keel-dotnet ENTERO y las preguntas al backend que comparte con keel-spring y keel-nest (keel-core/gen/deploy-probes.js) (SDK 10, podman/docker, minutos)
```

## keel-go

```bash
npm run go-check --workspace packages/keel-go     # genera, tidy (sin mover un directo), gofmt/vet/staticcheck vacíos, build sin cgo, pruebas con gotestsum, -race en un contenedor golang, frontera falsada, govulncheck, licencias (también de las herramientas) y ARRANCA el binario (Go y red, podman/docker para -race; `-- --no-race`)
npm run db-check --workspace packages/keel-go      # la PERSISTENCIA de keel-go contra un PostgreSQL o un MySQL real (`-- --database=mysql`): el esquema (baseline de goose contra el catálogo del motor, Down que vacía), la evolución con una base desplegada (la baseline reescrita no llega, el paso sí) y una sonda Go por sujeto que EJECUTA los adaptadores (ida y vuelta, versión, unicidades, fusión, finders DSL 2.22, interbloqueo, tope) (`-- --only=<fixture>`, `-- --sabotage=<id>`: verde = el sabotaje cae en rojo con sus sondas) (Go, podman/docker, ~3 min)
npm run harness-check --workspace packages/keel-go # el ARNÉS de keel-go: infra/ real, flujos sonda caja negra (tests/integration, -tags integration), check-flows en sus cuatro desenlaces y cada código de score-scenarios.sh (`-- --database=mysql`, `-- --sabotage=history|skip|capture`) (Go, podman/docker, ~3 min)
npm run security-check --workspace packages/keel-go # la SEGURIDAD de keel-go contra un Keycloak real: realm sembrado, credentials_test.go (TokenFor, SecondTokenFor, TokenAs y ServiceCredential con la matriz test-m2m-*), 401/403 e identidad, falsado (Go, podman/docker, ~6 min)
npm run broker-check --workspace packages/keel-go   # la MENSAJERÍA de keel-go contra RabbitMQ, Kafka y LocalStack (SNS/SQS) reales (`-- --broker=snssqs` para uno): sondas del dispatcher y del listener en cmd/server/broker.go, flujos sonda con los helpers de tests/integration/messaging_test.go puntuados por score-scenarios.sh, falsado (`-- --only-sabotage=<id>`) (Go, podman/docker, minutos)
npm run stub-check --workspace packages/keel-go     # el ARNÉS del proveedor de prueba de keel-go (tests/integration/http_stub_test.go) y el adaptador saliente de stock-reservation, y la pasarela de prueba (tests/integration/payment_gateway_test.go) con el adaptador y el verificador de payment-checkout en las dos pasarelas, contra un WireMock real (`-- --sabotage=initial-state|fault|transport-retry|payment-body|payment-forged`: verde = cae en exactamente sus sondas) (Go, podman/docker, ~30 s)
npm run doc-check --workspace packages/keel-go      # la persistencia DOCUMENTAL de keel-go contra un MongoDB real en replica set: documento crudo contra documentShape, índices vivos, transacción, almacenes, reclamos y guarda (`-- --only=<fixture>`, `-- --sabotage=<id>`) (Go, podman/docker, ~5 min)
npm run doc-harness-check --workspace packages/keel-go # el ARNÉS documental de keel-go sobre job-dispatch-mongo con su infra/ real: MongoEval, reset que conserva índices, rescate y export-indexes.sh (`-- --sabotage=print|put|missing|index`) (Go, podman/docker, ~4 min)
npm run mail-check --workspace packages/keel-go     # el CORREO de keel-go contra un Mailpit real: adaptador SMTP (envío parcial incluido) y renderizador Handlebars (`-- --sabotage=subject|escape|partial|fallback`) (Go, podman/docker, ~1 min)
npm run cache-check --workspace packages/keel-go    # la CACHÉ de keel-go contra Redis y Valkey reales: el store y la caché emitidos de catalog-extended, entrada con su TTL y su JSON, acierto, vaciado, reset y store sin contestar (`-- --cache=redis`, `-- --sabotage=retries|ttl`) (Go, podman/docker, ~1 min)
npm run telemetry-check --workspace packages/keel-go # la TELEMETRÍA de keel-go con la app arrancada contra PostgreSQL y MySQL y un colector OTLP falso que lee protobuf: series, exemplar, runtime, el pool de database/sql, traza, logs ECS y puerto de gestión (`-- --sabotage=pool-name|management|server-parent`) (Go, podman/docker, ~4 min)
npm run deploy-check --workspace packages/keel-go    # deploy/ de keel-go ENTERO (imagen distroless) y las preguntas al backend que comparte con los otros tres (keel-core/gen/deploy-probes.js) (Go, podman/docker, minutos)
```

## keel-recover

```bash
npm run golden --workspace packages/keel-recover       # reescribe lo esperado de fixtures/legacy/ (`-- --check`: solo compara); revisar el diff
npm run bench-check --workspace packages/keel-recover  # fingerprint y env-deps sobre los tres legacys de ../keel-recover-lab contra las referencias a mano del inc. 1 (puro, sin red)
npm run verify-check --workspace packages/keel-recover # el JUEZ (verify) contra el sandbox real de fixtures/sandbox/node-mongo, en verde y con 4 sabotajes, cada uno en rojo con su criterio (`-- --only=<id>`; `-- --database=postgresql`: contra el gemelo con PostgreSQL, fixtures/sandbox/node-postgres; `-- --database=mysql`: contra el de MySQL, fixtures/sandbox/node-mysql, con un sabotaje más —la huella que lee el contador en caché, M-02— y las medidas de `scripts/mysql-measures.js`: ENUM, CHECK, fecha cero, TIMESTAMP en otra zona, ON UPDATE, MyISAM con trigger y la restauración con una transacción abierta) (podman/docker, red para el build, ~5 min)
npm run bench-verify --workspace packages/keel-recover # el juez contra los tres sandboxes del banco de ../keel-recover-lab, desde copias: JaCoCo y nyc en vivo (podman/docker, minutos)
npm run probe-check --workspace packages/keel-recover  # introspect y probe contra el sandbox real de fixtures/sandbox/node-effects (Mongo, RabbitMQ, WireMock, Mailpit): cada efecto grabado, repetible, un sabotaje por canal en rojo con su PRB-* y la carrera de P-007, que solo se ve con los pasos paralelos en un solo curl (sabotaje `parallel-exec`) (`-- --only=<id>`; `-- --database=postgresql`: contra el gemelo con PostgreSQL, fixtures/sandbox/node-postgres; `-- --database=mysql`: contra el de MySQL, fixtures/sandbox/node-mysql, con el duplicado con otra caja, ON UPDATE grabado como del motor, el trigger sobre MyISAM y la fecha cero) (podman/docker, red para el build, ~15 min)
npm run characterize-check --workspace packages/keel-recover # characterize contra el sandbox real de fixtures/sandbox/node-mongo con el diseño de juguete de test/helpers/stock-design.js: los cuatro flujos en verde, el sello leído por keel-core y cuatro sabotajes (un keep, un fix sin defecto, el snapshot borrado y otra huella), cada uno en rojo con exactamente sus flujos (`-- --only=<id>`; `-- --database=postgresql`: contra el gemelo con PostgreSQL, fixtures/sandbox/node-postgres; `-- --database=mysql`: contra el de MySQL, fixtures/sandbox/node-mysql) (podman/docker, red para el build, minutos)
npm run target-db-check --workspace packages/keel-recover # el VACIADO y la CARGA de la paridad (`empty`, `loadScript`) contra un MySQL real, con el esquema que crean keel-dotnet (dotnet ef) y keel-spring (Hibernate) para shop-api y su infra/fixtures.sql (`-- --generator=dotnet|spring`, `-- --sabotage=skip-table`) (SDK 10, JDK, podman/docker, red, minutos)
```
