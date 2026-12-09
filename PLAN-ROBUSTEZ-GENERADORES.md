# Plan: robustecer los generadores (menos huecos del generador por corrida)

Abierto el 2026-12-04. Un incremento por sesión, secuencial desde main (sin subagentes en paralelo); cada uno se cierra con
«Para retomar» en § Estado y su commit.

## Contexto

Cada corrida de control sigue destapando entre 3 y 5 huecos del generador (G11–G35 en las últimas cinco, del 2026-11-30 al 2026-12-04), aunque las matrices salen en verde. Clasificados por causa raíz:

| Clase | Huecos | Qué falla | Por qué no lo vio ninguna red |
|---|---|---|---|
| **A. Combinación forma × mecanismo** | G18, G23, G24, G28, G29, G32, G33 (7) | un emisor escribe un valor o un tipo que no esperaba: enum en una clave natural, enum en la condición del relevo, operación programada con `output`, dos VO obligatorios, `unique`+índice | las fixtures cubren siluetas, no combinaciones («ninguna de las doce `schedule` declaraba salida»); los compiladores reales son opt-in |
| **B. El mismo defecto en otro generador** | G32 (=G29), G34 (=G30), G31, G35 | el sujeto existía en `keel-core/test/helpers`, pero solo lo registraba un generador | el registro de sujetos es a mano, en cada `test/helpers/workspace.js` |
| **C. Al agente le falta una pieza** | G15–G17, G30, G31, G34 | el agente la inventa y **edita un archivo de build** o la esconde en un TODO, y la cuenta como «decisión» (G19, G34) | solo se ve con un diff a mano contra `planService` (`D:\keel-eval\regen-*.mjs`), fuera del repo |
| **D. Semántica de un mecanismo** | G12, G19, G20, G21, G35 | el mecanismo está mal en los cuatro | no había caso neutral ni sabotaje para esa rama |
| **E. Redes podridas** | sondas viejas tras 2.31/2.33, harness-check ×3 | defectos tapados durante semanas | una red en vivo que nadie relanza no avisa |

A y B suman más de la mitad, y son las más baratas de cerrar porque son **mecánicas**. C es la que más cuesta hoy, porque depende de leer la corrida a mano.

## Estrategia recomendada (cinco líneas, por orden de rendimiento)

### 1. Matriz de formas generada, no fixtures a mano (clase A)

- `keel-core/test/helpers/shape-matrix.js`: genera diseños sintéticos con todas las combinaciones **tipo de campo × punto de interpolación**. Tipos: string, enum, uuid, decimal con escala, fecha, boolean, VO, VO opcional, lista y relación. Puntos: clave natural, `unique`+índice, condición `when` en raíz y en hija, filtro y finder, plazo, invariante y `computed`, `schedule` con y sin `output`, payload de evento, `historyFilter`… Cada punto declara sus tipos admitidos; la combinación inadmisible se excluye con su motivo.
- Una prueba de keel-core exige que cada diseño generado pase `validateService` sin errores (si no, la matriz miente).
- Un enumerador ata la matriz al catálogo: cada mecanismo de `gen/mechanisms.js` declara qué campos interpola. Un mecanismo nuevo sin esa declaración pone la prueba en rojo, como ya hace `capability-coverage`.
- La recorren las cuatro redes de sintaxis sin SDK (`*-syntax.test.js`) y las de tipos con SDK (línea 3).

### 2. Un solo registro de sujetos (clase B)

- `keel-core/test/helpers/subjects.js` indexa todos los `*-designs.js` y la matriz de formas.
- En cada generador, una prueba `subjects-registered.test.js` falla si un sujeto del índice no está en su `workspace.js` (`DERIVED_SILHOUETTES`, `UNCOVERED_BRANCHES`, la lista de `compile-check`) ni en una lista de exclusiones con su motivo.
- Con eso, «añadir el sujeto a los cuatro» deja de ser una lección de la memoria y pasa a ser una prueba.

### 3. Comprobar los TIPOS de todo el corpus, de una vez y con registro (clases A y E)

- `npm run typecheck-all` (en la raíz) encadena, **en secuencia**, `compile-check`, `ts-check`, `cs-check` y `go-check` en modo «solo compilar». Recorren las fixtures, los sujetos y la matriz; las cachés van en `D:`. No se lanzan en paralelo: en paralelo dan ECONNRESET.
- `docs/redes/estado.json` es una tabla con cada red, el último commit en verde y la fecha. La escriben los propios scripts de check al terminar en verde.
- Una prueba de `npm test` avisa si una red lleva más de N commits sin pasar sobre emisores que han cambiado: la ruta tocada se cruza con la red que la juzga. La red podrida deja de ser invisible.
- La regla del método: cerrar un incremento que toque un emisor exige `typecheck-all` de ese generador sobre el corpus entero, no solo sobre su sujeto.

### 4. Un punto único para el literal y el import en la proyección (clase A, en el origen)

- G18, G28, G29 y G32 son la misma falta: cada emisor escribe a mano el literal de un valor guardado y el import de su tipo.
- Ampliar el contrato de `keel-core/src/lib/gen/projection.js` con `valueLiteral(field, storedValue)` (el enum cualificado y su valor guardado, no la constante) y un recolector de imports por archivo. Cada proyección las implementa: `java-projection.js`, `ts-projection.js`, `cs-projection.js` y `go-projection.js`.
- Después, migrar los emisores que hoy interpolan a mano, empezando por los que ya fallaron: relevo, clave natural, índice condicionado e invariantes.
- `test/gen-model.test.js` comprueba que ningún emisor de `src/scaffold/` construye un literal de enum fuera de la proyección.

### 5. La huella como puerta dentro del pipeline, no como lectura posterior (clase C)

- Llevar al repo el diff en memoria que hoy vive en `D:\keel-eval`: `corrida-metrics.js audit <proyecto>`, neutral y con el `planService` de cada generador. Clasifica cada archivo reescrito en tres grupos:
  - **de build sin TODO**: candidato a hueco del generador, en rojo;
  - **con TODO**: lista para revisar handler a handler;
  - **nuevo**: fuera de lo esperado.
- En el proyecto generado, `infra/check-footprint.sh` compara los digests de `keel-generated.json` con el árbol y sale en rojo si hay un archivo de build editado que no esté declarado en un `generator-gaps.yaml`. Ese archivo es estructurado, como `design-gaps.yaml`.
- Lo ejecuta el agente de calidad antes de cerrar. El agente ya no puede presentar un hueco como «decisión propia»: o lo declara o la puerta queda roja.
- `keel-spring check` (y los otros tres) imprime `generator-gaps.yaml` como ya imprime los `designGaps`. La corrida deja de depender de que alguien lea el informe contra el árbol.

### Lo que NO se recomienda

- Más corridas de control como red principal. Son caras y siguen siendo necesarias como medida final, pero cada defecto de las clases A y B que encuentran es uno que una red mecánica podía haber visto antes.
- Fuzzing aleatorio de diseños. La matriz enumerada de la línea 1 es determinista y reproducible, y cada rojo nombra su combinación. Un fuzzer da rojos que no se pueden falsar.

## Orden de ejecución (un incremento por sesión, secuencial desde main)

1. **Inc. 1**: línea 2, el registro de sujetos. Es pequeño y cierra la clase B ya: hoy probablemente encuentre sujetos sin registrar.
2. **Inc. 2**: línea 1 en keel-core (matriz y validación), más su registro en los cuatro `workspace.js`; recorrida primero por las redes de sintaxis.
3. **Inc. 3**: línea 3, `typecheck-all` y `estado.json`. Pasar la matriz por los cuatro compiladores y arreglar lo que salga: se esperan G-nuevos.
4. **Inc. 4**: línea 4, el contrato de proyección y la migración de los emisores que ya fallaron.
5. **Inc. 5**: línea 5, `audit` y `check-footprint.sh` con `generator-gaps.yaml` en los cuatro agentes de calidad.
6. **Inc. 6**: corrida de control (notifications o shop-api en los cuatro) para medir: huecos del generador por corrida antes y después.

## Archivos críticos

- `packages/keel-core/test/helpers/*-designs.js` → nuevo `subjects.js` y `shape-matrix.js`
- `packages/keel-*/test/helpers/workspace.js` (los cuatro)
- `packages/keel-core/src/lib/gen/projection.js` + las cuatro `*-projection.js`
- `packages/keel-core/src/lib/gen/mechanisms.js` (qué interpola cada mecanismo)
- `packages/keel-spring/scripts/corrida-metrics.js` + `src/lib/corrida-metrics.js` (`footprintOf` → `audit`)
- Scripts de check: `keel-spring/scripts/compile-check.js`, `keel-nest` `ts-check`, `keel-dotnet` `cs-check`, `keel-go` `go-check`
- Pipeline del proyecto generado: `keel-spring/src/scaffold/generator-docs.js` y su equivalente en los otros tres (agente de calidad y skill)

## Verificación

- Cada línea se **falsa**: el registro de sujetos cae al quitar un sujeto de un `workspace.js`. La matriz recupera G32 y G33 con el arreglo revertido (`git stash` del emisor) y cae en la combinación exacta. `check-footprint.sh` cae al editar `use-case-module.ts` sin declararlo, como en G34. `estado.json` avisa con una red sin relanzar.
- Medida de éxito: huecos del generador por corrida de control, de una media de 4 (G28–G35 en tres corridas) a 0–1. Las rondas de corridas tras el inc. 6 se registran en `docs/corridas/` con la fila «Huecos del generador».

## Estado

### Inc. 1 — registro único de sujetos (HECHO, 2026-12-04)

Hecho:
- `keel-core/test/helpers/subjects.js`: el índice (`SUBJECT_LISTS`, `SHARED_SUBJECTS`), `subjectsBeyond(names, exclusions)` y
  `subjectCoverage(covered, exclusions)`. `keel-core/test/subjects.test.js`: cada lista de un `*-designs.js` está en el
  índice, los nombres no se repiten, cada sujeto deriva de su fixture sin errores de `checkCrossRefs`. Falsado: quitar
  `SCHEDULED_OUTPUT_DESIGNS` del índice pone en rojo la primera prueba.
- Registro por EXCLUSIÓN, no por alta: todo sujeto entra solo en la red de compilación de los cuatro; un generador solo
  puede excluirlo en su `SUBJECT_EXCLUSIONS` (con motivo de ≥ 20 caracteres). Hoy las cuatro listas están vacías.
  - keel-go y keel-dotnet: `UNCOVERED_BRANCHES` = `BRANCHES_BY_HAND` + los que faltan (`test/helpers/workspace.js`).
  - keel-nest: `DERIVED_SILHOUETTES` = `SILHOUETTES_BY_HAND` + los que faltan.
  - keel-spring: `SPRING_SUBJECTS` nuevo en `test/helpers/workspace.js`; `compile-check <nombre>` resuelve cualquier
    sujeto y `java-syntax.test.js` los recorre todos (antes solo fixtures).
  - `test/subjects-registered.test.js` en los cuatro.
- Lo que destapó el índice al medirlo: sin registrar estaban 14 sujetos en keel-nest (finders, búsqueda, historial,
  invariantes, pagos documentales, codes-personal), 4 en keel-dotnet (incluido `jobs-scheduled-output`, G33), 7 en
  keel-go (incluidos los de G28/G32 y G33) y en keel-spring todos salvo 6 familias.
- Redes: java-syntax, ts-syntax, cs-syntax, go-syntax, go-idioms y uncovered-branches en verde con el corpus ampliado.
  `cs-check --fixtures --only=codes-personal,mailer-one-to-one,payment-checkout-mongo,jobs-scheduled-output`: compila sin
  warnings, 547 pruebas emitidas en verde. Suites: keel-core 1815, keel-go 1805, keel-dotnet 1123, keel-nest 1350, keel-spring 2244.
- Fila nueva en `CLAUDE.md` § Dónde se añade cada cosa («Nuevo SUJETO compartido»).

- Compiladores reales sobre los sujetos nuevos, todos en verde y SIN huecos nuevos (ninguna exclusión hizo falta):
  `go-check --fixtures` de keel-go 219/219; `ts-check --only=<los 14>` de keel-nest 13/13 (95 siluetas strict, pruebas
  emitidas y arranque); `compile-check` de keel-spring sobre los 30 sujetos que no compilaba, cada uno con kafka,
  rabbitmq, snssqs y kafka+mysql (en `catalog-invariants`/`-mongo` solo el arnés: el main queda fuera por la réplica que
  escribe el agente, como en `catalog-extended`). Lectura: la clase B ya estaba cerrada a mano por los G28–G35; el
  registro impide que se reabra.

**Para retomar:** inc. 1 cerrado (commit 9608a4fa).

### Inc. 2 — matriz de formas (HECHO, 2026-12-04)

Evaluación antes de empezar: la línea 1 seguía siendo la de mejor rendimiento, y el inc. 1 la abarataba: una lista nueva
del índice entra sola en la red de compilación de los cuatro. Dos ajustes al plan:
- Un diseño por PUNTO y MODELO con un campo por tipo (el tipo en el nombre: `filterEnum`, `whenBoolean`), no uno por
  combinación: el rojo sigue nombrando la combinación exacta y son 15 diseños, no ~150, cada uno compilado en cuatro redes.
- La declaración «qué interpola cada mecanismo» vive en la matriz (`MECHANISM_POINTS`), no en `gen/mechanisms.js`: es un
  dato de prueba, y el catálogo de `src/` no debe cargar con él. La prueba exige una entrada por id del catálogo.

Hecho:
- `keel-core/test/helpers/shape-matrix.js`: 15 tipos (string, text, enum en línea y nombrado, uuid, int, long, decimal,
  boolean, date, timestamp, value type escalar, value object, lista y lista de value objects) × 8 puntos (`entity-field`,
  `natural-key`, `unique-index`, `when-root`, `when-child`, `schedule-output`, `event-payload`, `finder-filter`) sobre
  notification-mailer y job-dispatch en sus dos modelos: 15 diseños `shape-*`. Cada punto dice de cada tipo si lo
  recorre o por qué no; cada mecanismo del catálogo, qué puntos interpola o por qué ninguno (36 ids).
- `keel-core/test/shape-matrix.test.js`: lo anterior, y cada diseño pasa `validateService` (schema y referencias) sin
  errores. Los diseños están en `SUBJECT_LISTS` (`SHAPE_MATRIX_DESIGNS`).
- Redes de sintaxis sobre los 15: java-syntax, ts-syntax, cs-syntax, go-syntax y uncovered-branches de keel-go, en verde.
- Falsado: con G32 y G33 revertidos en keel-nest, `ts-check --only=shape-when-child,shape-schedule-output,-mongo` cae
  en TS2367 sobre `ShapeSlotWhenEnum` y `ShapeKind` (el enum en línea y el nombrado) y TS2322 en los dos modelos.
- `ts-check` de keel-nest sobre los 15: 14 en verde y **G36** (hueco nuevo, el primero que encuentra la matriz): un
  filtro de búsqueda con un enum EN LÍNEA en la entrada es otro tipo que el de la entidad, y el finder documental lo
  convertía con el de la entidad (TS2769). Arreglado en `documentTarget` (`src/scaffold/document-repositories.js`);
  `test/search.test.js` lo fija sin red (rojo sin el arreglo).
- Suites: keel-core 1849, keel-go 1835, keel-dotnet 1153, keel-nest 1407, keel-spring 2274. `ts-check` de keel-nest sobre `shape-finder-filter` y `-mongo` con el arreglo: verde (110 siluetas).

Pista para el inc. 3: el enum en línea de la entrada es un tipo aparte en los CUATRO (`SearchShapeFilteredFilterEnum`
frente a `ShapeFilteredFilterEnum`; en keel-dotnet la query lleva el suyo y la fila el de la entidad). Sus compiladores
sobre `shape-finder-filter` y `-mongo` son lo primero que mirar.

**Para retomar:** inc. 2 cerrado. Siguiente: inc. 3, `typecheck-all` y `docs/redes/estado.json`; empezar pasando
`go-check`, `cs-check` y `compile-check` sobre los `shape-*` (en secuencia, cachés en `D:`).

### Inc. 3 — typecheck-all y estado de las redes (HECHO, 2026-12-04)

Evaluación antes de empezar: la línea seguía siendo la siguiente de mejor rendimiento, porque la matriz del inc. 2 solo
había pasado por las redes de sintaxis y por `ts-check`. Dos ajustes al plan:
- El registro de redes cubre las cuatro redes de TIPOS (las que recorren el corpus). Las redes en vivo (harness-check,
  db-check…) entran cuando escriban su verde; registrarlas antes pondría la prueba en rojo sin que nadie pudiera cerrarla.
- «Avisa» es una prueba que CAE: sin verde registrado, o con más de `STALE_AFTER` (10) commits sobre lo que juzga.

Hecho:
- `keel-core/scripts/lib/net-status.js`: `NETS` (id, orden y `judges`: el `src/` del generador, `keel-core/src/lib/gen`,
  `keel-core/test/helpers` y `fixtures/designs`), `recordGreen` y `netStaleness`. `docs/redes/estado.json` lo escriben las
  propias redes, ENTERAS y en verde (no con `--only`, sabotaje ni otro proveedor). `keel-core/test/net-status.test.js`
  cae con una red podrida; falsado contando desde el primer commit del repo.
- `npm run typecheck-all` (raíz, `scripts/typecheck-all.js`): `compile-check --subjects`, `ts-check`, `cs-check --fixtures`
  y `go-check --fixtures`, en secuencia. `compile-check --subjects` es nuevo: cada fixture y cada sujeto, una pasada por
  diseño con kafka y caché de verdes (`npm run compile-check-subjects --workspace packages/keel-spring`).
- Lo que encontraron las redes sobre el corpus entero:
  - **G37** (keel-core, los cuatro): dos índices únicos condicionados sobre las MISMAS columnas salían con el mismo nombre
    (`uk_shape_conditionals_slot`): dos índices con un nombre en la base y una clave repetida en el traductor de errores,
    que keel-go no compilaba. `indexName` añade `_when_<campo>` solo cuando chocan: el nombre de un índice que no choca
    no cambia (está en migraciones desplegadas). `test/gen-relational.test.js`, falsado.
  - **G38** (keel-go, keel-dotnet y keel-spring; el gemelo de G36): el enum EN LÍNEA de la entrada de un filtro es otro
    tipo que el de la entidad. keel-go lo convierte con Go (`domain.<Enum>(v)`), keel-dotnet y keel-spring POR NOMBRE
    (`Enum.Parse`, `valueOf(name())`). En keel-spring javac no lo veía (`cb.equal` toma un Object): fallaba en ejecución.
    `test/search.test.js` de los tres, cada uno falsado.
  - **Red podrida** (clase E): la sonda `DomainProbes.cs` de cs-check no compilaba desde el 2026-11-27 (70a2691f,
    `RefundRequestId` obligatorio): nadie había lanzado `cs-check --fixtures` entero desde entonces, solo con `--only`.
    Es exactamente lo que `estado.json` hace visible.
- Redes: `go-check --fixtures` 268/268; `cs-check --fixtures` 738/738 ensamblados y 19 179 pruebas emitidas;
  `ts-check` de keel-nest 13/13 (110 siluetas strict y sus pruebas emitidas); `compile-check --subjects` de keel-spring 81/81
  (cada fixture y cada sujeto, la matriz incluida). Las cuatro filas están en `docs/redes/estado.json`.
- Entorno: en esta máquina go-check da «Acceso denegado» al ejecutar un `*.test.exe` del Temp de C: (siempre en la misma
  variante); con `GOTMPDIR` en D: pasa.

**Para retomar:** inc. 3 cerrado. Siguiente: inc. 4, `valueLiteral` y el recolector de imports en el contrato de
proyección; G36 y G38 son la misma falta que G18/G28/G29/G32 (el emisor escribe a mano el tipo o el literal de un enum),
así que los finders entran en la migración junto al relevo, la clave natural, el índice condicionado y los invariantes.

### Inc. 4 — `valueLiteral` en el contrato de proyección (HECHO, 2026-12-05)

Evaluación antes de empezar: la línea seguía siendo la siguiente, y G36/G38 confirmaban la falta común (el emisor escribía
a mano el tipo o el valor de un enum). Dos ajustes al plan:
- Sin «recolector de imports por archivo» común: cada generador ya tiene el suyo y en formas que no se parecen (un `Set` de
  nombres cualificados en Java, `{ symbol, from }` en TS, namespaces en C#, rutas que `goFile` poda en Go). `valueLiteral`
  devuelve `{ code, imports }` con los imports EN LA FORMA DE SU GENERADOR, y el emisor los vuelca en su colector. Lo que
  faltaba no era un colector, sino que el literal y su import salieran del mismo sitio.
- La conversión del enum en línea de la entrada al de la entidad (G36/G38: `valueOf(name())`, `Enum.Parse`,
  `domain.<Enum>(v)`) no es un literal y se queda en el finder de cada uno; la mide la matriz de formas (`shape-finder-filter`).

Hecho:
- `keel-core/src/lib/gen/enum-values.js`: `designEnumValue(model, enum, valor)` → `{ literal, constant }`, desde el literal o la
  constante guardada; `storedWhenValue` lo usa. `test/enum-values.test.js`.
- `valueLiteral(field, value, { model, local, stored })` → `{ code, imports }` en `PROJECTION_MEMBERS` (`assertProjection` lo
  exige) y en las cuatro proyecciones: el enum CUALIFICADO por su tipo y su constante, con su import; `local` junto al tipo
  (sin import ni `domain.`); `stored` el valor guardado como texto (un parámetro de una consulta); el texto, el booleano y el
  número del lenguaje.
- Migrados todos los sitios que escribían el valor de un enum de un CAMPO: el relevo (los cuatro), el valor fijo del `where`
  del finder (los cuatro, y el documental de keel-nest) y la condición y los literales de las invariantes (los cuatro; en
  keel-dotnet sigue la cualificación `global::` cuando un miembro tapa el tipo). La clave natural y el índice condicionado no
  escriben un literal del lenguaje (el tipo del parámetro y el predicado SQL): no había nada que migrar.
- **Equivalencia medida** (`keel-core/scripts/corpus-snapshot.js`, con `--diff`): una foto del corpus de los cuatro (fixtures y sujetos, stack por defecto y MySQL: 187 296
  archivos, un digest por archivo) antes y después del refactor: 0 diferencias. Las redes de tipos no se
  relanzaron: juzgan esos mismos bytes (su caché de verdes es por digest), y `estado.json` las sigue contando.
- Suites: keel-core 1857, keel-spring 2275, keel-nest 1407, keel-dotnet 1154, keel-go 1842.
- `keel-go/test/value-literal.test.js`: `valueLiteral` de los cuatro sobre `shape-when-root` (literal y constante iguales,
  import fuera del paquete, `local`, `stored`, el enum en línea con su propio tipo) y la red que impide volver atrás:
  ningún `src/scaffold/` de los cuatro escribe el valor de un enum de un campo por su cuenta (cinco formas, cada una con el
  hueco que causó). Falsado: un `${entry.field.namedType}.${…}` en un emisor de keel-nest y `local` roto en la proyección de
  keel-go ponen en rojo exactamente sus dos pruebas.
- Fuera, a propósito: los estados del ciclo de vida (`enumType` + la constante del lifecycle) y la declaración del propio enum
  no son valores de un campo.

**Para retomar:** inc. 4 cerrado. Siguiente: inc. 5, `corrida-metrics.js audit` y `check-footprint.sh` con
`generator-gaps.yaml` en los cuatro agentes de calidad.

### Inc. 5 — la puerta de la huella y la auditoría (HECHO, 2026-12-05)

Evaluación antes de empezar: la línea seguía siendo la siguiente, porque la clase C era la única sin red. La auditoría
se midió PRIMERO sobre las diez corridas de `keel-registry/services/` (regenerando con el `planService` de hoy y
juzgando solo los archivos cuya regeneración da la huella del manifiesto). Lo que salió cambió el diseño:
- «Archivo de build sin TODO» no es lo mismo que «candidato a hueco»: en las ocho corridas recientes, todos los
  reescritos sin hueco eran AMPLIACIONES que las convenciones mandan (un método en el puerto del repositorio y en su
  adaptador, los `<raíz>_queries.go` de keel-go, el README, un parámetro en `parameters/` de keel-spring), y solo
  añadían líneas. Una puerta que los sellara saldría roja en cada corrida.
- Así que cada generador DECLARA lo ampliable (`src/lib/agent-extensible.js`, `AGENT_EXTENSIBLE` con su motivo; el
  README en `COMMON_EXTENSIBLE`) y hay dos jueces: la puerta del proyecto sella lo demás (sin la versión de build, bash
  no puede saber si en lo ampliable solo se añadió), y la auditoría del repo juzga además que lo ampliable solo se
  AMPLÍE (sin contar los imports ni el cuerpo vacío de una interfaz de Go).
- Sin el grupo «nuevo» del plan: lo que el agente crea de cero es su trabajo, y la huella ya lo excluye.

Hecho:
- `keel-core/src/lib/gen/footprint-gate.js`: `sealedFiles` (texto sin `TODO (agente)`, ni ampliable, ni con vista),
  `footprintFiles` (las dos entradas que cada `planService` añade al final: `infra/check-footprint.sh` e
  `infra/footprint.sha256`, que lista el script y no a sí misma), el script (un solo `sha256sum` para todos, la vía
  sin `\r` solo para los que no casan: 1 s sobre 308 archivos en Git Bash, frente a 42 s con un fork por archivo; sale
  0, 1 con un sellado cambiado o borrado sin declarar, 2 sin la lista; avisa de una declaración que no es de un
  sellado), `readGeneratorGaps` y `generatorGapsReportNote`. `keel-core/test/footprint-gate.test.js` EJECUTA el bash
  en sus desenlaces; falsado rompiendo la comparación del awk y la del aviso.
- Los cuatro: `withFootprint` en `planService`; el agente de calidad pasa la puerta (`footprint: OK | KO`) y, si un
  cambio hacía falta, lo declara en `generator-gaps.yaml` (`generator`, y por archivo `file`, `missing`, `change`);
  la skill lo cuenta en el informe como hueco del generador; `check` lo imprime desde el workspace (no cuenta como
  aviso del diseño). `keel-go/test/footprint-gate.test.js`: la lista dice la verdad sobre lo emitido en los cuatro,
  cada regla de lo ampliable casa con algo emitido (falsado: con una ruta mal escrita cae) y el pipeline la cita.
- `corrida-metrics.js audit <proyecto>` (`audit` en `src/lib/corrida-metrics.js`): sellados, reformados, ampliados,
  con hueco y sin juzgar; sale con 1 si queda un sellado o reformado sin declarar. Lleva al repo el diff que vivía en
  `D:\keel-eval\regen-*.mjs`. Pruebas en `keel-spring/test/corrida-metrics.test.js`.
- **Falsado contra una corrida real**: la de notifications-nest auditada con el keel-nest de ANTES de 3c710012 (un
  worktree en `D:`) da exactamente tres rojos, los tres huecos que entonces se encontraron a mano: G33 y G34 como
  sellados (`notifications-scheduler.ts`, `use-case-module.ts`) y G32 como reformado (el relevo con enum en el
  adaptador). La puerta del proyecto habría parado G33 y G34; G32 solo lo ve la auditoría.
- Las pruebas de paridad entre pasarelas y entre proveedores admiten que difiera `infra/footprint.sha256` (lleva las
  huellas de lo que difiere).
- Equivalencia (`corpus-snapshot.js --diff`, 188 590 archivos): 3 882 diferencias, TODAS la puerta nueva, la skill y
  el agente de calidad; ningún archivo compilable cambia, así que las redes de tipos no se relanzan.
- Suites: keel-core 1862, keel-spring 2278, keel-nest 1407, keel-dotnet 1154, keel-go 1854.

**Para retomar:** inc. 5 cerrado. Siguiente: inc. 6, la corrida de control (notifications o shop-api en los cuatro),
con `audit` sobre cada proyecto antes de registrarla y la fila «Huecos del generador» en `docs/corridas/`.

### Inc. 6 — corrida de control (CERRADO, 2026-12-05, en 2 de 4: spring y nest)

Evaluación: la medida más limpia del antes y el después es repetir EXACTAMENTE las cuatro corridas que dieron G18–G35:
notifications v0.4.0 (sigue en 10/10 de `--ready`), postgresql + rabbitmq + keycloak, en los cuatro generadores. El
«antes»: 18 huecos del generador en cuatro corridas (spring G18–G24, go G25–G27, dotnet G28–G31, nest G32–G35), unos 4,5
por corrida (`docs/corridas/2026-12-0{2,3,4}-notifications-*.md`). shop-api queda para otra ronda: cambiar el diseño
mezclaría dos variables.

Hecho:
- Las cuatro corridas anteriores, enteras y con su git, apartadas en `D:\keel-eval\corridas-previas\notifications-<tech>-1204`.
- `keel-<tech> build specs/notifications` de los cuatro en `keel-registry/services/notifications-<tech>`, con el
  `keel-stack.json` de entonces. Recién generados: huella 0, `audit` sin candidatos y `check-footprint.sh` en verde
  (spring 320 sellados, nest 357, dotnet 384, go 333; en go también tras `go mod tidy`).

Falta (el usuario, una corrida tras otra, secuencial): en cada `services/notifications-<tech>`, el paso previo que
imprime build (`npm install`, `dotnet restore`, `go mod tidy`) y `/keel-generate-<tech>` sin argumentos. Al terminar
cada una:
1. `node packages/keel-spring/scripts/corrida-metrics.js audit <proyecto>` y `footprint`; leer los sellados, los
   reformados y su `generator-gaps.yaml` contra el árbol (sin lanzar nada en el proyecto mientras la corrida siga en marcha).
2. Registrarla en `docs/corridas/2026-12-0x-notifications-<tech>.md` con la fila «Huecos del generador» y `audit`.
3. Medida de éxito del plan: de ~4,5 huecos del generador por corrida a 0–1, y ninguno presentado como decisión propia.

Corridas registradas:
- **spring** (2026-12-05, `docs/corridas/2026-12-05-notifications-spring.md`): 80/80 a la primera, puerta OK con 0
  sellados cambiados, `audit` con un reformado (G39). Ningún hueco de clase A, ninguno contado como decisión: el informe
  trae seis hallazgos «del GENERADOR», verificados contra el código. Cuatro son huecos del generador (G40–G43) y dos son
  del DSL (el «no existe» que no se reintenta y la resolución de `metadata.source`, ambos solo en prosa). Cinco huecos
  del generador frente a cinco (G18–G22) en la corrida anterior, pero de otra clase: ninguno rompe la compilación,
  cuatro los declaró el agente y el quinto lo cazó `audit`. Los arreglos, después de las cuatro corridas.
- **nest** (2026-12-05, `docs/corridas/2026-12-05-notifications-nest.md`): 40/40 tras un ciclo (los mismos 40 `FL-*`;
  spring contó subcasos). Puerta OK con un sellado cambiado y **declarado** (`timer-poller.ts`), `audit` sin candidatos.
  Un hueco nuevo, G44 (el cronómetro asegura sus recurrentes una sola vez: también en keel-spring y keel-dotnet; keel-go
  ya reintenta), y G40–G43 repetidos. Los dos designGaps de spring se repiten (candidatos obligatorios a id), y uno más:
  los dos agentes rodean el `HandlebarsTemplateRenderer` de build porque la gramática de marcadores del diseño no es la
  de Handlebars y el DSL no tiene dónde decirla (`templating-marker-grammar`, candidato a `templating.syntax`).

Cerrado en 2 de 4 (decidido con el usuario el 2026-12-05). Las corridas de dotnet y go sobre el generador sin
arreglar habrían vuelto a encontrar casi lo mismo: los huecos repetidos ya se buscaron en el código de los cuatro
(G40 y G43 en los cuatro, G44 en spring, nest y dotnet). Lo que dotnet y go tengan de propio lo mide el inc. 7, en los
cuatro y sobre un diseño que ningún arreglo vio. Medida: 5 huecos del generador por corrida en las dos (frente a ~4,5),
pero ninguno de clase A ni contado como decisión, y el de nest declarado por el agente con la puerta en verde. Los
designGaps repetidos (`subscription-identity-resolution`, `subscription-business-rejection`,
`templating-marker-grammar`) son del DSL y se dejan para después del inc. 7: tocarlos ahora sería ajustar a notifications.

### Inc. 6b — arreglos G39–G44 (HECHO, 2026-12-06)

Uno a uno, generador a generador desde main; cada arreglo con su prueba sin red, su sabotaje y su red en vivo.

| Hueco | Generadores | Arreglo | Red | Commit |
|---|---|---|---|---|
| G44 | spring, nest, dotnet | reintentar `ensureRecurring` en cada pasada hasta asegurarlo, como keel-go | prueba del sondeador con un almacén que falla la primera vez | 0ce4d9ab |
| G40 | los cuatro | el adaptador SMTP no registra el asunto; la regla `personal` de `check-logging.sh` mira también `MailMessage` | `mail-check` | bb89938e |
| G41 | los cuatro (dotnet y go también lo tenían) | la topología de RabbitMQ sigue a `messaging.subscriptions.<s>.topic/queue`, no a un literal | `broker-check` | 3f8c40da |
| G42 | los cuatro (dotnet y go también lo tenían) | leer el canal con el broker parado por el escenario FALLA (`keel-core/gen/stopped-channel.js`); lo retenido se afirma con `pendingOutboxEvents(evento)` | `broker-check` (FL-BRK-002-C de nest, dotnet y go) | 0c313be8 |
| G43 | los cuatro | la precondición exige `git rev-parse --show-prefix` vacío (`gen/skill-preconditions.js`) | `keel-go/test/skill-git-root.test.js`, que ejecuta git | 86547024 |
| G39 | spring | `JpaSpecificationExecutor` también en la raíz con una query sin finder de build (`finderGaps`); sujeto nuevo `mailer-agent-search` | `compile-check`, y el sujeto en las redes de tipos de los cuatro | 7c594ee7 |

Medido de paso: la lección de G42 es la de la clase entera. Que el canal de un broker parado salga «vacío» es cierto por
construcción, y lo único observable durante la caída es la fila retenida en el outbox. En la pasada encadenada de
broker-check de keel-dotnet, el listener de SNS/SQS no consumió: cayeron los FL-BRK-001 de consumo. Repetida a solas salió 23/23, así que no tiene que
ver con G42. Queda anotado por si se repite. Fuera de alcance: los retry-topics de Kafka usan nombres literales (la
misma clase que G41), y `mail-check` de keel-spring da ECONNRESET en MID-1, que ya pasaba antes.

**Para retomar:** inc. 6b cerrado. Siguiente: el inc. 7 en los cuatro generadores. Después, los designGaps del DSL
(`templating-marker-grammar`, `subscription-business-rejection`, `subscription-identity-resolution`).

### Inc. 7 — generalidad: un diseño que no ajustó el generador (PENDIENTE)

El inc. 6 mide el antes y el después sobre notifications, que es la peor muestra de generalidad: G18–G35 salieron casi
todos de él, así que el generador ya está ajustado a ese diseño. Las redes de los inc. 1–5 son generales por
construcción (la matriz de formas, `typecheck-all` sobre el corpus entero y la puerta en todo proyecto), pero que bajen
los huecos POR CORRIDA solo se puede afirmar con un diseño que ningún arreglo haya visto. Decidido con el usuario el
2026-12-05: terminar antes las cuatro de notifications.

- Lo mejor: un diseño nuevo, de otro dominio y con mecanismos que notifications no usa (pagos, saliente HTTP,
  búsquedas, lotes), hecho con `/keel-design` hasta 10/10 de `--ready`, en los cuatro generadores.
- Lo barato: una fixture lista y sin corrida desde que cambió el método (`job-dispatch-cycles`, última del 2026-10-07;
  `stock-reservation-events`). `inspection-reports`, `payout-runs` y `metering-digest` no pasan `--ready`, y con
  `--accept-unready` la medida mezclaría los huecos del diseño con los del generador.
- Medida: la misma del inc. 6 (huecos del generador por corrida, `audit`, ninguno contado como decisión), comparada con
  la media de las corridas de diseños poco corridos (G11–G17 de payment: unos 3,5 por corrida).

**Decidido con el usuario el 2026-12-06: un diseño nuevo.** Se hace con `/keel-design` en `keel-registry` (el workspace
de las corridas del inc. 6), en una sesión abierta allí, hasta 10/10 de `--ready` y con `DESIGN.md` de `/keel-handoff`.
Brief propuesto, `room-bookings`: reservas de salas de una oficina con un proveedor externo de calendario. Elegido por
los mecanismos que notifications no usa:
- cliente HTTP saliente con resiliencia (el calendario del proveedor: crear y anular el evento de la reserva, con su
  fallback);
- búsqueda de 2.32 (salas por capacidad y equipamiento con `in`, texto con `search`, `sortable`);
- lote de 2.30 (alta de salas en bloque, resultado por elemento);
- escritura condicional de 2.25 (cambiar una reserva con `If-Match`);
- plazo de 2.26 (la reserva no confirmada caduca sola);
- guarda del agregado de 2.31 (sin solape de franjas en una sala; capacidad ≥ asistentes).
Sin correo ni suscripciones de broker, que son lo que más ajustó notifications. Decidido con el usuario (2026-12-06):
la sala es DUEÑA de sus reservas (reservas como hijas del agregado `Room`), para que el no solape sea guarda del
agregado (2.31) y no una regla de unicidad ni de concurrencia.

### Inc. 7a — lo que `check` encontró en room-bookings 0.1.0 antes de correr (HECHO, 2026-12-06)

El diseño salió 13/13 de `--ready` (keel-registry `fbaea7a`) y ningún generador lo aceptaba. Dos huecos, los dos de
generalidad, antes de ninguna corrida:

- **G45** (keel-core, los cuatro): la clave de un lote. `CHK-USECASES-IDEM-SCOPE-UNDECIDED` pedía `partitionBy` a una
  `client-key` en un servicio que distingue llamantes, también en un lote, y los cuatro rechazan `partitionBy` en un lote
  (D13: se acota por el dueño del trabajo). La puerta empujaba al diseño fuera de lo generable. Arreglo: el aviso no
  aplica a un lote y `CHK-USECASES-BATCH-KEY-SCOPE` (error) rechaza `partitionBy` y `payload-field` en él, con su
  mutación y el test de silencio en `design-mutations.test.js` (falsado). El diseño tiene que quitar el `partitionBy` de
  `importRooms` (`/keel-evolve` en keel-registry).
- **G46** (los cuatro): el plazo de 2.26 sobre una HIJA (`Booking.lifecycle.deadlines.pending`, `Booking` hija de
  `Room`). Ninguna fixture lo declaraba. keel-go lo rechazaba con motivo; spring, nest y dotnet lo ACEPTABAN y emitían
  algo roto: el handler inyecta un repositorio de la hija que no existe, en spring un `throw` seguido de `return` que no
  compila, y el `save` de la raíz no arma nunca el temporizador (la reserva no caducaría). Decidido con el usuario:
  soportarlo en los cuatro.

Diseño de G46 (lo neutral en `keel-core/gen/deadlines.js`):
- **D1.** El temporizador de una hija lleva `entity_id` = el id de la HIJA (uuid, único en el servicio) y el `kind` de
  siempre (`deadlineKind(<Hija>, <estado>)`). Nada cambia en `keel_timer`.
- **D2.** Arma el `save` de la RAÍZ, hija a hija: las hijas que ENTRAN en el estado del plazo, nuevas o con otro estado
  en la base, se arman con `since + after` de la hija, en la misma transacción. Sin desarmar: el handler termina si la
  hija ya no está en el estado (como la raíz). Referencia ejecutable `childDeadlineArming(previous, saved)` con sus
  casos.
- **D3.** El handler carga la RAÍZ por el id de la hija (método del puerto `findBy<Hija>Id`, relacional con su join,
  documental por el id del subdocumento), busca la hija y despacha `by`. Termina sin efecto si no hay raíz o la hija
  ya salió del estado, y reprograma si aún no vence.
- **D4.** El mensaje de `by` lleva exactamente dos ids: `<raíz>Id` y `<hija>Id` (camelCase del nombre de la entidad).
  Otra forma la rechazan los cuatro con el mismo motivo (frontera neutral `deadlineFrontierErrors`).
- **D5.** La guarda tardía (`lateAction`) es de la entidad y ya se emite sobre la hija. Se comprueba en las redes, sin
  darla por supuesta.
- Redes: un sujeto compartido con el plazo sobre una hija (`child-deadline-designs.js`, derivado de un diseño que ya
  usa el cronómetro), en el índice de sujetos (las redes de tipos de los cuatro), y los casos DL de una hija en
  `db-check`/`doc-check` de nest, dotnet y go y en `timer-check` de spring, con un sabotaje `dl-child-no-arm`.

Estado de G46:
- **keel-core** (hecho): `deadlineOwner`, `childDeadlineArming` (CA-1 a CA-5, falsada), `childDeadlineMessage`,
  `rootByChildFinder`, `childIdDocumentPath` (en `internal-unique.js`: desde `deadlines.js` cerraba un ciclo de imports con
  `timer-store.js` → `document.js`), `childDeadlineFrontierErrors` (lee las CAPAS, sin modelo) y la nota del handler de
  `by`, que dice cargar la raíz por `<raíz>Id`. Sujetos `inbox-child-deadline` y `-mongo` (verification-codes con el
  código dentro de un buzón) en el índice.
- **keel-spring** (hecho): el armado en el save de la raíz (las dos ramas), el handler de la hija, `findBy<Hija>Id` en
  puerto, JPA (join) y Mongo (`codes._id`), la frontera, y de paso un tercer defecto: la operación `by` que solo
  transiciona una hija (`expireCode`, `void`) se quedaba SIN el puerto de la raíz inyectado (`services.js` ahora cae a la
  raíz de sus `transitions`). Red: `test/child-deadline.test.js` (falsado), `compile-check` de los dos sujetos y
  `timer-check inbox-child-deadline[-mongo]` con DLC-1 a DLC-3 en verde en PostgreSQL, MySQL y MongoDB, y
  `dl-child-no-arm`/`dl-child-finder` cayendo en exactamente su caso en las dos ramas.
- **keel-nest** (hecho): lo mismo en `timer.js`, `repositories.js` y `document-repositories.js` (en relacional la hija se
  busca en SU tabla: filtrar la raíz por la hija recortaría la colección), la frontera y `repositoryOf` neutral con la
  caída a la raíz de las `transitions`. Red: `test/child-deadline.test.js`, `ts-check` (113 siluetas strict) y
  `db-check`/`doc-check` con DLC-1 a DLC-3 en verde en PostgreSQL, MySQL y MongoDB y los dos sabotajes en exactamente su
  caso; la sonda de la raíz pasa ahora los argumentos del cronómetro según `armingDependencies`.
- **keel-dotnet** (hecho): el armado de las hijas dentro de `relationalArming`/`documentArming` (el estado previo, de la
  raíz pasada por `ToDomain` antes de volcarla), el handler, `FindBy<Hija>Id` (un `Any` sobre el grafo; en documental la
  ruta del subdocumento) y la frontera. Red: `test/child-deadline.test.js`, `cs-check` de los dos sujetos sin warnings y
  `db-check`/`doc-check` con DLC-1 a DLC-3 en verde en PostgreSQL, MySQL y MongoDB y los dos sabotajes en exactamente su
  caso.
- **keel-go** (hecho, 1dbb3860): su frontera propia ya no rechaza la hija (solo exige que la raíz esté persistida y que
  las dos lleven uuid por id; lo demás lo dice la neutral, con su fila en el README), el armado de las hijas en
  `relationalArming`/`documentArming` (lo que había, de la raíz releída con `query<Raíz>` en la transacción o del documento
  de antes), el handler y `FindBy<Hija>ID` (por la FK de la tabla de la hija; en documental la ruta del subdocumento).
  Red: `test/child-deadline.test.js`, `go-check` de los dos sujetos (tidy, gofmt, vet, staticcheck y sus pruebas, también
  con MySQL) y `db-check`/`doc-check` con `TestTimer_DLC1..3` en verde en PostgreSQL, MySQL y MongoDB y los dos sabotajes
  tumbando exactamente su prueba.

G46 queda cerrado en los cuatro (spring 1c462859, nest 117b65ab, dotnet 7888a0bf, go 1dbb3860); ningún generador excluye
ya los sujetos.

room-bookings 0.1.1 (keel-registry `a70ca4b`): sin `partitionBy` en `importRooms`, con la decisión en `decisions.yaml`;
13/13 de `--ready` y `check` «factible, sin avisos» en los cuatro (spring 365 archivos, nest 340, dotnet 371, go 305).

### Inc. 7 — las corridas sobre room-bookings 0.1.1 (CORRIDAS HECHAS, 2026-12-06; arreglos pendientes)

`postgresql + keycloak`, sin broker, una por generador sobre keel-registry `a70ca4b`.

| Corrida | Matriz | Huella (reescritos / sellados declarados / sin declarar) | Huecos del generador |
|---|---|---|---|
| spring (`docs/corridas/2026-12-06-room-bookings-spring.md`) | 26/26, un ciclo | 36 / 16 / 0 | G47–G52 |
| nest (`docs/corridas/2026-12-06-room-bookings-nest.md`) | 25/25, un ciclo | 31 / 11 / 0 | G47–G50, G52 y G53 |
| dotnet (`docs/corridas/2026-12-06-room-bookings-dotnet.md`) | 25/25 | 33 / 13 / 0 (+1 arreglo pasado por «ampliado») | G47–G50, G52, G54 y G55 |
| go (`docs/corridas/2026-12-06-room-bookings-go.md`) | **bloqueada por el generador** tras la fase 1 (sin parche, decisión del usuario) | 19 / 0 / — | G47, G48 y G53 |

Huecos del inc. 7 (además de G45 y G46, que dio `check` antes de correr):

| Id | Hueco | Dónde | Generadores |
|---|---|---|---|
| G47 | cliente HTTP enlazado solo en prosa: no se inyecta ni saca la operación de la transacción, y `CHK-HTTP-CLIENT-UNUSED` solo corre con capa `dependencies` (en keel-go bloquea: el cableado es de build) | keel-core (método) | los cuatro medidos |
| G48 | el DTO de una hija sin `<raíz>Id` si la hija no declara la relación de vuelta (`use-cases.md:68` dice siempre) | `gen/model.js` | los cuatro |
| G49 | el `null` de un PATCH sobre un obligatorio de la HIJA no se rechaza (`derivePatchNotNull` mira la entidad del grupo) | `gen/model.js` | los cuatro |
| G50 | el resultado de una llamada con `fallback` sin desenlace (no disponible / rechazado) | puerto del cliente | spring y nest medidos |
| G51 | `RestClient.builder()` estático: el cliente saliente no usa el `JsonMapper` de la aplicación | keel-spring | keel-spring |
| G52 | el lote con clave no exige la cabecera aunque el diseño declare `IDEMPOTENCY_KEY_REQUIRED` | lote con clave (D15) | spring y nest medidos |
| G53 | operación con `schedule` y endpoint: el disparo manual no es asíncrono (el diseño pide 204 al arrancar) ni excluye al tick (204 sin arrancar otra); lo dice la prosa, así que mirar si el DSL debe poder declararlo | cronómetro / despacho / DSL | spring, nest y go medidos |
| G54 | el `Save` de keel-dotnet reutiliza filas rastreadas y obsoletas (dos guardados en un ámbito); y el agujero de la puerta: un arreglo DENTRO de un método de build en un archivo ampliable pasa por «ampliado» | keel-dotnet; `audit` | keel-dotnet (el agujero, los cuatro) |
| G55 | la nota de la lectura acotada de una HIJA nombra un puerto de la hija que no existe | `gen/read-scope.js` / notas | dotnet medido |

Lectura del inc. 7. En las tres corridas que puntuaron, la puerta de la huella funcionó: todo archivo sellado que el agente
cambió está declarado y `audit` no encuentra ninguno sin declarar (salvo el agujero de G54). La de keel-go no puntuó: el
agente no puede editar lo generado y se detuvo nombrando tres huecos, que es la regla haciendo su trabajo. El diseño nuevo
destapa formas que ninguna fixture tenía (la hija suelta, la hija con plazo, el cliente HTTP sin `dependencies`, la
operación con reloj y disparo manual): 11 huecos del generador entre `check` y las cuatro corridas (G45–G55), casi todos
NEUTRALES y repetidos entre generadores, frente a unos 3,5 por corrida en payment. La generalidad no estaba: la robustez
del inc. 1–6 cubría las formas que ya existían.

Arreglos del inc. 7:
- **G47** (hecho): la puerta avisa de un cliente HTTP en un diseño sin capa `dependencies` (`CHK-HTTP-CLIENT-UNUSED`, con
  la mutación `M-HTTP-CLIENT-UNUSED-NO-DEPENDENCIES`, falsada), y toda operación que dispara una activación HTTP —también
  con `awaits: outcome`— va sin transacción abarcadora, en el endpoint, el listener y el reloj (`httpActivations` en
  `gen/outbound-boundary.js` y `scheduleDispatch`), con su nota al agente. Cambia el despacho de seis operaciones de
  catalog-extended y asset-vault en los cuatro, compiladas en verde (compile-check, ts-check, cs-check, go-check).
  room-bookings tendrá que declarar `dependencies` del calendario (evolución del diseño).

- **G48** (hecho): el DTO de una hija lleva `<raíz>Id` (`parentId`, por parámetro del mapper) también sin la relación de
  vuelta, y un `exclude` con su nombre lo quita de una salida suelta (`relationPayloadFields`, `gen/model.js`). Cambian
  los DTOs de `TemplateVariable` (par del MVP), `SectionItem` (inspection-reports) y `Comment` (conduit). conduit es un
  diseño recuperado y su contrato legacy no trae `articleId`: lleva `exclude: [articleId]` en `listComments` y
  `addComment` (2026-12-07). La validación no lo admitía (`<raíz>Id` no es un campo declarado de la hija): `crossrefs.js`
  lo acepta ahora en un `exclude` plano de una SALIDA cuya entidad es hija (`ownerRootIdOf`), y lo sigue rechazando en
  una entrada o sobre la raíz; en `test/child-parent-id.test.js`, falsado, y en `docs/dsl/use-cases.md` § exclude.
- **G49** (hecho): `derivePatchNotNull` busca el homónimo obligatorio en la HIJA cuyo `<hija>Id` va en la ruta del PATCH.
- Los dos, con `test/child-parent-id.test.js` (falsado) y dos operaciones nuevas en el sujeto `inbox-child-deadline`
  (`getVerificationCode`, la hija suelta; `changeCodeEmail`, el PATCH de la hija). Compilados en los cuatro sobre el par,
  conduit, inspection-reports y el sujeto; `typecheck-all` de spring, nest y dotnet en verde sobre el corpus.

- **G50** (hecho): una llamada cuyas activaciones declaran todas `onFailure: degrade` (y ningún need) devuelve su desenlace
  (`CallOutcome`: aplicado, no disponible, rechazado; neutral en `gen/call-outcome.js`): el resultado lo lleva como primer
  componente con tres fábricas, y sin cuerpo la llamada devuelve el desenlace a secas en vez de void. Build escribe el
  fallback entero (no disponible) y el 4xx devuelve el rechazado sin delegar; lo que el diseño pide con cada uno va en la
  nota del handler. Sujetos `stock-degrade` y `vault-degrade` (ninguna fixture tenía una activación degradada), paridad en
  `keel-go/test/call-outcome-parity.test.js` (falsada), compilados en los cuatro (y probados en Go).

- **G51** (hecho): el bean de cada `RestClient` saliente de keel-spring sale del `RestClient.Builder` de Boot (los
  conversores con el `JsonMapper` de la aplicación, el mismo contrato del cable que la entrada) y `spring-boot-restclient`
  va en `main` cuando hay clientes HTTP. Prueba en `keel-spring/test/dependencies.test.js`; compilado sobre
  stock-reservation, catalog-extended, asset-vault y stock-degrade, y la app de asset-vault arrancada (`telemetry-check`).

- **G52** (hecho): el error que exige la clave por cabecera (`IDEMPOTENCY_KEY_REQUIRED`, `KEY_REQUIRED` o
  `MISSING_IDEMPOTENCY_KEY`, declarado en la operación; neutral en `gen/idempotency-key.js`, que comparte la expresión con
  `OBL-IDEM-KEY-REQUIRED`) lo hace cumplir el BORDE del lote con clave, síncrono y asíncrono, antes de leer el cuerpo (su
  handler ve un elemento), y la nota del handler de una operación normal manda rechazar con él en vez de «no rechaces».
  Sin el error declarado nada cambia. Sujeto `catalog-key-required`, paridad en `keel-go/test/key-required-parity.test.js`
  (falsada), `test/idempotency-key.test.js` en keel-core, y las cuatro redes de tipos en verde (go-check 284/284).

- **G53** (hecho, sin tocar el DSL): un barrido con `schedule` y endpoint, sin entrada ni salida, tiene sobre el cronómetro
  un DISPARO MANUAL. El endpoint no despacha la operación: adelanta su recurrente con la sentencia `trigger` de keel-core,
  que no toca una fila arrendada, aparcada ni ya vencida, despierta al sondeador y responde en el acto. Así el disparo es
  asíncrono, no se solapa nunca con un tick (el mismo arriendo, también entre réplicas) y no arranca una segunda pasada.
  No es una decisión que el diseño pueda tomar de otra forma: un disparo síncrono o sin exclusión no tiene uso legítimo, y
  el barrido que devuelve algo sigue despachándose. Lo neutral en `gen/timer-plan.js` (`manualTriggers`,
  `manualTriggerNote`) y `gen/timer-store.js` (`trigger`, `KEEL_TIMER_DOCUMENT.triggerFilter`); en keel-go, el puerto
  `domain.ScheduleTrigger` por las Dependencies, porque la API no ve el cronómetro (`src/scaffold/schedule-trigger.js`).
  Sujetos `dispatch-manual-trigger[-mongo]`, paridad en `keel-go/test/manual-trigger-parity.test.js` (falsada),
  `timer-sql-check` con `--sabotage=trigger-steals-lease`, y documentado en `docs/dsl/use-cases.md` § `schedule`.

- **G54** (hecho, las dos mitades). keel-dotnet: el `Save` de una raíz relee el grafo con una consulta RASTREADA, y si
  la misma petición ya lo había cargado EF devolvía esas instancias con los valores de entonces y comparaba contra ellos;
  un campo que vuelve a su valor viejo no se escribía y se perdía lo que otra escritura confirmó entretanto. Antes de
  releer, `ForgetTracked` suelta del rastreador la raíz y su grafo SIN cambios pendientes (no `ChangeTracker.Clear()`, que
  soltaría lo añadido y aún sin guardar). Prueba `keel-dotnet/test/save-tracked.test.js` (falsada) y la sonda
  `_GuardarDosVecesEnUnaPeticionNoPierdeLoConfirmadoEntretanto` de `db-check`, con `--sabotage=save-stale-tracked`. Los
  otros tres no lo sufren: no tienen un rastreador que sobreviva al guardado. Y el agujero de la puerta: `audit` daba
  por «ampliado» cualquier archivo ampliable que conservara todas sus líneas; ahora además cada línea añadida tiene que
  caer a nivel de MIEMBRO (fuera de todo bloque o dentro del de un tipo), y una dentro del cuerpo de un método de build
  lo reforma (`extendsAtMemberLevel` en `keel-spring/src/lib/corrida-metrics.js`, con su prueba falsada). Medido sobre
  las cuatro corridas room-bookings: el `RoomRepository.cs` de dotnet pasa a reformado; los puertos y adaptadores que
  se ampliaron siguen ampliados.

- **G55** (hecho): la lectura acotada (`ownership`/`scoping` `reads`) de una HIJA del agregado. Las cuatro notas
  mandaban a un `loadScoped` de la hija, que no existe porque no es raíz, y decían que el adaptador filtraba. Ahora la
  hija se carga por el puerto de su raíz con `findBy<Hija>Id`, el buscador que ya traían los plazos de G46 y que ahora
  emiten también para esto, y el handler compara el campo de la hija con `admits` del scope, respondiendo según
  `readMiss`. Es una sola fila: no hay total que se desvíe. Un listado acotado de una hija, o un camino a otra raíz,
  lo rechaza la frontera neutral con su motivo. Lo neutral en `gen/read-scope.js` (`childScopedRead`,
  `childScopedOwners` y la nota); sujetos `inbox-child-scoped[-mongo]`, `keel-core/test/child-read-scope.test.js` y
  la paridad `keel-go/test/child-read-scope-parity.test.js`, las dos falsadas.

### La corrida de control de keel-go (room-bookings 0.3.0, 2026-12-07)

room-bookings evolucionó a 0.3.0 con `dependencies` (13/13 de `--ready`, `keel-go check` sin avisos) y la corrida de go
arrancó desde un `build` limpio. El agente de código paró en la fase 1 con tres bloqueos, los tres del generador:

- **G56** (hecho): un 4xx que significa «ya estaba hecho» (el 404 al anular un evento ya anulado). El diseño lo decía
  solo en prosa (el `contract` de `cancelEvent` y el `degradedTo`) porque el DSL no tenía dónde, y el adaptador sellado
  de los cuatro lo devolvía como rechazado (FL-CAL-003 habría caído). Ahora `appliedOn: [404]` en la llamada (DSL 2.33,
  aditivo; `CHK-HTTP-APPLIED-ON-UNUSABLE` si la llamada declara `response` o no devuelve su desenlace), y la rama del
  cliente-error devuelve el aplicado antes del rechazado (`appliedStatuses` de `gen/call-outcome.js`). Sujeto
  `vault-degrade` con `appliedOn: [404]`; la paridad `keel-go/test/call-outcome-parity.test.js`, falsada.
- **G57** (hecho): efecto colateral de G52. La prueba emitida de la API elegía como sujeto del cuerpo malformado y del
  413 el lote que exige la clave en su borde, que responde el error de la clave antes de leer el cuerpo: `go test` en
  rojo. `api-cases.js` lo excluye (`edgeRequiresKey`); el sujeto `catalog-key-required` pone el lote primero, como
  room-bookings, y lo mide `keel-core/test/key-required-api-cases.test.js`, falsado.
- **G58** (hecho, 2026-12-07): el reloj inyectable solo llegaba a las operaciones que salen de un estado con plazo.
  `createBooking`/`changeBooking` comparan con «el instante de la petición» (`BOOKING_IN_PAST`, `BOOKING_TOO_FAR_AHEAD`)
  y `retireRoom` y el barrido también lo usan, así que el agente escribía `time.Now()`. Es solo de keel-go: los agentes
  de los otros tres se inyectaron el reloj por su contenedor, y en Go el cableado de `use_cases.go` es de build. Ahora,
  con reloj en el proyecto, lo reciben todos los handlers, como los parámetros; `test/handler-clock.test.js`, falsado.

- **G59** (hecho, 2026-12-07): `build --refresh` dejaba las versiones nuevas de los conflictos (`.go`) en
  `build/keel-refresh/`, DENTRO del módulo de Go: `go build ./...` y `score-scenarios.sh` fallaban mientras existían, y el
  orquestador las sacó del módulo a mano. Ahora el directorio lleva su propio `go.mod` (`refreshFence` neutral de
  `materializeProject`, `REFRESH_FENCE` de keel-go) y es otro módulo; medido con Go real y en
  `test/generated-propagation.test.js`, falsado.

Con el refresh (v0.3.1) la corrida terminó **28/28**, huella 19, 0 sellados cambiados y `audit` 0 sin declarar
(`docs/corridas/2026-12-07-room-bookings-go.md`). G47, G48, G53 y los demás arreglos del inc. 7 no volvieron a salir.

**Para retomar:** los huecos del inc. 7 (G45 a G59) están arreglados. Siguiente: los designGaps del DSL.

### Los designGaps del DSL que se repiten

- **`subscription-business-rejection`** (hecho, 2026-12-07): la suscripción de notifications decía en prosa que un rechazo
  de negocio no gasta reintentos, y build reintentaba el «no existe» por la heurística de la carrera de orden
  (`retriesMissingTarget`, `gen/dead-letter.js`). Ahora `onFailure.retryNotFound: true | false` (DSL 2.33, aditivo) manda
  sobre la heurística en los cuatro generadores (todos leen `missingTargetRetryDestinations`), con
  `CHK-MSG-RETRY-NOT-FOUND-UNDECIDED` (decisión sin tomar, solo donde cambia el código: retry, guarda y un 404 de la
  operación) y `CHK-MSG-RETRY-NOT-FOUND-UNUSABLE`. Las cuatro fixtures que lo disparaban declaran lo que ya hacía la
  heurística (`true`): `corpus-snapshot` dio 0 diferencias. notifications (keel-registry, 0.4.1) declara `false`.
- **`subscription-identity-resolution`** (hecho, 2026-12-07): por HTTP la identidad de notifications es el cliente máquina
  (`callerIdentity.from.source: serviceClient`), y por el broker el emisor escribe su nombre en `metadata.source`; que
  resuelve si es un `serviceClient` con el scope de la operación solo lo decía `trustedPublishers`, y la nota de build
  decía «1:1 contra la clave natural» de un recurso que no existe. Los dos agentes copiaron la lista a mano. Ahora
  `identity.resolvesTo: serviceClient` (DSL 2.33, aditivo, excluyente con `resolvedBy`): los admitidos los deriva
  `gen/subscription-publishers.js` (los clientes con los scopes de la regla de la operación, o de `access.default`) y la
  nota del listener de los cuatro los nombra. `CHK-MSG-IDENTITY-SERVICE-CLIENT-UNDECLARED` y `-NONE`; paridad en
  `keel-go/test/subscription-publishers-parity.test.js`, falsada. notifications (keel-registry, 0.4.1) lo declara.
- **`templating-marker-grammar`** (hecho, 2026-12-07): la gramática de las plantillas de notifications (solo `{{nombre}}`,
  espacios U+0020, una pasada, sin bloques, lo mal formado como texto al renderizar) solo estaba en prosa, y el
  renderizador de build era Handlebars, que lee otra; los dos agentes escribieron su motor. Ahora `mail.templating.syntax:
  markers` (DSL 2.33, aditivo): la gramática cerrada y su referencia en `gen/template-markers.js` (casos `TM-*`), y build
  genera `MarkerTemplateRenderer` entero en los cuatro, sin Handlebars ni raymond, con `markers(source)` en el puerto.
  Medido con `mail-check` de keel-spring y keel-dotnet, `test/template-markers.test.js` de keel-nest y `renderer_test.go`
  en `go-check`, y falsado con tres sabotajes en los cuatro. notifications (keel-registry, 0.4.1) lo declara.

Con esto los tres designGaps repetidos del DSL están cerrados.

**Corrida de control** (notifications 0.4.1 con keel-spring, `docs/corridas/2026-12-07-notifications-spring.md`): 86/86,
huella 35, sin designGaps. Los marcadores y el 404 de la suscripción ya no los escribe el agente; la lista de emisores la
sigue copiando, ahora de la nota de build (G61: emitirla como dato). Y G60, el listado paginado de una hija por su raíz,
que dos corridas escribieron a mano.

- **G61** (hecho, 2026-12-07): con `resolvesTo: serviceClient` la lista de emisores va como DATO junto al mensaje (Java y TS
  `ADMITTED_PUBLISHERS` + `admitsPublisher`, C# `AdmittedPublishers` + `AdmitsPublisher`, Go `Admits<Mensaje>Publisher`) y la
  nota la nombra. Sujeto `mailer-service-client` (`keel-core/test/helpers/publisher-designs.js`), compilado por los cuatro;
  paridad en `keel-go/test/subscription-publishers-parity.test.js`, falsada.

- **G60** (hecho, alcance A, 2026-12-07): la página de las hijas de una raíz por su id, sin filtros. `gen/child-pages.js`
  decide qué query la usa (paginada, salida una hija hoja, sin `filter` ni `search`) y el puerto de la raíz gana
  `list<Relación>(<raíz>Id, pageable)` en los cuatro y en las dos ramas, con el orden del Pageable y el desempate por id.
  Sujetos `mailer-child-page[-mongo]`, paridad en `keel-go/test/child-page-parity.test.js` (falsada) y el compilador real
  de los cuatro. **Red en vivo** (2026-12-07): CL-1 a CL-4 (solo las de su raíz, el orden del diseño con desempate, el
  total, la página vacía) contra PostgreSQL, MySQL y MongoDB en los cuatro, por el adaptador emitido: `finder-check` en
  keel-spring y `db-check`/`doc-check` en los otros tres (`scripts/lib/child-page-probes.js`). Falsada con
  `child-page-root` (caen las cuatro) y `child-page-order` (cae CL-2), exactos en los cuatro y los tres motores. CL-3 mide
  el tamaño de la última página y no su contenido: con el orden ignorado su contenido depende de los uuid, y el sabotaje
  caía o no por azar. Fuera: los filtros sobre una hija (B).

**Corrida de control de G60 y G61** (notifications 0.4.1 con keel-spring,
`docs/corridas/2026-12-07-notifications-spring-control.md`): 40/40, huella 33, `audit` sin reformados ni candidatos,
sin designGaps ni huecos del generador. El agente pide la página con `listVersions` sin tocar el repositorio de la raíz
y el listener lee `admitsPublisher`: los dos cerrados. La matriz cuenta 40 y no 86 porque el agente escribió un `@Test`
por flujo; las aserciones son las mismas (514 frente a 521).

**Control en keel-nest** (`docs/corridas/2026-12-08-notifications-nest-control.md`): 40/40 tras un ciclo, huella 34. G61
cerrado; G60 lo usa, pero el agente reformó el `listVersions` de build para cargar las `variables` de la versión:

- **G62** (hecho, 2026-12-08): la página de las hijas no cargaba las colecciones de la hija (aquí, la lista de value
  objects `variables` en su tabla) en keel-nest, keel-dotnet y keel-go; keel-spring sí, porque la carga perezosa ocurre
  dentro de la transacción del adaptador. Ahora la hija viene con lo suyo: `relations` de `relationsTree` en keel-nest, los
  `Include` de `includePaths` en keel-dotnet y en keel-go `page<Hija>` lee los estados y aplica las cargas de
  `query<Hija>ByParent` antes de rehidratar. La hija del sujeto `mailer-child-page[-mongo]` lleva la lista `examples`, y
  CL-5 (`childPageLists` de keel-core) lo mide en los cuatro y los tres motores; `--sabotage=child-page-lists` cae en
  exactamente CL-5 en keel-nest, keel-dotnet y keel-go (en keel-spring no hay carga que quitar), y `child-page-root` en los
  cinco casos.
- **G63** (hecho, 2026-12-08, keel-nest): lo destapó el sujeto nuevo. Con una lista en una hija de vuelta sintética
  (anulable), TypeORM insertaba la hija antes que su raíz y la FK fallaba: ordena primero por las relaciones NO anulables,
  y la del elemento lo es. La relación del elemento con un dueño que no es raíz va anulable (la columna sigue NOT NULL: es
  la clave primaria). En notifications no se veía porque la versión declara su vuelta a la plantilla.

**Control en keel-dotnet** (`docs/corridas/2026-12-08-notifications-dotnet-control.md`): 40/40, huella 33, `audit` sin
reformados ni candidatos. G60, G61 y G62 cerrados: nadie tocó el `ListVersions` de build. Un designGap que no es del diseño:

- **G64** (hecho, 2026-12-08): `sweep.<operación>.batch-size` es el lote del RESCATE cuando el único reclamo de build en
  esa operación es el rescate, pero su clave y su comentario no lo decían; el agente lo leyó como el lote del barrido
  entero y reportó una contradicción con el «hasta 200 queued» del diseño (que es otra lectura, la de la cola). Ahora el
  comentario lo escribe `sweepBatchComment` de keel-core para los cuatro: qué reclamos acota (la cola, el rescate o los dos)
  y que no acota lo que el handler lea por su cuenta. El `sweep.yaml` de keel-nest, keel-dotnet y keel-go sigue siendo el
  mismo byte a byte (sus `claim.test.js`).

**Control en keel-go** (`docs/corridas/2026-12-08-notifications-go-control.md`): 40/40, huella 33, sin designGaps ni huecos
del generador. G60, G61 y G62 cerrados. `audit` marca dos reformados en los `_queries.go` de `postgres`, pero lo único que
falta de build es el comentario guía que el agente recortó, no código.

Con esto los cuatro controles de notifications 0.4.1 están hechos: 40/40 en los cuatro, huellas de 33 a 34, y los huecos
que destaparon (G62, G63, G64) arreglados.

**Para retomar:** lo opcional: el alcance B de G60 (filtros sobre una hija), si `audit` debe tratar un comentario de build
recortado como reformado, y el cierre del plan.
