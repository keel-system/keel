// G43 (corridas de control notifications-spring y notifications-nest, 2026-12-05, PLAN-ROBUSTEZ-GENERADORES.md inc. 6b):
// la skill de los cuatro pedía comprobar que «esta raíz es un repo git», y dentro del workspace de diseño eso pasa
// siempre: el proyecto vive en `services/`, que el repo del workspace ignora. La precondición es ahora que esta raíz sea la
// de SU repo (`git rev-parse --show-prefix` vacío), con el texto NEUTRAL de keel-core/gen/skill-preconditions.js.
//
// Aquí, la skill emitida de los cuatro lleva esa frase y no la vieja; y la orden se EJECUTA con git: vacía en la raíz de un
// repo, una ruta en un subdirectorio ignorado de otro repo y un fallo fuera de cualquiera, que son los tres casos que la
// frase distingue.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { GIT_ROOT_PRECONDITION } from '@keel-system/keel-core/gen/skill-preconditions';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';
import { tmpDir } from './helpers/tmp.js';

const GENERATORS = { 'keel-go': planGo, 'keel-dotnet': planDotnet, 'keel-nest': planNest, 'keel-spring': planSpring };

const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));

for (const [name, plan] of Object.entries(GENERATORS)) {
  test(`${name}: la skill pide que esta raíz sea la de SU repo git, no solo un repo (G43)`, () => {
    const { files } = plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
    const skills = files.filter((file) => /\/keel-generate-[a-z]+\/SKILL\.md$/.test(file.path));
    assert.ok(skills.length > 0, `${name} no emite la skill del generador`);
    for (const skill of skills) {
      const text = skill.content.replace(/\s+/g, ' ');
      assert.ok(text.includes(GIT_ROOT_PRECONDITION), `${name}: ${skill.path} no lleva la precondición del repo propio`);
      assert.doesNotMatch(text, /esta raíz es un repo git \(si no/, `${name}: ${skill.path} conserva la precondición vieja`);
    }
  });
}

function git(cwd, ...args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

test('la orden de la precondición distingue los tres casos que la frase nombra', (t) => {
  if (git(process.cwd(), '--version').status !== 0) return t.skip('sin git');
  const root = tmpDir('skill-git-root-');
  // Fuera de cualquier repo: falla. (El tmp del proceso puede colgar de un repo; GIT_CEILING_DIRECTORIES lo corta.)
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  const ceiling = { ...process.env, GIT_CEILING_DIRECTORIES: root };
  const lone = spawnSync('git', ['rev-parse', '--show-prefix'], { cwd: outside, encoding: 'utf8', env: ceiling });
  assert.notEqual(lone.status, 0, 'fuera de un repo, la orden tenía que fallar');

  // El workspace con services/ ignorado: dentro del proyecto, la orden imprime su ruta.
  const workspace = path.join(root, 'workspace');
  const project = path.join(workspace, 'services', 'notification-mailer-go');
  fs.mkdirSync(project, { recursive: true });
  assert.equal(git(workspace, 'init', '-q', '-b', 'main').status, 0);
  fs.writeFileSync(path.join(workspace, '.gitignore'), 'services/\n');
  const nested = git(project, 'rev-parse', '--show-prefix');
  assert.equal(nested.status, 0);
  assert.equal(nested.stdout.trim(), 'services/notification-mailer-go/', 'dentro del workspace, la orden tenía que imprimir la ruta');

  // Con su propio repo: vacía.
  assert.equal(git(project, 'init', '-q', '-b', 'main').status, 0);
  const own = git(project, 'rev-parse', '--show-prefix');
  assert.equal(own.status, 0);
  assert.equal(own.stdout.trim(), '', 'en la raíz de su repo, la orden tenía que salir vacía');
});
