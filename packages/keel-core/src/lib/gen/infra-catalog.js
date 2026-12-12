// Catálogo NEUTRAL de la infraestructura del stack (keel-core/gen): lo que cada opción
// levanta y cómo se sondea, igual para cualquier generador — imagen, puertos, servicio de
// docker-compose, receta de validación por CLI (cliTool / cliVia / cliValidateCmd) que ejecuta
// el agente desde el contenedor devtools, healthchecks y literales SQL por motor.
// El cuestionario de build elige entre estas opciones (Object.values).
//
// Lo propio de un lenguaje NO está aquí: las dependencias de build y la cadena de conexión
// del framework las añade cada generador en su tabla (en keel-spring, java-stack.js). Que la
// infraestructura sea una sola definición es lo que hace que el servicio de keel-spring y el
// de keel-nest del mismo diseño se prueben contra los MISMOS contenedores.
//
// La tabla de historial de migraciones es de cada generador (Flyway en uno, TypeORM en otro):
// los `cliResetCmd` la nombran con el placeholder `{history}` (`{HISTORY}` en mayúsculas) y la
// sustituye `concreteCmd` de `infra-scripts.js` con la de la plataforma.
//
// Campos de validación (comunes a todas las categorías):
//   serviceKey       clave del servicio en el docker-compose (hostname en-red);
//                    ausente ⇒ la opción no levanta contenedor (s3, auth 'none'…).
//   cliTool          nombre legible de la CLI usada para sondear el servicio.
//   cliVia           'devtools' (la CLI vive en el toolbox), 'dbcontainer' (se
//                    ejecuta dentro del propio contenedor) o null (sin sondeo).
//   cliValidateCmd   comando de sondeo con placeholders {user} {pass} {db}
//                    {service}; los hostnames apuntan al serviceKey (red interna).
//   cliQueryArgv     (solo BD) la MISMA invocación, pero como lista de argumentos y
//                    sin la consulta: lo que el arnés de integración pasa a
//                    `db(String... argv)` para ejecutar una sentencia arbitraria. No
//                    es un duplicado de cliValidateCmd por comodidad — son dos formas
//                    con dos destinos: cliValidateCmd va a un script `sh` (donde el
//                    prefijo de entorno y los pipes son del shell) y cliQueryArgv va a
//                    ProcessBuilder, donde NO hay shell que interprete nada. Es la
//                    diferencia que ha costado un ciclo completo de generación en dos
//                    corridas seguidas: una sentencia con comillas armada como cadena
//                    para `sh -c` la reescribe `podman.exe`/`docker.exe` en Windows
//                    antes de que llegue al contenedor, y del SQL solo sobrevive un
//                    fragmento. El prefijo de entorno se resuelve con `env VAR=valor`,
//                    que es un ejecutable y no una construcción del shell.
//
// composeServices(model) recibe el modelo para las opciones cuyo contenedor
// depende del diseño y no solo del stack (hoy, el sidecar de buckets de MinIO);
// el resto lo ignora.

import { declaredBuckets } from './buckets.js';
import { validateCommand as mailValidateCmd, resetCommand as mailResetCmd, HTTP_PORT as MAIL_HTTP_PORT, SMTP_PORT as MAIL_SMTP_PORT, SERVICE as MAIL_SERVICE, IMAGE as MAIL_IMAGE, CHAOS_ENV as MAIL_CHAOS_ENV, SELECTIVE_REJECT_ENV as MAIL_SELECTIVE_REJECT_ENV } from './mail-probes.js';

// Credenciales de la infraestructura de prueba local (LocalStack y MinIO las
// ignoran; el SDK y la AWS CLI exigen que EXISTAN). Van al contenedor devtools
// —de donde salen `aws sns …` / `aws sqs …` en validate-infra.sh, reset-db.sh,
// init-messaging.sh y el arnés de integración—, no solo a la config de la app:
// sin ellas la CLI aborta con "Unable to locate credentials" aunque el servicio
// responda perfectamente, y el check sale en rojo por un motivo que no es el suyo.
export const LOCAL_AWS_ENV = {
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  AWS_DEFAULT_REGION: 'us-east-1'
};
//   cliResetCmd      (solo BD) comando que VACÍA LOS DATOS preservando el esquema
//                    (los Given de los flujos FL-* asumen BD limpia); mismos
//                    placeholders y mismo cliVia que cliValidateCmd. Ausente ⇒
//                    sin reset-db.sh.
//                    SIEMPRE excluye {history}, la tabla de historial de
//                    migraciones, no datos del servicio; truncarlo haría que el
//                    siguiente arranque reaplicase el baseline sobre tablas ya
//                    existentes y fallara.
//   alpinePackages   paquetes apk a instalar en devtools para esa CLI ([] si se
//                    instala por curl —sqlcmd, mc— o si basta la base).
//   kind             (solo BD) 'relational' | 'document'. Discrimina qué modelo de
//                    persistencia genera el scaffolding, y lo elige el DISEÑO
//                    (persistence.default.model), no el cuestionario: con
//                    `document` solo se ofrecen las entradas documentales y con
//                    `relational` solo las relacionales. Todo lo que recorre
//                    DATABASES para levantar y sondear infraestructura
//                    (selectedInfra, docker.js, devtools.js, deploy.js) lee campos
//                    comunes y no necesita mirar este campo: por eso hay una sola
//                    tabla y no dos.

const MONGO_IMAGE = 'mongo:7';

export const DATABASES = {
  postgresql: {
    id: 'postgresql',
    label: 'PostgreSQL',
    // Instante «infinitamente rancio» para envejecer una marca de espera desde el arnés.
    // Literal temporal ANSI, que estos motores aceptan tal cual. Se declara por motor y no
    // se compone en el renderizador por la misma razón que `uuidLiteral`: donde no consta,
    // no se emite el helper — inventar la forma es peor que no tenerlo.
    // `heldTimestamp` es el inverso: una marca de espera en el FUTURO, para que un barrido NO tome esa fila
    // (holdFromReconciliation). 2037 y no 9999: el TIMESTAMP de MySQL acaba en enero de 2038.
    staleTimestamp: "TIMESTAMP '1970-01-01 00:00:00'",
    heldTimestamp: "TIMESTAMP '2037-12-31 00:00:00'",
    // El ORDEN del texto (U7 de PLAN-DSL-231-232, D17): la collation de la base (`en_US.utf8`) ordena lingüístico con
    // glibc y por bytes con musl (la imagen alpine), así que el mismo listado salía distinto en un PostgreSQL gestionado.
    // `"C"` compara por bytes de UTF-8, que es el orden por punto de código: el de MongoDB. Medido en B0.
    binaryCollation: '"C"',
    kind: 'relational',
    image: 'postgres:16-alpine',
    port: 5432,
    user: (db) => db,
    password: 'changeme',
    // Tipo `uuid` nativo: el literal en texto se convierte solo en la comparación, así que
    // basta con entrecomillarlo.
    uuidLiteral: { prefix: "'", suffix: "'" },
    serviceKey: 'db',
    cliTool: 'psql',
    cliVia: 'devtools',
    cliValidateCmd: "PGPASSWORD='{pass}' psql -h db -U {user} -d {db} -c 'SELECT 1' -q -t",
    cliQueryArgv: ({ user, pass, db }) => [
      'env', `PGPASSWORD=${pass}`, 'psql', '-h', 'db', '-U', user, '-d', db,
      '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A', '-c'
    ],
    cliResetCmd:
      // keel_timer no se vacía entera: sus RECURRENTES (entity_id nulo) son el reloj de la app, que los asegura al arrancar
      // y no al vaciarse la base; sin ellos ningún barrido vuelve a dispararse hasta reiniciarla. Sus plazos sí se borran,
      // porque son de las entidades que el reset vacía (PLAN-DSL-226-PLAZOS.md, inc. 8).
      "PGPASSWORD='{pass}' psql -h db -U {user} -d {db} -v ON_ERROR_STOP=1 -q -c \"DO \\$\\$ DECLARE stmt text; BEGIN SELECT 'TRUNCATE TABLE ' || string_agg(quote_ident(tablename), ', ') || ' RESTART IDENTITY CASCADE' INTO stmt FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('{history}', 'keel_timer'); IF stmt IS NOT NULL THEN EXECUTE stmt; END IF; IF to_regclass('public.keel_timer') IS NOT NULL THEN DELETE FROM keel_timer WHERE entity_id <> '00000000-0000-0000-0000-000000000000'; END IF; END \\$\\$;\"",
    cliDropSchemaCmd:
      "PGPASSWORD='{pass}' psql -h db -U {user} -d {db} -v ON_ERROR_STOP=1 -q -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'",
    // Un script SQL por la entrada estándar, en UNA transacción y parando al primer error: lo usa reset-db.sh para cargar
    // infra/fixtures.sql (el estado de partida de los escenarios). Ausente ⇒ el motor no carga fixtures.
    cliScriptCmd: "PGPASSWORD='{pass}' psql -h db -U {user} -d {db} -v ON_ERROR_STOP=1 -q -1 -f -",
    alpinePackages: ['postgresql-client'],
    composeService: (db) => ({
      image: 'postgres:16-alpine',
      environment: { POSTGRES_DB: db, POSTGRES_USER: db, POSTGRES_PASSWORD: 'changeme' },
      ports: ['5432:5432'],
      volumes: ['db-data:/var/lib/postgresql/data']
    })
  },
  mysql: {
    id: 'mysql',
    label: 'MySQL',
    staleTimestamp: "TIMESTAMP '1970-01-01 00:00:00'",
    heldTimestamp: "TIMESTAMP '2037-12-31 00:00:00'",
    kind: 'relational',
    image: 'mysql:8.0',
    port: 3306,
    user: (db) => db,
    password: 'changeme',
    serviceKey: 'db',
    cliTool: 'mysql',
    cliVia: 'devtools',
    cliValidateCmd: "mysql -h db -u {user} -p'{pass}' -e 'SELECT 1' {db}",
    // `-p` va PEGADO a la contraseña: separado, mysql lo lee como «pídemela por
    // terminal» y el proceso se queda esperando una entrada que nunca llega.
    // El juego de caracteres explícito (G144, control de file-vault del 2026-12-11): el cliente del contenedor
    // usa latin1 por defecto y doble-codifica lo que no es ASCII al leer y al escribir.
    cliQueryArgv: ({ user, pass, db }) => ['mysql', '--default-character-set=utf8mb4', '-h', 'db', '-u', user, `-p${pass}`, '-N', '-B', db, '-e'],
    // keel_timer: se conservan sus RECURRENTES (entity_id nulo, 16 bytes a cero en binary(16)) y se borran sus plazos,
    // como en PostgreSQL. La sentencia sale del SELECT solo si la tabla existe.
    cliResetCmd:
      "mysql -h db -u {user} -p'{pass}' -N -B -e 'SELECT CONCAT(\"TRUNCATE TABLE \", table_name, \";\") FROM information_schema.tables WHERE table_schema = \"{db}\" AND table_name NOT IN (\"{history}\", \"keel_timer\") UNION ALL SELECT \"DELETE FROM keel_timer WHERE entity_id <> 0x00000000000000000000000000000000;\" FROM information_schema.tables WHERE table_schema = \"{db}\" AND table_name = \"keel_timer\"' | mysql -h db -u {user} -p'{pass}' --init-command='SET FOREIGN_KEY_CHECKS=0' {db}",
    cliDropSchemaCmd:
      "mysql -h db -u {user} -p'{pass}' -N -B -e 'SELECT CONCAT(\"DROP TABLE IF EXISTS \", table_name, \";\") FROM information_schema.tables WHERE table_schema = \"{db}\"' | mysql -h db -u {user} -p'{pass}' --init-command='SET FOREIGN_KEY_CHECKS=0' {db}",
    cliScriptCmd: "mysql --default-character-set=utf8mb4 -h db -u {user} -p'{pass}' {db}",
    // `mysql-client` en Alpine es el cliente de MariaDB, y ese binario NO trae
    // `caching_sha2_password.so` — que es el plugin de autenticación por defecto de
    // MySQL 8, la imagen que este mismo catálogo levanta abajo. Sin el connector, TODO
    // lo que hable con la base desde devtools muere con `ERROR 1045: Plugin
    // caching_sha2_password could not be loaded`: el sondeo de validate-infra.sh, los dos
    // modos de reset-db.sh y el `db(...)` del arnés. Y muere como FALSO NEGATIVO, que es
    // lo caro: el servidor está sano y las credenciales son correctas, así que se busca
    // el fallo donde no está. `mariadb-connector-c` es quien aporta el plugin.
    //
    // MariaDB no lo necesita (usa mysql_native_password), y los demás motores o salen por
    // curl o traen su CLI en la imagen del servidor.
    alpinePackages: ['mysql-client', 'mariadb-connector-c'],
    // Cómo se escribe un UUID en una sentencia a mano contra este motor. Hibernate mapea
    // `java.util.UUID` a `binary(16)` aquí, así que el literal en texto plano NO casa con
    // ninguna fila y tampoco falla: un WHERE con él devuelve vacío y un INSERT mete basura.
    // Verificado en vivo — tres clases de flujo distintas lo adivinaron mal antes de que
    // esto existiera.
    //
    // Se declara como el par de trozos que ENVUELVEN al identificador, no como una función
    // que lo compone. Parece un rodeo y no lo es: lo que se genera es una EXPRESIÓN JAVA que
    // produce SQL, y una función que devuelve `UUID_TO_BIN(<algo>)` invita a interpolar ahí
    // la expresión Java — con lo que sale `UUID_TO_BIN("'" + id + "'")`, que en Java es una
    // llamada a un método que no existe y tumba la compilación del source set entero. Pasó.
    // Con dos trozos de texto no hay forma de confundir los dos lenguajes.
    uuidLiteral: { prefix: "UUID_TO_BIN('", suffix: "')" },
    // Su collation por defecto (`utf8mb4_0900_ai_ci`) PLIEGA mayúsculas: medido, un índice
    // único rechaza 'acme-1' como duplicado de 'ACME-1'. Ver § Collation de las columnas únicas.
    // `utf8mb4_0900_bin` y no `utf8mb4_bin` (G124, sonda lot-registry, 2026-12-10): la segunda es PAD SPACE, así que
    // 'lote-a ' chocaba con 'lote-a' en la unicidad y un filtro exacto por 'lote-a' encontraba también 'lote-a ', cuando
    // PostgreSQL y MongoDB los distinguen. La primera es NO PAD, binaria y ordena por punto de código: medido en
    // mysql:8.0.46 (TEXT_EQUALITY_CASES, en timer-sql-check).
    caseSensitiveCollation: 'utf8mb4_0900_bin',
    // Y el ORDEN de un texto (D17): con la de por defecto, 'a', 'A' y 'á' empatan (medido en B0). La misma binaria.
    binaryCollation: 'utf8mb4_0900_bin',
    composeService: (db) => ({
      image: 'mysql:8.0',
      environment: {
        MYSQL_DATABASE: db,
        MYSQL_USER: db,
        MYSQL_PASSWORD: 'changeme',
        MYSQL_ROOT_PASSWORD: 'changeme'
      },
      ports: ['3306:3306'],
      volumes: ['db-data:/var/lib/mysql']
    })
  },
  mariadb: {
    id: 'mariadb',
    label: 'MariaDB',
    staleTimestamp: "TIMESTAMP '1970-01-01 00:00:00'",
    heldTimestamp: "TIMESTAMP '2037-12-31 00:00:00'",
    // MEDIDO, no deducido, y el resultado contradice a la deducción: pese a ser el primo de
    // MySQL, aquí el literal NO es `UUID_TO_BIN(...)` —MariaDB ni siquiera tiene esa función, es
    // de MySQL 8— sino el texto entrecomillado, como en PostgreSQL. La razón es el tipo: contra
    // `mariadb:11`, `SHOW COLUMNS FROM jobs` da `id uuid`, el tipo NATIVO que MariaDB tiene desde
    // 10.7 y que el dialecto usa; no `binary(16)` como en MySQL. Verificado ejecutando
    // `node scripts/claim-check.js job-dispatch --database=mariadb`.
    //
    // De qué depende: de la IMAGEN, que este mismo catálogo fija abajo. Por debajo de 10.7 no hay
    // tipo nativo y el mapeo cae a binario, con lo que este literal dejaría de casar —y no
    // fallaría: devolvería vacío—. Cambiar la imagen obliga a volver a medir, y ese comando es
    // exactamente lo que lo dice.
    uuidLiteral: { prefix: "'", suffix: "'" },
    // Misma familia que MySQL: su default también pliega mayúsculas. RAZONADO, no medido —nadie
    // ha arrancado MariaDB en este repo—. Se elige `utf8mb4_bin` y no una `uca1400_..._cs` porque
    // aquella existe en las dos familias y estas solo desde 10.10.
    caseSensitiveCollation: 'utf8mb4_bin',
    binaryCollation: 'utf8mb4_bin',
    kind: 'relational',
    image: 'mariadb:11',
    port: 3306,
    user: (db) => db,
    password: 'changeme',
    serviceKey: 'db',
    cliTool: 'mariadb',
    cliVia: 'devtools',
    cliValidateCmd: "mariadb -h db -u {user} -p'{pass}' -e 'SELECT 1' {db}",
    // El juego de caracteres explícito (G144, control de file-vault del 2026-12-11): el cliente del contenedor
    // usa latin1 por defecto y doble-codifica lo que no es ASCII al leer y al escribir.
    cliQueryArgv: ({ user, pass, db }) => ['mariadb', '--default-character-set=utf8mb4', '-h', 'db', '-u', user, `-p${pass}`, '-N', '-B', db, '-e'],
    cliResetCmd:
      "mariadb -h db -u {user} -p'{pass}' -N -B -e 'SELECT CONCAT(\"TRUNCATE TABLE \", table_name, \";\") FROM information_schema.tables WHERE table_schema = \"{db}\" AND table_name <> \"{history}\"' | mariadb -h db -u {user} -p'{pass}' --init-command='SET FOREIGN_KEY_CHECKS=0' {db}",
    cliDropSchemaCmd:
      "mariadb -h db -u {user} -p'{pass}' -N -B -e 'SELECT CONCAT(\"DROP TABLE IF EXISTS \", table_name, \";\") FROM information_schema.tables WHERE table_schema = \"{db}\"' | mariadb -h db -u {user} -p'{pass}' --init-command='SET FOREIGN_KEY_CHECKS=0' {db}",
    alpinePackages: ['mariadb-client'],
    composeService: (db) => ({
      image: 'mariadb:11',
      environment: {
        MARIADB_DATABASE: db,
        MARIADB_USER: db,
        MARIADB_PASSWORD: 'changeme',
        MARIADB_ROOT_PASSWORD: 'changeme'
      },
      ports: ['3306:3306'],
      volumes: ['db-data:/var/lib/mysql']
    })
  },
  sqlserver: {
    id: 'sqlserver',
    label: 'SQL Server',
    // NO lleva el literal ANSI `TIMESTAMP '…'` de los otros: en T-SQL `TIMESTAMP` es sinónimo de
    // ROWVERSION —un contador binario, no una fecha— y el dialecto no admite literales tipados.
    // Escribirlo como en los demás no daría una fecha rancia: daría un error de tipo, o algo peor.
    // Va como cadena ISO convertida, que es asignable tanto a `datetime2` como al
    // `datetimeoffset` al que Hibernate 6 mapea un `Instant` en este dialecto.
    //
    // ⚠ DECLARADO, NO MEDIDO. Ninguna red lo mira: `java-syntax` borra los literales antes de
    // tokenizar y `compile-check` lo mete dentro de un `javaString()` que escapa siempre, así
    // que un literal incorrecto sale como Java válido. Se mide con
    // `node scripts/claim-check.js job-dispatch --database=sqlserver`.
    staleTimestamp: "CAST('1970-01-01T00:00:00Z' AS datetimeoffset)",
    heldTimestamp: "CAST('2037-12-31T00:00:00Z' AS datetimeoffset)",
    // `CURRENT_TIMESTAMP` aquí devuelve `datetime` en hora LOCAL del servidor, no UTC, y el
    // rescate compara contra un `Instant`. Con el contenedor en UTC coincidiría, pero por
    // coincidencia: el reloj «a ahora» de este motor se nombra aparte.
    nowTimestamp: 'SYSUTCDATETIME()',
    // `uniqueidentifier` acepta el literal en texto con conversión implícita, igual que el
    // `uuid` de PostgreSQL y por el mismo motivo: es un tipo nativo, no bytes.
    uuidLiteral: { prefix: "'", suffix: "'" },
    // Su collation por defecto de servidor (`SQL_Latin1_General_CP1_CI_AS`) también pliega —el
    // `CI` es literalmente «case-insensitive»—. RAZONADO, no medido: nadie ha arrancado SQL Server
    // en este repo. `_CS_AS` es su forma de decir sensible a caja y a acentos.
    caseSensitiveCollation: 'Latin1_General_100_CS_AS',
    // RAZONADO, no medido: `_BIN2` es la que ordena por punto de código.
    binaryCollation: 'Latin1_General_100_BIN2',
    kind: 'relational',
    image: 'mcr.microsoft.com/mssql/server:2022-latest',
    port: 1433,
    user: () => 'sa',
    password: 'Str0ng_Passw0rd1',
    serviceKey: 'db',
    cliTool: 'sqlcmd',
    // sqlcmd (go-sqlcmd) se instala por curl en devtools; no hay paquete apk.
    cliVia: 'devtools',
    cliValidateCmd: "sqlcmd -S db -U {user} -P '{pass}' -C -Q 'SELECT 1'",
    cliQueryArgv: ({ user, pass, db }) => ['sqlcmd', '-S', 'db', '-U', user, '-P', pass, '-C', '-d', db, '-h', '-1', '-W', '-Q'],
    cliResetCmd:
      "sqlcmd -S db -U {user} -P '{pass}' -C -d {db} -Q \"EXEC sp_MSforeachtable 'ALTER TABLE ? NOCHECK CONSTRAINT ALL'; EXEC sp_MSforeachtable @command1 = 'DELETE FROM ?', @whereand = 'AND o.name <> ''{history}'''; EXEC sp_MSforeachtable 'ALTER TABLE ? WITH CHECK CHECK CONSTRAINT ALL'\"",
    cliDropSchemaCmd:
      "sqlcmd -S db -U {user} -P '{pass}' -C -d {db} -Q \"EXEC sp_MSforeachtable 'ALTER TABLE ? NOCHECK CONSTRAINT ALL'; EXEC sp_MSforeachtable 'DROP TABLE ?'\"",
    alpinePackages: [],
    composeService: () => ({
      image: 'mcr.microsoft.com/mssql/server:2022-latest',
      environment: { ACCEPT_EULA: 'Y', MSSQL_SA_PASSWORD: 'Str0ng_Passw0rd1', MSSQL_PID: 'Developer' },
      ports: ['1433:1433'],
      volumes: ['db-data:/var/opt/mssql'],
      healthcheck: {
        test: [
          'CMD-SHELL',
          '/opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$$MSSQL_SA_PASSWORD" -C -Q \'SELECT 1\' || exit 1'
        ],
        interval: '10s',
        timeout: '5s',
        retries: 10
      }
    })
  },
  oracle: {
    id: 'oracle',
    label: 'Oracle Database Free',
    // El literal ANSI sí lo acepta (sintaxis estándar documentada), igual que los tres primeros.
    staleTimestamp: "TIMESTAMP '1970-01-01 00:00:00'",
    heldTimestamp: "TIMESTAMP '2037-12-31 00:00:00'",
    // Sin tipo nativo: `OracleDialect` mapea `java.util.UUID` a `RAW(16)`, así que el literal en
    // texto NO casa con ninguna fila —y, como en MySQL, tampoco falla: el WHERE devuelve vacío—.
    // `HEXTORAW` sobre los 32 hex sin guiones produce esos mismos 16 bytes.
    //
    // ⚠ DECLARADO, NO MEDIDO, igual que el de sqlserver y con el mismo motivo: la única red que
    // ve un literal que no casa es ejecutarlo. Se mide con
    // `node scripts/claim-check.js job-dispatch --database=oracle`.
    uuidLiteral: { prefix: "HEXTORAW(REPLACE('", suffix: "','-',''))" },
    kind: 'relational',
    image: 'gvenzl/oracle-free:23-slim',
    port: 1521,
    user: (db) => db,
    password: 'changeme',
    service: 'FREEPDB1',
    serviceKey: 'db',
    cliTool: 'sqlplus',
    // Oracle Instant Client es demasiado pesado para devtools: sqlplus ya viene
    // dentro del propio contenedor de Oracle, así que se valida ejecutando ahí.
    cliVia: 'dbcontainer',
    // La OTRA forma de invocación, y la razón de que exista este campo.
    //
    // El contrato normal de `cliQueryArgv` es «argv terminado en el flag que toma la sentencia,
    // y el llamante la añade como un elemento más» (`-c`, `-e`, `-Q`, `--eval`). sqlplus no
    // tiene ese flag: lee por la entrada estándar o de un FICHERO. Mientras Oracle no declaró
    // ninguna forma, el arnés se quedaba sin `stallInFlight`, sin `ageForReconciliation` y sin
    // `abandonOutboxEvent` —en silencio—, así que sobre este motor un diseño con rescate, con
    // `reconciledBy` o con outbox no podía tener los escenarios que `crossrefs.js` le exige.
    //
    // Y la salida obvia —`sh -c 'echo … | sqlplus'`— está vetada por la misma razón que
    // `copyIntoContainer` existe: en Windows el cliente de contenedores reconstruye la línea de
    // comandos y se come las comillas de dentro. La vía es la de mongosh: el texto viaja como
    // ARCHIVO y el argv solo lleva su ruta.
    cliQueryForm: 'scriptFile',
    cliScriptExtension: '.sql',
    // Sin las directivas, la salida trae cabecera, líneas en blanco y el «N rows selected» que
    // ningún `parseLong` del arnés sabe leer; sin el `EXIT`, sqlplus se queda esperando otra
    // sentencia y el proceso no termina nunca.
    cliScript: (statement) =>
      ['SET HEADING OFF', 'SET FEEDBACK OFF', 'SET PAGESIZE 0', 'SET VERIFY OFF', 'SET ECHO OFF', 'SET TRIMSPOOL ON', `${statement};`, 'EXIT;', ''].join(
        '\n'
      ),
    // La conexión va con el nombre del PDB escrito, igual que en `url`: el `{service}` de los
    // comandos de arriba lo sustituye devtools, y aquí no hay quien lo sustituya.
    cliQueryArgv: ({ user, pass }) => ['sqlplus', '-s', `${user}/${pass}@//localhost:1521/FREEPDB1`],
    cliValidateCmd: "echo 'SELECT 1 FROM dual;' | sqlplus -s {user}/{pass}@//localhost:1521/{service}",
    cliResetCmd:
      // UPPER(): en Oracle el historial puede quedar como identificador citado en
      // minúsculas o en mayúsculas según la versión.
      'printf "BEGIN FOR t IN (SELECT table_name FROM user_tables WHERE UPPER(table_name) <> \'{HISTORY}\') LOOP EXECUTE IMMEDIATE \'TRUNCATE TABLE \' || t.table_name || \' CASCADE\'; END LOOP; END;\\n/\\n" | sqlplus -s {user}/{pass}@//localhost:1521/{service}',
    cliDropSchemaCmd:
      'printf "BEGIN FOR t IN (SELECT table_name FROM user_tables) LOOP EXECUTE IMMEDIATE \'DROP TABLE \' || t.table_name || \' CASCADE CONSTRAINTS\'; END LOOP; FOR s IN (SELECT sequence_name FROM user_sequences) LOOP EXECUTE IMMEDIATE \'DROP SEQUENCE \' || s.sequence_name; END LOOP; END;\\n/\\n" | sqlplus -s {user}/{pass}@//localhost:1521/{service}',
    alpinePackages: [],
    composeService: (db) => ({
      image: 'gvenzl/oracle-free:23-slim',
      environment: { ORACLE_PASSWORD: 'changeme', APP_USER: db, APP_USER_PASSWORD: 'changeme' },
      ports: ['1521:1521'],
      volumes: ['db-data:/opt/oracle/oradata']
    })
  },
  // H2 estuvo aquí y se retiró: como motor de un servicio no aporta y contradice al método.
  // Acepta la sintaxis de SKIP LOCKED y la IGNORA —las réplicas siguen compitiendo y nadie se
  // entera—, no declara `staleTimestamp` ni `uuidLiteral`, así que el arnés no puede fabricar
  // la precondición del rescate ni la de la reconciliación… mientras `crossrefs.js` EXIGE esos
  // escenarios, porque esa exigencia se emite en keel-core antes de elegir stack. Y las
  // migraciones de db/migration/ se escriben para el dialecto real. Un servicio sobre H2 era uno
  // en el que tres mecanismos no se pueden probar y el cuarto miente.
  //
  // El H2 del perfil `test` NO es este y se queda: vive en config.js y en la dependencia
  // `testRuntimeOnly` de gradle.js, es la base en memoria de la suite unitaria y vale para
  // cualquier motor relacional.
  mongodb: {
    id: 'mongodb',
    label: 'MongoDB',
    kind: 'document',
    image: MONGO_IMAGE,
    port: 27017,
    user: (db) => db,
    password: 'changeme',
    serviceKey: 'db',
    cliTool: 'mongosh',
    // mongosh no tiene paquete apk y el tarball oficial pesa más que la imagen de
    // devtools entera; ya viene dentro de la imagen de Mongo, así que se valida
    // ahí — mismo motivo y mismo mecanismo que Oracle con sqlplus.
    cliVia: 'dbcontainer',
    // Se sondea rs.status() y no un ping, a propósito: una base que responde al ping
    // pero cuyo replica set no ha arrancado pasaría el check y fallaría en la primera
    // transacción —justo el falso positivo que la validación de infra existe para
    // cazar—. rs.status() lanza mientras el conjunto no exista, así que el fallo sale
    // aquí y no tres fases más tarde.
    cliValidateCmd:
      "mongosh 'mongodb://{user}:{pass}@localhost:27017/{db}?authSource=admin&directConnection=true' --quiet --eval 'rs.status().ok'",
    cliQueryArgv: ({ user, pass, db }) => [
      'mongosh',
      `mongodb://${user}:${pass}@localhost:27017/${db}?authSource=admin&directConnection=true`,
      '--quiet', '--eval'
    ],
    // Vacía los documentos preservando colecciones e ÍNDICES: los índices son el
    // equivalente del esquema aquí, y recrearlos en cada flujo sería el error
    // simétrico a truncar el historial de migraciones en la rama relacional. No hay
    // historial de migraciones que excluir porque no hay migraciones. De keel_timer se conservan los RECURRENTES (su
    // `_id` acaba en el uuid nulo: timerDocumentId de timer-store.js), que son el reloj de la app; los plazos se borran.
    cliResetCmd:
      "mongosh 'mongodb://{user}:{pass}@localhost:27017/{db}?authSource=admin&directConnection=true' --quiet --eval 'db.getCollectionNames().forEach(function (c) { if (c === \"keel_timer\") { db.getCollection(c).deleteMany({ _id: { $not: /\\|00000000-0000-0000-0000-000000000000$/ } }); } else { db.getCollection(c).deleteMany({}); } })'",
    // El equivalente de --schema: borra la base entera, índices incluidos.
    // MongoIndexConfig los recrea en el siguiente arranque.
    cliDropSchemaCmd:
      "mongosh 'mongodb://{user}:{pass}@localhost:27017/{db}?authSource=admin&directConnection=true' --quiet --eval 'db.dropDatabase()'",
    alpinePackages: [],
    composeService: (db) => ({
      image: MONGO_IMAGE,
      // Las transacciones multi-documento (agregado + outbox_event en el mismo
      // commit) SOLO existen sobre un replica set, así que hasta la infraestructura
      // de prueba arranca como uno de un solo miembro.
      //
      // Y un replica set CON autenticación exige autenticación entre miembros, que
      // mongod solo acepta por keyFile: sin él no arranca siquiera —«security.keyFile
      // is required when authorization is enabled with replica sets»— y el contenedor
      // muere con exit 2 antes del primer sondeo. El secreto se genera en el arranque
      // y no se persiste a propósito: con un solo miembro solo se usa para hablar
      // consigo mismo, así que regenerarlo en cada arranque no rompe nada y evita
      // meter un secreto en el repo. El `exec docker-entrypoint.sh` conserva el
      // arranque de la imagen oficial —es quien crea el usuario root a partir de las
      // MONGO_INITDB_*— y el chown es necesario porque mongod exige que el keyFile
      // sea suyo y solo suyo (0400).
      command: [
        'bash',
        '-c',
        [
          'openssl rand -base64 756 > /data/keyfile',
          'chmod 400 /data/keyfile',
          'chown mongodb:mongodb /data/keyfile',
          'exec docker-entrypoint.sh mongod --replSet rs0 --keyFile /data/keyfile --bind_ip_all'
        ].join(' && ')
      ],
      environment: {
        MONGO_INITDB_ROOT_USERNAME: db,
        MONGO_INITDB_ROOT_PASSWORD: 'changeme',
        MONGO_INITDB_DATABASE: db
      },
      ports: ['27017:27017'],
      volumes: ['db-data:/data/db'],
      healthcheck: mongoHealthcheck(db)
    })
  }
};

/**
 * Healthcheck que además INICIA el replica set, y es idempotente: `rs.status()`
 * lanza mientras el conjunto no existe, y el catch lo inicia; en las pasadas
 * siguientes devuelve ok y no toca nada.
 *
 * Va aquí y no en un contenedor `mongo-init` aparte porque un sidecar one-shot
 * nunca llega a `healthy`, y deploy.js construye su `depends_on: service_healthy`
 * recorriendo los servicios con healthcheck: la app arrancaría contra una base sin
 * replica set iniciado y moriría en la primera transacción. Con esto, arranque y
 * espera son la misma pieza, igual en infra/ que en deploy/.
 */
function mongoHealthcheck(db) {
  const init = `rs.initiate({_id:'rs0',members:[{_id:0,host:'db:27017'}]}).ok`;
  return {
    test: [
      'CMD-SHELL',
      `mongosh -u ${db} -p changeme --authenticationDatabase admin --quiet --eval "try { rs.status().ok } catch (e) { ${init} }" | grep -q 1`
    ],
    interval: '5s',
    timeout: '5s',
    retries: 30
  };
}

// Aislamiento de la mensajería entre flujos de validación. `cliPurgeCmd` es la
// primitiva que vacía un destino ({destination}) desde el contenedor devtools:
// la ejecuta infra/reset-db.sh por cada canal declarado, igual que ya hace con la
// BD y la caché. Sin ella, publishedMessages(...) devuelve mensajes de corridas
// anteriores (RabbitMQ sirve desde la CABEZA de la cola, así que basta con unas
// pocas sesiones acumuladas para que nada de lo que se lee sea del escenario en
// curso). Kafka no tiene purga con kcat: su aislamiento es una marca de offset
// que vive en el proceso de test (ver AbstractFlowIT), no en el script.
/**
 * Nombre del contenedor del broker en infra/docker-compose.yaml. Fuente única de
 * docker.js (que lo estampa como `container_name`) y del arnés de integración (que
 * lo detiene y lo levanta en los escenarios de outbox): si cada uno lo compusiera
 * por su cuenta, el día que cambie el patrón el arnés detendría un contenedor que
 * no existe y el fallo saldría como un timeout, muy lejos de su causa.
 */
/**
 * Nombre del contenedor de herramientas (devtools) de infra/: desde él hablan con el broker y la base
 * los scripts de infra/ y el arnés de integración de cada generador. Fuente única de todos.
 */
export function devtoolsContainer(serviceName) {
  return `${serviceName}-devtools`;
}

export function brokerContainer(serviceName, broker) {
  return `${serviceName}-${broker.serviceKey}`;
}

/**
 * Nombre fijo del contenedor del almacenamiento, por lo mismo que el del broker: el arnés
 * lo detiene y lo levanta en el escenario de «bucket caído», y docker.js lo estampa como
 * `container_name`. Fuente única de los dos. Solo existe con un almacenamiento que
 * levanta contenedor (minio).
 */
export function storageContainer(serviceName, storage) {
  return `${serviceName}-${storage.serviceKey}`;
}

/**
 * Nombre fijo del contenedor de la base en infra/docker-compose.yaml. Fuente única del compose
 * y del arnés, que lo detiene y lo levanta en los escenarios de «almacén indisponible».
 */
export function databaseContainer(serviceName) {
  return `${serviceName}-db`;
}

/**
 * Nombre fijo del contenedor del relay de correo de prueba (Mailpit), por lo mismo que el del
 * broker: el arnés lo detiene y lo levanta en los escenarios de «relay caído», donde el envío
 * falla sin respuesta del relay —no es un rechazo, que se alcanza con el chaos del buzón—.
 */
export function mailContainer(serviceName) {
  return `${serviceName}-${MAIL_SERVICE}`;
}

/**
 * Los plazos del productor de Kafka: cuánto puede retener un envío sin confirmar. Cortos en el perfil
 * `local` —el de los escenarios— y el default de Kafka en el resto, por variable de entorno; las mismas
 * variables en los dos generadores.
 *
 * Por qué existen (K2, corridas payment-checkout 2026-10-02): el dispatcher del outbox espera el ack, y con
 * el broker caído ese envío espera en el buffer del productor hasta `delivery.timeout.ms`, que por defecto
 * es de 120 s. El escenario del relay que se rinde abandona el evento y levanta el broker dentro de esa
 * ventana, así que el envío pendiente se completaba y el evento abandonado SALÍA.
 *
 * `maxBlock` es del cliente de Java (`max.block.ms`, lo que `send()` puede bloquear esperando metadatos);
 * librdkafka no lo tiene: encola sin bloquear, y lo acota `delivery`.
 */
export const KAFKA_PRODUCER_TIMEOUTS = {
  delivery: { key: 'delivery.timeout.ms', env: 'KAFKA_PRODUCER_DELIVERY_TIMEOUT_MS', local: 15000, default: 120000 },
  request: { key: 'request.timeout.ms', env: 'KAFKA_PRODUCER_REQUEST_TIMEOUT_MS', local: 5000, default: 30000 },
  maxBlock: { key: 'max.block.ms', env: 'KAFKA_PRODUCER_MAX_BLOCK_MS', local: 5000, default: 60000 }
};

export const BROKERS = {
  kafka: {
    id: 'kafka',
    label: 'Apache Kafka',
    image: 'apache/kafka:3.8.0',
    port: '9092 (host) / 29092 (red)',
    serviceKey: 'kafka',
    cliTool: 'kcat',
    cliVia: 'devtools',
    // El listener interno kafka:29092 es el alcanzable desde la red de compose.
    cliValidateCmd: 'kcat -b kafka:29092 -L',
    // Sin purga: kcat no borra registros y devtools no trae las CLIs de Kafka. El
    // aislamiento lo da la marca de offset de AbstractFlowIT.
    cliPurgeCmd: null,
    alpinePackages: ['kcat'],
    // KRaft single-node con doble listener: EXTERNAL (localhost:9092) para la app
    // en el host e INTERNAL (kafka:29092) para clientes dentro de la red (devtools).
    composeServices: () => ({
      kafka: {
        image: 'apache/kafka:3.8.0',
        environment: {
          KAFKA_NODE_ID: 1,
          KAFKA_PROCESS_ROLES: 'broker,controller',
          KAFKA_CONTROLLER_QUORUM_VOTERS: '1@kafka:9093',
          KAFKA_LISTENERS: 'INTERNAL://0.0.0.0:29092,EXTERNAL://0.0.0.0:9092,CONTROLLER://0.0.0.0:9093',
          KAFKA_ADVERTISED_LISTENERS: 'INTERNAL://kafka:29092,EXTERNAL://localhost:9092',
          KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: 'INTERNAL:PLAINTEXT,EXTERNAL:PLAINTEXT,CONTROLLER:PLAINTEXT',
          KAFKA_INTER_BROKER_LISTENER_NAME: 'INTERNAL',
          KAFKA_CONTROLLER_LISTENER_NAMES: 'CONTROLLER',
          KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
        },
        ports: ['9092:9092']
      }
    })
  },
  rabbitmq: {
    id: 'rabbitmq',
    label: 'RabbitMQ',
    image: 'rabbitmq:4-management',
    port: '5672 / 15672 (UI)',
    serviceKey: 'rabbitmq',
    cliTool: 'curl (management API)',
    cliVia: 'devtools',
    cliValidateCmd: 'curl -sf -u guest:guest http://rabbitmq:15672/api/healthchecks/node',
    // Vacía la cola por la management API. Un 404 (la cola aún no existe porque la
    // app no ha arrancado nunca) no es un fallo del reset: el script lo tolera.
    cliPurgeCmd:
      'curl -sf -u guest:guest -XDELETE http://rabbitmq:15672/api/queues/%2F/{destination}/contents',
    alpinePackages: [],
    composeServices: () => ({
      rabbitmq: {
        image: 'rabbitmq:4-management',
        environment: { RABBITMQ_DEFAULT_USER: 'guest', RABBITMQ_DEFAULT_PASS: 'guest' },
        ports: ['5672:5672', '15672:15672']
      }
    })
  },
  snssqs: {
    id: 'snssqs',
    label: 'Amazon SNS/SQS (LocalStack de prueba)',
    image: 'localstack/localstack:3.8',
    port: 4566,
    serviceKey: 'localstack',
    cliTool: 'aws',
    cliVia: 'devtools',
    cliValidateCmd: 'aws --endpoint-url http://localstack:4566 --region us-east-1 sns list-topics',
    // PurgeQueue de SQS. En AWS real está limitada a una vez cada 60 s por cola;
    // LocalStack no aplica esa cuota, pero el script tolera el fallo por si acaso.
    cliPurgeCmd:
      'aws --endpoint-url http://localstack:4566 --region us-east-1 sqs purge-queue --queue-url http://localstack:4566/000000000000/{destination}',
    alpinePackages: ['aws-cli'],
    composeServices: () => ({
      localstack: {
        image: 'localstack/localstack:3.8',
        environment: { SERVICES: 'sns,sqs', DEBUG: '0', ...LOCAL_AWS_ENV },
        ports: ['4566:4566']
      }
    })
  }
};

export const AUTH = {
  keycloak: {
    id: 'keycloak',
    label: 'Keycloak (contenedor de prueba)',
    image: 'quay.io/keycloak/keycloak:26.3.1',
    port: 8180,
    serviceKey: 'keycloak',
    cliTool: 'curl',
    cliVia: 'devtools',
    cliValidateCmd: 'curl -sf http://keycloak:8080/realms/master',
    alpinePackages: [],
    composeServices: () => ({
      keycloak: {
        image: 'quay.io/keycloak/keycloak:26.3.1',
        command: 'start-dev',
        environment: {
          KC_BOOTSTRAP_ADMIN_USERNAME: 'admin',
          KC_BOOTSTRAP_ADMIN_PASSWORD: 'admin',
          KC_HTTP_ENABLED: 'true'
        },
        ports: ['8180:8080']
      }
    })
  },
  // Amazon Cognito. En LOCAL no se levanta Cognito ni un emulador de su API: se
  // levanta un servidor OAuth2 que emite tokens con la FORMA de los de Cognito.
  //
  // El servicio generado es un resource server puro —nunca llama a la API de
  // administración de Cognito—, así que lo único que consume es el token: JWKS,
  // `iss`, `exp` y los claims (`cognito:groups`, `scope`, `client_id`). Emular esa
  // superficie cubre el diseño entero; emular la API de AWS, no: cognito-local (y
  // moto) solo implementan `USER_PASSWORD_AUTH`, así que con ellos la mitad M2M del
  // diseño se queda sin poder ejercitarse, y el pool id lo generan ellos, lo que
  // además deja el issuer sin ser determinista. LocalStack sí lo cubre entero, pero
  // Cognito está en sus planes de pago.
  //
  // Lo que esto NO prueba, y por eso el label lo dice: el mock no valida contraseñas
  // (autenticar no es responsabilidad del servicio generado) ni emula el alta de
  // pools, grupos y usuarios (eso se valida contra Cognito real, ver la skill).
  cognito: {
    id: 'cognito',
    label: 'Amazon Cognito (contrato de token emulado en local con mock-oauth2-server)',
    image: 'ghcr.io/navikt/mock-oauth2-server:6.0.1',
    port: 9229,
    serviceKey: 'cognito-mock',
    cliTool: 'curl',
    cliVia: 'devtools',
    // /isalive, no /health: es el endpoint que usa el propio compose de la imagen. Con /health
    // contesta 405 y el sondeo da un falso negativo sobre un emulador que está sirviendo bien.
    cliValidateCmd: 'curl -sf http://cognito-mock:8080/isalive',
    alpinePackages: [],
    // El issuerId es el primer segmento de la ruta, y de él cuelgan `/token`,
    // `/jwks` y el descubrimiento. El config lo genera build desde el diseño
    // (auth-provisioning.js), igual que el realm de Keycloak.
    composeServices: () => ({
      'cognito-mock': {
        image: 'ghcr.io/navikt/mock-oauth2-server:6.0.1',
        environment: { JSON_CONFIG_PATH: '/cognito/mock-oauth2-config.json' },
        volumes: ['./cognito/mock-oauth2-config.json:/cognito/mock-oauth2-config.json:ro'],
        ports: ['9229:8080']
      }
    })
  },
  none: {
    id: 'none',
    label: 'Ninguno (solo placeholder issuer-uri)',
    cliVia: null,
    composeServices: () => ({})
  }
};

export const CACHES = {
  redis: {
    id: 'redis',
    label: 'Redis',
    image: 'redis:7-alpine',
    port: 6379,
    serviceKey: 'redis',
    cliTool: 'redis-cli',
    cliVia: 'devtools',
    cliValidateCmd: 'redis-cli -h redis PING',
    alpinePackages: ['redis'],
    composeServices: () => ({
      redis: {
        image: 'redis:7-alpine',
        ports: ['6379:6379']
      }
    })
  },
  valkey: {
    id: 'valkey',
    label: 'Valkey (compatible Redis)',
    image: 'valkey/valkey:8-alpine',
    port: 6379,
    serviceKey: 'valkey',
    cliTool: 'redis-cli',
    cliVia: 'devtools',
    cliValidateCmd: 'redis-cli -h valkey PING',
    alpinePackages: ['redis'],
    composeServices: () => ({
      valkey: {
        image: 'valkey/valkey:8-alpine',
        ports: ['6379:6379']
      }
    })
  }
};

// ─── MinIO: de dónde sale cada pieza ─────────────────────────────────────────
//
// Ni el binario ni las imágenes salen ya de donde salían, y las dos cosas dejaron
// de funcionar para todo el mundo a la vez:
//
//   · `dl.min.io` devuelve **410 Gone** desde que MinIO archivó la distribución
//     pública de `mc`. El `curl` del toolbox no falla por eso: descarga la página
//     de error y la marca ejecutable, así que el síntoma aparece mucho después y
//     muy lejos —los dos checks de MinIO de `validate-infra.sh` en rojo con un
//     MinIO que funciona perfectamente—.
//   · Docker Hub deniega el pull anónimo de `minio/minio` y `minio/mc` **enteros**,
//     no de estos tags: `latest` contesta el mismo 401. No es una máquina, es
//     cualquier entorno sin credenciales.
//   · quay.io, que fue el relevo, hace lo mismo desde 2026-10: 401 en cualquier tag
//     de los dos repositorios, y `ghcr.io/minio` contesta 403. MinIO ya no publica
//     imágenes en ningún registro anónimo.
//
// Las dos piezas salen del fork comunitario `pgsty` (Pigsty), que sigue compilando
// MinIO y `mc` con la misma licencia, el mismo binario y los mismos flags, y los
// publica en Docker Hub con tags `RELEASE.*` fijables y en releases de GitHub. Se
// descartó `cgr.dev/chainguard/minio`: su nivel gratuito solo sirve `latest`, y un
// compose sin versión fijada cambia de servidor sin que nadie toque el generador.
// El registro va EXPLÍCITO (`docker.io/…`): podman sin `unqualified-search-registries`
// no resuelve un nombre corto.
//
// La VERSIÓN de `mc` es una sola constante: el del toolbox y el del sidecar hablan
// con el mismo MinIO, y dos números que tienen que coincidir escritos en dos sitios
// coinciden hasta que alguien toca uno.

export const MC_RELEASE = 'RELEASE.2026-09-16T00-00-00Z';
export const MC_IMAGE = `docker.io/pgsty/mc:${MC_RELEASE}`;
export const MINIO_IMAGE = 'docker.io/pgsty/minio:RELEASE.2026-08-04T00-00-00Z';

// `RELEASE.2026-09-16T00-00-00Z` → `20260916000000`: el fork nombra sus tarballs por
// la fecha compacta de la release, no por la etiqueta.
const MC_RELEASE_STAMP = MC_RELEASE.replace(/^RELEASE\./, '').replace(/[^0-9]/g, '');

/**
 * El mismo `mc`, como tarball para el toolbox alpine (no hay paquete apk). Dentro
 * viene el binario con el nombre `mcli`; el Dockerfile lo instala como `mc`.
 *
 * Se descarga de la release en vez de copiarse de `MC_IMAGE` con un
 * `COPY --from=…` porque es la forma que ya usa `sqlcmd` en esa misma función y
 * porque no depende de adivinar en qué ruta guarda el binario una imagen ajena.
 */
export const MC_BINARY_URL = `https://github.com/pgsty/mc/releases/download/${MC_RELEASE}/mcli_${MC_RELEASE_STAMP}.0.0_linux_amd64.tar.gz`;

// Sidecar que deja el MinIO de prueba con los buckets del diseño ya creados y
// con su policy aplicada, antes de que arranque el servicio.
//
// Por qué aquí y no en un @PostConstruct del adaptador: crear el bucket del
// ENTORNO DE PRUEBA es infraestructura, y la infraestructura la genera build.
// Dejarlo en el código de aplicación lo convertía en algo que el agente tenía
// que acordarse de escribir, y su ausencia solo se descubría en la validación
// funcional —bloqueando en cascada toda la superficie que sube o lee ficheros—
// después de haber gastado un ciclo entero. El adaptador sigue necesitando su
// propio ensureBucket/ensurePublicRead idempotente para los entornos reales,
// donde no hay compose que valga (ver la skill keel-spring-s3).
//
// Todo el script es idempotente: `mb --ignore-existing` no falla si el bucket
// ya está, y `anonymous set download` reescribe la policy completa.
function minioInitService(buckets) {
  const steps = buckets.flatMap((bucket) => {
    const lines = [`mc mb --ignore-existing local/${bucket.physicalName};`];
    if (bucket.visibility === 'public') {
      // Crear el bucket no lo hace público: MinIO y S3 los crean privados, y sin
      // esto la subida responde 201 y la lectura directa de la URL, 403.
      lines.push(`mc anonymous set download local/${bucket.physicalName};`);
    }
    return lines;
  });
  const script = [
    'until mc alias set local http://minio:9000 minioadmin minioadmin >/dev/null 2>&1; do sleep 1; done;',
    ...steps,
    'mc ls local;'
  ].join('\n');

  // Sin `restart`: corre una vez y termina, que es el default de compose. Declarar
  // `restart: "no"` explícitamente lo rompía en podman-compose, que lee el YAML con
  // su propio parser (el `no` sin comillas es el booleano false de YAML) y aborta
  // con «"False" is not a valid restart policy» — el sidecar no llegaba a crearse y
  // toda la superficie que sube o lee ficheros quedaba bloqueada. `infra/` declara
  // podman como runtime de primera clase (conventions/infra-validation.md), así que
  // el compose generado no puede depender de una extensión de docker-compose.
  return {
    image: MC_IMAGE,
    depends_on: ['minio'],
    entrypoint: ['sh', '-c', script + '\n']
  };
}

export const STORAGE = {
  minio: {
    id: 'minio',
    label: 'MinIO (compatible S3, contenedor de prueba)',
    // MinIO habla protocolo S3: el mismo SDK sirve para dev (MinIO) y prod (S3).
    image: MINIO_IMAGE,
    port: '9000 / 9001 (consola)',
    serviceKey: 'minio',
    cliTool: 'mc',
    // mc (MinIO client) se instala por curl en devtools; no hay paquete apk.
    cliVia: 'devtools',
    cliValidateCmd: 'mc alias set local http://minio:9000 minioadmin minioadmin >/dev/null && mc ready local',
    alpinePackages: [],
    composeServices: (model) => {
      const services = {
        minio: {
          image: MINIO_IMAGE,
          command: 'server /data --console-address ":9001"',
          environment: { MINIO_ROOT_USER: 'minioadmin', MINIO_ROOT_PASSWORD: 'minioadmin' },
          ports: ['9000:9000', '9001:9001'],
          volumes: ['minio-data:/data']
        }
      };
      const buckets = model ? declaredBuckets(model) : [];
      if (buckets.length > 0) services['minio-init'] = minioInitService(buckets);
      return services;
    }
  },
  s3: {
    id: 's3',
    label: 'Amazon S3 (sin contenedor de prueba)',
    cliVia: null,
    composeServices: () => ({})
  }
};

// ─── Pasarelas de pago (capa payments, DSL 2.19) ────────────────────────────
//
// La pasarela es una categoría de stack como el broker: el diseño declara la capa `payments`
// sin nombrar ninguna, y build pregunta con cuál se genera. Lo que cambia entre pasarelas —su
// contrato HTTP, cómo firma sus avisos, la unidad del importe, la cabecera de idempotencia— vive
// aquí y en su adaptador, nunca en el diseño. Qué CAPACIDADES cubre cada una no está aquí: es la
// matriz de `gateway-support.js`, que es lo que build contrasta con el diseño antes de generar.
//
// Sin SDK a propósito: el adaptador habla HTTP con el RestClient de Spring. Así la idempotencia
// saliente, los timeouts y el doble de prueba (WireMock, `HTTP_STUB`) son los mismos para todas,
// y el arnés no depende de lo que cada SDK esconda. Contratos verificados contra la documentación
// oficial: docs/pasarelas/fase0-contratos-stripe-mercadopago.md.
//
// `webhook.notification`: `snapshot` si el aviso trae el objeto (la firma cubre el cuerpo),
// `thin` si solo trae el id. Da igual para el desenlace —el servidor SIEMPRE lo consulta— pero
// no para la verificación: con `thin` la firma no cubre el cuerpo.
export const PAYMENT_GATEWAYS = {
  stripe: {
    id: 'stripe',
    label: 'Stripe (Payment Intents)',
    baseUrl: 'https://api.stripe.com',
    // Importe entero en la unidad menor de la moneda (1099 = 10.99).
    amountUnit: 'minor',
    idempotencyHeader: 'Idempotency-Key',
    auth: 'basic-secret-key',
    env: { apiKey: 'STRIPE_SECRET_KEY', webhookSecret: 'STRIPE_WEBHOOK_SECRET', baseUrl: 'STRIPE_BASE_URL' },
    webhook: {
      path: 'stripe',
      signatureHeader: 'Stripe-Signature',
      // HMAC-SHA256 de `${t}.${cuerpo crudo}` con el secreto del endpoint; solo cuenta v1.
      scheme: 'stripe-v1',
      notification: 'snapshot',
      toleranceSeconds: 300
    }
  },
  mercadopago: {
    id: 'mercadopago',
    label: 'MercadoPago (API de Orders)',
    baseUrl: 'https://api.mercadopago.com',
    // Decimal en la unidad mayor (10.99).
    amountUnit: 'major',
    idempotencyHeader: 'X-Idempotency-Key',
    auth: 'bearer-access-token',
    env: { apiKey: 'MERCADOPAGO_ACCESS_TOKEN', webhookSecret: 'MERCADOPAGO_WEBHOOK_SECRET', baseUrl: 'MERCADOPAGO_BASE_URL' },
    webhook: {
      path: 'mercadopago',
      signatureHeader: 'x-signature',
      // HMAC-SHA256 del manifiesto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`. No cubre el cuerpo.
      scheme: 'mercadopago-manifest',
      notification: 'thin',
      toleranceSeconds: 300
    }
  }
};

// ─── Proveedores de prueba de las integraciones salientes ────────────────────
//
// Un servicio que depende de otro por HTTP no tiene con quién hablar en `infra/`:
// el proveedor real no está, y sin él ningún escenario FL-* que atraviese un
// cliente de la capa `http-clients` se puede puntuar — falla por conexión
// rechazada, que no dice nada sobre el código. WireMock lo cierra hablando el
// mismo protocolo por el mismo socket que hablaría el proveedor: la prueba sigue
// siendo de caja negra. No es un doble en el sentido que prohíbe
// conventions/integration-tests.md (@MockBean, @EmbeddedKafka): esos sustituyen
// la fontanería DENTRO de la JVM; esto es un proceso aparte, exactamente igual
// que LocalStack sustituye a SNS/SQS.
//
// No es una elección de stack: no entra en CATALOG ni en STACK_DEFAULTS ni en el
// cuestionario. Se gatea por diseño (capa http-clients), como la skill
// keel-spring-httpclient.
export const HTTP_STUB = {
  id: 'wiremock',
  label: 'WireMock (proveedor de prueba de las integraciones salientes)',
  image: 'wiremock/wiremock:3.13.1',
  port: 8080,
  publishedPort: 8090,
  serviceKey: 'wiremock',
  cliTool: 'curl',
  cliVia: 'devtools',
  // /__admin/mappings responde 200 en cuanto el admin API está en pie, sin
  // depender de qué versión introdujo /__admin/health.
  cliValidateCmd: 'curl -sf -o /dev/null http://wiremock:8080/__admin/mappings',
  // Deja el stub como recién arrancado: borra los mappings programados por el
  // flujo anterior y el log de peticiones que verifican los tests.
  cliResetCmd: 'curl -sf -o /dev/null -XPOST http://wiremock:8080/__admin/reset',
  composeServices: () => ({
    wiremock: {
      image: 'wiremock/wiremock:3.13.1',
      // --verbose deja en el log qué petición no casó con ningún mapping, que es
      // el diagnóstico que hace falta cuando un escenario falla contra el stub.
      command: ['--verbose', '--global-response-templating'],
      ports: ['8090:8080'],
      volumes: ['./http-stubs:/home/wiremock:z']
    }
  })
};

// ─── Destino de prueba del correo saliente ───────────────────────────────────
//
// Gemelo exacto de HTTP_STUB, y por el mismo motivo: un servicio que manda correo
// no tiene a quién mandárselo en `infra/`. Sin destino SMTP, cualquier escenario
// FL-* que termine en un correo falla por conexión rechazada —que no dice nada
// sobre el código— y la capa `mail` queda sin poder puntuarse.
//
// Mailpit es un servidor SMTP que acepta la conexión, la autenticación y el
// mensaje, y NO entrega nada a nadie: se lo queda y lo sirve por una API REST.
// Eso es lo que convierte «se envía el correo correcto» en algo que un test
// automático puede afirmar; sin la API, la verificación del correo es siempre
// manual. Y de paso quita el accidente que ocurre el primer día con un proveedor
// real en desarrollo: ningún correo de pruebas puede llegar a una dirección de
// verdad.
//
// No es un doble en el sentido que prohíbe conventions/integration-tests.md: no
// sustituye nada dentro de la JVM, es un proceso aparte hablando SMTP por el
// mismo socket que hablaría el proveedor. Igual que WireMock y que LocalStack.
//
// No es una elección de stack: no entra en CATALOG como categoría elegible ni en
// STACK_DEFAULTS ni en el cuestionario. Se gatea por diseño (capa mail).
//
// Lo que NO cubre, y por eso la skill lo dice en voz alta: no rebota nada por su
// cuenta (el rechazo de un destinatario lo PIDE el arnés con chaos —ver
// mail-probes.js § CHAOS_REJECT_RECIPIENTS—, y la lista de supresión y el webhook de
// rebotes hay que simularlos invocando el endpoint), no dice nada sobre entregabilidad (SPF, DKIM, DMARC y reputación son
// trabajo de DNS y de proveedor) y no aplica los límites del proveedor (tamaño
// máximo del mensaje, envíos por segundo): lo acepta todo.
export const MAIL_SINK = {
  id: 'mailpit',
  label: 'Mailpit (destino SMTP de prueba)',
  image: MAIL_IMAGE,
  // El puerto que sondea y consulta todo el mundo es el HTTP; el SMTP es al que
  // apunta la aplicación y no se sondea con curl.
  port: MAIL_HTTP_PORT,
  smtpPort: MAIL_SMTP_PORT,
  serviceKey: MAIL_SERVICE,
  cliTool: 'curl',
  cliVia: 'devtools',
  // Los comandos salen de mail-probes.js, no de un literal: el arnés y este
  // sondeo tienen que hablar con la MISMA API o el gate en vivo prueba otra cosa.
  cliValidateCmd: mailValidateCmd(),
  // Vacía el buzón entre flujos de validación. Sin esto, un correo del flujo
  // anterior sigue ahí y el Then del siguiente afirma sobre el mensaje equivocado
  // — el mismo fallo que la purga de los canales del broker existe para evitar.
  cliResetCmd: mailResetCmd(),
  composeServices: () => ({
    mailpit: {
      image: MAIL_IMAGE,
      environment: {
        // Buzón acotado: la infraestructura de prueba se levanta y se tira, y un
        // buzón sin tope crece durante toda una corrida del pipeline.
        MP_MAX_MESSAGES: 500,
        // Sin autenticación SMTP en local, que es lo que hace que el fragmento
        // `local` de la app no necesite credenciales (ver parameters/local/mail.yaml).
        MP_SMTP_AUTH_ACCEPT_ANY: 'true',
        MP_SMTP_AUTH_ALLOW_INSECURE: 'true',
        // Habilita la API de chaos, que arranca con todo a probabilidad 0: sin esto el
        // arnés no puede pedir que el relay rechace, y el estado `failed` de un envío no
        // se alcanza en caja negra.
        ...MAIL_CHAOS_ENV,
        // Rechazo SELECTIVO: los destinatarios del TLD reservado `.invalid` reciben un 550 a su
        // RCPT TO y el resto de la transacción sigue. Es lo que alcanza el envío parcialmente
        // rechazado, que el chaos —todo o nada— no puede (mail-probes.js).
        ...MAIL_SELECTIVE_REJECT_ENV
      },
      ports: [`${MAIL_SMTP_PORT}:${MAIL_SMTP_PORT}`, `${MAIL_HTTP_PORT}:${MAIL_HTTP_PORT}`]
    }
  })
};

// ─── Telemetría (patrón colector) ───────────────────────────────────────────
//
// Una elección de STACK, no del diseño: el DSL no dice nada de observabilidad y el mismo diseño
// se genera con o sin ella. Por eso no entra en CATEGORY_APPLIES (stack-config.js): no hay capa
// que la pida, y un keel-stack.json anterior sin la clave se lee como `none` sin repreguntar.
//
// Con `otel` el servidor emite trazas, métricas y logs por OTLP a UN colector, y solo conoce su
// endpoint. Cambiar de backend es cambiar el bloque `exporters` de deploy/otel/collector.yaml,
// nunca el código ni la config de la app: esa es toda la razón de poner un colector en medio.
export const TELEMETRY = {
  none: { id: 'none', label: 'Sin telemetría' },
  otel: { id: 'otel', label: 'OpenTelemetry (trazas, métricas y logs por OTLP a un colector)' }
};

/**
 * La infraestructura de telemetría de deploy/ y el endpoint al que habla la app. Fuente ÚNICA:
 * el receptor del colector, la variable que la app lee y los puertos publicados salen de aquí,
 * y un test cruza las tres proyecciones. Con dos copias, basta que una cambie de puerto para que
 * la app exporte a un sitio donde no escucha nadie —y los exportadores fallan en silencio: un
 * WARN cada pocos segundos y ninguna traza—.
 *
 * Solo deploy/: infra/ es la infraestructura de los escenarios FL-*, y la telemetría no tiene
 * escenarios. En el perfil `local` (el de la suite) la exportación va apagada por defecto.
 */
export const TELEMETRY_INFRA = {
  collector: {
    serviceKey: 'otel-collector',
    // contrib y no core: `resourcedetection` y `transform`, que usa la config generada, solo
    // existen en la distribución contrib.
    image: 'otel/opentelemetry-collector-contrib:0.161.0',
    grpcPort: 4317,
    httpPort: 4318,
    healthPort: 13133
  },
  // Backend de PRUEBA para mirar las tres señales en local: Tempo + Loki + Mimir + Grafana en un
  // solo contenedor. No es parte del patrón —el colector le exporta por OTLP igual que le
  // exportaría a cualquier otro—, es lo que hay detrás mientras nadie elija otro.
  backend: {
    serviceKey: 'lgtm',
    image: 'grafana/otel-lgtm:0.33.1',
    otlpHttpPort: 4318,
    grafanaPort: 3000,
    // 3001 y no 3000 en el host: el 3000 es el origen CORS del perfil local (LOCAL_CORS_ORIGINS),
    // el de una SPA en desarrollo.
    grafanaPublishedPort: 3001
  },
  // La ÚNICA variable que la app lee para saber dónde exportar; las tres rutas OTLP se componen
  // a partir de ella en parameters/<perfil>/telemetry.yaml.
  endpointVar: 'OTEL_EXPORTER_OTLP_ENDPOINT'
};

/** Directorio del proyecto generado donde viven el panel y las alertas. */
export const OBSERVABILITY_DIR = 'observability';

/**
 * A dónde SALEN las alertas, que es lo que separa «tres alertas generadas» de «te avisan».
 *
 * <p>Hasta aquí las alertas se provisionaban sin contacto: se veían en la interfaz de Grafana y
 * no llegaban a ninguna parte. Una alerta que nadie recibe tiene el mismo valor operativo que una
 * que no dispara, y cuesta lo mismo de mantener.
 *
 * <p>La URL va por variable (`$__env{…}` es la interpolación de los archivos de provisioning de
 * Grafana), así que el destino real lo pone quien despliega sin tocar ningún archivo generado. Y
 * en `deploy/` esa variable apunta por defecto a un SUMIDERO —WireMock, la misma imagen que ya
 * usa el proveedor de prueba de las integraciones salientes: no entra ninguna imagen nueva—, que
 * registra lo que recibe. Con él, «la alerta salió» deja de ser una afirmación y pasa a poder
 * leerse: sin destino, lo único comprobable es que el archivo existe.
 */
export const ALERTING = {
  webhookVar: 'ALERT_WEBHOOK_URL',
  contactPoint: 'keel-webhook',
  sink: {
    serviceKey: 'alert-sink',
    image: HTTP_STUB.image,
    port: HTTP_STUB.port,
    publishedPort: 8091,
    portVar: 'ALERT_SINK_PORT',
    // La ruta a la que Grafana hace POST. Cualquiera vale: WireMock responde 404 a lo que no
    // tiene mapping y lo REGISTRA igualmente, que es lo único que hace falta para leerlo.
    path: '/alerts'
  }
};

/** La URL del sumidero vista desde DENTRO de la red de deploy/ (que es quien la llama: Grafana). */
export function alertSinkEndpoint() {
  const { sink } = ALERTING;
  return `http://${sink.serviceKey}:${sink.port}${sink.path}`;
}

/**
 * Dónde espera la imagen del backend de prueba encontrar lo que se provisiona.
 *
 * <p>Estas rutas son de DENTRO del contenedor y aparecen en dos sitios —el montaje del compose y
 * el archivo del proveedor, que apunta al directorio de los paneles—, así que viven aquí y no
 * escritas a mano en cada uno. Con dos copias, la que se quede atrás deja a Grafana arrancando
 * sin decir nada y con el panel ausente: el fallo se ve en la UI y no en ningún log.
 */
export const GRAFANA_PROVISIONING = {
  dashboardsDir: '/otel-lgtm/grafana/conf/provisioning/dashboards/custom',
  provider: '/otel-lgtm/grafana/conf/provisioning/dashboards/custom.yaml',
  alerting: '/otel-lgtm/grafana/conf/provisioning/alerting/keel-alerts.yaml'
};

/** Endpoint OTLP/HTTP del colector visto desde DENTRO de la red de deploy/. */
export function collectorEndpoint() {
  const { collector } = TELEMETRY_INFRA;
  return `http://${collector.serviceKey}:${collector.httpPort}`;
}

/** Endpoint OTLP/HTTP del colector visto desde el HOST (una app arrancada con bootRun). */
export function collectorHostEndpoint() {
  return `http://localhost:${TELEMETRY_INFRA.collector.httpPort}`;
}

export const STACK_DEFAULTS = {
  // Sin telemetría por defecto: añadirla es una elección explícita.
  telemetry: 'none',
  database: 'postgresql',
  // Default de la rama documental. No es una segunda pregunta: el diseño elige el
  // modelo (persistence.default.model) y el cuestionario solo ofrece las opciones
  // de ESE modelo, así que un servicio nunca tiene ambos defaults en juego.
  documentDatabase: 'mongodb',
  broker: 'kafka',
  auth: 'keycloak',
  cache: 'redis',
  storage: 'minio',
  paymentGateway: 'stripe'
};

/**
 * Motores que puede elegir un diseño según su `persistence.default.model`.
 * El modelo lo declara el DISEÑO y el stack solo elige dentro de él: ofrecer
 * PostgreSQL a un diseño `document` haría que el campo del DSL no significara nada.
 * Cualquier valor que no sea 'document' se trata como relacional (es el default
 * del schema y el modelo de los seis dialectos históricos).
 */
export function databasesForModel(persistenceModel) {
  const kind = persistenceModel === 'document' ? 'document' : 'relational';
  return Object.values(DATABASES).filter((entry) => entry.kind === kind);
}

/** Motor por defecto para un `persistence.default.model` dado. */
export function defaultDatabaseFor(persistenceModel) {
  return persistenceModel === 'document' ? STACK_DEFAULTS.documentDatabase : STACK_DEFAULTS.database;
}

// Índice de categoría → diccionario, para recorridos genéricos.
const CATALOG = {
  database: DATABASES,
  broker: BROKERS,
  auth: AUTH,
  cache: CACHES,
  storage: STORAGE,
  paymentGateway: PAYMENT_GATEWAYS,
  httpStub: { wiremock: HTTP_STUB },
  mail: { mailpit: MAIL_SINK }
};

/**
 * Tecnologías elegidas que levantan contenedor (con su metadata de validación),
 * derivadas del modelo. Fuente única para docker.js, devtools.js y readme.js:
 * evita que la lista de infraestructura se desincronice entre generadores.
 * Devuelve `[{ category, id, entry, serviceKey, cliVia }]`; omite las opciones
 * sin contenedor (s3, auth 'none').
 */
export function selectedInfra(model) {
  const { layersPresent, stack } = model;
  const chosen = {
    database: layersPresent.persistence ? stack.database : null,
    broker: layersPresent.messaging ? stack.broker : null,
    auth: stack.auth && stack.auth !== 'none' ? stack.auth : null,
    cache: stack.cache,
    storage: layersPresent.storage ? stack.storage : null,
    // Gateado por diseño, no por stack: si hay integraciones salientes hace
    // falta con quién hablar en la infraestructura de prueba.
    // Y por la capa payments: la pasarela de prueba es WireMock hablando su protocolo.
    httpStub: layersPresent.httpClients || layersPresent.payments ? HTTP_STUB.id : null,
    // Mismo criterio que el stub HTTP: gateado por diseño, no por stack. Si el
    // servicio manda correo, hace falta a quién mandárselo.
    mail: layersPresent.mail ? MAIL_SINK.id : null
  };

  const infra = [];
  for (const [category, id] of Object.entries(chosen)) {
    if (!id) continue;
    const entry = CATALOG[category][id];
    if (!entry?.serviceKey) continue; // opción sin contenedor
    infra.push({ category, id, entry, serviceKey: entry.serviceKey, cliVia: entry.cliVia ?? null });
  }
  return infra;
}

// ─── Solo para deploy/ (pruebas manuales) ────────────────────────────────────
//
// Las dos tablas de abajo las consume ÚNICAMENTE scaffold/deploy.js. No entran en
// infra/docker-compose.yaml, y es deliberado: ahí la espera a que un servicio esté
// listo ya la resuelve el bucle de reintentos de validate-infra.sh, y el agente de
// infraestructura sabe leer un FALLO transitorio. En deploy/ no hay agente: el
// contenedor de la app arranca solo y necesita `depends_on: service_healthy` para
// no morir contra una BD que todavía no acepta conexiones.

/**
 * Healthcheck por tecnología, para el `depends_on` del servicio `app` en deploy/.
 * El comando se ejecuta DENTRO del contenedor sondeado, así que solo usa
 * herramientas que trae su propia imagen (no las de devtools, que en deploy/ no
 * existe). Honrado igual por docker y por podman.
 *
 * sqlserver y mongodb no aparecen: sus composeService ya declaran el suyo (el de
 * Mongo, además, inicia el replica set, así que tiene que ser el mismo en infra/).
 */
export const HEALTHCHECKS = {
  postgresql: (db) => ({
    test: ['CMD-SHELL', `pg_isready -U ${db} -d ${db}`],
    interval: '5s',
    timeout: '5s',
    retries: 20
  }),
  mysql: () => ({
    test: ['CMD-SHELL', 'mysqladmin ping -h 127.0.0.1 --silent'],
    interval: '5s',
    timeout: '5s',
    retries: 30
  }),
  mariadb: () => ({
    test: ['CMD-SHELL', 'healthcheck.sh --connect --innodb_initialized'],
    interval: '5s',
    timeout: '5s',
    retries: 30
  }),
  oracle: () => ({
    // La imagen gvenzl trae su propio healthcheck.sh; Oracle tarda minutos en la
    // primera pasada, de ahí el start_period largo.
    test: ['CMD-SHELL', 'healthcheck.sh'],
    interval: '10s',
    timeout: '10s',
    retries: 30,
    start_period: '60s'
  }),
  kafka: () => ({
    test: ['CMD-SHELL', '/opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list'],
    interval: '10s',
    timeout: '10s',
    retries: 20
  }),
  rabbitmq: () => ({
    test: ['CMD-SHELL', 'rabbitmq-diagnostics -q ping'],
    interval: '10s',
    timeout: '10s',
    retries: 20
  }),
  snssqs: () => ({
    test: ['CMD-SHELL', 'curl -sf http://localhost:4566/_localstack/health'],
    interval: '5s',
    timeout: '5s',
    retries: 30
  }),
  keycloak: () => ({
    // La imagen de Keycloak 26 no trae curl ni wget (UBI micro): el sondeo va por
    // el /dev/tcp de bash contra el puerto de management, que KC_HEALTH_ENABLED
    // abre en el 9000. Es el patrón que documenta el propio proyecto.
    test: [
      'CMD-SHELL',
      "exec 3<>/dev/tcp/localhost/9000 && echo -e 'GET /health/ready HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && cat <&3 | grep -q '\"status\": \"UP\"'"
    ],
    interval: '5s',
    timeout: '5s',
    retries: 40
  }),
  redis: () => ({
    test: ['CMD-SHELL', 'redis-cli ping'],
    interval: '5s',
    timeout: '5s',
    retries: 20
  }),
  valkey: () => ({
    test: ['CMD-SHELL', 'valkey-cli ping'],
    interval: '5s',
    timeout: '5s',
    retries: 20
  }),
  minio: () => ({
    test: ['CMD-SHELL', 'curl -sf http://localhost:9000/minio/health/live'],
    interval: '5s',
    timeout: '5s',
    retries: 20
  }),
  // La imagen de Mailpit trae su propio comando de sondeo (no trae curl ni wget).
  mailpit: () => ({
    test: ['CMD-SHELL', '/mailpit readyz'],
    interval: '5s',
    timeout: '5s',
    retries: 20
  })
};

/**
 * El sondeo de «esta base ya acepta conexiones», resuelto de las DOS fuentes que hay.
 *
 * La regla ya existía, pero vivía suelta dentro de `deploy.js` en forma de comentario
 * («sqlserver y mongodb ya traen el suyo en composeService»), así que el segundo consumidor
 * —`scripts/claim-check.js`, que tiene que ESPERAR al motor antes de correr su JUnit— no
 * tenía de dónde leerla y acabó con `pg_isready` cableado: el runner solo servía para
 * PostgreSQL, y con cualquier otro motor moría en «no aceptó conexiones a tiempo» sin haber
 * ejecutado nada. Un rojo así no distingue «el motor no arrancó» de «este runner no sabe
 * preguntárselo».
 *
 * Devuelve las dos caras del mismo dato, y no son intercambiables:
 *
 *   · `healthcheck` — tal cual va al compose, con el escape `$$` que compose espera.
 *   · `argv` — para ejecutarlo A MANO con `<runtime> exec <contenedor> …`, y ahí `$$` tiene
 *     que volver a ser `$`: fuera de compose, el healthcheck de sqlserver buscaría una
 *     variable llamada `$MSSQL_SA_PASSWORD` que no existe, fallaría siempre y el sondeo
 *     agotaría el plazo contra un motor sano.
 *
 * Y devuelve también los TIEMPOS, para que quien espera no invente un plazo: Oracle declara
 * un minuto de gracia más 30 intentos de 10 s porque tarda minutos en su primera pasada, y
 * un deadline fijo de 90 s se rendiría siempre — culpando al motor de la impaciencia de
 * quien pregunta.
 */
// ─── Collation de las columnas únicas ───────────────────────────────────────
//
// La unicidad de una columna de texto **no significa lo mismo en todos los motores**, y el diseño
// no tiene forma de decir cuál quiere. Medido el 2026-09-09 con las dos bases en pie:
//
//   MySQL 8   `utf8mb4_0900_ai_ci` por defecto → un índice único RECHAZA 'acme-1' como duplicado
//             de 'ACME-1'. Pliega.
//   PostgreSQL `en_US.utf8` → las dos filas conviven. No pliega.
//
// O sea que el mismo diseño produce dos garantías distintas, y en silencio: nada falla, nada se
// registra, y la fila que el diseño consideraba nueva simplemente no entra. Lo destapó la corrida
// `catalog` sobre MySQL, donde el agente tuvo que escribir la collation a mano.
//
// Se resuelve forzando una collation sensible donde el motor pliega, y no avisando: la promesa del
// MVP es que el mismo diseño produzca un servidor equivalente en los tres, y hoy el diseño
// **tampoco puede pedir lo contrario**, así que forzar no le quita ninguna opción expresable.
//
// **Lo que NO se promete es el ORDEN.** La collation decide también cómo ordena `ORDER BY`, y ahí
// no hay paridad que prometer: medido, `utf8mb4_bin` ordena por codepoint (`ACME-1, Bravo, acme-1`)
// y `utf8mb4_0900_as_cs` lingüísticamente (`acme-1, ACME-1, alfa, Bravo`), mientras que del lado de
// PostgreSQL depende del locale de la base, que elige quien despliega. Se elige `_bin` porque lo
// que está en juego es la IGUALDAD —que es la garantía que el diseño declaró al pedir unicidad—,
// no la ordenación.
/**
 * La cláusula de collation con la que ESTE motor hace sensible a mayúsculas una columna, o `null`
 * si ya lo es por defecto (PostgreSQL, Oracle) o si no aplica (Mongo).
 */
/**
 * Qué significa «el mismo texto» en una columna única y en un filtro exacto, igual en todos los motores (G124): byte a
 * byte, sin plegar mayúsculas ni acentos y sin rellenar con espacios. Son DATOS: los ejecuta timer-sql-check contra cada
 * motor con su `caseSensitiveCollation` y su `binaryCollation`. `rows` se insertan en ese orden (el que lleva espacio
 * primero, para que un motor que lo iguale y desempate por inserción ordene al revés).
 */
export const TEXT_EQUALITY_CASES = Object.freeze({
  rows: ['lote-a ', 'LOTE-A', 'lote-á', 'lote-a'],
  cases: [
    { id: 'texto-mayusculas', what: "'LOTE-A' es otro texto que 'lote-a': los dos caben en la columna única" },
    { id: 'texto-acento', what: "'lote-á' es otro texto que 'lote-a'" },
    { id: 'texto-espacio', what: "'lote-a ' es otro texto que 'lote-a': la columna única no rellena con espacios (G124)" },
    { id: 'texto-duplicado', what: "el mismo texto exacto choca con la unicidad" },
    { id: 'texto-igualdad', what: "WHERE = 'lote-a' encuentra una fila y = 'lote-a ' otra (G124)" },
    { id: 'texto-orden', what: "por punto de código: 'LOTE-A', 'lote-a', 'lote-a ', 'lote-á'" }
  ],
  order: ['LOTE-A', 'lote-a', 'lote-a ', 'lote-á']
});

export function caseSensitiveCollationFor(database) {
  return DATABASES[database]?.caseSensitiveCollation ?? null;
}

/**
 * La collation con la que ESTE motor ordena un texto por punto de código (U7, D17), o `null` si ya lo hace (MongoDB)
 * o nadie la ha decidido (Oracle). La lleva toda columna de texto ordenable, comparada por un filtro exacto o sombra
 * plegada de un campo (`binaryTextColumns` de pagination.js, G119).
 */
export function binaryCollationFor(database) {
  return DATABASES[database]?.binaryCollation ?? null;
}

export function databaseHealthProbe(database, dbName) {
  const entry = DATABASES[database];
  // El del propio servicio manda: lo traen sqlserver y mongodb, y el de Mongo además INICIA
  // el replica set, sin el cual no hay `findAndModify` transaccional. Sustituirlo por el
  // genérico dejaría la base respondiendo y el reclamo documental sin poder ejecutarse.
  const healthcheck = entry?.composeService?.(dbName)?.healthcheck ?? HEALTHCHECKS[database]?.(dbName) ?? null;
  if (!healthcheck?.test) return null;

  const [form, ...rest] = healthcheck.test;
  const unescape = (part) => part.replaceAll('$$', '$');
  const argv = form === 'CMD-SHELL' ? ['sh', '-c', unescape(rest.join(' '))] : rest.map(unescape);

  const seconds = (value, fallback) => {
    const match = /^(\d+)s$/.exec(value ?? '');
    return match ? Number(match[1]) : fallback;
  };
  const intervalSeconds = seconds(healthcheck.interval, 5);

  return {
    healthcheck,
    argv,
    intervalSeconds,
    budgetSeconds: seconds(healthcheck.start_period, 0) + intervalSeconds * (healthcheck.retries ?? 20)
  };
}

/**
 * UIs de inspección que se añaden SOLO al compose de pruebas manuales, para que el
 * diseñador pueda mirar por dentro lo que la API no le enseña (qué mensajes
 * salieron, qué claves quedaron en caché). Mismo estilo que composeServices.
 *
 * No hay entrada para rabbitmq, minio ni keycloak: sus consolas ya vienen en la
 * propia imagen (15672, 9001, 8180) y añadir un contenedor sería duplicarlas. Se
 * documentan en el README, que es donde el diseñador las busca.
 *
 * mongodb es la primera BD con entrada aquí, y es coherente con la regla: los
 * motores relacionales se inspeccionan con la CLI que devtools ya trae, pero un
 * documento anidado en una terminal es justo lo que esta tabla existe para evitar.
 */
export const UI_SERVICES = {
  kafka: () => ({
    'kafka-ui': {
      image: 'provectuslabs/kafka-ui:v0.7.2',
      environment: {
        KAFKA_CLUSTERS_0_NAME: 'local',
        // El listener interno: kafka-ui vive dentro de la red, como devtools.
        KAFKA_CLUSTERS_0_BOOTSTRAPSERVERS: 'kafka:29092',
        DYNAMIC_CONFIG_ENABLED: 'true'
      },
      ports: ['${KAFKA_UI_PORT:-8081}:8080'],
      depends_on: ['kafka']
    }
  }),
  redis: () => ({ redisinsight: redisInsightService('redis') }),
  valkey: () => ({ redisinsight: redisInsightService('valkey') }),
  mongodb: (db) => ({
    'mongo-express': {
      image: 'mongo-express:1.0.2',
      environment: {
        ME_CONFIG_MONGODB_URL: `mongodb://${db}:changeme@db:27017/?authSource=admin&replicaSet=rs0`,
        ME_CONFIG_BASICAUTH: 'false'
      },
      ports: ['${MONGO_EXPRESS_PORT:-8082}:8081'],
      depends_on: ['db']
    }
  })
};

function redisInsightService(serviceKey) {
  return {
    image: 'redis/redisinsight:2.62',
    ports: ['${REDISINSIGHT_PORT:-5540}:5540'],
    depends_on: [serviceKey]
  };
}

/**
 * La URL del proveedor de prueba en el perfil `local` (el WireMock de infra/), y la de `test`, donde nadie
 * llama al proveedor: una dirección que no responde, para que una llamada inesperada falle en vez de salir a
 * la red. keel-nest tenía el puerto escrito a mano (incremento 1d de PLAN-KEEL-DOTNET.md).
 */
export const LOCAL_STUB_BASE_URL = `http://localhost:${HTTP_STUB.publishedPort}`;
export const UNREACHABLE_BASE_URL = 'http://localhost:9';

/**
 * Los motores cuyo aislamiento por defecto rompe un reclamo, y por tanto los únicos donde el reclamo lo fija a
 * mano. MySQL y MariaDB arrancan en REPEATABLE READ, y ahí una lectura con bloqueo toma también los HUECOS entre
 * claves: no frena a otro barrido —para eso está SKIP LOCKED— sino a los INSERT de filas NUEVAS, que esperan
 * hasta el lock wait timeout. PostgreSQL, Oracle y SQL Server ya arrancan en READ COMMITTED.
 */
const GAP_LOCKING_DEFAULTS = ['mysql', 'mariadb'];

/** ¿Necesita este motor que el reclamo fije READ COMMITTED a mano? */
export function needsReadCommitted(database) {
  return GAP_LOCKING_DEFAULTS.includes(database);
}

/** La URI de MongoDB del perfil local: la misma en todos los generadores para el mismo servicio. */
export function localMongoUrl(dbName) {
  const db = DATABASES.mongodb;
  return `mongodb://${db.user(dbName)}:${db.password}@localhost:${db.port}/${dbName}?authSource=admin&directConnection=true&uuidRepresentation=standard`;
}
