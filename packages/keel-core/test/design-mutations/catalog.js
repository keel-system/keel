// El corpus de mutaciones de la puerta de diseño (R6 de recomendaciones-diseno.md).
//
// Cada mutación le hace al diseño BASE (./base) un cambio mínimo y afirma el conjunto EXACTO de
// ids que dispara, con repeticiones: ni uno de más, ni uno de menos, y ningún hallazgo anónimo
// que no declare con su motivo. Es la misma disciplina que keel-spring aplica a sus mecanismos
// —romper conservando la forma y mirar qué se pone rojo—, trasladada al diseño: hasta aquí nada
// medía si una regla de crossrefs.js detecta lo que dice detectar, ni si detecta la de al lado.
//
// Tres piezas:
//
//   - EXTENSIONS: añadidos LIMPIOS al base que algunas reglas necesitan para tener sujeto (una
//     activación reconciliada, su compensación). No viven en el base porque traen consigo
//     escenarios y capas que el resto de mutaciones no necesita; y como son limpios, el test
//     exige que el base extendido siga en silencio. Una mutación que parte de una extensión
//     mide su cambio, no el de la extensión.
//   - MUTATIONS: `{ id, title, extends?, mutate(d), expect, anonymous? }`. `mutate` recibe una
//     copia de `{ manifest, layers, scenarios }` y la cambia en sitio. `expect` es la lista de
//     ids (CHK-* y OBL-*). `anonymous` solo si el cambio dispara además una cadena sin id que
//     no se puede evitar: `{ errors, warnings, why }`, con cuántas y por qué.
//   - SIN_MUTACION: los ids del catálogo que este corpus no puede ver, con el motivo. No es un
//     olvido: es una declaración de alcance, y el test exige que todo id esté o aquí o falsado.
//
// Las ediciones del documento de escenarios van por `replaceIn`, que LANZA si el texto a
// sustituir ya no está: una mutación cuyo cambio dejó de aplicarse no puede pasar por buena.

import { FAILURE_REASONS } from '../../src/lib/payment-vocabulary.js';

// ─── Ayudas ─────────────────────────────────────────────────────────────────────────

const ops = (d) => d.layers['use-cases'].operations;
const entity = (d, name) => d.layers.domain.entities[name];

function replaceIn(d, from, to) {
  if (!d.scenarios.includes(from)) {
    throw new Error(`validation-scenarios.md del base ya no contiene «${from}»: la mutación no se aplica`);
  }
  d.scenarios = d.scenarios.replace(from, to);
}

/** Inserta un bloque de escenario justo antes del encabezado `anchor` (p. ej. '### FL-TCK-002'). */
function insertScenarioBefore(d, anchor, block) {
  replaceIn(d, anchor, `${block.trim()}\n\n${anchor}`);
}

/** El listado de tickets pide también un orden del cliente (CHK-SCEN-SORTABLE-UNCOVERED, G77). */
function askClientSort(d) {
  replaceIn(d, '**When** se llama a `listTickets`.', '**When** se llama a `listTickets`, y otra vez con `?sort=status`.');
}

function addMatrixRow(d, row) {
  replaceIn(d, '| noteEscalation |', `${row}\n| noteEscalation |`);
}

const TICKET_NOT_FOUND = { code: 'TICKET_NOT_FOUND', when: 'No existe un ticket con ese id.', http: 404 };

// ─── Extensiones limpias ────────────────────────────────────────────────────────────

/**
 * Una activación con reconciliación: `escalateTicket` avisa a la guardia (`pager.page`) y deja
 * el ticket en `awaitingAck`; si nadie contesta, el barrido `sweepPages` lo devuelve a `open`.
 * Es la silueta que necesitan las reglas de la marca de espera y de la compensación.
 */
function withEscalation(d) {
  const domain = d.layers.domain;
  domain.types.TicketStatus.values = ['open', 'awaitingAck', 'closed'];
  const ticket = entity(d, 'Ticket');
  ticket.fields.pageAwaitingSince = {
    type: 'timestamp',
    description: 'Cuándo se avisó a la guardia; la estampa escalateTicket y la mira el barrido.'
  };
  ticket.lifecycle.transitions = { open: ['awaitingAck', 'closed'], awaitingAck: ['open'], closed: [] };

  ops(d).escalateTicket = {
    description: 'Avisa a la guardia de un ticket urgente.',
    kind: 'command',
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: { entity: 'Ticket' },
    errors: [TICKET_NOT_FOUND],
    transitions: [{ entity: 'Ticket', from: ['open'], to: 'awaitingAck' }]
  };
  ops(d).sweepPages = {
    description: 'Devuelve a la cola los tickets cuya guardia no contestó.',
    kind: 'command',
    input: 'void',
    output: 'void',
    schedule: { cron: '*/5 * * * *' },
    transitions: [{ entity: 'Ticket', from: ['awaitingAck'], to: 'open' }]
  };
  d.layers.api.endpoints.escalateTicket = { method: 'POST', path: '/tickets/{id}/escalate', successStatus: 200 };

  d.layers['http-clients'].clients.pager = {
    purpose: 'Avisar a la guardia de un ticket urgente.',
    calls: {
      page: {
        contract: 'POST /pages crea el aviso a la guardia.',
        method: 'POST',
        path: '/pages',
        request: { body: { ticketId: { type: 'uuid', required: true } } },
        timeoutMs: 2000
      }
    }
  };
  d.layers.dependencies.dependencies.pager = {
    description: 'Servicio de guardias, dueño de los avisos.',
    contract: { version: '1.0.0' },
    activations: {
      pageOncall: {
        description: 'Aviso a la guardia.',
        triggeredBy: ['escalateTicket'],
        via: { client: 'pager', call: 'page' },
        effect: 'La guardia recibe el aviso del ticket.',
        awaits: 'acknowledgement',
        onFailure: { action: 'ignore' },
        reconciledBy: 'sweepPages',
        unansweredAfterSeconds: 600,
        awaitingSince: 'pageAwaitingSince'
      }
    }
  };

  addMatrixRow(d, '| escalateTicket | FL-PAG-001 | usuarios |\n| sweepPages | FL-PAG-002 | programada |');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-PAG-001: aviso a la guardia

**Given** un ticket en \`open\`.
**When** se llama a \`escalateTicket\`.
**Then** queda en \`awaitingAck\` y la consulta devuelve la marca del aviso.

### FL-PAG-002: la guardia no contesta

**Given** un ticket esperando más de diez minutos sin respuesta de la guardia, con dos réplicas vivas.
**When** corre \`sweepPages\`.
**Then** el ticket vuelve a \`open\`, una sola vez aunque corran las dos réplicas.`
  );
}

/**
 * La compensación de la activación anterior: si la guardia rechaza el aviso (`PageRejected`),
 * `abandonEscalation` devuelve el ticket a `open`. Parte de `withEscalation`.
 */
function withCompensation(d) {
  d.layers.messaging.subscriptions.PageRejected = {
    description: 'La guardia rechaza el aviso de un ticket.',
    source: 'pager',
    channel: 'ticketEvents',
    payload: { ticketId: { type: 'uuid', required: true } },
    contract: { envelope: 'keel' },
    triggers: 'abandonEscalation',
    input: { ticketId: 'ticketId' },
    onFailure: {
      retry: { maxAttempts: 3, backoff: 'exponential', initialDelayMs: 500, maxDelayMs: 5000 },
      // El rechazo puede llegar antes que el ticket: la carrera de orden que el reintento resuelve.
      retryNotFound: true,
      deadLetter: true
    }
  };
  ops(d).abandonEscalation = {
    description: 'Devuelve el ticket a la cola cuando la guardia rechaza el aviso.',
    kind: 'command',
    internal: true,
    input: { fields: { ticketId: { type: 'uuid', required: true } } },
    output: 'void',
    errors: [TICKET_NOT_FOUND],
    transitions: [{ entity: 'Ticket', from: ['awaitingAck'], to: 'open' }]
  };
  d.layers.dependencies.dependencies.pager.compensations = [
    { onEvent: 'PageRejected', undoes: 'pageOncall', description: 'La guardia rechazó el aviso; el ticket vuelve a la cola.' }
  ];

  addMatrixRow(d, '| abandonEscalation | FL-PAG-003, FL-PAG-003-B | suscripción (interna) |');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-PAG-003: la guardia rechaza el aviso

**Given** un ticket en \`awaitingAck\`.
**When** llega \`PageRejected\`.
**Then** el ticket vuelve a \`open\`.

#### FL-PAG-003-B: rechazo reentregado y simultáneo

**Given** el mismo \`PageRejected\` del flujo anterior.
**When** se reentrega el mismo mensaje y, en otra prueba, se entrega dos veces a la vez.
**Then** no hay segundo efecto.`
  );
}

/**
 * Clientes máquina: el bot de guardia consulta tickets con su credencial. `getTicket` pasa a
 * `audience: both` con una regla que exige el scope que el bot tiene, y la identidad del
 * llamante está decidida (`callerIdentity`), que es lo que calla `OBL-CALLER-IDENTITY`.
 */
function withM2m(d) {
  const security = d.layers.security;
  security.authentication.serviceAuth = {
    protocol: 'client-credentials',
    description: 'El bot de guardia consulta tickets por API.'
  };
  security.authentication.callerIdentity = { field: 'requestedBy', from: { source: 'serviceClient' } };
  security.serviceClients = {
    'oncall-bot': { description: 'Bot de guardia que consulta tickets.', scopes: ['ticket:read'] }
  };
  security.access.rules = { getTicket: { level: 'required', roles: ['agent'], scopes: ['ticket:read'] } };
  ops(d).getTicket.input.fields.requestedBy = { type: 'string' };
  d.layers.api.endpoints.getTicket.audience = 'both';
}

/**
 * Alcance por recurso con un cliente máquina exento (2.21): el bot de guardia lee los tickets de todos los
 * solicitantes, y un agente solo los de los suyos. Sobre la extensión m2m, que ya declara el cliente.
 */
function withScoping(d) {
  withM2m(d);
  d.layers.security.authentication.scoping = {
    claim: 'desks',
    over: 'Ticket.requesterEmail',
    error: 'TICKET_OUT_OF_SCOPE',
    exemptClients: ['oncall-bot'],
    // Ninguna lectura acotada por construcción (2.27): el 403 de getTicket lo produce su handler, como en la 2.21.
    reads: []
  };
  ops(d).getTicket.errors.push({
    code: 'TICKET_OUT_OF_SCOPE',
    when: 'El ticket es de un solicitante fuera del alcance del llamante.',
    http: 403
  });
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-SCP-001: un agente pide un ticket fuera de su alcance

**Given** un ticket de un solicitante que el claim \`desks\` del agente no enumera.
**When** el agente llama a \`getTicket\`.
**Then** responde 403 con \`code\` = \`"TICKET_OUT_OF_SCOPE"\`; el bot de guardia, exento, lo lee.`
  );
}

/**
 * Autorización por propietario (2.23): solo el agente que abrió un ticket lo cierra. El dueño es un
 * campo del propio ticket (`openedBy`), comparado con la identidad del llamante (el `sub`).
 */
function withOwnership(d) {
  d.layers.security.authentication.callerIdentity = { field: 'callerSubject', from: { source: 'claim', name: 'sub' } };
  entity(d, 'Ticket').fields.openedBy = { type: 'string', description: 'El sub del agente que lo abrió.' };
  const caller = { type: 'string', required: true, description: 'Claim sub del token.' };
  ops(d).createTicket.input.fields.callerSubject = { ...caller };
  ops(d).closeTicket.input.fields.callerSubject = { ...caller };
  ops(d).closeTicket.errors.push({ code: 'TICKET_NOT_OWNED', when: 'Quien llama no abrió el ticket.', http: 403 });
  // `reads: []`: las lecturas de tickets son de todos los agentes (2.27); la propiedad solo acota el cierre.
  d.layers.security.ownership = { Ticket: { owner: 'openedBy', error: 'TICKET_NOT_OWNED', operations: ['closeTicket'], reads: [] } };
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-OWN-001: un agente cierra un ticket que abrió otro

**Given** un ticket en \`open\` que abrió otro agente.
**When** el agente llama a \`closeTicket\`.
**Then** responde 403 con \`code\` = \`"TICKET_NOT_OWNED"\`; el ticket sigue en \`open\`.`
  );
}

/**
 * Lectura acotada por el alcance (2.27): un agente solo ve los tickets de los solicitantes que enumera su claim, en la
 * ficha (403 fuera de alcance) y en el listado. Sobre la extensión scoping, que ya declara el claim y el 403.
 */
function withScopedReads(d) {
  withScoping(d);
  Object.assign(d.layers.security.authentication.scoping, { reads: ['getTicket', 'listTickets'], readMiss: 'forbidden' });
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-SCP-002: el listado solo trae los tickets del alcance

**Given** dos tickets, uno de un solicitante que el claim \`desks\` del agente enumera y otro fuera de su alcance.
**When** el agente llama a \`listTickets\`.
**Then** solo aparece el primero; el ticket fuera de su alcance no aparece.`
  );
}

/**
 * Lectura acotada por propiedad (2.27): cada agente solo ve los tickets que abrió; el de otro responde el mismo 404 que
 * uno que no existe. Sobre la extensión ownership.
 */
function withOwnedReads(d) {
  withOwnership(d);
  Object.assign(d.layers.security.ownership.Ticket, { reads: ['getTicket', 'listTickets'], readMiss: 'not-found' });
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-OWN-002: un agente solo ve sus tickets

**Given** un ticket que abrió el agente y otro de otro agente.
**When** el agente llama a \`listTickets\` y a \`getTicket\` con el id del ticket ajeno.
**Then** el listado solo trae el suyo; \`getTicket\` del ajeno responde 404 con \`TICKET_NOT_FOUND\`, igual que uno que no existe.`
  );
}

/** Identidad opcional (2.27, R3c): el listado de tickets se puede pedir sin token. */
function withOptionalAuth(d) {
  d.layers.security.access.rules = { ...(d.layers.security.access.rules ?? {}), listTickets: { level: 'optional' } };
}

/**
 * Entrega garantizada: `publishing.reliability: outbox`, con los dos escenarios que la
 * distinguen de best-effort —el canal caído y el relay que se rinde—.
 */
function withOutbox(d) {
  d.layers.messaging.publishing.reliability = 'outbox';
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-OBX-001: el canal cae durante un cierre

**Given** un ticket en \`open\` y el broker detenido.
**When** se llama a \`closeTicket\`.
**Then** responde 200 igual; al restablecerlo, \`TicketClosed\` llega una sola vez.

#### FL-OBX-001-B: el relay se rinde

**Given** un \`TicketClosed\` cuyos reintentos del relay están agotados.
**When** pasa el siguiente ciclo del relay.
**Then** el servidor informa del evento abandonado y \`TicketClosed\` no se publica.`
  );
  // Ojo con la redacción del segundo: «con el canal caído hasta que se agotan los reintentos»
  // es la forma natural de escribirlo, y casa con la señal del canal INDISPONIBLE — así que ese
  // escenario, por sí solo, callaría CHK-SCEN-OUTBOX-UNAVAILABLE sin afirmar lo que ese aviso
  // pide (que la mutación responde igual y el evento llega una vez). Lo destapó este corpus.
}

/**
 * Una copia local del dato ajeno: el perfil del solicitante replicado desde el directorio y
 * alimentado por `RequesterUpdated`, con su entidad persistida y su escenario de reentrega.
 */
function withReplica(d) {
  d.layers.domain.entities.Requester = {
    description: 'Copia local del perfil de un solicitante.',
    fields: {
      id: { type: 'uuid', id: true, generated: true },
      email: { type: 'string', required: true, unique: true },
      displayName: { type: 'string', required: true }
    }
  };
  d.layers.domain.aggregates.Requester = { root: 'Requester' };
  d.layers.persistence.entities.Requester = { indexes: [['displayName']] };
  ops(d).syncRequester = {
    description: 'Actualiza la copia local del perfil de un solicitante.',
    kind: 'command',
    internal: true,
    input: { entity: 'Requester' },
    output: 'void'
  };
  d.layers.messaging.subscriptions.RequesterUpdated = {
    description: 'El directorio cambió el perfil de un solicitante.',
    source: 'directory',
    channel: 'ticketEvents',
    payload: { email: { type: 'string', required: true }, displayName: { type: 'string', required: true } },
    contract: { envelope: 'keel' },
    triggers: 'syncRequester',
    // Sin reintentos: syncRequester no tiene guarda en el dominio (CHK-MSG-RETRY-AFTER-CLAIM).
    onFailure: { deadLetter: true }
  };
  d.layers.dependencies.dependencies.directory.needs.requesterCopy = {
    description: 'Perfil del solicitante, leído de la copia local.',
    usedBy: ['getTicket'],
    strategy: 'replicated',
    replica: {
      entity: 'Requester',
      keyField: 'email',
      fedBy: ['RequesterUpdated'],
      onMiss: { action: 'fail', error: 'DIRECTORY_UNAVAILABLE' }
    }
  };
  addMatrixRow(d, '| syncRequester | FL-REQ-001 | suscripción (interna) |');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-REQ-001: el directorio cambia un perfil

**Given** la copia de un solicitante.
**When** llega \`RequesterUpdated\` con otro nombre, y después se reentrega el mismo mensaje.
**Then** la copia tiene el nombre nuevo y no hay segundo efecto.`
  );
}

/**
 * Cobro de una tarifa de soporte prioritario con la capa `payments`: autorización y captura,
 * devolución parcial, 3DS y cobro de un medio guardado. El cobro entra por dos puertas —el
 * endpoint y la suscripción `PriorityChargeRequested`—, que es la silueta que necesitan las
 * reglas de la puerta asíncrona. Cada desenlace es internal, mueve el lifecycle de `Payment`
 * y publica su hecho.
 */
function withPayments(d) {
  d.manifest.layers.payments = 'payments.keel.yaml';
  const domain = d.layers.domain;
  domain.types.PaymentStatus = {
    description: 'Estados de un cobro frente a la pasarela.',
    values: ['pending', 'actionRequired', 'authorized', 'capturing', 'captured', 'refunding', 'failed', 'refunded', 'canceled']
  };
  domain.types.PaymentFailureReason = {
    description: 'Por qué falló un cobro, en el vocabulario neutro de la capa payments.',
    values: [...FAILURE_REASONS]
  };
  domain.entities.Payment = {
    description: 'Cobro de la tarifa de soporte prioritario.',
    fields: {
      id: { type: 'uuid', id: true, generated: true },
      chargeRequestId: { type: 'string', required: true, constraints: { maxLength: 64 } },
      amount: { type: 'decimal', required: true },
      currency: { type: 'string', required: true, constraints: { maxLength: 3 } },
      status: { type: 'PaymentStatus', required: true, default: 'pending' },
      gatewayPaymentId: { type: 'string', constraints: { maxLength: 128 } },
      failureReason: { type: 'PaymentFailureReason' },
      customerAction: { type: 'json' },
      refundRequestId: { type: 'string', constraints: { maxLength: 64 } },
      requestedAt: { type: 'timestamp', required: true }
    },
    lifecycle: {
      field: 'status',
      transitions: {
        pending: ['actionRequired', 'authorized', 'failed'],
        actionRequired: ['authorized', 'failed'],
        authorized: ['capturing', 'canceled'],
        capturing: ['captured'],
        captured: ['refunding'],
        refunding: ['refunded'],
        failed: [],
        refunded: [],
        canceled: []
      }
    }
  };
  domain.aggregates.Payment = { root: 'Payment' };
  d.layers.persistence.entities.Payment = { naturalKey: ['chargeRequestId'], naturalKeyError: 'CHARGE_ALREADY_REQUESTED', indexes: [['status']] };

  const paymentInput = (fields) => ({
    fields: { chargeRequestId: { type: 'string', required: true, constraints: { maxLength: 64 } }, ...fields }
  });
  const PAYMENT_NOT_FOUND = { code: 'PAYMENT_NOT_FOUND', when: 'No hay cobro con esa referencia.', http: 404 };
  const outcome = (description, from, to, event) => ({
    description,
    kind: 'command',
    internal: true,
    input: paymentInput({}),
    output: 'void',
    emits: [event],
    transitions: [{ entity: 'Payment', from, to }]
  });
  Object.assign(ops(d), {
    requestPriorityCharge: {
      description: 'Pide el cobro de la tarifa de soporte prioritario.',
      kind: 'command',
      input: paymentInput({
        amount: { type: 'decimal', required: true },
        currency: { type: 'string', required: true, constraints: { maxLength: 3 } },
        paymentToken: { type: 'string', constraints: { maxLength: 255 } },
        paymentMethodRef: { type: 'string', constraints: { maxLength: 255 } }
      }),
      output: { entity: 'Payment' },
      errors: [
        { code: 'PAYMENT_SOURCE_MISSING', when: 'No llega ni token ni medio guardado.', http: 422 },
        { code: 'CHARGE_ALREADY_REQUESTED', when: 'La referencia ya tiene cobro.', http: 409 }
      ]
    },
    capturePriorityCharge: {
      description: 'Captura lo autorizado al dar el soporte prioritario.',
      kind: 'command',
      input: paymentInput({}),
      output: { entity: 'Payment' },
      errors: [PAYMENT_NOT_FOUND],
      transitions: [{ entity: 'Payment', from: ['authorized'], to: 'capturing' }]
    },
    refundPriorityCharge: {
      description: 'Devuelve todo o parte de lo cobrado.',
      kind: 'command',
      input: paymentInput({ refundRequestId: { type: 'string', required: true, constraints: { maxLength: 64 } }, amount: { type: 'decimal' } }),
      output: { entity: 'Payment' },
      errors: [PAYMENT_NOT_FOUND],
      transitions: [{ entity: 'Payment', from: ['captured'], to: 'refunding' }]
    },
    savePaymentMethod: {
      description: 'Guarda un medio de pago para cobrar después sin el solicitante.',
      kind: 'command',
      input: { fields: { paymentToken: { type: 'string', required: true, constraints: { maxLength: 255 } } } },
      output: { fields: { paymentMethodRef: { type: 'string' } } },
      errors: [{ code: 'PAYMENT_METHOD_REJECTED', when: 'La pasarela no acepta el medio de pago.', http: 422 }]
    },
    markAuthorized: outcome('Registra que el importe quedó retenido.', ['pending', 'actionRequired'], 'authorized', 'PriorityChargeAuthorized'),
    markCaptured: outcome('Registra que el cobro se completó.', ['capturing'], 'captured', 'PriorityChargeCaptured'),
    markFailed: outcome('Registra que el cobro no se pudo hacer.', ['pending', 'actionRequired'], 'failed', 'PriorityChargeFailed'),
    markActionRequired: outcome('Registra que el cobro espera al solicitante.', ['pending'], 'actionRequired', 'PriorityChargeActionRequired'),
    markRefunded: outcome('Registra que la devolución se completó.', ['refunding'], 'refunded', 'PriorityChargeRefunded'),
    markCanceled: outcome('Registra que la autorización se anuló o caducó.', ['authorized'], 'canceled', 'PriorityChargeCanceled'),
    sweepPendingCharges: {
      description: 'Consulta a la pasarela los cobros que llevan demasiado esperando desenlace.',
      kind: 'command',
      input: 'void',
      output: 'void',
      schedule: { cron: '*/5 * * * *' },
      transitions: [{ entity: 'Payment', from: ['pending'], to: 'failed' }]
    }
  });
  Object.assign(d.layers.api.endpoints, {
    requestPriorityCharge: { method: 'POST', path: '/priority-charges', successStatus: 200 },
    capturePriorityCharge: { method: 'POST', path: '/priority-charges/{chargeRequestId}/capture', successStatus: 200 },
    refundPriorityCharge: { method: 'POST', path: '/priority-charges/{chargeRequestId}/refund', successStatus: 200 },
    savePaymentMethod: { method: 'POST', path: '/payment-methods', successStatus: 200 }
  });

  const messaging = d.layers.messaging;
  for (const event of ['Authorized', 'Captured', 'Failed', 'ActionRequired', 'Refunded', 'Canceled']) {
    messaging.publishing.events[`PriorityCharge${event}`] = {
      channel: 'ticketEvents',
      description: `Desenlace del cobro prioritario: ${event}.`,
      payload: { chargeRequestId: { type: 'string', required: true } }
    };
  }
  messaging.subscriptions.PriorityChargeRequested = {
    description: 'Otro servicio pide cobrar la tarifa prioritaria con un medio guardado.',
    source: 'billing',
    nature: 'request',
    channel: 'ticketEvents',
    payload: {
      chargeRequestId: { type: 'string', required: true },
      amount: { type: 'decimal', required: true },
      currency: { type: 'string', required: true },
      paymentMethodRef: { type: 'string', required: true }
    },
    contract: { envelope: 'keel' },
    triggers: 'requestPriorityCharge',
    onFailure: {
      retry: { maxAttempts: 3, backoff: 'exponential', initialDelayMs: 500, maxDelayMs: 5000 },
      deadLetter: true,
      acknowledgeOn: ['CHARGE_ALREADY_REQUESTED']
    }
  };

  d.layers.payments = {
    description: 'Cobra la tarifa de soporte prioritario, en el acto o con un medio guardado.',
    flow: 'authorize-capture',
    capabilities: ['partial-refund', 'customer-action', 'off-session'],
    record: {
      entity: 'Payment',
      gatewayRef: 'gatewayPaymentId',
      awaitingSince: 'requestedAt',
      failureReason: 'failureReason',
      customerAction: 'customerAction'
    },
    charge: {
      operation: 'requestPriorityCharge',
      reference: 'chargeRequestId',
      amount: 'amount',
      currency: { input: 'currency' },
      source: { token: 'paymentToken', saved: 'paymentMethodRef' }
    },
    capture: { operation: 'capturePriorityCharge', inFlight: 'capturing', onRejected: 'reconcile' },
    refund: { operation: 'refundPriorityCharge', amount: 'amount', reference: 'refundRequestId', inFlight: 'refunding', onRejected: 'reconcile' },
    savePaymentMethod: { operation: 'savePaymentMethod', token: 'paymentToken', exposedAs: 'paymentMethodRef' },
    outcomes: {
      authorized: 'markAuthorized',
      captured: 'markCaptured',
      failed: 'markFailed',
      actionRequired: 'markActionRequired',
      refunded: 'markRefunded',
      canceled: 'markCanceled'
    },
    reconciliation: { sweep: 'sweepPendingCharges', unansweredAfterSeconds: 900 }
  };

  addMatrixRow(
    d,
    [
      '| requestPriorityCharge | FL-PAY-001, FL-PAY-001-B, FL-PAY-002 | usuarios, suscripción |',
      '| capturePriorityCharge | FL-PAY-003 | usuarios |',
      '| refundPriorityCharge | FL-PAY-004 | usuarios |',
      '| savePaymentMethod | FL-PAY-005 | usuarios |',
      '| markAuthorized | FL-PAY-001 | pasarela (interna) |',
      '| markCaptured | FL-PAY-003 | pasarela (interna) |',
      '| markFailed | FL-PAY-002-B | pasarela (interna) |',
      '| markActionRequired | FL-PAY-001-B | pasarela (interna) |',
      '| markRefunded | FL-PAY-004 | pasarela (interna) |',
      '| markCanceled | FL-PAY-006 | pasarela (interna) |',
      '| sweepPendingCharges | FL-PAY-007 | programada |'
    ].join('\n')
  );
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-PAY-001: cobro con el solicitante presente

**Given** un solicitante con un token de la pasarela.
**When** se llama a \`requestPriorityCharge\` y la pasarela autoriza.
**Then** responde 200, el cobro nace en \`pending\`, \`markAuthorized\` lo deja en \`authorized\` y se publica \`PriorityChargeAuthorized\`.

#### FL-PAY-001-B: la pasarela pide 3DS

**Given** un token cuya tarjeta exige autenticación.
**When** se llama a \`requestPriorityCharge\`.
**Then** la respuesta lleva la acción del cliente y \`markActionRequired\` deja el cobro en \`actionRequired\`.

### FL-PAY-002: cobro pedido por evento

**Given** un medio guardado.
**When** llega \`PriorityChargeRequested\`, y después se reentrega el mismo mensaje.
**Then** hay un solo cobro y no hay segundo efecto; un mensaje distinto con la misma referencia se confirma sin efecto, y por HTTP la misma referencia responde 409 con \`CHARGE_ALREADY_REQUESTED\`.

#### FL-PAY-002-B: la pasarela rechaza

**Given** un medio guardado sin fondos.
**When** llega \`PriorityChargeRequested\`.
**Then** \`markFailed\` deja el cobro en \`failed\` y se publica \`PriorityChargeFailed\`.

### FL-PAY-003: captura

**Given** un cobro en \`authorized\`.
**When** se llama a \`capturePriorityCharge\`.
**Then** el cobro pasa por \`capturing\` y \`markCaptured\` lo deja en \`captured\`; con una referencia que no existe, 404 con \`PAYMENT_NOT_FOUND\`.

### FL-PAY-004: devolución parcial

**Given** un cobro en \`captured\`.
**When** se llama a \`refundPriorityCharge\` con la mitad del importe.
**Then** el cobro pasa por \`refunding\` y \`markRefunded\` lo deja en \`refunded\`; con una referencia que no existe, 404 con \`PAYMENT_NOT_FOUND\`.

### FL-PAY-005: guardar un medio de pago

**Given** un token válido, y otro que la pasarela rechaza.
**When** se llama a \`savePaymentMethod\` con cada uno.
**Then** responde 200 con la referencia guardada, y 422 con \`PAYMENT_METHOD_REJECTED\`; sin token ni medio, \`requestPriorityCharge\` responde 422 con \`PAYMENT_SOURCE_MISSING\`.

### FL-PAY-006: la autorización caduca

**Given** un cobro en \`authorized\` que nadie captura.
**When** la pasarela avisa de que la autorización caducó.
**Then** \`markCanceled\` lo deja en \`canceled\`.

### FL-PAY-007: cobros en duda

**Given** varios cobros en \`pending\` sin respuesta de la pasarela, con dos réplicas vivas.
**When** corre \`sweepPendingCharges\`.
**Then** cada cobro se consulta exactamente una vez y el que la pasarela no conoce queda en \`failed\`.`
  );
}

/**
 * Escritura condicional (DSL 2.25): `closeTicket` compara If-Match sobre `Ticket`, que con `optimisticLocking: all`
 * tiene versión, y `getTicket` (GET /tickets/{id}) es la lectura derivada que da el ETag. El bloqueo abre
 * OBL-CONCURRENCY-CODE, que se cierra nombrando el 409; y los dos códigos tienen su escenario.
 */
function withConcurrency(d) {
  d.layers.persistence.consistency.optimisticLocking = 'all';
  ops(d).closeTicket.errors.push({ code: 'CONCURRENT_MODIFICATION', when: 'Otro cierre se cruzó con este en el servidor.', http: 409 });
  d.layers.api.concurrency = { conditionalWrites: 'required', operations: ['closeTicket'] };
  insertScenarioBefore(
    d,
    '### FL-QUE-001',
    `#### FL-TCK-004-B: cierre con un formulario viejo

**Given** un ticket en \`open\` que dos agentes leen con \`getTicket\` y el mismo ETag.
**When** el primero llama a \`closeTicket\` con ese ETag en If-Match, y después el segundo con el mismo.
**Then** el primero responde 200 y el segundo 412 con \`PRECONDITION_FAILED\`; si los dos cierres se cruzan dentro del servidor, el perdedor responde 409 con \`CONCURRENT_MODIFICATION\`.`
  );
}

/**
 * La búsqueda de 2.32: el listado de tickets paginado, con el orden que el cliente puede pedir (`sortable`), un filtro
 * `in` sobre el estado, uno `ne` sobre el asunto y una búsqueda libre sobre el asunto y el correo.
 */
function withSearch(d) {
  d.layers.api.pagination = { style: 'offset', defaultSize: 20, maxSize: 100 };
  const list = ops(d).listTickets;
  delete list.output.list;
  list.output.paginated = true;
  list.output.sortable = ['subject', 'status'];
  askClientSort(d);
  list.input = {
    fields: {
      statuses: { type: 'TicketStatus', list: true, filter: { field: 'status', op: 'in' } },
      otherThan: { type: 'string', constraints: { maxLength: 120 }, filter: { field: 'subject', op: 'ne' } },
      q: { type: 'string', constraints: { maxLength: 120 }, search: { over: ['subject', 'requesterEmail'], match: 'contains', compare: 'ignore-case' } }
    }
  };
}

/**
 * Un plazo de negocio (DSL 2.26): un ticket abierto caduca a las 72 horas desde que se abrió, lo caduca `expireTicket`
 * (internal, sin schedule: la despacha el cronómetro por cada ticket vencido) y cerrarlo tarde es TICKET_EXPIRED.
 */
function withDeadline(d) {
  d.layers.domain.types.TicketStatus.values = ['open', 'closed', 'expired'];
  const ticket = entity(d, 'Ticket');
  ticket.fields.openedAt = { type: 'timestamp', generated: true, description: 'Cuándo se abrió el ticket: desde aquí se cuenta su plazo.' };
  ticket.lifecycle.transitions = { open: ['closed', 'expired'], closed: [], expired: [] };
  ticket.lifecycle.deadlines = {
    open: { after: { seconds: 259200 }, since: 'openedAt', to: 'expired', by: 'expireTicket', lateAction: { error: 'TICKET_EXPIRED' } }
  };
  ops(d).expireTicket = {
    description: 'Da por caducado un ticket que nadie cerró a tiempo.',
    kind: 'command',
    internal: true,
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: 'void',
    errors: [TICKET_NOT_FOUND],
    transitions: [{ entity: 'Ticket', from: ['open'], to: 'expired' }]
  };
  ops(d).closeTicket.errors.push({ code: 'TICKET_EXPIRED', when: 'El ticket ya superó su plazo de 72 horas.', http: 409 });
  addMatrixRow(d, '| expireTicket | FL-TCK-005 | plazo |');
  insertScenarioBefore(
    d,
    '### FL-QUE-001',
    `### FL-TCK-005: el ticket caduca

**Given** un ticket en \`open\` abierto hace más de 72 horas.
**When** vence su plazo y se llama a \`closeTicket\` antes de que \`expireTicket\` pase.
**Then** \`closeTicket\` responde 409 con \`TICKET_EXPIRED\`, y \`expireTicket\` lo deja en \`expired\`.`
  );
}

/**
 * Las invariantes que se hacen cumplir (DSL 2.31): un ticket cerrado tiene `closedAt` y uno abierto no, el nivel de
 * escalado no pasa de 5, y dos derivados sobre sus notas (cuántas y cuántos minutos). Ningún check lleva `error`
 * propio, así que no hay code que declarar ni escenario que pedir: el diseño sigue en silencio.
 */
function withChecks(d) {
  const ticket = entity(d, 'Ticket');
  ticket.fields.closedAt = { type: 'timestamp', description: 'Cuándo se cerró el ticket.' };
  ticket.fields.noteCount = { type: 'int', computed: { count: 'notes' }, description: 'Cuántas notas tiene.' };
  ticket.fields.totalMinutes = { type: 'int', computed: { sum: 'notes.minutes' }, description: 'Minutos dedicados, según sus notas.' };
  entity(d, 'TicketNote').fields.minutes = { type: 'int', required: true, default: 0, constraints: { min: 0, max: 600 } };
  ticket.checks = [
    { requires: 'closedAt', when: { field: 'status', in: ['closed'] } },
    { forbids: 'closedAt', unless: { field: 'status', in: ['closed'] } },
    { field: 'escalationLevel', op: 'lte', value: 5 }
  ];
}

/**
 * El ciclo de vida del dato (DSL 2.28): el email del solicitante es personal y un ticket cerrado se conserva seis años y
 * después se anonimiza; una cola se borra lógicamente y `restoreQueue` la restaura durante 30 días. Cada pieza tiene su
 * escenario, así que el diseño sigue en silencio.
 */
function withDataLifecycle(d) {
  const ticket = entity(d, 'Ticket');
  ticket.fields.requesterEmail.personal = true;
  ticket.fields.closedAt = { type: 'timestamp', description: 'Cuándo se cerró el ticket: desde aquí se cuenta su retención.' };
  d.layers.persistence.entities.Ticket.retention = { from: 'closedAt', keep: { years: 6 }, then: 'anonymize' };
  d.layers.persistence.entities.Queue.deletion = 'logical';
  d.layers.persistence.entities.Queue.restorableFor = { days: 30, error: 'QUEUE_NOT_RESTORABLE' };
  ops(d).restoreQueue = {
    description: 'Deshace el borrado de una cola durante los 30 días siguientes.',
    kind: 'command',
    restores: 'Queue',
    input: { fields: { id: { type: 'uuid', required: true } } },
    output: 'void',
    errors: [
      { code: 'QUEUE_NOT_FOUND', when: 'No existe una cola con ese id.', http: 404 },
      { code: 'QUEUE_NOT_RESTORABLE', when: 'La cola se borró hace más de 30 días.', http: 409 }
    ]
  };
  d.layers.api.endpoints.restoreQueue = { method: 'POST', path: '/queues/{id}/restore', successStatus: 204 };
  addMatrixRow(d, '| restoreQueue | FL-QUE-002 | usuarios |');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-QUE-002: una cola borrada y restaurada

**Given** una cola \`Queue\` borrada hace 10 días y otra borrada hace 40.
**When** se lista las colas y se llama a \`restoreQueue\` con cada una.
**Then** ninguna de las dos aparece en el listado; la primera vuelve a aparecer tras restaurarla (204) y la segunda responde 409 con \`QUEUE_NOT_RESTORABLE\`.

### FL-TCK-006: la retención de un ticket cerrado

**Given** un \`Ticket\` cerrado hace más de seis años y otro cerrado ayer.
**When** pasa el barrido de la retención.
**Then** el primero queda anonimizado (su requesterEmail ya no es el del solicitante) y el segundo sigue intacto.`
  );
}

/**
 * El historial de cambios consultable (DSL 2.29): se guarda el de los tickets y `getTicketHistory` lo lee por páginas,
 * filtrado por campo y por fechas. Con su escenario, así que el diseño sigue en silencio.
 */
function withHistory(d) {
  d.layers.persistence.audit.history = ['Ticket'];
  d.layers.api.pagination = { style: 'offset', defaultSize: 20, maxSize: 100 };
  ops(d).getTicketHistory = {
    description: 'Devuelve el historial de cambios de un ticket.',
    kind: 'query',
    input: {
      fields: {
        id: { type: 'uuid', required: true },
        field: { type: 'string', historyFilter: 'field', description: 'Solo las entradas que cambiaron este campo.' },
        from: { type: 'timestamp', historyFilter: 'from' },
        to: { type: 'timestamp', historyFilter: 'to' }
      }
    },
    output: { history: 'Ticket', paginated: true },
    errors: [{ ...TICKET_NOT_FOUND }]
  };
  d.layers.api.endpoints.getTicketHistory = { method: 'GET', path: '/tickets/{id}/history' };
  addMatrixRow(d, '| getTicketHistory | FL-TCK-007 | usuarios |');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-TCK-007: el historial de un ticket

**Given** un \`Ticket\` abierto por un agente y cerrado por otro.
**When** se llama a \`getTicketHistory\` con su id.
**Then** responde 200 con dos entradas: la del cierre primero (\`updated\`, el status de open a closed, con el autor del cierre) y la del alta después (\`created\`).`
  );
}

/** El historial sobre la lectura acotada por propiedad: la ficha ajena es un 404, y su historial también. */
function withOwnedHistory(d) {
  withOwnedReads(d);
  withHistory(d);
  d.layers.security.ownership.Ticket.reads.push('getTicketHistory');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-OWN-003: el historial de un ticket ajeno

**Given** un ticket que abrió otro agente.
**When** el agente llama a \`getTicketHistory\` con su id.
**Then** responde 404 con \`TICKET_NOT_FOUND\`, igual que uno que no existe: el historial ajeno no se ve.`
  );
}

/**
 * Un lote con resultado por elemento (DSL 2.30): `importTickets` recorre una lista de borradores, cada uno en su
 * transacción, y un solicitante bloqueado falla solo su elemento. Con su escenario de fallo parcial, así que el diseño
 * sigue en silencio.
 */
function withBatch(d) {
  d.layers.domain.types.TicketDraft = {
    description: 'Lo que hace falta para abrir un ticket.',
    fields: {
      subject: { type: 'string', required: true, constraints: { maxLength: 120 } },
      requesterEmail: { type: 'string', required: true }
    }
  };
  ops(d).importTickets = {
    description: 'Registra un lote de tickets, cada uno por su cuenta.',
    kind: 'command',
    input: {
      fields: {
        items: { type: 'TicketDraft', list: true, required: true, constraints: { maxItems: 200 }, description: 'Los tickets del lote.' }
      }
    },
    output: 'void',
    errors: [{ code: 'REQUESTER_BLOCKED', when: 'El solicitante tiene bloqueado el alta de tickets.', http: 422 }],
    batch: {
      over: 'items',
      atomicity: 'per-item',
      itemErrors: ['REQUESTER_BLOCKED'],
      output: { fields: { ticketId: { type: 'uuid', description: 'El ticket que se abrió.' } } }
    }
  };
  d.layers.api.endpoints.importTickets = { method: 'POST', path: '/tickets/batch', successStatus: 207 };
  addMatrixRow(d, '| importTickets | FL-TCK-008 | usuarios |');
  insertScenarioBefore(
    d,
    '### FL-ESC-001',
    `### FL-TCK-008: un lote con un solicitante bloqueado

**Given** tres borradores de ticket, el segundo de un solicitante bloqueado.
**When** se llama a \`importTickets\` con los tres.
**Then** responde 207: el primero y el tercero \`succeeded\` con su \`ticketId\`, y el segundo \`failed\` con \`REQUESTER_BLOCKED\`; los otros dos tickets existen.`
  );
}

export const EXTENSIONS = {
  batch: withBatch,
  history: withHistory,
  ownedHistory: withOwnedHistory,
  dataLifecycle: withDataLifecycle,
  deadline: withDeadline,
  checks: withChecks,
  concurrency: withConcurrency,
  search: withSearch,
  payments: withPayments,
  m2m: withM2m,
  scoping: withScoping,
  ownership: withOwnership,
  scopedReads: withScopedReads,
  ownedReads: withOwnedReads,
  optionalAuth: withOptionalAuth,
  replica: withReplica,
  outbox: withOutbox,
  escalation: withEscalation,
  compensation: (d) => {
    withEscalation(d);
    withCompensation(d);
  }
};

// ─── Idempotencia: un escenario de carrera, para que el aviso anónimo de la carrera no salte ──

function withClientKey(d, codes) {
  ops(d).createTicket.idempotency = { keySource: 'client-key', ttlSeconds: 3600 };
  const catalog = {
    required: { code: 'IDEMPOTENCY_KEY_REQUIRED', when: 'La petición no trae Idempotency-Key.', http: 400 },
    race: { code: 'IDEMPOTENCY_KEY_IN_PROGRESS', when: 'Otra petición con la misma clave está en curso.', http: 409 },
    reuse: { code: 'IDEMPOTENCY_KEY_REUSED', when: 'La clave ya se usó con otro cuerpo.', http: 409 }
  };
  ops(d).createTicket.errors.push(...codes.map((name) => catalog[name]));
  insertScenarioBefore(
    d,
    '### FL-TCK-002',
    `#### FL-TCK-001-C: dos altas a la vez con la misma clave

**Given** una \`Idempotency-Key\` nueva.
**When** se llama a \`createTicket\` dos veces a la vez con esa clave.
**Then** se crea un solo ticket; los rechazos posibles son \`IDEMPOTENCY_KEY_IN_PROGRESS\`, \`IDEMPOTENCY_KEY_REUSED\` e \`IDEMPOTENCY_KEY_REQUIRED\`.`
  );
}

// ─── El catálogo ────────────────────────────────────────────────────────────────────

export const MUTATIONS = [
  // ── domain ──
  {
    id: 'M-DOMAIN-NO-ID',
    title: 'una entidad sin ningún campo id: true',
    mutate: (d) => {
      delete entity(d, 'TicketNote').fields.id.id;
    },
    expect: ['CHK-DOMAIN-SINGLE-ID']
  },
  {
    id: 'M-DOMAIN-TWO-IDS',
    title: 'una entidad con dos campos id: true',
    mutate: (d) => {
      entity(d, 'Queue').fields.name.id = true;
    },
    expect: ['CHK-DOMAIN-SINGLE-ID']
  },
  {
    id: 'M-DOMAIN-COLLECTION-CROSSES',
    title: 'una colección one-to-many hacia la raíz de otro agregado',
    mutate: (d) => {
      entity(d, 'Queue').relations = { tickets: { entity: 'Ticket', cardinality: 'one-to-many' } };
    },
    expect: ['CHK-DOMAIN-COLLECTION-CROSSES-AGGREGATE']
  },
  {
    id: 'M-DOMAIN-COLLECTION-SELF',
    title: 'una colección many-to-many de una raíz hacia sí misma (cada otra instancia es otro agregado)',
    mutate: (d) => {
      entity(d, 'Queue').relations = { overflowTo: { entity: 'Queue', cardinality: 'many-to-many' } };
    },
    expect: ['CHK-DOMAIN-COLLECTION-CROSSES-AGGREGATE']
  },
  {
    id: 'M-DOMAIN-INNER-LIFECYCLE',
    title: 'una entidad interna declara máquina de estados propia',
    mutate: (d) => {
      const note = entity(d, 'TicketNote');
      // `open` a propósito: es un estado que los escenarios ya nombran, así que la regla de
      // estados sin escenario no tiene nada que decir y la mutación mide solo esta.
      note.fields.state = { type: 'enum', values: ['open'], required: true, default: 'open' };
      note.lifecycle = { field: 'state', transitions: { open: [] } };
    },
    expect: ['CHK-DOMAIN-INNER-LIFECYCLE']
  },
  {
    id: 'M-DOMAIN-SCALE-POLICY-NO-SCALE',
    title: 'scalePolicy en un decimal sin scale',
    mutate: (d) => {
      entity(d, 'Ticket').fields.budget = { type: 'decimal', constraints: { scalePolicy: 'reject' } };
    },
    expect: ['CHK-DOMAIN-SCALE-POLICY-WITHOUT-SCALE']
  },
  {
    id: 'M-FIELD-COMPARE-NOT-TEXT',
    title: 'compare sobre un campo que no es texto',
    mutate: (d) => {
      entity(d, 'Ticket').fields.escalationLevel.compare = 'ignore-case';
    },
    expect: ['CHK-FIELD-COMPARE-NOT-TEXT']
  },
  {
    id: 'M-OBL-DECIMAL-SCALE-POLICY',
    title: 'un decimal con escala en la entrada sin scalePolicy',
    mutate: (d) => {
      ops(d).createTicket.input.fields.budget = { type: 'decimal', constraints: { scale: 2 } };
    },
    expect: ['OBL-DECIMAL-SCALE-POLICY']
  },

  // ── service ──
  {
    id: 'M-SERVICE-PARAM-UNBACKED',
    title: 'una invariante del dominio habla de un parámetro de despliegue que el manifiesto no declara',
    mutate: (d) => {
      entity(d, 'Ticket').invariants = ['El plazo máximo de respuesta es un parámetro de despliegue del servicio.'];
    },
    expect: ['CHK-SERVICE-PARAM-UNBACKED']
  },

  // ── use-cases ──
  {
    id: 'M-USECASES-QUERY-EMITS',
    title: 'una query publica un evento',
    mutate: (d) => {
      ops(d).getTicket.emits = ['TicketClosed'];
    },
    expect: ['CHK-USECASES-QUERY-EMITS']
  },
  {
    id: 'M-USECASES-INPUT-GENERATED',
    title: 'un campo generated en el input de una operación',
    mutate: (d) => {
      ops(d).createTicket.input.fields.openedAt = { type: 'timestamp', generated: true };
    },
    expect: ['CHK-USECASES-INPUT-GENERATED']
  },
  {
    id: 'M-USECASES-COMMAND-NO-ERRORS',
    title: 'un command expuesto sin ningún error declarado',
    mutate: (d) => {
      delete ops(d).createTicket.errors;
    },
    expect: ['CHK-USECASES-COMMAND-NO-ERRORS']
  },
  {
    id: 'M-USECASES-MULTI-AGGREGATE',
    title: 'una operación mueve el estado de dos agregados',
    mutate: (d) => {
      ops(d).closeTicket.transitions.push({ entity: 'Queue', from: ['active'], to: 'archived' });
    },
    expect: ['CHK-USECASES-MULTI-AGGREGATE']
  },
  {
    id: 'M-USECASES-MULTI-AGGREGATE-TX',
    title: 'una operación mueve dos agregados con la frontera por operación',
    mutate: (d) => {
      d.layers.persistence.consistency.transactionalBoundary = 'per-operation';
      ops(d).closeTicket.transitions.push({ entity: 'Queue', from: ['active'], to: 'archived' });
    },
    // Co-disparado a propósito: la frontera por operación con agregados declarados ES la
    // decisión que pregunta CHK-PERSIST-BOUNDARY-DEFAULT, así que las dos salen siempre juntas.
    expect: ['CHK-PERSIST-BOUNDARY-DEFAULT', 'CHK-USECASES-MULTI-AGGREGATE-TX']
  },
  {
    id: 'M-MODEL-SENSITIVE-PROJECTED',
    title: 'un campo sensitive que proyectan las cuatro salidas de la entidad',
    mutate: (d) => {
      entity(d, 'Ticket').fields.requesterEmail.sensitive = true;
    },
    // Uno por salida: es una decisión por unidad (cada salida se cierra o se acepta aparte).
    expect: Array(4).fill('CHK-MODEL-SENSITIVE-PROJECTED')
  },
  {
    id: 'M-USECASES-REPEATABLE-ESCAPES',
    title: 'un POST que publica sin idempotencia ni transición irrepetible',
    mutate: (d) => {
      ops(d).createTicket.emits = ['TicketClosed'];
    },
    expect: ['CHK-USECASES-REPEATABLE-ESCAPES']
  },
  {
    id: 'M-USECASES-CHILD-NOT-IN-INPUT',
    title: 'un command cuyo input deriva de una entidad con colección de hijas',
    mutate: (d) => {
      // escalationLevel tiene default: fuera, para que la mutación mida solo las hijas.
      ops(d).createTicket.input = { entity: 'Ticket', exclude: ['escalationLevel'] };
    },
    expect: ['CHK-USECASES-CHILD-NOT-IN-INPUT']
  },
  {
    id: 'M-USECASES-INPUT-DEFAULT-OVERRIDABLE',
    title: 'un input derivado de la entidad que deja al cliente fijar un campo con default',
    mutate: (d) => {
      // Las hijas fuera, para que la mutación mida solo el default (escalationLevel: 0).
      ops(d).createTicket.input = { entity: 'Ticket', exclude: ['notes'] };
    },
    expect: ['CHK-USECASES-INPUT-DEFAULT-OVERRIDABLE']
  },
  {
    id: 'M-USECASES-CODE-MULTI-STATUS',
    title: 'el mismo code con dos status',
    mutate: (d) => {
      ops(d).noteEscalation.errors[0].http = 422;
    },
    expect: ['CHK-USECASES-CODE-MULTI-STATUS']
  },
  {
    id: 'M-USECASES-SINGLE-NOT-IDENTIFIED',
    title: 'una consulta de un solo ticket por un campo que no lo identifica',
    mutate: (d) => {
      // listTickets y no getTicket: sin la lectura por id, el alta se quedaría además sin Location.
      ops(d).listTickets.input = { fields: { requesterEmail: { type: 'string', required: true } } };
      ops(d).listTickets.output = { entity: 'Ticket' };
    },
    expect: ['CHK-USECASES-SINGLE-NOT-IDENTIFIED']
  },
  {
    id: 'M-USECASES-REF-ERROR-ASYMMETRY',
    title: 'un command recibe una referencia que otro protege con su NOT_FOUND, sin declararlo',
    mutate: (d) => {
      ops(d).archiveQueue.input.fields.ticketId = { type: 'uuid' };
    },
    expect: ['CHK-USECASES-REF-ERROR-ASYMMETRY']
  },
  {
    id: 'M-USECASES-COLLECTION-NO-SORT',
    title: 'una salida list sin sort',
    mutate: (d) => {
      delete ops(d).listTickets.output.sort;
    },
    expect: ['CHK-USECASES-COLLECTION-NO-SORT']
  },
  {
    id: 'M-USECASES-MATCH-OUTSIDE-QUERY',
    title: 'match en el input de un command',
    mutate: (d) => {
      ops(d).createTicket.input.fields.subject.match = 'contains';
    },
    expect: ['CHK-USECASES-MATCH-OUTSIDE-QUERY']
  },
  {
    id: 'M-USECASES-FILTER-OUTSIDE-QUERY',
    title: 'filter en el input de un command',
    mutate: (d) => {
      ops(d).createTicket.input.fields.subject.filter = { field: 'subject', op: 'eq' };
    },
    expect: ['CHK-USECASES-FILTER-OUTSIDE-QUERY']
  },
  {
    id: 'M-USECASES-WHERE-OUTSIDE-QUERY',
    title: 'where en un command',
    mutate: (d) => {
      ops(d).createTicket.where = { status: 'open' };
    },
    expect: ['CHK-USECASES-FILTER-OUTSIDE-QUERY']
  },
  {
    id: 'M-USECASES-FILTER-FIELD-UNKNOWN',
    title: 'un filtro sobre un campo que la entidad no tiene',
    mutate: (d) => {
      ops(d).listTickets.input = { fields: { minLevel: { type: 'int', filter: { field: 'escalation', op: 'gte' } } } };
    },
    expect: ['CHK-USECASES-FILTER-FIELD-UNKNOWN']
  },
  {
    id: 'M-USECASES-WHERE-FIELD-UNKNOWN',
    title: 'un filtro fijo sobre un campo que la entidad no tiene',
    mutate: (d) => {
      ops(d).listTickets.where = { state: 'open' };
    },
    expect: ['CHK-USECASES-FILTER-FIELD-UNKNOWN']
  },
  {
    id: 'M-USECASES-FILTER-TYPE',
    title: 'un operador de orden sobre texto',
    mutate: (d) => {
      ops(d).listTickets.input = { fields: { fromSubject: { type: 'string', constraints: { maxLength: 120 }, filter: { field: 'subject', op: 'gte' } } } };
    },
    expect: ['CHK-USECASES-FILTER-TYPE']
  },
  {
    id: 'M-USECASES-WHERE-TYPE',
    title: 'un filtro fijo con un valor que el enum no tiene',
    mutate: (d) => {
      ops(d).listTickets.where = { status: 'pending' };
    },
    expect: ['CHK-USECASES-FILTER-TYPE']
  },
  {
    id: 'M-OBL-IDEM-UNNAMED',
    title: 'idempotency client-key sin nombrar ninguno de sus tres desenlaces',
    mutate: (d) => withClientKey(d, []),
    expect: ['OBL-IDEM-KEY-REQUIRED', 'OBL-IDEM-RACE-CODE', 'OBL-IDEM-REUSE-CODE']
  },
  {
    id: 'M-OBL-IDEM-KEY-REQUIRED',
    title: 'idempotency client-key que nombra la carrera y la reutilización, no la ausencia de clave',
    mutate: (d) => withClientKey(d, ['race', 'reuse']),
    expect: ['OBL-IDEM-KEY-REQUIRED']
  },
  {
    id: 'M-OBL-IDEM-RACE-CODE',
    title: 'idempotency client-key sin code para la carrera',
    mutate: (d) => withClientKey(d, ['required', 'reuse']),
    expect: ['OBL-IDEM-RACE-CODE']
  },
  {
    id: 'M-OBL-IDEM-REUSE-CODE',
    title: 'idempotency client-key sin code para la reutilización',
    mutate: (d) => withClientKey(d, ['required', 'race']),
    expect: ['OBL-IDEM-REUSE-CODE']
  },

  // ── api ──
  {
    id: 'M-API-POST-NO-STATUS',
    title: 'un POST sin successStatus',
    mutate: (d) => {
      delete d.layers.api.endpoints.createTicket.successStatus;
    },
    expect: ['CHK-API-POST-NO-STATUS']
  },
  {
    id: 'M-API-CREATED-NO-READ',
    title: 'un alta 201 cuyo recurso ya no se lee por id',
    mutate: (d) => {
      d.layers.api.endpoints.getTicket.path = '/tickets/{id}/as/{format}';
      d.layers['use-cases'].operations.getTicket.input.fields.format = { type: 'string', required: true };
    },
    expect: ['CHK-API-CREATED-NO-READ']
  },
  {
    id: 'M-API-NO-SECURITY',
    title: 'capa api sin capa security',
    mutate: (d) => {
      delete d.layers.security;
    },
    expect: ['CHK-API-NO-SECURITY']
  },

  // ── security ──
  {
    id: 'M-SEC-UNUSED-ROLE',
    title: 'un rol que ninguna regla exige',
    mutate: (d) => {
      d.layers.security.roles.auditor = { description: 'Revisa tickets cerrados.' };
    },
    expect: ['CHK-SEC-UNUSED-ROLE']
  },
  {
    id: 'M-SEC-ORPHAN-PERMISSION',
    title: 'un permiso que nadie concede ni exige',
    mutate: (d) => {
      d.layers.security.permissions['ticket:export'] = { description: 'Exportar tickets.' };
    },
    expect: ['CHK-SEC-ORPHAN-PERMISSION']
  },
  {
    id: 'M-SEC-PUBLIC-COMMAND',
    title: 'una escritura con level: public',
    mutate: (d) => {
      d.layers.security.access.rules = { createTicket: { level: 'public' } };
    },
    expect: ['CHK-SEC-PUBLIC-COMMAND']
  },
  {
    id: 'M-OBL-RESOURCE-SCOPE',
    title: 'un 403 que ningún rol ni permiso global puede producir',
    mutate: (d) => {
      ops(d).getTicket.errors.push({ code: 'TICKET_FORBIDDEN', when: 'El agente no atiende la cola del ticket.', http: 403 });
      // Nombrarlo en un escenario: si no, el code sin escenario dispararía su propio aviso.
      replaceIn(d, '503 con `DIRECTORY_UNAVAILABLE`.', '503 con `DIRECTORY_UNAVAILABLE`; fuera de su cola, 403 con `TICKET_FORBIDDEN`.');
    },
    expect: ['OBL-RESOURCE-SCOPE']
  },
  {
    id: 'M-OBL-CALLER-IDENTITY',
    title: 'clientes máquina declarados sin decir si la identidad del llamante entra en el trabajo',
    mutate: (d) => {
      d.layers.security.authentication.serviceAuth = {
        protocol: 'client-credentials',
        description: 'La guardia anota escaladas por API.'
      };
    },
    expect: ['OBL-CALLER-IDENTITY']
  },

  // ── messaging ──
  {
    id: 'M-MSG-CHANNEL-TECH-NAME',
    title: 'un canal que nombra la tecnología del broker',
    mutate: (d) => {
      const messaging = d.layers.messaging;
      messaging.channels.ticketTopic = messaging.channels.ticketEvents;
      delete messaging.channels.ticketEvents;
      messaging.publishing.events.TicketClosed.channel = 'ticketTopic';
      messaging.subscriptions.TicketEscalated.channel = 'ticketTopic';
    },
    expect: ['CHK-MSG-CHANNEL-TECH-NAME']
  },
  {
    id: 'M-MSG-SUB-NO-ONFAILURE',
    title: 'una suscripción sin onFailure',
    mutate: (d) => {
      delete d.layers.messaging.subscriptions.TicketEscalated.onFailure;
    },
    expect: ['CHK-MSG-SUB-NO-ONFAILURE']
  },
  {
    id: 'M-MSG-RETRY-AFTER-CLAIM',
    title: 'una suscripción que reintenta sobre una operación sin guarda en el dominio',
    mutate: (d) => {
      d.layers.messaging.subscriptions.TicketEscalated.onFailure.retry = {
        maxAttempts: 3,
        backoff: 'exponential',
        initialDelayMs: 500,
        maxDelayMs: 5000
      };
    },
    expect: ['CHK-MSG-RETRY-AFTER-CLAIM']
  },
  // DSL 2.33 (designGap subscription-business-rejection): ¿se reintenta el «no existe» de la operación disparada?
  {
    id: 'M-MSG-RETRY-NOT-FOUND-UNDECIDED',
    title: 'una suscripción con retry y guarda que dispara una operación con un 404, sin decir si lo reintenta',
    mutate: (d) => {
      const sub = d.layers.messaging.subscriptions.TicketEscalated;
      sub.onFailure.retry = { maxAttempts: 3, backoff: 'exponential', initialDelayMs: 500, maxDelayMs: 5000 };
      d.layers['use-cases'].operations.noteEscalation.transitions = [{ entity: 'Ticket', from: ['open'], to: 'closed' }];
    },
    expect: ['CHK-MSG-RETRY-NOT-FOUND-UNDECIDED']
  },
  {
    id: 'M-MSG-RETRY-NOT-FOUND-UNUSABLE',
    title: 'retryNotFound: true en una suscripción sin retry',
    mutate: (d) => {
      d.layers.messaging.subscriptions.TicketEscalated.onFailure.retryNotFound = true;
    },
    expect: ['CHK-MSG-RETRY-NOT-FOUND-UNUSABLE']
  },
  // G72 (corrida stock-reservation-events, 2026-12-09): el `true` es utilizable en sí mismo, pero otra suscripción del mismo
  // canal y origen no reintenta, y el reintento se decide por destino: en Kafka y RabbitMQ no se cumple.
  {
    id: 'M-MSG-RETRY-NOT-FOUND-SHARED',
    title: 'retryNotFound: true en una suscripción que comparte origen con otra que no reintenta',
    extends: 'compensation',
    mutate: (d) => {
      // PageRejected reintenta el «no existe»; TicketEscalated, del mismo origen ahora, no reintenta: comparten topic y cola.
      d.layers.messaging.subscriptions.TicketEscalated.source = 'pager';
    },
    expect: ['CHK-MSG-RETRY-NOT-FOUND-SHARED']
  },
  {
    id: 'M-MSG-NO-SCHEMAREF',
    title: 'formato avro sin schemaRef',
    mutate: (d) => {
      d.layers.messaging.subscriptions.TicketEscalated.contract.format = 'avro';
    },
    expect: ['CHK-MSG-NO-SCHEMAREF']
  },
  {
    id: 'M-MSG-KEEL-ENVELOPE-EXTERNAL',
    title: 'envoltura keel sobre un canal que posee otro sistema',
    mutate: (d) => {
      const messaging = d.layers.messaging;
      messaging.channels.oncallRequests = { description: 'Peticiones del equipo de guardia.', external: true };
      messaging.subscriptions.TicketEscalated.channel = 'oncallRequests';
    },
    expect: ['CHK-MSG-KEEL-ENVELOPE-EXTERNAL']
  },
  {
    id: 'M-MSG-INPUT-ENVELOPE-FIELD',
    title: 'el input de una suscripción lee metadata.eventId sobre un campo que no es texto',
    mutate: (d) => {
      ops(d).noteEscalation.input.fields.escalationRef = { type: 'int' };
      d.layers.messaging.subscriptions.TicketEscalated.input.escalationRef = 'metadata.eventId';
    },
    expect: ['CHK-MSG-INPUT-ENVELOPE-FIELD']
  },

  // ── http-clients ──
  {
    id: 'M-HTTP-TOKENURL-PLACEHOLDER',
    title: 'el endpoint de tokens de un cliente saliente escrito como marcador',
    mutate: (d) => {
      d.layers['http-clients'].clients.directory.auth = { type: 'oauth2-client-credentials', tokenUrl: '${IDP_TOKEN_URL}' };
    },
    expect: ['CHK-HTTP-TOKENURL-PLACEHOLDER']
  },
  {
    id: 'M-HTTP-NO-TIMEOUT',
    title: 'una llamada saliente sin timeoutMs',
    mutate: (d) => {
      delete d.layers['http-clients'].clients.directory.calls.getProfile.timeoutMs;
    },
    expect: ['CHK-HTTP-NO-TIMEOUT']
  },

  // ── dependencies ──
  {
    id: 'M-DEPS-NEED-NO-ONUNAVAILABLE',
    title: 'un dato pedido al proveedor sin onUnavailable',
    mutate: (d) => {
      delete d.layers.dependencies.dependencies.directory.needs.requesterProfile.onUnavailable;
    },
    expect: ['CHK-DEPS-NEED-NO-ONUNAVAILABLE']
  },
  {
    id: 'M-DEPS-CLOCK-NOT-OBSERVABLE',
    title: 'todas las salidas excluyen la marca de la que depende el barrido',
    extends: 'escalation',
    mutate: (d) => {
      for (const op of Object.values(ops(d))) {
        if (op.output?.entity === 'Ticket') op.output.exclude = ['pageAwaitingSince'];
      }
    },
    expect: ['CHK-DEPS-CLOCK-NOT-OBSERVABLE']
  },
  {
    id: 'M-DEPS-COMPENSATION-DEAD-END',
    title: 'la compensación devuelve la entidad a un estado terminal',
    extends: 'compensation',
    mutate: (d) => {
      entity(d, 'Ticket').lifecycle.transitions.awaitingAck = ['open', 'closed'];
      ops(d).abandonEscalation.transitions[0].to = 'closed';
    },
    expect: ['CHK-DEPS-COMPENSATION-DEAD-END']
  },
  {
    id: 'M-OBL-OUTCOME-NEGATIVE',
    title: 'una activación awaits: outcome cuya respuesta es un booleano sin decidir el false',
    mutate: (d) => {
      d.layers['http-clients'].clients.directory.calls.notifyClosure = {
        contract: 'POST /closures registra el cierre y devuelve { accepted }.',
        method: 'POST',
        path: '/closures',
        request: { body: { ticketId: { type: 'uuid', required: true } } },
        response: { fields: { accepted: { type: 'boolean', required: true } } },
        timeoutMs: 2000
      };
      d.layers.dependencies.dependencies.directory.activations = {
        announceClosure: {
          description: 'Registro del cierre en el directorio.',
          triggeredBy: ['closeTicket'],
          via: { client: 'directory', call: 'notifyClosure' },
          effect: 'El directorio sabe que el ticket del solicitante está cerrado.',
          awaits: 'outcome',
          onFailure: { action: 'ignore' }
        }
      };
    },
    expect: ['OBL-OUTCOME-NEGATIVE-UNDECIDED']
  },

  // ── persistence ──
  {
    id: 'M-PERSIST-ROOT-UNMAPPED',
    title: 'una raíz de agregado que persistence no menciona',
    mutate: (d) => {
      delete d.layers.persistence.entities.Queue;
    },
    expect: ['CHK-PERSIST-ROOT-UNMAPPED']
  },
  {
    id: 'M-PERSIST-NATURALKEY-IS-ID',
    title: 'una natural key sobre la propia identidad de la entidad',
    mutate: (d) => {
      d.layers.persistence.entities.Queue.naturalKey = ['id'];
    },
    expect: ['CHK-PERSIST-NATURALKEY-IS-ID']
  },
  {
    id: 'M-PERSIST-BOUNDARY-DEFAULT',
    title: 'transacción por operación (el default) habiendo agregados',
    mutate: (d) => {
      delete d.layers.persistence.consistency.transactionalBoundary;
    },
    expect: ['CHK-PERSIST-BOUNDARY-DEFAULT']
  },
  // ── defaults tácitos del catálogo estructural (una por fila de STRUCTURAL_DEFAULTS) ──
  {
    id: 'M-MODEL-IMPLICIT-DEFAULT-LOCKING',
    title: 'optimisticLocking sin escribir: se aplicaría all sin que nadie lo decidiera',
    mutate: (d) => {
      delete d.layers.persistence.consistency.optimisticLocking;
    },
    expect: ['CHK-MODEL-IMPLICIT-DEFAULT']
  },
  {
    id: 'M-MODEL-IMPLICIT-DEFAULT-TIMESTAMPS',
    title: 'audit.timestamps sin escribir',
    mutate: (d) => {
      delete d.layers.persistence.audit.timestamps;
    },
    expect: ['CHK-MODEL-IMPLICIT-DEFAULT']
  },
  {
    id: 'M-MODEL-IMPLICIT-DEFAULT-AUTHORSHIP',
    title: 'audit.authorship sin escribir',
    mutate: (d) => {
      delete d.layers.persistence.audit.authorship;
    },
    expect: ['CHK-MODEL-IMPLICIT-DEFAULT']
  },
  {
    id: 'M-MODEL-IMPLICIT-DEFAULT-RELIABILITY',
    title: 'publishing.reliability sin escribir',
    mutate: (d) => {
      delete d.layers.messaging.publishing.reliability;
    },
    expect: ['CHK-MODEL-IMPLICIT-DEFAULT']
  },
  {
    id: 'M-MODEL-IMPLICIT-DEFAULT-VISIBILITY',
    title: 'la visibility de un bucket sin escribir',
    mutate: (d) => {
      delete d.layers.storage.buckets.ticketAttachments.visibility;
    },
    expect: ['CHK-MODEL-IMPLICIT-DEFAULT']
  },
  {
    id: 'M-MODEL-IMPLICIT-DEFAULT-DELETION',
    title: 'una raíz que una operación expuesta borra, sin deletion escrito (3.13)',
    mutate: (d) => {
      d.layers.api.endpoints.closeTicket.method = 'DELETE';
    },
    expect: ['CHK-MODEL-IMPLICIT-DEFAULT']
  },
  {
    id: 'M-PERSIST-AUDIT-NESTED',
    title: 'auditoría automática con modelo documental y una entidad anidada',
    mutate: (d) => {
      d.layers.persistence.default.model = 'document';
    },
    expect: ['CHK-PERSIST-AUDIT-NESTED']
  },
  {
    id: 'M-PERSIST-CONDITIONAL-UNIQUE-CODE',
    title: 'un índice único condicionado sin code que lo nombre',
    mutate: (d) => {
      d.layers.persistence.entities.Queue.indexes.push({
        fields: ['name'],
        unique: true,
        when: { field: 'status', equals: 'active' }
      });
    },
    expect: ['CHK-PERSIST-CONDITIONAL-UNIQUE-CODE']
  },
  {
    id: 'M-PERSIST-CHILD-UNIQUE-CODE',
    title: 'un índice único de una hija acotado a su raíz sin code que lo nombre',
    mutate: (d) => {
      const note = entity(d, 'TicketNote');
      note.fields.position = { type: 'int', required: true };
      note.relations = { ticket: { entity: 'Ticket', cardinality: 'many-to-one' } };
      d.layers.persistence.entities.TicketNote = { indexes: [{ fields: ['ticketId', 'position'], unique: true }] };
    },
    expect: ['CHK-PERSIST-CHILD-UNIQUE-CODE']
  },
  {
    id: 'M-PERSIST-UNIQUE-ERROR-UNDECLARED',
    title: 'dos unicidades en la misma entidad y ninguna nombra su error',
    mutate: (d) => {
      d.layers.persistence.entities.Queue.naturalKey = ['name'];
      d.layers.persistence.entities.Queue.indexes.push({ fields: ['status'], unique: true });
    },
    // Una por unicidad: con dos, ninguna de las dos se deja deducir.
    expect: ['CHK-PERSIST-UNIQUE-ERROR-UNDECLARED', 'CHK-PERSIST-UNIQUE-ERROR-UNDECLARED']
  },
  {
    id: 'M-PERSIST-NATURAL-KEY-ERROR-UNNAMED',
    title: 'la única unicidad sin nombrar su error, con un 409 de la entidad que no tiene la forma deducible',
    mutate: (d) => {
      // La corrida job-dispatch-cycles: el duplicado declarado con otra forma (JOB_ALREADY_ENQUEUED).
      d.layers.persistence.entities.Queue.naturalKey = ['name'];
      // Un 409 que la entidad ya tiene cubierto por escenarios (QUEUE_NOT_FOUND, aquí como 409): un code nuevo
      // dispararía además su falta de escenario, y la mutación tiene que medir solo esta regla.
      ops(d).archiveQueue.errors[0].http = 409;
    },
    expect: ['CHK-PERSIST-NATURAL-KEY-ERROR-UNNAMED']
  },
  {
    id: 'M-SCEN-ROUTE-UNSERVED',
    title: 'un escenario llama a la ruta sin la versión que el generador añade al basePath',
    mutate: (d) => {
      // La corrida job-dispatch-cycles: basePath /api y el documento escrito con /api/jobs.
      replaceIn(d, '**When** se llama a `getTicket`.', '**When** `GET /api/tickets/{id}`.');
    },
    expect: ['CHK-SCEN-ROUTE-UNSERVED']
  },
  {
    id: 'M-PERSIST-UNIQUE-ERROR-UNKNOWN',
    title: 'un índice único que nombra un error que ninguna operación declara',
    mutate: (d) => {
      d.layers.persistence.entities.Queue.indexes.push({ fields: ['name'], unique: true, error: 'QUEUE_NAME_TAKEN' });
    },
    expect: ['CHK-PERSIST-UNIQUE-ERROR-UNKNOWN']
  },
  {
    id: 'M-OBL-CONCURRENCY-CODE',
    title: 'bloqueo optimista sin nombrar el code del conflicto',
    mutate: (d) => {
      d.layers.persistence.consistency.optimisticLocking = 'all';
    },
    expect: ['OBL-CONCURRENCY-CODE']
  },
  {
    id: 'M-OBL-ENTITY-UNREACHABLE',
    title: 'una raíz persistida que ninguna operación nombra',
    mutate: (d) => {
      d.layers.domain.entities.Tag = {
        description: 'Etiqueta de clasificación.',
        fields: { id: { type: 'uuid', id: true, generated: true }, label: { type: 'string', required: true } }
      };
      d.layers.domain.aggregates.Tag = { root: 'Tag' };
      d.layers.persistence.entities.Tag = { indexes: [['label']] };
    },
    expect: ['OBL-ENTITY-UNREACHABLE']
  },
  {
    id: 'M-OBL-ENTITY-UNREACHABLE-LOOSE',
    title: 'una entidad persistida fuera de todo agregado que ninguna operación nombra',
    mutate: (d) => {
      d.layers.domain.entities.Tag = {
        description: 'Etiqueta de clasificación.',
        fields: { id: { type: 'uuid', id: true, generated: true }, label: { type: 'string', required: true } }
      };
      d.layers.persistence.entities.Tag = { indexes: [['label']] };
    },
    // Fuera de todo agregado la señala además CHK-DOMAIN-ENTITY-NO-AGGREGATE: es la misma
    // entidad vista desde la forma y desde quién la escribe.
    expect: ['CHK-DOMAIN-ENTITY-NO-AGGREGATE', 'OBL-ENTITY-UNREACHABLE']
  },

  // ── storage ──
  {
    id: 'M-STORAGE-NO-MAXSIZE',
    title: 'un bucket sin maxSizeMb',
    mutate: (d) => {
      delete d.layers.storage.buckets.ticketAttachments.maxSizeMb;
    },
    expect: ['CHK-STORAGE-NO-MAXSIZE']
  },

  // ── mail ──
  {
    id: 'M-OBL-GUARD-UNOBSERVABLE',
    title: 'una operación que manda correo con estado en vuelo y sin puerta propia',
    mutate: (d) => {
      d.layers.domain.types.QueueStatus.values = ['active', 'archiving', 'archived'];
      entity(d, 'Queue').lifecycle.transitions = { active: ['archiving'], archiving: ['archived'], archived: [] };
      const archive = ops(d).archiveQueue;
      archive.transitions = [
        { entity: 'Queue', from: ['active'], to: 'archiving' },
        { entity: 'Queue', from: ['archiving'], to: 'archived' }
      ];
      archive.internal = true;
      delete d.layers.api.endpoints.archiveQueue;
      d.layers.mail.sentBy.push('archiveQueue');
      replaceIn(d, 'la primera queda en `archived`', 'la primera pasa por `archiving` y queda en `archived`');
    },
    expect: ['OBL-GUARD-UNOBSERVABLE']
  },

  // ── validation-scenarios.md ──
  {
    id: 'M-SCEN-MATRIX-MISSING-OP',
    title: 'una operación sin fila en la matriz de cobertura',
    mutate: (d) => replaceIn(d, '| listTickets | FL-TCK-003 | usuarios |\n', ''),
    expect: ['CHK-SCEN-MATRIX-MISSING-OP']
  },
  {
    id: 'M-SCEN-MATRIX-UNKNOWN-OP',
    title: 'la matriz nombra una operación que no existe',
    mutate: (d) => addMatrixRow(d, '| reopenTicket | FL-TCK-004 | usuarios |'),
    expect: ['CHK-SCEN-MATRIX-UNKNOWN-OP']
  },
  {
    id: 'M-SCEN-MATRIX-DANGLING-FL',
    title: 'la matriz cita un flujo que no está escrito',
    mutate: (d) => replaceIn(d, '| listTickets | FL-TCK-003 |', '| listTickets | FL-TCK-009 |'),
    expect: ['CHK-SCEN-MATRIX-DANGLING-FL']
  },
  {
    // Fuera de la matriz: la remisión que queda al recortar un escenario.
    id: 'M-SCEN-DANGLING-REF',
    title: 'la prosa remite a un flujo que no está escrito',
    mutate: (d) => replaceIn(d, 'responde 422 con `REQUESTER_BLOCKED`.', 'responde 422 con `REQUESTER_BLOCKED` (ver FL-TCK-009).'),
    expect: ['CHK-SCEN-DANGLING-REF']
  },
  {
    id: 'M-SCEN-ERROR-UNCOVERED',
    title: 'un code declarado que ningún escenario provoca',
    mutate: (d) => replaceIn(d, 'responde 422 con `REQUESTER_BLOCKED`.', 'responde 422.'),
    expect: ['CHK-SCEN-ERROR-UNCOVERED']
  },
  {
    // «Provocado» es dentro de un FL-: nombrarlo en una nota fuera de los flujos no cuenta.
    id: 'M-SCEN-ERROR-ONLY-IN-NOTE',
    title: 'un code que solo se nombra en una nota, fuera de los escenarios',
    mutate: (d) => {
      replaceIn(d, 'responde 422 con `REQUESTER_BLOCKED`.', 'responde 422.');
      replaceIn(d, '## Flujos\n', '> Pendiente: el caso de `REQUESTER_BLOCKED`.\n\n## Flujos\n');
    },
    expect: ['CHK-SCEN-ERROR-UNCOVERED']
  },
  {
    id: 'M-SCEN-MATRIX-EMPTY-ROW',
    title: 'una fila de la matriz que no cita ningún flujo',
    mutate: (d) => replaceIn(d, '| listTickets | FL-TCK-003 |', '| listTickets | todos |'),
    expect: ['CHK-SCEN-MATRIX-EMPTY-ROW']
  },
  {
    id: 'M-SCEN-UNOBSERVABLE-RETRY',
    title: 'un Then que afirma que no hubo reintentos',
    mutate: (d) =>
      replaceIn(d, '**Then** no hay segundo efecto: el nivel', '**Then** no hay segundo efecto ni reintentos: el nivel'),
    expect: ['CHK-SCEN-UNOBSERVABLE-RETRY']
  },
  {
    id: 'M-SCEN-STATE-UNREACHED',
    title: 'un estado del lifecycle que ningún escenario nombra',
    mutate: (d) => replaceIn(d, 'la primera queda en `archived` (204)', 'la primera queda archivada (204)'),
    expect: ['CHK-SCEN-STATE-UNREACHED']
  },
  {
    id: 'M-SCEN-OP-COUNT',
    title: 'un Then que cuenta mal las operaciones de una ruta',
    mutate: (d) =>
      replaceIn(
        d,
        '**Then** llegan ordenados por asunto.',
        '**Then** llegan ordenados por asunto, y las 3 operaciones de `/api/tickets` exigen el mismo token.'
      ),
    expect: ['CHK-SCEN-OP-COUNT']
  },
  {
    id: 'M-SCEN-EVENT-PAYLOAD-PARTIAL',
    title: 'un Then que enumera el payload de un evento y se deja un campo',
    mutate: (d) => {
      Object.assign(d.layers.messaging.publishing.events.TicketClosed.payload, {
        subject: { type: 'string', required: true },
        requesterEmail: { type: 'string', required: true },
        closedAt: { type: 'timestamp', required: true }
      });
      replaceIn(
        d,
        'se publica `TicketClosed` y sale un correo al solicitante.',
        'sale un correo al solicitante y:\n\n1. se publica `TicketClosed` con `ticketId`, `subject` y `requesterEmail`.'
      );
    },
    expect: ['CHK-SCEN-EVENT-PAYLOAD-PARTIAL']
  },
  {
    id: 'M-SCEN-ORDER-BY-MUTATED',
    title: 'un Then que afirma posición en un listado ordenado por updatedAt tras mover filas',
    mutate: (d) => {
      entity(d, 'Ticket').fields.updatedAt = { type: 'timestamp', generated: true };
      d.layers.persistence.audit.timestamps = 'declared';
      ops(d).listTickets.output.sort = ['updatedAt:desc'];
      replaceIn(d, '**Given** tres tickets con asuntos distintos.', '**Given** tres tickets, y el segundo ya en `closed`.');
      replaceIn(d, '**Then** llegan ordenados por asunto.', '**Then** el primero de la lista es el que se cerró.');
    },
    expect: ['CHK-SCEN-ORDER-BY-MUTATED']
  },
  {
    id: 'M-SCEN-CONVENTION-UNBACKED',
    title: 'una convención de ausencia dicha en prosa que el manifiesto no declara',
    mutate: (d) =>
      replaceIn(
        d,
        '## Matriz de cobertura',
        '## Convenciones de determinación\n\n**Ausencia.** Un campo sin valor no aparece en el cuerpo JSON.\n\n## Matriz de cobertura'
      ),
    expect: ['CHK-SCEN-CONVENTION-UNBACKED']
  },
  {
    id: 'M-SCEN-CONVENTION-UNBACKED-NULL',
    title: 'la convención promete el nulo en una lista y el manifiesto lo omite',
    mutate: (d) => {
      d.manifest.conventions = { nulls: 'omit' };
      replaceIn(
        d,
        '## Matriz de cobertura',
        '## Convenciones de determinación\n\n- **Ausencia vs nulo**: un campo sin valor viaja como nulo; nunca se omite.\n\n## Matriz de cobertura'
      );
    },
    expect: ['CHK-SCEN-CONVENTION-UNBACKED']
  },
  {
    id: 'M-SCEN-ORDER-UNDECLARED',
    title: 'un Then afirma un orden que el sort de la salida no declara',
    mutate: (d) => replaceIn(d, '**Then** llegan ordenados por asunto.', '**Then** llegan ordenados por `subject` descendente.'),
    expect: ['CHK-SCEN-ORDER-UNDECLARED']
  },
  {
    id: 'M-USECASES-EXCLUDE-EMBED-LEAK',
    title: 'un campo recortado en una proyección embebida viaja en otra',
    mutate: (d) => {
      entity(d, 'Ticket').relations.queue = { entity: 'Queue', cardinality: 'many-to-one' };
      // Embebida en todas las salidas de Ticket, para no disparar la asimetría del embed.
      for (const name of ['createTicket', 'getTicket', 'listTickets', 'closeTicket']) ops(d)[name].output.embed = ['queue'];
      ops(d).getTicket.output.exclude = ['queue.name'];
    },
    expect: ['CHK-USECASES-EXCLUDE-EMBED-LEAK']
  },
  {
    id: 'M-SCEN-AUDIT-NOT-EXPOSED',
    title: 'un Then que afirma createdAt en la respuesta con audit.timestamps: all',
    mutate: (d) =>
      replaceIn(
        d,
        '**Then** responde 201 y el ticket nace en `open`.',
        '**Then** responde 201 con `createdAt` con forma de instante, y el ticket nace en `open`.'
      ),
    expect: ['CHK-SCEN-AUDIT-NOT-EXPOSED']
  },
  {
    id: 'M-SCEN-NEED-NOT-EXPOSED',
    title: 'un Then que repite en la respuesta lo que devolvió el proveedor de un need sin exposedAs',
    mutate: (d) => {
      replaceIn(
        d,
        '**Given** un ticket existente y el directorio contestando.',
        '**Given** un ticket existente y `directory.getProfile` responde `{displayName: "Ana Ruiz"}`.'
      );
      replaceIn(d, '**Then** responde 200 con el ticket.', '**Then** responde 200 con el ticket y el solicitante "Ana Ruiz".');
    },
    expect: ['CHK-SCEN-NEED-NOT-EXPOSED']
  },

  // ─── R5, tanda A: los avisos de domain, use-cases y api que eran anónimos ────
  {
    id: 'M-USECASES-EXCLUDE-CROSSES-AGGREGATE',
    title: 'un exclude con dot-path que entra en otro agregado',
    mutate: (d) => {
      entity(d, 'Ticket').relations.queue = { entity: 'Queue', cardinality: 'many-to-one' };
      ops(d).getTicket.output.exclude = ['queue.name'];
    },
    expect: ['CHK-USECASES-EXCLUDE-CROSSES-AGGREGATE']
  },
  {
    id: 'M-USECASES-PAGINATED-NO-POLICY',
    title: 'una salida paginated sin api.pagination',
    mutate: (d) => {
      const output = ops(d).listTickets.output;
      delete output.list;
      output.paginated = true;
      // Con 'sortable' para que no abra también OBL-QUERY-SORT-UNDECIDED (2.32): aquí se mide solo la política.
      output.sortable = ['subject'];
      askClientSort(d);
    },
    expect: ['CHK-USECASES-PAGINATED-NO-POLICY']
  },
  {
    id: 'M-DOMAIN-STATE-NO-TRANSITIONS',
    title: 'un estado del enum que no aparece en transitions',
    mutate: (d) => {
      delete entity(d, 'Ticket').lifecycle.transitions.closed;
    },
    expect: ['CHK-DOMAIN-STATE-NO-TRANSITIONS']
  },
  {
    id: 'M-DOMAIN-ENTITY-NO-AGGREGATE',
    title: 'una entidad fuera de todo agregado habiendo agregados',
    mutate: (d) => {
      delete d.layers.domain.aggregates.Queue;
    },
    expect: ['CHK-DOMAIN-ENTITY-NO-AGGREGATE']
  },
  {
    id: 'M-DOMAIN-RELATION-TO-INNER',
    title: 'una relación hacia la entidad interna de otro agregado',
    mutate: (d) => {
      entity(d, 'Queue').relations = { lastNote: { entity: 'TicketNote', cardinality: 'many-to-one' } };
    },
    expect: ['CHK-DOMAIN-RELATION-TO-INNER']
  },
  {
    id: 'M-USECASES-INPUT-UNBOUNDED',
    title: 'el input con fields pierde la cota que el dominio declara',
    mutate: (d) => {
      delete ops(d).createTicket.input.fields.subject.constraints;
    },
    expect: ['CHK-USECASES-INPUT-UNBOUNDED']
  },
  {
    id: 'M-USECASES-CACHE-ON-COMMAND',
    title: 'cache sobre un command',
    mutate: (d) => {
      ops(d).archiveQueue.cache = { ttlSeconds: 60, keyFields: ['id'] };
    },
    expect: ['CHK-USECASES-CACHE-ON-COMMAND']
  },
  {
    id: 'M-DOMAIN-TRANSITION-UNEXECUTED',
    title: 'una transición del lifecycle que ninguna operación ejecuta',
    mutate: (d) => {
      entity(d, 'Ticket').lifecycle.transitions.closed = ['open'];
    },
    expect: ['CHK-DOMAIN-TRANSITION-UNEXECUTED']
  },
  {
    id: 'M-USECASES-CACHE-STALE-OWN',
    title: 'una lectura cacheada que no se invalida con el evento que cambia su entidad',
    mutate: (d) => {
      ops(d).getTicket.cache = { ttlSeconds: 60, keyFields: ['id'] };
    },
    expect: ['CHK-USECASES-CACHE-STALE-OWN']
  },
  {
    id: 'M-USECASES-EMBED-ASYMMETRY',
    title: 'una salida embebe una relación que las demás devuelven como id plano',
    mutate: (d) => {
      entity(d, 'Ticket').relations.queue = { entity: 'Queue', cardinality: 'many-to-one' };
      ops(d).getTicket.output.embed = ['queue'];
    },
    expect: ['CHK-USECASES-EMBED-ASYMMETRY']
  },
  {
    id: 'M-API-QUERY-NOT-GET',
    title: 'una query expuesta por POST',
    mutate: (d) => {
      // Con su successStatus, para no disparar además el POST sin status. Sobre el listado y no
      // sobre getTicket: sin la lectura por id, el alta de createTicket se queda sin Location y
      // dispararía también CHK-API-CREATED-NO-READ.
      Object.assign(d.layers.api.endpoints.listTickets, { method: 'POST', successStatus: 200 });
    },
    expect: ['CHK-API-QUERY-NOT-GET']
  },
  {
    id: 'M-API-COMMAND-GET',
    title: 'un command expuesto por GET',
    mutate: (d) => {
      d.layers.api.endpoints.closeTicket.method = 'GET';
    },
    expect: ['CHK-API-COMMAND-GET']
  },
  {
    id: 'M-API-BODY-STATUS-ON-VOID',
    title: 'un 200 sobre una operación sin output',
    mutate: (d) => {
      d.layers.api.endpoints.archiveQueue.successStatus = 200;
    },
    expect: ['CHK-API-BODY-STATUS-ON-VOID']
  },
  {
    id: 'M-API-DELETE-NO-STATUS',
    title: 'un DELETE con output y sin successStatus',
    mutate: (d) => {
      const endpoint = d.layers.api.endpoints.closeTicket;
      endpoint.method = 'DELETE';
      delete endpoint.successStatus;
      // Un DELETE expuesto pregunta también qué significa borrar (3.13): escrito, para que solo dispare lo suyo.
      d.layers.persistence.entities.Ticket.deletion = 'physical';
    },
    expect: ['CHK-API-DELETE-NO-STATUS']
  },
  {
    id: 'M-USECASES-FILE-NO-NOT-FOUND',
    title: 'una operación que devuelve un archivo sin error para la clave inexistente',
    mutate: (d) => {
      ops(d).createTicket.output = { fields: { receipt: { type: 'file', bucket: 'ticketAttachments' } } };
    },
    expect: ['CHK-USECASES-FILE-NO-NOT-FOUND']
  },
  {
    id: 'M-USECASES-ORPHAN-OP',
    title: 'una operación que se queda sin ninguna puerta',
    mutate: (d) => {
      delete d.layers.api.endpoints.listTickets;
    },
    expect: ['CHK-USECASES-ORPHAN-OP']
  },
  {
    id: 'M-USECASES-SCHEDULE-NO-EFFECT',
    title: 'un barrido programado sin efecto declarado',
    mutate: (d) => {
      ops(d).refreshStats = {
        description: 'Recalcula las estadísticas de la cola.',
        kind: 'command',
        input: 'void',
        output: 'void',
        schedule: { cron: '0 * * * *' }
      };
      addMatrixRow(d, '| refreshStats | FL-TCK-003 | programada |');
    },
    expect: ['CHK-USECASES-SCHEDULE-NO-EFFECT']
  },
  {
    id: 'M-USECASES-IDEMPOTENT-LIST',
    title: 'una operación idempotente que responde con una lista',
    mutate: (d) => {
      withClientKey(d, ['required', 'race', 'reuse']);
      ops(d).createTicket.output = { entity: 'Ticket', list: true, sort: ['subject'] };
    },
    expect: ['CHK-USECASES-IDEMPOTENT-LIST']
  },

  // ─── R5, tanda B: security ──────────────────────────────────────────────────
  // Las tres primeras le quitan además el scope al bot: si no, el scope concedido que ninguna
  // regla exige dispararía su propio aviso (CHK-SEC-CLIENT-SCOPE-UNUSED), que se mide aparte.
  {
    id: 'M-USECASES-IDEM-SCOPE-UNDECIDED',
    title: 'una clave client-key en un servicio que distingue llamantes, sin ámbito',
    extends: 'm2m',
    mutate: (d) => withClientKey(d, ['required', 'race', 'reuse']),
    expect: ['CHK-USECASES-IDEM-SCOPE-UNDECIDED']
  },
  // La clave en el cuerpo frente a la clave natural: el generador compara por NOMBRE, así que un
  // keyField que no está en la naturalKey cae a un almacén de claves sin decirlo (corrida
  // user-profile, 2026-10-01). Con `keyField: subject` la misma mutación queda en silencio: lo
  // fija su caso en crossrefs.test.js.
  {
    id: 'M-USECASES-IDEM-KEYFIELD-NOT-NATURAL',
    title: 'una clave payload-field que no participa en la naturalKey de la entidad que se crea',
    mutate: (d) => {
      // Con guarda de almacén el diseño tiene que nombrar los desenlaces del almacén (carrera y
      // reutilización) y su escenario: se los da el mismo andamiaje que a la clave client-key, para
      // que la mutación mida solo la regla nueva.
      withClientKey(d, ['race', 'reuse']);
      d.layers.persistence.entities.Ticket.naturalKey = ['subject'];
      ops(d).createTicket.idempotency = { keySource: 'payload-field', keyField: 'requesterEmail' };
    },
    expect: ['CHK-USECASES-IDEM-KEYFIELD-NOT-NATURAL']
  },
  // DSL 2.24: `storedIn` nombra el campo de la naturalKey en el que acaba la clave cuando no se llama
  // como keyField. Con un campo de la clave natural (`subject`) la misma mutación queda en silencio: lo
  // fija su caso en crossrefs.test.js. El andamiaje del almacén es el de la mutación anterior, porque
  // un storedIn que no lleva a la guarda deja la operación en el almacén.
  {
    id: 'M-USECASES-IDEM-STOREDIN-UNKNOWN',
    title: 'storedIn nombra un campo que la entidad escrita no tiene',
    mutate: (d) => {
      withClientKey(d, ['race', 'reuse']);
      d.layers.persistence.entities.Ticket.naturalKey = ['subject'];
      ops(d).createTicket.idempotency = { keySource: 'payload-field', keyField: 'requesterEmail', storedIn: 'requesterKey' };
    },
    expect: ['CHK-USECASES-IDEM-STOREDIN-UNKNOWN']
  },
  {
    id: 'M-USECASES-IDEM-STOREDIN-NOT-NATURAL',
    title: 'storedIn nombra un campo de la entidad que no participa en su naturalKey',
    mutate: (d) => {
      withClientKey(d, ['race', 'reuse']);
      d.layers.persistence.entities.Ticket.naturalKey = ['subject'];
      ops(d).createTicket.idempotency = { keySource: 'payload-field', keyField: 'requesterEmail', storedIn: 'requesterEmail' };
    },
    expect: ['CHK-USECASES-IDEM-STOREDIN-NOT-NATURAL']
  },
  // ─── DSL 2.25: la escritura condicional (api.concurrency) ─────────────────────
  // ── El ciclo de vida del dato (DSL 2.28) ──
  {
    id: 'M-PERSIST-DELETION-NOT-ROOT',
    title: 'el borrado lógico se declara en una entidad interna',
    extends: 'dataLifecycle',
    mutate: (d) => {
      d.layers.persistence.entities.TicketNote = { deletion: 'logical' };
    },
    expect: ['CHK-PERSIST-DELETION-NOT-ROOT']
  },
  {
    id: 'M-PERSIST-RESTORE-UNPAIRED',
    title: 'una ventana de restauración sin operación que restaure',
    extends: 'dataLifecycle',
    mutate: (d) => {
      delete ops(d).restoreQueue.restores;
    },
    expect: ['CHK-PERSIST-RESTORE-UNPAIRED']
  },
  {
    id: 'M-PERSIST-RESTORE-ERROR',
    title: 'la operación que restaura no declara el error de la ventana vencida',
    extends: 'dataLifecycle',
    mutate: (d) => {
      ops(d).restoreQueue.errors = ops(d).restoreQueue.errors.filter((declared) => declared.code !== 'QUEUE_NOT_RESTORABLE');
    },
    expect: ['CHK-PERSIST-RESTORE-ERROR']
  },
  {
    id: 'M-PERSIST-LIFECYCLE-PARAM-UNKNOWN',
    title: 'la retención dura lo que diga un parámetro que no existe',
    extends: 'dataLifecycle',
    mutate: (d) => {
      d.layers.persistence.entities.Ticket.retention.keep = { parameter: 'ticketRetentionYears', unit: 'years' };
    },
    expect: ['CHK-PERSIST-LIFECYCLE-PARAM-UNKNOWN']
  },
  {
    id: 'M-PERSIST-RETENTION-FROM',
    title: 'la retención se cuenta desde un campo que no es un timestamp',
    extends: 'dataLifecycle',
    mutate: (d) => {
      d.layers.persistence.entities.Ticket.retention.from = 'escalationLevel';
    },
    expect: ['CHK-PERSIST-RETENTION-FROM']
  },
  {
    id: 'M-PERSIST-RETENTION-REFERENCED',
    title: 'la retención borra una cola a la que los tickets apuntan',
    extends: 'dataLifecycle',
    mutate: (d) => {
      entity(d, 'Ticket').relations.queue = { entity: 'Queue', cardinality: 'many-to-one' };
      d.layers.persistence.entities.Queue.retention = { from: 'deleted', keep: { days: 90 }, then: 'delete' };
      replaceIn(d, 'la segunda responde 409 con `QUEUE_NOT_RESTORABLE`.', 'la segunda responde 409 con `QUEUE_NOT_RESTORABLE`; a los 90 días se purga.');
    },
    expect: ['CHK-PERSIST-RETENTION-REFERENCED']
  },
  {
    id: 'M-PERSIST-ANONYMIZE-NOTHING',
    title: 'se anonimiza un agregado sin campos personales',
    extends: 'dataLifecycle',
    mutate: (d) => {
      delete entity(d, 'Ticket').fields.requesterEmail.personal;
    },
    expect: ['CHK-PERSIST-ANONYMIZE-NOTHING']
  },
  {
    id: 'M-PERSIST-ANONYMIZE-SUBSTITUTE',
    title: 'un dato personal obligatorio que no es texto, y el sustituto lo es',
    extends: 'dataLifecycle',
    mutate: (d) => {
      entity(d, 'Ticket').fields.escalationLevel.personal = true;
    },
    expect: ['CHK-PERSIST-ANONYMIZE-SUBSTITUTE']
  },
  {
    id: 'M-OBL-PERSONAL-RETENTION-UNDECIDED',
    title: 'un agregado con datos personales que no dice cuánto viven',
    extends: 'dataLifecycle',
    mutate: (d) => {
      delete d.layers.persistence.entities.Ticket.retention;
    },
    expect: ['OBL-PERSONAL-RETENTION-UNDECIDED']
  },
  {
    id: 'M-SCEN-DELETION-UNCOVERED',
    title: 'el borrado lógico de la cola no tiene escenario de lo que se ve después',
    extends: 'dataLifecycle',
    mutate: (d) => {
      replaceIn(d, '**Then** ninguna de las dos aparece en el listado; la primera vuelve a aparecer tras restaurarla (204)', '**Then** la primera se restaura (204)');
    },
    expect: ['CHK-SCEN-DELETION-UNCOVERED']
  },
  {
    id: 'M-SCEN-RETENTION-UNCOVERED',
    title: 'la retención del ticket no tiene escenario',
    extends: 'dataLifecycle',
    mutate: (d) => {
      replaceIn(d, '### FL-TCK-006: la retención de un ticket cerrado', '### FL-TCK-006: un ticket cerrado hace años');
      replaceIn(d, '**When** pasa el barrido de la retención.\n**Then** el primero queda anonimizado (su requesterEmail ya no es el del solicitante) y el segundo sigue intacto.',
        '**When** se consultan los dos.\n**Then** responden 200.');
    },
    expect: ['CHK-SCEN-RETENTION-UNCOVERED']
  },
  // ── Los lotes con resultado por elemento (DSL 2.30) ──
  {
    id: 'M-USECASES-BATCH-OVER',
    title: 'el lote recorre un campo que el input no tiene',
    extends: 'batch',
    mutate: (d) => {
      ops(d).importTickets.batch.over = 'tickets';
    },
    expect: ['CHK-USECASES-BATCH-OVER']
  },
  {
    id: 'M-USECASES-BATCH-OVER-SCALAR',
    title: 'el lote recorre una lista de cadenas',
    extends: 'batch',
    mutate: (d) => {
      ops(d).importTickets.input.fields.items.type = 'string';
    },
    expect: ['CHK-USECASES-BATCH-OVER']
  },
  {
    id: 'M-USECASES-BATCH-NOT-COMMAND',
    title: 'el lote también lo dispara otra operación',
    extends: 'batch',
    mutate: (d) => {
      ops(d).closeTicket.dispatches = ['importTickets'];
    },
    expect: ['CHK-USECASES-BATCH-NOT-COMMAND']
  },
  {
    id: 'M-USECASES-BATCH-OUTPUT',
    title: 'el lote declara su propia respuesta',
    extends: 'batch',
    mutate: (d) => {
      ops(d).importTickets.output = { fields: { imported: { type: 'int' } } };
    },
    expect: ['CHK-USECASES-BATCH-OUTPUT']
  },
  {
    id: 'M-USECASES-BATCH-OUTPUT-STATUS',
    title: 'un lote per-item que responde 200',
    extends: 'batch',
    mutate: (d) => {
      d.layers.api.endpoints.importTickets.successStatus = 200;
    },
    expect: ['CHK-USECASES-BATCH-OUTPUT']
  },
  {
    id: 'M-USECASES-BATCH-ITEM-ERRORS',
    title: 'itemErrors nombra un error que la operación no declara',
    extends: 'batch',
    mutate: (d) => {
      ops(d).importTickets.batch.itemErrors.push('TICKET_DUPLICATED');
    },
    expect: ['CHK-USECASES-BATCH-ITEM-ERRORS']
  },
  {
    id: 'M-USECASES-BATCH-UNBOUNDED',
    title: 'un lote síncrono de cinco mil elementos',
    extends: 'batch',
    mutate: (d) => {
      ops(d).importTickets.input.fields.items.constraints.maxItems = 5000;
    },
    expect: ['CHK-USECASES-BATCH-UNBOUNDED']
  },
  {
    id: 'M-USECASES-BATCH-NO-AUTH',
    title: 'un lote asíncrono sin capa security',
    extends: 'batch',
    mutate: (d) => {
      ops(d).importTickets.batch.execution = 'async';
      delete d.layers.security;
    },
    // Co-disparada por construcción, como M-PERSIST-HISTORY-NO-SECURITY: el lote entra por la API, y una capa api sin
    // security ya es CHK-API-NO-SECURITY.
    expect: ['CHK-API-NO-SECURITY', 'CHK-USECASES-BATCH-NO-AUTH']
  },
  {
    id: 'M-USECASES-BATCH-ASYNC-ATOMIC',
    title: 'un lote asíncrono que pretende revertirse entero',
    extends: 'batch',
    mutate: (d) => {
      const batch = ops(d).importTickets.batch;
      batch.execution = 'async';
      batch.atomicity = 'all-or-nothing';
      delete batch.itemErrors;
    },
    expect: ['CHK-USECASES-BATCH-ASYNC-ATOMIC']
  },
  // G45 (corrida room-bookings, 2026-12-06): el aviso del ámbito de la clave empujaba a acotar por el llamante la clave
  // de un lote, que ya se acota por el dueño del trabajo y que ningún generador sabe acotar por campos.
  {
    id: 'M-USECASES-BATCH-KEY-SCOPE',
    title: 'la clave de un lote acotada por un campo',
    extends: 'batch',
    mutate: (d) => {
      const op = ops(d).importTickets;
      op.idempotency = { keySource: 'payload-hash', ttlSeconds: 3600, partitionBy: ['items'] };
      // Los desenlaces de la clave y su escenario, como withClientKey, para que la mutación mida solo la regla nueva.
      op.errors.push(
        { code: 'IDEMPOTENCY_KEY_IN_PROGRESS', when: 'Otro lote con la misma clave está en curso.', http: 409 },
        { code: 'IDEMPOTENCY_KEY_REUSED', when: 'La clave ya se usó con otro cuerpo.', http: 409 }
      );
      insertScenarioBefore(
        d,
        '### FL-ESC-001',
        `#### FL-TCK-008-B: dos lotes a la vez con la misma clave

**Given** un lote de tickets nuevo.
**When** se llama a \`importTickets\` dos veces a la vez con ese lote.
**Then** se procesa una sola vez; los rechazos posibles son \`IDEMPOTENCY_KEY_IN_PROGRESS\` e \`IDEMPOTENCY_KEY_REUSED\`.`
      );
    },
    expect: ['CHK-USECASES-BATCH-KEY-SCOPE']
  },
  {
    id: 'M-OBL-BATCH-ATOMICITY-UNDECIDED',
    title: 'nadie decidió si un ticket que falla deshace el lote',
    extends: 'batch',
    mutate: (d) => {
      delete ops(d).importTickets.batch.atomicity;
    },
    expect: ['OBL-BATCH-ATOMICITY-UNDECIDED']
  },
  {
    id: 'M-SCEN-BATCH-UNCOVERED',
    title: 'el escenario del lote solo lo prueba entero en verde',
    extends: 'batch',
    mutate: (d) => {
      replaceIn(d, 'y el segundo \`failed\` con \`REQUESTER_BLOCKED\`', 'y el segundo también');
    },
    expect: ['CHK-SCEN-BATCH-UNCOVERED']
  },
  // ── El historial de cambios consultable (DSL 2.29) ──
  {
    id: 'M-PERSIST-HISTORY-NOT-ROOT',
    title: 'el historial se pide de una entidad interna del agregado',
    extends: 'history',
    mutate: (d) => {
      d.layers.persistence.audit.history.push('TicketNote');
    },
    expect: ['CHK-PERSIST-HISTORY-NOT-ROOT']
  },
  {
    id: 'M-PERSIST-HISTORY-NO-SECURITY',
    title: 'un historial sin capa security que diga quién hizo cada cambio',
    extends: 'history',
    mutate: (d) => {
      delete d.layers.security;
    },
    // Co-disparada por construcción, como CHK-DEPS-REPLICA-UNPERSISTED: la query que lee el historial es de la API, y una
    // capa api sin security ya es CHK-API-NO-SECURITY. Sin api la query se queda huérfana y salen otros ids.
    expect: ['CHK-API-NO-SECURITY', 'CHK-PERSIST-HISTORY-NO-SECURITY']
  },
  {
    id: 'M-USECASES-HISTORY-UNKNOWN',
    title: 'una query lee el historial de una raíz que no lo guarda',
    extends: 'history',
    mutate: (d) => {
      ops(d).getQueueHistory = {
        description: 'Devuelve el historial de cambios de una cola.',
        kind: 'query',
        input: { fields: { id: { type: 'uuid', required: true } } },
        output: { history: 'Queue', paginated: true },
        errors: [{ code: 'QUEUE_NOT_FOUND', when: 'No existe una cola con ese id.', http: 404 }]
      };
      d.layers.api.endpoints.getQueueHistory = { method: 'GET', path: '/queues/{id}/history' };
      addMatrixRow(d, '| getQueueHistory | FL-QUE-003 | usuarios |');
      insertScenarioBefore(d, '### FL-ESC-001', `### FL-QUE-003: el historial de una cola

**Given** una \`Queue\` archivada.
**When** se llama a \`getQueueHistory\` con su id.
**Then** responde 200 con la entrada del archivado primero.`);
    },
    expect: ['CHK-USECASES-HISTORY-UNKNOWN']
  },
  {
    id: 'M-USECASES-HISTORY-SHAPE',
    title: 'la query de historial no es paginada',
    extends: 'history',
    mutate: (d) => {
      ops(d).getTicketHistory.output.paginated = false;
    },
    expect: ['CHK-USECASES-HISTORY-SHAPE']
  },
  {
    id: 'M-USECASES-HISTORY-FILTER',
    title: 'el filtro desde de un historial no es un instante',
    extends: 'history',
    mutate: (d) => {
      ops(d).getTicketHistory.input.fields.from.type = 'string';
    },
    expect: ['CHK-USECASES-HISTORY-FILTER']
  },
  {
    id: 'M-SECURITY-HISTORY-UNSCOPED',
    title: 'la ficha de un ticket ajeno es un 404 y su historial no está acotado',
    extends: 'ownedHistory',
    mutate: (d) => {
      const reads = d.layers.security.ownership.Ticket.reads;
      reads.splice(reads.indexOf('getTicketHistory'), 1);
    },
    expect: ['CHK-SECURITY-HISTORY-UNSCOPED']
  },
  {
    id: 'M-OBL-HISTORY-UNREAD',
    title: 'se guarda el historial de los tickets y ninguna query lo lee',
    extends: 'history',
    mutate: (d) => {
      delete ops(d).getTicketHistory;
      delete d.layers.api.endpoints.getTicketHistory;
      replaceIn(d, '| getTicketHistory | FL-TCK-007 | usuarios |\n', '');
      replaceIn(d, 'se llama a `getTicketHistory` con su id', 'se consulta su historial en la base');
    },
    expect: ['OBL-HISTORY-UNREAD']
  },
  {
    id: 'M-SCEN-HISTORY-UNCOVERED',
    title: 'la query de historial no tiene escenario',
    extends: 'history',
    mutate: (d) => {
      replaceIn(d, 'se llama a `getTicketHistory` con su id', 'se consulta su historial');
    },
    expect: ['CHK-SCEN-HISTORY-UNCOVERED']
  },
  // ── Los plazos de negocio (DSL 2.26) ──
  {
    id: 'M-DOMAIN-CHECK-FIELD-UNKNOWN',
    title: 'un check exige un campo que la entidad no tiene',
    extends: 'checks',
    mutate: (d) => {
      entity(d, 'Ticket').checks[0].requires = 'resolvedAt';
    },
    expect: ['CHK-DOMAIN-CHECK-FIELD-UNKNOWN']
  },
  {
    id: 'M-DOMAIN-CHECK-OP-TYPE',
    title: 'un check ordena un campo de texto',
    extends: 'checks',
    mutate: (d) => {
      entity(d, 'Ticket').checks[2] = { field: 'subject', op: 'gt', value: 'a' };
    },
    expect: ['CHK-DOMAIN-CHECK-OP-TYPE']
  },
  {
    id: 'M-DOMAIN-CHECK-WHEN-STATE',
    title: 'la condición de un check nombra un estado que el enum no tiene',
    extends: 'checks',
    mutate: (d) => {
      entity(d, 'Ticket').checks[0].when.in = ['archived'];
    },
    expect: ['CHK-DOMAIN-CHECK-WHEN-STATE']
  },
  {
    id: 'M-DOMAIN-COMPUTED-PATH',
    title: 'un derivado suma un campo de texto de la hija',
    extends: 'checks',
    mutate: (d) => {
      entity(d, 'Ticket').fields.totalMinutes.computed = { sum: 'notes.body' };
    },
    expect: ['CHK-DOMAIN-COMPUTED-PATH']
  },
  {
    id: 'M-DOMAIN-CHECK-ERROR-UNDECLARED',
    title: 'un check con error propio que ninguna operación que escribe la entidad declara',
    extends: 'checks',
    mutate: (d) => {
      entity(d, 'Ticket').checks[2].error = 'ESCALATION_LIMIT_REACHED';
    },
    expect: ['CHK-DOMAIN-CHECK-ERROR-UNDECLARED']
  },
  {
    id: 'M-DOMAIN-DEADLINE-TO-UNDECLARED',
    title: 'el plazo lleva a un estado al que no se llega desde el suyo',
    extends: 'deadline',
    mutate: (d) => {
      const lifecycle = entity(d, 'Ticket').lifecycle;
      lifecycle.transitions.open = ['closed'];
      lifecycle.transitions.closed = ['expired'];
      ops(d).expireTicket.transitions = [{ entity: 'Ticket', from: ['closed'], to: 'expired' }];
    },
    // Co-disparada por construcción, como CHK-DEPS-REPLICA-UNPERSISTED: si el destino no es una arista, o el `by` declara
    // esa transición (y ya falla la regla de transitions de use-cases) o no la declara, y falla BY-INVALID.
    expect: ['CHK-DOMAIN-DEADLINE-TO-UNDECLARED', 'CHK-DOMAIN-DEADLINE-BY-INVALID']
  },
  {
    id: 'M-DOMAIN-DEADLINE-BY-NO-ID',
    title: 'la operación que caduca no recibe el id de la entidad',
    extends: 'deadline',
    mutate: (d) => {
      ops(d).expireTicket.input = { fields: { reference: { type: 'uuid', required: true } } };
    },
    expect: ['CHK-DOMAIN-DEADLINE-BY-INVALID']
  },
  {
    id: 'M-DOMAIN-DEADLINE-SINCE-INVALID',
    title: 'el plazo se cuenta desde un campo que no es un timestamp',
    extends: 'deadline',
    mutate: (d) => {
      entity(d, 'Ticket').lifecycle.deadlines.open.since = 'escalationLevel';
    },
    expect: ['CHK-DOMAIN-DEADLINE-SINCE-INVALID']
  },
  {
    id: 'M-DOMAIN-DEADLINE-PARAM-UNKNOWN',
    title: 'la duración del plazo es un parámetro que no existe',
    extends: 'deadline',
    mutate: (d) => {
      entity(d, 'Ticket').lifecycle.deadlines.open.after = { parameter: 'ticketTtlHours', unit: 'hours' };
    },
    expect: ['CHK-DOMAIN-DEADLINE-PARAM-UNKNOWN']
  },
  {
    id: 'M-DOMAIN-DEADLINE-BY-SCHEDULED',
    title: 'la operación que caduca es un barrido con schedule',
    extends: 'deadline',
    mutate: (d) => {
      ops(d).expireTicket.schedule = { cron: '*/5 * * * *' };
    },
    // Un barrido nuevo pide además su escenario de dos réplicas: el diseño ha ganado uno, aunque sea por error.
    expect: ['CHK-DOMAIN-DEADLINE-BY-INVALID', 'CHK-SCEN-CLUSTER-UNCOVERED']
  },
  {
    id: 'M-DOMAIN-DEADLINE-LATE-UNDECIDED',
    title: 'el plazo no dice qué pasa con un cierre tardío',
    extends: 'deadline',
    mutate: (d) => {
      delete entity(d, 'Ticket').lifecycle.deadlines.open.lateAction;
    },
    expect: ['CHK-DOMAIN-DEADLINE-LATE-UNDECIDED']
  },
  {
    id: 'M-DOMAIN-DEADLINE-ERROR-UNDECLARED',
    title: 'la operación que saca al ticket de open no declara el error del cierre tardío',
    extends: 'deadline',
    mutate: (d) => {
      ops(d).closeTicket.errors = ops(d).closeTicket.errors.filter((declared) => declared.code !== 'TICKET_EXPIRED');
    },
    // El escenario sigue nombrando TICKET_EXPIRED, que ya no declara nadie: lo dice también la matriz de errores.
    expect: ['CHK-DOMAIN-DEADLINE-ERROR-UNDECLARED']
  },
  {
    id: 'M-SCEN-SORTABLE-UNCOVERED',
    title: 'el listado con sortable solo se prueba con el orden por defecto',
    extends: 'search',
    mutate: (d) => replaceIn(d, ', y otra vez con `?sort=status`.', '.'),
    expect: ['CHK-SCEN-SORTABLE-UNCOVERED']
  },
  {
    id: 'M-SCEN-PAGE-TOTALS',
    title: 'un Then da totales distintos de cero a una página fuera de rango',
    extends: 'search',
    mutate: (d) =>
      replaceIn(
        d,
        '**Then** llegan ordenados por asunto.',
        '**Then** llegan ordenados por asunto; `?page=9` → `items: []`, `totalElements: 3`.'
      ),
    expect: ['CHK-SCEN-PAGE-TOTALS']
  },
  {
    id: 'M-SCEN-PROJECTION-UNKNOWN-FIELD',
    title: 'la proyección enumerada de la convención nombra un campo que la entidad no declara',
    mutate: (d) =>
      replaceIn(
        d,
        '## Matriz de cobertura',
        '## Convenciones de determinación\n\n- **Proyección de `Ticket`**: lleva **exactamente** `id`, `subject`, `status` y `queueName`.\n\n## Matriz de cobertura'
      ),
    expect: ['CHK-SCEN-PROJECTION-UNKNOWN-FIELD']
  },
  {
    id: 'M-SCEN-PAGE-TOTALS-CONVENTION',
    title: 'la convención de paginación condiciona los ceros de la página fuera de rango',
    mutate: (d) =>
      replaceIn(
        d,
        '## Matriz de cobertura',
        '## Convenciones de determinación\n\n- **Paginación**: página vacía o fuera de rango: `items: []` y, si no hay ningún elemento, `totalElements: 0`.\n\n## Matriz de cobertura'
      ),
    expect: ['CHK-SCEN-PAGE-TOTALS']
  },
  {
    id: 'M-USECASES-FILTER-IN-NOT-LIST',
    title: 'un filtro in sobre un input que no es una lista',
    extends: 'search',
    mutate: (d) => {
      delete ops(d).listTickets.input.fields.statuses.list;
    },
    expect: ['CHK-USECASES-FILTER-IN-NOT-LIST']
  },
  {
    id: 'M-USECASES-FILTER-LIST-NOT-IN',
    title: 'una lista que filtra con otro operador que in',
    extends: 'search',
    mutate: (d) => {
      ops(d).listTickets.input.fields.statuses.filter.op = 'eq';
    },
    expect: ['CHK-USECASES-FILTER-TYPE']
  },
  {
    id: 'M-USECASES-FILTER-NE-COMPARE',
    title: 'un filtro ne que dice cómo plegar el texto',
    extends: 'search',
    mutate: (d) => {
      ops(d).listTickets.input.fields.otherThan.compare = 'ignore-case';
    },
    expect: ['CHK-USECASES-FILTER-TYPE']
  },
  {
    id: 'M-USECASES-SEARCH-FIELD',
    title: 'una búsqueda libre sobre un campo que no es texto',
    extends: 'search',
    mutate: (d) => {
      ops(d).listTickets.input.fields.q.search.over.push('escalationLevel');
    },
    expect: ['CHK-USECASES-SEARCH-FIELD']
  },
  {
    id: 'M-USECASES-SORTABLE-FIELD',
    title: 'sortable nombra una relación',
    extends: 'search',
    mutate: (d) => {
      ops(d).listTickets.output.sortable.push('notes');
    },
    expect: ['CHK-USECASES-SORTABLE-FIELD']
  },
  {
    id: 'M-USECASES-SORT-NOT-SORTABLE',
    title: 'el orden por defecto no está entre los que el cliente puede pedir',
    extends: 'search',
    mutate: (d) => {
      ops(d).listTickets.output.sortable = ['status'];
    },
    expect: ['CHK-USECASES-SORT-NOT-SORTABLE']
  },
  {
    id: 'M-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED',
    title: 'un alta que puede violar dos unicidades con error y ninguna regla que diga cuál gana (G125)',
    mutate: (d) => {
      const ticket = d.layers.persistence.entities.Ticket;
      ticket.naturalKey = ['subject'];
      ticket.naturalKeyError = 'TICKET_SUBJECT_TAKEN';
      ticket.indexes = [...ticket.indexes, { fields: ['requesterEmail'], unique: true, error: 'TICKET_EMAIL_TAKEN' }];
      ops(d).createTicket.errors.push(
        { code: 'TICKET_SUBJECT_TAKEN', when: 'Ya hay un ticket con ese asunto.', http: 409 },
        { code: 'TICKET_EMAIL_TAKEN', when: 'Ese solicitante ya tiene un ticket.', http: 409 }
      );
      // Los dos códigos salen en un escenario, para que el único hallazgo sea la precedencia sin decidir.
      replaceIn(
        d,
        '**Then** responde 422 con `REQUESTER_BLOCKED`.',
        '**Then** responde 422 con `REQUESTER_BLOCKED`; con un asunto repetido, 409 con `TICKET_SUBJECT_TAKEN`, y con un solicitante repetido, 409 con `TICKET_EMAIL_TAKEN`.'
      );
    },
    expect: ['OBL-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED']
  },
  {
    id: 'M-QUERY-SORT-UNDECIDED',
    title: 'un listado paginado para personas sin sortable',
    extends: 'search',
    mutate: (d) => {
      delete ops(d).listTickets.output.sortable;
    },
    expect: ['OBL-QUERY-SORT-UNDECIDED']
  },
  {
    id: 'M-API-CONCURRENCY-OP-UNKNOWN',
    title: 'concurrency.operations lista una query',
    extends: 'concurrency',
    mutate: (d) => {
      d.layers.api.concurrency.operations.push('getTicket');
    },
    expect: ['CHK-API-CONCURRENCY-OP-UNKNOWN']
  },
  {
    id: 'M-API-CONCURRENCY-UNVERSIONED',
    title: 'una escritura condicional sobre una raíz sin versión',
    extends: 'concurrency',
    mutate: (d) => {
      d.layers.persistence.consistency.optimisticLocking = 'none';
    },
    expect: ['CHK-API-CONCURRENCY-UNVERSIONED']
  },
  {
    id: 'M-API-CONCURRENCY-CREATE',
    title: 'un alta listada como escritura condicional',
    extends: 'concurrency',
    mutate: (d) => {
      d.layers.api.concurrency.operations.push('createTicket');
    },
    expect: ['CHK-API-CONCURRENCY-CREATE']
  },
  {
    id: 'M-API-CONCURRENCY-NO-READER',
    title: 'ninguna lectura da el ETag de la raíz de una escritura condicional',
    extends: 'concurrency',
    mutate: (d) => {
      ops(d).getTicket.output = { entity: 'Ticket', list: true, sort: ['subject'] };
      // Sin lectura por id, el 201 del alta pierde su Location (CHK-API-CREATED-NO-READ): se aísla respondiendo 200.
      d.layers.api.endpoints.createTicket.successStatus = 200;
    },
    expect: ['CHK-API-CONCURRENCY-NO-READER']
  },
  {
    id: 'M-SCEN-PRECONDITION-UNCOVERED',
    title: 'una escritura condicional sin escenario del 412',
    extends: 'concurrency',
    mutate: (d) => {
      replaceIn(d, 'el segundo 412 con `PRECONDITION_FAILED`; si', 'el segundo vuelve a leer; si');
    },
    expect: ['CHK-SCEN-PRECONDITION-UNCOVERED']
  },
  {
    id: 'M-API-CONCURRENCY-UNDECIDED',
    title: 'un PATCH sobre una raíz con versión en un diseño que no dice nada de la escritura condicional',
    extends: 'concurrency',
    mutate: (d) => {
      delete d.layers.api.concurrency;
      d.layers.api.endpoints.closeTicket.method = 'PATCH';
    },
    expect: ['OBL-API-CONCURRENCY-UNDECIDED']
  },
  // ─── DSL 2.18: el plazo de un rescate, enlazado a un parámetro ────────────────
  // El base no tiene barridos: closeTicket no declara schedule, así que cada mutación dispara ese
  // motivo una vez, más el suyo propio si lo tiene (de ahí las repeticiones).
  {
    id: 'M-USECASES-STALLED-AFTER-NO-SWEEP',
    title: 'un plazo de rescate en una operación que no es un barrido',
    mutate: (d) => {
      d.manifest.parameters = {
        closeAfterMinutes: { type: 'int', description: 'Minutos hasta cerrar.', default: 15, testValue: 15, requiredInProduction: false }
      };
      ops(d).closeTicket.transitions[0].stalledAfter = { parameter: 'closeAfterMinutes', unit: 'minutes' };
    },
    expect: ['CHK-USECASES-STALLED-AFTER-INVALID']
  },
  {
    id: 'M-USECASES-STALLED-AFTER-UNKNOWN-PARAM',
    title: 'el plazo de un rescate nombra un parámetro que el manifiesto no declara',
    mutate: (d) => {
      ops(d).closeTicket.transitions[0].stalledAfter = { parameter: 'noExiste', unit: 'minutes' };
    },
    expect: ['CHK-USECASES-STALLED-AFTER-INVALID', 'CHK-USECASES-STALLED-AFTER-INVALID']
  },
  {
    id: 'M-USECASES-STALLED-AFTER-NOT-INT',
    title: 'el plazo de un rescate nombra un parámetro que no es entero',
    mutate: (d) => {
      d.manifest.parameters = {
        closeAfter: { type: 'string', description: 'Un texto cualquiera.', default: 'x', testValue: 'x', requiredInProduction: false }
      };
      ops(d).closeTicket.transitions[0].stalledAfter = { parameter: 'closeAfter', unit: 'minutes' };
    },
    expect: ['CHK-USECASES-STALLED-AFTER-INVALID', 'CHK-USECASES-STALLED-AFTER-INVALID']
  },
  {
    id: 'M-USECASES-IDEM-PARTITION-UNKNOWN',
    title: 'el ámbito de la clave nombra un campo que la operación no recibe',
    mutate: (d) => {
      withClientKey(d, ['required', 'race', 'reuse']);
      ops(d).createTicket.idempotency.partitionBy = ['tenantId'];
    },
    expect: ['CHK-USECASES-IDEM-PARTITION-UNKNOWN']
  },
  {
    id: 'M-MSG-IDENTITY-RESOLVEDBY-UNDECIDED',
    title: 'HTTP resuelve la identidad 1:N y la suscripción no dice contra qué',
    extends: 'm2m',
    mutate: (d) => {
      // La credencial de un bot es una de varias de su cola: resolvedBy por HTTP.
      entity(d, 'Queue').fields.botKeys = { type: 'string', list: true, description: 'Credenciales de los bots de la cola.' };
      d.layers.security.authentication.callerIdentity.from.resolvedBy = 'Queue.botKeys';
      // Y la misma identidad llega por el broker, leída de la envoltura, sin resolvedBy.
      ops(d).noteEscalation.input.fields.requestedBy = { type: 'string' };
      d.layers.messaging.subscriptions.TicketEscalated.identity = {
        field: 'requestedBy',
        from: { location: 'field', name: 'metadata.source' },
        onUnresolved: 'deadLetter',
        trustedPublishers: 'Solo publica el equipo de guardia, autenticado ante el broker.'
      };
    },
    expect: ['CHK-MSG-IDENTITY-RESOLVEDBY-UNDECIDED']
  },
  // DSL 2.33 (designGap subscription-identity-resolution): por HTTP la identidad es el cliente máquina, y por el broker hay
  // que decir que el nombre del emisor se resuelve contra los serviceClients.
  {
    id: 'M-MSG-IDENTITY-SERVICE-CLIENT-UNDECLARED',
    title: 'HTTP identifica por el cliente máquina y la suscripción no dice contra qué resuelve el emisor',
    extends: 'm2m',
    mutate: (d) => {
      ops(d).noteEscalation.input.fields.requestedBy = { type: 'string' };
      d.layers.messaging.subscriptions.TicketEscalated.identity = {
        field: 'requestedBy',
        from: { location: 'field', name: 'metadata.source' },
        onUnresolved: 'deadLetter',
        trustedPublishers: 'Solo publica el equipo de guardia, autenticado ante el broker.'
      };
    },
    expect: ['CHK-MSG-IDENTITY-SERVICE-CLIENT-UNDECLARED']
  },
  {
    id: 'M-MSG-IDENTITY-SERVICE-CLIENT-NONE',
    title: 'resolvesTo: serviceClient y ningún cliente máquina tiene los scopes de la operación',
    extends: 'm2m',
    mutate: (d) => {
      ops(d).noteEscalation.input.fields.requestedBy = { type: 'string' };
      d.layers.messaging.subscriptions.TicketEscalated.identity = {
        field: 'requestedBy',
        from: { location: 'field', name: 'metadata.source' },
        resolvesTo: 'serviceClient',
        onUnresolved: 'deadLetter',
        trustedPublishers: 'Solo publica el equipo de guardia, autenticado ante el broker.'
      };
      // La regla de la operación pide dos scopes, y cada uno lo tiene un cliente distinto: ninguno los tiene los dos.
      d.layers.security.serviceClients['pager-bridge'] = { description: 'Puente del buscapersonas.', scopes: ['ticket:write'] };
      d.layers.security.access.rules.noteEscalation = { level: 'required', roles: ['agent'], scopes: ['ticket:read', 'ticket:write'] };
    },
    expect: ['CHK-MSG-IDENTITY-SERVICE-CLIENT-NONE']
  },
  {
    id: 'M-SEC-SERVICE-NO-SCOPES',
    title: 'una regla level: service sin scopes',
    extends: 'm2m',
    mutate: (d) => {
      d.layers.api.endpoints.getTicket.audience = 'services';
      d.layers.security.access.rules.getTicket = { level: 'service' };
      delete d.layers.security.serviceClients['oncall-bot'].scopes;
    },
    expect: ['CHK-SEC-SERVICE-NO-SCOPES']
  },
  {
    id: 'M-SECURITY-SCOPING-EXEMPT-CLIENT-UNKNOWN',
    title: 'un cliente exento del alcance que serviceClients no declara',
    extends: 'scoping',
    mutate: (d) => {
      d.layers.security.authentication.scoping.exemptClients = ['ghost-bot'];
    },
    expect: ['CHK-SECURITY-SCOPING-EXEMPT-CLIENT-UNKNOWN']
  },
  // ── autorización por propietario (2.23) ──
  {
    id: 'M-SECURITY-OWNERSHIP-ENTITY',
    title: 'una regla de propiedad sobre una entidad que no existe',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Incident = { ...d.layers.security.ownership.Ticket };
    },
    expect: ['CHK-SECURITY-OWNERSHIP-ENTITY']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-OWNER-FIELD',
    title: 'el dueño es un campo que la entidad no tiene',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.owner = 'openedByAgent';
    },
    expect: ['CHK-SECURITY-OWNERSHIP-OWNER-PATH']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-OWNER-TO-MANY',
    title: 'el camino al dueño cruza una relación a-muchos',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.owner = 'notes.body';
    },
    expect: ['CHK-SECURITY-OWNERSHIP-OWNER-PATH']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-NO-CALLER',
    title: 'una regla de propiedad sin identidad del llamante',
    extends: 'ownership',
    mutate: (d) => {
      delete d.layers.security.authentication.callerIdentity;
      // Sin callerIdentity, el campo del input es uno más y no se estampa: se quita para medir solo la regla.
      delete ops(d).createTicket.input.fields.callerSubject;
      delete ops(d).closeTicket.input.fields.callerSubject;
    },
    expect: ['CHK-SECURITY-OWNERSHIP-NO-CALLER']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-OPERATION',
    title: 'una regla de propiedad nombra una operación que no existe',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.operations.push('reopenTicket');
    },
    expect: ['CHK-SECURITY-OWNERSHIP-OPERATION']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-CALLER-NOT-RECEIVED',
    title: 'una operación acotada por propiedad no recibe la identidad del llamante',
    extends: 'ownership',
    mutate: (d) => {
      delete ops(d).closeTicket.input.fields.callerSubject;
    },
    expect: ['CHK-SECURITY-OWNERSHIP-CALLER-NOT-RECEIVED']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-ERROR-NOT-403',
    title: 'el error de propiedad declarado con otro status',
    extends: 'ownership',
    mutate: (d) => {
      ops(d).closeTicket.errors.find((e) => e.code === 'TICKET_NOT_OWNED').http = 409;
      replaceIn(d, 'responde 403 con `code` = `"TICKET_NOT_OWNED"`', 'responde 409 con `code` = `"TICKET_NOT_OWNED"`');
    },
    expect: ['CHK-SECURITY-OWNERSHIP-ERROR-UNDECLARED']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-ERROR-UNDECLARED',
    title: 'una operación acotada por propiedad no declara el error: su 403 ya no lo produce nada',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.operations.push('archiveQueue');
      d.layers['use-cases'].operations.archiveQueue.input.fields.callerSubject = { type: 'string', required: true, description: 'Claim sub del token.' };
    },
    expect: ['CHK-SECURITY-OWNERSHIP-ERROR-UNDECLARED']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-QUERY-IN-OPERATIONS',
    title: 'una lectura acotada por propiedad con la nota de la 2.23 en vez de en reads',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.operations.push('getTicket');
    },
    expect: ['CHK-SECURITY-OWNERSHIP-QUERY-IN-OPERATIONS']
  },
  {
    id: 'M-SECURITY-OWNERSHIP-EXEMPT-ROLE-UNKNOWN',
    title: 'un rol exento de la propiedad que no está en el catálogo',
    extends: 'ownership',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.exemptRoles = ['supervisor'];
    },
    expect: ['CHK-SECURITY-OWNERSHIP-EXEMPT-ROLE-UNKNOWN']
  },
  {
    id: 'M-OBL-RESOURCE-SCOPE-OWNERSHIP-ELSEWHERE',
    title: 'un 403 de propiedad en una operación que la regla de propiedad no nombra',
    extends: 'ownership',
    mutate: (d) => {
      ops(d).getTicket.errors.push({ code: 'TICKET_NOT_OWNED', when: 'Quien llama no abrió el ticket.', http: 403 });
      replaceIn(d, '503 con `DIRECTORY_UNAVAILABLE`.', '503 con `DIRECTORY_UNAVAILABLE`; si no lo abrió, 403 con `TICKET_NOT_OWNED`.');
    },
    expect: ['OBL-RESOURCE-SCOPE']
  },
  // ── lectura acotada y identidad opcional (2.27) ──
  {
    id: 'M-SECURITY-READS-OPERATION',
    title: 'una escritura listada como lectura acotada',
    extends: 'scopedReads',
    mutate: (d) => {
      d.layers.security.authentication.scoping.reads.push('closeTicket');
    },
    expect: ['CHK-SECURITY-READS-OPERATION']
  },
  {
    id: 'M-SECURITY-READS-LEVEL',
    title: 'una lectura acotada que es pública',
    extends: 'scopedReads',
    mutate: (d) => {
      d.layers.security.access.rules.listTickets = { level: 'public' };
    },
    expect: ['CHK-SECURITY-READS-LEVEL']
  },
  {
    id: 'M-SECURITY-READS-MISS-ERROR',
    title: 'una lectura por id con readMiss forbidden que no declara el 403 de la regla',
    extends: 'ownedReads',
    mutate: (d) => {
      d.layers.security.ownership.Ticket.readMiss = 'forbidden';
    },
    expect: ['CHK-SECURITY-READS-MISS-ERROR']
  },
  {
    id: 'M-SECURITY-SCOPING-READ-PATH',
    title: 'el alcance acota una entidad a la que las lecturas no llegan',
    extends: 'scopedReads',
    mutate: (d) => {
      d.layers.security.authentication.scoping.over = 'Queue.name';
    },
    expect: ['CHK-SECURITY-SCOPING-READ-PATH', 'CHK-SECURITY-SCOPING-READ-PATH']
  },
  {
    id: 'M-OBL-READ-SCOPE-UNDECIDED',
    title: 'un alcance que no dice si sus lecturas se acotan',
    extends: 'scoping',
    mutate: (d) => {
      delete d.layers.security.authentication.scoping.reads;
    },
    expect: ['OBL-READ-SCOPE-UNDECIDED', 'OBL-READ-SCOPE-UNDECIDED']
  },
  {
    id: 'M-SCEN-READ-SCOPE-UNCOVERED',
    title: 'un listado acotado sin escenario de la fila ajena',
    extends: 'scopedReads',
    mutate: (d) => {
      replaceIn(d, '**Then** solo aparece el primero; el ticket fuera de su alcance no aparece.', '**Then** aparece el primero.');
    },
    expect: ['CHK-SCEN-READ-SCOPE-UNCOVERED']
  },
  {
    id: 'M-SECURITY-OPTIONAL-RULE',
    title: 'una regla optional que exige un rol',
    extends: 'optionalAuth',
    mutate: (d) => {
      d.layers.security.access.rules.listTickets.roles = ['agent'];
    },
    expect: ['CHK-SECURITY-OPTIONAL-RULE']
  },
  {
    id: 'M-USECASES-OPTIONAL-CALLER-REQUIRED',
    title: 'una operación optional que exige el campo de la identidad del llamante',
    extends: 'optionalAuth',
    mutate: (d) => {
      d.layers.security.authentication.callerIdentity = { field: 'callerSubject', from: { source: 'claim', name: 'sub' } };
      d.layers.security.access.rules.getTicket = { level: 'optional' };
      ops(d).getTicket.input.fields.callerSubject = { type: 'string', required: true, description: 'Claim sub del token.' };
    },
    expect: ['CHK-USECASES-OPTIONAL-CALLER-REQUIRED']
  },
  {
    id: 'M-USECASES-DISPATCH-UNKNOWN',
    title: 'una operación despacha algo que use-cases no declara',
    mutate: (d) => {
      ops(d).closeTicket.dispatches = ['notifyRequester'];
    },
    expect: ['CHK-USECASES-DISPATCH-TARGET']
  },
  {
    id: 'M-USECASES-DISPATCH-QUERY',
    title: 'una operación despacha una query',
    mutate: (d) => {
      ops(d).closeTicket.dispatches = ['getTicket'];
    },
    expect: ['CHK-USECASES-DISPATCH-TARGET']
  },
  {
    id: 'M-USECASES-DISPATCH-SELF',
    title: 'una operación se despacha a sí misma',
    mutate: (d) => {
      ops(d).closeTicket.dispatches = ['closeTicket'];
    },
    expect: ['CHK-USECASES-DISPATCH-TARGET']
  },
  {
    id: 'M-SEC-SERVICES-PUBLIC',
    title: 'un endpoint para máquinas con una regla pública',
    extends: 'm2m',
    mutate: (d) => {
      d.layers.api.endpoints.getTicket.audience = 'services';
      d.layers.security.access.rules.getTicket = { level: 'public' };
      delete d.layers.security.serviceClients['oncall-bot'].scopes;
    },
    expect: ['CHK-SEC-SERVICES-PUBLIC']
  },
  {
    id: 'M-SEC-CLIENTS-NO-MACHINE-ENDPOINT',
    title: 'clientes máquina declarados y ningún endpoint para ellos',
    extends: 'm2m',
    mutate: (d) => {
      delete d.layers.api.endpoints.getTicket.audience;
      delete d.layers.security.access.rules.getTicket.scopes;
      delete d.layers.security.serviceClients['oncall-bot'].scopes;
    },
    expect: ['CHK-SEC-CLIENTS-NO-MACHINE-ENDPOINT']
  },
  {
    id: 'M-SEC-CLIENT-SCOPE-UNUSED',
    title: 'un cliente máquina con un scope que ninguna regla exige',
    extends: 'm2m',
    mutate: (d) => {
      d.layers.security.permissions['ticket:export'] = { description: 'Exportar tickets.' };
      d.layers.security.serviceClients['oncall-bot'].scopes.push('ticket:export');
    },
    expect: ['CHK-SEC-CLIENT-SCOPE-UNUSED']
  },
  {
    id: 'M-SEC-SCOPE-UNGRANTED',
    title: 'un scope exigido que no tiene ningún cliente',
    extends: 'm2m',
    mutate: (d) => {
      delete d.layers.security.serviceClients['oncall-bot'].scopes;
    },
    expect: ['CHK-SEC-SCOPE-UNGRANTED']
  },
  {
    id: 'M-SCEN-UNDECLARED-CLIENT',
    title: 'un escenario nombra un cliente máquina que no existe',
    mutate: (d) =>
      replaceIn(d, '**Then** responde 200 con el ticket.', '**Then** responde 200 con el ticket, también con la credencial de máquina del cliente `billing`.'),
    expect: ['CHK-SCEN-UNDECLARED-CLIENT']
  },
  {
    id: 'M-SCEN-UNDECLARED-ROLE',
    title: 'un escenario nombra un rol que no existe',
    mutate: (d) =>
      replaceIn(d, '**Then** llegan ordenados por asunto.', '**Then** llegan ordenados por asunto, también para el rol `supervisor`.'),
    expect: ['CHK-SCEN-UNDECLARED-ROLE']
  },

  // ─── R5, tanda C: persistence, storage y mail ───────────────────────────────
  {
    id: 'M-PERSIST-COMPUTED-NATURAL-KEY',
    title: 'la naturalKey de una hija sobre un campo computed',
    mutate: (d) => {
      entity(d, 'TicketNote').fields.position = { type: 'int', computed: 'posición de la nota en la colección' };
      d.layers.persistence.entities.TicketNote = { naturalKey: ['position'] };
    },
    expect: ['CHK-PERSIST-COMPUTED-NATURAL-KEY']
  },
  {
    id: 'M-PERSIST-DECLARED-NO-LOCKVERSION',
    title: "optimisticLocking: declared sin ninguna raíz con lockVersion",
    mutate: (d) => {
      d.layers.persistence.consistency.optimisticLocking = 'declared';
      // El code del conflicto nombrado (y con escenario): si no, se abriría OBL-CONCURRENCY-CODE.
      ops(d).closeTicket.errors.push({ code: 'CONCURRENT_MODIFICATION', when: 'Otro agente cerró el ticket a la vez.', http: 409 });
      replaceIn(d, 'y sale un correo al solicitante.', 'y sale un correo al solicitante; un cierre simultáneo da 409 con `CONCURRENT_MODIFICATION`.');
    },
    expect: ['CHK-PERSIST-DECLARED-NO-LOCKVERSION']
  },
  {
    id: 'M-STORAGE-BUCKET-UNUSED',
    title: 'un bucket que ningún campo file usa',
    mutate: (d) => {
      d.layers.storage.buckets.exports = {
        visibility: 'private',
        allowedContentTypes: ['text/csv'],
        maxSizeMb: 5,
        signedUrlTtlSeconds: 300,
        description: 'Exportaciones de tickets.'
      };
    },
    expect: ['CHK-STORAGE-BUCKET-UNUSED']
  },
  {
    id: 'M-STORAGE-NO-SIGNED-TTL',
    title: 'un bucket private sin caducidad del enlace firmado',
    mutate: (d) => {
      delete d.layers.storage.buckets.ticketAttachments.signedUrlTtlSeconds;
    },
    expect: ['CHK-STORAGE-NO-SIGNED-TTL']
  },
  {
    id: 'M-MAIL-OP-UNGUARDED',
    title: 'una operación sin guarda que manda correo',
    mutate: (d) => {
      d.layers.mail.sentBy.push('createTicket');
    },
    expect: ['CHK-MAIL-OP-UNGUARDED']
  },
  {
    id: 'M-MAIL-SENDER-NO-FALLBACK',
    title: 'remitente sacado de un dato y sin respaldo',
    mutate: (d) => {
      d.layers.mail.sender = { source: 'data', description: 'Cada cola tiene su remitente.' };
    },
    expect: ['CHK-MAIL-SENDER-NO-FALLBACK']
  },
  {
    id: 'M-MAIL-HTML-NO-TEXT',
    title: 'correo html sin alternativa de texto',
    mutate: (d) => {
      d.layers.mail.delivery.parts = ['html'];
    },
    expect: ['CHK-MAIL-HTML-NO-TEXT']
  },
  {
    id: 'M-MAIL-NO-DECLARED-VARIABLES',
    title: 'plantillas como dato sin variables declaradas',
    mutate: (d) => {
      d.layers.mail.templating = { source: 'data' };
    },
    expect: ['CHK-MAIL-NO-DECLARED-VARIABLES']
  },

  // ─── R5, tanda D: messaging y las señales de mecanismo en los escenarios ──────
  {
    id: 'M-SCEN-OUTBOX-UNAVAILABLE',
    title: 'outbox sin el escenario del canal caído',
    extends: 'outbox',
    mutate: (d) => replaceIn(d, '**Given** un ticket en `open` y el broker detenido.', '**Given** un ticket en `open`.'),
    expect: ['CHK-SCEN-OUTBOX-UNAVAILABLE']
  },
  {
    id: 'M-SCEN-OUTBOX-EXHAUSTED',
    title: 'outbox sin el escenario del relay que se rinde',
    extends: 'outbox',
    mutate: (d) => {
      replaceIn(d, '#### FL-OBX-001-B: el relay se rinde', '#### FL-OBX-001-B: el relay publica');
      replaceIn(d, 'cuyos reintentos del relay están agotados.', 'pendiente de publicar.');
      replaceIn(d, 'informa del evento abandonado y `TicketClosed` no se publica.', 'publica `TicketClosed` una vez.');
    },
    expect: ['CHK-SCEN-OUTBOX-EXHAUSTED']
  },
  {
    id: 'M-SCEN-RESCUE-UNCOVERED',
    title: 'un barrido que saca filas de un estado en vuelo sin escenario de rescate',
    extends: 'escalation',
    mutate: (d) => {
      // Un segundo barrido sobre `awaitingAck` que NO es la reconciliación de la activación: esa
      // queda fuera de la regla, porque espera a un tercero y no a otra réplica nuestra.
      ops(d).expirePages = {
        description: 'Devuelve a la cola los avisos caducados.',
        kind: 'command',
        input: 'void',
        output: 'void',
        schedule: { cron: '0 * * * *' },
        transitions: [{ entity: 'Ticket', from: ['awaitingAck'], to: 'open' }]
      };
      addMatrixRow(d, '| expirePages | FL-PAG-004 | programada |');
      // Nombrado, y con sus dos réplicas: si no, saltaría también el aviso de clúster.
      insertScenarioBefore(
        d,
        '### FL-ESC-001',
        '### FL-PAG-004: caducidad de avisos\n\n**Given** un ticket en `awaitingAck`, con dos réplicas vivas.\n**When** corre `expirePages`.\n**Then** vuelve a `open` una sola vez.'
      );
    },
    expect: ['CHK-SCEN-RESCUE-UNCOVERED']
  },
  {
    id: 'M-SCEN-RECONCILE-EXPIRED',
    title: 'una reconciliación sin el escenario de la espera agotada',
    extends: 'escalation',
    mutate: (d) =>
      replaceIn(
        d,
        '**Given** un ticket esperando más de diez minutos sin respuesta de la guardia, con dos réplicas vivas.',
        '**Given** un ticket en `awaitingAck`, con dos réplicas vivas.'
      ),
    expect: ['CHK-SCEN-RECONCILE-EXPIRED']
  },
  {
    id: 'M-SCEN-IDEM-RACE',
    title: 'una operación idempotente sin el escenario de la carrera',
    mutate: (d) => {
      withClientKey(d, ['required', 'race', 'reuse']);
      // El título también da la señal («a la vez»): la regla lee el bloque entero.
      replaceIn(d, 'dos altas a la vez con la misma clave', 'dos altas seguidas con la misma clave');
      replaceIn(d, 'dos veces a la vez con esa clave', 'dos veces seguidas con esa clave');
    },
    expect: ['CHK-SCEN-IDEM-RACE']
  },
  {
    id: 'M-SCEN-CLUSTER-UNCOVERED',
    title: 'un barrido cuyo duplicado se vería sin escenario con dos instancias',
    extends: 'escalation',
    mutate: (d) => {
      replaceIn(d, 'sin respuesta de la guardia, con dos réplicas vivas.', 'sin respuesta de la guardia.');
      replaceIn(d, ', una sola vez aunque corran las dos réplicas.', '.');
    },
    expect: ['CHK-SCEN-CLUSTER-UNCOVERED']
  },
  {
    id: 'M-SCEN-REDELIVERY-UNCOVERED',
    title: 'una suscripción con guarda sin el escenario de reentrega',
    mutate: (d) => {
      replaceIn(d, '#### FL-ESC-001-B: reentrega de la escalada', '#### FL-ESC-001-B: segunda escalada');
      replaceIn(d, '**When** se reentrega el mismo mensaje.', '**When** llega otra escalada del ticket.');
      replaceIn(d, '**Then** no hay segundo efecto: el nivel de escalada no cambia.', '**Then** el nivel de escalada sube.');
    },
    expect: ['CHK-SCEN-REDELIVERY-UNCOVERED']
  },
  {
    id: 'M-MSG-PUBLISH-EXTERNAL',
    title: 'se publica en un canal que posee otro sistema',
    mutate: (d) => {
      const messaging = d.layers.messaging;
      messaging.channels.directoryFeed = { description: 'Canal del directorio corporativo.', external: true };
      messaging.publishing.events.TicketClosed.channel = 'directoryFeed';
    },
    expect: ['CHK-MSG-PUBLISH-EXTERNAL']
  },
  {
    id: 'M-MSG-SHARED-CHANNEL-NO-DISCRIMINATOR',
    title: 'dos suscripciones en un canal y una sin envoltura ni discriminator',
    mutate: (d) => {
      d.layers.messaging.subscriptions.TicketPriorityRaised = {
        description: 'Un sistema externo sube la prioridad de un ticket.',
        source: 'oncall',
        nature: 'request',
        channel: 'ticketEvents',
        payload: { ticketId: { type: 'uuid', required: true }, level: { type: 'int', required: true } },
        contract: { envelope: 'none' },
        triggers: 'noteEscalation',
        input: { ticketId: 'ticketId', level: 'level' },
        // Sin reintentos: sin envoltura ni messageId no hay guarda, y reintentar sería error.
        onFailure: { deadLetter: true }
      };
    },
    expect: ['CHK-MSG-SHARED-CHANNEL-NO-DISCRIMINATOR']
  },
  {
    id: 'M-MSG-EXTERNAL-NO-CONTRACT',
    title: 'una suscripción a un canal external sin contract',
    mutate: (d) => {
      const messaging = d.layers.messaging;
      messaging.channels.oncallRequests = { description: 'Peticiones del equipo de guardia.', external: true };
      const sub = messaging.subscriptions.TicketEscalated;
      sub.channel = 'oncallRequests';
      delete sub.contract;
      sub.onFailure = { deadLetter: true };
    },
    expect: ['CHK-MSG-EXTERNAL-NO-CONTRACT']
  },
  {
    id: 'M-MSG-KEEL-MESSAGEID',
    title: 'contract.messageId con envoltura keel',
    mutate: (d) => {
      d.layers.messaging.subscriptions.TicketEscalated.contract.messageId = { location: 'field', name: 'ticketId' };
    },
    expect: ['CHK-MSG-KEEL-MESSAGEID']
  },
  {
    id: 'M-MSG-CONTRACT-FIELD-ASSUMED',
    title: 'un discriminator de campo que no está en el payload de una envoltura propia',
    mutate: (d) => {
      const sub = d.layers.messaging.subscriptions.TicketEscalated;
      sub.contract = {
        envelope: 'wrapped',
        payloadPath: 'data',
        discriminator: { location: 'field', name: 'meta.type', value: 'ticket.escalated' }
      };
      sub.onFailure = { deadLetter: true };
    },
    expect: ['CHK-MSG-CONTRACT-FIELD-ASSUMED']
  },
  {
    id: 'M-MSG-PAYLOAD-FIELD-UNUSED',
    title: 'un campo del payload que no alimenta el input',
    mutate: (d) => {
      d.layers.messaging.subscriptions.TicketEscalated.payload.note = { type: 'string' };
    },
    expect: ['CHK-MSG-PAYLOAD-FIELD-UNUSED']
  },
  {
    id: 'M-MSG-EVENT-NOT-EMITTED',
    title: 'un evento publicado que nadie emite',
    mutate: (d) => {
      d.layers.messaging.publishing.events.TicketReopened = {
        channel: 'ticketEvents',
        description: 'Un ticket se reabrió.',
        payload: { ticketId: { type: 'uuid', required: true } }
      };
    },
    expect: ['CHK-MSG-EVENT-NOT-EMITTED']
  },
  {
    id: 'M-MSG-CHANNEL-UNUSED',
    title: 'un canal que nadie referencia',
    mutate: (d) => {
      d.layers.messaging.channels.auditTrail = { description: 'Rastro de auditoría.' };
    },
    expect: ['CHK-MSG-CHANNEL-UNUSED']
  },

  // ─── R5, tanda E: http-clients y dependencies ───────────────────────────────
  {
    id: 'M-HTTP-PATH-NO-PARAMS',
    title: 'un path con variables sin request.pathParams',
    mutate: (d) => {
      delete d.layers['http-clients'].clients.directory.calls.getProfile.request;
    },
    expect: ['CHK-HTTP-PATH-NO-PARAMS']
  },
  {
    id: 'M-HTTP-TYPED-NO-ROUTE',
    title: 'una respuesta tipada sin method ni path',
    mutate: (d) => {
      const call = d.layers['http-clients'].clients.directory.calls.getProfile;
      delete call.request;
      delete call.method;
      delete call.path;
    },
    expect: ['CHK-HTTP-TYPED-NO-ROUTE']
  },
  {
    id: 'M-HTTP-BREAKER-NO-FALLBACK',
    title: 'un circuitBreaker sin fallback',
    mutate: (d) => {
      d.layers['http-clients'].clients.directory.calls.getProfile.circuitBreaker = {
        failureRateThreshold: 50,
        slidingWindowSize: 10,
        waitDurationMs: 20000
      };
    },
    expect: ['CHK-HTTP-BREAKER-NO-FALLBACK']
  },
  {
    id: 'M-HTTP-RETRY-UNSAFE',
    title: 'se reintenta un POST ajeno sin idempotency',
    extends: 'escalation',
    mutate: (d) => {
      d.layers['http-clients'].clients.pager.calls.page.retry = {
        maxAttempts: 3,
        backoff: 'exponential',
        initialDelayMs: 200,
        retryOn: ['timeout']
      };
    },
    expect: ['CHK-HTTP-RETRY-UNSAFE']
  },
  {
    id: 'M-HTTP-IDEMPOTENCY-ON-GET',
    title: 'idempotency en una llamada GET',
    mutate: (d) => {
      d.layers['http-clients'].clients.directory.calls.getProfile.idempotency = { keyFrom: 'payload-hash' };
    },
    expect: ['CHK-HTTP-IDEMPOTENCY-ON-GET']
  },
  // G56: appliedOn solo vale en una llamada sin response cuyas activaciones degradan todas.
  {
    id: 'M-HTTP-APPLIED-ON-RESPONSE',
    title: 'appliedOn en una llamada que declara response',
    mutate: (d) => {
      d.layers['http-clients'].clients.directory.calls.getProfile.appliedOn = [404];
    },
    expect: ['CHK-HTTP-APPLIED-ON-UNUSABLE']
  },
  {
    id: 'M-HTTP-APPLIED-ON-NO-OUTCOME',
    title: 'appliedOn en una llamada que ninguna activación degradada usa',
    mutate: (d) => {
      d.layers['http-clients'].clients.directory.calls.forgetProfile = {
        contract: 'DELETE /profiles/{email} olvida el perfil; un 404 es que ya no estaba.',
        method: 'DELETE',
        path: '/profiles/{email}',
        request: { pathParams: { email: { type: 'string', required: true } } },
        timeoutMs: 2000,
        appliedOn: [404]
      };
    },
    expect: ['CHK-HTTP-APPLIED-ON-UNUSABLE']
  },
  {
    id: 'M-HTTP-CLIENT-UNUSED',
    title: 'un cliente HTTP que ninguna dependencia usa',
    mutate: (d) => {
      d.layers['http-clients'].clients.billing = {
        purpose: 'Consultar facturas.',
        calls: { getInvoice: { contract: 'GET /invoices devuelve las facturas.', method: 'GET', path: '/invoices', timeoutMs: 1000 } }
      };
    },
    expect: ['CHK-HTTP-CLIENT-UNUSED']
  },
  // G47: sin capa dependencies, el cliente lo llaman solo las rules en prosa y build no sabe quién lo usa.
  {
    id: 'M-HTTP-CLIENT-UNUSED-NO-DEPENDENCIES',
    title: 'un cliente HTTP en un diseño sin capa dependencies',
    mutate: (d) => {
      delete d.layers.dependencies;
    },
    expect: ['CHK-HTTP-CLIENT-UNUSED']
  },
  {
    id: 'M-DEPS-EXPOSED-ON-DEMAND-LIST',
    title: 'un dato on-demand expuesto en un listado',
    mutate: (d) => {
      const need = d.layers.dependencies.dependencies.directory.needs.requesterProfile;
      need.usedBy = ['getTicket', 'listTickets'];
      need.exposedAs = 'requesterName';
    },
    expect: ['CHK-DEPS-EXPOSED-ON-DEMAND-LIST']
  },
  {
    id: 'M-DEPS-REPLICA-KEY-NOT-UNIQUE',
    title: 'el keyField de una réplica no es unique',
    extends: 'replica',
    mutate: (d) => {
      delete entity(d, 'Requester').fields.email.unique;
    },
    expect: ['CHK-DEPS-REPLICA-KEY-NOT-UNIQUE']
  },
  {
    id: 'M-DEPS-REPLICA-UNPERSISTED',
    title: 'la entidad de una réplica sin persistencia',
    extends: 'replica',
    mutate: (d) => {
      delete d.layers.persistence.entities.Requester;
    },
    // Co-disparado a propósito: una réplica es la raíz de su agregado, y una raíz sin almacén es
    // también CHK-PERSIST-ROOT-UNMAPPED. Aislarlo exigiría hacer de la réplica una entidad
    // interna de otro agregado, que es retorcer el diseño para contentar al corpus.
    expect: ['CHK-DEPS-REPLICA-UNPERSISTED', 'CHK-PERSIST-ROOT-UNMAPPED']
  },
  {
    id: 'M-DEPS-REPLICA-DUPLICATED',
    title: 'dos needs replican la misma entidad',
    extends: 'replica',
    mutate: (d) => {
      const needs = d.layers.dependencies.dependencies.directory.needs;
      needs.requesterMirror = structuredClone(needs.requesterCopy);
    },
    expect: ['CHK-DEPS-REPLICA-DUPLICATED']
  },
  {
    id: 'M-DEPS-ERROR-NOT-IN-OPS',
    title: 'el error de un need que no declara ninguna de sus operaciones',
    mutate: (d) => {
      d.layers.dependencies.dependencies.directory.needs.requesterProfile.onUnavailable.error = 'QUEUE_NOT_FOUND';
    },
    expect: ['CHK-DEPS-ERROR-NOT-IN-OPS']
  },
  {
    id: 'M-DEPS-SOURCE-MISMATCH',
    title: 'una réplica alimentada por un evento de otro source',
    extends: 'replica',
    mutate: (d) => {
      Object.assign(d.layers.messaging.subscriptions.RequesterUpdated, { source: 'oncall', nature: 'request' });
    },
    expect: ['CHK-DEPS-SOURCE-MISMATCH']
  },
  {
    id: 'M-DEPS-PUBLISH-WITHOUT-OUTBOX',
    title: 'un encargo publicado con reliability best-effort',
    mutate: (d) => {
      d.layers.dependencies.dependencies.directory.activations = {
        announceClosure: {
          description: 'Aviso del cierre al directorio.',
          triggeredBy: ['closeTicket'],
          via: { publishes: 'TicketClosed' },
          effect: 'El directorio sabe que el ticket del solicitante está cerrado.',
          awaits: 'acknowledgement'
        }
      };
    },
    expect: ['CHK-DEPS-PUBLISH-WITHOUT-OUTBOX']
  },
  {
    id: 'M-DEPS-NO-UNANSWERED-AFTER',
    title: 'una reconciliación sin umbral de silencio',
    extends: 'escalation',
    mutate: (d) => {
      delete d.layers.dependencies.dependencies.pager.activations.pageOncall.unansweredAfterSeconds;
    },
    expect: ['CHK-DEPS-NO-UNANSWERED-AFTER']
  },
  // ─── DSL 2.33: el umbral de silencio, enlazado a un parámetro (corrida order de prueba-gelsa, D2) ────
  {
    id: 'M-DEPS-UNANSWERED-AFTER-UNKNOWN-PARAM',
    title: 'el umbral de silencio nombra un parámetro que el manifiesto no declara',
    extends: 'escalation',
    mutate: (d) => {
      const activation = d.layers.dependencies.dependencies.pager.activations.pageOncall;
      delete activation.unansweredAfterSeconds;
      activation.unansweredAfter = { parameter: 'noExiste', unit: 'minutes' };
    },
    expect: ['CHK-DEPS-UNANSWERED-AFTER-INVALID']
  },
  {
    id: 'M-DEPS-UNANSWERED-AFTER-NOT-INT',
    title: 'el umbral de silencio nombra un parámetro que no es entero',
    extends: 'escalation',
    mutate: (d) => {
      d.manifest.parameters = {
        pageTimeout: { type: 'string', description: 'Un texto cualquiera.', default: 'x', testValue: 'x', requiredInProduction: false }
      };
      const activation = d.layers.dependencies.dependencies.pager.activations.pageOncall;
      delete activation.unansweredAfterSeconds;
      activation.unansweredAfter = { parameter: 'pageTimeout', unit: 'minutes' };
    },
    expect: ['CHK-DEPS-UNANSWERED-AFTER-INVALID']
  },
  {
    id: 'M-DEPS-UNANSWERED-DUPLICATES-PARAMETER',
    title: 'la activación fija el umbral en segundos y la regla del barrido lo mide contra un parámetro',
    extends: 'escalation',
    mutate: (d) => {
      d.manifest.parameters = {
        pageTimeoutMinutes: { type: 'int', description: 'Minutos sin respuesta de la guardia.', default: 10, testValue: 1, requiredInProduction: false }
      };
      ops(d).sweepPages.rules = ['Un ticket en awaitingAck con pageAwaitingSince de más de pageTimeoutMinutes vuelve a la cola.'];
    },
    expect: ['CHK-DEPS-UNANSWERED-DUPLICATES-PARAMETER']
  },
  {
    id: 'M-DEPS-RECONCILE-NO-WAIT-STATE',
    title: 'una reconciliación de un encargo que no deja nada esperando',
    extends: 'escalation',
    mutate: (d) => {
      d.layers.dependencies.dependencies.pager.activations.pageOncall.triggeredBy = ['getTicket'];
    },
    expect: ['CHK-DEPS-RECONCILE-NO-WAIT-STATE']
  },
  {
    id: 'M-DEPS-AWAITING-CREATEDAT',
    title: 'la marca de espera es createdAt',
    extends: 'escalation',
    mutate: (d) => {
      entity(d, 'Ticket').fields.createdAt = { type: 'timestamp', generated: true };
      d.layers.persistence.audit.timestamps = 'declared';
      d.layers.dependencies.dependencies.pager.activations.pageOncall.awaitingSince = 'createdAt';
    },
    expect: ['CHK-DEPS-AWAITING-CREATEDAT']
  },
  {
    id: 'M-DEPS-RECONCILE-UNLINKED',
    title: 'un barrido de reconciliación que no toca lo que reconcilia',
    // Con la compensación: su `abandonEscalation` sigue ejecutando awaitingAck → open, así que
    // quitarle la transición al barrido no deja la arista sin nadie que la recorra.
    extends: 'compensation',
    mutate: (d) => {
      const sweep = ops(d).sweepPages;
      delete sweep.transitions;
      sweep.emits = ['TicketClosed'];
    },
    expect: ['CHK-DEPS-RECONCILE-UNLINKED']
  },
  {
    id: 'M-DEPS-RECONCILE-NO-INDEX',
    title: 'el barrido busca por un estado que ningún índice encabeza',
    extends: 'escalation',
    mutate: (d) => {
      d.layers.persistence.entities.Ticket.indexes = [['requesterEmail', 'status']];
    },
    expect: ['CHK-DEPS-RECONCILE-NO-INDEX']
  },
  {
    id: 'M-SCEN-COMPENSATION-UNCOVERED',
    title: 'una compensación cuyo evento no nombra ningún escenario',
    extends: 'compensation',
    mutate: (d) => {
      replaceIn(d, '**When** llega `PageRejected`.', '**When** llega el rechazo de la guardia.');
      replaceIn(d, '**Given** el mismo `PageRejected` del flujo anterior.', '**Given** el mismo rechazo del flujo anterior.');
    },
    expect: ['CHK-SCEN-COMPENSATION-UNCOVERED']
  },
  {
    id: 'M-SCEN-COMPENSATION-NO-REDELIVERY',
    title: 'una compensación sin el escenario de reentrega',
    extends: 'compensation',
    mutate: (d) => {
      replaceIn(d, '#### FL-PAG-003-B: rechazo reentregado y simultáneo', '#### FL-PAG-003-B: rechazo simultáneo');
      replaceIn(d, '**When** se reentrega el mismo mensaje y, en otra prueba, se entrega dos veces a la vez.', '**When** llegan dos rechazos a la vez.');
      replaceIn(d, '**Then** no hay segundo efecto.', '**Then** el ticket queda en `open`.');
    },
    expect: ['CHK-SCEN-COMPENSATION-NO-REDELIVERY']
  },
  {
    id: 'M-SCEN-COMPENSATION-NO-CONCURRENT',
    title: 'una compensación sin el escenario de la doble entrega simultánea',
    extends: 'compensation',
    mutate: (d) => {
      replaceIn(d, '#### FL-PAG-003-B: rechazo reentregado y simultáneo', '#### FL-PAG-003-B: rechazo reentregado');
      replaceIn(d, '**When** se reentrega el mismo mensaje y, en otra prueba, se entrega dos veces a la vez.', '**When** se reentrega el mismo mensaje.');
    },
    expect: ['CHK-SCEN-COMPENSATION-NO-CONCURRENT']
  },
  {
    id: 'M-DEPS-COMPENSATION-EXTERNAL-NO-MESSAGEID',
    title: 'una compensación sobre canal externo guardada solo por el lifecycle',
    extends: 'compensation',
    mutate: (d) => {
      const messaging = d.layers.messaging;
      messaging.channels.pagerEvents = { description: 'Canal del servicio de guardias.', external: true };
      Object.assign(messaging.subscriptions.PageRejected, { channel: 'pagerEvents', contract: { envelope: 'none' } });
    },
    expect: ['CHK-DEPS-COMPENSATION-EXTERNAL-NO-MESSAGEID']
  },
  {
    id: 'M-DEPS-CALL-FIELD-UNSOURCED',
    title: 'la llamada de una activación exige un campo que no sale de la operación que la dispara',
    extends: 'escalation',
    mutate: (d) => {
      d.layers['http-clients'].clients.pager.calls.page.request.body.urgency = { type: 'string', required: true };
    },
    expect: ['CHK-DEPS-CALL-FIELD-UNSOURCED']
  },
  {
    id: 'M-DEPS-COMPENSATION-NO-RETRY',
    title: 'la suscripción de una compensación sin reintentos',
    extends: 'compensation',
    mutate: (d) => {
      d.layers.messaging.subscriptions.PageRejected.onFailure = { deadLetter: true };
    },
    expect: ['CHK-DEPS-COMPENSATION-NO-RETRY']
  },
  {
    id: 'M-DEPS-COMPENSATION-SILENCE',
    title: 'un encargo compensado sin reconciliación',
    extends: 'compensation',
    mutate: (d) => {
      const activation = d.layers.dependencies.dependencies.pager.activations.pageOncall;
      delete activation.reconciledBy;
      delete activation.unansweredAfterSeconds;
      delete activation.awaitingSince;
      // Sin DLQ: si no, saltaría también el aviso de la DLQ sin reejecución, que se mide aparte.
      d.layers.messaging.subscriptions.PageRejected.onFailure.deadLetter = false;
      // `sweepPages` deja de ser la reconciliación y pasa a ser un rescate: que lo diga.
      replaceIn(d, 'un ticket esperando más de diez minutos', 'un ticket atascado esperando más de diez minutos');
    },
    expect: ['CHK-DEPS-COMPENSATION-SILENCE']
  },
  {
    id: 'M-DEPS-COMPENSATION-DLQ-NO-RERUN',
    title: 'lo que una compensación manda a la DLQ no tiene cómo reejecutarse',
    extends: 'compensation',
    mutate: (d) => {
      // Una compensación sin `undoes`, en una dependencia sin activaciones: el único sitio donde
      // este aviso no llega acompañado del de la reconciliación que falta.
      const deps = d.layers.dependencies.dependencies;
      deps.directory.compensations = deps.pager.compensations.map(({ onEvent, description }) => ({ onEvent, description }));
      delete deps.pager.compensations;
    },
    expect: ['CHK-DEPS-COMPENSATION-DLQ-NO-RERUN']
  },
  {
    id: 'M-DEPS-COMPENSATION-NO-RESTORE',
    title: 'una compensación que no devuelve el estado que movió el encargo',
    extends: 'compensation',
    mutate: (d) => {
      // Mueve OTRA entidad en vez de devolver el ticket: sigue teniendo una transición, que es la guarda
      // que la deja reintentable (sin ninguna co-dispararía CHK-MSG-RETRY-AFTER-CLAIM).
      ops(d).abandonEscalation.transitions = [{ entity: 'Queue', from: ['active'], to: 'archived' }];
    },
    expect: ['CHK-DEPS-COMPENSATION-NO-RESTORE']
  },
  {
    id: 'M-DEPS-COMPENSATION-PROVIDER-UNTOLD',
    title: 'el fallo lo publica un tercero y nadie se lo dice al proveedor',
    extends: 'compensation',
    mutate: (d) => {
      Object.assign(d.layers.messaging.subscriptions.PageRejected, { source: 'oncall', nature: 'request' });
      // Con el origen de TicketEscalated compartiría su cola en RabbitMQ: sin esto saltaría también CHK-MSG-RETRY-NOT-FOUND-SHARED.
      d.layers.messaging.subscriptions.PageRejected.onFailure.retryNotFound = false;
    },
    expect: ['CHK-DEPS-COMPENSATION-PROVIDER-UNTOLD']
  },
  {
    id: 'M-DEPS-SAGA-INCOMPLETE',
    title: 'una operación que encarga a dos proveedores y solo compensa uno',
    extends: 'compensation',
    mutate: (d) => {
      d.layers.dependencies.dependencies.directory.activations = {
        flagRequester: {
          description: 'Marca al solicitante como escalado en el directorio.',
          triggeredBy: ['escalateTicket'],
          via: { client: 'directory', call: 'getProfile' },
          effect: 'El directorio sabe que el solicitante tiene un ticket escalado.',
          awaits: 'acknowledgement',
          onFailure: { action: 'ignore' }
        }
      };
    },
    expect: ['CHK-DEPS-SAGA-INCOMPLETE']
  },
  {
    id: 'M-MSG-SOURCE-UNDECLARED',
    title: 'una suscripción fact cuyo source no es una dependencia',
    mutate: (d) => {
      delete d.layers.messaging.subscriptions.TicketEscalated.nature;
    },
    expect: ['CHK-MSG-SOURCE-UNDECLARED']
  },

  // ─── payments ────────────────────────────────────────────────────────────────────
  {
    id: 'M-PAYMENTS-OP-UNKNOWN',
    title: 'la operación de captura de la capa payments no existe',
    extends: 'payments',
    mutate: (d) => {
      d.layers.payments.capture.operation = 'capturePriorityChargeLater';
    },
    expect: ['CHK-PAYMENTS-OP-UNKNOWN']
  },
  {
    id: 'M-PAYMENTS-FLOW-MISMATCH',
    title: 'authorize-capture sin operación de captura',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.payments.capture;
      // La operación sigue existiendo con su endpoint: solo se le quita su papel en la capa.
    },
    expect: ['CHK-PAYMENTS-FLOW-MISMATCH']
  },
  {
    id: 'M-PAYMENTS-CAPABILITY-UNBACKED',
    title: 'una devolución parcial sin declarar la capacidad partial-refund',
    extends: 'payments',
    mutate: (d) => {
      d.layers.payments.capabilities = ['customer-action', 'off-session'];
    },
    expect: ['CHK-PAYMENTS-CAPABILITY-UNBACKED']
  },
  {
    id: 'M-PAYMENTS-FIELD-UNKNOWN',
    title: 'el importe del cobro es un entero, no un decimal',
    extends: 'payments',
    mutate: (d) => {
      ops(d).requestPriorityCharge.input.fields.amount.type = 'long';
      d.layers.messaging.subscriptions.PriorityChargeRequested.payload.amount.type = 'long';
    },
    expect: ['CHK-PAYMENTS-FIELD-UNKNOWN']
  },
  // DSL 2.33 (corrida payment de prueba-gelsa, D7): el medio guardado lleva un resumen de tarjeta obligatorio que el
  // input no trae y que el diseño no atribuye a la pasarela.
  {
    id: 'M-PAYMENTS-SAVED-CARD-UNSOURCED',
    title: 'el medio guardado lleva un resumen de tarjeta obligatorio que no informa nadie',
    extends: 'payments',
    mutate: (d) => {
      d.layers.domain.types.CardSummary = {
        description: 'Resumen visible de una tarjeta guardada.',
        fields: {
          brand: { type: 'string', required: true, constraints: { maxLength: 30 } },
          last4: { type: 'string', required: true, constraints: { pattern: '^[0-9]{4}$' } }
        }
      };
      d.layers.domain.entities.Payment.fields.card = { type: 'CardSummary', required: true };
      ops(d).savePaymentMethod.output = { entity: 'Payment' };
    },
    expect: ['CHK-PAYMENTS-SAVED-CARD-UNSOURCED']
  },
  {
    id: 'M-PAYMENTS-RECORD-UNKNOWN',
    title: 'la marca de espera del registro no es una marca de tiempo',
    extends: 'payments',
    mutate: (d) => {
      d.layers.payments.record.awaitingSince = 'currency';
    },
    expect: ['CHK-PAYMENTS-RECORD-UNKNOWN']
  },
  {
    id: 'M-PAYMENTS-FAILURE-VOCABULARY',
    title: 'el motivo de fallo con un valor propio en vez del vocabulario neutro',
    extends: 'payments',
    mutate: (d) => {
      d.layers.domain.types.PaymentFailureReason.values.push('cardBlockedByIssuer');
    },
    expect: ['CHK-PAYMENTS-FAILURE-VOCABULARY']
  },
  {
    id: 'M-PAYMENTS-INFLIGHT-INVALID',
    title: 'la captura declara como suyo el estado en vuelo de la devolución',
    extends: 'payments',
    mutate: (d) => {
      // Apunta al estado en vuelo de OTRA acción: la captura no entra en él y su desenlace no
      // sale de él, así que una captura cuya respuesta se pierda no la encuentra el barrido.
      d.layers.payments.capture.inFlight = 'refunding';
    },
    expect: ['CHK-PAYMENTS-INFLIGHT-INVALID', 'CHK-PAYMENTS-INFLIGHT-INVALID']
  },
  {
    id: 'M-PAYMENTS-REFERENCE-UNGUARDED',
    title: 'la referencia del cobro fuera de la clave natural del registro',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.persistence.entities.Payment.naturalKey;
    },
    expect: ['CHK-PAYMENTS-REFERENCE-UNGUARDED']
  },
  {
    id: 'M-PAYMENTS-ASYNC-NEEDS-OFF-SESSION',
    title: 'el cobro entra por evento y la capa no puede cobrar sin el cliente',
    extends: 'payments',
    mutate: (d) => {
      const payments = d.layers.payments;
      payments.capabilities = ['partial-refund', 'customer-action'];
      delete payments.savePaymentMethod;
      delete payments.charge.source.saved;
      // `savePaymentMethod` deja de ser pieza de la capa pero sigue siendo una operación con endpoint.
    },
    expect: ['CHK-PAYMENTS-ASYNC-NEEDS-OFF-SESSION']
  },
  {
    id: 'M-PAYMENTS-OUTCOME-SILENT',
    title: 'el cobro se pide por evento y su rechazo no se publica',
    extends: 'payments',
    mutate: (d) => {
      delete ops(d).markFailed.emits;
      delete d.layers.messaging.publishing.events.PriorityChargeFailed;
      replaceIn(d, ' y se publica `PriorityChargeFailed`', '');
    },
    expect: ['CHK-PAYMENTS-OUTCOME-SILENT']
  },
  {
    id: 'M-PAYMENTS-OUTCOME-NO-TRANSITION',
    title: 'la operación de un desenlace no mueve el lifecycle del registro',
    extends: 'payments',
    mutate: (d) => {
      // Mueve otra cosa: la cola del ticket. Sin transiciones dispararía también el aviso de la
      // operación que no deja rastro; y la transición a `canceled` la sigue ejecutando alguien
      // (la captura, aquí), o saltaría el de la transición del lifecycle que nadie ejecuta.
      ops(d).markCanceled.transitions = [{ entity: 'Queue', from: ['active'], to: 'archived' }];
      ops(d).capturePriorityCharge.transitions.push({ entity: 'Payment', from: ['authorized'], to: 'canceled' });
    },
    expect: ['CHK-PAYMENTS-OUTCOME-NO-TRANSITION']
  },
  {
    id: 'M-PAYMENTS-OUTCOME-EXPOSED',
    title: 'la operación que registra la captura tiene puerta propia',
    extends: 'payments',
    mutate: (d) => {
      delete ops(d).markCaptured.internal;
      ops(d).markCaptured.errors = [{ code: 'PAYMENT_NOT_FOUND', when: 'No hay cobro con esa referencia.', http: 404 }];
      d.layers.api.endpoints.markCaptured = {
        method: 'POST',
        path: '/priority-charges/{chargeRequestId}/captured',
        successStatus: 204
      };
    },
    expect: ['CHK-PAYMENTS-OUTCOME-EXPOSED']
  },
  {
    id: 'M-PAYMENTS-OUTCOME-INPUT-UNBACKED',
    title: 'el desenlace de la anulación recibe un motivo que la capa no nombra',
    extends: 'payments',
    mutate: (d) => {
      ops(d).markCanceled.input.fields.cancelNote = { type: 'string', constraints: { maxLength: 200 } };
    },
    expect: ['CHK-PAYMENTS-OUTCOME-INPUT-UNBACKED']
  },
  {
    id: 'M-PAYMENTS-OUTCOME-MISSING',
    title: 'una devolución sin la operación que registra su desenlace',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.payments.outcomes.refunded;
      // `markRefunded` sigue siendo internal y con escenario: solo deja de estar enlazada.
    },
    expect: ['CHK-PAYMENTS-OUTCOME-MISSING']
  },
  {
    id: 'M-PAYMENTS-SWEEP-INVALID',
    title: 'el barrido de los cobros en duda no lo dispara el reloj',
    extends: 'payments',
    mutate: (d) => {
      delete ops(d).sweepPendingCharges.schedule;
      ops(d).sweepPendingCharges.internal = true;
    },
    expect: ['CHK-PAYMENTS-SWEEP-INVALID']
  },
  {
    id: 'M-PAYMENTS-FOLLOWUP-REJECTED',
    title: 'la captura no dice qué pasa cuando la pasarela contesta que no',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.payments.capture.onRejected;
    },
    expect: ['OBL-PAYMENTS-FOLLOWUP-REJECTED']
  },
  {
    id: 'M-PAYMENTS-REFUND-REFERENCE',
    title: 'con devoluciones parciales, la devolución no dice qué la identifica ante la pasarela',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.payments.refund.reference;
    },
    expect: ['OBL-PAYMENTS-REFUND-REFERENCE']
  },
  {
    id: 'M-PAYMENTS-REFUND-REFERENCE-UNSTORED',
    title: 'la referencia de la devolución no se guarda: el barrido no puede consultar la devolución en vuelo',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.domain.entities.Payment.fields.refundRequestId;
    },
    expect: ['CHK-PAYMENTS-REFUND-REFERENCE-UNSTORED']
  },
  {
    id: 'M-PAYMENTS-REFUND-REFERENCE-OPTIONAL',
    title: 'la referencia de la devolución es un campo opcional del input',
    extends: 'payments',
    mutate: (d) => {
      d.layers['use-cases'].operations.refundPriorityCharge.input.fields.refundRequestId.required = false;
    },
    expect: ['CHK-PAYMENTS-FIELD-UNKNOWN']
  },
  {
    id: 'M-PAYMENTS-REFUND-REFERENCE-UNKNOWN',
    title: 'la referencia de la devolución no es un campo del input',
    extends: 'payments',
    mutate: (d) => {
      d.layers.payments.refund.reference = 'refundKey';
    },
    expect: ['CHK-PAYMENTS-FIELD-UNKNOWN']
  },
  {
    id: 'M-PAYMENTS-CAPTURE-REFERENCE',
    title: 'la captura declara una referencia propia, que solo tiene la devolución',
    extends: 'payments',
    mutate: (d) => {
      d.layers.payments.capture.reference = 'chargeRequestId';
    },
    expect: ['CHK-PAYMENTS-FIELD-UNKNOWN']
  },
  {
    id: 'M-PAYMENTS-REJECTED-ERROR-UNKNOWN',
    title: 'el rechazo de la captura responde con un error que la operación no declara',
    extends: 'payments',
    mutate: (d) => {
      d.layers.payments.capture.onRejected = { error: 'CAPTURE_REJECTED' };
    },
    expect: ['CHK-PAYMENTS-REJECTED-ERROR-UNKNOWN']
  },
  {
    id: 'M-PAYMENTS-REFERENCE-REUSED',
    title: 'el cobro por evento no dice qué se hace con un mensaje distinto de la misma referencia',
    extends: 'payments',
    mutate: (d) => {
      delete d.layers.messaging.subscriptions.PriorityChargeRequested.onFailure.acknowledgeOn;
    },
    expect: ['OBL-PAYMENTS-REFERENCE-REUSED']
  },
  {
    id: 'M-MSG-ACK-CODE-UNKNOWN',
    title: 'la suscripción confirma un error que la operación disparada no puede dar',
    extends: 'payments',
    mutate: (d) => {
      d.layers.messaging.subscriptions.PriorityChargeRequested.onFailure.acknowledgeOn = ['CHARGE_DUPLICATED'];
    },
    expect: ['CHK-MSG-ACK-CODE-UNKNOWN']
  }
];

/**
 * Los ids que este corpus NO puede ver, y por qué. El runner evalúa `checkCrossRefs` en
 * memoria; estos los emite `validateService` fuera de ese módulo, a partir de archivos que un
 * diseño en memoria no tiene (los contratos derivados de `docs/`, el `flow-review.yaml`). Los
 * falsa su propio test, con un derivado saboteado por id.
 */
export const SIN_MUTACION = {
  'CHK-DOCS-OPENAPI-DRIFT': 'lo emite derived-coherence.js contra docs/<servicio>/; lo falsa test/derived-coherence.test.js',
  'CHK-DOCS-ASYNCAPI-DRIFT': 'lo emite derived-coherence.js contra docs/<servicio>/; lo falsa test/derived-coherence.test.js',
  'CHK-DOCS-POSTMAN-DRIFT': 'lo emite derived-coherence.js contra docs/<servicio>/; lo falsa test/derived-coherence.test.js',
  'CHK-SCEN-FLOW-REVIEW-STALE': 'lo emite validate-service.js desde flow-review.yaml; lo falsa test/flow-review.test.js',
  'CHK-SCEN-FLOW-REVIEW-EXHAUSTED': 'lo emite validate-service.js desde flow-review.yaml; lo falsa test/flow-review.test.js'
};
