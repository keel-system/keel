#!/usr/bin/env node
// Corridas de los generadores de Keel en sandboxes de la nube (Docker Sandboxes, `sbx --cloud`),
// un sandbox por generador y todos a la vez. Guía completa: CORRIDAS-EN-LA-NUBE.md (raíz del repo).
//
//   node scripts/cloud-runs/cloud-runs.js launch --design <workspace> --service <s> --tech nest,spring,dotnet,go
//        [--size auto|micro|small|medium|large|xl] [--ttl 6h] [--model <id>] [--stack <keel-stack.json>]
//        [--setup-only] [--template auto|none] [--dir <carpeta de lotes>] [--verbose]
//   node scripts/cloud-runs/cloud-runs.js template build  [--tech <t,…>] [--size <s>]   guarda la toolchain como plantilla
//   node scripts/cloud-runs/cloud-runs.js template list
//   node scripts/cloud-runs/cloud-runs.js template remove --stale | --all | --tech <t,…> [--size <s>]
//   node scripts/cloud-runs/cloud-runs.js status <batch>
//   node scripts/cloud-runs/cloud-runs.js watch  <batch> [--every <min>]   trae y DETIENE cada sandbox al terminar su agente
//   node scripts/cloud-runs/cloud-runs.js fetch  <batch> [--tech <t>]
//   node scripts/cloud-runs/cloud-runs.js stop   <batch>                   detiene (no se paga cómputo; se puede reanudar)
//   node scripts/cloud-runs/cloud-runs.js remove <batch>                   elimina los sandboxes
//
// Un LOTE (batch) es una carpeta (<dir>/<servicio>-<AAAAMMDD-HHMM>/) con batch.json, lo que se sube a
// los sandboxes y, después de `fetch`, lo que vuelve: <tech>/<servicio>-<tech>/ (el proyecto, con su
// git) y <tech>/agent.jsonl, resources.log, provision.log.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const REMOTE_WORKSPACE = '/home/agent/workspace';
const PROVISION_SCRIPT = 'provision-sandbox.sh';
export const TECHS = ['nest', 'spring', 'dotnet', 'go'];

// Los tamaños que factura la nube (CPU, memoria). Ver «Dimensionar» en CORRIDAS-EN-LA-NUBE.md.
export const SANDBOX_SIZES = {
  micro: { cpus: 1, memory: '2g' },
  small: { cpus: 2, memory: '4g' },
  medium: { cpus: 4, memory: '8g' },
  large: { cpus: 8, memory: '16g' },
  xl: { cpus: 16, memory: '32g' },
};
// `auto`: la corrida pasa casi todo su tiempo esperando al modelo (CPU en reposo), así que el
// tamaño lo fija el PICO DE MEMORIA (infra + compilación + suite), no la CPU. Medido: 1,5 GB en
// plena corrida de keel-nest con la infra arriba. small (4 GB) es la mitad de precio que medium; si
// `status` cuenta muertes por falta de memoria en un generador, ese generador sube a medium.
export const AUTO_SIZE = { nest: 'small', spring: 'small', dotnet: 'small', go: 'small' };

// Estados de un sandbox en batch.json.
const STATE = {
  creating: 'creating',
  ready: 'ready', // preparado con --setup-only, sin agente
  running: 'running',
  setupFailed: 'setup-failed',
  finished: 'finished', // el agente terminó pero no se pudo detener
  stopped: 'stopped',
  removed: 'removed',
  unreachable: 'unreachable',
};

const DEFAULT_BATCHES_DIR = fs.existsSync('D:/') ? 'D:/keel-eval/cloud-runs' : path.join(os.homedir(), 'keel-eval', 'cloud-runs');

// ---------------------------------------------------------------- funciones puras

export function parseArgs(argv) {
  const options = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { options._.push(arg); continue; }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) options[key] = true;
    else { options[key] = next; i++; }
  }
  return options;
}

export function sandboxName(service, tech, stamp) {
  const raw = `keel-${service}-${tech}-${stamp.slice(-4)}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return raw.slice(0, 63).replace(/-+$/, '');
}

export function resolveSize(tech, requested = 'auto') {
  const name = requested === 'auto' ? AUTO_SIZE[tech] : requested;
  if (!SANDBOX_SIZES[name]) throw new Error(`tamaño desconocido: ${requested} (${Object.keys(SANDBOX_SIZES).join(', ')} o auto)`);
  return { name, ...SANDBOX_SIZES[name] };
}

export function parseKeyValues(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([a-zA-Z_]+)=(.*)$/);
    if (match) values[match[1]] = match[2].trim();
  }
  return values;
}

// Las versiones de las toolchains, leídas de provision-sandbox.sh (su única fuente).
export function parseToolchainVersions(scriptText) {
  const read = (key) => {
    const match = scriptText.match(new RegExp(`^${key}=(\\S+)`, 'm'));
    if (!match) throw new Error(`${PROVISION_SCRIPT} no define ${key}`);
    return match[1];
  };
  return { node: read('NODE_VERSION'), java: read('JAVA_MAJOR'), dotnet: read('DOTNET_CHANNEL'), go: read('GO_VERSION') };
}

// El nombre de la plantilla lleva el tamaño (la plantilla fija CPU y memoria) y las versiones de su
// toolchain: si una cambia, el nombre cambia y `launch` deja de encontrar la vieja.
export function templateName(tech, sizeName, versions) {
  const node = `node${versions.node.replace(/^v/, '')}`;
  const toolchain = {
    nest: [node],
    spring: [`jdk${versions.java}`, node],
    dotnet: [`net${versions.dotnet}`, node],
    go: [versions.go, node],
  }[tech];
  if (!toolchain) throw new Error(`tech desconocida: ${tech}`);
  return ['keel-toolchain', tech, sizeName, ...toolchain].join('-').toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

const toolchainVersions = () => parseToolchainVersions(fs.readFileSync(path.join(SCRIPT_DIR, PROVISION_SCRIPT), 'utf8'));

function parseTechs(value) {
  const techs = String(value ?? TECHS.join(',')).split(',').map((t) => t.trim()).filter(Boolean);
  for (const tech of techs) if (!TECHS.includes(tech)) throw new Error(`tech desconocida: ${tech} (${TECHS.join(', ')})`);
  return techs;
}

function timestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

// ---------------------------------------------------------------- procesos

function runProcess(command, args, { cwd, quiet = false, prefix = '' } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, windowsHide: true });
    let output = '';
    const onData = (chunk) => {
      const text = chunk.toString();
      output += text;
      if (!quiet) for (const line of text.split(/\r?\n/)) if (line.trim()) process.stdout.write(`${prefix}${line}\n`);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => resolve({ code: 127, output: String(err) }));
    child.on('close', (code) => resolve({ code, output }));
  });
}

const lastLine = (text) => text.trim().split('\n').at(-1);

async function sbxCloud(args, options = {}) {
  const result = await runProcess('sbx', ['--cloud', ...args], options);
  if (result.code !== 0 && !options.allowFailure) {
    throw new Error(`sbx --cloud ${args.slice(0, 2).join(' ')} falló (${result.code}):\n${result.output.trim().split('\n').slice(-5).join('\n')}`);
  }
  return result;
}

const execInSandbox = (name, script, options) => sbxCloud(['exec', name, 'bash', '-lc', script], options);

// Desde una plantilla, la CPU, la memoria, la plataforma y el agente los pone la plantilla: sbx no
// admite combinar `--template` con ninguno de ellos.
function createSandbox(name, { size, ttl, onTimeout, template }) {
  const sizing = template
    ? ['--template', template]
    : ['--cpus', String(size.cpus), '--memory', size.memory, '--platform', 'linux/amd64', 'claude'];
  return sbxCloud(['create', '--name', name, '--ttl', ttl, '--on-timeout', onTimeout, ...sizing], { quiet: true });
}

async function listTemplates() {
  const result = await sbxCloud(['template', 'ls', '--quiet'], { quiet: true, allowFailure: true });
  if (result.code !== 0) return new Set();
  return new Set(result.output.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('keel-toolchain-')));
}

// El tar de Windows (bsdtar) entiende rutas C:\…; el de Git Bash las tomaría por un host remoto.
const TAR = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';

// ---------------------------------------------------------------- lote

function resolveBatchDir(ref, batchesDir = DEFAULT_BATCHES_DIR) {
  if (!ref) throw new Error('falta el lote (su carpeta o su nombre)');
  const candidate = fs.existsSync(ref) ? ref : path.join(batchesDir, ref);
  if (!fs.existsSync(path.join(candidate, 'batch.json'))) throw new Error(`no hay batch.json en ${candidate}`);
  return path.resolve(candidate);
}
const readBatch = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'batch.json'), 'utf8'));
const writeBatch = (dir, batch) => fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify(batch, null, 2) + '\n');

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

// ---------------------------------------------------------------- comandos

async function launch(options) {
  const service = options.service;
  const designDir = options.design && path.resolve(options.design);
  if (!service || !designDir) throw new Error('launch necesita --design <workspace> y --service <servicio>');
  if (!fs.existsSync(path.join(designDir, 'specs', service))) throw new Error(`no existe ${path.join(designDir, 'specs', service)}`);
  const techs = parseTechs(options.tech);
  const ttl = options.ttl ?? '6h';
  const stackFiles = Object.fromEntries(techs.map((tech) => [tech, findStackFile(options, designDir, service, tech)]));

  // La credencial del agente: con suscripción, `sbx --cloud secret set anthropic --oauth`.
  const secrets = await sbxCloud(['secret', 'ls'], { quiet: true });
  if (!/anthropic/.test(secrets.output)) throw new Error('no hay credencial anthropic en la nube: sbx --cloud secret set anthropic --oauth');

  const stamp = timestamp();
  const batchDir = path.join(options.dir ?? DEFAULT_BATCHES_DIR, `${service}-${stamp}`);
  fs.mkdirSync(batchDir, { recursive: true });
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
  for (const tech of techs) fs.copyFileSync(stackFiles[tech], path.join(batchDir, `stack-${tech}.json`));

  // Con plantilla, el sandbox nace con la toolchain instalada; sin ella, la instala provision-sandbox.sh.
  const useTemplates = (options.template ?? 'auto') !== 'none';
  const availableTemplates = useTemplates ? await listTemplates() : new Set();
  const versions = toolchainVersions();

  const batch = { service, design: designDir, commit, createdAt: new Date().toISOString(), ttl, sandboxes: {} };
  for (const tech of techs) {
    const size = resolveSize(tech, options.size ?? 'auto');
    const template = templateName(tech, size.name, versions);
    batch.sandboxes[tech] = {
      name: sandboxName(service, tech, stamp),
      size: size.name,
      template: availableTemplates.has(template) ? template : null,
      state: STATE.creating,
    };
  }
  writeBatch(batchDir, batch);

  // Un sandbox por generador, todos a la vez.
  const results = await Promise.allSettled(techs.map(async (tech) => {
    const sandbox = batch.sandboxes[tech];
    const size = SANDBOX_SIZES[sandbox.size];
    const prefix = `[${tech}] `;
    const origin = sandbox.template ? `plantilla ${sandbox.template}` : 'sin plantilla: instalará la toolchain';
    console.log(`${prefix}creando ${sandbox.name} (${sandbox.size}: ${size.cpus} CPU, ${size.memory}; ${origin})`);
    await createSandbox(sandbox.name, { size, ttl, onTimeout: 'stop', template: sandbox.template });
    const uploads = [
      ['keel-system.bundle', 'keel-system.bundle'],
      ['design.tgz', 'design.tgz'],
      [PROVISION_SCRIPT, PROVISION_SCRIPT],
      [`stack-${tech}.json`, 'keel-stack.json'],
    ];
    for (const [local, remote] of uploads) {
      await sbxCloud(['cp', local, `${sandbox.name}:${REMOTE_WORKSPACE}/${remote}`], { cwd: batchDir, quiet: true });
    }
    const flags = [options.model ? `--model ${options.model}` : '', options['setup-only'] ? '--setup-only' : ''].join(' ');
    console.log(`${prefix}preparando (toolchain, generadores, diseño, build)…`);
    await execInSandbox(sandbox.name, `cd ${REMOTE_WORKSPACE} && bash ${PROVISION_SCRIPT} ${tech} ${service} ${flags}`,
      { prefix, quiet: !options.verbose });
    sandbox.state = options['setup-only'] ? STATE.ready : STATE.running;
    console.log(`${prefix}${sandbox.state}`);
  }));
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      const tech = techs[i];
      batch.sandboxes[tech].state = STATE.setupFailed;
      console.log(`[${tech}] FALLO: ${result.reason.message}\n[${tech}] el detalle está en ${REMOTE_WORKSPACE}/provision.log (fetch) y el sandbox sigue encendido: stop o remove`);
    }
  });
  writeBatch(batchDir, batch);
  console.log(`\nSiguiente: node scripts/cloud-runs/cloud-runs.js watch ${path.basename(batchDir)}   (trae y detiene cada uno al terminar)`);
}

const STATUS_SCRIPT = `W=${REMOTE_WORKSPACE}
echo "alive=$(pgrep -f 'claude -p' >/dev/null && echo yes || echo no)"
echo "startedAt=$(cat $W/agent.start 2>/dev/null)"
echo "endedAt=$(cat $W/agent.end 2>/dev/null)"
echo "exitCode=$(cat $W/agent.exit 2>/dev/null)"
echo "events=$(wc -l < $W/agent.jsonl 2>/dev/null)"
echo "peakMemoryMb=$(awk 'm<$2{m=$2}END{print m}' $W/resources.log 2>/dev/null)"
echo "averageLoad=$(awk '{s+=$3;n++}END{if(n)printf "%.2f",s/n}' $W/resources.log 2>/dev/null)"
echo "oomKills=$(sudo dmesg 2>/dev/null | grep -ci 'killed process')"
echo "scoreTail=$(tail -n 3 $W/design/services/*/build/keel-scenarios/run.log 2>/dev/null | tr '\\n' ' ' | cut -c1-160)"`;

async function querySandbox(sandbox) {
  const result = await execInSandbox(sandbox.name, STATUS_SCRIPT, { quiet: true, allowFailure: true });
  if (result.code !== 0) return { error: lastLine(result.output) };
  return parseKeyValues(result.output);
}

function printSandboxStatus(tech, sandbox, info) {
  if (info.error) return console.log(`[${tech}] ${sandbox.name}: ${sandbox.state} (no responde: ${info.error})`);
  const agent = info.startedAt
    ? (info.alive === 'yes' ? `agente en marcha desde ${info.startedAt}` : `agente terminado ${info.endedAt} (salida ${info.exitCode})`)
    : 'agente sin lanzar';
  console.log(`[${tech}] ${sandbox.name} (${sandbox.size}): ${agent}; ${info.events || 0} eventos; pico ${info.peakMemoryMb || '?'} MB; carga media ${info.averageLoad || '?'}`);
  // Un proceso muerto por falta de memoria lo puede leer el agente como un fallo del generador.
  if (Number(info.oomKills) > 0) {
    console.log(`[${tech}]   ATENCIÓN: ${info.oomKills} proceso(s) muertos por falta de memoria: los fallos de esta corrida pueden no ser del generador; relánzala con --size medium`);
  }
  if (info.scoreTail) console.log(`[${tech}]   ${info.scoreTail}`);
}

async function status(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.sandboxes).map(async ([tech, sandbox]) => {
    if ([STATE.stopped, STATE.removed].includes(sandbox.state)) return console.log(`[${tech}] ${sandbox.name}: ${sandbox.state}`);
    printSandboxStatus(tech, sandbox, await querySandbox(sandbox));
  }));
}

async function fetchResults(batchDir, batch, tech) {
  const sandbox = batch.sandboxes[tech];
  const project = `${batch.service}-${tech}`;
  const logs = ['agent.jsonl', 'agent.err', 'agent.start', 'agent.end', 'agent.exit', 'resources.log', 'provision.log'];
  const packScript = `cd ${REMOTE_WORKSPACE} && LOGS=""; for f in ${logs.join(' ')}; do [ -f "$f" ] && LOGS="$LOGS $f"; done
PROJECT=""; [ -d design/services/${project} ] && PROJECT="-C design/services ${project}"
tar --exclude=node_modules --exclude=.gradle --exclude=bin --exclude=obj --exclude=dist \\
    --exclude=build/classes --exclude=build/libs --exclude=build/tmp --exclude=build/kotlin \\
    -czf /tmp/results.tgz $LOGS $PROJECT`;
  await execInSandbox(sandbox.name, packScript, { quiet: true });
  const target = path.join(batchDir, tech);
  fs.mkdirSync(target, { recursive: true });
  await sbxCloud(['cp', `${sandbox.name}:/tmp/results.tgz`, 'results.tgz'], { cwd: target, quiet: true });
  execFileSync(TAR, ['-xzf', 'results.tgz'], { cwd: target });
  fs.rmSync(path.join(target, 'results.tgz'));
  console.log(`[${tech}] traído a ${target}`);
}

async function fetchCommand(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  const techs = options.tech ? [options.tech] : Object.keys(batch.sandboxes);
  await Promise.all(techs.map((tech) =>
    fetchResults(batchDir, batch, tech).catch((err) => console.log(`[${tech}] no se pudo traer: ${err.message}`))));
}

async function changeSandboxes(options, action) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const batch = readBatch(batchDir);
  await Promise.all(Object.entries(batch.sandboxes).map(async ([tech, sandbox]) => {
    if (sandbox.state === STATE.removed) return;
    const args = action === 'stop' ? ['stop', sandbox.name] : ['rm', '--force', sandbox.name];
    const result = await sbxCloud(args, { quiet: true, allowFailure: true });
    if (result.code === 0) sandbox.state = action === 'stop' ? STATE.stopped : STATE.removed;
    console.log(`[${tech}] ${sandbox.name}: ${result.code === 0 ? sandbox.state : lastLine(result.output)}`);
  }));
  writeBatch(batchDir, batch);
}

// Lo que ahorra factura: un sandbox cuyo agente terminó se trae y se DETIENE en la siguiente pasada,
// en vez de seguir encendido hasta su TTL.
async function watch(options) {
  const batchDir = resolveBatchDir(options._[1], options.dir);
  const intervalMs = Number(options.every ?? 5) * 60_000;
  for (;;) {
    const batch = readBatch(batchDir);
    const running = Object.entries(batch.sandboxes).filter(([, sandbox]) => sandbox.state === STATE.running);
    if (!running.length) break;
    console.log(`\n${new Date().toLocaleTimeString()}`);
    for (const [tech, sandbox] of running) {
      const info = await querySandbox(sandbox);
      printSandboxStatus(tech, sandbox, info);
      const agentDone = info.startedAt && info.alive === 'no';
      if (info.error || agentDone) {
        if (agentDone) await fetchResults(batchDir, batch, tech).catch((err) => console.log(`[${tech}] no se pudo traer: ${err.message}`));
        const result = await sbxCloud(['stop', sandbox.name], { quiet: true, allowFailure: true });
        sandbox.state = info.error ? STATE.unreachable : (result.code === 0 ? STATE.stopped : STATE.finished);
        console.log(`[${tech}] → ${sandbox.state}`);
        writeBatch(batchDir, batch);
      }
    }
    if (Object.values(batch.sandboxes).some((sandbox) => sandbox.state === STATE.running)) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  console.log(`\nLote terminado. Resultados en ${batchDir}. Cuando ya no los necesites: cloud-runs.js remove ${path.basename(batchDir)}`);
}

// ---------------------------------------------------------------- plantillas

// Una plantilla por generador y tamaño: un sandbox nuevo, solo la toolchain (provision-sandbox.sh
// --toolchain-only, que limpia credenciales y descargas), `template save` y el sandbox se borra.
async function buildTemplates(options) {
  const techs = parseTechs(options.tech);
  const versions = toolchainVersions();
  const existing = await listTemplates();
  const stamp = timestamp();
  const results = await Promise.allSettled(techs.map(async (tech) => {
    const size = resolveSize(tech, options.size ?? 'auto');
    const template = templateName(tech, size.name, versions);
    const builder = `keel-template-${tech}-${stamp.slice(-4)}`;
    const prefix = `[${tech}] `;
    const startedAt = Date.now();
    console.log(`${prefix}creando ${builder} para ${template}`);
    await createSandbox(builder, { size, ttl: '2h', onTimeout: 'delete' });
    try {
      await sbxCloud(['cp', PROVISION_SCRIPT, `${builder}:${REMOTE_WORKSPACE}/${PROVISION_SCRIPT}`], { cwd: SCRIPT_DIR, quiet: true });
      console.log(`${prefix}instalando la toolchain…`);
      await execInSandbox(builder, `cd ${REMOTE_WORKSPACE} && bash ${PROVISION_SCRIPT} ${tech} --toolchain-only`, { prefix, quiet: !options.verbose });
      if (existing.has(template)) await sbxCloud(['template', 'rm', '--force', template], { quiet: true });
      console.log(`${prefix}guardando la plantilla (tarda varios minutos)…`);
      await sbxCloud(['template', 'save', builder, template, '--description', `Keel: toolchain de keel-${tech}, tamaño ${size.name}`], { quiet: true });
    } finally {
      await sbxCloud(['rm', '--force', builder], { quiet: true, allowFailure: true });
    }
    console.log(`${prefix}plantilla ${template} lista en ${Math.round((Date.now() - startedAt) / 60_000)} min`);
  }));
  results.forEach((result, i) => {
    if (result.status === 'rejected') console.log(`[${techs[i]}] FALLO: ${result.reason.message}`);
  });
}

async function listTemplatesCommand() {
  const versions = toolchainVersions();
  const current = new Set(TECHS.flatMap((tech) => Object.keys(SANDBOX_SIZES).map((size) => templateName(tech, size, versions))));
  const templates = [...await listTemplates()].sort();
  if (!templates.length) return console.log('No hay plantillas de Keel. Créalas con: cloud-runs.js template build');
  for (const template of templates) console.log(`${current.has(template) ? 'vigente ' : 'obsoleta'}  ${template}`);
}

// Una plantilla obsoleta (de versiones que ya no fija provision-sandbox.sh) no la usa nadie, pero ocupa
// almacenamiento en la nube.
async function removeTemplates(options) {
  const versions = toolchainVersions();
  const current = new Set(TECHS.flatMap((tech) => Object.keys(SANDBOX_SIZES).map((size) => templateName(tech, size, versions))));
  const templates = [...await listTemplates()];
  let targets;
  if (options.all) targets = templates;
  else if (options.stale) targets = templates.filter((template) => !current.has(template));
  else if (options.tech) {
    const wanted = new Set(parseTechs(options.tech).map((tech) => templateName(tech, resolveSize(tech, options.size ?? 'auto').name, versions)));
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
