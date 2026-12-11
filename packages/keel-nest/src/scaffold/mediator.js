// El patrón mediator de keel-spring, en TypeScript y sin que la capa application importe Nest.
//
//   · application/interfaces — Command, Query<R>, ReturningCommand<R> y sus handlers. Son clases
//     abstractas con una MARCA de tipo, no interfaces vacías: TypeScript compara por estructura, y
//     tres interfaces vacías serían el mismo tipo — el mediator no podría saber qué devuelve
//     `dispatch(mensaje)`.
//   · application/annotations — @ApplicationComponent() y @Handles(Mensaje): solo ponen metadata
//     en la clase (sin reflect-metadata ni Nest). Es lo que en Java hace @ApplicationComponent con
//     el component-scan filtrado: marcar sin acoplar.
//   · infrastructure/usecase — UseCaseContainer (mensaje → handler), UseCaseMediator (la fachada de
//     despacho y el log de frontera de cada caso de uso) y UseCaseModule, el único sitio que cablea
//     handlers y mappers. En Java el registro lo hace UseCaseAutoRegister por reflexión de los
//     genéricos; TypeScript los borra al compilar, así que cada handler DECLARA su mensaje con
//     @Handles y el contenedor falla al arrancar si dos lo reclaman o si a uno le falta.
//
// La inyección de los handlers y mappers tampoco puede usar @Inject (es de Nest): cada clase declara
// `static readonly inject = [...]` con sus dependencias en el orden del constructor, y el módulo de
// infraestructura construye cada una con un factory provider. Con persistencia relacional el despacho
// abre la transacción del caso de uso (incremento 6); sin ella `dispatchWithoutTransaction` es el
// mismo despacho, y existe igual para que el scheduler (scheduling.js) no pregunte por la capa.

import { DIRS, classPath, tsModule } from './render.js';
import { orphanInternalOperations, dispatchingOperations, usesCommandDispatcher } from '@keel-system/keel-core/gen';
import { DOMAIN_EXCEPTION_TS } from './exceptions.js';
import { usesPersistence } from './persistence-entities.js';
import { TRANSACTION_CONTEXT_TS, PERSISTENCE_ERRORS_TS } from './repositories.js';
import { usesCallerScope, usesRoleCheck } from './security.js';
import { usesMessaging } from './messaging.js';
import { usesServiceParameters } from './service-parameters.js';
import { usesHttpClients } from './http-clients.js';
import { usesMail } from './mail.js';
import { usesCache, mediatorCacheImports } from './cache.js';
import { usesStorage } from './storage.js';
import { TELEMETRY_TS, usesTelemetry } from './telemetry.js';
import { CORRELATION_TS, usesCorrelation } from './rest-support.js';
import { WRITE_CONFLICT_ATTEMPTS } from '@keel-system/keel-core/gen/transactions';
import { concurrencyErrorCode } from '@keel-system/keel-core/gen/constraint-errors';
import { usesMediator } from '@keel-system/keel-core/gen/features';
import { usesDeadlines } from '@keel-system/keel-core/gen/deadlines';
export { usesMediator };

export const MESSAGES_TS = classPath(DIRS.interfaces, 'Messages');
// La puerta por la que entra una operación (keel-core/gen/entry-gates.js), junto a los mensajes que la llevan.
export const ENTRY_GATE_TS = classPath(DIRS.interfaces, 'EntryGate');
export const HANDLERS_TS = classPath(DIRS.interfaces, 'Handlers');
export const ANNOTATIONS_TS = classPath(DIRS.annotations, 'ApplicationComponent');
export const CONTAINER_TS = classPath(DIRS.usecase, 'UseCaseContainer');
export const MEDIATOR_TS = classPath(DIRS.usecase, 'UseCaseMediator');
export const MODULE_TS = classPath(DIRS.usecase, 'UseCaseModule');
export const COMMAND_DISPATCHER_TS = classPath(DIRS.portOut, 'CommandDispatcher');
export const COMMAND_DISPATCHER_ADAPTER_TS = classPath(DIRS.usecase, 'CommandDispatcherAdapter');
// El log de la capa application (corrida notifications-nest, 2026-12-04, G34): application no importa Nest, así que un
// caso de uso que el diseño manda registrar no podía usar `new Logger(Contexto)`; el agente se inventaba el puerto y
// editaba el módulo, que es de build. Ahora build trae el puerto, su adaptador y el provider.
export const APPLICATION_LOG_TS = classPath(DIRS.portOut, 'ApplicationLog');
export const APPLICATION_LOG_ADAPTER_TS = classPath('infrastructure/logging', 'NestApplicationLog');

/** Las clases de aplicación que el módulo cablea, con su archivo: handlers y mappers. */
export function applicationClasses(model) {
  const handlers = [];
  for (const service of model.services ?? []) {
    for (const operation of service.operations ?? []) {
      handlers.push({ symbol: operation.handlerClass, from: classPath(DIRS.usecases, operation.handlerClass) });
    }
  }
  return handlers;
}

export function generate(model, { mappers = [], payments = [], projections = [] } = {}) {
  if (!usesMediator(model)) return [];
  // Con persistencia (de los dos modelos), el despacho abre la transacción del caso de uso.
  const transactional = usesPersistence(model);
  const files = [
    { path: MESSAGES_TS, content: tsModule(MESSAGES_TS, [], messagesBody()) },
    { path: HANDLERS_TS, content: tsModule(HANDLERS_TS, [{ symbol: 'Command', from: MESSAGES_TS, type: true }, { symbol: 'Query', from: MESSAGES_TS, type: true }, { symbol: 'ReturningCommand', from: MESSAGES_TS, type: true }], handlersBody()) },
    { path: ANNOTATIONS_TS, content: tsModule(ANNOTATIONS_TS, [{ symbol: 'Dispatchable', from: MESSAGES_TS, type: true }], annotationsBody()) },
    { path: CONTAINER_TS, content: tsModule(CONTAINER_TS, [
      { symbol: 'Dispatchable', from: MESSAGES_TS, type: true },
      { symbol: 'Handler', from: HANDLERS_TS, type: true },
      { symbol: 'handledMessageOf', from: ANNOTATIONS_TS }
    ], containerBody()) },
    { path: MEDIATOR_TS, content: tsModule(MEDIATOR_TS, [
      { symbol: 'Inject', from: '@nestjs/common' },
      { symbol: 'Injectable', from: '@nestjs/common' },
      { symbol: 'Logger', from: '@nestjs/common' },
      { symbol: 'Command', from: MESSAGES_TS, type: true },
      { symbol: 'Dispatchable', from: MESSAGES_TS, type: true },
      { symbol: 'Query', from: MESSAGES_TS, type: true },
      { symbol: 'ReturningCommand', from: MESSAGES_TS, type: true },
      { symbol: 'DomainException', from: DOMAIN_EXCEPTION_TS },
      { symbol: 'UseCaseContainer', from: CONTAINER_TS },
      ...(transactional
        ? [
            { symbol: 'Query', from: MESSAGES_TS },
            { symbol: 'TransactionContext', from: TRANSACTION_CONTEXT_TS },
            { symbol: 'isTransientWriteConflict', from: PERSISTENCE_ERRORS_TS },
            { symbol: 'WriteConflictExhausted', from: PERSISTENCE_ERRORS_TS },
            { symbol: 'OptimisticLockConflict', from: PERSISTENCE_ERRORS_TS }
          ]
        : []),
      ...mediatorCacheImports(model),
      ...(usesTelemetry(model)
        ? [
            { symbol: 'ATTRIBUTES', from: TELEMETRY_TS },
            { symbol: 'OBSERVATIONS', from: TELEMETRY_TS },
            { symbol: 'Telemetry', from: TELEMETRY_TS },
            ...(usesCorrelation(model) ? [{ symbol: 'CorrelationContext', from: CORRELATION_TS }] : [])
          ]
        : [])
    ], mediatorBody(transactional, usesCache(model), usesTelemetry(model) ? { correlation: usesCorrelation(model) } : null, transactional ? concurrencyErrorCode(model) : null)) }
  ];
  files.push(...commandDispatcher(model));
  files.push(...applicationLog());
  files.push(moduleFile(model, mappers, payments, projections));
  files.push({ path: 'test/use-cases.test.ts', content: useCasesTest(model) });
  return files;
}

/**
 * La prueba del cableado: cada mensaje del diseño llega a SU handler a través del módulo real, y el
 * contenedor se niega a arrancar con un handler sin mensaje o con dos para el mismo. Se escribe para
 * que siga valiendo cuando el agente implemente los handlers: no afirma que fallen con su TODO, sino
 * que el mediator los encuentra.
 */
function useCasesTest(model) {
  const operations = (model.services ?? []).flatMap((service) => service.operations ?? []);
  const imports = operations
    .map((operation) => {
      const dir = operation.messageKind === 'query' ? DIRS.queries : DIRS.commands;
      return `import { ${operation.messageClass} } from '../${classPath(dir, operation.messageClass).replace(/\.ts$/, '.js')}';`;
    })
    .join('\n');
  const rows = operations.map((operation) => `  ['${operation.name}', ${operation.messageClass}]`).join(',\n');
  // Con persistencia, los handlers inyectan sus puertos: el módulo de persistencia del perfil test (sin
  // base de datos) los provee, y quien los use de verdad recibe un error que lo dice.
  const persistence = usesPersistence(model);
  const persistenceImports = persistence
    ? "\nimport { PersistenceModule } from '../src/infrastructure/persistence/persistence-module.js';\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';"
    : '';
  // El alcance por recurso (global) también es dependencia de los handlers que lo declaran.
  const scope = usesCallerScope(model) || usesRoleCheck(model);
  const scopeImport = scope ? "\nimport { SecurityModule } from '../src/infrastructure/security/security-module.js';" : '';
  // Con mensajería, los adaptadores de repositorio entregan al puente de eventos: también es dependencia.
  const messaging = usesPersistence(model) && usesMessaging(model);
  const messagingImport = messaging ? "\nimport { MessagingModule } from '../src/infrastructure/messaging/messaging-module.js';" : '';
  // Los parámetros de despliegue (globales): los inyectan los adaptadores y los handlers que los leen.
  const parameters = usesServiceParameters(model);
  const parametersImport = parameters
    ? "\nimport { ServiceParametersModule } from '../src/infrastructure/config/service-parameters-module.js';" +
      (persistence ? '' : "\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';")
    : '';
  // Los clientes HTTP salientes (globales): los handlers inyectan sus puertos. En el perfil test apuntan a una
  // dirección que no responde, y nada los llama.
  const clients = usesHttpClients(model);
  const clientsImport = clients
    ? "\nimport { HttpClientsModule } from '../src/infrastructure/clients/http-clients-module.js';" +
      (persistence || parameters ? '' : "\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';")
    : '';
  // El correo (global): los handlers de mail.sentBy inyectan sus puertos. En test nada envía.
  const mail = usesMail(model);
  const mailImport = mail
    ? "\nimport { MailModule } from '../src/infrastructure/mail/mail-module.js';" +
      (persistence || parameters || clients ? '' : "\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';")
    : '';
  // La pasarela de pago (global): los handlers inyectan el puerto, y el módulo de casos de uso el umbral del
  // barrido. En test apunta a la pasarela de prueba, y nada la llama.
  const payments = Boolean(model.payments);
  const paymentsImport = payments
    ? "\nimport { PaymentsModule } from '../src/infrastructure/payment/payments-module.js';" +
      (persistence || parameters || clients || mail ? '' : "\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';")
    : '';
  // La caché (global): el mediator vacía lo que invalida cada operación, y los handlers inyectan el puerto. En
  // test no hay store: toda lectura va al origen.
  const cache = usesCache(model);
  const cacheImport = cache
    ? "\nimport { CacheModule } from '../src/infrastructure/cache/cache-module.js';" +
      (persistence || parameters || clients || mail || payments ? '' : "\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';")
    : '';
  // El almacenamiento (global): los handlers de subida inyectan FileStorage y StoragePolicies. En test nada sube.
  const storage = usesStorage(model) && Boolean(model.stack?.storage);
  const storageImport = storage
    ? "\nimport { StorageModule } from '../src/infrastructure/storage/storage-module.js';" +
      (persistence || parameters || clients || mail || payments || cache ? '' : "\nimport { loadConfiguration } from '../src/infrastructure/config/configuration.js';")
    : '';
  // El cronómetro (DSL 2.26, global): los adaptadores arman con su almacén y los handlers reciben el reloj y los plazos.
  const timer = usesDeadlines(model) && persistence;
  const timerImport = timer ? "\nimport { TimerModule } from '../src/infrastructure/timer/timer-module.js';" : '';
  const modules = [
    cache ? "CacheModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    storage ? "StorageModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    parameters ? "ServiceParametersModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    payments ? "PaymentsModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    persistence ? "PersistenceModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    messaging ? "MessagingModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    timer ? "TimerModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    clients ? "HttpClientsModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    mail ? "MailModule.register(loadConfiguration({ ...process.env, PROFILE: 'test' }))" : null,
    scope ? 'SecurityModule' : null,
    'UseCaseModule'
  ]
    .filter(Boolean)
    .join(', ');
  return `import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { describe, expect, it, beforeAll } from 'vitest';
import { UseCaseModule } from '../src/infrastructure/usecase/use-case-module.js';
import { UseCaseMediator } from '../src/infrastructure/usecase/use-case-mediator.js';
import { UseCaseContainer } from '../src/infrastructure/usecase/use-case-container.js';
import { Handles } from '../src/application/annotations/application-component.js';
import { Command } from '../src/application/interfaces/messages.js';${persistenceImports}${messagingImport}${scopeImport}${parametersImport}${clientsImport}${mailImport}${paymentsImport}${cacheImport}${storageImport}${timerImport}
${imports}

const OPERATIONS = [
${rows}
] as const;

describe('casos de uso', () => {
  let mediator: UseCaseMediator;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [${modules}] }).compile();
    mediator = moduleRef.get(UseCaseMediator);
  });

  it.each(OPERATIONS)('%s llega a su handler por el mediator', async (_name, type) => {
    // Un mensaje sin construir basta para que el mediator elija handler: la clase es la clave.
    const message = Object.create(type.prototype) as Command;
    const outcome = await mediator.dispatch(message).then(
      () => null,
      (error: unknown) => error
    );
    expect(String(outcome)).not.toMatch(/No hay handler registrado/);
  });

  it('el contenedor se niega a arrancar con un handler que no declara su mensaje', () => {
    class Orphan {
      async handle(): Promise<void> {}
    }
    expect(() => UseCaseContainer.of([new Orphan()])).toThrow(/no declara su mensaje/);
  });

  it('el contenedor se niega a arrancar con dos handlers para el mismo mensaje', () => {
    class Ping extends Command {}
    @Handles(Ping)
    class First {
      async handle(): Promise<void> {}
    }
    @Handles(Ping)
    class Second {
      async handle(): Promise<void> {}
    }
    expect(() => UseCaseContainer.of([new First(), new Second()])).toThrow(/dos handlers/);
  });
});
`;
}

function messagesBody() {
  return `/**
 * Los mensajes que despacha el UseCaseMediator. Son clases abstractas con una marca de tipo (que no
 * existe en ejecución): TypeScript compara por estructura, y sin la marca un Command, una Query y un
 * ReturningCommand serían el mismo tipo vacío.
 */

/** Comando sin valor de retorno. */
export abstract class Command {
  declare readonly __message: 'command';
}

/** Consulta que devuelve un resultado de tipo R. */
export abstract class Query<R> {
  declare readonly __message: 'query';
  declare readonly __result: R;
}

/** Comando que devuelve un resultado de tipo R. */
export abstract class ReturningCommand<R> {
  declare readonly __message: 'returning-command';
  declare readonly __result: R;
}

/** Todo lo que se puede despachar. */
export type Dispatchable = Command | Query<unknown> | ReturningCommand<unknown>;`;
}

function handlersBody() {
  return `export interface CommandHandler<C extends Command> {
  handle(command: C): Promise<void>;
}

export interface QueryHandler<Q extends Query<R>, R> {
  handle(query: Q): Promise<R>;
}

export interface ReturningCommandHandler<C extends ReturningCommand<R>, R> {
  handle(command: C): Promise<R>;
}

/** Cualquier handler registrable en el UseCaseContainer. */
export interface Handler {
  handle(message: never): Promise<unknown>;
}`;
}

function annotationsBody() {
  return `// Marcas de la capa application, SIN Nest: solo ponen metadata en la clase. El cableado lo hace
// infrastructure/usecase/use-case-module.ts, que es quien sí conoce el framework.

const APPLICATION_COMPONENT = Symbol.for('keel.application.component');
const HANDLES = Symbol.for('keel.application.handles');

/** Constructor de un mensaje despachable. */
export type MessageType = abstract new (...args: never[]) => Dispatchable;

/** Marca un componente de la capa application (handler o mapper) sin acoplarlo a Nest. */
export function ApplicationComponent(): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, APPLICATION_COMPONENT, { value: true });
  };
}

/** Declara qué mensaje maneja un handler: TypeScript borra los genéricos, así que se dice aquí. */
export function Handles(message: MessageType): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, HANDLES, { value: message });
  };
}

export function isApplicationComponent(type: object): boolean {
  return (type as Record<symbol, unknown>)[APPLICATION_COMPONENT] === true;
}

export function handledMessageOf(type: object): MessageType | undefined {
  return (type as Record<symbol, MessageType | undefined>)[HANDLES];
}`;
}

function containerBody() {
  return `/**
 * Registro mensaje → handler que alimenta al UseCaseMediator. Se construye UNA vez al arrancar, y
 * falla ahí —no en la primera petición— si un handler no declara su mensaje o si dos reclaman el
 * mismo.
 */
export class UseCaseContainer {
  private readonly handlers = new Map<Function, Handler>();

  static of(handlers: readonly Handler[]): UseCaseContainer {
    const container = new UseCaseContainer();
    for (const handler of handlers) {
      const message = handledMessageOf(handler.constructor);
      if (!message) {
        throw new Error(\`El handler \${handler.constructor.name} no declara su mensaje con @Handles(...)\`);
      }
      const previous = container.handlers.get(message);
      if (previous) {
        throw new Error(\`\${message.name} tiene dos handlers: \${previous.constructor.name} y \${handler.constructor.name}\`);
      }
      container.handlers.set(message, handler);
    }
    return container;
  }

  resolve(message: Dispatchable): Handler {
    const handler = this.handlers.get(message.constructor);
    if (!handler) {
      throw new Error(\`No hay handler registrado para el mensaje \${message.constructor.name}\`);
    }
    return handler;
  }
}`;
}

function mediatorBody(transactional, cache = false, telemetry = null, conflictCode = null) {
  // El conflicto de versión es un rechazo con su code (el 409), no un fallo: como en keel-dotnet y keel-go, que lo reciben
  // ya traducido. Contado como error, la alerta de la tasa de error saltaba por conflictos que el redespacho absorbe.
  const isConflict = conflictCode ? 'error instanceof OptimisticLockConflict || error instanceof WriteConflictExhausted' : null;
  const transactionDoc = transactional
    ? ` * La frontera transaccional del diseño también vive aquí: cada Query corre en una transacción de
 * SOLO LECTURA y cada Command en una de escritura (TransactionContext), y los adaptadores de
 * repositorio se unen a ella sin que el handler la vea. Una escritura que pierde un interbloqueo se
 * reintenta entera; agotados los intentos, sale como conflicto de concurrencia (409).`
    : ` * La frontera transaccional del diseño (las Query en lectura, los Command en escritura) se instala
 * aquí con la persistencia; los handlers no la verán nunca.`;
  const injected = [
    '@Inject(UseCaseContainer) private readonly container: UseCaseContainer',
    transactional ? '@Inject(TransactionContext) private readonly transactions: TransactionContext' : null,
    cache ? '@Inject(OperationCache) private readonly cache: OperationCache' : null
  ].filter(Boolean);
  const ctor = injected.length === 1 ? `  constructor(${injected[0]}) {}` : `  constructor(\n    ${injected.join(',\n    ')}\n  ) {}`;
  // Con caché, el handler y lo que su operación invalida van JUNTOS dentro de la transacción: el vaciado se
  // programa para después del commit (si revierte, no se vacía nada) y, con un reintento, se programa otra vez.
  const call = cache ? 'this.handle(handler, message)' : 'handler.handle(message as never)';
  const cacheHelpers = cache
    ? `

  /**
   * El handler, y después las cachés de lectura que su operación invalida (\`invalidatedBy\` del diseño: las
   * operaciones que emiten o consumen uno de sus eventos). Se vacían ENTERAS, tras el commit.
   */
  private async handle(handler: { handle(message: never): Promise<unknown> }, message: Dispatchable): Promise<unknown> {
    const result = await handler.handle(message as never);
    for (const cache of CACHE_INVALIDATIONS.get(message.constructor) ?? []) await this.cache.clear(cache);
    return result;
  }`
    : '';
  const without = transactional
    ? '   * confirmar el desenlace).'
    : '   * confirmar el desenlace). Hasta que haya persistencia es el mismo despacho que `dispatch`.';
  const invoke = transactional
    ? `const result = transactional ? await this.inTransaction(message, () => ${call}) : await ${call};`
    : `const result = await ${call};`;
  const params = transactional ? 'message: Dispatchable, transactional: boolean' : 'message: Dispatchable, _transactional: boolean';
  const transactionHelpers = transactional
    ? `

  /**
   * La transacción del caso de uso. Dentro de una transacción AJENA (un handler que despacha otro por
   * el CommandDispatcher) se une a ella y no reintenta: la del llamante ya quedó marcada para revertir,
   * y repetir el handler ahí solo cambiaría el error por otro más confuso.
   *
   * El reintento repite el handler ENTERO, así que dentro de la transacción no puede haber efectos que
   * salgan del proceso (llamar a un proveedor, mandar un correo): se verían duplicados.
   */
  private async inTransaction<T>(message: Dispatchable, work: () => Promise<T>): Promise<T> {
    const readOnly = message instanceof Query;
    if (readOnly || this.transactions.active) return this.transactions.inTransaction(() => work(), { readOnly });
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.transactions.inTransaction(() => work());
      } catch (error) {
        if (!isTransientWriteConflict(error)) throw error;
        if (attempt >= WRITE_CONFLICT_ATTEMPTS) throw new WriteConflictExhausted(attempt, error);
        this.log.debug(\`Conflicto de escritura transitorio (intento \${attempt}): se reintenta la transacción\`);
        await pause(attempt);
      }
    }
  }`
    : '';
  // Con telemetría, cada despacho va dentro de la observación keel.use-case: span con el nombre del mensaje y
  // la métrica keel_use_case_seconds con keel.operation y keel.outcome (ok, rejected, error), la etiqueta sin la
  // que la alerta de tasa de error no tendría qué consultar.
  const correlationAttribute = telemetry?.correlation
    ? '\n        spanAttributes: { [ATTRIBUTES.correlationId]: CorrelationContext.get() },'
    : '';
  const observed = telemetry
    ? `/** La observación del caso de uso; sin telemetría en marcha (el perfil test), el despacho a secas. */
  private run(${params}): Promise<unknown> {
    const telemetry = Telemetry.current();
    if (!telemetry) return this.logged(message, ${transactional ? 'transactional' : '_transactional'});
    const operation = message.constructor.name;
    return telemetry.observe(
      OBSERVATIONS.useCase,
      {
        name: operation,
        labels: { [ATTRIBUTES.operation]: operation },${correlationAttribute}
        // Un rechazo del dominio es un desenlace esperado (un 4xx): rejected, sin marcar el span como error.
        isRejection: (error) => error instanceof DomainException${isConflict ? ` || ${isConflict}` : ''}
      },
      () => this.logged(message, ${transactional ? 'transactional' : '_transactional'})
    );
  }

  `
    : '';
  const transactionTail = transactional
    ? `

/** Intentos de una transacción de escritura que pierde un conflicto transitorio (interbloqueo). */
const WRITE_CONFLICT_ATTEMPTS = ${WRITE_CONFLICT_ATTEMPTS};

function pause(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10 * attempt + Math.floor(Math.random() * 10)));
}`
    : '';
  return `/**
 * Fachada única de despacho de casos de uso: resuelve el handler registrado para la clase del
 * mensaje y lo invoca. Los controladores dependen solo de este componente, no de los handlers.
 *
 * Es también el único punto por el que pasan TODAS las operaciones —las peticiones HTTP, los
 * barridos programados y los mensajes consumidos—, y por eso es aquí donde vive el LOG DE FRONTERA
 * de cada caso de uso: operación, resultado y duración.
 *
${transactionDoc}
 */
@Injectable()
export class UseCaseMediator {
  private readonly log = new Logger(UseCaseMediator.name);

${ctor}

  dispatch<R>(message: Query<R> | ReturningCommand<R>): Promise<R>;
  dispatch(message: Command): Promise<void>;
  dispatch(message: Dispatchable): Promise<unknown> {
    return this.run(message, true);
  }

  /**
   * Despacha SIN transacción abarcadora: las abre el adaptador de repositorio en cada llamada, así
   * que quien despacha controla dónde cae cada commit. Es para los barridos que llaman a un
   * proveedor EN MEDIO de su trabajo (reclamar y confirmar, llamar fuera de toda transacción,
${without}
   */
  dispatchWithoutTransaction<R>(message: Query<R> | ReturningCommand<R>): Promise<R>;
  dispatchWithoutTransaction(message: Command): Promise<void>;
  dispatchWithoutTransaction(message: Dispatchable): Promise<unknown> {
    return this.run(message, false);
  }

  ${observed}/**
   * El log de frontera. Solo nombres y códigos, nunca los valores del mensaje: un Command lleva datos
   * de quien llama. Niveles fijos: debug si salió bien, log si el dominio lo rechazó —un 4xx es un
   * resultado esperado— y error si falló. La pila de un fallo NO va aquí: la imprime el adaptador
   * por el que entró, y con las dos cada fallo saldría duplicado.
   */
  private async ${telemetry ? 'logged' : 'run'}(${params}): Promise<unknown> {
    const operation = message.constructor.name;
    const handler = this.container.resolve(message);
    const start = performance.now();
    try {
      ${invoke}
      this.log.debug(\`Caso de uso \${operation}: ok (\${elapsed(start)} ms)\`);
      return result;
    } catch (error) {
      if (error instanceof DomainException) {
        this.log.log(\`Caso de uso \${operation}: rechazado (\${error.code ?? error.name}, \${elapsed(start)} ms)\`);
      }${isConflict ? ` else if (${isConflict}) {
        this.log.log(\`Caso de uso \${operation}: rechazado (${conflictCode}, \${elapsed(start)} ms)\`);
      }` : ''} else {
        const type = error instanceof Error ? error.name : typeof error;
        this.log.error(\`Caso de uso \${operation}: falló con \${type} (\${elapsed(start)} ms)\`);
      }
      throw error;
    }
  }${cacheHelpers}${transactionHelpers}
}

function elapsed(start: number): number {
  return Math.round(performance.now() - start);
}${transactionTail}`;
}

// Las operaciones internas sin disparador y las que declaran `dispatches` (2.21) las decide keel-core
// (`@keel-system/keel-core/gen/dispatch.js`), igual para keel-spring: un handler no llama a otro handler.
export { orphanInternalOperations, usesCommandDispatcher };

function commandDispatcher(model) {
  const orphans = orphanInternalOperations(model);
  if (!usesCommandDispatcher(model)) return [];
  const names = orphans.map((operation) => operation.name).join(', ');
  const dispatching = dispatchingOperations(model);
  const dispatchedBy = dispatching.map((operation) => `${operation.name} → ${operation.dispatches.join(', ')}`).join('; ');
  const reasons = [
    orphans.length > 0
      ? `el diseño declara ${orphans.length === 1 ? 'una operación interna' : 'operaciones internas'} sin disparador propio
 * (${names}): solo otro caso de uso puede ejecutarla${orphans.length === 1 ? '' : 's'}`
      : null,
    dispatching.length > 0 ? `el diseño declara despachos entre casos de uso
 * (use-cases.dispatches: ${dispatchedBy})` : null,
    orphans.length === 0 && dispatching.length === 0 ? 'la capa payments despacha la operación que aplica cada desenlace' : null
  ].filter(Boolean).join(', y porque ');
  // Las que producen un efecto que no se deshace (la guarda del correo): a salvo con las dos variantes, porque su
  // reclamo confirma en su propia transacción —pero el argumento del pool sigue en pie—. La misma nota que keel-spring.
  const irreversible = orphans.filter((operation) => operation.guardClaim);
  const irreversibleNote = irreversible.length > 0
    ? `
 *
 * Aquí ${irreversible.length === 1 ? 'la hay' : 'las hay'}: ${irreversible.map((operation) => operation.name).join(', ')} produce${irreversible.length === 1 ? '' : 'n'} un efecto que no se deshace.
 * Su guarda contra la repetición es un reclamo con transacción propia (${irreversible.map((operation) => `${operation.guardClaim.method}()`).join(', ')}),
 * así que está a salvo con cualquiera de las dos — pero el argumento del pool sigue en pie.`
    : '';
  const port = `/**
 * Puerto de despacho de OTRO caso de uso desde un handler. Un handler nunca invoca a otro handler
 * directamente; cuando lo necesita, despacha su mensaje por este puerto, que implementa un adaptador
 * de infraestructura sobre el UseCaseMediator.
 *
 * Existe porque ${reasons}.
 *
 * Las dos variantes no son intercambiables:
 *   · dispatch: la operación invocada se une a la transacción del llamante. Es lo correcto cuando
 *     todo el trabajo es de base de datos y tiene que ser atómico con el del llamante.
 *   · dispatchWithoutTransaction: la operación invocada abre sus propias transacciones. Es lo
 *     correcto cuando hace I/O externo (un correo, una llamada a un proveedor): bajo la transacción
 *     del llamante, una tanda de N elementos retiene una conexión durante N latencias de un tercero.${irreversibleNote}
 *
 * Es una clase abstracta y no una interfaz porque sirve también de token de inyección.
 */
export abstract class CommandDispatcher {
  abstract dispatch<R>(message: ReturningCommand<R>): Promise<R>;
  abstract dispatch(message: Command): Promise<void>;
  abstract dispatchWithoutTransaction<R>(message: ReturningCommand<R>): Promise<R>;
  abstract dispatchWithoutTransaction(message: Command): Promise<void>;
}`;
  // Con persistencia, el despacho que abre la transacción (no hay una abierta) traduce el fallo al error del diseño, como
  // el save que abre la suya: el save de la operación despachada va en la transacción del mediator, AJENA para él, y no
  // traduce, así que quien despacha (application) recibía OptimisticLockConflict o el error del driver, que no puede
  // nombrar. Lo destapó keel-spring en la corrida payment-spring (2026-11-30); keel-dotnet y keel-go traducen en toda
  // transacción que abren.
  const translates = usesPersistence(model);
  const adapter = `/**
 * Adaptador del puerto CommandDispatcher sobre el UseCaseMediator. Vive en infraestructura porque es
 * aquí donde se conoce el mediator; la capa application solo ve el puerto.
 *${translates ? `
 * Cuando el despacho abre la transacción (no hay una abierta), el conflicto de versión o de clave natural de la
 * operación despachada sale ya como el error del diseño (asContractError): quien despacha está en application y no
 * puede nombrar los de la persistencia. Unido a una transacción abierta no traduce: el fallo es de quien la abrió.
 *` : ''}
 * El mediator se resuelve de forma PEREZOSA (ModuleRef), no por constructor: el handler que despacha otro caso
 * de uso recibe este adaptador, y el mediator depende del contenedor que construye a todos los handlers.
 * Inyectarlo directo cierra el ciclo contenedor → handler → adaptador → mediator → contenedor, que Nest no
 * admite entre providers de fábrica: la aplicación no arranca (corrida notification-mailer-mongo, 12e).
 */
@Injectable()
export class CommandDispatcherAdapter extends CommandDispatcher {
  private resolved: UseCaseMediator | null = null;

  constructor(${translates ? `
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(TransactionContext) private readonly transactions: TransactionContext
  ` : '@Inject(ModuleRef) private readonly moduleRef: ModuleRef'}) {
    super();
  }

  /** El mediator, resuelto en el primer despacho: para entonces el contenedor ya está construido. */
  private get mediator(): UseCaseMediator {
    const mediator = this.resolved ?? this.moduleRef.get(UseCaseMediator, { strict: false });
    if (mediator == null) throw new Error('UseCaseMediator no está disponible para el CommandDispatcher');
    this.resolved = mediator;
    return mediator;
  }

  dispatch<R>(message: ReturningCommand<R>): Promise<R>;
  dispatch(message: Command): Promise<void>;
  ${translates ? `async dispatch(message: Command | ReturningCommand<unknown>): Promise<unknown> {
    return this.translated(() => this.mediator.dispatch(message as Command));
  }` : `dispatch(message: Command | ReturningCommand<unknown>): Promise<unknown> {
    return this.mediator.dispatch(message as Command);
  }`}

  dispatchWithoutTransaction<R>(message: ReturningCommand<R>): Promise<R>;
  dispatchWithoutTransaction(message: Command): Promise<void>;
  ${translates ? `async dispatchWithoutTransaction(message: Command | ReturningCommand<unknown>): Promise<unknown> {
    return this.translated(() => this.mediator.dispatchWithoutTransaction(message as Command));
  }

  /** El fallo del despacho que abre la transacción, como el error del diseño; con una abierta, tal cual. */
  private async translated(call: () => Promise<unknown>): Promise<unknown> {
    if (this.transactions.active) return call();
    try {
      return await call();
    } catch (error) {
      throw asContractError(error);
    }
  }` : `dispatchWithoutTransaction(message: Command | ReturningCommand<unknown>): Promise<unknown> {
    return this.mediator.dispatchWithoutTransaction(message as Command);
  }`}
}`;
  return [
    {
      path: COMMAND_DISPATCHER_TS,
      content: tsModule(COMMAND_DISPATCHER_TS, [
        { symbol: 'Command', from: MESSAGES_TS, type: true },
        { symbol: 'ReturningCommand', from: MESSAGES_TS, type: true }
      ], port)
    },
    {
      path: COMMAND_DISPATCHER_ADAPTER_TS,
      content: tsModule(COMMAND_DISPATCHER_ADAPTER_TS, [
        { symbol: 'Inject', from: '@nestjs/common' },
        { symbol: 'Injectable', from: '@nestjs/common' },
        { symbol: 'ModuleRef', from: '@nestjs/core' },
        { symbol: 'Command', from: MESSAGES_TS, type: true },
        { symbol: 'ReturningCommand', from: MESSAGES_TS, type: true },
        { symbol: 'CommandDispatcher', from: COMMAND_DISPATCHER_TS },
        { symbol: 'UseCaseMediator', from: MEDIATOR_TS },
        ...(translates
          ? [{ symbol: 'TransactionContext', from: TRANSACTION_CONTEXT_TS }, { symbol: 'asContractError', from: PERSISTENCE_ERRORS_TS }]
          : [])
      ], adapter)
    }
  ];
}

/** El puerto del log de application y su adaptador sobre el Logger de Nest (el que KeelLogger formatea). */
function applicationLog() {
  const port = `/**
 * El log de la capa application, que no importa ningún framework: un handler lo inyecta (\`static inject\`) y escribe
 * con \`this.log.warn(...)\`. Lo implementa infrastructure sobre el logger del servicio, así que la línea sale con su
 * formato (ECS fuera de local), su nivel (LOG_LEVEL_APP) y la correlación de la petición o del tick en curso.
 *
 * Solo ids y códigos: nunca un campo que el diseño marque personal ni un secreto. No hay nivel error a propósito: en
 * application un fallo se LANZA y lo registra la frontera (lo veta infra/check-logging.sh); una degradación elegida es warn.
 * \`context\` es el nombre del logger en la línea; sin él, UseCase.
 */
export abstract class ApplicationLog {
  abstract log(message: string, context?: string): void;
  abstract warn(message: string, context?: string): void;
  abstract debug(message: string, context?: string): void;
}`;
  const level = (name) => `  ${name}(message: string, context?: string): void {
    if (context) this.logger.${name}(message, context);
    else this.logger.${name}(message);
  }`;
  const adapter = `/** El puerto ApplicationLog sobre el Logger de Nest: KeelLogger lo instala para todo \`new Logger(Contexto)\`. */
@Injectable()
export class NestApplicationLog extends ApplicationLog {
  private readonly logger = new Logger('UseCase');

${['log', 'warn', 'debug'].map(level).join('\n\n')}
}`;
  return [
    { path: APPLICATION_LOG_TS, content: tsModule(APPLICATION_LOG_TS, [], port) },
    {
      path: APPLICATION_LOG_ADAPTER_TS,
      content: tsModule(APPLICATION_LOG_ADAPTER_TS, [
        { symbol: 'Injectable', from: '@nestjs/common' },
        { symbol: 'Logger', from: '@nestjs/common' },
        { symbol: 'ApplicationLog', from: APPLICATION_LOG_TS }
      ], adapter)
    }
  ];
}

function moduleFile(model, mappers, payments = [], projections = []) {
  const handlers = applicationClasses(model);
  const dispatcher = usesCommandDispatcher(model);
  const imports = [
    { symbol: 'Module', from: '@nestjs/common' },
    { symbol: 'FactoryProvider', from: '@nestjs/common', type: true },
    { symbol: 'InjectionToken', from: '@nestjs/common', type: true },
    { symbol: 'Handler', from: HANDLERS_TS, type: true },
    { symbol: 'UseCaseContainer', from: CONTAINER_TS },
    { symbol: 'UseCaseMediator', from: MEDIATOR_TS },
    ...handlers,
    ...mappers,
    ...payments,
    ...projections
  ];
  if (dispatcher) {
    imports.push({ symbol: 'CommandDispatcher', from: COMMAND_DISPATCHER_TS }, { symbol: 'CommandDispatcherAdapter', from: COMMAND_DISPATCHER_ADAPTER_TS });
  }
  imports.push({ symbol: 'ApplicationLog', from: APPLICATION_LOG_TS }, { symbol: 'NestApplicationLog', from: APPLICATION_LOG_ADAPTER_TS });
  const list =(items) => (items.length > 0 ? `\n  ${items.map((item) => item.symbol).join(',\n  ')}\n` : '');
  const body = `/** Una clase de la capa application: declara sus dependencias en \`inject\`, en el orden de su constructor. */
type ApplicationClass<T> = (new (...args: never[]) => T) & { readonly inject: readonly InjectionToken[] };

/**
 * Provider de una clase de application. La capa application no importa Nest, así que no puede
 * decorar su constructor con @Inject: declara sus dependencias en \`static inject\` y aquí se
 * construye con ellas.
 */
function applicationProvider<T>(type: ApplicationClass<T>): FactoryProvider<T> {
  return { provide: type, useFactory: (...deps: unknown[]) => new type(...(deps as never[])), inject: [...type.inject] };
}

/** Los handlers de los casos de uso del diseño, uno por operación. */
const HANDLERS = [${list(handlers)}] as const;

/** Los mappers de aplicación que los handlers inyectan. */
const MAPPERS = [${list(mappers)}] as const;${payments.length > 0 ? `

/** La capa payments: el aplicador de desenlaces, el aviso y la consulta del barrido (los usan handlers y controlador). */
const PAYMENTS = [${list(payments)}] as const;` : ''}${projections.length > 0 ? `

/** Las copias locales de datos de otro servidor: el proyector (escritura) y el lector (con su onMiss) de cada una. */
const PROJECTIONS = [${list(projections)}] as const;` : ''}

/**
 * El único sitio que cablea los casos de uso: handlers, mappers, el contenedor que los registra y el
 * mediator que los despacha.${dispatcher ? ' También el puerto CommandDispatcher, para despachar un caso de uso desde otro.' : ''}
 * Y el log de application (ApplicationLog), que un handler inyecta como cualquier otro puerto.
 */
@Module({
  providers: [
    ...MAPPERS.map((type) => applicationProvider<object>(type)),${payments.length > 0 ? '\n    ...PAYMENTS.map((type) => applicationProvider<object>(type)),' : ''}${projections.length > 0 ? '\n    ...PROJECTIONS.map((type) => applicationProvider<object>(type)),' : ''}
    ...HANDLERS.map((type) => applicationProvider<Handler>(type)),
    {
      provide: UseCaseContainer,
      useFactory: (...handlers: Handler[]) => UseCaseContainer.of(handlers),
      inject: [...HANDLERS]
    },
    UseCaseMediator${dispatcher ? ',\n    { provide: CommandDispatcher, useClass: CommandDispatcherAdapter }' : ''},
    { provide: ApplicationLog, useClass: NestApplicationLog }
  ],
  exports: [UseCaseMediator${dispatcher ? ', CommandDispatcher' : ''}${payments.length > 0 ? ', ...PAYMENTS' : ''}]
})
export class UseCaseModule {}`;
  return { path: MODULE_TS, content: tsModule(MODULE_TS, imports, body) };
}
