// El catálogo de las redes que nets.js lanza en sandboxes: se DERIVA de los `package.json` de los paquetes (cada script
// `*-check` es una red en vivo, cada `test` es una suite unitaria) y de `NETS` de keel-core (las redes de tipos que
// escriben docs/redes/estado.json). Nada de esta lista se mantiene a mano, salvo las exclusiones con su motivo.
import fs from 'node:fs';
import path from 'node:path';
import { NETS } from '../../../packages/keel-core/scripts/lib/net-status.js';
import { REPO_ROOT } from './sandbox.js';

// Redes que no pueden correr en un sandbox, con su motivo.
export const EXCLUDED = {
  'keel-recover:bench-check': 'lee los legacys de ../keel-recover-lab, que no viajan con el árbol',
  'keel-recover:bench-verify': 'lee los legacys de ../keel-recover-lab, que no viajan con el árbol',
};

// Por defecto medium (4 CPU, 8 GB): las redes en vivo levantan varios contenedores a la vez (Kafka, Keycloak) y las de
// tipos compilan en paralelo. Las que no caben o sacan partido de más CPU van aparte, con lo medido. Un tamaño sin
// plantilla `full` propia instala la toolchain al crear el sandbox (más lento, con las cachés frías).
export const NET_SIZE = 'medium';
// keel-dotnet:cs-check --fixtures cabe en medium (2026-12-08: 8,3 min, pico de 5,4 GB, 828 ensamblados y 21 319 pruebas).
// La muerte por memoria que se vio antes era el tmpfs de /tmp lleno de proyectos generados (run-net.sh pone TMPDIR en
// el disco).
export const NET_SIZES = {
  // 2026-12-08: en medium, 2 fixtures a la vez (una por cada 3 GiB libres) sobre 307 variantes; con 16 GB, 4.
  'keel-go:go-check --fixtures': 'large',
};

/** El tamaño de una red: el de su entrada en NET_SIZES (también con más argumentos detrás) o NET_SIZE. */
export function sizeFor(id) {
  const key = Object.keys(NET_SIZES).find((candidate) => id === candidate || id.startsWith(`${candidate} `));
  return key ? NET_SIZES[key] : NET_SIZE;
}

const packageDirs = () => fs.readdirSync(path.join(REPO_ROOT, 'packages'))
  .filter((dir) => fs.existsSync(path.join(REPO_ROOT, 'packages', dir, 'package.json')))
  .sort();

/** Una red: su id (`<paquete>:<script>[ args]`), el grupo, la orden y, si escribe estado.json, su id de `NETS`. */
function net({ pkg, script, args = [], group, statusId = null }) {
  const id = [`${pkg}:${script}`, ...args].join(' ');
  const command = ['npm', 'run', script, '--workspace', `packages/${pkg}`, ...(args.length ? ['--', ...args] : [])];
  return { id, pkg, script, args, group, statusId, command };
}

/** Las redes de tipos de `NETS`, con el `id` de su fila en estado.json. */
function typecheckNets() {
  return NETS.map((entry) => {
    const [, , script, , workspace, , ...args] = entry.run;
    return { ...net({ pkg: path.basename(workspace), script, args, group: 'typecheck', statusId: entry.id }), judges: entry.judges };
  });
}

export function catalog(dirs = packageDirs()) {
  const nets = typecheckNets();
  const typecheckScripts = new Set(nets.map((entry) => `${entry.pkg}:${entry.script}`));
  for (const pkg of dirs) {
    const scripts = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packages', pkg, 'package.json'), 'utf8')).scripts ?? {};
    if (scripts.test) nets.push(net({ pkg, script: 'test', group: 'unit' }));
    for (const script of Object.keys(scripts).sort()) {
      if (!script.endsWith('-check') && !script.endsWith('-check-subjects')) continue;
      const key = `${pkg}:${script}`;
      if (typecheckScripts.has(key) || EXCLUDED[key]) continue;
      nets.push(net({ pkg, script, group: `live:${pkg.replace(/^keel-/, '')}` }));
    }
  }
  return nets;
}

/**
 * Elige redes: `--group typecheck,unit,live,live:go` (grupos, `live` = todos los `live:*`) o `--nets "<spec>;<spec>"`,
 * donde cada spec es `<paquete>:<script>` con sus argumentos detrás (p. ej. `keel-go:db-check --sabotage=child-order`;
 * se separan con `;` porque un argumento puede llevar comas).
 */
export function selectNets({ groups = null, specs = null } = {}, all = catalog()) {
  const selected = [];
  if (groups) {
    for (const group of groups) {
      const matches = all.filter((entry) => entry.group === group || (group === 'live' && entry.group.startsWith('live:')));
      if (!matches.length) throw new Error(`grupo sin redes: ${group} (hay: ${[...new Set(all.map((e) => e.group))].join(', ')}, live)`);
      selected.push(...matches);
    }
  }
  if (specs) {
    for (const spec of specs) {
      const [head, ...args] = spec.trim().split(/\s+/);
      const [pkg, script] = head.split(':');
      if (EXCLUDED[head]) throw new Error(`${head} no corre en un sandbox: ${EXCLUDED[head]}`);
      const known = all.find((entry) => entry.pkg === pkg && entry.script === script);
      if (!known) throw new Error(`red desconocida: ${head} (lista: nets.js list)`);
      // La spec es la orden EXACTA: `keel-dotnet:cs-check` es la pasada de referencia, no la entrada del catálogo con
      // `--fixtures`. Solo la entrada idéntica conserva su fila de estado.json; cualquier otra es parcial y no la escribe.
      const exact = all.find((entry) => entry.id === spec.trim().split(/\s+/).join(' '));
      selected.push(exact ?? { ...net({ pkg, script, args, group: known.group }), judges: known.judges });
    }
  }
  const unique = new Map(selected.map((entry) => [entry.id, entry]));
  if (!unique.size) throw new Error('no hay redes elegidas: --group <g,…> o --nets "<paquete>:<script> [args];…"');
  return [...unique.values()];
}

/** Un nombre de carpeta y de sandbox para una red. */
export function netSlug(id) {
  return id.replace(/^keel-/, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
}
