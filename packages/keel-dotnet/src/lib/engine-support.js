// La matriz de paridad de keel-dotnet: la MISMA lista de mecanismos que keel-spring y keel-nest
// (keel-core/gen/mechanisms.js, que razona por qué existe), con las celdas de este generador.
//
// Cada mecanismo del catálogo tiene aquí su fila, sin excepción (lo vigila test/engine-support.test.js):
//   · `pending`  keel-dotnet todavía no lo genera, y la fila nombra el incremento que lo trae. No es una
//                celda «razonada»: no hay código que razonar. Es la frontera de supported-features.js
//                vista mecanismo a mecanismo;
//   · `coverage` lo genera, celda por modelo o por motor (según el `axis` del catálogo), con el mismo
//                vocabulario de estados que keel-spring y keel-nest, y SUS redes.
//
// La frontera de motores también se dice: keel-dotnet genera la persistencia relacional sobre PostgreSQL y MySQL
// y RECHAZA en build los demás motores relacionales del catálogo (`SUPPORTED_DATABASES`), así que sus celdas no
// son `degradado` —nada se emite que prometa menos— sino fuera de la frontera, y la matriz las imprime así.
//
// La matriz nació al cerrar el incremento 13 (PLAN-KEEL-DOTNET.md, tramo previo al 14): hasta entonces la
// cobertura de cada mecanismo estaba escrita en prosa en el plan. Pasarla aquí destapó tres celdas que ninguna red
// ejecutaba (`transient-write-conflict` en relacional y `folded-text` en las dos ramas); el mismo tramo les dio sus
// sondas y sus sabotajes en db-check y doc-check.

import { MECHANISM_CATALOG, STATES } from '@keel-system/keel-core/gen/mechanisms';
import { SUPPORTED_DATABASES } from './supported-features.js';

export { MECHANISM_CATALOG, STATES };

/** Los motores relacionales que keel-dotnet genera (el eje `engine` del catálogo): los demás, fuera de la frontera. */
export const RELATIONAL_ENGINES = SUPPORTED_DATABASES.filter((database) => database !== 'mongodb');

/** Las redes de keel-dotnet que EJECUTAN algo. */
export const NETS = {
  'cs-check':
    'npm run cs-check — restaura, compila sin warnings y prueba la solución de todas las fixtures (las pruebas EMITIDAS incluidas), comprueba licencias, genera el baseline con dotnet ef y ARRANCA el servidor contra PostgreSQL (con --database=mysql, contra MySQL)',
  'db-check':
    'npm run db-check [-- --database=postgresql|mysql] — los ADAPTADORES contra PostgreSQL y MySQL reales: sondas xUnit generadas desde el modelo (ida y vuelta, fila en crudo, versión, unicidad también condicionada, cota, página y borrado), el esquema contra el catálogo del motor, y los almacenes del generador (outbox, procesados, idempotencia, reclamos, rescate, reconciliación, purgas)',
  'doc-check':
    'npm run doc-check — la persistencia DOCUMENTAL contra un MongoDB real en replica set: el documento crudo contra el contrato, índices vivos, versión, unicidad, la carrera de dos transacciones, la auditoría y los almacenes del generador sobre colecciones',
  'harness-check':
    'npm run harness-check [-- --database=mysql] — el arnés contra la infra/ real: flujos sonda caja negra, cada código de score-scenarios.sh y el baseline de dotnet ef verificado y falsado',
  'doc-harness-check':
    'npm run doc-harness-check — el arnés documental contra la infra/ real: MongoEval, reset, rescate, reconciliación, puntuación e índices vivos con export-indexes.sh',
  'broker-check':
    'npm run broker-check [-- --broker=rabbitmq|kafka|snssqs] — la mensajería contra RabbitMQ, Kafka y LocalStack reales: dispatcher y listener, el relay con el broker caído y los helpers del arnés',
  'telemetry-check':
    'npm run telemetry-check — la telemetría con la app ARRANCADA contra PostgreSQL y MySQL y un colector OTLP falso: series, exemplar, runtime, el pool de Npgsql y el de MySqlConnector, la traza, los logs y el puerto de gestión',
  'deploy-check':
    'npm run deploy-check — deploy/ entero con su up.sh (la app en contenedor, el colector y el backend) y las preguntas al backend que comparten los tres generadores',
  ninguna: 'nadie lo ejecuta'
};

export { SUPPORTED_DATABASES };

export const MECHANISMS = {
  'timer-purge': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [
          'file:src/NotificationMailer.Infrastructure/Timers/OutboxEventPurgeTimer.cs',
          'src/NotificationMailer.Infrastructure/Timers/OutboxEventPurgeTimer.cs::IRecurringTimerHandler',
          'file:src/NotificationMailer.Infrastructure/Timers/TimerStore.cs'
        ],
        document: [
          'file:src/NotificationMailerMongo.Infrastructure/Timers/OutboxEventPurgeTimer.cs',
          'src/NotificationMailerMongo.Infrastructure/Timers/OutboxEventPurgeTimer.cs::IRecurringTimerHandler',
          'file:src/NotificationMailerMongo.Infrastructure/Timers/TimerStore.cs'
        ]
      }
    },
    emitter: 'src/scaffold/timer.js (un <Tabla>PurgeTimer por purga, TimerPoller, TimerRegistration) · src/scaffold/purge.js (TablePurges.Tasks ya no las da al reloj)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'notification-mailer: dos réplicas (dos TimerPoller sobre la misma base, cada recurrente envuelto en PurgeTimerCount, que ejecuta la purga de verdad y cuenta sus ticks): una fila por purga (R1), un solo tick ejecutado (RC-1) y el rearme para el siguiente cron (R2), los casos de la sonda de keel-spring. Falsado con timer-every-replica, que asegura el recurrente con un entity_id nuevo (cada réplica, su fila) y cae en R1 y RC-1'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'notification-mailer-mongo: los mismos tres casos sobre el TimerStore documental en el replica set. Falsado con timer-every-replica (un _id nuevo por aseguramiento), que cae en R1 y RC-1'
      }
    }
  },
  'timer-schedule': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [
          'src/JobDispatch.Infrastructure/Timers/DispatchJobsScheduleTimer.cs::IRecurringTimerHandler',
          'src/JobDispatch.Infrastructure/Persistence/Repositories/JobRepository.cs::SweepPass.Claimed(candidates.Count',
          'file:src/JobDispatch.Application/Support/SweepPass.cs'
        ],
        document: [
          'src/JobDispatchMongo.Infrastructure/Timers/DispatchJobsScheduleTimer.cs::IRecurringTimerHandler',
          'src/JobDispatchMongo.Infrastructure/Persistence/Repositories/JobRepository.cs::SweepPass.Claimed(claimed.Count',
          'file:src/JobDispatchMongo.Application/Support/SweepPass.cs'
        ]
      }
    },
    emitter: 'src/scaffold/timer.js (un <Operación>ScheduleTimer por schedule, SweepPass) · src/scaffold/scheduling.js (el scheduler ya no da sus tareas al reloj) · src/scaffold/claim.js · src/scaffold/reconciliation-claim.js · src/scaffold/document-stores.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'job-dispatch: el <Operación>ScheduleTimer drena con el reclamo real contra el motor (DR-1 a DR-3), falsado con drain-no-signal (DR-1) y drain-no-budget (DR-3); notification-mailer: dos réplicas aseguran y sondean el schedule y cada tick lo ejecuta una (R1, RC-1, R2), falsado con timer-every-replica. Los casos de keel-spring'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'job-dispatch-mongo y notification-mailer-mongo: los mismos casos sobre el TimerStore documental y el FindOneAndUpdate del reclamo, con los mismos sabotajes'
      }
    }
  },
  'timer-relay': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['public sealed class OutboxWakeup', 'transactions.AfterCommit(wakeup.Notify);', 'public long NextRun(bool full, long retryAtMs, long passStartMs)'],
        document: ['public sealed class OutboxWakeup', 'transactions.AfterCommit(wakeup.Notify);', 'public long NextRun(bool full, long retryAtMs, long passStartMs)']
      }
    },
    emitter: 'src/scaffold/messaging-stores.js (OutboxRelay por réplica y OutboxWakeup) · src/scaffold/messaging.js (el puente avisa tras el commit) · src/scaffold/document-stores.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'notification-mailer: el OutboxRelay emitido arrancado con el sondeo de respaldo a 600 s y el puente emitido escribiendo la fila en su transacción (RW-1 a RW-3, scripts/lib/relay-wake-probes.js). Falsado: relay-no-wake cae en RW-1 y relay-no-retry en RW-3. Los casos de keel-spring'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'notification-mailer-mongo: los mismos tres casos sobre el relay documental, con los mismos sabotajes'
      }
    }
  },
  'timer-telemetry': {
    parity: {
      pair: 'notification-mailer',
      // Las series solo existen con telemetría: sin el stack, ninguna rama tendría marcadores.
      stack: { telemetry: 'otel' },
      markers: {
        relational: ['Observed(timer.Kind, () => recurring.Tick(cancellationToken))', 'Observations.TimerLag', 'LagMsSql'],
        document: ['Observed(timer.Kind, () => recurring.Tick(cancellationToken))', 'Observations.TimerLag', '{ "lagMs", new BsonDocument("$subtract", new BsonArray { "$$NOW", "$oldest" }) }']
      }
    },
    emitter: 'src/scaffold/timer.js (TimerPoller: Observed y RegisterGauges; LagMs en los dos TimerStore) · src/scaffold/telemetry.js (TimerLag, TimerParked y el gauge que no tumba el scrape) · src/scaffold/observability-assets.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'job-dispatch: TEL-12 con la app arrancada en develop y el sueño máximo a 10 min: la purga de keel_timer vencida por SQL hace 120 s publica ese retraso, y al rearrancar la primera pasada deja keel_timer_tick_seconds con kind y desenlace. db-check (TL1, verification-codes) ejecuta la consulta del retraso contra los dos motores, y la prueba emitida TelemetryTests (cs-check --fixtures) exige las series del panel y que un gauge que falla no tumbe el scrape. Falsado: timer-kind (telemetry-check) cae en TEL-12 en los dos motores; tl-lag (db-check) en TL-1; dl-no-lease arrastra TL-1, ya declarado'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo: TL1 ejecuta la agregación del retraso ($match del reclamo, $min de due_at y $$NOW) contra el replica set; el disparo observado es el mismo TimerPoller que mide la rama relacional. Falsado: tl-lag (la resta invertida) cae en TL-1, y dl-no-lease en DL-5, DL-6, DL-7 y TL-1'
      }
    }
  },
  deadline: {
    parity: {
      pair: 'verification-codes',
      markers: {
        relational: [
          'src/VerificationCodes.Infrastructure/Persistence/Repositories/VerificationCodeRepository.cs::await timers.Arm(TimerKinds.',
          'src/VerificationCodes.Infrastructure/Persistence/Repositories/VerificationCodeRepository.cs::previousState = row.Status;',
          'src/VerificationCodes.Domain/Aggregate/VerificationCode.cs::IssuedAt + deadlines.VerificationCodePending <= now'
        ],
        document: [
          'src/VerificationCodesMongo.Infrastructure/Persistence/Repositories/VerificationCodeRepository.cs::await timers.Arm(TimerKinds.',
          'src/VerificationCodesMongo.Infrastructure/Persistence/Repositories/VerificationCodeRepository.cs::Project(new BsonDocument("status", 1))',
          'src/VerificationCodesMongo.Domain/Aggregate/VerificationCode.cs::IssuedAt + deadlines.VerificationCodePending <= now'
        ]
      }
    },
    emitter: 'src/scaffold/timer.js (lateGuardBlock, relationalArming, documentArming) · src/scaffold/entities.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'verification-codes (db-check --only=verification-codes): DL-1 a DL-3 contra el método de transición del dominio emitido (la hora y los plazos por argumento) y DL-4 contra el adaptador de EF Core en una transacción que confirma y otra que revierte. Falsado con dl-boundary y dl-no-guard (caen en DL-2) y dl-outside-tx (el armado con un contexto propio: cae DL-4). dl-wrong-field no tiene sujeto en esta fixture (una sola marca de tiempo). Medido el 2026-11-08: db-check 6/6 en PostgreSQL (19 sondas) y en MySQL (20), y cada sabotaje en exactamente sus casos'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo (doc-check --only=verification-codes-mongo): los mismos casos, con el estado previo leído en la sesión de la transacción del caso de uso y el armado en ella, sobre un replica set real. Falsado con dl-boundary, dl-no-guard y dl-outside-tx (el armado sin la sesión escribe fuera de la transacción y DL-4 lo ve). Medido el 2026-11-08: doc-check 6/6 (17 sondas), y cada sabotaje en exactamente sus casos'
      }
    }
  },
  timer: {
    parity: {
      pair: 'verification-codes',
      markers: {
        relational: [
          'file:src/VerificationCodes.Infrastructure/Timers/TimerStore.cs',
          'src/VerificationCodes.Infrastructure/Timers/TimerStore.cs::FOR UPDATE SKIP LOCKED',
          'file:src/VerificationCodes.Infrastructure/Persistence/Rows/KeelTimerRow.cs',
          'src/VerificationCodes.Infrastructure/Persistence/Rows/KeelTimerRow.cs::row.ToTable("keel_timer")'
        ],
        document: [
          'file:src/VerificationCodesMongo.Infrastructure/Timers/TimerStore.cs',
          'src/VerificationCodesMongo.Infrastructure/Timers/TimerStore.cs::FindOneAndUpdateAsync(',
          'src/VerificationCodesMongo.Infrastructure/Timers/TimerStore.cs::$NOW'
        ]
      }
    },
    emitter: 'src/scaffold/timer.js (TimerStore relacional y documental, TimerPoller, KeelTimerPurge, un handler por plazo, TimerRegistration, KeelTimerRow)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'verification-codes: las sentencias de keel-core tal cual (test/deadlines.test.js comprueba que cada una está en TimerStore.cs), ejecutadas sobre la conexión y la transacción del DbContext con los marcadores traducidos a los del driver; DL-5 a DL-10 y el recurrente de la purga (R1) contra el motor, con el sondeador emitido. Falsado con dl-no-lease (cae en DL-6 y DL-7) y dl-no-revalidate (DL-8 y DL-9). dl-app-clock no tiene sujeto: la instancia y la base comparten reloj en la máquina de la red. Medido el 2026-11-08: db-check 6/6 en PostgreSQL (19 sondas) y en MySQL (20), y cada sabotaje en exactamente sus casos'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo: FindOneAndUpdate de uno en uno con $NOW, el _id aplanado y entity_id/claim_token como texto, la hora de la base de un $documents sin la sesión. Falsado con dl-no-lease (cae en DL-5, DL-6 y DL-7, como en keel-spring y keel-nest) y dl-no-revalidate (DL-8 y DL-9). El índice de due_at lo pide storeDocumentIndexes de keel-core. Medido el 2026-11-08: doc-check 6/6 (17 sondas), y cada sabotaje en exactamente sus casos'
      }
    }
  },
  'runtime-panel': {
    parity: {
      skip: 'la telemetría es una elección de STACK (telemetry: otel) y el par se genera sin ella; el panel y sus series los comparan con keel-spring test/observability-assets.test.js y la prueba emitida TelemetryTests, generando con la opción',
      test: 'test/observability-assets.test.js'
    },
    emitter: 'src/scaffold/observability-assets.js (los neutrales de keel-core/gen/observability-assets.js con DOTNET_RUNTIME) · las series en src/scaffold/telemetry.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'la fila de runtime de .NET (heap gestionado contra TotalAvailableMemoryBytes, pausas de GC, cola del thread pool) y el pool de Npgsql leído de su Meter (keel_db_pool_*). La prueba emitida TelemetryTests exige en cs-check que el scrape publique toda serie del panel y de las alertas, y que el pool salga de los instrumentos que publica Npgsql 10.0.3, medidos con un MeterListener: db.client.connection.count por estado, .max y db.client.connection.npgsql.pending_requests (sabotaje telemetry-pool: con el nombre sin npgsql la saturación salía siempre a 0). En MySQL, el de MySqlConnector 2.6.2, con OTROS nombres (medidos igual): db.client.connections.usage por state (incrementos, no observable), .max y .pending_requests; su sabotaje es telemetry-pool-mysql. telemetry-check, con la app arrancada contra PostgreSQL y contra MySQL: el pool con el tamaño configurado y sus conexiones de vuelta como libres; falsado leyendo un instrumento que no existe (cae TEL-7 y solo él, en los dos motores). deploy-check: las series llegan al backend y el panel y las alertas entran'
      },
      document: {
        state: 'degradado',
        why:
          'MongoDB.Driver no publica sus contadores de pool sin suscribirse a sus eventos de conexión, así que keel-dotnet, como keel-nest, no publica serie de pool en el modelo documental: el panel no trae esa celda ni la alerta de saturación (keel-spring sí, con mongodb_driver_pool_*). Sin serie, ni fila ni alerta: una consulta sobre una serie que nadie publica dejaría el panel vacío y la alerta muda'
      }
    }
  },
  'outbox-relay': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [
          'src/NotificationMailer.Infrastructure/Messaging/Outbox/OutboxRelayStore.cs::FOR UPDATE SKIP LOCKED',
          'file:src/NotificationMailer.Infrastructure/Persistence/Rows/OutboxEventRow.cs'
        ],
        document: [
          'src/NotificationMailerMongo.Infrastructure/Messaging/Outbox/OutboxRelayStore.cs::FindOneAndUpdateAsync',
          'src/NotificationMailerMongo.Infrastructure/Messaging/Outbox/OutboxRelayStore.cs::claimed_at'
        ]
      }
    },
    emitter: 'src/scaffold/messaging-stores.js (sobre OUTBOX_EVENT y OUTBOX_RELAY de keel-core/gen/messaging-stores.js) · document-stores.js en la rama documental · el puente de messaging.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'la tabla outbox_event es la de keel-spring (schema-parity) y los parámetros del relay, los de keel-core. db-check: el puente escribe la fila en la transacción del cambio (y nada si revierte), el reclamo en orden y con su lote, el lease, SKIP LOCKED sin esperar a la fila retenida por otra transacción, el backoff, la rendición y su cuenta, y la purga por lotes sin tocar lo pendiente. Falsado con --sabotage=lease (el lease en el pasado), skip-locked y purge (el corte por created_at), cada uno cazado por su sonda. broker-check lo ejecuta además contra los tres brokers reales con el broker caído'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'el reclamo con FindOneAndUpdate en orden de llegada, la marca claimed_at que caduca, dos réplicas sin repetir, backoff y rendición, el puente en la sesión del cambio y la purga por lotes. Falsado con outbox-order (medido con el índice de pendientes RETIRADO: con él el sabotaje salía verde), outbox-mark, bridge-session, purge-batch y purge-column (12c)'
      }
    }
  },
  'idempotency-request': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [
          'file:src/NotificationMailer.Infrastructure/Persistence/Rows/IdempotencyRecordRow.cs',
          'src/NotificationMailer.Infrastructure/Persistence/IdempotencyStore.cs::IdempotencyConflictException'
        ],
        document: [
          'src/NotificationMailerMongo.Infrastructure/Persistence/IdempotencyStore.cs::Records.InsertOneAsync(',
          'src/NotificationMailerMongo.Infrastructure/Persistence/IdempotencyStore.cs::IdempotencyConflictException'
        ]
      }
    },
    emitter: 'src/scaffold/request-idempotency.js (sobre IDEMPOTENCY_RECORD de keel-core/gen/request-idempotency.js) · document-stores.js en la rama documental',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'idempotency_record es la tabla de keel-spring (schema-parity). db-check: guardar y encontrar, el ámbito en la clave, la clave repetida y la CARRERA de dos transacciones como su conflicto con su code, la caducada sustituible, el rollback con el comando y la purga de las caducadas por lotes. Falsado con --sabotage=idempotency (el traductor no reconoce la PK): caen exactamente las dos del conflicto. Lo que no ejecuta ninguna red: el USO en el handler, que escribe el agente'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'el _id subdocumento {operation_scope, idempotency_key} EN ESE ORDEN, en la sesión del caso de uso, con las mismas sondas que la rama relacional (solo usan la API) más el documento crudo. Falsado con key-order: find y save siguen casando entre sí, solo lo caza el documento crudo contra el contrato'
      }
    }
  },
  'idempotency-consume': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['src/NotificationMailer.Infrastructure/Messaging/Idempotency/IdempotencyGuard.cs::ProcessedEventRow'],
        document: ['src/NotificationMailerMongo.Infrastructure/Messaging/Idempotency/IdempotencyGuard.cs::Processed.InsertOneAsync(']
      }
    },
    emitter: 'src/scaffold/messaging-stores.js (IdempotencyGuard, sobre PROCESSED_EVENT de keel-core/gen/messaging-stores.js) · document-stores.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'processed_event es la tabla de keel-spring; db-check: la primera entrega marca, la repetida se reconoce, dos entregas a la vez gana una y la purga por lotes. Falsado con --sabotage=guard (la violación de unicidad confundida con otra): cae la carrera. broker-check lo ejecuta con la reentrega real de los tres brokers'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'el mismo registro con su _id subdocumento y las mismas sondas que la rama relacional. Falsado con guard (el duplicado no se reconoce): cae la repetición'
      }
    }
  },
  'reconciliation-claim': {
    parity: {
      skip: 'su sujeto NO es un par byte a byte sino dos diseños distintos (stock-reservation y catalog-extended relacionales, asset-vault documental), igual que en keel-spring y keel-nest; las dos ramas las EJECUTAN db-check y doc-check, y la forma la fija este test',
      test: 'test/reconciliation.test.js'
    },
    emitter: 'src/scaffold/reconciliation-claim.js (sobre RECONCILIATION_CLAIM de keel-core/gen/reconciliation-stores.js) · document-stores.js en la rama documental',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'la marca en reconciliation_claim con UNA sentencia INSERT … ON CONFLICT DO UPDATE … WHERE (en PostgreSQL un error aborta la transacción), la lectura que excluye los candidatos de marca viva, el umbral, la caducidad de la marca y la purga. Falsado con reconciliation-expiry, -threshold y -head, cada uno cazado por su sonda (11c)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'upsert sobre la marca caducada y candidatos que excluyen los retenidos, en asset-vault. Falsado con reconciliation-held, -threshold y -expiry (12c)'
      }
    }
  },
  'sweep-claim-queue': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [
          'src/JobDispatch.Infrastructure/Persistence/Repositories/JobRepository.cs::ClaimForDispatchJobsRunning',
          'src/JobDispatch.Infrastructure/Persistence/Repositories/JobRepository.cs::SKIP LOCKED'
        ],
        document: [
          'src/JobDispatchMongo.Infrastructure/Persistence/Repositories/JobRepository.cs::ClaimForDispatchJobsRunning',
          'src/JobDispatchMongo.Infrastructure/Persistence/Repositories/JobRepository.cs::FindOneAndUpdate'
        ]
      }
    },
    emitter: 'src/scaffold/claim.js (sobre operation.claim[], claimOrderField y sweepConfig de keel-core/gen) · document-stores.js en la rama documental',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'la cola (orden, lote, destino, reloj estampado y la pasada siguiente), dos réplicas a la vez sin repetir, SKIP LOCKED con otra transacción reteniendo una fila y la negativa a correr dentro de otra transacción (RequireOwnTransaction). Falsado con --sabotage=claim-skip-locked: cae solo la sonda de SKIP LOCKED (10c)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'FindOneAndUpdate en orden y con lote, sin repetir entre dos réplicas. Falsado con claim-state y claim-order; el del orden era una mutación equivalente mientras los instantes de las muestras crecían como el _id (UUIDv7), y ahora se siembran al revés de la inserción'
      }
    }
  },
  'sweep-claim-rescue': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [
          'src/JobDispatch.Infrastructure/Persistence/Repositories/JobRepository.cs::ClaimForStalledDispatchJobsDone',
          'src/JobDispatch.Infrastructure/Persistence/Repositories/JobRepository.cs::staleBefore'
        ],
        document: [
          'src/JobDispatchMongo.Infrastructure/Persistence/Repositories/JobRepository.cs::ClaimForStalledDispatchJobsDone',
          'src/JobDispatchMongo.Infrastructure/Persistence/Repositories/JobRepository.cs::staleBefore'
        ]
      }
    },
    emitter: 'src/scaffold/claim.js (claim.stalled de keel-core/gen/model.js) · el plazo desde service.parameters (src/scaffold/service-parameters.js) o sweep.<x>.stalled-after-seconds',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'solo lo abandonado, arrienda sin cambiar el estado, el fresco intacto y lo renovado no se repite. Falsado con --sabotage=claim-stale (el rescate sin cota temporal): caen solo las dos del rescate (10c)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'las mismas preguntas sobre la marca del documento. Falsado con claim-stale (12c)'
      }
    }
  },
  'guard-claim': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [
          'src/NotificationMailer.Infrastructure/Persistence/Repositories/NotificationRepository.cs::ClaimForSendAcceptedNotification',
          'src/NotificationMailer.Infrastructure/Persistence/Repositories/NotificationRepository.cs::CreateAsyncScope'
        ],
        document: [
          'src/NotificationMailerMongo.Infrastructure/Persistence/Repositories/NotificationRepository.cs::ClaimForSendAcceptedNotification',
          'src/NotificationMailerMongo.Infrastructure/Persistence/Repositories/NotificationRepository.cs::FindOneAndUpdate'
        ]
      }
    },
    emitter: 'src/scaffold/claim.js (ClaimFor<Op>, sobre operation.guardClaim de keel-core/gen) · document-stores.js · mail.js (la guarda del envío)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'el UPDATE condicional en un ámbito y una transacción PROPIOS: de dos a la vez gana una, y la marca existe para los demás durante el efecto externo. Falsado con --sabotage=send-guard (la guarda escribe en la transacción del caso de uso): cae la carrera (12e-b)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'FindOneAndUpdate sin la sesión del caso de uso. Falsado con send-guard (la marca en la sesión, que se deshace con ella)'
      }
    }
  },
  'harness-db-probes': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [
          'tests/JobDispatch.IntegrationTests/Support/FlowTest.cs::protected static void StallInFlight(',
          'tests/JobDispatch.IntegrationTests/Support/FlowTest.cs::protected static void PutInFlight(',
          'tests/JobDispatch.IntegrationTests/Support/FlowTest.cs::protected static int InFlightWithoutClock(',
          'tests/JobDispatch.IntegrationTests/Support/FlowTest.cs::UPDATE jobs SET'
        ],
        document: [
          'tests/JobDispatchMongo.IntegrationTests/Support/FlowTest.cs::protected static void StallInFlight(',
          'tests/JobDispatchMongo.IntegrationTests/Support/FlowTest.cs::protected static void PutInFlight(',
          'tests/JobDispatchMongo.IntegrationTests/Support/FlowTest.cs::protected static int InFlightWithoutClock(',
          'tests/JobDispatchMongo.IntegrationTests/Support/Harness.cs::public static string MongoEval('
        ]
      }
    },
    emitter: 'src/scaffold/integration-tests.js (StallInFlight, PutInFlight, InFlightWithoutClock, sobre rescueProbes de keel-core/gen) · document-harness.js · messaging-harness.js (AbandonOutboxEvent)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'db-check ejecuta las sentencias de StallInFlight, PutInFlight e InFlightWithoutClock TAL COMO LAS EMITE el arnés (el diccionario Rescues de Support/FlowTest.cs, leído del texto emitido) contra el motor, y exige que el reclamo generado rescate la fila atascada y deje la fresca. Falsado con harness-stall (StallInFlight atasca todas menos la pedida) y harness-missing-clock (InFlightWithoutClock cuenta las que sí tienen reloj): cae solo la sonda del rescate de job-dispatch y job-dispatch-cycles'
      },
      document: {
        state: 'verificado',
        net: 'doc-harness-check',
        falsified: true,
        why: 'MongoEval, el reset y los ayudantes del rescate y de la reconciliación contra la infra/ real, puntuados por score-scenarios.sh. Falsado con print (cae el humo: score sale con 2), put-clock y missing (12d)'
      }
    }
  },
  'schema-baseline': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['file:infra/export-schema.sh', 'file:infra/verify-baseline.sh', 'file:.config/dotnet-tools.json'],
        document: ['file:infra/export-indexes.sh', 'file:src/NotificationMailerMongo.Infrastructure/Persistence/DocumentIndexes.cs']
      }
    },
    emitter: 'src/scaffold/schema-baseline.js (infra/export-schema.sh, infra/verify-baseline.sh y la herramienta local dotnet-ef) · document-persistence.js en la rama documental',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'harness-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'cs-check genera el baseline con dotnet ef y arranca contra él; harness-check lo exporta, lo aplica y lo verifica. Falsado en sus dos ramas: una migración a la que le falta un índice y una cota cambiada sin migración ponen verify-baseline.sh en rojo (7c)'
      },
      document: {
        state: 'verificado',
        net: 'doc-harness-check',
        falsified: true,
        why: 'export-indexes.sh exporta los índices VIVOS y cada uno es el del contrato (keel-core/gen/document.js), sin que falte ni sobre ninguno. Falsado con --sabotage=index (un índice de menos)'
      }
    }
  },
  'transient-write-conflict': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [
          'src/NotificationMailer.Infrastructure/Persistence/PersistenceErrors.cs::PostgresErrorCodes.DeadlockDetected',
          'src/NotificationMailer.Infrastructure/Persistence/PersistenceTransactions.cs::WriteConflictAttempts'
        ],
        document: [
          'src/NotificationMailerMongo.Infrastructure/Persistence/PersistenceErrors.cs::TransientTransactionError',
          'src/NotificationMailerMongo.Infrastructure/Persistence/PersistenceTransactions.cs::WriteConflictAttempts'
        ]
      }
    },
    emitter: 'src/scaffold/persistence-runtime.js (PersistenceTransactions e IsTransientWriteConflict) · document-persistence.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'db-check, en los 12 sujetos: dos ámbitos con su PersistenceTransactions bloquean dos filas en orden inverso, el motor aborta a uno (40P01) y la transacción lo repite ENTERA hasta que las dos terminan (tres intentos); y un interbloqueo que agota sus intentos sale como el 409 de concurrencia, no como un 500. Falsado con --sabotage=deadlock (el clasificador sin el 40P01) y retry (el bucle sin repetir): caen exactamente esas dos sondas'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'la carrera de dos transacciones: el clasificador del conflicto (la etiqueta TransientTransactionError y el código 112) y el 409 tras los reintentos. Falsado con transient; la primera versión quitaba solo la etiqueta y salía VERDE (el código 112 dice lo mismo: mutación equivalente), ahora quita las dos vías'
      }
    }
  },
  'document-indexes': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [],
        document: [
          'file:src/NotificationMailerMongo.Infrastructure/Persistence/DocumentIndexes.cs',
          'CreateIndexModel<BsonDocument>',
          'file:infra/export-indexes.sh'
        ]
      }
    },
    emitter: 'src/scaffold/document-persistence.js (DocumentIndexes.cs, sobre documentIndexes de keel-core/gen/document.js)',
    coverage: {
      relational: { state: 'no-aplica', why: 'en relacional los índices los declara el mapeo fluente de EF y los crea el esquema (migraciones)' },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'los índices VIVOS contra keel-core/gen/document.js: nombre, claves en orden, unicidad y filtro parcial, ninguno de más, y crearlos dos veces no falla. Falsado con partial (el literal del diseño en el filtro parcial en vez de la constante almacenada)'
      }
    }
  },
  'partial-unique-index': {
    emitter: 'src/scaffold/persistence.js (HasFilter con el nombre del índice, sobre partialIndexSpecs de keel-core/gen/relational.js)',
    coverage: {
      postgresql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          'índice parcial (HasFilter). db-check pregunta al motor el predicado, contra el DISEÑO (partialIndexSpecs de keel-core) y no contra el mapeo emitido, que se daba la razón a sí mismo, y el invariante: la misma clave en el estado condicionado choca con el error del diseño. Falsado con partial-literal (el literal del diseño en minúsculas, el tropiezo de keel-nest): caen exactamente el predicado del catálogo y la sonda de la unicidad condicionada de notification-mailer'
      },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          'MySQL no tiene índices parciales: la columna GENERADA <índice>_flag (CASE WHEN <predicado> THEN 1 END, STORED, como propiedad sombra de EF) al final del índice único, la forma de keel-spring y keel-nest (schema-parity lo compara con el partial-indexes.sql de keel-spring). db-check lee de information_schema la expresión de la columna contra la constante ALMACENADA del diseño y que es la última columna del índice, y ejecuta el invariante. Falsado con discriminator (el índice sin la columna: caen la unicidad del diseño y el catálogo) y partial-literal (el literal en minúsculas: cae el catálogo; la sonda NO, porque la collation por defecto compara sin mayúsculas, lo mismo que midió keel-nest)'
      }
    }
  },
  'unique-collation': {
    emitter: 'src/scaffold/persistence.js',
    coverage: {
      postgresql: { state: 'no-aplica', why: 'PostgreSQL compara el texto distinguiendo mayúsculas: no hay collation que forzar' },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          'utf8mb4_0900_bin en cada columna única de texto (caseSensitiveCollationFor de keel-core, por UseCollation): la collation por defecto pliega mayúsculas y una unicidad rechazaría acme-1 por ACME-1. db-check lee collation_name de information_schema contra el DISEÑO (no contra el mapeo emitido). Falsado con collation (sin UseCollation): cae el catálogo de product-catalog. El comportamiento (las dos claves conviven) no lo ejecuta ninguna sonda: el patrón de los campos de las fixtures no admite minúsculas'
      }
    }
  },
  'claim-dialect': {
    emitter: 'src/scaffold/claim.js y messaging-stores.js (FOR UPDATE SKIP LOCKED en SQL crudo)',
    coverage: {
      postgresql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why: 'FOR UPDATE SKIP LOCKED: la fila bloqueada por otra transacción se salta sin esperar, en el reclamo de barrido y en el del outbox. Falsado con skip-locked y claim-skip-locked: el reclamo espera a la fila retenida hasta el tope'
      },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          'FOR UPDATE SKIP LOCKED en READ COMMITTED (PersistenceTransactions.ClaimIsolation, needsReadCommitted de keel-core): en el REPEATABLE READ por defecto la lectura con bloqueo toma los huecos entre claves y un INSERT puede esperar al lock wait timeout. db-check mira la causa en performance_schema.data_locks (solo bloqueos REC_NOT_GAP) y que la fila retenida se salte sin esperar, en el barrido y en el outbox. Falsado con read-committed, claim-skip-locked y skip-locked. Medido además: con el orden resuelto por filesort (varios estados de partida, o sin índice que dé el orden) InnoDB bloquea TODAS las filas que examina y no solo las del LIMIT, así que dos réplicas a la vez pueden llevarse menos que dos lotes; no se repite ninguna y la pasada siguiente recoge el resto (el mismo SQL en keel-spring y keel-nest)'
      }
    }
  },
  'harness-sql-literals': {
    emitter: 'src/scaffold/integration-tests.js (staleTimestamp, nowTimestamp y uuidLiteral de DATABASES en keel-core/gen/infra-catalog.js)',
    coverage: {
      postgresql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why: "TIMESTAMP '1970-01-01 00:00:00' y el uuid entre comillas CASAN: la fila atascada por la sentencia del arnés emitido, con el id pegado por su IdLiteral emitido, la rescata el reclamo generado. Falsado con stale-literal (el reloj rancio es CURRENT_TIMESTAMP) y uuid-literal (el id sin comillas): cae solo la sonda del rescate"
      },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          "datetime(6) y UUID_TO_BIN('…') sobre el binary(16): la fila atascada por la sentencia del arnés emitido, con su IdLiteral emitido, la rescata el reclamo generado, y el id en la fila son los bytes de UUID_TO_BIN (GuidFormat=Binary16, fijado en el registro). Falsado con uuid-literal (el id como texto: no casa con ninguna fila ni falla), stale-literal (cae la sonda del rescate) y guid-format (el orden de bytes de .NET: la ida y vuelta sigue bien y cae la sonda del id en la fila)"
      }
    }
  },
  'telemetry-store-spans': {
    parity: {
      skip: 'la telemetría es una elección de STACK (telemetry: otel) y el par se genera sin ella; lo que hay que ver es que el proveedor solo escucha el origen keel (degradado), y lo fija test/telemetry.test.js generando con la opción',
      test: 'test/telemetry.test.js'
    },
    emitter: 'src/scaffold/telemetry.js (los spans que abre el código generado: caso de uso, HTTP de entrada y salida, mensajería, caché, storage y correo)',
    coverage: {
      relational: {
        state: 'degradado',
        why:
          'keel-spring cuelga de cada caso de uso los spans de JDBC (datasource-micrometer); keel-dotnet no escucha los de Npgsql: el proveedor solo atiende el origen keel. Npgsql ya publica su ActivitySource, pero escucharlo sin más convertiría cada pasada del relay, del reloj y de las purgas en una traza raíz por segundo, y falta el filtro anti-ruido de keel-spring (solo la sentencia con un padre del servicio). La traza llega hasta el span del caso de uso, con su duración y su desenlace, y ahí se para. El eje de telemetría del plan (las series y sus etiquetas, que consultan el panel y las alertas) no depende de esto. Salida: AddSource("Npgsql") con un procesador que descarte la raíz, y medirlo en telemetry-check'
      },
      document: {
        state: 'degradado',
        why:
          'lo mismo con MongoDB.Driver (keel-spring: MongoObservationCommandListener) y con StackExchange.Redis (su instrumentación de OpenTelemetry sigue en beta): sin span del comando, la traza se para en el caso de uso. Salida: el suscriptor de eventos del driver de MongoDB con el mismo filtro anti-ruido'
      }
    }
  },
  'folded-text': {
    parity: {
      skip: 'ningún par declara `compare` —meterlo en uno movería la clave natural que miden db-check y doc-check—, así que el texto lo fija un test sobre catalog-extended (la sombra y la nota del filtro con la grafía de C#) y lo EJECUTAN db-check sobre catalog-extended y doc-check sobre la derivada job-dispatch-mongo-compare',
      test: 'test/persistence.test.js'
    },
    emitter: 'src/scaffold/persistence.js (la columna sombra y TextFold) · repositories.js y document-repositories.js (la sombra estampada al guardar)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'catalog-extended: Category.slug (compare: ignore-case, clave natural sobre slug_normalized) en MAYÚSCULAS es la MISMA clave → el error del diseño; y la sombra del filtro de Product.name (ignore-case-accents) guarda el valor plegado por TextFold y no lleva unicidad (el mismo nombre en mayúsculas convive). Falsado con --sabotage=fold (FoldCase no pliega: cae solo la de la clave) y fold-accents (no quita los acentos: cae solo la del filtro)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'la derivada job-dispatch-mongo-compare (reference con compare: ignore-case-accents en la clave natural): el documento guarda en reference_normalized el valor plegado, y la misma clave en mayúsculas y sin tildes es la MISMA para el índice único → el error del diseño. Falsado con --sabotage=fold-accents: cae esa sonda y solo esa. La sombra de un FILTRO sobre documentos no la declara ninguna fixture documental'
      }
    }
  },
  'persistence-adapter': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: ['src/JobDispatch.Infrastructure/Persistence/Rows/JobRow.cs::IEntityTypeConfiguration<JobRow>', 'class JobRepository'],
        document: ['src/JobDispatchMongo.Infrastructure/Persistence/Repositories/JobRepository.cs::IMongoCollection<BsonDocument>', 'class JobRepository']
      }
    },
    emitter: 'src/scaffold/persistence.js · repositories.js · persistence-runtime.js · document-persistence.js · document-repositories.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'db-check sobre 12 sujetos: el esquema contra el catálogo del motor sin ningún nombre puesto por EF, ida y vuelta del agregado entero comparada con el cable, la fila en crudo (el enum por su constante), la versión obsoleta → 409, la clave natural y la condicionada → su error, la cota que rechaza el motor (22001), página y borrado del grafo. Falsado con version, enum, constraint e index, cada uno cazado por su comprobación (6c); después id-batch, created-by, credential y replica-* en sus mecanismos'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'el documento CRUDO contra documentShape a todo nivel (cada clave con su tipo BSON y ninguna de más), ida y vuelta, versión, clave natural e índice condicionado, la auditoría, página con orden por la ruta del espejo. Falsado con diez sabotajes que compilan (decimal y uuid como texto —la ida y vuelta sigue en verde: solo lo ve el documento crudo—, la versión fuera del filtro, el traductor, created_at, el enum, el día en otra zona…) (12b)'
      }
    }
  },
  'conditional-write': {
    parity: {
      skip: 'ningún par declara api.concurrency (catalog-extended la declara sobre updateProduct, pero no tiene gemela documental); el texto lo fijan test/uncovered-branches.test.js y test/conditional-writes.test.js sobre las variantes de keel-core/test/helpers/conditional-write-designs.js',
      test: 'test/conditional-writes.test.js'
    },
    emitter: 'src/scaffold/conditional-writes.js (Versioned, las excepciones, ConditionalRequests, LoadExpecting, el gate y las pruebas emitidas) · endpoints.js · services.js · repositories.js y document-repositories.js · cache.js · security.js (CORS)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'catalog-conditional (catalog-extended con api.concurrency: required sobre updateProduct y retireProduct, y el borrado deleteProduct): CW-1 a CW-5 y CW-13 contra el adaptador de EF Core en PostgreSQL y MySQL —la carga con la vigente, la otra versión es 412 sin tocar la fila, la esperada nula no compara, Save devuelve la versión nueva que ve la lectura posterior, y otra escritura entre la carga y el guardado sigue siendo el 409 de concurrencia—. Falsado con --only=catalog-conditional: cw-ignore-expected cae en CW-2, cw-stale-version en CW-4 y cw-collapse-409 en CW-5 (y en las sondas previas de la versión obsoleta, que miden el mismo 409), y cw-delete-unversioned en CW-13 (el borrado condicional con la versión cargada, G116). El borde, en cs-check (las variantes catalog-conditional y shop-conditional): CW-6 a CW-11 en las pruebas emitidas, falsadas con cw-no-428 (CW-6), cw-weak-match (CW-7), cw-error-map (CW-8), cw-cors (CW-9) y cw-cache-etag (CW-11); CW-12, el gate EJECUTADO en test/conditional-writes.test.js, falsado con cw-gate. CW-11 no corre contra un Redis real: lo que cambia es el tipo que guarda la caché, y el codec y el adaptador son los que ya mide cache-check'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'catalog-conditional-mongo: CW-1 a CW-5 y CW-13 contra el adaptador de MongoDB.Driver en un replica set real, con las MISMAS sondas que db-check. Falsado con --only=catalog-conditional-mongo: cw-ignore-expected cae en CW-2, cw-stale-version en CW-4 y cw-collapse-409 en CW-5 (y en las sondas previas de la versión obsoleta), y cw-delete-unversioned en CW-13 (G116)'
      }
    }
  },
  'read-scope': {
    parity: {
      skip: 'ningún par byte a byte declara reads (asset-vault, documental, y shop-api, relacional, los declaran desde el incremento 7 de PLAN-DSL-227-LECTURA-ACOTADA.md, pero ninguna tiene gemelo con el otro modelo): los sujetos son los diseños de keel-core/test/helpers/read-scope-designs.js (vault-scoped y vault-scoped-mongo, el mismo diseño salvo el modelo; shop-scoped y conduit-scoped), los MISMOS que miden keel-spring y keel-nest; test/read-scope.test.js fija la forma y la compara con los dos',
      test: 'test/read-scope.test.js'
    },
    emitter: 'src/scaffold/read-scope.js (ReadScope, ReadScopes, Scoped y ReadScopeFilter, LoadScoped y la prueba emitida ReadScopeTests) · finders.js · repositories.js y document-repositories.js · endpoints.js · services.js · cache.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'vault-scoped (el salto Asset.owner → Owner.code como subconsulta de EF, un IN por salto) y shop-scoped (la propiedad sobre la propia fila, forbidden, la carga por la clave de la ruta y un filtro sumado): RS-1 a RS-8 contra el adaptador de EF Core en PostgreSQL y MySQL (scripts/lib/read-scope-probes.js, un [Fact] por caso). Falsado con --sabotage=rs-*: rs-no-filter cae en RS-1, RS-2 y RS-6, rs-count-unscoped en RS-2, rs-get-leak en RS-5, rs-empty-is-all en RS-6, rs-finder-replace en RS-7 (shop-scoped); rs-path en RS-8 (vault-scoped). RS-9 a RS-11 (la clave de caché, ReadScopes desde un principal y el 403 del cable) son la prueba emitida ReadScopeTests, ejecutada por cs-check --fixtures --only=vault-scoped,shop-scoped y falsada con rs-cache-key (RS-9) y la mitad del borde de rs-empty-is-all (RS-10)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'vault-scoped-mongo (el salto resuelve los _id de owners y filtra owner_id con $in) y conduit-scoped (el dueño por Article.author → Profile.subject, not-found y la carga por slug) contra MongoDB.Driver en un replica set real, con las MISMAS sondas que db-check. Falsado con los mismos sabotajes, cada uno en exactamente sus casos (a conduit-scoped, sin listado acotado, solo le tocan rs-get-leak y rs-path). En conduit-scoped doc-check juzga solo los casos RS: las sondas generales no saben de su clave natural de dos referencias ni del conflicto transitorio de Profile (hueco de las sondas, anotado en el plan)'
      }
    }
  },
  'data-lifecycle': {
    parity: {
      skip: 'ninguna fixture declara el ciclo de vida del dato hasta el incremento 6 de PLAN-DSL-228-CICLO-DE-VIDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/data-lifecycle-designs.js (cards-logical y cards-logical-mongo, el mismo diseño salvo el modelo; codes-anonymize y codes-anonymize-mongo; codes-delete y vault-logical-scoped), los MISMOS que miden keel-spring y keel-nest; test/data-lifecycle-parity.test.js fija la forma y la compara con keel-spring (los mismos casos, índices, kind y claves del barrido)',
      test: 'test/data-lifecycle-parity.test.js'
    },
    emitter: 'src/scaffold/data-lifecycle.js (marcas, lecturas vivas, DeleteById que marca, Restore, retención y su recurrente) · repositories.js y document-repositories.js · finders.js · persistence.js y document-persistence.js (la unicidad entre vivas) · claim.js, reconciliation-claim.js y document-stores.js · timer.js · services.js · logging-check.js, persistence-runtime.js y rest-support.js (PD-1 y PD-2)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'cards-logical, codes-anonymize, codes-delete y vault-logical-scoped contra el adaptador de EF Core (scripts/lib/lifecycle-probes.js, un [Fact] por caso): LC-1 a LC-10, RT-1 a RT-4 y PD-2; PD-1 es el gate ejecutado con bash en test/data-lifecycle-parity.test.js. La unicidad entre vivas es el índice parcial en PostgreSQL y la columna generada en MySQL (T2), con el mismo nombre que la de toda la tabla, y la comprobación del catálogo la mira contra keel-core. Medido aquí y no supuesto: EF escribe en el log el fallo de cada sentencia (SaveChangesFailed y CommandError) con la excepción del motor, también cuando la constraint es conocida y su traducción sale bien; en MySQL esa excepción lleva el valor (Duplicate entry), en PostgreSQL no (va en el detalle, que Npgsql no incluye), así que pd-log-value solo cae en MySQL. Falsado en los dos motores, cada sabotaje en exactamente sus casos: lc-no-filter en LC-1 y LC-2, lc-count en LC-2, lc-get-leak en LC-3 y LC-4, lc-unique-all-rows en LC-5 (y en la comprobación del catálogo), lc-restore-window en LC-7, lc-embed-hidden en LC-9, lc-implicit-replace en LC-10, rt-early en RT-1, rt-anonymize-miss en RT-2, rt-every-replica en RT-3 y pd-log-value en PD-2'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'cards-logical-mongo y codes-anonymize-mongo contra MongoDB.Driver en un replica set real, con las MISMAS sondas que la rama relacional; el índice parcial lleva deletedAt: null (T1) y la comprobación de los índices vivos lo mira contra keel-core. Falsado: lc-get-leak en LC-3 y LC-4, lc-unique-all-rows en LC-5 (y en los índices vivos), lc-restore-window en LC-7, rt-early en RT-1, rt-anonymize-miss en RT-2 y rt-every-replica en RT-3. LC-1, LC-2, LC-9 y LC-10 no tienen sujeto documental (ningún diseño derivado lista, embebe ni acota con borrado lógico sobre documentos): su código es el mismo filtro Live/NotDeleted que miden LC-3 y LC-4, pero sin ejecutar, y sus cuatro sabotajes no tienen qué romper. PD-2 no se mide aquí: el driver no escribe en el log, así que no hay excepción del motor que se cuele (la rama de la API la fija test/data-lifecycle-parity.test.js). En cards-logical-mongo doc-check juzga solo los casos LC y RT: la sonda general del conflicto transitorio no ve el 409 en una raíz con clave natural y sin bloqueo optimista, el mismo hueco que conduit-scoped en Profile'
      }
    }
  },
  history: {
    parity: {
      skip: 'ninguna fixture declara el historial hasta el incremento 6 de PLAN-DSL-229-HISTORIAL.md: los sujetos son los diseños derivados de keel-core/test/helpers/history-designs.js (cards-history y cards-history-mongo, el mismo diseño salvo el modelo; cards-history-anonymize y cards-history-anonymize-mongo; vault-history-scoped y vault-history-scoped-mongo), los MISMOS que miden keel-spring y keel-nest; test/history-parity.test.js fija la forma y la compara con los dos (las sentencias, las tablas, los patrones personales, la nota y los casos)',
      test: 'test/history-parity.test.js'
    },
    emitter: 'src/scaffold/history.js (la entrada, el diff, la anonimización, el id monótono y el almacén) · repositories.js y document-repositories.js (Save, DeleteById y la lectura HistoryOf) · data-lifecycle.js (la baja lógica, la restauración y la retención) · persistence.js, persistence-runtime.js y document-persistence.js (las tablas, el índice, el registro y el actor) · services.js, mediator.js y endpoints.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'cards-history (alta, cambio, baja lógica, restauración y purga de lo borrado), cards-history-anonymize y vault-history-scoped (hijas por su id y la lectura acotada) contra el adaptador de EF Core y el almacén por la conexión y la transacción del DbContext con las sentencias de keel-core (scripts/lib/history-probes.js, un [Fact] por caso): HI-1 a HI-10, y el catálogo del motor con las dos tablas, su índice y su FK. T1 medido: la instantánea «antes» sale de la fila rastreada que el Save ya carga, antes de volcar el agregado, sin otra lectura. Falsado en los dos motores, cada sabotaje en exactamente sus casos: hi-outside-tx en HI-1 (la entrada por otra conexión), hi-full-snapshot en HI-2, hi-sensitive en HI-4, hi-author en HI-5, hi-order en HI-6, hi-unscoped en HI-7, hi-anonymize-miss en HI-8 y hi-purge-miss en HI-9'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'cards-history-mongo, cards-history-anonymize-mongo y vault-history-scoped-mongo contra MongoDB.Driver en un replica set real, con las MISMAS sondas que la rama relacional: la entrada en la sesión de la transacción, el orden por at y _id, el filtro sobre fields.path y fields.top y el índice de la lectura en DocumentIndexes, que la comprobación de los índices vivos mira contra CHANGE_HISTORY_COLLECTION de keel-core, direcciones incluidas. La hora es de milisegundos, así que el desempate es el id, y Guid.CreateVersion7() no crece dentro de un mismo milisegundo: el id de la entrada sale de HistorySupport.NextId(), monótono en el proceso. En las dos cards doc-check juzga solo los casos HI y los del ciclo de vida, por el mismo hueco de la sonda general que cards-logical-mongo. Falsado con los mismos sabotajes, cada uno en exactamente sus casos'
      }
    }
  },
  batch: {
    emitter: 'src/scaffold/batch.js · src/scaffold/batch-jobs.js · src/scaffold/timer.js',
    why: 'Un lote en una sola transacción, un elemento mal formado que tumba el lote entero, un fallo no declarado que no lo detiene, un 200 en vez del 207, un todo o nada sin transacción, un chunk que vuelve sobre lo confirmado, un cursor fuera de la transacción del elemento y unas rutas del trabajo que no miran el dueño compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'product-catalog declara los dos modos desde el incremento 11 de PLAN-DSL-230-LOTES.md, pero solo en relacional y sin gemelo documental en PAIRS, así que la paridad por marcadores no tiene par que comparar: los sujetos que miden las dos ramas son los diseños derivados de keel-core/test/helpers/batch-designs.js (catalog-batch y catalog-batch-mongo, el mismo diseño salvo el modelo; catalog-batch-atomic; catalog-batch-async y catalog-batch-async-mongo), los MISMOS que miden keel-spring y keel-nest; test/batch-parity.test.js y test/batch-jobs.test.js fijan la forma y la comparan con los dos (los casos, la nota, el contrato y las sentencias)',
      test: 'test/batch-parity.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'catalog-batch y catalog-batch-atomic (scripts/lib/batch-probes.js, un [Fact] por caso, el endpoint emitido con el ApiErrorMiddleware delante) y catalog-batch-async (scripts/lib/batch-job-probes.js) contra PostgreSQL y MySQL: BA-1 a BA-7 y BJ-1 a BJ-9. Medido aquí: EF Core abre un savepoint antes de cada SaveChanges en una transacción ajena y deja la fila rechazada en el change tracker, así que ba-one-tx cae solo en BA-2 (BATCH_ONE_TX); por eso cada elemento del procesador va en su ámbito. Falsado: ba-one-tx en BA-2, ba-validate-whole en BA-3, ba-continue-on-undeclared en BA-4, ba-status en BA-1, ba-atomic-no-tx en BA-6, bj-no-resume en BJ-4, bj-cursor-outside-tx en BJ-4 y BJ-5 y bj-foreign-reader en BJ-6'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-batch-mongo y catalog-batch-async-mongo contra MongoDB.Driver en un replica set real, con las MISMAS sondas; la comprobación de los índices vivos mira las colecciones del trabajo contra BATCH_JOB_COLLECTIONS de keel-core. Falsado con los mismos sabotajes, cada uno en exactamente sus casos (ba-one-tx en BA-2 y BA-5)'
      }
    }
  },
  'entity-checks': {
    emitter: 'src/scaffold/entity-checks.js (EnsureInvariants() y sus ayudas) · entities.js · repositories.js y document-repositories.js (saveGuardLines, dentro de la transacción del Save)',
    why: 'Una guarda que nadie llama, que corre después de escribir, que no baja a las hijas, que trata la igualdad como rotura o el operando ausente como fallo, que no hace cumplir las cotas o que responde con el code por defecto en vez del del diseño compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara checks ni computed estructurado hasta el incremento A8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md (y ninguna tiene un sum natural, M4): los sujetos son los diseños derivados de keel-core/test/helpers/entity-check-designs.js (catalog-invariants y catalog-invariants-mongo, el mismo diseño salvo el modelo) con sus INVARIANT_VECTORS, los MISMOS que miden keel-spring y keel-nest; test/entity-checks.test.js fija la forma y compara las notas y los mensajes con keel-spring',
      test: 'test/entity-checks.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-invariants (scripts/lib/invariant-probes.js, un [Fact] por vector) contra el adaptador de EF Core, con el catálogo del motor igual al esquema emitido: IC-1 a IC-11 en PostgreSQL y en MySQL. Falsado, cada sabotaje en exactamente sus casos: ic-boundary en IC-3, ic-null-fails en IC-5, ic-absent-null-only en IC-7, ic-no-bounds en IC-8, ic-children en IC-9, ic-default-code en IC-11, ic-no-call en IC-1 a IC-4, IC-6, IC-8 a IC-11 y CP-4, e ic-after-write en CP-4 (IC-10 no lo ve: el Save es transaccional en los dos modelos)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-invariants-mongo contra MongoDB.Driver en un replica set real, con los MISMOS vectores y los índices vivos del contrato: IC-1 a IC-11. Falsado: los mismos, salvo ic-after-write, que queda enmascarado entero (el Save es transaccional en los dos modelos, y Decimal128 admite la suma de CP-4): la red lo dice con su motivo en vez de pedir una sonda que no puede existir'
      }
    }
  },
  computed: {
    emitter: 'src/scaffold/entity-checks.js (la propiedad que calcula sobre el decimal de .NET, MidpointRounding.AwayFromZero) · repositories.js y document-repositories.js (la línea del derivado en Apply, con DERIVED_MARK)',
    why: 'Un derivado que redondea cada línea, que redondea la mitad al par, que no comprueba que el resultado quepa o que se persiste con el valor que la entidad traía compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara checks ni computed estructurado hasta el incremento A8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md (y ninguna tiene un sum natural, M4): los sujetos son los diseños derivados de keel-core/test/helpers/entity-check-designs.js (catalog-invariants y catalog-invariants-mongo, el mismo diseño salvo el modelo) con sus INVARIANT_VECTORS, los MISMOS que miden keel-spring y keel-nest; test/entity-checks.test.js fija la forma y compara las notas y los mensajes con keel-spring',
      test: 'test/entity-checks.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-invariants (scripts/lib/invariant-probes.js, un [Fact] por vector) contra el adaptador de EF Core, con el catálogo del motor igual al esquema emitido: CP-1 a CP-5 en PostgreSQL y en MySQL, con el valor leído de vuelta de la columna. Falsado: cp-round-each y cp-half-even en CP-2, cp-no-overflow en CP-4 y cp-stale en CP-5 (EF no toca la columna de una fila rastreada que nadie asignó)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-invariants-mongo contra MongoDB.Driver en un replica set real, con los MISMOS vectores y los índices vivos del contrato: CP-1 a CP-5, con el valor leído del documento crudo (CP-4 lo ve la guarda: el resultado no cabe en la escala y la precisión del campo aunque Decimal128 lo admita). Falsado: cp-round-each y cp-half-even en CP-2, cp-no-overflow en CP-4 y cp-stale en CP-5 (el $set del documento no lleva el campo)'
      }
    }
  },
  'finder-in-ne': {
    emitter: 'src/scaffold/finders.js (lista.Contains(r.Prop), r.Prop == null || r.Prop != v) · document-repositories.js ($in con BsonValues, $ne)',
    why: 'Un in que compara con el primer elemento, que no pliega la lista o un ne que deja fuera la fila sin valor (el <> de SQL a pelo) compilan igual de bien y devuelven una página plausible: falta una fila y ningún escenario feliz lo ve.',
    parity: {
      skip: 'ninguna fixture declara in, ne, search ni sortable hasta el incremento B8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/finder-designs.js (SEARCH_DESIGNS: catalog-search y catalog-search-mongo, el mismo diseño salvo el modelo) con los casos FS-* y SO-* de keel-core, los MISMOS en los cuatro generadores; test/search.test.js fija la forma de lo emitido y que cada sabotaje se aplique',
      test: 'test/search.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-search (scripts/lib/search-probes.js, un [Fact] por caso; el sujeto solo ejecuta los suyos) contra el adaptador de EF Core: FS-1 a FS-6 en PostgreSQL y MySQL. Falsado: finder-in en FS-1 y finder-ne-null en FS-3, en los dos motores'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo contra MongoDB.Driver en un replica set real, con los MISMOS casos. Falsado: finder-in en FS-1 y finder-ne-null en FS-3'
      }
    }
  },
  search: {
    emitter: 'src/scaffold/finders.js (un Where con un OR de Contains/StartsWith sobre la sombra de cada campo de over) · document-repositories.js ($or de BsonRegularExpression con Regex.Escape)',
    why: 'Una búsqueda que usa el texto como patrón (LIKE sin escapar, expresión regular sin citar) o que no busca en todos los campos de over responde 200 con filas de más o de menos, y nadie distingue eso de un catálogo distinto.',
    parity: {
      skip: 'ninguna fixture declara in, ne, search ni sortable hasta el incremento B8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/finder-designs.js (SEARCH_DESIGNS: catalog-search y catalog-search-mongo, el mismo diseño salvo el modelo) con los casos FS-* y SO-* de keel-core, los MISMOS en los cuatro generadores; test/search.test.js fija la forma de lo emitido y que cada sabotaje se aplique',
      test: 'test/search.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-search: FS-7 a FS-10 contra el adaptador de EF Core. Falsado: finder-search-literal en FS-7, en los dos motores'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo: FS-7 a FS-10 con la expresión citada. Falsado: finder-search-regex en FS-10'
      }
    }
  },
  sortable: {
    emitter: 'src/scaffold/rest-support.js (PageableReading.Read con el sortable del endpoint, InvalidSortException, TextValues.List) · endpoints.js · persistence.js (orderCollations en UseCollation) · cache.js (página, tamaño y orden en la clave)',
    why: 'Un lector de ?sort= que acepta cualquier propiedad (lo de antes de 2.32: un 500 o un orden por un campo sensitive), que suma el orden del cliente al del diseño o que lee la dirección sin distinguir mayúsculas, y una columna de texto ordenada con la collation por defecto del motor, dan páginas en otro orden en cada motor sin que nada falle.',
    parity: {
      skip: 'ninguna fixture declara in, ne, search ni sortable hasta el incremento B8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/finder-designs.js (SEARCH_DESIGNS: catalog-search y catalog-search-mongo, el mismo diseño salvo el modelo) con los casos FS-* y SO-* de keel-core, los MISMOS en los cuatro generadores; test/search.test.js fija la forma de lo emitido y que cada sabotaje se aplique',
      test: 'test/search.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-search: SO-1 a SO-11 llamando al PageableReading.Read emitido, el orden de FS-* contra el motor y la collation de cada columna ordenable comparada con el diseño, en PostgreSQL y MySQL. Falsado: los cuatro so-* en los dos motores, y order-collation en FS-3 y FS-9 en MySQL y por la comparación del esquema en los DOS motores'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo: SO-1 a SO-11 contra el PageableReading.Read emitido. Falsado con los cuatro so-*. Sin collation: MongoDB compara el texto por bytes'
      }
    }
  }
};

/** Todas las celdas, aplanadas: { id, branch, cell } (sin las filas pendientes enteras). */
export function cells() {
  const out = [];
  for (const [id, row] of Object.entries(MECHANISMS)) {
    for (const [branch, cell] of Object.entries(row.coverage ?? {})) out.push({ id, branch, cell });
  }
  return out;
}

/** Lo generado que ninguna red ejecuta: la cola de trabajo. */
export function unverified() {
  return cells().filter(({ cell }) => cell.state === 'razonado');
}

/** Hay red pero nadie ha comprobado que pueda ponerse roja. */
export function unfalsified() {
  return cells().filter(({ cell }) => cell.state === 'verificado' && !cell.falsified);
}

/** Lo que keel-dotnet todavía no genera, con el incremento que lo trae (filas y celdas). */
export function pending() {
  const rows = Object.entries(MECHANISMS).filter(([, row]) => row.pending).map(([id, row]) => ({ id, branch: null, pending: row.pending }));
  const branches = cells().filter(({ cell }) => cell.pending).map(({ id, branch, cell }) => ({ id, branch, pending: cell.pending }));
  return [...rows, ...branches];
}
