// Los diseños DERIVADOS de las dos formas de un ENUM que no compilaban en keel-dotnet (corrida notifications-dotnet,
// 2026-12-03). Ninguna fixture las tenía:
//
//   · G28: un campo OPCIONAL que se llama como su enum (`failureReason: FailureReason`) y un check del agregado que lo
//     compara con un valor. En C# la propiedad `FailureReason?` tapa al tipo y `FailureReason.DeliveryRejected` se
//     resuelve a la propiedad (la regla «Color Color» solo salva una propiedad exactamente del tipo, no `Nullable<T>`).
//   · G29: el índice único CONDICIONADO de una hija con la condición sobre un enum (`role: primary`): el relevo del
//     adaptador compara con la constante del enum, y el `using` de Enums solo entraba con un finder.
//
// Solo relacional: la guarda del agregado es la misma en los dos modelos, y el relevo no existe en el documento.

function withShadowedEnumCheck(layers) {
  layers.domain.types.FailureReason = {
    description: 'Por qué no salió un envío.',
    values: ['delivery-rejected', 'delivery-error']
  };
  const notification = layers.domain.entities.Notification;
  notification.fields.failureReason = { type: 'FailureReason', description: 'Por qué falló, si falló. Se llama como su tipo a propósito.' };
  notification.checks = [
    ...(notification.checks ?? []),
    { requires: 'sendingSince', when: { field: 'failureReason', in: ['delivery-rejected', 'delivery-error'] } }
  ];
}

// Sobre Application y no sobre Template: los finders de Template ya nombran TemplateStatus y le traían el `using` de Enums,
// así que el relevo no se notaba. Application no tiene ningún finder con un enum: ahí solo el relevo lo pide.
function withEnumConditionedChild(layers) {
  layers.domain.types.ContactRole = {
    description: 'El papel de un contacto de la aplicación.',
    values: ['primary', 'secondary']
  };
  layers.domain.entities.ApplicationContact = {
    description: 'Persona de contacto de una aplicación; como mucho una primary.',
    fields: {
      id: { type: 'uuid', id: true, generated: true },
      name: { type: 'string', required: true, constraints: { maxLength: 120 } },
      role: { type: 'ContactRole', required: true, default: 'secondary' }
    },
    relations: {
      application: { entity: 'Application', cardinality: 'many-to-one', required: true, description: 'La aplicación del contacto.' }
    }
  };
  const application = layers.domain.entities.Application;
  application.relations = { ...(application.relations ?? {}), contacts: { entity: 'ApplicationContact', cardinality: 'one-to-many' } };
  layers.domain.aggregates.Application = { ...layers.domain.aggregates.Application, entities: ['ApplicationContact'] };
  layers.persistence.entities.ApplicationContact = {
    persisted: true,
    indexes: [
      {
        fields: ['application'],
        unique: true,
        when: { field: 'role', equals: 'primary' },
        error: 'CONCURRENT_MODIFICATION',
        description: 'Como mucho un contacto primary por aplicación.'
      }
    ]
  };
}

export const ENUM_SHADOW_DESIGNS = [
  { name: 'mailer-shadowed-enum-check', from: 'notification-mailer', mutate: withShadowedEnumCheck },
  { name: 'mailer-child-conditional-enum', from: 'notification-mailer', mutate: withEnumConditionedChild }
];
