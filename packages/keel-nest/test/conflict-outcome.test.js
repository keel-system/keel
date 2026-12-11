// El conflicto de versión es un RECHAZO con su code, no un fallo (tanda 1 de la sonda version-contention, 2026-12-11):
// el mediator de keel-nest lo registraba como ERROR («falló con OptimisticLockConflict») y lo contaba como `error` en la
// métrica, así que una alerta sobre la tasa de error saltaba por conflictos que el redespacho absorbe. keel-dotnet y keel-go
// lo reciben ya traducido (`rechazado (CONCURRENT_MODIFICATION)`, INFO); ahora los cuatro dicen lo mismo. Aquí se EJECUTA el
// mediator emitido con un handler que lanza cada forma del conflicto, y se comprueba el nivel y el texto del log.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { concurrencyErrorCode } from '@keel-system/keel-core/gen/constraint-errors';
import { pathToFileURL } from 'node:url';
import { buildModel } from '../../keel-spring/src/lib/model.js';
import { planService } from '../src/scaffold/index.js';
import { transpileTree } from './helpers/emitted.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const NEST_STUB = `
export const Inject = () => () => {};
export const Injectable = () => () => {};
export const Catch = () => () => {};
export const LOGGED = [];
export class Logger {
  log(message) { LOGGED.push(['log', message]); }
  warn(message) { LOGGED.push(['warn', message]); }
  error(message) { LOGGED.push(['error', message]); }
  debug(message) { LOGGED.push(['debug', message]); }
}
export class HttpException extends Error { getStatus() { return 500; } getResponse() { return {}; } }
export class NotFoundException extends HttpException {}
`;
const TYPEORM_STUB = `
export class QueryFailedError extends Error {}
export class EntityNotFoundError extends Error {}
export class OptimisticLockVersionMismatchError extends Error {}
export class TypeORMError extends Error {}
`;

async function mediatorWith(failure) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'stock-reservation'));
  const stack = { database: 'postgresql', broker: 'rabbitmq' };
  const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack });
  const tree = transpileTree(files, { stubs: { '@nestjs/common': NEST_STUB, typeorm: TYPEORM_STUB } });
  const { UseCaseMediator } = await tree.load('src/infrastructure/usecase/use-case-mediator.ts');
  const errors = await tree.load('src/infrastructure/persistence/persistence-errors.ts');
  const { LOGGED } = await import(path.join(tree.root, 'node_modules', '@nestjs', 'common', 'index.js').replaceAll('\\', '/').replace(/^/, 'file:///'));
  LOGGED.length = 0;
  const handler = { handle: async () => { throw failure(errors); } };
  const mediator = new UseCaseMediator({ resolve: () => handler }, { active: false });
  return { mediator, LOGGED, code: concurrencyErrorCode(buildModel({ manifest, layers, stack })) };
}

class ApplyStockReservedCommand {}

for (const [name, failure] of [
  ['OptimisticLockConflict', (errors) => new errors.OptimisticLockConflict('Reservation', 'r1')],
  ['WriteConflictExhausted', (errors) => new errors.WriteConflictExhausted(3, new Error('write conflict'))]
]) {
  test(`${name} sale como «rechazado» con el code de concurrencia, a nivel log y no error`, async () => {
    const { mediator, LOGGED, code } = await mediatorWith(failure);
    await assert.rejects(mediator.dispatchWithoutTransaction(new ApplyStockReservedCommand()));
    const boundary = LOGGED.filter(([, message]) => message.startsWith('Caso de uso'));
    assert.equal(boundary.length, 1, JSON.stringify(LOGGED));
    assert.equal(boundary[0][0], 'log', `nivel ${boundary[0][0]}: ${boundary[0][1]}`);
    assert.match(boundary[0][1], new RegExp(`^Caso de uso ApplyStockReservedCommand: rechazado \\(${code}, \\d+ ms\\)$`));
  });
}

test('un fallo que no es un conflicto sigue siendo ERROR', async () => {
  const { mediator, LOGGED } = await mediatorWith(() => new TypeError('roto'));
  await assert.rejects(mediator.dispatchWithoutTransaction(new ApplyStockReservedCommand()));
  const boundary = LOGGED.filter(([, message]) => message.startsWith('Caso de uso'));
  assert.equal(boundary[0][0], 'error');
  assert.match(boundary[0][1], /falló con TypeError/);
});
