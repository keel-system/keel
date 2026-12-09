// `ExpireIdempotencyKey(clave)` en FlowTest (G74): caduca una clave de idempotencia ya usada, para el escenario de «la
// ventana caduca» sin esperar el ttlSeconds del diseño. Los agentes lo escribían con SQL a mano (en la corrida
// stock-reservation-events-dotnet del 2026-12-09, un UPDATE de idempotency_record sin WHERE). La sentencia y el script son
// los de keel-core (`expireIdempotencyKeyStatement`, `expireIdempotencyKeyScript`), los mismos de los otros tres arneses.
import {
  EXPIRABLE_IDEMPOTENCY_KEY,
  EXPIRE_IDEMPOTENCY_KEY_MISS,
  expireIdempotencyKeyStatement,
  usesRequestIdempotency as registersIdempotencyKeys
} from '@keel-system/keel-core/gen/request-idempotency';
import { expireIdempotencyKeyScript } from '@keel-system/keel-core/gen/mongo-probes';
import { usesDocument, usesRelational } from '@keel-system/keel-core/gen/features';
import { usesMySql } from './relational-engine.js';
import { csString } from './render.js';

function expiryMember(call) {
  return `    /// <summary>
    /// Caduca la clave de idempotencia <paramref name="key"/> (la de la cabecera Idempotency-Key, o la del campo del cuerpo):
    /// deja su ventana en el pasado, para el escenario de «la ventana caduca» sin esperar el ttlSeconds del diseño. Va
    /// DESPUÉS de la petición que la registró, y falla si no caducó nada (la clave aún no se usó, o es otra). La tabla y
    /// las columnas son las del registro de build: no escribas el SQL a mano.
    /// </summary>
    /// <remarks>
    /// La clave admite letras, dígitos y . _ : - (lo que viaja en el literal sin escaparse mal).
    /// <code>
    /// ExpireIdempotencyKey(key);
    /// </code>
    /// </remarks>
    protected static void ExpireIdempotencyKey(string key)
    {
        if (key is null || !System.Text.RegularExpressions.Regex.IsMatch(key, ${csString(EXPIRABLE_IDEMPOTENCY_KEY)}))
            throw new ArgumentException($"ExpireIdempotencyKey: la clave '{key}' tiene caracteres que el helper no admite", nameof(key));
        var expired = ${call};
        var last = expired.Trim().Split('\\n')[^1].Trim();
        if (!long.TryParse(last, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var count) || count < 1)
            throw new InvalidOperationException($"ExpireIdempotencyKey: {key} ${EXPIRE_IDEMPOTENCY_KEY_MISS}.");
    }`;
}

/** El miembro sobre una base relacional (PostgreSQL o MySQL), o []. */
export function relationalIdempotencyExpiryMembers(model) {
  if (!usesRelational(model) || !registersIdempotencyKeys(model)) return [];
  const sql = expireIdempotencyKeyStatement(usesMySql(model) ? 'mysql' : 'postgresql');
  if (!sql) return [];
  const [before, after] = sql.split(':key');
  return [expiryMember(`Db(${csString(before)} + key + ${csString(after)})`)];
}

/** El miembro sobre documentos, o []. */
export function documentIdempotencyExpiryMembers(model) {
  if (!usesDocument(model) || !registersIdempotencyKeys(model)) return [];
  return [expiryMember(`MongoEval(${csString(expireIdempotencyKeyScript())}.Replace("{key}", key, StringComparison.Ordinal))`)];
}
