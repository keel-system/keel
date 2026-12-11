// `infra/` es neutral: lo escribe keel-core/gen/infra-scripts.js para los dos generadores, y lo único
// que cambia entre ellos son los textos de la PLATAFORMA. Aquí se mide con una plataforma que no es
// la de ninguno: que cada texto suyo llegue a donde tiene que llegar, que no se cuele ningún texto
// de otro generador y que la tabla de historial de migraciones sustituya a su placeholder en TODOS
// los motores del catálogo —un `{history}` que sobreviviera haría que el reset truncara también el
// historial, y el siguiente arranque reaplicaría el baseline sobre tablas ya existentes—.

import test from 'node:test';
import assert from 'node:assert/strict';
import { infraFiles, concreteCmd } from '../src/lib/gen/infra-scripts.js';
import { DATABASES, MC_IMAGE, MINIO_IMAGE, MC_RELEASE, MC_BINARY_URL } from '../src/lib/gen/infra-catalog.js';

const PROBE = {
  generator: 'keel-probe',
  historyTable: 'probe_history',
  strayProcess: { comment: '# PROBE-STRAY-COMMENT', hint: 'PROBE-HINT', close: 'PROBE-CLOSE' },
  schemaRebuiltBy: { relational: 'PROBE-REBUILT-RELATIONAL', document: 'PROBE-REBUILT-DOCUMENT' },
  schemaHelp: { relational: '# PROBE-HELP-RELATIONAL', document: '# PROBE-HELP-DOCUMENT' },
  httpStubsReadme: (service) => `PROBE-STUBS ${service.name}`,
  extraChecks: () => [{ label: 'PROBE-CHECK', cmd: 'true' }],
  extraFiles: () => [{ path: 'infra/probe.sh', content: 'PROBE-FILE' }]
};

function modelFor(database, extra = {}) {
  const kind = DATABASES[database].kind;
  return {
    service: { name: 'ticket-desk', projectName: 'ticket-desk-probe', artifactId: 'ticket-desk' },
    layersPresent: { persistence: true, ...(extra.layersPresent ?? {}) },
    stack: { database, auth: 'none', cache: null, ...(extra.stack ?? {}) },
    persistenceKind: kind
  };
}

const byPath = (files) => Object.fromEntries(files.map((file) => [file.path, file.content]));
const engines = Object.keys(DATABASES).filter((id) => DATABASES[id].composeService);

test('la tabla de historial de la plataforma sustituye a su placeholder en el reset de todos los motores', () => {
  for (const database of engines) {
    const entry = DATABASES[database];
    if (!entry.cliResetCmd) continue;
    const reset = concreteCmd(entry, 'ticket_desk', entry.cliResetCmd, PROBE);
    assert.doesNotMatch(reset, /\{history\}|\{HISTORY\}/, database);
    if (entry.kind === 'relational') assert.match(reset, /probe_history|PROBE_HISTORY/, database);
  }
});

test('ningún comando del catálogo nombra la tabla de historial de un generador concreto', () => {
  for (const database of Object.keys(DATABASES)) {
    for (const key of ['cliResetCmd', 'cliDropSchemaCmd', 'cliValidateCmd']) {
      assert.doesNotMatch(DATABASES[database][key] ?? '', /flyway|typeorm|migrations\b/i, `${database}.${key}`);
    }
  }
});

test('cada texto de la plataforma llega a su archivo, y el de ningún otro generador', () => {
  for (const database of engines) {
    const files = byPath(infraFiles(modelFor(database), PROBE));
    const kind = DATABASES[database].kind;
    assert.match(files['infra/docker-compose.yaml'], /generada por keel-probe/, database);
    assert.match(files['infra/validate-infra.sh'], /# PROBE-STRAY-COMMENT[\s\S]*PROBE-HINT[\s\S]*PROBE-CLOSE/, database);
    assert.match(files['infra/validate-infra.sh'], /check 'PROBE-CHECK'/, database);
    assert.match(files['infra/reset-db.sh'], new RegExp(`PROBE-REBUILT-${kind.toUpperCase()}`), database);
    assert.match(files['infra/reset-db.sh'], new RegExp(`# PROBE-HELP-${kind.toUpperCase()}`), database);
    assert.equal(files['infra/probe.sh'], 'PROBE-FILE', database);
    for (const content of Object.values(files)) {
      assert.doesNotMatch(content, /flyway|hibernate|gradlew|integrationTest|AbstractFlowIT|MongoIndexConfig|typeorm|vitest/i, database);
    }
  }
});

test('el README del stub HTTP es de la plataforma y solo existe con integraciones salientes', () => {
  const without = byPath(infraFiles(modelFor('postgresql'), PROBE));
  assert.equal(without['infra/http-stubs/README.md'], undefined);
  const withStub = byPath(infraFiles(modelFor('postgresql', { layersPresent: { httpClients: true } }), PROBE));
  assert.equal(withStub['infra/http-stubs/README.md'], 'PROBE-STUBS ticket-desk');
});

test('sin contenedores que levantar, infra/ no existe', () => {
  const model = { ...modelFor('postgresql'), layersPresent: {} };
  assert.deepEqual(infraFiles(model, PROBE), []);
});

// MinIO dejó de publicar imágenes en Docker Hub y en quay.io: las dos piezas salen del fork
// `pgsty`, y el `mc` del toolbox y el del sidecar tienen que ser la MISMA release.
test('el mc del toolbox y el del sidecar son la misma release del fork, y ninguno sale de minio', () => {
  assert.ok(MC_IMAGE.startsWith('docker.io/pgsty/mc:'), MC_IMAGE);
  assert.ok(MINIO_IMAGE.startsWith('docker.io/pgsty/minio:'), MINIO_IMAGE);
  assert.ok(MC_IMAGE.endsWith(`:${MC_RELEASE}`));
  const stamp = MC_RELEASE.replace(/^RELEASE\./, '').replace(/[^0-9]/g, '');
  assert.match(stamp, /^\d{14}$/);
  assert.ok(MC_BINARY_URL.includes(`/download/${MC_RELEASE}/mcli_${stamp}.0.0_linux_amd64.tar.gz`), MC_BINARY_URL);
  assert.ok(!/quay[.]io|github[.]com[/]minio[/]/.test(`${MC_IMAGE} ${MINIO_IMAGE} ${MC_BINARY_URL}`));
});

// Barrido de regresión del 2026-12-11: con 5 intentos (unos 20 s) Keycloak en frío en un sandbox de la nube no llegaba y los
// agentes subían los reintentos a mano. Se EJECUTA el validate-infra.sh emitido con un runtime falso que no contesta las
// 8 primeras veces (más que el máximo de antes): con el default tiene que acabar en OK.
test('validate-infra.sh espera a un servicio que tarda más que los 5 intentos de antes', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { tmpDir } = await import('./helpers/tmp.js');
  const dir = tmpDir('keel-validate-infra-');
  const script = byPath(infraFiles(modelFor('postgresql'), PROBE))['infra/validate-infra.sh'];
  fs.writeFileSync(path.join(dir, 'validate-infra.sh'), script);
  const fake = '#!/usr/bin/env bash\nn=$(cat "$FAKE_DIR/count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_DIR/count"\n[ "$n" -gt 8 ]\n';
  fs.writeFileSync(path.join(dir, 'fake-runtime'), fake, { mode: 0o755 });
  const posix = dir.replaceAll('\\', '/');
  const run = (env) => spawnSync('bash', ['validate-infra.sh'], { cwd: dir, encoding: 'utf8', env: { ...process.env, CONTAINER_RUNTIME: `${posix}/fake-runtime`, FAKE_DIR: posix, KEEL_CHECK_DELAY: '0', ...env } });
  const waited = run({});
  assert.equal(waited.status, 0, waited.stdout + waited.stderr);
  assert.match(waited.stdout, /Infraestructura OK/);
  fs.rmSync(path.join(dir, 'count'));
  const short = run({ KEEL_CHECK_RETRIES: '5' });
  assert.equal(short.status, 1, 'con los 5 intentos de antes caía');
});
