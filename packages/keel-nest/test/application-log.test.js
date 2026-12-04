// Corrida notifications-nest (2026-12-04): lo que el agente tuvo que parchear o inventarse sobre código de build.
//
//   · G34: un caso de uso que el diseño manda registrar no podía loguear (application no importa Nest). build trae el
//     puerto ApplicationLog, su adaptador sobre el Logger de Nest y el provider en use-case-module.ts. Se EJECUTA el
//     adaptador emitido, y se exige que el puerto no ofrezca `error` (la regla errorLevel de check-logging.sh).
//   · G32: el relevo de una hija condicionada por un ENUM compara con el miembro del enum, no con un literal (TS2367,
//     y además el literal era la constante y no el valor guardado). Lo compila ts-check y lo ejecuta db-check.
//   · G33: el disparador de una operación programada con `output` descarta el resultado (TS2322). Lo compila ts-check.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ENUM_SHADOW_DESIGNS } from '../../keel-core/test/helpers/enum-shadow-designs.js';
import { SCHEDULED_OUTPUT_DESIGNS } from '../../keel-core/test/helpers/scheduled-output-designs.js';
import { planFixture, transpileTree } from './helpers/emitted.js';
import { APPLICATION_LOG_TS, APPLICATION_LOG_ADAPTER_TS, MODULE_TS } from '../src/scaffold/mediator.js';
import { LOGGING_RULES } from '../src/scaffold/logging-check.js';

const NEST_STUB = `
export const Injectable = () => () => {};
export const logs = [];
export class Logger {
  constructor(context) { this.context = context; }
  log(...args) { logs.push(['log', this.context, ...args]); }
  warn(...args) { logs.push(['warn', this.context, ...args]); }
  debug(...args) { logs.push(['debug', this.context, ...args]); }
}
`;

const content = (files, path) => files.find((file) => file.path === path)?.content;

test('G34: build emite el puerto ApplicationLog, su adaptador y el provider en el módulo de casos de uso', () => {
  const { files } = planFixture('notification-mailer');
  const port = content(files, APPLICATION_LOG_TS);
  assert.ok(port, 'falta el puerto');
  assert.match(port, /export abstract class ApplicationLog/);
  assert.doesNotMatch(port, /from '@nestjs/, 'el puerto vive en application: no importa Nest');
  assert.doesNotMatch(port, /abstract error\(/, 'en application un fallo se lanza: el puerto no ofrece error');
  assert.ok(content(files, APPLICATION_LOG_ADAPTER_TS), 'falta el adaptador');
  const module = content(files, MODULE_TS);
  assert.match(module, /\{ provide: ApplicationLog, useClass: NestApplicationLog \}/);
});

test('G34: el adaptador escribe por el Logger de Nest, con el contexto del handler o UseCase, y sin parámetros sobrantes', async () => {
  const { files } = planFixture('notification-mailer');
  const tree = transpileTree(files, { stubs: { '@nestjs/common': NEST_STUB } });
  const { NestApplicationLog } = await tree.load(APPLICATION_LOG_ADAPTER_TS);
  const { ApplicationLog } = await tree.load(APPLICATION_LOG_TS);
  const { logs } = await import(new URL(`file:///${tree.root.replace(/\\/g, '/')}/node_modules/@nestjs/common/index.js`).href);
  const log = new NestApplicationLog();
  assert.ok(log instanceof ApplicationLog);
  log.warn('rebote transient de 0192', 'ReportEmailBounceCommandHandler');
  log.log('sin contexto');
  log.debug('detalle', 'X');
  assert.deepEqual(logs, [
    ['warn', 'UseCase', 'rebote transient de 0192', 'ReportEmailBounceCommandHandler'],
    ['log', 'UseCase', 'sin contexto'],
    ['debug', 'UseCase', 'detalle', 'X']
  ]);
});

test('G34: la llamada que enseña la convención (this.log.warn) la juzga check-logging.sh, y su error en application no', () => {
  const pattern = (id) => new RegExp(LOGGING_RULES.find((rule) => rule.id === id).pattern);
  assert.ok(pattern('wholeObject').test('this.log.warn(`rebote ${JSON.stringify(command)}`);'));
  assert.ok(pattern('errorLevel').test("this.log.error('x');"));
});

test('G32: el relevo de una hija condicionada por un enum compara con el miembro del enum y lo importa', () => {
  const design = ENUM_SHADOW_DESIGNS.find((entry) => entry.name === 'mailer-child-conditional-enum');
  const { files } = planFixture(design.from, { mutate: design.mutate });
  const adapter = content(files, 'src/infrastructure/persistence/repositories/application-repository-impl.ts');
  assert.match(adapter, /if \(child\.role === ContactRole\.PRIMARY\) continue;/);
  assert.match(adapter, /role: ContactRole\.PRIMARY \}\)\.execute\(\)/);
  assert.match(adapter, /import \{ ContactRole \} from '\.\.\/\.\.\/\.\.\/domain\/enums\/contact-role\.js';/);
});

test('G33: el disparador de una operación programada con salida espera el despacho y no devuelve su resultado', () => {
  const design = SCHEDULED_OUTPUT_DESIGNS[0];
  const { files } = planFixture(design.from, { mutate: design.mutate });
  const scheduler = files.find((file) => /src\/infrastructure\/scheduling\/.*-scheduler\.ts$/.test(file.path)).content;
  assert.match(scheduler, /async dispatchJobs\(\): Promise<void> \{/);
  assert.doesNotMatch(scheduler, /return (?:CorrelationContext\.runWith|this\.mediator)/);
});
