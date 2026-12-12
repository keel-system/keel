// El triage de una corrida traída de un sandbox: lo que hay que mirar antes de clasificarla, sacado de lo que dejó la
// corrida y NUNCA del informe del agente (los agentes rodean defectos y los presentan como decisión propia: G19, G34).
//
//   - la matriz: la última línea `RESULTADO:` que imprimió infra/score-scenarios.sh en la salida del agente;
//   - la huella juzgada: `audit` de keel-spring/src/lib/corrida-metrics.js (sellados y reformados sin declarar);
//   - lo que el agente declaró: generator-gaps.yaml y design-gaps.yaml del proyecto;
//   - el coste: tokens, turnos y minutos del `result` de `claude -p --output-format stream-json`.
import fs from 'node:fs';
import path from 'node:path';
import { footprintOf, audit } from '../../../packages/keel-spring/src/lib/corrida-metrics.js';

// Lo que dice que el agente paró por el límite de uso de la suscripción y no por la corrida.
const QUOTA_PATTERN = /usage limit|limit reached|rate[_ ]limit|quota|out of (extra )?usage|too many requests/i;

function parseEvents(jsonlText) {
  const events = [];
  for (const line of jsonlText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch { /* una línea truncada al matar el proceso */ }
  }
  return events;
}

/**
 * Los tokens de una corrida. Con el evento `result` (el agente terminó), los suyos, que cubren la sesión entera; sin él
 * (el agente murió o se paró), la suma de los `usage` de los mensajes del asistente, sin repetir un id.
 */
export function agentUsage(jsonlText) {
  const events = parseEvents(jsonlText);
  const results = events.filter((event) => event.type === 'result');
  const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const add = (total, usage = {}) => ({
    inputTokens: total.inputTokens + (usage.input_tokens ?? 0),
    outputTokens: total.outputTokens + (usage.output_tokens ?? 0),
    cacheReadTokens: total.cacheReadTokens + (usage.cache_read_input_tokens ?? 0),
    cacheCreationTokens: total.cacheCreationTokens + (usage.cache_creation_input_tokens ?? 0),
  });
  if (results.length) {
    // Cada `result` (la sesión emite uno por vuelta: al terminar un subagente en segundo plano vuelve a contestar) trae el
    // ACUMULADO de la sesión en `modelUsage` y `total_cost_usd`: se lee el último, no se suman (medido el 2026-12-09:
    // sumar los `usage` daba 4 k de salida donde la sesión llevaba 18,6 k).
    const last = results.at(-1);
    const models = Object.values(last.modelUsage ?? {});
    const sum = (key) => models.reduce((total, model) => total + (model[key] ?? 0), 0);
    const tokens = models.length
      ? { inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'), cacheReadTokens: sum('cacheReadInputTokens'), cacheCreationTokens: sum('cacheCreationInputTokens') }
      : results.reduce((total, event) => add(total, event.usage), zero);
    return {
      complete: true,
      ...tokens,
      turns: results.reduce((total, event) => total + (event.num_turns ?? 0), 0),
      durationMinutes: Math.round(results.reduce((total, event) => total + (event.duration_ms ?? 0), 0) / 6000) / 10,
      costUsd: last.total_cost_usd ?? null,
      isError: Boolean(last.is_error),
      resultText: typeof last.result === 'string' ? last.result.slice(0, 500) : null,
      models: Object.keys(last.modelUsage ?? {}),
    };
  }
  const seen = new Set();
  let tokens = zero;
  for (const event of events) {
    const message = event.type === 'assistant' ? event.message : null;
    if (!message?.usage || seen.has(message.id)) continue;
    seen.add(message.id);
    tokens = add(tokens, message.usage);
  }
  return { complete: false, ...tokens, turns: seen.size, durationMinutes: null, costUsd: null, isError: null, resultText: null, models: [] };
}

/** Si la corrida terminó por el límite de uso de la suscripción. */
export function hitQuota(usage, errText = '') {
  return QUOTA_PATTERN.test(errText) || (usage.isError === true && QUOTA_PATTERN.test(usage.resultText ?? ''));
}

/**
 * Lo que IMPRIMIERON las órdenes de shell (los `tool_result` de una llamada a Bash), no lo que escribió el agente: su
 * texto final, o el informe de un subagente, pueden citar una matriz que el script no dio (control de file-vault,
 * 2026-12-11: el triage leyó «100%».» del resumen del agente). Si el texto no es un jsonl de eventos, se devuelve tal cual.
 */
export function shellOutputs(jsonlText) {
  const events = [];
  for (const line of String(jsonlText).split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // una línea cortada: no es un evento
    }
  }
  if (events.length === 0) return String(jsonlText);
  const shellCalls = new Set();
  for (const event of events) {
    for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (block?.type === 'tool_use' && /^(Bash|PowerShell)$/.test(block.name ?? '')) shellCalls.add(block.id);
    }
  }
  const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n') : '');
  const outputs = [];
  for (const event of events) {
    if (event.type !== 'user') continue;
    for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (block?.type === 'tool_result' && shellCalls.has(block.tool_use_id)) outputs.push(textOf(block.content));
    }
  }
  return outputs.join('\n');
}

/** La última línea `RESULTADO: OK|KO …` que imprimió score-scenarios.sh en una orden de shell del agente. */
export function scenarioVerdict(jsonlText) {
  const text = shellOutputs(jsonlText);
  // Hasta el primer punto: la línea que imprime el script acaba en él, y lo que sigue es prosa del agente.
  // Solo las de score-scenarios.sh: check-footprint.sh imprime también un «RESULTADO: OK — N archivos sellados», y
  // cuando el agente lo ejecutaba al final, el triage daba la matriz por esa línea y sin escenarios (2026-12-09).
  const matches = [...text.matchAll(/RESULTADO: (OK|KO)\b((?:[^."\\]|\\[^n"])*\.?)/g)].filter(([, , rest]) => !/archivos sellados/.test(rest));
  if (!matches.length) return null;
  const [, verdict, rest] = matches.at(-1);
  const scenarios = rest.match(/(\d+) escenario/);
  return { verdict, scenarios: scenarios ? Number(scenarios[1]) : null, line: `RESULTADO: ${verdict}${rest}`.trim().slice(0, 240) };
}

/** Los minutos entre dos marcas ISO de `date -u`, con un decimal, o null si falta alguna o no se leen. */
export function wallMinutes(start, end) {
  const from = Date.parse(String(start ?? '').trim());
  const to = Date.parse(String(end ?? '').trim());
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return Math.round((to - from) / 6000) / 10;
}

const readIf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** El triage de UNA corrida traída: `runDir` es <lote>/<clave>/, con los logs y el proyecto. */
export async function triageRun(runDir, projectName) {
  const jsonl = readIf(path.join(runDir, 'agent.jsonl')) ?? '';
  const errText = readIf(path.join(runDir, 'agent.err')) ?? '';
  const usage = agentUsage(jsonl);
  // Los minutos de RELOJ, de agent.start a agent.end: `duration_ms` de cada `result` solo cubre su vuelta del orquestador,
  // no lo que corren los subagentes en medio, y la suma se quedaba en la mitad (control de la sonda de telemetría,
  // 2026-12-10). Sin las dos marcas, la suma de siempre.
  const wall = wallMinutes(readIf(path.join(runDir, 'agent.start')), readIf(path.join(runDir, 'agent.end')));
  if (wall != null) usage.durationMinutes = wall;
  const projectDir = path.join(runDir, projectName);
  const triage = {
    project: projectName,
    exitCode: readIf(path.join(runDir, 'agent.exit'))?.trim() ?? null,
    usage,
    quota: hitQuota(usage, errText),
    scenarios: scenarioVerdict(jsonl),
    footprint: null,
    audit: null,
    generatorGaps: null,
    designGaps: null,
    errors: [],
  };
  if (!fs.existsSync(projectDir)) {
    triage.errors.push(`no hay proyecto en ${projectDir}`);
    return triage;
  }
  try {
    const result = await footprintOf(projectDir);
    triage.footprint = {
      generator: result.generator ?? null,
      registered: result.registered,
      rewritten: result.rewritten.length,
      deleted: result.deleted.length,
      designReady: result.design?.ready ?? null,
    };
  } catch (err) {
    triage.errors.push(`footprint: ${err.message}`);
  }
  try {
    const result = await audit(projectDir);
    const count = (groups) => Object.fromEntries(Object.entries(groups).map(([group, items]) => [group, items.length]));
    triage.audit = { rewritten: count(result.audit.rewritten), deleted: count(result.audit.deleted), red: result.audit.red };
  } catch (err) {
    triage.errors.push(`audit: ${err.message}`);
  }
  triage.generatorGaps = readIf(path.join(projectDir, 'generator-gaps.yaml'));
  triage.designGaps = readIf(path.join(projectDir, 'design-gaps.yaml'));
  return triage;
}

const thousands = (n) => (n == null ? '?' : Math.round(n / 1000).toLocaleString('es-ES') + ' k');

/** TRIAGE.md de un lote: una fila por corrida y, debajo, lo que hay que leer de cada una. */
export function renderTriage(batch, triages) {
  const lines = [
    `# Triage del lote ${batch.service} (${batch.createdAt?.slice(0, 16) ?? ''})`,
    '',
    `Generadores en \`${batch.commit}\`${batch.model ? `, modelo \`${batch.model}\`` : ''}. Diseño: \`${batch.design}\`.`,
    'Sacado de lo que dejó cada corrida (matriz, `audit`, laterales y tokens), no del informe del agente.',
    '',
    '| Corrida | Matriz | Huella | audit: sin declarar | Tokens (salida / entrada+caché) | Turnos | Min | Notas |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const [key, t] of Object.entries(triages)) {
    const input = (t.usage.inputTokens ?? 0) + (t.usage.cacheReadTokens ?? 0) + (t.usage.cacheCreationTokens ?? 0);
    const notes = [
      t.quota && '**LÍMITE DE USO**',
      t.usage.complete === false && 'sin `result`: el agente no terminó',
      t.exitCode && t.exitCode !== '0' && `salida ${t.exitCode}`,
      t.generatorGaps && 'generator-gaps.yaml',
      t.designGaps && 'design-gaps.yaml',
      ...t.errors,
    ].filter(Boolean);
    lines.push(`| ${key} | ${t.scenarios ? `${t.scenarios.verdict}${t.scenarios.scenarios != null ? ` (${t.scenarios.scenarios})` : ''}` : '—'} | ` +
      `${t.footprint ? `${t.footprint.rewritten} reescritos de ${t.footprint.registered}` : '—'} | ` +
      `${t.audit ? (t.audit.red.length ? `**${t.audit.red.length}**` : '0') : '—'} | ` +
      `${thousands(t.usage.outputTokens)} / ${thousands(input)} | ${t.usage.turns ?? '?'} | ${t.usage.durationMinutes ?? '?'} | ${notes.join('; ')} |`);
  }
  for (const [key, t] of Object.entries(triages)) {
    lines.push('', `## ${key}`, '');
    if (t.scenarios) lines.push(`- Matriz: \`${t.scenarios.line}\``);
    else lines.push('- Matriz: score-scenarios.sh no imprimió ningún `RESULTADO:` en la salida del agente.');
    if (t.audit) {
      lines.push(`- audit, reescritos: ${Object.entries(t.audit.rewritten).map(([g, n]) => `${g} ${n}`).join(', ')}`);
      if (t.audit.red.length) lines.push(`- **Sellados o reformados sin declarar** (candidatos a hueco del generador):`, ...t.audit.red.map((file) => `  - \`${file}\``));
    }
    for (const [label, text] of [['generator-gaps.yaml', t.generatorGaps], ['design-gaps.yaml', t.designGaps]]) {
      if (text) lines.push(`- ${label}:`, '', '```yaml', text.trim(), '```');
    }
    if (t.usage.resultText) lines.push(`- Última palabra del agente: ${t.usage.resultText.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  lines.push('', 'Siguiente: clasificar con el agente `corrida-classifier` (rúbrica de docs/corridas/README.md) y registrar en docs/corridas/.');
  return lines.join('\n') + '\n';
}
