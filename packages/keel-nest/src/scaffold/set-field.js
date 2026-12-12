// `setField(entidad, id, campo, valor)` del arnés de keel-nest (G142): cambia un campo de una fila por detrás del servicio.
// La tabla, las columnas y la sentencia son las de keel-core/gen/set-field.js, las mismas de los otros tres arneses.

import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { SET_FIELD_ENGINES, SET_FIELD_MISS, setFieldStatement, settableFields } from '@keel-system/keel-core/gen/set-field';
import { tsString } from './render.js';

/** La sección de flow.ts (relacional), o ''. Usa `db` del propio flow.ts. */
export function setFieldSection(model) {
  const engine = model.stack?.database;
  const entry = DATABASES[engine];
  const targets = settableFields(model);
  if (!entry?.uuidLiteral || !SET_FIELD_ENGINES.includes(engine) || targets.length === 0) return '';
  const statements = targets.flatMap((target) =>
    target.fields.map((field) => `  ${tsString(`${target.entity}.${field.name}`)}: ${tsString(setFieldStatement(engine, target, field.column))}`)
  );
  const known = targets.map((target) => `${target.entity} (${target.fields.map((field) => field.name).join(', ')})`).join('; ');
  return `
/** Las sentencias de setField, por \`<Entidad>.<campo>\` (keel-core/gen/set-field.js). */
const SET_FIELD_STATEMENTS: Readonly<Record<string, string>> = {
${statements.join(',\n')}
};

/**
 * Cambia el campo \`field\` de la fila \`id\` de \`entity\` a \`value\`, POR DETRÁS del servicio: sin sus reglas ni su caché. Es
 * la precondición de un escenario que tiene que distinguir lo que el servicio sirve de lo que hay en la base («la ficha se
 * sirve de la caché aunque la base cambie»). El valor viaja como literal de texto, que la base convierte a la columna.
 * Falla si la fila no existe.
 *
 *   await setField('${targets[0].entity}', id, '${targets[0].fields[0].name}', 'Cambiado por detrás');
 *
 * Campos que se pueden cambiar en este diseño: ${known}.
 */
export async function setField(entity: string, id: string, field: string, value: string | number | boolean): Promise<void> {
  const statement = SET_FIELD_STATEMENTS[\`\${entity}.\${field}\`];
  if (!statement) throw new Error(\`No se puede cambiar '\${entity}.\${field}'. Se pueden: ${known}\`);
  if (!/^[0-9a-fA-F-]{36}$/.test(id)) throw new Error(\`No es un id: '\${id}'\`);
  const literal = ${tsString(entry.uuidLiteral.prefix)} + id + ${tsString(entry.uuidLiteral.suffix)};
  const output = await db(statement.replace(':value', () => \`'\${String(value).replaceAll("'", "''")}'\`).replaceAll(':entityId', () => literal));
  if (output.trim().split('\\n').at(-1)?.trim() !== '1') throw new Error(\`setField: \${entity} \${id} ${SET_FIELD_MISS}.\`);
}
`;
}
