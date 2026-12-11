# Sonda file-vault, primera tanda (2026-12-11)

Primera corrida del ciclo que construye encima del ALMACENAMIENTO y la CACHÉ de lectura. Sonda nueva (keel-probes
`760d0c7`): un documento con su archivo en un bucket privado y su portada en uno público, y la ficha cacheada e
invalidada por eventos. Generadores en `beb9040b`, `claude-sonnet-5-5`, small. Lote `file-vault-20261211-1717`.

| Corrida | Matriz | Huella | audit sin declarar | Tokens (salida / entrada+caché) | Min | Desenlace |
|---|---|---|---|---|---|---|
| spring-postgresql-rabbitmq-redis | OK (13) | 5 de 242 | 0 | 37 k / 2096 k | 5,3 | verde; designGap `S3FileStorage.download` (es G140) |
| nest-mysql-kafka-valkey | — | 7 de 230 | 1 (falso, ver D) | 28 k / 1435 k | 2,4 | parada en la fase 1: G141 (architecture KO) y G139 |
| dotnet-postgresql-snssqs-valkey | OK (13) | 8 de 251 | 0 | 30 k / 1539 k | 6,0 | verde; G138 rodeado en silencio dentro del TODO |
| go-mysql-rabbitmq-redis | — | 7 de 222 | 0 | 28 k / 1577 k | 4,4 | parada en la fase 1: G137 (una prueba emitida falla) |

Las pruebas de las dos corridas en verde miden lo que dicen: FL-CCH-001 cambia el título en la base por detrás y la
segunda lectura sirve lo cacheado (y `clearCache` lo nuevo); FL-DOC-001-B lee la portada sin credencial; FL-DOC-003 cae
por la firma del binario.

## Huecos del generador

- **G137 (keel-go)**: la prueba emitida del borde (`edge_test.go`) espera la frase `"undefined"` cuando el primer error
  declarado tiene un status sin clase base (aquí el 415): `sampleDomainError` (`keel-go/src/scaffold/api-tests.js`) indexa
  `DOMAIN_ERROR_RESPONSES` por `DomainException`, que no está. El borde emitido está bien (la frase HTTP del status). Paró
  la corrida de go.
- **G138 (los cuatro)**: `BucketPolicy` compara el tipo declarado sin quitar sus parámetros (`Application/PDF; name=x`),
  y `ContentSignature` devuelve verdadero con un tipo que no reconoce, así que arreglar solo la primera mitad puentearía la
  firma. Los agentes lo rodearon con un `baseType()` en el handler; el de dotnet, sin declararlo. Arreglo: el tipo base
  (RFC 9110 § 8.3.1) neutral en keel-core, aplicado una vez dentro de `allowsContent`.
- **G139 (los cuatro arneses)**: el helper de subida solo admite una parte binaria (y en keel-nest `Blob` pasa el tipo a
  minúsculas): con dos `file` en el input, los agentes escribieron el multipart a mano y perdieron la evidencia.
- **G140 (los cuatro)**: el puerto `FileStorage` emite `download` y `signedUrl` en cuanto hay un bucket privado
  (`hasPrivateBucket`), aunque ninguna operación lo lea: el agente implementa código muerto y la skill de S3 le manda
  reportarlo como hueco del diseño. Arreglo: derivarlos de que alguna operación devuelva un `file` de un bucket privado.
- **G141 (keel-nest, comprobar keel-spring)**: con `reliability: best-effort`, el puerto `domain/events/<Evento>Publisher`
  importa de `infrastructure/messaging/events`, contra la regla de dependency-cruiser que el mismo build emite; `ts-check`
  no pasa `check:architecture` por silueta, por eso nadie lo vio. Paró la corrida de nest.
- **G142 (los cuatro arneses)**: no hay helper para cambiar un campo de una fila por detrás del servicio (lo que pide un
  escenario de caché): cada agente adivinó la tabla y el literal del id (nest se equivocó: `document` y el id en texto).
  Arreglo: una sentencia neutral (al estilo de `ageDeletionStatement`) y `setField(Entidad, id, campo, valor)`.
- **G143 (menor, los cuatro)**: la nota del handler da el `code` del 413 pero no su constructor (al 415 sí le da
  `contentError`); el agente de spring escribió el literal a mano.

## La herramienta de medida

- **D**: `corrida-metrics.js audit` da por reformado un adaptador cuyo constructor de build tiene la firma en varias líneas
  (la llave cae en `) {` y `isConstructor` no lo reconoce): el `s3-file-storage.ts` de nest es un falso reformado.
