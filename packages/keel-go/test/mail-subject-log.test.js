// G40 (corrida de control notifications-spring, 2026-12-05, PLAN-ROBUSTEZ-GENERADORES.md inc. 6b): el adaptador SMTP de
// los cuatro generadores registraba el ASUNTO al entregar, y el asunto es texto renderizado con las variables de la
// plantilla: lleva el dato personal sin pasar por el accesor del campo, así que la regla `personal` de check-logging.sh
// no lo veía. Ahora el adaptador registra el id del mensaje, y con correo y algún dato personal la regla veta también
// `subject` (`personalLogNames` de keel-core).
//
// Se EJECUTA el check-logging.sh emitido de los cuatro (bash): verde recién generado, rojo con un log del asunto.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { personalLogNames } from '@keel-system/keel-core/gen/personal-data';
import { planService as planGo } from '../src/scaffold/index.js';
import { planService as planDotnet } from '../../keel-dotnet/src/scaffold/index.js';
import { planService as planNest } from '../../keel-nest/src/scaffold/index.js';
import { planService as planSpring } from '../../keel-spring/src/scaffold/index.js';
import { FIXTURES_DIR } from './helpers/workspace.js';
import { tmpDir } from './helpers/tmp.js';

// notification-mailer con el destinatario marcado personal: la única fixture con correo no tiene datos personales.
function subject({ personal = true } = {}) {
  const service = loadService(path.join(FIXTURES_DIR, 'notification-mailer'));
  const layers = structuredClone(service.layers);
  if (personal) layers.domain.entities.Notification.fields.recipient.personal = true;
  return { ...service, layers };
}

const dirOf = (files, pattern) => path.posix.dirname(files.find((file) => pattern.test(file.path)).path);

// Por generador: dónde escribe el agente y cómo se registra el asunto de un MailMessage en su lenguaje.
const GENERATORS = {
  'keel-spring': {
    plan: planSpring,
    adapter: /SmtpMailSender\.java$/,
    probe: (files) => [
      `${dirOf(files, /\/application\/usecases\/[^/]+\.java$/)}/ProbeLogging.java`,
      'class ProbeLogging {\n    void probe(org.slf4j.Logger log, Object message) {\n        log.info("correo entregado: {}", message.subject());\n    }\n}\n'
    ]
  },
  'keel-nest': {
    plan: planNest,
    adapter: /smtp-mail-sender\.ts$/,
    probe: () => ['src/application/probe-logging.ts', 'export function probe(logger: { log(text: string): void }, message: { subject: string }): void {\n  logger.log(`correo entregado: ${message.subject}`);\n}\n']
  },
  'keel-dotnet': {
    plan: planDotnet,
    adapter: /SmtpMailSender\.cs$/,
    probe: (files) => [
      `${dirOf(files, /\.Application\/.+Handler\.cs$/)}/ProbeLogging.cs`,
      'internal static class ProbeLogging\n{\n    internal static void Probe(Microsoft.Extensions.Logging.ILogger logger, dynamic message) =>\n        logger.LogInformation("correo entregado: {Subject}", message.Subject);\n}\n'
    ]
  },
  'keel-go': {
    plan: planGo,
    adapter: /internal\/infrastructure\/smtp\/sender\.go$/,
    probe: () => [
      'internal/application/probe_logging.go',
      'package application\n\nimport (\n\t"context"\n\t"log/slog"\n)\n\nfunc probeLogging(ctx context.Context, logger *slog.Logger, message interface{ Subject() string }) {\n\tlogger.InfoContext(ctx, "correo entregado", "subject", message.Subject())\n}\n'
    ]
  }
};

test('keel-core: con correo y datos personales, la regla personal veta también el asunto; sin datos personales, nada', () => {
  const plan = (service) => planGo({ ...service, workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true }).model;
  assert.ok(personalLogNames(plan(subject())).includes('subject'));
  assert.deepEqual(personalLogNames(plan(subject({ personal: false }))), []);
});

for (const [name, { plan, adapter, probe }] of Object.entries(GENERATORS)) {
  test(`${name}: el adaptador SMTP no registra el asunto, y check-logging.sh sale rojo si alguien lo registra (G40)`, () => {
    const { files } = plan({ ...subject(), workspace: FIXTURES_DIR, stack: { database: 'postgresql', broker: 'rabbitmq' }, acceptUnready: true });
    const smtp = files.find((file) => adapter.test(file.path));
    assert.ok(smtp, `${name} no emite el adaptador SMTP`);
    // La llamada de log entera, que en keel-spring parte los argumentos en una segunda línea.
    const logCall = /(?:\blog\.(?:info|debug|warn|error)|\blogger\.(?:log|warn|error)|\bLog[A-Z]\w*|InfoContext)\([^;\n]*(?:\n[^;\n]*)?[sS]ubject/;
    assert.doesNotMatch(smtp.content, logCall, `${name}: el adaptador registra el asunto`);

    const root = tmpDir(`${name}-mail-subject-`);
    for (const file of files.filter((candidate) => typeof candidate.content === 'string')) {
      const target = path.join(root, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content);
    }
    const run = () => spawnSync('bash', ['infra/check-logging.sh'], { cwd: root, encoding: 'utf8' });
    const fresh = run();
    assert.equal(fresh.status, 0, `${name}: recién generado tiene que salir verde:\n${fresh.stdout}${fresh.stderr}`);
    const [probePath, content] = probe(files);
    fs.mkdirSync(path.join(root, path.dirname(probePath)), { recursive: true });
    fs.writeFileSync(path.join(root, probePath), content);
    const result = run();
    assert.equal(result.status, 1, `${name}: un log del asunto tenía que salir rojo\n${result.stdout}${result.stderr}`);
    assert.ok(result.stdout.includes('[personal]'), `${name}: el hallazgo no nombra la regla personal\n${result.stdout}`);
  });
}
