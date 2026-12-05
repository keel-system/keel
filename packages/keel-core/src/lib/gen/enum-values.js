// El VALOR de un enum del diseño, resuelto en un solo sitio (plan de robustez de los generadores, inc. 4).
//
// Un valor de enum tiene dos nombres: el LITERAL que escribe el diseño y viaja por el cable (`in-review`) y la
// CONSTANTE con la que lo guarda el almacén (`IN_REVIEW`). Las capas los mezclan: un `when` o un `where` traen el
// literal, `storedWhenValue` devuelve la constante, un estado del ciclo de vida ya viene como constante. Cada emisor
// que lo resolvía por su cuenta (con `screamingSnake`, buscando en `model.enums` o sin buscar) acababa escribiendo un
// literal que no casaba con el tipo de su lenguaje (G18, G28, G29, G32, G36, G38). Aquí se resuelve; cómo se escribe
// en cada lenguaje es `valueLiteral` de su proyección (keel-core/gen/projection.js).

import { screamingSnake } from './naming.js';

/**
 * `{ literal, constant }` del valor `value` del enum `enumName`, aceptando el literal o la constante. Un valor que el
 * enum no declara (lo caza `crossrefs` como error de validación) se devuelve como su propio literal, con la constante
 * que le daría el modelo: el emisor sigue escribiendo algo, y el compilador lo señala en vez de un `undefined`.
 */
export function designEnumValue(model, enumName, value) {
  const text = String(value);
  const values = (model?.enums ?? []).find((candidate) => candidate.name === enumName)?.values ?? [];
  const found = values.find((candidate) => candidate.literal === text) ?? values.find((candidate) => candidate.constant === text);
  return found ? { literal: found.literal, constant: found.constant } : { literal: text, constant: screamingSnake(text) };
}
