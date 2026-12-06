// El plazo de 2.26 sobre una HIJA del agregado (G46, inc. 7a del plan de robustez): `verification-codes` con su código
// de verificación metido dentro de un buzón. `VerificationCode` pasa a ser hija de `Inbox` (relación uno a muchos), y
// su plazo en `pending` lo arma el save del buzón y lo despacha el cronómetro con los dos ids (`inboxId`,
// `verificationCodeId`: deadlines.js, D4). Ninguna fixture tenía esa forma: la destapó room-bookings 0.1.0, donde
// spring, nest y dotnet emitían un handler que no compilaba y un save que no armaba nada, y keel-go la rechazaba.

const uuid = { type: 'uuid', required: true };

function insideAnInbox(layers) {
  const domain = layers.domain;
  domain.entities.Inbox = {
    description: 'Buzón de una dirección: guarda los códigos que se le emitieron.',
    fields: {
      id: { type: 'uuid', id: true, generated: true },
      address: { type: 'string', required: true, personal: true, constraints: { maxLength: 254 }, description: 'Dirección del buzón.' }
    },
    relations: {
      codes: { entity: 'VerificationCode', cardinality: 'one-to-many', description: 'Los códigos emitidos al buzón.' }
    }
  };
  domain.aggregates = { ...(domain.aggregates ?? {}), Inbox: { root: 'Inbox', entities: ['VerificationCode'] } };

  // La retención es de una raíz: el código ya no lo es.
  const persistence = layers.persistence;
  delete persistence.entities.VerificationCode.retention;
  persistence.entities.Inbox = { persisted: true };

  const operations = layers['use-cases'].operations;
  operations.openInbox = {
    description: 'Abre el buzón de una dirección.',
    kind: 'command',
    input: { fields: { address: { type: 'string', required: true, constraints: { maxLength: 254 } } } },
    output: { entity: 'Inbox' }
  };
  operations.issueCode.input.fields = { inboxId: uuid, email: operations.issueCode.input.fields.email };
  operations.issueCode.output = { entity: 'Inbox' };
  operations.issueCode.errors = [{ code: 'INBOX_NOT_FOUND', when: 'No existe un buzón con ese identificador.', http: 404 }];
  operations.verifyCode.input.fields = { inboxId: uuid, verificationCodeId: uuid, code: operations.verifyCode.input.fields.code };
  operations.verifyCode.output = { entity: 'Inbox' };
  operations.getCode.description = 'Consulta un buzón con sus códigos.';
  operations.getCode.output = { entity: 'Inbox' };
  operations.getCode.errors = [{ code: 'INBOX_NOT_FOUND', when: 'No existe un buzón con ese identificador.', http: 404 }];
  operations.expireCode.input.fields = { inboxId: uuid, verificationCodeId: uuid };

  const endpoints = layers.api.endpoints;
  endpoints.openInbox = { method: 'POST', path: '/inboxes', successStatus: 201 };
  endpoints.issueCode = { method: 'POST', path: '/inboxes/{inboxId}/codes', successStatus: 201 };
  endpoints.verifyCode = { method: 'POST', path: '/inboxes/{inboxId}/codes/{verificationCodeId}/verification', successStatus: 200 };
  endpoints.getCode = { method: 'GET', path: '/inboxes/{id}' };
}

export const CHILD_DEADLINE_DESIGNS = [
  { name: 'inbox-child-deadline', from: 'verification-codes', mutate: insideAnInbox },
  { name: 'inbox-child-deadline-mongo', from: 'verification-codes-mongo', mutate: insideAnInbox }
];
