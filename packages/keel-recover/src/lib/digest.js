// La vista compacta de lo grabado: una línea por paso (método, ruta, si lleva token, el cuerpo y lo que respondió) y
// una por efecto (filas añadidas, quitadas y los CAMPOS que cambian; mensajes, correo y llamadas salientes). Es lo que
// el diseñador lee en vez de las grabaciones en crudo: en la corrida en la nube de conduit (2026-12-17) se escribió a
// mano este mismo resumen (/tmp/sum.py) antes de diseñar, y cada tarea siguiente (apply, repair) lo habría vuelto a
// hacer. Determinista: mismas grabaciones, mismo texto.
import fs from 'node:fs';
import path from 'node:path';

const ROUND = /^round-(\d+)$/;
const RECORDING = /^R.*\.json$/;

const clip = (text, width) => (text.length > width ? `${text.slice(0, width - 1)}…` : text);
const json = (v) => (v === undefined || v === null ? '' : JSON.stringify(v));

/** Las rondas grabadas, en orden numérico (`round-10` después de `round-9`). */
export function recordedRounds(recordingsDir) {
  if (!fs.existsSync(recordingsDir)) return [];
  return fs
    .readdirSync(recordingsDir)
    .filter((d) => ROUND.test(d) && fs.statSync(path.join(recordingsDir, d)).isDirectory())
    .sort((a, b) => Number(a.match(ROUND)[1]) - Number(b.match(ROUND)[1]));
}

/** Los campos que difieren entre dos filas, a un nivel (`status`, `bio`): lo que el diseñador necesita de un UPDATE. */
function changedFields(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k])).sort();
}

const ID_KEYS = ['_id', 'id'];
const PLACEHOLDER = /^<[a-z]+#\d+>$/;

/** Todos los marcadores de id (`<oid#1>`) que aparecen dentro de un valor, en cualquier profundidad. */
function placeholdersIn(value, into = new Set()) {
  if (typeof value === 'string') {
    if (PLACEHOLDER.test(value)) into.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) placeholdersIn(v, into);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) placeholdersIn(v, into);
  }
  return into;
}

/**
 * Las referencias colgantes del estado final de una sonda: una fila escrita (añadida o cambiada) que nombra en un campo
 * el id de algo que la sonda creó (su id salió en una respuesta) o borró, y que ya no está en la base. Es un defecto del
 * legacy que el HTTP no enseña (medido en conduit, RW-DEF-03: borrar un comentario por la ruta de otro artículo dejaba
 * su id en `articles.comments`, y el flujo se conservó como `keep` porque sus respuestas estaban en verde).
 */
export function danglingReferences(rec) {
  const db = rec.effects?.db ?? {};
  const present = new Set();
  const gone = new Set();
  for (const d of Object.values(db)) {
    for (const row of [...(d.added ?? []), ...(d.changed ?? []).map((c) => c.after)]) for (const k of ID_KEYS) if (row?.[k] != null) present.add(String(row[k]));
    for (const row of d.removed ?? []) for (const k of ID_KEYS) if (row?.[k] != null) gone.add(String(row[k]));
  }
  for (const step of rec.steps ?? []) placeholdersIn(step.response?.body, gone);
  const out = [];
  for (const [table, d] of Object.entries(db)) {
    for (const row of [...(d.added ?? []), ...(d.changed ?? []).map((c) => c.after)]) {
      for (const [field, value] of Object.entries(row ?? {})) {
        if (ID_KEYS.includes(field)) continue;
        for (const ref of placeholdersIn(value)) {
          if (gone.has(ref) && !present.has(ref)) out.push({ table, field, ref });
        }
      }
    }
  }
  return out;
}

function effectLines(effects = {}, width, rec = null) {
  const out = [];
  for (const [table, d] of Object.entries(effects.db ?? {})) {
    const parts = [];
    if (d.added?.length) parts.push(`+${d.added.length}`);
    if (d.removed?.length) parts.push(`-${d.removed.length}`);
    if (d.changed?.length) {
      const fields = [...new Set(d.changed.flatMap((c) => changedFields(c.before, c.after)))];
      parts.push(`~${d.changed.length} (${fields.join(', ')})`);
    }
    out.push(`    db ${table}: ${parts.join(' ')}`);
  }
  for (const m of (effects.messages ?? []).filter((x) => x.origin === 'legacy')) {
    out.push(clip(`    msg ${m.exchange || 'amq.default'} ${(m.routingKeys ?? []).join(',')} ${json(m.payload)}`, width));
  }
  for (const o of effects.outbound ?? []) {
    out.push(clip(`    out ${o.method} ${o.host ?? ''}${o.url} -> ${o.status ?? '?'}${o.matched === false ? ' (sin stub)' : ''}${o.body ? ` ${json(o.body)}` : ''}`, width));
  }
  for (const m of effects.mail ?? []) out.push(clip(`    mail ${json(m.to)} ${m.subject ?? ''}`, width));
  for (const r of rec ? danglingReferences(rec) : []) {
    out.push(`    ⚠ referencia colgante: ${r.table}.${r.field} nombra ${r.ref}, que la sonda creó o borró y ya no está en la base`);
  }
  return out;
}

function stepLine(step, width) {
  const q = step.request ?? {};
  const p = step.response ?? {};
  const auth = q.headers && Object.keys(q.headers).some((h) => h.toLowerCase() === 'authorization') ? 'T' : '-';
  const status = p.status ?? (p.routed !== undefined ? `routed=${p.routed}` : '?');
  const head = `  ${step.parallel ? '‖ ' : ''}${q.method ?? 'PUBLISH'} ${q.path ?? q.routingKey ?? ''} [${auth}]`;
  const body = json(q.body);
  return clip(`${head}${body ? ` ${clip(body, Math.floor(width / 2))}` : ''} -> ${status}${p.body !== undefined ? ` ${json(p.body)}` : ''}`, width);
}

/**
 * El texto de una grabación: cabecera (id, clase, para qué), sus pasos y sus efectos, y la distribución de desenlaces si
 * se repitió (una carrera).
 */
export function digestRecording(rec, { width = 220 } = {}) {
  const lines = [`## ${rec.id} [${rec.class ?? 'basic'}]${rec.why ? ` ${clip(String(rec.why).replace(/\s+/g, ' '), width)}` : ''}`];
  for (const step of rec.steps ?? []) lines.push(stepLine(step, width));
  lines.push(...effectLines(rec.effects, width, rec));
  if (rec.outcomes) {
    const n = Object.values(rec.outcomes).reduce((a, b) => a + b, 0);
    lines.push(`    desenlaces (${n} repeticiones): ${Object.entries(rec.outcomes).map(([k, v]) => `${v}× ${k}`).join(' · ')}`);
  }
  return lines.join('\n');
}

/** El resumen de las rondas pedidas (todas por defecto) de `legacy/<servicio>/recordings/`. */
export function digestRecordings(legacyDir, { rounds = null, width = 220 } = {}) {
  const dir = path.join(path.resolve(legacyDir), 'recordings');
  const all = recordedRounds(dir);
  const wanted = rounds ? rounds.map((r) => (ROUND.test(r) ? r : `round-${r}`)) : all;
  const missing = wanted.filter((r) => !all.includes(r));
  if (missing.length) throw new Error(`no hay grabaciones de ${missing.join(', ')} en ${dir} (hay: ${all.join(', ') || 'ninguna'})`);
  const out = [];
  for (const round of wanted) {
    const files = fs.readdirSync(path.join(dir, round)).filter((f) => RECORDING.test(f)).sort();
    out.push(`# ${round} (${files.length} sondas)`);
    for (const f of files) out.push(digestRecording(JSON.parse(fs.readFileSync(path.join(dir, round, f), 'utf8')), { width }));
    out.push('');
  }
  return `${out.join('\n')}\n`;
}
