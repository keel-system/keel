// G46 (inc. 7a del plan de robustez, room-bookings 0.1.0, 2026-12-06): el plazo de 2.26 sobre una HIJA del agregado.
// keel-go lo rechazaba («sin red que lo mida»). Ahora lo genera como los otros tres: el Save de la raíz arma la hija que
// ENTRA en el estado, el handler carga la raíz con FindBy<Hija>ID y despacha `by` con los dos ids. Sujetos:
// `inbox-child-deadline` y su gemelo documental (keel-core/test/helpers/child-deadline-designs.js), que recorren go-syntax
// y go-check; el motor los ejecuta con `db-check --only=inbox-child-deadline` y `doc-check --only=inbox-child-deadline-mongo`
// (DLC-1 a DLC-3, `--sabotage=dl-child-no-arm|dl-child-finder`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { CHILD_DEADLINE_DESIGNS } from '../../keel-core/test/helpers/child-deadline-designs.js';
import { planService } from '../src/scaffold/index.js';
import { checkSupportedFeatures } from '../src/lib/supported-features.js';
import { TIMER_SABOTAGES } from '../scripts/lib/timer-probes.js';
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
    return found;
  };
}

for (const name of ['inbox-child-deadline', 'inbox-child-deadline-mongo']) {
  const adapter = name.endsWith('-mongo') ? '/mongo/inbox_repository.go' : '/postgres/inbox_repository.go';
  test(`${name}: la frontera lo admite`, () => {
    const { manifest, layers } = designOf(name);
    assert.deepEqual(checkSupportedFeatures(manifest, layers).errors.filter((error) => error.includes('lifecycle.deadlines')), []);
  });

  test(`${name}: el Save de la raíz arma el plazo de la hija que entra en el estado`, () => {
    const { content } = generate(name)(adapter);
    assert.match(content, /priorCodes := map\[uuid\.UUID\]\*domain\.VerificationCode\{\}/);
    assert.match(content, /for _, child := range saved\.Codes\(\) \{\n\t\t\tpriorChild, seen := priorCodes\[child\.ID\(\)\]/);
    assert.match(content, /r\.tx\.armTimer\(ctx, (q, )?timer\.KindVerificationCodePending, child\.ID\(\), child\.IssuedAt\(\)\.Add\(r\.deadlines\.VerificationCodePending\(\)\)\)/);
  });

  test(`${name}: el handler carga la raíz por el id de la hija y despacha con los dos ids`, () => {
    const file = generate(name);
    const handler = file('/verification_code_pending_deadline.go').content;
    assert.match(handler, /d\.repository\.FindByVerificationCodeID\(ctx, claimed\.EntityID\)/);
    assert.match(handler, /application\.ExpireCodeCommand\{InboxID: container\.ID\(\), VerificationCodeID: claimed\.EntityID\}/);
    assert.match(handler, /repository +domain\.InboxRepository/);
    assert.match(file('/domain/inbox_repository.go').content, /FindByVerificationCodeID\(ctx context\.Context, verificationCodeID uuid\.UUID\) \(\*Inbox, bool, error\)/);
  });

  test(`${name}: los sabotajes de db-check y doc-check se aplican a lo emitido`, () => {
    const { path: file, content } = generate(name)(adapter);
    for (const id of ['dl-child-no-arm', 'dl-child-finder']) {
      const spec = TIMER_SABOTAGES[id];
      assert.ok(spec.files.test(file), `${id}: el sabotaje no mira ${file}`);
      assert.ok(spec.from.test(content), `${id}: el sabotaje ya no se aplica al adaptador de ${name}`);
    }
  });
}

test('la consulta de la raíz por la hija: por la FK de su tabla en relacional, por la ruta del subdocumento en documental', () => {
  assert.match(generate('inbox-child-deadline')('/postgres/inbox_repository.go').content, /"WHERE id IN \(SELECT inbox_id FROM verification_codes WHERE id = \$1\)"/);
  assert.match(generate('inbox-child-deadline-mongo')('/mongo/inbox_repository.go').content, /\{Key: "codes\._id", Value: /);
});

test('la frontera: un by cuyo mensaje no son los dos ids no se genera', () => {
  const { manifest, layers } = designOf('inbox-child-deadline');
  layers['use-cases'].operations.expireCode.input.fields = { verificationCodeId: { type: 'uuid', required: true } };
  const errors = checkSupportedFeatures(manifest, layers).errors.filter((candidate) => candidate.includes('lifecycle.deadlines'));
  assert.ok(errors.some((error) => /exactamente inboxId y verificationCodeId, los dos uuid/.test(error)), errors.join('\n'));
});
