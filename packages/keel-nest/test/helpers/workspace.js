// Montar un workspace de diseño para los tests de keel-nest.
//
// Las fixtures son las MISMAS que usa keel-spring (fixtures/designs/ en la raíz del monorepo): el
// objetivo es que el mismo diseño genere servidores equivalentes con los dos generadores. Mientras
// la frontera de keel-nest no cubra una capa, los tests derivan de una fixture real el diseño que
// sí puede generar, quitando esas capas (`withoutLayers`), en vez de inventarse uno.

import fs from 'node:fs';
import { CONDITIONAL_WRITE_DESIGNS } from '../../../keel-core/test/helpers/conditional-write-designs.js';
import { BATCH_DESIGNS, BATCH_JOB_DESIGNS, BATCH_KEY_DESIGNS } from '../../../keel-core/test/helpers/batch-designs.js';
import { ENUM_KEY_DESIGNS } from '../../../keel-core/test/helpers/enum-key-designs.js';
import { OPTIONAL_VO_DESIGNS } from '../../../keel-core/test/helpers/optional-vo-designs.js';
import { INTERNAL_UNIQUE_DESIGNS } from '../../../keel-core/test/helpers/internal-unique-designs.js';
import { CHILD_CONDITIONAL_DESIGNS } from '../../../keel-core/test/helpers/child-conditional-designs.js';
import { ENUM_SHADOW_DESIGNS } from '../../../keel-core/test/helpers/enum-shadow-designs.js';
import { SCHEDULED_OUTPUT_DESIGNS } from '../../../keel-core/test/helpers/scheduled-output-designs.js';
import { DATA_LIFECYCLE_DESIGNS } from '../../../keel-core/test/helpers/data-lifecycle-designs.js';
import { READ_SCOPE_DESIGNS } from '../../../keel-core/test/helpers/read-scope-designs.js';
import { subjectsBeyond } from '../../../keel-core/test/helpers/subjects.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './tmp.js';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.join(here, '..', '..', '..');
export const FIXTURES_DIR = path.join(repoRoot, 'fixtures', 'designs');

/** Un workspace Keel vacío: basta el marcador que comprueba `isKeelWorkspace`. */
export function makeWorkspace(prefix = 'keel-nest-') {
  const dir = tmpDir(prefix);
  fs.mkdirSync(path.join(dir, 'schema'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'schema', 'service.schema.json'), '{}');
  return dir;
}

/**
 * Copia la fixture `name` a `specs/<name>` del workspace quitando `withoutLayers` del manifiesto y
 * de disco. Devuelve la ruta del diseño.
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

/**
 * El diseño que keel-nest sabe generar entero hoy: product-catalog, con su persistencia relacional
 * (incremento 6). Es una fixture COMPLETA: dominio, casos de uso, API y persistencia.
 */
export const NEST_READY_DESIGN = { name: 'product-catalog', withoutLayers: [] };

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
 * Un diseño FUERA de la frontera de keel-nest. Desde el incremento 13j todas las fixtures entran enteras, así que se
 * deriva uno de stock-reservation con lo único que keel-nest rechaza (y keel-spring también): un value object
 * compuesto en la query de una llamada saliente. Devuelve la ruta del diseño (specs/<nombre>).
 */
export async function mountOutsideFrontier(workspace) {
  const { parse, stringify } = await import('yaml');
  const name = 'stock-reservation';
  const specDir = mountDesign(workspace, name);
  const edit = (file, change) => {
    const target = path.join(specDir, file);
    const document = parse(fs.readFileSync(target, 'utf8'));
    change(document);
    fs.writeFileSync(target, stringify(document));
  };
  edit('domain.keel.yaml', (domain) => {
    domain.types = { ...(domain.types ?? {}), Refund: { description: 'Importe devuelto.', fields: { amount: { type: 'decimal' }, currency: { type: 'string' } } } };
  });
  edit('http-clients.keel.yaml', (layer) => {
    layer.clients.inventory.calls.cancelStock.request.queryParams = { refund: { type: 'Refund' } };
  });
  return `specs/${name}`;
}

/**
 * Siluetas que ninguna fixture tiene y keel-nest genera (incremento 16): se derivan de una fixture real, quitando
 * capas o añadiendo lo justo, y las compilan ts-syntax (sin red) y ts-check (con strict y sus pruebas emitidas).
 * Cada una es un diseño VÁLIDO (ts-syntax lo exige): una silueta que la validación rechaza no llega nunca a build.
 *   · un value object compuesto en el cuerpo y en la respuesta de una llamada saliente.
 *   · la autoría DECLARADA (`audit.authorship: declared`) en la raíz y en su hija, relacional y documental: el alta la
 *     deja vacía y el adaptador la estampa (corrida catalog-dotnet del registry, 2026-10-19).
 * La mensajería SIN persistencia estuvo aquí hasta el incremento 16 de keel-dotnet, que midió que no publicaba: sin
 * adaptador de repositorio no se emitía ni puente ni publisher. Ahora la rechazan los tres (keel-core/gen/messaging-frontier.js).
 */
const SILHOUETTES_BY_HAND = [
  // La identidad del cliente máquina con correspondencia 1:1 (identity-designs.js): solo traduce con `--auth=cognito`.
  {
    name: 'mailer-one-to-one',
    fixture: 'notification-mailer',
    withoutLayers: [],
    mutate(layers) {
      delete layers.security.authentication.callerIdentity.from.resolvedBy;
    }
  },
  {
    name: 'stock-reservation-compuesto-saliente',
    fixture: 'stock-reservation',
    withoutLayers: [],
    mutate(layers) {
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
  // Las dos formas de la corrida order de prueba-gelsa que ninguna fixture tiene: la réplica cuya clave es la identidad
  // (G6: su lote va por findAllById) y la activación HTTP que deja esperando (G5: se despacha sin transacción).
  {
    name: 'catalog-gelsa-order',
    fixture: 'catalog-extended',
    withoutLayers: [],
    mutate(layers) {
      layers.dependencies.dependencies.pricing.needs.supplierPrice.replica.keyField = 'id';
      layers.dependencies.dependencies.compliance.activations.recordWithdrawal.awaits = 'acknowledgement';
    }
  },
  ...['notification-mailer', 'notification-mailer-mongo'].map((fixture) => ({
    name: fixture === 'notification-mailer' ? 'mailer-author' : 'mailer-mongo-author',
    fixture,
    withoutLayers: [],
    mutate: declaredAuthorship
  })),
  // La escritura condicional (DSL 2.25): los diseños de keel-core/test/helpers/conditional-write-designs.js, los MISMOS que
  // mide keel-dotnet (relacional, documental y con seguridad y CORS).
  ...CONDITIONAL_WRITE_DESIGNS.map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate })),
  // La lectura acotada (DSL 2.27): los diseños de keel-core/test/helpers/read-scope-designs.js, los MISMOS que mide
  // keel-spring, conduit-optional (level: optional) incluido.
  ...READ_SCOPE_DESIGNS.map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate })),
  // El ciclo de vida del dato (DSL 2.28): los diseños de keel-core/test/helpers/data-lifecycle-designs.js, los MISMOS que
  // mide keel-spring (borrado lógico con restauración, retención con delete y anonymize, y compuesto con el alcance).
  ...DATA_LIFECYCLE_DESIGNS.map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate })),
  // Los lotes (DSL 2.30): los diseños de keel-core/test/helpers/batch-designs.js, los MISMOS que mide keel-spring (por
  // elemento relacional y documental, y todo o nada) y los asíncronos de la fase B.
  ...[...BATCH_DESIGNS, ...BATCH_JOB_DESIGNS, ...BATCH_KEY_DESIGNS].map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate })),
  // Una hija con una clave única GLOBAL (keel-core/gen/internal-unique.js), relacional y documental: `existsBy<Campo>` en
  // el puerto de la raíz (corrida payment-dotnet, 2026-11-27). Los MISMOS diseños que los otros tres.
  // Y una raíz con clave natural ENUM (enum-key-designs.js; corrida notifications-spring, 2026-12-02).
  // Y un value object persistido con campos opcionales (optional-vo-designs.js).
  ...[...INTERNAL_UNIQUE_DESIGNS, ...ENUM_KEY_DESIGNS, ...OPTIONAL_VO_DESIGNS].map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate })),
  // Un índice único condicionado sobre una HIJA (keel-core/test/helpers/child-conditional-designs.js): el relevo en el save
  // en cascada del adaptador (corrida payment-nest, 2026-11-27).
  ...CHILD_CONDITIONAL_DESIGNS.map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate })),
  // Las dos formas de un enum de la corrida notifications-dotnet (enum-shadow-designs.js) —el relevo de una hija condicionada
  // por un enum tampoco compilaba aquí: G32— y una operación programada con salida (scheduled-output-designs.js, G33);
  // corrida notifications-nest, 2026-12-04.
  ...[...ENUM_SHADOW_DESIGNS, ...SCHEDULED_OUTPUT_DESIGNS].map((design) => ({ name: design.name, fixture: design.from, withoutLayers: [], mutate: design.mutate }))
];

/**
 * Los sujetos compartidos que keel-nest NO compila, cada uno con su motivo (`keel-core/test/helpers/subjects.js`). Vacío: todo
 * sujeto del índice entra en DERIVED_SILHOUETTES, los que no trae a mano tal cual (la fixture de la que salen, con su
 * parche). Lo vigila `test/subjects-registered.test.js`.
 */
// G46, temporal: el plazo sobre una HIJA lo genera keel-spring; este generador lo recibe a continuación, en el
// orden del plan (spring, nest, dotnet, go). Cada exclusión se retira con el arreglo y su red.
export const SUBJECT_EXCLUSIONS = {
  'inbox-child-deadline': 'G46 (inc. 7a de PLAN-ROBUSTEZ-GENERADORES.md): el plazo de 2.26 sobre una hija todavía no se genera aquí; keel-spring ya lo genera y lo mide (timer-check). Se retira al generarlo con su red.',
  'inbox-child-deadline-mongo': 'G46 (inc. 7a de PLAN-ROBUSTEZ-GENERADORES.md): el plazo de 2.26 sobre una hija todavía no se genera aquí; keel-spring ya lo genera y lo mide (timer-check). Se retira al generarlo con su red.'
};

export const DERIVED_SILHOUETTES = [
  ...SILHOUETTES_BY_HAND,
  ...subjectsBeyond(SILHOUETTES_BY_HAND.map((silhouette) => silhouette.name), SUBJECT_EXCLUSIONS).map((design) => ({
    name: design.name,
    fixture: design.from,
    withoutLayers: [],
    mutate: design.mutate
  }))
];

/** La autoría declarada por el dominio de Template y de su hija TemplateVariable (la misma que keel-dotnet). */
export function declaredAuthorship(layers) {
  layers.persistence.audit = { ...(layers.persistence.audit ?? {}), authorship: 'declared' };
  for (const entity of ['Template', 'TemplateVariable']) {
    layers.domain.entities[entity].fields.createdBy = { type: 'string', generated: true };
    layers.domain.entities[entity].fields.updatedBy = { type: 'string', generated: true };
  }
}

/** El manifiesto y las capas de una silueta derivada, ya derivados. */
export function derivedDesign(silhouette, load) {
  const { manifest, layers } = load(path.join(FIXTURES_DIR, silhouette.fixture));
  for (const layer of silhouette.withoutLayers) {
    delete manifest.layers[layer];
    delete layers[layer];
  }
  silhouette.mutate?.(layers);
  return { manifest, layers };
}
