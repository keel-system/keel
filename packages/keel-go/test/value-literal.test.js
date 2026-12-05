// El LITERAL de un valor del diseño, en un solo sitio por generador (PLAN-ROBUSTEZ-GENERADORES.md, inc. 4): `valueLiteral`
// del contrato de proyección (keel-core/gen/projection.js). G18, G28, G29, G32, G36 y G38 fueron la misma falta en
// sitios distintos: un emisor escribía a mano el valor de un enum (sin cualificar, sin su import, con el tipo de otro
// campo o con el literal en vez de la constante).
//
// Aquí, sin red: (1) la proyección de los cuatro escribe el mismo valor con las mismas reglas sobre la matriz de formas,
// y (2) ningún emisor de `src/scaffold/` vuelve a escribir el valor de un enum de un CAMPO por su cuenta. Los estados del
// ciclo de vida (`enumType` + la constante del lifecycle) y la declaración del propio enum no son valores de un campo y
// quedan fuera. Que lo emitido compila lo dicen las redes de tipos de los cuatro sobre los `shape-*`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { PROJECTION_MEMBERS } from '@keel-system/keel-core/gen/projection';
import { SHAPE_MATRIX_DESIGNS } from '../../keel-core/test/helpers/shape-matrix.js';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { GO_PROJECTION } from '../src/lib/go-projection.js';
import { CS_PROJECTION } from '../../keel-dotnet/src/lib/cs-projection.js';
import { TS_PROJECTION } from '../../keel-nest/src/lib/ts-projection.js';
import { JAVA_PROJECTION } from '../../keel-spring/src/lib/java-projection.js';
import { FIXTURES_DIR, makeWorkspace } from './helpers/workspace.js';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// El valor `first` del enum nombrado ShapeKind (constante FIRST), escrito por cada uno.
const GENERATORS = {
  'keel-spring': { plan: planSpring, projection: JAVA_PROJECTION, named: 'ShapeKind.FIRST', quote: '"' },
  'keel-nest': { plan: planNest, projection: TS_PROJECTION, named: 'ShapeKind.FIRST', quote: "'" },
  'keel-dotnet': { plan: planDotnet, projection: CS_PROJECTION, named: 'ShapeKind.First', quote: '"' },
  'keel-go': { plan: planGo, projection: GO_PROJECTION, named: 'domain.ShapeKindFirst', quote: '"' }
};

test('valueLiteral es miembro del contrato de proyección', () => {
  assert.ok('valueLiteral' in PROJECTION_MEMBERS);
});

const subject = SHAPE_MATRIX_DESIGNS.find((design) => design.name === 'shape-when-root');
const workspace = makeWorkspace('keel-value-literal-');

for (const [name, { plan, projection, named, quote }] of Object.entries(GENERATORS)) {
  test(`${name}: valueLiteral escribe el enum cualificado, con su import, desde el literal o la constante`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, subject.from));
    subject.mutate(layers, manifest);
    const { model } = plan({ manifest, layers, workspace });
    const fields = model.entities.flatMap((entity) => entity.fields);
    const kind = fields.find((field) => field.kind === 'enum' && field.namedType === 'ShapeKind');
    const inline = fields.find((field) => field.kind === 'enum' && field.namedType && field.namedType !== 'ShapeKind' && /Enum$/.test(field.namedType));
    assert.ok(kind && inline, 'shape-when-root ya no trae un enum nombrado y uno en línea');

    const fromLiteral = projection.valueLiteral(kind, 'first', { model });
    assert.equal(fromLiteral.code, named);
    assert.ok(fromLiteral.imports.length > 0, 'un enum fuera de su paquete necesita su import');
    // La constante guardada (lo que da `storedWhenValue`) es el mismo valor.
    assert.deepEqual(projection.valueLiteral(kind, 'FIRST', { model }), fromLiteral);
    // Junto al tipo: ni import ni cualificación de paquete.
    const local = projection.valueLiteral(kind, 'first', { model, local: true });
    assert.deepEqual(local.imports, []);
    assert.ok(!local.code.startsWith('domain.'));
    // El valor GUARDADO, para un parámetro de consulta: la constante como texto.
    assert.equal(projection.valueLiteral(kind, 'first', { model, stored: true }).code, `${quote}FIRST${quote}`);
    // El enum EN LÍNEA es su propio tipo (G36, G38): el literal lo nombra a él, no a otro.
    const inlineValue = inline.namedType.startsWith('Shape') ? 'alpha' : null;
    assert.ok(projection.valueLiteral(inline, inlineValue, { model }).code.includes(inline.namedType));
    // Lo que no es enum: el texto entre comillas, el booleano y el número a pelo.
    assert.equal(projection.valueLiteral({ kind: 'scalar', base: 'string' }, 'a', { model }).code, `${quote}a${quote}`);
    assert.equal(projection.valueLiteral({ kind: 'scalar', base: 'boolean' }, true, { model }).code, 'true');
    assert.equal(projection.valueLiteral({ kind: 'scalar', base: 'int' }, 3, { model }).code, '3');
  });
}

// Las formas de escribir A MANO el valor de un enum de un campo que ya fallaron. Un emisor que vuelva a una pone esto en
// rojo: el sitio es `valueLiteral` de su proyección. (El `${…namedType}.${sub.voAccessor}` de un comentario no es un valor.)
const HAND_WRITTEN = [
  { re: /namedType\}\.\$\{(?!sub\.voAccessor)/, why: 'el tipo y la constante concatenados (G29, G32, G36)' },
  { re: /screamingSnake\(String\(/, why: 'la constante adivinada desde el literal sin el enum del diseño' },
  { re: /memberOf\(model, [\w.]*namedType/, why: 'el miembro C# de un campo resuelto fuera de la proyección (G28)' },
  { re: /enumConstant\([\w.]*namedType/, why: 'la constante Go de un campo resuelta fuera de la proyección' },
  { re: /javaType\}\.\$\{[\w.]*stored/, why: 'el valor guardado de un relevo escrito a mano' }
];

test('ningún emisor de los cuatro escribe a mano el valor de un enum de un campo', () => {
  const offenders = [];
  for (const generator of ['keel-spring', 'keel-nest', 'keel-dotnet', 'keel-go']) {
    const dir = path.join(packages, generator, 'src', 'scaffold');
    for (const file of fs.readdirSync(dir, { recursive: true }).filter((entry) => String(entry).endsWith('.js'))) {
      const lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n');
      lines.forEach((line, index) => {
        for (const { re, why } of HAND_WRITTEN) {
          if (re.test(line)) offenders.push(`${generator}/src/scaffold/${file}:${index + 1}: ${why}`);
        }
      });
    }
  }
  assert.deepEqual(offenders, []);
});
