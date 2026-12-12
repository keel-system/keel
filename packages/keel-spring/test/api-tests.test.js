// G148 (segundo control de file-vault, 2026-12-11): keel-spring emite la prueba de la API (`ApiTests`) con los MISMOS
// casos que keel-nest, keel-dotnet y keel-go (keel-core/gen/api-cases.js). Sin JDK: la forma y la paridad de los casos.
// La que la EJECUTA es `npm run api-check` (con su `--sabotage=not-found|method-not-allowed`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { loadService } from '@keel-system/keel-core';
import { buildModel } from '../src/lib/model.js';
import { planService } from '../src/scaffold/index.js';
import { API_TESTS_CLASS, apiCases, usesApiTests } from '../src/scaffold/api-tests.js';
import { apiCases as nestCases } from '../../keel-nest/src/scaffold/api-tests.js';
import { buildModel as neutralModel } from '@keel-system/keel-core/gen/model';
import { TS_PROJECTION } from '../../keel-nest/src/lib/ts-projection.js';
import { resolveStack } from '@keel-system/keel-core/gen/stack';
import { FIXTURES_DIR } from './helpers/workspace.js';

const fixtures = fs.readdirSync(FIXTURES_DIR).filter((name) => fs.existsSync(path.join(FIXTURES_DIR, name, 'service.keel.yaml')));

function apiTestsOf(fixture) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
  const plan = planService({ manifest, layers, workspace: FIXTURES_DIR, acceptUnready: true });
  return plan.files.find((file) => file.path.endsWith(`/${API_TESTS_CLASS}.java`))?.content ?? null;
}

test('toda fixture con rutas y sin clave de API lleva ApiTests en el source set test', () => {
  for (const fixture of fixtures) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
    const model = buildModel({ manifest, layers });
    const content = apiTestsOf(fixture);
    assert.equal(Boolean(content), usesApiTests(model), fixture);
    if (!content) continue;
    assert.match(content, /@SpringBootTest\s+@AutoConfigureMockMvc\s+@ActiveProfiles\("test"\)/, fixture);
    assert.match(content, /void unaRutaQueNoExisteEs404ConErrorResponse\(\)/, fixture);
  }
});

test('los casos de keel-spring son los de keel-nest: la misma elección de keel-core sobre el mismo diseño', () => {
  for (const fixture of fixtures) {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, fixture));
    const spring = buildModel({ manifest, layers });
    if (!usesApiTests(spring)) continue;
    let nest;
    try {
      nest = neutralModel({ manifest, layers, stack: resolveStack({}, layers), projection: TS_PROJECTION });
    } catch {
      continue; // keel-nest rechaza la fixture: no hay con qué comparar
    }
    const strip = (cases) => Object.fromEntries(Object.entries(cases).map(([key, value]) => [key, { method: value.method, url: value.url, field: value.field }]));
    assert.deepEqual(strip(apiCases(spring)), strip(nestCases(nest)), fixture);
  }
});

test('con JWT, la credencial lleva los claims de un token que satisface toda regla y spring-security-test va en el build', () => {
  const content = apiTestsOf('asset-vault');
  assert.match(content, /SecurityMockMvcRequestPostProcessors\.jwt\(\)/);
  assert.match(content, /Map\.entry\("realm_access", Map\.of\("roles", List\.of\(/);
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'asset-vault'));
  const gradle = planService({ manifest, layers, workspace: FIXTURES_DIR, acceptUnready: true }).files.find((file) => file.path === 'build.gradle').content;
  assert.match(gradle, /testImplementation 'org\.springframework\.security:spring-security-test'/);
});

test('con almacenamiento, el puerto que escribe el agente va sustituido: el contexto arranca recién generado', () => {
  assert.match(apiTestsOf('asset-vault'), /@MockitoBean\s+private FileStorage fileStorage;/);
});
