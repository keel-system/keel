# Sonda file-vault, corrida de control (2026-12-11)

Control de la tanda 1 (`2026-12-11-file-vault.md`) con G137 a G143 y D arreglados: la MISMA matriz sobre la misma sonda.
Generadores en `8fc508e5`, `claude-sonnet-5-5`, small. Lote `file-vault-20261211-2208`.

| Corrida | Matriz | Huella | audit sin declarar | Tokens (salida / entrada+caché) | Min | Desenlace |
|---|---|---|---|---|---|---|
| spring-postgresql-rabbitmq-redis | OK (13) | 5 de 243 | 0 | 31 k / 1792 k | 4,8 | verde; nota de la skill de RabbitMQ (paquete de Boot 4) |
| nest-mysql-kafka-valkey | OK (13) | 9 de 230 | 0 | 32 k / 1944 k | 5,1 | verde; G144 declarado en `generator-gaps.yaml` |
| dotnet-postgresql-snssqs-valkey | OK (13) | 8 de 252 | 0 | 27 k / 1640 k | 6,1 | verde, sin huecos en la corrida |
| go-mysql-rabbitmq-redis | OK (13) | 10 de 222 | 1 (`go.mod`, G147) | 34 k / 1998 k | 7,0 | verde; G144 declarado; G146 rodeado en silencio |

Los cuatro clasificadores (contexto limpio) confirman G137 a G143 y D: los handlers pasan el tipo crudo a `allowsContent`
(G138, ya sin rodeo), las pruebas suben las dos partes con el helper (G139), el puerto no tiene `download`/`signedUrl`
(G140), el puerto del publisher no está en el dominio (G141), los cuatro usan `setField` en FL-CCH-001 (G142), copian el
constructor del 413 de la nota (G143), y `s3-file-storage.ts` sale «con hueco» y no reformado (D). Huella juzgada: 0
sellados o reformados sin declarar salvo `go.mod`.

## Huecos del generador

- **G144 (los cuatro arneses, MySQL)**: la CLI del arnés (`DATABASES.mysql.cliQueryArgv`, que se ejecuta con `exec` en el
  contenedor de la base) no fija el juego de caracteres, y ese cliente, sin locale, usa latin1: el `setField` de FL-CCH-001
  guardó «detrÃ¡s» y el servicio lo leyó así. El viaje de ida y vuelta por el mismo cliente sale bien, por eso SF-1 no lo
  veía. Lo destapó el propio G142, y lo declararon nest y go. Arreglo: `--default-character-set=utf8mb4` en `cliQueryArgv`
  de MySQL y MariaDB, en `cliScriptCmd` de MySQL (la carga de `fixtures.sql`) y en el `db_in` de keel-dotnet. Medido con
  SF-6 de `timer-sql-check`: la CLI del arnés por `exec` en el contenedor y lo guardado comparado en bytes (`HEX`);
  `--sabotage=cli-charset` cae en exactamente SF-6 (doble codificación: `C383E28098…` en vez de `C391…`).
- **G145 (documentación de los cuatro)**: las skills de S3 de los cuatro y dos convenciones de keel-spring seguían
  diciendo «`download` y `signedUrl` con algún bucket `private`», la regla de antes de G140, y la de spring mandaba leer un
  método que falta como hueco del diseño. Ahora: con un bucket privado que una operación LEA.
- **G146 (keel-go, skill)**: el ejemplo de `PublicURL` de `keel-go-s3` escapaba la clave con `url.PathEscape`, que
  convierte la `/` de `<id>/<uuid>` en `%2F`: tal cual, FL-DOC-001 habría fallado. El agente lo rodeó sin decirlo con
  `EscapedPath`. Ahora el ejemplo usa `(&url.URL{Path: key}).EscapedPath()`.
- **G147 (keel-go, skill)**: `EnsureBuckets` no tenía ejemplo; para saber si el bucket falta, el agente importó
  `github.com/aws/smithy-go`, `go mod tidy` lo subió a requisito directo y `go.mod` (de build) salió sellado y sin
  declarar. El orquestador ejecutó él mismo `tidy`, saltándose el `remaining` del agente de calidad, y lo culpó al
  generador en el informe sin escribirlo en `generator-gaps.yaml`. Ahora la skill trae el ejemplo con `*types.NotFound` y
  `awshttp.ResponseError` (módulos que ya declara build) y prohíbe importar un transitivo.
- **Menores, de documentación**: la skill de RabbitMQ de keel-spring no decía el paquete de Boot 4 del configurer del
  listener (`org.springframework.boot.amqp.autoconfigure`); el `<summary>` de `ContentSignature.Matches` de keel-dotnet
  había quedado encima de `BaseType` (dos seguidos).

## Lo descartado

- `FileStorage.delete` sin llamador (spring y nest): es el método con que un handler compensaría una subida a medias, y el
  DSL no declara cuándo se borra un archivo; no hay de dónde derivarlo.
- Derivar el 422 de `publish` del par transición + error de la operación: es el reparto documentado (el agente comprueba
  el error declarado y llama a `transitionTo`), no un defecto.
- El id decidido antes del alta (`<documentId>/<uuid>`): los cuatro lo hicieron bien desde la regla en prosa; consulta de
  negocio.
- El cambio de modo de cuatro scripts que vio el clasificador de dotnet: en el árbol de git siguen en 100755 (era la
  copia de trabajo en Windows).

## designGaps

Ninguno.
