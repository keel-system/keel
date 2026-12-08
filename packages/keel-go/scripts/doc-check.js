#!/usr/bin/env node
// La persistencia DOCUMENTAL de keel-go contra un MongoDB REAL miembro de un replica set (incremento 12): por sujeto (las
// fixtures documentales), una prueba Go generada desde el modelo (scripts/lib/doc-probes.js) que EJECUTA los adaptadores
// emitidos: arranca como el servicio (Open + Migrate, que crea los índices), compara el documento CRUDO con el contrato de
// keel-core a todo nivel, los índices vivos con los del contrato, la ida y vuelta, la versión, cada unicidad con su code y
// su mensaje, la página, la fusión, la carrera de dos transacciones y el conflicto agotado, los almacenes del generador
// (outbox, registro de procesados, registro de idempotencia, purgas) y los reclamos de barrido.
//
// Por qué hace falta además de las pruebas sin red: el documento crudo, el replica set y el driver solo existen aquí. Un
// uuid como texto o un decimal como double hacen ida y vuelta con el propio adaptador y los lee mal el otro servidor.
//
//   node packages/keel-go/scripts/doc-check.js [--only=<fixture>] [--sabotage=<id>] [--keep]
//   npm run doc-check --workspace packages/keel-go
//
// --sabotage=<id> rompe lo emitido EN MEMORIA, conservando la forma (sigue compilando): el check tiene que salir rojo en
// las sondas que miden ese mecanismo y solo en ellas. Los del cronómetro y los plazos (DSL 2.26) —dl-boundary,
// dl-no-guard, dl-no-revalidate, dl-no-lease, dl-outside-tx— solo tocan verification-codes-mongo, y tienen que caer en
// TODOS sus casos DL y solo en ellos (scripts/lib/timer-probes.js).
//
// Necesita Go, podman o docker y la caché de módulos (o red la primera vez).

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { loadService } from '@keel-system/keel-core';
import { usesDocument } from '@keel-system/keel-core/gen/features';
import { planService } from '../src/scaffold/index.js';
import { AUTHORSHIP_DESIGNS, FIXTURES_DIR, UNCOVERED_BRANCHES, makeWorkspace } from '../test/helpers/workspace.js';
import { PAYMENT_DOCUMENT_DESIGNS } from '../../keel-core/test/helpers/payment-designs.js';
import { docProbeFile } from './lib/doc-probes.js';
import { DOC_SABOTAGES, applyDocSabotage } from '../test/helpers/doc-sabotages.js';
import { DRAIN_SABOTAGES, PURGE_TIMER_SABOTAGES, TIMER_SABOTAGES, drainBreaksCovered, isDrainSabotage, isPurgeTimerSabotage, isTimerSabotage, purgeTimerBreaksCovered, purgeTimerProbeFile, timerBreaksCovered, timerProbeFile, timerProbePatch, timerSabotageBreaks } from './lib/timer-probes.js';
import { RELAY_WAKE_SABOTAGES } from './lib/relay-wake-probes.js';
import { READ_SCOPE_SABOTAGE_SPECS, READ_SCOPE_SUBJECTS, isReadScopeSabotage, readScopeSabotageVerdict } from './lib/read-scope-probes.js';
import { LIFECYCLE_ALSO, LIFECYCLE_SABOTAGE_SPECS, LIFECYCLE_SUBJECTS, isLifecycleSabotage, lifecycleProbeFile, lifecycleSabotageVerdict } from './lib/lifecycle-probes.js';
import { BATCH_SABOTAGE_SPECS, BATCH_SUBJECTS, batchProbeFile, batchProbePatch, batchSabotageVerdict, isBatchSabotage } from './lib/batch-probes.js';
import { BATCH_JOB_SABOTAGE_SPECS, BATCH_JOB_SUBJECTS, batchJobProbeFile, batchJobSabotageVerdict, isBatchJobSabotage } from './lib/batch-job-probes.js';
import { BATCH_KEY_SABOTAGE_SPECS, BATCH_KEY_SUBJECTS, batchKeyProbeFile, batchKeySabotageSubject, batchKeySabotageVerdict, isBatchKeySabotage } from './lib/batch-key-probes.js';
import { HISTORY_ALSO, HISTORY_SABOTAGE_SPECS, HISTORY_SUBJECTS, historyProbeFile, historySabotageVerdict, isHistorySabotage } from './lib/history-probes.js';
import { INVARIANT_RUN, INVARIANT_SABOTAGE_SPECS, INVARIANT_SUBJECTS, invariantProbeFile, invariantSabotageVerdict, isInvariantSabotage } from './lib/invariant-probes.js';
import { CHILD_PAGE_SABOTAGE_SPECS, CHILD_PAGE_SUBJECTS, childPageProbeFile, childPageSabotageVerdict, isChildPageSabotage } from './lib/child-page-probes.js';
import { SEARCH_RUN, SEARCH_SABOTAGE_SPECS, SEARCH_SORT_PACKAGE, SEARCH_SUBJECTS, isSearchSabotage, searchProbeFiles, searchSabotageVerdict } from './lib/search-probes.js';

// Los del cronómetro y los plazos (DSL 2.26) caen en EXACTAMENTE sus casos DL (scripts/lib/timer-probes.js).
// Los de la lectura acotada (DSL 2.27) caen en EXACTAMENTE sus casos RS (scripts/lib/read-scope-probes.js).
const SABOTAGES = {
  ...DOC_SABOTAGES,
  ...TIMER_SABOTAGES,
  ...PURGE_TIMER_SABOTAGES,
  ...DRAIN_SABOTAGES,
  ...RELAY_WAKE_SABOTAGES,
  ...Object.fromEntries(Object.entries(READ_SCOPE_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los del ciclo de vida del dato (DSL 2.28) que tienen qué romper sobre documentos (scripts/lib/lifecycle-probes.js).
  ...Object.fromEntries(Object.entries(LIFECYCLE_SABOTAGE_SPECS).filter(([, spec]) => spec.document).map(([id, spec]) => [id, spec.document])),
  // Los del historial de cambios (DSL 2.29) (scripts/lib/history-probes.js).
  ...Object.fromEntries(Object.entries(HISTORY_SABOTAGE_SPECS).filter(([, spec]) => spec.document).map(([id, spec]) => [id, spec.document])),
  // Los de los lotes (DSL 2.30) caen en EXACTAMENTE sus casos BA (scripts/lib/batch-probes.js).
  ...Object.fromEntries(Object.entries(BATCH_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los de los lotes asíncronos (DSL 2.30, fase B) caen en EXACTAMENTE sus casos BJ (scripts/lib/batch-job-probes.js).
  ...Object.fromEntries(Object.entries(BATCH_JOB_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los lotes síncronos con clave (DSL 2.30, D15): sobre catalog-batch-keyed-mongo, cada uno cae en exactamente sus casos BK.
  // bk-keep-failed no: el todo o nada con clave solo tiene sujeto relacional (BATCH_KEY_DESIGNS).
  ...Object.fromEntries(Object.entries(BATCH_KEY_SABOTAGE_SPECS).filter(([id]) => id !== 'bk-keep-failed').map(([id, spec]) => [id, spec.document])),
  // Los de la guarda del agregado (DSL 2.31) caen en EXACTAMENTE sus casos IC y CP (scripts/lib/invariant-probes.js).
  ...Object.fromEntries(Object.entries(INVARIANT_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los de la página de las hijas (G60) caen en EXACTAMENTE sus casos CL (scripts/lib/child-page-probes.js).
  ...Object.fromEntries(Object.entries(CHILD_PAGE_SABOTAGE_SPECS).map(([id, spec]) => [id, spec.document])),
  // Los de la búsqueda (DSL 2.32) caen en EXACTAMENTE sus casos FS y SO (scripts/lib/search-probes.js).
  ...Object.fromEntries(Object.entries(SEARCH_SABOTAGE_SPECS).filter(([, spec]) => spec.document).map(([id, spec]) => [id, spec.document]))
};
import { resolveRuntime, startMongo, stopDatabase } from '../../keel-nest/scripts/lib/database-container.js';

// El nombre de una sonda de la lectura acotada (`TestAsset_RS8_…`).
const RS_PROBE = /_RS\d+_/;
const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice('--only='.length) ?? null;
const sabotage = process.argv.find((arg) => arg.startsWith('--sabotage='))?.slice('--sabotage='.length) ?? null;
const keep = process.argv.includes('--keep');
const storePath = 'internal/infrastructure/mongo';
if (sabotage && !SABOTAGES[sabotage]) {
  console.error(`No hay ningún sabotaje '${sabotage}'. Los hay: ${Object.keys(SABOTAGES).join(', ')}.`);
  process.exit(2);
}

const results = [];
function step(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

const runtime = resolveRuntime();
if (!step('podman o docker disponible', Boolean(runtime))) process.exit(1);
if (!step('Go disponible', spawnSync('go', ['version']).status === 0)) process.exit(1);

let database;
try {
  database = await startMongo(runtime);
} catch (error) {
  step('MongoDB en replica set en marcha', false, error.message);
  process.exit(1);
}
step('MongoDB en replica set en marcha', true, `puerto ${database.port}`);
const root = makeWorkspace('keel-go-doc-check-');

try {
  const subjects = [];
  let applied = 0;
  // Las fixtures y el diseño derivado de la autoría declarada (13g).
  const designs = [
    ...fs.readdirSync(FIXTURES_DIR).filter((entry) => fs.existsSync(path.join(FIXTURES_DIR, entry, 'service.keel.yaml'))).map((name) => ({ name, from: name, mutate: null })),
    ...AUTHORSHIP_DESIGNS,
    // Los finders sobre documentos (DSL 2.22), el MISMO diseño que miden keel-nest y keel-dotnet, y la versión declarada.
    ...UNCOVERED_BRANCHES.filter((design) => ['jobs-mongo-finder', 'mailer-mongo-lock', 'catalog-conditional-mongo', 'mailer-mongo-optional-vo', 'inbox-child-deadline-mongo'].includes(design.name)),
    // La lectura acotada (DSL 2.27, RS-1 a RS-8): los MISMOS diseños que miden los otros tres (keel-core/test/helpers/read-scope-designs.js).
    ...UNCOVERED_BRANCHES.filter((design) => READ_SCOPE_SUBJECTS.document.includes(design.name)),
    // El ciclo de vida del dato (DSL 2.28): los MISMOS diseños que miden los otros tres.
    ...UNCOVERED_BRANCHES.filter((design) => LIFECYCLE_SUBJECTS.document.includes(design.name)),
    // El historial de cambios (DSL 2.29): los MISMOS diseños que miden los otros tres.
    ...UNCOVERED_BRANCHES.filter((design) => HISTORY_SUBJECTS.document.includes(design.name)),
    // Los lotes (DSL 2.30, BA-1 a BA-7): los MISMOS diseños que miden los otros tres.
    ...UNCOVERED_BRANCHES.filter((design) => BATCH_SUBJECTS.document.includes(design.name)),
    // Los lotes asíncronos (DSL 2.30, BJ-1 a BJ-9): los MISMOS diseños que miden los otros tres.
    ...UNCOVERED_BRANCHES.filter((design) => BATCH_JOB_SUBJECTS.document.includes(design.name)),
    // Los lotes síncronos con clave (DSL 2.30, D15, BK-1 a BK-4): los MISMOS diseños que miden los otros tres.
    ...UNCOVERED_BRANCHES.filter((design) => BATCH_KEY_SUBJECTS.document.includes(design.name)),
    // La guarda del agregado (DSL 2.31, IC-1 a IC-11 y CP-1 a CP-5): el MISMO sujeto que miden los otros tres.
    ...UNCOVERED_BRANCHES.filter((design) => INVARIANT_SUBJECTS.document.includes(design.name)),
    // La búsqueda de 2.32 (FS-* y SO-*): el MISMO sujeto que miden los otros tres; solo ejecuta sus casos.
    ...UNCOVERED_BRANCHES.filter((design) => SEARCH_SUBJECTS.document.includes(design.name)),
    // La página de las hijas de una raíz (G60): CL-1 a CL-4.
    ...UNCOVERED_BRANCHES.filter((design) => CHILD_PAGE_SUBJECTS.document.includes(design.name)),
    // Los pagos sobre documentos (G11 de PLAN-CORRIDAS-GELSA.md): el reclamo del barrido de pagos, PS1 a PS7. El MISMO diseño
    // que miden los otros tres (keel-core/test/helpers/payment-designs.js).
    ...PAYMENT_DOCUMENT_DESIGNS.map((design) => ({ name: design.name, from: design.from, mutate: (manifest, layers) => design.mutate(layers, manifest) }))
  ]
    .filter((design) => only || !isReadScopeSabotage(sabotage) || READ_SCOPE_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isLifecycleSabotage(sabotage) || LIFECYCLE_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isHistorySabotage(sabotage) || HISTORY_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isBatchSabotage(sabotage) || BATCH_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isBatchJobSabotage(sabotage) || BATCH_JOB_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isBatchKeySabotage(sabotage) || BATCH_KEY_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isInvariantSabotage(sabotage) || INVARIANT_SUBJECTS.document.includes(design.name))
    .filter((design) => only || !isChildPageSabotage(sabotage) || CHILD_PAGE_SUBJECTS.document.includes(design.name))
    // Los de la búsqueda, solo en su sujeto; y su sujeto, solo con ellos (sus casos no son las sondas de los demás).
    .filter((design) => only || (isSearchSabotage(sabotage) ? SEARCH_SUBJECTS.document.includes(design.name) : !sabotage || !SEARCH_SUBJECTS.document.includes(design.name)));
  for (const { name, from, mutate } of designs) {
    // `--only` admite una lista separada por comas.
    if (only && !only.split(',').includes(name)) continue;
    const { manifest, layers } = loadService(path.join(FIXTURES_DIR, from));
    if (mutate) mutate(manifest, layers);
    // Los sujetos son los diseños DOCUMENTALES (lo dice su persistence.keel.yaml), con su stack por defecto.
    if (layers?.persistence?.default?.model !== 'document') continue;
    // Toda la fixture, como go-check --fixtures: planService no pasa por la frontera.
    const plan = planService({ manifest, layers, workspace: FIXTURES_DIR });
    if (!usesDocument(plan.model)) continue;
    // Lo que escribiría el agente en la entidad con plazo: los métodos semánticos que llaman los casos DL.
    // Y en el lote (DSL 2.30), el handler que guarda UN elemento.
    let files = plan.files.map((file) => batchProbePatch(plan.model, timerProbePatch(plan.model, file)));
    if (sabotage) {
      const sabotaged = applyDocSabotage(SABOTAGES[sabotage], files);
      if (sabotaged.changed === 0) continue;
      applied += sabotaged.changed;
      files = sabotaged.files;
    }
    const probe = docProbeFile(plan.model);
    if (!probe) continue;
    const timerProbe = timerProbeFile(plan.model);
    // Las purgas en modo clúster (DSL 2.26, inc. 7): dos réplicas sobre la misma base.
    const purgeTimerProbe = purgeTimerProbeFile(plan.model);
    // El ciclo de vida del dato (DSL 2.28): su archivo aparte, que comparte la base y el paquete con las demás sondas.
    const lifecycleProbe = lifecycleProbeFile(plan.model);
    // El historial de cambios (DSL 2.29): su archivo aparte, también en el paquete del almacén.
    const historyProbe = historyProbeFile(plan.model);
    // Los lotes (DSL 2.30): por el http.Handler emitido, también en el paquete del almacén.
    const batchProbe = batchProbeFile(plan.model);
    // Los lotes asíncronos (DSL 2.30, fase B): el alta, las rutas y el procesador emitidos.
    const batchJobProbe = batchJobProbeFile(plan.model);
    // Los lotes síncronos con clave (DSL 2.30, D15): por el http.Handler emitido, también en el paquete del almacén.
    const batchKeyProbe = batchKeyProbeFile(plan.model);
    // La guarda del agregado (DSL 2.31): su archivo aparte, también en el paquete del almacén.
    const invariantProbe = invariantProbeFile(plan.model);
    // La búsqueda (DSL 2.32): FS-* en el paquete del almacén y SO-* en internal/httpapi.
    const searchProbes = searchProbeFiles(plan.model);
    // La página de las hijas de una raíz (G60): CL-1 a CL-4, también en el paquete del almacén.
    const childPageProbe = childPageProbeFile(plan.model);
    // El sujeto de la búsqueda sale de product-catalog, que declara lotes con seguridad: sus sondas (por el http.Handler,
    // sin token) son de los sujetos de los lotes, como en db-check.
    const searched = searchProbes.length > 0;
    const dir = path.join(root, name);
    for (const file of [...files, probe, ...searchProbes, ...(childPageProbe ? [childPageProbe] : []), ...(invariantProbe ? [invariantProbe] : []), ...(timerProbe ? [timerProbe] : []), ...(purgeTimerProbe ? [purgeTimerProbe] : []), ...(lifecycleProbe ? [lifecycleProbe] : []), ...(historyProbe ? [historyProbe] : []), ...(batchProbe && !searched ? [batchProbe] : []), ...(batchJobProbe && !searched ? [batchJobProbe] : []), ...(batchKeyProbe && !searched ? [batchKeyProbe] : [])]) {
      const target = path.join(dir, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.content);
    }
    if (probe.unsampled.length > 0) console.log(`  (${name}: sin muestra para ${probe.unsampled.join(', ')})`);
    subjects.push({ name, dir, model: plan.model, invariants: Boolean(invariantProbe), search: searchProbes.length > 0, db: `${name.replace(/-/g, '_')}_doc_probes`, purgeTimer: Boolean(purgeTimerProbe), drain: probe.content.includes('TestDrain_DR1_') });
  }
  const url = (db) => database.url.replace(/\/keel_db_check\?/, `/${db}?`);
  const outcomes = await pool(subjects, 2, async ({ dir, db, invariants, search }) => {
    const tidied = await runAsync('go', ['mod', 'tidy'], { cwd: dir });
    if (!tidied.ok) return { tidied };
    // Compilada aparte y ejecutada desde el sujeto: en Windows el antivirus puede denegar el .test.exe de %TEMP%\go-build.
    const binary = path.join(dir, process.platform === 'win32' ? 'doc-probe.test.exe' : 'doc-probe.test');
    const built = await runAsync('go', ['test', '-c', '-o', binary, `./${storePath}/`], { cwd: dir });
    if (!built.ok) return { tidied, tested: built };
    // El sujeto de la guarda (DSL 2.31) solo ejecuta sus vectores: la muestra de los demás bloques no cumple sus checks.
    const run = invariants ? [`-test.run=${INVARIANT_RUN}`] : search ? [`-test.run=${SEARCH_RUN}`] : [];
    const tested = await runAsync(binary, ['-test.count=1', '-test.v', ...run], { cwd: path.join(dir, storePath), env: { DOC_CHECK_URL: url(db) } });
    if (!search) return { tidied, tested };
    // Los SO-* (el ?sort= del cliente) viven en internal/httpapi: pageableParam no se exporta. Sin base.
    const sortBinary = path.join(dir, process.platform === 'win32' ? 'sort-probe.test.exe' : 'sort-probe.test');
    const sortBuilt = await runAsync('go', ['test', '-c', '-o', sortBinary, `./${SEARCH_SORT_PACKAGE}/`], { cwd: dir });
    if (!sortBuilt.ok) return { tidied, tested: { ok: false, output: `${tested.output}${sortBuilt.output}` } };
    const sorted = await runAsync(sortBinary, ['-test.count=1', '-test.v', `-test.run=${SEARCH_RUN}`], { cwd: path.join(dir, SEARCH_SORT_PACKAGE) });
    return { tidied, tested: { ok: tested.ok && sorted.ok, output: `${tested.output}${sorted.output}` } };
  });
  subjects.forEach(({ name, model, purgeTimer, drain }, index) => {
    const { tidied, tested } = outcomes[index];
    if (!step(`${name}: go mod tidy`, tidied.ok, tidied.ok ? '' : tidied.output.slice(0, 2000))) return;
    const failed = [...tested.output.matchAll(/^\s*--- FAIL: (\S+)/gm)].map((m) => m[1]).filter((test) => !test.includes('/'));
    const passed = [...tested.output.matchAll(/^\s*--- PASS: (\S+)/gm)].map((m) => m[1]);
    const ran = failed.length + passed.length;
    if (!sabotage) {
      const ok = tested.ok && ran > 0;
      step(`${name}: los adaptadores documentales guardan, leen y traducen contra MongoDB (${passed.length} sondas)`, ok, ok ? '' : failed.join(', ') || tested.output.slice(-3000));
      if (!ok && failed.length > 0) console.error(failureLines(tested.output));
      return;
    }
    if (isSearchSabotage(sabotage)) {
      const verdict = searchSabotageVerdict(failed, sabotage, model);
      // Y ninguna otra sonda: el sabotaje rompe la búsqueda, no el resto del adaptador.
      const stray = failed.filter((test) => !/_(FS|SO)\d+_/.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      return;
    }
    if (isChildPageSabotage(sabotage)) {
      const verdict = childPageSabotageVerdict(failed, sabotage, model);
      // Y ninguna otra sonda: el sabotaje rompe la página de las hijas, no el resto del adaptador.
      const stray = failed.filter((test) => !/_CL\d+_/.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      return;
    }
    if (isInvariantSabotage(sabotage)) {
      const verdict = invariantSabotageVerdict(failed, sabotage, model, { document: true });
      // Y ninguna otra sonda: el sabotaje rompe la guarda, no el resto del adaptador.
      const stray = failed.filter((test) => !/_(IC|CP)\d+_/.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${verdict.masked.length > 0 ? ` (enmascarados: ${verdict.masked.join(', ')})` : ''}${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      // Enmascarado entero en este modelo (Save transaccional y Decimal128, invariantMasks): no hay sonda que pueda verlo.
      if (verdict.exact && verdict.want.length === 0 && verdict.masked.length > 0) results.at(-1).masked = true;
      return;
    }
    if (isBatchKeySabotage(sabotage)) {
      const verdict = batchKeySabotageVerdict(failed, sabotage, model);
      // Y ninguna otra sonda: el sabotaje rompe el lote con clave, no el resto del adaptador.
      const stray = failed.filter((test) => !/_BK\d+_/.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact) results.at(-1).caught = true;
      return;
    }
    if (isBatchJobSabotage(sabotage)) {
      const verdict = batchJobSabotageVerdict(failed, sabotage);
      // Y ninguna otra sonda: el sabotaje rompe el trabajo, no el resto del adaptador.
      const stray = failed.filter((test) => !/_BJ\d+_/.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact) results.at(-1).caught = true;
      return;
    }
    if (isBatchSabotage(sabotage)) {
      const verdict = batchSabotageVerdict(failed, sabotage, model, 'mongodb');
      // Y ninguna otra sonda: el sabotaje rompe el lote, no el resto del adaptador.
      const stray = failed.filter((test) => !/_BA\d+_/.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}${verdict.unmeasured ? ' (no observable en este motor: BATCH_ONE_TX)' : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      return;
    }
    if (isHistorySabotage(sabotage)) {
      const verdict = historySabotageVerdict(failed, sabotage, model);
      // Y ninguna otra sonda: el sabotaje rompe el historial, no el resto del adaptador.
      const stray = failed.filter((test) => !/_HI\d+_/.test(test) && !HISTORY_ALSO[sabotage]?.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      return;
    }
    if (isLifecycleSabotage(sabotage)) {
      const verdict = lifecycleSabotageVerdict(failed, sabotage, model, { engine: 'mongodb' });
      const stray = failed.filter((test) => !/_(LC|RT|PD)\d+_/.test(test) && !LIFECYCLE_ALSO[sabotage]?.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      return;
    }
    if (isReadScopeSabotage(sabotage)) {
      const verdict = readScopeSabotageVerdict(failed, sabotage, model);
      // Y ninguna otra sonda: el sabotaje rompe la lectura acotada, no el resto del adaptador.
      const stray = failed.filter((test) => !RS_PROBE.test(test));
      step(
        `falsado: ${sabotage} en ${name} cae en exactamente sus casos`,
        ran > 0 && verdict.exact && stray.length === 0,
        `esperaba [${verdict.want.join(', ')}], cayeron [${verdict.failed.join(', ')}]${stray.length > 0 ? `; además ${stray.join(', ')}` : ''}`
      );
      if (verdict.exact && verdict.want.length > 0) results.at(-1).caught = true;
      return;
    }
    const { expect } = isTimerSabotage(sabotage) ? timerSabotageBreaks(sabotage, 'document') : SABOTAGES[sabotage];
    const { also } = SABOTAGES[sabotage];
    const expected = failed.filter((test) => expect.test(test));
    const stray = failed.filter((test) => !expect.test(test) && !(also && also.test(test)));
    // Los del cronómetro, además, en TODOS sus casos.
    if (isTimerSabotage(sabotage)) stray.push(...timerBreaksCovered(failed, sabotage, 'document').map((caseId) => `${caseId} no cayó`));
    // El de las purgas, en sus dos casos donde el sujeto las tiene.
    if (isPurgeTimerSabotage(sabotage) && purgeTimer) stray.push(...purgeTimerBreaksCovered(failed, sabotage).map((caseId) => `${caseId} no cayó`));
    // Los del drenaje, en todos sus casos donde el sujeto los tiene (inc. 8).
    if (isDrainSabotage(sabotage) && drain) stray.push(...drainBreaksCovered(failed, sabotage).map((caseId) => `${caseId} no cayó`));
    const compiled = ran > 0;
    step(
      `falsado: ${sabotage} en ${name} → ${expected.length > 0 ? `rojo en ${expected.join(', ')}` : 'ninguna sonda lo mide aquí'}`,
      compiled && stray.length === 0,
      compiled ? (stray.length > 0 ? `caen además ${stray.join(', ')}` : '') : `no compila: ${tested.output.slice(0, 2000)}`
    );
    if (expected.length > 0) results.at(-1).caught = true;
  });
  if (sabotage) {
    if (step(`el sabotaje ${sabotage} se aplica a lo emitido`, applied > 0, applied === 0 ? '¿cambió el texto emitido?' : `${applied} archivo(s)`)) {
      // Uno enmascarado entero en todos sus sujetos lo dice con su motivo en vez de pedir una sonda que no puede existir.
      if (!results.some((result) => result.caught) && results.some((result) => result.masked)) {
        step(`el sabotaje ${sabotage} está enmascarado entero en este modelo (invariantMasks: su motivo medido)`, true);
      } else step(`el sabotaje ${sabotage} lo ve al menos una sonda`, results.some((result) => result.caught));
    }
  }
} finally {
  if (keep) console.log(`\nMongoDB sigue en marcha (${runtime} exec -it ${database.name} mongosh); sujetos en ${root}`);
  else stopDatabase(runtime, database);
}

const failedSteps = results.filter((result) => !result.ok).length;
console.log(failedSteps === 0 ? `\ndoc-check: ${results.length}/${results.length} en verde.` : `\ndoc-check: ${failedSteps} paso(s) en rojo.`);
process.exitCode = failedSteps === 0 ? 0 : 1;

function runAsync(command, args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: env ? { ...process.env, ...env } : process.env });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (status) => resolve({ ok: status === 0, output }));
  });
}

async function pool(items, size, work) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

function failureLines(output) {
  return output
    .split('\n')
    .filter((line) => /^\s+\S+_test\.go:\d+:|--- FAIL|panic:/.test(line))
    .slice(0, 40)
    .join('\n');
}
