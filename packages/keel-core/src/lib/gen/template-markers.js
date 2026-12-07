// La gramática de MARCADORES de una plantilla de datos (`mail.templating.syntax: markers`, DSL 2.33). Neutral: la comparten
// los cuatro generadores, que emiten su motor desde esta referencia ejecutable y la miden con los casos `TM-*`.
//
// El designGap `templating-marker-grammar` de las corridas notifications (spring y nest, 2026-12-05): el diseño definía en
// prosa una gramática que no es la de Handlebars —solo `{{nombre}}`, espacios U+0020 dentro de las llaves, una sola pasada,
// sin bloques, y un `{{` mal formado que en una versión antigua va como texto—, el renderizador de build era Handlebars
// (acepta bloques, tabuladores y `\{{`, y falla con un `{{` suelto) y los dos agentes escribieron su propio motor.
//
// La gramática, cerrada:
//   - un marcador es `{{`, cero o más espacios U+0020, un nombre `[A-Za-z][A-Za-z0-9_]*`, cero o más espacios y `}}`;
//     un tabulador o un salto de línea no cuentan como espacio;
//   - el texto se lee de izquierda a derecha y solo `{{` abre un marcador: un `}}` fuera de él es texto (`{{a}}}` es el
//     marcador y una llave);
//   - cualquier otro `{{` está MAL FORMADO (la triple llave incluida): `compile` lo rechaza, y al renderizar esas dos llaves
//     van como texto y la lectura sigue detrás de ellas;
//   - una sola pasada: el valor insertado no se vuelve a leer, aunque contenga `{{otra}}`;
//   - una variable sin valor es la cadena vacía; en la parte HTML el valor se escapa con la tabla cerrada HTML_ESCAPES (el
//     texto de la plantilla no se toca), y en el asunto y el texto va tal cual.

import { HTML_ESCAPES } from './mail-message.js';

/** El nombre de un marcador. */
export const MARKER_NAME_CLASS = '[A-Za-z][A-Za-z0-9_]*';

/** El marcador bien formado, anclado donde empieza el `{{` (sin banderas: cada lenguaje lo ancla a su manera). */
export const MARKER_PATTERN = `\\{\\{ *(${MARKER_NAME_CLASS}) *\\}\\}`;

/** Las partes del correo, como el `Part` del puerto TemplateRenderer. */
export const TEMPLATE_PARTS = Object.freeze(['subject', 'text', 'html']);

/**
 * La plantilla troceada: `{ kind: 'text', value }`, `{ kind: 'marker', name }` y `{ kind: 'malformed', at }` (el `{{` que
 * no abre un marcador, con su posición). Es la referencia de los cuatro motores.
 */
export function scanMarkers(source) {
  const tokens = [];
  const marker = new RegExp(MARKER_PATTERN, 'y');
  let text = '';
  let i = 0;
  while (i < source.length) {
    if (source.startsWith('{{', i)) {
      marker.lastIndex = i;
      const match = marker.exec(source);
      if (text) tokens.push({ kind: 'text', value: text });
      text = '';
      if (match) {
        tokens.push({ kind: 'marker', name: match[1] });
        i = marker.lastIndex;
      } else {
        tokens.push({ kind: 'malformed', at: i });
        i += 2;
      }
    } else {
      text += source[i];
      i += 1;
    }
  }
  if (text) tokens.push({ kind: 'text', value: text });
  return tokens;
}

/** La posición del primer `{{` mal formado, o -1 si la plantilla está bien formada (lo que rechaza la publicación). */
export function firstMalformedMarker(source) {
  const bad = scanMarkers(source).find((token) => token.kind === 'malformed');
  return bad ? bad.at : -1;
}

/** Los nombres de los marcadores, sin repetir y en orden de aparición (lo que se compara con las variables declaradas). */
export function markerNames(source) {
  return [...new Set(scanMarkers(source).filter((token) => token.kind === 'marker').map((token) => token.name))];
}

/** El valor escapado para la parte HTML. */
export function escapeHtml(value) {
  return HTML_ESCAPES.reduce((text, [from, to]) => text.split(from).join(to), value);
}

/** La plantilla renderizada: una sola pasada; lo mal formado va como texto; el valor se escapa solo en la parte HTML. */
export function renderMarkers(source, variables, part) {
  return scanMarkers(source)
    .map((token) => {
      if (token.kind === 'text') return token.value;
      if (token.kind === 'malformed') return '{{';
      const value = variables?.[token.name];
      const text = value === undefined || value === null ? '' : String(value);
      return part === 'html' ? escapeHtml(text) : text;
    })
    .join('');
}

/**
 * Los casos que ejecutan las redes de los cuatro motores: `compiles` (lo que dice la validación al publicar), `names` y,
 * por parte, lo que sale al renderizar con `TM_VARIABLES`. Calculados con la referencia de arriba (un test lo exige).
 */
export const TM_VARIABLES = Object.freeze({ name: 'Ana <O\'Hara>', total: '5 €', other: '{{name}}', empty: '' });
export const TM_CASES = Object.freeze([
  { id: 'TM-1', source: 'Hola {{name}}', compiles: true, names: ['name'], text: "Hola Ana <O'Hara>", html: 'Hola Ana &lt;O&#39;Hara&gt;' },
  { id: 'TM-2', source: 'Total {{  total }} y {{name}}', compiles: true, names: ['total', 'name'], text: "Total 5 € y Ana <O'Hara>", html: 'Total 5 € y Ana &lt;O&#39;Hara&gt;' },
  { id: 'TM-3', source: '{{total}}} y }} fin', compiles: true, names: ['total'], text: '5 €} y }} fin', html: '5 €} y }} fin' },
  { id: 'TM-4', source: 'Eco {{other}}', compiles: true, names: ['other'], text: 'Eco {{name}}', html: 'Eco {{name}}' },
  { id: 'TM-5', source: 'Falta {{missing}}.', compiles: true, names: ['missing'], text: 'Falta .', html: 'Falta .' },
  { id: 'TM-6', source: 'Tab {{\tname}}', compiles: false, names: [], text: 'Tab {{\tname}}', html: 'Tab {{\tname}}' },
  { id: 'TM-7', source: 'Triple {{{name}}}', compiles: false, names: [], text: 'Triple {{{name}}}', html: 'Triple {{{name}}}' },
  { id: 'TM-8', source: '{{#if name}}x{{/if}} y {{name}}', compiles: false, names: ['name'], text: "{{#if name}}x{{/if}} y Ana <O'Hara>", html: '{{#if name}}x{{/if}} y Ana &lt;O&#39;Hara&gt;' },
  { id: 'TM-9', source: 'Suelto {{ y \\{{name}} <b>', compiles: false, names: ['name'], text: "Suelto {{ y \\Ana <O'Hara> <b>", html: 'Suelto {{ y \\Ana &lt;O&#39;Hara&gt; <b>' },
  { id: 'TM-10', source: 'Vacío [{{empty}}] y {{ name}}', compiles: true, names: ['empty', 'name'], text: "Vacío [] y Ana <O'Hara>", html: 'Vacío [] y Ana &lt;O&#39;Hara&gt;' }
]);

/**
 * Los sabotajes de las redes: cada uno rompe una regla de la gramática y tiene que caer en exactamente sus casos.
 */
export const TM_SABOTAGES = Object.freeze({
  'markers-tab': { breaks: ['TM-6'], what: 'un tabulador cuenta como espacio dentro de las llaves' },
  'markers-two-pass': { breaks: ['TM-4'], what: 'el valor insertado se vuelve a leer' },
  'markers-no-escape': { breaks: ['TM-1', 'TM-2', 'TM-8', 'TM-9', 'TM-10'], what: 'la parte HTML no escapa el valor' }
});
