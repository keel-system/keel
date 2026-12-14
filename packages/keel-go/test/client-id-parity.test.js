// G168 (template-markers y mailer-guard-mongo con Cognito, 2026-12-14): con un proveedor que genera el id de cada cliente
// máquina, un Given que siembra un dato casado con la credencial (los credentialKeys de un alta) necesita ese id, no el nombre
// declarado. El arnés de keel-spring lo tenía privado (dos agentes lo hicieron protected) y el de keel-dotnet no lo tenía
// (el agente lo añadió); nest y go lo rodearon y lo dieron como design-gap. Los cuatro lo exponen ahora con Cognito, y
// serviceCredential usa el mismo id. Con Keycloak el client_id es el nombre y no hace falta.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

const GENERATORS = {
  'keel-spring': { plan: planSpring, file: /AbstractFlowIT\.java$/, helper: 'protected static String clientId(String client)' },
  'keel-nest': { plan: planNest, file: /test\/integration\/support\/flow\.ts$/, helper: 'export function clientId(client: string): string' },
  'keel-dotnet': { plan: planDotnet, file: /Support\/FlowTest\.cs$/, helper: 'protected static string ClientId(string client)' },
  'keel-go': { plan: planGo, file: /tests\/integration\/credentials_test\.go$|tests\/integration\/flow_test\.go$/, helper: 'func (s *Scenario) ClientID(client string) string' }
};

function emitted(name, auth) {
  const { manifest, layers } = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));
  const { files } = GENERATORS[name].plan({ manifest, layers, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq', auth } });
  return files.filter((file) => GENERATORS[name].file.test(file.path)).map((file) => file.content).join('\n');
}

for (const name of Object.keys(GENERATORS)) {
  test(`${name}: con Cognito el arnés expone el id que el proveedor generó para un cliente máquina (G168)`, () => {
    assert.ok(emitted(name, 'cognito').includes(GENERATORS[name].helper), `${name}: falta ${GENERATORS[name].helper}`);
  });
  test(`${name}: con Keycloak no hace falta (el client_id es el nombre)`, () => {
    assert.ok(!emitted(name, 'keycloak').includes(GENERATORS[name].helper), name);
  });
}
