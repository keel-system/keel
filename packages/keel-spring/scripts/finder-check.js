#!/usr/bin/env node
// EJECUTA los finders de las búsquedas (DSL 2.22) que emite keel-spring contra el motor real de infra/.
//
// Por qué existe: el finder es una Specification de JPA o un Criteria de Spring Data MongoDB, y las dos cosas compilan
// digan lo que digan — una propiedad mal nombrada revienta en ejecución, un LIKE sin escape casa de más, un `where`
// que no se aplica devuelve filas de más sin fallar. Es el gemelo del db-check/doc-check de keel-dotnet y keel-nest
// sobre los MISMOS diseños (keel-core/test/helpers/finder-designs.js) y con las mismas preguntas
// (keel-core/gen/query-filters.js): una fila que cumple el `where` y otra que no; por criterio, lo que la encuentra y
// lo que no.
//
//   node packages/keel-spring/scripts/finder-check.js [diseño] [--database=<motor>] [--sabotage=<id>] [--keep]
//   npm run finder-check --workspace packages/keel-spring
//
// Diseños: product-catalog-finder (relacional: lista y página) y jobs-mongo-finder (documental), y los de la búsqueda de
// 2.32, catalog-search y catalog-search-mongo (in, ne, search y el lector de ?sort=, con los casos FS-* y SO-* de
// keel-core). Necesita podman o docker, y JDK.
//
// --sabotage=<id> rompe lo emitido conservando la forma (sigue compilando) y la sonda tiene que salir en rojo:
//   finder-where    la Specification / el Criteria pierde su filtro fijo
//   finder-literal  el patrón LIKE (relacional) o la expresión regular (documental) deja de escapar el texto
//   empty-page      una página fuera de rango lleva los totales reales, y no la forma de la página vacía del contrato
//   finder-in, finder-in-empty, finder-ne-null, finder-search-literal (FINDER_SABOTAGES) y so-open, so-case, so-duplicate, so-append
//   (SO_SABOTAGES), sobre los sujetos de 2.32: verde es que cada uno cae en EXACTAMENTE los casos que dice keel-core.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { loadService } from '@keel-system/keel-core';
import { tmpDir } from '../test/helpers/tmp.js';
import { buildModel } from '../src/lib/model.js';
import { scaffoldService } from '../src/scaffold/index.js';
import { databaseHealthProbe } from '../src/lib/stack-catalog.js';
import { CHILD_PAGE_CLASS, CLASS_NAME, PACKAGE_LEAF, childPageTestClass, childPageTypes, finderTestClass, namedTypes } from '../src/lib/finder-probes.js';
import { CHILD_PAGE_DESIGNS } from '../../keel-core/test/helpers/child-page-designs.js';
import { FINDER_DESIGNS, SEARCH_DESIGNS } from '../../keel-core/test/helpers/finder-designs.js';
import { FINDER_SABOTAGES } from '@keel-system/keel-core/gen/query-filters';
import { SO_SABOTAGES } from '@keel-system/keel-core/gen/pagination';

// La URI del Mongo del perfil `local`, leída del db.yaml GENERADO. En Boot 4 la conexión del cliente
// es `spring.mongodb.uri` (antes `spring.data.mongodb.uri`). Si no aparece, el runner se para aquí:
// pasarla `undefined` al contexto daba un rojo en todos los casos que no hablaba de su causa.
function mongoUriOf(db) {
  const uri = db?.spring?.mongodb?.uri;
  if (!uri) throw new Error('el db.yaml generado no trae spring.mongodb.uri: ¿cambió la clave de la conexión?');
  return uri;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', '..', '..', 'fixtures', 'designs');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const designName = args.find((arg) => !arg.startsWith('--')) ?? 'product-catalog-finder';
const database = args.find((arg) => arg.startsWith('--database='))?.split('=')[1] ?? 'postgresql';
const sabotage = args.find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;

// [archivo (sufijo), texto o expresión, sustituto], por modelo.
const SABOTAGES = {
  'finder-where': {
    relational: ['RepositoryImpl.java', /^ {12}where\.add\(cb\.equal\(root\.get\("\w+"\), \w+\.\w+\)\);\n/m, ''],
    document: ['RepositoryImpl.java', /^ {8}where\.add\(Criteria\.where\("\w+"\)\.is\(\w+\.\w+\)\);\n/m, '']
  },
  'finder-literal': {
    relational: ['RepositoryImpl.java', '.replace("%", "\\\\%").replace("_", "\\\\_")', ''],
    document: ['RepositoryImpl.java', 'Pattern.quote(', '(']
  },
  // Una página fuera de rango lleva los totales reales, y no la forma de la página vacía del contrato.
  'empty-page': {
    relational: ['PagedResponse.java', 'if (page.getContent().isEmpty())', 'if (page.getContent() == null)'],
    document: ['PagedResponse.java', 'if (page.getContent().isEmpty())', 'if (page.getContent() == null)']
  },
  // DSL 2.32: el finder.
  'finder-in': both(['RepositoryImpl.java', /\.in\((filter\.\w+\(\))\)/, '.in($1.subList(0, 1))']),
  // La lista vacía de un `in` vuelve a restringir: el `IN ()` que vacía el listado cuando la lista no viene.
  'finder-in-empty': both(['RepositoryImpl.java', /(filter\.\w+\(\) != null) && !filter\.\w+\(\)\.isEmpty\(\)/, '$1']),
  'finder-ne-null': {
    relational: ['RepositoryImpl.java', /cb\.or\(cb\.isNull\(root\.get\("\w+"\)\), (cb\.notEqual\(root\.get\("\w+"\), [^;]*\))\)\);/, '$1);'],
    document: ['RepositoryImpl.java', /(Criteria\.where\("\w+"\))\.ne\(/, '$1.nin((Object) null, ']
  },
  // Uno por modelo: en Mongo `%` y `_` no son comodines (FS-7 no ve nada) y el `.` sí (FS-10).
  'finder-search-literal': {
    relational: ['RepositoryImpl.java', '.replace("%", "\\\\%").replace("_", "\\\\_")', '']
  },
  'finder-search-regex': {
    document: ['RepositoryImpl.java', /String (\w+)Regex = Pattern\.quote\(/, 'String $1Regex = (']
  },
  // DSL 2.32: el lector de ?sort=.
  'so-open': both(['QueryParameters.java', 'String property = sortable.get(path);', 'String property = sortable.getOrDefault(path, path.isEmpty() ? null : path);']),
  'so-case': both(['QueryParameters.java', 'String direction = parts.length > 1 ? parts[1] : "asc";', 'String direction = parts.length > 1 ? parts[1].toLowerCase() : "asc";']),
  'so-duplicate': both(['QueryParameters.java', ' || !seen.add(path)', '']),
  'so-append': both([
    'QueryParameters.java',
    'return Sort.by(orders);',
    'return Sort.by(java.util.stream.Stream.concat(defaultOrder.stream().filter(order -> !seen.contains(order.getProperty())), orders.stream()).toList());'
  ])
};

// G60: la página de las hijas (sujetos mailer-child-page[-mongo]). Sin filtrar por la raíz caen los cuatro casos; sin el
// orden pedido, solo el del orden.
SABOTAGES['child-page-root'] = {
  relational: ['RepositoryImpl.java', '                .where(cb.equal(root.get("id"), templateId))\n', '\n'],
  document: ['RepositoryImpl.java', 'Criteria ofRoot = Criteria.where("_id").is(templateId);', 'Criteria ofRoot = new Criteria();']
};
SABOTAGES['child-page-order'] = {
  relational: ['RepositoryImpl.java', /\.orderBy\(sort\.stream\(\)[^;]*\.toList\(\)\);/, '.orderBy(cb.asc(child.get("id")));'],
  document: ['RepositoryImpl.java', 'Aggregation.sort(sort),', 'Aggregation.sort(Sort.by("_id")),']
};

function both(entry) {
  return { relational: entry, document: entry };
}

// La collation del orden (U7, D17) del sujeto: `name` vuelve a la de por defecto del motor. Solo se ve en MySQL, que
// ordena 'Ñandú' junto a la N con `utf8mb4_0900_ai_ci`; PostgreSQL alpine compara bytes igualmente (B0, M11).
SABOTAGES['order-collation'] = {
  relational: ['ProductJpa.java', /(name = "name", nullable = false, )columnDefinition = "varchar\((\d+)\) collate [^"]+"/, '$1length = $2']
};
// La collation de la columna que compara un filtro exacto (G119): `notes` vuelve a la de por defecto del motor. Solo se
// ve en MySQL, que con utf8mb4_0900_ai_ci da por igual «roble» y «Roble».
SABOTAGES['filter-collation'] = {
  relational: ['ProductJpa.java', /(name = "notes", )columnDefinition = "text collate [^"]+"/, '$1columnDefinition = "text"']
};

/** Los casos que un sabotaje de 2.32 tiene que tumbar, y solo esos (keel-core); los de 2.22 no lo declaran. */
const EXACT_BREAKS = {
  'child-page-root': { breaks: ['CL-1', 'CL-2', 'CL-3', 'CL-4', 'CL-5'] },
  'child-page-order': { breaks: ['CL-2'] },
  ...FINDER_SABOTAGES,
  ...SO_SABOTAGES,
  ...(database === 'mysql' ? { 'order-collation': { breaks: ['FS-3', 'FS-9', 'FS-11'] } } : { 'filter-collation': { breaks: [] } })
};

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', ...options });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function resolveRuntime() {
  const preferred = process.env.CONTAINER_RUNTIME;
  for (const runtime of preferred ? [preferred] : ['docker', 'podman']) {
    if (run(runtime, ['--version']).status !== 0) continue;
    const frontends = runtime === 'podman' ? [{ command: 'podman', prefix: ['compose'] }, { command: 'podman-compose', prefix: [] }] : [{ command: 'docker', prefix: ['compose'] }];
    return { runtime, frontends };
  }
  return null;
}

function composeUp(frontends, projectDir) {
  for (const frontend of frontends) {
    const result = run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'up', '-d', 'db'], { cwd: projectDir });
    if (result.status === 0) return frontend;
  }
  return null;
}

/** Busca cada clase en el árbol generado y devuelve su paquete, leído de su propia cabecera. */
function packageOf(projectDir, className) {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  const file = walk(path.join(projectDir, 'src/main/java')).find((candidate) => path.basename(candidate) === `${className}.java`);
  if (!file) throw new Error(`finder-check: no encuentro ${className}.java en el proyecto generado`);
  return /^package\s+([\w.]+);/m.exec(fs.readFileSync(file, 'utf8'))[1];
}

function optionalPackageOf(projectDir, className) {
  try {
    return packageOf(projectDir, className);
  } catch {
    return null;
  }
}

function readResults(projectDir) {
  const dir = path.join(projectDir, 'build/test-results/test');
  if (!fs.existsSync(dir)) return [];
  const file = fs.readdirSync(dir).find((name) => name.includes(childPage ? CHILD_PAGE_CLASS : CLASS_NAME) && name.endsWith('.xml'));
  if (!file) return [];
  const xml = fs.readFileSync(path.join(dir, file), 'utf8');
  const cases = [];
  const re = /<testcase[^>]*\bname="([^"]+)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const failure = /<(failure|error)[^>]*message="([^"]*)"/.exec(match[3] ?? '');
    cases.push({ name: match[1].replace(/\(\)$/, ''), ok: !failure, detail: failure ? failure[2].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').slice(0, 300) : '' });
  }
  return cases;
}

const DESIGNS = [...FINDER_DESIGNS, ...SEARCH_DESIGNS, ...CHILD_PAGE_DESIGNS];
const childPage = CHILD_PAGE_DESIGNS.some((candidate) => candidate.name === designName);
const testClass = childPage ? CHILD_PAGE_CLASS : CLASS_NAME;
const design = DESIGNS.find((candidate) => candidate.name === designName);
if (!design) {
  console.error(`No hay ningún diseño '${designName}'. Los hay: ${DESIGNS.map((candidate) => candidate.name).join(', ')}.`);
  process.exit(2);
}
const runtime = resolveRuntime();
if (!runtime) {
  console.error('No hay docker ni podman en el PATH.');
  process.exit(2);
}
if (run('java', ['-version']).status !== 0) {
  console.error('No hay JDK en el PATH.');
  process.exit(2);
}

const service = loadService(path.join(fixturesDir, design.from));
design.mutate(service.layers);
const document = (service.layers.persistence?.default?.model ?? 'relational') === 'document';
const engine = document ? 'mongodb' : database;
const model = buildModel({ manifest: service.manifest, layers: service.layers, stack: { database: engine } });
const workspace = keep ? fs.mkdtempSync(path.join(os.tmpdir(), 'keel-finder-keep-')) : tmpDir('keel-finder-check-');
scaffoldService({ manifest: service.manifest, layers: service.layers, workspace, force: true, stack: { database: engine } });
const projectDir = path.join(workspace, 'services', fs.readdirSync(path.join(workspace, 'services'))[0]);

if (sabotage) {
  const entry = SABOTAGES[sabotage]?.[document ? 'document' : 'relational'];
  if (!entry) {
    console.error(
      SABOTAGES[sabotage]
        ? `El sabotaje '${sabotage}' no aplica al modelo ${document ? 'documental' : 'relacional'} (su comodín no existe ahí).`
        : `No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`
    );
    process.exit(2);
  }
  const [suffix, from, to] = entry;
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => (item.isDirectory() ? walk(path.join(dir, item.name)) : [path.join(dir, item.name)]));
  let applied = 0;
  for (const file of walk(path.join(projectDir, 'src/main/java')).filter((candidate) => candidate.endsWith(suffix))) {
    const text = fs.readFileSync(file, 'utf8');
    const changed = typeof from === 'string' ? text.replaceAll(from, to) : text.replace(from, to);
    if (changed !== text) {
      fs.writeFileSync(file, changed);
      applied += 1;
    }
  }
  if (applied === 0) {
    console.error(`El sabotaje '${sabotage}' no se aplica a lo emitido hoy (¿cambió el texto?).`);
    process.exit(2);
  }
  console.log(`(sabotaje: ${sabotage})`);
}

const db = YAML.parse(fs.readFileSync(path.join(projectDir, 'src/main/resources/parameters/local/db.yaml'), 'utf8'));
const datasource = document ? { uri: mongoUriOf(db) } : (db?.spring?.datasource ?? {});
const roots = model.entities.filter((entity) => entity.persisted && entity.isAggregateRoot);
const anyRoot = childPage ? 'Template' : roots[0].name;
const packages = {
  port: packageOf(projectDir, `${anyRoot}Repository`),
  adapters: packageOf(projectDir, `${anyRoot}RepositoryImpl`),
  dtos: packageOf(projectDir, 'PagedResponse'),
  // Solo con un listado paginado leído de la query (siempre en los sujetos de 2.32).
  rest: optionalPackageOf(projectDir, 'QueryParameters'),
  types: Object.fromEntries((childPage ? childPageTypes(model) : namedTypes(model)).map((name) => [name, packageOf(projectDir, name)]))
};
const testFile = path.join(projectDir, 'src/test/java', ...model.service.basePackage.split('.'), PACKAGE_LEAF, `${testClass}.java`);
fs.mkdirSync(path.dirname(testFile), { recursive: true });
fs.writeFileSync(testFile, (childPage ? childPageTestClass : finderTestClass)(model, { packages, document, datasource }), 'utf8');

console.log(`finder-check · ${designName} (${engine}) · ${runtime.runtime}`);
const frontend = composeUp(runtime.frontends, projectDir);
if (!frontend) {
  console.error('No se pudo levantar la base de infra/.');
  process.exit(2);
}
let exitCode = 2;
try {
  const probe = databaseHealthProbe(engine, model.service.name.replaceAll('-', '_'));
  const deadline = Date.now() + probe.budgetSeconds * 1000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    ready = run(runtime.runtime, ['exec', `${service.manifest.service.name}-db`, ...probe.argv]).status === 0;
    if (!ready) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, probe.intervalSeconds * 1000);
  }
  if (!ready) {
    console.error('El motor no aceptó conexiones a tiempo.');
  } else {
    const gradle = run('sh', ['gradlew', 'test', '--tests', `*${testClass}`, '--console=plain', '--no-daemon'], { cwd: projectDir });
    const cases = readResults(projectDir);
    if (cases.length === 0) {
      console.error('La suite no llegó a ejecutarse. Salida de Gradle:');
      console.error((gradle.stdout + gradle.stderr).split('\n').slice(-40).join('\n'));
    } else {
      for (const item of cases) console.log(`  ${item.ok ? 'OK  ' : 'KO  '} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
      const failed = cases.filter((item) => !item.ok).length;
      console.log(`\n  ${cases.length - failed}/${cases.length} en verde`);
      exitCode = failed > 0 ? 1 : 0;
      const expected = sabotage ? EXACT_BREAKS[sabotage]?.breaks : null;
      if (expected) {
        // Un sabotaje de 2.32 es VERDE si cae en exactamente sus casos (el método se llama como el id: SO_10 es SO-10).
        const fell = cases.filter((item) => !item.ok).map((item) => item.name.replace('_', '-')).sort();
        const exact = JSON.stringify(fell) === JSON.stringify([...expected].sort());
        console.log(`  sabotaje ${sabotage}: caen ${fell.join(', ') || 'ninguno'}; se esperaban ${expected.join(', ')} → ${exact ? 'EXACTO' : 'NO EXACTO'}`);
        exitCode = exact ? 0 : 1;
      }
    }
  }
} finally {
  if (keep) console.log(`\n  --keep: el proyecto queda en ${projectDir} y la base en pie.`);
  else run(frontend.command, [...frontend.prefix, '-f', 'infra/docker-compose.yaml', 'down', '-v'], { cwd: projectDir });
}
process.exit(exitCode);
