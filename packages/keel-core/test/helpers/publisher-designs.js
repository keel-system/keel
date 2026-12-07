// `identity.resolvesTo: serviceClient` (DSL 2.33, designGap subscription-identity-resolution) y su lista de emisores como dato
// en el mensaje (G61, corrida notifications-spring del 2026-12-07). Ninguna fixture lo declara: el sujeto es notification-mailer
// con la identidad 1:1 contra el cliente máquina por las dos puertas, y un cliente sin el scope de la operación, para que la
// lista no sea la de todos.

function serviceClientPublishers(layers) {
  delete layers.security.authentication.callerIdentity.from.resolvedBy;
  const subscription = Object.values(layers.messaging.subscriptions).find((sub) => sub.identity);
  delete subscription.identity.resolvedBy;
  subscription.identity.resolvesTo = 'serviceClient';
}

export const PUBLISHER_DESIGNS = [{ name: 'mailer-service-client', from: 'notification-mailer', mutate: serviceClientPublishers }];
