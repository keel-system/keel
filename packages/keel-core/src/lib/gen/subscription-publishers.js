// La identidad de una suscripción que se resuelve contra los CLIENTES MÁQUINA de la capa security
// (`messaging.subscriptions.<E>.identity.resolvesTo: serviceClient`, DSL 2.33). Neutral: la comparten los cuatro generadores.
//
// El designGap `subscription-identity-resolution` de las corridas notifications (spring y nest, 2026-12-05): por HTTP
// `requestedBy` es el cliente máquina de la credencial (`callerIdentity.from.source: serviceClient`); por el broker, el
// emisor escribe su nombre en `metadata.source`. Que ese nombre «resuelve si coincide con un serviceClient que tenga el
// scope notification:send» solo lo decía la prosa de `trustedPublishers`, y el DSL solo sabía resolver contra una entidad
// (`resolvedBy`) o contra una clave natural, que aquí no existe. Los dos agentes copiaron a mano la lista de clientes.
//
// Con `resolvesTo: serviceClient` los admitidos se DERIVAN: los `serviceClients` que tienen todos los scopes que exige la
// regla de acceso de la operación disparada (los mismos que podrían llamarla por HTTP); sin scopes en la regla, todos. Un
// valor que no es ninguno de ellos es el caso de `onUnresolved`. A la operación le llega el nombre del cliente, lo mismo que
// le pasa la puerta HTTP.

/** Los scopes que exige la regla de acceso de una operación (la suya o, sin ella, `access.default`), o [] si ninguno. */
export function requiredScopes(security, operationName) {
  const rule = security?.access?.rules?.[operationName] ?? security?.access?.default ?? null;
  return [...(rule?.scopes ?? [])];
}

/**
 * Los nombres de los clientes máquina que pueden publicar como emisor de la suscripción, en el orden del diseño, o null si
 * la suscripción no se resuelve contra ellos. `layers` son las capas del diseño.
 */
export function admittedPublishers(layers, subscription) {
  if (subscription?.identity?.resolvesTo !== 'serviceClient') return null;
  const security = layers?.security;
  const scopes = requiredScopes(security, subscription.triggers);
  return Object.entries(security?.serviceClients ?? {})
    .filter(([, client]) => scopes.every((scope) => (client?.scopes ?? []).includes(scope)))
    .map(([name]) => name);
}

/**
 * La nota del listener: qué valores resuelven y qué recibe la operación. `check` es cómo nombra el generador la comprobación
 * que emite junto al mensaje (G61: la lista va como DATO en el código, no solo en la nota; el agente la copiaba).
 */
export function publisherResolutionNote(identity, check = null) {
  const admitted = identity?.admittedPublishers;
  if (!admitted) return null;
  const list = admitted.length > 0 ? admitted.map((name) => `'${name}'`).join(', ') : 'ninguno';
  return (
    ` El valor es el NOMBRE de un cliente máquina de security.serviceClients (resolvesTo: serviceClient), no la clave de un recurso: ` +
    `resuelve solo si es uno de ${list} —los que tienen los scopes que exige la regla de acceso de la operación, los mismos que ` +
    `podrían llamarla por HTTP—, y a la operación se le pasa ese mismo nombre, que es lo que le pasa la puerta HTTP. La lista la ` +
    `deriva build del diseño${check ? ` y la emite como dato: compruébalo con ${check}, no la copies` : ': no la copies de otro sitio'}. Cualquier otro valor es el caso de onUnresolved, no un error que reintentar.`
  );
}
