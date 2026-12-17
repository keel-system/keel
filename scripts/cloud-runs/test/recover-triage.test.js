// recover-runs.js y lib/recover-triage.js sin red: la selección del banco y el reparto de tokens por subagente, que es
// la tabla con la que R3 de PLAN-KEEL-RECOVER-FASE2.md decide qué abaratar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectLegacys } from '../recover-runs.js';
import { fidelityTally, subagentUsage, weight } from '../lib/recover-triage.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = fs.readFileSync(path.join(here, '..', '..', '..', 'docs', 'recover-bench', 'legacys.yaml'), 'utf8');

test('el banco: todos, uno o varios; --tech solo con uno; un id desconocido se nombra', () => {
  const all = selectLegacys(manifest, 'all');
  assert.deepEqual(all.map((l) => [l.id, l.tech]), [
    ['realworld-node', 'go'],
    ['shop-api', 'spring'],
    ['show-ticketing', 'dotnet'],
    ['sockshop-orders', 'nest'],
    ['sockshop-shipping', null],
  ]);
  for (const l of all) assert.match(l.commit, /^[0-9a-f]{40}$/, `${l.id}: commit fijado entero`);
  assert.deepEqual(selectLegacys(manifest, 'shop-api', 'nest').map((l) => l.tech), ['nest']);
  assert.throws(() => selectLegacys(manifest, 'shop-api,show-ticketing', 'go'), /--tech solo con un legacy/);
  assert.throws(() => selectLegacys(manifest, 'otro'), /otro no está en/);
  assert.throws(() => selectLegacys(manifest, 'shop-api', 'cobol'), /generador desconocido/);
});

const line = (o) => JSON.stringify(o);
const usage = (cacheRead, output = 10) => ({ input_tokens: 5, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 100 });

test('los tokens se reparten entre el orquestador y cada subagente; un mensaje repetido cuenta una vez', () => {
  const jsonl = [
    line({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', usage: usage(1000), content: [{ type: 'tool_use', id: 'tu-1', name: 'Agent', input: { subagent_type: 'keel-recover-designer', description: 'design' } }] } }),
    line({ type: 'assistant', parent_tool_use_id: 'tu-1', message: { id: 's1', usage: usage(50_000), content: [] } }),
    line({ type: 'assistant', parent_tool_use_id: 'tu-1', message: { id: 's1', usage: usage(50_000), content: [] } }), // el stream repite el id
    line({ type: 'assistant', parent_tool_use_id: 'tu-1', message: { id: 's2', usage: usage(80_000), content: [] } }),
    line({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm2', usage: usage(2000), content: [{ type: 'tool_use', id: 'tu-2', name: 'Task', input: { subagent_type: 'keel-recover-explorer', description: 'round-1' } }] } }),
    line({ type: 'assistant', parent_tool_use_id: 'tu-2', message: { id: 'e1', usage: usage(9000), content: [] } }),
    line({ type: 'user', message: { content: [] } }),
    'no es json',
  ].join('\n');
  const rows = Object.fromEntries(subagentUsage(jsonl).map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(rows).sort(), ['orchestrator', 'tu-1', 'tu-2']);
  assert.deepEqual([rows['tu-1'].agent, rows['tu-1'].description, rows['tu-1'].turns, rows['tu-1'].cacheReadTokens], ['keel-recover-designer', 'design', 2, 130_000]);
  assert.equal(rows['tu-1'].maxContext, 5 + 80_000 + 100);
  assert.deepEqual([rows['tu-2'].agent, rows.orchestrator.turns], ['keel-recover-explorer', 2]);
  assert.equal(weight(rows['tu-2']), 5 + 10 + 9000 + 100);
});

test('FIDELITY.md: marcas, procedencia y cobertura del informe tal como lo escribe characterize', () => {
  const md = [
    '| `keep` | **19 / 21** | el legacy hace lo que el diseño afirma |',
    '| `fix` | **6 / 6** | … |',
    '- **Cobertura del legacy bajo las sondas** (acumulada hasta `round-2`): 876/945 líneas (92,7 %).',
    '| measured | read | asked | inferred |',
    '|---|---|---|---|',
    '| 240 | 3 | 44 | **0** |',
  ].join('\n');
  assert.deepEqual(fidelityTally(md), { keep: '19 / 21', fix: '6 / 6', provenance: { measured: 240, read: 3, asked: 44, inferred: 0 }, coverage: '92,7 %' });
  assert.equal(fidelityTally(null), null);
});

test('las filas que puntúan: measured por categoría, sin refutadas, y los canarios aparte', async () => {
  const { scoringRows } = await import('../recover-score.js');
  const sheet = scoringRows(fs.readFileSync(path.join(here, '..', '..', '..', 'docs', 'recover-bench', 'shop-api.answers.yaml'), 'utf8'));
  assert.equal(sheet.total, 70);
  assert.equal(sheet.refuted, 1);
  assert.ok(sheet.byCategory.defect.length >= 12);
  assert.ok(sheet.canaries.every((r) => r.category === 'canary') && sheet.canaries.length > 0);
});

test('los minutos de cada pasada salen del reloj de phases.log, no de la suma de duration_ms', async () => {
  const { passMinutes } = await import('../lib/recover-triage.js');
  const log = [
    '2026-12-17T13:19:58Z pasada 1: fase sandbox',
    '2026-12-17T14:16:58Z pasada 1 (recover): salida 0',
    '2026-12-17T14:16:59Z pasada 2: fase generate',
    '2026-12-17T14:21:47Z pasada 2 (generate-close): salida 0',
    '2026-12-17T14:21:47Z pasada 3: fase generate',
    'la fase generate no avanzó en dos pasadas: parada',
  ].join('\n');
  const m = passMinutes(log);
  assert.deepEqual([m.get(1), m.get(2), m.has(3)], [57, 4.8, false]);
});
