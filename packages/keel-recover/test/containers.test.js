import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRuntime } from '../src/lib/containers.js';

const only = (...running) => (rt) => running.includes(rt);

test('sin CONTAINER_RUNTIME, el primero en marcha: podman antes que docker', () => {
  assert.equal(resolveRuntime({ env: {}, works: only('podman', 'docker') }), 'podman');
  assert.equal(resolveRuntime({ env: {}, works: only('docker') }), 'docker');
  assert.equal(resolveRuntime({ env: {}, works: only() }), null);
});

test('CONTAINER_RUNTIME fuerza el runtime aunque el otro se probaría primero', () => {
  assert.equal(resolveRuntime({ env: { CONTAINER_RUNTIME: 'docker' }, works: only('podman', 'docker') }), 'docker');
});

test('CONTAINER_RUNTIME forzado y parado no cae en el otro: null', () => {
  assert.equal(resolveRuntime({ env: { CONTAINER_RUNTIME: 'docker' }, works: only('podman') }), null);
});

test('CONTAINER_RUNTIME vacío es como no ponerlo', () => {
  assert.equal(resolveRuntime({ env: { CONTAINER_RUNTIME: '  ' }, works: only('podman') }), 'podman');
});
