// `ExpireIdempotencyKey(key)` en el arnés de flujos (G74): caduca una clave de idempotencia ya usada, para el escenario de
// «la ventana caduca» sin esperar el ttlSeconds del diseño. Los agentes lo escribían con SQL a mano (desde las corridas
// stock-reservation de octubre en go y dotnet). La sentencia y el script son los de keel-core
// (`expireIdempotencyKeyStatement`, `expireIdempotencyKeyScript`), los mismos de los otros tres arneses. La forma de la
// clave se comprueba con un bucle sobre sus runas: el archivo del arnés no importa regexp.
import {
  EXPIRE_IDEMPOTENCY_KEY_ENGINES,
  EXPIRE_IDEMPOTENCY_KEY_MISS,
  expireIdempotencyKeyStatement,
  usesRequestIdempotency as registersIdempotencyKeys
} from '@keel-system/keel-core/gen/request-idempotency';
import { expireIdempotencyKeyScript } from '@keel-system/keel-core/gen/mongo-probes';
import { usesRelational } from '@keel-system/keel-core/gen/features';
import { goString } from '../lib/go-source.js';
import { relationalEngine } from '../lib/relational-engine.js';

function expiryMember(call) {
  return String.raw`// ExpireIdempotencyKey caduca la clave de idempotencia key (la de la cabecera Idempotency-Key, o la del campo del
// cuerpo): deja su ventana en el pasado, para el escenario de «la ventana caduca» sin esperar el ttlSeconds del diseño.
// Va DESPUÉS de la petición que la registró, y falla si no caducó nada (la clave aún no se usó, o es otra). La tabla y
// las columnas son las del registro de build: no escribas el SQL a mano. La clave admite letras, dígitos y . _ : -
// (lo que viaja en el literal sin escaparse mal).
//
//	s.ExpireIdempotencyKey(key)
func (s *Scenario) ExpireIdempotencyKey(key string) {
	s.Helper()
	if key == "" || len(key) > 255 {
		s.Fatalf("ExpireIdempotencyKey: la clave %q tiene caracteres que el helper no admite", key)
	}
	for _, r := range key {
		switch {
		case 'a' <= r && r <= 'z', 'A' <= r && r <= 'Z', '0' <= r && r <= '9', strings.ContainsRune("._:-", r):
		default:
			s.Fatalf("ExpireIdempotencyKey: la clave %q tiene caracteres que el helper no admite", key)
		}
	}
	lines := strings.Split(strings.TrimSpace(${call}), "\n")
	if count, err := strconv.Atoi(strings.TrimSpace(lines[len(lines)-1])); err != nil || count < 1 {
		s.Fatalf("ExpireIdempotencyKey: %s ${EXPIRE_IDEMPOTENCY_KEY_MISS}.", key)
	}
}`;
}

/** El miembro sobre una base relacional (PostgreSQL o MySQL), o []. */
export function relationalIdempotencyExpiryMembers(model) {
  if (!usesRelational(model) || !registersIdempotencyKeys(model)) return [];
  const engine = relationalEngine(model);
  if (!EXPIRE_IDEMPOTENCY_KEY_ENGINES.includes(engine)) return [];
  const [before, after] = expireIdempotencyKeyStatement(engine).split(':key');
  return [expiryMember(`s.Db(${goString(before)}+key+${goString(after)})`)];
}

/** El miembro sobre documentos, o []. */
export function documentIdempotencyExpiryMembers(model) {
  if (usesRelational(model) || !registersIdempotencyKeys(model)) return [];
  return [expiryMember(`s.MongoEval(strings.ReplaceAll(${goString(expireIdempotencyKeyScript())}, "{key}", key))`)];
}
