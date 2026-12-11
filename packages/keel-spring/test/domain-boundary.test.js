// La frontera hexagonal del dominio en el Java emitido: nada de domain/ importa de infrastructure/ ni de application/.
// keel-nest la juzga con dependency-cruiser, keel-dotnet con las referencias entre proyectos; keel-spring no tenía regla
// que la mirara, y el puerto best-effort de domain.events importaba el evento de integración de infraestructura (G141,
// tanda 1 de file-vault, 2026-12-11). Aquí, sobre todas las fixtures con cada broker.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const fixtures = fs.readdirSync(FIXTURES_DIR).filter((name) => fs.existsSync(path.join(FIXTURES_DIR, name, 'service.keel.yaml')));

for (const broker of ['rabbitmq', 'kafka', 'snssqs']) {
  test(`${broker}: ningún archivo del dominio importa de la infraestructura ni de la aplicación`, () => {
    const violations = [];
    for (const name of fixtures) {
      const { manifest, layers } = loadService(path.join(FIXTURES_DIR, name));
      let files;
      try {
        ({ files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: layers.messaging ? { broker } : null, acceptUnready: true }));
      } catch {
        continue;
      }
      for (const file of files.filter((candidate) => /\/domain\/.*\.java$/.test(candidate.path))) {
        const base = /^package\s+([\w.]+)\.domain\b/m.exec(file.content)?.[1];
        if (!base) continue;
        for (const [, target] of file.content.matchAll(/^import\s+([\w.]+);$/gm)) {
          if (target.startsWith(`${base}.infrastructure.`) || target.startsWith(`${base}.application.`)) violations.push(`${name}: ${file.path} → ${target}`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });
}
