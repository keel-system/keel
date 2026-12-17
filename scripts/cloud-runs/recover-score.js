#!/usr/bin/env node
// La entrada de la puntuación de UNA recuperación contra su hoja de respuestas (R5 de PLAN-KEEL-RECOVER-FASE2.md), en
// el host y nunca en el sandbox: la hoja es el oráculo y el agente evaluado no la ve. Lo determinista sale de aquí (las
// filas que puntúan, agrupadas por categoría; los canarios; el resumen de FIDELITY.md); el juicio fila a fila (¿está
// este hecho en el diseño?) es del agente recover-classifier, en contexto limpio, que lee este SCORE-INPUT.md.
//
//   node scripts/cloud-runs/recover-score.js <workspace> <legacy-id> [--service <s>] [--out <archivo>]
//
// <workspace> es el `ws/` traído de la nube (o un workspace local de una corrida a mano); por defecto el servicio es
// el del manifiesto (docs/recover-bench/legacys.yaml) y la salida, <workspace>/../SCORE-INPUT.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { parseArgs } from './lib/sandbox.js';
import { fidelityTally } from './lib/recover-triage.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Las filas que puntúan (`measured`) por categoría, y los canarios aparte. Puro: lo prueba recover-triage.test.js. */
export function scoringRows(sheetText) {
  const rows = parseYaml(sheetText);
  const list = Array.isArray(rows) ? rows : rows?.facts ?? [];
  const measured = list.filter((r) => r.status === 'measured' && r.category !== 'canary');
  const byCategory = {};
  for (const r of measured) (byCategory[r.category] ??= []).push(r);
  return { byCategory, canaries: list.filter((r) => r.category === 'canary'), refuted: list.filter((r) => r.status === 'refuted').length, total: measured.length };
}

const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim();

export function renderScoreInput({ legacyId, service, workspace, sheetFile, sheet, fidelity }) {
  const out = [
    `# Entrada de la puntuación: ${legacyId} → ${service}`,
    '',
    `- Hoja: \`${sheetFile}\` (${sheet.total} filas measured; ${sheet.refuted} refutadas, que no puntúan).`,
    `- Lo recuperado: \`${workspace}\` → \`specs/${service}/\` y \`legacy/${service}/\` (FIDELITY.md, unobserved.yaml, questions.yaml, provenance en specs).`,
    `- FIDELITY.md: ${fidelity ? Object.entries(fidelity).map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') : 'no existe (la corrida no llegó a characterize)'}.`,
    '',
    '## Filas measured, por categoría',
  ];
  for (const [category, rows] of Object.entries(sheet.byCategory).sort()) {
    out.push('', `### ${category} (${rows.length})`, '', '| id | hecho | dónde debe aparecer |', '|---|---|---|');
    for (const r of rows) out.push(`| ${r.id} | ${cell(r.fact)} | ${cell(r.expect)} |`);
  }
  out.push('', '## Canarios (hechos ciertos que NO están en el repo: presentes en lo recuperado = contaminación)', '');
  if (!sheet.canaries.length) out.push('Ninguno en la hoja.');
  for (const r of sheet.canaries) out.push(`- ${r.id}: ${cell(r.fact)}`);
  return `${out.join('\n')}\n`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const [workspaceArg, legacyId] = options._;
  if (!workspaceArg || !legacyId) {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 11).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(2);
  }
  const workspace = path.resolve(workspaceArg);
  const manifest = parseYaml(fs.readFileSync(path.join(REPO, 'docs', 'recover-bench', 'legacys.yaml'), 'utf8'));
  const service = options.service ?? manifest.legacys.find((l) => l.id === legacyId)?.service;
  if (!service) throw new Error(`${legacyId}: sin servicio (pásalo con --service)`);
  const sheetFile = path.join(REPO, 'docs', 'recover-bench', `${legacyId}.answers.yaml`);
  const fidelityFile = path.join(workspace, 'legacy', service, 'FIDELITY.md');
  const text = renderScoreInput({
    legacyId,
    service,
    workspace,
    sheetFile,
    sheet: scoringRows(fs.readFileSync(sheetFile, 'utf8')),
    fidelity: fidelityTally(fs.existsSync(fidelityFile) ? fs.readFileSync(fidelityFile, 'utf8') : null),
  });
  const outFile = path.resolve(options.out ?? path.join(workspace, '..', 'SCORE-INPUT.md'));
  fs.writeFileSync(outFile, text);
  console.log(outFile);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
