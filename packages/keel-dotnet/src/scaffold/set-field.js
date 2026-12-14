// `SetField(entidad, id, campo, valor)` del arnés de keel-dotnet (G142): cambia un campo de una fila por detrás del servicio.
// La tabla, las columnas y la sentencia son las de keel-core/gen/set-field.js, las mismas de los otros tres arneses. Usa
// `Db` e `IdLiteral` de FlowTest.

import { SET_FIELD_ENGINES, SET_FIELD_MISS, setFieldScript, setFieldStatement, settableDocumentFields, settableFields } from '@keel-system/keel-core/gen/set-field';
import { usesRelational } from '@keel-system/keel-core/gen/features';
import { usesMySql } from './relational-engine.js';
import { csString } from './render.js';

/** Los miembros de FlowTest, o []. */
export function setFieldMembers(model) {
  if (!usesRelational(model)) return [];
  const engine = usesMySql(model) ? 'mysql' : 'postgresql';
  const targets = settableFields(model);
  if (!SET_FIELD_ENGINES.includes(engine) || targets.length === 0) return [];
  const rows = targets.flatMap((target) =>
    target.fields.map((field) => `        [${csString(`${target.entity}.${field.name}`)}] = ${csString(setFieldStatement(engine, target, field.column))},`)
  );
  const known = targets.map((target) => `${target.entity} (${target.fields.map((field) => field.name).join(', ')})`).join('; ');
  return [
    `    private static readonly Dictionary<string, string> SetFieldStatements = new()
    {
${rows.join('\n')}
    };

    /// <summary>
    /// Cambia el campo <paramref name="field"/> de la fila <paramref name="id"/> de <paramref name="entity"/> a
    /// <paramref name="value"/>, POR DETRÁS del servicio: sin sus reglas ni su caché. Es la precondición de un escenario que
    /// tiene que distinguir lo que el servicio sirve de lo que hay en la base («la ficha se sirve de la caché aunque la base
    /// cambie»). El valor viaja como literal de texto, que la base convierte a la columna. Falla si la fila no existe.
    /// </summary>
    /// <remarks>
    /// <code>
    /// SetField(${csString(targets[0].entity)}, id, ${csString(targets[0].fields[0].name)}, "Cambiado por detrás");
    /// </code>
    /// Campos que se pueden cambiar en este diseño: ${known}.
    /// </remarks>
    protected static void SetField(string entity, string id, string field, object value)
    {
        if (!SetFieldStatements.TryGetValue(entity + "." + field, out var statement))
            throw new ArgumentException($"No se puede cambiar '{entity}.{field}'. Se pueden: ${known}", nameof(field));
        var text = Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture) ?? "";
        var literal = "'" + text.Replace("'", "''", StringComparison.Ordinal) + "'";
        var output = Db(statement.Replace(":entityId", IdLiteral(id), StringComparison.Ordinal).Replace(":value", literal, StringComparison.Ordinal));
        if (output.Trim().Split('\\n')[^1].Trim() != "1")
            throw new InvalidOperationException($"SetField: {entity} {id} ${SET_FIELD_MISS}.");
    }`
  ];
}

/** La rama documental de `SetField` (G166): el script de keel-core por `MongoEval`, o []. Usa `DocumentId` de FlowTest. */
export function documentSetFieldMembers(model) {
  const targets = settableDocumentFields(model);
  if (targets.length === 0) return [];
  const rows = targets.flatMap((target) =>
    target.fields.map((field) => `        [${csString(`${target.entity}.${field.name}`)}] = ${csString(setFieldScript(target, field.path))},`)
  );
  const known = targets.map((target) => `${target.entity} (${target.fields.map((field) => field.name).join(', ')})`).join('; ');
  return [
    `    private static readonly Dictionary<string, string> SetFieldScripts = new()
    {
${rows.join('\n')}
    };

    /// <summary>
    /// Cambia el campo <paramref name="field"/> del documento <paramref name="id"/> de <paramref name="entity"/> a
    /// <paramref name="value"/>, POR DETRÁS del servicio: sin sus reglas ni su caché. Es la precondición de un escenario que
    /// tiene que distinguir lo que el servicio sirve de lo que hay en la base («la ficha se sirve de la caché aunque la base
    /// cambie»). La colección y el campo salen del modelo. Falla si el documento no existe.
    /// </summary>
    /// <remarks>
    /// <code>
    /// SetField(${csString(targets[0].entity)}, id, ${csString(targets[0].fields[0].name)}, "Cambiado por detrás");
    /// </code>
    /// Campos que se pueden cambiar en este diseño: ${known}.
    /// </remarks>
    protected static void SetField(string entity, string id, string field, object value)
    {
        if (!SetFieldScripts.TryGetValue(entity + "." + field, out var script))
            throw new ArgumentException($"No se puede cambiar '{entity}.{field}'. Se pueden: ${known}", nameof(field));
        var literal = value is string text ? System.Text.Json.JsonSerializer.Serialize(text) : Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture) ?? "null";
        if (value is bool flag) literal = flag ? "true" : "false";
        var output = MongoEval(script.Replace("{id}", DocumentId(id), StringComparison.Ordinal).Replace("{value}", literal, StringComparison.Ordinal));
        if (output.Trim().Split('\\n')[^1].Trim() != "1")
            throw new InvalidOperationException($"SetField: {entity} {id} ${SET_FIELD_MISS}.");
    }`
  ];
}
