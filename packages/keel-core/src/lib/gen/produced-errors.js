// Los `code` de error de una operación que NO lanza el handler, porque los produce código de build: la guarda del
// agregado (G75), la ventana de restauración que aplica `restore()` del adaptador y la constraint única que traduce la
// persistencia (G79, sonda profile-directory, 2026-12-09). La nota del handler decía «Error: lanzar <code>» para todos,
// y en restoreMyCard contradecía la línea de encima («no compruebes la ventana ni la clave a mano»): dos de cuatro
// agentes duplicaron la unicidad del correo con una lectura previa, con carrera y con otro `message`. Lo mismo en los
// cuatro generadores: cada uno escribe `producedErrorNote` en lugar de su «Error: lanzar …» para estos códigos.

import { constraintErrors } from './constraint-errors.js';
import { lifecycleRoots } from './data-lifecycle.js';
import { guardedErrorCodes, guardedErrorNote } from './entity-checks.js';
import { repositoryOf } from './features.js';

/** Las raíces que escribe una operación de escritura: su entidad, las de sus transiciones, su repositorio y la que restaura. */
function writtenRoots(model, operation) {
  if ((operation.kind ?? 'command') !== 'command') return new Set();
  const byName = new Map((model.entities ?? []).map((entity) => [entity.name, entity]));
  const touched = [
    operation.targetEntity,
    ...(operation.transitions ?? []).map((transition) => transition?.entity),
    repositoryOf(model, operation)?.name,
    operation.restores
  ].filter(Boolean);
  return new Set(touched.map((name) => byName.get(name)?.aggregateRoot ?? name));
}

/**
 * Mapa code → `{ source: 'guard' | 'restore' | 'constraint', root, constraint? }` de los errores declarados en la
 * operación que produce build. Solo los que la operación declara: lo demás no sale en su nota.
 */
export function producedErrors(model, operation) {
  const declared = new Set((operation.errors ?? []).map((code) => String(code).toUpperCase()));
  const produced = new Map();
  for (const [code, root] of guardedErrorCodes(model, operation)) if (declared.has(code)) produced.set(code, { source: 'guard', root });
  const restore = lifecycleRoots(model).find((root) => root.restore?.operation === operation.name);
  if (restore && declared.has(String(restore.restore.error).toUpperCase())) {
    produced.set(String(restore.restore.error).toUpperCase(), { source: 'restore', root: restore.entity });
  }
  const roots = writtenRoots(model, operation);
  const byName = new Map((model.entities ?? []).map((entity) => [entity.name, entity]));
  for (const constraint of constraintErrors(model)) {
    const code = String(constraint.code ?? '').toUpperCase();
    const root = byName.get(constraint.entity)?.aggregateRoot ?? constraint.entity;
    if (!code || !declared.has(code) || produced.has(code) || !roots.has(root)) continue;
    produced.set(code, { source: 'constraint', root, constraint: constraint.constraint });
  }
  return produced;
}

/** La línea de la nota para un error que produce build, la misma en los cuatro (sustituye a «Error: lanzar …»). */
export function producedErrorNote({ code, http, produced }) {
  if (produced.source === 'guard') return guardedErrorNote({ code, http, root: produced.root });
  if (produced.source === 'restore') {
    return (
      `Error: ${code} (HTTP ${http}) no es del handler: lo lanza restore() del adaptador de ${produced.root} fuera de la ` +
      'ventana de restauración. No compruebes la ventana a mano.'
    );
  }
  return (
    `Error: ${code} (HTTP ${http}) lo produce la constraint ${produced.constraint} de ${produced.root} al guardar, y la ` +
    'persistencia generada lo traduce (también en la carrera). No hace falta comprobarlo antes; solo si el handler hace ' +
    'algo que la transacción no deshace antes de guardar, compruébalo con la consulta del puerto antes de ese efecto.'
  );
}
