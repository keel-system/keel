// Lo común de las herramientas que trabajan con sandboxes de la nube (Docker Sandboxes, `sbx --cloud`):
// cloud-runs.js (las corridas de los generadores) y nets.js (las redes y las pruebas). Guía: CORRIDAS-EN-LA-NUBE.md.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const CLOUD_RUNS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(CLOUD_RUNS_DIR, '..', '..');
export const REMOTE_WORKSPACE = '/home/agent/workspace';
export const PROVISION_SCRIPT = 'provision-sandbox.sh';
export const TECHS = ['nest', 'spring', 'dotnet', 'go'];
// `full`: las cuatro toolchains en un sandbox, para las redes (keel-recover necesita el SDK y el JDK a la vez).
export const TOOLCHAINS = [...TECHS, 'full'];

// Los tamaños que factura la nube (CPU, memoria). Ver «Dimensionar» en CORRIDAS-EN-LA-NUBE.md.
export const SANDBOX_SIZES = {
  micro: { cpus: 1, memory: '2g' },
  small: { cpus: 2, memory: '4g' },
  medium: { cpus: 4, memory: '8g' },
  large: { cpus: 8, memory: '16g' },
  xl: { cpus: 16, memory: '32g' },
};

const EVAL_ROOT = fs.existsSync('D:/') ? 'D:/keel-eval' : path.join(os.homedir(), 'keel-eval');
export const DEFAULT_BATCHES_DIR = path.join(EVAL_ROOT, 'cloud-runs');
export const DEFAULT_NET_BATCHES_DIR = path.join(EVAL_ROOT, 'cloud-nets');

// El tar de Windows (bsdtar) entiende rutas C:\…; el de Git Bash las tomaría por un host remoto.
export const TAR = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';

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

export function parseKeyValues(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([a-zA-Z_]+)=(.*)$/);
    if (match) values[match[1]] = match[2].trim();
  }
  return values;
}

// Un nombre de sandbox válido: minúsculas, cifras y guiones, hasta 63 caracteres.
export function safeName(raw) {
  return raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 63).replace(/-+$/, '');
}

/**
 * Un nombre de sandbox que conserva la hora del lote aunque se trunque: `<prefijo>-<cuerpo>-<HHMM>`, recortando el
 * cuerpo. Truncar el nombre entero se comía la hora, y dos lotes del mismo cuerpo chocaban.
 *
 * Y cuando hay que recortar, lleva un resumen corto del nombre ENTERO delante de la hora: dos redes del mismo lote que
 * solo difieren al final (`…-catalog-conditional-mongo` y la misma con `-sabotage-…`) quedaban con el mismo nombre. La
 * segunda no se creaba («already exists») y, al limpiarla, se borraba por nombre el sandbox de la primera, que quedaba
 * inalcanzable (medido el 2026-12-10 con el doc-check de keel-nest, dos lotes seguidos). Un nombre que cabe no cambia.
 */
export function stampedName(prefix, body, stamp) {
  const tail = `-${stamp.slice(-4)}`;
  const full = safeName(`${prefix}-${body}`);
  if (full.length + tail.length <= 63) return `${full}${tail}`;
  // El resumen sale del nombre SIN recortar: safeName ya corta a 63, y dos redes que solo difieren más allá
  // (`…-sabotage-rd-no-redispatch` y `…-sabotage-rd-any-error`) daban el mismo resumen y el mismo sandbox (2026-12-11).
  const whole = `${prefix}-${body}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const digest = `-${crypto.createHash('sha256').update(whole).digest('hex').slice(0, 6)}`;
  const head = full.slice(0, 63 - tail.length - digest.length).replace(/-+$/, '');
  return `${head}${digest}${tail}`;
}

/** Crea la carpeta de un lote nueva: si ya existe la de ese minuto, `-2`, `-3`… (dos lotes en el mismo minuto se pisaban). */
export function createBatchDir(parent, name) {
  fs.mkdirSync(parent, { recursive: true });
  for (let n = 1; ; n++) {
    const dir = path.join(parent, n === 1 ? name : `${name}-${n}`);
    try {
      fs.mkdirSync(dir);
      return dir;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

export function sizeOf(name) {
  if (!SANDBOX_SIZES[name]) throw new Error(`tamaño desconocido: ${name} (${Object.keys(SANDBOX_SIZES).join(', ')})`);
  return { name, ...SANDBOX_SIZES[name] };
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
// toolchain: si una cambia, el nombre cambia y quien la busca deja de encontrar la vieja.
export function templateName(toolchain, sizeName, versions) {
  const node = `node${versions.node.replace(/^v/, '')}`;
  const parts = {
    nest: [node],
    spring: [`jdk${versions.java}`, node],
    dotnet: [`net${versions.dotnet}`, node],
    go: [versions.go, node],
    full: [`jdk${versions.java}`, `net${versions.dotnet}`, versions.go, node],
  }[toolchain];
  if (!parts) throw new Error(`toolchain desconocida: ${toolchain}`);
  return ['keel-toolchain', toolchain, sizeName, ...parts].join('-').toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

export const toolchainVersions = () =>
  parseToolchainVersions(fs.readFileSync(path.join(CLOUD_RUNS_DIR, PROVISION_SCRIPT), 'utf8'));

export function timestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export const lastLine = (text) => text.trim().split('\n').at(-1);

// Ejecuta `worker` sobre cada elemento con, como mucho, `limit` a la vez. Devuelve lo mismo que Promise.allSettled.
export async function mapWithLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { status: 'fulfilled', value: await worker(items[index], index) }; }
      catch (reason) { results[index] = { status: 'rejected', reason }; }
    }
  });
  await Promise.all(lanes);
  return results;
}

// ---------------------------------------------------------------- procesos

export function runProcess(command, args, { cwd, quiet = false, prefix = '' } = {}) {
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

export async function sbxCloud(args, options = {}) {
  const result = await runProcess('sbx', ['--cloud', ...args], options);
  if (result.code !== 0 && !options.allowFailure) {
    throw new Error(`sbx --cloud ${args.slice(0, 2).join(' ')} falló (${result.code}):\n${result.output.trim().split('\n').slice(-5).join('\n')}`);
  }
  return result;
}

export const execInSandbox = (name, script, options) => sbxCloud(['exec', name, 'bash', '-lc', script], options);

// Desde una plantilla, la CPU, la memoria, la plataforma y el agente los pone la plantilla: sbx no
// admite combinar `--template` con ninguno de ellos.
// La creación puede agotar la espera del CLI («operation wait budget exceeded») sin dejar sandbox: pasó con las
// cuatro a la vez justo tras guardar la plantilla, y un minuto después la misma creación tardó 5 s. Se reintenta.
export async function createSandbox(name, { size, ttl, onTimeout, template }, { attempts = 3, pauseMs = 60_000 } = {}) {
  const sizing = template
    ? ['--template', template]
    : ['--cpus', String(size.cpus), '--memory', size.memory, '--platform', 'linux/amd64', 'claude'];
  for (let attempt = 1; ; attempt++) {
    const result = await sbxCloud(['create', '--name', name, '--ttl', ttl, '--on-timeout', onTimeout, ...sizing], { quiet: true, allowFailure: true });
    if (result.code === 0) return result;
    const retriable = /wait budget exceeded|timeout|temporarily unavailable/i.test(result.output);
    if (!retriable || attempt >= attempts) {
      throw new Error(`sbx --cloud create falló (${result.code}):\n${result.output.trim().split('\n').slice(-5).join('\n')}`);
    }
    // Una creación que agotó la espera puede haber dejado el sandbox a medias: se borra antes de reintentar.
    await sbxCloud(['rm', '--force', name], { quiet: true, allowFailure: true });
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}

// Sube archivos de `localDir` (por nombre relativo: `sbx cp` falla con las rutas cortas de Windows, ANTONI~1).
export async function uploadFiles(name, localDir, files) {
  for (const [local, remote] of files) {
    await sbxCloud(['cp', local, `${name}:${REMOTE_WORKSPACE}/${remote}`], { cwd: localDir, quiet: true });
  }
}

// Empaqueta en el sandbox y trae a `targetDir` lo que haga `packScript` (que deja /tmp/results.tgz).
export async function downloadPacked(name, packScript, targetDir) {
  await execInSandbox(name, packScript, { quiet: true });
  fs.mkdirSync(targetDir, { recursive: true });
  await sbxCloud(['cp', `${name}:/tmp/results.tgz`, 'results.tgz'], { cwd: targetDir, quiet: true });
  execFileSync(TAR, ['-xzf', 'results.tgz'], { cwd: targetDir });
  fs.rmSync(path.join(targetDir, 'results.tgz'));
}

export async function listTemplates() {
  const result = await sbxCloud(['template', 'ls', '--quiet'], { quiet: true, allowFailure: true });
  if (result.code !== 0) return new Set();
  return new Set(result.output.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('keel-toolchain-')));
}

// Las métricas de recursos y el recuento de muertes por memoria, comunes a las corridas y a las redes.
export const RESOURCE_STATUS_LINES = `echo "peakMemoryMb=$(awk 'm<$2{m=$2}END{print m}' $W/resources.log 2>/dev/null)"
echo "averageLoad=$(awk '{s+=$3;n++}END{if(n)printf "%.2f",s/n}' $W/resources.log 2>/dev/null)"
echo "oomKills=$(sudo dmesg 2>/dev/null | grep -ci 'killed process')"`;

// ---------------------------------------------------------------- lotes

export function resolveBatchDir(ref, batchesDir, file) {
  if (!ref) throw new Error('falta el lote (su carpeta o su nombre)');
  const candidate = fs.existsSync(ref) ? ref : path.join(batchesDir, ref);
  if (!fs.existsSync(path.join(candidate, file))) throw new Error(`no hay ${file} en ${candidate}`);
  return path.resolve(candidate);
}
export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

// ---------------------------------------------------------------- el árbol de trabajo

const git = (args, options = {}) => execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });

// Los archivos del árbol de trabajo tal como están en disco: los versionados (también modificados) y los nuevos
// no ignorados. Un arreglo en curso no está commiteado y tiene que viajar.
export function workingTreeFiles() {
  return git(['ls-files', '-co', '--exclude-standard', '-z']).split('\0').filter((file) => file && fs.existsSync(path.join(REPO_ROOT, file)));
}

// Una huella del árbol de trabajo entero (nombre + contenido de cada archivo): dice si el árbol del host sigue
// siendo el que se envió.
export function workingTreeHash(files = workingTreeFiles()) {
  const sorted = [...files].sort();
  const blobs = git(['hash-object', '--stdin-paths'], { input: sorted.join('\n') + '\n' }).trim().split('\n');
  const hash = crypto.createHash('sha256');
  sorted.forEach((file, i) => hash.update(`${file}\0${blobs[i]}\n`));
  return hash.digest('hex').slice(0, 16);
}

/** Los archivos de `files` que caen bajo alguna de las rutas `prefixes` (las `judges` de una red). */
export function filesUnder(prefixes, files) {
  return files.filter((file) => prefixes.some((prefix) => file === prefix || file.startsWith(`${prefix}/`)));
}

// Empaqueta el árbol de trabajo en `tgzFile`, más los archivos extra que existan (p. ej., las cachés de verdes de las
// redes, que van bajo node_modules/ y git ignora).
export function packWorkingTree(tgzFile, extra = []) {
  const files = workingTreeFiles();
  const extras = extra.filter((file) => fs.existsSync(path.join(REPO_ROOT, file)));
  const listFile = `${tgzFile}.files`;
  fs.writeFileSync(listFile, [...files, ...extras].join('\n') + '\n');
  try {
    execFileSync(TAR, ['-czf', tgzFile, '-C', REPO_ROOT, '-T', listFile]);
  } finally {
    fs.rmSync(listFile, { force: true });
  }
  const commit = git(['rev-parse', '--short', 'HEAD']).trim();
  const dirty = Boolean(git(['status', '--porcelain']).trim());
  return { commit, dirty, treeHash: workingTreeHash(files), files };
}
