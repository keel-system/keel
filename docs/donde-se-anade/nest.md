# Dónde se añade cada cosa — keel-nest

Receta completa de las filas de `CLAUDE.md` § Dónde se añade cada cosa cuya columna «detalle» es `nest`. El índice de una línea por caso sigue en `CLAUDE.md`; el razonamiento, en `.claude/rules/nest-generador.md`.

<a id="nest-1"></a>
### Cambio en la FRONTERA de keel-nest (algo que empieza o deja de rechazarse)

`keel-nest/src/lib/supported-features.js` + `test/supported-features.test.js`. Si deja de rechazarse: una fixture que lo declare o una silueta en `DERIVED_SILHOUETTES` (`test/helpers/workspace.js`, que la recorren `ts-syntax` y `ts-check`) y lo emitido EJECUTADO. Si tampoco tiene forma en keel-spring, la pregunta es NEUTRAL en `keel-core/gen` (como `outbound-params.js`) y la rechazan los dos con el mismo mensaje

<a id="nest-2"></a>
### Un mecanismo nuevo en la matriz de paridad de keel-nest

Fila en `keel-nest/src/lib/engine-support.js` con sus celdas Y su bloque `parity` (marcadores por rama, acotables a un archivo con `<ruta>::<texto>`; `absent` en una celda degradada) + `test/parity.test.js` + `test/engine-support.test.js`; después `npm run matrix --workspace packages/keel-nest`
