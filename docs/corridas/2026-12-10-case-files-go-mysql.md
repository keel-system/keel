# Sonda `case-files`: la lectura acotada (go-mysql)

| Etiqueta | Valor |
|---|---|
| Papel | primera tanda de la sonda corta de la lectura acotada (DSL 2.27: `scoping.reads`, `readMiss: not-found`, rol exento, alta acotada) |
| Generador | `keel-go@0.3.0` en `52411246` |
| Modelo del agente | `claude-sonnet-5-5` |
| Matriz final | 13/13 OK |
| Huella del agente | 7 reescritos de 184; `audit` sin nada sin declarar |
| Clasificación de la huella | 6 TODO · 1 consulta · 0 generador en el código (tres notas mal redactadas) · 0 diseño · 0 puerta |
| Tokens (salida / entrada+caché) | 19 k / 1054 k, 15 turnos; unos 6 min de pared |
| Sandbox | small (2 CPU, 4 GB) |

Lote `case-files-20261210-1123`. Clasificado por `corrida-classifier`.

## Lo que vio el clasificador

- La lectura acotada, bien en los cuatro: el ADAPTADOR acota la ficha (`loadScoped` y `admittedOrMiss` con el mismo predicado) y el listado con su total, con el salto `CaseFile.office → Office.code` como subconsulta `IN`. El handler solo pasa el scope que estampa el borde. La ficha ajena y la inexistente dan el mismo 404 `CASE_NOT_FOUND` por el mismo camino. Sin el claim, la página queda vacía (`1 = 0`, `cb.disjunction()`, `Contains` sobre la lista vacía), nunca «sin filtro». El alta acotada usa `callerScope.covers(office.code)` en el orden oficina → alcance → referencia.
- Las pruebas usan dos llamantes de verdad: la fila ajena la siembra `registry-admin` y la pide un `case-clerk` con `tokenWithScope`; sin valores, el usuario sale sin el atributo y el token, sin el claim.
- Candidatos del generador, todos en notas o comentarios, sin efecto en el código:
  - La nota del alcance de un comando termina con «En un listado, filtra por … con un finder acotado que escribes tú» (los cuatro: `services.js` de spring, nest y dotnet, y `caller-scope.js` de go). Con `scoping.reads` declarado contradice a DSL 2.27.
  - En keel-go, el comentario del campo `callerScope` de TODOS los handlers (`use-cases.js:98`) repite esa coletilla también en `getCase`/`listCases`, contra su nota de lectura acotada.
  - `finderNote` (`keel-core/gen/query-filters.js`) deja la enumeración vacía en un listado acotado sin `filter` («solo esos: .»), y en go nombra `msg.Pageable` donde la variable es `query`.
  - `infra/test-credentials.env` promete un cliente máquina `keel-scoped-resource` que nadie crea (`keel-core/gen/identity-provisioning.js:160-162`). Lo vio el agente de spring.
- Duración: 5-6 min de pared por corrida (`agent.start`/`agent.end`). La columna «Min» del triage (1-3) mide solo al orquestador, sin sus subagentes.
