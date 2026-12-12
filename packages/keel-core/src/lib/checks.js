// El catálogo de las comprobaciones MECÁNICAS de la puerta de diseño: las que decide la
// CLI leyendo los YAML, con id estable.
//
// Por qué hace falta el id. `crossrefs.js` emitía sus 200+ hallazgos como cadenas sueltas
// en español, y eso impedía tres cosas a la vez:
//
//   1. Que la skill `/keel-validate` pueda DECIR qué ya comprueba la CLI sin repetirlo en
//      prosa. Mientras el acoplamiento fue por frases («keel validate ya avisa de X»), las
//      dos mitades divergieron: la skill pedía juzgar el `circuitBreaker` sin `fallback`
//      que la CLI llevaba mecanizado, y trece más como esa.
//   2. Medir la puerta por mutación. Un corpus de diseños rotos a propósito tiene que
//      afirmar «esta mutación dispara ESTE hallazgo y ningún otro», y con cadenas eso
//      significa afirmar sobre substrings que se rompen al retocar una coma. El corpus
//      existe: `test/design-mutations/` (un diseño base en silencio y una mutación por id),
//      y un id nuevo no entra sin la suya — lo exige `test/design-mutations.test.js`.
//   3. Contar. Sin id no hay inventario, y sin inventario no se sabe qué falta.
//
// La frontera con los otros dos catálogos del método:
//
//   - `obligations.js` — lo que el diseño NO decidió. Se cierra en el DSL o se acepta por
//     escrito en `decisions.yaml`. Un hallazgo de aquí se corrige; una obligación se cierra.
//   - el catálogo de revisión (pendiente) — lo que solo un lector puede juzgar, porque el
//     sujeto es prosa y ningún YAML lo contesta.
//
// La prueba para saber si algo pertenece AQUÍ y no allí son cuatro preguntas, y se
// mecaniza solo si las cuatro son sí: ¿la respuesta sale de los YAML sin leer prosa?
// ¿existe un diseño legítimo en el que el hallazgo sea falso (si no, `error`; si sí,
// `warning`)? ¿se puede escribir una mutación que dispare este id y solo este? ¿puede el
// mensaje nombrar el campo concreto que lo cierra?
//
// Migración deliberadamente parcial. Aquí están las comprobaciones que la checklist
// semántica citaba y las que se mecanizaron al podarla; las heredadas entran por
// oportunidad, y lo que impide que su número crezca es `test/checks-ratchet.test.js`.

/**
 * `CHK-<ÁMBITO>-<NOMBRE>`. El ámbito es la capa del DSL a la que mira la comprobación
 * (`MODEL` para lo transversal).
 *
 * - `severity` — `error` bloquea la generación; `warning` no. No es una etiqueta libre:
 *   la decide la segunda pregunta de arriba.
 * - `layer` — dónde se corrige, en lenguaje del diseñador.
 * - `title` — el hallazgo en una línea, para inventarios y tablas.
 * - `closes` — qué hay que escribir para que deje de emitirse.
 * - `nature` — `incoherence` o `undecided`, y la decide una pregunta: ¿el diseño se arregla
 *   CORRIGIENDO algo, o RESPONDIENDO a una pregunta? Una incoherencia se corrige y nada
 *   más. Una decisión no tomada es otra cosa: si nadie la toma, la toma el generador —con
 *   un default que cambia de un stack a otro—, así que se cierra en el DSL o se acepta por
 *   escrito en `decisions.yaml` con su motivo y su `scope`, igual que una obligación. No
 *   bloquea la generación (`validateService().ok` no la mira); cuenta en `keel validate
 *   --ready`. Todo `error` es `incoherence`: lo que bloquea no se acepta.
 * - `waivable` — solo en `undecided`, y solo para decir `false`: no admite aceptación
 *   porque ahí no existe default seguro y «aceptado» significaría «que lo decida el
 *   generador». Las clases que la doctrina ya fija (gap-analysis.md § severidades: el
 *   orden de las colecciones, la autorización) y aquellas en las que el default del
 *   generador depende del stack o de una heurística sobre un nombre.
 */
export const CHECKS = {
  // ─── domain ────────────────────────────────────────────────────────────────
  'CHK-DOMAIN-SINGLE-ID': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'la entidad no declara exactamente un campo con id: true',
    closes: 'marcar un único campo identificador; para una clave compuesta, persistence.naturalKey'
  },
  'CHK-DOMAIN-COLLECTION-CROSSES-AGGREGATE': {
    layer: 'domain',
    severity: 'warning',
    nature: 'incoherence',
    title: 'colección hacia la raíz de otro agregado: composición encubierta',
    closes: 'referenciar por id y proyectar la lectura conjunta, o unir los dos agregados si de verdad son uno'
  },
  'CHK-DOMAIN-INNER-LIFECYCLE': {
    layer: 'domain',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una entidad interna declara máquina de estados propia, compitiendo con su raíz',
    closes: 'gobernar el estado desde las transiciones de la raíz, o sacar la entidad a su propio agregado'
  },

  'CHK-DOMAIN-STATE-NO-TRANSITIONS': {
    layer: 'domain',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un estado del enum del lifecycle no aparece en transitions',
    closes: 'declararlo en lifecycle.transitions: con sus destinos, o con [] si es terminal'
  },
  'CHK-DOMAIN-ENTITY-NO-AGGREGATE': {
    layer: 'domain',
    severity: 'warning',
    nature: 'incoherence',
    title: 'habiendo agregados, una entidad no pertenece a ninguno',
    closes: 'declararla en el agregado al que pertenece, o como agregado propio con ella de raíz'
  },
  'CHK-DOMAIN-RELATION-TO-INNER': {
    layer: 'domain',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una relación apunta a una entidad interna de otro agregado',
    closes: 'referenciar la raíz de ese agregado por id'
  },
  'CHK-DOMAIN-TRANSITION-UNEXECUTED': {
    layer: 'domain',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una transición del lifecycle que ninguna operación ejecuta',
    closes: 'declararla en el transitions de la operación que la ejecuta, o quitarla del lifecycle si nadie la recorre'
  },

  // ─── service ───────────────────────────────────────────────────────────────
  'CHK-SERVICE-PARAM-UNBACKED': {
    layer: 'service',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la prosa nombra un parámetro de despliegue que el manifiesto no declara',
    closes: 'declararlo en service.parameters (con su testValue), o reescribir la regla si el valor no es configuración'
  },

  // ─── use-cases ─────────────────────────────────────────────────────────────
  'CHK-USECASES-DISPATCH-TARGET': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'una operación despacha algo que no es un command de este servicio, o a sí misma',
    closes: 'nombrar en dispatches commands de use-cases distintos de la propia operación'
  },
  'CHK-SECURITY-SCOPING-EXEMPT-CLIENT-UNKNOWN': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'un cliente exento del alcance que no está en serviceClients',
    closes: 'declarar el cliente en serviceClients, o quitarlo de scoping.exemptClients'
  },
  // Autorización por propietario (2.23): todas son errores porque el generador escribe la nota del
  // handler con ellas, y con una pieza que no existe la escribiría sobre nada.
  'CHK-SECURITY-OWNERSHIP-ENTITY': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una regla de propiedad sobre una entidad que domain no declara',
    closes: 'nombrar en ownership una entidad de domain'
  },
  'CHK-SECURITY-OWNERSHIP-OWNER-PATH': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'el dueño de una regla de propiedad no llega a un campo por relaciones a-uno',
    closes: 'escribir en owner un campo de la entidad, o relaciones many-to-one/one-to-one hasta un campo de otra'
  },
  'CHK-SECURITY-OWNERSHIP-NO-CALLER': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una regla de propiedad sin identidad del llamante con la que comparar al dueño',
    closes: 'declarar authentication.callerIdentity'
  },
  'CHK-SECURITY-OWNERSHIP-OPERATION': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una regla de propiedad nombra una operación que use-cases no declara',
    closes: 'nombrar en ownership.<E>.operations operaciones de use-cases'
  },
  'CHK-SECURITY-OWNERSHIP-QUERY-IN-OPERATIONS': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una query listada en ownership.<E>.operations en vez de en reads',
    closes: 'mover la query a ownership.<E>.reads (con su readMiss)'
  },
  'CHK-SECURITY-OWNERSHIP-CALLER-NOT-RECEIVED': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una operación acotada por propiedad no recibe la identidad del llamante',
    closes: 'añadir el campo de callerIdentity al input de la operación'
  },
  'CHK-SECURITY-OWNERSHIP-ERROR-UNDECLARED': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una operación acotada por propiedad no declara el error del rechazo con 403',
    closes: 'declarar en los errors de la operación el code de ownership.<E>.error con http 403'
  },
  'CHK-SECURITY-OWNERSHIP-EXEMPT-ROLE-UNKNOWN': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'un rol exento de una regla de propiedad que no está en el catálogo de roles',
    closes: 'declarar el rol en roles, o quitarlo de ownership.<E>.exemptRoles'
  },
  'CHK-SECURITY-HISTORY-UNSCOPED': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'la lectura por id de una raíz va acotada y la de su historial no',
    closes: 'añadir la query de historial a los reads del mismo bloque de scoping u ownership'
  },
  // La lectura acotada (2.27): errores, porque el generador escribe el predicado del adaptador con ellas, y con una pieza
  // que no existe lo escribiría sobre nada.
  'CHK-SECURITY-READS-OPERATION': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una lectura acotada que no es una query expuesta que devuelva la entidad',
    closes: 'listar en reads queries con endpoint cuya salida sea la entidad acotada (única, lista o página)'
  },
  'CHK-SECURITY-READS-LEVEL': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una lectura acotada cuya regla de acceso no es required ni admin',
    closes: 'dar a la lectura level required o admin, o sacarla de reads'
  },
  'CHK-SECURITY-READS-MISS-ERROR': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una lectura acotada por id no declara el error que su readMiss promete',
    closes: 'con readMiss forbidden, el error del bloque con http 403 en los errors de la lectura; con not-found, un error con http 404'
  },
  'CHK-SECURITY-SCOPING-READ-PATH': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una lectura acotada por scoping no llega por un único camino a-uno a la entidad de over',
    closes: 'una relación many-to-one o one-to-one (una sola cadena) desde lo que devuelve la lectura hasta la entidad de scoping.over'
  },
  'CHK-SECURITY-OPTIONAL-RULE': {
    layer: 'security',
    severity: 'error',
    nature: 'incoherence',
    title: 'una regla level: optional que exige roles, permisos o scopes',
    closes: 'quitar roles, permissions y scopes de la regla, o declararla required'
  },
  'CHK-USECASES-OPTIONAL-CALLER-REQUIRED': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'el campo de la identidad del llamante es required en una operación level: optional',
    closes: 'declarar opcional el campo de callerIdentity en el input de esa operación'
  },
  'CHK-USECASES-STALLED-AFTER-INVALID': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'el plazo de un rescate apunta a un parámetro que no existe, no es entero, o no hay barrido',
    closes: 'nombrar en stalledAfter.parameter un service.parameters de tipo int, en una operación con schedule'
  },
  'CHK-USECASES-IDEM-PARTITION-UNKNOWN': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'el ámbito de una clave de idempotencia nombra un campo que la operación no recibe',
    closes: 'nombrar en partitionBy campos del input (la identidad del llamante lo es)'
  },
  'CHK-USECASES-IDEM-KEYFIELD-NOT-NATURAL': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'la clave de idempotencia en el cuerpo no participa en la clave natural de la entidad que se escribe',
    closes: 'nombrar en keyField el campo de la naturalKey, o en storedIn el campo de la naturalKey en el que acaba la clave (o quitar idempotency y dejar la guarda a la constraint), o aceptar el almacén de claves'
  },
  'CHK-USECASES-IDEM-STOREDIN-UNKNOWN': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'storedIn nombra un campo que la entidad escrita por la operación no tiene',
    closes: 'nombrar en storedIn un campo de la entidad que la operación escribe'
  },
  'CHK-USECASES-IDEM-STOREDIN-NOT-NATURAL': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'storedIn nombra un campo que no participa en la clave natural, así que no lleva a ninguna guarda',
    closes: 'nombrar en storedIn un campo de la naturalKey, o quitar storedIn y quedarse con el almacén de claves'
  },
  'CHK-USECASES-IDEM-SCOPE-UNDECIDED': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una clave de idempotencia elegida por el cliente no dice si es global o por llamante',
    closes: 'declarar idempotency.partitionBy con el campo del llamante, o aceptar que la clave sea global'
  },
  'CHK-USECASES-QUERY-EMITS': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'una operación kind: query publica eventos',
    closes: 'quitar el emits, o declararla kind: command si de verdad produce un hecho'
  },
  'CHK-USECASES-INPUT-GENERATED': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un campo generated/computed aparece en el input de una operación',
    closes: 'sacarlo del input, o quitarle la marca si de verdad es un dato de entrada'
  },
  'CHK-USECASES-COMMAND-NO-ERRORS': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'un command expuesto no declara ningún error',
    closes: 'declarar qué contesta el servicio cuando la operación no se puede aplicar'
  },
  'CHK-USECASES-MULTI-AGGREGATE': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una operación mueve el estado de varios agregados a la vez con frontera por agregado',
    closes: 'dejar que uno se entere por un evento, o revisar la frontera de los agregados'
  },
  'CHK-USECASES-MULTI-AGGREGATE-TX': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una operación mueve varios agregados en una sola transacción (frontera por operación)',
    closes:
      'dejar que uno se entere por un evento, revisar la frontera de los agregados, o aceptar por escrito la transacción conjunta de esa operación'
  },
  // Transversal: la tabla de campos vive en `structural-defaults.js` y el scope nombra el campo,
  // así que se acepta por unidad (`persistence.audit.authorship`, `storage.buckets.<b>.visibility`).
  // Aceptable porque el default está documentado en el schema y es seguro; lo que se pierde sin
  // escribirlo es el rastro de que alguien lo decidió.
  'CHK-MODEL-IMPLICIT-DEFAULT': {
    layer: 'persistence / messaging / storage',
    severity: 'warning',
    nature: 'undecided',
    title: 'un campo del catálogo estructural con default no está escrito: nadie consta que lo decidiera',
    closes: 'escribir el campo explícitamente, aunque sea con el valor por defecto'
  },
  'CHK-MODEL-SENSITIVE-PROJECTED': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una salida proyecta un campo que domain marca sensitive',
    closes: 'exclude del campo, o decir en la descripción por qué ese consumidor sí debe verlo'
  },

  'CHK-USECASES-REPEATABLE-ESCAPES': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'un command repetible por HTTP cuyo efecto sale del proceso no declara guarda',
    closes: 'idempotency en la operación, o una transición de lifecycle que la haga irrepetible'
  },
  'CHK-DEPS-COMPENSATION-DEAD-END': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'una compensación devuelve la entidad a un estado terminal del lifecycle',
    closes: 'elegir el estado del que sí se pueda volver a encargar el trabajo, si eso es lo que el negocio quiere'
  },

  'CHK-API-POST-NO-STATUS': {
    layer: 'api',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'un endpoint POST no declara successStatus',
    closes: 'declarar 201 si crea un recurso, 200 si devuelve un resultado, 202 si responde antes de terminar'
  },
  'CHK-API-CREATED-NO-READ': {
    layer: 'api',
    severity: 'warning',
    nature: 'undecided',
    title: 'un alta responde 201 y ninguna operación lee el recurso por id',
    closes: 'añadir la lectura por id (GET con {id}) si alguien va a seguir el Location, o aceptar en decisions.yaml que el alta no lo lleva'
  },
  'CHK-API-CONCURRENCY-OP-UNKNOWN': {
    layer: 'api',
    severity: 'error',
    nature: 'incoherence',
    title: 'concurrency.operations nombra algo que no es un command con endpoint',
    closes: 'listar en concurrency.operations solo commands de use-cases expuestos por HTTP (en endpoints o por auto)'
  },
  'CHK-API-CONCURRENCY-UNVERSIONED': {
    layer: 'api',
    severity: 'error',
    nature: 'incoherence',
    title: 'una escritura condicional escribe sobre una raíz sin versión, así que no hay ETag que comparar',
    closes: "dar versión a la raíz (optimisticLocking: all, o declared con lockVersion en la raíz) o quitar la operación de concurrency.operations"
  },
  'CHK-API-CONCURRENCY-CREATE': {
    layer: 'api',
    severity: 'error',
    nature: 'incoherence',
    title: 'una escritura condicional no recibe el id de su raíz en la ruta, así que no hay versión previa que comparar',
    closes: 'exponerla en una ruta con el id de la raíz ({id} o {<raíz>Id}), o quitarla de concurrency.operations si es un alta'
  },
  'CHK-API-CONCURRENCY-NO-READER': {
    layer: 'api',
    severity: 'error',
    nature: 'incoherence',
    title: 'ninguna lectura da el ETag de la raíz de una escritura condicional, así que el cliente no tiene de dónde sacarlo',
    closes: 'exponer una query con endpoint cuya salida sea esa raíz, sin lista ni página'
  },
  'CHK-API-NO-SECURITY': {
    layer: 'api',
    severity: 'warning',
    nature: 'undecided',
    // Clase 9 de gap-analysis.md (autorización): no admite «aceptado». Un servicio abierto
    // a propósito lo declara con `access.default: public`, que sigue siendo una línea.
    waivable: false,
    title: 'hay capa api y no hay capa security: ningún endpoint tiene regla de acceso',
    closes: 'declarar la capa security, aunque sea con access.default: public si el servicio es abierto a propósito'
  },
  'CHK-USECASES-COLLECTION-NO-SORT': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    // Clase 5 de gap-analysis.md: el orden de una colección no admite «aceptado». Quien
    // quiere el orden por id lo escribe (`sort: [id]`), y con eso ya está decidido.
    waivable: false,
    title: 'una salida de varios elementos no declara sort',
    closes: "declarar 'sort' en la salida, aunque sea el orden por id"
  },
  'CHK-USECASES-EXCLUDE-EMBED-LEAK': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'un campo que una proyección recorta con `exclude` viaja en otra que embebe la misma entidad',
    closes: "añadir '<relación>.<campo>' al exclude de la operación que lo deja viajar, o aceptarlo en decisions.yaml"
  },
  'CHK-USECASES-CHILD-NOT-IN-INPUT': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'el input deriva de una entidad con hijas, y las hijas no viajan en él',
    closes: 'declarar el input con `fields` si la operación recibe las hijas anidadas, o decir que no las recibe'
  },
  'CHK-USECASES-INPUT-DEFAULT-OVERRIDABLE': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'el input deriva de la entidad y lleva un campo con default que el cliente puede sobreescribir',
    closes: 'sacarlo con input.exclude si es estado del dominio, o aceptar en decisions.yaml que el cliente lo elige'
  },
  'CHK-USECASES-CODE-MULTI-STATUS': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'el mismo code se declara con status HTTP distintos según la operación',
    closes: 'un status por code, o dejar escrito que el mismo nombre cubre dos situaciones distintas a propósito'
  },
  // Los tres de la corrida catalog-extended de 2026-11-07, repetidos en tres y cuatro de las cuatro corridas: cada agente
  // eligió por su cuenta (esta vez, por suerte, lo mismo).
  'CHK-USECASES-SINGLE-NOT-IDENTIFIED': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una consulta de un solo resultado cuya entrada no lo identifica',
    closes: 'buscar por el id, la clave natural o un campo único; devolver una lista; o declarar el criterio en una rule (y aceptarlo en decisions.yaml)'
  },
  'CHK-DEPS-CALL-FIELD-UNSOURCED': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'un campo obligatorio de la llamada de una activación que no sale de la operación que la dispara',
    closes: 'añadirlo a la entrada de la operación, o nombrarlo como el campo del que sale; si sale de otra parte, decirlo y aceptarlo en decisions.yaml'
  },
  'CHK-USECASES-REF-ERROR-ASYMMETRY': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una referencia que un command protege con <ENTIDAD>_NOT_FOUND y otro, que la recibe igual, no',
    closes: 'declarar el mismo error en la operación, o dejar escrito por qué ahí una referencia inexistente no es un error'
  },
  // ─── Los plazos de negocio sobre el estado (DSL 2.26, lifecycle.deadlines) ──────────────────
  'CHK-DOMAIN-CHECK-FIELD-UNKNOWN': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'un check nombra un campo o una relación que no está en la entidad, o una colección de otro agregado',
    closes: 'nombrar un campo, un subcampo de un value object o una relación de la entidad; lo que cruza agregados sigue en invariants'
  },
  'CHK-DOMAIN-CHECK-OP-TYPE': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'un check compara lo que no se puede comparar: un orden sobre algo sin orden, dos tipos distintos o un literal que no es del campo',
    closes: 'comparar números o instantes con lt/lte/gt/gte, y campos del mismo tipo o un literal de ese tipo con eq/ne'
  },
  'CHK-DOMAIN-CHECK-WHEN-STATE': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'la condición de un check no es sobre un enum o boolean de la entidad, o nombra un valor que no tiene',
    closes: 'condicionar sobre un campo enum o boolean de la propia entidad, con valores de ese campo'
  },
  'CHK-DOMAIN-COMPUTED-PATH': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'un derivado estructurado no suma o cuenta una relación a-muchos hacia una hija del agregado, o suma algo que no es numérico',
    closes: 'sum/count sobre una relación one-to-many hacia una entidad interna del agregado, con campos numéricos y el derivado de un tipo numérico; lo demás sigue en prosa'
  },
  'CHK-DOMAIN-CHECK-ERROR-UNDECLARED': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el error de un check no lo declara ninguna operación que escriba la entidad',
    closes: 'declarar el code del check, con su http, en los errors de las operaciones que escriben la entidad'
  },
  'CHK-DOMAIN-DEADLINE-TO-UNDECLARED': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'el destino de un plazo no es una arista del lifecycle desde su estado',
    closes: 'declarar la arista en transitions.<estado>, o corregir to'
  },
  'CHK-DOMAIN-DEADLINE-SINCE-INVALID': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'el campo desde el que se cuenta un plazo no existe o no es un timestamp',
    closes: 'nombrar en since un campo timestamp de la entidad'
  },
  'CHK-DOMAIN-DEADLINE-PARAM-UNKNOWN': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'el parámetro que da la duración de un plazo no existe o no es int',
    closes: 'declararlo en service.parameters como int, o escribir after: { seconds: N }'
  },
  'CHK-DOMAIN-DEADLINE-BY-INVALID': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: 'la operación que caduca un plazo no es un command internal, sin schedule, que recibe el id de la entidad y declara la transición',
    closes: 'corregir by, o la operación: internal: true, sin schedule, el id de la entidad en la entrada y la transición <estado> → to'
  },
  'CHK-DOMAIN-DEADLINE-LATE-UNDECIDED': {
    layer: 'domain',
    severity: 'warning',
    nature: 'undecided',
    // Sin default seguro: rechazar rompe al cliente que llega en el último segundo, admitir vende lo que ya no se tiene,
    // y lo que hiciera el generador dependería de cuándo pasa su cronómetro.
    waivable: false,
    title: 'un plazo que no dice qué pasa con una transición tardía (vencido el plazo y antes de la caducidad)',
    closes: 'lateAction: { error: <CODE> } o lateAction: allow'
  },
  'CHK-DOMAIN-DEADLINE-ERROR-UNDECLARED': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'una operación que saca a la entidad del estado con plazo no declara el error de la acción tardía',
    closes: 'declarar en sus errors el code de lateAction.error, con su http'
  },
  'CHK-PERSIST-DELETION-NOT-ROOT': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'deletion, restorableFor o retention en una entidad que no es la raíz persistida de su agregado',
    closes: 'declararlo en la raíz: una entidad interna nace, se borra y caduca con ella'
  },
  'CHK-PERSIST-RESTORE-UNPAIRED': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'una ventana de restauración sin su operación, o una operación que restaura sin ventana o sin borrado lógico',
    closes: 'restorableFor con deletion: logical en la raíz y un command con restores: <Raíz>, siempre los dos'
  },
  'CHK-PERSIST-RESTORE-ERROR': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'la operación que restaura no declara el error de restaurar pasada la ventana',
    closes: 'declarar en sus errors el code de restorableFor.error, con su http'
  },
  'CHK-PERSIST-LIFECYCLE-PARAM-UNKNOWN': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'la duración de una retención o de una ventana de restauración cita un parámetro que no existe o no es int',
    closes: 'declarar el parámetro en service.parameters con type: int, o escribir la duración literal'
  },
  'CHK-PERSIST-RETENTION-FROM': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'una retención se cuenta desde algo que no es un timestamp de la raíz, o desde el borrado sin borrado lógico',
    closes: "nombrar en from un campo timestamp de la raíz, o 'deleted' con deletion: logical"
  },
  'CHK-PERSIST-RETENTION-REFERENCED': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'una retención borra una raíz que otro agregado referencia',
    closes: 'then: anonymize, que conserva la fila y vacía sus datos personales'
  },
  'CHK-PERSIST-ANONYMIZE-NOTHING': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'una retención anonimiza un agregado sin campos personal',
    closes: 'marcar personal los campos que lo son, o then: delete'
  },
  'CHK-PERSIST-ANONYMIZE-SUBSTITUTE': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'anonimizar no puede vaciar un campo personal obligatorio (no es texto, o su forma no admite el sustituto)',
    closes: 'hacer el campo opcional (se anonimiza a null) o relajar su pattern, enum o maxLength'
  },
  'CHK-PERSIST-HISTORY-NOT-ROOT': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'audit.history nombra una entidad que no es la raíz persistida de un agregado',
    closes: 'nombrar la raíz: el historial es del agregado entero'
  },
  'CHK-PERSIST-HISTORY-NO-SECURITY': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: 'audit.history sin capa security: no hay autor que registrar',
    closes: 'declarar la capa security, o quitar audit.history'
  },
  'CHK-USECASES-HISTORY-UNKNOWN': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'una query lee el historial de una raíz que no lo guarda',
    closes: 'añadir la raíz a persistence.audit.history, o quitar la query'
  },
  'CHK-USECASES-HISTORY-SHAPE': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'output: { history } en algo que no es una query paginada',
    closes: 'kind: query y paginated: true'
  },
  'CHK-USECASES-HISTORY-FILTER': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un historyFilter fuera de una query de historial, con otro tipo o repetido, o un filter en una query de historial',
    closes: 'historyFilter solo en el input de la query de historial: field (string), from y to (timestamp), cada uno una vez'
  },
  // Los lotes (2.30): errores, porque el generador escribe el bucle, la validación de cada elemento y la respuesta con
  // ellos, y con una pieza que no existe los escribiría sobre nada.
  'CHK-USECASES-BATCH-OVER': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'batch.over no nombra un campo list del input cuyo elemento sea un value type con campos',
    closes: 'over: el campo list: true del input que se recorre, de un tipo de domain.types con fields'
  },
  'CHK-USECASES-BATCH-NOT-COMMAND': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'batch en una query, en una operación sin endpoint HTTP o que también entra por otra puerta',
    closes: 'batch solo en un command con endpoint, y que no dispare ninguna suscripción, schedule ni dispatches: el resultado por elemento se devuelve a quien llamó'
  },
  'CHK-USECASES-BATCH-OUTPUT': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'una operación por lotes con un output propio',
    closes: 'output: void; lo que devuelve cada elemento va en batch.output (la respuesta del lote la fija wire-contract.md § Lotes)'
  },
  'CHK-USECASES-BATCH-ITEM-ERRORS': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'itemErrors con un code que la operación no declara, o en un lote all-or-nothing',
    closes: 'declarar el code en errors de la operación, o quitar itemErrors de un lote all-or-nothing (donde todo error revierte el lote)'
  },
  'CHK-USECASES-BATCH-UNBOUNDED': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un lote sin maxItems, o síncrono con más de 1000 elementos',
    closes: 'constraints.maxItems en el campo over (≤ 1000 con execution: sync), o execution: async'
  },
  'CHK-USECASES-BATCH-NO-AUTH': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un lote asíncrono sin capa security: no hay a quién atar el trabajo',
    closes: 'declarar la capa security (el trabajo solo lo lee quien lo creó), o execution: sync'
  },
  'CHK-USECASES-BATCH-KEY-SCOPE': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'la clave de un lote acotada por campos o tomada de un campo: el lote se acota por el dueño del trabajo',
    closes: 'quitar partitionBy y usar keySource client-key o payload-hash (D13 de PLAN-DSL-230-LOTES.md)'
  },
  'CHK-USECASES-BATCH-ASYNC-ATOMIC': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un lote asíncrono todo o nada: un trabajo por partes no se revierte entero',
    closes: 'atomicity: per-item, o partir el lote en lotes sync todo o nada (D14 de PLAN-DSL-230-LOTES.md)'
  },
  'CHK-FIELD-COMPARE-NOT-TEXT': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: '`compare` o `match` sobre un campo que no es texto',
    closes: 'quitarlo: plegar mayúsculas o casar por partes solo tiene sentido en un string o text'
  },
  'CHK-USECASES-MATCH-OUTSIDE-QUERY': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: '`match` fuera del input de una query',
    closes: 'moverlo al filtro de la query: es cómo casa un filtro, y un campo del dominio o de un comando no filtra nada'
  },
  'CHK-USECASES-FILTER-OUTSIDE-QUERY': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: '`filter` o `where` fuera de una query',
    closes: 'moverlo a la query que busca, o quitarlo: un command no devuelve filas que restringir'
  },
  'CHK-USECASES-FILTER-FIELD-UNKNOWN': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un filtro sobre algo que la entidad de la salida no tiene',
    closes: 'nombrar un campo escalar de la entidad, el subcampo de uno de sus value objects o una relación a otra raíz'
  },
  'CHK-USECASES-FILTER-TYPE': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un filtro cuyo operador o valor no casa con el tipo de lo que restringe',
    closes: 'el mismo tipo a los dos lados, los operadores de orden solo sobre números e instantes, y en `where` un valor del campo'
  },
  'CHK-USECASES-FILTER-IN-NOT-LIST': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'un filtro `in` sobre un input que no es una lista',
    closes: "declarar el input 'list: true' del tipo del campo, o usar op: eq"
  },
  'CHK-USECASES-SEARCH-FIELD': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: 'una búsqueda libre que no es un texto o que busca en algo que no es texto',
    closes: 'un input de texto (no una lista) y, en `over`, campos de texto de la entidad o subcampos de texto de sus value objects'
  },
  'CHK-USECASES-SORTABLE-FIELD': {
    layer: 'use-cases',
    severity: 'error',
    nature: 'incoherence',
    title: '`sortable` nombra algo por lo que el cliente no puede ordenar',
    closes: 'campos escalares de la entidad de la salida o subcampos de sus value objects, ni sensitive ni personal, ni de otro agregado, ni listas'
  },
  'CHK-USECASES-SORT-NOT-SORTABLE': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'el orden por defecto de un listado no está entre los que el cliente puede pedir',
    closes: "añadir el campo a 'sortable', o aceptarlo en decisions.yaml si es deliberado"
  },
  'CHK-DOMAIN-SCALE-POLICY-WITHOUT-SCALE': {
    layer: 'domain',
    severity: 'error',
    nature: 'incoherence',
    title: '`scalePolicy` sin `scale` al lado',
    closes: 'declarar la escala a la que se rechaza o se redondea, o quitar la política'
  },
  'CHK-PERSIST-AUDIT-NESTED': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'audit: all sobre un modelo documental, donde las entidades anidadas no lo reciben',
    closes: 'declarar los campos de auditoría de la hija en domain (audit: declared), o aceptar que solo se audita la raíz'
  },

  // Migradas de los avisos sin id (R5 de recomendaciones-diseno.md): el mensaje no cambió,
  // solo ganó id, naturaleza y la forma de cerrarse.
  'CHK-USECASES-EXCLUDE-CROSSES-AGGREGATE': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un exclude con dot-path entra en otro agregado, que se serializa por id',
    closes: 'quitar el dot-path: de otro agregado solo viaja el id, no hay campos anidados que excluir'
  },
  'CHK-USECASES-PAGINATED-NO-POLICY': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una salida paginated sin política de paginación en api',
    closes: 'api.pagination con style, defaultSize y maxSize'
  },
  'CHK-USECASES-INPUT-UNBOUNDED': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un campo del input con fields no lleva la cota que el dominio le pone',
    closes: 'declarar la cota en el input (constraints o el value type que ya la lleva)'
  },
  'CHK-USECASES-CACHE-ON-COMMAND': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una operación con cache que no es kind: query',
    closes: 'quitar cache, o declararla query si de verdad es una lectura'
  },
  'CHK-USECASES-CACHE-STALE-OWN': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'la caché de una lectura no se invalida con los eventos que cambian su entidad',
    closes: 'añadir esos eventos a cache.invalidatedBy, o aceptar por escrito el dato viejo hasta el TTL'
  },
  'CHK-USECASES-EMBED-ASYMMETRY': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'unas salidas de la entidad embeben una relación y otras la devuelven como id plano',
    closes: 'embed en las que falten, o aceptar por escrito que ese listado es más liviano a propósito'
  },
  'CHK-USECASES-FILE-NO-NOT-FOUND': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una operación que devuelve un archivo no declara error para la clave que ya no está',
    closes: 'un error 404 (p. ej. FILE_NOT_FOUND) en la operación'
  },
  'CHK-USECASES-ORPHAN-OP': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una operación sin endpoint, suscripción, schedule ni internal: true',
    closes: 'darle su puerta (endpoint, suscripción o schedule), marcarla internal: true, o quitarla'
  },
  'CHK-USECASES-SCHEDULE-NO-EFFECT': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'un barrido programado sin transitions ni emits: nada que un escenario pueda afirmar',
    closes: 'declarar el efecto (la transición o el evento), o aceptar por escrito que no tiene escenario'
  },
  'CHK-USECASES-IDEMPOTENT-LIST': {
    layer: 'use-cases',
    severity: 'warning',
    nature: 'undecided',
    title: 'una operación idempotente cuya respuesta es una lista o una página',
    closes: 'que devuelva el recurso creado, o aceptar por escrito que la repetición devuelve el estado actual'
  },
  'CHK-API-QUERY-NOT-GET': {
    layer: 'api',
    severity: 'warning',
    nature: 'undecided',
    title: 'una query expuesta con un método distinto de GET',
    closes: 'exponerla con GET, o aceptar por escrito que la entrada no cabe en la URL'
  },
  'CHK-API-COMMAND-GET': {
    layer: 'api',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un command expuesto con GET',
    closes: 'exponerlo con POST, PUT, PATCH o DELETE'
  },
  'CHK-API-BODY-STATUS-ON-VOID': {
    layer: 'api',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un successStatus con cuerpo sobre una operación con output: "void"',
    closes: 'successStatus: 204, o declarar el output'
  },
  'CHK-API-DELETE-NO-STATUS': {
    layer: 'api',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'un DELETE con output sin successStatus: el generador lo daría como 204 y perdería el cuerpo',
    closes: 'declarar el successStatus, o poner output: "void"'
  },

  // ─── security ──────────────────────────────────────────────────────────────
  'CHK-SEC-UNUSED-ROLE': {
    layer: 'security',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un rol declarado que ninguna regla de acceso exige',
    closes: 'quitarlo, o decir qué operación debería pedirlo'
  },
  'CHK-SEC-ORPHAN-PERMISSION': {
    layer: 'security',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un permiso que nadie concede, pide ni exige',
    closes: 'quitarlo, o concederlo a un rol / pedirlo en una regla'
  },
  'CHK-SEC-PUBLIC-COMMAND': {
    layer: 'security',
    severity: 'warning',
    nature: 'undecided',
    title: 'una escritura expuesta con level: public',
    closes: 'subir el nivel de acceso, o dejar escrito por qué es pública a propósito'
  },

  'CHK-SEC-SERVICE-NO-SCOPES': {
    layer: 'security',
    severity: 'warning',
    nature: 'undecided',
    title: "una regla level: service sin scopes: cualquier cliente máquina autenticado la pasa",
    closes: 'los scopes que la regla exige, o aceptar por escrito que vale cualquier cliente'
  },
  'CHK-SEC-SERVICES-PUBLIC': {
    layer: 'security',
    severity: 'warning',
    nature: 'undecided',
    title: "un endpoint audience: services con una regla level: public",
    closes: 'level: service con sus scopes, o aceptar por escrito que no pide credencial de máquina'
  },
  'CHK-SEC-CLIENTS-NO-MACHINE-ENDPOINT': {
    layer: 'security',
    severity: 'warning',
    nature: 'incoherence',
    title: "serviceClients declarados sin ningún endpoint audience: services o both",
    closes: 'exponer a máquinas los endpoints que esos clientes llaman, o quitar los serviceClients'
  },
  'CHK-SEC-CLIENT-SCOPE-UNUSED': {
    layer: 'security',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un serviceClient recibe un scope que ninguna regla exige',
    closes: 'quitárselo (mínimo privilegio), o exigirlo en la regla que lo necesita'
  },
  'CHK-SEC-SCOPE-UNGRANTED': {
    layer: 'security',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un scope que exigen las reglas y no tiene ningún serviceClient',
    closes: 'concedérselo al cliente que llama a esas operaciones'
  },

  // ─── messaging ─────────────────────────────────────────────────────────────
  'CHK-MSG-IDENTITY-RESOLVEDBY-UNDECIDED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    title: 'la identidad de una suscripción no dice contra qué se resuelve, y la de HTTP sí',
    closes: 'declarar identity.resolvedBy (el mismo Entidad.campo que callerIdentity si el emisor se nombra como la credencial), o aceptar la resolución 1:1'
  },
  'CHK-MSG-IDENTITY-SERVICE-CLIENT-UNDECLARED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'por HTTP la identidad es el cliente máquina y la suscripción no dice contra qué resuelve el nombre del emisor',
    closes: 'declarar identity.resolvesTo: serviceClient'
  },
  'CHK-MSG-IDENTITY-SERVICE-CLIENT-NONE': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'identity.resolvesTo: serviceClient y ningún cliente máquina tiene los scopes de la operación',
    closes: 'declarar el serviceClient que publica, o concederle el scope'
  },
  'CHK-MSG-ACK-CODE-UNKNOWN': {
    layer: 'messaging',
    severity: 'error',
    nature: 'incoherence',
    title: 'onFailure.acknowledgeOn nombra un error que la operación disparada no puede dar',
    closes: 'nombrar en acknowledgeOn códigos de los errors de la operación que la suscripción dispara'
  },
  'CHK-MSG-SUB-NO-ONFAILURE': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'una suscripción no declara onFailure',
    closes: 'declarar reintentos y destino de descarte en vez de heredar el default del broker'
  },
  'CHK-MSG-RETRY-AFTER-CLAIM': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    title: 'una suscripción reintenta sobre una operación sin guarda en el dominio: el listener reclama antes y el reintento no ejecuta nada',
    closes: 'declarar la guarda (transición o idempotency payload-field con storedIn), aceptar la pérdida en decisions.yaml o quitar el retry'
  },
  'CHK-MSG-RETRY-NOT-FOUND-UNDECIDED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    title: 'una suscripción con retry dispara una operación que declara un 404 sin decir si ese «no existe» se reintenta',
    closes: 'declarar onFailure.retryNotFound (true: carrera de orden; false: rechazo permanente) o aceptar el default (se reintenta)'
  },
  'CHK-MSG-RETRY-NOT-FOUND-UNUSABLE': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'retryNotFound: true en una suscripción que no puede reintentar el «no existe»',
    closes: 'quitar retryNotFound, o declarar el retry, la guarda en el dominio o el 404 de la operación'
  },
  'CHK-MSG-RETRY-NOT-FOUND-SHARED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'retryNotFound: true en una suscripción que comparte origen (topic y cola de consumo) con otra que no puede reintentar: no se cumple en Kafka ni en RabbitMQ',
    closes: 'retryNotFound: false, o que todas las suscripciones del mismo origen puedan reintentar el «no existe»'
  },
  'CHK-MSG-NO-SCHEMAREF': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'un formato con schema registrado (avro/protobuf) sin schemaRef',
    closes: 'declarar dónde se resuelve el schema'
  },
  'CHK-MSG-KEEL-ENVELOPE-EXTERNAL': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'envelope: keel sobre un canal que posee otro sistema',
    closes: 'declarar la envoltura real de la fuente, salvo que también sea un servicio Keel'
  },
  'CHK-MSG-CHANNEL-TECH-NAME': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el nombre de un canal filtra la tecnología del broker',
    closes: 'nombrarlo por lo que transporta: es el contrato que conoce quien escucha'
  },

  'CHK-MSG-PUBLISH-EXTERNAL': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    title: 'se publica en un canal external, que posee otro sistema',
    closes: 'publicar en un canal propio, o aceptar por escrito el acuerdo con su dueño'
  },
  'CHK-MSG-SHARED-CHANNEL-NO-DISCRIMINATOR': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'varias suscripciones comparten canal sin envoltura Keel y esta no declara discriminator',
    closes: 'contract.discriminator con el dato que distingue sus mensajes'
  },
  'CHK-MSG-EXTERNAL-NO-CONTRACT': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'una suscripción a un canal external sin contract: la forma del mensaje la supondría el generador',
    closes: 'contract con envelope, formato, discriminador e id de deduplicación de la fuente'
  },
  'CHK-MSG-KEEL-MESSAGEID': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'contract.messageId con envoltura keel, cuya identidad ya es metadata.eventId',
    closes: 'quitar contract.messageId: con envelope keel sobra'
  },
  'CHK-MSG-CONTRACT-FIELD-ASSUMED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'undecided',
    title: 'un discriminator o messageId de campo que no está en el payload: se asume que va en la envoltura',
    closes: 'declarar el campo en el payload, o aceptar por escrito que vive en la envoltura de la fuente'
  },
  'CHK-MSG-PAYLOAD-FIELD-UNUSED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un campo del payload de una suscripción que no alimenta el input de la operación',
    closes: 'mapearlo en input, o quitarlo del payload'
  },
  'CHK-MSG-EVENT-NOT-EMITTED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un evento publicado que ninguna operación emite',
    closes: 'emits en la operación que causa el hecho, o quitar el evento'
  },
  'CHK-MSG-SOURCE-UNDECLARED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una suscripción fact cuyo source no está declarado en dependencies',
    closes: 'declarar la dependencia, o nature: request si es una petición dirigida a este servicio'
  },
  'CHK-MSG-CHANNEL-UNUSED': {
    layer: 'messaging',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un canal que ningún evento ni suscripción referencia',
    closes: 'referenciarlo desde su evento o suscripción, o quitarlo'
  },

  // ─── http-clients ──────────────────────────────────────────────────────────
  'CHK-HTTP-TOKENURL-PLACEHOLDER': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el endpoint de tokens de un cliente saliente no es una URL absoluta (un marcador de plantilla)',
    closes: "escribir en 'auth.tokenUrl' la URL del proveedor de identidad de referencia; el generador ya la externaliza por entorno"
  },
  'CHK-HTTP-NO-TIMEOUT': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'una llamada saliente no declara timeoutMs',
    closes: 'declarar cuánto puede esperar quien llama; de ahí cuelgan el retry y el breaker'
  },
  'CHK-HTTP-PATH-NO-PARAMS': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un path con variables {…} sin request.pathParams',
    closes: 'declarar request.pathParams con cada variable del path'
  },
  'CHK-HTTP-TYPED-NO-ROUTE': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una llamada con request/response tipados pero sin method y path',
    closes: 'declarar method y path, para que el generador no tenga que leer la prosa del contract'
  },
  'CHK-HTTP-BREAKER-NO-FALLBACK': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'undecided',
    title: 'un circuitBreaker sin fallback: no está dicho qué hace el servicio con el circuito abierto',
    closes: 'declarar fallback, o aceptar por escrito que con el circuito abierto se falla'
  },
  'CHK-HTTP-RETRY-UNSAFE': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'undecided',
    title: 'se reintenta una escritura ajena sin idempotency: cada reintento repite el trabajo',
    closes: 'idempotency.keyFrom en la llamada, o aceptar por escrito (y en el contract) que reintentar duplica'
  },
  'CHK-HTTP-IDEMPOTENCY-ON-GET': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'incoherence',
    title: 'idempotency en una llamada GET, que no duplica nada',
    closes: 'quitar idempotency de la llamada'
  },
  'CHK-HTTP-APPLIED-ON-UNUSABLE': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'incoherence',
    title: 'appliedOn en una llamada que no devuelve su desenlace o que declara response',
    closes: 'quitar appliedOn, o degradar todas sus activaciones y dejar la llamada sin response'
  },
  'CHK-HTTP-CLIENT-UNUSED': {
    layer: 'http-clients',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un cliente HTTP que ningún need ni activación de dependencies usa',
    closes: 'citarlo desde la dependencia a la que pertenece, o quitarlo'
  },

  // ─── persistence ───────────────────────────────────────────────────────────
  'CHK-PERSIST-ROOT-UNMAPPED': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'una raíz de agregado del dominio no aparece en persistence.entities',
    closes: 'declararla, o dejar escrito por qué no se persiste'
  },
  'CHK-PERSIST-BOUNDARY-DEFAULT': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'per-operation habiendo agregados declarados',
    closes: 'elegir per-aggregate, o dejar escrito que la transacción abarca varios a propósito'
  },
  'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'un índice único condicionado sin un `code` que diga qué significa violarlo',
    closes: 'declarar en la operación que escribe esa entidad un error 409 cuyo code nombre la condición (su familia la da el estado o el campo de `when`)'
  },
  'CHK-PERSIST-CHILD-UNIQUE-CODE': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'un índice único acotado a la colección de una raíz sin un `code` que diga qué significa violarlo',
    closes: 'declarar en la operación que escribe esa entidad un error 409 que nombre el conflicto dentro del padre, o dejarlo y asumir que el choque se trata como carrera'
  },
  'CHK-MSG-INPUT-ENVELOPE-FIELD': {
    layer: 'messaging',
    severity: 'error',
    nature: 'incoherence',
    title: '`subscriptions.<E>.input` lee un campo de la envoltura que no existe o con otro tipo',
    closes: 'usar `metadata.*` solo con envoltura Keel y sobre un campo del input del tipo de la envoltura (eventId y source string, occurredAt timestamp)'
  },
  'CHK-PERSIST-UNIQUE-ERROR-UNDECLARED': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'una unicidad de una entidad con varias que no nombra su error ni se deja deducir por sus campos',
    closes: 'declarar `naturalKeyError` o `error` en el índice, o aceptar por escrito el code canónico del framework'
  },
  'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'la única unicidad (la naturalKey) no nombra su error y ninguno de los 409 de la entidad se deja deducir',
    closes: 'declarar `naturalKeyError` con el 409 que significa la colisión, o aceptar por escrito el code canónico del framework'
  },
  'CHK-PERSIST-UNIQUE-ERROR-UNKNOWN': {
    layer: 'persistence',
    severity: 'error',
    nature: 'incoherence',
    title: '`naturalKeyError` o `indexes[].error` nombra un code que ninguna operación declara con http 409',
    closes: 'declarar ese code en la operación que escribe la entidad, con http 409, o corregir el nombre'
  },

  'CHK-PERSIST-COMPUTED-NATURAL-KEY': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'undecided',
    title: 'la naturalKey de una entidad interna incluye un campo computed que se recalcula en masa',
    closes: 'quitar el campo de la naturalKey, o aceptar por escrito que el recálculo no pasa por un estado intermedio duplicado'
  },
  'CHK-PERSIST-DECLARED-NO-LOCKVERSION': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'incoherence',
    title: "optimisticLocking: declared sin ninguna raíz con lockVersion: equivale a none",
    closes: "declarar lockVersion en las raíces donde el conflicto deba verse, o usar 'all' / 'none' explícitamente"
  },
  'CHK-DEPS-CLOCK-NOT-OBSERVABLE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'la marca de la espera que el barrido lee no la proyecta ninguna salida',
    closes: 'sacarla de `output.exclude` en alguna operación, o aceptar que su único gate es estático'
  },
  'CHK-DEPS-NEED-NO-ONUNAVAILABLE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: "una necesidad servida por un cliente HTTP no declara 'onUnavailable'",
    closes: 'decidir qué ve el cliente con el proveedor caído: fallar con un error propio, degradar o servir el último valor conocido con su edad máxima'
  },
  'CHK-DEPS-EXPOSED-ON-DEMAND-LIST': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'un dato on-demand expuesto en un listado: una llamada al proveedor por elemento',
    closes: "strategy: replicated, o aceptar por escrito el coste por elemento"
  },
  'CHK-DEPS-REPLICA-KEY-NOT-UNIQUE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el keyField de una réplica no es unique en su entidad',
    closes: 'unique: true en el campo que correlaciona la copia con el proveedor'
  },
  'CHK-DEPS-REPLICA-UNPERSISTED': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la entidad de una réplica no aparece en persistence',
    closes: 'declararla en persistence.entities'
  },
  'CHK-DEPS-REPLICA-DUPLICATED': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'dos needs replican la misma entidad',
    closes: 'una sola réplica por entidad, que sirva a los dos usos'
  },
  'CHK-DEPS-ERROR-NOT-IN-OPS': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el error de un need o de una activación no lo declara ninguna de las operaciones que la usan',
    closes: 'declarar ese code en las operaciones de usedBy / triggeredBy'
  },
  'CHK-DEPS-SOURCE-MISMATCH': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una réplica se alimenta de un evento cuyo source no es la dependencia',
    closes: 'que la suscripción declare como source a ese proveedor, o mover la réplica a la dependencia correcta'
  },
  'CHK-DEPS-PUBLISH-WITHOUT-OUTBOX': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'un encargo que viaja publicando con reliability best-effort: con el broker caído se pierde',
    closes: 'publishing.reliability: outbox, o aceptar por escrito que el encargo puede perderse'
  },
  'CHK-DEPS-NO-UNANSWERED-AFTER': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'una reconciliación sin unansweredAfterSeconds: el umbral de silencio no está decidido',
    closes: 'declarar unansweredAfterSeconds, o unansweredAfter enlazado a un service.parameters'
  },
  'CHK-DEPS-UNANSWERED-AFTER-INVALID': {
    layer: 'dependencies',
    severity: 'error',
    nature: 'incoherence',
    title: 'unansweredAfter nombra un parámetro que no existe o que no es un entero',
    closes: 'nombrar en unansweredAfter.parameter un service.parameters de tipo int'
  },
  'CHK-DEPS-UNANSWERED-DUPLICATES-PARAMETER': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el umbral de silencio está en segundos en la activación y en un parámetro en las reglas del barrido',
    closes: 'enlazar el parámetro con unansweredAfter: { parameter, unit } en vez de unansweredAfterSeconds'
  },
  'CHK-DEPS-RECONCILE-NO-WAIT-STATE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una reconciliación sin estado de espera: ninguna operación que encarga mueve un lifecycle',
    closes: 'la transición que deja la entidad esperando, o quitar reconciledBy si el desenlace se conoce en el acto'
  },
  'CHK-DEPS-AWAITING-CREATEDAT': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'la marca de espera es createdAt: mide desde que nació la entidad, no desde el encargo',
    closes: 'un campo propio que estampe la operación que encarga, o aceptar por escrito que las dos cosas ocurren a la vez'
  },
  'CHK-DEPS-RECONCILE-UNLINKED': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el barrido de reconciliación no toca lo que reconcilia',
    closes: 'la transición de salida sobre la entidad que espera, o el reintento o la compensación del encargo'
  },
  'CHK-DEPS-RECONCILE-NO-INDEX': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'el barrido busca por el estado de espera y ningún índice empieza por ese campo',
    closes: 'un índice [estado, marca de espera] en persistence, o aceptar por escrito el recorrido completo'
  },
  'CHK-DEPS-COMPENSATION-EXTERNAL-NO-MESSAGEID': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'una compensación sobre canal externo que solo frena la reentrega con el guard de lifecycle',
    closes: 'contract.messageId en la suscripción, o aceptar por escrito que cada reentrega acaba en la DLQ'
  },
  'CHK-DEPS-COMPENSATION-NO-RETRY': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'la suscripción de una compensación no reintenta: una llegada fuera de orden va a la DLQ',
    closes: 'onFailure.retry con backoff, o aceptar por escrito la intervención manual'
  },
  'CHK-DEPS-COMPENSATION-SILENCE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'el encargo compensado no tiene reconciliación: si el evento de fallo no llega, nadie lo deshace',
    closes: 'reconciledBy en la activación que se deshace, o aceptar por escrito esa deuda'
  },
  'CHK-DEPS-COMPENSATION-DLQ-NO-RERUN': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'lo que la compensación manda a la DLQ no tiene forma declarada de reejecutarse',
    closes: 'exponer la operación por HTTP o declarar una reconciliación que lo barra, o aceptar por escrito la vía manual'
  },
  'CHK-DEPS-COMPENSATION-NO-RESTORE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'la compensación no devuelve el estado que movió el encargo que deshace',
    closes: 'la transición de vuelta en la operación compensadora'
  },
  'CHK-DEPS-COMPENSATION-PROVIDER-UNTOLD': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'el fallo lo publica un tercero y nada en el diseño se lo dice al proveedor del encargo',
    closes: 'la activación de vuelta con triggeredBy de la operación compensadora, o aceptar por escrito esa deuda'
  },
  'CHK-DEPS-SAGA-INCOMPLETE': {
    layer: 'dependencies',
    severity: 'warning',
    nature: 'undecided',
    title: 'una operación encarga a varios proveedores y solo declara cómo deshacer parte',
    closes: 'la compensación de los encargos que faltan, o aceptar por escrito esa deuda'
  },

  // ─── escenarios de validación ──────────────────────────────────────────────
  // Todas AVISO, sin excepción. El sujeto es un documento en prosa: lo que se busca es
  // una señal, y no encontrarla nunca demuestra que no está. Es la misma regla que
  // gobierna las nueve comprobaciones que ya leían este archivo, razonada en
  // `docs/validation-scenarios.md § Lo que se comprueba solo`. La matriz de cobertura es
  // markdown estructurado y tienta a subirla a error; no se hace, porque un documento con
  // otro formato dejaría de poder generarse por una tabla.
  'CHK-SCEN-MATRIX-MISSING-OP': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una operación del diseño no aparece en la matriz de cobertura',
    closes: 'añadir su fila con los flujos que la ejercitan, o escribir el flujo que falta'
  },
  'CHK-SCEN-MATRIX-UNKNOWN-OP': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la matriz nombra una operación que el diseño no declara',
    closes: 'corregir el nombre, o quitar la fila si la operación desapareció del diseño'
  },
  'CHK-SCEN-MATRIX-DANGLING-FL': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la matriz cita un flujo que ningún escenario define',
    closes: 'escribir el escenario, o corregir el id en la matriz'
  },
  'CHK-SCEN-DANGLING-REF': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la prosa de los escenarios cita un flujo que ningún escenario define',
    closes: 'escribir el escenario, o quitar la referencia (suele quedar al recortar un documento)'
  },
  'CHK-SCEN-MATRIX-EMPTY-ROW': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una fila de la matriz no cita ningún flujo',
    closes: 'citar los FL- que la ejercitan, o escribir el flujo que falta'
  },
  'CHK-SCEN-ROUTE-UNSERVED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un escenario llama a una ruta que no es la que se sirve (p. ej. sin la versión que el generador añade al basePath)',
    closes: 'escribir en el escenario la ruta servida, o versionar el basePath en api.keel.yaml'
  },
  'CHK-SCEN-ERROR-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `error` declarado no aparece en ningún escenario `FL-`',
    closes: 'un caso borde que lo provoque, con su code y su status'
  },
  'CHK-SCEN-PRECONDITION-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una escritura condicional no tiene escenario `FL-` del 412',
    closes: 'un escenario que nombre la operación y la ejercite con un If-Match viejo: dos lecturas, dos escrituras separadas, la segunda con 412'
  },
  'CHK-SCEN-READ-SCOPE-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una lectura acotada no tiene escenario `FL-` de la fila ajena',
    closes: 'un escenario con dos llamantes que nombre la lectura: la fila del otro no aparece (ni cuenta en el total), o su readMiss por id'
  },
  'CHK-SCEN-HISTORY-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una query de historial no tiene escenario `FL-`',
    closes: 'un escenario que escriba y después llame a la query, afirmando qué entradas deja cada cambio'
  },
  'CHK-SCEN-BATCH-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una operación por lotes no tiene escenario `FL-` de fallo parcial',
    closes: 'un escenario que nombre la operación con un elemento que falla: con per-item, el 207 con ese elemento failed y los demás confirmados; con all-or-nothing, el error y que no se confirmó ninguno'
  },
  'CHK-SCEN-SORTABLE-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una query con `sortable` no tiene escenario `FL-` que pida `?sort=`',
    closes: 'un escenario que nombre la query y pida uno de sus campos de sortable con ?sort=, afirmando el orden de la página'
  },
  'CHK-SCEN-DELETION-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un borrado lógico no tiene escenario `FL-` de lo que se ve después',
    closes: 'un escenario que nombre la raíz o su restauración y afirme el 404, que no aparece en el listado o que su clave se puede volver a usar'
  },
  'CHK-SCEN-RETENTION-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una retención no tiene escenario `FL-`',
    closes: 'un escenario que nombre la raíz y describa qué se purga o se anonimiza pasado el plazo y qué sigue'
  },
  'CHK-SCEN-UNOBSERVABLE-RETRY': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `Then` afirma que NO hubo reintentos, que desde fuera no se ve',
    closes: 'dejar la mitad observable (que no hay descarte) y quitar la que no lo es'
  },
  'CHK-SCEN-STATE-UNREACHED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un estado del lifecycle que ningún escenario alcanza',
    closes: 'el escenario que lleva la entidad a ese estado, o revisar si el estado sobra'
  },
  'CHK-SCEN-OP-COUNT': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `Then` cuenta las operaciones bajo una ruta y la cuenta no casa con `api`',
    closes: 'corregir el número, o nombrar las operaciones en vez de contarlas'
  },
  'CHK-SCEN-EVENT-PAYLOAD-PARTIAL': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `Then` enumera el payload de un evento y se deja campos que `messaging` declara',
    closes: 'nombrar los que faltan con su valor, o decir expresamente que no viajan'
  },
  'CHK-SCEN-AUDIT-NOT-EXPOSED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `Then` afirma en la respuesta un campo de auditoría (`createdAt`, `createdBy`…) cuya política no es `declared`',
    closes: "pasar el eje de `audit` a 'declared' con los campos reservados en domain, o quitar el campo del Then"
  },
  'CHK-SCEN-NEED-NOT-EXPOSED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `Then` afirma en la respuesta el dato de un `need` que no declara `exposedAs`',
    closes: 'declarar `exposedAs` en el need, o quitar del Then lo que devolvió el proveedor'
  },
  'CHK-SCEN-ORDER-BY-MUTATED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un `Then` afirma una posición en un listado ordenado por un campo que cambia con cada escritura',
    closes: 'que el Given diga en qué orden ocurre la ÚLTIMA escritura de cada fila, no solo en qué orden se crearon'
  },
  'CHK-SCEN-ORDER-UNDECLARED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un escenario o la convención de orden afirma un orden de colección que el `sort` de la salida no declara',
    closes: "declarar ese orden en 'output.sort', o corregir el escenario para que afirme el orden declarado"
  },
  'CHK-PERSIST-NATURALKEY-IS-ID': {
    layer: 'persistence',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la natural key de una entidad incluye su propia identidad, que ya es única',
    closes: "quitar la 'naturalKey', o nombrar en ella el campo de negocio que identifica la fila"
  },
  'CHK-SCEN-PAGE-TOTALS': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un escenario o la convención de paginación da totales distintos de cero a una página vacía o fuera de rango',
    closes: 'escribir la página vacía o fuera de rango con items [], totalElements 0 y totalPages 0, como el contrato del cable'
  },
  'CHK-SCEN-PROJECTION-UNKNOWN-FIELD': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una proyección enumerada en la convención nombra un campo que la entidad no declara',
    closes: 'declarar el campo o la relación en domain, o quitarlo de la proyección'
  },
  'CHK-SCEN-CONVENTION-UNBACKED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una convención de determinación dicha en prosa que el YAML no declara (o contradice)',
    closes: 'declararla en la propiedad del DSL que la sostiene, para que el generador la vea'
  },

  // Las señales de MECANISMO: cada una busca en el texto el escenario que distingue la garantía
  // de su ausencia (el canal caído, la carrera, la segunda réplica…). Todas son aviso, como
  // todo lo que lee este documento, e incoherencia: se cierran escribiendo el escenario.
  'CHK-SCEN-OUTBOX-UNAVAILABLE': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: "reliability: outbox sin escenario con el canal indisponible",
    closes: 'un escenario que, con el canal caído, afirme que la mutación responde igual y el evento llega una vez al volver'
  },
  'CHK-SCEN-OUTBOX-EXHAUSTED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: "reliability: outbox sin escenario del evento que el relay abandona",
    closes: 'un escenario que agote los reintentos del relay y afirme que el servidor lo dice y el evento no sale'
  },
  'CHK-SCEN-RESCUE-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un barrido que saca filas de un estado en vuelo sin escenario de rescate',
    closes: 'los dos escenarios: el que rescata la fila atascada y el que deja en paz la recién entrada'
  },
  'CHK-SCEN-RECONCILE-EXPIRED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una reconciliación sin escenario de espera agotada',
    closes: 'un escenario que fabrique el silencio del proveedor y afirme las dos mitades de rendirse'
  },
  'CHK-SCEN-IDEM-RACE': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una operación idempotente sin escenario de dos peticiones a la vez con la misma clave',
    closes: 'un escenario de carrera: disyunción cerrada de resultados más un conteo que afirme un solo recurso'
  },
  'CHK-SCEN-CLUSTER-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un barrido cuyo duplicado es observable sin escenario con dos instancias',
    closes: 'un escenario con varias filas, dos réplicas vivas y un Then que cuente el efecto una vez por fila'
  },
  'CHK-SCEN-REDELIVERY-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una suscripción con guarda contra la reentrega sin escenario que reentregue',
    closes: 'un escenario que entregue el mismo messageId otra vez y afirme que no hay segundo efecto'
  },
  'CHK-SCEN-COMPENSATION-UNCOVERED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'una compensación cuyo evento no nombra ningún escenario',
    closes: 'los tres escenarios: el efecto completo, la reentrega sin segundo efecto y la doble entrega simultánea'
  },
  'CHK-SCEN-COMPENSATION-NO-REDELIVERY': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'los escenarios de una compensación no cubren la reentrega',
    closes: 'un escenario que entregue el mismo mensaje otra vez y afirme que no hay segundo efecto'
  },
  'CHK-SCEN-COMPENSATION-NO-CONCURRENT': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'los escenarios de una compensación no cubren la doble entrega simultánea',
    closes: 'un escenario que entregue el mismo mensaje dos veces a la vez y afirme el mismo efecto único'
  },
  'CHK-SCEN-UNDECLARED-CLIENT': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un escenario nombra un cliente máquina que serviceClients no declara',
    closes: 'declarar ese serviceClient con su mínimo privilegio, o corregir la prosa para que nombre uno declarado'
  },
  'CHK-SCEN-UNDECLARED-ROLE': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un escenario nombra un rol que security.roles no declara',
    closes: 'declarar el rol, o corregir la prosa para que nombre uno declarado'
  },

  'CHK-SCEN-FLOW-REVIEW-EXHAUSTED': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el careo agotó su presupuesto de pasadas y sigue habiendo hallazgos abiertos',
    closes: 'decidir cada hallazgo (scenario, design o accepted con su motivo) — no lanzar otra pasada: si siguen saliendo clases nuevas, el diseño no está listo para cerrarse'
  },
  'CHK-SCEN-FLOW-REVIEW-STALE': {
    layer: 'validation-scenarios',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el careo de flujos falta, se hizo sobre otros escenarios o tiene hallazgos sin resolver',
    closes: 'lanzar el agente keel-flow-review y decidir cada hallazgo en flow-review.yaml (scenario, design o accepted con su motivo)'
  },

  // ─── contratos derivados (/keel-docs) ──────────────────────────────────────
  // AVISO: un derivado desviado se regenera, no bloquea el diseño del que salió.
  'CHK-DOCS-OPENAPI-DRIFT': {
    layer: 'docs',
    severity: 'warning',
    nature: 'incoherence',
    title: 'openapi.yaml no dice lo mismo que api y use-cases (rutas, métodos, status)',
    closes: 'regenerarlo con /keel-docs; si la desviación es deliberada, el que cambia es el diseño'
  },
  'CHK-DOCS-ASYNCAPI-DRIFT': {
    layer: 'docs',
    severity: 'warning',
    nature: 'incoherence',
    title: 'asyncapi.yaml no dice lo mismo que messaging (canales, eventos, campos del payload)',
    closes: 'regenerarlo con /keel-docs'
  },
  'CHK-DOCS-POSTMAN-DRIFT': {
    layer: 'docs',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la colección Postman no casa con los flujos o afirma un status que el endpoint no puede dar',
    closes: 'regenerarla con /keel-docs: una carpeta por flujo, y cada request con el status de SU paso'
  },

  // ─── storage ───────────────────────────────────────────────────────────────
  'CHK-STORAGE-NO-MAXSIZE': {
    layer: 'storage',
    severity: 'warning',
    nature: 'undecided',
    waivable: false,
    title: 'un bucket no declara maxSizeMb',
    closes: 'declarar el tope: es la otra mitad del contrato de subida que ya declara allowedContentTypes'
  },
  'CHK-STORAGE-BUCKET-UNUSED': {
    layer: 'storage',
    severity: 'warning',
    nature: 'incoherence',
    title: 'un bucket que ningún campo file referencia',
    closes: 'referenciarlo desde el campo file que lo usa, o quitarlo'
  },
  'CHK-STORAGE-NO-SIGNED-TTL': {
    layer: 'storage',
    severity: 'warning',
    nature: 'undecided',
    title: 'un bucket private sin signedUrlTtlSeconds: la caducidad del enlace firmado no está decidida',
    closes: 'declarar signedUrlTtlSeconds'
  },

  // ─── mail ──────────────────────────────────────────────────────────────────
  'CHK-MAIL-OP-UNGUARDED': {
    layer: 'mail',
    severity: 'warning',
    nature: 'undecided',
    title: 'una operación que manda correo sin idempotency ni transición: repetirla manda dos',
    closes: 'idempotency en la operación o una transición que la haga irrepetible, o aceptar por escrito el duplicado'
  },
  'CHK-MAIL-SENDER-NO-FALLBACK': {
    layer: 'mail',
    severity: 'warning',
    nature: 'undecided',
    title: "sender: data sin fallback: si el dato no resuelve, el correo no sale",
    closes: 'declarar sender.fallback, o aceptar por escrito que se falla cerrado'
  },
  'CHK-MAIL-HTML-NO-TEXT': {
    layer: 'mail',
    severity: 'warning',
    nature: 'undecided',
    title: "delivery.parts con html y sin text: los filtros antispam lo penalizan",
    closes: "añadir 'text' a delivery.parts, o aceptar por escrito el riesgo"
  },
  'CHK-MAIL-NO-DECLARED-VARIABLES': {
    layer: 'mail',
    severity: 'warning',
    nature: 'undecided',
    title: "templating: data sin declaredVariables: una variable que falte sale como hueco",
    closes: 'templating.declaredVariables: true, o aceptar por escrito que no se valida'
  },

  // ─── payments ──────────────────────────────────────────────────────────────
  'CHK-PAYMENTS-OP-UNKNOWN': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'la capa payments nombra una operación que no existe en use-cases',
    closes: 'declarar la operación o corregir el nombre'
  },
  'CHK-PAYMENTS-FLOW-MISMATCH': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'el flujo de cobro y sus piezas no casan (capture/authorized con single-step, o sin ellas con authorize-capture)',
    closes: 'declarar capture y outcomes.authorized con authorize-capture, o quitarlos con single-step'
  },
  'CHK-PAYMENTS-CAPABILITY-UNBACKED': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'una capacidad declarada sin la pieza que la usa, o una pieza que exige una capacidad no declarada',
    closes: 'declarar la capacidad junto con su pieza, o quitar las dos'
  },
  'CHK-PAYMENTS-FIELD-UNKNOWN': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'un campo de la capa payments no está en el input de su operación, o no tiene el tipo que exige',
    closes: 'declarar el campo en el input con el tipo correcto, o corregir el nombre'
  },
  'CHK-PAYMENTS-SAVED-CARD-UNSOURCED': {
    layer: 'payments',
    severity: 'warning',
    nature: 'incoherence',
    title: 'el medio guardado lleva un resumen obligatorio que no informa nadie: ni el input ni savePaymentMethod.cardDetails',
    closes: 'declarar savePaymentMethod.cardDetails: <campo>, o hacer el campo opcional si la pasarela no lo informa'
  },
  'CHK-PAYMENTS-RECORD-UNKNOWN': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'record nombra una entidad o un campo que no existe, o con el tipo equivocado',
    closes: 'declarar la entidad y sus campos (gatewayRef string, awaitingSince timestamp) en domain'
  },
  'CHK-PAYMENTS-FAILURE-VOCABULARY': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'el enum del motivo de fallo no es el vocabulario neutro: cada pasarela fallaría distinto',
    closes: 'declarar el enum con exactamente los valores de FAILURE_REASONS (docs/dsl/payments.md)'
  },
  'CHK-PAYMENTS-INFLIGHT-INVALID': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'el estado en vuelo de una acción no existe, la acción no entra en él o su desenlace no sale de él',
    closes: 'declarar el estado en el lifecycle, la transición de la acción hacia él y la del desenlace desde él'
  },
  'CHK-PAYMENTS-REFERENCE-UNGUARDED': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'la referencia del cobro no es clave natural del registro: nada impide el doble cargo',
    closes: 'incluir el campo en la naturalKey de la entidad del registro (o marcarlo unique en domain)'
  },
  'CHK-PAYMENTS-ASYNC-NEEDS-OFF-SESSION': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'el cobro entra por una suscripción sin la capacidad off-session: por evento no hay cliente presente',
    closes: "declarar 'off-session' (con savePaymentMethod y charge.source.saved), o quitar la suscripción"
  },
  'CHK-PAYMENTS-OUTCOME-SILENT': {
    layer: 'payments',
    severity: 'warning',
    nature: 'undecided',
    title: 'el cobro se pide por evento y este desenlace no emite nada: quien lo pidió no se entera',
    closes: 'que la operación del desenlace emita un evento, o aceptar por escrito que el solicitante consulta'
  },
  'CHK-PAYMENTS-OUTCOME-NO-TRANSITION': {
    layer: 'payments',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la operación de un desenlace no mueve el lifecycle del registro',
    closes: 'declarar la transición de la entidad del registro en la operación del desenlace'
  },
  'CHK-PAYMENTS-OUTCOME-EXPOSED': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'la operación de un desenlace no es internal: un cliente podría marcar un cobro como pagado',
    closes: 'internal: true en la operación del desenlace'
  },
  'CHK-PAYMENTS-OUTCOME-INPUT-UNBACKED': {
    layer: 'payments',
    severity: 'warning',
    nature: 'undecided',
    title: 'la operación de un desenlace recibe un dato que la capa no nombra: el generador no sabe de dónde sale',
    closes: 'quitar el campo del input y decidirlo en la operación, o aceptar por escrito que lo escribe el handler'
  },
  'CHK-PAYMENTS-OUTCOME-MISSING': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'una acción declarada sin la operación que aplica su desenlace (refunded, canceled)',
    closes: 'declarar outcomes.refunded con refund, y outcomes.canceled con void o authorize-capture'
  },
  'CHK-PAYMENTS-REJECTED-ERROR-UNKNOWN': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'onRejected responde con un error que la operación de la acción no declara',
    closes: 'añadir el code a los errors de la operación, o nombrar en onRejected.error uno que ya declare'
  },
  'CHK-PAYMENTS-REFUND-REFERENCE-UNSTORED': {
    layer: 'payments',
    severity: 'warning',
    nature: 'incoherence',
    title: 'la referencia de la devolución no se guarda en ninguna parte: el barrido no puede consultar la devolución en vuelo',
    closes: "declarar el campo de refund.reference en la entidad del registro o en la hija de las devoluciones"
  },
  'CHK-PAYMENTS-SWEEP-INVALID': {
    layer: 'payments',
    severity: 'error',
    nature: 'incoherence',
    title: 'el barrido de reconciliación no corre por el reloj o es una lectura',
    closes: "declarar 'schedule' en la operación del barrido, y que sea command"
  }
};

export const checkIds = () => Object.keys(CHECKS);

export function checkFor(id) {
  return CHECKS[id];
}
