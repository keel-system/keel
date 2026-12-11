// envelope-check: EJECUTA el lector de la envoltura Keel que emite build (EventEnvelope.parse, G132) con un JDK real y
// sin contenedores: genera notification-mailer (una suscripción con `envelope: keel`) y corre la prueba unitaria emitida
// EventEnvelopeParseTest con Gradle. Sin esta red el lector solo lo tokeniza java-syntax.
//
//   node packages/keel-spring/scripts/envelope-check.js [--sabotage=event-id-optional|not-retryable]
//
// event-id-optional: el lector deja de exigir metadata.eventId (el mensaje sin clave de idempotencia se aceptaría).
// not-retryable: la violación deja de ser IllegalArgumentException (el listener la reintentaría en vez de descartarla).
// Verde con sabotaje = la prueba emitida sale en rojo.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadService } from '@keel-system/keel-core';
import { tmpDir } from '../test/helpers/tmp.js';
import { scaffoldService } from '../src/scaffold/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.join(here, '..', '..', '..', 'fixtures', 'designs', 'notification-mailer');
const sabotage = process.argv.slice(2).find((arg) => arg.startsWith('--sabotage='))?.split('=')[1] ?? null;

const SABOTAGES = {
  'event-id-optional': ['EventEnvelope.java', 'text(metadata, "eventId", true)', 'text(metadata, "eventId", false)'],
  'not-retryable': ['MessageContractViolation.java', 'extends IllegalArgumentException', 'extends RuntimeException'],
  // G136: el helper que vuelve a despachar ante el conflicto de versión (ConflictRedispatchTest, casos RD-* de keel-core).
  'rd-no-redispatch': ['ConflictRedispatch.java', 'attempt >= ATTEMPTS', 'attempt >= 1'],
  'rd-any-error': ['ConflictRedispatch.java', '!isVersionConflict(error) || attempt >= ATTEMPTS', 'attempt >= ATTEMPTS']
};
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}

const { manifest, layers, errors } = loadService(fixtureDir);
if (errors.length > 0) {
  console.error(`notification-mailer no carga:\n  ${errors.join('\n  ')}`);
  process.exit(2);
}
const workspace = tmpDir('keel-envelope-check-');
const { outDir } = scaffoldService({ manifest, layers, workspace, force: true, stack: { broker: 'rabbitmq' } });
const projectDir = path.join(workspace, outDir);

if (sabotage) {
  const [suffix, from, to] = SABOTAGES[sabotage];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const target = walk(path.join(projectDir, 'src', 'main', 'java')).find((file) => file.endsWith(`${path.sep}${suffix}`));
  const text = target ? fs.readFileSync(target, 'utf8') : '';
  if (!text.includes(from)) {
    console.error(`El sabotaje ${sabotage} no se aplica: ¿cambió el texto emitido?`);
    process.exit(2);
  }
  fs.writeFileSync(target, text.replace(from, to));
}

process.stdout.write(`envelope-check${sabotage ? ` (sabotaje: ${sabotage})` : ''}: `);
const result = spawnSync('sh', ['gradlew', 'test', '--tests', '*EventEnvelopeParseTest', '--tests', '*ConflictRedispatchTest', '--console=plain', '--no-daemon'], { cwd: projectDir, encoding: 'utf8' });
const passed = result.status === 0;
if (sabotage) {
  console.log(passed ? 'VERDE — el sabotaje no cayó: la prueba no mide el lector' : 'rojo, como debe (falsado)');
  process.exit(passed ? 1 : 0);
}
console.log(passed ? 'EventEnvelopeParseTest y ConflictRedispatchTest en verde' : 'ROJO');
if (!passed) console.log(`${result.stdout}\n${result.stderr}`.split('\n').filter((line) => /FAILED|Exception|error:|expected/.test(line)).slice(0, 30).join('\n'));
process.exit(passed ? 0 : 1);
