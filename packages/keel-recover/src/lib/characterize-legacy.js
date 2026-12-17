import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { CHARACTERIZED_FILE, SCENARIOS_FILE, conventionsDigest, loadProvenance, readCharacterization } from '@keel-system/keel-core';
import { loadSandbox, containerOf } from './sandbox.js';
import { verifyCriterion } from './probe.js';
import { toolRequestAsync } from './tool-http.js';
import { flushCaches } from './caches.js';
import { databaseAdapter } from './db/index.js';
import { addMapping, removeMapping } from './stubs.js';
import { loadContractMap, plannedFlows, sealDocument } from './characterize.js';
import { renderFidelity } from './fidelity.js';

// `keel-recover characterize` sobre el workspace: qué lee (legacy/<servicio>/ y specs/<servicio>/),
// cómo habla con el legacy (el contenedor de herramientas del sandbox, como probe) y qué escribe.
//
//   specs/<servicio>/characterized.yaml           el sello que lee `keel validate --ready`
//   legacy/<servicio>/recordings/characterization/ un JSON por flujo: pasos, status y datos
//   legacy/<servicio>/FIDELITY.md                  el informe de fidelidad

const readYaml = (file) => (fs.existsSync(file) ? YAML.parse(fs.readFileSync(file, 'utf8')) : null);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const TOOL_VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

/**
 * Lo que, además del bloque del flujo, decide su resultado contra el legacy: cómo se traduce (contract-map.yaml), de
 * qué estado parte (la huella del snapshot), las convenciones de los escenarios y el comprobador (la versión de
 * keel-recover). Va estampado en cada grabación; si cambia algo, el flujo se vuelve a ejecutar.
 */
export function characterizationContext(prep, snapshotHash) {
  const mapFile = path.join(prep.legacyDir, 'contract-map.yaml');
  return {
    tool: TOOL_VERSION,
    contractMap: fs.existsSync(mapFile) ? sha256(fs.readFileSync(mapFile, 'utf8')) : null,
    snapshot: snapshotHash ?? null,
    conventions: prep.scenariosText === null ? null : conventionsDigest(prep.scenariosText),
  };
}

/**
 * Las grabaciones de la ejecución anterior que valen tal cual: el flujo estaba en verde y no ha cambiado ni su bloque
 * (`sha256`), ni su marca, ni el contexto. Un rojo se repite siempre: es lo que se está reparando. Medido en la
 * corrida ticker-svc: cada `apply` o `repair` volvía a ejecutar los 19 flujos para tocar uno o dos.
 */
export function reusableRecords(prep, planned, context) {
  const recDir = path.join(prep.legacyDir, 'recordings', 'characterization');
  const out = new Map();
  for (const p of planned) {
    const file = path.join(recDir, `${p.id}.json`);
    if (!fs.existsSync(file)) continue;
    let rec;
    try {
      rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const same = rec.ok === true && rec.sha256 === p.sha256 && rec.mark === p.mark && (rec.ref ?? null) === (p.ref ?? null);
    if (same && JSON.stringify(rec.context ?? null) === JSON.stringify(context)) out.set(p.id, rec);
  }
  return out;
}

/**
 * Todo lo que hace falta para ejecutar, sin tocar ningún contenedor. `errors` no vacío = no se
 * puede caracterizar (no es un flujo en rojo: es que no hay contra qué).
 */
export function prepareCharacterization(legacyArg, { spec = null, sandbox: withSandbox = true } = {}) {
  const legacyDir = path.resolve(legacyArg);
  const errors = [];
  const legacyDoc = readYaml(path.join(legacyDir, 'legacy.yaml'));
  const name = legacyDoc?.name ?? path.basename(legacyDir);
  const specDir = spec ? path.resolve(spec) : path.resolve(legacyDir, '..', '..', 'specs', name);

  // La paridad no toca el legacy (lee lo que grabó characterize): no necesita su sandbox.
  const sandbox = withSandbox ? loadSandbox(path.join(legacyDir, 'sandbox')) : null;
  if (sandbox) errors.push(...sandbox.errors);
  const { map, errors: mapErrors } = loadContractMap(path.join(legacyDir, 'contract-map.yaml'));
  errors.push(...mapErrors);

  const scenariosFile = path.join(specDir, SCENARIOS_FILE);
  const scenariosText = fs.existsSync(scenariosFile) ? fs.readFileSync(scenariosFile, 'utf8') : null;
  if (scenariosText === null) errors.push(`no existe ${scenariosFile}: los escenarios de caracterización son del paso 4 (/keel-recover)`);
  const provenance = loadProvenance(specDir);
  if (!provenance.present) errors.push(`no hay provenance.yaml en ${specDir}: characterize es para un diseño recuperado`);
  errors.push(...provenance.errors);

  const marks = readCharacterization(scenariosText, provenance.doc).flows;
  const planned = scenariosText === null ? [] : plannedFlows(scenariosText, marks);
  if (scenariosText !== null && planned.length === 0) errors.push('ningún flujo marcado keep, fix o frontier: no hay nada que ejecutar contra el legacy');
  return {
    errors,
    name,
    // El diseño se llama como su directorio: con --spec puede no llamarse como el legacy (conduit ← realworld-node).
    service: path.basename(specDir),
    legacyDir,
    specDir,
    sandbox,
    map,
    scenariosText,
    provenance: provenance.doc,
    legacy: { name: provenance.doc?.legacy?.name ?? name, commit: provenance.doc?.legacy?.commit ?? null },
    planned,
    newFlows: marks.filter((f) => f.mark === 'new').length,
    proseOnlyFixes: marks.filter((f) => f.proseOnly).length,
  };
}

/**
 * El contexto de ejecución contra el legacy: cada flujo parte del snapshot de verify, y tras
 * restaurar la base su huella tiene que ser la del snapshot (si no, el flujo partiría del estado
 * que dejó el anterior y su verde no diría nada).
 */
export function legacyContext(prep, rt, { snapshotHash = null } = {}) {
  const { spec } = prep.sandbox;
  const tool = containerOf(prep.sandbox, spec.tool.service);
  const db = spec.database ? containerOf(prep.sandbox, spec.database.service) : null;
  const dba = spec.database ? databaseAdapter(spec.database.tech) : null;
  return {
    // Antes del primer flujo: sin snapshot, todos fallarían por lo mismo.
    preflight: () =>
      db && !dba
        ? { ok: false, error: `keel-recover no sabe restaurar ${spec.database.tech}: sin snapshot no hay estado de partida` }
        : db && !dba.hasSnapshot(rt, db) ? { ok: false, error: dba.noSnapshot(db, path.relative(process.cwd(), prep.sandbox.dir).replace(/\\/g, '/')) } : { ok: true },
    side: prep.map.legacy,
    sideName: 'legacy',
    semantics: prep.map.semantics ?? {},
    base: spec.app.base,
    random: () => crypto.randomBytes(12).toString('hex'),
    http: async ({ method, url, headers, body }) => {
      const r = await toolRequestAsync(rt, tool, { method, url, headers, body, timeoutSeconds: 20 });
      return { status: r.status, body: r.body, cookies: r.cookies ?? {} };
    },
    // `setup.stubs` de un flujo: en el WireMock del sandbox, quitados al terminar el flujo.
    ...(spec.stubs
      ? {
          addStub: async (mapping) => {
            const r = addMapping(rt, tool, spec.stubs, mapping);
            return r.ok ? { ok: true, undo: async () => removeMapping(rt, tool, spec.stubs, r.id) } : r;
          },
        }
      : {}),
    reset: async () => {
      if (db) {
        const r = dba.restoreSnapshot(rt, db, spec.database);
        if (!r.ok) return r;
        if (snapshotHash) {
          const h = dba.fingerprint(rt, db, spec.database);
          if (!h.ok) return { ok: false, error: `no se pudo leer la huella de la base: ${h.error}` };
          if (h.value !== snapshotHash) return { ok: false, error: `la base restaurada (${h.value}) no es el snapshot de verify (${snapshotHash})` };
        }
      }
      // la caché y la sesión, vacías: si no, un flujo leería lo que cacheó el anterior
      return flushCaches(rt, prep.sandbox);
    },
  };
}

/** `verify.json` en verde con snapshot: la misma condición que probe. */
export function verifyGate(prep) {
  return verifyCriterion(prep.sandbox);
}

/** Lo que se escribe tras una ejecución completa (con `seal: false`, solo las grabaciones). */
export function writeCharacterization(prep, records, { seal = true, snapshotHash = null, context = null } = {}) {
  const written = [];
  const recDir = path.join(prep.legacyDir, 'recordings', 'characterization');
  fs.mkdirSync(recDir, { recursive: true });
  for (const r of records) {
    if (r.reused) continue; // su grabación ya está en disco, tal cual
    const file = path.join(recDir, `${r.id}.json`);
    fs.writeFileSync(file, `${JSON.stringify(context ? { ...r, context } : r, null, 2)}\n`);
    written.push(file);
  }
  if (!seal) return written;

  const doc = sealDocument({ legacy: { ...prep.legacy, snapshot: snapshotHash }, scenariosText: prep.scenariosText, records });
  const sealFile = path.join(prep.specDir, CHARACTERIZED_FILE);
  fs.writeFileSync(
    sealFile,
    `# Lo escribe \`keel-recover characterize\`: los escenarios de caracterización ejecutados contra el legacy,\n# sellados por flujo. No se edita a mano; lo lee el criterio \`characterized\` de \`keel validate --ready\`.\n${YAML.stringify(doc, { lineWidth: 0 })}`
  );
  written.push(sealFile);

  const history = fs.existsSync(path.join(prep.legacyDir, 'recordings', 'coverage.json'))
    ? JSON.parse(fs.readFileSync(path.join(prep.legacyDir, 'recordings', 'coverage.json'), 'utf8'))
    : [];
  const fidelityFile = path.join(prep.legacyDir, 'FIDELITY.md');
  fs.writeFileSync(
    fidelityFile,
    renderFidelity({
      service: prep.service,
      legacy: prep.legacy,
      records,
      newFlows: prep.newFlows,
      proseOnlyFixes: prep.proseOnlyFixes,
      provenance: prep.provenance,
      coverage: history.at(-1) ?? null,
      surface: readYaml(path.join(prep.legacyDir, 'surface.yaml')),
      unobserved: readYaml(path.join(prep.legacyDir, 'unobserved.yaml')),
      map: prep.map,
      decisionText: [
        path.join(prep.specDir, 'provenance.yaml'),
        path.join(prep.specDir, 'decisions.yaml'),
        path.join(prep.legacyDir, 'contract-map.yaml'),
        path.join(prep.legacyDir, 'questions.yaml'),
      ]
        .filter((f) => fs.existsSync(f))
        .map((f) => fs.readFileSync(f, 'utf8'))
        .join('\n'),
    })
  );
  written.push(fidelityFile);
  return written;
}
