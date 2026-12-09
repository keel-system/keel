// G87 (control de la sonda stock-reservation, 2026-12-09): la transición SIN la hora se negaba a salir de un estado con
// plazo hacia cualquier destino distinto del suyo, también hacia uno que el lifecycle no declara. Un StockReserved sobre
// una reserva aún en pending daba un error de programación (500, o reintentos hasta la DLQ) en vez de la transición
// inválida, que el listener trata como la carrera resuelta. Ahora la guarda solo mira las salidas DECLARADAS del estado
// con plazo (`clocked` de lateGuards, keel-core). Se EJECUTA la entidad emitida, sin base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planFixture, transpileTree } from './helpers/emitted.js';

test('desde un estado con plazo, un destino no declarado es la transición inválida, y uno declarado pide la hora', async () => {
  const { files, model } = planFixture('stock-reservation', { stack: { database: 'postgresql', broker: 'rabbitmq' } });
  const tree = transpileTree(files);
  const entityFile = files.find((file) => /src\/domain\/aggregate\/reservation\.ts$/.test(file.path)).path;
  const { Reservation } = await tree.load(entityFile);
  const enumFile = files.find((file) => /reservation-status\.ts$/.test(file.path)).path;
  const { ReservationStatus } = await tree.load(enumFile);
  const { InvalidStateTransitionException } = await tree.load('src/domain/errors/invalid-state-transition-exception.ts');

  const entity = model.entities.find((candidate) => candidate.name === 'Reservation');
  const state = { lockVersion: null };
  for (const field of entity.fields) state[field.name] = field.list ? [] : null;
  state.status = ReservationStatus.PENDING;
  state.createdAt = new Date();
  const fresh = () => new Reservation({ ...state });

  // pending → confirmed no está declarado: la transición inválida de siempre, no el error de programación.
  assert.throws(() => fresh().transitionTo(ReservationStatus.CONFIRMED), (error) => error instanceof InvalidStateTransitionException);
  assert.throws(() => fresh().transitionTo(ReservationStatus.RELEASED), (error) => error instanceof InvalidStateTransitionException);
  // pending → awaitingStock sí lo está, y sale de un estado con plazo: sin la hora se niega.
  assert.throws(() => fresh().transitionTo(ReservationStatus.AWAITING_STOCK), /usa transitionTo\(target, now, deadlines\)/);
  // pending → expired es la salida del propio plazo: no necesita la hora.
  assert.doesNotThrow(() => fresh().transitionTo(ReservationStatus.EXPIRED));
});
