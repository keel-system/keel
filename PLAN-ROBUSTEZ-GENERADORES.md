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

**Para retomar:** inc. 1 cerrado salvo el commit (pendiente de que el usuario lo pida). Siguiente: inc. 2, la matriz
de formas en keel-core.

### Inc. 2 a 6 — pendientes
