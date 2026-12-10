// La matriz de paridad: qué genera keel-spring en cada rama, quién lo EJECUTA, y si esa red
// está falsada.
//
// Por qué existe. El MVP no promete «soporta tres motores»: promete que el mismo diseño produce
// un servidor equivalente en los tres. Esa promesa la sostiene hoy un reparto muy desigual de
// evidencia —de 28 corridas en vivo, 20 sobre PostgreSQL— y, sobre todo, un montón de código que
// se genera para las dos ramas y solo se ha ejecutado en una. El modo de fallo no es un error: es
// que una rama se queda atrás de la otra **en silencio**. Ha pasado, contado, ocho veces:
//
//   · el relay del outbox partía la transacción en la rama relacional y la documental no lo tuvo
//     nunca dentro;
//   · la guarda del value object opcional la tenía la documental y no la relacional;
//   · el `Sort` del reclamo de cola lo tenía la relacional y no la documental;
//   · `reconciliationAgingSection` exigía literales SQL a todos los motores, así que un diseño
//     documental con `reconciledBy` se quedaba sin `ageForReconciliation` y no podía tener el
//     escenario que `crossrefs.js` le EXIGE;
//   · la purga del outbox documental era un método derivado con dos criterios sobre el mismo
//     campo: compilaba, arrancaba, y el cron moría en cada pasada sin decir nada;
//   · la nota del stub del barrido decía «UPDATE condicional» también sobre Mongo, mandando al
//     agente a buscar un `@Modifying` donde hay un `findAndModify`;
//   · `mongoEval` no envolvía el script en un `print(...)`, así que `pendingOutboxRows()` leía
//     cadena vacía como CERO y `awaitOutboxDrained` no esperó en NINGUNA corrida documental;
//   · y `mongo-check`, la red que existe justo para eso, ponía su propio `print(` alrededor de
//     cada consulta: medía el predicado y jamás el transporte — se medía a sí misma.
//
// Los ocho se encontraron de uno en uno, casi siempre porque una persona apuntó una corrida a ese
// sitio. Esto es lo que convierte «apuntar bien» en «enumerar».
//
// ─── Las tres columnas, y por qué la tercera ────────────────────────────────
//
// `state` dice qué hay generado. `net` dice QUIÉN lo ejecuta — no quién lo compila ni quién
// compara sus cadenas: los tests comparan texto, `java-syntax` tokeniza y javac da por bueno
// cualquier JPQL sintácticamente válido, así que un predicado que no casa con nada pasa las tres
// redes y reclama cero filas sin fallar.
//
// `falsified` es la que costó aprender. Una red que nunca se ha roto a propósito no distingue
// «no hay errores» de «no mira»: `mongo-check` llevaba meses en verde midiendo una copia de sí
// misma. Una fila con `falsified: false` declara una red que existe y que nadie ha comprobado que
// pueda ponerse roja — es una promesa, no una medición, y por eso exige `why`.
//
// ─── Alcance deliberado ─────────────────────────────────────────────────────
//
// Aquí SOLO están los mecanismos cuyo código se BIFURCA por modelo de persistencia o por motor.
// Es donde vive «una rama se queda atrás de la otra», que es lo que esta matriz existe para hacer
// visible, y es lo que el test de paridad puede comprobar generando los pares byte a byte.
//
// Lo que NO está, a propósito: las capacidades cuyo código no se bifurca (correo, clientes HTTP,
// storage, caché). Su código es el mismo en los tres motores, así que no hay paridad de RAMAS que
// vigilar — lo desigual ahí es la evidencia EN VIVO (sobre MySQL no ha corrido nunca ninguna de
// las cuatro), y eso es un inventario de corridas, no de ramas. Meterlo aquí mezclaría dos cosas
// que se comprueban de formas distintas y dejaría media tabla sin poder verificar.

import { MECHANISM_CATALOG } from '@keel-system/keel-core/gen/mechanisms';

export { MODELS, STATES, NETS, PAIRS, MECHANISM_CATALOG } from '@keel-system/keel-core/gen/mechanisms';

/**
 * El `title` y el `axis` de cada fila viven en el catálogo neutral (keel-core/gen/mechanisms), que
 * comparten todos los generadores; aquí está lo de keel-spring: emisor, porqué, paridad y celdas.
 *
 * Una fila por mecanismo. `axis` dice qué granularidad tiene su bifurcación:
 *
 *   model   el código cambia con `persistence.default.model` (relational | document).
 *   engine  el código cambia con el MOTOR concreto dentro del modelo relacional.
 *
 * `coverage` se indexa por modelo o por motor según el `axis`.
 *
 * Un marcador que empieza por `file:` afirma que ESE ARCHIVO EXISTE; cualquier otro afirma que
 * ese texto aparece en el árbol. La distinción no es cosmética y costó el primer rojo de este
 * mecanismo: un proyecto documental no trae `infra/export-schema.sh` —correcto— pero siete
 * documentos suyos lo MENCIONAN, así que buscarlo como texto da positivo. Mención no es
 * declaración, que es la misma lección que `ageForReconciliation` ya había dejado escrita.
 *
 * `parity` es lo que convierte la tabla en una comprobación. Un mecanismo del eje de modelo
 * declara con qué PAR se mira y, para cada rama, los `markers` que tienen que aparecer en el
 * árbol generado — subcadenas, no regexes, por la misma razón por la que los patrones del gate de
 * idempotencia se escriben con clases entre corchetes: un escape mal puesto no falla, aborta la
 * comprobación, y eso es indistinguible de un verde.
 *
 * Los marcadores comprueban PRESENCIA, no corrección. La corrección de cada mecanismo la miden
 * sus redes (`store-check`, `claim-check`, `mongo-check`) y sus tests de forma; lo que aquí se
 * caza es la otra familia entera, la que nunca tuvo red: **una rama deja de emitir algo y nadie
 * se entera**. Las ocho asimetrías de la cabecera son todas de esa familia.
 *
 * Y la regla que hace que esto no se pueda rellenar a medias: toda celda que no sea
 * `no-aplica` necesita sus marcadores. No se puede declarar que un mecanismo se bifurca por
 * modelo y decir solo cómo se ve en una de las dos ramas — que es, literalmente, la forma que
 * tenían los ocho fallos.
 *
 * Una celda `degradado` lleva además un bloque `degraded`: qué GARANTÍA pidió el diseño, qué
 * pasa de verdad sobre este motor, y cuáles son las salidas. No es prosa decorativa: es lo único
 * que el diseñador recibe a cambio de la garantía que no va a tener, y por eso viaja dos veces —al
 * avisar en `build` y a `docs/keel/engine-limits.md` del proyecto generado, que es donde sigue
 * estando dentro de seis meses, cuando el aviso de consola ya no lo recuerde nadie.
 *
 * `appliesWhen` es el id del predicado que decide si la degradación LE TOCA a este diseño: una
 * garantía que el diseño no pidió no se degrada, y anunciarla sería ruido. El id se resuelve en
 * `src/scaffold/engine-limits.js` y no aquí, porque evaluarlo necesita el modelo ya construido y
 * esta tabla es dato.
 *
 * Un mecanismo sin par lo dice con `parity: { skip, test }`: `skip` es el motivo y `test` el
 * archivo que lo cubre en su lugar. La reconciliación es el caso: sus sujetos son dos diseños
 * DISTINTOS (`stock-reservation` y `asset-vault`), no un par, así que la propiedad que el par
 * garantiza gratis allí la garantiza un test dedicado.
 */
const SPRING_MECHANISMS = {
  'runtime-panel': {
    emitter: 'src/scaffold/observability-assets.js',
    why:
      'El pool NO es el mismo en las dos ramas —Hikari frente al del driver de Mongo— y el modo de fallo es el ' +
      'de siempre, pero en el sitio donde más duele: una consulta a una serie que ese modelo no publica no da ' +
      'error, deja el panel VACÍO justo donde se mira cuando algo va lento, y su alerta no dispara nunca.',
    parity: {
      pair: 'notification-mailer',
      // El panel y las alertas solo existen con telemetría; sin el stack, esta fila no tendría
      // nada que mirar y el test pasaría sin medir.
      stack: { telemetry: 'otel' },
      markers: {
        relational: ['hikaricp_connections_pending', 'KeelConnectionPoolSaturated'],
        document: ['mongodb_driver_pool_waitqueuesize', 'KeelConnectionPoolSaturated']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['postgresql'],
        falsified: true,
        why:
          'renombrada la serie de saturación de Hikari conservando la forma —en el vocabulario Y en el marcador de ' +
          'paridad, que es la mutación realista: la que ocurre cuando cambia el registro de métricas—, los tres ' +
          'tests estáticos siguen VERDES y TEL-11 cae, él solo. Ese contraste es la medición: el cruce de ' +
          '`npm test` compara el panel con el vocabulario, o sea el vocabulario consigo mismo'
      },
      document: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['mongodb'],
        falsified: true,
        why:
          'la misma mutación sobre la serie de cola de espera del driver de Mongo: estáticos en verde y TEL-11 en ' +
          'rojo, él solo. Las dos ramas se falsaron por separado a propósito — una sola habría dejado a la otra ' +
          'con una red que nadie ha comprobado que pueda ponerse roja'
      }
    }
  },

  'outbox-relay': {
    emitter: 'src/scaffold/outbox.js',
    why: 'El único mecanismo cuya promesa es que no se pierde nada, y sus dos ramas no se parecen: JPQL con lease sobre next_attempt_at frente a findAndModify.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        // El bean aparte existe porque un @Transactional invocado desde la misma clase no pasa
        // por el proxy: sin él, la publicación vuelve a caer dentro de la transacción.
        relational: ['class OutboxRelayStore', 'claimBatch'],
        // La rama documental nunca tuvo la publicación dentro, así que aquí lo que se afirma es
        // el reclamo a solas.
        document: ['findAndModify(', 'claimPending']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'store-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'diez mutaciones; quitar el scheduleNextAttempt(leaseUntil) o invertir el operador del backoff caen en sus casos'
      },
      document: {
        state: 'verificado',
        net: 'store-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'ocho mutaciones; quitarle al claimPending su criterio sobre claimed_at cae en el caso de la exclusión'
      }
    }
  },

  'idempotency-request': {
    emitter: 'src/scaffold/http-idempotency.js',
    why: 'Una carrera perdida que no se traduzca a su code acaba en 500 justo en el caso que menos se reproduce a mano.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['class JpaIdempotencyStore', 'IdempotencyConflictException'],
        document: ['class MongoIdempotencyStore', 'IdempotencyConflictException']
      }
    },
    coverage: {
      relational: { state: 'verificado', net: 'store-check', engines: ['postgresql', 'mysql'], falsified: true, why: 'la purga invertida cae en su caso' },
      document: { state: 'verificado', net: 'store-check', engines: ['mongodb'], falsified: true, why: 'idem en la rama documental' }
    }
  },

  'idempotency-consume': {
    emitter: 'src/scaffold/idempotency.js',
    why: 'Una clave compuesta sin su handlerId deduplica de MÁS y descarta mensajes que nadie procesó, sin excepción, sin log y sin métrica.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['ProcessedEventJpaRepository', 'class ProcessedEventWriter'],
        document: ['ProcessedEventMongoRepository', 'class ProcessedEventWriter']
      }
    },
    coverage: {
      relational: { state: 'verificado', net: 'store-check', engines: ['postgresql', 'mysql'], falsified: true, why: 'construir la clave con un handlerId constante cae en el caso de los dos handlers' },
      document: { state: 'verificado', net: 'store-check', engines: ['mongodb'], falsified: true, why: 'idem' }
    }
  },

  'reconciliation-claim': {
    emitter: 'src/scaffold/reconciliation-claim.js',
    why: 'Sus dos mitades son un JPQL de candidatos y un UPDATE condicional (o su Criteria), y ninguna pasa por javac de forma útil.',
    parity: {
      skip: 'su sujeto NO es un par byte a byte sino dos diseños distintos (stock-reservation relacional y asset-vault documental), así que la identidad que hace del par un instrumento aquí no existe',
      test: 'test/reconciliation-shape-coverage.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'store-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'la segunda pasada inmediata ata las dos mitades; además destapó que el READ_COMMITTED es PORTANTE en MySQL (gap locks)'
      },
      document: { state: 'verificado', net: 'store-check', engines: ['mongodb'], falsified: true, why: 'su sujeto es asset-vault; lo vigila reconciliation-shape-coverage.test.js porque aquí NO hay par byte a byte' }
    }
  },

  'sweep-claim-queue': {
    emitter: 'src/scaffold/claim.js',
    why: 'Un predicado que no casa con nada compila, arranca y reclama cero filas sin fallar.',
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: ['claimForDispatchJobsRunning', '@Modifying'],
        document: ['claimForDispatchJobsRunning', 'findAndModify(']
      }
    },
    coverage: {
      relational: { state: 'verificado', net: 'claim-check', engines: ['postgresql', 'mysql', 'mariadb'], falsified: true, why: 'romper el UPDATE condicional cae exactamente un caso' },
      document: { state: 'verificado', net: 'claim-check', engines: ['mongodb'], falsified: true, why: 'ahí la exclusividad se mide llamando al adaptador dos veces: no hay SELECT de candidatos delante' }
    }
  },

  'sweep-claim-rescue': {
    emitter: 'src/scaffold/claim.js',
    why: 'NULL < :cota no es falso, es UNKNOWN: una fila reclamada sin reloj no vuelve a entrar en ningún lote nunca.',
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: ['claimForStalledDispatchJobsDone', 'staleBefore'],
        document: ['claimForStalledDispatchJobsDone', 'staleBefore']
      }
    },
    coverage: {
      relational: { state: 'verificado', net: 'claim-check', engines: ['postgresql', 'mysql', 'mariadb'], falsified: true, why: 'romper la cota cae su caso; romper la derivación de la columna del arnés cae sus tres' },
      document: { state: 'verificado', net: 'claim-check', engines: ['mongodb'], falsified: true, why: 'par job-dispatch / job-dispatch-mongo, vigilado por rescue-shape-coverage.test.js' }
    }
  },

  'guard-claim': {
    emitter: 'src/scaffold/claim.js',
    why: 'Su fallo no produce ningún error —el servidor responde 2xx las dos veces— sino un segundo correo a una persona real.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['claimForSendAcceptedNotification', '@Modifying'],
        document: ['claimForSendAcceptedNotification', 'findAndModify(']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'claim-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'quitarle la condición de estado al @Modifying cae en los dos casos que existen para eso, y cae en LOS DOS motores: era la única celda de rama que le faltaba a MySQL por ejecutar'
      },
      document: { state: 'verificado', net: 'claim-check', engines: ['mongodb'], falsified: true, why: 'idem sobre el findAndModify; par notification-mailer / -mongo, vigilado por guard-claim.test.js' }
    }
  },

  'harness-db-probes': {
    emitter: '../keel-core/src/lib/gen/mongo-probes.js · src/lib/claim-probes.js · src/scaffold/integration-tests.js',
    why: 'Fabrican la PRECONDICIÓN de los escenarios. Una sonda que no casa deja el escenario en verde sin haber atascado, envejecido ni contado nada.',
    parity: {
      pair: 'job-dispatch',
      markers: {
        // La DECLARACIÓN, no la mención: estos nombres aparecen en el javadoc de otros helpers, y
        // buscar la cadena a secas ya dio verde una vez sobre un arnés que no los emitía.
        relational: ['void stallInFlight(', 'void putInFlight(', 'long inFlightWithoutClock('],
        document: ['void stallInFlight(', 'void putInFlight(', 'long inFlightWithoutClock(']
      }
    },
    coverage: {
      relational: { state: 'verificado', net: 'claim-check', engines: ['postgresql', 'mysql', 'mariadb'], falsified: true, why: 'una columna que EXISTE pero no es la buena es el rojo silencioso, y cae' },
      document: {
        state: 'verificado',
        net: 'mongo-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'y el TRANSPORTE también, desde que mongo-check dejó de poner su propio print(: sin el envoltorio del arnés, el check ni arranca'
      }
    }
  },

  'schema-baseline': {
    emitter: 'src/scaffold/migrations.js',
    why: 'El esquema y el mapeo no pueden divergir porque el baseline se EXPORTA, no se escribe. Lo que ninguna red hace es aplicarlo.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['file:infra/export-schema.sh', 'file:src/main/resources/application-schema-export.yaml'],
        document: []
      }
    },
    coverage: {
      relational: {
        state: 'razonado',
        net: 'corrida',
        engines: ['postgresql', 'mysql'],
        falsified: false,
        why: 'el agente de calidad lo revisa en ESTÁTICO y devuelve baselineTested: PENDING a propósito — probarlo en vivo exige borrar el volumen de la misma base sobre la que corre su no-regresión, así que la prueba es del diseñador. Exportado en vivo sobre postgresql y mysql; sobre mariadb, sqlserver y oracle no lo ha exportado nadie'
      },
      document: { state: 'no-aplica', net: 'ninguna', engines: [], falsified: false, why: 'sin esquema no hay baseline: su equivalente son los índices, y esos sí se verifican en vivo' }
    }
  },

  'transient-write-conflict': {
    emitter: 'src/scaffold/mediator.js',
    why:
      'En una transacción de MongoDB el perdedor de dos escrituras sobre el mismo documento no espera: aborta con un ' +
      'WriteConflict transitorio que llegaba al catch-all como 500, donde el relacional da el error DECLARADO. Lo encontró ' +
      'el careo de notification-mailer-mongo (FL-TPL-003 y FL-TPL-011, hallazgo 7 de R9). La rama relacional se dio por ' +
      '«no-aplica» con el argumento de que el motor serializa, y es falso para un INTERBLOQUEO: dos transacciones que toman ' +
      'filas en orden inverso, y el motor aborta a una (40P01, 1213, 1205, ORA-00060) — también al 500. Se cerró el 2026-10-05.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['retryingWriteConflicts(', 'PessimisticLockingFailureException', 'WRITE_CONFLICT_ATTEMPTS'],
        document: ['retryingWriteConflicts(', 'TRANSIENT_TRANSACTION_ERROR_LABEL', 'WRITE_CONFLICT_ATTEMPTS']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'store-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'MediatorStoreCheckTest construye el UseCaseMediator GENERADO y cruza dos filas del outbox desde dos hilos: el motor ' +
          'interbloquea de verdad y con el reintento las dos escrituras terminan (3 intentos). Falsado quitando el reintento ' +
          'relacional: en PostgreSQL sale «deadlock detected» como CannotAcquireLockException, que es lo que el clasificador ' +
          'reconoce. Sobre mariadb, sqlserver y oracle no lo ha ejecutado nadie'
      },
      document: {
        state: 'razonado',
        net: 'mongo-check',
        engines: ['mongodb'],
        falsified: false,
        why:
          'la PREMISA sí se ejecuta: MONGO-10 provoca el conflicto entre dos sesiones de un mongod real y afirma el código 112 con ' +
          'la etiqueta TransientTransactionError, y que reintentar pasa sobre lo confirmado (falsado cambiando la etiqueta). El ' +
          'Java del reintento lo compila compile-check y no lo ejecuta nadie: el main recién generado no arranca sin el agente. ' +
          'Se cierra con una corrida sobre Mongo que pise FL-TPL-003 o FL-TPL-011'
      }
    }
  },

  'document-indexes': {
    emitter: 'src/scaffold/document-indexes.js',
    why: 'Salen enteros del diseño, así que un índice que no se cree deja sin sostener un invariante que el diseño declaró.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: [],
        document: ['class MongoIndexConfig', 'PartialIndexFilter', 'file:infra/export-indexes.sh']
      }
    },
    coverage: {
      relational: { state: 'no-aplica', net: 'ninguna', engines: [], falsified: false, why: 'su equivalente es el baseline' },
      document: {
        state: 'verificado',
        net: 'index-check',
        engines: ['mongodb'],
        falsified: true,
        why:
          'la rama documental de `index-check` ejecuta el ApplicationRunner que build escribió y comprueba que los índices QUEDEN creados, ' +
          'dos veces —que es lo que ocurre en cada arranque— y una tercera con el índice ya presente con otra forma, donde lo que se mide no ' +
          'es Mongo sino que el generador deje LLEGAR el fallo: un try/catch alrededor del bloque cambiaría un arranque que muere a gritos por ' +
          'una aplicación que levanta con el invariante sin sostener, y esa permuta ya costó una corrida en la rama relacional. Antes de esto su ' +
          'única evidencia era una corrida, no repetible en CI. Además el agente de calidad los verifica EN VIVO con export-indexes.sh dentro del ' +
          'pipeline, y su indexesTested nunca sale PENDING. [historico] corrida notification-mailer-mongo: quitarle el .partial(...) al índice ' +
          'condicionado tumba cuatro escenarios de plantilla'
      }
    }
  },

  'partial-unique-index': {
    appliesWhen: 'partialUniqueIndexes',
    emitter: 'src/scaffold/migrations.js · src/scaffold/document-indexes.js',
    why: 'No es una unicidad de columnas: sin la condición hay que elegir entre no poder tener dos versiones o no garantizar nada. Y es el único sitio donde el mismo diseño obtiene una garantía DISTINTA según el motor.',
    coverage: {
      postgresql: {
        state: 'verificado',
        net: 'index-check',
        falsified: true,
        why: "falsado el 2026-09-08 por `index-check`, que es lo que lo saca de depender de una corrida: quitandole al indice su clausula WHERE —o sea emitiendo la constraint unica normal, que se crea igual de bien— cae el caso `historia`, que es el que separa el invariante declarado de su CONTRARIO. [historico] ejercitado el 2026-09-07 sobre la corrida mail-rabbit, y por primera vez con el indice DE VERDAD en vigor: hasta entonces su predicado iba en minusculas (= active contra una columna que guarda ACTIVE), asi que indexaba cero filas y tapaba debajo un segundo defecto. Verificado en las dos direcciones: con el contrato de orden puesto (flushPendingWrites entre las dos escrituras) FL-TPL-001-B/-C/-D en verde y como maximo una fila ACTIVE por clave en la base; quitando SOLO esa llamada, los tres en rojo con 409 en el camino feliz. Y el gate acompana: la familia conditionalUniqueness sale OK con la llamada y KO sin ella, con el mismo sujeto. Y CON UN AGENTE DELANTE el 2026-09-07 (corrida-mail-postgres, 29 OK / 0 fallos): el agente leyo la nota del stub y puso flushPendingWrites() ENTRE las dos escrituras, el gate paso de KO a OK por el camino correcto, el indice quedo intacto con su predicado, y la base cerro con cero claves con mas de una fila ACTIVA. Es la primera vez que FL-TPL-001-B/-C/-D salen verdes con el indice EN VIGOR"
      },
      mongodb: {
        state: 'verificado',
        net: 'index-check',
        falsified: true,
        why:
          'partialFilterExpression, y desde el 2026-09-09 con red repetible en vez de una corrida: la rama documental de `index-check` ' +
          'ejecuta el MongoIndexConfig GENERADO —no una redaccion suya en mongosh, que mediria una copia de si mismo— desde un JUnit ' +
          'dentro del proyecto, sobre notification-mailer-mongo, en 8 casos medidos y 1 que no aplica (la opacidad: sin Hibernate ni ' +
          'introspeccion JDBC no hay getIndexInfo que pueda quedarse ciego, y se dice en voz alta en vez de omitirse). Contesta las mismas ' +
          'preguntas que la rama relacional con los MISMOS ids, y dos diferencias que no son cosmeticas: aqui la clave natural esta VIVA ' +
          'sobre la misma coleccion, asi que cada rechazo tiene que NOMBRAR el indice que lo produjo (un E11000 a secas no distingue al ' +
          'condicionado del natural, y exclusividad saldria verde sin medir nada), y por eso `independencia` puede ademas comprobar que el ' +
          'condicionado no desplazo al natural, que en el sustrato desnudo de la rama relacional no se puede. ' +
          'FALSADO TRES VECES el 2026-09-09, cada una conservando la forma: (a) quitandole el .partial(...) al indice —o sea emitiendo la ' +
          'constraint unica normal, que se crea igual de bien— cae `historia` con el E11000 del PROPIO indice condicionado, que es el ' +
          'invariante CONTRARIO al declarado, y arrastra `independencia` y el caso del redespliegue; (b) haciendo que storedWhenValue ' +
          'devuelva el literal del diseno en minusculas cae el caso del LITERAL, y SOLO ese; (c) envolviendo el bloque de createIndex en un ' +
          'try/catch que traga cae el caso del REDESPLIEGUE, y solo ese. ' +
          'DOS lecciones de esa medicion, y las dos son sobre el check: (1) la prediccion decia que (b) tumbaria tambien `exclusividad`, y ' +
          'es FALSO y esta bien que lo sea — los casos de efecto insertan BSON crudo con el valor que el propio filtro nombra, asi que miden ' +
          'el EFECTO del indice en sus propios terminos; que esos terminos sean los del almacen es otra pregunta y tiene su caso. Es el mismo ' +
          'reparto que en relacional, donde el sustrato usa las columnas del spec y el nombre de la columna lo mide mapping-check. (2) en su ' +
          'primera version el caso del literal construia el documento con `spec.partialFilter.equals`, o sea con la mitad que tenia que ' +
          'verificar: se media a si mismo. Lo destapo el sabotaje (b), que en vez de poner el caso en rojo dejo la CLASE sin compilar y mato ' +
          'el runner con exit 2 —«el check no pudo correr», que no es lo mismo que «el generador esta mal»—. Hoy la constante Java sale del ' +
          'ENUM del diseno, que es la via independiente: es literalmente lo que name() devuelve, o sea lo que Spring Data escribe. ' +
          '[historico] falsado antes en la corrida notification-mailer-mongo quitandole el .partial(...)'
      },
      sqlserver: { state: 'razonado', net: 'ninguna', falsified: false, why: 'tiene índice filtrado y se emite, pero ninguna corrida ha usado SQL Server' },
      mysql: {
        state: 'verificado',
        net: 'index-check',
        falsified: true,
        why: "no tiene indices parciales, pero SI columnas generadas y la regla de que un indice unico no restringe las filas con NULL: el discriminador `<indice>_flag GENERATED ALWAYS AS (CASE WHEN <cond> THEN 1 END) STORED` vale 1 dentro de la condicion y NULL fuera, y entra en el indice POR SU NOMBRE. Estuvo `degradado` hasta el 2026-09-08 dando por hecho que esa columna era una decision con coste que el generador no toma sola. Se probo antes la forma sin columna —una key part FUNCIONAL, `(CASE WHEN <cond> THEN 1 END)`, que no anade superficie al esquema— y se DESCARTO al medirla: una key part sin nombre de columna es opaca a `DatabaseMetaData#getIndexInfo`, asi que con `ddl-auto: update` Hibernate aborta la carga del ApplicationContext al reconciliar sus @UniqueConstraint (no en el primer arranque sino en el SEGUNDO, y en cada replica nueva), y su unica mitigacion —`unique_constraint_strategy: SKIP`— resulto PEOR que el fallo: en MySQL los @UniqueConstraint se crean por ALTER TABLE dentro de esa misma reconciliacion, asi que saltarsela no los conserva, IMPIDE QUE EXISTAN. Medido sobre volumen limpio (con SKIP, `uk_<tabla>_natural` no aparece) y destapado por `FL-TPL-001-E`. Por eso `index-check` no admite «opaco pero mitigado»: PROHIBE la opacidad. Verificado contra mysql:8.0.46 y falsado TRES veces: sin el discriminador cae `historia` con el 1062 del propio indice (es la constraint unica normal, o sea el invariante CONTRARIO al declarado); con el guardia preguntando por otro nombre cae `idempotencia` en la SEGUNDA pasada con «Duplicate key name» —la primera sigue verde, que es por lo que hay que ejecutarlo dos veces—; y el mismo sabotaje del predicado cae igual en PostgreSQL, o sea que la red no es de un motor. Y el 2026-09-08 se falso ademas el ESCENARIO sobre MySQL —que es otra cosa que el indice—: comentando el `flushPendingWrites()` del handler que releva caen TRES (`FL-TPL-001`, `-B`, `-D`), el primero con `409 TEMPLATE_ALREADY_ACTIVE` donde esperaba 200, que es la firma exacta del contrato de orden roto, y el gate da `conditionalUniqueness` en KO. Ese contrato solo se habia medido con agente sobre PostgreSQL"
      },
      mariadb: {
        state: 'degradado',
        degraded: {
          guarantee: "como máximo una fila por la clave declarada mientras esté en el estado que la condición nombra (persistence.entities.<E>.indexes con `when`)",
          consequence: "el índice NO se crea, así que la unicidad condicionada se queda ENTERA en el caso de uso — y la comprobación previa de un handler no cierra la ventana de dos peticiones simultáneas: dos publicaciones a la vez dejan dos filas activas y el invariante que el diseño declaró no lo sostiene nadie",
          ways: [
            "una columna generada que valga NULL fuera de la condición, con una constraint única encima (un índice único ignora los NULL)",
            "un bloqueo explícito en el caso de uso que publica",
            "aceptar la ventana: si el flujo real no tiene concurrencia sobre esa clave puede ser la decisión correcta, pero tomada y no heredada",
          ]
        },
        net: 'ninguna',
        falsified: false,
        why: 'tampoco tiene índices parciales; misma degradación anunciada que MySQL, y la misma salida disponible (columna generada que valga NULL fuera de la condición) que el generador no elige solo'
      },
      oracle: {
        state: 'degradado',
        degraded: {
          guarantee: "como máximo una fila por la clave declarada mientras esté en el estado que la condición nombra (persistence.entities.<E>.indexes con `when`)",
          consequence: "el índice NO se crea, así que la unicidad condicionada se queda ENTERA en el caso de uso — y la comprobación previa de un handler no cierra la ventana de dos peticiones simultáneas: dos publicaciones a la vez dejan dos filas activas y el invariante que el diseño declaró no lo sostiene nadie",
          ways: [
            "un índice único sobre una expresión CASE que devuelva NULL fuera de la condición",
            "un bloqueo explícito en el caso de uso que publica",
            "aceptar la ventana, dicho en voz alta",
          ]
        },
        net: 'ninguna',
        falsified: false,
        why: 'no tiene índice parcial declarativo; la salida clásica ahí es un índice sobre una expresión CASE que devuelva NULL fuera de la condición, y vale lo mismo: es una decisión con coste, no un default'
      }
    }
  },

  'unique-collation': {
    appliesWhen: 'uniqueTextColumns',
    emitter: 'src/lib/type-mapper.js · src/lib/stack-catalog.js',
    why: "La unicidad de una columna de texto NO significa lo mismo en todos los motores y el diseno no puede decir cual quiere. Medido el 2026-09-09 con las dos bases en pie: MySQL 8 (`utf8mb4_0900_ai_ci`) RECHAZA 'acme-1' como duplicado de 'ACME-1'; PostgreSQL (`en_US.utf8`) deja convivir las dos filas. El mismo diseno produce dos garantias distintas y en SILENCIO: nada falla, nada se registra, y la fila que el diseno consideraba nueva no entra. Se fuerza la collation sensible donde el motor pliega en vez de degradar, porque la promesa del MVP es equivalencia entre motores y el diseno tampoco puede pedir lo contrario. Lo que NO se promete es el ORDEN: la collation tambien decide el ORDER BY, y del lado de PostgreSQL depende del locale de la base, que elige quien despliega.",
    coverage: {
      postgresql: {
        state: 'verificado',
        // SIN falsar, y dicho como lo que es. La red corre aqui y pasa, pero ninguna mutacion del
        // GENERADOR la pone roja: a PostgreSQL no se le emite nada, asi que no hay nada que romper.
        // Lo unico que la volveria roja es que el motor empezara a plegar la caja, que no esta en
        // nuestra mano. La rama que si se falsa es la de MySQL, y es la que importa.
        falsified: false,
        net: 'mapping-check',
        why: 'sensible por defecto: no se le emite nada. Es la rama NEGATIVA de la red y se corre igual —`mapping-check job-dispatch` en 3/3—: la misma asercion que sobre MySQL, que ahi pasa sin ayuda de nadie. Eso es lo que la convierte en referencia en vez de en suposicion, pero no en una red falsada: no hay mutacion del generador que la ponga roja'
      },
      mysql: {
        state: 'verificado',
        net: 'mapping-check',
        falsified: true,
        why: "medido contra mysql:8.0 (`utf8mb4_0900_ai_ci` rechaza 'acme-1' como duplicado de 'ACME-1') y falsado en tres direcciones sobre el generador: quitandole al motor su collation declarada, perdiendo la cota del diseno dentro del columnDefinition —que la ensancharia a varchar(255) en silencio, el mismo defecto que ya costo un numeric(38,2)— y emitiendola a toda columna de texto en vez de solo a las unicas. Y falsado EN VIVO el 2026-09-09 sobre `job-dispatch` (Job.reference): quitandole a MySQL su collation declarada, `laUnicidadDistingueMayusculas` cae con «el motor plego la caja: 'A' se rechazo como duplicado de 'a'», y PostgreSQL sigue en 3/3 porque a el no se le emite nada. La ASERCION es la misma para los dos motores a proposito: es el generador quien tiene que hacer que MySQL se comporte como PostgreSQL, asi que un solo caso mide las dos ramas"
      },
      mariadb: {
        state: 'razonado',
        net: 'ninguna',
        falsified: false,
        why: 'misma familia que MySQL y misma collation declarada (`utf8mb4_bin`, que existe en las dos a diferencia de las `uca1400_*`, solo desde 10.10), pero nadie ha arrancado MariaDB en este repo: declarado sin ejecutar'
      },
      sqlserver: {
        state: 'razonado',
        net: 'ninguna',
        falsified: false,
        why: 'su collation de servidor por defecto (`SQL_Latin1_General_CP1_CI_AS`) tambien pliega —el CI es literalmente case-insensitive— y se le emite `Latin1_General_100_CS_AS`, pero nadie ha arrancado SQL Server: declarado sin ejecutar'
      },
      oracle: {
        state: 'razonado',
        net: 'ninguna',
        falsified: false,
        why: 'sensible por defecto como PostgreSQL, asi que no se le emite nada; razonado y no verificado porque nadie lo ha arrancado y esa afirmacion sobre el motor no la ha comprobado ninguna red'
      },
      mongodb: { state: 'no-aplica', net: 'ninguna', falsified: false, why: 'no hay DDL ni collation de columna que emitir' }
    }
  },

  'claim-dialect': {
    emitter: 'src/lib/claim-sql.js',
    why: 'Sin reparto el reclamo SIGUE siendo correcto —lo garantiza la escritura condicional— pero N-1 réplicas pierden su intento, y eso hay que decirlo en voz alta en vez de emitir un lock silencioso.',
    coverage: {
      postgresql: { state: 'verificado', net: 'claim-check', falsified: true, why: 'la carrera perdida (segundo reclamo devuelve 0) es un caso propio' },
      mysql: { state: 'verificado', net: 'claim-check', falsified: true, why: 'y aquí el READ_COMMITTED resultó PORTANTE, no una optimización: bajo REPEATABLE READ el reclamo de reconciliación muere en Lock wait timeout y el barrido no reclama nada, nunca' },
      mariadb: { state: 'verificado', net: 'claim-check', falsified: true, why: 'ejecutado —de ahí que su uuidLiteral se corrigiera— y falsado el 2026-09-07: rompiendo el UPDATE condicional del reclamo cae elSegundoReclamoDeLaMismaFilaDevuelveCero, que es el caso donde vive toda la exclusión mutua' },
      sqlserver: { state: 'razonado', net: 'ninguna', falsified: false, why: 'usa hints de tabla en vez de SKIP LOCKED, y van en otro sitio de la consulta. Declarado y no ejecutado: se cierra con claim-check --database=sqlserver' },
      oracle: { state: 'razonado', net: 'ninguna', falsified: false, why: 'declarado y no ejecutado. Su arnés además cambia de ESTRUCTURA (la sentencia viaja por archivo), y eso sí lo compila compile-check' },
      mongodb: { state: 'no-aplica', net: 'ninguna', falsified: false, why: 'findAndModify es atómico por documento: no hay página de candidatos que repartir' }
    }
  },

  'harness-sql-literals': {
    emitter: 'src/lib/stack-catalog.js',
    why: 'Donde no constan, el arnés NO emite stallInFlight, putInFlight, inFlightWithoutClock ni ageForReconciliation — y calla. Sobre ese motor, un diseño con rescate o con reconciledBy no puede tener el escenario que crossrefs.js le EXIGE.',
    coverage: {
      postgresql: { state: 'verificado', net: 'claim-check', falsified: true, why: 'lo ata engine-claim-coverage.test.js, que obliga a declarar CÓMO se sabe' },
      mysql: { state: 'verificado', net: 'claim-check', falsified: true, why: 'su uuidLiteral es UUID_TO_BIN porque la columna es binary(16); el literal en texto no casa y NO falla' },
      mariadb: { state: 'verificado', net: 'claim-check', falsified: true, why: 'la medición contradijo a la deducción: contra mariadb:11 la columna es uuid NATIVO, así que el literal es el texto entrecomillado' },
      sqlserver: {
        state: 'razonado',
        net: 'ninguna',
        falsified: false,
        why: 'sus literales están declarados en el catálogo y NADIE los ha ejecutado: si no casan, el UPDATE afecta a cero filas sin fallar y el escenario del rescate pasa en verde sin haber atascado nada. Se cierra con claim-check --database=sqlserver'
      },
      oracle: { state: 'razonado', net: 'ninguna', falsified: false, why: 'declarado sin ejecutar; su cliQueryForm: scriptFile sí lo compila compile-check' },
      mongodb: { state: 'verificado', net: 'mongo-check', falsified: true, why: 'aquí no hay literales SQL: lo que se mide son los scripts de mongosh y su transporte' }
    }
  },

  'telemetry-store-spans': {
    emitter: 'src/scaffold/gradle.js · src/scaffold/telemetry.js',
    why: 'La instrumentación del almacén es la única pieza de la telemetría que bifurca por modelo: en relacional la aporta datasource-micrometer por autoconfiguración, sin clase; en documental la registra TelemetryConfig con MongoObservationCommandListener. Perder una no rompe nada: la traza sigue llegando, con un hueco justo donde está el tiempo.',
    parity: {
      skip: 'la telemetría es una elección de STACK (telemetry: otel) y el par se genera sin ella, así que los marcadores no aparecerían en ninguna de las dos ramas; lo cubre un test que genera las dos ramas con la opción',
      test: 'test/telemetry.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'corrida',
        engines: ['postgresql'],
        falsified: false,
        why: 'MEDIDO el 2026-09-19 en la corrida e2e de stock-reservation con --telemetry otel: la app en contenedor (deploy/), PostgreSQL real y el colector con Grafana LGTM detrás. La traza de una confirmación llegó a Tempo con 22 spans y los de JDBC (connection/query/result-set) colgando del span del caso de uso. SIN FALSAR: no se probó ninguna mutación y no hay script que lo repita — es una corrida, no una red de CI. `npm run telemetry-check` NO cierra este hueco y conviene saberlo: arranca la app y mide lo que PUBLICA (las series del caso de uso, de storage y de correo, sus etiquetas, los exemplars y los interruptores), pero el span del almacén necesita una consulta DENTRO de un caso de uso, y el handler recién generado lanza antes de tocar la base'
      },
      document: {
        state: 'verificado',
        net: 'corrida',
        engines: ['mongodb'],
        falsified: false,
        why: 'MEDIDO el 2026-09-19 sobre notification-mailer-mongo con --telemetry otel, contra el Mongo de infra/ (replica set) y el mismo colector: el barrido programado dejó en Tempo el span notifications.findAndModify con db.system=mongodb colgando del span de su caso de uso, que es lo que registra MongoObservationCommandListener. SIN FALSAR, por lo mismo que la rama relacional: es una corrida, y `telemetry-check` tampoco llega aquí por el mismo motivo que en la relacional'
      }
    }
  },

  'folded-text': {
    emitter:
      'src/scaffold/persistence-members.js · src/scaffold/persistence-entities.js · src/scaffold/repositories.js · src/scaffold/document-entities.js · src/scaffold/document-repositories.js · src/scaffold/document-indexes.js · src/scaffold/text-fold.js',
    why:
      'La unicidad de un campo que pliega vive en la SOMBRA y no en el campo: si una rama deja de estamparla o de indexarla, `ACME` y `acme` vuelven a ser dos filas, sin error y sin que ningún escenario lo note salvo el que pruebe justo esa colisión.',
    parity: {
      skip: 'ningún par declara `compare` todavía —meterlo en uno movería la clave natural que miden index-check y store-check—, así que las dos ramas las cubre un test que genera las dos con la opción',
      test: 'test/catalog-run.test.js'
    },
    coverage: {
      relational: {
        state: 'razonado',
        net: 'ninguna',
        engines: ['postgresql'],
        falsified: false,
        why: 'generado y compilado por la forma, sin ejecutar contra un motor: la corrida `catalog` (2026-09-21) sostuvo en verde el MISMO patrón escrito a mano por el agente (name_normalized + constraint + plegado en toJpa) sobre postgresql, pero no el que emite build. Dueño: la siguiente corrida de catalog con DSL 2.14, o un caso de mapping-check que inserte `ACME` y `acme`'
      },
      document: {
        state: 'razonado',
        net: 'ninguna',
        engines: [],
        falsified: false,
        why: 'generado sin ejecutar: ninguna corrida documental ha declarado `compare`. Dueño: el mismo caso de mapping-check en su rama Mongo'
      }
    }
  },

  'persistence-adapter': {
    emitter:
      'src/scaffold/persistence-entities.js · src/scaffold/repositories.js · src/scaffold/document-entities.js · src/scaffold/document-repositories.js',
    why: 'Es la superficie más grande que se bifurca por modelo, y la única cuya red es COMPILAR: paginar sin desempate determinista repite una fila y omite otra, y eso compila igual de bien.',
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: ['class JobJpa', 'JobJpaRepository'],
        document: ['class JobDocument', 'JobMongoRepository']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'mapping-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: "la COTA de una columna esta medida desde el 2026-09-07 con mapping-check, sobre postgresql y mysql: un valor en el limite entra y uno de un caracter mas lo rechaza el motor. Falsado quitandole al @Column su length — el caso del exceso cae con «un valor de 33 caracteres entro en una columna declarada de 32», que es exactamente el defecto documentado (una columna compuesta a mano pierde length, nullable, precision/scale). Lo que sigue SIN medir es el resto del espejo: la escala del decimal, el value object aplanado, la tabla hija de una coleccion y el desempate de la paginacion — este ultimo se descarto a proposito como sujeto de ejecucion, porque sin desempate el orden que devuelve el motor es ARBITRARIO y no incorrecto, asi que el caso saldria verde por suerte mas veces de las que saldria rojo"
      },
      document: {
        state: 'verificado',
        net: 'mapping-check',
        engines: ['mongodb'],
        falsified: true,
        why: "el NOMBRE con el que se guarda un campo esta medido desde el 2026-09-07 con mapping-check. El sujeto es otro que en la rama relacional y no por gusto: en Mongo la cota de un texto no la impone el almacen, asi que medirla seria medir Bean Validation. Lo que si es del mapeo es que el Update del reclamo —que nombra la PROPIEDAD JAVA— acabe escribiendo el @Field. Se ejecuta el reclamo GENERADO y se lee el documento CRUDO: leerlo por el mapeo no serviria, porque Spring Data usa la misma anotacion para escribir y leer y un @Field equivocado pero consistente daria la vuelta entera sin que se note. Falsado haciendo que el Update nombre un campo que el mapeo no conoce: el caso cae y ensena el campo PARALELO al lado del que falta. Es la sonda que la corrida notification-mailer-mongo tuvo que anadir a mano (FL-SND-001-B), hecha repetible. Sigue SIN medir el resto del espejo documental: el subdocumento anidado de un value object y la hija de una coleccion"
      }
    }
  },
  deadline: {
    emitter: 'src/scaffold/timer.js · src/scaffold/entities.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js',
    why: 'Un rechazo tardío con < en vez de <= o un armado fuera de la transacción compilan igual de bien, y ningún escenario de un solo instante los ve: el precio es confirmar lo que el negocio daba por caducado, o un temporizador huérfano de una alta que revirtió.',
    parity: {
      pair: 'verification-codes',
      markers: {
        relational: ['timers.arm(TimerKinds.', 'jpa.getStatus()'],
        document: ['timers.arm(TimerKinds.', 'Document::getStatus']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'timer-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'verification-codes: DL-1 a DL-3 contra el método de transición del dominio y DL-4 contra el adaptador JPA en una transacción que confirma y otra que revierte. Falsado: dl-boundary y dl-no-guard caen en DL-2, dl-outside-tx en DL-4. dl-wrong-field no tiene sujeto en esta fixture (una sola marca de tiempo)'
      },
      document: {
        state: 'verificado',
        net: 'timer-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo: los mismos casos, con el armado en la sesión de MongoTransactionManager sobre un replica set real (sin el mongod embebido de flapdoodle: DL-4 lo hace fallable). Falsado: dl-boundary y dl-no-guard caen en DL-2. dl-outside-tx no tiene sabotaje aquí: el almacén documental no lleva una transacción propia con la que sacar el armado de la del caso de uso'
      }
    }
  },
  timer: {
    emitter: 'src/scaffold/timer.js',
    why: 'Las sentencias viajan dentro de literales Java y un reclamo que no casa con nada no falla: devuelve cero temporizadores y el plazo no vence nunca. Un arriendo de cero o un sondeador que no revalida tampoco rompen nada visible hasta que dos réplicas despachan lo mismo.',
    parity: {
      pair: 'verification-codes',
      markers: {
        relational: ['class JdbcTimerStore', 'SKIP LOCKED', '@Table(name = "keel_timer"'],
        document: ['class MongoTimerStore', 'findOneAndUpdate(', '$$NOW']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'timer-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'verification-codes: las sentencias de keel-core tal cual (JdbcClient sobre el DataSource de JPA), DL-5 a DL-10 y el recurrente de la purga (R1). Falsado: dl-no-lease cae en DL-6 y DL-7, dl-no-revalidate en DL-8 y DL-9. dl-app-clock no tiene sujeto: la instancia y la base comparten reloj en la máquina de la red'
      },
      document: {
        state: 'verificado',
        net: 'timer-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'verification-codes-mongo: findOneAndUpdate de uno en uno con $$NOW, el _id aplanado y entity_id/claim_token como texto. Medido: hello no se admite dentro de una transacción (error 263), así que la hora de la base sale de un $documents sobre la base sin la sesión; y List.of no admite el null de BSON. Falsado: dl-no-lease cae en DL-5, DL-6 y DL-7 (sin arriendo, el bucle de findOneAndUpdate vuelve a llevarse en el mismo lote el documento que acaba de reclamar), dl-no-revalidate en DL-8 y DL-9'
      }
    }
  },
  'timer-telemetry': {
    emitter: 'src/scaffold/timer.js · src/scaffold/config.js · src/scaffold/observability-assets.js',
    why: 'El retraso se lee con una consulta por almacén (las sentencias de keel-core en relacional, una agregación con $$NOW en documental) y un gauge que no casa con nada no falla: publica 0, el panel dice que el cronómetro va al día y la alerta no dispara nunca. Y un disparo sin su kind deja el p95 del panel sin nada por lo que agrupar.',
    parity: {
      pair: 'notification-mailer',
      // Las series solo existen con telemetría: sin el stack, ninguna rama tendría marcadores.
      stack: { telemetry: 'otel' },
      markers: {
        relational: ['Gauge.builder("keel.timer.lag.seconds"', 'class JdbcTimerStore', 'LAG_MS'],
        document: ['Gauge.builder("keel.timer.lag.seconds"', 'class MongoTimerStore', 'append("lagMs"']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['postgresql'],
        falsified: true,
        why: 'notification-mailer: TEL-16 con la app arrancada, el sondeador parado y la purga de keel_timer vencida hace 120 s según la base: el retraso publica ese valor, el gauge de aparcados existe, y una pasada deja el histograma keel_timer_tick_seconds con kind y desenlace. La sentencia del retraso es la de keel-core, medida en timer-sql-check contra PostgreSQL y MySQL con su sabotaje lag-all-kinds. Falsado: sin la etiqueta del kind en la observación cae TEL-16, él solo'
      },
      document: {
        state: 'verificado',
        net: 'telemetry-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'asset-vault: TEL-16 contra el Mongo de infra/. Falsado dos veces, cada sabotaje en TEL-16 y solo en él: la observación sin la etiqueta del kind, y la resta del retraso invertida ($oldest - $$NOW: el gauge publica 0 y el panel diría que el cronómetro va al día)'
      }
    }
  },
  'timer-purge': {
    emitter: 'src/scaffold/timer.js · src/scaffold/purge.js',
    why: 'Una purga que vuelve a correr en todas las réplicas no rompe nada visible —borrar es idempotente—: el precio es que cada réplica repite el mismo recorrido de la tabla a la vez, y nada lo dice. Y una purga que no arbitra con UNA fila (un kind por instancia, una fila por réplica) compila, arranca y purga igual.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['class OutboxEventPurgeTimer', 'implements RecurringTimerHandler', 'class JdbcTimerStore'],
        document: ['class OutboxEventPurgeTimer', 'implements RecurringTimerHandler', 'class MongoTimerStore']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'store-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'notification-mailer: dos réplicas (dos TimerPoller con sus propias instancias de cada <Tabla>PurgeTimer) sobre JdbcTimerStore contra el motor: una fila por purga (R1), un solo tick ejecutado (RC-1) y el rearme para el siguiente cron (R2). Falsado: timer-every-replica cae en R1 y RC-1. Los motores sin sentencias del cronómetro (MariaDB, SQL Server, Oracle) conservan el @Scheduled por réplica'
      },
      document: {
        state: 'verificado',
        net: 'store-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'notification-mailer-mongo: los mismos tres casos sobre MongoTimerStore en el replica set de infra/. Falsado: timer-every-replica cae en R1 y RC-1'
      }
    }
  },
  'timer-schedule': {
    emitter: 'src/scaffold/timer.js · src/scaffold/services.js · src/scaffold/claim.js · src/scaffold/reconciliation-claim.js',
    why: 'Un barrido que vuelve a correr en todas las réplicas, o que en una sola réplica hace una pasada por tick, compila, arranca y barre: el precio es un atraso que crece con la carga sin que nada lo diga, o N réplicas compitiendo por el mismo lote. Y un reclamo que no avisa del lote lleno deja el tick sin drenar, igual de callado.',
    parity: {
      pair: 'job-dispatch',
      markers: {
        relational: ['implements RecurringTimerHandler', 'SweepPass.claimed(candidates.size()', 'class JdbcTimerStore'],
        document: ['implements RecurringTimerHandler', 'SweepPass.claimed(claimed.size()', 'class MongoTimerStore']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'claim-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'job-dispatch: el <Operación>ScheduleTimer drena con el reclamo real contra el motor (DR-1 a DR-3, claim-check), falsado con drain-no-signal (DR-1) y drain-no-budget (DR-3); notification-mailer: dos réplicas aseguran y sondean el schedule y cada tick lo ejecuta una (R1, RC-1, R2, store-check), falsado con timer-every-replica. Los motores sin sentencias del cronómetro conservan el @Scheduled por réplica'
      },
      document: {
        state: 'verificado',
        net: 'claim-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'job-dispatch-mongo y notification-mailer-mongo: los mismos casos sobre MongoTimerStore y el findAndModify del reclamo, con los mismos sabotajes'
      }
    }
  },
  'timer-relay': {
    emitter: 'src/scaffold/outbox.js · src/scaffold/messaging.js · src/scaffold/integration-tests.js',
    why: 'Un relay que no despierta con el commit sigue entregando, solo que al sondeo de respaldo: nada falla, y la salida de cada evento pasa de milisegundos a decenas de segundos. Y uno que olvida el reintento de una fila que falló la deja esperando al respaldo en vez de a su backoff.',
    parity: {
      pair: 'notification-mailer',
      markers: {
        relational: ['class OutboxRelay implements SmartLifecycle', 'events.publishEvent(OutboxAppended.INSTANCE);', 'class OutboxPurge'],
        document: ['class OutboxRelay implements SmartLifecycle', 'events.publishEvent(OutboxAppended.INSTANCE);', 'class OutboxPurge']
      }
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'store-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'notification-mailer: el OutboxRelay emitido en marcha con el sondeo de respaldo a 600 s y el bridge emitido escribiendo la fila (RW-1 a RW-3, relay-wake-probes.js). Falsado: relay-no-wake cae en RW-1 y relay-no-retry en RW-3. La medición destapó el reintento truncado al milisegundo, que la pasada encontraba sin vencer y olvidaba'
      },
      document: {
        state: 'verificado',
        net: 'store-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'notification-mailer-mongo: los mismos tres casos sobre el relay documental, con los mismos sabotajes'
      }
    }
  },
  'conditional-write': {
    emitter:
      'src/scaffold/conditional-writes.js · src/scaffold/controllers.js · src/scaffold/services.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js · src/scaffold/cache.js · src/scaffold/security.js',
    why: 'Una comparación que acepta cualquier versión, un save que devuelve la versión de antes del flush o un conflicto de la ventana que sale como 412 compilan igual de bien, y ningún escenario de una sola escritura los ve: el precio es la actualización perdida entre dos peticiones, que es lo que la capacidad existe para impedir.',
    parity: {
      skip: 'ningún par byte a byte declara api.concurrency (catalog-extended la declara sobre updateProduct, pero no tiene gemela documental): los sujetos son los diseños derivados de keel-core/test/helpers/conditional-write-designs.js (catalog-conditional y catalog-conditional-mongo, el mismo diseño salvo el modelo), que miden también keel-dotnet, keel-nest y keel-go; la forma la fija test/conditional-writes.test.js, que la compara con keel-nest',
      test: 'test/conditional-writes.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'precondition-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'catalog-conditional y shop-conditional: CW-1 a CW-5 y CW-13 contra el adaptador JPA en PostgreSQL y MySQL, y CW-6 a CW-11 en el borde (MockMvc con el interceptor, el controller y el ApiExceptionHandler generados; CorsConfig; RedisOperationCache sobre un CacheManager en memoria). Medido aquí y no supuesto: Hibernate no sube @Version en un save sin cambios ni compara el lockVersion que el dominio trae sobre una entidad gestionada, así que el adaptador hace saveAndFlush y fuerza la versión nueva (forceNewVersion), y CW-5 se mide como en un handler, carga y guardado en una transacción. Falsado: cw-ignore-expected cae en CW-2, cw-stale-version en CW-4, cw-collapse-409 en CW-5 (en los dos motores), cw-delete-unversioned en CW-13 (el borrado condicional con la versión cargada, G116), cw-no-428 en CW-6, cw-weak-match en CW-7, cw-error-map en CW-8, cw-cache-etag en CW-11 y cw-cors en CW-9 (shop-conditional); cw-gate en test/conditional-writes.test.js (CW-12, el gate ejecutado con bash)'
      },
      document: {
        state: 'verificado',
        net: 'precondition-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-conditional-mongo: CW-1 a CW-5 y CW-13 contra el adaptador de Spring Data MongoDB en un replica set real, con las MISMAS sondas que la rama relacional (aquí save ya devuelve la versión nueva y comprueba la que trae el documento). Falsado: cw-ignore-expected cae en CW-2, cw-stale-version en CW-4, cw-collapse-409 en CW-5 y cw-delete-unversioned en CW-13 (G116)'
      }
    }
  },
  'read-scope': {
    emitter:
      'src/scaffold/read-scope.js · src/scaffold/finders.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js · src/scaffold/controllers.js · src/scaffold/services.js · src/scaffold/cache.js',
    why: 'Un listado que no suma el predicado, un total que cuenta filas ajenas, una carga por id que no compara, un claim ausente leído como «todo» o un camino que compara el campo equivocado compilan igual de bien y responden 200: su fallo es una fuga de datos (OWASP API1), no un error, y ningún escenario de un solo llamante lo ve.',
    parity: {
      skip: 'ningún par byte a byte declara reads (asset-vault, documental, y shop-api, relacional, los declaran desde el incremento 7 de PLAN-DSL-227-LECTURA-ACOTADA.md, pero ninguna tiene gemelo con el otro modelo): los sujetos son los diseños derivados de keel-core/test/helpers/read-scope-designs.js (vault-scoped y vault-scoped-mongo, el mismo diseño salvo el modelo; shop-scoped y conduit-scoped), que medirán también keel-nest, keel-dotnet y keel-go; la forma la fija test/read-scope.test.js',
      test: 'test/read-scope.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'read-scope-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'vault-scoped (el salto Asset.owner → Owner.code como subconsulta, within con exentos y caché) y shop-scoped (la propiedad sobre la propia fila, roles exentos, forbidden, carga por la clave de la ruta y un filtro sumado), en PostgreSQL y MySQL: RS-1 a RS-8 contra el adaptador JPA, RS-9 a RS-11 en el borde. Medido aquí y no supuesto: la subconsulta por salto evita el IN de uuids binarios en MySQL (T4), y la siembra tiene que dar al campo acotado un valor que ningún otro campo del dueño repita, o comparar el campo equivocado del camino sale verde. Falsado: rs-no-filter cae en RS-1, RS-2 y RS-6, rs-count-unscoped en RS-2, rs-get-leak en RS-5, rs-empty-is-all en RS-6 (y RS-10 con scoping), rs-finder-replace en RS-7 (shop-scoped); rs-path en RS-8 y rs-cache-key en RS-9 (vault-scoped)'
      },
      document: {
        state: 'verificado',
        net: 'read-scope-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'vault-scoped-mongo (el salto resuelve los ids de Owner y filtra ownerId) y conduit-scoped (el dueño por Article.author → Profile.subject, not-found y carga por slug) contra Spring Data MongoDB en un replica set real, con las MISMAS sondas que la rama relacional. Falsado con los mismos sabotajes, cada uno en exactamente sus casos'
      }
    }
  },
  'data-lifecycle': {
    emitter:
      'src/scaffold/data-lifecycle.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js · src/scaffold/finders.js · src/scaffold/persistence-entities.js · src/scaffold/document-entities.js · src/scaffold/migrations.js · src/scaffold/document-indexes.js · src/scaffold/timer.js · src/scaffold/logging.js · src/scaffold/logging-check.js',
    why: 'Un listado que devuelve la fila borrada, un total que la cuenta, una carga por clave que la encuentra, un índice único que no libera la clave, una ventana que no se comprueba, un barrido que se adelanta o se deja un campo personal sin vaciar y el email en el log compilan igual de bien y no rompen ningún escenario feliz: su fallo es un dato que sigue vivo o visible cuando el diseño dijo que no.',
    parity: {
      skip: 'ninguna fixture declara el ciclo de vida del dato hasta el incremento 6 de PLAN-DSL-228-CICLO-DE-VIDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/data-lifecycle-designs.js (cards-logical y cards-logical-mongo, el mismo diseño salvo el modelo; codes-anonymize y codes-anonymize-mongo; codes-delete y vault-logical-scoped), que medirán también keel-nest, keel-dotnet y keel-go; la forma la fija test/data-lifecycle.test.js',
      test: 'test/data-lifecycle.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'lifecycle-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'cards-logical (borrado lógico, restauración con ventana, retención desde el borrado, email personal y único), codes-anonymize, codes-delete y vault-logical-scoped (la vida sumada al alcance y la lectura por referencia), con el contexto entero del perfil local contra el motor: LC-1 a LC-10, RT-1 a RT-4 y PD-2; PD-1 es el gate ejecutado con bash en test/data-lifecycle.test.js. Medido aquí y no supuesto: en Hibernate 7 el mensaje del motor con el valor de la unicidad lo escribe org.hibernate.orm.jdbc.error, no SqlExceptionHelper, y en MySQL la unicidad entre vivas es la columna generada (T2). Falsado: lc-no-filter cae en LC-1 y LC-2, lc-count en LC-2, lc-get-leak en LC-3 y LC-4, lc-unique-all-rows en LC-5 (en los dos motores), lc-restore-window en LC-7, lc-embed-hidden en LC-9, lc-implicit-replace en LC-10, rt-early en RT-1, rt-anonymize-miss en RT-2, rt-every-replica en RT-3 y pd-log-value en PD-2'
      },
      document: {
        state: 'verificado',
        net: 'lifecycle-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'cards-logical-mongo y codes-anonymize-mongo contra Spring Data MongoDB en un replica set real, con las MISMAS sondas que la rama relacional. Medido aquí (T1): el índice parcial con deletedAt: null casa con el campo ausente y con el nulo, y $exists: false lo rechaza el motor. Falsado: lc-get-leak, lc-unique-all-rows, lc-restore-window, rt-anonymize-miss y pd-log-value, cada uno en exactamente sus casos'
      }
    }
  },
  history: {
    emitter: 'src/scaffold/history.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js · src/scaffold/data-lifecycle.js · src/scaffold/services.js · src/scaffold/auditing.js',
    why: 'Una entrada que sobrevive al rollback, un diff que lo lista todo, un secreto copiado a otra tabla, un autor que siempre es system, una página que desempata al revés, el historial de una raíz ajena o borrada y un valor personal que sobrevive a su retención compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara el historial hasta el incremento 6 de PLAN-DSL-229-HISTORIAL.md: los sujetos son los diseños derivados de keel-core/test/helpers/history-designs.js (cards-history y cards-history-mongo, el mismo diseño salvo el modelo; cards-history-anonymize y cards-history-anonymize-mongo; vault-history-scoped y vault-history-scoped-mongo), que medirán también keel-nest, keel-dotnet y keel-go; la forma la fija test/history.test.js',
      test: 'test/history.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'history-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'cards-history (alta, cambio, baja lógica, restauración y purga de lo borrado), cards-history-anonymize y vault-history-scoped (hijas por su id y la lectura acotada), con el contexto entero del perfil local contra el motor: HI-1 a HI-10, y las sentencias de keel-core medidas además en timer-sql-check (history-order, history-filter). T1 medido: la instantánea «antes» sale de la fila gestionada cargada antes de volcar el agregado. Falsado: hi-outside-tx en HI-1, hi-full-snapshot en HI-2, hi-sensitive en HI-4, hi-author en HI-5, hi-order en HI-6, hi-unscoped en HI-7, hi-anonymize-miss en HI-8 y hi-purge-miss en HI-9'
      },
      document: {
        state: 'verificado',
        net: 'history-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'cards-history-mongo, cards-history-anonymize-mongo y vault-history-scoped-mongo contra Spring Data MongoDB en un replica set real, con las MISMAS sondas que la rama relacional: la entrada en la transacción de MongoTransactionManager, el orden por at y _id, el filtro sobre fields.path y fields.top. Falsado con los mismos sabotajes, cada uno en exactamente sus casos (hi-anonymize-miss sobre cards-history-anonymize-mongo, añadido en el incremento 2)'
      }
    }
  },
  batch: {
    emitter: 'src/scaffold/batch.js · src/scaffold/batch-jobs.js · src/scaffold/timer.js · src/scaffold/controllers.js',
    why: 'Un lote en una sola transacción, un elemento mal formado que tumba el lote entero, un fallo no declarado que no lo detiene, un 200 en vez del 207, un todo o nada sin transacción, un chunk que vuelve sobre lo confirmado, un cursor fuera de la transacción del elemento y unas rutas del trabajo que no miran el dueño compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'product-catalog declara los dos modos desde el incremento 11 de PLAN-DSL-230-LOTES.md, pero solo en relacional y sin gemelo documental en PAIRS, así que la paridad por marcadores no tiene par que comparar: los sujetos que miden las dos ramas son los diseños derivados de keel-core/test/helpers/batch-designs.js (catalog-batch y catalog-batch-mongo, el mismo diseño salvo el modelo; catalog-batch-atomic; catalog-batch-async y catalog-batch-async-mongo), que miden también keel-nest, keel-dotnet y keel-go; la forma la fija test/batch.test.js',
      test: 'test/batch.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'batch-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why:
          'catalog-batch (por elemento) y catalog-batch-atomic (todo o nada) con MockMvc contra el motor: BA-1 a BA-7, con el sobre leído como List<JsonNode> y cada elemento con el mismo ObjectMapper y Validator que el borde; y catalog-batch-async con el temporizador disparado a mano y el chunk a 2: BJ-1 a BJ-9, la caída a mitad de chunk (BJ-4) y la réplica que se lleva el trabajo (BJ-5) incluidas. Las sentencias de batch_job las mide además timer-sql-check (batch-fence, batch-key-expiry, batch-purge-live, batch-finish-twice). Falsado: ba-one-tx en BA-2, BA-4 y BA-5 (un error capturado marca la transacción de Spring para revertir), ba-validate-whole en BA-3, ba-continue-on-undeclared en BA-4, ba-status en BA-1, ba-atomic-no-tx en BA-6, bj-no-resume en BJ-4, bj-cursor-outside-tx en BJ-4 y BJ-5 y bj-foreign-reader en BJ-6'
      },
      document: {
        state: 'verificado',
        net: 'batch-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-batch-mongo y catalog-batch-async-mongo contra Spring Data MongoDB en un replica set real, con las MISMAS sondas que la rama relacional. Medido aquí: mover el cursor fuera de la transacción del elemento da un WriteConflict en vez de cero filas, y la transacción de fallo vuelve a chocar con la valla, así que el elemento revierte igual. Falsado con los mismos sabotajes, cada uno en exactamente sus casos'
      }
    }
  },
  'entity-checks': {
    emitter: 'src/scaffold/entity-checks.js · src/scaffold/entities.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js',
    why: 'Una guarda que nadie llama, que corre después de escribir, que no baja a las hijas, que trata la igualdad como rotura o el operando ausente como fallo, que no hace cumplir las cotas o que responde con el code por defecto en vez del del diseño compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara checks ni computed estructurado hasta el incremento A8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md (y ninguna tiene un sum natural, M4): los sujetos son los diseños derivados de keel-core/test/helpers/entity-check-designs.js (catalog-invariants y catalog-invariants-mongo, el mismo diseño salvo el modelo) con sus INVARIANT_VECTORS, que medirán también keel-nest, keel-dotnet y keel-go; test/entity-checks.test.js fija la forma',
      test: 'test/entity-checks.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'invariant-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-invariants (sin la réplica del precio del proveedor, que deja el main sin compilar recién generado) contra el motor por el save del puerto, en una clase JUnit que el script escribe dentro del proyecto: IC-1 a IC-11 en PostgreSQL y en MySQL. Falsado, cada sabotaje en exactamente sus casos: ic-boundary en IC-3, ic-null-fails en IC-5, ic-absent-null-only en IC-7, ic-no-bounds en IC-8, ic-children en IC-9, ic-default-code en IC-11, ic-no-call en IC-1 a IC-4, IC-6, IC-8 a IC-11 y CP-4, e ic-after-write en CP-4 (IC-10 no lo ve: el save es @Transactional y revierte la fila que la guarda rechaza después de escribirla)'
      },
      document: {
        state: 'verificado',
        net: 'invariant-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-invariants-mongo contra Spring Data MongoDB en un replica set real, con los MISMOS vectores: IC-1 a IC-11. Falsado: los mismos, salvo ic-after-write, que queda enmascarado entero (el save es @Transactional y revierte la fila que la guarda rechaza después de escribirla, y Decimal128 admite la suma de CP-4): la red lo dice con su motivo en vez de pedir una sonda que no puede existir'
      }
    }
  },
  computed: {
    emitter: 'src/scaffold/entity-checks.js · src/scaffold/repositories.js · src/scaffold/document-repositories.js',
    why: 'Un derivado que redondea cada línea, que redondea la mitad al par, que no comprueba que el resultado quepa o que se persiste con el valor que la entidad traía compilan igual de bien y no rompen ningún escenario feliz.',
    parity: {
      skip: 'ninguna fixture declara checks ni computed estructurado hasta el incremento A8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md (y ninguna tiene un sum natural, M4): los sujetos son los diseños derivados de keel-core/test/helpers/entity-check-designs.js (catalog-invariants y catalog-invariants-mongo, el mismo diseño salvo el modelo) con sus INVARIANT_VECTORS, que medirán también keel-nest, keel-dotnet y keel-go; test/entity-checks.test.js fija la forma',
      test: 'test/entity-checks.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'invariant-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-invariants (sin la réplica del precio del proveedor, que deja el main sin compilar recién generado) contra el motor por el save del puerto, en una clase JUnit que el script escribe dentro del proyecto: CP-1 a CP-5 en PostgreSQL y en MySQL, con el valor leído de vuelta de la columna. Falsado: cp-round-each y cp-half-even en CP-2, cp-no-overflow en CP-4 y cp-stale en CP-5 (el save no copia el valor del getter a la columna)'
      },
      document: {
        state: 'verificado',
        net: 'invariant-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-invariants-mongo contra Spring Data MongoDB en un replica set real, con los MISMOS vectores: CP-1 a CP-5, con el valor leído del documento crudo (CP-4 lo ve la guarda: el resultado no cabe en la escala y la precisión del campo aunque Decimal128 lo admita). Falsado: cp-round-each y cp-half-even en CP-2, cp-no-overflow en CP-4 y cp-stale en CP-5 (el documento no lleva el campo)'
      }
    }
  },
  'finder-in-ne': {
    emitter: 'src/scaffold/finders.js · src/scaffold/document-repositories.js',
    why: 'Un in que compara con el primer elemento, que no pliega la lista o un ne que deja fuera la fila sin valor (el <> de SQL a pelo) compilan igual de bien y devuelven una página plausible: falta una fila y ningún escenario feliz lo ve.',
    parity: {
      skip: 'ninguna fixture declara in, ne, search ni sortable hasta el incremento B8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/finder-designs.js (SEARCH_DESIGNS: catalog-search y catalog-search-mongo, el mismo diseño salvo el modelo) con los casos FS-* y SO-* de keel-core, los MISMOS en los cuatro generadores; test/search.test.js fija la forma de lo emitido y que cada sabotaje se aplique',
      test: 'test/search.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'finder-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-search contra el adaptador JPA, compilando el main entero en cada pasada: FS-1 a FS-6 en PostgreSQL y MySQL. Falsado: finder-in en FS-1 y finder-ne-null en FS-3, en los dos motores'
      },
      document: {
        state: 'verificado',
        net: 'finder-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo contra Spring Data MongoDB en un replica set real, con los MISMOS casos: $ne ya deja pasar el documento sin el campo. Falsado: finder-in en FS-1 y finder-ne-null en FS-3'
      }
    }
  },
  search: {
    emitter: 'src/scaffold/finders.js · src/scaffold/document-repositories.js',
    why: 'Una búsqueda que usa el texto como patrón (LIKE sin escapar, expresión regular sin citar) o que no busca en todos los campos de over responde 200 con filas de más o de menos, y nadie distingue eso de un catálogo distinto.',
    parity: {
      skip: 'ninguna fixture declara in, ne, search ni sortable hasta el incremento B8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/finder-designs.js (SEARCH_DESIGNS: catalog-search y catalog-search-mongo, el mismo diseño salvo el modelo) con los casos FS-* y SO-* de keel-core, los MISMOS en los cuatro generadores; test/search.test.js fija la forma de lo emitido y que cada sabotaje se aplique',
      test: 'test/search.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'finder-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-search contra el adaptador JPA: FS-7 a FS-10 en PostgreSQL y MySQL. Falsado: finder-search-literal en FS-7, en los dos motores (finder-search-regex es de la rama documental)'
      },
      document: {
        state: 'verificado',
        net: 'finder-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo: FS-7 a FS-10 con la expresión regular citada sobre la sombra. Falsado: finder-search-regex en FS-10 (en una expresión regular % y _ no son comodines, así que finder-search-literal no tiene nada que tumbar: lo destapó esta red, B3)'
      }
    }
  },
  sortable: {
    emitter: 'src/scaffold/query-parameters.js · src/lib/type-mapper.js · src/scaffold/migrations.js · src/scaffold/cache.js',
    why: 'Un lector de ?sort= que acepta cualquier propiedad (lo de antes de 2.32: un 500 o un orden por un campo sensitive), que suma el orden del cliente al del diseño o que lee la dirección sin distinguir mayúsculas, y una columna de texto ordenada con la collation por defecto del motor, dan páginas en otro orden en cada motor sin que nada falle.',
    parity: {
      skip: 'ninguna fixture declara in, ne, search ni sortable hasta el incremento B8 de PLAN-DSL-231-232-INVARIANTES-Y-BUSQUEDA.md: los sujetos son los diseños derivados de keel-core/test/helpers/finder-designs.js (SEARCH_DESIGNS: catalog-search y catalog-search-mongo, el mismo diseño salvo el modelo) con los casos FS-* y SO-* de keel-core, los MISMOS en los cuatro generadores; test/search.test.js fija la forma de lo emitido y que cada sabotaje se aplique',
      test: 'test/search.test.js'
    },
    coverage: {
      relational: {
        state: 'verificado',
        net: 'finder-check',
        engines: ['postgresql', 'mysql'],
        falsified: true,
        why: 'catalog-search: SO-1 a SO-11 contra QueryParameters emitido y el orden de FS-* contra el motor, en PostgreSQL y MySQL. Falsado: so-open en SO-5, SO-6 y SO-11, so-case en SO-7, so-duplicate en SO-9 y so-append en SO-2 y SO-3 (medidos en PostgreSQL), y order-collation en FS-3 y FS-9 solo en MySQL: en PostgreSQL alpine musl ya compara bytes (B0, M11)'
      },
      document: {
        state: 'verificado',
        net: 'finder-check',
        engines: ['mongodb'],
        falsified: true,
        why: 'catalog-search-mongo: SO-1 a SO-11 contra QueryParameters emitido. Falsado con los cuatro so-*, cada uno en exactamente sus casos. Sin collation: MongoDB compara el texto por bytes'
      }
    }
  }
};

// ─── La deuda del índice parcial relacional ─────────────────────────────────
//
// Encontrada al intentar falsar `partial-unique-index/postgresql`, que era una de las dos celdas
// «sin falsar» y resultó ser algo peor que eso.
//
// El generador emite hoy el índice correcto. Lo que nunca se comprobó es si el FLUJO puede vivir
// con él. Con el índice en vigor, publicar una versión nueva —retirar la activa y activar la
// nueva, en la misma transacción— choca contra él: un índice único parcial de PostgreSQL se
// comprueba por FILA y no se puede diferir (`DEFERRABLE` es de constraints, y una constraint
// única parcial no existe), así que si el UPDATE que activa la nueva se vuelca antes que el que
// retira la vieja, hay un instante con dos filas ACTIVE y la escritura se rechaza.
//
// Eso convierte el índice en un CONTRATO que el generador impone y no dice en ninguna parte: el
// caso de uso que publica tiene que forzar el orden (retirar y hacer `flush` antes de activar).
// No está en el .sql, ni en las conventions, ni en la nota del stub, y ningún gate lo comprueba.
// La rama documental no lo sufre —cada `save` es su propia escritura— y por eso pasó verde en la
// corrida `notification-mailer-mongo`.
//
// CERRADO el 2026-09-07. El contrato está escrito donde el agente lo lee (el puerto
// `flushPendingWrites()`, la nota del stub, la cabecera del `.sql` y `conventions/mapping.md`), lo
// verifica el gate (familia `conditionalUniqueness`) y se ha medido en vivo en las dos direcciones.
// Lo que sigue debajo es el porqué, que conviene no perder:
//
// [histórico] Mientras eso no se cerró, esta celda fue `razonado` y no `verificado`: lo honesto era decir que
// el mecanismo relacional está generado, sin ejercitar, y con una sospecha fundada en contra.

/**
 * Las filas completas: título y eje del catálogo neutral (keel-core/gen/mechanisms), y las celdas
 * de keel-spring. Un id en un lado y no en el otro es un error al cargar, no una fila a medias.
 */
export const MECHANISMS = Object.fromEntries(
  Object.entries(MECHANISM_CATALOG).map(([id, { title, axis }]) => {
    const spring = SPRING_MECHANISMS[id];
    if (!spring) throw new Error(`engine-support: el mecanismo '${id}' del catálogo no tiene fila en keel-spring`);
    return [id, { title, ...spring, axis }];
  })
);
for (const id of Object.keys(SPRING_MECHANISMS)) {
  if (!MECHANISM_CATALOG[id]) throw new Error(`engine-support: '${id}' no está en el catálogo neutral de mecanismos`);
}

/** Los ids, en orden estable. */
export const mechanismIds = () => Object.keys(MECHANISMS);

/** Todas las celdas de la matriz, aplanadas: `{ id, mechanism, key, cell }`. */
export function cells() {
  const out = [];
  for (const [id, mechanism] of Object.entries(MECHANISMS)) {
    // Una fila `pending` (lo que otro plan todavía no ha traído a keel-spring) no tiene celdas.
    for (const [key, cell] of Object.entries(mechanism.coverage ?? {})) {
      out.push({ id, mechanism, key, cell });
    }
  }
  return out;
}

/**
 * Lo que queda sin ejecutar por ninguna red, que es la lista con la que se decide la siguiente
 * corrida. Devolverla ORDENADA y sin timestamps la hace comparable entre ejecuciones.
 */
export function unverified() {
  return cells()
    .filter(({ cell }) => cell.state === 'razonado')
    .map(({ id, key, cell }) => ({ id, key, net: cell.net, why: cell.why }))
    .sort((a, b) => (a.id === b.id ? a.key.localeCompare(b.key) : a.id.localeCompare(b.id)));
}

/**
 * Las redes que existen pero que nadie ha roto a propósito. No es lo mismo que `unverified`: aquí
 * hay algo ejecutándose, y lo que falta es saber si podría ponerse rojo.
 */
export function unfalsified() {
  return cells()
    .filter(({ cell }) => cell.state === 'verificado' && cell.falsified !== true)
    .map(({ id, key, cell }) => ({ id, key, net: cell.net, why: cell.why }))
    .sort((a, b) => (a.id === b.id ? a.key.localeCompare(b.key) : a.id.localeCompare(b.id)));
}

/**
 * Las garantías que el generador NO sostiene en ese motor, y lo que hace en su lugar.
 *
 * No es una cola de trabajo como las dos de arriba: es una declaración de ALCANCE. Un `degradado`
 * puede ser la respuesta correcta y definitiva —el motor no tiene la primitiva y la salida es una
 * decisión con coste que el generador no toma sola—, así que lo que se pide de esta lista no es
 * vaciarla sino LEERLA.
 *
 * Existe porque durante un tiempo no se leía, y no por descuido: no se podía. `unverified` filtra
 * por `razonado` y `unfalsified` por `verificado`, así que una celda `degradado` no aparecía en
 * ninguna de las dos, y el RESUMEN tampoco la contaba —sumaba verificadas, falsadas y sin
 * ejecutar, tres cifras que no particionan nada—. El resultado es que `npm run matrix` podía
 * cerrar con «SIN FALSAR: (ninguna)» y parecer terminado teniendo una garantía del diseño que
 * nada sostiene en un motor que el catálogo ofrece. Pasó exactamente eso con MySQL y la unicidad
 * condicionada: la celda llevaba meses declarando que la salida era una columna generada —«una
 * decisión con coste»— y esa lectura tapaba la que no lo era (una parte funcional de índice, que
 * no añade superficie ninguna). Nadie la revisó porque nada la ponía delante.
 *
 * Lo que la mantiene fallable, y no decorativa, es el RESUMEN: los cuatro estados PARTICIONAN las
 * celdas, así que una celda nueva no puede quedarse fuera de las cuatro cifras sin que la suma
 * deje de cuadrar. `falsadas` no entra en esa suma a propósito — es un corte transversal de las
 * verificadas, no un estado.
 */
export function degraded() {
  return cells()
    .filter(({ cell }) => cell.state === 'degradado')
    .map(({ id, key, cell }) => ({
      id,
      key,
      why: cell.why,
      guarantee: cell.degraded?.guarantee ?? null,
      consequence: cell.degraded?.consequence ?? null,
      ways: cell.degraded?.ways ?? []
    }))
    .sort((a, b) => (a.id === b.id ? a.key.localeCompare(b.key) : a.id.localeCompare(b.id)));
}
