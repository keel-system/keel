import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCrossRefs } from '../src/lib/crossrefs.js';

const entity = (fields = {}, extra = {}) => ({
  fields: { id: { type: 'uuid', id: true, generated: true }, ...fields },
  ...extra,
});

const baseDomain = () => ({
  entities: {
    Order: entity({}, { relations: { lines: { entity: 'OrderLine', cardinality: 'one-to-many' } } }),
    OrderLine: entity(),
    Catalog: entity({}, { relations: { products: { entity: 'Product', cardinality: 'one-to-many' } } }),
    Product: entity(),
  },
  aggregates: {
    Order: { root: 'Order', entities: ['OrderLine'] },
    Catalog: { root: 'Catalog', entities: ['Product'] },
  },
});

const run = (layers, wip = false) => checkCrossRefs({ layers, wip });

// Varios fixtures de abajo declaran salidas de varios elementos sin `sort` porque lo
// que miden es otra cosa (paginación, proyección de referencias, listas en el input).
// Desde que existe el aviso de orden no declarado emiten uno legítimo y ajeno a su
// asunto. Se filtra aquí en vez de meter un `sort` de relleno en cada fixture: el
// relleno cambiaría lo que el test ejercita, el filtro no. Lo que NO se hace es relajar
// la aserción a `some(...)`: el resto de la lista se sigue comprobando entera, que es
// lo que convierte a estos tests en detectores de avisos nuevos e inesperados.
const otherThanSortNotice = (warnings) => warnings.filter((w) => !w.includes("no declara 'sort'"));

test('agregados bien formados no producen errores ni warnings', () => {
  const { errors, warnings } = run({ domain: baseDomain(), 'use-cases': {} });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('spec sin aggregates sigue validando limpio (retrocompatibilidad)', () => {
  const domain = baseDomain();
  delete domain.aggregates;
  const { errors, warnings } = run({ domain, 'use-cases': {} });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('raíz inexistente es error', () => {
  const domain = baseDomain();
  domain.aggregates.Order.root = 'Pedido';
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(errors.some((e) => e.includes(`aggregates.Order.root: la entidad 'Pedido' no existe`)));
});

test('entidad interna inexistente es error', () => {
  const domain = baseDomain();
  domain.aggregates.Order.entities = ['Linea'];
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(errors.some((e) => e.includes(`aggregates.Order.entities: la entidad 'Linea' no existe`)));
});

test('entidad en dos agregados es error', () => {
  const domain = baseDomain();
  domain.aggregates.Catalog.entities = ['Product', 'OrderLine'];
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(errors.some((e) => e.includes(`la entidad 'OrderLine' pertenece a más de un agregado`)));
});

test('raíz repetida en su propio entities es error', () => {
  const domain = baseDomain();
  domain.aggregates.Order.entities = ['Order', 'OrderLine'];
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(errors.some((e) => e.includes(`la raíz 'Order' es miembro implícito`)));
});

test('entidad fuera de todo agregado es warning', () => {
  const domain = baseDomain();
  delete domain.aggregates.Catalog;
  domain.entities.Catalog.relations = {};
  const { errors, warnings } = run({ domain, 'use-cases': {} });
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes(`la entidad 'Catalog' no pertenece a ningún agregado`)));
  assert.ok(warnings.some((w) => w.includes(`la entidad 'Product' no pertenece a ningún agregado`)));
});

test('relación hacia entidad interna de otro agregado es warning', () => {
  const domain = baseDomain();
  domain.entities.Order.relations.line = { entity: 'Product', cardinality: 'many-to-one' };
  const { warnings } = run({ domain, 'use-cases': {} });
  assert.ok(
    warnings.some((w) =>
      w.includes(`Order.relations.line: apunta a 'Product', entidad interna del agregado 'Catalog'`)
    )
  );
});

test('relación hacia la raíz de otro agregado no avisa', () => {
  const domain = baseDomain();
  domain.entities.Product.relations = { catalog: { entity: 'Catalog', cardinality: 'many-to-one' } };
  const { warnings } = run({ domain, 'use-cases': {} });
  assert.deepEqual(warnings, []);
});

test('per-aggregate sin aggregates declarados es error, incluso con --wip', () => {
  const domain = baseDomain();
  delete domain.aggregates;
  const layers = {
    domain,
    'use-cases': {},
    persistence: { default: { model: 'relational' }, entities: { Order: {}, Catalog: {} }, consistency: { transactionalBoundary: 'per-aggregate' } },
  };
  for (const wip of [false, true]) {
    const { errors } = run(layers, wip);
    assert.ok(errors.some((e) => e.includes(`'per-aggregate' exige que domain declare aggregates`)), `wip=${wip}`);
  }
});

test('per-aggregate con aggregates declarados es válido', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': {},
    persistence: { default: { model: 'relational' }, entities: { Order: {}, Catalog: {} }, consistency: { transactionalBoundary: 'per-aggregate' } },
  };
  const { errors } = run(layers);
  assert.deepEqual(errors, []);
});

// --- persistence: consistency.optimisticLocking ---

const withLocking = (policy, domain = baseDomain()) => ({
  domain,
  'use-cases': {},
  persistence: { default: { model: 'relational' }, entities: { Order: {}, Catalog: {} }, consistency: { optimisticLocking: policy, transactionalBoundary: 'per-aggregate' }, audit: { timestamps: 'all', authorship: 'none' } },
});

test("optimisticLocking 'declared' sin ninguna raíz que declare lockVersion avisa: equivale a none", () => {
  const { errors, warnings } = run(withLocking('declared'));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes("optimisticLocking: 'declared'") && w.includes('lockVersion')));
});

test("optimisticLocking 'declared' con una raíz que declara lockVersion valida limpio", () => {
  const domain = baseDomain();
  domain.entities.Order.fields.lockVersion = { type: 'integer' };
  const { errors, warnings } = run(withLocking('declared', domain));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test("optimisticLocking 'all' y 'none' no exigen nada del dominio", () => {
  for (const policy of ['all', 'none']) {
    const { errors, warnings } = run(withLocking(policy));
    assert.deepEqual(errors, [], policy);
    assert.deepEqual(warnings, [], policy);
  }
});

// --- persistence: audit ---

// Los ejes que el test no nombra se escriben con su default: ausentes serían un default tácito
// (CHK-MODEL-IMPLICIT-DEFAULT), que es otra regla. `undefined` deja el bloque entero fuera.
const withAudit = (audit, domain = baseDomain(), extra = {}) => ({
  domain,
  'use-cases': {},
  persistence: {
    default: { model: 'relational' },
    entities: { Order: {}, Catalog: {} },
    audit: audit === undefined ? undefined : { timestamps: 'all', authorship: 'none', ...audit },
    consistency: { transactionalBoundary: 'per-aggregate', optimisticLocking: 'all' }
  },
  ...extra,
});

const securityLayer = { authentication: { protocol: 'oidc' }, access: { default: { level: 'authenticated' } } };

test('sin bloque audit los defectos no son error, pero cada eje es un default tácito', () => {
  const { errors, findings } = run(withAudit(undefined));
  assert.deepEqual(errors, []);
  assert.deepEqual(
    findings.map((f) => [f.id, f.scope]),
    [
      ['CHK-MODEL-IMPLICIT-DEFAULT', 'persistence.audit.timestamps'],
      ['CHK-MODEL-IMPLICIT-DEFAULT', 'persistence.audit.authorship']
    ]
  );
});

test("audit.timestamps 'declared' con los campos reservados en domain valida limpio", () => {
  const domain = baseDomain();
  domain.entities.Order.fields.createdAt = { type: 'timestamp', generated: true };
  domain.entities.Order.fields.updatedAt = { type: 'timestamp', generated: true };
  const { errors, warnings } = run(withAudit({ timestamps: 'declared' }, domain));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test("audit.timestamps 'declared' sin ningún campo declarado es error", () => {
  const { errors } = run(withAudit({ timestamps: 'declared' }));
  assert.ok(errors.some((e) => e.includes("audit.timestamps: 'declared'") && e.includes('createdAt/updatedAt')));
});

test("declarar un campo reservado bajo 'all' o 'none' es error", () => {
  for (const policy of ['all', 'none']) {
    const domain = baseDomain();
    domain.entities.Order.fields.createdAt = { type: 'timestamp', generated: true };
    const { errors } = run(withAudit({ timestamps: policy }, domain));
    assert.ok(
      errors.some((e) => e.includes(`audit.timestamps: '${policy}'`) && e.includes('Order.createdAt')),
      policy
    );
  }
});

test('campo reservado de auditoría sin generated es error (el cliente podría enviarlo)', () => {
  const domain = baseDomain();
  domain.entities.Order.fields.createdAt = { type: 'timestamp' };
  const { errors } = run(withAudit({ timestamps: 'declared' }, domain));
  assert.ok(errors.some((e) => e.includes('Order.fields.createdAt') && e.includes("generated: true")));
});

test('campo reservado de auditoría con el tipo equivocado es error', () => {
  const domain = baseDomain();
  domain.entities.Order.fields.createdBy = { type: 'uuid', generated: true };
  const { errors } = run(withAudit({ authorship: 'declared' }, domain), false);
  assert.ok(errors.some((e) => e.includes('Order.fields.createdBy') && e.includes("exige 'string'")));
});

test("audit.authorship 'declared' con capa security valida limpio", () => {
  const domain = baseDomain();
  domain.entities.Order.fields.createdBy = { type: 'string', generated: true };
  domain.entities.Order.fields.updatedBy = { type: 'string', generated: true };
  const { errors, warnings } = run(withAudit({ authorship: 'declared' }, domain, { security: securityLayer }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('autoría sin capa security es error: no hay actor que registrar', () => {
  for (const policy of ['all', 'declared']) {
    const domain = baseDomain();
    if (policy === 'declared') domain.entities.Order.fields.createdBy = { type: 'string', generated: true };
    const { errors } = run(withAudit({ authorship: policy }, domain));
    assert.ok(errors.some((e) => e.includes('audit.authorship') && e.includes('capa security')), policy);
  }
});

test("audit.authorship 'all' con security no exige nada del dominio", () => {
  const { errors, warnings } = run(withAudit({ authorship: 'all' }, baseDomain(), { security: securityLayer }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('sin capa persistence las reglas de auditoría no aplican', () => {
  const domain = baseDomain();
  domain.entities.Order.fields.createdBy = { type: 'string' };
  const { errors, warnings } = run({ domain, 'use-cases': {} });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// --- persistence: miembros de naturalKey e indexes → domain ---

// Order tiene un campo escalar, un value object compuesto (total → Money) y una hija;
// OrderLine apunta de vuelta a Order, que es la relación que se indexa.
const domainForPersistenceMembers = () => ({
  types: { Money: { fields: { amount: { type: 'decimal' }, currency: { type: 'string' } } } },
  entities: {
    Order: entity(
      { code: { type: 'string' }, total: { type: 'Money' } },
      { relations: { lines: { entity: 'OrderLine', cardinality: 'one-to-many' } } }
    ),
    OrderLine: entity(
      { position: { type: 'int' } },
      { relations: { order: { entity: 'Order', cardinality: 'many-to-one' } } }
    ),
    // Otro agregado: de él, Order solo guarda el id. Ningún índice lo alcanza.
    Customer: entity({ email: { type: 'string' } }),
  },
  aggregates: { Order: { root: 'Order', entities: ['OrderLine'] } },
});

const persistenceMembers = (entities, model = 'relational') => ({
  domain: domainForPersistenceMembers(),
  'use-cases': {},
  persistence: { default: { model }, entities },
});

test('naturalKey e indexes sobre campos y value objects válidos no producen errores', () => {
  const { errors } = run(
    persistenceMembers({
      Order: { naturalKey: ['code'], indexes: [['code'], ['total.amount']] },
      OrderLine: { indexes: [['position']] },
    })
  );
  assert.deepEqual(errors, []);
});

test('una relación se admite por su nombre y con el sufijo Id indistintamente', () => {
  for (const member of ['order', 'orderId']) {
    const { errors } = run(persistenceMembers({ OrderLine: { indexes: [[member, 'position']] } }));
    assert.deepEqual(errors, [], `miembro '${member}'`);
  }
});

test('un miembro de indexes que no existe en la entidad es error', () => {
  const { errors } = run(persistenceMembers({ OrderLine: { indexes: [['postion']] } }));
  assert.ok(
    errors.some((e) => e.includes(`entities.OrderLine.indexes: 'postion' no es un campo ni una relación`)),
    errors.join('\n')
  );
});

test('un miembro de naturalKey que no existe en la entidad es error', () => {
  const { errors } = run(persistenceMembers({ Order: { naturalKey: ['slug'] } }));
  assert.ok(
    errors.some((e) => e.includes(`entities.Order.naturalKey: 'slug' no es un campo ni una relación`)),
    errors.join('\n')
  );
});

// Indexar por un campo de una entidad hija solo tiene sentido con `model: document`:
// ahí la hija va anidada dentro del documento de su raíz, así que es una ruta real
// del mismo registro. En el relacional vive en otra tabla y ningún índice la alcanza.
test('un dot-path a una entidad hija es válido con model: document', () => {
  const { errors } = run(persistenceMembers({ Order: { indexes: [['lines.position']] } }, 'document'));
  assert.deepEqual(errors, []);
});

test('el mismo dot-path a una entidad hija es error con model: relational', () => {
  const { errors } = run(persistenceMembers({ Order: { indexes: [['lines.position']] } }));
  assert.ok(
    errors.some((e) => e.includes("'lines.position': 'lines' es una relación")),
    errors.join('\n')
  );
});

test('ni siquiera con document se indexa por un campo de OTRO agregado', () => {
  // La frontera del agregado no la mueve el motor: de un agregado ajeno solo se
  // guarda su id, esté en una columna o en un campo del documento.
  const domain = domainForPersistenceMembers();
  domain.entities.Order.relations.customer = { entity: 'Customer', cardinality: 'many-to-one' };
  const { errors } = run({
    domain,
    'use-cases': {},
    persistence: { default: { model: 'document' }, entities: { Order: { indexes: [['customer.email']] } } },
  });
  assert.ok(
    errors.some((e) => e.includes("'customer.email': 'Customer' es otro agregado")),
    errors.join('\n')
  );
});

test('un dot-path a un campo que la entidad hija no declara es error', () => {
  const { errors } = run(persistenceMembers({ Order: { indexes: [['lines.postion']] } }, 'document'));
  assert.ok(
    errors.some((e) => e.includes("la entidad 'OrderLine' no declara el campo 'postion'")),
    errors.join('\n')
  );
});

test('un dot-path sobre un campo que no es value type compuesto es error', () => {
  const { errors } = run(persistenceMembers({ Order: { indexes: [['code.amount']] } }));
  assert.ok(
    errors.some((e) => e.includes(`'code.amount': 'code' no es un value type compuesto`)),
    errors.join('\n')
  );
});

test('un subcampo inexistente del value object es error', () => {
  const { errors } = run(persistenceMembers({ Order: { indexes: [['total.importe']] } }));
  assert.ok(
    errors.some((e) => e.includes(`el tipo 'Money' no declara el campo 'importe'`)),
    errors.join('\n')
  );
});

// --- persistence: natural key sobre un campo recalculado de una entidad hija ---

const computedNaturalKey = (entityName, naturalKey) => {
  const layers = persistenceMembers({ [entityName]: { naturalKey } });
  layers.domain.entities.OrderLine.fields.position.computed =
    'Es la última posición libre al añadir; se recompacta al borrar.';
  layers.domain.entities.Order.fields.code.computed = 'Se deriva del identificador.';
  return layers;
};

test('naturalKey sobre un campo computed de una entidad hija es aviso', () => {
  const { errors, warnings } = run(computedNaturalKey('OrderLine', ['order', 'position']));
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(
        `persistence: entities.OrderLine.naturalKey: 'position' es un campo computed de una entidad interna del agregado 'Order'`
      )
    ),
    warnings.join('\n')
  );
});

test('naturalKey sobre un campo computed de la raíz no avisa', () => {
  // La raíz no se reparte entre filas hermanas: no hay estado intermedio colisionante.
  const { warnings } = run(computedNaturalKey('Order', ['code']));
  assert.ok(!warnings.some((w) => w.includes('es un campo computed')), warnings.join('\n'));
});

test('naturalKey sobre un campo no computed de una entidad hija no avisa', () => {
  const { warnings } = run(persistenceMembers({ OrderLine: { naturalKey: ['order', 'position'] } }));
  assert.ok(!warnings.some((w) => w.includes('es un campo computed')), warnings.join('\n'));
});

// --- use-cases: exclude con dot-path (proyección de entidades hijas) ---

// Dominio con relación a hija en el mismo agregado (Order → lines → OrderLine), un campo
// escalar en la hija (costPrice) y un value object compuesto embebido (address → Address).
const domainForExclude = () => ({
  types: {
    Address: { fields: { zip: { type: 'string' }, city: { type: 'string' } } },
  },
  entities: {
    Order: entity(
      { internalNote: { type: 'string' }, address: { type: 'Address' } },
      { relations: { lines: { entity: 'OrderLine', cardinality: 'one-to-many' } } }
    ),
    OrderLine: entity({ costPrice: { type: 'decimal' }, quantity: { type: 'int' } }),
  },
  aggregates: { Order: { root: 'Order', entities: ['OrderLine'] } },
});

const excludeLayers = (exclude) => ({
  domain: domainForExclude(),
  'use-cases': {
    operations: {
      getOrder: {
        description: 'Recupera un pedido por su id.',
        kind: 'query',
        internal: true,
        input: { entity: 'Order' },
        output: { entity: 'Order', exclude },
      },
    },
  },
});

test('exclude plano de un campo existente es válido (retrocompatibilidad)', () => {
  const { errors, warnings } = run(excludeLayers(['internalNote']));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('exclude con dot-path hacia un campo de la entidad hija es válido', () => {
  const { errors, warnings } = run(excludeLayers(['lines.costPrice']));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('exclude con dot-path hacia un campo de un value object es válido', () => {
  const { errors, warnings } = run(excludeLayers(['address.zip']));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('exclude de un campo terminal inexistente en la hija es error', () => {
  const { errors } = run(excludeLayers(['lines.nope']));
  assert.ok(
    errors.some((e) =>
      e.includes(`use-cases: getOrder.output.exclude 'lines.nope': el campo 'nope' no existe en la entidad 'OrderLine'`)
    )
  );
});

test('exclude cuyo segmento intermedio no es relación ni value object es error', () => {
  const { errors } = run(excludeLayers(['internalNote.foo']));
  assert.ok(
    errors.some((e) =>
      e.includes(
        `use-cases: getOrder.output.exclude 'internalNote.foo': el campo 'internalNote' de la entidad 'Order' no es una relación ni un value object anidable`
      )
    )
  );
});

test('exclude con dot-path que cruza a otro agregado es warning', () => {
  const domain = domainForExclude();
  // Segundo agregado con su raíz, alcanzable desde OrderLine por relación.
  domain.entities.Product = entity({ costPrice: { type: 'decimal' } });
  domain.entities.OrderLine.relations = { product: { entity: 'Product', cardinality: 'many-to-one' } };
  domain.aggregates.Catalog = { root: 'Product' };
  const layers = {
    domain,
    'use-cases': {
      operations: {
        getOrder: {
          description: 'Recupera un pedido por su id.',
          kind: 'query',
          internal: true,
          input: { entity: 'Order' },
          output: { entity: 'Order', exclude: ['lines.product.costPrice'] },
        },
      },
    },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`la relación 'product' apunta al agregado 'Catalog', que se serializa por id`)
    )
  );
});

// --- use-cases: embed (referencia a otro agregado proyectada como objeto) ---

// Order (agregado propio) → customer, la raíz de otro agregado; y lines, hija
// del propio agregado.
const domainForEmbed = () => ({
  entities: {
    Order: entity(
      {},
      {
        relations: {
          lines: { entity: 'OrderLine', cardinality: 'one-to-many' },
          customer: { entity: 'Customer', cardinality: 'many-to-one' },
        },
      }
    ),
    OrderLine: entity(),
    Customer: entity({ name: { type: 'string' } }, { relations: { referrer: { entity: 'Customer', cardinality: 'many-to-one' } } }),
  },
  aggregates: {
    Order: { root: 'Order', entities: ['OrderLine'] },
    Customer: { root: 'Customer' },
  },
});

test('embeber una entidad que no figura en ningún agregado es válido (es su propio agregado)', () => {
  const domain = domainForEmbed();
  delete domain.aggregates.Customer; // Customer queda fuera de todo agregado declarado
  const layers = {
    domain,
    'use-cases': {
      operations: {
        getOrder: {
          kind: 'query',
          internal: true,
          input: { entity: 'Order' },
          output: { entity: 'Order', embed: ['customer'] },
        },
      },
    },
  };
  const { errors } = run(layers);
  assert.deepEqual(errors, []);
});

const embedLayers = (embed, { direction = 'output' } = {}) => ({
  domain: domainForEmbed(),
  'use-cases': {
    operations: {
      getOrder: {
        description: 'Recupera un pedido por su id.',
        kind: 'query',
        internal: true,
        input: direction === 'input' ? { entity: 'Order', embed } : { entity: 'Order' },
        output: direction === 'output' ? { entity: 'Order', embed } : { entity: 'Order' },
      },
    },
  },
});

test('embed de una relación hacia la raíz de otro agregado es válido', () => {
  const { errors, warnings } = run(embedLayers(['customer']));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('embed de una auto-referencia es válido: apunta a otra instancia, su propio agregado', () => {
  const layers = embedLayers([]);
  layers['use-cases'].operations.getCustomer = {
    description: 'Recupera un cliente por su id.',
    kind: 'query',
    internal: true,
    input: { entity: 'Customer' },
    output: { entity: 'Customer', embed: ['referrer'] },
  };
  const { errors } = run(layers);
  assert.deepEqual(errors, []);
});

test('embed de una relación inexistente es error', () => {
  const { errors } = run(embedLayers(['nope']));
  assert.ok(errors.some((e) => e.includes(`getOrder.output.embed 'nope': la entidad 'Order' no declara esa relación`)));
});

test('embed de una entidad hija del propio agregado es error: ya se proyecta anidada', () => {
  const { errors } = run(embedLayers(['lines']));
  assert.ok(errors.some((e) => e.includes(`getOrder.output.embed 'lines': 'OrderLine' es una entidad interna del agregado 'Order'`)));
});

test('embed de una relación to-many hacia otro agregado es error', () => {
  const layers = embedLayers(['customer']);
  layers.domain.entities.Order.relations.customer.cardinality = 'one-to-many';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`solo se pueden embeber relaciones many-to-one/one-to-one`)));
});

test('embed en el input es error: en la entrada la referencia viaja por id', () => {
  const { errors } = run(embedLayers(['customer'], { direction: 'input' }));
  assert.ok(errors.some((e) => e.includes(`getOrder.input.embed 'customer': embed solo aplica al output`)));
});

// --- storage: campos file ↔ buckets ---

const domainWithFile = (bucket = 'productImages') => ({
  entities: { Product: entity({ photo: { type: 'file', bucket } }) },
});

const storageLayer = (...bucketNames) => ({
  // `visibility` escrita porque ausente es un default tácito (CHK-MODEL-IMPLICIT-DEFAULT).
  // `signedUrlTtlSeconds` porque estos buckets son privados: sin él, el
  // aviso de «la URL firmada caduca y el diseño no dice cuándo» ensucia toda fixture
  // que solo quiera hablar de otra cosa. `maxSizeMb`, por lo mismo desde que el tope
  // de subida también se echa de menos.
  buckets: Object.fromEntries(
    bucketNames.map((name) => [
      name,
      { visibility: 'private', allowedContentTypes: ['image/png'], signedUrlTtlSeconds: 900, maxSizeMb: 10 }
    ])
  ),
});

test('bucket privado sin caducidad de URL firmada es aviso', () => {
  // `private` significa que la lectura pasa por una firma que caduca, y esa caducidad
  // es contrato con quien recibe el enlace. Sin declararla la elige quien construya y
  // no queda en el diseño: así es como un enlace pensado para minutos acaba durando
  // días sin que nadie lo haya decidido.
  const storage = storageLayer('productImages');
  delete storage.buckets.productImages.signedUrlTtlSeconds;
  const layers = { domain: domainWithFile('productImages'), 'use-cases': {}, storage };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes("buckets.productImages: es private y no declara 'signedUrlTtlSeconds'")), warnings.join(' | '));
});

test('bucket público no reclama caducidad de URL firmada', () => {
  // No hay firma que caducar: exigirla ahí sería pedir una decisión sobre un mecanismo
  // que ese bucket no usa.
  const storage = storageLayer('productImages');
  delete storage.buckets.productImages.signedUrlTtlSeconds;
  storage.buckets.productImages.visibility = 'public';
  const layers = { domain: domainWithFile('productImages'), 'use-cases': {}, storage };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('signedUrlTtlSeconds')), warnings.join(' | '));
});

test('campo file cuyo bucket existe en storage no produce errores ni warnings', () => {
  const layers = { domain: domainWithFile('productImages'), 'use-cases': {}, storage: storageLayer('productImages') };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('campo file con bucket inexistente en storage es error', () => {
  const layers = { domain: domainWithFile('otroBucket'), 'use-cases': {}, storage: storageLayer('productImages') };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`Product.fields.photo: el bucket 'otroBucket' no está en storage: buckets`)));
});

test('campo file sin capa storage es error (sin --wip)', () => {
  const layers = { domain: domainWithFile('productImages'), 'use-cases': {} };
  const { errors, pending } = run(layers, false);
  assert.ok(errors.some((e) => e.includes(`el bucket 'productImages' no está en storage: buckets (no hay capa storage)`)));
  assert.deepEqual(pending, []);
});

test('campo file sin capa storage con --wip va a pending, no a errors', () => {
  const layers = { domain: domainWithFile('productImages'), 'use-cases': {} };
  const { errors, pending } = run(layers, true);
  assert.deepEqual(errors, []);
  assert.ok(pending.some((p) => p.includes(`el bucket 'productImages' está pendiente de definir en storage`)));
});

test('bucket declarado sin ningún campo file que lo referencie es warning', () => {
  const layers = { domain: domainWithFile('productImages'), 'use-cases': {}, storage: storageLayer('productImages', 'invoices') };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes(`storage: buckets.invoices: bucket declarado pero sin ningún campo file`)));
});

// --- messaging: canales ↔ eventos/suscripciones ---

const domainForMessaging = () => ({ entities: { Product: entity() } });
const useCasesForMessaging = () => ({
  operations: { retireProduct: { kind: 'command', emits: ['ProductRetired'], errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe el producto.', http: 404 }] } },
});

test('evento y suscripción cuyo canal existe en channels no produce errores ni warnings', () => {
  const layers = {
    domain: domainForMessaging(),
    'use-cases': useCasesForMessaging(),
    messaging: {
      channels: { productEvents: {}, inventoryEvents: {} },
      publishing: { reliability: 'best-effort', events: { ProductRetired: { channel: 'productEvents', payload: {} } } },
      subscriptions: {
        StockDepleted: { source: 'inventory-service', channel: 'inventoryEvents', payload: {}, triggers: 'retireProduct', onFailure: { deadLetter: true } },
      },
    },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('evento con canal inexistente en channels es error', () => {
  const layers = {
    domain: domainForMessaging(),
    'use-cases': useCasesForMessaging(),
    messaging: {
      channels: { productEvents: {} },
      publishing: { events: { ProductRetired: { channel: 'otroCanal', payload: {} } } },
    },
  };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`messaging: publishing.events.ProductRetired.channel: el canal 'otroCanal' no está en messaging: channels`)
    )
  );
});

test('suscripción con canal inexistente en channels es error', () => {
  const layers = {
    domain: domainForMessaging(),
    'use-cases': useCasesForMessaging(),
    messaging: {
      channels: { productEvents: {} },
      subscriptions: {
        StockDepleted: { source: 'inventory-service', channel: 'otroCanal', payload: {}, triggers: 'retireProduct' },
      },
    },
  };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`messaging: subscriptions.StockDepleted.channel: el canal 'otroCanal' no está en messaging: channels`)
    )
  );
});

test('canal declarado sin ningún evento o suscripción que lo referencie es warning', () => {
  const layers = {
    domain: domainForMessaging(),
    'use-cases': useCasesForMessaging(),
    messaging: {
      channels: { productEvents: {}, canalHuerfano: {} },
      publishing: { events: { ProductRetired: { channel: 'productEvents', payload: {} } } },
    },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`messaging: channels.canalHuerfano: canal declarado pero sin ningún evento o suscripción que lo referencie`)
    )
  );
});

// --- messaging: contrato de recepción de las suscripciones ---

const useCasesForContract = () => ({
  operations: {
    retireProduct: {
      kind: 'command',
      input: { fields: { productId: { type: 'uuid', required: true }, reason: { type: 'string' } } },
      errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe el producto.', http: 404 }],
    },
  },
});

const contractLayers = (subOverrides = {}, channelOverrides = {}) => ({
  domain: domainForMessaging(),
  'use-cases': useCasesForContract(),
  messaging: {
    channels: { inventoryEvents: { external: true, ...channelOverrides } },
    subscriptions: {
      StockDepleted: {
        source: 'inventory-service',
        channel: 'inventoryEvents',
        contract: {
          envelope: 'wrapped',
          payloadPath: 'data',
          discriminator: { location: 'header', name: 'eventType', value: 'stock.depleted' },
          messageId: { location: 'header', name: 'messageId' },
        },
        payload: { productId: { type: 'uuid', required: true, wireName: 'product_id' } },
        triggers: 'retireProduct',
        onFailure: { retry: { maxAttempts: 1 } },
        ...subOverrides,
      },
    },
  },
});

test('suscripción con contrato de recepción completo no produce errores ni warnings', () => {
  const { errors, warnings } = run(contractLayers());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('campo requerido del input de triggers que no llega en el payload es error', () => {
  const layers = contractLayers({ payload: { sku: { type: 'string', required: true } } });
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`el campo requerido 'productId' del input de 'retireProduct' no llega en el payload`)
    )
  );
});

test('input mapea el payload aunque los nombres difieran', () => {
  const layers = contractLayers({
    payload: { itemId: { type: 'uuid', required: true } },
    input: { productId: 'itemId' },
  });
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('input que mapea un campo inexistente en el payload es error', () => {
  const layers = contractLayers({ input: { productId: 'itemId' } });
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`subscriptions.StockDepleted.input.productId: el campo 'itemId' no existe en el payload`)
    )
  );
});

test('input que mapea un campo que la operación no declara es error', () => {
  const layers = contractLayers({ input: { productCode: 'productId' } });
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`subscriptions.StockDepleted.input.productCode: la operación 'retireProduct' no declara ese campo`)
    )
  );
});

test('campo del payload que no alimenta el input de la operación es warning', () => {
  const layers = contractLayers({
    payload: {
      productId: { type: 'uuid', required: true },
      warehouseId: { type: 'uuid' },
    },
  });
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`subscriptions.StockDepleted.payload.warehouseId: no alimenta ningún campo del input`)
    )
  );
});

test('suscripción sobre canal external sin contract es warning', () => {
  const layers = contractLayers({ contract: undefined });
  delete layers.messaging.subscriptions.StockDepleted.contract;
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`subscriptions.StockDepleted: consume del canal externo 'inventoryEvents' sin contract —`)
    )
  );
});

test('discriminator por campo inexistente en el payload es error sin envoltura', () => {
  const layers = contractLayers({
    contract: {
      envelope: 'none',
      discriminator: { location: 'field', name: 'eventType', value: 'stock.depleted' },
    },
  });
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`subscriptions.StockDepleted.contract.discriminator: el campo 'eventType' no existe en el payload`)
    )
  );
});

test('discriminator por campo fuera del payload es warning con envelope wrapped', () => {
  const layers = contractLayers({
    contract: {
      envelope: 'wrapped',
      payloadPath: 'data',
      discriminator: { location: 'field', name: 'eventType', value: 'stock.depleted' },
    },
  });
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`contract.discriminator: el campo 'eventType' no está en payload — se asume que vive en la envoltura`)
    )
  );
});

test('messageId declarado con envelope keel es warning', () => {
  const layers = contractLayers({
    contract: {
      envelope: 'keel',
      messageId: { location: 'header', name: 'messageId' },
    },
  });
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`subscriptions.StockDepleted.contract.messageId: con envelope keel la identidad del mensaje ya es metadata.eventId`)
    )
  );
});

test('messageId declarado sin envelope sobre canal interno es warning (el default es keel)', () => {
  const layers = contractLayers(
    { channel: undefined, contract: { messageId: { location: 'header', name: 'messageId' } } },
    { external: false }
  );
  delete layers.messaging.subscriptions.StockDepleted.channel;
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes(`contract.messageId: con envelope keel`)));
});

test('messageId declarado con envelope wrapped o sobre canal external no avisa', () => {
  const wrapped = run(contractLayers()).warnings;
  assert.ok(!wrapped.some((w) => w.includes('contract.messageId:')));
  // Canal external sin envelope explícito: el default es `none`, no `keel`.
  const external = run(
    contractLayers({ contract: { messageId: { location: 'header', name: 'messageId' } } })
  ).warnings;
  assert.ok(!external.some((w) => w.includes('contract.messageId:')));
});

// Dos suscripciones sobre el mismo canal: cada listener ve el destino entero, así que
// o hay algo con que distinguir los mensajes propios de los ajenos, o deserializa los
// de otro. La envoltura Keel lo resuelve sola (`metadata.eventType`); sin ella, no.
const sharedChannelLayers = (contract) => {
  const layers = contractLayers({ contract });
  layers.messaging.subscriptions.StockRestocked = {
    ...layers.messaging.subscriptions.StockDepleted,
    contract: contract ? { ...contract } : undefined
  };
  return layers;
};

test('canal compartido sin discriminador ni envoltura Keel es warning en cada suscripción', () => {
  const { errors, warnings } = run(sharedChannelLayers({ envelope: 'none' }));
  assert.deepEqual(errors, []);
  for (const event of ['StockDepleted', 'StockRestocked']) {
    assert.ok(
      warnings.some((w) =>
        w.includes(`subscriptions.${event}.contract.discriminator: el canal 'inventoryEvents' lo comparten 2 suscripciones`)
      )
    );
  }
});

test('canal compartido con envoltura Keel no avisa: metadata.eventType ya lo distingue', () => {
  const layers = sharedChannelLayers({ envelope: 'keel' });
  // Con envoltura Keel el canal no puede ser external, que es lo que fuerza el default `none`.
  layers.messaging.channels.inventoryEvents = { external: false };
  const warnings = run(layers).warnings;
  assert.ok(!warnings.some((w) => w.includes('contract.discriminator: el canal')));
});

test('canal compartido con discriminador declarado no avisa, y una sola suscripción tampoco', () => {
  const declared = run(
    sharedChannelLayers({
      envelope: 'none',
      discriminator: { location: 'header', name: 'eventType', value: 'stock.depleted' }
    })
  ).warnings;
  assert.ok(!declared.some((w) => w.includes('contract.discriminator: el canal')));

  // Sin canal compartido no hay a quién confundir: la regla no se dispara.
  const alone = run(contractLayers({ contract: { envelope: 'none' } })).warnings;
  assert.ok(!alone.some((w) => w.includes('contract.discriminator: el canal')));
});

test('publicar en un canal marcado external es warning', () => {
  const layers = contractLayers();
  layers.messaging.publishing = {
    events: { ProductRetired: { channel: 'inventoryEvents', payload: { productId: { type: 'uuid' } } } },
  };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) =>
      w.includes(`publishing.events.ProductRetired.channel: 'inventoryEvents' está marcado external`)
    )
  );
});

test('wireName en una capa interna es error', () => {
  const layers = {
    domain: { entities: { Product: entity({ sku: { type: 'string', wireName: 'product_sku' } }) } },
    'use-cases': {},
  };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`domain: Product.fields.sku: wireName solo es válido en contratos de sistemas externos`)
    )
  );
});

// --- M2M: audience ↔ reglas de acceso, serviceAuth y serviceClients ---

const domainForM2m = () => ({ entities: { Product: entity() } });
const useCasesForM2m = () => ({
  operations: {
    getProduct: { kind: 'query', input: { fields: { id: { type: 'uuid' } } }, output: { entity: 'Product' } },
    getProductPrice: { kind: 'query', input: { fields: { id: { type: 'uuid' } } }, output: { entity: 'Product' } },
  },
});

const m2mLayers = (apiOverrides = {}, securityOverrides = {}) => ({
  domain: domainForM2m(),
  'use-cases': useCasesForM2m(),
  api: {
    endpoints: {
      getProduct: { method: 'GET', path: '/products/{id}' },
      getProductPrice: { method: 'GET', path: '/products/{id}/price', audience: 'services' },
    },
    ...apiOverrides,
  },
  security: {
    authentication: {
      protocol: 'oidc',
      serviceAuth: { protocol: 'client-credentials', validateAudience: true },
    },
    permissions: { 'product:read': { description: 'Leer productos y precios' } },
    serviceClients: {
      'billing-service': { description: 'Consulta precios para facturar', scopes: ['product:read'] },
    },
    access: {
      default: { level: 'public' },
      rules: {
        getProductPrice: { level: 'service', scopes: ['product:read'] },
      },
    },
    ...securityOverrides,
  },
});

test('diseño M2M bien formado no produce errores ni warnings', () => {
  const { errors, warnings } = run(m2mLayers());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('api + security sin campos M2M sigue validando limpio (retrocompatibilidad)', () => {
  const layers = {
    domain: domainForM2m(),
    'use-cases': useCasesForM2m(),
    api: {
      endpoints: {
        getProduct: { method: 'GET', path: '/products/{id}' },
        getProductPrice: { method: 'GET', path: '/products/{id}/price' },
      },
    },
    security: {
      authentication: { protocol: 'oidc' },
      access: { default: { level: 'required' } },
    },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('level service sobre endpoint audience users es error', () => {
  const layers = m2mLayers();
  layers.api.endpoints.getProductPrice.audience = 'users';
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`access.rules.getProductPrice: level 'service' pero el endpoint de la operación es audience 'users'`)
    )
  );
});

test('level service sobre endpoint audience both es error', () => {
  const layers = m2mLayers();
  layers.api.endpoints.getProductPrice.audience = 'both';
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`access.rules.getProductPrice: level 'service' en un endpoint audience 'both' excluiría a los usuarios`)
    )
  );
});

test('endpoint audience services con regla level required es error', () => {
  const layers = m2mLayers();
  layers.security.access.rules.getProductPrice = { level: 'required' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`api: endpoints.getProductPrice: audience 'services' pero su regla de acceso (access.rules.getProductPrice) es level 'required'`)
    )
  );
});

test('endpoint audience services cuya regla efectiva es un default humano es error', () => {
  const layers = m2mLayers();
  delete layers.security.access.rules;
  layers.security.access.default = { level: 'required' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`api: endpoints.getProductPrice: audience 'services' pero su regla de acceso (access.default) es level 'required'`)
    )
  );
});

test('scope inexistente en una regla de acceso es error', () => {
  const layers = m2mLayers();
  layers.security.access.rules.getProductPrice.scopes = ['price:read'];
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`security: access.rules.getProductPrice: el scope 'price:read' no existe en security: permissions`)
    )
  );
});

test('scope inexistente en un serviceClient es error', () => {
  const layers = m2mLayers();
  layers.security.serviceClients['billing-service'].scopes = ['price:read'];
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`security: serviceClients.billing-service: el scope 'price:read' no existe en security: permissions`)
    )
  );
});

test('level service con roles es error', () => {
  const layers = m2mLayers();
  layers.security.roles = { admin: { description: 'Administrador del sistema' } };
  layers.security.access.rules.getProductPrice.roles = ['admin'];
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`security: access.rules.getProductPrice: level 'service' no admite roles`)
    )
  );
});

test('scopes en una regla que ni es service ni cubre un endpoint both es error', () => {
  const layers = m2mLayers();
  layers.api.endpoints.getProduct.audience = 'users';
  layers.security.access.rules.getProduct = { level: 'required', scopes: ['product:read'] };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`security: access.rules.getProduct: declara scopes pero ni es level 'service' ni su endpoint es audience 'both'`)
    )
  );
});

test('endpoint audience both con required + scopes es válido', () => {
  const layers = m2mLayers();
  layers.api.endpoints.getProductPrice.audience = 'both';
  layers.security.access.rules.getProductPrice = { level: 'required', scopes: ['product:read'] };
  const { errors } = run(layers);
  assert.deepEqual(errors, []);
});

test('endpoints máquina sin serviceAuth es error', () => {
  const layers = m2mLayers();
  delete layers.security.authentication.serviceAuth;
  delete layers.security.serviceClients;
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`api: hay endpoints con audience 'services' o 'both' pero security: authentication no declara serviceAuth`)
    )
  );
});

test('serviceClients sin serviceAuth es error', () => {
  const layers = m2mLayers();
  delete layers.security.authentication.serviceAuth;
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`security: serviceClients declarado sin authentication.serviceAuth`)));
});

test('serviceClients sin ningún endpoint máquina es warning', () => {
  const layers = m2mLayers();
  layers.api.endpoints.getProductPrice.audience = 'users';
  layers.security.access.rules.getProductPrice = { level: 'required' };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes(`security: serviceClients declarado pero ningún endpoint es audience 'services' ni 'both'`))
  );
});

test('level service sin scopes es warning', () => {
  const layers = m2mLayers();
  delete layers.security.access.rules.getProductPrice.scopes;
  delete layers.security.serviceClients;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) =>
      w.includes(`security: access.rules.getProductPrice: level 'service' sin scopes`)
    )
  );
});

test('endpoint audience services con level public es warning', () => {
  const layers = m2mLayers();
  layers.security.access.rules.getProductPrice = { level: 'public' };
  delete layers.security.serviceClients;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) =>
      w.includes(`api: endpoints.getProductPrice: audience 'services' con level 'public'`)
    )
  );
});

test('scope concedido a un serviceClient que ninguna regla exige es warning', () => {
  const layers = m2mLayers();
  layers.security.permissions['product:write'] = { description: 'Modificar productos' };
  layers.security.serviceClients['billing-service'].scopes.push('product:write');
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) =>
      w.includes(`security: serviceClients.billing-service: el scope 'product:write' no lo exige ninguna regla de acceso`)
    )
  );
});

test('scope exigido por una regla sin ningún serviceClient que lo tenga es warning', () => {
  const layers = m2mLayers();
  layers.security.serviceClients['billing-service'].scopes = ['product:write'];
  layers.security.permissions['product:write'] = { description: 'Modificar productos' };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) =>
      w.includes(`security: el scope 'product:read' exigido por las reglas de acceso no está concedido a ningún serviceClient`)
    )
  );
});

test('defaultAudience services aplica a los endpoints derivados por auto', () => {
  const layers = m2mLayers({ auto: true, defaultAudience: 'services', endpoints: undefined });
  delete layers.api.endpoints;
  layers.security.access = {
    default: { level: 'service', scopes: ['product:read'] },
  };
  const { errors } = run(layers);
  assert.deepEqual(errors, []);
});

// --- http-clients: tipado de requests/responses y coherencia path ↔ pathParams ---

const domainForHttp = () => ({
  types: {
    Sku: { type: 'string' },
    Money: { type: 'decimal' },
  },
  entities: { Product: entity() },
});

// `timeoutMs` se inyecta por defecto: desde que existe el aviso de llamada sin tope, una
// fixture que no lo declare emite uno legítimo y ajeno a lo que el caso mide. Se pone
// aquí y no en cada caso para que los que SÍ quieran medirlo puedan pasarlo a null.
// Sin capa dependencies el cliente no lo cita nadie (CHK-HTTP-CLIENT-UNUSED, G47): estos casos miden la forma de la
// llamada, no quién la usa, así que ese aviso se aparta.
const NO_DEPENDENCIES = 'el diseño no tiene capa dependencies';
const callWarnings = (warnings) => warnings.filter((warning) => !warning.includes(NO_DEPENDENCIES));

const httpLayers = (call) => ({
  domain: domainForHttp(),
  'use-cases': {},
  'http-clients': {
    clients: {
      'pricing-service': {
        purpose: 'Precios vigentes por SKU',
        calls: { getPrice: { timeoutMs: 2000, ...call } },
      },
    },
  },
});

test('llamada solo-prosa sigue validando limpio (retrocompatibilidad)', () => {
  const { errors, warnings } = run(httpLayers({ contract: 'GET /prices/{sku} -> { amount: decimal }' }));
  assert.deepEqual(errors, []);
  assert.deepEqual(callWarnings(warnings), []);
});

test('llamada estructurada bien formada no produce errores ni warnings', () => {
  const { errors, warnings } = run(
    httpLayers({
      contract: 'Precio vigente de un SKU',
      method: 'GET',
      path: '/prices/{sku}',
      request: { pathParams: { sku: { type: 'Sku' } }, queryParams: { currency: { type: 'string' } } },
      response: { fields: { amount: { type: 'Money' } } },
    })
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(callWarnings(warnings), []);
});

test('tipo inexistente en response.fields es error', () => {
  const { errors } = run(
    httpLayers({
      contract: 'Precio vigente de un SKU',
      method: 'GET',
      path: '/prices',
      response: { fields: { amount: { type: 'Price' } } },
    })
  );
  assert.ok(
    errors.some((e) =>
      e.includes(`http-clients: clients.pricing-service.calls.getPrice.response.fields.amount: el tipo 'Price' no existe en domain: types`)
    )
  );
});

test('tipo inexistente en request.body es error', () => {
  const { errors } = run(
    httpLayers({
      contract: 'Autoriza un cobro',
      method: 'POST',
      path: '/charges',
      request: { body: { amount: { type: 'Importe' } } },
    })
  );
  assert.ok(
    errors.some((e) =>
      e.includes(`http-clients: clients.pricing-service.calls.getPrice.request.body.amount: el tipo 'Importe' no existe en domain: types`)
    )
  );
});

test('variable de path no declarada en pathParams es error', () => {
  const { errors } = run(
    httpLayers({
      contract: 'Precio vigente de un SKU',
      method: 'GET',
      path: '/prices/{sku}',
      request: { pathParams: { other: { type: 'string' } } },
    })
  );
  assert.ok(errors.some((e) => e.includes(`request.pathParams: la variable '{sku}' de path no está declarada`)));
  assert.ok(errors.some((e) => e.includes(`request.pathParams.other: no aparece como '{other}' en path`)));
});

test('path con variables sin request.pathParams es warning', () => {
  const { errors, warnings } = run(
    httpLayers({ contract: 'Precio vigente de un SKU', method: 'GET', path: '/prices/{sku}' })
  );
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes(`path con variables {…} sin request.pathParams`)));
});

test('response tipada sin method+path es warning', () => {
  const { warnings } = run(
    httpLayers({
      contract: 'GET /prices/{sku} -> { amount: decimal }',
      response: { fields: { amount: { type: 'Money' } } },
    })
  );
  assert.ok(
    warnings.some((w) => w.includes(`declara request/response tipados pero no method+path`))
  );
});

test('circuitBreaker sin fallback es warning y con fallback no', () => {
  const base = { contract: 'GET /prices -> lista de precios', method: 'GET', path: '/prices' };
  const sin = run(httpLayers({ ...base, circuitBreaker: { failureRateThreshold: 50 } }));
  assert.ok(sin.warnings.some((w) => w.includes(`circuitBreaker sin fallback`)));
  const con = run(httpLayers({ ...base, circuitBreaker: { failureRateThreshold: 50 }, fallback: 'usa el último precio cacheado' }));
  assert.ok(!con.warnings.some((w) => w.includes(`circuitBreaker sin fallback`)));
});

// Reintentar es ejecutar otra vez: en una escritura ajena, el reintento duplica el
// efecto al otro lado y un timeout no distingue "no llegó" de "llegó y se hizo".
test('retry sobre una escritura ajena sin idempotencia declarada es warning', () => {
  const escritura = {
    contract: 'POST /withdrawals inscribe la retirada',
    method: 'POST',
    path: '/withdrawals',
    retry: { maxAttempts: 3, retryOn: ['timeout'] },
  };
  const sin = run(httpLayers(escritura));
  assert.ok(sin.warnings.some((w) => w.includes('reintenta un POST sin declarar')), sin.warnings.join('\n'));

  const con = run(httpLayers({ ...escritura, idempotency: { keyFrom: 'payload-hash' } }));
  assert.ok(!con.warnings.some((w) => w.includes('reintenta un POST')), con.warnings.join('\n'));
  assert.deepEqual(con.errors, []);
});

test('una lectura no gana el aviso, y una clave en un GET sí', () => {
  const lectura = { contract: 'GET /prices -> precios', method: 'GET', path: '/prices' };
  const conRetry = run(httpLayers({ ...lectura, retry: { maxAttempts: 3 } }));
  assert.ok(!conRetry.warnings.some((w) => w.includes('sin declarar')), conRetry.warnings.join('\n'));

  const conClave = run(httpLayers({ ...lectura, idempotency: { keyFrom: 'payload-hash' } }));
  assert.ok(conClave.warnings.some((w) => w.includes(`'idempotency' en un GET no aporta nada`)));
});

test('campo file en request con bucket inexistente es error', () => {
  const layers = httpLayers({
    contract: 'Sube el comprobante del cobro',
    method: 'POST',
    path: '/receipts',
    request: { body: { receipt: { type: 'file', bucket: 'receipts' } } },
  });
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`request.body.receipt: el bucket 'receipts' no está en storage: buckets (no hay capa storage)`)
    )
  );
});

test('messaging sin channels ni channel sigue validando limpio (retrocompatibilidad)', () => {
  const layers = {
    domain: domainForMessaging(),
    'use-cases': useCasesForMessaging(),
    messaging: {
      publishing: { reliability: 'best-effort', events: { ProductRetired: { payload: {} } } },
      subscriptions: {
        StockDepleted: { source: 'inventory-service', payload: {}, triggers: 'retireProduct', onFailure: { deadLetter: true } },
      },
    },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// --- Cardinalidad en campos (DSL 2.1: list) ---

const domainForList = () => ({
  entities: { Product: entity({ name: { type: 'string' } }) },
  aggregates: { Catalog: { root: 'Product' } },
});

const batchLayers = (idsField) => ({
  domain: domainForList(),
  'use-cases': {
    operations: {
      getProductsByIds: {
        description: 'Resuelve varios productos por sus identificadores en una sola llamada.',
        kind: 'query',
        internal: true,
        input: { fields: { ids: idsField } },
        output: { entity: 'Product', list: true },
      },
    },
  },
});

test('campo list en el input de una operación es válido', () => {
  const { errors, warnings } = run(
    batchLayers({ type: 'uuid', list: true, required: true, constraints: { minItems: 1, maxItems: 100 } })
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(otherThanSortNotice(warnings), []);
});

test('campo list de escalar y de value object en una entidad es válido', () => {
  const domain = domainForList();
  domain.types = { Discount: { fields: { code: { type: 'string' }, percentage: { type: 'decimal' } } } };
  domain.entities.Product.fields.tags = { type: 'string', list: true };
  domain.entities.Product.fields.discounts = { type: 'Discount', list: true, constraints: { maxItems: 10 } };
  const { errors, warnings } = run({ domain, 'use-cases': {} });
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('campo list de un tipo inexistente sigue siendo error de tipo', () => {
  const domain = domainForList();
  domain.entities.Product.fields.discounts = { type: 'Discount', list: true };
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(errors.some((e) => e.includes(`domain: Product.fields.discounts: el tipo 'Discount' no existe`)));
});

test('campo list dentro de un value object es error', () => {
  const domain = domainForList();
  domain.types = { Address: { fields: { zip: { type: 'string' }, lines: { type: 'string', list: true } } } };
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(
    errors.some((e) =>
      e.includes(`domain: types.Address.fields.lines: list no es válido dentro de un value object`)
    )
  );
});

test('campo list en pathParams de un http-client es error', () => {
  const layers = {
    domain: domainForList(),
    'use-cases': {},
    'http-clients': {
      clients: {
        pricing: {
          baseUrl: 'https://pricing.example.com',
          calls: {
            getPrices: {
              contract: 'GET /prices/{sku} -> precio del producto',
              method: 'GET',
              path: '/prices/{sku}',
              request: { pathParams: { sku: { type: 'string', list: true } } },
            },
          },
        },
      },
    },
  };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`request.pathParams.sku: list no es válido en pathParams`)));
});

test('minItems mayor que maxItems es error', () => {
  const { errors } = run(batchLayers({ type: 'uuid', list: true, constraints: { minItems: 10, maxItems: 5 } }));
  assert.ok(
    errors.some((e) => e.includes(`getProductsByIds.input.ids: minItems (10) no puede ser mayor que maxItems (5)`))
  );
});

// --- CORS: coherencia con la capa api y con tokenLocation ---

const corsLayers = (cors, securityOverrides = {}) => ({
  domain: domainForM2m(),
  'use-cases': useCasesForM2m(),
  api: {
    endpoints: {
      getProduct: { method: 'GET', path: '/products/{id}' },
      getProductPrice: { method: 'GET', path: '/products/{id}/price' },
    },
  },
  security: {
    authentication: { protocol: 'oidc' },
    access: { default: { level: 'required' } },
    cors,
    ...securityOverrides,
  },
});

test('cors bien formado con capa api no produce errores ni warnings', () => {
  const { errors, warnings } = run(corsLayers({ description: 'Consumido por la SPA de back-office.' }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('cors sin capa api es error', () => {
  const layers = corsLayers({ description: 'Consumido por la SPA de back-office.' });
  delete layers.api;
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('cors declarado sin capa api')));
});

test('cors con tokenLocation cookie y allowCredentials false es error', () => {
  const layers = corsLayers({ description: 'Consumido por la SPA de back-office.' });
  layers.security.authentication.tokenLocation = 'cookie';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('cors.allowCredentials debe ser true con tokenLocation cookie')));
});

test('cors con tokenLocation cookie y allowCredentials true es válido', () => {
  const layers = corsLayers({ description: 'Consumido por la SPA de back-office.', allowCredentials: true });
  layers.security.authentication.tokenLocation = 'cookie';
  const { errors } = run(layers);
  assert.deepEqual(errors, []);
});

// --- dependencies: qué otros servidores necesita este y cómo lee su dato ---

const depsLayers = () => ({
  domain: {
    entities: {
      Order: entity({ total: { type: 'decimal', required: true } }),
      ProductSnapshot: entity({
        productId: { type: 'uuid', required: true, unique: true },
        price: { type: 'decimal', required: true },
      }),
    },
  },
  'use-cases': {
    operations: {
      createOrder: {
        description: 'Crea un pedido a partir de los productos elegidos.',
        kind: 'command',
        input: { fields: { productId: { type: 'uuid', required: true } } },
        output: { entity: 'Order' },
        errors: [{ code: 'PRICE_UNAVAILABLE', when: 'No se conoce el precio vigente del producto.' }],
      },
      applyProductSnapshot: {
        description: 'Actualiza la copia local del producto con lo que informa catalog.',
        kind: 'command',
        internal: true,
        input: { fields: { productId: { type: 'uuid', required: true }, price: { type: 'decimal', required: true } } },
        output: 'void',
      },
    },
  },
  // 200 y no 201: sin lectura del pedido por id, un 201 abriría CHK-API-CREATED-NO-READ, que
  // no es lo que miden estos casos (todos afirman silencio).
  api: { endpoints: { createOrder: { method: 'POST', path: '/orders', successStatus: 200 } } },
  security: { authentication: { protocol: 'oidc' }, access: { default: { level: 'required' } } },
  messaging: {
    subscriptions: {
      ProductUpdated: {
        source: 'catalog',
        payload: { productId: { type: 'uuid', required: true }, price: { type: 'decimal', required: true } },
        triggers: 'applyProductSnapshot',
        onFailure: { deadLetter: true },
      },
    },
  },
  'http-clients': {
    clients: {
      catalog: {
        purpose: 'Resolver la información de productos al construir pedidos.',
        calls: { getProductsByIds: { timeoutMs: 2000, contract: 'POST /internal/products/batch-get -> lista de productos.' } },
      },
    },
  },
  dependencies: {
    dependencies: {
      catalog: {
        description: 'Fuente de verdad de productos y precios.',
        contract: { version: '0.2.0' },
        needs: {
          productPricing: {
            description: 'Precio y estado del producto al construir un pedido.',
            usedBy: ['createOrder'],
            strategy: 'replicated',
            fetchedFrom: { client: 'catalog', call: 'getProductsByIds' },
            onUnavailable: { action: 'fail', error: 'PRICE_UNAVAILABLE' },
            replica: {
              entity: 'ProductSnapshot',
              keyField: 'productId',
              fedBy: ['ProductUpdated'],
              onMiss: { action: 'fetch' },
            },
          },
        },
      },
    },
  },
  persistence: { default: { model: 'relational' }, entities: { Order: {}, ProductSnapshot: {} }, consistency: { optimisticLocking: 'all' }, audit: { timestamps: 'all', authorship: 'none' } },
});

const need = (layers) => layers.dependencies.dependencies.catalog.needs.productPricing;

test('dependencies coherente no produce errores ni warnings', () => {
  const { errors, warnings } = run(depsLayers());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// G47 (corridas room-bookings, 2026-12-06): sin capa dependencies ya no valida limpio si hay clientes HTTP: ninguna
// operación los usa de forma declarada, y build no puede inyectarlos ni sacar de la transacción a quien los llama.
test('spec sin capa dependencies: cada cliente HTTP avisa de que nadie lo usa de forma declarada (G47)', () => {
  const layers = depsLayers();
  delete layers.dependencies;
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  const clients = Object.keys(layers['http-clients']?.clients ?? {});
  assert.ok(clients.length > 0, 'el caso necesita algún cliente HTTP');
  assert.deepEqual(
    warnings,
    clients.map((client) => warnings.find((warning) => warning.startsWith(`http-clients: clients.${client}: el diseño no tiene capa dependencies`)))
  );
});

test('usedBy hacia una operación inexistente es error', () => {
  const layers = depsLayers();
  need(layers).usedBy = ['repriceOrder'];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`usedBy: la operación 'repriceOrder' no existe en use-cases`)));
});

test('un need que pide el dato al proveedor sin declarar onUnavailable es aviso', () => {
  // La decisión que falta no es un detalle de implementación: es qué ve el cliente
  // cuando el proveedor no contesta. Una activación lo declara en `onFailure` y una
  // réplica en `onMiss`; el dato que se PIDE no tenía dónde, y acababa en la prosa del
  // `fallback` de la llamada — que el generador no puede aplicar.
  const layers = depsLayers();
  delete need(layers).onUnavailable;
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes("needs.productPricing: no declara 'onUnavailable'")), warnings.join(' | '));
});

test('onUnavailable.error que ninguna operación declara es error', () => {
  // Mismo trato que `onMiss.error`: el generador lanza esa excepción, y solo existe si
  // alguna operación la declaró en su catálogo.
  const layers = depsLayers();
  need(layers).onUnavailable = { action: 'fail', error: 'PRICING_DOWN' };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes("onUnavailable.error: el código 'PRICING_DOWN' no lo declara ninguna operación")), errors.join(' | '));
});

test('onUnavailable declarado por una operación ajena a usedBy es aviso', () => {
  const layers = depsLayers();
  layers['use-cases'].operations.applyProductSnapshot.errors = [
    { code: 'SNAPSHOT_STALE', when: 'La copia local es más vieja que el evento recibido.' }
  ];
  need(layers).onUnavailable = { action: 'fail', error: 'SNAPSHOT_STALE' };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes("onUnavailable.error: 'SNAPSHOT_STALE' no lo declara ninguna de las operaciones de usedBy")), warnings.join(' | '));
});

test('fetchedFrom con cliente inexistente es error', () => {
  const layers = depsLayers();
  need(layers).fetchedFrom.client = 'pricing';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`fetchedFrom: el cliente 'pricing' no está en http-clients: clients`)));
});

test('fetchedFrom sin capa http-clients queda pendiente con --wip', () => {
  const layers = depsLayers();
  delete layers['http-clients'];
  const { errors, pending } = run(layers, true);
  assert.deepEqual(errors, []);
  assert.ok(pending.some((p) => p.includes(`fetchedFrom: el cliente 'catalog' está pendiente de definir`)));
});

test('fetchedFrom sin capa http-clients es error sin --wip', () => {
  const layers = depsLayers();
  delete layers['http-clients'];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('(no hay capa http-clients)')));
});

test('fetchedFrom con llamada inexistente es error', () => {
  const layers = depsLayers();
  need(layers).fetchedFrom.call = 'getProduct';
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`fetchedFrom: la llamada 'getProduct' no existe en http-clients: clients.catalog.calls`))
  );
});

test('replica hacia una entidad inexistente es error', () => {
  const layers = depsLayers();
  need(layers).replica.entity = 'ProductCopy';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`replica.entity: la entidad 'ProductCopy' no existe en domain: entities`)));
});

test('replica.keyField que no es campo de la entidad es error', () => {
  const layers = depsLayers();
  need(layers).replica.keyField = 'sku';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`replica.keyField: el campo 'sku' no existe en la entidad 'ProductSnapshot'`)));
});

test('replica sin capa persistence es error incluso con --wip', () => {
  const layers = depsLayers();
  delete layers.persistence;
  const { errors } = run(layers, true);
  assert.ok(errors.some((e) => e.includes('replica: una copia local exige capa persistence')));
});

test('replica cuya entidad no está en persistence.entities es warning', () => {
  const layers = depsLayers();
  delete layers.persistence.entities.ProductSnapshot;
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes(`'ProductSnapshot' no aparece en persistence: entities`)));
});

test('replica.keyField sin unique es warning', () => {
  const layers = depsLayers();
  delete layers.domain.entities.ProductSnapshot.fields.productId.unique;
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes(`replica.keyField: 'productId' no es unique`)));
});

test('fedBy hacia un evento no suscrito es error', () => {
  const layers = depsLayers();
  need(layers).replica.fedBy = ['ProductRetired'];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`fedBy: el evento 'ProductRetired' no está en messaging: subscriptions`)));
});

test('fedBy sin capa messaging queda pendiente con --wip', () => {
  const layers = depsLayers();
  delete layers.messaging;
  delete layers['use-cases'].operations.applyProductSnapshot;
  const { pending } = run(layers, true);
  assert.ok(pending.some((p) => p.includes(`fedBy: el evento 'ProductUpdated' está pendiente de definir`)));
});

test('fedBy cuyo source no coincide con la dependencia es warning', () => {
  const layers = depsLayers();
  layers.messaging.subscriptions.ProductUpdated.source = 'inventory';
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes(`declara source 'inventory', distinto de la dependencia 'catalog'`)));
});

test('onMiss.error que no declara ninguna operación es error', () => {
  const layers = depsLayers();
  need(layers).replica.onMiss = { action: 'fail', error: 'PRODUCT_UNKNOWN' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`onMiss.error: el código 'PRODUCT_UNKNOWN' no lo declara ninguna operación`))
  );
});

test('onMiss.error declarado fuera de las operaciones de usedBy es warning', () => {
  const layers = depsLayers();
  need(layers).replica.onMiss = { action: 'fail', error: 'PRICE_UNAVAILABLE' };
  need(layers).usedBy = ['applyProductSnapshot'];
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes(`'PRICE_UNAVAILABLE' no lo declara ninguna de las operaciones de usedBy`)));
});

test('dos needs replicando la misma entidad es warning', () => {
  const layers = depsLayers();
  layers.dependencies.dependencies.catalog.needs.productAvailability = {
    usedBy: ['createOrder'],
    strategy: 'replicated',
    replica: {
      entity: 'ProductSnapshot',
      keyField: 'productId',
      fedBy: ['ProductUpdated'],
      onMiss: { action: 'degrade', degradedTo: 'Se asume disponible y se revisa al confirmar.' },
    },
  };
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes(`'ProductSnapshot' ya la replica el need 'productPricing'`)));
});

test('compensations hacia un evento no suscrito es error', () => {
  const layers = depsLayers();
  layers.dependencies.dependencies.catalog.compensations = [
    { onEvent: 'OrderPaymentFailed', description: 'Revierte la reserva contra catalog.' },
  ];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`el evento 'OrderPaymentFailed' no está en messaging: subscriptions`)));
});

test('cliente http que ningún need usa es warning', () => {
  const layers = depsLayers();
  layers['http-clients'].clients.shipping = {
    purpose: 'Calcular los gastos de envío del pedido.',
    calls: { quote: { timeoutMs: 2000, contract: 'POST /quotes -> coste de envío.' } },
  };
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes('clients.shipping: ningún need ni activación de dependencies lo usa')));
});

test('suscripción cuyo source no está en dependencies es warning', () => {
  const layers = depsLayers();
  layers.messaging.subscriptions.StockDepleted = {
    source: 'inventory',
    payload: { productId: { type: 'uuid', required: true }, price: { type: 'decimal', required: true } },
    triggers: 'applyProductSnapshot',
  };
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes(`subscriptions.StockDepleted: su source 'inventory' no está declarado`)));
});

// --- dependencies: activaciones (pedirle trabajo a otro, no leerle un dato) ----

/**
 * Un servicio que no lee nada de `notifications`: solo le pide que envíe el
 * aviso. Es el caso que antes había que disfrazar de `need`.
 */
const activationLayers = () => ({
  domain: { entities: { Order: entity({ total: { type: 'decimal', required: true } }) } },
  'use-cases': {
    operations: {
      confirmOrder: {
        description: 'Confirma el pedido y avisa al comprador.',
        kind: 'command',
        input: { fields: { orderId: { type: 'uuid', required: true } } },
        output: { entity: 'Order' },
        // Encarga trabajo a otro servidor por POST: sin guarda, un reenvío del comprador
        // manda dos correos, y eso ya salió del proceso.
        idempotency: { keySource: 'client-key', ttlSeconds: 3600 },
        errors: [
          { code: 'NOTICE_UNAVAILABLE', when: 'No se pudo encargar el aviso al comprador.' },
          // Los dos desenlaces del mecanismo, nombrados. No son adorno del fixture: sin
          // ellos el diseño recibe el aviso de «se usarán los canónicos», y este test
          // afirma cero warnings. Declararlos es también el camino que documenta
          // docs/framework-errors.md para sustituir un canónico.
          { code: 'IDEMPOTENCY_KEY_IN_PROGRESS', when: 'Otra petición con la misma clave está en curso.', http: 409 },
          { code: 'IDEMPOTENCY_KEY_REUSED', when: 'La misma clave llega con otro contenido.', http: 409 }
        ],
      },
    },
  },
  api: { endpoints: { confirmOrder: { method: 'POST', path: '/orders/{orderId}/confirm', successStatus: 200 } } },
  security: { authentication: { protocol: 'oidc' }, access: { default: { level: 'required' } } },
  'http-clients': {
    clients: {
      notifications: {
        purpose: 'Encargar el envío de avisos al comprador.',
        calls: { sendEmail: { timeoutMs: 2000, contract: 'POST /emails -> acuse del encargo.' } },
      },
    },
  },
  dependencies: {
    dependencies: {
      notifications: {
        description: 'Servicio de avisos: no le leemos nada, le pedimos que envíe.',
        contract: { version: '1.2.0' },
        activations: {
          sendOrderConfirmation: {
            triggeredBy: ['confirmOrder'],
            via: { client: 'notifications', call: 'sendEmail' },
            effect: 'Sale un correo de confirmación hacia el comprador.',
            onFailure: { action: 'fail', error: 'NOTICE_UNAVAILABLE' },
          },
        },
      },
    },
  },
  persistence: { default: { model: 'relational' }, entities: { Order: {} }, consistency: { optimisticLocking: 'all' }, audit: { timestamps: 'all', authorship: 'none' } },
});

const activation = (layers) => layers.dependencies.dependencies.notifications.activations.sendOrderConfirmation;

test('una dependencia solo de activación valida limpia, sin need inventado', () => {
  const { errors, warnings } = run(activationLayers());
  assert.deepEqual(errors, []);
  // La regresión que motivó todo esto: el cliente HTTP ya no queda huérfano por
  // no colgar de ningún `need`.
  assert.deepEqual(warnings, []);
});

test('triggeredBy hacia una operación inexistente es error', () => {
  const layers = activationLayers();
  activation(layers).triggeredBy = ['cancelOrder'];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`triggeredBy: la operación 'cancelOrder' no existe en use-cases`)));
});

test('via hacia una llamada que no existe es error', () => {
  const layers = activationLayers();
  activation(layers).via = { client: 'notifications', call: 'sendSms' };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`via: la llamada 'sendSms' no existe en http-clients`)));
});

test('activar por evento exige que el evento se publique', () => {
  const layers = activationLayers();
  activation(layers).via = { publishes: 'DeliveryRequested' };
  delete activation(layers).onFailure;
  delete layers['http-clients'];

  const missing = run(layers);
  assert.ok(missing.errors.some((e) => e.includes(`el evento 'DeliveryRequested' no está en messaging: publishing.events`)));

  layers.messaging = {
    publishing: {
      events: { DeliveryRequested: { payload: { recipient: { type: 'string', required: true } } } },
    },
  };
  const declared = run(layers);
  assert.deepEqual(declared.errors, []);
});

test('awaits outcome por evento es contradictorio', () => {
  const layers = activationLayers();
  delete layers['http-clients'];
  activation(layers).via = { publishes: 'DeliveryRequested' };
  activation(layers).awaits = 'outcome';
  delete activation(layers).onFailure;
  layers.messaging = {
    publishing: { events: { DeliveryRequested: { payload: { recipient: { type: 'string', required: true } } } } },
  };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`awaits: 'outcome' exige un canal síncrono`)));
});

test('onFailure.error debe declararlo alguna operación', () => {
  const layers = activationLayers();
  activation(layers).onFailure = { action: 'fail', error: 'MAILBOX_FULL' };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`onFailure.error: el código 'MAILBOX_FULL' no lo declara ninguna operación`)));
});

test('compensations.undoes hacia una activación inexistente es error', () => {
  const layers = activationLayers();
  layers.messaging = {
    subscriptions: {
      OrderPaymentFailed: {
        source: 'notifications',
        payload: { orderId: { type: 'uuid', required: true } },
        triggers: 'confirmOrder',
      },
    },
  };
  layers.dependencies.dependencies.notifications.compensations = [
    { onEvent: 'OrderPaymentFailed', undoes: 'sendOrderCancellation' },
  ];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`undoes: la activación 'sendOrderCancellation' no existe`)));
});

test('una suscripción request no le debe dependencia a quien la activa', () => {
  const layers = activationLayers();
  layers.messaging = {
    subscriptions: {
      DeliveryRequested: {
        source: 'storefront',
        nature: 'request',
        payload: { orderId: { type: 'uuid', required: true } },
        triggers: 'confirmOrder',
      },
    },
  };
  const asRequest = run(layers);
  assert.ok(!asRequest.warnings.some((w) => w.includes(`su source 'storefront' no está declarado`)), asRequest.warnings.join('\n'));

  // Como hecho al que reaccionamos por cuenta propia, sí es una dependencia.
  layers.messaging.subscriptions.DeliveryRequested.nature = 'fact';
  const asFact = run(layers);
  assert.ok(asFact.warnings.some((w) => w.includes(`su source 'storefront' no está declarado`)));
});

test('strategy on-demand no arrastra persistence ni messaging', () => {
  const layers = depsLayers();
  delete layers.messaging;
  delete layers.persistence;
  delete layers.domain.entities.ProductSnapshot;
  delete layers['use-cases'].operations.applyProductSnapshot;
  const spec = need(layers);
  spec.strategy = 'on-demand';
  delete spec.replica;
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// --- storage: lectura de una clave que ya no está en el bucket -----------------

const fileReadLayers = (errors = []) => ({
  domain: {
    entities: {
      Product: entity({ image: { type: 'file', bucket: 'images' } }),
    },
  },
  'use-cases': {
    operations: {
      getProductImage: {
        type: 'query',
        internal: true,
        output: { fields: { image: { type: 'file', bucket: 'images' } } },
        errors,
      },
    },
  },
  storage: { buckets: { images: { visibility: 'private', signedUrlTtlSeconds: 900, maxSizeMb: 10 } } },
});

test('operación que devuelve un archivo sin error de ausencia es warning', () => {
  const { errors, warnings } = run(fileReadLayers());
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some(
      (w) => w.includes('operations.getProductImage') && w.includes('clave inexistente')
    )
  );
});

test('un error con http 404 cubre la ausencia del archivo', () => {
  const { warnings } = run(fileReadLayers([{ code: 'IMAGE_GONE', when: 'el objeto no está', http: 404 }]));
  assert.deepEqual(warnings, []);
});

test('un code terminado en NOT_FOUND cubre la ausencia sin http explícito', () => {
  const { warnings } = run(fileReadLayers([{ code: 'FILE_NOT_FOUND', when: 'el objeto no está' }]));
  assert.deepEqual(warnings, []);
});

test('una operación que no devuelve archivos no dispara el warning', () => {
  const layers = fileReadLayers();
  layers['use-cases'].operations.getProductImage.output = { fields: { name: { type: 'string' } } };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('clave inexistente')));
});

// --- api: variables de ruta ↔ input, internal y coherencia method ↔ kind ---

const apiLayers = (endpoint, opOverrides = {}) => ({
  domain: {
    entities: {
      Product: entity(
        { sku: { type: 'string', unique: true } },
        { relations: { category: { entity: 'Category', cardinality: 'many-to-one' } } }
      ),
      Category: entity(),
    },
  },
  'use-cases': {
    operations: {
      getProduct: {
        kind: 'query',
        input: { fields: { sku: { type: 'string' } } },
        output: { entity: 'Product' },
        // Por si opOverrides lo convierte en command: un command expuesto sin ningún
        // error declarado emite su propio aviso, ajeno a lo que estos casos miden.
        errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe el producto.', http: 404 }],
        ...opOverrides,
      },
    },
  },
  api: { endpoints: { getProduct: endpoint } },
  security: { authentication: { protocol: 'oidc' }, access: { default: { level: 'public' } } },
});

test('variable de ruta que el input declara es válida', () => {
  const { errors, warnings } = run(apiLayers({ method: 'GET', path: '/products/{sku}' }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('variable de ruta ausente del input es error', () => {
  const { errors } = run(apiLayers({ method: 'GET', path: '/products/{id}' }));
  assert.ok(
    errors.some((e) =>
      e.includes(`api: endpoints.getProduct.path: la variable '{id}' no está en el input de la operación`)
    )
  );
});

test('varias variables de ruta se reportan por separado', () => {
  const { errors } = run(apiLayers({ method: 'GET', path: '/catalogs/{catalogId}/products/{id}' }));
  assert.equal(errors.filter((e) => e.includes('no está en el input de la operación')).length, 2);
});

test('input void con variables en la ruta es error', () => {
  const { errors } = run(apiLayers({ method: 'GET', path: '/products/{sku}' }, { input: 'void' }));
  assert.ok(errors.some((e) => e.includes(`la variable '{sku}' no está en el input de la operación`)));
});

test('ruta sin variables no exige nada del input', () => {
  const { errors, warnings } = run(apiLayers({ method: 'GET', path: '/products' }, { input: 'void' }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('con input { entity } la variable resuelve contra los campos de la entidad', () => {
  const { errors } = run(apiLayers({ method: 'GET', path: '/products/{sku}' }, { input: { entity: 'Product' } }));
  assert.deepEqual(errors, []);
});

test('con input { entity } una relación resuelve por su nombre o con sufijo Id', () => {
  const byName = run(apiLayers({ method: 'GET', path: '/products/{category}' }, { input: { entity: 'Product' } }));
  assert.deepEqual(byName.errors, []);
  const byId = run(apiLayers({ method: 'GET', path: '/products/{categoryId}' }, { input: { entity: 'Product' } }));
  assert.deepEqual(byId.errors, []);
});

test('un campo excluido del input no resuelve la variable de ruta', () => {
  const { errors } = run(
    apiLayers({ method: 'GET', path: '/products/{sku}' }, { input: { entity: 'Product', exclude: ['sku'] } })
  );
  assert.ok(errors.some((e) => e.includes(`la variable '{sku}' no está en el input de la operación`)));
});

test('exponer una operación internal: true es error', () => {
  const { errors } = run(apiLayers({ method: 'GET', path: '/products/{sku}' }, { internal: true }));
  assert.ok(errors.some((e) => e.includes('api: endpoints.getProduct: la operación está declarada internal: true')));
});

test('un endpoint cuya operación no existe no cascada más errores', () => {
  const layers = apiLayers({ method: 'GET', path: '/products/{sku}' });
  layers.api.endpoints.getOther = { method: 'GET', path: '/others/{id}' };
  const { errors } = run(layers);
  assert.deepEqual(errors, ['api: endpoints.getOther: la operación no existe en use-cases']);
});

test('query expuesta con un método distinto de GET es warning', () => {
  const { errors, warnings } = run(apiLayers({ method: 'POST', path: '/products/{sku}/search' }));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes('api: endpoints.getProduct.method: la operación es kind: query')));
});

test('command expuesto con GET es warning', () => {
  const layers = apiLayers({ method: 'GET', path: '/products/{sku}' }, { kind: 'command' });
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes('la operación es kind: command y se expone con GET')));
});

// --- api: successStatus ↔ output de la operación ---

const statusLayers = (endpointOverrides, opOverrides = {}) =>
  apiLayers(
    { method: 'DELETE', path: '/products/{sku}', ...endpointOverrides },
    { kind: 'command', ...opOverrides }
  );

test('204 con output entity es error', () => {
  const { errors } = run(statusLayers({ successStatus: 204 }));
  assert.ok(
    errors.some((e) =>
      e.includes('api: endpoints.getProduct.successStatus: 204 es un status sin cuerpo y la operación declara output')
    )
  );
});

test('204 con output void valida limpio', () => {
  const { errors, warnings } = run(statusLayers({ successStatus: 204 }, { output: 'void' }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('200 con output void es warning, no error', () => {
  const { errors, warnings } = run(statusLayers({ successStatus: 200 }, { output: 'void' }));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes('200 admite cuerpo y la operación declara output: "void"')));
});

test('200 con output entity no dice nada', () => {
  const { errors, warnings } = run(statusLayers({ successStatus: 200 }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('DELETE sin successStatus y con output es warning (el generador asume 204)', () => {
  const { errors, warnings } = run(statusLayers({}));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes('DELETE sin successStatus se genera como 204')));
});

test('DELETE sin successStatus con output void valida limpio', () => {
  const { errors, warnings } = run(statusLayers({}, { output: 'void' }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// --- use-cases: cache.keyFields ↔ input ---

const cacheLayers = (cache) => {
  const layers = apiLayers({ method: 'GET', path: '/products/{sku}' });
  layers['use-cases'].operations.getProduct.cache = cache;
  return layers;
};

test('keyFields que el input declara es válido', () => {
  const { errors, warnings } = run(cacheLayers({ ttlSeconds: 60, keyFields: ['sku'] }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('keyFields con un campo ajeno al input es error', () => {
  const { errors } = run(cacheLayers({ ttlSeconds: 60, keyFields: ['skuu'] }));
  assert.ok(
    errors.some((e) =>
      e.includes(`use-cases: getProduct.cache.keyFields: el campo 'skuu' no está en el input de la operación`)
    )
  );
});

test('keyFields sobre una operación con input void es error', () => {
  const layers = cacheLayers({ ttlSeconds: 60, keyFields: ['sku'] });
  layers['use-cases'].operations.getProduct.input = 'void';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`cache.keyFields: el campo 'sku' no está en el input`)));
});

// --- use-cases: paginated ↔ list y ↔ api.pagination ---

const paginatedLayers = (output, pagination = { style: 'offset', defaultSize: 20, maxSize: 100 }) => ({
  domain: { entities: { Product: entity() } },
  'use-cases': { operations: { listProducts: { kind: 'query', input: 'void', output } } },
  api: {
    endpoints: { listProducts: { method: 'GET', path: '/products' } },
    ...(pagination ? { pagination } : {}),
  },
  security: { authentication: { protocol: 'oidc' }, access: { default: { level: 'public' } } },
});

test('paginated con list y con api.pagination es válido', () => {
  const { errors, warnings } = run(paginatedLayers({ entity: 'Product', list: true, paginated: true }));
  assert.deepEqual(errors, []);
  assert.deepEqual(otherThanSortNotice(warnings), []);
});

test('paginated sin list es la forma canónica y no dispara nada', () => {
  // El sobre de paginación ya envuelve la colección: list sería redundante.
  const { errors, warnings } = run(paginatedLayers({ entity: 'Product', paginated: true }));
  assert.deepEqual(errors, []);
  assert.deepEqual(otherThanSortNotice(warnings), []);
});

test('paginated sin pagination en api es warning', () => {
  const { errors, warnings } = run(paginatedLayers({ entity: 'Product', list: true, paginated: true }, null));
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes('paginated: true pero api no declara pagination')));
});

test('un output sin paginated no dispara nada', () => {
  const { errors, warnings } = run(paginatedLayers({ entity: 'Product', list: true }, null));
  assert.deepEqual(errors, []);
  assert.deepEqual(otherThanSortNotice(warnings), []);
});

// --- messaging: eventos publicados que nadie emite ---

test('evento publicado que ninguna operación emite es warning', () => {
  const layers = {
    domain: { entities: { Product: entity() } },
    'use-cases': { operations: { retireProduct: { kind: 'command', input: 'void', output: 'void', errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe el producto.', http: 404 }] } } },
    messaging: { publishing: { events: { ProductRetired: { payload: {} } } } },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes('messaging: publishing.events.ProductRetired: evento declarado pero ninguna operación lo emite')
    )
  );
});

test('sin capa use-cases utilizable no se avisa de eventos sin emisor', () => {
  const layers = {
    domain: { entities: { Product: entity() } },
    'use-cases': {},
    messaging: { publishing: { events: { ProductRetired: { payload: {} } } } },
  };
  const { warnings } = run(layers, true);
  assert.ok(!warnings.some((w) => w.includes('ninguna operación lo emite')));
});

// --- security: authentication.protocol none ↔ reglas que exigen identidad ---

const noAuthLayers = (access) => ({
  domain: { entities: { Product: entity() } },
  'use-cases': { operations: { listProducts: { kind: 'query', input: 'void', output: { entity: 'Product' } } } },
  api: { endpoints: { listProducts: { method: 'GET', path: '/products' } } },
  security: { authentication: { protocol: 'none' }, access },
});

test('protocol none con todo público es válido', () => {
  const { errors, warnings } = run(noAuthLayers({ default: { level: 'public' } }));
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('protocol none con default que exige identidad es error', () => {
  const { errors } = run(noAuthLayers({ default: { level: 'required' } }));
  assert.ok(
    errors.some((e) => e.includes(`security: authentication.protocol: 'none' pero access.default exige identidad`))
  );
});

test('protocol none con una regla por operación que exige identidad es error', () => {
  const layers = noAuthLayers({ default: { level: 'public' }, rules: { listProducts: { level: 'admin' } } });
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('access.rules.listProducts exige identidad')));
});

test('protocol none con roles sobre un nivel public sigue siendo error', () => {
  const layers = noAuthLayers({ default: { level: 'public', roles: ['admin'] } });
  layers.security.roles = { admin: { description: 'Administra el catálogo' } };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`protocol: 'none' pero access.default exige identidad`)));
});

// --- domain: default de un campo enum ---

const enumLayers = (field, types = {}) => ({
  domain: { types, entities: { Product: entity({ status: field }) } },
  'use-cases': {},
});

test('default que es un valor del enum inline es válido', () => {
  const { errors } = run(enumLayers({ type: 'enum', values: ['DRAFT', 'ACTIVE'], default: 'DRAFT' }));
  assert.deepEqual(errors, []);
});

test('default ajeno al enum inline es error', () => {
  const { errors } = run(enumLayers({ type: 'enum', values: ['DRAFT', 'ACTIVE'], default: 'BORRADOR' }));
  assert.ok(
    errors.some((e) =>
      e.includes(`domain: Product.fields.status: default 'BORRADOR' no es un valor del enum (DRAFT, ACTIVE)`)
    )
  );
});

test('default ajeno a un enum nominal es error', () => {
  const { errors } = run(
    enumLayers({ type: 'ProductStatus', default: 'BORRADOR' }, { ProductStatus: { values: ['DRAFT', 'ACTIVE'] } })
  );
  assert.ok(errors.some((e) => e.includes(`default 'BORRADOR' no es un valor del enum (DRAFT, ACTIVE)`)));
});

test('default sobre un campo no enum no se comprueba', () => {
  const { errors } = run(enumLayers({ type: 'string', default: 'lo que sea' }));
  assert.deepEqual(errors, []);
});

test('default de un campo enum list comprueba cada valor', () => {
  const { errors } = run(enumLayers({ type: 'enum', values: ['A', 'B'], list: true, default: ['A', 'C'] }));
  assert.equal(errors.filter((e) => e.includes('no es un valor del enum')).length, 1);
  assert.ok(errors.some((e) => e.includes(`default 'C' no es un valor del enum`)));
});

// --- use-cases: consistencia de proyección (el hueco que solo aparecía generando) ---

// Dos operaciones que devuelven la misma entidad: una resuelve la referencia con
// embed y la otra la deja como id plano.
const projectionLayers = (listOutput) => ({
  domain: domainForEmbed(),
  'use-cases': {
    operations: {
      getOrder: {
        description: 'Recupera un pedido por su id.',
        kind: 'query',
        internal: true,
        input: { entity: 'Order' },
        output: { entity: 'Order', embed: ['customer'] },
      },
      listOrders: {
        description: 'Lista los pedidos.',
        kind: 'query',
        internal: true,
        output: listOutput,
      },
    },
  },
});

test('proyección asimétrica de una referencia embebida es aviso, no error', () => {
  const { errors, warnings } = run(projectionLayers({ entity: 'Order', list: true }));
  const projection = otherThanSortNotice(warnings);
  assert.deepEqual(errors, []);
  assert.equal(projection.length, 1, projection.join('\n'));
  assert.match(projection[0], /listOrders/);
  assert.match(projection[0], /'customerId' plano/);
  assert.match(projection[0], /getOrder/);
});

test('proyección coherente en todas las operaciones no avisa', () => {
  const { errors, warnings } = run(
    projectionLayers({ entity: 'Order', list: true, embed: ['customer'] })
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(otherThanSortNotice(warnings), []);
});

test('una referencia excluida del payload no cuenta como proyección asimétrica', () => {
  // Sin la relación no hay nada que embeber: dejarla fuera es una decisión
  // explícita del diseño, no un olvido.
  const { errors, warnings } = run(
    projectionLayers({ entity: 'Order', list: true, exclude: ['customer'] })
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(otherThanSortNotice(warnings), []);
});

// --- use-cases: caché con embed sin vía de invalidación ---

// getOrder cachea Order embebiendo customer. Los commands declaran qué eventos
// publica cada entidad: es de ahí de donde sale "qué muta lo cacheado".
const cacheEmbedLayers = ({
  invalidatedBy = ['OrderUpdated'],
  embed = ['customer'],
  customerEmits = ['CustomerUpdated'],
  events = ['OrderUpdated', 'CustomerUpdated'],
} = {}) => ({
  domain: domainForEmbed(),
  'use-cases': {
    operations: {
      getOrder: {
        description: 'Recupera un pedido por su id.',
        kind: 'query',
        internal: true,
        input: { entity: 'Order' },
        output: { entity: 'Order', embed },
        cache: { ttlSeconds: 300, keyFields: ['id'], invalidatedBy },
      },
      updateOrder: {
        description: 'Cambia un pedido.',
        kind: 'command',
        internal: true,
        // `exclude` de la colección de hijas: esta operación no las recibe anidadas, y
        // desde que existe el aviso hay que decirlo en vez de dejarlo implícito.
        input: { entity: 'Order', exclude: ['lines'] },
        // Misma proyección que getOrder: si no, salta el aviso de asimetría, que
        // es de otra regla y ensucia las aserciones de esta.
        output: { entity: 'Order', embed },
        emits: ['OrderUpdated'],
      },
      ...(customerEmits.length > 0
        ? {
            updateCustomer: {
              description: 'Cambia un cliente.',
              kind: 'command',
              internal: true,
              input: { entity: 'Customer' },
              output: { entity: 'Customer' },
              emits: customerEmits,
            },
          }
        : {}),
    },
  },
  messaging: {
    channels: { main: {} },
    publishing: {
      reliability: 'best-effort',
      events: Object.fromEntries(events.map((name) => [name, { channel: 'main', payload: {} }])),
    },
  },
});

test('caché que embebe una entidad sin ningún evento propio es error', () => {
  // El caso de catalog: la ficha embebe brand/category y messaging no declara
  // ningún evento suyo. No es un olvido de invalidatedBy: es imposible invalidar.
  const { errors } = run(
    cacheEmbedLayers({ customerEmits: [], events: ['OrderUpdated'] })
  );
  assert.ok(
    errors.some((e) =>
      e.includes(
        `use-cases: getOrder.cache: la caché proyecta 'Customer' anidado (embed: [customer]) y ninguna operación publica eventos de 'Customer'`
      )
    ),
    errors.join('\n')
  );
});

test('caché que embebe una entidad con eventos que invalidatedBy no lista es error', () => {
  const { errors } = run(cacheEmbedLayers());
  assert.ok(
    errors.some((e) =>
      e.includes(
        `use-cases: getOrder.cache: la caché proyecta 'Customer' anidado (embed: [customer]) y invalidatedBy no incluye ninguno de los eventos que lo mutan [CustomerUpdated]`
      )
    ),
    errors.join('\n')
  );
});

test('caché que lista el evento de la entidad embebida es válida', () => {
  const { errors, warnings } = run(
    cacheEmbedLayers({ invalidatedBy: ['OrderUpdated', 'CustomerUpdated'] })
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('caché sin embed no exige eventos de las entidades referenciadas', () => {
  // Sin embed la referencia viaja como customerId: el objeto no se proyecta y no
  // hay nada que pueda quedar rancio.
  const { errors } = run(cacheEmbedLayers({ embed: [] }));
  assert.deepEqual(errors, []);
});

test('evento de la entidad cacheada ausente de invalidatedBy es aviso, no error', () => {
  const { errors, warnings } = run(
    cacheEmbedLayers({ invalidatedBy: ['CustomerUpdated'], embed: [] })
  );
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) =>
      w.includes(`use-cases: getOrder.cache: 'Order' cambia con [OrderUpdated], que invalidatedBy no lista`)
    ),
    warnings.join('\n')
  );
});

test('con --wip y sin capa messaging la caché no se contrasta todavía', () => {
  const layers = cacheEmbedLayers({ customerEmits: [], events: [] });
  delete layers.messaging;
  const { errors } = run(layers, true);
  assert.ok(
    !errors.some((e) => e.includes('la caché proyecta')),
    errors.join('\n')
  );
});

test('una sola operación por entidad no puede ser asimétrica consigo misma', () => {
  const layers = projectionLayers({ entity: 'Order' });
  delete layers['use-cases'].operations.listOrders;
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// --- use-cases: sort (orden por defecto de una salida de varios elementos) ---

// Order tiene un campo escalar (placedAt), una colección (tags), un value object
// compuesto (total) y dos relaciones: lines (hija) y customer (otra raíz).
const domainForSort = () => ({
  types: { Money: { fields: { amount: { type: 'decimal' }, currency: { type: 'string' } } } },
  entities: {
    Order: entity(
      {
        placedAt: { type: 'datetime' },
        tags: { type: 'string', list: true },
        total: { type: 'Money' },
      },
      {
        relations: {
          lines: { entity: 'OrderLine', cardinality: 'one-to-many' },
          customer: { entity: 'Customer', cardinality: 'many-to-one' },
        },
      }
    ),
    OrderLine: entity(),
    Customer: entity({ name: { type: 'string' } }),
  },
  aggregates: {
    Order: { root: 'Order', entities: ['OrderLine'] },
    Customer: { root: 'Customer' },
  },
});

const sortLayers = (output) => ({
  domain: domainForSort(),
  'use-cases': {
    operations: {
      listOrders: {
        description: 'Lista los pedidos.',
        kind: 'query',
        internal: true,
        input: 'void',
        output,
      },
    },
  },
});

test('sort por un campo escalar propio es válido, con y sin dirección', () => {
  const { errors } = run(sortLayers({ entity: 'Order', list: true, sort: ['placedAt:desc', 'id'] }));
  assert.deepEqual(errors, []);
});

test('sort por un campo de un agregado embebido es válido si está en embed', () => {
  const { errors } = run(
    sortLayers({ entity: 'Order', paginated: true, embed: ['customer'], sort: ['customer.name:asc'] })
  );
  assert.deepEqual(errors, []);
});

test('sort por un agregado NO embebido es error: ordena por algo que no devuelve', () => {
  const { errors } = run(sortLayers({ entity: 'Order', paginated: true, sort: ['customer.name:asc'] }));
  assert.ok(
    errors.some((e) =>
      e.includes(`listOrders.output.sort 'customer.name:asc': ordena por un campo de 'Customer', que este payload no proyecta`)
    )
  );
});

test('sort sin list ni paginated es error: un objeto único no se ordena', () => {
  const { errors } = run(sortLayers({ entity: 'Order', sort: ['placedAt:asc'] }));
  assert.ok(errors.some((e) => e.includes('listOrders.output.sort: solo tiene sentido en una salida de varios elementos')));
});

test('sort en el input es error: el orden es una decisión de la salida', () => {
  const layers = sortLayers({ entity: 'Order', list: true });
  layers['use-cases'].operations.listOrders.input = { entity: 'Order', sort: ['placedAt:asc'] };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('listOrders.input.sort: el orden es una decisión de la salida')));
});

test('sort por un campo inexistente es error', () => {
  const { errors } = run(sortLayers({ entity: 'Order', list: true, sort: ['nope:asc'] }));
  assert.ok(errors.some((e) => e.includes(`listOrders.output.sort 'nope:asc': el campo 'nope' no existe en la entidad 'Order'`)));
});

test('sort por una colección es error: no define un orden', () => {
  const { errors } = run(sortLayers({ entity: 'Order', list: true, sort: ['tags:asc'] }));
  assert.ok(errors.some((e) => e.includes(`'tags' es una colección y no define un orden`)));
});

test('sort por un value object compuesto es error: hay que bajar a un subcampo', () => {
  const { errors } = run(sortLayers({ entity: 'Order', list: true, sort: ['total:asc'] }));
  assert.ok(errors.some((e) => e.includes(`'total' es un value object compuesto`)));
  // Y el subcampo sí vale.
  assert.deepEqual(run(sortLayers({ entity: 'Order', list: true, sort: ['total.amount:desc'] })).errors, []);
});

test('sort por una relación sin bajar a un campo es error', () => {
  const { errors } = run(sortLayers({ entity: 'Order', list: true, sort: ['customer:asc'] }));
  assert.ok(errors.some((e) => e.includes(`'customer' es una relación, no un campo`)));
});

test('sort con el mismo campo repetido es error', () => {
  const { errors } = run(sortLayers({ entity: 'Order', list: true, sort: ['placedAt:asc', 'placedAt:desc'] }));
  assert.ok(errors.some((e) => e.includes(`ya está declarado; un criterio de orden no se repite`)));
});

// La ausencia de sort, que es el caso que esconde una DECISIÓN en vez de una errata:
// hay un default correcto (orden por id), así que nada se rompe y nada avisaba. El
// orden es contrato, y cuando el diseño calla la decisión se toma fuera de él — en la
// prosa de validation-scenarios.md o en el adaptador que el agente improvisa.
test('una salida paginada sin sort avisa: el orden es contrato y aquí no se declara', () => {
  const { errors, warnings } = run(sortLayers({ entity: 'Order', paginated: true }));
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some(
      (w) =>
        w.includes('listOrders.output: devuelve varios elementos y no declara') &&
        w.includes('el orden será por id del agregado') &&
        w.includes("quien no pide un '?sort='")
    ),
    warnings.join('\n')
  );
});

test('una salida list sin sort avisa, con la consecuencia de una colección y no de una página', () => {
  const { warnings } = run(sortLayers({ entity: 'Order', list: true }));
  const warning = warnings.find((w) => w.includes('listOrders.output: devuelve varios elementos'));
  assert.ok(warning, warnings.join('\n'));
  assert.ok(warning.includes('el orden en el que el consumidor recibe la colección'), warning);
});

test('declarar sort apaga el aviso: es una decisión tomada, no un hueco', () => {
  const { warnings } = run(sortLayers({ entity: 'Order', list: true, sort: ['placedAt:desc'] }));
  assert.ok(!warnings.some((w) => w.includes('no declara')), warnings.join('\n'));
});

// El aviso es de una salida de VARIOS elementos: sobre un objeto único no hay orden que
// declarar, y emitirlo ahí lo convertiría en ruido que se aprende a ignorar.
test('una salida de un solo objeto no avisa por no declarar sort', () => {
  const { warnings } = run(sortLayers({ entity: 'Order' }));
  assert.ok(!warnings.some((w) => w.includes('devuelve varios elementos')), warnings.join('\n'));
});

// --- use-cases: transiciones de lifecycle y compensaciones verificables --------
// El enlace operación ↔ máquina de estados, y las dos propiedades que hacen que una
// compensación funcione: que no se aplique dos veces y que devuelva el estado propio a
// donde estaba. Sin ellas una compensación valida en verde y falla en cada ejecución
// (el guard del generador rechaza la transición no declarada) o deshace dos veces el
// mismo trabajo.

const compLayers = () => ({
  domain: {
    entities: {
      Product: entity(
        {
          status: { type: 'enum', values: ['draft', 'active', 'retired'], default: 'draft' },
          // La marca de la espera: desde cuándo se cuenta el silencio del registro. La
          // declara la activación en `awaitingSince`, obligatoria con `reconciledBy`.
          recordWithdrawalAwaitingSince: { type: 'timestamp' },
        },
        {
          lifecycle: {
            field: 'status',
            transitions: { draft: ['active'], active: ['retired'], retired: ['active'] },
          },
        }
      ),
    },
  },
  'use-cases': {
    operations: {
      publishProduct: {
        description: 'Publica un producto en borrador.',
        kind: 'command',
        input: { fields: { productId: { type: 'uuid', required: true } } },
        output: 'void',
        transitions: [{ entity: 'Product', from: ['draft'], to: 'active' }],
        errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe el producto.', http: 404 }],
      },
      retireProduct: {
        description: 'Retira un producto del catálogo.',
        kind: 'command',
        input: { fields: { productId: { type: 'uuid', required: true } } },
        output: 'void',
        transitions: [{ entity: 'Product', from: ['active'], to: 'retired' }],
        errors: [{ code: 'PRODUCT_NOT_FOUND', when: 'No existe el producto.', http: 404 }],
      },
      // Expone la marca de la espera: sin una salida que la proyecte, ningún escenario de
      // caja negra puede afirmar que se estampó, y el aviso correspondiente ensuciaría las
      // aserciones de esta fixture, que mide la compensación.
      getProduct: {
        description: 'Consulta un producto.',
        kind: 'query',
        internal: true,
        input: { fields: { productId: { type: 'uuid', required: true } } },
        output: { entity: 'Product' },
      },
      reactivateProduct: {
        description: 'Devuelve a activo un producto cuya retirada rechazó el registro.',
        kind: 'command',
        internal: true,
        input: { fields: { productId: { type: 'uuid', required: true } } },
        output: 'void',
        transitions: [{ entity: 'Product', from: ['retired'], to: 'active' }],
      },
      // La pata del silencio: si el registro nunca contesta, ningún evento llega y
      // la compensación no se dispara. Lo que no pasa solo lo detecta un barrido.
      reconcileWithdrawals: {
        description: 'Revisa las retiradas inscritas que siguen sin desenlace del registro.',
        kind: 'command',
        internal: true,
        input: 'void',
        output: 'void',
        schedule: { cron: '0 0 * * * *' },
      },
    },
  },
  api: {
    endpoints: {
      publishProduct: { method: 'POST', path: '/products/{productId}/publish', successStatus: 204 },
      retireProduct: { method: 'POST', path: '/products/{productId}/retire', successStatus: 204 },
    },
  },
  security: { authentication: { protocol: 'oidc' }, access: { default: { level: 'required' } } },
  messaging: {
    subscriptions: {
      WithdrawalRejected: {
        source: 'compliance',
        payload: { productId: { type: 'uuid', required: true } },
        triggers: 'reactivateProduct',
        // Una compensación puede llegar antes del hecho que compensa: los reintentos
        // absorben esa carrera y la DLQ es la red. Sin nada, el mensaje se pierde.
        onFailure: { retry: { maxAttempts: 5, backoff: 'exponential' }, deadLetter: true },
      },
    },
  },
  'http-clients': {
    clients: {
      compliance: {
        purpose: 'Inscribir las retiradas en el registro regulatorio.',
        calls: { recordWithdrawal: { timeoutMs: 2000, contract: 'POST /withdrawals -> inscripción de la retirada.' } },
      },
    },
  },
  dependencies: {
    dependencies: {
      compliance: {
        description: 'Registro regulatorio de retiradas.',
        contract: { version: '1.0.0' },
        activations: {
          recordWithdrawal: {
            // El barrido aparece aquí porque su desenlace es volver a encargar la
            // inscripción: sin ese enlace (o sin una transición de salida) sería un
            // `schedule` que no toca nada de lo que dice reconciliar.
            triggeredBy: ['retireProduct', 'reconcileWithdrawals'],
            via: { client: 'compliance', call: 'recordWithdrawal' },
            effect: 'La retirada queda inscrita en el registro regulatorio.',
            awaits: 'outcome',
            reconciledBy: 'reconcileWithdrawals',
            // Cuánto silencio del registro se tolera antes de volver a insistir: el barrido
            // no se puede escribir sin este número, así que no declararlo solo se lo pasa a
            // quien construya.
            unansweredAfterSeconds: 3600,
            awaitingSince: 'recordWithdrawalAwaitingSince',
            onFailure: { action: 'ignore' },
          },
        },
        compensations: [
          {
            onEvent: 'WithdrawalRejected',
            undoes: 'recordWithdrawal',
            description: 'El registro rechazó la retirada; el producto vuelve a activo.',
          },
        ],
      },
    },
  },
});

const transitionOf = (layers, op = 'reactivateProduct') => layers['use-cases'].operations[op].transitions[0];

// Sin envoltura Keel no hay `metadata.eventId` del que deduplicar, y esa es la única
// forma de dejar la suscripción sin clave de listener: con el default (`keel`) el
// consumidor siempre tiene una, así que las guardas del dominio no se pueden probar
// aisladas sobre el fixture base.
const withoutKeelEnvelope = (layers) => {
  layers.messaging.subscriptions.WithdrawalRejected.contract = { envelope: 'none' };
  return layers;
};

test('reconciledBy sin umbral de espera es aviso', () => {
  // El barrido elige candidatos por «lleva demasiado sin desenlace», así que el número
  // hace falta sí o sí: no declararlo no lo elimina, lo traslada a quien construya. Y
  // cuál es el correcto depende del proveedor —cuánto tarda razonablemente en
  // contestar—, que es justo lo que el diseñador sabe.
  const layers = compLayers();
  delete layers.dependencies.dependencies.compliance.activations.recordWithdrawal.unansweredAfterSeconds;
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((w) => w.includes("reconciledBy: no declara 'unansweredAfterSeconds'")), warnings.join(' | '));
});

// La marca de la espera (`awaitingSince`, DSL 2.10). El estado dice QUE espera; el barrido
// necesita saber DESDE CUÁNDO, y hasta la 2.10 el nombre del campo era una convención que
// nadie comprobaba: un diseño sin marca validaba en verde y otro que la nombraba por lo que
// significa recibía un hueco falso del generador. Lo que se puede comprobar mecánicamente
// —que exista, que sea tiempo y que no la reescriba la auditoría— se comprueba aquí.

test('awaitingSince hacia un campo que no existe es error', () => {
  const layers = compLayers();
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.awaitingSince = 'noExiste';
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes("awaitingSince: 'noExiste' no es un campo de Product")),
    errors.join(' | ')
  );
});

test('awaitingSince sobre un campo que no es timestamp es error', () => {
  const layers = compLayers();
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.awaitingSince = 'status';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes("'status' es enum")), errors.join(' | '));
});

test('una marca que gestiona la auditoría es error: rejuvenece y el barrido no la alcanza nunca', () => {
  // El fallo que pasa todas las pruebas —donde nada más toca la entidad— y en producción
  // no se acaba nunca: cada escritura devuelve la marca a cero y la entidad no vuelve a ser
  // candidata jamás. Nada lo delata, así que error y no aviso.
  const layers = compLayers();
  layers.domain.entities.Product.fields.updatedAt = { type: 'timestamp' };
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.awaitingSince = 'updatedAt';
  layers.persistence = { ...(layers.persistence ?? {}), audit: { timestamps: 'declared' } };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes("'updatedAt' lo gestiona la auditoría")), errors.join(' | '));

  // Sin auditoría de timestamps, el campo es del diseño y nadie lo reescribe: deja de serlo.
  layers.persistence.audit.timestamps = 'none';
  assert.deepEqual(
    run(layers).errors.filter((e) => e.includes('awaitingSince')),
    []
  );
});

test('createdAt como marca es aviso, no error: solo vale si la espera empieza al crearse', () => {
  const layers = compLayers();
  layers.domain.entities.Product.fields.createdAt = { type: 'timestamp' };
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.awaitingSince = 'createdAt';
  layers.persistence = { ...(layers.persistence ?? {}), audit: { timestamps: 'none' } };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors.filter((e) => e.includes('awaitingSince')), []);
  assert.ok(
    warnings.some((w) => w.includes("'createdAt' es cuándo nació Product")),
    warnings.join(' | ')
  );
});

test('compensación con transición de vuelta declarada no produce errores ni warnings', () => {
  const { errors, warnings } = run(compLayers());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

// ─── La saga incompleta ──────────────────────────────────────────────────────

const dosProveedores = () => {
  const layers = compLayers();
  layers['http-clients'].clients.warehouse = {
    purpose: 'Reservar el hueco de almacén de la retirada.',
    calls: { bookSlot: { timeoutMs: 2000, contract: 'POST /slots reserva el hueco de retirada.' } },
  };
  layers.dependencies.dependencies.warehouse = {
    description: 'Almacén, que reserva el hueco físico de la retirada.',
    activations: {
      bookSlot: {
        triggeredBy: ['retireProduct'],
        via: { client: 'warehouse', call: 'bookSlot' },
        effect: 'El hueco de almacén queda reservado para la retirada.',
        onFailure: { action: 'ignore' },
      },
    },
  };
  return layers;
};

test('encargar a dos proveedores compensando solo uno avisa', () => {
  const { warnings } = run(dosProveedores());
  assert.ok(
    warnings.some((w) => w.includes(`'retireProduct' encarga trabajo a varios proveedores`)),
    warnings.join('\n')
  );
  assert.ok(warnings.some((w) => w.includes('warehouse.bookSlot queda hecho')));
});

test('sin ninguna compensación declarada no hay contradicción que señalar', () => {
  const layers = dosProveedores();
  delete layers.dependencies.dependencies.compliance.compensations;
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('encarga trabajo a varios proveedores')), warnings.join('\n'));
});

// ─── El silencio: el desenlace en el que no llega ningún evento ──────────────

test('compensación sin reconciliación avisa: si el evento no llega, nadie deshace nada', () => {
  const layers = compLayers();
  delete layers.dependencies.dependencies.compliance.activations.recordWithdrawal.reconciledBy;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes(`la compensación solo se dispara si llega 'WithdrawalRejected'`)),
    warnings.join('\n')
  );
});

test('la reconciliación tiene que correr sola: sin schedule es error', () => {
  const layers = compLayers();
  delete layers['use-cases'].operations.reconcileWithdrawals.schedule;
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`'reconcileWithdrawals' no declara 'schedule'`)),
    errors.join('\n')
  );
});

test('reconciledBy hacia una operación inexistente es error', () => {
  const layers = compLayers();
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.reconciledBy = 'noExiste';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`la operación 'noExiste' no existe en use-cases`)));
});

// Lo que cuesta barrer. La consulta del barrido filtra por el estado de espera y corre
// cada N minutos EN CADA RÉPLICA: sin un índice que empiece por ese campo recorre la
// tabla entera, para siempre y sin que nada lo señale — el diseño sigue siendo correcto,
// solo caro, así que no hay error que lo delate ni escenario que lo ejercite.
const withPersistedProduct = (indexes) => {
  const layers = compLayers();
  layers.domain.entities.Product.fields.recordWithdrawalAwaitingSince = { type: 'timestamp' };
  layers.persistence = {
    default: { model: 'relational' },
    entities: { Product: indexes ? { indexes } : {} },
  };
  return layers;
};

test('reconciliación sobre una entidad sin índice por el estado de espera avisa', () => {
  const { errors, warnings } = run(withPersistedProduct(null));
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) => w.includes(`ningún índice de persistence.entities.Product empieza por 'status'`)),
    warnings.join('\n')
  );
});

test('el aviso del índice del barrido mira la CABECERA del índice, no que el campo aparezca', () => {
  // Con el índice que sirve, nada que decir.
  const bien = run(withPersistedProduct([['status', 'recordWithdrawalAwaitingSince']]));
  assert.deepEqual(bien.errors, []);
  assert.ok(!bien.warnings.some((w) => w.includes('empieza por')), bien.warnings.join('\n'));

  // Y un índice que solo CONTIENE el estado no sirve para filtrar por él: sigue el aviso.
  const mal = run(withPersistedProduct([['recordWithdrawalAwaitingSince', 'status']]));
  assert.ok(
    mal.warnings.some((w) => w.includes(`empieza por 'status'`)),
    mal.warnings.join('\n')
  );
});

// Sin capa persistence no hay tabla de la que hablar: el aviso no aplica y no se inventa.
test('sin capa persistence el aviso del índice del barrido no se emite', () => {
  const { warnings } = run(compLayers());
  assert.ok(!warnings.some((w) => w.includes('empieza por')), warnings.join('\n'));
});

test('DLQ sin forma declarada de reejecución avisa', () => {
  const layers = compLayers();
  // Con reconciliación no hay aviso: el barrido es la vía de reejecución.
  assert.ok(!run(layers).warnings.some((w) => w.includes('DLQ es trabajo sin deshacer')));

  delete layers.dependencies.dependencies.compliance.activations.recordWithdrawal.reconciledBy;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes('no tiene forma declarada de reejecutarse')),
    warnings.join('\n')
  );
});

// Cuando el evento lo publica el propio proveedor, avisarnos y rechazar el trabajo son la
// misma acción: ya lo sabe. La deuda aparece cuando el disparo viene de otro sitio y él
// sigue creyendo que su encargo está en pie.
const thirdPartyTrigger = () => {
  const layers = compLayers();
  layers.messaging.subscriptions.WithdrawalRejected.source = 'orders';
  layers.dependencies.dependencies.orders = {
    description: 'Servicio de pedidos.',
    contract: { version: '1.0.0' },
  };
  return layers;
};

const localWarnings = (layers) =>
  run(layers).warnings.filter((w) => w.includes('sigue en pie'));

test('compensación disparada por un tercero sin vuelta al proveedor avisa', () => {
  const warnings = localWarnings(thirdPartyTrigger());
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.ok(warnings[0].includes("'reactivateProduct'") && warnings[0].includes("'compliance'"));
});

test('declarar la activación de vuelta silencia el aviso de compensación sin alcance', () => {
  const layers = thirdPartyTrigger();
  layers['http-clients'].clients.compliance.calls.cancelWithdrawal = {
    contract: 'DELETE /withdrawals/{id} -> baja de la inscripción.',
  };
  layers.dependencies.dependencies.compliance.activations.cancelWithdrawal = {
    triggeredBy: ['reactivateProduct'],
    via: { client: 'compliance', call: 'cancelWithdrawal' },
    effect: 'La inscripción de la retirada queda anulada.',
    onFailure: { action: 'ignore' },
  };
  assert.deepEqual(localWarnings(layers), []);
});

test('spec sin transitions no falla por la ausencia del campo (retrocompatibilidad)', () => {
  const layers = compLayers();
  for (const op of Object.values(layers['use-cases'].operations)) delete op.transitions;
  // La compensación se queda sin su guard, así que el error de idempotencia sí aparece;
  // lo que no puede aparecer es un fallo por la ausencia del campo en sí.
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('.transitions[')), errors.join('\n'));
});

// A1-A5: la transición que una operación declara existe de verdad en el lifecycle.

test('transitions hacia una entidad inexistente es error', () => {
  const layers = compLayers();
  transitionOf(layers).entity = 'Producto';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`transitions[0].entity: la entidad 'Producto' no existe en domain: entities`)));
});

test('transitions sobre una entidad sin lifecycle es error', () => {
  const layers = compLayers();
  delete layers.domain.entities.Product.lifecycle;
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`la entidad 'Product' no declara lifecycle`)));
});

test('transitions con un estado destino fuera del enum es error', () => {
  const layers = compLayers();
  transitionOf(layers).to = 'revived';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`transitions[0].to: el estado 'revived' no es un valor del enum 'status'`)));
});

test('transitions con un estado origen fuera del enum es error', () => {
  const layers = compLayers();
  transitionOf(layers).from = ['withdrawn'];
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`transitions[0].from: el estado 'withdrawn' no es un valor del enum 'status'`)));
});

test('transición que el lifecycle no declara es error, aunque ambos estados existan', () => {
  // El caso real: el diseño declara `retired` terminal y una compensación necesita
  // volver a `active`. Antes validaba en verde y el guard del generador la rechazaba
  // en cada ejecución.
  const layers = compLayers();
  layers.domain.entities.Product.lifecycle.transitions.retired = [];
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(
        `transitions[0]: la transición 'retired' → 'active' no está declarada en domain: Product.lifecycle.transitions.retired`
      )
    ),
    errors.join('\n')
  );
});

test('una query que declara transitions es error', () => {
  const layers = compLayers();
  layers['use-cases'].operations.reactivateProduct.kind = 'query';
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`reactivateProduct.transitions: una operación kind: query no cambia de estado`)));
});

// A6: la inversa — una transición que nadie ejecuta no es contrato, es intención.

test('transición del lifecycle que ninguna operación ejecuta es warning', () => {
  const layers = compLayers();
  layers.domain.entities.Product.lifecycle.transitions.draft = ['active', 'retired'];
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes(`transitions.draft: ninguna operación de use-cases declara ejecutar 'draft' → 'retired'`)),
    warnings.join('\n')
  );
});

// B1-B4: las propiedades de una compensación.

test('compensación disparada por una query es error', () => {
  const layers = compLayers();
  const op = layers['use-cases'].operations.reactivateProduct;
  op.kind = 'query';
  delete op.transitions;
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes(`la operación 'reactivateProduct' que dispara la compensación es kind: query`)));
});

test('compensación sin ningún mecanismo que impida aplicarla dos veces es error', () => {
  const layers = withoutKeelEnvelope(compLayers());
  delete layers['use-cases'].operations.reactivateProduct.transitions;
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`nada impide que 'reactivateProduct' se aplique dos veces`)),
    errors.join('\n')
  );
});

test('los dos mecanismos de idempotencia de evento valen por separado', () => {
  const withMessageId = compLayers();
  delete withMessageId['use-cases'].operations.reactivateProduct.transitions;
  withMessageId.messaging.subscriptions.WithdrawalRejected.payload.eventId = { type: 'uuid', required: true };
  withMessageId.messaging.subscriptions.WithdrawalRejected.contract = {
    messageId: { location: 'field', name: 'eventId' },
  };
  const messageIdRun = run(withMessageId);
  assert.ok(!messageIdRun.errors.some((e) => e.includes('se aplique dos veces')), messageIdRun.errors.join('\n'));

  // El segundo es el fixture base: la transición retired → active no se puede repetir
  // porque 'active' no está entre sus propios orígenes.
  assert.ok(!run(compLayers()).errors.some((e) => e.includes('se aplique dos veces')));
});

test('la envoltura Keel es por sí sola la clave de deduplicación del listener', () => {
  // `metadata.eventId` existe sin declarar nada y alimenta el mismo `processed_event` que
  // un messageId declarado, así que vale igual como guarda. Exigir el messageId aquí sería
  // pedir un dato que ningún emisor Keel escribe: la envoltura viaja en el cuerpo.
  const layers = compLayers();
  delete layers['use-cases'].operations.reactivateProduct.transitions;
  layers.messaging.subscriptions.WithdrawalRejected.onFailure = { retry: { maxAttempts: 3 } };
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('se aplique dos veces')), errors.join('\n'));
});

test('idempotency NO protege la reentrega de un evento: es el otro eje de repetición', () => {
  // La clave de `idempotency` llega por la cabecera Idempotency-Key, que el broker no
  // manda: declararla no impide que la compensación se aplique dos veces. Darla por
  // buena sería peor que no tener la regla — protegería en el papel y no en el código.
  const layers = withoutKeelEnvelope(compLayers());
  const op = layers['use-cases'].operations.reactivateProduct;
  delete op.transitions;
  op.idempotency = { keySource: 'payload-hash' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`nada impide que 'reactivateProduct' se aplique dos veces`)),
    errors.join('\n')
  );
});

// La otra mitad: un bloque `idempotency` cuya clave no tiene por dónde entrar.

test('idempotency en una operación sin endpoint HTTP es error', () => {
  const layers = compLayers();
  // reactivateProduct es internal y solo la dispara la suscripción.
  layers['use-cases'].operations.reactivateProduct.idempotency = { keySource: 'client-key' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) =>
      e.includes(`reactivateProduct.idempotency: la clave llega por la cabecera Idempotency-Key y esta operación no tiene endpoint HTTP`)
    ),
    errors.join('\n')
  );
  // Y el mensaje apunta al mecanismo correcto para su disparador.
  assert.ok(errors.some((e) => e.includes('la reentrega se ataja con contract.messageId')));
});

// `payload-field` (DSL 2.12): la clave ES un campo del contrato, así que no depende del transporte.
// Es el hueco que cerró — un diseño real tenía una operación con dos puertas cuya clave viajaba en
// el cuerpo, y lo único que el DSL sabía decir describía una cabecera que la mitad de las entradas
// no lleva.

test('con payload-field una operación sin endpoint SÍ puede declarar idempotencia', () => {
  // Antes era error para cualquier keySource. Con la clave en el cuerpo no hay cabecera que echar
  // de menos: una operación disparada solo por una suscripción la recibe igual.
  const layers = compLayers();
  const op = layers['use-cases'].operations.reactivateProduct;
  op.input = { fields: { requestKey: { type: 'string', required: true } } };
  op.idempotency = { keySource: 'payload-field', keyField: 'requestKey' };
  const { errors } = run(layers);
  assert.ok(
    !errors.some((e) => e.includes('no tiene endpoint HTTP que la reciba')),
    errors.join('\n')
  );
});

/** El barrido con las DOS puertas: endpoint HTTP y suscripción disparándolo. */
function twoDoorLayers() {
  const layers = compLayers();
  const op = layers['use-cases'].operations.reactivateProduct;
  delete op.internal;
  delete op.transitions;
  layers.api = layers.api ?? { endpoints: {} };
  layers.api.endpoints = layers.api.endpoints ?? {};
  layers.api.endpoints.reactivateProduct = { method: 'POST', path: '/products/{id}/reactivate', successStatus: 200 };
  return layers;
}

test('client-key con dos puertas es error: el broker no manda la cabecera', () => {
  // La doctrina ya estaba escrita para compensaciones; esta es su forma general. La cabecera cierra
  // la puerta HTTP y no existe en la del broker, así que la mitad de las entradas no deduplica.
  const layers = twoDoorLayers();
  layers['use-cases'].operations.reactivateProduct.idempotency = { keySource: 'client-key' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes('entra por DOS puertas') && e.includes('reactivateProduct')),
    errors.join('\n')
  );
});

test('con payload-field las dos puertas quedan cubiertas', () => {
  // La salida que el error propone tiene que funcionar de verdad: si señalara un camino cerrado,
  // el mensaje mandaría a dar vueltas.
  const layers = twoDoorLayers();
  const op = layers['use-cases'].operations.reactivateProduct;
  op.input = { fields: { requestKey: { type: 'string', required: true } } };
  op.idempotency = { keySource: 'payload-field', keyField: 'requestKey' };
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('entra por DOS puertas')), errors.join('\n'));
});

test('con la puerta del broker ya cerrada, client-key y dos puertas no es error', () => {
  // `contract.messageId` deduplica el mensaje en el listener: cada puerta tiene la suya y no falta
  // ninguna. Marcarlo como error aquí exigiría un cambio que no arregla nada.
  const layers = twoDoorLayers();
  layers['use-cases'].operations.reactivateProduct.idempotency = { keySource: 'client-key' };
  for (const sub of Object.values(layers.messaging.subscriptions)) {
    if (sub.triggers === 'reactivateProduct') {
      sub.contract = { ...(sub.contract ?? {}), messageId: { name: 'eventId' } };
    }
  }
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('entra por DOS puertas')), errors.join('\n'));
});

test('el keyField tiene que ser un campo del input', () => {
  // Nombrar un campo que no está deja el mecanismo apuntando a la nada, y nada lo diría después.
  const layers = compLayers();
  const op = layers['use-cases'].operations.reactivateProduct;
  op.input = { fields: { requestKey: { type: 'string', required: true } } };
  op.idempotency = { keySource: 'payload-field', keyField: 'noExiste' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`keyField: 'noExiste' no es un campo del input`)),
    errors.join('\n')
  );
});

// Lo que se guarda de la primera ejecución es un id: con eso se reconstruye una
// ficha, no una lista — que depende del estado del resto del sistema al responder.
test('idempotency sobre una respuesta que no se reconstruye desde un id avisa', () => {
  const layers = compLayers();
  const op = layers['use-cases'].operations.retireProduct;
  op.idempotency = { keySource: 'client-key', ttlSeconds: 3600 };
  op.output = { entity: 'Product', list: true };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes('la respuesta es una lista y de la primera')),
    warnings.join('\n')
  );

  op.output = { entity: 'Product' };
  assert.ok(!run(layers).warnings.some((w) => w.includes('de la primera ejecución solo se guarda')));
});

test('idempotency en una operación expuesta por HTTP es su sitio y no produce error', () => {
  const layers = compLayers();
  layers['use-cases'].operations.retireProduct.idempotency = { keySource: 'client-key', ttlSeconds: 3600 };
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('.idempotency:')), errors.join('\n'));
});

test('sin endpoint y sin suscripción el mensaje señala la clave natural, no messageId', () => {
  const layers = compLayers();
  const ops = layers['use-cases'].operations;
  ops.purgeDrafts = {
    description: 'Elimina los borradores caducados una vez al día.',
    kind: 'command',
    input: { fields: {} },
    output: 'void',
    schedule: { cron: '0 0 3 * * *' },
    idempotency: { keySource: 'payload-hash' },
  };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes('purgeDrafts.idempotency') && e.includes('la clave natural en persistence')),
    errors.join('\n')
  );
});

test('una transición cuyo destino es también origen no basta como guard de idempotencia', () => {
  const layers = withoutKeelEnvelope(compLayers());
  layers.domain.entities.Product.lifecycle.transitions.active = ['retired', 'active'];
  transitionOf(layers).from = ['retired', 'active'];
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`nada impide que 'reactivateProduct' se aplique dos veces`)),
    errors.join('\n')
  );
});

test('sobre un canal externo el guard de lifecycle a solas es warning: la reentrega acaba en la DLQ', () => {
  const layers = compLayers();
  layers.messaging.channels = { 'compliance-events': { external: true } };
  layers.messaging.subscriptions.WithdrawalRejected.channel = 'compliance-events';
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes('solo la frena el guard de lifecycle')),
    warnings.join('\n')
  );
});

test('compensación que no devuelve el estado que movió el trabajo encargado es warning', () => {
  // retireProduct mueve Product a retired y dispara la activación; si la compensación
  // no declara ninguna transición sobre Product, el producto se queda retirado.
  const layers = compLayers();
  delete layers['use-cases'].operations.reactivateProduct.transitions;
  layers['use-cases'].operations.reactivateProduct.idempotency = { keySource: 'payload-hash' };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes(`'reactivateProduct' no declara ninguna transición sobre esa entidad`)),
    warnings.join('\n')
  );
});

// C: la regla general de reentrega, que la doc anunciaba como error y nadie aplicaba.

test('suscripción con reintentos y nada que impida el doble efecto es error', () => {
  const layers = withoutKeelEnvelope(compLayers());
  delete layers['use-cases'].operations.reactivateProduct.transitions;
  layers.messaging.subscriptions.WithdrawalRejected.onFailure = { retry: { maxAttempts: 3 } };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`reintenta (maxAttempts: 3) y nada impide que 'reactivateProduct' se aplique dos veces`)),
    errors.join('\n')
  );
});

test('suscripción con reintentos protegida por la transición no es error', () => {
  const layers = compLayers();
  layers.messaging.subscriptions.WithdrawalRejected.onFailure = { retry: { maxAttempts: 3 } };
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('reintenta (maxAttempts: 3)')), errors.join('\n'));
});

// Guarda de puerta vs. guarda de dominio. `contract.messageId` cierra el listener y la
// idempotency HTTP cierra el filtro: cada una cubre su camino y no sabe de la otra. Solo
// la transición vive en el dominio, por debajo de las dos puertas. Si la compensación se
// puede lanzar también a mano, es la única que sirve.

// La compensación del fixture es `internal: true`; exponerla exige quitar esa marca,
// porque un endpoint sobre una operación interna ya es error por su cuenta.
const exposedCompensation = () => {
  const layers = compLayers();
  const op = layers['use-cases'].operations.reactivateProduct;
  delete op.internal;
  layers.api.endpoints.reactivateProduct = { method: 'POST', path: '/products/{productId}/reactivate', successStatus: 200 };
  return layers;
};

test('compensación también invocable por HTTP protegida solo por messageId es error', () => {
  const layers = exposedCompensation();
  delete layers['use-cases'].operations.reactivateProduct.transitions;
  layers.messaging.subscriptions.WithdrawalRejected.payload.eventId = { type: 'uuid', required: true };
  layers.messaging.subscriptions.WithdrawalRejected.contract = {
    messageId: { location: 'field', name: 'eventId' },
  };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`'reactivateProduct' se puede ejecutar por dos caminos`)),
    errors.join('\n')
  );
});

test('la transición cubre los dos caminos: sin error aunque la compensación se exponga', () => {
  // El fixture base ya declara retired → active, que es irrepetible.
  const { errors } = run(exposedCompensation());
  assert.ok(!errors.some((e) => e.includes('dos caminos')), errors.join('\n'));
});

test('añadir idempotency no salva a la compensación expuesta: no cierra la puerta que falta', () => {
  const layers = exposedCompensation();
  const op = layers['use-cases'].operations.reactivateProduct;
  delete op.transitions;
  op.idempotency = { keySource: 'client-key', ttlSeconds: 3600 };
  layers.messaging.subscriptions.WithdrawalRejected.payload.eventId = { type: 'uuid', required: true };
  layers.messaging.subscriptions.WithdrawalRejected.contract = {
    messageId: { location: 'field', name: 'eventId' },
  };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`'reactivateProduct' se puede ejecutar por dos caminos`)),
    errors.join('\n')
  );
});

test('la compensación interna de siempre no la toca la regla', () => {
  // Un solo camino: la protección de ese camino basta, se llame como se llame.
  const layers = compLayers();
  delete layers['use-cases'].operations.reactivateProduct.transitions;
  layers.messaging.subscriptions.WithdrawalRejected.payload.eventId = { type: 'uuid', required: true };
  layers.messaging.subscriptions.WithdrawalRejected.contract = {
    messageId: { location: 'field', name: 'eventId' },
  };
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('dos caminos')), errors.join('\n'));
});

// --- Compensación: llegar fuera de orden y par hacer/deshacer -----------------
// Entre confirmar nuestro trabajo y que el proveedor publique su fallo no hay orden
// garantizado: la compensación puede llegar ANTES del hecho que compensa, y entonces
// se rechaza. Lo que decide si se pierde o se recupera es la política de la suscripción.

const withFailurePolicy = (onFailure) => {
  const layers = compLayers();
  const sub = layers.messaging.subscriptions.WithdrawalRejected;
  if (onFailure) sub.onFailure = onFailure;
  else delete sub.onFailure;
  return layers;
};

test('compensación sin reintentos ni deadLetter es error: la llegada fuera de orden se pierde', () => {
  const { errors } = run(withFailurePolicy(null));
  assert.ok(
    errors.some((e) => e.includes('no reintenta ni tiene deadLetter')),
    errors.join('\n')
  );
});

test('compensación con deadLetter pero sin reintentos es aviso, no error', () => {
  const { errors, warnings } = run(withFailurePolicy({ deadLetter: true }));
  assert.ok(!errors.some((e) => e.includes('no reintenta ni tiene deadLetter')), errors.join('\n'));
  assert.ok(
    warnings.some((w) => w.includes('acaba en la DLQ al primer intento')),
    warnings.join('\n')
  );
});

test('compensación con reintentos no produce ninguno de los dos', () => {
  const { errors, warnings } = run(
    withFailurePolicy({ retry: { maxAttempts: 5, backoff: 'exponential' }, deadLetter: true })
  );
  assert.ok(!errors.some((e) => e.includes('fuera de orden') || e.includes('no reintenta')), errors.join('\n'));
  assert.ok(!warnings.some((w) => w.includes('DLQ al primer intento')), warnings.join('\n'));
});

test('compensación sin undoes habiendo activaciones es error, no aviso', () => {
  // Su ausencia apaga en cascada las cuatro reglas que dependen de saber qué encargo
  // se deshace, así que un aviso no estaba proporcionado al daño.
  const layers = withFailurePolicy({ retry: { maxAttempts: 3 }, deadLetter: true });
  delete layers.dependencies.dependencies.compliance.compensations[0].undoes;
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes("no declara 'undoes' habiendo activaciones")),
    errors.join('\n')
  );
});

test('sin activaciones, la ausencia de undoes no se avisa: no hay a qué apuntar', () => {
  const layers = withFailurePolicy({ retry: { maxAttempts: 3 }, deadLetter: true });
  const dep = layers.dependencies.dependencies.compliance;
  delete dep.compensations[0].undoes;
  delete dep.activations;
  // Sin activaciones la dependencia necesita otro motivo de existir: un need la sostiene.
  dep.needs = {
    withdrawalStatus: {
      description: 'Estado regulatorio de la retirada de un producto.',
      usedBy: ['retireProduct'],
      strategy: 'on-demand',
      fetchedFrom: { client: 'compliance', call: 'recordWithdrawal' },
    },
  };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes("no declara 'undoes'")), warnings.join('\n'));
});

// ---------------------------------------------------------------------------
// La entrega garantizada, el destino de la vuelta y el reintento del llamante.
// Tres huecos de la misma familia: el diseño declara una garantía y nada la
// contrastaba con la capa que tiene que sostenerla.
// ---------------------------------------------------------------------------

test('reliability: outbox sin capa persistence es error', () => {
  const layers = compLayers();
  layers.messaging.publishing = { reliability: 'outbox', events: { ProductRetired: { payload: {} } } };
  layers['use-cases'].operations.retireProduct.emits = ['ProductRetired'];
  const conPersistence = run({ ...layers, persistence: { default: { model: 'relational' }, entities: { Product: {} } } });
  assert.ok(!conPersistence.errors.some((e) => e.includes('exige capa persistence')), conPersistence.errors.join('\n'));

  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes("publishing.reliability: 'outbox' exige capa persistence")),
    errors.join('\n')
  );
});

test('best-effort sin outbox no dice nada: la fila solo hace falta si se prometió el outbox', () => {
  const layers = compLayers();
  layers.messaging.publishing = { events: { ProductRetired: { payload: {} } } };
  layers['use-cases'].operations.retireProduct.emits = ['ProductRetired'];
  const { errors } = run(layers);
  assert.ok(!errors.some((e) => e.includes('exige capa persistence')), errors.join('\n'));
});

test('encargar trabajo publicando sobre best-effort es aviso: el encargo se puede perder', () => {
  const layers = activationLayers();
  delete layers['http-clients'];
  activation(layers).via = { publishes: 'DeliveryRequested' };
  delete activation(layers).onFailure;
  layers.messaging = {
    publishing: { events: { DeliveryRequested: { payload: { recipient: { type: 'string', required: true } } } } },
  };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes("viaja publicando 'DeliveryRequested'") && w.includes('reliability: best-effort')),
    warnings.join('\n')
  );

  // Con outbox el encargo no se pierde, que es justo lo que el schema da por hecho
  // cuando prohíbe onFailure en esta rama.
  layers.messaging.publishing.reliability = 'outbox';
  const conOutbox = run(layers);
  assert.ok(!conOutbox.warnings.some((w) => w.includes('viaja publicando')), conOutbox.warnings.join('\n'));
});

test('encargar por cliente HTTP no lo toca: ahí sí hay fallo que capturar', () => {
  const { warnings } = run(activationLayers());
  assert.ok(!warnings.some((w) => w.includes('viaja publicando')), warnings.join('\n'));
});

test('la compensación que devuelve a un estado terminal es aviso', () => {
  const layers = compLayers();
  const product = layers.domain.entities.Product;
  product.fields.status.values.push('cancelled');
  product.lifecycle.transitions.retired = ['active', 'cancelled'];
  product.lifecycle.transitions.cancelled = [];
  layers['use-cases'].operations.reactivateProduct.transitions = [
    { entity: 'Product', from: ['retired'], to: 'cancelled' },
  ];
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes("devuelve 'Product' a 'cancelled', que es un estado terminal")),
    warnings.join('\n')
  );
});

test('la compensación que devuelve a un estado con salida no dice nada', () => {
  // El fixture base vuelve a 'active', de donde sale 'retired'.
  const { warnings } = run(compLayers());
  assert.ok(!warnings.some((w) => w.includes('estado terminal')), warnings.join('\n'));
});

test('un command POST que publica sin guarda alguna es aviso', () => {
  const layers = compLayers();
  layers.messaging.publishing = { events: { ProductRetired: { payload: {} } } };
  layers['use-cases'].operations.retireProduct.emits = ['ProductRetired'];
  delete layers['use-cases'].operations.retireProduct.transitions;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes('use-cases: retireProduct:') && w.includes('publica ProductRetired')),
    warnings.join('\n')
  );
});

test('cualquiera de las dos guardas calla el aviso del reintento del llamante', () => {
  const base = () => {
    const layers = compLayers();
    layers.messaging.publishing = { events: { ProductRetired: { payload: {} } } };
    layers['use-cases'].operations.retireProduct.emits = ['ProductRetired'];
    delete layers['use-cases'].operations.retireProduct.transitions;
    return layers;
  };
  const noRepite = (warnings) => !warnings.some((w) => w.includes('use-cases: retireProduct:'));

  // Guarda de puerta.
  const conIdempotency = base();
  conIdempotency['use-cases'].operations.retireProduct.idempotency = { keySource: 'client-key', ttlSeconds: 3600 };
  assert.ok(noRepite(run(conIdempotency).warnings), run(conIdempotency).warnings.join('\n'));

  // Guarda de dominio: la que trae el fixture de serie (active → retired, irrepetible).
  const conTransicion = base();
  conTransicion['use-cases'].operations.retireProduct.transitions = [
    { entity: 'Product', from: ['active'], to: 'retired' },
  ];
  assert.ok(noRepite(run(conTransicion).warnings), run(conTransicion).warnings.join('\n'));
});

test('un command cuyo efecto no sale del proceso no dispara el aviso', () => {
  // Sin emits y sin encargo a un proveedor, el segundo insert lo puede frenar una
  // clave natural en persistence — una salida legítima que el DSL no ve.
  // publishProduct es el caso: POST, sin emits y sin activación que lo dispare.
  const layers = compLayers();
  delete layers['use-cases'].operations.publishProduct.transitions;
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('use-cases: publishProduct:')), warnings.join('\n'));
});

test('PUT y DELETE no disparan el aviso: son idempotentes por definición del protocolo', () => {
  const layers = compLayers();
  layers.messaging.publishing = { events: { ProductRetired: { payload: {} } } };
  layers['use-cases'].operations.retireProduct.emits = ['ProductRetired'];
  delete layers['use-cases'].operations.retireProduct.transitions;
  layers.api.endpoints.retireProduct = { method: 'DELETE', path: '/products/{productId}' };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('use-cases: retireProduct:')), warnings.join('\n'));
});

// ---------------------------------------------------------------------------
// Las dos patas que quedaban sin cruzar: un barrido que no toca lo que barre, y
// la obligación de los dos escenarios de una compensación —la única regla que
// mira validation-scenarios.md, porque es la única parte del diseño que nada
// contrastaba con el resto.
// ---------------------------------------------------------------------------

test('un barrido que no toca lo que reconcilia es aviso', () => {
  const layers = compLayers();
  // Se le quita el enlace: queda un `schedule` que cumple la forma y no reconcilia nada.
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.triggeredBy = ['retireProduct'];
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) => w.includes("'reconcileWithdrawals' corre por el reloj") && w.includes('Product')),
    warnings.join('\n')
  );
});

test('mover el lifecycle de lo que quedó esperando también cierra el barrido', () => {
  const layers = compLayers();
  const dep = layers.dependencies.dependencies.compliance;
  dep.activations.recordWithdrawal.triggeredBy = ['retireProduct'];
  // La otra forma legítima: en vez de reencargar, se rinde y devuelve el producto.
  layers['use-cases'].operations.reconcileWithdrawals.transitions = [
    { entity: 'Product', from: ['retired'], to: 'active' },
  ];
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('corre por el reloj')), warnings.join('\n'));
});

// El barrido dejó de estar en «lo que no tiene escenario»: su disparador sigue sin ser
// alcanzable, pero su efecto sí lo es —mueve el lifecycle y publica la cancelación—, y su
// precondición se fabrica envejeciendo la marca de ESA fila. Como el gate del generador solo
// puntúa lo que el documento declara, un `reconciledBy` sin escenario no lo echaba de menos
// nadie: mismo hueco de doble fondo que tuvo la compensación.
test('un reconciledBy sin escenario de espera agotada es aviso', () => {
  const scenarios = scenarioDocLate(`### FL-CMP-001: el registro rechaza la retirada
**Given**: un producto retirado.
**When**: llega WithdrawalRejected.
**Then**: el producto vuelve a active.`);
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios });
  assert.ok(
    warnings.some((w) => w.includes('reconciledBy: reconcileWithdrawals') && w.includes('espera AGOTADA')),
    warnings.join(String.fromCharCode(10))
  );
});

test('con el escenario del silencio, el aviso del barrido desaparece', () => {
  const scenarios = scenarioDocLate(`### FL-REC-001: el registro nunca contesta
**Given**: un producto cuya inscripción se encargó y lleva esperando demasiado.
**When**: pasa un ciclo de reconcileWithdrawals.
**Then**: el producto se suelta y sale exactamente un aviso al proveedor.`);
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios });
  assert.ok(!warnings.some((w) => w.includes('espera AGOTADA')), warnings.join(String.fromCharCode(10)));
});

// Nombrar la operación no basta, y esa es la mitad que importa: un escenario que la cite de
// pasada —o el camino feliz, que también acaba en el mismo estado— dejaría el barrido sin
// probar y el aviso callado.
test('citar el barrido sin hablar de la espera no cierra el aviso', () => {
  const scenarios = scenarioDocLate(`### FL-REC-001: el barrido existe
**Given**: un producto retirado.
**When**: corre reconcileWithdrawals.
**Then**: no pasa nada raro.`);
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios });
  assert.ok(warnings.some((w) => w.includes('espera AGOTADA')), warnings.join(String.fromCharCode(10)));
});

// El OTRO desenlace del outbox: el relay agota su presupuesto y da el evento por perdido.
// La fila deja de reclamarse y el barrido de retención no la borra (solo borra lo
// publicado), así que el evento no sale nunca. El escenario del canal indisponible no lo
// cubre: allí el evento acaba saliendo.
test('un outbox sin escenario del evento abandonado es aviso', () => {
  const layers = compLayers();
  layers.messaging.publishing = { reliability: 'outbox', events: { ProductRetired: { payload: {} } } };
  layers.persistence = { default: { model: 'relational' }, entities: { Product: {} } };
  const scenarios = scenarioDocLate(`### FL-OBX-001: el evento sobrevive a un canal indisponible
**Given**: el canal de eventos indisponible.
**When**: se retira el producto.
**Then**: la API responde igual y el canal sigue vacío; restablecido, llega exactamente uno.`);
  const { warnings } = checkCrossRefs({ layers, scenarios });
  assert.ok(
    warnings.some((w) => w.includes('el evento que el relay ABANDONA')),
    warnings.join(String.fromCharCode(10))
  );
});

// La trampa que este aviso tiene y los otros dos no: la aserción «ningún evento abandonado»
// cabe —y conviene— en TODOS los escenarios del outbox. Si la señal buscada fuera la palabra
// «abandonado», cualquiera de ellos silenciaría el aviso y no saltaría jamás. Pasó al
// escribirlo: el primer regex la incluía.
test('afirmar «ningún evento abandonado» NO cierra el aviso: eso es el caso bueno', () => {
  const layers = compLayers();
  layers.messaging.publishing = { reliability: 'outbox', events: { ProductRetired: { payload: {} } } };
  layers.persistence = { default: { model: 'relational' }, entities: { Product: {} } };
  const scenarios = scenarioDocLate(`### FL-OBX-001: el evento sobrevive a un canal indisponible
**Given**: el canal de eventos indisponible.
**When**: se retira el producto.
**Then**: llega exactamente uno, y ningún evento abandonado por el outbox.`);
  const { warnings } = checkCrossRefs({ layers, scenarios });
  assert.ok(
    warnings.some((w) => w.includes('el evento que el relay ABANDONA')),
    warnings.join(String.fromCharCode(10))
  );
});

test('con el escenario del presupuesto agotado, el aviso desaparece', () => {
  const layers = compLayers();
  layers.messaging.publishing = { reliability: 'outbox', events: { ProductRetired: { payload: {} } } };
  layers.persistence = { default: { model: 'relational' }, entities: { Product: {} } };
  const scenarios = scenarioDocLate(`### FL-OBX-002: el evento que el relay abandona
**Given**: el canal indisponible y un evento pendiente de salir.
**When**: se agota el presupuesto de reintentos de ese evento.
**Then**: el servidor informa de uno abandonado y, restablecido el canal, ese evento no se publica.`);
  const { warnings } = checkCrossRefs({ layers, scenarios });
  assert.ok(
    !warnings.some((w) => w.includes('el evento que el relay ABANDONA')),
    warnings.join(String.fromCharCode(10))
  );
});

// Un barrido que saca filas de un estado al que alguna transición LLEGA no vacía una cola:
// toma filas en las que otra réplica puede estar trabajando ahora mismo.
const inFlightSweepLayers = () => {
  const layers = compLayers();
  layers.domain.entities.Product.fields.retiredSince = { type: 'timestamp' };
  layers['use-cases'].operations.sweepRetired = {
    description: 'Termina las retiradas que quedaron a medias.',
    kind: 'command',
    internal: true,
    input: 'void',
    output: 'void',
    schedule: { cron: '* * * * *' },
    transitions: [{ entity: 'Product', from: ['retired'], to: 'active' }]
  };
  return layers;
};

test('un barrido sobre un estado EN VUELO sin escenario de rescate es aviso', () => {
  const scenarios = scenarioDocLate(`### FL-SWP-001: el barrido corre
**Given**: productos retirados.
**When**: pasa un tick de sweepRetired.
**Then**: vuelven a active.`);
  const { warnings } = checkCrossRefs({ layers: inFlightSweepLayers(), scenarios });
  assert.ok(
    warnings.some((w) => w.includes('sweepRetired') && w.includes('EN VUELO')),
    warnings.join(String.fromCharCode(10))
  );
});

test('con el escenario del rescate el aviso desaparece', () => {
  const scenarios = scenarioDocLate(`### FL-RSC-001: se rescata lo que otra réplica dejó a medias
**Given**: un producto atascado en retired más tiempo del tolerado.
**When**: pasa un tick de sweepRetired.
**Then**: vuelve a active.`);
  const { warnings } = checkCrossRefs({ layers: inFlightSweepLayers(), scenarios });
  assert.ok(!warnings.some((w) => w.includes('EN VUELO')), warnings.join(String.fromCharCode(10)));
});

// Una COLA no pide rescate: nadie está trabajando en esas filas, se acumulan esperando.
test('un barrido sobre una COLA no pide escenario de rescate', () => {
  const layers = compLayers();
  layers['use-cases'].operations.sweepDrafts = {
    description: 'Publica los borradores pendientes.',
    kind: 'command',
    internal: true,
    input: 'void',
    output: 'void',
    schedule: { cron: '* * * * *' },
    transitions: [{ entity: 'Product', from: ['draft'], to: 'active' }]
  };
  const { warnings } = checkCrossRefs({ layers, scenarios: scenarioDocLate('### FL-X-001: nada') });
  assert.ok(!warnings.some((w) => w.includes('EN VUELO')), warnings.join(String.fromCharCode(10)));
});

const scenarioDocLate = (...blocks) =>
  `# catalog — Escenarios de validación

## Flujos

${blocks.join(String.fromCharCode(10) + String.fromCharCode(10))}
`;

const scenarioDoc = (...blocks) =>
  `# catalog — Escenarios de validación\n\n## Flujos\n\n${blocks.join('\n\n')}\n`;

const EFECTO = `### FL-CMP-001: el registro rechaza la retirada
**Given**: un producto retirado cuya inscripción se encargó a compliance.
**When**: llega WithdrawalRejected.
**Then**: el producto vuelve a active, leído por GET /products/{id}.`;

const REENTREGA = `### FL-CMP-002: WithdrawalRejected se reentrega
**Given**: la compensación de FL-CMP-001 ya se aplicó.
**When**: se entrega el MISMO mensaje otra vez (misma reentrega del broker).
**Then**: no hay segundo efecto: el producto sigue en active y no se publica nada.`;

const SIMULTANEA = `### FL-CMP-003: WithdrawalRejected llega dos veces a la vez
**Given**: un producto retirado cuya inscripción se encargó a compliance.
**When**: se entregan dos copias del mismo mensaje SIMULTÁNEAMENTE.
**Then**: el producto queda en active y GET /products cuenta exactamente una reactivación.`;

test('sin documento de escenarios no se dice nada: no hay nada que cruzar', () => {
  const { warnings } = run(compLayers());
  assert.ok(!warnings.some((w) => w.includes('validation-scenarios.md')), warnings.join('\n'));
  assert.ok(!warnings.some((w) => w.includes('REENTREGA')), warnings.join('\n'));
});

test('una compensación sin ningún escenario suyo es aviso', () => {
  const scenarios = scenarioDoc(`### FL-PRD-001: alta de producto
**Given**: nada.
**When**: POST /products.
**Then**: 201.`);
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios });
  assert.ok(
    warnings.some((w) => w.includes("ningún escenario de validation-scenarios.md que mencione 'WithdrawalRejected'")),
    warnings.join('\n')
  );
});

test('el efecto sin la reentrega es aviso: es el escenario que menos se escribe y más cuesta', () => {
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios: scenarioDoc(EFECTO) });
  assert.ok(
    warnings.some((w) => w.includes("los escenarios de 'WithdrawalRejected' cubren el efecto pero no encuentro el de REENTREGA")),
    warnings.join('\n')
  );
});

test('la reentrega secuencial NO vale como doble entrega simultánea', () => {
  // La propiedad que sostiene el tercer aviso: si `dos veces` contase como señal de
  // simultaneidad, este documento —que solo reentrega— saldría limpio y el escenario
  // que falta seguiría faltando sin que nadie lo dijera.
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios: scenarioDoc(EFECTO, REENTREGA) });
  assert.ok(
    warnings.some((w) => w.includes("los escenarios de 'WithdrawalRejected' no cubren la DOBLE ENTREGA SIMULTÁNEA")),
    warnings.join('\n')
  );
  // Y el de reentrega ya no se emite: son dos huecos distintos, no uno con dos avisos.
  assert.ok(!warnings.some((w) => w.includes('no encuentro el de REENTREGA')), warnings.join('\n'));
});

test('con los tres escenarios no se dice nada', () => {
  const { warnings } = checkCrossRefs({
    layers: compLayers(),
    scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA),
  });
  assert.ok(!warnings.some((w) => w.includes('WithdrawalRejected') && w.includes('escenario')), warnings.join('\n'));
});

// ---------------------------------------------------------------------------
// La reentrega de una suscripción CUALQUIERA. Hasta aquí solo se le exigía a las
// compensaciones, y la asimetría no tenía defensa: el canal es at-least-once para
// todas. Una suscripción que declara su guarda hace una promesa, y el gate del
// generador comprueba su FORMA (que el listener llame al guard), no su EFECTO.
// ---------------------------------------------------------------------------

// compLayers + una suscripción que NO es compensación. Sin `contract` hereda la
// envoltura keel, que ya trae `metadata.eventId`: la guarda existe sin declarar nada.
const plainSubLayers = () => {
  const layers = compLayers();
  layers['use-cases'].operations.applySupplierPrice = {
    description: 'Anota el precio de proveedor que publica el mayorista.',
    kind: 'command',
    internal: true,
    input: { fields: { productId: { type: 'uuid', required: true } } },
    output: 'void',
  };
  layers.messaging.subscriptions.SupplierPriceChanged = {
    // El proveedor ya declarado: un `source` desconocido tiene su propio aviso y no es
    // lo que estos tests miran.
    source: 'compliance',
    payload: { productId: { type: 'uuid', required: true } },
    triggers: 'applySupplierPrice',
  };
  return layers;
};

const COMPENSACION_COMPLETA = [EFECTO, REENTREGA, SIMULTANEA];

test('una suscripción con guarda y sin ningún escenario suyo es aviso', () => {
  const { warnings } = checkCrossRefs({
    layers: plainSubLayers(),
    scenarios: scenarioDoc(...COMPENSACION_COMPLETA),
  });
  assert.ok(
    warnings.some((w) => w.includes('subscriptions.SupplierPriceChanged') && w.includes('el mismo mensaje otra vez')),
    warnings.join(String.fromCharCode(10))
  );
});

test('el consumo sin la reentrega es aviso: la guarda sigue sin comprobarse', () => {
  const consumo = `### FL-SUB-001: llega un precio de proveedor
**Given**: un producto activo.
**When**: llega SupplierPriceChanged con el productId.
**Then**: el precio queda anotado, leído por GET /products/{id}.`;
  const { warnings } = checkCrossRefs({
    layers: plainSubLayers(),
    scenarios: scenarioDoc(...COMPENSACION_COMPLETA, consumo),
  });
  assert.ok(
    warnings.some((w) => w.includes('subscriptions.SupplierPriceChanged') && w.includes('el mismo mensaje otra vez')),
    warnings.join(String.fromCharCode(10))
  );
});

// El falso positivo que obligó a buscar por FAMILIA y no por bloque: el formato de los
// escenarios es jerárquico y el evento se nombra en el `Given` del flujo, no en cada
// paso. Con búsqueda estricta, este documento —que TIENE su reentrega escrita— salía
// avisado, y el camino de menor resistencia habría sido repetir el nombre del evento en
// cada paso para callar al validador. Es exactamente lo que pasa en la fixture
// catalog-extended con FL-SUB-001-B.
test('la reentrega escrita en un PASO cuenta, aunque el evento se nombre en el flujo padre', () => {
  const flujo = `### FL-SUB-001: llega un precio de proveedor
**Given**: un producto activo.
**When**: llega SupplierPriceChanged con el productId.
**Then**: el precio queda anotado.

#### FL-SUB-001-B: reentrega del mismo mensaje
**When**: se entrega otra vez el mismo mensaje, con el mismo messageId.
**Then**: el precio sigue anotado una sola vez y ningún efecto se repite.`;
  const { warnings } = checkCrossRefs({
    layers: plainSubLayers(),
    scenarios: scenarioDoc(...COMPENSACION_COMPLETA, flujo),
  });
  assert.ok(
    !warnings.some((w) => w.includes('subscriptions.SupplierPriceChanged') && w.includes('el mismo mensaje otra vez')),
    warnings.join(String.fromCharCode(10))
  );
});

// Dos avisos distintos sobre el mismo hueco enseñan a saltarse los dos: la compensación
// tiene su regla, más fuerte, y esta no se superpone.
test('la compensación no recibe además el aviso de suscripción', () => {
  const { warnings } = checkCrossRefs({ layers: plainSubLayers(), scenarios: scenarioDoc(EFECTO) });
  assert.ok(
    warnings.some((w) => w.includes("no encuentro el de REENTREGA")),
    'falta el aviso propio de la compensación'
  );
  assert.ok(
    !warnings.some((w) => w.includes('subscriptions.WithdrawalRejected') && w.includes('el mismo mensaje otra vez')),
    warnings.join(String.fromCharCode(10))
  );
});

// Sin guarda declarada no hay promesa que comprobar, y pedir el escenario ahí sería
// pedirle al diseño que pruebe algo que no dice. Ese caso tiene su propio aviso —y es
// ERROR— cuando además la suscripción reintenta.
test('una suscripción sin ninguna guarda de reentrega no recibe el aviso', () => {
  const layers = plainSubLayers();
  layers.messaging.subscriptions.SupplierPriceChanged.contract = { envelope: 'none' };
  const { warnings } = checkCrossRefs({ layers, scenarios: scenarioDoc(...COMPENSACION_COMPLETA) });
  assert.ok(
    !warnings.some((w) => w.includes('subscriptions.SupplierPriceChanged') && w.includes('el mismo mensaje otra vez')),
    warnings.join(String.fromCharCode(10))
  );
});


// ---------------------------------------------------------------------------
// Los otros dos mecanismos que el gate del generador no echaba de menos: el
// outbox —cuyo escenario decorativo es trivial de escribir sin darse cuenta— y
// la carrera de la clave de idempotencia.
// ---------------------------------------------------------------------------

// compLayers con entrega garantizada declarada. Necesita persistence: sin ella el
// propio checkCrossRefs ya da error duro y el aviso de escenario no llega a mirarse.
const outboxLayers = () => {
  const layers = compLayers();
  layers.persistence = { default: { model: 'relational' } };
  layers.messaging.publishing = {
    reliability: 'outbox',
    events: { ProductRetired: { payload: { productId: { type: 'uuid', required: true } } } },
  };
  layers['use-cases'].operations.retireProduct.emits = ['ProductRetired'];
  return layers;
};

const OUTBOX_DECORATIVO = `### FL-OBX-001: la retirada publica su evento
**Given**: un producto activo.
**When**: POST /products/{id}/retire.
**Then**: el canal recibe un ProductRetired con el productId.`;

const OUTBOX_REAL = `### FL-OBX-002: el evento sobrevive a un canal indisponible
**Given**: un producto activo y el canal de eventos indisponible.
**When**: POST /products/{id}/retire.
**Then**: 200, el producto queda retirado y el canal sigue vacío. Restablecido el canal,
en <= 10 s recibe exactamente un ProductRetired.`;

test('un escenario que solo afirma que el evento llega no vale como cobertura del outbox', () => {
  // La propiedad central: este documento describe un evento publicado, y lo pasaría
  // igual un servidor que publica en línea. Si el aviso no saltara aquí, el gate
  // estaría premiando justo al escenario que no distingue nada.
  const { warnings } = checkCrossRefs({ layers: outboxLayers(), scenarios: scenarioDoc(OUTBOX_DECORATIVO) });
  assert.ok(
    warnings.some((w) => w.includes("reliability: 'outbox' no tiene escenario que lo distinga de best-effort")),
    warnings.join('\n')
  );
});

test('con el escenario del canal indisponible el outbox queda cubierto', () => {
  const { warnings } = checkCrossRefs({
    layers: outboxLayers(),
    scenarios: scenarioDoc(OUTBOX_DECORATIVO, OUTBOX_REAL),
  });
  // Se afirma sobre ESTE aviso y no sobre todos los del outbox: la fixture sigue sin
  // escenario del evento abandonado, que es el otro desenlace y tiene su propia regla.
  assert.ok(
    !warnings.some((w) => w.includes('no tiene escenario que lo distinga de best-effort')),
    warnings.join(String.fromCharCode(10))
  );
});

test('sin outbox declarado no se pide ningún escenario de canal caído', () => {
  const layers = outboxLayers();
  layers.messaging.publishing.reliability = 'best-effort';
  const { warnings } = checkCrossRefs({ layers, scenarios: scenarioDoc(OUTBOX_DECORATIVO) });
  assert.ok(!warnings.some((w) => w.includes('best-effort —')), warnings.join('\n'));
});

const idempotentLayers = () => {
  const layers = compLayers();
  layers['use-cases'].operations.retireProduct.idempotency = { keySource: 'header' };
  return layers;
};

const RETIRADA_SECUENCIAL = `### FL-IDM-001: retireProduct se reintenta con la misma clave
**Given**: un producto activo.
**When**: se llama a retireProduct dos veces con la misma Idempotency-Key.
**Then**: el segundo devuelve el mismo status y cuerpo, sin segundo efecto.`;

const RETIRADA_CARRERA = `### FL-IDM-002: dos retireProduct con la misma clave a la vez
**Given**: un producto activo.
**When**: se lanzan dos retireProduct simultáneos con la misma Idempotency-Key.
**Then**: uno devuelve 200 y el otro 200 o 409 IDEMPOTENCY_KEY_IN_PROGRESS; la API
cuenta exactamente una retirada.`;

test('idempotencia probada solo en secuencia es aviso', () => {
  const { warnings } = checkCrossRefs({ layers: idempotentLayers(), scenarios: scenarioDoc(RETIRADA_SECUENCIAL) });
  assert.ok(
    warnings.some((w) => w.includes('operations.retireProduct declara idempotency') && w.includes('CARRERA')),
    warnings.join('\n')
  );
});

test('con el escenario de carrera la idempotencia queda cubierta', () => {
  const { warnings } = checkCrossRefs({
    layers: idempotentLayers(),
    scenarios: scenarioDoc(RETIRADA_SECUENCIAL, RETIRADA_CARRERA),
  });
  // Se afirma sobre el aviso de la CARRERA, no sobre cualquiera que mencione la
  // idempotencia: el mismo diseño recibe también el de los códigos canónicos de sus
  // conflictos, que es otro asunto y no depende de los escenarios.
  assert.ok(!warnings.some((w) => w.includes('CARRERA')), warnings.join('\n'));
});

test('una operación sin escenarios propios no recibe el aviso de carrera: ya lo dice la matriz', () => {
  // Deliberado: si la operación no aparece en NINGÚN escenario, el hueco no es la
  // carrera sino la cobertura entera, y eso lo reporta la revisión de la matriz.
  // Emitir aquí «falta la carrera» apuntaría al síntoma pequeño del problema grande.
  const { warnings } = checkCrossRefs({ layers: idempotentLayers(), scenarios: scenarioDoc(EFECTO) });
  // Se afirma sobre el aviso de la CARRERA, no sobre cualquiera que mencione la
  // idempotencia: el mismo diseño recibe también el de los códigos canónicos de sus
  // conflictos, que es otro asunto y no depende de los escenarios.
  assert.ok(!warnings.some((w) => w.includes('CARRERA')), warnings.join('\n'));
});

// ---------------------------------------------------------------------------
// La compensación disparada por un TERCERO. Es la forma más común de saga —se
// encarga stock a inventory y lo que falla después es el pago, en payments— y
// hasta ahora recibía un aviso por declarar el `source` correcto, que empujaba
// justo al diseño equivocado: mover la suscripción al proveedor.
// ---------------------------------------------------------------------------

// compLayers con el fallo publicado por un tercero ('audit', ajeno a 'compliance')
// y la activación de vuelta declarada, que es lo que alcanza al proveedor.
const thirdPartyCompensation = () => {
  const layers = compLayers();
  layers.messaging.subscriptions.WithdrawalRejected.source = 'audit';
  const dep = layers.dependencies.dependencies.compliance;
  dep.activations.cancelWithdrawal = {
    triggeredBy: ['reactivateProduct'],
    via: { client: 'compliance', call: 'cancelWithdrawal' },
    effect: 'La inscripción de la retirada queda anulada en el registro.',
    onFailure: { action: 'ignore' },
  };
  layers['http-clients'].clients.compliance.calls.cancelWithdrawal = {
    contract: 'DELETE /withdrawals/{id} -> anulación de la inscripción.',
  };
  return layers;
};

test('una compensación disparada por un tercero no avisa por el source', () => {
  const { errors, warnings } = run(thirdPartyCompensation());
  assert.deepEqual(errors, []);
  assert.ok(!warnings.some((w) => w.includes('distinto de la dependencia')), warnings.join('\n'));
  assert.ok(!warnings.some((w) => w.includes('sigue en pie')), warnings.join('\n'));
});

test('pero sin la activación de vuelta sigue avisando: el proveedor no se entera', () => {
  // El test que prueba que se quitó un falso positivo y NO una comprobación.
  const layers = thirdPartyCompensation();
  delete layers.dependencies.dependencies.compliance.activations.cancelWithdrawal;
  delete layers['http-clients'].clients.compliance.calls.cancelWithdrawal;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes("lo publica 'audit'") && w.includes('sigue en pie')),
    warnings.join('\n')
  );
  // Y el aviso que se retiró no vuelve por la puerta de atrás.
  assert.ok(!warnings.some((w) => w.includes('distinto de la dependencia')), warnings.join('\n'));
});

test('una compensación que publica el propio proveedor no dice nada (sin regresión)', () => {
  const { warnings } = run(compLayers());
  assert.ok(!warnings.some((w) => w.includes('distinto de la dependencia')), warnings.join('\n'));
  assert.ok(!warnings.some((w) => w.includes('sigue en pie')), warnings.join('\n'));
});

test('el barrido que dispara la activación de VUELTA también está enlazado', () => {
  // La tercera salida de §3.11: no reintenta el encargo, lo compensa. Es un
  // triggeredBy de otra activación del mismo proveedor, y vale igual.
  const layers = compLayers();
  const dep = layers.dependencies.dependencies.compliance;
  dep.activations.recordWithdrawal.triggeredBy = ['retireProduct'];
  dep.activations.cancelWithdrawal = {
    triggeredBy: ['reconcileWithdrawals'],
    via: { client: 'compliance', call: 'cancelWithdrawal' },
    effect: 'La inscripción sin desenlace queda anulada en el registro.',
    onFailure: { action: 'ignore' },
  };
  layers['http-clients'].clients.compliance.calls.cancelWithdrawal = {
    contract: 'DELETE /withdrawals/{id} -> anulación de la inscripción.',
  };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('corre por el reloj')), warnings.join('\n'));
});

test('encargar a OTRO proveedor no cuenta: no reconcilia este encargo', () => {
  const layers = compLayers();
  const compliance = layers.dependencies.dependencies.compliance;
  compliance.activations.recordWithdrawal.triggeredBy = ['retireProduct'];
  layers['http-clients'].clients.audit = {
    purpose: 'Registrar incidencias de reconciliación.',
    calls: { logIncident: { timeoutMs: 2000, contract: 'POST /incidents -> incidencia registrada.' } },
  };
  layers.dependencies.dependencies.audit = {
    description: 'Registro de incidencias operativas.',
    activations: {
      logIncident: {
        triggeredBy: ['reconcileWithdrawals'],
        via: { client: 'audit', call: 'logIncident' },
        effect: 'Queda constancia de la retirada sin desenlace.',
        onFailure: { action: 'ignore' },
      },
    },
  };
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes("'reconcileWithdrawals' corre por el reloj")),
    warnings.join('\n')
  );
});

test('reconciledBy sin estado de espera es aviso, aunque el barrido reencargue', () => {
  // El caso que antes pasaba en silencio: el barrido cumplía el enlace (reencarga) y
  // nadie comprobaba que hubiera algo parado que encontrar. Reconciliar es sacar de la
  // espera lo que se quedó ahí; sin estado de espera no hay consulta que escribir.
  const layers = compLayers();
  delete layers['use-cases'].operations.retireProduct.transitions;
  const { warnings } = run(layers);
  assert.ok(
    warnings.some((w) => w.includes('no hay un estado que signifique «esperando»')),
    warnings.join('\n')
  );
});

test('con estado de espera declarado no se dice nada (sin regresión)', () => {
  // El fixture base: retireProduct mueve Product a `retired` al encargar la inscripción.
  const { warnings } = run(compLayers());
  assert.ok(!warnings.some((w) => w.includes('esperando»')), warnings.join('\n'));
  assert.ok(!warnings.some((w) => w.includes('corre por el reloj')), warnings.join('\n'));
});

// ─── Errores del framework: el contrato que pone el mecanismo ─────────────────
//
// El hueco que cierran estas reglas lo reportaron TRES corridas completas del pipeline,
// cada una improvisando un `code` distinto para el mismo hecho. El código canónico lo
// garantiza el catálogo (docs/framework-errors.md); lo que faltaba era que el diseñador
// se enterase de que ese contrato existe sin leer el código generado.

const conflictLayers = (errors = []) => ({
  domain: { entities: { Order: entity() } },
  'use-cases': {
    operations: {
      placeOrder: {
        description: 'Registra un pedido.',
        kind: 'command',
        input: { fields: { sku: { type: 'string', required: true } } },
        output: { entity: 'Order' },
        idempotency: { keySource: 'client-key', ttlSeconds: 3600 },
        errors
      }
    }
  },
  api: { endpoints: { placeOrder: { method: 'POST', path: '/orders', successStatus: 201 } } }
});

// El canal cambió: estos conflictos ya no son un aviso que se lee sino una OBLIGACIÓN que se
// cierra —con id, con exención por escrito en decisions.yaml y bloqueando mientras siga abierta—.
// Lo que se mide es lo mismo que antes: qué se le dice al diseñador, y cuándo se calla.
const conflictObligations = (layers) =>
  run(layers).obligations.filter((item) => /framework-errors\.md/.test(item.message));

const conflictIds = (layers) => conflictObligations(layers).map((item) => item.id);

test('idempotency sin nombrar sus desenlaces levanta una obligación por desenlace', () => {
  const found = conflictObligations(conflictLayers());
  // Una por desenlace, y no una que los enumere: son contratos públicos distintos, y un diseño
  // puede tener motivos para cerrar uno y aceptar otro. Con `client-key` son TRES: las dos de
  // conflicto más la de la cabecera ausente, que salió de la corrida de stock-reservation.
  assert.deepEqual(
    found.map((item) => item.id).sort(),
    ['OBL-IDEM-KEY-REQUIRED', 'OBL-IDEM-RACE-CODE', 'OBL-IDEM-REUSE-CODE']
  );
  // Por id y no por posición: el orden de emisión no es contrato, y asertar por índice
  // convierte cualquier obligación nueva de la familia en un rojo que no dice nada.
  const byId = new Map(found.map((item) => [item.id, item]));
  assert.match(byId.get('OBL-IDEM-RACE-CODE').message, /IDEMPOTENCY_KEY_IN_PROGRESS/);
  assert.match(byId.get('OBL-IDEM-REUSE-CODE').message, /IDEMPOTENCY_KEY_REUSED/);
  assert.match(byId.get('OBL-IDEM-KEY-REQUIRED').message, /cabecera/);
  // Cada una nombra la operación: con varias idempotentes hay que saber cuál falta.
  for (const item of found) assert.match(item.message, /placeOrder/);
});

test('declarar uno de los dos cierra esa obligación, no las dos', () => {
  const found = conflictObligations(
    conflictLayers([{ code: 'ORDER_KEY_IN_PROGRESS', when: 'Otra petición con la misma clave.', http: 409 }])
  );
  assert.deepEqual(
    found.map((item) => item.id).sort(),
    ['OBL-IDEM-KEY-REQUIRED', 'OBL-IDEM-REUSE-CODE']
  );
  const reuse = found.find((item) => item.id === 'OBL-IDEM-REUSE-CODE');
  assert.ok(!reuse.message.includes('IDEMPOTENCY_KEY_IN_PROGRESS'), reuse.message);
});

test('nombrar los dos desenlaces cierra las dos obligaciones', () => {
  assert.deepEqual(
    conflictIds(
      conflictLayers([
        { code: 'ORDER_KEY_IN_PROGRESS', when: 'Otra petición con la misma clave.', http: 409 },
        { code: 'ORDER_KEY_REUSED', when: 'La misma clave con otro contenido.', http: 409 },
        { code: 'IDEMPOTENCY_KEY_REQUIRED', when: 'La petición no trae la cabecera.', http: 400 }
      ])
    ),
    []
  );
});

test('un code de la familia con otro status no cuenta como declarado', () => {
  // El status es parte del contrato: el generador solo sustituye el canónico por uno que
  // responda lo mismo, así que aquí la obligación tiene que seguir abierta.
  const found = conflictObligations(
    conflictLayers([{ code: 'ORDER_KEY_IN_PROGRESS', when: 'Otra petición con la misma clave.', http: 422 }])
  );
  assert.ok(found.some((item) => item.id === 'OBL-IDEM-RACE-CODE'), JSON.stringify(found));
});

const lockingLayers = (optimisticLocking, errors = []) => ({
  domain: { entities: { Order: entity() }, aggregates: { Order: { root: 'Order', entities: [] } } },
  'use-cases': {
    operations: {
      updateOrder: {
        description: 'Actualiza el pedido.',
        kind: 'command',
        input: { fields: { id: { type: 'uuid', required: true } } },
        output: { entity: 'Order' },
        errors
      }
    }
  },
  persistence: { entities: { Order: {}, Catalog: {} }, consistency: { optimisticLocking, transactionalBoundary: 'per-aggregate' } }
});

test('optimisticLocking declarado sin error de concurrencia levanta su obligación', () => {
  for (const policy of ['all', 'declared']) {
    const found = conflictObligations(lockingLayers(policy));
    assert.equal(found.length, 1, `${policy}: ${JSON.stringify(found)}`);
    assert.equal(found[0].id, 'OBL-CONCURRENCY-CODE');
    assert.match(found[0].message, /CONCURRENT_MODIFICATION/);
  }
});

test('con optimisticLocking none no hay conflicto que nombrar', () => {
  assert.deepEqual(conflictIds(lockingLayers('none')), []);
});

test('sin pronunciarse sobre la concurrencia no se avisa, aunque el default sea all', () => {
  // El aviso es para quien está decidiendo sobre concurrencia. Emitirlo en todo diseño con
  // persistence —el default del schema es `all`— solo enseñaría a ignorar los avisos; que
  // el contrato exista igual lo garantiza el catálogo, no este recordatorio.
  const layers = lockingLayers('all');
  delete layers.persistence.consistency;
  assert.deepEqual(conflictIds(layers), []);
});

test('cualquier code de la familia de concurrencia cierra la obligación, con el prefijo del dominio', () => {
  assert.deepEqual(
    conflictIds(
      lockingLayers('all', [{ code: 'ORDER_VERSION_CONFLICT', when: 'Otra operación modificó el pedido.', http: 409 }])
    ),
    []
  );
});

test('dos candidatos de la misma familia no cuentan: ahí no se adivina', () => {
  // Con dos, el generador tampoco elige — usa el canónico—, así que la obligación tiene que
  // seguir abierta diciendo cuál va a salir.
  const found = conflictObligations(
    lockingLayers('all', [
      { code: 'ORDER_VERSION_CONFLICT', when: 'Otra operación modificó el pedido.', http: 409 },
      { code: 'LINE_CONCURRENT_UPDATE', when: 'Otra operación modificó la línea.', http: 409 }
    ])
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 'OBL-CONCURRENCY-CODE');
  assert.match(found[0].message, /CONCURRENT_MODIFICATION/);
});

// --- exposedAs: el dato ajeno que además viaja en la respuesta ---
//
// Sin este campo, un `need` solo servía para DECIDIR y no había forma de decir que el
// dato se devuelve: la forma `{entity: X}` de un payload no admite campos extra. Tres
// diseños acabaron pidiendo un dato al proveedor para descartarlo tras el anticorrupción.

test('exposedAs sobre una operación con salida es válido', () => {
  const layers = depsLayers();
  need(layers).exposedAs = 'pricing';
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('exposedAs sobre una operación sin salida es error', () => {
  const layers = depsLayers();
  need(layers).usedBy = ['applyProductSnapshot'];
  need(layers).exposedAs = 'pricing';
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`'applyProductSnapshot' no devuelve nada`)),
    errors.join('\n')
  );
});

test('exposedAs que choca con un campo de la entidad proyectada es error', () => {
  const layers = depsLayers();
  need(layers).exposedAs = 'total'; // Order.total ya existe
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`exposedAs 'total'`) && e.includes('ya declara un campo o relación')),
    errors.join('\n')
  );
});

// El aviso que da valor: es la misma clase de señal que la asimetría de proyección de
// `embed` —se ve cruzando dos declaraciones del diseño, sin ejecutar nada— y nombra la
// salida que el propio DSL ya ofrece.
test('exposedAs on-demand sobre un listado avisa del N+1 y nombra replicated', () => {
  const layers = depsLayers();
  layers['use-cases'].operations.listOrders = {
    description: 'Lista los pedidos del cliente.',
    kind: 'query',
    input: 'void',
    output: { entity: 'Order', list: true, paginated: true },
  };
  const spec = need(layers);
  spec.usedBy = ['listOrders'];
  spec.exposedAs = 'pricing';
  spec.strategy = 'on-demand';
  delete spec.replica;

  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) => w.includes("'listOrders' devuelve varios elementos") && w.includes("'replicated'")),
    warnings.join('\n')
  );
});

test('la misma salida de varios elementos con replicated no avisa', () => {
  const layers = depsLayers();
  layers['use-cases'].operations.listOrders = {
    description: 'Lista los pedidos del cliente.',
    kind: 'query',
    input: 'void',
    output: { entity: 'Order', list: true, paginated: true },
  };
  const spec = need(layers);
  spec.usedBy = ['listOrders'];
  spec.exposedAs = 'pricing';

  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  // Se mira el aviso concreto, no la lista entera: `listOrders` es una operación
  // auxiliar de este test y arrastra sus propios avisos (sin endpoint, sin pagination),
  // que no tienen nada que ver con lo que aquí se mide.
  assert.ok(
    !warnings.some((w) => w.includes('una llamada por elemento')),
    warnings.join('\n')
  );
});

// ─── Capa mail: el correo que el servicio emite ──────────────────────────────

const mailUseCases = (extra = {}) => ({
  operations: {
    requestNotification: {
      kind: 'command',
      input: { fields: { templateKey: { type: 'string', required: true } } },
      output: { fields: { notificationId: { type: 'uuid' } } },
      ...extra,
    },
  },
});

const mailLayer = (overrides = {}) => ({
  delivery: { transport: 'smtp', parts: ['html', 'text'] },
  sentBy: ['requestNotification'],
  sender: { source: 'data', fallback: 'no-reply@ejemplo.com' },
  templating: { source: 'data', declaredVariables: true },
  ...overrides,
});

// La operación que manda correo declara idempotencia: sin ella salta el aviso propio
// del correo, que es legítimo pero ajeno a lo que cada fixture mide. Y la idempotencia
// por cabecera exige endpoint HTTP que la reciba, de ahí la capa api que la acompaña.
const guarded = { idempotency: { keyFrom: 'header', scope: 'client' } };
const mailApi = { endpoints: { requestNotification: { method: 'POST', path: '/notifications', successStatus: 202 } } };

test('capa mail bien formada no produce errores ni warnings', () => {
  const { errors, warnings } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases(guarded),
    api: mailApi,
    security: securityLayer,
    mail: mailLayer(),
  });
  assert.deepEqual(errors, []);
  // Solo se afirma sobre los avisos DE LA CAPA: los canónicos de idempotencia son de
  // otro asunto y tienen sus propios tests; colarlos aquí ataría este test a ellos.
  assert.deepEqual(warnings.filter((w) => w.startsWith('mail:')), []);
});

test('mail: sentBy que nombra una operación inexistente es error', () => {
  // Es el único enlace del DSL entre un caso de uso y la salida por correo: si apunta
  // al vacío, el generador no encuentra dónde inyectar el envío y no lo genera en
  // ninguna parte, sin que nada lo diga.
  const { errors } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases(guarded),
    api: mailApi,
    mail: mailLayer({ sentBy: ['sendSomethingElse'] }),
  });
  assert.ok(errors.some((e) => e.includes("mail: sentBy: la operación 'sendSomethingElse' no existe")), errors.join(' | '));
});

test('mail: operación que manda correo sin guarda de repetición es aviso', () => {
  // Un correo que sale no lo deshace ninguna transacción: si la operación se repite,
  // el destinatario recibe el mensaje dos veces.
  const { errors, warnings } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases(),
    mail: mailLayer(),
  });
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) => w.includes("la operación 'requestNotification' manda correo y no declara 'idempotency'")),
    warnings.join(' | ')
  );
});

test('mail: remitente por dato sin fallback es aviso', () => {
  const { warnings } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases(guarded),
    api: mailApi,
    mail: mailLayer({ sender: { source: 'data' } }),
  });
  assert.ok(warnings.some((w) => w.includes("mail: sender: es 'data' y no declara 'fallback'")), warnings.join(' | '));
});

test('mail: html sin alternativa textual es aviso', () => {
  // No falla en ninguna prueba: se ve en la carpeta de spam de quien lo recibe.
  const { warnings } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases(guarded),
    api: mailApi,
    mail: mailLayer({ delivery: { transport: 'smtp', parts: ['html'] } }),
  });
  assert.ok(warnings.some((w) => w.includes("delivery.parts: declara 'html' sin 'text'")), warnings.join(' | '));
});

test('mail: plantillas por dato sin variables declaradas es aviso', () => {
  const { warnings } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases(guarded),
    api: mailApi,
    mail: mailLayer({ templating: { source: 'data' } }),
  });
  assert.ok(warnings.some((w) => w.includes("templating: el cuerpo es 'data' y no declara 'declaredVariables'")), warnings.join(' | '));
});

// ─── identity: de dónde sale el inquilino cuando no hay token ────────────────

const identityLayers = (identity, extra = {}) => ({
  domain: baseDomain(),
  'use-cases': {
    operations: {
      acceptRequest: {
        kind: 'command',
        internal: true,
        input: { fields: { applicationKey: { type: 'string', required: true }, ref: { type: 'string', required: true } } },
        output: 'void',
      },
    },
  },
  messaging: {
    subscriptions: {
      WorkRequested: {
        source: 'any-registered-system',
        nature: 'request',
        contract: { envelope: 'keel' },
        payload: { ref: { type: 'string', required: true } },
        triggers: 'acceptRequest',
        identity,
        ...extra,
      },
    },
  },
});

const sourceIdentity = {
  field: 'applicationKey',
  from: { location: 'field', name: 'metadata.source' },
  trustedPublishers: 'El broker autentica a los emisores y todos son sistemas propios.',
  onUnresolved: 'discard',
};

test('identity resuelve el campo del input: no se reclama como campo que falta del payload', () => {
  // Sin esto, la regla de «campo requerido que no llega en el payload» marcaría en rojo
  // justo el campo que la identidad rellena — que es todo el propósito del mecanismo.
  const { errors } = run(identityLayers(sourceIdentity));
  assert.deepEqual(errors, []);
});

test('identity que nombra un campo inexistente en el input es error', () => {
  const { errors } = run(identityLayers({ ...sourceIdentity, field: 'tenantKey' }));
  assert.ok(
    errors.some((e) => e.includes("identity.field: la operación 'acceptRequest' no declara 'tenantKey'")),
    errors.join(' | ')
  );
});

test('el mismo campo en identity y en input es error: dos versiones de la verdad', () => {
  // El dato de identidad viaja por un solo camino, o una de las dos deja de validarse.
  const { errors } = run(identityLayers(sourceIdentity, { input: { applicationKey: 'ref' } }));
  assert.ok(
    errors.some((e) => e.includes("se resuelve además en 'input'")),
    errors.join(' | ')
  );
});

test('identity sobre metadata.* con envelope none es error: no hay envoltura de la que sacarla', () => {
  const layers = identityLayers(sourceIdentity);
  layers.messaging.subscriptions.WorkRequested.contract = { envelope: 'none' };
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes("contract.envelope es 'none'")),
    errors.join(' | ')
  );
});

// ---------------------------------------------------------------------------
// Huecos que el diseño promete en prosa y ninguna declaración respalda. Los tres
// salieron de la misma corrida: un diseño que validaba «✔ Servicio válido» y del
// que la generación destapó siete huecos horas después. Los tres son AVISO, no
// error: la decisión sigue siendo del diseño, lo que no puede es quedar sin tomar.
// ---------------------------------------------------------------------------

const scopedLayers = () => ({
  domain: { entities: { Product: entity() }, aggregates: {} },
  'use-cases': {
    operations: {
      getProduct: {
        description: 'Consulta un producto.',
        kind: 'query',
        input: { fields: { id: { type: 'uuid', required: true } } },
        output: { entity: 'Product' },
        errors: [{ code: 'PRODUCT_FORBIDDEN', when: 'El producto no está en su alcance.', http: 403 }],
      },
    },
  },
  api: { endpoints: { getProduct: { method: 'GET', path: '/products/{id}' } } },
  security: {
    authentication: { protocol: 'oidc', tokenLocation: 'header' },
    roles: { operator: { description: 'Opera el catálogo.' } },
    permissions: { 'product:read': { description: 'Leer productos.' } },
    roleGrants: { operator: ['product:read'] },
    access: { default: { level: 'required', roles: ['operator'], permissions: ['product:read'] } },
  },
});

test('un 403 que solo pueden producir roles globales levanta la obligación del alcance', () => {
  // Fue aviso mientras el DSL no tuvo dónde declarar la acotación. Ahora que la tiene, es una
  // obligación — y de las que no se pueden aceptar: por omisión, todo el mundo alcanza todo.
  const { errors, obligations } = run(scopedLayers());
  assert.deepEqual(errors, []);
  assert.ok(
    obligations.some(
      (item) =>
        item.id === 'OBL-RESOURCE-SCOPE' &&
        item.message.includes("el error 'PRODUCT_FORBIDDEN' (403)") &&
        item.message.includes('son globales')
    ),
    JSON.stringify(obligations)
  );
});

test('sin ningún 403 declarado no se dice nada del alcance', () => {
  const layers = scopedLayers();
  layers['use-cases'].operations.getProduct.errors = [
    { code: 'PRODUCT_NOT_FOUND', when: 'No existe.', http: 404 },
  ];
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('son globales')), warnings.join('\n'));
});

// El alcance por recurso (DSL 2.11) es la respuesta que ese aviso llevaba pidiendo sin que el
// DSL tuviera dónde darla. Mientras no existió, el aviso solo se podía aceptar a sabiendas —y
// un aviso que solo se puede ignorar deja de ser un aviso.

const withScoping = (extra = {}) => {
  const layers = scopedLayers();
  layers.security.authentication.scoping = {
    claim: 'tenants',
    over: 'Product.id',
    error: 'PRODUCT_FORBIDDEN',
    ...extra
  };
  return layers;
};

// `callerIdentity` (DSL 2.13): el hermano de `subscriptions.identity` para la puerta HTTP.

const withCallerIdentity = (extra = {}) => {
  const layers = scopedLayers();
  layers.security.access.rules = { getProduct: { level: 'service', scopes: ['product:read'] } };
  layers.security.serviceClients = { billing: { scopes: ['product:read'] } };
  layers.security.authentication.serviceAuth = { protocol: 'client-credentials' };
  layers.security.authentication.callerIdentity = {
    field: 'id',
    from: { source: 'serviceClient' },
    ...extra
  };
  return layers;
};

test('el campo de la identidad tiene que estar en el input de la operación de servicio', () => {
  // Si no está, la identidad resuelta no tiene dónde aterrizar y el mecanismo no hace nada.
  const layers = withCallerIdentity({ field: 'noExiste' });
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes(`callerIdentity.field: 'noExiste' no es un campo del input de ninguna operación`)),
    errors.join('\n')
  );
});

test('from serviceClient exige que el diseño declare alguno', () => {
  const layers = withCallerIdentity();
  delete layers.security.serviceClients;
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes('no declara ningún serviceClient')),
    errors.join('\n')
  );
});

// ─── `resolvedBy`: una credencial o varias ───────────────────────────────────
//
// Por defecto la correspondencia credencial↔recurso es 1:1, y el schema lo dice: la entrada de
// `serviceClients` ES el identificador del recurso. Cuando no lo es, la relación vivía solo en la
// `description` de un campo del dominio — prosa, no estructura—, así que el generador emitía la
// búsqueda por la clave natural y toda credencial que no coincidiera con ella acababa en un 403
// en el camino feliz. Costó nueve escenarios y cinco clases enteras en una corrida.

test('resolvedBy tiene que apuntar a una entidad y un campo que existan', () => {
  const sinEntidad = withCallerIdentity();
  sinEntidad.security.authentication.callerIdentity.from.resolvedBy = 'NoExiste.credenciales';
  assert.ok(
    run(sinEntidad).errors.some((e) => e.includes("la entidad 'NoExiste' no existe en domain")),
    run(sinEntidad).errors.join('\n')
  );

  const sinCampo = withCallerIdentity();
  sinCampo.security.authentication.callerIdentity.from.resolvedBy = 'Product.noExiste';
  assert.ok(
    run(sinCampo).errors.some((e) => e.includes("no declara el campo 'noExiste'")),
    run(sinCampo).errors.join('\n')
  );
});

test('y ese campo tiene que ser una LISTA', () => {
  // Es la mitad que distingue lo que resolvedBy declara. Sobre un escalar esto es la
  // correspondencia 1:1 escrita de otra manera —la de por defecto, que no hace falta declarar—, y
  // aceptarlo haría que el generador emitiera una búsqueda por colección sobre algo que no lo es.
  const layers = withCallerIdentity();
  // Un campo escalar de verdad: apuntar a uno que no existe daría el OTRO error y este caso
  // pasaría sin haber mirado nunca si es lista.
  layers.domain.entities.Product.fields.sku = { type: 'string' };
  layers.security.authentication.callerIdentity.from.resolvedBy = 'Product.sku';
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes('no es una lista')),
    errors.join('\n')
  );
});

test('declarado bien, no dice nada', () => {
  // La otra dirección: sin ella, un validador que rechazara SIEMPRE pasaría los dos casos de
  // arriba con nota.
  const layers = withCallerIdentity();
  layers.domain.entities.Product.fields.credentialKeys = { type: 'string', list: true };
  layers.security.authentication.callerIdentity.from.resolvedBy = 'Product.credentialKeys';
  const { errors } = run(layers);
  assert.deepEqual(
    errors.filter((e) => e.includes('resolvedBy')),
    [],
    errors.join('\n')
  );
});

test('las dos puertas tienen que dejar la identidad en el MISMO campo', () => {
  // Es la regla que más rinde de las tres, y ninguna otra la cubría: con dos campos el servicio
  // tiene dos verdades sobre quién pide el trabajo y la operación decide con una u otra según por
  // dónde entre — que es exactamente cómo se acaba reconciliando dos campos a mano.
  //
  // Se parte de compLayers, que sí tiene capa messaging con suscripciones: sobre un diseño sin
  // ella la regla no tendría con qué contrastar y el test saldría verde sin mirar nada.
  const layers = compLayers();
  layers.security = {
    authentication: {
      protocol: 'oidc',
      serviceAuth: { protocol: 'client-credentials' },
      callerIdentity: { field: 'productId', from: { source: 'serviceClient' } }
    },
    serviceClients: { billing: {} },
    access: { default: { level: 'required' } }
  };
  for (const sub of Object.values(layers.messaging.subscriptions)) {
    sub.identity = { field: 'otroCampo', from: { location: 'header', name: 'user_id' }, onUnresolved: 'discard' };
  }
  const { errors } = run(layers);
  assert.ok(
    errors.some((e) => e.includes('la misma identidad aterriza en dos campos distintos')),
    errors.join('\n')
  );
});

test('declarar el alcance por recurso cierra el aviso del 403', () => {
  const { errors, warnings } = run(withScoping());
  assert.deepEqual(errors, []);
  assert.ok(!warnings.some((w) => w.includes('son globales')), warnings.join('\n'));
});

test('el alcance solo cubre SU error: otro 403 sigue avisando', () => {
  // Declarar el alcance no es una amnistía para cualquier 403. Uno distinto sigue sin tener
  // quien lo produzca, y taparlo aquí sería peor que el aviso original.
  const layers = withScoping();
  layers['use-cases'].operations.getProduct.errors.push({
    code: 'PRODUCT_LOCKED',
    when: 'Otro motivo de prohibición.',
    http: 403
  });
  const { obligations } = run(layers);
  assert.ok(
    obligations.some(
      (item) => item.id === 'OBL-RESOURCE-SCOPE' && item.message.includes("el error 'PRODUCT_LOCKED' (403)")
    ),
    JSON.stringify(obligations)
  );
});

test('el alcance sobre una entidad o un campo que no existen es error', () => {
  assert.ok(
    run(withScoping({ over: 'Ghost.code' })).errors.some((e) => e.includes("la entidad 'Ghost' no existe")),
    'entidad inexistente'
  );
  assert.ok(
    run(withScoping({ over: 'Product.ghost' })).errors.some((e) => e.includes("no declara el campo 'ghost'")),
    'campo inexistente'
  );
});

test('exentar un rol que no está en el catálogo es error', () => {
  const { errors } = run(withScoping({ exemptRoles: ['fantasma'] }));
  assert.ok(errors.some((e) => e.includes("el rol 'fantasma' no está")), errors.join('\n'));
});

test('declarar el alcance sin declarar su error es error', () => {
  // El alcance nombra el code; su status y su descripción viven en `errors`. Sin eso el 403
  // queda prometido y sin contrato, que es justo el hueco que este primitivo cierra.
  const { errors } = run(withScoping({ error: 'NUNCA_DECLARADO' }));
  assert.ok(errors.some((e) => e.includes("'NUNCA_DECLARADO' no lo declara ninguna operación")), errors.join('\n'));
});

test("un 403 sobre level 'service' no se avisa: ahí el que llama ES el alcance", () => {
  // La identidad de un cliente máquina es por cliente, no global: acotar a «los
  // recursos de quien llama» es producible sin declarar ningún claim extra.
  const layers = scopedLayers();
  layers.api.defaultAudience = 'services';
  layers.security.authentication.serviceAuth = { protocol: 'client-credentials' };
  layers.security.access.default = { level: 'service', scopes: ['product:read'] };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('son globales')), warnings.join('\n'));
});

test('un escenario que nombra un serviceClient que el diseño no declara es aviso', () => {
  const layers = scopedLayers();
  layers.api.defaultAudience = 'services';
  layers.security.authentication.serviceAuth = { protocol: 'client-credentials' };
  layers.security.access.default = { level: 'service', scopes: ['product:read'] };
  layers.security.serviceClients = { 'billing-service': { description: 'Factura.', scopes: ['product:read'] } };
  const scenarios = scenarioDoc(`### FL-PRD-001: consulta con credencial de máquina
**Given**: existe un producto. El solicitante presenta un token del \`serviceClient\` **\`shipping\`**.
**When**: GET /products/{id}.
**Then**: 200.`);
  const { warnings } = checkCrossRefs({ layers, scenarios });
  assert.ok(
    warnings.some((w) => w.includes("'shipping'") && w.includes('serviceClients no declara')),
    warnings.join('\n')
  );
});

test('el mismo escenario con el cliente declarado no dice nada', () => {
  const layers = scopedLayers();
  layers.api.defaultAudience = 'services';
  layers.security.authentication.serviceAuth = { protocol: 'client-credentials' };
  layers.security.access.default = { level: 'service', scopes: ['product:read'] };
  layers.security.serviceClients = { shipping: { description: 'Envía.', scopes: ['product:read'] } };
  const scenarios = scenarioDoc(`### FL-PRD-001: consulta con credencial de máquina
**Given**: el solicitante presenta un token del \`serviceClient\` **\`shipping\`**.
**When**: GET /products/{id}.
**Then**: 200.`);
  const { warnings } = checkCrossRefs({ layers, scenarios });
  assert.ok(!warnings.some((w) => w.includes('serviceClients no declara')), warnings.join('\n'));
});

test('un rol que los escenarios nombran y security no declara es aviso', () => {
  const scenarios = scenarioDoc(`### FL-PRD-001: alta
**Given**: el solicitante tiene rol \`auditor\`.
**When**: GET /products/{id}.
**Then**: 200.`);
  const { warnings } = checkCrossRefs({ layers: scopedLayers(), scenarios });
  assert.ok(
    warnings.some((w) => w.includes("'auditor'") && w.includes('roles no declara')),
    warnings.join('\n')
  );
});

test('un barrido sin puerta y sin efecto declarado es aviso', () => {
  const layers = scopedLayers();
  layers['use-cases'].operations.purgeOldProducts = {
    description: 'Borra los datos personales de los productos viejos.',
    kind: 'command',
    input: 'void',
    output: 'void',
    schedule: { cron: '0 3 * * *' },
  };
  const { errors, warnings } = run(layers);
  assert.deepEqual(errors, []);
  assert.ok(
    warnings.some((w) => w.includes('purgeOldProducts') && w.includes('no declara transitions ni emits')),
    warnings.join('\n')
  );
});

test('un barrido cuyo efecto SÍ está declarado no se avisa: el escenario se escribe contra el efecto', () => {
  // Es la asimetría del documento de escenarios: el disparador no se alcanza en los
  // dos casos, pero aquí hay algo que cambia ahí fuera contra lo que afirmar.
  const layers = scopedLayers();
  layers.domain.entities.Product = entity({ status: { type: 'enum', values: ['queued', 'sent'] } });
  layers.domain.entities.Product.lifecycle = { field: 'status', transitions: { queued: ['sent'], sent: [] } };
  layers['use-cases'].operations.dispatchQueued = {
    description: 'Despacha los productos encolados.',
    kind: 'command',
    input: 'void',
    output: 'void',
    schedule: { cron: '* * * * *' },
    transitions: [{ entity: 'Product', from: ['queued'], to: 'sent' }],
  };
  const { warnings } = run(layers);
  assert.ok(!warnings.some((w) => w.includes('no declara transitions ni emits')), warnings.join('\n'));
});

// ─── OBL-ENTITY-UNREACHABLE ──────────────────────────────────────────────────
//
// La obligación que salió de la corrida de `notification-mailer`: `Application` era una raíz
// de agregado persistida, precondición en prosa de casi todo el servicio, y NINGUNA operación
// la nombraba. El diseño era mecánicamente válido —no hay referencia rota, porque la
// referencia que falta no existe— y se llevó por delante 16 de 19 escenarios, con un agente
// derivándola de un claim del JWT por no tener ninguna salida mejor.

const unreachableLayers = ({ withCreator = false } = {}) => ({
  domain: {
    entities: {
      Application: entity({ key: { type: 'string', required: true } }),
      Note: entity({ text: { type: 'string' } })
    },
    aggregates: { Application: { root: 'Application' }, Note: { root: 'Note' } }
  },
  'use-cases': {
    operations: {
      addNote: {
        description: 'Registra una nota.',
        kind: 'command',
        input: { fields: { text: { type: 'string', required: true } } },
        output: { entity: 'Note' }
      },
      ...(withCreator
        ? {
            registerApplication: {
              description: 'Da de alta un sistema consumidor.',
              kind: 'command',
              input: { fields: { key: { type: 'string', required: true } } },
              output: { entity: 'Application' }
            }
          }
        : {})
    }
  },
  persistence: { entities: { Application: {}, Note: {} } }
});

test('una raíz de agregado que ninguna operación nombra abre una obligación', () => {
  const { errors, obligations } = run(unreachableLayers());

  // No es un error de referencias: el diseño es coherente, y ese es justo el problema.
  assert.deepEqual(errors, []);
  const found = obligations.filter((o) => o.id === 'OBL-ENTITY-UNREACHABLE');
  assert.equal(found.length, 1, JSON.stringify(obligations));
  assert.equal(found[0].scope, 'domain');
  assert.match(found[0].message, /'Application'/);
  // El mensaje tiene que decir la consecuencia, no solo el hecho: es lo que separa cerrarla
  // de exentarla sin leer.
  assert.match(found[0].message, /nada del servicio puede crearla/);
});

test('y no la abre en cuanto alguna operación la nombra', () => {
  const { obligations } = run(unreachableLayers({ withCreator: true }));
  assert.deepEqual(obligations.filter((o) => o.id === 'OBL-ENTITY-UNREACHABLE'), []);
});

test('una entidad HIJA del agregado no la abre: se crea por su raíz', () => {
  // `OrderLine` no es raíz, así que nadie espera una operación que la produzca por su cuenta.
  const layers = {
    domain: baseDomain(),
    'use-cases': {
      operations: {
        placeOrder: {
          description: 'Crea un pedido.',
          kind: 'command',
          input: { fields: { ref: { type: 'string' } } },
          output: { entity: 'Order' }
        },
        openCatalog: {
          description: 'Abre un catálogo.',
          kind: 'command',
          input: { fields: { name: { type: 'string' } } },
          output: { entity: 'Catalog' }
        }
      }
    },
    persistence: { entities: { Order: {}, Catalog: {} }, consistency: { transactionalBoundary: 'per-aggregate' } }
  };
  assert.deepEqual(run(layers).obligations.filter((o) => o.id === 'OBL-ENTITY-UNREACHABLE'), []);
});

test('sin capa persistence no se abre: lo que no se guarda no hace falta crearlo', () => {
  const layers = unreachableLayers();
  delete layers.persistence;
  assert.deepEqual(run(layers).obligations.filter((o) => o.id === 'OBL-ENTITY-UNREACHABLE'), []);
});

test('una transición basta para considerarla alcanzada', () => {
  // No hace falta que la CREE: basta con que el diseño la nombre. El criterio es conservador a
  // propósito — con algo más fino habría que decidir qué cuenta como «crear», y una obligación
  // con falsos positivos enseña a exentar sin leer.
  const layers = unreachableLayers();
  layers['use-cases'].operations.deactivate = {
    description: 'Da de baja el sistema.',
    kind: 'command',
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: 'void',
    transitions: [{ entity: 'Application', from: ['active'], to: 'inactive' }]
  };
  assert.deepEqual(run(layers).obligations.filter((o) => o.id === 'OBL-ENTITY-UNREACHABLE'), []);
});

// ─── El VALOR de la condición de un índice, no solo su campo ─────────────────
//
// La puerta gemela de un fallo silencioso que costó una corrida. `indexes.when` ya
// comprobaba que el campo existiera, pero no que el valor fuera suyo: un `equals: activo`
// sobre un enum `[draft, active, retired]` produce un índice que se crea sin error y no casa
// con ninguna fila, así que la unicidad condicionada que el diseño declaró no la sostiene
// nadie. Y es más difícil de ver que un campo inexistente, porque el nombre del campo está
// bien. Es error y no aviso: es una incoherencia entre dos capas del mismo diseño.

const withConditionalIndex = (equals) => ({
  domain: {
    types: { TemplateStatus: { values: ['draft', 'active', 'retired'] } },
    entities: {
      Template: entity({ status: { type: 'TemplateStatus', required: true }, key: { type: 'string' } })
    },
    aggregates: { Template: { root: 'Template', entities: [] } }
  },
  'use-cases': {},
  persistence: {
    entities: {
      Template: { persisted: true, indexes: [{ fields: ['key'], unique: true, when: { field: 'status', equals } }] }
    }
  }
});

test('indexes.when: un valor que no está en el enum del campo es error', () => {
  const { errors } = run(withConditionalIndex('activo'));
  const error = errors.find((e) => e.includes('indexes.when'));

  assert.ok(error, `esperaba error por el valor fuera del enum: ${errors.join(' | ')}`);
  // El mensaje enumera los valores reales: sin ellos hay que ir a buscarlos al dominio.
  assert.match(error, /draft, active, retired/);
  // Y dice la consecuencia, que es lo que hace entender por qué importa.
  assert.match(error, /no casaría con ninguna fila/);
});

test('indexes.when: el valor correcto no produce nada', () => {
  const { errors } = run(withConditionalIndex('active'));
  assert.deepEqual(errors.filter((e) => e.includes('indexes.when')), []);
});

test('indexes.when: sobre un campo que no es enum no se comprueba el valor', () => {
  // Un booleano o un número no tienen lista de valores contra la que contrastar, y exigir
  // una convertiría la guarda en un obstáculo para condiciones perfectamente válidas.
  const layers = {
    domain: {
      entities: { Template: entity({ archived: { type: 'boolean' }, key: { type: 'string' } }) },
      aggregates: { Template: { root: 'Template', entities: [] } }
    },
    'use-cases': {},
    persistence: {
      entities: {
        Template: {
          persisted: true,
          indexes: [{ fields: ['key'], unique: true, when: { field: 'archived', equals: false } }]
        }
      }
    }
  };

  assert.deepEqual(run(layers).errors.filter((e) => e.includes('indexes.when')), []);
});

// ---------------------------------------------------------------------------
// El escenario de CLÚSTER de un barrido. `@Scheduled` es «una vez por instancia»,
// así que con N réplicas las N se llevan las mismas filas si el barrido lee en vez
// de reclamar. El gate del generador mira la FORMA del reclamo; esto mira que
// alguien lo haya ejercitado con dos instancias vivas, que es lo único que
// distingue reclamar de leer — con una sola réplica dan el mismo resultado.
// ---------------------------------------------------------------------------

const BARRIDO_CLUSTER = `### FL-CLU-001: dos réplicas no cancelan el mismo encargo dos veces
**Given**: la segunda réplica arrancada y cinco retiradas por encima del umbral.
**When**: pasa un tick de reconcileWithdrawals, que corre en las dos réplicas.
**Then**: el registro recibió exactamente cinco cancelaciones, una por retirada.`;

test('un barrido que actúa y no se ejercita con dos instancias es aviso', () => {
  const { warnings } = checkCrossRefs({ layers: compLayers(), scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA) });
  assert.ok(
    warnings.some((w) => w.includes('operations.reconcileWithdrawals') && w.includes('DOS INSTANCIAS')),
    warnings.join(String.fromCharCode(10))
  );
});

test('con el escenario de clúster no se dice nada', () => {
  const { warnings } = checkCrossRefs({
    layers: compLayers(),
    scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA, BARRIDO_CLUSTER)
  });
  assert.ok(!warnings.some((w) => w.includes('DOS INSTANCIAS')), warnings.join(String.fromCharCode(10)));
});

// El falso verde del barrido vecino, que ya costó arreglar dos veces en el umbral del gate:
// un escenario de clúster que NO nombra la operación no puede valer por ella. Es además el
// caso real de la fixture stock-reservation, cuyo FL-CLU-002 decía «el barrido» y por eso
// hubo que nombrar la operación dentro del bloque en vez de aflojar la regla.
test('un escenario de clúster que no nombra la operación no la cubre', () => {
  const anonimo = BARRIDO_CLUSTER.replace('reconcileWithdrawals', 'el barrido');
  const { warnings } = checkCrossRefs({
    layers: compLayers(),
    scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA, anonimo)
  });
  assert.ok(warnings.some((w) => w.includes('DOS INSTANCIAS')), warnings.join(String.fromCharCode(10)));
});

// Dos cosas a la vez dentro de UN proceso no prueban nada del reparto entre réplicas, así que
// la señal de la carrera de idempotencia no puede valer aquí. Si valiera, cualquier diseño con
// una compensación bien cubierta dejaría su barrido sin exigir.
test('una doble entrega simultánea en un proceso no cuenta como clúster', () => {
  const simultaneoMismoProceso = `### FL-CLU-009: reconcileWithdrawals y una entrega a la vez
**When**: se entregan dos copias del mismo mensaje SIMULTÁNEAMENTE mientras corre reconcileWithdrawals.
**Then**: un solo efecto.`;
  const { warnings } = checkCrossRefs({
    layers: compLayers(),
    scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA, simultaneoMismoProceso)
  });
  assert.ok(warnings.some((w) => w.includes('DOS INSTANCIAS')), warnings.join(String.fromCharCode(10)));
});

// Un barrido que solo lee no reparte nada, y una purga es idempotente por forma: borrar lo
// caducado dos veces es borrarlo una. Exigirles el escenario sería ruido, y el ruido enseña a
// ignorar el aviso.
test('un schedule que no actúa sobre lo que encuentra no lo necesita', () => {
  const layers = compLayers();
  layers['use-cases'].operations.purgeExpiredDrafts = {
    description: 'Borra los borradores caducados.',
    kind: 'command',
    internal: true,
    input: 'void',
    output: 'void',
    schedule: { cron: '0 0 4 * * *' }
  };
  const { warnings } = checkCrossRefs({
    layers,
    scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA, BARRIDO_CLUSTER)
  });
  assert.ok(!warnings.some((w) => w.includes('purgeExpiredDrafts')), warnings.join(String.fromCharCode(10)));
});

// La frontera que la corrida `refunds-http` midió: el escenario de clúster solo se exige
// cuando el duplicado se PUEDE VER. Allí se escribieron los dos, se rompió el reclamo a
// propósito (`claim()` devolviendo siempre true, que deja intacta la forma que el gate mira)
// y los dos siguieron verdes — con check-idempotency.sh verde entero. La razón: su efecto es
// un evento publicado por el outbox, que va DENTRO de la transacción que mueve el estado, así
// que el guard del agregado y su @Version arbitran la fila y el perdedor hace rollback.
// Exigir ahí un escenario es exigir uno que no puede ponerse rojo.
const barridoQuePublica = () => {
  const layers = compLayers();
  // El barrido deja de encargar la inscripción por HTTP y pasa a mover la fila él mismo.
  layers.dependencies.dependencies.compliance.activations.recordWithdrawal.triggeredBy = ['retireProduct'];
  layers['use-cases'].operations.reconcileWithdrawals.transitions = [
    { entity: 'Product', from: ['retired'], to: 'active' }
  ];
  return layers;
};

test('un barrido cuyo efecto no sale de la transacción no necesita escenario de clúster', () => {
  const { warnings } = checkCrossRefs({
    layers: barridoQuePublica(),
    scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA)
  });
  assert.ok(!warnings.some((w) => w.includes('DOS INSTANCIAS')), warnings.join(String.fromCharCode(10)));
});

// Y la excepción que devuelve el caso al primer grupo: sin bloqueo optimista nadie arbitra la
// fila, así que las dos réplicas commitean su efecto y el duplicado vuelve a ser observable.
test('sin bloqueo optimista, el mismo barrido sí lo necesita', () => {
  const layers = barridoQuePublica();
  layers.persistence = { ...(layers.persistence ?? {}), consistency: { optimisticLocking: 'none' } };
  const { warnings } = checkCrossRefs({ layers, scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA) });
  assert.ok(
    warnings.some((w) => w.includes('operations.reconcileWithdrawals') && w.includes('DOS INSTANCIAS')),
    warnings.join(String.fromCharCode(10))
  );
});

// Con 'declared' la política no basta: lo que arbitra es que ESA raíz nombre el campo.
test("con optimisticLocking 'declared' decide si la raíz declara lockVersion", () => {
  const sinCampo = barridoQuePublica();
  sinCampo.persistence = { ...(sinCampo.persistence ?? {}), consistency: { optimisticLocking: 'declared' } };
  assert.ok(
    checkCrossRefs({ layers: sinCampo, scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA) }).warnings.some((w) =>
      w.includes('DOS INSTANCIAS')
    )
  );

  const conCampo = barridoQuePublica();
  conCampo.persistence = { ...(conCampo.persistence ?? {}), consistency: { optimisticLocking: 'declared' } };
  conCampo.domain.entities.Product.fields.lockVersion = { type: 'integer' };
  assert.ok(
    !checkCrossRefs({ layers: conCampo, scenarios: scenarioDoc(EFECTO, REENTREGA, SIMULTANEA) }).warnings.some((w) =>
      w.includes('DOS INSTANCIAS')
    )
  );
});

// ---------------------------------------------------------------------------
// La identidad del llamante con clientes máquina. El mecanismo (`callerIdentity`)
// existía entero —build le pone @JsonIgnore al campo y lo estampa el controller
// desde la credencial— y NINGÚN diseño lo había declarado nunca: nueve con
// `serviceAuth`, cero con `callerIdentity`. Nadie lo pedía.
// ---------------------------------------------------------------------------

const conClientesMaquina = (security = {}, operations = null) => ({
  domain: {
    entities: { Doc: entity({ owner: { type: 'string', required: true } }) },
    aggregates: { Doc: { root: 'Doc', entities: [] } }
  },
  'use-cases': {
    operations: operations ?? {
      submitDoc: {
        description: 'Registra un documento del sistema que llama.',
        kind: 'command',
        input: { fields: { owner: { type: 'string', required: true }, title: { type: 'string', required: true } } },
        output: { entity: 'Doc' }
      }
    }
  },
  security: {
    authentication: {
      protocol: 'oidc',
      serviceAuth: { protocol: 'client-credentials' },
      ...security
    },
    permissions: { 'doc:write': { description: 'Escribir documentos.' } },
    serviceClients: { 'orders-service': { description: 'Pedidos.', scopes: ['doc:write'] } },
    access: { default: { level: 'service', scopes: ['doc:write'] } }
  }
});

test('con clientes máquina y sin callerIdentity se levanta la obligación', () => {
  const { obligations } = run(conClientesMaquina());
  assert.ok(
    obligations.some(
      (item) => item.id === 'OBL-CALLER-IDENTITY' && item.message.includes('submitDoc') && item.message.includes('cuerpo de la petición')
    ),
    JSON.stringify(obligations)
  );
});

test('declarar callerIdentity la cierra', () => {
  const { obligations } = run(
    conClientesMaquina({ callerIdentity: { field: 'owner', from: { source: 'serviceClient' } } })
  );
  assert.ok(!obligations.some((item) => item.id === 'OBL-CALLER-IDENTITY'), JSON.stringify(obligations));
});

// Sin entrada no hay campo que estampar, así que no hay decisión que tomar: un servicio de
// solo lectura no tiene dónde colarse una clave ajena.
test('sin operaciones con input.fields no se pide nada', () => {
  const { obligations } = run(
    conClientesMaquina({}, {
      listDocs: { description: 'Lista los documentos.', kind: 'query', input: 'void', output: { entity: 'Doc' } }
    })
  );
  assert.ok(!obligations.some((item) => item.id === 'OBL-CALLER-IDENTITY'), JSON.stringify(obligations));
});

// Sin clientes máquina la pregunta no aplica: la identidad de un USUARIO es otro eje, y el
// disparador tiene que ser el que el DSL declara, no una intuición.
test('sin serviceAuth no aplica', () => {
  const layers = conClientesMaquina();
  delete layers.security.authentication.serviceAuth;
  const { obligations } = run(layers);
  assert.ok(!obligations.some((item) => item.id === 'OBL-CALLER-IDENTITY'), JSON.stringify(obligations));
});

// ─── La guarda que nada puede observar (OBL-GUARD-UNOBSERVABLE) ──────────────
//
// Medido en la corrida `notification-mailer-mongo`: una operación de `sentBy` con estado EN
// VUELO y SIN puerta propia tiene su guarda por fila, pero quien impide el segundo efecto en
// cualquier escenario de caja negra es el reclamo de QUIEN LA LLAMA. Romper la guarda dejó la
// suite entera en verde; romper el reclamo del llamante dio tres correos al mismo destinatario.
//
// Las dos direcciones importan y por eso hay dos casos. Sin el segundo, un emisor que la
// levantara SIEMPRE pasaría el primero y convertiría la obligación en ruido — que es justo lo
// que hace que se acepten sin leer.

const enVuelo = {
  transitions: [
    { entity: 'Notification', from: ['queued'], to: 'sending' },
    { entity: 'Notification', from: ['sending'], to: 'sent' },
    { entity: 'Notification', from: ['sending'], to: 'failed' }
  ]
};

test('mail: la guarda de una operación SIN puerta propia no la mide ningún escenario', () => {
  const { obligations } = run({
    domain: baseDomain(),
    // Sin capa api: a `requestNotification` no la alcanza ningún endpoint, ni schedule, ni
    // suscripción. Solo la puede invocar otra operación del servicio.
    'use-cases': mailUseCases({ internal: true, ...enVuelo }),
    mail: mailLayer()
  });
  const raised = (obligations ?? []).find((o) => o.id === 'OBL-GUARD-UNOBSERVABLE');
  assert.ok(raised, `no se levantó: ${JSON.stringify(obligations)}`);
  assert.equal(raised.scope, 'mail.requestNotification');
  assert.match(raised.message, /el reclamo de QUIEN LA LLAMA/);
});

test('mail: y con puerta propia NO se levanta — el escenario sí puede llamarla', () => {
  // La misma silueta de guarda, con endpoint. Aquí un escenario puede invocar la operación dos
  // veces por HTTP, así que la guarda SÍ es lo que arbitra y sí se puede medir.
  const { obligations } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases({ ...guarded, ...enVuelo }),
    api: mailApi,
    security: securityLayer,
    mail: mailLayer()
  });
  assert.ok(
    !(obligations ?? []).some((o) => o.id === 'OBL-GUARD-UNOBSERVABLE'),
    `se levantó con endpoint: ${JSON.stringify(obligations)}`
  );
});

test('mail: sin estado EN VUELO tampoco — no hay guarda por fila que medir', () => {
  // Transiciones que no pasan por un estado intermedio: no hay marca que confirmar antes del
  // efecto, así que la obligación no aplica y levantarla sería ruido.
  const { obligations } = run({
    domain: baseDomain(),
    'use-cases': mailUseCases({
      internal: true,
      transitions: [{ entity: 'Notification', from: ['queued'], to: 'sent' }]
    }),
    mail: mailLayer()
  });
  assert.ok(
    !(obligations ?? []).some((o) => o.id === 'OBL-GUARD-UNOBSERVABLE'),
    `se levantó sin estado en vuelo: ${JSON.stringify(obligations)}`
  );
});


// ─── Las cotas del dominio y el input que no las hereda ───────────────────────
//
// `input: { entity: X }` hereda; `input: { fields: … }` no. Redeclarar un campo acotado sin su
// cota es legítimo —el input y el almacén son contratos distintos— pero era INVISIBLE: el DTO
// salía sin @Size y la violación se descubría como conflicto de integridad al escribir, con un
// code que no es el del diseño. Se reportó dos corridas seguidas antes de tener aviso.

const acotado = () => ({
  domain: {
    ...baseDomain(),
    entities: {
      ...baseDomain().entities,
      Template: entity({ subject: { type: 'string', required: true, constraints: { maxLength: 200 } } }),
    },
  },
  'use-cases': {
    operations: {
      registerTemplate: { kind: 'command', input: { fields: { subject: { type: 'string', required: true } } } },
    },
  },
});

test('un input que redeclara un campo acotado del dominio sin su cota avisa', () => {
  const { errors, warnings } = run(acotado());
  assert.deepEqual(errors, []);
  const aviso = warnings.find((w) => w.includes("registerTemplate.input.fields.subject"));
  assert.ok(aviso, warnings.join('\n'));
  // El mensaje tiene que decir DÓNDE está la cota y QUÉ se pierde: sin eso, el que lo lea no
  // sabe si declarar la cota o si el input acepta otra cosa a propósito.
  assert.ok(aviso.includes('Template.subject (maxLength)'), aviso);
  assert.ok(aviso.includes('NO hereda'), aviso);
});

test('y no avisa si el input declara la cota, ni si la lleva su value type', () => {
  // La otra dirección: sin ella, un aviso que se emitiera SIEMPRE pasaría el caso de arriba.
  const propia = acotado();
  propia['use-cases'].operations.registerTemplate.input.fields.subject.constraints = { maxLength: 200 };
  assert.deepEqual(
    run(propia).warnings.filter((w) => w.includes("input.fields.subject")),
    []
  );

  // Y por el tipo: un value type que ya acota es la cota declarada, escrita una sola vez.
  const porTipo = acotado();
  porTipo.domain.types = { Subject: { base: 'string', constraints: { maxLength: 200 } } };
  porTipo['use-cases'].operations.registerTemplate.input.fields.subject = { type: 'Subject', required: true };
  assert.deepEqual(
    run(porTipo).warnings.filter((w) => w.includes("input.fields.subject")),
    []
  );
});

test('un campo del input que el dominio no acota no dice nada', () => {
  // El aviso se enciende por la COTA, no por el nombre compartido: si la entidad no acota,
  // no hay nada que el input esté dejando caer.
  const layers = acotado();
  delete layers.domain.entities.Template.fields.subject.constraints;
  assert.deepEqual(
    run(layers).warnings.filter((w) => w.includes("input.fields.subject")),
    []
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Consistencia del modelo: las tres reglas que la checklist semántica de
// /keel-validate declaraba `(error)` y entregaba al juicio del agente. Bajan aquí
// porque la respuesta sale entera de los YAML: ninguna exige leer prosa.
//
// Cada una va con sus DOS direcciones. La positiva sola no distingue una regla que
// mira de una que dispara siempre.

test('una entidad sin ningún campo id: true es error', () => {
  const domain = baseDomain();
  delete domain.entities.Order.fields.id.id;
  const { errors } = run({ domain, 'use-cases': {} });
  assert.ok(errors.some((e) => e.includes('domain: Order.fields: ningún campo declara')));
});

test('una entidad con dos campos id: true es error, y los nombra', () => {
  const domain = baseDomain();
  domain.entities.Order.fields.reference = { type: 'string', id: true };
  const { errors } = run({ domain, 'use-cases': {} });
  const found = errors.find((e) => e.includes('domain: Order.fields: varios campos declaran'));
  assert.ok(found, 'no se emitió el error de identidad doble');
  assert.ok(found.includes('id, reference'), `el error no nombra los dos campos: ${found}`);
});

test('una entidad con un solo id no dice nada', () => {
  // La dirección negativa: baseDomain() es un diseño sano y ninguna de las dos ramas
  // puede dispararse sobre él.
  const { errors } = run({ domain: baseDomain(), 'use-cases': {} });
  assert.deepEqual(errors.filter((e) => e.includes('.fields: ningún campo declara') || e.includes('.fields: varios campos declaran')), []);
});

test('una query que publica eventos es error', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': { operations: { listOrders: { kind: 'query', emits: ['OrderListed'] } } },
    messaging: { publishing: { events: { OrderListed: { payload: {} } } } },
  };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('use-cases: listOrders.emits: una operación kind: query no publica eventos')));
});

test('un command que publica el mismo evento no dice nada', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': { operations: { placeOrder: { kind: 'command', emits: ['OrderListed'] } } },
    messaging: { publishing: { events: { OrderListed: { payload: {} } } } },
  };
  assert.deepEqual(run(layers).errors.filter((e) => e.includes('no publica eventos')), []);
});

test('un campo generated o computed en el input de una operación es error', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': {
      operations: {
        placeOrder: {
          kind: 'command',
          input: {
            fields: {
              total: { type: 'decimal', computed: 'sum(lines.amount)' },
              createdAt: { type: 'timestamp', generated: true },
              note: { type: 'string' },
            },
          },
        },
      },
    },
  };
  const { errors } = run(layers);
  assert.ok(errors.some((e) => e.includes('input.fields.total') && e.includes('se deriva de otros campos')));
  assert.ok(errors.some((e) => e.includes('input.fields.createdAt') && e.includes('lo asigna la infraestructura')));
  // Y el campo normal de al lado no se lleva nada por delante: sin este control, una
  // regla que marcara TODO el input pasaría las dos aserciones de arriba.
  assert.deepEqual(errors.filter((e) => e.includes('input.fields.note')), []);
});

// ─────────────────────────────────────────────────────────────────────────────
// Segunda tanda de la mecanización: lo que la checklist semántica pedía juzgar al
// agente capa por capa y sale entero de los YAML. Severidad la que la skill les daba
// (aviso): mecanizar cambia QUIÉN contesta, no el veredicto.

test('una llamada saliente sin timeoutMs avisa, y con él no', () => {
  const sin = run(httpLayers({ contract: 'GET /prices/{sku} -> { amount: decimal }', timeoutMs: undefined }));
  assert.ok(sin.warnings.some((w) => w.includes("no declara 'timeoutMs'")));

  const con = run(httpLayers({ contract: 'GET /prices/{sku} -> { amount: decimal }' }));
  assert.deepEqual(con.warnings.filter((w) => w.includes('timeoutMs')), []);
});

test('una suscripción sin onFailure avisa: el default lo pondría el broker', () => {
  const sin = contractLayers({ onFailure: undefined });
  assert.ok(
    run(sin).warnings.some((w) => w.includes("subscriptions.StockDepleted: no declara 'onFailure'")),
    'no se avisó de la suscripción sin política de fallo'
  );
  // Y con la política declarada, nada: la dirección que distingue mirar de avisar siempre.
  assert.deepEqual(run(contractLayers()).warnings.filter((w) => w.includes("no declara 'onFailure'")), []);
});

test('un formato con schema registrado sin schemaRef avisa', () => {
  const { warnings } = run(contractLayers({ contract: { envelope: 'none', format: 'avro' } }));
  assert.ok(warnings.some((w) => w.includes("formato 'avro' sin 'schemaRef'")));
  const conRef = run(contractLayers({ contract: { envelope: 'none', format: 'avro', schemaRef: 'stock.depleted-v1' } }));
  assert.deepEqual(conRef.warnings.filter((w) => w.includes('schemaRef')), []);
});

test('envelope keel sobre un canal externo avisa: esa envoltura la escribe un emisor Keel', () => {
  const { warnings } = run(contractLayers({ contract: { envelope: 'keel' } }));
  assert.ok(warnings.some((w) => w.includes("envelope: 'keel' sobre el canal externo")));
  // Sobre un canal propio, la envoltura Keel es exactamente lo que toca.
  const propio = run(contractLayers({ contract: { envelope: 'keel' } }, { external: false }));
  assert.deepEqual(propio.warnings.filter((w) => w.includes('sobre el canal externo')), []);
});

test('un rol que ninguna regla exige y un permiso que nadie concede se avisan por separado', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': { operations: { getOrder: { kind: 'query' } } },
    api: { endpoints: { getOrder: { method: 'GET', path: '/orders/{id}' } } },
    security: {
      authentication: { protocol: 'jwt' },
      roles: { admin: {}, auditor: {} },
      permissions: { 'orders:read': {}, 'orders:purge': {} },
      roleGrants: { admin: ['orders:read'] },
      access: { default: { level: 'authenticated' }, rules: { getOrder: { roles: ['admin'] } } },
    },
  };
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes('security: roles.auditor: ninguna regla de acceso lo exige')));
  assert.ok(warnings.some((w) => w.includes("security: permissions.orders:purge")));
  // Los que sí se usan no aparecen: sin este control, una regla que avisara de TODOS
  // pasaría las dos aserciones de arriba.
  assert.deepEqual(warnings.filter((w) => w.includes('roles.admin') || w.includes('permissions.orders:read')), []);
});

test('un rol que concede un permiso que alguna regla exige está en uso aunque ninguna regla lo nombre', () => {
  // La forma del control por permisos (asset-vault, 2026-09-28): las reglas piden permisos y
  // los roles los conceden. El que solo concede permisos que nadie exige sigue avisando.
  const layers = {
    domain: baseDomain(),
    'use-cases': { operations: { getOrder: { kind: 'query' } } },
    api: { endpoints: { getOrder: { method: 'GET', path: '/orders/{id}' } } },
    security: {
      authentication: { protocol: 'jwt' },
      roles: { reader: {}, archivist: {} },
      permissions: { 'orders:read': {}, 'orders:archive': {} },
      roleGrants: { reader: ['orders:read'], archivist: ['orders:archive'] },
      access: { default: { level: 'authenticated' }, rules: { getOrder: { permissions: ['orders:read'] } } },
    },
  };
  const { warnings } = run(layers);
  assert.deepEqual(warnings.filter((w) => w.includes('roles.reader')), []);
  assert.ok(warnings.some((w) => w.includes('security: roles.archivist: ninguna regla de acceso lo exige')));
});

test('una escritura con level public avisa; una lectura pública no', () => {
  const build = (kind) => ({
    domain: baseDomain(),
    'use-cases': { operations: { doThing: { kind } } },
    api: { endpoints: { doThing: { method: kind === 'query' ? 'GET' : 'POST', path: '/things' } } },
    security: {
      authentication: { protocol: 'jwt' },
      access: { default: { level: 'authenticated' }, rules: { doThing: { level: 'public' } } },
    },
  });
  assert.ok(run(build('command')).warnings.some((w) => w.includes('es una escritura con level: public')));
  assert.deepEqual(run(build('query')).warnings.filter((w) => w.includes('level: public')), []);
});

test('una raíz de agregado que persistence no menciona avisa; una entidad interna no', () => {
  // La distinción es la que define un agregado: la hija se persiste con su raíz, así
  // que su ausencia aquí no es un hueco. Sin esta excepción el aviso sonaría en todos
  // los diseños que usan agregados bien.
  const layers = {
    domain: baseDomain(),
    'use-cases': {},
    persistence: { default: { model: 'relational' }, entities: { Order: {} } },
  };
  const { warnings } = run(layers);
  assert.ok(warnings.some((w) => w.includes("la entidad 'Catalog' de domain no aparece")));
  assert.deepEqual(warnings.filter((w) => w.includes("'OrderLine'") || w.includes("'Product'")), []);
});

test('un bucket sin maxSizeMb avisa', () => {
  const layers = {
    domain: domainWithFile(),
    'use-cases': {},
    storage: { buckets: { productImages: { allowedContentTypes: ['image/png'], signedUrlTtlSeconds: 900 } } },
  };
  assert.ok(run(layers).warnings.some((w) => w.includes("buckets.productImages: no declara 'maxSizeMb'")));
});

// ─────────────────────────────────────────────────────────────────────────────
// Tercera tanda: las de domain y use-cases, que son las de más criterio. Todas salen
// de los YAML — lo que las hacía parecer semánticas era que había que cruzar DOS capas
// (el agregado y la transición, la entidad y su proyección), no que hiciera falta leer.

test('una colección hacia la raíz de otro agregado avisa: es composición encubierta', () => {
  const domain = baseDomain();
  domain.entities.Catalog.relations.orders = { entity: 'Order', cardinality: 'one-to-many' };
  const { warnings } = run({ domain, 'use-cases': {} });
  assert.ok(warnings.some((w) => w.includes('es una colección') && w.includes("raíz de OTRO agregado")));
  // Dentro del mismo agregado, una colección es exactamente lo que toca.
  assert.deepEqual(run({ domain: baseDomain(), 'use-cases': {} }).warnings.filter((w) => w.includes('OTRO agregado')), []);
});

test('una entidad interna con lifecycle propio avisa; la raíz con el suyo no', () => {
  const domain = baseDomain();
  domain.entities.OrderLine.fields.status = { type: 'enum', values: ['open', 'closed'] };
  domain.entities.OrderLine.lifecycle = { field: 'status', transitions: { open: ['closed'] } };
  const { warnings } = run({ domain, 'use-cases': {} });
  assert.ok(warnings.some((w) => w.includes('OrderLine.lifecycle') && w.includes('entidad interna del agregado')));

  const conRaiz = baseDomain();
  conRaiz.entities.Order.fields.status = { type: 'enum', values: ['open', 'closed'] };
  conRaiz.entities.Order.lifecycle = { field: 'status', transitions: { open: ['closed'] } };
  assert.deepEqual(
    run({ domain: conRaiz, 'use-cases': {} }).warnings.filter((w) => w.includes('entidad interna del agregado')),
    []
  );
});

test('un command expuesto sin errores avisa; un barrido programado no', () => {
  const op = (extra) => ({
    domain: baseDomain(),
    'use-cases': { operations: { doThing: { kind: 'command', ...extra } } },
  });
  assert.ok(run(op({})).warnings.some((w) => w.includes('es un command expuesto y no declara ningún')));
  // La exclusión que se descubrió midiendo: un barrido no le contesta a nadie, así que
  // exigirle catálogo de errores es pedir un contrato con un llamante que no existe.
  assert.deepEqual(
    run(op({ schedule: { cron: '0 * * * *' }, internal: true })).warnings.filter((w) => w.includes('no declara ningún')),
    []
  );
});

test('una operación que mueve dos agregados a la vez avisa', () => {
  const domain = baseDomain();
  for (const name of ['Order', 'Catalog']) {
    domain.entities[name].fields.status = { type: 'enum', values: ['open', 'closed'] };
    domain.entities[name].lifecycle = { field: 'status', transitions: { open: ['closed'] } };
  }
  const layers = {
    domain,
    'use-cases': {
      operations: {
        closeBoth: {
          kind: 'command',
          errors: [{ code: 'NOPE', when: 'no', http: 409 }],
          transitions: [
            { entity: 'Order', from: ['open'], to: 'closed' },
            { entity: 'Catalog', from: ['open'], to: 'closed' },
          ],
        },
      },
    },
  };
  assert.ok(run(layers).warnings.some((w) => w.includes('mueve el estado de 2 agregados a la vez')));

  // Con la frontera por operación es una DECISIÓN de esa operación, no una contradicción: otro
  // id, `undecided`, con scope por operación para poder aceptarla en decisions.yaml.
  const porOperacion = { ...layers, persistence: { consistency: { transactionalBoundary: 'per-operation' } } };
  const findings = checkCrossRefs({ layers: porOperacion }).findings.filter((f) => /MULTI-AGGREGATE/.test(f.id));
  assert.deepEqual(findings.map((f) => [f.id, f.scope]), [['CHK-USECASES-MULTI-AGGREGATE-TX', 'use-cases.closeBoth.transitions']]);

  // Y dos transiciones DENTRO del mismo agregado no dicen nada: la frontera se respeta.
  layers['use-cases'].operations.closeBoth.transitions[1] = { entity: 'Order', from: ['closed'], to: 'open' };
  assert.deepEqual(run(layers).warnings.filter((w) => w.includes('agregados a la vez')), []);
});

test('un canal cuyo nombre filtra la tecnología avisa', () => {
  const layers = (channel) => ({
    domain: domainForMessaging(),
    'use-cases': {},
    messaging: { channels: { [channel]: {} } },
  });
  for (const name of ['orderKafkaTopic', 'orders-queue', 'sns_events']) {
    assert.ok(run(layers(name)).warnings.some((w) => w.includes('nombra la tecnología')), `no avisó de '${name}'`);
  }
  // Un nombre lógico no dice nada, y 'orderEvents' contiene 'events', que NO está en la
  // lista: sin este caso, ampliar la lista con una palabra común pasaría inadvertido.
  for (const name of ['orderEvents', 'inventory']) {
    assert.deepEqual(run(layers(name)).warnings.filter((w) => w.includes('nombra la tecnología')), [], name);
  }
});

test('per-operation habiendo agregados declarados avisa', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': {},
    persistence: { default: { model: 'relational' }, entities: { Order: {}, Catalog: {} } },
  };
  assert.ok(run(layers).warnings.some((w) => w.includes("es 'per-operation' y domain declara 2 agregado(s)")));

  layers.persistence.consistency = { transactionalBoundary: 'per-aggregate' };
  assert.deepEqual(run(layers).warnings.filter((w) => w.includes("'per-operation'")), []);
});

test('un campo sensitive proyectado en una salida avisa, y excluirlo lo calla', () => {
  const domain = baseDomain();
  domain.entities.Order.fields.taxId = { type: 'string', sensitive: true };
  const layers = (exclude) => ({
    domain,
    'use-cases': { operations: { getOrder: { kind: 'query', output: { entity: 'Order', ...(exclude ? { exclude } : {}) } } } },
  });
  assert.ok(run(layers()).warnings.some((w) => w.includes("proyecta 'taxId'") && w.includes('sensitive')));
  assert.deepEqual(run(layers(['taxId'])).warnings.filter((w) => w.includes('sensitive')), []);
});

// ─────────────────────────────────────────────────────────────────────────────
// Cobertura de los escenarios, DERIVADA del diseño en vez de leída.
//
// La matriz de `validation-scenarios.md` la escribía el agente y la verificaba el mismo
// agente. Estas reglas la cruzan con los artefactos. Siguen siendo lectura de texto —por
// eso son avisos, como las nueve que ya leían el documento— pero la pregunta ya no la
// contesta quien escribió la respuesta.

const conEscenarios = (texto, extra = {}) => ({
  domain: baseDomain(),
  'use-cases': {
    operations: {
      placeOrder: { kind: 'command', errors: [{ code: 'ORDER_REJECTED', when: 'no', http: 409 }] },
      ...extra
    }
  },
  __scenarios: texto
});

const runScenarios = (layers) => {
  const { __scenarios, ...rest } = layers;
  return checkCrossRefs({ layers: rest, scenarios: __scenarios });
};

const MATRIZ = (filas) => `## Matriz de cobertura\n\n| Operación | Flujos | Superficie |\n|---|---|---|\n${filas}\n\n## Flujos\n`;

test('una operación sin fila en la matriz de cobertura avisa', () => {
  const sin = conEscenarios(MATRIZ('| otraCosa | FL-X-001 | usuarios |') + '### FL-X-001: algo\n');
  assert.ok(runScenarios(sin).warnings.some((w) => w.includes("la operación 'placeOrder' no tiene fila")));

  const con = conEscenarios(MATRIZ('| placeOrder | FL-X-001 | usuarios |') + '### FL-X-001: algo\nORDER_REJECTED\n');
  assert.deepEqual(runScenarios(con).warnings.filter((w) => w.includes('no tiene fila en la matriz')), []);
});

test('la matriz que nombra una operación inexistente avisa', () => {
  const layers = conEscenarios(
    MATRIZ('| placeOrder | FL-X-001 | usuarios |\n| cancelOrder | FL-X-002 | usuarios |') +
      '### FL-X-001: algo\n### FL-X-002: otra\nORDER_REJECTED\n'
  );
  assert.ok(runScenarios(layers).warnings.some((w) => w.includes("nombra 'cancelOrder'")));
});

test('la matriz que cita un flujo inexistente avisa', () => {
  const layers = conEscenarios(
    MATRIZ('| placeOrder | FL-X-001, FL-X-999 | usuarios |') + '### FL-X-001: algo\nORDER_REJECTED\n'
  );
  assert.ok(runScenarios(layers).warnings.some((w) => w.includes('FL-X-999')));
});

test('una fila transversal de la matriz no se lee como operación inexistente', () => {
  // El formato admite agrupar por mecanismo (`**clúster (2 réplicas)**`), y tratarlo como
  // una operación convertiría una tabla bien escrita en un falso hallazgo.
  const layers = conEscenarios(
    MATRIZ('| placeOrder | FL-X-001 | usuarios |\n| **clúster (2 réplicas)** | FL-X-001 | outbox |') +
      '### FL-X-001: algo\nORDER_REJECTED\n'
  );
  assert.deepEqual(runScenarios(layers).warnings.filter((w) => w.includes('nombra')), []);
});

test('un code declarado que ningún escenario provoca avisa una sola vez', () => {
  const layers = conEscenarios(MATRIZ('| placeOrder | FL-X-001 | usuarios |') + '### FL-X-001: algo\n', {
    cancelOrder: { kind: 'command', errors: [{ code: 'ORDER_REJECTED', when: 'no', http: 409 }] }
  });
  // Dos operaciones declaran el MISMO code: es un hueco, no dos.
  const avisos = runScenarios(layers).warnings.filter((w) => w.includes('ORDER_REJECTED'));
  assert.equal(avisos.length, 1);
  assert.ok(avisos[0].includes('2 operaciones'));
});

test('una fila de la matriz sin ningún flujo avisa — y una con flujo, no', () => {
  // Las otras dos reglas de la matriz no la ven: la operación está listada y no hay flujo
  // citado que pueda estar colgando. `todos` es la forma en que apareció en una fixture.
  const vacia = conEscenarios(MATRIZ('| placeOrder | todos | usuarios |') + '### FL-X-001: algo\nORDER_REJECTED\n');
  const hits = runScenarios(vacia).findings.filter((f) => f.id === 'CHK-SCEN-MATRIX-EMPTY-ROW');
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /'placeOrder'/);

  const con = conEscenarios(MATRIZ('| placeOrder | FL-X-001 | usuarios |') + '### FL-X-001: algo\nORDER_REJECTED\n');
  assert.deepEqual(runScenarios(con).findings.filter((f) => f.id === 'CHK-SCEN-MATRIX-EMPTY-ROW'), []);
});

test('un code solo NOMBRADO fuera de los escenarios no cuenta como provocado', () => {
  const uncovered = (texto) =>
    runScenarios(conEscenarios(texto)).findings.filter((f) => f.id === 'CHK-SCEN-ERROR-UNCOVERED').length;

  // En una nota de pendientes, antes de los flujos.
  assert.equal(uncovered(`> Pendiente: el caso de ORDER_REJECTED.\n\n${MATRIZ('| placeOrder | FL-X-001 | usuarios |')}### FL-X-001: algo\n`), 1);
  // En la prosa de la sección que sigue al último flujo: el bloque crudo la arrastra, el cuerpo no.
  assert.equal(uncovered(`${MATRIZ('| placeOrder | FL-X-001 | usuarios |')}### FL-X-001: algo\n\n## Fuera de alcance\n\nORDER_REJECTED\n`), 1);
  // Dentro de otro code más largo.
  assert.equal(uncovered(`${MATRIZ('| placeOrder | FL-X-001 | usuarios |')}### FL-X-001: algo\nresponde 409 con BULK_ORDER_REJECTED_TWICE\n`), 1);
  // Dentro de un escenario, entre comillas de código: cubierto.
  assert.equal(uncovered(`${MATRIZ('| placeOrder | FL-X-001 | usuarios |')}### FL-X-001: algo\n**Then** responde 409 con \`ORDER_REJECTED\`.\n`), 0);
});

test('un estado del lifecycle que ningún escenario nombra avisa — y el que sí, no', () => {
  // La dirección negativa importa aquí más que en ninguna: la primera versión de esta
  // regla usaba `\b` dentro de un template literal, que es el carácter BACKSPACE, así que
  // no casaba nunca y avisaba de TODOS los estados, incluidos los nombrados en cada línea.
  const domain = baseDomain();
  domain.entities.Order.fields.status = { type: 'enum', values: ['open', 'closed'] };
  domain.entities.Order.lifecycle = { field: 'status', transitions: { open: ['closed'] } };

  const texto = MATRIZ('| placeOrder | FL-X-001 | usuarios |') + '### FL-X-001: algo\nORDER_REJECTED\nla reserva queda open.\n';
  const { warnings } = checkCrossRefs({
    layers: { domain, 'use-cases': { operations: { placeOrder: { kind: 'command', errors: [{ code: 'ORDER_REJECTED', when: 'x', http: 409 }] } } } },
    scenarios: texto
  });
  assert.ok(warnings.some((w) => w.includes("el estado 'closed'")), 'no avisó del estado ausente');
  assert.deepEqual(warnings.filter((w) => w.includes("el estado 'open'")), [], 'avisó de un estado que el texto SÍ nombra');
});

test('sin documento de escenarios no se dice nada de cobertura', () => {
  const { warnings } = checkCrossRefs({ layers: { domain: baseDomain(), 'use-cases': {} } });
  assert.deepEqual(warnings.filter((w) => w.includes('validation-scenarios.md')), []);
});

// ─────────────────────────────────────────────────────────────────────────────
// Las cuatro que salieron de MEDIR el delta diseño↔generación, no de leer la checklist.
// Las once fixtures pasaban `keel validate` y el generador seguía avisando quince veces
// al traducirlas; doce de esos quince se decidían mirando solo el YAML.

test('un POST sin successStatus avisa — el hermano del de DELETE, que faltaba', () => {
  const layers = (endpoint) => ({
    domain: baseDomain(),
    'use-cases': { operations: { createOrder: { kind: 'command', errors: [{ code: 'X', when: 'y', http: 400 }] } } },
    api: { endpoints: { createOrder: endpoint } }
  });
  const sin = run(layers({ method: 'POST', path: '/orders' }));
  assert.ok(sin.warnings.some((w) => w.includes("POST sin 'successStatus'")));

  const con = run(layers({ method: 'POST', path: '/orders', successStatus: 201 }));
  assert.deepEqual(con.warnings.filter((w) => w.includes("POST sin 'successStatus'")), []);

  // Y un GET no dice nada: la heurística del generador solo elige status en POST.
  const get = run(layers({ method: 'GET', path: '/orders' }));
  assert.deepEqual(get.warnings.filter((w) => w.includes("sin 'successStatus'")), []);
});

test('un command cuyo input deriva de una entidad con hijas avisa; una query no', () => {
  const build = (kind) => ({
    domain: baseDomain(),
    'use-cases': {
      operations: {
        doThing: { kind, input: { entity: 'Order' }, ...(kind === 'command' ? { errors: [{ code: 'X', when: 'y', http: 400 }] } : {}) }
      }
    }
  });
  assert.ok(run(build('command')).warnings.some((w) => w.includes("la colección 'lines'")));
  // El input de una query es criterio de búsqueda, no carga: ahí el aviso sería ruido.
  assert.deepEqual(run(build('query')).warnings.filter((w) => w.includes("la colección 'lines'")), []);

  // Y excluirla es la forma de decir que la decisión está tomada.
  const excluida = build('command');
  excluida['use-cases'].operations.doThing.input.exclude = ['lines'];
  assert.deepEqual(run(excluida).warnings.filter((w) => w.includes("la colección 'lines'")), []);
});

test('el mismo code con dos status avisa una vez, nombrando los dos', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': {
      operations: {
        a: { kind: 'command', errors: [{ code: 'NOT_FOUND', when: 'x', http: 404 }] },
        b: { kind: 'command', errors: [{ code: 'NOT_FOUND', when: 'x', http: 422 }] },
        c: { kind: 'command', errors: [{ code: 'OTHER', when: 'x', http: 409 }] }
      }
    }
  };
  const avisos = run(layers).warnings.filter((w) => w.includes('status distintos'));
  assert.equal(avisos.length, 1);
  assert.ok(avisos[0].includes('404 en a') && avisos[0].includes('422 en b'));
  // El code con un solo status no dice nada: sin este control, una regla que avisara de
  // todo code compartido pasaría la aserción de arriba.
  assert.ok(!avisos[0].includes('OTHER'));
});

test('audit sobre una entidad anidada avisa solo en el modelo documental', () => {
  const build = (model, audit) => ({
    domain: baseDomain(),
    'use-cases': {},
    persistence: {
      default: { model },
      entities: { Order: {}, Catalog: {} },
      consistency: { transactionalBoundary: 'per-aggregate' },
      ...(audit ? { audit } : {})
    }
  });
  // Sin declarar `audit`: el default del SCHEMA es 'all', así que la política está pedida.
  assert.ok(run(build('document')).warnings.some((w) => w.includes("audit 'all' con modelo documental")));
  assert.ok(run(build('document', { timestamps: 'all' })).warnings.some((w) => w.includes("audit 'all'")));
  // En relacional cada hija tiene su tabla y sí recibe las columnas.
  assert.deepEqual(run(build('relational')).warnings.filter((w) => w.includes("audit 'all'")), []);
  // Y con la política apagada no hay nada que prometer.
  assert.deepEqual(run(build('document', { timestamps: 'declared' })).warnings.filter((w) => w.includes("audit 'all'")), []);
});

// ─────────────────────────────────────────────────────────────────────────────
// Las dos que salieron de la CORRIDA de `stock-reservation`: huecos que los agentes
// tuvieron que decidir por su cuenta con el diseño en verde. Es la regla de la fase 5 —
// un hueco que aparece en una corrida es candidato a id— ejecutada por primera vez.

test('la marca de la espera que ninguna salida proyecta avisa', () => {
  // El agente de pruebas no pudo afirmar que `reserveStockAwaitingSince` se estampaba:
  // estaba en el `output.exclude` de las tres operaciones, así que la única red que
  // quedaba para el estampado era estática.
  const domain = {
    entities: {
      Order: entity(
        {
          status: { type: 'enum', values: ['pending', 'awaiting', 'done'] },
          shipAwaitingSince: { type: 'timestamp' }
        },
        { lifecycle: { field: 'status', transitions: { pending: ['awaiting'], awaiting: ['done'] } } }
      )
    }
  };
  const build = (output) => ({
    domain,
    'use-cases': {
      operations: {
        ship: {
          kind: 'command',
          errors: [{ code: 'X', when: 'y', http: 409 }],
          transitions: [{ entity: 'Order', from: ['pending'], to: 'awaiting' }]
        },
        sweepShips: { kind: 'command', internal: true, schedule: { cron: '0 * * * *' } },
        getOrder: { kind: 'query', internal: true, output }
      }
    },
    dependencies: {
      dependencies: {
        carrier: {
          purpose: 'Transporte',
          activations: {
            shipOrder: {
              triggeredBy: ['ship'],
              via: { event: 'ShipRequested' },
              effect: 'El transportista recoge el paquete.',
              reconciledBy: 'sweepShips',
              awaitingSince: 'shipAwaitingSince',
              unansweredAfterSeconds: 3600
            }
          }
        }
      }
    },
    messaging: { publishing: { events: { ShipRequested: { payload: {} } } } }
  });

  const oculta = run(build({ entity: 'Order', exclude: ['shipAwaitingSince'] }));
  assert.ok(oculta.warnings.some((w) => w.includes("'shipAwaitingSince' es la marca de la que depende el barrido")));

  // Proyectada, nada: exponerla es justo lo que la hace comprobable desde fuera.
  const visible = run(build({ entity: 'Order' }));
  assert.deepEqual(visible.warnings.filter((w) => w.includes('marca de la que depende el barrido')), []);
});

test('idempotency con client-key levanta la obligación de la cabecera ausente', () => {
  const build = (errors) => ({
    domain: baseDomain(),
    'use-cases': {
      operations: {
        placeOrder: {
          kind: 'command',
          input: { fields: { sku: { type: 'string', required: true } } },
          idempotency: { keySource: 'client-key', ttlSeconds: 3600 },
          errors
        }
      }
    },
    api: { endpoints: { placeOrder: { method: 'POST', path: '/orders', successStatus: 201 } } }
  });

  const abierta = run(build([{ code: 'X', when: 'y', http: 400 }])).obligations;
  assert.ok(abierta.some((item) => item.id === 'OBL-IDEM-KEY-REQUIRED'));

  // Declarar el code la cierra, por familia y no por el nombre canónico exacto.
  for (const code of ['IDEMPOTENCY_KEY_REQUIRED', 'ORDER_KEY_REQUIRED', 'MISSING_IDEMPOTENCY_KEY']) {
    const cerrada = run(build([{ code, when: 'Falta la cabecera.', http: 400 }])).obligations;
    assert.ok(!cerrada.some((item) => item.id === 'OBL-IDEM-KEY-REQUIRED'), code);
  }

  // Y con payload-field no aplica: ahí la clave es parte del contrato, no una cabecera
  // opcional. Sin este control, una regla que la levantara siempre pasaría lo de arriba.
  const porCampo = build([{ code: 'X', when: 'y', http: 400 }]);
  porCampo['use-cases'].operations.placeOrder.idempotency = { keySource: 'payload-field', keyField: 'sku' };
  assert.ok(!run(porCampo).obligations.some((item) => item.id === 'OBL-IDEM-KEY-REQUIRED'));
});

test('awaits: outcome con un booleano de vuelta levanta la obligación del caso negativo', () => {
  // El hueco 2 de la corrida de `stock-reservation` (2026-09-20). `onFailure` gobierna que la
  // llamada FALLE; un 200 con `{ cancelled: false }` no es un fallo, así que quien construye
  // tiene que inventar la regla — y la inventó: «liberar igualmente, por analogía con el
  // fallback».
  const build = ({ tipo = 'boolean', awaits = 'outcome' } = {}) => ({
    domain: baseDomain(),
    'use-cases': {
      operations: {
        cancelOrder: {
          kind: 'command',
          input: { fields: { sku: { type: 'string', required: true } } },
          errors: [{ code: 'X', when: 'y', http: 400 }]
        }
      }
    },
    api: { endpoints: { cancelOrder: { method: 'POST', path: '/orders/cancel', successStatus: 200 } } },
    dependencies: {
      dependencies: {
        warehouse: {
          description: 'Almacén.',
          contract: { version: '1.0.0' },
          activations: {
            cancelStock: {
              description: 'Anula el bloqueo.',
              triggeredBy: ['cancelOrder'],
              via: { client: 'warehouse', call: 'cancelStock' },
              effect: 'El bloqueo queda anulado.',
              awaits,
              onFailure: { action: 'ignore' }
            }
          }
        }
      }
    },
    'http-clients': {
      clients: {
        warehouse: {
          purpose: 'Anular bloqueos de stock.',
          calls: {
            cancelStock: {
              contract: 'POST /cancel anula el bloqueo y devuelve { cancelled }.',
              method: 'POST',
              path: '/cancel',
              response: { fields: { cancelled: { type: tipo, required: true } } }
            }
          }
        }
      }
    }
  });

  const ID = 'OBL-OUTCOME-NEGATIVE-UNDECIDED';
  assert.ok(run(build()).obligations.some((item) => item.id === ID));

  // Y las dos mitades que la acotan. Sin ellas, una regla que la levantara SIEMPRE pasaría
  // lo de arriba sin haber mirado nada.
  assert.ok(
    !run(build({ awaits: 'acknowledgement' })).obligations.some((item) => item.id === ID),
    'sin awaits: outcome no hay desenlace que decidir: el resultado llega por otro canal'
  );
  assert.ok(
    !run(build({ tipo: 'uuid' })).obligations.some((item) => item.id === ID),
    'un identificador de vuelta es un VALOR, no un desenlace: pedir que se decida su caso negativo no tiene sentido'
  );
});

test('un Then que afirma que NO hubo reintentos avisa, y uno que solo habla del descarte no', () => {
  // Hueco 7 de la corrida de stock-reservation. «Ni DLQ ni reintentos» tiene dos mitades y
  // solo una se ve desde fuera: el descarte deja el mensaje en un destino legible, y los
  // reintentos del listener no los expone nada. Quien traduce afirma la mitad que puede y da
  // la otra por cubierta — el Then promete una garantía que su fila verde no sostiene.
  //
  // Es regla y no anotación de una corrida porque la frase viaja entre diseños: aparece con
  // las MISMAS palabras en `stock-reservation` (dos veces) y en `asset-vault`.
  const layers = { domain: baseDomain(), 'use-cases': { operations: {} } };
  const con = `### FL-SUB-001-B: reentrega
**Then**:
1. El mensaje se confirma sin volver a procesarse: ni DLQ ni reintentos.
`;
  const sin = `### FL-SUB-001-B: reentrega
**Then**:
1. El mensaje se confirma sin volver a procesarse y no aparece en el destino de descarte.
`;

  const avisos = (scenarios) =>
    checkCrossRefs({ layers, scenarios }).warnings.filter((w) => /reintentos del listener/.test(w));

  assert.equal(avisos(con).length, 1);
  assert.match(avisos(con)[0], /FL-SUB-001-B/, 'el aviso tiene que nombrar el escenario, no el documento');

  // EL CASO QUE IMPORTA. La primera versión de esta regla llevaba un BACKSPACE donde debía ir
  // `\b` —el espejo del fallo que ya documenta el estado del lifecycle— y no casaba con nada:
  // salía en verde sobre las tres fixtures que la tienen escrita. Sin un negativo, un detector
  // que no casa con nada es indistinguible de uno que no tiene nada que decir.
  assert.deepEqual(avisos(sin), [], 'la mitad observable, sola, no es un hallazgo');
});

// ─── Corrida `catalog` (2026-09-21): lo que el Then afirma contra lo que el YAML declara ───
//
// Cuatro huecos del diseño que encontró un agente con la suite ya escrita y ninguno
// `keel validate`. Cada detector lleva su negativo: sin él, uno que no casa con nada es
// indistinguible de uno que no tiene nada que decir.

const idsOf = (result, id) => result.findings.filter((f) => f.id === id);

test('CHK-SCEN-OP-COUNT: contar operaciones bajo una ruta se contrasta con api', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': {
      operations: {
        listOrders: { kind: 'query', input: 'void', output: 'void' },
        getOrder: { kind: 'query', input: 'void', output: 'void' },
        getPublic: { kind: 'query', input: 'void', output: 'void' }
      }
    },
    api: {
      basePath: '/api/v1',
      endpoints: {
        listOrders: { method: 'GET', path: '/management/orders' },
        getOrder: { method: 'GET', path: '/management/orders/{id}' },
        getPublic: { method: 'GET', path: '/orders' }
      }
    }
  };
  const doc = (n) => `### FL-SEC-001: quién llama
**When**: sin credencial
**Then**:
1. Las ${n} operaciones de \`/api/v1/management/**\` responden \`401\`.
`;
  const mal = idsOf(checkCrossRefs({ layers, scenarios: doc(3) }), 'CHK-SCEN-OP-COUNT');
  assert.equal(mal.length, 1);
  assert.match(mal[0].message, /FL-SEC-001 cuenta 3 .* api declara 2/);
  // `/orders` no está bajo `/management`: un prefijo que casara por subcadena contaría 3.
  assert.deepEqual(idsOf(checkCrossRefs({ layers, scenarios: doc(2) }), 'CHK-SCEN-OP-COUNT'), []);
});

test('CHK-SCEN-EVENT-PAYLOAD-PARTIAL: un payload enumerado a medias avisa, uno completo o que declara la ausencia no', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': { operations: {} },
    messaging: {
      channels: { productEvents: {} },
      publishing: {
        events: {
          ProductCreated: {
            channel: 'productEvents',
            payload: {
              productId: { type: 'uuid', required: true },
              sku: { type: 'string', required: true },
              name: { type: 'string', required: true },
              description: { type: 'text' },
              primaryImageUrl: { type: 'string' }
            }
          }
        }
      }
    }
  };
  const doc = (item) => `### FL-PRD-001: alta
**Then**:
${item}
`;
  const aMedias = doc('9. Se publica un `ProductCreated` con `productId`, `sku: "S-1"`, `name: "X"`. No trae `primaryImageUrl`.');
  const avisos = idsOf(checkCrossRefs({ layers, scenarios: aMedias }), 'CHK-SCEN-EVENT-PAYLOAD-PARTIAL');
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].message, /'description'/);
  assert.doesNotMatch(avisos[0].message, /primaryImageUrl/, 'lo que el Then declara ausente ya está dicho');

  const completo = doc(
    '9. Se publica un `ProductCreated` con `productId`, `sku`, `name`, `description: "d"`. No trae `primaryImageUrl`.'
  );
  assert.deepEqual(idsOf(checkCrossRefs({ layers, scenarios: completo }), 'CHK-SCEN-EVENT-PAYLOAD-PARTIAL'), []);
  // Nombrar el evento y uno de sus campos no es enumerar el payload.
  const mencion = doc('11. Se publica un `ProductCreated` cuyo `primaryImageUrl` es la imagen.');
  assert.deepEqual(idsOf(checkCrossRefs({ layers, scenarios: mencion }), 'CHK-SCEN-EVENT-PAYLOAD-PARTIAL'), []);
});

test('CHK-SCEN-AUDIT-NOT-EXPOSED: la auditoría afirmada en una respuesta solo cabe con la política declared', () => {
  const layers = (audit) => ({
    domain: baseDomain(),
    'use-cases': { operations: { uploadAsset: { kind: 'command', input: 'void', output: 'void' } } },
    api: { style: 'rest', basePath: '/api', endpoints: { uploadAsset: { method: 'POST', path: '/assets', successStatus: 201 } } },
    persistence: { audit },
    messaging: { channels: { assetEvents: {} }, publishing: { events: { AssetUploaded: { channel: 'assetEvents', payload: {} } } } }
  });
  // El caso de la corrida asset-vault: la operación sale por método y ruta, con el prefijo de versión.
  const doc = (item) => `### FL-AST-001: se custodia un archivo
**When**: \`POST /api/v1/assets\` (multipart).
**Then**:
1. Status \`201\`.
${item}
`;
  const afirma = doc('2. El cuerpo trae `id` y `createdAt`/`createdBy` con forma válida.');
  const avisos = idsOf(checkCrossRefs({ layers: layers({ timestamps: 'all', authorship: 'all' }), scenarios: afirma }), 'CHK-SCEN-AUDIT-NOT-EXPOSED');
  assert.equal(avisos.length, 2, 'un aviso por eje');
  assert.match(avisos[0].message, /FL-AST-001 afirma 'createdAt' en la respuesta de uploadAsset .* audit\.timestamps: all/);
  assert.match(avisos[1].message, /'createdBy'.*audit\.authorship: all/);

  // Con `declared` la auditoría es contrato; con `none` en autoría, el aviso solo nombra ese eje si se afirma.
  assert.deepEqual(
    idsOf(checkCrossRefs({ layers: layers({ timestamps: 'declared', authorship: 'declared' }), scenarios: afirma }), 'CHK-SCEN-AUDIT-NOT-EXPOSED'),
    []
  );
  // Lo que se dice de la base o de un evento no es la respuesta.
  const enLaFila = doc('2. La fila guarda `createdBy` = `"system"`.');
  const enElEvento = doc('2. Se publica `AssetUploaded` con su `createdAt`.');
  for (const scenarios of [enLaFila, enElEvento]) {
    assert.deepEqual(idsOf(checkCrossRefs({ layers: layers({ timestamps: 'all', authorship: 'all' }), scenarios }), 'CHK-SCEN-AUDIT-NOT-EXPOSED'), []);
  }
});

test('CHK-SCEN-NEED-NOT-EXPOSED: el dato de un need sin exposedAs no puede aparecer en la respuesta', () => {
  const layers = (exposedAs) => ({
    domain: baseDomain(),
    'use-cases': { operations: { getAsset: { kind: 'query', input: 'void', output: 'void' } } },
    api: { style: 'rest', basePath: '/api', endpoints: { getAsset: { method: 'GET', path: '/assets/{id}' } } },
    'http-clients': {
      clients: {
        rendering: {
          calls: {
            getThumbnail: { method: 'GET', path: '/thumbnails/{id}', response: { fields: { url: { type: 'string' }, width: { type: 'integer' } } } }
          }
        }
      }
    },
    dependencies: {
      dependencies: {
        rendering: {
          needs: {
            thumbnail: {
              strategy: 'on-demand',
              usedBy: ['getAsset'],
              fetchedFrom: { client: 'rendering', call: 'getThumbnail' },
              ...(exposedAs ? { exposedAs } : {})
            }
          }
        }
      }
    }
  });
  const doc = (then) => `### FL-AST-003: la ficha se pide al servicio de renderizado
**Given**: \`rendering.getThumbnail\` responde \`200 {url: "https://cdn/t/a8.png", width: 320}\`.
**When**: \`GET /api/v1/assets/{a8}\`.
**Then**:
${then}
`;
  // Las dos señales: el literal del proveedor repetido, y un campo suyo nombrado.
  const repite = doc('1. Status `200` con la miniatura `{url: "https://cdn/t/a8.png", width: 320}`.');
  const nombra = doc('1. Status `200` y su `width` es 320.');
  for (const scenarios of [repite, nombra]) {
    const avisos = idsOf(checkCrossRefs({ layers: layers(null), scenarios }), 'CHK-SCEN-NEED-NOT-EXPOSED');
    assert.equal(avisos.length, 1);
    assert.match(avisos[0].message, /FL-AST-003 afirma en la respuesta de getAsset el dato del need 'thumbnail' \(rendering\)/);
  }
  assert.deepEqual(idsOf(checkCrossRefs({ layers: layers('thumbnail'), scenarios: repite }), 'CHK-SCEN-NEED-NOT-EXPOSED'), []);
  // Usar el dato para decidir, sin devolverlo, es lo que el need declara.
  const decide = doc('1. Status `200` con el archivo.\n2. El proveedor recibió una llamada a `GET /thumbnails/{a8}`.');
  assert.deepEqual(idsOf(checkCrossRefs({ layers: layers(null), scenarios: decide }), 'CHK-SCEN-NEED-NOT-EXPOSED'), []);
});

test('CHK-SCEN-ORDER-BY-MUTATED: afirmar el primero de un listado por updatedAt con filas movidas de estado', () => {
  const domain = {
    entities: {
      Product: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          status: { type: 'enum', values: ['draft', 'active'], default: 'draft' },
          updatedAt: { type: 'timestamp', generated: true }
        },
        lifecycle: { field: 'status', transitions: { draft: ['active'], active: ['draft'] } }
      }
    }
  };
  const layers = {
    domain,
    'use-cases': {
      operations: {
        listProducts: { kind: 'query', input: 'void', output: { entity: 'Product', paginated: true, sort: ['updatedAt:desc'] } }
      }
    }
  };
  const doc = (given) => `### FL-PRD-050: listado
**Given**: ${given}
**When**: \`listProducts\`
**Then**:
1. El primer elemento es \`p25\`.
`;
  const mutado = doc('se crean `p1..p25` en orden y `p1..p5` se publican (`active`).');
  const avisos = idsOf(checkCrossRefs({ layers, scenarios: mutado }), 'CHK-SCEN-ORDER-BY-MUTATED');
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].message, /'active'/);

  // Solo creaciones: el orden de creación ES el de la última escritura.
  const creado = doc('se crean `p1..p25` en orden, en `draft`.');
  assert.deepEqual(idsOf(checkCrossRefs({ layers, scenarios: creado }), 'CHK-SCEN-ORDER-BY-MUTATED'), []);
  // El Given que dice cuál fue la última escritura ya cerró la ambigüedad.
  const dicho = doc('se crean `p1..p25` y después, en este orden, `p1..p5` se publican (`active`).');
  assert.deepEqual(idsOf(checkCrossRefs({ layers, scenarios: dicho }), 'CHK-SCEN-ORDER-BY-MUTATED'), []);
});

test('CHK-SCEN-CONVENTION-UNBACKED: una convención de determinación en prosa sin su propiedad del DSL', () => {
  const domain = {
    types: { Price: { base: 'decimal', constraints: { min: 0, scale: 2 } } },
    entities: {
      Brand: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          name: { type: 'string', unique: true },
          price: { type: 'Price' }
        }
      }
    }
  };
  const doc = `# x

## Convenciones de determinación

**Números.** La escala se **valida, no se ajusta**: \`19.999\` se rechaza con \`400\`.

**Ausencia.** Un campo sin valor **no aparece** en la respuesta; nunca viaja como \`null\`.

**Mayúsculas y acentos.** La unicidad de \`name\` ignora mayúsculas y acentos.

## Brands
`;
  const sinRespaldo = idsOf(
    checkCrossRefs({ layers: { domain, 'use-cases': { operations: {} } }, scenarios: doc }),
    'CHK-SCEN-CONVENTION-UNBACKED'
  );
  assert.equal(sinRespaldo.length, 3, 'nulos, escala y comparación de texto');

  const respaldado = {
    types: { Price: { base: 'decimal', constraints: { min: 0, scale: 2, scalePolicy: 'reject' } } },
    entities: {
      Brand: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          name: { type: 'string', unique: true, compare: 'ignore-case-accents' },
          price: { type: 'Price' }
        }
      }
    }
  };
  const cerrado = checkCrossRefs({
    layers: { domain: respaldado, 'use-cases': { operations: {} } },
    scenarios: doc,
    manifest: { conventions: { nulls: 'omit' } }
  });
  assert.deepEqual(idsOf(cerrado, 'CHK-SCEN-CONVENTION-UNBACKED'), []);
  assert.deepEqual(cerrado.errors, []);
});

test('CHK-SCEN-CONVENTION-UNBACKED: en una lista, la negación no es la promesa', () => {
  const domain = {
    entities: { Brand: { fields: { id: { type: 'uuid', id: true, generated: true }, name: { type: 'string', unique: true } } } }
  };
  const run = (conventions, manifest) =>
    idsOf(
      checkCrossRefs({
        layers: { domain, 'use-cases': { operations: {} } },
        scenarios: `# x\n\n## Convenciones de determinación\n\n${conventions}\n\n## Brands\n`,
        manifest
      }),
      'CHK-SCEN-CONVENTION-UNBACKED'
    ).length;
  // Prometer el nulo con `include` (el default) es coherente, aunque diga «se omite» al negarlo.
  assert.equal(run('- **Ausencia vs nulo**: un campo sin valor viaja como nulo; nunca se omite.'), 0);
  assert.equal(run('- **Ausencia vs nulo**: un campo sin valor viaja como nulo; nunca se omite.', { conventions: { nulls: 'omit' } }), 1);
  // Nombrar las mayúsculas para decir que se DISTINGUEN no es prometer que se ignoran.
  assert.equal(run('- **Mayúsculas y acentos**: la unicidad de `name` distingue mayúsculas: `A` y `a` son dos.'), 0);
  assert.equal(run('- **Mayúsculas**: el formato solo admite mayúsculas.'), 0);
  assert.equal(run('- **Mayúsculas y acentos**: la unicidad de `name` ignora mayúsculas y acentos.'), 1);
});

test('CHK-SCEN-PAGE-TOTALS: la página vacía o fuera de rango lleva los totales a cero', () => {
  const layers = {
    domain: { entities: { Brand: { fields: { id: { type: 'uuid', id: true, generated: true }, name: { type: 'string' } } } } },
    'use-cases': {
      operations: {
        listBrands: { kind: 'query', input: 'void', output: { entity: 'Brand', paginated: true } },
        allBrands: { kind: 'query', input: 'void', output: { entity: 'Brand', list: true } }
      }
    }
  };
  const run = (then, op = 'listBrands', conventions = '') =>
    idsOf(
      checkCrossRefs({
        layers,
        scenarios: `# x\n\n## Convenciones de determinación\n\n${conventions}\n\n## Brands\n\n### FL-BRD-001: listado\n**Given**: tres marcas.\n**When**: \`${op}\`\n**Then**:\n${then}\n`
      }),
      'CHK-SCEN-PAGE-TOTALS'
    ).length;
  // Las formas de notifications y payment: con dos puntos, con `=` y dentro del sobre.
  assert.equal(run('1. `?page=5`: `items: []`, `page: 5`, `totalElements: 3`, `totalPages: 1`.'), 1);
  assert.equal(run('1. `?page=4` → `items` = [], `totalElements: 3`; `?size=500` → `size: 100`.'), 1);
  assert.equal(run('1. `page=5`: `{ items: [], page: 5, size: 2, totalElements: 3, totalPages: 2 }`.'), 1);
  // Por cláusula: los totales de otra petición del mismo ítem no cuentan.
  assert.equal(run('1. `?size=2` → `totalPages: 2`; `?page=9` → `items: []`, `totalElements: 0`, `totalPages: 0`.'), 0);
  assert.equal(run('1. `?page=5`: `{ items: [], page: 5, size: 2, totalElements: 0, totalPages: 0 }`.'), 0);
  // Solo sobre una salida paginada: una lista no tiene totales.
  assert.equal(run('1. `items: []`, `totalElements: 3`.', 'allBrands'), 0);

  // La convención que condiciona los ceros.
  const condicionada =
    '- **Paginación** (sobre canónico): página vacía o fuera de rango: `items: []` y, si no hay ningún elemento, `totalElements: 0` y `totalPages: 0`.';
  assert.equal(run('1. `items: []`, `totalElements: 0`.', 'listBrands', condicionada), 1);
  assert.equal(
    run('1. `items: []`, `totalElements: 0`.', 'listBrands', '- **Paginación**: página vacía o fuera de rango: `items: []`, `totalElements: 0` y `totalPages: 0`.'),
    0
  );
});

test('CHK-SCEN-PROJECTION-UNKNOWN-FIELD: una proyección enumerada con un campo que la entidad no tiene', () => {
  const domain = {
    entities: {
      Order: {
        fields: { id: { type: 'uuid', id: true, generated: true }, status: { type: 'string' } },
        relations: { lines: { entity: 'OrderLine', cardinality: 'one-to-many' } }
      },
      OrderLine: { fields: { id: { type: 'uuid', id: true, generated: true }, sku: { type: 'string' } } },
      Payment: {
        fields: { id: { type: 'uuid', id: true, generated: true }, amount: { type: 'decimal' } },
        relations: { refunds: { entity: 'Refund', cardinality: 'one-to-many' }, notes: { entity: 'Note', cardinality: 'one-to-many' } }
      },
      Refund: {
        fields: { id: { type: 'uuid', id: true, generated: true }, reason: { type: 'string' } },
        relations: { payment: { entity: 'Payment', cardinality: 'many-to-one' } }
      },
      Note: { fields: { id: { type: 'uuid', id: true, generated: true } } }
    }
  };
  const run = (conventions) =>
    idsOf(
      checkCrossRefs({
        layers: { domain, 'use-cases': { operations: {} } },
        scenarios: `# x\n\n## Convenciones de determinación\n\n${conventions}\n\n## Pedidos\n`
      }),
      'CHK-SCEN-PROJECTION-UNKNOWN-FIELD'
    );
  // La forma de order: la raíz y «Cada línea», que es la única one-to-many.
  const order = run(
    '- **Proyección de `Order`**. El cuerpo lleva **exactamente** `id`, `status` y `lines`. Cada línea lleva **exactamente** `id`, `orderId` y `sku`.'
  );
  assert.equal(order.length, 1);
  assert.match(order[0].message, /OrderLine enumera 'orderId'/);
  // La forma de payment: la entidad dentro de un fragmento, y la hija por la relación que se nombra; el id del padre
  // por su relación many-to-one sí es un campo.
  assert.equal(
    run('- **Proyección de un cobro** (`output: { entity: Payment }`). Lleva **exactamente** `id`, `amount` y `refunds`. Cada elemento de `refunds` lleva exactamente `id`, `reason` y `paymentId`.').length,
    0
  );
  assert.equal(
    run('- **Proyección de un cobro** (`output: { entity: Payment }`). Lleva **exactamente** `id`, `amount`, `currency` y `refunds`.').length,
    1
  );
  // Sin «exactamente» no es una enumeración cerrada.
  assert.equal(run('- **Proyección de `Order`**: además de `id` trae `orderId`.').length, 0);
});

test('OBL-DECIMAL-SCALE-POLICY: un decimal con escala en la entrada exige decidir qué pasa con los decimales de más', () => {
  const domain = (constraints) => ({
    types: { Price: { base: 'decimal', constraints } },
    entities: { Product: { fields: { id: { type: 'uuid', id: true, generated: true }, price: { type: 'Price' } } } }
  });
  const useCases = {
    operations: {
      createProduct: { input: { fields: { price: { type: 'Price', required: true } } }, output: 'void' },
      listProducts: { kind: 'query', input: 'void', output: 'void' }
    }
  };
  const abierta = checkCrossRefs({ layers: { domain: domain({ scale: 2 }), 'use-cases': useCases } });
  const obl = abierta.obligations.filter((o) => o.id === 'OBL-DECIMAL-SCALE-POLICY');
  assert.equal(obl.length, 1);
  assert.match(obl[0].message, /createProduct\.price \(Price\)/);

  const cerrada = checkCrossRefs({ layers: { domain: domain({ scale: 2, scalePolicy: 'round' }), 'use-cases': useCases } });
  assert.deepEqual(cerrada.obligations.filter((o) => o.id === 'OBL-DECIMAL-SCALE-POLICY'), []);
  // Un decimal con escala que NO llega por la entrada no abre nada: lo calcula el servicio.
  const soloSalida = checkCrossRefs({
    layers: { domain: domain({ scale: 2 }), 'use-cases': { operations: { listProducts: useCases.operations.listProducts } } }
  });
  assert.deepEqual(soloSalida.obligations.filter((o) => o.id === 'OBL-DECIMAL-SCALE-POLICY'), []);
});

test('compare, match y scalePolicy: su coherencia es error', () => {
  const layers = {
    domain: {
      types: { Qty: { base: 'int', constraints: { scalePolicy: 'reject' } } },
      entities: {
        Product: {
          fields: {
            id: { type: 'uuid', id: true, generated: true },
            stock: { type: 'int', compare: 'ignore-case' },
            name: { type: 'string', match: 'contains' }
          }
        }
      }
    },
    'use-cases': {
      operations: {
        createProduct: { input: { fields: { name: { type: 'string', match: 'prefix' } } }, output: 'void' },
        listProducts: {
          kind: 'query',
          input: { fields: { name: { type: 'string', match: 'contains', compare: 'ignore-case-accents' } } },
          output: 'void'
        }
      }
    }
  };
  const result = checkCrossRefs({ layers });
  assert.equal(idsOf(result, 'CHK-FIELD-COMPARE-NOT-TEXT').length, 1, 'stock es int');
  assert.equal(idsOf(result, 'CHK-USECASES-MATCH-OUTSIDE-QUERY').length, 2, 'el dominio y el comando no filtran');
  assert.equal(idsOf(result, 'CHK-DOMAIN-SCALE-POLICY-WITHOUT-SCALE').length, 1);
  assert.ok(
    !result.errors.some((e) => e.includes('listProducts.input.fields.name')),
    'el filtro de la query es justo donde match y compare valen'
  );
});

test('CHK-HTTP-TOKENURL-PLACEHOLDER: el endpoint de tokens es una URL absoluta', () => {
  const run = (tokenUrl) =>
    idsOf(
      checkCrossRefs({
        layers: {
          'http-clients': { clients: { payment: { purpose: 'cobrar', auth: { type: 'oauth2-client-credentials', tokenUrl }, calls: {} } } }
        }
      }),
      'CHK-HTTP-TOKENURL-PLACEHOLDER'
    ).length;
  assert.equal(run('${IDP_TOKEN_URL}'), 1);
  assert.equal(run('https://idp.example/realms/x/token${SUFFIX}'), 1);
  assert.equal(run('/realms/x/protocol/openid-connect/token'), 1);
  assert.equal(run('ftp://idp.example/token'), 1);
  assert.equal(run('https://auth.partner.example/oauth2/token'), 0);
  assert.equal(run('http://localhost:8180/realms/shop/protocol/openid-connect/token'), 0);
});

test('CHK-PERSIST-NATURALKEY-IS-ID: la identidad no es una natural key', () => {
  const run = (naturalKey) =>
    idsOf(
      checkCrossRefs({
        layers: {
          domain: {
            entities: {
              Product: {
                fields: { productId: { type: 'uuid', id: true }, sku: { type: 'string', unique: true }, name: { type: 'string' } }
              }
            }
          },
          persistence: { entities: { Product: { naturalKey } } }
        }
      }),
      'CHK-PERSIST-NATURALKEY-IS-ID'
    ).length;
  // Se busca el campo `id: true`, se llame como se llame.
  assert.equal(run(['productId']), 1);
  assert.equal(run(['sku', 'productId']), 1);
  assert.equal(run(['sku']), 0);
});

test('CHK-PERSIST-CONDITIONAL-UNIQUE-CODE: el índice único condicionado pide un code que nombre la condición', () => {
  const domain = {
    entities: {
      ProductImage: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          productId: { type: 'uuid', required: true },
          primary: { type: 'boolean' }
        }
      }
    }
  };
  const persistence = {
    entities: { ProductImage: { indexes: [{ fields: ['productId'], unique: true, when: { field: 'primary', equals: true } }] } }
  };
  const ops = (errors) => ({ operations: { addImage: { input: 'void', output: { entity: 'ProductImage' }, errors } } });

  const sinCode = checkCrossRefs({ layers: { domain, 'use-cases': ops([]), persistence } });
  const avisos = idsOf(sinCode, 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE');
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].message, /'PRIMARY'/);

  // El code de los CAMPOS no vale: es justo el que dice «ya existe» de algo repetible.
  const deCampos = checkCrossRefs({
    layers: { domain, 'use-cases': ops([{ code: 'PRODUCT_ID_ALREADY_EXISTS', when: 'x', http: 409 }]), persistence }
  });
  assert.equal(idsOf(deCampos, 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE').length, 1);

  const nombrado = checkCrossRefs({
    layers: { domain, 'use-cases': ops([{ code: 'PRIMARY_IMAGE_ALREADY_SET', when: 'x', http: 409 }]), persistence }
  });
  assert.deepEqual(idsOf(nombrado, 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE'), []);
});

test('CHK-MSG-INPUT-ENVELOPE-FIELD: metadata.* solo con envoltura Keel y con el tipo de la envoltura', () => {
  const run = ({ envelope = 'keel', type = 'string', source = 'metadata.eventId' } = {}) =>
    checkCrossRefs({
      layers: {
        domain: { entities: { Note: { fields: { id: { type: 'uuid', id: true, generated: true } } } } },
        'use-cases': {
          operations: {
            acceptNote: {
              kind: 'command',
              internal: true,
              input: { fields: { text: { type: 'string', required: true }, eventId: { type: type, required: true } } },
              output: 'void'
            }
          }
        },
        messaging: {
          channels: { notes: { description: 'x' } },
          subscriptions: {
            NoteRequested: {
              source: 'other',
              channel: 'notes',
              payload: { text: { type: 'string', required: true } },
              contract: { envelope, ...(envelope === 'keel' ? {} : { messageId: { location: 'field', name: 'text' } }) },
              triggers: 'acceptNote',
              input: { text: 'text', eventId: source }
            }
          }
        }
      }
    });

  // El uso correcto no dice nada — y no cuenta como campo del payload inexistente.
  const ok = run();
  assert.deepEqual(idsOf(ok, 'CHK-MSG-INPUT-ENVELOPE-FIELD'), []);
  assert.ok(!ok.errors.some((e) => e.includes('metadata.eventId')), ok.errors.join('\n'));

  assert.equal(idsOf(run({ envelope: 'none' }), 'CHK-MSG-INPUT-ENVELOPE-FIELD').length, 1);
  assert.equal(idsOf(run({ type: 'uuid' }), 'CHK-MSG-INPUT-ENVELOPE-FIELD').length, 1);
  assert.deepEqual(idsOf(run({ type: 'timestamp', source: 'metadata.occurredAt' }), 'CHK-MSG-INPUT-ENVELOPE-FIELD'), []);
});

test('CHK-PERSIST-UNIQUE-ERROR-*: con dos unicidades hay que nombrar el error, y nombrarlo cierra los avisos', () => {
  // La forma de Application en notification-mailer: la clave y las credenciales, con codes que
  // no siguen la forma de sus campos.
  const domain = {
    entities: {
      Application: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          key: { type: 'string', required: true },
          credentialKeys: { type: 'string', list: true },
          status: { type: 'string' }
        }
      }
    }
  };
  const errors = [
    { code: 'APPLICATION_ALREADY_EXISTS', when: 'x', http: 409 },
    { code: 'CREDENTIAL_ALREADY_ASSIGNED', when: 'x', http: 409 }
  ];
  const run = (entitySpec, errs = errors) =>
    checkCrossRefs({
      layers: {
        domain,
        'use-cases': { operations: { registerApplication: { input: 'void', output: { entity: 'Application' }, errors: errs } } },
        persistence: { entities: { Application: entitySpec } }
      }
    });
  const base = () => ({ naturalKey: ['key'], indexes: [{ fields: ['credentialKeys'], unique: true }] });

  assert.deepEqual(
    idsOf(run(base()), 'CHK-PERSIST-UNIQUE-ERROR-UNDECLARED').map((f) => f.scope),
    ['persistence.entities.Application.naturalKey', 'persistence.entities.Application.indexes.credentialKeys']
  );

  const nombrado = base();
  nombrado.naturalKeyError = 'APPLICATION_ALREADY_EXISTS';
  nombrado.indexes[0].error = 'CREDENTIAL_ALREADY_ASSIGNED';
  assert.deepEqual(idsOf(run(nombrado), 'CHK-PERSIST-UNIQUE-ERROR-UNDECLARED'), []);
  assert.deepEqual(idsOf(run(nombrado), 'CHK-PERSIST-UNIQUE-ERROR-UNKNOWN'), []);

  // Con UNA sola unicidad no se exige: el generador tiene su segunda pasada.
  assert.deepEqual(idsOf(run({ naturalKey: ['key'] }), 'CHK-PERSIST-UNIQUE-ERROR-UNDECLARED'), []);

  // El nombrado tiene que existir como 409: con otro status no es el error de una unicidad.
  const otroStatus = run(nombrado, [errors[0], { ...errors[1], http: 422 }]);
  assert.equal(idsOf(otroStatus, 'CHK-PERSIST-UNIQUE-ERROR-UNKNOWN').length, 1);

  // Y el `error` de un índice condicionado cierra también su aviso propio.
  const condicionado = {
    indexes: [{ fields: ['key'], unique: true, when: { field: 'status', equals: 'ACTIVE' }, error: 'APPLICATION_ALREADY_EXISTS' }]
  };
  assert.deepEqual(idsOf(run(condicionado), 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE'), []);
  delete condicionado.indexes[0].error;
  assert.equal(idsOf(run(condicionado), 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE').length, 1);
});

test('CHK-PERSIST-CONDITIONAL-UNIQUE-CODE: el code de la familia tiene que nombrar las DOS mitades', () => {
  const domain = {
    entities: {
      ProductImage: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          productId: { type: 'uuid', required: true },
          main: { type: 'boolean' }
        }
      }
    }
  };
  const persistence = {
    entities: { ProductImage: { indexes: [{ fields: ['productId'], unique: true, when: { field: 'main', equals: true } }] } }
  };
  const ops = (errors) => ({ operations: { addImage: { input: 'void', output: { entity: 'ProductImage' }, errors } } });

  // El caso de la corrida `catalog`: MAIN_IMAGE_REQUIRED lleva el token pero significa lo
  // CONTRARIO —no puedes dejar sin principal a un producto que tiene imágenes—, así que no
  // cierra el aviso; si lo cerrara, el generador mandaría ese error al violarse el índice.
  const contrario = checkCrossRefs({
    layers: { domain, 'use-cases': ops([{ code: 'MAIN_IMAGE_REQUIRED', when: 'x', http: 409 }]), persistence }
  });
  assert.equal(idsOf(contrario, 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE').length, 1);

  const nombrado = checkCrossRefs({
    layers: { domain, 'use-cases': ops([{ code: 'MAIN_IMAGE_ALREADY_SET', when: 'x', http: 409 }]), persistence }
  });
  assert.deepEqual(idsOf(nombrado, 'CHK-PERSIST-CONDITIONAL-UNIQUE-CODE'), []);
});

test('CHK-PERSIST-CHILD-UNIQUE-CODE: la unicidad acotada a la colección de la raíz pide su code', () => {
  const domain = {
    entities: {
      Product: { fields: { id: { type: 'uuid', id: true, generated: true } } },
      ProductImage: {
        fields: {
          id: { type: 'uuid', id: true, generated: true },
          position: { type: 'int', required: true }
        },
        relations: { product: { entity: 'Product', cardinality: 'many-to-one', required: true } }
      }
    },
    aggregates: { Product: { root: 'Product', entities: ['Product', 'ProductImage'] } }
  };
  const index = (extra = {}) => ({ fields: ['product', 'position'], unique: true, ...extra });
  const ops = (errors) => ({
    operations: { addImage: { input: 'void', output: { entity: 'Product' }, errors } }
  });
  const run = (persistence, errors = []) =>
    idsOf(checkCrossRefs({ layers: { domain, 'use-cases': ops(errors), persistence } }), 'CHK-PERSIST-CHILD-UNIQUE-CODE');

  const avisos = run({ entities: { Product: {}, ProductImage: { indexes: [index()] } } });
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].message, /PRODUCT_IMAGE_PRODUCT_POSITION_ALREADY_EXISTS/);
  assert.match(avisos[0].message, /colección de Product/);

  // Declararlo lo cierra: dentro del padre el choque sí puede ser un error del cliente.
  assert.deepEqual(
    run({ entities: { Product: {}, ProductImage: { indexes: [index()] } } }, [
      { code: 'PRODUCT_POSITION_ALREADY_EXISTS', when: 'x', http: 409 }
    ]),
    []
  );

  // El condicionado NO entra aquí: tiene su propio id, con familia derivada de la condición.
  assert.deepEqual(
    run({
      entities: {
        Product: {},
        ProductImage: { indexes: [index({ when: { field: 'position', equals: 0 } })] }
      }
    }),
    []
  );

  // Un índice único que NO incluye la relación al padre es unicidad de servicio, no de colección.
  assert.deepEqual(
    run({ entities: { Product: {}, ProductImage: { indexes: [{ fields: ['position'], unique: true }] } } }),
    []
  );

  // Y el mismo índice sobre la RAÍZ tampoco: ahí `*_ALREADY_EXISTS` sí es verdad.
  assert.deepEqual(
    run({ entities: { Product: { indexes: [{ fields: ['id'], unique: true }] }, ProductImage: {} } }),
    []
  );
});

// --- los tres avisos que eran anónimos y ahora son decisiones con id (R2) ------
// Eran `warnings.push` sueltos: no se podían citar, contar ni aceptar. Como son decisiones
// no tomadas, necesitan id Y scope — el scope es la clave con la que se aceptan (o, para
// los no aceptables, con la que el mensaje nombra la unidad que hay que decidir).


test('CHK-USECASES-COLLECTION-NO-SORT: una colección sin sort, con el scope de su salida', () => {
  const hits = idsOf(run(sortLayers({ entity: 'Order', list: true })), 'CHK-USECASES-COLLECTION-NO-SORT');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].scope, 'use-cases.listOrders.output');
  assert.equal(idsOf(run(sortLayers({ entity: 'Order', list: true, sort: ['id'] })), 'CHK-USECASES-COLLECTION-NO-SORT').length, 0);
});

test('CHK-DEPS-NEED-NO-ONUNAVAILABLE: una necesidad sin política, con el scope de la necesidad', () => {
  const layers = depsLayers();
  delete need(layers).onUnavailable;
  const hits = idsOf(run(layers), 'CHK-DEPS-NEED-NO-ONUNAVAILABLE');
  assert.equal(hits.length, 1);
  assert.match(hits[0].scope, /^dependencies\.[\w-]+\.needs\.productPricing$/);
  assert.equal(idsOf(run(depsLayers()), 'CHK-DEPS-NEED-NO-ONUNAVAILABLE').length, 0);
});

test('CHK-API-NO-SECURITY: api sin security, una vez y sobre la capa', () => {
  const layers = {
    domain: baseDomain(),
    'use-cases': {},
    api: { endpoints: {} }
  };
  const hits = idsOf(run(layers), 'CHK-API-NO-SECURITY');
  assert.deepEqual(hits.map((hit) => hit.scope), ['api']);
  assert.equal(idsOf(run({ ...layers, security: { access: { default: 'public' } } }), 'CHK-API-NO-SECURITY').length, 0);
});

// ── CHK-API-CREATED-NO-READ (hallazgo 3 de R9) ─────────────────────────────────
// Un 201 lleva Location solo si alguna operación lee el recurso por id. La regla es la de
// `readingPath` del generador; estos casos fijan las dos formas de «leer» que no son un
// endpoint GET /x/{id} literal.

const createdLayers = ({ read, auto = false } = {}) => ({
  domain: { entities: { Order: entity() } },
  'use-cases': {
    operations: {
      placeOrder: {
        description: 'Registra un pedido.',
        kind: 'command',
        input: { fields: { sku: { type: 'string', required: true } } },
        output: { entity: 'Order' }
      },
      ...(read
        ? {
            getOrder: {
              description: 'Lee un pedido.',
              kind: 'query',
              input: { fields: { [read]: { type: 'uuid', required: true } } },
              output: { entity: 'Order' }
            }
          }
        : {})
    }
  },
  api: {
    auto,
    endpoints: {
      placeOrder: { method: 'POST', path: '/orders', successStatus: 201 },
      ...(read && !auto ? { getOrder: { method: 'GET', path: `/orders/{${read}}` } } : {})
    }
  }
});

const createdNoRead = (layers) => run(layers).findings.filter((f) => f.id === 'CHK-API-CREATED-NO-READ');

test('CHK-API-CREATED-NO-READ: sin lectura por id avisa, con scope por endpoint', () => {
  const hits = createdNoRead(createdLayers());
  assert.equal(hits.length, 1);
  assert.equal(hits[0].scope, 'api.endpoints.placeOrder');
});

test('CHK-API-CREATED-NO-READ: la lectura con {orderId} o con {id} cierra la pregunta', () => {
  assert.deepEqual(createdNoRead(createdLayers({ read: 'orderId' })), []);
  assert.deepEqual(createdNoRead(createdLayers({ read: 'id' })), []);
});

test('CHK-API-CREATED-NO-READ: con auto, un get<X> sin endpoint cuenta como lectura', () => {
  assert.deepEqual(createdNoRead(createdLayers({ read: 'id', auto: true })), []);
});

test('CHK-SCEN-RESCUE-UNCOVERED: una espera que saca una operación expuesta no es un estado en vuelo', () => {
  // La oferta de room-booking (R8): `offered` es destino de una transición, pero lo que la
  // tiene ahí es la decisión de un empleado (`acceptOffer`), no una réplica a medias.
  const domain = baseDomain();
  domain.entities.Order.fields.status = { type: 'enum', values: ['waiting', 'offered', 'done'] };
  domain.entities.Order.lifecycle = { field: 'status', transitions: { waiting: ['offered'], offered: ['done'], done: [] } };
  const layers = (exposed) => ({
    domain,
    'use-cases': {
      operations: {
        offerOrder: { kind: 'command', internal: true, transitions: [{ entity: 'Order', from: ['waiting'], to: 'offered' }] },
        ...(exposed
          ? { acceptOrder: { kind: 'command', errors: [{ code: 'NOPE', when: 'no', http: 409 }], transitions: [{ entity: 'Order', from: ['offered'], to: 'done' }] } }
          : {}),
        expireOrders: { kind: 'command', schedule: { cron: '* * * * *' }, transitions: [{ entity: 'Order', from: ['offered'], to: 'done' }] }
      }
    }
  });
  const scenarios = '## Flujos\n\n### FL-ORD-001: caduca\n**When** corre `expireOrders`.\n**Then** pasa a `done`.\n';
  const ids = (l) => checkCrossRefs({ layers: l, scenarios }).findings.filter((f) => f.id === 'CHK-SCEN-RESCUE-UNCOVERED');
  assert.equal(ids(layers(false)).length, 1, 'sin operación expuesta, offered es un estado en vuelo');
  assert.deepEqual(ids(layers(true)), [], 'con acceptOrder expuesta, offered es una espera con plazo');
});

// ─── DSL 2.18: stalledAfter enlaza el plazo de un rescate con un parámetro ─────

const stalledLayers = (stalledAfter, schedule = { cron: '0 * * * * *' }) => ({
  domain: {
    entities: {
      Job: entity(
        { status: { type: 'enum', values: ['queued', 'running', 'failed'], required: true } },
        { lifecycle: { field: 'status', initial: 'queued', transitions: { queued: ['running'], running: ['failed'] } } }
      )
    }
  },
  'use-cases': {
    operations: {
      sweepJobs: {
        description: 'Rescata los trabajos atascados.',
        kind: 'command',
        input: 'void',
        ...(schedule ? { schedule } : {}),
        transitions: [{ entity: 'Job', from: ['running'], to: 'failed', stalledAfter }]
      }
    }
  }
});
const stalledManifest = { parameters: { jobTimeoutMinutes: { type: 'int', description: 'Minutos de plazo.' } } };
const stalledIds = (result) => result.findings.filter((f) => f.id === 'CHK-USECASES-STALLED-AFTER-INVALID');

test('stalledAfter que nombra un parámetro int en un barrido: ningún hallazgo', () => {
  const result = checkCrossRefs({
    layers: stalledLayers({ parameter: 'jobTimeoutMinutes', unit: 'minutes' }),
    manifest: stalledManifest
  });
  assert.deepEqual(stalledIds(result), []);
});

test('stalledAfter: parámetro ausente, de otro tipo, o fuera de un barrido es error', () => {
  const unknown = checkCrossRefs({ layers: stalledLayers({ parameter: 'otro', unit: 'minutes' }), manifest: stalledManifest });
  assert.equal(stalledIds(unknown).length, 1);
  assert.match(stalledIds(unknown)[0].message, /no declara/);

  const notInt = checkCrossRefs({
    layers: stalledLayers({ parameter: 'jobTimeoutMinutes', unit: 'minutes' }),
    manifest: { parameters: { jobTimeoutMinutes: { type: 'string', description: 'Un texto cualquiera.' } } }
  });
  assert.match(stalledIds(notInt)[0].message, /es de tipo string/);

  const noSweep = checkCrossRefs({
    layers: stalledLayers({ parameter: 'jobTimeoutMinutes', unit: 'minutes' }, null),
    manifest: stalledManifest
  });
  assert.match(stalledIds(noSweep)[0].message, /no es un barrido/);
});

// ─── payload-field frente a la clave natural ────────────────────────────────────────
// La guarda de una clave en el cuerpo la decide el NOMBRE: es la constraint si `keyField` está en
// la naturalKey de la entidad que se escribe, y un almacén de claves si no. En la corrida
// user-profile (2026-10-01) el input se llamaba `callerSubject` y la naturalKey `[subject]`: el
// diseño daba por guarda la constraint y el generador emitió el almacén sin que nada lo dijera.

function provisionLayers(keyField) {
  return {
    domain: {
      entities: {
        Profile: entity({ subject: { type: 'string', required: true } })
      },
      aggregates: { Profile: { root: 'Profile' } }
    },
    persistence: { entities: { Profile: { naturalKey: ['subject'] } } },
    'use-cases': {
      operations: {
        provisionProfile: {
          description: 'Crea el perfil del titular la primera vez.',
          kind: 'command',
          internal: true,
          input: {
            fields: {
              subject: { type: 'string', required: true },
              callerSubject: { type: 'string', required: true }
            }
          },
          output: { entity: 'Profile' },
          idempotency: { keySource: 'payload-field', keyField }
        }
      }
    }
  };
}

const keyFieldFindings = (layers) =>
  run(layers).findings.filter((f) => f.id === 'CHK-USECASES-IDEM-KEYFIELD-NOT-NATURAL');

test('payload-field cuyo keyField no está en la naturalKey avisa: la guarda será un almacén', () => {
  const findings = keyFieldFindings(provisionLayers('callerSubject'));
  assert.deepEqual(
    findings.map((f) => [f.id, f.scope]),
    [['CHK-USECASES-IDEM-KEYFIELD-NOT-NATURAL', 'use-cases.provisionProfile.idempotency']]
  );
  assert.match(findings[0].message, /'callerSubject' no participa en la naturalKey de Profile \(\[subject\]\)/);
});

test('con el keyField dentro de la naturalKey no avisa: la constraint es la guarda', () => {
  assert.deepEqual(keyFieldFindings(provisionLayers('subject')), []);
});

test('sin naturalKey en la entidad no avisa: el almacén es la única guarda posible', () => {
  const layers = provisionLayers('callerSubject');
  delete layers.persistence.entities.Profile.naturalKey;
  assert.deepEqual(keyFieldFindings(layers), []);
});

test('la entidad que se escribe sale también de las transitions', () => {
  // Una operación sin payload de entidad pero que mueve una sola: la guarda se resuelve igual.
  const layers = provisionLayers('callerSubject');
  const op = layers['use-cases'].operations.provisionProfile;
  op.output = 'void';
  layers.domain.entities.Profile.fields.status = { type: 'enum', values: ['draft', 'complete'], required: true };
  layers.domain.entities.Profile.lifecycle = { field: 'status', transitions: { draft: ['complete'], complete: [] } };
  op.transitions = [{ entity: 'Profile', from: ['draft'], to: 'complete' }];
  assert.equal(keyFieldFindings(layers).length, 1);
});

// DSL 2.24: `storedIn`, el enlace que faltaba cuando la clave del input acaba en un campo que se llama
// de otra forma. Con él la guarda es la constraint aunque `keyField` no esté en la naturalKey.

const storedInLayers = (storedIn) => {
  const layers = provisionLayers('callerSubject');
  layers['use-cases'].operations.provisionProfile.idempotency.storedIn = storedIn;
  return layers;
};
const idemFindings = (layers) =>
  [...run(layers).findings, ...run(layers).obligations]
    .filter((f) => /^(CHK-USECASES-IDEM-|OBL-IDEM-)/.test(f.id))
    .map((f) => f.id);

test('storedIn dentro de la naturalKey: la constraint es la guarda, sin aviso ni obligaciones de almacén', () => {
  // Ni el aviso del keyField (storedIn lo cierra) ni la carrera y la reutilización, que con la
  // guarda por clave natural el generador no emite (idempotencyOutcomeCodes).
  assert.deepEqual(idemFindings(storedInLayers('subject')), []);
  assert.deepEqual(run(storedInLayers('subject')).errors, []);
});

test('sin storedIn, la misma operación abre el aviso y las dos obligaciones del almacén', () => {
  assert.deepEqual(idemFindings(provisionLayers('callerSubject')).sort(), [
    'CHK-USECASES-IDEM-KEYFIELD-NOT-NATURAL',
    'OBL-IDEM-RACE-CODE',
    'OBL-IDEM-REUSE-CODE'
  ]);
  assert.match(
    keyFieldFindings(provisionLayers('callerSubject'))[0].message,
    /storedIn: <campo de la naturalKey>/
  );
});

test('storedIn que no es un campo de la entidad escrita es error, y no avisa además del keyField', () => {
  const ids = run(storedInLayers('noExiste')).findings.map((f) => f.id);
  assert.deepEqual(ids.filter((id) => id.startsWith('CHK-USECASES-IDEM-')), ['CHK-USECASES-IDEM-STOREDIN-UNKNOWN']);
});

test('storedIn sin entidad resoluble es error: no hay campo que pueda nombrar', () => {
  const layers = storedInLayers('subject');
  layers['use-cases'].operations.provisionProfile.output = 'void';
  const ids = run(layers).findings.map((f) => f.id);
  assert.ok(ids.includes('CHK-USECASES-IDEM-STOREDIN-UNKNOWN'), ids.join(', '));
});

test('storedIn fuera de la naturalKey es error: no lleva a ninguna guarda', () => {
  const layers = storedInLayers('callerSubject');
  layers.domain.entities.Profile.fields.callerSubject = { type: 'string' };
  const ids = run(layers).findings.map((f) => f.id);
  assert.deepEqual(ids.filter((id) => id.startsWith('CHK-USECASES-IDEM-')), ['CHK-USECASES-IDEM-STOREDIN-NOT-NATURAL']);
  // Y con la entidad sin naturalKey, lo mismo: el mensaje lo dice.
  delete layers.persistence.entities.Profile.naturalKey;
  const finding = run(layers).findings.find((f) => f.id === 'CHK-USECASES-IDEM-STOREDIN-NOT-NATURAL');
  assert.match(finding.message, /no declara ninguna/);
});

// ─── payments (DSL 2.19) ────────────────────────────────────────────────────
//
// El corpus de mutaciones falsa cada CHK-PAYMENTS-* aislado. Aquí van los casos que el corpus no
// distingue: las direcciones alternativas de una misma regla y las salidas legítimas.

const paymentsDesign = () => {
  const payment = entity({
    chargeRequestId: { type: 'string', required: true },
    gatewayPaymentId: { type: 'string' },
    requestedAt: { type: 'timestamp', required: true },
    status: { type: 'PaymentStatus', required: true },
  }, { lifecycle: { field: 'status', transitions: { pending: ['captured', 'failed'], captured: [], failed: [] } } });
  const outcome = (to) => ({
    kind: 'command', internal: true, input: 'void', output: 'void',
    transitions: [{ entity: 'Payment', from: ['pending'], to }],
  });
  return {
    domain: {
      types: { PaymentStatus: { values: ['pending', 'captured', 'failed'] } },
      entities: { Payment: payment },
      aggregates: { Payment: { root: 'Payment' } },
    },
    'use-cases': {
      operations: {
        pay: {
          kind: 'command',
          input: { fields: {
            chargeRequestId: { type: 'string', required: true },
            amount: { type: 'decimal', required: true },
            paymentToken: { type: 'string', required: true },
          } },
          output: { entity: 'Payment' },
        },
        markCaptured: outcome('captured'),
        markFailed: outcome('failed'),
        sweep: { kind: 'command', input: 'void', output: 'void', schedule: { cron: '*/5 * * * *' } },
      },
    },
    persistence: { entities: { Payment: { naturalKey: ['chargeRequestId'] } } },
    payments: {
      description: 'Cobra en el acto.',
      flow: 'single-step',
      record: { entity: 'Payment', gatewayRef: 'gatewayPaymentId', awaitingSince: 'requestedAt' },
      charge: {
        operation: 'pay', reference: 'chargeRequestId', amount: 'amount',
        currency: { parameter: 'currency' }, source: { token: 'paymentToken' },
      },
      outcomes: { captured: 'markCaptured', failed: 'markFailed' },
      reconciliation: { sweep: 'sweep', unansweredAfterSeconds: 600 },
    },
  };
};
const paymentIds = (layers, manifest = { parameters: { currency: { type: 'string' } } }) =>
  checkCrossRefs({ layers, manifest }).findings.map((f) => f.id).filter((id) => id.startsWith('CHK-PAYMENTS-'));

test('payments: un cobro en el acto bien enlazado no dispara nada de la capa', () => {
  assert.deepEqual(paymentIds(paymentsDesign()), []);
});

test('payments: la moneda que sale de un parámetro que el manifiesto no declara', () => {
  assert.deepEqual(paymentIds(paymentsDesign(), { parameters: {} }), ['CHK-PAYMENTS-FIELD-UNKNOWN']);
});

test('payments: single-step con captura es el flujo equivocado, no una capacidad', () => {
  const layers = paymentsDesign();
  layers.payments.capture = { operation: 'pay' };
  assert.deepEqual(paymentIds(layers), ['CHK-PAYMENTS-FLOW-MISMATCH']);
});

test('payments: la referencia unique en domain también es guarda permanente', () => {
  const layers = paymentsDesign();
  delete layers.persistence.entities.Payment.naturalKey;
  assert.deepEqual(paymentIds(layers), ['CHK-PAYMENTS-REFERENCE-UNGUARDED']);
  layers.domain.entities.Payment.fields.chargeRequestId.unique = true;
  assert.deepEqual(paymentIds(layers), []);
});

test('payments: off-session en las dos direcciones', () => {
  const layers = paymentsDesign();
  layers.payments.charge.source.saved = 'paymentToken';
  assert.deepEqual(paymentIds(layers), ['CHK-PAYMENTS-CAPABILITY-UNBACKED'], 'un medio guardado sin la capacidad');
  delete layers.payments.charge.source.saved;
  layers.payments.capabilities = ['off-session'];
  assert.deepEqual(
    paymentIds(layers),
    ['CHK-PAYMENTS-CAPABILITY-UNBACKED', 'CHK-PAYMENTS-CAPABILITY-UNBACKED'],
    'la capacidad sin savePaymentMethod ni charge.source.saved'
  );
});

test('CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED: con UNA sola unicidad, un 409 de la entidad que no se deja deducir avisa', () => {
  // La forma de job-dispatch-cycles v1.0.0 (corrida 10e): el duplicado declarado como JOB_ALREADY_ENQUEUED.
  const domain = {
    entities: {
      Job: { fields: { id: { type: 'uuid', id: true, generated: true }, reference: { type: 'string', required: true } } }
    }
  };
  const run = (spec, errors) =>
    checkCrossRefs({
      layers: {
        domain,
        'use-cases': { operations: { enqueueJob: { input: 'void', output: { entity: 'Job' }, errors } } },
        persistence: { entities: { Job: spec } }
      }
    });
  const conflict = (code) => [{ code, when: 'x', http: 409 }];

  const unnamed = idsOf(run({ naturalKey: ['reference'] }, conflict('JOB_ALREADY_ENQUEUED')), 'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED');
  assert.deepEqual(unnamed.map((f) => f.scope), ['persistence.entities.Job.naturalKey']);
  assert.match(unnamed[0].message, /JOB_REFERENCE_ALREADY_EXISTS/);

  // Nombrarlo lo cierra; y lo que el generador sí deduce (por los campos o por el único *_ALREADY_EXISTS), no avisa.
  assert.deepEqual(idsOf(run({ naturalKey: ['reference'], naturalKeyError: 'JOB_ALREADY_ENQUEUED' }, conflict('JOB_ALREADY_ENQUEUED')), 'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED'), []);
  assert.deepEqual(idsOf(run({ naturalKey: ['reference'] }, conflict('JOB_REFERENCE_ALREADY_EXISTS')), 'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED'), []);
  assert.deepEqual(idsOf(run({ naturalKey: ['reference'] }, conflict('JOB_ALREADY_EXISTS')), 'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED'), []);
  // Sin 409 declarados el canónico es el default seguro; y los 409 de otro mecanismo (idempotencia,
  // concurrencia, transición) no pueden ser esta colisión.
  assert.deepEqual(idsOf(run({ naturalKey: ['reference'] }, []), 'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED'), []);
  assert.deepEqual(idsOf(run({ naturalKey: ['reference'] }, conflict('IDEMPOTENCY_KEY_IN_PROGRESS')), 'CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED'), []);
});

test('CHK-SCEN-ROUTE-UNSERVED: la ruta del escenario tiene que llevar el prefijo que se sirve', () => {
  const layers = (basePath) => ({
    domain: { entities: { Job: { fields: { id: { type: 'uuid', id: true, generated: true } } } } },
    'use-cases': { operations: { getJob: { kind: 'query', input: { fields: { id: { type: 'uuid', required: true } } }, output: { entity: 'Job' } } } },
    api: { basePath, endpoints: { getJob: { method: 'GET', path: '/jobs/{id}' } } }
  });
  const doc = (route) => `# x\n\n## Flujos\n\n### FL-JOB-001: se consulta\n\n**When**: \`GET ${route}\`.\n**Then**:\n1. Status \`200\`.\n`;
  const run = (basePath, route) =>
    idsOf(checkCrossRefs({ layers: layers(basePath), scenarios: doc(route), manifest: { service: { name: 'jobs' } } }), 'CHK-SCEN-ROUTE-UNSERVED');

  // basePath sin versión: el generador sirve /api/v1 (docs/dsl/api.md).
  const unserved = run('/api', '/api/jobs/{id}');
  assert.equal(unserved.length, 1);
  assert.match(unserved[0].message, /\/api\/v1\/jobs\/\{id\}/);
  assert.deepEqual(run('/api', '/api/v1/jobs/{id}'), []);
  // Un basePath ya versionado se respeta tal cual.
  assert.deepEqual(run('/api/v2', '/api/v2/jobs/{id}'), []);
  assert.equal(run('/api/v2', '/api/v1/jobs/{id}').length, 1);
  // Lo que no es una ruta del diseño no se juzga.
  assert.deepEqual(run('/api', '/health'), []);
});

// --- CHK-MSG-RETRY-AFTER-CLAIM: reintentos muertos tras el reclamo (DSL 2.24, inc. 3) ---
//
// Sin guarda en el dominio, el listener reclama el mensaje ANTES de despachar (`tryRecord`) y el
// reintento de un fallo posterior lo confirma como duplicado sin ejecutar nada. La pregunta «¿hay
// guarda?» es `domainGuardKind`, la misma que decide el orden en el generador.

const retryAfterClaim = (layers) =>
  run(layers).findings.filter((f) => f.id === 'CHK-MSG-RETRY-AFTER-CLAIM');

const claimLayers = ({ onFailure = { retry: { maxAttempts: 3 }, deadLetter: true }, op = {}, contract, persistence } = {}) => ({
  domain: {
    entities: {
      Product: entity({ sku: { type: 'string', required: true }, dedupeKey: { type: 'string', required: true } })
    }
  },
  'use-cases': {
    operations: {
      retireProduct: {
        kind: 'command',
        internal: true,
        input: { fields: { eventId: { type: 'string', required: true } } },
        output: { entity: 'Product' },
        ...op
      }
    }
  },
  ...(persistence ? { persistence } : {}),
  messaging: {
    subscriptions: {
      StockDepleted: {
        source: 'inventory-service',
        payload: { eventId: { type: 'string', required: true } },
        ...(contract ? { contract } : {}),
        triggers: 'retireProduct',
        onFailure
      }
    }
  }
});

test('CHK-MSG-RETRY-AFTER-CLAIM: reintentar sobre una operación sin guarda avisa, por suscripción', () => {
  const found = retryAfterClaim(claimLayers());
  assert.equal(found.length, 1);
  assert.equal(found[0].scope, 'messaging.subscriptions.StockDepleted');
  assert.match(found[0].message, /storedIn/);
  assert.match(found[0].message, /decisions\.yaml/);
});

test('CHK-MSG-RETRY-AFTER-CLAIM: sin reintentos no hay nada que muera', () => {
  assert.deepEqual(retryAfterClaim(claimLayers({ onFailure: { deadLetter: true } })), []);
  assert.deepEqual(retryAfterClaim(claimLayers({ onFailure: { retry: { maxAttempts: 1 }, deadLetter: true } })), []);
});

test('CHK-MSG-RETRY-AFTER-CLAIM: una transición del lifecycle es guarda', () => {
  const op = { transitions: [{ entity: 'Product', from: ['active'], to: 'retired' }] };
  assert.deepEqual(retryAfterClaim(claimLayers({ op })), []);
});

test('CHK-MSG-RETRY-AFTER-CLAIM: la clave natural es guarda, con storedIn si la clave se guarda en otro campo', () => {
  const persistence = { entities: { Product: { naturalKey: ['dedupeKey'] } } };
  const sinStoredIn = { idempotency: { keySource: 'payload-field', keyField: 'eventId' } };
  const conStoredIn = { idempotency: { keySource: 'payload-field', keyField: 'eventId', storedIn: 'dedupeKey' } };
  assert.equal(retryAfterClaim(claimLayers({ op: sinStoredIn, persistence })).length, 1);
  assert.deepEqual(retryAfterClaim(claimLayers({ op: conStoredIn, persistence })), []);
});

test('CHK-MSG-RETRY-AFTER-CLAIM: el cobro de payments es guarda', () => {
  const layers = claimLayers();
  layers.payments = { charge: { operation: 'retireProduct' } };
  assert.deepEqual(retryAfterClaim(layers), []);
});

test('CHK-MSG-RETRY-AFTER-CLAIM: sin deduplicación en el listener no hay reclamo (lo dice otro error)', () => {
  const found = retryAfterClaim(claimLayers({ contract: { envelope: 'none' } }));
  assert.deepEqual(found, []);
});

// --- CHK-SCEN-IDEM-RACE y la guarda por clave natural (DSL 2.24, inc. 5) ---
//
// Sin puerta HTTP y guardada por su clave natural, la carrera de dos entregas la arbitra la misma
// constraint que la reentrega y el escenario no podría fallar: no se pide. Por HTTP sí, porque el
// perdedor se lleva el conflicto de la unicidad y eso lo ve el cliente.

const SIN_CARRERA = '### FL-RET-001: retirada por evento\n\n**When** llega StockDepleted y se ejecuta retireProduct.\n**Then** el producto queda retirado.\n';
const raceFindings = (layers) =>
  checkCrossRefs({ layers, scenarios: SIN_CARRERA }).findings.filter((f) => f.id === 'CHK-SCEN-IDEM-RACE');
const naturalKeyGuarded = { idempotency: { keySource: 'payload-field', keyField: 'eventId', storedIn: 'dedupeKey' } };
const naturalKeyPersistence = { entities: { Product: { naturalKey: ['dedupeKey'] } } };

test('CHK-SCEN-IDEM-RACE: sin puerta HTTP y guardada por la clave natural no pide la carrera', () => {
  assert.deepEqual(raceFindings(claimLayers({ op: naturalKeyGuarded, persistence: naturalKeyPersistence })), []);
});

test('CHK-SCEN-IDEM-RACE: sin puerta HTTP pero sin guarda por clave natural, la sigue pidiendo', () => {
  const sinStoredIn = { idempotency: { keySource: 'payload-field', keyField: 'eventId' } };
  assert.equal(raceFindings(claimLayers({ op: sinStoredIn, persistence: naturalKeyPersistence })).length, 1);
});

test('CHK-SCEN-IDEM-RACE: con puerta HTTP la pide aunque la guarda sea la clave natural', () => {
  const layers = claimLayers({ op: { ...naturalKeyGuarded, internal: false }, persistence: naturalKeyPersistence });
  layers.api = { endpoints: { retireProduct: { method: 'POST', path: '/products/retirements', successStatus: 201 } } };
  assert.equal(raceFindings(layers).length, 1);
});
