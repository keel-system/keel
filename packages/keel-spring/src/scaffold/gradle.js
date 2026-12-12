// build.gradle + settings.gradle + .gitignore + .gitattributes del proyecto
// generado. Dependencias condicionales según las capas declaradas y el stack
// elegido en el cuestionario (keel-stack.json).

import { usesApiTests } from './api-tests.js';
import { usesOutboundPolicy } from './outbound-address.js';
import {
  SPRING_BOOT_VERSION,
  JAVA_VERSION,
  SPRINGDOC_VERSION,
  RESILIENCE4J_VERSION,
  HANDLEBARS_VERSION,
  JACKSON_NULLABLE_VERSION,
  FLAPDOODLE_SPRING_VERSION,
  OTEL_LOGBACK_APPENDER_VERSION,
  DATASOURCE_MICROMETER_VERSION,
  CONTEXT_PROPAGATION_VERSION
} from '../lib/assets.js';
import { JAVA_DATABASES, JAVA_BROKERS, JAVA_CACHES, JAVA_STORAGE } from '../lib/java-stack.js';
import { usesPartialUpdate } from './services.js';
import { usesTelemetry } from './telemetry.js';
import { usesContextExecutors } from './concurrency.js';

export function generate(model) {
  const { service, layersPresent, stack } = model;

  const dependencies = [
    // Boot 4 es modular: el starter de Spring MVC es `webmvc` (el viejo `web` queda deprecado) y
    // el de AOP es `aspectj`. Los dos traen lo mismo que sus nombres de Boot 3.
    "implementation 'org.springframework.boot:spring-boot-starter-webmvc'",
    "implementation 'org.springframework.boot:spring-boot-starter-validation'",
    "implementation 'org.springframework.boot:spring-boot-starter-aspectj'",
    // Actuator: health con probes liveness/readiness (Kubernetes) + info/metrics.
    // Los health indicators de BD/broker/redis los aportan sus starters.
    "implementation 'org.springframework.boot:spring-boot-starter-actuator'",
    `implementation 'org.springdoc:springdoc-openapi-starter-webmvc-ui:${SPRINGDOC_VERSION}'`
  ];
  if (layersPresent.persistence && model.persistenceKind === 'document') {
    dependencies.push(
      ...(JAVA_DATABASES[stack.database]?.gradleDependencies ?? []),
      // Mongo embebido para el perfil `test`, análogo de H2: sin contenedor y con
      // el ciclo de vida del contexto. No hay dependencia de migraciones porque no
      // hay esquema que migrar — los índices los crea MongoIndexConfig.
      //
      // El artefacto es `spring4x`, el genérico para Spring Boot 4.x, y no uno de los
      // `spring4Nx`: esos están congelados en la línea de Boot que los nombra y pedir la
      // versión al día de uno de ellos no resuelve. Es un fallo que no se ve compilando
      // `main` —el arnés sí lo arrastra por el classpath— y que solo caza
      // `npm run compile-check`.
      `testImplementation 'de.flapdoodle.embed:de.flapdoodle.embed.mongo.spring4x:${FLAPDOODLE_SPRING_VERSION}'`,
      // En Boot 4 `spring-boot-starter-test` ya no trae los test slices: @DataMongoTest vive
      // en su propio módulo, y lo usan las sondas de los checks del generador.
      "testImplementation 'org.springframework.boot:spring-boot-starter-data-mongodb-test'"
    );
  } else if (layersPresent.persistence) {
    dependencies.push(
      "implementation 'org.springframework.boot:spring-boot-starter-data-jpa'",
      // Publica las estadísticas de Hibernate como métricas del actuator. Es lo que
      // convierte «¿cuántas consultas cuesta esta lectura?» en un dato que un escenario
      // puede afirmar, en vez de una lectura del código: sin él, un N+1 solo se ve
      // revisando, y lo que solo se ve revisando vuelve en la siguiente refactorización.
      // La versión la gobierna el BOM de Boot.
      "implementation 'org.hibernate.orm:hibernate-micrometer'",
      ...(JAVA_DATABASES[stack.database]?.gradleDependencies ?? []),
      // Migraciones de esquema: motor + módulo del dialecto elegido. Gobiernan el
      // esquema en develop/production (ahí Hibernate solo valida); en local están
      // apagadas mientras se itera con ddl-auto: update.
      ...(JAVA_DATABASES[stack.database]?.flywayDependencies ?? []),
      "testRuntimeOnly 'com.h2database:h2'",
      // @DataJpaTest y @AutoConfigureTestDatabase salen de `spring-boot-starter-test` en Boot 4:
      // cada slice es un módulo. Lo usan las sondas de los checks del generador.
      "testImplementation 'org.springframework.boot:spring-boot-starter-data-jpa-test'"
    );
  }
  if (layersPresent.messaging) {
    dependencies.push(...(JAVA_BROKERS[stack.broker]?.gradleDependencies ?? []));
  }
  if (layersPresent.security) {
    dependencies.push("implementation 'org.springframework.boot:spring-boot-starter-security'");
    // El resource server JWT solo aplica a protocolos basados en token (oidc/jwt);
    // api-key/none usan filtro propio o quedan abiertos.
    const protocol = model.security?.protocol;
    if (protocol === 'oidc' || protocol === 'jwt') {
      dependencies.push("implementation 'org.springframework.boot:spring-boot-starter-security-oauth2-resource-server'");
      // La credencial de la prueba de la API (ApiTests, G148): jwt() de MockMvc. La versión la gestiona el BOM de Boot.
      if (usesApiTests(model)) dependencies.push("testImplementation 'org.springframework.security:spring-security-test'");
    }
  }
  if (stack.cache) {
    dependencies.push(
      "implementation 'org.springframework.boot:spring-boot-starter-cache'",
      ...(JAVA_CACHES[stack.cache]?.gradleDependencies ?? [])
    );
  }
  if (layersPresent.storage) {
    dependencies.push(...(JAVA_STORAGE[stack.storage]?.gradleDependencies ?? []));
  }
  if (layersPresent.mail) {
    // JavaMailSender + su autoconfiguración por spring.mail.*: es lo que hace que
    // cambiar de proveedor sea cambiar variables de entorno y no recompilar.
    dependencies.push("implementation 'org.springframework.boot:spring-boot-starter-mail'");
    // Motor de plantillas SIN lógica arbitraria, y no es una preferencia estética.
    // El cuerpo lo escribe alguien de fuera del equipo (templating.source: data),
    // y Thymeleaf —lo natural en Spring— evalúa SpEL, que puede invocar métodos
    // arbitrarios: eso es una ejecución remota de código esperando a suceder.
    // Handlebars solo sustituye variables, recorre listas y evalúa condiciones
    // simples; no hay forma de llamar a nada. Se paga en expresividad, y es más
    // una virtud que un defecto: formatear un importe tiene reglas de locale y se
    // prueba mucho mejor en el llamante que dentro de una cadena guardada en una fila.
    // Con la gramática cerrada de marcadores (DSL 2.33) build escribe el motor: no hay Handlebars.
    if (model.mail?.templating && model.mail.templating.syntax !== 'markers') {
      dependencies.push(`implementation 'com.github.jknack:handlebars:${HANDLEBARS_VERSION}'`);
    }
  }
  if (layersPresent.httpClients) {
    // RestClient (starter-webmvc) + resilience4j sobre AOP (starter-aspectj ya presente)
    // para @Retry/@CircuitBreaker de los clientes salientes.
    dependencies.push(`implementation 'io.github.resilience4j:resilience4j-spring-boot4:${RESILIENCE4J_VERSION}'`);
    if (model.httpClients?.some((client) => client.auth?.type === 'oauth2-client-credentials')) {
      dependencies.push("implementation 'org.springframework.boot:spring-boot-starter-security-oauth2-client'");
    }
    // El RestClient.Builder de Boot (RestClientAutoConfiguration), con los conversores del JsonMapper de la aplicación
    // (G51). Hasta entonces este módulo iba solo en test.
    dependencies.push("implementation 'org.springframework.boot:spring-boot-restclient'");
  }
  if (usesOutboundPolicy(model)) {
    // InetAddressFilter y JdkHttpClientBuilder (OutboundAddressPolicy, el filtro anti-SSRF de los
    // clientes salientes). Ni starter-webmvc ni ningún otro starter lo traen a `main`: el
    // spring-boot-restclient de más abajo es solo de test. Versión del BOM de Boot.
    dependencies.push("implementation 'org.springframework.boot:spring-boot-http-client'");
  }
  if (usesContextExecutors(model)) {
    // ContextPropagatingExecutors: el MDC y la observación activa viajan al hilo de una tarea
    // paralela. Ver concurrency.js.
    dependencies.push(`implementation 'io.micrometer:context-propagation:${CONTEXT_PROPAGATION_VERSION}'`);
  }
  if (usesTelemetry(model)) {
    dependencies.push(
      // Las tres señales por OTLP a un colector, con la instrumentación nativa de Boot
      // (Micrometer Observation). En Boot 4 la autoconfiguración de trazas y de OTLP vive en sus
      // propios módulos, y el starter `opentelemetry` es el que los trae junto con lo que en Boot 3
      // se declaraba suelto: el puente de Micrometer Tracing al SDK de OpenTelemetry, el exportador
      // de trazas y el registro de métricas OTLP. Versiones del BOM de Boot.
      "implementation 'org.springframework.boot:spring-boot-starter-opentelemetry'",
      "implementation 'io.micrometer:micrometer-tracing-bridge-otel'",
      "implementation 'io.opentelemetry:opentelemetry-exporter-otlp'",
      // El propagador B3: el servicio EMITE W3C pero ACEPTA también B3 al recibir, que es lo que
      // hablan muchas mallas de servicio y los sistemas de la familia Zipkin. Sin la librería, B3
      // en `management.tracing.propagation.consume` no tiene quién lo lea. Versión del BOM de Boot.
      "implementation 'io.opentelemetry:opentelemetry-extension-trace-propagators'",
      "implementation 'io.micrometer:micrometer-registry-otlp'",
      // El registro de PROMETHEUS, que es por donde salen las métricas por defecto: el colector
      // viene a buscarlas a /actuator/prometheus. Está aquí por una sola razón, los EXEMPLARS —el
      // enlace de un punto de una métrica a una traza de ejemplo—, que el registro OTLP de
      // Micrometer no sabía emitir hasta la 1.17. Boot 4.1 ya gestiona la 1.17, pero el camino
      // medido —y el que lee el panel— es el scrape, y cambiarlo cambiaría lo que el servicio
      // publica. El de OTLP se queda al lado a propósito: volver al push tiene que ser una variable
      // de entorno (METRICS_EXPORT_OTLP=true), nunca recompilar.
      "implementation 'io.micrometer:micrometer-registry-prometheus'",
      // Logs por OTLP. Boot exporta el SDK de logs pero no trae el appender de logback: lo
      // instala TelemetryConfig por código (ver por qué ahí). Alineado con el SDK de Boot.
      `implementation 'io.opentelemetry.instrumentation:opentelemetry-logback-appender-1.0:${OTEL_LOGBACK_APPENDER_VERSION}'`,
      // @AutoConfigureMetrics y @AutoConfigureTracing (las sondas de telemetry-check): en Boot 4
      // son módulos de test propios.
      "testImplementation 'org.springframework.boot:spring-boot-starter-opentelemetry-test'"
    );
    // Spans de JDBC (conexión, consulta, result set) sin tocar el código de persistencia: se
    // engancha al DataSource por autoconfiguración. La rama documental lo cubre con el
    // MongoObservationCommandListener de TelemetryConfig.
    if (layersPresent.persistence && model.persistenceKind !== 'document') {
      dependencies.push(`implementation 'net.ttddyy.observation:datasource-micrometer-spring-boot:${DATASOURCE_MICROMETER_VERSION}'`);
    }
  }
  if (usesPartialUpdate(model)) {
    // Tri-estado de las actualizaciones parciales (PATCH): ausente / null / valor.
    dependencies.push(`implementation 'org.openapitools:jackson-databind-nullable:${JACKSON_NULLABLE_VERSION}'`);
  }
  dependencies.push(
    // El de test de webmvc trae `spring-boot-starter-test` y el módulo del TestRestTemplate con el
    // que AbstractFlowIT habla con el servidor (en Boot 4 ya no viene en `spring-boot-test`). Su
    // autoconfiguración lo construye con el RestTemplateBuilder de `spring-boot-restclient`, que
    // con clientes HTTP va también en main (G51): sus RestClient salen del Builder de Boot.
    "testImplementation 'org.springframework.boot:spring-boot-starter-webmvc-test'",
    "testImplementation 'org.springframework.boot:spring-boot-restclient'",
    "testRuntimeOnly 'org.junit.platform:junit-platform-launcher'"
  );

  // El mongod embebido es la base del perfil `test` (el análogo de H2), y el source
  // set `integrationTest` hereda las dependencias de `test`. Con eso en el classpath,
  // su autoconfiguración se activa TAMBIÉN bajo el perfil `local` de las IT y sustituye
  // el MongoDatabaseFactory que debe apuntar al Mongo real de infra/: el contexto ni
  // siquiera arranca (falla instanciando `version`, que solo declara parameters/test).
  // No es simétrico con H2, que se limita a estar en el classpath sin reclamar la
  // conexión, y por eso hace falta excluirlo explícitamente aquí.
  const embeddedDbExclusion =
    layersPresent.persistence && model.persistenceKind === 'document'
      ? `
    // El mongod embebido es del perfil \`test\`: fuera del classpath de las IT, que
    // corren con perfil \`local\` contra el Mongo real de infra/. Si entra, su
    // autoconfiguración reemplaza la conexión y el contexto no arranca.
    integrationTestImplementation.exclude group: 'de.flapdoodle.embed'
    integrationTestRuntimeOnly.exclude group: 'de.flapdoodle.embed'`
      : '';

  // Con política CORS declarada, el arnés manda `Origin` en el preflight y en la
  // petición normal cross-origin. El HttpClient del JDK —el que fija
  // JdkClientHttpRequestFactory en AbstractFlowIT— la tiene en su lista de cabeceras
  // RESTRINGIDAS y la descarta sin avisar: el servidor contesta entonces lo mismo que a
  // una petición sin origen, así que un preflight que en realidad RECHAZA el origen se
  // lee como 2xx sin ninguna cabecera `Access-Control-*`. Falso negativo mudo, que es
  // justo el modo de fallo que el resto del arnés evita.
  const corsJvmArgs = model.security?.cors
    ? "\n    jvmArgs '-Djdk.httpclient.allowRestrictedHeaders=origin'"
    : '';

  const buildGradle = `plugins {
    id 'java'
    id 'org.springframework.boot' version '${SPRING_BOOT_VERSION}'
    id 'io.spring.dependency-management' version '1.1.7'
}

group = '${groupOf(service)}'
version = '${service.version}'

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(${JAVA_VERSION})
    }
}

repositories {
    mavenCentral()
}

dependencies {
${dependencies.map((dep) => `    ${dep}`).join('\n')}
}

sourceSets {
    integrationTest {
        // Solo runtimeClasspath: las IT son caja negra (hablan HTTP, no importan
        // DTOs ni entidades), así que compilan sin src/main/java. Es lo que permite
        // que el agente de pruebas trabaje en paralelo con el de código y cierre su
        // gate de compilación sin depender de un main a medio escribir. main hace
        // falta al ejecutar, no al compilar.
        runtimeClasspath += sourceSets.main.output
    }
}

configurations {
    integrationTestImplementation.extendsFrom testImplementation
    integrationTestRuntimeOnly.extendsFrom testRuntimeOnly${embeddedDbExclusion}
}

tasks.named('test') {
    useJUnitPlatform()
}

// Escenarios FL-* de specs/validation-scenarios.md contra la infra real de infra/.
// Fuera de \`check\` a propósito: sin infraestructura levantada no tiene sentido,
// y \`./gradlew build -x test\` debe seguir siendo el gate de compilación.
tasks.register('integrationTest', Test) {
    testClassesDirs = sourceSets.integrationTest.output.classesDirs
    classpath = sourceSets.integrationTest.runtimeClasspath
    useJUnitPlatform()
    shouldRunAfter tasks.named('test')${corsJvmArgs}
    // El formato por defecto de Gradle imprime una sola línea por fallo —"IllegalStateException
    // at Clase.java:45"— y tira el mensaje de la excepción. Aquí ese mensaje ES el diagnóstico:
    // el arnés lo compone con el código de salida y la salida completa del comando que falló,
    // y sin él un fallo de \`@BeforeAll\` cuesta un ciclo entero de investigación.
    testLogging {
        events 'failed'
        exceptionFormat = 'full'
        showStackTraces = true
        showCauses = true
    }
}
`;

  const settingsGradle = `rootProject.name = '${service.projectName}'\n`;

  const gitignore = `.gradle/
build/
out/
*.class
.idea/
.vscode/
`;

  // El contexto de build de deploy/Dockerfile es la RAÍZ del proyecto (necesita
  // src/ y el wrapper vendorizado), así que el .dockerignore va aquí y no en
  // deploy/. Fuera queda todo lo que no entra en la imagen: lo ya compilado (que
  // se recompila dentro y solo serviría para invalidar capas), la infraestructura
  // de la generación y la documentación.
  const dockerignore = `.git/
.gradle/
build/
out/
infra/
deploy/
docs/
specs/
.idea/
.vscode/
*.md
`;

  // Los scripts de infra/ los ejecuta bash (contenedor o Git Bash): con CRLF el
  // shebang se rompe. Un clon en Windows con core.autocrlf=true los convertiría
  // si no se fijan aquí, igual que ya se fija gradlew.
  // Un Dockerfile con CRLF rompe el build en cuanto hay una línea continuada con
  // `\`: el `\r` queda dentro del comando. Mismo motivo que los .sh.
  const gitattributes = `/gradlew        text eol=lf
*.sh            text eol=lf
Dockerfile*     text eol=lf
*.bat           text eol=crlf
*.jar           binary
`;

  return [
    { path: 'build.gradle', content: buildGradle },
    { path: 'settings.gradle', content: settingsGradle },
    { path: '.gitignore', content: gitignore },
    { path: '.gitattributes', content: gitattributes },
    { path: '.dockerignore', content: dockerignore }
  ];
}

function groupOf(service) {
  // El grupo es el paquete base sin el último segmento (el nombre del servicio).
  return service.basePackage.split('.').slice(0, -1).join('.');
}
