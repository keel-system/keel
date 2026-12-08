// La página de las hijas de una raíz (G60, corridas notifications-spring del 2026-12-05 y del 2026-12-07): una query paginada
// cuya salida es una hija del agregado, sin filtros. Ninguna fixture la tiene. El sujeto es el par del MVP con
// `listTemplateVariables`, las variables de una plantilla (TemplateVariable, hija de Template), ordenadas por nombre, y con
// una lista propia en la hija (G62).

function listTemplateVariables(layers) {
  layers['use-cases'].operations.listTemplateVariables = {
    description: 'Las variables que declara una plantilla, por nombre.',
    kind: 'query',
    input: {
      fields: {
        applicationKey: {
          type: 'string',
          required: true,
          constraints: { maxLength: 64 },
          description: 'Sale del token, nunca de la petición: solo se ven las plantillas propias.'
        },
        templateId: { type: 'uuid', required: true }
      }
    },
    output: { entity: 'TemplateVariable', paginated: true, sort: ['name:asc'], sortable: ['name'] },
    rules: ['Una plantilla de otra aplicación responde igual que una que no existe.'],
    errors: [{ code: 'TEMPLATE_NOT_FOUND', when: 'No existe ninguna plantilla con ese identificador para la aplicación del llamante.', http: 404 }]
  };
  layers.api.endpoints.listTemplateVariables = { method: 'GET', path: '/templates/{templateId}/variables' };
  // G62 (corrida de control notifications-nest, 2026-12-08): la hija tiene una lista propia, en su tabla, que la página
  // tiene que traer como la trae la carga de la raíz (`EmailTemplateVersion.variables` en notifications).
  layers.domain.entities.TemplateVariable.fields.examples = {
    type: 'TemplateVariableValue',
    list: true,
    constraints: { maxItems: 5 },
    description: 'Valores de ejemplo de la variable.'
  };
  layers.security.access.rules.listTemplateVariables = { level: 'service', scopes: ['template:write'] };
}

export const CHILD_PAGE_DESIGNS = [
  { name: 'mailer-child-page', from: 'notification-mailer', mutate: listTemplateVariables },
  { name: 'mailer-child-page-mongo', from: 'notification-mailer-mongo', mutate: listTemplateVariables }
];
