// La PÁGINA de las hijas de una raíz (G60, corridas notifications-spring del 2026-12-05 y del 2026-12-07). Neutral: la
// comparten los cuatro generadores.
//
// Una query paginada cuya salida es una entidad HIJA del agregado (`listTemplateVersions`: `output: { entity:
// EmailTemplateVersion, paginated, sort }`) no tenía buscador de build: los buscadores de 2.22 y 2.32 son de raíces. Las dos
// corridas la escribieron a mano, de dos formas, y la segunda cambió el constructor del adaptador de la raíz. Ahora el puerto
// de la raíz gana `list<Relación>(<raíz>Id, pageable)`: las hijas de esa raíz, con el orden de la página (el del diseño si el
// cliente no pide otro) y el desempate por id, y el total para la página.
//
// Alcance (el A de la decisión del 2026-12-07): sin filtros. Una query con un campo `filter` o `search` (la agenda de una sala
// de room-bookings) sigue siendo trabajo del agente: los filtros sobre una hija son otro incremento.

import { deadlineOwner } from './deadlines.js';
import { translatableSort } from './pagination.js';
import { documentShape, sortablePaths } from './document.js';

const capital = (name) => `${name[0].toUpperCase()}${name.slice(1)}`;
const operations = (model) => (model.services ?? []).flatMap((service) => service.operations ?? []);

/**
 * La página de hijas que sirve a una operación, o null: `{ owner: { root, child, relation }, method }`. Una query paginada
 * cuya salida es una hija persistida del agregado, y ningún campo de su entrada filtra ni busca.
 */
export function childPageOf(model, operation) {
  if (operation?.kind !== 'query' || !operation.paginated) return null;
  const child = (model.entities ?? []).find((entity) => entity.name === operation.responseDto?.entity);
  if (!child || child.isAggregateRoot || child.persisted === false) return null;
  const inputs = [...(operation.pathParams ?? []), ...(operation.bodyFields ?? [])];
  if (inputs.some((input) => input.filter || input.search)) return null;
  // Una hija HOJA: con hijas propias, la página tendría que cargar también sus nietas, y eso es otra forma.
  if ((child.relations ?? []).some((relation) => relation.internal && relation.cardinality === 'one-to-many')) return null;
  const owner = deadlineOwner(model, child);
  if (!owner?.child) return null;
  return Object.freeze({ owner, method: `list${capital(owner.relation.name)}` });
}

/**
 * Las páginas de hijas que lleva el puerto de una raíz, una por hija: `{ owner, method, sort, operations }`. `sort` es el
 * orden por defecto de la primera operación que la usa (el del diseño, que la página aplica si el cliente no pide otro).
 */
export function childPages(model, rootName) {
  const byChild = new Map();
  for (const operation of operations(model)) {
    const page = childPageOf(model, operation);
    if (!page || page.owner.root.name !== rootName) continue;
    const entry = byChild.get(page.owner.child.name) ?? { ...page, sort: translatableSort(operation), operations: [] };
    entry.operations.push(operation.name);
    byChild.set(page.owner.child.name, entry);
  }
  return [...byChild.values()];
}

/**
 * Dónde viven las hijas en el DOCUMENTO de la raíz: `array`, la ruta del array dentro de la raíz, y `sortPaths`, cada
 * propiedad por la que se puede ordenar con su ruta dentro de la hija (`[[propiedad, ruta]]`; el id es `_id`). Con ellas la
 * página documental es una agregación (`$match` de la raíz, `$unwind` del array, `$replaceRoot`, orden, salto y límite) que
 * no adivina ningún nombre.
 */
export function childPageDocument(model, page) {
  const entry = documentShape(model, page.owner.root).find((member) => member.relation?.name === page.owner.relation.name);
  return Object.freeze({ array: entry?.name ?? page.owner.relation.name, sortPaths: sortablePaths(model, page.owner.child) });
}

/**
 * La nota del handler de la operación que lista la página. `call` es cómo nombra el generador la llamada al puerto
 * (`emailTemplateRepository.listVersions(id, pageable)`).
 */
export function childPageNote(page, call) {
  const { root, child } = page.owner;
  return (
    `Las ${child.name} de un ${root.name} salen de ${call}, que build ya generó: la página con el orden que pida el cliente ` +
    `(o el del diseño) y el desempate por id, y el total. Carga antes el ${root.name} (el 404 del diseño, si no existe) y pide ` +
    `la página con su id; no cargues el agregado entero para paginar en memoria.`
  );
}

/**
 * Los casos que ejecutan las redes de los cuatro: sobre una raíz con hijas y otra raíz con las suyas. `CL-1` la página
 * trae solo las hijas de su raíz, `CL-2` en el orden del diseño con el desempate por id, `CL-3` el total y el número de
 * páginas cuentan solo las suyas, `CL-4` una raíz sin hijas da la página vacía, y `CL-5`, si la hija tiene listas, que cada
 * hija las trae.
 */
export const CHILD_PAGE_CASES = Object.freeze([
  { id: 'CL-1', what: 'la página trae solo las hijas de su raíz' },
  { id: 'CL-2', what: 'en el orden del diseño, con el desempate por id' },
  { id: 'CL-3', what: 'el total cuenta solo las hijas de su raíz' },
  { id: 'CL-4', what: 'una raíz sin hijas da la página vacía' },
  { id: 'CL-5', what: 'cada hija de la página trae sus listas, como cuando se carga con la raíz' }
]);

/**
 * Las listas de la hija de una página (`list: true`, persistidas): lo que la página tiene que traer con cada hija (G62,
 * corrida de control notifications-nest del 2026-12-08: `EmailTemplateVersion.variables` llegaba vacía en keel-nest,
 * keel-dotnet y keel-go, que leían solo la fila de la hija). Con alguna, las redes ejecutan además `CL-5`.
 */
export function childPageLists(page) {
  return (page.owner.child.fields ?? []).filter((field) => field.list && field.persisted !== false).map((field) => field.name);
}
