// La matriz de paridad de keel-go: la MISMA lista de mecanismos que keel-spring, keel-nest y keel-dotnet
// (keel-core/gen/mechanisms.js, que razona por qué existe), con las celdas de este generador.
//
// Cada mecanismo del catálogo tiene aquí su fila, sin excepción (lo vigila test/engine-support.test.js), con su celda por
// modelo o por motor según el `axis` del catálogo y SUS redes. Una celda pasa a `verificado` solo con la red que la ejecuta, y
// a `falsified: true` solo con el sabotaje medido.
//
// La frontera de motores también se dice: keel-go genera la persistencia relacional sobre PostgreSQL y MySQL y RECHAZA en
// build los demás motores del catálogo (`SUPPORTED_DATABASES`), así que sus celdas no son `degradado` —nada se emite que
// prometa menos— sino fuera de la frontera.

import { MECHANISM_CATALOG, STATES } from '@keel-system/keel-core/gen/mechanisms';
import { SUPPORTED_DATABASES } from './supported-features.js';

export { MECHANISM_CATALOG, STATES, SUPPORTED_DATABASES };

/** Los motores relacionales que keel-go genera (el eje `engine` del catálogo): los demás, fuera de la frontera. */
export const RELATIONAL_ENGINES = SUPPORTED_DATABASES.filter((database) => database !== 'mongodb');

/** Las redes de keel-go que EJECUTAN algo. */
export const NETS = {
  'go-check':
    'npm run go-check — genera, tidy sin mover un directo, gofmt/vet/staticcheck vacíos, build sin cgo y las pruebas EMITIDAS de todas las fixtures y variantes, -race, govulncheck, licencias y ARRANCA el binario',
  'db-check':
    'npm run db-check [-- --database=mysql] — los ADAPTADORES contra PostgreSQL y MySQL reales: sondas Go generadas desde el modelo, el esquema contra el catálogo del motor y los almacenes del generador',
  'doc-check': 'npm run doc-check — la persistencia DOCUMENTAL contra un MongoDB real en replica set: documento crudo contra el contrato, índices vivos, transacción, almacenes, reclamos y guarda',
  'harness-check': 'npm run harness-check [-- --database=mysql] — el arnés contra la infra/ real: flujos sonda caja negra, check-flows y cada código de score-scenarios.sh',
  'doc-harness-check': 'npm run doc-harness-check — el arnés documental contra la infra/ real: MongoEval, reset, rescate y export-indexes.sh',
  'broker-check': 'npm run broker-check [-- --broker=rabbitmq|kafka|snssqs] — la mensajería contra RabbitMQ, Kafka y LocalStack reales',
  'telemetry-check': 'npm run telemetry-check — la telemetría con la app ARRANCADA contra PostgreSQL y MySQL y un colector OTLP falso',
  'deploy-check': 'npm run deploy-check — deploy/ entero (imagen distroless, colector y backend) y las preguntas al backend que comparten los generadores',
  ninguna: 'nadie lo ejecuta'
};

// Las rutas de los marcadores son las de internal/ de cada rama: en Go el proyecto no lleva el nombre del servicio.
const PG = 'internal/infrastructure/postgres';
const MONGO = 'internal/infrastructure/mongo';

export const MECHANISMS = {
  'timer-purge': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['file:internal/infrastructure/timer/purge.go', 'internal/infrastructure/timer/purge.go::func NewRecurring(', 'cmd/server/main.go::timer.NewRecurring(timer.KindPurgeOutboxEvent'],
        document: ['file:internal/infrastructure/timer/purge.go', 'internal/infrastructure/timer/purge.go::func NewRecurring(', 'cmd/server/main.go::timer.NewRecurring(timer.KindPurgeOutboxEvent']
      }
    },
    emitter: 'src/scaffold/timer.js (timer.NewRecurring y el cableado de cada purga sobre su scheduler.PurgeTask) · src/scaffold/server.js (las purgas ya no van al reloj)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'notification-mailer y todo sujeto con purgas: dos réplicas (dos Poller sobre la misma base, cada uno con sus recurrentes, que cuentan sus ticks): una fila por purga (R1), un solo tick ejecutado (RC-1) y el rearme para el siguiente cron (R2), los casos de la sonda de keel-spring. Falsado con timer-every-replica, que asegura el recurrente con un entity_id nuevo (cada réplica, su fila) y cae en R1 y RC-1'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'notification-mailer-mongo: los mismos tres casos sobre el almacén documental en el replica set. Falsado con timer-every-replica (un _id nuevo por aseguramiento), que cae en R1 y RC-1'
      }
    }
  },
  'timer-schedule': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [
          'file:internal/infrastructure/timer/schedules.go',
          'internal/infrastructure/timer/schedules.go::func NewSchedule(',
          `${PG}/job_repository.go::application.SweepClaimed(ctx, len(ids), batch)`,
          'file:internal/application/sweep_pass.go',
          'cmd/server/main.go::timer.NewSchedule(task.Name, task.Cron, task.Run, timerSettings)'
        ],
        document: [
          'file:internal/infrastructure/timer/schedules.go',
          'internal/infrastructure/timer/schedules.go::func NewSchedule(',
          `${MONGO}/job_repository.go::application.SweepClaimed(ctx, len(claimed), batch)`,
          'file:internal/application/sweep_pass.go',
          'cmd/server/main.go::timer.NewSchedule(task.Name, task.Cron, task.Run, timerSettings)'
        ]
      }
    },
    emitter: 'src/scaffold/timer.js (timer.NewSchedule, que drena, y application.SweepClaimed) · src/scaffold/server.js (las tareas de los schedule ya no van al reloj) · src/scaffold/claim.js · src/scaffold/reconciliation-claim.js · src/scaffold/document-repositories.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'job-dispatch: un tick de timer.NewSchedule drena con el reclamo real contra el motor (DR-1 a DR-3), falsado con drain-no-signal (DR-1) y drain-no-budget (DR-3); todo sujeto con schedule: dos réplicas aseguran y sondean el schedule y cada tick lo ejecuta una (R1, RC-1, R2), falsado con timer-every-replica-schedule. Los casos de keel-spring'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'job-dispatch-mongo: los mismos casos sobre el almacén documental y el FindOneAndUpdate del reclamo, con los mismos sabotajes'
      }
    }
  },
  'timer-telemetry': {
    parity: {
      pair: 'notification-mailer',
      // Las series solo existen con telemetría: sin el stack, ninguna rama tendría marcadores.
      stack: { telemetry: 'otel' },
      markers: {
        relational: ['cmd/server/main.go::poller.Observe(', 'cmd/server/main.go::telemetry.TimerLag', `${PG}/timers.go::timerSQL(timerLagMs,`],
        document: ['cmd/server/main.go::poller.Observe(', 'cmd/server/main.go::telemetry.TimerLag', `${MONGO}/timers.go::bson.A{"$$NOW", "$oldest"}`]
      }
    },
    emitter: 'src/scaffold/timer.js (Poller.Observe, Store.Lag en los dos motores y el cableado con telemetría en main) · src/scaffold/telemetry.js (TimerLag, TimerParked) · src/scaffold/observability-assets.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'job-dispatch: TEL-12 con la app arrancada en develop y el sueño máximo a 10 min: la purga de keel_timer vencida por SQL hace 120 s publica ese retraso, y al rearrancar la primera pasada deja keel_timer_tick_seconds con kind y desenlace. db-check (TestTimer_TL1, verification-codes) ejecuta Store.Lag contra los dos motores, y la prueba emitida telemetry_test.go (go-check) exige las series del panel. Falsado: timer-kind (telemetry-check) cae en TEL-12 en los dos motores; tl-lag (db-check --only=verification-codes) en TL1; dl-no-lease arrastra TL1, ya declarado'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo: TestTimer_TL1 ejecuta la agregación del retraso ($match del reclamo, $min de due_at y $$NOW) contra el replica set; el disparo observado es el mismo Poller que mide la rama relacional. Falsado: tl-lag (la resta invertida) cae en TL1, y dl-no-lease en DL5, DL6, DL7 y TL1'
      }
    }
  },
  'timer-relay': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [
          `${PG}/outbox.go::func (t *Transactions) relayWake(ctx context.Context)`,
          'internal/infrastructure/messaging/outbox.go::func (r *Relay) nextRun(',
          'cmd/server/main.go::transactions.OnOutboxAppended(relay.Wake)'
        ],
        document: [
          `${MONGO}/outbox.go::func (t *Transactions) relayWake(ctx context.Context)`,
          'internal/infrastructure/messaging/outbox.go::func (r *Relay) nextRun(',
          'cmd/server/main.go::transactions.OnOutboxAppended(relay.Wake)'
        ]
      }
    },
    emitter: 'src/scaffold/messaging.js (el Relay por réplica, Wake y nextRun) · src/scaffold/messaging-stores.js y document-stores.js (Transactions.relayWake) · src/scaffold/repositories.js y document-repositories.js (el Save avisa) · src/scaffold/server.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'notification-mailer: el messaging.Relay emitido corriendo con el sondeo de respaldo a 600 s, la fila escrita por appendOutbox y el aviso de Transactions.relayWake (RW-1 a RW-3, scripts/lib/relay-wake-probes.js). Falsado: relay-no-wake cae en RW-1 y relay-no-retry en RW-3. Los casos de keel-spring'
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
  deadline: {
    parity: {
      pair: 'verification-codes',
      markers: {
        relational: [
          `${PG}/verification_code_repository.go::r.tx.armTimer(ctx, q, timer.KindVerificationCodePending`,
          `${PG}/verification_code_repository.go::SELECT status FROM verification_codes WHERE id = $1`,
          'internal/domain/verification_code.go::.Add(deadlines.VerificationCodePending()).After(now)'
        ],
        document: [
          `${MONGO}/verification_code_repository.go::r.tx.armTimer(ctx, timer.KindVerificationCodePending`,
          'internal/domain/verification_code.go::.Add(deadlines.VerificationCodePending()).After(now)'
        ]
      }
    },
    emitter: 'src/scaffold/timer.js (lateGuardParts, relationalArming, documentArming) · src/scaffold/entities.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'verification-codes (db-check --only=verification-codes, scripts/lib/timer-probes.js): DL-1 a DL-3 contra transitionAt del dominio emitido (la hora y los plazos por argumento) y DL-4 contra el adaptador en una transacción que confirma y otra que revierte. Falsado con dl-boundary y dl-no-guard (caen en DL-2) y dl-outside-tx (el armado por la base y no por la transacción: cae DL-4). dl-wrong-field no tiene sujeto en esta fixture (una sola marca de tiempo). Medido el 2026-11-08: db-check 8/8 en PostgreSQL (20 sondas) y 7/7 en MySQL, y cada sabotaje en exactamente sus casos'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo (doc-check --only=verification-codes-mongo): los mismos casos, con el estado previo leído en la transacción del caso de uso y el armado en ella, sobre un replica set real. Falsado con dl-boundary, dl-no-guard y dl-outside-tx (el armado fuera de la sesión: DL-4 lo ve). Medido el 2026-11-08: doc-check 5/5 (20 sondas), y cada sabotaje en exactamente sus casos'
      }
    }
  },
  timer: {
    parity: {
      pair: 'verification-codes',
      markers: {
        relational: [`file:${PG}/timers.go`, `${PG}/timers.go::FOR UPDATE SKIP LOCKED`, 'file:internal/infrastructure/timer/poller.go'],
        document: [`file:${MONGO}/timers.go`, `${MONGO}/timers.go::FindOneAndUpdate(outside(ctx)`, `${MONGO}/timers.go::$NOW`]
      }
    },
    emitter: 'src/scaffold/timer.js (el paquete timer: Store, Poller, la purga y un handler por plazo; timers.go en el paquete del motor; el cableado en main.go)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'verification-codes: las sentencias de keel-core tal cual (test/deadlines.test.js comprueba que cada una está en timers.go), con los marcadores nombrados traducidos en tiempo de ejecución; DL-5 a DL-10 y el recurrente de la purga (R1) contra el motor, con el Poller emitido. Falsado con dl-no-lease (cae en DL-6 y DL-7) y dl-no-revalidate (DL-8 y DL-9). dl-app-clock no tiene sujeto: la instancia y la base comparten reloj en la máquina de la red. Medido el 2026-11-08: db-check 8/8 en PostgreSQL (20 sondas) y 7/7 en MySQL, y cada sabotaje en exactamente sus casos'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo: FindOneAndUpdate de uno en uno con $NOW, fuera de toda transacción, el _id aplanado y entity_id/claim_token como texto. Falsado con dl-no-lease (cae en DL-5, DL-6 y DL-7, como en los otros tres) y dl-no-revalidate (DL-8 y DL-9). Medido el 2026-11-08: doc-check 5/5 (20 sondas), y cada sabotaje en exactamente sus casos'
      }
    }
  },
  'runtime-panel': {
    parity: {
      skip: 'la telemetría es una elección de STACK (telemetry: otel) y el par se genera sin ella; el panel y sus series los comparan con los otros generadores test/observability-assets.test.js y la prueba emitida telemetry_test.go, generando con la opción',
      test: 'test/observability-assets.test.js'
    },
    emitter: 'src/scaffold/observability-assets.js (los neutrales de keel-core/gen/observability-assets.js con GO_RUNTIME) · las series en src/scaffold/telemetry.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'la fila de runtime de Go y el pool leído de sql.DBStats (keel_db_pool_*): DBStats no da las peticiones esperando ahora sino las acumuladas, así que su saturación son las esperas desde el scrape anterior. telemetry-check, con la app arrancada contra PostgreSQL y MySQL, lee el pool configurado y sus conexiones. Falsado con --sabotage=pool-name: cae TEL-7. deploy-check: las series llegan al backend y el panel y las alertas entran'
      },
      document: {
        state: 'degradado',
        why: 'mongo-driver no publica sus contadores de pool sin suscribirse a sus eventos de conexión, así que keel-go, como keel-nest y keel-dotnet, no publica serie de pool en el modelo documental: el panel no trae esa celda ni la alerta de saturación. Sin serie, ni fila ni alerta: una consulta sobre una serie que nadie publica dejaría la alerta muda'
      }
    }
  },
  'outbox-relay': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [`${PG}/outbox.go::FOR UPDATE SKIP LOCKED`, `file:${PG}/outbox.go`],
        document: [`${MONGO}/outbox.go::FindOneAndUpdate`, `${MONGO}/outbox.go::claimed_at`]
      }
    },
    emitter: 'src/scaffold/messaging-stores.js (sobre OUTBOX_EVENT y OUTBOX_RELAY de keel-core/gen/messaging-stores.js) · document-stores.js en la rama documental · el relay en messaging.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'la fila en la transacción del cambio, el reclamo en orden y con su lease, SKIP LOCKED, el backoff, la rendición y la purga por lotes. Falsado con lease, skip-locked, purge y purge-batch, cada uno cazado por su sonda. broker-check lo ejecuta además contra los tres brokers reales, con el broker caído'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'el reclamo con FindOneAndUpdate en orden de llegada y la marca claimed_at que caduca, la fila en la sesión del cambio. Falsado con outbox-order'
      }
    }
  },
  'idempotency-request': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [`file:${PG}/idempotency_store.go`, `${PG}/idempotency_store.go::duplicateIdempotencyRecord`],
        document: [`file:${MONGO}/idempotency_store.go`, `${MONGO}/idempotency_store.go::InsertOne`]
      }
    },
    emitter: 'src/scaffold/request-idempotency.js (sobre IDEMPOTENCY_RECORD de keel-core/gen/request-idempotency.js) · document-stores.js en la rama documental',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'guardar y encontrar, el ámbito en la clave, la clave repetida y la carrera como su conflicto con su code, la caducada sustituible, el rollback con el comando y la purga. Falsado con idempotency. Lo que no ejecuta ninguna red: el USO en el handler, que escribe el agente'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'el _id subdocumento en la sesión del caso de uso. Falsado con idempotency-outside: abortado el comando, la clave quedaba marcada'
      }
    }
  },
  'idempotency-consume': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [`${PG}/processed_events.go::duplicateProcessedEvent`],
        document: [`file:${MONGO}/processed_events.go`]
      }
    },
    emitter: 'src/scaffold/messaging-stores.js (sobre PROCESSED_EVENT de keel-core/gen/messaging-stores.js) · document-stores.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'la primera entrega marca, la repetida se reconoce, dos a la vez gana una y la purga por lotes. Falsado con guard: caen la clave y la carrera. broker-check lo ejecuta con la reentrega real de los tres brokers'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'el mismo registro sobre su _id subdocumento. Falsado con guard-in-session'
      }
    }
  },
  'reconciliation-claim': {
    parity: {
      skip: 'su sujeto NO es un par byte a byte sino dos diseños distintos (stock-reservation relacional, asset-vault documental), igual que en los otros tres; las dos ramas las EJECUTAN db-check y doc-check, y la forma la fija este test',
      test: 'test/reconciliation.test.js'
    },
    emitter: 'src/scaffold/reconciliation-claim.js (sobre RECONCILIATION_CLAIM de keel-core/gen/reconciliation-stores.js)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'la marca en reconciliation_claim (ON CONFLICT en PostgreSQL, UPDATE + INSERT IGNORE en MySQL), candidatos sin marca viva, umbral, caducidad y purga. Falsado con reconciliation-expiry, -threshold y -head'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'el upsert sobre la marca caducada, fuera de toda transacción. Falsado con reconciliation-held, -threshold, -expiry y -key'
      }
    }
  },
  'sweep-claim-queue': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [`${PG}/job_repository.go::ClaimForDispatchJobsRunning`, `${PG}/claims.go::claimCandidates`],
        document: [`${MONGO}/job_repository.go::ClaimForDispatchJobsRunning`, `${MONGO}/job_repository.go::FindOneAndUpdate`]
      }
    },
    emitter: 'src/scaffold/claim.js (sobre operation.claim[], claimOrderField y sweepConfig de keel-core/gen)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'orden, lote, destino, reloj estampado, dos réplicas sin repetir, SKIP LOCKED con otra transacción reteniendo una fila y la negativa a correr dentro de otra transacción. Falsado con claim-skip-locked'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'FindOneAndUpdate en orden y con lote, sin repetir entre dos réplicas. Falsado con claim (el filtro del estado de partida invertido)'
      }
    }
  },
  'sweep-claim-rescue': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [`${PG}/job_repository.go::ClaimForStalledDispatchJobsDone`, `${PG}/job_repository.go::staleBefore`],
        document: [`${MONGO}/job_repository.go::ClaimForStalledDispatchJobsDone`, `${MONGO}/job_repository.go::staleBefore`]
      }
    },
    emitter: 'src/scaffold/claim.js (claim.stalled de keel-core/gen/model.js) · el plazo desde service.parameters (src/scaffold/service-parameters.js) o sweep.yaml',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'solo lo abandonado, arrienda sin cambiar el estado, el fresco intacto y lo renovado no se repite. Falsado con claim-stale'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'las mismas preguntas sobre la marca del documento. Falsado con claim-stale'
      }
    }
  },
  'guard-claim': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [`${PG}/notification_repository.go::ClaimForSendAcceptedNotification`, `${PG}/notification_repository.go::r.tx.fresh(`],
        document: [`${MONGO}/notification_repository.go::ClaimForSendAcceptedNotification`, `${MONGO}/notification_repository.go::outside(ctx)`]
      }
    },
    emitter: 'src/scaffold/claim.js · src/scaffold/mail.js (documentGuardMethods y la guarda del envío)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'el UPDATE condicional en una transacción PROPIA: de dos a la vez gana una, y la marca existe para los demás durante el efecto externo. Falsado con guard-state (la guarda sin mirar el estado)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'FindOneAndUpdate fuera de la sesión del caso de uso. Falsado con send-guard (la marca en la sesión, que se deshace con ella)'
      }
    }
  },
  'harness-db-probes': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: ['tests/integration/flow_test.go::) StallInFlight(', 'tests/integration/flow_test.go::) PutInFlight(', 'tests/integration/flow_test.go::) InFlightWithoutClock(', 'tests/integration/flow_test.go::UPDATE jobs SET'],
        document: ['tests/integration/flow_test.go::) StallInFlight(', 'tests/integration/flow_test.go::) PutInFlight(', 'tests/integration/flow_test.go::) InFlightWithoutClock(', 'tests/integration/flow_test.go::) MongoEval(']
      }
    },
    emitter: 'src/scaffold/integration-tests.js (sobre rescueProbes de keel-core/gen) · document-harness.js · messaging-harness.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'db-check ejecuta las sentencias de StallInFlight, PutInFlight e InFlightWithoutClock TAL COMO LAS EMITE el arnés (leídas del flow_test.go) contra el motor, y exige que el reclamo generado rescate la atascada y deje la fresca. Falsado con harness-stall'
      },
      document: {
        state: 'verificado',
        net: 'doc-harness-check',
        falsified: true,
        why: 'MongoEval, el reset y los ayudantes del rescate contra la infra/ real. Falsado con print, put, missing y aging'
      }
    }
  },
  'schema-baseline': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [`file:${PG}/migrations/00001_baseline.sql`, `file:${PG}/migrations.go`],
        document: ['file:infra/export-indexes.sh', `file:${MONGO}/indexes.go`]
      }
    },
    emitter: 'src/scaffold/persistence.js (la baseline de goose, escrita por build) · document-persistence.js en la rama documental',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'la baseline aplicada con goose contra el catálogo del motor, en los dos sentidos, y sin un índice sale roja en la propia comprobación. Y la evolución medida: la baseline reescrita no llega a una base desplegada y el paso 00002 sí, con su falsado. Falsado con index, y con el índice retirado en el paso del esquema'
      },
      document: {
        state: 'verificado',
        net: 'doc-harness-check',
        falsified: true,
        why: 'export-indexes.sh exporta los índices VIVOS y cada uno es el del contrato (keel-core/gen/document.js). Falsado con --sabotage=index'
      }
    }
  },
  'transient-write-conflict': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [`${PG}/transactions.go::writeConflictAttempts`, `${PG}/transactions.go::40P01`],
        document: [`${MONGO}/transactions.go::writeConflictAttempts`, `${MONGO}/transactions.go::TransientTransactionError`]
      }
    },
    emitter: 'src/scaffold/persistence-runtime.js · document-persistence.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'dos transacciones bloquean dos filas en orden inverso, el motor aborta una y se repite ENTERA; agotada, sale como el 409 de concurrencia. Falsado con deadlock y retry'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'la carrera de dos transacciones sobre el mismo documento y el conflicto agotado como su 409. Falsado con transient'
      }
    }
  },
  'document-indexes': {
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [],
        document: [`file:${MONGO}/indexes.go`, 'file:infra/export-indexes.sh']
      }
    },
    emitter: 'src/scaffold/document-persistence.js (indexes.go, sobre documentIndexes de keel-core/gen/document.js)',
    coverage: {
      relational: { state: 'no-aplica', why: 'en relacional los índices los crea la baseline' },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'los índices VIVOS contra keel-core/gen/document.js: nombre, claves en orden, unicidad y filtro parcial, ninguno de más, y crearlos dos veces no falla. Falsado con el translator (el índice no reconocido) y, en doc-harness-check, con index'
      }
    }
  },
  'partial-unique-index': {
    emitter: 'src/scaffold/persistence.js (sobre partialIndexSpecs de keel-core/gen/relational.js)',
    coverage: {
      postgresql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why: 'índice parcial. La misma clave en el estado condicionado choca con el error del diseño. Falsado con partial-literal (el literal del diseño en minúsculas)'
      },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why: 'la columna GENERADA <índice>_flag al final del índice único, la forma de los otros tres (schema-parity). Falsado con partial-flag (la columna vale NULL también dentro de la condición)'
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
        why: 'utf8mb4_0900_bin en cada columna única de texto: la sonda lee collation_name del motor contra el DISEÑO (caseSensitiveCollationFor de keel-core). Falsado con collation. Hallazgo neutral sin arreglar: la SOMBRA de ignore-case hereda utf8mb4_0900_ai_ci y pliega también acentos, en los cuatro generadores'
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
        why: 'la fila bloqueada por otra transacción se salta sin esperar, en el reclamo de barrido y en el del outbox. Falsado con skip-locked y claim-skip-locked'
      },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why: 'FOR UPDATE SKIP LOCKED en READ COMMITTED: en el REPEATABLE READ por defecto bloquearía los huecos entre claves. Falsado con claim-isolation, skip-locked y claim-skip-locked'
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
        why: 'el TIMESTAMP rancio y el uuid entre comillas CASAN: la fila atascada por la sentencia del arnés emitido, con su idLiteral emitido, la rescata el reclamo. Falsado con stale-literal y uuid-literal'
      },
      mysql: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why: 'lo mismo con datetime(6) y UUID_TO_BIN sobre el binary(16). Falsado con stale-literal y uuid-literal (como texto no casa con ninguna fila ni falla)'
      }
    }
  },
  'telemetry-store-spans': {
    parity: {
      skip: 'la telemetría es una elección de STACK (telemetry: otel) y el par se genera sin ella; que solo se abran los spans del código generado (degradado) lo fija test/telemetry.test.js generando con la opción',
      test: 'test/telemetry.test.js'
    },
    emitter: 'src/scaffold/telemetry.js (los spans que abre el código generado: caso de uso, HTTP de entrada y salida, mensajería, caché, storage y correo)',
    coverage: {
      relational: {
        state: 'degradado',
        why: 'keel-spring cuelga de cada caso de uso los spans de JDBC; keel-go, como keel-nest y keel-dotnet, no instrumenta database/sql: la traza llega hasta el span del caso de uso, con su duración y su desenlace, y ahí se para. Las series y sus etiquetas no dependen de esto'
      },
      document: {
        state: 'degradado',
        why: 'lo mismo con mongo-driver y go-redis: sin span del comando, la traza se para en el caso de uso'
      }
    }
  },
  'folded-text': {
    parity: {
      skip: 'ningún par declara `compare` —meterlo en uno movería la clave natural que miden db-check y doc-check—, así que el texto lo fija un test sobre catalog-extended y jobs-mongo-finder, y lo EJECUTAN db-check y doc-check',
      test: 'test/uncovered-branches.test.js'
    },
    emitter: 'src/scaffold/persistence.js (la columna sombra) · internal/platform/textfold · repositories.js y document-repositories.js (la sombra estampada al guardar y consultada por los finders)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-extended: la clave natural plegada y la sombra del filtro. Falsado con fold y finder-fold, solo en PostgreSQL: en MySQL la collation de la sombra pliega por su cuenta (el hallazgo neutral de unique-collation)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'jobs-mongo-finder: el filtro por prefijo compara contra la sombra plegada del documento. Falsado con finder-fold (el texto sin plegar): cae el finder y solo él. La clave natural plegada sobre documentos no la declara ninguna fixture documental'
      }
    }
  },
  'persistence-adapter': {
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: [`${PG}/job_repository.go::database/sql`, 'type JobRepository struct'],
        document: [`${MONGO}/job_repository.go::go.mongodb.org/mongo-driver`, 'type JobRepository struct']
      }
    },
    emitter: 'src/scaffold/persistence.js · repositories.js · persistence-runtime.js · document-persistence.js · document-repositories.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'el esquema contra el catálogo del motor, ida y vuelta, fusión de hijas, versión obsoleta → 409, cada unicidad con su error, la cota del motor, página y borrado. Falsado con version, enum, constraint, index, merge, list-order y timeout'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'el documento CRUDO contra documentShape a todo nivel, ida y vuelta, versión, unicidades y página. Falsado con decimal-as-text y uuid-legacy (la ida y vuelta sigue en verde: solo lo ve el documento crudo), version y translator'
      }
    }
  },
  'conditional-write': {
    parity: {
      skip: 'ningún par declara api.concurrency (catalog-extended la declara sobre updateProduct, pero no tiene gemela documental); lo emitido lo fijan test/conditional-writes.test.js, que lo compara con keel-nest y keel-dotnet, y test/uncovered-branches.test.js sobre las siluetas de keel-core/test/helpers/conditional-write-designs.js',
      test: 'test/conditional-writes.test.js'
    },
    emitter: 'src/scaffold/conditional-writes.js (Versioned, CheckVersion, conditional.go, las pruebas emitidas y el gate) · services.js · endpoints.js · repositories.js y document-repositories.js · cache.js · security.js (CORS) · errors.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          'catalog-conditional y shop-conditional: CW-1 a CW-5 contra el adaptador de database/sql en PostgreSQL y MySQL (scripts/lib/conditional-probes.js). Falsado con --only=catalog-conditional: cw-ignore-expected cae en CW-2 y CW-3, cw-stale-version en CW-4 y cw-collapse-409 en CW-5, en los dos motores. El borde, en go-check sobre las siluetas: CW-6 a CW-11 en las pruebas emitidas, falsadas con cw-no-428, cw-weak-match, cw-error-map, cw-cors y cw-cache-etag (test/helpers/conditional-sabotages.js); CW-12 (el gate, ejecutado con bash) en test/conditional-writes.test.js, falsado con cw-gate'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'catalog-conditional-mongo: CW-1 a CW-5 contra el adaptador del driver de MongoDB en un replica set real, con las MISMAS sondas que db-check. Falsado con --only=catalog-conditional-mongo: cw-ignore-expected cae en CW-2 y CW-3, cw-stale-version en CW-4 y cw-collapse-409 en CW-5'
      }
    }
  },
  'read-scope': {
    parity: {
      skip: 'ningún par byte a byte declara reads (asset-vault, documental, y shop-api, relacional, los declaran desde el incremento 7 de PLAN-DSL-227-LECTURA-ACOTADA.md, pero ninguna tiene gemelo con el otro modelo): los sujetos son los diseños de keel-core/test/helpers/read-scope-designs.js (vault-scoped y vault-scoped-mongo, el mismo diseño salvo el modelo; shop-scoped y conduit-scoped), los MISMOS que miden los otros tres; test/read-scope.test.js fija la forma y la compara con ellos',
      test: 'test/read-scope.test.js'
    },
    emitter: 'src/scaffold/read-scope.js (domain.ReadScope, el scope del borde en internal/httpapi/read_scope.go, scoped y admittedOrMiss en los dos adaptadores, LoadScoped y las pruebas emitidas) · finders.js · repositories.js y document-repositories.js · endpoints.js · services.js · cache.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'vault-scoped (el salto Asset.owner → Owner.code como subconsulta IN, sumada al filters del finder) y shop-scoped (la propiedad sobre la propia fila, forbidden, la carga por la clave de la ruta y un filtro sumado): RS-1 a RS-8 contra el adaptador de database/sql en PostgreSQL y MySQL (scripts/lib/read-scope-probes.js, una prueba por caso). Falsado con --sabotage=rs-*, cada uno en exactamente sus casos y en ninguna otra sonda: rs-no-filter, rs-count-unscoped, rs-get-leak, rs-empty-is-all, rs-finder-replace y rs-path. RS-9 a RS-11 (la clave de caché, el scope del borde y el 403 del cable) son pruebas emitidas, ejecutadas por go-check --read-scope y falsadas con rs-cache-key (RS-9) y la mitad del borde de rs-empty-is-all (RS-10) (test/helpers/read-scope-sabotages.js)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why:
          'vault-scoped-mongo (el salto resuelve los _id de owners y filtra owner_id con $in) y conduit-scoped (el dueño por Article.author → Profile.subject, not-found y la carga por slug) contra el driver de MongoDB en un replica set real, con las MISMAS sondas que db-check y las sondas generales en verde también sobre conduit-scoped. Falsado con los mismos sabotajes, cada uno en exactamente sus casos (a conduit-scoped, sin listado acotado, solo le tocan rs-get-leak, rs-path y, sin caso que caiga, rs-empty-is-all)'
      }
    }
  },
  'data-lifecycle': {
    parity: {
      skip: 'ninguna fixture declara el ciclo de vida del dato hasta el incremento 6 de PLAN-DSL-228-CICLO-DE-VIDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/data-lifecycle-designs.js (cards-logical y cards-logical-mongo, el mismo diseño salvo el modelo; codes-anonymize y codes-anonymize-mongo; codes-delete y vault-logical-scoped), los MISMOS que miden los otros tres; test/data-lifecycle-parity.test.js fija la forma y la compara con keel-spring (los mismos casos, índices, kind y claves del barrido)',
      test: 'test/data-lifecycle-parity.test.js'
    },
    emitter: 'src/scaffold/data-lifecycle.js (marcas, lecturas vivas, DeleteByID que marca, Restore, la retención con su Recurring y RetentionSettings) · repositories.js y document-repositories.js · finders.js · persistence.js y document-persistence.js (la unicidad entre vivas) · claim.js y reconciliation-claim.js · timer.js · cache.js · services.js · logging-check.js (PD-1)',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'cards-logical, codes-anonymize, codes-delete y vault-logical-scoped contra el adaptador de database/sql (scripts/lib/lifecycle-probes.js, una prueba por caso en lifecycle_probe_test.go): LC-1 a LC-10, RT-1 a RT-4 y PD-2; PD-1 es el gate ejecutado con bash en test/data-lifecycle-parity.test.js. La unicidad entre vivas es el índice parcial en PostgreSQL y la columna generada en MySQL (T2), con el mismo nombre que la de toda la tabla, y la comprobación del catálogo la mira contra keel-core. RT-3 monta las dos réplicas con el Recurring EMITIDO de la retención. PD-2 se cumple por construcción (translate nunca devuelve el mensaje del motor de una violación de integridad); su sabotaje lo envuelve y solo cae en MySQL, donde el mensaje lleva el valor (Duplicate entry). Falsado en los dos motores, cada sabotaje en exactamente sus casos: lc-no-filter en LC-1 y LC-2, lc-count en LC-2, lc-get-leak en LC-3 y LC-4, lc-unique-all-rows en LC-5, lc-restore-window en LC-7, lc-embed-hidden en LC-9, lc-implicit-replace en LC-10 (y en RS-1, RS-2, RS-6 y RS-8, que miden el mismo alcance), rt-early en RT-1, rt-anonymize-miss en RT-2, rt-every-replica en RT-3 y pd-log-value en PD-2 (MySQL)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'cards-logical-mongo y codes-anonymize-mongo contra el driver de MongoDB en un replica set real, con las MISMAS sondas que la rama relacional; el índice parcial lleva deletedAt: null (T1) y la sonda de los índices vivos lo mira contra keel-core. Falsado: lc-get-leak en LC-3 y LC-4, lc-unique-all-rows en LC-5 (y en los índices vivos), lc-restore-window en LC-7, rt-early en RT-1, rt-anonymize-miss en RT-2 y rt-every-replica en RT-3. LC-1, LC-2, LC-9 y LC-10 no tienen sujeto documental (ningún diseño derivado lista, embebe ni acota con borrado lógico sobre documentos): su código es el mismo filtro deletedAt nulo que miden LC-3 y LC-4, pero sin ejecutar, y sus cuatro sabotajes no tienen qué romper. PD-2 no se mide aquí: el driver no escribe en el log ni translate copia su mensaje'
      }
    }
  },
  history: {
    parity: {
      skip: 'ninguna fixture declara el historial hasta el incremento 6 de PLAN-DSL-229-HISTORIAL.md: los sujetos son los diseños derivados de keel-core/test/helpers/history-designs.js (cards-history y cards-history-mongo, el mismo diseño salvo el modelo; cards-history-anonymize y cards-history-anonymize-mongo; vault-history-scoped y vault-history-scoped-mongo), los MISMOS que miden los otros tres; test/history-parity.test.js fija la forma y la compara con ellos (los casos, las sentencias, las tablas, los patrones personales y la nota)',
      test: 'test/history-parity.test.js'
    },
    emitter: 'src/scaffold/history.js (los tipos del dominio, y en el paquete del almacén el diff, la anonimización, la instantánea de cada raíz y el almacén como funciones sobre la transacción en curso) · repositories.js y document-repositories.js (Save, DeleteByID y la lectura HistoryOf) · data-lifecycle.js (la baja lógica, la restauración y la retención) · persistence.js y document-persistence.js (las tablas, el índice) · audit-actor.js · services.js y endpoints.js',
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        falsified: true,
        why:
          'cards-history (alta, cambio, baja lógica, restauración y purga de lo borrado), cards-history-anonymize y vault-history-scoped (hijas por su id y la lectura acotada) contra el adaptador de database/sql y las sentencias de keel-core TAL CUAL por la transacción en curso (scripts/lib/history-probes.js, una prueba por caso en history_probe_test.go): HI-1 a HI-10, con las dos tablas, su índice y su FK en la baseline de goose (el esquema lo compara db-check con el del motor). T1: la instantánea «antes» es una lectura del agregado dentro de la transacción y antes de escribir. Falsado en los dos motores, cada sabotaje en exactamente sus casos: hi-outside-tx en HI-1 (la entrada por la conexión del pool, fuera de la transacción), hi-full-snapshot en HI-2, hi-sensitive en HI-4, hi-author en HI-5, hi-order en HI-6, hi-unscoped en HI-7, hi-anonymize-miss en HI-8 y hi-purge-miss en HI-9'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        falsified: true,
        why: 'cards-history-mongo, cards-history-anonymize-mongo y vault-history-scoped-mongo contra el driver de MongoDB en un replica set real, con las MISMAS sondas que la rama relacional: la entrada en la sesión de la transacción, el orden por at y _id, el filtro sobre fields.path y fields.top y el índice de la lectura en indexes.go, que la sonda de los índices vivos compara con CHANGE_HISTORY_COLLECTION de keel-core, direcciones incluidas. La hora es de milisegundos, así que el desempate es el id: uuid.NewV7 de google/uuid crece también dentro del mismo milisegundo, medido por la prueba emitida history_test.go. Las tres pasan además las sondas generales de doc-check. Falsado con los mismos sabotajes (hi-outside-tx escribe fuera de la sesión), cada uno en exactamente sus casos'
      }
    }
  },
  batch: {
    emitter: 'src/scaffold/batch.js · src/scaffold/batch-jobs.js · src/scaffold/timer.js',
    why: 'Un lote en una sola transacción, un elemento mal formado que tumba el lote entero, un fallo no declarado que no lo detiene, un 200 en vez del 207, un todo o nada sin transacción, un chunk que vuelve sobre lo confirmado, un cursor fuera de la transacción del elemento y unas rutas del trabajo que no miran el dueño compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'product-catalog declara los dos modos desde el incremento 11 de PLAN-DSL-230-LOTES.md, pero solo en relacional y sin gemelo documental en PAIRS, así que la paridad por marcadores no tiene par que comparar: los sujetos que miden las dos ramas son los diseños derivados de keel-core/test/helpers/batch-designs.js (catalog-batch y catalog-batch-mongo, el mismo diseño salvo el modelo; catalog-batch-atomic; catalog-batch-async y catalog-batch-async-mongo), los MISMOS que miden los otros tres; test/batch-parity.test.js y test/batch-jobs.test.js fijan la forma y la comparan con ellos (los casos, la nota, el contrato y las sentencias)',
      test: 'test/batch-parity.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'catalog-batch y catalog-batch-atomic (batch_probe_test.go) y catalog-batch-async (batch_job_probe_test.go) contra PostgreSQL y MySQL por el http.Handler ENTERO, con la seguridad emitida y un JWKS de securitytest en el trabajo: BA-1 a BA-7 y BJ-1 a BJ-9. Medido aquí: database/sql no marca la transacción por un error capturado, así que ba-one-tx solo se ve donde el MOTOR la aborta (BATCH_ONE_TX). Falsado: ba-one-tx en BA-2 y BA-5 en PostgreSQL (en MySQL no es observable, y el veredicto lo dice), ba-validate-whole en BA-3, ba-continue-on-undeclared en BA-4, ba-status en BA-1, ba-atomic-no-tx en BA-6, bj-no-resume en BJ-4, bj-cursor-outside-tx en BJ-4 y BJ-5 y bj-foreign-reader en BJ-6'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-batch-mongo y catalog-batch-async-mongo contra el driver de MongoDB en un replica set real, con las MISMAS sondas; la de los índices vivos lee el filtro parcial por tipo de la clave del trabajo. Falsado con los mismos sabotajes, cada uno en exactamente sus casos (ba-one-tx en BA-2 y BA-5)'
      }
    }
  },
  'entity-checks': {
    emitter: 'src/scaffold/entity-checks.js (EnsureInvariants() error y las ayudas de internal/domain/invariants.go) · errors.js (ErrInvariantViolated) · entities.js · repositories.js y document-repositories.js (saveGuardLines, lo primero del Save, antes de drenar los eventos)',
    why: 'Una guarda que nadie llama, que corre después de escribir, que no baja a las hijas, que trata la igualdad como rotura o el operando ausente como fallo, que no hace cumplir las cotas o que responde con el code por defecto en vez del del diseño compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara checks ni computed estructurado hasta el incremento A8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md (y ninguna tiene un sum natural, M4): los sujetos son los diseños derivados de keel-core/test/helpers/entity-check-designs.js (catalog-invariants y catalog-invariants-mongo, el mismo diseño salvo el modelo) con sus INVARIANT_VECTORS, los MISMOS que miden los otros tres; test/entity-checks.test.js fija la forma y compara las notas y los mensajes con keel-spring y los casos con keel-dotnet',
      test: 'test/entity-checks.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-invariants (scripts/lib/invariant-probes.js, una prueba por vector en invariant_probe_test.go, solo esas con -test.run) contra el adaptador de database/sql: IC-1 a IC-11 en PostgreSQL y en MySQL. Falsado, cada sabotaje en exactamente sus casos: ic-boundary en IC-3, ic-null-fails en IC-5, ic-absent-null-only en IC-7, ic-no-bounds en IC-8, ic-children en IC-9, ic-default-code en IC-11, ic-no-call en IC-1 a IC-4, IC-6, IC-8 a IC-11 y CP-4, e ic-after-write en CP-4 (IC-10 no lo ve: el Save es transaccional en los dos modelos)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-invariants-mongo contra el driver de MongoDB en un replica set real, con los MISMOS vectores (sin la réplica del precio del proveedor, rechazo escrito de su frontera): IC-1 a IC-11. Falsado: los mismos, salvo ic-after-write, que queda enmascarado entero (el Save es transaccional en los dos modelos, y Decimal128 admite la suma de CP-4): la red lo dice con su motivo en vez de pedir una sonda que no puede existir'
      }
    }
  },
  computed: {
    emitter: 'src/scaffold/entity-checks.js (el accesor que calcula sobre wire.Decimal con un solo Rescale HALF_UP; el struct no lleva el miembro y Rehydrate ignora el del estado) · repositories.js y document-repositories.js (el Save persiste su valor)',
    why: 'Un derivado que redondea cada línea, que redondea la mitad al par, que no comprueba que el resultado quepa o que se persiste con el valor que la entidad traía compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara checks ni computed estructurado hasta el incremento A8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md (y ninguna tiene un sum natural, M4): los sujetos son los diseños derivados de keel-core/test/helpers/entity-check-designs.js (catalog-invariants y catalog-invariants-mongo, el mismo diseño salvo el modelo) con sus INVARIANT_VECTORS, los MISMOS que miden los otros tres; test/entity-checks.test.js fija la forma y compara las notas y los mensajes con keel-spring y los casos con keel-dotnet',
      test: 'test/entity-checks.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'db-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-invariants (scripts/lib/invariant-probes.js, una prueba por vector en invariant_probe_test.go, solo esas con -test.run) contra el adaptador de database/sql: CP-1 a CP-5 en PostgreSQL y en MySQL, con el valor leído de vuelta de la columna. Falsado: cp-round-each y cp-half-even en CP-2, cp-no-overflow en CP-4 y cp-stale en CP-5 (un COALESCE en el UPDATE: el SQL propio no tiene una línea del derivado que quitar, y conservar lo que la fila traía es exactamente el defecto)'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-invariants-mongo contra el driver de MongoDB en un replica set real, con los MISMOS vectores (sin la réplica del precio del proveedor, rechazo escrito de su frontera): CP-1 a CP-5, con el valor leído del documento crudo (CP-4 lo ve la guarda: el resultado no cabe en la escala y la precisión del campo aunque Decimal128 lo admita). Falsado: cp-round-each y cp-half-even en CP-2, cp-no-overflow en CP-4 y cp-stale en CP-5 (la entrada del derivado fuera del codificador)'
      }
    }
  },
  'finder-in-ne': {
    emitter: 'src/scaffold/finders.js (f.oneOf y f.distinct, con sus auxiliares en values.go) · document-repositories.js ($in con cada elemento escrito como se guarda, $ne)',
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
        why: 'catalog-search (scripts/lib/search-probes.js, search_probe_test.go en el paquete del almacén, solo ^TestSearch_) contra el adaptador de database/sql: FS-1 a FS-6 en PostgreSQL y MySQL. Falsado: finder-in en FS-1 y finder-ne-null en FS-3, en los dos motores'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo contra el driver de MongoDB en un replica set real, con los MISMOS casos. Falsado: finder-in en FS-1 y finder-ne-null en FS-3'
      }
    }
  },
  search: {
    emitter: 'src/scaffold/finders.js (f.anyLike: un OR de LIKE con likeLiteral sobre la sombra de cada campo de over) · document-repositories.js ($or de bson.Regex con regexp.QuoteMeta)',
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
        why: 'catalog-search: FS-7 a FS-10 contra el adaptador de database/sql. Falsado: finder-search-literal en FS-7, en los dos motores'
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
    emitter: 'src/scaffold/rest-support.js (pageableParam/sortParam con el sortable del endpoint, invalidSortError, listParam) · endpoints.js · persistence.js (orderCollations en la baseline de goose, también en el id de texto) · cache.js (sortKey, página y tamaño en la clave)',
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
        why: 'catalog-search: SO-1 a SO-11 en internal/httpapi/search_sort_probe_test.go (pageableParam no se exporta), el orden de FS-* contra el motor y la collation de cada columna ordenable comparada con el diseño, en PostgreSQL y MySQL. Falsado: los cuatro so-* en los dos motores, y order-collation en FS-3 y FS-9 en MySQL y por la comparación del esquema en los DOS motores'
      },
      document: {
        state: 'verificado',
        net: 'doc-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo: SO-1 a SO-11 contra el pageableParam emitido. Falsado con los cuatro so-*. Sin collation: MongoDB compara el texto por bytes'
      }
    }
  }
};

/** Todas las celdas, aplanadas: { id, branch, cell }. */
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

/** Lo que keel-go todavía no genera, con el incremento que lo trae (ninguno desde el 16). */
export function pending() {
  const rows = Object.entries(MECHANISMS).filter(([, row]) => row.pending).map(([id, row]) => ({ id, branch: null, pending: row.pending }));
  const branches = cells().filter(({ cell }) => cell.pending).map(({ id, branch, cell }) => ({ id, branch, pending: cell.pending }));
  return [...rows, ...branches];
}
