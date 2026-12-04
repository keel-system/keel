// La matriz de formas (test/helpers/shape-matrix.js) no miente: cada punto dice de cada tipo si lo recorre o por qué no,
// cada diseño generado pasa validateService sin errores (un diseño que el validador rechaza no mide ningún generador) y
// cada mecanismo del catálogo de paridad dice qué puntos interpola o por qué ninguno. La red que la recorre es la de
// compilación de los cuatro generadores, por el índice de sujetos.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { loadService } from '../src/index.js';
import { validateService } from '../src/lib/validate-service.js';
import { CATALOG_MECHANISMS, MECHANISM_POINTS, SHAPE_MATRIX_DESIGNS, SHAPE_POINTS, SHAPE_TYPE_NAMES } from './helpers/shape-matrix.js';
import { SHARED_SUBJECTS } from './helpers/subjects.js';
import { tmpDir } from './helpers/tmp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(here, '..', '..', '..', 'fixtures', 'designs');

test('cada punto dice de cada tipo si lo recorre o por qué no, y no las dos cosas', () => {
  const problems = [];
  for (const [name, point] of Object.entries(SHAPE_POINTS)) {
    for (const type of SHAPE_TYPE_NAMES) {
      const admitted = point.admits.includes(type);
      const excluded = Object.hasOwn(point.excluded, type);
      if (admitted === excluded) problems.push(`${name}: ${type} ${admitted ? 'admitido y excluido' : 'ni admitido ni excluido'}`);
      if (excluded && point.excluded[type].trim().length < 20) problems.push(`${name}: ${type} excluido sin motivo`);
    }
    for (const type of [...point.admits, ...Object.keys(point.excluded)]) {
      if (!SHAPE_TYPE_NAMES.includes(type)) problems.push(`${name}: ${type} no es un tipo de la matriz`);
    }
  }
  assert.deepEqual(problems, []);
});

test('cada mecanismo del catálogo de paridad dice qué puntos interpola o por qué ninguno', () => {
  assert.deepEqual(Object.keys(MECHANISM_POINTS).sort(), [...CATALOG_MECHANISMS].sort(), 'MECHANISM_POINTS no cubre gen/mechanisms.js');
  const problems = [];
  for (const [mechanism, entry] of Object.entries(MECHANISM_POINTS)) {
    if (entry.points) {
      for (const point of entry.points) if (!(point in SHAPE_POINTS)) problems.push(`${mechanism}: ${point} no es un punto`);
    } else if (typeof entry.none !== 'string' || entry.none.trim().length < 20) {
      problems.push(`${mechanism}: ni puntos ni motivo`);
    }
  }
  const cited = new Set(Object.values(MECHANISM_POINTS).flatMap((entry) => entry.points ?? []));
  for (const point of Object.keys(SHAPE_POINTS)) if (!cited.has(point)) problems.push(`${point}: ningún mecanismo lo interpola`);
  assert.deepEqual(problems, []);
});

test('los diseños de la matriz son sujetos del índice', () => {
  const names = new Set(SHARED_SUBJECTS.map((subject) => subject.name));
  assert.deepEqual(SHAPE_MATRIX_DESIGNS.filter((design) => !names.has(design.name)).map((design) => design.name), []);
});

for (const design of SHAPE_MATRIX_DESIGNS) {
  test(`${design.name}: pasa validateService sin errores`, () => {
    const dir = path.join(tmpDir('keel-shape-'), design.name);
    fs.cpSync(path.join(FIXTURES_DIR, design.from), dir, { recursive: true });
    const { layers } = loadService(dir);
    design.mutate(layers);
    for (const [layer, content] of Object.entries(layers)) {
      fs.writeFileSync(path.join(dir, `${layer}.keel.yaml`), YAML.stringify(content));
    }
    const result = validateService(dir, { wip: true });
    assert.deepEqual(result.loadErrors, []);
    assert.deepEqual(result.schemaErrors.map((entry) => `${entry.file}: ${JSON.stringify(entry.errors.slice(0, 3))}`), []);
    assert.deepEqual(result.crossRefErrors, []);
  });
}
