// La puerta de la HUELLA en los cuatro generadores (plan de robustez, inc. 5; lo neutral en keel-core/gen/footprint-gate.js
// y su prueba, que ejecuta el bash). Aquí, lo que cada generador pone: que emite la puerta, que la lista dice la verdad
// sobre lo que emite, que lo que declara AMPLIABLE existe (una regla que no casa con nada se pudre en silencio y deja de
// proteger) y que su pipeline —el agente de calidad y la skill— la ejecuta y sabe declarar un hueco.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFixtures, loadService } from '@keel-system/keel-core';
import {
  AGENT_HOLE,
  COMMON_EXTENSIBLE,
  FOOTPRINT_LIST,
  FOOTPRINT_SCRIPT,
  GENERATOR_GAPS_FILE,
  extensibleRule,
  footprintDigest,
  footprintScript
} from '@keel-system/keel-core/gen/footprint-gate';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { AGENT_EXTENSIBLE as GO_EXTENSIBLE } from '../src/lib/agent-extensible.js';
import { AGENT_EXTENSIBLE as DOTNET_EXTENSIBLE } from '../../keel-dotnet/src/lib/agent-extensible.js';
import { AGENT_EXTENSIBLE as NEST_EXTENSIBLE } from '../../keel-nest/src/lib/agent-extensible.js';
import { AGENT_EXTENSIBLE as SPRING_EXTENSIBLE } from '../../keel-spring/src/lib/agent-extensible.js';
import { DIGEST_VIEWS } from '../src/lib/digest-views.js';
import { FIXTURES_DIR, makeWorkspace } from './helpers/workspace.js';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const GENERATORS = {
  spring: { plan: planSpring, extensible: SPRING_EXTENSIBLE, views: null },
  nest: { plan: planNest, extensible: NEST_EXTENSIBLE, views: null },
  dotnet: { plan: planDotnet, extensible: DOTNET_EXTENSIBLE, views: null },
  go: { plan: planGo, extensible: GO_EXTENSIBLE, views: DIGEST_VIEWS }
};
// Un relacional y un documental del par del MVP: las rutas de los repositorios cambian con el modelo.
const DESIGNS = ['notification-mailer', 'notification-mailer-mongo'];

const plans = new Map();
function planOf(generator, design) {
  const key = `${generator}/${design}`;
  if (!plans.has(key)) {
    const dir = path.join(FIXTURES_DIR, design);
    const { manifest, layers } = loadService(dir);
    const { files } = GENERATORS[generator].plan({ manifest, layers, fixtures: loadFixtures(dir).doc, workspace: makeWorkspace() });
    plans.set(key, files);
  }
  return plans.get(key);
}

for (const generator of Object.keys(GENERATORS)) {
  const { extensible, views } = GENERATORS[generator];

  test(`${generator}: la lista sella lo que emite completo, con su huella, y nada con hueco, ampliable o con vista`, () => {
    for (const design of DESIGNS) {
      const files = planOf(generator, design);
      const byPath = new Map(files.map((entry) => [entry.path, entry]));
      assert.equal(byPath.get(FOOTPRINT_SCRIPT)?.content, footprintScript(), `${design}: el script es el neutral`);
      const listed = byPath
        .get(FOOTPRINT_LIST)
        .content.split('\n')
        .filter((line) => line && !line.startsWith('#'))
        .map((line) => line.split('  '));
      assert.ok(listed.length > 100, `${design}: pocos sellados (${listed.length})`);
      for (const [digest, relative] of listed) {
        const entry = byPath.get(relative);
        assert.ok(entry, `${design}: ${relative} está en la lista y no se emite`);
        assert.equal(digest, footprintDigest(entry.content), `${design}: la huella de ${relative}`);
        assert.ok(!entry.content.includes(AGENT_HOLE), `${design}: ${relative} lleva un hueco y está sellado`);
        assert.equal(extensibleRule(relative, [...COMMON_EXTENSIBLE, ...extensible]), null, `${design}: ${relative} es ampliable`);
        assert.ok(!views?.[relative], `${design}: ${relative} tiene vista`);
      }
      const sealed = new Set(listed.map(([, relative]) => relative));
      const holes = files.filter((entry) => typeof entry.content === 'string' && entry.content.includes(AGENT_HOLE));
      assert.ok(holes.length > 0 && holes.every((entry) => !sealed.has(entry.path)), `${design}: lo que tiene hueco queda fuera`);
    }
  });

  test(`${generator}: cada regla de lo ampliable casa con algo que emite`, () => {
    const emitted = DESIGNS.flatMap((design) => planOf(generator, design).map((entry) => entry.path));
    for (const rule of [...COMMON_EXTENSIBLE, ...extensible]) {
      assert.ok(rule.why.length >= 20, `${rule.pattern}: el motivo`);
      assert.ok(
        emitted.some((relative) => rule.pattern.test(relative)),
        `${rule.pattern} no casa con nada de lo que emite ${generator}: o la ruta cambió o la regla sobra`
      );
    }
  });

  test(`${generator}: el agente de calidad pasa la puerta y la skill cuenta los huecos declarados`, () => {
    const quality = fs.readFileSync(path.join(packages, `keel-${generator}`, 'assets', 'agents', `keel-${generator}-quality.md`), 'utf8');
    for (const needle of ['bash infra/check-footprint.sh', GENERATOR_GAPS_FILE, '`missing`', '`change`', 'footprint: OK | KO']) {
      assert.ok(quality.includes(needle), `keel-${generator}-quality.md no dice ${needle}`);
    }
    const skill = planOf(generator, DESIGNS[0]).find((entry) => entry.path.endsWith(`keel-generate-${generator}/SKILL.md`));
    assert.ok(skill, 'la skill del proyecto');
    assert.ok(skill.content.includes(GENERATOR_GAPS_FILE) && skill.content.includes(`keel-${generator} check`), 'el informe cuenta generator-gaps.yaml');
  });
}
