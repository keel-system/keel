// El finder de una clave natural ENUM importa su tipo en el puerto, en Spring Data y en el adaptador (G18, corrida
// notifications-spring del 2026-12-02: el proyecto recién generado no compilaba). Sujetos: ENUM_KEY_DESIGNS de keel-core.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadService } from '@keel-system/keel-core';
import { ENUM_KEY_DESIGNS } from '../../keel-core/test/helpers/enum-key-designs.js';
import { planService } from '../src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';

for (const [design, database] of [[ENUM_KEY_DESIGNS[0], 'postgresql'], [ENUM_KEY_DESIGNS[1], 'mongodb']]) {
  test(`${design.name}: quien cita el enum de la clave lo importa`, () => {
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, design.from));
    manifest.service.name = design.name;
    design.mutate(layers);
    const { files } = planService({ manifest, layers, workspace: FIXTURES_DIR, stack: { database } });
    const citing = files.filter((file) => /MailerSettings\w*Repository\w*\.java$/.test(file.path) && /findByKey\(MailerSettingsKey/.test(file.content));
    assert.equal(citing.length, 3, citing.map((file) => file.path).join(', '));
    for (const file of citing) assert.match(file.content, /^import [\w.]+\.domain\.enums\.MailerSettingsKey;$/m, file.path);
  });
}
