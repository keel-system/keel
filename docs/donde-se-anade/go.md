# Dónde se añade cada cosa — keel-go

Receta completa de las filas de `CLAUDE.md` § Dónde se añade cada cosa cuya columna «detalle» es `go`. El índice de una línea por caso sigue en `CLAUDE.md`; el razonamiento, en `.claude/rules/go-generador.md`.

<a id="go-1"></a>
### Cambio en los campos OPCIONALES de un value object persistido

keel-go: `voColumns` de `src/scaffold/repositories.js` (el subcampo opcional viaja como puntero) y `unmeasuredShapes` de `src/lib/supported-features.js` (solo rechaza el value object opcional sin ningún campo obligatorio). Los cuatro juzgan la PRESENCIA de un value object opcional por un campo obligatorio suyo. Sujetos: `keel-core/test/helpers/optional-vo-designs.js`, en `db-check`/`doc-check` de keel-nest, keel-dotnet y keel-go y en `compile-check` de keel-spring; las muestras de las redes alternan un value object con los opcionales llenos y otro vacíos. En keel-go, `--sabotage=vo-optional-empty|vo-presence`. Nació del diseño notifications v0.4.0 (2026-12-03); de paso salió G24: dos value objects obligatorios en una entidad no compilaban en keel-go

<a id="go-2"></a>
### Un mecanismo nuevo en la matriz de paridad de keel-go, o una celda que cambia de estado

Fila o celda en `keel-go/src/lib/engine-support.js` + `test/parity.test.js` + `test/engine-support.test.js` (`FALSIFIED_BY` nombra los sabotajes de db-check y doc-check); después `npm run matrix --workspace packages/keel-go`. Una celda pasa a `verificado` solo con la red que la ejecuta, y a `falsified: true` solo con el sabotaje medido

<a id="go-3"></a>
### Cambio en la FRONTERA de keel-go (algo que empieza o deja de rechazarse)

`keel-go/src/lib/supported-features.js` + su fila en `keel-go/README.md` § La frontera + `test/supported-features.test.js`. Si deja de rechazarse: una fixture que lo declare o un parche en `UNCOVERED_BRANCHES` (`test/helpers/workspace.js`, que recorren `uncovered-branches.test.js`, `go-syntax` y `go-check`) y lo emitido EJECUTADO
