// La lectura acotada de una HIJA del agregado (G55, corridas room-bookings del inc. 7 del plan de robustez, 2026-12-06):
// `security.ownership.<Hija>.reads` con el dueño en un campo de la propia hija. Las cuatro notas mandaban a un
// `loadScoped` de la hija que no existe (no es raíz); ahora la hija se carga por el puerto de su raíz con
// `findBy<Hija>Id` y la compara el handler (keel-core/src/lib/gen/read-scope.js, `childScopedRead`). Ninguna fixture
// tenía esa forma: el sujeto es el buzón de G46 con su código suelto (`getVerificationCode`) leído solo por su titular.

import { CHILD_DEADLINE_DESIGNS } from './child-deadline-designs.js';

function readByItsHolder(layers) {
  CHILD_DEADLINE_DESIGNS[0].mutate(layers);
  layers.domain.entities.VerificationCode.fields.issuedTo = {
    type: 'string',
    required: true,
    constraints: { maxLength: 128 },
    description: 'El subject de quien pidió el código: el único que lo puede leer.'
  };
  const operations = layers['use-cases'].operations;
  // Quien pide el código: el handler lo estampa en issuedTo.
  operations.issueCode.input.fields.callerSubject = { type: 'string', required: true, constraints: { maxLength: 128 } };
  operations.getVerificationCode.errors = [
    ...operations.getVerificationCode.errors,
    { code: 'NOT_CODE_HOLDER', when: 'El código es de otro titular.', http: 403 }
  ];
  layers.security = {
    authentication: {
      protocol: 'oidc',
      tokenLocation: 'header',
      callerIdentity: {
        field: 'callerSubject',
        from: { source: 'claim', name: 'sub' },
        description: 'El titular es el claim sub del token; nunca sale del cuerpo ni de la ruta.'
      }
    },
    access: { default: { level: 'required' } },
    ownership: {
      VerificationCode: {
        owner: 'issuedTo',
        error: 'NOT_CODE_HOLDER',
        operations: [],
        reads: ['getVerificationCode'],
        readMiss: 'forbidden'
      }
    }
  };
}

export const CHILD_READ_SCOPE_DESIGNS = [
  { name: 'inbox-child-scoped', from: 'verification-codes', mutate: readByItsHolder },
  { name: 'inbox-child-scoped-mongo', from: 'verification-codes-mongo', mutate: (layers) => readByItsHolder(layers) }
];
