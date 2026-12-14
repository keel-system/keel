// `SetField(entidad, id, campo, valor)` del arnés de keel-go (G142): cambia un campo de una fila por detrás del servicio. La
// tabla, las columnas y la sentencia son las de keel-core/gen/set-field.js, las mismas de los otros tres arneses. Va en
// flow_test.go y usa `s.Db` e `idLiteral`.

import { DATABASES } from '@keel-system/keel-core/gen/infra-catalog';
import { usesRelational } from '@keel-system/keel-core/gen/features';
import { SET_FIELD_ENGINES, SET_FIELD_MISS, setFieldScript, setFieldStatement, settableDocumentFields, settableFields } from '@keel-system/keel-core/gen/set-field';
import { alignRows, goString } from '../lib/go-source.js';

/** Los miembros de flow_test.go, o []. */
export function setFieldMembers(model) {
  if (!usesRelational(model)) return [];
  const engine = model.stack?.database ?? 'postgresql';
  const targets = settableFields(model);
  if (!DATABASES[engine]?.uuidLiteral || !SET_FIELD_ENGINES.includes(engine) || targets.length === 0) return [];
  const rows = alignRows(
    targets.flatMap((target) =>
      target.fields.map((field) => ({ indent: '\t', cells: [`${goString(`${target.entity}.${field.name}`)}:`, `${goString(setFieldStatement(engine, target, field.column))},`] }))
    )
  );
  const known = targets.map((target) => `${target.entity} (${target.fields.map((field) => field.name).join(', ')})`).join('; ');
  return [
    String.raw`// setFieldStatements son las sentencias de SetField, por <Entidad>.<campo> (keel-core/gen/set-field.js).
var setFieldStatements = map[string]string{
${rows.join('\n')}
}

// SetField cambia el campo field de la fila id de entity a value, POR DETRÁS del servicio: sin sus reglas ni su caché. Es la
// precondición de un escenario que tiene que distinguir lo que el servicio sirve de lo que hay en la base («la ficha se sirve
// de la caché aunque la base cambie»). El valor viaja como literal de texto, que la base convierte a la columna. Falla si la
// fila no existe. Campos que se pueden cambiar en este diseño: ${known}.
//
//	s.SetField(${goString(targets[0].entity)}, id, ${goString(targets[0].fields[0].name)}, "Cambiado por detrás")
func (s *Scenario) SetField(entity, id, field string, value any) {
	s.Helper()
	statement, ok := setFieldStatements[entity+"."+field]
	if !ok {
		s.Fatalf("no se puede cambiar %q. Se pueden: ${known}", entity+"."+field)
	}
	literal := "'" + strings.ReplaceAll(fmt.Sprint(value), "'", "''") + "'"
	statement = strings.ReplaceAll(statement, ":entityId", idLiteral(id))
	lines := strings.Split(strings.TrimSpace(s.Db(strings.Replace(statement, ":value", literal, 1))), "\n")
	if strings.TrimSpace(lines[len(lines)-1]) != "1" {
		s.Fatalf("SetField: %s %s ${SET_FIELD_MISS}.", entity, id)
	}
}`
  ];
}

/** La rama documental de `SetField` (G166): el script de keel-core por `s.MongoEval`, o []. Usa `s.documentID`. */
export function documentSetFieldMembers(model) {
  const targets = settableDocumentFields(model);
  if (targets.length === 0) return [];
  const rows = alignRows(
    targets.flatMap((target) =>
      target.fields.map((field) => ({ indent: '\t', cells: [`${goString(`${target.entity}.${field.name}`)}:`, `${goString(setFieldScript(target, field.path))},`] }))
    )
  );
  const known = targets.map((target) => `${target.entity} (${target.fields.map((field) => field.name).join(', ')})`).join('; ');
  return [
    String.raw`// setFieldScripts son los scripts de SetField, por <Entidad>.<campo> (keel-core/gen/set-field.js).
var setFieldScripts = map[string]string{
${rows.join('\n')}
}

// SetField cambia el campo field del documento id de entity a value, POR DETRÁS del servicio: sin sus reglas ni su caché.
// Es la precondición de un escenario que tiene que distinguir lo que el servicio sirve de lo que hay en la base («la ficha se
// sirve de la caché aunque la base cambie»). La colección y el campo salen del modelo. Falla si el documento no existe.
// Campos que se pueden cambiar en este diseño: ${known}.
//
//	s.SetField(${goString(targets[0].entity)}, id, ${goString(targets[0].fields[0].name)}, "Cambiado por detrás")
func (s *Scenario) SetField(entity, id, field string, value any) {
	s.Helper()
	script, ok := setFieldScripts[entity+"."+field]
	if !ok {
		s.Fatalf("no se puede cambiar %q. Se pueden: ${known}", entity+"."+field)
	}
	literal := fmt.Sprint(value)
	if text, isText := value.(string); isText {
		literal = strconv.Quote(text)
	}
	script = strings.ReplaceAll(script, "{id}", s.documentID(id))
	lines := strings.Split(strings.TrimSpace(s.MongoEval(strings.Replace(script, "{value}", literal, 1))), "\n")
	if strings.TrimSpace(lines[len(lines)-1]) != "1" {
		s.Fatalf("SetField: %s %s ${SET_FIELD_MISS}.", entity, id)
	}
}`
  ];
}
