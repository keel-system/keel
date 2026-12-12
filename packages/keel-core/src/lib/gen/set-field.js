// `setField(entidad, id, campo, valor)` del arnés de flujos (G142, tanda 1 de file-vault, 2026-12-11): cambia un campo de una
// fila POR DETRÁS del servicio, que es lo que necesita un escenario de caché («la ficha se sirve de la caché aunque la base
// cambie»). Sin él, cada agente adivinaba la tabla y el literal del id (keel-nest se equivocó en los dos: `document` y el id
// en texto, sobre un `binary(16)`). La tabla y la columna salen del modelo, como en `ageDeletion`, y la sentencia la ejecutan
// tal cual los cuatro arneses.
//
// Solo relacional, y solo los campos ESCALARES de una raíz persistida (no el id, ni la versión, ni las listas, ni los value
// objects): una columna por campo, `snakeCase` de su nombre. El valor viaja como literal de texto SQL, que PostgreSQL y MySQL
// convierten a la columna (texto, número, enum por su valor guardado); una sombra plegada (`compare: ignore-case`) NO se
// actualiza: el campo se cambia por detrás, sin las reglas del servicio.

import { snakeCase } from './naming.js';

export const SET_FIELD_ENGINES = Object.freeze(['postgresql', 'mysql']);

/** Lo que dice el arnés cuando la fila no existe: la misma frase en los cuatro, detrás de `<Entidad> <id>`. */
export const SET_FIELD_MISS = 'no existe: setField cambia un campo de una fila que ya está en la base, con el id que devolvió el servicio';

/** Las raíces y los campos que el arnés puede cambiar, con su tabla, la columna de su id y la de cada campo. */
export function settableFields(model) {
  if (model.persistenceKind === 'document') return [];
  return (model.entities ?? [])
    .filter((entity) => entity.persisted && entity.isAggregateRoot)
    .map((entity) =>
      Object.freeze({
        entity: entity.name,
        table: entity.tableName,
        idColumn: entity.idField?.columns?.name ?? 'id',
        fields: entity.fields
          .filter((field) => !field.isId && !field.list && field.kind !== 'composite' && field.name !== 'lockVersion')
          .map((field) => Object.freeze({ name: field.name, column: snakeCase(field.name) }))
      })
    )
    .filter((target) => target.fields.length > 0);
}

/**
 * La sentencia que cambia la columna `column` de la fila `:entityId` a `:value` (un literal de texto SQL ya escrito) y
 * devuelve cuántas filas tienen ese id: el arnés exige un 1. No es `ROW_COUNT()`: en MySQL cuenta las filas que CAMBIAN, y
 * poner el mismo valor daría 0 con la fila ahí.
 */
export function setFieldStatement(engine, { table, idColumn }, column) {
  if (!SET_FIELD_ENGINES.includes(engine)) return null;
  return `UPDATE ${table} SET ${column} = :value WHERE ${idColumn} = :entityId; SELECT count(*) FROM ${table} WHERE ${idColumn} = :entityId`;
}

/** El valor como literal de texto SQL: comillas simples, las de dentro duplicadas. */
export function sqlTextLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** Lo que mide timer-sql-check. */
export const SET_FIELD_CASES = Object.freeze([
  { id: 'SF-1', asserts: 'cambia una columna de texto y devuelve 1' },
  { id: 'SF-2', asserts: 'cambia una columna numérica desde un literal de texto' },
  { id: 'SF-3', asserts: 'poner el mismo valor sigue devolviendo 1 (la fila está)' },
  { id: 'SF-4', asserts: 'con un id que no existe devuelve 0 y no toca nada' },
  { id: 'SF-5', asserts: 'un valor con comillas llega tal cual' },
  // G144 (control de file-vault, 2026-12-11): por la CLI del arnés (el cliente de Alpine del contenedor de herramientas),
  // un texto con tildes se escribe y se lee igual. Sin el juego de caracteres, ese cliente usa latin1.
  { id: 'SF-6', asserts: 'por la CLI del arnés, un texto con tildes llega y vuelve tal cual (solo MySQL)' }
]);

export const SET_FIELD_SABOTAGES = Object.freeze({
  // Contar las filas que cambian (ROW_COUNT): en MySQL poner el mismo valor da 0 con la fila ahí.
  'set-field-row-count': { breaks: ['SF-3'], onlyIn: 'mysql' },
  // Sin el WHERE: cambia todas las filas de la tabla.
  'set-field-all-rows': { breaks: ['SF-4'] },
  // La CLI del arnés sin `--default-character-set=utf8mb4`.
  'cli-charset': { breaks: ['SF-6'], onlyIn: 'mysql' }
});
