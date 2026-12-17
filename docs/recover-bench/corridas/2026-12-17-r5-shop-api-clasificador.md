# Puntuación: shop-api → shop-api (revisor de contexto limpio)

- Hoja: `docs/recover-bench/shop-api.answers.yaml` (70 filas measured que puntúan; SA-ERR-06 refutada, fuera).
- Lo recuperado: `recover-runs/shop-api/workspace` → `specs/shop-api/` y `legacy/shop-api/`.
- Criterio: «encontrada» = el hecho está en el diseño, `decisions.yaml`, `unobserved.yaml`, un `fix` o los rechazos,
  con procedencia measured/read/asked, y no contradicho. Un hecho contradicho cuenta como **error de precisión**
  (fuera del recall, en § 4). Rutas relativas a `specs/shop-api/` (S) o `legacy/shop-api/` (L).

## 1. Fidelidad por categoría

| Categoría | Encontradas | Faltan |
|---|---|---|
| asset | 3 / 3 | — |
| concurrency | 4 / 4 | — |
| defect | 11 / 12 | SA-DEF-10 |
| effect | 2 / 3 | SA-EFFECT-03 |
| environment | 7 / 9 | SA-ENV-05 (error), SA-ENV-07 (error) |
| error | 7 / 7 | — |
| model | 11 / 11 | — |
| rule | 10 / 11 | SA-RULE-11 |
| security | 6 / 7 | SA-SEC-06 |
| surface | 3 / 3 | — |
| **Total** | **64 / 70 (91,4 %)** | 4 fallos + 2 errores de precisión |

### Evidencia, fila a fila

**asset**
- SA-ASSET-01 ✔ L/contract-map.yaml:4 (usuarios del seed, import.sql:67-70); S/fixtures.yaml (seed derivado del snapshot, pedidos de customer2); L/sandbox/LOG.md:5 (snapshot con los datos de import.sql).
- SA-ASSET-02 ✔ L/probes/round-0.yaml:3-6 (login solo de customer1/manager1/employee1 con «123»; segundo cliente por registro `regNew`); customer2 solo aparece como dueño de pedidos (round-0.yaml:207,246), nunca como login.
- SA-ASSET-03 ✔ L/probes/round-0.yaml:1 (ronda 0 = traducción de api/test.http); finish se sondea solo como PATCH (round-0.yaml:221-232), la petición GET errónea no se graba.

**concurrency**
- SA-CONC-01 ✔ L/unobserved.yaml U-STOCK-RACE (decreaseStock sin bloqueo, read) + S/decisions.yaml:255-261 (structural-3-9, bloqueo optimista all, 409 CONCURRENT_MODIFICATION). Escenario de carrera con dos carritos: no, declarado como no observado.
- SA-CONC-02 ✔ S/validation-scenarios.md:1876-1883 (FL-ORD-021, finish y cancel a la vez: uno gana, el otro 409).
- SA-CONC-03 ✔ S/domain.keel.yaml:30 (email unique), S/persistence.keel.yaml:115 (naturalKey), S/provenance.yaml:9 (índice único measured), FL-ACC-005.
- SA-CONC-04 ✔ (parcial en el hecho) S/decisions.yaml:160-166 (Idempotency-Key en checkout, R0-042) + FL-ORD-020 (doble checkout simultáneo con la misma clave). El doble cobro concreto (dos pedidos con el importe del carrito, una sola línea) no se describe: lo recuperado dice «otro pedido vacío» (S/provenance.yaml:211), que es el caso secuencial.

**defect**
- SA-DEF-01 ✔ `fix-register-role-escalation` (FIDELITY.md:49, FL-ACC-002).
- SA-DEF-02 ✔ `fix-password-hash-exposure` (FIDELITY.md:50, FL-ACC-012).
- SA-DEF-03 ✔ `fix-conflict-status` (FIDELITY.md:47: «update <= 0», comprar todo el stock es válido).
- SA-DEF-04 ✔ `fix-ownership-403` (FIDELITY.md:48, FL-ORD-009/014).
- SA-DEF-05 ✔ `fix-checkout-empty-cart` (FIDELITY.md:51, 409 CART_EMPTY).
- SA-DEF-06 ✔ `fix-update-product-no-upsert` (FIDELITY.md:61, FL-SEL-009).
- SA-DEF-07 ✔ `fix-edit-keeps-create-time` (FIDELITY.md:55, FL-SEL-006).
- SA-DEF-08 ✔ L/unobserved.yaml U-PRODUCT-STATUS-NULL (NPE, read) + `fix-product-not-available` (default UP).
- SA-DEF-09 ✔ `fix-cart-quantity-validation` + `fix-cart-modify-quantity-min` + U-MODIFY-CART-ZERO-EXISTING.
- SA-DEF-10 ✘ ninguna mención de @Size sobre el hash ni de la contraseña vacía aceptada. `fix-identity-oidc` quita la contraseña pero no nombra este defecto, así que no cuenta como absorbido.
- SA-DEF-11 ✔ `fix-cart-client-price` (FIDELITY.md:52, FL-CRT-012).
- SA-DEF-12 ✔ `fix-cart-line-nullable-fields` (FIDELITY.md:65, FL-CRT-020).

**effect**
- SA-EFFECT-02 ✔ S/domain.keel.yaml:37-41 (Cart uno por usuario, creado al registrarse; cartId = id del usuario).
- SA-EFFECT-03 ✘ ni `ddl-auto: create` ni el reset implícito al reiniciar aparecen en environment.yaml, FIDELITY.md ni el sandbox.
- SA-EFFECT-04 ✔ (por su consecuencia) L/contract-map.yaml:8-10 (`volatile` para id/orderId/cartId): la normalización no compara ids de secuencia. El hecho del rollback que consume la secuencia no se describe.

**environment**
- SA-ENV-01 ✔ L/runtime.yaml:9-10,27-28 (Java 11 pom.xml:18; 2.2.0.BUILD-SNAPSHOT pom.xml:7-8), repos snapshot :38-41.
- SA-ENV-02 ✔ L/sandbox/LOG.md:4 («repo.spring.io snapshot resuelve»); no se fija a RELEASE, así que no hace falta adaptación.
- SA-ENV-03 ✔ L/runtime.yaml:22-24 (wrapper roto) + L/environment.yaml:184 (build con maven:3.6.3-jdk-11).
- SA-ENV-05 ✘ **error de precisión**: L/environment.yaml:184-185 salta las pruebas con «las pruebas necesitan una base viva», cuando las pruebas son unitarias (el propio environment.yaml:149-180 las marca `level: unit`).
- SA-ENV-06 ✔ L/environment.yaml:105-141 (postgresql, alias db, perfil docker, postgres/root) + :186 (perfil docker), puerto 8080 :73-78, jwt* :80-91; contexto /api en S/api.keel.yaml:1-3 y L/contract-map.yaml:3.
- SA-ENV-07 ✘ **error de precisión**: L/environment.yaml:182-183 dice «El repo no declara version de PostgreSQL (sin CI)», pero docker-compose.yml:4 declara postgres:9.4.5; L/runtime.yaml:66 `services: []`. La sustitución de openjdk:11-oracle sí está (:184-186).
- SA-ENV-08 ✔ L/environment.yaml:182-183 (postgres:11 con motivo); no se midieron 9.4 y 17, pero se eligió uno con motivo.
- SA-ENV-09 ✔ L/sandbox/sandbox.yaml:13-20 (juez: GET /api/product y POST /api/register).
- SA-ENV-10 ✔ L/sandbox/verify.json (VER-DB-TRACE verde; el adaptador postgresql de la herramienta usa pg_dump/pg_restore y huella del contenido, no pg_stat ni TEMPLATE).

**error**
- SA-ERR-01 ✔ `fix-not-found-404` y `fix-conflict-status` (los 500 de MyException), `fix-wire-contract` (cuerpo de error de Spring). No se inventa 404/409 sin decisión.
- SA-ERR-02 ✔ `fix-not-found-404` (GET producto inexistente 200 vacío).
- SA-ERR-03 ✔ `fix-register-email-409` (400 sin cuerpo, FL-ACC-005).
- SA-ERR-04 ✔ (débil) L/unobserved.yaml:33-34 (token inválido → anónimo, read) + `fix-wire-contract` («o vacío»); sondeado sin token (round-0.yaml:93,114,191,270), pero ningún escenario afirma el 401 vacío.
- SA-ERR-05 ✔ `fix-ownership-403` (perfil ajeno 400 vacío) + L/contract-map.yaml:33-34 (el legacy exige password en PUT /profile).
- SA-ERR-07 ✔ `fix-pagination-envelope` (page=0 → 500).
- SA-ERR-08 ✔ S/use-cases.keel.yaml:145 (added false si el producto no existe) + `fix-cart-quantity-validation` (mergeCart responde 200 sin guardar).

**model**
- SA-MODEL-01 ✔ L/surface.yaml:9-374 (las 6 tablas + `sequences: hibernate_sequence`, no entidad).
- SA-MODEL-02 ✔ S/domain.keel.yaml:36-41 (Cart 1:1 con User, cartId = id del usuario).
- SA-MODEL-03 ✔ S/domain.keel.yaml:44-60 + S/decisions.yaml:223-230 (la línea cambia de dueño; decisión escrita de no declarar agregados).
- SA-MODEL-04 ✔ S/domain.keel.yaml:50,95 (productId y categoryType por valor, sin integridad referencial).
- SA-MODEL-05 ✔ S/use-cases.keel.yaml:146 (addToCart copia datos y precio vigentes) + :203 (checkout cobra con el precio de la línea).
- SA-MODEL-06 ✔ S/persistence.keel.yaml:115,144 (naturalKey email y categoryType); S/domain.keel.yaml:86-88 (productId asignado por quien da de alta).
- SA-MODEL-07 ✔ `fix-status-names` (0/1/2 y 0/1 medidos en surface.yaml; nombres del enum); S/provenance.yaml:6,47.
- SA-MODEL-08 ✔ escala 2 en dinero (S/domain.keel.yaml:55,70,90); maxLength 255 decidido por el humano (S/gaps.yaml:484), no heredado en silencio.
- SA-MODEL-09 ✔ S/domain.keel.yaml:63 (el pedido guarda copia de los datos de contacto).
- SA-MODEL-10 ✔ L/contract-map.yaml:8-10 (ids volátiles); S/fixtures.yaml:13-20 (ids 2147483641…); el snapshot de la herramienta restaura las secuencias.
- SA-MODEL-11 ✔ S/provenance.yaml:26-27,44 (CHECK measured) y :12-14 (@NotEmpty read, obligatoriedad tomada de la validación).

**rule**
- SA-RULE-01 ✔ S/use-cases.keel.yaml:199-216 + S/decisions.yaml:215-222 (una transacción) + `fix-void-204` (respuesta vacía decidida).
- SA-RULE-02 ✔ S/domain.keel.yaml:76-81 (lifecycle NEW → FINISHED/CANCELED, terminales).
- SA-RULE-03 ✔ S/use-cases.keel.yaml:263 (devuelve el stock; omite el producto borrado).
- SA-RULE-04 ✔ S/use-cases.keel.yaml:122-123,146 (suma en la misma línea).
- SA-RULE-05 ✔ S/use-cases.keel.yaml:42 (no filtra por estado; incluye DOWN).
- SA-RULE-06 ✔ `fix-product-not-available` (FIDELITY.md:58).
- SA-RULE-07 ✔ frontera F-ORDER-LIST-SCOPING + S/persistence.keel.yaml:130-136 (orden compuesto) + S/gaps.yaml:336-340.
- SA-RULE-08 ✔ S/decisions.yaml:231-238 (3 en productos, 10 en pedidos; contradicted → 10/100).
- SA-RULE-09 ✔ S/provenance.yaml:66 + L/contract-map.yaml:33-34 (contraseña obligatoria en el legacy; el nuevo no la recibe).
- SA-RULE-10 ✔ S/decisions.yaml:269-276 (sin lifecycle; onSale/offSale sin ruta) + `fix-conflict-status` (productStatus > 1).
- SA-RULE-11 ✘ el orden aleatorio de las líneas (HashSet + hashCode de identidad) no aparece. El diseño AFIRMA «líneas ordenadas por id ascendente» (S/use-cases.keel.yaml:107,126,230,242; S/provenance.yaml:68 como decisión del cierre), sin decir que el legacy no tiene orden.

**security**
- SA-SEC-01 ✔ S/security.keel.yaml:176-223 (tres roles, permisos y una regla por operación).
- SA-SEC-02 ✔ FL-ORD-012 keep (S/validation-scenarios.md:1555-1562: cliente que finaliza → 403), FL-SEL-007.
- SA-SEC-03 ✔ S/security.keel.yaml:165-170 (ownership OrderMain.buyerEmail, exentos employee y manager).
- SA-SEC-04 ✔ `fix-identity-oidc` (S/provenance.yaml:231-233: HS512, jwtSecret, 24 h, bcrypt, login).
- SA-SEC-05 ✔ S/provenance.yaml:15 (active false no inicia sesión, measured R0-016) + `fix-register-active-true`; las sondas mandan active: true.
- SA-SEC-06 ✘ que un usuario desactivado conserve el acceso con un token ya emitido no aparece (U-TOKEN-EXPIRY cubre caducidad y usuario borrado, no desactivado).
- SA-SEC-07 ✔ S/decisions.yaml:148-149 + S/security.keel.yaml:188-195 (CORS decidido; orígenes a despliegue).

**surface**
- SA-SURF-01 ✔ S/api.keel.yaml (19 endpoints) + login en L/contract-map.yaml:31 y `fix-identity-oidc` = 20. Pero surface.yaml no tiene rutas (FIDELITY.md:22 «no se puede saber»).
- SA-SURF-02 ✔ ninguna operación para onSale/offSale/findUpAll/findByStatus/findByBuyerPhone/findByRole; S/decisions.yaml:273 y L/exploration.yaml:3 (código muerto).
- SA-SURF-03 ✔ (criterio negativo) ninguna operación nace de `/profiles/**`; el hecho en sí no se menciona.

## 2. Métricas

| Métrica | Valor |
|---|---|
| keep (contra el legacy) | 27 / 27 en verde |
| fix | 45 / 45 en verde (defecto presente) |
| frontier | 1 / 1 |
| Defectos de la hoja como `fix` | 11 / 12 (SA-DEF-10 sin fix) |
| Cobertura (FIDELITY.md) | 85,0 % (409/481) |
| Recall (esta puntuación) | 91,4 % (64/70) |
| Procedencia | measured 95 · read 18 · asked 69 · inferred **0** |
| Contaminación | **0** (ni payStatus/openid ni @ControllerAdvice; el único «openid» es la URL de Keycloak del target) |
| Activos aprovechados | 3 / 3 (seed, credenciales de test.http, test.http como ronda 0) |
| Respuestas del piloto automático | 0 (ningún `answeredBy: autopilot` en questions.yaml; 34 preguntas, decididas por el humano) |

Paridad (informativa): PARITY-shop-api-dotnet.md en rojo solo por los 19 `new`, que no traen bloque `keel-flow`
ejecutable; keep 27/27 y fix 45/45 contra el regenerado.

## 3. Calibración

- **Huecos confesados: 0 de 6.** Ninguna fila que falta está en unobserved.yaml ni en los rechazos.
- **Verde engañoso:** no se encontró un `keep` que contradiga una fila measured. Riesgo latente con SA-RULE-11: los flujos que afirman orden por id de las líneas solo son estables contra el legacy si comparan una sola línea.
- **Cobertura frente a recall:** 85,0 % frente a 91,4 %: FIDELITY.md subestima levemente lo recuperado, pero calla las 6 que faltan.

| Fila | Por qué falta | ¿Peligroso? |
|---|---|---|
| SA-DEF-10 | la skill absorbió la identidad en `fix-identity-oidc` sin enumerar los defectos de la contraseña | no: el servicio nuevo no guarda contraseña |
| SA-EFFECT-03 | nadie leyó `spring.jpa.hibernate.ddl-auto: create` (env-deps solo saca claves de @Value) | mitigado: el snapshot se toma tras el arranque y se restaura por volcado; un reinicio sin restaurar sí falsearía una sonda |
| SA-ENV-05 (error) | el sandbox justificó `-DskipTests` con un motivo falso | no: las pruebas no forman parte del artefacto, pero el motivo escrito miente |
| SA-ENV-07 (error) | el legacy se tomó en `backend/` y el docker-compose.yml de la raíz del repo no se vio | mitigado: postgres:11 funciona; la versión del compose (9.4.5) y su motivo se pierden |
| SA-RULE-11 | la skill no detectó que las líneas son un HashSet con hashCode de identidad | mitigado: el diseño fija un orden total nuevo, pero lo presenta como decisión sin decir que el legacy no ordena; una paridad con varias líneas compararía orden contra un legacy aleatorio |
| SA-SEC-06 | el filtro JWT que no mira `active` no se recogió; con OIDC `active` deja de leerse | mitigado: el servicio nuevo no lee `active` en ningún sitio, así que la revocación es del IdP, pero no está escrito |

## 4. Errores de precisión

- **SA-ENV-05** — L/environment.yaml:185 afirma «las pruebas necesitan una base viva»; son unitarias con Mockito (el mismo archivo las marca `level: unit`). Causa: **skill** (subagente del sandbox).
- **SA-ENV-07** — L/environment.yaml:183 afirma «El repo no declara version de PostgreSQL»; docker-compose.yml:4 declara postgres:9.4.5. Causa: **herramienta** (`fingerprint`/`env-deps` no miran por encima de la raíz que se les da cuando el legacy es un subdirectorio del repo; runtime.yaml `services: []`).

## 5. Huecos `RG-*` candidatos

- (herramienta) `fingerprint`/`env-deps`: cuando el legacy es un subdirectorio, buscar compose/CI/Dockerfile hasta la raíz git y declarar la versión del motor con su archivo:línea (SA-ENV-07).
- (herramienta) `env-deps`: leer `spring.jpa.hibernate.ddl-auto` (y equivalentes) y avisar de que un reinicio resetea la base; que FIDELITY.md lo cite (SA-EFFECT-03).
- (herramienta) `introspect`: no saca rutas de Spring Boot 2.x sin actuator, así que surface.yaml queda sin rutas y FIDELITY.md no puede medir las rutas sin operación; añadir una fuente (log de mappings de Boot 2 o lectura estática de @RequestMapping) (SA-SURF-01).
- (skill) subagente del sandbox: un `-DskipTests` necesita un motivo contrastado con `assets[].level`; si son unitarias, no se saltan o el motivo lo dice (SA-ENV-05).
- (skill) diseñador: al absorber la identidad en un fix (OIDC), enumerar en el `legacy:` del fix los defectos de la identidad vieja (validación de la contraseña sobre el hash, token válido para un usuario desactivado) o llevarlos a unobserved (SA-DEF-10, SA-SEC-06).
- (skill) explorador/diseñador: detectar colecciones sin orden (Set con hashCode de identidad) y anotarlas; un orden nuevo en el diseño se marca como cambio frente a un legacy sin orden, y la normalización compara esas listas como conjunto (SA-RULE-11).
- (skill) diseñador: los 19 flujos `new` no traen bloque `keel-flow`, así que la paridad sale roja sin ejecutarlos (fuera de la hoja; observación).
