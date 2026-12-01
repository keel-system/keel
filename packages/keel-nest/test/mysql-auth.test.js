// La autenticación con MySQL 8 sin TLS: caching_sha2_password necesita la clave pública del servidor, y mysql2 dejó de
// pedírsela por defecto en 3.25.0 (2026-11-29). Con el rango ^3.24.5 del proyecto, todo servicio keel-nest con MySQL dejó
// de conectar al MySQL de infra/ («Server requested authentication using caching_sha2_password…»), y db-check y
// telemetry-check se caían antes de su primera sonda. Las opciones del DataSource se la piden, como el driver de keel-go.
// Lo mide en vivo `npm run db-check --workspace packages/keel-nest -- --database=mysql`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { planFixture } from './helpers/emitted.js';

const OPTIONS = 'src/infrastructure/persistence/data-source-options.ts';
const optionsOf = (database) => planFixture('product-catalog', { stack: { database } }).files.find((file) => file.path === OPTIONS).content;

test('con MySQL, el DataSource pide la clave pública del servidor (mysql2 >= 3.25 ya no lo hace solo)', () => {
  assert.match(optionsOf('mysql'), /extra: \{[^}]*allowPublicKeyRetrieval: true/);
});

test('con PostgreSQL no hay nada que pedir', () => {
  assert.doesNotMatch(optionsOf('postgresql'), /allowPublicKeyRetrieval/);
});
