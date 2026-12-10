// G118 (tanda de title-search, 2026-12-10): la llamada al finder que dicta la nota del handler de una búsqueda tiene que
// COMPILAR en strict contra lo que emite build. Con un filtro `op: in`, el mensaje lleva la lista `readonly` y el puerto
// la esperaba mutable: `statuses: query.statuses` no compilaba y el agente la rodeaba con una copia. Aquí se compila con
// el compilador de TypeScript, en memoria, la llamada tal como la escribe la nota, sobre el sujeto de la búsqueda de 2.32.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ts from 'typescript';
import { SEARCH_DESIGNS } from '../../keel-core/test/helpers/finder-designs.js';
import { planFixture } from './helpers/emitted.js';

const ROOT = '/project';

/** Los diagnósticos de `probe` (ruta relativa al proyecto) compilado en strict junto a lo emitido. */
function diagnosticsOf(files, probePath, probeText) {
  const sources = new Map(files.filter((file) => file.path.endsWith('.ts') && typeof file.content === 'string').map((file) => [path.posix.join(ROOT, file.path), file.content]));
  sources.set(path.posix.join(ROOT, probePath), probeText);
  const options = { strict: true, target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, noEmit: true, experimentalDecorators: true, skipLibCheck: true, types: [] };
  const host = ts.createCompilerHost(options);
  const original = { getSourceFile: host.getSourceFile, fileExists: host.fileExists, readFile: host.readFile };
  host.getSourceFile = (name, version) => (sources.has(name) ? ts.createSourceFile(name, sources.get(name), version, true) : original.getSourceFile(name, version));
  host.fileExists = (name) => sources.has(name) || original.fileExists(name);
  host.readFile = (name) => sources.get(name) ?? original.readFile(name);
  host.getCurrentDirectory = () => ROOT;
  host.directoryExists = (name) => [...sources.keys()].some((file) => file.startsWith(`${name.replace(/\/$/, '')}/`)) || ts.sys.directoryExists(name);
  host.realpath = (name) => name;
  const program = ts.createProgram([path.posix.join(ROOT, probePath)], options, host);
  const source = program.getSourceFile(path.posix.join(ROOT, probePath));
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

test('G118: la llamada al finder que dicta la nota compila en strict, también con un filtro in (lista readonly)', () => {
  const { from, mutate } = SEARCH_DESIGNS.find((entry) => entry.name === 'catalog-search');
  const { files } = planFixture(from, { mutate, stack: { database: 'postgresql' } });
  const find = (pattern) => files.find((file) => pattern.test(file.path));
  const handler = find(/search-catalog-query-handler\.ts$/);
  const query = find(/search-catalog-query\.ts$/);
  const port = find(/domain\/repository\/product-repository\.ts$/);
  assert.ok(handler && query && port, 'el sujeto no emite el handler, el mensaje o el puerto');
  // La llamada tal como la escribe la nota (comentarios de varias líneas unidos).
  const flat = handler.content.replace(/\n\s*\/\/\s*/g, ' ');
  const call = /(\w+Repository)\.searchCatalog\((\{[^}]*\}), query\.pageable\)/.exec(flat);
  assert.ok(call, `la nota no dicta la llamada al finder:\n${flat.slice(0, 1500)}`);
  assert.match(call[2], /statuses: query\.statuses/);
  const dir = path.posix.dirname(handler.path);
  const rel = (target) => `./${path.posix.relative(dir, target.path).replace(/\.ts$/, '.js')}`.replace('./../', '../');
  const probe = [
    `import { SearchCatalogQuery } from '${rel(query)}';`,
    `import { ProductRepository } from '${rel(port)}';`,
    'declare const query: SearchCatalogQuery;',
    'declare const productRepository: ProductRepository;',
    `export const g118 = () => productRepository.searchCatalog(${call[2]}, query.pageable);`
  ].join('\n');
  const errors = diagnosticsOf(files, path.posix.join(dir, 'g118-probe.ts'), probe);
  assert.deepEqual(errors, [], probe);
});
