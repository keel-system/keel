// La MATRIZ DE FORMAS: diseños sintéticos con las combinaciones TIPO DE CAMPO × PUNTO DE INTERPOLACIÓN, generados y no
// escritos a mano. Existe porque las fixtures cubren siluetas, no combinaciones: de G18 a G33, siete huecos del generador
// fueron un emisor que escribía un valor o un tipo que no esperaba en un sitio concreto (el enum en la clave natural, G18;
// el enum en la condición del relevo, G29/G32; la operación programada con salida, G33; dos value objects obligatorios,
// G24; `unique` más su índice, G23), y ninguna red lo vio porque ningún diseño juntaba ese tipo con ese sitio.
//
// Un diseño por PUNTO y por MODELO, con un campo por cada TIPO que el punto admite: el nombre del campo lleva el tipo
// (`keyEnum`, `whenBoolean`…), así que un rojo nombra su combinación exacta. El punto que no admite un tipo lo dice en
// `excluded`, con su motivo. Los diseños entran en el índice de sujetos (`subjects.js`) y por él en la red de compilación
// de los cuatro generadores sin tocarlos; `keel-core/test/shape-matrix.test.js` exige que cada uno pase `validateService`
// sin errores (si no, la matriz miente: mide un diseño que nadie podría generar) y que cada mecanismo del catálogo de
// paridad (`gen/mechanisms.js`) diga qué puntos interpola o por qué ninguno.

import { MECHANISM_CATALOG } from '../../src/lib/gen/mechanisms.js';

/**
 * Los TIPOS de la matriz. `field(extra)` da la declaración del campo; `types` los value types que necesita en el dominio.
 * `orderable`: tiene orden total (un rango, una clave). `scalar`: cabe en una columna (ni value object compuesto ni lista).
 */
const SHAPE_TYPES = {
  String: { field: () => ({ type: 'string', constraints: { maxLength: 64 } }), scalar: true },
  Text: { field: () => ({ type: 'text', constraints: { maxLength: 2000 } }), scalar: true },
  Enum: { field: () => ({ type: 'enum', values: ['alpha', 'beta'] }), scalar: true, sample: 'alpha' },
  EnumType: { field: () => ({ type: 'ShapeKind' }), scalar: true, sample: 'first' },
  Uuid: { field: () => ({ type: 'uuid' }), scalar: true },
  Int: { field: () => ({ type: 'int', constraints: { min: 0 } }), scalar: true, sample: 1 },
  Long: { field: () => ({ type: 'long' }), scalar: true },
  Decimal: { field: () => ({ type: 'decimal', constraints: { scale: 2 } }), scalar: true },
  Boolean: { field: () => ({ type: 'boolean' }), scalar: true, sample: true },
  Date: { field: () => ({ type: 'date' }), scalar: true },
  Timestamp: { field: () => ({ type: 'timestamp' }), scalar: true },
  ScalarVo: { field: () => ({ type: 'ShapeCode' }), scalar: true },
  Vo: { field: () => ({ type: 'ShapeAmount' }), scalar: false },
  List: { field: () => ({ type: 'string', list: true, constraints: { maxItems: 5, maxLength: 64 } }), scalar: false },
  VoList: { field: () => ({ type: 'ShapeAmount', list: true, constraints: { maxItems: 5 } }), scalar: false }
};

/** Los value types que los tipos de la matriz citan: se añaden a todo diseño de la matriz. */
const SHAPE_VALUE_TYPES = {
  ShapeKind: { description: 'Clase de un registro de la matriz de formas.', values: ['first', 'second'] },
  ShapeCode: {
    base: 'string',
    description: 'Código corto de la matriz de formas: un value type escalar con formato.',
    constraints: { maxLength: 12, pattern: '^[A-Z]{2}-[0-9]{1,9}$' }
  },
  ShapeAmount: {
    description: 'Importe con su moneda: un value object compuesto.',
    fields: {
      amount: { type: 'decimal', required: true, constraints: { scale: 2 } },
      currency: { type: 'string', required: true, constraints: { maxLength: 3 } }
    }
  }
};

const ALL_TYPES = Object.keys(SHAPE_TYPES);
const fieldOf = (type, extra = {}) => ({ ...SHAPE_TYPES[type].field(), ...extra });
const kebab = (text) => text.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** Las bases de la matriz, una por modelo: el error 409 que cada una ya declara en una operación sirve a los índices. */
const BASES = {
  mailer: {
    relational: 'notification-mailer',
    document: 'notification-mailer-mongo',
    conflict: 'APPLICATION_ALREADY_EXISTS',
    other: 'Application'
  },
  jobs: { relational: 'job-dispatch', document: 'job-dispatch-mongo', conflict: 'JOB_ALREADY_ENQUEUED', other: 'Job' }
};

/** Una raíz nueva, persistida, con su alta y su lectura por id por HTTP (POST y GET). */
function addRoot(layers, root, { fields, relations, persistence = {}, conflict, path }) {
  layers.domain.entities[root] = {
    description: `Registro de la matriz de formas (${root}).`,
    fields: { id: { type: 'uuid', id: true, generated: true }, ...fields },
    ...(relations ? { relations } : {})
  };
  layers.domain.aggregates[root] = { root };
  layers.persistence.entities[root] = { persisted: true, ...persistence };
  const input = {};
  for (const [name, field] of Object.entries(fields)) input[name] = { ...field };
  for (const [name, relation] of Object.entries(relations ?? {})) {
    if (relation.cardinality === 'many-to-one') input[`${name}Id`] = { type: 'uuid', required: relation.required === true };
  }
  const create = `create${root}`;
  const get = `get${root}`;
  const operations = layers['use-cases'].operations;
  operations[create] = {
    description: `Da de alta un registro ${root}.`,
    kind: 'command',
    input: { fields: input },
    output: { entity: root },
    ...(conflict ? { errors: [{ code: conflict, when: 'Ya hay un registro con esa clave.', http: 409 }] } : {})
  };
  operations[get] = {
    description: `Lee un registro ${root} por su identificador.`,
    kind: 'query',
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: { entity: root },
    errors: [{ code: `${kebab(root).replace(/-/g, '_').toUpperCase()}_NOT_FOUND`, when: 'No existe.', http: 404 }]
  };
  layers.api.endpoints[create] = { method: 'POST', path, successStatus: 201 };
  layers.api.endpoints[get] = { method: 'GET', path: `${path}/{id}` };
}

/**
 * Los PUNTOS de interpolación: dónde escribe un emisor el tipo o el valor de un campo. `admits`: los tipos que el punto
 * recorre; `excluded`: los que no, con su motivo (todo tipo está en una de las dos listas: lo comprueba la prueba).
 * `bases`: sobre qué base y modelos se genera. `mutate(layers, types, base)` monta el punto con un campo por tipo.
 */
export const SHAPE_POINTS = {
  'entity-field': {
    description: 'El campo de una raíz persistida y de la entrada de su alta: obligatorio, opcional y, cuando cabe, la lista.',
    bases: { base: 'mailer', models: ['relational', 'document'] },
    admits: ALL_TYPES,
    excluded: {},
    mutate(layers, types) {
      const fields = {};
      for (const type of types) {
        fields[`required${type}`] = fieldOf(type, { required: true });
        fields[`optional${type}`] = fieldOf(type);
      }
      addRoot(layers, 'ShapeRecord', { fields, path: '/shape-records' });
    }
  },
  'natural-key': {
    description: 'La clave natural de una raíz (su finder por clave y la constraint única), una raíz por tipo.',
    bases: { base: 'mailer', models: ['relational', 'document'] },
    admits: ['String', 'Enum', 'EnumType', 'Uuid', 'Int', 'Long', 'Date', 'ScalarVo', 'Decimal'],
    excluded: {
      Text: 'un texto largo no es una clave: la columna no admite un índice único en todos los motores',
      Boolean: 'una clave natural booleana admite como mucho dos filas: no es una clave, es una bandera',
      Timestamp: 'un instante no identifica un registro de negocio: dos altas en el mismo milisegundo chocan',
      Vo: 'la clave natural nombra un miembro; el value object compuesto entra por su subcampo, no entero',
      List: 'una colección no es una clave natural: la unicidad de sus elementos es un índice, no la clave',
      VoList: 'una colección de value objects no es una clave natural'
    },
    mutate(layers, types, base) {
      for (const type of types) {
        addRoot(layers, `ShapeKey${type}`, {
          fields: { key: fieldOf(type, { required: true }), label: fieldOf('String', { required: true }) },
          persistence: { naturalKey: ['key'], naturalKeyError: base.conflict },
          conflict: base.conflict,
          path: `/shape-keys-${kebab(type)}`
        });
      }
    }
  },
  'unique-index': {
    description: 'Un campo `unique: true` que además lleva un índice único con su `error`: es UNA constraint (G23).',
    bases: { base: 'mailer', models: ['relational', 'document'] },
    admits: ['String', 'Enum', 'EnumType', 'Uuid', 'Int', 'Long', 'Date', 'ScalarVo'],
    excluded: {
      Text: 'un texto largo no admite un índice único en todos los motores',
      Boolean: 'un booleano único admite dos filas: no es una restricción de negocio',
      Decimal: 'la unicidad de un importe no es una restricción de negocio que ningún diseño declare',
      Timestamp: 'la unicidad de un instante no es una restricción de negocio',
      Vo: 'un value object compuesto no es `unique` entero; su subcampo va en un índice',
      List: 'la unicidad de una lista es por elemento: es la forma de `credentialKeys` de la base, ya medida',
      VoList: 'una lista de value objects no lleva unicidad'
    },
    mutate(layers, types, base) {
      const fields = { label: fieldOf('String', { required: true }) };
      const indexes = [];
      for (const type of types) {
        fields[`unique${type}`] = fieldOf(type, { required: true, unique: true });
        indexes.push({ fields: [`unique${type}`], unique: true, error: base.conflict });
      }
      addRoot(layers, 'ShapeUnique', { fields, persistence: { indexes }, conflict: base.conflict, path: '/shape-uniques' });
    }
  },
  'when-root': {
    description: 'La condición `when` de un índice único sobre la raíz: el valor GUARDADO del campo en el filtro del índice.',
    bases: { base: 'mailer', models: ['relational', 'document'] },
    admits: ['Enum', 'EnumType', 'Boolean', 'String', 'Int'],
    excluded: {
      Text: 'la condición compara con un valor corto: un texto largo no la lleva',
      Uuid: 'condicionar a un id concreto no es una regla de negocio',
      Long: 'el schema admite un número, y el entero ya lo mide `Int`',
      Decimal: 'una igualdad sobre un importe no es una condición de estado',
      Date: 'el schema de `when.equals` no tiene fechas: string, number o boolean',
      Timestamp: 'el schema de `when.equals` no tiene instantes',
      ScalarVo: 'una condición de estado no va sobre un código con formato',
      Vo: 'la condición nombra un campo escalar',
      List: 'la condición nombra un campo escalar',
      VoList: 'la condición nombra un campo escalar'
    },
    mutate(layers, types, base) {
      const fields = { slot: fieldOf('String', { required: true }) };
      const indexes = [];
      for (const type of types) {
        fields[`when${type}`] = fieldOf(type, { required: true });
        indexes.push({ fields: ['slot'], unique: true, when: { field: `when${type}`, equals: whenSample(type) }, error: base.conflict });
      }
      addRoot(layers, 'ShapeConditional', { fields, persistence: { indexes }, conflict: base.conflict, path: '/shape-conditionals' });
    }
  },
  'when-child': {
    description: 'La condición `when` de un índice único sobre una HIJA del agregado: el relevo del save de la raíz (G12, G29, G32).',
    bases: { base: 'mailer', models: ['relational'] },
    admits: ['Enum', 'EnumType', 'Boolean', 'String', 'Int'],
    excluded: {
      Text: 'la condición compara con un valor corto',
      Uuid: 'condicionar a un id concreto no es una regla de negocio',
      Long: 'el entero ya lo mide `Int`',
      Decimal: 'una igualdad sobre un importe no es una condición de estado',
      Date: 'el schema de `when.equals` no tiene fechas',
      Timestamp: 'el schema de `when.equals` no tiene instantes',
      ScalarVo: 'una condición de estado no va sobre un código con formato',
      Vo: 'la condición nombra un campo escalar',
      List: 'la condición nombra un campo escalar',
      VoList: 'la condición nombra un campo escalar'
    },
    mutate(layers, types, base) {
      const childFields = { id: { type: 'uuid', id: true, generated: true }, slot: fieldOf('String', { required: true }) };
      const indexes = [];
      for (const type of types) {
        childFields[`when${type}`] = fieldOf(type, { required: true });
        indexes.push({ fields: ['owner', 'slot'], unique: true, when: { field: `when${type}`, equals: whenSample(type) }, error: base.conflict });
      }
      layers.domain.entities.ShapeSlot = {
        description: 'Hija de la matriz de formas con unicidad condicionada.',
        fields: childFields,
        relations: { owner: { entity: 'ShapeBoard', cardinality: 'many-to-one', required: true } }
      };
      addRoot(layers, 'ShapeBoard', {
        fields: { label: fieldOf('String', { required: true }) },
        relations: { slots: { entity: 'ShapeSlot', cardinality: 'one-to-many' } },
        conflict: base.conflict,
        path: '/shape-boards'
      });
      layers.domain.aggregates.ShapeBoard = { root: 'ShapeBoard', entities: ['ShapeSlot'] };
      layers.persistence.entities.ShapeSlot = { persisted: true, indexes };
    }
  },
  'schedule-output': {
    description: 'La salida de una operación PROGRAMADA (`schedule` con `output`): el disparador del reloj la descarta (G33).',
    bases: { base: 'jobs', models: ['relational', 'document'] },
    admits: ALL_TYPES,
    excluded: {},
    mutate(layers, types) {
      const fields = {};
      for (const type of types) fields[`out${type}`] = fieldOf(type, { required: true });
      layers['use-cases'].operations.dispatchJobs.output = { fields };
    }
  },
  'event-payload': {
    description: 'El payload de un evento publicado: el record del evento, su serialización y la envoltura del outbox.',
    bases: { base: 'mailer', models: ['relational', 'document'] },
    admits: ALL_TYPES,
    excluded: {},
    mutate(layers, types) {
      const payload = layers.messaging.publishing.events.NotificationSent.payload;
      for (const type of types) payload[`event${type}`] = fieldOf(type);
    }
  },
  'finder-filter': {
    description: 'El filtro de una búsqueda (DSL 2.22): el parámetro de la query, su lectura del borde y el predicado del finder.',
    bases: { base: 'mailer', models: ['relational', 'document'] },
    admits: ['String', 'Enum', 'EnumType', 'Uuid', 'Int', 'Long', 'Decimal', 'Boolean', 'Date', 'Timestamp', 'ScalarVo'],
    excluded: {
      Text: 'un texto largo se filtra con `match`, no por igualdad: es otra forma, la de finder-designs',
      Vo: 'el filtro va sobre un subcampo (`price.amount`), la forma de finder-designs',
      List: 'el filtro sobre una lista es `in`, la forma de la búsqueda de 2.32 (finder-designs)',
      VoList: 'el filtro no recorre una lista de value objects'
    },
    mutate(layers, types) {
      const fields = { label: fieldOf('String', { required: true }) };
      const input = {};
      for (const type of types) {
        fields[`filter${type}`] = fieldOf(type, { required: true });
        input[`filter${type}`] = fieldOf(type);
      }
      addRoot(layers, 'ShapeFiltered', { fields, path: '/shape-filtered' });
      layers['use-cases'].operations.searchShapeFiltered = {
        description: 'Busca registros de la matriz por cada uno de sus campos, paginados.',
        kind: 'query',
        input: { fields: input },
        output: { entity: 'ShapeFiltered', paginated: true, sort: ['label:asc'] }
      };
      layers.api.endpoints.searchShapeFiltered = { method: 'GET', path: '/shape-filtered-search' };
    }
  }
};

function whenSample(type) {
  if ('sample' in SHAPE_TYPES[type]) return SHAPE_TYPES[type].sample;
  return 'primary';
}

/**
 * Qué puntos interpola cada mecanismo del catálogo de paridad, o por qué ninguno. Un mecanismo nuevo sin entrada pone en
 * rojo `shape-matrix.test.js`, como ya hace `capability-coverage` con una propiedad del DSL sin fixture.
 */
export const MECHANISM_POINTS = {
  'runtime-panel': { none: 'el panel y la alerta del pool no escriben ningún campo del diseño' },
  'outbox-relay': { points: ['event-payload'] },
  'idempotency-request': { none: 'la clave de idempotencia es del generador: idempotency_record no lleva campos del diseño' },
  'idempotency-consume': { none: 'processed_event guarda el id del mensaje, no un campo del diseño' },
  'reconciliation-claim': { none: 'el reclamo marca la fila por su id y su marca de caducidad, del generador' },
  'sweep-claim-queue': { none: 'el reclamo de cola compara el campo del lifecycle, que es siempre un enum del diseño ya medido en las fixtures' },
  'sweep-claim-rescue': { none: 'el rescate compara el lifecycle y un timestamp del diseño: forma fija, ya medida en job-dispatch' },
  'guard-claim': { none: 'la guarda compara el lifecycle: forma fija, medida en notification-mailer' },
  'harness-db-probes': { points: ['entity-field'] },
  'schema-baseline': { points: ['entity-field', 'natural-key', 'unique-index', 'when-root', 'when-child'] },
  'transient-write-conflict': { none: 'el reintento envuelve el caso de uso entero, sin campos' },
  'document-indexes': { points: ['natural-key', 'unique-index', 'when-root'] },
  'partial-unique-index': { points: ['when-root', 'when-child'] },
  'unique-collation': { points: ['natural-key', 'unique-index'] },
  'claim-dialect': { none: 'el reparto entre réplicas es una cláusula del motor, sin campos' },
  'harness-sql-literals': { points: ['entity-field'] },
  'telemetry-store-spans': { none: 'los spans del almacén nombran la operación, no los campos' },
  'folded-text': { none: 'la sombra plegada solo existe sobre texto con `compare`: la miden finder-designs y enum-shadow-designs' },
  'persistence-adapter': { points: ['entity-field', 'natural-key', 'unique-index', 'when-root', 'when-child', 'finder-filter'] },
  deadline: { none: 'un plazo compara siempre un timestamp con el reloj: un solo tipo, medido en verification-codes' },
  timer: { points: ['schedule-output'] },
  'timer-purge': { none: 'las purgas son de las tablas del generador' },
  'timer-schedule': { points: ['schedule-output'] },
  'timer-relay': { none: 'el relay mueve filas del outbox ya serializadas' },
  'timer-telemetry': { none: 'la telemetría del cronómetro mide el kind, no campos' },
  'conditional-write': { none: 'la versión del ETag es del generador' },
  'read-scope': { none: 'el alcance compara el id del dueño o del inquilino: forma fija, medida en read-scope-designs' },
  'data-lifecycle': { none: 'el borrado lógico y la retención son columnas del generador; la unicidad entre vivas la mide data-lifecycle-designs' },
  history: { none: 'el diff del historial serializa cualquier campo como texto: lo mide history-designs; el historyFilter queda pendiente de la matriz' },
  batch: { none: 'el lote reenvía cada elemento a la operación sola: hereda sus formas' },
  'entity-checks': { none: 'los checks del agregado tienen su matriz de vectores (entity-check-designs, IC-*)' },
  computed: { none: 'el derivado es suma o cuenta sobre decimales y enteros: lo miden los vectores CP-*' },
  'finder-in-ne': { none: '`in` y `ne` los mide la búsqueda de 2.32 (finder-designs)' },
  search: { none: 'la búsqueda libre va sobre texto: la mide finder-designs' },
  sortable: { none: 'el orden del cliente lo mide finder-designs' }
};

/** Los mecanismos del catálogo, para la prueba. */
export const CATALOG_MECHANISMS = Object.keys(MECHANISM_CATALOG);

function shapeDesign(pointName, model) {
  const point = SHAPE_POINTS[pointName];
  const base = BASES[point.bases.base];
  return {
    name: `shape-${pointName}${model === 'document' ? '-mongo' : ''}`,
    from: base[model],
    point: pointName,
    model,
    mutate(layers) {
      layers.domain.types = { ...(layers.domain.types ?? {}), ...structuredClone(SHAPE_VALUE_TYPES) };
      point.mutate(layers, point.admits, base);
    }
  };
}

/** Los diseños de la matriz: uno por punto y modelo. Entran en el índice de sujetos (`subjects.js`). */
export const SHAPE_MATRIX_DESIGNS = Object.entries(SHAPE_POINTS).flatMap(([pointName, point]) =>
  point.bases.models.map((model) => shapeDesign(pointName, model))
);

export { SHAPE_TYPES, ALL_TYPES as SHAPE_TYPE_NAMES };
