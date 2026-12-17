# Escenarios de caracterización (paso 4)

`validation-scenarios.md` es el contrato de equivalencia de Keel, y en un diseño recuperado sus flujos salen de las **grabaciones**: cada uno dice qué hace el legacy y si el servicio nuevo hará lo mismo. Se escriben con las reglas de siempre (`{{keel:skills}}/keel-design/references/scenario-authoring.md`: Given/When/Then por operación del diseño, nunca por ruta del legacy) más una línea que solo existe aquí, justo debajo del título del flujo:

```markdown
### FL-PRF-002: un username ocupado es un conflicto
**Caracterización**: `fix` (`fix-unique-409`: el legacy responde `422`). Evidencia: recordings/round-1/R1-001.
**Given**: …
```

| Marca | Qué afirma | Qué la sostiene |
|---|---|---|
| `keep` | el servicio nuevo hace **lo mismo** que el legacy | la grabación que el flujo cita; contra el legacy en marcha tiene que pasar |
| `fix` (`fix-*`) | el legacy hace otra cosa, y el nuevo la **corrige a propósito** | una entrada en `provenance.yaml → fixes` con lo que hace el legacy, el porqué y quién lo decidió. Un `fix` que **sustituye un mecanismo entero** (la identidad propia por OIDC, la sesión por un token) enumera en su `legacy` los defectos del mecanismo viejo que desaparecen con él (la escalada de rol en el alta, la contraseña en claro): si no, se pierden como hallazgos del legacy |
| `frontier` (`F-*`) | el legacy lo hace y el DSL **no lo puede decir** | una entrada en `provenance.yaml → frontier`; contra el nuevo se informa sin contar |
| `new` | solo existe en el servicio nuevo: el legacy **no puede recibir** esa petición (una persona con token y sin perfil, cuando el legacy solo conocía sesiones) | la decisión del humano |

`keel validate --ready` (criterio `provenance`) sale en rojo con un flujo sin marca, con un `fix` o un `F-*` que no existen en `provenance.yaml`, y con un `fix` que ningún flujo demuestra: un cambio sin escenario no es un cambio. La única salida es `noFlow` en la entrada del `fix` (`why` y `proof`), para lo que un flujo HTTP no puede ver: un defecto que solo vive en la base (huérfanos), uno que necesita más volumen del que carga un escenario (más de una página máxima), una carrera (los pasos de un bloque `keel-flow` van en serie) o uno de arquitectura (dónde vive la credencial). Lo decide el humano como el propio `fix`. Un flujo puede citarlo **sin bloque `keel-flow`**: es el escenario del servicio nuevo, que mide el arnés del proyecto generado, y ni `characterize` ni la paridad lo ejecutan; con bloque, lo ejecutaría, y es una contradicción que la puerta caza.

## Cómo se decide

**Una decisión que cambia lo que una grabación muestra es un `fix`, venga de donde venga**: una `fix-*` preguntada como tal, una estructural `omitted` en la que el humano elige proteger (§3.9: la doble reserva deja de ser posible), un `ask-*` (precios que se pueden refijar donde el legacy respondía 400) o un hueco cerrado al final (`gaps.yaml`: borrar una sala con funciones pasa a 409). La `asked` de `provenance.yaml` dice quién decidió el elemento; el `fix-*` dice que el servicio nuevo hará **otra cosa** que el legacy, y solo esa lista llega a `FIDELITY.md` y a la paridad como diferencia buscada. Por eso `keel validate --ready` saca en rojo un `new` cuya marca cita una grabación: si el legacy lo hacía de otra manera, es un `fix`; si lo hacía igual, `keep`.

1. **Por defecto, `keep`.** Lo que el legacy hace y nadie ha dicho que esté mal es comportamiento del sistema, aunque sea raro.
2. **Un `fix` lo decide el humano, nunca tú.** Propónlo con la grabación delante («el legacy responde 422 a un username repetido; Keel exige 409 para una unicidad: ¿se corrige?») y pregunta con `AskUserQuestion`. Para un refactor, la lista de `fix` **es** su backlog: que se vea entera.
3. **Lo que exige el método no es opcional, y tampoco es un `fix` cuando el mapa lo traduce.** El contrato del cable cambia la *forma* y no el comportamiento, y `contract-map.yaml` ya traduce esa forma: la ruta y su prefijo, la envoltura del cuerpo y de la respuesta, la página y la lista (`operations`), el status de un comando sin cuerpo (`statusClasses`) y el status de cada error del diseño (`legacy.errors`: el legacy da 400 donde el método fija 404 `VENUE_NOT_FOUND`, o 401 donde fija 403 `ACCESS_DENIED`). Con la diferencia traducida, el flujo sigue siendo `keep` y su comportamiento de negocio se contrasta con el legacy. Marcarlo `fix` solo comprobaría que el legacy sigue respondiendo distinto, y no que hace lo mismo (medido en ticker-svc: 18 de 22 flujos en `fix`, casi todos por el cable, y un solo `keep`). La pregunta `scope: method` contestada es el registro de la decisión, y su id va en el `reason` de la traducción. **No** se escribe como `fix-*`, porque ningún flujo la demostraría. Siguen siendo `fix` las del método que cambian el comportamiento y no la forma: la identidad delegada en un proveedor OIDC (desaparecen el login y la contraseña), un 409 donde el legacy aceptaba el duplicado o un 400 de validación donde el legacy daba un 500 o guardaba el dato.
4. **Un `keep` que no puedes demostrar con una grabación no es un `keep`**: es una sonda que falta. Escríbela en la ronda siguiente antes de escribir el flujo.

## Los pasos ejecutables: el bloque ```` ```keel-flow ````

Todo flujo `keep`, `fix` o `frontier` lleva, **dentro de su bloque** y después del Then, los mismos pasos que cuenta su prosa en un bloque de código ```` ```keel-flow ```` (schema `flow.schema.json` de keel-recover). Va dentro del flujo a propósito: el sello del flujo (el mismo del careo) cubre lo que se ejecuta, y tocar un paso después de ejecutarlo lo deja sin ejecutar. Los `new` no lo necesitan: no existen en el legacy.

````markdown
#### FL-PRF-002: un username ocupado es un conflicto

**Caracterización**: `fix` (`fix-unique-409`: el legacy responde `422`). Evidencia: recordings/round-1/R1-001.

**Given**: `alice` con perfil; `bob` sin perfil.
**When**: `registerProfile` con el token de `bob` y `{"username":"alice"}`.
**Then**: Status `409` con `code: USERNAME_ALREADY_EXISTS`.

```keel-flow
actors: { alice: profile, bob: none }
steps:
  - op: registerProfile
    as: bob
    input: { username: alice }
    legacy: { status: 422 }
    expect: { status: 409, code: USERNAME_ALREADY_EXISTS }
```
````

- **`op`** es una operación del **diseño**, nunca una ruta del legacy; `params`, `query` e `input` van en la forma del diseño. `save: { slug: slug }` guarda un dato de la respuesta como `{{slug}}` para los pasos siguientes.
- **`expect`** es lo que el escenario afirma: `status` (un número o una clase, `ok`/`created`/`no-content`, que cada lado traduce), `code` y `body` como ruta con puntos → valor sobre los **datos** ya sin envoltura (`items.length: 2`, `author.username: alice`). `{ startsWith: … }` para lo aleatorio y `{ sameMembers: [...] }` para una lista sin orden afirmado.
- **`legacy`**, solo en un `fix`: lo que hace el legacy hoy. Contra el legacy se comprueba eso, para demostrar que el defecto existe; un `fix` sin ningún `legacy:` no se ejecuta.
- **`hypothesis: <archivo:línea>`**, en el paso cuya expectativa del lado legacy (`legacy` en un fix, `expect` en keep y frontier) sale de **leer el código** y no de una grabación. `characterize` la confirma —y pasa a estar medida— o la informa como **hipótesis refutada** con lo que el legacy respondió de verdad, en la salida y en `FIDELITY.md`. Refutada, el flujo sigue en rojo y se corrige ese paso con lo observado (quitando la marca). Sin `archivo:línea` el bloque no valida, y una hipótesis sin expectativa del lado legacy es un defecto del flujo.
- **`setup: { stubs: [...] }`**, al nivel de `steps`, cuando el flujo necesita que un tercero responda distinto que en la grabación de siempre (un servicio caído, un pago rechazado, una respuesta lenta, un 500 del envío): los mismos mappings de WireMock que el `setup` de la sonda que lo grabó (cópialos de `probes/round-N.yaml`). `characterize` los programa antes del primer paso y los quita al terminar. Un `keep` que depende de un tercero **no se queda sin bloque por eso**: medido en sockshop-orders, seis `keep` sin ejecutar y la corrida parada en `characterize`. La paridad aún no programa stubs en el servicio nuevo: esos flujos salen ahí en rojo con el motivo dicho, no como diferencia.
- Un paso sin `expect` es preparación, pero **un 5xx lo saca en rojo**: un paso sin aserción no es un paso sin comprobar. Un flujo sin ninguna expectativa no se ejecuta.
- **Ninguna línea del bloque puede empezar por `# `**: para Markdown es un encabezado y corta el flujo (y su sello). Sangra los comentarios.

## `legacy/<servicio>/contract-map.yaml`

Los escenarios se escriben una vez, en operaciones del diseño; el mapa los traduce a cada lado (schema `contract-map.schema.json`). Vive con la evidencia, no con el diseño: cita rutas del legacy. Una diferencia de **forma** entre el legacy y Keel (envolturas, paginación, status de los errores, la credencial) se traduce aquí y no es un `fix`: ver la regla 3 de arriba.

```yaml
kind: contract-map
schema: 1
semantics: { absentIsNull: true }        # el legacy omite lo que Keel manda como null
legacy:
  statusClasses: { ok: 200, created: 200, no-content: 204 }
  auth: { scheme: Token }                # Authorization: Token <jwt>
  # errorCode: error.code                # solo si el legacy lleva un code; si no, el code no se compara
  # Un `when` con `matches` lleva el MENSAJE literal del legacy cuando es lo único que distingue el error («can't be
  # blank», «is invalid», «is already taken»): un patrón genérico (/taken/) pierde los textos que un cliente muestra
  # y deja dos errores del mismo status sin distinguir (RW-ERR-01).
  errors:                                # el status con que el legacy responde cada error del diseño (diferencia del método)
    ARTICLE_NOT_FOUND: { status: 404, reason: ask-error-status }
    USERNAME_TAKEN: { status: 422, when: { path: errors.username, matches: "taken" }, reason: ask-error-status }
    # dos errores con el mismo status y nada que los distinga (`when` sobre el mensaje, o `code` con errorCode) son
    # ambiguos: el keep pasaría con cualquiera de los dos, y FIDELITY.md los lista como «sin distinguir»
  actors:
    profile: { via: op, op: registerProfile, input: { username: "{{actor}}" }, token: token }
    none: { via: forge, secret: <el de la configuración de desarrollo del repo>, claims: { id: "{{random}}", username: ghost } }
  operations:
    registerProfile: { method: POST, path: /api/users, wrap: user, extraInput: { email: "{{username}}@x.io", password: pw }, result: user }
    getProfile: { method: GET, path: "/api/profiles/{username}", result: profile }
    listArticles: { method: GET, path: /api/articles, page: { items: articles, total: articlesCount } }
    mergeCart: { method: POST, path: /api/cart, unwrap: items }   # el legacy recibe la lista desnuda, no { items: […] }
```

`wrap` mete el input del diseño en un objeto (`{ user: … }`); `unwrap` hace lo contrario: manda solo un campo del input,
porque el legacy recibe una lista o un escalar sin envoltura. Los parámetros de la ruta van en `params` del paso. En la
respuesta, `result` elige dónde está el recurso, y `resultAs: <campo>` pone un cuerpo desnudo del legacy (un `true`, una
lista) en el campo del diseño: `addToCart: { …, resultAs: added }` cuando el legacy responde `true` y el diseño `{ added }`.

Dos piezas más que la paridad necesita y que se escriben al diseñar, no al ver la paridad en rojo:

- `semantics.unordered`: las colecciones que el legacy NO ordena (`^products\[\]$`, `^items\[\]\.products\[\]$`), por su
  ruta normalizada. Si repetir una sonda cambia el orden de una lista, o el código la guarda en un conjunto, va aquí: la
  paridad la compara como conjunto y no elemento a elemento. El diseño puede fijar un orden; el legacy no lo tenía.
- `declaredDifferences[].flows`: la consecuencia de un `fix` en una lectura POSTERIOR del mismo flujo (el legacy rechaza
  la edición y la lectura que sigue devuelve el producto sin editar) se declara solo para ese flujo, con el `fix` que la
  explica, sin tapar la misma ruta en los demás.

Las credenciales salen del repo y nunca de producción: la propia API (`via: op`), un JWT firmado con el secreto de desarrollo (`via: forge`) o ninguna (`via: none`). Del lado `keel`, el regenerado delega la identidad (`via: idp`), y si el diseño identifica al llamante por un claim que no es el `sub` (el email), el actor lo dice: `customer: { via: idp, email: customer1@email.com, roles: [customer] }` (`email: null`, una persona sin email). La paridad la da de alta así en el proveedor del regenerado.

Un legacy con **sesión por cookie** (Spring Session, express-session) no tiene token: la credencial de cada actor es su
cookie, y se dice en el lado con `auth: { cookie: SESSION }` y en el actor con `token: cookie:SESSION`:

```yaml
legacy:
  auth: { cookie: SESSION }              # Cookie: SESSION=<la del login del actor>
  actors:
    member: { via: op, op: login, input: { userId: "{{actor}}", password: pw }, token: cookie:SESSION, setup: … }
```

Cada actor lleva su propia sesión, así que dos actores en un flujo son dos sesiones. Si una respuesta renueva la cookie o
la borra (el logout), los pasos siguientes de ese actor van con la nueva; tras un logout, sin sesión.

### El estado de partida: `data` y `keel-recover fixtures`

Cada flujo parte del snapshot del legacy, y lo que haya en él (un seed, los registros de referencia) es su estado de partida. Si algún `Given` cuenta con esos datos —un producto del seed, un pedido con su id—, el regenerado tiene que partir de lo mismo, y eso viaja en `specs/<servicio>/fixtures.yaml`. No se escribe a mano: se dice en `contract-map.yaml → data` de qué tabla sale cada entidad, solo con las excepciones, y `keel-recover fixtures legacy/<servicio>` lo deriva del snapshot.

```yaml
data:
  ProductCategory: { table: product_category, reference: true }   # ninguna operación crea categorías
  User:            { table: users, drop: [password, role] }       # la identidad pasa al proveedor
  Cart:            { table: cart, columns: { cartId: user_id, user: user_id } }
  OrderMain:       { table: order_main, values: { orderStatus: { 0: NEW, 1: FINISHED, 2: CANCELED } } }
  ProductInfo:     { table: product_info, values: { productStatus: { 0: UP, 1: DOWN } }, defaults: { version: 0 } }
  ProductInOrder:  { table: product_in_order, columns: { cart: cart_user_id } }
```

Un campo es su columna en snake_case y una relación a-uno, `<relación>_id`; `columns` dice las que no. Toda columna del legacy se lleva o se descarta en `drop`, y todo valor guardado con otro nombre se traduce en `values`: lo que quede sin decidir es un error y `fixtures.yaml` no se escribe. Lo que sale lo cruza keel-core con las capas, y los generadores lo cargan en `infra/reset-db.sh` tras vaciar; la paridad carga ese mismo `infra/fixtures.sql`.

## Ejecutarlos: `keel-recover characterize legacy/<servicio>`

Con el sandbox en verde (`verify.json` con snapshot), cada flujo parte del snapshot de la base —y se comprueba su huella tras restaurarla—, obtiene las credenciales de sus actores y ejecuta sus pasos. Escribe:

- `specs/<servicio>/characterized.yaml`: el sello, flujo a flujo. Lo lee el criterio `characterized` de `keel validate --ready`, que exige todo `keep`, `fix` y `frontier` ejecutado en verde sobre el texto de hoy. No viaja, no se edita.
- `legacy/<servicio>/recordings/characterization/<FL>.json`: los pasos con sus datos, en la forma del diseño (la paridad del paso 7 los compara enteros).
- `legacy/<servicio>/FIDELITY.md`: corrección, cobertura, rutas del legacy que ninguna operación recoge, lo no observado, procedencia, `fix` y frontera.

`--only FL-A,FL-B` ejecuta un subconjunto para iterar, sin sello ni informe. **Si un `keep` falla, el diseño dice algo que el legacy no hace: se corrige el diseño, no el escenario.** Ajustar la expectativa hasta que pase convierte el escenario en una descripción de lo que salió, que es lo contrario de caracterizar.

## Después de regenerar: `keel-recover parity`

El mismo documento sirve para el paso 7. Con el servicio regenerado en marcha (su `deploy/`) y descrito en un `target.yaml`, `keel-recover parity legacy/<servicio> --target target.yaml` ejecuta contra él los mismos flujos —los `new` también— por el lado `keel` de `contract-map.yaml`, y compara **todos** los datos de cada paso con lo que grabó `characterize` del legacy. Por eso los bloques se escriben en operaciones del diseño y nunca en rutas de un lado. Una diferencia que la comparación encuentra y nadie ha declarado es un defecto del diseño recuperado hasta que se explique: se corrige el diseño, o se declara en `contract-map.yaml → declaredDifferences` con el `fix-*` o el `F-*` que la explica.
