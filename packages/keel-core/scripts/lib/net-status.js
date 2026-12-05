// El ESTADO DE LAS REDES opt-in: cuándo pasó en verde cada una por última vez, y sobre qué commit.
//
// Las redes que necesitan un compilador o contenedores no corren en `npm test`, y una red que nadie relanza no avisa: las
// sondas viejas tras 2.31/2.33 y el harness-check roto tres veces taparon defectos durante semanas (clase E de
// PLAN-ROBUSTEZ-GENERADORES.md). Cada red de este registro, al terminar ENTERA en verde, escribe su fila en
// `docs/redes/estado.json` con `recordGreen`; `keel-core/test/net-status.test.js` cruza ese commit con los que han tocado
// lo que la red juzga (`judges`) y cae cuando una lleva más de `STALE_AFTER` commits sin pasar sobre ellos.
//
// Una pasada parcial (`--only`, un sabotaje, un sujeto suelto) no escribe: no dice nada del corpus entero.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const STATUS_FILE = path.join(REPO_ROOT, 'docs', 'redes', 'estado.json');

/** Cuántos commits que tocan lo que una red juzga se toleran antes de exigir relanzarla. */
export const STALE_AFTER = 10;

// Lo neutral que interpreta el diseño y los sujetos compartidos los juzgan las cuatro.
const SHARED = ['packages/keel-core/src/lib/gen', 'packages/keel-core/test/helpers', 'fixtures/designs'];

/**
 * Las redes de TIPOS del corpus entero (fixtures, sujetos compartidos y matriz de formas), en el orden en que las encadena
 * `npm run typecheck-all`. Cada una dice con qué orden se lanza y qué rutas juzga.
 */
export const NETS = [
  {
    id: 'keel-spring:compile-check --subjects',
    run: ['npm', 'run', 'compile-check-subjects', '--workspace', 'packages/keel-spring'],
    judges: ['packages/keel-spring/src', ...SHARED]
  },
  {
    id: 'keel-nest:ts-check',
    run: ['npm', 'run', 'ts-check', '--workspace', 'packages/keel-nest'],
    judges: ['packages/keel-nest/src', ...SHARED]
  },
  {
    id: 'keel-dotnet:cs-check --fixtures',
    run: ['npm', 'run', 'cs-check', '--workspace', 'packages/keel-dotnet', '--', '--fixtures'],
    judges: ['packages/keel-dotnet/src', ...SHARED]
  },
  {
    id: 'keel-go:go-check --fixtures',
    run: ['npm', 'run', 'go-check', '--workspace', 'packages/keel-go', '--', '--fixtures'],
    judges: ['packages/keel-go/src', ...SHARED]
  }
];

function git(args) {
  const result = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function readStatus(file = STATUS_FILE) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Escribe la fila de una red que acaba de pasar ENTERA en verde: el commit de HEAD, si lo que juzga tenía cambios sin
 * commitear (entonces el verde es de ese árbol, que entrará en el commit siguiente) y la fecha.
 */
export function recordGreen(id, { file = STATUS_FILE, now = new Date() } = {}) {
  const net = NETS.find((candidate) => candidate.id === id);
  if (!net) throw new Error(`Red desconocida en docs/redes/estado.json: ${id}`);
  const commit = git(['rev-parse', 'HEAD']);
  if (!commit) return null;
  const dirty = Boolean(git(['status', '--porcelain', '--', ...net.judges]));
  const status = readStatus(file);
  status[id] = { commit, dirty, date: now.toISOString().slice(0, 10) };
  const sorted = Object.fromEntries(Object.keys(status).sort().map((key) => [key, status[key]]));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`(estado de las redes: ${id} en verde sobre ${commit.slice(0, 8)}${dirty ? ' con cambios sin commitear' : ''})`);
  return status[id];
}

/**
 * Cuántos commits, desde el último verde de cada red, han tocado lo que juzga. Un verde con cambios sin commitear cubre
 * el commit que los recoge, así que descuenta uno. `commits: null` cuando el commit no está en la historia (un clon
 * superficial): eso no se puede juzgar.
 */
export function netStaleness(status = readStatus()) {
  return NETS.map((net) => {
    const row = status[net.id];
    if (!row) return { id: net.id, missing: true, commits: null };
    if (git(['cat-file', '-e', `${row.commit}^{commit}`]) === null) return { id: net.id, missing: false, commits: null, row };
    const touched = git(['rev-list', '--count', `${row.commit}..HEAD`, '--', ...net.judges]);
    const commits = Math.max(0, Number(touched) - (row.dirty ? 1 : 0));
    return { id: net.id, missing: false, commits, row };
  });
}
