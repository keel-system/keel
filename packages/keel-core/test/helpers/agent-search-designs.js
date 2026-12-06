// Un listado paginado de una raíz RELACIONAL que se queda SIN finder de build: uno de sus inputs no se llama como ningún
// campo de la raíz ni declara `filter`, y el finder es entero o ninguno (`queryFinder`, `finderGaps`). La búsqueda la
// escribe entonces el agente, con la nota del handler. Ninguna fixture relacional tenía esa forma (la única con
// `finderGaps` era conduit, documental), y en keel-spring el repositorio JPA no extendía `JpaSpecificationExecutor`: el
// agente tuvo que cambiar la línea `extends` del archivo de build (corrida de control notifications-spring del plan de
// robustez, 2026-12-05, G39).

function withAgentSearch(layers) {
  layers['use-cases'].operations.listNotifications = {
    description: 'Lista los envíos de la aplicación del llamante, con un texto que se busca en el destinatario.',
    kind: 'query',
    input: {
      fields: {
        recipientContains: {
          type: 'string',
          constraints: { maxLength: 120 },
          description: 'Texto que tiene que aparecer en el destinatario; no enlaza con ningún campo, así que no hay finder.'
        }
      }
    },
    output: { entity: 'Notification', paginated: true }
  };
  layers.api.endpoints.listNotifications = { method: 'GET', path: '/notifications' };
  layers.security.access.rules.listNotifications = { level: 'service', scopes: ['notification:read'] };
}

export const AGENT_SEARCH_DESIGNS = [{ name: 'mailer-agent-search', from: 'notification-mailer', mutate: withAgentSearch }];
