// G46 (inc. 7a del plan de robustez, room-bookings 0.1.0, 2026-12-06): el plazo de 2.26 sobre una HIJA del agregado.
// keel-dotnet lo aceptaba con un handler que inyectaba un puerto de la hija que no existe y un TODO en el despacho, y un
// Save de la raíz que no armaba nada. Sujetos: `inbox-child-deadline` y su gemelo documental
// (keel-core/test/helpers/child-deadline-designs.js), que recorren cs-syntax y cs-check; el motor los ejecuta con
// `db-check --only=inbox-child-deadline` y `doc-check --only=inbox-child-deadline-mongo` (DLC-1 a DLC-3,
// `--sabotage=dl-child-no-arm|dl-child-finder`).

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
    return found.content;
  };
}

for (const name of ['inbox-child-deadline', 'inbox-child-deadline-mongo']) {
  const branch = name.endsWith('-mongo') ? 'document' : 'relational';

  test(`${name}: el Save de la raíz arma el plazo de la hija que entra en el estado`, () => {
    const adapter = generate(name)('/Repositories/InboxRepository.cs');
    assert.match(adapter, /Dictionary<Guid, CodeStatus> previousCodes = \[\];/);
    assert.match(adapter, /previousCodes = previousRoot\.Codes\.ToDictionary\(child => child\.Id, child => child\.Status\);/);
    assert.match(adapter, /foreach \(var child in saved\.Codes\)/);
    assert.match(adapter, /await timers\.Arm\(TimerKinds\.VerificationCodePending, child\.Id, child\.IssuedAt \+ deadlines\.VerificationCodePending, cancellationToken\);/);
  });

  test(`${name}: el handler carga la raíz por el id de la hija y despacha con los dos ids`, () => {
    const file = generate(name);
    const handler = file('/VerificationCodePendingDeadline.cs');
    assert.match(handler, /IInboxRepository repository/);
    assert.match(handler, /await repository\.FindByVerificationCodeId\(timer\.EntityId, cancellationToken\)/);
    assert.match(handler, /new ExpireCodeCommand \{ InboxId = container\.Id, VerificationCodeId = timer\.EntityId \}/);
    assert.doesNotMatch(handler, /TODO|NotImplementedException|IVerificationCodeRepository/);
    assert.match(file('/IInboxRepository.cs'), /Task<Inbox\?> FindByVerificationCodeId\(Guid verificationCodeId, CancellationToken cancellationToken = default\);/);
  });

  test(`${name}: la operación by recibe el puerto de la raíz`, () => {
    assert.match(generate(name)('/ExpireCodeCommandHandler.cs'), /ExpireCodeCommandHandler\(IInboxRepository inboxRepository\)/);
  });

  test(`${name}: los sabotajes de db-check y doc-check se aplican a lo emitido`, () => {
    const adapter = generate(name)('/Repositories/InboxRepository.cs');
    for (const id of ['dl-child-no-arm', 'dl-child-finder']) {
      const [, find] = TIMER_SABOTAGES[id][branch];
      assert.ok(new RegExp(find.source).test(adapter), `${id}: el sabotaje ya no se aplica al adaptador ${branch}`);
    }
  });
}

test('la consulta de la raíz por la hija: el grafo con un Any en relacional, la ruta del subdocumento en documental', () => {
  assert.match(
    generate('inbox-child-deadline')('/Repositories/InboxRepository.cs'),
    /Graph\(\)\.AsNoTracking\(\)\.SingleOrDefaultAsync\(r => r\.Codes\.Any\(c => c\.Id == verificationCodeId\), cancellationToken\)/
  );
  assert.match(generate('inbox-child-deadline-mongo')('/Repositories/InboxRepository.cs'), /Find\(new BsonDocument\("codes\._id", /);
});

test('la frontera: un by cuyo mensaje no son los dos ids no se genera', () => {
  const { manifest, layers } = designOf('inbox-child-deadline');
  assert.deepEqual(checkSupportedFeatures(manifest, layers).errors.filter((error) => error.includes('lifecycle.deadlines')), []);
  layers['use-cases'].operations.expireCode.input.fields = { verificationCodeId: { type: 'uuid', required: true } };
  const [error] = checkSupportedFeatures(manifest, layers).errors.filter((candidate) => candidate.includes('lifecycle.deadlines'));
  assert.match(error, /exactamente inboxId y verificationCodeId, los dos uuid/);
});
