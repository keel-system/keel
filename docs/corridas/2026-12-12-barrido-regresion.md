# Barrido de regresión tras G136-G148 (2026-12-12)

Cuatro sondas ya cerradas, con los generadores en `d1f54ef6`/`588a0f1b` (el segundo solo cambia `api-check`, que no
emite nada), cuatro corridas cada una (`claude-sonnet-5-5`, small). Un `corrida-classifier` por sonda. La pregunta: si
los arreglos de ayer (G136 a G148, con la prueba de la API de keel-spring recién estrenada) rompieron algo.

| Sonda (lote) | Mecanismo | Matriz | Huella (spring / nest / dotnet / go) | audit sin declarar | Min |
|---|---|---|---|---|---|
| product-catalog (`20261212-0001`) | lotes, orden del cliente, guarda del agregado | 4×37/37 | 8 / 9 / 9 / 9 | 0 | 4,2-5,7 |
| policy-drafts (`20261212-0003`) | escritura condicional (G127) | 4×12/12 | 5 / 6 / 6 / 6 | 0 | 2-3,5 |
| stock-reservation (`20261212-0020`) | reconciliación, cliente saliente, compensación, plazos | 4×23/23 | 9 / 11 / 11 / 11 | 0 | 11,3-16,5 |
| case-files (`20261212-0022`) | lectura acotada (`scoping`, `reads`, `readMiss`) | 4×13/13 | 6 / 7 / 7 / 7 | 0 | 7,9-9,2 |

**Ninguna regresión.** Los cuatro clasificadores: ningún reescrito rodea un defecto del generador salvo el de G151 (abajo).
Se ven funcionando G136 (los listeners de stock-reservation usan el redespacho generado), G127 (`deleteLoaded` y su 404)
y G142 (`SetField`). **G148** pasa en las cuatro sondas sin que el agente de spring la toque: 9/9 en product-catalog, 7/7
en policy-drafts, 7/7 en stock-reservation y 9/9 en case-files (esta con la credencial `jwt()`, después de que el agente
escribiera los handlers).

## Huecos del generador

- **G149 (los cuatro, neutral)**: el preámbulo de las sondas dice que «las restricciones declaradas en los inputs las
  mide la prueba emitida de la API», y `api-cases` solo elegía un campo `notBlank`/`notNull`: el patrón y la longitud
  máxima no los medía nadie (lo vio el clasificador de policy-drafts a partir del designGap del agente de spring). Ahora
  `invalidRules`: una regla de cada tipo con el detalle de Bean Validation (`RULE_MESSAGES`), en las cuatro pruebas.
- **G150 (instrucciones de los cuatro)**: el agente de infraestructura sondeaba antes de sembrar el realm, y con alcance
  por recurso `validate-infra.sh` cae siempre en el claim: un ciclo por corrida en las cuatro de case-files.
- **G151 (keel-go y keel-dotnet, documentación del arnés)**: el comentario de `AgeForReconciliation` decía «no dispara el
  barrido» y el helper lo adelanta; el agente de go envejeció cinco filas con `SetField` para un solo tick, sin anotarlo.

## designGaps

- `importCatalog` (product-catalog, spring): fijar el status del 202. El diseño ya lo implica (`queued`); la prueba del
  agente aceptaba cualquiera. De la sonda, sin hueco.
- `input-constraint-scenarios` (policy-drafts, spring): es G149.

## Apuntes sin G

- En go, el agente quita todos los `//lint:ignore U1000` de un handler relleno, también los de campos que no usa; sin
  queja de staticcheck en el informe. Sin medir.
- El 404 de `CASE_NOT_FOUND` repite el id en `message` en tres generadores y en go es fijo; los dos cumplen el escenario.
- En nest, dos corridas usaron `jsonExact()` esperando números (su documentación dice que devuelve texto); el árbitro lo
  atribuyó a las pruebas, con razón.

## Control de case-files (`case-files-20261212-0106`)

4×13/13, sin nada sin declarar ni laterales. G150: el primer `validate-infra.sh` pasa a la primera en las cuatro. G149: los
casos de patrón y de longitud máxima pasan en las cuatro pruebas emitidas, que ningún agente tocó. Sin G nuevos.

## Tercera parte: purchase-orders (`20261212-0125`) y mailer-guard-mongo (`20261212-0127`)

4×11/11 y 4×15/15, sin nada sin declarar. G148 pasa en Mongo (9/9, el mongod embebido precargado) y G149 en las cuatro
(patrón y longitud; las cotas de purchase-orders son decimales, fuera a propósito). **G152 (keel-nest)**: el import de
`PagedResponse` era solo de tipo y la nota manda `PagedResponse.of(...)`; el agente quitó el `type` sin declararlo. El
designGap de go en mailer-guard-mongo es falso (FL-TPL-010 dice `INVALID_STATE_TRANSITION`).

## Barrido con los stacks ROTADOS (cada generador con el stack que antes tuvo otro)

profile-directory 4×37, title-search 4×16, job-dispatch-cycles 4×12 (con y sin telemetría), notification-mailer-mongo
4×23, stock-reservation-events 4×14 y version-contention 4×16: todas con la matriz en OK y sin nada sin declarar. Los
clasificadores no encontraron rodeos ligados al motor ni al broker; el de job-dispatch-cycles destapó **G156**
(`awaitTimerTick`, hecho). Cuatro sandboxes cayeron en `setup-failed` por el límite de sandboxes y se relanzaron.
version-contention terminó con salida 1 en las cuatro: el último turno del orquestador (el informe) chocó con el límite
de uso; la matriz (16/16) y la puerta de la huella ya se habían ejecutado. Clasificada: 31 TODO legítimos y nada más;
los cuatro listeners usan el redespacho de build (G136) y las cuatro suites de contención, `contendVersion`. Sin G nuevos.
**El barrido rotado queda cerrado sin regresiones.**

## Control de G156 (`job-dispatch-cycles-20261213-1757`, stacks rotados)

4×12/12, sin nada sin declarar. Los cuatro agentes esperan el disparo con `awaitTimerTick` del arnés (spring
`JobInFlightNotRescuedFlowIT`, nest `job-rescue-fresh.test.ts`, dotnet `JobNoStealFlow.cs`, go `job_rescue_test.go`) y
ninguno escribe SQL propio sobre `keel_timer` (las dos coincidencias de dotnet son pruebas unitarias de build). **G156
cerrado.** El designGap de spring es de la SONDA, no del generador: FL-JOB-001 paso 3 da por hecho que el GET sigue en
`queued`, y el cron de cada minuto puede tomarlo entretanto (falso rojo posible, nunca visto). Se deja anotado; corregirlo
recarea el flujo.

## Sonda nueva calendar-bookings (`calendar-bookings-20261213-1817`)

Recortada de room-bookings (7 operaciones, 11 escenarios) para medir con agente cuatro arreglos que solo había medido el
compilador. 4×11/11 (spring postgresql, nest mysql, dotnet postgresql, go mysql), sin nada sin declarar ni laterales. Los
cuatro se USAN: el desenlace sellado de la llamada degradada (G50/G56, el 404 de `appliedOn` ya llega como aplicado), la
guarda de la clave en el borde del lote (G52/G57), el disparo manual por HTTP que adelanta el tick (G53) y el `readScope`
de la hija (G55). **G157**: la nota de G55 no decía que, con el id del padre en la ruta, la hija tiene que ser de él; los
cuatro lo cubrieron por su cuenta (tres cargando por `roomId`, go comprobando la sala). Apunte sin G: el barrido de nest
captura cualquier error, no solo el choque de escritura, y lo registra.

## Control de G157 (`calendar-bookings-20261213-1844`)

4×11/11. Los cuatro handlers de `getBooking` cargan la sala por el `roomId` de la ruta. **G158 (keel-dotnet y keel-nest)**,
declarado por el agente de dotnet en generator-gaps.yaml: el alta de la persona y del titular del alcance en Keycloak no se
serializaba, y dos `TokenAs` de la misma persona en un `Task.WhenAll` chocaban en `partialImport` (409). Arreglado con el
cerrojo de la administración (`AdminLock`, `serializedAdmin`); keel-spring y keel-go ya lo serializaban.

## Sonda nueva template-markers (`template-markers-20261213-1904`)

Relacional, recortada de mailer-guard-mongo: la gramática de marcadores del correo (DSL 2.33) y la página de las hijas
(G60/G62). 4×11/11 (spring mysql, nest postgresql, dotnet mysql, go postgresql), sin nada sin declarar. Los cuatro usan
`compile`/`markers`/`render` del puerto y `list<Relación>` de build, sin parser ni paginación propios. **G159 (neutral, los
cuatro)**, declarado por el agente de nest: el índice único de la lista `credentialKeys` se emitía sobre (valor, FK a la
raíz), único solo dentro de cada lista. El designGap de spring (FL-VAR-002 no declara `totalElements` y depende de los datos
de FL-VAR-001) es de la sonda. Apunte sin G: solo keel-go da un archivo con TODO para las consultas de negocio
(`<raíz>_queries.go`); en los otros tres el agente amplía el puerto de build, y la huella cuenta distinto el mismo diseño.

## Control de G158 y G159 (`template-markers-20261213-1945`)

4×11/11, sin nada sin declarar y sin laterales. El índice único de `credentialKeys` sale sobre el valor solo en los cuatro
(nadie lo toca: la huella de nest baja de 16 a 15 reescritos) y ningún agente reescribe el arnés de identidad. **Ciclo de
template-markers cerrado.**

## Sonda nueva template-markers-mongo (`template-markers-mongo-20261213-2004`)

Gemela documental de template-markers (las mismas capas salvo `persistence.default.model` y la decisión
`CHK-PERSIST-AUDIT-NESTED`), los cuatro sobre MongoDB. 4×11/11, sin nada sin declarar ni laterales. La página de las hijas
(agregación sobre el array de la raíz, con `examples` dentro), el índice único multiclave de `credentialKeys` y la unicidad
condicionada de la versión activa se usan tal como los emite build; nadie los toca ni duplica la comprobación. Sin G nuevos:
**ciclo cerrado a la primera.**

## Sonda nueva calendar-bookings-mongo (`calendar-bookings-mongo-20261213-2023`)

Gemela documental de calendar-bookings (Booking anidada en el documento de Room), los cuatro sobre MongoDB. 4×11/11. La
lectura acotada de la hija, el disparo manual y el desenlace degradado se usan sin rodeos. Tres huecos del generador:
- **G160 (neutral, los cuatro)**, declarado por spring en generator-gaps.yaml: los índices no únicos de Booking no los creaba
  nadie en documental (spring avisaba); el agente los añadió a mano a MongoIndexConfig. Ahora multiclave sobre la ruta del
  array (`nestedIndexSpecs`).
- **G161 (nota neutral)**, que go dio como design-gap: la nota de G75 decía «INVALID_TIME_SLOT no es del handler» y el
  diseño lo ordena antes que los errores del handler; go copió la condición en `room_behavior.go`.
- **G162 (nest, dotnet y go)**, que go dio como design-gap: la nota del reloj mandaba RECLAMAR en una operación que no es
  barrido; dotnet se inventó un arriendo (`sync_claim_until`, fuera del modelo) dentro de un adaptador ampliable, y audit no
  lo vio.
Los dos design-gaps de spring son ruido (el nombre de un índice lo deriva el generador; FL-CAL-001 se observa por
diferencia). Instrumento: `extendsAtMemberLevel` de `corrida-metrics.js` da por «reformado» un adaptador ampliable al que se
le inyecta una dependencia en el constructor (`keepsBuildOutsideHoles` ya lo exime).

## Control de G160-G162 (`calendar-bookings-mongo-20261213-2108`)

4×11/11, sin nada sin declarar ni laterales. G160: nadie toca MongoIndexConfig ni sus equivalentes (los índices de Booking
los emite build). G161: los cuatro adelantan `ensureInvariants()` en el alta (go también, en `room_behavior.go`); nadie
copia la condición de INVALID_TIME_SLOT. G162: ningún agente se inventa un reclamo en el barrido. La pregunta abierta de
G162 (un tick más largo que el arriendo) queda acotada por `drainBudgetMs` (60 s < 120 s de `leaseMs`, T4): solo una pasada
sola patológicamente lenta lo superaría, y aun así el diseño relee y la clave por contenido evita el efecto doble. **Ciclo
cerrado.**

## Gemelas documentales case-files-mongo y title-search-mongo (`case-files-mongo-20261213-2138`, `title-search-mongo-20261213-2156` y `-2225`)

4×13/13 y 4×16/16 (dotnet de title-search se relanzó: setup-failed por el límite de sandboxes), sin nada sin declarar ni
laterales. La lectura acotada en documental (`loadScoped` y el listado acotado, resolviendo los `_id` de la otra colección)
y la búsqueda de 2.32 (`in`, `ne`, `$or` de regex citadas, `?sort=`) se usan tal como las emite build: 33 TODO legítimos y
nada más. Sin G. Apuntes sin G: el comentario del campo `callerScope` de keel-go («en un listado, un finder acotado que
escribes tú») no mira que con `reads` el listado acotado ya lo emite build; y lo que cada generador pre-cablea en el
constructor de un handler con `scoping` difiere (la nota lo cubre en los cuatro).

## Gemelas documentales policy-drafts-mongo y purchase-orders-mongo (`-20261213-2233`, `-2238`)

4×12/12 y 4×11/11, sin nada sin declarar ni laterales. La escritura condicional en documental (`loadExpecting`,
`deleteLoaded` con su 404, el ETag de la versión guardada) y la guarda del agregado con los derivados calculados desde las
hijas anidadas se usan tal como las emite build: 48 TODO legítimos y 7 README. Sin G. Apunte: la factory de spring de
purchase-orders pasa `0` a los parámetros de los derivados (sin efecto: el getter de build calcula desde las hijas).

## Gemelas documentales profile-directory-mongo y lot-registry-mongo (`-20261213-2318`, `-20261214-0006`)

lot-registry-mongo: 4×14/14, sin laterales (texto plegado y unicidad en documental). profile-directory-mongo: 4×37/37, y
los CUATRO agentes declararon lo mismo en generator-gaps.yaml: **G163 (neutral, el arnés de los cuatro)**. El script
documental de `ageDeletion` (`ageDeletionScript`) traía su propio `print((function () { … })());` y el `mongoEval` del
arnés lo volvía a envolver: en spring, SyntaxError de mongosh (FL-CRD-007, -B y -C caían en la siembra); en los otros tres,
la última línea no era la cuenta. Su red (MONGO-12 de `mongo-check`) lo ejecutaba en crudo y no por el envoltorio del arnés.
Arreglado sin envolver, y MONGO-12 lo pasa ahora por `printed`.

## Control de G163 (`profile-directory-mongo-20261214-0039`)

4×37/37, sin nada sin declarar ni laterales; nadie toca el arnés (la huella baja de 8 a 6-7 reescritos). **Ciclo cerrado.**

## Gemelas documentales stock-reservation-mongo y card-charges-mongo (`-20261214-0048`, `-0050`)

stock-reservation-mongo: 4×23/23 (con rabbitmq, kafka y snssqs), y los cuatro agentes declararon lo mismo: **G164 (neutral, el
arnés de los cuatro)**, el resto de la familia de G163: `ageDeadlineScript` eran dos sentencias con `;` (inválido dentro del
envoltorio de `mongoEval`) y `expireIdempotencyKeyScript` traía su propio print. Arreglado como una expresión sin envolver,
con una red nueva sin Mongo (`mongo-eval-scripts.test.js`: cada script del arnés, envuelto como `mongoEval` y parseado como
JavaScript) y MONGO-14 en `mongo-check`. El reclamo de reconciliación, la guarda, el outbox documental y los adaptadores de
broker se usan sin rodeos.

card-charges-mongo: 4×11/11 (Stripe y MercadoPago sobre MongoDB). El design-gap de go («un token rechazado en Authorize
sube como 500») es una lectura equivocada del agente: el diseño dice que un rechazo es un cobro failed con su motivo, y el
adaptador de build ya lo devuelve así en los cuatro. Lo provocó el comentario del puerto, que solo nombraba el error de
indisponible: ahora lo dice en los cuatro (`AUTHORIZE_REJECTION_NOTE`). Sin G.

## Control de G164 (`stock-reservation-mongo-20261214-0143`)

4×23/23 con los tres brokers sobre MongoDB, sin nada sin declarar ni laterales; nadie toca el arnés (la huella baja en uno en
nest, dotnet y go). **Ciclo cerrado.**

## Gemelas documentales file-vault-mongo y job-dispatch-cycles-mongo (`-20261214-0200`, `-0202`)

job-dispatch-cycles-mongo: 4×12/12, limpia (los cuatro usan `awaitTimerTick` y el reclamo de cola y de rescate de build).
file-vault-mongo: 4×13/13, con dos huecos del generador:
- **G165 (keel-nest)**: la raíz `Document` chocaba con el `Document` de mongodb que importa el adaptador documental (no
  compilaba); el agente renombró el import sin declararlo (audit en rojo). Import con alias `BsonDocument` en los emisores
  documentales, y sujeto compartido `dispatch-document-root[-mongo]`. El primer intento dejó `table-purges.ts` usando el
  `Document` global del DOM (lo cazó `ts-check`); corregido.
- **G166 (neutral, el arnés de los cuatro)**, que el audit no veía (los reescritos eran pruebas nuevas): `setField` solo
  existía en relacional y los agentes de pruebas mandan usarlo; los cuatro escribieron a mano un `updateOne` adivinando la
  colección (nest recorría todas). Rama documental en los cuatro, con MONGO-15 en `mongo-check`.

## Control de G165 y G166 (`file-vault-mongo-20261214-0256`)

4×13/13, sin nada sin declarar ni laterales. G165: nadie toca el adaptador de nest (sale en verde sin reformar). G166: los
cuatro escenarios de caché usan `setField` del arnés y ningún agente escribe un `updateOne` a mano. **Ciclo cerrado.**

## Gemelas documentales product-catalog-mongo y job-dispatch-cycles-mongo con otel (`-20261214-0310`, `-0312`)

4×37/37 y 4×12/12, sin nada sin declarar ni laterales. Los lotes por elemento, el `?sort=`, la guarda del agregado, la caché,
el reclamo con `findAndModify` y la telemetría (ningún span, métrica ni logger propio) se usan tal como los emite build:
52 TODO legítimos y 6 README. Sin G. Apunte: spring y go consultan el sku antes de crear porque la regla del diseño lo pide
en prosa (la constraint sigue arbitrando; inocuo).

**Con esto, todas las sondas relacionales que tienen sentido en documental tienen gemela** (version-contention no: la
contención del arnés es solo relacional). Balance de las gemelas: 13 sondas × 4 generadores sobre MongoDB; seis huecos del
generador (G160-G166 salvo G162, que es de notas), todos con su control limpio.

## Barrido con Cognito (`case-files-20261214-0323`, `calendar-bookings-20261214-0326`)

case-files y calendar-bookings con `auth: cognito` (el emulador del arnés). calendar-bookings 4×11/11 y case-files 3×13/13 en
spring, nest y dotnet, sin rodeos: nadie fabrica tokens ni llama al emulador por su cuenta; las pruebas usan `tokenFor`,
`tokenWithScope` y `tokenAs` de build. case-files en go no compiló: **G167 (keel-go)**, con ids de cliente generados y
alcance por recurso sin clientes exentos, `caller_scope.go` nombraba `Principal.Client`, que solo existe con clientes que
traducir; el agente paró con razón (los dos archivos son de build). Arreglado, con el sujeto `asset-vault-cognito-no-exempt`
en `go-check --token`. Pendiente sin G: la validación en vivo de Cognito de un agente dejó sin medir `scope`, `aud` y
`client_credentials` (ninguna sonda los ejerce con Cognito).

## Control de G167 (`case-files-20261214-0350`, solo keel-go con Cognito)

13/13, sin nada sin declarar ni laterales: compila y el alcance por recurso con el claim `offices` del emulador funciona.
**Ciclo cerrado.**

## Cognito con clientes máquina (`template-markers-20261214-0523`, `mailer-guard-mongo-20261214-0522`)

(La primera tanda, `-0357`/`-0359`, cayó por el límite de uso: relanzadas.) 4×11/11 y 4×15/15. **G168 (el arnés de los
cuatro)**: con Cognito el `client_id` de un cliente máquina lo genera el proveedor, y los `credentialKeys` de un alta tienen que
llevarlo; el arnés no lo exponía (spring lo tenía privado y dos agentes lo hicieron protected; dotnet lo añadió; nest y go lo
rodearon y lo dieron como design-gap, cinco design-gaps en total que dicen lo mismo). `clientId`/`ClientId`/`s.ClientID`
público en los cuatro y la línea en los agentes de pruebas.

## Control de G168 (`template-markers-20261214-0617`/`-0635`, `mailer-guard-mongo-20261214-0618`/`-0636`)

Las ocho corridas con Cognito en verde (dos tandas: seis cayeron en setup-failed por el límite de sandboxes y se
relanzaron), sin generator-gaps: los agentes siembran los `credentialKeys` con `clientId`/`ClientId`/`s.ClientID` del arnés.
**Ciclo cerrado.** Dos design-gaps de la sonda: FL-VAR-002 sin `totalElements` (ya visto) y una referencia colgante en el
envío sin petición que la alcance (nest). Y uno que era del generador: el `openapi.yaml` derivado declaraba no anulable un
opcional del cuerpo JSON que el servidor acepta a `null`; ahora admite null (salvo lista y `patchNotNull`).

## Telemetría otel con stacks rotados (`file-vault-20261214-0710`, `notification-mailer-mongo-20261214-0713`)

4×13/13 y 4×23/23, sin nada sin declarar ni laterales. Ningún agente añade spans, métricas ni loggers fuera de lo que la
convención permite, ninguno toca los gates, y todos sus adaptadores (S3, publishers, listeners) quedan envueltos por los
decoradores y aspectos de build en los cuatro. Sin G. Apuntes: en go un listener leía el payload y su contrato fuera de
`messaging.Consume` (la guarda dentro); la nota de keel-go dice ahora que la lectura también va dentro. Los cuatro agentes
cablean a mano el despacho de `sendAcceptedNotification` porque el diseño lo dice en prosa y no en `dispatches` (el
mecanismo existe desde DSL 2.21; ninguna comprobación avisa de una regla que nombra otra operación sin declararlo).

## Rotación de calendar-bookings y card-charges (`-20261214-1021`, `-1024`)

(La primera tanda, `-0751`/`-0753`, se perdió: sus sandboxes caducaron durante el límite de uso.) calendar-bookings con los
motores cambiados: 4×11/11; los tres design-gaps de spring son de la sonda (FL-CAL-001 por diferencia, el caso borde de
FL-CAL-003 sin reserva explícita, y el reset de los stubs que también borra los mappings). card-charges con las pasarelas
cruzadas: 4×11/11, y **G169 (keel-dotnet)**: con MercadoPago y una devolución total, las pruebas emitidas de la respuesta
de la devolución usaban la firma de la parcial y no compilaban; el agente las corrigió y lo declaró. Arreglado, con la
variante `payment-checkout-mp-total` en `cs-check`. Los dos design-gaps de spring de card-charges son de la sonda.

## Control de G169 (`card-charges-20261214-1056`, solo keel-dotnet con MercadoPago)

11/11, sin laterales; la prueba emitida de la pasarela compila sin tocarla (la huella baja de 10 a 9). **Ciclo cerrado.**

## Rotación de template-markers, case-files y purchase-orders (`-20261214-1108`, `-1110`, `-1113`)

4×11/11, 4×13/13 y 4×11/11 con los motores cambiados de generador, sin nada sin declarar. Sin G. El único design-gap (spring,
purchase-orders) era del contrato formal: el `openapi.yaml` derivado declaraba anulables `lineCount` y `total`, derivados
estructurados que sin hijas valen 0; ya no lo son (`mayBeNull` de `gen/openapi.js`).

## Rotación de policy-drafts, product-catalog y lot-registry (`-20261214-1122`/`-1138`, `-1124`, `-1127`)

4×12/12 (nest relanzado: setup-failed por el límite de sandboxes), 4×37/37 y lot-registry entera sobre PostgreSQL 4×14/14
(nació sobre MySQL por la collation). Sin nada sin declarar ni laterales. Sin G. **Con esto todas las sondas se han corrido
con al menos dos asignaciones de stack.**
