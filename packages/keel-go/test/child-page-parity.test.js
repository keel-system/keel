// G60 (corridas notifications-spring del 2026-12-05 y del 2026-12-07), en los cuatro generadores sobre los sujetos de
// keel-core/test/helpers/child-page-designs.js: la página de las hijas de una raíz (keel-core/gen/child-pages.js). Las dos
// corridas escribieron a mano el listado paginado de las versiones de una plantilla.
//
// Sin red: el puerto de la raíz lleva la página, el adaptador de las dos ramas la implementa (con el desempate por id) y la
// nota del handler la nombra. Lo COMPILAN las redes de tipos de los cuatro sobre los dos sujetos.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { CHILD_PAGE_DESIGNS } from '../../keel-core/test/helpers/child-page-designs.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

// Por generador: el puerto, el adaptador y lo que tiene que decir cada uno.
const GENERATORS = {
  'keel-go': {
    plan: planGo,
    port: /internal\/domain\/template_repository\.go$/,
    portMethod: 'ListVariables(ctx context.Context, templateID uuid.UUID, pageable Pageable) (Page[*TemplateVariable], error)',
    adapter: /internal\/infrastructure\/(postgres|mongo)\/template_repository\.go$/,
    adapterMethod: 'func (r *TemplateRepository) ListVariables(',
    note: 'h.templateRepository.ListVariables('
  },
  'keel-dotnet': {
    plan: planDotnet,
    port: /Domain\/Repository\/ITemplateRepository\.cs$/,
    portMethod: 'Task<Page<TemplateVariable>> ListVariables(Guid templateId, Pageable pageable, CancellationToken cancellationToken = default);',
    adapter: /Persistence\/Repositories\/TemplateRepository\.cs$/,
    adapterMethod: 'public async Task<Page<TemplateVariable>> ListVariables(',
    note: 'templateRepository.ListVariables('
  },
  'keel-nest': {
    plan: planNest,
    port: /domain\/repository\/template-repository\.ts$/,
    portMethod: 'abstract listVariables(templateId: string, pageable: Pageable): Promise<Page<TemplateVariable>>;',
    adapter: /persistence\/repositories\/template-repository-impl\.ts$/,
    adapterMethod: 'async listVariables(templateId: string, pageable: Pageable): Promise<Page<TemplateVariable>>',
    note: 'this.templateRepository.listVariables('
  },
  'keel-spring': {
    plan: planSpring,
    port: /domain\/repository\/TemplateRepository\.java$/,
    portMethod: 'Page<TemplateVariable> listVariables(UUID templateId, Pageable pageable);',
    adapter: /persistence\/repositories\/TemplateRepositoryImpl\.java$/,
    adapterMethod: 'public Page<TemplateVariable> listVariables(UUID templateId, Pageable pageable)',
    note: 'templateRepository.listVariables('
  }
};

function emitted(spec, design) {
  const service = loadService(path.join(FIXTURES_DIR, design.from));
  const layers = structuredClone(service.layers);
  design.mutate(layers);
  const database = layers.persistence?.default?.model === 'document' ? 'mongodb' : 'postgresql';
  return spec.plan({ ...service, layers, workspace: FIXTURES_DIR, stack: { database, broker: 'rabbitmq' }, acceptUnready: true }).files;
}
const flat = (text) => text.replace(/\s*(\/\/\/?|\*|#)\s*/g, ' ').replace(/\s+/g, ' ');

for (const [generator, spec] of Object.entries(GENERATORS)) {
  for (const design of CHILD_PAGE_DESIGNS) {
    test(`${generator} · ${design.name}: la página de las hijas en el puerto, el adaptador y la nota (G60)`, () => {
      const files = emitted(spec, design);
      const port = files.find((file) => spec.port.test(file.path));
      assert.ok(port?.content.includes(spec.portMethod), `${generator}: el puerto no lleva ${spec.portMethod}`);
      const adapter = files.find((file) => spec.adapter.test(file.path));
      assert.ok(adapter?.content.includes(spec.adapterMethod), `${generator}: el adaptador no implementa la página`);
      // El desempate por id, en la rama que sea.
      assert.match(adapter.content, /"_id"|'_id'|"id"|'id'/, `${generator}: sin desempate por id`);
      const notes = files.filter((file) => typeof file.content === 'string').map((file) => flat(file.content)).join('\n');
      assert.ok(notes.includes(spec.note), `${generator}: la nota del handler no nombra ${spec.note}`);
    });
  }

  test(`${generator}: sin la query paginada de la hija no hay página`, () => {
    const service = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));
    const files = spec.plan({ ...service, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true }).files;
    assert.ok(!files.some((file) => typeof file.content === 'string' && /[Ll]istVariables/.test(file.content)), generator);
  });
}
