// Las decisiones que un diseño ABRE al declarar algo, y que nadie echa de menos si no se cierran.
//
// Por qué existe este módulo. El método ya tiene el modelo entero —las 17 clases de
// `assets/skills/keel-design/references/gap-analysis.md`, con su disparador, su severidad y su
// cierre— pero vive en la conversación: no deja artefacto, nada comprueba que se ejecutara, y la
// propia clase 16 admite que con el contexto compactado el registro desaparece. En paralelo,
// `crossrefs.js` detecta decenas de estas decisiones y las emite como avisos que `keel validate`
// imprime justo antes de escribir «✔ Servicio válido». El resultado es el que documentan las
// corridas de `info/`: el mismo hueco reportado como `designGap` cuatro corridas seguidas, ya con
// un agente escribiendo Java.
//
// Una obligación es eso mismo con un **id estable**. El id es lo que hace posibles las tres cosas
// que faltaban: exentarla por escrito (`decisions.yaml`), contarla en el catálogo de diseños, y
// seguirle la pista entre corridas.
//
// Esto es doctrina del MÉTODO, no de un generador concreto: por eso vive en core, igual que
// `framework-errors.js`. La prosa que acompaña a esta tabla está en
// `assets/core/docs/design-obligations.md`, y `test/obligations.test.js` comprueba que las dos
// digan lo mismo.

/**
 * `kind` — de dónde sale la respuesta, que decide quién puede comprobarla:
 *
 *   decision  un dato que el diseño podía declarar y no declaró. Derivable del YAML, así que lo
 *             emite `crossrefs.js`.
 *   scenario  un `FL-*` que `validation-scenarios.md` debe contener. Se detecta leyendo el
 *             documento, con las limitaciones de leer texto: por eso el mensaje dice «no
 *             encuentro», nunca «no existe».
 *   review    lo que solo un lector puede juzgar (prosa que promete un estado que la entidad no
 *             puede representar). NO se mecaniza: la fila existe para que `/keel-validate` la
 *             recorra y dé veredicto por id, que es lo que hoy no hace.
 *
 * `waivable: false` recoge la regla dura que ya está escrita en gap-analysis.md § severidades:
 * hay clases que no admiten «aceptado» porque ahí no existe default seguro, y aceptarlas
 * significaría dejárselo al generador.
 */
import { SCENARIOS_FILE } from './spec-files.js';

export const OBLIGATIONS = {
  'OBL-IDEM-RACE-CODE': {
    gapClass: 4,
    when: 'use-cases: alguna operación declara `idempotency`',
    kind: 'decision',
    waivable: true,
    title: 'la carrera de la clave de idempotencia no tiene `code` nombrado',
    closes: 'un `code` de la familia KEY_IN_PROGRESS en `errors`, con status 409, o exención razonada',
    doc: 'framework-errors.md'
  },

  'OBL-IDEM-REUSE-CODE': {
    gapClass: 4,
    when: 'use-cases: alguna operación declara `idempotency`',
    kind: 'decision',
    waivable: true,
    title: 'el desenlace «misma clave, otro cuerpo» no tiene `code` nombrado',
    closes: 'un `code` de la familia KEY_REUSED en `errors`, con status 409, o exención razonada',
    doc: 'framework-errors.md'
  },

  'OBL-IDEM-KEY-REQUIRED': {
    gapClass: 4,
    when: 'use-cases: alguna operación declara `idempotency` con `keySource: client-key`',
    kind: 'decision',
    waivable: true,
    title: 'no está decidido qué pasa si el cliente NO manda la cabecera',
    closes:
      'un `code` con status 400 que exija la cabecera, o exención razonada de que sin ella se ejecuta sin deduplicar',
    doc: 'framework-errors.md'
  },

  'OBL-DECIMAL-SCALE-POLICY': {
    gapClass: 12,
    when: 'domain/use-cases: un decimal con `scale` llega al `input` de alguna operación',
    kind: 'decision',
    waivable: true,
    title: 'no está decidido qué pasa con un importe de entrada con más decimales que su escala',
    closes: '`constraints.scalePolicy: reject | round` donde vive la escala, o exención razonada (el generador redondea)',
    doc: 'dsl/domain.md'
  },

  'OBL-OUTCOME-NEGATIVE-UNDECIDED': {
    gapClass: 13,
    when: 'dependencies: una activación con `awaits: outcome` cuya llamada devuelve un campo booleano',
    kind: 'decision',
    waivable: true,
    title: 'el desenlace NEGATIVO de la llamada no está decidido',
    closes:
      'un `code` en los `errors` de la operación que la dispara, o exención razonada de que el caso negativo se trata como el `fallback`',
    doc: 'design-obligations.md'
  },

  'OBL-GUARD-UNOBSERVABLE': {
    gapClass: 12,
    when: 'mail: una operación de `sentBy` con estado EN VUELO no tiene puerta propia (ni endpoint, ni schedule, ni subscription)',
    kind: 'decision',
    waivable: true,
    title: 'la guarda del efecto irreversible no la puede observar ningún escenario',
    closes: 'una puerta propia para la operación, o exención razonada que diga que su única verificación es el gate estático',
    doc: SCENARIOS_FILE
  },

  'OBL-CALLER-IDENTITY': {
    gapClass: 9,
    when: 'security: se declara `serviceAuth` (clientes máquina) y alguna operación recibe campos de entrada',
    kind: 'decision',
    // Es exentable, y la exención es legítima: hay servicios donde quién llama no participa en el
    // trabajo (un conversor, un validador de formato). Lo que no es legítimo es no haberlo
    // decidido, porque el default de no decidir NO es neutro: el campo que atribuye el trabajo a
    // un sistema se queda en el cuerpo de la petición, y entonces cualquier cliente autenticado
    // puede escribir la clave de OTRO y operar sobre sus datos. El mecanismo existe entero
    // —`callerIdentity` marca el campo, build le pone @JsonIgnore y lo estampa el controller
    // desde la credencial— y ningún diseño lo había declarado jamás: 9 con `serviceAuth`, 0 con
    // `callerIdentity`. Un mecanismo que nadie usa porque nadie lo pide.
    waivable: true,
    title: 'con clientes máquina, no está decidido si la identidad del llamante entra en el trabajo',
    closes:
      '`authentication.callerIdentity` nombrando el campo del input que la recibe y de dónde sale (el cliente máquina o un claim), o exención razonada si quién llama no participa en el trabajo',
    doc: 'dsl/security.md'
  },

  'OBL-RESOURCE-SCOPE': {
    gapClass: 9,
    when: 'use-cases: una operación protegida por rol declara un error 403',
    kind: 'decision',
    // La única no exentable del catálogo, y la razón es la que da gap-analysis para toda la
    // clase 9: aquí no existe un default seguro. «Aceptado» significaría que el generador
    // decide quién alcanza qué, y lo que decide por omisión es que todo el mundo alcanza
    // todo — un servidor que sirve a cualquier titular del rol los recursos de todos los
    // inquilinos, con el 403 de su contrato sin que nada lo produzca.
    waivable: false,
    title: 'un 403 que nada de lo declarado puede producir',
    closes:
      '`authentication.scoping` con el claim que acota, `ownership` con el campo del dueño (2.23), o retirar ese 403 si el permiso no se acota por recurso',
    doc: 'dsl/security.md'
  },

  'OBL-ENTITY-UNREACHABLE': {
    gapClass: 14,
    when: 'domain: una raíz de agregado —o una entidad persistida fuera de todo agregado— a la que ninguna operación se refiere',
    kind: 'decision',
    // Exentable, y la razón importa: «se aprovisiona fuera de banda» es una respuesta legítima
    // —datos de referencia, un seed de despliegue— y aquí SÍ hay un default seguro, porque el
    // generador no inventa nada: se limita a no generar alta. Lo que no es legítimo es no
    // haberlo decidido, que es lo que esto persigue.
    waivable: true,
    title: 'una raíz de agregado que ninguna operación puede crear',
    closes:
      'una operación que la produzca, o la exención razonada diciendo quién la aprovisiona fuera del servicio',
    doc: 'dsl/use-cases.md'
  },

  'OBL-CONCURRENCY-CODE': {
    gapClass: 4,
    when: 'persistence: `consistency.optimisticLocking` es `all` o `declared`',
    kind: 'decision',
    waivable: true,
    title: 'el conflicto de escritura concurrente no tiene `code` nombrado',
    closes:
      'un `code` de la familia CONCURRENT_MODIFICATION en `errors`, con status 409, o exención razonada',
    doc: 'framework-errors.md'
  },

  'OBL-READ-SCOPE-UNDECIDED': {
    gapClass: 9,
    when: 'security: una query expuesta (required o admin) lee una entidad que scoping u ownership acota, en un bloque sin `reads`',
    kind: 'decision',
    // Exentable por operación, a diferencia de OBL-RESOURCE-SCOPE: aquí el 403 no está prometido, y un listado que de verdad
    // es de todos (el de los empleados) es legítimo. Lo que no es legítimo es no haberlo decidido, porque el default no es
    // neutro: el adaptador sirve las filas de todos y ningún escenario de un solo llamante lo ve (R3 de la evaluación 2.24).
    waivable: true,
    title: 'no está decidido si una lectura sobre una entidad acotada se acota por construcción',
    closes:
      '`reads` (con `readMiss`) en el bloque que acota la entidad, `reads: []` si ninguna lectura se acota por construcción, o exención razonada por operación',
    doc: 'dsl/security.md'
  },

  'OBL-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED': {
    gapClass: 2,
    when: 'use-cases: un command que declara dos o más errores de unicidades de su raíz (naturalKeyError, indexes[].error) y ninguna regla que cite a uno de ellos',
    kind: 'decision',
    waivable: true,
    title: 'no está decidido qué error ve el cliente cuando la misma escritura viola dos unicidades',
    closes: 'una regla (rules) de la operación que cite el código que gana (los handlers lo comprueban antes de guardar), o aceptarlo en decisions.yaml sabiendo que gana el índice que el motor comprueba primero, distinto en cada generador',
    doc: 'dsl/use-cases.md'
  },

  'OBL-QUERY-SORT-UNDECIDED': {
    gapClass: 5,
    when: 'use-cases: una query paginada sobre una entidad, con endpoint para personas (audience users o both), sin `sortable`',
    kind: 'decision',
    waivable: true,
    title: 'no está decidido por qué columnas puede ordenar una pantalla',
    closes: '`output.sortable` con los campos que el cliente puede pedir en `?sort=`, o exención razonada por operación',
    doc: 'dsl/use-cases.md'
  },

  'OBL-API-CONCURRENCY-UNDECIDED': {
    gapClass: 4,
    when: 'api: un PUT o PATCH sobre una raíz con versión que recibe su id, en un diseño sin `concurrency`',
    kind: 'decision',
    waivable: true,
    title: 'no está decidido si quien guarda un formulario viejo puede pisar el cambio de otro',
    closes:
      '`api.concurrency` (`optional`/`required` con la operación listada, o `none` para todo el servicio), o exención razonada por operación',
    doc: 'dsl/api.md'
  },

  'OBL-PERSONAL-RETENTION-UNDECIDED': {
    gapClass: 19,
    when: 'persistence: una raíz persistida cuyo agregado tiene campos `personal` y que no declara `retention`',
    kind: 'decision',
    // Exentable por raíz: una obligación legal de conservar (la fiscal) es un motivo legítimo. Lo que no lo es es no haberlo
    // decidido, porque el default no es neutro: el dato personal se guarda para siempre y nada lo hace fallar (R4 de la
    // evaluación 2.24).
    waivable: true,
    title: 'no está decidido cuánto viven los datos personales de un agregado ni qué pasa después',
    closes: '`retention` (from, keep, then) en la raíz, o exención razonada por raíz',
    doc: 'dsl/persistence.md'
  },

  'OBL-HISTORY-UNREAD': {
    gapClass: 19,
    when: 'persistence: una raíz en `audit.history` que ninguna query lee (`output: { history: <Raíz> }`)',
    kind: 'decision',
    // Exentable por raíz: que el historial lo consulte un auditor en la base, y no la API, es legítimo. Lo que no lo es es
    // escribirlo en cada cambio sin haber decidido quién lo lee (R12 de la evaluación 2.24).
    waivable: true,
    title: 'no está decidido quién lee el historial de una raíz',
    closes: 'una query con `output: { history: <Raíz>, paginated: true }`, o exención razonada por raíz',
    doc: 'dsl/persistence.md'
  },

  'OBL-BATCH-ATOMICITY-UNDECIDED': {
    gapClass: 15,
    when: 'use-cases: una operación con `batch` sin `atomicity`',
    kind: 'decision',
    // Sin default seguro: si un elemento que falla deshace los demás o no es lo primero que el cliente lee del contrato,
    // y cualquiera de los dos elegido por el generador sería la mitad de las veces el contrario del que el negocio quería
    // (una importación que deja medio catálogo cargado, o una que no carga nada por una fila).
    waivable: false,
    title: 'no está decidido si un elemento que falla deshace el lote entero',
    closes: '`batch.atomicity: per-item` (cada elemento por su cuenta, 207) o `all-or-nothing` (una transacción para todos)',
    doc: 'dsl/use-cases.md'
  },

  'OBL-PAYMENTS-FOLLOWUP-REJECTED': {
    gapClass: 18,
    when: 'payments: una acción de seguimiento (`capture`, `void`, `refund`) sin `onRejected`',
    kind: 'decision',
    waivable: false,
    title: 'no está decidido qué pasa cuando la pasarela contesta que NO a una acción de seguimiento',
    closes: '`onRejected: { error: <code> }` (vuelve al estado de origen y responde el error) u `onRejected: reconcile` (se queda en vuelo)',
    doc: 'design-obligations.md'
  },

  'OBL-PAYMENTS-REFUND-REFERENCE': {
    gapClass: 18,
    when: 'payments: `refund` con la capacidad `partial-refund` y sin `reference`',
    kind: 'decision',
    waivable: false,
    title: 'no está decidido qué identifica a cada devolución ante la pasarela',
    closes: '`refund.reference: <campo obligatorio del input>`, la clave de negocio de la devolución',
    doc: 'design-obligations.md'
  },

  'OBL-PAYMENTS-REFERENCE-REUSED': {
    gapClass: 18,
    when: 'payments + messaging: una suscripción dispara el cobro y no declara `onFailure.acknowledgeOn`',
    kind: 'decision',
    waivable: true,
    title: 'no está decidido qué se hace con un mensaje distinto cuya referencia de cobro ya tiene cobro',
    closes: 'el error de la referencia repetida en `onFailure.acknowledgeOn` (se confirma como duplicado), o exención razonada de que va al descarte',
    doc: 'design-obligations.md'
  }
};

/** Los ids del catálogo, en orden de declaración. */
export function obligationIds() {
  return Object.keys(OBLIGATIONS);
}

/**
 * La entrada de un id, o `undefined`.
 *
 * Quien emite una obligación pasa por aquí en vez de escribir el id a mano: un id que no está en
 * el catálogo no tiene doc, no se puede exentar y no se puede contar, así que emitirlo sería
 * abrir un hueco nuevo en el sitio pensado para cerrarlos.
 */
export function obligationFor(id) {
  return OBLIGATIONS[id];
}
