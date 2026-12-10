// La solución .NET del servicio: lo que fija la plataforma (SDK, framework, reglas de compilación y
// versiones de los paquetes) y un proyecto por capa de la arquitectura.
//
// La frontera hexagonal NO es una convención que alguien revisa: son las referencias entre proyectos.
// Domain no referencia nada; Application, solo a Domain; Infrastructure, a Application; Api, a
// Infrastructure. Un `using` de ASP.NET Core en Domain no compila, porque Domain no lo ve. Es mejor red
// que la regla de dependency-cruiser de keel-nest y que la revisión de paquetes de keel-spring.
//
// Lo que cada pieza hace, para quien no conoce .NET:
//   · global.json            fija el SDK (como el wrapper de Gradle) y el runner de pruebas;
//   · Directory.Build.props  las propiedades comunes a todos los proyectos (framework, nulabilidad,
//                            warnings como errores, lockfile de paquetes);
//   · Directory.Packages.props  la versión de cada paquete NuGet, una sola vez para toda la solución;
//   · <Servicio>.slnx        la solución: qué proyectos la forman;
//   · <Proyecto>.csproj      un proyecto: sus referencias y sus paquetes (sin versión: la pone el anterior).

import { DOTNET_SDK_BAND, TARGET_FRAMEWORK, TEST_RUNNER } from '../lib/assets.js';
import { PACKAGES, TOOLS } from '../lib/dotnet-stack.js';
import { solution } from './render.js';
import { usesRelational, usesDocument } from './persistence.js';
import { usesMail } from './mail.js';
import { usesCache } from './cache.js';
import { usesStorageAdapter } from './storage.js';
import { usesJwt } from './security.js';
import { usesKafka, usesRabbitMq, usesSnsSqs } from './messaging.js';
import { usesScheduling } from './scheduling.js';
import { usesTimer } from './timer.js';
import { usesTelemetry } from '@keel-system/keel-core/gen/telemetry-vocabulary';
import { DOCKERIGNORE } from './deploy.js';
import { PROVIDER_PACKAGES, relationalEngine } from './relational-engine.js';

/** Lo único que Application referencia además de Domain: las abstracciones del log (sin el framework de ASP.NET Core). */
export const APPLICATION_LOGGING = 'Microsoft.Extensions.Logging.Abstractions';

/** Los paquetes que usa ESTA solución: los del esqueleto y los de las capas que el diseño declara. */
export function packagesFor(model) {
  return ['YamlDotNet', 'xunit.v3', 'Microsoft.AspNetCore.Mvc.Testing', APPLICATION_LOGGING, ...infrastructurePackages(model).filter((id) => id !== 'YamlDotNet')];
}

/**
 * Los paquetes del proyecto Infrastructure: la configuración y, con persistencia relacional, EF Core, el proveedor del motor y el
 * paquete de diseño de EF (solo para `dotnet ef`: no viaja con el servicio); con seguridad por token, la validación del JWT.
 */
export function infrastructurePackages(model) {
  return [
    'YamlDotNet',
    ...(usesRelational(model) ? ['Microsoft.EntityFrameworkCore', 'Microsoft.EntityFrameworkCore.Relational', ...PROVIDER_PACKAGES[relationalEngine(model)], DESIGN_PACKAGE] : []),
    // La persistencia documental: el driver oficial de MongoDB, sin mapeo de clases (el adaptador escribe el documento).
    ...(usesDocument(model) ? ['MongoDB.Driver'] : []),
    // La seguridad con token: la validación del JWT (capa security).
    // (con la transitiva de IdentityModel fijada en su versión corregida: ver dotnet-stack.js)
    ...(usesJwt(model) ? ['Microsoft.IdentityModel.JsonWebTokens', 'Microsoft.Bcl.Cryptography'] : []),
    // La mensajería sobre RabbitMQ: el cliente oficial (sin MassTransit, que pasó a licencia comercial).
    ...(usesRabbitMq(model) ? ['RabbitMQ.Client'] : []),
    // La mensajería sobre Kafka: el cliente de Confluent (librdkafka). También lo usa el arnés, para esperar a los grupos.
    ...(usesKafka(model) ? ['Confluent.Kafka'] : []),
    // La mensajería sobre SNS/SQS: el SDK oficial de AWS (los dos clientes; AWSSDK.Core lo resuelve NuGet).
    ...(usesSnsSqs(model) ? ['AWSSDK.SimpleNotificationService', 'AWSSDK.SQS'] : []),
    // El reloj: el cron de seis campos de los barridos y de las purgas.
    // (y el del cronómetro de los plazos, DSL 2.26: la purga de keel_timer es un recurrente con cron en UTC)
    ...(usesScheduling(model) || usesTimer(model) ? ['Cronos'] : []),
    // El correo saliente: el SMTP y, con plantillas, su motor.
    // (con la transitiva de MimeKit fijada en su versión corregida: ver dotnet-stack.js)
    ...(usesMail(model) ? ['MailKit', 'System.Security.Cryptography.Pkcs', ...(model.mail.templating && model.mail.templating.syntax !== 'markers' ? ['Handlebars.Net'] : [])] : []),
    // La caché de lectura: el cliente de Redis (y de Valkey, el mismo protocolo).
    ...(usesCache(model) ? ['StackExchange.Redis'] : []),
    // El almacenamiento de binarios: el SDK oficial de AWS para S3 (también habla con MinIO). Lo usa el adaptador del agente.
    ...(usesStorageAdapter(model) ? ['AWSSDK.S3'] : []),
    // La telemetría: trazas y logs con OpenTelemetry (OTLP al colector) y las métricas por scrape con prometheus-net.
    ...(usesTelemetry(model) ? ['OpenTelemetry', 'OpenTelemetry.Exporter.OpenTelemetryProtocol', 'OpenTelemetry.Extensions.Propagators', 'prometheus-net'] : [])
  ];
}

const DESIGN_PACKAGE = 'Microsoft.EntityFrameworkCore.Design';

/** Las herramientas locales: `dotnet ef`, con persistencia relacional. */
export function toolsFor(model) {
  return usesRelational(model) ? ['dotnet-ef'] : [];
}

export function generate(model) {
  const sln = solution(model);
  return [
    { path: 'global.json', content: globalJson() },
    { path: 'Directory.Build.props', content: buildProps() },
    { path: 'Directory.Packages.props', content: packagesProps(packagesFor(model)) },
    { path: sln.file, content: slnx(sln) },
    { path: '.gitignore', content: gitignore() },
    // El contexto de build de la imagen de deploy/ es la raíz del proyecto (incremento 14d).
    { path: '.dockerignore', content: DOCKERIGNORE },
    // Los scripts y el Dockerfile se ejecutan en Linux: con CRLF, bash no los lee.
    { path: '.gitattributes', content: '*.sh            text eol=lf\nDockerfile*     text eol=lf\n' },
    ...(toolsFor(model).length > 0 ? [{ path: '.config/dotnet-tools.json', content: toolsJson(toolsFor(model)) }] : []),
    { path: sln.domain.csproj, content: csproj({}) },
    // Application ve a Domain y las abstracciones del log: un caso de uso puede pedir ILogger<T> (G30).
    { path: sln.application.csproj, content: csproj({ references: [sln.domain], from: sln.application, packages: [APPLICATION_LOGGING] }) },
    {
      path: sln.infrastructure.csproj,
      content: csproj({
        references: [sln.application],
        from: sln.infrastructure,
        // Los tipos de ASP.NET Core (endpoints, ciclo de vida del host) sin ser un proyecto web: el que
        // arranca el servidor es Api.
        frameworks: ['Microsoft.AspNetCore.App'],
        packages: infrastructurePackages(model)
      })
    },
    { path: sln.api.csproj, content: apiCsproj(sln) },
    { path: sln.unitTests.csproj, content: testsCsproj(sln) }
  ];
}

/** El manifiesto de herramientas locales: `dotnet tool restore` las instala en la versión fijada. */
function toolsJson(ids) {
  const tools = Object.fromEntries(ids.map((id) => [id, { version: TOOLS[id].version, commands: [TOOLS[id].command], rollForward: false }]));
  return `${JSON.stringify({ version: 1, isRoot: true, tools }, null, 2)}\n`;
}

function globalJson() {
  return `${JSON.stringify(
    {
      // rollForward latestFeature: cualquier SDK ${DOTNET_SDK_BAND.split('.').slice(0, 2).join('.')}.x igual o posterior, nunca otra versión mayor.
      sdk: { version: DOTNET_SDK_BAND, rollForward: 'latestFeature' },
      // Con el SDK 10, xUnit v3 corre sobre Microsoft.Testing.Platform y `dotnet test` tiene que saberlo.
      test: { runner: TEST_RUNNER }
    },
    null,
    2
  )}\n`;
}

function buildProps() {
  return `<Project>
  <!-- Común a todos los proyectos de la solución. -->
  <PropertyGroup>
    <TargetFramework>${TARGET_FRAMEWORK}</TargetFramework>
    <LangVersion>latest</LangVersion>
    <!-- Tipos de referencia no nulos por defecto: un null sin declarar es un error de compilación. -->
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <!-- Un warning es un error: lo que el compilador avisa no se acumula. -->
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
    <AnalysisLevel>latest</AnalysisLevel>
    <Deterministic>true</Deterministic>
    <!-- La primera restauración escribe packages.lock.json en cada proyecto: commitéalos, y a partir de
         ahí una restauración en modo bloqueado (la opción locked-mode de dotnet restore) falla si alguien
         cambia una versión sin querer. Un comentario XML no admite dos guiones seguidos: MSBuild
         descartaría este archivo entero, sin decir nada. -->
    <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>
    <!-- Avisa de paquetes con vulnerabilidades conocidas, transitivos incluidos. Se quedan en aviso: un
         CVE publicado mañana no debe impedir compilar hoy, pero tiene que verse. -->
    <NuGetAudit>true</NuGetAudit>
    <NuGetAuditMode>all</NuGetAuditMode>
    <WarningsNotAsErrors>$(WarningsNotAsErrors);NU1901;NU1902;NU1903;NU1904</WarningsNotAsErrors>
  </PropertyGroup>
</Project>
`;
}

function packagesProps(ids) {
  const lines = ids.map((id) => `    <PackageVersion Include="${id}" Version="${PACKAGES[id].version}" />`);
  return `<Project>
  <!-- La versión de cada paquete NuGet, una sola vez: los .csproj los nombran sin versión. Todos con
       licencia permisiva (keel-dotnet lo comprueba al generar). -->
  <PropertyGroup>
    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
  </PropertyGroup>
  <ItemGroup>
${lines.join('\n')}
  </ItemGroup>
</Project>
`;
}

function slnx(sln) {
  const project = (p) => `    <Project Path="${p.csproj}" />`;
  return `<Solution>
  <Folder Name="/src/">
${[sln.domain, sln.application, sln.infrastructure, sln.api].map(project).join('\n')}
  </Folder>
  <Folder Name="/tests/">
${project(sln.unitTests)}
${project(sln.integrationTests)}
  </Folder>
</Solution>
`;
}

/** La ruta de un .csproj vista desde la carpeta de otro proyecto (los dos cuelgan de la raíz). */
function relative(from, to) {
  const depth = from.dir.split('/').length;
  return `${'../'.repeat(depth)}${to.csproj}`.replaceAll('/', '\\');
}

function csproj({ sdk = 'Microsoft.NET.Sdk', from = null, references = [], frameworks = [], packages = [], properties = [], extra = [] }) {
  const groups = [];
  if (properties.length > 0) groups.push(`  <PropertyGroup>\n${properties.map((line) => `    ${line}`).join('\n')}\n  </PropertyGroup>`);
  if (references.length > 0) {
    groups.push(`  <ItemGroup>\n${references.map((ref) => `    <ProjectReference Include="${relative(from, ref)}" />`).join('\n')}\n  </ItemGroup>`);
  }
  if (frameworks.length > 0) {
    groups.push(`  <ItemGroup>\n${frameworks.map((name) => `    <FrameworkReference Include="${name}" />`).join('\n')}\n  </ItemGroup>`);
  }
  if (packages.length > 0) {
    groups.push(`  <ItemGroup>\n${packages.map(packageReference).join('\n')}\n  </ItemGroup>`);
  }
  groups.push(...extra);
  return `<Project Sdk="${sdk}">\n${groups.length > 0 ? `\n${groups.join('\n\n')}\n\n` : ''}</Project>\n`;
}

/** Una referencia de paquete. El de diseño de EF no se publica ni se propaga: solo lo usa `dotnet ef`. */
function packageReference(id) {
  if (id === DESIGN_PACKAGE) {
    return `    <PackageReference Include="${id}">\n      <PrivateAssets>all</PrivateAssets>\n      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>\n    </PackageReference>`;
  }
  return `    <PackageReference Include="${id}" />`;
}

function apiCsproj(sln) {
  return csproj({
    sdk: 'Microsoft.NET.Sdk.Web',
    from: sln.api,
    references: [sln.infrastructure],
    extra: [
      `  <!-- La configuración por perfiles vive en config/ de la raíz del repo, el mismo formato que los otros
       generadores; viaja junto al ejecutable, y la leen también las pruebas, que referencian este proyecto. -->
  <ItemGroup>
    <None Include="..\\..\\config\\**\\*.yaml" LinkBase="config" CopyToOutputDirectory="PreserveNewest" CopyToPublishDirectory="PreserveNewest" />
  </ItemGroup>`
    ]
  });
}

function testsCsproj(sln) {
  return csproj({
    from: sln.unitTests,
    // xUnit v3: el proyecto de pruebas es un ejecutable.
    properties: ['<OutputType>Exe</OutputType>', '<IsPackable>false</IsPackable>'],
    references: [sln.api],
    packages: ['xunit.v3', 'Microsoft.AspNetCore.Mvc.Testing']
  });
}

function gitignore() {
  return `# Salidas de compilación y de pruebas
bin/
obj/
TestResults/
build/

# Editores
.vs/
.idea/
*.user
*.suo
`;
}
