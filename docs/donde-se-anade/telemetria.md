# Dónde se añade cada cosa — Telemetría

Receta completa de las filas de `CLAUDE.md` § Dónde se añade cada cosa cuya columna «detalle» es `telemetría`. El índice de una línea por caso sigue en `CLAUDE.md`; el razonamiento, en `.claude/rules/spring-telemetria.md`.

<a id="telemetria-1"></a>
### Cambio en lo que el ACTUATOR expone, en qué PUERTO o en quién lo alcanza

`keel-spring/src/scaffold/config.js` (`managementYaml`: en production el actuator va en `MANAGEMENT_PORT` y las sondas en `/livez`/`/readyz` del principal) + `src/scaffold/security.js` (`authorizeBlock`) + `src/scaffold/integration-tests.js` (`actuatorMetric`) + el `HEALTHCHECK` de `deploy.js` + el predicado de sondas de `telemetry.js` + `test/corrida-fixes.test.js` y `test/telemetry.test.js`. Tienen que decir lo mismo

<a id="telemetria-2"></a>
### Cambio en el CONTEXTO al saltar de hilo (hilos virtuales, `@Async`)

`keel-spring/src/scaffold/concurrency.js` (`ContextPropagatingExecutors` + `ContextPropagationConfig`) + la regla `context` de `logging-check.js` (`CONTEXT_FORMS`) + TEL-13/14 de `src/lib/telemetry-probes.js` + `test/boundary-logging.test.js`; después `compile-check` y `telemetry-check`

<a id="telemetria-3"></a>
### Cambio en la telemetría (`telemetry: otel`)

Es elección de **stack**: `TELEMETRY`/`TELEMETRY_INFRA` en `keel-core/src/lib/gen/infra-catalog.js` + `stack-config.js` + flag `--telemetry`. El Java en `src/scaffold/telemetry.js` y compañía; `test/telemetry.test.js` + `java-syntax` + `compile-check --telemetry=otel` + `npm run telemetry-check`. Visión de conjunto, garantías y fragilidades: `OBSERVABILIDAD-ARQUITECTURA.md`
