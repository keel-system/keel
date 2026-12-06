// G46 (inc. 7a del plan de robustez, room-bookings 0.1.0, 2026-12-06): el plazo de 2.26 sobre una HIJA del agregado.
// keel-nest lo aceptaba y emitía un handler que inyectaba un puerto de la hija que no existe y un save de la raíz que no
// armaba nada. Sujetos: `inbox-child-deadline` y su gemelo documental (keel-core/test/helpers/child-deadline-designs.js),
// que recorren ts-syntax y ts-check; el motor los ejecuta con `db-check --subject=inbox-child-deadline` y
// `doc-check --subject=inbox-child-deadline-mongo` (DLC-1 a DLC-3, `--sabotage=dl-child-no-arm|dl-child-finder`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { CHILD_DEADLINE_DESIGNS } from '../../keel-core/test/helpers/child-deadline-designs.js';
import { planService } from '../src/scaffold/index.js';
import { checkSupportedFeatures } from '../src/lib/supported-features.js';
import { CHILD_TIMER_SABOTAGES } from '../scripts/lib/timer-probes.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

function designOf(name) {
  const subject = CHILD_DEADLINE_DESIGNS.find((candidate) => candidate.name === name);
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, subject.from));
  subject.mutate(layers);
  return { manifest, layers };
}

function generate(name) {
  const { manifest, layers } = designOf(name);
  const database = name.endsWith('-mongo') ? 'mongodb' : 'postgresql';
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database }, acceptUnready: true });
  return (suffix) => {
    const found = files.find((candidate) => candidate.path.endsWith(suffix));
    assert.ok(found, `no se emitió ${suffix}`);
    return found.content;
  };
}

for (const name of ['inbox-child-deadline', 'inbox-child-deadline-mongo']) {
  const branch = name.endsWith('-mongo') ? 'document' : 'relational';

  test(`${name}: el save de la raíz arma el plazo de la hija que entra en el estado`, () => {
    const adapter = generate(name)('/inbox-repository-impl.ts');
    assert.match(adapter, /const previousCodes = new Map\(\(previousInbox\?\.codes \?\? \[\]\)\.map\(\(child\) => \[child\.id, child\.status\] as const\)\);/);
    assert.match(adapter, /for \(const child of entity\.codes\) \{\n\s+if \(child\.status === CodeStatus\.PENDING && previousCodes\.get\(child\.id\) !== CodeStatus\.PENDING\) \{/);
    assert.match(adapter, /await this\.timers\.arm\(TimerKinds\.VERIFICATION_CODE_PENDING, child\.id,/);
  });

  test(`${name}: el handler carga la raíz por el id de la hija y despacha con los dos ids`, () => {
    const file = generate(name);
    const handler = file('/verification-code-pending-deadline.ts');
    assert.match(handler, /await this\.inboxRepository\.findByVerificationCodeId\(timer\.entityId\)/);
    assert.match(handler, /new ExpireCodeCommand\(\{ inboxId: container\.id, verificationCodeId: timer\.entityId \}\)/);
    assert.doesNotMatch(handler, /TODO|VerificationCodeRepository/);
    assert.match(file('/domain/repository/inbox-repository.ts'), /abstract findByVerificationCodeId\(verificationCodeId: string\): Promise<Inbox \| null>;/);
  });

  test(`${name}: la operación by recibe el puerto de la raíz`, () => {
    assert.match(generate(name)('/expire-code-command-handler.ts'), /private readonly inboxRepository: InboxRepository/);
  });

  test(`${name}: los sabotajes de db-check y doc-check se aplican a lo emitido`, () => {
    const adapter = generate(name)('/inbox-repository-impl.ts');
    for (const [id, spec] of Object.entries(CHILD_TIMER_SABOTAGES)) {
      const [, find] = spec[branch];
      assert.ok(new RegExp(find.source).test(adapter), `${id}: el sabotaje ya no se aplica al adaptador ${branch}`);
    }
  });
}

test('la consulta de la raíz por la hija: por su tabla en relacional, por la ruta del subdocumento en documental', () => {
  assert.match(
    generate('inbox-child-deadline')('/inbox-repository-impl.ts'),
    /findOne\(VerificationCodeOrm, \{ where: \{ id: verificationCodeId \}, select: \{ id: true, inboxOwnerId: true \} \}\);\n\s+return child\?\.inboxOwnerId == null \? null : this\.findById\(child\.inboxOwnerId\);/
  );
  assert.match(generate('inbox-child-deadline-mongo')('/inbox-repository-impl.ts'), /findOne\(\{ 'codes\._id': toUuid\(verificationCodeId\) \}/);
});

test('la frontera: un by cuyo mensaje no son los dos ids no se genera', () => {
  const { manifest, layers } = designOf('inbox-child-deadline');
  assert.deepEqual(checkSupportedFeatures(manifest, layers).errors.filter((error) => error.includes('lifecycle.deadlines')), []);
  layers['use-cases'].operations.expireCode.input.fields = { verificationCodeId: { type: 'uuid', required: true } };
  const [error] = checkSupportedFeatures(manifest, layers).errors.filter((candidate) => candidate.includes('lifecycle.deadlines'));
  assert.match(error, /exactamente inboxId y verificationCodeId, los dos uuid/);
});
