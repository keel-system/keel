// Los diseños DERIVADOS con un value object persistido que lleva campos OPCIONALES, en los dos modelos: ninguna fixture lo
// tiene. La forma salió del diseño notifications v0.4.0 de keel-registry (`SenderSnapshot`, con `name` y `replyToAddress`
// opcionales), que keel-go rechazaba porque ninguna red medía su mapeo. Los comparten las redes de persistencia de
// keel-nest, keel-dotnet y keel-go y el compile-check de keel-spring.
//
// Los miembros cubren las tres formas: obligatorio, opcional y lista. Las muestras de las redes alternan un value object con
// sus opcionales llenos y otro con ellos vacíos, en el orden de los miembros; `fallback` queda ausente entero, porque el
// `exactlyOne` lo excluye (sampleBlanks de keel-core/gen/entity-checks.js).

function withMailProfile(layers) {
  layers.domain.types.MailIdentityKind = { description: 'De quién es una identidad de correo.', values: ['person', 'team'] };
  layers.domain.types.MailIdentity = {
    description: 'Una identidad de correo: su dirección y lo que se sepa de ella.',
    fields: {
      address: { type: 'EmailAddress', required: true },
      name: { type: 'string', constraints: { maxLength: 120 } },
      replyTo: { type: 'EmailAddress' },
      kind: { type: 'MailIdentityKind' },
      priority: { type: 'int', constraints: { min: 1 } },
      quota: { type: 'decimal', constraints: { scale: 2 } },
      since: { type: 'date' },
      verifiedAt: { type: 'timestamp' },
      confirmed: { type: 'boolean' }
    }
  };
  layers.domain.entities.MailProfile = {
    description: 'Las identidades con las que sale un correo.',
    fields: {
      id: { type: 'uuid', id: true, generated: true },
      label: { type: 'string', required: true, constraints: { maxLength: 120 } },
      sender: { type: 'MailIdentity', required: true },
      returnPath: { type: 'MailIdentity', required: true },
      backup: { type: 'MailIdentity' },
      archive: { type: 'MailIdentity' },
      fallback: { type: 'MailIdentity' },
      copies: { type: 'MailIdentity', list: true, required: true }
    },
    checks: [{ exactlyOne: ['backup', 'fallback'] }]
  };
  layers.domain.aggregates.MailProfile = { root: 'MailProfile' };
  layers.persistence.entities.MailProfile = { persisted: true };
}

export const OPTIONAL_VO_DESIGNS = [
  { name: 'mailer-optional-vo', from: 'notification-mailer', root: 'MailProfile', mutate: withMailProfile },
  { name: 'mailer-mongo-optional-vo', from: 'notification-mailer-mongo', root: 'MailProfile', mutate: withMailProfile }
];
