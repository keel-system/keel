// Las notas del alcance por recurso, en los cuatro generadores (tanda de case-files, 2026-12-10). Ninguno de estos
// defectos cambiaba el código; los cuatro mentían al agente:
// - G112: la cola «En un listado, filtra … con un finder acotado que escribes tú» salía también en un COMANDO.
// - G114: un listado acotado sin filter dejaba la enumeración de su finder vacía («solo esos: .»).
// - G115: test-credentials.env prometía un cliente máquina con el nombre del recurso acotado sin que el diseño lo declare.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };
const flat = (text) => text.split('\n').map((line) => line.replace(/^\s*(\/\/\/?|\*)\s?/, '').trim()).join(' ');

/** asset-vault con un comando que comprueba el alcance en el handler y un listado que sale de `reads`. */
function scopedDesign({ withoutClients = false } = {}) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'asset-vault'));
  const outOfScope = { code: 'ASSET_OUT_OF_SCOPE', when: 'El propietario no está en el alcance.', http: 403 };
  const operations = layers['use-cases'].operations;
  operations.uploadAsset.errors = [...operations.uploadAsset.errors, outOfScope];
  if (withoutClients) {
    delete layers.security.serviceClients;
    delete layers.security.authentication.serviceAuth;
    delete layers.security.authentication.scoping.exemptClients;
    delete layers.security.access.rules.getAsset.scopes;
  }
  return { manifest, layers };
}

const handlerOf = (files, name) => flat(String(files.find((file) => new RegExp(`${name}.?(command|query).?handler`, 'i').test(file.path))?.content ?? ''));

for (const [generator, plan] of Object.entries(GENERATORS)) {
  test(`${generator}: la nota del alcance de un comando no habla de listados (G112)`, () => {
    const files = plan({ ...scopedDesign(), workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const upload = handlerOf(files, 'upload.?asset');
    assert.match(upload, /Alcance \(security\.authentication\.scoping\)/, 'sin la nota del alcance');
    assert.match(upload, /covers ya los admite/, 'no dice que covers admite a los exentos');
    assert.doesNotMatch(upload, /En un listado, filtra/, 'la nota de un comando habla de listados');
  });

  test(`${generator}: el listado acotado sin filter no deja la enumeración vacía (G114)`, () => {
    const files = plan({ ...scopedDesign(), workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const list = handlerOf(files, 'list.?assets');
    assert.doesNotMatch(list, /solo esos: \./, 'la enumeración de filtros sale vacía');
  });

  test(`${generator}: sin clientes máquina, test-credentials.env no promete ninguno (G115)`, () => {
    const withClients = plan({ ...scopedDesign(), workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const without = plan({ ...scopedDesign({ withoutClients: true }), workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
    const credentials = (files) => String(files.find((file) => file.path === 'infra/test-credentials.env')?.content ?? '');
    assert.match(credentials(withClients), /cliente máquina con ESE MISMO nombre/, 'con clientes, el comentario tiene que seguir');
    assert.doesNotMatch(credentials(without), /cliente máquina con ESE MISMO nombre/, 'promete un cliente que no existe');
  });
}

// G113 (keel-go): el comentario del campo callerScope de una lectura acotada no manda filtrar a mano, y la llamada de la
// nota del finder nombra el mensaje del handler (query), no un `msg` que no existe.
test('keel-go: en una lectura acotada, el campo callerScope no manda filtrar y la llamada nombra query (G113, G114)', () => {
  const files = planGo({ ...scopedDesign(), workspace: FIXTURES_DIR, stack: { database: 'mongodb' } }).files;
  const list = handlerOf(files, 'list.?assets');
  assert.match(list, /Esta lectura ya la acota el adaptador con el ReadScope del mensaje: no filtres con él/);
  assert.doesNotMatch(list, /en un listado, IsExempt y ScopedValues/);
  assert.match(list, /ListAssets\(ctx, query\.Pageable, query\.ReadScope\)/);
  assert.doesNotMatch(list, /msg\.Pageable/);
});
