// G136 (comparación de agentes, 2026-12-11): build emite el helper que vuelve a despachar ante el conflicto de versión, y la
// nota del mensaje lo nombra en vez de pedir el bucle. Aquí se EJECUTA el helper emitido contra los casos RD-* de keel-core
// (con sustitutos mínimos de sus dos imports, que arrastrarían TypeORM), y cada sabotaje cae en exactamente sus casos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { REDISPATCH_CASES, REDISPATCH_SABOTAGES } from '@keel-system/keel-core/gen/race-notes';
import { planFixture, transpileTree } from './helpers/emitted.js';
import { REDISPATCH_TS } from '../src/scaffold/messaging.js';
import { PERSISTENCE_ERRORS_TS } from '../src/scaffold/repositories.js';
import { DOMAIN_EXCEPTION_TS } from '../src/scaffold/exceptions.js';

const { files } = planFixture('stock-reservation', { stack: { broker: 'kafka' } });
const helper = files.find((file) => file.path === REDISPATCH_TS);

const SABOTAGES = {
  'rd-no-redispatch': ['attempt >= DISPATCH_ATTEMPTS', 'attempt >= 1'],
  'rd-any-error': ['!isVersionConflict(error) || ', '']
};

async function load(content) {
  const tree = transpileTree([
    { path: REDISPATCH_TS, content },
    { path: PERSISTENCE_ERRORS_TS, content: 'export class OptimisticLockConflict extends Error {}\nexport class WriteConflictExhausted extends Error {}\n' },
    { path: DOMAIN_EXCEPTION_TS, content: 'export class DomainException extends Error {\n  code: string;\n  constructor(message: string, options: { code: string }) {\n    super(message);\n    this.code = options.code;\n  }\n}\n' }
  ]);
  return { module: await tree.load(REDISPATCH_TS), errors: await tree.load(PERSISTENCE_ERRORS_TS) };
}

async function outcomes(content) {
  const loaded = await load(content);
  const results = [];
  for (const entry of REDISPATCH_CASES) {
    let calls = 0;
    const dispatch = async () => {
      const step = entry.script[calls++];
      if (step === 'conflict') throw new loaded.errors.OptimisticLockConflict('versión');
      if (step === 'other') throw Object.assign(new Error('otro'), { kind: 'other' });
      return 'applied';
    };
    let outcome;
    try {
      outcome = await loaded.module.redispatchOnConflict(dispatch);
    } catch (error) {
      outcome = error instanceof loaded.errors.OptimisticLockConflict ? 'conflict' : error.kind;
    }
    results.push({ id: entry.id, ok: calls === entry.calls && outcome === entry.outcome });
  }
  return { results, loaded };
}

test('G136: el helper emitido cumple los casos RD-* y reconoce el error de concurrencia del diseño', async () => {
  assert.ok(helper, 'stock-reservation con persistencia y suscripciones emite el helper');
  const { results, loaded } = await outcomes(helper.content);
  for (const { id, ok } of results) assert.ok(ok, id);
  assert.equal(loaded.module.isVersionConflict(new loaded.errors.WriteConflictExhausted('agotado')), true);
});

test('G136: cada sabotaje cae en exactamente sus casos', async () => {
  for (const sabotage of REDISPATCH_SABOTAGES) {
    const [from, to] = SABOTAGES[sabotage.id];
    assert.ok(helper.content.includes(from), `${sabotage.id} ya no se aplica`);
    const { results } = await outcomes(helper.content.replace(from, to));
    assert.deepEqual(results.filter((result) => !result.ok).map((result) => result.id), sabotage.falls, sabotage.id);
  }
});

test('G136: la nota del mensaje que compite nombra el helper y no pide el bucle', () => {
  const notes = files.filter((file) => file.path.includes('/messaging/') && file.path.endsWith('-message.ts')).map((file) => file.content).join('\n');
  assert.match(notes, /Vuelve a DESPACHAR en el acto con redispatchOnConflict\(\(\) => …\) de src\/infrastructure\/messaging\/redispatch-on-conflict\.ts/);
  assert.doesNotMatch(notes, /Vuelve a DESPACHAR en el acto, releyendo/);
});
