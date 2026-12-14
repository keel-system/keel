# Dónde se añade cada cosa — Arnés y gates

Receta completa de las filas de `CLAUDE.md` § Dónde se añade cada cosa cuya columna «detalle» es `arnés`. El índice de una línea por caso sigue en `CLAUDE.md`; el razonamiento, en `.claude/rules/spring-arnes-y-gates.md`.

<a id="arnes-1"></a>
### Cambio en `infra/` (compose, `up.sh`/`down.sh`, toolbox, `validate-infra.sh`, `reset-db.sh`)

`keel-core/src/lib/gen/infra-scripts.js` (NEUTRAL: la misma `infra/` para los dos generadores; lo que cambia entre ellos son textos de su PLATAFORMA: `SPRING_INFRA` en `keel-spring/src/scaffold/devtools.js`) + `keel-core/test/infra-scripts.test.js` + `keel-spring/test/reset-purges.test.js`. Los destinos salen de `subscriptionDestination()`, nunca compuestos a mano; el historial de migraciones es el placeholder `{history}` del catálogo

<a id="arnes-2"></a>
### Cambio en la salida de `score-scenarios.sh` o en `FailureCapture`

La LECTURA del XML JUnit (los dos awk y el sello de `specs/`) es neutral: `keel-core/src/lib/gen/junit-scoring.js` + `keel-core/test/junit-scoring.test.js`, que la ejecuta con los dos órdenes de atributos (Gradle y Vitest). El recuento del `RESULTADO` también es neutral (`SCENARIO_COUNTS`): por escenario DECLARADO, con cada fila en el id declarado más largo que la contiene, y no por prueba (G117: un `it.each` de casos `FL-DRF-001-V` contaba 29 sobre 12). El resto es de cada generador: `keel-spring/src/scaffold/integration-tests.js` + `test/score-non-scenario-message.test.js` (tocar ese Java obliga a `compile-check`); `keel-nest/src/scaffold/integration-tests.js` + `test/integration-harness.test.js`, y después `npm run harness-check`

<a id="arnes-3"></a>
### Cambio en la PRUEBA EMITIDA DE LA API de keel-spring (`ApiTests`, G148: los casos de `keel-core/gen/api-cases.js`, los mismos que ejecutan keel-nest, keel-dotnet y keel-go)

`keel-spring/src/scaffold/api-tests.js` (MockMvc sobre el contexto del perfil `test`; con JWT, `jwt()` de `spring-security-test` con `fullAccessClaims` y las authorities del plan; los puertos que escribe el agente sin stub, como `FileStorage`, van con `@MockitoBean`; con una clave de API no se emite) + `keel-spring/test/api-tests.test.js` (forma y paridad de los casos con keel-nest; las reglas que lee `api-cases` son `inputRules`, no las anotaciones de `inputValidation`); la red que la EJECUTA es `npm run api-check --workspace packages/keel-spring` (JDK y red, `--sabotage=not-found|method-not-allowed|rule-pattern`). Desde G149 los casos incluyen una regla de entrada de cada tipo (`invalidRules`: patrón, longitud máxima y cotas de un entero, con el mensaje de Bean Validation de `RULE_MESSAGES`), que pintan las cuatro pruebas emitidas; `keel-core/test/api-rule-cases.test.js`

<a id="arnes-4"></a>
### Cambio en `awaitTimerTick` del arnés (esperar a que TERMINE un disparo del cronómetro, G156)

La sentencia neutral `tickPending` de `keel-core/src/lib/gen/timer-store.js` (lo vencido o lo arrendado de un kind, sin lo aparcado) y su script documental `timerTickPendingScript` (`gen/mongo-probes.js`, sin envolver: el `mongoEval` de los arneses ya lo hace), medidos con `npm run timer-sql-check` (TT-1 a TT-3, `--sabotage=tick-no-lease`). En cada arnés, junto a `fireTimer`: `timerFireSection` de keel-spring (`integration-tests.js`) y de keel-nest (`timer.js`), `fireTimerMembers` de keel-dotnet y `fireTimerMember` de keel-go (`timer.js`). Lo dicen los cuatro agentes de pruebas

<a id="arnes-5"></a>
### Cambio en `setField` del arnés (cambiar un campo de una fila por detrás del servicio, G142)

Lo neutral en `keel-core/src/lib/gen/set-field.js` (`settableFields`: los escalares de una raíz relacional con su columna; `setFieldStatement`, que cuenta al final si la fila existe —no `ROW_COUNT()`, que en MySQL da 0 con el mismo valor—; `SET_FIELD_MISS`), medido con `npm run timer-sql-check` (SF-1 a SF-5, `--sabotage=set-field-row-count|set-field-all-rows`). En cada arnés: `setFieldSection` de keel-spring (`integration-tests.js`), `src/scaffold/set-field.js` de keel-nest, keel-dotnet y keel-go; la paridad sin base en `keel-go/test/set-field-parity.test.js`. En documental (G166): `settableDocumentFields` y `setFieldScript` (la colección y la ruta del modelo, `matchedCount`, el texto en base64 con `SET_FIELD_TEXT_VALUE`) por el `mongoEval` de cada arnés, medidos con MONGO-15 de `mongo-check` y `keel-core/test/mongo-eval-scripts.test.js`. Lo dicen los cuatro agentes de pruebas

<a id="arnes-6"></a>
### Cambio en la CONTENCIÓN DE VERSIÓN del arnés (`contendVersion`/`ContendVersion`: forzar que un listener choque por bloqueo optimista, G136 de extremo a extremo)

Lo neutral en `keel-core/src/lib/gen/version-contention.js` (el guion de UNA sesión que bloquea la fila, espera a un bloqueado con `pg_blocking_pids` o `performance_schema.data_lock_waits` y sube `lock_version`; la sonda NOWAIT; `contentionTargets`, las raíces relacionales versionadas que escribe una suscripción; `contentionCliArgv`, que entra como root en MySQL; el escritor de prueba y los casos `CT-*` con sus sabotajes), medido con `npm run timer-sql-check` (`--sabotage=contention-no-wait|contention-no-lock`). En cada arnés: `contentionSection` de `keel-spring/src/scaffold/integration-tests.js` (archivo copiado al contenedor), `keel-nest/src/scaffold/version-contention.js` y `keel-dotnet/src/scaffold/version-contention.js` (el guion por la entrada estándar; en .NET con UTF-8 explícito, porque la de la consola de Windows corrompía las tildes) y `keel-go/src/scaffold/version-contention.js` (`tests/integration/contention_test.go`). La red de cada uno es `npm run contention-check` (stock-reservation, `--database=mysql`, `--sabotage=contention-wait-zero|contention-ignore-exit`, cada uno en exactamente su caso) y la paridad sin base `keel-go/test/version-contention-parity.test.js`. Sin cuota: el redespacho con el listener real lo medirá la sonda de la fase 4 (`PLAN-CICLO-CON-SONDAS.md`)

<a id="arnes-7"></a>
### Nuevo eje de repetición o de compensación

Son **seis** mecanismos distintos: comprobar a cuál pertenece el caso antes de añadir nada. El gate es `keel-spring/src/scaffold/idempotency-check.js` → `infra/check-idempotency.sh`, y un mecanismo nuevo se añade a su matriz **y se falsa**

<a id="arnes-8"></a>
### Cambio en un comando de broker (flags, endpoints, cuerpos de petición)

`keel-core/src/lib/gen/broker-probes.js` (neutral, lo comparten todos los generadores; la versión Java de los literales y cuerpos está en `keel-spring/src/lib/broker-probes.js`) — **nunca** un literal en `integration-tests.js`; después `npm run broker-check`

<a id="arnes-9"></a>
### Cambio en el reintento del listener de RabbitMQ (`onFailure.retry`)

`keel-spring/src/scaffold/dead-letter-config.js` (`rabbitListenerRetry`, fuente única, y el `RabbitRetryTemplateCustomizer` de `RabbitTopologyConfig`) + `src/scaffold/config.js` (`rabbitListenerLines`) + la skill `keel-spring-rabbitmq` + `test/corrida-fixes.test.js`. Las propiedades y el customizer tienen que decir lo mismo; el rechazo de negocio NO se reintenta
