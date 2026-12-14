# Dónde se añade cada cosa — Persistencia

Receta completa de las filas de `CLAUDE.md` § Dónde se añade cada cosa cuya columna «detalle» es `persistencia`. El índice de una línea por caso sigue en `CLAUDE.md`; el razonamiento, en `.claude/rules/spring-persistencia.md`.

<a id="persistencia-1"></a>
### Cambio en el reclamo de un barrido

`keel-core/src/lib/gen/model.js` (`classifyClaims`/`rescueClaim`) + `src/scaffold/claim.js` + `test/claim.test.js` + `test/rescue-shape-coverage.test.js`; después `npm run claim-check`. Todo reclamo que cambia el ESTADO (cola y guarda) sube la versión del bloqueo optimista en la misma escritura; el arriendo del rescate, el de pagos y la reconciliación, no: lo decide `claimVersionColumn` (`keel-core/src/lib/gen/scheduling.js`) para los cuatro (en documental de keel-spring la sube Spring Data). Sin ello una copia leída antes pisa el estado reclamado con el correo ya enviado. Lo mide GV-1, en `claim-check` de keel-spring y en `db-check`/`doc-check` de los otros tres, con `--sabotage=claim-no-version`. En keel-spring la operación con guarda no puede correr en una transacción que ya haya leído la fila (`dispatchWithoutTransaction`). Corrida notifications-spring, 2026-12-02 (G19). El comentario de `sweep.<operación>.batch-size` lo escribe `sweepBatchComment` (`scheduling.js`) para los cuatro: dice qué reclamos de build acota (la cola, el rescate o los dos), porque la clave lleva el nombre de la operación y un agente lo leyó como el lote del barrido entero (G64, corrida de control notifications-dotnet, 2026-12-08)

<a id="persistencia-2"></a>
### Cambio en el relay del outbox, en un almacén de idempotencia o en el reclamo de reconciliación

La tabla o un parámetro del outbox o de `processed_event`: `keel-core/src/lib/gen/messaging-stores.js` (fuente de los dos generadores) + `keel-spring/test/messaging-stores-parity.test.js`. El resto: `keel-spring/src/scaffold/{outbox,idempotency,http-idempotency,reconciliation-claim}.js` + `src/lib/store-probes.js` + `test/store-probes.test.js` + `test/reconciliation-shape-coverage.test.js`; después `npm run store-check`

<a id="persistencia-3"></a>
### Cambio en el SAVE de una raíz cuando abre SU transacción (una operación despachada sin transacción: la versión leída y la traducción al error del diseño)

`keel-spring/src/scaffold/persistence-errors.js` (`PersistenceErrors`: la tabla constraint → error, que lee también el `ApiExceptionHandler`, `asContractError`, `opensItsTransaction` y `expectVersion`, solo relacional) + `translatingSave` de `src/scaffold/repositories.js` (el `save` público decide y traduce; el guardado de siempre va en `store(entity, ownTransaction)`, que con la transacción propia compara la versión y hace el flush dentro) y su uso en `document-repositories.js` + `test/save-contract.test.js`; después `claim-check` sobre `payment-checkout` (PostgreSQL y MySQL) y `payment-checkout-mongo`, con SC-1 a SC-6 de `src/lib/save-contract-probes.js` y `--sabotage=stale-version|raw-own-tx|translate-foreign-tx|raw-dispatch` (en documental solo `raw-own-tx`). Hibernate PROHÍBE asignar el `@Version` de una entidad gestionada: sin la comparación, el guardado rancio pisaba al ganador (corrida payment-spring, 2026-11-28). El DESPACHO de otra operación sin transacción abierta la abre el mediator, el save de dentro no traduce (ajena) y el fallo salta en ese commit: lo traduce el `CommandDispatcherAdapter` con `PersistenceErrors.dispatched` (SC-6; en keel-nest, su adaptador con `asContractError`, ejecutado en `keel-nest/test/save-contract.test.js`; keel-dotnet y keel-go traducen en toda transacción que abren). Corrida payment-spring, 2026-11-30: el agente lo reescribió a mano

<a id="persistencia-4"></a>
### Cambio en la PURGA de las tablas del generador o en el TOPE de transacción

`keel-spring/src/scaffold/purge.js` (fuente única: `BatchedPurge`, las dos consultas de cada repositorio y la llamada; solo relacional) + `config.js` (`spring.transaction.default-timeout`, `DB_TRANSACTION_TIMEOUT`) + el handler 503 de `controllers.js` (`TRANSACTION_TIMEOUT`, en `keel-core/src/lib/framework-errors.js`) + `test/transaction-limits.test.js`; después `npm run store-check`. Van juntos: con el tope puesto, una purga de un solo `DELETE` no termina nunca. Y `@DataJpaTest` NO aplica `spring.transaction.*` (falta `TransactionManagerCustomizationAutoConfiguration`): la sonda la importa a mano

<a id="persistencia-5"></a>
### Cambio en la CONEXIÓN PEREZOSA del pool (`spring.datasource.connection-fetch`)

`keel-spring/src/scaffold/config.js` (`dbYaml`, solo relacional, `DB_CONNECTION_FETCH`) + `test/transaction-limits.test.js` + la sonda del mediator en `src/lib/store-probes.js`; toda sonda relacional pasa la clave emitida con `conexionPerezosa()` (`src/lib/claim-probes.js`). Después `store-check` y su `--sabotage=eager-fetch`

<a id="persistencia-6"></a>
### Cambio en cómo nace el id de una raíz

`keel-spring/src/scaffold/ids.js` (`Uuids.v7()`, en `domain/identity`) + `UUID_V7_CALL` de `keel-spring/src/lib/java-projection.js` (`fieldInitializer`) + los ejemplos de `conventions/mapping.md` y `domain-modeling.md` + `test/ids.test.js`. UUID versión 7 y no 4: el orden temporal en el índice de la PK se midió en PostgreSQL, MySQL y MariaDB; SQL Server y Oracle, sin medir

<a id="persistencia-7"></a>
### Cambio en la lectura POR LOTE por id de una raíz (el `embed` de una página, o una query que recibe la lista de ids de la raíz que devuelve)

`keel-core/src/lib/gen/ref-targets.js` (`refTargets`, `refTargetsOf`, `idBatchReason`, `listedIdsNote`: fuente única de los dos) + `findAllById` en el puerto y los adaptadores (`keel-spring/src/scaffold/{repositories,document-repositories}.js`, `keel-nest/src/scaffold/{repositories,document-repositories}.js`) + el resolver (`keel-spring/src/scaffold/ref-resolvers.js`, `keel-nest/src/scaffold/ref-resolvers.js`) + `keel-nest/test/corrida-nest-v2.test.js`, que EJECUTA el resolver de keel-nest; después `npm run db-check --workspace packages/keel-nest` (el `In(...)` sobre el uuid binario de MySQL)

<a id="persistencia-8"></a>
### Cambio en la consulta por la clave única GLOBAL de una HIJA (`existsBy<Campo>` en el puerto de la raíz: la `naturalKey` de un campo o un `unique` de una entidad interna, que se comprueba antes de un efecto irreversible)

Qué claves y su ruta en el documento, neutral en `keel-core/src/lib/gen/internal-unique.js` (`internalUniqueKeys`; la acotada a la colección no cuenta) + `keel-core/test/internal-unique.test.js`; en cada generador, `internalUniqueFinders` de `src/scaffold/repositories.js` y su rama en `document-repositories.js`. Sujetos: `keel-core/test/helpers/internal-unique-designs.js` (en `UNCOVERED_BRANCHES` de keel-dotnet y keel-go, `DERIVED_SILHOUETTES` de keel-nest y `compile-check` de keel-spring); la paridad del nombre en los cuatro, en `keel-go/test/internal-unique.test.js`. Nació de la corrida payment-dotnet (2026-11-27, `ExistsByRefundRequestId` escrito a mano)

<a id="persistencia-9"></a>
### Cambio en la SOMBRA plegada de un FILTRO (`compare` en el input de una query sobre un campo que no lo declara)

`keel-core/src/lib/gen/model.js` (`deriveFilterFolds`: el campo gana `filterFold`) + `relational.js` (`foldedShadow` la marca `filterOnly`; `keyShadow` es la que llevan la unicidad y los finders por clave) + `gen/text-filters.js` (la nota del handler, la misma en los dos generadores) + los consumidores de unicidad de los dos (`persistence-entities.js`, `document.js`, `repositories.js`) + `keel-nest/test/filter-fold.test.js`, que compara los dos; después `npm run db-check --workspace packages/keel-nest` (`filterFoldBlock`). La sombra de filtro se emite y se estampa; nunca lleva la unicidad ni el orden del campo

<a id="persistencia-10"></a>
### Cambio en la unicidad CONDICIONADA al estado (`indexes` con `when`)

Qué índice, sobre qué columnas y con qué PREDICADO es neutral (`keel-core/src/lib/gen/relational.js`, `partialIndexSpecs`, y `relievingOperations` para la operación que releva), y lo crean los dos generadores (keel-nest en `src/scaffold/persistence-entities.js`, medido con `db-check`). En keel-spring, **dos emisores, uno por modelo**: `src/scaffold/document-indexes.js` y `src/scaffold/migrations.js` + `src/lib/index-probes.js` + `src/lib/document-index-probes.js` + `src/scaffold/conditional-uniqueness.js` + `test/index-probes.test.js` y `test/conditional-uniqueness.test.js`; después `npm run index-check`

<a id="persistencia-11"></a>
### Cambio en el RELEVO de un índice único condicionado sobre una HIJA (el agregado se guarda de una vez: las hijas que SALEN de la condición la dejan en la base antes de que entre ninguna)

Lo neutral en `keel-core/src/lib/gen/relational.js` (`childReliefs`, qué hijas y con qué valor guardado; `childReliefNote`, el comentario de los cuatro). En cada generador, el `save` relacional de la raíz: `childReliefLines` de keel-nest y keel-dotnet (`src/scaffold/repositories.js`), `reliefLines` de keel-go (antes del upsert de las hijas) y de keel-spring (un UPDATE JPQL ANTES de `applyToJpa`). Sujeto: `keel-core/test/helpers/child-conditional-designs.js`; la paridad, `keel-go/test/child-relief-parity.test.js`; las redes, `db-check` de keel-nest, keel-dotnet y keel-go y `relief-check` de keel-spring, con `--sabotage=child-relief`. Medido sin el arreglo: keel-go y keel-spring caían (corrida payment-dotnet, 2026-11-30, G12); en keel-dotnet EF escribe los UPDATE antes que los INSERT, así que solo cae el paso entre dos hijas

<a id="persistencia-12"></a>
### Nuevo motor de base de datos

Entrada en `DATABASES` (`keel-core/src/lib/gen/infra-catalog.js`) + su fila en `JAVA_DATABASES` (`keel-spring/src/lib/java-stack.js`: driver, módulo Flyway y URL) con su `kind`, más `staleTimestamp`, `uuidLiteral` y su forma de invocación por CLI + `test/engine-claim-coverage.test.js`; verificar con `node scripts/claim-check.js job-dispatch --database=<motor>`

<a id="persistencia-13"></a>
### Cambio en la unicidad de UN campo `unique` que además lleva un índice único (para darle su `error`)

Es UNA constraint: la funde `foldUniqueFieldIndexes` de `keel-core/src/lib/gen/model.js` en el campo (`uniqueError`), y `uniqueConstraints` de `relational.js` lee de ahí el error; el índice ya no llega a ningún generador + `keel-core/test/constraint-errors.test.js`. Sujeto: el campo `alias` de `keel-core/test/helpers/enum-key-designs.js`. Repetida, keel-go no compilaba y el `PersistenceErrors` de keel-spring no se cargaba (G23, 2026-12-02)

<a id="persistencia-14"></a>
### Cambio en la unicidad ACOTADA A LA COLECCIÓN de una raíz (índice `unique` de una hija que incluye la relación al padre)

`keel-core/src/lib/crossrefs.js` (`CHK-PERSIST-CHILD-UNIQUE-CODE`) + `keel-core/src/lib/gen/constraint-errors.js` (`raceOnlyConstraint` devuelve el MOTIVO; el error y el mensaje de cada constraint los comparten keel-spring y keel-nest) + `keel-core/src/lib/gen/declared-errors.js` (el acotado incluye la raíz) + `test/catalog-run.test.js`

<a id="persistencia-15"></a>
### Cambio en las FK entre AGREGADOS o en el nombre de una FK

`keel-core/src/lib/gen/relational.js` (`foreignKeyName`, `crossAggregateForeignKeys`: fuente única, la misma para keel-nest y su `schema-parity`; en keel-nest las añade al baseline `src/scaffold/schema-baseline.js` y las mide `db-check` con el export y el verify emitidos) + `keel-spring/src/scaffold/persistence-entities.js` (las tres asociaciones) + `migrations.js` (el apéndice de `export-schema.sh`) + `persistence-errors.js` (`CONSTRAINT_TO_ERROR`, que lee también el `ApiExceptionHandler`) + `conventions/mapping.md`; después `compile-check`

<a id="persistencia-16"></a>
### Cambio en la PÁGINA DE LAS HIJAS de una raíz (una query paginada cuya salida es una hija hoja del agregado, sin `filter` ni `search`)

Lo neutral en `keel-core/src/lib/gen/child-pages.js` (`childPageOf`, `childPages`, `childPageDocument` con la ruta del array y las de orden de `sortablePaths`, `childPageNote`) + `keel-core/test/child-pages.test.js`. El puerto de la raíz gana `list<Relación>(<raíz>Id, pageable)`: en keel-spring, Criteria API desde la raíz (la relación es unidireccional) o una agregación de `MongoTemplate`; en keel-nest, `findAndCount` sobre la tabla de la hija por su FK o una agregación; en keel-dotnet, LINQ sobre la fila de la hija o una agregación de `BsonDocument`; en keel-go, `page<Hija>` junto a las funciones de su tabla o una agregación. Siempre el orden del Pageable más el desempate por id. Sujetos `mailer-child-page[-mongo]` (`keel-core/test/helpers/child-page-designs.js`); paridad en `keel-go/test/child-page-parity.test.js`; redes: el compilador real de los cuatro y la sonda CL-1 a CL-4 de keel-core (`CHILD_PAGE_CASES`) contra PostgreSQL, MySQL y MongoDB: `finder-check mailer-child-page[-mongo]` en keel-spring (`ChildPageCheckTest` de `src/lib/finder-probes.js`) y `db-check`/`doc-check` en los otros tres (`scripts/lib/child-page-probes.js`), con `--sabotage=child-page-root` (caen todos) y `child-page-order` (cae CL-2). La hija viene con sus listas, como cuando se carga con la raíz (G62, corrida de control notifications-nest, 2026-12-08: llegaban vacías en keel-nest, keel-dotnet y keel-go): `relations` de `relationsTree` en keel-nest, los `Include` de `includePaths` en keel-dotnet y las cargas de `query<Hija>ByParent` en `page<Hija>` de keel-go; la hija del sujeto lleva la lista `examples` y CL-5 (`childPageLists` de keel-core) lo mide, con `--sabotage=child-page-lists`. De paso, G63 en keel-nest: con una lista en una hija de vuelta sintética (anulable), TypeORM insertaba la hija antes que su raíz, porque ordena primero por las relaciones NO anulables; la relación del elemento con un dueño que no es raíz va anulable (`persistence-entities.js`). Los filtros sobre una hija (la agenda de room-bookings) quedan fuera. G60 de las corridas notifications-spring (2026-12-05 y 2026-12-07)

<a id="persistencia-17"></a>
### Cambio en lo que significa ÚNICO en una columna de texto (collation)

`keel-core/src/lib/gen/infra-catalog.js` (`caseSensitiveCollation`) + `src/lib/type-mapper.js` + `keel-core/src/lib/gen/model.js` + `test/corrida-fixes.test.js` + la fila `unique-collation` de `engine-support.js`; después `npm run mapping-check`. Byte a byte y SIN rellenar con espacios: en MySQL es `utf8mb4_0900_bin` (NO PAD), no `utf8mb4_bin` (PAD SPACE: `lote-a ` chocaba con `lote-a`, G124, sonda lot-registry); los casos son `TEXT_EQUALITY_CASES` del catálogo, que ejecuta `npm run timer-sql-check` (`--sabotage=collation-pad`), y `orderCollationWork` (`gen/pagination.js`) avisa también de una base desplegada con OTRA collation en una columna única u ordenable (`uniqueCollation` del campo)

<a id="persistencia-18"></a>
### Cambio en el mapeo de un value object APLANADO en una entidad

`keel-core/src/lib/gen/relational.js` (`persistedMembers`: los `subs[]` con su columna cruda) + `keel-spring/src/scaffold/persistence-members.js` (les añade el `@Column` ya resuelto) + `src/scaffold/persistence-entities.js` + `test/scaffold.test.js`

<a id="persistencia-19"></a>
### Cambio en el ORDEN de las hijas de un agregado (`orderingFieldOf`, con el id de desempate)

`keel-core/src/lib/gen/relational.js` + un sitio por generador y modelo: `@OrderBy` y `document-repositories.js` en keel-spring, `domainValue` en `repositories.js` y `document-repositories.js` en keel-nest y keel-dotnet, `childOrder` (`repositories.js`) y `childSort` (`document-repositories.js`) en keel-go; en keel-go lo miden `db-check` y `doc-check` con `--sabotage=child-order` sobre `catalog-extended` e `inspection-reports`

<a id="persistencia-20"></a>
### Cambio en el tipo de un finder por clave natural (un ENUM, por ejemplo)

`naturalKeyParams` de `keel-spring/src/scaffold/repositories.js` trae el import del tipo para todos los finders. Sujetos: `keel-core/test/helpers/enum-key-designs.js` (una raíz de configuración con clave constante), que recorren `compile-check` de keel-spring, `DERIVED_SILHOUETTES` de keel-nest y `UNCOVERED_BRANCHES` de keel-dotnet y keel-go + `keel-spring/test/enum-natural-key.test.js`. Corrida notifications-spring, 2026-12-02 (G18)
