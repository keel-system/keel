// La gramática de marcadores (`mail.templating.syntax: markers`, DSL 2.33, designGap templating-marker-grammar de las
// corridas notifications): la referencia de src/lib/gen/template-markers.js y sus casos TM-*, que ejecutan las redes de los
// cuatro motores.

import test from 'node:test';
import assert from 'node:assert/strict';
import { TM_CASES, TM_SABOTAGES, TM_VARIABLES, firstMalformedMarker, markerNames, renderMarkers, scanMarkers } from '../src/lib/gen/template-markers.js';

test('los casos TM son los de la referencia', () => {
  for (const tm of TM_CASES) {
    assert.equal(firstMalformedMarker(tm.source) === -1, tm.compiles, `${tm.id}: compila`);
    assert.deepEqual(markerNames(tm.source), tm.names, `${tm.id}: nombres`);
    for (const part of ['text', 'html']) assert.equal(renderMarkers(tm.source, TM_VARIABLES, part), tm[part], `${tm.id}: ${part}`);
    assert.equal(renderMarkers(tm.source, TM_VARIABLES, 'subject'), tm.text, `${tm.id}: el asunto va como el texto`);
  }
});

test('solo {{ abre: un }} suelto es texto, y lo mal formado consume sus dos llaves', () => {
  assert.deepEqual(scanMarkers('a}}b'), [{ kind: 'text', value: 'a}}b' }]);
  assert.deepEqual(scanMarkers('{{{x}}}').map((t) => t.kind), ['malformed', 'text']);
  assert.equal(firstMalformedMarker('ok {{x}} y {{ 1}}'), 11);
});

test('cada sabotaje rompe exactamente sus casos', () => {
  // Las reglas que rompen, escritas como el motor saboteado, sobre la misma referencia.
  const sabotaged = {
    'markers-tab': (tm) => {
      const src = tm.source.replace(/\{\{\t/g, '{{ ');
      return { compiles: firstMalformedMarker(src) === -1, text: renderMarkers(src, TM_VARIABLES, 'text'), html: renderMarkers(src, TM_VARIABLES, 'html') };
    },
    'markers-two-pass': (tm) => ({
      compiles: tm.compiles,
      text: renderMarkers(renderMarkers(tm.source, TM_VARIABLES, 'text'), TM_VARIABLES, 'text'),
      html: renderMarkers(renderMarkers(tm.source, TM_VARIABLES, 'html'), TM_VARIABLES, 'html')
    }),
    'markers-no-escape': (tm) => ({ compiles: tm.compiles, text: tm.text, html: renderMarkers(tm.source, TM_VARIABLES, 'text') })
  };
  for (const [id, { breaks }] of Object.entries(TM_SABOTAGES)) {
    const broken = TM_CASES.filter((tm) => {
      const got = sabotaged[id](tm);
      return got.compiles !== tm.compiles || got.text !== tm.text || got.html !== tm.html;
    }).map((tm) => tm.id);
    assert.deepEqual(broken, breaks, id);
  }
});
