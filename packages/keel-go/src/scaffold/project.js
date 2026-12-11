// El módulo Go del servicio: `go.mod`, `.gitignore` y el comentario de cada paquete (`doc.go`).
//
// `go.mod` declara lo que build sabe con certeza: la ruta del módulo, la versión mínima de Go y el toolchain
// con el que se mide, los módulos de ejecución que importa el código emitido y las herramientas (directiva
// `tool`), todo con la versión exacta de go-stack.js. Lo que no declara son los requisitos INDIRECTOS ni
// `go.sum`: los calcula `go mod tidy` desde los directos con MVS, que es determinista (las mismas versiones
// directas dan siempre el mismo grafo), igual que `npm install` escribe el lockfile en keel-nest. Por eso la
// puerta de go-check no es «tidy no cambia nada» sino «tidy no cambia ningún requisito DIRECTO ni ninguna
// herramienta»: si build declarase uno de más, de menos o en otra versión, tidy lo movería.

import { GO_MIN_VERSION, GO_TOOLCHAIN } from '../lib/assets.js';
import { usesDocument, usesJwt, usesRelational } from '@keel-system/keel-core/gen/features';
import { usesGoMail, usesTemplating } from './mail.js';
import { CACHE_REQUIRES, DOCUMENT_PINS, MAIL_REQUIRES, STORAGE_REQUIRES, TELEMETRY_PINS, TEMPLATING_PINS, TEMPLATING_REQUIRES } from '../lib/go-stack.js';
import { usesStorageAdapter } from './storage.js';
import { usesCache } from './cache.js';
import { BROKER_REQUIRES, DOCUMENT_REQUIRES, JWT_REQUIRES, MODULES, RELATIONAL_REQUIRES, SCHEDULING_REQUIRES, SKELETON_REQUIRES, TELEMETRY_REQUIRES, TEXT_FOLD_REQUIRES, TOOLS } from '../lib/go-stack.js';
import { usesTelemetry } from '@keel-system/keel-core/gen/telemetry-vocabulary';
import { relationalEngine } from '../lib/relational-engine.js';
import { foldKinds } from './persistence-runtime.js';
import { usesGoMessaging } from './messaging.js';
import { usesScheduling } from './scheduling.js';
import { usesTimer } from '@keel-system/keel-core/gen/timer-plan';
import { layout, packageFile } from './render.js';

/** Los módulos de ejecución que el proyecto importa, en el orden de go.mod. Crece con cada capa que se genera. */
export function requiresFor(model = null) {
  // Un módulo que piden dos capas (el núcleo del SDK de AWS: SNS/SQS y storage) va una vez.
  const all = [
    ...SKELETON_REQUIRES,
    ...(model && usesRelational(model) ? RELATIONAL_REQUIRES[relationalEngine(model)] : []),
    ...(model && usesDocument(model) ? DOCUMENT_REQUIRES : []),
    ...(model && usesGoMail(model) ? MAIL_REQUIRES : []),
    ...(model && usesTemplating(model) && model.mail.templating.syntax !== 'markers' ? TEMPLATING_REQUIRES : []),
    ...(model && usesCache(model) ? CACHE_REQUIRES : []),
    ...(model && foldKinds(model).has('accents') ? TEXT_FOLD_REQUIRES : []),
    ...(model && usesJwt(model) ? JWT_REQUIRES : []),
    ...(model && usesGoMessaging(model) ? (BROKER_REQUIRES[model.stack?.broker] ?? []) : []),
    ...(model && usesScheduling(model) ? SCHEDULING_REQUIRES : []),
    // El cronómetro (DSL 2.26) lee el cron de la purga de su tabla con el mismo parser.
    ...(model && usesTimer(model) ? SCHEDULING_REQUIRES : []),
    ...(model && usesStorageAdapter(model) ? STORAGE_REQUIRES : []),
    ...(model && usesTelemetry(model) ? TELEMETRY_REQUIRES : [])
  ];
  return [...new Set(all)].sort();
}

/**
 * Los transitivos fijados que el proyecto arrastra (kind 'pin' en go-stack.js): van como `// indirect`. El de MongoDB no va
 * con Kafka: franz-go ya pide una versión de klauspost/compress MAYOR que el fijado, así que `go mod tidy` lo subía y la
 * huella contaba `go.mod` como sellado y reescrito (G99, sonda notification-mailer-mongo con Kafka, 2026-12-09).
 */
export function pinsFor(model = null) {
  return [
    ...(model && usesTemplating(model) && model.mail.templating.syntax !== 'markers' ? TEMPLATING_PINS : []),
    ...(model && usesDocument(model) && model.stack?.broker !== 'kafka' ? DOCUMENT_PINS : []),
    // G123: el SDK de OpenTelemetry trae x/net con GO-2026-7051.
    ...(model && usesTelemetry(model) ? TELEMETRY_PINS : [])
  ].sort();
}

/** Las herramientas (`go tool <nombre>`): todas, siempre. */
export function toolsFor() {
  return TOOLS.map((path) => MODULES[path].tool).sort();
}

export function generate(model) {
  const pkgs = layout(model);
  return [
    { path: 'go.mod', content: goMod(model) },
    { path: '.gitignore', content: gitignore() },
    docFile(model, pkgs.domain, 'Package domain contiene el modelo del dominio del servicio: agregados, value objects, enums, eventos,\nerrores y los puertos que la aplicación necesita. Solo depende de la biblioteca estándar y de su lista\nblanca (ver internal/architecture). Lo que el diseño no puede decir (constructores, métodos de negocio)\nlo escribe el agente siguiendo los TODO de cada tipo.'),
    docFile(model, pkgs.application, 'Package application contiene los casos de uso del servicio: por cada operación su mensaje (lo escribe\nbuild) y su handler (lo completa el agente), los DTO de respuesta y los mapeos desde el dominio. UseCases\nes la única puerta de despacho. Solo ve el dominio.'),
    docFile(model, pkgs.architecture, 'Package architecture comprueba la frontera hexagonal del servicio: qué capa puede importar a cuál.\nNo tiene código de producción; su prueba falla si un import cruza una frontera.')
  ];
}

function docFile(model, target, text) {
  return { path: `${target.dir}/doc.go`, content: packageFile(model, target, { doc: text, body: '' }) };
}

// El módulo de una herramienta va también en `require`, marcado `// indirect` como lo deja `go get -tool`: sin
// él, `go mod tidy` lo resolvería a la ÚLTIMA versión publicada, no a la fijada en go-stack.js. En el mismo bloque, un
// transitivo fijado (pinsFor): su versión sube la que pide la dependencia, y tidy la conserva porque MVS elige la mayor.
function goMod(model) {
  const requires = requiresFor(model).map((path) => `\t${path} ${MODULES[path].version}`);
  const toolModules = [...TOOLS, ...pinsFor(model)]
    .sort()
    .map((path) => `\t${path} ${MODULES[path].version} // indirect`);
  const tools = toolsFor().map((tool) => `\t${tool}`);
  return `module ${model.service.goModule}

go ${GO_MIN_VERSION}

toolchain ${GO_TOOLCHAIN}

require (
${requires.join('\n')}
)

require (
${toolModules.join('\n')}
)

tool (
${tools.join('\n')}
)
`;
}

function gitignore() {
  return `# Binarios y salidas de las pruebas
/bin/
/build/
*.test
*.out
coverage.*
`;
}
