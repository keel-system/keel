// G135 (control de stock-reservation, 2026-12-11): infra/init-messaging.sh espera a que LocalStack responda antes de
// sembrar la topología. Justo después de 'compose up' moría con «Could not connect to the endpoint URL» y el agente perdía
// minutos. El script es NEUTRAL (keel-core/src/lib/gen/messaging-provisioning.js); aquí se EJECUTA el que emite keel-nest
// con un runtime de contenedores falso: un LocalStack que no contesta las primeras veces, y uno que no contesta nunca.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { planService } from '../src/scaffold/index.js';
import { tmpDir } from './helpers/tmp.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'designs');

const FAKE_RUNTIME = `#!/usr/bin/env bash
# exec [-i] <contenedor> sh -c "<orden>"
shift
if [ "$1" = "-i" ]; then shift; cat >/dev/null; fi
shift; shift; shift
cmd="$1"
case "$cmd" in
  *list-topics*|*list-queues*)
    n=$(cat "$FAKE_DIR/count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_DIR/count"
    if [ "$n" -gt "\${FAKE_FAIL:-0}" ]; then exit 0; fi
    echo "Could not connect to the endpoint URL" >&2; exit 255 ;;
  *subscribe*) echo "arn:aws:sns:us-east-1:000000000000:topic:sub-1" ;;
esac
exit 0
`;

function initMessagingScript() {
  const { manifest, layers } = loadService(path.join(FIXTURES, 'stock-reservation-events'));
  const { files } = planService({ manifest, layers, workspace: FIXTURES, acceptUnready: true, stack: { broker: 'snssqs', database: 'mysql' } });
  return files.find((file) => file.path === 'infra/init-messaging.sh').content;
}

function run(env) {
  const dir = tmpDir('keel-init-messaging-');
  fs.writeFileSync(path.join(dir, 'init-messaging.sh'), initMessagingScript());
  fs.writeFileSync(path.join(dir, 'fake-runtime'), FAKE_RUNTIME, { mode: 0o755 });
  const result = spawnSync('bash', ['init-messaging.sh'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CONTAINER_RUNTIME: `${dir.replaceAll('\\', '/')}/fake-runtime`, FAKE_DIR: dir.replaceAll('\\', '/'), ...env }
  });
  return { ...result, polls: Number(fs.readFileSync(path.join(dir, 'count'), 'utf8')) };
}

test('G135: con LocalStack todavía arrancando, init-messaging espera y siembra', () => {
  const result = run({ FAKE_FAIL: '2', INIT_MESSAGING_WAIT_SECONDS: '60' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Topologia lista/);
  assert.ok(result.polls >= 3, `sondeó ${result.polls} veces`);
});

test('G135: si LocalStack no contesta en el plazo, falla diciendo por qué y sin sembrar', () => {
  const result = run({ FAKE_FAIL: '1000', INIT_MESSAGING_WAIT_SECONDS: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LocalStack no respondio a SNS\/SQS en 1 s/);
  assert.doesNotMatch(result.stdout, /Sembrando/);
});
