// El triage de una recuperación de keel-recover traída de la nube (recover-runs.js): qué fase alcanzó, qué dijo cada
// sesión de `claude -p` y, sobre todo, a dónde se fueron los tokens, subagente a subagente. Es la tabla que necesita
// R3 de PLAN-KEEL-RECOVER-FASE2.md para decidir qué abaratar (la de ticker-svc se perdió con sus transcripciones).
// Las funciones de texto son puras: las prueba test/recover-triage.test.js.
import fs from 'node:fs';
import path from 'node:path';
import { agentUsage } from './triage.js';

const AGENT_TOOLS = new Set(['Agent', 'Task']);

const parseEvents = (text) =>
  text
    .split('\n')
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });

/**
 * Los tokens de una sesión de stream-json repartidos entre el orquestador y cada subagente que lanzó. Un mensaje del
 * asistente lleva `parent_tool_use_id` cuando es de un subagente: el id de la llamada a Agent que lo lanzó, cuya
 * descripción y tipo están en el mensaje del orquestador. Cada mensaje cuenta una vez (el stream repite el id).
 */
export function subagentUsage(jsonlText) {
  const events = parseEvents(jsonlText);
  const calls = new Map();
  for (const event of events) {
    if (event.type !== 'assistant') continue;
    for (const block of event.message?.content ?? []) {
      if (block.type === 'tool_use' && AGENT_TOOLS.has(block.name)) {
        calls.set(block.id, { agent: block.input?.subagent_type ?? 'general-purpose', description: block.input?.description ?? '' });
      }
    }
  }
  const rows = new Map();
  const seen = new Set();
  for (const event of events) {
    if (event.type !== 'assistant' || !event.message?.usage) continue;
    const key = `${event.parent_tool_use_id ?? ''}|${event.message.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const parent = event.parent_tool_use_id ?? null;
    const id = parent ?? 'orchestrator';
    const meta = parent ? calls.get(parent) ?? { agent: '?', description: '' } : { agent: 'orquestador', description: '' };
    const row = rows.get(id) ?? { id, ...meta, turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, maxContext: 0 };
    const u = event.message.usage;
    row.turns += 1;
    row.inputTokens += u.input_tokens ?? 0;
    row.outputTokens += u.output_tokens ?? 0;
    row.cacheReadTokens += u.cache_read_input_tokens ?? 0;
    row.cacheCreationTokens += u.cache_creation_input_tokens ?? 0;
    // el contexto de ese turno: lo que se leyó entero (de caché o no)
    row.maxContext = Math.max(row.maxContext, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
    rows.set(id, row);
  }
  return [...rows.values()];
}

/** Lo que pesa una fila: todo lo leído y escrito (la caché leída es la mayor parte del coste de una corrida larga). */
export const weight = (r) => r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheCreationTokens;

/** El primer cuadro de FIDELITY.md: `{ keep: '19 / 19', fix: … }`, o null. */
export function fidelityTally(text) {
  if (!text) return null;
  const out = {};
  for (const m of text.matchAll(/^\| `(keep|fix|frontier)` \| \*\*(\d+ \/ \d+)\*\* \|/gm)) out[m[1]] = m[2];
  const prov = text.match(/\| measured \| read \| asked \| inferred \|\n\|[-|]+\|\n\| (\d+) \| (\d+) \| (\d+) \| \*\*(\d+)\*\* \|/);
  if (prov) out.provenance = { measured: +prov[1], read: +prov[2], asked: +prov[3], inferred: +prov[4] };
  const cov = text.match(/acumulada [^)]*\): (\d+)\/(\d+) \S+ \(([\d,]+) %\)/);
  if (cov) out.coverage = `${cov[3]} %`;
  return out;
}

const M = (n) => `${(n / 1e6).toFixed(1)}M`;

/**
 * Los minutos de reloj de cada pasada del driver, de `phases.log` («pasada N: fase X» → «pasada N (…): salida»). La
 * suma de `duration_ms` de los `result` de una sesión con esperas en segundo plano da solo el último tramo (medido:
 * 0,5 min para una generación de casi 5).
 */
export function passMinutes(phasesLog) {
  const start = new Map();
  const out = new Map();
  for (const line of (phasesLog ?? '').split('\n')) {
    const m = line.match(/^(\S+) pasada (\d+)(:| \()/);
    if (!m) continue;
    const t = Date.parse(m[1]);
    if (Number.isNaN(t)) continue;
    if (m[3] === ':') start.set(m[2], t);
    else if (start.has(m[2])) out.set(Number(m[2]), Math.round((t - start.get(m[2])) / 6000) / 10);
  }
  return out;
}

/** El triage de una recuperación traída: `<lote>/<legacy>/`. */
export function triageRecover(runDir, service) {
  const files = fs.existsSync(runDir) ? fs.readdirSync(runDir) : [];
  const read = (rel) => (fs.existsSync(path.join(runDir, rel)) ? fs.readFileSync(path.join(runDir, rel), 'utf8') : null);
  const wall = passMinutes(read('phases.log'));
  const sessions = files
    .filter((f) => /^agent-\d+-[\w-]+\.jsonl$/.test(f))
    .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
    .map((file) => {
      const text = fs.readFileSync(path.join(runDir, file), 'utf8');
      const usage = agentUsage(text);
      const minutes = wall.get(Number(file.split('-')[1]));
      return { file, usage: minutes != null ? { ...usage, durationMinutes: minutes } : usage, agents: subagentUsage(text) };
    });
  let status = null;
  try {
    status = JSON.parse(read('status.json') ?? 'null');
  } catch {
    status = null;
  }
  const legacyDir = path.join('ws', 'legacy', service);
  const parity = fs.existsSync(path.join(runDir, legacyDir)) ? fs.readdirSync(path.join(runDir, legacyDir)).filter((f) => /^PARITY-.*\.md$/.test(f)) : [];
  return {
    phase: status?.phase ?? null,
    reason: status?.reason ?? null,
    phases: (read('phases.log') ?? '').trim().split('\n').filter(Boolean),
    sessions,
    fidelity: fidelityTally(read(path.join(legacyDir, 'FIDELITY.md'))),
    parity,
    autopilot: (read(path.join(legacyDir, 'questions.yaml')) ?? '').match(/["']?answeredBy["']?\s*:\s*["']?autopilot/g)?.length ?? 0, // YAML de bloque o de flujo (`"answeredBy": "autopilot"`)
  };
}

export function renderRecoverTriage(batch, triages) {
  const out = [`# Recuperaciones en la nube: lote ${batch.stamp}`, '', `keel-system ${batch.commit}; modelo ${batch.model}.`, ''];
  out.push('| Legacy | Generador | Fase final | keep | fix | frontier | Cobertura | inferred | Paridad | Respuestas del piloto | Tokens |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [id, t] of Object.entries(triages)) {
    const run = batch.runs[id];
    const f = t.fidelity ?? {};
    const total = t.sessions.flatMap((s) => s.agents).reduce((n, r) => n + weight(r), 0);
    out.push(`| ${id} | ${run.tech ?? '—'} | ${t.phase ?? '?'} | ${f.keep ?? '—'} | ${f.fix ?? '—'} | ${f.frontier ?? '—'} | ${f.coverage ?? '—'} | ${f.provenance?.inferred ?? '—'} | ${t.parity.join(', ') || '—'} | ${t.autopilot} | ${M(total)} |`);
  }
  for (const [id, t] of Object.entries(triages)) {
    out.push('', `## ${id}`, '', `Fase final: **${t.phase ?? '?'}**${t.reason ? ` — ${t.reason}` : ''}.`, '', '```', ...t.phases, '```');
    for (const s of t.sessions) {
      const rows = [...s.agents].sort((a, b) => weight(b) - weight(a));
      const total = rows.reduce((n, r) => n + weight(r), 0);
      out.push('', `### ${s.file}: ${M(total)} tokens, ${s.usage.turns} turno(s), ${s.usage.durationMinutes ?? '?'} min${s.usage.isError ? ', TERMINÓ CON ERROR' : ''}`, '');
      out.push('| Quién | Tarea | Turnos | Contexto máx. | Leído de caché | Escrito en caché | Salida | Total | % |', '|---|---|---|---|---|---|---|---|---|');
      for (const r of rows) {
        out.push(`| ${r.agent} | ${String(r.description).replace(/\|/g, '/')} | ${r.turns} | ${Math.round(r.maxContext / 1000)}k | ${M(r.cacheReadTokens)} | ${M(r.cacheCreationTokens)} | ${M(r.outputTokens)} | ${M(weight(r))} | ${total ? Math.round((weight(r) * 100) / total) : 0} |`);
      }
      if (s.usage.resultText) out.push('', `> ${s.usage.resultText.replace(/\n/g, ' ').slice(0, 300)}`);
    }
  }
  return `${out.join('\n')}\n`;
}
