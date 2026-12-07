// La gramática cerrada de marcadores (`mail.templating.syntax: markers`, DSL 2.33): el designGap templating-marker-grammar de
// las corridas notifications (2026-12-05). Ninguna fixture la declara; el sujeto es el par del MVP con la gramática cerrada,
// para que los cuatro generadores emitan y compilen su motor de marcadores.

function markers(layers) {
  layers.mail.templating.syntax = 'markers';
}

export const MARKER_DESIGNS = [
  { name: 'mailer-markers', from: 'notification-mailer', mutate: markers },
  { name: 'mailer-markers-mongo', from: 'notification-mailer-mongo', mutate: markers }
];
