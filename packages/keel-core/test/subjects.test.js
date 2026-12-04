// El índice de los sujetos compartidos (test/helpers/subjects.js) contra el directorio del que sale: cada lista de
// sujetos de un `*-designs.js` está en él, los nombres no se repiten y cada sujeto deriva un diseño que el validador no
// rechaza. Un sujeto con errores mecánicos no mide el generador: mide un diseño que nadie podría generar.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadService } from '../src/index.js';
import { checkCrossRefs } from '../src/lib/crossrefs.js';
import { SHARED_SUBJECTS, SUBJECT_LISTS, subjectCoverage } from './helpers/subjects.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HELPERS_DIR = path.join(here, 'helpers');
const FIXTURES_DIR = path.join(here, '..', '..', '..', 'fixtures', 'designs');

const isSubject = (value) =>
  value && typeof value === 'object' && typeof value.name === 'string' && typeof value.from === 'string' && typeof value.mutate === 'function';

test('cada lista de sujetos de un *-designs.js está en el índice', async () => {
  const unindexed = [];
  for (const file of fs.readdirSync(HELPERS_DIR).filter((name) => name.endsWith('-designs.js'))) {
    const module = await import(pathToFileURL(path.join(HELPERS_DIR, file)).href);
    for (const [exported, value] of Object.entries(module)) {
      const list = Array.isArray(value) ? value : [value];
      if (list.length === 0 || !list.every(isSubject)) continue;
      const indexed = SUBJECT_LISTS[exported];
      if (!indexed || !list.every((subject) => indexed.includes(subject))) unindexed.push(`${file}: ${exported}`);
    }
  }
  assert.deepEqual(unindexed, [], 'listas de sujetos fuera de test/helpers/subjects.js');
});

test('los nombres de los sujetos no se repiten', () => {
  const seen = new Map();
  const repeated = [];
  for (const subject of SHARED_SUBJECTS) {
    if (seen.has(subject.name)) repeated.push(`${subject.name}: ${seen.get(subject.name)} y ${subject.list}`);
    seen.set(subject.name, subject.list);
  }
  assert.deepEqual(repeated, []);
});

for (const subject of SHARED_SUBJECTS) {
  test(`${subject.name}: deriva de una fixture y el validador no le pone errores`, () => {
    const dir = path.join(FIXTURES_DIR, subject.from);
    assert.ok(fs.existsSync(path.join(dir, 'service.keel.yaml')), `no existe la fixture ${subject.from}`);
    const { manifest, layers, errors } = loadService(dir);
    assert.deepEqual(errors, []);
    subject.mutate(layers, manifest);
    assert.deepEqual(checkCrossRefs({ layers }).errors.map((e) => e.id ?? e), []);
  });
}

test('subjectCoverage: lo que falta, la exclusión rancia y la que no dice por qué', () => {
  const [first, second] = SHARED_SUBJECTS;
  const rest = SHARED_SUBJECTS.slice(2).map((subject) => subject.name);
  const coverage = subjectCoverage([...rest, 'otro'], {
    [second.name]: 'corto',
    'ya-no-existe': 'un motivo largo de sobra para pasar el umbral',
    [rest[0]]: 'un motivo largo de sobra para pasar el umbral'
  });
  assert.deepEqual(coverage.missing, [`${first.name} (${first.list})`]);
  assert.deepEqual(coverage.stale, ['ya-no-existe', rest[0]]);
  assert.deepEqual(coverage.unexplained, [second.name]);
});
