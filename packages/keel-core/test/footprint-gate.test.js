// La puerta de la HUELLA (plan de robustez, inc. 5): `infra/check-footprint.sh` se EJECUTA sobre un proyecto escrito
// desde un plan sintético, con cada desenlace y su código de salida. Lo que sella y lo que no, en `sealedFiles`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  AGENT_HOLE,
  FOOTPRINT_LIST,
  FOOTPRINT_SCRIPT,
  GENERATOR_GAPS_FILE,
  GENERATOR_GAPS_FORM,
  footprintDigest,
  footprintFiles,
  readGeneratorGapsFile,
  sealedFiles
} from '../src/lib/gen/footprint-gate.js';
import { tmpDir } from './helpers/tmp.js';

const PLAN = [
  { path: 'src/app/module.ts', content: 'export const module = 1;\n' },
  { path: 'src/app/handler.ts', content: `// ${AGENT_HOLE}: el caso de uso\n` },
  { path: 'src/domain/repository/thing-repository.ts', content: 'export abstract class ThingRepository {}\n' },
  { path: 'README.md', content: '# Servicio\n' },
  { path: 'go.mod', content: 'module x\n' },
  { path: 'gradle/wrapper/gradle-wrapper.jar', sourceFile: 'binario' },
  { path: 'infra/check-logging.sh', content: '#!/usr/bin/env bash\nexit 0\n' }
];
const EXTENSIBLE = [{ pattern: /^src\/domain\/repository\/[^/]+\.ts$/, why: 'el puerto' }];
const VIEWS = { 'go.mod': (text) => text };

function project() {
  const dir = tmpDir('keel-footprint-');
  const files = [...PLAN.filter((entry) => entry.content != null), ...footprintFiles(PLAN, { extensible: EXTENSIBLE, views: VIEWS })];
  for (const entry of files) {
    fs.mkdirSync(path.dirname(path.join(dir, entry.path)), { recursive: true });
    fs.writeFileSync(path.join(dir, entry.path), entry.content);
  }
  return dir;
}

function gate(dir) {
  const result = spawnSync('bash', [FOOTPRINT_SCRIPT], { cwd: dir, encoding: 'utf8' });
  return { status: result.status, out: result.stdout + result.stderr };
}

test('sella lo de texto sin hueco, ni ampliable, ni con vista; el script se sella y la lista no se lista', () => {
  const [script, list] = footprintFiles(PLAN, { extensible: EXTENSIBLE, views: VIEWS });
  assert.deepEqual([script.path, list.path], [FOOTPRINT_SCRIPT, FOOTPRINT_LIST]);
  const listed = list.content
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('  ')[1]);
  assert.deepEqual(listed, ['infra/check-footprint.sh', 'infra/check-logging.sh', 'src/app/module.ts']);
  assert.ok(!script.content.includes(AGENT_HOLE) && !list.content.includes(AGENT_HOLE), 'la puerta no puede llevar la marca que la excluye');
  assert.deepEqual(
    sealedFiles(PLAN, { extensible: EXTENSIBLE, views: VIEWS }).map((entry) => entry.path),
    ['infra/check-logging.sh', 'src/app/module.ts']
  );
  assert.equal(footprintDigest('a\r\nb\r\n'), footprintDigest('a\nb\n'));
});

test('recién generado, la puerta sale en verde', () => {
  const { status, out } = gate(project());
  assert.equal(status, 0, out);
  assert.match(out, /RESULTADO: OK — 3 archivos sellados/);
});

test('un archivo sellado cambiado o borrado sin declarar la pone en rojo; lo ampliable, lo que tiene hueco y los \\r no', () => {
  const dir = project();
  fs.appendFileSync(path.join(dir, 'src/domain/repository/thing-repository.ts'), 'export const more = 1;\n');
  fs.writeFileSync(path.join(dir, 'src/app/handler.ts'), 'hecho\n');
  fs.appendFileSync(path.join(dir, 'README.md'), '## Despliegue\n');
  fs.writeFileSync(path.join(dir, 'infra/check-logging.sh'), '#!/usr/bin/env bash\r\nexit 0\r\n');
  assert.equal(gate(dir).status, 0, 'los \\r de un clon con autocrlf no cuentan');

  fs.appendFileSync(path.join(dir, 'src/app/module.ts'), 'export const parche = 2;\n');
  fs.rmSync(path.join(dir, 'infra/check-logging.sh'));
  const { status, out } = gate(dir);
  assert.equal(status, 1, out);
  assert.match(out, /SIN DECLARAR cambiado {2}src\/app\/module\.ts/);
  assert.match(out, /SIN DECLARAR borrado {2}infra\/check-logging\.sh/);
  assert.match(out, /RESULTADO: KO — 2 archivo/);
});

test('lo declarado en generator-gaps.yaml deja pasar la puerta, y una declaración que no es de un sellado se avisa', () => {
  const dir = project();
  fs.appendFileSync(path.join(dir, 'src/app/module.ts'), 'export const parche = 2;\n');
  fs.rmSync(path.join(dir, 'infra/check-logging.sh'));
  fs.writeFileSync(
    path.join(dir, GENERATOR_GAPS_FILE),
    [
      'generator: keel-x@0.1.0',
      'gaps:',
      '  - file: src/app/module.ts',
      '    missing: el módulo no registraba el puerto',
      '    change: lo registré',
      "  - file: 'infra/check-logging.sh'  # se borró",
      '    missing: a',
      '    change: b',
      '  - file: src/app/handler.ts',
      '    missing: a',
      '    change: b',
      ''
    ].join('\n')
  );
  const { status, out } = gate(dir);
  assert.equal(status, 0, out);
  assert.match(out, /declarado {3}cambiado {2}src\/app\/module\.ts/);
  assert.match(out, /aviso: generator-gaps\.yaml declara src\/app\/handler\.ts, que no es un archivo sellado/);
  assert.match(out, /RESULTADO: OK — 3 archivos sellados; 2 cambiado/);
  const gaps = readGeneratorGapsFile(dir);
  assert.equal(gaps.entries.length, 3);
  assert.equal(gaps.generator, 'keel-x@0.1.0');
  assert.equal(gaps.error, null);
});

test('sin la lista, la puerta sale con 2; una entrada incompleta se dice al leerla', () => {
  const dir = project();
  fs.rmSync(path.join(dir, FOOTPRINT_LIST));
  assert.equal(gate(dir).status, 2);
  fs.writeFileSync(path.join(dir, GENERATOR_GAPS_FILE), 'gaps:\n  - file: a\n');
  assert.match(readGeneratorGapsFile(dir).error, /1 entrada\(s\) sin file, missing o change/);
  for (const field of ['`file`', '`missing`', '`change`', '`generator`']) assert.ok(GENERATOR_GAPS_FORM.includes(field), field);
});
