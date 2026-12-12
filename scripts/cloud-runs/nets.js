#!/usr/bin/env node
// Las redes y las pruebas de keel-system en sandboxes de la nube, una por sandbox y en paralelo: lo que en local corre
// en secuencia (typecheck-all, db-check, broker-check…) termina en lo que tarde la más lenta. No gasta tokens: solo
// cómputo. Guía: CORRIDAS-EN-LA-NUBE.md § Redes en sandboxes.
//
//   node scripts/cloud-runs/nets.js list [--group <g,…>]
//   node scripts/cloud-runs/nets.js run --group typecheck,unit,live,live:<pkg> | --nets "<paquete>:<script> [args];…"
//        [--size <tamaño para todas>] [--max-parallel 6] [--ttl 4h] [--detach] [--dir <carpeta de lotes>] [--verbose] [--replace]
//        Se niega si ya hay otra tanda en marcha (sandboxes keel-net-* vivos): dos a la vez pagan el doble y la vieja ya no
//        mide el árbol de ahora. --replace para la anterior (su proceso de watch y sus sandboxes) y lanza la nueva.
//   node scripts/cloud-runs/nets.js status <batch>
//   node scripts/cloud-runs/nets.js watch  <batch> [--every <min>]   trae cada red al terminar, BORRA su sandbox y lanza las encoladas
//   node scripts/cloud-runs/nets.js fetch  <batch> [--net <slug>]
//   node scripts/cloud-runs/nets.js merge  <batch>                   lleva al host los verdes de estado.json y las cachés
//   node scripts/cloud-runs/nets.js remove <batch>                   elimina los sandboxes que queden
//
// Lo que viaja es el ÁRBOL DE TRABAJO tal como está (también lo no commiteado: un arreglo en curso) más las cachés de
// verdes de las redes en Linux (<dir>/green-caches/, sembradas la primera vez con las del host: la de go-check lleva
// `go version`, con el sistema, y la de Windows nunca acierta en Linux), así que cada red solo comprueba lo que cambió.
// Los sandboxes nacen de la plantilla `full` de su tamaño (cloud-runs.js template build --tech full [--size large]); sin
// ella, instalan la toolchain al crearse. Un LOTE es una carpeta (<dir>/<AAAAMMDD-HHMM>/) con nets-batch.json y, por
// red, <slug>/net.log, net.exit, resources.log y setup.log.
import { embeddedMongoArchive, ensureEmbeddedMongoArchive } from './lib/embedded-mongo.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  CLOUD_RUNS_DIR, REPO_ROOT, REMOTE_WORKSPACE, DEFAULT_NET_BATCHES_DIR, parseArgs, parseKeyValues, sizeOf, safeName,
  templateName, toolchainVersions, timestamp, lastLine, mapWithLimit, sbxCloud, execInSandbox, createSandbox,
  uploadFiles, downloadPacked, listTemplates, RESOURCE_STATUS_LINES, resolveBatchDir, readJson, writeJson,
  packWorkingTree, workingTreeHash, workingTreeFiles, filesUnder, PROVISION_SCRIPT, TAR, stampedName, createBatchDir,
} from './lib/sandbox.js';
import { catalog, selectNets, netSlug, sizeFor, EXCLUDED } from './lib/net-catalog.js';

const RUNNER = 'run-net.sh';
// Las redes que arrancan el perfil `test` de keel-spring con un diseño documental: el mongod embebido de flapdoodle
// no se puede descargar en el sandbox (el proxy corta fastdl.mongodb.org), así que se sube como en las corridas
// (lib/embedded-mongo.js). Sin él, el contexto no arranca y la red sale roja sin decir nada del servidor (G148).
export const EMBEDDED_MONGO_NETS = [/^keel-spring:api-check\b/];
export const needsEmbeddedMongoNet = (id) => EMBEDDED_MONGO_NETS.some((pattern) => pattern.test(id));
const BATCH_FILE = 'nets-batch.json';
// Cada caché de verdes, con el paquete cuyas redes la escriben: solo una red de ese paquete la devuelve al almacén. Las
// demás la traen sin tocar, y con la de un lote anterior pisaban lo que acababa de guardar otro (medido el 2026-12-08).
export const GREEN_CACHE_OWNERS = {
  'node_modules/.cache/keel-go-check/fixtures.json': 'keel-go',
  'node_modules/.cache/keel-spring-compile-check/subjects.json': 'keel-spring',
};
const GREEN_CACHES = Object.keys(GREEN_CACHE_OWNERS);
const STATUS_FILE = 'docs/redes/estado.json';
const greenCacheStore = (batchesDir) => path.join(batchesDir, 'green-caches');

// Las cachés de verdes que viajan: las del almacén de los sandboxes; la que aún no esté, sembrada con la del host.
function packGreenCaches(store, tgzFile) {
  for (const cache of GREEN_CACHES) {
    const stored = path.join(store, cache);
    const host = path.join(REPO_ROOT, cache);
    if (!fs.existsSync(stored) && fs.existsSync(host)) {
      fs.mkdirSync(path.dirname(stored), { recursive: true });
      fs.copyFileSync(host, stored);
    }
  }
  const present = GREEN_CACHES.filter((cache) => fs.existsSync(path.join(store, cache)));
  if (!present.length) return false;
  execFileSync(TAR, ['-czf', tgzFile, '-C', store, ...present]);
  return true;
}

export const STATE = {
  queued: 'queued',
  creating: 'creating',
  running: 'running',
  passed: 'passed',
  failed: 'failed',
  setupFailed: 'setup-failed',
  unreachable: 'unreachable',
};
const FINAL = new Set([STATE.passed, STATE.failed, STATE.setupFailed, STATE.unreachable]);

// ---------------------------------------------------------------- funciones puras

export const netSandboxName = (slug, stamp) => stampedName('keel-net', slug, stamp);

const WATCH_PID = 'watch.pid';

/**
 * Las tandas de redes vivas en la nube, a partir de la salida de `sbx --cloud ls`: sufijo HHMM del lote → nombres de sus
 * sandboxes. Un sandbox de red se llama `keel-net-<red>-<HHMM>` (`netSandboxName`); el que nace sin plantilla lleva
 * delante el prefijo del agente (`claude/keel-net-…`). Puro: lo prueba cloud-runs.test.js.
 */
export function liveNetBatches(lsOutput) {
  const batches = new Map();
  for (const line of String(lsOutput).split('\n').slice(1)) {
    const name = line.trim().split(/\s+/)[0] ?? '';
    const match = /^(?:[a-z]+\/)?keel-net-.+-(\d{4})$/.exec(name);
    if (!match) continue;
    if (!batches.has(match[1])) batches.set(match[1], []);
    batches.get(match[1]).push(name);
  }
  return batches;
}

/**
 * Antes de lanzar: si hay otra tanda viva, se niega (2026-12-09: se lanzó una segunda tanda sin parar la primera, que ya
 * no medía el árbol de ahora, y las dos corrían a la vez). Con --replace, para el watch de la anterior y borra sus sandboxes.
 */
async function guardSingleBatch(batchesDir, options) {
  const live = liveNetBatches((await sbxCloud(['ls'], { quiet: true, allowFailure: true })).output);
  if (live.size === 0) return;
  const dirs = fs.existsSync(batchesDir) ? fs.readdirSync(batchesDir) : [];
  const describe = [...live].map(([hhmm, names]) => {
    const dir = dirs.filter((name) => name.endsWith(`-${hhmm}`)).sort().at(-1);
    return { hhmm, names, dir: dir ? path.join(batchesDir, dir) : null };
  });
  if (!options.replace) {
    const list = describe.map(({ hhmm, names, dir }) => `  ${dir ? path.basename(dir) : `…-${hhmm}`}: ${names.length} sandbox(es)`).join('\n');
    throw new Error(`ya hay una tanda de redes en marcha:\n${list}\nEspera a que termine, o relanza con --replace para pararla y borrar sus sandboxes.`);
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

const splitList = (value, separator) => (typeof value === 'string' ? value.split(separator).map((item) => item.trim()).filter(Boolean) : null);

export function minutesBetween(start, end) {
  if (!start || !end) return null;
  return Math.round((Date.parse(end) - Date.parse(start)) / 6000) / 10;
}

/**
 * Las filas de docs/redes/estado.json que un lote puede escribir en el host: las de las redes de tipos ENTERAS (sin
 * argumentos) que pasaron, sobre el commit y con el `dirty` que tenía lo que juzgan al enviar el árbol. Cada una solo si
 * lo que esa red JUZGA (`judges`) sigue en el host como se envió: si cambió, el verde es de otro código. Lo demás del
 * árbol (estas herramientas, la documentación) puede cambiar entretanto.
 */
/**
 * La fila de estado.json que escribe una red del lote. `selectNets` ya deja sin ella toda spec que no sea la orden EXACTA
 * del catálogo; los argumentos no la quitan, porque las redes de tipos de keel-dotnet y keel-go llevan `--fixtures` en su
 * propia orden (sin esto, sus verdes de la nube no llegaban nunca a estado.json, 2026-12-10).
 */
export const statusIdOf = (entry) => entry.statusId ?? null;

export function greenRows(batch, { judgesHashOf, today }) {
  const rows = {};
  const skipped = [];
  for (const entry of Object.values(batch.nets)) {
    if (!entry.statusId || entry.state !== STATE.passed) continue;
    if (!entry.judgesHash) skipped.push({ id: entry.statusId, reason: 'el lote no guardó la huella de lo que juzga' });
    else if (judgesHashOf(entry.judges) !== entry.judgesHash) skipped.push({ id: entry.statusId, reason: 'lo que juzga cambió en el host desde el envío' });
    else rows[entry.statusId] = { commit: batch.commitFull, dirty: entry.judgesDirty, date: today };
  }
  return { rows, skipped };
}

// ---------------------------------------------------------------- lote

const resolveBatch = (ref, dir = DEFAULT_NET_BATCHES_DIR) => resolveBatchDir(ref, dir, BATCH_FILE);
const readBatch = (dir) => readJson(path.join(dir, BATCH_FILE));
const writeBatch = (dir, batch) => writeJson(path.join(dir, BATCH_FILE), batch);

const git = (args) => execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8' }).trim();

// ---------------------------------------------------------------- comandos

function list(options) {
  const nets = options.group ? selectNets({ groups: splitList(options.group, ',') }) : catalog();
  let group = null;
  for (const entry of nets) {
    if (entry.group !== group) console.log(`\n${(group = entry.group)}`);
    console.log(`  ${entry.id}${entry.statusId ? '   (escribe estado.json)' : ''}`);
  }
  console.log(`\nFuera, con su motivo:`);
  for (const [id, reason] of Object.entries(EXCLUDED)) console.log(`  ${id}: ${reason}`);
}

async function launchNet(batchDir, batch, slug, options) {
  const entry = batch.nets[slug];
  const prefix = `[${slug}] `;
  entry.state = STATE.creating;
  writeBatch(batchDir, batch);
  try {
    await createSandbox(entry.sandbox, { size: sizeOf(entry.size), ttl: batch.ttl, onTimeout: 'delete', template: entry.template });
    const uploads = [['keel-system.tgz', 'keel-system.tgz'], [RUNNER, RUNNER]];
    if (batch.greenCaches) uploads.push(['green-caches.tgz', 'green-caches.tgz']);
    if (batch.embeddedMongo && needsEmbeddedMongoNet(entry.id)) uploads.push(['embedmongo-archive.tgz', 'embedmongo-archive.tgz'], ['embedmongo.path', 'embedmongo.path']);
    if (!entry.template) uploads.push([PROVISION_SCRIPT, PROVISION_SCRIPT]);
    await uploadFiles(entry.sandbox, batchDir, uploads);
    if (!entry.template) {
      console.log(`${prefix}sin plantilla ${entry.size}: instalando la toolchain`);
      await execInSandbox(entry.sandbox, `cd ${REMOTE_WORKSPACE} && bash ${PROVISION_SCRIPT} full --toolchain-only`, { prefix, quiet: !options.verbose });
    }
    const encoded = Buffer.from(entry.command.join(' ')).toString('base64');
    await execInSandbox(entry.sandbox, `cd ${REMOTE_WORKSPACE} && bash ${RUNNER} ${encoded}`, { prefix, quiet: !options.verbose });
    entry.state = STATE.running;
    console.log(`${prefix}en marcha en ${entry.sandbox}`);
  } catch (err) {
    entry.state = STATE.setupFailed;
    entry.error = lastLine(err.message);
    console.log(`${prefix}FALLO al preparar: ${entry.error} (el sandbox se borra en la siguiente pasada de watch)`);
  }
  writeBatch(batchDir, batch);
}

async function run(options) {
  const nets = selectNets({ groups: splitList(options.group, ','), specs: splitList(options.nets, ';') });
  const versions = toolchainVersions();
  const templates = await listTemplates();
  const batchesDir = options.dir ?? DEFAULT_NET_BATCHES_DIR;
  await guardSingleBatch(batchesDir, options);
  const stamp = timestamp();
  const batchDir = createBatchDir(batchesDir, stamp);
  console.log(`lote: ${batchDir}`);

  const tree = packWorkingTree(path.join(batchDir, 'keel-system.tgz'));
  fs.copyFileSync(path.join(CLOUD_RUNS_DIR, RUNNER), path.join(batchDir, RUNNER));
  fs.copyFileSync(path.join(CLOUD_RUNS_DIR, PROVISION_SCRIPT), path.join(batchDir, PROVISION_SCRIPT));
  const greenCaches = packGreenCaches(greenCacheStore(batchesDir), path.join(batchDir, 'green-caches.tgz'));
  console.log(`árbol: ${tree.files.length} archivos sobre ${tree.commit}${tree.dirty ? ' con cambios sin commitear' : ''}`);

  let embeddedMongo = false;
  if (nets.some((entry) => needsEmbeddedMongoNet(entry.id))) {
    const archive = embeddedMongoArchive();
    fs.copyFileSync(await ensureEmbeddedMongoArchive(archive), path.join(batchDir, 'embedmongo-archive.tgz'));
    fs.writeFileSync(path.join(batchDir, 'embedmongo.path'), `${archive.relativePath}\n`);
    embeddedMongo = true;
    console.log('mongod embebido de flapdoodle precargado para las redes que lo piden');
  }

  const batch = {
    embeddedMongo,
    commit: tree.commit,
    commitFull: git(['rev-parse', 'HEAD']),
    dirty: tree.dirty,
    treeHash: tree.treeHash,
    createdAt: new Date().toISOString(),
    greenCaches,
    ttl: options.ttl ?? '4h',
    maxParallel: Number(options['max-parallel'] ?? 6),
    nets: {},
  };
  for (const entry of nets) {
    const slug = netSlug(entry.id);
    // `dirty` por red, como recordGreen: si lo que juzga tenía cambios sin commitear al enviarlo.
    const judgesDirty = entry.judges ? Boolean(git(['status', '--porcelain', '--', ...entry.judges])) : null;
    const judgesHash = entry.judges ? workingTreeHash(filesUnder(entry.judges, tree.files)) : null;
    const size = options.size ? sizeOf(options.size).name : sizeFor(entry.id);
    const template = templateName('full', size, versions);
    batch.nets[slug] = {
      id: entry.id,
      command: entry.command,
      size,
      template: templates.has(template) ? template : null,
      statusId: statusIdOf(entry),
      judges: entry.judges ?? null,
      judgesDirty,
      judgesHash,
      sandbox: netSandboxName(slug, stamp),
      state: STATE.queued,
    };
  }
  writeBatch(batchDir, batch);
  console.log(`${nets.length} red(es), como mucho ${batch.maxParallel} a la vez`);
  for (const [slug, entry] of Object.entries(batch.nets)) {
    console.log(`  ${slug}: ${entry.size}, ${entry.template ?? 'sin plantilla (instala la toolchain)'}`);
  }

  const first = Object.keys(batch.nets).slice(0, batch.maxParallel);
  await Promise.all(first.map((slug) => launchNet(batchDir, batch, slug, options)));
  if (options.detach) {
    console.log(`\nSiguiente: node scripts/cloud-runs/nets.js watch ${path.basename(batchDir)}   (trae, borra y lanza las encoladas)`);
    return;
  }
  await watchBatch(batchDir, options);
}

const STATUS_SCRIPT = `W=${REMOTE_WORKSPACE}
echo "alive=$(pgrep -f '[n]et\\.command' >/dev/null && echo yes || echo no)"
echo "startedAt=$(cat $W/net.start 2>/dev/null)"
echo "endedAt=$(cat $W/net.end 2>/dev/null)"
echo "exitCode=$(cat $W/net.exit 2>/dev/null)"
${RESOURCE_STATUS_LINES}
echo "logTail=$(tail -n 2 $W/net.log 2>/dev/null | tr '\\n' ' ' | cut -c1-160)"`;

async function queryNet(entry) {
  const result = await execInSandbox(entry.sandbox, STATUS_SCRIPT, { quiet: true, allowFailure: true });
  if (result.code !== 0) return { error: lastLine(result.output) };
  return parseKeyValues(result.output);
}

function printNet(slug, entry, info = {}) {
  if (info.error) return console.log(`[${slug}] ${entry.state} (no responde: ${info.error})`);
  const minutes = entry.minutes ?? minutesBetween(info.startedAt, info.endedAt || new Date().toISOString());
  const memory = info.peakMemoryMb || entry.peakMemoryMb;
  console.log(`[${slug}] ${entry.state}${minutes != null ? `, ${minutes} min` : ''}${memory ? `, pico ${memory} MB` : ''}`);
  const oom = Number(info.oomKills ?? entry.oomKills ?? 0);
  if (oom > 0) console.log(`[${slug}]   ATENCIÓN: ${oom} proceso(s) muertos por falta de memoria: el rojo puede no ser de la red`);
  if (info.logTail && entry.state === STATE.running) console.log(`[${slug}]   ${info.logTail}`);
}

async function status(options) {
  const batchDir = resolveBatch(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.nets).map(async ([slug, entry]) => {
    printNet(slug, entry, entry.state === STATE.running ? await queryNet(entry) : {});
  }));
}

async function fetchNet(batchDir, entry, slug) {
  const caches = GREEN_CACHES.map((file) => `keel-system/${file}`).join(' ');
  const packScript = `cd ${REMOTE_WORKSPACE} && FILES=""
for f in net.log net.exit net.start net.end net.command resources.log setup.log keel-system/${STATUS_FILE} ${caches}; do [ -f "$f" ] && FILES="$FILES $f"; done
tar -czf /tmp/results.tgz $FILES`;
  await downloadPacked(entry.sandbox, packScript, path.join(batchDir, slug));
}

async function fetchCommand(options) {
  const batchDir = resolveBatch(options._[1], options.dir);
  const batch = readBatch(batchDir);
  const slugs = options.net ? [options.net] : Object.keys(batch.nets);
  await Promise.all(slugs.map((slug) => fetchNet(batchDir, batch.nets[slug], slug)
    .then(() => console.log(`[${slug}] traída a ${path.join(batchDir, slug)}`))
    .catch((err) => console.log(`[${slug}] no se pudo traer: ${err.message}`))));
}

const removeSandbox = (entry) => sbxCloud(['rm', '--force', entry.sandbox], { quiet: true, allowFailure: true });

// Una pasada: cada red terminada se trae y su sandbox se BORRA (una red no se reanuda: borrar ahorra también el
// almacenamiento), y las encoladas ocupan los huecos.
async function watchBatch(batchDir, options) {
  const intervalMs = Number(options.every ?? 2) * 60_000;
  // Quién vigila el lote: lo que para `run --replace` de la tanda siguiente.
  const pidFile = path.join(batchDir, WATCH_PID);
  fs.writeFileSync(pidFile, String(process.pid));
  process.on('exit', () => fs.rmSync(pidFile, { force: true }));
  for (;;) {
    const batch = readBatch(batchDir);
    const entries = Object.entries(batch.nets);
    console.log(`\n${new Date().toLocaleTimeString()}`);
    for (const [slug, entry] of entries.filter(([, e]) => e.state === STATE.setupFailed && !e.sandboxRemoved)) {
      await fetchNet(batchDir, entry, slug).catch(() => {});
      await removeSandbox(entry);
      entry.sandboxRemoved = true;
      writeBatch(batchDir, batch);
    }
    await Promise.all(entries.filter(([, e]) => e.state === STATE.running).map(async ([slug, entry]) => {
      const info = await queryNet(entry);
      const done = !info.error && info.startedAt && info.alive === 'no';
      if (info.error || done) {
        if (done) {
          await fetchNet(batchDir, entry, slug).catch((err) => console.log(`[${slug}] no se pudo traer: ${err.message}`));
          entry.exitCode = info.exitCode === '' ? null : Number(info.exitCode);
          entry.state = entry.exitCode === 0 ? STATE.passed : STATE.failed;
        } else entry.state = STATE.unreachable;
        Object.assign(entry, {
          minutes: minutesBetween(info.startedAt, info.endedAt),
          peakMemoryMb: Number(info.peakMemoryMb) || null,
          oomKills: Number(info.oomKills) || 0,
        });
        await removeSandbox(entry);
        entry.sandboxRemoved = true;
        writeBatch(batchDir, batch);
      }
      printNet(slug, entry, info);
    }));
    const busy = Object.values(batch.nets).filter((e) => [STATE.creating, STATE.running].includes(e.state)).length;
    const queued = Object.keys(batch.nets).filter((slug) => batch.nets[slug].state === STATE.queued);
    const launches = queued.slice(0, Math.max(0, batch.maxParallel - busy));
    await Promise.all(launches.map((slug) => launchNet(batchDir, batch, slug, options)));
    if (Object.values(batch.nets).every((e) => FINAL.has(e.state))) break;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  summarize(batchDir);
  merge(batchDir);
}

function summarize(batchDir) {
  const batch = readBatch(batchDir);
  console.log(`\nLote ${path.basename(batchDir)} (${batch.commit}${batch.dirty ? ' + cambios sin commitear' : ''}):`);
  for (const [slug, entry] of Object.entries(batch.nets)) {
    const verdict = { passed: 'OK   ', failed: 'FALLA', [STATE.setupFailed]: 'SETUP', unreachable: '¿?   ' }[entry.state] ?? entry.state;
    const extra = [entry.minutes != null && `${entry.minutes} min`, entry.peakMemoryMb && `${entry.peakMemoryMb} MB`, entry.oomKills && `${entry.oomKills} OOM`].filter(Boolean);
    console.log(`  ${verdict} ${entry.id}${extra.length ? ` (${extra.join(', ')})` : ''}`);
    if (entry.state === STATE.failed) console.log(`        ${path.join(batchDir, slug, 'net.log')}`);
  }
}

// Las cachés de verdes que trajo cada red van al almacén de los sandboxes (no al host: la de Linux no le sirve a
// Windows). Valen aunque la red saliera en rojo: cada entrada es la huella de algo que pasó en verde.
function storeGreenCaches(batchDir) {
  const batch = readBatch(batchDir);
  const store = greenCacheStore(path.dirname(batchDir));
  for (const [slug, entry] of Object.entries(batch.nets)) {
    for (const cache of GREEN_CACHES) {
      if (!entry.id.startsWith(`${GREEN_CACHE_OWNERS[cache]}:`)) continue;
      const fetched = path.join(batchDir, slug, 'keel-system', cache);
      if (!fs.existsSync(fetched)) continue;
      const stored = path.join(store, cache);
      const merged = { ...(fs.existsSync(stored) ? readJson(stored) : {}), ...readJson(fetched) };
      fs.mkdirSync(path.dirname(stored), { recursive: true });
      writeJson(stored, merged);
    }
  }
}

// Lleva al host lo que solo vale si el árbol no cambió: las filas de estado.json de las redes de tipos en verde.
function merge(batchDir) {
  storeGreenCaches(batchDir);
  const batch = readBatch(batchDir);
  const hostFiles = workingTreeFiles();
  const judgesHashOf = (judges) => workingTreeHash(filesUnder(judges, hostFiles));
  const { rows, skipped } = greenRows(batch, { judgesHashOf, today: new Date().toISOString().slice(0, 10) });
  for (const { id, reason } of skipped) console.log(`\nestado.json: ${id} no se escribe: ${reason}.`);
  if (Object.keys(rows).length) {
    const statusFile = path.join(REPO_ROOT, STATUS_FILE);
    const status = fs.existsSync(statusFile) ? readJson(statusFile) : {};
    Object.assign(status, rows);
    const sorted = Object.fromEntries(Object.keys(status).sort().map((key) => [key, status[key]]));
    writeJson(statusFile, sorted);
    console.log(`\nestado.json: ${Object.keys(rows).join(', ')} en verde sobre ${batch.commit}`);
  }
}

async function removeCommand(options) {
  const batchDir = resolveBatch(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.nets).map(async ([slug, entry]) => {
    if (entry.sandboxRemoved || entry.state === STATE.queued) return;
    const result = await removeSandbox(entry);
    entry.sandboxRemoved = result.code === 0;
    console.log(`[${slug}] ${entry.sandbox}: ${result.code === 0 ? 'borrado' : lastLine(result.output)}`);
  }));
  writeBatch(batchDir, batch);
}

const COMMANDS = {
  list: async (options) => list(options),
  run,
  status,
  watch: (options) => watchBatch(resolveBatch(options._[1], options.dir), options),
  fetch: fetchCommand,
  merge: async (options) => merge(resolveBatch(options._[1], options.dir)),
  remove: removeCommand,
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

