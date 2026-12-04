// Los cuatro defectos de keel-dotnet que destapó la corrida notifications-dotnet (specs/notifications v0.4.0, 2026-12-03):
// dos que no compilaban (G28, G29), el caso de uso que no podía loguear (G30) y las palancas del arnés que el agente
// escribía a mano (G31). La forma de lo emitido; que compile lo juzgan cs-syntax y cs-check sobre los sujetos de
// keel-core/test/helpers/enum-shadow-designs.js (UNCOVERED_BRANCHES), y las palancas, harness-check.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ENUM_SHADOW_DESIGNS } from '../../keel-core/test/helpers/enum-shadow-designs.js';
import { planFixture } from './helpers/workspace.js';
import { APPLICATION_LOGGING } from '../src/scaffold/project.js';
import { PACKAGES } from '../src/lib/dotnet-stack.js';

async function planShadow(name) {
  const design = ENUM_SHADOW_DESIGNS.find((entry) => entry.name === name);
  return planFixture(design.from, {
    mutate(manifest, layers) {
      manifest.service.name = name;
      design.mutate(layers);
    }
  });
}

const fileOf = (files, suffix) => {
  const found = files.find((file) => file.path.endsWith(suffix));
  assert.ok(found, `no se emitió ${suffix}`);
  return found.content;
};

test('G28: el enum de un check va cualificado cuando una propiedad de la entidad se llama como él', async () => {
  const { files } = await planShadow('mailer-shadowed-enum-check');
  const entity = fileOf(files, 'Domain/Aggregate/Notification.cs');
  assert.match(entity, /public FailureReason\? FailureReason \{ get; private set; \}/);
  assert.match(entity, /FailureReason == global::MailerShadowedEnumCheck\.Domain\.Enums\.FailureReason\.DeliveryRejected/);
  assert.doesNotMatch(entity, /== FailureReason\.Delivery/, 'sin cualificar, FailureReason se resuelve a la propiedad (Nullable) y no compila');
  // El enum que nadie tapa sigue escrito a secas: el lifecycle y los checks del estado.
  assert.match(entity, /NotificationStatus\.\w+/);
  assert.doesNotMatch(entity, /global::[\w.]+\.NotificationStatus/);
});

test('G29: el adaptador cuyo relevo compara con un enum lleva el using de Enums', async () => {
  const { files } = await planShadow('mailer-child-conditional-enum');
  const adapter = fileOf(files, 'Persistence/Repositories/ApplicationRepository.cs');
  assert.match(adapter, /leaving\.Role == ContactRole\.Primary/, 'el sujeto tiene que llevar el relevo sobre el enum');
  assert.match(adapter, /using MailerChildConditionalEnum\.Domain\.Enums;/);
});

test('G30: Application referencia las abstracciones del log y nada más del framework', async () => {
  const { files } = await planFixture('notification-mailer');
  const csproj = fileOf(files, '.Application.csproj');
  assert.match(csproj, new RegExp(`<PackageReference Include="${APPLICATION_LOGGING.replaceAll('.', '\\.')}" />`));
  assert.doesNotMatch(csproj, /FrameworkReference/, 'Microsoft.AspNetCore.App en Application rompería la frontera');
  assert.equal(PACKAGES[APPLICATION_LOGGING].license, 'MIT');
  assert.match(fileOf(files, 'Directory.Packages.props'), new RegExp(`<PackageVersion Include="${APPLICATION_LOGGING.replaceAll('.', '\\.')}" Version="${PACKAGES[APPLICATION_LOGGING].version}" />`));
});

test('G31: con base y correo, el arnés trae StopDatabase y StopMailRelay, y los restaura antes de arrancar el flujo', async () => {
  const { files } = await planFixture('notification-mailer');
  const flow = fileOf(files, '/Support/FlowTest.cs');
  for (const lever of ['StopDatabase', 'StartDatabase', 'StopMailRelay', 'StartMailRelay']) {
    assert.match(flow, new RegExp(`protected static (async )?Task ${lever}\\(\\)`), lever);
  }
  assert.match(flow, /DatabaseContainer = "notification-mailer-db"/);
  assert.match(flow, /MailRelayContainer = "notification-mailer-mailpit"/);
  assert.match(flow, /Harness\.Db\("SELECT 1"\)/, 'relacional: el sondeo es una sentencia por el camino del arnés');
  // La restauración va ANTES de arrancar el servidor y del reset: los dos necesitan la base arriba.
  const restore = flow.indexOf('await RestoreInfrastructure();');
  assert.ok(restore > 0 && restore < flow.indexOf('FlowServer.EnsureStartedAsync') && restore < flow.indexOf('Harness.ResetState();'));
  assert.match(fileOf(files, '/Support/Mail.cs'), /public static async Task<bool> AnswersAsync\(\)/);
});

test('G31: sobre documentos el sondeo espera al primario; sin correo no hay palanca del relay', async () => {
  const { files } = await planFixture('notification-mailer-mongo');
  const flow = fileOf(files, '/Support/FlowTest.cs');
  assert.match(flow, /Harness\.MongoEval\("db\.hello\(\)\.isWritablePrimary"\)/);
  const { files: withoutMail } = await planFixture('job-dispatch');
  const other = fileOf(withoutMail, '/Support/FlowTest.cs');
  assert.match(other, /Task StopDatabase\(\)/);
  assert.doesNotMatch(other, /StopMailRelay|MailHarness/);
});
