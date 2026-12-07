// La gramática cerrada de marcadores (`mail.templating.syntax: markers`, DSL 2.33, designGap templating-marker-grammar de las
// corridas notifications): EJECUTA el MarkerTemplateRenderer que emite keel-nest para el sujeto mailer-markers contra los
// casos TM-* de keel-core, y cada sabotaje de TM_SABOTAGES, aplicado a lo emitido, cae en exactamente sus casos.

import test from 'node:test';
import assert from 'node:assert/strict';
import { TM_CASES, TM_SABOTAGES, TM_VARIABLES } from '@keel-system/keel-core/gen/template-markers';
import { MARKER_DESIGNS } from '../../keel-core/test/helpers/marker-designs.js';
import { planFixture, transpileTree } from './helpers/emitted.js';

const NEST_STUB = `
export const Inject = () => () => {};
export const Injectable = () => () => {};
export const Global = () => () => {};
export const Module = () => () => {};
export class Logger { constructor() {} log() {} warn() {} error() {} }
`;
const RENDERER = 'src/infrastructure/mail/marker-template-renderer.ts';
const design = MARKER_DESIGNS.find((entry) => entry.name === 'mailer-markers');

/** Lo que cada sabotaje cambia en el renderizador emitido (conserva la forma: sigue compilando). */
const EDITS = {
  'markers-tab': ['"\\\\{\\\\{ *(', '"\\\\{\\\\{[ \\\\t]*('],
  'markers-two-pass': ['    return out;\n  }', '    return cacheKey === null ? out : this.render(part, null as unknown as string, out, variables);\n  }'],
  'markers-no-escape': ['out += part === TemplatePart.HTML ? escapeHtml(text) : text;', 'out += text;']
};

function emitted(sabotage = null) {
  const { files } = planFixture(design.from, { mutate: design.mutate, stack: { database: 'postgresql', broker: 'rabbitmq' } });
  if (!sabotage) return files;
  const [from, to] = EDITS[sabotage];
  return files.map((file) => {
    if (file.path !== RENDERER) return file;
    assert.ok(file.content.includes(from), `${sabotage}: el renderizador ya no tiene la forma que rompe`);
    return { ...file, content: file.content.replace(from, to) };
  });
}

/** Los casos TM que fallan con el renderizador emitido (vacío = todos pasan). */
async function failing(files) {
  const { MarkerTemplateRenderer } = await transpileTree(files, { stubs: { '@nestjs/common': NEST_STUB } }).load(RENDERER);
  const { TemplatePart } = await transpileTree(files, { stubs: { '@nestjs/common': NEST_STUB } }).load('src/application/port/out/template-renderer.ts');
  const renderer = new MarkerTemplateRenderer();
  const failed = [];
  for (const tm of TM_CASES) {
    let compiles = true;
    try {
      renderer.compile(tm.source);
    } catch {
      compiles = false;
    }
    const ok =
      compiles === tm.compiles &&
      JSON.stringify(renderer.markers(tm.source)) === JSON.stringify(tm.names) &&
      renderer.render(TemplatePart.TEXT, tm.id, tm.source, TM_VARIABLES) === tm.text &&
      renderer.render(TemplatePart.SUBJECT, tm.id, tm.source, TM_VARIABLES) === tm.text &&
      renderer.render(TemplatePart.HTML, tm.id, tm.source, TM_VARIABLES) === tm.html;
    if (!ok) failed.push(tm.id);
  }
  return failed;
}

test('el sujeto emite el renderizador de marcadores y no el de Handlebars', () => {
  const files = emitted();
  assert.ok(files.some((file) => file.path === RENDERER));
  assert.ok(!files.some((file) => file.path.endsWith('handlebars-template-renderer.ts')));
  const pkg = JSON.parse(files.find((file) => file.path === 'package.json').content);
  assert.equal(pkg.dependencies.handlebars, undefined, 'con markers no hace falta handlebars');
});

test('el renderizador emitido cumple los casos TM de keel-core', async () => {
  assert.deepEqual(await failing(emitted()), []);
});

for (const [id, { breaks }] of Object.entries(TM_SABOTAGES)) {
  test(`sabotaje ${id}: cae en exactamente ${breaks.join(', ')}`, async () => {
    assert.deepEqual(await failing(emitted(id)), breaks);
  });
}
