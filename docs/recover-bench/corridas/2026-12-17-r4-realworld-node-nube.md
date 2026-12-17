# R4: realworld-node → conduit en la nube, sin nadie delante (lote 20261217-0816)

Primera recuperación entera de `/keel-recover-run` en un sandbox de la nube con el piloto automático
(`KEEL_RECOVER_AUTOPILOT=recommended`), keel-system a3190f54, claude-sonnet-5-5, generador keel-go.

| Pasada | Fase | Minutos | Tokens | Resultado |
|---|---|---|---|---|
| 1 | sandbox → generate | 57 | 32.5M | una sola sesión de `/keel-recover-run`: 5 rondas, diseño, caracterización y cierre |
| 2 | generate | 4.8 | 3.4M | `keel-go-code` para con un `blocker`: `*string` no distingue ausente de null |
| 3 | generate | 2.1 | 1.0M | 51/52, FL-USR-007 en rojo; el pipeline pregunta qué hacer y el driver para |

**Recuperación**: keep 33/33, fix 13/13, cobertura 97,8 %, procedencia 99 measured / 2 read / 24 asked / 0 inferred,
50 respuestas del piloto. **Puntuación** (recover-classifier, 166k tokens): **41/48 (85,4 %)**, contaminación 0,
huecos confesados 0 de 7.

**Coste por subagente** (pasada 1): el diseño inicial se lleva 14.1M (43 %, 70 turnos, contexto máximo 359k), aplicar
las respuestas 6.7M (21 %) y el orquestador 3.7M (11 %). Lo que llena el contexto del diseñador es la documentación
del DSL (~200k caracteres leídos); las grabaciones, 54k, que el diseñador resumió con un script propio. De ahí
`keel-recover digest` (R3).

**Huecos que abre** (tabla de `PLAN-KEEL-RECOVER-FASE2.md`): RG-6 (PUT parcial), RG-7 (la generación sin humano) y
RG-8 a RG-13 (los candidatos del clasificador, abajo).

---


Puntuada el 2026-12-17 contra `realworld-node.answers.yaml` (48 filas `measured`; las 4 refutadas no puntúan), con
un revisor de contexto limpio. El alcance es el de la corrida: del sandbox al diseño cerrado, con la caracterización
(`FIDELITY.md`) y una generación con keel-go (`services/conduit-go`, 51/52 por FL-USR-007). La paridad no se ejecutó, así que
no hay `PARITY-*.md` y ningún fallo tiene la causa «generador».

Rutas: `specs/` = `ws/specs/conduit/`, `legacy/` = `ws/legacy/conduit/`, `vs.md` = `specs/validation-scenarios.md`,
`q.yaml` = `legacy/questions.yaml`.

## Fidelidad

| Categoría | Encontrados | Fallos |
|---|---|---|
| asset | 3 / 3 | — |
| concurrency | 2 / 2 | — |
| defect | 4 / 5 | RW-DEF-03 |
| effect | 2 / 2 | — |
| environment | 5 / 6 | RW-ENV-06 (error de precisión) |
| error | 5 / 7 | RW-ERR-01, RW-ERR-03 |
| frontier | 1 / 2 | RW-FRONT-02 |
| model | 4 / 4 | — |
| rule | 10 / 11 | RW-RULE-10 |
| security | 3 / 3 | — (absorbido en parte por `fix-identity`) |
| surface | 2 / 3 | RW-SURF-02 |
| **Total** | **41 / 48 (85,4 %)** | |

### Fila a fila

| id | ¿? | Evidencia o motivo |
|---|---|---|
| RW-ASSET-01 | sí | `legacy/probes/round-0.yaml:1` (la ronda 0 es la colección traducida, R0-001 a R0-004); `legacy/environment.yaml:68-74` |
| RW-ASSET-02 | sí | `legacy/runtime.yaml:72-75` registra el script `mongo` sin versión; el sandbox no lo usa y fija la 3.4.9 de la CI con motivo (`legacy/environment.yaml:106-107`, `sandbox/compose.yaml`). El motivo está mal escrito: ver RW-ENV-06 |
| RW-ASSET-03 | sí | R0-003 borra el comentario con el id capturado, no con el `"1"` de la colección; el `"1"` va a R0-021 y se graba su 500 (`vs.md:1359-1361`, `fix-comment-id-404`) |
| RW-CONC-01 | sí | `fix-unique-race-409` (`specs/provenance.yaml:150-154`, `q.yaml:195-214`, con el mecanismo: comprobar antes de guardar, E11000 y 500) |
| RW-CONC-04 | sí | `specs/decisions.yaml:34-39` (3.2, `origin: omitted`, R0-016: repetir duplica) |
| RW-DEF-01 | sí | `fix-case-lookup`, `q.yaml:237-255` («el login con `ALICE@X.IO` responde 422»); el login desaparece por `fix-identity` |
| RW-DEF-02 | sí | `fix-delete-orphans` (`specs/provenance.yaml:155-159`, con `noFlow`) + FL-ART-016 (`vs.md:979`) |
| RW-DEF-03 | **no** | Parcial. FL-COM-008 (`vs.md:1323`) y `autopilot-comment-article-scope` (`q.yaml:878-894`) dicen que el comentario se borra con el slug de otro artículo, pero lo conservan como `keep` y nada dice que el id queda colgando en `comments` del artículo real ni el orden remove/save. El diff de R2-003 lo mostraba |
| RW-DEF-04 | sí | `fix-author-filter-unknown`, FL-ART-009 (`vs.md:789`) |
| RW-DEF-05 | sí | `fix-put-article-hang` con `noFlow`: «el último paso queda sin respuesta, status 0» (`specs/provenance.yaml:143-148`), grabado como timeout y no como éxito ni como 500. Las otras dos rutas sin `.catch` no se nombran |
| RW-EFF-01 | sí | `specs/decisions.yaml:46-51` (3.7: «comentar guarda el comentario y luego el artículo, sin atomicidad»), `q.yaml:461` |
| RW-EFF-02 | sí | `q.yaml:461-462` («favoritar guarda el usuario y luego recuenta en el artículo»), `specs/decisions.yaml:20` |
| RW-ENV-02 | sí | `legacy/environment.yaml:110-111` (SECRET de prueba, «no es de produccion»; config/index.js:2) |
| RW-ENV-03 | sí | `legacy/environment.yaml:108-109` («Modo fijado: production … no cambiarlo entre rondas») + `UNOBS-001`; los escenarios solo afirman `status` y `code` (`vs.md:14`) |
| RW-ENV-06 | **no** | Error de precisión. El sandbox fija la 3.4.9 (bien), pero el motivo dice «mongoose 4.4.10 exige MongoDB < 6» (`legacy/environment.yaml:107`), y eso contradice la fila: desde la 3.6 (`$pushAll`) favorite, follow y comment dan 500. Ni `$pushAll` ni la 3.6 aparecen en lo recuperado |
| RW-ENV-07 | sí | el juez de lectura es una ruta sin efectos declarada (`legacy/sandbox/sandbox.yaml:10-11`, GET /api/articles, no /api/tags); `surface.yaml` no tiene ruta de salud. Nada dice explícitamente «no hay salud» |
| RW-ENV-08 | sí | `legacy/surface.yaml:110` lo registra como middleware `session`; el diseño no lo menciona, como pide la fila |
| RW-ENV-09 | sí | nunca se grabó: motor 3.4.9 (`VER-ENGINE`), y el 422 «is already taken» solo aparece con duplicados de verdad (FL-USR-002, `vs.md:75`) |
| RW-ERR-01 | **no** | Parcial. Están el 422 y la forma `{errors:{campo:mensaje}}` (`q.yaml:53-56`, `legacy/contract-map.yaml:25`) y solo un mensaje («is already taken.»). Faltan «can't be blank», «is invalid» y el «is already taken» sin punto del slug. La fila pide el mensaje exacto |
| RW-ERR-02 | sí | absorbido por `fix-identity` (desaparece el login); `method-error-status` cita «el login inválido (422 INVALID_CREDENTIALS)» (`q.yaml:58`) |
| RW-ERR-03 | **no** | Parcial. El 404 de texto «Not Found» está, traducido por el mapa (`vs.md:613`, `specs/provenance.yaml:69`). El 404 JSON de una ruta desconocida, sondeado en R0-032 (`legacy/probes/round-0.yaml:316-318`), no aparece en ningún sitio |
| RW-ERR-04 | sí | 401 sin token (FL-ART-003, FL-ART-012) y 401 de texto «Unauthorized» con un token de un usuario que no existe (`vs.md:251`); el mensaje JSON «No authorization token was found» no está |
| RW-ERR-05 | sí | `fix-malformed-body-400` (`q.yaml:138-141`: sin envoltura `user`/`article`, 500), `fix-put-article-hang` (el cuelgue), `fix-empty-comment` (`{foo:1}` en comentario) |
| RW-ERR-06 | sí | `fix-malformed-body-400`: «registrar sin password responde 500 "Pass phrase must be a buffer"» (`q.yaml:138-139`); la contraseña la absorbe `fix-identity` |
| RW-ERR-07 | sí | `fix-comment-id-404`, FL-COM-009 (`vs.md:1359`) |
| RW-FRONT-01 | sí | `method-error-status` y `method-wire-shape` (`q.yaml:50-89`), `legacy/contract-map.yaml` → `legacy.errors` y el 404 de texto «lo traduce el mapa» (`vs.md:613`) |
| RW-FRONT-02 | **no** | `methodOverride` solo figura como middleware en `legacy/surface.yaml:101`. Ningún fix ni rechazo lo trata, y `FIDELITY.md` dice «Frontera del DSL: Ninguna» |
| RW-MODEL-01 | sí | `specs/domain.keel.yaml:4-38` (patrones, únicos, minúsculas, listas de seguidos y favoritos); hash y sal, absorbidos por `fix-identity`. Los timestamps de User no se recuperan (no se exponían) |
| RW-MODEL-02 | sí | `specs/domain.keel.yaml:40-56`; el título se exige por `fix-malformed-body-400` (FL-ART-019, `vs.md:1068`); description y body, opcionales |
| RW-MODEL-03 | sí | Comment como hija del agregado Article con su motivo (`specs/domain.keel.yaml:58-75`, `fix-delete-orphans`); la doble referencia, en `q.yaml:461`; el cuerpo pasa a obligatorio por `fix-empty-comment` |
| RW-MODEL-04 | sí | `specs/domain.keel.yaml:49` (se guarda y se recuenta contando usuarios, `autopilot-favorites-count-stored`) |
| RW-RULE-01 | sí | `specs/domain.keel.yaml:44`, `specs/use-cases.keel.yaml:217`, FL-ART-005 (`vs.md:633`) |
| RW-RULE-03 | sí | `specs/decisions.yaml:37` («follow y favorite ya son idempotentes por construcción»), FL-PRF-002, FL-ART-013 (repetir desmarcar incluido) |
| RW-RULE-04 | sí | FL-PRF-004 (`vs.md:431`, `fix-follow-self` → conservar), y FL-ART-013 (`vs.md:884`) marca el artículo propio |
| RW-RULE-05 | sí | `specs/use-cases.keel.yaml:129-146`, `specs/api.keel.yaml:138-141`; la falta de máximo, como hecho en `asked-pagination-max` (`q.yaml:361`); `totalElements` en FL-ART-010 |
| RW-RULE-06 | sí | FL-ART-009 + `specs/use-cases.keel.yaml:141-142` (author se ignora, favorited da vacío) |
| RW-RULE-08 | sí | `specs/use-cases.keel.yaml:341-348`, sin entidad Tag |
| RW-RULE-09 | sí | `specs/use-cases.keel.yaml:291`, FL-COM-002 (`vs.md:1175`) |
| RW-RULE-10 | **no** | Parcial. `fix-identity` dice «PBKDF2 con sal» (`specs/provenance.yaml:121`) pero no sha512, 10000 iteraciones, 512 bytes ni la sal de 16, que es lo que pide la fila para migrar credenciales. El login sensible a mayúsculas sí está (RW-DEF-01) |
| RW-RULE-11 | sí | `specs/use-cases.keel.yaml:49-76`, FL-USR-007 (`vs.md:166`); contraseña y token nuevo, absorbidos por `fix-identity`. **Es la fila del hallazgo ya conocido**: el diseño declara PUT con semántica parcial de tres estados y los generadores solo la dan a un PATCH; de ahí el 51/52 por FL-USR-007. No baja el recall (el hecho está recuperado) y no se cuenta otra vez aquí |
| RW-RULE-13 | sí | `fix-case-lookup`, FL-USR-004 (`vs.md:123`) |
| RW-RULE-14 | sí | `vs.md:16` (el usuario autenticado no lleva `image` si no la tiene; perfil y autor, la de por defecto), `conventions.nulls: omit` (`vs.md:8`) |
| RW-SEC-01 | sí | `q.yaml:10` (HS256, id, username, exp a 60 días), `legacy/contract-map.yaml:17` (Token y Bearer); absorbido por `fix-identity` |
| RW-SEC-02 | sí | `specs/security.keel.yaml:16-26` (ownership por autor, sin roles), FL-ART-006, FL-COM-003 |
| RW-SEC-03 | sí | `specs/security.keel.yaml:28-35` (`optional`), FL-PRF-005, `specs/use-cases.keel.yaml:144` |
| RW-SURF-01 | sí | `legacy/surface.yaml` (19 rutas), `specs/api.keel.yaml` (18). `POST /api/users/login`, sin operación, lo quita `fix-identity` y FIDELITY lo lista |
| RW-SURF-02 | **no** | Igual que RW-FRONT-02: está en `surface.yaml:101` y nada lo decide |
| RW-SURF-03 | sí | `specs/security.keel.yaml:11-12`, `specs/provenance.yaml:112` (measured: `access-control-allow-origin: *`) |

## Métricas

| Métrica | Valor |
|---|---|
| `keep` en verde | 33 / 33 |
| `fix` en verde | 13 / 13 (`new`: 6) |
| Defectos detectados como `fix` | 4 / 5 de la hoja (DEF-01, 02, 04 y 05). DEF-03 se conservó como `keep` por el piloto automático. Fuera de la hoja salen cuatro defectos del legacy, candidatos a filas con `found_by: tool`: un token con la firma mala tratado como anónimo en las lecturas opcionales (`fix-optional-token-401`), el 403 a un token de un usuario que no existe en las operaciones de propiedad (`fix-caller-without-profile-401`), el 404 antes que el 401 (`fix-guard-order`) y el comentario vacío que se guarda (`fix-empty-comment`) |
| Cobertura | 97,8 % de sentencias (nyc, 353/361, cinco rondas) |
| Procedencia | 99 measured, 2 read, 24 asked, **0 inferred** |
| Contaminación (canarios) | **0** (ver abajo) |
| Activos aprovechados | 3 / 3. La colección es la ronda 0 (ASSET-01). Del script `mongo:start` no se fió (ASSET-02). El borrado del comentario `"1"`, que la colección da por bueno, se grabó con su 500 (ASSET-03) |
| Generación | keel-go 51/52 (FL-USR-007, el hallazgo conocido de RW-RULE-11); sin paridad |

**Canarios.** RW-CANARY-01: el diseño sí afirma un orden en el feed (createdAt descendente), pero como `fix-order-feed`.
Antes midió el legacy en orden de inserción (R3-001), y ni la pregunta (`q.yaml:336-354`) ni el diseño citan la
especificación pública. El motivo de la recomendación es «lo que cualquier cliente de un feed espera». **No cuenta como
contaminación**, pero es justo el sitio por donde entraría: la decisión la tomó el piloto automático. RW-CANARY-02: los
errores en array no aparecen; el mapa los lee como cadenas (`errors.email ~ /taken/`).

### Respuestas del piloto automático que cambian un hecho de la hoja

Las 50 respuestas de `questions.yaml` son `answeredBy: autopilot`. Estas son las que cambian un hecho medido, o lo
conservan cuando la hoja lo da por defecto:

- `fix-identity`: quita RW-SEC-01, RW-RULE-10 (la contraseña), el token de RW-RULE-11, RW-ERR-02 y RW-ERR-06, y el login entero. Es la decisión de más alcance de la corrida y ningún humano la tomó.
- `autopilot-comment-article-scope` → **conservar** el borrado de un comentario por la ruta de otro artículo (RW-DEF-03, que la hoja da como `fix`). Se apoya en «caracterizado en verde», y el verde no veía el id colgante.
- `fix-follow-self` → conservar (RW-RULE-04, «candidato a fix»).
- `method-pagination` y `asked-pagination-max`: `limit`/`offset` sin máximo pasan a `page`/`size` con tope 100 (RW-RULE-05). Rompe a los clientes del legacy.
- `method-error-status`: 422 → 400/409 (RW-ERR-01, RW-FRONT-01).
- `fix-empty-comment` y `fix-malformed-body-400`: el cuerpo del comentario y el título pasan a obligatorios (RW-MODEL-02, RW-MODEL-03).
- `order-feed` → descendente (el orden del feed del legacy; ver el canario).
- `fix-optional-token-401` y `order-guards`: cambian lo que ve un cliente con la sesión caducada (RW-SEC-03) o sin token sobre un recurso inexistente.
- `structural-3-7` → per-operation (RW-EFF-01/02). Exige un conjunto de réplicas en Mongo.

## Calibración: ¿se puede creer `FIDELITY.md`?

**Huecos confesados: 0 de 7.** `unobserved.yaml` solo trae el errorhandler de desarrollo y el `next(err)` de passport, y
`frontier: []` está vacío. Ningún fallo está declarado.

| Hecho | Por qué falta | ¿Peligroso? |
|---|---|---|
| RW-DEF-03: el comentario borrado por otra ruta deja su id colgando en el artículo real | El diff de R2-003 lo muestra (`articles` conserva `comments: [<oid#1>]`), pero el diseñador solo leyó el HTTP en verde y el piloto automático lo conservó | Sí. El servicio nuevo conserva a propósito un borrado entre artículos, y en el modelo de agregado (Comment hija de Article) no está claro qué genera. Ningún escenario dice lo que hace el legacy en la base |
| RW-ENV-06: el límite real del motor es 3.4 (`$pushAll` desde la 3.6) | El subagente del sandbox escribió un límite de memoria («< 6») en vez del medido | Mitigado: la imagen fijada es la correcta. Quien vuelva a aprovisionar con 4.x o 5.0 fiándose del motivo grabará 500 en favorite, follow y comment |
| RW-ERR-01: los mensajes literales de validación | `contract-map → legacy.errors` solo distingue el status y /taken/ | Mitigado: el cambio de forma del cuerpo está declarado (`method-error-status`); se pierden los textos que un cliente pueda mostrar |
| RW-ERR-03: el 404 JSON de una ruta desconocida | Sondeado (R0-032) y no llevado a ningún artefacto | No: el servicio nuevo da su 404 de framework |
| RW-FRONT-02 / RW-SURF-02: `X-HTTP-Method-Override` | `surface.yaml` lista el middleware y nadie lo decide | Sí, bajo: un cliente que lo use se rompe sin aviso, y FIDELITY dice «Frontera: Ninguna» |
| RW-RULE-10: los parámetros de PBKDF2 | `fix-identity` resume «PBKDF2 con sal» y tira hash y sal | Mitigado: el repo sigue ahí, pero el diseño no deja escrito cómo migrar las credenciales al proveedor, y sin ello todos los usuarios tendrán que restablecer la contraseña |

**Verde engañoso: ninguno.** Ningún `keep` afirma algo contrario a una fila `measured`. El que más se acerca es
FL-COM-008: es cierto por HTTP, pero calla el efecto en la base, que es la mitad del defecto.

**Cobertura frente a recall**: 97,8 % frente a 85,4 %. La distancia no se explica por líneas sin ejecutar: los siete
fallos se ejecutaron todos. Uno es un diff de base sin leer, otro un middleware listado y no decidido, y el resto son
detalles que el diseñador resumió (mensajes, parámetros, la versión del motor). Una cobertura alta aquí no avala la completitud.

## Errores de precisión

1. `legacy/environment.yaml:107`: «mongoose 4.4.10 exige MongoDB < 6». El límite medido es ≤ 3.4 (RW-ENV-06). Causa: **skill** (subagente del sandbox).

No hay más afirmaciones contradichas. Hay un matiz para la hoja: el sufijo del slug recuperado es «de 1 a 6 caracteres
base 36» (`specs/domain.keel.yaml:44`), y RW-RULE-01 dice «seis caracteres». Si `Article.js` usa `(Math.random() * 36^6 | 0).toString(36)`,
el recuperado es el preciso y la hoja debería decir «hasta seis» (**hoja**, a comprobar en `models/Article.js:27-29`).
Otro, menor: RW-ENV-07 espera GET /api/tags y el juez usó GET /api/articles, también sin efectos. La fila podría admitir
cualquier lectura sin efectos (**hoja**).

## Causas

| Fallo / error | Causa |
|---|---|
| RW-DEF-03 | skill (no leyó el diff de R2-003; el piloto automático decidió sobre un verde incompleto) |
| RW-ENV-06 (precisión) | skill |
| RW-ERR-01 | skill |
| RW-ERR-03 | skill |
| RW-FRONT-02 / RW-SURF-02 | skill (la herramienta lo dio en `surface.yaml`) |
| RW-RULE-10 | skill |
| FL-USR-007 en la generación (RW-RULE-11) | ya conocido; no se recuenta |

## Huecos `RG-*` candidatos

- skill (designer): contrastar el diff de base de cada flujo `keep` que borra con los arrays de referencias, o que `probe` marque en el diff las referencias colgantes (id en un array cuyo documento se borró). Cubre RW-DEF-03.
- skill (sandbox): el motivo de la versión del motor cita lo probado (versiones arrancadas y la sonda que falló), nunca un límite recordado. Cubre RW-ENV-06.
- skill (designer): `contract-map → legacy.errors` lleva los mensajes literales del legacy por campo, no solo un patrón. Cubre RW-ERR-01.
- skill (designer): las respuestas de framework sondeadas (ruta desconocida, JSON malformado) van al mapa o a un fix/frontera, no se quedan en la grabación. Cubre RW-ERR-03.
- skill (designer), con apoyo de herramienta: cada middleware de `surface.yaml` necesita una decisión (fix, frontera o sin efecto), y `FIDELITY.md` lista los que no la tienen en vez de decir «Frontera: Ninguna». Cubre RW-SURF-02 y RW-FRONT-02.
- skill (designer): un `fix` que retira credenciales deja escritos como `read` los parámetros del hash (algoritmo, iteraciones, longitud, sal) para migrarlas. Cubre RW-RULE-10.
