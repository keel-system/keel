// Las SONDAS de `db-check`: una prueba Go por sujeto, escrita a partir del modelo, que EJECUTA los adaptadores que emite
// keel-go contra un PostgreSQL o un MySQL real. Es Go de verdad compilado contra lo emitido (prueba INTERNA del paquete
// `internal/infrastructure/<motor>`, así que ve también `translate`, `openTx` y los rangos de enum), no una plantilla
// del proyecto generado: el agente nunca la ve.
//
// El arranque es el del servicio: `Open` con unas `Settings` y `Migrate` con las migraciones embebidas (goose al
// arrancar, el mismo camino que `run`). Después, por raíz de agregado:
//
//   ida y vuelta  Save de un agregado nuevo (value objects, decimales con su escala, enteros de 64 bits, fechas, json,
//                 enums, listas y entidades hijas) y FindByID lo devuelve igual, campo a campo; la versión nace en 0;
//   crudo         la fila guarda el enum por su CONSTANTE;
//   versión       guardar dos veces la MISMA lectura: la segunda es el 409 de concurrencia del contrato;
//   unicidad      otro agregado con la misma clave natural (también en MAYÚSCULAS si la clave se pliega) o en el mismo
//                 estado de un índice condicionado sale con el code y el mensaje de keel-core/gen/constraint-errors.js;
//   cota          un texto más largo que su columna lo rechaza el MOTOR (SQLSTATE 22001, en los dos);
//   fusión        guardar otra vez el agregado con una hija quitada, otra cambiada y una nueva, y sus listas en otro
//                 orden: lo releído es exactamente lo guardado;
//   lecturas      la página y el borrado, la lectura por lote por id, los finders por clave (también plegados), el
//                 lote por clave natural, las inversas y el orden por la sombra de rango de un enum.
//
// Por sujeto, la TRANSACCIÓN: un interbloqueo real entre dos transacciones se repite hasta que las dos terminan, un
// conflicto que agota sus intentos sale como el 409 de concurrencia y una sentencia que pasa del tope, como el 503. Y
// los mecanismos del generador, cada uno con su módulo: la mensajería, las purgas, los reclamos de barrido y el de
// reconciliación (reconciliation-probes.js, tramo 11c).
//
// Las muestras respetan las cotas y los patrones del diseño (el texto de un patrón lo da `sampleFor`, el mismo de las
// sondas de keel-nest y keel-dotnet), y cada número de muestra da valores distintos: dos muestras no comparten clave.

import { declaredAuthorship, declaredStampedTimestamps, declaresCreatedAt } from '../../src/scaffold/audit-actor.js';
import { sampleBlanks } from '@keel-system/keel-core/gen/entity-checks';
import { usesCorrelation } from '../../src/scaffold/correlation.js';
import { usesHttpSecurity } from '../../src/scaffold/security.js';
import { FRAMEWORK_ERRORS } from '@keel-system/keel-core';
import { childReliefs, constraintErrors, declaredConcurrencyError, indexName, keyShadow, orderingFieldOf, partialUniqueIndexes, storedWhenValue } from '@keel-system/keel-core/gen';
import { inverseFindersOf } from '@keel-system/keel-core/gen/inverse-collections';
import { idBatchReason } from '@keel-system/keel-core/gen/ref-targets';
import { listsUnscoped, repositoryRoots } from '@keel-system/keel-core/gen/features';
import { readScopeProbes } from './read-scope-probes.js';
import { persistedMembers } from '@keel-system/keel-core/gen';
import { sampleFor } from '../../../keel-nest/scripts/lib/samples.js';
import { enumConstant, goExported } from '../../src/lib/go-projection.js';
import { goFile, goString } from '../../src/lib/go-source.js';
import { STORE_PACKAGES, sqlDialect, storeDir } from '../../src/lib/relational-engine.js';
import { domainMembers } from '../../src/scaffold/entities.js';
import { keyFinders, naturalKeyBatchFinder, repositoryArgs } from '../../src/scaffold/repositories.js';
import { usesGoOutbox, usesGoProcessedEvents } from '../../src/scaffold/messaging.js';
import { messagingProbes } from './messaging-probes.js';
import { finderProbes } from './finder-probes.js';
import { findersOf } from '@keel-system/keel-core/gen/query-filters';
import { filterTypeName, finderMethod, hasFilter } from '../../src/scaffold/finders.js';
import { purgeProbes } from './purge-probes.js';
import { claimProbes } from './claim-probes.js';
import { replicaProbes } from './replica-probes.js';
import { paymentSweepProbes } from './payment-sweep-probes.js';
import { PROBE_RECONCILIATION, reconciliationProbes } from './reconciliation-probes.js';
import { credentialFinders } from '../../src/scaffold/repositories.js';
import { guardClaimsOf, guardMethod } from '../../src/scaffold/mail.js';
import { staleCopyGuardProbe } from './claim-probes.js';
import { idempotencyOutcomeCode } from '@keel-system/keel-core/gen';
import { registryOperations } from '@keel-system/keel-core/gen/request-idempotency';
import { usesRequestIdempotency } from '../../src/scaffold/request-idempotency.js';
import { conditionalWriteProbes } from './conditional-probes.js';

/** La ruta de la sonda dentro del proyecto del sujeto. */
export function probePath(model) {
  return `${storeDir(model)}/db_probe_test.go`;
}

// Los números de muestra que no usa ninguna prueba: los agregados que se guardan para que una FK apunte a algo real.
const ENSURE_BASE = 500;
// Cuántas muestras distintas de un patrón se precalculan: tienen que bastar para las pruebas y para los `ensure`.
const PATTERN_SAMPLES = 900;

const IMPORTS = [
  'context',
  'database/sql',
  'encoding/json/jsontext',
  'errors',
  'fmt',
  'log/slog',
  'os',
  'reflect',
  'slices',
  'strings',
  'sync',
  'sync/atomic',
  'testing',
  'time',
  'unicode',
  'unicode/utf8',
  'github.com/google/uuid',
  'github.com/jackc/pgx/v5/pgconn',
  { path: 'github.com/go-sql-driver/mysql', name: 'mysqldriver' },
  'internal/application',
  'internal/infrastructure/messaging',
  'internal/infrastructure/timer',
  'internal/infrastructure/scheduler',
  'internal/domain',
  'internal/platform/correlation',
  'internal/platform/security',
  'internal/platform/wire'
];

/** La sonda del sujeto: `{ path, content }`. */
export function probeFile(model, files = []) {
  const ctx = { patterns: new Map(), unsampled: [] };
  const entities = model.entities.filter((entity) => entity.persisted !== false);
  const roots = repositoryRoots(model);
  const d = sqlDialect(model);
  const parts = [prelude(d)];
  // Las muestras de toda entidad que se guarda (raíces e hijas, transitivas).
  const sampled = new Set();
  const visit = (entity) => {
    if (sampled.has(entity.name)) return;
    sampled.add(entity.name);
    parts.push(sampleFunction(model, entity, ctx), dumpFunction(model, entity));
    for (const member of domainMembers(model, entity)) {
      if (member.kind === 'relationMany') visit(model.entities.find((candidate) => candidate.name === member.relation.entity));
    }
  };
  for (const root of roots) visit(root);
  for (const vo of usedValueObjects(model, [...sampled])) parts.push(dumpValueObject(model, vo));
  for (const root of roots) parts.push(ensureFunction(model, root));
  for (const root of roots) parts.push(...rootProbes(model, root));
  // La lectura acotada (DSL 2.27): RS-1 a RS-8 contra el adaptador, con su siembra.
  roots.forEach((root, index) => parts.push(...readScopeProbes(model, root, { repoOf: (entity) => repository(model, entity), index: index + 1 })));
  if (roots.length > 0) parts.push(transactionProbes(model, roots[0]));
  if (usesRequestIdempotency(model)) parts.push(idempotencyProbes(model));
  if (usesGoOutbox(model) || usesGoProcessedEvents(model)) parts.push(messagingProbes(model));
  parts.push(purgeProbes(model));
  parts.push(claimProbes(model, files, (root) => repository(model, root)));
  parts.push(replicaProbes(model, (root) => repository(model, root)));
  parts.push(reconciliationProbes(model, (root) => repository(model, root)));
  // El reclamo del barrido de pagos (G11 de PLAN-CORRIDAS-GELSA.md), PS1 a PS7.
  parts.push(paymentSweepProbes(model, (root) => repository(model, root)));
  parts.push(patternTables(ctx));
  if (entities.length === 0) return null;
  const content = goFile({ pkg: STORE_PACKAGES[d.engine], imports: IMPORTS, body: `\n${parts.filter(Boolean).join('\n\n')}\n`, module: model.service.goModule, generated: false });
  return { path: probePath(model), content, unsampled: ctx.unsampled };
}

/** El código del motor en un error: el SQLSTATE de PostgreSQL, o el de MySQL (el número lo lleva el mensaje). */
function engineCodeFunction(d) {
  if (d.mysql) {
    return `// engineCode es el SQLSTATE del motor en err, o "".
func engineCode(err error) string {
	var engine *mysqldriver.MySQLError
	if errors.As(err, &engine) {
		return string(engine.SQLState[:])
	}
	return ""
}`;
  }
  return `// engineCode es el SQLSTATE del motor en err, o "".
func engineCode(err error) string {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return pg.Code
	}
	return ""
}`;
}

/** Los ayudantes de las sondas que no tocan el motor: los comparten db-check y doc-check. */
export const PROBE_HELPERS = String.raw`func nextID() int64 { return 1_000_000 + probeSeq.Add(1) }

func ptr[T any](v T) *T { return &v }

// deref es el valor de p, o falla la prueba si la muestra no lo tiene.
func deref[T any](t *testing.T, p *T) T {
	t.Helper()
	if p == nil {
		t.Fatal("la muestra no tiene el valor que se filtra")
	}
	return *p
}

// other es un valor de all distinto de v (o v si no hay otro).
func other[T comparable](v T, all ...T) T {
	for _, candidate := range all {
		if candidate != v {
			return candidate
		}
	}
	return v
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// text es un texto de muestra distinto por n, dentro de sus cotas.
func text(base string, n, minLen, maxLen int) string {
	s := fmt.Sprintf("%s-%d", base, n)
	if r := []rune(s); len(r) > maxLen {
		s = string(r[len(r)-maxLen:])
	}
	for utf8.RuneCountInString(s) < minLen {
		s += "x"
	}
	return s
}

// pick es la muestra n de un patrón.
func pick(samples []string, n int) string {
	return samples[n%len(samples)]
}

// flipCase cambia la caja de cada letra: la misma clave escrita de otra forma.
func flipCase(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsUpper(r) {
			return unicode.ToLower(r)
		}
		return unicode.ToUpper(r)
	}, s)
}

// show es un valor del dominio como texto comparable: un decimal con su escala, un instante en UTC.
func show(v any) string {
	rv := reflect.ValueOf(v)
	if rv.Kind() == reflect.Pointer {
		if rv.IsNil() {
			return "nil"
		}
		v = rv.Elem().Interface()
	}
	switch x := v.(type) {
	case time.Time:
		return x.UTC().Format(time.RFC3339Nano)
	case jsontext.Value:
		return string(x)
	case fmt.Stringer:
		return x.String()
	}
	return fmt.Sprintf("%#v", v)
}

// domainError es el *domain.Error de err, o falla la prueba.
func domainError(t *testing.T, err error) *domain.Error {
	t.Helper()
	var de *domain.Error
	if !errors.As(err, &de) {
		t.Fatalf("se esperaba un error del contrato, llegó %v", err)
	}
	return de
}`;

const prelude = (d) => `// La sonda de db-check (scripts/lib/db-probes.js de keel-go): ejecuta los adaptadores emitidos contra un ${d.label}
// real. No es parte del proyecto generado.

var (
	probeDB  *sql.DB
	probeTx  *Transactions
	probeSeq atomic.Int64
)

func TestMain(m *testing.M) {
	os.Exit(runProbes(m))
}

// probeSettings es la conexión de las sondas, la que el servicio leería de su db.yaml.
func probeSettings() Settings {
	return Settings{
		Enabled:            true,
		URL:                os.Getenv("DB_CHECK_URL"),
		Username:           os.Getenv("DB_CHECK_USER"),
		Password:           os.Getenv("DB_CHECK_PASSWORD"),
		PoolName:           "db-check",
		MaxSize:            8,
		ConnectionTimeout:  10 * time.Second,
		MaxLifetime:        time.Minute,
		TransactionTimeout: 5 * time.Second,
	}
}

// runProbes abre la base como el servicio (Open + Migrate, con goose) y ejecuta las sondas.
func runProbes(m *testing.M) int {
	ctx := context.Background()
	settings := probeSettings()
	db, err := Open(ctx, settings)
	if err != nil {
		fmt.Fprintln(os.Stderr, "abrir la base:", err)
		return 2
	}
	defer db.Close()
	logger := slog.New(slog.DiscardHandler)
	if err := Migrate(ctx, db, logger); err != nil {
		fmt.Fprintln(os.Stderr, "migrar:", err)
		return 2
	}
	probeDB = db
	probeTx = NewTransactions(db, settings.TransactionTimeout, logger)
	return m.Run()
}

${PROBE_HELPERS}

${engineCodeFunction(d)}`;

// ─── Las muestras ────────────────────────────────────────────────────────────────────────────────

/** Las muestras de un patrón como tabla Go, una vez por patrón. */
function patternTable(ctx, pattern, min, max) {
  const key = `${pattern}\u0000${min}\u0000${max}`;
  if (!ctx.patterns.has(key)) {
    const seen = new Set();
    for (let variant = 0; variant < PATTERN_SAMPLES * 3 && seen.size < PATTERN_SAMPLES; variant++) {
      // Las variantes de sampleFor salen de UN carácter (26): pasada la vigésimo sexta, la muestra se alarga.
      const base = sampleFor(pattern, min, max, variant);
      const longer = variant >= 26 && base != null ? sampleFor(pattern, base.length + Math.floor(variant / 26), max, variant) : null;
      for (const candidate of [longer, base]) {
        if (candidate != null && matches(pattern, candidate) && (max == null || [...candidate].length <= max) && [...candidate].length >= min) {
          seen.add(candidate);
          break;
        }
      }
    }
    ctx.patterns.set(key, { name: `pattern${ctx.patterns.size + 1}`, values: [...seen] });
  }
  return ctx.patterns.get(key);
}

function matches(pattern, sample) {
  try {
    return new RegExp(pattern).test(sample);
  } catch {
    return false;
  }
}

export function patternTables(ctx) {
  if (ctx.patterns.size === 0) return null;
  return [...ctx.patterns.values()]
    .map((table) => `var ${table.name} = []string{\n${table.values.map((value) => `\t${goString(value)},`).join('\n')}\n}`)
    .join('\n\n');
}

/** La expresión Go de una muestra de un campo (sin puntero ni lista), distinta por `n` (una expresión Go entera). */
function sampleExpr(model, field, ctx, n) {
  if (field.kind === 'enum') return `domain.${enumConstant(field.namedType, chosenEnumValue(model, field).literal)}`;
  if (field.kind === 'composite') {
    const vo = model.valueObjects.find((candidate) => candidate.name === field.namedType);
    // Los opcionales, alternos: un value object con ellos llenos y el siguiente con ellos vacíos (la misma regla que
    // keel-nest y keel-dotnet).
    const blank = blankOptionals(ctx);
    const args = vo.fields.map((sub) => {
      if (blank && isOptionalField(sub) && sub.kind !== 'composite') return 'nil';
      const value = sub.list ? listExpr(model, sub, ctx, n) : sampleExpr(model, sub, ctx, n);
      return sub.list || !isOptionalField(sub) ? value : `ptr(${value})`;
    });
    return `must(domain.New${vo.name}(${args.join(', ')}))`;
  }
  // El elemento de una lista no trae `text`: su formato es el heredado de su value type, y desde la guarda del agregado
  // (DSL 2.31) la entidad lo hace cumplir al guardar (el mismo hueco que cerró keel-nest en A4).
  const text = field.text ?? (field.inheritedPattern ? { pattern: field.inheritedPattern } : {});
  const numeric = field.numeric ?? {};
  switch (field.goType) {
    case 'uuid.UUID':
      return 'uuid.Must(uuid.NewV7())';
    case 'int32': {
      const min = numeric.min != null ? Number(numeric.min) : 7;
      const max = numeric.max != null ? Number(numeric.max) : null;
      return max != null ? `int32(${min} + (${n})%${Math.max(1, max - min + 1)})` : `int32(${min} + ${n})`;
    }
    case 'int64':
      return `int64(9007199254740993 + ${n})`;
    case 'wire.Decimal': {
      const scale = numeric.scale ?? 2;
      let whole = numeric.min != null && Number(numeric.min) > 12 ? Math.ceil(Number(numeric.min)) : 12;
      if (numeric.max != null && whole > Number(numeric.max)) whole = Math.max(0, Math.floor(Number(numeric.max)) - 1);
      // Con ceros a la derecha a propósito: la escala es lo que se pierde por el camino.
      return `wire.MustDecimal(${goString(scale > 0 ? `${whole}.${'5'.padEnd(scale, '0')}` : String(whole))})`;
    }
    case 'bool':
      return 'true';
    case 'wire.Date':
      return 'wire.MustDate("2026-03-14")';
    case 'time.Time':
      return 'time.Date(2026, 3, 14, 9, 21, 7, 482000000, time.UTC)';
    case 'jsontext.Value':
      return 'jsontext.Value(`{"a":[1,2.50]}`)';
    case 'string': {
      const min = text.minLength ?? 0;
      const max = text.maxLength ?? field.columns?.length ?? 40;
      if (text.pattern) {
        const table = patternTable(ctx, text.pattern, min, text.maxLength ?? null);
        if (table.values.length === 0) {
          ctx.unsampled.push(`${field.name} (${text.pattern})`);
          return goString('');
        }
        return `pick(${table.name}, ${n})`;
      }
      return `text(${goString(field.name)}, ${n}, ${min}, ${max})`;
    }
    default:
      throw new Error(`db-probes: no sé muestrear ${field.name} (${field.goType})`);
  }
}

/** Una lista de dos muestras en orden DESCENDENTE: si el adaptador ordenara por valor y no por posición, se ve. */
function listExpr(model, field, ctx, n) {
  const element = { ...field, list: false, goType: field.goType.replace(/^\[\]/, '') };
  const type = element.kind === 'enum' || element.kind === 'composite' ? `domain.${element.goType}` : element.goType;
  return `[]${type}{${sampleExpr(model, element, ctx, `2*(${n})+1`)}, ${sampleExpr(model, element, ctx, `2*(${n})`)}}`;
}

/** Si ESTA muestra de un value object va con sus opcionales vacíos: una sí y otra no. */
function blankOptionals(ctx) {
  ctx.valueObjects = (ctx.valueObjects ?? 0) + 1;
  return ctx.valueObjects % 2 === 0;
}

function isOptionalField(field) {
  return !(field.required || field.isId || field.generated || field.list);
}

/** El valor de enum de las muestras: el segundo si hay más de uno (el primero suele ser el inicial). */
export function chosenEnumValue(model, field) {
  const enumDef = model.enums.find((candidate) => candidate.name === field.namedType);
  return enumDef.values[enumDef.values.length > 1 ? 1 : 0];
}

function idExpr(field) {
  if (!field || field.goType === 'uuid.UUID') return 'uuid.Must(uuid.NewV7())';
  if (field.goType === 'int64') return 'nextID()';
  if (field.goType === 'int32') return 'int32(nextID())';
  return 'fmt.Sprintf("id-%09d", nextID())';
}

/** `sample<E>(t, n)`: el estado de muestra n de una entidad, con sus hijas y apuntando a raíces guardadas. */
export function sampleFunction(model, entity, ctx) {
  const lines = [];
  // Lo que la guarda rechazaría con todo relleno (un exactlyOne, un forbids, DSL 2.31): su valor cero, la misma regla en
  // los cuatro.
  const blanks = sampleBlanks(entity.checks ?? []);
  for (const member of domainMembers(model, entity)) {
    const method = goExported(member.name);
    let value;
    if (blanks.has(member.relation?.name ?? member.name)) {
      continue;
    } else if (member.kind === 'externalRef') {
      // Toda referencia a OTRA raíz apunta a una guardada de verdad (su FK existe). La autorreferencia, a nil.
      const target = member.relation.entity;
      if (target === entity.name) {
        if (member.relation.required) throw new Error(`db-probes: ${entity.name}.${member.name} es una autorreferencia obligatoria`);
        continue;
      }
      value = member.relation.required ? `ensure${target}(t)` : `ptr(ensure${target}(t))`;
    } else if (member.kind === 'relationMany') {
      const child = member.relation.entity;
      value = `[]*domain.${child}{domain.Rehydrate${child}(sample${child}(t, 10*(n)+1)), domain.Rehydrate${child}(sample${child}(t, 10*(n)+2))}`;
    } else if (member.kind === 'relationOne') {
      continue;
    } else if (member.declaredLock) {
      continue;
    } else if (declaredAuthorship(entity).includes(member.name)) {
      // La autoría declarada, como la deja el alta: vacía. La estampa el adaptador al guardar.
      value = '""';
    } else if (member.field.list) {
      value = listExpr(model, member.field, ctx, 'n');
    } else if (member.field.isId) {
      value = idExpr(member.field);
    } else if (!entity.isAggregateRoot && reliefSides(model, entity, member.name)) {
      // Una HIJA con un índice único condicionado a este campo (como mucho una preferente por agregado): la muestra impar
      // queda dentro de la condición y la par fuera, así que las dos hijas de una raíz de muestra (10n+1 y 10n+2) se
      // pueden guardar. La misma regla que keel-nest y keel-dotnet.
      const { inside, outside } = reliefSides(model, entity, member.name);
      const pick = (literal) => (member.optional ? `ptr(${literal})` : literal);
      value = `func() ${member.optional ? '*' : ''}${member.field.goType === 'bool' ? 'bool' : `domain.${member.field.namedType}`} {
			if n%2 == 1 {
				return ${pick(inside)}
			}
			return ${pick(outside)}
		}()`;
    } else {
      const expr = sampleExpr(model, member.field, ctx, 'n');
      value = member.optional ? `ptr(${expr})` : expr;
    }
    lines.push(`\t\t${method}: ${value},`);
  }
  return `// sample${entity.name} es el estado de muestra n de ${entity.name}.
func sample${entity.name}(t *testing.T, n int) domain.${entity.name}State {
	t.Helper()
	return domain.${entity.name}State{
${lines.join('\n')}
	}
}`;
}

/** `dump<E>(e)`: el agregado como texto, campo a campo y con sus hijas: lo que se compara. */
export function dumpFunction(model, entity) {
  const lines = [];
  for (const member of domainMembers(model, entity)) {
    const method = goExported(member.name);
    if (member.kind === 'relationMany') {
      lines.push(`\tfor i, child := range e.${method}() {\n\t\tout = append(out, fmt.Sprintf("${method}[%d]{%s}", i, dump${member.relation.entity}(child)))\n\t}`);
    } else if (member.kind === 'relationOne' || declaredAuthorship(entity).includes(member.name) || declaredStampedTimestamps(entity).includes(member.name)) {
      // La autoría declarada no es lo que la muestra trajo sino quién escribió: la mide authorshipProbe. La marca de tiempo
      // declarada, la hora del guardado: la mide stampedTimestampProbe (G130).
      continue;
    } else if (member.kind === 'field' && member.field.kind === 'composite' && !member.field.list) {
      const vo = member.field.namedType;
      if (member.optional) lines.push(`\tif v := e.${method}(); v != nil {\n\t\tout = append(out, "${method}="+dump${vo}(*v))\n\t} else {\n\t\tout = append(out, "${method}=nil")\n\t}`);
      else lines.push(`\tout = append(out, "${method}="+dump${vo}(e.${method}()))`);
    } else if (member.kind === 'field' && member.field.kind === 'composite') {
      lines.push(`\tfor i, v := range e.${method}() {\n\t\tout = append(out, fmt.Sprintf("${method}[%d]=%s", i, dump${member.field.namedType}(v)))\n\t}`);
    } else if (member.kind === 'field' && member.field.list) {
      lines.push(`\tfor i, v := range e.${method}() {\n\t\tout = append(out, fmt.Sprintf("${method}[%d]=%s", i, show(v)))\n\t}`);
    } else {
      lines.push(`\tout = append(out, "${method}="+show(e.${method}()))`);
    }
  }
  if (entity.usesOptimisticLocking && !entity.declaresLockVersion) lines.push('\tout = append(out, "LockVersion="+show(e.LockVersion()))');
  return `// dump${entity.name} es ${entity.name} como texto comparable, campo a campo.
func dump${entity.name}(e *domain.${entity.name}) string {
	var out []string
${lines.join('\n')}
	return strings.Join(out, "; ")
}`;
}

/** Los value objects que aparecen en las entidades muestreadas (y dentro de ellos). */
export function usedValueObjects(model, entityNames) {
  const found = new Map();
  const visitField = (field) => {
    if (field.kind !== 'composite' || found.has(field.namedType)) return;
    const vo = model.valueObjects.find((candidate) => candidate.name === field.namedType);
    found.set(vo.name, vo);
    for (const sub of vo.fields) visitField(sub);
  };
  for (const name of entityNames) for (const field of model.entities.find((e) => e.name === name).fields) visitField(field);
  return [...found.values()];
}

export function dumpValueObject(model, vo) {
  const parts = vo.fields.map((sub) => {
    const method = goExported(sub.name);
    if (sub.kind === 'composite' && !sub.list) return `"${method}=" + dump${sub.namedType}(v.${method}())`;
    return `"${method}=" + show(v.${method}())`;
  });
  return `// dump${vo.name} es ${vo.name} como texto comparable.
func dump${vo.name}(v domain.${vo.name}) string {
	return "{" + ${parts.join(' + "," + ')} + "}"
}`;
}

/** `ensure<R>(t)`: guarda una muestra de la raíz y devuelve su id, para las FK que apuntan a ella. */
/**
 * El adaptador de una raíz sobre las transacciones de la sonda. La que emite eventos recibe el puente a nil: las muestras
 * se rehidratan, y una raíz rehidratada no emite nada (la mensajería la miden sus propias sondas).
 */
function repository(model, root) {
  return `New${root.name}Repository(${repositoryArgs(model, root, 'probeTx', 'nil', { sweeps: 'probeSweeps', parameters: 'probeParameters', reconciliation: PROBE_RECONCILIATION })})`;
}

export function ensureFunction(model, root) {
  const idMethod = goExported(root.idField?.name ?? 'id');
  return `// ensure${root.name} guarda un ${root.name} nuevo y devuelve su id: el destino de una FK.
func ensure${root.name}(t *testing.T) ${root.idField?.goType ?? 'uuid.UUID'} {
	t.Helper()
	saved, err := ${repository(model, root)}.Save(t.Context(), domain.Rehydrate${root.name}(sample${root.name}(t, ${ENSURE_BASE}+int(probeSeq.Add(1)))))
	if err != nil {
		t.Fatalf("guardar el ${root.name} al que apunta la muestra: %v", err)
	}
	return saved.${idMethod}()
}`;
}

// ─── Las sondas de una raíz ──────────────────────────────────────────────────────────────────────

export function concurrencyCode(model) {
  return declaredConcurrencyError(model)?.code ?? FRAMEWORK_ERRORS.concurrency.code;
}

/**
 * La AUTORÍA (`persistence.audit.authorship`, tramo 13g) contra la base real: quien crea queda en created_by y no cambia al
 * reescribir; quien escribe la última vez, en updated_by. Con `declared`, la muestra nace con la autoría vacía y las hijas
 * también salen con el actor. El actor es el de auditActor: con seguridad, el `sub` del token (el nombre del principal es
 * otro, para que la sonda los distinga); sin ella, el sistema con la correlación. Los mismos casos que keel-nest y keel-dotnet.
 */
function authorshipProbe(model, root, { repo, id, document }) {
  if (root.auditAuthorship !== 'all' && root.auditAuthorship !== 'declared') return [];
  const security = usesHttpSecurity(model);
  const traced = usesCorrelation(model);
  const writer = security
    ? 'security.WithPrincipal(ctx, &security.Principal{Kind: security.TokenPrincipal, Name: "nombre-" + who, Claims: map[string]jsontext.Value{"sub": jsontext.Value(`"` + who + `"`)}})'
    : traced
      ? 'correlation.WithID(ctx, who)'
      : 'ctx';
  const expected = security ? 'who' : traced ? 'systemActor + ":" + who' : 'systemActor';
  const uuidId = root.idField?.goType === 'uuid.UUID' || !root.idField;
  const stored = document
    ? `	raw := rawOf(t, ${goString(root.collectionName)}, ${uuidId ? `uuidValue(state.${id})` : `state.${id}`})
	createdBy, updatedBy := raw.Lookup("created_by").StringValue(), raw.Lookup("updated_by").StringValue()`
    : `	var createdBy, updatedBy string
	if err := must(probeTx.conn(ctx)).QueryRowContext(ctx, ${goString(`SELECT created_by, updated_by FROM ${root.tableName} WHERE ${root.idField?.columns?.name ?? 'id'} = ${sqlDialect(model).param(1)}`)}, state.${id}).Scan(&createdBy, &updatedBy); err != nil {
		t.Fatal(err)
	}`;
  const children = domainMembers(model, root)
    .filter((member) => member.kind === 'relationMany')
    .filter((member) => declaredAuthorship(model.entities.find((candidate) => candidate.name === member.relation.entity)).length === 2)
    .map((member) => {
      const method = goExported(member.name);
      return `	if len(rewritten.${method}()) == 0 {
		t.Errorf("${method}: la muestra no trajo hijas: la autoría de las hijas no se ha medido")
	}
	for _, child := range rewritten.${method}() {
		if child.CreatedBy() != actorOf("autor-que-crea") || child.UpdatedBy() != actorOf("autor-que-modifica") {
			t.Errorf("${method}: la hija lleva created_by=%q y updated_by=%q", child.CreatedBy(), child.UpdatedBy())
		}
	}`;
    });
  return [`func Test${root.name}_AuthorshipIsWhoCreatesAndWhoWritesLast(t *testing.T) {
	ctx := t.Context()
	writer := func(who string) context.Context { return ${writer} }
	actorOf := func(who string) string { return ${expected} }
	state := sample${root.name}(t, 170)
	if _, err := ${repo}.Save(writer("autor-que-crea"), domain.Rehydrate${root.name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	read, found, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil || !found {
		t.Fatalf("FindByID: found=%v err=%v", found, err)
	}
	${children.length ? 'rewritten' : '_'}, err ${children.length ? ':=' : '='} ${repo}.Save(writer("autor-que-modifica"), read)
	if err != nil {
		t.Fatalf("el segundo guardado: %v", err)
	}
${stored}
	if createdBy != actorOf("autor-que-crea") {
		t.Errorf("created_by = %q: es de quien crea y no cambia al reescribir", createdBy)
	}
	if updatedBy != actorOf("autor-que-modifica") {
		t.Errorf("updated_by = %q: es del último que escribe", updatedBy)
	}${children.length ? `\n${children.join('\n')}` : ''}
}`];
}

/**
 * G130: la marca de tiempo DECLARADA (`audit.timestamps: declared`) la estampa el guardado. La muestra trae una hora pasada
 * (la de sampleExpr); tras guardarla, y tras reescribirla, `updatedAt` es la del guardado, no la que traía el agregado.
 */
function stampedTimestampProbe(model, root, { repo, id }) {
  const created = declaresCreatedAt(root)
    ? [`func Test${root.name}_DeclaredCreatedAtIsStampedWhenEmpty(t *testing.T) {
	ctx := t.Context()
	state := sample${root.name}(t, 172)
	state.CreatedAt = time.Time{}
	before := time.Now().UTC().Add(-2 * time.Second)
	saved, err := ${repo}.Save(ctx, domain.Rehydrate${root.name}(state))
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.CreatedAt().Before(before) {
		t.Errorf("createdAt = %v: el alta no estampó el que llegaba vacío", saved.CreatedAt())
	}
	again, err := ${repo}.Save(ctx, saved)
	if err != nil {
		t.Fatalf("el segundo guardado: %v", err)
	}
	if !again.CreatedAt().Equal(saved.CreatedAt()) {
		t.Errorf("createdAt cambió al reescribir: %v -> %v", saved.CreatedAt(), again.CreatedAt())
	}
}`]
    : [];
  if (!declaredStampedTimestamps(root).includes('updatedAt')) return created;
  return [...created, `func Test${root.name}_DeclaredUpdatedAtIsStampedOnSave(t *testing.T) {
	ctx := t.Context()
	state := sample${root.name}(t, 171)
	before := time.Now().UTC().Add(-2 * time.Second)
	saved, err := ${repo}.Save(ctx, domain.Rehydrate${root.name}(state))
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.UpdatedAt().Before(before) {
		t.Errorf("updatedAt = %v tras el alta: es la que traía el agregado, no la del guardado", saved.UpdatedAt())
	}
	read, found, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil || !found {
		t.Fatalf("FindByID: found=%v err=%v", found, err)
	}
	if read.UpdatedAt().Before(before) {
		t.Errorf("updatedAt leído = %v: el guardado no lo estampó", read.UpdatedAt())
	}
}`];
}

export function rootProbes(model, root, { document = false } = {}) {
  const name = root.name;
  const repo = repository(model, root);
  const id = goExported(root.idField?.name ?? 'id');
  const idColumn = root.idField?.columns?.name ?? 'id';
  const versioned = Boolean(root.usesOptimisticLocking);
  const lock = versioned ? 'LockVersion' : null;
  const members = domainMembers(model, root);
  const tests = [];
  // El estado esperado tras guardar una muestra: la versión es la que puso la base.
  const expect = (state, saved) => (lock ? `\t${state}.${lock} = ${saved}.${lock}()\n` : '');

  tests.push(`func Test${name}_RoundTrip(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, 1)
	saved, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state))
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	read, found, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil || !found {
		t.Fatalf("FindByID: found=%v err=%v", found, err)
	}
${expect('state', 'read')}	if want, got := dump${name}(domain.Rehydrate${name}(state)), dump${name}(read); want != got {
		t.Errorf("lo leído no es lo guardado:\\nguardado %s\\nleído    %s", want, got)
	}
	if a, b := dump${name}(saved), dump${name}(read); a != b {
		t.Errorf("Save no devuelve lo que hay en la base:\\nSave %s\\nbase %s", a, b)
	}${versioned ? `
	if v := read.${lock}(); v == nil || *v != 0 {
		t.Errorf("la versión de un agregado nuevo es %s, no 0", show(v))
	}` : ''}
}`);

  tests.push(...authorshipProbe(model, root, { repo, id, document }));
  tests.push(...stampedTimestampProbe(model, root, { repo, id }));

  // Sobre documentos, la constante del enum la mide la forma del documento crudo (doc-probes.js).
  const stored = document ? null : storedEnum(model, root);
  if (stored) {
    tests.push(`func Test${name}_StoresEnumByConstant(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, 2)
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	var stored string
	// Por la conexión de los repositorios: en MySQL escribe el uuid como sus 16 bytes.
	if err := must(probeTx.conn(ctx)).QueryRowContext(ctx, ${goString(`SELECT ${stored.column} FROM ${root.tableName} WHERE ${idColumn} = ${sqlDialect(model).param(1)}`)}, state.${id}).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != ${goString(stored.constant)} {
		t.Errorf("la columna ${stored.column} guarda %q, no la constante %q", stored, ${goString(stored.constant)})
	}
}`);
  }

  if (versioned) {
    tests.push(`func Test${name}_StaleVersionIsConcurrencyConflict(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, 3)
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	read, _, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil {
		t.Fatal(err)
	}
	second, err := ${repo}.Save(ctx, read)
	if err != nil {
		t.Fatalf("el primer guardado de la lectura: %v", err)
	}
	if v := second.${lock}(); v == nil || *v != 1 {
		t.Errorf("tras una actualización la versión es %s, no 1", show(v))
	}
	_, err = ${repo}.Save(ctx, read)
	de := domainError(t, err)
	if de.Code() != ${goString(concurrencyCode(model))} || de.Status() != 409 {
		t.Errorf("la lectura obsoleta sale %q/%d, no ${concurrencyCode(model)}/409", de.Code(), de.Status())
	}
}`);
  }

  // La escritura condicional (api.concurrency): CW-1 a CW-5 sobre el adaptador, en las dos ramas.
  tests.push(...conditionalWriteProbes(model, root, { repo, id }));
  tests.push(...clashProbes(model, root, { repo, members }));
  tests.push(...childOrderProbes(model, root, { repo, id, members }));
  if (!document) tests.push(...childReliefProbes(model, root, { repo, id, lock: versioned ? 'LockVersion' : null }));

  // MongoDB no acota el texto: la cota la hace cumplir el dominio.
  const bounded = document ? null : boundedText(root);
  if (bounded) {
    const method = goExported(bounded.name);
    const over = `strings.Repeat("x", ${bounded.columns.length + 1})`;
    tests.push(`func Test${name}_EngineRejectsTextOverItsBound(t *testing.T) {
	state := sample${name}(t, 9)
	state.${method} = ${isOptionalField(bounded) ? `ptr(${over})` : over}
	_, err := ${repo}.Save(t.Context(), domain.Rehydrate${name}(state))
${(root.invariantPlan?.bounds ?? []).some((bound) => bound.field === bounded.name && !bound.element)
  // La entidad hace cumplir la cota (DSL 2.31, D25): el Save la rechaza antes de escribir nada y el texto no llega al
  // motor; la longitud de la columna la mide la comparación con el catálogo.
  ? `	if !errors.Is(err, domain.ErrInvariantViolated) {
		t.Errorf("un ${bounded.name} de ${bounded.columns.length + 1} caracteres sale %v, no ErrInvariantViolated", err)
	}`
  : `	if code := engineCode(err); code != "22001" {
		t.Errorf("un ${bounded.name} de ${bounded.columns.length + 1} caracteres sale %v (SQLSTATE %q), no 22001", err, code)
	}`}
}`);
  }

  // Un listado acotado (DSL 2.27) no tiene List sin scope: sus filas las miden las sondas RS.
  if (listsUnscoped(model, root)) {
    tests.push(`func Test${name}_PageAndDelete(t *testing.T) {
	ctx := t.Context()
	var ids []${root.idField?.goType ?? 'uuid.UUID'}
	for n := 6; n <= 8; n++ {
		saved, err := ${repo}.Save(ctx, domain.Rehydrate${name}(sample${name}(t, n)))
		if err != nil {
			t.Fatalf("Save: %v", err)
		}
		ids = append(ids, saved.${id}())
	}
	page, err := ${repo}.List(ctx, domain.Pageable{Page: 0, Size: 2})
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(page.Items) != 2 || page.TotalElements < 3 || page.Number != 0 {
		t.Errorf("la página trae %d de %d (número %d)", len(page.Items), page.TotalElements, page.Number)
	}
	all, err := ${repo}.List(ctx, domain.Pageable{Page: 0, Size: 1000, Sort: []domain.SortOrder{{Property: ${goString(root.idField?.name ?? 'id')}, Direction: domain.SortDesc}}})
	if err != nil {
		t.Fatalf("List por id: %v", err)
	}
	for i := 1; i < len(all.Items); i++ {
		if show(all.Items[i-1].${id}()) == show(all.Items[i].${id}()) {
			t.Errorf("la página repite %s", show(all.Items[i].${id}()))
		}
	}
	if _, err := ${repo}.List(ctx, domain.Pageable{Size: 2, Sort: []domain.SortOrder{{Property: "noSuchProperty"}}}); err == nil {
		t.Error("ordenar por una propiedad que no existe no es un error")
	}
	if err := ${repo}.DeleteByID(ctx, ids[0]); err != nil {
		t.Fatalf("DeleteByID: %v", err)
	}
	if _, found, err := ${repo}.FindByID(ctx, ids[0]); err != nil || found {
		t.Errorf("tras borrar, FindByID: found=%v err=%v", found, err)
	}
}`);
  }

  const merge = mergeProbe(model, root, { repo, id, lock, members });
  if (merge) tests.push(merge);

  if (idBatchReason(model, root)) {
    tests.push(`func Test${name}_FindAllByID(t *testing.T) {
	ctx := t.Context()
	a := sample${name}(t, 30)
	b := sample${name}(t, 31)
	for _, s := range []domain.${name}State{a, b} {
		if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(s)); err != nil {
			t.Fatalf("Save: %v", err)
		}
	}
	found, err := ${repo}.FindAllByID(ctx, []${root.idField?.goType ?? 'uuid.UUID'}{a.${id}, b.${id}, sample${name}(t, 32).${id}})
	if err != nil {
		t.Fatalf("FindAllByID: %v", err)
	}
	if len(found) != 2 {
		t.Errorf("FindAllByID trae %d agregados, no los 2 guardados", len(found))
	}
}`);
  }

  tests.push(...keyFinderProbes(model, root, { repo, id }));
  tests.push(...inverseProbes(model, root, { repo }));
  tests.push(...rankProbes(model, root, { repo }));
  tests.push(...finderProbes(model, root, { repo, id }));
  // MySQL: una columna única de texto compara con la collation que el DISEÑO pide, leída del motor. La collation por defecto
  // pliega mayúsculas, y la unicidad rechazaría acme-1 por ACME-1 sin que nada falle.
  const collated = sqlDialect(model).mysql ? root.fields.filter((field) => field.columns?.collation) : [];
  if (collated.length > 0) {
    const rows = collated.map((field) => `{${goString(field.columns.name)}, ${goString(field.columns.collation)}}`);
    tests.push(`func Test${name}_UniqueTextComparesWithItsCollation(t *testing.T) {
	for _, column := range [][2]string{${rows.join(', ')}} {
		var collation string
		if err := must(probeTx.conn(t.Context())).QueryRowContext(t.Context(), "SELECT collation_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?", ${goString(root.tableName)}, column[0]).Scan(&collation); err != nil {
			t.Fatal(err)
		}
		if collation != column[1] {
			t.Errorf("%s: collation %s, quiero %s", column[0], collation, column[1])
		}
	}
}`);
  }
  // La guarda contra el doble envío (mail.sentBy): se la lleva una sola ejecución, estampa su reloj y confirma aunque el
  // caso de uso que la pidió se deshaga (va en su PROPIA transacción).
  for (const claim of guardClaimsOf(model, root)) {
    const method = guardMethod(claim);
    const field = goExported(root.lifecycle.field);
    const from = `domain.${enumConstant(root.lifecycle.enumType, claim.from[0])}`;
    const to = `domain.${enumConstant(root.lifecycle.enumType, claim.to)}`;
    tests.push(`func Test${name}_${method}TakesItOnceAndSurvivesTheRollback(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, 151)
	state.${field} = ${from}
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	failure := errors.New("el caso de uso se deshace")
	err := probeTx.Within(ctx, application.KindCommand, func(ctx context.Context) error {
		claimed, ok, err := ${repo}.${method}(ctx, state.${id})
		if err != nil || !ok || claimed.${field}() != ${to} {
			return fmt.Errorf("la primera guarda: ok=%v err=%w", ok, err)
		}${claim.stampField ? `
		if claimed.${goExported(claim.stampField)}() == nil {
			return errors.New("la guarda no estampa ${claim.stampField}")
		}` : ''}
		return failure
	})
	if !errors.Is(err, failure) {
		t.Fatalf("Within: %v", err)
	}
	read, _, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil || read.${field}() != ${to} {
		t.Errorf("la guarda no sobrevive al caso de uso que se deshace: %v", err)
	}
	if _, ok, err := ${repo}.${method}(ctx, state.${id}); err != nil || ok {
		t.Errorf("la segunda guarda se la lleva otra vez: ok=%v err=%v", ok, err)
	}
}`);
    if (root.usesOptimisticLocking) tests.push(staleCopyGuardProbe({ name, method, repo, id, field, from, to, sample: 152 }));
  }
  // resolvedBy: una credencial que NO es la primera resuelve al mismo agregado; una que no es de nadie, a ninguno.
  for (const credential of credentialFinders(model, root)) {
    const list = goExported(credential.field.name);
    tests.push(`func Test${name}_${credential.name}ResolvesAnyOfItsCredentials(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, 150)
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if len(state.${list}) < 2 {
		t.Fatal("la muestra no tiene dos credenciales")
	}
	found, ok, err := ${repo}.${credential.name}(ctx, state.${list}[1])
	if err != nil || !ok || found.${id}() != state.${id} {
		t.Errorf("la segunda credencial no resuelve a su agregado: ok=%v err=%v", ok, err)
	}
	if _, ok, err := ${repo}.${credential.name}(ctx, state.${list}[1]+"-de-nadie"); err != nil || ok {
		t.Errorf("una credencial de nadie resuelve: ok=%v err=%v", ok, err)
	}
}`);
  }
  return tests;
}

/** El primer enum escalar obligatorio de la raíz: el que se mira en crudo. */
function storedEnum(model, entity) {
  const field = entity.fields.find((candidate) => !candidate.list && candidate.kind === 'enum' && candidate.columns && !candidate.columns.nullable);
  if (!field) return null;
  return { field, column: field.columns.name, constant: chosenEnumValue(model, field).constant };
}

/** El campo de texto acotado con el que se prueba la cota del motor: sin patrón, fuera de toda clave. */
function boundedText(entity) {
  const keys = new Set([...(entity.naturalKey ?? []), ...(entity.indexes ?? []).flatMap((index) => index.fields)]);
  return entity.fields.find(
    (field) =>
      !field.list &&
      !field.isId &&
      field.kind !== 'composite' &&
      field.kind !== 'enum' &&
      field.goType === 'string' &&
      field.columns?.length != null &&
      !field.text?.pattern &&
      !keys.has(field.name) &&
      !keyShadow(field)
  );
}

/**
 * Las unicidades: dos agregados que chocan en `keys`. El segundo copia del primero los miembros de la clave (y en su
 * caso la pliega con otra caja) y el resto lo toma de otra muestra. El choque tiene que salir con el code y el mensaje
 * de keel-core.
 */
function clashProbes(model, root, { repo, members }) {
  const name = root.name;
  const errors = constraintErrors(model);
  const tests = [];
  const memberOf = (key) => members.find((m) => m.name === key || m.relation?.name === key);
  const conditional = partialUniqueIndexes(root).filter((index) => index.when?.field && !index.when.field.includes('.'));
  // El valor de un enum dentro o fuera de la condición de un índice condicionado.
  const enumValue = (fieldName, inside, equals) => {
    const field = root.fields.find((candidate) => candidate.name === fieldName);
    const enumDef = field?.kind === 'enum' ? model.enums.find((e) => e.name === field.namedType) : null;
    const value = enumDef?.values.find((candidate) => (candidate.literal === equals) === inside);
    return value ? `domain.${enumConstant(enumDef.name, value.literal)}` : null;
  };
  const clash = (title, keys, entry, { both = {}, transform = {}, samples = [4, 5] }) => {
    const copies = keys.map((key) => {
      const member = memberOf(key);
      const method = goExported(member.name);
      return `\tclash.${method} = ${transform[member.name] ? transform[member.name](`first.${method}`) : `first.${method}`}`;
    });
    const forced = (target) => Object.entries(both).map(([field, value]) => `\t${target}.${goExported(field)} = ${value}`);
    const different = Object.keys(transform).map((field) => `\tif clash.${goExported(field)} == first.${goExported(field)} {\n\t\tt.Skip("la muestra no cambia al plegarla")\n\t}`);
    tests.push(`func Test${name}_${title}(t *testing.T) {
	ctx := t.Context()
	first := sample${name}(t, ${samples[0]})
${forced('first').join('\n')}
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(first)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	clash := sample${name}(t, ${samples[1]})
${forced('clash').join('\n')}
${copies.join('\n')}
${different.join('\n')}
	_, err := ${repo}.Save(ctx, domain.Rehydrate${name}(clash))
	de := domainError(t, err)
	if de.Code() != ${goString(entry.code ?? '')} || de.Message() != ${goString(entry.message)} {
		t.Errorf("el choque sale %q «%s», no %q «%s»", de.Code(), de.Message(), ${goString(entry.code ?? '')}, ${goString(entry.message)})
	}
}`.replace(/\n\n+/g, '\n'));
  };

  const natural = errors.find((entry) => entry.constraint === `uk_${root.tableName}_natural`);
  if (natural && (root.naturalKey ?? []).length > 0 && root.naturalKey.every((key) => memberOf(key))) {
    // Fuera de toda condición: si no, el choque viola también la unicidad condicionada y el motor nombra esa.
    const outside = {};
    for (const index of conditional) {
      const value = enumValue(index.when.field, false, index.when.equals);
      if (value && !root.naturalKey.includes(index.when.field)) outside[index.when.field] = value;
    }
    clash('NaturalKeyClash', root.naturalKey, natural, { both: outside });
    const folded = root.naturalKey.map((key) => root.fields.find((field) => field.name === key)).filter((field) => field && keyShadow(field));
    if (folded.length > 0) {
      clash('NaturalKeyClashWithOtherCase', root.naturalKey, natural, {
        both: outside,
        transform: Object.fromEntries(folded.map((field) => [field.name, (expr) => `flipCase(${expr})`])),
        samples: [40, 41]
      });
    }
  }
  conditional.slice(0, 3).forEach((index, position) => {
    const entry = errors.find((candidate) => candidate.constraint === indexName(root, index));
    const inside = enumValue(index.when.field, true, index.when.equals);
    if (!entry || !inside || !index.fields.every((key) => memberOf(key))) return;
    clash(`ConditionalUniqueClash${position + 1}`, index.fields, entry, { both: { [index.when.field]: inside }, samples: [10 + position * 2, 11 + position * 2] });
  });
  return tests;
}

/**
 * La FUSIÓN: el agregado guardado se guarda otra vez con una hija quitada, otra cambiada (mismo id, otros valores) y
 * una nueva, y con las listas de otra muestra. Lo releído tiene que ser exactamente lo guardado.
 */
function mergeProbe(model, root, { repo, id, lock, members }) {
  const children = members.filter((member) => member.kind === 'relationMany');
  const lists = members.filter((member) => member.kind === 'field' && member.field.list);
  if (children.length === 0 && lists.length === 0) return null;
  const name = root.name;
  const lines = [];
  for (const child of children) {
    const method = goExported(child.name);
    const childEntity = model.entities.find((candidate) => candidate.name === child.relation.entity);
    const childId = goExported(childEntity.idField?.name ?? 'id');
    lines.push(`\tkept := sample${childEntity.name}(t, 10*21+3)
	kept.${childId} = state.${method}[1].${childId}()
	changed.${method} = []*domain.${childEntity.name}{domain.Rehydrate${childEntity.name}(kept), domain.Rehydrate${childEntity.name}(sample${childEntity.name}(t, 10*21+4))}`);
  }
  return `func Test${name}_SaveMergesChildrenAndLists(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, 20)
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	${lock ? "read" : "_"}, _, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil {
		t.Fatal(err)
	}
	// Otra muestra con el mismo id: otros valores, otras listas y, de las hijas, la segunda cambiada y una nueva.
	changed := sample${name}(t, 21)
	changed.${id} = state.${id}${lock ? `\n\tchanged.${lock} = read.${lock}()` : ''}
${lines.join('\n')}
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(changed)); err != nil {
		t.Fatalf("Save de la fusión: %v", err)
	}
	again, _, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil {
		t.Fatal(err)
	}${lock ? `\n\tchanged.${lock} = again.${lock}()` : ''}
	if want, got := dump${name}(domain.Rehydrate${name}(changed)), dump${name}(again); want != got {
		t.Errorf("lo releído no es la fusión guardada:\\nguardado %s\\nleído    %s", want, got)
	}
}`;
}

/** Los finders por clave: con los valores de una muestra guardada la encuentran; plegados, también con otra caja. */
function keyFinderProbes(model, root, { repo, id }) {
  const name = root.name;
  const members = domainMembers(model, root);
  const tests = [];
  keyFinders(model, root).forEach((finder, index) => {
    const args = finder.params.map((param) => {
      const member = members.find((m) => m.name === param.name || m.name === `${param.name}Id` || m.relation?.name === param.name);
      const expr = `state.${goExported(member.name)}`;
      return member.optional ? `*${expr}` : expr;
    });
    const folded = finder.params.findIndex((param) => param.fold);
    const n = 50 + index;
    tests.push(`func Test${name}_${finder.name}(t *testing.T) {
	ctx := t.Context()
	state := sample${name}(t, ${n})
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	found, ok, err := ${repo}.${finder.name}(ctx, ${args.join(', ')})
	if err != nil || !ok || found.${id}() != state.${id} {
		t.Fatalf("${finder.name} no encuentra la muestra guardada: ok=%v err=%v", ok, err)
	}${folded >= 0 ? `
	if _, ok, err := ${repo}.${finder.name}(ctx, ${args.map((arg, i) => (i === folded ? `flipCase(${arg})` : arg)).join(', ')}); err != nil || !ok {
		t.Errorf("${finder.name} con otra caja no la encuentra: ok=%v err=%v", ok, err)
	}` : ''}
	other := sample${name}(t, ${n + 20})
	if _, ok, err := ${repo}.${finder.name}(ctx, ${args.map((arg) => arg.replace('state.', 'other.')).join(', ')}); err != nil || ok {
		t.Errorf("${finder.name} encuentra una clave que no se guardó: ok=%v err=%v", ok, err)
	}
}`);
  });
  const batch = naturalKeyBatchFinder(model, root);
  if (batch) {
    const method = goExported(batch.param.name);
    tests.push(`func Test${name}_${batch.name}(t *testing.T) {
	ctx := t.Context()
	a := sample${name}(t, 60)
	b := sample${name}(t, 61)
	for _, s := range []domain.${name}State{a, b} {
		if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(s)); err != nil {
			t.Fatalf("Save: %v", err)
		}
	}
	found, err := ${repo}.${batch.name}(ctx, []${batch.param.type}{a.${method}, b.${method}, sample${name}(t, 62).${method}})
	if err != nil {
		t.Fatalf("${batch.name}: %v", err)
	}
	if len(found) != 2 {
		t.Errorf("${batch.name} trae %d agregados, no los 2 guardados", len(found))
	}
}`);
  }
  return tests;
}

/** Las lecturas por la FK inversa: las filas de un dueño, todas y solo ellas. */
function inverseProbes(model, root, { repo }) {
  const name = root.name;
  return inverseFindersOf(model, name).map((inverse) => {
    const method = goExported(`${inverse.relation}Id`);
    const member = domainMembers(model, root).find((m) => m.kind === 'externalRef' && m.relation.name === inverse.relation);
    const owner = member.optional ? 'ptr(owner)' : 'owner';
    // La FK que fija la sonda se queda; la otra de su exactlyOne (DSL 2.31: una línea de carrito o de pedido), a nil.
    const others = [...sampleBlanks(root.checks ?? [], { keep: [inverse.relation] })]
      .filter((head) => head !== inverse.relation && domainMembers(model, root).some((m) => m.kind === 'externalRef' && m.relation.name === head))
      .map((head) => `
			state.${goExported(`${head}Id`)} = nil`)
      .join('');
    return `func Test${name}_${goExported(inverse.finder)}(t *testing.T) {
	ctx := t.Context()
	owner := ensure${inverse.owner}(t)
	for n := 70; n <= 72; n++ {
		state := sample${name}(t, n)
		if n < 72 {
			state.${method} = ${owner}${others}
		}
		if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
			t.Fatalf("Save: %v", err)
		}
	}
	found, err := ${repo}.${goExported(inverse.finder)}(ctx, owner)
	if err != nil {
		t.Fatalf("${goExported(inverse.finder)}: %v", err)
	}
	if len(found) != 2 {
		t.Errorf("${goExported(inverse.finder)} trae %d filas del dueño, no 2", len(found))
	}
}`;
  });
}

/** El orden por un enum va por su SOMBRA DE RANGO (la posición en la declaración), no por su nombre. */
/**
 * Las hijas de un agregado se leen en el orden de su campo de orden, con el id de desempate: es contrato observable y el
 * agregado renumera sobre él. Se guardan con las posiciones al revés que los ids (nacen crecientes) y en un orden que no es
 * ninguno de los dos, para que ni la inserción ni el orden del id den el resultado por casualidad.
 */
/**
 * Los dos lados (literales de Go) de la condición de un índice único condicionado al campo `field` de la entidad, o null:
 * el booleano y su contrario, o la constante del enum y otra.
 */
function reliefSides(model, entity, field) {
  const index = partialUniqueIndexes(entity).find((candidate) => candidate.when?.field === field);
  if (!index) return null;
  const member = entity.fields.find((candidate) => candidate.name === field);
  const stored = storedWhenValue(model, entity, index.when);
  if (member?.kind === 'enum') {
    const enumDef = model.enums.find((candidate) => candidate.name === member.namedType);
    const inside = enumDef?.values.find((value) => value.constant === stored);
    const other = enumDef?.values.find((value) => value.constant !== stored);
    return inside && other ? { inside: `domain.${enumConstant(member.namedType, inside.literal)}`, outside: `domain.${enumConstant(member.namedType, other.literal)}` } : null;
  }
  return typeof stored === 'boolean' ? { inside: String(stored), outside: String(!stored) } : null;
}

/**
 * El RELEVO de un índice único condicionado sobre una HIJA (G12 de PLAN-CORRIDAS-PAYMENT-1130.md, FL-MTH-003): el Save
 * escribe las hijas con un upsert por fila en el orden de la colección, y el índice parcial se comprueba fila a fila. Dos
 * sondas, las dos de un solo Save: la condición pasa de la primera hija a la segunda y VUELVE (así se promueve una vez la
 * hija que va antes en la colección y otra la que va después), y entra una hija NUEVA con la condición, la primera de la
 * colección, mientras sale la que la tenía.
 */
function childReliefProbes(model, root, { repo, id, lock }) {
  return childReliefs(model, root).flatMap((relief) => {
    const sides = reliefSides(model, relief.child, relief.field);
    if (!sides) return [];
    const child = relief.child.name;
    const collection = goExported(relief.collection);
    const field = goExported(relief.field);
    const childId = goExported(relief.idName);
    const member = domainMembers(model, relief.child).find((candidate) => candidate.name === relief.field);
    const value = (literal) => (member?.optional ? `ptr(${literal})` : literal);
    const inside = member?.optional ? `(item.${field}() != nil && *item.${field}() == ${sides.inside})` : `item.${field}() == ${sides.inside}`;
    const label = `Test${root.name}_Relief${collection}${field}`;
    const save = (what) => `	if _, err := ${repo}.Save(ctx, domain.Rehydrate${root.name}(state)); err != nil {
		t.Fatalf("Save ${what}: %v", err)
	}`;
    const holders = `func(read *domain.${root.name}) []string {
		var out []string
		for _, item := range read.${collection}() {
			if ${inside} {
				out = append(out, fmt.Sprint(item.${childId}()))
			}
		}
		return out
	}`;
    const reread = (what) => `	${lock ? 'read' : '_'}, found, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil || !found {
		t.Fatalf("FindByID ${what}: found=%v err=%v", found, err)
	}${lock ? `
	state.${lock} = read.${lock}()` : ''}`;
    return [`func ${label}_MovesBetweenChildrenAndBack(t *testing.T) {
	ctx := t.Context()
	holders := ${holders}
	state := sample${root.name}(t, 180)
	first, second := sample${child}(t, 1801), sample${child}(t, 1802)
	first.${field}, second.${field} = ${value(sides.inside)}, ${value(sides.outside)}
	state.${collection} = []*domain.${child}{domain.Rehydrate${child}(first), domain.Rehydrate${child}(second)}
${save('del alta')}
	// Ida (a la segunda hija) y vuelta (a la primera): una de las dos promueve la hija que va antes en la colección.
	for _, toFirst := range []bool{false, true} {
${reread('antes del paso').replace(/^/gm, '	')}
		if toFirst {
			first.${field}, second.${field} = ${value(sides.inside)}, ${value(sides.outside)}
		} else {
			first.${field}, second.${field} = ${value(sides.outside)}, ${value(sides.inside)}
		}
		state.${collection} = []*domain.${child}{domain.Rehydrate${child}(first), domain.Rehydrate${child}(second)}
${save('del paso').replace(/^/gm, '	')}
		after, _, err := ${repo}.FindByID(ctx, state.${id})
		if err != nil {
			t.Fatal(err)
		}
		want := fmt.Sprint(second.${childId})
		if toFirst {
			want = fmt.Sprint(first.${childId})
		}
		if got := holders(after); len(got) != 1 || got[0] != want {
			t.Errorf("tras el paso tienen la condición %v, no solo %s", got, want)
		}
	}
}`, `func ${label}_NewChildEntersWhileTheOldLeaves(t *testing.T) {
	ctx := t.Context()
	holders := ${holders}
	state := sample${root.name}(t, 181)
	first, second := sample${child}(t, 1811), sample${child}(t, 1812)
	first.${field}, second.${field} = ${value(sides.inside)}, ${value(sides.outside)}
	state.${collection} = []*domain.${child}{domain.Rehydrate${child}(first), domain.Rehydrate${child}(second)}
${save('del alta')}
${reread('antes del paso')}
	fresh := sample${child}(t, 1813)
	fresh.${field}, first.${field} = ${value(sides.inside)}, ${value(sides.outside)}
	// La nueva, la PRIMERA de la colección: se escribe antes que la que sale.
	state.${collection} = []*domain.${child}{domain.Rehydrate${child}(fresh), domain.Rehydrate${child}(first), domain.Rehydrate${child}(second)}
${save('de la nueva')}
	after, _, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil {
		t.Fatal(err)
	}
	if got := holders(after); len(got) != 1 || got[0] != fmt.Sprint(fresh.${childId}) {
		t.Errorf("tras entrar la nueva tienen la condición %v, no solo %v", got, fresh.${childId})
	}
}`];
  });
}

function childOrderProbes(model, root, { repo, id, members }) {
  return members
    .filter((member) => member.kind === 'relationMany')
    .flatMap((member) => {
      const child = member.relation.entity;
      const ordering = orderingFieldOf(model, child);
      if (!ordering?.required || ordering.base === 'decimal') return [];
      const method = goExported(member.name);
      const field = goExported(ordering.name);
      const entity = model.entities.find((candidate) => candidate.name === child);
      const childId = goExported(entity?.idField?.name ?? 'id');
      return [`func Test${root.name}_${method}FollowOrdering(t *testing.T) {
	ctx := t.Context()
	state := sample${root.name}(t, 170)
	first, second, third := sample${child}(t, 1701), sample${child}(t, 1702), sample${child}(t, 1703)
	first.${field}, second.${field}, third.${field} = 1, 0, 1
	state.${method} = []*domain.${child}{domain.Rehydrate${child}(third), domain.Rehydrate${child}(first), domain.Rehydrate${child}(second)}
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${root.name}(state)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	read, found, err := ${repo}.FindByID(ctx, state.${id})
	if err != nil || !found {
		t.Fatalf("FindByID: found=%v err=%v", found, err)
	}
	got := read.${method}()
	want := []string{fmt.Sprint(second.${childId}), fmt.Sprint(first.${childId}), fmt.Sprint(third.${childId})}
	if len(got) != len(want) {
		t.Fatalf("se leen %d hijas, no %d", len(got), len(want))
	}
	for i, item := range got {
		if fmt.Sprint(item.${childId}()) != want[i] {
			t.Errorf("la hija %d es %v con ${ordering.name} %v, no %s: no siguen ${ordering.name} y, a igualdad, su id", i, item.${childId}(), item.${field}(), want[i])
		}
	}
}`];
    });
}

function rankProbes(model, root, { repo }) {
  // Sin List(pageable) —todos sus listados acotados (DSL 2.27)—, por la página acotada sin filtro obligatorio, que honra
  // pageable.Sort con el MISMO mapa de orden, y sin restringir el alcance.
  const scopedPage = listsUnscoped(model, root)
    ? null
    : findersOf(model, root.name).find((finder) => finder.scope && finder.result === 'page' && !finder.criteria.some((criterion) => criterion.required));
  if (!listsUnscoped(model, root) && !scopedPage) return [];
  const listCall = (pageable) =>
    scopedPage
      ? `${repo}.${finderMethod(scopedPage)}(${['ctx', ...(hasFilter(scopedPage) ? [`domain.${filterTypeName(scopedPage)}{}`] : []), pageable, 'domain.UnrestrictedScope()'].join(', ')})`
      : `${repo}.List(ctx, ${pageable})`;
  const name = root.name;
  const ranked = persistedMembers(model, root).filter((member) => member.kind === 'scalar' && member.ranked);
  return ranked.map((member) => {
    const field = member.field;
    const enumName = member.ranked.enum ?? field.goType;
    const enumDef = model.enums.find((candidate) => candidate.name === enumName);
    const values = enumDef.values.map((value) => `domain.${enumConstant(enumName, value.literal)}`);
    const method = goExported(field.name);
    const rank = `${enumName[0].toLowerCase()}${enumName.slice(1)}Rank`;
    const assign = isOptionalField(field) ? 'ptr(value)' : 'value';
    const read = isOptionalField(field) ? `*item.${method}()` : `item.${method}()`;
    return `func Test${name}_SortsBy${goExported(member.ranked.name)}(t *testing.T) {
	ctx := t.Context()
	for i, value := range []domain.${enumName}{${[...values].reverse().join(', ')}} {
		state := sample${name}(t, 80+i)
		state.${method} = ${assign}
		if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(state)); err != nil {
			t.Fatalf("Save: %v", err)
		}
	}
	page, err := ${listCall(`domain.Pageable{Size: 1000, Sort: []domain.SortOrder{{Property: ${goString(member.ranked.name)}, Direction: domain.SortAsc}}}`)}
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	last := int32(-1)
	for _, item := range page.Items {${isOptionalField(field) ? `\n\t\tif item.${method}() == nil {\n\t\t\tcontinue\n\t\t}` : ''}
		if r := ${rank}(${read}); r < last {
			t.Fatalf("el orden por ${member.ranked.name} no sigue la declaración del enum: %s detrás de un rango %d", show(${read}), last)
		} else {
			last = r
		}
	}
}`;
  });
}

// ─── La transacción ──────────────────────────────────────────────────────────────────────────────

/**
 * Sobre la tabla de la primera raíz: un interbloqueo REAL entre dos transacciones (cada una bloquea una fila y espera
 * la del otro) se repite y las dos terminan; un conflicto transitorio que no cesa agota los intentos y sale como el 409;
 * una sentencia que pasa del tope sale como el 503.
 */
function transactionProbes(model, root) {
  const name = root.name;
  const id = goExported(root.idField?.name ?? 'id');
  const idColumn = root.idField?.columns?.name ?? 'id';
  const d = sqlDialect(model);
  const touch = `UPDATE ${root.tableName} SET ${idColumn} = ${idColumn} WHERE ${idColumn} = ${d.param(1)}`;
  return `func TestTransaction_DeadlockIsRetried(t *testing.T) {
	ctx := t.Context()
	repo := ${repository(model, root)}
	a := sample${name}(t, 90)
	b := sample${name}(t, 91)
	for _, s := range []domain.${name}State{a, b} {
		if _, err := repo.Save(ctx, domain.Rehydrate${name}(s)); err != nil {
			t.Fatalf("Save: %v", err)
		}
	}
	var attempts atomic.Int32
	var arrived sync.WaitGroup
	arrived.Add(2)
	cross := func(first, second any) func(context.Context) error {
		var once sync.Once
		return func(ctx context.Context) error {
			attempts.Add(1)
			q := must(probeTx.conn(ctx))
			if _, err := q.ExecContext(ctx, ${goString(touch)}, first); err != nil {
				return err
			}
			// Solo en el primer intento: las dos esperan a tener su fila antes de pedir la del otro.
			once.Do(func() {
				arrived.Done()
				arrived.Wait()
			})
			_, err := q.ExecContext(ctx, ${goString(touch)}, second)
			return err
		}
	}
	results := make(chan error, 2)
	go func() { results <- probeTx.Within(ctx, application.KindCommand, cross(a.${id}, b.${id})) }()
	go func() { results <- probeTx.Within(ctx, application.KindCommand, cross(b.${id}, a.${id})) }()
	for range 2 {
		if err := <-results; err != nil {
			t.Errorf("una de las dos transacciones cruzadas falló: %v", err)
		}
	}
	if n := attempts.Load(); n < 3 {
		t.Errorf("hubo %d intentos: el motor no vio el interbloqueo", n)
	}
}

func TestTransaction_ExhaustedConflictIsConcurrencyError(t *testing.T) {
	var attempts atomic.Int32
	err := probeTx.Within(t.Context(), application.KindCommand, func(context.Context) error {
		attempts.Add(1)
		return ${d.mysql ? '&mysqldriver.MySQLError{Number: 1213}' : '&pgconn.PgError{Code: "40001"}'}
	})
	de := domainError(t, err)
	if de.Code() != ${goString(concurrencyCode(model))} || de.Status() != 409 {
		t.Errorf("el conflicto agotado sale %q/%d, no ${concurrencyCode(model)}/409", de.Code(), de.Status())
	}
	if n := attempts.Load(); n != writeConflictAttempts {
		t.Errorf("hubo %d intentos, no %d", n, writeConflictAttempts)
	}
}

${d.mysql ? mysqlTimeoutProbe(name, id, touch, repository(model, root)) : POSTGRES_TIMEOUT_PROBE}`;
}

/**
 * El registro de idempotencia de petición contra el motor: guardar y encontrar (con el recurso y sin él), el ámbito como
 * parte de la clave, la clave repetida, la CARRERA de dos transacciones (una gana y la otra sale con el code de su
 * operación), la fila caducada que no cuenta y se sustituye, y el registro que revierte con el comando.
 */
function idempotencyProbes(model) {
  const operation = registryOperations(model)[0];
  const scope = goString(operation.name);
  const race = idempotencyOutcomeCode(model, operation.name, FRAMEWORK_ERRORS.idempotencyRace);
  return `func TestIdempotency_SaveThenFind(t *testing.T) {
	ctx := t.Context()
	store := NewIdempotencyStore(probeTx)
	key := uuid.NewString()
	resource := uuid.NewString()
	if err := probeTx.Within(ctx, application.KindCommand, func(ctx context.Context) error {
		return store.Save(ctx, ${scope}, key, "firma-1", &resource, 60)
	}); err != nil {
		t.Fatalf("Save: %v", err)
	}
	stored, found, err := store.Find(ctx, ${scope}, key)
	if err != nil || !found || stored.Signature != "firma-1" || stored.ResourceID == nil || *stored.ResourceID != resource {
		t.Errorf("Find = %+v, %v, %v; quiero la firma y el recurso guardados", stored, found, err)
	}
	if _, found, err := store.Find(ctx, ${scope}+":otra", key); err != nil || found {
		t.Errorf("la misma clave en otro ámbito se encontró (%v)", err)
	}
	if _, found, err := store.Find(ctx, ${scope}, uuid.NewString()); err != nil || found {
		t.Errorf("una clave que no se guardó se encontró (%v)", err)
	}
	bare := uuid.NewString()
	if err := store.Save(ctx, ${scope}, bare, "firma-2", nil, 60); err != nil {
		t.Fatalf("Save sin recurso: %v", err)
	}
	if stored, found, err := store.Find(ctx, ${scope}, bare); err != nil || !found || stored.ResourceID != nil {
		t.Errorf("sin recurso, Find = %+v, %v, %v; quiero ResourceID nil", stored, found, err)
	}
}

func TestIdempotency_RepeatedKeyIsConflict(t *testing.T) {
	ctx := t.Context()
	store := NewIdempotencyStore(probeTx)
	key := uuid.NewString()
	if err := store.Save(ctx, ${scope}, key, "firma", nil, 60); err != nil {
		t.Fatalf("Save: %v", err)
	}
	de := domainError(t, store.Save(ctx, ${scope}, key, "firma", nil, 60))
	if de.Code() != ${goString(race)} || de.Status() != 409 {
		t.Errorf("la clave repetida sale %q/%d, no ${race}/409", de.Code(), de.Status())
	}
}

func TestIdempotency_RaceOneWinsTheOtherIsConflict(t *testing.T) {
	ctx := t.Context()
	store := NewIdempotencyStore(probeTx)
	key := uuid.NewString()
	saved := make(chan struct{})
	release := make(chan struct{})
	first := make(chan error, 1)
	go func() {
		first <- probeTx.Within(ctx, application.KindCommand, func(ctx context.Context) error {
			if err := store.Save(ctx, ${scope}, key, "firma", nil, 60); err != nil {
				return err
			}
			close(saved)
			<-release
			return nil
		})
	}()
	select {
	case <-saved:
	case err := <-first:
		t.Fatalf("la primera no llegó a guardar: %v", err)
	}
	second := make(chan error, 1)
	go func() {
		second <- probeTx.Within(ctx, application.KindCommand, func(ctx context.Context) error {
			return store.Save(ctx, ${scope}, key, "firma", nil, 60)
		})
	}()
	// La segunda espera a la clave primaria de la primera, que todavía no ha confirmado.
	time.Sleep(500 * time.Millisecond)
	close(release)
	if err := <-first; err != nil {
		t.Fatalf("la primera transacción falló: %v", err)
	}
	de := domainError(t, <-second)
	if de.Code() != ${goString(race)} || de.Status() != 409 {
		t.Errorf("la que pierde la carrera sale %q/%d, no ${race}/409", de.Code(), de.Status())
	}
}

func TestIdempotency_ExpiredRecordIsReplaceable(t *testing.T) {
	ctx := t.Context()
	store := NewIdempotencyStore(probeTx)
	key := uuid.NewString()
	if err := store.Save(ctx, ${scope}, key, "vieja", nil, 0); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if _, found, err := store.Find(ctx, ${scope}, key); err != nil || found {
		t.Errorf("la fila caducada se encontró (%v)", err)
	}
	if err := store.Save(ctx, ${scope}, key, "nueva", nil, 60); err != nil {
		t.Fatalf("la clave caducada no se pudo volver a usar: %v", err)
	}
	if stored, found, err := store.Find(ctx, ${scope}, key); err != nil || !found || stored.Signature != "nueva" {
		t.Errorf("Find = %+v, %v, %v; quiero la firma nueva", stored, found, err)
	}
}

func TestIdempotency_RollsBackWithTheCommand(t *testing.T) {
	ctx := t.Context()
	store := NewIdempotencyStore(probeTx)
	key := uuid.NewString()
	failure := errors.New("el comando falla")
	err := probeTx.Within(ctx, application.KindCommand, func(ctx context.Context) error {
		if err := store.Save(ctx, ${scope}, key, "firma", nil, 60); err != nil {
			return err
		}
		return failure
	})
	if !errors.Is(err, failure) {
		t.Fatalf("Within = %v; quiero el fallo del comando", err)
	}
	if _, found, err := store.Find(ctx, ${scope}, key); err != nil || found {
		t.Errorf("el registro sobrevivió al rollback del comando (%v)", err)
	}
}`;
}

// El tope en PostgreSQL: una sentencia que pasa del statement_timeout de la transacción.
const POSTGRES_TIMEOUT_PROBE = `func TestTransaction_StatementOverTimeoutIs503(t *testing.T) {
	short := NewTransactions(probeDB, 300*time.Millisecond, slog.New(slog.DiscardHandler))
	err := short.Within(t.Context(), application.KindCommand, func(ctx context.Context) error {
		_, err := openTx(ctx).ExecContext(ctx, "SELECT pg_sleep(2)")
		return err
	})
	de := domainError(t, err)
	if de.Code() != ${goString(FRAMEWORK_ERRORS.transactionTimeout.code)} || de.Status() != 503 {
		t.Errorf("la sentencia cortada sale %q/%d, no ${FRAMEWORK_ERRORS.transactionTimeout.code}/503", de.Code(), de.Status())
	}
}`;

/**
 * El tope en MySQL: la espera de un bloqueo que pasa del innodb_lock_wait_timeout de la sesión (1205). No con SLEEP():
 * cortado por max_execution_time devuelve 1 y la sentencia NO falla. El pool corto es otro (el tope va en la sesión de
 * cada conexión, al abrirla), y la fila la retiene una transacción del pool de las sondas hasta que la otra se rinde.
 */
function mysqlTimeoutProbe(name, id, touch, repo) {
  return `func TestTransaction_StatementOverTimeoutIs503(t *testing.T) {
	ctx := t.Context()
	held := sample${name}(t, 92)
	if _, err := ${repo}.Save(ctx, domain.Rehydrate${name}(held)); err != nil {
		t.Fatalf("Save: %v", err)
	}
	settings := probeSettings()
	settings.TransactionTimeout = time.Second
	db, err := Open(ctx, settings)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	short := NewTransactions(db, settings.TransactionTimeout, slog.New(slog.DiscardHandler))
	locked := make(chan struct{})
	release := make(chan struct{})
	holder := make(chan error, 1)
	go func() {
		holder <- probeTx.Within(ctx, application.KindCommand, func(ctx context.Context) error {
			if _, err := must(probeTx.conn(ctx)).ExecContext(ctx, ${goString(touch)}, held.${id}); err != nil {
				return err
			}
			close(locked)
			<-release
			return nil
		})
	}()
	select {
	case <-locked:
	case err := <-holder:
		t.Fatalf("la transacción que retiene la fila falló: %v", err)
	}
	err = short.Within(ctx, application.KindCommand, func(ctx context.Context) error {
		_, err := must(short.conn(ctx)).ExecContext(ctx, ${goString(touch)}, held.${id})
		return err
	})
	close(release)
	if err := <-holder; err != nil {
		t.Errorf("la transacción que retiene la fila falló: %v", err)
	}
	de := domainError(t, err)
	if de.Code() != ${goString(FRAMEWORK_ERRORS.transactionTimeout.code)} || de.Status() != 503 {
		t.Errorf("la espera cortada sale %q/%d, no ${FRAMEWORK_ERRORS.transactionTimeout.code}/503", de.Code(), de.Status())
	}
}`;
}
