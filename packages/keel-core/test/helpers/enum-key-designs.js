// Los diseños DERIVADOS con una raíz cuya clave natural es un ENUM (la clave constante que hace imposible un segundo
// registro de configuración), en los dos modelos: ninguna fixture la tiene. La forma salió de la corrida
// notifications-spring del 2026-12-02 (`SenderSettings.key`), donde el finder de la clave citaba en keel-spring un tipo
// que nadie importaba y el proyecto recién generado no compilaba. Los comparten los cuatro generadores.

function withEnumKeyRoot(layers) {
  layers.domain.entities.MailerSettings = {
    description: 'Configuración del servicio; existe como mucho una.',
    fields: {
      id: { type: 'uuid', id: true, generated: true },
      key: { type: 'enum', values: ['default'], default: 'default', unique: true, description: 'Clave constante: impide un segundo registro.' },
      signature: { type: 'string', required: true, constraints: { maxLength: 120 } }
    }
  };
  layers.domain.aggregates.MailerSettings = { root: 'MailerSettings' };
  layers.persistence.entities.MailerSettings = { persisted: true, naturalKey: ['key'] };
}

export const ENUM_KEY_DESIGNS = [
  { name: 'mailer-enum-key', from: 'notification-mailer', root: 'MailerSettings', field: 'key', mutate: withEnumKeyRoot },
  { name: 'mailer-mongo-enum-key', from: 'notification-mailer-mongo', root: 'MailerSettings', field: 'key', mutate: withEnumKeyRoot }
];
