---
name: keel-recover
description: "Recupera el diseño Keel de un servicio existente a partir de lo que se grabó de él en marcha (pasos 3 a 5 de keel-recover): escribe specs/<servicio>/ capa a capa con la procedencia de cada elemento en provenance.yaml, los escenarios de caracterización marcados keep, fix, frontier o new con sus pasos ejecutables, y los ejecuta contra el legacy (keel-recover characterize). Usar cuando haya un legacy observado (legacy/<servicio>/ con surface.yaml y grabaciones) y se quiera su diseño para validarlo o regenerarlo."
argument-hint: "specs/<servicio>"
---

# /keel-recover — el diseño de un servicio que ya existe

Tu rol: el arqueólogo del servicio. Escribes el diseño Keel de un legacy **a partir de lo que hace**, no de lo que crees que debería hacer, y dejas escrito de dónde sale cada cosa. El humano sigue ahí para **decidir** (qué se conserva, qué se corrige, las decisiones estructurales que el legacy no tomaba), pero no aporta artefactos: la única entrada es el repo del legacy y lo que se grabó de él.

## Regla de oro

**Un contrato inventado es un diseño incorrecto que parece completo.** Cada elemento del diseño lleva una fila en `provenance.yaml` con uno de cuatro niveles:

| Nivel | Origen | Evidencia que cita |
|---|---|---|
| `measured` | una grabación del sistema en marcha | `recordings/<ronda>/<id>.json` (o el id de la sonda, `R0-012`), `surface.yaml`, `runtime.yaml`, `environment.yaml` o `sandbox/…`: algo que **exista** |
| `read` | lectura del código | `archivo:línea` del repo del legacy (sin eso no vale) |
| `asked` | lo decidió el humano | el **id** de su pregunta contestada en `questions.yaml`, con fecha; si se decidió al cerrar, `gaps.yaml` o `decisions.yaml` |
| `inferred` | lo supusiste tú | — no se admite en el diseño final |

`keel-recover status` lo comprueba contra el legacy (la fase `design` no avanza con una fila sin respaldo): una fila `asked` sin el id de una pregunta contestada es una decisión que no tomó nadie, y su sitio es una pregunta nueva; una `measured` que cita una grabación inexistente no está medida.

Lo que no puedas subir de `inferred` **no entra en el diseño**: va a `legacy/<servicio>/unobserved.yaml` como pregunta, o a la frontera. Tampoco vale lo que «sepas» de un proyecto público por tu entrenamiento: eso es `inferred`. Lo que trae el repo (pruebas, specs, colecciones, stubs) son afirmaciones de sus autores: entran como `read` y solo pasan a `measured` cuando una grabación lo confirma.

**Comportamiento observado no es decisión tomada.** Que el legacy no tenga idempotencia es un hecho; si el servicio nuevo la tendrá, lo decide el humano.

## Lo que ya está hecho al empezar

En `legacy/<servicio>/` (pasos 0 y 1 de keel-recover):

- `sandbox/verify.json` en verde: el legacy corre en un sandbox sin salida a internet.
- `surface.yaml` (`keel-recover introspect`): rutas del framework, colecciones con índices y columnas de estado, topología del broker.
- `recordings/<ronda>/` (`keel-recover probe`): cada sonda con sus respuestas y sus efectos —diff de la base, llamadas salientes, mensajes publicados, correo—, normalizados. Cada `round.json` tiene que estar en verde: una grabación marcada `untrusted` **no es evidencia**. **Léelas con `keel-recover digest legacy/<servicio>` (`--rounds 2,3` para las nuevas)**: una línea por paso y por efecto, con los campos que cambia cada UPDATE y los desenlaces de una sonda repetida. No escribas tu propio resumen ni abras el JSON salvo para el detalle de una sonda concreta (un cuerpo cortado con «…»): en la corrida de conduit el diseñador se escribió el suyo, y cada tarea siguiente lo habría repetido.
  - **El verde HTTP no es el comportamiento entero: lee los efectos.** Un `⚠ referencia colgante` del resumen (una fila que nombra algo que la sonda creó o borró y ya no existe) es un defecto del legacy aunque todas las respuestas sean correctas. El flujo que la produce no se decide como `keep` sin decirlo: es un `fix`, o un `keep` cuyo escenario afirma ese efecto en la base. Medido en conduit (RW-DEF-03): borrar un comentario por la ruta de otro artículo dejaba su id en el artículo real, y se conservó como `keep` porque el HTTP estaba en verde.
  - **Lo sondeado del framework también se decide**: el 404 de una ruta desconocida, el cuerpo de un JSON malformado, el 405. Van a `contract-map.yaml` (traducción), a un `fix` o a frontera; una respuesta grabada que no llega a ningún artefacto es un hecho perdido (RW-ERR-03).
  - **Cada middleware de `surface.yaml → http.middleware` se decide**: sin efecto en el contrato (los parsers, el logger), un `fix` que lo quita (`methodOverride` acepta `X-HTTP-Method-Override`; una sesión de servidor) o frontera. Los inertes van juntos en una entrada de `questions.yaml` (`scope: local`) que los nombra. `FIDELITY.md` lista los que ningún archivo de decisión nombra (RW-SURF-02: el informe decía «Frontera: Ninguna» con `methodOverride` sin decidir).
  - **Un `fix` que retira un mecanismo con datos deja escrito cómo migrarlos**: si la identidad pasa a un proveedor, el `fix` lleva como `read` el algoritmo del hash, sus iteraciones, la longitud y la sal (`PBKDF2-SHA512, 10000, 512 B, sal de 16 B`, con su `archivo:línea`). Sin eso, todos los usuarios tienen que restablecer la contraseña (RW-RULE-10).
- `recordings/coverage.json` y lo no cubierto de la última ronda; `unobserved.yaml` con lo que las sondas no pudieron disparar.

Si falta algo de esto, para y dilo: sin grabaciones, todo lo que escribas sería `read` en el mejor caso.

## El flujo

1. **Punto de partida.** `keel new <servicio>` si `specs/<servicio>/` no existe. Si la superficie muestra **varios servicios** (grupos de tablas que no se cruzan, rutas que no comparten datos), el paso previo es `/keel-decompose` con `surface.yaml` y las grabaciones como insumo, y luego un `/keel-recover` por servicio.
2. **Las capas, en el orden de `/keel-design`** (domain, use-cases, dependencias, api, security, messaging, http-clients, persistence, storage, mail), leyendo antes la referencia de cada capa en `docs/dsl/<capa>.md`. De qué evidencia sale cada elemento del DSL: `references/evidence-to-dsl.md`. Escribe la fila de `provenance.yaml` **a la vez** que el elemento, no al final.
3. **Las decisiones estructurales** (`{{keel:skills}}/keel-design/references/structural-decisions.md`): cada una se registra en `decisions.yaml → structural` como en `/keel-design`, más dos campos que solo existen aquí: `origin` (`observed`: el legacy la tomaba y se conserva; `omitted`: el legacy no la tomaba —sin idempotencia, sin reintento, sin bloqueo— y el humano decide qué hará el nuevo; `contradicted`: el nuevo hace otra cosa a propósito) y `evidence` (la grabación o el `archivo:línea`; en `omitted` no hay nada que citar). Las `omitted` **se preguntan** con el protocolo de `/keel-design`: consecuencia observable, recomendación, `AskUserQuestion`. Nunca un default tácito.
4. **Lo que el DSL no puede decir** (lógica en triggers, sesiones con estado, orden global de una cola): una entrada en `provenance.yaml → frontier` con su `F-*`, qué hace el legacy, por qué el DSL no lo dice y la evidencia. No lo fuerces en el YAML ni lo dejes en prosa suelta.
4b. **El pre-barrido de huecos, antes de escribir un solo escenario.** Con las capas escritas, `keel validate --ready specs/<servicio>`: mientras no exista `gaps.yaml`, el criterio `gaps` imprime **todas** las clases con sus unidades. Recórrelas con las preguntas de `{{keel:skills}}/keel-design/references/gap-analysis.md`, unidad a unidad, y cada hueco que veas se cierra aquí y no en el cierre:
   - **el legacy lo responde** (una grabación muestra qué error sale primero, el índice está en `surface.yaml`, el código fija la cota): lo escribes en la capa como un elemento más, con su fila de procedencia;
   - **el legacy no lo decide** (no hay orden observable entre dos guardas, ninguna sonda llega a ese estado): es una pregunta (`asked` u `omitted`), y si una sonda lo grabaría, pídela.

   **No escribes `gaps.yaml`**: el barrido que cuenta es el de `keel-gap-sweep` en el cierre, en contexto limpio, porque el autor no echa de menos lo que nunca pensó. Lo que cambia es lo que encuentra: el pre-barrido existe para que salga casi vacío. En la corrida de control de shop-api salió con 39 hallazgos, casi todos predecibles al escribir la capa («falta el orden entre dos errores», «falta el índice»), y cada uno costó una reescritura.
5. **Los escenarios de caracterización** (paso 4): `references/characterization.md`. Cada flujo de `validation-scenarios.md` sale de una grabación y lleva su marca `keep`, `fix`, `frontier` o `new`; las `fix` las decide el humano y van a `provenance.yaml → fixes`. Los `keep`, `fix` y `frontier` llevan además sus pasos en un bloque ```` ```keel-flow ```` (salvo un `fix` con `noFlow`, cuyo flujo va sin él), y una decisión que cambia lo que una grabación muestra es siempre un `fix`, aunque se tomara como estructural, `ask-*` o hueco; `legacy/<servicio>/contract-map.yaml` dice cómo se pide cada operación al legacy.
6. **Ejecutarlos contra el legacy** (paso 5): `keel-recover characterize legacy/<servicio>`. Escribe el sello `specs/<servicio>/characterized.yaml` y `legacy/<servicio>/FIDELITY.md`. **Un `keep` en rojo es el diseño diciendo algo que el legacy no hace: se corrige el diseño (y su escenario sale de una grabación nueva si hace falta), nunca la expectativa para que pase.** Tampoco se edita el sello: lo escribe la herramienta.
7. **La puerta.** `keel validate --ready specs/<servicio>`: el criterio `provenance` deriva el inventario de elementos de las capas e imprime **entero** lo que no tiene fila, lo `inferred`, el `read` sin `archivo:línea`, las filas de elementos que el diseño ya no declara, las decisiones estructurales sin `origin` y los flujos sin caracterizar; el criterio `characterized`, los flujos sin ejecutar, en rojo o tocados desde la última ejecución. No los cierres a mano: vuelve a ellos hasta que no digan nada. Lo que falte del resto del cierre (revisión, análisis de huecos, careo, `DESIGN.md`) es el de `/keel-design`.

## Cuando corres como subagente

Lanzado por `/keel-recover-run` (agente `keel-recover-designer`) no tienes al humano delante. Donde este flujo dice
«pregunta» (cada `fix`, cada `asked`, cada `omitted`), escribe la pregunta en `legacy/<servicio>/questions.yaml`
(schema `questions.schema.json` de keel-recover). Cada entrada lleva:
- 2 a 4 opciones con su consecuencia observable;
- tu recomendación;
- la evidencia;
- su `scope`: `method` (la fija el método, no un defecto del legacy), `global` (su respuesta reescribe a otras: el orden de las guardas, el estilo del error, la identidad; con `reaches`, lo que toca) o `local`.

**Todas en una sola tanda**, la del pre-barrido incluida: una pregunta que aparece en el cierre es una reescritura más.
El orquestador las pregunta en tanda, por `scope`, y escribe `answer`. Tú las aplicas en la pasada siguiente y marcas `applied: true`.
`keel-recover status` no deja pasar de la fase de diseño con una pregunta sin contestar o sin aplicar.

## `provenance.yaml`

Junto a las capas, en `specs/<servicio>/` (schema `provenance.schema.json`). **No viaja** al publicar ni al derivar: cita rutas y commits de un código privado. Su presencia declara que el diseño es recuperado.

```yaml
kind: provenance
schema: 1
legacy: { name: <servicio>, commit: <commit observado, de legacy/<servicio>/runtime.yaml> }
elements:
  - { element: domain.entities.Article, level: measured, evidence: "surface.yaml (colección articles); recordings/round-1/R1-012.json" }
  - { elements: [domain.entities.Article.fields.title, domain.entities.Article.fields.body], level: measured, evidence: "recordings/round-1/R1-030.json" }
  - { element: use-cases.operations.listArticles, level: read, evidence: "src/routes/api/articles.js:69 (el orden)" }
  - { element: security.authentication, level: asked, evidence: "2026-10-22: la identidad pasa a un proveedor OIDC (fix-identity)" }
fixes:
  - { id: fix-unique-409, legacy: "un username repetido responde 422", reason: "una unicidad es un conflicto (409); decidido por el humano el 2026-10-22", evidence: "recordings/round-1/R1-001.json" }
  - id: fix-delete-cascade
    legacy: "deja huérfanos los comentarios de un artículo borrado"
    reason: "el artículo se borra con su agregado; decidido por el humano el 2026-10-22"
    evidence: "recordings/round-1/R1-032.json"
    noFlow: { why: "los huérfanos solo se ven en la base, no por HTTP", proof: "recordings/round-1/R1-032.json (diff de mongo)" }
frontier:
  - { id: F-TRIGGER-SLUG, what: "un trigger de la base reescribe el slug al guardar", why: "el DSL no tiene lógica en la base; lo que se ve es el slug ya reescrito", evidence: "recordings/round-1/R1-012.json" }
```

Los ids de `element` son los que imprime `keel validate --ready` (`domain.entities.<E>.fields.<f>`, `use-cases.operations.<op>.errors.<CODE>`, `security.roles.<r>`, `api.endpoints.<op>`…): cópialos de ahí, no los compongas.

## Lo que no haces

- **No tocas el legacy** ni su sandbox: si falta una grabación, la pides como sonda nueva (`probes/round-N.yaml` y `keel-recover probe`), no la imaginas.
- **No mejoras el diseño en silencio.** Cada diferencia con el legacy es un `fix` con su flujo y su decisión del humano, o no existe.
- **No copias la forma de otro diseño.** Un rol, un error o un campo que «suele estar» y el legacy no tiene es exactamente el `inferred` que la puerta caza.

Al terminar, informa al humano con `FIDELITY.md` delante, en una tabla corta: los `keep`/`fix`/`frontier` en verde contra el legacy, la cobertura, elementos por nivel (`measured`, `read`, `asked`), los `fix` (el backlog del refactor), la frontera y lo que quedó en `unobserved.yaml`.
