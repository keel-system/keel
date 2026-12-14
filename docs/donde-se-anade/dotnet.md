# Dónde se añade cada cosa — keel-dotnet

Receta completa de las filas de `CLAUDE.md` § Dónde se añade cada cosa cuya columna «detalle» es `dotnet`. El índice de una línea por caso sigue en `CLAUDE.md`; el razonamiento, en `.claude/rules/dotnet-generador.md`.

<a id="dotnet-1"></a>
### Cambio en el SAVE de keel-dotnet cuando la petición ya cargó el agregado (la relectura rastreada)

`ForgetTracked` de `keel-dotnet/src/scaffold/repositories.js` (`FORGET_TRACKED`): antes de releer el grafo, suelta del rastreador la raíz y su grafo SIN cambios pendientes; nunca `ChangeTracker.Clear()`, que soltaría lo añadido y aún sin guardar + `keel-dotnet/test/save-tracked.test.js`; la sonda `_GuardarDosVecesEnUnaPeticionNoPierdeLoConfirmadoEntretanto` de `scripts/lib/db-probes.js` (`trackedProbeMember`: un texto obligatorio de la raíz que no es clave) en `db-check`, con `--sabotage=save-stale-tracked`. Sin el arreglo, EF devolvía la fila del primer guardado y un campo que volvía a su valor viejo no se escribía. G54 de la corrida room-bookings-dotnet (2026-12-06)

<a id="dotnet-2"></a>
### Un mecanismo nuevo en la matriz de paridad de keel-dotnet, o una celda que cambia de estado

Fila o celda en `keel-dotnet/src/lib/engine-support.js` (la misma forma que la de keel-nest; los marcadores llevan la ruta del proyecto de cada rama, que se llama distinto) + `test/parity.test.js` + `test/engine-support.test.js`; después `npm run matrix --workspace packages/keel-dotnet`. Una celda pasa a `verificado` solo con la red que la ejecuta, y a `falsified: true` solo con el sabotaje medido
