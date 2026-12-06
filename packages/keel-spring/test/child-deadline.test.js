// G46 (inc. 7a del plan de robustez, room-bookings 0.1.0, 2026-12-06): el plazo de 2.26 sobre una HIJA del agregado.
// keel-spring lo aceptaba y emitía un handler que inyectaba un repositorio de la hija que no existe, con un `throw`
// seguido de `return` que no compila, y un save de la raíz que no armaba nada. Sujetos: `inbox-child-deadline` y su
// gemelo documental (keel-core/test/helpers/child-deadline-designs.js); javac los compila con `compile-check` y el
// motor los ejecuta con `timer-check inbox-child-deadline[-mongo]` (DLC-1 a DLC-3, `--sabotage=dl-child-*`).

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { CHILD_DEADLINE_DESIGNS } from '../../keel-core/test/helpers/child-deadline-designs.js';
import { planService } from '../src/scaffold/index.js';
import { buildModel } from '../src/lib/model.js';
import { checkSupportedFeatures } from '../src/lib/supported-features.js';
import { childSabotages } from '../src/lib/child-timer-probes.js';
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
  const file = (basename) => {
    const found = files.find((candidate) => candidate.path.endsWith(`/${basename}`));
    assert.ok(found, `no se emitió ${basename}`);
    return found.content;
  };
  return { file, model: buildModel({ manifest, layers, stack: { database } }) };
}

for (const name of ['inbox-child-deadline', 'inbox-child-deadline-mongo']) {
  test(`${name}: el save de la raíz arma el plazo de la hija que entra en el estado`, () => {
    const { file } = generate(name);
    const adapter = file('InboxRepositoryImpl.java');
    assert.match(adapter, /Map<UUID, CodeStatus> previousCodes = new HashMap<>\(\);/);
    assert.match(adapter, /for \(VerificationCode child : saved\.getCodes\(\)\) \{/);
    assert.match(adapter, /child\.getStatus\(\) == CodeStatus\.PENDING && previousCodes\.get\(child\.getId\(\)\) != CodeStatus\.PENDING/);
    assert.match(adapter, /timers\.arm\(TimerKinds\.VERIFICATION_CODE_PENDING, child\.getId\(\),/);
  });

  test(`${name}: el handler carga la raíz por el id de la hija y despacha con los dos ids`, () => {
    const { file } = generate(name);
    const handler = file('VerificationCodePendingDeadline.java');
    assert.match(handler, /private final InboxRepository inboxRepository;/);
    assert.match(handler, /inboxRepository\.findByVerificationCodeId\(timer\.entityId\(\)\)/);
    assert.match(handler, /new ExpireCodeCommand\(container\.get\(\)\.getId\(\), timer\.entityId\(\)\)/);
    assert.doesNotMatch(handler, /UnsupportedOperationException|VerificationCodeRepository/);
    assert.match(file('InboxRepository.java'), /Optional<Inbox> findByVerificationCodeId\(UUID verificationCodeId\);/);
  });

  test(`${name}: la operación by inyecta el puerto de la raíz`, () => {
    assert.match(generate(name).file('ExpireCodeCommandHandler.java'), /private final InboxRepository inboxRepository;/);
  });

  test(`${name}: los sabotajes de timer-check se aplican a lo emitido`, () => {
    const { file, model } = generate(name);
    const branch = name.endsWith('-mongo') ? 'document' : 'relational';
    for (const [id, spec] of Object.entries(childSabotages(model))) {
      const { file: basename, find } = spec[branch] ?? spec;
      const source = file(basename);
      assert.ok(typeof find === 'string' ? source.includes(find) : find.test(source), `${id}: el sabotaje ya no se aplica a ${basename}`);
    }
  });
}

test('la consulta de la raíz por la hija: join en JPA y la ruta del subdocumento en Mongo', () => {
  assert.match(
    generate('inbox-child-deadline').file('InboxJpaRepository.java'),
    /@Query\("select r from InboxJpa r join r\.codes c where c\.id = :verificationCodeId"\)\n    Optional<InboxJpa> findByVerificationCodeId/
  );
  assert.match(generate('inbox-child-deadline-mongo').file('InboxMongoRepository.java'), /@Query\("\{ 'codes\._id': \?0 \}"\)/);
});

test('la frontera: un by cuyo mensaje no son los dos ids no se genera', () => {
  const { manifest, layers } = designOf('inbox-child-deadline');
  assert.deepEqual(checkSupportedFeatures(manifest, layers).errors.filter((error) => error.includes('lifecycle.deadlines')), []);
  layers['use-cases'].operations.expireCode.input.fields = { verificationCodeId: { type: 'uuid', required: true } };
  const [error] = checkSupportedFeatures(manifest, layers).errors.filter((candidate) => candidate.includes('lifecycle.deadlines'));
  assert.match(error, /exactamente inboxId y verificationCodeId, los dos uuid/);
});
