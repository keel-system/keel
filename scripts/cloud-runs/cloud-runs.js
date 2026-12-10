#!/usr/bin/env node
// Corridas de los generadores de Keel en sandboxes de la nube (Docker Sandboxes, `sbx --cloud`),
// un sandbox por generador y todos a la vez. Guía completa: CORRIDAS-EN-LA-NUBE.md (raíz del repo).
//
//   node scripts/cloud-runs/cloud-runs.js launch --design <workspace> --service <s> --tech nest,spring,dotnet,go
//        [--matrix <matrix.yaml>] [--max-parallel 4] [--size auto|micro|small|medium|large|xl] [--ttl 6h]
//        [--model <id>, default claude-sonnet-5-5] [--replace] [--stack <keel-stack.json>] [--setup-only] [--template auto|none] [--dir <carpeta>] [--verbose]
//        --matrix: el mismo diseño con varios stacks (runs: [{ tech, variant, stack }]), una corrida por entrada
//   node scripts/cloud-runs/cloud-runs.js template build  [--tech <t,…|full>] [--size <s>] [--no-warm]   guarda la toolchain como plantilla
//        (full: las cuatro toolchains y las cachés calientes, para las redes de nets.js)
//   node scripts/cloud-runs/cloud-runs.js template list
//   node scripts/cloud-runs/cloud-runs.js template remove --stale | --all | --tech <t,…> [--size <s>]
//   node scripts/cloud-runs/cloud-runs.js status <batch>
//   node scripts/cloud-runs/cloud-runs.js watch  <batch> [--every <min>]   trae, hace el triage y DETIENE cada sandbox al terminar
//                                                                          su agente, y lanza las encoladas (no tras un límite de uso)
//   node scripts/cloud-runs/cloud-runs.js resume <batch>                   tras el límite de uso: lanza las encoladas y vigila
//   node scripts/cloud-runs/cloud-runs.js fetch  <batch> [--tech <clave>]
//   node scripts/cloud-runs/cloud-runs.js triage <batch>                   rehace <lote>/TRIAGE.md con lo traído
//   node scripts/cloud-runs/cloud-runs.js stop   <batch>                   detiene (no se paga cómputo; se puede reanudar)
//   node scripts/cloud-runs/cloud-runs.js remove <batch>                   elimina los sandboxes
//
// Un LOTE (batch) es una carpeta (<dir>/<servicio>-<AAAAMMDD-HHMM>/) con batch.json, lo que se sube a
// los sandboxes y, después de `fetch`, lo que vuelve, por corrida (<clave> = <tech> o <tech>-<variante>):
// <clave>/<servicio>-<tech>/ (el proyecto, con su git), <clave>/agent.jsonl, resources.log, provision.log y
// triage.json; y TRIAGE.md, el triage del lote (matriz, audit, laterales y tokens de cada corrida).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOUD_RUNS_DIR as SCRIPT_DIR, REPO_ROOT, REMOTE_WORKSPACE, PROVISION_SCRIPT, TECHS, TOOLCHAINS, SANDBOX_SIZES,
  DEFAULT_BATCHES_DIR, TAR, parseArgs, parseKeyValues, parseToolchainVersions, templateName, toolchainVersions, safeName,
  timestamp, lastLine, sbxCloud, execInSandbox, createSandbox, uploadFiles, downloadPacked, listTemplates,
  RESOURCE_STATUS_LINES, resolveBatchDir as resolveDir, readJson, writeJson, packWorkingTree, stampedName, createBatchDir,
} from './lib/sandbox.js';
import { parse as parseYaml } from 'yaml';
import { triageRun, renderTriage } from './lib/triage.js';
import { embeddedMongoArchive, ensureEmbeddedMongoArchive, needsEmbeddedMongo } from './lib/embedded-mongo.js';

export { TECHS, SANDBOX_SIZES, parseArgs, parseKeyValues, parseToolchainVersions, templateName };

// `auto`: la corrida pasa casi todo su tiempo esperando al modelo (CPU en reposo), así que el
// tamaño lo fija el PICO DE MEMORIA (infra + compilación + suite), no la CPU. Medido: 1,5 GB en
// plena corrida de keel-nest con la infra arriba. small (4 GB) es la mitad de precio que medium; si
// `status` cuenta muertes por falta de memoria en un generador, ese generador sube a medium.
// `full` es la plantilla de las redes (nets.js): levantan varios contenedores a la vez.
export const AUTO_SIZE = { nest: 'small', spring: 'small', dotnet: 'small', go: 'small', full: 'medium' };

// Estados de un sandbox en batch.json.
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const STATE = {
  queued: 'queued', // espera hueco (--max-parallel)
  creating: 'creating',
  ready: 'ready', // preparado con --setup-only, sin agente
  running: 'running',
  setupFailed: 'setup-failed',
  finished: 'finished', // el agente terminó pero no se pudo detener
  stopped: 'stopped',
  removed: 'removed',
  unreachable: 'unreachable',
  quotaExhausted: 'quota-exhausted', // el agente paró por el límite de uso de la suscripción
};

// ---------------------------------------------------------------- funciones puras

export function sandboxName(service, tech, stamp) {
  return stampedName('keel', `${service}-${tech}`, stamp);
}

const WATCH_PID = 'watch.pid';

/**
 * Las corridas VIVAS de una sonda, a partir de la salida de `sbx --cloud ls`: sufijo HHMM del lote → sus sandboxes en
 * marcha. Un sandbox de corrida se llama `keel-<servicio>-<tech>-<variante>-<HHMM>` (`sandboxName`), con el prefijo del
 * agente delante si nació sin plantilla; uno `stopped` es una corrida terminada que se guarda para el triage, y no cuenta.
 * Puro: lo prueba cloud-runs.test.js.
 */
export function liveRunBatches(lsOutput, service) {
  // Tras el nombre de la sonda viene el generador: así `stock-reservation` no se lleva las de `stock-reservation-events`.
  const own = new RegExp(`^keel-${safeName(service)}-(spring|nest|dotnet|go)(-|$)`);
  const batches = new Map();
  for (const line of String(lsOutput).split('\n').slice(1)) {
    const columns = line.trim().split(/\s+/);
    const name = (columns[0] ?? '').replace(/^[a-z]+\//, '');
    const match = /-(\d{4})$/.exec(name);
    if (!match || !own.test(name) || !/\brunning\b/.test(line)) continue;
    if (!batches.has(match[1])) batches.set(match[1], []);
    batches.get(match[1]).push(columns[0]);
  }
  return batches;
}

/**
 * Antes de lanzar: una sola tanda viva por sonda (2026-12-09, el mismo fallo que se cerró en nets.js). Con --replace,
 * para el watch de la anterior y borra sus sandboxes en marcha; los detenidos (corridas terminadas) no se tocan.
 */
async function guardSingleRunBatch(service, batchesDir, options) {
  const live = liveRunBatches((await sbxCloud(['ls'], { quiet: true, allowFailure: true })).output, service);
  if (live.size === 0) return;
  const dirs = fs.existsSync(batchesDir) ? fs.readdirSync(batchesDir) : [];
  const describe = [...live].map(([hhmm, names]) => {
    const dir = dirs.filter((name) => name.startsWith(`${service}-`) && name.endsWith(`-${hhmm}`)).sort().at(-1);
    return { hhmm, names, dir: dir ? path.join(batchesDir, dir) : null };
  });
  if (!options.replace) {
    const list = describe.map(({ hhmm, names, dir }) => `  ${dir ? path.basename(dir) : `${service}-…-${hhmm}`}: ${names.length} sandbox(es) en marcha`).join('\n');
    throw new Error(
      `ya hay corridas de ${service} en marcha:\n${list}\n` +
        'Espera a que terminen (watch las detiene), o relanza con --replace para pararlas y borrarlas. Ojo: --replace tira lo que llevaban gastado.'
    );
  }
  for (const { names, dir } of describe) {
    const pidFile = dir ? path.join(dir, WATCH_PID) : null;
    if (pidFile && fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      try {
        process.kill(pid);
        console.log(`--replace: parado el watch de ${path.basename(dir)} (pid ${pid})`);
      } catch {
        // Ya había terminado.
      }
      fs.rmSync(pidFile, { force: true });
    }
    for (const name of names) {
      await sbxCloud(['rm', '-f', name], { quiet: true, allowFailure: true });
      console.log(`--replace: borrado ${name}`);
    }
  }
}

export function resolveSize(tech, requested = 'auto') {
  const name = requested === 'auto' ? AUTO_SIZE[tech] : requested;
  if (!SANDBOX_SIZES[name]) throw new Error(`tamaño desconocido: ${requested} (${Object.keys(SANDBOX_SIZES).join(', ')} o auto)`);
  return { name, ...SANDBOX_SIZES[name] };
}

function parseTechs(value, allowed = TECHS) {
  const techs = String(value ?? TECHS.join(',')).split(',').map((t) => t.trim()).filter(Boolean);
  for (const tech of techs) if (!allowed.includes(tech)) throw new Error(`tech desconocida: ${tech} (${allowed.join(', ')})`);
  return techs;
}

// ---------------------------------------------------------------- lote

const resolveBatchDir = (ref, batchesDir = DEFAULT_BATCHES_DIR) => resolveDir(ref, batchesDir, 'batch.json');
const readBatch = (dir) => readJson(path.join(dir, 'batch.json'));
const writeBatch = (dir, batch) => writeJson(path.join(dir, 'batch.json'), batch);

function findStackFile(options, designDir, service, tech) {
  const candidates = [
    options.stack && path.resolve(options.stack),
    path.join(designDir, 'services', `${service}-${tech}`, 'keel-stack.json'),
  ].filter(Boolean);
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) {
    throw new Error(
      `keel-${tech}: no hay stack. Pasa --stack <keel-stack.json> o deja uno en ${candidates.at(-1)}\n` +
      '  (el build de la nube no puede contestar el cuestionario)',
    );
  }
  return found;
}

/** La clave de una corrida en el lote: el generador, y la variante de stack si la hay (`go-mysql`). */
export const runKey = (tech, variant) => (variant ? `${tech}-${variant}` : tech);

/**
 * Lee una MATRIZ de stacks: el mismo diseño con varios stacks, una corrida por entrada.
 *
 *   runs:
 *     - tech: go
 *       variant: mysql                 # opcional; va en el nombre del sandbox y de la carpeta
 *       stack: stacks/go-mysql.json    # keel-stack.json de esa corrida, relativo al archivo de la matriz
 *     - tech: nest                     # sin stack: el sembrado del diseño (services/<servicio>-nest/keel-stack.json)
 */
export function parseMatrix(text, baseDir) {
  const doc = parseYaml(text);
  const runs = Array.isArray(doc?.runs) ? doc.runs : null;
  if (!runs?.length) throw new Error('la matriz no tiene `runs:` (una lista de { tech, variant?, stack? })');
  const seen = new Set();
  return runs.map((run, i) => {
    if (!TECHS.includes(run?.tech)) throw new Error(`matriz, entrada ${i + 1}: tech desconocida: ${run?.tech} (${TECHS.join(', ')})`);
    const variant = run.variant == null ? null : String(run.variant);
    if (variant != null && !/^[a-z0-9-]+$/.test(variant)) throw new Error(`matriz, entrada ${i + 1}: variant solo admite minúsculas, cifras y guiones`);
    const key = runKey(run.tech, variant);
    if (seen.has(key)) throw new Error(`matriz: la corrida ${key} está repetida (dos entradas del mismo tech necesitan variant distinta)`);
    seen.add(key);
    return { tech: run.tech, variant, key, stack: run.stack ? path.resolve(baseDir, run.stack) : null };
  });
}

// ---------------------------------------------------------------- comandos

async function launch(options) {
  const service = options.service;
  const designDir = options.design && path.resolve(options.design);
  if (!service || !designDir) throw new Error('launch necesita --design <workspace> y --service <servicio>');
  if (!fs.existsSync(path.join(designDir, 'specs', service))) throw new Error(`no existe ${path.join(designDir, 'specs', service)}`);
  const runs = options.matrix
    ? parseMatrix(fs.readFileSync(options.matrix, 'utf8'), path.dirname(path.resolve(options.matrix)))
    : parseTechs(options.tech).map((tech) => ({ tech, variant: null, key: tech, stack: null }));
  for (const run of runs) {
    run.stackFile = run.stack ?? findStackFile(options, designDir, service, run.tech);
    if (!fs.existsSync(run.stackFile)) throw new Error(`${run.key}: no existe el stack ${run.stackFile}`);
  }

  // La credencial del agente: con suscripción, `sbx --cloud secret set anthropic --oauth`.
  const secrets = await sbxCloud(['secret', 'ls'], { quiet: true });
  if (!/anthropic/.test(secrets.output)) throw new Error('no hay credencial anthropic en la nube: sbx --cloud secret set anthropic --oauth');

  await guardSingleRunBatch(service, options.dir ?? DEFAULT_BATCHES_DIR, options);
  const stamp = timestamp();
  const batchDir = createBatchDir(options.dir ?? DEFAULT_BATCHES_DIR, `${service}-${stamp}`);
  console.log(`lote: ${batchDir}`);

  // Los generadores, en el commit de HEAD: lo que no esté commiteado NO viaja.
  const uncommitted = execFileSync('git', ['-C', REPO_ROOT, 'status', '--porcelain', '--', 'packages'], { encoding: 'utf8' }).trim();
  if (uncommitted) console.log(`AVISO: hay cambios sin commitear en packages/ que no viajan:\n${uncommitted}`);
  const commit = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  execFileSync('git', ['-C', REPO_ROOT, 'bundle', 'create', path.join(batchDir, 'keel-system.bundle'), 'HEAD'], { stdio: 'ignore' });
  // El diseño, tal como está en disco (también lo no commiteado): solo lo que build necesita.
  const designParts = ['schema', `specs/${service}`, `docs/${service}`].filter((part) => fs.existsSync(path.join(designDir, part)));
  execFileSync(TAR, ['-czf', path.join(batchDir, 'design.tgz'), '-C', designDir, ...designParts]);
  fs.copyFileSync(path.join(SCRIPT_DIR, PROVISION_SCRIPT), path.join(batchDir, PROVISION_SCRIPT));
  for (const run of runs) fs.copyFileSync(run.stackFile, path.join(batchDir, `stack-${run.key}.json`));

  // keel-spring con un diseño documental: el mongod embebido de su perfil `test`, que el proxy del sandbox no deja
  // descargar. Se baja una vez al caché del host y se sube a cada sandbox que lo necesite (lib/embedded-mongo.js).
  let embeddedMongo = null;
  if (runs.some((run) => needsEmbeddedMongo(designDir, service, run.tech))) {
    const archive = embeddedMongoArchive();
    embeddedMongo = await ensureEmbeddedMongoArchive(archive);
    fs.writeFileSync(path.join(batchDir, 'embedmongo.path'), `${archive.relativePath}\n`);
    console.log(`mongod embebido de flapdoodle precargado desde ${embeddedMongo}`);
  }

  // Con plantilla, el sandbox nace con la toolchain instalada; sin ella, la instala provision-sandbox.sh.
  const useTemplates = (options.template ?? 'auto') !== 'none';
  const availableTemplates = useTemplates ? await listTemplates() : new Set();
  const versions = toolchainVersions();

  const batch = {
    service,
    design: designDir,
    commit,
    createdAt: new Date().toISOString(),
    ttl: options.ttl ?? '6h',
    // Sonnet 5.5 por defecto (decisión del usuario, 2026-12-09): sin --model, el sandbox usaría el modelo por defecto de la
    // cuenta, que puede ser Opus. Los subagentes del pipeline heredan este (`model: inherit` en su frontmatter).
    model: options.model ?? DEFAULT_MODEL,
    setupOnly: Boolean(options['setup-only']),
    // Las corridas comparten la cuota de la suscripción: 4 a la vez por defecto (decisión del usuario, 2026-12-08).
    maxParallel: Number(options['max-parallel'] ?? 4),
    embeddedMongo,
    sandboxes: {},
  };
  for (const run of runs) {
    const size = resolveSize(run.tech, options.size ?? 'auto');
    const template = templateName(run.tech, size.name, versions);
    batch.sandboxes[run.key] = {
      tech: run.tech,
      variant: run.variant,
      name: sandboxName(service, run.key, stamp),
      size: size.name,
      template: availableTemplates.has(template) ? template : null,
      embeddedMongo: Boolean(embeddedMongo) && needsEmbeddedMongo(designDir, service, run.tech),
      state: STATE.queued,
    };
  }
  writeBatch(batchDir, batch);

  const first = Object.keys(batch.sandboxes).slice(0, batch.maxParallel);
  const queued = Object.keys(batch.sandboxes).length - first.length;
  if (queued) console.log(`${first.length} a la vez; ${queued} en cola (las lanza watch cuando termina una)`);
  await Promise.all(first.map((key) => launchRun(batchDir, batch, key, options)));
  console.log(`\nSiguiente: node scripts/cloud-runs/cloud-runs.js watch ${path.basename(batchDir)}   (trae, hace el triage y detiene cada una al terminar)`);
}

// Crea el sandbox de UNA corrida, sube lo suyo y la prepara (y lanza el agente, salvo --setup-only).
async function launchRun(batchDir, batch, key, options = {}) {
  const sandbox = batch.sandboxes[key];
  const tech = sandbox.tech ?? key;
  const size = SANDBOX_SIZES[sandbox.size];
  const prefix = `[${key}] `;
  sandbox.state = STATE.creating;
  writeBatch(batchDir, batch);
  try {
    const origin = sandbox.template ? `plantilla ${sandbox.template}` : 'sin plantilla: instalará la toolchain';
    console.log(`${prefix}creando ${sandbox.name} (${sandbox.size}: ${size.cpus} CPU, ${size.memory}; ${origin})`);
    await createSandbox(sandbox.name, { size, ttl: batch.ttl, onTimeout: 'stop', template: sandbox.template });
    await uploadFiles(sandbox.name, batchDir, [
      ['keel-system.bundle', 'keel-system.bundle'],
      ['design.tgz', 'design.tgz'],
      [PROVISION_SCRIPT, PROVISION_SCRIPT],
      [`stack-${key}.json`, 'keel-stack.json'],
    ]);
    if (sandbox.embeddedMongo) {
      await uploadFiles(sandbox.name, batchDir, [['embedmongo.path', 'embedmongo.path']]);
      await uploadFiles(sandbox.name, path.dirname(batch.embeddedMongo), [[path.basename(batch.embeddedMongo), 'embedmongo-archive.tgz']]);
    }
    const flags = [`--model ${batch.model ?? DEFAULT_MODEL}`, batch.setupOnly ? '--setup-only' : ''].join(' ');
    console.log(`${prefix}preparando (toolchain, generadores, diseño, build)…`);
    await execInSandbox(sandbox.name, `cd ${REMOTE_WORKSPACE} && bash ${PROVISION_SCRIPT} ${tech} ${batch.service} ${flags}`,
      { prefix, quiet: !options.verbose });
    sandbox.state = batch.setupOnly ? STATE.ready : STATE.running;
    console.log(`${prefix}${sandbox.state}`);
  } catch (err) {
    sandbox.state = STATE.setupFailed;
    console.log(`${prefix}FALLO: ${err.message}\n${prefix}el detalle está en ${REMOTE_WORKSPACE}/provision.log (fetch) y el sandbox sigue encendido: stop o remove`);
  }
  writeBatch(batchDir, batch);
}

// El agente terminó si dejó agent.exit. El pgrep es el respaldo para uno vivo, con un patrón que NO casa consigo mismo:
// `pgrep -f 'claude -p'` encontraba el bash de esta misma comprobación (lleva el texto en su línea de órdenes), así que
// watch no veía nunca el fin y los sandboxes seguían encendidos hasta su TTL (medido el 2026-12-09: 6 h de más).
const STATUS_SCRIPT = `W=${REMOTE_WORKSPACE}
echo "alive=$( [ -f $W/agent.exit ] && echo no || (pgrep -f '[c]laude -p' >/dev/null && echo yes || echo no))"
echo "startedAt=$(cat $W/agent.start 2>/dev/null)"
echo "endedAt=$(cat $W/agent.end 2>/dev/null)"
echo "exitCode=$(cat $W/agent.exit 2>/dev/null)"
echo "events=$(wc -l < $W/agent.jsonl 2>/dev/null)"
echo "outputTokens=$(jq -s '[.[] | select(.type == "assistant") | {id: .message.id, t: (.message.usage.output_tokens // 0)}] | unique_by(.id) | map(.t) | add // 0' $W/agent.jsonl 2>/dev/null)"
${RESOURCE_STATUS_LINES}
echo "scoreTail=$(tail -n 3 $W/design/services/*/build/keel-scenarios/run.log 2>/dev/null | tr '\\n' ' ' | cut -c1-160)"`;

async function querySandbox(sandbox) {
  const result = await execInSandbox(sandbox.name, STATUS_SCRIPT, { quiet: true, allowFailure: true });
  if (result.code !== 0) return { error: lastLine(result.output) };
  return parseKeyValues(result.output);
}

function printSandboxStatus(key, sandbox, info) {
  if (info.error) return console.log(`[${key}] ${sandbox.name}: ${sandbox.state} (no responde: ${info.error})`);
  const agent = info.startedAt
    ? (info.alive === 'yes' ? `agente en marcha desde ${info.startedAt}` : `agente terminado ${info.endedAt} (salida ${info.exitCode})`)
    : 'agente sin lanzar';
  const tokens = Number(info.outputTokens) ? `; ${Math.round(Number(info.outputTokens) / 1000)} k tokens de salida` : '';
  console.log(`[${key}] ${sandbox.name} (${sandbox.size}): ${agent}; ${info.events || 0} eventos${tokens}; pico ${info.peakMemoryMb || '?'} MB; carga media ${info.averageLoad || '?'}`);
  // Un proceso muerto por falta de memoria lo puede leer el agente como un fallo del generador.
  if (Number(info.oomKills) > 0) {
    console.log(`[${key}]   ATENCIÓN: ${info.oomKills} proceso(s) muertos por falta de memoria: los fallos de esta corrida pueden no ser del generador; relánzala con --size medium`);
  }
  if (info.scoreTail) console.log(`[${key}]   ${info.scoreTail}`);
}

async function status(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.sandboxes).map(async ([key, sandbox]) => {
    if (![STATE.running, STATE.ready, STATE.creating].includes(sandbox.state)) return console.log(`[${key}] ${sandbox.name}: ${sandbox.state}`);
    printSandboxStatus(key, sandbox, await querySandbox(sandbox));
  }));
}

async function fetchResults(batchDir, batch, key) {
  const sandbox = batch.sandboxes[key];
  const project = `${batch.service}-${sandbox.tech ?? key}`;
  const logs = ['agent.jsonl', 'agent.err', 'agent.start', 'agent.end', 'agent.exit', 'resources.log', 'provision.log'];
  const packScript = `cd ${REMOTE_WORKSPACE} && LOGS=""; for f in ${logs.join(' ')}; do [ -f "$f" ] && LOGS="$LOGS $f"; done
PROJECT=""; [ -d design/services/${project} ] && PROJECT="-C design/services ${project}"
tar --exclude=node_modules --exclude=.gradle --exclude=bin --exclude=obj --exclude=dist \\
    --exclude=build/classes --exclude=build/libs --exclude=build/tmp --exclude=build/kotlin \\
    -czf /tmp/results.tgz $LOGS $PROJECT`;
  const target = path.join(batchDir, key);
  await downloadPacked(sandbox.name, packScript, target);
  console.log(`[${key}] traído a ${target}`);
  await triageBatch(batchDir);
}

// El triage de todo lo traído del lote: <lote>/<clave>/triage.json y <lote>/TRIAGE.md.
async function triageBatch(batchDir) {
  const batch = readBatch(batchDir);
  const triages = {};
  for (const [key, sandbox] of Object.entries(batch.sandboxes)) {
    const runDir = path.join(batchDir, key);
    if (!fs.existsSync(path.join(runDir, 'agent.jsonl')) && !fs.existsSync(path.join(runDir, 'provision.log'))) continue;
    triages[key] = await triageRun(runDir, `${batch.service}-${sandbox.tech ?? key}`);
    writeJson(path.join(runDir, 'triage.json'), triages[key]);
    sandbox.usage = triages[key].usage;
    if (triages[key].quota) sandbox.quota = true;
  }
  writeBatch(batchDir, batch);
  if (Object.keys(triages).length) fs.writeFileSync(path.join(batchDir, 'TRIAGE.md'), renderTriage(batch, triages));
  return triages;
}

async function fetchCommand(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  // Sin --tech solo se traen las que siguen encendidas. Leer un sandbox detenido lo vuelve a arrancar (sbx exec), y lo
  // detenido ya lo trajo watch al terminar: traerlo otra vez solo cuesta cómputo hasta el siguiente stop. Pasó el
  // 2026-12-09 con tres corridas terminadas de stock-reservation-events. Uno detenido se trae nombrándolo con --tech.
  const keys = options.tech
    ? [options.tech]
    : Object.keys(batch.sandboxes).filter((key) => {
        const state = batch.sandboxes[key].state;
        if (state === STATE.stopped || state === STATE.removed) {
          console.log(`[${key}] ${state}: no se trae (ya lo trajo watch; para traerlo igualmente, --tech ${key})`);
          return false;
        }
        return state !== STATE.queued;
      });
  for (const key of keys) {
    await fetchResults(batchDir, batch, key).catch((err) => console.log(`[${key}] no se pudo traer: ${err.message}`));
  }
}

async function changeSandboxes(options, action) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.sandboxes).map(async ([key, sandbox]) => {
    if ([STATE.removed, STATE.queued].includes(sandbox.state)) return;
    const args = action === 'stop' ? ['stop', sandbox.name] : ['rm', '--force', sandbox.name];
    const result = await sbxCloud(args, { quiet: true, allowFailure: true });
    if (result.code === 0) sandbox.state = action === 'stop' ? STATE.stopped : STATE.removed;
    console.log(`[${key}] ${sandbox.name}: ${result.code === 0 ? sandbox.state : lastLine(result.output)}`);
  }));
  writeBatch(batchDir, batch);
}

// Lo que ahorra factura: un sandbox cuyo agente terminó se trae, se hace su triage y se DETIENE en la siguiente
// pasada, en vez de seguir encendido hasta su TTL; y la cola ocupa el hueco. Si una corrida para por el límite de uso
// de la suscripción, las encoladas NO se lanzan: gastarían la cuota para parar igual.
async function watch(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const intervalMs = Number(options.every ?? 5) * 60_000;
  // Quién vigila el lote: lo que para `launch --replace` de la tanda siguiente.
  const pidFile = path.join(batchDir, WATCH_PID);
  fs.writeFileSync(pidFile, String(process.pid));
  process.on('exit', () => fs.rmSync(pidFile, { force: true }));
  for (;;) {
    let batch = readBatch(batchDir);
    const running = Object.entries(batch.sandboxes).filter(([, sandbox]) => sandbox.state === STATE.running);
    console.log(`\n${new Date().toLocaleTimeString()}`);
    for (const [key, sandbox] of running) {
      const info = await querySandbox(sandbox);
      printSandboxStatus(key, sandbox, info);
      const agentDone = info.startedAt && info.alive === 'no';
      if (info.error || agentDone) {
        // Si no se pudo traer, NO se detiene: se reintenta en la pasada siguiente. Detenido, `fetch` falla con «is
        // stopping» o no responde, y la corrida se queda sin traer (spring de notification-mailer-mongo, 2026-12-09:
        // la credencial de la nube tardó más de 10 s y watch la detuvo igual).
        if (agentDone) {
          const fetched = await fetchResults(batchDir, batch, key).then(() => true, (err) => {
            console.log(`[${key}] no se pudo traer: ${err.message}; se reintenta en la próxima pasada`);
            return false;
          });
          if (!fetched) continue;
        }
        batch = readBatch(batchDir);
        const current = batch.sandboxes[key];
        const result = await sbxCloud(['stop', current.name], { quiet: true, allowFailure: true });
        current.state = info.error ? STATE.unreachable : current.quota ? STATE.quotaExhausted : (result.code === 0 ? STATE.stopped : STATE.finished);
        console.log(`[${key}] → ${current.state}`);
        writeBatch(batchDir, batch);
      }
    }
    batch = readBatch(batchDir);
    const quotaHit = Object.values(batch.sandboxes).some((sandbox) => sandbox.quota);
    const queued = Object.keys(batch.sandboxes).filter((key) => batch.sandboxes[key].state === STATE.queued);
    if (quotaHit && queued.length) {
      console.log(`\nLÍMITE DE USO de la suscripción: las ${queued.length} corrida(s) en cola NO se lanzan (${queued.join(', ')}).`);
      console.log('Cuando se renueve la cuota: cloud-runs.js resume <lote>');
    } else {
      const busy = Object.values(batch.sandboxes).filter((sandbox) => [STATE.creating, STATE.running].includes(sandbox.state)).length;
      const launches = queued.slice(0, Math.max(0, (batch.maxParallel ?? 4) - busy));
      for (const key of launches) await launchRun(batchDir, batch, key, options);
    }
    batch = readBatch(batchDir);
    const pending = Object.values(batch.sandboxes).some((sandbox) =>
      sandbox.state === STATE.running || (!quotaHit && sandbox.state === STATE.queued));
    if (!pending) break;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  console.log(`\nLote terminado. Resultados en ${batchDir}; el triage, en ${path.join(batchDir, 'TRIAGE.md')}.`);
  console.log(`Cuando ya no los necesites: cloud-runs.js remove ${path.basename(batchDir)}`);
}

// Reanuda un lote parado por el límite de uso: olvida la marca y vuelve a vigilar, que lanza las encoladas.
async function resume(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  for (const sandbox of Object.values(batch.sandboxes)) delete sandbox.quota;
  writeBatch(batchDir, batch);
  await watch(options);
}

async function triageCommand(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const triages = await triageBatch(batchDir);
  if (!Object.keys(triages).length) return console.log('No hay ninguna corrida traída en el lote.');
  console.log(fs.readFileSync(path.join(batchDir, 'TRIAGE.md'), 'utf8'));
}

// ---------------------------------------------------------------- plantillas

// Una plantilla por toolchain y tamaño: un sandbox nuevo, solo la toolchain (provision-sandbox.sh
// --toolchain-only, que limpia las descargas), `template save` y el sandbox se borra. La de `full` (las redes de
// nets.js) además sube el árbol de trabajo y calienta las cachés (npm, Gradle, NuGet, módulos de Go e imágenes de la
// infra) ejecutando una pasada corta de cada red de tipos: en frío, typecheck-all tarda horas.
async function buildTemplates(options) {
  const techs = parseTechs(options.tech, TOOLCHAINS);
  const versions = toolchainVersions();
  const existing = await listTemplates();
  const stamp = timestamp();
  const results = await Promise.allSettled(techs.map(async (tech) => {
    const size = resolveSize(tech, options.size ?? 'auto');
    const template = templateName(tech, size.name, versions);
    const builder = `keel-template-${tech}-${stamp.slice(-4)}`;
    const prefix = `[${tech}] `;
    const startedAt = Date.now();
    const warm = tech === 'full' && !options['no-warm'];
    console.log(`${prefix}creando ${builder} para ${template}`);
    await createSandbox(builder, { size, ttl: warm ? '4h' : '2h', onTimeout: 'delete' });
    try {
      const uploads = [[PROVISION_SCRIPT, PROVISION_SCRIPT]];
      let workDir = SCRIPT_DIR;
      if (warm) {
        workDir = fs.mkdtempSync(path.join(DEFAULT_BATCHES_DIR, '..', 'template-'));
        fs.copyFileSync(path.join(SCRIPT_DIR, PROVISION_SCRIPT), path.join(workDir, PROVISION_SCRIPT));
        packWorkingTree(path.join(workDir, 'keel-system.tgz'));
        uploads.push(['keel-system.tgz', 'keel-system.tgz']);
      }
      try {
        await uploadFiles(builder, workDir, uploads);
      } finally {
        if (warm) fs.rmSync(workDir, { recursive: true, force: true });
      }
      console.log(`${prefix}instalando la toolchain${warm ? ' y calentando las cachés (largo)' : ''}…`);
      await execInSandbox(builder, `cd ${REMOTE_WORKSPACE} && bash ${PROVISION_SCRIPT} ${tech} --toolchain-only${warm ? ' --warm-caches' : ''}`,
        { prefix, quiet: !options.verbose });
      if (existing.has(template)) await sbxCloud(['template', 'rm', '--force', template], { quiet: true });
      console.log(`${prefix}guardando la plantilla (tarda varios minutos)…`);
      await sbxCloud(['template', 'save', builder, template, '--description', `Keel: toolchain ${tech}, tamaño ${size.name}`], { quiet: true });
    } finally {
      await sbxCloud(['rm', '--force', builder], { quiet: true, allowFailure: true });
    }
    console.log(`${prefix}plantilla ${template} lista en ${Math.round((Date.now() - startedAt) / 60_000)} min`);
  }));
  results.forEach((result, i) => {
    if (result.status === 'rejected') console.log(`[${techs[i]}] FALLO: ${result.reason.message}`);
  });
}

const currentTemplates = (versions) =>
  new Set(TOOLCHAINS.flatMap((tech) => Object.keys(SANDBOX_SIZES).map((size) => templateName(tech, size, versions))));

async function listTemplatesCommand() {
  const versions = toolchainVersions();
  const current = currentTemplates(versions);
  const templates = [...await listTemplates()].sort();
  if (!templates.length) return console.log('No hay plantillas de Keel. Créalas con: cloud-runs.js template build');
  for (const template of templates) console.log(`${current.has(template) ? 'vigente ' : 'obsoleta'}  ${template}`);
}

// Una plantilla obsoleta (de versiones que ya no fija provision-sandbox.sh) no la usa nadie, pero ocupa
// almacenamiento en la nube.
async function removeTemplates(options) {
  const versions = toolchainVersions();
  const current = currentTemplates(versions);
  const templates = [...await listTemplates()];
  let targets;
  if (options.all) targets = templates;
  else if (options.stale) targets = templates.filter((template) => !current.has(template));
  else if (options.tech) {
    const wanted = new Set(parseTechs(options.tech, TOOLCHAINS).map((tech) => templateName(tech, resolveSize(tech, options.size ?? 'auto').name, versions)));
    targets = templates.filter((template) => wanted.has(template));
  } else throw new Error('template remove necesita --stale, --all o --tech <t,…> [--size <s>]');
  if (!targets.length) return console.log('Nada que borrar.');
  for (const template of targets) {
    const result = await sbxCloud(['template', 'rm', '--force', template], { quiet: true, allowFailure: true });
    console.log(`${template}: ${result.code === 0 ? 'borrada' : lastLine(result.output)}`);
  }
}

async function templateCommand(options) {
  const actions = { build: buildTemplates, list: listTemplatesCommand, remove: removeTemplates };
  const action = actions[options._[1]];
  if (!action) throw new Error('uso: cloud-runs.js template build|list|remove');
  return action(options);
}

const COMMANDS = {
  launch,
  template: templateCommand,
  status,
  watch,
  fetch: fetchCommand,
  resume,
  triage: triageCommand,
  stop: (options) => changeSandboxes(options, 'stop'),
  remove: (options) => changeSandboxes(options, 'remove'),
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  const command = COMMANDS[options._[0]];
  if (!command) {
    const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1);
    const usage = lines.slice(0, lines.findIndex((line) => !line.startsWith('//')));
    console.log(usage.map((line) => line.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(options._[0] ? 2 : 0);
  }
  command(options).catch((err) => { console.error(`error: ${err.message}`); process.exit(1); });
}
