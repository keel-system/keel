#!/usr/bin/env node
// Recuperaciones de keel-recover en sandboxes de la nube, un legacy del banco por sandbox y sin nadie delante:
// /keel-recover-run con el piloto automático, la generación con el generador asignado y la paridad. Plan:
// PLAN-KEEL-RECOVER-FASE2.md (R4); el banco, docs/recover-bench/legacys.yaml. Guía: CORRIDAS-EN-LA-NUBE.md.
//
//   node scripts/cloud-runs/recover-runs.js launch <legacy,…|all> [--tech <t>] [--size medium] [--ttl 12h]
//        [--model <id>, default claude-sonnet-5-5] [--setup-only] [--dir <carpeta de lotes>] [--verbose]
//        --tech: otro generador que el del manifiesto (solo con un legacy)
//   node scripts/cloud-runs/recover-runs.js start  <lote> [--legacy <id>]  lanza el recorrido en los preparados con --setup-only
//   node scripts/cloud-runs/recover-runs.js status <lote>
//   node scripts/cloud-runs/recover-runs.js watch  <lote> [--every <min>]   trae, hace el triage y DETIENE cada sandbox al terminar
//   node scripts/cloud-runs/recover-runs.js fetch  <lote> [--legacy <id>]
//   node scripts/cloud-runs/recover-runs.js triage <lote>                   rehace <lote>/TRIAGE.md con lo traído
//   node scripts/cloud-runs/recover-runs.js stop | remove <lote>
//
// Un LOTE es una carpeta (<dir>/<AAAAMMDD-HHMM>/) con recover-batch.json y, por legacy, lo traído: ws/legacy/<s>/,
// ws/specs/<s>/, ws/services/<s>-<tech>/ (sin compilados), agent-<n>-<fase>.jsonl, phases.log, status.json, los logs.
// Las hojas de respuestas NO viajan: el agente no debe verlas (ni nada del banco: provision-recover.sh borra docs/,
// fixtures/ y las pruebas de keel-system). La puntuación contra la hoja es R5 y se hace aquí, en el host.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  CLOUD_RUNS_DIR, REPO_ROOT, REMOTE_WORKSPACE, PROVISION_SCRIPT, TECHS, SANDBOX_SIZES, parseArgs, parseKeyValues,
  templateName, toolchainVersions, timestamp, lastLine, sbxCloud, execInSandbox, createSandbox, uploadFiles,
  downloadPacked, listTemplates, RESOURCE_STATUS_LINES, resolveBatchDir as resolveDir, readJson, writeJson,
  stampedName, createBatchDir,
} from './lib/sandbox.js';
import { renderRecoverTriage, triageRecover } from './lib/recover-triage.js';

const RECOVER_SCRIPT = 'provision-recover.sh';
const MANIFEST = path.join(REPO_ROOT, 'docs', 'recover-bench', 'legacys.yaml');
const DEFAULT_DIR = path.join(path.dirname(path.dirname(CLOUD_RUNS_DIR)), '..', 'keel-eval', 'recover-runs');
const BATCHES_DIR = fs.existsSync('D:/') ? 'D:/keel-eval/recover-runs' : DEFAULT_DIR;
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const BATCH_FILE = 'recover-batch.json';

/** Las entradas del manifiesto pedidas (`all` o una lista separada por comas). Puro: lo prueba recover-triage.test.js. */
export function selectLegacys(manifestText, wanted, techOverride = null) {
  const doc = parseYaml(manifestText);
  const all = doc?.legacys ?? [];
  const ids = wanted === 'all' ? all.map((l) => l.id) : String(wanted ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.length) throw new Error('launch necesita los legacys: <id,…> o all');
  if (techOverride && ids.length > 1) throw new Error('--tech solo con un legacy: cada uno tiene su generador en el manifiesto');
  return ids.map((id) => {
    const entry = all.find((l) => l.id === id);
    if (!entry) throw new Error(`${id} no está en docs/recover-bench/legacys.yaml (${all.map((l) => l.id).join(', ')})`);
    const tech = techOverride ?? entry.tech ?? null;
    if (tech && !TECHS.includes(tech)) throw new Error(`${id}: generador desconocido ${tech}`);
    return { ...entry, tech };
  });
}

const resolveBatchDir = (ref, dir = BATCHES_DIR) => resolveDir(ref, dir, BATCH_FILE);
const readBatch = (dir) => readJson(path.join(dir, BATCH_FILE));
const writeBatch = (dir, batch) => writeJson(path.join(dir, BATCH_FILE), batch);

async function launch(options) {
  const legacys = selectLegacys(fs.readFileSync(MANIFEST, 'utf8'), options._[1], options.tech ?? null);
  const secrets = await sbxCloud(['secret', 'ls'], { quiet: true });
  if (!/anthropic/.test(secrets.output)) throw new Error('no hay credencial anthropic en la nube: sbx --cloud secret set anthropic --oauth');

  const stamp = timestamp();
  const batchDir = createBatchDir(options.dir ?? BATCHES_DIR, stamp);
  console.log(`lote: ${batchDir}`);
  const uncommitted = execFileSync('git', ['-C', REPO_ROOT, 'status', '--porcelain', '--', 'packages'], { encoding: 'utf8' }).trim();
  if (uncommitted) console.log(`AVISO: hay cambios sin commitear en packages/ que no viajan:\n${uncommitted}`);
  const commit = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', REPO_ROOT, 'bundle', 'create', path.join(batchDir, 'keel-system.bundle'), 'HEAD'], { stdio: 'ignore' });
  for (const script of [RECOVER_SCRIPT, PROVISION_SCRIPT]) fs.copyFileSync(path.join(CLOUD_RUNS_DIR, script), path.join(batchDir, script));

  // keel-recover necesita docker y varios contenedores a la vez (el sandbox del legacy, y después el deploy del
  // regenerado y su Keycloak): medium, desde la plantilla `full` de las redes si existe (las cuatro toolchains).
  const size = options.size ?? 'medium';
  if (!SANDBOX_SIZES[size]) throw new Error(`tamaño desconocido: ${size}`);
  const template = templateName('full', size, toolchainVersions());
  const hasTemplate = (await listTemplates()).has(template);

  const batch = { stamp, commit, createdAt: new Date().toISOString(), ttl: options.ttl ?? '12h', model: options.model ?? DEFAULT_MODEL, setupOnly: Boolean(options['setup-only']), runs: {} };
  for (const legacy of legacys) {
    fs.writeFileSync(path.join(batchDir, `legacy-${legacy.id}.json`), `${JSON.stringify(legacy, null, 2)}\n`);
    batch.runs[legacy.id] = { tech: legacy.tech, service: legacy.service, name: stampedName('keel', `recover-${legacy.id}`, stamp), size, template: hasTemplate ? template : null, state: 'creating' };
  }
  writeBatch(batchDir, batch);
  await Promise.all(legacys.map((legacy) => launchRun(batchDir, batch, legacy.id, options)));
  console.log(`\nSiguiente: node scripts/cloud-runs/recover-runs.js watch ${stamp}   (trae, hace el triage y detiene cada uno al terminar)`);
}

async function launchRun(batchDir, batch, id, options) {
  const run = batch.runs[id];
  const prefix = `[${id}] `;
  try {
    console.log(`${prefix}creando ${run.name} (${run.size}; ${run.template ? `plantilla ${run.template}` : 'sin plantilla: instalará la toolchain'})`);
    await createSandbox(run.name, { size: SANDBOX_SIZES[run.size], ttl: batch.ttl, onTimeout: 'stop', template: run.template });
    await uploadFiles(run.name, batchDir, [
      ['keel-system.bundle', 'keel-system.bundle'],
      [`legacy-${id}.json`, 'legacy.json'],
      [RECOVER_SCRIPT, RECOVER_SCRIPT],
      [PROVISION_SCRIPT, PROVISION_SCRIPT],
    ]);
    const flags = [`--model ${batch.model}`, batch.setupOnly ? '--setup-only' : ''].join(' ');
    console.log(`${prefix}preparando (toolchain, keel-system, legacy, workspace)…`);
    await execInSandbox(run.name, `cd ${REMOTE_WORKSPACE} && bash ${RECOVER_SCRIPT} ${id} ${flags}`, { prefix, quiet: !options.verbose });
    run.state = batch.setupOnly ? 'ready' : 'running';
  } catch (err) {
    run.state = 'setup-failed';
    console.log(`${prefix}FALLO: ${err.message}\n${prefix}el detalle está en ${REMOTE_WORKSPACE}/recover.log (fetch) y el sandbox sigue encendido: stop o remove`);
  }
  console.log(`${prefix}${run.state}`);
  writeBatch(batchDir, batch);
}

const STATUS_SCRIPT = `W=${REMOTE_WORKSPACE}
echo "alive=$( [ -f $W/agent.exit ] && echo no || (pgrep -f '[d]rive.sh' >/dev/null && echo yes || echo no))"
echo "startedAt=$(cat $W/agent.start 2>/dev/null)"
echo "endedAt=$(cat $W/agent.end 2>/dev/null)"
echo "phase=$(jq -r '.phase // empty' $W/status.json 2>/dev/null)"
echo "lastPass=$(tail -n 1 $W/phases.log 2>/dev/null)"
${RESOURCE_STATUS_LINES}`;

async function query(run) {
  const result = await execInSandbox(run.name, STATUS_SCRIPT, { quiet: true, allowFailure: true });
  return result.code === 0 ? parseKeyValues(result.output) : { error: lastLine(result.output) };
}

async function status(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.runs).map(async ([id, run]) => {
    if (!['running', 'ready'].includes(run.state)) return console.log(`[${id}] ${run.name}: ${run.state}`);
    const info = await query(run);
    if (info.error) return console.log(`[${id}] ${run.name}: no responde (${info.error})`);
    const oom = Number(info.oomKills) > 0 ? `; ATENCIÓN: ${info.oomKills} proceso(s) muertos por memoria` : '';
    console.log(`[${id}] ${info.alive === 'yes' ? 'en marcha' : `terminado ${info.endedAt}`}; fase ${info.phase || '?'}; ${info.lastPass || ''}; pico ${info.peakMemoryMb || '?'} MB${oom}`);
  }));
}

async function fetchRun(batchDir, batch, id) {
  const run = batch.runs[id];
  const s = run.service;
  const pack = `cd ${REMOTE_WORKSPACE} && FILES=""; for f in agent-*.jsonl agent-*.err agent.start agent.end agent.exit phases.log status.json drive.log recover.log resources.log; do [ -e "$f" ] && FILES="$FILES $f"; done
WS=""; for d in ws/legacy/${s} ws/specs/${s} ws/services; do [ -e "$d" ] && WS="$WS $d"; done
tar --exclude=node_modules --exclude=.gradle --exclude=bin --exclude=obj --exclude=dist --exclude=target --exclude='*.jar' \\
    --exclude=build/classes --exclude=build/libs --exclude=build/tmp --exclude=.git \\
    -czf /tmp/results.tgz $FILES $WS`;
  const target = path.join(batchDir, id);
  await downloadPacked(run.name, pack, target);
  console.log(`[${id}] traído a ${target}`);
}

function triage(batchDir) {
  const batch = readBatch(batchDir);
  const triages = {};
  for (const [id, run] of Object.entries(batch.runs)) {
    const dir = path.join(batchDir, id);
    if (fs.existsSync(dir)) triages[id] = triageRecover(dir, run.service);
  }
  if (Object.keys(triages).length) fs.writeFileSync(path.join(batchDir, 'TRIAGE.md'), renderRecoverTriage(batch, triages));
  return triages;
}

async function watch(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const every = Number(options.every ?? 5) * 60_000;
  for (;;) {
    const batch = readBatch(batchDir);
    const live = Object.entries(batch.runs).filter(([, run]) => run.state === 'running');
    if (!live.length) break;
    for (const [id, run] of live) {
      const info = await query(run);
      if (info.error) {
        console.log(`[${id}] no responde: ${info.error}`);
        continue;
      }
      console.log(`[${id}] ${new Date().toLocaleTimeString()} fase ${info.phase || '?'}; ${info.lastPass || ''}`);
      if (info.alive === 'yes') continue;
      await fetchRun(batchDir, batch, id).catch((err) => console.log(`[${id}] no se pudo traer: ${err.message}`));
      const stopped = await sbxCloud(['stop', run.name], { quiet: true, allowFailure: true });
      run.state = stopped.code === 0 ? 'stopped' : 'finished';
      writeBatch(batchDir, batch);
      triage(batchDir);
      console.log(`[${id}] ${run.state}; ${path.join(batchDir, 'TRIAGE.md')}`);
    }
    if (Object.values(readBatch(batchDir).runs).some((run) => run.state === 'running')) await new Promise((r) => setTimeout(r, every));
  }
  console.log(`lote terminado: ${path.join(batchDir, 'TRIAGE.md')}`);
}

async function change(options, action) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  for (const [id, run] of Object.entries(batch.runs)) {
    if (run.state === 'removed') continue;
    const result = await sbxCloud(action === 'stop' ? ['stop', run.name] : ['rm', '--force', run.name], { quiet: true, allowFailure: true });
    if (result.code === 0) run.state = action === 'stop' ? 'stopped' : 'removed';
    console.log(`[${id}] ${run.name}: ${result.code === 0 ? run.state : lastLine(result.output)}`);
  }
  writeBatch(batchDir, batch);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const command = options._[0];
  if (command === 'launch') return launch(options);
  if (command === 'status') return status(options);
  if (command === 'start') {
    const batchDir = resolveBatchDir(options._[1], options.dir);
    const batch = readBatch(batchDir);
    batch.setupOnly = false;
    for (const [id, run] of Object.entries(batch.runs)) {
      if (run.state !== 'ready' || (options.legacy && options.legacy !== id)) continue;
      // el script es idempotente: lo ya preparado (toolchain, keel-system, legacy, workspace) no se repite
      await execInSandbox(run.name, `cd ${REMOTE_WORKSPACE} && bash ${RECOVER_SCRIPT} ${id} --model ${batch.model}`, { prefix: `[${id}] `, quiet: !options.verbose });
      run.state = 'running';
      console.log(`[${id}] running`);
    }
    writeBatch(batchDir, batch);
    return undefined;
  }
  if (command === 'watch') return watch(options);
  if (command === 'triage') return console.log(Object.keys(triage(resolveBatchDir(options._[1], options.dir))).length ? 'TRIAGE.md escrito' : 'nada traído');
  if (command === 'fetch') {
    const batchDir = resolveBatchDir(options._[1], options.dir);
    const batch = readBatch(batchDir);
    for (const id of options.legacy ? [options.legacy] : Object.keys(batch.runs)) await fetchRun(batchDir, batch, id);
    triage(batchDir);
    return undefined;
  }
  if (command === 'stop' || command === 'remove') return change(options, command);
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  return undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
