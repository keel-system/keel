// Los módulos Go que puede emitir keel-go en el `go.mod` del proyecto generado, cada uno con su versión
// EXACTA y su licencia (SPDX), y la regla que los vigila: solo licencias permisivas. Es una restricción del
// proyecto (PLAN-KEEL-GO.md § 1.6), escrita en código para que no dependa de que alguien se acuerde:
// `test/licenses.test.js` la comprueba sobre esta tabla, e `infra/check-licenses.sh` (go-licenses) sobre lo
// que Go resuelve de verdad, transitivos incluidos.
//
// Las HERRAMIENTAS cuentan igual que lo que se ejecuta: con la directiva `tool`, el módulo de la herramienta
// queda registrado en el `go.mod` del servicio y sus dependencias entran en su grafo. Por eso golangci-lint
// (GPL-3.0) no se emite, y el lint es `go vet` + staticcheck.
//
// Cada versión se leyó de proxy.golang.org (`go list -m -json <módulo>@<versión>`) el día que se fijó, con
// al menos dos semanas desde su publicación, y su licencia del LICENSE del módulo en esa versión; subir una
// versión obliga a volver a leerla.

/** Licencias admitidas: permisivas, sin obligación de publicar el código del servicio. */
export const ALLOWED_LICENSES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC'];

/**
 * Licencias que no se admiten nunca, por nombre: copyleft fuerte o licencias de fuente disponible. Una que no
 * esté ni aquí ni en la lista blanca también se rechaza; esta lista existe para que el motivo sea explícito.
 */
export const FORBIDDEN_LICENSES = [/^GPL-/, /^AGPL-/, /^LGPL-/, /^BUSL-/, /^SSPL-/];

/**
 * Las EXCEPCIONES a la lista blanca, una por módulo y con su motivo: la licencia admitida solo para ese módulo, nunca
 * en general (PLAN-KEEL-GO.md § 1.6: «MPL-2.0 solo si es inevitable y queda escrito»). go-check la pasa a go-licenses
 * como el único paquete que se le perdona.
 */
export const LICENSE_EXCEPTIONS = {
  // El único driver de MySQL para Go mantenido y sin cgo. La MPL-2.0 es copyleft por ARCHIVO: obliga a publicar los
  // cambios a los archivos del driver, y keel-go lo usa sin modificar; el código del servicio no queda afectado.
  // Aprobada por el usuario el 2026-10-29 (incremento 6d).
  'github.com/go-sql-driver/mysql': { license: 'MPL-2.0', why: 'el único driver de MySQL para Go mantenido y sin cgo; copyleft por archivo, usado sin modificar' }
};

/** Lo que no se emite aunque se pida, con su motivo. */
export const VETOED_MODULES = {
  'github.com/golangci/golangci-lint': 'GPL-3.0: con la directiva tool quedaría registrado en el go.mod del servicio (el lint es go vet + staticcheck)',
  'github.com/golangci/golangci-lint/v2': 'GPL-3.0: con la directiva tool quedaría registrado en el go.mod del servicio (el lint es go vet + staticcheck)'
};

/**
 * Los módulos, por su ruta. `kind` dice si es de ejecución (`require`) o una herramienta (`tool`, con el
 * paquete que se ejecuta en `tool`); `use`, para qué está. Verificado el 2026-10-29.
 */
export const MODULES = {
  // La configuración por perfiles (config/application.yaml + config/parameters/<perfil>/), el mismo formato en
  // disco que los otros tres generadores. go.yaml.in/yaml/v3 es la continuación mantenida por la organización
  // YAML de gopkg.in/yaml.v3 (archivado), con la misma API. Su LICENSE trae las dos: el port de libyaml es MIT y
  // el resto Apache-2.0. La v3.0.5 es de 2026-07-26. Se prefirió a goccy/go-yaml (MIT, también mantenido) por
  // ser la API que conoce cualquiera que haya leído YAML en Go.
  'go.yaml.in/yaml/v3': { version: 'v3.0.5', license: 'MIT AND Apache-2.0', kind: 'require', use: 'lectura de la configuración YAML' },
  // Los uuid: `NewV7()` para los ids que genera el servidor y la forma canónica en minúsculas del cable. Es un
  // [16]byte en big-endian, así que el binary(16) de MySQL sale igual que en keel-spring. La v1.6.0 es de
  // 2024-01-23 y sigue siendo la última.
  'github.com/google/uuid': { version: 'v1.6.0', license: 'BSD-3-Clause', kind: 'require', use: 'uuid (v7 y forma del cable)' },
  // El ciclo de vida: errgroup para que ninguna goroutine quede sin dueño (§ 3.5). La v0.25.0 es de 2026-10-15: la pide
  // golang.org/x/text v0.44.0, y un directo por debajo de lo que pide el grafo lo movería tidy (G123).
  'golang.org/x/sync': { version: 'v0.25.0', license: 'BSD-3-Clause', kind: 'require', use: 'errgroup: servidores y trabajos con dueño' },
  // El driver de PostgreSQL, por su adaptador de database/sql (`pgx/v5/stdlib`): los repositorios escriben SQL sobre
  // la interfaz estándar y el error del motor llega como `*pgconn.PgError`, con el NOMBRE de la constraint aparte. La
  // v5.11.0 es de 2026-09-07.
  'github.com/jackc/pgx/v5': { version: 'v5.11.0', license: 'MIT', kind: 'require', use: 'driver de PostgreSQL (database/sql)' },
  // El driver de MySQL, sobre database/sql: el error del motor llega como `*mysql.MySQLError`, con el número y el
  // mensaje (el nombre de la constraint va en el texto). MPL-2.0, con su excepción escrita en LICENSE_EXCEPTIONS. Trae
  // filippo.io/edwards25519 (BSD-3-Clause). La v1.10.1 es de 2026-09-02.
  'github.com/go-sql-driver/mysql': { version: 'v1.10.1', license: 'MPL-2.0', kind: 'require', use: 'driver de MySQL (database/sql)' },
  // Las migraciones al arrancar, embebidas en el binario (Provider sobre un fs.FS, sin el registro global). Su
  // paquete raíz no importa los dialectos de otros motores: los módulos que su go.mod nombra (ClickHouse, MSSQL…)
  // no entran en el binario. La v3.29.0 es de 2026-10-11.
  'github.com/pressly/goose/v3': { version: 'v3.29.0', license: 'MIT', kind: 'require', use: 'migraciones del esquema al arrancar' },
  // La descomposición de Unicode (NFD) para plegar los acentos de una sombra (`compare: ignore-case-accents`). Es la
  // misma o mayor que la que piden pgx, goose y golang.org/x/net en el grafo, así que tidy no la mueve. La v0.44.0 es de
  // 2026-11-09: la pide golang.org/x/net v0.64.0, el fijado de la telemetría (G123).
  'golang.org/x/text': { version: 'v0.44.0', license: 'BSD-3-Clause', kind: 'require', use: 'pliegue de acentos (NFD)' },
  // El driver oficial de MongoDB (incremento 12), sin su mapeo por reflexión: los adaptadores escriben bson.D y leen
  // bson.Raw campo a campo. Trae klauspost/compress (BSD-3-Clause), xdg-go/scram, xdg-go/stringprep y xdg-go/pbkdf2
  // (Apache-2.0), youmark/pkcs8 (MIT) y golang.org/x/crypto (BSD-3-Clause). La v2.9.2 es de 2026-10-06.
  'go.mongodb.org/mongo-driver/v2': { version: 'v2.9.2', license: 'Apache-2.0', kind: 'require', use: 'driver de MongoDB' },

  // La validación de los JWT de la entrada HTTP (incremento 8): firma, algoritmo, exp y nbf con su margen, e iss. El JWKS
  // lo lee el servicio con la biblioteca estándar (sin keyfunc, que refresca en una goroutine propia). La v5.3.1 es de
  // 2026-01-28.
  'github.com/golang-jwt/jwt/v5': { version: 'v5.3.1', license: 'MIT', kind: 'require', use: 'validación de JWT' },

  // El cliente de RabbitMQ (incremento 9), el que mantiene el equipo de RabbitMQ. Su recuperación automática (Config.Recovery,
  // de 2026-07 a 2026-09 y con arreglos de corrección en cada versión) NO se usa: la reconexión es un bucle propio del
  // servicio (internal/infrastructure/rabbitmq), que redeclara la topología y rearranca los consumidores. Solo trae
  // go.uber.org/goleak (MIT) para sus pruebas. La v1.15.0 es de 2026-09-15 (la v1.16.0, de 2026-10-19, no tiene aún
  // las dos semanas).
  'github.com/rabbitmq/amqp091-go': { version: 'v1.15.0', license: 'BSD-2-Clause', kind: 'require', use: 'cliente de RabbitMQ (AMQP 0-9-1)' },
  // El cliente de Kafka (tramo 9f), en Go puro (confluent-kafka-go necesita cgo y librdkafka). Su productor es idempotente
  // y espera el ack de todas las réplicas por defecto, lo que kafka-clients 3 trae en Spring. Trae su protocolo
  // (franz-go/pkg/kmsg, BSD-3-Clause) y la compresión (klauspost/compress y pierrec/lz4, BSD-3-Clause). La v1.22.2 es de
  // 2026-10-13.
  'github.com/twmb/franz-go': { version: 'v1.22.2', license: 'BSD-3-Clause', kind: 'require', use: 'cliente de Kafka' },
  // SNS/SQS (tramo 9g): el SDK oficial de AWS para Go, publicado como módulos por servicio que salen JUNTOS en cada
  // release; se fijan los de la release del 2026-10-09 (la última con las dos semanas) para que tidy no mueva ninguno:
  // el núcleo (aws, con su transporte HTTP), config (la cadena de credenciales por defecto, para un rol IAM en
  // producción) y credentials (las estáticas del perfil), y los clientes de sns y sqs. Traen smithy-go y los módulos
  // internos del SDK (sso, ssooidc, sts, signin, imds…), todos Apache-2.0.
  'github.com/aws/aws-sdk-go-v2': { version: 'v1.47.3', license: 'Apache-2.0', kind: 'require', use: 'SDK de AWS: núcleo y transporte' },
  'github.com/aws/aws-sdk-go-v2/config': { version: 'v1.33.9', license: 'Apache-2.0', kind: 'require', use: 'SDK de AWS: configuración y cadena de credenciales' },
  'github.com/aws/aws-sdk-go-v2/credentials': { version: 'v1.20.9', license: 'Apache-2.0', kind: 'require', use: 'SDK de AWS: credenciales estáticas' },
  'github.com/aws/aws-sdk-go-v2/service/sns': { version: 'v1.47.5', license: 'Apache-2.0', kind: 'require', use: 'cliente de SNS' },
  'github.com/aws/aws-sdk-go-v2/service/sqs': { version: 'v1.52.4', license: 'Apache-2.0', kind: 'require', use: 'cliente de SQS' },
  // El almacenamiento de binarios (tramo 13f) sobre S3 o MinIO: el cliente de S3 de la MISMA release (v1.114.3, 2026-10-09)
  // que sns y sqs, con el mismo núcleo, así que con los dos stacks a la vez tidy no mueve ninguno. Trae los módulos
  // internos del SDK para S3 (v4a, checksum, presigned-url, s3shared, eventstream), Apache-2.0.
  'github.com/aws/aws-sdk-go-v2/service/s3': { version: 'v1.114.3', license: 'Apache-2.0', kind: 'require', use: 'cliente de S3 (almacenamiento de binarios)' },

  // El cron de seis campos del reloj (tramo 10b): solo su PARSER (cron.NewParser con el campo de segundos) y el
  // Schedule.Next que da la siguiente ocurrencia. El bucle es propio (internal/infrastructure/scheduler): el Cron de la
  // biblioteca solapa las pasadas de una tarea consigo misma y no espera a la que está en vuelo al apagar. Sin
  // dependencias. La v3.0.1 es de 2020-01-04 y sigue siendo la última: el formato del cron no ha cambiado.
  'github.com/robfig/cron/v3': { version: 'v3.0.1', license: 'MIT', kind: 'require', use: 'parser del cron de seis campos' },

  // El correo saliente (capa mail, 12e-b): go-mail compone el MIME (su Msg) y habla SMTP (su paquete smtp, destinatario a
  // destinatario, para poder decir el envío parcial). Trae golang.org/x/crypto y golang.org/x/text (BSD-3-Clause). La
  // v0.8.1 es de 2026-07-09.
  'github.com/wneessen/go-mail': { version: 'v0.8.1', license: 'MIT', kind: 'require', use: 'correo saliente (MIME y SMTP)' },
  // Las plantillas del correo en Handlebars, la sintaxis de los otros tres servidores: la versión mantenida de raymond,
  // estable desde 2022 (v2.0.48, 2022-11-03). Trae gopkg.in/yaml.v2 (Apache-2.0 y MIT) para su soporte de front matter.
  'github.com/mailgun/raymond/v2': { version: 'v2.0.48', license: 'MIT', kind: 'require', use: 'plantillas Handlebars del correo' },
  // La caché de lectura (tramo 13e), sobre Redis o Valkey (el mismo protocolo): go-redis, el cliente que mantiene Redis.
  // Abre las conexiones al usarlas (el servicio arranca sin el store) y deja quitar los reintentos y poner plazo a cada
  // orden. Al binario llegan cespare/xxhash y go.uber.org/atomic (MIT) y golang.org/x/sys (BSD-3-Clause), según go-licenses
  // sobre catalog-extended; su go.mod nombra además zeebo/xxh3 (BSD-2-Clause) y klauspost/cpuid (MIT). La v9.23.0 es de
  // 2026-10-05.
  'github.com/redis/go-redis/v9': { version: 'v9.23.0', license: 'BSD-2-Clause', kind: 'require', use: 'cliente de Redis y Valkey (caché de lectura)' },
  // La telemetría (incremento 14): las trazas y los logs por OTLP/HTTP con el SDK de OpenTelemetry, de la release del
  // 2026-10-02 (la última con las dos semanas), y el scrape con el cliente de Prometheus. El SDK trae
  // cenkalti/backoff (MIT), go-logr (Apache-2.0), grpc-gateway (BSD-3-Clause), genproto, grpc y protobuf (Apache-2.0 y
  // BSD-3-Clause); client_golang, perks, xxhash y goautoneg (MIT y BSD-3-Clause), y client_model, common y procfs
  // (Apache-2.0). go-licenses los comprueba sobre lo que Go resuelve.
  'go.opentelemetry.io/otel': { version: 'v1.47.0', license: 'Apache-2.0', kind: 'require', use: 'OpenTelemetry: atributos, estados y propagación W3C' },
  'go.opentelemetry.io/otel/trace': { version: 'v1.47.0', license: 'Apache-2.0', kind: 'require', use: 'OpenTelemetry: la API de trazas' },
  'go.opentelemetry.io/otel/sdk': { version: 'v1.47.0', license: 'Apache-2.0', kind: 'require', use: 'OpenTelemetry: el proveedor de trazas y el muestreo' },
  'go.opentelemetry.io/otel/sdk/log': { version: 'v1.47.0', license: 'Apache-2.0', kind: 'require', use: 'OpenTelemetry: el proveedor de logs (LOG_EXPORT_OTLP)' },
  'go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp': { version: 'v1.47.0', license: 'Apache-2.0', kind: 'require', use: 'las trazas por OTLP/HTTP' },
  'go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp': { version: 'v0.23.0', license: 'Apache-2.0', kind: 'require', use: 'los logs por OTLP/HTTP (LOG_EXPORT_OTLP)' },
  // De contrib, los de la misma release: el puente de slog a los logs de OTel y la lectura de B3 a la entrada.
  'go.opentelemetry.io/contrib/bridges/otelslog': { version: 'v0.21.0', license: 'Apache-2.0', kind: 'require', use: 'el puente de log/slog a OTLP (LOG_EXPORT_OTLP)' },
  'go.opentelemetry.io/contrib/propagators/b3': { version: 'v1.47.0', license: 'Apache-2.0', kind: 'require', use: 'B3 a la entrada de una petición' },
  // El scrape: OpenMetrics con exemplars y los nombres que pongamos (los de promMetric). La v1.25.0 es de 2026-10-08.
  'github.com/prometheus/client_golang': { version: 'v1.25.0', license: 'Apache-2.0', kind: 'require', use: 'las métricas por scrape (OpenMetrics con exemplars)' },
  // Un transitivo FIJADO (kind 'pin'): raymond pide logrus v1.8.1, con GO-2025-4188, y v1.8.3 lo corrige. El servicio no
  // lo alcanza, pero sin fijarlo govulncheck avisa en todo proyecto con plantillas de correo (corrida 12e). Va como
  // `// indirect`, que es lo que es: tidy lo conserva porque MVS elige la mayor de las dos.
  'github.com/sirupsen/logrus': { version: 'v1.8.3', license: 'MIT', kind: 'pin', use: 'logrus sin GO-2025-4188 (lo trae raymond)' },
  // Otro transitivo fijado: el driver de MongoDB v2.9.2 pide klauspost/compress v1.19.2, con GO-2026-6865 alcanzable
  // por su snappy, y v1.20.2 lo corrige (corrida asset-vault 2.27 con Cognito). franz-go ya pide v1.20.3, así que con
  // Kafka no hace falta. La v1.20.2 es de 2026-10-12.
  'github.com/klauspost/compress': { version: 'v1.20.2', license: 'BSD-3-Clause', kind: 'pin', use: 'compress sin GO-2026-6865 (lo trae el driver de MongoDB)' },
  // Otro, con la telemetría: el SDK de OpenTelemetry trae golang.org/x/net v0.61.0, con GO-2026-7051 (el IDNA de net/http)
  // alcanzable desde el subcomando healthcheck, y v0.64.0 lo corrige (G123, control de purchase-orders). Es de 2026-12-08,
  // sin las dos semanas: es la única versión que lo corrige, la misma excepción que go1.27.4. Pide golang.org/x/text
  // v0.44.0, y por eso ese directo es la v0.44.0.
  'golang.org/x/net': { version: 'v0.64.0', license: 'BSD-3-Clause', kind: 'pin', use: 'x/net sin GO-2026-7051 (lo trae OpenTelemetry)' },

  // Herramientas, por la directiva `tool` de go.mod (`go tool <nombre>`): el proyecto no exige nada instalado
  // aparte de Go.
  // El JUnit de las pruebas, que lee keel-core/gen/junit-scoring.js (su XML real se capturó en el inc. 1).
  'gotest.tools/gotestsum': { version: 'v1.13.0', license: 'Apache-2.0', kind: 'tool', tool: 'gotest.tools/gotestsum', use: 'JUnit de go test' },
  // El lint con SA, S, ST y QF. La v0.8.2 (2026.1.2) es de 2026-10-12.
  'honnef.co/go/tools': { version: 'v0.8.2', license: 'MIT', kind: 'tool', tool: 'honnef.co/go/tools/cmd/staticcheck', use: 'lint (staticcheck)' },
  // El equivalente del NuGet Audit: vulnerabilidades conocidas en lo que el servicio llama de verdad. La v1.9.0 es
  // de 2026-10-11.
  'golang.org/x/vuln': { version: 'v1.9.0', license: 'BSD-3-Clause', kind: 'tool', tool: 'golang.org/x/vuln/cmd/govulncheck', use: 'vulnerabilidades (govulncheck)' },
  // Las licencias de todo lo que Go resuelve, transitivos incluidos (infra/check-licenses.sh).
  'github.com/google/go-licenses/v2': { version: 'v2.0.1', license: 'Apache-2.0', kind: 'tool', tool: 'github.com/google/go-licenses/v2', use: 'licencias de los transitivos' }
};

/**
 * Los módulos de ejecución que emite el esqueleto: los que importa el código de `build`. uuid entra con el
 * contrato del cable (inc. 3), que lo prueba aunque el diseño no declare ningún uuid.
 */
export const SKELETON_REQUIRES = ['github.com/google/uuid', 'go.yaml.in/yaml/v3', 'golang.org/x/sync'];

/** El pliegue sin acentos (`compare: ignore-case-accents`) necesita la descomposición de Unicode (NFD). */
export const TEXT_FOLD_REQUIRES = ['golang.org/x/text'];

/** Los módulos de la persistencia relacional (incremento 6), por motor: el driver y las migraciones. */
export const RELATIONAL_REQUIRES = {
  postgresql: ['github.com/jackc/pgx/v5', 'github.com/pressly/goose/v3'],
  mysql: ['github.com/go-sql-driver/mysql', 'github.com/pressly/goose/v3']
};

/** El correo saliente (capa mail): el SMTP y, con plantillas, Handlebars. */
export const MAIL_REQUIRES = ['github.com/wneessen/go-mail'];
export const TEMPLATING_REQUIRES = ['github.com/mailgun/raymond/v2'];
export const TEMPLATING_PINS = ['github.com/sirupsen/logrus'];

/** La caché de lectura (use-cases.<op>.cache): el cliente de Redis y Valkey. */
export const CACHE_REQUIRES = ['github.com/redis/go-redis/v9'];

/** La telemetría (`telemetry: otel`, incremento 14): trazas y logs por OTLP, y métricas por scrape. */
export const TELEMETRY_REQUIRES = [
  'github.com/prometheus/client_golang',
  'go.opentelemetry.io/contrib/bridges/otelslog',
  'go.opentelemetry.io/contrib/propagators/b3',
  'go.opentelemetry.io/otel',
  'go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp',
  'go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp',
  'go.opentelemetry.io/otel/sdk',
  'go.opentelemetry.io/otel/sdk/log',
  'go.opentelemetry.io/otel/trace'
];

/** Los transitivos fijados (kind 'pin'), con su versión: build los escribe como `// indirect` y la vista los conserva. */
export const PINS = Object.freeze(
  Object.fromEntries(Object.entries(MODULES).filter(([, module]) => module.kind === 'pin').map(([path, module]) => [path, module.version]))
);

/** El driver de la persistencia documental (incremento 12). */
export const DOCUMENT_REQUIRES = ['go.mongodb.org/mongo-driver/v2'];
export const DOCUMENT_PINS = ['github.com/klauspost/compress'];
export const TELEMETRY_PINS = ['golang.org/x/net'];

/** La validación de tokens de la capa security (incremento 8). */
export const JWT_REQUIRES = ['github.com/golang-jwt/jwt/v5'];

/** El cliente del broker de la mensajería (incremento 9), por broker. */
export const BROKER_REQUIRES = {
  rabbitmq: ['github.com/rabbitmq/amqp091-go'],
  kafka: ['github.com/twmb/franz-go'],
  snssqs: ['github.com/aws/aws-sdk-go-v2', 'github.com/aws/aws-sdk-go-v2/config', 'github.com/aws/aws-sdk-go-v2/credentials', 'github.com/aws/aws-sdk-go-v2/service/sns', 'github.com/aws/aws-sdk-go-v2/service/sqs']
};

/** El almacenamiento de binarios (capa storage, tramo 13f): el SDK de AWS con el cliente de S3. */
export const STORAGE_REQUIRES = ['github.com/aws/aws-sdk-go-v2', 'github.com/aws/aws-sdk-go-v2/config', 'github.com/aws/aws-sdk-go-v2/credentials', 'github.com/aws/aws-sdk-go-v2/service/s3'];

/** El parser del cron del reloj (tramo 10b). */
export const SCHEDULING_REQUIRES = ['github.com/robfig/cron/v3'];

/** Las herramientas: todas, siempre. */
export const TOOLS = Object.entries(MODULES)
  .filter(([, module]) => module.kind === 'tool')
  .map(([path]) => path);

/**
 * Los problemas de licencia de un módulo y versión. Vacío si se puede emitir. `license` es la expresión SPDX
 * de su LICENSE (null si no se pudo leer: entonces no se sabe, y se rechaza).
 */
export function licenseProblems({ path, version, license }) {
  const problems = [];
  if (VETOED_MODULES[path]) problems.push(`${path} ${version}: ${VETOED_MODULES[path]}`);
  if (!license) {
    problems.push(`${path} ${version}: no declara licencia SPDX: no se puede comprobar`);
    return problems;
  }
  // La excepción vale para ESE módulo y esa licencia: si el módulo cambiase de licencia, se vuelve a decidir.
  if (LICENSE_EXCEPTIONS[path]?.license === license) return problems;
  const forbidden = spdxIds(license).filter((id) => FORBIDDEN_LICENSES.some((pattern) => pattern.test(id)));
  if (forbidden.length > 0 && !licenseAllowed(license)) problems.push(`${path} ${version}: licencia ${license}, prohibida (${forbidden.join(', ')})`);
  else if (!licenseAllowed(license)) problems.push(`${path} ${version}: licencia ${license}, fuera de ${ALLOWED_LICENSES.join(', ')}`);
  return problems;
}

/**
 * ¿Admite la expresión SPDX alguna combinación de la lista? Una disyunción (`MIT OR Apache-2.0`) deja elegir;
 * una conjunción (`MIT AND GPL-3.0`) obliga a todas, y se rechaza salvo que todas estén admitidas.
 */
export function licenseAllowed(expression) {
  const text = String(expression).replace(/[()]/g, ' ').trim();
  return text.split(/\s+OR\s+/).some((alternative) => alternative.split(/\s+AND\s+/).every((part) => ALLOWED_LICENSES.includes(part.trim())));
}

function spdxIds(expression) {
  return String(expression)
    .replace(/[()]/g, ' ')
    .split(/\s+(?:OR|AND)\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
