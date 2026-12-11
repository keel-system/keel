// La PRECEDENCIA entre dos unicidades que puede violar el mismo guardado (G125, sonda lot-registry, 2026-12-10).
//
// Con dos constraints únicas con error nombrado en la misma escritura (la clave natural y un índice único), cuál salta
// primero lo decide el MOTOR: el índice que se creó antes (medido en mysql:8.0 y postgres:16, las dos informan del
// primero). Cada ORM los crea en otro orden (Hibernate y goose por declaración, TypeORM y EF por nombre), así que el
// mismo alta doble respondía LOT_CODE_TAKEN en keel-spring y keel-go y LOT_ALIAS_TAKEN en keel-nest y keel-dotnet. Una
// regla de la operación que cite al ganador lo arregla en los cuatro: la nota del handler (G107/G108, produced-errors.js)
// manda comprobarlo antes de guardar. Esta es la pregunta, leída de las capas.

import { operationTargetEntity } from './model.js';

/** Los errores nombrados de las unicidades de una raíz: `naturalKeyError` y los índices únicos sin `when`. */
export function namedUniqueErrors(layers, entity) {
  const meta = layers.persistence?.entities?.[entity] ?? {};
  const codes = [];
  if (meta.naturalKeyError) codes.push(String(meta.naturalKeyError).toUpperCase());
  for (const index of meta.indexes ?? []) {
    if (index && !Array.isArray(index) && index.unique && !index.when && index.error) codes.push(String(index.error).toUpperCase());
  }
  return [...new Set(codes)];
}

/** ¿Cita el texto el código como palabra suelta? */
export const citesCode = (text, code) => new RegExp(`(^|[^A-Z0-9_])${code}([^A-Z0-9_]|$)`).test(String(text).toUpperCase());

/**
 * Los comandos que declaran dos o más errores de unicidades de su raíz y ninguna regla que cite a uno de ellos:
 * `[{ operation, entity, competing }]`. Es la pregunta de OBL-USECASES-CONSTRAINT-PRECEDENCE-UNDECIDED.
 */
export function undecidedConstraintPrecedence(layers) {
  const out = [];
  const entities = layers.domain?.entities ?? {};
  for (const [operation, op] of Object.entries(layers['use-cases']?.operations ?? {})) {
    if ((op?.kind ?? 'command') !== 'command') continue;
    const entity = operationTargetEntity(operation, op, entities);
    if (!entity) continue;
    const declared = new Set((op.errors ?? []).map((error) => String(error?.code ?? error).toUpperCase()));
    const competing = namedUniqueErrors(layers, entity).filter((code) => declared.has(code));
    if (competing.length < 2) continue;
    const rules = (op.rules ?? []).map(String).join('\n');
    if (competing.some((code) => citesCode(rules, code))) continue;
    out.push({ operation, entity, competing });
  }
  return out;
}
