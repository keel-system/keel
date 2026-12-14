// Montar un workspace de diseño para los tests de keel-dotnet.
//
// Las fixtures son las MISMAS que usan keel-spring y keel-nest (fixtures/designs/ en la raíz del
// monorepo): el objetivo es que el mismo diseño genere servidores equivalentes con los tres generadores.
// Mientras la frontera de keel-dotnet no cubra una capa, los tests derivan de una fixture real el diseño
// que sí puede generar, quitando esas capas (`withoutLayers`), en vez de inventarse uno.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './tmp.js';
import { FINDER_DESIGNS, SEARCH_DESIGNS } from '../../../keel-core/test/helpers/finder-designs.js';
import { CONDITIONAL_WRITE_DESIGNS } from '../../../keel-core/test/helpers/conditional-write-designs.js';
import { READ_SCOPE_DESIGNS } from '../../../keel-core/test/helpers/read-scope-designs.js';
import { IDENTITY_DESIGNS } from '../../../keel-core/test/helpers/identity-designs.js';
import { DATA_LIFECYCLE_DESIGNS } from '../../../keel-core/test/helpers/data-lifecycle-designs.js';
import { HISTORY_DESIGNS } from '../../../keel-core/test/helpers/history-designs.js';
import { BATCH_DESIGNS, BATCH_JOB_DESIGNS, BATCH_KEY_DESIGNS } from '../../../keel-core/test/helpers/batch-designs.js';
import { ENTITY_CHECK_DESIGNS } from '../../../keel-core/test/helpers/entity-check-designs.js';
import { CHILD_CONDITIONAL_DESIGNS } from '../../../keel-core/test/helpers/child-conditional-designs.js';
import { ENUM_KEY_DESIGNS } from '../../../keel-core/test/helpers/enum-key-designs.js';
import { OPTIONAL_VO_DESIGNS } from '../../../keel-core/test/helpers/optional-vo-designs.js';
import { INTERNAL_UNIQUE_DESIGNS } from '../../../keel-core/test/helpers/internal-unique-designs.js';
import { subjectsBeyond } from '../../../keel-core/test/helpers/subjects.js';
import { ENUM_SHADOW_DESIGNS } from '../../../keel-core/test/helpers/enum-shadow-designs.js';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.join(here, '..', '..', '..');
export const FIXTURES_DIR = path.join(repoRoot, 'fixtures', 'designs');

/** Un workspace Keel vacío: basta el marcador que comprueba `isKeelWorkspace`. */
export function makeWorkspace(prefix = 'keel-dotnet-') {
  const dir = tmpDir(prefix);
  fs.mkdirSync(path.join(dir, 'schema'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'schema', 'service.schema.json'), '{}');
  return dir;
}

/**
 * Copia la fixture `name` a `specs/<name>` del workspace quitando `withoutLayers` del manifiesto y de
 * disco. Devuelve la ruta del diseño.
 */
export function mountDesign(workspace, name, { withoutLayers = [] } = {}) {
  const specDir = path.join(workspace, 'specs', name);
  fs.cpSync(path.join(FIXTURES_DIR, name), specDir, { recursive: true });
  const manifestFile = path.join(specDir, 'service.keel.yaml');
  let manifest = fs.readFileSync(manifestFile, 'utf8');
  for (const layer of withoutLayers) {
    const line = new RegExp(`^\\s*${layer}:\\s*(\\S+)\\s*$`, 'm');
    const match = manifest.match(line);
    if (!match) throw new Error(`${name} no declara la capa ${layer}`);
    fs.rmSync(path.join(specDir, match[1]));
    manifest = manifest.replace(line, '').replace(/\n{2,}$/, '\n');
  }
  fs.writeFileSync(manifestFile, manifest);
  return specDir;
}

/** El diseño que keel-dotnet sabe generar entero: product-catalog, con su persistencia relacional (incremento 6). */
export const DOTNET_READY_DESIGN = { name: 'product-catalog', withoutLayers: [] };

/** Ejecuta un comando de la CLI en `workspace`, en silencio, y devuelve su exitCode y lo que imprimió. */
export async function runCommand(workspace, command, ...args) {
  const cwd = process.cwd();
  const exitCode = process.exitCode;
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const output = [];
  console.log = console.warn = console.error = (...parts) => output.push(parts.join(' '));
  process.chdir(workspace);
  process.exitCode = undefined;
  try {
    await command(...args);
    return { exitCode: process.exitCode, output: output.join('\n') };
  } finally {
    process.chdir(cwd);
    process.exitCode = exitCode;
    Object.assign(console, saved);
  }
}

/**
 * Las ramas del DSL que ninguna fixture declara y keel-dotnet genera (incremento 16): un parche en memoria sobre una
 * fixture real. Las recorren `uncovered-branches.test.js` (la rama en lo emitido, sin red) y cs-check, que las compila
 * y ejecuta sus pruebas emitidas como variantes DERIVED. `mutate(manifest, layers, name)` es la firma de cs-check: el
 * nombre del servicio es el namespace raíz, y dos variantes de la misma fixture no pueden chocar.
 */
const replicaOf = (layers) => Object.values(layers.dependencies.dependencies.pricing.needs).find((need) => need.replica).replica;
const DEGRADED_REPLICA = 'Se cotiza sin precio del proveedor y la ficha lo dice.';
const DEGRADED_ACTIVATION = 'El producto queda sin reindexar hasta el próximo cambio; la búsqueda lo encuentra con sus datos viejos.';
const BRANCHES_BY_HAND = [
  // Las dos formas de la corrida order de prueba-gelsa que ninguna fixture tiene, la misma silueta que keel-nest: la
  // réplica cuya clave es la identidad (G6: se busca por FindById y su lote va por FindAllById) y la activación HTTP que
  // deja esperando (G5: se despacha sin transacción).
  {
    name: 'catalog-gelsa-order',
    from: 'catalog-extended',
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      replicaOf(layers).keyField = 'id';
      layers.dependencies.dependencies.compliance.activations.recordWithdrawal.awaits = 'acknowledgement';
    }
  },
  {
    name: 'catalog-extended-replica-fail',
    from: 'catalog-extended',
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      replicaOf(layers).onMiss = { action: 'fail', error: 'PRICE_UNAVAILABLE' };
    }
  },
  {
    name: 'catalog-extended-replica-degrade',
    from: 'catalog-extended',
    prose: DEGRADED_REPLICA,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      replicaOf(layers).onMiss = { action: 'degrade', degradedTo: DEGRADED_REPLICA };
    }
  },
  {
    name: 'catalog-extended-activation-degrade',
    from: 'catalog-extended',
    prose: DEGRADED_ACTIVATION,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      layers.dependencies.dependencies['search-index'].activations.indexProduct.onFailure = { action: 'degrade', degradedTo: DEGRADED_ACTIVATION };
    }
  },
  {
    // Un value object compuesto en el cuerpo y en la respuesta de una llamada saliente (el mismo parche que keel-nest).
    name: 'stock-reservation-compuesto-saliente',
    from: 'stock-reservation',
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      layers.domain.types.Refund = {
        description: 'Importe devuelto.',
        fields: { amount: { type: 'decimal', required: true }, currency: { type: 'string', required: true } }
      };
      const calls = layers['http-clients'].clients.inventory.calls;
      calls.cancelStock.response.fields.refund = { type: 'Refund' };
      calls.reportRefund = {
        contract: 'POST /stock/refunds informa de un reembolso y devuelve { accepted, refunds }.',
        method: 'POST',
        path: '/stock/refunds',
        request: { body: { refund: { type: 'Refund', required: true }, history: { type: 'Refund', list: true } } },
        response: { fields: { accepted: { type: 'boolean', required: true }, refunds: { type: 'Refund', list: true } } }
      };
    }
  },
  // `audit.authorship: declared`: la autoría la declara el dominio (raíz e hija) y el adaptador la estampa. El alta la deja
  // vacía, y vacía es AUSENTE: con `??=` se guardaba "" en lugar del actor (corrida catalog-dotnet del registry,
  // 2026-10-19). La miden db-check y doc-check.
  ...[
    { name: 'mailer-author', from: 'notification-mailer' },
    { name: 'mailer-mongo-author', from: 'notification-mailer-mongo' }
  ].map(({ name, from }) => ({
    name,
    from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      layers.persistence.audit = { ...(layers.persistence.audit ?? {}), authorship: 'declared' };
      for (const entity of ['Template', 'TemplateVariable']) {
        layers.domain.entities[entity].fields.createdBy = { type: 'string', generated: true };
        layers.domain.entities[entity].fields.updatedBy = { type: 'string', generated: true };
      }
    }
  })),
  // `optimisticLocking: declared`: la raíz porta el bloqueo en el `lockVersion` que declara su dominio, en los dos
  // modelos. Declarado `int`, el dominio salía sin null y el `expected is null` del Save no compilaba (corrida
  // catalog-dotnet del registry, 2026-10-19).
  // Nombres cortos: la ruta de la variante dentro de cs-check pasa de 260 y Roslyn no deja la DLL (MSB3030).
  ...[
    { name: 'product-catalog-declared-lock', from: 'product-catalog', root: 'Product' },
    { name: 'mailer-mongo-lock', from: 'notification-mailer-mongo', root: 'Template' }
  ].map(({ name, from, root }) => ({
    name,
    from,
    root,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      layers.persistence.consistency = { ...(layers.persistence.consistency ?? {}), optimisticLocking: 'declared' };
      layers.domain.entities[root].fields.lockVersion = { type: 'int', generated: true };
    }
  })),
  // Una hija con una clave única GLOBAL (keel-core/gen/internal-unique.js), en los dos modelos: `ExistsBy<Campo>` en el
  // puerto de la raíz (corrida payment-dotnet, 2026-11-27). Los MISMOS diseños que recorren los otros tres.
  // Y una raíz con clave natural ENUM (enum-key-designs.js; corrida notifications-spring, 2026-12-02).
  // Y un value object persistido con campos opcionales (optional-vo-designs.js).
  // Y las dos formas de un enum que no compilaban (enum-shadow-designs.js; corrida notifications-dotnet, 2026-12-03, G28 y
  // G29): el campo opcional que se llama como su enum en un check, y el relevo de una hija condicionada por un enum.
  ...[...INTERNAL_UNIQUE_DESIGNS, ...ENUM_KEY_DESIGNS, ...OPTIONAL_VO_DESIGNS, ...ENUM_SHADOW_DESIGNS].map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // Los finders de las búsquedas (DSL 2.22) en las formas que catalog-extended no declara: los diseños de
  // keel-core/test/helpers/finder-designs.js, los MISMOS que mide keel-nest. Los ejecutan db-check y doc-check.
  ...FINDER_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // La escritura condicional (DSL 2.25, PLAN-DSL-225-ESCRITURA-CONDICIONAL.md): los diseños de
  // keel-core/test/helpers/conditional-write-designs.js, relacional y documental, los MISMOS que medirán los otros tres.
  ...CONDITIONAL_WRITE_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // La lectura acotada (DSL 2.27, PLAN-DSL-227-LECTURA-ACOTADA.md): los diseños de keel-core/test/helpers/read-scope-designs.js,
  // los MISMOS que miden keel-spring y keel-nest, conduit-optional (level: optional) incluido.
  ...READ_SCOPE_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // El ciclo de vida del dato (DSL 2.28, PLAN-DSL-228-CICLO-DE-VIDA.md): los diseños de
  // keel-core/test/helpers/data-lifecycle-designs.js, los MISMOS que miden keel-spring y keel-nest.
  ...DATA_LIFECYCLE_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // El historial de cambios (DSL 2.29, PLAN-DSL-229-HISTORIAL.md): los diseños de keel-core/test/helpers/history-designs.js,
  // los MISMOS que miden keel-spring y keel-nest. Ninguna fixture lo declara hasta el incremento 6.
  ...HISTORY_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // Los lotes (DSL 2.30, PLAN-DSL-230-LOTES.md): los diseños de keel-core/test/helpers/batch-designs.js, los MISMOS que
  // miden keel-spring y keel-nest (por elemento relacional y documental, y todo o nada). Ninguna fixture los declara hasta
  // el incremento 11. Y los asíncronos (fase B, BATCH_JOB_DESIGNS), desde el incremento 8, y los síncronos con clave
  // (D15, BATCH_KEY_DESIGNS), desde el 10b.
  ...[...BATCH_DESIGNS, ...BATCH_JOB_DESIGNS, ...BATCH_KEY_DESIGNS].map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // La guarda del agregado (DSL 2.31, PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md): el sujeto de
  // keel-core/test/helpers/entity-check-designs.js, el MISMO que miden keel-spring y keel-nest. Ninguna fixture lo declara
  // hasta el incremento A8.
  ...ENTITY_CHECK_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // La búsqueda de 2.32 (in, ne, search y sortable): catalog-search y su gemelo documental, los MISMOS que miden
  // keel-spring y keel-nest. Los ejecutan db-check y doc-check (FS-* y SO-*).
  ...SEARCH_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  // El relevo de un índice único condicionado sobre una HIJA (G12, corrida payment-dotnet 2026-11-30): el MISMO sujeto que
  // mide keel-nest. Lo ejecuta db-check (las sondas del relevo, `--sabotage=child-relief`).
  ...CHILD_CONDITIONAL_DESIGNS.map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  })),
  {
    // La captura PARCIAL: payment-checkout captura siempre entero porque MercadoPago no la cubre; sobre Stripe sí.
    name: 'payment-checkout-partial-capture',
    from: 'payment-checkout',
    paymentGateway: 'stripe',
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      const operation = layers['use-cases'].operations.capturePayment;
      operation.input.fields.amount = { ...layers['use-cases'].operations.refundPayment.input.fields.amount };
      operation.rules = operation.rules.map((rule) => (rule === 'Se captura el importe entero autorizado.' ? 'Se captura el importe pedido, o el entero si no se pide.' : rule));
      layers.payments.capture.amount = 'amount';
      layers.payments.capabilities = [...layers.payments.capabilities, 'partial-capture'];
    }
  }
];

/**
 * Los sujetos compartidos que keel-dotnet NO compila, cada uno con su motivo (`keel-core/test/helpers/subjects.js`). Vacío: todo
 * sujeto del índice entra en UNCOVERED_BRANCHES, los que no trae a mano con la adaptación por defecto (su nombre como nombre
 * del servicio, que es el namespace raíz). Lo vigila `test/subjects-registered.test.js`.
 */
export const SUBJECT_EXCLUSIONS = {};

export const UNCOVERED_BRANCHES = [
  ...BRANCHES_BY_HAND,
  ...subjectsBeyond(BRANCHES_BY_HAND.map((branch) => branch.name), SUBJECT_EXCLUSIONS).map((design) => ({
    name: design.name,
    from: design.from,
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  }))
];

/** Las fixtures compartidas (las que tienen manifiesto). */
export function fixtureNames() {
  return fs.readdirSync(FIXTURES_DIR).filter((name) => fs.existsSync(path.join(FIXTURES_DIR, name, 'service.keel.yaml')));
}

/**
 * El plan (modelo + árbol en memoria) de una fixture ENTERA, sin pasar por la frontera: el dominio y la
 * aplicación se emiten para cualquier diseño aunque `build` todavía rechace alguna de sus capas.
 * `mutate(manifest, layers)` deriva una variante en memoria.
 */
export async function planFixture(name, { mutate = null, stack = null } = {}) {
  const { loadService } = await import('@keel-system/keel-core');
  const { planService } = await import('../../src/scaffold/index.js');
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
  if (mutate) mutate(manifest, layers);
  // Un lote exige api y persistence, y el asíncrono security (DSL 2.30): product-catalog sin una de ellas es la v1.1.0,
  // sin sus lotes (inc. 11 de PLAN-DSL-230-LOTES.md). Solo si los lotes son los SUYOS (sigue su importCatalog): los sujetos
  // de BATCH_DESIGNS derivan de product-catalog, quitan los suyos y declaran otros, y el síncrono con clave no lleva security.
  if (name === 'product-catalog' && layers['use-cases']?.operations?.importCatalog && ['api', 'persistence', 'security'].some((layer) => !manifest.layers[layer] || !layers[layer])) {
    const { withoutBatches } = await import('../../../keel-core/test/helpers/batch-designs.js');
    withoutBatches(layers);
    delete manifest.layers.security;
  }
  return planService({ manifest, layers, workspace: FIXTURES_DIR, stack });
}

/** Las fixtures RELACIONALES (las documentales declaran `model: document` y van a MongoDB): las que se generan también sobre MySQL. */
export const MYSQL_FIXTURES = [
  'catalog-extended',
  'job-dispatch',
  'job-dispatch-cycles',
  'metering-digest',
  'notification-mailer',
  'payment-checkout',
  'payout-runs',
  'product-catalog',
  'profile-directory',
  'stock-reservation',
  'stock-reservation-events'
];

// Las variantes derivadas en memoria de una fixture real, para lo que ninguna declara: las compila cs-check y las parsea
// cs-syntax.test.js, las dos sobre esta lista. Cada una cambia el
// nombre del servicio, que es el namespace raíz: dos variantes de la misma fixture no pueden chocar.
export const CS_VARIANTS = [
  // La mensajería sobre KAFKA (incremento 9f) y sobre SNS/SQS (9g): las fixtures con mensajería compilan sobre RabbitMQ;
  // estas dos, con outbox y best-effort, compilan además la conexión, el consumo y el arnés de cada uno.
  ...['kafka', 'snssqs'].flatMap((broker) =>
    ['stock-reservation-events', 'metering-digest'].map((from) => ({
      name: `${from}-${broker}`,
      from,
      broker,
      mutate: (manifest, layers, name) => {
        manifest.service.name = name;
      }
    }))
  ),
  {
    // Un servicio que PUBLICA sin suscribirse, sobre SNS/SQS y MySQL: la forma del catálogo del registry. Ninguna fixture
    // la tenía, y la corrida catalog-dotnet-mysql-sns (2026-10-21) encontró un [Theory] sin filas que no compilaba y la
    // marca del aparcado del outbox con una zona que MySQL rechaza.
    name: 'catalog-extended-publish-snssqs',
    from: 'catalog-extended',
    broker: 'snssqs',
    database: 'mysql',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
      layers.messaging.subscriptions = {};
    }
  },
  {
    name: 'inspection-reports-reject',
    from: 'inspection-reports',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
      layers.domain.types.GeoPoint.fields.latitude.constraints.scalePolicy = 'reject';
    }
  },
  {
    // El decimal ESCALAR de una entrada con `scalePolicy: round` se redondea en el propio mensaje
    // (`init => field = ...`, C# 14). Ninguna fixture lo declara: las dos ramas, la obligatoria y la opcional.
    // La pasarela de pago con MERCADOPAGO (incremento 13): payment-checkout compila con Stripe, el default del stack.
    name: 'payment-checkout-mp',
    from: 'payment-checkout',
    paymentGateway: 'mercadopago',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
    }
  },
  {
    // G169 (card-charges rotada, 2026-12-14): MercadoPago con la devolución TOTAL (sin `refund.amount`). Las pruebas emitidas
    // de la respuesta de una devolución llamaban a Refund con importe y moneda, la firma de la parcial, y no compilaban.
    name: 'payment-checkout-mp-total',
    from: 'payment-checkout',
    paymentGateway: 'mercadopago',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
      delete layers.payments.refund.amount;
      layers.payments.capabilities = layers.payments.capabilities.filter((capability) => capability !== 'partial-refund');
    }
  },
  {
    // G155 (control de card-charges, 2026-12-12): pagos SIN seguridad. La prueba emitida del aviso esperaba un 401 en un
    // GET, y sin seguridad un camino que solo sirve POST responde 405.
    name: 'payment-checkout-open',
    from: 'payment-checkout',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
      delete layers.security;
      delete manifest.layers.security;
    }
  },
  {
    // El dato bajo demanda con `onUnavailable: fail` (incremento 13i): ninguna fixture lo declara (asset-vault degrada).
    // Con el renderizador caído, getAsset falla con su error: lo EJECUTA la prueba emitida del adaptador.
    name: 'asset-vault-need-fail',
    from: 'asset-vault',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
      layers['use-cases'].operations.getAsset.errors = [
        ...(layers['use-cases'].operations.getAsset.errors ?? []),
        { code: 'RENDERING_UNAVAILABLE', when: 'El renderizador no responde y la ficha no puede salir sin su miniatura.', http: 503 }
      ];
      layers.dependencies.dependencies.rendering.needs.thumbnail.onUnavailable = { action: 'fail', error: 'RENDERING_UNAVAILABLE' };
    }
  },
  // La telemetría (incremento 14c): las siluetas que mide keel-nest con ella, cada una con su prueba emitida TelemetryTests.
  ...['product-catalog', 'stock-reservation', 'catalog-extended', 'asset-vault', 'notification-mailer', 'notification-mailer-mongo'].map((from) => ({
    name: `${from}-otel`,
    from,
    telemetry: 'otel',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
    }
  })),
  // Las ramas del DSL que ninguna fixture declara (incremento 16): los MISMOS parches que recorre
  // test/uncovered-branches.test.js, aquí compilados y con sus pruebas emitidas.
  ...UNCOVERED_BRANCHES,
  // MySQL: toda fixture relacional, otra vez sobre el otro motor (el proveedor, el uuid en binary(16), la unicidad
  // condicionada con su columna generada, los reclamos en READ COMMITTED, la reconciliación sin ON CONFLICT y los errores
  // por errno), y una con telemetría (el pool de MySqlConnector, con sus nombres).
  ...MYSQL_FIXTURES.map((from) => ({
    name: `${from}-mysql`,
    from,
    database: 'mysql',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
    }
  })),
  {
    name: 'stock-reservation-mysql-otel',
    from: 'stock-reservation',
    database: 'mysql',
    telemetry: 'otel',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
    }
  },
  {
    name: 'payment-checkout-round',
    from: 'payment-checkout',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
      for (const operation of ['requestCharge', 'refundPayment']) {
        layers['use-cases'].operations[operation].input.fields.amount.constraints.scalePolicy = 'round';
      }
    }
  },
  // El contrato del token con Cognito (fase 2 de PLAN-PROVEEDOR-IDENTIDAD.md): la prueba emitida TokenContractTests con
  // los casos de D1 a D4. asset-vault (scopes prefijados, exentos y alcance), shop-api (identidad desde `email`),
  // notification-mailer (identidad del cliente con `resolvedBy`) y su silueta 1:1 de identity-designs.js.
  // conduit, por las personas contra el emulador con la identidad en el `sub` (incremento 4.3).
  ...['asset-vault', 'shop-api', 'notification-mailer', 'conduit'].map((from) => ({
    name: `${from}-cognito`,
    from,
    auth: 'cognito',
    mutate: (manifest, layers, name) => {
      manifest.service.name = name;
    }
  })),
  ...IDENTITY_DESIGNS.map((design) => ({
    name: `${design.name}-cognito`,
    from: design.from,
    auth: 'cognito',
    mutate(manifest, layers, name) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  }))
];

/**
 * El stack con el que se genera una fixture o una variante: el motor si la variante lo pide (si no, el del modelo de
 * persistencia: PostgreSQL o MongoDB); con mensajería, RabbitMQ (el default del stack es Kafka); con
 * pagos, Stripe salvo que la variante diga otra pasarela (sin una, la capa no se emite); y la telemetría que pida la variante.
 */
export function variantStack(layers, { broker = null, paymentGateway = null, telemetry = null, database = null, auth = null } = {}) {
  const stack = {
    ...(database ? { database } : {}),
    ...(auth ? { auth } : {}),
    ...(layers.messaging ? { broker: broker ?? 'rabbitmq' } : {}),
    ...(layers.payments ? { paymentGateway: paymentGateway ?? 'stripe' } : {}),
    ...(telemetry ? { telemetry } : {})
  };
  return Object.keys(stack).length > 0 ? stack : null;
}
