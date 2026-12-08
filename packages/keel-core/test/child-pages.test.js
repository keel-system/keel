// G60 (corridas notifications-spring del 2026-12-05 y del 2026-12-07): la página de las hijas de una raíz
// (src/lib/gen/child-pages.js). Lo que emite cada generador lo compara keel-go/test/child-page-parity.test.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '../src/index.js';
import { buildModel } from '../src/lib/gen/model.js';
import { STACK_DEFAULTS } from '../src/lib/gen/infra-catalog.js';
import { CHILD_PAGE_CASES, childPageLists, childPageNote, childPageOf, childPages } from '../src/lib/gen/child-pages.js';
import { CHILD_PAGE_DESIGNS } from './helpers/child-page-designs.js';
import { PROBE } from './helpers/probe-projection.js';

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');

function model(name, extra = null) {
  const design = CHILD_PAGE_DESIGNS.find((entry) => entry.name === name);
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design.from));
  design.mutate(layers);
  if (extra) extra(layers);
  return buildModel({ manifest, layers, stack: STACK_DEFAULTS, projection: PROBE });
}
const operation = (built, name) => built.services.flatMap((group) => group.operations).find((op) => op.name === name);

test('la query paginada de una hija sin filtros es una página de la raíz, con el orden del diseño', () => {
  const built = model('mailer-child-page');
  const page = childPageOf(built, operation(built, 'listTemplateVariables'));
  assert.equal(page.owner.root.name, 'Template');
  assert.equal(page.owner.child.name, 'TemplateVariable');
  assert.match(page.method, /^list[A-Z]/);
  const pages = childPages(built, 'Template');
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0].operations, ['listTemplateVariables']);
  assert.deepEqual(pages[0].sort.map((criterion) => [criterion.field ?? criterion.path ?? criterion.property, criterion.direction]).flat().filter(Boolean).slice(-1), ['asc']);
  assert.deepEqual(childPages(built, 'Notification'), []);
});

test('fuera del alcance A: con un filtro, sin paginar o sobre una raíz, no hay página', () => {
  const filtered = model('mailer-child-page', (layers) => {
    layers['use-cases'].operations.listTemplateVariables.input.fields.required = { type: 'boolean', filter: { field: 'required', op: 'eq' } };
  });
  assert.equal(childPageOf(filtered, operation(filtered, 'listTemplateVariables')), null);
  const unpaged = model('mailer-child-page', (layers) => {
    layers['use-cases'].operations.listTemplateVariables.output = { entity: 'TemplateVariable', list: true };
  });
  assert.equal(childPageOf(unpaged, operation(unpaged, 'listTemplateVariables')), null);
  const built = model('mailer-child-page');
  assert.equal(childPageOf(built, operation(built, 'getTemplate')), null);
});

test('la nota nombra la llamada y manda cargar antes la raíz', () => {
  const built = model('mailer-child-page');
  const [page] = childPages(built, 'Template');
  const note = childPageNote(page, 'templateRepository.listVariables(templateId, pageable)');
  assert.match(note, /salen de templateRepository\.listVariables\(templateId, pageable\), que build ya generó/);
  assert.match(note, /Carga antes el Template/);
});

test('G62: las listas de la hija son lo que la página trae con cada una, y su caso es CL-5', () => {
  const built = model('mailer-child-page');
  const [page] = childPages(built, 'Template');
  assert.deepEqual(childPageLists(page), ['examples']);
  assert.ok(CHILD_PAGE_CASES.some((testCase) => testCase.id === 'CL-5'));
});
